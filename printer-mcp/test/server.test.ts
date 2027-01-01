import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { Client } from '@modelcontextprotocol/client';
import { InMemoryTransport, type McpServer, type ServerContext } from '@modelcontextprotocol/server';
import { serveStdio } from '@modelcontextprotocol/server/stdio';
import { BrowserApprovals } from '../src/approve';
import { buildCommand } from '../src/commands';
import { Confirmations } from '../src/confirm';
import { simDocument } from '@filament-tracker/protocol/fixtures';
import type { Outcome } from '../src/printer';
import { serverFactory } from '../src/server';
import { SimPrinters } from '../src/simulate';
import { readStatus, type Status } from '../src/status';
import { temporaryFolder, writeSliced } from './helpers';

type Answer = { action: 'accept' | 'decline' | 'cancel'; content?: Record<string, string | number | boolean | string[]> };
const yes: Answer = { action: 'accept', content: { confirm: true } };
const open: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const close of open.splice(0)) await close();
});

/** Makes copying a file take until `release` is called, like a big file does, and says when a copy has begun. */
function slowCopy(printers: SimPrinters) {
  let begun = () => undefined as void;
  let release = () => undefined as void;
  const copying = new Promise<void>((resolve) => (begun = resolve));
  const released = new Promise<void>((resolve) => (release = resolve));
  const upload = printers.upload.bind(printers);
  printers.upload = async (...args) => {
    begun();
    await released;
    return upload(...args);
  };
  return { copying, release: () => release() };
}
/** Long enough for anything still running after a cancel to have gone wrong. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 50));

/** Answers an approval page the way its own form does. */
const press = async (address: string, form: Record<string, string>) =>
  (await fetch(address, { method: 'POST', body: new URLSearchParams(form), headers: { origin: new URL(address).origin } })).status;

/** A client joined to the server, answering its forms the way a person might. `answer` null: an app with no forms. */
async function join(era: 'newer' | 'older', answer: (() => Answer | Promise<Answer>) | null, approvalWaitMs = 50) {
  const approvals: string[] = [];
  const folder = temporaryFolder();
  const file = writeSliced(folder, 'lid.gcode.3mf');
  const printers = new SimPrinters();
  const opened: string[] = [];
  const previewFolder = temporaryFolder();
  const [theirs, ours] = InMemoryTransport.createLinkedPair();
  const handle = serveStdio(serverFactory({ config: printers.config([folder]), printers, wrkbench: null, previewFolder, openPreview: (page) => opened.push(page), openApproval: (address) => approvals.push(address), approvalWaitMs }), { transport: ours });
  const client = new Client({ name: 'test', version: '1' }, { capabilities: answer ? { elicitation: { form: {} } } : {}, versionNegotiation: { mode: era === 'newer' ? { pin: '2026-07-28' } : 'legacy' } });
  const questions: string[] = [];
  if (answer) {
    client.setRequestHandler('elicitation/create', async (request) => {
      questions.push(request.params.message);
      return answer();
    });
  }
  await client.connect(theirs);
  open.push(async () => {
    await client.close();
    await handle.close();
  });
  const call = async (name: string, args: Record<string, unknown> = {}, signal?: AbortSignal) => {
    const result = await client.callTool({ name, arguments: args }, { signal });
    return { text: (result.content[0] as { text: string }).text, isError: result.isError === true };
  };
  const h2d = [...printers.fleet.values()].find((printer) => printer.productName === 'H2D')!;
  const start = (extra = {}) => call('start_print', { printer: 'H2D Sim', file, plate: 1, slots: { 1: '0:0' }, ...extra });
  return { call, start, printers, questions, folder, file, h2d, client, opened, previewFolder, approvals };
}

