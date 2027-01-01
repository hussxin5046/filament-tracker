import { z } from 'zod';
import { DRY_MAX_HOURS } from './drying';
import { JOB_IMAGE_MAX_BYTES, isPng, serial } from './messages';

/**
 * What the printer control service and the server say to each other, over a socket.io namespace of its own.
 *
 * This is kept apart from the bridge's messages on purpose: a bridge has no way to command a printer, and nothing
 * here is ever sent to one. The service is the one that decides. It knows only the requests below, whatever the
 * server sends. Starting, resuming, stopping, heating and changing filament need a person's passkey, and it is the
 * service that checks it: see controlApproval.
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

/** What a service says it `can` do when it takes requests that a passkey approves, and switching heaters off. */
export const CAN_APPROVE = 'approve';
/** What a service says it `can` do when it can set how the printer watches for spaghetti. */
export const CAN_WATCH = 'watch';
export const SPAGHETTI_LEVELS = ['off', 'low', 'medium', 'high'] as const;
export type SpaghettiLevel = (typeof SPAGHETTI_LEVELS)[number];
/** What a service says it `can` do when it can start and stop drying in an AMS. */
export const CAN_DRY = 'dry';
/** `nozzle` is the only one a printer has. 0 to 320 covers every model; the service has its own limits. */
export const HEATERS = ['nozzle', 'left', 'right', 'bed', 'chamber'] as const;
export type HeaterName = (typeof HEATERS)[number];
/** A tray as the printer counts it: "1:0" is the second AMS, first slot. */
const trayAt = z.string().regex(/^\d{1,3}:\d$/);
/** The printer's own number for an AMS. */
const unitAt = z.number().int().min(0).max(255);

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
  /** Heaters off. Only between prints, and the one change to a temperature that needs no approval. */
  z.object({ action: z.literal('cool'), serial, heater: z.enum(HEATERS) }),
  /** Starting needs a passkey (see controlTask); stopping never does. */
  z.object({ action: z.literal('stop_drying'), serial, unit: unitAt }),
  /** How readily the printer's own camera check for spaghetti stops a print. */
  z.object({ action: z.literal('spaghetti'), serial, level: z.enum(SPAGHETTI_LEVELS) }),
]);
export type ControlRequest = z.output<typeof controlRequest>;

/** `unknown`: it was sent and the printer gave no answer. It must never be shown as success. */
export const controlReply = z.object({ result: z.enum(['accepted', 'refused', 'unknown']), message: z.string().max(500) });
export type ControlReply = z.output<typeof controlReply>;

/**
 * What needs a person's passkey. First the service is asked: it looks at the printer and answers with the question in
 * its own words and a one-time value for the passkey to sign. Then the signed answer is sent. The service checks it
 * against a passkey its owner has trusted on the service's own page, looks at the printer again, and only acts when
 * nothing has changed. Wrkbench passes both on and can approve nothing by itself.
 */
export const controlTask = z.discriminatedUnion('do', [
  z.object({ do: z.literal('resume') }),
  z.object({ do: z.literal('stop') }),
  z.object({ do: z.literal('heat'), heater: z.enum(HEATERS), celsius: z.number().int().min(1).max(320) }),
  z.object({ do: z.literal('load'), slot: trayAt }),
  z.object({ do: z.literal('unload'), slot: trayAt }),
  /** The service has each unit's own, tighter, limits. */
  z.object({ do: z.literal('dry'), unit: unitAt, celsius: z.number().int().min(45).max(85), hours: z.number().int().min(1).max(DRY_MAX_HOURS) }),
  /** `slots` gives the tray for a filament number. One left out is matched by material and colour. */
  z.object({ do: z.literal('print'), file: z.string().regex(/^[0-9a-f]{16}$/), plate: z.number().int().min(1).max(99), slots: z.record(z.string().regex(/^\d{1,2}$/), trayAt).default({}) }),
]);
export type ControlTask = z.output<typeof controlTask>;

