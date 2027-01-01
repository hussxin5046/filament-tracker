import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { Server, type Socket } from 'socket.io';
import { afterEach, describe, expect, it } from 'vitest';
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
  return { ...control, serials, ask, files, printing };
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
