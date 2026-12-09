import fs from 'node:fs';
import path from 'node:path';
import { geomHash } from '../pipeline/asset_identity.ts';
import { componentObjects, objectPathFor } from '../pipeline/project_manifest.ts';
import { readGlb } from './glb.ts';
import type { GlbScene } from './glb.ts';
import { captureInputs } from './studio_input_snapshot.ts';
import type { InputSnapshot } from './studio_input_snapshot.ts';
import { compareCodePoints, filledText, isObject, jsonEquals, show, storedText } from './json_value.ts';
import { foldCase } from './text.ts';
import { roundHalfEven } from './rounding.ts';
import { FileSystemError, InputError } from './errors.ts';
import { commitLock, createTempFile, makeFolders, readText, removeFile, replaceFile, resolvePath, writeBytes } from './files.ts';
import { dumps, objectKeys, parse, parseBytes } from './storage_json.ts';
import { dot, eigh3, fma, matmul, matvec, mean1d, meanRows, norm, npRound, transformPoints } from './numeric.ts';
import type { Mat } from './numeric.ts';
import { at, got, must, numAt } from './checked.ts';
import { EPS, pf, n, outOfRange, sub, boundsOf, boundsJson, allclose } from './studio_geometry_base.ts';
import type { Dict, Vec, Bounds, StoredNumber } from './studio_geometry_base.ts';

export const BBOX_INDEX_FORMAT = 'monolith-studio-bbox-index-v2';
const BUILDER_ROOT = resolvePath(path.join(import.meta.dirname, '..'));

export function indexedSourceName(file: string, root: string = BUILDER_ROOT): string {
  const relative = path.relative(root, resolvePath(file));
  const inside = relative !== '' && !relative.startsWith('..') && !path.isAbsolute(relative);
  return inside ? relative.split(path.sep).join('/') : path.basename(file);
}
const FASTENER_COMPONENT_RE = /SHCS|BHCS|FHCS|ULP|set[\t\n\x0b\x0c\r _-]*screw|grub[\t\n\x0b\x0c\r _-]*screw|threaded[\t\n\x0b\x0c\r _-]*(?:heat[\t\n\x0b\x0c\r _-]*set[\t\n\x0b\x0c\r _-]*)?insert|heat[\t\n\x0b\x0c\r _-]*set[\t\n\x0b\x0c\r _-]*insert/iu;
const T_NUT_COMPONENT_RE = /(?<![a-z0-9])t[\t\n\x0b\x0c\r _-]?nut(?![a-z])/iu;
const BORE_SEATED_COMPONENT_RE = /spacer|standoff|smooth[\t\n\x0b\x0c\r _-]*pin|idler[\t\n\x0b\x0c\r _-]*pin|dowel|(?<![a-z0-9])D[0-9]+(?:\.[0-9]+)?x[0-9]+(?:\.[0-9]+)?(?:mm)?[\t\n\x0b\x0c\r _-]*pin(?![a-z])/iu;
export const SCREW_AXIS_MIN_SCORE = 0.9;
export const T_NUT_THICKNESS_RATIO = 0.8;

export interface LocalMesh {
  geomId: string;
  objects: string[];
  nodes: string[];
  vertices: Float64Array;
  faces: Int32Array;
  bounds: Bounds;
}

export function normalizedMeshName(value: string): string {
  const trimmed = value.replace(/--\p{Nd}+(?=\n?$)/u, '');
  return foldCase(trimmed).replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
}

function posixStem(value: string): string {
  const name = value.slice(value.lastIndexOf('/') + 1);
  const dot = name.lastIndexOf('.');
  return dot > 0 && dot < name.length - 1 ? name.slice(0, dot) : name;
}

export function manifestParts(document: unknown): Dict[] {
  if (isObject(document) && Array.isArray(document.parts)) return document.parts as Dict[];
  for (const value of isObject(document) ? Object.values(document) : []) {
    if (isObject(value) && Array.isArray(value.parts)) return value.parts as Dict[];
  }
  throw new InputError('manifest has no parts list');
}

export function manifestObjects(document: unknown): Map<string, string> {
  if (isObject(document) && Array.isArray(document.parts)) return componentObjects(document);
  for (const value of isObject(document) ? Object.values(document) : []) {
    if (isObject(value) && Array.isArray(value.parts)) return componentObjects(value);
  }
  return new Map();
}

