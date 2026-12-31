import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { prisma } from '@/db';
import { member, startApp } from './http';

/** An amount keeps the currency it was entered in: nothing may turn 20 pounds into 20 dollars. */
let app: Awaited<ReturnType<typeof startApp>>;
beforeAll(async () => {
  app = await startApp();
});
afterAll(async () => {
  await app.close();
  await prisma.$disconnect();
});

let count = 0;
async function workspace(currency = 'GBP') {
  const { id } = await prisma.workspace.create({ data: { name: 'Money', currency, itemTypes: { create: { name: 'Part' } } }, include: { itemTypes: true } });
  const type = await prisma.itemType.findFirstOrThrow({ where: { workspaceId: id } });
  return { id, typeId: type.id, owner: await member(`owner${count++}@money.test`, id, 'owner') };
}
const currencyOf = async (id: string) => (await prisma.workspace.findUniqueOrThrow({ where: { id } })).currency;

describe('changing the currency of a workspace', () => {
  it('is allowed while no amount is stored', async () => {
    const { id, typeId, owner } = await workspace();
    await prisma.item.create({ data: { workspaceId: id, itemTypeId: typeId, name: 'Free offcut', fields: {} } });
    expect((await app.call('PATCH', `/workspaces/${id}`, owner, { currency: 'usd' })).status).toBe(200);
    expect(await currencyOf(id)).toBe('USD');
  });

  const amounts: Array<[string, (w: { id: string; typeId: string }) => Promise<unknown>]> = [
    ['an item price', (w) => prisma.item.create({ data: { workspaceId: w.id, itemTypeId: w.typeId, name: 'PLA', fields: {}, unitCost: 0.02 } })],
    ['the price of an archived item', (w) => prisma.item.create({ data: { workspaceId: w.id, itemTypeId: w.typeId, name: 'Old PLA', fields: {}, unitCost: 0.02, archived: true } })],
    ['a machine running cost', (w) => prisma.machine.create({ data: { workspaceId: w.id, name: 'Mill', hourlyCost: 3 } })],
    ['a job cost', (w) => prisma.job.create({ data: { workspaceId: w.id, name: 'Bracket', totalCost: 4 } })],
    ['other costs on a planned job', (w) => prisma.job.create({ data: { workspaceId: w.id, name: 'Planned', extraCost: 4 } })],
    ['a project price', (w) => prisma.project.create({ data: { workspaceId: w.id, name: 'Stand', price: 50 } })],
  ];
  it.each(amounts)('is refused once there is %s', async (_what, add) => {
    const w = await workspace();
    await add(w);
    const refused = await app.call('PATCH', `/workspaces/${w.id}`, w.owner, { name: 'Renamed', currency: 'USD' });
    expect(refused.status).toBe(409);
    expect(refused.body?.error).toMatch(/GBP/);
    expect(await currencyOf(w.id)).toBe('GBP');
    // The settings form sends the currency with every save, so an unchanged one is fine.
    expect((await app.call('PATCH', `/workspaces/${w.id}`, w.owner, { name: 'Renamed', currency: 'GBP' })).status).toBe(200);
  });
});
