import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { at, f32At, f64At, got, i32At, numAt } from '../server/checked.ts';
import { transformPoints } from '../server/numeric.ts';
import type { Mat, Vec3 } from '../server/numeric.ts';
import { InputError, MissingKeyError } from '../server/errors.ts';
import { isInside, resolvePath } from '../server/files.ts';
import { compareCodePoints, isObject, jsonEquals, numberValueOf, storedText } from '../server/json_value.ts';
import { dumps, isNumber, objectKeys, parse, parseBytes, toFloat } from '../server/storage_json.ts';
import { folderName } from '../server/project_files.ts';
import { loadObjMeshes } from './obj_mesh_reader.ts';
import * as placement from './placement.ts';

type Dict = Record<string, unknown>;

export const VERSION = 1;
export const CONTRACT_FILE = folderName('sourceContract');
export const REPORT_FILE = folderName('sourceFidelity');
const CENTER_MM = 0.005;
export const BOUNDS_MM = 0.01;
const METADATA_MM = 0.0001;
export const MATRIX_EPS = 1e-9;

export interface LibMesh { vertices: Float64Array; faces: Int32Array }
export type Library = Map<string, LibMesh[]>;

export function sha256(target: string): string {
  const digest = crypto.createHash('sha256');
  const handle = fs.openSync(target, 'r');
  try {
    const buffer = Buffer.alloc(1024 * 1024);
    for (;;) {
      const read = fs.readSync(handle, buffer, 0, buffer.length, null);
      if (read <= 0) break;
      digest.update(buffer.subarray(0, read));
    }
  } finally {
    fs.closeSync(handle);
  }
  return digest.digest('hex');
}

export function componentKey(value: unknown): string {
  const text = value === null || value === undefined || value === '' ? '' : storedText(value);
  return text.replace(/[^A-Za-z0-9]+/g, '_').replace(/^_|_$/g, '');
}

export function shortTag(text: string): string {
  return crypto.createHash('sha256').update(text, 'utf8').digest('hex').slice(0, 12);
}

export interface NamedComponent { comp: string; base: string; tags: string[] }

export function distinctComponentNames(rows: NamedComponent[]): string[] {
  const fold = (comp: string): string => componentKey(comp).toLowerCase();
  const byKey = new Map<string, number[]>();
  rows.forEach((row, index) => {
    const members = byKey.get(fold(row.comp));
    if (members === undefined) byKey.set(fold(row.comp), [index]);
    else members.push(index);
  });
  const names = rows.map(row => row.comp);
  for (const [key, members] of byKey) {
    if (key && members.length === 1) continue;
    let open = members;
    for (let tier = 0; open.length && open.some(index => tier < at(rows, index).tags.length); tier += 1) {
      const candidate = (index: number): string | null => {
        const row = at(rows, index), tag = row.tags[tier];
        return tag !== undefined && componentKey(tag) ? `${row.base}__${tag}` : null;
      };
      const counts = new Map<string, number>();
      for (const index of members) {
        const name = open.includes(index) ? candidate(index) : at(names, index);
        if (name !== null) counts.set(fold(name), (counts.get(fold(name)) ?? 0) + 1);
      }
      open = open.filter(index => {
        const name = candidate(index);
        if (name === null || counts.get(fold(name)) !== 1) return true;
        names[index] = name;
        return false;
      });
    }
    if (open.length) throw new InputError(`component names collide in the runtime library: ${open.map(index => at(rows, index).comp).join(', ')}`);
  }
  const seen = new Map<string, string>();
  names.forEach((name, index) => {
    const other = seen.get(fold(name));
    if (other !== undefined) throw new InputError(`component names collide in the runtime library: ${other}, ${at(rows, index).comp}`);
    seen.set(fold(name), at(rows, index).comp);
  });
  return names;
}

export function matrix(value: unknown): Mat {
  return placement.rigidMatrix(value);
}

function boundsOf(world: Float64Array): [number[], number[]] {
  let loX = f64At(world, 0), loY = f64At(world, 1), loZ = f64At(world, 2);
  let hiX = loX, hiY = loY, hiZ = loZ;
  for (let index = 3; index < world.length; index += 3) {
    const x = f64At(world, index), y = f64At(world, index + 1), z = f64At(world, index + 2);
    if (x < loX || Number.isNaN(x)) loX = x;
    if (x > hiX || Number.isNaN(x)) hiX = x;
    if (y < loY || Number.isNaN(y)) loY = y;
    if (y > hiY || Number.isNaN(y)) hiY = y;
    if (z < loZ || Number.isNaN(z)) loZ = z;
    if (z > hiZ || Number.isNaN(z)) hiZ = z;
  }
  return [[loX, loY, loZ], [hiX, hiY, hiZ]];
}

