import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync, rmSync } from 'node:fs';
import path from 'node:path';
import { io, type Socket } from 'socket.io-client';
import { z } from 'zod';
import {
  CAN_ADJUST, CAN_APPROVE, CAN_DRY, CAN_WATCH, CONTROL_NAMESPACE, controlApproval, controlFileRequest, controlPairResponse, controlRequest,
  type ApprovalReply, type ControlApproval, type ControlFileRequest, type ControlReply, type ControlRequest, type ControlStart, type StartDetails, type ControlToServerEvents, type FileReply, type ServerToControlEvents,
} from '@filament-tracker/protocol';
import { checkServer } from '../../bridge/src/config';
import { VERSION, writePrivate } from './config';

/**
 * The always-on service's own connection to Wrkbench, so that a printer can be paused and its light,
 * speed, fans and position changed from the app. The service calls out, as the bridge does; Wrkbench cannot reach it in any other way.
 *
 * Wrkbench is not trusted with more than that. Whatever it sends, only the requests in controlRequest are carried
 * out, and only on the printers in this service's own settings. Anything that starts, stops, heats or changes filament
 * comes as a controlApproval, which needs a person's passkey and is checked in passkeys.ts. Sliced files can be listed and added through it, in
 * messages of their own (controlFileRequest), which never reach a printer.
 */

const saved = z.object({ server: z.string(), token: z.string(), workspace: z.string() });
const RETRY_MS = 10_000;
/** How long the app keeps showing that a start came to nothing. */
const FAILED_MS = 10 * 60_000;

export class WrkbenchLink {
  private readonly file: string;
  private data: z.output<typeof saved> | null = null;
  private socket: Socket<ServerToControlEvents, ControlToServerEvents> | null = null;
  private retry: NodeJS.Timeout | undefined;
  /** Why Wrkbench turned this program away, when it did. */
  private refused: 'unauthorized' | 'duplicate' | null = null;
  private readonly instanceId = randomBytes(12).toString('hex');
  /** Requests on their way to a printer, so that a second press does not send the same thing twice. */
  private readonly doing = new Set<string>();
  /** Starts on their way, and ones that lately came to nothing, told again after a break in the connection. */
  private readonly starts = new Map<string, Omit<ControlStart, 'serial'>>();

  constructor(dir: string, private readonly serials: string[], private readonly run: (request: ControlRequest) => Promise<ControlReply>, private readonly files: (request: ControlFileRequest) => FileReply, private readonly approvals: (request: ControlApproval) => Promise<ApprovalReply>) {
    this.file = path.join(dir, 'wrkbench-link.json');
    if (!existsSync(this.file)) return;
    try {
      this.data = saved.parse(JSON.parse(readFileSync(this.file, 'utf8')));
      this.connect();
    } catch {
      console.error(`${this.file} cannot be read, so Wrkbench is not connected. Connect it again on the service's page.`);
    }
  }

  get state(): { server: string; workspace: string; online: boolean; refused: 'unauthorized' | 'duplicate' | null } | null {
    return this.data && { server: this.data.server, workspace: this.data.workspace, online: this.socket?.connected ?? false, refused: this.refused };
  }

