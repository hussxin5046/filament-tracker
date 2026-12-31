import { randomBytes } from 'node:crypto';
import type { Prisma } from '@prisma/client';
import type { Db } from '@/db';

/**
 * Adding many items at once, for imports. The database has one connection, so an import that made several trips
 * per item kept every other workspace waiting; here the trips grow with the number of batches instead.
 */

const BATCH = 500;

const inBatches = <T>(rows: T[]): T[][] => Array.from({ length: Math.ceil(rows.length / BATCH) }, (_, i) => rows.slice(i * BATCH, (i + 1) * BATCH));

/** An id known before the row is written, in the same shape as the database's own (letters and digits, "c" first). */
export const newId = (): string => `c${randomBytes(12).toString('hex')}`;

/** Which of these ids an item, in any workspace, already has. */
export async function takenItemIds(db: Db, ids: string[]): Promise<Set<string>> {
  const taken = new Set<string>();
  for (const batch of inBatches([...new Set(ids)])) {
    for (const { id } of await db.item.findMany({ where: { id: { in: batch } }, select: { id: true } })) taken.add(id);
  }
  return taken;
}

/** Every spool tag in use in a workspace. */
export async function tagsInUse(db: Db, workspaceId: string): Promise<Set<string>> {
  const rows = await db.item.findMany({ where: { workspaceId, tagId: { not: null } }, select: { tagId: true } });
  return new Set(rows.map((row) => row.tagId!));
}

export type NewItem = Prisma.ItemCreateManyInput & { id: string; quantity: number };

/** Write the items, parents before their offcuts, and an audit row for the stock each one starts with. */
export async function insertItems(db: Db, items: NewItem[], userId: string | null | undefined): Promise<void> {
  for (const data of inBatches(items)) await db.item.createMany({ data });
  const movements = items
    .filter((item) => item.quantity > 0)
    .map((item) => ({ workspaceId: item.workspaceId, itemId: item.id, delta: item.quantity, balanceAfter: item.quantity, reason: 'import', userId }));
  for (const data of inBatches(movements)) await db.stockMovement.createMany({ data });
}
