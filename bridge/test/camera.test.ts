import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { Duplex } from 'node:stream';
import path from 'node:path';
import tls from 'node:tls';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { simFleet } from '@filament-tracker/protocol/fixtures';
import { BambuSession } from '../src/bambu';
import { Bridge } from '../src/bridge';
import { Camera, JpegSplitter, PictureSplitter, pictureSignIn } from '../src/camera';
import { ConfigStore } from '../src/config';
import { H264Unpacker, RtspVideo, authorization, h264Track } from '../src/rtsp';
import { SIM_CAMERA } from '../src/simCamera';
import { SIM_ACCESS_CODE, Simulator } from '../src/simulate';

// The pretend printers are on this computer, which the bridge would rightly refuse to talk to.
vi.mock('../src/safety', async (original) => ({ ...(await original<typeof import('../src/safety')>()), privateHost: () => true }));

/**
 * The real network code against pretend cameras on this computer. It checks that we speak both routes the way the
 * community describes them; whether a real printer agrees is still to be seen.
 */

const CODE = '12345678';
const VIDEO = readFileSync(path.join(__dirname, 'fixtures/testsrc.h264'));
const hasFfmpeg = spawnSync('ffmpeg', ['-version']).status === 0;
const md5 = (text: string) => createHash('md5').update(text).digest('hex');
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

let dir: string;
let secure: { key: Buffer; cert: Buffer };
const servers: tls.Server[] = [];
const cameras: Camera[] = [];

