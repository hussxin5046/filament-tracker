import { Router } from 'express';
import { z } from 'zod';
import { requireAuth } from '@/auth';
import { prisma } from '@/db';
import { HttpError, notFound, parse } from '@/http';
import { rateLimit } from '@/rateLimit';
import { ALERT_KINDS, notifyDevice, pushKey, pushSubscription } from '@/services/push';

/** Notifications on this device, under /api/push: about the signed-in person's own devices only. */
export const pushRouter = Router();
pushRouter.use(rateLimit(60, 15 * 60 * 1000), requireAuth);

const MAX_DEVICES = 10;
const saveInput = z.object({ subscription: pushSubscription, kinds: z.array(z.enum(ALERT_KINDS)).min(1, 'Choose at least one').optional() });

pushRouter.get('/', (_req, res) => {
  res.json({ key: pushKey });
});

/** With `kinds`, switches this device on or changes its choices. Without, says what it is set to, or 404 when it is not this person's. */
pushRouter.put('/', async (req, res) => {
  const { subscription: { endpoint, keys }, kinds } = parse(saveInput, req.body);
  const user = await prisma.user.findUniqueOrThrow({ where: { id: req.userId }, select: { isGuest: true, tokenVersion: true } });
  if (user.isGuest) throw new HttpError(403, 'Create an account to get notifications. Guest sessions cannot.');
  const own = await prisma.pushDevice.findFirst({ where: { endpoint, userId: req.userId } });
  if (!kinds && !own) throw notFound('Device');
  const data = { userId: req.userId, ...keys, tokenVersion: user.tokenVersion, ...(kinds ? { kinds: kinds.join() } : {}) };
  const device = own
    ? await prisma.pushDevice.update({ where: { id: own.id }, data })
    : await prisma.pushDevice.upsert({ where: { endpoint }, create: { endpoint, ...data, kinds: kinds!.join() }, update: data });
  if (!own) {
    const old = await prisma.pushDevice.findMany({ where: { userId: req.userId }, orderBy: { createdAt: 'desc' }, skip: MAX_DEVICES, select: { id: true } });
    await prisma.pushDevice.deleteMany({ where: { id: { in: old.map(({ id }) => id) } } });
    void notifyDevice(device, { title: 'Notifications are on', body: 'This device will tell you about your printers.', path: '/machines', tag: 'on' });
  }
  res.json({ kinds: device.kinds.split(',') });
});