function compareRows(a: Float32Array, i: number, j: number, width: number): number {
  for (let k = 0; k < width; k += 1) {
    const x = f32At(a, i * width + k), y = f32At(a, j * width + k);
    if (x < y) return -1;
    if (x > y) return 1;
  }
  return 0;
}

function signatureCorner(mesh: LibMesh, vertex: number): Vec3 {
  const x = Math.fround(mesh.vertices[vertex * 3] ?? NaN);
  const y = Math.fround(mesh.vertices[vertex * 3 + 1] ?? NaN);
  const z = Math.fround(mesh.vertices[vertex * 3 + 2] ?? NaN);
  return [x === 0 ? 0 : x, y === 0 ? 0 : y, z === 0 ? 0 : z];
}

function cornerBefore(a: Vec3, b: Vec3): boolean {
  return a[0] < b[0] || (a[0] === b[0] && (a[1] < b[1] || (a[1] === b[1] && a[2] < b[2])));
}

export function geometrySignature(meshes: LibMesh[]): string {
  const total = meshes.reduce((sum, mesh) => sum + mesh.faces.length / 3, 0);
  const rows = new Float32Array(total * 9);
  let row = 0;
  for (const mesh of meshes) {
    const triangles = mesh.faces.length / 3;
    for (let t = 0; t < triangles; t += 1) {
      const c0 = signatureCorner(mesh, i32At(mesh.faces, t * 3));
      const c1 = signatureCorner(mesh, i32At(mesh.faces, t * 3 + 1));
      const c2 = signatureCorner(mesh, i32At(mesh.faces, t * 3 + 2));
      let first = 0;
      if (cornerBefore(c1, c0)) first = 1;
      if (cornerBefore(c2, first === 0 ? c0 : c1)) first = 2;
      const lead = first === 0 ? c0 : first === 1 ? c1 : c2;
      const next = first === 0 ? c1 : first === 1 ? c2 : c0;
      const last = first === 0 ? c2 : first === 1 ? c0 : c1;
      const base = row * 9;
      rows[base] = lead[0];
      rows[base + 1] = lead[1];
      rows[base + 2] = lead[2];
      rows[base + 3] = next[0];
      rows[base + 4] = next[1];
      rows[base + 5] = next[2];
      rows[base + 6] = last[0];
      rows[base + 7] = last[1];
      rows[base + 8] = last[2];
      row += 1;
    }
  }
  const order = Array.from({ length: total }, (_, index) => index);
  order.sort((i, j) => compareRows(rows, i, j, 9) || i - j);
  const sorted = new Float32Array(total * 9);
  order.forEach((position, index) => sorted.set(rows.subarray(position * 9, position * 9 + 9), index * 9));
  return crypto.createHash('sha256').update(new Uint8Array(sorted.buffer)).digest('hex');
}

export function objLibrary(root: string, objMap: Dict): Library {
  const result: Library = new Map();
  const components = resolvePath(path.join(root, 'components'));
  for (const comp of objectKeys(objMap)) {
    const target = resolvePath(path.join(root, 'components', storedText(objMap[comp])));
    if (!isInside(target, components)) throw new InputError('component OBJ escapes candidate directory');
    result.set(comp, loadObjMeshes(target).map(mesh => ({
      vertices: mesh.vertices.map(value => value * 10.0),
      faces: mesh.faces,
    })));
  }
  return result;
}

const GLB_JSON = 0x4e4f534a, GLB_BIN = 0x004e4942;

