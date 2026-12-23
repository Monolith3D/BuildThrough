import {
  CameraFrame, FIT_MARGIN, FOV_DEGREES, ISO, MESH_RAY_EPS_MM, MESH_RAY_SAMPLE_FLOOR, REFERENCE_FRAME_ASPECT, REFERENCE_TAN_HALF_H, REFERENCE_TAN_HALF_V,
  bboxCorners, cross, norm, projectPoints, projectedMetrics, rayForFrame, rayTriangleDistance, sub, transformPoint, unit
} from './camera_frame.ts';
import type { Vec3 } from './camera_frame.ts';
import { numAt } from '../checked.ts';
import { into, memoWeak } from '../joins/util.ts';
import { segmentHits } from './propose_cameras.ts';
import { unrotate } from './camera_path.ts';
import type { CameraStop, MeshPlacements } from './camera_path.ts';
import type { GeometryMeshes } from '../joins/mesh_library.ts';

export const VISIBILITY_GRID = 5;
export const VISIBILITY_HITS = 25;
export const EXPOSED_END_ASPECT = 2;
export const COVERAGE_GRID: readonly [number, number] = [64, 48];
const VISIBILITY_GRID_MAX = 32, LEAF_TRIANGLES = 4;
const WORLD_OUTWARD: Vec3 = [...ISO];
const WORLD_RIGHT = unit(cross([0, 1, 0], WORLD_OUTWARD));
const WORLD_UP = cross(WORLD_OUTWARD, WORLD_RIGHT);

export type Bounds = readonly [number, number, number, number, number, number];
export interface MeshNode {
  bounds: Bounds;
  axis: 0 | 1 | 2;
  from: number;
  to: number;
  low?: MeshNode;
  high?: MeshNode
}
export interface MeshTree { root: MeshNode | null; tris: Float64Array }
export interface PlacedMesh { tree: MeshTree; inverse: readonly number[]; matrix?: readonly number[] }
export interface MeshScene {
  boxes: ReadonlyMap<string, readonly [Vec3, Vec3]>;
  meshes(key: string): PlacedMesh[] | null;
  corners?(key: string): readonly Vec3[] | null
}

export function stopCamera(stop: Pick<CameraStop, 'eye' | 'target' | 'world'> & { view?: CameraStop['view']; projection?: CameraStop['projection'] }): CameraFrame {
  return new CameraFrame({
    target: [...stop.target], position: [...stop.eye],
    right: unrotate(stop.world, WORLD_RIGHT), up: unrotate(stop.world, WORLD_UP), outward: unrotate(stop.world, WORLD_OUTWARD),
    aspect: REFERENCE_FRAME_ASPECT, fovDegrees: FOV_DEGREES, tanVertical: REFERENCE_TAN_HALF_V, tanHorizontal: REFERENCE_TAN_HALF_H,
    distance: norm(sub(stop.eye, stop.target)), zoom: stop.view?.z ?? 1, margin: FIT_MARGIN, orthographic: stop.projection === 'orthographic',
  });
}

export function meshTree(tris: ArrayLike<number>, leaf = LEAF_TRIANGLES): MeshTree {
  const count = Math.floor(tris.length / 9), order = Float64Array.from({ length: count }, (_, i) => i), sorted = new Float64Array(count * 9), PLACES = 2 ** 26;
  const build = (from: number, to: number): MeshNode => {
    const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
    for (let i = from; i < to; i++) for (let k = 0, at = (order[i] as number) * 9; k < 9; k++) {
      const v = tris[at + k] as number, a = k % 3;
      if (v < (lo[a] as number)) lo[a] = v;
      if (v > (hi[a] as number)) hi[a] = v;
    }
    const [x = 0, y = 0, z = 0] = hi.map((v, a) => v - (lo[a] as number)), axis: 0 | 1 | 2 = x >= y && x >= z ? 0 : y >= z ? 1 : 2, node = { bounds: [...lo, ...hi] as unknown as Bounds, axis, from, to };
    if (to - from <= leaf) return node;
    const low = lo[axis] as number, wide = 3 * ((hi[axis] as number) - low) || 1, half = from + ((to - from) >> 1), part = order.subarray(from, to);
    for (let i = 0; i < part.length; i++) {
      const at = part[i] as number, t = at * 9 + axis, along = (tris[t] as number) - low + ((tris[t + 3] as number) - low) + ((tris[t + 6] as number) - low);
      part[i] = Math.floor(along / wide * (PLACES - 1)) * PLACES + at;
    }
    part.sort();
    for (let i = 0; i < part.length; i++) part[i] = (part[i] as number) % PLACES;
    return { ...node, low: build(from, half), high: build(half, to) };
  };
  const root = count ? build(0, count) : null;
  for (let i = 0; i < count; i++) for (let k = 0; k < 9; k++) sorted[i * 9 + k] = tris[(order[i] as number) * 9 + k] as number;
  return { root, tris: sorted };
}

