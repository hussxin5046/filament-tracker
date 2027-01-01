import { useState } from 'react';
import { ArrowDown, ArrowLeft, ArrowRight, ArrowUp, House, Lightbulb, LightbulbOff, Pause } from 'lucide-react';
import { Button, IconButton } from '@/components/ui/Button';
import { Chip, ChipRow, ErrorNote, Muted, SectionTitle } from '@/components/ui/Display';
import { useConfirm } from '@/components/ui/Modal';
import { Select } from '@/components/ui/Select';
import { useToast } from '@/components/ui/Toast';
import { useWorkspace } from '@/context/WorkspaceContext';
import { api, ApiError } from '@/lib/api';
import type { ControlReply, PrinterFan, PrinterSpeed, PrinterState } from '@/lib/types';
import styles from '@/components/machines/Machines.module.css';

/** No answer, or a 5xx from Wrkbench or its hosting, is not the same as "no": the request may have got through. */
const failed = (error: unknown): string =>
  error instanceof ApiError && error.status >= 400 && error.status < 500 ? error.message : 'Not known, look at the printer. Wrkbench did not answer, so it may or may not have happened.';

/** What can be asked for, and what its message starts with when it did not plainly work. */
const ACTIONS = { pause: 'Pause', light: 'Light', speed: 'Speed', fan: 'Fan', home: 'Home', move: 'Move' } as const;
type Action = keyof typeof ACTIONS;

/**
 * Everything sent straight away through the workspace's printer control program. Held by the printer's card, not
 * by the pop-up with the buttons: "not known" has to stay readable when the pop-up is closed or the connection goes.
 */
