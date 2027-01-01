import type { Namespace, Server, Socket } from 'socket.io';
import {
  CAN_ADJUST, CAN_APPROVE, CAN_DRY, CAN_WATCH, CONTROL_NAMESPACE, controlApprovalReplies, controlAuth, controlFileReplies, controlHello, controlReply, controlStart,
  type ApprovalReply, type ControlApproval, type ControlFileRequest, type ControlReply, type ControlRequest, type ControlStart, type ControlToServerEvents, type FileRefusal, type FileReply, type ServerToControlEvents,
} from '@filament-tracker/protocol';
import { prisma } from '@/db';
import { env } from '@/env';
import { HttpError } from '@/http';
import { setControlled, setStart } from '@/integrations/registry';
import { tokenBucket } from '@/rateLimit';
import { notifyWorkspaceSoon } from '@/realtime';
import { hashSecret } from '@/services/tokens';

/**
 * Where a workspace's printer control service connects. Apart from the bridges on purpose: nothing that commands a
 * printer ever goes to a bridge. The service checks every request again itself and knows only the few it carries out.
 */

interface ControlData {
  workspaceId: string;
  tokenHash: string;
  instanceId?: string;
  serials: Set<string>;
  /** What it can do beyond pausing and the light. Null until it has said so, just after it connects. */
  can: string[] | null;
}
type ControlSocket = Socket<ControlToServerEvents, ServerToControlEvents, Record<string, never>, ControlData>;

/** By workspace: each has at most one. */
const sockets = new Map<string, ControlSocket>();

/** Long enough for the service to connect to the printer, read its status, send and wait for the answer. */
const REPLY_MS = 45_000;
const NOT_KNOWN: ControlReply = { result: 'unknown', message: 'Printer control did not answer, so it is not known whether this happened. Look at the printer before you try again.' };

export function attachControlGateway(io: Server): void {
  const namespace = io.of(CONTROL_NAMESPACE) as unknown as Namespace<ControlToServerEvents, ServerToControlEvents, Record<string, never>, ControlData>;

  namespace.use(async (socket, next) => {
    try {
      const auth = controlAuth.safeParse(socket.handshake.auth);
      if (!env.PRINTERS_ENABLED) return next(new Error('disabled'));
      if (!auth.success) return next(new Error('unauthorized'));
      const tokenHash = hashSecret(auth.data.token);
      const control = await prisma.printerControl.findUnique({ where: { tokenHash }, select: { workspaceId: true } });
      if (!control) return next(new Error('unauthorized'));
      // Two copies with the same settings would otherwise take turns knocking each other off for ever.
      const { instanceId } = auth.data;
      const live = sockets.get(control.workspaceId);
      if (live?.connected && live.data.tokenHash === tokenHash && live.data.instanceId !== instanceId) return next(new Error('duplicate'));
      await prisma.printerControl.updateMany({ where: { tokenHash }, data: { version: auth.data.version, lastSeenAt: new Date() } });
      socket.data = { workspaceId: control.workspaceId, tokenHash, instanceId, serials: new Set(), can: null };
      next();
    } catch (cause) {
      console.error('Printer control sign-in failed', cause);
      next(new Error('unavailable'));
    }
  });

  namespace.on('connection', (socket) => {
    const { workspaceId, tokenHash } = socket.data;
    sockets.get(workspaceId)?.disconnect(true);
    sockets.set(workspaceId, socket);
    notifyWorkspaceSoon(workspaceId);

    const allowance = tokenBucket(20, 1);
    socket.use((_packet, next) => {
      if (allowance()) return next();
      socket.disconnect(true);
    });
    socket.on('control.hello', (raw) => {
      const hello = controlHello.safeParse(raw);
      if (!hello.success || sockets.get(workspaceId) !== socket) return;
      socket.data.serials = new Set(hello.data.serials.map((serial) => serial.toUpperCase()));
      socket.data.can = hello.data.can;
      setControlled(workspaceId, { serials: socket.data.serials, canAdjust: hello.data.can.includes(CAN_ADJUST), canApprove: hello.data.can.includes(CAN_APPROVE), canDry: hello.data.can.includes(CAN_DRY), canWatch: hello.data.can.includes(CAN_WATCH) });
    });
    socket.on('control.start', (raw) => {
      const start = controlStart.safeParse(raw);
      if (start.success && sockets.get(workspaceId) === socket) setStart(workspaceId, start.data);
      if (start.success && sockets.get(workspaceId) === socket) void recordStart(workspaceId, start.data).catch((cause: unknown) => console.error('Could not save how a start went', cause));
    });
    socket.on('disconnect', () => {
      if (sockets.get(workspaceId) !== socket) return;
      sockets.delete(workspaceId);
      setControlled(workspaceId, null);
      void prisma.printerControl.updateMany({ where: { tokenHash }, data: { lastSeenAt: new Date() } }).catch((cause: unknown) => console.error('Could not save when printer control was last seen', cause));
      notifyWorkspaceSoon(workspaceId);
    });
  });
}

/** Keeps a print approved outside Wrkbench as one approved in it is kept, and drops one that came to nothing. Told again after a break. */
async function recordStart(workspaceId: string, { serial, start, print, notStarted }: ControlStart): Promise<void> {
  if (notStarted) await prisma.printStart.deleteMany({ where: { id: notStarted, runId: null, printerLink: { workspaceId } } });
  if (!print || !start || (await prisma.printStart.count({ where: { id: print.id } }))) return;
  const link = await prisma.printerLink.findFirst({ where: { workspaceId, serial: serial.toUpperCase() }, select: { id: true } });
  if (!link) return;
  await prisma.$transaction([
    prisma.printStart.deleteMany({ where: { printerLinkId: link.id, runId: null } }),
    prisma.printStart.create({ data: { ...print, printerLinkId: link.id, title: start.title } }),
  ]);
}

