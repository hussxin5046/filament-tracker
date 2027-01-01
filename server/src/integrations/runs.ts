import { JOB_IMAGE_MAX_BYTES, isPng, type Doc } from '@filament-tracker/protocol';
import { prisma, type Db, type Json } from '@/db';
import { HttpError } from '@/http';
import { plateFor, readSliceInfo, SLICE_INFO } from '@/integrations/threemf';
import type { PrinterAdapter, PrinterReading } from '@/integrations/types';
import { logSystemActivity } from '@/services/activity';
import { endOfQueue, finishJob, isOpen, startJob } from '@/services/jobs';
import { round } from '@/services/stock';
import { storeBytes } from '@/services/uploads';

/**
 * Following prints. When a connected printer is seen printing, the print becomes a job (or joins the job a
 * member already made for it); when the printer says it finished or failed, the job is finished with the real
 * run time and what the sliced file said each spool would give up, and stock is taken.
 *
 * Decisions are made from what the printer is doing NOW compared with the print on record, not from the moment
 * something changed. That is what makes a bridge reconnecting, the server restarting or a report arriving twice
 * harmless: the same comparison simply gives the same answer.
 */

export interface RunTarget {
  linkId: string;
  workspaceId: string;
  machineId: string;
  machineName: string;
  serial: string;
  adapter: PrinterAdapter;
}

/** One filament of a print: what the file says it uses, and the stock item in the tray it feeds from. */
export interface RunFilament {
  id: number;
  material: string | null;
  colour: string | null;
  grams: number;
  feeder: string | null;
  position: number | null;
  itemId: string | null;
  itemName: string | null;
}

/** Reads named entries of the sliced file through the bridge: text, and pictures where the bridge can. Null when it cannot. */
export type JobFileReader = (entries: string[]) => Promise<{ entries: Record<string, string>; images?: Record<string, Uint8Array> } | null>;

const busy = (reading: PrinterReading) => reading.phase === 'preparing' || reading.phase === 'printing' || reading.phase === 'paused';

const plain = (name: string) => name.toLowerCase().replace(/\.gcode\.3mf$|\.3mf$|\.gcode$/g, '').replace(/\s+/g, ' ').trim();

/**
 * How far the print has got, 0 to 1. Only read while it is actually printing: while a print is being prepared
 * the printer still shows the layer count and percentage of the print before it (seen on a real printer, where
 * a print cancelled seconds after starting was charged in full because the last one had reached 100 %), and
 * after one is stopped it resets them to zero.
 */
const progressOf = (reading: PrinterReading): number => {
  const print = reading.print;
  if (!print || (reading.phase !== 'printing' && reading.phase !== 'paused')) return 0;
  if (print.layer !== null && print.totalLayers) return Math.min(1, print.layer / print.totalLayers);
  return print.progress !== null ? Math.min(1, print.progress / 100) : 0;
};

const amsTray = (feederId: number, tray: number) => ({ feeder: `ams:${feederId}`, position: feederId >= 128 ? 1 : tray + 1 });

/**
 * Which tray each of the print's filaments comes from, as the printer announced when the print was sent.
 * Index is the filament's number minus one; a value is feeder x 4 + tray, 254 / 255 the outside holder,
 * anything else "not used".
 */
