import { createHash, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';

/**
 * Who may use the always-on service. There is one password, set by the person who runs it. Claude is let in with
 * OAuth: the person types the password on this service's own page and Claude gets a token, never the password.
 *
 * Tokens can only be handed to the Claude apps' callback address or, for Claude Code, to the computer the person is at,
 * so a page somewhere else cannot collect one.
 * Only fingerprints of tokens are kept on disk, and changing the password ends every sign-in.
 */

export const CALLBACK = 'https://claude.ai/api/mcp/auth_callback';
/** Claude Code listens on the person's own computer, on a different port each time. */
const LOOPBACK = /^http:\/\/(localhost|127\.0\.0\.1)(:\d{1,5})?\/callback$/;
export const allowedCallback = (address: unknown): address is string => typeof address === 'string' && (address === CALLBACK || LOOPBACK.test(address));
export const MIN_PASSWORD = 14;

const ACCESS_MS = 3_600_000;
const REFRESH_MS = 30 * 86_400_000;
const PAGE_MS = 12 * 3_600_000;
const CODE_MS = 60_000;
/** Wrong passwords allowed in any quarter of an hour, from everyone together: behind a tunnel nobody has an address of their own. */
const MAX_WRONG = 10;
const WRONG_MS = 900_000;
const MAX_KEPT = 200;

type Kind = 'access' | 'refresh' | 'page';
interface Kept { kind: Kind; client: string; expires: number }
interface Code { client: string; callback: string; challenge: string; expires: number }

const fingerprint = (value: string) => createHash('sha256').update(value).digest('base64url');
const secret = () => randomBytes(32).toString('base64url');
const stretched = (password: string, salt: string) => scryptSync(password, salt, 32).toString('base64url');
const same = (a: string, b: string) => timingSafeEqual(createHash('sha256').update(a).digest(), createHash('sha256').update(b).digest());

export interface Tokens { access: string; refresh: string; seconds: number }

export class SignIns {
  private readonly file: string;
  private readonly codes = new Map<string, Code>();
  private readonly kept: Map<string, Kept>;
  private readonly lock: { salt: string; hash: string };
  private wrong: number[] = [];

  constructor(private readonly dir: string, password: string, private readonly now = Date.now) {
    this.file = path.join(dir, 'sign-ins.json');
    const saved = existsSync(this.file) ? (JSON.parse(readFileSync(this.file, 'utf8')) as { lock: { salt: string; hash: string }; kept: Array<[string, Kept]> }) : null;
    const unchanged = saved !== null && same(saved.lock.hash, stretched(password, saved.lock.salt));
    const salt = secret();
    this.lock = unchanged ? saved.lock : { salt, hash: stretched(password, salt) };
    this.kept = new Map(unchanged ? saved.kept : []);
    this.save();
  }

  /** 'wait' when there have been too many wrong tries: then even the right password is not looked at. */
  check(password: string): 'yes' | 'no' | 'wait' {
    this.wrong = this.wrong.filter((at) => this.now() - at < WRONG_MS);
    if (this.wrong.length >= MAX_WRONG) return 'wait';
    if (same(stretched(password, this.lock.salt), this.lock.hash)) return 'yes';
    this.wrong.push(this.now());
    return 'no';
  }

  /** A code Claude swaps for tokens, once, within a minute. */
  code(client: string, callback: string, challenge: string): string {
    const code = secret();
    for (const [key, { expires }] of this.codes) if (expires <= this.now()) this.codes.delete(key);
    this.codes.set(code, { client, callback, challenge, expires: this.now() + CODE_MS });
    return code;
  }

  redeem(code: string, client: string, callback: string, verifier: string): Tokens | null {
    const found = this.codes.get(code);
    this.codes.delete(code);
    if (!found || found.expires <= this.now() || found.client !== client || found.callback !== callback) return null;
    return same(fingerprint(verifier), found.challenge) ? this.issue(client) : null;
  }

  /** New tokens for an old refresh token, which stops working. */
  refresh(token: string, client: string): Tokens | null {
    const found = this.find('refresh', token);
    if (!found || found.client !== client) return null;
    this.kept.delete(fingerprint(token));
    return this.issue(client);
  }

  /** Lets a browser see the approval pages. */
  page(): string {
    return this.keep('page', '', PAGE_MS);
  }

  find(kind: Kind, token: string): Kept | null {
    const found = this.kept.get(fingerprint(token));
    return found && found.kind === kind && found.expires > this.now() ? found : null;
  }

  private issue(client: string): Tokens {
    return { access: this.keep('access', client, ACCESS_MS), refresh: this.keep('refresh', client, REFRESH_MS), seconds: ACCESS_MS / 1000 };
  }

  private keep(kind: Kind, client: string, ms: number): string {
    const token = secret();
    for (const [key, { expires }] of this.kept) if (expires <= this.now()) this.kept.delete(key);
    while (this.kept.size >= MAX_KEPT) this.kept.delete(this.kept.keys().next().value!);
    this.kept.set(fingerprint(token), { kind, client, expires: this.now() + ms });
    this.save();
    return token;
  }

  private save(): void {
    mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    const temporary = `${this.file}.tmp`;
    writeFileSync(temporary, JSON.stringify({ lock: this.lock, kept: [...this.kept] }), { mode: 0o600 });
    renameSync(temporary, this.file);
  }
}
