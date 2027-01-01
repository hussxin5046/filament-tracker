import { alertFor } from '@/integrations/alerts';
import { notifyWorkspace } from '@/services/push';
import { applyMergePatch, deepEqual, type CodeState, type ControlStart, type Doc, type LinkStatus, type PrinterReport, type PrinterStatus, type ReportAck } from '@filament-tracker/protocol';
import { prisma, type Json } from '@/db';
import { syncFeeders, type PendingOutcome } from '@/integrations/amsSync';
import { reconcileRun, thumbnailRunFor, type JobFileReader } from '@/integrations/runs';
import { bambuAdapter } from '@/integrations/bambu/normalize';
import { traySignature } from '@/integrations/spoolMatch';
import { emptyReading, type PrinterAdapter, type PrinterConnection, type PrinterReading, type PrinterState } from '@/integrations/types';
import { emitToWorkspace, notifyWorkspaceSoon } from '@/realtime';

/**
 * Every connected printer's latest status, held in memory.
 *
 * Printers report every second or two, so none of that is written to the database as it arrives. Browsers get
 * it over the socket ("printer:state"). The database only changes when something real does: a spool swapped,
 * a feeder added, the printer's firmware or model becoming known. The last reading is also saved now and then
 * (at most once a minute, and when a bridge goes away) so there is something to show while a bridge is offline
 * or after a restart.
 */

const ADAPTERS: Record<string, PrinterAdapter> = { bambu: bambuAdapter };
export const adapterFor = (vendor: string): PrinterAdapter => ADAPTERS[vendor] ?? bambuAdapter;

interface Entry {
  linkId: string;
  workspaceId: string;
  machineId: string;
  machineName: string;
  bridgeId: string;
  serial: string;
  adapter: PrinterAdapter;
  /** The printer's own document as the bridge last described it; null until a full report arrives. */
  doc: Doc | null;
  /** Sequence number of the last report taken from the current connection; -1 when a full one is needed. */
  seq: number;
  reading: PrinterReading | null;
  asOf: number | null;
  endsAt: number | null;
  link: LinkStatus | null;
  codeState: CodeState;
  modelName: string;
  firmware: string;
  cameraOn: boolean;
  /** Changed since it was last saved. */
  dirty: boolean;
  emitTimer: ReturnType<typeof setTimeout> | null;
  lastEmitAt: number;
  /** What the feeders held when they were last synced to the database. */
  syncedSignature: string | null;
  lastSyncAt: number;
  syncTimer: ReturnType<typeof setTimeout> | null;
  emptySince: Map<string, number>;
  /** The printer's state and print name when its prints were last brought up to date. */
  runSignature: string | null;
  runPending: boolean;
  /** The print whose picture goes with what the printer is showing, if it has one. */
  thumbnailRunId: string | null;
  /** A spool scanned to go into this printer next (see PendingSpool in amsSync.ts). Never saved: it lasts two minutes. */
  pendingSpool: Pending | null;
  /** The reading people have been told about, and when each fault was last mentioned. */
  told: PrinterReading | null;
  toldCodes: Map<string, number>;
  alertTimer: ReturnType<typeof setTimeout> | null;
  /** When a pause was last asked for in Wrkbench. */
  pauseAskedAt: number;
}

interface Pending {
  itemId: string;
  itemName: string;
  expiresAt: number;
  timer: ReturnType<typeof setTimeout>;
}

const entries = new Map<string, Entry>();
const onlineBridges = new Set<string>();

const EMIT_GAP_MS = 1000;
const SAVE_EVERY_MS = 60_000;
const RESYNC_EVERY_MS = 10 * 60_000;
const SYNC_DEBOUNCE_MS = 1500;

// ---- One writer at a time ----------------------------------------------------------
// SQLite takes one writer; request handlers may hold it for a while. Everything a printer causes to be written
// goes through this queue, so a burst of reports can never pile up competing transactions.

let writes: Promise<unknown> = Promise.resolve();

export function enqueueWrite<T>(work: () => Promise<T>): Promise<T | undefined> {
  const next = writes.then(work).catch((cause: unknown) => {
    console.error('Printer update could not be saved', cause);
    return undefined;
  });
  writes = next;
  return next;
}

