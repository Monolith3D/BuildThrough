import { CameraFrame, FIT_MARGIN, FOV_DEGREES, ISO, MESH_RAY_EPS_MM, MESH_RAY_SAMPLE_FLOOR, REFERENCE_FRAME_ASPECT, REFERENCE_TAN_HALF_H, REFERENCE_TAN_HALF_V,
  bboxCorners, cross, norm, projectPoints, projectedMetrics, rayForFrame, rayTriangleDistance, sub, transformPoint, unit } from './camera_frame.ts';
import type { Triangle, Vec3 } from './camera_frame.ts';
import { segmentHits } from './propose_cameras.ts';
import { unrotate } from './camera_path.ts';
import type { CameraStop, MeshPlacements } from './camera_path.ts';
import type { GeometryMeshes } from '../joins/mesh_library.ts';

export const VISIBILITY_GRID = 5;
export const VISIBILITY_HITS = 25;
const VISIBILITY_GRID_MAX = 32;

const WORLD_OUTWARD: Vec3 = [...ISO], WORLD_RIGHT = unit(cross([0, 1, 0], WORLD_OUTWARD)), WORLD_UP = cross(WORLD_OUTWARD, WORLD_RIGHT);

export function stopCamera(stop: Pick<CameraStop, 'eye' | 'target' | 'world'> & { view?: CameraStop['view']; projection?: CameraStop['projection'] }): CameraFrame {
  const outward = unrotate(stop.world, WORLD_OUTWARD), right = unrotate(stop.world, WORLD_RIGHT), up = unrotate(stop.world, WORLD_UP);
  return new CameraFrame({
    target: [...stop.target], position: [...stop.eye], right, up, outward, aspect: REFERENCE_FRAME_ASPECT, fovDegrees: FOV_DEGREES,
    tanVertical: REFERENCE_TAN_HALF_V, tanHorizontal: REFERENCE_TAN_HALF_H, distance: norm(sub(stop.eye, stop.target)), zoom: stop.view?.z ?? 1, margin: FIT_MARGIN,
    orthographic: stop.projection === 'orthographic',
  });
}

export interface MeshNode {
  bounds: Float64Array; axis: 0 | 1 | 2; triangles?: Triangle[]; low?: MeshNode; high?: MeshNode;
}
export interface MeshTree { root: MeshNode | null; count: number }
const LEAF_TRIANGLES = 4;

export function meshTree(triangles: readonly Triangle[], leaf = LEAF_TRIANGLES): MeshTree {
  const build = (group: Triangle[]): MeshNode => {
    const low: Vec3 = [Infinity, Infinity, Infinity], high: Vec3 = [-Infinity, -Infinity, -Infinity];
    for (const t of group) for (const p of t) for (const a of [0, 1, 2] as const) { low[a] = Math.min(low[a], p[a]); high[a] = Math.max(high[a], p[a]); }
    const extent = sub(high, low), axis: 0 | 1 | 2 = extent[0] >= extent[1] && extent[0] >= extent[2] ? 0 : extent[1] >= extent[2] ? 1 : 2;
    const bounds = Float64Array.of(low[0], low[1], low[2], high[0], high[1], high[2]);
    if (group.length <= leaf) return { bounds, axis, triangles: group };
    const sorted = group.map(t => ({ t, at: t[0][axis] + t[1][axis] + t[2][axis] })).sort((x, y) => x.at - y.at).map(row => row.t);
    const half = sorted.length >> 1;
    return { bounds, axis, low: build(sorted.slice(0, half)), high: build(sorted.slice(half)) };
  };
  return { root: triangles.length ? build([...triangles]) : null, count: triangles.length };
}

export interface PlacedMesh { tree: MeshTree; inverse: readonly number[]; matrix?: readonly number[] }

const libraryTrees = new WeakMap<GeometryMeshes, Map<string, MeshTree | null>>();
export const releaseGeometryTrees = (library: GeometryMeshes): boolean => libraryTrees.delete(library);
export function geometryTree(library: GeometryMeshes, geomId: string): MeshTree | null {
  let trees = libraryTrees.get(library);
  if (!trees) libraryTrees.set(library, trees = new Map<string, MeshTree | null>());
  if (!trees.has(geomId)) {
    const mesh = library(geomId), t = mesh?.tris, triangles: Triangle[] = [];
    if (t) for (let k = 0; k + 8 < t.length; k += 9) triangles.push([[t[k] ?? 0, t[k + 1] ?? 0, t[k + 2] ?? 0], [t[k + 3] ?? 0, t[k + 4] ?? 0, t[k + 5] ?? 0], [t[k + 6] ?? 0, t[k + 7] ?? 0, t[k + 8] ?? 0]]);
    trees.set(geomId, mesh ? meshTree(triangles) : null);
  }
  return trees.get(geomId) ?? null;
}

