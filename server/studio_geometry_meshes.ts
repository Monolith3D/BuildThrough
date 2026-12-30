import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { geomHash } from '../pipeline/asset_identity.ts';
import { componentObjects } from '../pipeline/project_manifest.ts';
import { readGlb, type GlbScene } from './glb.ts';
import { compareCodePoints, filledText, jsonEquals, manifestParts, show, storedText } from './json_value.ts';
import { foldCase } from './text.ts';
import { roundHalfEven } from './rounding.ts';
import { FileSystemError, InputError } from './errors.ts';
import { commitLock, createTempFile, fileSystemError, makeFolders, pathText, readText, removeFile, replaceFile, resolvePath, writeBytes } from './files.ts';
import { JsonFloat, dumps, parse, parseBytes, toFloat } from './storage_json.ts';
import { add, cross, scale, sub as minus } from './joins/vec.ts';
import { dot, eigh3, fma, mean1d, meanRows, norm, npRound, rowIds, transformPoints, type Mat } from './numeric.ts';
import { at, f64At, got, i32At, must, numAt } from './checked.ts';

type Dict = Record<string, unknown>;
type Vec = number[];
type Bounds = [Vec, Vec];
type StoredNumber = number | JsonFloat;
type Point2 = [number, number];
type Point3 = [number, number, number];

const EPS = 1.0e-9;
const pf = (value: number): StoredNumber => toFloat(value);
const n = (value: StoredNumber): number => (value instanceof JsonFloat ? value.value : value);
const sub = (a: Vec, b: Vec): Vec => a.map((v, i) => v - numAt(b, i));

function boundsOf(values: Float64Array): Bounds {
  const low = [Infinity, Infinity, Infinity], high = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < values.length; i += 3) for (let a = 0; a < 3; a++) {
    const v = values[i + a];
    if (v === undefined) continue;
    if (v < numAt(low, a)) low[a] = v;
    if (v > numAt(high, a)) high[a] = v;
  }
  return [low, high];
}
const boundsJson = (value: Bounds): StoredNumber[][] => value.map(row => row.map(cell => pf(roundHalfEven(cell, 9))));
const allclose = (a: Vec, b: Vec, atol: number, rtol = 1e-5): boolean => a.every((v, i) => {
  const o = numAt(b, i);
  return Math.abs(v - o) <= atol + rtol * Math.abs(o);
});

export class InputSnapshot {
  readonly data: ReadonlyMap<string, Buffer | null>;
  readonly hashes: ReadonlyMap<string, string | null>;
  readonly signature: string;
  constructor(data: Map<string, Buffer | null>, hashes: Map<string, string | null>, signature: string) {
    this.data = data;
    this.hashes = hashes;
    this.signature = signature;
  }
  signatureFor(paths: readonly string[]): string {
    return JSON.stringify(paths.map(item => [resolvePath(item), this.hashes.get(item) ?? null]));
  }
  bytes(item: string): Buffer | null {
    if (!this.data.has(item)) throw new FileSystemError(`input was not captured: ${pathText(item)}`);
    return this.data.get(item) ?? null;
  }
}

function captureInputs(paths: readonly string[], optional: readonly string[] = []): InputSnapshot {
  const optionalSet = new Set(optional);
  const stamp = (item: string): string | null => {
    try {
      const info = fs.statSync(item, { bigint: true });
      return `${info.ino}:${info.size}:${info.mtimeNs}:${info.ctimeNs}`;
    }
    catch (error) {
      if (typeof error === 'object' && error !== null && (error as { code?: unknown }).code === 'ENOENT' && optionalSet.has(item)) return null;
      throw fileSystemError(error, pathText(item));
    }
  };
  for (let attempt = 0; attempt < 3; attempt++) {
    const before = paths.map(stamp);
    let data: Map<string, Buffer | null>, after: (string | null)[];
    try {
      data = new Map(paths.map((item, i) => [item, before[i] !== null ? (() => {
        try {
          return fs.readFileSync(item);
        } catch (e) {
          throw fileSystemError(e, pathText(item));
        }
      })() : null]));
      after = paths.map(stamp);
    } catch (error) {
      if (typeof error === 'object' && error !== null && ((error as { code?: unknown }).code === 'ENOENT' || (error instanceof FileSystemError && error.code === 'ENOENT'))) continue;
      throw error;
    }
    if (before.every((value, i) => value === after[i])) {
      const hashes = new Map<string, string | null>([...data].map(([item, value]) => [item, value !== null ? crypto.createHash('sha256').update(value).digest('hex') : null]));
      return new InputSnapshot(data, hashes, JSON.stringify([...hashes].map(([item, digest]) => [resolvePath(item), digest])));
    }
  }
  throw new FileSystemError('dataset inputs changed during capture, retry the evaluation');
}

