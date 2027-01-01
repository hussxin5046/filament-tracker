import type { Catalog } from '@/hooks/useCatalog';
import type { CustomField, FieldValue, Item, Location, Unit } from '@/lib/types';

const DAY_MS = 86_400_000;

export function formatNumber(value: number, decimals = 0): string {
  return new Intl.NumberFormat(undefined, { minimumFractionDigits: 0, maximumFractionDigits: decimals }).format(value);
}

/** The built-in units that are plural words: exactly one of them reads "1 pc", not "1 pcs". */
const SINGULAR: Record<string, string> = { pcs: 'pc', sheets: 'sheet' };

export function formatQuantity(value: number, unit?: Unit | null): string {
  const text = formatNumber(value, unit?.decimals ?? 2);
  if (!unit) return text;
  return `${text} ${value === 1 ? (SINGULAR[unit.symbol] ?? unit.symbol) : unit.symbol}`;
}

export function formatMoney(value: number, currency: string): string {
  try {
    return new Intl.NumberFormat(undefined, { style: 'currency', currency }).format(value);
  } catch {
    return `${value.toFixed(2)} ${currency}`;
  }
}

export function formatHours(hours: number): string {
  return `${formatNumber(hours, 1)} h`;
}

export function formatDate(iso: string | null | undefined): string {
  if (!iso) return '';
  // A date with no time is that day everywhere. Read as a moment it is midnight UTC, still the day before in the US.
  const day = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  const date = day ? new Date(Number(day[1]), Number(day[2]) - 1, Number(day[3])) : new Date(iso);
  return new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short', year: 'numeric' }).format(date);
}

export function formatDateTime(iso: string): string {
  return new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }).format(new Date(iso));
}

/** "in 3 days", "5 days ago", "today". */
export function relativeDays(days: number): string {
  const whole = Math.round(days);
  if (whole === 0) return 'today';
  const formatter = new Intl.RelativeTimeFormat(undefined, { numeric: 'auto' });
  return formatter.format(whole, 'day');
}

export function daysSince(iso: string): number {
  return (Date.now() - new Date(iso).getTime()) / DAY_MS;
}

export function toDateInput(date: Date): string {
  const local = new Date(date.getTime() - date.getTimezoneOffset() * 60_000);
  return local.toISOString().slice(0, 10);
}

const THOUSANDS = /^[+-]?[1-9]\d{0,2}(,\d{3})+(\.\d+)?$/;
const groupsWithCommas = (locale?: string) => new Intl.NumberFormat(locale).formatToParts(1_000_000).some((part) => part.type === 'group' && part.value === ',');

/**
 * Parse what someone typed into a numeric box. "1,000" is a thousand where commas separate thousands (the UK and
 * the US, for example); otherwise a comma is a decimal comma, so "1,5" is one and a half. Empty or invalid gives null.
 */
export function parseNumber(text: string, locale?: string): number | null {
  const typed = text.trim();
  const cleaned = THOUSANDS.test(typed) && (typed.includes('.') || groupsWithCommas(locale)) ? typed.replaceAll(',', '') : typed.replace(',', '.');
  if (cleaned === '') return null;
  const value = Number(cleaned);
  return Number.isFinite(value) ? value : null;
}

/** "1 h 34 min", "12 min", "under a minute". */
export function formatDuration(ms: number): string {
  const minutes = Math.round(ms / 60_000);
  if (minutes < 1) return 'under a minute';
  if (minutes < 60) return `${minutes} min`;
  return `${Math.floor(minutes / 60)} h ${String(minutes % 60).padStart(2, '0')} min`;
}