function trayFor(doc: Doc, filamentId: number, printName: string): { feeder: string; position: number } | null {
  const print = doc.print as { vir_slot?: unknown; mapping?: unknown } | undefined;
  // Printers with two outside spool holders number them 254 and 255; others use either number for their one.
  const holders = Array.isArray(print?.vir_slot) ? print.vir_slot.length : 1;
  const place = (feederId: number, tray: number) => {
    if (feederId === 254 || feederId === 255) return { feeder: holders > 1 && feederId === 255 ? 'external:1' : 'external:0', position: 1 };
    return amsTray(feederId, tray);
  };

  const job = doc.job as { subtask_name?: unknown; use_ams?: unknown; ams_mapping?: unknown; ams_mapping2?: unknown } | undefined;
  // An announcement left over from an earlier print says nothing about this one.
  const current = job && !(typeof job.subtask_name === 'string' && plain(job.subtask_name) !== plain(printName)) ? job : null;
  if (current) {
    if (current.use_ams === false) return { feeder: 'external:0', position: 1 };
    // The fuller form names feeder and tray outright.
    const named = Array.isArray(current.ams_mapping2) ? (current.ams_mapping2[filamentId - 1] as { ams_id?: unknown; slot_id?: unknown } | undefined) : undefined;
    if (named && Number.isInteger(named.ams_id) && Number.isInteger(named.slot_id)) return place(Number(named.ams_id), Number(named.slot_id));
    const value = Array.isArray(current.ams_mapping) ? Number(current.ams_mapping[filamentId - 1]) : Number.NaN;
    if (Number.isInteger(value) && value >= 0) return value >= 128 ? place(value, 0) : place(Math.floor(value / 4), value % 4);
  }
  // Newer firmware repeats the mapping in every status report (feeder in the high byte, tray in the low one, 0xFFFF
  // for "not used"), so a print whose announcement was missed can still be placed.
  const repeated = Array.isArray(print?.mapping) ? Number(print.mapping[filamentId - 1]) : Number.NaN;
  if (Number.isInteger(repeated) && repeated >= 0 && repeated !== 0xffff) return place(repeated >> 8, repeated & 0xff);
  return null;
}

const plateIndex = (doc: Doc): number | null => {
  const param = (doc.job as { param?: unknown } | undefined)?.param;
  const match = typeof param === 'string' ? /plate_(\d+)\.gcode/.exec(param) : null;
  return match ? Number(match[1]) : null;
};

interface JobFile {
  /** What the print will use; null when the slicer's summary could not be read. */
  usage: { filaments: RunFilament[]; seconds: number | null } | null;
  /** The slicer's picture of the plate being printed, a PNG. */
  picture: Uint8Array | null;
}

/** One download of the sliced file gives both what the print will use and what it looks like. Null when it gave neither. */
async function readJobFile(target: RunTarget, doc: Doc, printName: string, read: JobFileReader): Promise<JobFile | null> {
  const pictureName = `Metadata/plate_${plateIndex(doc) ?? 1}.png`;
  const reply = await read([SLICE_INFO, pictureName]).catch(() => null);
  if (!reply) return null;
  const image = reply.images?.[pictureName];
  // Checked again here: the bridge is not trusted to have sent a picture just because it was asked for one.
  const picture = image && image.byteLength <= JOB_IMAGE_MAX_BYTES && isPng(image) ? image : null;
  const xml = reply.entries[SLICE_INFO];
  const usage = xml ? await readFilaments(target, doc, printName, xml) : null;
  return usage || picture ? { usage, picture } : null;
}

/** The stock item linked to a tray right now. */
async function spoolIn(db: Db, target: RunTarget, feeder: string, position: number): Promise<{ id: string; name: string } | null> {
  const slot = await db.slot.findFirst({
    where: { position, subUnit: { workspaceId: target.workspaceId, externalId: target.adapter.externalId(target.serial, feeder) } },
    select: { item: { select: { id: true, name: true } } },
  });
  return slot?.item ?? null;
}

/** What the print will use, per filament, with the stock item in each tray as it stands now. */
async function readFilaments(target: RunTarget, doc: Doc, printName: string, xml: string): Promise<{ filaments: RunFilament[]; seconds: number | null } | null> {
  const plate = plateFor(readSliceInfo(xml), plateIndex(doc));
  if (!plate || plate.filaments.length === 0) return null;

  const filaments: RunFilament[] = [];
  for (const filament of plate.filaments) {
    const tray = trayFor(doc, filament.id, printName);
    const item = tray ? await spoolIn(prisma, target, tray.feeder, tray.position) : null;
    filaments.push({ ...filament, grams: round(filament.grams, 2), feeder: tray?.feeder ?? null, position: tray?.position ?? null, itemId: item?.id ?? null, itemName: item?.name ?? null });
  }
  return { filaments, seconds: plate.seconds };
}

interface UsageLine {
  itemId: string;
  quantity: number;
}

