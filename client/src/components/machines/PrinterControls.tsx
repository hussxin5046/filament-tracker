import { useEffect, useState } from 'react';
import { ArrowDown, ArrowLeft, ArrowRight, ArrowUp, House, Lightbulb, Minus, Pause, Play, Plus, Square } from 'lucide-react';
import { failed, type Approval } from '@/components/machines/ApproveDialog';
import { Button, IconButton } from '@/components/ui/Button';
import { ErrorNote, Figure, Muted, SectionTitle } from '@/components/ui/Display';
import { useConfirm } from '@/components/ui/Modal';
import { useToast } from '@/components/ui/Toast';
import { useWorkspace } from '@/context/WorkspaceContext';
import { api } from '@/lib/api';
import type { ControlReply, PrinterFan, PrinterHeater, PrinterSpeed, PrinterState, PrinterTemp, SpaghettiLevel } from '@/lib/types';
import styles from '@/components/machines/Machines.module.css';

/** What can be asked for, and what its message starts with when it did not plainly work. */
const ACTIONS = { pause: 'Pause', light: 'Light', speed: 'Speed', fan: 'Fan', home: 'Home', move: 'Move', cool: 'Heater', 'stop-drying': 'Drying', spaghetti: 'Spaghetti detection' } as const;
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

  /** What is being asked with a passkey. The dialog for it stands beside the pop-up, not in it. */
  const [approval, approve] = useState<Approval | null>(null);

  const say = (what: Action, text: string) => setProblem((now) => ({ ...now, [what]: text }));
  /** True when the printer plainly said yes. */
  const send = async (what: Action, body: object = {}): Promise<boolean> => {
    setBusy((now) => ({ ...now, [what]: true }));
    say(what, '');
    try {
      const { result, message } = await api.put<ControlReply>(wsPath(`/printers/${state.printerLinkId}/${what}`)!, body);
      if (result === 'accepted') toast(message);
      else say(what, result === 'unknown' ? `Not known, look at the printer. ${message}` : message);
      return result === 'accepted';
    } catch (error) {
      say(what, failed(error));
      return false;
    } finally {
      setBusy((now) => ({ ...now, [what]: false }));
    }
  };
  return { busy, problem, send, approval, approve };
}

export type Controls = ReturnType<typeof usePrinterControls>;

export function ControlProblems({ problem }: Pick<Controls, 'problem'>) {
  return (
    <>
      {(Object.keys(ACTIONS) as Action[]).map((what) => problem[what] && <ErrorNote key={what}>{`${ACTIONS[what]}: ${problem[what]}`}</ErrorNote>)}
    </>
  );
}

/**
 * What was just asked for, shown in place of the reading until the printer's own report moves. Without it a switch
 * or slider would jump back for a second after every press. Given up on when nothing changes.
 */
function useAsked<T>(reading: T): [T, (value: T | null) => void] {
  const [asked, setAsked] = useState<T | null>(null);
  useEffect(() => setAsked(null), [reading]);
  useEffect(() => {
    if (asked === null) return;
    const timer = window.setTimeout(() => setAsked(null), 10_000);
    return () => window.clearTimeout(timer);
  }, [asked]);
  return [asked ?? reading, setAsked];
}

/** A few choices joined in one bar, the chosen one raised. */
function Segments<T extends string | number>({ label, options, value, onChange, disabled }: { label: string; options: Array<{ id: T; label: string; detail?: string }>; value: T | null; onChange: (id: T) => void; disabled?: boolean }) {
  return (
    <div className={styles.segments} role="group" aria-label={label}>
      {options.map((option) => (
        <button key={option.id} type="button" className={styles.segment} aria-pressed={option.id === value} onClick={() => onChange(option.id)} disabled={disabled}>
          {option.label}
          {option.detail && <small>{option.detail}</small>}
        </button>
      ))}
    </div>
  );
}

