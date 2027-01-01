import { useEffect, useMemo, useRef, useState } from 'react';
import { Button } from '@/components/ui/Button';
import { Chip, ChipRow, ErrorNote, Muted, TypeIcon } from '@/components/ui/Display';
import { Checkbox, FormGrid, NumberField, SelectField, TextAreaField, TextField } from '@/components/ui/Form';
import { Modal, useConfirm } from '@/components/ui/Modal';
import { useAction } from '@/components/ui/Toast';
import { AmountLeft } from '@/components/items/AmountLeft';
import { CustomFieldInput, fromDraft, toDraft, type FieldDraft } from '@/components/items/CustomFieldInput';
import { useWorkspace } from '@/context/WorkspaceContext';
import type { Catalog } from '@/hooks/useCatalog';
import { api } from '@/lib/api';
import { flattenLocations, formatNumber, parseNumber } from '@/lib/format';
import { convertAmount, quantityToSave, unreadableAmount } from '@/lib/itemAmounts';
import { USUAL_SPOOL_GRAMS, colourWord, isSpoolType } from '@/lib/spoolMatch';
import type { CustomField, Item, ItemType } from '@/lib/types';
import styles from '@/components/items/Items.module.css';

interface Props {
  catalog: Catalog;
  /** Existing item to edit. */
  item?: Item;
  /** Starting values for a new item (e.g. an offcut copied from its parent sheet). */
  initial?: Partial<Item>;
  onClose: () => void;
  onSaved?: (item: Item) => void;
}

const numberText = (value: number | null | undefined) => (value === null || value === undefined ? '' : String(value));

/** What says which spool this is. Everything else about it can wait, so a new spool's form tucks it away. */
const describesSpool = (field: CustomField) => field.required || field.key === 'material' || field.key === 'brand' || field.fieldType === 'color';

const isColourName = (field: CustomField) => field.key === 'colour_name' || field.key === 'color_name';