export const BBOX_INDEX_FORMAT = 'monolith-studio-bbox-index-v2';
const BUILDER_ROOT = resolvePath(path.join(import.meta.dirname, '..'));
export function indexedSourceName(file: string, root: string = BUILDER_ROOT): string {
  const rel = path.relative(root, resolvePath(file));
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel) ? rel.split(path.sep).join('/') : path.basename(file);
}

export const SCREW_AXIS_MIN_SCORE = 0.9;
const HEXAGON_MIN_SCORE = 0.8;
const FLAT_END_SHARE = 0.02;
const POSITION_STEP = 1 / 65534;
const T_NUT_THICKNESS_RATIO = 0.8;
export const DIRECTIONAL_RADIUS_RATIO = 1.05;
export const DIRECTIONAL_MINIMUM_MM = 0.15;
export const HEAD_END_FRACTION = 0.25;
export const HEAD_RADIUS_RATIO = 1.2;

export interface LocalMesh {
  geomId: string;
  objects: string[];
  nodes: string[];
  vertices: Float64Array;
  faces: Int32Array;
  bounds: Bounds
}
export const normalizedMeshName = (value: string): string => foldCase(value.replace(/--\p{Nd}+(?=\n?$)/u, '')).replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
const posixStem = (value: string): string => {
  const name = value.slice(value.lastIndexOf('/') + 1);
  const d = name.lastIndexOf('.');
  return d > 0 && d < name.length - 1 ? name.slice(0, d) : name;
};
const getOrSet = <K, V>(map: Map<K, V>, key: K, make: () => V): V => {
  let v = map.get(key);
  if (v === undefined) map.set(key, v = make());
  return v;
};
export function meshNodesForObject(scene: GlbScene, objectPath: string): { node: string; geometry: string; matrix: Mat }[] {
  const stem = normalizedMeshName(posixStem(objectPath));
  const matches = scene.nodes.filter(node => node.geometry !== null && normalizedMeshName(node.geometry) === stem).map(node => ({ node: node.name, geometry: node.geometry as string, matrix: node.matrix }));
  if (!matches.length) throw new InputError(`GLB has no geometry node for manifest object ${show(objectPath)}`);
  return matches;
}

const gcd = (a: number, b: number): number => {
  while (b) [a, b] = [b, a % b];
  return a;
};

export function facesOnce(vertices: Float64Array, faces: ArrayLike<number>): Int32Array {
  const keys = rowIds(vertices), count = faces.length / 3, triples = new Int32Array(faces.length);
  for (let face = 0; face < count; face++) triples.set([i32At(keys, numAt(faces, face * 3)), i32At(keys, numAt(faces, face * 3 + 1)), i32At(keys, numAt(faces, face * 3 + 2))].sort((a, b) => a - b), face * 3);
  const group = rowIds(triples), sizes = new Int32Array(count), seen = new Int32Array(count);
  for (const id of group) sizes[id] = i32At(sizes, id) + 1;
  const copies = sizes.reduce(gcd, 0) || 1, kept: number[] = [];
  if (copies < 2) return Int32Array.from(faces);
  group.forEach((id, face) => { if ((seen[id] = i32At(seen, id) + 1) <= i32At(sizes, id) / copies) kept.push(numAt(faces, face * 3), numAt(faces, face * 3 + 1), numAt(faces, face * 3 + 2)); });
  return Int32Array.from(kept);
}

