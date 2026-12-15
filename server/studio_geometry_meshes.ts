import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { geomHash } from '../pipeline/asset_identity.ts';
import { componentObjects, objectPathFor } from '../pipeline/project_manifest.ts';
import { readGlb, type GlbScene } from './glb.ts';
import { compareCodePoints, filledText, isObject, jsonEquals, show, storedText } from './json_value.ts';
import { foldCase } from './text.ts';
import { roundHalfEven } from './rounding.ts';
import { FileSystemError, InputError } from './errors.ts';
import { commitLock, createTempFile, fileSystemError, makeFolders, pathText, readText, removeFile, replaceFile, resolvePath, writeBytes } from './files.ts';
import { JsonFloat, dumps, parse, parseBytes, toFloat } from './storage_json.ts';
import { dot, eigh3, fma, matmul, matvec, mean1d, meanRows, norm, npRound, transformPoints, type Mat } from './numeric.ts';
import { at, f64At, got, must, numAt } from './checked.ts';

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

const FASTENER_COMPONENT_RE = /SHCS|BHCS|FHCS|ULP|set[\t\n\x0b\x0c\r _-]*screw|grub[\t\n\x0b\x0c\r _-]*screw|threaded[\t\n\x0b\x0c\r _-]*(?:heat[\t\n\x0b\x0c\r _-]*set[\t\n\x0b\x0c\r _-]*)?insert|heat[\t\n\x0b\x0c\r _-]*set[\t\n\x0b\x0c\r _-]*insert/iu;
const T_NUT_COMPONENT_RE = /(?<![a-z0-9])t[\t\n\x0b\x0c\r _-]?nut(?![a-z])/iu;
const BORE_SEATED_COMPONENT_RE = /spacer|standoff|smooth[\t\n\x0b\x0c\r _-]*pin|idler[\t\n\x0b\x0c\r _-]*pin|dowel|(?<![a-z0-9])D[0-9]+(?:\.[0-9]+)?x[0-9]+(?:\.[0-9]+)?(?:mm)?[\t\n\x0b\x0c\r _-]*pin(?![a-z])/iu;
const DIRECTIONAL_COMPONENT_RE = /threaded[\t\n\x0b\x0c\r _-]*(?:heat[\t\n\x0b\x0c\r _-]*set[\t\n\x0b\x0c\r _-]*)?insert|heat[\t\n\x0b\x0c\r _-]*set[\t\n\x0b\x0c\r _-]*insert|bearing|bushing|(?<![a-z0-9])F[0-9]{3,4}(?![0-9])/iu;
export const SCREW_AXIS_MIN_SCORE = 0.9;
export const T_NUT_THICKNESS_RATIO = 0.8;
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
const manifestContainer = (doc: unknown): Dict | null => {
  if (isObject(doc) && Array.isArray(doc.parts)) return doc;
  for (const v of isObject(doc) ? Object.values(doc) : []) if (isObject(v) && Array.isArray(v.parts)) return v;
  return null;
};

export function manifestParts(document: unknown): Dict[] {
  const f = manifestContainer(document);
  if (!f) throw new InputError('manifest has no parts list');
  return f.parts as Dict[];
}
export const manifestObjects = (document: unknown): Map<string, string> => {
  const f = manifestContainer(document);
  return f ? componentObjects(f) : new Map<string, string>();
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
  const vertexKey = new Map<string, number>(), keys = new Int32Array(offset);
  for (let i = 0; i < offset; i++) keys[i] = getOrSet(vertexKey, `${vertices[i * 3]}|${vertices[i * 3 + 1]}|${vertices[i * 3 + 2]}`, () => vertexKey.size);
  const faceCount = faceRows.length / 3;
  const groups = new Map<string, number[]>();
  const faceGroup: number[][] = [];
  for (let face = 0; face < faceCount; face++) {
    const triple = [keys[numAt(faceRows, face * 3)], keys[numAt(faceRows, face * 3 + 1)], keys[numAt(faceRows, face * 3 + 2)]].sort((a, b) => Number(a) - Number(b));
    const group = getOrSet(groups, triple.join(','), () => []);
    group.push(face);
    faceGroup.push(group);
  }
  let copies = 0;
  for (const group of groups.values()) copies = gcd(copies, group.length);
  if (!groups.size) copies = 1;
  let faces = Int32Array.from(faceRows);
  if (copies > 1) {
    const retained = faceGroup.flatMap((group, face) => (group.indexOf(face) < group.length / copies ? [face] : []));
    faces = new Int32Array(retained.length * 3);
    retained.forEach((face, i) => {
      faces[i * 3] = numAt(faceRows, face * 3);
      faces[i * 3 + 1] = numAt(faceRows, face * 3 + 1);
      faces[i * 3 + 2] = numAt(faceRows, face * 3 + 2);
    });
  }
  return [vertices, faces, nodes];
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

export const isBoreSeatedComponent = (name: unknown): boolean => BORE_SEATED_COMPONENT_RE.test(filledText(name));
export const isTNutComponent = (name: unknown): boolean => T_NUT_COMPONENT_RE.test(filledText(name));
export const isFastenerComponent = (name: unknown): boolean => FASTENER_COMPONENT_RE.test(filledText(name)) || isTNutComponent(name) || isBoreSeatedComponent(name);
export const isDirectionalComponent = (name: unknown): boolean => DIRECTIONAL_COMPONENT_RE.test(filledText(name));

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
  const low = Math.min(...along);
  const high = Math.max(...along);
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
  const seen = new Map<string, Point2>();
  for (const point of plane) {
    const r: Point2 = [npRound(numAt(point, 0), 9), npRound(numAt(point, 1), 9)];
    seen.set(`${r[0]}|${r[1]}`, r);
  }
  const unique = [...seen.values()];
  if (unique.length < 3) return 0;
  const ordered = unique.sort((a, b) => (a[0] - b[0]) || (a[1] - b[1]));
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
  const r = Math.max(...plane.map(row => norm(row)));
  return r <= EPS ? 0 : hullArea(plane) / (Math.PI * r * r);
};