/** Pause or Resume, Stop and the light, under the print. */
export function PrinterControls({ state, controls: { busy, send, approve } }: { state: PrinterState; controls: Controls }) {
  const [on, setOn] = useAsked(state.adjust?.light ?? null);
  const underWay = state.phase === 'printing' || state.phase === 'preparing' || state.phase === 'paused';
  const light = async (next: boolean) => {
    if (on !== null) setOn(next);
    if (!(await send('light', { on: next }))) setOn(null);
  };
  return (
    <div className={styles.controls} role="group" aria-label="Printer controls">
      {state.start?.going && !underWay && (
        <Button block variant="danger" icon={Square} onClick={() => send('pause')} disabled={busy.pause}>Call off the print</Button>
      )}
      {underWay && (
        <div className={styles.pair}>
          {state.phase !== 'paused' ? (
            <Button block variant="primary" icon={Pause} onClick={() => send('pause')} disabled={busy.pause}>
              {busy.pause ? 'Pausing…' : 'Pause'}
            </Button>
          ) : state.canApprove && (
            <Button block variant="primary" icon={Play} onClick={() => approve({ task: { do: 'resume' }, yes: 'Resume', no: 'Stay paused' })}>Resume</Button>
          )}
          {state.canApprove && (
            <Button block variant="danger" icon={Square} onClick={() => approve({ task: { do: 'stop' }, yes: 'Stop print', no: state.phase === 'paused' ? 'Stay paused' : 'Keep printing', danger: true })}>Stop</Button>
          )}
        </div>
      )}
      {on === null ? (
        // This printer does not say whether its light is on, so both ways are offered.
        <div className={styles.light}>
          <Lightbulb size={18} aria-hidden />
          <span>Light</span>
          <Button size="sm" aria-label="Light on" onClick={() => light(true)} disabled={busy.light}>On</Button>
          <Button size="sm" aria-label="Light off" onClick={() => light(false)} disabled={busy.light}>Off</Button>
        </div>
      ) : (
        <button type="button" role="switch" aria-checked={on} aria-label="Light" className={styles.light} onClick={() => light(!on)} disabled={busy.light}>
          <Lightbulb size={18} aria-hidden />
          <span>Light</span>
          <Muted>{on ? 'On' : 'Off'}</Muted>
          <span className={styles.switch} aria-hidden />
        </button>
      )}
    </div>
  );
}

/** Where each heater starts when it is off, the same as the approved draft. */
const USUAL = { nozzle: 200, bed: 55, chamber: 40 };

interface Heater {
  id: PrinterHeater;
  label: string;
  temp: PrinterTemp | null;
  inUse?: boolean;
  /** The most it may be set to; null when it cannot be set from here. */
  most: number | null;
}

function heatersOf(state: PrinterState, settable: boolean): Heater[] {
  const heats = settable ? state.adjust?.heats : undefined;
  // The printer lists its right nozzle first. Shown the way round they are, left on the left.
  const nozzles = [...state.extruders].sort((a, b) => a.label.localeCompare(b.label));
  const two = nozzles.length > 1;
  return [
    ...nozzles.map(({ label, temp, active }): Heater => ({ id: two ? (/left/i.test(label) ? 'left' : 'right') : 'nozzle', label, temp, inUse: active && two, most: heats?.nozzle ?? null })),
    ...(typeof state.bed?.current === 'number' ? [{ id: 'bed' as const, label: 'Bed', temp: state.bed, most: heats?.bed ?? null }] : []),
    ...(typeof state.chamber?.current === 'number' ? [{ id: 'chamber' as const, label: 'Chamber', temp: state.chamber, most: heats?.chamber ?? null }] : []),
  ];
}

/** Each nozzle, the bed and the chamber. Only while the printer is reporting: an old temperature says nothing about now. */
export function PrinterTemperatures({ state, act, controls: { busy, send, approve } }: { state: PrinterState; act: boolean; controls: Controls }) {
  const [open, setOpen] = useState<PrinterHeater | null>(null);
  const [want, setWant] = useState(0);
  const heaters = heatersOf(state, act && Boolean(state.canApprove));
  const editing = heaters.find(({ id, most }) => id === open && most !== null);
  const between = state.phase === 'idle' || state.phase === 'finished' || state.phase === 'failed';
  const pick = ({ id, temp }: Heater) => {
    setOpen(open === id ? null : id);
    setWant(temp?.target ? Math.round(temp.target) : USUAL[id === 'bed' || id === 'chamber' ? id : 'nozzle']);
  };
  return (
    <>
      <SectionTitle action={heaters.some(({ most }) => most !== null) && <Muted>Tap one to change it</Muted>}>Temperature</SectionTitle>
      <div className={styles.temperatures}>
        {heaters.map((heater) => {
          const { id, label, temp, inUse, most } = heater;
          const content = (
            <>
              <span className={styles.temperatureName}>
                {label}
                {inUse && <span>In use</span>}
              </span>
              <span className={styles.temperatureNow}>
                <Figure>{typeof temp?.current === 'number' ? `${Math.round(temp.current)}°` : 'Unknown'}</Figure>
                {typeof temp?.target === 'number' && <small>{temp.target ? `→ ${Math.round(temp.target)}°` : 'off'}</small>}
              </span>
            </>
          );
          return most === null
            ? <div key={id} className={styles.temperature}>{content}</div>
            : <button key={id} type="button" className={styles.temperature} aria-pressed={open === id} onClick={() => pick(heater)}>{content}</button>;
        })}
      </div>
      {editing && (
        <div className={styles.heat} role="group" aria-label={`Set the ${editing.label.toLowerCase()}`}>
          <span className={styles.heatName}>{editing.label}</span>
          <IconButton icon={Minus} label="Cooler" onClick={() => setWant(Math.max(5, want - 5))} />
          <Figure>{want}°</Figure>
          <IconButton icon={Plus} label="Hotter" onClick={() => setWant(Math.min(editing.most!, want + 5))} />
          {between && Boolean(editing.temp?.target) && <Button onClick={async () => (await send('cool', { heater: editing.id })) && setOpen(null)} disabled={busy.cool}>Turn off</Button>}
          <Button variant="primary" onClick={() => approve({ task: { do: 'heat', heater: editing.id, celsius: want }, yes: 'Set', no: 'Cancel' })}>Set</Button>
        </div>
      )}
    </>
  );
}

