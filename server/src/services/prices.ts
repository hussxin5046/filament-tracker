import type { Prisma } from '@prisma/client';
import type { Db } from '@/db';

type Fields = Prisma.JsonValue | Prisma.InputJsonValue;
const text = (fields: Fields, key: string) => String((fields as Record<string, unknown> | null)?.[key] ?? '').trim().toLowerCase();

/** Filament is what is kept in grams and has a material. Glue is kept in grams too, but has none. */
const isFilament = (item: { unit: { symbol: string } | null; fields: Fields }) => item.unit?.symbol === 'g' && text(item.fields, 'material') !== '';

/** What one unit of an item costs: its own price or, for filament with none, the workspace's default per kilogram. */
export function priceOf(item: { unitCost: number; unit: { symbol: string } | null; fields: Fields }, perKg: number): { price: number; estimated: boolean } {
  return item.unitCost === 0 && perKg > 0 && isFilament(item) ? { price: perKg / 1000, estimated: true } : { price: item.unitCost, estimated: false };
}

/** What was last paid, per unit, for filament of the same brand and material. 0 when that is not known. */
export async function lastPaid(db: Db, item: { itemTypeId: string; unitId: string | null; fields: Fields }): Promise<number> {
  const [brand, material] = [text(item.fields, 'brand'), text(item.fields, 'material')];
  if (!brand || !material) return 0;
  const priced = await db.item.findMany({
    where: { itemTypeId: item.itemTypeId, unitId: item.unitId, unit: { symbol: 'g' }, unitCost: { gt: 0 } },
    orderBy: { createdAt: 'desc' },
    select: { unitCost: true, fields: true },
  });
  return priced.find(({ fields }) => text(fields, 'brand') === brand && text(fields, 'material') === material)?.unitCost ?? 0;
}
