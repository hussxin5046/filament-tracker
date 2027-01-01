import { simDocument, simFleet, type SimPrinter } from '@filament-tracker/protocol/fixtures';
import type { Command } from './commands';
import type { Config } from './config';
import type { Outcome, PrinterLink, Printers } from './printer';
import { readStatus, type Status } from './status';

/**
 * Pretend printers for `--simulate` and the tests: the same made-up fleet the bridge uses. They obey commands in the
 * simplest way that could work, which says nothing about how a real printer behaves.
 */
export class SimPrinters implements Printers {
  readonly fleet = new Map(simFleet().map((printer) => [printer.serial, printer]));
  /** Everything sent, for the tests. */
  readonly sent: Array<{ serial: string; command: Command }> = [];
  /** What each heater has been set to, in °C, where that differs from the made-up status. */
  readonly heat = new Map<string, { bed?: number; nozzles: number[] }>();
  readonly files = new Map<string, number>();

  config(printFolders: string[]): Config {
    return { printFolders, neverInfill: ['grid'], printers: [...this.fleet.values()].map((printer, index) => ({ name: printer.name, serial: printer.serial, host: `192.168.50.${11 + index}`, accessCode: '12345678' })) };
  }

  async connect({ serial }: { serial: string }): Promise<PrinterLink> {
    const printer = this.fleet.get(serial);
    if (!printer) throw new Error('No such pretend printer');
    const status = async () => this.heated(serial, readStatus(simDocument(printer), serial));
    return {
      status,
      waitFor: status,
      send: async (command) => {
        this.sent.push({ serial, command });
        return this.obey(printer, command);
      },
      close: () => undefined,
    };
  }

  async upload({ serial }: { serial: string }, remoteName: string, bytes: Buffer): Promise<'sent' | 'already_there'> {
    const key = `${serial}/${remoteName}`;
    if (this.files.get(key) === bytes.length) return 'already_there';
    this.files.set(key, bytes.length);
    return 'sent';
  }

  private heated(serial: string, status: Status): Status {
    const set = this.heat.get(serial);
    if (!set) return status;
    return {
      ...status,
      bed: status.bed && { ...status.bed, target: set.bed ?? status.bed.target },
      nozzles: status.nozzles.map((nozzle, index) => ({ ...nozzle, target: set.nozzles[index] ?? nozzle.target })),
    };
  }

  private obey(printer: SimPrinter, command: Command): Outcome {
    if (command.kind === 'pause') printer.state = 'PAUSE';
    if (command.kind === 'resume') printer.state = 'RUNNING';
    if (command.kind === 'stop') printer.state = 'FAILED';
    if (command.kind === 'heat') {
      const set = this.heat.get(printer.serial) ?? { nozzles: [] };
      if (command.heater === 'bed') set.bed = command.celsius;
      else for (const tool of command.tools ?? [0]) set.nozzles[tool] = command.celsius;
      this.heat.set(printer.serial, set);
    }
    if (command.kind === 'temperature' && command.heater !== 'chamber') {
      const set = this.heat.get(printer.serial) ?? { nozzles: [] };
      if (command.heater === 'bed') set.bed = command.celsius;
      else set.nozzles[command.extruder ?? 0] = command.celsius;
      this.heat.set(printer.serial, set);
    }
    if (command.kind === 'filament') {
      const { feeder, tray } = command.slot;
      if (printer.nozzles.length < 2) printer.trayNow = command.load ? feeder * 4 + tray : 255;
      else {
        // Every feeder serves the side its own status names.
        const side = readStatus(simDocument(printer), printer.serial).trays.find(({ slot }) => slot === `${feeder}:${tray}`)?.nozzle === 'left' ? 1 : 0;
        printer.loaded = Object.assign([...(printer.loaded ?? [])], { [side]: command.load ? (feeder << 8) | tray : undefined });
      }
    }
    if (command.kind === 'dry' || command.kind === 'stop_drying') {
      const feeder = printer.feeders.find(({ id }) => id === command.unit);
      if (!feeder) return { result: 'refused', reason: 'no such AMS' };
      feeder.dryMinutes = command.kind === 'dry' ? command.hours * 60 : 0;
      feeder.drySetting = command.kind === 'dry' ? { dry_filament: command.filament, dry_temperature: command.celsius, dry_duration: command.hours } : undefined;
    }
    if (command.kind === 'spaghetti') printer.spaghetti = command.level;
    if (command.kind === 'print') {
      this.heat.delete(printer.serial);
      if (!this.files.has(`${printer.serial}/${command.remoteName}`)) return { result: 'refused', reason: 'no such file' };
      printer.state = 'RUNNING';
      printer.job = { name: command.title, percent: 0, remainingMinutes: 100, layer: 0, totalLayers: 200 };
    }
    return { result: 'accepted' };
  }
}