/** Resolves once every queued write has finished. For shutdown and tests. */
export const writesSettled = (): Promise<unknown> => writes;

// ---- Reading state out -------------------------------------------------------------

function connectionOf(entry: Entry): PrinterConnection {
  if (!onlineBridges.has(entry.bridgeId)) return entry.reading ? 'bridge_offline' : 'never_seen';
  if (entry.codeState !== 'ok') return 'needs_code';
  if (entry.link === 'online') return 'live';
  return entry.reading ? 'printer_unreachable' : entry.link === 'connecting' || entry.link === null ? 'never_seen' : 'printer_unreachable';
}

interface Controlled {
  serials: Set<string>;
  canAdjust: boolean;
  canApprove: boolean;
  canDry: boolean;
  canWatch: boolean;
}
/** The serial numbers each workspace's printer control service may command, while it is connected, and the prints it is starting. */
const controlled = new Map<string, Controlled & { starts: Map<string, ControlStart['start']> }>();

/** The service connected, or went away (null): the buttons appear or go for everyone looking. */
export function setControlled(workspaceId: string, service: Controlled | null): void {
  if (service) controlled.set(workspaceId, { ...service, starts: new Map() });
  else controlled.delete(workspaceId);
  for (const entry of entries.values()) if (entry.workspaceId === workspaceId) emitSoon(entry);
}

/** How an approved start is getting on. The service tells it all again each time it connects. */
export function setStart(workspaceId: string, { serial, start }: ControlStart): void {
  const service = controlled.get(workspaceId);
  if (!service?.serials.has(serial.toUpperCase())) return;
  service.starts.set(serial.toUpperCase(), start);
  for (const entry of entries.values()) if (entry.workspaceId === workspaceId && entry.serial.toUpperCase() === serial.toUpperCase()) emitSoon(entry);
}

function stateOf(entry: Entry): PrinterState {
  const service = controlled.get(entry.workspaceId);
  const control = service?.serials.has(entry.serial.toUpperCase()) ?? false;
  return {
    ...(entry.reading ?? emptyReading()),
    v: 1,
    machineId: entry.machineId,
    printerLinkId: entry.linkId,
    connection: connectionOf(entry),
    asOf: entry.asOf,
    endsAt: entry.endsAt,
    thumbnailRunId: entry.reading?.print ? entry.thumbnailRunId : null,
    camera: entry.cameraOn,
    control,
    canAdjust: control && service!.canAdjust,
    canApprove: control && service!.canApprove,
    canDry: control && service!.canDry,
    canWatch: control && service!.canWatch,
    start: (control && service!.starts.get(entry.serial.toUpperCase())) || null,
  };
}

export const statesForWorkspace = (workspaceId: string): PrinterState[] =>
  [...entries.values()].filter((entry) => entry.workspaceId === workspaceId).map(stateOf);

/** Tell browsers, at most once a second per printer; the last change in a burst always goes out. */
function emitSoon(entry: Entry): void {
  if (entry.emitTimer) return;
  const wait = Math.max(0, EMIT_GAP_MS - (Date.now() - entry.lastEmitAt));
  entry.emitTimer = setTimeout(() => {
    entry.emitTimer = null;
    entry.lastEmitAt = Date.now();
    if (entries.get(entry.linkId) === entry) emitToWorkspace(entry.workspaceId, 'printer:state', stateOf(entry));
  }, wait);
  entry.emitTimer.unref();
}

// ---- Keeping track of printers -------------------------------------------------------

interface LinkRow {
  id: string;
  workspaceId: string;
  machineId: string;
  bridgeId: string;
  vendor: string;
  serial: string;
  codeState: string;
  modelName: string;
  firmware: string;
  cameraOn: boolean;
  lastState: unknown;
  machine: { name: string };
}

const linkSelect = {
  id: true, workspaceId: true, machineId: true, bridgeId: true, vendor: true, serial: true, codeState: true,
  modelName: true, firmware: true, cameraOn: true, lastState: true, machine: { select: { name: true } },
} as const;

