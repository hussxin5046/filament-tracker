import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { Plate, PlateDetails, SlicedFile } from './files';
import { UNITS_PER_MM } from './gcode';
import { previewPage, type PreviewData } from './page';
import { duration, type PlannedPrint } from './plan';

/**
 * The page a person looks at before saying yes: one file on this computer, with everything inside it. It loads
 * nothing from the internet and has no way to start the print; that stays with the form in the app.
 */

const KEEP_DAYS = 7;
const OURS = /^preview-[0-9a-f]{16}\.html$/;

/** The same print always gets the same page, so the question can name it before and after it is answered. */
export function previewPath(folder: string, printer: string, file: SlicedFile, plan: PlannedPrint): string {
  const id = createHash('sha256').update(JSON.stringify([printer, file.sha256, plan.start.plate, plan.filaments.map(({ id: number, slot }) => [number, slot])])).digest('hex');
  return path.join(folder, `preview-${id.slice(0, 16)}.html`);
}

type Looked = Pick<PlannedPrint, 'problems' | 'warnings' | 'filaments'> & { start: { plate: number } };

/** The same page for a file on its own, before anyone has chosen a printer or spools for it. */
export function withoutPrinter(plate: Plate): Looked {
  return {
    start: { plate: plate.index },
    problems: [],
    warnings: ['This is the file on its own. Nothing has been checked against a printer or its spools yet.'],
    filaments: plate.filaments.map((filament) => ({ ...filament, nozzle: plate.nozzleOf[filament.id - 1] ?? null, slot: null, tray: null, problem: null, warnings: [] })),
  };
}

export function previewData(printer: string, file: SlicedFile, plan: Looked, details: PlateDetails): PreviewData {
  const plate = file.plates.find((candidate) => candidate.index === plan.start.plate);
  const { layers } = details;
  return {
    title: file.title,
    printer,
    plate: plan.start.plate,
    time: plate?.seconds ? duration(plate.seconds) : null,
    grams: Math.round((plate?.filaments ?? []).reduce((sum, filament) => sum + filament.grams, 0) * 10) / 10,
    problems: plan.problems,
    warnings: plan.warnings,
    filaments: plan.filaments.map(({ id, material, colour, grams, nozzle, slot, tray, problem, warnings }) => ({
      id, material, colour, grams, nozzle, problem, warnings,
      slot: tray?.label ?? slot, loaded: tray ? { material: tray.material, colour: tray.colour, grams: tray.gramsLeft, percent: tray.remainingPercent, nozzle: tray.nozzle } : null,
    })),
    settings: details.settings,
    partInfills: details.partInfills.here,
    picture: details.picture?.toString('base64') ?? null,
    layersMissing: details.layersMissing,
    layers: layers && {
      z: layers.z, runsInLayer: layers.runsInLayer, features: layers.features, bounds: layers.bounds, toleranceMm: layers.toleranceMm, unitsPerMm: UNITS_PER_MM,
      runs: layers.runs.toString('base64'), points: layers.points.toString('base64'),
    },
  };
}

export function writePreview(target: string, data: PreviewData): void {
  const folder = path.dirname(target);
  mkdirSync(folder, { recursive: true });
  for (const name of readdirSync(folder)) {
    const old = path.join(folder, name);
    if (OURS.test(name) && Date.now() - statSync(old).mtimeMs > KEEP_DAYS * 86_400_000) rmSync(old, { force: true });
  }
  writeFileSync(target, previewPage(data), { mode: 0o600 });
}

/** Show the page in the person's browser. If that fails they still have its path. */
export function openInBrowser(file: string): void {
  const [program, args] = process.platform === 'darwin' ? ['open', [file]] : process.platform === 'win32' ? ['explorer.exe', [file]] : ['xdg-open', [file]];
  const child = spawn(program, args, { detached: true, stdio: 'ignore' });
  child.on('error', () => undefined);
  child.unref();
}
