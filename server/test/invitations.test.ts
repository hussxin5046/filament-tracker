import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { prisma } from '@/db';
import { env } from '@/env';
import { removeUsers } from '@/services/accounts';
import { forgetOldInvitations, INVITATION_DAYS } from '@/services/invitations';
import { member, startApp } from './http';

/** The tests have no mail server, so emails are printed and read back from there. */
let app: Awaited<ReturnType<typeof startApp>>;
const printed: string[] = [];
beforeAll(async () => {
  vi.spyOn(console, 'log').mockImplementation((...parts: unknown[]) => void printed.push(parts.join(' ')));
  app = await startApp();
});
afterEach(() => {
  env.EMAIL_CONFIRMATION = 'auto';
  printed.length = 0;
});
afterAll(async () => {
  vi.restoreAllMocks();
  await app.close();
  await prisma.$disconnect();
});

let count = 0;
async function workshop() {
  const n = count++;
  const { id } = await prisma.workspace.create({ data: { name: `Workshop ${n}` } });
  const owner = await member(`owner${n}@invite.test`, id, 'owner');
  return { id, owner, invite: (email: string, role = 'operator') => app.call('POST', `/workspaces/${id}/invitations`, owner, { email, role }) };
}
const mine = async (token: string) => (await app.call('GET', '/invitations', token)).body as unknown as Array<{ id: string; role: string; workspace: string; invitedBy: string }>;
const members = (workspaceId: string) => prisma.membership.count({ where: { workspaceId } });

