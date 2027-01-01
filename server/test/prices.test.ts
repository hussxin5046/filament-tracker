import type { Item, Job, JobUsage } from '@prisma/client';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { prisma } from '@/db';
import { finishJob } from '@/services/jobs';
import { member, startApp } from './http';

let app: Awaited<ReturnType<typeof startApp>>;
beforeAll(async () => {
  app = await startApp();
});
afterAll(async () => {
  await app.close();
  await prisma.$disconnect();
});

it('costs filament from the default price, then from its own, and a new spool takes the last price paid', async () => {
  const { id: workspaceId } = await prisma.workspace.create({ data: { name: 'Prices' } });
  const ws = `/workspaces/${workspaceId}`;
  const owner = await member('owner@prices.test', workspaceId, 'owner');
  const operator = await member('operator@prices.test', workspaceId, 'operator');
  const { id: unitId } = await prisma.unit.create({ data: { workspaceId, name: 'Grams', symbol: 'g' } });
  const type = await prisma.itemType.create({
    data: { workspaceId, name: 'Filament', defaultUnitId: unitId, fields: { create: ['material', 'brand'].map((key) => ({ key, label: key, fieldType: 'text', options: [] })) } },
  });
  const fields = { material: 'PLA', brand: 'Sunlu' };
  const add = async (body: object) => (await app.call('POST', `${ws}/items`, owner, { itemTypeId: type.id, name: 'Spool', quantity: 1000, ...body })).body as unknown as Item;
  const spool = await add({ fields });
  const glue = await add({ name: 'Glue' });
  expect(spool.unitCost).toBe(0);

  const { id: jobId } = await prisma.job.create({
    data: { workspaceId, name: 'Vase', extraCost: 1, usages: { create: [{ itemId: spool.id, quantity: 100 }, { itemId: glue.id, quantity: 5 }] } },
  });
  await finishJob(workspaceId, jobId, { userId: null });
  const job = async () => {
    const found = ((await app.call('GET', `${ws}/jobs`, owner)).body as unknown as Array<Job & { usages: JobUsage[] }>)[0];
    const line = (itemId: string) => found.usages.find((u) => u.itemId === itemId);
    return { material: found.materialCost, total: found.totalCost, spool: line(spool.id), glue: line(glue.id) };
  };
  const update = () => app.call('POST', `${ws}/jobs/prices`, owner);
  expect(await job()).toMatchObject({ total: 1, spool: { unpriced: true, canPrice: false }, glue: { unpriced: true, canPrice: false } });

  await app.call('PATCH', ws, owner, { filamentPrice: 20 });
  expect(await job()).toMatchObject({ spool: { canPrice: true } });
  expect((await app.call('POST', `${ws}/jobs/prices`, operator)).status).toBe(403);
  expect((await update()).body).toEqual({ jobs: 1 });
  expect(await job()).toMatchObject({ material: 2, total: 3, spool: { cost: 2, estimated: true, canPrice: false }, glue: { unpriced: true } });

  await app.call('PATCH', `${ws}/items/${spool.id}`, owner, { unitCost: 0.015 });
  await update();
  expect(await job()).toMatchObject({ material: 1.5, total: 2.5, spool: { cost: 1.5, estimated: false, canPrice: false } });
  expect((await update()).body).toEqual({ jobs: 0 });

  expect((await add({ fields })).unitCost).toBe(0.015);
  expect((await add({ fields: { ...fields, brand: 'eSun' } })).unitCost).toBe(0);
});
