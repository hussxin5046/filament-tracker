import { useEffect, useState, type ReactNode } from 'react';
import { Button } from '@/components/ui/Button';
import { Chip, ChipRow, Muted } from '@/components/ui/Display';
import { Checkbox, NumberField } from '@/components/ui/Form';
import { Modal } from '@/components/ui/Modal';
import { useWorkspace } from '@/context/WorkspaceContext';
import { useItems, type Catalog } from '@/hooks/useCatalog';
import { useStockChange } from '@/hooks/useUndo';
import { formatNumber, formatQuantity, parseNumber } from '@/lib/format';
import { searchFilament } from '@/lib/reference';
import { detectedGrams, isSpoolType } from '@/lib/spoolMatch';
import type { Detected, FieldValue, Item } from '@/lib/types';
import styles from '@/components/items/Items.module.css';

interface AmountLeftProps {
  /** Grams of filament left, as typed or worked out. */
  value: string;
  onChange: (value: string) => void;
  /** What a full spool holds. */
  full: number | null;
  /** What the printer says is left. */
  printer?: number | null;
  /** The spool's own details: its brand, and its empty weight when that is known. */
  fields: Record<string, FieldValue | undefined>;
  /** An empty spool weight was typed, so it can be kept. */
  onEmpty?: (value: string) => void;
  placeholder?: string;
  hint?: string;
  /** Beside the box, such as a Set button. */
  children?: ReactNode;
}

/** "How much is left?" on a spool: type it, press Full or the printer's figure, or weigh it with the spool on. */
export function AmountLeft({ value, onChange, full, printer, fields, onEmpty, placeholder, hint, children }: AmountLeftProps) {
  const { items } = useItems();
  const [weighing, setWeighing] = useState(false);
  const [scale, setScale] = useState('');
  const [typedEmpty, setTypedEmpty] = useState<string | null>(null);
  const [listed, setListed] = useState<{ brand: string; grams: number } | null>(null);
  const brand = String(fields.brand ?? '');
  // A maker's spools weigh much the same, so one in stock, or else one in the catalogue, will do for another.
  const own = fields.spool_weight || (brand && items.find((item) => item.fields.brand === brand && item.fields.spool_weight)?.fields.spool_weight);
  const known = own || (listed?.brand === brand && listed.grams);
  const empty = typedEmpty ?? String(known || '');

  const work = (onScale: string, spool: string) => {
    setScale(onScale);
    const [total, tare] = [parseNumber(onScale), parseNumber(spool)];
    onChange(total === null || tare === null ? '' : String(Math.max(0, Math.round((total - tare) * 10) / 10)));
  };
  useEffect(() => {
    if (!weighing || own || !brand) return;
    // Wait for a pause in typing the brand. Without an answer the box is simply filled in by hand.
    const timer = setTimeout(() => {
      searchFilament(brand, '').then(({ entries }) => {
        const grams = entries.flatMap((line) => line.weights).find((weight) => weight.spool)?.spool;
        if (grams) setListed({ brand, grams });
      }, () => undefined);
    }, 300);
    return () => clearTimeout(timer);
  }, [weighing, own, brand]);
  // Typing the brand can fill in the empty spool after the weight was typed.
  useEffect(() => {
    if (weighing) work(scale, empty);
  }, [empty]);
  const set = (amount: number) => {
    setWeighing(false);
    onChange(String(amount));
  };

  return (
    <div className={styles.amountLeft}>
      <div className={children ? styles.exact : undefined}>
        {weighing ? (
          <NumberField label="Weight with the spool on" value={scale} onChange={(next) => work(next, empty)} suffix="g" data-scan="capture" />
        ) : (
          <NumberField label="How much is left?" value={value} onChange={onChange} suffix="g" placeholder={placeholder} hint={hint} data-scan="capture" />
        )}
        {children}
      </div>
      {weighing && (
        <>
          <NumberField
            label="Empty spool"
            value={empty}
            onChange={(next) => {
              setTypedEmpty(next);
              onEmpty?.(next);
            }}
            suffix="g"
            hint={known && typedEmpty === null ? 'Filled in from what is known about this brand.' : 'Weigh an empty spool of the same brand, or look on its label.'}
          />
          {value && <Muted>That leaves {formatNumber(parseNumber(value) ?? 0, 1)} g of filament.</Muted>}
        </>
      )}
      <ChipRow label="Amounts">
        {full ? <Chip active={!weighing && parseNumber(value) === full} onClick={() => set(full)}>Full, {formatNumber(full, 0)} g</Chip> : null}
        {typeof printer === 'number' && <Chip active={!weighing && parseNumber(value) === printer} onClick={() => set(printer)}>Printer says {formatNumber(printer, 0)} g</Chip>}
      </ChipRow>
      <Checkbox
        label="Weighed with the spool on"
        checked={weighing}
        onChange={(on) => {
          setWeighing(on);
          // A number typed just before ticking came from the scale. Full and the printer's figure did not.
          if (on) work([full, printer].includes(parseNumber(value)) ? '' : value, empty);
          else onChange(scale);
        }}
      />
    </div>
  );
}

