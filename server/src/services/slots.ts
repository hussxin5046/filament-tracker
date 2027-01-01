import type { Prisma } from '@prisma/client';
import type { Db, Json } from '@/db';

/**
 * Put an item in a slot. The only way a slot gets one, whoever did it: a member, a scan, or the printer itself.
 * An item sits in one slot at a time, and wherever it was on its way to, it has arrived.
 */
export async function loadSlot(db: Db, slotId: string, itemId: string, data: { source: 'manual' | 'printer'; detected?: Json; label?: string }): Promise<Prisma.SlotGetPayload<object>> {
  await db.slot.updateMany({ where: { itemId, NOT: { id: slotId } }, data: { itemId: null, source: 'manual' } });
  await db.item.updateMany({ where: { id: itemId, outSince: { not: null } }, data: { outSince: null } });
  return db.slot.update({ where: { id: slotId }, data: { ...data, itemId } });
}
