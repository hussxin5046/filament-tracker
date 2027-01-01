import type { Doc } from '@filament-tracker/protocol';
import { readAdjust, type Adjust } from '../../server/src/integrations/bambu/adjust';
import { readDryer, type Dryer } from '../../server/src/integrations/bambu/drying';
import { bambuModelName } from '../../server/src/integrations/bambu/models';
import { oneLine } from './text';

/**
 * The parts of a printer's status that decide whether a command is safe to send. The full reading, for showing on
 * screen, is the server's (server/src/integrations/bambu/normalize.ts); this one only has to be cautious:
 * anything it does not recognise counts as "busy".
 */

export interface LoadedTray {
  /** What a print's filaments are matched to: "1:0" is feeder 1, first tray. */
  slot: string;
  label: string;
  material: string | null;
  colour: string | null;
  remainingPercent: number | null;
  /** Worked out from the percentage and the spool's size, for spools with a tag. */
  gramsLeft: number | null;
  /** Which nozzle this feeder supplies on a two-nozzle printer, when the printer says. */
  nozzle: 'left' | 'right' | null;
  /** The middle of the range its maker gives for the nozzle; null when the printer does not say. */
  nozzleHeat: number | null;
}

export interface Status {
  model: string | null;
  state: string;
  /** Idle, or done with the last print. */
  free: boolean;
  printing: boolean;
  paused: boolean;
  job: { name: string; percent: number | null; layer: number | null; layers: number | null; minutesLeft: number | null } | null;
  /** A laser or cutting tool is fitted, so a 3D print must not be started. */
  toolFitted: boolean;
  /** A null temperature or target is one the printer did not report, which is not the same as off. */
  bed: { now: number; target: number | null } | null;
  /** Every nozzle the printer has, also ones it reports nothing about. `id` is its own number for it. */
  nozzles: Array<{ id: number; name: string; now: number | null; target: number | null; diameter: number | null }>;
  trays: LoadedTray[];
  /** Each AMS that can dry its filament. */
  dryers: Array<Dryer & { unit: number; label: string; materials: string[]; minutesLeft: number }>;
  /** The trays whose filament is in a nozzle now. */
  loaded: string[];
  /** A unit that sends any slot to either nozzle is fitted between the AMSs and the printer. */
  trackSwitch: boolean;
  /** It is loading or unloading filament. */
  changing: boolean;
  adjust: Adjust;
  /** Which requests this printer takes as messages of their own, by Bambu Studio's reading of its flags. */
  structured: { fan: boolean; home: boolean; move: boolean; bed: boolean };
  /** The codes of the errors the printer is showing, written as on its screen. Information-only notices are left out. */
  errors: string[];
}

const obj = (value: unknown): Doc => (typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Doc) : {});
const list = (value: unknown): Doc[] => (Array.isArray(value) ? value.map(obj) : []);
/** Job names and materials are typed by people, so they are made safe to show as soon as they are read. */
const text = (value: unknown): string | null => (typeof value === 'string' ? oneLine(value, 80) || null : null);
const num = (value: unknown): number | null => {
  const parsed = typeof value === 'number' ? value : typeof value === 'string' && value.trim() ? Number.parseFloat(value) : NaN;
  return Number.isFinite(parsed) ? parsed : null;
};

/** As Bambu Studio works it out. Nothing for a tray whose range is not filled in. */
function heatOf(tray: Doc): number | null {
  const [low, high] = [num(tray.nozzle_temp_min) ?? 0, num(tray.nozzle_temp_max) ?? 0];
  return low > 0 && high >= low ? Math.trunc((low + high) / 2) : null;
}

