import { createHash, randomBytes } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { real, serviceSettings, simulated, startService } from '../src/service';
import { SignIns } from '../src/signin';
import type { SimPrinters } from '../src/simulate';
import { temporaryFolder, writeSliced } from './helpers';

const password = 'correct horse battery';
const url = 'https://printers.example.com';
const claude = 'https://claude.ai/api/mcp/auth_callback';
const open: Array<() => Promise<unknown>> = [];
afterEach(async () => {
  for (const close of open.splice(0).reverse()) await close();
});

async function service({ dir = temporaryFolder(), replyWithinMs = 5000 } = {}) {
  let printers!: SimPrinters;
  const running = await startService({ url, password, port: 0, dir }, (...folders) => {
    const machines = simulated(...folders);
    printers = machines.printers as SimPrinters;
    return machines;
  }, replyWithinMs);
  open.push(running.close);
  const at = (place: string, init: RequestInit = {}) => fetch(`http://127.0.0.1:${running.port}${place.replace(url, '')}`, { redirect: 'manual', ...init });
  const post = (place: string, form: Record<string, string>, headers: Record<string, string> = {}) => at(place, { method: 'POST', body: new URLSearchParams(form), headers: { origin: url, ...headers } });
  const cookie = async () => (await post('/', { password })).headers.get('set-cookie')!.split(';')[0];
  return { ...running, dir, printers, at, post, cookie };
}
type Service = Awaited<ReturnType<typeof service>>;

/** Signs in the way the Claude apps do. */
async function connect({ at, post }: Service, callback = claude) {
  const { client_id } = (await (await at('/register', { method: 'POST', body: JSON.stringify({ redirect_uris: [callback] }) })).json()) as { client_id: string };
  const code_verifier = randomBytes(32).toString('base64url');
  const query = new URLSearchParams({ response_type: 'code', client_id, redirect_uri: callback, state: 'abc', code_challenge_method: 'S256', code_challenge: createHash('sha256').update(code_verifier).digest('base64url'), resource: `${url}/mcp` });
  const back = new URL((await post(`/authorize?${query}`, { password })).headers.get('location')!);
  const swap = { grant_type: 'authorization_code', code: back.searchParams.get('code')!, client_id, redirect_uri: callback, code_verifier, resource: `${url}/mcp` };
  return { query, back, swap, client_id };
}
const tokens = async (running: Service) => (await (await running.post('/token', (await connect(running)).swap)).json()) as { access_token: string; refresh_token: string };

