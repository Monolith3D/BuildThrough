import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { at, f64At, got, numAt } from '../server/checked.ts';
import { transformPoints, type Mat } from '../server/numeric.ts';
import { InputError, MissingKeyError } from '../server/errors.ts';
import { sha256File } from '../server/files.ts';
import { compareCodePoints, isObject, jsonEquals, manifestParts, numberValueOf, storedText } from '../server/json_value.ts';
import { dumps, isNumber, objectKeys, parseBytes, toFloat } from '../server/storage_json.ts';
import { folderName } from '../server/project_files.ts';
import * as placement from './placement.ts';
import { changedAppearances, componentKey, geometrySignature, glbLibrary, ownVal, type Library } from './source_meshes.ts';

export { componentKey, geometrySignature, glbLibrary, objLibrary, readGlb, faceAppearances, type LibMesh, type Library } from './source_meshes.ts';
export { sha256File as sha256 };

type Dict = Record<string, unknown>;
export const VERSION = 1;
export const CONTRACT_FILE = folderName('sourceContract');
export const REPORT_FILE = folderName('sourceFidelity');
export const BOUNDS_MM = 0.01, MATRIX_EPS = 1e-9;
const CENTER_MM = 0.005, METADATA_MM = 0.0001;

export interface NamedComponent { comp: string; base: string; tags: string[] }

export const shortTag = (text: string): string => crypto.createHash('sha256').update(text, 'utf8').digest('hex').slice(0, 12);
export const matrix = (value: unknown): Mat => placement.rigidMatrix(value);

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
    const paths = records.map(r => storedText(isObject(r) ? r.path || '' : ''));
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
      if (isObject(intake)) for (const reason of changedAppearances(comp, intake.appearances, meshes)) failures.push({ component: comp, reason });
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
      failures.push({ path: row.path ?? null, reason: 'manifest geometry identity mismatch' });
    }
  }
  report.failure_count = failures.length;
  report.ok = !failures.length;
  return report;
}

export function requirePass(report: Dict): void {
  if (!report.ok) throw new InputError(`source fidelity failed (${storedText(report.failure_count)}): ${dumps((report.failures as unknown[]).slice(0, 5), { ensureAscii: false })}`);
}
