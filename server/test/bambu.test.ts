import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { applyMergePatch, diffMergePatch, mergeDelta, touchesPaths, withoutPaths, type Doc } from '@filament-tracker/protocol';
import { simDocument, simFleet, simTray } from '@filament-tracker/protocol/fixtures';
import { formatHmsCode, readHms, readPrintError } from '@/integrations/bambu/hms';
import { statusNoteFor } from '@/integrations/amsSync';
import { bambuColour, readBambu } from '@/integrations/bambu/normalize';
import { colourDistance, compatible, traySignature } from '@/integrations/spoolMatch';

// The fixtures are synthetic (see protocol/src/fixtures.ts): these tests pin down our reading of the protocol.
const [x1c, p1s, a1, h2d] = simFleet();

describe('reading a Bambu status document', () => {
  it('reads state, progress, nozzle and model from a single-nozzle printer', () => {
    const reading = readBambu(simDocument(x1c));
    expect(reading.phase).toBe('printing');
    expect(reading.print).toMatchObject({ name: 'bracket_v3', progress: 37, layer: 112, totalLayers: 300, remainingMinutes: 94 });
    expect(reading.extruders).toEqual([{ label: 'Nozzle', temp: { current: 219, target: 220 }, nozzle: { diameter: 0.4, type: 'Hardened steel' }, active: true }]);
    expect(reading.modelName).toBe('X1 Carbon');
    expect(reading.firmware).toBe('01.09.00.00');
  });

  it('reads feeders, trays, tags and which tray is feeding', () => {
    const { feeders } = readBambu(simDocument(x1c));
    expect(feeders.map((feeder) => [feeder.key, feeder.label, feeder.kind])).toEqual([
      ['ams:0', 'AMS 1', 'ams'], ['ams:1', 'AMS 2', 'ams'], ['external:0', 'External spool', 'external'],
    ]);
    const [first, second, third, fourth] = feeders[0].trays;
    expect(first).toMatchObject({ position: 1, state: 'loaded', material: 'PLA', subType: 'PLA Basic', colour: '#000000', brand: 'Bambu Lab', remainingPercent: 82, spoolWeightGrams: 1000, active: true });
    expect(first.tagId).toMatch(/^[0-9A-F]{32}$/);
    expect(second.active).toBe(false);
    // A spool without a tag reports zeros for its ids and -1 for what is left.
    expect(third).toMatchObject({ material: 'PETG', colour: '#1f6feb', tagId: null, brand: null, remainingPercent: null, spoolWeightGrams: null });
    expect(fourth).toMatchObject({ state: 'empty', material: null });
  });

  it('tells feeder kinds apart and reads drying', () => {
    expect(readBambu(simDocument(a1)).feeders[0]).toMatchObject({ kind: 'ams_lite', label: 'AMS Lite 1' });
    const feeders = readBambu(simDocument(h2d)).feeders;
    expect(feeders.map((feeder) => feeder.kind)).toEqual(['ams_2_pro', 'ams_ht', 'external', 'external']);
    expect(feeders[1]).toMatchObject({ key: 'ams:128', label: 'AMS HT 1', humidityPercent: 9, drying: { remainingMinutes: 180 } });
    expect(feeders[1].trays).toHaveLength(1);
    expect(feeders[3].trays[0]).toMatchObject({ state: 'loaded', material: 'PLA', colour: '#ff7f00' });
  });

  it('reads both nozzles of a dual-nozzle printer', () => {
    const { extruders } = readBambu(simDocument(h2d));
    expect(extruders.map((extruder) => [extruder.label, extruder.nozzle.diameter])).toEqual([['Right nozzle', 0.4], ['Left nozzle', 0.6]]);
  });

  it('finds the nozzle in use on a dual-nozzle printer', () => {
    const doc = (state: number | undefined, right: number, left: number) => {
      const d = JSON.parse(JSON.stringify(simDocument(h2d))) as { print: { device: { extruder: { state?: number; info: Array<{ temp: number }> } } } };
      const extruder = d.print.device.extruder;
      if (state === undefined) delete extruder.state;
      else extruder.state = state;
      extruder.info[0].temp = right;
      extruder.info[1].temp = left;
      return readBambu(d as unknown as Doc).extruders.map((e) => [e.label, e.active]);
    };
    const hot = (current: number, target: number) => (target << 16) | current;
    // Bits 4-7 of the state: 0 the right nozzle, 1 the left.
    expect(doc(0x12, hot(30, 0), hot(219, 220))).toEqual([['Right nozzle', false], ['Left nozzle', true]]);
    expect(doc(0x02, hot(219, 220), hot(30, 0))).toEqual([['Right nozzle', true], ['Left nozzle', false]]);
    // No state: the nozzle heating to a target is the one in use.
    expect(doc(undefined, hot(25, 0), hot(200, 220))).toEqual([['Right nozzle', false], ['Left nozzle', true]]);
    // The state names a cold nozzle while the other heats: the temperatures win.
    expect(doc(0x02, hot(30, 0), hot(219, 220))).toEqual([['Right nozzle', false], ['Left nozzle', true]]);
    // Switching between nozzles (0xF), both cold: none.
    expect(doc(0xf2, hot(25, 0), hot(25, 0))).toEqual([['Right nozzle', false], ['Left nozzle', false]]);
  });

  it('formats error codes the way the printer shows them, with their meaning and the right page', () => {
    expect(formatHmsCode(0x07008011, 0x00020002)).toBe('0700_8011_0002_0002');
    // Seen on a real P1P: the fourth slot's feeder motor. Its page is shared with the other slots, so the link
    // comes from the table, never from the code.
    expect(readHms(0x07002300, 0x00020012, 'P1P')).toEqual({
      kind: 'hms', code: '0700_2300_0002_0012', severity: 'error',
      message: 'AMS A slot 4 feeder unit motor is stalled, cannot rotate the spool.',
      url: 'https://wiki.bambulab.com/en/h2/troubleshooting/hmscode/0700_2000_0002_0012',
    });
    // A model with wording of its own gets it; others get the default.
    expect(readHms(0x03000200, 0x00010001, 'H2D')?.message).toMatch(/right nozzle/);
    expect(readHms(0x03000200, 0x00010001, 'P1S')?.message).not.toMatch(/right nozzle/);
    // A number the maker has published nothing about is left out (an X2D sits on this one while fine)...
    expect(readHms(0x05000100, 0x0002000b, 'X2D')).toBeNull();
    expect(readBambu({ print: { gcode_state: 'RUNNING', hms: [{ attr: 0x05000100, code: 0x0002000b }] } }).errors).toEqual([]);
    // ...unless it is fatal, which shows as a bare number pointing at the maker's index.
    expect(readHms(0x7fff0000, 0x00010001, 'P1S')).toMatchObject({ message: null, severity: 'fatal', url: 'https://wiki.bambulab.com/en/hms/home' });
    const reading = readBambu(simDocument(a1));
    expect(reading.phase).toBe('failed');
    expect(reading.errors).toHaveLength(1);
    expect(reading.errors[0]).toMatchObject({ kind: 'hms', code: '0700_2000_0002_0002', severity: 'error' });
  });

  it('does not let hidden codes use up the limit on the health list', () => {
    const hidden = Array.from({ length: 20 }, () => ({ attr: 0x05000100, code: 0x0002000b }));
    const { errors } = readBambu({ print: { gcode_state: 'IDLE', hms: [...hidden, { attr: 0x07002300, code: 0x00020012 }] } });
    expect(errors.map((error) => error.code)).toEqual(['0700_2300_0002_0012']);
  });

  it('does not call a cancelled print an error, and drops numbers that mean nothing', () => {
    expect(readPrintError(50348044, 'P1S')).toMatchObject({ code: '0300_400C', severity: 'info', message: 'The task was canceled.' });
    expect(readPrintError(0, 'P1S')).toBeNull();
    expect(readPrintError(0x7fffffff, 'P1S')).toBeNull();
    expect(readBambu({ print: { gcode_state: 'FAILED', print_error: 50348044, hms: [{ attr: 0, code: 0 }] } }).errors.map((e) => e.severity)).toEqual(['info']);
  });

  it('clears the health list on an empty list and leaves it alone when a report does not mention it', () => {
    const withError = { print: { gcode_state: 'IDLE', hms: [{ attr: 0x07002300, code: 0x00020012 }] } };
    expect(readBambu(mergeDelta(withError, { print: { mc_percent: 3 } }) as Doc).errors).toHaveLength(1);
    expect(readBambu(mergeDelta(withError, { print: { hms: [] } }) as Doc).errors).toHaveLength(0);
  });

  it('survives documents that are missing, partial or the wrong shape', () => {
    expect(readBambu({}).phase).toBe('unknown');
    expect(readBambu({ print: { ams: 'nope', hms: {}, vt_tray: 4, device: [] } }).feeders).toEqual([]);
    expect(readBambu({ print: { gcode_state: 'SOMETHING_NEW' } }).phase).toBe('unknown');
    expect(bambuColour('FF6A13FF')).toBe('#ff6a13');
    expect(bambuColour('nonsense')).toBeNull();
  });

  it('idle printer with an external spool', () => {
    const reading = readBambu(simDocument(p1s));
    // Seen on real P1 and A1 printers: they have no chamber sensor and report a constant instead.
    expect(reading.chamber).toBeNull();
    expect(readBambu(simDocument(x1c)).chamber).toEqual({ current: 31, target: null });
    expect(reading.phase).toBe('idle');
    expect(reading.print).toBeNull();
    expect(reading.feeders.at(-1)?.trays[0]).toMatchObject({ material: 'TPU', state: 'loaded' });
  });
});

