import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { prisma } from '@/db';
import { member, startApp } from './http';

let app: Awaited<ReturnType<typeof startApp>>;
let workspaceId: string;
let typeId: string;
let unitId: string;
let admin: string;
let machineId: string;
let taskId: string;
const ws = (path: string) => `/workspaces/${workspaceId}${path}`;

beforeAll(async () => {
  app = await startApp();
  workspaceId = (await prisma.workspace.create({ data: { name: 'Services' } })).id;
  typeId = (await prisma.itemType.create({ data: { workspaceId, name: 'Part' } })).id;
  unitId = (await prisma.unit.create({ data: { workspaceId, name: 'Millilitres', symbol: 'ml' } })).id;
  machineId = (await prisma.machine.create({ data: { workspaceId, name: 'Laser' } })).id;
  taskId = (await prisma.maintenanceTask.create({ data: { workspaceId, name: 'Change filter', machineId, intervalDays: 30 } })).id;
  admin = await member('admin@services.test', workspaceId, 'admin');
});
afterAll(async () => {
  await app.close();
  await prisma.$disconnect();
});

type Log = { id: string; notes: string; parts: Array<{ quantity: number; item: { name: string } }> };
const stock = (name: string, quantity: number, unit: string | null = null) =>
  prisma.item.create({ data: { workspaceId, itemTypeId: typeId, unitId: unit, name, quantity, fields: {} } });
const service = async (body: object) => {
  const answer = await app.call('POST', ws(`/maintenance/tasks/${taskId}/complete`), admin, { machineId, ...body });
  expect(answer.status).toBe(201);
  const log = ((await app.call('GET', ws('/maintenance/logs'), admin)).body as unknown as Log[]).find((entry) => entry.id === answer.body!.id)!;
  return { shortfalls: answer.body!.shortfalls, log };
};
const after = (id: string) => prisma.item.findUniqueOrThrow({ where: { id }, include: { movements: true } });

describe('a service that used more of a part than was in stock', () => {
  it('records what left stock, says what was asked for, and warns', async () => {
    const filter = await stock('HEPA filter', 5);
    const oil = await stock('Rail oil', 100, unitId);
    const { shortfalls, log } = await service({ notes: 'Rails were dirty', parts: [{ itemId: filter.id, quantity: 10 }, { itemId: oil.id, quantity: 30 }] });

    expect(shortfalls).toEqual([{ itemId: filter.id, name: 'HEPA filter', requested: 10, taken: 5 }]);
    expect(log.parts.map((part) => [part.item.name, part.quantity])).toEqual([['HEPA filter', 5], ['Rail oil', 30]]);
    expect(log.notes).toBe('Rails were dirty · Short of stock: 10 of HEPA filter used, but only 5 in stock');
    // The record and the stock history say the same.
    const item = await after(filter.id);
    expect(item.quantity).toBe(0);
    expect(item.movements.map((movement) => movement.delta)).toEqual([-5]);
  });

  it('says so in the unit of the part, when there is none left, and when one part is listed twice', async () => {
    const oil = await stock('Grease', 0, unitId);
    const belt = await stock('Belt', 3);
    const { shortfalls, log } = await service({ parts: [{ itemId: oil.id, quantity: 20 }, { itemId: belt.id, quantity: 2 }, { itemId: belt.id, quantity: 2 }] });
    expect(shortfalls).toEqual([
      { itemId: oil.id, name: 'Grease', requested: 20, taken: 0 },
      { itemId: belt.id, name: 'Belt', requested: 2, taken: 1 },
    ]);
    expect(log.notes).toBe('Short of stock: 20 ml of Grease used, but only 0 ml in stock · Short of stock: 2 of Belt used, but only 1 in stock');
  });

  it('changes nothing about a service with enough in stock', async () => {
    const lens = await stock('Lens', 1);
    const { shortfalls, log } = await service({ notes: 'New lens', parts: [{ itemId: lens.id, quantity: 1 }] });
    expect(shortfalls).toEqual([]);
    expect(log).toMatchObject({ notes: 'New lens', parts: [{ quantity: 1 }] });
  });
});
