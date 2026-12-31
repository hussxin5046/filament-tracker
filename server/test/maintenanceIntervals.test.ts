import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { prisma } from '@/db';
import { member, startApp } from './http';

let app: Awaited<ReturnType<typeof startApp>>;
let workspaceId: string;
let machineId: string;
let admin: string;
const ws = (path: string) => `/workspaces/${workspaceId}${path}`;

beforeAll(async () => {
  app = await startApp();
  workspaceId = (await prisma.workspace.create({ data: { name: 'Intervals' } })).id;
  machineId = (await prisma.machine.create({ data: { workspaceId, name: 'Mill' } })).id;
  admin = await member('admin@intervals.test', workspaceId, 'admin');
});
afterAll(async () => {
  await app.close();
  await prisma.$disconnect();
});

describe('service intervals too long to work out a date for', () => {
  it('are refused, for a new task and for a change', async () => {
    const task = { name: 'Oil', machineId };
    expect((await app.call('POST', ws('/maintenance/tasks'), admin, { ...task, intervalDays: 1e9 })).status).toBe(400);
    const made = await app.call('POST', ws('/maintenance/tasks'), admin, { ...task, intervalDays: 3650 });
    expect(made.status).toBe(201);
    expect((await app.call('PATCH', ws(`/maintenance/tasks/${made.body!.id}`), admin, { intervalDays: 1e9 })).status).toBe(400);
  });

  it('do not take the screens down when one is already stored, so it can be corrected', async () => {
    const task = await prisma.maintenanceTask.create({ data: { workspaceId, name: 'Stored before the limit', machineId, intervalDays: 1e9 } });
    for (const path of ['/maintenance', '/dashboard', '/daily-report']) expect([path, (await app.call('GET', ws(path), admin)).status]).toEqual([path, 200]);
    expect((await app.call('PATCH', ws(`/maintenance/tasks/${task.id}`), admin, { intervalDays: 30 })).status).toBe(200);
  });
});
