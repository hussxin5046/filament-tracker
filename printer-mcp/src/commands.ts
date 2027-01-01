import { SPEEDS, type Direction, type Doc, type Fan, type HeaterName, type SpaghettiLevel, type Speed } from '@filament-tracker/protocol';
import { DRYERS, DRY_MAX_HOURS, type DryerKind } from '@filament-tracker/protocol/drying';
import { FAN_IDS, heatsFor } from '../../server/src/integrations/bambu/adjust';

/**
 * Every message this program can send a printer. There is no "send this G-code" command on purpose: the few lines
 * of G-code used are built here from checked numbers.
 *
 * MOSTLY UNCONFIRMED ON HARDWARE. On a real X2D (1 January 2027) the light, pause, resume and one single-colour print
 * start worked, with the right spool and nozzle. Stop, heat, filament, speed, fans and moving have not been tried, nor
 * anything on an H2D. Fans, moving, temperatures and filament send what Bambu Studio's own source sends (see
 * bambu/adjust.ts, and DeviceManager.cpp, DevChamberCtrl.cpp and StatusPanel.cpp there).
 * Written from public notes on how community tools talk to these printers (the
 * bambu-printer-manager protocol reference, OpenBambuAPI). Bambu Lab publishes no specification.
 */

/**
 * The hottest this program will ask for. These are our own cautious limits, NOT the printer's specification;
 * the printer applies its own as well.
 */
export const HEAT_LIMITS = { nozzle: 300, bed: 110 } as const;
export type Heater = keyof typeof HEAT_LIMITS;

/** From here up the chamber heater comes on, by the same files. Bambu Studio lets nobody ask for more than 60. */
export const CHAMBER_HEATS_FROM = 40;

/** The most this will set a heater to on this model; null when it cannot be set at all. */
export const heatLimit = (heater: HeaterName, model: string | null): number | null => heatsFor(model)[heater === 'left' || heater === 'right' ? 'nozzle' : heater];

/**
 * The models a print may be started on. The start message below is written for these only: other models are reported
 * to want another file address and other values, and a wrong one could do anything from nothing to spoiling a print.
 *
 * To add a model: try a start on a real one with someone beside it, give it its own values below if it needs them,
 * and only then list it here, by the exact name readStatus gives it. The H2D and X2D are the exceptions: they are
 * listed so that they can be tried under supervision. Being listed does NOT mean that trial has passed, and that the
 * X2D takes the same message as the H2D is a guess from both having two nozzles.
 */
const START_MODELS: readonly string[] = ['H2D', 'X2D'];

/** Why a print must not be started on this model, or null when it may be. */
export function cannotStart(model: string | null): string | null {
  if (model !== null && START_MODELS.includes(model)) return null;
  return `This version only starts prints on: ${START_MODELS.join(', ')}. ${model ? `This printer reports itself as ${model}` : 'This printer does not say which model it is'}. Start this one from its screen or Bambu Studio`;
}

export interface TraySlot {
  /** 0-15 for a feeder with four trays, 128 and up for a single-spool AMS HT. */
  feeder: number;
  /** From 0. */
  tray: number;
}

export interface PrintStart {
  /** What the printer calls itself. See START_MODELS. */
  model: string | null;
  remoteName: string;
  title: string;
  plate: number;
  /** One entry per filament number in the file, from 1. Null for a number this plate does not use. */
  slots: Array<TraySlot | null>;
}

