import { createHash, randomUUID } from 'node:crypto';
import { createReadStream, createWriteStream, existsSync, renameSync, rmSync } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { ReadableStream } from 'node:stream/web';
import { createMcpHandler } from '@modelcontextprotocol/server';
import { BrowserApprovals, escape, note, readBody, sendPage } from './approve';
import { Pins, initConfig, loadConfig } from './config';
import { TTL_MS } from './confirm';
import { MAX_BYTES, NAME_REFUSED, allowedFile, keptName, listFiles, readPlateDetails, readSlicedFile } from './files';
import { Library } from './library';
import { WrkbenchLink } from './link';
import { Passkeys } from './passkeys';
import { previewData, withoutPrinter, writePreview } from './preview';
import { BambuPrinters } from './printer';
import { serverFactory, type Parts } from './server';
import { MIN_PASSWORD, SignIns, allowedCallback } from './signin';
import { SimPrinters } from './simulate';
import { bambuModelName } from '../../server/src/integrations/bambu/models';
import { Wrkbench } from './wrkbench';

/**
 * The always-on service: the same tools as the program on a computer, reached by Claude over the internet, so they
 * work on a phone and with the computer off. Sliced files are added on a page of its own, which also shows previews.
 *
 * It speaks plain HTTP and expects a tunnel in front of it that adds HTTPS. Everything but the health check, the
 * sign-in pages and the public description of the sign-in needs a token or a signed-in browser.
 */

export interface ServiceSettings {
  /** The address people and Claude use, without a slash at the end. */
  url: string;
  password: string;
  port: number;
  dir: string;
}

/** The same in the Dockerfile's health check and the compose files. */
const PORT = 8930;
const COOKIE = '__Host-wrkbench';

export function serviceSettings(env: NodeJS.ProcessEnv, dir: string): ServiceSettings {
  const given = env.WRKBENCH_CONTROL_URL?.trim() ?? '';
  const url = URL.canParse(given) ? new URL(given) : null;
  const here = url?.hostname === 'localhost' || url?.hostname === '127.0.0.1';
  if (!url || (url.protocol !== 'https:' && !(here && url.protocol === 'http:')) || url.pathname !== '/' || url.search || url.hash || url.username) {
    throw new Error('Set WRKBENCH_CONTROL_URL to the https address of your tunnel, such as https://printers.example.com, with nothing after it');
  }
  const password = env.WRKBENCH_CONTROL_PASSWORD ?? '';
  if (password.length < MIN_PASSWORD) throw new Error(`Set WRKBENCH_CONTROL_PASSWORD to a password of at least ${MIN_PASSWORD} characters`);
  return { url: url.origin, password, port: PORT, dir };
}

function json(response: ServerResponse, status: number, value: unknown, headers: Record<string, string> = {}): void {
  response.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', ...headers });
  response.end(JSON.stringify(value));
}

const passwordPage = (title: string, text: string, problem: string, hidden: Record<string, string> = {}) => `<h1>${escape(title)}</h1><p>${escape(text)}</p>
${problem && `<p class="check" role="alert">${escape(problem)}</p>`}
<form method="post">${Object.entries(hidden).map(([name, value]) => `<input type="hidden" name="${name}" value="${escape(value)}">`).join('')}
<p><label for="password">Password</label><input id="password" class="text" type="password" name="password" autocomplete="current-password" required></p>
<div class="row"><button class="yes">Sign in</button></div></form>`;

const PROBLEMS = { no: 'That is not the password.', wait: 'Too many wrong passwords. Wait 15 minutes, then try again.' };

/** Sends the chosen file as it is, so that a big one is never held in memory, and says how it went. */
const UPLOAD_SCRIPT = `
const form = document.getElementById('add'), said = document.getElementById('said');
form.addEventListener('submit', async (event) => {
  event.preventDefault();
  const file = form.elements.file.files[0], button = form.querySelector('button');
  if (!file) return;
  button.disabled = true;
  said.textContent = 'Uploading. Keep this page open.';
  try {
    const answer = await fetch('/files/' + encodeURIComponent(file.name), { method: 'PUT', body: file });
    if (answer.ok) return location.reload();
    said.textContent = answer.status === 401 ? 'You have been signed out. Reload this page.' : answer.status === 413 ? 'That file is too big.' : (await answer.json()).error;
  } catch { said.textContent = 'The upload did not arrive. Check your connection and try again.'; }
  button.disabled = false;
});`;

