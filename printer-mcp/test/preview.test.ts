import { inflateRawSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { UNITS_PER_MM, readLayers } from '../src/gcode';
import { previewPage, type PreviewData } from '../src/page';
import { madeUpGcode } from './helpers';

const read = (text: string) => {
  const layers = readLayers(Buffer.from(text));
  const bytes = (packed: Buffer) => Uint8Array.from(inflateRawSync(packed)).buffer;
  const steps = new Int16Array(bytes(layers.points));
  for (let i = 2; i < steps.length; i += 1) steps[i] += steps[i - 2];
  let at = 0;
  const runs = [...new Uint32Array(bytes(layers.runs))].map((packed) => {
    const count = packed >>> 10;
    const points = Array.from({ length: count }, (_, i) => [steps[(at + i) * 2] / UNITS_PER_MM, steps[(at + i) * 2 + 1] / UNITS_PER_MM]);
    at += count;
    return { points, filament: (packed >>> 4) & 63, feature: layers.features[packed & 15] };
  });
  return { layers, runs };
};

describe('reading layers', () => {
  it('keeps what is printed, and leaves out purging, wiping and the printer\'s own routines', () => {
    const { layers, runs } = read(madeUpGcode());
    expect(layers.z).toEqual([0.2, 0.4]);
    expect(layers.runsInLayer).toEqual([1, 1]);
    expect(runs[0]).toEqual({ points: [[10, 10], [30, 10], [30, 30]], filament: 1, feature: 'Outer wall' });
    expect(layers.filaments).toEqual([1]);
    expect(layers.settings).toMatchObject({ sparse_infill_pattern: 'gyroid', curr_bed_type: 'Textured PEI Plate' });
  });
  it('draws a full circle as one', () => {
    const { layers, runs } = read(madeUpGcode());
    expect(runs[1].points.length).toBeGreaterThan(20);
    for (const [x, y] of runs[1].points) expect(Math.abs(Math.hypot(x - 110, y - 100) - 10)).toBeLessThan(0.05);
    expect(Math.abs(layers.bounds.maxX - 120)).toBeLessThan(0.1);
  });
  it('turns arcs the right way', () => {
    const arc = (code: string) => read(`M83\n; CHANGE_LAYER\nG1 X10 Y0\n${code} X0 Y10 I-10 J0 E1\n`).runs[0].points;
    const middle = (points: number[][]) => points[Math.floor(points.length / 2)];
    expect(middle(arc('G3'))[0]).toBeGreaterThan(0);
    expect(middle(arc('G2'))[0]).toBeLessThan(0);
  });
  it('follows filament changes, absolute extrusion, relative moves and the other slicers\' comments', () => {
    const { layers, runs } = read(';LAYER_CHANGE\n;Z:0.3\n;TYPE:Perimeter\nM82\nG92 E0\nG1 X5 Y0 E1\nG1 X5 Y5 E1\nT2\nT1000\nG91\nG1 X5 E2\nG90\n; sparse_infill_pattern = cubic\n');
    expect(layers.z).toEqual([0.3]);
    expect(runs.map(({ points, filament }) => [filament, points])).toEqual([[1, [[0, 0], [5, 0]]], [3, [[5, 5], [10, 5]]]]);
    expect(layers.settings.sparse_infill_pattern).toBe('cubic');
  });
  it('does not draw a print with a part missing when a position is too far out to keep', () => {
    expect(() => read('M83\n; CHANGE_LAYER\nG1 X10 Y10\nG1 X20 E1\nG1 X700 E1\n')).toThrow(/too far/);
    expect(() => read('M83\n; CHANGE_LAYER\nG1 X700 Y10\nG1 X20 E1\n')).toThrow(/too far/);
  });
  it('keeps a long line that crosses the middle of the plate', () =>
    expect(read('M83\n; CHANGE_LAYER\nG1 X-600 Y-600\nG1 X600 Y600 E1\n').runs[0].points).toEqual([[-600, -600], [600, 600]]));
  it('never gives a line type another one\'s name, however many there are', () => {
    const names = Array.from({ length: 20 }, (_, i) => `Type ${i + 1}`);
    const { runs } = read(`M83\n; CHANGE_LAYER\n${names.map((name, i) => `; FEATURE: ${name}\nG1 X${i * 5 + 5} Y5 E1\n`).join('')}`);
    expect(runs.map((run) => run.feature)).toEqual(names.map((name, i) => (i < 15 ? name : 'Other')));
  });
  it('says when there is nothing to draw', () => expect(() => read('G28\nG1 X5 E1\n')).toThrow(/no layers/));
});

describe('the preview page', () => {
  it('keeps text from the file as text, and loads nothing from outside', () => {
    const page = previewPage({ title: '</script><script>alert(1)</script>', warnings: ['<img src=x>'], problems: [], filaments: [], settings: {}, partInfills: [], printer: 'P', plate: 1, time: null, grams: 1, picture: null, layersMissing: 'x', layers: null } satisfies PreviewData);
    expect(page).not.toContain('<script>alert');
    expect(page).not.toContain('<img src=x>');
    expect(page.match(/<\/script>/g)).toHaveLength(2);
    expect(page).toContain("default-src 'none'");
    expect(page).not.toMatch(/https?:/);
  });
});
