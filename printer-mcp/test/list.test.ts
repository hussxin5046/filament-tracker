import { rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { expect, it, vi } from 'vitest';
import { listFiles } from '../src/files';
import { temporaryFolder } from './helpers';

// A file that is deleted after the folder was read, and before its details are.
vi.mock('node:fs', async (original) => {
  const fs = await original<typeof import('node:fs')>();
  return { ...fs, statSync: (file: string) => { if (String(file).includes('gone')) throw new Error('ENOENT'); return fs.statSync(file); } };
});

it('still lists the other files when one disappears', () => {
  const folder = temporaryFolder();
  for (const name of ['gone.gcode.3mf', 'here.gcode.3mf']) writeFileSync(path.join(folder, name), 'x');
  expect(listFiles([folder]).map((file) => path.basename(file.path))).toEqual(['here.gcode.3mf']);
  rmSync(folder, { recursive: true });
});
