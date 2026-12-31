import type { Db } from '@/db';

/** Whether anything in the workspace carries an amount of money, which is in the workspace's currency. */
export async function hasAmounts(db: Db, workspaceId: string): Promise<boolean> {
  const some = { gt: 0 };
  return Boolean(
    (await db.item.findFirst({ where: { workspaceId, unitCost: some }, select: { id: true } })) ??
      (await db.machine.findFirst({ where: { workspaceId, hourlyCost: some }, select: { id: true } })) ??
      (await db.project.findFirst({ where: { workspaceId, price: some }, select: { id: true } })) ??
      (await db.job.findFirst({
        where: {
          workspaceId,
          OR: [{ extraCost: some }, { materialCost: some }, { toolingCost: some }, { machineCost: some }, { totalCost: some }, { usages: { some: { cost: some } } }],
        },
        select: { id: true },
      })),
  );
}
