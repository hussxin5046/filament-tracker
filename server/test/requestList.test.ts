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

describe('the list of job requests', () => {
  it('always has the ones still to deal with, however many are finished, oldest first', async () => {
    const workspaceId = (await prisma.workspace.create({ data: { name: 'Busy' } })).id;
    const admin = await member('admin@busy.test', workspaceId, 'admin');
    const at = (minutes: number) => new Date(Date.UTC(2026, 0, 1, 0, minutes));
    const row = (title: string, status: string, minutes: number) => ({ workspaceId, title, status, requesterName: 'R', requesterEmail: 'r@busy.test', trackToken: `busy-${title}`, createdAt: at(minutes) });
    await prisma.jobRequest.createMany({
      data: [row('old approved', 'approved', 0), ...Array.from({ length: 505 }, (_, i) => row(`done ${i}`, 'done', i + 1)), row('new pending', 'pending', 600)],
    });
    const listed = ((await app.call('GET', `/workspaces/${workspaceId}/job-requests`, admin)).body as unknown as Array<{ title: string }>).map((request) => request.title);
    expect(listed[0]).toBe('old approved');
    expect(listed.at(-1)).toBe('new pending');
    // Of the finished ones, the latest are kept.
    expect(listed).toContain('done 504');
    expect(listed).not.toContain('done 0');
  });
});
