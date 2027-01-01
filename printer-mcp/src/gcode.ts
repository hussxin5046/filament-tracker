import { deflateRawSync } from 'node:zlib';

/**
 * Reading a plate's G-code: where every layer puts plastic, with which filament, and the settings it was sliced with.
 *
 * This is what the printer will actually run, not the slicer's picture of it. It understands the comments Bambu
 * Studio and Orca write ("; CHANGE_LAYER", "; FEATURE: Outer wall") and the PrusaSlicer family's (";LAYER_CHANGE",
 * ";TYPE:"). It never changes the file.
 */

/** Positions are kept in fiftieths of a millimetre, so 16 bits reach 655 mm either side of the plate's zero. */
export const UNITS_PER_MM = 50;
const MAX_POINTS = 6_000_000;
/** Four bits hold the line type. Names after the first fifteen share the last place, as "Other". */
const MAX_FEATURES = 16;
const MAX_LAYERS = 20_000;

/** The slicer settings worth showing, by the name they have in the file. */
const SETTINGS = new Set([
  'layer_height', 'initial_layer_print_height', 'sparse_infill_pattern', 'sparse_infill_density', 'wall_loops', 'enable_support', 'support_type',
  'brim_type', 'curr_bed_type', 'print_sequence', 'nozzle_temperature', 'printable_area', 'print_settings_id',
]);

export interface LayerPreview {
  /** Height of the top of each layer, in mm. */
  z: number[];
  /** How many runs belong to each layer. */
  runsInLayer: number[];
  /** Line types, by number. */
  features: string[];
  /** Filament numbers (from 1) that put plastic down, lowest first. */
  filaments: number[];
  settings: Record<string, string>;
  bounds: { minX: number; minY: number; maxX: number; maxY: number };
  /** How far a drawn line may be from the real one, in mm. */
  toleranceMm: number;
  /** Deflated: one 32-bit number per run (points, filament, line type), see packRun. */
  runs: Buffer;
  /** Deflated: 16-bit x and y of every point, each as the step from the point before. */
  points: Buffer;
}

export const packRun = (points: number, filament: number, feature: number): number => ((points << 10) | (filament << 4) | feature) >>> 0;
const MAX_RUN = (1 << 22) - 1;

class Growing<T extends Int16Array | Uint32Array> {
  length = 0;
  constructor(private data: T, private readonly make: (size: number) => T) {}
  push(value: number): void {
    if (this.length === this.data.length) {
      const bigger = this.make(this.data.length * 2);
      bigger.set(this.data);
      this.data = bigger;
    }
    this.data[this.length++] = value;
  }
  packed(): Buffer {
    return deflateRawSync(Buffer.from(this.data.buffer, 0, this.length * this.data.BYTES_PER_ELEMENT), { level: 6 });
  }
}

/** Just the settings, for a plate whose layers cannot be drawn. As in readLayers, the last one in the file counts. */
export function readSettings(gcode: Uint8Array): Record<string, string> {
  const text = Buffer.from(gcode.buffer, gcode.byteOffset, gcode.byteLength);
  const settings: Record<string, string> = {};
  for (const name of SETTINGS) {
    const label = `; ${name} = `;
    for (let at = text.indexOf(label); at >= 0; at = text.indexOf(label, at + label.length)) {
      if (at > 0 && text[at - 1] !== 10) continue;
      const end = text.indexOf(10, at);
      settings[name] = text.toString('latin1', at + label.length, Math.min(end < 0 ? text.length : end, at + label.length + 200)).trim();
    }
  }
  return settings;
}

