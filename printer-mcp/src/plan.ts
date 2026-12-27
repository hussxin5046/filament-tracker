import { bambuModelName } from '../../server/src/integrations/bambu/models';
import type { PrintStart, TraySlot } from './commands';
import type { SlicedFile } from './files';
import type { Status } from './status';

/** Checking a print against the printer before anyone is asked to approve it. */

export interface PlannedPrint {
  /** Reasons it cannot start. */
  problems: string[];
  /** Things the person approving should know. */
  warnings: string[];
  /** What will happen, one line each. */
  summary: string[];
  start: PrintStart;
}

const same = (a: string, b: string) => a.trim().toUpperCase() === b.trim().toUpperCase();

export function parseSlot(slot: string): TraySlot {
  const [feeder, tray] = slot.split(':').map(Number);
  return { feeder, tray };
}

const duration = (seconds: number) => `${Math.floor(seconds / 3600)} h ${Math.round((seconds % 3600) / 60)} min`;

/** @param slots which tray feeds each filament number, e.g. { "1": "0:2" } */
export function planPrint(file: SlicedFile, plateNumber: number, slots: Record<string, string>, status: Status): PlannedPrint {
  const problems: string[] = [];
  const warnings: string[] = [];
  const summary: string[] = [];
  const mapping: Array<TraySlot | null> = [];

  if (!status.free) problems.push(`The printer is busy (it says ${status.state})`);
  if (status.toolFitted) problems.push('A laser or cutting tool is fitted. This only starts 3D prints');
  if (status.hasError) warnings.push('The printer is showing an error. Look at its screen first');

  const plate = file.plates.find((candidate) => candidate.index === plateNumber);
  if (!plate) {
    problems.push(`Plate ${plateNumber} is not in the file, or was not sliced. It has: ${file.plates.map((candidate) => candidate.index).join(', ')}`);
  } else {
    const slicedFor = plate.printerCode ? bambuModelName(plate.printerCode) : null;
    // An unknown code comes back as it was, so only a name we know can prove a mismatch.
    const known = slicedFor !== null && slicedFor !== plate.printerCode;
    if (known && status.model && !same(slicedFor, status.model)) problems.push(`The file was sliced for a ${slicedFor}, and this printer is a ${status.model}`);
    else if (!known || !status.model) warnings.push(`Could not check which printer the file was sliced for${slicedFor ? ` (it says ${slicedFor})` : ''}`);

    const fitted = status.nozzles.map((nozzle) => nozzle.diameter).filter((size): size is number => size !== null);
    const missing = plate.nozzleDiameters.filter((size) => !fitted.includes(size));
    if (fitted.length && missing.length) problems.push(`The file needs a ${missing[0]} mm nozzle, and the printer reports ${fitted.join(' and ')} mm`);

    if (plate.filaments.length === 0) problems.push('The file does not say which filaments it uses');
    for (const filament of plate.filaments) {
      if (filament.id > 64) {
        problems.push(`Filament number ${filament.id} is out of range`);
        continue;
      }
      while (mapping.length < filament.id) mapping.push(null);
      const need = `Filament ${filament.id} (${filament.material ?? 'unknown material'}${filament.colour ? ` ${filament.colour}` : ''}, ${filament.grams} g)`;
      const slot = slots[String(filament.id)];
      const tray = status.trays.find((candidate) => candidate.slot === slot);
      if (!slot) problems.push(`${need} has no AMS slot chosen`);
      else if (!tray) problems.push(`${need}: the printer has no AMS slot "${slot}"`);
      else if (!tray.material) problems.push(`${need}: ${tray.label} is empty`);
      else if (filament.material && !same(filament.material, tray.material)) problems.push(`${need}: ${tray.label} holds ${tray.material}`);
      else {
        mapping[filament.id - 1] = parseSlot(slot);
        summary.push(`${need} from ${tray.label}: ${tray.material}${tray.colour ? ` ${tray.colour}` : ''}${tray.remainingPercent === null ? '' : `, ${tray.remainingPercent}% left`}`);
        if (!filament.material) warnings.push(`The file does not name the material of filament ${filament.id}`);
        const side = plate.nozzleOf[filament.id - 1];
        if (side && tray.nozzle && side !== tray.nozzle) warnings.push(`Filament ${filament.id} looks sliced for the ${side} nozzle, but ${tray.label} looks connected to the ${tray.nozzle} one`);
      }
    }
    const used = new Set(plate.filaments.map((filament) => String(filament.id)));
    const extra = Object.keys(slots).filter((id) => !used.has(id));
    if (extra.length) problems.push(`Plate ${plate.index} does not use filament ${extra.join(', ')}`);
    if (plate.seconds) summary.push(`Slicer's estimate: ${duration(plate.seconds)}`);
  }
  return { problems, warnings, summary, start: { remoteName: file.remoteName, title: file.title, plate: plateNumber, slots: mapping } };
}