export function nearestHit(origin: Vec3, direction: Vec3, mesh: MeshTree, length = Infinity, any = false): number | null {
  let best = length, found = false;
  const [ox, oy, oz] = origin, ix = 1 / direction[0], iy = 1 / direction[1], iz = 1 / direction[2];
  const crosses = (box: Float64Array): boolean => {
    let t0 = 1e-6, t1 = best;
    for (let a = 0; a < 3; a++) {
      const o = a === 0 ? ox : a === 1 ? oy : oz, inv = a === 0 ? ix : a === 1 ? iy : iz;
      const u = ((box[a] ?? 0) - o) * inv, v = ((box[a + 3] ?? 0) - o) * inv;
      if (Number.isNaN(u) || Number.isNaN(v)) continue;
      if (u < v) { if (u > t0) t0 = u; if (v < t1) t1 = v; } else { if (v > t0) t0 = v; if (u < t1) t1 = u; }
      if (t0 > t1) return false;
    }
    return true;
  };
  const visit = (node: MeshNode): void => {
    if ((any && found) || !crosses(node.bounds)) return;
    if (node.triangles) {
      const distance = rayTriangleDistance(origin, direction, node.triangles);
      if (distance !== null && distance < best) { best = distance; found = true; }
      return;
    }
    const [first, second] = direction[node.axis] >= 0 ? [node.low, node.high] : [node.high, node.low];
    if (first) visit(first);
    if (second) visit(second);
  };
  if (mesh.root) visit(mesh.root);
  return best < length ? best : null;
}

export function partHit(origin: Vec3, direction: Vec3, part: readonly PlacedMesh[], length = Infinity, any = false): number | null {
  let best = length;
  for (const { tree, inverse } of part) {
    const o = transformPoint(origin, inverse as number[]), tip = transformPoint([origin[0] + direction[0], origin[1] + direction[1], origin[2] + direction[2]], inverse as number[]);
    const distance = nearestHit(o, sub(tip, o), tree, best, any);
    if (distance !== null) { best = distance; if (any) break; }
  }
  return best < length ? best : null;
}

export interface MeshScene {
  boxes: ReadonlyMap<string, readonly [Vec3, Vec3]>;
  meshes(key: string): PlacedMesh[] | null;
  corners?(key: string): readonly Vec3[] | null;
}

export function placedScene(library: GeometryMeshes | null, placements: ReadonlyMap<string, MeshPlacements>): MeshScene & { solids(key: string): readonly Vec3[][] } {
  const known = new Map<string, PlacedMesh[] | null>();
  const placedOf = (placed: MeshPlacements | undefined): PlacedMesh[] | null => {
    if (!library || !placed?.meshes.length) return null;
    const out: PlacedMesh[] = [];
    for (const { geomId, matrix, inverse } of placed.meshes) {
      const tree = geometryTree(library, geomId);
      if (!tree) return null;
      out.push({ tree, inverse, matrix });
    }
    return out;
  };
  return {
    boxes: new Map([...placements].map(([key, placed]) => [key, placed.box])),
    corners: key => placements.get(key)?.solids.flat() ?? null,
    solids: key => placements.get(key)?.solids ?? [],
    meshes(key) {
      if (!known.has(key)) known.set(key, placedOf(placements.get(key)));
      return known.get(key) ?? null;
    },
  };
}

function screenRect(box: readonly [Vec3, Vec3], camera: CameraFrame, clip = true): [number, number, number, number, number, number] | null {
  const screen = projectPoints(bboxCorners(box), camera);
  if (screen.some(p => !Number.isFinite(p[0]) || !Number.isFinite(p[1]))) return null;
  const xs = screen.map(p => p[0]), ys = screen.map(p => p[1]), depths = screen.map(p => p[2]);
  const lo = clip ? 0 : -Infinity, hi = clip ? 1 : Infinity;
  return [Math.max(lo, Math.min(...xs)), Math.max(lo, Math.min(...ys)), Math.min(hi, Math.max(...xs)), Math.min(hi, Math.max(...ys)), Math.min(...depths), Math.max(...depths)];
}

