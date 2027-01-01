import { serveStdio } from '@modelcontextprotocol/server/stdio';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Pins, VERSION, defaultDir, initConfig, loadConfig } from './config';
import { openInBrowser } from './preview';
import { BambuPrinters, type Printers } from './printer';
import { serverFactory } from './server';
import { real, serviceSettings, simulated, startService } from './service';
import { SimPrinters } from './simulate';
import { Wrkbench } from './wrkbench';

const HELP = `wrkbench-printer-mcp ${VERSION} (early version, tried on one X2D so far)

Lets Claude, running on this computer, control Bambu Lab printers on this network. The printers must be in
LAN Only Mode with Developer Mode on. Starting, resuming, cancelling and heating always ask you first.

  wrkbench-printer-mcp init                 make a settings file to fill in
  wrkbench-printer-mcp check                read each printer once and print what it says. Sends no commands
  wrkbench-printer-mcp                      run for Claude (Claude starts this itself)
  wrkbench-printer-mcp --simulate <folder>  the same with pretend printers, taking sliced files from <folder>
  wrkbench-printer-mcp serve                the always-on service, for Claude on any device. Made to run in Docker
  wrkbench-printer-mcp serve --simulate     the same with pretend printers

Settings are kept in ${defaultDir()} (WRKBENCH_PRINTER_MCP_DIR changes that).
`;

// While Claude is connected, standard output carries the protocol. Anything for people goes to standard error.
const tell = (text: string) => process.stderr.write(`${text}\n`);

async function check(printers: Printers, config: ReturnType<typeof loadConfig>): Promise<void> {
  for (const printer of config.printers) {
    try {
      const link = await printers.connect(printer);
      process.stdout.write(`${printer.name}: ${JSON.stringify(await link.status(), null, 2)}\n`);
      link.close();
    } catch (cause) {
      process.stdout.write(`${printer.name}: ${(cause as Error).message}\n`);
      process.exitCode = 1;
    }
  }
}

async function main(): Promise<void> {
  const [command, folder] = process.argv.slice(2);
  if (command === '--help' || command === 'help') return void process.stdout.write(HELP);
  if (command === '--version') return void process.stdout.write(`${VERSION}\n`);
  if (command === '--simulate') {
    if (!folder) throw new Error('Say which folder the sliced files are in: --simulate <folder>');
    const printers = new SimPrinters();
    serveStdio(serverFactory({ config: printers.config([folder]), printers, wrkbench: null, previewFolder: path.join(tmpdir(), 'wrkbench-previews'), openPreview: openInBrowser, openApproval: openInBrowser }), { onerror: (error) => tell(error.message) });
    return;
  }
  const dir = defaultDir();
  if (command === 'serve') {
    if (folder !== undefined && folder !== '--simulate') throw new Error(`Unknown option "${folder}". Try --help.`);
    const service = await startService(serviceSettings(process.env, dir), folder === '--simulate' ? simulated : real);
    // Without this, stopping the container waits ten seconds and then kills it.
    for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, () => void service.close().then(() => process.exit(0)));
    return void tell(`Ready${folder ? ', with pretend printers' : ''}. Add ${service.url}/mcp to Claude as a custom connector. Add sliced files at ${service.url}`);
  }
  if (command === 'init') return void process.stdout.write(`Fill in ${initConfig(dir)}\n`);
  if (command !== undefined && command !== 'check') throw new Error(`Unknown command "${command}". Try --help.`);

  const config = loadConfig(dir);
  const pins = new Pins(dir);
  const printers = new BambuPrinters((serial, service, fingerprint) => pins.accept(serial, service, fingerprint));
  if (command === 'check') return check(printers, config);
  serveStdio(serverFactory({ config, printers, wrkbench: config.wrkbench ? new Wrkbench(config.wrkbench) : null, previewFolder: path.join(dir, 'previews'), openPreview: openInBrowser, openApproval: openInBrowser }), { onerror: (error) => tell(error.message) });
}

main().catch((cause: unknown) => {
  tell((cause as Error).message);
  process.exit(1);
});