export const controlOnline = (workspaceId: string): boolean => sockets.get(workspaceId)?.connected ?? false;

/** Whether the connected service is new enough to take sliced files. */
export const controlTakesFiles = (workspaceId: string): boolean => controlOnline(workspaceId) && sockets.get(workspaceId)!.data.can?.includes('files') === true;

/** Drop the service now, after it is removed or paired again. */
export function disconnectControl(workspaceId: string): void {
  sockets.get(workspaceId)?.disconnect(true);
}

/** The workspace's service, if it is connected with the token that counts now. `consequence` ends the message when not. */
async function connected(workspaceId: string, consequence: string): Promise<ControlSocket> {
  const socket = sockets.get(workspaceId);
  const current = await prisma.printerControl.findUnique({ where: { workspaceId }, select: { tokenHash: true } });
  if (!socket?.connected || current?.tokenHash !== socket.data.tokenHash) {
    // Not a 5xx: the app reads those as "it may have been sent", which is true of one from the hosting in between.
    throw new HttpError(409, `Printer control is not connected right now, ${consequence}`);
  }
  return socket;
}

/** One message and its answer. Null when none came. */
async function answerTo(socket: ControlSocket, send: (waiting: ReturnType<ControlSocket['timeout']>) => Promise<unknown>): Promise<unknown> {
  let gone = () => {};
  const dropped = new Promise<null>((resolve) => {
    gone = () => resolve(null);
    socket.once('disconnect', gone);
  });
  try {
    return await Promise.race([send(socket.timeout(REPLY_MS)), dropped]);
  } catch {
    return null;
  } finally {
    socket.off('disconnect', gone);
  }
}

/** Pass one request on. Sent once and never repeated: with no answer, the answer is that it is not known. */
export async function askControl(workspaceId: string, request: ControlRequest): Promise<ControlReply> {
  const socket = await connected(workspaceId, 'so nothing was sent. Check that it is running, or use the printer\'s own screen.');
  if (!socket.data.serials.has(request.serial.toUpperCase())) {
    throw new HttpError(409, 'This printer is not in the settings of printer control, so nothing was sent.');
  }
  if (request.action !== 'pause' && request.action !== 'light' && !socket.data.can?.includes(request.action === 'stop_drying' ? CAN_DRY : request.action === 'spaghetti' ? CAN_WATCH : CAN_ADJUST)) {
    throw new HttpError(422, 'This version of printer control cannot do that yet, so nothing was sent. Update it first.');
  }
  const reply = controlReply.safeParse(await answerTo(socket, (waiting) => waiting.emitWithAck('control.do', request)));
  return reply.success ? reply.data : NOT_KNOWN;
}

/**
 * Pass on a question, a person's signed answer, or a passkey to trust. The service checks the answer itself. No reply
 * to an answer means it is not known what happened; the others never do anything to a printer.
 */
export async function askApproval<A extends ControlApproval['action']>(workspaceId: string, request: Extract<ControlApproval, { action: A }>): Promise<Exclude<ApprovalReply<A>, { ok: false }>> {
  const socket = await connected(workspaceId, 'so nothing was sent. Check that it is running, or use the printer\'s own screen.');
  if ('serial' in request && !socket.data.serials.has(request.serial.toUpperCase())) {
    throw new HttpError(409, 'This printer is not in the settings of printer control, so nothing was sent.');
  }
  const needed = 'task' in request && request.task.do === 'dry' ? CAN_DRY : CAN_APPROVE;
  if (!socket.data.can?.includes(needed)) throw new HttpError(422, 'This version of printer control cannot do that yet, so nothing was sent. Update it first.');
  const reply = controlApprovalReplies[request.action].safeParse(await answerTo(socket, (waiting) => waiting.emitWithAck('control.approval', request)));
  if (!reply.success) {
    if (request.action === 'answer') return NOT_KNOWN as Exclude<ApprovalReply<A>, { ok: false }>;
    throw new HttpError(502, 'Printer control did not answer. Nothing was sent to the printer. Try again in a moment.');
  }
  if ('ok' in reply.data && !reply.data.ok) throw new HttpError(422, reply.data.message);
  return reply.data as Exclude<ApprovalReply<A>, { ok: false }>;
}

/**
 * Ask about the service's sliced files, or pass a piece of one on. A 409 or 5xx means "try again later": sending a
 * piece twice does no harm. A 422 is the service's own no.
 */
export async function askControlFiles<A extends ControlFileRequest['action']>(workspaceId: string, request: ControlFileRequest & { action: A }): Promise<Exclude<FileReply<A>, FileRefusal>> {
  const socket = await connected(workspaceId, 'so its files cannot be reached. Check that it is running.');
  if (!socket.data.can) throw new HttpError(409, 'Printer control has only just connected. Try again in a moment.');
  if (!controlTakesFiles(workspaceId)) throw new HttpError(422, 'This version of printer control cannot do that yet. Update it first.');
  const reply = controlFileReplies[request.action].safeParse(await answerTo(socket, (waiting) => waiting.emitWithAck('control.files', request)));
  if (!reply.success) throw new HttpError(502, 'Printer control did not answer. Try again in a moment.');
  if (!reply.data.ok) throw new HttpError(422, reply.data.message);
  return reply.data as Exclude<FileReply<A>, FileRefusal>;
}
