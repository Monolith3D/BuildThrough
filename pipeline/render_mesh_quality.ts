import fs from 'node:fs';
import { at, f64At, numAt } from '../server/checked.ts';
import { fma, transformPoints } from '../server/numeric.ts';
import type { Mat } from '../server/numeric.ts';
import { InputError } from '../server/errors.ts';
import { isObject, numberValueOf, storedText } from '../server/json_value.ts';
import { toFixedHalfEven } from '../server/rounding.ts';
import { toFloat } from '../server/storage_json.ts';
import * as glb from './quantize_glb.ts';

type Dict = Record<string, unknown>;

export const MAX_CHORD_DEGREES = 6.0;
export const MAX_RADIAL_NORMAL_ERROR_DEGREES = 1.0;

const degrees = (radians: number): number => radians * (180.0 / Math.PI);
const clip = (value: number): number => Math.min(Math.max(value, -1), 1);
const dot3 = (a: Float64Array, i: number, b: Float64Array, j: number): number =>
  ((0 + f64At(a, i) * f64At(b, j)) + f64At(a, i + 1) * f64At(b, j + 1)) + f64At(a, i + 2) * f64At(b, j + 2);
const norm3 = (a: Float64Array, i: number): number => {
  const x = f64At(a, i), y = f64At(a, i + 1), z = f64At(a, i + 2);
  return Math.sqrt((x * x + y * y) + z * z);
};

interface BandQuality { triangles: number; maxChordDegrees: number; maxRadialNormalErrorDegrees: number }

export function cylinderBandQuality(vertices: Float64Array, normalsIn: Float64Array, faces: Float64Array): BandQuality | null {
  if (vertices.length !== normalsIn.length || !vertices.every(Number.isFinite) || !normalsIn.every(Number.isFinite)) {
    throw new InputError('invalid positions or smooth normals');
  }
  const count = vertices.length / 3;
  const normals = new Float64Array(normalsIn.length);
  for (let v = 0; v < count; v += 1) {
    const length = norm3(normalsIn, v * 3);
    if (length < 1e-8) throw new InputError('missing smooth normals');
    for (let k = 0; k < 3; k += 1) normals[v * 3 + k] = f64At(normalsIn, v * 3 + k) / length;
  }
  const low = [Infinity, Infinity, Infinity], high = [-Infinity, -Infinity, -Infinity];
  for (let v = 0; v < count; v += 1) {
    for (let k = 0; k < 3; k += 1) {
      const value = f64At(vertices, v * 3 + k);
      if (value < numAt(low, k)) low[k] = value;
      if (value > numAt(high, k)) high[k] = value;
    }
  }
  const extent = [0, 1, 2].map(k => numAt(high, k) - numAt(low, k));
  let axis = 0;
  for (let k = 1; k < 3; k += 1) if (numAt(extent, k) < numAt(extent, axis)) axis = k;
  const centre = [0, 1, 2].map(k => (numAt(low, k) + numAt(high, k)) / 2);
  const radial = new Float64Array(vertices.length);
  const radii = new Float64Array(count);
  let radius = -Infinity;
  for (let v = 0; v < count; v += 1) {
    for (let k = 0; k < 3; k += 1) radial[v * 3 + k] = k === axis ? 0 : f64At(vertices, v * 3 + k) - numAt(centre, k);
    const length = norm3(radial, v * 3);
    radii[v] = length;
    if (length > radius) radius = length;
  }
  if (!(radius > 0)) throw new InputError('curved reference has no radius');
  const directions = new Float64Array(vertices.length);
  for (let v = 0; v < count; v += 1) {
    const scale = Math.max(f64At(radii, v), 1e-12);
    for (let k = 0; k < 3; k += 1) directions[v * 3 + k] = f64At(radial, v * 3 + k) / scale;
  }
  const outer = new Uint8Array(count);
  for (let v = 0; v < count; v += 1) outer[v] = Math.abs(f64At(radii, v) - radius) <= 0.002 && Math.abs(f64At(normals, v * 3 + axis)) < 0.01 ? 1 : 0;
  const selected: number[] = [];
  const triangles = Math.floor(faces.length / 3);
  for (let t = 0; t < triangles; t += 1) {
    const a = f64At(faces, t * 3), b = f64At(faces, t * 3 + 1), c = f64At(faces, t * 3 + 2);
    if (outer[a] && outer[b] && outer[c]) selected.push(a, b, c);
  }
  if (!selected.length) return null;
  let span = -Infinity;
  for (let t = 0; t < selected.length / 3; t += 1) {
    for (const [a, b] of [[0, 1], [1, 2], [2, 0]] as const) {
      const value = degrees(Math.acos(clip(dot3(directions, numAt(selected, t * 3 + a) * 3, directions, numAt(selected, t * 3 + b) * 3))));
      if (value > span || Number.isNaN(value)) span = value;
    }
  }
  const used = [...new Set(selected)].sort((a, b) => a - b);
  let error = -Infinity;
  for (const v of used) {
    const value = degrees(Math.acos(clip(dot3(directions, v * 3, normals, v * 3))));
    if (value > error || Number.isNaN(value)) error = value;
  }
  return { triangles: selected.length / 3, maxChordDegrees: span, maxRadialNormalErrorDegrees: error };
}