export function readGlb(target: string): [Dict, Buffer] {
  const payload = fs.readFileSync(target);
  if (payload.length < 20 || payload.subarray(0, 4).toString('latin1') !== 'glTF' || payload.readUInt32LE(4) !== 2) {
    throw new InputError(`${target}: expected a GLB v2 file`);
  }
  let offset = 12;
  let document: unknown = null;
  let binary = Buffer.alloc(0);
  while (offset + 8 <= payload.length) {
    const length = payload.readUInt32LE(offset), kind = payload.readUInt32LE(offset + 4);
    offset += 8;
    const chunk = payload.subarray(offset, offset + length);
    offset += length;
    if (kind === GLB_JSON) document = parse(chunk.toString('utf8').replace(/[ \t\r\n\0]+$/, ''));
    else if (kind === GLB_BIN) binary = Buffer.from(chunk);
  }
  if (!isObject(document)) throw new InputError(`${target}: GLB has no JSON chunk`);
  const buffers = document.buffers;
  if (!Array.isArray(buffers) || buffers.length !== 1) throw new InputError(`${target}: selective recovery requires one embedded GLB buffer`);
  return [document, binary];
}

const DTYPES: Record<number, [number, (buffer: Buffer, at: number) => number]> = {
  5126: [4, (b, at) => b.readFloatLE(at)],
  5125: [4, (b, at) => b.readUInt32LE(at)],
  5123: [2, (b, at) => b.readUInt16LE(at)],
  5122: [2, (b, at) => b.readInt16LE(at)],
  5121: [1, (b, at) => b.readUInt8(at)],
};