export type Command =
  | { kind: 'pause' | 'resume' | 'stop' }
  | { kind: 'speed'; speed: Speed }
  | { kind: 'light'; on: boolean }
  /** `structured`: the printer says it takes this as a message of its own, instead of a line of G-code. */
  | { kind: 'fan'; fan: Fan; percent: number; structured: boolean }
  | { kind: 'home'; structured: boolean }
  | { kind: 'move'; direction: Direction; mm: 1 | 10; vertical: 'bed' | 'nozzle'; structured: boolean }
  /** `tools`: every nozzle of a printer with more than one, to turn them all off. 0 is right and 1 is left. */
  | { kind: 'heat'; heater: Heater; celsius: number; tools?: number[] }
  /** One nozzle of a printer with two, the bed, or the chamber, as messages of their own. `extruder`: 0 is right and 1 is left. */
  | { kind: 'temperature'; heater: 'nozzle' | 'bed' | 'chamber'; celsius: number; extruder?: 0 | 1; structured: boolean }
  /** `slot` is the tray to load, or the one to take back. Temperatures are the middle of each filament's own range, -1 when not known. */
  | { kind: 'filament'; load: boolean; slot: TraySlot; from: number; to: number }
  /** `cooling` is the temperature its filament softens at, sent along as Bambu Studio does. */
  | { kind: 'dry'; unit: number; dryer: DryerKind; filament: string; celsius: number; hours: number; cooling: number }
  | { kind: 'stop_drying'; unit: number }
  /** `module`: the printer's name for the check, which differs between models. */
  | { kind: 'spaghetti'; level: SpaghettiLevel; module: 'spaghetti_detector' | 'printing_monitor' }
  | ({ kind: 'print' } & PrintStart);

/** The printer's own number for a tray: counted across four-tray feeders; an AMS HT unit is its own number. */
export const trayNumber = ({ feeder, tray }: TraySlot): number => (feeder >= 128 ? feeder : feeder * 4 + tray);

/** For a printer whose bed goes up and down: a larger Z is a lower bed. */
const MOVES: Record<Direction, ['X' | 'Y' | 'Z', 1 | -1]> = { left: ['X', -1], right: ['X', 1], back: ['Y', 1], front: ['Y', -1], up: ['Z', -1], down: ['Z', 1] };

