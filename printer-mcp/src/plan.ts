import { bambuModelName } from '../../server/src/integrations/bambu/models';
import { cannotStart, type PrintStart, type TraySlot } from './commands';
import type { PlateDetails, SlicedFile } from './files';
import { errorWarning, type LoadedTray, type Status } from './status';
import { knownBedType, knownInfill, percentage } from './text';

/** Checking a print against the printer before anyone is asked to approve it. */

export interface PlannedFilament {
  id: number;
  material: string | null;
  colour: string | null;
  grams: number;
  /** The nozzle it was sliced for, on a two-nozzle printer. */
  nozzle: 'left' | 'right' | null;
  /** What was asked for, whether or not it exists. */
  slot: string | null;
  tray: LoadedTray | null;
  /** What is wrong with this choice; `problem` stops the print. */
  problem: string | null;
  warnings: string[];
}

export interface PlannedPrint {
  /** Reasons it cannot start. */
  problems: string[];
  /** Things the person approving should know. */
  warnings: string[];
  /** What will happen, one line each. */
  summary: string[];
  filaments: PlannedFilament[];
  start: PrintStart;
}

const same = (a: string, b: string) => a.trim().toUpperCase() === b.trim().toUpperCase();
const infillName = (value: string) => value.trim().toLowerCase();

export function parseSlot(slot: string): TraySlot {
  const [feeder, tray] = slot.split(':').map(Number);
  return { feeder, tray };
}

export const duration = (seconds: number) => {
  const minutes = Math.round(seconds / 60);
  return `${Math.floor(minutes / 60)} h ${minutes % 60} min`;
};

function colourDistance(a: string, b: string): number {
  const part = (colour: string, at: number) => Number.parseInt(colour.slice(at, at + 2), 16);
  return Math.hypot(...[1, 3, 5].map((at) => part(a, at) - part(b, at)));
}

/** Far enough apart that a person would call them different colours. Slicers and spools rarely agree exactly. */
export const coloursDiffer = (a: string, b: string): boolean => colourDistance(a, b) > 90;

interface Match {
  tray: LoadedTray | null;
  /** The best match but for feeding the other nozzle, when there is no usable one. */
  otherSide: LoadedTray | null;
}

/**
 * The loaded spool a filament is most likely meant to come from. A filament's number in the file is only its place in
 * the slicer's list, not an AMS slot, so it is matched by material and colour. Nothing is offered on material alone.
 */
function findMatch({ material, colour, grams }: { material: string | null; colour: string | null; grams: number }, side: 'left' | 'right' | null, trays: LoadedTray[]): Match {
  const short = (tray: LoadedTray) => Number(tray.gramsLeft !== null && tray.gramsLeft < grams);
  const matches = trays
    .flatMap((tray) => (material && colour && tray.material && tray.colour && same(material, tray.material) && !coloursDiffer(colour, tray.colour) ? [{ tray, distance: colourDistance(colour, tray.colour) }] : []))
    .sort((a, b) => short(a.tray) - short(b.tray) || a.distance - b.distance)
    .map(({ tray }) => tray);
  const wrongSide = (tray: LoadedTray) => side !== null && tray.nozzle !== null && tray.nozzle !== side;
  const tray = matches.find((candidate) => !wrongSide(candidate)) ?? null;
  return { tray, otherSide: tray ? null : (matches[0] ?? null) };
}

/** Whether the nozzle a filament was sliced for is the size fitted in that place. Never silent when it cannot tell. */
function checkNozzle(sizes: Array<number | null>, side: 'left' | 'right' | null, nozzles: Status['nozzles']): { problem?: string; warning?: string } {
  const unreported = (which: string) => ({ warning: `The printer does not report its ${which}nozzle size, so it could not be checked` });
  if (nozzles.length < 2) {
    const [need, fitted] = [sizes[0] ?? null, nozzles[0]?.diameter ?? null];
    if (need === null) return { warning: 'The file does not say which nozzle size it was sliced for, so it could not be checked' };
    if (fitted === null) return unreported('');
    return need === fitted ? {} : { problem: `was sliced for a ${need} mm nozzle, and the printer reports ${fitted} mm` };
  }
  if (side === null) {
    const [wanted, fitted] = [sizes, nozzles.map((nozzle) => nozzle.diameter)].map((list) => list.filter((size) => size !== null));
    if (wanted.length && fitted.length === nozzles.length && !wanted.some((size) => fitted.includes(size))) return { problem: `was sliced for a ${wanted[0]} mm nozzle, and the printer reports ${fitted.join(' and ')} mm` };
    return { warning: 'The file does not say which nozzle it was sliced for, so the size could not be checked' };
  }
  // A file that lists one size was sliced with the same one everywhere.
  const need = (sizes.length === 1 ? sizes[0] : sizes[side === 'left' ? 0 : 1]) ?? null;
  const fitted = nozzles.find((nozzle) => nozzle.name === side)?.diameter ?? null;
  if (need === null) return { warning: 'The file does not say which nozzle size it was sliced for, so it could not be checked' };
  if (fitted === null) return unreported(`${side} `);
  return need === fitted ? {} : { problem: `was sliced for a ${need} mm ${side} nozzle, and the printer reports ${fitted} mm there` };
}