interface Saved {
  reading: PrinterReading;
  asOf: number | null;
  endsAt: number | null;
}

export function trackPrinter(link: LinkRow): void {
  const previous = entries.get(link.id);
  if (previous?.alertTimer) clearTimeout(previous.alertTimer);
  const saved = link.lastState as Saved | null;
  entries.set(link.id, {
    linkId: link.id, workspaceId: link.workspaceId, machineId: link.machineId, machineName: link.machine.name,
    bridgeId: link.bridgeId, serial: link.serial, adapter: adapterFor(link.vendor),
    doc: previous?.doc ?? null, seq: previous?.seq ?? -1,
    reading: previous?.reading ?? saved?.reading ?? null,
    asOf: previous?.asOf ?? saved?.asOf ?? null,
    endsAt: previous?.endsAt ?? saved?.endsAt ?? null,
    link: previous?.link ?? null,
    codeState: (link.codeState as CodeState) ?? 'ok',
    modelName: link.modelName, firmware: link.firmware, cameraOn: link.cameraOn,
    dirty: false, emitTimer: null, lastEmitAt: 0,
    syncedSignature: previous?.syncedSignature ?? null, lastSyncAt: previous?.lastSyncAt ?? 0, syncTimer: null,
    emptySince: previous?.emptySince ?? new Map(),
    runSignature: previous?.runSignature ?? null, runPending: false, thumbnailRunId: previous?.thumbnailRunId ?? null,
    pendingSpool: previous?.pendingSpool ?? null,
    told: previous?.told ?? saved?.reading ?? null, toldCodes: previous?.toldCodes ?? new Map(), alertTimer: null, pauseAskedAt: previous?.pauseAskedAt ?? 0,
  });
}

export async function trackPrinterById(linkId: string): Promise<void> {
  const link = await prisma.printerLink.findUnique({ where: { id: linkId }, select: linkSelect });
  if (link) trackPrinter(link);
}

/** The camera was switched on or off: everyone looking sees it appear or go. */
export function setCamera(linkId: string, on: boolean): void {
  const entry = entries.get(linkId);
  if (!entry) return;
  entry.cameraOn = on;
  emitSoon(entry);
}

export function forgetPrinter(linkId: string): void {
  const entry = entries.get(linkId);
  if (!entry) return;
  if (entry.emitTimer) clearTimeout(entry.emitTimer);
  if (entry.syncTimer) clearTimeout(entry.syncTimer);
  if (entry.alertTimer) clearTimeout(entry.alertTimer);
  if (entry.pendingSpool) clearTimeout(entry.pendingSpool.timer);
  entries.delete(linkId);
}

let saveTimer: ReturnType<typeof setInterval> | null = null;

/** At start-up: every linked printer, with its last saved reading. Nothing is written and no status changes. */
export async function hydrateRegistry(): Promise<void> {
  const links = await prisma.printerLink.findMany({ select: linkSelect });
  links.forEach(trackPrinter);
  saveTimer ??= setInterval(() => {
    const now = Date.now();
    for (const entry of entries.values()) {
      if (entry.dirty) void save(entry);
      // Readings (humidity, drying) drift without any tray changing; catch them up now and then.
      if (entry.reading && connectionOf(entry) === 'live' && now - entry.lastSyncAt > RESYNC_EVERY_MS) scheduleSync(entry, 0);
      if (entry.reading && connectionOf(entry) === 'live' && entry.reading.phase !== 'idle') followPrint(entry);
    }
  }, SAVE_EVERY_MS);
  saveTimer.unref();
}

function save(entry: Entry): Promise<unknown> {
  entry.dirty = false;
  if (!entry.reading) return Promise.resolve();
  const saved: Saved = { reading: entry.reading, asOf: entry.asOf, endsAt: entry.endsAt };
  return enqueueWrite(() =>
    prisma.printerLink.updateMany({
      where: { id: entry.linkId },
      data: { lastState: saved as unknown as Json, lastStateAt: new Date(), modelName: entry.modelName, firmware: entry.firmware, codeState: entry.codeState },
    }),
  );
}

