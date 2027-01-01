import { createHash, randomBytes, randomUUID } from 'node:crypto';
import {
  CLIENT_CAPABILITIES_META_KEY, createRequestStateCodec, inputRequired, inputResponse,
  type CallToolResult, type ClientCapabilities, type InputRequiredResult, type McpServer, type ServerContext,
} from '@modelcontextprotocol/server';
import { z } from 'zod';
import { BrowserApprovals } from './approve';

/**
 * The step where a person, not Claude, says yes.
 *
 * The question goes to the app the person is using (an MCP "elicitation" form) and the answer comes back from it,
 * so none of this program's own tools can approve something. Each question can be answered once, within ten
 * minutes, and only for exactly what it described: if anything is different by then, nothing is sent.
 *
 * An app that cannot show a form gets the same question as a page in the person's browser. See approve.ts.
 *
 * What it does not stop. It trusts the app to show the form to a person: an app set up to answer forms by itself
 * defeats it. And it guards this program's tools only. Anything that can run commands or read files as the same
 * person, Claude in a terminal included, could start this program itself and answer its own form, or read the access
 * code and talk to the printer directly. Keeping that out is the job of the computer, not of this code; the guide
 * (docs/wiki/Controlling-printers.md) says how.
 */

interface Asked {
  id: string;
  digest: string;
}

const TTL_SECONDS = 600;
export const TTL_MS = TTL_SECONDS * 1000;
const MAX_WAITING = 100;
/** The most a form in the Claude apps may say. Anything longer goes on a page, because cutting it could hide a warning. */
const MAX_FORM = 4000;
/** How long a tool waits for the page to be answered before it hands back to Claude. Apps give up after about a minute. */
const PAGE_WAIT_MS = 45_000;

export const say = (text: string, isError = false): CallToolResult => ({ content: [{ type: 'text', text }], ...(isError ? { isError: true } : {}) });

/** Returned by `ask` once the page is open. The tool must wait for `answered` and then run again from the start. */
export const ASKED_ON_PAGE: CallToolResult = say('Waiting for an answer.');

export class Confirmations {
  /** The open page for each thing that was asked. */
  private readonly pageFor = new Map<string, string>();
  /** What a call now waiting on a page asked. */
  private readonly calls = new WeakMap<ServerContext, { digest: string; token: string }>();

  constructor(private readonly pages: BrowserApprovals, private readonly pageWaitMs = PAGE_WAIT_MS) {}

  private readonly codec = createRequestStateCodec<Asked>({ key: randomBytes(32), ttlSeconds: TTL_SECONDS });
  private readonly waiting = new Set<string>();
  readonly verify = this.codec.verify;

  /**
   * @param subject everything that is about to happen; the answer only counts while this stays the same
   * @param before runs once, just before the person is asked; if it fails they are not asked
   * @returns null once the person has said yes, otherwise what the tool must return now
   */
  async ask(server: McpServer, ctx: ServerContext, subject: unknown, message: string, tick: string, before?: () => void): Promise<CallToolResult | InputRequiredResult | null> {
    const digest = createHash('sha256').update(JSON.stringify([subject, message])).digest('hex');
    const asked = ctx.mcpReq.requestState<Asked>();
    const answer = inputResponse(ctx.mcpReq.inputResponses, 'confirm');
    // This call, or the same one before it, has gone over to a page: carry on there, whatever the app can show.
    if (this.calls.has(ctx) || this.onPage(digest)) return this.askOnPage(ctx, digest, message, tick, before);

    if (!asked || answer.kind === 'missing') {
      // Newer apps say what they can do with every request, older ones once when they connect.
      const envelope = ctx.mcpReq.envelope as Record<string, ClientCapabilities | undefined> | undefined;
      const capabilities = envelope?.[CLIENT_CAPABILITIES_META_KEY] ?? server.server.getClientCapabilities();
      if (!capabilities?.elicitation || (this.pages.link && message.length > MAX_FORM)) {
        return this.askOnPage(ctx, digest, message, tick, before);
      }
      before?.();
      if (this.waiting.size >= MAX_WAITING) this.waiting.delete(this.waiting.values().next().value!);
      const id = randomUUID();
      this.waiting.add(id);
      return inputRequired({
        inputRequests: { confirm: inputRequired.elicit({ message: this.pages.link ? message.replaceAll('\n', ' ') : message, requestedSchema: z.object({ confirm: z.boolean().optional().meta({ title: tick }) }) }) },
        requestState: await this.codec.mint({ id, digest }),
      });
    }
    if (!this.waiting.delete(asked.id)) return say('Nothing was sent. That confirmation has already been used.', true);
    // A hosted app may close a form without ever showing it, so offer the page before taking that as a no.
    if (this.pages.link && answer.kind === 'elicit' && answer.action === 'cancel') return this.askOnPage(ctx, digest, message, tick, before);
    if (answer.kind !== 'elicit' || answer.action !== 'accept' || answer.content?.confirm !== true) {
      return say('Nothing was sent: the person did not confirm it. Do not ask again unless they want to.');
    }
    if (asked.digest !== digest) return say('Nothing was sent: the printer or the file changed after the question was asked. Check the status, then ask again.', true);
    return null;
  }

  private onPage(digest: string): boolean {
    const token = this.pageFor.get(digest);
    return token !== undefined && this.pages.answer(token) !== undefined;
  }

  /** Waits for the page this call opened. Calling the tool off takes the question away. */
  async answered(ctx: ServerContext): Promise<void> {
    const call = this.calls.get(ctx);
    if (!call) return;
    await this.pages.wait(call.token, this.pageWaitMs, ctx.mcpReq.signal);
    if (ctx.mcpReq.signal.aborted) this.close(call);
  }

  private close({ digest, token }: { digest: string; token: string }): void {
    this.pages.drop(token);
    if (this.pageFor.get(digest) === token) this.pageFor.delete(digest);
  }

  private async askOnPage(ctx: ServerContext, digest: string, message: string, tick: string, before?: () => void): Promise<CallToolResult | null> {
    const call = this.calls.get(ctx);
    if (!call) {
      let token = this.pageFor.get(digest);
      const answer = token === undefined ? undefined : this.pages.answer(token);
      if (token === undefined || answer === undefined) {
        before?.();
        token = await this.pages.ask(message, tick);
        this.pageFor.set(digest, token);
      } else if (answer === null) await this.pages.show(token);
      this.calls.set(ctx, { digest, token });
      return ASKED_ON_PAGE;
    }
    const answer = this.pages.answer(call.token);
    if (answer === null && call.digest === digest) {
      if (this.pages.link) {
        return say(`Nothing has been sent yet. No answer came from a form in the app, so the person has to approve this on a page. Give them this link: ${this.pages.link(call.token)}\nThey sign in there, on any device, and answer. Once they say they have, call this tool again with exactly the same details. Never open or answer that page yourself.`);
      }
      return say('Nothing has been sent yet. A page asking the person to approve this is open in the browser on the computer that runs this program. Ask them to answer it there, then call this tool again with exactly the same details. Never open or answer that page yourself.');
    }
    this.close(call);
    if (answer === undefined) return say('Nothing was sent. That question is no longer open.', true);
    if (call.digest !== digest) return say('Nothing was sent: the printer or the file changed after the question was asked. Check the status, then ask again.', true);
    return answer === 'yes' ? null : say('Nothing was sent: the person did not approve it. Do not ask again unless they want to.');
  }
}
