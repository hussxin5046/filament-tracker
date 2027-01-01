import type { Db } from '@/db';
import type { Snapshot } from '@/services/snapshot';

/** Whether anything in the workspace carries an amount of money, which is in the workspace's currency. */
export async function hasAmounts(db: Db, workspaceId: string): Promise<boolean> {
  const some = { gt: 0 };
  return Boolean(
    (await db.item.findFirst({ where: { workspaceId, unitCost: some }, select: { id: true } })) ??
      (await db.workspace.findFirst({ where: { id: workspaceId, filamentPrice: some }, select: { id: true } })) ??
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

/** The same, for a workspace file. */
export function snapshotHasAmounts({ items, machines, projects, jobs }: Snapshot): boolean {
  return (
    items.some((item) => item.unitCost > 0) ||
    machines.some((machine) => machine.hourlyCost > 0) ||
    projects.some((project) => (project.price ?? 0) > 0) ||
    jobs.some((job) => [job.extraCost, job.materialCost, job.toolingCost, job.machineCost, job.totalCost, ...job.usages.map((usage) => usage.cost)].some((cost) => cost > 0))
  );
}

/** A currency code as written in a file, or null where the file does not say. */
export const currencyCode = (value: string | undefined): string | null => value?.trim().toUpperCase() || null;