/** Save everything that changed. Called when the server is asked to stop. */
export async function flushRegistry(): Promise<void> {
  for (const entry of entries.values()) if (entry.dirty) void save(entry);
  await writesSettled();
}

// ---- Feeders and spools ------------------------------------------------------------

const feederSignature = (reading: PrinterReading): string =>
  reading.feeders.map((feeder) => `${feeder.key}=${feeder.trays.map((tray) => `${tray.position}:${traySignature(tray)}`).join(',')}`).join(';');

function scheduleSync(entry: Entry, delay = SYNC_DEBOUNCE_MS): void {
  if (entry.syncTimer) return;
  entry.syncTimer = setTimeout(() => {
    entry.syncTimer = null;
    const reading = entry.reading;
    if (!reading || entries.get(entry.linkId) !== entry) return;
    const signature = feederSignature(reading);
    void enqueueWrite(async () => {
      // Read when the write runs, not when it was scheduled: a scan made in between still counts.
      const pending = entries.get(entry.linkId)?.pendingSpool ?? null;
      const result = await syncFeeders(entry, reading, entry.emptySince, Date.now(), pending);
      if (result.pending && pending) settlePending(entry.linkId, pending, result.pending);
      entry.lastSyncAt = Date.now();
      // Until a tray that went empty has settled, the sync is not finished: keep the old signature so it runs again.
      if (result.retryInMs === null) entry.syncedSignature = signature;
      else scheduleSync(entry, result.retryInMs + 250);
      if (result.changed) notifyWorkspaceSoon(entry.workspaceId);
    });
  }, delay);
  entry.syncTimer.unref();
}

// ---- Scan, then insert ---------------------------------------------------------------

export const PENDING_SPOOL_MS = 2 * 60_000;

/** What browsers are told about a scanned spool waiting to go into a printer ("printer:pending-spool"). */
export interface PendingSpoolEvent {
  machineId: string;
  itemId: string;
  itemName: string;
  state: 'armed' | 'linked' | 'dropped' | 'expired' | 'cancelled';
  /** When the wait ends (armed only). */
  expiresAt?: number;
  /** Where it went (linked only), e.g. "AMS 1 slot 2". */
  place?: string;
  mismatch?: boolean;
  reason?: 'several' | 'gone';
}

const liveEntryFor = (workspaceId: string, machineId: string): Entry | undefined =>
  [...entries.values()].find((entry) => entry.workspaceId === workspaceId && entry.machineId === machineId);

function announce(entry: Entry, pending: Pending, rest: Omit<PendingSpoolEvent, 'machineId' | 'itemId' | 'itemName'>): void {
  emitToWorkspace(entry.workspaceId, 'printer:pending-spool', { machineId: entry.machineId, itemId: pending.itemId, itemName: pending.itemName, ...rest } satisfies PendingSpoolEvent);
}

/**
 * The next tray loaded on this machine's printer is this item. Replaces an earlier scan for the same printer.
 * Returns when the wait ends, or null when the machine has no printer that is reporting right now.
 */
export function armPendingSpool(workspaceId: string, machineId: string, item: { id: string; name: string }): number | null {
  const entry = liveEntryFor(workspaceId, machineId);
  if (!entry || connectionOf(entry) !== 'live') return null;
  if (entry.pendingSpool) clearTimeout(entry.pendingSpool.timer);
  const expiresAt = Date.now() + PENDING_SPOOL_MS;
  const pending: Pending = {
    itemId: item.id, itemName: item.name, expiresAt,
    timer: setTimeout(() => {
      const current = entries.get(entry.linkId);
      if (current?.pendingSpool !== pending) return;
      current.pendingSpool = null;
      announce(current, pending, { state: 'expired' });
    }, PENDING_SPOOL_MS),
  };
  pending.timer.unref();
  entry.pendingSpool = pending;
  announce(entry, pending, { state: 'armed', expiresAt });
  return expiresAt;
}

/** Stop waiting. True when there was something to stop. */
export function cancelPendingSpool(workspaceId: string, machineId: string): boolean {
  const entry = liveEntryFor(workspaceId, machineId);
  const pending = entry?.pendingSpool;
  if (!entry || !pending) return false;
  clearTimeout(pending.timer);
  entry.pendingSpool = null;
  announce(entry, pending, { state: 'cancelled' });
  return true;
}

