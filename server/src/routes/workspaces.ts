import { Router } from 'express';
import { z } from 'zod';
import { prisma, type Db } from '@/db';
import { ownerOnly, requireAuth, ROLES, workspaceGuard } from '@/auth';
import { HttpError, notFound, param, parse } from '@/http';
import { idempotent } from '@/idempotency';
import { rateLimit } from '@/rateLimit';
import { broadcastChanges, notifyWorkspace, stopWatching } from '@/realtime';
import { registerReferenceRoutes } from '@/routes/reference';
import { describeActivity, recordActivity } from '@/services/activity';
import { hasAmounts } from '@/services/currency';
import { invitableEmail, sendInvitation, stillOpen } from '@/services/invitations';
import { addFromReference, pickSchema } from '@/services/reference';
import { MAX_MARGIN } from '@/services/projects';
import { importSnapshot, snapshotSchema } from '@/services/snapshot';
import { removeWorkspaceUploads } from '@/services/uploads';
import { getTemplate, listTemplates } from '@/templates';

export const workspacesRouter = Router();
workspacesRouter.use(requireAuth);
// After the sign-in check, before anything runs: a request repeated with the same key is answered from memory.
workspacesRouter.use(idempotent);

const workspaceInput = z.object({
  name: z.string().trim().min(1, 'Give the workspace a name').max(80),
  description: z.string().trim().max(500).optional(),
  currency: z.string().trim().toUpperCase().regex(/^[A-Z]{3}$/, 'Use a 3-letter currency code such as GBP').optional(),
  /** Profit wanted on a project as a share of its price; used to recommend a price. */
  targetMargin: z.number().min(0).max(MAX_MARGIN, `A margin can be at most ${MAX_MARGIN}%`).optional(),
  /** Price of a kilogram of filament, used for spools with no price of their own. */
  filamentPrice: z.number().min(0).optional(),
});

// ---- Templates -------------------------------------------------------------

workspacesRouter.get('/templates', (_req, res) => {
  res.json(listTemplates());
});

workspacesRouter.get('/templates/:id', (req, res) => {
  const template = getTemplate(param(req, 'id'));
  if (!template) throw notFound('Template');
  res.json(template);
});

// ---- Reference catalogue (read-only, no workspace needed) ------------------

registerReferenceRoutes(workspacesRouter);

// ---- Links on labels -------------------------------------------------------

/**
 * A QR label or NFC sticker carries only an item's or a location's id, so it stays short and says nothing to
 * a stranger. This tells a signed-in member which of their workspaces the id belongs to. Unknown ids and ids
 * in someone else's workspace look the same: not found.
 */
workspacesRouter.get('/resolve/:kind/:id', async (req, res) => {
  const kind = param(req, 'kind');
  const id = param(req, 'id');
  const mine = { members: { some: { userId: req.userId } } };
  if (kind === 'item') {
    const item = await prisma.item.findFirst({ where: { id, workspace: mine }, select: { workspaceId: true, archived: true, name: true } });
    if (!item) throw notFound('Item');
    res.json(item);
  } else if (kind === 'location') {
    const location = await prisma.location.findFirst({ where: { id, workspace: mine }, select: { workspaceId: true, name: true } });
    if (!location) throw notFound('Location');
    res.json({ ...location, archived: false });
  } else throw notFound();
});

// ---- Workspaces ------------------------------------------------------------

workspacesRouter.get('/workspaces', async (req, res) => {
  const memberships = await prisma.membership.findMany({
    where: { userId: req.userId },
    orderBy: { createdAt: 'asc' },
    include: { workspace: { include: { _count: { select: { items: true, machines: true, members: true } } } } },
  });
  res.json(
    memberships.map(({ role, workspace }) => ({
      id: workspace.id,
      name: workspace.name,
      description: workspace.description,
      currency: workspace.currency,
      targetMargin: workspace.targetMargin,
      filamentPrice: workspace.filamentPrice,
      role,
      counts: workspace._count,
    })),
  );
});

const setupInput = workspaceInput.extend({
  snapshot: z.unknown().optional(),
  /** Machines (or other catalogue entries) chosen during set-up, added after the template. */
  picks: z.array(pickSchema).max(50).optional(),
});

/** Create a workspace, optionally pre-filled from a (possibly edited) template snapshot and catalogue picks. */
workspacesRouter.post('/workspaces', async (req, res) => {
  const { snapshot: rawSnapshot, picks = [], ...rest } = parse(setupInput, req.body);
  const snapshot = rawSnapshot ? parse(snapshotSchema, rawSnapshot) : null;

  const workspace = await prisma.$transaction(
    async (tx) => {
      const created = await tx.workspace.create({
        data: { ...rest, members: { create: { userId: req.userId, role: 'owner' } } },
      });
      if (snapshot) await importSnapshot(tx, created.id, snapshot, req.userId);
      // After the template, so a machine joins the machine type the template just created.
      if (picks.length) await addFromReference(tx, created.id, { picks }, req.userId);
      return created;
    },
    { timeout: 60_000, maxWait: 10_000 },
  );
  res.status(201).json({ ...workspace, role: 'owner' });
});

