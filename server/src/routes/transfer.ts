import type { Router } from 'express';
import { z } from 'zod';
import { prisma, type Json } from '@/db';
import { HttpError, parse } from '@/http';
import { parseCsv, toCsv } from '@/services/csv';
import { EXPORT_PARTS, exportSnapshot, importSnapshot, snapshotSchema } from '@/services/snapshot';
import { normalizeFields } from '@/routes/items';
import { insertItems, newId, tagsInUse, type NewItem } from '@/services/bulkItems';
import { currencyCode, snapshotHasAmounts } from '@/services/currency';
import { TAG_PATTERN } from '@/services/tags';

const BASE_COLUMNS = ['type', 'name', 'sku', 'quantity', 'unit', 'capacity', 'min_quantity', 'unit_cost', 'unit_cost_currency', 'supplier', 'location', 'notes', 'usage_hours', 'life_hours', 'tag_id'] as const;

const slug = (value: string) => value.trim().toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '');
const toNumber = (value: string | undefined): number | undefined => {
  if (value === undefined || value.trim() === '') return undefined;
  const number = Number(value.replace(/,/g, ''));
  return Number.isFinite(number) ? number : undefined;
};

const exportQuery = z.object({
  include: z
    .string()
    .transform((list) => list.split(',').map((part) => part.trim()).filter(Boolean))
    .pipe(z.array(z.enum(EXPORT_PARTS, 'Unknown part to export')).min(1, 'Choose at least one part to export'))
    .optional(),
});

