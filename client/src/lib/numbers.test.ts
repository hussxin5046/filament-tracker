import { describe, expect, it } from 'vitest';
import { parseNumber } from '@/lib/format';

describe('a number typed into a box', () => {
  it('may have commas between the thousands', () => {
    expect(['1,000', '12,500', '1,234.5', '1,234,567', '-1,000'].map((text) => parseNumber(text, 'en-GB'))).toEqual([1000, 12500, 1234.5, 1234567, -1000]);
    expect(['1,000', '1,234.5'].map((text) => parseNumber(text, 'en-US'))).toEqual([1000, 1234.5]);
  });

  it('may still have a comma for the decimals', () => {
    expect(['1,5', '2,50', '0,125'].map((text) => parseNumber(text, 'en-GB'))).toEqual([1.5, 2.5, 0.125]);
    // Where a comma is always the decimal sign, three decimals are three decimals.
    expect(parseNumber('1,250', 'de-DE')).toBe(1.25);
  });

  it('is not a number when it cannot be read', () => {
    expect(['', 'abc', '12 kg', '1,23,4', '1.2.3'].map((text) => parseNumber(text, 'en-GB'))).toEqual([null, null, null, null, null]);
  });
});
