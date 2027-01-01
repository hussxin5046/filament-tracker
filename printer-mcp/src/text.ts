/**
 * Text that came from a file or a printer, made safe to show in the form a person approves.
 *
 * Names of files, jobs and materials are typed by people, some from outside the workshop. In the form they must
 * not be able to pass for the form's own words: they stay on one line, are kept short and cannot close their quotes.
 */

/** One line of at most `max` characters, without control, invisible or direction-changing characters or double quotes. */
export function oneLine(value: string, max: number): string {
  const clean = value.slice(0, 2000).replace(/[\p{C}\p{Z}]+/gu, ' ').replace(/"/g, "'").trim();
  const letters = [...clean];
  return letters.length > max ? `${letters.slice(0, max - 1).join('')}…` : clean;
}

const MATERIAL = /^[A-Za-z0-9][A-Za-z0-9 +._-]{0,15}$/;

/** A filament type such as "PLA" or "PA6-CF". Anything else is not repeated, and matches no spool. */
export function materialName(value: string | null): string | null {
  if (!value?.trim()) return null;
  return MATERIAL.test(value.trim()) ? value.trim() : 'unreadable material';
}

/**
 * The infill patterns and build plates of Bambu Studio and OrcaSlicer, by the name they have in a file.
 * From the option lists in the slicers' own source (src/libslic3r/PrintConfig.cpp), read in January 2027.
 */
const INFILLS = new Set([
  'concentric', 'zig-zag', 'grid', 'line', 'cubic', 'triangles', 'tri-hexagon', 'gyroid', 'honeycomb', 'adaptivecubic', 'monotonic', 'monotonicline',
  'alignedrectilinear', '3dhoneycomb', 'hilbertcurve', 'archimedeanchords', 'octagramspiral', 'supportcubic', 'lightning', 'crosshatch', 'zigzag', 'crosszag',
  'lockedzag', '2dlattice', 'rectilinear', 'quartercubic', 'lateral-honeycomb', 'lateral-lattice', 'tpmsd', 'tpmsfk', 'contourconcentric',
]);
const BED_TYPES = new Set(['Default Plate', 'Cool Plate', 'Engineering Plate', 'High Temp Plate', 'Textured PEI Plate', 'Supertack Plate', '3D Effect Plate', 'Textured Cool Plate']);

const infillKey = (value: string) => value.trim().toLowerCase();

/** The pattern's name if it is a real one, otherwise null. */
export const knownInfill = (value: string): string | null => (INFILLS.has(infillKey(value)) ? infillKey(value) : null);
export const knownBedType = (value: string): string | null => (BED_TYPES.has(value.trim()) ? value.trim() : null);
/** "15%", or null when it is not a percentage. */
export const percentage = (value: string): string | null => (/^\d{1,3}(\.\d{1,3})?%$/.test(value.trim()) ? value.trim() : null);
