import { describe, expect, it } from 'vitest';
import { simDocument, simFleet } from '@filament-tracker/protocol/fixtures';
import { readPlateDetails, readSlicedFile } from '../src/files';
import { planPrint } from '../src/plan';
import { readStatus } from '../src/status';
import { temporaryFolder, writeSliced, type MadeUpFile } from './helpers';

/** In a file, sizes are listed left then right and `maps` says 1 (left) or 2 (right) for each filament. */
const plan = (made: MadeUpFile, [left, right]: [number | null, number | null], slots: Record<string, string> = { 1: '0:0' }) => {
  const h2d = simFleet().find((printer) => printer.productName === 'H2D')!;
  const status = readStatus(simDocument(h2d), h2d.serial);
  for (const nozzle of status.nozzles) nozzle.diameter = nozzle.name === 'left' ? left : right;
  const file = readSlicedFile(writeSliced(temporaryFolder(), 'lid.3mf', made));
  return planPrint(file, 1, slots, status, readPlateDetails(file, 1));
};
const clean = { problems: [], warnings: [] };

describe('nozzle sizes on a two-nozzle printer', () => {
  it('match when each filament gets the size it was sliced for', () => {
    expect(plan({ nozzles: '0.4,0.6', maps: '1' }, [0.4, 0.6])).toMatchObject(clean);
    expect(plan({ nozzles: '0.4,0.6', maps: '2' }, [0.4, 0.6])).toMatchObject(clean);
  });
  it('are refused when the nozzles are swapped left to right', () => {
    expect(plan({ nozzles: '0.4,0.6', maps: '1' }, [0.6, 0.4]).problems).toEqual(['Filament 1 (PLA #000000, 9.2 g) was sliced for a 0.4 mm left nozzle, and the printer reports 0.6 mm there']);
    expect(plan({ nozzles: '0.4,0.6', maps: '2' }, [0.6, 0.4]).problems).toEqual(['Filament 1 (PLA #000000, 9.2 g) was sliced for a 0.6 mm right nozzle, and the printer reports 0.4 mm there']);
  });
  it('are only compared on the side a filament uses', () => {
    expect(plan({ nozzles: '0.4,0.4', maps: '2' }, [0.6, 0.4])).toMatchObject(clean);
    const filaments = [{ id: 1, type: 'PLA', color: '#000000' }, { id: 2, type: 'PLA', color: '#000000' }];
    expect(plan({ nozzles: '0.4,0.4', maps: '1 2', filaments }, [0.4, 0.6], { 1: '0:0', 2: '0:0' }).problems).toEqual([expect.stringMatching(/^Filament 2 .* 0.4 mm right nozzle.* 0.6 mm there/)]);
  });
  it('are warned about when the printer does not report the one in use', () => {
    expect(plan({ nozzles: '0.4,0.6', maps: '1' }, [null, 0.6])).toMatchObject({ problems: [], warnings: ['Filament 1: The printer does not report its left nozzle size, so it could not be checked'] });
  });
  it('are warned about when the file leaves them out', () => {
    expect(plan({ nozzles: '', maps: '1' }, [0.4, 0.6])).toMatchObject({ problems: [], warnings: ['Filament 1: The file does not say which nozzle size it was sliced for, so it could not be checked'] });
    expect(plan({ nozzles: 'nil,0.6', maps: '1' }, [0.4, 0.6]).warnings).toHaveLength(1);
  });
  it('are warned about when the file does not say which side, and refused when neither fits', () => {
    expect(plan({ nozzles: '0.4,0.6', maps: '' }, [0.4, 0.6])).toMatchObject({ problems: [], warnings: ['Filament 1: The file does not say which nozzle it was sliced for, so the size could not be checked'] });
    expect(plan({ nozzles: '0.8,0.8', maps: '' }, [0.4, 0.6]).problems).toEqual([expect.stringMatching(/0.8 mm nozzle, and the printer reports/)]);
  });
});
