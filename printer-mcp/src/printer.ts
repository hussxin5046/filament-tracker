import { randomBytes } from 'node:crypto';
import { Readable } from 'node:stream';
import tls from 'node:tls';
import { Client as FtpClient } from 'basic-ftp';
import mqtt, { type MqttClient } from 'mqtt';
import { mergeDelta, type Doc } from '@filament-tracker/protocol';
import { buildCommand, type Command } from './commands';
import type { PrinterConfig } from './config';
import { readStatus, type Status } from './status';

/**
 * One conversation with one printer: connect, ask for its full status, perhaps send a command, hang up.
 * Nothing is kept open or remembered between tool calls, so every decision is made on what the printer says now.
 */

/** What the printer did with a command. `unknown` is a real answer: it must never be reported as success. */
export type Outcome = { result: 'accepted' } | { result: 'refused'; reason: string } | { result: 'unknown' };

export interface PrinterLink {
  status(): Promise<Status>;
  send(command: Command): Promise<Outcome>;
  /** Wait for the status to satisfy a test; the last status either way. */
  waitFor(test: (status: Status) => boolean, ms: number): Promise<Status>;
  close(): void;
}

export interface Printers {
  connect(printer: PrinterConfig): Promise<PrinterLink>;
  /** Put a file on the printer. Does nothing when a file of that name and size is already there. Fails once `cancel` is aborted. */
  upload(printer: PrinterConfig, remoteName: string, bytes: Buffer, cancel?: AbortSignal): Promise<'sent' | 'already_there'>;
}

/** Whether this certificate may be trusted for this printer's service. See Pins. */
export type AcceptCertificate = (serial: string, service: string, fingerprint: string) => boolean;

export interface Timing {
  mqttPort: number;
  ftpPort: number;
  statusMs: number;
  replyMs: number;
}

const DEFAULTS: Timing = { mqttPort: 8883, ftpPort: 990, statusMs: 12_000, replyMs: 8_000 };
const NOT_THE_PRINTER = 'A different device answers at this address than before, so nothing was sent to it. If you replaced or reset the printer, delete certificates.json next to the settings file';

const obj = (value: unknown): Doc => (typeof value === 'object' && value !== null ? (value as Doc) : {});

/** Does this message carry everything, rather than the few fields that just changed? */
const isFullStatus = (print: Doc) => ['gcode_state', 'ams', 'bed_temper'].every((key) => key in print);

class BambuLink implements PrinterLink {
  private doc: Doc = {};
  private readonly watchers = new Set<(message: Doc) => void>();
  private complete = false;
  private down = false;
  private sequence = 20_000 + Math.floor(Math.random() * 1_000_000);

  constructor(private readonly client: MqttClient, private readonly printer: PrinterConfig, private readonly timing: Timing) {
    client.on('message', (_topic, payload) => {
      let message: Doc;
      try {
        message = obj(JSON.parse(payload.toString('utf8')));
      } catch {
        return;
      }
      const print = obj(message.print);
      if (print.command === 'push_status') {
        this.doc = mergeDelta(this.doc, { print }, 'id') as Doc;
        if (isFullStatus(print)) this.complete = true;
      } else if (obj(message.info).command === 'get_version') this.doc = mergeDelta(this.doc, { info: obj(message.info) }, 'id') as Doc;
      for (const watcher of [...this.watchers]) watcher(message);
    });
    client.on('close', () => {
      this.down = true;
      for (const watcher of [...this.watchers]) watcher({});
    });
  }

  /** Resolves with the first value a check gives, or null when time runs out or the connection drops. */
  private watch<T>(check: (message: Doc) => T | null, ms: number): Promise<T | null> {
    return new Promise((resolve) => {
      const finish = (value: T | null) => {
        clearTimeout(timer);
        this.watchers.delete(watcher);
        resolve(value);
      };
      const watcher = (message: Doc) => {
        const value = check(message);
        if (value !== null || this.down) finish(value);
      };
      const timer = setTimeout(() => finish(null), ms);
      this.watchers.add(watcher);
      watcher({});
    });
  }

  async begin(): Promise<void> {
    const topic = `device/${this.printer.serial}`;
    const ask = (body: Doc) => this.client.publish(`${topic}/request`, JSON.stringify(body), { qos: 1 });
    // The version list says which model this is, so both are waited for. Nothing else is: the library never settles
    // a request the printer hung up on, and this wait ends with the connection or after statusMs, whatever happens.
    let refused = false;
    const ready = this.watch(() => (refused || (this.complete && this.doc.info) ? true : null), this.timing.statusMs);
    this.client.subscribe(`${topic}/report`, { qos: 0 }, (error) => {
      if (error) {
        refused = true;
        for (const watcher of [...this.watchers]) watcher({});
      }
      if (error || this.down) return;
      ask({ info: { sequence_id: '0', command: 'get_version' } });
      ask({ pushing: { sequence_id: '0', command: 'pushall', version: 1, push_target: 1 } });
    });
    await ready;
    if (this.down) throw new Error('The printer closed the connection');
    if (refused) throw new Error('The printer would not let this program read its status');
    if (!this.complete) throw new Error('Something answers at that address but does not report as this printer. Check the serial number');
  }

  async status(): Promise<Status> {
    if (this.down) throw new Error('The connection to the printer dropped');
    return readStatus(this.doc, this.printer.serial);
  }

  async waitFor(test: (status: Status) => boolean, ms: number): Promise<Status> {
    await this.watch(() => (test(readStatus(this.doc, this.printer.serial)) ? true : null), ms);
    return readStatus(this.doc, this.printer.serial);
  }

