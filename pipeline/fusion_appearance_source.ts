#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { canonicalMaterialKey, displayMaterialName } from './normalize_materials.ts';
import { InputError, NotAnObjectError } from '../server/errors.ts';
import { makeFolders, readText, replaceFile, writeBytes } from '../server/files.ts';
import { integerFrom, isFilled, isObject, jsonEquals, numberFrom, storedText } from '../server/json_value.ts';
import { roundHalfEven } from '../server/rounding.ts';
import { foldCase } from '../server/text.ts';
import { JsonFloat, copyObject, dumps, objectFrom, objectKeys, parse, toFloat } from '../server/storage_json.ts';

type Dict = Record<string, unknown>;

const SCHEMA_VERSION = 1;

class AppearanceSourceError extends InputError {}

function get(value: unknown, key: string): unknown {
  return isObject(value) && Object.hasOwn(value, key) ? value[key] : null;
}

function clamp01(value: number): number {
  const low = value < 1.0 ? value : 1.0;
  return low > 0.0 ? low : 0.0;
}

function isReal(value: unknown): value is number | boolean | JsonFloat {
  return typeof value === 'number' || typeof value === 'boolean' || value instanceof JsonFloat;
}

function propertyMap(properties: Iterable<unknown>): Map<string, unknown> {
  const out = new Map<string, unknown>();
  for (const row of properties) {
    if (isObject(row) && isFilled(get(row, 'id'))) out.set(storedText(get(row, 'id') ?? ''), get(row, 'value'));
  }
  return out;
}

function colorValue(properties: Map<string, unknown>, propertyId: string): [number[], string] | null {
  const raw = properties.has(propertyId) ? properties.get(propertyId) : null;
  let values: unknown[];
  if (isObject(raw)) values = [get(raw, 'red'), get(raw, 'green'), get(raw, 'blue')];
  else if (Array.isArray(raw)) values = raw.slice(0, 3);
  else return null;
  if (values.length !== 3 || values.some(value => !isReal(value))) return null;
  const spaceKey = propertyId + '_colorspace';
  const space = properties.has(spaceKey) ? properties.get(spaceKey) : null;
  const colorSpace = storedText(isFilled(space) ? space : 'colorspace_not_specified');
  return [values.map(value => clamp01(numberFrom(value) / 255.0)), colorSpace];
}

function srgbToLinear(value: number): number {
  return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
}

function linearColor(color: [number[], string] | null): number[] {
  if (color === null) return [0.5, 0.5, 0.5];
  const [values, colorSpace] = color;
  if (foldCase(colorSpace).includes('linear')) return values;
  return values.map(srgbToLinear);
}

function factor(properties: Map<string, unknown>, key: string, fallback: number): number {
  const raw = properties.has(key) ? properties.get(key) : null;
  if (!isReal(raw) || !Number.isFinite(numberFrom(raw))) return fallback;
  return clamp01(numberFrom(raw));
}

const GLASS_ALPHA = 0.25;

export function pbrFromProperties(properties: Iterable<unknown>): Dict {
  const values = propertyMap(properties);
  const interior = values.has('interior_model') ? values.get('interior_model') : null;
  const generic = !isFilled(interior) && values.has('generic_diffuse');
  const model = generic ? -1 : integerFrom(isFilled(interior) ? interior : 0);
  let colorFrom: string, metallic: number, roughness: number, alpha = 1.0;
  if (generic) {
    colorFrom = 'generic_diffuse';
    metallic = values.get('generic_is_metal') === true ? 1.0 : 0.0;
    roughness = 1.0 - factor(values, 'generic_glossiness', 0.5);
  } else if (model === 3) {
    colorFrom = 'transparent_color';
    metallic = 0.0;
    roughness = factor(values, 'surface_roughness', 0.0);
    alpha = GLASS_ALPHA;
  } else if (model === 1) {
    colorFrom = 'metal_f0';
    metallic = 1.0;
    roughness = factor(values, 'surface_roughness', 0.3);
  } else if (model === 2) {
    colorFrom = 'layered_diffuse';
    metallic = 0.0;
    roughness = factor(values, 'layered_roughness', factor(values, 'surface_roughness', 0.35));
  } else {
    colorFrom = colorValue(values, 'opaque_albedo') ? 'opaque_albedo' : 'surface_albedo';
    metallic = 0.0;
    roughness = factor(values, 'surface_roughness', 0.45);
  }
  const read = colorValue(values, colorFrom);
  const color = linearColor(read);
  return {
    baseColorFactor: [...color.map(value => toFloat(roundHalfEven(value, 8))), new JsonFloat(alpha)],
    metallicFactor: toFloat(roundHalfEven(metallic, 8)),
    roughnessFactor: toFloat(roundHalfEven(roughness, 8)),
    sourceModel: model,
    colorFrom: read ? colorFrom : null,
    ...(alpha < 1 ? { alphaMode: 'BLEND' } : {}),
  };
}

function itemsOrEmpty(value: unknown): [string, unknown][] {
  if (!isFilled(value)) return [];
  if (!isObject(value)) throw new NotAnObjectError(`expected an object, got ${Array.isArray(value) ? 'array' : value === null ? 'null' : typeof value}`);
  return objectKeys(value).map(key => [key, value[key]]);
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
  if (!isObject(payload)) throw new NotAnObjectError(`expected an object, got ${Array.isArray(payload) ? 'array' : payload === null ? 'null' : typeof payload}`);
  if (!jsonEquals(get(payload, 'schema'), SCHEMA_VERSION) || !isObject(get(payload, 'materials'))) {
    throw new AppearanceSourceError('invalid Fusion appearance sidecar');
  }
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
  const key = canonicalMaterialKey(display);
  const aliases = get(source, 'aliases');
  const target = isFilled(aliases) ? get(aliases, key) : null;
  return storedText(isFilled(target) ? target : display);
}

export function pbrForName(name: unknown, source: Dict | null | undefined): Dict | null {
  if (!isFilled(source)) return null;
  const resolved = resolveName(name, source);
  const materials = get(source, 'materials');
  const row = isFilled(materials) ? get(materials, resolved) : null;
  if (!isObject(row)) return null;
  const pbr = get(row, 'pbr');
  return isFilled(pbr) ? copyObject(pbr as Dict) : {};
}

export function materialColors(source: Dict | null | undefined): Record<string, [number, number, number]> {
  if (!isFilled(source)) return {};
  const out: [string, [number, number, number]][] = [];
  for (const [name, row] of itemsOrEmpty(get(source, 'materials'))) {
    const pbr = isObject(row) ? get(row, 'pbr') : null;
    const colorFactor = isObject(row) && isFilled(pbr) ? get(pbr, 'baseColorFactor') : null;
    if (Array.isArray(colorFactor) && colorFactor.length >= 3) {
      out.push([name, colorFactor.slice(0, 3).map(value => numberFrom(value)) as [number, number, number]]);
    }
  }
  return objectFrom(out);
}