export function readLayers(gcode: Uint8Array): LayerPreview {
  // Bigger files are drawn a little coarser, so the page still opens.
  const toleranceMm = gcode.length > 200e6 ? 0.6 : gcode.length > 60e6 ? 0.25 : 0.08;
  const step = toleranceMm * UNITS_PER_MM;
  const text = Buffer.from(gcode.buffer, gcode.byteOffset, gcode.byteLength);

  const points = new Growing(new Int16Array(1 << 16), (size) => new Int16Array(size));
  const runs = new Growing(new Uint32Array(1 << 12), (size) => new Uint32Array(size));
  const z: number[] = [];
  const runsInLayer: number[] = [];
  const features: string[] = [];
  const filaments = new Set<number>();
  const settings: Record<string, string> = {};
  const bounds = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };

  let [x, y, height, e] = [0, 0, 0, 0];
  let relative = false;
  let relativeE = false;
  let filament = 1;
  let feature = 0;
  let drawing = false;
  let flushing = false;
  /** Points in the run being drawn; 0 when none is. */
  let run = 0;
  let [keptX, keptY, lastX, lastY, writtenX, writtenY] = [0, 0, 0, 0, 0, 0];

  const write = (px: number, py: number) => {
    // Left out, the drawing would be missing part of the print without saying so.
    if (Math.abs(px) > 32767 || Math.abs(py) > 32767) throw new Error('a position is too far off the plate');
    // A step too long for 16 bits wraps round, and wraps back when the page adds the steps up.
    points.push(px - writtenX);
    points.push(py - writtenY);
    [writtenX, writtenY, keptX, keptY] = [px, py, px, py];
    run += 1;
    if (points.length > MAX_POINTS * 2) throw new Error('too detailed');
  };
  const endRun = () => {
    if (run === 0) return;
    if (lastX !== keptX || lastY !== keptY) write(lastX, lastY);
    runs.push(packRun(run, filament, feature));
    runsInLayer[runsInLayer.length - 1] += 1;
    run = 0;
  };
  const lineTo = (tx: number, ty: number) => {
    const px = Math.round(tx * UNITS_PER_MM);
    const py = Math.round(ty * UNITS_PER_MM);
    if (run === 0) write(Math.round(x * UNITS_PER_MM), Math.round(y * UNITS_PER_MM));
    [lastX, lastY] = [px, py];
    if (Math.abs(px - keptX) >= step || Math.abs(py - keptY) >= step) write(px, py);
    bounds.minX = Math.min(bounds.minX, tx);
    bounds.maxX = Math.max(bounds.maxX, tx);
    bounds.minY = Math.min(bounds.minY, ty);
    bounds.maxY = Math.max(bounds.maxY, ty);
    if (run >= MAX_RUN - 1) endRun();
  };

  const comment = (line: string) => {
    const body = line.slice(1).trim();
    if (body === 'CHANGE_LAYER' || body === 'LAYER_CHANGE') {
      endRun();
      if (z.length >= MAX_LAYERS) throw new Error('too many layers');
      z.push(height);
      runsInLayer.push(0);
      drawing = true;
    } else if (body.startsWith('Z_HEIGHT:') || body.startsWith('Z:')) {
      const value = Number.parseFloat(body.slice(body.indexOf(':') + 1));
      if (z.length && Number.isFinite(value)) z[z.length - 1] = value;
    } else if (body.startsWith('FEATURE:') || body.startsWith('TYPE:')) {
      endRun();
      const name = body.slice(body.indexOf(':') + 1).trim().slice(0, 40);
      let index = features.indexOf(name);
      if (index < 0) index = features.length < MAX_FEATURES - 1 ? features.push(name) - 1 : MAX_FEATURES - 1;
      if (index === MAX_FEATURES - 1) features[index] = 'Other';
      feature = index;
      // "Custom" is the printer's own start, change and end routines, not the print.
      drawing = z.length > 0 && name !== 'Custom';
    } else if (body === 'FLUSH_START') flushing = true;
    else if (body === 'FLUSH_END') flushing = false;
    else {
      const equals = body.indexOf(' = ');
      if (equals > 0 && SETTINGS.has(body.slice(0, equals))) settings[body.slice(0, equals)] = body.slice(equals + 3, equals + 203).trim();
    }
  };

  const command = (line: string) => {
    const semicolon = line.indexOf(';');
    const words = (semicolon < 0 ? line : line.slice(0, semicolon)).trim().split(/\s+/);
    const code = words[0];
    if (code === 'G0' || code === 'G1' || code === 'G2' || code === 'G3') {
      let [nx, ny, extruded, i, j] = [x, y, 0, 0, 0];
      let moves = false;
      for (let index = 1; index < words.length; index += 1) {
        const value = Number.parseFloat(words[index].slice(1));
        if (!Number.isFinite(value)) continue;
        switch (words[index][0]) {
          case 'X': nx = relative ? x + value : value; moves = true; break;
          case 'Y': ny = relative ? y + value : value; moves = true; break;
          case 'Z': height = relative ? height + value : value; break;
          case 'E': extruded = relativeE ? value : value - e; e = relativeE ? e : value; break;
          case 'I': i = value; break;
          case 'J': j = value; break;
        }
      }
      const arc = (code === 'G2' || code === 'G3') && (i !== 0 || j !== 0);
      if (extruded > 0 && (moves || arc) && drawing && !flushing) {
        filaments.add(filament);
        if (arc) {
          const [cx, cy, radius] = [x + i, y + j, Math.hypot(i, j)];
          const from = Math.atan2(y - cy, x - cx);
          let sweep = Math.atan2(ny - cy, nx - cx) - from;
          if (code === 'G2' && sweep >= -1e-9) sweep -= 2 * Math.PI;
          if (code === 'G3' && sweep <= 1e-9) sweep += 2 * Math.PI;
          const pieces = Math.min(180, Math.max(2, Math.ceil(Math.abs(sweep) / (2 * Math.acos(Math.max(0, 1 - toleranceMm / Math.max(radius, toleranceMm)))))));
          for (let piece = 1; piece < pieces; piece += 1) {
            const angle = from + (sweep * piece) / pieces;
            lineTo(cx + radius * Math.cos(angle), cy + radius * Math.sin(angle));
          }
        }
        lineTo(nx, ny);
      } else if (moves) endRun();
      [x, y] = [nx, ny];
    } else if (code === 'G90') relative = false;
    else if (code === 'G91') relative = true;
    else if (code === 'M82') relativeE = false;
    else if (code === 'M83') relativeE = true;
    else if (code === 'G92') {
      const value = words.find((word) => word[0] === 'E');
      if (value) e = Number.parseFloat(value.slice(1)) || 0;
    } else if (/^T\d+$/.test(code)) {
      // T255 and T1000 are the printer's own signals, not filaments.
      const number = Number(code.slice(1));
      if (number < 64 && number + 1 !== filament) {
        endRun();
        filament = number + 1;
      }
    }
  };

  let start = 0;
  while (start < text.length) {
    let end = text.indexOf(10, start);
    if (end < 0) end = text.length;
    // Long lines are only ever settings or thumbnails; the start is enough.
    const line = text.toString('latin1', start, Math.min(end, start + 2000)).trim();
    if (line[0] === ';') comment(line);
    else if (line) command(line);
    start = end + 1;
  }
  endRun();
  if (z.length === 0 || points.length === 0) throw new Error('no layers found');
  return { z, runsInLayer, features, filaments: [...filaments].sort((a, b) => a - b), settings, bounds, toleranceMm, runs: runs.packed(), points: points.packed() };
}
