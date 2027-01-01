/** The preview page itself. Everything from the file is put on it as text, never as HTML. */

export interface PreviewData {
  title: string;
  printer: string;
  plate: number;
  time: string | null;
  grams: number;
  problems: string[];
  warnings: string[];
  filaments: Array<{
    id: number; material: string | null; colour: string | null; grams: number; nozzle: string | null; slot: string | null; problem: string | null; warnings: string[];
    loaded: { material: string | null; colour: string | null; grams: number | null; percent: number | null; nozzle: string | null } | null;
  }>;
  settings: Record<string, string>;
  partInfills: string[];
  /** PNG, base64. */
  picture: string | null;
  layersMissing: string | null;
  layers: {
    z: number[]; runsInLayer: number[]; features: string[]; bounds: { minX: number; minY: number; maxX: number; maxY: number };
    toleranceMm: number; unitsPerMm: number; runs: string; points: string;
  } | null;
}

const STYLE = String.raw`
:root { --bg:#f4f5f3; --card:#fff; --ink:#1b1f1d; --soft:#5c655f; --line:#d9ddd8; --ok:#1d7a4c; --warn:#8a5a00; --warn-bg:#fff4dc; --bad:#b3261e; --bad-bg:#fdeceA; --focus:#1f6feb; }
@media (prefers-color-scheme: dark) { :root { --bg:#141715; --card:#1d211f; --ink:#eef1ee; --soft:#a4ada7; --line:#343a36; --ok:#63c793; --warn:#f0c264; --warn-bg:#33290f; --bad:#ff9d94; --bad-bg:#3a1a17; --focus:#79b0ff; } }
* { box-sizing:border-box; }
body { margin:0; background:var(--bg); color:var(--ink); font:16px/1.45 system-ui,sans-serif; }
main { max-width:1120px; margin:0 auto; padding:20px 16px 48px; }
h1 { font-size:1.5rem; margin:0; overflow-wrap:anywhere; } h2 { font-size:1.05rem; margin:0 0 10px; }
.sub { color:var(--soft); margin:2px 0 16px; }
.verdict { border:1px solid var(--line); border-radius:10px; padding:12px 14px; margin-bottom:16px; background:var(--card); }
.verdict strong { display:block; } .verdict ul { margin:6px 0 0; padding-left:20px; }
.verdict.good strong { color:var(--ok); } .verdict.warn { background:var(--warn-bg); } .verdict.warn strong { color:var(--warn); }
.verdict.bad { background:var(--bad-bg); } .verdict.bad strong { color:var(--bad); }
.grid { display:grid; gap:16px; grid-template-columns:minmax(0,1.7fr) minmax(0,1fr); align-items:start; }
@media (max-width:800px) { .grid { grid-template-columns:minmax(0,1fr); } }
.card { background:var(--card); border:1px solid var(--line); border-radius:10px; padding:14px; margin-bottom:16px; }
canvas { width:100%; aspect-ratio:1; display:block; border-radius:8px; background:#8b9290; touch-action:none; cursor:grab; }
.row { display:flex; gap:8px; align-items:center; flex-wrap:wrap; margin-top:10px; }
.row input[type=range] { flex:1; min-width:140px; height:32px; accent-color:var(--focus); }
button, select { font:inherit; min-height:40px; min-width:40px; padding:4px 12px; border:1px solid var(--line); border-radius:8px; background:var(--card); color:var(--ink); cursor:pointer; }
:focus-visible { outline:3px solid var(--focus); outline-offset:2px; }
.readout { font-variant-numeric:tabular-nums; font-weight:600; }
.legend { display:flex; flex-wrap:wrap; gap:4px 14px; margin-top:10px; font-size:.9rem; color:var(--soft); }
.swatch { display:inline-block; width:18px; height:18px; border-radius:5px; border:1px solid #0006; box-shadow:0 0 0 1px #fff6; vertical-align:-4px; margin-right:6px; }
.fil { border-top:1px solid var(--line); padding:10px 0; } .fil:first-of-type { border-top:0; padding-top:0; } .fil:last-child { padding-bottom:0; }
.fil .pair { display:grid; grid-template-columns:4.5rem 1fr; gap:4px 8px; margin-top:4px; } .fil .pair span:nth-child(odd) { color:var(--soft); }
.note { font-size:.9rem; margin:6px 0 0; } .note.bad { color:var(--bad); } .note.warn { color:var(--warn); } .note.good { color:var(--ok); }
dl { display:grid; grid-template-columns:auto 1fr; gap:4px 14px; margin:0; } dt { color:var(--soft); } dd { margin:0; text-align:right; overflow-wrap:anywhere; }
img { width:100%; border-radius:8px; background:#8b9290; } .hint { color:var(--soft); font-size:.9rem; margin:8px 0 0; }
`;