/** A sync used the scan (or gave up on it). Ignored if the member has scanned again in the meantime. */
function settlePending(linkId: string, pending: Pending, outcome: PendingOutcome): void {
  const entry = entries.get(linkId);
  if (!entry || entry.pendingSpool !== pending) return;
  clearTimeout(pending.timer);
  entry.pendingSpool = null;
  if (outcome.result === 'linked') announce(entry, pending, { state: 'linked', place: outcome.place, mismatch: outcome.mismatch });
  else announce(entry, pending, { state: 'dropped', reason: outcome.reason });
}

// ---- Prints ------------------------------------------------------------------------

type FileReaderFor = (bridgeId: string, printerId: string) => JobFileReader;
let fileReaderFor: FileReaderFor = () => async () => null;

/** How to read a print's sliced file through a bridge. Set by the gateway, which owns the connections. */
export function setJobFileReader(reader: FileReaderFor): void {
  fileReaderFor = reader;
}

/** Bring the record of this printer's prints (and their jobs) in line with what it is doing. One at a time per printer. */
function followPrint(entry: Entry): void {
  if (entry.runPending || !entry.reading || !entry.doc) return;
  entry.runPending = true;
  const reading = entry.reading;
  const doc = entry.doc;
  // Not through the write queue: reading the sliced file can take a minute, and nothing else should wait on it.
  // Its own writes are small, and only one of these runs per printer at a time.
  reconcileRun(entry, reading, doc, fileReaderFor(entry.bridgeId, entry.linkId))
    .then(async (changed) => {
      if (changed) notifyWorkspaceSoon(entry.workspaceId);
      const thumbnailRunId = await thumbnailRunFor(entry.linkId, reading.print?.name ?? null);
      if (thumbnailRunId !== entry.thumbnailRunId) {
        entry.thumbnailRunId = thumbnailRunId;
        emitSoon(entry);
      }
    })
    .catch((cause: unknown) => console.error('Could not follow a print', cause))
    .finally(() => {
      entry.runPending = false;
      // Whatever happened while this one ran is looked at now.
      const latest = entry.reading ? `${entry.reading.phase}|${entry.reading.print?.name ?? ''}` : null;
      if (latest !== null && latest !== `${reading.phase}|${reading.print?.name ?? ''}`) followPrint(entry);
    });
}

// ---- Telling people ----------------------------------------------------------------

/** A pause and its reason can come in separate reports, so both are waited for. */
const ALERT_WAIT_MS = 5000;
/** A fault that comes and goes is mentioned once in this time. */
const ALERT_QUIET_MS = 30 * 60_000;

const alertNow = (entry: Entry) =>
  entry.told && entry.reading && alertFor(entry.told, entry.reading, { machine: entry.machineName, asked: Date.now() - entry.pauseAskedAt < 60_000, quiet: (code) => Date.now() - (entry.toldCodes.get(code) ?? 0) < ALERT_QUIET_MS });

/** Looks at each new reading, and a few seconds later tells people if there is still something to tell. */
function watchPrint(entry: Entry): void {
  if (entry.alertTimer) return;
  if (!alertNow(entry)) {
    entry.told = entry.reading;
    return;
  }
  entry.alertTimer = setTimeout(() => {
    entry.alertTimer = null;
    const alert = alertNow(entry);
    entry.told = entry.reading;
    if (!alert) return;
    for (const code of alert.codes) entry.toldCodes.set(code, Date.now());
    notifyWorkspace(entry.workspaceId, alert.kinds, { title: alert.title, body: alert.body, path: `/machines?workspace=${entry.workspaceId}&printer=${entry.machineId}`, tag: entry.linkId })
      .catch((cause: unknown) => console.error('Could not tell anyone about a print', cause));
  }, ALERT_WAIT_MS);
  entry.alertTimer.unref();
}