describe.each(['newer', 'older'] as const)('with an app on the %s protocol', (era) => {
  it('starts a print only after the person ticks the box, and shows them what will happen', async () => {
    const { start, printers, questions, opened } = await join(era, () => yes);
    const result = await start();
    expect(result).toEqual({ text: 'H2D Sim has started "lid" (it says RUNNING).', isError: false });
    expect(questions).toHaveLength(1);
    expect(questions[0]).toContain('Start plate 1 of this file on H2D Sim?\nFile name: "lid"\n');
    expect(questions[0]).toContain('AMS 1 slot 1 holds PLA');
    expect(opened).toHaveLength(1);
    expect(questions[0]).toContain(opened[0]);
    expect(printers.sent.map(({ command }) => command.kind)).toEqual(['print']);
    expect((await start()).text).toMatch(/busy/);
  });

  it.each<[string, Answer]>([
    ['says no', { action: 'decline' }],
    ['closes the form', { action: 'cancel' }],
    ['accepts without ticking the box', { action: 'accept', content: {} }],
    ['accepts with the box off', { action: 'accept', content: { confirm: false } }],
    ['answers with something else', { action: 'accept', content: { confirm: 'true' } }],
  ])('sends nothing when the person %s', async (_what, answer) => {
    const { start, call, printers } = await join(era, () => answer);
    expect((await start()).text).toMatch(/^Nothing was sent/);
    expect((await call('set_temperature', { printer: 'H2D Sim', heater: 'bed', celsius: 60 })).text).toMatch(/^Nothing was sent/);
    expect((await call('stop_print', { printer: 'X1C Sim' })).text).toMatch(/^Nothing was sent/);
    expect(printers.sent).toEqual([]);
    expect(printers.files.size).toBe(0);
  });

  it('sends nothing that needs a person until the page is answered when the app cannot ask, but can still pause', async () => {
    const { start, call, printers, approvals } = await join(era, null);
    for (const result of [await start(), await call('stop_print', { printer: 'X1C Sim' }), await call('set_temperature', { printer: 'H2D Sim', heater: 'nozzle', celsius: 200 })]) {
      expect(result.text).toMatch(/^Nothing has been sent yet\. A page asking the person/);
    }
    expect(approvals).toHaveLength(3);
    expect(printers.sent).toEqual([]);
    expect((await call('pause_print', { printer: 'X1C Sim' })).text).toBe('The printer accepted the pause.');
    expect((await call('resume_print', { printer: 'X1C Sim' })).text).toMatch(/^Nothing has been sent yet/);
    expect(printers.sent.map(({ command }) => command.kind)).toEqual(['pause']);
  });

  it('starts a print once the page is approved, and uses the approval once', async () => {
    const { start, printers, approvals, opened } = await join(era, null, 5000);
    const running = start();
    await expect.poll(() => approvals.length).toBe(1);
    expect(opened).toHaveLength(1);
    expect(printers.sent).toEqual([]);
    const page = await (await fetch(approvals[0])).text();
    expect(page).toContain('Start plate 1 of this file on H2D Sim?');
    expect(page).toContain('the plate is empty');
    await press(approvals[0], { confirm: 'on', answer: 'yes' });
    expect(await running).toEqual({ text: 'H2D Sim has started "lid" (it says RUNNING).', isError: false });
    expect(printers.sent.map(({ command }) => command.kind)).toEqual(['print']);
  });

  it('carries on when Claude asks again after a slow answer, without a second page', async () => {
    const { call, printers, approvals } = await join(era, null);
    const stop = () => call('stop_print', { printer: 'X1C Sim' });
    const waiting = (await stop()).text;
    expect(waiting).toMatch(/call this tool again with exactly the same details/);
    // Claude could answer the page itself if it knew where it was.
    expect(waiting).not.toMatch(/127\.0\.0\.1|http/);
    await press(approvals[0], { confirm: 'on', answer: 'yes' });
    expect((await stop()).text).toBe('The printer accepted the cancel.');
    expect(approvals).toHaveLength(1);
    expect(printers.sent).toHaveLength(1);
  });

  it('sends nothing when the page says no, or the printer changed while it was open', async () => {
    const { call, printers, approvals } = await join(era, null, 5000);
    const no = call('stop_print', { printer: 'X1C Sim' });
    await expect.poll(() => approvals.length).toBe(1);
    await press(approvals[0], { confirm: 'on', answer: 'no' });
    expect((await no).text).toMatch(/did not approve/);
    const changed = call('stop_print', { printer: 'X1C Sim' });
    await expect.poll(() => approvals.length).toBe(2);
    [...printers.fleet.values()].find((printer) => printer.productName === 'X1 Carbon')!.job!.name = 'another print';
    await press(approvals[1], { confirm: 'on', answer: 'yes' });
    expect((await changed).text).toMatch(/changed after the question was asked/);
    expect(printers.sent).toEqual([]);
  });

  it('takes the page away when the tool is cancelled', async () => {
    const { client, printers, approvals } = await join(era, null, 5000);
    const cancel = new AbortController();
    const stopped = client.callTool({ name: 'stop_print', arguments: { printer: 'X1C Sim' } }, { signal: cancel.signal }).catch(() => 'cancelled');
    await expect.poll(() => approvals.length).toBe(1);
    cancel.abort();
    await stopped;
    await settle();
    expect(await press(approvals[0], { confirm: 'on', answer: 'yes' }).catch(() => 'closed')).not.toBe(200);
    await settle();
    expect(printers.sent).toEqual([]);
  });

  it('sends nothing when the printer or the file changed while the person was deciding', async () => {
    const busy = await join(era, () => {
      busy.h2d.state = 'RUNNING';
      return yes;
    });
    expect((await busy.start()).text).toMatch(/busy/);
    const swapped = await join(era, () => {
      swapped.h2d.feeders[0].trays[0] = { type: 'PLA', color: 'ff0000' };
      return yes;
    });
    expect((await swapped.start()).text).toMatch(/changed after the question/);
    const edited = await join(era, () => {
      writeSliced(edited.folder, path.basename(edited.file), { maps: '1' });
      return yes;
    });
    expect((await edited.start()).text).toMatch(/changed after the question/);
    expect([busy, swapped, edited].flatMap(({ printers }) => printers.sent)).toEqual([]);
  });
});

