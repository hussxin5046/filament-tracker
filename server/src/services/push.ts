import { createECDH, hkdfSync } from 'node:crypto';
import { sendNotification } from 'web-push';
import { z } from 'zod';
import { prisma } from '@/db';
import { env } from '@/env';
import { appUrl } from '@/services/mail';

/**
 * Notifications on people's own phones and computers, through the push service of each one's browser. What they say is
 * encrypted for that device, so the push service cannot read it.
 */
export const ALERT_KINDS = ['spaghetti', 'fault', 'paused', 'finished'] as const;
export type AlertKind = (typeof ALERT_KINDS)[number];

/** The browser chooses the address, so only those of the real push services are ever called. */
const SERVICES = ['fcm.googleapis.com', 'push.services.mozilla.com', 'push.apple.com', 'notify.windows.com'];
const knownService = (address: string): boolean => {
  if (!URL.canParse(address)) return false;
  const { protocol, hostname, port, username } = new URL(address);
  return protocol === 'https:' && !port && !username && SERVICES.some((service) => hostname === service || hostname.endsWith(`.${service}`));
};

const key = z.string().regex(/^[\w-]+=*$/).max(200);
export const pushSubscription = z.object({
  endpoint: z.string().max(1000).refine(knownService, 'This browser uses a notification service Wrkbench does not know.'),
  keys: z.object({ p256dh: key, auth: key }),
});

/** The server's own key pair, made from JWT_SECRET so that there is nothing more to set up or keep. */
const keys = (() => {
  const pair = createECDH('prime256v1');
  pair.setPrivateKey(Buffer.from(hkdfSync('sha256', env.JWT_SECRET, '', 'wrkbench web push v1', 32)));
  return { publicKey: pair.getPublicKey().toString('base64url'), privateKey: pair.getPrivateKey().toString('base64url').padStart(43, 'A') };
})();
export const pushKey = keys.publicKey;

export interface Notice {
  title: string;
  body: string;
  /** Where pressing it goes, inside the app. */
  path: string;
  /** A later notice with the same one takes its place. */
  tag: string;
}

type Device = { id: string; endpoint: string; p256dh: string; auth: string };

export async function notifyDevice({ id, endpoint, p256dh, auth }: Device, notice: Notice): Promise<void> {
  const site = appUrl('');
  try {
    await sendNotification({ endpoint, keys: { p256dh, auth } }, JSON.stringify(notice), {
      vapidDetails: { subject: site.startsWith('https:') ? site : 'https://wrkbench.invalid', ...keys }, TTL: 6 * 3600, urgency: 'high', timeout: 10_000,
    });
  } catch (cause) {
    // Switched off on the device, or made with an older key: it will never work again.
    const status = (cause as { statusCode?: number }).statusCode;
    if (status === 404 || status === 410 || status === 403) await prisma.pushDevice.deleteMany({ where: { id } });
    else console.error('Could not send a notification', status ?? (cause as Error).message);
  }
}

/** Everyone in the workspace now who asked for one of these, on each device still signed in. */
export async function notifyWorkspace(workspaceId: string, kinds: AlertKind[], notice: Notice): Promise<void> {
  const devices = await prisma.pushDevice.findMany({ where: { user: { memberships: { some: { workspaceId } } } }, include: { user: { select: { tokenVersion: true } } } });
  await Promise.all(devices.filter((device) => device.tokenVersion === device.user.tokenVersion && device.kinds.split(',').some((kind) => (kinds as string[]).includes(kind))).map((device) => notifyDevice(device, notice)));
}