/** Loading and unloading, under the pictures of what is in each slot. `picked` is the printer's own number for a slot. */
export function PrinterFilament({ state, picked, controls: { approve } }: { state: PrinterState; picked: string | null; controls: Controls }) {
  const between = state.phase === 'idle' || state.phase === 'finished' || state.phase === 'failed';
  const [feeder, position] = (picked ?? ':').split(':');
  const tray = state.feeders.find(({ key }) => key === `ams:${feeder}`)?.trays.find((candidate) => candidate.position === Number(position) + 1);
  const off = !between || Boolean(state.tool) || !tray || tray.state === 'empty';
  const go = (what: 'load' | 'unload') => () => approve({ task: { do: what, slot: picked! }, yes: what === 'load' ? 'Load' : 'Unload', no: 'Cancel' });
  return (
    <>
      <div className={styles.pair}>
        <Button block onClick={go('load')} disabled={off || tray!.active}>Load</Button>
        <Button block onClick={go('unload')} disabled={off || !tray!.active}>Unload</Button>
      </div>
      <Muted>
        {!between ? 'Loading and unloading wait until the print has finished.'
          : state.tool ? 'Filament cannot be changed from here with a tool fitted.'
            : tray?.state === 'empty' ? 'That slot is empty.'
              : tray?.active ? 'This one is in the nozzle. Unload takes it back.' : 'Pick a slot, then load it into the nozzle.'}
      </Muted>
    </>
  );
}

/** The percentages are Bambu Lab's own, from the screen guide on its wiki. */
const SPEEDS: Array<{ id: PrinterSpeed; label: string; detail: string }> = [
  { id: 'quiet', label: 'Silent', detail: '50%' },
  { id: 'standard', label: 'Standard', detail: '100%' },
  { id: 'sport', label: 'Sport', detail: '124%' },
  { id: 'ludicrous', label: 'Ludicrous', detail: '166%' },
];
const FANS: Record<PrinterFan, string> = { part: 'Part', aux: 'Aux', aux2: 'Second aux', exhaust: 'Exhaust' };

function FanSlider({ fan, percent, disabled, send }: { fan: PrinterFan; percent: number; disabled: boolean; send: Controls['send'] }) {
  const [asked, setAsked] = useAsked(percent);
  // While it is being dragged. Sent once, on letting go.
  const [dragged, setDragged] = useState<number | null>(null);
  const shown = dragged ?? asked;
  const commit = async () => {
    if (dragged === null) return;
    setDragged(null);
    setAsked(dragged);
    if (!(await send('fan', { fan, percent: dragged }))) setAsked(null);
  };
  return (
    <label className={styles.fan}>
      <span className={styles.fanHead}>
        {FANS[fan]}
        <Figure>{shown}%</Figure>
      </span>
      <input
        type="range" min={0} max={100} step={10} value={shown} disabled={disabled} aria-label={`${FANS[fan]} fan`} aria-valuetext={`${shown}%`}
        onChange={(event) => setDragged(Number(event.target.value))} onPointerUp={commit} onKeyUp={commit} onBlur={commit}
      />
    </label>
  );
}

const WATCHING: Array<{ id: SpaghettiLevel; label: string }> = [{ id: 'off', label: 'Off' }, { id: 'low', label: 'Low' }, { id: 'medium', label: 'Medium' }, { id: 'high', label: 'High' }];

/** The printer's own camera check, for printers that have one. */
function Spaghetti({ state, controls: { busy, send } }: { state: PrinterState; controls: Pick<Controls, 'busy' | 'send'> }) {
  const [level, setLevel] = useAsked(state.adjust?.spaghetti?.level ?? null);
  if (level === null) return null;
  const change = async (next: SpaghettiLevel) => {
    setLevel(next);
    if (!(await send('spaghetti', { level: next }))) setLevel(null);
  };
  return (
    <>
      <SectionTitle>Spaghetti detection</SectionTitle>
      <Segments label="Spaghetti detection" options={WATCHING} value={level} onChange={change} disabled={!state.canWatch || busy.spaghetti} />
      <Muted>{state.canWatch ? 'The printer watches with its own camera. Higher notices more, and is wrong more often.' : 'Update the printer control program to change this from here.'}</Muted>
    </>
  );
}

