import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { z } from 'zod';
import { checkServer } from '../../bridge/src/config';
import { privateHost } from '../../bridge/src/safety';

/**
 * What this program knows: the printers it may command, the folders it may take sliced files from, and
 * (optionally) a Wrkbench account to read stock and the queue with.
 *
 * It holds access codes and a password, so the file is kept readable by its owner only, and nothing in it is ever
 * put in a tool's answer. That keeps out other accounts on the computer. It does not keep out other programs run by
 * the same person, including commands Claude runs for them.
 */

export const VERSION = '0.4.0';

const printer = z.object({
  name: z.string().trim().min(1).max(60),
  serial: z.string().trim().regex(/^[A-Za-z0-9]{8,32}$/, 'a serial number is letters and digits only'),
  host: z.string().refine(privateHost, 'must be an address on your own network, such as 192.168.1.50'),
  accessCode: z.string().trim().min(4).max(64),
});

const configFile = z.object({
  printers: z.array(printer).min(1, 'add at least one printer').max(20)
    .refine((list) => new Set(list.map((entry) => entry.name.toLowerCase())).size === list.length, 'every printer needs its own name'),
  /** Folders sliced files may be taken from. Nothing outside them can be read or sent. */
  printFolders: z.array(z.string().refine((folder) => path.isAbsolute(folder), 'write the folder out in full')).min(1),
  /** Infill patterns a print must never use, by the slicer's name for them, such as "grid". */
  neverInfill: z.array(z.string().trim().toLowerCase()).default([]),
  wrkbench: z.object({ server: z.string().transform(checkServer), email: z.string().min(3), password: z.string().min(1) }).optional(),
});

export type PrinterConfig = z.infer<typeof printer>;
export type Config = z.infer<typeof configFile>;

export function defaultDir(): string {
  if (process.env.WRKBENCH_PRINTER_MCP_DIR) return process.env.WRKBENCH_PRINTER_MCP_DIR;
  const base = process.env.XDG_CONFIG_HOME ?? (process.platform === 'win32' ? (process.env.APPDATA ?? homedir()) : path.join(homedir(), '.config'));
  return path.join(base, 'wrkbench-printer-mcp');
}

export function writePrivate(file: string, value: unknown): void {
  const temporary = `${file}.tmp`;
  writeFileSync(temporary, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
  renameSync(temporary, file);
  try {
    chmodSync(file, 0o600);
  } catch {
    /* not every filesystem has permissions */
  }
}

/** Settings copied or edited by hand may have been left open to other accounts. Windows has no such setting to check. */
function closeToOthers(file: string): void {
  if (process.platform === 'win32') return;
  const mode = statSync(file).mode & 0o777;
  if (!(mode & 0o077)) return;
  try {
    chmodSync(file, mode & 0o700);
  } catch {
    console.error(`Other accounts on this computer can open ${file}, which holds your access codes, and its permissions could not be changed.`);
  }
}

export function parseConfig(raw: unknown): Config {
  const parsed = configFile.safeParse(raw);
  if (parsed.success) return parsed.data;
  // Says where the mistake is, never what was typed there: it may be an access code.
  throw new Error(`The settings file needs fixing: ${parsed.error.issues.map((issue) => `${issue.path.join('.') || 'file'}: ${issue.message}`).join('; ')}`);
}

/** @param printFolder used in place of the folders in the file, by the always-on service, which has one of its own */
export function loadConfig(dir: string, printFolder?: string): Config {
  const file = path.join(dir, 'config.json');
  if (!existsSync(file)) throw new Error(`There are no settings yet. Run the "init" command, then fill in ${file}`);
  closeToOthers(file);
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    throw new Error(`${file} is not valid JSON`);
  }
  return parseConfig(printFolder && typeof raw === 'object' ? { ...raw, printFolders: [printFolder] } : raw);
}

/** A settings file to fill in. Never replaces one that is there. */
export function initConfig(dir: string, printFolder = path.join(homedir(), 'Prints')): string {
  const file = path.join(dir, 'config.json');
  if (existsSync(file)) throw new Error(`${file} already exists`);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  writePrivate(file, {
    printers: [{ name: 'H2D', serial: 'YOUR-SERIAL', host: '192.168.1.50', accessCode: 'YOUR-CODE' }],
    printFolders: [printFolder],
    neverInfill: ['grid'],
  });
  return file;
}

/** Each printer's certificate, remembered the first time it is seen, so its access code is never given to another device. */
export class Pins {
  private readonly file: string;
  private data: Record<string, string>;

  constructor(private readonly dir: string) {
    this.file = path.join(dir, 'certificates.json');
    this.data = existsSync(this.file) ? (JSON.parse(readFileSync(this.file, 'utf8')) as Record<string, string>) : {};
  }

  /** True when this certificate is the one seen before at this printer's service, or the first one seen. */
  accept(serial: string, service: string, fingerprint: string): boolean {
    const key = `${serial}:${service}`;
    if (this.data[key]) return this.data[key] === fingerprint;
    this.data[key] = fingerprint;
    mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    writePrivate(this.file, this.data);
    return true;
  }
}
