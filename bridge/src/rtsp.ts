import { createHash } from 'node:crypto';
import type { Duplex } from 'node:stream';

/**
 * Just enough RTSP (RFC 2326) to receive one H.264 video stream over a connection that is already open.
 *
 * It is done here, and not left to ffmpeg, for two reasons: the certificate is checked on this very connection
 * before the access code goes down it, and the access code never appears in another program's command line.
 * The video is unpacked from RTP (RFC 6184) into the plain form ffmpeg reads from its input.
 */

export class RtspError extends Error {
  constructor(readonly code: 'auth_failed' | 'unsupported' | 'no_picture') {
    super(code);
  }
}

const REPLY_MS = 8000;
/** RTSP servers hang up on a listener that says nothing for a minute. */
const KEEP_ALIVE_MS = 20_000;
const MAX_HEADERS = 64_000;
const START_CODE = Buffer.from([0, 0, 0, 1]);

interface Reply {
  status: number;
  headers: Map<string, string[]>;
  body: string;
}

const md5 = (text: string) => createHash('md5').update(text).digest('hex');

/** The Authorization header for one request, from the server's challenge. */
export function authorization(challenges: string[], method: string, uri: string, user: string, password: string): string | null {
  const digest = challenges.find((challenge) => /^digest\s/i.test(challenge));
  if (digest) {
    const part = (name: string) => new RegExp(`${name}="([^"]*)"`, 'i').exec(digest)?.[1] ?? '';
    const [realm, nonce] = [part('realm'), part('nonce')];
    const response = md5(`${md5(`${user}:${realm}:${password}`)}:${nonce}:${md5(`${method}:${uri}`)}`);
    return `Digest username="${user}", realm="${realm}", nonce="${nonce}", uri="${uri}", response="${response}"`;
  }
  if (challenges.some((challenge) => /^basic\b/i.test(challenge))) return `Basic ${Buffer.from(`${user}:${password}`).toString('base64')}`;
  return null;
}

/** The H.264 track in a stream's description: where to ask for it, its number, and the set-up data sent ahead of the video. */
export function h264Track(sdp: string): { control: string; payloadType: number; setup: Buffer[] } | null {
  for (const section of sdp.split(/^(?=m=)/m)) {
    if (!section.startsWith('m=video')) continue;
    const payloadType = /^a=rtpmap:(\d+)\s+H264\/90000/im.exec(section)?.[1];
    if (!payloadType) continue;
    const sets = /sprop-parameter-sets=([^;\s]+)/i.exec(section)?.[1] ?? '';
    return {
      control: /^a=control:(\S+)/im.exec(section)?.[1] ?? '*',
      payloadType: Number(payloadType),
      setup: sets.split(',').filter(Boolean).map((set) => Buffer.from(set, 'base64')),
    };
  }
  return null;
}

/** Puts the pieces of each video unit back together. A unit with a piece missing is left out. */
export class H264Unpacker {
  private pieces: Buffer[] | null = null;
  private last: number | null = null;

  constructor(private readonly payloadType: number) {}

  /** One RTP packet in, whole units out, each with its start code. */
  push(packet: Buffer): Buffer[] {
    if (packet.length < 12 || packet[0] >> 6 !== 2 || (packet[1] & 0x7f) !== this.payloadType) return [];
    const sequence = packet.readUInt16BE(2);
    const lost = this.last !== null && sequence !== ((this.last + 1) & 0xffff);
    this.last = sequence;
    if (lost) this.pieces = null;

    let start = 12 + (packet[0] & 0x0f) * 4;
    if (packet[0] & 0x10) {
      if (packet.length < start + 4) return [];
      start += 4 + packet.readUInt16BE(start + 2) * 4;
    }
    const end = packet[0] & 0x20 ? packet.length - packet[packet.length - 1] : packet.length;
    if (end - start < 2) return [];
    const payload = packet.subarray(start, end);

    const type = payload[0] & 0x1f;
    if (type >= 1 && type <= 23) return [START_CODE, payload];
    if (type === 24) {
      // Several small units in one packet, each with its length in front.
      const units: Buffer[] = [];
      for (let at = 1; at + 2 <= payload.length; ) {
        const length = payload.readUInt16BE(at);
        if (length === 0 || at + 2 + length > payload.length) break;
        units.push(START_CODE, payload.subarray(at + 2, at + 2 + length));
        at += 2 + length;
      }
      return units;
    }
    if (type === 28) {
      // One big unit spread over several packets.
      if (payload[1] & 0x80) this.pieces = [START_CODE, Buffer.from([(payload[0] & 0xe0) | (payload[1] & 0x1f)])];
      if (!this.pieces) return [];
      this.pieces.push(Buffer.from(payload.subarray(2)));
      if (!(payload[1] & 0x40)) return [];
      const unit = this.pieces;
      this.pieces = null;
      return unit;
    }
    return [];
  }
}

export class RtspVideo {
  private held = Buffer.alloc(0);
  private sequence = 0;
  private challenges: string[] = [];
  private session = '';
  private channel = 0;
  private pending: { sequence: number; done: (reply: Reply | null) => void } | null = null;
  private keepAlive: ReturnType<typeof setInterval> | null = null;
  private unpacker: H264Unpacker | null = null;
  private setup: Buffer[] = [];
  private onVideo: ((bytes: Buffer) => void) | null = null;

  constructor(
    private readonly socket: Duplex,
    private readonly url: string,
    private readonly user: string,
    private readonly password: string,
    private readonly keepAliveMs = KEEP_ALIVE_MS,
  ) {
    socket.on('data', (chunk: Buffer) => this.receive(chunk));
    socket.once('close', () => this.stop());
  }

