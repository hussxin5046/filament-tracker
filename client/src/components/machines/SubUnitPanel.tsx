import type { ReactNode } from 'react';
import { Settings2 } from 'lucide-react';
import { IconButton } from '@/components/ui/Button';
import { UnitPicture, colourOf, slotViews } from '@/components/machines/UnitPicture';
import { Badge, Figure, Muted, Swatch } from '@/components/ui/Display';
import type { Catalog } from '@/hooks/useCatalog';
import { formatQuantity, isLow, summarizeFields } from '@/lib/format';
import type { Item, PrinterFeeder, Reading, Slot, SubUnit } from '@/lib/types';
import styles from '@/components/machines/Machines.module.css';

/** "40 W", "256 mm", but "18%" and "65°C": symbols sit against the number, words get a space. */
const withUnit = ({ value, unit }: Reading) => (unit ? (/^[\p{L}\d]/u.test(unit) ? `${value} ${unit}` : `${value}${unit}`) : value);

/** Label / value / unit rows (sub-unit readings, machine specifications) as a wrapping row of badges. */
export function ReadingBadges({ readings }: { readings: Reading[] }) {
  if (readings.length === 0) return null;
  return (
    <div className={styles.readingBadges}>
      {readings.map((reading) => (
        <Badge key={reading.label}>
          {reading.label} {withUnit(reading)}
        </Badge>
      ))}
    </div>
  );
}

export function SlotSummary({ item, catalog }: { item: Item | undefined; catalog: Catalog }) {
  if (!item) return <Muted>Empty</Muted>;
  const type = catalog.typeById.get(item.itemTypeId);
  const colour = colourOf(item, catalog);
  return (
    <div className={styles.slotSummary}>
      {colour && <Swatch color={colour} size={28} />}
      <div>
        <strong>{item.name}</strong>
        <div>
          <Muted>{type ? summarizeFields(type.fields, item.fields) : ''}</Muted>
        </div>
      </div>
      <Figure>{formatQuantity(item.quantity, item.unitId ? catalog.unitById.get(item.unitId) : null)}</Figure>
    </div>
  );
}

/** Choosing a slot by the printer's own number for it: "1:0" is the second AMS, first slot. */
export interface SlotPicking {
  picked: string | null;
  onPick: (slot: string) => void;
  /** What goes under an AMS that can dry. */
  drying: (feeder: PrinterFeeder) => ReactNode;
}

interface SubUnitPanelProps {
  /** Pressing a slot of an AMS picks it, in place of linking stock to it. */
  picking?: SlotPicking;
  subUnit: SubUnit;
  catalog: Catalog;
  itemById: Map<string, Item>;
  canEdit: boolean;
  /** Loading and unloading slots: operators may, without editing the attachment itself. */
  canLoad?: boolean;
  onEdit: () => void;
  onSlot: (slot: Slot) => void;
  /** The live feeder behind a printer-kept unit: fresher than what was last saved, and knows which tray is feeding. */
  feeder?: PrinterFeeder;
}

/** Readings as the printer gives them right now, in the same words the saved ones use. */
function liveReadings(feeder: PrinterFeeder): Array<{ label: string; value: string; unit: string }> {
  const readings: Array<{ label: string; value: string; unit: string }> = [];
  if (feeder.humidityPercent !== null) readings.push({ label: 'Humidity', value: String(Math.round(feeder.humidityPercent)), unit: '%' });
  else if (feeder.humidityLevel !== null) readings.push({ label: 'Dryness', value: `${feeder.humidityLevel} of 5`, unit: '' });
  if (feeder.temperature !== null) readings.push({ label: 'Temperature', value: String(Math.round(feeder.temperature)), unit: '°C' });
  return readings;
}

/** What a drying feeder is doing right now, in the same words the saved status note uses. */
function dryingNote(feeder: PrinterFeeder): string {
  if (!feeder.drying) return '';
  const { remainingMinutes: minutes, targetTemp, filament } = feeder.drying;
  const what = `Drying${filament ? ` ${filament}` : ''}${targetTemp ? ` at ${Math.round(targetTemp)} °C` : ''}`;
  if (minutes === null) return what;
  const left = minutes >= 60 ? `${Math.floor(minutes / 60)} h${minutes % 60 ? ` ${minutes % 60} min` : ''}` : `${minutes} min`;
  return `${what}, about ${left} left`;
}

export function SubUnitPanel({ subUnit, catalog, itemById, canEdit, canLoad = canEdit, onEdit, onSlot, feeder, picking }: SubUnitPanelProps) {
  const ams = picking && feeder?.key.startsWith('ams:') ? feeder.key.slice(4) : null;
  const numberOf = (slot: Slot) => `${ams}:${slot.position - 1}`;
  const readings = feeder ? liveReadings(feeder) : subUnit.readings;
  const note = feeder ? dryingNote(feeder) : subUnit.statusNote;
  return (
    <section className={`${styles.subUnit} ${subUnit.slots.length ? '' : styles.subUnitPlain}`}>
      <header className={styles.subUnitHead}>
        <div className={styles.subUnitTitle}>
          <strong>{subUnit.name}</strong>
          {subUnit.kind && subUnit.kind !== subUnit.name && <Muted>{subUnit.kind}</Muted>}
          {subUnit.externalId && <Muted>read from the printer</Muted>}
        </div>
        {canEdit && <IconButton icon={Settings2} label={`Edit ${subUnit.name}`} size="sm" onClick={onEdit} />}
      </header>
      {(readings.length > 0 || note) && (
        <div className={styles.subUnitFacts}>
          <ReadingBadges readings={readings} />
          {note && <Muted>{note}</Muted>}
        </div>
      )}
      {picking && feeder?.dryer && picking.drying(feeder)}
      {subUnit.slots.length > 0 && (
        <UnitPicture
          subUnit={subUnit}
          views={slotViews(subUnit, itemById, catalog, feeder)}
          catalog={catalog}
          onSlot={ams !== null ? (slot) => picking!.onPick(numberOf(slot)) : canLoad ? onSlot : undefined}
          isPicked={ams !== null ? (slot) => picking!.picked === numberOf(slot) : undefined}
          caption={({ item, detected, unlinked, feeding }) => (
            <>
              {item || unlinked ? <strong>{item ? item.name : (detected!.subType ?? detected!.material)}</strong> : <span className={styles.slotEmpty}>Empty</span>}
              {item && <Figure tone={isLow(item) ? 'danger' : undefined}>{formatQuantity(item.quantity, item.unitId ? catalog.unitById.get(item.unitId) : null)}</Figure>}
              {unlinked && <span className={canLoad ? styles.slotLink : styles.slotEmpty}>{canLoad ? 'Link to stock' : 'Not linked'}</span>}
              {feeding && <span className={styles.slotFeeding}>Feeding</span>}
            </>
          )}
        />
      )}
    </section>
  );
}
