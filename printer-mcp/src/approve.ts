import { randomBytes } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

/**
 * Asking a person in their browser, for apps that cannot show a form. A page with the same question and tick box is
 * served to this computer only, at an address nobody could guess, for as long as the question is open.
 *
 * The address is the key to the answer, so it goes to the browser and nowhere else: never into a tool's answer, an
 * error or the log. As with the form, this does not stop something that can already act as the person, such as a
 * Claude that can control their browser or list the programs they are running.
 *
 * The always-on service (service.ts) shows the same pages at its own address instead, to someone who has signed in.
 * There the sign-in is the key, so Claude may pass the link on.
 */

export type Answer = 'yes' | 'no' | null;

interface Question {
  token: string;
  message: string;
  tick: string;
  answer: Answer;
  expires: number;
  settled: Set<() => void>;
}

const MAX_BODY = 1000;

export const escape = (text: string) => text.replace(/[&<>"']/g, (character) => `&#${character.charCodeAt(0)};`);

const STYLE = `
:root { --bg:#f4f5f3; --card:#fff; --ink:#1b1f1d; --line:#d9ddd8; --warn:#8a5a00; --warn-bg:#fff4dc; --go:#1d7a4c; --focus:#1f6feb; }
@media (prefers-color-scheme: dark) { :root { --bg:#141715; --card:#1d211f; --ink:#eef1ee; --line:#343a36; --warn:#f0c264; --warn-bg:#33290f; --focus:#79b0ff; } }
* { box-sizing:border-box; }
body { margin:0; background:var(--bg); color:var(--ink); font:17px/1.5 system-ui,sans-serif; }
main { max-width:640px; margin:0 auto; padding:24px 16px 48px; overflow-wrap:anywhere; }
h1 { font-size:1.4rem; margin:0 0 12px; } h2 { font-size:1.15rem; margin:28px 0 10px; } p { margin:0 0 10px; }
.check { background:var(--warn-bg); color:var(--warn); border-radius:8px; padding:8px 12px; }
label { display:flex; gap:12px; align-items:flex-start; background:var(--card); border:1px solid var(--line); border-radius:10px; padding:14px; margin:18px 0; cursor:pointer; }
input { width:24px; height:24px; margin:1px 0 0; flex:none; accent-color:var(--focus); }
.row { display:flex; gap:12px; flex-wrap:wrap; }
label[for] { display:block; background:none; border:0; padding:0; margin:0 0 4px; cursor:auto; }
label[for] + input { margin:0; }
.files { list-style:none; padding:0; margin:20px 0 0; } .files li { display:flex; gap:12px; justify-content:space-between; align-items:center; border-top:1px solid var(--line); padding:10px 0; } .files span { min-width:0; }
input.text { width:100%; height:48px; padding:8px 12px; font:inherit; color:var(--ink); background:var(--card); border:1px solid var(--line); border-radius:8px; }
button { font:inherit; min-height:48px; padding:8px 20px; border:1px solid var(--line); border-radius:8px; background:var(--card); color:var(--ink); cursor:pointer; }
button.yes { background:var(--go); border-color:var(--go); color:#fff; font-weight:600; }
:focus-visible { outline:3px solid var(--focus); outline-offset:2px; }
`;

/** @param formTo where else a form on the page may end up, for a sign-in that goes back to Claude */
export function sendPage(response: ServerResponse, status: number, body: string, { formTo = '', script = '' }: { formTo?: string; script?: string } = {}): void {
  const nonce = randomBytes(16).toString('base64');
  response.writeHead(status, {
    'content-type': 'text/html; charset=utf-8',
    'content-security-policy': `default-src 'none'; style-src 'nonce-${nonce}';${script && ` script-src 'nonce-${nonce}'; connect-src 'self';`} form-action 'self'${formTo && ` ${formTo}`}; base-uri 'none'; frame-ancestors 'none'`,
    'cache-control': 'no-store',
    'referrer-policy': 'same-origin',
    'x-content-type-options': 'nosniff',
    'x-frame-options': 'DENY',
    connection: 'close',
  });
  response.end(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Wrkbench printer control</title><style nonce="${nonce}">${STYLE}</style></head><body><main>${body}</main>${script && `<script nonce="${nonce}">${script}</script>`}</body></html>`);
}

export const note = (title: string, text: string) => `<h1>${escape(title)}</h1><p>${escape(text)}</p>`;
const GONE = note('Nothing is waiting here', 'This question was answered, called off or ran out of time. Ask Claude again if you still want to do it.');

function questionPage({ message, tick }: Question, unticked: boolean): string {
  const [first, ...rest] = message.split('\n');
  return `<h1>${escape(first)}</h1>${rest.map((line) => `<p${line.startsWith('CHECK:') ? ' class="check"' : ''}>${escape(line)}</p>`).join('')}
<form method="post">
${unticked ? '<p class="check" role="alert">Tick the box first. Nothing has been sent.</p>' : ''}
<label><input type="checkbox" name="confirm" value="on" required><span>${escape(tick)}</span></label>
<div class="row"><button class="yes" name="answer" value="yes">Approve</button><button name="answer" value="no" formnovalidate>Do not do it</button></div>
</form>`;
}

export async function readBody(request: IncomingMessage, max = MAX_BODY): Promise<string | null> {
  let body = '';
  for await (const chunk of request) {
    body += String(chunk);
    if (body.length > max) return null;
  }
  return body;
}

export class BrowserApprovals {
  private readonly questions = new Map<string, Question>();
  private server: Promise<Server> | null = null;

  /** @param link where a question is shown, when something else serves these pages. Without it they are served to this computer only. */
  constructor(private readonly open: (address: string) => void, private readonly ttlMs: number, readonly link: ((token: string) => string) | null = null) {}

  /** Opens the page for a question, and returns what to ask about it with. */
  async ask(message: string, tick: string): Promise<string> {
    const token = randomBytes(32).toString('base64url');
    this.questions.set(token, { token, message, tick, answer: null, expires: Date.now() + this.ttlMs, settled: new Set() });
    setTimeout(() => this.drop(token), this.ttlMs).unref();
    await this.show(token);
    return token;
  }

  /** Opens the page again, for someone who closed it. */
  async show(token: string): Promise<void> {
    if (this.link) return;
    this.server ??= this.listen();
    const { port } = (await this.server).address() as AddressInfo;
    if (this.current(token)) this.open(`http://127.0.0.1:${port}/${token}`);
  }

  /** The answer so far; undefined when the question is no longer open. */
  answer(token: string): Answer | undefined {
    return this.current(token)?.answer;
  }

  /** Resolves when it is answered or no longer open, or after a while. */
  async wait(token: string, ms: number, signal: AbortSignal): Promise<void> {
    const question = this.current(token);
    if (!question || question.answer || signal.aborted) return;
    await new Promise<void>((resolve) => {
      const finish = () => {
        clearTimeout(timer);
        question.settled.delete(finish);
        signal.removeEventListener('abort', finish);
        resolve();
      };
      const timer = setTimeout(finish, ms);
      question.settled.add(finish);
      signal.addEventListener('abort', finish);
    });
  }

  /** Forgets a question. An answer given after this does nothing. */
  drop(token: string): void {
    const question = this.questions.get(token);
    this.questions.delete(token);
    question?.settled.forEach((finish) => finish());
    if (this.questions.size || !this.server) return;
    void this.server.then((server) => server.close());
    this.server = null;
  }

  private current(token: string): Question | undefined {
    const question = this.questions.get(token);
    return question && question.expires > Date.now() ? question : undefined;
  }

  private listen(): Promise<Server> {
    return new Promise((resolve, reject) => {
      const server = createServer((request, response) => {
        this.handle(request, response, `127.0.0.1:${(server.address() as AddressInfo | null)?.port}`).catch(() => response.destroy());
      });
      server.requestTimeout = 10_000;
      server.once('error', () => {
        this.server = null;
        reject(new Error('Nothing was sent: the approval page could not be opened on this computer.'));
      });
      // This computer only. Nothing else on the network can reach it.
      server.listen(0, '127.0.0.1', () => resolve(server));
      server.unref();
    });
  }

  private async handle(request: IncomingMessage, response: ServerResponse, host: string): Promise<void> {
    // A web page that points its own name at this computer would still give that name here.
    if (request.headers.host !== host) return sendPage(response, 403, GONE);
    await this.serve(request, response, (request.url ?? '').slice(1), `http://${host}`);
  }

  /** Shows a question and takes its answer. Whoever calls this has checked that the person may see it. */
  async serve(request: IncomingMessage, response: ServerResponse, token: string, origin: string): Promise<void> {
    const question = this.current(token);
    if (!question || question.answer) return sendPage(response, 404, GONE);
    if (request.method === 'GET') return sendPage(response, 200, questionPage(question, false));
    if (request.method !== 'POST' || request.headers.origin !== origin) return sendPage(response, 403, GONE);
    const body = await readBody(request);
    if (body === null) return sendPage(response, 413, GONE);
    // It may have been answered or called off while the answer was arriving.
    if (!this.current(question.token) || question.answer) return sendPage(response, 404, GONE);
    const form = new URLSearchParams(body);
    const approve = form.get('answer') === 'yes';
    if (approve && form.get('confirm') !== 'on') return sendPage(response, 200, questionPage(question, true));
    question.answer = approve ? 'yes' : 'no';
    sendPage(response, 200, approve
      ? note('Approved', 'Go back to Claude. If it has stopped waiting, tell it that you have approved. Nothing is sent if the printer has changed since you were asked.')
      : note('Not approved', 'Nothing is sent. You can close this page.'));
    question.settled.forEach((finish) => finish());
  }
}