/** Grams become the item's own unit; an item kept in something else (pieces, metres) cannot be charged. */
async function usageLines(db: Db, workspaceId: string, filaments: RunFilament[], scale: number): Promise<UsageLine[]> {
  const byItem = new Map<string, number>();
  for (const filament of filaments) if (filament.itemId) byItem.set(filament.itemId, (byItem.get(filament.itemId) ?? 0) + filament.grams * scale);
  if (byItem.size === 0) return [];
  const items = await db.item.findMany({ where: { workspaceId, id: { in: [...byItem.keys()] } }, select: { id: true, unit: { select: { symbol: true } } } });
  const lines: UsageLine[] = [];
  for (const item of items) {
    const symbol = item.unit?.symbol.toLowerCase();
    const grams = byItem.get(item.id)!;
    if (symbol === 'g') lines.push({ itemId: item.id, quantity: round(grams, 1) });
    else if (symbol === 'kg') lines.push({ itemId: item.id, quantity: round(grams / 1000, 4) });
    else if (symbol === 'lb' || symbol === 'lbs') lines.push({ itemId: item.id, quantity: round(grams / 453.59237, 4) });
    else if (symbol === 'oz') lines.push({ itemId: item.id, quantity: round(grams / 28.349523125, 4) });
  }
  return lines;
}

/**
 * Swap the lines a print put on its job for new ones. Whatever a member added or changed is theirs and stays, and
 * an item they entered is not counted again. Returns the items whose figure is the print's own.
 */
async function replaceRunLines(db: Db, jobId: string, before: UsageLine[], after: UsageLine[]): Promise<Set<string>> {
  const job = await db.job.findUniqueOrThrow({ where: { id: jobId }, select: { source: true, usages: true } });
  const own = job.usages.filter((usage) => usage.hours === 0 && before.some((line) => line.itemId === usage.itemId && line.quantity === usage.quantity));
  const theirs = new Set(job.usages.filter((usage) => !own.includes(usage)).map((usage) => usage.itemId));
  // A member's own job with their own materials on it says what it uses: the print adds nothing.
  if (job.source !== 'printer' && own.length === 0 && theirs.size > 0) return new Set();
  const lines = after.filter((line) => !theirs.has(line.itemId));
  await db.job.update({ where: { id: jobId }, data: { usages: { deleteMany: { id: { in: own.map((usage) => usage.id) } }, create: lines } } });
  return new Set(lines.map((line) => line.itemId));
}

const filamentsOf = (run: { filaments: unknown }) => (Array.isArray(run.filaments) ? run.filaments : []) as RunFilament[];

/**
 * A member changed a slot straight from one item to another. If a print is drawing from that slot and was going to
 * charge the first item, the link was wrong: the charge moves to the new one. A real change of spool empties the
 * tray first, which unloads the slot, so it never comes through here.
 */
export async function correctRunCharge(db: Db, adapterFor: (vendor: string) => PrinterAdapter, slot: { workspaceId: string; externalId: string; position: number }, fromItemId: string, toItemId: string): Promise<void> {
  const runs = await db.printerRun.findMany({ where: { workspaceId: slot.workspaceId, endedAt: null }, include: { printerLink: { select: { vendor: true, serial: true } } } });
  for (const run of runs) {
    const filaments = filamentsOf(run);
    const fed = (f: RunFilament) =>
      f.itemId === fromItemId && f.position === slot.position && f.feeder !== null && adapterFor(run.printerLink.vendor).externalId(run.printerLink.serial, f.feeder) === slot.externalId;
    if (!filaments.some(fed)) continue;
    const item = await db.item.findUniqueOrThrow({ where: { id: toItemId }, select: { name: true } });
    const corrected = filaments.map((f) => (fed(f) ? { ...f, itemId: toItemId, itemName: item.name } : f));
    await db.printerRun.update({ where: { id: run.id }, data: { filaments: corrected as unknown as Json } });
    const open = run.jobId && (await db.job.count({ where: { id: run.jobId, status: 'in_progress' } }));
    if (run.jobId && open) await replaceRunLines(db, run.jobId, await usageLines(db, slot.workspaceId, filaments, 1), await usageLines(db, slot.workspaceId, corrected, 1));
  }
}

/** An approved start still waiting for its print. One that never showed up is left out after an hour. */
const waitingStart = (now: Date) => ({ runId: null, createdAt: { gte: new Date(now.getTime() - 60 * 60_000) } });