function samplingCamera(camera: CameraFrame): CameraFrame {
  const { target, position, outward, aspect, fovDegrees, tanVertical, tanHorizontal, distance, zoom, margin, near, orthographic } = camera;
  const right = unit(cross(Math.abs(outward[2]) < 0.99 ? [0, 0, 1] : [0, 1, 0], outward)), up = cross(outward, right);
  return new CameraFrame({ target, position, outward, right, up, aspect, fovDegrees, tanVertical, tanHorizontal, distance, zoom, margin, near, orthographic });
}

export function framedShare(camera: CameraFrame, key: string, scene: MeshScene): number {
  const corners = scene.corners?.(key) ?? null, box = scene.boxes.get(key);
  const points = corners?.length ? corners : box ? bboxCorners(box) : null;
  if (!points) return 0;
  const share = projectedMetrics(projectPoints(points.map(p => [...p] as Vec3), camera)).inFrameFraction as number | { value: number };
  return typeof share === 'number' ? share : share.value;
}

function framedWhole(camera: CameraFrame, box: readonly [Vec3, Vec3]): boolean {
  const rect = screenRect(box, camera, false);
  return !!rect && rect[0] >= 0 && rect[1] >= 0 && rect[2] <= 1 && rect[3] <= 1;
}

function inside(box: readonly [Vec3, Vec3], origin: Vec3, direction: Vec3, reach: number): boolean {
  for (let a = 0; a < 3; a++) {
    const v = (origin[a] ?? 0) + (direction[a] ?? 0) * reach;
    if (v < (box[0][a] ?? 0) - 0.01 || v > (box[1][a] ?? 0) + 0.01) return false;
  }
  return true;
}

export const EXPOSED_END_ASPECT = 2;
export function exposedEnd(seated: readonly [Vec3, Vec3], travel: Vec3): [Vec3, Vec3] | null {
  const length = Math.hypot(travel[0], travel[1], travel[2]);
  if (!(length > 1e-6)) return null;
  const axis = [0, 1, 2].find(a => Math.abs(travel[a] ?? 0) / length > 0.9);
  if (axis === undefined) return null;
  const extent = [0, 1, 2].map(a => (seated[1][a] ?? 0) - (seated[0][a] ?? 0));
  const along = extent[axis] ?? 0, across = Math.max(...extent.filter((_, a) => a !== axis));
  if (!(across > 0) || along < EXPOSED_END_ASPECT * across) return null;
  const low: Vec3 = [seated[0][0], seated[0][1], seated[0][2]], high: Vec3 = [seated[1][0], seated[1][1], seated[1][2]];
  if ((travel[axis] ?? 0) > 0) high[axis] = (low[axis] ?? 0) + across / 2; else low[axis] = (high[axis] ?? 0) - across / 2;
  return [low, high];
}

const projected = new WeakMap<CameraFrame, WeakMap<readonly [Vec3, Vec3], { rect: ReturnType<typeof screenRect> }>>();
const rolled = new WeakMap<CameraFrame, CameraFrame>();
function projectedBox(sampler: CameraFrame, box: readonly [Vec3, Vec3]): ReturnType<typeof screenRect> {
  let rects = projected.get(sampler);
  if (!rects) projected.set(sampler, rects = new WeakMap());
  let known = rects.get(box);
  if (!known) rects.set(box, known = { rect: screenRect(box, sampler, false) });
  return known.rect;
}

