import { useEffect, useState } from 'react';
import { Bell } from 'lucide-react';
import { Button } from '@/components/ui/Button';
import { ErrorNote, Muted, SectionTitle } from '@/components/ui/Display';
import { Checkbox } from '@/components/ui/Form';
import { currentAlerts, pushSupported, setAlerts, stopAlerts, type AlertKind } from '@/lib/push';
import styles from '@/components/settings/Settings.module.css';

const KINDS: Array<{ id: AlertKind; label: string; hint?: string }> = [
  { id: 'spaghetti', label: 'Possible spaghetti', hint: 'On printers that look for it themselves.' },
  { id: 'paused', label: 'A print paused by itself', hint: 'Such as when a spool runs out.' },
  { id: 'fault', label: 'A fault or a failed print' },
  { id: 'finished', label: 'A print has finished' },
];

/** What this one phone or computer is told about the printers. Each device has its own choice. */
export function NotificationsSection() {
  /** Null is off; undefined is not known yet. */
  const [kinds, setKinds] = useState<AlertKind[] | null | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  useEffect(() => void currentAlerts().then(setKinds, () => setKinds(null)), []);

  const change = async (next: AlertKind[]) => {
    setBusy(true);
    setProblem('');
    try {
      if (next.length) setKinds(await setAlerts(next));
      else {
        await stopAlerts();
        setKinds(null);
      }
    } catch (error) {
      setProblem(error instanceof Error ? error.message : 'Something went wrong');
    }
    setBusy(false);
  };

  return (
    <>
      <SectionTitle>Notifications on this device</SectionTitle>
      <Muted>
        {pushSupported() ? 'Hear about your printers when Wrkbench is closed. Press a notification to see the camera, with Pause and Stop beside it.'
          : /iPhone|iPad/.test(navigator.userAgent) ? 'On an iPhone or iPad, first add Wrkbench to the Home Screen: press Share, then Add to Home Screen. Open it from there and come back here.'
            : 'This browser cannot show notifications.'}
      </Muted>
      {pushSupported() && kinds === null && <div><Button icon={Bell} disabled={busy} onClick={() => change(['spaghetti', 'paused', 'fault'])}>Turn on notifications</Button></div>}
      {kinds && (
        <div className={styles.general}>
          {KINDS.map(({ id, label, hint }) => (
            <Checkbox key={id} label={label} hint={hint} disabled={busy} checked={kinds.includes(id)} onChange={(on) => change(on ? [...kinds, id] : kinds.filter((kind) => kind !== id))} />
          ))}
          <div><Button disabled={busy} onClick={() => change([])}>Turn off</Button></div>
        </div>
      )}
      {problem && <ErrorNote>{problem}</ErrorNote>}
    </>
  );
}
