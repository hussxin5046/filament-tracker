import { useState } from 'react';
import { Lightbulb, LightbulbOff, Pause } from 'lucide-react';
import { Button } from '@/components/ui/Button';
import { ErrorNote } from '@/components/ui/Display';
import { useToast } from '@/components/ui/Toast';
import { useWorkspace } from '@/context/WorkspaceContext';
import { api, ApiError } from '@/lib/api';
import type { ControlReply, PrinterState } from '@/lib/types';
import styles from '@/components/machines/Machines.module.css';

/** No answer, or a 5xx from Wrkbench or its hosting, is not the same as "no": the request may have got through. */
const failed = (error: unknown): string =>
  error instanceof ApiError && error.status >= 400 && error.status < 500 ? error.message : 'Not known, look at the printer. Wrkbench did not answer, so it may or may not have happened.';

/**
 * Pause and light, sent straight away through the workspace's printer control program. Both ways of switching the
 * light are offered because Wrkbench does not read whether it is on. Stays in place when the connection goes, without
 * its buttons: that is when "not known" has to be readable.
 */
export function PrinterControls({ state }: { state: PrinterState }) {
  const ready = state.control && state.connection === 'live';
  const { wsPath } = useWorkspace();
  const toast = useToast();
  const [busy, setBusy] = useState({ pause: false, light: false });
  // Anything but a plain yes stays on the card until the next press: it matters too much for a message that fades.
  // One for each, so that switching the light never hides that a pause is not known.
  const [problem, setProblem] = useState({ pause: '', light: '' });

  const say = (what: 'pause' | 'light', text: string) => setProblem((now) => ({ ...now, [what]: text }));
  const send = async (what: 'pause' | 'light', body: object = {}) => {
    setBusy((now) => ({ ...now, [what]: true }));
    say(what, '');
    try {
      const { result, message } = await api.put<ControlReply>(wsPath(`/printers/${state.printerLinkId}/${what}`)!, body);
      if (result === 'accepted') toast(message);
      else say(what, result === 'unknown' ? `Not known, look at the printer. ${message}` : message);
    } catch (error) {
      say(what, failed(error));
    } finally {
      setBusy((now) => ({ ...now, [what]: false }));
    }
  };

  return (
    <>
      {ready && (
        <div className={styles.controls} role="group" aria-label="Printer controls">
          {(state.phase === 'printing' || state.phase === 'preparing') && (
            <Button size="sm" icon={Pause} onClick={() => send('pause')} disabled={busy.pause}>
              {busy.pause ? 'Pausing…' : 'Pause'}
            </Button>
          )}
          <Button size="sm" icon={Lightbulb} onClick={() => send('light', { on: true })} disabled={busy.light}>
            Light on
          </Button>
          <Button size="sm" icon={LightbulbOff} onClick={() => send('light', { on: false })} disabled={busy.light}>
            Light off
          </Button>
        </div>
      )}
      {problem.pause && <ErrorNote>{`Pause: ${problem.pause}`}</ErrorNote>}
      {problem.light && <ErrorNote>{`Light: ${problem.light}`}</ErrorNote>}
    </>
  );
}