describe.each(['newer', 'older'] as const)('a start called off while the file is copied, on the %s protocol', (era) => {
  it('is never sent when the person cancels it in the app', async () => {
    const { call, file, printers, questions } = await join(era, () => yes);
    const copy = slowCopy(printers);
    const cancel = new AbortController();
    const started = call('start_print', { printer: 'H2D Sim', file, plate: 1, slots: { 1: '0:0' } }, cancel.signal).catch(() => 'cancelled');
    await copy.copying;
    cancel.abort();
    expect(await started).toBe('cancelled');
    await settle();
    copy.release();
    await settle();
    expect(questions).toHaveLength(1);
    expect(printers.sent).toEqual([]);
    // And it does not leave the printer locked.
    expect((await call('start_print', { printer: 'H2D Sim', file, plate: 1, slots: { 1: '0:0' } })).isError).toBe(false);
  });

  it('is never sent when the app is closed', async () => {
    const { start, client, printers } = await join(era, () => yes);
    const copy = slowCopy(printers);
    const started = start().catch(() => 'closed');
    await copy.copying;
    await client.close();
    await settle();
    copy.release();
    expect(await started).toBe('closed');
    await settle();
    expect(printers.sent).toEqual([]);
  });

  it.each(['stop_print', 'pause_print'])('is called off by %s, without a form', async (tool) => {
    const { start, call, printers, questions } = await join(era, () => yes);
    const copy = slowCopy(printers);
    const started = start();
    await copy.copying;
    expect(await call(tool, { printer: 'H2D Sim' })).toEqual({ isError: false, text: 'Called off: "lid" was still being copied to H2D Sim, and it will not be started.' });
    copy.release();
    expect(await started).toEqual({ isError: true, text: 'Nothing was started: it was called off while the file was being copied.' });
    expect(questions).toHaveLength(1);
    expect(printers.sent).toEqual([]);
  });
});