type Answer = { action: 'accept' | 'decline' | 'cancel'; content?: Record<string, boolean> };
async function join(running: Service, answer: (() => Answer) | null, era: 'newer' | 'older' = 'newer') {
  const { access_token } = await tokens(running);
  const client = new Client({ name: 'test', version: '1' }, { capabilities: answer ? { elicitation: { form: {} } } : {}, versionNegotiation: { mode: era === 'newer' ? { pin: '2026-07-28' } : 'legacy' } });
  const questions: string[] = [];
  if (answer) {
    client.setRequestHandler('elicitation/create', async (request) => {
      questions.push(request.params.message);
      return answer();
    });
  }
  await client.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${running.port}/mcp`), { requestInit: { headers: { authorization: `Bearer ${access_token}` } } }));
  open.push(() => client.close());
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const result = await client.callTool({ name, arguments: args });
    return { text: (result.content[0] as { text: string }).text, isError: result.isError === true, content: result.content };
  };
  return { call, questions };
}
const heat = { printer: 'H2D Sim', heater: 'bed', celsius: 60 };
const yes: Answer = { action: 'accept', content: { confirm: true } };

describe('signing in', () => {
  it('describes itself to Claude and lets nothing through without a token', async () => {
    const { at } = await service();
    const refused = await at('/mcp', { method: 'POST', body: '{}' });
    expect(refused.status).toBe(401);
    const described = /resource_metadata="([^"]+)"/.exec(refused.headers.get('www-authenticate')!)![1];
    expect(await (await at(described)).json()).toMatchObject({ resource: `${url}/mcp`, authorization_servers: [url] });
    expect(await (await at('/.well-known/oauth-authorization-server')).json()).toMatchObject({ issuer: url, code_challenge_methods_supported: ['S256'], registration_endpoint: `${url}/register` });
    expect((await at('/mcp', { method: 'POST', body: '{}', headers: { authorization: 'Bearer nonsense' } })).status).toBe(401);
  });

  it('gives tokens once for a code, and new ones for a refresh token once', async () => {
    const running = await service();
    const { swap, back, client_id } = await connect(running);
    expect(back.origin + back.pathname).toBe(claude);
    expect(back.searchParams.get('state')).toBe('abc');
    const first = (await (await running.post('/token', swap)).json()) as { refresh_token: string };
    expect(await (await running.post('/token', swap)).json()).toEqual({ error: 'invalid_grant' });
    const again = { grant_type: 'refresh_token', refresh_token: first.refresh_token, client_id };
    expect(await (await running.post('/token', { ...again, client_id: 'other' })).json()).toEqual({ error: 'invalid_grant' });
    expect((await running.post('/token', again)).status).toBe(200);
    expect(await (await running.post('/token', again)).json()).toEqual({ error: 'invalid_grant' });
  });

  it.each(['code_verifier', 'client_id', 'redirect_uri', 'resource'])('gives no token when the %s is wrong', async (field) => {
    const running = await service();
    const { swap } = await connect(running);
    expect((await running.post('/token', { ...swap, [field]: 'wrong' })).status).toBe(400);
  });

  it('only ever goes back to the Claude apps, or to Claude Code on the same computer', async () => {
    const running = await service();
    expect((await connect(running, 'http://localhost:3118/callback')).back.host).toBe('localhost:3118');
    const { query } = await connect(running);
    for (const address of ['https://evil.example/callback', 'https://claude.ai.evil.example/api/mcp/auth_callback', 'http://localhost:1@evil.example/callback', 'http://localhost.evil.example/callback']) {
      expect((await running.at('/register', { method: 'POST', body: JSON.stringify({ redirect_uris: [claude, address] }) })).status).toBe(400);
      query.set('redirect_uri', address);
      const answer = await running.post(`/authorize?${query}`, { password });
      expect(answer.status).toBe(400);
      expect(answer.headers.get('location')).toBeNull();
    }
  });

  it('takes the password only from its own page, and stops listening after too many wrong ones', async () => {
    const running = await service();
    expect((await running.post('/', { password }, { origin: 'https://evil.example' })).status).toBe(403);
    for (let tries = 0; tries < 10; tries += 1) expect((await running.post('/', { password: 'wrong' })).status).toBe(403);
    expect((await running.post('/', { password })).status).toBe(429);
  });

  it('remembers sign-ins after a restart, keeps no token on disk, and ends them all when the password changes', () => {
    const dir = temporaryFolder();
    const page = new SignIns(dir, password).page();
    expect(readFileSync(path.join(dir, 'sign-ins.json'), 'utf8')).not.toContain(page);
    expect(new SignIns(dir, password).find('page', page)).not.toBeNull();
    expect(new SignIns(dir, password).find('access', page)).toBeNull();
    expect(new SignIns(dir, password, () => Date.now() + 86_400_000).find('page', page)).toBeNull();
    expect(new SignIns(dir, `${password}!`).find('page', page)).toBeNull();
  });

  it('insists on an https address and a long password', () => {
    expect(serviceSettings({ WRKBENCH_CONTROL_URL: `${url}/`, WRKBENCH_CONTROL_PASSWORD: password }, '/data')).toEqual({ url, password, port: 8930, dir: '/data' });
    expect(() => serviceSettings({ WRKBENCH_CONTROL_URL: 'http://printers.example.com', WRKBENCH_CONTROL_PASSWORD: password }, '/')).toThrow(/https/);
    expect(() => serviceSettings({ WRKBENCH_CONTROL_URL: url, WRKBENCH_CONTROL_PASSWORD: 'short' }, '/')).toThrow(/at least 14/);
  });
});

describe('asking the person', () => {
  it('uses the form in the app, as one paragraph', async () => {
    const running = await service();
    const { call, questions } = await join(running, () => yes);
    expect((await call('stop_print', { printer: 'X1C Sim' })).text).toBe('The printer accepted the cancel.');
    expect(questions).toEqual([expect.stringMatching(/^Cancel the print on X1C Sim\? Job name: "[^"\n]+"$/)]);
  });

  it('takes no for an answer', async () => {
    const running = await service();
    const { call } = await join(running, () => ({ action: 'decline' }));
    expect((await call('set_temperature', heat)).text).toMatch(/did not confirm/);
    expect(running.printers.sent).toEqual([]);
  });

  it.each<[string, (() => Answer) | null, 'newer' | 'older']>([
    ['cannot show a form', null, 'newer'],
    ['closes the form without showing it', () => ({ action: 'cancel' }), 'newer'],
    ['is on the older protocol', () => yes, 'older'],
  ])('gives a link when the app %s, and sends nothing until it is answered by someone signed in', async (_what, answer, era) => {
    const running = await service();
    const { call } = await join(running, answer, era);
    const asked = await call('set_temperature', heat);
    const link = /https:\/\/\S+\/approve\/[\w-]{43}/.exec(asked.text)![0];
    expect(asked.text).toMatch(/^Nothing has been sent yet/);

    const stranger = await running.at(link);
    expect(await stranger.text()).not.toContain('Heat the bed');
    expect((await running.post(link, { answer: 'yes', confirm: 'on' })).status).toBe(403);
    expect((await call('set_temperature', heat)).text).toContain(link);
    expect(running.printers.sent).toEqual([]);

    const cookie = await running.cookie();
    expect(await (await running.at(link, { headers: { cookie } })).text()).toContain('Heat the bed of H2D Sim to 60 °C?');
    expect((await running.post(link, { answer: 'yes', confirm: 'on' }, { cookie, origin: 'https://evil.example' })).status).toBe(403);
    expect((await running.post(link, { answer: 'yes', confirm: 'on' }, { cookie })).status).toBe(200);
    expect((await call('set_temperature', heat)).text).toMatch(/accepted 60/);
    expect(running.printers.sent).toHaveLength(1);
  });
});

describe('files and prints', () => {
  const add = (running: Service, cookie: string, name: string, body: Buffer, origin = url) => running.at(`/files/${encodeURIComponent(name)}`, { method: 'PUT', body: new Uint8Array(body), headers: { cookie, origin } });
  const sliced = () => readFileSync(writeSliced(temporaryFolder(), 'lid.gcode.3mf'));

  it('keeps files, previews and deleting behind the sign-in', async () => {
    const running = await service();
    writeSliced(path.join(running.dir, 'files'), 'secret.3mf');
    expect(await (await running.at('/')).text()).not.toContain('secret');
    expect((await add(running, '', 'lid.3mf', sliced())).status).toBe(401);
    expect((await running.post('/files/delete', { file: 'secret.3mf' })).status).toBe(404);
    expect(await (await running.at('/preview/0123456789abcdef')).text()).toContain('Sign in');
    expect(readdirSync(path.join(running.dir, 'files'))).toEqual(['secret.3mf']);
  });

  it('adds, lists and deletes sliced files, and nothing else', async () => {
    const running = await service();
    const cookie = await running.cookie();
    const folder = path.join(running.dir, 'files');
    expect((await add(running, cookie, 'lid.gcode.3mf', sliced(), 'https://evil.example')).status).toBe(403);
    for (const [name, body] of [['notes.txt', sliced()], ['bad.3mf', Buffer.from('no')], ['.hidden.3mf', sliced()]] as const) expect((await add(running, cookie, name, body)).status).toBe(422);
    expect((await running.at('/files/%E0%A4%A.3mf', { method: 'PUT', body: 'x', headers: { cookie, origin: url } })).status).toBe(422);
    expect(readdirSync(folder)).toEqual([]);
    expect(await (await add(running, cookie, '../<b>lid.3mf', sliced())).json()).toEqual({ error: expect.any(String) });
    expect((await add(running, cookie, 'a/../<b>lid.3mf', sliced())).status).toBe(201);
    expect(readdirSync(folder)).toEqual(['a_.._' + '_b_lid.3mf']);
    expect(await (await running.at('/', { headers: { cookie } })).text()).toContain('a_.._' + '_b_lid.3mf');
    await running.post('/files/delete', { file: '../sign-ins.json' }, { cookie });
    expect(existsSync(path.join(running.dir, 'sign-ins.json'))).toBe(true);
    await running.post('/files/delete', { file: 'a_.._' + '_b_lid.3mf' }, { cookie });
    expect(readdirSync(folder)).toEqual([]);
  });

  it('previews a print with a link, and starts it once the form is ticked', async () => {
    const running = await service();
    const cookie = await running.cookie();
    await add(running, cookie, 'lid.gcode.3mf', sliced());
    const { call, questions } = await join(running, () => yes);
    const { files, addFilesAt } = JSON.parse((await call('list_print_files')).text) as { files: Array<{ path: string }>; addFilesAt: string };
    expect(addFilesAt).toBe(url);
    const print = { printer: 'H2D Sim', file: files[0].path, plate: 1 };
    const { page } = JSON.parse((await call('preview_print', print)).text) as { page: string };
    const shown = await running.at(page, { headers: { cookie } });
    expect(shown.headers.get('content-security-policy')).toMatch(/^sandbox allow-scripts;/);
    expect(await shown.text()).toContain('Check before printing');
    expect((await call('start_print', print)).text).toBe('H2D Sim has started "lid" (it says RUNNING).');
    expect(questions[0]).toContain(page);
    expect(questions[0]).not.toContain('\n');
  });

  /** A start whose copy outlasts the answer to Claude. */
  async function slowStart() {
    const running = await service({ replyWithinMs: 30 });
    let release = () => undefined as void;
    const released = new Promise<void>((resolve) => (release = resolve));
    const upload = running.printers.upload.bind(running.printers);
    running.printers.upload = async (...args) => {
      await released;
      return upload(...args);
    };
    const file = writeSliced(path.join(running.dir, 'files'), 'lid.gcode.3mf');
    const { call } = await join(running, () => yes);
    const said = await call('start_print', { printer: 'H2D Sim', file, plate: 1 });
    const start = async () => (JSON.parse((await call('printer_status', { printer: 'H2D Sim' })).text) as { start: { result: string } }).start.result;
    return { running, call, said, start, release };
  }

  it('carries on with a slow copy after answering Claude, and says later what became of it', async () => {
    const { running, said, start, release } = await slowStart();
    expect(said.text).toMatch(/It has not started yet/);
    expect(await start()).toMatch(/^Still copying/);
    expect(running.printers.sent).toEqual([]);
    release();
    await expect.poll(start).toBe('H2D Sim has started "lid" (it says RUNNING).');
  });

  it('can still be called off while it copies', async () => {
    const { running, call, start, release } = await slowStart();
    expect((await call('stop_print', { printer: 'H2D Sim' })).text).toMatch(/^Called off/);
    release();
    await expect.poll(start).toMatch(/^Nothing was started: it was called off/);
    expect(running.printers.sent).toEqual([]);
  });
});

it('uses the printers from a settings file made on another computer, but not its folders', () => {
  const dir = temporaryFolder();
  expect(() => real(dir, '/data/files')).toThrow(/Fill it in/);
  writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ printers: [{ name: 'X2D', serial: 'ABCDEFGH12', host: '192.168.1.50', accessCode: '12345678' }], printFolders: ['C:\\Prints'] }));
  expect(real(dir, '/data/files').config).toMatchObject({ printFolders: ['/data/files'], printers: [{ name: 'X2D' }] });
});