/** Speed and fans. Always in the same place, and greyed out when the printer would not take them. */
export function PrinterAdjust({ state, controls: { busy, send } }: { state: PrinterState; controls: Controls }) {
  const { adjust } = state;
  const printing = state.phase === 'printing';
  const [speed, setSpeed] = useAsked(adjust?.speed ?? null);
  if (!adjust) return null;
  const change = async (next: PrinterSpeed) => {
    setSpeed(next);
    if (!(await send('speed', { speed: next }))) setSpeed(null);
  };
  return (
    <>
      <SectionTitle>Speed</SectionTitle>
      <Segments label="Print speed" options={SPEEDS} value={printing ? speed : null} onChange={change} disabled={!state.canAdjust || !printing || busy.speed} />
      {adjust.fans.length > 0 && (
        <>
          <SectionTitle>Fans</SectionTitle>
          <div className={styles.fans}>
            {adjust.fans.map(({ fan, percent, adjustable }) => <FanSlider key={fan} fan={fan} percent={percent} disabled={!state.canAdjust || !adjustable} send={send} />)}
          </div>
        </>
      )}
      <Muted>
        {!state.canAdjust
          ? UPDATE_FIRST
          : [
              printing ? 'Changing a fan during a print can spoil it, and the print may set it back.' : 'Speed can be changed while something is printing.',
              adjust.fans.some((fan) => !fan.adjustable) ? 'The printer runs the greyed out fans by itself.' : '',
            ].filter(Boolean).join(' ')}
      </Muted>
      <Spaghetti state={state} controls={{ busy, send }} />
    </>
  );
}

const UPDATE_FIRST = 'Update the printer control program to change the speed and fans and to move the printer from here.';
const STEPS: Array<{ id: 1 | 10; label: string }> = [{ id: 1, label: '1 mm' }, { id: 10, label: '10 mm' }];

/** Moving it by hand, between prints. */
export function PrinterMove({ state, controls: { busy, send } }: { state: PrinterState; controls: Controls }) {
  const confirm = useConfirm();
  const [mm, setMm] = useState<1 | 10>(1);
  const { adjust, phase } = state;
  const homed = adjust?.homed ?? { x: false, y: false, z: false };
  const between = phase === 'idle' || phase === 'finished' || phase === 'failed';
  const off = !state.canAdjust || !between || Boolean(state.tool) || !adjust?.vertical || Boolean(busy.move || busy.home);
  const go = (direction: string) => () => send('move', { direction, mm });
  const home = async () => {
    const ok = await confirm({ title: 'Send the printer home?', message: 'The nozzle and bed will move by themselves. Check that the plate is clear and nobody has a hand inside.', confirmLabel: 'Go home' });
    if (ok) await send('home');
  };
  const part = adjust?.vertical === 'nozzle' ? 'Nozzle' : 'Bed';
  const note = !adjust?.vertical
    ? 'Wrkbench does not know how this model moves, so it cannot be moved from here.'
    : !state.canAdjust
      ? UPDATE_FIRST
      : state.tool
        ? 'The printer cannot be moved from here with a tool fitted.'
        : !between
          ? 'Moving waits until the print has finished.'
          : homed.x && homed.y && homed.z
            ? 'Check that the plate is clear and nothing is in the way: you may not be beside the printer.'
            : 'The printer does not know where it is yet. Press the house to send it home first.';
  return (
    <>
      <Segments label="How far each press moves" options={STEPS} value={mm} onChange={setMm} />
      <div className={styles.move}>
        <div className={styles.pad} role="group" aria-label="Move the print head">
          <IconButton icon={ArrowUp} label="Back" className={styles.padBack} onClick={go('back')} disabled={off || !homed.y} />
          <IconButton icon={ArrowLeft} label="Left" className={styles.padLeft} onClick={go('left')} disabled={off || !homed.x} />
          <IconButton icon={House} label="Home" className={styles.padHome} onClick={home} disabled={off} />
          <IconButton icon={ArrowRight} label="Right" className={styles.padRight} onClick={go('right')} disabled={off || !homed.x} />
          <IconButton icon={ArrowDown} label="Front" className={styles.padFront} onClick={go('front')} disabled={off || !homed.y} />
          <span className={styles.padName}>Print head</span>
        </div>
        <div className={`${styles.pad} ${styles.lift}`} role="group" aria-label={`Move the ${part.toLowerCase()} up or down`}>
          <IconButton icon={ArrowUp} label={`${part} up`} className={styles.padBack} onClick={go('up')} disabled={off || !homed.z} />
          <IconButton icon={ArrowDown} label={`${part} down`} className={styles.padFront} onClick={go('down')} disabled={off || !homed.z} />
          <span className={styles.padName}>{part}</span>
        </div>
      </div>
      <Muted>{note}</Muted>
    </>
  );
}
