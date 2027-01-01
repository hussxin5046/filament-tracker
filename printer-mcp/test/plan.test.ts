import { chmodSync, mkdirSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { simDocument, simFleet } from '@filament-tracker/protocol/fixtures';
import h2dLaser from '../../server/test/fixtures/h2d-laser.json';
import x2dPrinting from '../../server/test/fixtures/x2d.json';
import { buildCommand } from '../src/commands';
import { Pins, initConfig, loadConfig, parseConfig } from '../src/config';
import { allowedFile, readPlateDetails, readSlicedFile } from '../src/files';
import { planPrint } from '../src/plan';
import { readStatus } from '../src/status';
import { temporaryFolder, writeSliced } from './helpers';

const h2d = () => simFleet().find((printer) => printer.productName === 'H2D')!;
const statusOf = (printer = h2d()) => readStatus(simDocument(printer), printer.serial);

describe('settings', () => {
  const good = { printers: [{ name: 'H2D', serial: '09400A000000004', host: '192.168.1.50', accessCode: '12345678' }], printFolders: ['/prints'] };
  it('only takes printers on a private network, and never repeats an access code in an error', () => {
    expect(parseConfig(good).printers[0].name).toBe('H2D');
    for (const host of ['8.8.8.8', 'printer.local', '127.0.0.1']) expect(() => parseConfig({ ...good, printers: [{ ...good.printers[0], host }] })).toThrow(/own network/);
    try {
      parseConfig({ ...good, printers: [{ ...good.printers[0], accessCode: 'abc' }] });
      expect.unreachable();
    } catch (cause) {
      expect((cause as Error).message).toContain('accessCode');
      expect((cause as Error).message).not.toContain('abc');
    }
  });
  it('makes a file to fill in, and will not run on it unfilled or replace it', () => {
    const dir = temporaryFolder();
    initConfig(dir);
    expect(() => loadConfig(dir)).toThrow(/serial/);
    expect(() => initConfig(dir)).toThrow(/already exists/);
  });
  it.skipIf(process.platform === 'win32')('closes the settings to other accounts on the computer, however the file was made', () => {
    const mode = (file: string) => statSync(file).mode & 0o777;
    const dir = path.join(temporaryFolder(), 'settings');
    const file = initConfig(dir);
    expect([mode(dir), mode(file)]).toEqual([0o700, 0o600]);
    // As left by an editor, or copied from another computer.
    writeFileSync(file, JSON.stringify(good));
    chmodSync(file, 0o644);
    // A folder that was already there may be shared with other things, so it is left alone.
    chmodSync(dir, 0o755);
    expect(loadConfig(dir).printers).toHaveLength(1);
    expect([mode(dir), mode(file)]).toEqual([0o755, 0o600]);
    // Settings kept read-only on purpose stay that way.
    chmodSync(file, 0o400);
    loadConfig(dir);
    expect(mode(file)).toBe(0o400);
  });
  it('remembers the first certificate and refuses another', () => {
    const dir = temporaryFolder();
    expect(new Pins(dir).accept('S', 'mqtt', 'AA')).toBe(true);
    expect(new Pins(dir).accept('S', 'mqtt', 'AA')).toBe(true);
    expect(new Pins(dir).accept('S', 'mqtt', 'BB')).toBe(false);
    expect(new Pins(dir).accept('S', 'ftps', 'BB')).toBe(true);
  });
});

describe('files', () => {
  it('stay inside the print folders, links included', () => {
    const folder = temporaryFolder();
    const outside = writeSliced(temporaryFolder(), 'secret.3mf');
    const inside = writeSliced(folder, 'lid.gcode.3mf');
    symlinkSync(outside, path.join(folder, 'link.3mf'));
    mkdirSync(path.join(folder, 'folder.3mf'));
    writeFileSync(path.join(folder, 'notes.txt'), 'x');
    expect(allowedFile(inside, [folder])).toContain('lid.gcode.3mf');
    expect(allowedFile('lid.gcode.3mf', [folder])).toContain('lid.gcode.3mf');
    for (const bad of [outside, path.join(folder, 'link.3mf'), path.join(folder, 'folder.3mf'), path.join(folder, 'notes.txt'), '../secret.3mf']) {
      expect(() => allowedFile(bad, [folder])).toThrow(/print folders/);
    }
  });
  it('get a name on the printer that is safe and changes with the contents', () => {
    const folder = temporaryFolder();
    const one = readSlicedFile(writeSliced(folder, 'Lid é "v2"\r\nDELE x.gcode.3mf'));
    const two = readSlicedFile(writeSliced(folder, 'other.3mf', { filaments: [{ id: 1, type: 'ABS', color: '#ffffff' }] }));
    expect(one.remoteName).toMatch(/^[A-Za-z0-9._-]+-[0-9a-f]{8}\.gcode\.3mf$/);
    expect(one.remoteName.slice(-19)).not.toBe(two.remoteName.slice(-19));
  });
  it('must be sliced', () => {
    const folder = temporaryFolder();
    expect(() => readSlicedFile(writeSliced(folder, 'a.3mf', { gcode: false }))).toThrow(/not been sliced/);
    writeFileSync(path.join(folder, 'b.3mf'), 'not a zip');
    expect(() => readSlicedFile(path.join(folder, 'b.3mf'))).toThrow(/could not be opened/);
  });
});

describe('checking a print', () => {
  const plan = (file: Parameters<typeof writeSliced>[2], slots: Record<string, string>, status = statusOf(), plate = 1) => {
    const sliced = readSlicedFile(writeSliced(temporaryFolder(), 'lid.3mf', file));
    return planPrint(sliced, plate, slots, status, readPlateDetails(sliced, plate), ['grid']);
  };

  it('accepts a matching file, and says where each filament comes from', () => {
    const ok = plan({}, { 1: '0:0' });
    expect(ok.problems).toEqual([]);
    expect(ok.warnings).toEqual([]);
    expect(ok.summary[0]).toBe('Filament 1: the file asks for PLA #000000, 9.2 g. AMS 1 slot 1 holds PLA #000000, 55% left');
    expect(ok.start.slots).toEqual([{ feeder: 0, tray: 0 }]);
  });
  it('refuses the wrong printer, nozzle, material, slot, plate or a printer in use', () => {
    expect(plan({ printerCode: 'C12' }, { 1: '0:0' }).problems[0]).toMatch(/sliced for a P1S, and this printer is a H2D/);
    expect(plan({ nozzles: '0.8' }, { 1: '0:0' }).problems[0]).toMatch(/0.8 mm right nozzle/);
    expect(plan({}, { 1: '0:1' }).problems[0]).toMatch(/holds ABS/);
    expect(plan({}, { 1: '0:2' }).problems[0]).toMatch(/is empty/);
    expect(plan({}, { 1: '9:0' }).problems[0]).toMatch(/no AMS slot "9:0"/);
    expect(plan({ filaments: [{ id: 1, type: 'TPU', color: '#000000' }] }, {}).problems[0]).toMatch(/no loaded spool matches it/);
    expect(plan({}, { 1: '0:0', 2: '0:1' }).problems[0]).toMatch(/does not use filament 2/);
    expect(plan({}, { 1: '0:0' }, statusOf(), 4).problems[0]).toMatch(/Plate 4 is not in the file/);
    expect(plan({}, { 1: '0:0' }, statusOf({ ...h2d(), state: 'RUNNING' })).problems[0]).toMatch(/busy/);
    expect(plan({}, { 1: '0:0' }, statusOf({ ...h2d(), state: 'SOMETHING_NEW' })).problems[0]).toMatch(/busy/);
  });
  it('says what the layers hold, and refuses an infill the settings rule out', () => {
    expect(plan({}, { 1: '0:0' }).summary.slice(2)).toEqual(['Read from the layers: 2 layers, 0.4 mm tall', 'The file says: gyroid infill, 15%', 'The file says: sliced for the Textured PEI Plate']);
    expect(plan({ infill: 'grid' }, { 1: '0:0' }).problems.join()).toMatch(/uses grid infill/);
    expect(plan({ partInfill: 'grid' }, { 1: '0:0' }).problems.join()).toMatch(/uses grid infill/);
  });
  it('warns about the wrong colour and a spool that will run out, without stopping the print', () => {
    const red = plan({ filaments: [{ id: 1, type: 'PLA', color: '#ff0000' }] }, { 1: '0:0' });
    expect(red.problems).toEqual([]);
    expect(red.warnings).toEqual(['Filament 1: The file shows #ff0000, but AMS 1 slot 1 holds #000000']);
    expect(plan({ filaments: [{ id: 1, type: 'PLA', color: '#141414' }] }, { 1: '0:0' }).warnings).toEqual([]);
    const printer = h2d();
    printer.feeders[0].trays[0]!.remain = 1;
    printer.feeders[0].trays[0]!.weight = 1000;
    // Two filaments of 9.2 g each from one spool with 10 g on it: only together do they run out.
    const two = plan({ filaments: [{ id: 1, type: 'PLA', color: '#000000' }, { id: 2, type: 'PLA', color: '#000000' }] }, { 1: '0:0', 2: '0:0' }, statusOf(printer));
    expect(two.warnings).toEqual(['Filament 2: AMS 1 slot 1 has about 10 g left, and the print needs about 18.4 g from it']);
  });
  it('says so when the layers cannot be read', () => {
    expect(plan({ gcode: 'G28' }, { 1: '0:0' })).toMatchObject({ problems: [], warnings: [expect.stringMatching(/layers could not be drawn/), expect.stringMatching(/Could not tell which infill/)] });
  });
  it('warns when it cannot tell which printer the file is for', () => {
    expect(plan({ printerCode: 'ZZ9' }, { 1: '0:0' })).toMatchObject({ problems: [], warnings: [expect.stringMatching(/Could not check which printer/)] });
  });
  it('never reads a heater the printer leaves out as off, and knows an H2D has two nozzles', () => {
    const document = (print: object) => ({ print: { gcode_state: 'IDLE', ...print }, info: { module: [{ name: 'ota', product_name: 'H2D' }] } });
    const read = (print: object) => readStatus(document(print) as never, h2d().serial);
    const missing = { now: null, target: null, diameter: null };
    expect(read({ nozzle_temper: 200, nozzle_target_temper: 0, bed_temper: 50 })).toMatchObject({ bed: { now: 50, target: null }, nozzles: [{ name: 'right', ...missing }, { name: 'left', ...missing }] });
    expect(read({ device: { extruder: { info: [{ id: 0, temp: 30 }] } } }).nozzles).toMatchObject([{ name: 'right', now: 30, target: 0 }, { name: 'left', ...missing }]);
    expect(read({ device: { extruder: { info: [{ id: 0, temp: 30 }, { id: 1 }] } } }).nozzles[1]).toMatchObject({ name: 'left', ...missing });
  });
  it.each<[string, string | undefined]>([['P1S', 'C12'], ['X1 Carbon', 'BL-P001'], ['H2D Pro', 'O1E'], ['', 'ZZ9']])('will not start on a printer the start message is not for: "%s"', (productName, code) => {
    const printer = { ...h2d(), productName, modelCode: code ?? '', serial: '99900A000000004' };
    const { problems, start } = plan({ printerCode: code ?? 'X2' }, { 1: '0:0' }, statusOf(printer));
    expect(problems).toEqual([expect.stringMatching(/^This version only starts prints on: H2D, X2D\. /)]);
    // Even if something skipped the check above, the message itself cannot be made.
    expect(() => buildCommand({ kind: 'print', ...start }, '1')).toThrow(/only starts prints on: H2D, X2D/);
  });
  it('starts on an X2D as a real one describes itself, and only with a file sliced for it', () => {
    const { ams } = simDocument(h2d()).print as { ams: object };
    const recording = { ...x2dPrinting, print: { ...x2dPrinting.print, gcode_state: 'IDLE', ams } };
    const status = readStatus(recording as never, '20P00A000000005');
    const sliced = { printerCode: 'N6', nozzles: '0.4,0.4' };
    const { problems, warnings, start } = plan(sliced, { 1: '0:0' }, status);
    expect([status.model, problems, warnings]).toEqual(['X2D', [], [expect.stringMatching(/showing an error \(0501_0400_0003_0002, /)]]);
    expect(buildCommand({ kind: 'print', ...start }, '1').print).toMatchObject({ command: 'project_file' });
    expect(plan({ ...sliced, printerCode: 'O1D' }, { 1: '0:0' }, status).problems).toEqual(['The file was sliced for a H2D, and this printer is a X2D']);
    expect(plan(sliced, { 1: '0:0' }).problems).toContain('The file was sliced for a X2D, and this printer is a H2D');
  });
  it('starts on an H2D', () => {
    const { problems, start } = plan({}, { 1: '0:0' });
    expect(problems).toEqual([]);
    expect(buildCommand({ kind: 'print', ...start }, '1').print).toMatchObject({ command: 'project_file' });
  });
  it('keeps a gap for a filament number the plate does not use, and knows an AMS HT', () => {
    const { start, problems } = plan({ filaments: [{ id: 3, type: 'PA-CF', color: '#111111' }] }, { 3: '128:0' });
    expect(problems).toEqual([]);
    const { print } = buildCommand({ kind: 'print', ...start }, '7') as { print: Record<string, unknown> };
    expect(print.ams_mapping).toEqual([-1, -1, 128]);
    expect(print.ams_mapping2).toEqual([{ ams_id: 255, slot_id: 255 }, { ams_id: 255, slot_id: 255 }, { ams_id: 128, slot_id: 0 }]);
  });
  it('takes a tool reading it cannot understand as a tool fitted, and none at all as no tool', () => {
    const fitted = (device: unknown) => readStatus({ print: { device } } as never, '1').toolFitted;
    expect([{ mount: 'on' }, { mount: {} }, { mount: '' }, { mount: 1 }].map((ext_tool) => fitted({ ext_tool }))).toEqual([true, true, true, true]);
    expect([fitted({ ext_tool: { mount: 0 } }), fitted({ ext_tool: { mount: '0' } }), fitted({}), fitted(undefined)]).toEqual([false, false, false, false]);
  });
  it('will not start a 3D print on a real H2D recording with its laser fitted', () => {
    const status = readStatus(h2dLaser as never, '09400A000000004');
    expect(status.model).toBe('H2D');
    expect(status.toolFitted).toBe(true);
    // The two AMS 2 Pro units in the recording say they feed different nozzles.
    expect(status.trays.find((tray) => tray.slot === '1:0')?.nozzle).toBe('right');
    expect(status.trays.find((tray) => tray.slot === '2:0')?.nozzle).toBe('left');
    expect(plan({}, { 1: '1:0' }, status).problems.join()).toMatch(/laser or cutting tool/);
  });
});

describe('commands', () => {
  it('cannot be built with a temperature outside the limits or anything but a number', () => {
    for (const celsius of [-1, 301, 20.5, NaN, '60\nM112' as unknown as number]) expect(() => buildCommand({ kind: 'heat', heater: 'nozzle', celsius }, '1')).toThrow();
    expect(buildCommand({ kind: 'heat', heater: 'bed', celsius: 60 }, '1')).toEqual({ print: { sequence_id: '1', command: 'gcode_line', param: 'M140 S60\n' } });
  });
  it('name every nozzle when turning more than one off', () => {
    const off = (tools?: number[]) => (buildCommand({ kind: 'heat', heater: 'nozzle', celsius: 0, tools }, '1').print as { param: string }).param;
    expect(off([0, 1])).toBe('M104 T0 S0\nM104 T1 S0\n');
    expect(off()).toBe('M104 S0\n');
    for (const tools of [[2], [-1], [0.5], ['0\nM112' as unknown as number]]) expect(() => off(tools)).toThrow();
    // Which number is which nozzle is not confirmed, so numbers are only used when every nozzle is turned off.
    expect(() => buildCommand({ kind: 'heat', heater: 'nozzle', celsius: 200, tools: [1] }, '1')).toThrow();
  });
  it('point the printer at the file that was uploaded', () => {
    expect(buildCommand({ kind: 'print', model: 'H2D', remoteName: 'lid-1.gcode.3mf', title: 'lid', plate: 2, slots: [{ feeder: 1, tray: 2 }] }, '1').print).toMatchObject({
      command: 'project_file', url: 'ftp:///lid-1.gcode.3mf', param: 'Metadata/plate_2.gcode', use_ams: true, ams_mapping: [6], ams_mapping2: [{ ams_id: 1, slot_id: 2 }],
    });
  });
});
