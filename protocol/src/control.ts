import { z } from 'zod';
import { JOB_IMAGE_MAX_BYTES, isPng, serial } from './messages';

/**
 * What the printer control service and the server say to each other, over a socket.io namespace of its own.
 *
 * This is kept apart from the bridge's messages on purpose: a bridge has no way to command a printer, and nothing
 * here is ever sent to one. The service is the one that decides. It knows only the requests below, whatever the
 * server sends, and there is none that starts, resumes, cancels or heats anything.
 */
export const CONTROL_NAMESPACE = '/control';

/** In the printer's own order, slowest first. */
export const SPEEDS = ['quiet', 'standard', 'sport', 'ludicrous'] as const;
export type Speed = (typeof SPEEDS)[number];
export const FANS = ['part', 'aux', 'aux2', 'exhaust'] as const;
export type Fan = (typeof FANS)[number];
/** Which way the part that moves goes, seen from the front. */
export const DIRECTIONS = ['left', 'right', 'back', 'front', 'up', 'down'] as const;
export type Direction = (typeof DIRECTIONS)[number];
/** What a service says it `can` do when it knows every request but the first two. */
export const CAN_ADJUST = 'adjust';

export const controlAuth = z.object({ token: z.string().min(32).max(128), version: z.string().max(40),
  /** New each time the program starts: tells a reconnect from a second copy. Absent from version 0.1.0. */
  instanceId: z.string().min(8).max(64).optional(),
});
export type ControlAuth = z.output<typeof controlAuth>;

/** The printers the service may command, sent each time it connects. */
export const controlHello = z.object({
  serials: z.array(serial).max(20),
  /** What this version does beyond pausing and the light, so that Wrkbench offers nothing it would refuse. */
  can: z.array(z.string().max(20)).max(20).default([]),
});
export type ControlHello = z.input<typeof controlHello>;

export const controlRequest = z.discriminatedUnion('action', [
  z.object({ action: z.literal('pause'), serial }),
  z.object({ action: z.literal('light'), serial, on: z.boolean() }),
  z.object({ action: z.literal('speed'), serial, speed: z.enum(SPEEDS) }),
  z.object({ action: z.literal('fan'), serial, fan: z.enum(FANS), percent: z.number().int().min(0).max(100).multipleOf(10) }),
  z.object({ action: z.literal('home'), serial }),
  z.object({ action: z.literal('move'), serial, direction: z.enum(DIRECTIONS), mm: z.union([z.literal(1), z.literal(10)]) }),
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
  'control.files': (payload: ControlFileRequest, ack: (reply: FileReply) => void) => void;
}

/**
 * Sliced files, in a message of their own so that nothing here can be mistaken for a command to a printer. Files can
 * be looked at and added. There is no request that deletes one, replaces one or sends one to a printer.
 */
export const FILE_MAX_BYTES = 500 * 1024 * 1024;
/** A file travels in pieces of this size: a dropped connection costs one piece, and a pause never waits long behind it. */
export const FILE_PIECE_BYTES = 1024 * 1024;

const fileKey = z.string().regex(/^[0-9a-f]{16}$/);
const uploadId = z.uuid();
const pieceBytes = z.custom<Uint8Array>((value) => value instanceof Uint8Array && value.byteLength > 0 && value.byteLength <= FILE_PIECE_BYTES);

export const controlFileRequest = z.discriminatedUnion('action', [
  z.object({ action: z.literal('list') }),
  z.object({ action: z.literal('picture'), key: fileKey }),
  /** `by` is whoever is adding it: the same person starting again takes the place of their own earlier try. */
  z.object({ action: z.literal('begin'), name: z.string().min(1).max(300), bytes: z.number().int().min(1).max(FILE_MAX_BYTES), by: z.string().min(1).max(64) }),
  z.object({ action: z.literal('piece'), id: uploadId, offset: z.number().int().min(0), data: pieceBytes }),
  z.object({ action: z.literal('finish'), id: uploadId }),
]);
export type ControlFileRequest = z.output<typeof controlFileRequest>;

export const slicedFileSummary = z.object({
  key: fileKey,
  name: z.string().max(300),
  bytes: z.number(),
  modified: z.string().max(40),
  /** Why it cannot be printed, when it cannot be read or was not sliced. */
  problem: z.string().max(300).nullable(),
  /** False until the program has read the file, which it does a few at a time. */
  read: z.boolean(),
  picture: z.boolean(),
  /** How many plates there are. Only the first few are described. */
  plateCount: z.number().int(),
  plates: z.array(z.object({
    index: z.number().int(),
    printerCode: z.string().max(12).nullable(),
    seconds: z.number().nullable(),
    filaments: z.array(z.object({ material: z.string().max(30).nullable(), colour: z.string().regex(/^#[0-9a-f]{6}$/).nullable(), grams: z.number() })).max(16),
  })).max(8),
});
export type SlicedFileSummary = z.output<typeof slicedFileSummary>;

const refusal = z.object({ ok: z.literal(false), message: z.string().max(500) });
export const controlFileReplies = {
  /** `page` is the program's own address, where every layer can be looked at. */
  list: z.union([z.object({ ok: z.literal(true), page: z.url({ protocol: /^https?$/ }).max(300), files: z.array(slicedFileSummary).max(50) }), refusal]),
  picture: z.union([z.object({ ok: z.literal(true), picture: z.custom<Uint8Array>((value) => value instanceof Uint8Array && value.byteLength <= JOB_IMAGE_MAX_BYTES && isPng(value)) }), refusal]),
  begin: z.union([z.object({ ok: z.literal(true), id: uploadId }), refusal]),
  /** `offset` is how much has arrived: where the next piece must start, whatever was sent. */
  piece: z.union([z.object({ ok: z.literal(true), offset: z.number().int() }), refusal]),
  finish: z.union([z.object({ ok: z.literal(true), name: z.string().max(300) }), refusal]),
};
export type FileAction = ControlFileRequest['action'];
export type FileRefusal = z.output<typeof refusal>;
export type FileReply<A extends FileAction = FileAction> = z.output<(typeof controlFileReplies)[A]>;