/** Any member, including a viewer, may leave. Registered before the guard, which limits viewer and operator writes. */
workspacesRouter.post('/workspaces/:wid/leave', async (req, res) => {
  const workspaceId = param(req, 'wid');
  // Counting the owners and leaving happen together, so two owners leaving at once cannot both be let go.
  await prisma.$transaction(async (tx) => {
    const membership = await tx.membership.findUnique({
      where: { userId_workspaceId: { userId: req.userId, workspaceId } },
    });
    if (!membership) throw notFound('Workspace');
    if (membership.role === 'owner') {
      const owners = await tx.membership.count({ where: { workspaceId, role: 'owner' } });
      if (owners <= 1) throw new HttpError(409, 'You are the only owner. Make someone else an owner first, or delete the workspace.');
    }
    await tx.membership.delete({ where: { id: membership.id } });
  });
  stopWatching(workspaceId, req.userId);
  res.status(204).end();
});

// ---- Invitations to answer ---------------------------------------------------

workspacesRouter.get('/invitations', async (req, res) => {
  const email = await invitableEmail(req.userId);
  if (!email) return void res.json([]);
  const invitations = await prisma.invitation.findMany({
    where: { email, ...stillOpen() },
    orderBy: { createdAt: 'asc' },
    select: { id: true, role: true, workspace: { select: { name: true } }, invitedBy: { select: { name: true } } },
  });
  res.json(invitations.map(({ id, role, workspace, invitedBy }) => ({ id, role, workspace: workspace.name, invitedBy: invitedBy?.name ?? null })));
});

/** Takes the invitation away, so it can be answered once only, and only by the person it was sent to. */
async function takeInvitation(db: Db, id: string, email: string | null) {
  const invitation = email ? await db.invitation.findFirst({ where: { id, email, ...stillOpen() } }) : null;
  if (!invitation) throw notFound('Invitation');
  await db.invitation.delete({ where: { id } });
  return invitation;
}

workspacesRouter.post('/invitations/:id/accept', async (req, res) => {
  const email = await invitableEmail(req.userId);
  const workspaceId = await prisma.$transaction(async (tx) => {
    const { workspaceId, role } = await takeInvitation(tx, param(req, 'id'), email);
    const { user } = await tx.membership.upsert({
      where: { userId_workspaceId: { userId: req.userId, workspaceId } },
      create: { userId: req.userId, workspaceId, role },
      update: {},
      select: { user: { select: { name: true } } },
    });
    await tx.activityLog.create({
      data: { workspaceId, userId: req.userId, userName: user.name, action: 'member.create', entityType: 'member', summary: `Joined as ${role}`, movementIds: [] },
    });
    return workspaceId;
  });
  notifyWorkspace(workspaceId);
  res.json({ workspaceId });
});

workspacesRouter.post('/invitations/:id/decline', async (req, res) => {
  const email = await invitableEmail(req.userId);
  const { workspaceId } = await prisma.$transaction((tx) => takeInvitation(tx, param(req, 'id'), email));
  notifyWorkspace(workspaceId);
  res.status(204).end();
});

const scoped = Router({ mergeParams: true });
workspacesRouter.use('/workspaces/:wid', workspaceGuard, broadcastChanges, recordActivity, scoped);
export const workspaceScope = scoped;

// The request-link secret has its own route (/request-link); it is left out of the plain workspace record.
const workspaceFields = { id: true, name: true, description: true, currency: true, targetMargin: true, filamentPrice: true, createdAt: true } as const;

scoped.get('/', async (req, res) => {
  const workspace = await prisma.workspace.findUniqueOrThrow({ where: { id: req.workspaceId }, select: workspaceFields });
  res.json({ ...workspace, role: req.role });
});

scoped.patch('/', ownerOnly, async (req, res) => {
  const data = parse(workspaceInput.partial(), req.body);
  const where = { id: req.workspaceId };
  const workspace = await prisma.$transaction(async (tx) => {
    // Amounts are stored as plain numbers, so another currency would relabel every one of them.
    const { currency } = await tx.workspace.findUniqueOrThrow({ where, select: { currency: true } });
    if (data.currency && data.currency !== currency && (await hasAmounts(tx, req.workspaceId))) {
      throw new HttpError(409, `This workspace already holds amounts in ${currency}, so its currency cannot change. Create a new workspace to work in ${data.currency}.`);
    }
    return tx.workspace.update({ where, data, select: workspaceFields });
  });
  res.json(workspace);
});

