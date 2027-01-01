import { Router, raw } from 'express';
import { z } from 'zod';
import { DIRECTIONS, FANS, FILE_MAX_BYTES, FILE_PIECE_BYTES, HEATERS, SPAGHETTI_LEVELS, SPEEDS, controlTask, pairRequest, passkeyAnswer, type ControlQuestion, type ControlRequest } from '@filament-tracker/protocol';
import { prisma } from '@/db';
import { HttpError, notFound, param, parse } from '@/http';
import { askApproval, askControl, askControlFiles, controlOnline, controlTakesFiles, disconnectControl } from '@/integrations/controlGateway';
import { bambuModelName } from '@/integrations/bambu/models';
import { pauseAsked } from '@/integrations/registry';
import { rateLimit } from '@/rateLimit';
import { notifyWorkspaceSoon } from '@/realtime';
import { PAIRING_MINUTES, requireEnabled } from '@/routes/printers';
import { describeActivity } from '@/services/activity';
import { appUrl } from '@/services/mail';
import { passkeySite } from '@/services/passkeys';
import { hashSecret, newControlToken, newPairingCode, normalizePairingCode } from '@/services/tokens';

/**
 * Pausing a print, a printer's light, speed, fans and movement, and adding sliced files, through the workspace's own
 * printer control service. Operators may do all of it (see OPERATOR_WRITES). Connecting and removing the service is for admins and owners.
 * Starting, resuming, stopping, heating, drying and changing filament need the person's passkey as well. The service checks
 * that itself, against passkeys trusted on its own page, so nothing here can approve anything.
 */

const lightInput = z.object({ on: z.boolean() });
const speedInput = z.object({ speed: z.enum(SPEEDS) });
const fanInput = z.object({ fan: z.enum(FANS), percent: z.number().int().min(0).max(100).multipleOf(10) });
const moveInput = z.object({ direction: z.enum(DIRECTIONS), mm: z.union([z.literal(1), z.literal(10)]) });
const coolInput = z.object({ heater: z.enum(HEATERS) });
const dryInput = z.object({ unit: z.number().int().min(0).max(255) });
/** Questions waiting for an answer, by the service's id for them. It has its own, shorter, time limit. */
const asked = new Map<string, { userId: string; linkId: string; machineId: string; title: string; until: number; print?: { title: string; jobId: string | null; filaments: NonNullable<ControlQuestion['filaments']> } }>();
const ASKED_MS = 5 * 60_000;
const FAN_NAMES = { part: 'part fan', aux: 'aux fan', aux2: 'second aux fan', exhaust: 'exhaust fan' };

const present = async (workspaceId: string) => {
  const control = await prisma.printerControl.findUnique({ where: { workspaceId } });
  return {
    /** A service has used its set-up code. */
    paired: !!control?.tokenHash,
    online: controlOnline(workspaceId),
    /** It is connected and new enough to list and take sliced files. */
    files: controlTakesFiles(workspaceId),
    version: control?.version ?? '',
    lastSeenAt: control?.lastSeenAt ?? null,
  };
};

const noGuests = async (userId: string) => {
  const user = await prisma.user.findUniqueOrThrow({ where: { id: userId }, select: { isGuest: true } });
  if (user.isGuest) throw new HttpError(403, 'Create an account to use printer control. Guest sessions cannot.');
};