const SCRIPT = String.raw`
const data = JSON.parse(document.getElementById('data').textContent);
const $ = (id) => document.getElementById(id);
const make = (tag, text, className) => { const node = document.createElement(tag); if (text != null) node.textContent = text; if (className) node.className = className; return node; };
const swatch = (colour) => { const node = make('span', '', 'swatch'); node.style.background = colour || 'transparent'; return node; };

document.title = 'Check: ' + data.title;
$('title').textContent = data.title;
$('sub').textContent = [data.printer, 'plate ' + data.plate, data.time, data.grams + ' g', data.layers && data.layers.z.length + ' layers'].filter(Boolean).join(' · ');

const verdict = $('verdict');
const box = (kind, heading, lines) => { const node = make('div', null, 'verdict ' + kind); node.append(make('strong', heading)); if (lines.length) { const list = make('ul'); lines.forEach((line) => list.append(make('li', line))); node.append(list); } verdict.append(node); };
if (data.problems.length) box('bad', 'This print will not be started', data.problems);
if (data.warnings.length) box('warn', 'Check these first', data.warnings);
if (!data.problems.length && !data.warnings.length) box('good', 'The automatic checks found nothing wrong', ['Printer model, nozzle size, material, colour and filament left, as far as the printer reports them. Look at the layers yourself.']);

for (const filament of data.filaments) {
  const node = make('div', null, 'fil');
  node.append(make('strong', 'Filament ' + filament.id + ' → ' + (filament.slot || 'no slot chosen')));
  const pair = make('div', null, 'pair');
  const line = (label, colour, words) => { const value = make('span'); value.append(swatch(colour), words.filter(Boolean).join(', ')); pair.append(make('span', label), value); };
  line('File', filament.colour, [filament.material || 'unknown', filament.colour, filament.grams + ' g needed', filament.nozzle && filament.nozzle + ' nozzle']);
  if (filament.loaded) line('Loaded', filament.loaded.colour, [filament.loaded.material || 'empty', filament.loaded.colour, filament.loaded.grams != null ? 'about ' + filament.loaded.grams + ' g left' : filament.loaded.material && 'amount left not known', filament.loaded.nozzle && filament.loaded.nozzle + ' nozzle']);
  node.append(pair);
  if (filament.problem) node.append(make('p', '✕ ' + filament.problem, 'note bad'));
  filament.warnings.forEach((warning) => node.append(make('p', '! ' + warning, 'note warn')));
  if (!filament.problem && !filament.warnings.length) node.append(make('p', '✓ Matches', 'note good'));
  $('filaments').append(node);
}

const s = data.settings;
const first = (value) => value && value.split(',')[0];
const facts = [
  ['Build plate', s.curr_bed_type], ['Layer height', s.layer_height && s.layer_height + ' mm'], ['First layer', s.initial_layer_print_height && s.initial_layer_print_height + ' mm'],
  ['Infill', s.sparse_infill_pattern && [s.sparse_infill_pattern, s.sparse_infill_density].filter(Boolean).join(' ')], ['Infill on single parts', data.partInfills.join(', ')],
  ['Walls', s.wall_loops], ['Supports', s.enable_support && (s.enable_support === '1' ? 'On' + (s.support_type ? ' (' + s.support_type + ')' : '') : 'Off')], ['Brim', s.brim_type],
  ['Print order', s.print_sequence], ['Nozzle temperature', s.nozzle_temperature && [...new Set(s.nozzle_temperature.split(','))].join(', ') + ' °C'], ['Profile', first(s.print_settings_id)],
].filter(([, value]) => value);
facts.forEach(([name, value]) => $('settings').append(make('dt', name), make('dd', value)));
if (!facts.length) $('settings').replaceWith(make('p', 'The file does not list its settings.', 'hint'));

if (data.picture) $('picture').src = 'data:image/png;base64,' + data.picture; else $('pictureCard').hidden = true;

const unpack = async (text) => {
  const bytes = Uint8Array.from(atob(text), (letter) => letter.charCodeAt(0));
  return new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate-raw'))).arrayBuffer();
};
const TYPE_COLOURS = [[/bridge|overhang/i, '#1557ff'], [/outer|external/i, '#ff7a1a'], [/inner wall|perimeter/i, '#ffd23f'], [/support/i, '#17c964'], [/top/i, '#e5194b'], [/bottom/i, '#8f2bd6'], [/internal solid|solid infill/i, '#d64bd6'], [/infill/i, '#b3122a'], [/skirt|brim/i, '#0b5d66'], [/tower|purge|prime/i, '#5fe3d6']];
const typeColour = (name) => (TYPE_COLOURS.find(([pattern]) => pattern.test(name)) || [0, '#ffffff'])[1];

async function viewer() {
  const layers = data.layers;
  if (!layers) { $('viewer').replaceWith(make('p', 'The layers could not be drawn (' + data.layersMissing + '). Check them in Bambu Studio.', 'note warn')); return; }
  const [runs, steps] = [new Uint32Array(await unpack(layers.runs)), new Int16Array(await unpack(layers.points))];
  // Turn the steps back into positions, and find where each layer starts.
  for (let i = 2; i < steps.length; i += 1) steps[i] += steps[i - 2];
  const runStart = [0], pointStart = [0];
  let run = 0, point = 0;
  for (const count of layers.runsInLayer) { for (const end = run + count; run < end; run += 1) point += runs[run] >>> 10; runStart.push(run); pointStart.push(point); }

  const canvas = $('canvas'), context = canvas.getContext('2d'), slider = $('slider');
  const unit = layers.unitsPerMm, area = (s.printable_area || '').split(',').map((corner) => corner.split('x').map(Number)).filter((corner) => corner.length === 2 && corner.every(Number.isFinite));
  const { minX, minY, maxX, maxY } = layers.bounds;
  let view, mode = data.filaments.some((filament) => filament.loaded) ? 'loaded' : 'sliced';
  $('mode').value = mode;
  const fit = () => { const size = Math.max(maxX - minX, maxY - minY, 5) * 1.12; view = { x: (minX + maxX) / 2, y: (minY + maxY) / 2, size }; };
  fit();
  slider.max = layers.z.length; slider.value = layers.z.length;
  const loaded = new Map(data.filaments.map((filament) => [filament.id, (filament.loaded && filament.loaded.colour) || '#ffffff']));
  const sliced = new Map(data.filaments.map((filament) => [filament.id, filament.colour || '#ffffff']));
  const typeColours = layers.features.map(typeColour);
  const colourOf = (packed) => mode === 'type' ? typeColours[packed & 15] || '#ffffff' : (mode === 'loaded' ? loaded : sliced).get((packed >>> 4) & 63) || '#ffffff';

  const strokeLayer = (index, scale, colour) => {
    let at = pointStart[index], current = null;
    for (let i = runStart[index]; i < runStart[index + 1]; i += 1) {
      const count = runs[i] >>> 10, wanted = colour || colourOf(runs[i]);
      if (wanted !== current) { if (current) context.stroke(); context.beginPath(); context.strokeStyle = wanted; current = wanted; }
      context.moveTo(steps[at * 2] / unit, steps[at * 2 + 1] / unit);
      for (let p = at + 1; p < at + count; p += 1) context.lineTo(steps[p * 2] / unit, steps[p * 2 + 1] / unit);
      at += count;
    }
    if (current) context.stroke();
  };
  let queued = false;
  const draw = () => {
    queued = false;
    const pixels = Math.round(canvas.clientWidth * (window.devicePixelRatio || 1));
    if (canvas.width !== pixels) canvas.width = canvas.height = pixels;
    const scale = pixels / view.size, layer = Number(slider.value) - 1;
    context.setTransform(1, 0, 0, 1, 0, 0); context.clearRect(0, 0, pixels, pixels);
    context.setTransform(scale, 0, 0, -scale, pixels / 2 - view.x * scale, pixels / 2 + view.y * scale);
    context.lineWidth = 1 / scale; context.strokeStyle = '#ffffff30'; context.beginPath();
    const [left, bottom] = [view.x - view.size / 2, view.y - view.size / 2];
    for (let g = Math.ceil(left / 10) * 10; g < left + view.size; g += 10) { context.moveTo(g, bottom); context.lineTo(g, bottom + view.size); }
    for (let g = Math.ceil(bottom / 10) * 10; g < bottom + view.size; g += 10) { context.moveTo(left, g); context.lineTo(left + view.size, g); }
    context.stroke();
    if (area.length > 2) { context.strokeStyle = '#ffffffb0'; context.lineWidth = 2 / scale; context.beginPath(); area.forEach(([ax, ay], i) => (i ? context.lineTo(ax, ay) : context.moveTo(ax, ay))); context.closePath(); context.stroke(); }
    context.lineCap = context.lineJoin = 'round';
    if (layer > 0) { context.lineWidth = Math.max(0.42, 1 / scale); strokeLayer(layer - 1, scale, '#00000026'); }
    context.lineWidth = Math.max(0.38, 1 / scale); strokeLayer(layer, scale, null);
    $('readout').textContent = 'Layer ' + (layer + 1) + ' of ' + layers.z.length + ', ' + Math.round(layers.z[layer] * 1000) / 1000 + ' mm';
    slider.setAttribute('aria-valuetext', $('readout').textContent);
  };
  const redraw = () => { if (!queued) { queued = true; requestAnimationFrame(draw); } };
  const legend = () => {
    const entries = mode === 'type' ? layers.features.map((name, i) => [typeColours[i], name]).filter(([, name]) => name !== 'Custom') : data.filaments.map((filament) => [(mode === 'loaded' ? loaded : sliced).get(filament.id), 'Filament ' + filament.id + (mode === 'loaded' && filament.slot ? ', ' + filament.slot : '')]);
    $('legend').replaceChildren(...entries.map(([colour, name]) => { const node = make('span'); node.append(swatch(colour), name); return node; }));
  };
  const go = (by) => { slider.value = Number(slider.value) + by; redraw(); };
  let playing = null;
  const stop = () => { clearInterval(playing); playing = null; $('play').textContent = 'Play'; };
  slider.addEventListener('input', () => { stop(); redraw(); });
  $('down').addEventListener('click', () => { stop(); go(-1); });
  $('up').addEventListener('click', () => { stop(); go(1); });
  $('play').addEventListener('click', () => {
    if (playing) return stop();
    if (Number(slider.value) === layers.z.length) slider.value = 1;
    $('play').textContent = 'Stop';
    const jump = Math.max(1, Math.round(layers.z.length / 200));
    playing = setInterval(() => { go(jump); if (Number(slider.value) >= layers.z.length) stop(); }, 60);
  });
  $('mode').addEventListener('change', (event) => { mode = event.target.value; legend(); redraw(); });
  $('fit').addEventListener('click', () => { fit(); redraw(); });

  const fingers = new Map();
  const zoom = (factor, clientX, clientY) => {
    const rect = canvas.getBoundingClientRect(), fx = (clientX - rect.left) / rect.width - 0.5, fy = 0.5 - (clientY - rect.top) / rect.height;
    const size = Math.min(2000, Math.max(3, view.size * factor));
    view.x += fx * (view.size - size); view.y += fy * (view.size - size); view.size = size; redraw();
  };
  canvas.addEventListener('wheel', (event) => { event.preventDefault(); zoom(Math.exp(event.deltaY * 0.0015), event.clientX, event.clientY); }, { passive: false });
  canvas.addEventListener('pointerdown', (event) => { canvas.setPointerCapture(event.pointerId); fingers.set(event.pointerId, [event.clientX, event.clientY]); });
  canvas.addEventListener('pointermove', (event) => {
    const before = fingers.get(event.pointerId); if (!before) return;
    const others = [...fingers].filter(([id]) => id !== event.pointerId).map(([, at]) => at), rect = canvas.getBoundingClientRect(), share = view.size / rect.width / fingers.size;
    view.x -= (event.clientX - before[0]) * share; view.y += (event.clientY - before[1]) * share;
    if (others.length === 1) { const [ox, oy] = others[0], was = Math.hypot(before[0] - ox, before[1] - oy), now = Math.hypot(event.clientX - ox, event.clientY - oy); if (now > 0) zoom(was / now, (event.clientX + ox) / 2, (event.clientY + oy) / 2); }
    fingers.set(event.pointerId, [event.clientX, event.clientY]); redraw();
  });
  for (const name of ['pointerup', 'pointercancel']) canvas.addEventListener(name, (event) => fingers.delete(event.pointerId));
  new ResizeObserver(redraw).observe(canvas);
  if (layers.toleranceMm > 0.1) $('detail').textContent = 'This is a big plate, so lines are drawn to within ' + layers.toleranceMm + ' mm. ' + $('detail').textContent;
  legend(); draw();
}
viewer().catch(() => $('viewer').replaceWith(make('p', 'This browser could not draw the layers. Try an up-to-date Chrome, Edge, Firefox or Safari.', 'note warn')));
`;

