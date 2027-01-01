import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import path from 'node:path';
import { strFromU8, unzipSync } from 'fflate';
import { FILE_MAX_BYTES, isPng } from '@filament-tracker/protocol';
import { pickEntries } from '../../bridge/src/jobFile';
import { SLICE_INFO, readSliceInfo, type SlicedPlate } from '../../server/src/integrations/threemf';
import { readLayers, readSettings, type LayerPreview } from './gcode';
import { findPartInfills, type PartInfills } from './infill';
import { materialName, oneLine } from './text';

/** Sliced files on this computer: only from the folders in the settings, and only once they have been sliced. */

export const MAX_BYTES = FILE_MAX_BYTES;
const EXTENSION = /\.3mf$/i;

export interface Plate extends SlicedPlate {
  /** The printer the plate was sliced for, as the slicer's code ("O1D"). */
  printerCode: string | null;
  /** One per nozzle, left first on a two-nozzle printer; null where the file leaves it out. */
  nozzleDiameters: Array<number | null>;
  /** For each filament number from 1, the nozzle it was sliced for on a two-nozzle printer. */
  nozzleOf: Array<'left' | 'right' | null>;
}

export interface SlicedFile {
  path: string;
  title: string;
  bytes: Buffer;
  sha256: string;
  /** The name it gets on the printer. It includes part of the file's hash, so a different file never replaces another. */
  remoteName: string;
  plates: Plate[];
}

const inside = (file: string, folder: string) => {
  const relative = path.relative(folder, file);
  return relative !== '' && !relative.startsWith('..') && !path.isAbsolute(relative);
};

/** The real path of a file, if it is a .3mf inside an allowed folder. Links are followed first, so one cannot point out. */
export function allowedFile(requested: string, folders: string[]): string {
  const refused = new Error('That file is not a .3mf in one of the print folders in the settings');
  if (!EXTENSION.test(requested)) throw refused;
  for (const folder of folders) {
    try {
      const root = realpathSync(folder);
      const file = realpathSync(path.resolve(root, requested));
      if (inside(file, root) && EXTENSION.test(file) && statSync(file).isFile()) return file;
    } catch {
      /* not there: try the next folder */
    }
  }
  throw refused;
}

/** The name a file is kept under, made safe for any computer's disk. Null when it will not do. */
export function keptName(given: string): string | null {
  const name = oneLine(given, 120).replace(/[\\/:*?<>|]/g, '_');
  return /^[^.].*\.3mf$/i.test(name) && Buffer.byteLength(name) <= 200 ? name : null;
}
export const NAME_REFUSED = 'Only .3mf files can be added, with a name of up to 120 characters.';

export function listFiles(folders: string[]): Array<{ path: string; modified: string; megabytes: number; bytes: number }> {
  return folders
    .flatMap((folder) => {
      try {
        return readdirSync(folder, { withFileTypes: true }).filter((entry) => entry.isFile() && EXTENSION.test(entry.name)).map((entry) => path.join(folder, entry.name));
      } catch {
        return [];
      }
    })
    .flatMap((file) => {
      try {
        return [{ file, info: statSync(file) }];
      } catch {
        return []; // deleted or renamed since the folder was read
      }
    })
    .sort((a, b) => b.info.mtimeMs - a.info.mtimeMs)
    .slice(0, 50)
    .map(({ file, info }) => ({ path: file, modified: info.mtime.toISOString(), megabytes: Math.round(info.size / 1e4) / 100, bytes: info.size }));
}

/** Details the server's reader has no use for, from the same <plate>: which printer and nozzles it was sliced for. */
function plateExtras(xml: string): Array<Pick<Plate, 'printerCode' | 'nozzleDiameters' | 'nozzleOf'>> {
  return xml.split('<plate>').slice(1).map((body) => {
    const meta = (key: string) => new RegExp(`key="${key}" value="([^"]{0,200})"`).exec(body)?.[1] ?? '';
    const numbers = (value: string) => value.split(/[\s,;]+/).filter(Boolean).map(Number);
    return {
      printerCode: /^[A-Za-z0-9-]{1,12}$/.exec(meta('printer_model_id'))?.[0] ?? null,
      nozzleDiameters: numbers(meta('nozzle_diameters')).map((n) => (n > 0 ? n : null)),
      // The place of each filament's nozzle in the list above, from 1: 1 left, 2 right. This is how Bambu Studio's source
      // writes it (bbs_3mf.cpp); not yet confirmed on a file of our own.
      nozzleOf: numbers(meta('filament_maps')).map((n) => (n === 1 ? 'left' : n === 2 ? 'right' : null)),
    };
  });
}

