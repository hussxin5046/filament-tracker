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

const membershipOf = (email: string, workspaceId: string) => prisma.membership.findFirstOrThrow({ where: { workspaceId, user: { email } } });

describe('the last owner', () => {
  const pair = async (name: string) => {
    const workspaceId = (await prisma.workspace.create({ data: { name } })).id;
    const tokens = [await member(`a@${name}.test`, workspaceId, 'owner'), await member(`b@${name}.test`, workspaceId, 'owner')];
    const ids = [(await membershipOf(`a@${name}.test`, workspaceId)).id, (await membershipOf(`b@${name}.test`, workspaceId)).id];
    return { workspaceId, tokens, ids };
  };
  const owners = (workspaceId: string) => prisma.membership.count({ where: { workspaceId, role: 'owner' } });

  it('stays when both owners leave at the same moment', async () => {
    // Several times over: one try can happen to run one after the other.
    for (let round = 0; round < 8; round++) {
      const { workspaceId, tokens } = await pair(`leave${round}`);
      const answers = await Promise.all(tokens.map((token) => app.call('POST', `/workspaces/${workspaceId}/leave`, token)));
      expect(answers.map((answer) => answer.status).sort()).toEqual([204, 409]);
      expect(await owners(workspaceId)).toBe(1);
    }
  });

  it('stays when both owners step down at the same moment', async () => {
    const { workspaceId, tokens, ids } = await pair('demote');
    await Promise.all(ids.map((id, i) => app.call('PATCH', `/workspaces/${workspaceId}/members/${id}`, tokens[i], { role: 'admin' })));
    expect(await owners(workspaceId)).toBe(1);
  });

  it('stays when both owners remove each other at the same moment', async () => {
    const { workspaceId, tokens, ids } = await pair('remove');
    await Promise.all(ids.map((id, i) => app.call('DELETE', `/workspaces/${workspaceId}/members/${id}`, tokens[1 - i])));
    expect(await owners(workspaceId)).toBe(1);
  });
});
