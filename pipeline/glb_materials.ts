import fs from 'node:fs';
import { InputError, MissingKeyError } from '../server/errors.ts';
import { readGlbChunks } from '../server/glb.ts';
import { isObject, numberFrom, numberValueOf, storedText } from '../server/json_value.ts';
import { rint } from '../server/numeric.ts';
import { JsonFloat, isNumber, numberValue, objectKeys, parseBytes } from '../server/storage_json.ts';

type Dict = Record<string, unknown>;
export interface GlbMaterial {
  name: unknown;
  baseColorFactor: number[] | null;
  metallicFactor: number | null;
  roughnessFactor: number | null
}

const SPECULAR_GLOSSINESS = 'KHR_materials_pbrSpecularGlossiness';
const DEFAULT_COLOR = [102, 102, 102, 255];

export function toRgbaBytes(
  value: unknown,
  options: { alwaysFloat?: boolean; onNonNumeric?: () => never } = {},
): Uint8Array {
  if (value === null) return Uint8Array.from(DEFAULT_COLOR);
  if (value instanceof Uint8Array) {
    if (value.length === 3) return Uint8Array.from([...value, 255]);
    if (value.length === 4) return Uint8Array.from(value);
    throw new InputError('Colors not of appropriate shape!');
  }
  if (isNumber(value) || typeof value === 'boolean') {
    if (numberValueOf(value) === 0) return Uint8Array.from(DEFAULT_COLOR);
    throw new InputError('Colors not of appropriate shape!');
  }
  if (!Array.isArray(value) || (value.length !== 3 && value.length !== 4)) throw new InputError('Colors not of appropriate shape!');
  const items = value.map(item => {
    if (typeof item === 'boolean') return { value: item ? 1 : 0, float: false };
    if (!isNumber(item)) {
      if (options.onNonNumeric) options.onNonNumeric();
      throw new InputError('baseColorFactor is not numeric');
    }
    const n = numberValue(item);
    return { value: n, float: item instanceof JsonFloat || !Number.isInteger(n) };
  });
  const floating = options.alwaysFloat || items.some(item => item.float);
  const out = items.map(({ value: n }) => floating ? rint(Math.min(Math.max((Number.isFinite(n) ? n : 0) * 255, 0), 255)) : n);
  if (out.length === 3) out.push(255);
  return Uint8Array.from(out, n => ((n % 256) + 256) % 256);
}

const optionalFloat = (value: unknown): number | null => (value === null || value === undefined ? null : numberFrom(value));

function pbrMaterial(material: unknown): GlbMaterial {
  if (!isObject(material)) throw new InputError('glTF material is not an object');
  const flat: Dict = {};
  for (const key of objectKeys(material)) if (key !== 'pbrMetallicRoughness') flat[key] = material[key];
  if (Object.hasOwn(material, 'pbrMetallicRoughness')) {
    if (!isObject(material.pbrMetallicRoughness)) throw new InputError('pbrMetallicRoughness is not an object');
    for (const key of objectKeys(material.pbrMetallicRoughness)) flat[key] = material.pbrMetallicRoughness[key];
  }
  if (isObject(material.extensions) && Object.hasOwn(material.extensions, SPECULAR_GLOSSINESS)) throw new InputError(`${SPECULAR_GLOSSINESS} materials are not supported`);
  const field = (key: string): unknown => (Object.hasOwn(flat, key) ? flat[key] : null);
  const emissive = field('emissiveFactor');
  if (emissive !== null) {
    if (!Array.isArray(emissive) || emissive.length !== 3 || !emissive.every(item => isNumber(item) || typeof item === 'boolean')) throw new InputError('emissiveFactor must be three numbers');
    if (Math.min(...emissive.map(numberValueOf)) < -1e-8) throw new InputError('all factors must be greater than 0.0');
  }
  const alphaMode = field('alphaMode');
  if (alphaMode !== null && !['OPAQUE', 'MASK', 'BLEND'].includes(storedText(alphaMode).toUpperCase().trim())) throw new InputError(`incorrect alphaMode: ${storedText(alphaMode)}`);
  optionalFloat(field('alphaCutoff'));
  const color = field('baseColorFactor');
  return {
    name: field('name'),
    baseColorFactor: color === null ? null : [...toRgbaBytes(color, { alwaysFloat: true })],
    metallicFactor: optionalFloat(field('metallicFactor')),
    roughnessFactor: optionalFloat(field('roughnessFactor')),
  };
}

export function glbMaterials(target: string): GlbMaterial[] {
  const header = parseBytes(readGlbChunks(fs.readFileSync(target), { errorType: InputError }).json);
  if (!isObject(header)) throw new InputError('binary glTF JSON chunk is not an object');
  const materials = Array.isArray(header.materials) ? (header.materials as unknown[]).map(pbrMaterial) : [];
  const out: GlbMaterial[] = [];
  for (const mesh of Array.isArray(header.meshes) ? header.meshes : []) {
    if (!isObject(mesh) || !Object.hasOwn(mesh, 'primitives')) throw new MissingKeyError('primitives');
    if (!Array.isArray(mesh.primitives)) throw new InputError('mesh primitives is not a list');
    for (const primitive of mesh.primitives) {
      if (!isObject(primitive) || !Object.hasOwn(primitive, 'attributes')) throw new MissingKeyError('attributes');
      if (!isObject(primitive.attributes) || !Object.hasOwn(primitive.attributes, 'POSITION')) throw new MissingKeyError('POSITION');
      const mode = Object.hasOwn(primitive, 'mode') ? numberValueOf(primitive.mode) : 4;
      if ((mode !== 4 && mode !== 5) || !Object.hasOwn(primitive, 'material')) continue;
      const index = primitive.material;
      if (!isNumber(index) || !Number.isInteger(numberValue(index))) throw new InputError('primitive material is not an index');
      const n = numberValue(index);
      const material = materials[n < 0 ? materials.length + n : n];
      if (material === undefined) throw new RangeError('list index out of range');
      out.push(material);
    }
  }
  return out;
}