export function objectMesh(scene: GlbScene, objectPath: string): [Float64Array, Int32Array, string[]] {
  const vertexRows: Float64Array[] = [];
  const faceRows: number[] = [];
  const nodes: string[] = [];
  let offset = 0;
  for (const { node, geometry, matrix } of meshNodesForObject(scene, objectPath)) {
    const mesh = scene.geometry.get(geometry);
    if (mesh === undefined) throw new InputError(`GLB geometry ${show(geometry)} is missing`);
    const vertices = transformPoints(mesh.vertices, matrix);
    vertexRows.push(vertices);
    for (const index of mesh.faces) faceRows.push(index + offset);
    offset += vertices.length / 3;
    nodes.push(node);
  }
  const vertices = new Float64Array(offset * 3);
  let pos = 0;
  for (const rows of vertexRows) {
    vertices.set(rows, pos);
    pos += rows.length;
  }
  return [vertices, facesOnce(vertices, faceRows), nodes];
}

export const extentsOf = (bounds: Bounds): Vec => sub(bounds[1], bounds[0]);

export function geometrySanity(entries: Map<string, LocalMesh>): Dict[] {
  if (!entries.size) throw new InputError('geometry keying sanity failed: empty geometry catalog');
  for (const [geomId, { vertices, faces, bounds }] of entries) {
    const count = vertices.length / 3, recomputed = count ? boundsOf(vertices) : null;
    const valid = count > 0 && vertices.length % 3 === 0 && vertices.every(Number.isFinite) && faces.length > 0 && faces.length % 3 === 0
      && faces.every(index => Number.isInteger(index) && index >= 0 && index < count) && [...bounds[0], ...bounds[1]].every(Number.isFinite)
      && recomputed !== null && allclose([...bounds[0], ...bounds[1]], [...recomputed[0], ...recomputed[1]], 1e-6, 0) && extentsOf(bounds).some(v => v > EPS);
    if (!valid) throw new InputError(`geometry keying sanity failed: invalid mesh ${geomId}`);
  }
  return [{ shape: 'mesh-integrity', geometryCount: entries.size, passed: true }];
}

const rangeOf = (values: readonly number[]): [number, number] => values.reduce<[number, number]>(([low, high], v) => [Math.min(low, v), Math.max(high, v)], [Infinity, -Infinity]);

function vertexPoints(vertices: Float64Array): Point3[] {
  const rows: Point3[] = [];
  for (let i = 0; i + 2 < vertices.length; i += 3) rows.push([f64At(vertices, i), f64At(vertices, i + 1), f64At(vertices, i + 2)]);
  return rows;
}

function endReaches(vertices: Float64Array, axis: Vec): { low: number; high: number } | null {
  if (vertices.length < 12 || !vertices.every(Number.isFinite)) return null;
  const along: number[] = [], across: Vec[] = [];
  for (const point of vertexPoints(vertices)) {
    const t = dot(point, axis);
    along.push(t);
    across.push(point.map((v, k) => v - t * numAt(axis, k)));
  }
  const [low, high] = rangeOf(along);
  const length = high - low;
  if (!(length > EPS)) return null;
  const box = boundsOf(Float64Array.from(across.flat()));
  const centre = [0, 1, 2].map(k => (numAt(at(box, 0), k) + numAt(at(box, 1), k)) / 2);
  let lowReach = 0, highReach = 0;
  along.forEach((t, i) => {
    const reach = norm(sub(at(across, i), centre));
    if (t <= low + HEAD_END_FRACTION * length) lowReach = Math.max(lowReach, reach);
    if (t >= high - HEAD_END_FRACTION * length) highReach = Math.max(highReach, reach);
  });
  return { low: lowReach, high: highReach };
}

export function headDirection(vertices: Float64Array, axis: Vec, ratio = HEAD_RADIUS_RATIO, minimumMm = 0): Vec | null {
  const reach = endReaches(vertices, axis);
  if (!reach) return null;
  const wider = Math.max(reach.low, reach.high);
  const narrower = Math.min(reach.low, reach.high);
  if (!(wider > EPS) || wider < ratio * narrower || wider - narrower < minimumMm) return null;
  return reach.high > reach.low ? axis.map(v => v + 0) : axis.map(v => 0 - v);
}
export const trailingEnd = (vertices: Float64Array, axis: Vec): Vec | null => headDirection(vertices, axis, DIRECTIONAL_RADIUS_RATIO, DIRECTIONAL_MINIMUM_MM);
export const leadingRadius = (vertices: Float64Array, axis: Vec): number | null => {
  const r = endReaches(vertices, axis);
  return r ? Math.min(r.low, r.high) : null;
};

