/**
 * Every place a sliced project can set an infill pattern for less than a whole plate: on one object or part
 * (Metadata/model_settings.config), or between two heights of an object (Metadata/layer_config_ranges.xml).
 *
 * The layout is the one Bambu Studio's source writes (src/libslic3r/Format/bbs_3mf.cpp, January 2027).
 */

export interface PartInfills {
  /** Set on something on this plate. */
  here: string[];
  /** Set on something the file does not clearly place on this plate or another one. */
  unplaced: string[];
  /** Why some of it could not be looked at, in words for the person. */
  unchecked: string[];
}

/** The text between each `open` and the next `close`, moving forward only, so a crafted file cannot make it slow. */
function between(text: string, open: string, close: string): string[] {
  const found: string[] = [];
  for (let start = text.indexOf(open); start >= 0; ) {
    const end = text.indexOf(close, start + open.length);
    if (end < 0) break;
    found.push(text.slice(start + open.length, end));
    start = text.indexOf(open, end + close.length);
  }
  return found;
}

const values = (xml: string, key: string) => between(xml, `key="${key}" value="`, '"');
const PATTERN = 'sparse_infill_pattern';

/** `null` for an entry that is in the file but too big to read; `undefined` for one that is not there. */
export function findPartInfills(parts: string | null | undefined, ranges: string | null | undefined, plate: number): PartInfills {
  const [here, unplaced, unchecked] = [new Set<string>(), new Set<string>(), new Set<string>()];
  const objects = between(parts ?? '', '<object ', '</object>').map((body) => ({ id: /^[^>]*?\bid="(\d{1,9})"/.exec(body.slice(0, 200))?.[1] ?? '', patterns: values(body, PATTERN) }));
  const plates = between(parts ?? '', '<plate>', '</plate>').map((body) => ({ number: Number(values(body, 'plater_id')[0]), objects: new Set(values(body, 'object_id')) }));
  if (parts === null) unchecked.add('the settings of single parts are too big to read');
  else if (!objects.length) unchecked.add('the file does not list the settings of single parts');

  const place = (id: string | undefined): 'here' | 'elsewhere' | 'unknown' => {
    if (plates.length === 1 && plates[0].number === plate) return 'here';
    const on = plates.filter((candidate) => id !== undefined && candidate.objects.has(id));
    if (on.some((candidate) => candidate.number === plate)) return 'here';
    return on.length ? 'elsewhere' : 'unknown';
  };
  for (const { id, patterns } of objects) {
    const where = place(id);
    if (where !== 'elsewhere') for (const pattern of patterns) (where === 'here' ? here : unplaced).add(pattern);
  }

  if (ranges === null) unchecked.add('the settings of height ranges are too big to read');
  for (const body of between(ranges ?? '', '<object ', '</object>')) {
    // Height ranges count objects from 1 in the order of the project. That order is presumed, not known, to be the
    // one above, so a range that looks to be on another plate still gets a warning.
    const position = Number(/^[^>]*?\bid="(\d{1,9})"/.exec(body.slice(0, 200))?.[1]);
    const where = place(objects[position - 1]?.id);
    for (const pattern of between(body, `opt_key="${PATTERN}">`, '<')) (where === 'here' ? here : unplaced).add(pattern);
  }
  return { here: [...here], unplaced: [...unplaced], unchecked: [...unchecked] };
}
