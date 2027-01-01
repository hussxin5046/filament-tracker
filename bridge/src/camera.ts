import { spawn, type ChildProcess } from 'node:child_process';
import tls from 'node:tls';
import { CAMERA_IMAGE_MAX_BYTES as MAX_PICTURE, isJpeg } from '@filament-tracker/protocol';
import { privateHost } from './safety';
import { RtspError, RtspVideo } from './rtsp';

/**
 * Pictures from a Bambu Lab printer's own camera, over the local network. Nothing here can command a printer.
 *
 * There are two routes, and which one a printer has is found by trying them:
 * - port 322: a video stream (RTSP over TLS). X1, P2S, H2 and X2 models, with "LAN Only Liveview" switched on at
 *   the printer. ffmpeg turns the video into pictures;
 * - port 6000: ready-made JPEG pictures, one after another. P1 and A1 models.
 *
 * NOT CONFIRMED ON HARDWARE. Both are written from community descriptions, not from a maker's document.
 *
 * It stands alone so that the printer control program can use the same reader: an address, an access code and a
 * certificate check go in, JPEG pictures come out.
 */

export type CameraProblem = 'not_allowed' | 'busy' | 'no_camera' | 'identity_changed' | 'auth_failed' | 'no_ffmpeg' | 'unsupported' | 'no_picture';
export class CameraError extends Error {
  constructor(readonly code: CameraProblem) {
    super(code);
  }
}

export interface CameraTarget {
  host: string;
  accessCode: string;
  /** Whether this certificate is the printer's. Asked on every connection, before the access code is sent. */
  accept(fingerprint: string): boolean;
}

export interface CameraPorts {
  video: number;
  pictures: number;
}

const CONNECT_MS = 5000;
const FIRST_PICTURE_MS = 15_000;
/** A feed that has sent nothing for this long is dead, whatever its connection says. */
const STALE_MS = 15_000;

/** A TLS connection to the printer whose certificate has been checked; the access code goes down this one and no other. */
function secureSocket({ host, accept }: CameraTarget, port: number): Promise<tls.TLSSocket> {
  return new Promise((resolve, reject) => {
    const socket = tls.connect({ host, port, rejectUnauthorized: false, timeout: CONNECT_MS }, () => {
      socket.setTimeout(0);
      const fingerprint = socket.getPeerCertificate().fingerprint256;
      if (fingerprint && accept(fingerprint)) return resolve(socket);
      socket.destroy();
      reject(new CameraError('identity_changed'));
    });
    socket.once('timeout', () => socket.destroy(new Error('timeout')));
    // Stays on for the life of the connection: an error with nobody listening would end the whole program.
    socket.on('error', () => reject(new CameraError('no_camera')));
    socket.once('close', () => reject(new CameraError('no_camera')));
  });
}

/** What a P1 or A1 expects first: 16 bytes of header, then the user name and access code, padded to 32 bytes each. */
export function pictureSignIn(accessCode: string): Buffer {
  const message = Buffer.alloc(80);
  message.writeUInt32LE(0x40, 0);
  message.writeUInt32LE(0x3000, 4);
  message.write('bblp', 16, 32, 'ascii');
  message.write(accessCode, 48, 32, 'ascii');
  return message;
}

/** Cuts the port 6000 stream into pictures: 16 bytes of header that start with the length, then a JPEG. */
export class PictureSplitter {
  private held = Buffer.alloc(0);

  /** Throws when what arrives cannot be pictures, so a wrong guess about the format never fills the memory. */
  push(chunk: Buffer): Buffer[] {
    this.held = Buffer.concat([this.held, chunk]);
    const pictures: Buffer[] = [];
    while (this.held.length >= 16) {
      const length = this.held.readUInt32LE(0);
      if (length === 0 || length > 4 * MAX_PICTURE) throw new CameraError('unsupported');
      if (this.held.length < 16 + length) break;
      const picture = this.held.subarray(16, 16 + length);
      if (isJpeg(picture)) pictures.push(Buffer.from(picture));
      this.held = this.held.subarray(16 + length);
    }
    return pictures;
  }
}

