import { randomBytes, randomUUID } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { verifyAuthenticationResponse } from '@simplewebauthn/server';
import { z } from 'zod';
import type { ApprovalReply, ControlApproval, ControlReply, PasskeyAnswer } from '@filament-tracker/protocol';
import { writePrivate } from './config';
import type { Proposal } from './server';

/**
 * Approving from Wrkbench with a passkey. This service checks every answer itself, against passkeys its owner has
 * trusted on its own page, so Wrkbench can pass an approval on but cannot make one.
 *
 * Each question is good for one answer, for a few minutes by this computer's clock. That also means an answer that was
 * held up on the way comes to nothing instead of starting a printer late.
 */

const ANSWER_MS = 3 * 60_000;
/** Waiting for the owner's yes, all together. More push the oldest out. */
const MAX_WAITING = 10;

const key = z.object({ id: z.string(), publicKey: z.string(), site: z.string(), origins: z.array(z.string()), name: z.string(), person: z.string(), counter: z.number().default(0), trusted: z.boolean() });
type Key = z.output<typeof key>;
interface Question {
  serial: string;
  challenge: string;
  keys: string[];
  until: number;
  carryOut: Proposal['carryOut'];
}

const no = (message: string) => ({ result: 'refused' as const, message });

export class Passkeys {
  private readonly file: string;
  private keys: Key[] = [];
  /** At most one for each printer: the newest. */
  private readonly questions = new Map<string, Question>();
  /** Goes up with each question, so that one the printer answered slowly does not push out a newer one. */
  private readonly newest = new Map<string, number>();

  constructor(dir: string, private readonly page: string, private readonly propose: (serial: string, task: Extract<ControlApproval, { action: 'ask' }>['task']) => Promise<Proposal>) {
    this.file = path.join(dir, 'passkeys.json');
    if (!existsSync(this.file)) return;
    try {
      this.keys = z.array(key).parse(JSON.parse(readFileSync(this.file, 'utf8')));
    } catch {
      console.error(`${this.file} cannot be read, so no passkey is trusted. Trust them again on the service's page.`);
    }
  }

  get list(): ReadonlyArray<Pick<Key, 'id' | 'name' | 'person' | 'site' | 'trusted'>> {
    return this.keys;
  }

  readonly answer = async (request: ControlApproval): Promise<ApprovalReply> => {
    switch (request.action) {
      case 'ask':
        return this.ask(request);
      case 'answer':
        return this.check(request.id, request.passkey);
      case 'offer':
        return this.offer(request);
    }
  };

  trust(id: string): void {
    this.save(this.keys.map((item) => (item.id === id ? { ...item, trusted: true } : item)));
  }

  remove(id: string): void {
    this.save(this.keys.filter((item) => item.id !== id));
  }

  /** When Wrkbench is disconnected. Another one starts with nobody trusted. */
  clear(): void {
    this.questions.clear();
    if (this.keys.length) this.save([]);
  }

  private save(keys: Key[]): void {
    writePrivate(this.file, keys);
    this.keys = keys;
  }

  private offer({ id, publicKey, site, origins, name, person }: Extract<ControlApproval, { action: 'offer' }>): ApprovalReply<'offer'> {
    // One that is known stays as it is, so that an offer can never swap the key behind a trusted name.
    if (this.keys.some((item) => item.id === id)) return { ok: true };
    const waiting = this.keys.filter(({ trusted }) => !trusted).slice(-(MAX_WAITING - 1));
    this.save([...this.keys.filter(({ trusted }) => trusted), ...waiting, { id, publicKey, site, origins, name, person, counter: 0, trusted: false }]);
    return { ok: true };
  }

  private async ask({ serial, task, passkeys }: Extract<ControlApproval, { action: 'ask' }>): Promise<ApprovalReply<'ask'>> {
    const number = (this.newest.get(serial) ?? 0) + 1;
    this.newest.set(serial, number);
    const { question, carryOut } = await this.propose(serial, task);
    const usable = this.keys.filter(({ id, trusted }) => trusted && passkeys.includes(id));
    if (question.problems.length || !usable.length || this.newest.get(serial) !== number) return { ok: true, question: whole(question), page: this.page, approve: null };
    // A passkey belongs to one site, and one answer can only be asked of one.
    const { site } = usable[0];
    const keys = usable.filter((item) => item.site === site).map(({ id }) => id);
    const id = randomUUID();
    const challenge = randomBytes(32).toString('base64url');
    for (const [other, { serial: theirs, until }] of this.questions) if (theirs === serial || until < Date.now()) this.questions.delete(other);
    this.questions.set(id, { serial, challenge, keys, until: Date.now() + ANSWER_MS, carryOut });
    return { ok: true, question: whole(question), page: this.page, approve: { id, challenge, site, passkeys: keys } };
  }

  private async check(id: string, response: PasskeyAnswer): Promise<ControlReply> {
    const question = this.questions.get(id);
    // Gone before anything is checked, so that the same answer can never count twice.
    this.questions.delete(id);
    if (!question || question.until < Date.now()) return no('Nothing was sent: that took too long, or someone else asked about this printer since. Try again.');
    const known = this.keys.find((item) => item.id === response.id && item.trusted && question.keys.includes(item.id));
    if (!known) return no('Nothing was sent: that passkey is not trusted by printer control.');
    try {
      const { verified, authenticationInfo } = await verifyAuthenticationResponse({
        response, expectedChallenge: question.challenge, expectedOrigin: known.origins, expectedRPID: known.site, requireUserVerification: true,
        credential: { id: known.id, publicKey: new Uint8Array(Buffer.from(known.publicKey, 'base64url')), counter: known.counter },
      });
      if (!verified) return no('Nothing was sent: the passkey\'s answer does not hold up.');
      // Removed on the page while it was being checked.
      if (!this.keys.some((item) => item.id === known.id && item.trusted)) return no('Nothing was sent: that passkey is not trusted by printer control.');
      this.save(this.keys.map((item) => (item.id === known.id ? { ...item, counter: authenticationInfo.newCounter } : item)));
    } catch (cause) {
      console.error((cause as Error).message);
      return no('Nothing was sent: the passkey\'s answer does not hold up.');
    }
    return question.carryOut(id);
  }
}

/** Cut to what Wrkbench takes, so that one long name cannot make the whole question unreadable. */
function whole(question: Proposal['question']) {
  const cut = (lines: string[], count: number) => lines.slice(0, count).map((line) => line.slice(0, 400));
  return {
    title: question.title.slice(0, 200), print: question.print, lines: cut(question.lines, 40), checks: cut(question.checks, 60), problems: cut(question.problems, 60),
    filaments: (question.filaments ?? []).slice(0, 64), trays: (question.trays ?? []).slice(0, 64),
  };
}
