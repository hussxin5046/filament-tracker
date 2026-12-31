import { describe, expect, it } from 'vitest';
import { quantityToSave } from '@/lib/itemAmounts';

describe('the quantity an edited item is saved with', () => {
  it('is left out when nobody touched it, so stock taken meanwhile is not put back', () => {
    expect(quantityToSave('1000', '1000', true)).toBeUndefined();
  });

  it('is sent when it was changed, or when the item is new', () => {
    expect(quantityToSave('800', '1000', true)).toBe(800);
    expect(quantityToSave('', '1000', true)).toBe(0);
    expect(quantityToSave('', '', false)).toBe(0);
    expect(quantityToSave('1000', '1000', false)).toBe(1000);
  });
});
