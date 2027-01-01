import { createHash, randomUUID } from 'node:crypto';
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync, writeSync } from 'node:fs';
import path from 'node:path';
import { slicedFileSummary, type ControlFileRequest, type FileRefusal, type FileReply, type SlicedFileSummary } from '@filament-tracker/protocol';
import { pickEntries } from '../../bridge/src/jobFile';
import { NAME_REFUSED, keptName, listFiles, readSlicedFile } from './files';

/**
 * The service's sliced files as Wrkbench sees them: a list with a short summary of each, and files added in pieces.
 *
 * Wrkbench never holds a file. Each piece it passes on is written down before it is answered, and the answer says how
 * much has arrived, so a piece sent twice or a dropped connection does no harm. Nothing here deletes or replaces a
 * file, or sends one to a printer.
 */

/** All sliced files together. Adding through Wrkbench stops here, so that it cannot fill the disk. */
const MAX_TOTAL = 5 * 1024 ** 3;
/** An upload nobody has added to for this long gives way to someone else's. */
const IDLE_MS = 60_000;
/** Big files take seconds to read, so a list reads new ones only for this long and leaves the rest for the next time. */
const READING_MS = 3000;

interface Upload {
  id: string;
  by: string;
  name: string;
  bytes: number;
  have: number;
  touched: number;
  temporary: string;
}
type Listed = ReturnType<typeof listFiles>[number];

const keyOf = ({ path: file, bytes, modified }: Listed) => createHash('sha256').update(JSON.stringify([path.basename(file), bytes, modified])).digest('hex').slice(0, 16);
const no = (message: string): FileRefusal => ({ ok: false, message });

export class Library {
  private upload: Upload | null = null;
  /** The last one finished, in case the answer that said so was lost. */
  private finished: { id: string; name: string } | null = null;

  constructor(private readonly files: string, private readonly summaries: string, private readonly page: string) {
    mkdirSync(files, { recursive: true });
    mkdirSync(summaries, { recursive: true });
    // Left behind when the program stopped in the middle of an upload.
    for (const name of readdirSync(files)) if (/^\.[0-9a-f-]{36}\.part$/.test(name)) rmSync(path.join(files, name), { force: true });
  }

  readonly answer = (request: ControlFileRequest): FileReply => {
    switch (request.action) {
      case 'list':
        return { ok: true, page: this.page, files: this.list() };
      case 'picture': {
        const file = this.at(request.key, 'png');
        return existsSync(file) ? { ok: true, picture: readFileSync(file) } : no('There is no picture of that file');
      }
      case 'begin':
        return this.begin(request.name, request.bytes, request.by);
      case 'piece':
        return this.piece(request.id, request.offset, request.data);
      case 'finish':
        return this.finish(request.id);
    }
  };

  /** Where the file with this key is. It is made from the name, size and time, so a file changed since has another. */
  readonly pathOf = (key: string): string => {
    const found = listFiles([this.files]).find((file) => keyOf(file) === key);
    if (!found) throw new Error('That file is no longer there. Look at the list again');
    return found.path;
  };

  private readonly at = (key: string, kind: 'json' | 'png') => path.join(this.summaries, `${key}.${kind}`);

  private list(): SlicedFileSummary[] {
    const until = Date.now() + READING_MS;
    const found = listFiles([this.files]).map((file) => this.summary(file, Date.now() < until));
    const kept = new Set(found.map(({ key }) => key));
    for (const name of readdirSync(this.summaries)) if (!kept.has(name.split('.')[0])) rmSync(path.join(this.summaries, name), { force: true });
    return found;
  }

