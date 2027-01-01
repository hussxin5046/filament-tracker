import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { prisma } from '@/db';
import { member, startApp } from './http';

let app: Awaited<ReturnType<typeof startApp>>;
beforeAll(async () => {
  app = await startApp();
});
afterAll(async () => {
  await app.close();
  await prisma.$disconnect();
});

type File = { jobs: Array<{ name: string; usages: Array<{ item: string; name?: string }> }> } & Record<string, unknown>;

/** A workspace with a finished job that used two materials, one of them deleted since, exported as a file. */
async function backup(name: string) {
  const workspaceId = (await prisma.workspace.create({ data: { name } })).id;
  const typeId = (await prisma.itemType.create({ data: { workspaceId, name: 'Sheet' } })).id;
  const admin = await member(`from@${name}.test`, workspaceId, 'admin');
  const at = (path: string) => `/workspaces/${workspaceId}${path}`;
  const item = (called: string) => prisma.item.create({ data: { workspaceId, itemTypeId: typeId, name: called, quantity: 10, unitCost: 3, fields: {} } });
  const [kept, deleted] = [await item('Birch ply'), await item('Red acrylic')];
  const job = await prisma.job.create({ data: { workspaceId, name: 'Boxes', usages: { create: [{ itemId: kept.id, quantity: 1 }, { itemId: deleted.id, quantity: 2, hours: 0.5 }] } } });
  expect((await app.call('POST', at(`/jobs/${job.id}/finish`), admin, {})).status).toBe(200);
  expect((await app.call('DELETE', at(`/items/${deleted.id}`), admin)).status).toBe(204);
  return (await app.call('GET', at('/export'), admin)).body as unknown as File;
}

async function restore(name: string, file: File) {
  const workspaceId = (await prisma.workspace.create({ data: { name } })).id;
  const admin = await member(`into@${name}.test`, workspaceId, 'admin');
  const answer = await app.call('POST', `/workspaces/${workspaceId}/import`, admin, file);
  expect(answer.status).toBe(200);
  const job = await prisma.job.findFirst({ where: { workspaceId }, include: { usages: { include: { item: true } } } });
  return { summary: answer.body!.summary as Record<string, unknown>, job };
}

describe('restoring a workspace file whose job used an item that was deleted', () => {
  it('names every material line it could not bring back', async () => {
    const { summary, job } = await restore('restored', await backup('source'));
    expect(summary).toMatchObject({ jobs: 1, items: 1 });
    expect(summary.droppedMaterials).toEqual([{ job: 'Boxes', material: 'Red acrylic', quantity: 2, hours: 0.5, cost: 6 }]);
    // The rest of the job is whole, and it still counts what the missing material cost.
    expect(job!.usages.map((usage) => [usage.item.name, usage.quantity])).toEqual([['Birch ply', 1]]);
    expect(job!.materialCost).toBe(9);
  });

  it('reports the line from a file made before materials were named', async () => {
    const file = await backup('older');
    for (const job of file.jobs) for (const usage of job.usages) delete usage.name;
    const { summary } = await restore('olderrestored', file);
    expect(summary.droppedMaterials).toEqual([{ job: 'Boxes', material: null, quantity: 2, hours: 0.5, cost: 6 }]);
  });

  it('reports nothing when everything came back', async () => {
    const file = await backup('whole');
    for (const job of file.jobs) job.usages = job.usages.slice(0, 1);
    expect((await restore('wholerestored', file)).summary).not.toHaveProperty('droppedMaterials');
  });
});