export function glbLibrary(target: string): Library {
  const [doc, binary] = readGlb(target);
  const buffer = (doc.buffers as unknown[])[0];
  if ((isObject(buffer) && buffer.uri) || numberValueOf(isObject(buffer) ? buffer.byteLength : null) > binary.length) throw new InputError('invalid embedded geometry buffer');

  const record = (collection: string, index: unknown): Dict => {
    const rows = doc[collection];
    if (typeof index !== 'number' || !Number.isInteger(index) || !Array.isArray(rows) || index < 0 || index >= rows.length) {
      throw new InputError(`invalid ${collection} index`);
    }
    return rows[index] as Dict;
  };
  const accessor = (index: unknown): { rows: number; width: number; values: Float64Array; componentType: number } => {
    const rec = record('accessors', index);
    if (isObject(rec) && (rec.sparse || rec.normalized)) throw new InputError('unsupported sparse/normalized geometry accessor');
    const componentType = numberValueOf(rec.componentType);
    const dtype = DTYPES[componentType];
    if (!dtype) throw new MissingKeyError(componentType);
    const width = ({ VEC3: 3, SCALAR: 1 } as Record<string, number>)[storedText(rec.type)];
    if (width === undefined) throw new MissingKeyError(rec.type);
    const view = record('bufferViews', rec.bufferView);
    if (numberValueOf(isObject(view) && Object.hasOwn(view, 'buffer') ? view.buffer : 0) !== 0) throw new InputError('geometry is not embedded');
    const [item, read] = dtype;
    const stride = Math.trunc(numberValueOf(isObject(view) && Object.hasOwn(view, 'byteStride') ? view.byteStride : item * width));
    const count = Math.trunc(numberValueOf(rec.count));
    const viewOffset = Math.trunc(numberValueOf(isObject(view) && Object.hasOwn(view, 'byteOffset') ? view.byteOffset : 0));
    const start = viewOffset + Math.trunc(numberValueOf(isObject(rec) && Object.hasOwn(rec, 'byteOffset') ? rec.byteOffset : 0));
    const end = start + Math.max(0, count - 1) * stride + width * item;
    if (count <= 0 || stride < width * item || start < 0 || end > binary.length
      || end > viewOffset + Math.trunc(numberValueOf(view.byteLength))) {
      throw new InputError('geometry accessor exceeds its buffer view');
    }
    const values = new Float64Array(count * width);
    for (let row = 0; row < count; row += 1) {
      for (let column = 0; column < width; column += 1) values[row * width + column] = read(binary, start + row * stride + column * item);
    }
    return { rows: count, width, values, componentType };
  };
  const identity4 = (): Mat => [[1, 0, 0, 0], [0, 1, 0, 0], [0, 0, 1, 0], [0, 0, 0, 1]];
  const allclose = (a: number[], b: number[], atol: number, rtol: number): boolean =>
    a.every((value, index) => Math.abs(value - numAt(b, index)) <= atol + rtol * Math.abs(numAt(b, index)));
  const equal = (value: unknown, expected: number[]): boolean => {
    const list = Array.isArray(value) ? value.map(numberValueOf) : [numberValueOf(value)];
    return list.length === expected.length && list.every((item, index) => item === expected[index]);
  };
  const dequantizingTransform = (node: Dict, quantized: boolean): Mat => {
    if (!quantized) {
      const checks: [string, number[]][] = [['matrix', [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]],
        ['translation', [0, 0, 0]], ['rotation', [0, 0, 0, 1]], ['scale', [1, 1, 1]]];
      for (const [field, expected] of checks) {
        if (isObject(node) && Object.hasOwn(node, field) && !equal(node[field], expected)) throw new InputError('component library contains a nonidentity node transform');
      }
      return identity4();
    }
    let matrix4 = identity4();
    if (isObject(node) && Object.hasOwn(node, 'matrix')) {
      const flat = (node.matrix as unknown[]).map(numberValueOf);
      matrix4 = [0, 1, 2, 3].map(row => [0, 1, 2, 3].map(column => numAt(flat, column * 4 + row)));
    } else {
      if (isObject(node) && Object.hasOwn(node, 'rotation') && !equal(node.rotation, [0, 0, 0, 1])) throw new InputError('component library contains a rotated node transform');
      if (isObject(node) && Object.hasOwn(node, 'scale')) {
        const scale = (node.scale as unknown[]).map(numberValueOf);
        for (let axis = 0; axis < 3; axis += 1) for (let column = 0; column < 3; column += 1) at(matrix4, axis)[column] = axis === column ? scale[axis] ?? NaN : 0;
      }
      if (isObject(node) && Object.hasOwn(node, 'translation')) {
        const translation = (node.translation as unknown[]).map(numberValueOf);
        for (let axis = 0; axis < 3; axis += 1) at(matrix4, axis)[3] = translation[axis] ?? NaN;
      }
    }
    const linear = [0, 1, 2].map(row => [0, 1, 2].map(column => numAt(at(matrix4, row), column)));
    const scales = linear.map((line, axis) => numAt(line, axis));
    const diag = scales.map((scale, row) => [0, 1, 2].map(column => (row === column ? scale : 0)));
    const scale0 = numAt(scales, 0);
    if (!equal(matrix4[3], [0, 0, 0, 1])
      || !allclose(linear.flat(), diag.flat(), 1.0e-12, 0)
      || !allclose(scales, scales.map(() => scale0), 0, 1.0e-9)
      || !(scale0 > 0)) {
      throw new InputError('component library contains a nonidentity node transform');
    }
    return matrix4;
  };

  const library: Library = new Map();
  const visited = new Set<number>();
  const names = new Set<string>();
  const walk = (index: number): void => {
    if (visited.has(index)) throw new InputError('cyclic or multiply-parented component library');
    visited.add(index);
    const node = record('nodes', index);
    if (isObject(node) && (Object.hasOwn(node, 'skin') || Object.hasOwn(node, 'weights'))) throw new InputError('deformed component libraries are unsupported');
    if (isObject(node) && Object.hasOwn(node, 'mesh')) {
      const mesh = record('meshes', node.mesh);
      const name = storedText(node.name || (isObject(mesh) ? mesh.name : null) || '');
      if (!name || names.has(name)) throw new InputError('missing or duplicate component node name');
      names.add(name);
      const comp = name.replace(/--\d+$/, '');
      const primitives = mesh.primitives as Dict[];
      const quantized = primitives.some(primitive => numberValueOf(record('accessors', (primitive.attributes as Dict).POSITION).componentType) !== 5126);
      const transform = dequantizingTransform(node, quantized);
      for (const primitive of primitives) {
        if (numberValueOf(isObject(primitive) && Object.hasOwn(primitive, 'mode') ? primitive.mode : 4) !== 4
          || (isObject(primitive) && (primitive.targets || primitive.extensions))) {
          throw new InputError('unsupported geometry primitive');
        }
        const position = accessor((primitive.attributes as Dict).POSITION);
        let indices: Float64Array;
        if (isObject(primitive) && Object.hasOwn(primitive, 'indices')) indices = accessor(primitive.indices).values;
        else indices = Float64Array.from({ length: position.rows }, (_, i) => i);
        let maximum = -Infinity;
        for (const value of indices) if (value > maximum) maximum = value;
        if (position.width !== 3 || !position.values.every(Number.isFinite) || indices.length % 3 || maximum >= position.rows) {
          throw new InputError('invalid triangle geometry');
        }
        const vertices = transformPoints(position.values, transform);
        let bound = library.get(comp);
        if (bound === undefined) {
          bound = [];
          library.set(comp, bound);
        }
        bound.push({ vertices, faces: Int32Array.from(indices) });
      }
    } else {
      dequantizingTransform(node, false);
    }
    for (const child of ((isObject(node) && Object.hasOwn(node, 'children') ? node.children : []) as unknown[])) walk(numberValueOf(child));
  };
  const scene = record('scenes', Object.hasOwn(doc, 'scene') ? doc.scene : 0);
  for (const root of ((isObject(scene) && Object.hasOwn(scene, 'nodes') ? scene.nodes : []) as unknown[])) walk(numberValueOf(root));
  if (!library.size) throw new InputError('empty component library');
  return library;
}

