import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import tls from 'node:tls';
import mqttPacket from 'mqtt-packet';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { simDocument, simFleet } from '@filament-tracker/protocol/fixtures';
import { BambuPrinters, type AcceptCertificate } from '../src/printer';
import { temporaryFolder } from './helpers';

/**
 * The real network code against a pretend printer on this computer: encrypted MQTT, and FTP inside TLS. It checks
 * that we speak those protocols properly; whether a real printer agrees is still to be seen.
 */

const printer = { name: 'H2D', serial: '09400A000000004', host: '127.0.0.1', accessCode: '12345678' };
let secure: { key: Buffer; cert: Buffer };
const servers: tls.Server[] = [];
const listen = async (server: tls.Server) => {
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return (server.address() as AddressInfo).port;
};

interface Behaviour {
  /** What to answer a command with; null to stay silent. */
  reply?: (print: Record<string, unknown>) => Record<string, unknown> | null;
  /** Hang up when first asked something, as a printer losing its Wi-Fi does. */
  hangsUp?: boolean;
  /** Another device answers on the connection the file goes over. */
  swappedData?: boolean;
}
interface FakePrinter {
  received: Array<Record<string, Record<string, unknown>>>;
  passwords: string[];
  files: Map<string, Buffer>;
  ports: { mqttPort: number; ftpPort: number };
}

async function fakePrinter({ reply = () => ({ result: 'success' }), hangsUp, swappedData }: Behaviour = {}): Promise<FakePrinter> {
  const fake: Omit<FakePrinter, 'ports'> = { received: [], passwords: [], files: new Map() };
  const document = simDocument(simFleet().find((candidate) => candidate.serial === printer.serial)!);

  const mqttServer = tls.createServer(secure, (socket) => {
    const parser = mqttPacket.parser({ protocolVersion: 4 });
    const send = (packet: mqttPacket.Packet) => socket.write(mqttPacket.generate(packet));
    const report = (body: unknown) => send({ cmd: 'publish', topic: `device/${printer.serial}/report`, payload: JSON.stringify(body), qos: 0, dup: false, retain: false });
    socket.on('error', () => undefined);
    socket.on('data', (data) => parser.parse(data));
    parser.on('packet', (packet) => {
      if (packet.cmd === 'connect') {
        fake.passwords.push(String(packet.password));
        send({ cmd: 'connack', returnCode: String(packet.password) === printer.accessCode ? 0 : 5, sessionPresent: false });
      } else if (packet.cmd === 'subscribe') send({ cmd: 'suback', messageId: packet.messageId, granted: [0] });
      else if (packet.cmd === 'publish' && hangsUp) socket.destroy();
      else if (packet.cmd === 'publish') {
        send({ cmd: 'puback', messageId: packet.messageId });
        const body = JSON.parse(String(packet.payload)) as Record<string, Record<string, unknown>>;
        const [group] = Object.keys(body);
        if (group === 'info') report({ info: document.info });
        else if (group === 'pushing') report({ print: document.print });
        else {
          fake.received.push(body);
          // Another app's command is announced to everyone. It must not be taken for the answer to ours.
          report({ [group]: { ...body[group], sequence_id: '1', result: 'fail' } });
          const answer = reply(body[group]);
          if (answer) report({ [group]: { ...body[group], ...answer } });
          if (body.print?.command === 'project_file' && answer?.result === 'success') report({ print: { command: 'push_status', gcode_state: 'PREPARE' } });
        }
      }
    });
  });

  const ftpServer = tls.createServer(secure, (socket) => {
    let data: { server: tls.Server; socket: Promise<tls.TLSSocket> } | null = null;
    const say = (line: string) => socket.write(`${line}\r\n`);
    socket.on('error', () => undefined);
    say('220 ready');
    let buffered = '';
    socket.on('data', (chunk) => {
      buffered += chunk.toString();
      const lines = buffered.split('\r\n');
      buffered = lines.pop()!;
      for (const line of lines) void handle(line);
    });
    const handle = async (line: string) => {
      const [verb, ...rest] = line.split(' ');
      const argument = rest.join(' ');
      if (verb === 'USER') say('331 password');
      else if (verb === 'PASS') {
        fake.passwords.push(argument);
        say(argument === printer.accessCode ? '230 in' : '530 no');
      } else if (verb === 'FEAT') say('211 none');
      else if (verb === 'SIZE') say(fake.files.has(argument) ? `213 ${fake.files.get(argument)!.length}` : '550 no such file');
      else if (verb === 'EPSV') {
        const server = tls.createServer(swappedData ? certificate('someone-else') : secure);
        const port = await listen(server);
        data = { server, socket: new Promise((resolve) => server.once('secureConnection', resolve)) };
        say(`229 Entering Extended Passive Mode (|||${port}|)`);
      } else if (verb === 'STOR') {
        say('150 go');
        const incoming = await data!.socket;
        const chunks: Buffer[] = [];
        try {
          for await (const chunk of incoming) chunks.push(chunk as Buffer);
        } catch {
          // The copy was cut off. Like a real server, keep what arrived.
          fake.files.set(argument, Buffer.concat(chunks));
          return;
        }
        fake.files.set(argument, Buffer.concat(chunks));
        data!.server.close();
        say('226 done');
      } else say('200 ok');
    };
  });
  return { ...fake, ports: { mqttPort: await listen(mqttServer), ftpPort: await listen(ftpServer) } };
}

