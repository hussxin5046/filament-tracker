import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { Server, type Socket } from 'socket.io';
import { verifyRegistrationResponse } from '@simplewebauthn/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ApprovalReply, ControlStart, ControlTask } from '@filament-tracker/protocol';
import { FakePasskey } from '../../server/test/fakeAuthenticator';
import { simulated, startService } from '../src/service';
import type { SimPrinters } from '../src/simulate';
import { temporaryFolder, writeSliced } from './helpers';
import { buildCommand } from '../src/commands';

/** The always-on service connected to a pretend Wrkbench. */

const url = 'https://printers.example.com';
const password = 'correct horse battery';
const token = 'wbc_'.padEnd(44, 'a');
const open: Array<() => Promise<unknown>> = [];
afterEach(async () => {
  for (const close of open.splice(0).reverse()) await close();
});

async function wrkbench() {
  const http = createServer(async (request, response) => {
    let body = '';
    for await (const chunk of request) body += String(chunk);
    const good = request.url === '/api/control/pair' && (JSON.parse(body) as { code: string }).code === 'GOOD-CODE-1234';
    response.writeHead(good ? 200 : 400, { 'content-type': 'application/json' });
    response.end(JSON.stringify(good ? { token, workspaceName: '<b>Shed</b>' } : { error: 'That set-up code is not valid.' }));
  });
  const io = new Server(http);
  const hello = new Promise<{ socket: Socket; serials: string[] }>((resolve) => {
    io.of('/control').use((socket, next) => next(socket.handshake.auth.token === token ? undefined : new Error('unauthorized')));
    io.of('/control').on('connection', (socket) => socket.on('control.hello', ({ serials }: { serials: string[] }) => resolve({ socket, serials })));
  });
  await new Promise<void>((resolve) => http.listen(0, '127.0.0.1', resolve));
  open.push(async () => io.close());
  return { at: `http://127.0.0.1:${(http.address() as AddressInfo).port}`, hello };
}

async function service(dir = temporaryFolder()) {
  let printers!: SimPrinters;
  const running = await startService({ url, password, port: 0, dir }, (...folders) => {
    const machines = simulated(...folders);
    printers = machines.printers as SimPrinters;
    return machines;
  });
  open.push(running.close);
  const post = (place: string, form: Record<string, string>, headers: Record<string, string> = {}) =>
    fetch(`http://127.0.0.1:${running.port}${place}`, { method: 'POST', redirect: 'manual', body: new URLSearchParams(form), headers: { origin: url, ...headers } });
  const cookie = (await post('/', { password })).headers.get('set-cookie')!.split(';')[0];
  const page = async () => (await fetch(`http://127.0.0.1:${running.port}/`, { headers: { cookie } })).text();
  const at = (place: string, init: RequestInit = {}) => fetch(`http://127.0.0.1:${running.port}${place}`, { redirect: 'manual', ...init });
  return { dir, printers, post, cookie, page, at };
}

async function connected() {
  const server = await wrkbench();
  const control = await service();
  expect((await control.post('/wrkbench', { server: server.at, code: 'GOOD-CODE-1234' }, { cookie: control.cookie })).status).toBe(303);
  const { socket, serials } = await server.hello;
  const ask = (request: unknown) => socket.timeout(5000).emitWithAck('control.do', request) as Promise<{ result: string; message: string }>;
  const printing = [...control.printers.fleet.values()].find(({ state }) => state === 'RUNNING')!;
  const files = (request: unknown) => socket.timeout(5000).emitWithAck('control.files', request) as Promise<{ ok: boolean; message?: string; [key: string]: unknown }>;
  return { ...control, socket, serials, ask, files, printing };
}