export function manifestParts(doc: Dict): Dict[] {
  const out: Dict[] = [];
  for (const entry of Object.values(doc)) {
    for (const part of ((isObject(entry) && Object.hasOwn(entry, 'parts') ? entry.parts : []) as Dict[])) out.push(part);
  }
  return out;
}

function item(row: Dict, key: string): unknown {
  if (!isObject(row) || !Object.hasOwn(row, key)) throw new MissingKeyError(key);
  return row[key];
}

function floatsOf(value: unknown, shape: number[]): Float64Array | null {
  const flat: number[] = [];
  const visit = (node: unknown, depth: number): boolean => {
    if (depth === shape.length) {
      if (isNumber(node) || typeof node === 'boolean') {
        flat.push(numberValueOf(node));
        return true;
      }
      return false;
    }
    if (!Array.isArray(node) || node.length !== shape[depth]) return false;
    return node.every(child => visit(child, depth + 1));
  };
  return visit(value, 0) ? Float64Array.from(flat) : null;
}

export function tessellationOf(contract: Dict, comp: string): number {
  const table = isObject(contract) ? contract.tessellationMm : null;
  const recorded = isObject(table) && Object.hasOwn(table, comp) ? table[comp] : null;
  if (!isNumber(recorded)) return 0;
  const value = numberValueOf(recorded);
  return Number.isFinite(value) && value > 0 ? value : 0;
}

