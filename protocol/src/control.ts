import { z } from 'zod';
import { serial } from './messages';

/**
 * What the printer control service and the server say to each other, over a socket.io namespace of its own.
 *
 * This is kept apart from the bridge's messages on purpose: a bridge has no way to command a printer, and nothing
 * here is ever sent to one. The service is the one that decides. It knows only the requests below, whatever the
 * server sends, and there is none that starts, resumes, cancels or heats anything.
 */
export const CONTROL_NAMESPACE = '/control';

export const controlAuth = z.object({ token: z.string().min(32).max(128), version: z.string().max(40),
  /** New each time the program starts: tells a reconnect from a second copy. Absent from version 0.1.0. */
  instanceId: z.string().min(8).max(64).optional(),
});
export type ControlAuth = z.output<typeof controlAuth>;

/** The printers the service may command, sent each time it connects. */
export const controlHello = z.object({ serials: z.array(serial).max(20) });
export type ControlHello = z.output<typeof controlHello>;

export const controlRequest = z.discriminatedUnion('action', [
  z.object({ action: z.literal('pause'), serial }),
  z.object({ action: z.literal('light'), serial, on: z.boolean() }),
]);
export type ControlRequest = z.output<typeof controlRequest>;

/** `unknown`: it was sent and the printer gave no answer. It must never be shown as success. */
export const controlReply = z.object({ result: z.enum(['accepted', 'refused', 'unknown']), message: z.string().max(500) });
export type ControlReply = z.output<typeof controlReply>;

export const controlPairResponse = z.object({ token: z.string(), workspaceName: z.string() });

export interface ControlToServerEvents {
  'control.hello': (payload: ControlHello) => void;
}
export interface ServerToControlEvents {
  'control.do': (payload: ControlRequest, ack: (reply: ControlReply) => void) => void;
}