export function meshNodesForObject(scene: GlbScene, objectPath: string): { node: string; geometry: string; matrix: Mat }[] {
  const stem = normalizedMeshName(posixStem(objectPath));
  const matches = scene.nodes
    .filter(node => node.geometry !== null && normalizedMeshName(node.geometry) === stem)
    .map(node => ({ node: node.name, geometry: node.geometry as string, matrix: node.matrix }));
  if (!matches.length) throw new InputError(`GLB has no geometry node for manifest object ${show(objectPath)}`);
  return matches;
}

function ascendingKeys(a: number | undefined, b: number | undefined): number {
  return Number(a) - Number(b);
}

function gcd(a: number, b: number): number {
  while (b) [a, b] = [b, a % b];
  return a;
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
  let at = 0;
  for (const rows of vertexRows) {
    vertices.set(rows, at);
    at += rows.length;
  }
  const vertexKey = new Map<string, number>();
  const keys = new Int32Array(offset);
  for (let index = 0; index < offset; index += 1) {
    const text = `${vertices[index * 3]}|${vertices[index * 3 + 1]}|${vertices[index * 3 + 2]}`;
    let key = vertexKey.get(text);
    if (key === undefined) {
      key = vertexKey.size;
      vertexKey.set(text, key);
    }
    keys[index] = key;
  }
  const faceCount = faceRows.length / 3;
  const groups = new Map<string, number[]>();
  const faceGroup: number[][] = [];
  for (let face = 0; face < faceCount; face += 1) {
    const i0 = faceRows[face * 3], i1 = faceRows[face * 3 + 1], i2 = faceRows[face * 3 + 2];
    if (i0 === undefined || i1 === undefined || i2 === undefined) return outOfRange(face * 3 + 2, faceRows.length);
    const triple = [keys[i0], keys[i1], keys[i2]].sort(ascendingKeys);
    const text = triple.join(',');
    let group = groups.get(text);
    if (group === undefined) {
      group = [];
      groups.set(text, group);
    }
    group.push(face);
    faceGroup.push(group);
  }
  let copies = 0;
  for (const group of groups.values()) copies = gcd(copies, group.length);
  if (!groups.size) copies = 1;
  let faces = Int32Array.from(faceRows);
  if (copies > 1) {
    const retained: number[] = [];
    for (const [face, group] of faceGroup.entries()) {
      if (group.indexOf(face) < group.length / copies) retained.push(face);
    }
    faces = new Int32Array(retained.length * 3);
    retained.forEach((face, index) => faces.set(faceRows.slice(face * 3, face * 3 + 3), index * 3));
  }
  return [vertices, faces, nodes];
}

export function extentsOf(bounds: Bounds): Vec {
  return sub(bounds[1], bounds[0]);
}

export function geometrySanity(entries: Map<string, LocalMesh>): Dict[] {
  if (!entries.size) throw new InputError('geometry keying sanity failed: empty geometry catalog');
  for (const [geomId, mesh] of entries) {
    const { vertices, faces, bounds } = mesh;
    const count = vertices.length / 3;
    const recomputed = count ? boundsOf(vertices) : null;
    const valid = count > 0 && vertices.length % 3 === 0 && vertices.every(Number.isFinite) && faces.length > 0 && faces.length % 3 === 0
      && faces.every(index => Number.isInteger(index) && index >= 0 && index < count)
      && [...bounds[0], ...bounds[1]].every(Number.isFinite)
      && recomputed !== null && allclose([...bounds[0], ...bounds[1]], [...recomputed[0], ...recomputed[1]], 1.0e-6, 0)
      && extentsOf(bounds).some(value => value > EPS);
    if (!valid) throw new InputError(`geometry keying sanity failed: invalid mesh ${geomId}`);
  }
  return [{ shape: 'mesh-integrity', geometryCount: entries.size, passed: true }];
}

export function isFastenerComponent(name: unknown): boolean {
  return FASTENER_COMPONENT_RE.test(filledText(name)) || isTNutComponent(name) || isBoreSeatedComponent(name);
}

export function isBoreSeatedComponent(name: unknown): boolean {
  return BORE_SEATED_COMPONENT_RE.test(filledText(name));
}

export function isTNutComponent(name: unknown): boolean {
  return T_NUT_COMPONENT_RE.test(filledText(name));
}