export function buildCommand(command: Command, sequenceId: string): Doc {
  switch (command.kind) {
    case 'pause':
    case 'resume':
    case 'stop':
      return { print: { sequence_id: sequenceId, command: command.kind, param: '' } };
    case 'speed':
      return { print: { sequence_id: sequenceId, command: 'print_speed', param: String(SPEEDS.indexOf(command.speed) + 1) } };
    case 'light':
      return {
        system: { sequence_id: sequenceId, command: 'ledctrl', led_node: 'chamber_light', led_mode: command.on ? 'on' : 'off', led_on_time: 500, led_off_time: 500, loop_times: 0, interval_time: 0 },
      };
    case 'fan': {
      const { fan, percent, structured } = command;
      if (!Number.isInteger(percent / 10) || percent < 0 || percent > 100) throw new Error('A fan is set in steps of 10, from 0 to 100');
      if (structured) return { print: { sequence_id: sequenceId, command: 'set_fan', fan_index: FAN_IDS[fan], speed: percent } };
      return { print: { sequence_id: sequenceId, command: 'gcode_line', param: `M106 P${FAN_IDS[fan]} S${Math.floor((percent / 10) * 25.5)} \n` } };
    }
    case 'home':
      return { print: command.structured ? { sequence_id: sequenceId, command: 'back_to_center' } : { sequence_id: sequenceId, command: 'gcode_line', param: 'G28 \n' } };
    case 'move': {
      const [axis, way] = MOVES[command.direction];
      // Where the bed slides and the nozzle rises, the same button means the opposite number.
      const sign = command.vertical === 'nozzle' && axis !== 'X' ? -way : way;
      if (command.structured) return { print: { sequence_id: sequenceId, command: 'xyz_ctrl', axis, dir: sign, mode: command.mm === 10 ? 1 : 0 } };
      // M211 keeps the printer's own limits on for the move, then puts them back as they were.
      const line = `G1 ${axis}${(sign * command.mm).toFixed(1)} F${axis === 'Z' ? 900 : 3000}`;
      return { print: { sequence_id: sequenceId, command: 'gcode_line', param: `M211 S \nM211 X1 Y1 Z1\nM1002 push_ref_mode\nG91 \n${line}\nM1002 pop_ref_mode\nM211 R\n` } };
    }
    case 'heat': {
      const { heater, celsius, tools } = command;
      if (!Number.isInteger(celsius) || celsius < 0 || celsius > HEAT_LIMITS[heater]) throw new Error(`${heater} temperature must be a whole number from 0 to ${HEAT_LIMITS[heater]}`);
      if (tools) {
        // Which number is which nozzle is not confirmed on hardware. Turning all of them off does not depend on it; heating one would.
        if (heater !== 'nozzle' || celsius !== 0 || !tools.length || !tools.every((tool) => tool === 0 || tool === 1)) throw new Error('Nozzles can only be named to turn them off');
        return { print: { sequence_id: sequenceId, command: 'gcode_line', param: tools.map((tool) => `M104 T${tool} S0\n`).join('') } };
      }
      // With no tool number, M104 sets the nozzle in use.
      return { print: { sequence_id: sequenceId, command: 'gcode_line', param: `${heater === 'bed' ? 'M140' : 'M104'} S${celsius}\n` } };
    }
    case 'temperature': {
      const { heater, celsius, extruder, structured } = command;
      if (!Number.isInteger(celsius) || celsius < 0 || celsius > HEAT_LIMITS.nozzle) throw new Error('That is not a temperature this can set');
      if (heater === 'chamber') return { print: { sequence_id: sequenceId, command: 'set_ctt', ctt_val: celsius } };
      if (heater === 'nozzle' && extruder !== undefined) return { print: { sequence_id: sequenceId, command: 'set_nozzle_temp', extruder_index: extruder, target_temp: celsius } };
      if (heater === 'bed' && structured) return { print: { sequence_id: sequenceId, command: 'set_bed_temp', temp: celsius } };
      return { print: { sequence_id: sequenceId, command: 'gcode_line', param: `${heater === 'bed' ? 'M140' : 'M104'} S${celsius}\n` } };
    }
    case 'filament': {
      const { load, slot, from, to } = command;
      return {
        print: {
          sequence_id: sequenceId, command: 'ams_change_filament', curr_temp: from, tar_temp: to, ams_id: slot.feeder,
          // 255 is how an unload is marked.
          target: load ? trayNumber(slot) : 255, slot_id: load ? slot.tray : 255,
        },
      };
    }
    case 'dry': {
      const { unit, dryer, filament, celsius, hours, cooling } = command;
      const { min, max } = DRYERS[dryer];
      if (!Number.isInteger(celsius) || celsius < min || celsius > max || !Number.isInteger(hours) || hours < 1 || hours > DRY_MAX_HOURS) throw new Error('That is not a drying temperature or time this can set');
      return {
        print: {
          sequence_id: sequenceId, command: 'ams_filament_drying', ams_id: unit, zone_id: 0, mode: 1, filament, temp: celsius, duration: hours,
          humidity: 0, rotate_tray: false, cooling_temp: cooling, close_power_conflict: false,
        },
      };
    }
    case 'stop_drying':
      return {
        print: {
          sequence_id: sequenceId, command: 'ams_filament_drying', ams_id: command.unit, mode: 0, filament: '', temp: 0, duration: 0,
          humidity: 0, rotate_tray: false, cooling_temp: 0, close_power_conflict: false,
        },
      };
    case 'spaghetti': {
      const on = command.level !== 'off';
      return {
        xcam: {
          sequence_id: sequenceId, command: 'xcam_control_set', module_name: command.module, control: on, enable: on, print_halt: true,
          ...(on ? { halt_print_sensitivity: command.level } : {}),
        },
      };
    }
    case 'print': {
      const refusal = cannotStart(command.model);
      if (refusal) throw new Error(refusal);
      return {
        print: {
          sequence_id: sequenceId,
          command: 'project_file',
          param: `Metadata/plate_${command.plate}.gcode`,
          file: command.remoteName,
          url: `ftp:///${command.remoteName}`,
          subtask_name: command.title,
          md5: '',
          // All zero for a print that did not come from Bambu Lab's cloud.
          project_id: '0', profile_id: '0', task_id: '0', subtask_id: '0',
          bed_type: 'auto',
          // Dual-nozzle firmware is reported to want 0/1 for these, but true/false for the two below.
          bed_leveling: 1, flow_cali: 1, vibration_cali: 1, layer_inspect: 0,
          timelapse: false,
          use_ams: true,
          ams_mapping: command.slots.map((slot) => (slot ? trayNumber(slot) : -1)),
          ams_mapping2: command.slots.map((slot) => (slot ? { ams_id: slot.feeder, slot_id: slot.tray } : { ams_id: 255, slot_id: 255 })),
        },
      };
    }
  }
}
