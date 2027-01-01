import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { prisma } from '@/db';
import { member, startApp } from './http';

let app: Awaited<ReturnType<typeof startApp>>;
let workspaceId: string;
let admin: string;

beforeAll(async () => {
  app = await startApp();
  workspaceId = (await prisma.workspace.create({ data: { name: 'Dates' } })).id;
  admin = await member('admin@dates.test', workspaceId, 'admin');
  await prisma.itemType.create({ data: { workspaceId, name: 'Gauge', fields: { create: [{ key: 'calibration_due', label: 'Calibration due', fieldType: 'date', options: [] }] } } });
});
afterAll(async () => {
  await app.close();
  await prisma.$disconnect();
});

describe('dates in a spreadsheet import', () => {
  it('takes year-month-day, and reports a date that could be read two ways instead of guessing', async () => {
    const csv = 'name,type,calibration_due\nClear,Gauge,2026-04-03\nAmbiguous,Gauge,03/04/2026\nNo such day,Gauge,2026-02-30\nNone,Gauge,';
    const answer = await app.call('POST', `/workspaces/${workspaceId}/import/items.csv`, admin, { csv });
    expect(answer.body).toEqual({
      created: 2,
      errors: [3, 4].map((row) => ({ row, message: 'Calibration due must be a date written year-month-day, like 2026-04-03' })),
    });
    const items = await prisma.item.findMany({ where: { workspaceId }, orderBy: { name: 'asc' }, select: { name: true, fields: true } });
    expect(items).toEqual([{ name: 'Clear', fields: { calibration_due: '2026-04-03' } }, { name: 'None', fields: {} }]);
  });
});