export function headDirection(vertices: Float64Array, axis: Vec, ratio = HEAD_RADIUS_RATIO, minimumMm = 0): Vec | null {
  const reach = endReaches(vertices, axis);
  if (!reach) return null;
  const wider = Math.max(reach.low, reach.high), narrower = Math.min(reach.low, reach.high);
  if (!(wider > EPS) || wider < ratio * narrower || wider - narrower < minimumMm) return null;
  return reach.high > reach.low ? axis.map(value => value + 0) : axis.map(value => 0 - value);
}

function endReaches(vertices: Float64Array, axis: Vec): { low: number; high: number } | null {
  if (vertices.length < 12 || !vertices.every(Number.isFinite)) return null;
  const count = vertices.length / 3;
  const along: number[] = [], across: Vec[] = [];
  for (let index = 0; index < count; index += 1) {
    const point = [f64(vertices, index * 3), f64(vertices, index * 3 + 1), f64(vertices, index * 3 + 2)];
    const t = dot(point, axis);
    along.push(t);
    across.push(point.map((value, k) => value - t * numAt(axis, k)));
  }
  const low = Math.min(...along), high = Math.max(...along), length = high - low;
  if (!(length > EPS)) return null;
  const box = boundsOf(Float64Array.from(across.flat()));
  const centre = [0, 1, 2].map(k => (numAt(at(box, 0), k) + numAt(at(box, 1), k)) / 2);
  let lowReach = 0, highReach = 0;
  along.forEach((t, index) => {
    const reach = norm(sub(at(across, index), centre));
    if (t <= low + HEAD_END_FRACTION * length) lowReach = Math.max(lowReach, reach);
    if (t >= high - HEAD_END_FRACTION * length) highReach = Math.max(highReach, reach);
  });
  return { low: lowReach, high: highReach };
}

const DIRECTIONAL_COMPONENT_RE = /threaded[\t\n\x0b\x0c\r _-]*(?:heat[\t\n\x0b\x0c\r _-]*set[\t\n\x0b\x0c\r _-]*)?insert|heat[\t\n\x0b\x0c\r _-]*set[\t\n\x0b\x0c\r _-]*insert|bearing|bushing|(?<![a-z0-9])F[0-9]{3,4}(?![0-9])/iu;
export const DIRECTIONAL_RADIUS_RATIO = 1.05;
export const DIRECTIONAL_MINIMUM_MM = 0.15;
export function isDirectionalComponent(name: unknown): boolean {
  return DIRECTIONAL_COMPONENT_RE.test(filledText(name));
}
export function trailingEnd(vertices: Float64Array, axis: Vec): Vec | null {
  return headDirection(vertices, axis, DIRECTIONAL_RADIUS_RATIO, DIRECTIONAL_MINIMUM_MM);
}
export function leadingRadius(vertices: Float64Array, axis: Vec): number | null {
  const reach = endReaches(vertices, axis);
  return reach ? Math.min(reach.low, reach.high) : null;
}

export const HEAD_END_FRACTION = 0.25;
export const HEAD_RADIUS_RATIO = 1.2;

function f64(values: Float64Array, index: number): number {
  return values[index] ?? outOfRange(index, values.length);
}

type Point2 = [number, number];
type Point3 = [number, number, number];

export function hullArea(plane: readonly Vec[]): number {
  const seen = new Map<string, Point2>();
  for (const point of plane) {
    const px = point[0], py = point[1];
    if (px === undefined || py === undefined) return outOfRange(1, point.length);
    const rounded: Point2 = [npRound(px, 9), npRound(py, 9)];
    seen.set(`${rounded[0]}|${rounded[1]}`, rounded);
  }
  const unique = [...seen.values()];
  if (unique.length < 3) return 0.0;
  const ordered = unique.sort((a, b) => (a[0] - b[0]) || (a[1] - b[1]));
  const half = (rows: Point2[]): Point2[] => {
    const stack: Point2[] = [];
    for (const point of rows) {
      while (stack.length >= 2) {
        const first = stack[stack.length - 2], second = stack[stack.length - 1];
        if (first === undefined || second === undefined) return outOfRange(stack.length - 2, stack.length);
        const turn = (second[0] - first[0]) * (point[1] - first[1])
          - (second[1] - first[1]) * (point[0] - first[0]);
        if (turn > 1.0e-12) break;
        stack.pop();
      }
      stack.push(point);
    }
    return stack;
  };
  const hull = [...half(ordered).slice(0, -1), ...half([...ordered].reverse()).slice(0, -1)];
  if (hull.length < 3) return 0.0;
  const x = hull.map(point => point[0]), y = hull.map(point => point[1]);
  const rollY = [...y.slice(1), numAt(y, 0)], rollX = [...x.slice(1), numAt(x, 0)];
  return Math.abs(dot(x, rollY) - dot(y, rollX)) / 2.0;
}

