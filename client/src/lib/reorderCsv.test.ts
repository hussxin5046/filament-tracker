import { describe, expect, it } from 'vitest';
import { reorderCsv } from '@/lib/reorderCsv';
import type { ReorderData } from '@/lib/types';

describe('the reorder list as a CSV file', () => {
  it('says which currency the estimated costs are in', () => {
    const line = { itemId: 'i', name: 'PLA, black', typeName: 'Filament', reason: 'low', quantity: 1, minQuantity: 2, suggested: 3, unit: 'kg', estimatedCost: 60 };
    const data = { groups: [{ supplier: { name: 'Demo Supplies' }, lines: [line], total: 60 }], total: 60 } as unknown as ReorderData;
    expect(reorderCsv(data, 'USD').split('\r\n')).toEqual([
      'supplier,item,category,reason,in_stock,minimum,order_quantity,unit,estimated_cost,currency',
      'Demo Supplies,"PLA, black",Filament,low,1,2,3,kg,60,USD',
    ]);
  });
});
