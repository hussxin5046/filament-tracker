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
  gcode?: boolean;
}

/** A made-up sliced file, with the few entries this program reads. */
export function writeSliced(folder: string, name: string, { printerCode = 'O1D', nozzles = '0.4,0.6', maps = '1 1', filaments = [{ id: 1, type: 'PLA', color: '#000000' }], gcode = true }: MadeUpFile = {}): string {
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<config><plate>
 <metadata key="index" value="1"/><metadata key="printer_model_id" value="${printerCode}"/><metadata key="nozzle_diameters" value="${nozzles}"/>
 <metadata key="prediction" value="6120"/><metadata key="filament_maps" value="${maps}"/>
 ${filaments.map((f) => `<filament id="${f.id}" type="${f.type}" color="${f.color}" used_m="3.1" used_g="9.2"/>`).join('\n ')}
</plate></config>`;
  const file = path.join(folder, name);
  writeFileSync(file, zipSync({ 'Metadata/slice_info.config': strToU8(xml), ...(gcode ? { 'Metadata/plate_1.gcode': strToU8('G28') } : {}) }));
  return file;
}