describe('merging and replicating documents', () => {
  it('folds a partial update for one tray into the full document', () => {
    const full = simDocument(p1s);
    const merged = mergeDelta(full, { print: { ams: { ams: [{ id: '0', tray: [simTray(2, { type: 'ABS', color: 'aa0000' })] }] } } }) as Doc;
    const trays = readBambu(merged).feeders[0].trays;
    expect(trays[2]).toMatchObject({ material: 'ABS', colour: '#aa0000' });
    expect(trays[0]).toMatchObject({ material: 'PETG', remainingPercent: 15 });
  });

  it('an element carrying only its id empties that place', () => {
    const merged = mergeDelta(simDocument(p1s), { print: { ams: { ams: [{ id: '0', tray: [{ id: '0' }] }] } } }) as Doc;
    expect(readBambu(merged).feeders[0].trays[0].state).toBe('empty');
  });

  it('a patch turns one document into the next, exactly', () => {
    const before = simDocument(x1c);
    const after = mergeDelta(before, { print: { mc_percent: 38, ams: { ams: [{ id: '1', tray: [{ id: '0' }] }] } } }) as Doc;
    const patch = diffMergePatch(before, after);
    expect(applyMergePatch(before, patch)).toEqual(after);
    expect(diffMergePatch(after, after)).toBeUndefined();
    expect(touchesPaths(patch, ['print.ams'])).toBe(true);
    expect(touchesPaths(diffMergePatch(before, mergeDelta(before, { print: { mc_percent: 40 } })), ['print.ams'])).toBe(false);
  });

  it('ignored paths never reach the server', () => {
    expect(withoutPaths({ print: { sequence_id: '9', mc_percent: 1 } }, ['print.sequence_id'])).toEqual({ print: { mc_percent: 1 } });
  });

  it('refuses to write through prototype keys', () => {
    applyMergePatch({}, JSON.parse('{"__proto__":{"polluted":true}}'));
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });
});

