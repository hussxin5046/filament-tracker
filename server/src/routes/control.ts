import { Router } from 'express';
import { z } from 'zod';
import { pairRequest, type ControlRequest } from '@filament-tracker/protocol';
import { prisma } from '@/db';
import { HttpError, notFound, param, parse } from '@/http';
import { askControl, controlOnline, disconnectControl } from '@/integrations/controlGateway';
import { rateLimit } from '@/rateLimit';
import { notifyWorkspaceSoon } from '@/realtime';
import { PAIRING_MINUTES, requireEnabled } from '@/routes/printers';
import { describeActivity } from '@/services/activity';
import { appUrl } from '@/services/mail';
import { hashSecret, newControlToken, newPairingCode, normalizePairingCode } from '@/services/tokens';

/**
 * Pausing a print and switching a printer's light, through the workspace's own printer control service.
 * Operators may do both (see OPERATOR_WRITES). Connecting and removing the service is for admins and owners.
 * Nothing here starts, resumes, cancels or heats anything, and the service would refuse it.
 */

const lightInput = z.object({ on: z.boolean() });

const present = async (workspaceId: string) => {
  const control = await prisma.printerControl.findUnique({ where: { workspaceId } });
  return {
    /** A service has used its set-up code. */
    paired: !!control?.tokenHash,
    online: controlOnline(workspaceId),
    version: control?.version ?? '',
    lastSeenAt: control?.lastSeenAt ?? null,
  };
};

export function registerControlRoutes(router: Router): void {
  router.get('/printer-control', async (req, res) => {
    requireEnabled();
    res.json(await present(req.workspaceId));
  });

  /** A one-time code to type into the service's own page. One already connected stays so until the code is used. */
  router.post('/printer-control/pairing', async (req, res) => {
    requireEnabled();
    const user = await prisma.user.findUniqueOrThrow({ where: { id: req.userId }, select: { isGuest: true } });
    if (user.isGuest) throw new HttpError(403, 'Create an account to connect printer control. Guest sessions are temporary.');
    const code = newPairingCode();
    const waiting = { pairingHash: hashSecret(normalizePairingCode(code)), pairingExpiresAt: new Date(Date.now() + PAIRING_MINUTES * 60_000) };
    await prisma.printerControl.upsert({ where: { workspaceId: req.workspaceId }, create: { workspaceId: req.workspaceId, ...waiting }, update: waiting });
    describeActivity('Made a set-up code for printer control');
    res.status(201).json({ code, expiresAt: waiting.pairingExpiresAt, server: appUrl('') });
  });

  router.delete('/printer-control', async (req, res) => {
    requireEnabled();
    await prisma.printerControl.deleteMany({ where: { workspaceId: req.workspaceId } });
    disconnectControl(req.workspaceId);
    describeActivity('Disconnected printer control');
    res.status(204).end();
  });

  const send = async (workspaceId: string, userId: string, id: string, request: (serial: string) => ControlRequest, done: (name: string) => string, tried: (name: string) => string) => {
    requireEnabled();
    const link = await prisma.printerLink.findFirst({ where: { id, workspaceId }, select: { serial: true, machineId: true, machine: { select: { name: true } } } });
    if (!link) throw notFound('Printer');
    const user = await prisma.user.findUniqueOrThrow({ where: { id: userId }, select: { isGuest: true } });
    if (user.isGuest) throw new HttpError(403, 'Create an account to control a printer. Guest sessions cannot.');
    const reply = await askControl(workspaceId, request(link.serial));
    const { name } = link.machine;
    const words = { accepted: done(name), refused: `${tried(name)}, but it was not done`, unknown: `${tried(name)}, and it is not known whether it was done` };
    describeActivity(words[reply.result], { type: 'machine', id: link.machineId });
    return reply;
  };

  // PUT, not POST: the browser gives a POST a retry key, and a repeat could then be answered with an older success.
  router.put('/printers/:id/pause', async (req, res) => {
    res.json(await send(req.workspaceId, req.userId, param(req, 'id'), (serial) => ({ action: 'pause', serial }), (name) => `Paused the print on ${name}`, (name) => `Asked ${name} to pause`));
  });

  router.put('/printers/:id/light', async (req, res) => {
    const { on } = parse(lightInput, req.body);
    const way = on ? 'on' : 'off';
    res.json(await send(req.workspaceId, req.userId, param(req, 'id'), (serial) => ({ action: 'light', serial, on }), (name) => `Turned the light of ${name} ${way}`, (name) => `Asked ${name} to turn its light ${way}`));
  });
}

// ---- Pairing: the one route the service calls before it has a token -----------------------

export const controlRouter = Router();

controlRouter.post('/pair', rateLimit(10, 10 * 60_000), async (req, res) => {
  requireEnabled();
  const input = parse(pairRequest, req.body);
  const token = newControlToken();
  // Claimed in one conditional write, so a code works once. An earlier token stops working here.
  const claimed = await prisma.printerControl.updateMany({
    where: { pairingHash: hashSecret(normalizePairingCode(input.code)), pairingExpiresAt: { gt: new Date() } },
    data: { pairingHash: null, pairingExpiresAt: null, tokenHash: hashSecret(token), version: input.version },
  });
  if (claimed.count !== 1) throw new HttpError(400, 'That set-up code is not valid or has run out. Make a new one in Settings, Printers.');
  const { workspaceId, workspace } = await prisma.printerControl.findUniqueOrThrow({ where: { tokenHash: hashSecret(token) }, select: { workspaceId: true, workspace: { select: { name: true } } } });
  disconnectControl(workspaceId);
  notifyWorkspaceSoon(workspaceId);
  res.json({ token, workspaceName: workspace.name });
});