function projectPlane(rows: readonly Vec[], keep: [number, number]): Vec[] {
  const first = keep[0], second = keep[1];
  return rows.map(row => {
    const a = row[first], b = row[second];
    if (a === undefined || b === undefined) return outOfRange(Math.max(first, second), row.length);
    return [a, b];
  });
}

function centered(rows: readonly Vec[]): Vec[] {
  const mean = meanRows(rows);
  return rows.map(row => sub(row, mean));
}

function rowNorms(rows: readonly Vec[]): number[] {
  return rows.map(row => norm(row));
}

function roundnessScore(plane: readonly Vec[]): number {
  const radius = Math.max(...rowNorms(plane));
  return radius <= EPS ? 0.0 : hullArea(plane) / (Math.PI * radius * radius);
}

export function screwAxisCandidate(vertices: Float64Array): Dict | null {
  const count = vertices.length / 3;
  if (count < 4 || !vertices.every(Number.isFinite)) return null;
  const rows: Point3[] = [];
  for (let index = 0; index < count; index += 1) {
    const x = vertices[index * 3], y = vertices[index * 3 + 1], z = vertices[index * 3 + 2];
    if (x === undefined || y === undefined || z === undefined) return outOfRange(index * 3 + 2, vertices.length);
    rows.push([x, y, z]);
  }

  const others: [number, number][] = [[1, 2], [0, 2], [0, 1]];
  const scores = others.map(keep => roundnessScore(centered(projectPlane(rows, keep))));
  let axis = 0;
  for (let index = 1; index < 3; index += 1) if (numAt(scores, index) > numAt(scores, axis)) axis = index;
  let score = numAt(scores, axis);
  let direction: Vec = [0, 0, 0];
  direction[axis] = 1;
  let along = rows.map(row => row[axis] ?? outOfRange(axis, row.length));
  let plane = centered(projectPlane(rows, at(others, axis)));
  if (roundHalfEven(score, 6) < SCREW_AXIS_MIN_SCORE) {
    const unique = [...new Map(rows.map(row => [row.join('|'), row] as const)).values()]
      .sort((a, b) => (a[0] - b[0]) || (a[1] - b[1]) || (a[2] - b[2]));
    const shifted = centered(unique);
    const transpose = [0, 1, 2].map(column => shifted.map(row => row[column] ?? outOfRange(column, row.length)));
    const covariance = matmul(transpose, shifted);
    if (covariance.every(row => row.every(Number.isFinite))) {
      const basis = eigh3(covariance).vectors;
      for (let candidate = 0; candidate < 3; candidate += 1) {
        const keep = [0, 1, 2].filter(index => index !== candidate);
        const columns = keep.map(column => basis.map(row => numAt(row, column)));
        const projected = shifted.map(row => {
          const r0 = row[0], r1 = row[1], r2 = row[2];
          if (r0 === undefined || r1 === undefined || r2 === undefined) return outOfRange(2, row.length);
          return columns.map(columnVector => {
            const c0 = columnVector[0], c1 = columnVector[1], c2 = columnVector[2];
            if (c0 === undefined || c1 === undefined || c2 === undefined) return outOfRange(2, columnVector.length);
            return fma(r2, c2, fma(r1, c1, r0 * c0));
          });
        });
        const measured = roundnessScore(projected);
        if (measured > score) {
          score = measured;
          direction = basis.map(row => numAt(row, candidate));
          along = shifted.map(row => matvec([row], direction)[0] ?? outOfRange(0, 0));
          plane = projected;
        }
      }
    }
  }
  if (score <= 0.0) return null;
  const high = Math.max(...along), low = Math.min(...along);
  if (high - low <= EPS) return null;
  const middle = (high + low) / 2.0;
  const radii = rowNorms(plane);
  const lowRadii = radii.filter((_radius, index) => (along[index] ?? outOfRange(index, along.length)) < middle);
  const highRadii = radii.filter((_radius, index) => (along[index] ?? outOfRange(index, along.length)) > middle);
  if (!lowRadii.length || !highRadii.length) return null;
  const sign = mean1d(highRadii) >= mean1d(lowRadii) ? 1.0 : -1.0;
  const local = direction.map(value => {
    const rounded = roundHalfEven(value * sign, 9);
    return pf(rounded === 0 ? 0.0 : rounded);
  });
  return { local, score: pf(roundHalfEven(score, 6)) };
}

