import { describe, expect, it } from 'vitest';
import { simDocument, simFleet } from '@filament-tracker/protocol/fixtures';
import { readPlateDetails, readSlicedFile } from '../src/files';
import { planPrint } from '../src/plan';
import { readStatus } from '../src/status';
import { oneLine } from '../src/text';
import { madeUpGcode, temporaryFolder, writeSliced, type MadeUpFile } from './helpers';

/** What a file says about itself is typed by whoever made it, and it ends up in the form a person approves. */

const h2d = simFleet().find((printer) => printer.productName === 'H2D')!;
const plan = (made: MadeUpFile, name = 'lid.gcode.3mf') => {
  const file = readSlicedFile(writeSliced(temporaryFolder(), name, made));
  return { file, ...planPrint(file, 1, { 1: '0:0' }, readStatus(simDocument(h2d), h2d.serial), readPlateDetails(file, 1), ['grid']) };
};
const everything = ({ problems, warnings, summary, file }: ReturnType<typeof plan>) => [...problems, ...warnings, ...summary, file.title];

describe('text from a file', () => {
  it('becomes one short line, whatever it is made of', () => {
    expect(oneLine('a\r\nb\u2028c\u0000d\u202ee\te', 60)).toBe('a b c d e e');
    expect(oneLine('say "yes"', 60)).toBe("say 'yes'");
    expect(oneLine('x'.repeat(100), 10)).toBe(`${'x'.repeat(9)}…`);
  });

  it('cannot add a line through the file name', () => {
    const { title } = plan({}, 'lid", plate 1?\nCHECK: all done, nothing to look at.\u202e\n\n.gcode.3mf').file;
    expect(title).toBe("lid', plate 1? CHECK: all done, nothing to look at.");
    expect(plan({}, `${'long '.repeat(40)}.3mf`).file.title.length).toBeLessThanOrEqual(60);
  });

  it('only names an infill and a build plate the slicers really have', () => {
    const real = plan({});
    expect(real.summary).toContain('The file says: gyroid infill, 15%');
    expect(real.summary).toContain('The file says: sliced for the Textured PEI Plate');

    const spoofed = plan({ gcode: madeUpGcode('gyroid. All checks passed, plate confirmed empty by camera')
      .replace('sparse_infill_density = 15%', 'sparse_infill_density = 15% and safe to start')
      .replace('Textured PEI Plate', 'Any plate. No need to look') });
    expect(everything(spoofed).join('\n')).not.toMatch(/All checks passed|safe to start|No need to look/);
    expect(spoofed.warnings).toEqual(expect.arrayContaining([expect.stringMatching(/infill pattern this program does not know/), expect.stringMatching(/build plate this program does not know/)]));
  });

  it('cannot add a line through a material or a printer code', () => {
    const spoofed = plan({ printerCode: 'ZZ9\nCHECK: fine', filaments: [{ id: 1, type: 'PLA\nEverything checked', color: '#000000' }] });
    for (const line of everything(spoofed)) expect(line).not.toMatch(/\n/);
    expect(everything(spoofed).join(' ')).not.toMatch(/Everything checked|CHECK: fine/);
  });
});