describe('the connection to Wrkbench', () => {
  it('is made from the page, by someone signed in, and is kept privately', async () => {
    const server = await wrkbench();
    const control = await service();
    await control.post('/wrkbench', { server: server.at, code: 'GOOD-CODE-1234' });
    expect((await control.post('/wrkbench', { server: server.at, code: 'GOOD-CODE-1234' }, { cookie: control.cookie, origin: 'https://evil.example' })).status).toBe(403);
    expect(await (await control.post('/wrkbench', { server: server.at, code: 'WRONG' }, { cookie: control.cookie })).text()).toContain('That set-up code is not valid.');
    expect(await control.page()).toContain('Set-up code');
    await control.post('/wrkbench', { server: server.at, code: 'GOOD-CODE-1234' }, { cookie: control.cookie });
    await server.hello;
    expect(await control.page()).toContain('Connected to <strong>&#60;b&#62;Shed');
    const file = path.join(control.dir, 'wrkbench-link.json');
    expect(JSON.parse(readFileSync(file, 'utf8'))).toMatchObject({ token });
    expect(statSync(file).mode & 0o077).toBe(0);
    await control.post('/wrkbench/forget', {}, { cookie: control.cookie });
    expect(await control.page()).toContain('Set-up code');
  });

  it('pauses a print once and switches the light, on its own printers', async () => {
    const { ask, serials, printing, printers } = await connected();
    expect(serials).toContain(printing.serial);
    const twice = await Promise.all([ask({ action: 'pause', serial: printing.serial }), ask({ action: 'pause', serial: printing.serial })]);
    expect(twice.map(({ result }) => result).sort()).toEqual(['accepted', 'refused']);
    expect((await ask({ action: 'pause', serial: printing.serial })).message).toContain('already paused');
    expect(await ask({ action: 'light', serial: printing.serial, on: false })).toMatchObject({ result: 'accepted' });
    expect(printers.sent.map(({ command }) => command)).toEqual([{ kind: 'pause' }, { kind: 'light', on: false }]);
  });

  it('changes speed only during a print, and moves a printer only between prints and where it knows its place', async () => {
    const { ask, printing, printers } = await connected();
    const idle = [...printers.fleet.values()].find(({ name }) => name === 'P1S Sim')!.serial;
    const a1 = [...printers.fleet.values()].find(({ name }) => name === 'A1 Sim')!.serial;
    const { serial } = printing;
    for (const request of [
      { action: 'speed', serial: idle, speed: 'sport' }, { action: 'home', serial }, { action: 'move', serial, direction: 'up', mm: 10 },
      { action: 'move', serial: idle, direction: 'up', mm: 50 }, { action: 'fan', serial: idle, fan: 'part', percent: 55 }, { action: 'fan', serial: a1, fan: 'aux', percent: 50 },
    ]) expect(await ask(request)).toMatchObject({ result: 'refused' });
    expect(printers.sent).toEqual([]);
    for (const request of [
      { action: 'speed', serial, speed: 'sport' }, { action: 'fan', serial, fan: 'aux', percent: 50 }, { action: 'home', serial: idle },
      { action: 'move', serial: idle, direction: 'up', mm: 10 }, { action: 'move', serial: a1, direction: 'up', mm: 1 },
    ]) expect(await ask(request)).toMatchObject({ result: 'accepted' });
    // Up is a smaller Z where the bed rises, and a larger one where the nozzle does.
    expect(printers.sent.map(({ command }) => JSON.stringify(buildCommand(command, '1')))).toEqual([
      expect.stringContaining('"print_speed","param":"3"'), expect.stringContaining('M106 P2 S127'), expect.stringContaining('G28'),
      expect.stringContaining('G1 Z-10.0 F900'), expect.stringContaining('G1 Z1.0 F900'),
    ]);
  });

  it('refuses everything outside its fixed list, whatever Wrkbench sends', async () => {
    const { ask, printing, printers } = await connected();
    const { serial } = printing;
    const requests = [
      { action: 'resume', serial }, { action: 'stop', serial }, { action: 'start', serial, file: 'x.3mf' }, { action: 'heat', serial, celsius: 60 },
      { action: 'gcode', serial, line: 'M104 S250' }, { action: 'light', serial, on: 'M104 S250' }, { action: 'pause', serial: 'NOTMINE0001' }, { action: 'pause' }, null, 'pause',
    ];
    for (const request of requests) expect(await ask(request)).toMatchObject({ result: 'refused' });
    expect(printers.sent).toEqual([]);
  });
});

