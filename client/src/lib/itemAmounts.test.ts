import { describe, expect, it } from 'vitest';
import { convertAmount, quantityToSave, unreadableAmount } from '@/lib/itemAmounts';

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

describe('amounts that cannot be read', () => {
  it('are named, instead of being saved as zero', () => {
    expect(unreadableAmount([['Quantity in stock', '12 kg'], ['Price', '3']])).toBe('Quantity in stock');
    expect(unreadableAmount([['Quantity in stock', '1,000'], ['Price', '']])).toBeNull();
  });
});

describe('changing the unit of an item', () => {
  it('converts what is typed between units of the same kind', () => {
    expect(convertAmount('1000', 'g', 'kg')).toBe('1');
    expect(convertAmount('2', 'lb', 'g')).toBe('907.1847');
    expect(convertAmount('1.5', 'm', 'mm')).toBe('1500');
    expect(convertAmount('', 'g', 'kg')).toBe('');
  });

  it('says so when the two units have nothing to do with each other', () => {
    expect(convertAmount('10', 'g', 'pcs')).toBeNull();
    expect(convertAmount('10', 'm', 'ml')).toBeNull();
  });
});