interface SetAmountProps {
  item: Item;
  catalog: Catalog;
  /** What a printer reads on this very spool, when it is loaded. */
  detected?: Detected | null;
  /** Start from the printer's figure, when there is one. */
  startFromPrinter?: boolean;
  onDone?: () => void;
}

/** Sets an item's stock to what was counted or weighed, wherever that is done. Spools also get the shortcuts above. */
export function SetAmount({ item, catalog, detected, startFromPrinter, onDone }: SetAmountProps) {
  const { canEdit } = useWorkspace();
  const stock = useStockChange();
  const unit = item.unitId ? catalog.unitById.get(item.unitId) : undefined;
  const size = item.capacity ?? detected?.spoolWeightGrams ?? null;
  // One item can stand for several spools. Then one spool's figure is not the item's, so it is not offered.
  const spool = isSpoolType(catalog.typeById.get(item.itemTypeId)) && unit?.symbol === 'g' && !(size && item.quantity > size * 1.1);
  // Operators can take stock away but not add it.
  const allowed = (amount: number | null) => (amount !== null && (canEdit || amount < item.quantity) ? amount : null);
  const printer = spool ? allowed(detectedGrams(detected ?? null)) : null;
  const [exact, setExact] = useState(startFromPrinter && printer !== null ? String(printer) : '');
  const hint = canEdit ? undefined : 'Operators can only lower the amount. Ask an admin to add stock.';
  const common = { value: exact, onChange: setExact, placeholder: String(item.quantity), hint };
  const value = parseNumber(exact);

  const save = async () => {
    if (value === null || value < 0) return;
    if (!(await stock.change(item.id, { mode: 'set', value, note: 'Counted / weighed' }, `${item.name} set to ${formatQuantity(value, unit)}`))) return;
    setExact('');
    onDone?.();
  };
  const button = (
    <Button type="submit" variant="primary" disabled={stock.busy || value === null}>
      Set
    </Button>
  );

  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      {spool ? (
        <AmountLeft {...common} full={allowed(item.capacity)} printer={printer} fields={item.fields}>
          {button}
        </AmountLeft>
      ) : (
        <div className={styles.exact}>
          <NumberField label="Counted or weighed? Set the exact amount" {...common} suffix={unit?.symbol} data-scan="capture" />
          {button}
        </div>
      )}
    </form>
  );
}

/** Asked once a spool is linked or added, while it is in your hands. */
export function AmountDialog({ item, catalog, detected, onClose }: SetAmountProps & { onClose: () => void }) {
  const unit = item.unitId ? catalog.unitById.get(item.unitId) : undefined;
  return (
    <Modal title={item.name} onClose={onClose} footer={<Button onClick={onClose}>Keep {formatQuantity(item.quantity, unit)}</Button>}>
      <SetAmount item={item} catalog={catalog} detected={detected} startFromPrinter onDone={onClose} />
    </Modal>
  );
}