/** As `connected`, with a passkey offered by Wrkbench and trusted on the service's page. */
async function approving() {
  const control = await connected();
  const origin = 'https://wrkbench.example';
  const passkey = new FakePasskey({ origin, site: 'wrkbench.example' });
  const made = await verifyRegistrationResponse({ response: passkey.create({ challenge: 'AAAA', user: { id: 'AAAA' } }) as never, expectedChallenge: 'AAAA', expectedOrigin: origin, expectedRPID: 'wrkbench.example' });
  const { id, publicKey } = made.registrationInfo!.credential;
  const approval = <T>(request: unknown) => control.socket.timeout(5000).emitWithAck('control.approval', request) as Promise<T>;
  const question = async (serial: string, task: unknown) => approval<Extract<ApprovalReply<'ask'>, { ok: true }> & { message?: string }>({ action: 'ask', serial, task, passkeys: [id] });
  const answer = (asked: { id: string; challenge: string }, by = passkey) => approval<{ result: string; message: string }>({ action: 'answer', id: asked.id, passkey: by.get(asked) });
  const offer = (key = publicKey) => approval({ action: 'offer', id, publicKey: Buffer.from(key).toString('base64url'), site: 'wrkbench.example', origins: [origin], name: '<i>Phone</i>', person: 'Sam' });
  const change = (action: 'trust' | 'remove', headers: Record<string, string> = { cookie: control.cookie }) => control.post(`/passkeys/${action}`, { id }, headers);
  const does = async (serial: string, task: ControlTask) => {
    const asked = await question(serial, task);
    return asked.approve ? answer(asked.approve) : { result: 'refused', message: asked.question.problems.join() };
  };
  const at = (name: string) => [...control.printers.fleet.values()].find((printer) => printer.name === name)!;
  return { ...control, passkey, question, answer, offer, change, does, at };
}