/** What an approved print will use, with the stock item in each tray as it stands now. */
async function startFilaments(target: RunTarget, filaments: unknown): Promise<RunFilament[]> {
  return Promise.all((filaments as Array<Pick<RunFilament, 'id' | 'material' | 'colour' | 'grams'> & { slot: string | null }>).map(async ({ slot, ...filament }) => {
    if (!slot) return { ...filament, feeder: null, position: null, itemId: null, itemName: null };
    const [feederId, tray] = slot.split(':').map(Number);
    const from = amsTray(feederId, tray);
    const item = await spoolIn(prisma, target, from.feeder, from.position);
    return { ...filament, ...from, itemId: item?.id ?? null, itemName: item?.name ?? null };
  }));
}

/**
 * The job this print belongs to: the one it was approved for, one a member just started, a planned one with the very
 * same name, or a new one. A job whose own approved print is still on its way is never given to another print.
 */
async function jobFor(target: RunTarget, name: string, now: Date, notes = '', approvedFor: string | null = null): Promise<string> {
  const { workspaceId, machineId } = target;
  if (approvedFor) {
    const job = await prisma.job.findFirst({ where: { id: approvedFor, workspaceId, runs: { none: {} } }, select: { status: true } });
    if (job?.status === 'in_progress') return approvedFor;
    try {
      if (job) return (await startJob(workspaceId, approvedFor, { at: now })).id;
    } catch (cause) {
      if (!(cause instanceof HttpError)) throw cause; // finished or cancelled since: carry on as for any print
    }
  }
  const starts = { none: waitingStart(now) };
  const recent = await prisma.job.findFirst({
    where: { workspaceId, machineId, status: 'in_progress', runs: { none: {} }, starts, startedAt: { gte: new Date(now.getTime() - 10 * 60_000) } },
    orderBy: { startedAt: 'desc' },
    select: { id: true },
  });
  if (recent) return recent.id;

  // A name match is only trusted for the workshop's own jobs: starting a job made from an outside request emails
  // the requester, which a coincidence of names must never do.
  const planned = await prisma.job.findMany({ where: { workspaceId, machineId, status: 'planned', request: null, starts }, orderBy: [{ priority: 'desc' }, { queuePosition: 'asc' }], select: { id: true, name: true } });
  const same = planned.find((job) => plain(job.name) === plain(name));
  if (same) {
    try {
      await startJob(workspaceId, same.id, { at: now });
      return same.id;
    } catch (cause) {
      if (!(cause instanceof HttpError)) throw cause;
      // Someone started or changed it in the same moment: fall through to a job of its own.
    }
  }
  const created = await prisma.job.create({
    data: { workspaceId, machineId, name: name.slice(0, 160), notes, status: 'in_progress', startedAt: now, source: 'printer', queuePosition: await endOfQueue(prisma, workspaceId, machineId) },
  });
  await prisma.machine.updateMany({ where: { id: machineId, status: 'ready' }, data: { status: 'in_use' } });
  return created.id;
}

async function closeRun(target: RunTarget, run: { id: string; jobId: string | null; startedAt: Date; progress: number }, outcome: 'completed' | 'failed' | 'cancelled' | 'unseen', reading: PrinterReading, now: Date): Promise<void> {
  // The stock is taken first and the record closed after it: if anything goes wrong in between, the next report
  // tries again, and finishing a job twice is refused.
  if (run.jobId) await endJob(target, { ...run, jobId: run.jobId }, outcome, reading, now);
  await prisma.printerRun.updateMany({ where: { id: run.id, endedAt: null }, data: { endedAt: now, outcome } });
}