export function hullArea(plane: readonly Vec[]): number {
  const ordered = plane.map((point): Point2 => [npRound(numAt(point, 0), 9), npRound(numAt(point, 1), 9)]).sort((a, b) => (a[0] - b[0]) || (a[1] - b[1])).filter((p, i, all) => !i || p[0] !== all[i - 1]?.[0] || p[1] !== all[i - 1]?.[1]);
  if (ordered.length < 3) return 0;
  const half = (rows: Point2[]): Point2[] => {
    const stack: Point2[] = [];
    for (const point of rows) {
      while (stack.length >= 2) {
        const a = at(stack, stack.length - 2), b = at(stack, stack.length - 1);
        if ((b[0] - a[0]) * (point[1] - a[1]) - (b[1] - a[1]) * (point[0] - a[0]) > 1e-12) break;
        stack.pop();
      }
      stack.push(point);
    }
    return stack;
  };
  const hull = [...half(ordered).slice(0, -1), ...half([...ordered].reverse()).slice(0, -1)];
  if (hull.length < 3) return 0;
  let twice = 0;
  for (let i = 0; i < hull.length; i++) {
    const cur = at(hull, i);
    const next = at(hull, (i + 1) % hull.length);
    twice += cur[0] * next[1] - cur[1] * next[0];
  }
  return Math.abs(twice) / 2;
}

const projectPlane = (rows: readonly Vec[], [first, second]: [number, number]): Vec[] => rows.map(row => [numAt(row, first), numAt(row, second)]);
const centered = (rows: readonly Vec[]): Vec[] => {
  const mean = meanRows(rows);
  return rows.map(row => sub(row, mean));
};
const roundnessScore = (plane: readonly Vec[]): number => {
  const r = plane.reduce((most, row) => Math.max(most, norm(row)), 0);
  return r <= EPS ? 0 : hullArea(plane) / (Math.PI * r * r);
};

function moments(points: Point3[], faces?: Int32Array) {
  const centre: Point3 = [0, 0, 0], sums = centre.map(() => [0, 0, 0]);
  let weight = 0;
  function sample(point: Point3, area: number): void {
    weight += area;
    point.forEach((v, i) => {
      centre[i] = numAt(centre, i) + area * v;
      const row = at(sums, i);
      point.forEach((u, j) => { row[j] = numAt(row, j) + area * v * u; });
    });
  }
  if (faces?.length) for (let i = 0; i < faces.length; i += 3) {
    const a = at(points, i32At(faces, i)), b = at(points, i32At(faces, i + 1)), c = at(points, i32At(faces, i + 2));
    const area = norm(cross(minus(b, a), minus(c, a)));
    for (const edge of [add(a, b), add(b, c), add(c, a)]) sample(scale(edge, 0.5), area);
  }
  if (!weight) for (const point of points) sample(point, 1);
  const mean = scale(centre, 1 / weight);
  const { values, vectors } = eigh3(sums.map((row, i) => row.map((v, j) => v / weight - numAt(mean, i) * numAt(mean, j))));
  const [a, b, c] = values as Point3, lower = b - a, upper = c - b;
  const axis = lower > upper ? 0 : 2;
  return { axis, vectors, mean, spread: c - a, gap: Math.max(lower, upper), noise: Math.min(lower, upper) };
}

