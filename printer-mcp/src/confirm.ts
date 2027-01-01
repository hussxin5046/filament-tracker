import { createHash, randomBytes, randomUUID } from 'node:crypto';
import {
  CLIENT_CAPABILITIES_META_KEY, createRequestStateCodec, inputRequired, inputResponse,
  type CallToolResult, type ClientCapabilities, type InputRequiredResult, type McpServer, type ServerContext,
} from '@modelcontextprotocol/server';
import { z } from 'zod';

/**
 * The step where a person, not Claude, says yes.
 *
 * The question goes to the app the person is using (an MCP "elicitation" form) and the answer comes back from it,
 * so none of this program's own tools can approve something. Each question can be answered once, within ten
 * minutes, and only for exactly what it described: if anything is different by then, nothing is sent.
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
const MAX_WAITING = 100;

export const say = (text: string, isError = false): CallToolResult => ({ content: [{ type: 'text', text }], ...(isError ? { isError: true } : {}) });

export class Confirmations {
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

    if (!asked || answer.kind === 'missing') {
      // Newer apps say what they can do with every request, older ones once when they connect.
      const envelope = ctx.mcpReq.envelope as Record<string, ClientCapabilities | undefined> | undefined;
      const capabilities = envelope?.[CLIENT_CAPABILITIES_META_KEY] ?? server.server.getClientCapabilities();
      if (!capabilities?.elicitation) {
        return say('Nothing was sent. This needs a person to confirm it, and this app cannot show the confirmation form. Use Claude Code in a terminal. To carry on a paused print straight away, use the printer\'s screen.', true);
      }
      before?.();
      if (this.waiting.size >= MAX_WAITING) this.waiting.delete(this.waiting.values().next().value!);
      const id = randomUUID();
      this.waiting.add(id);
      return inputRequired({
        inputRequests: { confirm: inputRequired.elicit({ message, requestedSchema: z.object({ confirm: z.boolean().optional().meta({ title: tick }) }) }) },
        requestState: await this.codec.mint({ id, digest }),
      });
    }
    if (!this.waiting.delete(asked.id)) return say('Nothing was sent. That confirmation has already been used.', true);
    if (answer.kind !== 'elicit' || answer.action !== 'accept' || answer.content?.confirm !== true) {
      return say('Nothing was sent: the person did not confirm it. Do not ask again unless they want to.');
    }
    if (asked.digest !== digest) return say('Nothing was sent: the printer or the file changed after the question was asked. Check the status, then ask again.', true);
    return null;
  }
}