export function meshHiddenShare(camera: CameraFrame, subject: string, blockers: Iterable<string>, scene: MeshScene, within?: readonly [Vec3, Vec3], attribute = false): { share: number; rays: number; by?: Record<string, number> } | null {
  const own = scene.meshes(subject), box = within ?? scene.boxes.get(subject);
  if (!own?.some(mesh => mesh.tree.count) || !box) return null;
  const framed = screenRect(box, camera);
  if (!framed || !(framed[2] > framed[0] && framed[3] > framed[1])) return null;
  const whole = framedWhole(camera, box);
  let sampler = camera;
  if (whole) { sampler = rolled.get(camera) ?? samplingCamera(camera); rolled.set(camera, sampler); }
  const rect = whole ? screenRect(box, sampler, false) : framed;
  if (!rect) return null;
  const [x0, y0, x1, y1, , far] = rect;
  const others: { key: string; box: readonly [Vec3, Vec3] }[] = [];
  for (const key of blockers) {
    const other = scene.boxes.get(key);
    if (!other || key === subject) continue;
    const seen = projectedBox(sampler, other);
    if (!seen || (seen[0] < x1 && seen[2] > x0 && seen[1] < y1 && seen[3] > y0 && seen[4] < far)) others.push({ key, box: other });
  }
  if (!others.length) return { share: 0, rays: 0 };
  const meeting = (n: number): { origin: Vec3; direction: Vec3; reach: number }[] => {
    const out: { origin: Vec3; direction: Vec3; reach: number }[] = [];
    for (let ix = 0; ix < n; ix++) {
      for (let iy = 0; iy < n; iy++) {
        const [origin, direction] = nearRay(sampler, x0 + (ix + 0.5) / n * (x1 - x0), y0 + (iy + 0.5) / n * (y1 - y0));
        const reach = partHit(origin, direction, own);
        if (reach !== null && (!within || inside(within, origin, direction, reach))) out.push({ origin, direction, reach });
      }
    }
    return out;
  };
  let n = VISIBILITY_GRID, met = meeting(n);
  while (met.length < VISIBILITY_HITS && n < VISIBILITY_GRID_MAX) {
    n = Math.min(VISIBILITY_GRID_MAX, Math.max(n + 2, Math.ceil(n * Math.sqrt(1.2 * VISIBILITY_HITS / Math.max(1, met.length)))));
    met = meeting(n);
  }
  if (met.length < MESH_RAY_SAMPLE_FLOOR) met = met.concat(onTriangles(sampler, own, VISIBILITY_HITS).flatMap(([x, y]) => {
    const [origin, direction] = nearRay(sampler, x, y), reach = partHit(origin, direction, own);
    return reach !== null && (!within || inside(within, origin, direction, reach)) ? [{ origin, direction, reach }] : [];
  }));
  const rays = met.length, by: Record<string, number> = {};
  const hits = met.map(ray => ({ ...ray, nearest: ray.reach - MESH_RAY_EPS_MM, who: null as string | null }));
  let hidden = 0;
  for (const other of others) {
    if (!attribute && hidden === rays) break;
    let mesh: PlacedMesh[] | null | undefined;
    for (const ray of hits) {
      if (!attribute && ray.who !== null) continue;
      if (!segmentHits(ray.origin, ray.direction, ray.nearest, other.box)) continue;
      if (mesh === undefined) mesh = scene.meshes(other.key);
      const at = mesh ? partHit(ray.origin, ray.direction, mesh, ray.nearest, !attribute) : null;
      if (at === null) continue;
      if (ray.who === null) hidden++;
      ray.nearest = at; ray.who = other.key;
    }
  }
  if (attribute) for (const { who } of hits) if (who !== null) by[who] = (by[who] ?? 0) + 1;
  return rays >= MESH_RAY_SAMPLE_FLOOR ? { share: hidden / rays, rays, ...(attribute ? { by } : {}) } : null;
}

function nearRay(camera: CameraFrame, x: number, y: number): [Vec3, Vec3] {
  const [eye, direction] = rayForFrame(camera, x, y);
  if (camera.orthographic) return [eye, direction];
  const t = camera.near / -(direction[0] * camera.outward[0] + direction[1] * camera.outward[1] + direction[2] * camera.outward[2]);
  return [[eye[0] + t * direction[0], eye[1] + t * direction[1], eye[2] + t * direction[2]], direction];
}

