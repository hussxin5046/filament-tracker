import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { prisma } from '@/db';
import { finishJob } from '@/services/jobs';
import { member, startApp } from './http';

// Runs once, at the point in an edit where the job has been looked at but not yet written to.
const between = vi.hoisted(() => ({ run: null as null | (() => Promise<unknown>) }));
vi.mock('@/services/stock', async (original) => {
  const real = await original<typeof import('@/services/stock')>();
  return {
    ...real,
    assertInWorkspace: async (...args: Parameters<typeof real.assertInWorkspace>) => {
      await real.assertInWorkspace(...args);
      const run = between.run;
      between.run = null;
      await run?.();
    },
  };
});

let app: Awaited<ReturnType<typeof startApp>>;
let workspaceId: string;
let typeId: string;
let admin: string;
const ws = (path: string) => `/workspaces/${workspaceId}${path}`;

beforeAll(async () => {
  app = await startApp();
  workspaceId = (await prisma.workspace.create({ data: { name: 'Job edits' } })).id;
  typeId = (await prisma.itemType.create({ data: { workspaceId, name: 'Sheet' } })).id;
  admin = await member('admin@jobedits.test', workspaceId, 'admin');
});
beforeEach(() => {
  between.run = null;
});
afterAll(async () => {
  await app.close();
  await prisma.$disconnect();
});

const planned = async () => {
  const item = await prisma.item.create({ data: { workspaceId, itemTypeId: typeId, name: 'Birch ply', quantity: 10, unitCost: 3, fields: {} } });
  const job = await prisma.job.create({ data: { workspaceId, name: 'Boxes', usages: { create: [{ itemId: item.id, quantity: 2 }] } } });
  return { item, job };
};
const stored = (id: string) => prisma.job.findUniqueOrThrow({ where: { id }, include: { usages: true } });
const stockOf = async (id: string) => (await prisma.item.findUniqueOrThrow({ where: { id } })).quantity;

describe('editing a job as it finishes', () => {
  it.each([
    ['its materials', (itemId: string) => ({ usages: [{ itemId, quantity: 5 }] })],
    ['its name and cost', () => ({ name: 'Bigger boxes', extraCost: 40 })],
  ])('refuses the edit of %s when the job finished first', async (_what, change) => {
    const { item, job } = await planned();
    between.run = () => finishJob(workspaceId, job.id, { userId: null });

    const answer = await app.call('PATCH', ws(`/jobs/${job.id}`), admin, change(item.id));

    expect(answer.status).toBe(409);
    const after = await stored(job.id);
    expect(after).toMatchObject({ status: 'completed', name: 'Boxes', extraCost: 0, totalCost: 6 });
    expect(after.usages.map((usage) => usage.quantity)).toEqual([2]);
    expect(await stockOf(item.id)).toBe(8);
  });

  it('leaves the job and the stock agreeing, whichever of the two comes first', async () => {
    for (let round = 0; round < 12; round++) {
      const { item, job } = await planned();
      const edit = () => app.call('PATCH', ws(`/jobs/${job.id}`), admin, { usages: [{ itemId: item.id, quantity: 5 }] });
      const finish = () => app.call('POST', ws(`/jobs/${job.id}/finish`), admin, {});
      const [edited, finished] = round % 2 ? await Promise.all([edit(), finish()]) : (await Promise.all([finish(), edit()])).reverse();
      expect(finished.status).toBe(200);
      const used = edited.status === 200 ? 5 : 2;
      expect([200, 409]).toContain(edited.status);
      const after = await stored(job.id);
      expect(after.usages.map((usage) => [usage.quantity, usage.cost])).toEqual([[used, used * 3]]);
      expect(await stockOf(item.id)).toBe(10 - used);
    }
  });

  it('still edits an open job, its materials alone or its details alone, and one that was started meanwhile', async () => {
    const { item, job } = await planned();
    const materials = await app.call('PATCH', ws(`/jobs/${job.id}`), admin, { usages: [{ itemId: item.id, quantity: 4 }] });
    expect(materials.status).toBe(200);
    expect((materials.body as unknown as { usages: Array<{ quantity: number }> }).usages.map((usage) => usage.quantity)).toEqual([4]);
    between.run = () => app.call('POST', ws(`/jobs/${job.id}/start`), admin);
    expect((await app.call('PATCH', ws(`/jobs/${job.id}`), admin, { name: 'Crates' })).status).toBe(200);
    expect(await stored(job.id)).toMatchObject({ name: 'Crates', status: 'in_progress', usages: [{ quantity: 4 }] });
  });
});