export function registerTransferRoutes(router: Router): void {
  /**
   * The workspace as one JSON document: move it to another environment or keep it as a backup.
   * `?include=inventory,jobs` narrows it to those parts, plus whatever they need to import cleanly.
   */
  router.get('/export', async (req, res) => {
    const { include } = parse(exportQuery, req.query);
    const snapshot = await exportSnapshot(prisma, req.workspaceId, include);
    res.setHeader('Content-Disposition', 'attachment; filename="workspace.json"');
    res.json(snapshot);
  });

  router.post('/import', async (req, res) => {
    const snapshot = parse(snapshotSchema, req.body);
    const summary = await prisma.$transaction(
      async (tx) => {
        // Amounts are stored as plain numbers: taking them from another currency would relabel them.
        const theirs = currencyCode(snapshot.workspace?.currency);
        const { currency } = await tx.workspace.findUniqueOrThrow({ where: { id: req.workspaceId }, select: { currency: true } });
        if (theirs && theirs !== currency && snapshotHasAmounts(snapshot)) {
          throw new HttpError(409, `The amounts in this file are in ${theirs}, but this workspace uses ${currency}. Import it into a workspace that uses ${theirs}.`);
        }
        return importSnapshot(tx, req.workspaceId, snapshot, req.userId);
      },
      { timeout: 120_000, maxWait: 10_000 },
    );
    res.json({ summary });
  });

  /** Flat inventory sheet. Custom fields become extra columns named after their key. */
  router.get('/export/items.csv', async (req, res) => {
    const [workspace, items, types] = await Promise.all([
      prisma.workspace.findUniqueOrThrow({ where: { id: req.workspaceId }, select: { currency: true } }),
      prisma.item.findMany({
        where: { workspaceId: req.workspaceId, archived: false },
        orderBy: [{ itemTypeId: 'asc' }, { name: 'asc' }],
        include: { unit: true, supplier: true, location: true },
      }),
      prisma.itemType.findMany({ where: { workspaceId: req.workspaceId }, include: { fields: { orderBy: { sortOrder: 'asc' } } } }),
    ]);
    const typeById = new Map(types.map((t) => [t.id, t]));
    const fieldKeys = [...new Set(types.flatMap((t) => t.fields.map((f) => f.key)))];

    const rows = items.map((item) => {
      const values = (item.fields ?? {}) as Record<string, unknown>;
      return [
        typeById.get(item.itemTypeId)?.name ?? '', item.name, item.sku, item.quantity, item.unit?.symbol ?? '',
        item.capacity ?? '', item.minQuantity, item.unitCost, workspace.currency, item.supplier?.name ?? '', item.location?.name ?? '',
        item.notes, item.usageHours, item.lifeHours ?? '', item.tagId ?? '',
        ...fieldKeys.map((key) => values[key] ?? ''),
      ];
    });
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="inventory.csv"');
    res.send('﻿' + toCsv([...BASE_COLUMNS, ...fieldKeys], rows));
  });

  /**
   * Bulk add items from a spreadsheet. Needs `name`, plus a `type` column or a default type.
   * Unknown suppliers and locations are created; rows that cannot be read are reported, not guessed.
   */
  router.post('/import/items.csv', async (req, res) => {
    const { csv, defaultTypeId } = parse(z.object({ csv: z.string().min(1).max(2_000_000), defaultTypeId: z.string().optional() }), req.body);
    const workspaceId = req.workspaceId;
    const [header, ...rows] = parseCsv(csv);
    if (!header) throw new HttpError(400, 'The file is empty');
    const columns = header.map(slug);
    if (!columns.includes('name')) throw new HttpError(400, 'The first row must contain a "name" column');
    if (rows.length > 5000) throw new HttpError(400, 'Import at most 5,000 rows at a time');

    const result = await prisma.$transaction(
      async (tx) => {
        const [workspace, types, units, suppliers, locations] = await Promise.all([
          tx.workspace.findUniqueOrThrow({ where: { id: workspaceId }, select: { currency: true } }),
          tx.itemType.findMany({ where: { workspaceId }, include: { fields: true } }),
          tx.unit.findMany({ where: { workspaceId } }),
          tx.supplier.findMany({ where: { workspaceId } }),
          tx.location.findMany({ where: { workspaceId } }),
        ]);
        const errors: Array<{ row: number; message: string }> = [];
        const usedTags = await tagsInUse(tx, workspaceId);
        const items: NewItem[] = [];

        for (const [index, cells] of rows.entries()) {
          const rowNumber = index + 2;
          const record: Record<string, string> = {};
          columns.forEach((column, i) => (record[column] = (cells[i] ?? '').trim()));
          try {
            if (!record.name) throw new Error('name is empty');
            const type = record.type
              ? types.find((t) => t.name.toLowerCase() === record.type.toLowerCase())
              : types.find((t) => t.id === defaultTypeId);
            if (!type) throw new Error(record.type ? `unknown type "${record.type}"` : 'no type given');

            const unit = record.unit
              ? units.find((u) => u.symbol.toLowerCase() === record.unit.toLowerCase() || u.name.toLowerCase() === record.unit.toLowerCase())
              : undefined;
            if (record.unit && !unit) throw new Error(`unknown unit "${record.unit}"`);

            const unitCost = Math.max(0, toNumber(record.unit_cost) ?? 0);
            const priced = currencyCode(record.unit_cost_currency);
            if (unitCost > 0 && priced && priced !== workspace.currency) throw new Error(`the price is in ${priced}, but this workspace uses ${workspace.currency}`);

            let supplier = record.supplier ? suppliers.find((s) => s.name.toLowerCase() === record.supplier.toLowerCase()) : undefined;
            if (record.supplier && !supplier) {
              supplier = await tx.supplier.create({ data: { workspaceId, name: record.supplier } });
              suppliers.push(supplier);
            }
            let location = record.location ? locations.find((l) => l.name.toLowerCase() === record.location.toLowerCase()) : undefined;
            if (record.location && !location) {
              location = await tx.location.create({ data: { workspaceId, name: record.location } });
              locations.push(location);
            }

            // Custom columns may be headed by the field key or by its label.
            const raw: Record<string, string> = {};
            for (const field of type.fields) {
              const value = record[slug(field.key)] ?? record[slug(field.label)];
              if (value !== undefined && value !== '') raw[field.key] = value;
            }
            const fields = normalizeFields(type.fields, raw);

            // A spool's tag comes back with it, unless an item already in stock carries that tag.
            const tag = (record.tag_id ?? '').toUpperCase();
            if (tag && !TAG_PATTERN.test(tag)) throw new Error(`tag_id "${record.tag_id}" is not a tag`);
            const tagId = tag && !usedTags.has(tag) ? tag : null;
            if (tagId) usedTags.add(tagId);

            const quantity = Math.max(0, toNumber(record.quantity) ?? 0);
            items.push({
              id: newId(),
              workspaceId,
              itemTypeId: type.id,
              name: record.name.slice(0, 200),
              sku: record.sku ?? '',
              quantity,
              capacity: toNumber(record.capacity) || null,
              minQuantity: Math.max(0, toNumber(record.min_quantity) ?? 0),
              unitCost,
              unitId: unit?.id ?? type.defaultUnitId,
              supplierId: supplier?.id ?? null,
              locationId: location?.id ?? null,
              notes: record.notes ?? '',
              usageHours: Math.max(0, toNumber(record.usage_hours) ?? 0),
              lifeHours: toNumber(record.life_hours) || null,
              fields: fields as Json,
              tagId,
            });
          } catch (error) {
            errors.push({ row: rowNumber, message: error instanceof Error ? error.message : 'could not be read' });
          }
        }
        await insertItems(tx, items, req.userId);
        return { created: items.length, errors };
      },
      { timeout: 120_000, maxWait: 10_000 },
    );
    res.json(result);
  });
}
