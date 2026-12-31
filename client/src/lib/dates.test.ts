import { afterEach, describe, expect, it, vi } from 'vitest';
import { formatDate } from '@/lib/format';

afterEach(() => vi.unstubAllEnvs());

describe('a date with no time', () => {
  it('is the same day in every time zone', () => {
    for (const zone of ['Europe/London', 'America/New_York', 'America/Los_Angeles', 'Pacific/Auckland']) {
      vi.stubEnv('TZ', zone);
      expect([zone, formatDate('2026-03-01')]).toEqual([zone, new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short', year: 'numeric' }).format(new Date(2026, 2, 1))]);
    }
  });

  it('leaves a moment in time in the reader\'s own zone', () => {
    vi.stubEnv('TZ', 'America/New_York');
    expect(formatDate('2026-03-01T02:00:00Z')).toMatch(/28/);
  });
});
