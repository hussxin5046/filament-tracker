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

describe('importing amounts written in another currency', () => {
  const file = (currency: string | undefined, unitCost = 0.02) => ({
    version: 1,
    ...(currency === undefined ? {} : { workspace: { name: 'Backup', description: '', currency } }),
    itemTypes: [{ ref: 't', name: 'Part' }],
    items: [{ ref: 'i', type: 't', name: 'PLA', unitCost }],
  });
  const items = (workspaceId: string) => prisma.item.count({ where: { workspaceId } });

  it('refuses a workspace file, and says which currency it needs', async () => {
    const { id, owner } = await workspace('GBP');
    const refused = await app.call('POST', `/workspaces/${id}/import`, owner, file('USD'));
    expect(refused.status).toBe(409);
    expect(refused.body?.error).toMatch(/USD.*GBP/);
    expect(await items(id)).toBe(0);
  });

  it('still takes a file in the same currency, one without amounts, and one that names no currency', async () => {
    const { id, owner } = await workspace('USD');
    expect((await app.call('POST', `/workspaces/${id}/import`, owner, file('usd'))).status).toBe(200);
    expect((await app.call('POST', `/workspaces/${id}/import`, owner, file('GBP', 0))).status).toBe(200);
    expect((await app.call('POST', `/workspaces/${id}/import`, owner, file(undefined))).status).toBe(200);
    const unnamed = { ...file(undefined), workspace: { name: 'By hand' } };
    expect((await app.call('POST', `/workspaces/${id}/import`, owner, unnamed)).status).toBe(200);
    expect(await items(id)).toBe(4);
  });

  it('notices every kind of amount a file can hold', async () => {
    const { id, owner } = await workspace('GBP');
    const parts = [
      { machines: [{ ref: 'm', name: 'Mill', hourlyCost: 3 }] },
      { projects: [{ ref: 'p', name: 'Stand', price: 50 }] },
      { jobs: [{ name: 'Bracket', extraCost: 1 }] },
      { jobs: [{ name: 'Bracket', totalCost: 1 }] },
    ];
    for (const part of parts) {
      expect((await app.call('POST', `/workspaces/${id}/import`, owner, { workspace: { currency: 'USD' }, ...part })).status).toBe(409);
    }
  });

  it('writes the currency into the inventory sheet, and skips rows priced in another one', async () => {
    const from = await workspace('USD');
    await prisma.item.create({ data: { workspaceId: from.id, itemTypeId: from.typeId, name: 'PLA', fields: {}, unitCost: 0.02 } });
    await prisma.item.create({ data: { workspaceId: from.id, itemTypeId: from.typeId, name: 'Offcut', fields: {} } });
    const csv = await (await app.raw('GET', `/workspaces/${from.id}/export/items.csv`, from.owner)).text();
    const [header, ...rows] = csv.replace('\uFEFF', '').trim().split(/\r?\n/).map((line) => line.split(','));
    const column = header.indexOf('unit_cost_currency');
    expect(column).toBe(header.indexOf('unit_cost') + 1);
    expect(rows.map((row) => row[column])).toEqual(['USD', 'USD']);

    const same = await workspace('USD');
    expect((await app.call('POST', `/workspaces/${same.id}/import/items.csv`, same.owner, { csv })).body).toEqual({ created: 2, errors: [] });

    const other = await workspace('GBP');
    const result = await app.call('POST', `/workspaces/${other.id}/import/items.csv`, other.owner, { csv });
    expect(result.body).toMatchObject({ created: 1, errors: [{ message: expect.stringMatching(/USD.*GBP/) as string }] });
    expect((await prisma.item.findMany({ where: { workspaceId: other.id } })).map((item) => item.name)).toEqual(['Offcut']);
  });
});