describe('matching spools', () => {
  const tray = { state: 'loaded' as const, material: 'PLA', subType: 'PLA Basic', colour: '#000000', tagId: null };
  it('a signature ignores how much is left and changes with the spool', () => {
    expect(traySignature(tray)).toBe(traySignature({ ...tray }));
    expect(traySignature({ ...tray, colour: '#ffffff' })).not.toBe(traySignature(tray));
    expect(traySignature({ ...tray, state: 'empty' })).toBe('empty');
  });
  it('needs the same material and a close colour, and a tag settles it', () => {
    expect(compatible({ material: 'pla', colour: '#0a0a0a', tagId: null }, tray)).toBe(true);
    expect(compatible({ material: 'PETG', colour: '#000000', tagId: null }, tray)).toBe(false);
    expect(compatible({ material: 'PLA', colour: '#ffffff', tagId: null }, tray)).toBe(false);
    expect(compatible({ material: 'PLA', colour: null, tagId: null }, tray)).toBe(true);
    expect(compatible({ material: 'PLA', colour: '#000000', tagId: 'AA' }, { ...tray, tagId: 'BB' })).toBe(false);
    expect(compatible({ material: 'PETG', colour: '#ffffff', tagId: 'AA' }, { ...tray, tagId: 'AA' })).toBe(true);
    expect(colourDistance('#000000', '#000000')).toBe(0);
  });
});