async function endJob(target: RunTarget, run: { id: string; jobId: string; startedAt: Date; progress: number }, outcome: 'completed' | 'failed' | 'cancelled' | 'unseen', reading: PrinterReading, now: Date): Promise<void> {
  const job = await prisma.job.findUnique({ where: { id: run.jobId }, select: { status: true, name: true } });
  if (!job || !isOpen(job.status)) return; // a member already finished it

  if (outcome === 'unseen') {
    // It ended while nobody was listening: how it ended and how far it got are unknown, so nothing is deducted.
    await prisma.job.updateMany({ where: { id: run.jobId }, data: { failureReason: 'The print ended while the bridge was not connected. Check it and finish the job by hand.' } });
    return;
  }

  // For a stopped print, the furthest it was seen to get while printing. The report that says it stopped is no
  // use for this: by then the printer has reset its counters.
  const scale = outcome === 'completed' ? 1 : run.progress;
  let charged: RunFilament[] = [];
  const settle = async (tx: Db) => {
    const recorded = filamentsOf(await tx.printerRun.findUniqueOrThrow({ where: { id: run.id }, select: { filaments: true } }));
    // A tray with no spool linked at the start may have one by now.
    const filaments: RunFilament[] = [];
    for (const filament of recorded) {
      const late = !filament.itemId && filament.feeder && filament.position ? await spoolIn(tx, target, filament.feeder, filament.position) : null;
      filaments.push(late ? { ...filament, itemId: late.id, itemName: late.name } : filament);
    }
    await tx.printerRun.update({ where: { id: run.id }, data: { filaments: filaments as unknown as Json } });
    const own = await replaceRunLines(tx, run.jobId, await usageLines(tx, target.workspaceId, recorded, 1), await usageLines(tx, target.workspaceId, filaments, scale));
    charged = filaments.filter((f) => f.itemId && own.has(f.itemId));
  };

  const hours = round(Math.max(0, now.getTime() - run.startedAt.getTime()) / 3_600_000, 2);
  const reason = outcome === 'completed' ? undefined : outcome === 'cancelled' ? 'Cancelled at the printer' : (reading.errors.find((error) => error.severity !== 'info')?.message ?? 'The printer reported that the print failed');
  try {
    await finishJob(target.workspaceId, run.jobId, { outcome: outcome === 'completed' ? 'completed' : 'failed', userId: null, at: now, durationHours: hours, failureReason: reason, settle });
  } catch (cause) {
    if (cause instanceof HttpError && cause.status === 409) return; // finished by a member in the same moment: theirs stands
    throw cause;
  }
  const used = charged.length ? `, using ${charged.map((f) => `${round(f.grams * scale, 1)} g of ${f.itemName}`).join(' and ')}${scale < 1 ? ' (estimated from how far it got)' : ''}` : '';
  await logSystemActivity({
    workspaceId: target.workspaceId, actor: target.machineName, action: 'printer.job', entityType: 'job', entityId: run.jobId,
    summary: `${outcome === 'completed' ? 'Finished' : outcome === 'cancelled' ? 'Cancelled' : 'Failed'} ${job.name}${used}`,
  });
}

/**
 * Bring the record of this printer's prints in line with what it is doing now. Safe to call as often as reports
 * arrive; returns true when something the screens show changed.
 */
