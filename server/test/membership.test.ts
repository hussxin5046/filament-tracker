import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { io, type Socket } from 'socket.io-client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { prisma } from '@/db';
import { attachRealtime, notifyWorkspace, workspaceWatchers } from '@/realtime';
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

describe('live updates after losing access', () => {
  it('stop at once for a removed member and for one who leaves, and carry on for everyone else', async () => {
    const http = createServer().listen(0);
    const server = attachRealtime(http);
    const url = `http://127.0.0.1:${(http.address() as AddressInfo).port}`;
    const workspaceId = (await prisma.workspace.create({ data: { name: 'Live' } })).id;
    const owner = await member('owner@live.test', workspaceId, 'owner');
    const tokens = { removed: await member('removed@live.test', workspaceId), left: await member('left@live.test', workspaceId), stays: await member('stays@live.test', workspaceId) };
    const heard: string[] = [];
    const sockets: Socket[] = [];
    try {
      for (const [who, token] of Object.entries(tokens)) {
        const socket = io(url, { auth: { token }, transports: ['websocket'] });
        sockets.push(socket);
        await new Promise<void>((resolve) => socket.on('connect', () => resolve()));
        socket.emit('workspace:join', workspaceId);
        socket.on('workspace:changed', () => heard.push(who));
      }
      await expect.poll(() => workspaceWatchers(workspaceId)).toBe(3);

      const { id } = await membershipOf('removed@live.test', workspaceId);
      expect((await app.call('DELETE', `/workspaces/${workspaceId}/members/${id}`, owner)).status).toBe(204);
      expect((await app.call('POST', `/workspaces/${workspaceId}/leave`, tokens.left)).status).toBe(204);
      // Let anything sent while the two were still members arrive first.
      await new Promise((resolve) => setTimeout(resolve, 100));
      heard.length = 0;

      notifyWorkspace(workspaceId);
      await expect.poll(() => heard.includes('stays')).toBe(true);
      expect(heard).toEqual(['stays']);
      expect(workspaceWatchers(workspaceId)).toBe(1);
    } finally {
      sockets.forEach((socket) => socket.disconnect());
      await server.close();
    }
  });
});