export function screwAxisCandidate(vertices: Float64Array): Dict | null {
  if (vertices.length < 12 || !vertices.every(Number.isFinite)) return null;
  const rows = vertexPoints(vertices);
  const others: [number, number][] = [[1, 2], [0, 2], [0, 1]];
  const scores = others.map(keep => roundnessScore(centered(projectPlane(rows, keep))));
  let axis = 0;
  for (let i = 1; i < 3; i++) if (numAt(scores, i) > numAt(scores, axis)) axis = i;
  let score = numAt(scores, axis), direction: Vec = [0, 0, 0];
  direction[axis] = 1;
  let along = rows.map(row => numAt(row, axis));
  let plane = centered(projectPlane(rows, at(others, axis)));
  if (roundHalfEven(score, 6) < SCREW_AXIS_MIN_SCORE) {
    const unique = [...new Map(rows.map(row => [row.join('|'), row] as const)).values()].sort((a, b) => (a[0] - b[0]) || (a[1] - b[1]) || (a[2] - b[2]));
    const shifted = centered(unique);
    const covariance = matmul([0, 1, 2].map(col => shifted.map(row => numAt(row, col))), shifted);
    if (covariance.every(row => row.every(Number.isFinite))) {
      const basis = eigh3(covariance).vectors;
      for (let candidate = 0; candidate < 3; candidate++) {
        const columns = at(others, candidate).map(col => basis.map(row => numAt(row, col)));
        const projected = shifted.map(row => {
          const r0 = numAt(row, 0);
          const r1 = numAt(row, 1);
          const r2 = numAt(row, 2);
          return columns.map(col => fma(r2, numAt(col, 2), fma(r1, numAt(col, 1), r0 * numAt(col, 0))));
        });
        const measured = roundnessScore(projected);
        if (measured > score) {
          score = measured;
          direction = basis.map(row => numAt(row, candidate));
          along = shifted.map(row => numAt(matvec([row], direction), 0));
          plane = projected;
        }
      }
    }
  }
  if (score <= 0) return null;
  const high = Math.max(...along), low = Math.min(...along);
  if (high - low <= EPS) return null;
  const middle = (high + low) / 2, radii = plane.map(row => norm(row));
  const lowRadii = radii.filter((_, i) => numAt(along, i) < middle);
  const highRadii = radii.filter((_, i) => numAt(along, i) > middle);
  if (!lowRadii.length || !highRadii.length) return null;
  const sign = mean1d(highRadii) >= mean1d(lowRadii) ? 1 : -1;
  return {
    local: direction.map(v => {
      const r = roundHalfEven(v * sign, 9);
      return pf(r === 0 ? 0 : r);
    }), score: pf(roundHalfEven(score, 6))
  };
}

export function tNutAxisCandidate(vertices: Float64Array): Dict | null {
  if (vertices.length < 12 || !vertices.every(Number.isFinite)) return null;
  const extents = extentsOf(boundsOf(vertices));
  const order = [0, 1, 2].sort((a, b) => numAt(extents, a) - numAt(extents, b));
  const thin = numAt(extents, at(order, 0)), next = numAt(extents, at(order, 1));
  if (!(thin > EPS) || thin > T_NUT_THICKNESS_RATIO * next) return null;
  return { local: [0, 1, 2].map(axis => pf(axis === at(order, 0) ? 1 : 0)), score: pf(roundHalfEven(1 - thin / next, 6)) };
}

export function screwAxisEntry(names: Iterable<unknown>, vertices: Float64Array): Dict | null {
  const listed = [...names];
  if (listed.some(name => FASTENER_COMPONENT_RE.test(filledText(name)) || isBoreSeatedComponent(name))) {
    const candidate = screwAxisCandidate(vertices);
    return candidate !== null && n(candidate.score as StoredNumber) >= SCREW_AXIS_MIN_SCORE ? candidate : null;
  }
  return listed.some(isTNutComponent) ? tNutAxisCandidate(vertices) : null;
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

function withoutLegacyScrewAxes(document: unknown): unknown {
  if (!isObject(document) || !isObject(document.geometries)) return document;
  return {
    ...document, geometries: Object.fromEntries(Object.entries(document.geometries).map(([id, entry]) => {
      if (!isObject(entry) || !Object.hasOwn(entry, 'screwAxis')) return [id, entry];
      const { screwAxis: _, ...rest } = entry;
      return [id, rest];
    }))
  };
}

export function loadGeometryCatalog(manifestPath: string, glbPath: string, cachePath: string, membersPath: string | null = 'beside', inputs: InputSnapshot | null = null, installedGlbPath = glbPath): GeometryCatalog {
  const members = membersPath === 'beside' ? memberCachePath(path.join(path.dirname(glbPath), 'derived')) : membersPath;
  const optional = members !== null ? [members] : [];
  const captured = inputs ?? captureInputs([glbPath, manifestPath, ...optional], optional);
  const manifest = parseBytes(captured.bytes(manifestPath) as Buffer);
  const parts = manifestParts(manifest);
  const objects = manifestObjects(manifest);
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
    const fields: Dict = isObject(part) ? part : {};
    const geomId = filledText(fields.geomId);
    const objectPath = objectPathFor(part, objects);
    if (!geomId || !objectPath) throw new InputError(`manifest part lacks geomId/obj: ${storedText(fields.occId)}`);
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
  if (!jsonEquals(withoutLegacyScrewAxes(current), cacheDocument)) {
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