export function usePrinterControls(state: PrinterState) {
  const { wsPath } = useWorkspace();
  const toast = useToast();
  const [busy, setBusy] = useState<Partial<Record<Action, boolean>>>({});
  // Anything but a plain yes stays until the next press: it matters too much for a message that fades.
  // One for each, so that switching the light never hides that a pause is not known.
  const [problem, setProblem] = useState<Partial<Record<Action, string>>>({});

  const say = (what: Action, text: string) => setProblem((now) => ({ ...now, [what]: text }));
  const send = async (what: Action, body: object = {}) => {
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
  return { busy, problem, send };
}

type Controls = ReturnType<typeof usePrinterControls>;

export function ControlProblems({ problem }: Pick<Controls, 'problem'>) {
  return (
    <>
      {(Object.keys(ACTIONS) as Action[]).map((what) => problem[what] && <ErrorNote key={what}>{`${ACTIONS[what]}: ${problem[what]}`}</ErrorNote>)}
    </>
  );
}

/** Both ways of switching the light are offered because Wrkbench does not read whether it is on. */
export function PrinterControls({ state, controls: { busy, send } }: { state: PrinterState; controls: Controls }) {
  return (
    <div className={styles.controls} role="group" aria-label="Printer controls">
      {(state.phase === 'printing' || state.phase === 'preparing') && (
        <Button variant="primary" icon={Pause} className={styles.pause} onClick={() => send('pause')} disabled={busy.pause}>
          {busy.pause ? 'Pausing…' : 'Pause'}
        </Button>
      )}
      <Button icon={Lightbulb} onClick={() => send('light', { on: true })} disabled={busy.light}>
        Light on
      </Button>
      <Button icon={LightbulbOff} onClick={() => send('light', { on: false })} disabled={busy.light}>
        Light off
      </Button>
    </div>
  );
}

const SPEEDS: Array<[PrinterSpeed, string]> = [['quiet', 'Silent'], ['standard', 'Standard'], ['sport', 'Sport'], ['ludicrous', 'Ludicrous']];
const FANS: Record<PrinterFan, string> = { part: 'Part fan', aux: 'Aux fan', aux2: 'Second aux fan', exhaust: 'Exhaust fan' };
const PERCENTS = [0, 10, 20, 30, 40, 50, 60, 70, 80, 90, 100];

/** Speed while it prints, the fans, and moving it by hand between prints. */
export function PrinterAdjust({ state, controls: { busy, send } }: { state: PrinterState; controls: Controls }) {
  const { adjust, phase } = state;
  if (!adjust) return null;
  if (!state.canAdjust) return <Muted>Update the printer control program to change the speed and fans and to move the printer from here.</Muted>;
  const between = phase === 'idle' || phase === 'finished' || phase === 'failed';
  return (
    <>
      {phase === 'printing' && (
        <>
          <SectionTitle>Speed</SectionTitle>
          <div className={styles.controls} role="group" aria-label="Print speed">
            {SPEEDS.map(([speed, label]) => (
              <Button key={speed} variant={adjust.speed === speed ? 'primary' : 'secondary'} aria-pressed={adjust.speed === speed} onClick={() => send('speed', { speed })} disabled={busy.speed}>
                {label}
              </Button>
            ))}
          </div>
        </>
      )}
      {adjust.fans.length > 0 && (
        <>
          <SectionTitle>Fans</SectionTitle>
          {adjust.fans.map(({ fan, percent, adjustable }) => (
            <label key={fan} className={styles.fan}>
              <span>{FANS[fan]}</span>
              {adjustable ? (
                <Select compact wrapClassName={styles.fanSelect} value={Math.round(percent / 10) * 10} onChange={(event) => send('fan', { fan, percent: Number(event.target.value) })} disabled={busy.fan}>
                  {PERCENTS.map((value) => (
                    <option key={value} value={value}>
                      {value ? `${value} %` : 'Off'}
                    </option>
                  ))}
                </Select>
              ) : (
                <Muted>{percent ? `${percent} %, set by the printer` : 'Off, set by the printer'}</Muted>
              )}
            </label>
          ))}
          {phase === 'printing' && <Muted>Changing a fan during a print can spoil it, and the print may set it back.</Muted>}
        </>
      )}
      {between && !state.tool && adjust.vertical && <PrinterMove adjust={adjust} vertical={adjust.vertical} busy={Boolean(busy.move || busy.home)} send={send} />}
    </>
  );
}

function PrinterMove({ adjust: { homed }, vertical, busy, send }: { adjust: NonNullable<PrinterState['adjust']>; vertical: 'bed' | 'nozzle'; busy: boolean; send: Controls['send'] }) {
  const confirm = useConfirm();
  const [mm, setMm] = useState<1 | 10>(1);
  const go = (direction: string) => () => send('move', { direction, mm });
  const home = async () => {
    const ok = await confirm({ title: 'Send the printer home?', message: 'The nozzle and bed will move by themselves. Check that the plate is clear and nobody has a hand inside.', confirmLabel: 'Go home' });
    if (ok) await send('home');
  };
  const part = vertical === 'bed' ? 'Bed' : 'Nozzle';
  return (
    <>
      <SectionTitle>Move</SectionTitle>
      <ChipRow label="How far each press moves">
        <Chip active={mm === 1} onClick={() => setMm(1)}>1 mm</Chip>
        <Chip active={mm === 10} onClick={() => setMm(10)}>10 mm</Chip>
      </ChipRow>
      <div className={styles.move}>
        <div className={styles.pad} role="group" aria-label="Move sideways">
          <IconButton icon={ArrowUp} label="Back" className={styles.padBack} onClick={go('back')} disabled={busy || !homed.y} />
          <IconButton icon={ArrowLeft} label="Left" className={styles.padLeft} onClick={go('left')} disabled={busy || !homed.x} />
          <IconButton icon={House} label="Home" className={styles.padHome} onClick={home} disabled={busy} />
          <IconButton icon={ArrowRight} label="Right" className={styles.padRight} onClick={go('right')} disabled={busy || !homed.x} />
          <IconButton icon={ArrowDown} label="Front" className={styles.padFront} onClick={go('front')} disabled={busy || !homed.y} />
        </div>
        <div className={styles.lift} role="group" aria-label={`Move the ${part.toLowerCase()} up or down`}>
          <Button icon={ArrowUp} onClick={go('up')} disabled={busy || !homed.z}>{`${part} up`}</Button>
          <Button icon={ArrowDown} onClick={go('down')} disabled={busy || !homed.z}>{`${part} down`}</Button>
        </div>
      </div>
      <Muted>{homed.x && homed.y && homed.z ? 'Look at the plate first: a finished print still on it can hit the nozzle.' : 'The printer does not know where it is yet. Press the house to send it home first.'}</Muted>
    </>
  );
}
