import fs from 'node:fs';
import { isObject } from './json_value.ts';
import { builderFile, materialListFile } from './project_files.ts';
import { JsonFloat, parseBytes } from './storage_json.ts';

type Dict = Record<string, unknown>;
const MATERIAL_ID = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const unit = (value: unknown): boolean => {
  const n = value instanceof JsonFloat ? value.value : value;
  return typeof n === 'number' && Number.isFinite(n) && n >= 0 && n <= 1;
};

export function withMaterialList(look: Dict, list: unknown, where: string): Dict {
  const materials = isObject(list) ? list['materials'] : null;
  if (!isObject(materials)) throw new Error(`${where}: materials must be an object of material id -> { name, finish }`);
  const mats: Dict = { ...(isObject(look['mats']) ? look['mats'] : {}) }, names: Dict = { ...(isObject(look['materialNames']) ? look['materialNames'] : {}) };
  for (const [id, entry] of Object.entries(materials)) {
    const at = `${where}: materials[${JSON.stringify(id)}]`;
    if (!MATERIAL_ID.test(id)) throw new Error(`${at}: the id must be lower-case words joined by hyphens`);
    const finish = isObject(entry) ? entry['finish'] : null, name = isObject(entry) ? entry['name'] : undefined;
    const color = isObject(finish) ? finish['color'] : null;
    if (!isObject(finish) || !Array.isArray(color) || color.length !== 3 || !color.every(unit) || !unit(finish['metal']) || !unit(finish['rough'])
      || (finish['opacity'] !== undefined && !unit(finish['opacity']))) throw new Error(`${at}.finish must hold color [r, g, b], metal, rough and an optional opacity, each 0 to 1`);
    if (name !== undefined && (typeof name !== 'string' || !name.trim())) throw new Error(`${at}.name must be text`);
    mats['n:' + id] = { color, metal: finish['metal'], rough: finish['rough'], ...(finish['opacity'] !== undefined ? { opacity: finish['opacity'] } : {}) };
    if (typeof name === 'string') names['n:' + id] = name;
  }
  return { ...look, mats, materialNames: names };
}

export function siteGlobalLook(root: string, fallback: () => Dict): Dict | null {
  const list = materialListFile();
  if (!list) return null;
  if (!fs.existsSync(list)) throw new Error(`the site material list ${list} does not exist`);
  const file = builderFile(root, 'globalLook');
  const look = fs.existsSync(file) ? parseBytes(fs.readFileSync(file)) : fallback();
  return withMaterialList(isObject(look) ? look : fallback(), parseBytes(fs.readFileSync(list)), list);
}
