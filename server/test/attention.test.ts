import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { prisma } from '@/db';
import { ATTENTION_MS } from '@/services/attention';
import { hashSecret, newDeviceToken } from '@/services/tokens';
import { startApp } from './http';

/** The two counts a reader with no screen gets for its status light: items low on stock and overdue maintenance. */

type App = Awaited<ReturnType<typeof startApp>>;
type Shop = { id: string; typeId: string; machineId: string };
const DAY = 86_400_000;
let app: App;
let shop: Shop;
let other: Shop;
let reader: string;
let screen: string;

async function makeShop(name: string): Promise<Shop> {
  const { id } = await prisma.workspace.create({ data: { name } });
  const type = await prisma.itemType.create({ data: { workspaceId: id, name: 'Filament' } });
  const machine = await prisma.machine.create({ data: { workspaceId: id, name: 'X1C' } });
  return { id, typeId: type.id, machineId: machine.id };
}

async function device(where: Shop, model: string, locationId: string | null = null) {
  const token = newDeviceToken();
  await prisma.device.create({ data: { workspaceId: where.id, name: model, model, locationId, tokenHash: hashSecret(token) } });
  return token;
}

const item = (where: Shop, quantity: number, data: Record<string, unknown> = {}) =>
  prisma.item.create({ data: { workspaceId: where.id, itemTypeId: where.typeId, name: 'Spool', quantity, minQuantity: 100, fields: {}, ...data } });
/** A weekly task, last due this many days ago (or not due yet, when negative). */
const task = (where: Shop, daysLate: number, data: Record<string, unknown> = {}) =>
  prisma.maintenanceTask.create({
    data: { workspaceId: where.id, name: 'Clean', machineId: where.machineId, intervalDays: 7, createdAt: new Date(Date.now() - (7 + daysLate) * DAY), ...data },
  });

const poll = (token: string, since = '') => app.call('GET', `/device/overview?nfc=0${since ? `&since=${since}` : ''}`, token);
/** A clock that only goes forward, from one test to the next too, so no test sees counts kept by the one before. */
let clock = Date.now();
const later = () => vi.setSystemTime((clock += ATTENTION_MS + 1));

beforeAll(async () => {
  app = await startApp();
  shop = await makeShop('Shop');
  other = await makeShop('Other');
  const shelf = await prisma.location.create({ data: { workspaceId: shop.id, name: 'Shelf' } });
  reader = await device(shop, 'esp32-reader', shelf.id);
  screen = await device(shop, 'cyd-28-st7789+pn532', shelf.id);
});

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  later();
  await prisma.item.deleteMany({});
  await prisma.maintenanceTask.deleteMany({});
});

afterEach(() => {
  vi.useRealTimers();
});

afterAll(async () => {
  await app.close();
  await prisma.$disconnect();
});

describe('what needs attention, for a status light', () => {
  it('counts low stock and overdue maintenance across the workspace, wherever the reader is', async () => {
    const elsewhere = await prisma.location.create({ data: { workspaceId: shop.id, name: 'Elsewhere' } });
    await item(shop, 20);
    await item(shop, 99, { locationId: elsewhere.id });
    await item(shop, 100); // exactly the minimum is fine
    await item(shop, 0, { archived: true });
    await item(shop, 0, { isRemnant: true });
    await task(shop, 1);
    await task(shop, -1); // due soon, not overdue
    await task(shop, 30, { active: false });
    expect((await poll(reader)).body!.attention).toEqual({ low: 2, overdue: 1 });
  });

  it('says zero when nothing needs attention', async () => {
    await item(shop, 500);
    expect((await poll(reader)).body!.attention).toEqual({ low: 0, overdue: 0 });
  });

  it("never counts another workspace's items or tasks", async () => {
    await item(other, 0);
    await task(other, 10);
    const theirs = await device(other, 'esp32-reader+pn532');
    // Theirs first, so counts kept for one workspace would show up in the other.
    expect((await poll(theirs)).body!.attention).toEqual({ low: 1, overdue: 1 });
    expect((await poll(reader)).body!.attention).toEqual({ low: 0, overdue: 0 });
  });

  it('is not sent to a display with a screen, whose overview does not change with it', async () => {
    const before = await poll(screen);
    expect(before.body).not.toHaveProperty('attention');
    await item(shop, 0);
    await task(shop, 5);
    later();
    expect((await poll(screen, String(before.body!.v))).status).toBe(304);
  });

  it('gives a new version when either count changes, and 304 while they stay the same', async () => {
    const first = (await poll(reader)).body!;
    expect((await poll(reader, String(first.v))).status).toBe(304);

    await item(shop, 0);
    // The counts are kept for a minute.
    expect((await poll(reader, String(first.v))).status).toBe(304);
    later();
    const low = await poll(reader, String(first.v));
    expect(low.status).toBe(200);
    expect(low.body!.attention).toEqual({ low: 1, overdue: 0 });

    await task(shop, 5);
    later();
    const overdue = await poll(reader, String(low.body!.v));
    expect(overdue.status).toBe(200);
    expect(overdue.body!.attention).toEqual({ low: 1, overdue: 1 });
    expect(new Set([first.v, low.body!.v, overdue.body!.v]).size).toBe(3);
  });
});