export function validate(contract: Dict, rows: Dict[], library: Library, final = true, checkMetadata = true): Dict {
  const failures: Dict[] = [];
  const metrics = { max_center_mm: 0.0, max_bounds_mm: 0.0, max_metadata_mm: 0.0 };
  if (!isObject(contract) || !jsonEquals(contract.schemaVersion, VERSION) || contract.kind !== 'studio-source-contract') {
    throw new InputError('missing/current source contract required; rerun intake');
  }
  const sources = (contract.occurrences || []) as Dict[];
  if (!sources.length || !contract.inputs || (isObject(contract.inputs) && !objectKeys(contract.inputs).length)) {
    throw new InputError('source contract has no source inventory/provenance');
  }
  const index = (records: Dict[], label: string): Map<string, Dict> => {
    const paths = records.map(record => storedText(isObject(record) ? record.sourcePath || record.path || '' : ''));
    if (paths.includes('') || paths.length !== new Set(paths).size) throw new InputError(`${label} has missing or duplicate source paths`);
    return new Map(paths.map((key, i) => [key, at(records, i)]));
  };
  const expected = index(sources, 'source'), actual = index(rows, 'candidate');
  for (const key of [...expected.keys()].filter(key => !actual.has(key)).sort(compareCodePoints)) failures.push({ path: key, reason: 'missing source occurrence' });
  for (const key of [...actual.keys()].filter(key => !expected.has(key)).sort(compareCodePoints)) failures.push({ path: key, reason: 'unexpected occurrence' });
  if (final) {
    const ids = rows.map(row => row.occId);
    if (!ids.every(id => id) || ids.length !== new Set(ids.map(id => JSON.stringify(id))).size) {
      failures.push({ reason: 'missing or duplicate occurrence identity' });
    }
  }
  const compNames = new Set(sources.map(record => storedText(record.comp)));
  const keys = new Map([...compNames].map(comp => [comp, final ? componentKey(comp) : comp]));
  if (new Set(keys.values()).size !== keys.size) {
    const byKey = new Map<string, string[]>();
    for (const [comp, key] of keys) byKey.set(key, [...(byKey.get(key) ?? []), comp]);
    const shared = [...byKey].filter(([, comps]) => comps.length > 1).map(([key, comps]) => `${JSON.stringify(key)}: ${comps.map(comp => JSON.stringify(comp)).join(', ')}`);
    throw new InputError(`source component names collide in the runtime library (${shared.slice(0, 5).join('; ')})`);
  }
  const vertices = new Map<string, Float64Array>();
  const signatures = new Map<string, string>();
  const components = isObject(contract.components) ? contract.components : {};
  for (const comp of [...keys.keys()].sort(compareCodePoints)) {
    const key = got(keys, comp);
    const meshes = library.get(key);
    if (!meshes || !meshes.length) {
      failures.push({ component: comp, reason: 'missing bound geometry' });
      continue;
    }
    const total = meshes.reduce((sum, mesh) => sum + mesh.faces.length, 0);
    const gathered = new Float64Array(total * 3);
    let cursor = 0;
    for (const mesh of meshes) {
      for (const corner of mesh.faces) {
        gathered[cursor++] = mesh.vertices[corner * 3] ?? NaN;
        gathered[cursor++] = mesh.vertices[corner * 3 + 1] ?? NaN;
        gathered[cursor++] = mesh.vertices[corner * 3 + 2] ?? NaN;
      }
    }
    if (!gathered.length || !gathered.every(Number.isFinite)) throw new InputError(`invalid geometry: ${comp}`);
    vertices.set(comp, gathered);
    if (final) {
      signatures.set(comp, geometrySignature(meshes));
      const intake = Object.hasOwn(components, comp) ? components[comp] : null;
      if (signatures.get(comp) !== (isObject(intake) ? intake.intakeMeshHash : null)) {
        failures.push({ component: comp, reason: 'mesh differs from source-validated intake' });
      }
    }
  }
  const keyValues = new Set(keys.values());
  for (const key of [...library.keys()].filter(key => !keyValues.has(key)).sort(compareCodePoints)) {
    failures.push({ component: key, reason: 'unexpected bound geometry' });
  }
  const rotated = new Map<string, [number[], number[]]>();
  const meshFrames = contract.meshFrames;
  for (const key of [...expected.keys()].filter(key => actual.has(key)).sort(compareCodePoints)) {
    const source = got(expected, key), row = got(actual, key);
    const comp = storedText(source.comp);
    try {
      const pose = matrix(item(row, 'm')), sourcePose = matrix(item(source, 'm'));
      if (!pose.every((line, i) => line.every((value, j) => Math.abs(value - numAt(at(sourcePose, i), j)) <= MATRIX_EPS))) {
        failures.push({ path: key, reason: 'source transform changed' });
      }
      if (!jsonEquals(row.comp, comp)) {
        failures.push({ path: key, reason: 'source component binding changed' });
        continue;
      }
      const local = vertices.get(comp);
      if (local === undefined) continue;
      const renderPose = placement.effectiveMatrixMm(row);
      if (!jsonEquals(row.meshFrame, isObject(meshFrames) && Object.hasOwn(meshFrames, key) ? meshFrames[key] : null)) {
        failures.push({ path: key, reason: 'mesh frame differs from validated source placement' });
      }
      const frame = row.meshFrame;
      if (Object.hasOwn(row, 'meshFrame') && final && (isObject(frame) && Object.hasOwn(frame, 'geometryHash') ? frame.geometryHash : null) !== (signatures.get(comp) ?? null)) {
        failures.push({ path: key, reason: 'mesh frame geometry hash changed' });
      }
      const rotation = [0, 1, 2].flatMap(i => [0, 1, 2].map(j => numAt(at(renderPose, i), j)));
      const cacheKey = [comp, ...rotation.map(value => (value === 0 ? 0 : value))].join('|');
      let box = rotated.get(cacheKey);
      if (box === undefined) {
        const linear: Mat = renderPose.map((line, i) => (i < 3 ? [numAt(line, 0), numAt(line, 1), numAt(line, 2), 0] : line));
        box = boundsOf(transformPoints(local, linear));
        rotated.set(cacheKey, box);
      }
      const t = [numAt(at(renderPose, 0), 3), numAt(at(renderPose, 1), 3), numAt(at(renderPose, 2), 3)];
      const rendered: [number[], number[]] = [box[0].map((value, axis) => value + numAt(t, axis)), box[1].map((value, axis) => value + numAt(t, axis))];
      const sourceBounds = floatsOf(item(source, 'bbox'), [2, 3]);
      const sourceCenter = floatsOf(item(source, 'c'), [3]);
      if (sourceBounds === null || sourceCenter === null
        || !sourceBounds.every(Number.isFinite) || !sourceCenter.every(Number.isFinite)
        || [0, 1, 2].some(axis => f64At(sourceBounds, 3 + axis) < f64At(sourceBounds, axis))
        || Math.max(...[0, 1, 2].map(axis => Math.abs(f64At(sourceCenter, axis) - (f64At(sourceBounds, axis) + f64At(sourceBounds, 3 + axis)) / 2))) > METADATA_MM) {
        throw new InputError('invalid source bounds/center');
      }
      const center = [0, 1, 2].map(axis => (numAt(rendered[0], axis) + numAt(rendered[1], axis)) / 2);
      const deltaC = Math.max(...[0, 1, 2].map(axis => Math.abs(numAt(center, axis) - f64At(sourceCenter, axis))));
      const deltaB = Math.max(...rendered.flatMap((line, r) => [0, 1, 2].map(axis => Math.abs(numAt(line, axis) - f64At(sourceBounds, r * 3 + axis)))));
      metrics.max_center_mm = Math.max(metrics.max_center_mm, deltaC);
      metrics.max_bounds_mm = Math.max(metrics.max_bounds_mm, deltaB);
      const tessellationMm = tessellationOf(contract, comp);
      if (deltaC > CENTER_MM + tessellationMm || deltaB > BOUNDS_MM + tessellationMm) {
        failures.push({ path: key, reason: 'source geometry mismatch', center_mm: toFloat(deltaC), bounds_mm: toFloat(deltaB) });
      }
      if (checkMetadata) {
        const c = floatsOf(item(row, 'c'), [3]);
        if (c === null || !c.every(Number.isFinite)) throw new InputError('invalid render center');
        const delta = Math.max(...[0, 1, 2].map(axis => Math.abs(f64At(c, axis) - numAt(center, axis))));
        metrics.max_metadata_mm = Math.max(metrics.max_metadata_mm, delta);
        if (delta > METADATA_MM) failures.push({ path: key, reason: 'stale render center', delta_mm: toFloat(delta) });
      }
    } catch (error) {
      if (!(error instanceof InputError || error instanceof MissingKeyError)) throw error;
      failures.push({ path: key, reason: error.message });
    }
  }
  return {
    schemaVersion: VERSION, ok: !failures.length, checked: rows.length,
    expected: sources.length, failure_count: failures.length,
    metrics: { max_center_mm: toFloat(metrics.max_center_mm), max_bounds_mm: toFloat(metrics.max_bounds_mm), max_metadata_mm: toFloat(metrics.max_metadata_mm) },
    failures,
  };
}