/** Newer printers say it for each nozzle, older ones once for the only one. 254 and 255 are the outside spool and nothing. */
function readLoaded(print: Doc): { loaded: string[]; changing: boolean } {
  const ams = obj(print.ams);
  const extruder = obj(obj(print.device).extruder);
  const changingFilament = (((num(print.ams_status) ?? 0) >> 8) & 0xff) === 1;
  const known = (feeder: number) => feeder < 16 || (feeder >= 128 && feeder < 136);
  if (Array.isArray(extruder.info)) {
    const loaded = list(extruder.info).flatMap((entry) => {
      const now = num(entry.snow) ?? 0xffff;
      const [feeder, tray] = [(now >> 8) & 0xff, now & 0xff];
      return ((num(entry.info) ?? 0) & 2) !== 0 && known(feeder) && tray < 4 ? [`${feeder}:${tray}`] : [];
    });
    return { loaded, changing: changingFilament || (((num(extruder.state) ?? 0) >> 19) & 1) === 1 };
  }
  const now = num(ams.tray_now) ?? 255;
  const loaded = now >= 128 && now < 136 ? [`${now}:0`] : now < 64 ? [`${now >> 2}:${now & 3}`] : [];
  const wanted = num(ams.tray_tar) ?? 255;
  return { loaded, changing: changingFilament || (wanted !== 255 && wanted !== now) };
}

const unitName = (id: number) => (id >= 128 ? `AMS HT ${id - 127}` : `AMS ${id + 1}`);

function readDryers(print: Doc): Status['dryers'] {
  return list(obj(print.ams).ams).flatMap((unit) => {
    const id = num(unit.id);
    const dryer = id === null ? null : readDryer(print, unit);
    if (id === null || !dryer) return [];
    return [{ ...dryer, unit: id, label: unitName(id), materials: list(unit.tray).flatMap((tray) => text(tray.tray_type) ?? []), minutesLeft: num(unit.dry_time) ?? 0 }];
  });
}

function readTrays(print: Doc, dual: boolean): LoadedTray[] {
  return list(obj(print.ams).ams).flatMap((unit) => {
    const id = num(unit.id);
    if (id === null) return [];
    // Bits 8-11 of the unit's info say which nozzle it feeds: 0 right, 1 left. Agrees with our H2D and X2D
    // recordings as far as they go, but is not confirmed, so it only ever warns.
    const info = Number.parseInt(String(unit.info ?? ''), 16);
    const side = Number.isFinite(info) ? (info >> 8) & 0xf : null;
    const nozzle = !dual || side === null ? null : side === 0 ? 'right' : side === 1 ? 'left' : null;
    const name = unitName(id);
    return list(unit.tray).map((tray, index): LoadedTray => {
      const position = num(tray.id) ?? index;
      const colour = /^[0-9a-f]{6}/i.exec(String(tray.tray_color ?? ''))?.[0];
      const remain = num(tray.remain);
      const tagged = /[^0]/.test(String(tray.tray_uuid ?? ''));
      const remainingPercent = tagged && remain !== null && remain >= 0 ? remain : null;
      const weight = num(tray.tray_weight);
      return {
        slot: `${id}:${position}`,
        label: id >= 128 ? name : `${name} slot ${position + 1}`,
        material: text(tray.tray_type),
        colour: colour ? `#${colour.toLowerCase()}` : null,
        remainingPercent,
        gramsLeft: remainingPercent !== null && weight ? Math.round((remainingPercent * weight) / 100) : null,
        nozzle,
        nozzleHeat: heatOf(tray),
      };
    });
  });
}

/** Models we know have two nozzles, so a report that leaves one out is not taken for a printer with one. */
const TWO_NOZZLES: readonly string[] = ['H2D', 'H2D Pro', 'X2D'];

function readNozzles(print: Doc, model: string | null): Status['nozzles'] {
  const device = obj(print.device);
  const reported = list(obj(device.extruder).info).map((extruder, index) => ({ id: num(extruder.id) ?? index, packed: num(extruder.temp) }));
  const unreported = model !== null && TWO_NOZZLES.includes(model) ? [0, 1].filter((id) => !reported.some((extruder) => extruder.id === id)) : [];
  const extruders = [...reported, ...unreported.map((id) => ({ id, packed: null }))];
  if (extruders.length >= 2) {
    const fitted = list(obj(device.nozzle).info);
    return extruders.map(({ id, packed }) => ({
      id,
      name: ['right', 'left'][id] ?? `nozzle ${id + 1}`,
      now: packed === null ? null : packed & 0xffff,
      target: packed === null ? null : (packed >>> 16) & 0xffff,
      diameter: num(fitted.find((entry) => num(entry.id) === id)?.diameter),
    }));
  }
  const now = num(print.nozzle_temper);
  return now === null ? [] : [{ id: 0, name: 'nozzle', now, target: num(print.nozzle_target_temper), diameter: num(print.nozzle_diameter) }];
}

