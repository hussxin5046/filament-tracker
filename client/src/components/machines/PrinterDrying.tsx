import { useState } from 'react';
import { Minus, Plus, Square, ThermometerSun } from 'lucide-react';
import { DRYERS, DRY_MAX_HOURS, dryChecks, drySuggestion } from '@filament-tracker/protocol/drying';
import type { Controls } from '@/components/machines/PrinterControls';
import { Button, IconButton } from '@/components/ui/Button';
import { Figure, Muted } from '@/components/ui/Display';
import { Checkbox } from '@/components/ui/Form';
import type { PrinterFeeder } from '@/lib/types';
import styles from '@/components/machines/Machines.module.css';

/** Drying what is in one AMS: starts with what suits everything in it. Printer control checks it all again. */
export function PrinterDrying({ feeder, controls: { busy, send, approve } }: { feeder: PrinterFeeder; controls: Controls }) {
  const dryer = feeder.dryer!;
  const unit = Number(feeder.key.slice(4));
  const materials = feeder.trays.flatMap(({ material }) => material ?? []);
  const suggestion = drySuggestion(dryer.kind, materials);
  const [want, setWant] = useState<{ celsius: number; hours: number } | null>(null);
  /** The checks that were ticked. Any change to them asks again. */
  const [seen, setSeen] = useState('');

  if (dryer.active) {
    return <div><Button size="sm" icon={Square} onClick={() => send('stop-drying', { unit })} disabled={busy['stop-drying']}>Stop drying</Button></div>;
  }
  if (!suggestion) return null;
  if (dryer.blocked) return <Muted>Cannot dry now: {dryer.blocked}.</Muted>;
  if (!want) return <div><Button size="sm" icon={ThermometerSun} onClick={() => setWant(suggestion)}>Dry</Button></div>;

  const { celsius, hours } = want;
  const { min, max } = DRYERS[dryer.kind];
  const checks = dryChecks(dryer.kind, materials, celsius);
  const key = checks.join();
  const heat = (by: number) => setWant({ hours, celsius: Math.min(max, Math.max(min, celsius + by)) });
  const time = (by: number) => setWant({ celsius, hours: Math.min(DRY_MAX_HOURS, Math.max(1, hours + by)) });
  return (
    <div className={styles.dry} role="group" aria-label={`Dry ${feeder.label}`}>
      <div className={styles.dryRow}>
        <span className={styles.heatName}>Temperature</span>
        <IconButton icon={Minus} label="Cooler" onClick={() => heat(-5)} disabled={celsius <= min} />
        <Figure>{celsius}°</Figure>
        <IconButton icon={Plus} label="Hotter" onClick={() => heat(5)} disabled={celsius >= max} />
      </div>
      <div className={styles.dryRow}>
        <span className={styles.heatName}>Time</span>
        <IconButton icon={Minus} label="Shorter" onClick={() => time(-1)} disabled={hours <= 1} />
        <Figure>{hours} h</Figure>
        <IconButton icon={Plus} label="Longer" onClick={() => time(1)} disabled={hours >= DRY_MAX_HOURS} />
      </div>
      {checks.map((check) => <Muted key={check}>{check}</Muted>)}
      {checks.length > 0 && <Checkbox label="I have seen this, dry it anyway" checked={seen === key} onChange={(on) => setSeen(on ? key : '')} />}
      <div className={styles.pair}>
        <Button onClick={() => setWant(null)}>Cancel</Button>
        <Button variant="primary" disabled={checks.length > 0 && seen !== key} onClick={() => approve({ task: { do: 'dry', unit, celsius, hours }, yes: 'Dry', no: 'Cancel' })}>Dry</Button>
      </div>
    </div>
  );
}
