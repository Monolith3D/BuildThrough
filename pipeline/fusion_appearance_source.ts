import fs from 'node:fs';
import path from 'node:path';
import { canonicalMaterialKey, displayMaterialName } from '../core/material-identity.ts';
import { InputError, NotAnObjectError } from '../server/errors.ts';
import { makeFolders, readText, replaceFile, writeBytes } from '../server/files.ts';
import { integerFrom, isFilled, isObject, jsonEquals, numberFrom, storedText } from '../server/json_value.ts';
import { roundHalfEven } from '../server/rounding.ts';
import { foldCase } from '../server/text.ts';
import { JsonFloat, copyObject, dumps, objectFrom, objectKeys, parse, toFloat } from '../server/storage_json.ts';

type Dict = Record<string, unknown>;
const SCHEMA_VERSION = 1, GLASS_ALPHA = 0.25;
class AppearanceSourceError extends InputError {}

const get = (value: unknown, key: string): unknown => isObject(value) && Object.hasOwn(value, key) ? value[key] : null;
const clamp01 = (v: number): number => v < 1 ? (v > 0 ? v : 0) : 1;
const isReal = (v: unknown): v is number | boolean | JsonFloat => typeof v === 'number' || typeof v === 'boolean' || v instanceof JsonFloat;
const srgbToLinear = (v: number): number => v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
const notObj = (v: unknown): NotAnObjectError => new NotAnObjectError(`expected an object, got ${Array.isArray(v) ? 'array' : v === null ? 'null' : typeof v}`);

function colorValue(properties: Map<string, unknown>, id: string): [number[], string] | null {
  const raw = properties.get(id) ?? null;
  const values = isObject(raw) ? [get(raw, 'red'), get(raw, 'green'), get(raw, 'blue')] : Array.isArray(raw) ? raw.slice(0, 3) : null;
  if (!values || values.length !== 3 || values.some(v => !isReal(v))) return null;
  const space = properties.get(id + '_colorspace') ?? null;
  return [values.map(v => clamp01(numberFrom(v) / 255)), storedText(isFilled(space) ? space : 'colorspace_not_specified')];
}

const factor = (props: Map<string, unknown>, key: string, fallback: number): number => {
  const raw = props.get(key) ?? null;
  return isReal(raw) && Number.isFinite(numberFrom(raw)) ? clamp01(numberFrom(raw)) : fallback;
};

export function pbrFromProperties(properties: Iterable<unknown>): Dict {
  const values = new Map<string, unknown>();
  for (const row of properties) if (isObject(row) && isFilled(get(row, 'id'))) values.set(storedText(get(row, 'id') ?? ''), get(row, 'value'));
  const interior = values.get('interior_model') ?? null;
  const generic = !isFilled(interior) && values.has('generic_diffuse');
  const model = generic ? -1 : integerFrom(isFilled(interior) ? interior : 0);
  const [colorFrom, metallic, roughness, alpha]: [string, number, number, number] = generic
    ? ['generic_diffuse', values.get('generic_is_metal') === true ? 1 : 0, 1 - factor(values, 'generic_glossiness', 0.5), 1]
    : model === 3 ? ['transparent_color', 0, factor(values, 'surface_roughness', 0), GLASS_ALPHA]
      : model === 1 ? ['metal_f0', 1, factor(values, 'surface_roughness', 0.3), 1]
        : model === 2 ? ['layered_diffuse', 0, factor(values, 'layered_roughness', factor(values, 'surface_roughness', 0.35)), 1]
          : [colorValue(values, 'opaque_albedo') ? 'opaque_albedo' : 'surface_albedo', 0, factor(values, 'surface_roughness', 0.45), 1];
  const read = colorValue(values, colorFrom);
  const color = read === null ? [0.5, 0.5, 0.5] : foldCase(read[1]).includes('linear') ? read[0] : read[0].map(srgbToLinear);
  return {
    baseColorFactor: [...color.map(v => toFloat(roundHalfEven(v, 8))), new JsonFloat(alpha)],
    metallicFactor: toFloat(roundHalfEven(metallic, 8)),
    roughnessFactor: toFloat(roundHalfEven(roughness, 8)),
    sourceModel: model,
    colorFrom: read ? colorFrom : null,
    ...(alpha < 1 ? { alphaMode: 'BLEND' } : {}),
  };
}

export function loadSource(value: string | Dict | null | undefined): Dict | null {
  if (value === null || value === undefined) return null;
  let payload: unknown;
  if (typeof value === 'object') payload = copyObject(value);
  else {
    if (!fs.existsSync(value)) return null;
    payload = parse(readText(value));
  }
  if (!isFilled(payload)) return null;
  if (!isObject(payload)) throw notObj(payload);
  if (!jsonEquals(get(payload, 'schema'), SCHEMA_VERSION) || !isObject(get(payload, 'materials'))) throw new AppearanceSourceError('invalid Fusion appearance sidecar');
  return payload;
}

export function writeSource(target: string, source: Dict): void {
  makeFolders(path.dirname(target));
  const temp = path.join(path.dirname(target), path.basename(target) + '.tmp');
  writeBytes(temp, Buffer.from(dumps(source, { indent: 2, ensureAscii: false }) + '\n', 'utf-8'));
  replaceFile(temp, target);
}

export function resolveName(name: unknown, source: Dict | null | undefined): string {
  const display = displayMaterialName(name);
  if (!isFilled(source)) return display;
  const aliases = get(source, 'aliases');
  const target = isFilled(aliases) ? get(aliases, canonicalMaterialKey(display)) : null;
  return storedText(isFilled(target) ? target : display);
}

export function pbrForName(name: unknown, source: Dict | null | undefined): Dict | null {
  if (!isFilled(source)) return null;
  const materials = get(source, 'materials');
  const row = isFilled(materials) ? get(materials, resolveName(name, source)) : null;
  if (!isObject(row)) return null;
  const pbr = get(row, 'pbr');
  return isFilled(pbr) ? copyObject(pbr as Dict) : {};
}

export function materialColors(source: Dict | null | undefined): Record<string, [number, number, number]> {
  if (!isFilled(source)) return {};
  const materials = get(source, 'materials');
  if (!isFilled(materials)) return {};
  if (!isObject(materials)) throw notObj(materials);
  const out: [string, [number, number, number]][] = [];
  for (const name of objectKeys(materials)) {
    const row = materials[name];
    const pbr = isObject(row) ? get(row, 'pbr') : null;
    const cf = isFilled(pbr) ? get(pbr, 'baseColorFactor') : null;
    if (Array.isArray(cf) && cf.length >= 3) out.push([name, cf.slice(0, 3).map(numberFrom) as [number, number, number]]);
  }
  return objectFrom(out);
}