export function readSlicedFile(file: string): SlicedFile {
  if (statSync(file).size > MAX_BYTES) throw new Error('That file is too big to send');
  const bytes = readFileSync(file);
  let read;
  try {
    read = pickEntries(bytes, [SLICE_INFO]);
  } catch {
    throw new Error('That file could not be opened as a .3mf');
  }
  const xml = read.entries[SLICE_INFO] ?? '';
  const names = new Set(read.listing.map((entry) => entry.name));
  const extras = plateExtras(xml);
  const plates = readSliceInfo(xml)
    .map((plate, index) => ({ ...plate, ...extras[index], filaments: plate.filaments.map((filament) => ({ ...filament, material: materialName(filament.material) })) }))
    .filter((plate) => names.has(`Metadata/plate_${plate.index}.gcode`));
  if (plates.length === 0) throw new Error('That file has not been sliced. In Bambu Studio, slice it and use "Export plate sliced file"');
  const title = oneLine(path.basename(file).replace(/(\.gcode)?\.3mf$/i, ''), 60) || 'print';
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  const safe = title.normalize('NFKD').replace(/[^A-Za-z0-9._-]+/g, '_').replace(/^[._]+/, '').slice(0, 60) || 'print';
  return { path: file, title, bytes, sha256, remoteName: `${safe}-${sha256.slice(0, 8)}.gcode.3mf`, plates };
}

const MAX_GCODE = 450 * 1024 * 1024;
const MAX_PICTURE = 3 * 1024 * 1024;
const MAX_SETTINGS = 64 * 1024 * 1024;
const PARTS = 'Metadata/model_settings.config';
const RANGES = 'Metadata/layer_config_ranges.xml';

/** What there is to look at on one plate, beyond the slicer's summary. */
export interface PlateDetails {
  /** Null when the G-code could not be read; `layersMissing` says why. */
  layers: LayerPreview | null;
  layersMissing: string | null;
  /** The slicer's own picture of the plate, a PNG. */
  picture: Buffer | null;
  /** What the plate was sliced with, by the slicer's names. Read even when the layers cannot be drawn. */
  settings: Record<string, string>;
  /** Infill patterns set on single parts or height ranges. */
  partInfills: PartInfills;
}

let lastDetails: { key: string; details: PlateDetails } | null = null;

/** Reads the G-code itself, which takes seconds on a big plate, so the last answer is kept. */
export function readPlateDetails(file: SlicedFile, plate: number): PlateDetails {
  const key = `${file.sha256}:${plate}`;
  if (lastDetails?.key === key) return lastDetails.details;
  const limits: Record<string, number> = { [`Metadata/plate_${plate}.gcode`]: MAX_GCODE, [`Metadata/plate_${plate}.png`]: MAX_PICTURE, [PARTS]: MAX_SETTINGS, [RANGES]: MAX_SETTINGS };
  const tooBig = new Set<string>();
  const found = unzipSync(file.bytes, {
    filter: (entry) => {
      if (!(entry.name in limits)) return false;
      if (entry.originalSize <= limits[entry.name]) return true;
      tooBig.add(entry.name);
      return false;
    },
  });
  const [gcode, png] = Object.keys(limits).map((name) => found[name]);
  const words = (name: string) => (found[name] ? strFromU8(found[name]) : tooBig.has(name) ? null : undefined);
  let layers: LayerPreview | null = null;
  let layersMissing: string | null = null;
  if (!gcode) layersMissing = 'the plate is too big to draw';
  else {
    try {
      layers = readLayers(gcode);
    } catch (cause) {
      layersMissing = (cause as Error).message;
    }
  }
  const settings = layers?.settings ?? (gcode ? readSettings(gcode) : {});
  const details = { layers, layersMissing, picture: png && isPng(png) ? Buffer.from(png) : null, settings, partInfills: findPartInfills(words(PARTS), words(RANGES), plate) };
  lastDetails = { key, details };
  return details;
}