export function screwAxisCandidate(vertices: Float64Array, faces?: Int32Array): Dict | null {
  if (vertices.length < 12 || !vertices.every(Number.isFinite)) return null;
  const rows = vertexPoints(vertices), scores = CARDINAL_PLANES.map(keep => roundnessScore(centered(projectPlane(rows, keep))));
  let score = Math.max(...scores);
  const axis = scores.indexOf(score);
  let direction = cardinal(axis), along = rows.map(row => numAt(row, axis)), plane = centered(projectPlane(rows, at(CARDINAL_PLANES, axis)));
  const weak = roundHalfEven(score, 6) < SCREW_AXIS_MIN_SCORE;
  const unique = weak || !faces?.length ? [...new Map(rows.map(row => [row.join('|'), row] as const)).values()].sort((a, b) => (a[0] - b[0]) || (a[1] - b[1]) || (a[2] - b[2])) : rows;
  const surface = faces?.length ? moments(rows, faces) : moments(unique);
  const normal = surface.vectors.map(row => numAt(row, surface.axis)) as Point3;
  const alignment = Math.max(...normal.map(Math.abs)), extent = Math.max(...extentsOf(boundsOf(vertices)));
  const tilted = surface.spread > extent ** 2 * POSITION_STEP && surface.gap * (1 - alignment ** 2) > surface.noise;
  const measure = (shifted: Vec[], basis: Mat, candidate: number, prefer = false): void => {
    const columns = at(CARDINAL_PLANES, candidate).map(col => basis.map(row => numAt(row, col)));
    const projected = shifted.map(row => {
      const r0 = numAt(row, 0);
      const r1 = numAt(row, 1);
      const r2 = numAt(row, 2);
      return columns.map(col => fma(r2, numAt(col, 2), fma(r1, numAt(col, 1), r0 * numAt(col, 0))));
    });
    const measured = roundnessScore(projected);
    if (prefer ? measured >= HEXAGON_MIN_SCORE : measured > score) {
      score = measured;
      direction = basis.map(row => numAt(row, candidate));
      along = shifted.map(row => 0 + fma(numAt(row, 2), numAt(direction, 2), fma(numAt(row, 0), numAt(direction, 0), numAt(row, 1) * numAt(direction, 1))));
      plane = projected;
    }
  };
  if (weak) {
    const shifted = centered(unique);
    const spread = [0, 1, 2].map(col => shifted.map(row => numAt(row, col))), covariance = spread.map(a => spread.map(b => a.reduce((sum, v, i) => i ? fma(v, numAt(b, i), sum) : v * numAt(b, i), 0)));
    if (covariance.every(row => row.every(Number.isFinite))) {
      const basis = eigh3(covariance).vectors;
      for (let i = 0; i < 3; i++) measure(shifted, basis, i);
    }
    if (!tilted && faces?.length) for (let i = 0; i < 3; i++) measure(shifted, surface.vectors, i);
  }
  if (tilted && (!weak || norm(cross(direction as Point3, normal)) > POSITION_STEP)) {
    measure(rows.map(row => minus(row, surface.mean)), surface.vectors, surface.axis, true);
  }
  const [low, high] = rangeOf(along);
  if (score <= 0 || high - low <= EPS) return null;
  const middle = (high + low) / 2, radii = plane.map(row => norm(row));
  const lowRadii = radii.filter((_, i) => numAt(along, i) < middle);
  const highRadii = radii.filter((_, i) => numAt(along, i) > middle);
  if (!lowRadii.length || !highRadii.length) return null;
  const sign = mean1d(highRadii) >= mean1d(lowRadii) ? 1 : -1;
  return { local: direction.map(v => pf(roundHalfEven(v * sign, 9) || 0)), score: pf(roundHalfEven(score, 6)) };
}

const CARDINAL_PLANES: [number, number][] = [[1, 2], [0, 2], [0, 1]];
const cardinal = (axis: number): Vec => [0, 1, 2].map(k => k === axis ? 1 : 0);
function facesAcross(rows: readonly Vec[], axis: number, vertices: Float64Array): boolean {
  const plane = projectPlane(rows, at(CARDINAL_PLANES, axis)), along = rows.map(row => numAt(row, axis)), least = FLAT_END_SHARE * hullArea(plane);
  const step = Math.max(...extentsOf(boundsOf(vertices))) * POSITION_STEP;
  return rangeOf(along).every(end => hullArea(plane.filter((_, i) => Math.abs(numAt(along, i) - end) <= step)) > least);
}

function ownDirections(rows: readonly Vec[], axis: number): [Vec, Vec] {
  const [a, b] = at(CARDINAL_PLANES, axis), plane = centered(projectPlane(rows, [a, b])), sum = (i: number, j: number): number => plane.reduce((total, row) => total + numAt(row, i) * numAt(row, j), 0);
  const angle = Math.atan2(2 * sum(0, 1), sum(0, 0) - sum(1, 1)) / 2, turned = (c: number, d: number): Vec => [0, 1, 2].map(k => k === a ? c : k === b ? d : 0);
  return [turned(Math.cos(angle), Math.sin(angle)), turned(-Math.sin(angle), Math.cos(angle))];
}