scoped.delete('/', ownerOnly, async (req, res) => {
  await prisma.workspace.delete({ where: { id: req.workspaceId } });
  // Files sent with job requests live on disk, outside the database.
  await removeWorkspaceUploads(req.workspaceId);
  res.status(204).end();
});

// ---- Members ---------------------------------------------------------------

scoped.get('/members', async (req, res) => {
  const members = await prisma.membership.findMany({
    where: { workspaceId: req.workspaceId },
    orderBy: { createdAt: 'asc' },
    include: { user: { select: { id: true, name: true, email: true } } },
  });
  res.json(members.map((m) => ({ id: m.id, role: m.role, userId: m.userId, name: m.user.name, email: m.user.email })));
});

const roleSchema = z.enum(ROLES);

// ---- Invitations -------------------------------------------------------------

const inviteLimit = rateLimit(20, 60 * 60 * 1000, { key: (req) => `invite:${req.userId}`, message: 'That is a lot of invitations in a row. Wait an hour, then send more.' });
const invitationFields = { id: true, email: true, role: true, createdAt: true } as const;

scoped.get('/invitations', ownerOnly, async (req, res) => {
  res.json(await prisma.invitation.findMany({ where: { workspaceId: req.workspaceId, ...stillOpen() }, orderBy: { createdAt: 'asc' }, select: invitationFields }));
});

/** The answer is the same whether or not the address has an account, so this cannot be used to find out who does. */
scoped.post('/invitations', ownerOnly, inviteLimit, async (req, res) => {
  const { email, role } = parse(z.object({ email: z.string().trim().toLowerCase().max(254).pipe(z.email('Enter a valid email address')), role: roleSchema }), req.body);
  const inviter = await prisma.user.findUniqueOrThrow({ where: { id: req.userId }, select: { isGuest: true } });
  if (inviter.isGuest) throw new HttpError(403, 'Create an account to invite people. Guest sessions are temporary.');
  const from = await invitableEmail(req.userId);
  if (!from) throw new HttpError(403, 'Confirm your own email address before you invite people.');
  // Members can already see each other's addresses, so this gives nothing away.
  if (await prisma.membership.findFirst({ where: { workspaceId: req.workspaceId, user: { email } } })) {
    throw new HttpError(409, 'They are already a member of this workspace');
  }
  const again = { role, invitedById: req.userId, createdAt: new Date() };
  const invitation = await prisma.invitation.upsert({
    where: { workspaceId_email: { workspaceId: req.workspaceId, email } },
    create: { workspaceId: req.workspaceId, email, ...again },
    update: again,
    select: invitationFields,
  });
  sendInvitation(email, from);
  // Without the address: everyone in the workspace can read its activity.
  describeActivity(`Invited someone as ${role}`);
  res.status(201).json(invitation);
});

scoped.delete('/invitations/:id', ownerOnly, async (req, res) => {
  const { count } = await prisma.invitation.deleteMany({ where: { id: param(req, 'id'), workspaceId: req.workspaceId } });
  if (count !== 1) throw notFound('Invitation');
  describeActivity('Cancelled an invitation');
  res.status(204).end();
});

/** Call inside the transaction that makes the change: two owners changed at once must not both pass. */
async function assertNotLastOwner(db: Db, workspaceId: string, membershipId: string) {
  const target = await db.membership.findFirst({ where: { id: membershipId, workspaceId } });
  if (!target) throw notFound('Member');
  if (target.role === 'owner') {
    const owners = await db.membership.count({ where: { workspaceId, role: 'owner' } });
    if (owners <= 1) throw new HttpError(409, 'A workspace needs at least one owner');
  }
  return target;
}

scoped.patch('/members/:id', ownerOnly, async (req, res) => {
  const { role } = parse(z.object({ role: roleSchema }), req.body);
  const id = param(req, 'id');
  const member = await prisma.$transaction(async (tx) => {
    if (role !== 'owner') await assertNotLastOwner(tx, req.workspaceId, id);
    else if (!(await tx.membership.findFirst({ where: { id, workspaceId: req.workspaceId } }))) throw notFound('Member');
    return tx.membership.update({ where: { id }, data: { role } });
  });
  res.json({ id: member.id, role: member.role });
});

scoped.delete('/members/:id', ownerOnly, async (req, res) => {
  const id = param(req, 'id');
  const removed = await prisma.$transaction(async (tx) => {
    const target = await assertNotLastOwner(tx, req.workspaceId, id);
    await tx.membership.delete({ where: { id } });
    return target;
  });
  stopWatching(req.workspaceId, removed.userId);
  res.status(204).end();
});
