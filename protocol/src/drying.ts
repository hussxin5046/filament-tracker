/**
 * Drying filament in an AMS 2 Pro or AMS HT: the limits, and how each material is usually dried. Shared by the web app,
 * to suggest something sensible, and the printer control program, which checks it all again.
 *
 * Every number is from Bambu Studio's source: the limits from DeviceCore/DevDryer.cpp and AMSDryControl.cpp, the
 * materials from resources/profiles/BBL/filament (drying while nothing is printing). Not tried on a real printer.
 */
export type DryerKind = 'ams_2_pro' | 'ams_ht';
export const DRYERS: Record<DryerKind, { min: number; max: number }> = { ams_2_pro: { min: 45, max: 65 }, ams_ht: { min: 45, max: 85 } };
export const DRY_MAX_HOURS = 72;

/** °C and hours in an AMS 2 Pro, the same in an AMS HT, and the temperature it softens at. */
type Row = [number, number, number, number, number];
const PLA: Row = [45, 12, 45, 12, 50];
const PA: Row = [65, 12, 85, 12, 150];
const MATERIALS: Record<string, Row> = {
  PLA, PA, PPA: PA, PPS: PA, PAHT: PA, PA6: PA,
  PETG: [65, 12, 65, 12, 60], PCTG: [65, 12, 65, 12, 60],
  ABS: [65, 12, 80, 8, 80], ASA: [65, 12, 80, 8, 85], HIPS: [65, 12, 80, 12, 80], PC: [65, 12, 80, 8, 90],
  PET: [65, 12, 80, 12, 150], TPU: [65, 12, 75, 18, 50], PVA: [65, 12, 85, 18, 75], BVOH: [60, 12, 60, 12, 50], PP: [60, 12, 60, 12, 55],
};

export interface DryAdvice {
  celsius: number;
  hours: number;
  softens: number;
  /** False for a material not in the table, which is treated as the one that stands the least heat. */
  known: boolean;
}

export function dryAdvice(kind: DryerKind, material: string): DryAdvice {
  // "PETG-CF" and "PLA Silk" are dried as what they are made of.
  const row = MATERIALS[material.toUpperCase().split(/[-\s]/)[0]];
  const [proCelsius, proHours, htCelsius, htHours, softens] = row ?? PLA;
  return { ...(kind === 'ams_ht' ? { celsius: htCelsius, hours: htHours } : { celsius: proCelsius, hours: proHours }), softens, known: row !== undefined };
}

/** What suits everything in the unit: the coolest of the temperatures, for the longest of the times. Null when it is empty. */
export function drySuggestion(kind: DryerKind, materials: string[]): (DryAdvice & { material: string }) | null {
  const each = materials.map((material) => ({ material, ...dryAdvice(kind, material) })).sort((a, b) => a.celsius - b.celsius || a.softens - b.softens);
  if (!each.length) return null;
  return { ...each[0], hours: Math.max(...each.map(({ hours }) => hours)), softens: Math.min(...each.map(({ softens }) => softens)) };
}

/** What a person should have seen before drying everything in the unit at this temperature. */
export function dryChecks(kind: DryerKind, materials: string[], celsius: number): string[] {
  return [...new Set(materials)].flatMap((material) => {
    const { celsius: usual, known } = dryAdvice(kind, material);
    if (!known) return [`How hot ${material} can be dried is not known here. Check what its maker says.`];
    if (celsius > usual) return [`${material} is usually dried at ${usual} °C. At ${celsius} °C it may soften and stick together.`];
    return celsius < usual ? [`${material} is usually dried at ${usual} °C, so at ${celsius} °C it may not dry fully.`] : [];
  });
}
