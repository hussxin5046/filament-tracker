import { request } from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';
import { BrowserApprovals } from '../src/approve';

const never = new AbortController().signal;
const drops: Array<() => void> = [];
afterEach(() => drops.splice(0).forEach((drop) => drop()));

async function ask(message = 'Cancel the print?\nJob name: "lid"\nCHECK: an error', ttlMs = 10_000) {
  let address = '';
  const pages = new BrowserApprovals((url) => (address = url), ttlMs);
  const token = await pages.ask(message, 'Cancel it');
  drops.push(() => pages.drop(token));
  return { pages, token, address };
}

/** A request with any headers, which `fetch` would not allow. */
const raw = (address: string, { method = 'GET', headers = {}, body = '' }: { method?: string; headers?: Record<string, string>; body?: string } = {}) =>
  new Promise<number>((resolve, reject) => {
    request(address, { method, headers }, (response) => resolve(response.resume().statusCode!)).on('error', reject).end(body);
  });
const approve = 'confirm=on&answer=yes';

describe('the approval page', () => {
  it('is only on this computer, at an address that cannot be guessed, and loads nothing', async () => {
    const { address } = await ask();
    expect(address).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/[\w-]{43}$/);
    const response = await fetch(address);
    expect(response.headers.get('content-security-policy')).toMatch(/default-src 'none'.*frame-ancestors 'none'/);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect((await fetch(new URL('/', address))).status).toBe(404);
  });
  it('shows names from files as text', async () => {
    const { address } = await ask('Start "<script>alert(1)</script>"?\n<img src=x>');
    const page = await (await fetch(address)).text();
    expect(page).not.toMatch(/<script|<img/);
    expect(page).toContain('&#60;script&#62;');
  });
  it('takes no answer from another site, another name for this computer, or by opening it', async () => {
    const { pages, token, address } = await ask();
    const { origin, host } = new URL(address);
    const post = (headers: Record<string, string>) => raw(address, { method: 'POST', headers, body: approve });
    expect(await post({ origin: 'https://example.com' })).toBe(403);
    expect(await post({})).toBe(403);
    expect(await post({ origin: 'null' })).toBe(403);
    expect(await post({ origin, host: `evil.example:${host.split(':')[1]}` })).toBe(403);
    expect(await raw(`${address}?${approve}`)).toBe(404);
    expect(await raw(address)).toBe(200);
    expect(await raw(address, { method: 'POST', headers: { origin }, body: `${approve}&x=${'x'.repeat(2000)}` })).toBe(413);
    expect(pages.answer(token)).toBeNull();
  });
  it('asks for the box to be ticked, then takes one answer', async () => {
    const { pages, token, address } = await ask();
    const post = (body: string) => fetch(address, { method: 'POST', body, headers: { origin: new URL(address).origin } });
    expect(await (await post('answer=yes')).text()).toContain('Tick the box first');
    expect(pages.answer(token)).toBeNull();
    const waiting = pages.wait(token, 5000, never);
    expect(await (await post(approve)).text()).toContain('Approved');
    await waiting;
    expect(pages.answer(token)).toBe('yes');
    expect((await post('answer=no')).status).toBe(404);
    expect(pages.answer(token)).toBe('yes');
  });
  it('runs out of time', async () => {
    const { pages, token, address } = await ask('Heat?', 40);
    await pages.wait(token, 5000, never);
    expect(pages.answer(token)).toBeUndefined();
    await expect(fetch(address)).rejects.toThrow();
  });
});
