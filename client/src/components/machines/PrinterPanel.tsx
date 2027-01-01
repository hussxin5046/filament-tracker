import { useEffect, useState, type ReactNode } from 'react';
import { FileBox, SlidersHorizontal } from 'lucide-react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { Button } from '@/components/ui/Button';
import { Badge, ErrorNote, Meter, Muted, Readout, Tabs } from '@/components/ui/Display';
import { Modal } from '@/components/ui/Modal';
import { ApproveDialog } from '@/components/machines/ApproveDialog';
import { CameraView } from '@/components/machines/CameraView';
import { ControlProblems, PrinterAdjust, PrinterControls, PrinterFilament, PrinterMove, PrinterTemperatures, usePrinterControls } from '@/components/machines/PrinterControls';
import { PrinterDrying } from '@/components/machines/PrinterDrying';
import type { SlotPicking } from '@/components/machines/SubUnitPanel';
import { PrintThumbnail } from '@/components/machines/PrintThumbnail';
import { formatDuration } from '@/lib/format';
import { PRINTER_CONNECTION, PRINTER_ERROR_TONE, PRINTER_PHASE } from '@/lib/status';
import { useWorkspace } from '@/context/WorkspaceContext';
import type { PrinterState } from '@/lib/types';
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

const notHeardFrom = (state: PrinterState) => state.connection === 'never_seen' || (state.asOf === null && state.connection !== 'live');

/** What it is doing, and the trouble when it is not reporting. */
function PrinterBadges({ state }: { state: PrinterState }) {
  const phase = PRINTER_PHASE[state.phase];
  const connection = PRINTER_CONNECTION[state.connection];
  const live = state.connection === 'live';
  return (
    <>
      {!notHeardFrom(state) && <Badge tone={live ? phase.tone : 'neutral'}>{state.print?.kind === 'laser' && state.phase === 'printing' ? 'Laser job running' : phase.label}</Badge>}
      {!live && <Badge tone={connection.tone}>{connection.label}</Badge>}
    </>
  );
}

/**
 * What a connected printer is doing right now: its state, the print and how long is left, and any error codes. Read
 * from the printer; nothing here can be edited. `nothing` stands in for the print when there is none under way.
 */
