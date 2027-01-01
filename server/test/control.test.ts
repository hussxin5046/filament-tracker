import { randomUUID } from 'node:crypto';
import { createServer, type Server as HttpServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { io, type Socket } from 'socket.io-client';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { BRIDGE_NAMESPACE, CONTROL_NAMESPACE, PROTOCOL_VERSION } from '@filament-tracker/protocol';
import { simDocument, simFleet } from '@filament-tracker/protocol/fixtures';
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

async function connect(token: string, serials: string[], namespace = CONTROL_NAMESPACE, instanceId = 'pretend-instance', can: string[] | null = ['files']): Promise<Socket> {
  const socket = io(`${at}${namespace}`, { auth: { token, version: 'test', protocol: PROTOCOL_VERSION, instanceId }, transports: ['websocket'], forceNew: true, reconnection: false });
  open.push(socket);
  socket.on('control.files', (request: unknown, ack: Ack) => {
    asked.push(request);
    answer(ack);
  });
  socket.on('control.do', (request: unknown, ack: Ack) => {
    asked.push(request);
    answer(ack);
  });
  await new Promise<void>((resolve, reject) => {
    socket.on('connect', resolve);
    socket.on('connect_error', reject);
  });
  if (can) socket.emit('control.hello', { serials, can });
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
    const socket = await pairAndConnect();
    expect((await pause('operator')).body).toMatchObject({ result: 'accepted' });
    expect((await light('admin', false)).status).toBe(200);
    expect(asked).toEqual([{ action: 'pause', serial: 'SERIAL0001' }, { action: 'light', serial: 'SERIAL0001', on: false }]);
    expect((await light('admin', 'yes')).status).toBe(400);
    for (const who of ['viewer', 'guest']) expect((await pause(who)).status).toBe(403);
    expect((await pause('outsider')).status).toBe(404);
    expect(asked).toHaveLength(2);
    await expect.poll(async () => (await prisma.activityLog.findMany({ where: { workspaceId: wid } })).map(({ summary }) => summary)).toEqual(expect.arrayContaining(['Paused the print on SERIAL0001', 'Turned the light of SERIAL0001 off']));

    // Speed, fans and moving go only to a service that says it knows them.
    asked = [];
    const put = (what: string, body: object) => app.call('PUT', `/workspaces/${wid}/printers/${printer}/${what}`, tokens.operator, body);
    expect((await put('home', {})).status).toBe(422);
    expect(asked).toEqual([]);
    socket.emit('control.hello', { serials: ['SERIAL0001'], can: ['files', 'adjust'] });
    await expect.poll(async () => (await put('home', {})).status).toBe(200);
    asked = [];
    await put('speed', { speed: 'sport' });
    await put('fan', { fan: 'aux', percent: 50 });
    await put('move', { direction: 'up', mm: 10 });
    expect(asked).toEqual([{ action: 'speed', serial: 'SERIAL0001', speed: 'sport' }, { action: 'fan', serial: 'SERIAL0001', fan: 'aux', percent: 50 }, { action: 'move', serial: 'SERIAL0001', direction: 'up', mm: 10 }]);
    expect((await put('move', { direction: 'up', mm: 100 })).status).toBe(400);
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

describe('sliced files', () => {
  const id = '3f0c1d3e-6a53-4a4f-9a3f-0d6f7a1b2c3d';
  /** Set-up codes may only be tried ten times in ten minutes, and the tests above use those up. */
  const connectFiles = async (can?: string[] | null) => {
    const token = 'f'.repeat(40);
    await prisma.printerControl.upsert({ where: { workspaceId: wid }, create: { workspaceId: wid, tokenHash: hashSecret(token) }, update: { tokenHash: hashSecret(token) } });
    return connect(token, ['SERIAL0001'], CONTROL_NAMESPACE, 'pretend-instance', can);
  };
  const begin = (who: string, body: object = { name: 'Bracket.3mf', bytes: 5 }, workspace = wid) => app.call('PUT', `/workspaces/${workspace}/printer-control/uploads`, tokens[who], body);
  const piece = (who: string, data: string | Uint8Array<ArrayBuffer>, offset = 0) =>
    fetch(`${app.base}/workspaces/${wid}/printer-control/uploads/${id}?offset=${offset}`, { method: 'PUT', headers: { authorization: `Bearer ${tokens[who]}`, 'content-type': 'application/octet-stream' }, body: data });
  const finish = (who: string) => app.call('PUT', `/workspaces/${wid}/printer-control/files/${id}`, tokens[who], {});

  it('are passed on for operators and above, and only the finished file is in Activity', async () => {
    const started = new Date();
    await connectFiles();
    answer = (ack) => ack({ ok: true, id });
    expect((await begin('operator')).body).toEqual({ id });
    for (const who of ['viewer', 'guest']) expect((await begin(who)).status).toBe(403);
    expect((await begin('outsider')).status).toBe(404);
    expect((await begin('operator', undefined, other.wid)).status).toBe(404);
    expect((await begin('operator', { name: 'Big.3mf', bytes: 501 * 1024 * 1024 })).status).toBe(400);
    expect(asked).toEqual([{ action: 'begin', name: 'Bracket.3mf', bytes: 5, by: expect.any(String) }]);

    answer = (ack) => ack({ ok: true, offset: 5 });
    expect(await (await piece('operator', 'hello')).json()).toEqual({ offset: 5 });
    expect(asked[1]).toEqual({ action: 'piece', id, offset: 0, data: Buffer.from('hello') });
    expect((await piece('viewer', 'hello')).status).toBe(403);
    expect((await piece('operator', new Uint8Array(1024 * 1024 + 1))).status).toBe(413);
    expect(asked).toHaveLength(2);

    answer = (ack) => ack({ ok: true, name: 'Bracket.3mf' });
    expect((await finish('operator')).body).toEqual({ name: 'Bracket.3mf' });
    await wait(100);
    const logged = await prisma.activityLog.findMany({ where: { workspaceId: wid, createdAt: { gte: started } }, select: { summary: true } });
    expect(logged).toEqual([{ summary: 'Added the sliced file Bracket.3mf' }]);
  });

  it('tell a no from a try again, and refuse an answer that makes no sense', async () => {
    const socket = await connectFiles();
    answer = (ack) => ack({ ok: false, message: 'That file has not been sliced.' });
    expect(await finish('operator')).toMatchObject({ status: 422, body: { error: 'That file has not been sliced.' } });
    answer = (ack) => ack({ ok: true, page: 'javascript:alert(1)', files: [] });
    expect((await app.call('GET', `/workspaces/${wid}/printer-control/files`, tokens.viewer)).status).toBe(502);
    answer = (ack) => ack({ ok: true, picture: Buffer.from('<svg onload=alert(1)>') });
    expect((await app.call('GET', `/workspaces/${wid}/printer-control/files/0123456789abcdef/picture`, tokens.viewer)).status).toBe(502);
    socket.close();
    await wait(100);
    expect((await finish('operator')).status).toBe(409);
  });

  it('are not offered by a version that does not know them', async () => {
    await connectFiles([]);
    expect((await app.call('GET', `/workspaces/${wid}/printer-control`, tokens.viewer)).body).toMatchObject({ online: true, files: false });
    expect((await begin('operator')).status).toBe(422);
    // Between connecting and saying what it can do, an upload going on must wait and not be given up.
    await connectFiles(null);
    expect((await begin('operator')).status).toBe(409);
    expect(asked).toEqual([]);
  });
});

describe('asking for what needs a passkey', () => {
  it('passes on only a person\'s own answer to their own question, and their own passkeys', async () => {
    const userOf = async (who: string) => (await prisma.user.findUniqueOrThrow({ where: { email: `${who}@example.com` } })).id;
    for (const who of ['operator', 'admin']) {
      await prisma.passkey.create({ data: { userId: await userOf(who), credentialId: `key-${who}`, publicKey: Buffer.from('pub'), counter: 0, name: 'Phone', site: 'localhost' } });
    }
    // Not through a set-up code: only so many of those may be tried.
    const token = `wbc_${'z'.repeat(40)}`;
    const waiting = { tokenHash: hashSecret(token) };
    await prisma.printerControl.upsert({ where: { workspaceId: wid }, create: { workspaceId: wid, ...waiting }, update: waiting });
    const socket = await connect(token, ['SERIAL0001']);
    const id = randomUUID();
    const question = { title: 'Cancel the print on X?', lines: [], checks: [], problems: [] };
    socket.on('control.approval', (request: { action: string }, ack: Ack) => {
      asked.push(request);
      ack(request.action === 'ask' ? { ok: true, question, page: 'https://p.example', approve: { id, challenge: 'abc', site: 'localhost', passkeys: ['key-operator'] } } : request.action === 'answer' ? { result: 'accepted', message: 'Done.' } : { ok: true });
    });
    const put = (who: string, what: string, body: object) => app.call('PUT', `/workspaces/${wid}/${what}`, tokens[who], body);
    const ask = (who: string) => put(who, `printers/${printer}/ask`, { task: { do: 'stop' } });
    const approve = (who: string, key: string) => put(who, `printers/${printer}/approve`, { id, passkey: { id: key, rawId: key, type: 'public-key', response: { clientDataJSON: 'a', authenticatorData: 'a', signature: 'a' } } });
    expect((await ask('operator')).status).toBe(422);
    socket.emit('control.hello', { serials: ['SERIAL0001'], can: ['files', 'adjust', 'approve'] });
    await expect.poll(async () => (await ask('operator')).status).toBe(200);
    for (const who of ['viewer', 'guest']) expect((await ask(who)).status).toBe(403);
    expect(asked.at(-1)).toEqual({ action: 'ask', serial: 'SERIAL0001', task: { do: 'stop' }, passkeys: ['key-operator'] });
    asked = [];
    expect((await approve('admin', 'key-admin')).status).toBe(409);
    expect((await approve('operator', 'key-admin')).status).toBe(409);
    expect(asked).toEqual([]);
    expect((await approve('operator', 'key-operator')).body).toMatchObject({ result: 'accepted' });
    expect((await approve('operator', 'key-operator')).status).toBe(409);
    asked = [];
    expect((await put('operator', 'printer-control/passkeys', {})).status).toBe(204);
    expect(asked).toEqual([expect.objectContaining({ action: 'offer', id: 'key-operator', site: 'localhost' })]);
    await expect.poll(async () => (await prisma.activityLog.findMany({ where: { workspaceId: wid } })).map(({ summary }) => summary)).toContain('Approved with a passkey: Cancel the print on X');
  });

  it('saves an approved print before passing it on, drops it when nothing starts, and still knows it after a restart', async () => {
    const socket = open.at(-1)!;
    const { machineId } = await prisma.printerLink.findUniqueOrThrow({ where: { id: printer } });
    const job = await prisma.job.create({ data: { workspaceId: wid, name: 'Two clips', fileKey: 'f'.repeat(16) } });
    const waiting = async () => (await prisma.printStart.findMany({ where: { printerLinkId: printer, runId: null } })).map(({ id }) => id);
    let result = 'refused';
    let savedFirst: string[] = [];
    socket.off('control.approval');
    socket.on('control.approval', async (request: { action: string }, ack: Ack) => {
      if (request.action === 'answer') {
        savedFirst = await waiting();
        return ack({ result, message: '' });
      }
      const question = { title: 'Print "clip" on X?', print: 'clip', lines: [], checks: [], problems: [], filaments: [{ id: 1, material: 'PLA', colour: null, grams: 12, slot: '0:1' }] };
      ack({ ok: true, question, page: 'https://p.example', approve: { id: randomUUID(), challenge: 'abc', site: 'localhost', passkeys: ['key-operator'] } });
    });
    const put = (what: string, body: object) => app.call('PUT', `/workspaces/${wid}/printers/${printer}/${what}`, tokens.operator, body);
    const ask = (jobId: string) => put('ask', { task: { do: 'print', file: '0'.repeat(16), plate: 1 }, jobId });
    const print = async () => {
      const { id } = (await ask(job.id)).body!.approve as { id: string };
      const key = 'key-operator';
      expect((await put('approve', { id, passkey: { id: key, rawId: key, type: 'public-key', response: { clientDataJSON: 'a', authenticatorData: 'a', signature: 'a' } } })).body).toMatchObject({ result });
      expect(savedFirst).toContain(id);
      return id;
    };
    expect((await ask('not-a-job')).status).toBe(409);
    await print();
    expect(await waiting()).toEqual([]);
    result = 'accepted';
    const failed = await print();
    expect(await waiting()).toEqual([failed]);
    socket.emit('control.start', { serial: 'SERIAL0001', start: null, notStarted: failed });
    await expect.poll(waiting).toEqual([]);
    await print();
    expect((await prisma.job.findUniqueOrThrow({ where: { id: job.id } })).machineId).toBe(machineId);
    const last = await print();
    expect(await waiting()).toEqual([last]);
    // One approved through Claude is told by the service, more than once after a break, and takes its place the same way.
    const told = { serial: 'SERIAL0001', start: { title: 'clip', going: true, message: '' }, print: { id: randomUUID(), filaments: [] } };
    for (const _ of [1, 2]) socket.emit('control.start', told);
    await expect.poll(waiting).toEqual([told.print.id]);
    socket.emit('control.start', { ...told, start: null, print: undefined, notStarted: told.print.id });
    await expect.poll(waiting).toEqual([]);
    await print();

    // As after a restart: nothing that was held in memory is left.
    vi.resetModules();
    const { reconcileRun } = await import('@/integrations/runs');
    const { bambuAdapter, readBambu } = await import('@/integrations/bambu/normalize');
    const sim = { ...simFleet()[0], state: 'RUNNING' as const, job: { name: 'clip', percent: 0, remainingMinutes: 60, layer: 0, totalLayers: 10 } };
    const read = vi.fn(async () => null);
    await reconcileRun({ linkId: printer, workspaceId: wid, machineId, machineName: 'X', serial: 'SERIAL0001', adapter: bambuAdapter }, readBambu(simDocument(sim)), simDocument(sim), read);
    expect(await prisma.printerRun.findFirstOrThrow({ where: { printerLinkId: printer } })).toMatchObject({ jobId: job.id, usageSource: 'approval', filaments: [expect.objectContaining({ grams: 12, feeder: 'ams:0', position: 2 })] });
    expect(read).not.toHaveBeenCalled();
    expect(await waiting()).toEqual([]);
  });
});
