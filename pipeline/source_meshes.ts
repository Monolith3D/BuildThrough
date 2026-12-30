import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { at, f32At, i32At, numAt } from '../server/checked.ts';
import { GLTF_COMPONENTS, decodeGlbValues, gltfNodeMatrix, readGlbChunks } from '../server/glb.ts';
import { identity4, transformPoints, type Mat, type Vec3 } from '../server/numeric.ts';
import { InputError, MissingKeyError } from '../server/errors.ts';
import { isInside, resolvePath } from '../server/files.ts';
import { isObject, jsonEquals, numberValueOf, storedText } from '../server/json_value.ts';
import { objectKeys, parse } from '../server/storage_json.ts';
import { sani } from '../server/text.ts';
import { displayMaterialName } from '../core/material-identity.ts';
import { positionGrid } from './quantize_glb.ts';
import { loadObjMeshes } from './obj_mesh_reader.ts';

type Dict = Record<string, unknown>;
const ALLOWED_TYPES = new Set([5126, 5125, 5123, 5122, 5121]);
export interface LibMesh { vertices: Float64Array; faces: Int32Array; appearance?: string; quantized?: boolean }
export type Library = Map<string, LibMesh[]>;
export const componentKey = (value: unknown): string => sani(value === null || value === undefined || value === '' ? '' : storedText(value));
export const ownVal = (obj: unknown, key: string, fallback?: unknown): unknown => isObject(obj) && Object.hasOwn(obj, key) ? obj[key] : fallback;

function compareRows(a: Float32Array, i: number, j: number, width: number): number {
  for (let k = 0; k < width; k += 1) {
    const x = f32At(a, i * width + k), y = f32At(a, j * width + k);
    if (x < y) return -1;
    if (x > y) return 1;
  }
  return 0;
}

function signatureCorner(mesh: LibMesh, vertex: number): Vec3 {
  const coord = (axis: number) => Math.fround(mesh.vertices[vertex * 3 + axis] ?? NaN) + 0;
  return [coord(0), coord(1), coord(2)];
}
const cornerBefore = (a: Vec3, b: Vec3): boolean => a[0] < b[0] || (a[0] === b[0] && (a[1] < b[1] || (a[1] === b[1] && a[2] < b[2])));

export function geometrySignature(meshes: LibMesh[]): string {
  const total = meshes.reduce((sum, mesh) => sum + mesh.faces.length / 3, 0);
  const rows = new Float32Array(total * 9);
  let row = 0;
  for (const mesh of meshes) {
    for (let t = 0, triangles = mesh.faces.length / 3; t < triangles; t += 1, row += 1) {
      const cs: [Vec3, Vec3, Vec3] = [signatureCorner(mesh, i32At(mesh.faces, t * 3)), signatureCorner(mesh, i32At(mesh.faces, t * 3 + 1)), signatureCorner(mesh, i32At(mesh.faces, t * 3 + 2))];
      let first = cornerBefore(cs[1], cs[0]) ? 1 : 0;
      if (cornerBefore(cs[2], cs[first] as Vec3)) first = 2;
      for (let k = 0; k < 3; k += 1) rows.set(cs[(first + k) % 3] as Vec3, row * 9 + k * 3);
    }
  }
  const order = Array.from({ length: total }, (_, i) => i).sort((i, j) => compareRows(rows, i, j, 9) || i - j);
  const sorted = new Float32Array(total * 9);
  order.forEach((pos, idx) => sorted.set(rows.subarray(pos * 9, pos * 9 + 9), idx * 9));
  return crypto.createHash('sha256').update(new Uint8Array(sorted.buffer)).digest('hex');
}

export function cyclicFaceHash(values: ArrayLike<number>): string {
  const faces = Uint32Array.from(values);
  for (let i = 0; i < faces.length; i += 3) {
    const a = at(faces, i), b = at(faces, i + 1), c = at(faces, i + 2);
    if (b < a && b <= c) faces.set([b, c, a], i);
    else if (c < a || c === a && b > a) faces.set([c, a, b], i);
  }
  return crypto.createHash('sha256').update(faces).digest('hex');
}

