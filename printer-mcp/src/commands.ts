import type { Doc } from '@filament-tracker/protocol';

/**
 * Every message this program can send a printer. There is no "send this G-code" command on purpose: the few lines
 * of G-code used are built here from checked numbers.
 *
 * MOSTLY UNCONFIRMED ON HARDWARE. On a real X2D (1 January 2027) the light, pause, resume and one single-colour print
 * start worked, with the right spool and nozzle. Stop, heat and speed have not been tried, nor anything on an H2D.
 * Written from public notes on how community tools talk to these printers (the
 * bambu-printer-manager protocol reference, OpenBambuAPI). Bambu Lab publishes no specification.
 */

export const SPEEDS = { quiet: 1, standard: 2, sport: 3, ludicrous: 4 } as const;

/**
 * The hottest this program will ask for. These are our own cautious limits, NOT the printer's specification;
 * the printer applies its own as well.
 */
export const HEAT_LIMITS = { nozzle: 300, bed: 110 } as const;
export type Heater = keyof typeof HEAT_LIMITS;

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
  | { kind: 'speed'; speed: keyof typeof SPEEDS }
  | { kind: 'light'; on: boolean }
  /** `tools`: every nozzle of a printer with more than one, to turn them all off. 0 is right and 1 is left. */
  | { kind: 'heat'; heater: Heater; celsius: number; tools?: number[] }
  | ({ kind: 'print' } & PrintStart);

/** The printer's own number for a tray: counted across four-tray feeders; an AMS HT unit is its own number. */
export const trayNumber = ({ feeder, tray }: TraySlot): number => (feeder >= 128 ? feeder : feeder * 4 + tray);

export function buildCommand(command: Command, sequenceId: string): Doc {
  switch (command.kind) {
    case 'pause':
    case 'resume':
    case 'stop':
      return { print: { sequence_id: sequenceId, command: command.kind, param: '' } };
    case 'speed':
      return { print: { sequence_id: sequenceId, command: 'print_speed', param: String(SPEEDS[command.speed]) } };
    case 'light':
      return {
        system: { sequence_id: sequenceId, command: 'ledctrl', led_node: 'chamber_light', led_mode: command.on ? 'on' : 'off', led_on_time: 500, led_off_time: 500, loop_times: 0, interval_time: 0 },
      };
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