export function ItemForm({ catalog, item, initial, onClose, onSaved }: Props) {
  const { wsPath, workspace } = useWorkspace();
  const { run, busy } = useAction();
  const confirm = useConfirm();
  const source: Partial<Item> = item ?? initial ?? {};

  const [typeId, setTypeId] = useState(source.itemTypeId ?? catalog.types[0]?.id ?? '');
  const type = catalog.typeById.get(typeId);
  const isNewSpool = (candidate: ItemType | undefined) => !item && !source.isRemnant && isSpoolType(candidate) && catalog.unitById.get(candidate!.defaultUnitId ?? '')?.symbol === 'g';
  /** Adding a spool: only what tells it apart and how much is left. */
  const simple = isNewSpool(type);
  const [name, setName] = useState(source.name ?? '');
  const [named, setNamed] = useState(false);
  const [openedQuantity] = useState(numberText(source.quantity ?? (item ? 0 : null)));
  const [quantity, setQuantity] = useState(openedQuantity);
  const [unitId, setUnitId] = useState(source.unitId ?? type?.defaultUnitId ?? '');
  /** The unit the amounts typed below are in. It stays behind the chosen unit when they could not be converted. */
  const [amountsIn, setAmountsIn] = useState(unitId);
  const [minQuantity, setMinQuantity] = useState(numberText(source.minQuantity || null));
  const [capacity, setCapacity] = useState(numberText(source.capacity ?? (simple ? USUAL_SPOOL_GRAMS : null)));
  // Cost is entered the way it is paid for ("19.99 per 1000 g") and stored per single unit.
  const [priceQty, setPriceQty] = useState(capacity || '1');
  const [price, setPrice] = useState(source.unitCost ? String(Number((source.unitCost * (source.capacity ?? 1)).toFixed(4))) : '');
  const [supplierId, setSupplierId] = useState(source.supplierId ?? '');
  const [locationId, setLocationId] = useState(source.locationId ?? '');
  const [sku, setSku] = useState(source.sku ?? '');
  const [notes, setNotes] = useState(source.notes ?? '');
  const [usageHours, setUsageHours] = useState(numberText(source.usageHours || null));
  const [lifeHours, setLifeHours] = useState(numberText(source.lifeHours));
  const [wearFlag, setWearFlag] = useState(source.wearFlag ?? false);
  const [isRemnant, setIsRemnant] = useState(source.isRemnant ?? false);
  const [machineIds, setMachineIds] = useState<string[]>(source.compatibleMachineIds ?? []);
  const [draft, setDraft] = useState<FieldDraft>(() => toDraft(type?.fields ?? [], source.fields ?? {}));
  const [openedDraft] = useState(draft);
  const [error, setError] = useState('');

  // The message is under the form, which may be scrolled away from it.
  const errorRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (error) errorRef.current?.scrollIntoView({ block: 'nearest' });
  }, [error]);

  const unit = catalog.unitById.get(unitId);
  const locations = useMemo(() => flattenLocations(catalog.locations), [catalog.locations]);

  const changeUnit = (id: string) => {
    setUnitId(id);
    // A new item's amounts are still being typed, and an amount with no unit yet has nothing to convert from.
    if (!item || !amountsIn) return setAmountsIn(id);
    if (id === amountsIn) return;
    const [from, to] = [catalog.unitById.get(amountsIn)?.symbol ?? '', catalog.unitById.get(id)?.symbol ?? ''];
    const amount = convertAmount(quantity, from, to);
    if (amount === null) return;
    setQuantity(amount);
    setMinQuantity(convertAmount(minQuantity, from, to) ?? minQuantity);
    setCapacity(convertAmount(capacity, from, to) ?? capacity);
    // More places here: the cost of a single unit is worked out from it.
    setPriceQty(convertAmount(priceQty, from, to, 8) ?? priceQty);
    setAmountsIn(id);
  };

  const changeType = (id: string) => {
    const next = catalog.typeById.get(id);
    setTypeId(id);
    if (next?.defaultUnitId) changeUnit(next.defaultUnitId);
    if (isNewSpool(next) !== simple) {
      const size = isNewSpool(next) ? String(USUAL_SPOOL_GRAMS) : '';
      setCapacity(size);
      if (!price) setPriceQty(size || '1');
    }
    // Keep whatever was already typed for fields the new type also has.
    setDraft((current) => ({ ...toDraft(next?.fields ?? [], {}), ...Object.fromEntries(Object.entries(current).filter(([key]) => next?.fields.some((f) => f.key === key))) }));
  };

  const setField = (field: CustomField, value: string | boolean) =>
    setDraft((current) => {
      const next = { ...current, [field.key]: value };
      // The colour's name follows the colour picked, unless someone typed their own.
      const naming = simple && field.fieldType === 'color' ? type?.fields.find(isColourName) : undefined;
      if (naming && (!current[naming.key] || current[naming.key] === colourWord(String(current[field.key] ?? '')))) next[naming.key] = colourWord(String(value));
      return next;
    });

  const spoolName = () => {
    const fields = type?.fields.filter(describesSpool) ?? [];
    // What the printer or a tag called it says more ("PLA Basic"), as long as it is still that spool.
    if (source.name && fields.every((field) => draft[field.key] === openedDraft[field.key])) return source.name;
    const colour = type?.fields.find((field) => field.fieldType === 'color');
    const colourName = type?.fields.find(isColourName);
    return [draft.brand === 'Bambu Lab' ? '' : draft.brand, draft.material, (colourName && draft[colourName.key]) || (colour && colourWord(String(draft[colour.key] ?? '')))].filter(Boolean).join(' ');
  };
  const finalName = simple && !named ? spoolName() : name;

  const toggleMachine = (id: string) => setMachineIds((current) => (current.includes(id) ? current.filter((m) => m !== id) : [...current, id]));

  const save = async () => {
    setError('');
    if (!type) return setError('Choose a category first. You can add categories in Settings.');
    const unreadable = unreadableAmount([
      [simple ? 'How much is left' : 'Quantity in stock', quantity],
      ['Minimum stock level', minQuantity],
      ['Full / pack size', capacity],
      ['Price', price],
      ['Price is for', priceQty],
      ['Hours used so far', usageHours],
      ['Expected life', lifeHours],
      ...type.fields.filter((f) => f.fieldType === 'number').map((f): [string, string] => [f.label, String(draft[f.key] ?? '')]),
    ]);
    if (unreadable) return setError(`${unreadable} is not a number Wrkbench can read. Type it like 1,250.5.`);
    const qty = quantityToSave(quantity, openedQuantity, Boolean(item));
    if (qty !== undefined && qty < 0) return setError('Quantity cannot be negative.');
    const missing = type.fields.find((f) => f.required && (draft[f.key] === '' || draft[f.key] === undefined));
    if (missing) return setError(`${missing.label} is required.`);
    if (!finalName.trim()) return setError('Give the item a name.');
    if (simple && quantity.trim() === '') return setError('Say how much is left on the spool, or press Full.');
    if (amountsIn !== unitId && (qty ?? parseNumber(quantity))) {
      const to = unit ? unit.name.toLowerCase() : 'no unit';
      const ok = await confirm({
        title: 'Change the unit?',
        message: `Wrkbench cannot convert ${catalog.unitById.get(amountsIn)?.name.toLowerCase() ?? 'the old unit'} to ${to}. The quantity will be saved as ${quantity} ${unit?.symbol ?? ''}`.trim() + '. Check it, the minimum, the pack size and the price before you save.',
        confirmLabel: 'Save as typed',
      });
      if (!ok) return;
    }
    const per = parseNumber(priceQty) || 1;
    const paid = parseNumber(price) ?? 0;

    const body = {
      itemTypeId: type.id,
      name: finalName.trim(),
      sku: sku.trim(),
      quantity: qty,
      unitId: unitId || null,
      minQuantity: Math.max(0, parseNumber(minQuantity) ?? 0),
      // A spool that holds more than was thought is a bigger spool.
      capacity: (simple && capacity && Math.max(parseNumber(capacity) ?? 0, qty ?? 0)) || parseNumber(capacity) || null,
      // Left blank for a new spool, the server uses what the last one like it cost.
      unitCost: simple && !price.trim() ? undefined : Math.max(0, paid / per),
      supplierId: supplierId || null,
      locationId: locationId || null,
      notes,
      fields: fromDraft(type.fields, draft),
      usageHours: Math.max(0, parseNumber(usageHours) ?? 0),
      lifeHours: parseNumber(lifeHours) || null,
      wearFlag,
      isRemnant,
      parentId: source.parentId ?? null,
      compatibleMachineIds: machineIds,
      // A new item made from what a printer read keeps the spool's tag, so it is recognised from then on.
      ...(!item && source.tagId ? { tagId: source.tagId } : {}),
    };

    let saved: Item | undefined;
    const ok = await run(async () => {
      saved = item ? await api.patch<Item>(wsPath(`/items/${item.id}`)!, body) : await api.post<Item>(wsPath('/items')!, body);
    }, item ? 'Saved' : simple ? 'Spool added' : 'Item added');
    if (ok) {
      if (saved) onSaved?.(saved);
      onClose();
    }
  };

  const fieldInput = (field: CustomField) => <CustomFieldInput key={field.key} field={field} value={draft[field.key]} onChange={(value) => setField(field, value)} />;

  const stockAndCost = (
    <fieldset className={styles.fieldset}>
      <legend className={styles.legend}>Stock and cost</legend>
      <FormGrid>
        <NumberField label="Minimum stock level" value={minQuantity} onChange={setMinQuantity} suffix={unit?.symbol} hint="Below this it joins the reorder list." placeholder="0" />
        <NumberField label="Full / pack size" value={capacity} onChange={(value) => { setCapacity(value); if (!price) setPriceQty(value || '1'); }} suffix={unit?.symbol} hint="Optional. Shows a fill gauge and sets the reorder amount." />
        <NumberField label={`Price (${workspace?.currency ?? ''})`} value={price} onChange={setPrice} placeholder="0.00" hint={simple ? 'Leave blank to use what you last paid for this brand and material.' : undefined} />
        <NumberField label="Price is for" value={priceQty} onChange={setPriceQty} suffix={unit?.symbol} hint={pricePerUnitHint(price, priceQty, unit?.symbol)} />
        <SelectField label="Supplier" value={supplierId} onChange={setSupplierId}>
          <option value="">None</option>
          {catalog.suppliers.map((s) => (
            <option key={s.id} value={s.id}>
              {s.name}
            </option>
          ))}
        </SelectField>
        <SelectField label="Location" value={locationId} onChange={setLocationId} hint={item?.slot ? `Loaded in ${item.slot.subUnit.name}, slot ${item.slot.position}. Choosing a place takes it out of there.` : undefined}>
          <option value="">None</option>
          {locations.map((l) => (
            <option key={l.id} value={l.id}>
              {'  '.repeat(l.depth)}
              {l.name}
            </option>
          ))}
        </SelectField>
      </FormGrid>
    </fieldset>
  );

  return (
    <Modal
      title={item ? `Edit ${item.name}` : simple ? 'Add a spool' : 'Add item'}
      size="lg"
      onClose={onClose}
      onSubmit={save}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button type="submit" variant="primary" disabled={busy}>
            {item ? 'Save changes' : simple ? 'Add spool' : 'Add item'}
          </Button>
        </>
      }
    >
      {catalog.types.length === 0 ? (
        <ErrorNote>This workspace has no item categories yet. Add one under Settings → Categories first.</ErrorNote>
      ) : simple && initial?.fields ? null : (
        <ChipRow label="Category">
          {catalog.types.map((t) => (
            <Chip key={t.id} active={t.id === typeId} onClick={() => changeType(t.id)}>
              <TypeIcon icon={t.icon} tone={t.color} size="sm" toned />
              {t.name}
            </Chip>
          ))}
        </ChipRow>
      )}

      {simple ? (
        <>
          <FormGrid>{type?.fields.filter(describesSpool).map(fieldInput)}</FormGrid>
          <AmountLeft
            value={quantity}
            onChange={setQuantity}
            full={parseNumber(capacity)}
            printer={source.quantity}
            fields={fromDraft(type?.fields ?? [], draft)}
            onEmpty={(weight) => setDraft((current) => ('spool_weight' in current ? { ...current, spool_weight: weight } : current))}
          />
          {finalName && <Muted>It will be called {finalName}. To change that, or add a price or a place, open More details.</Muted>}
        </>
      ) : (
        <FormGrid>
          <TextField label="Name *" value={name} onChange={setName} wide autoFocus={!item} placeholder={type ? `e.g. a ${type.name.toLowerCase()}` : ''} />
          <NumberField label="Quantity in stock" value={quantity} onChange={setQuantity} suffix={unit?.symbol} placeholder="0" />
          <SelectField label="Unit" value={unitId} onChange={changeUnit}>
            <option value="">No unit</option>
            {catalog.units.map((u) => (
              <option key={u.id} value={u.id}>
                {u.name} ({u.symbol})
              </option>
            ))}
          </SelectField>
          {type?.fields.map(fieldInput)}
        </FormGrid>
      )}

      {!simple && stockAndCost}

      {type?.tracksLife && (
        <fieldset className={styles.fieldset}>
          <legend className={styles.legend}>Tool life</legend>
          <FormGrid>
            <NumberField label="Hours used so far" value={usageHours} onChange={setUsageHours} suffix="h" placeholder="0" />
            <NumberField label="Expected life" value={lifeHours} onChange={setLifeHours} suffix="h" hint="Jobs add hours; it is flagged when this is reached." />
          </FormGrid>
          <Checkbox label="Flag as worn now" checked={wearFlag} onChange={setWearFlag} />
        </fieldset>
      )}

      <details className={styles.details} open={!simple && Boolean(sku || notes || machineIds.length || isRemnant)}>
        <summary className={styles.summary}>More details</summary>
        <div className={styles.detailsBody}>
          {simple && (
            <>
              <FormGrid>
                <TextField label="Name" value={finalName} onChange={(value) => { setNamed(true); setName(value); }} wide />
                {type?.fields.filter((field) => !describesSpool(field)).map(fieldInput)}
              </FormGrid>
              {stockAndCost}
            </>
          )}
          <FormGrid>
            <TextField label="SKU / barcode" value={sku} onChange={setSku} />
            <TextAreaField label="Notes" value={notes} onChange={setNotes} />
          </FormGrid>
          <Checkbox label="This is an offcut / remnant" hint="Kept out of the reorder list and easy to find by size." checked={isRemnant} onChange={setIsRemnant} />
          {catalog.machines.length > 0 && (
            <div>
              <Muted>Fits these machines</Muted>
              <ChipRow label="Compatible machines">
                {catalog.machines.map((machine) => (
                  <Chip key={machine.id} active={machineIds.includes(machine.id)} onClick={() => toggleMachine(machine.id)}>
                    {machine.name}
                  </Chip>
                ))}
              </ChipRow>
            </div>
          )}
        </div>
      </details>

      <div ref={errorRef}>{error && <ErrorNote>{error}</ErrorNote>}</div>
    </Modal>
  );
}

function pricePerUnitHint(price: string, per: string, symbol: string | undefined): string | undefined {
  const paid = parseNumber(price);
  const quantity = parseNumber(per) || 1;
  if (!paid || quantity === 1) return undefined;
  return `= ${formatNumber(paid / quantity, 4)} per ${symbol ?? 'unit'}`;
}