export function faceAppearances(meshes: LibMesh[]): Dict[] {
  return meshes.map(mesh => {
    const group = { name: displayMaterialName(mesh.appearance), faces: mesh.faces.length / 3 };
    if (meshes.length === 1) return group;
    let vertices: Float64Array = mesh.vertices;
    if (!mesh.quantized) {
      vertices = vertices.map(Math.fround);
      const { dequantize, encode } = positionGrid([vertices]);
      vertices = transformPoints(vertices.map(encode), dequantize);
    }
    const packed = geometrySignature([{ ...mesh, vertices }]);
    return { ...group, geometry: mesh.quantized ? packed : geometrySignature([mesh]), packed, indices: cyclicFaceHash(mesh.faces) };
  });
}

export function changedAppearances(component: string, expected: unknown, meshes: LibMesh[]): string[] {
  if (!Array.isArray(expected)) return [];
  const actual = faceAppearances(meshes), errors: string[] = [];
  for (const [i, source] of (expected as Dict[]).entries()) {
    if (jsonEquals(meshes[i]?.quantized && source.packed ? { ...source, geometry: source.packed } : source, actual[i])) continue;
    const where = `${component} mesh ${i} faces 1-${storedText(source.faces)}`;
    errors.push(source.name === actual[i]?.name ? `${where}: different faces carry ${storedText(source.name)}` : `${where}: expected ${storedText(source.name)}, got ${storedText(actual[i]?.name || 'no appearance')}`);
  }
  if (actual.length > expected.length) errors.push(`${component}: unexpected face groups after mesh ${expected.length - 1}`);
  return errors;
}

export function objLibrary(root: string, objMap: Dict): Library {
  const result: Library = new Map();
  const components = resolvePath(path.join(root, 'components'));
  for (const comp of objectKeys(objMap)) {
    const target = resolvePath(path.join(root, 'components', storedText(objMap[comp])));
    if (!isInside(target, components)) throw new InputError('component OBJ escapes candidate directory');
    result.set(comp, loadObjMeshes(target).map(mesh => ({ vertices: mesh.vertices.map(v => v * 10.0), faces: mesh.faces, appearance: mesh.name })));
  }
  return result;
}

export function readGlb(target: string): [Dict, Buffer] {
  const chunks = readGlbChunks(fs.readFileSync(target), { label: target, requireVersion: 2, errorType: InputError });
  const document = parse(Buffer.from(chunks.json).toString('utf8').replace(/[ \t\r\n\0]+$/, ''));
  if (!isObject(document)) throw new InputError(`${target}: GLB has no JSON chunk`);
  if (!Array.isArray(document.buffers) || document.buffers.length !== 1) throw new InputError(`${target}: selective recovery requires one embedded GLB buffer`);
  return [document, Buffer.from(chunks.buffers.at(-1) ?? [])];
}

