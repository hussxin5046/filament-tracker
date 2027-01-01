import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { strToU8, zipSync } from 'fflate';

export const temporaryFolder = () => mkdtempSync(path.join(tmpdir(), 'wrkbench-mcp-'));

export interface MadeUpFile {
  printerCode?: string;
  nozzles?: string;
  maps?: string;
  filaments?: Array<{ id: number; type: string; color: string }>;
  gcode?: boolean | string;
  infill?: string;
  partInfill?: string;
}

/** Two layers in the way Bambu Studio writes them, with the parts that are not the print itself left in. */
export const madeUpGcode = (infill = 'gyroid') => `; HEADER_BLOCK_START
; total layer number: 2
; CONFIG_BLOCK_START
; curr_bed_type = Textured PEI Plate
; layer_height = 0.2
; printable_area = 0x0,350x0,350x320,0x320
; sparse_infill_density = 15%
; sparse_infill_pattern = ${infill}
; CONFIG_BLOCK_END
M83
G90
T0
; FEATURE: Custom
G1 X0 Y0 F3000
G1 X200 Y0 E20
; CHANGE_LAYER
; Z_HEIGHT: 0.2
; LAYER_HEIGHT: 0.2
G1 X10 Y10 Z0.2
; FEATURE: Outer wall
G1 X30 Y10 E1
G1 X30 Y30 E1
G1 X25 Y30 E-.8
; CHANGE_LAYER
; Z_HEIGHT: 0.4
T255
G1 X100 Y100
; FEATURE: Sparse infill
G3 X100 Y100 I10 J0 E3
; FLUSH_START
G1 X300 Y300 E50
; FLUSH_END
; FEATURE: Custom
G1 X340 Y0 E5
`;

/** The settings of single parts and which plate each is on, laid out as Bambu Studio's source writes them (bbs_3mf.cpp). */
export const partSettings = (objects: Array<{ id: number; plate: number; infill?: string }>) => `<?xml version="1.0" encoding="UTF-8"?>
<config>
${objects.map(({ id, infill }) => `  <object id="${id}">\n    <metadata key="name" value="part ${id}"/>\n    <part id="1" subtype="normal_part">\n${infill ? `      <metadata key="sparse_infill_pattern" value="${infill}"/>\n` : ''}    </part>\n  </object>`).join('\n')}
${[...new Set(objects.map(({ plate }) => plate))].map((plate) => `  <plate>\n    <metadata key="plater_id" value="${plate}"/>\n${objects.filter((object) => object.plate === plate).map(({ id }) => `    <model_instance>\n      <metadata key="object_id" value="${id}"/>\n      <metadata key="instance_id" value="0"/>\n    </model_instance>\n`).join('')}  </plate>`).join('\n')}
</config>`;

/** A made-up sliced file, with the few entries this program reads. */
export function writeSliced(folder: string, name: string, { printerCode = 'O1D', nozzles = '0.6,0.4', maps = '2 2', filaments = [{ id: 1, type: 'PLA', color: '#000000' }], gcode = true, infill, partInfill }: MadeUpFile = {}): string {
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<config><plate>
 <metadata key="index" value="1"/><metadata key="printer_model_id" value="${printerCode}"/><metadata key="nozzle_diameters" value="${nozzles}"/>
 <metadata key="prediction" value="6120"/><metadata key="filament_maps" value="${maps}"/>
 ${filaments.map((f) => `<filament id="${f.id}" type="${f.type}" color="${f.color}" used_m="3.1" used_g="9.2"/>`).join('\n ')}
</plate></config>`;
  const file = path.join(folder, name);
  writeFileSync(file, zipSync({ 'Metadata/slice_info.config': strToU8(xml), ...(gcode ? { 'Metadata/plate_1.gcode': strToU8(gcode === true ? madeUpGcode(infill) : gcode) } : {}), 'Metadata/model_settings.config': strToU8(partSettings([{ id: 1, plate: 1, infill: partInfill }])) }));
  return file;
}