beforeAll(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'wrkbench-camera-'));
  execFileSync('openssl', ['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes', '-days', '2', '-subj', '/CN=pretend', '-keyout', path.join(dir, 'key.pem'), '-out', path.join(dir, 'cert.pem')], { stdio: 'ignore' });
  secure = { key: readFileSync(path.join(dir, 'key.pem')), cert: readFileSync(path.join(dir, 'cert.pem')) };
});
afterEach(() => {
  cameras.splice(0).forEach((camera) => camera.close());
  servers.splice(0).forEach((server) => server.close());
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

async function listen(onSocket: (socket: tls.TLSSocket) => void): Promise<number> {
  const server = tls.createServer(secure, (socket) => {
    socket.on('error', () => undefined);
    onSocket(socket);
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return (server.address() as AddressInfo).port;
}
/** A port nothing listens on. */
async function closedPort(): Promise<number> {
  const port = await listen(() => undefined);
  await new Promise((resolve) => servers.pop()!.close(resolve));
  return port;
}
function camera(ports: { video: number; pictures: number }, options: { code?: string; accept?: () => boolean; idleMs?: number } = {}): Camera {
  const made = new Camera({ host: '127.0.0.1', accessCode: options.code ?? CODE, accept: options.accept ?? (() => true) }, options.idleMs, ports);
  cameras.push(made);
  return made;
}

/** A P1 or A1: nothing until the right sign-in arrives, then pictures without end. */
async function pictureCamera(state: { connections: number; open: number; heard: Buffer }) {
  return listen((socket) => {
    state.connections += 1;
    state.open += 1;
    let timer: ReturnType<typeof setInterval> | undefined;
    socket.on('close', () => {
      state.open -= 1;
      clearInterval(timer);
    });
    socket.on('data', (data) => {
      state.heard = Buffer.concat([state.heard, data]);
      if (state.heard.subarray(48, 80).toString('ascii').replace(/\0+$/, '') !== CODE) return void socket.end();
      let count = 0;
      timer = setInterval(() => {
        const picture = SIM_CAMERA[count++ % 2];
        const header = Buffer.alloc(16);
        header.writeUInt32LE(picture.length, 0);
        // Cut in an awkward place on purpose.
        socket.write(Buffer.concat([header, picture.subarray(0, 100)]));
        socket.write(picture.subarray(100));
      }, 20);
    });
  });
}

describe('a camera that sends pictures (P1, A1)', () => {
  it('signs in the way the printer expects', () => {
    const message = pictureSignIn(CODE);
    expect(message).toHaveLength(80);
    expect([message.readUInt32LE(0), message.readUInt32LE(4), message.readUInt32LE(8), message.readUInt32LE(12)]).toEqual([0x40, 0x3000, 0, 0]);
    expect(message.subarray(16, 48).toString('ascii')).toBe('bblp'.padEnd(32, '\0'));
    expect(message.subarray(48).toString('ascii')).toBe(CODE.padEnd(32, '\0'));
  });

  it('gives the newest picture over one connection, and lets go when nobody asks', async () => {
    const state = { connections: 0, open: 0, heard: Buffer.alloc(0) };
    const reader = camera({ video: await closedPort(), pictures: await pictureCamera(state) }, { idleMs: 300 });
    const [first, second] = await Promise.all([reader.picture(), reader.picture()]);
    expect(SIM_CAMERA.some((picture) => picture.equals(first))).toBe(true);
    expect(second.byteLength).toBeGreaterThan(0);
    await reader.picture();
    expect(state).toMatchObject({ connections: 1, open: 1 });
    // Nothing but the sign-in was ever sent to the printer.
    expect(state.heard).toHaveLength(80);
    await wait(600);
    expect(state.open).toBe(0);
    expect(reader.inUse).toBe(false);
    await reader.picture();
    expect(state.connections).toBe(2);
  });

  it('says so when the access code is refused', async () => {
    const reader = camera({ video: await closedPort(), pictures: await pictureCamera({ connections: 0, open: 0, heard: Buffer.alloc(0) }) }, { code: 'wrong123' });
    await expect(reader.picture()).rejects.toMatchObject({ code: 'auth_failed' });
  });

  it('sends nothing to a device that is not the printer', async () => {
    const state = { connections: 0, open: 0, heard: Buffer.alloc(0) };
    const reader = camera({ video: await closedPort(), pictures: await pictureCamera(state) }, { accept: () => false });
    await expect(reader.picture()).rejects.toMatchObject({ code: 'identity_changed' });
    await wait(50);
    expect(state.heard).toHaveLength(0);
  });

  it('says there is no camera when neither port answers', async () => {
    await expect(camera({ video: await closedPort(), pictures: await closedPort() }).picture()).rejects.toMatchObject({ code: 'no_camera' });
  });

  it('gives up on a length that cannot be a picture', () => {
    const splitter = new PictureSplitter();
    expect(() => splitter.push(Buffer.alloc(16, 0xff))).toThrow('unsupported');
    expect(() => new PictureSplitter().push(Buffer.alloc(16))).toThrow('unsupported');
  });
});

describe('a bridge', () => {
  const ask = (cameras: boolean, serial: string, accessCode = SIM_ACCESS_CODE) => {
    const store = new ConfigStore(dir);
    const bridge = new Bridge(store, new Simulator(), null, false, cameras);
    const inside = bridge as unknown as { hold(id: string, printer: object): void; cameraPicture(id: string): Promise<Uint8Array> };
    inside.hold('p1', { vendor: 'bambu', serial, host: '192.168.50.11', accessCode });
    return inside.cameraPicture('p1').finally(() => bridge.stop());
  };
  const printing = simFleet().find((printer) => printer.job)!.serial;

  it('sends a picture only when it was started with its camera on, whatever the server asks', async () => {
    await expect(ask(false, printing)).rejects.toMatchObject({ code: 'not_allowed' });
    expect((await ask(true, printing)).byteLength).toBeGreaterThan(1000);
  });
  it('asks no camera while the printer itself is not connected', async () => {
    await expect(ask(true, printing, 'wrong123')).rejects.toMatchObject({ code: 'no_camera' });
  });
});

describe('a printer\'s access code', () => {
  const store = () => new ConfigStore(mkdtempSync(path.join(dir, 'store-')));

  it('REV-03: goes down the same connection whose certificate was checked', async () => {
    let heard = Buffer.alloc(0);
    let connections = 0;
    const server = tls.createServer(secure, (socket) => {
      socket.on('error', () => undefined);
      socket.on('data', (data) => (heard = Buffer.concat([heard, data])));
    });
    server.on('connection', () => (connections += 1));
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(8883, '127.0.0.1', resolve));
    const session = new BambuSession({ vendor: 'bambu', serial: 'SERIAL0001', host: '127.0.0.1', accessCode: CODE }, { onDoc: () => undefined, onStatus: () => undefined, onFingerprint: () => undefined });
    session.start();
    await vi.waitFor(() => expect(heard.includes(CODE)).toBe(true));
    session.stop();
    expect(connections).toBe(1);
  });

  it('REV-04: is dropped, not sent on, when the server moves a printer without a new code', () => {
    const bridge = new Bridge(store(), new Simulator(), null, false, false);
    const inside = bridge as unknown as { apply(config: object): void; store: ConfigStore };
    const move = (host: string, accessCode?: string) => {
      inside.apply({ telemetry: {}, printers: [{ printerId: 'p1', vendor: 'bambu', serial: simFleet()[0].serial, host, accessCode }] });
      return inside.store.data.printers.p1.accessCode;
    };
    expect(move('192.168.50.11', SIM_ACCESS_CODE)).toBe(SIM_ACCESS_CODE);
    expect(move('192.168.50.11')).toBe(SIM_ACCESS_CODE);
    expect(move('192.168.50.66')).toBeUndefined();
    bridge.stop();
  });
});

/** The units of a plain H.264 stream, without their start codes. */
const units = (stream: Buffer): Buffer[] => {
  const marks: Array<{ at: number; size: number }> = [];
  for (let at = 0; at + 3 < stream.length; at += 1) if (stream[at] === 0 && stream[at + 1] === 0 && stream[at + 2] === 1) marks.push({ at: at > 0 && stream[at - 1] === 0 ? at - 1 : at, size: at + 3 });
  return marks.map((mark, index) => stream.subarray(mark.size, marks[index + 1]?.at ?? stream.length));
};
const rtp = (sequence: number, payload: Buffer): Buffer => {
  const header = Buffer.alloc(12);
  header[0] = 0x80;
  header[1] = 96;
  header.writeUInt16BE(sequence & 0xffff, 2);
  return Buffer.concat([header, payload]);
};
/** Units as RTP packets: big ones split, as a real camera does. */
function packets(list: Buffer[], firstSequence = 65_530): Buffer[] {
  const out: Buffer[] = [];
  for (const unit of list) {
    if (unit.length <= 1000) out.push(rtp(firstSequence + out.length, unit));
    else {
      for (let at = 1; at < unit.length; at += 1000) {
        const end = at + 1000 >= unit.length;
        out.push(rtp(firstSequence + out.length, Buffer.concat([Buffer.from([(unit[0] & 0xe0) | 28, (at === 1 ? 0x80 : 0) | (end ? 0x40 : 0) | (unit[0] & 0x1f)]), unit.subarray(at, at + 1000)])));
      }
    }
  }
  return out;
}

/** An X1 or H2: RTSP with a digest sign-in, sending the test video over and over. */
async function videoCamera(state: { requests: string[]; urls: string[] }, { video = true } = {}) {
  return listen((socket) => {
    let timer: ReturnType<typeof setInterval> | undefined;
    let held = '';
    socket.on('close', () => clearInterval(timer));
    socket.on('data', (data) => {
      held += data.toString('latin1');
      for (let end = held.indexOf('\r\n\r\n'); end >= 0; end = held.indexOf('\r\n\r\n')) {
        const request = held.slice(0, end);
        held = held.slice(end + 4);
        const [, method, uri] = /^(\S+) (\S+)/.exec(request)!;
        state.requests.push(request);
        state.urls.push(uri);
        const say = (status: string, headers: string[] = [], body = '') =>
          socket.write([`RTSP/1.0 ${status}`, `CSeq: ${/CSeq: (\d+)/.exec(request)![1]}`, ...headers, ...(body ? [`Content-Length: ${body.length}`] : []), '', body].join('\r\n'));
        const expected = md5(`${md5(`bblp:cam:${CODE}`)}:abc:${md5(`${method}:${uri}`)}`);
        if (/response="(\w+)"/.exec(request)?.[1] !== expected) {
          say('401 Unauthorized', ['WWW-Authenticate: Digest realm="cam", nonce="abc"', 'WWW-Authenticate: Basic realm="cam"']);
        } else if (method === 'DESCRIBE') {
          say('200 OK', [`Content-Base: ${uri}/`, 'Content-Type: application/sdp'], `v=0\r\nm=audio 0 RTP/AVP 97\r\na=control:track2\r\nm=video 0 RTP/AVP 96\r\na=rtpmap:96 ${video ? 'H264' : 'H265'}/90000\r\na=control:track1\r\n`);
        } else if (method === 'SETUP') say('200 OK', ['Transport: RTP/AVP/TCP;unicast;interleaved=0-1', 'Session: 42;timeout=60']);
        else if (method === 'PLAY') {
          say('200 OK', ['Session: 42']);
          const all = units(VIDEO);
          let sequence = 65_530;
          let next = 0;
          timer = setInterval(() => {
            for (const packet of packets([all[next++ % all.length]], sequence)) {
              sequence += 1;
              const frame = Buffer.from([0x24, 0, 0, 0]);
              frame.writeUInt16BE(packet.length, 2);
              socket.write(Buffer.concat([frame, packet]));
            }
          }, 20);
        } else say('200 OK');
      }
    });
  });
}

describe('a camera that sends video (X1, P2S, H2, X2)', () => {
  it('puts split, bundled and plain units back together', () => {
    const list = units(VIDEO);
    expect(list.length).toBeGreaterThan(10);
    const unpacker = new H264Unpacker(96);
    const back = Buffer.concat(packets(list).flatMap((packet) => unpacker.push(packet)));
    expect(back).toEqual(Buffer.concat(list.flatMap((unit) => [Buffer.from([0, 0, 0, 1]), unit])));
    const bundle = Buffer.concat([Buffer.from([24, 0, 3, 7, 1, 2, 0, 2, 8, 9])]);
    expect(Buffer.concat(new H264Unpacker(96).push(rtp(1, bundle)))).toEqual(Buffer.from([0, 0, 0, 1, 7, 1, 2, 0, 0, 0, 1, 8, 9]));
  });

  it('leaves out a unit with a packet missing, and survives nonsense', () => {
    const unpacker = new H264Unpacker(96);
    const split = packets([Buffer.concat([Buffer.from([0x65]), Buffer.alloc(2500, 7)])], 1);
    expect(split).toHaveLength(3);
    expect([split[0], split[2]].flatMap((packet) => unpacker.push(packet))).toEqual([]);
    for (const nonsense of [Buffer.alloc(0), Buffer.alloc(12, 0xff), rtp(9, Buffer.from([24, 255, 255, 1])), rtp(10, Buffer.from([28, 0x40]))]) expect(unpacker.push(nonsense)).toEqual([]);
  });

  it('reads the stream\'s description and signs each request', () => {
    expect(h264Track('v=0\r\nm=video 0 RTP/AVP 96\r\na=rtpmap:96 H264/90000\r\na=fmtp:96 sprop-parameter-sets=Z0I=,aM4=\r\na=control:track1\r\n')).toEqual({ control: 'track1', payloadType: 96, setup: [Buffer.from('Z0I=', 'base64'), Buffer.from('aM4=', 'base64')] });
    expect(h264Track('v=0\r\nm=audio 0 RTP/AVP 97\r\n')).toBeNull();
    expect(authorization([], 'PLAY', 'x', 'bblp', CODE)).toBeNull();
    expect(authorization(['Basic realm="a"'], 'PLAY', 'x', 'bblp', CODE)).toBe(`Basic ${Buffer.from(`bblp:${CODE}`).toString('base64')}`);
  });

  it.skipIf(!hasFfmpeg)('turns the video into pictures, and never says the access code out loud', async () => {
    const state = { requests: [] as string[], urls: [] as string[] };
    const port = await videoCamera(state);
    const reader = camera({ video: port, pictures: await closedPort() });
    const first = Buffer.from(await reader.picture());
    expect(first.subarray(0, 3)).toEqual(Buffer.from([0xff, 0xd8, 0xff]));
    // A new one about every second. The test video repeats, so a later one may happen to look the same.
    let changed = false;
    for (let tries = 0; tries < 40 && !changed; tries += 1) {
      await wait(200);
      changed = !Buffer.from(await reader.picture()).equals(first);
    }
    expect(changed).toBe(true);
    expect(state.urls[0]).toBe(`rtsps://127.0.0.1:${port}/streaming/live/1`);
    expect(state.requests.map((request) => request.split(' ')[0])).toEqual(['DESCRIBE', 'DESCRIBE', 'SETUP', 'PLAY']);
    expect(state.requests.join('\n')).not.toContain(CODE);
  }, 20_000);

  it('says so when the access code is refused, or the video is of another kind', async () => {
    const pictures = await closedPort();
    await expect(camera({ video: await videoCamera({ requests: [], urls: [] }), pictures }, { code: 'wrong123' }).picture()).rejects.toMatchObject({ code: 'auth_failed' });
    await expect(camera({ video: await videoCamera({ requests: [], urls: [] }, { video: false }), pictures }).picture()).rejects.toMatchObject({ code: 'unsupported' });
  });

  it('CAM-01: keeps the video when the camera does not know the keep-alive request', async () => {
    const socket = new Duplex({ read: () => undefined, write: (chunk, _encoding, done) => {
      const sequence = /CSeq: (\d+)/.exec(String(chunk))![1];
      socket.push(`RTSP/1.0 ${String(chunk).startsWith('PLAY') ? '200 OK' : '501 Not Implemented'}\r\nCSeq: ${sequence}\r\n\r\n`);
      done();
    } });
    const video = new RtspVideo(socket, 'rtsps://x/live', 'bblp', CODE, 20);
    video.play(() => undefined);
    await wait(150);
    expect(socket.destroyed).toBe(false);
    video.stop();
    expect(socket.destroyed).toBe(true);
  });

  it('CAM-02: counts as in use from the moment it starts connecting', async () => {
    const reader = camera({ video: await closedPort(), pictures: await pictureCamera({ connections: 0, open: 0, heard: Buffer.alloc(0) }) });
    expect(reader.inUse).toBe(false);
    const first = reader.picture();
    expect(reader.inUse).toBe(true);
    await first;
    expect(reader.inUse).toBe(true);
  });

  it('CAM-03: a camera that is slow to connect is still let go when nobody looks any more', async () => {
    vi.useFakeTimers();
    try {
      const reader = new Camera({ host: '192.168.50.11', accessCode: CODE, accept: () => true });
      const stop = vi.fn();
      let connected = (_feed: object) => {};
      const inside = reader as unknown as { openVideo(): Promise<object>; listener(feed: object): { got(pictures: Buffer[]): void } };
      inside.openVideo = () => new Promise((resolve) => (connected = resolve));
      const first = reader.picture();
      await vi.advanceTimersByTimeAsync(30_000);
      const feed = { over: null, stop };
      connected(feed);
      await vi.advanceTimersByTimeAsync(0);
      inside.listener(feed).got([SIM_CAMERA[0]]);
      await first;
      await vi.advanceTimersByTimeAsync(60_000);
      expect(stop).toHaveBeenCalled();
      reader.close();
    } finally {
      vi.useRealTimers();
    }
  });

  it('says so when ffmpeg is not installed', async () => {
    vi.stubEnv('PATH', dir);
    await expect(camera({ video: await videoCamera({ requests: [], urls: [] }), pictures: 1 }).picture()).rejects.toMatchObject({ code: 'no_ffmpeg' });
    vi.unstubAllEnvs();
  });

  it('cuts ffmpeg\'s output into pictures wherever it breaks', () => {
    const splitter = new JpegSplitter();
    const stream = Buffer.concat([...SIM_CAMERA]);
    const found: Buffer[] = [];
    for (let at = 0; at < stream.length; at += 7) found.push(...splitter.push(stream.subarray(at, at + 7)));
    expect(found).toEqual([...SIM_CAMERA]);
  });
});