/** Cuts ffmpeg's output, JPEGs end to end, into pictures. ffmpeg escapes ff bytes inside one, so the marks are sure. */
export class JpegSplitter {
  private held = Buffer.alloc(0);

  push(chunk: Buffer): Buffer[] {
    this.held = Buffer.concat([this.held, chunk]);
    const pictures: Buffer[] = [];
    for (;;) {
      const end = this.held.indexOf(Buffer.from([0xff, 0xd9]));
      if (end < 0) break;
      const picture = this.held.subarray(0, end + 2);
      if (isJpeg(picture)) pictures.push(Buffer.from(picture));
      this.held = this.held.subarray(end + 2);
    }
    if (this.held.length > 4 * MAX_PICTURE) throw new CameraError('unsupported');
    return pictures;
  }
}

/**
 * H.264 in, about one JPEG a second out, timed by the clock because the video on its own carries no times.
 * ffmpeg gets no address and no access code: only the video, on its input.
 */
const FFMPEG = [
  '-hide_banner', '-loglevel', 'error', '-nostdin',
  '-probesize', '32', '-analyzeduration', '0', '-fflags', 'nobuffer', '-flags', 'low_delay', '-f', 'h264', '-i', 'pipe:0',
  '-an', '-vf', "setpts='(RTCTIME-RTCSTART)/(TB*1000000)',select='isnan(prev_selected_t)+gte(t-prev_selected_t,1)',scale='min(1280,iw)':-2", '-fps_mode', 'vfr',
  '-c:v', 'mjpeg', '-pix_fmt', 'yuvj420p', '-q:v', '7', '-f', 'image2pipe', '-flush_packets', '1', 'pipe:1',
];

interface Feed {
  stop(): void;
  /** Why it ended, once it has. Nothing that arrives after that counts. */
  over: CameraError | null;
}

/** One printer's camera. It connects when a picture is first asked for, and lets go when nobody has asked for a while. */
export class Camera {
  private latest: { at: number; bytes: Buffer } | null = null;
  private opening: Promise<void> | null = null;
  private feed: Feed | null = null;
  private idle: ReturnType<typeof setTimeout> | null = null;
  private closed = false;
  private readonly waiting = new Set<(problem: CameraError | null) => void>();

  constructor(
    private readonly target: CameraTarget,
    private readonly idleMs = 10_000,
    private readonly ports: CameraPorts = { video: 322, pictures: 6000 },
  ) {}

  /** The newest picture. Waits for the first one; fails with a CameraError saying why there is none. */
  async picture(): Promise<Uint8Array> {
    if (this.closed) throw new CameraError('no_camera');
    if (!privateHost(this.target.host)) throw new CameraError('not_allowed');
    this.keepOpen();
    if (this.feed && this.latest && Date.now() - this.latest.at > STALE_MS) this.drop(new CameraError('no_picture'));
    if (!this.feed) {
      this.opening ??= this.open().finally(() => (this.opening = null));
      await this.opening;
    }
    // Tried again from the start next time, when nothing came.
    if (!this.latest) await this.firstPicture().catch((cause: CameraError) => (this.drop(cause), Promise.reject(cause)));
    if (!this.latest) throw new CameraError('no_picture');
    return this.latest.bytes;
  }

  /** Connected, or on the way to it. */
  get inUse(): boolean {
    return this.feed !== null || this.opening !== null;
  }

  close(): void {
    this.closed = true;
    if (this.idle) clearTimeout(this.idle);
    this.drop(new CameraError('no_camera'));
  }

  private keepOpen(): void {
    if (this.idle) clearTimeout(this.idle);
    this.idle = setTimeout(() => this.drop(new CameraError('no_picture')), Math.max(this.idleMs, this.latest ? 0 : FIRST_PICTURE_MS + 2 * CONNECT_MS));
    this.idle.unref();
  }