/** Someone pressed Pause in Wrkbench, so the pause that follows is no news. */
export function pauseAsked(linkId: string): void {
  const entry = entries.get(linkId);
  if (entry) entry.pauseAskedAt = Date.now();
}

// ---- What bridges tell us ------------------------------------------------------------

function accept(entry: Entry, doc: Doc): void {
  entry.doc = doc;
  const reading = entry.adapter.read(doc, entry);
  const now = Date.now();
  const before = entry.reading;
  entry.reading = reading;
  entry.asOf = now;
  entry.endsAt = reading.print?.remainingMinutes != null && (reading.phase === 'printing' || reading.phase === 'paused') ? now + reading.print.remainingMinutes * 60_000 : null;
  watchPrint(entry);
  if (reading.modelName && reading.modelName !== entry.modelName) entry.modelName = reading.modelName;
  if (reading.firmware && reading.firmware !== entry.firmware) entry.firmware = reading.firmware;
  if (!deepEqual(before, reading)) {
    entry.dirty = true;
    emitSoon(entry);
  }
  if (entry.pendingSpool && before && feederSignature(before) !== feederSignature(reading)) {
    // Someone is standing at the printer waiting for this tray: look now, not when a settling tray is next retried.
    if (entry.syncTimer) clearTimeout(entry.syncTimer);
    entry.syncTimer = null;
    scheduleSync(entry);
  } else if (feederSignature(reading) !== entry.syncedSignature) scheduleSync(entry);
  // A print starting, ending or changing is acted on at once; progress in between is caught up once a minute.
  const runSignature = `${reading.phase}|${reading.print?.name ?? ''}`;
  if (runSignature !== entry.runSignature) {
    entry.runSignature = runSignature;
    followPrint(entry);
  }
}

/** One step of a printer's document from its bridge. The answer tells the bridge whether to carry on or start over. */
export function ingestReport(bridgeId: string, report: PrinterReport): ReportAck {
  const entry = entries.get(report.printerId);
  // Not this bridge's printer (or one that was just removed): nothing to resend.
  if (!entry || entry.bridgeId !== bridgeId) return { ok: true };
  if (report.kind === 'full') {
    entry.seq = report.seq;
    accept(entry, report.data);
    return { ok: true };
  }
  if (report.seq <= entry.seq && entry.seq !== -1) return { ok: true };
  if (entry.doc === null || entry.seq === -1 || report.seq !== entry.seq + 1) {
    entry.seq = -1;
    return { ok: false, resync: true };
  }
  entry.seq = report.seq;
  accept(entry, applyMergePatch(entry.doc, report.data) as Doc);
  return { ok: true };
}

export function setLinkStatus(bridgeId: string, status: PrinterStatus): void {
  const entry = entries.get(status.printerId);
  if (!entry || entry.bridgeId !== bridgeId) return;
  if (entry.link === status.link && entry.codeState === status.codeState) return;
  const codeChanged = entry.codeState !== status.codeState;
  entry.link = status.link;
  entry.codeState = status.codeState;
  emitSoon(entry);
  if (codeChanged) {
    void enqueueWrite(() => prisma.printerLink.updateMany({ where: { id: entry.linkId }, data: { codeState: entry.codeState } }));
    notifyWorkspaceSoon(entry.workspaceId);
  }
}

export function bridgeConnected(bridgeId: string): void {
  onlineBridges.add(bridgeId);
  for (const entry of entries.values()) {
    if (entry.bridgeId !== bridgeId) continue;
    // A new connection starts its numbering again and always opens with a full report.
    entry.seq = -1;
    entry.link = null;
    emitSoon(entry);
  }
}

export function bridgeDisconnected(bridgeId: string): void {
  onlineBridges.delete(bridgeId);
  for (const entry of entries.values()) {
    if (entry.bridgeId !== bridgeId) continue;
    entry.link = null;
    emitSoon(entry);
    if (entry.dirty) void save(entry);
  }
}

/** For tests: forget everything. */
export function resetRegistry(): void {
  for (const linkId of [...entries.keys()]) forgetPrinter(linkId);
  onlineBridges.clear();
  if (saveTimer) clearInterval(saveTimer);
  saveTimer = null;
}
