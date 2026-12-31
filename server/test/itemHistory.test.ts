import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { prisma } from '@/db';
import { member, startApp } from './http';

let app: Awaited<ReturnType<typeof startApp>>;
let workspaceId: string;
let typeId: string;
let admin: string;
const ws = (path: string) => `/workspaces/${workspaceId}${path}`;

beforeAll(async () => {
  app = await startApp();
  workspaceId = (await prisma.workspace.create({ data: { name: 'History' } })).id;
  typeId = (await prisma.itemType.create({ data: { workspaceId, name: 'Part' } })).id;
  admin = await member('admin@history.test', workspaceId, 'admin');
});
afterAll(async () => {
  await app.close();
  await prisma.$disconnect();
});

describe('deleting an item that was used in a service', () => {
  it('keeps the part on the service record, and takes the item out of inventory', async () => {
    const machine = await prisma.machine.create({ data: { workspaceId, name: 'Laser' } });
    const task = await prisma.maintenanceTask.create({ data: { workspaceId, name: 'Change filter', machineId: machine.id, intervalDays: 30 } });
    const item = await prisma.item.create({ data: { workspaceId, itemTypeId: typeId, name: 'HEPA filter', quantity: 5, fields: {} } });
    const done = await app.call('POST', ws(`/maintenance/tasks/${task.id}/complete`), admin, { machineId: machine.id, parts: [{ itemId: item.id, quantity: 2 }] });
    expect(done.status).toBe(201);

    expect((await app.call('DELETE', ws(`/items/${item.id}`), admin)).status).toBe(204);

    const logs = (await app.call('GET', ws('/maintenance/logs'), admin)).body as unknown as Array<{ parts: Array<{ quantity: number; item: { name: string } }> }>;
    expect(logs[0].parts.map((part) => [part.item.name, part.quantity])).toEqual([['HEPA filter', 2]]);
    expect((await app.call('GET', ws('/items'), admin)).body).toEqual([]);
  });

  it('still erases an item nothing has used', async () => {
    const item = await prisma.item.create({ data: { workspaceId, itemTypeId: typeId, name: 'Never used', quantity: 1, fields: {} } });
    await app.call('DELETE', ws(`/items/${item.id}`), admin);
    expect(await prisma.item.count({ where: { id: item.id } })).toBe(0);
  });
});