const beginInput = z.object({ name: z.string().min(1).max(300), bytes: z.number().int().min(1).max(FILE_MAX_BYTES, 'That file is too big. The limit is 500 MB.') });
const uploadId = z.uuid();
const offsetInput = z.coerce.number().int().min(0);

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
    await noGuests(userId);
    const reply = await askControl(workspaceId, request(link.serial));
    const { name } = link.machine;
    const words = { accepted: done(name), refused: `${tried(name)}, but it was not done`, unknown: `${tried(name)}, and it is not known whether it was done` };
    describeActivity(words[reply.result], { type: 'machine', id: link.machineId });
    return reply;
  };

  // PUT, not POST: the browser gives a POST a retry key, and a repeat could then be answered with an older success.
  router.put('/printers/:id/pause', async (req, res) => {
    const answer = await send(req.workspaceId, req.userId, param(req, 'id'), (serial) => ({ action: 'pause', serial }), (name) => `Paused the print on ${name}`, (name) => `Asked ${name} to pause`);
    if (answer.result !== 'refused') pauseAsked(param(req, 'id'));
    res.json(answer);
  });

  router.put('/printers/:id/light', async (req, res) => {
    const { on } = parse(lightInput, req.body);
    const way = on ? 'on' : 'off';
    res.json(await send(req.workspaceId, req.userId, param(req, 'id'), (serial) => ({ action: 'light', serial, on }), (name) => `Turned the light of ${name} ${way}`, (name) => `Asked ${name} to turn its light ${way}`));
  });

  router.put('/printers/:id/speed', async (req, res) => {
    const { speed } = parse(speedInput, req.body);
    res.json(await send(req.workspaceId, req.userId, param(req, 'id'), (serial) => ({ action: 'speed', serial, speed }), (name) => `Set ${name} to ${speed} speed`, (name) => `Asked ${name} for ${speed} speed`));
  });

  router.put('/printers/:id/fan', async (req, res) => {
    const { fan, percent } = parse(fanInput, req.body);
    res.json(await send(req.workspaceId, req.userId, param(req, 'id'), (serial) => ({ action: 'fan', serial, fan, percent }), (name) => `Set the ${FAN_NAMES[fan]} of ${name} to ${percent} %`, (name) => `Asked ${name} to set its ${FAN_NAMES[fan]} to ${percent} %`));
  });

  router.put('/printers/:id/home', async (req, res) => {
    res.json(await send(req.workspaceId, req.userId, param(req, 'id'), (serial) => ({ action: 'home', serial }), (name) => `Sent ${name} to its home position`, (name) => `Asked ${name} to go to its home position`));
  });

  router.put('/printers/:id/move', async (req, res) => {
    const { direction, mm } = parse(moveInput, req.body);
    res.json(await send(req.workspaceId, req.userId, param(req, 'id'), (serial) => ({ action: 'move', serial, direction, mm }), (name) => `Moved ${name} ${direction} ${mm} mm`, (name) => `Asked ${name} to move ${direction} ${mm} mm`));
  });

  router.put('/printers/:id/cool', async (req, res) => {
    const { heater } = parse(coolInput, req.body);
    const part = heater === 'left' || heater === 'right' ? `${heater} nozzle` : heater;
    res.json(await send(req.workspaceId, req.userId, param(req, 'id'), (serial) => ({ action: 'cool', serial, heater }), (name) => `Turned off the ${part} heater of ${name}`, (name) => `Asked ${name} to turn off its ${part} heater`));
  });

  router.put('/printers/:id/stop-drying', async (req, res) => {
    const { unit } = parse(dryInput, req.body);
    const ams = unit >= 128 ? `AMS HT ${unit - 127}` : `AMS ${unit + 1}`;
    res.json(await send(req.workspaceId, req.userId, param(req, 'id'), (serial) => ({ action: 'stop_drying', serial, unit }), (name) => `Stopped drying in ${ams} of ${name}`, (name) => `Asked ${name} to stop drying in ${ams}`));
  });

  router.put('/printers/:id/spaghetti', async (req, res) => {
    const { level } = parse(z.object({ level: z.enum(SPAGHETTI_LEVELS) }), req.body);
    res.json(await send(req.workspaceId, req.userId, param(req, 'id'), (serial) => ({ action: 'spaghetti', serial, level }), (name) => `Set spaghetti detection on ${name} to ${level}`, (name) => `Asked ${name} to set spaghetti detection to ${level}`));
  });

  // ---- With a passkey: first the service's question, then the person's signed answer ----

  const passkeysOf = async (userId: string) => {
    const site = passkeySite();
    return site ? prisma.passkey.findMany({ where: { userId, site: site.id } }) : [];
  };

  router.put('/printers/:id/ask', async (req, res) => {
    requireEnabled();
    const { task, jobId } = parse(z.object({ task: controlTask, jobId: z.string().optional() }), req.body);
    await noGuests(req.userId);
    const link = await prisma.printerLink.findFirst({ where: { id: param(req, 'id'), workspaceId: req.workspaceId }, select: { id: true, serial: true, machineId: true } });
    if (!link) throw notFound('Printer');
    if (jobId && !(await prisma.job.count({ where: { id: jobId, workspaceId: req.workspaceId, OR: [{ machineId: link.machineId }, { machineId: null }], status: { in: ['planned', 'in_progress'] }, runs: { none: {} } } }))) {
      throw new HttpError(409, 'That job cannot be printed here: it is finished, has been printed already, or belongs to another machine.');
    }
    const passkeys = await passkeysOf(req.userId);
    const { question, page, approve } = await askApproval(req.workspaceId, { action: 'ask', serial: link.serial, task, passkeys: passkeys.map(({ credentialId }) => credentialId) });
    for (const [id, { until }] of asked) if (until < Date.now()) asked.delete(id);
    const print = question.print ? { title: question.print, jobId: jobId ?? null, filaments: question.filaments ?? [] } : undefined;
    if (approve) asked.set(approve.id, { print, userId: req.userId, linkId: link.id, machineId: link.machineId, title: question.title.replace(/\?$/, ''), until: Date.now() + ASKED_MS });
    res.json({ question, page, approve, hasPasskey: passkeys.length > 0 });
  });

  router.put('/printers/:id/approve', async (req, res) => {
    requireEnabled();
    const { id, passkey } = parse(z.object({ id: z.uuid(), passkey: passkeyAnswer }), req.body);
    const question = asked.get(id);
    // Only by the person who was asked, with a passkey of their own, for the printer they were asked about.
    if (question?.userId !== req.userId || question.linkId !== param(req, 'id') || !(await passkeysOf(req.userId)).some(({ credentialId }) => credentialId === passkey.id)) {
      throw new HttpError(409, 'Nothing was sent: that question is no longer open. Try again.');
    }
    asked.delete(id);
    // Saved first, so that neither a restart nor a lost answer can leave a print without its job and spools.
    const { print, linkId } = question;
    if (print) await prisma.printStart.create({ data: { id, printerLinkId: linkId, ...print } });
    const undo = () => prisma.printStart.deleteMany({ where: { id, runId: null } });
    const reply = await askApproval(req.workspaceId, { action: 'answer', id, passkey }).catch(async (cause: unknown) => {
      await undo(); // it only fails when nothing was sent
      throw cause;
    });
    if (reply.result === 'refused') await undo();
    // A printer starts one print at a time, so an earlier start still waiting for its print came to nothing.
    else if (print && reply.result === 'accepted') await prisma.printStart.deleteMany({ where: { printerLinkId: linkId, runId: null, id: { not: id } } });
    if (print?.jobId && reply.result !== 'refused') await prisma.job.updateMany({ where: { id: print.jobId, machineId: null }, data: { machineId: question.machineId } });
    const words = { accepted: '', refused: ', but it was not done', unknown: ', and it is not known whether it was done' };
    describeActivity(`Approved with a passkey: ${question.title}${words[reply.result]}`, { type: 'machine', id: question.machineId });
    res.json(reply);
  });

  /** Sends the person's own passkeys to the service, where its owner trusts them or does not. Only the public half exists here. */
  router.put('/printer-control/passkeys', async (req, res) => {
    requireEnabled();
    await noGuests(req.userId);
    const site = passkeySite();
    const passkeys = await passkeysOf(req.userId);
    if (!site || !passkeys.length) throw new HttpError(400, 'You have no passkey that works at this address. Add one in your account settings first.');
    const { name: person } = await prisma.user.findUniqueOrThrow({ where: { id: req.userId }, select: { name: true } });
    for (const { credentialId, publicKey, name } of passkeys) {
      await askApproval(req.workspaceId, { action: 'offer', id: credentialId, publicKey: Buffer.from(publicKey).toString('base64url'), site: site.id, origins: site.origins, name: name.slice(0, 60), person: person.slice(0, 100) });
    }
    describeActivity('Asked printer control to trust their passkey');
    res.status(204).end();
  });

  // ---- Sliced files. They live with the service; nothing is stored here. ----

  router.get('/printer-control/files', async (req, res) => {
    requireEnabled();
    await noGuests(req.userId);
    const { page, files } = await askControlFiles(req.workspaceId, { action: 'list' });
    res.json({
      page,
      files: files.map((file) => ({ ...file, plates: file.plates.map(({ printerCode, ...plate }) => ({ ...plate, printer: bambuModelName(printerCode) })) })),
    });
  });

  router.get('/printer-control/files/:key/picture', async (req, res) => {
    requireEnabled();
    await noGuests(req.userId);
    const key = parse(z.string().regex(/^[0-9a-f]{16}$/), param(req, 'key'));
    const { picture } = await askControlFiles(req.workspaceId, { action: 'picture', key });
    // The key changes with the file, so the browser may keep the picture.
    res.set({ 'Content-Type': 'image/png', 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'private, max-age=86400, immutable' }).send(Buffer.from(picture));
  });

  // A file is sent in pieces, each passed straight on. Only the last step, which keeps it, is written in Activity.
  router.put('/printer-control/uploads', async (req, res) => {
    requireEnabled();
    await noGuests(req.userId);
    const { id } = await askControlFiles(req.workspaceId, { action: 'begin', ...parse(beginInput, req.body), by: req.userId });
    res.json({ id });
  });

  router.put('/printer-control/uploads/:id', raw({ type: 'application/octet-stream', limit: FILE_PIECE_BYTES }), async (req, res) => {
    requireEnabled();
    if (!Buffer.isBuffer(req.body) || req.body.length === 0) throw new HttpError(400, 'There was nothing in that piece');
    const { offset } = await askControlFiles(req.workspaceId, { action: 'piece', id: parse(uploadId, param(req, 'id')), offset: parse(offsetInput, req.query.offset), data: req.body });
    res.json({ offset });
  });

  router.put('/printer-control/files/:id', async (req, res) => {
    requireEnabled();
    const { name } = await askControlFiles(req.workspaceId, { action: 'finish', id: parse(uploadId, param(req, 'id')) });
    describeActivity(`Added the sliced file ${name}`);
    res.json({ name });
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