  /** Swaps the one-time code for a token. Nothing changes when it fails. */
  async pair(address: string, code: string): Promise<void> {
    const server = checkServer(address.trim());
    let response: Response;
    try {
      response = await fetch(`${server}/api/control/pair`, {
        method: 'POST', redirect: 'error', signal: AbortSignal.timeout(15_000),
        headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code: code.trim(), version: VERSION }),
      });
    } catch {
      throw new Error('Could not reach Wrkbench at that address');
    }
    const body: unknown = await response.json().catch(() => null);
    if (!response.ok) throw new Error(z.object({ error: z.string().max(300) }).safeParse(body).data?.error ?? `Wrkbench answered ${response.status}`);
    const paired = controlPairResponse.safeParse(body);
    if (!paired.success) throw new Error('That address did not answer like Wrkbench');
    this.close();
    this.data = { server, token: paired.data.token, workspace: paired.data.workspaceName };
    writePrivate(this.file, this.data);
    this.connect();
    // So that the page can say at once how it went. It carries on by itself when this takes longer.
    const { socket } = this;
    await new Promise<void>((resolve) => {
      setTimeout(resolve, 5000).unref();
      socket?.once('connect', resolve);
      socket?.once('connect_error', () => resolve());
    });
  }

  /** Tells the app how an approved start is getting on. */
  readonly onStart = (serial: string, start: ControlStart['start'], details: StartDetails = {}): void => {
    if (start || details.notStarted) this.starts.set(serial, { start, ...details });
    else this.starts.delete(serial);
    if (this.socket?.connected) this.socket.emit('control.start', { serial, start, ...details });
    if (start && !start.going) setTimeout(() => this.starts.get(serial)?.start === start && this.onStart(serial, null), FAILED_MS).unref();
  };

  forget(): void {
    this.close();
    this.data = null;
    rmSync(this.file, { force: true });
  }

  close(): void {
    clearTimeout(this.retry);
    this.socket?.removeAllListeners();
    this.socket?.disconnect();
    this.socket = null;
  }

  private connect(): void {
    const { server, token } = this.data!;
    this.refused = null;
    const socket: Socket<ServerToControlEvents, ControlToServerEvents> = io(`${server}${CONTROL_NAMESPACE}`, {
      auth: { token, version: VERSION, instanceId: this.instanceId }, transports: ['websocket'], forceNew: true, reconnectionDelayMax: 30_000,
    });
    this.socket = socket;
    // When Wrkbench itself hangs up or says no, the library does not try again by itself.
    const later = () => {
      clearTimeout(this.retry);
      this.retry = setTimeout(() => socket.connect(), RETRY_MS);
      this.retry.unref();
    };
    socket.on('connect', () => {
      this.refused = null;
      socket.emit('control.hello', { serials: this.serials, can: ['files', CAN_ADJUST, CAN_APPROVE, CAN_DRY, CAN_WATCH] });
      for (const [serial, told] of this.starts) socket.emit('control.start', { serial, ...told });
    });
    socket.on('connect_error', (error) => {
      if (socket.active) return;
      this.refused = error.message === 'unauthorized' || error.message === 'duplicate' ? error.message : null;
      // Nothing but a new code helps an unknown token. Another copy may stop, so that is tried again.
      if (this.refused !== 'unauthorized') later();
    });
    socket.on('disconnect', (reason) => {
      if (reason === 'io server disconnect') later();
    });
    socket.on('control.do', (raw, ack) => {
      if (typeof ack === 'function') void this.answer(raw).then(ack);
    });
    socket.on('control.approval', (raw, ack) => {
      if (typeof ack !== 'function') return;
      const refuse = (message: string) => ack({ ok: false, result: 'refused', message: message.slice(0, 500) } as unknown as ApprovalReply);
      const request = controlApproval.safeParse(raw);
      if (!request.success) return refuse('Nothing was sent: this version of printer control does not do that.');
      this.approvals(request.data).then(ack, (cause: unknown) => refuse(`Nothing was sent. ${(cause as Error).message}`));
    });
    socket.on('control.files', (raw, ack) => {
      if (typeof ack !== 'function') return;
      const request = controlFileRequest.safeParse(raw);
      if (!request.success) return ack({ ok: false, message: 'This version of printer control does not do that.' });
      try {
        ack(this.files(request.data));
      } catch (cause) {
        // The disk's own words can name folders on this computer, which are nobody else's business.
        console.error(cause);
        ack({ ok: false, message: 'Printer control could not do that. Its own log says why.' });
      }
    });
  }

  private async answer(raw: unknown): Promise<ControlReply> {
    const request = controlRequest.safeParse(raw);
    if (!request.success) return { result: 'refused', message: 'Nothing was sent: this version of printer control does not do that.' };
    const key = `${request.data.action}:${request.data.serial}`;
    if (this.doing.has(key)) return { result: 'refused', message: `Nothing was sent: another request like this is already on its way to this printer.` };
    this.doing.add(key);
    try {
      const reply = await this.run(request.data);
      return { ...reply, message: reply.message.slice(0, 500) };
    } catch (cause) {
      return { result: 'refused', message: `Nothing was sent. ${(cause as Error).message}`.slice(0, 500) };
    } finally {
      this.doing.delete(key);
    }
  }
}
