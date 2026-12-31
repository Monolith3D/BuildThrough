import {
  CameraFrame, ISO, MESH_RAY_EPS_MM, MESH_RAY_SAMPLE_FLOOR, bboxCorners, boundsOfPoints, cross, framedPoints, norm, projectPoints, rayForFrame, rayTriangleDistance, sub, transformPoint, unit, unrotate, type Framed
} from './camera_frame.ts';
import type { Vec3 } from './camera_frame.ts';
import { numAt } from '../checked.ts';
import { into, memoWeak } from '../joins/util.ts';
import { segmentHits } from './propose_cameras.ts';
import type { CameraStop, MeshPlacements } from './camera_path.ts';
import type { GeometryMeshes } from '../joins/mesh_library.ts';

export const VISIBILITY_GRID = 5;
export const VISIBILITY_HITS = 25;
export const EXPOSED_END_ASPECT = 2;
const VISIBILITY_GRID_MAX = 32, LEAF_TRIANGLES = 4, PICTURE_GRID = [32, 24] as const;
const WORLD_OUTWARD: Vec3 = [...ISO];
const WORLD_RIGHT = unit(cross([0, 1, 0], WORLD_OUTWARD));
const WORLD_UP = cross(WORLD_OUTWARD, WORLD_RIGHT);

export type Bounds = readonly [number, number, number, number, number, number];
const PLACES = 2 ** 26;
export class MeshNode {
  readonly bounds: Bounds;
  readonly axis: 0 | 1 | 2;
  readonly from: number;
  readonly to: number;
  private readonly cells: Float64Array;
  private readonly leaf: number;
  private halves: readonly [MeshNode, MeshNode] | null | undefined;
  constructor(cells: Float64Array, from: number, to: number, leaf: number) {
    const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
    for (let i = from * 9; i < to * 9; i++) {
      const v = cells[i] as number, a = i % 3;
      if (v < (lo[a] as number)) lo[a] = v;
      if (v > (hi[a] as number)) hi[a] = v;
    }
    const [x = 0, y = 0, z = 0] = hi.map((v, a) => v - (lo[a] as number));
    this.bounds = [...lo, ...hi] as unknown as Bounds;
    this.axis = x >= y && x >= z ? 0 : y >= z ? 1 : 2;
    this.cells = cells;
    this.from = from;
    this.to = to;
    this.leaf = leaf;
  }
  get low(): MeshNode | undefined { return this.split?.[0]; }
  get high(): MeshNode | undefined { return this.split?.[1]; }
  private get split(): readonly [MeshNode, MeshNode] | null {
    if (this.halves !== undefined) return this.halves;
    const { cells, from, to, axis, bounds, leaf } = this, count = to - from;
    if (count <= leaf) return this.halves = null;
    const low = bounds[axis], wide = 3 * (bounds[axis + 3 as 3] - low) || 1, half = from + (count >> 1), part = new Float64Array(count), was = cells.slice(from * 9, to * 9);
    for (let i = 0; i < count; i++) {
      const t = i * 9 + axis, along = (was[t] as number) - low + ((was[t + 3] as number) - low) + ((was[t + 6] as number) - low);
      part[i] = Math.floor(along / wide * (PLACES - 1)) * PLACES + i;
    }
    part.sort();
    for (let i = 0; i < count; i++) {
      const source = (part[i] as number) % PLACES * 9;
      for (let k = 0; k < 9; k++) cells[(from + i) * 9 + k] = was[source + k] as number;
    }
    return this.halves = [new MeshNode(cells, from, half, leaf), new MeshNode(cells, half, to, leaf)];
  }
}
export class MeshTree {
  readonly root: MeshNode | null;
  readonly cells: Float64Array;
  private whole = false;
  constructor(tris: ArrayLike<number>, leaf: number) {
    this.cells = Float64Array.from(tris);
    this.root = tris.length >= 9 ? new MeshNode(this.cells, 0, Math.floor(tris.length / 9), leaf) : null;
  }
  get tris(): Float64Array {
    const open = this.whole || !this.root ? [] : [this.root];
    for (let node = open.pop(); node; node = open.pop()) if (node.low && node.high) open.push(node.low, node.high);
    this.whole = true;
    return this.cells;
  }
}
export interface PlacedMesh { tree: MeshTree; inverse: readonly number[]; matrix?: readonly number[] }
export interface MeshScene {
  boxes: ReadonlyMap<string, readonly [Vec3, Vec3]>;
  meshes(key: string): PlacedMesh[] | null;
  corners?(key: string): readonly Vec3[] | null
}

export const stopCamera = ({ target, eye, world, projection }: Pick<CameraStop, 'eye' | 'target' | 'world'> & { projection?: CameraStop['projection'] }): CameraFrame => new CameraFrame({
  target: [...target], position: [...eye], right: unrotate(world, WORLD_RIGHT), up: unrotate(world, WORLD_UP), outward: unrotate(world, WORLD_OUTWARD), distance: norm(sub(eye, target)), orthographic: projection === 'orthographic',
});