export type Machines = Pick<Parts, 'config' | 'printers' | 'wrkbench'>;

export function simulated(_dir: string, files: string): Machines {
  const printers = new SimPrinters();
  return { config: printers.config([files]), printers, wrkbench: null };
}

/** The printers in the settings file. The folders named in that file belong to another computer, so they are not used. */
export function real(dir: string, files: string): Machines {
  if (!existsSync(path.join(dir, 'config.json'))) throw new Error(`There were no settings, so a file to fill in was made: ${initConfig(dir, files)}. Fill it in, then start this again`);
  const config = loadConfig(dir, files);
  const pins = new Pins(dir);
  return { config, printers: new BambuPrinters((serial, service, fingerprint) => pins.accept(serial, service, fingerprint)), wrkbench: config.wrkbench ? new Wrkbench(config.wrkbench) : null };
}

export async function startService({ url, password, port, dir }: ServiceSettings, machines: (dir: string, files: string) => Machines, replyWithinMs = 40_000): Promise<{ url: string; port: number; close: () => Promise<void> }> {
  const files = path.join(dir, 'files');
  const previews = path.join(dir, 'previews');
  const library = new Library(files, path.join(dir, 'summaries'), url);
  const parts = machines(dir, files);
  const signIns = new SignIns(dir, password);
  const approvals = new BrowserApprovals(() => undefined, TTL_MS, (token) => `${url}/approve/${token}`);
  const resource = `${url}/mcp`;
  // Made below, because each needs the other. Nothing is asked of either before then.
  let link: WrkbenchLink;
  const factory = serverFactory({
    ...parts,
    previewFolder: previews, openPreview: () => undefined, openApproval: () => undefined,
    hosted: {
      fileOf: library.pathOf, onStart: (serial, start, notStarted) => link.onStart(serial.toUpperCase(), start, notStarted),
      approvals, filesPage: url, previewLink: (file) => `${url}/preview/${path.basename(file, '.html').slice('preview-'.length)}`, replyWithinMs,
    },
    // Nobody has the link until Claude passes it on, so there is nothing to wait for.
    approvalWaitMs: 0,
  });
  const passkeys = new Passkeys(dir, url, factory.forApproval);
  link = new WrkbenchLink(dir, parts.config.printers.map((printer) => printer.serial.toUpperCase()), factory.fromWrkbench, library.answer, passkeys.answer);
  const mcp = createMcpHandler(factory, { onerror: (error) => console.error(error.message) });

  async function callTools(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const token = /^Bearer ([\w-]+)$/i.exec(request.headers.authorization ?? '')?.[1];
    if (!token || !signIns.find('access', token)) {
      return json(response, 401, { error: 'invalid_token' }, { 'www-authenticate': `Bearer resource_metadata="${url}/.well-known/oauth-protected-resource/mcp"` });
    }
    const gone = new AbortController();
    response.on('close', () => {
      if (!response.writableFinished) gone.abort();
    });
    const headers = new Headers();
    for (const [name, value] of Object.entries(request.headers)) if (typeof value === 'string' && name !== 'authorization') headers.set(name, value);
    const body = request.method === 'POST' ? { body: Readable.toWeb(request), duplex: 'half' } : {};
    const answer = await mcp.fetch(new Request(resource, { method: request.method, headers, signal: gone.signal, ...body } as unknown as RequestInit));
    response.writeHead(answer.status, Object.fromEntries(answer.headers));
    if (answer.body) await pipeline(Readable.fromWeb(answer.body as ReadableStream), response);
    else response.end();
  }

  /** Anyone may register, because it gives nothing away: only Claude's callbacks are accepted, and a person still signs in. */
  async function register(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const body = await readBody(request, 10_000);
    let redirects: unknown;
    try {
      redirects = (JSON.parse(body ?? '') as { redirect_uris?: unknown } | null)?.redirect_uris;
    } catch {
      /* answered below */
    }
    if (!Array.isArray(redirects) || !redirects.length || !redirects.every(allowedCallback)) {
      return json(response, 400, { error: 'invalid_redirect_uri', error_description: 'Only the Claude apps can connect' });
    }
    json(response, 201, { client_id: randomUUID(), client_name: 'Claude', redirect_uris: redirects, grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'], token_endpoint_auth_method: 'none' });
  }

  async function authorize(request: IncomingMessage, response: ServerResponse, query: URLSearchParams): Promise<void> {
    const client = query.get('client_id') ?? '';
    const callback = query.get('redirect_uri');
    const challenge = query.get('code_challenge') ?? '';
    const state = query.get('state');
    const good = query.get('response_type') === 'code' && /^[\w-]{1,100}$/.test(client)
      && query.get('code_challenge_method') === 'S256' && /^[\w-]{43}$/.test(challenge) && (query.get('resource') ?? resource) === resource;
    // Never sent back to the address it gave: that is part of what may be wrong.
    if (!good || !allowedCallback(callback)) return sendPage(response, 400, note('This sign-in link is not right', 'Start again from Claude: open the connector and press Connect.'));
    const back = new URL(callback);
    const who = back.protocol === 'https:' ? `Claude, for the account signed in at ${back.hostname}` : `a program on the computer you are using now (${back.hostname}). Only go on if you have just connected Claude Code there`;
    const show = (status: number, problem: string) => sendPage(response, status, passwordPage('Let Claude control your printers?', `This lets in ${who}. Type the password you chose when you set this service up.`, problem), { formTo: back.origin });
    if (request.method === 'GET') return show(200, '');
    const form = await postedForm(request);
    if (!form) return sendPage(response, 403, note('Nothing was done', 'Start again from Claude.'));
    const verdict = signIns.check(form.get('password') ?? '');
    if (verdict !== 'yes') return show(verdict === 'wait' ? 429 : 403, PROBLEMS[verdict]);
    back.searchParams.set('code', signIns.code(client, callback, challenge));
    if (state !== null) back.searchParams.set('state', state);
    back.searchParams.set('iss', url);
    response.writeHead(303, { location: back.href, 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' }).end();
  }

  async function token(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const form = new URLSearchParams((await readBody(request, 4000)) ?? '');
    const client = form.get('client_id') ?? '';
    const grant = form.get('grant_type');
    if (grant !== 'authorization_code' && grant !== 'refresh_token') return json(response, 400, { error: 'unsupported_grant_type' });
    if ((form.get('resource') ?? resource) !== resource) return json(response, 400, { error: 'invalid_target' });
    const tokens = grant === 'refresh_token' ? signIns.refresh(form.get('refresh_token') ?? '', client)
      : signIns.redeem(form.get('code') ?? '', client, form.get('redirect_uri') ?? '', form.get('code_verifier') ?? '');
    if (!tokens) return json(response, 400, { error: 'invalid_grant' });
    json(response, 200, { access_token: tokens.access, token_type: 'Bearer', expires_in: tokens.seconds, refresh_token: tokens.refresh });
  }

  const signedIn = (request: IncomingMessage): boolean => {
    const cookie = (request.headers.cookie ?? '').split('; ').find((part) => part.startsWith(`${COOKIE}=`))?.slice(COOKIE.length + 1);
    return cookie !== undefined && signIns.find('page', cookie) !== null;
  };

  /** Every page is behind this. Whether the thing asked for exists is not said to anyone who has not signed in. */
  async function signIn(request: IncomingMessage, response: ServerResponse, pathname: string): Promise<void> {
    const show = (status: number, problem: string) => sendPage(response, status, passwordPage('Sign in to printer control', 'Type the password you chose when you set this service up.', problem));
    if (request.method === 'GET') return show(200, '');
    const form = await postedForm(request);
    if (!form) return sendPage(response, 403, note('Nothing was done', 'Open the page again.'));
    const verdict = signIns.check(form.get('password') ?? '');
    if (verdict !== 'yes') return show(verdict === 'wait' ? 429 : 403, PROBLEMS[verdict]);
    response.writeHead(303, { location: pathname, 'cache-control': 'no-store', 'set-cookie': `${COOKIE}=${signIns.page()}; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=43200` }).end();
  }

  /** Connecting to Wrkbench, so the app can pause a print, switch the light and add sliced files. */
  function wrkbenchPart(problem: string): string {
    const said = problem && `<p class="check" role="alert">${escape(problem)}</p>`;
    const { state } = link;
    if (!state) {
      return `<h2>Wrkbench</h2>${said}<p>Connect Wrkbench to control your printers and add sliced files from the app. In Wrkbench, open <strong>Settings</strong>, <strong>Printers</strong> and press <strong>Connect printer control</strong>, then type what it shows here.</p>
<form method="post" action="/wrkbench"><p><label for="server">Wrkbench address</label><input id="server" class="text" type="url" name="server" placeholder="https://" required></p>
<p><label for="code">Set-up code</label><input id="code" class="text" name="code" autocomplete="off" required></p><div class="row"><button class="yes">Connect</button></div></form>`;
    }
    const now = state.online ? 'Connected to' : state.refused === 'unauthorized' ? 'No longer accepted by' : state.refused ? 'Not connected to' : 'Trying to reach';
    return `<h2>Wrkbench</h2>${said}<p>${now} <strong>${escape(state.workspace)}</strong> at ${escape(state.server)}.${state.refused === 'duplicate' ? ' Another copy of this program, with the same settings, is connected already. Stop the one you do not need.' : state.refused ? ' It was removed there, or connected to another copy of this service. Disconnect, then connect it again with a new code.' : ''} Operators, admins and owners there can pause a print, use the light, speed, fans and moving, and add sliced files. Starting, resuming, stopping, heating and changing filament also need a passkey that you trust here.</p>
${passkeyPart()}
<form method="post" action="/wrkbench/forget"><div class="row"><button>Disconnect</button></div></form>`;
  }

  /** What the names say comes from Wrkbench, so the person is told to trust only what they have just sent themselves. */
  function passkeyPart(): string {
    const button = (id: string, action: 'trust' | 'remove', label: string, name: string) =>
      `<form method="post" action="/passkeys/${action}"><input type="hidden" name="id" value="${escape(id)}"><button${action === 'trust' ? ' class="yes"' : ''} aria-label="${label} ${escape(name)}">${label}</button></form>`;
    const rows = passkeys.list.map(({ id, name, person, site, trusted }) => `<li><span>${escape(name)} <small>${escape(person)}, at ${escape(site)}. ${trusted ? 'Trusted' : 'Waiting for you'}</small></span>${trusted ? '' : button(id, 'trust', 'Trust', name)}${button(id, 'remove', trusted ? 'Remove' : 'Refuse', name)}</li>`);
    const waiting = passkeys.list.some(({ trusted }) => !trusted);
    return `<h3>Passkeys that can approve</h3>${rows.length ? `<ul class="files">${rows.join('')}</ul>` : '<p>None yet. In Wrkbench, open a printer\'s controls and press something that needs approving. It offers to send your passkey here.</p>'}
${waiting ? '<p class="check">Only trust a passkey that you, or someone you have asked, sent from Wrkbench just now. Whoever holds it can start and heat your printers.</p>' : ''}`;
  }

  async function changePasskey(request: IncomingMessage, response: ServerResponse, change: (id: string) => void): Promise<void> {
    const form = await postedForm(request);
    if (!form) return sendPage(response, 403, note('Nothing was done', 'Open the page again.'));
    change(form.get('id') ?? '');
    response.writeHead(303, { location: '/' }).end();
  }

  async function connectWrkbench(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const form = await postedForm(request);
    if (!form) return sendPage(response, 403, note('Nothing was done', 'Open the page again.'));
    try {
      await link.pair(form.get('server') ?? '', form.get('code') ?? '');
    } catch (cause) {
      return filesPage(response, `Not connected. ${(cause as Error).message}`);
    }
    response.writeHead(303, { location: '/' }).end();
  }

  async function forgetWrkbench(request: IncomingMessage, response: ServerResponse): Promise<void> {
    if (!(await postedForm(request))) return sendPage(response, 403, note('Nothing was done', 'Open the page again.'));
    link.forget();
    passkeys.clear();
    response.writeHead(303, { location: '/' }).end();
  }

  function filesPage(response: ServerResponse, problem = ''): void {
    const rows = listFiles([files]).map(({ path: file, megabytes }) => `<li><span><a href="/look/${encodeURIComponent(path.basename(file))}">${escape(path.basename(file))}</a> <small>${megabytes} MB</small></span><form method="post" action="/files/delete"><input type="hidden" name="file" value="${escape(path.basename(file))}"><button aria-label="Delete ${escape(path.basename(file))}">Delete</button></form></li>`);
    sendPage(response, 200, `<h1>Sliced files</h1>
<p>In Bambu Studio, slice the plate and use <strong>Export plate sliced file</strong>. Add the file here, then ask Claude to print it.</p>
<form id="add"><p><label for="file">Sliced file (.3mf)</label><input id="file" class="text" type="file" name="file" accept=".3mf" required></p><div class="row"><button class="yes">Add file</button></div></form>
<p id="said" role="status"></p>
${rows.length ? `<ul class="files">${rows.join('')}</ul>` : '<p>No files yet.</p>'}
${wrkbenchPart(problem)}`, { script: UPLOAD_SCRIPT });
  }

  async function addFile(request: IncomingMessage, response: ServerResponse, encoded: string): Promise<void> {
    if (request.headers.origin !== url) return json(response, 403, { error: 'Open the files page again.' });
    let given = '';
    try {
      given = decodeURIComponent(encoded);
    } catch {
      /* refused below, like any other name that will not do */
    }
    const name = keptName(given);
    if (!name) return json(response, 422, { error: NAME_REFUSED });
    const temporary = path.join(files, `.${randomUUID()}.part`);
    let size = 0;
    const limit = new Transform({
      transform(chunk: Buffer, _encoding, done) {
        size += chunk.length;
        done(size > MAX_BYTES ? new Error('too big') : null, chunk);
      },
    });
    try {
      await pipeline(request, limit, createWriteStream(temporary, { mode: 0o600 }));
      // Found out here rather than when Claude is asked to print it.
      readSlicedFile(temporary);
      renameSync(temporary, path.join(files, name));
      json(response, 201, { name });
    } catch (cause) {
      rmSync(temporary, { force: true });
      if (size > MAX_BYTES) return json(response, 413, { error: 'That file is too big.' });
      json(response, 422, { error: (cause as Error).message });
    }
  }

  async function deleteFile(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const form = await postedForm(request);
    if (!form) return sendPage(response, 403, note('Nothing was done', 'Open the files page again.'));
    try {
      rmSync(allowedFile(form.get('file') ?? '', [files]));
    } catch {
      /* already gone */
    }
    response.writeHead(303, { location: '/' }).end();
  }

  /** Every layer of a file's first plate, before a printer is chosen for it. Drawn on the page previews have. */
  function look(response: ServerResponse, encoded: string): void {
    let data;
    let id: string;
    try {
      const file = readSlicedFile(allowedFile(decodeURIComponent(encoded), [files]));
      const [plate] = file.plates;
      data = previewData(`Sliced for ${bambuModelName(plate.printerCode) || 'an unnamed printer'}`, file, withoutPrinter(plate), readPlateDetails(file, plate.index));
      id = createHash('sha256').update(`look:${file.sha256}:${file.title}`).digest('hex').slice(0, 16);
    } catch (cause) {
      return sendPage(response, 404, note('This file cannot be shown', (cause as Error).message));
    }
    writePreview(path.join(previews, `preview-${id}.html`), data);
    response.writeHead(303, { location: `/preview/${id}`, 'cache-control': 'no-store' }).end();
  }

  async function preview(response: ServerResponse, id: string): Promise<void> {
    const file = path.join(previews, `preview-${id}.html`);
    if (!existsSync(file)) return sendPage(response, 404, note('This preview is no longer kept', 'Ask Claude to preview the print again.'));
    // The page runs a script, so it is cut off from everything else at this address, sign-in and approvals included.
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'content-security-policy': "sandbox allow-scripts; frame-ancestors 'none'", 'referrer-policy': 'no-referrer', 'x-content-type-options': 'nosniff' });
    await pipeline(createReadStream(file), response);
  }

  async function pages(request: IncomingMessage, response: ServerResponse, pathname: string): Promise<void> {
    const adding = request.method === 'PUT' ? /^\/files\/([^/]+)$/.exec(pathname)?.[1] : undefined;
    const question = /^\/approve\/([\w-]{43})$/.exec(pathname)?.[1];
    const shown = /^\/preview\/([0-9a-f]{16})$/.exec(pathname)?.[1];
    if (adding !== undefined) return signedIn(request) ? addFile(request, response, adding) : json(response, 401, { error: 'Sign in first.' });
    if (pathname === '/files/delete' && request.method === 'POST' && signedIn(request)) return deleteFile(request, response);
    if (pathname === '/wrkbench' && request.method === 'POST' && signedIn(request)) return connectWrkbench(request, response);
    if (pathname === '/wrkbench/forget' && request.method === 'POST' && signedIn(request)) return forgetWrkbench(request, response);
    if (pathname === '/passkeys/trust' && request.method === 'POST' && signedIn(request)) return changePasskey(request, response, (id) => passkeys.trust(id));
    if (pathname === '/passkeys/remove' && request.method === 'POST' && signedIn(request)) return changePasskey(request, response, (id) => passkeys.remove(id));
    const looked = /^\/look\/([^/]+)$/.exec(pathname)?.[1];
    if (pathname !== '/' && !question && !shown && !looked) return json(response, 404, { error: 'not_found' });
    if (!signedIn(request)) return signIn(request, response, pathname);
    if (question) return approvals.serve(request, response, question, url);
    if (shown) return preview(response, shown);
    if (looked) return look(response, looked);
    filesPage(response);
  }

  /** What was typed on one of our own pages; null when it came from anywhere else. */
  async function postedForm(request: IncomingMessage): Promise<URLSearchParams | null> {
    if (request.method !== 'POST' || request.headers.origin !== url) return null;
    const body = await readBody(request);
    return body === null ? null : new URLSearchParams(body);
  }

  async function route(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const { pathname, searchParams } = new URL(request.url ?? '/', url);
    const get = request.method === 'GET';
    if (pathname === '/mcp') return callTools(request, response);
    if (get && pathname === '/healthz') return json(response, 200, { ok: true });
    if (get && (pathname === '/.well-known/oauth-protected-resource' || pathname === '/.well-known/oauth-protected-resource/mcp')) {
      return json(response, 200, { resource, authorization_servers: [url], bearer_methods_supported: ['header'] });
    }
    if (get && pathname === '/.well-known/oauth-authorization-server') {
      return json(response, 200, {
        issuer: url, authorization_endpoint: `${url}/authorize`, token_endpoint: `${url}/token`, registration_endpoint: `${url}/register`,
        response_types_supported: ['code'], grant_types_supported: ['authorization_code', 'refresh_token'], code_challenge_methods_supported: ['S256'],
        token_endpoint_auth_methods_supported: ['none'], authorization_response_iss_parameter_supported: true,
      });
    }
    if (pathname === '/authorize') return authorize(request, response, searchParams);
    if (!get && pathname === '/register') return register(request, response);
    if (!get && pathname === '/token') return token(request, response);
    return pages(request, response, pathname);
  }

  const server = createServer((request, response) => {
    route(request, response).catch((cause: unknown) => {
      console.error((cause as Error).message);
      if (response.headersSent) response.destroy();
      else json(response, 500, { error: 'server_error' });
    });
  });
  // Long enough for a big file over a slow connection.
  server.requestTimeout = 1_800_000;
  server.headersTimeout = 15_000;
  await new Promise<void>((resolve, reject) => server.once('error', reject).listen(port, resolve));
  return {
    url,
    port: (server.address() as AddressInfo).port,
    close: async () => {
      link.close();
      await mcp.close();
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}
