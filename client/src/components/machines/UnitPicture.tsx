import type { ReactNode } from 'react';
import { TypeIcon } from '@/components/ui/Display';
import type { Catalog } from '@/hooks/useCatalog';
import { describeDetected } from '@/lib/spoolMatch';
import type { Detected, Item, ItemType, PrinterFeeder, Slot, SubUnit } from '@/lib/types';
import styles from '@/components/machines/UnitPicture.module.css';

/** How many slots stand side by side: an AMS has four, and a longer tool changer continues in a second box. */
const PER_BOX = 4;

export function colourOf(item: Item | undefined, catalog: Catalog): string | null {
  if (!item) return null;
  const field = catalog.typeById.get(item.itemTypeId)?.fields.find((f) => f.fieldType === 'color');
  const value = field ? item.fields[field.key] : null;
  return typeof value === 'string' && value ? value : null;
}

/** What is in one slot: the linked item, or else the spool the printer sees there. */
export interface SlotView {
  slot: Slot;
  item: Item | undefined;
  type: ItemType | undefined;
  /** What the printer sees in this tray: live when there is a feeder, otherwise as last saved. */
  detected: Detected | null;
  /** The printer sees a spool here that is not tied to anything in stock yet. */
  unlinked: boolean;
  feeding: boolean;
  /** The slot in words, for a screen reader. */
  label: string;
}

export function slotViews(subUnit: SubUnit, itemById: Map<string, Item>, catalog: Catalog, feeder?: PrinterFeeder): SlotView[] {
  return subUnit.slots.map((slot) => {
    const item = slot.itemId ? itemById.get(slot.itemId) : undefined;
    const tray = feeder?.trays.find((candidate) => candidate.position === slot.position);
    const detected = tray ?? slot.detected;
    const unlinked = !item && detected?.state === 'loaded';
    const feeding = Boolean(tray?.active);
    const holds = item ? item.name : unlinked ? `${describeDetected(detected!)}, not linked to stock` : 'empty';
    return {
      slot, item, detected, unlinked, feeding,
      type: item && catalog.typeById.get(item.itemTypeId),
      label: [`Slot ${slot.label || slot.position}`, holds, feeding ? 'feeding now' : ''].filter(Boolean).join(', '),
    };
  });
}

/** A spool seen from the front. The winding gets thinner as it is used; with no figure to go by it is drawn three quarters full. */
function Spool({ colour, left }: { colour: string | null; left: number | null }) {
  const winding = 82 * (0.34 + 0.66 * Math.min(1, Math.max(0, left ?? 0.75)));
  const top = 47 - winding / 2;
  return (
    <svg className={styles.spool} viewBox="0 0 44 94" aria-hidden>
      <rect className={styles.core} x="5" y="33" width="34" height="28" />
      <rect className={styles.winding} x="5" y={top} width="34" height={winding} rx="2" fill={colour ?? undefined} />
      <path className={styles.turns} d={[11, 17, 23, 29, 35].map((x) => `M${x} ${top + 1}v${winding - 2}`).join('')} />
      <rect className={styles.flange} x="0" width="5" height="94" rx="2.5" />
      <rect className={styles.flange} x="39" width="5" height="94" rx="2.5" />
    </svg>
  );
}

function Contents({ view: { item, type, detected, unlinked }, catalog }: { view: SlotView; catalog: Catalog }) {
  if (item && !type?.fields.some((field) => field.fieldType === 'color')) return <TypeIcon icon={type?.icon} tone={type?.color} />; // a nozzle or a tool
  if (item) return <Spool colour={colourOf(item, catalog)} left={item.capacity ? item.quantity / item.capacity : null} />;
  if (unlinked) return <Spool colour={detected!.colour} left={detected!.remainingPercent === null ? null : detected!.remainingPercent / 100} />;
  return <span className={styles.empty} />;
}

interface UnitPictureProps {
  subUnit: SubUnit;
  views: SlotView[];
  catalog: Catalog;
  /** Small, and only the picture: the words are left to whatever it stands in. */
  compact?: boolean;
  /** What to write under a slot. */
  caption?: (view: SlotView) => ReactNode;
  onSlot?: (slot: Slot) => void;
  /** Given when pressing a slot chooses it. */
  isPicked?: (slot: Slot) => boolean;
}

/** A filament feeder as it looks on the bench: a box with its spools standing in their slots, or a bare stand for an external spool. */
export function UnitPicture({ subUnit, views, catalog, compact = false, caption, onSlot, isPicked }: UnitPictureProps) {
  const external = subUnit.externalId?.includes(':external:');
  const boxes = Array.from({ length: Math.ceil(views.length / PER_BOX) }, (_, index) => views.slice(index * PER_BOX, (index + 1) * PER_BOX));
  return boxes.map((box) => (
    <div key={box[0].slot.id} className={`${styles.box} ${external ? styles.stand : ''} ${compact ? styles.compact : ''}`} style={{ ['--slots' as string]: box.length }}>
      {box.map((view) => {
        const content = (
          <>
            <span className={styles.bay}>
              <Contents view={view} catalog={catalog} />
              <span className={styles.number}>{external ? 'Ext' : view.slot.label || view.slot.position}</span>
            </span>
            {caption && <span className={styles.caption}>{caption(view)}</span>}
          </>
        );
        const look = `${styles.slot} ${view.feeding ? styles.feeding : ''}`;
        return onSlot ? (
          <button key={view.slot.id} type="button" className={look} aria-label={view.label} aria-pressed={isPicked?.(view.slot)} onClick={() => onSlot(view.slot)}>
            {content}
          </button>
        ) : (
          <div key={view.slot.id} className={look} role="img" aria-label={view.label}>
            {content}
          </div>
        );
      })}
    </div>
  ));
}