export const meshTree = (tris: ArrayLike<number>, leaf = LEAF_TRIANGLES): MeshTree => new MeshTree(tris, leaf);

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
      const distance = rayTriangleDistance(origin, direction, mesh.cells, node.from, node.to);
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
    const o = transformPoint(origin, inverse);
    const tip = transformPoint([origin[0] + direction[0], origin[1] + direction[1], origin[2] + direction[2]], inverse);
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
  const corners = bboxCorners(box), depths = projectPoints(corners, camera).map(([, , depth]) => depth - camera.near);
  const ahead = corners.flatMap((corner, i): Vec3[] => numAt(depths, i) > 0 ? [corner] : [1, 2, 4].flatMap((edge): Vec3[] => {
    const other = corners[i ^ edge] as Vec3, reach = numAt(depths, i ^ edge);
    return reach > 0 ? [corner.map((v, a) => numAt(other, a) + (v - numAt(other, a)) * reach / (reach - numAt(depths, i))) as Vec3] : [];
  }));
  if (!ahead.length) return null;
  for (const [x, y, d] of projectPoints(ahead, camera)) {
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
  const { target, position, outward, distance, near, orthographic } = camera, right = unit(cross(Math.abs(outward[2]) < 0.99 ? [0, 0, 1] : [0, 1, 0], outward));
  return new CameraFrame({ target, position, outward, right, up: cross(outward, right), distance, near, orthographic });
}

const together = (keys: string | readonly string[], scene: MeshScene): { keys: readonly string[]; box: readonly [Vec3, Vec3] | null } => {
  const list = typeof keys === 'string' ? [keys] : keys, boxes = list.flatMap(key => { const box = scene.boxes.get(key); return box ? [box] : []; });
  return { keys: list, box: boundsOfPoints(boxes.flat()) };
};

export const framed = (camera: CameraFrame, subject: string | readonly string[], scene: MeshScene): Framed | null =>
  framedPoints(together(subject, scene).keys.flatMap(key => { const corners = scene.corners?.(key), box = scene.boxes.get(key); return corners?.length ? [...corners] : box ? bboxCorners(box) : []; }), camera);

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

export function meshHiddenShare(camera: CameraFrame, subject: string | readonly string[], blockers: Iterable<string>, scene: MeshScene, within?: readonly [Vec3, Vec3], attribute = false): { share: number; rays: number; by?: Record<string, number> } | null {
  const unit = together(subject, scene), own = unit.keys.flatMap(key => scene.meshes(key) ?? []), box = within ?? unit.box;
  if (!own.some(mesh => mesh.tree.root) || !box) return null;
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
    if (!other || unit.keys.includes(key)) continue;
    const seen = projectedBox(sampler, other);
    if (seen && (seen[0] < x1 && seen[2] > x0 && seen[1] < y1 && seen[3] > y0 && seen[4] < far)) others.push({ key, box: other });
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

function rectInPicture(camera: CameraFrame, box: readonly [Vec3, Vec3]): ReturnType<typeof screenRect> {
  const rect = screenRect(box, camera);
  return rect && rect[0] < 1 && rect[1] < 1 && rect[2] > 0 && rect[3] > 0 ? rect : null;
}
export const encloses = (at: Vec3, part: readonly PlacedMesh[]): boolean => ([[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]] as const).every(way => partHit(at, [...way], part, Infinity, true) !== null);
export const inPicture = (camera: CameraFrame, box: readonly [Vec3, Vec3]): boolean => rectInPicture(camera, box) !== null;

export function pictureLooks(camera: CameraFrame, groups: readonly ReadonlySet<string>[], scene: MeshScene): { fill: number; looks: { area: number; seen: number | null; by: Record<string, number> }[] } {
  const parts = [...scene.boxes].flatMap(([key, box]) => { const rect = rectInPicture(camera, box); return rect ? [{ key, box, rect }] : []; }).sort((a, b) => a.rect[4] - b.rect[4]);
  const [across, down] = PICTURE_GRID, looks = groups.map((): { met: number; seen: number; by: Record<string, number> } => ({ met: 0, seen: 0, by: {} }));
  let filled = 0;
  for (let ix = 0; ix < across; ix++) for (let iy = 0; iy < down; iy++) {
    const x = (ix + 0.5) / across, y = (iy + 0.5) / down, [origin, direction] = nearRay(camera, x, y);
    const crossed = parts.filter(({ rect: [x0, y0, x1, y1] }) => x >= x0 && x <= x1 && y >= y0 && y <= y1);
    const nearest = (own?: ReadonlySet<string>): { at: number; who: string | null } => {
      let at = Infinity, who: string | null = null;
      for (const { key, box } of crossed) {
        const hit = (own && !own.has(key)) || !segmentHits(origin, direction, at, box) ? null : partHit(origin, direction, scene.meshes(key) ?? [], at);
        if (hit !== null) { at = hit; who = key; }
      }
      return { at, who };
    };
    const front = nearest();
    if (front.who === null) continue;
    filled++;
    for (const [i, look] of looks.entries()) {
      const own = nearest(groups[i]);
      if (own.who === null) continue;
      look.met++;
      if (front.at >= own.at - MESH_RAY_EPS_MM) look.seen++; else look.by[front.who] = (look.by[front.who] ?? 0) + 1;
    }
  }
  return { fill: filled / (across * down), looks: looks.map(({ met, seen, by }) => ({ area: met / (across * down), seen: met ? seen / met : null, by })) };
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
      const points = projectPoints([0, 3, 6].map(k => { const p: Vec3 = [numAt(tree.tris, t + k), numAt(tree.tris, t + k + 1), numAt(tree.tris, t + k + 2)]; return matrix ? transformPoint(p, matrix) : p; }), camera);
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
