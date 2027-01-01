import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { Server, type Socket } from 'socket.io';
import { afterEach, describe, expect, it } from 'vitest';
import { simulated, startService } from '../src/service';
import type { SimPrinters } from '../src/simulate';
import { temporaryFolder } from './helpers';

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
  return { dir, printers, post, cookie, page };
}

async function connected() {
  const server = await wrkbench();
  const control = await service();
  expect((await control.post('/wrkbench', { server: server.at, code: 'GOOD-CODE-1234' }, { cookie: control.cookie })).status).toBe(303);
  const { socket, serials } = await server.hello;
  const ask = (request: unknown) => socket.timeout(5000).emitWithAck('control.do', request) as Promise<{ result: string; message: string }>;
  const printing = [...control.printers.fleet.values()].find(({ state }) => state === 'RUNNING')!;
  return { ...control, serials, ask, printing };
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
