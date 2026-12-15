import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { at, f32At, f64At, got, i32At, numAt } from '../server/checked.ts';
import { GLTF_COMPONENTS, decodeGlbValues, gltfNodeMatrix, readGlbChunks } from '../server/glb.ts';
import { identity4, transformPoints, type Mat, type Vec3 } from '../server/numeric.ts';
import { InputError, MissingKeyError } from '../server/errors.ts';
import { isInside, resolvePath, sha256File } from '../server/files.ts';
import { compareCodePoints, isObject, jsonEquals, manifestParts, numberValueOf, storedText } from '../server/json_value.ts';
import { dumps, isNumber, objectKeys, parse, parseBytes, toFloat } from '../server/storage_json.ts';
import { folderName } from '../server/project_files.ts';
import { sani } from '../server/text.ts';
import { loadObjMeshes } from './obj_mesh_reader.ts';
import * as placement from './placement.ts';

export { manifestParts, sha256File as sha256 };

type Dict = Record<string, unknown>;
export const VERSION = 1;
export const CONTRACT_FILE = folderName('sourceContract');
export const REPORT_FILE = folderName('sourceFidelity');
export const BOUNDS_MM = 0.01, MATRIX_EPS = 1e-9;
const CENTER_MM = 0.005, METADATA_MM = 0.0001;
const ALLOWED_TYPES = new Set([5126, 5125, 5123, 5122, 5121]);

export interface LibMesh { vertices: Float64Array; faces: Int32Array }
export type Library = Map<string, LibMesh[]>;
export interface NamedComponent { comp: string; base: string; tags: string[] }

export const componentKey = (value: unknown): string => sani(value === null || value === undefined || value === '' ? '' : storedText(value));
export const shortTag = (text: string): string => crypto.createHash('sha256').update(text, 'utf8').digest('hex').slice(0, 12);
export const matrix = (value: unknown): Mat => placement.rigidMatrix(value);
const ownVal = (obj: unknown, key: string, fallback?: unknown): unknown => isObject(obj) && Object.hasOwn(obj, key) ? obj[key] : fallback;

export function distinctComponentNames(rows: NamedComponent[]): string[] {
  const fold = (comp: string): string => componentKey(comp).toLowerCase();
  const byKey = new Map<string, number[]>();
  rows.forEach((row, index) => {
    const k = fold(row.comp);
    const m = byKey.get(k);
    if (m) m.push(index);
    else byKey.set(k, [index]);
  });
  const names = rows.map(row => row.comp);
  for (const [key, members] of byKey) {
    if (key && members.length === 1) continue;
    let open = members;
    for (let tier = 0; open.length && open.some(i => tier < at(rows, i).tags.length); tier += 1) {
      const candidate = (i: number): string | null => {
        const r = at(rows, i);
        const tag = r.tags[tier];
        return tag !== undefined && componentKey(tag) ? `${r.base}__${tag}` : null;
      };
      const counts = new Map<string, number>();
      for (const i of members) {
        const name = open.includes(i) ? candidate(i) : at(names, i);
        if (name !== null) counts.set(fold(name), (counts.get(fold(name)) ?? 0) + 1);
      }
      open = open.filter(i => {
        const name = candidate(i);
        if (name === null || counts.get(fold(name)) !== 1) return true;
        names[i] = name;
        return false;
      });
    }
    if (open.length) throw new InputError(`component names collide in the runtime library: ${open.map(i => at(rows, i).comp).join(', ')}`);
  }
  const seen = new Map<string, string>();
  names.forEach((name, index) => {
    const k = fold(name), other = seen.get(k);
    if (other !== undefined) throw new InputError(`component names collide in the runtime library: ${other}, ${at(rows, index).comp}`);
    seen.set(k, at(rows, index).comp);
  });
  return names;
}