export function tNutAxisCandidate(vertices: Float64Array): Dict | null {
  if (vertices.length < 12 || !vertices.every(Number.isFinite)) return null;
  const extents = extentsOf(boundsOf(vertices));
  const order = [0, 1, 2].sort((a, b) => numAt(extents, a) - numAt(extents, b));
  const thin = numAt(extents, at(order, 0)), next = numAt(extents, at(order, 1));
  if (!(thin > EPS) || thin > T_NUT_THICKNESS_RATIO * next) return null;
  return { local: [0, 1, 2].map(axis => pf(axis === at(order, 0) ? 1.0 : 0.0)), score: pf(roundHalfEven(1 - thin / next, 6)) };
}

export function screwAxisEntry(names: Iterable<unknown>, vertices: Float64Array): Dict | null {
  const listed = [...names];
  if (listed.some(name => FASTENER_COMPONENT_RE.test(filledText(name)) || isBoreSeatedComponent(name))) {
    const candidate = screwAxisCandidate(vertices);
    if (candidate === null || n(candidate.score as StoredNumber) < SCREW_AXIS_MIN_SCORE) return null;
    return candidate;
  }
  return listed.some(isTNutComponent) ? tNutAxisCandidate(vertices) : null;
}

export function componentBaseName(name: unknown): string {
  return filledText(name).split('__geo_')[0] ?? '';
}

export const MEMBER_CACHE_NAME = 'generated_members.glb';

export function memberCachePath(derivedDir: string): string {
  return path.join(derivedDir, MEMBER_CACHE_NAME);
}

function geometryStems(scene: GlbScene): Set<string> {
  return new Set(scene.nodes.filter(node => node.geometry !== null).map(node => normalizedMeshName(node.geometry as string)));
}

export interface GeometryCatalog { entries: Map<string, LocalMesh>; parts: Dict[]; sourceHash: string; sanity: Dict[] }

function withoutLegacyScrewAxes(document: unknown): unknown {
  if (!isObject(document) || !isObject(document.geometries)) return document;
  const geometries = document.geometries;
  const hasScrewAxis = (entry: unknown): entry is Dict => isObject(entry) && Object.hasOwn(entry, 'screwAxis');
  if (!objectKeys(geometries).some(id => hasScrewAxis(geometries[id]))) return document;
  const stripped: Dict = {};
  for (const id of objectKeys(geometries)) {
    const entry = geometries[id];
    if (hasScrewAxis(entry)) {
      const copy: Dict = {};
      for (const key of objectKeys(entry)) if (key !== 'screwAxis') copy[key] = entry[key];
      stripped[id] = copy;
    } else stripped[id] = entry;
  }
  const out: Dict = {};
  for (const key of objectKeys(document)) out[key] = key === 'geometries' ? stripped : (document)[key];
  return out;
}