function PrinterSummary({ state, nothing }: { state: PrinterState; nothing?: ReactNode }) {
  // The time left counts down here between reports, so the server need not send one every minute.
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 30_000);
    return () => window.clearInterval(timer);
  }, []);

  const connection = PRINTER_CONNECTION[state.connection];
  const live = state.connection === 'live';
  const waiting = notHeardFrom(state);
  const busy = state.phase === 'printing' || state.phase === 'paused' || state.phase === 'preparing';
  const left = live && busy && state.endsAt ? Math.max(0, state.endsAt - now) : null;

  return (
    <>
      {!live && <Muted>{[connection.hint, !waiting && state.asOf ? `Last heard from ${age(state.asOf, now)}.` : ''].filter(Boolean).join(' ')}</Muted>}

      {live && state.start && (state.start.going
        ? <p role="status"><strong>{state.start.title}</strong> <Muted>{state.start.message}</Muted></p>
        : <ErrorNote>{`${state.start.title}: ${state.start.message}`}</ErrorNote>)}
      {nothing}
      {!nothing && !waiting && state.print && (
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

type Tab = 'print' | 'filament' | 'move';

/** The pop-up: the camera and the print beside three tabs, the way Bambu Studio lays a printer out. */
function PrinterDialog({ state, name, filament, act, controls, onClose }: PrinterPanelProps & { act: boolean; controls: ReturnType<typeof usePrinterControls>; onClose: () => void }) {
  const navigate = useNavigate();
  const [tab, setTab] = useState<Tab>('print');
  const [picked, setPicked] = useState<string | null>(null);
  const live = state.connection === 'live';
  const loads = act && live && Boolean(state.canApprove);
  const fitted = [
    state.tool ? `${state.tool} fitted` : '',
    ...state.extruders.map(({ label, nozzle }) => (nozzle.diameter !== null || nozzle.type ? `${label} ${[nozzle.diameter !== null ? `${nozzle.diameter} mm` : '', nozzle.type ?? ''].filter(Boolean).join(' ')}` : '')),
    state.modelName ?? '',
    state.firmware ? `firmware ${state.firmware}` : '',
  ].filter(Boolean).join(' · ');
  const nothing = live && (state.phase === 'idle' || state.phase === 'finished') && (
    <div className={styles.nothing}>
      <div>
        <strong>Nothing printing</strong>
        {state.print?.name && <Muted>Last print: {state.print.name}</Muted>}
      </div>
      {act && <Button icon={FileBox} onClick={() => navigate('/machines/files')}>Sliced files</Button>}
    </div>
  );
  return (
    <Modal title={name} badge={<PrinterBadges state={state} />} size="xl" onClose={onClose}>
      <div className={styles.printerDialog}>
        <div className={styles.printerDialogPart}>
          {state.camera && live && <CameraView printerId={state.printerLinkId} />}
          <PrinterSummary state={state} nothing={nothing} />
          {act && live && <PrinterControls state={state} controls={controls} />}
          <ControlProblems problem={controls.problem} />
        </div>
        <div className={styles.printerDialogPart}>
          <div className={styles.printerTabs}>
            <Tabs<Tab>
              active={tab}
              onChange={setTab}
              tabs={[{ id: 'print', label: 'Print' }, ...(filament ? [{ id: 'filament' as const, label: 'Filament' }] : []), ...(act && live ? [{ id: 'move' as const, label: 'Move' }] : [])]}
            />
          </div>
          {tab === 'filament' && filament?.(loads ? { picked, onPick: setPicked, drying: (feeder) => state.canDry && <PrinterDrying key={String(feeder.dryer?.active)} feeder={feeder} controls={controls} /> } : undefined)}
          {tab === 'filament' && loads && <PrinterFilament state={state} picked={picked} controls={controls} />}
          {tab === 'move' && act && live && <PrinterMove state={state} controls={controls} />}
          {tab === 'print' && (
            <>
              {live && !state.tool && <PrinterTemperatures state={state} act={act} controls={controls} />}
              {act && live && <PrinterAdjust state={state} controls={controls} />}
              <Muted>{fitted}</Muted>
            </>
          )}
        </div>
      </div>
    </Modal>
  );
}

interface PrinterPanelProps {
  state: PrinterState;
  name: string;
  /** What is loaded, as pictures of the units attached to this machine. With `picking`, a slot can be chosen in them. */
  filament?: (picking?: SlotPicking) => ReactNode;
}

/**
 * A printer's part of its machine's card. Only what is read at a glance: the camera, the buttons and the temperatures
 * are in a pop-up, and load when it is opened.
 */
export function PrinterPanel({ state, name, filament }: PrinterPanelProps) {
  const { canOperate } = useWorkspace();
  const controls = usePrinterControls(state);
  // A notification links here with the printer to open.
  const [params, setParams] = useSearchParams();
  const [open, setOpen] = useState(params.get('printer') === state.machineId);
  const close = () => {
    setOpen(false);
    if (params.has('printer')) setParams({}, { replace: true });
  };
  const act = canOperate && Boolean(state.control);
  const label = act ? (state.camera ? 'Controls and camera' : 'Controls') : state.camera ? 'Camera and temperatures' : 'Temperatures';

  return (
    <section className={styles.printer} aria-label="Printer status">
      <div className={styles.printerHead}>
        <PrinterBadges state={state} />
      </div>
      <PrinterSummary state={state} />
      {!open && <ControlProblems problem={controls.problem} />}
      {/* A printer not heard from yet has nothing to show. */}
      {(state.asOf !== null || state.connection === 'live') && (
        <Button block icon={SlidersHorizontal} onClick={() => setOpen(true)}>
          {label}
        </Button>
      )}
      {open && <PrinterDialog state={state} name={name} filament={filament} act={act} controls={controls} onClose={close} />}
      {controls.approval && <ApproveDialog {...controls.approval} printerId={state.printerLinkId} onClose={() => controls.approve(null)} />}
    </section>
  );
}