function boundsOf(world: Float64Array): [number[], number[]] {
  let loX = f64At(world, 0);
  let loY = f64At(world, 1);
  let loZ = f64At(world, 2);
  let hiX = loX;
  let hiY = loY;
  let hiZ = loZ;
  for (let i = 3; i < world.length; i += 3) {
    const x = f64At(world, i);
    const y = f64At(world, i + 1);
    const z = f64At(world, i + 2);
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

export function objLibrary(root: string, objMap: Dict): Library {
  const result: Library = new Map();
  const components = resolvePath(path.join(root, 'components'));
  for (const comp of objectKeys(objMap)) {
    const target = resolvePath(path.join(root, 'components', storedText(objMap[comp])));
    if (!isInside(target, components)) throw new InputError('component OBJ escapes candidate directory');
    result.set(comp, loadObjMeshes(target).map(mesh => ({ vertices: mesh.vertices.map(v => v * 10.0), faces: mesh.faces })));
  }
  return result;
}

export function readGlb(target: string): [Dict, Buffer] {
  const chunks = readGlbChunks(fs.readFileSync(target), { label: target, requireVersion: 2, errorType: InputError });
  const document = parse(Buffer.from(chunks.json).toString('utf8').replace(/[ \t\r\n\0]+$/, ''));
  if (!isObject(document)) throw new InputError(`${target}: GLB has no JSON chunk`);
  if (!Array.isArray(document.buffers) || document.buffers.length !== 1) throw new InputError(`${target}: selective recovery requires one embedded GLB buffer`);
  const lastBin = chunks.buffers.length ? at(chunks.buffers, chunks.buffers.length - 1) : null;
  return [document, lastBin ? Buffer.from(lastBin) : Buffer.alloc(0)];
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
      const transform = dequantizingTransform(node, primitives.some(p => numberValueOf(record('accessors', (p.attributes as Dict).POSITION).componentType) !== 5126));
      for (const primitive of primitives) {
        if (numberValueOf(ownVal(primitive, 'mode', 4)) !== 4 || (isObject(primitive) && (primitive.targets || primitive.extensions))) throw new InputError('unsupported geometry primitive');
        const position = accessor((primitive.attributes as Dict).POSITION);
        const indices = isObject(primitive) && Object.hasOwn(primitive, 'indices') ? accessor(primitive.indices).values : Float64Array.from({ length: position.rows }, (_, i) => i);
        let maximum = -Infinity;
        for (const value of indices) if (value > maximum) maximum = value;
        if (position.width !== 3 || !position.values.every(Number.isFinite) || indices.length % 3 || maximum >= position.rows) throw new InputError('invalid triangle geometry');
        const bound = library.get(comp);
        const entry = { vertices: transformPoints(position.values, transform), faces: Int32Array.from(indices) };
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
    return Array.isArray(node) && node.length === shape[depth] && node.every(child => visit(child, depth + 1));
  };
  return visit(value, 0) ? Float64Array.from(flat) : null;
}

export function tessellationOf(contract: Dict, comp: string): number {
  const recorded = ownVal(isObject(contract) ? contract.tessellationMm : null, comp, null);
  if (!isNumber(recorded)) return 0;
  const value = numberValueOf(recorded);
  return Number.isFinite(value) && value > 0 ? value : 0;
}

export function validate(contract: Dict, rows: Dict[], library: Library, final = true, checkMetadata = true): Dict {
  const failures: Dict[] = [];
  const metrics = { max_center_mm: 0.0, max_bounds_mm: 0.0, max_metadata_mm: 0.0 };
  if (!isObject(contract) || !jsonEquals(contract.schemaVersion, VERSION) || contract.kind !== 'studio-source-contract') throw new InputError('missing/current source contract required; rerun intake');
  const sources = (contract.occurrences || []) as Dict[];
  if (!sources.length || !contract.inputs || (isObject(contract.inputs) && !objectKeys(contract.inputs).length)) throw new InputError('source contract has no source inventory/provenance');
  const index = (records: Dict[], label: string): Map<string, Dict> => {
    const paths = records.map(r => storedText(isObject(r) ? r.sourcePath || r.path || '' : ''));
    if (paths.includes('') || paths.length !== new Set(paths).size) throw new InputError(`${label} has missing or duplicate source paths`);
    return new Map(paths.map((key, i) => [key, at(records, i)]));
  };
  const expected = index(sources, 'source'), actual = index(rows, 'candidate');
  for (const key of [...expected.keys()].filter(k => !actual.has(k)).sort(compareCodePoints)) failures.push({ path: key, reason: 'missing source occurrence' });
  for (const key of [...actual.keys()].filter(k => !expected.has(k)).sort(compareCodePoints)) failures.push({ path: key, reason: 'unexpected occurrence' });
  if (final) {
    const ids = rows.map(row => row.occId);
    if (!ids.every(Boolean) || ids.length !== new Set(ids.map(id => JSON.stringify(id))).size) failures.push({ reason: 'missing or duplicate occurrence identity' });
  }
  const keys = new Map([...new Set(sources.map(r => storedText(r.comp)))].map(comp => [comp, final ? componentKey(comp) : comp]));
  if (new Set(keys.values()).size !== keys.size) {
    const byKey = new Map<string, string[]>();
    for (const [comp, key] of keys) {
      const list = byKey.get(key);
      if (list) list.push(comp);
      else byKey.set(key, [comp]);
    }
    const shared = [...byKey].filter(([, cs]) => cs.length > 1).map(([k, cs]) => `${JSON.stringify(k)}: ${cs.map(c => JSON.stringify(c)).join(', ')}`);
    throw new InputError(`source component names collide in the runtime library (${shared.slice(0, 5).join('; ')})`);
  }
  const vertices = new Map<string, Float64Array>();
  const signatures = new Map<string, string>();
  const components = isObject(contract.components) ? contract.components : {};
  for (const comp of [...keys.keys()].sort(compareCodePoints)) {
    const meshes = library.get(got(keys, comp));
    if (!meshes?.length) {
      failures.push({ component: comp, reason: 'missing bound geometry' });
      continue;
    }
    const gathered = new Float64Array(meshes.reduce((s, m) => s + m.faces.length, 0) * 3);
    let cursor = 0;
    for (const mesh of meshes) for (const corner of mesh.faces) {
      gathered[cursor++] = mesh.vertices[corner * 3] ?? NaN;
      gathered[cursor++] = mesh.vertices[corner * 3 + 1] ?? NaN;
      gathered[cursor++] = mesh.vertices[corner * 3 + 2] ?? NaN;
    }
    if (!gathered.length || !gathered.every(Number.isFinite)) throw new InputError(`invalid geometry: ${comp}`);
    vertices.set(comp, gathered);
    if (final) {
      const sig = geometrySignature(meshes);
      signatures.set(comp, sig);
      const intake = Object.hasOwn(components, comp) ? components[comp] : null;
      if (sig !== (isObject(intake) ? intake.intakeMeshHash : null)) failures.push({ component: comp, reason: 'mesh differs from source-validated intake' });
    }
  }
  const keyValues = new Set(keys.values());
  for (const key of [...library.keys()].filter(k => !keyValues.has(k)).sort(compareCodePoints)) failures.push({ component: key, reason: 'unexpected bound geometry' });
  const rotated = new Map<string, [number[], number[]]>(), meshFrames = contract.meshFrames;
  for (const key of [...expected.keys()].filter(k => actual.has(k)).sort(compareCodePoints)) {
    const source = got(expected, key);
    const row = got(actual, key);
    const comp = storedText(source.comp);
    try {
      const pose = matrix(item(row, 'm')), sourcePose = matrix(item(source, 'm'));
      if (!pose.every((line, i) => line.every((v, j) => Math.abs(v - numAt(at(sourcePose, i), j)) <= MATRIX_EPS))) failures.push({ path: key, reason: 'source transform changed' });
      if (!jsonEquals(row.comp, comp)) {
        failures.push({ path: key, reason: 'source component binding changed' });
        continue;
      }
      const local = vertices.get(comp);
      if (local === undefined) continue;
      const renderPose = placement.effectiveMatrixMm(row);
      if (!jsonEquals(row.meshFrame, ownVal(meshFrames, key, null))) failures.push({ path: key, reason: 'mesh frame differs from validated source placement' });
      if (Object.hasOwn(row, 'meshFrame') && final && ownVal(row.meshFrame, 'geometryHash', null) !== (signatures.get(comp) ?? null)) failures.push({ path: key, reason: 'mesh frame geometry hash changed' });
      const cacheKey = [comp, ...[0, 1, 2].flatMap(i => [0, 1, 2].map(j => {
        const v = numAt(at(renderPose, i), j);
        return v === 0 ? 0 : v;
      }))].join('|');
      let box = rotated.get(cacheKey);
      if (box === undefined) {
        box = boundsOf(transformPoints(local, renderPose.map((line, i) => (i < 3 ? [numAt(line, 0), numAt(line, 1), numAt(line, 2), 0] : line))));
        rotated.set(cacheKey, box);
      }
      const t = [numAt(at(renderPose, 0), 3), numAt(at(renderPose, 1), 3), numAt(at(renderPose, 2), 3)];
      const rendered: [number[], number[]] = [box[0].map((v, a) => v + numAt(t, a)), box[1].map((v, a) => v + numAt(t, a))];
      const sourceBounds = floatsOf(item(source, 'bbox'), [2, 3]);
      const sourceCenter = floatsOf(item(source, 'c'), [3]);
      if (sourceBounds === null || sourceCenter === null || !sourceBounds.every(Number.isFinite) || !sourceCenter.every(Number.isFinite)
        || [0, 1, 2].some(a => f64At(sourceBounds, 3 + a) < f64At(sourceBounds, a))
        || Math.max(...[0, 1, 2].map(a => Math.abs(f64At(sourceCenter, a) - (f64At(sourceBounds, a) + f64At(sourceBounds, 3 + a)) / 2))) > METADATA_MM) {
        throw new InputError('invalid source bounds/center');
      }
      const center = [0, 1, 2].map(a => (numAt(rendered[0], a) + numAt(rendered[1], a)) / 2);
      const deltaC = Math.max(...[0, 1, 2].map(a => Math.abs(numAt(center, a) - f64At(sourceCenter, a))));
      const deltaB = Math.max(...rendered.flatMap((line, r) => [0, 1, 2].map(a => Math.abs(numAt(line, a) - f64At(sourceBounds, r * 3 + a)))));
      metrics.max_center_mm = Math.max(metrics.max_center_mm, deltaC);
      metrics.max_bounds_mm = Math.max(metrics.max_bounds_mm, deltaB);
      const tessellationMm = tessellationOf(contract, comp);
      if (deltaC > CENTER_MM + tessellationMm || deltaB > BOUNDS_MM + tessellationMm) failures.push({ path: key, reason: 'source geometry mismatch', center_mm: toFloat(deltaC), bounds_mm: toFloat(deltaB) });
      if (checkMetadata) {
        const c = floatsOf(item(row, 'c'), [3]);
        if (c === null || !c.every(Number.isFinite)) throw new InputError('invalid render center');
        const delta = Math.max(...[0, 1, 2].map(a => Math.abs(f64At(c, a) - numAt(center, a))));
        metrics.max_metadata_mm = Math.max(metrics.max_metadata_mm, delta);
        if (delta > METADATA_MM) failures.push({ path: key, reason: 'stale render center', delta_mm: toFloat(delta) });
      }
    } catch (error) {
      if (!(error instanceof InputError || error instanceof MissingKeyError)) throw error;
      failures.push({ path: key, reason: error.message });
    }
  }
  return {
    schemaVersion: VERSION, ok: !failures.length, checked: rows.length, expected: sources.length, failure_count: failures.length,
    metrics: { max_center_mm: toFloat(metrics.max_center_mm), max_bounds_mm: toFloat(metrics.max_bounds_mm), max_metadata_mm: toFloat(metrics.max_metadata_mm) }, failures,
  };
}

export function validatePackage(root: string): Dict {
  const read = (file: string): Dict => parseBytes(fs.readFileSync(path.join(root, file))) as Dict;
  const rows = manifestParts(read('manifest.json'));
  const report = validate(read(CONTRACT_FILE), rows, glbLibrary(path.join(root, 'shared.glb')));
  const identities = read('identities.json'), failures = report.failures as Dict[];
  for (const row of rows) {
    const recorded = ownVal(identities, storedText(row.comp), null);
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
  if (!report.ok) throw new InputError(`source fidelity failed (${storedText(report.failure_count)}): ${dumps((report.failures as unknown[]).slice(0, 5), { ensureAscii: false })}`);
}