export function glbLibrary(target: string): Library {
  const [doc, binary] = readGlb(target), buffer = (doc.buffers as unknown[])[0];
  if ((isObject(buffer) && buffer.uri) || numberValueOf(isObject(buffer) ? buffer.byteLength : null) > binary.length) throw new InputError('invalid embedded geometry buffer');

  const record = (collection: string, index: unknown): Dict => {
    const rows = doc[collection];
    if (typeof index !== 'number' || !Number.isInteger(index) || !Array.isArray(rows) || index < 0 || index >= rows.length) throw new InputError(`invalid ${collection} index`);
    return rows[index] as Dict;
  };
  const accessor = (index: unknown): { rows: number; width: number; values: Float64Array; componentType: number } => {
    const rec = record('accessors', index);
    if (isObject(rec) && (rec.sparse || rec.normalized)) throw new InputError('unsupported sparse/normalized geometry accessor');
    const componentType = numberValueOf(rec.componentType);
    const dtype = ALLOWED_TYPES.has(componentType) ? GLTF_COMPONENTS[componentType] : undefined;
    if (!dtype) throw new MissingKeyError(componentType);
    const width = ({ VEC3: 3, SCALAR: 1 } as Record<string, number>)[storedText(rec.type)];
    if (width === undefined) throw new MissingKeyError(rec.type);
    const view = record('bufferViews', rec.bufferView);
    if (numberValueOf(ownVal(view, 'buffer', 0)) !== 0) throw new InputError('geometry is not embedded');
    const [item] = dtype;
    const stride = Math.trunc(numberValueOf(ownVal(view, 'byteStride', item * width)));
    const count = Math.trunc(numberValueOf(rec.count));
    const viewOffset = Math.trunc(numberValueOf(ownVal(view, 'byteOffset', 0)));
    const start = viewOffset + Math.trunc(numberValueOf(ownVal(rec, 'byteOffset', 0)));
    const end = start + Math.max(0, count - 1) * stride + width * item;
    if (count <= 0 || stride < width * item || start < 0 || end > binary.length || end > viewOffset + Math.trunc(numberValueOf(view.byteLength))) {
      throw new InputError('geometry accessor exceeds its buffer view');
    }
    return { rows: count, width, values: decodeGlbValues(binary, count, width, componentType, start, stride), componentType };
  };
  const allclose = (a: number[], b: number[], atol: number, rtol: number): boolean => a.every((v, i) => Math.abs(v - numAt(b, i)) <= atol + rtol * Math.abs(numAt(b, i)));
  const equal = (value: unknown, expected: number[]): boolean => {
    const list = Array.isArray(value) ? value.map(numberValueOf) : [numberValueOf(value)];
    return list.length === expected.length && list.every((item, i) => item === expected[i]);
  };
  const dequantizingTransform = (node: Dict, quantized: boolean): Mat => {
    if (!quantized) {
      for (const [field, expected] of [['matrix', [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]], ['translation', [0, 0, 0]], ['rotation', [0, 0, 0, 1]], ['scale', [1, 1, 1]]] as [string, number[]][]) {
        if (isObject(node) && Object.hasOwn(node, field) && !equal(node[field], expected)) throw new InputError('component library contains a nonidentity node transform');
      }
      return identity4();
    }
    if (isObject(node) && !Object.hasOwn(node, 'matrix') && Object.hasOwn(node, 'rotation') && !equal(node.rotation, [0, 0, 0, 1])) throw new InputError('component library contains a rotated node transform');
    const matrix4 = gltfNodeMatrix(node);
    const linear = [0, 1, 2].map(r => [0, 1, 2].map(c => numAt(at(matrix4, r), c)));
    const scales = linear.map((line, axis) => numAt(line, axis));
    const diag = scales.map((s, r) => [0, 1, 2].map(c => (r === c ? s : 0)));
    const scale0 = numAt(scales, 0);
    if (!equal(matrix4[3], [0, 0, 0, 1]) || !allclose(linear.flat(), diag.flat(), 1e-12, 0) || !allclose(scales, scales.map(() => scale0), 0, 1e-9) || !(scale0 > 0)) {
      throw new InputError('component library contains a nonidentity node transform');
    }
    return matrix4;
  };

  const library: Library = new Map(), visited = new Set<number>(), names = new Set<string>();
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
      const transform = dequantizingTransform(node, primitives.some(p => numberValueOf(record('accessors', (p.attributes as Dict).POSITION).componentType) !== 5126));
      for (const primitive of primitives) {
        if (numberValueOf(ownVal(primitive, 'mode', 4)) !== 4 || (isObject(primitive) && (primitive.targets || primitive.extensions))) throw new InputError('unsupported geometry primitive');
        const position = accessor((primitive.attributes as Dict).POSITION);
        const indices = isObject(primitive) && Object.hasOwn(primitive, 'indices') ? accessor(primitive.indices).values : Float64Array.from({ length: position.rows }, (_, i) => i);
        if (position.width !== 3 || !position.values.every(Number.isFinite) || indices.length % 3 || indices.some(i => i >= position.rows)) throw new InputError('invalid triangle geometry');
        const bound = library.get(comp);
        const appearance = primitive.material === undefined ? '' : storedText(record('materials', primitive.material).name ?? '');
        const entry = { vertices: transformPoints(position.values, transform), faces: Int32Array.from(indices), appearance, quantized: position.componentType !== 5126 };
        if (bound) bound.push(entry); else library.set(comp, [entry]);
      }
    } else dequantizingTransform(node, false);
    for (const child of ownVal(node, 'children', []) as unknown[]) walk(numberValueOf(child));
  };
  const scene = record('scenes', Object.hasOwn(doc, 'scene') ? doc.scene : 0);
  for (const root of ownVal(scene, 'nodes', []) as unknown[]) walk(numberValueOf(root));
  if (!library.size) throw new InputError('empty component library');
  return library;
}
