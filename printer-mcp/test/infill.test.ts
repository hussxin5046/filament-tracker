import { readFileSync, writeFileSync } from 'node:fs';
import { strToU8, unzipSync, zipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import { simDocument, simFleet } from '@filament-tracker/protocol/fixtures';
import { readPlateDetails, readSlicedFile } from '../src/files';
import { planPrint } from '../src/plan';
import { readStatus } from '../src/status';
import { madeUpGcode, partSettings, temporaryFolder, writeSliced, type MadeUpFile } from './helpers';

const h2d = simFleet().find((printer) => printer.productName === 'H2D')!;
/** A made-up file with some entries added, replaced or (with null) taken out. */
const plan = (made: MadeUpFile = {}, entries: Record<string, string | null> = {}) => {
  const path = writeSliced(temporaryFolder(), 'lid.3mf', made);
  const zip = unzipSync(readFileSync(path));
  for (const [name, text] of Object.entries(entries)) {
    if (text === null) delete zip[name];
    else zip[name] = strToU8(text);
  }
  writeFileSync(path, zipSync(zip, { level: 1 }));
  const file = readSlicedFile(path);
  const { problems, warnings } = planPrint(file, 1, { 1: '0:0' }, readStatus(simDocument(h2d), h2d.serial), readPlateDetails(file, 1), ['grid']);
  return { problems, warnings };
};
const PARTS = 'Metadata/model_settings.config';
const RANGES = 'Metadata/layer_config_ranges.xml';
const ranges = (object: number, pattern: string) => `<?xml version="1.0"?>\n<objects><object id="${object}"><range min_z="0" max_z="5"><option opt_key="layer_height">0.2</option><option opt_key="sparse_infill_pattern">${pattern}</option></range></object></objects>`;
const refused = [expect.stringMatching(/uses grid infill, which the settings say never to use/)];
const clean = { problems: [], warnings: [] };

describe('finding an infill the settings rule out', () => {
  it('finds nothing wrong in a clean file', () => expect(plan()).toEqual(clean));

  it('still reads the settings when the layers cannot be drawn', () => {
    const { problems, warnings } = plan({ gcode: madeUpGcode('grid').replaceAll('CHANGE_LAYER', 'SOMETHING_ELSE') });
    expect(problems).toEqual(refused);
    expect(warnings).toEqual([expect.stringMatching(/layers could not be drawn/)]);
    expect(plan({ gcode: madeUpGcode('gyroid').replaceAll('CHANGE_LAYER', 'SOMETHING_ELSE') }).problems).toEqual([]);
  });

  it('reads the settings of single parts when there are more than 3 MB of them', () => {
    const padding = `<!--${' '.repeat(3_500_000)}-->`;
    expect(plan({}, { [PARTS]: partSettings([{ id: 1, plate: 1, infill: 'grid' }]).replace('<config>', `<config>${padding}`) }).problems).toEqual(refused);
  });

  it('says so when the settings of single parts are missing or too big to read', () => {
    expect(plan({}, { [PARTS]: null })).toEqual({ problems: [], warnings: [expect.stringMatching(/Infill could not be fully checked: the file does not list the settings of single parts/)] });
    expect(plan({}, { [PARTS]: `<config>${' '.repeat(65 * 1024 * 1024)}</config>` })).toEqual({ problems: [], warnings: [expect.stringMatching(/Infill could not be fully checked: .*too big/)] });
  });

  it('finds it in a height range', () => {
    expect(plan({}, { [RANGES]: ranges(1, 'grid') }).problems).toEqual(refused);
    expect(plan({}, { [RANGES]: ranges(1, 'cubic') })).toEqual(clean);
  });

  it('does not refuse a plate because of a part on another one', () => {
    const two = (one: string | undefined, other: string) => partSettings([{ id: 4, plate: 1, infill: one }, { id: 8, plate: 2, infill: other }]);
    expect(plan({}, { [PARTS]: two(undefined, 'grid') })).toEqual(clean);
    expect(plan({}, { [PARTS]: two('grid', 'cubic') }).problems).toEqual(refused);
  });

  it('refuses a height range on this plate, and only warns about one that looks to be on another', () => {
    const two = partSettings([{ id: 4, plate: 1 }, { id: 8, plate: 2 }]);
    expect(plan({}, { [PARTS]: two, [RANGES]: ranges(1, 'grid') }).problems).toEqual(refused);
    expect(plan({}, { [PARTS]: two, [RANGES]: ranges(2, 'grid') })).toEqual({ problems: [], warnings: [expect.stringMatching(/uses grid infill, and the file does not show clearly whether it is on this plate/)] });
  });

  it('says so when the file names no infill at all', () => {
    expect(plan({ gcode: madeUpGcode().replace(/; sparse_infill_pattern.*\n/, '') }).warnings).toEqual([expect.stringMatching(/Could not tell which infill/)]);
  });
});