/** @param slots which tray feeds each filament number, e.g. { "1": "0:2" }. Those left out are matched to what is loaded. */
export function planPrint(file: SlicedFile, plateNumber: number, slots: Record<string, string>, status: Status, details: PlateDetails, neverInfill: string[] = []): PlannedPrint {
  const problems: string[] = [];
  const warnings: string[] = [];
  const summary: string[] = [];
  const filaments: PlannedFilament[] = [];
  const mapping: Array<TraySlot | null> = [];

  const refusal = cannotStart(status.model);
  if (refusal) problems.push(refusal);
  if (!status.free) problems.push(`The printer is busy (it says ${status.state})`);
  if (status.toolFitted) problems.push('A laser or cutting tool is fitted. This only starts 3D prints');
  const showing = errorWarning(status);
  if (showing) warnings.push(showing[0].toUpperCase() + showing.slice(1));

  const plate = file.plates.find((candidate) => candidate.index === plateNumber);
  if (!plate) {
    problems.push(`Plate ${plateNumber} is not in the file, or was not sliced. It has: ${file.plates.map((candidate) => candidate.index).join(', ')}`);
  } else {
    const slicedFor = plate.printerCode ? bambuModelName(plate.printerCode) : null;
    // An unknown code comes back as it was, so only a name we know can prove a mismatch.
    const known = slicedFor !== null && slicedFor !== plate.printerCode;
    if (known && status.model && !same(slicedFor, status.model)) problems.push(`The file was sliced for a ${slicedFor}, and this printer is a ${status.model}`);
    else if (!known || !status.model) warnings.push(`Could not check which printer the file was sliced for${slicedFor ? ` (it says ${slicedFor})` : ''}`);

    if (plate.filaments.length === 0) problems.push('The file does not say which filaments it uses');
    /** Grams wanted from each slot, since two filaments may share one. */
    const wanted = new Map<string, number>();
    for (const { id, material, colour, grams } of plate.filaments) {
      if (id > 64) {
        problems.push(`Filament number ${id} is out of range`);
        continue;
      }
      while (mapping.length < id) mapping.push(null);
      const need = `Filament ${id} (${material ?? 'unknown material'}${colour ? ` ${colour}` : ''}, ${grams} g)`;
      const side = plate.nozzleOf[id - 1] ?? null;
      const asked = slots[String(id)] ?? null;
      const match = findMatch({ material, colour, grams }, side, status.trays);
      const slot = asked ?? match.tray?.slot ?? null;
      const tray = status.trays.find((candidate) => candidate.slot === slot) ?? null;
      const entry: PlannedFilament = { id, material, colour, grams, nozzle: side, slot, tray, problem: null, warnings: [] };
      filaments.push(entry);

      const nozzle = checkNozzle(plate.nozzleDiameters, entry.nozzle, status.nozzles);
      if (nozzle.problem) {
        entry.problem = nozzle.problem;
        problems.push(`${need} ${nozzle.problem}`);
        continue;
      }
      if (nozzle.warning) entry.warnings.push(nozzle.warning);

      if (!slot && match.otherSide) entry.problem = `has no slot: ${match.otherSide.label} matches, but it looks connected to the ${match.otherSide.nozzle} nozzle and the file is sliced for the ${side} one. Move the spool, or slice it for the other nozzle`;
      else if (!slot) entry.problem = 'has no slot: no loaded spool matches it. Choose a slot, or load one';
      else if (!tray) entry.problem = `the printer has no AMS slot "${slot}"`;
      else if (!tray.material) entry.problem = `${tray.label} is empty`;
      else if (material && !same(material, tray.material)) entry.problem = `${tray.label} holds ${tray.material}`;
      const better = match.tray && match.tray.slot !== slot ? `${match.tray.label} ("${match.tray.slot}")` : null;
      if (entry.problem && slot && better) entry.problem += `. ${better} holds a match: use that. There is no need to slice again`;
      if (entry.problem || !slot || !tray) {
        problems.push(`${need}${slot ? ':' : ''} ${entry.problem}`);
        continue;
      }

      mapping[id - 1] = parseSlot(slot);
      wanted.set(slot, (wanted.get(slot) ?? 0) + grams);
      summary.push(`Filament ${id}: the file asks for ${material ?? 'an unnamed material'}${colour ? ` ${colour}` : ''}, ${grams} g. ${tray.label} holds ${tray.material}${tray.colour ? ` ${tray.colour}` : ''}${tray.remainingPercent === null ? '' : `, ${tray.remainingPercent}% left`}${asked ? '' : ' (matched for you)'}`);
      if (!material) entry.warnings.push('The file does not name the material');
      if (colour && tray.colour && coloursDiffer(colour, tray.colour)) entry.warnings.push(`The file shows ${colour}, but ${tray.label} holds ${tray.colour}${better ? `. ${better} is a closer match` : ''}`);
      if (tray.gramsLeft !== null && tray.gramsLeft < wanted.get(slot)!) entry.warnings.push(`${tray.label} has about ${tray.gramsLeft} g left, and the print needs about ${Math.round(wanted.get(slot)! * 10) / 10} g from it`);
      if (entry.nozzle && tray.nozzle && entry.nozzle !== tray.nozzle) entry.warnings.push(`Looks sliced for the ${entry.nozzle} nozzle, but ${tray.label} looks connected to the ${tray.nozzle} one`);
      warnings.push(...entry.warnings.map((warning) => `Filament ${id}: ${warning}`));
    }
    const used = new Set(plate.filaments.map((filament) => String(filament.id)));
    const extra = Object.keys(slots).filter((id) => !used.has(id));
    if (extra.length) problems.push(`Plate ${plate.index} does not use filament ${extra.join(', ')}`);
    if (plate.seconds) summary.push(`The file's time estimate: ${duration(plate.seconds)}`);

    const { layers, settings, partInfills } = details;
    const { sparse_infill_pattern: infill, sparse_infill_density: density, curr_bed_type: bed } = settings;
    if (!layers) warnings.push(`The layers could not be drawn (${details.layersMissing}). Check them in Bambu Studio`);
    else {
      summary.push(`Read from the layers: ${layers.z.length} layers, ${layers.z[layers.z.length - 1]} mm tall`);
      const strangers = layers.filaments.filter((id) => !used.has(String(id)));
      if (strangers.length) warnings.push(`The G-code also prints with filament ${strangers.join(', ')}, which the file's own summary leaves out`);
    }

    // Only names the slicers really have are repeated: these lines are read by the person approving.
    if (infill && knownInfill(infill)) summary.push(`The file says: ${knownInfill(infill)} infill${density && percentage(density) ? `, ${percentage(density)}` : ''}`);
    if (bed && knownBedType(bed)) summary.push(`The file says: sliced for the ${knownBedType(bed)}`);
    else if (bed) warnings.push('The file names a build plate this program does not know. Check it in the slicer');

    const ruledOut = (names: string[]) => [...new Set(names.map(infillName))].filter((name) => neverInfill.includes(name));
    const forbidden = ruledOut([infill ?? '', ...partInfills.here]);
    const perhaps = ruledOut(partInfills.unplaced).filter((name) => !forbidden.includes(name));
    if (forbidden.length) problems.push(`The file uses ${forbidden.join(' and ')} infill, which the settings say never to use. Slice it again with another pattern`);
    if (perhaps.length) warnings.push(`Something in the project uses ${perhaps.join(' and ')} infill, and the file does not show clearly whether it is on this plate. Look at the layers`);
    if ([infill, ...partInfills.here, ...partInfills.unplaced].some((name) => name && !knownInfill(name))) warnings.push('The file names an infill pattern this program does not know. Look at the layers');
    if (neverInfill.length) {
      if (!infill) warnings.push('Could not tell which infill the plate uses. Look at the layers');
      if (partInfills.unchecked.length) warnings.push(`Infill could not be fully checked: ${partInfills.unchecked.join(', and ')}. Look at the layers`);
    }
  }
  return { problems, warnings, summary, filaments, start: { model: status.model, remoteName: file.remoteName, title: file.title, plate: plateNumber, slots: mapping } };
}