function nutAxis(rows: readonly Vec[], vertices: Float64Array): Dict | null {
  const extents = extentsOf(boundsOf(vertices)), [axis, next] = [0, 1, 2].sort((a, b) => numAt(extents, a) - numAt(extents, b)) as [number, number, number];
  const thin = numAt(extents, axis), ratio = thin / numAt(extents, next);
  if (!(thin > EPS) || ratio > T_NUT_THICKNESS_RATIO || !facesAcross(rows, axis, vertices)) return null;
  const across = ownDirections(rows, axis), widths = across.map(direction => rangeOf(rows.map(row => dot(row, direction)))).map(([low, high]) => high - low);
  if (widths.some(width => thin > T_NUT_THICKNESS_RATIO * width) || headDirection(vertices, at(across, numAt(widths, 0) >= numAt(widths, 1) ? 0 : 1))) return null;
  return { local: cardinal(axis).map(pf), score: pf(roundHalfEven(1 - ratio, 6)) };
}

function hexAxis(rows: readonly Vec[], vertices: Float64Array): Dict | null {
  const [low, high] = boundsOf(vertices), middle = low.map((v, k) => (v + numAt(high, k)) / 2), moved = rows.map(point => sub(point, middle));
  const scores = CARDINAL_PLANES.map(keep => roundnessScore(projectPlane(moved, keep))), score = Math.max(...scores), axis = scores.indexOf(score);
  return score < HEXAGON_MIN_SCORE || !facesAcross(rows, axis, vertices) ? null : { local: cardinal(axis).map(pf), score: pf(roundHalfEven(score, 6)) };
}

export function partAxis(vertices: Float64Array, faces?: Int32Array): Dict | null {
  const round = screwAxisCandidate(vertices, faces);
  const score = round === null ? 0 : n(round.score as StoredNumber), rows = vertexPoints(vertices);
  if (round === null || score >= SCREW_AXIS_MIN_SCORE) return round;
  return nutAxis(rows, vertices) ?? hexAxis(rows, vertices) ?? (score >= HEXAGON_MIN_SCORE ? round : null);
}

export const componentBaseName = (name: unknown): string => filledText(name).split('__geo_')[0] ?? '';
export const MEMBER_CACHE_NAME = 'generated_members.glb';
export const memberCachePath = (derivedDir: string): string => path.join(derivedDir, MEMBER_CACHE_NAME);
export interface GeometryCatalog {
  entries: Map<string, LocalMesh>;
  parts: Dict[];
  sourceHash: string;
  sanity: Dict[]
}