const group = (value: number) => (value & 0xffff).toString(16).toUpperCase().padStart(4, '0');

function readErrors(print: Doc): string[] {
  const current = num(print.print_error) ?? 0;
  const standing = list(print.hms).flatMap((entry) => {
    const [attr, code] = [num(entry.attr) ?? 0, num(entry.code) ?? 0];
    // The high half of the code is how serious it is: 1 fatal, 2 serious, 3 common, 4 information.
    return (attr || code) && code >>> 16 !== 4 ? [`${group(attr >>> 16)}_${group(attr)}_${group(code >>> 16)}_${group(code)}`] : [];
  });
  return [...(current ? [`${group(current >>> 16)}_${group(current)}`] : []), ...standing];
}

/** One line for the person, or null when the printer shows no error. */
export const errorWarning = ({ errors }: Status): string | null =>
  errors.length ? `the printer is showing an error (${errors.slice(0, 5).join(', ')}${errors.length > 5 ? ` and ${errors.length - 5} more` : ''}). Look at its screen first` : null;

/** 0 is none, and our H2D recording with its laser says 1. Anything else it says is taken to be a tool too. */
function toolFitted(print: Doc): boolean {
  const { mount } = obj(obj(print.device).ext_tool);
  return mount !== undefined && mount !== null && num(mount) !== 0;
}

function readStructured(print: Doc): Status['structured'] {
  const raw = String(print.fun ?? '');
  const flags = /^[0-9a-f]{1,16}$/i.test(raw) ? BigInt(`0x${raw}`) : 0n;
  const flag = (bit: bigint) => ((flags >> bit) & 1n) === 1n;
  const newer = ['cfg', 'fun', 'aux', 'stat'].every((key) => key in print);
  return { fan: newer && 'airduct' in obj(print.device), home: flag(32n), move: flag(38n), bed: flag(39n) };
}

export function readStatus(doc: Doc, serial: string): Status {
  const print = obj(doc.print);
  const ota = list(obj(doc.info).module).find((entry) => entry.name === 'ota');
  const model = text(ota?.product_name)?.replace(/^Bambu Lab\s+/i, '') ?? (bambuModelName(text(ota?.project_name), serial) || null);
  const state = (text(print.gcode_state) ?? 'UNKNOWN').toUpperCase();
  const free = ['IDLE', 'FINISH', 'FAILED'].includes(state);
  const nozzles = readNozzles(print, model);
  const name = text(print.subtask_name) ?? text(print.gcode_file);
  const bed = num(print.bed_temper);
  return {
    model,
    state,
    free,
    printing: state === 'RUNNING',
    paused: state === 'PAUSE',
    job: name && !free ? { name, percent: num(print.mc_percent), layer: num(print.layer_num), layers: num(print.total_layer_num), minutesLeft: num(print.mc_remaining_time) } : null,
    toolFitted: toolFitted(print),
    bed: bed === null ? null : { now: bed, target: num(print.bed_target_temper) },
    nozzles,
    trays: readTrays(print, nozzles.length > 1),
    dryers: readDryers(print),
    ...readLoaded(print),
    trackSwitch: /^[0-9a-f]{1,16}$/i.test(String(print.aux ?? '')) && ((BigInt(`0x${String(print.aux)}`) >> 29n) & 1n) === 1n,
    adjust: readAdjust(print, model),
    structured: readStructured(print),
    errors: readErrors(print),
  };
}