  private firstPicture(): Promise<void> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => done(new CameraError('no_picture')), FIRST_PICTURE_MS);
      const done = (problem: CameraError | null) => {
        clearTimeout(timer);
        this.waiting.delete(done);
        if (problem) reject(problem);
        else resolve();
      };
      this.waiting.add(done);
    });
  }

  private drop(problem: CameraError): void {
    const { feed } = this;
    this.feed = null;
    this.latest = null;
    if (feed) {
      feed.over ??= problem;
      feed.stop();
    }
    for (const done of [...this.waiting]) done(problem);
  }

  private async open(): Promise<void> {
    let feed: Feed;
    try {
      feed = await this.openVideo();
    } catch (cause) {
      // Nothing answers on the video port: this may be a model that sends pictures instead.
      if (!(cause instanceof CameraError) || cause.code !== 'no_camera') throw cause;
      feed = await this.openPictures();
    }
    if (this.closed) feed.over ??= new CameraError('no_camera');
    if (feed.over) {
      feed.stop();
      throw feed.over;
    }
    this.feed = feed;
    // Counted from now: connecting can outlast the time allowed when it was asked for, and a feed must always have an end.
    this.keepOpen();
  }

  /** What a feed calls as things happen. */
  private listener(feed: Feed) {
    return {
      got: (pictures: Buffer[]) => {
        const bytes = pictures.filter((picture) => picture.length <= MAX_PICTURE).at(-1);
        if (!bytes || feed.over) return;
        this.latest = { at: Date.now(), bytes };
        for (const done of [...this.waiting]) done(null);
      },
      ended: (problem: CameraError) => {
        if (feed.over) return;
        feed.over = problem;
        if (this.feed === feed) this.drop(problem);
      },
    };
  }

  private async openPictures(): Promise<Feed> {
    const socket = await secureSocket(this.target, this.ports.pictures);
    const feed: Feed = { over: null, stop: () => socket.destroy() };
    const { got, ended } = this.listener(feed);
    const splitter = new PictureSplitter();
    let any = false;
    socket.on('data', (chunk: Buffer) => {
      try {
        const pictures = splitter.push(chunk);
        any ||= pictures.length > 0;
        got(pictures);
      } catch (cause) {
        ended(cause as CameraError);
        socket.destroy();
      }
    });
    // A wrong access code gets no answer, only a closed connection.
    socket.once('close', () => ended(new CameraError(any ? 'no_picture' : 'auth_failed')));
    socket.write(pictureSignIn(this.target.accessCode));
    return feed;
  }

  private async openVideo(): Promise<Feed> {
    const socket = await secureSocket(this.target, this.ports.video);
    const video = new RtspVideo(socket, `rtsps://${this.target.host}:${this.ports.video}/streaming/live/1`, 'bblp', this.target.accessCode);
    let program: ChildProcess | null = null;
    const feed: Feed = {
      over: null,
      stop: () => {
        video.stop();
        program?.kill('SIGKILL');
      },
    };
    try {
      await video.begin();
      const ffmpeg = spawn('ffmpeg', FFMPEG, { stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true });
      program = ffmpeg;
      await new Promise<void>((resolve, reject) => {
        ffmpeg.once('spawn', resolve);
        ffmpeg.once('error', () => reject(new CameraError('no_ffmpeg')));
      });
      const { got, ended } = this.listener(feed);
      const splitter = new JpegSplitter();
      const fail = () => {
        ended(new CameraError('no_picture'));
        feed.stop();
      };
      ffmpeg.on('error', fail);
      ffmpeg.once('close', fail);
      // Written to after it has gone: "close" says so, and this would otherwise end the whole program.
      ffmpeg.stdin.on('error', () => undefined);
      ffmpeg.stdout.on('data', (chunk: Buffer) => {
        try {
          got(splitter.push(chunk));
        } catch {
          fail();
        }
      });
      socket.once('close', fail);
      video.play((bytes) => {
        // A computer too slow to keep up skips video instead of storing it. ffmpeg recovers at the next whole frame.
        if (ffmpeg.stdin.writableLength < 8_000_000) ffmpeg.stdin.write(bytes);
      });
      return feed;
    } catch (cause) {
      feed.stop();
      if (cause instanceof CameraError) throw cause;
      throw new CameraError(cause instanceof RtspError ? cause.code : 'no_picture');
    }
  }
}