export function loadGeometryCatalog(manifestPath: string, glbPath: string, cachePath: string, membersPath: string | null = 'beside', inputs: InputSnapshot | null = null, installedGlbPath = glbPath): GeometryCatalog {
  const members = membersPath === 'beside' ? memberCachePath(path.join(path.dirname(glbPath), 'derived')) : membersPath;
  const optional = members !== null ? [members] : [];
  const captured = inputs ?? captureInputs([glbPath, manifestPath, ...optional], optional);
  const manifest = parseBytes(captured.bytes(manifestPath) as Buffer);
  const parts = manifestParts(manifest), objects = componentObjects(manifest);
  const sourceHash = must(captured.hashes.get(glbPath), 'the GLB hash');
  const scene = readGlb(captured.bytes(glbPath) as Buffer);
  const memberBytes = members !== null ? captured.bytes(members) : null;
  const memberScene = memberBytes !== null ? readGlb(memberBytes) : null;
  const membersHash = memberScene !== null ? must(captured.hashes.get(members as string), 'the member cache hash') : null;
  const memberStems = memberScene !== null ? new Set(memberScene.nodes.filter(node => node.geometry !== null).map(node => normalizedMeshName(node.geometry as string))) : new Set<string>();
  const meshFor = (objectPath: string): [Float64Array, Int32Array, string[]] =>
    objectMesh(memberScene !== null && memberStems.has(normalizedMeshName(posixStem(objectPath))) ? memberScene : scene, objectPath);
  const objectsByGeom = new Map<string, Set<string>>();
  for (const part of parts) {
    const geomId = filledText(part.geomId), objectPath = objects.get(filledText(part.comp));
    if (!geomId || !objectPath) throw new InputError(`manifest part lacks geomId/obj: ${storedText(part.occId)}`);
    getOrSet(objectsByGeom, geomId, () => new Set()).add(objectPath);
  }
  const objectCache = new Map<string, [Float64Array, Int32Array, string[]]>();
  const entries = new Map<string, LocalMesh>();
  const cacheEntries: Dict = {};
  const aliasIdentity = (points: Float64Array, triangles: Int32Array): string => geomHash(points.map(v => v / 10), triangles);
  for (const geomId of [...objectsByGeom.keys()].sort(compareCodePoints)) {
    const objectPaths = [...got(objectsByGeom, geomId)].sort(compareCodePoints);
    const candidates = objectPaths.map(objectPath => [objectPath, ...getOrSet(objectCache, objectPath, () => meshFor(objectPath))] as const);
    const [chosenPath, vertices, faces, nodes] = at(candidates, 0);
    const chosenBounds = boundsOf(vertices);
    const chosenIdentity = candidates.length > 1 ? aliasIdentity(vertices, faces) : null;
    for (const [alias, aliasVertices, aliasFaces] of candidates.slice(1)) {
      if (aliasIdentity(aliasVertices, aliasFaces) !== chosenIdentity) throw new InputError(`geomId ${geomId} maps non-equivalent objects ${show(chosenPath)} and ${show(alias)}`);
    }
    const mesh: LocalMesh = { geomId, objects: objectPaths, nodes, vertices, faces, bounds: chosenBounds };
    entries.set(geomId, mesh);
    cacheEntries[geomId] = { objects: [...mesh.objects], nodes: [...mesh.nodes], bounds: boundsJson(mesh.bounds), extentsMm: extentsOf(mesh.bounds).map(v => pf(roundHalfEven(v, 9))), vertices: mesh.vertices.length / 3, triangles: mesh.faces.length / 3 };
  }
  const sanity = geometrySanity(entries);
  const cacheDocument: Dict = {
    format: BBOX_INDEX_FORMAT, source: indexedSourceName(installedGlbPath), sourceSha256: sourceHash,
    ...(membersHash ? { members: indexedSourceName(members as string), membersSha256: membersHash } : {}),
    keying: 'manifest geomId/obj -> normalized GLB geometry nodes' + (membersHash ? " (generated members -> the member cache's nodes)" : ''),
    geometryCount: entries.size, sanityChecks: sanity, geometries: cacheEntries,
  };
  let current: unknown = null;
  if (fs.existsSync(cachePath)) {
    try {
      current = parse(readText(cachePath));
    } catch (error) {
      if (!(error instanceof FileSystemError) && !(error instanceof InputError)) throw error;
    }
  }
  if (!jsonEquals(current, cacheDocument)) {
    const directory = path.dirname(cachePath);
    makeFolders(directory);
    let temporary: string | null = null;
    try {
      const staged = temporary = createTempFile(directory, path.basename(cachePath) + '.', '.tmp');
      writeBytes(staged, Buffer.from(dumps(cacheDocument, { indent: 2, ensureAscii: false }) + '\n', 'utf8'));
      commitLock(cachePath, () => catalogHooks.replace(staged, cachePath));
    } finally { if (temporary !== null) removeFile(temporary, true); }
  }
  return { entries, parts, sourceHash, sanity };
}

export const BBOX_INDEX_ENV = 'MONOLITH_STUDIO_BBOX_INDEX_DIR';
export function bboxIndexPath(derivedDir: string, env: NodeJS.ProcessEnv = process.env): string {
  const configured = String(env[BBOX_INDEX_ENV] ?? '').trim();
  return configured ? path.join(configured, path.basename(path.dirname(path.resolve(derivedDir))), 'bbox_index.json') : path.join(derivedDir, 'bbox_index.json');
}
export const catalogHooks = { bboxIndexPath: (derivedDir: string): string => bboxIndexPath(derivedDir), replace: (source: string, target: string): void => replaceFile(source, target) };
