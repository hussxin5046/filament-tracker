import { useEffect, useState } from 'react';
import { SlidersHorizontal } from 'lucide-react';
import { Button } from '@/components/ui/Button';
import { Badge, Figure, Meter, Muted, Readout, SectionTitle } from '@/components/ui/Display';
import { Modal } from '@/components/ui/Modal';
import { CameraView } from '@/components/machines/CameraView';
import { ControlProblems, PrinterAdjust, PrinterControls, usePrinterControls } from '@/components/machines/PrinterControls';
import { PrintThumbnail } from '@/components/machines/PrintThumbnail';
import { formatDuration } from '@/lib/format';
import { PRINTER_CONNECTION, PRINTER_ERROR_TONE, PRINTER_PHASE } from '@/lib/status';
import { useWorkspace } from '@/context/WorkspaceContext';
import type { PrinterState, PrinterTemp } from '@/lib/types';
import styles from '@/components/machines/Machines.module.css';

/** How long ago the figures were taken, for printers that are not reporting right now. */
function age(asOf: number | null, now: number): string {
  if (!asOf) return '';
  const minutes = Math.round((now - asOf) / 60_000);
  if (minutes < 2) return 'a moment ago';
  if (minutes < 90) return `${minutes} min ago`;
  if (minutes < 48 * 60) return `${Math.round(minutes / 60)} h ago`;
  return `${Math.round(minutes / 1440)} days ago`;
}

/**
 * What a connected printer is doing right now: its state, the print and how long is left, and any error codes. Read
 * from the printer; nothing here can be edited.
 */