  /** Sign in and agree on the video. Nothing flows until play(). */
  async begin(): Promise<void> {
    const described = await this.ask('DESCRIBE', this.url, { Accept: 'application/sdp' });
    const track = h264Track(described.body);
    if (!track) throw new RtspError('unsupported');
    this.setup = track.setup;
    this.unpacker = new H264Unpacker(track.payloadType);
    const base = described.headers.get('content-base')?.[0] ?? `${this.url}/`;
    const control = track.control === '*' ? this.url : /^rtsps?:\/\//i.test(track.control) ? track.control : `${base.replace(/\/?$/, '/')}${track.control}`;
    const agreed = await this.ask('SETUP', control, { Transport: 'RTP/AVP/TCP;unicast;interleaved=0-1' });
    this.session = agreed.headers.get('session')?.[0].split(';')[0].trim() ?? '';
    this.channel = Number(/interleaved=(\d+)/i.exec(agreed.headers.get('transport')?.[0] ?? '')?.[1] ?? 0);
    if (!this.session) throw new RtspError('unsupported');
  }

  /** Start the video. Whatever arrives goes to `onVideo` until stop(). */
  play(onVideo: (bytes: Buffer) => void): void {
    this.onVideo = onVideo;
    for (const unit of this.setup) onVideo(Buffer.concat([START_CODE, unit]));
    this.ask('PLAY', this.url, { Range: 'npt=0.000-' }).catch(() => this.socket.destroy());
    // Only said to be heard: the answer does not matter, and a camera may not know the request. Video that stops is noticed by itself.
    this.keepAlive = setInterval(() => this.ask('OPTIONS', this.url).catch(() => undefined), this.keepAliveMs);
  }

  stop(): void {
    if (this.keepAlive) clearInterval(this.keepAlive);
    this.keepAlive = null;
    this.onVideo = null;
    this.pending?.done(null);
    this.socket.destroy();
  }

  private async ask(method: string, uri: string, headers: Record<string, string> = {}): Promise<Reply> {
    let reply = await this.send(method, uri, headers);
    if (reply.status === 401) {
      // The first request never carries the code; a challenge can also be replaced while a stream runs.
      this.challenges = reply.headers.get('www-authenticate') ?? [];
      if (!authorization(this.challenges, method, uri, this.user, this.password)) throw new RtspError('unsupported');
      reply = await this.send(method, uri, headers);
    }
    if (reply.status === 401 || reply.status === 403) throw new RtspError('auth_failed');
    if (reply.status !== 200) throw new RtspError('no_picture');
    return reply;
  }

  private send(method: string, uri: string, headers: Record<string, string>): Promise<Reply> {
    return new Promise((resolve, reject) => {
      if (this.pending || this.socket.destroyed) return reject(new RtspError('no_picture'));
      const sequence = (this.sequence += 1);
      const signed = authorization(this.challenges, method, uri, this.user, this.password);
      const timer = setTimeout(() => this.pending?.done(null), REPLY_MS);
      this.pending = {
        sequence,
        done: (reply) => {
          clearTimeout(timer);
          this.pending = null;
          if (reply) resolve(reply);
          else reject(new RtspError('no_picture'));
        },
      };
      const lines = [`${method} ${uri} RTSP/1.0`, `CSeq: ${sequence}`, 'User-Agent: wrkbench-bridge'];
      if (signed) lines.push(`Authorization: ${signed}`);
      if (this.session) lines.push(`Session: ${this.session}`);
      for (const [name, value] of Object.entries(headers)) lines.push(`${name}: ${value}`);
      this.socket.write(`${lines.join('\r\n')}\r\n\r\n`);
    });
  }

  /** Replies and video share the connection: a video packet starts with "$", a channel and a length. */
  private receive(chunk: Buffer): void {
    this.held = Buffer.concat([this.held, chunk]);
    while (this.held.length >= 4) {
      if (this.held[0] === 0x24) {
        const length = this.held.readUInt16BE(2);
        if (this.held.length < 4 + length) return;
        if (this.held[1] === this.channel && this.unpacker && this.onVideo) {
          const units = this.unpacker.push(this.held.subarray(4, 4 + length));
          if (units.length > 0) this.onVideo(Buffer.concat(units));
        }
        this.held = this.held.subarray(4 + length);
        continue;
      }
      const split = this.held.indexOf('\r\n\r\n');
      if (split < 0) {
        if (this.held.length > MAX_HEADERS) this.socket.destroy();
        return;
      }
      const [first, ...lines] = this.held.subarray(0, split).toString('latin1').split('\r\n');
      const headers = new Map<string, string[]>();
      for (const line of lines) {
        const colon = line.indexOf(':');
        if (colon < 1) continue;
        const name = line.slice(0, colon).trim().toLowerCase();
        headers.set(name, [...(headers.get(name) ?? []), line.slice(colon + 1).trim()]);
      }
      const length = Number(headers.get('content-length')?.[0] ?? 0);
      const status = /^RTSP\/1\.\d (\d{3})/.exec(first)?.[1];
      // Not RTSP, or a reply of an absurd size: whatever this is, it is not the camera.
      if (!/RTSP\/1\.\d/.test(first) || !Number.isInteger(length) || length < 0 || length > MAX_HEADERS) return void this.socket.destroy();
      const whole = split + 4 + length;
      if (this.held.length < whole) return;
      const body = this.held.subarray(split + 4, whole).toString('utf8');
      this.held = this.held.subarray(whole);
      if (status && this.pending && Number(headers.get('cseq')?.[0]) === this.pending.sequence) this.pending.done({ status: Number(status), headers, body });
    }
  }
}