const libraryTrees = new WeakMap<GeometryMeshes, Map<string, MeshTree | null>>();
export const releaseGeometryTrees = (library: GeometryMeshes): boolean => libraryTrees.delete(library);

export const geometryTree = (library: GeometryMeshes, geomId: string): MeshTree | null => into(memoWeak(libraryTrees, library, () => new Map<string, MeshTree | null>()), geomId, () => {
  const mesh = library(geomId);
  return mesh && meshTree(mesh.tris);
});

export function nearestHit(origin: Vec3, direction: Vec3, mesh: MeshTree, length = Infinity, any = false): number | null {
  let best = length, found = false;
  const inv: Vec3 = [1 / direction[0], 1 / direction[1], 1 / direction[2]];
  const crosses = (box: Bounds): boolean => {
    let t0 = 1e-6, t1 = best;
    for (const a of [0, 1, 2] as const) {
      const u = (box[a] - origin[a]) * inv[a], v = (box[a + 3 as 3] - origin[a]) * inv[a];
      if (Number.isNaN(u) || Number.isNaN(v)) continue;
      if (u < v) {
        if (u > t0) t0 = u;
        if (v < t1) t1 = v;
      } else {
        if (v > t0) t0 = v;
        if (u < t1) t1 = u;
      }
      if (t0 > t1) return false;
    }
    return true;
  };
  const visit = (node: MeshNode): void => {
    if ((any && found) || !crosses(node.bounds)) return;
    if (!node.low) {
      const distance = rayTriangleDistance(origin, direction, mesh.tris, node.from, node.to);
      if (distance !== null && distance < best) {
        best = distance;
        found = true;
      }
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
    const o = transformPoint(origin, inverse as number[]);
    const tip = transformPoint([origin[0] + direction[0], origin[1] + direction[1], origin[2] + direction[2]], inverse as number[]);
    const distance = nearestHit(o, sub(tip, o), tree, best, any);
    if (distance !== null) {
      best = distance;
      if (any) break;
    }
  }
  return best < length ? best : null;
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

function screenRect(box: readonly [Vec3, Vec3], camera: CameraFrame): [number, number, number, number, number, number] | null {
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  let d0 = Infinity;
  let d1 = -Infinity;
  for (const [x, y, d] of projectPoints(bboxCorners(box), camera)) {
    if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
    if (x < x0) x0 = x;
    if (x > x1) x1 = x;
    if (y < y0) y0 = y;
    if (y > y1) y1 = y;
    if (d < d0) d0 = d;
    if (d > d1) d1 = d;
  }
  return [x0, y0, x1, y1, d0, d1];
}

function samplingCamera(camera: CameraFrame): CameraFrame {
  const { target, position, outward, aspect, fovDegrees, tanVertical, tanHorizontal, distance, zoom, margin, near, orthographic } = camera;
  const right = unit(cross(Math.abs(outward[2]) < 0.99 ? [0, 0, 1] : [0, 1, 0], outward));
  return new CameraFrame({ target, position, outward, right, up: cross(outward, right), aspect, fovDegrees, tanVertical, tanHorizontal, distance, zoom, margin, near, orthographic });
}

export function framedShare(camera: CameraFrame, key: string, scene: MeshScene): number {
  const corners = scene.corners?.(key), box = scene.boxes.get(key);
  const points = corners?.length ? corners : box ? bboxCorners(box) : null;
  if (!points) return 0;
  const share = projectedMetrics(projectPoints(points.map(p => [...p] as Vec3), camera)).inFrameFraction as number | { value: number };
  return typeof share === 'number' ? share : share.value;
}

const inside = (box: readonly [Vec3, Vec3], o: Vec3, d: Vec3, r: number): boolean =>
  [0, 1, 2].every(a => {
    const v = (o[a] ?? 0) + (d[a] ?? 0) * r;
    return v >= (box[0][a] ?? 0) - 0.01 && v <= (box[1][a] ?? 0) + 0.01;
  });

export function exposedEnd(seated: readonly [Vec3, Vec3], travel: Vec3): [Vec3, Vec3] | null {
  const length = Math.hypot(travel[0], travel[1], travel[2]);
  const axis = length > 1e-6 ? ([0, 1, 2] as const).find(a => Math.abs(travel[a]) / length > 0.9) : undefined;
  if (axis === undefined) return null;
  const extent = [0, 1, 2].map(a => (seated[1][a] ?? 0) - (seated[0][a] ?? 0));
  const across = Math.max(...extent.filter((_, a) => a !== axis));
  if (!(across > 0) || (extent[axis] ?? 0) < EXPOSED_END_ASPECT * across) return null;
  const low: Vec3 = [...seated[0]], high: Vec3 = [...seated[1]];
  if (travel[axis] > 0) high[axis] = low[axis] + across / 2; else low[axis] = high[axis] - across / 2;
  return [low, high];
}

const projected = new WeakMap<CameraFrame, WeakMap<readonly [Vec3, Vec3], { rect: ReturnType<typeof screenRect> }>>();
const rolled = new WeakMap<CameraFrame, CameraFrame>();
function projectedBox(sampler: CameraFrame, box: readonly [Vec3, Vec3]): ReturnType<typeof screenRect> {
  let rects = projected.get(sampler);
  if (!rects) projected.set(sampler, rects = new WeakMap());
  let known = rects.get(box);
  if (!known) rects.set(box, known = { rect: screenRect(box, sampler) });
  return known.rect;
}

export function meshHiddenShare(camera: CameraFrame, subject: string, blockers: Iterable<string>, scene: MeshScene, within?: readonly [Vec3, Vec3], attribute = false): { share: number; rays: number; by?: Record<string, number> } | null {
  const own = scene.meshes(subject), box = within ?? scene.boxes.get(subject);
  if (!own?.some(mesh => mesh.tree.root) || !box) return null;
  const raw = screenRect(box, camera);
  if (!raw) return null;
  const fx0 = Math.max(0, raw[0]);
  const fy0 = Math.max(0, raw[1]);
  const fx1 = Math.min(1, raw[2]);
  const fy1 = Math.min(1, raw[3]);
  if (!(fx1 > fx0 && fy1 > fy0)) return null;
  const whole = raw[0] >= 0 && raw[1] >= 0 && raw[2] <= 1 && raw[3] <= 1;
  let sampler = camera;
  if (whole) {
    sampler = rolled.get(camera) ?? samplingCamera(camera);
    rolled.set(camera, sampler);
  }
  const rect = whole ? screenRect(box, sampler) : [fx0, fy0, fx1, fy1, raw[4], raw[5]] as const;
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
  const cast = (out: { origin: Vec3; direction: Vec3; reach: number }[], x: number, y: number): void => {
    const [origin, direction] = nearRay(sampler, x, y);
    const reach = partHit(origin, direction, own);
    if (reach !== null && (!within || inside(within, origin, direction, reach))) out.push({ origin, direction, reach });
  };
  const meeting = (n: number): { origin: Vec3; direction: Vec3; reach: number }[] => {
    const out: { origin: Vec3; direction: Vec3; reach: number }[] = [];
    for (let ix = 0; ix < n; ix++) for (let iy = 0; iy < n; iy++) cast(out, x0 + (ix + 0.5) / n * (x1 - x0), y0 + (iy + 0.5) / n * (y1 - y0));
    return out;
  };
  let n = VISIBILITY_GRID, met = meeting(n);
  while (met.length < VISIBILITY_HITS && n < VISIBILITY_GRID_MAX) {
    n = Math.min(VISIBILITY_GRID_MAX, Math.max(n + 2, Math.ceil(n * Math.sqrt(1.2 * VISIBILITY_HITS / Math.max(1, met.length)))));
    met = meeting(n);
  }
  if (met.length < MESH_RAY_SAMPLE_FLOOR) for (const [x, y] of onTriangles(sampler, own, VISIBILITY_HITS)) cast(met, x, y);
  const rays = met.length, by: Record<string, number> = {};
  const hits = met.map(ray => ({ ...ray, nearest: ray.reach - MESH_RAY_EPS_MM, who: null as string | null }));
  let hidden = 0;
  for (const other of others) {
    if (!attribute && hidden === rays) break;
    let mesh: PlacedMesh[] | null | undefined;
    for (const ray of hits) {
      if ((!attribute && ray.who !== null) || !segmentHits(ray.origin, ray.direction, ray.nearest, other.box)) continue;
      if (mesh === undefined) mesh = scene.meshes(other.key);
      const at = mesh ? partHit(ray.origin, ray.direction, mesh, ray.nearest, !attribute) : null;
      if (at === null) continue;
      if (ray.who === null) hidden++;
      ray.nearest = at;
      ray.who = other.key;
    }
  }
  if (attribute) for (const { who } of hits) if (who !== null) by[who] = (by[who] ?? 0) + 1;
  return rays >= MESH_RAY_SAMPLE_FLOOR ? { share: hidden / rays, rays, ...(attribute ? { by } : {}) } : null;
}

function nearRay(camera: CameraFrame, x: number, y: number): [Vec3, Vec3] {
  const [eye, d] = rayForFrame(camera, x, y);
  if (camera.orthographic) return [eye, d];
  const t = camera.near / -(d[0] * camera.outward[0] + d[1] * camera.outward[1] + d[2] * camera.outward[2]);
  return [[eye[0] + t * d[0], eye[1] + t * d[1], eye[2] + t * d[2]], d];
}

function onTriangles(camera: CameraFrame, part: readonly PlacedMesh[], count: number): [number, number][] {
  const patches: { points: Vec3[]; end: number }[] = [];
  let area = 0;
  for (const { tree, matrix } of part) {
    for (let t = 0; t < tree.tris.length; t += 9) {
      const points = projectPoints([0, 3, 6].map(k => { const p: Vec3 = [numAt(tree.tris, t + k), numAt(tree.tris, t + k + 1), numAt(tree.tris, t + k + 2)]; return matrix ? transformPoint(p, matrix as number[]) : p; }), camera);
      const [a, b, c] = points;
      if (!a || !b || !c || points.some(p => !(p[2] > camera.near) || !p.every(Number.isFinite))) continue;
      const weight = Math.abs((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]));
      if (!(weight > 0)) continue;
      patches.push({ points, end: area += weight });
    }
  }
  const out: [number, number][] = [];
  for (let i = 0, patch = 0; i < count && patches.length; i++) {
    const at = area * (i + 0.5) / count;
    while (patch + 1 < patches.length && (patches[patch]?.end ?? Infinity) < at) patch++;
    const [a, b, c] = patches[patch]?.points ?? [];
    if (!a || !b || !c) break;
    const u = Math.sqrt((0.5 + i * 0.6180339887498949) % 1);
    const v = (0.5 + i * 0.4142135623730951) % 1;
    const x = (1 - u) * a[0] + u * (1 - v) * b[0] + u * v * c[0];
    const y = (1 - u) * a[1] + u * (1 - v) * b[1] + u * v * c[1];
    if (x >= 0 && x <= 1 && y >= 0 && y <= 1) out.push([x, y]);
  }
  return out;
}

function markSilhouette(camera: CameraFrame, solid: readonly Vec3[], covered: Uint8Array): void {
  const [nx, ny] = COVERAGE_GRID, pts: [number, number][] = [];
  for (const p of projectPoints([...solid], camera)) {
    if (!Number.isFinite(p[0]) || !Number.isFinite(p[1])) return;
    pts.push([p[0], p[1]]);
  }
  pts.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const chain = (input: [number, number][]): [number, number][] => {
    const out: [number, number][] = [];
    for (const q of input) {
      for (let a = out.at(-2), b = out.at(-1); a && b && (b[0] - a[0]) * (q[1] - a[1]) - (b[1] - a[1]) * (q[0] - a[0]) <= 0; a = out.at(-2), b = out.at(-1)) out.pop();
      out.push(q);
    }
    out.pop();
    return out;
  };
  const hull = pts.length < 3 ? pts : [...chain(pts), ...chain([...pts].reverse())];
  if (hull.length < 3) return;
  let y0 = Infinity, y1 = -Infinity;
  for (const q of hull) {
    if (q[1] < y0) y0 = q[1];
    if (q[1] > y1) y1 = q[1];
  }
  const top = Math.max(0, Math.ceil(y0 * ny - 0.5));
  const bottom = Math.min(ny - 1, Math.floor(y1 * ny - 0.5));
  for (let j = top; j <= bottom; j++) {
    const y = (j + 0.5) / ny;
    let xl = Infinity, xr = -Infinity;
    for (const [k, a] of hull.entries()) {
      const b = hull[(k + 1) % hull.length] ?? a;
      if ((a[1] - y) * (b[1] - y) > 0) continue;
      const x = Math.abs(b[1] - a[1]) < 1e-12 ? null : a[0] + (y - a[1]) / (b[1] - a[1]) * (b[0] - a[0]);
      for (const v of x === null ? [a[0], b[0]] : [x]) {
        if (v < xl) xl = v;
        if (v > xr) xr = v;
      }
    }
    const i0 = Math.max(0, Math.ceil(xl * nx - 0.5));
    const i1 = Math.min(nx - 1, Math.floor(xr * nx - 0.5));
    for (let i = i0, at = j * nx; i <= i1; i++) covered[at + i] = 1;
  }
}

export function frameCoverage(camera: CameraFrame, solids: Iterable<readonly Vec3[]>): number {
  const covered = new Uint8Array(COVERAGE_GRID[0] * COVERAGE_GRID[1]);
  for (const solid of solids) markSilhouette(camera, solid, covered);
  let count = 0;
  for (const flag of covered) count += flag;
  return count / covered.length;
}
