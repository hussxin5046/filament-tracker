import { createServer, type Server as HttpServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { io, type Socket } from 'socket.io-client';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { BRIDGE_NAMESPACE, PROTOCOL_VERSION } from '@filament-tracker/protocol';
import { prisma } from '@/db';
import { attachBridgeGateway } from '@/integrations/bridgeGateway';
import { attachRealtime } from '@/realtime';
import { hashSecret } from '@/services/tokens';
import { member, startApp } from './http';

/** A printer's camera, through a pretend bridge that speaks the real protocol over a real connection. */

const PICTURE = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 0xff, 0xd9]);
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

let app: Awaited<ReturnType<typeof startApp>>;
let http: HttpServer;
let bridge: Socket;
let asked: string[] = [];
let answer: () => unknown = () => ({ ok: true, image: PICTURE });
let wid: string;
let printers: string[] = [];
let other: { wid: string; printer: string };
const tokens: Record<string, string> = {};

async function workspaceWithPrinter(name: string, token: string) {
  const workspace = await prisma.workspace.create({ data: { name } });
  const record = await prisma.bridge.create({ data: { workspaceId: workspace.id, name: 'B', capabilities: [], tokenHash: hashSecret(token) } });
  const links: string[] = [];
  for (const serial of ['SERIAL0001', 'SERIAL0002']) {
    const machine = await prisma.machine.create({ data: { workspaceId: workspace.id, name: serial } });
    links.push((await prisma.printerLink.create({ data: { workspaceId: workspace.id, machineId: machine.id, bridgeId: record.id, serial, host: '192.168.1.9' } })).id);
  }
  return { wid: workspace.id, links };
}

async function connect(token: string, capabilities: string[]): Promise<Socket> {
  const socket = io(`http://127.0.0.1:${(http.address() as AddressInfo).port}${BRIDGE_NAMESPACE}`, {
    auth: { token, protocol: PROTOCOL_VERSION, version: 'test', instanceId: 'pretend-bridge' }, transports: ['websocket'], forceNew: true,
  });
  socket.on('camera.read', ({ printerId }: { printerId: string }, ack: (reply: unknown) => void) => {
    asked.push(printerId);
    ack(answer());
  });
  await new Promise<void>((resolve, reject) => {
    socket.on('connect', () => socket.emit('bridge.hello', { capabilities, printers: [] }, () => resolve()));
    socket.on('connect_error', reject);
  });
  return socket;
}

const see = (who: string, printer = printers[0], workspace = wid) => app.raw('GET', `/workspaces/${workspace}/printers/${printer}/camera`, tokens[who]);
const turn = (who: string, on: unknown, printer = printers[0]) => app.call('PUT', `/workspaces/${wid}/printers/${printer}/camera`, tokens[who], { on });

beforeAll(async () => {
  app = await startApp();
  http = createServer();
  attachBridgeGateway(attachRealtime(http));
  await new Promise<void>((resolve) => http.listen(0, '127.0.0.1', resolve));
  const mine = await workspaceWithPrinter('Mine', 'a'.repeat(40));
  [wid, printers] = [mine.wid, mine.links];
  const theirs = await workspaceWithPrinter('Theirs', 'b'.repeat(40));
  other = { wid: theirs.wid, printer: theirs.links[0] };
  await prisma.printerLink.update({ where: { id: other.printer }, data: { cameraOn: true } });
  for (const role of ['viewer', 'operator', 'admin']) tokens[role] = await member(`${role}@example.com`, wid, role);
  tokens.outsider = await member('outsider@example.com', null);
  tokens.guest = await member('guest@example.com', wid, 'admin');
  await prisma.user.update({ where: { email: 'guest@example.com' }, data: { isGuest: true } });
  bridge = await connect('a'.repeat(40), ['camera.images']);
});
afterAll(async () => {
  bridge.close();
  await app.close();
  await new Promise((resolve) => http.close(resolve));
  await prisma.$disconnect();
});
beforeEach(async () => {
  await wait(1600); // past the moment a picture is shared for
  asked = [];
  answer = () => ({ ok: true, image: PICTURE });
});

describe('a printer\'s camera', () => {
  it('is off until an admin switches it on, and the bridge is not asked while it is off', async () => {
    expect((await see('admin')).status).toBe(403);
    expect(asked).toEqual([]);
    for (const who of ['viewer', 'operator']) expect((await turn(who, true)).status).toBe(403);
    expect((await turn('admin', 'yes')).status).toBe(400);
    expect((await turn('admin', true)).body).toMatchObject({ cameraOn: true });
    const response = await see('viewer');
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('image/jpeg');
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(Buffer.from(await response.arrayBuffer())).toEqual(PICTURE);
  });

  it('is never shown to guests, outsiders or members of another workspace', async () => {
    expect((await see('guest')).status).toBe(403);
    expect((await see('outsider')).status).toBe(404);
    expect((await see('admin', other.printer, other.wid)).status).toBe(404);
    // Another workspace's printer, asked for through one's own.
    expect((await see('admin', other.printer)).status).toBe(404);
    expect((await app.raw('GET', `/workspaces/${wid}/printers/${printers[0]}/camera`, 'nonsense')).status).toBe(401);
    expect(asked).toEqual([]);
  });

  it('stops at once for someone removed, and for everyone when it is switched off', async () => {
    tokens.leaver = await member('leaver@example.com', wid, 'viewer');
    expect((await see('leaver')).status).toBe(200);
    await prisma.membership.deleteMany({ where: { user: { email: 'leaver@example.com' } } });
    expect((await see('leaver')).status).toBe(404);
    await turn('admin', false);
    expect((await see('admin')).status).toBe(403);
    await turn('admin', true);
  });

  it('asks the bridge once for several people looking together, and keeps printers apart', async () => {
    await turn('admin', true, printers[1]);
    const seen = await Promise.all([see('viewer'), see('operator'), see('admin'), see('viewer', printers[1])]);
    expect(seen.map((response) => response.status)).toEqual([200, 200, 200, 200]);
    expect(asked.sort()).toEqual([...printers].sort());
    await wait(1600);
    await see('viewer');
    expect(asked).toHaveLength(3);
  });

  it('passes on only a JPEG of a sensible size', async () => {
    for (const image of [Buffer.from('<html><script>alert(1)</script>'), 'text', Buffer.concat([PICTURE.subarray(0, 7), Buffer.alloc(700_000), PICTURE.subarray(7)])]) {
      answer = () => ({ ok: true, image });
      expect((await see('viewer')).status).toBe(502);
    }
  });

  it('says what to do when there is no picture, and tries again next time', async () => {
    answer = () => ({ ok: false, code: 'no_camera' });
    const refused = await see('viewer');
    expect(refused.status).toBe(409);
    expect(((await refused.json()) as { error: string }).error).toContain('LAN Only Liveview');
    answer = () => ({ ok: true, image: PICTURE });
    expect((await see('viewer')).status).toBe(200);
  });

  it('does not ask a bridge that was started without the camera', async () => {
    bridge.close();
    await wait(200);
    expect((await see('viewer')).status).toBe(503);
    bridge = await connect('a'.repeat(40), ['job.files']);
    const refused = await see('viewer');
    expect(refused.status).toBe(409);
    expect(((await refused.json()) as { error: string }).error).toContain('without its camera option');
    expect(asked).toEqual([]);
  });
}, 30_000);
