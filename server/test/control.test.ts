import { createServer, type Server as HttpServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { io, type Socket } from 'socket.io-client';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { BRIDGE_NAMESPACE, CONTROL_NAMESPACE, PROTOCOL_VERSION } from '@filament-tracker/protocol';
import { prisma } from '@/db';
import { attachBridgeGateway } from '@/integrations/bridgeGateway';
import { attachControlGateway } from '@/integrations/controlGateway';
import { attachRealtime } from '@/realtime';
import { hashSecret } from '@/services/tokens';
import { member, startApp } from './http';

/** Pause and light, through a pretend printer control service on a real connection. */

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
type Ack = (reply: unknown) => void;

let app: Awaited<ReturnType<typeof startApp>>;
let http: HttpServer;
let at: string;
let wid: string;
let printer: string;
let other: { wid: string; printer: string };
let asked: unknown[] = [];
let answer: (ack: Ack) => void;
const tokens: Record<string, string> = {};
const open: Socket[] = [];

async function workspaceWithPrinter(name: string, serial: string) {
  const workspace = await prisma.workspace.create({ data: { name } });
  const bridge = await prisma.bridge.create({ data: { workspaceId: workspace.id, name: 'B', capabilities: [] } });
  const machine = await prisma.machine.create({ data: { workspaceId: workspace.id, name: serial } });
  const link = await prisma.printerLink.create({ data: { workspaceId: workspace.id, machineId: machine.id, bridgeId: bridge.id, serial, host: '192.168.1.9' } });
  return { wid: workspace.id, printer: link.id };
}

async function connect(token: string, serials: string[], namespace = CONTROL_NAMESPACE, instanceId = 'pretend-instance'): Promise<Socket> {
  const socket = io(`${at}${namespace}`, { auth: { token, version: 'test', protocol: PROTOCOL_VERSION, instanceId }, transports: ['websocket'], forceNew: true, reconnection: false });
  open.push(socket);
  socket.on('control.do', (request: unknown, ack: Ack) => {
    asked.push(request);
    answer(ack);
  });
  await new Promise<void>((resolve, reject) => {
    socket.on('connect', resolve);
    socket.on('connect_error', reject);
  });
  socket.emit('control.hello', { serials });
  await wait(100);
  return socket;
}

const code = async () => (await app.call('POST', `/workspaces/${wid}/printer-control/pairing`, tokens.admin, {})).body!.code as string;
const pair = (given: string) => app.call('POST', '/control/pair', '', { code: given, version: 'test' });
const pairAndConnect = async (serials = ['SERIAL0001']) => connect((await pair(await code())).body!.token as string, serials);
const pause = (who: string, id = printer, workspace = wid) => app.call('PUT', `/workspaces/${workspace}/printers/${id}/pause`, tokens[who]);
const light = (who: string, on: unknown) => app.call('PUT', `/workspaces/${wid}/printers/${printer}/light`, tokens[who], { on });

beforeAll(async () => {
  app = await startApp();
  http = createServer();
  const realtime = attachRealtime(http);
  attachBridgeGateway(realtime);
  attachControlGateway(realtime);
  await new Promise<void>((resolve) => http.listen(0, '127.0.0.1', resolve));
  at = `http://127.0.0.1:${(http.address() as AddressInfo).port}`;
  ({ wid, printer } = await workspaceWithPrinter('Mine', 'SERIAL0001'));
  other = await workspaceWithPrinter('Theirs', 'SERIAL0009');
  for (const role of ['viewer', 'operator', 'admin']) tokens[role] = await member(`${role}@example.com`, wid, role);
  tokens.outsider = await member('outsider@example.com', null);
  tokens.guest = await member('guest@example.com', wid, 'admin');
  await prisma.user.update({ where: { email: 'guest@example.com' }, data: { isGuest: true } });
});
beforeEach(() => {
  asked = [];
  answer = (ack) => ack({ result: 'accepted', message: 'The printer accepted the pause.' });
});
afterAll(async () => {
  for (const socket of open) socket.close();
  await app.close();
  await new Promise((resolve) => http.close(resolve));
  await prisma.$disconnect();
});

describe('pairing printer control', () => {
  it('is for admins with an account, and a code works once and not after it runs out', async () => {
    for (const who of ['viewer', 'operator', 'guest']) expect((await app.call('POST', `/workspaces/${wid}/printer-control/pairing`, tokens[who], {})).status).toBe(403);
    expect((await app.call('DELETE', `/workspaces/${wid}/printer-control`, tokens.operator)).status).toBe(403);
    const first = await code();
    const both = await Promise.all([pair(first), pair(first)]);
    expect(both.map(({ status }) => status).sort()).toEqual([200, 400]);
    const late = await code();
    await prisma.printerControl.update({ where: { workspaceId: wid }, data: { pairingExpiresAt: new Date(Date.now() - 1) } });
    expect((await pair(late)).status).toBe(400);
  });

  it('keeps bridges and printer control apart: neither token opens the other connection', async () => {
    const token = (await pair(await code())).body!.token as string;
    await expect(connect(token, [], BRIDGE_NAMESPACE)).rejects.toThrow('unauthorized');
    await prisma.bridge.updateMany({ where: { workspaceId: wid }, data: { tokenHash: hashSecret('b'.repeat(40)) } });
    await expect(connect('b'.repeat(40), [])).rejects.toThrow('unauthorized');
  });
});

describe('pausing and switching the light', () => {
  it('sends nothing, and says so, when printer control is not connected', async () => {
    const reply = await pause('operator');
    expect(reply.status).toBe(409);
    expect(reply.body!.error).toContain('nothing was sent');
  });

  it('lets operators and admins ask, tells the service which printer by serial number, and keeps a record', async () => {
    await pairAndConnect();
    expect((await pause('operator')).body).toMatchObject({ result: 'accepted' });
    expect((await light('admin', false)).status).toBe(200);
    expect(asked).toEqual([{ action: 'pause', serial: 'SERIAL0001' }, { action: 'light', serial: 'SERIAL0001', on: false }]);
    expect((await light('admin', 'yes')).status).toBe(400);
    for (const who of ['viewer', 'guest']) expect((await pause(who)).status).toBe(403);
    expect((await pause('outsider')).status).toBe(404);
    expect(asked).toHaveLength(2);
    await expect.poll(async () => (await prisma.activityLog.findMany({ where: { workspaceId: wid } })).map(({ summary }) => summary)).toEqual(expect.arrayContaining(['Paused the print on SERIAL0001', 'Turned the light of SERIAL0001 off']));
  });

  it('never reaches a printer of another workspace, whatever the service says it has', async () => {
    await pairAndConnect(['SERIAL0001', 'SERIAL0009']);
    expect((await pause('admin', other.printer)).status).toBe(404);
    expect((await pause('admin', other.printer, other.wid)).status).toBe(404);
    expect(asked).toEqual([]);
  });

  it('does not ask about a printer the service does not have', async () => {
    await pairAndConnect(['ANOTHER001']);
    expect((await pause('admin')).status).toBe(409);
    expect(asked).toEqual([]);
  });

  it('says it is not known when the connection drops before the answer, or the answer makes no sense', async () => {
    const socket = await pairAndConnect();
    answer = (ack) => ack({ ok: true });
    expect((await pause('admin')).body).toMatchObject({ result: 'unknown' });
    answer = () => socket.disconnect();
    expect((await pause('admin')).body).toMatchObject({ result: 'unknown' });
    expect(asked).toHaveLength(2);
  });

  it('REV-06: turns a second copy away, and lets the first one reconnect', async () => {
    const token = (await pair(await code())).body!.token as string;
    const first = await connect(token, ['SERIAL0001']);
    await expect(connect(token, ['SERIAL0001'], CONTROL_NAMESPACE, 'another-copy')).rejects.toThrow('duplicate');
    expect(first.connected).toBe(true);
    await connect(token, ['SERIAL0001']);
    expect((await pause('admin')).body).toMatchObject({ result: 'accepted' });
  });

  it('drops the service at once when it is disconnected, and its token stops working', async () => {
    const token = (await pair(await code())).body!.token as string;
    const socket = await connect(token, ['SERIAL0001']);
    expect((await app.call('DELETE', `/workspaces/${wid}/printer-control`, tokens.admin)).status).toBe(204);
    await expect.poll(() => socket.connected).toBe(false);
    expect((await pause('admin')).status).toBe(409);
    await expect(connect(token, ['SERIAL0001'])).rejects.toThrow('unauthorized');
  });
});
