import { api, ApiError } from '@/lib/api';

/** Notifications on this device. The browser holds the subscription; the server keeps what each device wants to hear. */
export type AlertKind = 'spaghetti' | 'fault' | 'paused' | 'finished';

export const pushSupported = (): boolean => 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;

const registration = async () => (pushSupported() ? navigator.serviceWorker.getRegistration() : undefined);
const subscribed = async () => (await registration())?.pushManager.getSubscription() ?? null;
const save = async (subscription: PushSubscription, kinds?: AlertKind[]) => (await api.put<{ kinds: AlertKind[] }>('/push', { subscription: subscription.toJSON(), kinds })).kinds;

/** What this device is set to, or null when it is off. Also tells the server that the person is signed in here again. */
export async function currentAlerts(): Promise<AlertKind[] | null> {
  const subscription = await subscribed();
  if (!subscription || Notification.permission !== 'granted') return null;
  try {
    return await save(subscription);
  } catch (error) {
    // Someone else's, or forgotten by the server.
    if (error instanceof ApiError && error.status === 404) await subscription.unsubscribe();
    return null;
  }
}

/** Switches this device on, or changes what it is told. Must follow a press: the browser may ask for permission. */
export async function setAlerts(kinds: AlertKind[]): Promise<AlertKind[]> {
  if ((await Notification.requestPermission()) !== 'granted') throw new Error('Notifications are blocked for Wrkbench. Allow them in the settings of this browser or device, then try again.');
  const existing = await subscribed();
  if (existing) return save(existing, kinds);
  const worker = await registration();
  if (!worker) throw new Error('Wrkbench is still getting ready on this device. Reload the page, then try again.');
  const { key } = await api.get<{ key: string }>('/push');
  const subscription = await worker.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
  try {
    return await save(subscription, kinds);
  } catch (error) {
    await subscription.unsubscribe();
    throw error;
  }
}

/** On signing out too: the next person on this device must not get these. */
export async function stopAlerts(): Promise<void> {
  await (await subscribed())?.unsubscribe();
}