  async send(command: Command): Promise<Outcome> {
    if (this.down) return { result: 'refused', reason: 'the connection dropped before it was sent' };
    const sequenceId = String((this.sequence += 1));
    const message = buildCommand(command, sequenceId);
    const [group] = Object.keys(message);
    const reply = this.watch((incoming): Outcome | null => {
      const answer = obj(incoming[group]);
      if (String(answer.sequence_id) !== sequenceId || answer.result === undefined) return null;
      if (/^success$/i.test(String(answer.result))) return { result: 'accepted' };
      return { result: 'refused', reason: String(answer.reason ?? answer.err_code ?? answer.result).slice(0, 200) };
    }, this.timing.replyMs);
    // Not waited for: if the connection drops now the command may or may not have arrived, which is "unknown".
    this.client.publish(`device/${this.printer.serial}/request`, JSON.stringify(message), { qos: 1 });
    return (await reply) ?? { result: 'unknown' };
  }

  close(): void {
    this.client.end(true);
  }
}

export class BambuPrinters implements Printers {
  private readonly timing: Timing;

  constructor(private readonly accept: AcceptCertificate, timing: Partial<Timing> = {}) {
    this.timing = { ...DEFAULTS, ...timing };
  }

  /** The printer signs its own certificate, so it is recognised by fingerprint instead, before any code is sent. */
  private check(printer: PrinterConfig, service: string, socket: tls.TLSSocket): void {
    const fingerprint = socket.getPeerCertificate().fingerprint256;
    if (fingerprint && this.accept(printer.serial, service, fingerprint)) return;
    socket.destroy();
    throw new Error(NOT_THE_PRINTER);
  }

  private secureSocket(printer: PrinterConfig): Promise<tls.TLSSocket> {
    return new Promise((resolve, reject) => {
      const unreachable = () => reject(new Error(`Could not reach ${printer.name} at its address. Is it on, and on this network?`));
      const socket = tls.connect({ host: printer.host, port: this.timing.mqttPort, servername: printer.serial, rejectUnauthorized: false, timeout: 10_000 }, () => {
        socket.setTimeout(0);
        socket.off('error', unreachable);
        try {
          this.check(printer, 'mqtt', socket);
          resolve(socket);
        } catch (cause) {
          reject(cause as Error);
        }
      });
      socket.once('timeout', () => socket.destroy(new Error('timeout')));
      socket.on('error', unreachable);
    });
  }

  async connect(printer: PrinterConfig): Promise<PrinterLink> {
    const socket = await this.secureSocket(printer);
    // The very connection whose certificate was just checked is the one the access code goes down.
    const client = new mqtt.MqttClient(() => socket, {
      username: 'bblp', password: printer.accessCode, clientId: `wrkbench-mcp-${randomBytes(6).toString('hex')}`,
      protocolVersion: 4, keepalive: 30, connectTimeout: 10_000, reconnectPeriod: 0,
    });
    const link = new BambuLink(client, printer, this.timing);
    try {
      await new Promise<void>((resolve, reject) => {
        client.once('connect', () => resolve());
        client.on('error', (error) => reject(/not authorized|bad user ?name/i.test(error.message) ? new Error('The printer refused the access code') : new Error('The printer closed the connection')));
        client.once('close', () => reject(new Error('The printer closed the connection')));
      });
      await link.begin();
      return link;
    } catch (cause) {
      link.close();
      throw cause;
    }
  }

  async upload(printer: PrinterConfig, remoteName: string, bytes: Buffer, cancel?: AbortSignal): Promise<'sent' | 'already_there'> {
    const ftp = new FtpClient(30_000);
    // Closing the connection is what stops a copy. Part of the file may stay on the printer; the next copy replaces it.
    const stop = () => ftp.close();
    cancel?.addEventListener('abort', stop, { once: true });
    try {
      cancel?.throwIfAborted();
      await ftp.connectImplicitTLS(printer.host, this.timing.ftpPort, { rejectUnauthorized: false });
      this.check(printer, 'ftps', ftp.ftp.socket as tls.TLSSocket);
      await ftp.login('bblp', printer.accessCode);
      await ftp.useDefaultSettings();
      const target = `/${remoteName}`;
      const size = () => ftp.size(target).catch(() => null);
      if ((await size()) === bytes.length) return 'already_there';
      // The file goes over a second connection. It must be the same printer: either it carries on the first one's
      // encryption, which nobody else can, or it shows the same certificate.
      const known = (ftp.ftp.socket as tls.TLSSocket).getPeerCertificate().fingerprint256;
      const open = ftp.prepareTransfer;
      ftp.prepareTransfer = async (context) => {
        const reply = await open(context);
        const data = context.dataSocket as tls.TLSSocket;
        data.once('secureConnect', () => {
          if (!data.isSessionReused() && data.getPeerCertificate().fingerprint256 !== known) data.destroy(new Error(NOT_THE_PRINTER));
        });
        return reply;
      };
      await ftp.uploadFrom(Readable.from(bytes, { objectMode: false }), target);
      const arrived = await size();
      if (arrived !== null && arrived !== bytes.length) throw new Error('only part of it arrived');
      return 'sent';
    } catch (cause) {
      if (cancel?.aborted) throw new Error('The copy was called off');
      const message = (cause as Error).message;
      if (message.includes(NOT_THE_PRINTER)) throw new Error(NOT_THE_PRINTER);
      throw new Error(`The file could not be put on ${printer.name}: ${message.slice(0, 200)}`);
    } finally {
      cancel?.removeEventListener('abort', stop);
      ftp.close();
    }
  }
}