/** "840 KB", "12.4 MB" */
export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${formatNumber(bytes / (1024 * 1024), 1)} MB`;
}

export const isLow =(item: Pick<Item, 'quantity' | 'minQuantity'>) => item.quantity < item.minQuantity;

export const isWorn = (item: Pick<Item, 'wearFlag' | 'usageHours' | 'lifeHours'>) =>
  item.wearFlag || (item.lifeHours !== null && item.usageHours >= item.lifeHours);

export function formatFieldValue(field: CustomField, value: FieldValue | undefined): string {
  if (value === undefined || value === null || value === '') return '';
  if (field.fieldType === 'boolean') return value ? field.label : '';
  if (field.fieldType === 'date') return formatDate(String(value));
  if (field.fieldType === 'number') return `${formatNumber(Number(value), 3)}${field.unit ? ` ${field.unit}` : ''}`;
  return String(value);
}

/** One-line description of an item built from the fields its type marks as "show in list". */
export function summarizeFields(fields: CustomField[], values: Record<string, FieldValue>): string {
  return fields
    .filter((f) => f.showInList && f.fieldType !== 'color')
    .map((f) => {
      const text = formatFieldValue(f, values[f.key]);
      if (!text || f.fieldType !== 'number' || f.unit) return text;
      // Unit-less counts read better with their label: "2 flutes", and "1 flute" rather than "1 flutes".
      const label = f.label.toLowerCase();
      return `${text} ${values[f.key] === 1 && label.endsWith('s') ? label.slice(0, -1) : label}`;
    })
    .filter(Boolean)
    .join(' · ');
}

/** "Workshop › Filament rack › Dry box A" */
export function locationPath(locationId: string | null, locations: Location[]): string {
  const byId = new Map(locations.map((l) => [l.id, l]));
  const parts: string[] = [];
  const seen = new Set<string>();
  for (let cursor = locationId ? byId.get(locationId) : undefined; cursor && !seen.has(cursor.id); cursor = cursor.parentId ? byId.get(cursor.parentId) : undefined) {
    seen.add(cursor.id);
    parts.unshift(cursor.name);
  }
  return parts.join(' › ');
}

/** Prefix for a machine unit (an AMS) used where a location id is expected, such as the inventory's Location filter. */
export const UNIT_PLACE = 'unit:';

/** The location an item is kept in. Nothing while it is loaded in a machine or on the move: it is in one place at a time. */
export const shelfOf = (item: Pick<Item, 'locationId' | 'outSince' | 'slot'>): string | null => (item.slot || item.outSince ? null : item.locationId);

/** Where an item is, in the same words on every screen: "X1C › AMS 1 › slot 2", "On the move", "Workshop › Rack" or "Not put away". */
export function itemPlace(item: Pick<Item, 'locationId' | 'outSince' | 'slot'>, catalog: Pick<Catalog, 'locations' | 'machineById'>): string {
  if (item.slot) {
    const { subUnit, position } = item.slot;
    return [subUnit.machineId ? catalog.machineById.get(subUnit.machineId)?.name : '', subUnit.name, `slot ${position}`].filter(Boolean).join(' › ');
  }
  if (item.outSince) return 'On the move';
  return locationPath(item.locationId, catalog.locations) || 'Not put away';
}

/** A location and everything nested inside it, at any depth. */
export function locationScope(locationId: string, locations: Location[]): Set<string> {
  const scope = new Set([locationId]);
  let grew = true;
  while (grew) {
    grew = false;
    for (const location of locations) {
      if (location.parentId && scope.has(location.parentId) && !scope.has(location.id)) {
        scope.add(location.id);
        grew = true;
      }
    }
  }
  return scope;
}

/** Locations in tree order with their depth, for indented pickers and lists. */
export function flattenLocations(locations: Location[]): Array<Location & { depth: number }> {
  const children = new Map<string | null, Location[]>();
  const ids = new Set(locations.map((l) => l.id));
  for (const location of locations) {
    const parent = location.parentId && ids.has(location.parentId) ? location.parentId : null;
    children.set(parent, [...(children.get(parent) ?? []), location]);
  }
  const result: Array<Location & { depth: number }> = [];
  const walk = (parent: string | null, depth: number) => {
    for (const location of (children.get(parent) ?? []).sort((a, b) => a.name.localeCompare(b.name))) {
      result.push({ ...location, depth });
      walk(location.id, depth + 1);
    }
  };
  walk(null, 0);
  return result;
}

/**
 * Will a piece of size `needed` fit inside a piece of size `available`, in any orientation?
 * Sorting both largest-first and comparing pairwise is exact for axis-aligned rectangles and boxes.
 */
export function fits(needed: number[], available: number[]): boolean {
  const need = needed.filter((n) => n > 0).sort((a, b) => b - a);
  const have = [...available].sort((a, b) => b - a);
  return need.every((n, index) => have[index] !== undefined && have[index] >= n);
}