describe('a real X2D (recorded, see test/fixtures/x2d.json)', () => {
  const doc = JSON.parse(readFileSync(new URL('./fixtures/x2d.json', import.meta.url), 'utf8')) as Doc;

  it('reads the speed, each fan and where it can move', () => {
    const fan = (name: string, percent: number) => ({ fan: name, percent, adjustable: true });
    expect(readBambu(doc).adjust).toEqual({ speed: 'standard', light: null, fans: [fan('part', 0), fan('aux', 40), fan('aux2', 40), fan('exhaust', 60)], spaghetti: null, vertical: 'bed', homed: { x: true, y: true, z: true }, heats: { nozzle: 300, bed: 110, chamber: 60 } });
  });
  const reading = readBambu(doc);

  it('knows how it moves from its link when the printer leaves its model out', () => {
    const { info: _info, ...silent } = doc;
    expect(readBambu(silent, { serial: 'SN0000000000000', modelName: 'X2D' })).toMatchObject({ modelName: 'X2D', adjust: { vertical: 'bed', heats: { chamber: 60 } } });
  });

  it('reads the model, state, both nozzles, bed and chamber', () => {
    expect(reading).toMatchObject({ modelName: 'X2D', phase: 'printing', bed: { current: 55, target: 55 }, chamber: { current: 25, target: null } });
    expect(reading.print).toMatchObject({ name: 'sample_print', totalLayers: 100, remainingMinutes: 30 });
    // Its state, 274 (0x112), says two nozzles with the left one in use.
    expect(reading.extruders).toEqual([
      { label: 'Right nozzle', temp: { current: 25, target: 0 }, nozzle: { diameter: 0.4, type: 'Hardened steel' }, active: false },
      { label: 'Left nozzle', temp: { current: 25, target: 0 }, nozzle: { diameter: 0.4, type: 'Hardened steel, high flow' }, active: true },
    ]);
  });

  it('reads an AMS 2 Pro, an AMS HT and both outside holders', () => {
    expect(reading.feeders.map((feeder) => [feeder.key, feeder.label, feeder.humidityPercent])).toEqual([
      ['ams:0', 'AMS 2 Pro 1', 34], ['ams:128', 'AMS HT 1', 37], ['external:0', 'External spool 1', null], ['external:1', 'External spool 2', null],
    ]);
    const [abs, , , tagged] = reading.feeders[0].trays;
    expect(abs).toMatchObject({ material: 'ABS-GF', colour: '#161616', tagId: null, remainingPercent: null });
    expect(tagged).toMatchObject({ material: 'PLA', subType: 'PLA Basic', brand: 'Bambu Lab', remainingPercent: 5 });
    // A spool without a tag reports "0 left", which is not a reading.
    expect(reading.feeders[2].trays[0]).toMatchObject({ material: 'TPU', remainingPercent: null, nozzleTemp: [200, 240], diameter: 1.75 });
    expect(reading.feeders[3].trays[0].state).toBe('empty');
  });

  it('reads a drying cycle as a real AMS HT reported one', () => {
    // From a recording made while the AMS HT was drying: twelve hours set, 716 minutes left.
    const drying = JSON.parse(JSON.stringify(doc)) as { print: { ams: { ams: Array<Record<string, unknown>> } } };
    Object.assign(drying.print.ams.ams[1], { dry_time: 716, dry_setting: { dry_duration: 12, dry_filament: 'PETG', dry_temperature: 65 }, temp: '64.9', humidity_raw: '23' });
    const feeders = readBambu(drying as unknown as Doc).feeders;
    expect(feeders[1]).toMatchObject({ temperature: 64.9, humidityPercent: 23, drying: { remainingMinutes: 716, targetTemp: 65, filament: 'PETG' } });
    expect(statusNoteFor(feeders[1])).toBe('Drying PETG at 65 °C, about 11 h 56 min left');
    // The unit that is not drying sends zero and "not set".
    expect(feeders[0].drying).toBeNull();
    expect(statusNoteFor(feeders[0])).toBe('');
    expect(feeders[1].dryer).toMatchObject({ kind: 'ams_ht', active: true });
  });

  it('never offers to dry an AMS the print is using, or one the printer has no power for', () => {
    const printing = JSON.parse(JSON.stringify(doc)) as { print: { gcode_state: string; mapping?: number[]; ams: { ams: Array<Record<string, unknown>> } } };
    printing.print.gcode_state = 'RUNNING';
    const dryers = (print: object) => readBambu({ ...printing, print: { ...printing.print, ...print } } as unknown as Doc).feeders.map(({ dryer }) => dryer);
    const blocked = (mapping?: number[]) => dryers({ mapping })[1]?.blocked;
    expect(blocked([0xffff, 128 << 8])).toContain('in use');
    expect(blocked([1])).toBeNull();
    expect(blocked()).toContain('in use');
    // The recording's own reason, once nothing is printing.
    expect(dryers({ gcode_state: 'FINISH' })[0]).toEqual({ kind: 'ams_2_pro', active: false, blocked: expect.stringContaining('power adapter') });
  });

  it('gives its health messages in words', () => {
    expect(reading.errors[0]).toMatchObject({ code: '0501_0400_0003_0002', severity: 'warning', message: 'Threaded rods need lubrication now.' });
  });
});

