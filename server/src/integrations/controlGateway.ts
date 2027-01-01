import type { Namespace, Server, Socket } from 'socket.io';
import {
  CONTROL_NAMESPACE, controlAuth, controlHello, controlReply,
  type ControlReply, type ControlRequest, type ControlToServerEvents, type ServerToControlEvents,
} from '@filament-tracker/protocol';
import { prisma } from '@/db';
import { env } from '@/env';
import { HttpError } from '@/http';
import { setControlled } from '@/integrations/registry';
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
      socket.data = { workspaceId: control.workspaceId, tokenHash, instanceId, serials: new Set() };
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
      setControlled(workspaceId, hello.data.serials);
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

export const controlOnline = (workspaceId: string): boolean => sockets.get(workspaceId)?.connected ?? false;

/** Drop the service now, after it is removed or paired again. */
export function disconnectControl(workspaceId: string): void {
  sockets.get(workspaceId)?.disconnect(true);
}

/** Pass one request on. Sent once and never repeated: with no answer, the answer is that it is not known. */
export async function askControl(workspaceId: string, request: ControlRequest): Promise<ControlReply> {
  const socket = sockets.get(workspaceId);
  const current = await prisma.printerControl.findUnique({ where: { workspaceId }, select: { tokenHash: true } });
  if (!socket?.connected || current?.tokenHash !== socket.data.tokenHash) {
    // Not a 5xx: the app reads those as "it may have been sent", which is true of one from the hosting in between.
    throw new HttpError(409, 'Printer control is not connected right now, so nothing was sent. Check that it is running, or use the printer\'s own screen.');
  }
  if (!socket.data.serials.has(request.serial.toUpperCase())) {
    throw new HttpError(409, 'This printer is not in the settings of printer control, so nothing was sent.');
  }
  let gone = () => {};
  const dropped = new Promise<null>((resolve) => {
    gone = () => resolve(null);
    socket.once('disconnect', gone);
  });
  try {
    const reply = controlReply.safeParse(await Promise.race([socket.timeout(REPLY_MS).emitWithAck('control.do', request), dropped]));
    return reply.success ? reply.data : NOT_KNOWN;
  } catch {
    return NOT_KNOWN;
  } finally {
    socket.off('disconnect', gone);
  }
}
