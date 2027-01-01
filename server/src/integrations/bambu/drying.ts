import type { DryerKind } from '@filament-tracker/protocol/drying';
import type { Doc } from '@filament-tracker/protocol';

/**
 * Whether one AMS can be told to dry its filament now, and if not, why. Shared by the app, to show it, and the printer
 * control program, which decides on its own fresh reading.
 *
 * Follows Bambu Studio's source (DeviceCore/DevDryer.cpp and DevFilaSystem.cpp, GUI/AMSDryControl.cpp). Our X2D and H2D
 * recordings agree with it on the kind of unit and the reasons; no drying has been started from here on a real one.
 */
export interface Dryer {
  kind: DryerKind;
  /** It is drying now. */
  active: boolean;
  /** Why it cannot start now, as the end of a sentence. Null when it can. */
  blocked: string | null;
}

const NO_POWER = 'there is not enough power. Plug in the power adapter of the AMS, or stop other drying first';
const IN_USE = 'this AMS is in use by the print';
/** The printer's own reasons, by its number for each. */
const REASONS: Record<number, string> = {
  0: IN_USE,
  1: NO_POWER,
  2: 'the AMS is busy. It may be reading spools or moving filament',
  3: 'filament has been left in the outlet of the AMS. Unload it first',
  4: 'drying is just starting',
  5: 'a laser or cutting tool is in use',
  6: IN_USE,
  7: 'the firmware is being updated',
  8: NO_POWER,
  9: 'drying is just stopping',
  10: 'filament has been left in the outlet of the AMS. Take it out by hand first',
};

const obj = (value: unknown): Doc => (typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Doc) : {});
const int = (value: unknown): number => {
  const parsed = Number.parseInt(String(value ?? ''), 10);
  return Number.isFinite(parsed) ? parsed : 0;
};
const hex = (value: unknown): bigint | null => (typeof value === 'string' && /^[0-9a-f]{1,64}$/i.test(value) ? BigInt(`0x${value}`) : null);

/** Each tray's own word for whether the print uses it, or the print's list of trays. With neither, it counts as used. */
function inUse(print: Doc, unit: Doc, id: number): boolean {
  if (['IDLE', 'FINISH', 'FAILED'].includes(String(print.gcode_state ?? '').toUpperCase())) return false;
  const said = (Array.isArray(unit.tray) ? unit.tray : []).map((tray) => obj(tray).print_status).filter((status) => typeof status === 'number');
  if (said.length) return said.some((status) => status !== 0);
  if (!Array.isArray(print.mapping) || !print.mapping.length) return true;
  return print.mapping.some((entry) => int(entry) !== 0xffff && ((int(entry) >> 8) & 0xff) === id);
}

/** Null for a unit that cannot dry, or a printer that does not take it as a command. */
export function readDryer(print: Doc, unit: Doc): Dryer | null {
  const info = hex(unit.info);
  if (info === null) return null;
  const kind: DryerKind | null = (info & 0xfn) === 3n ? 'ams_2_pro' : (info & 0xfn) === 4n ? 'ams_ht' : null;
  // The flag says whether it can be asked from afar. Our recordings leave it out but give reasons, which Bambu Studio
  // only reads from printers with the flag. Taking those as a yes is a guess.
  const flags = hex(print.fun2);
  const remote = flags === null ? Array.isArray(unit.dry_sf_reason) : ((flags >> 5n) & 1n) === 1n;
  if (!kind || !remote) return null;
  const doing = Number((info >> 4n) & 0xfn);
  const active = int(unit.dry_time) > 0 || doing === 1 || doing === 2;
  const reason = (Array.isArray(unit.dry_sf_reason) ? unit.dry_sf_reason : [])[0];
  const blocked = active ? 'it is drying already'
    : inUse(print, unit, int(unit.id)) ? IN_USE
      : reason !== undefined ? (REASONS[int(reason)] ?? 'the printer says it cannot dry now')
        : doing !== 0 ? 'the AMS has not finished its last drying yet' : null;
  return { kind, active, blocked };
}
