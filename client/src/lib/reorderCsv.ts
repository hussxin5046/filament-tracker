import type { ReorderData } from '@/lib/types';

const csvCell = (value: string | number) => {
  const text = String(value);
  return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
};

/** The reorder list as a spreadsheet, one row per line. */
export function reorderCsv(data: ReorderData, currency: string): string {
  const rows = [
    ['supplier', 'item', 'category', 'reason', 'in_stock', 'minimum', 'order_quantity', 'unit', 'estimated_cost', 'currency'],
    ...data.groups.flatMap((group) =>
      group.lines.map((line) => [group.supplier?.name ?? '', line.name, line.typeName, line.reason, line.quantity, line.minQuantity, line.suggested, line.unit, line.estimatedCost, currency]),
    ),
  ];
  return rows.map((row) => row.map(csvCell).join(',')).join('\r\n');
}
