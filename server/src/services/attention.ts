import type { Db } from '@/db';
import { buildSchedule } from '@/services/maintenance';
import { isLow } from '@/services/reorder';

/** What needs someone's attention anywhere in the workspace, as two counts for a status light. */
export interface Attention {
  /** Items below their minimum, counted as the reorder list does: archived items and remnants are left out. */
  low: number;
  /** Maintenance tasks past due, one for each machine a task covers. */
  overdue: number;
}

/** How long counts are reused. Boards poll every 10 seconds, and neither count needs to be that fresh. */
export const ATTENTION_MS = 60_000;

const kept = new Map<string, { counts: Promise<Attention>; until: number }>();

async function count(db: Db, workspaceId: string): Promise<Attention> {
  const [items, schedule] = await Promise.all([
    db.item.findMany({ where: { workspaceId, archived: false, isRemnant: false }, select: { quantity: true, minQuantity: true } }),
    buildSchedule(db, workspaceId),
  ]);
  return { low: items.filter(isLow).length, overdue: schedule.filter((entry) => entry.status === 'overdue').length };
}

/** The workspace's counts, at most a minute old. Every board of a workspace shares them. */
export function attentionFor(db: Db, workspaceId: string): Promise<Attention> {
  const now = Date.now();
  const known = kept.get(workspaceId);
  if (known && known.until > now) return known.counts;
  // Old counts are dropped here, so workspaces whose boards are gone do not pile up.
  for (const [id, entry] of kept) if (entry.until <= now) kept.delete(id);
  const entry = { counts: count(db, workspaceId), until: now + ATTENTION_MS };
  kept.set(workspaceId, entry);
  // A count that failed is not kept: the next poll tries again.
  entry.counts.catch(() => {
    if (kept.get(workspaceId) === entry) kept.delete(workspaceId);
  });
  return entry.counts;
}
