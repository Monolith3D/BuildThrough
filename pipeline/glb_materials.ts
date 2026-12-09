import fs from 'node:fs';
import { InputError, MissingKeyError } from '../server/errors.ts';
import { isObject, numberFrom, numberValueOf, storedText } from '../server/json_value.ts';
import { isNumber, numberValue, objectKeys, parseBytes } from '../server/storage_json.ts';

type Dict = Record<string, unknown>;

export interface GlbMaterial {
  name: unknown;
  baseColorFactor: number[] | null;
  metallicFactor: number | null;
  roughnessFactor: number | null;
}

const GLB_MAGIC = 0x46546c67;
const JSON_CHUNK = 0x4e4f534a;
const GL_POINTS = 0;
const GL_LINES = 1;
const GL_TRIANGLES = 4;
const GL_STRIP = 5;
const SPECULAR_GLOSSINESS = 'KHR_materials_pbrSpecularGlossiness';
const DEFAULT_COLOR = [102, 102, 102, 255];

function roundHalfEven(value: number): number {
  const floor = Math.floor(value);
  const fraction = value - floor;
  if (fraction > 0.5) return floor + 1;
  if (fraction < 0.5) return floor;
  return floor % 2 === 0 ? floor : floor + 1;
}

function toRgba(value: unknown): number[] {
  if ((isNumber(value) || typeof value === 'boolean') && numberValueOf(value) === 0) return [...DEFAULT_COLOR];
  if (!Array.isArray(value) || (value.length !== 3 && value.length !== 4)) throw new InputError('Colors not of appropriate shape!');
  const scaled = value.map(item => {
    if (!isNumber(item) && typeof item !== 'boolean') throw new InputError('baseColorFactor is not numeric');
    const number = numberValueOf(item);
    const finite = Number.isFinite(number) ? number : 0.0;
    return roundHalfEven(Math.min(Math.max(finite * 255, 0.0), 255));
  });
  if (scaled.length === 3) scaled.push(255);
  return scaled;
}

function optionalFloat(value: unknown): number | null {
  return value === null || value === undefined ? null : numberFrom(value);
}

function glbHeader(data: Buffer): Dict {
  if (data.byteLength < 20 || data.readUInt32LE(0) !== GLB_MAGIC) throw new InputError('not a binary glTF file');
  let offset = 12;
  while (offset + 8 <= data.byteLength) {
    const length = data.readUInt32LE(offset);
    const kind = data.readUInt32LE(offset + 4);
    if (kind === JSON_CHUNK) {
      const header = parseBytes(data.subarray(offset + 8, offset + 8 + length));
      if (!isObject(header)) throw new InputError('binary glTF JSON chunk is not an object');
      return header;
    }
    offset += 8 + length;
  }
  throw new InputError('binary glTF has no JSON chunk');
}

function pbrMaterial(material: unknown): GlbMaterial {
  if (!isObject(material)) throw new InputError('glTF material is not an object');
  const flat: Dict = {};
  for (const key of objectKeys(material)) if (key !== 'pbrMetallicRoughness') flat[key] = material[key];
  const pbr = material.pbrMetallicRoughness;
  if (Object.hasOwn(material, 'pbrMetallicRoughness')) {
    if (!isObject(pbr)) throw new InputError('pbrMetallicRoughness is not an object');
    for (const key of objectKeys(pbr)) flat[key] = pbr[key];
  }
  const extensions = material.extensions;
  if (isObject(extensions) && Object.hasOwn(extensions, SPECULAR_GLOSSINESS)) throw new InputError(`${SPECULAR_GLOSSINESS} materials are not supported`);
  const field = (key: string): unknown => (Object.hasOwn(flat, key) ? flat[key] : null);
  const emissive = field('emissiveFactor');
  if (emissive !== null) {
    if (!Array.isArray(emissive) || emissive.length !== 3 || !emissive.every(item => isNumber(item) || typeof item === 'boolean')) throw new InputError('emissiveFactor must be three numbers');
    if (Math.min(...emissive.map(item => numberValueOf(item))) < -1e-8) throw new InputError('all factors must be greater than 0.0');
  }
  const alphaMode = field('alphaMode');
  if (alphaMode !== null && !['OPAQUE', 'MASK', 'BLEND'].includes(storedText(alphaMode).toUpperCase().trim())) throw new InputError(`incorrect alphaMode: ${storedText(alphaMode)}`);
  optionalFloat(field('alphaCutoff'));
  const color = field('baseColorFactor');
  return {
    name: field('name'),
    baseColorFactor: color === null ? null : toRgba(color),
    metallicFactor: optionalFloat(field('metallicFactor')),
    roughnessFactor: optionalFloat(field('roughnessFactor')),
  };
}

export function glbMaterials(target: string): GlbMaterial[] {
  const header = glbHeader(fs.readFileSync(target));
  const materials = Array.isArray(header.materials) ? (header.materials as unknown[]).map(pbrMaterial) : [];
  const out: GlbMaterial[] = [];
  const meshes = header.meshes;
  for (const mesh of Array.isArray(meshes) ? meshes : []) {
    if (!isObject(mesh) || !Object.hasOwn(mesh, 'primitives')) throw new MissingKeyError('primitives');
    const primitives = mesh.primitives;
    if (!Array.isArray(primitives)) throw new InputError('mesh primitives is not a list');
    for (const primitive of primitives) {
      if (!isObject(primitive) || !Object.hasOwn(primitive, 'attributes')) throw new MissingKeyError('attributes');
      const attributes = primitive.attributes;
      if (!isObject(attributes) || !Object.hasOwn(attributes, 'POSITION')) throw new MissingKeyError('POSITION');
      const mode = Object.hasOwn(primitive, 'mode') ? numberValueOf(primitive.mode) : GL_TRIANGLES;
      if (mode === GL_POINTS || mode === GL_LINES) continue;
      if (mode !== GL_TRIANGLES && mode !== GL_STRIP) continue;
      if (!Object.hasOwn(primitive, 'material')) continue;
      const index = primitive.material;
      if (!isNumber(index) || !Number.isInteger(numberValue(index))) throw new InputError('primitive material is not an index');
      const position = numberValue(index) < 0 ? materials.length + numberValue(index) : numberValue(index);
      const material = materials[position];
      if (material === undefined) throw new RangeError('list index out of range');
      out.push(material);
    }
  }
  return out;
}