describe('a real H2D running a laser job (recorded, see test/fixtures/h2d-laser.json)', () => {
  const doc = JSON.parse(readFileSync(new URL('./fixtures/h2d-laser.json', import.meta.url), 'utf8')) as Doc;
  const reading = readBambu(doc);

  it('reads it as laser work in progress, with the laser named as the tool fitted', () => {
    expect(reading).toMatchObject({ modelName: 'H2D', phase: 'printing', tool: 'Laser 40W' });
    // Its state, 32770 (0x8002), says two nozzles with the right one in use.
    expect(reading.extruders.map((e) => [e.label, e.active])).toEqual([['Right nozzle', true], ['Left nozzle', false]]);
    expect(reading.print).toMatchObject({ name: 'sample_laser_job', kind: 'laser', progress: 19, totalLayers: null, remainingMinutes: 5 });
  });

  it('still reads its feeders: two AMS 2 Pro and an AMS HT', () => {
    expect(reading.feeders.filter((feeder) => feeder.kind !== 'external').map((feeder) => feeder.label)).toEqual(['AMS 2 Pro 2', 'AMS 2 Pro 3', 'AMS HT 1']);
  });

  it('does not show the printer\'s own routines as jobs', () => {
    // Just before the laser job the recording shows "laser_mount.gcode", a routine the printer runs by itself.
    const routine = JSON.parse(JSON.stringify(doc)) as { print: Record<string, unknown> };
    Object.assign(routine.print, { print_type: 'system', subtask_name: 'laser_mount.gcode', gcode_file: '/usr/etc/print/O1D/laser_mount.gcode', gcode_state: 'RUNNING' });
    const during = readBambu(routine as unknown as Doc);
    expect(during.phase).toBe('printing');
    expect(during.print).toBeNull();
  });

  it('an ordinary print is still a print, with no tool fitted', () => {
    const x2d = readBambu(JSON.parse(readFileSync(new URL('./fixtures/x2d.json', import.meta.url), 'utf8')) as Doc);
    expect(x2d.print?.kind).toBe('print');
    expect(x2d.tool).toBeNull();
  });
});