export function validatePackage(root: string): Dict {
  const contract = parseBytes(fs.readFileSync(path.join(root, CONTRACT_FILE))) as Dict;
  const manifest = parseBytes(fs.readFileSync(path.join(root, 'manifest.json'))) as Dict;
  const rows = manifestParts(manifest);
  const report = validate(contract, rows, glbLibrary(path.join(root, 'shared.glb')));
  const identities = parseBytes(fs.readFileSync(path.join(root, 'identities.json'))) as Dict;
  const failures = report.failures as Dict[];
  for (const row of rows) {
    const comp = storedText(row.comp);
    const recorded = isObject(identities) && Object.hasOwn(identities, comp) ? identities[comp] : null;
    const identity = isObject(recorded) ? recorded.geomHash : null;
    if (!identity || row.geomId !== 'geo_' + storedText(identity) || row.componentId !== 'cmp_' + storedText(identity)) {
      failures.push({ path: row.sourcePath ?? null, reason: 'manifest geometry identity mismatch' });
    }
  }
  report.failure_count = failures.length;
  report.ok = !failures.length;
  return report;
}

export function requirePass(report: Dict): void {
  if (!report.ok) {
    throw new InputError(`source fidelity failed (${storedText(report.failure_count)}): `
      + dumps((report.failures as unknown[]).slice(0, 5), { ensureAscii: false }));
  }
}