function onTriangles(camera: CameraFrame, part: readonly PlacedMesh[], count: number): [number, number][] {
  const patches: { points: Vec3[]; end: number }[] = [];
  let area = 0;
  const leaves = (node: MeshNode | null | undefined, out: Triangle[]): Triangle[] => {
    if (node?.triangles) out.push(...node.triangles); else if (node) { leaves(node.low, out); leaves(node.high, out); }
    return out;
  };
  for (const { tree, matrix } of part) {
    for (const triangle of leaves(tree.root, [])) {
      const points = projectPoints(triangle.map(p => matrix ? transformPoint(p, matrix as number[]) : p), camera);
      const [a, b, c] = points;
      if (!a || !b || !c || points.some(p => !(p[2] > camera.near) || !p.every(Number.isFinite))) continue;
      const weight = Math.abs((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]));
      if (!(weight > 0)) continue;
      area += weight;
      patches.push({ points, end: area });
    }
  }
  const out: [number, number][] = [];
  for (let i = 0, patch = 0; i < count && patches.length; i++) {
    const at = area * (i + 0.5) / count;
    while (patch + 1 < patches.length && (patches[patch]?.end ?? Infinity) < at) patch++;
    const [a, b, c] = patches[patch]?.points ?? [];
    if (!a || !b || !c) break;
    const u = Math.sqrt((0.5 + i * 0.6180339887498949) % 1), v = (0.5 + i * 0.4142135623730951) % 1;
    const x = (1 - u) * a[0] + u * (1 - v) * b[0] + u * v * c[0], y = (1 - u) * a[1] + u * (1 - v) * b[1] + u * v * c[1];
    if (x >= 0 && x <= 1 && y >= 0 && y <= 1) out.push([x, y]);
  }
  return out;
}

export const COVERAGE_GRID: readonly [number, number] = [64, 48];

interface Silhouette { top: number; lo: Int16Array; hi: Int16Array }

function silhouette(camera: CameraFrame, solid: readonly Vec3[]): Silhouette | null {
  const [nx, ny] = COVERAGE_GRID;
  const pts: [number, number][] = [];
  for (const p of projectPoints([...solid], camera)) {
    if (!Number.isFinite(p[0]) || !Number.isFinite(p[1])) return null;
    pts.push([p[0], p[1]]);
  }
  pts.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const turn = (o: [number, number], a: [number, number], b: [number, number]): number => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const chain = (input: [number, number][]): [number, number][] => {
    const out: [number, number][] = [];
    for (const q of input) {
      for (let a = out.at(-2), b = out.at(-1); a && b && turn(a, b, q) <= 0; a = out.at(-2), b = out.at(-1)) out.pop();
      out.push(q);
    }
    out.pop();
    return out;
  };
  const hull = pts.length < 3 ? pts : [...chain(pts), ...chain([...pts].reverse())];
  if (hull.length < 3) return null;
  let y0 = Infinity, y1 = -Infinity;
  for (const q of hull) { y0 = Math.min(y0, q[1]); y1 = Math.max(y1, q[1]); }
  const top = Math.max(0, Math.ceil(y0 * ny - 0.5)), bottom = Math.min(ny - 1, Math.floor(y1 * ny - 0.5));
  if (bottom < top) return null;
  const lo = new Int16Array(bottom - top + 1).fill(nx), hi = new Int16Array(bottom - top + 1).fill(-1);
  let any = false;
  for (let j = top; j <= bottom; j++) {
    const y = (j + 0.5) / ny;
    let xl = Infinity, xr = -Infinity;
    for (const [k, a] of hull.entries()) {
      const b = hull[(k + 1) % hull.length] ?? a;
      if ((a[1] - y) * (b[1] - y) > 0) continue;
      const x = Math.abs(b[1] - a[1]) < 1e-12 ? null : a[0] + (y - a[1]) / (b[1] - a[1]) * (b[0] - a[0]);
      for (const v of x === null ? [a[0], b[0]] : [x]) { xl = Math.min(xl, v); xr = Math.max(xr, v); }
    }
    const i0 = Math.max(0, Math.ceil(xl * nx - 0.5)), i1 = Math.min(nx - 1, Math.floor(xr * nx - 0.5));
    if (i1 >= i0) { lo[j - top] = i0; hi[j - top] = i1; any = true; }
  }
  return any ? { top, lo, hi } : null;
}

function coveredPoints(camera: CameraFrame, solids: Iterable<readonly Vec3[]>): Uint8Array {
  const [nx, ny] = COVERAGE_GRID, covered = new Uint8Array(nx * ny);
  for (const solid of solids) {
    const shape = silhouette(camera, solid);
    if (!shape) continue;
    shape.lo.forEach((first, row) => { const at = (shape.top + row) * nx; for (let i = first; i <= (shape.hi[row] ?? -1); i++) covered[at + i] = 1; });
  }
  return covered;
}

export function frameCoverage(camera: CameraFrame, solids: Iterable<readonly Vec3[]>): number {
  const covered = coveredPoints(camera, solids);
  let count = 0;
  for (const flag of covered) count += flag;
  return count / covered.length;
}