export function loadGeometryCatalog(manifestPath: string, glbPath: string, cachePath: string, membersPath: string | null = 'beside',
  inputs: InputSnapshot | null = null, installedGlbPath = glbPath): GeometryCatalog {
  const members = membersPath === 'beside' ? memberCachePath(path.join(path.dirname(glbPath), 'derived')) : membersPath;
  const captured = inputs ?? captureInputs([glbPath, manifestPath, ...(members !== null ? [members] : [])], [...(members !== null ? [members] : [])]);
  const manifest = parseBytes(captured.bytes(manifestPath) as Buffer);
  const parts = manifestParts(manifest);
  const objects = manifestObjects(manifest);
  const sourceHash = must(captured.hashes.get(glbPath), 'the GLB hash');
  const scene = readGlb(captured.bytes(glbPath) as Buffer);
  let memberScene: GlbScene | null = null;
  let membersHash: string | null = null;
  if (members !== null && captured.bytes(members) !== null) {
    memberScene = readGlb(captured.bytes(members) as Buffer);
    membersHash = must(captured.hashes.get(members), 'the member cache hash');
  }
  const memberStems = memberScene !== null ? geometryStems(memberScene) : new Set<string>();
  const meshFor = (objectPath: string): [Float64Array, Int32Array, string[]] => {
    const stem = normalizedMeshName(posixStem(objectPath));
    return objectMesh(memberScene !== null && memberStems.has(stem) ? memberScene : scene, objectPath);
  };
  const objectsByGeom = new Map<string, Set<string>>();
  const componentsByGeom = new Map<string, Set<string>>();
  for (const part of parts) {
    const fields: Dict = isObject(part) ? part : {};
    const geomId = filledText(fields.geomId), objectPath = objectPathFor(part, objects);
    if (!geomId || !objectPath) throw new InputError(`manifest part lacks geomId/obj: ${storedText(fields.occId)}`);
    let geomObjects = objectsByGeom.get(geomId);
    if (geomObjects === undefined) {
      geomObjects = new Set();
      objectsByGeom.set(geomId, geomObjects);
    }
    geomObjects.add(objectPath);
    let geomComponents = componentsByGeom.get(geomId);
    if (geomComponents === undefined) {
      geomComponents = new Set();
      componentsByGeom.set(geomId, geomComponents);
    }
    geomComponents.add(filledText(fields.comp));
  }
  const objectCache = new Map<string, [Float64Array, Int32Array, string[]]>();
  const entries = new Map<string, LocalMesh>();
  const cacheEntries: Dict = {};
  for (const geomId of [...objectsByGeom.keys()].sort(compareCodePoints)) {
    const objectPaths = [...got(objectsByGeom, geomId)].sort(compareCodePoints);
    const candidates = objectPaths.map(objectPath => {
      let cachedMesh = objectCache.get(objectPath);
      if (cachedMesh === undefined) {
        cachedMesh = meshFor(objectPath);
        objectCache.set(objectPath, cachedMesh);
      }
      return [objectPath, ...cachedMesh] as const;
    });
    const [chosenPath, vertices, faces, nodes] = at(candidates, 0);
    const chosenBounds = boundsOf(vertices);
    const aliasIdentity = (points: Float64Array, triangles: Int32Array): string => geomHash(points.map(value => value / 10), triangles);
    const chosenIdentity = candidates.length > 1 ? aliasIdentity(vertices, faces) : null;
    for (const [alias, aliasVertices, aliasFaces] of candidates.slice(1)) {
      if (aliasIdentity(aliasVertices, aliasFaces) !== chosenIdentity) {
        throw new InputError(`geomId ${geomId} maps non-equivalent objects ${show(chosenPath)} and ${show(alias)}`);
      }
    }
    const mesh: LocalMesh = { geomId, objects: objectPaths, nodes, vertices, faces, bounds: chosenBounds };
    entries.set(geomId, mesh);
    const entry: Dict = {
      objects: [...mesh.objects],
      nodes: [...mesh.nodes],
      bounds: boundsJson(mesh.bounds),
      extentsMm: extentsOf(mesh.bounds).map(value => pf(roundHalfEven(value, 9))),
      vertices: mesh.vertices.length / 3,
      triangles: mesh.faces.length / 3,
    };
    cacheEntries[geomId] = entry;
  }
  const sanity = geometrySanity(entries);
  const cacheDocument: Dict = {
    format: BBOX_INDEX_FORMAT,
    source: indexedSourceName(installedGlbPath),
    sourceSha256: sourceHash,
    ...(membersHash ? { members: indexedSourceName(members as string), membersSha256: membersHash } : {}),
    keying: 'manifest geomId/obj -> normalized GLB geometry nodes' + (membersHash ? " (generated members -> the member cache's nodes)" : ''),
    geometryCount: entries.size,
    sanityChecks: sanity,
    geometries: cacheEntries,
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
      temporary = createTempFile(directory, path.basename(cachePath) + '.', '.tmp');
      writeBytes(temporary, Buffer.from(dumps(cacheDocument, { indent: 2, ensureAscii: false }) + '\n', 'utf8'));
      const staged = temporary;
      commitLock(cachePath, () => catalogHooks.replace(staged, cachePath));
    } finally {
      if (temporary !== null) removeFile(temporary, true);
    }
  }
  return { entries, parts, sourceHash, sanity };
}

export const BBOX_INDEX_ENV = 'MONOLITH_STUDIO_BBOX_INDEX_DIR';

export function bboxIndexPath(derivedDir: string, env: NodeJS.ProcessEnv = process.env): string {
  const configured = String(env[BBOX_INDEX_ENV] ?? '').trim();
  if (!configured) return path.join(derivedDir, 'bbox_index.json');
  return path.join(configured, path.basename(path.dirname(path.resolve(derivedDir))), 'bbox_index.json');
}

export const catalogHooks = {
  bboxIndexPath: (derivedDir: string): string => bboxIndexPath(derivedDir),
  replace: (source: string, target: string): void => replaceFile(source, target),
};