const base64url = (max: number) => z.string().regex(/^[\w-]+$/).max(max);
/** The device's answer. The library that checks it reads the rest; here it only has to be a sane shape and size. */
export const passkeyAnswer = z.object({
  id: base64url(1400), rawId: base64url(1400), type: z.literal('public-key'), clientExtensionResults: z.object({}).default({}),
  response: z.object({ clientDataJSON: base64url(4000), authenticatorData: base64url(4000), signature: base64url(4000), userHandle: base64url(200).optional() }),
});
export type PasskeyAnswer = z.output<typeof passkeyAnswer>;

export const controlApproval = z.discriminatedUnion('action', [
  /** `passkeys` are the ids of the ones the person asking has. */
  z.object({ action: z.literal('ask'), serial, task: controlTask, passkeys: z.array(base64url(1400)).max(20) }),
  z.object({ action: z.literal('answer'), id: z.uuid(), passkey: passkeyAnswer }),
  /** Asks the service's owner to trust a passkey. It counts for nothing until they have, on the service's page. */
  z.object({ action: z.literal('offer'), id: base64url(1400), publicKey: base64url(4000), site: z.string().min(1).max(253), origins: z.array(z.url().max(300)).min(1).max(4), name: z.string().max(60), person: z.string().max(100) }),
]);
export type ControlApproval = z.output<typeof controlApproval>;

/** What a print uses, and the tray for each filament. */
const printFilaments = z.array(z.object({ id: z.number().int(), material: z.string().max(80).nullable(), colour: z.string().max(9).nullable(), grams: z.number(), slot: z.string().max(5).nullable() })).max(64);

export const controlQuestion = z.object({
  title: z.string().max(200),
  /** For a print: the name the printer will show for it. */
  print: z.string().max(200).optional(),
  lines: z.array(z.string().max(400)).max(40),
  /** What to look at first. */
  checks: z.array(z.string().max(400)).max(60),
  /** Reasons it cannot be done as asked. With any, there is nothing to approve. */
  problems: z.array(z.string().max(400)).max(60),
  /** For a print: where each filament comes from, and what else is loaded. */
  filaments: printFilaments.default([]),
  trays: z.array(z.object({ slot: z.string().max(5), label: z.string().max(60), material: z.string().max(80).nullable(), colour: z.string().max(9).nullable() })).max(64).default([]),
});
export type ControlQuestion = z.input<typeof controlQuestion>;

const no = z.object({ ok: z.literal(false), message: z.string().max(500) });
export const controlApprovalReplies = {
  /** `approve` is missing when there are problems, or when none of the person's passkeys is trusted yet. */
  ask: z.union([z.object({ ok: z.literal(true), question: controlQuestion, page: z.url({ protocol: /^https?$/ }).max(300), approve: z.object({ id: z.uuid(), challenge: base64url(100), site: z.string().max(253), passkeys: z.array(base64url(1400)).min(1).max(20) }).nullable() }), no]),
  answer: controlReply,
  offer: z.union([z.object({ ok: z.literal(true) }), no]),
};
export type ApprovalAction = ControlApproval['action'];
export type ApprovalReply<A extends ApprovalAction = ApprovalAction> = z.output<(typeof controlApprovalReplies)[A]>;

/** A start that has been approved and is not on the printer yet, or what came of it. Null once it is printing. */
export const controlStart = z.object({
  serial, start: z.object({ title: z.string().max(200), going: z.boolean(), message: z.string().max(500) }).nullable(),
  /** The approval that came to nothing. Only when it is certain that the printer was not started. */
  notStarted: z.uuid().optional(),
  /** A print approved elsewhere, such as through Claude, so that Wrkbench can charge what it uses too. */
  print: z.object({ id: z.uuid(), filaments: printFilaments }).optional(),
});
export type ControlStart = z.output<typeof controlStart>;
/** What goes with a start besides how it is getting on. */
export type StartDetails = Pick<ControlStart, 'notStarted' | 'print'>;

export const controlPairResponse = z.object({ token: z.string(), workspaceName: z.string() });

export interface ControlToServerEvents {
  'control.hello': (payload: ControlHello) => void;
  'control.start': (payload: ControlStart) => void;
}
export interface ServerToControlEvents {
  'control.do': (payload: ControlRequest, ack: (reply: ControlReply) => void) => void;
  'control.approval': (payload: ControlApproval, ack: (reply: ApprovalReply) => void) => void;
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