export function previewPage(data: PreviewData): string {
  // The data sits in a script tag that is not run; escaping "<" means nothing in it can close that tag.
  const json = JSON.stringify(data).replace(/</g, '\\u003c');
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; script-src 'unsafe-inline'">
<title>Check before printing</title>
<style>${STYLE}</style>
</head>
<body>
<main>
<h1 id="title"></h1>
<p class="sub" id="sub"></p>
<div id="verdict"></div>
<div class="grid">
<section class="card" aria-labelledby="layers-heading">
<h2 id="layers-heading">Layers</h2>
<div id="viewer">
<canvas id="canvas" role="img" aria-label="The chosen layer, seen from above"></canvas>
<div class="row"><button id="down" aria-label="One layer down">−</button><input id="slider" type="range" min="1" value="1" aria-label="Layer"><button id="up" aria-label="One layer up">+</button><button id="play">Play</button></div>
<div class="row"><span class="readout" id="readout"></span><label>Colours <select id="mode"><option value="loaded">What is loaded</option><option value="sliced">What the file asks for</option><option value="type">Line type</option></select></label><button id="fit">Fit</button></div>
<div class="legend" id="legend"></div>
<p class="hint" id="detail">Read from the G-code the printer will run. Scroll or pinch to zoom, drag to move. The faint shape is the layer below; the grid is 10 mm.</p>
</div>
</section>
<div>
<section class="card"><h2>Filament and AMS</h2><div id="filaments"></div></section>
<section class="card"><h2>Settings in the file</h2><dl id="settings"></dl></section>
<section class="card" id="pictureCard"><h2>Slicer's picture</h2><img id="picture" alt="The slicer's picture of the plate"></section>
</div>
</div>
<p class="hint">Nothing starts from this page. Go back to Claude to answer the question there.</p>
</main>
<script type="application/json" id="data">${json}</script>
<script>${SCRIPT}</script>
</body>
</html>
`;
}
