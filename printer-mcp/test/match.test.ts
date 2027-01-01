import { describe, expect, it } from 'vitest';
import { simDocument, simFleet, type SimSpool } from '@filament-tracker/protocol/fixtures';
import { readPlateDetails, readSlicedFile } from '../src/files';
import { planPrint } from '../src/plan';
import { readStatus } from '../src/status';
import { temporaryFolder, writeSliced } from './helpers';

const spool = (type: string, color: string, remain?: number): SimSpool => (remain === undefined ? { type, color } : { type, color, remain, weight: 1000, uuid: 'ab'.repeat(16) });
/** One AMS, holding what a real X2D held when its owner sliced with black PLA first in the list and had it in slot 2. */
const loaded = [spool('ABS-GF', '161616'), spool('PLA', '161616'), spool('PLA', '950051', 84), spool('PLA', '5b6579', 11)];

function plan(filaments: Array<[type: string, color: string]>, slots: Record<string, string>, trays: Array<SimSpool | null> = loaded, feeds?: 'left' | 'right') {
  const printer = { ...simFleet().find((entry) => entry.productName === 'H2D')! };
  printer.feeders = [{ ...printer.feeders[0], trays }];
  const status = readStatus(simDocument(printer), printer.serial);
  if (feeds) status.trays.forEach((tray) => (tray.nozzle = feeds));
  // helpers.ts slices everything for the right nozzle unless told otherwise.
  const file = readSlicedFile(writeSliced(temporaryFolder(), 'lid.3mf', { filaments: filaments.map(([type, color], index) => ({ id: index + 1, type, color })) }));
  return planPrint(file, 1, slots, status, readPlateDetails(file, 1), ['grid']);
}

describe('matching filaments to what is loaded', () => {
  it('finds the slot with the material and colour the file asks for, and says it was chosen', () => {
    const { problems, start, summary } = plan([['PLA', '#000000']], {});
    expect(problems).toEqual([]);
    expect(start.slots).toEqual([{ feeder: 0, tray: 1 }]);
    expect(summary[0]).toMatch(/^Filament 1: .*AMS 1 slot 2 holds PLA #161616 \(matched for you\)$/);
  });
  it('names the right slot when the wrong one was asked for, and never swaps it silently', () => {
    const { problems } = plan([['PLA', '#000000']], { 1: '0:0' });
    expect(problems).toEqual([expect.stringMatching(/AMS 1 slot 1 holds ABS-GF\. AMS 1 slot 2 \("0:1"\) holds a match: use that\. There is no need to slice again$/)]);
  });
  it('points out a closer colour, but keeps the slot that was asked for', () => {
    const { problems, warnings, start } = plan([['PLA', '#000000']], { 1: '0:2' });
    expect(problems).toEqual([]);
    expect(start.slots).toEqual([{ feeder: 0, tray: 2 }]);
    expect(warnings.join()).toMatch(/AMS 1 slot 2 \("0:1"\) is a closer match/);
  });
  it('matches several at once, and only fills in the ones left out', () => {
    expect(plan([['PLA', '#990055'], ['PLA', '#000000']], {}).start.slots).toEqual([{ feeder: 0, tray: 2 }, { feeder: 0, tray: 1 }]);
    expect(plan([['PLA', '#990055'], ['PLA', '#000000']], { 2: '0:3' }).start.slots).toEqual([{ feeder: 0, tray: 2 }, { feeder: 0, tray: 3 }]);
  });
  it('prefers a spool with enough left', () => {
    expect(plan([['PLA', '#000000']], {}, [spool('PLA', '000000', 0), spool('PLA', '101010', 50)]).start.slots).toEqual([{ feeder: 0, tray: 1 }]);
  });
  it('does not guess when the colour or material is not loaded', () => {
    for (const wanted of [['PLA', '#00ff00'], ['PETG', '#000000']] as Array<[string, string]>) {
      expect(plan([wanted], {}).problems).toEqual([expect.stringMatching(/no loaded spool matches it\. Choose a slot, or load one$/)]);
    }
  });
  it('does not pick a spool that feeds the other nozzle, and says why', () => {
    expect(plan([['PLA', '#000000']], {}, loaded, 'right').problems).toEqual([]);
    expect(plan([['PLA', '#000000']], {}, loaded, 'left').problems).toEqual([expect.stringMatching(/AMS 1 slot 2 matches, but it looks connected to the left nozzle and the file is sliced for the right one/)]);
  });
});