function PrinterSummary({ state }: { state: PrinterState }) {
  // The time left counts down here between reports, so the server need not send one every minute.
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 30_000);
    return () => window.clearInterval(timer);
  }, []);

  const phase = PRINTER_PHASE[state.phase];
  const connection = PRINTER_CONNECTION[state.connection];
  const live = state.connection === 'live';
  const waiting = state.connection === 'never_seen' || (state.asOf === null && !live);
  const busy = state.phase === 'printing' || state.phase === 'paused' || state.phase === 'preparing';
  const left = live && busy && state.endsAt ? Math.max(0, state.endsAt - now) : null;

  return (
    <>
      <div className={styles.printerHead}>
        {!waiting && <Badge tone={live ? phase.tone : 'neutral'}>{state.print?.kind === 'laser' && state.phase === 'printing' ? 'Laser job running' : phase.label}</Badge>}
        {!live && <Badge tone={connection.tone}>{connection.label}</Badge>}
      </div>
      {!live && <Muted>{[connection.hint, !waiting && state.asOf ? `Last heard from ${age(state.asOf, now)}.` : ''].filter(Boolean).join(' ')}</Muted>}

      {!waiting && state.print && (
        <div className={styles.printJob}>
          {state.thumbnailRunId && <PrintThumbnail runId={state.thumbnailRunId} name={state.print.name} />}
          <div className={styles.printJobBody}>
            <div className={styles.printJobHead}>
              <strong className={styles.printName}>{state.print.name}</strong>
              {state.print.progress !== null && <Readout>{state.print.progress} %</Readout>}
            </div>
            {state.print.progress !== null && <Meter value={state.print.progress} max={100} tone={state.phase === 'failed' ? 'danger' : 'accent'} label={`${state.print.name ?? 'Print'} progress`} />}
            <Muted>
              {[
                state.print.layer !== null && state.print.totalLayers ? `Layer ${state.print.layer} of ${state.print.totalLayers}` : '',
                left !== null ? `about ${formatDuration(left)} left` : '',
              ].filter(Boolean).join(' · ')}
            </Muted>
          </div>
        </div>
      )}

      {!waiting && state.errors.length > 0 && (
        <ul className={styles.printerErrors}>
          {state.errors.map((error) => (
            <li key={error.code}>
              <Badge tone={PRINTER_ERROR_TONE[error.severity]}>{error.severity === 'info' ? 'Notice' : error.severity === 'warning' ? 'Warning' : 'Error'}</Badge>
              <span className={styles.errorText}>{error.message ?? 'The printer reports a code Wrkbench has no description for.'}</span>
              {error.url ? (
                <a href={error.url} target="_blank" rel="noreferrer noopener" className={styles.errorCode} title="What this code means, on the maker's site">
                  {error.code}
                </a>
              ) : (
                <span className={styles.errorCode}>{error.code}</span>
              )}
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

/** One reading: how hot it is and is heading for, and what is fitted. */
function Fact({ label, temp, detail }: { label: string; temp: PrinterTemp | null; detail?: string }) {
  const hot = temp && temp.current !== null;
  return (
    <div>
      <dt>{label}</dt>
      {hot && (
        <dd>
          <Figure>{Math.round(temp.current!)} °C</Figure> {temp.target ? <Muted>to {Math.round(temp.target)} °C</Muted> : null}
        </dd>
      )}
      {(detail || !hot) && <dd>{detail || 'Unknown'}</dd>}
    </div>
  );
}

/** Each nozzle, the bed and the chamber. Temperatures only while the printer is reporting: an old one says nothing about now. */
function PrinterFacts({ state }: { state: PrinterState }) {
  const live = state.connection === 'live';
  return (
    <dl className={styles.printerFacts}>
      {state.tool && <Fact label="Tool fitted" temp={null} detail={state.tool} />}
      {state.extruders.map(({ label, temp, nozzle, active }) => (
        <Fact
          key={label}
          label={label}
          temp={live ? temp : null}
          detail={[live && active && state.extruders.length > 1 ? 'In use' : '', nozzle.diameter !== null ? `${nozzle.diameter} mm` : '', nozzle.type ?? ''].filter(Boolean).join(' · ')}
        />
      ))}
      {live && typeof state.bed?.current === 'number' && <Fact label="Bed" temp={state.bed} />}
      {live && typeof state.chamber?.current === 'number' && <Fact label="Chamber" temp={state.chamber} />}
    </dl>
  );
}

/**
 * A printer's part of its machine's card. Only what is read at a glance: the camera, the buttons and the temperatures
 * are in a pop-up, and load when it is opened.
 */
export function PrinterPanel({ state, name }: { state: PrinterState; name: string }) {
  const { canOperate } = useWorkspace();
  const controls = usePrinterControls(state);
  const [open, setOpen] = useState(false);
  const act = canOperate && Boolean(state.control);
  const label = act ? (state.camera ? 'Controls and camera' : 'Controls') : state.camera ? 'Camera and temperatures' : 'Temperatures';

  return (
    <section className={styles.printer} aria-label="Printer status">
      <PrinterSummary state={state} />
      {!open && <ControlProblems problem={controls.problem} />}
      {/* A printer not heard from yet has nothing to show. */}
      {(state.asOf !== null || state.connection === 'live') && (
        <Button block icon={SlidersHorizontal} onClick={() => setOpen(true)}>
          {label}
        </Button>
      )}
      {open && (
        <Modal title={name} size="lg" onClose={() => setOpen(false)}>
          <div className={styles.printerDialog}>
            <div className={styles.printerDialogPart}>
              {state.camera && state.connection === 'live' && <CameraView printerId={state.printerLinkId} />}
              <PrinterSummary state={state} />
              {act && state.connection === 'live' && <PrinterControls state={state} controls={controls} />}
              <ControlProblems problem={controls.problem} />
            </div>
            <div className={styles.printerDialogPart}>
              <SectionTitle>Nozzles and temperature</SectionTitle>
              <PrinterFacts state={state} />
              {act && state.connection === 'live' && <PrinterAdjust state={state} controls={controls} />}
              <Muted>{[state.modelName, state.firmware && `firmware ${state.firmware}`].filter(Boolean).join(' · ')}</Muted>
            </div>
          </div>
        </Modal>
      )}
    </section>
  );
}
