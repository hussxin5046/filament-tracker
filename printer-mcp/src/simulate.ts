import { simDocument, simFleet, type SimPrinter } from '@filament-tracker/protocol/fixtures';
import type { Command } from './commands';
import type { Config } from './config';
import type { Outcome, PrinterLink, Printers } from './printer';
import { readStatus } from './status';

/**
 * Pretend printers for `--simulate` and the tests: the same made-up fleet the bridge uses. They obey commands in the
 * simplest way that could work, which says nothing about how a real printer behaves.
 */
export class SimPrinters implements Printers {
  readonly fleet = new Map(simFleet().map((printer) => [printer.serial, printer]));
  /** Everything sent, for the tests. */
  readonly sent: Array<{ serial: string; command: Command }> = [];
  readonly files = new Map<string, number>();

  config(printFolders: string[]): Config {
    return { printFolders, neverInfill: ['grid'], printers: [...this.fleet.values()].map((printer, index) => ({ name: printer.name, serial: printer.serial, host: `192.168.50.${11 + index}`, accessCode: '12345678' })) };
  }

  async connect({ serial }: { serial: string }): Promise<PrinterLink> {
    const printer = this.fleet.get(serial);
    if (!printer) throw new Error('No such pretend printer');
    const status = async () => readStatus(simDocument(printer), serial);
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

  private obey(printer: SimPrinter, command: Command): Outcome {
    if (command.kind === 'pause') printer.state = 'PAUSE';
    if (command.kind === 'resume') printer.state = 'RUNNING';
    if (command.kind === 'stop') printer.state = 'FAILED';
    if (command.kind === 'print') {
      if (!this.files.has(`${printer.serial}/${command.remoteName}`)) return { result: 'refused', reason: 'no such file' };
      printer.state = 'RUNNING';
      printer.job = { name: command.title, percent: 0, remainingMinutes: 100, layer: 0, totalLayers: 200 };
    }
    return { result: 'accepted' };
  }
}
