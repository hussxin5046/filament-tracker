import { execFile } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { describe, expect, it } from 'vitest';

const server = path.resolve(import.meta.dirname, '..');

/** Read the settings the way the server does when it starts, in a process of its own: a refusal ends the process. */
async function startWith(secret: string): Promise<{ started: boolean; output: string }> {
  const env = { ...process.env, NODE_ENV: 'production', DATABASE_URL: 'file:./unused-by-tests.db', JWT_SECRET: secret };
  try {
    const { stdout } = await promisify(execFile)(process.execPath, ['--import', 'tsx', 'src/env.ts'], { cwd: server, env });
    return { started: true, output: stdout };
  } catch (error) {
    return { started: false, output: String((error as { stderr?: string }).stderr) };
  }
}

describe('the signing secret, when the server starts', () => {
  it('is refused when it is the example from .env.example, which anyone can read', async () => {
    const example = /^JWT_SECRET="(.+)"$/m.exec(readFileSync(path.join(server, '.env.example'), 'utf8'))?.[1];
    expect(example).toBeTruthy();
    const { started, output } = await startWith(example!);
    expect(started).toBe(false);
    expect(output).toContain('JWT_SECRET is still the example value');
    // The log names the setting, never what it was set to.
    expect(output).not.toContain(example);
  });

  it('is refused under 32 characters', async () => {
    const { started, output } = await startWith('k7Qm2xVb9TfLw4Zc8RnYp3HsJd6Gu1A');
    expect(started).toBe(false);
    expect(output).toContain('JWT_SECRET must be at least 32 characters');
  });

  it('is accepted from 32 characters', async () => {
    expect(await startWith('k7Qm2xVb9TfLw4Zc8RnYp3HsJd6Gu1AE')).toEqual({ started: true, output: '' });
  });
});