const certificate = (name: string) => {
  const dir = temporaryFolder();
  execFileSync('openssl', ['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes', '-days', '2', '-subj', `/CN=${name}`, '-keyout', path.join(dir, 'key.pem'), '-out', path.join(dir, 'cert.pem')], { stdio: 'ignore' });
  return { key: readFileSync(path.join(dir, 'key.pem')), cert: readFileSync(path.join(dir, 'cert.pem')) };
};

const talk = (fake: FakePrinter, accept: AcceptCertificate = () => true) => new BambuPrinters(accept, { ...fake.ports, statusMs: 3000, replyMs: 400 });

let hasOpenssl = true;
try {
  execFileSync('openssl', ['version'], { stdio: 'ignore' });
} catch {
  hasOpenssl = false;
}

describe.skipIf(!hasOpenssl)('talking to a printer', () => {
  beforeAll(() => {
    secure = certificate('pretend');
  });
  afterAll(() => servers.forEach((server) => server.close()));

  it('reads the status, starts a print and sees it begin', async () => {
    const fake = await fakePrinter();
    const link = await talk(fake).connect(printer);
    expect(await link.status()).toMatchObject({ model: 'H2D', state: 'FINISH', free: true });
    const outcome = await link.send({ kind: 'print', model: 'H2D', remoteName: 'lid.gcode.3mf', title: 'lid', plate: 1, slots: [{ feeder: 0, tray: 0 }] });
    expect(outcome).toEqual({ result: 'accepted' });
    expect((await link.waitFor((status) => !status.free, 1000)).state).toBe('PREPARE');
    link.close();
    expect(fake.received).toHaveLength(1);
    expect(fake.received[0].print).toMatchObject({ command: 'project_file', url: 'ftp:///lid.gcode.3mf' });
  });

  it('reports a refusal, and does not call silence a success', async () => {
    const refusing = await talk(await fakePrinter({ reply: () => ({ result: 'fail', reason: 'verify failed' }) })).connect(printer);
    expect(await refusing.send({ kind: 'pause' })).toEqual({ result: 'refused', reason: 'verify failed' });
    refusing.close();
    const silent = await talk(await fakePrinter({ reply: () => null })).connect(printer);
    expect(await silent.send({ kind: 'light', on: true })).toEqual({ result: 'unknown' });
    silent.close();
  });

  it('REV-01: gives up at once when the printer hangs up as it is first asked something', async () => {
    const started = Date.now();
    await expect(talk(await fakePrinter({ hangsUp: true })).connect(printer)).rejects.toThrow('closed the connection');
    expect(Date.now() - started).toBeLessThan(2000);
  });

  it('REV-05: sends no file when another device answers on the second connection', async () => {
    const fake = await fakePrinter({ swappedData: true });
    await expect(talk(fake).upload(printer, 'lid.gcode.3mf', Buffer.alloc(50_000, 1))).rejects.toThrow('A different device');
    expect(fake.files.get('/lid.gcode.3mf')?.length ?? 0).toBe(0);
  });

  it('copies a file across once', async () => {
    const fake = await fakePrinter();
    const bytes = Buffer.alloc(300_000, 7);
    expect(await talk(fake).upload(printer, 'lid.gcode.3mf', bytes)).toBe('sent');
    expect(fake.files.get('/lid.gcode.3mf')?.equals(bytes)).toBe(true);
    expect(await talk(fake).upload(printer, 'lid.gcode.3mf', bytes)).toBe('already_there');
  });

  it('stops copying when told to, and says so', async () => {
    const fake = await fakePrinter();
    const cancel = new AbortController();
    const copied = talk(fake).upload(printer, 'big.gcode.3mf', Buffer.alloc(64_000_000, 7), cancel.signal);
    setTimeout(() => cancel.abort(), 30);
    await expect(copied).rejects.toThrow(/called off/);
    expect(fake.files.get('/big.gcode.3mf')?.length ?? 0).toBeLessThan(64_000_000);
    await expect(talk(fake).upload(printer, 'a.gcode.3mf', Buffer.from('x'), cancel.signal)).rejects.toThrow(/called off/);
    expect(fake.files.has('/a.gcode.3mf')).toBe(false);
  });

  it('never gives the access code to a device with another certificate', async () => {
    const fake = await fakePrinter();
    await expect(talk(fake, () => false).connect(printer)).rejects.toThrow(/different device/);
    await expect(talk(fake, () => false).upload(printer, 'a.3mf', Buffer.from('x'))).rejects.toThrow(/different device/);
    expect(fake.passwords).toEqual([]);
  });

  it('says so when the access code or the address is wrong', async () => {
    const fake = await fakePrinter();
    await expect(talk(fake).connect({ ...printer, accessCode: 'wrong' })).rejects.toThrow(/refused the access code/);
    await expect(new BambuPrinters(() => true, { mqttPort: 1 }).connect(printer)).rejects.toThrow(/Could not reach/);
  });
});
