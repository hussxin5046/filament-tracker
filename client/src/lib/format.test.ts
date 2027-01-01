import { describe, expect, it } from 'vitest';
import { itemPlace, shelfOf } from '@/lib/format';
import type { Location, Machine } from '@/lib/types';

const locations = [
  { id: 'room', name: 'Workshop', parentId: null },
  { id: 'shelf', name: 'Shelf A', parentId: 'room' },
] as Location[];
const ams = { position: 2, label: '', subUnit: { id: 'ams1', name: 'AMS 1', machineId: 'x1c' } };

const catalog = { locations, machineById: new Map([['x1c', { id: 'x1c', name: 'X1C' } as Machine]]) };

describe('where an item is kept', () => {
  it('is one place at a time: its slot, then on the move, then its location', () => {
    const since = '2027-01-01T00:00:00Z';
    expect(itemPlace({ locationId: 'shelf', outSince: null, slot: ams }, catalog)).toBe('X1C › AMS 1 › slot 2');
    expect(itemPlace({ locationId: null, outSince: since, slot: null }, catalog)).toBe('On the move');
    expect(itemPlace({ locationId: 'shelf', outSince: null, slot: null }, catalog)).toBe('Workshop › Shelf A');
    expect(itemPlace({ locationId: null, outSince: null, slot: null }, catalog)).toBe('Not put away');
    // Spools loaded before loading cleared the shelf still have one saved: it does not count.
    expect(shelfOf({ locationId: 'shelf', outSince: null, slot: ams })).toBeNull();
  });
});