describe('what needs a passkey', () => {
  it('counts only once the passkey is trusted on the service\'s own page, and each answer once', async () => {
    const { printing, printers, passkey, question, answer, offer, change, page } = await approving();
    const { serial } = printing;
    expect((await question(serial, { do: 'stop' })).approve).toBeNull();
    await offer();
    expect((await question(serial, { do: 'stop' })).approve).toBeNull();
    expect(await page()).toContain('&#60;i&#62;Phone');
    await change('trust', {});
    expect((await question(serial, { do: 'stop' })).approve).toBeNull();
    await change('trust');
    // Another key offered under the same id changes nothing.
    await offer(new Uint8Array(77));

    const first = (await question(serial, { do: 'stop' })).approve!;
    const second = (await question(serial, { do: 'stop' })).approve!;
    expect(await answer(first)).toMatchObject({ result: 'refused' });
    expect(await answer({ id: second.id, challenge: first.challenge })).toMatchObject({ result: 'refused' });
    const stranger = new FakePasskey(passkey.options);
    stranger.id.set(passkey.id);
    expect(await answer((await question(serial, { do: 'stop' })).approve!, stranger)).toMatchObject({ result: 'refused' });
    passkey.options.verifiesUser = false;
    expect(await answer((await question(serial, { do: 'stop' })).approve!)).toMatchObject({ result: 'refused' });
    passkey.options.verifiesUser = true;
    const late = (await question(serial, { do: 'stop' })).approve!;
    vi.spyOn(Date, 'now').mockReturnValueOnce(Date.now() + 4 * 60_000);
    expect(await answer(late)).toMatchObject({ result: 'refused' });
    vi.restoreAllMocks();
    const removed = (await question(serial, { do: 'stop' })).approve!;
    await change('remove');
    expect(await answer(removed)).toMatchObject({ result: 'refused' });
    expect(printers.sent).toEqual([]);

    await offer();
    await change('trust');
    const good = (await question(serial, { do: 'stop' })).approve!;
    expect(await answer(good)).toMatchObject({ result: 'accepted' });
    expect(await answer(good)).toMatchObject({ result: 'refused' });
    expect(printers.sent.map(({ command }) => command)).toEqual([{ kind: 'stop' }]);
  });

  it('is refused when the printer has changed since the question', async () => {
    const { printing, printers, question, answer, offer, change } = await approving();
    await offer();
    await change('trust');
    const asked = (await question(printing.serial, { do: 'stop' })).approve!;
    printing.job = { ...printing.job!, name: 'Another print' };
    expect(await answer(asked)).toMatchObject({ result: 'refused' });
    expect(printers.sent).toEqual([]);
  });

  it('sets temperatures and changes filament within what the printer can do', async () => {
    const { ask, printing, printers, does, offer, change, at } = await approving();
    await offer();
    await change('trust');
    const [h2d, p1s] = [at('H2D Sim'), at('P1S Sim')].map(({ serial }) => serial);
    for (const printer of [at('H2D Sim'), at('P1S Sim')]) printer.state = 'IDLE';
    const load = await does(p1s, { do: 'load', slot: '0:0' });
    expect(load).toMatchObject({ result: 'accepted' });
    expect(await does(p1s, { do: 'load', slot: '0:0' })).toMatchObject({ result: 'refused' });
    for (const task of [{ do: 'unload', slot: '0:0' }, { do: 'heat', heater: 'bed', celsius: 60 }] as const) expect(await does(p1s, task)).toMatchObject({ result: 'accepted' });
    for (const task of [{ do: 'heat', heater: 'left', celsius: 220 }, { do: 'heat', heater: 'chamber', celsius: 50 }] as const) expect(await does(h2d, task)).toMatchObject({ result: 'accepted' });
    for (const task of [{ do: 'heat', heater: 'bed', celsius: 101 }, { do: 'heat', heater: 'chamber', celsius: 40 }, { do: 'heat', heater: 'left', celsius: 200 }, { do: 'unload', slot: '0:1' }, { do: 'load', slot: '254:0' }] as const) {
      expect(await does(p1s, task)).toMatchObject({ result: 'refused' });
    }
    expect(await ask({ action: 'cool', serial: h2d, heater: 'left' })).toMatchObject({ result: 'accepted' });
    at('H2D Sim').state = 'RUNNING';
    expect(await ask({ action: 'cool', serial: h2d, heater: 'left' })).toMatchObject({ result: 'refused' });
    expect(printing).toBeDefined();
    expect(printers.sent.map(({ command }) => buildCommand(command, '1'))).toEqual([
      { print: { sequence_id: '1', command: 'ams_change_filament', curr_temp: -1, tar_temp: -1, ams_id: 0, target: 0, slot_id: 0 } },
      { print: { sequence_id: '1', command: 'ams_change_filament', curr_temp: 210, tar_temp: 210, ams_id: 0, target: 255, slot_id: 255 } },
      { print: { sequence_id: '1', command: 'gcode_line', param: 'M140 S60\n' } },
      { print: { sequence_id: '1', command: 'set_nozzle_temp', extruder_index: 1, target_temp: 220 } },
      { print: { sequence_id: '1', command: 'set_ctt', ctt_val: 50 } },
      { print: { sequence_id: '1', command: 'set_nozzle_temp', extruder_index: 1, target_temp: 0 } },
    ]);
  });

  it('prints a sliced file, telling the app how the copy goes, and is called off by Pause', async () => {
    const { ask, files, dir, socket, printers, does, question, offer, change, at } = await approving();
    await offer();
    await change('trust');
    const told: ControlStart[] = [];
    socket.on('control.start', (start: ControlStart) => told.push(start));
    const printer = at('H2D Sim');
    printer.state = 'IDLE';
    writeSliced(path.join(dir, 'files'), 'Hook.gcode.3mf');
    const { files: [file] } = (await files({ action: 'list' })) as unknown as { files: Array<{ key: string }> };
    const task: ControlTask = { do: 'print', file: file.key, plate: 1, slots: {} };
    const asked = await question(printer.serial, task);
    expect(asked.question.problems).toEqual([]);
    expect(asked.question.filaments![0].slot).toBeTruthy();
    expect((await question(printer.serial, { ...task, file: '0'.repeat(16) })).message).toContain('no longer there');

    const upload = printers.upload.bind(printers);
    printers.upload = (_printer, _name, _bytes, cancel?: AbortSignal) => new Promise((_resolve, reject) => cancel!.addEventListener('abort', () => reject(new Error('stopped'))));
    expect(await does(printer.serial, task)).toMatchObject({ result: 'accepted' });
    expect((await ask({ action: 'pause', serial: printer.serial })).message).toContain('Called off');
    await vi.waitFor(() => expect(told.at(-1)).toMatchObject({ serial: printer.serial, start: { going: false, message: expect.stringContaining('called off') } }));
    expect(printers.sent).toEqual([]);

    printers.upload = upload;
    expect(await does(printer.serial, task)).toMatchObject({ result: 'accepted' });
    await vi.waitFor(() => expect(told.at(-1)).toEqual({ serial: printer.serial, start: null }));
    expect(printers.sent).toMatchObject([{ serial: printer.serial, command: { kind: 'print' } }]);
  });
});

