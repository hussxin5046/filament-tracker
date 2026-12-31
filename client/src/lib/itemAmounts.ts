import { parseNumber } from '@/lib/format';

/** What one of each unit is worth in its kind's base unit (grams, metres, litres), by the symbol people give it. */
const WORTH: Record<string, { kind: 'weight' | 'length' | 'volume'; of: number }> = {
  mg: { kind: 'weight', of: 0.001 }, g: { kind: 'weight', of: 1 }, kg: { kind: 'weight', of: 1000 },
  oz: { kind: 'weight', of: 28.349523125 }, lb: { kind: 'weight', of: 453.59237 }, lbs: { kind: 'weight', of: 453.59237 },
  mm: { kind: 'length', of: 0.001 }, cm: { kind: 'length', of: 0.01 }, m: { kind: 'length', of: 1 },
  in: { kind: 'length', of: 0.0254 }, ft: { kind: 'length', of: 0.3048 }, yd: { kind: 'length', of: 0.9144 },
  ml: { kind: 'volume', of: 0.001 }, l: { kind: 'volume', of: 1 },
};

/**
 * What is typed in one unit, written in another. Null when Wrkbench cannot work it out: grams into pieces, or a
 * unit it does not know. Text that is not a number is left as it is.
 */
export function convertAmount(text: string, from: string, to: string, places = 4): string | null {
  const [a, b] = [WORTH[from.trim().toLowerCase()], WORTH[to.trim().toLowerCase()]];
  if (!a || !b || a.kind !== b.kind) return null;
  const value = parseNumber(text);
  return value === null ? text : String(Number(((value * a.of) / b.of).toFixed(places)));
}

/**
 * The quantity to send when an item is saved. Undefined for an existing item whose quantity nobody touched: the
 * stock may have moved since the form opened, and sending the old figure would put it back.
 */
export function quantityToSave(typed: string, opened: string, editing: boolean): number | undefined {
  return editing && typed === opened ? undefined : (parseNumber(typed) ?? 0);
}

/** The label of the first box holding something that is not a number, so it is not quietly saved as zero. */
export function unreadableAmount(boxes: Array<[label: string, text: string]>): string | null {
  return boxes.find(([, text]) => text.trim() !== '' && parseNumber(text) === null)?.[0] ?? null;
}
