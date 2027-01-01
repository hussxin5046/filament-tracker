import { describe, expect, it, vi } from 'vitest';
import { sendNotification } from 'web-push';
import { prisma } from '@/db';
import { alertFor } from '@/integrations/alerts';
import { emptyReading, type PrinterError, type PrinterPhase, type PrinterReading } from '@/integrations/types';
import { notifyWorkspace, pushSubscription } from '@/services/push';

vi.mock('web-push', () => ({ sendNotification: vi.fn() }));

const error = (code: string, severity: PrinterError['severity'] = 'error'): PrinterError => ({ kind: 'hms', code, severity, message: `About ${code}.`, url: null });
const reading = (phase: PrinterPhase, ...errors: PrinterError[]): PrinterReading => ({
  ...emptyReading(), phase, errors, print: { name: 'Hook', kind: 'print', progress: 50, layer: 1, totalLayers: 2, remainingMinutes: 5 },
});
const told = (before: PrinterReading, now: PrinterReading, { asked = false, quiet = [] as string[] } = {}) => alertFor(before, now, { machine: 'X2D', asked, quiet: (code) => quiet.includes(code) });
const SPAGHETTI = error('0300_8003');

describe('what people are told about a print', () => {
  it('names spaghetti, whether or not the printer paused for it, and says it once', () => {
    expect(told(reading('printing'), reading('paused', SPAGHETTI))?.kinds).toEqual(['spaghetti', 'paused']);
    expect(told(reading('printing'), reading('printing', SPAGHETTI))).toMatchObject({ kinds: ['spaghetti'], body: expect.stringContaining('still printing') });
    expect(told(reading('printing', SPAGHETTI), reading('printing', SPAGHETTI))).toBeNull();
    expect(told(reading('printing'), reading('printing', SPAGHETTI), { quiet: ['0300_8003'] })).toBeNull();
  });

  it('tells of a pause nobody pressed, with the reason, and not of one somebody did', () => {
    expect(told(reading('printing'), reading('paused', error('0300_0001')))).toMatchObject({ kinds: ['paused', 'fault'], body: 'Hook. About 0300_0001.' });
    expect(told(reading('printing'), reading('paused', error('0300_8001', 'info')))).toBeNull();
    expect(told(reading('printing'), reading('paused'), { asked: true })).toBeNull();
  });

  it('tells how a print ended, unless it was cancelled, and nothing about an idle printer', () => {
    expect(told(reading('printing'), reading('finished'))?.kinds).toEqual(['finished']);
    expect(told(reading('printing'), reading('failed'))?.kinds).toEqual(['fault']);
    expect(told(reading('printing'), reading('failed', error('0300_400C', 'info')))).toBeNull();
    expect(told(reading('idle'), reading('idle', error('0300_0001')))).toBeNull();
  });
});

describe('who is told', () => {
  it('is only members who asked for it, on devices still signed in', async () => {
    const stamp = `${Date.now()}`;
    const workspace = await prisma.workspace.create({ data: { name: 'Alerts', currency: 'GBP' } });
    const person = async (name: string, { member = true, kinds = 'paused', tokenVersion = 0 } = {}) => {
      const user = await prisma.user.create({ data: { email: `${name}-${stamp}@alerts.test`, name, passwordHash: 'x', ...(member ? { memberships: { create: { workspaceId: workspace.id, role: 'viewer' } } } : {}) } });
      await prisma.pushDevice.create({ data: { userId: user.id, endpoint: `https://web.push.apple.com/${name}-${stamp}`, p256dh: 'p', auth: 'a', kinds, tokenVersion } });
    };
    await person('yes');
    await person('outsider', { member: false });
    await person('finished-only', { kinds: 'finished' });
    await person('signed-out', { tokenVersion: -1 });
    const send = vi.mocked(sendNotification).mockRejectedValue(Object.assign(new Error('gone'), { statusCode: 410 }));
    const notice = { title: 't', body: 'b', path: '/machines', tag: 'x' };
    await notifyWorkspace(workspace.id, ['paused', 'fault'], notice);
    expect(send.mock.calls.map(([{ endpoint }]) => endpoint)).toEqual([`https://web.push.apple.com/yes-${stamp}`]);
    // The phone had switched them off, so it is forgotten.
    await notifyWorkspace(workspace.id, ['paused'], notice);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('never calls an address that is not a push service', () => {
    const ok = (endpoint: string) => pushSubscription.safeParse({ endpoint, keys: { p256dh: 'p', auth: 'a' } }).success;
    expect(ok('https://fcm.googleapis.com/fcm/send/abc')).toBe(true);
    for (const bad of ['http://fcm.googleapis.com/x', 'https://fcm.googleapis.com:8443/x', 'https://localhost/x', 'https://fcm.googleapis.com.example.com/x', 'https://a@fcm.googleapis.com/']) expect(ok(bad)).toBe(false);
  });
});
