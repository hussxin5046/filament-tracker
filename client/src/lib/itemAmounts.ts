import { parseNumber } from '@/lib/format';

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
