import { useEffect, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { Cog, FileBox, Pencil, Plus } from 'lucide-react';
import { AmountDialog, SetAmount } from '@/components/items/AmountLeft';
import { ItemForm } from '@/components/items/ItemForm';
import { ItemPicker } from '@/components/items/ItemPicker';
import { MachineForm, SubUnitForm } from '@/components/machines/MachineForms';
import { PrinterPanel } from '@/components/machines/PrinterPanel';
import { ReadingBadges, SlotSummary, SubUnitPanel, type SlotPicking } from '@/components/machines/SubUnitPanel';
import { AddChooser } from '@/components/reference/AddChooser';
import { ReferencePicker, type SpoolPreset } from '@/components/reference/ReferencePicker';
import { Button, IconButton } from '@/components/ui/Button';
import { Badge, Card, EmptyState, ErrorNote, Figure, Grid, Muted, PageHeader, PageSkeleton, SectionTitle, Swatch, TypeIcon } from '@/components/ui/Display';
import { Modal } from '@/components/ui/Modal';
import { useMachineFocus } from '@/context/FocusContext';
import { useWorkspace, useWsQuery } from '@/context/WorkspaceContext';
import { useCatalog, useItems } from '@/hooks/useCatalog';
import { useSlotActions } from '@/hooks/useSlotActions';
import { feederFor, usePrinterStates } from '@/hooks/usePrinters';
import { formatHours, formatQuantity, isLow, itemPlace } from '@/lib/format';
import { describeDetected, detectedGrams, isSpoolType, newSpoolFrom, rankForTray } from '@/lib/spoolMatch';
import type { AddResult } from '@/lib/reference';
import { MACHINE_STATUS } from '@/lib/status';
import type { Detected, Item, Machine, MaintenanceData, PrinterControlStatus, Slot, SubUnit } from '@/lib/types';
import styles from '@/components/machines/Machines.module.css';

type Dialog =
  | { kind: 'choose' }
  | { kind: 'catalogue' }
  | { kind: 'machine'; machine?: Machine }
  | { kind: 'subUnit'; subUnit?: SubUnit; machineId?: string }
  | { kind: 'slot'; subUnit: SubUnit; slot: Slot; picking: boolean }
  | { kind: 'newSpool'; subUnit: SubUnit; slot: Slot; initial: Partial<Item> }
  | { kind: 'spoolCatalogue'; subUnit: SubUnit; slot: Slot; preset: SpoolPreset }
  /** A spool was just linked: how much is on it? */
  | { kind: 'amount'; itemId: string; detected: Detected | null };

export function MachinesPage() {
  const { canEdit, canOperate, money } = useWorkspace();
  const catalog = useCatalog();
  const { items } = useItems();
  const subUnits = useWsQuery<SubUnit[]>('/sub-units');
  const maintenance = useWsQuery<MaintenanceData>('/maintenance');
  const control = useWsQuery<PrinterControlStatus>('/printer-control');
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const slots = useSlotActions();
  const busy = slots.busy;
  const { machine: focus } = useMachineFocus();
  const printers = usePrinterStates();
  const [dialog, setDialog] = useState<Dialog | null>(null);
  // A machine just added from the catalogue, opened for editing once the refreshed lists include it and its type.
  const [justAdded, setJustAdded] = useState<string | null>(null);

  useEffect(() => {
    if (!justAdded) return;
    const machine = catalog.machineById.get(justAdded);
    if (!machine || (machine.machineTypeId && !catalog.machineTypeById.has(machine.machineTypeId))) return;
    setJustAdded(null);
    setDialog({ kind: 'machine', machine });
  }, [justAdded, catalog.machineById, catalog.machineTypeById]);

  if (catalog.error || subUnits.error) return <ErrorNote>{catalog.error ?? subUnits.error}</ErrorNote>;
  if (catalog.loading || !subUnits.data) return <PageSkeleton title="Machines" subtitle="Equipment, attached hardware and what is loaded where." layout="cards" count={4} />;

  const itemById = new Map(items.map((i) => [i.id, i]));
  // A notification opens its own printer, whichever machine is in focus.
  const machines = focus && !params.has('printer') ? [focus] : catalog.machines;
  // Loose hardware belongs to no machine, so it only shows in the whole-workshop view.
  const unattached = focus ? [] : subUnits.data.filter((s) => !s.machineId || !catalog.machineById.has(s.machineId));

  const setSlot = async (subUnit: SubUnit, slot: Slot, itemId: string | null) => {
    if (await slots.setSlot(subUnit, slot, itemId)) setDialog(null);
  };

  /** Link a spool that is in stock, then ask how much is on it while the answer is at hand. */
  const link = async (subUnit: SubUnit, slot: Slot, itemId: string) => {
    if (await slots.setSlot(subUnit, slot, itemId)) setDialog({ kind: 'amount', itemId, detected: detectedIn(subUnit, slot) });
  };

  /** What the printer sees in a slot: live while it is reporting, otherwise what was last saved. */
  const detectedIn = (subUnit: SubUnit, slot: Slot): Detected | null =>
    feederFor(subUnit, subUnit.machineId ? printers.get(subUnit.machineId) : undefined)?.trays.find((tray) => tray.position === slot.position) ?? slot.detected;

  // One machine added: open it so the user can give it a name, serial number and location.
  const added = (result: AddResult) => {
    setDialog(null);
    if (result.machines.length === 1) setJustAdded(result.machines[0].id);
  };

  const renderSubUnit = (subUnit: SubUnit, canChange = true, picking?: SlotPicking) => (
    <SubUnitPanel
      key={subUnit.id}
      subUnit={subUnit}
      catalog={catalog}
      itemById={itemById}
      canEdit={canChange && canEdit}
      canLoad={canChange && canOperate}
      picking={picking}
      feeder={feederFor(subUnit, subUnit.machineId ? printers.get(subUnit.machineId) : undefined)}
      onEdit={() => setDialog({ kind: 'subUnit', subUnit })}
      // An empty slot goes straight to choosing; one the printer sees a spool in first shows what it sees.
      onSlot={(slot) => setDialog({ kind: 'slot', subUnit, slot, picking: !slot.itemId && detectedIn(subUnit, slot)?.state !== 'loaded' })}
    />
  );

  return (
    <>
      <PageHeader
        title="Machines"
        subtitle="Equipment, attached hardware and what is loaded where."
        actions={
          <>
            {control.data?.paired && (
              <Button icon={FileBox} onClick={() => navigate('/machines/files')}>
                Sliced files
              </Button>
            )}
            {canEdit && (
              <Button variant="primary" icon={Plus} onClick={() => setDialog({ kind: 'choose' })}>
                Add machine
              </Button>
            )}
          </>
        }
      />

      {catalog.machines.length === 0 && (
        <EmptyState
          icon={Cog}
          title="No machines yet"
>
          Add printers, lasers, CNC routers and finishing equipment from the built-in catalogue with their specs, feeders and maintenance schedules filled in, or by hand.
        </EmptyState>
      )}

      <Grid>
        {machines.map((machine) => {
          const machineType = machine.machineTypeId ? catalog.machineTypeById.get(machine.machineTypeId) : undefined;
          const attached = subUnits.data!.filter((s) => s.machineId === machine.id);
          const holding = attached.filter((s) => s.slots.length > 0);
          const due = (maintenance.data?.schedule ?? []).filter((e) => e.machineId === machine.id);
          const overdue = due.filter((e) => e.status === 'overdue').length;
          const soon = due.filter((e) => e.status === 'soon').length;
          const parts = items.filter((i) => i.compatibleMachineIds.includes(machine.id));
          const status = MACHINE_STATUS[machine.status];
          // Skip the make/model line when it only repeats the name.
          const makeModel = [machine.manufacturer, machine.model].filter(Boolean).join(' ');
          const printer = printers.get(machine.id);

          return (
            <Card key={machine.id} className={styles.machine}>
              <header className={styles.machineHead}>
                <TypeIcon icon={machineType?.icon ?? 'Cog'} size="lg" />
                <div className={styles.machineTitle}>
                  <h2 className={styles.machineName}>{machine.name}</h2>
                  <Muted>{[machineType?.name, makeModel !== machine.name ? makeModel : ''].filter(Boolean).join(' · ')}</Muted>
                </div>
                {canEdit && <IconButton icon={Pencil} label={`Edit ${machine.name}`} onClick={() => setDialog({ kind: 'machine', machine })} />}
              </header>

              <div className={styles.machineFacts}>
                <Badge tone={status.tone}>{status.label}</Badge>
                <Figure>{formatHours(machine.usageHours)}</Figure>
                {machine.hourlyCost > 0 && <Muted>{money(machine.hourlyCost)}/h</Muted>}
                {machine.locationId && <Muted>{catalog.locationById.get(machine.locationId)?.name}</Muted>}
              </div>

              <ReadingBadges readings={machine.specs} />

              {(overdue > 0 || soon > 0 || due.length > 0) && (
                <Link to="/maintenance" className={styles.serviceLink}>
                  {overdue > 0 && <Badge tone="danger">{overdue} overdue</Badge>}
                  {soon > 0 && <Badge tone="warn">{soon} due soon</Badge>}
                  {overdue + soon === 0 && <Badge tone="ok">Maintenance on track</Badge>}
                  <Muted>{due.length} scheduled task{due.length === 1 ? '' : 's'}</Muted>
                </Link>
              )}

              {machine.notes && <p className={styles.notes}>{machine.notes}</p>}

              {printer && <PrinterPanel state={printer} name={machine.name} filament={holding.length > 0 ? (picking) => holding.map((subUnit) => renderSubUnit(subUnit, false, picking)) : undefined} />}

              {attached.length > 0 && <div className={styles.subUnits}>{attached.map((subUnit) => renderSubUnit(subUnit))}</div>}

              {parts.length > 0 && (
                <div className={styles.parts}>
                  <SectionTitle count={parts.length}>Compatible parts and tooling</SectionTitle>
                  <ul className={styles.partList}>
                    {parts.map((part) => (
                      <li key={part.id}>
                        <Link to={`/inventory?item=${part.id}`} className={styles.part}>
                          <span className={styles.partName}>{part.name}</span>
                          <Figure tone={isLow(part) ? 'danger' : undefined}>{formatQuantity(part.quantity, part.unitId ? catalog.unitById.get(part.unitId) : null)}</Figure>
                        </Link>
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              {canEdit && (
                <div>
                  <Button size="sm" icon={Plus} onClick={() => setDialog({ kind: 'subUnit', machineId: machine.id })}>
                    Attach hardware
                  </Button>
                </div>
              )}
            </Card>
          );
        })}
      </Grid>

      {unattached.length > 0 && (
        <>
          <SectionTitle count={unattached.length}>Not attached to a machine</SectionTitle>
          <Grid>{unattached.map((subUnit) => renderSubUnit(subUnit))}</Grid>
        </>
      )}

      {dialog?.kind === 'choose' && (
        <AddChooser
          title="Add a machine"
          catalogue="Printers, lasers, CNC and finishing equipment, with specs and schedules"
          scratch={{ title: 'By hand', subtitle: 'Anything not in the catalogue' }}
          onCatalogue={() => setDialog({ kind: 'catalogue' })}
          onScratch={() => setDialog({ kind: 'machine' })}
          onClose={() => setDialog(null)}
        />
      )}
      {dialog?.kind === 'catalogue' && <ReferencePicker kinds={['machine']} onClose={() => setDialog(null)} onAdded={added} />}
      {dialog?.kind === 'machine' && <MachineForm catalog={catalog} machine={dialog.machine} onClose={() => setDialog(null)} />}
      {dialog?.kind === 'subUnit' && <SubUnitForm catalog={catalog} subUnit={dialog.subUnit} machineId={dialog.machineId} onClose={() => setDialog(null)} />}

      {dialog?.kind === 'slot' && !dialog.picking && (() => {
        const { subUnit, slot } = dialog;
        const item = slot.itemId ? itemById.get(slot.itemId) : undefined;
        const detected = detectedIn(subUnit, slot);
        const seen = detected?.state === 'loaded' ? detected : null;
        const grams = detectedGrams(seen);
        return (
          <Modal
            title={`${subUnit.name} · slot ${slot.position}`}
            onClose={() => setDialog(null)}
            footer={
              item ? (
                <>
                  <Button onClick={() => setSlot(subUnit, slot, null)} disabled={busy}>
                    Unload
                  </Button>
                  <Button variant="primary" onClick={() => setDialog({ ...dialog, picking: true })}>
                    Swap for another item
                  </Button>
                </>
              ) : (
                <>
                  {canEdit && seen && (
                    <>
                      <Button onClick={() => setDialog({ kind: 'newSpool', subUnit, slot, initial: newSpoolFrom(seen, catalog, subUnit.machineId) })}>Add as a new spool</Button>
                      <Button onClick={() => setDialog({ kind: 'spoolCatalogue', subUnit, slot, preset: { brand: seen.brand, material: seen.material, colour: seen.colour, machineId: subUnit.machineId } })}>Pick from catalogue</Button>
                    </>
                  )}
                  <Button variant="primary" onClick={() => setDialog({ ...dialog, picking: true })}>
                    Choose from stock
                  </Button>
                </>
              )
            }
          >
            {item && <SlotSummary item={item} catalog={catalog} />}
            {seen && (
              <div className={styles.detected}>
                {seen.colour && <Swatch color={seen.colour} size={28} />}
                <div className={styles.detectedText}>
                  <Muted>The printer reports</Muted>
                  <strong>{describeDetected(seen)}</strong>
                  {grams !== null && <Muted>about {grams} g of {seen.spoolWeightGrams} g</Muted>}
                </div>
              </div>
            )}
            {item && canOperate && <SetAmount item={item} catalog={catalog} detected={seen} />}
            {item ? (
              <Muted>
                {subUnit.externalId
                  ? 'This slot follows the printer: it unloads by itself when the spool is taken out. Unloading does not change stock.'
                  : 'Unloading does not change stock. The spool is then on the move until you put it away.'}
              </Muted>
            ) : (
              <Muted>
                This spool is not tied to anything in stock yet. Choose the item it is, pick the product from the catalogue, or add it as a new one with the form filled in from what the printer reads.
                {seen?.tagId ? ' It has a tag, so from then on it is recognised by itself wherever it is loaded.' : ''}
              </Muted>
            )}
          </Modal>
        );
      })()}

      {dialog?.kind === 'slot' && dialog.picking && (() => {
        const detected = detectedIn(dialog.subUnit, dialog.slot);
        const ranked = rankForTray(items.filter((i) => i.quantity > 0 && i.id !== dialog.slot.itemId), detected, catalog);
        const score = new Map(ranked.map((entry) => [entry.item.id, entry.score]));
        return (
          <ItemPicker
            title={`Load ${dialog.subUnit.name} · slot ${dialog.slot.position}`}
            items={ranked.map((entry) => entry.item)}
            catalog={catalog}
            note={(item) =>
              [
                (score.get(item.id) ?? 0) >= 2 ? 'matches what the printer reports' : score.get(item.id) === 1 ? 'same material' : '',
                itemPlace(item, catalog),
              ].filter(Boolean).join(' · ')
            }
            onPick={(item) => (isSpoolType(catalog.typeById.get(item.itemTypeId)) ? link : setSlot)(dialog.subUnit, dialog.slot, item.id)}
            onClose={() => setDialog(null)}
          />
        );
      })()}

      {dialog?.kind === 'spoolCatalogue' && (
        <ReferencePicker
          kinds={['filament']}
          preset={dialog.preset}
          onClose={() => setDialog(null)}
          // The catalogue made the item; put it in the slot it was read from.
          onAdded={(result) => (result.itemIds[0] ? void link(dialog.subUnit, dialog.slot, result.itemIds[0]) : setDialog(null))}
        />
      )}

      {dialog?.kind === 'amount' && itemById.has(dialog.itemId) && (
        <AmountDialog item={itemById.get(dialog.itemId)!} catalog={catalog} detected={dialog.detected} onClose={() => setDialog(null)} />
      )}

      {dialog?.kind === 'newSpool' && (
        <ItemForm
          catalog={catalog}
          initial={dialog.initial}
          onClose={() => setDialog(null)}
          // Once it exists, put it in the slot it was read from.
          onSaved={(saved) => void setSlot(dialog.subUnit, dialog.slot, saved.id)}
        />
      )}
    </>
  );
}
