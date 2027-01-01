import type { Prisma } from '@prisma/client';
import type { Db, Json } from '@/db';

/**
 * What is loaded where. An item is in one place at a time: in a slot, on the move, or in a location.
 */

/** Take an item out of whatever slot it is in. It is on the move until it is put away. `from` is the slot's name. */
export async function unloadItem(db: Db, itemId: string, from: string, at = new Date()): Promise<void> {
  await db.slot.updateMany({ where: { itemId }, data: { itemId: null, source: 'manual' } });
  await db.item.updateMany({ where: { id: itemId }, data: { locationId: null, outSince: at, outOf: from } });
}

/**
 * Put an item in a slot. The only way a slot gets one, whoever did it: a member, a scan, or the printer itself.
 * It leaves the slot or location it was in, and whatever the slot held before is unloaded (`displaced`).
 */
export async function loadSlot(
  db: Db,
  slotId: string,
  itemId: string,
  data: { source: 'manual' | 'printer'; detected?: Json; label?: string },
): Promise<{ slot: Prisma.SlotGetPayload<object>; displaced: { id: string; name: string } | null }> {
  const before = await db.slot.findUniqueOrThrow({ where: { id: slotId }, select: { position: true, subUnit: { select: { name: true } }, item: { select: { id: true, name: true } } } });
  const displaced = before.item && before.item.id !== itemId ? before.item : null;
  if (displaced) await unloadItem(db, displaced.id, `${before.subUnit.name} slot ${before.position}`);
  await db.slot.updateMany({ where: { itemId, NOT: { id: slotId } }, data: { itemId: null, source: 'manual' } });
  await db.item.updateMany({ where: { id: itemId }, data: { locationId: null, outSince: null } });
  return { slot: await db.slot.update({ where: { id: slotId }, data: { ...data, itemId } }), displaced };
}