function inverse3(input: Mat): Mat {
  const a = input.map(row => [...row]);
  const inv: Mat = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
  for (let k = 0; k < 3; k += 1) {
    let pivot = k;
    for (let i = k + 1; i < 3; i += 1) if (Math.abs(numAt(at(a, i), k)) > Math.abs(numAt(at(a, pivot), k))) pivot = i;
    const pivotRow = at(a, pivot), pivotInv = at(inv, pivot);
    if (pivotRow[k] === 0) throw new InputError('Singular matrix');
    [a[k], a[pivot]] = [pivotRow, at(a, k)];
    [inv[k], inv[pivot]] = [pivotInv, at(inv, k)];
    const rowK = pivotRow, invK = pivotInv;
    const diagonal = numAt(rowK, k);
    for (let j = 0; j < 3; j += 1) {
      rowK[j] = numAt(rowK, j) / diagonal;
      invK[j] = numAt(invK, j) / diagonal;
    }
    for (let i = 0; i < 3; i += 1) {
      if (i === k) continue;
      const rowI = at(a, i), invI = at(inv, i);
      const factor = numAt(rowI, k);
      if (factor === 0) continue;
      for (let j = 0; j < 3; j += 1) {
        rowI[j] = numAt(rowI, j) - factor * numAt(rowK, j);
        invI[j] = numAt(invI, j) - factor * numAt(invK, j);
      }
    }
  }
  return inv;
}

function rowsTimes(rows: Float64Array, m: Mat): Float64Array {
  const out = new Float64Array(rows.length);
  const row0 = at(m, 0), row1 = at(m, 1), row2 = at(m, 2);
  for (let index = 0; index < rows.length; index += 3) {
    const x = f64At(rows, index), y = f64At(rows, index + 1), z = f64At(rows, index + 2);
    for (let j = 0; j < 3; j += 1) out[index + j] = fma(z, numAt(row2, j), fma(y, numAt(row1, j), x * numAt(row0, j))) + 0;
  }
  return out;
}

export function curvedReferencesIn(file: string): string[] {
  if (!fs.existsSync(file)) return [];
  const doc: unknown = JSON.parse(fs.readFileSync(file, 'utf8'));
  const refs = isObject(doc) ? doc.curvedReferences : undefined;
  if (!Array.isArray(refs) || !refs.every((item): item is string => typeof item === 'string' && item.trim().length > 0)) throw new InputError(`${file}: curvedReferences must be a list of component names`);
  return refs;
}

const escapeRegExp = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export function checkLibraryMeshQuality(target: string, curvedReferences: readonly string[]): Dict {
  if (!curvedReferences.length) throw new InputError('curvedReferences must list at least one component name');
  const patterns = curvedReferences.map(ref => ({ ref, re: new RegExp(`^${escapeRegExp(ref)}(?:_geo_[a-zA-Z0-9]+)?$`) }));
  const matched = new Set<string>(), [document, binary] = glb.readGlb(target), groups = new Map<string, BandQuality[]>();
  for (const node of ((Object.hasOwn(document, 'nodes') ? document.nodes : []) as Dict[])) {
    const name = storedText(isObject(node) && Object.hasOwn(node, 'name') ? node.name : '').replace(/--\d+$/, '');
    const hit = patterns.find(entry => entry.re.test(name));
    if (!hit || !(isObject(node) && Object.hasOwn(node, 'mesh'))) continue;
    matched.add(hit.ref);
    let rows = groups.get(name);
    if (rows === undefined) groups.set(name, rows = []);
    const matrix = glb.nodeMatrix(node), linearInverse = inverse3([0, 1, 2].map(i => [0, 1, 2].map(j => numAt(at(matrix, i), j))));
    const mesh = at(document.meshes as Dict[], numberValueOf(node.mesh));
    for (const primitive of mesh.primitives as Dict[]) {
      const attributes = primitive.attributes as Dict;
      if (!(isObject(attributes) && Object.hasOwn(attributes, 'NORMAL'))) throw new InputError(`${name}: missing smooth normals`);
      const vertices = transformPoints(glb.accessorValues(glb.accessorData(document, binary, numberValueOf(attributes.POSITION))), matrix);
      const normals = rowsTimes(glb.accessorValues(glb.accessorData(document, binary, numberValueOf(attributes.NORMAL))), linearInverse);
      const quality = cylinderBandQuality(vertices, normals, glb.accessorValues(glb.accessorData(document, binary, numberValueOf(primitive.indices))));
      if (quality !== null) rows.push(quality);
    }
  }
  const missing = curvedReferences.filter(ref => !matched.has(ref));
  if (missing.length) throw new InputError(`curved reference ${missing.join(', ')} is missing`);
  const report: Dict = {};
  for (const [name, rows] of groups) {
    if (!rows.length) throw new InputError(`${name}: outer curved band or smooth normals are missing`);
    const chord = rows.reduce((max, row) => Math.max(max, row.maxChordDegrees), -Infinity);
    const normalError = rows.reduce((max, row) => Math.max(max, row.maxRadialNormalErrorDegrees), -Infinity);
    report[name] = { triangles: rows.reduce((sum, row) => sum + row.triangles, 0), maxChordDegrees: toFloat(chord), maxRadialNormalErrorDegrees: toFloat(normalError) };
    if (chord > MAX_CHORD_DEGREES) throw new InputError(`${name}: coarse curved mesh, ${toFixedHalfEven(chord, 3)} degrees exceeds ${MAX_CHORD_DEGREES.toFixed(1)}`);
    if (normalError > MAX_RADIAL_NORMAL_ERROR_DEGREES) throw new InputError(`${name}: flat or incorrect smooth normals, radial error ${toFixedHalfEven(normalError, 3)} degrees`);
  }
  return { ok: true, references: report };
}