  /** What is inside a file, written beside it the first time, so that it is read once and not for every list. */
  private summary(listed: Listed, mayRead: boolean): SlicedFileSummary {
    const { path: file, modified, bytes } = listed;
    const name = path.basename(file);
    const key = keyOf(listed);
    try {
      return slicedFileSummary.parse(JSON.parse(readFileSync(this.at(key, 'json'), 'utf8')));
    } catch {
      /* not read yet */
    }
    const summary: SlicedFileSummary = { key, name: name.slice(0, 300), bytes, modified, problem: null, read: false, picture: false, plateCount: 0, plates: [] };
    if (!mayRead) return summary;
    summary.read = true;
    try {
      const sliced = readSlicedFile(file);
      summary.plateCount = sliced.plates.length;
      summary.plates = sliced.plates.slice(0, 8).map(({ index, printerCode, seconds, filaments }) => ({
        index, printerCode, seconds, filaments: filaments.slice(0, 16).map(({ material, colour, grams }) => ({ material, colour, grams })),
      }));
      const entry = `Metadata/plate_${sliced.plates[0].index}.png`;
      const picture = pickEntries(sliced.bytes, [entry]).images[entry];
      if (picture) writeFileSync(this.at(key, 'png'), picture, { mode: 0o600 });
      summary.picture = picture !== undefined;
    } catch (cause) {
      summary.problem = (cause as Error).message.slice(0, 300);
    }
    writeFileSync(this.at(key, 'json'), JSON.stringify(summary), { mode: 0o600 });
    return summary;
  }

  private begin(given: string, bytes: number, by: string): FileReply<'begin'> {
    const name = keptName(given);
    if (!name) return no(NAME_REFUSED);
    if (this.upload && this.upload.by !== by && Date.now() - this.upload.touched < IDLE_MS) return no('Someone else is adding a file right now. Try again in a few minutes.');
    this.drop();
    const used = readdirSync(this.files).reduce((sum, file) => sum + (statSync(path.join(this.files, file), { throwIfNoEntry: false })?.size ?? 0), 0);
    if (used + bytes > MAX_TOTAL) return no('The folder for sliced files is full. Delete some on printer control\'s own page first.');
    const id = randomUUID();
    const temporary = path.join(this.files, `.${id}.part`);
    writeFileSync(temporary, '', { mode: 0o600 });
    this.upload = { id, by, name, bytes, have: 0, touched: Date.now(), temporary };
    return { ok: true, id };
  }

  private piece(id: string, offset: number, data: Uint8Array): FileReply<'piece'> {
    const { upload } = this;
    if (upload?.id !== id) return no('This upload was stopped. Add the file again.');
    upload.touched = Date.now();
    // One that arrived before, or too early: the answer says where to go on from.
    if (offset !== upload.have) return { ok: true, offset: upload.have };
    if (offset + data.byteLength > upload.bytes) {
      this.drop();
      return no('The file changed while it was being sent. Add it again.');
    }
    const file = openSync(upload.temporary, 'r+');
    try {
      for (let done = 0; done < data.byteLength; ) done += writeSync(file, data, done, data.byteLength - done, offset + done);
    } finally {
      closeSync(file);
    }
    upload.have += data.byteLength;
    return { ok: true, offset: upload.have };
  }

  private finish(id: string): FileReply<'finish'> {
    if (this.finished?.id === id) return { ok: true, name: this.finished.name };
    const { upload } = this;
    if (upload?.id !== id) return no('This upload was stopped. Add the file again.');
    if (upload.have !== upload.bytes) return no('Part of the file is missing. Add it again.');
    try {
      readSlicedFile(upload.temporary);
    } catch (cause) {
      this.drop();
      return no((cause as Error).message);
    }
    const name = this.free(upload.name);
    renameSync(upload.temporary, path.join(this.files, name));
    this.upload = null;
    this.finished = { id, name };
    return { ok: true, name };
  }

  /** "Bracket (2).gcode.3mf" when there is a Bracket already: a file is never replaced from Wrkbench. */
  private free(name: string): string {
    const [, stem, ending] = /^(.*?)((?:\.gcode)?\.3mf)$/i.exec(name)!;
    let candidate = name;
    for (let number = 2; existsSync(path.join(this.files, candidate)); number += 1) candidate = `${stem} (${number})${ending}`;
    return candidate;
  }

  private drop(): void {
    if (this.upload) rmSync(this.upload.temporary, { force: true });
    this.upload = null;
  }
}