describe('inviting someone to a workspace', () => {
  it('answers the same whether or not the address has an account, and never gives a name', async () => {
    const { id, invite } = await workshop();
    await member('registered@invite.test', null);
    const known = await invite('Registered@invite.test');
    const unknown = await invite('nobody@invite.test');
    expect([known.status, unknown.status]).toEqual([201, 201]);
    const shape = (body: Record<string, unknown> | null) => ({ ...body, id: '', email: '', createdAt: '' });
    expect(shape(known.body)).toEqual(shape(unknown.body));
    expect(Object.keys(known.body!).sort()).toEqual(['createdAt', 'email', 'id', 'role']);
    // Both get the same email, so that says nothing either.
    const mail = (to: string) => printed.find((text) => text.includes(`To: ${to}`))?.replaceAll(to, '');
    expect(mail('registered@invite.test')).toBeTruthy();
    expect(mail('registered@invite.test')).toBe(mail('nobody@invite.test'));
    expect(await members(id)).toBe(1);
  });

  it('no longer adds anyone without asking them', async () => {
    const { id, owner } = await workshop();
    await member('unasked@invite.test', null);
    expect((await app.call('POST', `/workspaces/${id}/members`, owner, { email: 'unasked@invite.test', role: 'viewer' })).status).toBe(404);
    expect(await members(id)).toBe(1);
  });

  it('lets the invited person join with the role offered, once', async () => {
    const { id, invite } = await workshop();
    const guest = await member('joiner@invite.test', null);
    await invite('joiner@invite.test', 'viewer');
    // Asking again changes the role on the same invitation.
    await invite('joiner@invite.test', 'admin');
    const [invitation, ...others] = await mine(guest);
    expect(others).toEqual([]);
    expect(invitation).toMatchObject({ role: 'admin', workspace: expect.stringMatching(/^Workshop/) as string, invitedBy: expect.stringMatching(/^owner/) as string });
    expect((await app.call('GET', `/workspaces/${id}`, guest)).status).toBe(404);

    expect(await app.call('POST', `/invitations/${invitation.id}/accept`, guest)).toEqual({ status: 200, body: { workspaceId: id } });
    expect((await app.call('GET', `/workspaces/${id}`, guest)).body?.role).toBe('admin');
    expect((await app.call('POST', `/invitations/${invitation.id}/accept`, guest)).status).toBe(404);
    expect(await mine(guest)).toEqual([]);
    expect((await invite('joiner@invite.test')).status).toBe(409);
    expect(await prisma.activityLog.findFirst({ where: { workspaceId: id, userName: 'joiner' } })).toMatchObject({ summary: 'Joined as admin' });
  });

  it('lets them decline, and lets nobody else answer', async () => {
    const { id, invite } = await workshop();
    const invited = await member('decliner@invite.test', null);
    const stranger = await member('stranger@invite.test', null);
    await invite('decliner@invite.test');
    const [invitation] = await mine(invited);
    expect(await mine(stranger)).toEqual([]);
    expect((await app.call('POST', `/invitations/${invitation.id}/accept`, stranger)).status).toBe(404);
    expect((await app.call('POST', `/invitations/${invitation.id}/decline`, stranger)).status).toBe(404);
    expect((await app.call('POST', `/invitations/${invitation.id}/decline`, invited)).status).toBe(204);
    expect((await app.call('POST', `/invitations/${invitation.id}/accept`, invited)).status).toBe(404);
    expect(await members(id)).toBe(1);
  });

  it('is for owners, who can see and cancel what is waiting', async () => {
    const { id, owner, invite } = await workshop();
    const admin = await member('admin@invite.test', id, 'admin');
    expect((await app.call('POST', `/workspaces/${id}/invitations`, admin, { email: 'x@invite.test', role: 'viewer' })).status).toBe(403);
    expect((await app.call('GET', `/workspaces/${id}/invitations`, admin)).status).toBe(403);
    const sent = await invite('waiting@invite.test');
    expect((await app.call('GET', `/workspaces/${id}/invitations`, owner)).body).toEqual([sent.body]);
    const other = await workshop();
    expect((await app.call('DELETE', `/workspaces/${other.id}/invitations/${sent.body!.id as string}`, other.owner)).status).toBe(404);
    expect((await app.call('DELETE', `/workspaces/${id}/invitations/${sent.body!.id as string}`, owner)).status).toBe(204);
    expect(await mine(await member('waiting@invite.test', null))).toEqual([]);
    // Everyone in the workspace can read its activity, so the address is not written there.
    const log = await prisma.activityLog.findMany({ where: { workspaceId: id } });
    expect(log.map((entry) => entry.summary).sort()).toEqual(['Cancelled an invitation', 'Invited someone as operator']);
  });

  it('is refused to guests, and to an owner whose own address is not confirmed', async () => {
    const guest = (await app.call('POST', '/auth/guest', '')).body?.token as string;
    const [own] = (await app.call('GET', '/workspaces', guest)).body as unknown as Array<{ id: string }>;
    printed.length = 0;
    expect((await app.call('POST', `/workspaces/${own.id}/invitations`, guest, { email: 'x@invite.test', role: 'viewer' })).status).toBe(403);

    const { id, owner, invite } = await workshop();
    await prisma.user.updateMany({ where: { memberships: { some: { workspaceId: id } } }, data: { emailVerifiedAt: null } });
    env.EMAIL_CONFIRMATION = 'on';
    expect((await invite('x@invite.test')).status).toBe(403);
    expect((await app.call('GET', `/workspaces/${id}/invitations`, owner)).body).toEqual([]);
    expect(printed).toEqual([]);
  });

  it('stops after 20 in an hour', async () => {
    const { invite } = await workshop();
    for (let n = 0; n < 20; n++) expect((await invite(`person${n}@invite.test`)).status).toBe(201);
    expect((await invite('one-more@invite.test')).status).toBe(429);
  });

  it('runs out after a while, and goes with the account it was sent to', async () => {
    const { id, invite } = await workshop();
    const late = await member('late@invite.test', null);
    await invite('late@invite.test');
    const [invitation] = await mine(late);
    await prisma.invitation.updateMany({ where: { workspaceId: id }, data: { createdAt: new Date(Date.now() - (INVITATION_DAYS + 1) * 86_400_000) } });
    expect(await mine(late)).toEqual([]);
    expect((await app.call('POST', `/invitations/${invitation.id}/accept`, late)).status).toBe(404);
    await forgetOldInvitations();
    expect(await prisma.invitation.count({ where: { workspaceId: id } })).toBe(0);

    await invite('late@invite.test');
    await removeUsers([(await prisma.user.findUniqueOrThrow({ where: { email: 'late@invite.test' } })).id]);
    expect(await prisma.invitation.count({ where: { workspaceId: id } })).toBe(0);
  });
});