export async function reconcileRun(target: RunTarget, reading: PrinterReading, doc: Doc, read: JobFileReader, now = new Date()): Promise<boolean> {
  const name = reading.print?.name ?? null;
  const run = await prisma.printerRun.findFirst({ where: { printerLinkId: target.linkId, endedAt: null }, orderBy: { startedAt: 'desc' } });

  if (run) {
    const same = name !== null && plain(name) === plain(run.name);
    if (busy(reading) && same) {
      // Still going: remember how far it got, and pick up the file if it was not readable at the start.
      const progress = Math.max(run.progress, progressOf(reading));
      const needsFile = run.usageSource === '' && now.getTime() - run.startedAt.getTime() < 15 * 60_000;
      const file = needsFile && reading.print?.kind !== 'laser' ? await readJobFile(target, doc, run.name, read) : null;
      const usage = file?.usage ?? null;
      const thumbnail = file?.picture && !run.thumbnail ? await storeBytes(target.workspaceId, file.picture) : null;
      if (progress !== run.progress || usage || thumbnail) {
        await prisma.printerRun.update({
          where: { id: run.id },
          data: { progress, ...(usage ? { filaments: usage.filaments as unknown as Json, usageSource: 'file' } : {}), ...(thumbnail ? { thumbnail } : {}) },
        });
      }
      // Keep the job's run time in step with the printer's own estimate, so Jobs and the queue show the same
      // thing the machine page does: time gone so far plus what the printer says is left.
      const left = reading.print?.remainingMinutes;
      if (run.jobId && left !== null && left !== undefined && reading.phase !== 'preparing') {
        const hours = round((now.getTime() - run.startedAt.getTime()) / 3_600_000 + left / 60, 2);
        const moved = await prisma.job.updateMany({ where: { id: run.jobId, source: 'printer', status: 'in_progress', NOT: { durationHours: hours } }, data: { durationHours: hours } });
        if (moved.count) return true;
      }
      return Boolean(usage || thumbnail);
    }
    if (same && reading.phase === 'finished') await closeRun(target, run, 'completed', reading, now);
    else if (same && reading.phase === 'failed') await closeRun(target, run, reading.errors.some((error) => error.code === '0300_400C' || error.code === '0500_400E') ? 'cancelled' : 'failed', reading, now);
    else if (reading.phase === 'unknown') return false; // nothing to go on yet
    else await closeRun(target, run, 'unseen', reading, now);
    if (!busy(reading)) return true;
  }

  // Only a print that is actually under way opens a record: a finished one left on the screen never does.
  if (!busy(reading) || !name) return Boolean(run);
  // Laser and cutting work uses sheet, not filament: there is nothing in its file to charge, so it is not fetched.
  const laser = reading.print?.kind === 'laser';
  // Approved in Wrkbench: its job and spools are known, and the bridge need not read the file.
  const start = laser ? undefined : (await prisma.printStart.findMany({ where: { printerLinkId: target.linkId, ...waitingStart(now) }, orderBy: { createdAt: 'asc' } })).find(({ title }) => plain(title) === plain(name));
  const jobId = await jobFor(target, name, now, laser ? `Laser or cutting job${reading.tool ? `, ${reading.tool}` : ''}. Use Add material used to take the sheet it cut from stock.` : '', start?.jobId ?? null);
  const jobFile = laser || start ? null : await readJobFile(target, doc, name, read);
  const file = start ? { filaments: await startFilaments(target, start.filaments), seconds: null } : (jobFile?.usage ?? null);
  const thumbnail = jobFile?.picture ? await storeBytes(target.workspaceId, jobFile.picture) : '';
  // Together, so that a start is used by one print and no more.
  await prisma.$transaction(async (tx) => {
    const { id } = await tx.printerRun.create({ data: {
      workspaceId: target.workspaceId, printerLinkId: target.linkId, jobId, name: name.slice(0, 200), startedAt: now,
      filaments: (file?.filaments ?? []) as unknown as Json, usageSource: start ? 'approval' : file ? 'file' : '', progress: progressOf(reading),
      thumbnail,
    } });
    if (!start) return;
    const claimed = await tx.printStart.updateMany({ where: { id: start.id, runId: null }, data: { runId: id } });
    if (claimed.count !== 1) throw new Error('That start was removed in the same moment'); // the next report tries again
  });
  if (file) {
    // Show on the job what it is expected to use and how long it should take, while it runs; the same lines are
    // charged when it ends, and the time is replaced by the real one.
    const lines = await usageLines(prisma, target.workspaceId, file.filaments, 1);
    const existing = await prisma.jobUsage.count({ where: { jobId } });
    if (lines.length && existing === 0) await prisma.job.update({ where: { id: jobId }, data: { usages: { create: lines } } });
    if (file.seconds) await prisma.job.updateMany({ where: { id: jobId, durationHours: 0 }, data: { durationHours: round(file.seconds / 3600, 2) } });
  }
  return true;
}

/**
 * The print whose picture belongs beside what the printer is showing: its latest one, as long as that is still
 * the print on its screen (running, or finished and not yet cleared). Null when there is no picture to show.
 */
export async function thumbnailRunFor(linkId: string, printName: string | null): Promise<string | null> {
  if (!printName) return null;
  const run = await prisma.printerRun.findFirst({ where: { printerLinkId: linkId }, orderBy: { startedAt: 'desc' }, select: { id: true, name: true, thumbnail: true } });
  return run && run.thumbnail && plain(run.name) === plain(printName) ? run.id : null;
}
