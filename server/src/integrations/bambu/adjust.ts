import { FANS, SPEEDS, type Doc, type Fan, type Speed } from '@filament-tracker/protocol';

/**
 * What can be adjusted on a Bambu Lab printer, and how it stands now: print speed, fans and where it can move. Shared
 * by the app, to show it, and the printer control program, which decides on its own fresh reading whether to send.
 *
 * Follows Bambu Studio's own source (src/slic3r/GUI/DeviceCore: DevFan.cpp, DevAxis.cpp; GUI/Widgets/FanControl.cpp).
 * The fan figures agree with our X2D and H2D recordings; the rest is not confirmed on hardware.
 */
export interface Adjust {
  speed: Speed | null;
  /** Whether the light inside is on. Null when the printer does not say. */
  light: boolean | null;
  /** `adjustable` is false while the printer runs that fan by itself. */
  fans: Array<{ fan: Fan; percent: number; adjustable: boolean }>;
  /** What goes up and down: the bed in an enclosed printer, the nozzle on an A series one. Null for a model we do not know, which is never moved. */
  vertical: 'bed' | 'nozzle' | null;
  /** Which directions it knows its place in. Without that it could run into its own frame. */
  homed: { x: boolean; y: boolean; z: boolean };
  /** The most each part may be set to, in °C. Null for a chamber that cannot be set. */
  heats: Heats;
}

export interface Heats {
  nozzle: number;
  bed: number;
  chamber: number | null;
}

const obj = (value: unknown): Doc => (typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Doc) : {});
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
const int = (value: unknown): number | null => {
  const parsed = typeof value === 'number' ? value : typeof value === 'string' ? Number.parseInt(value, 10) : NaN;
  return Number.isFinite(parsed) ? Math.trunc(parsed) : null;
};

/** Cooler beds, and the models whose chamber can be set, from the printer files in Bambu Studio's source (resources/printers). */
const BEDS: Record<string, number> = { 'A1 mini': 80, A1: 100, P1P: 100, P1S: 100 };
const CHAMBERS = ['X2D', 'H2D', 'H2D Pro', 'H2S', 'X1E'];

export const heatsFor = (modelName: string | null): Heats => ({ nozzle: 300, bed: BEDS[modelName ?? ''] ?? 110, chamber: CHAMBERS.includes(modelName ?? '') ? 60 : null });

/** The printer's own number for each fan. */
export const FAN_IDS: Record<Fan, number> = { part: 1, aux: 2, aux2: 10, exhaust: 3 };

function readFans(print: Doc, vertical: Adjust['vertical']): Adjust['fans'] {
  const duct = obj(obj(print.device).airduct);
  if (Array.isArray(duct.parts)) {
    // Ids carry the kind of part in the low 4 bits (0 is a fan) and the number above them.
    const mode = list(duct.modeList).map(obj).find((entry) => int(entry.modeId) === int(duct.modeCur));
    const ours = new Set(list(mode?.ctrl).map((id) => (int(id) ?? 0) >> 4));
    const parts = duct.parts.map(obj);
    return FANS.flatMap((fan) => {
      const part = parts.find(({ id }) => int(id) === FAN_IDS[fan] << 4);
      return part ? [{ fan, percent: Math.min(100, (int(part.state) ?? 0) & 0xff), adjustable: ours.has(FAN_IDS[fan]) }] : [];
    });
  }
  // Older printers give each speed from 0 to 15. The A series has only the one on the nozzle.
  const older: Array<[Fan, unknown]> = [['part', print.cooling_fan_speed], ...(vertical === 'bed' ? ([['aux', print.big_fan1_speed], ['exhaust', print.big_fan2_speed]] as Array<[Fan, unknown]>) : [])];
  return older.flatMap(([fan, raw]) => {
    const step = int(raw);
    return step === null ? [] : [{ fan, percent: Math.round((Math.min(15, Math.max(0, step)) / 15) * 10) * 10, adjustable: true }];
  });
}

function readLight(print: Doc): boolean | null {
  const mode = list(print.lights_report).map(obj).find((light) => light.node === 'chamber_light')?.mode;
  return typeof mode === 'string' ? mode !== 'off' : null;
}

export function readAdjust(print: Doc, modelName: string | null): Adjust {
  const vertical = /^A\d/i.test(modelName ?? '') ? 'nozzle' : /^(X1|X2|P1|P2|H2)/i.test(modelName ?? '') ? 'bed' : null;
  const level = int(print.spd_lvl);
  // Bambu Studio takes a missing or zero flag to mean "at home". We do not: the person presses Home first.
  const home = int(print.home_flag) ?? 0;
  return {
    speed: level === null ? null : (SPEEDS[level - 1] ?? null),
    light: readLight(print),
    fans: readFans(print, vertical),
    vertical,
    homed: { x: (home & 1) !== 0, y: (home & 2) !== 0, z: (home & 4) !== 0 },
    heats: heatsFor(modelName),
  };
}