describe('sliced files added through Wrkbench', () => {
  const sliced = readFileSync(writeSliced(temporaryFolder(), 'made-up.3mf', { printerCode: 'N6' }));
  const half = Math.ceil(sliced.length / 2);
  type Files = Awaited<ReturnType<typeof connected>>['files'];
  const begin = async (files: Files, name: string, bytes = sliced.length, by = 'one') => files({ action: 'begin', name, bytes, by });
  const send = async (files: Files, name: string, data = sliced) => {
    const { id } = await begin(files, name, data.length);
    await files({ action: 'piece', id, offset: 0, data });
    return files({ action: 'finish', id });
  };

  it('arrive in pieces, carry on after one is repeated, and are listed with what is inside', async () => {
    const { files } = await connected();
    const { id } = await begin(files, 'Bracket.gcode.3mf');
    const piece = (offset: number, to = sliced.length) => files({ action: 'piece', id, offset, data: sliced.subarray(offset, to) });
    expect(await piece(0, half)).toEqual({ ok: true, offset: half });
    expect(await files({ action: 'finish', id })).toMatchObject({ ok: false });
    // The answer was lost, so the same piece comes again; then one from too far ahead.
    expect(await piece(0, half)).toEqual({ ok: true, offset: half });
    expect(await piece(half + 5)).toEqual({ ok: true, offset: half });
    expect(await piece(half)).toEqual({ ok: true, offset: sliced.length });
    for (let twice = 0; twice < 2; twice += 1) expect(await files({ action: 'finish', id })).toEqual({ ok: true, name: 'Bracket.gcode.3mf' });
    const list = (await files({ action: 'list' })) as unknown as { page: string; files: unknown[] };
    expect(list.page).toBe(url);
    expect(list.files).toEqual([expect.objectContaining({ name: 'Bracket.gcode.3mf', bytes: sliced.length, problem: null, read: true, plateCount: 1, plates: [{ index: 1, printerCode: 'N6', seconds: 6120, filaments: [{ material: 'PLA', colour: '#000000', grams: 9.2 }] }] })]);
  });

  it('never replace a file, leave their folder, or stay when they are not a sliced file', async () => {
    const { files, dir } = await connected();
    const kept = () => readdirSync(path.join(dir, 'files')).sort();
    expect(await send(files, 'Bracket.gcode.3mf')).toMatchObject({ name: 'Bracket.gcode.3mf' });
    expect(await send(files, 'Bracket.gcode.3mf')).toMatchObject({ name: 'Bracket (2).gcode.3mf' });
    expect(await send(files, 'a/../../b.3mf')).toMatchObject({ name: 'a_.._.._b.3mf' });
    for (const name of ['../b.3mf', '.b.3mf', 'b.html', 'b.3mf/']) expect(await begin(files, name)).toMatchObject({ ok: false });
    expect(await send(files, 'page.3mf', Buffer.from('<script>alert(1)</script>'))).toMatchObject({ ok: false });
    const { id } = await begin(files, 'longer.3mf', 10);
    expect(await files({ action: 'piece', id, offset: 0, data: sliced })).toMatchObject({ ok: false });
    expect(kept()).toEqual(['Bracket (2).gcode.3mf', 'Bracket.gcode.3mf', 'a_.._.._b.3mf']);
    for (const request of [{ action: 'delete', name: 'Bracket.gcode.3mf' }, { action: 'picture', key: '../config' }, { action: 'start' }, null]) expect(await files(request)).toMatchObject({ ok: false });
    expect(kept()).toHaveLength(3);
  });

  it('come one at a time: another person waits, and the same person starting again takes over', async () => {
    const { files, dir } = await connected();
    const first = await begin(files, 'a.3mf');
    expect(await begin(files, 'b.3mf', 10, 'two')).toMatchObject({ ok: false });
    expect(await begin(files, 'c.3mf')).toMatchObject({ ok: true });
    expect(await files({ action: 'piece', id: first.id, offset: 0, data: sliced })).toMatchObject({ ok: false });
    expect(readdirSync(path.join(dir, 'files'))).toHaveLength(1);
  });
});

describe('looking at a file', () => {
  it('draws every layer, for someone signed in, and never a file from outside the folder', async () => {
    const { dir, at, cookie } = await service();
    writeSliced(path.join(dir, 'files'), 'Shelf & hook.gcode.3mf');
    writeFileSync(path.join(dir, 'secret.3mf'), 'x');
    const look = (name: string, headers: Record<string, string> = { cookie }) => at(`/look/${encodeURIComponent(name)}`, { headers });
    expect(await (await look('Shelf & hook.gcode.3mf', {})).text()).toContain('Sign in');
    const moved = await look('Shelf & hook.gcode.3mf');
    expect(moved.status).toBe(303);
    const page = await (await at(moved.headers.get('location')!, { headers: { cookie } })).text();
    expect(page).toContain('Nothing has been checked against a printer');
    expect((await look('../secret.3mf')).status).toBe(404);
  });
});