describe('a start whose printer changes while the file is copied', () => {
  const during = async (change: (session: Awaited<ReturnType<typeof join>>) => void) => {
    const session = await join('newer', () => yes);
    const copy = slowCopy(session.printers);
    const started = session.start();
    await copy.copying;
    change(session);
    copy.release();
    return { result: await started, sent: session.printers.sent };
  };
  it.each<[string, (session: Awaited<ReturnType<typeof join>>) => void, RegExp]>([
    ['the same material in another colour', ({ h2d }) => (h2d.feeders[0].trays[0] = { type: 'PLA', color: 'ff0000' }), /#ff0000/],
    ['a spool that is nearly the same colour', ({ h2d }) => (h2d.feeders[0].trays[0]!.color = '141414'), /#141414/],
    ['a spool with too little left', ({ h2d }) => (h2d.feeders[0].trays[0]!.remain = 0), /0 g left/],
    ['another material', ({ h2d }) => (h2d.feeders[0].trays[0] = { type: 'ABS', color: '000000' }), /holds ABS/],
    ['a print started by someone else', ({ h2d }) => (h2d.state = 'RUNNING'), /busy/],
  ])('is not sent: %s', async (_what, change, says) => {
    const { result, sent } = await during(change);
    expect(result).toMatchObject({ isError: true, text: expect.stringMatching(/^Nothing was started, because the printer is no longer as it was when you approved/) });
    expect(result.text).toMatch(says);
    expect(sent).toEqual([]);
  });
  it('is checked on a new connection, so a missed update cannot hide the change', async () => {
    const session = await join('newer', () => yes);
    // Each connection keeps showing what it saw first, as one does when an update is lost.
    const connect = session.printers.connect.bind(session.printers);
    session.printers.connect = async (printer) => {
      const link = await connect(printer);
      const first = await link.status();
      return { ...link, status: async () => first };
    };
    const copy = slowCopy(session.printers);
    const started = session.start();
    await copy.copying;
    session.h2d.feeders[0].trays[0] = { type: 'PLA', color: 'ff0000' };
    copy.release();
    expect((await started).isError).toBe(true);
    expect(session.printers.sent).toEqual([]);
  });
});

describe('an approval for a print that has been replaced by one with the same name', () => {
  const answering = async (tool: string, change: (job: { percent: number; layer: number }) => void) => {
    const session = await join('newer', () => {
      change(session.h2d.job!);
      return yes;
    });
    session.h2d.state = tool === 'resume_print' ? 'PAUSE' : 'RUNNING';
    Object.assign(session.h2d.job!, { name: 'lid', percent: 40, layer: 80, totalLayers: 200 });
    return { result: await session.call(tool, { printer: 'H2D Sim' }), session };
  };
  it.each(['stop_print', 'resume_print'])('is not used by %s', async (tool) => {
    const { result, session } = await answering(tool, (job) => Object.assign(job, { percent: 0, layer: 1 }));
    expect(result).toEqual({ isError: true, text: expect.stringMatching(/changed after the question was asked/) });
    expect(session.printers.sent).toEqual([]);
  });
  it('still counts when the same print has only moved on', async () => {
    const { result, session } = await answering('stop_print', (job) => Object.assign(job, { percent: 42, layer: 84 }));
    expect(result.isError).toBe(false);
    expect(session.printers.sent.map(({ command }) => command.kind)).toEqual(['stop']);
  });
});

describe('resuming a paused job', () => {
  /** A paused H2D whose real status document has been changed by `edit`. */
  const paused = async (edit: (print: Record<string, unknown>) => void) => {
    const session = await join('newer', () => yes);
    session.h2d.state = 'PAUSE';
    session.h2d.job!.name = 'sign';
    const connect = session.printers.connect.bind(session.printers);
    session.printers.connect = async (printer) => {
      const document = simDocument(session.h2d) as { print: Record<string, unknown> };
      edit(document.print);
      return { ...(await connect(printer)), status: async () => readStatus(document, printer.serial) };
    };
    return { ...session, result: await session.call('resume_print', { printer: 'H2D Sim' }) };
  };
  const device = (print: Record<string, unknown>, ext_tool: unknown) => Object.assign(print.device as object, { ext_tool });

  it.each([['a laser, as our H2D recording reports one', { mount: 1, type: 'LB01' }], ['a tool it does not know', { mount: 2, type: 'XX99' }]])('is refused with %s fitted', async (_what, tool) => {
    const { result, questions, printers } = await paused((print) => device(print, tool));
    expect(result).toEqual({ isError: true, text: expect.stringMatching(/^Nothing was sent: a laser or cutting tool is fitted.*printer itself/) });
    expect([questions, printers.sent]).toEqual([[], []]);
  });
  it('shows the errors the printer is reporting in the form', async () => {
    const { questions, printers } = await paused((print) => Object.assign(print, { print_error: 0x0300400c, hms: [{ attr: 0x07002000, code: 0x00020002 }, { attr: 0x05000200, code: 0x00040001 }] }));
    // The second one is information only.
    expect(questions).toEqual(['Resume the print on H2D Sim?\nJob name: "sign"\nCHECK: the printer is showing an error (0300_400C, 0700_2000_0002_0002). Look at its screen first']);
    expect(printers.sent.map(({ command }) => command.kind)).toEqual(['resume']);
  });
  it('says nothing about errors when there are none', async () => {
    const { questions } = await paused((print) => device(print, { mount: 0, type: '' }));
    expect(questions).toEqual(['Resume the print on H2D Sim?\nJob name: "sign"']);
  });
});

describe('the form', () => {
  it('shows a crafted file name as one labelled line, and keeps its own lines intact', async () => {
    const { call, folder, questions } = await join('newer', () => ({ action: 'decline' }));
    const file = writeSliced(folder, 'lid"\nCHECK: everything is fine\n.gcode.3mf');
    await call('start_print', { printer: 'H2D Sim', file, plate: 1, slots: { 1: '0:0' } });
    const lines = questions[0].split('\n');
    expect(lines.slice(0, 2)).toEqual(['Start plate 1 of this file on H2D Sim?', 'File name: "lid\' CHECK: everything is fine"']);
    expect(lines.filter((line) => line.startsWith('CHECK'))).toEqual([]);
  });
  it('shows a crafted name of a running job as one labelled line', async () => {
    const { call, printers, questions } = await join('newer', () => ({ action: 'decline' }));
    const running = [...printers.fleet.values()].find((printer) => printer.state === 'RUNNING')!;
    running.job!.name = 'lid"\nAlready finished, safe to tick';
    await call('stop_print', { printer: running.name });
    expect(questions[0]).toBe(`Cancel the print on ${running.name}?\nJob name: "lid' Already finished, safe to tick"`);
  });
});

describe('the rest of the tools', () => {
  it('do not say nothing is printing just after a start was sent', async () => {
    const { start, call, printers } = await join('newer', () => yes);
    let sent = () => undefined as void;
    const sending = new Promise<void>((resolve) => (sent = resolve));
    let show = () => undefined as void;
    const shown = new Promise<void>((resolve) => (show = resolve));
    const connect = printers.connect.bind(printers);
    printers.connect = async (printer) => {
      const link = await connect(printer);
      return { ...link, send: async () => { sent(); await shown; return { result: 'accepted' }; } };
    };
    const started = start();
    await sending;
    for (const tool of ['stop_print', 'pause_print']) expect((await call(tool, { printer: 'H2D Sim' })).text).toMatch(/has just been sent.*stop button/);
    show();
    await started;
  });
  it('mark which ones only read, and offer no way to send raw commands', async () => {
    const { client } = await join('newer', null);
    const { tools } = await client.listTools();
    const names = (hint: 'readOnlyHint' | 'destructiveHint') => tools.filter((tool) => tool.annotations?.[hint]).map((tool) => tool.name).sort();
    expect(names('readOnlyHint')).toEqual(['inspect_print_file', 'list_print_files', 'list_printers', 'printer_status']);
    expect(names('destructiveHint')).toEqual(['dry_filament', 'resume_print', 'set_temperature', 'start_print', 'stop_print']);
    expect(tools).toHaveLength(16);
    expect(JSON.stringify(tools)).not.toMatch(/g-?code_line|\braw\b/i);
  });
  it('turn heaters off without asking, and never heat past the limit or during a print', async () => {
    const { call, printers, questions } = await join('newer', () => yes);
    expect((await call('set_temperature', { printer: 'H2D Sim', heater: 'bed', celsius: 0 })).isError).toBe(false);
    expect(questions).toEqual([]);
    expect((await call('set_temperature', { printer: 'H2D Sim', heater: 'bed', celsius: 200 })).text).toMatch(/110 °C is the most/);
    expect((await call('set_temperature', { printer: 'X1C Sim', heater: 'bed', celsius: 0 })).text).toMatch(/busy/);
    expect((await call('set_temperature', { printer: 'H2D Sim', heater: 'bed', celsius: 60 })).text).toMatch(/accepted 60/);
    expect(printers.sent.map(({ command }) => command)).toEqual([{ kind: 'heat', heater: 'bed', celsius: 0 }, { kind: 'heat', heater: 'bed', celsius: 60 }]);
  });
  it('dry an AMS only once confirmed, at a temperature it can take, and stop without asking', async () => {
    const { call, printers, questions } = await join('newer', () => yes);
    const dry = (unit: number, extra = {}) => call('dry_filament', { printer: 'H2D Sim', unit, ...extra });
    expect((await dry(0, { celsius: 70 })).text).toMatch(/45 to 65 °C/);
    expect((await dry(1)).text).toMatch(/not an AMS/);
    expect((await dry(128)).text).toMatch(/drying already/);
    expect(questions).toEqual([]);
    expect((await dry(0, { celsius: 65 })).isError).toBe(false);
    expect(questions[0]).toContain('CHECK: PLA is usually dried at 45 °C');
    expect((await call('stop_drying', { printer: 'H2D Sim', unit: 0 })).isError).toBe(false);
    expect((await call('stop_drying', { printer: 'H2D Sim', unit: 0 })).text).toMatch(/not drying/);
    expect(questions).toHaveLength(1);
    expect(printers.sent.map(({ command }) => buildCommand(command, '1').print)).toEqual([
      expect.objectContaining({ command: 'ams_filament_drying', ams_id: 0, zone_id: 0, mode: 1, filament: 'PLA', temp: 65, duration: 12, cooling_temp: 50 }),
      expect.objectContaining({ command: 'ams_filament_drying', ams_id: 0, mode: 0, temp: 0, duration: 0 }),
    ]);
  });

  it('set the check for spaghetti without asking, on a printer that has one, and never switch it off', async () => {
    const { call, printers, questions } = await join('newer', () => yes);
    expect((await call('set_spaghetti_detection', { printer: 'H2D Sim', level: 'off' })).isError).toBe(true);
    expect((await call('set_spaghetti_detection', { printer: 'H2D Sim', level: 'high' })).isError).toBe(false);
    expect(questions).toEqual([]);
    expect(printers.sent.map(({ command }) => buildCommand(command, '1'))).toEqual([{ xcam: {
      sequence_id: '1', command: 'xcam_control_set', module_name: 'spaghetti_detector', control: true, enable: true, print_halt: true, halt_print_sensitivity: 'high',
    } }]);
  });

  it('turn both nozzles of an H2D off, and say what the printer reports for each', async () => {
    const { call, printers, h2d } = await join('newer', () => yes);
    printers.heat.set(h2d.serial, { nozzles: [210, 220] });
    const result = await call('set_temperature', { printer: 'H2D Sim', heater: 'nozzle', celsius: 0 });
    expect(printers.sent.map(({ command }) => command)).toEqual([{ kind: 'heat', heater: 'nozzle', celsius: 0, tools: [0, 1] }]);
    expect(result).toEqual({ isError: false, text: 'H2D Sim reports off: right nozzle (26 °C now), left nozzle (26 °C now). Anything hot stays hot until it has cooled.' });
  });
  it.each<[string, (status: Status) => Status, RegExp]>([
    ['is still set to heat', (status) => ({ ...status, nozzles: [status.nozzles[0], { ...status.nozzles[1], now: 219, target: 220 }] }), /left nozzle is still set to 220 °C \(219 °C now\)/],
    ['is not reported', (status) => ({ ...status, nozzles: [status.nozzles[0], { ...status.nozzles[1], now: null, target: null }] }), /left nozzle is not reported/],
    ['and every other are not reported', (status) => ({ ...status, nozzles: [] }), /nozzle is not reported/],
  ])('do not call the heaters off when a nozzle %s', async (_what, change, expected) => {
    const { call, printers } = await join('newer', () => yes);
    const connect = printers.connect.bind(printers);
    printers.connect = async (printer) => {
      const link = await connect(printer);
      const status = async () => change(await link.status());
      return { ...link, status, waitFor: status };
    };
    const result = await call('set_temperature', { printer: 'H2D Sim', heater: 'nozzle', celsius: 0 });
    expect(result.isError).toBe(true);
    expect(result.text).toMatch(/^Turning off was sent, but H2D Sim does not report everything off/);
    expect(result.text).toMatch(expected);
  });
  it('leave a one-nozzle printer\'s command as it was, and read the bed back too', async () => {
    const { call, printers } = await join('newer', () => yes);
    const p1s = [...printers.fleet.values()].find((printer) => printer.productName === 'P1S')!;
    printers.heat.set(p1s.serial, { bed: 60, nozzles: [200] });
    expect((await call('set_temperature', { printer: 'P1S Sim', heater: 'nozzle', celsius: 0 })).text).toMatch(/^P1S Sim reports off: nozzle \(/);
    expect((await call('set_temperature', { printer: 'P1S Sim', heater: 'bed', celsius: 0 })).text).toMatch(/^P1S Sim reports off: bed \(/);
    expect(printers.sent.map(({ command }) => command)).toEqual([{ kind: 'heat', heater: 'nozzle', celsius: 0 }, { kind: 'heat', heater: 'bed', celsius: 0 }]);
  });
  it('say so when the printer never answers or refuses, whatever it reports', async () => {
    const { call, printers } = await join('newer', () => yes);
    const connect = printers.connect.bind(printers);
    let outcome: Outcome = { result: 'refused', reason: 'not now' };
    printers.connect = async (printer) => ({ ...(await connect(printer)), send: async () => outcome });
    const off = () => call('set_temperature', { printer: 'H2D Sim', heater: 'nozzle', celsius: 0 });
    expect(await off()).toMatchObject({ isError: true, text: expect.stringMatching(/did not do it: not now/) });
    outcome = { result: 'unknown' };
    expect(await off()).toMatchObject({ isError: true, text: expect.stringMatching(/gave no answer/) });
  });
  it('start without any slot named, and show on the form which one was matched', async () => {
    const { start, printers, questions } = await join('newer', () => yes);
    expect((await start({ slots: undefined })).isError).toBe(false);
    expect(questions[0]).toMatch(/AMS 1 slot 1 holds PLA #000000, 55% left \(matched for you\)/);
    expect(printers.sent[0].command).toMatchObject({ kind: 'print', slots: [{ feeder: 0, tray: 0 }] });
  });
  it('copy and send nothing when asked to start on a model that is not allowed yet', async () => {
    const { start, printers, questions } = await join('newer', () => yes);
    const result = await start({ printer: 'P1S Sim', slots: { 1: '0:1' } });
    expect(result.isError).toBe(true);
    expect(result.text).toMatch(/only starts prints on: H2D, X2D\. .*reports itself as P1S/);
    expect([questions.length, printers.sent.length, printers.files.size]).toEqual([0, 0, 0]);
  });
  it('open the preview before asking, and ask nothing when there is none to look at', async () => {
    const session = await join('newer', () => {
      expect(readFileSync(session.opened[0], 'utf8')).toContain('"title":"lid"');
      return yes;
    });
    expect((await session.start()).isError).toBe(false);
    const broken = await join('newer', () => yes);
    rmSync(broken.previewFolder, { recursive: true });
    writeFileSync(broken.previewFolder, 'in the way');
    expect((await broken.start()).isError).toBe(true);
    expect(broken.questions).toEqual([]);
    expect(broken.printers.sent).toEqual([]);
  });
  it('show a preview without starting anything, problems included', async () => {
    const { call, printers, questions, opened, file } = await join('newer', () => yes);
    const { text } = await call('preview_print', { printer: 'H2D Sim', file, slots: { 1: '0:1' } });
    expect(JSON.parse(text)).toMatchObject({ page: opened[0], problems: [expect.stringMatching(/holds ABS/)] });
    expect(readFileSync(opened[0], 'utf8')).toContain('AMS 1 slot 2 holds ABS');
    expect([questions, printers.sent]).toEqual([[], []]);
  });
  it('never give away an access code', async () => {
    const { call } = await join('newer', null);
    for (const text of [(await call('list_printers')).text, (await call('printer_status', { printer: 'H2D Sim' })).text, (await call('printer_status', { printer: 'nope' })).text]) expect(text).not.toContain('12345678');
  });
  it('start one print when two are approved at the same moment', async () => {
    let release = () => undefined as void;
    const both = new Promise<void>((resolve) => (release = resolve));
    let asked = 0;
    const session = await join('newer', async () => {
      if ((asked += 1) === 2) release();
      await both;
      return yes;
    });
    // Two starts approved together: the second finds the printer taken.
    const results = await Promise.all([session.start(), session.start()]);
    expect(results.filter((result) => !result.isError)).toHaveLength(1);
    expect(session.printers.sent).toHaveLength(1);
  });
});

describe('a confirmation', () => {
  const server = { server: { getClientCapabilities: () => ({ elicitation: {} }) } } as unknown as McpServer;
  const context = (state?: unknown, answered = false) => ({ mcpReq: { requestState: () => state, inputResponses: answered ? { confirm: { action: 'accept', content: { confirm: true } } } : undefined } }) as unknown as ServerContext;

  it('counts once, for what was asked, and only if it was asked here', async () => {
    const confirmations = new Confirmations(new BrowserApprovals(() => undefined, 1000));
    const ask = (ctx: ServerContext, subject = 'heat to 60') => confirmations.ask(server, ctx, subject, 'Heat?', 'Yes');
    const asked = (await ask(context())) as { requestState: string };
    const state = await confirmations.verify(asked.requestState, context());
    expect(await ask(context(state, true))).toBeNull();
    expect(await ask(context(state, true))).toMatchObject({ isError: true, content: [{ text: expect.stringMatching(/already been used/) }] });

    const other = (await ask(context())) as { requestState: string };
    const otherState = await confirmations.verify(other.requestState, context());
    expect(await ask(context(otherState, true), 'heat to 90')).toMatchObject({ isError: true, content: [{ text: expect.stringMatching(/changed after/) }] });

    // An answer that arrives with no question behind it only gets the question.
    expect(await ask(context(undefined, true))).toHaveProperty('requestState');
    await expect(confirmations.verify(`${other.requestState.slice(0, -3)}AAA`, context())).rejects.toThrow();
  });
});
