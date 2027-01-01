import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { prisma, type Db } from '@/db';
import { importSnapshot, snapshotSchema } from '@/services/snapshot';
import { member, startApp } from './http';

/**
 * The database has one connection, so every trip an import makes keeps everyone else waiting. This counts the
 * trips made to the tables that grow with the number of items.
 */
function counting(db: Db) {
  const trips = { count: 0 };
  const watched = new Set(['item', 'stockMovement']);
  const proxy = new Proxy(db as object, {
    get(target, name) {
      const value = Reflect.get(target, name) as object;
      if (!watched.has(String(name))) return typeof value === 'function' ? value.bind(target) : value;
      return new Proxy(value, {
        get(delegate, method) {
          const run = Reflect.get(delegate, method) as unknown;
          if (typeof run !== 'function') return run;
          return (...args: unknown[]) => {
            trips.count++;
            return run.apply(delegate, args) as unknown;
          };
        },
      });
    },
  }) as Db;
  return { db: proxy, trips };
}

let app: Awaited<ReturnType<typeof startApp>>;
let workspaceId: string;
let admin: string;
const ROWS = 400;

beforeAll(async () => {
  app = await startApp();
  workspaceId = (await prisma.workspace.create({ data: { name: 'Imports' } })).id;
  admin = await member('admin@imports.test', workspaceId, 'admin');
  await prisma.itemType.create({ data: { workspaceId, name: 'Part', fields: { create: [{ key: 'due', label: 'Due', fieldType: 'date', options: [] }] } } });
});
afterAll(async () => {
  await app.close();
  await prisma.$disconnect();
});

describe('a large import does not hold the database for a trip per item', () => {
  it('from a workspace file, with links, tags, ids and the audit trail intact', async () => {
    const id = (n: number) => `c${String(n).padStart(24, '0')}`;
    const snapshot = snapshotSchema.parse({
      version: 1,
      itemTypes: [{ ref: 't', name: 'Part' }],
      machines: [{ ref: 'm', name: 'Mill' }],
      items: [
        { ref: id(0), type: 't', name: 'Offcut', parent: id(1), quantity: 1 },
        ...Array.from({ length: ROWS }, (_, i) => ({ ref: id(i + 1), type: 't', name: `Part ${i + 1}`, quantity: i, tagId: i < 2 ? 'ABCD1234' : null, compatibleMachines: i === 0 ? ['m'] : [] })),
      ],
    });
    const { db, trips } = counting(prisma);
    const summary = await importSnapshot(db, workspaceId, snapshot, null);
    expect(summary.items).toBe(ROWS + 1);
    expect(trips.count).toBeLessThan(20);

    const items = await prisma.item.findMany({ where: { workspaceId }, include: { compatibleMachines: true, movements: true } });
    const byName = new Map(items.map((item) => [item.name, item]));
    expect(byName.get('Part 1')).toMatchObject({ id: id(1), tagId: 'ABCD1234', compatibleMachines: [{ name: 'Mill' }], movements: [] });
    expect(byName.get('Part 2')).toMatchObject({ tagId: null, movements: [{ delta: 1, balanceAfter: 1, reason: 'import' }] });
    expect(byName.get('Offcut')).toMatchObject({ id: id(0), parentId: id(1) });

    // A second copy beside the first gets ids of its own.
    await importSnapshot(prisma, workspaceId, snapshot, null);
    expect(await prisma.item.count({ where: { workspaceId } })).toBe(2 * (ROWS + 1));
  });

  it('from a spreadsheet', async () => {
    const seen = { count: 0 };
    const real = prisma.$transaction.bind(prisma) as (work: (tx: Db) => Promise<unknown>, options?: object) => Promise<unknown>;
    const spy = vi.spyOn(prisma, '$transaction').mockImplementation(((work: (tx: Db) => Promise<unknown>, options?: object) =>
      real((tx) => {
        const watched = counting(tx);
        return work(watched.db).finally(() => (seen.count += watched.trips.count));
      }, options)) as never);
    const csv = ['name,type,quantity,tag_id', ...Array.from({ length: ROWS }, (_, i) => `Row ${i},Part,${i},${i < 2 ? 'FEED5678' : ''}`)].join('\n');
    const answer = await app.call('POST', `/workspaces/${workspaceId}/import/items.csv`, admin, { csv });
    spy.mockRestore();
    expect(answer.body).toEqual({ created: ROWS, errors: [] });
    expect(seen.count).toBeLessThan(20);
    const rows = await prisma.item.findMany({ where: { workspaceId, name: { startsWith: 'Row ' } }, include: { movements: true }, orderBy: { quantity: 'asc' } });
    expect(rows).toHaveLength(ROWS);
    expect(rows.slice(0, 2).map((row) => [row.tagId, row.movements.length])).toEqual([['FEED5678', 0], [null, 1]]);
  });
});
