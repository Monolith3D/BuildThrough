import fs from 'node:fs';
import path from 'node:path';
import { readGlb, type GlbScene } from '../glb.ts';
import { numAt } from '../checked.ts';
import { meshTree, type Bounds, type MeshNode, type MeshTree } from '../frames/mesh_visibility.ts';
import { eigh3, type Mat } from '../numeric.ts';
import { componentObjects } from '../../pipeline/project_manifest.ts';
import { manifestParts } from '../json_value.ts';
import { meshNodesForObject } from '../studio_geometry_meshes.ts';
import { registryRow, rowFolder, type Connection, type Project, type Seat } from './project.ts';
import { sourceFile } from '../project_files.ts';
import { into, memoWeak, pushTo as pushMap } from './util.ts';
import { add, boxesOverlap, cross, dot, extentAlong, invertRigid, len, orthoBasis, scale, sub, transformDir, transformPoint, unit, type Vec3 } from './vec.ts';

export interface FaceGroup { geometry: string; mesh: number; ranges: [number, number][] }
export interface PartMesh { mesh: number; vertices: Float64Array; faces: ArrayLike<number> }
export interface HoleEnd { at: Vec3; outward: Vec3; state: 'open' | 'closed' }
export interface Hole {
  groups: string[];
  mesh: number;
  diameter: number;
  axis: Vec3;
  from: Vec3;
  to: Vec3;
  length: number;
  coverageDeg: number;
  residualMm: number;
  ends: [HoleEnd, HoleEnd]
}
export interface Revolved {
  axis: Vec3;
  centre: Vec3;
  low: number;
  high: number;
  head: 'low' | 'high' | null;
  shaftRadius: number
}
interface Wall {
  axis: Vec3;
  point: Vec3;
  radius: number;
  residual: number;
  bore: boolean;
  t0: number;
  t1: number;
  angles: number[]
}
export interface Library {
  groups: Map<string, [string, FaceGroup][]>;
  meshes: (geomId: string) => PartMesh[];
  holes: Map<string, Hole[]>;
  revolved: Map<string, Revolved | null>;
  groupCount: number
}
type SeatRay = { dir: Vec3; outline: number; reach: number; from: number };

const ROUND_DEG = 300;
const SLACK_DEG = 15;
const FLAT_SHARE = 0.02;
const SPREAD_SHARE = 0.1;
const FRAGMENT_SPREAD = 0.002;
const JOIN_FLOOR_MM = 0.005;
const JOIN_RESIDUALS = 1.5;
const PARALLEL = Math.cos(3 * Math.PI / 180);
const HEAD_RATIO = 1.2;
const END_QUARTER = 0.25;
const SEATED_SLACK_MM = 1;
const SEATED_RAYS = 8;
const SEATED_LEVELS = [0.25, 0.5, 0.75];
const SEATED_AROUND_SHARE = 0.5;
const SEATED_OPENING_RAYS = 3;
const SEATED_OPENING_STEP = Math.PI / 36;
const SEATED_OPENING_MAX = 2 * Math.PI / 3;

const canonical = (d: Vec3): Vec3 => {
  const k = [0, 1, 2].reduce((best, i) => Math.abs(d[i as 0] ?? 0) > Math.abs(d[best as 0] ?? 0) ? i : best, 0);
  return (d[k as 0] ?? 0) < 0 ? scale(d, -1) : d;
};
const vertex = (m: PartMesh, i: number): Vec3 => [m.vertices[i * 3] ?? NaN, m.vertices[i * 3 + 1] ?? NaN, m.vertices[i * 3 + 2] ?? NaN];
const corner = (m: PartMesh, tri: number, k: number): number => Number(m.faces[tri * 3 + k] ?? -1);
const det3 = (q: number[][]): number => {
  const e = (i: number, j: number): number => q[i]?.[j] ?? 0;
  return e(0, 0) * (e(1, 1) * e(2, 2) - e(1, 2) * e(2, 1)) - e(0, 1) * (e(1, 0) * e(2, 2) - e(1, 2) * e(2, 0)) + e(0, 2) * (e(1, 0) * e(2, 1) - e(1, 1) * e(2, 0));
};

export function groupTriangles(group: FaceGroup): number[] {
  const out: number[] = [];
  for (const [first, count] of group.ranges) for (let k = 0; k < count; k++) out.push(first + k);
  return out;
}

export function cylinderOf(mesh: PartMesh, tris: readonly number[], minSpread = SPREAD_SHARE): Wall | null {
  const C: number[][] = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
  const normals: { n: Vec3; area: number; centre: Vec3 }[] = [];
  const used = new Set<number>();
  let area = 0;
  for (const t of tris) {
    const ids = [corner(mesh, t, 0), corner(mesh, t, 1), corner(mesh, t, 2)];
    const [a, b, c] = ids.map(i => vertex(mesh, i)) as [Vec3, Vec3, Vec3];
    const n = cross(sub(b, a), sub(c, a)), twice = len(n);
    if (!(twice > 0)) continue;
    const u = scale(n, 1 / twice), w = twice / 2;
    for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) (C[i] as number[])[j] = ((C[i] as number[])[j] ?? 0) + w * (u[i as 0] ?? 0) * (u[j as 0] ?? 0);
    area += w;
    normals.push({ n: u, area: w, centre: scale(add(add(a, b), c), 1 / 3) });
    for (const i of ids) used.add(i);
  }
  if (!(area > 0) || used.size < 6) return null;
  const { values, vectors } = eigh3(C);
  const along = (values[0] ?? 1) / area, across = (values[1] ?? 0) / area;
  if (along > Math.min(FLAT_SHARE, 0.25 * across) || across < minSpread) return null;
  const axis = canonical(unit([0, 1, 2].map(r => vectors[r]?.[0] ?? 0) as Vec3));
  const [u, w] = orthoBasis(axis);
  const pts = [...used].map(i => vertex(mesh, i));
  let sx = 0;
  let sy = 0;
  let sxx = 0;
  let syy = 0;
  let sxy = 0;
  let sxz = 0;
  let syz = 0;
  let sz = 0;
  for (const p of pts) {
    const x = dot(p, u);
    const y = dot(p, w);
    const z = x * x + y * y;
    sx += x;
    sy += y;
    sxx += x * x;
    syy += y * y;
    sxy += x * y;
    sxz += x * z;
    syz += y * z;
    sz += z;
  }
  const m = [[sxx, sxy, sx], [sxy, syy, sy], [sx, sy, pts.length]];
  const rhs = [sxz, syz, sz];
  const d0 = det3(m);
  if (!(Math.abs(d0) > 1e-18)) return null;
  const [D, E, F] = [0, 1, 2].map(c => det3(m.map((row, i) => row.map((x, j) => j === c ? rhs[i] ?? 0 : x))) / d0) as [number, number, number];
  const cx = D / 2;
  const cy = E / 2;
  const radius = Math.sqrt(F + cx * cx + cy * cy);
  if (!(radius > 0)) return null;
  const point = add(scale(u, cx), scale(w, cy)), angles: number[] = [];
  let squares = 0;
  let inward = 0;
  let t0 = Infinity;
  let t1 = -Infinity;
  for (const p of pts) {
    const x = dot(p, u) - cx;
    const y = dot(p, w) - cy;
    const h = dot(p, axis);
    squares += (Math.hypot(x, y) - radius) ** 2;
    angles.push(Math.atan2(y, x) * 180 / Math.PI);
    if (h < t0) t0 = h;
    if (h > t1) t1 = h;
  }
  for (const f of normals) {
    const off = sub(f.centre, point);
    inward += f.area * Math.sign(-dot(f.n, sub(off, scale(axis, dot(off, axis)))));
  }
  return { axis, point, radius, residual: Math.sqrt(squares / pts.length), bore: inward > 0.5 * area, t0, t1, angles };
}

function coverage(angles: readonly number[]): number {
  if (angles.length < 3) return 0;
  const a = angles.map(x => ((x % 360) + 360) % 360).sort((p, q) => p - q);
  let gap = (a[0] ?? 0) + 360 - (a[a.length - 1] ?? 0);
  for (let i = 1; i < a.length; i++) gap = Math.max(gap, (a[i] ?? 0) - (a[i - 1] ?? 0));
  return Math.max(0, Math.min(360, 360 - Math.max(0, gap - SLACK_DEG)));
}

const bvhCache = new WeakMap<PartMesh, MeshTree>();
const bvhOf = (m: PartMesh): MeshTree => memoWeak(bvhCache, m, () => {
  const tris: number[] = [];
  for (let t = 0, count = Math.floor(m.faces.length / 3); t < count; t++) for (let k = 0; k < 3; k++) tris.push(...vertex(m, corner(m, t, k)));
  return meshTree(tris);
});

function nearestHit(meshes: readonly PartMesh[], origin: Vec3, dir: Vec3, reach: number): { along: number; facing: boolean } | null {
  let best: number | null = null, facing = false;
  const inv: Vec3 = [1 / dir[0], 1 / dir[1], 1 / dir[2]];
  const crosses = (b: Bounds): boolean => {
    let t0 = 1e-6, t1 = best ?? reach;
    for (let a = 0; a < 3; a++) {
      const lo = b[a as 0] - 1e-6;
      const hi = b[a + 3 as 3] + 1e-6;
      const o = origin[a as 0];
      const d = dir[a as 0];
      if (d === 0) {
        if (o < lo || o > hi) return false;
        continue;
      }
      const u = (lo - o) * inv[a as 0], v = (hi - o) * inv[a as 0];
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
  const visit = (node: MeshNode, tris: Float64Array): void => {
    if (!crosses(node.bounds)) return;
    if (!node.low) {
      const point = (at: number): Vec3 => [numAt(tris, at), numAt(tris, at + 1), numAt(tris, at + 2)];
      for (let t = node.from * 9; t < node.to * 9; t += 9) {
        const a = point(t), b = point(t + 3), c = point(t + 6);
        const e1 = sub(b, a);
        const e2 = sub(c, a);
        const h = cross(dir, e2);
        const det = dot(e1, h);
        if (Math.abs(det) < 1e-14) continue;
        const s = sub(origin, a), u = dot(s, h) / det;
        if (u < -1e-9 || u > 1 + 1e-9) continue;
        const q = cross(s, e1), v = dot(dir, q) / det;
        if (v < -1e-9 || u + v > 1 + 1e-9) continue;
        const along = dot(e2, q) / det;
        if (along > 1e-6 && along <= reach && (best === null || along < best)) {
          best = along;
          facing = dot(cross(e1, e2), dir) < 0;
        }
      }
      return;
    }
    const [first, second] = dir[node.axis] >= 0 ? [node.low, node.high] : [node.high, node.low];
    if (first) visit(first, tris);
    if (second) visit(second, tris);
  };
  for (const m of meshes) {
    const { root, tris } = bvhOf(m);
    if (root) visit(root, tris);
  }
  return best === null ? null : { along: best, facing };
}

const seatedMemo = new WeakMap<readonly PartMesh[], WeakMap<Seat, WeakMap<Seat, boolean>>>();
export function seatedWithin(part: Seat, holder: Seat, meshes: readonly PartMesh[]): boolean {
  if (!meshes.length) return false;
  return memoWeak(memoWeak(memoWeak(seatedMemo, meshes, () => new WeakMap()), part, () => new WeakMap()), holder, () => measureSeated(part, holder, meshes));
}

function measureSeated(part: Seat, holder: Seat, meshes: readonly PartMesh[]): boolean {
  if (!boxesOverlap(part.box, holder.box, SEATED_SLACK_MM)) return false;
  const axes: Vec3[] = part.local ? [0, 1, 2].map(j => unit([0, 1, 2].map(i => part.world[i]?.[j] ?? 0) as Vec3)) : [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
  const box = part.local ?? part.box;
  const size = [0, 1, 2].map(k => (box.max[k] ?? 0) - (box.min[k] ?? 0));
  const middle = [0, 1, 2].map(k => ((box.min[k] ?? 0) + (box.max[k] ?? 0)) / 2) as Vec3;
  const centre = part.local ? transformPoint(part.world, middle) : middle;
  const back = invertRigid(holder.world);
  for (let k = 0; k < 3; k++) {
    const i = (k + 1) % 3;
    const j = (k + 2) % 3;
    const [u, w, along] = [axes[i] as Vec3, axes[j] as Vec3, axes[k] as Vec3];
    const ray = (a: number): SeatRay => {
      const c = Math.cos(a), s = Math.sin(a);
      const outline = Math.min(Math.abs(c) > 1e-9 ? (size[i] ?? 0) / 2 / Math.abs(c) : Infinity, Math.abs(s) > 1e-9 ? (size[j] ?? 0) / 2 / Math.abs(s) : Infinity);
      return { dir: unit(transformDir(back, add(scale(u, c), scale(w, s)))), outline, reach: outline + SEATED_SLACK_MM, from: SEATED_AROUND_SHARE * outline };
    };
    const held = (origin: Vec3, r: SeatRay): boolean => {
      const hit = nearestHit(meshes, origin, r.dir, r.reach);
      return !!hit && hit.facing && hit.along >= r.from;
    };
    const ring = Array.from({ length: SEATED_RAYS }, (_, n) => ray(2 * Math.PI * n / SEATED_RAYS));
    for (const f of SEATED_LEVELS) {
      const origin = transformPoint(back, add(centre, scale(along, (f - 0.5) * (size[k] ?? 0))));
      const closed = ring.map(r => held(origin, r));
      if (closed.every(Boolean) || oneOpening(closed, origin, ray, held)) return true;
    }
  }
  return false;
}

const enclosures = new WeakMap<readonly PartMesh[], Map<string, 'bore' | 'open' | 'unproven'>>();
export const receiverEnclosure = (part: Seat, holder: Seat, meshes: readonly PartMesh[], axis: Vec3): 'bore' | 'open' | 'unproven' =>
  into(memoWeak(enclosures, meshes, () => new Map()), [...part.center, ...part.box.min, ...part.box.max, ...holder.world.flat(), ...axis].map(v => Object.is(v, -0) ? '-0' : String(v)).join(','), () => measureEnclosure(part, holder, meshes, axis));

function measureEnclosure(part: Seat, holder: Seat, meshes: readonly PartMesh[], axis: Vec3): 'bore' | 'open' | 'unproven' {
  if (!meshes.length || meshes.reduce((n, m) => n + m.faces.length / 3, 0) > 200000) return 'unproven';
  const back = invertRigid(holder.world), normal = unit(transformDir(back, axis));
  const u = unit(cross(normal, Math.abs(normal[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0]));
  const v = cross(normal, u);
  const range = extentAlong(part.box, axis);
  const section = (world: Vec3): 'bore' | 'open' | 'unproven' => {
    const origin = transformPoint(back, world);
    const edges = new Map<string, [string, string]>();
    const points = new Map<string, [number, number]>();
    const eps = 1e-5;
    const key = (p: Vec3): string => {
      const d = sub(p, origin);
      const xy: [number, number] = [dot(d, u), dot(d, v)];
      const k = xy.map(x => Math.round(x / eps)).join(',');
      points.set(k, xy);
      return k;
    };
    for (const mesh of meshes) for (let t = 0, nTri = Math.floor(mesh.faces.length / 3); t < nTri; t++) {
      const tri = [0, 1, 2].map(k => vertex(mesh, corner(mesh, t, k)));
      const ds = tri.map(p => dot(sub(p, origin), normal));
      if (ds.every(d => Math.abs(d) < eps)) return 'unproven';
      const hits: Vec3[] = [];
      for (let n = 0; n < 3; n++) {
        const a = tri[n];
        const b = tri[(n + 1) % 3];
        const da = ds[n];
        const db = ds[(n + 1) % 3];
        if (!a || !b || da === undefined || db === undefined) continue;
        if (Math.abs(da) < eps) hits.push(a);
        if (da * db < 0 && Math.abs(da) >= eps && Math.abs(db) >= eps) hits.push(add(a, scale(sub(b, a), da / (da - db))));
      }
      const unique = [...new Set(hits.map(key))];
      if (unique.length === 2) {
        const [a, b] = unique;
        if (a && b && a !== b) edges.set(a < b ? `${a}|${b}` : `${b}|${a}`, [a, b]);
      }
      else if (unique.length > 2) return 'unproven';
    }
    if (!edges.size || edges.size > 4096) return 'unproven';
    const neighbours = new Map<string, string[]>();
    for (const [a, b] of edges.values()) {
      pushMap(neighbours, a, b);
      pushMap(neighbours, b, a);
    }
    if ([...neighbours.values()].some(n => n.length !== 2)) return 'unproven';
    const segments = [...edges.values()];
    const orient = (a: readonly number[], b: readonly number[], c: readonly number[]): number => ((b[0] ?? 0) - (a[0] ?? 0)) * ((c[1] ?? 0) - (a[1] ?? 0)) - ((b[1] ?? 0) - (a[1] ?? 0)) * ((c[0] ?? 0) - (a[0] ?? 0));
    let work = 0;
    for (let i = 0; i < segments.length; i++) for (let j = i + 1; j < segments.length; j++) {
      if (++work > 1000000) return 'unproven';
      const x = segments[i], y = segments[j];
      if (!x || !y || x.some(p => y.includes(p))) continue;
      const a = points.get(x[0]);
      const b = points.get(x[1]);
      const c = points.get(y[0]);
      const d = points.get(y[1]);
      if (!a || !b || !c || !d) return 'unproven';
      if ([0, 1].some(k => Math.max(a[k] ?? 0, b[k] ?? 0) < Math.min(c[k] ?? 0, d[k] ?? 0) - eps || Math.max(c[k] ?? 0, d[k] ?? 0) < Math.min(a[k] ?? 0, b[k] ?? 0) - eps)) continue;
      if (orient(a, b, c) * orient(a, b, d) <= 0 && orient(c, d, a) * orient(c, d, b) <= 0) return 'unproven';
    }
    const unseen = new Set(neighbours.keys());
    let count = 0;
    while (unseen.size) {
      const start = unseen.values().next().value;
      if (start === undefined) break;
      const loop: [number, number][] = [];
      let at = start, prior = '';
      do {
        if (!unseen.delete(at)) return 'unproven';
        const p = points.get(at);
        const next = (neighbours.get(at) ?? []).find(q => q !== prior);
        if (!p || next === undefined) return 'unproven';
        loop.push(p);
        prior = at;
        at = next;
      } while (at !== start);
      let inside = false;
      for (let n = 0; n < loop.length; n++) {
        const a = loop[n], b = loop[(n + 1) % loop.length];
        if (!a || !b) continue;
        if (Math.abs(a[0] * b[1] - a[1] * b[0]) <= eps * Math.hypot(b[0] - a[0], b[1] - a[1]) && a[0] * b[0] + a[1] * b[1] <= eps * eps) return 'unproven';
        if ((a[1] > 0) !== (b[1] > 0) && a[0] + (b[0] - a[0]) * (-a[1]) / (b[1] - a[1]) > 0) inside = !inside;
      }
      if (inside) count++;
    }
    return count === 0 ? 'open' : count % 2 === 0 ? 'bore' : 'unproven';
  };
  const center = dot(part.center, axis);
  const answers = [0.31, 0.5, 0.69].map(f => section(add(part.center, scale(axis, range[0] + f * (range[1] - range[0]) - center))));
  return answers.includes('bore') ? 'bore' : answers.every(a => a === 'open') ? 'open' : 'unproven';
}

function oneOpening(closed: readonly boolean[], origin: Vec3, ray: (a: number) => SeatRay, held: (origin: Vec3, r: SeatRay) => boolean): boolean {
  const n = closed.length, open = closed.filter(c => !c).length;
  if (!open || open > SEATED_OPENING_RAYS) return false;
  const starts = closed.flatMap((c, m) => c && !closed[(m + 1) % n] ? [m] : []);
  if (starts.length !== 1) return false;
  const step = 2 * Math.PI / n;
  const from = (starts[0] ?? 0) * step;
  const to = from + (open + 1) * step;
  const free: boolean[] = [];
  for (let a = from + SEATED_OPENING_STEP; a < to - 1e-9; a += SEATED_OPENING_STEP) free.push(!held(origin, ray(a)));
  const first = free.indexOf(true), last = free.lastIndexOf(true);
  return first >= 0 && free.slice(first, last + 1).every(Boolean) && (last - first + 1) * SEATED_OPENING_STEP <= SEATED_OPENING_MAX + 1e-9;
}

export function holesOf(meshes: readonly PartMesh[], groups: readonly [string, FaceGroup][]): Hole[] {
  type Piece = { id: string; mesh: number; tris: number[]; wall: Wall };
  type Run = Wall & { groups: string[]; mesh: number };
  const pieces: Piece[] = [];
  for (const [id, group] of [...groups].sort((a, b) => a[0].localeCompare(b[0]))) {
    const mesh = meshes.find(m => m.mesh === group.mesh);
    if (!mesh) continue;
    const tris = groupTriangles(group);
    const wall = cylinderOf(mesh, tris, FRAGMENT_SPREAD);
    if (wall?.bore && wall.residual <= 0.002 + 0.02 * wall.radius) pieces.push({ id, mesh: group.mesh, tris, wall });
  }
  const parent = pieces.map((_, i) => i);
  const root = (i: number): number => {
    let r = i;
    while (parent[r] !== r) r = parent[r] ?? r;
    parent[i] = r;
    return r;
  };
  const joins = (a: Wall, b: Wall): boolean => {
    const cos = dot(a.axis, b.axis);
    const tol = JOIN_FLOOR_MM + JOIN_RESIDUALS * (a.residual + b.residual);
    if (Math.abs(cos) < 1 - 1e-3 || Math.abs(a.radius - b.radius) > tol || len(cross(sub(b.point, a.point), a.axis)) > tol) return false;
    const [b0, b1] = cos > 0 ? [b.t0, b.t1] : [-b.t1, -b.t0];
    return b0 <= a.t1 + 0.05 && b1 >= a.t0 - 0.05;
  };
  for (let i = 0; i < pieces.length; i++) for (let j = i + 1; j < pieces.length; j++) {
    const a = pieces[i], b = pieces[j];
    if (a && b && a.mesh === b.mesh && joins(a.wall, b.wall)) parent[root(j)] = root(i);
  }
  const sets = new Map<number, Piece[]>();
  pieces.forEach((p, i) => pushMap(sets, root(i), p));
  const runs: Run[] = [];
  const whole = (mesh: PartMesh, set: Piece[]): Run | null => {
    const wall = cylinderOf(mesh, set.flatMap(p => p.tris));
    return wall?.bore && wall.residual <= 0.002 + 0.02 * wall.radius ? { ...wall, groups: set.map(p => p.id), mesh: mesh.mesh } : null;
  };
  for (const set of sets.values()) {
    const mesh = meshes.find(m => m.mesh === set[0]?.mesh);
    if (!mesh) continue;
    const joined = whole(mesh, set);
    if (joined) runs.push(joined);
    else for (const piece of set) {
      const alone = whole(mesh, [piece]);
      if (alone) runs.push(alone);
    }
  }
  const out: Hole[] = [];
  for (const r of runs) {
    const covered = coverage(r.angles);
    if (covered < ROUND_DEG) continue;
    const at = (t: number): Vec3 => add(r.point, scale(r.axis, t));
    const middle = at((r.t0 + r.t1) / 2);
    const reach = (r.t1 - r.t0) / 2 + Math.max(0.3, r.radius);
    const end = (sign: 1 | -1): HoleEnd => ({
      at: at(sign < 0 ? r.t0 : r.t1), outward: scale(r.axis, sign),
      state: nearestHit(meshes, middle, scale(r.axis, sign), reach) === null ? 'open' : 'closed',
    });
    out.push({ groups: r.groups.sort(), mesh: r.mesh, diameter: 2 * r.radius, axis: r.axis, from: at(r.t0), to: at(r.t1), length: r.t1 - r.t0, coverageDeg: covered, residualMm: r.residual, ends: [end(-1), end(1)] });
  }
  return out.sort((a, b) => a.from[0] - b.from[0] || a.from[1] - b.from[1] || a.from[2] - b.from[2]);
}

export function revolvedOf(vertices: Float64Array, axisIn: Vec3, head: Vec3 | null): Revolved | null {
  const axis = unit(axisIn);
  const [u, w] = orthoBasis(axis);
  const count = Math.floor(vertices.length / 3);
  if (count < 4) return null;
  const pt = (i: number): Vec3 => [vertices[i * 3] ?? 0, vertices[i * 3 + 1] ?? 0, vertices[i * 3 + 2] ?? 0];
  let ulo = Infinity;
  let uhi = -Infinity;
  let wlo = Infinity;
  let whi = -Infinity;
  let low = Infinity;
  let high = -Infinity;
  for (let i = 0; i < count; i++) {
    const p = pt(i);
    const x = dot(p, u);
    const y = dot(p, w);
    const t = dot(p, axis);
    if (x < ulo) ulo = x;
    if (x > uhi) uhi = x;
    if (y < wlo) wlo = y;
    if (y > whi) whi = y;
    if (t < low) low = t;
    if (t > high) high = t;
  }
  const cu = (ulo + uhi) / 2;
  const cw = (wlo + whi) / 2;
  const length = high - low;
  if (!(length > 0)) return null;
  let reachLow = 0, reachHigh = 0;
  for (let i = 0; i < count; i++) {
    const p = pt(i);
    const t = dot(p, axis);
    const r = Math.hypot(dot(p, u) - cu, dot(p, w) - cw);
    if (t <= low + END_QUARTER * length && r > reachLow) reachLow = r;
    if (t >= high - END_QUARTER * length && r > reachHigh) reachHigh = r;
  }
  const side: 'low' | 'high' | null = head ? (dot(head, axis) > 0 ? 'high' : 'low')
    : reachHigh >= HEAD_RATIO * reachLow ? 'high' : reachLow >= HEAD_RATIO * reachHigh ? 'low' : null;
  return { axis, centre: add(scale(u, cu), scale(w, cw)), low, high, head: side, shaftRadius: side === 'high' ? reachLow : side === 'low' ? reachHigh : Math.min(reachLow, reachHigh) };
}

export interface ScrewInHole {
  offAxisMm: number;
  shaftDiameter: number;
  tipBeyondMm: number | null;
  headBeforeMm: number | null
}
export function screwInHole(hole: { from: Vec3; to: Vec3; axis: Vec3; diameter: number }, screw: Revolved, world: Mat): ScrewInHole | null {
  const axis = unit(transformDir(world, screw.axis));
  if (Math.abs(dot(axis, hole.axis)) < PARALLEL) return null;
  const point = transformPoint(world, screw.centre);
  const off = len(cross(sub(point, hole.from), hole.axis));
  if (off > Math.max(0.25, 0.3 * hole.diameter)) return null;
  const length = dot(sub(hole.to, hole.from), hole.axis);
  const param = (t: number): number => dot(sub(add(point, scale(axis, t)), hole.from), hole.axis);
  const lowAt = param(screw.low), highAt = param(screw.high);
  if (Math.max(lowAt, highAt) < 0 || Math.min(lowAt, highAt) > length) return null;
  if (!screw.head) return { offAxisMm: off, shaftDiameter: 2 * screw.shaftRadius, tipBeyondMm: null, headBeforeMm: null };
  const headAt = screw.head === 'high' ? highAt : lowAt, tipAt = screw.head === 'high' ? lowAt : highAt;
  const sign = tipAt >= headAt ? 1 : -1;
  return { offAxisMm: off, shaftDiameter: 2 * screw.shaftRadius, tipBeyondMm: (tipAt - (sign > 0 ? length : 0)) * sign, headBeforeMm: ((sign > 0 ? 0 : length) - headAt) * sign };
}

export type HoleFit = 'tap' | 'drill to clearance' | 'clearance';
export const holeFit = (holeDiameter: number, shaftDiameter: number, threads: boolean | null): HoleFit | null =>
  holeDiameter >= shaftDiameter - 0.05 ? 'clearance' : threads === null ? null : threads ? 'tap' : 'drill to clearance';

export function connectionRole(connections: readonly Connection[], screw: string, part: string): { role: string; status: string; threadsInto: string[]; clamps: string[] } | null {
  for (const c of connections) {
    const mine = c.members.some(m => m.occId === screw && m.role === 'fastener') ? c.members.find(m => m.occId === part) : undefined;
    if (mine) return { role: mine.role, status: c.status, threadsInto: c.members.filter(m => m.role === 'threaded-into').map(m => m.occId), clamps: c.members.filter(m => m.role === 'clamped').map(m => m.occId) };
  }
  return null;
}

const libraries = new Map<string, { stamp: string; library: Library }>();
const projectLibraries = new WeakMap<Pick<Project, 'dataset' | 'root'>, Library | null>();

export const faceLibrary = (project: Pick<Project, 'dataset' | 'root'>): Library | null => memoWeak(projectLibraries, project, () => loadFaceLibrary(project));

function loadFaceLibrary(project: Pick<Project, 'dataset' | 'root'>): Library | null {
  const row = registryRow(project.dataset, project.root);
  if (!row.manifest || !row.lib) return null;
  const manifestFile = sourceFile(project.root, row.manifest);
  const glbFile = sourceFile(project.root, row.lib);
  const groupsFile = path.join(rowFolder(row, project.root), 'face_groups.json');
  const files = [manifestFile, glbFile, groupsFile];
  if (!files.every(f => fs.existsSync(f))) return null;
  const stamp = files.map(f => {
    const s = fs.statSync(f);
    return `${f}:${s.mtimeMs}:${s.size}`;
  }).join('|');
  const known = libraries.get(glbFile);
  if (known?.stamp === stamp) return known.library;
  const doc = JSON.parse(fs.readFileSync(groupsFile, 'utf8')) as { groups?: Record<string, FaceGroup> };
  const groups = new Map<string, [string, FaceGroup][]>();
  for (const [id, g] of Object.entries(doc.groups ?? {})) {
    if (g && Array.isArray(g.ranges)) pushMap(groups, g.geometry, [id, { geometry: g.geometry, mesh: Number(g.mesh) || 0, ranges: g.ranges }]);
  }
  const manifest: unknown = JSON.parse(fs.readFileSync(manifestFile, 'utf8'));
  const objects = componentObjects(manifest), compOf = new Map<string, string>();
  for (const part of manifestParts(manifest)) {
    const geomId = String(part['geomId'] ?? '');
    const comp = String(part['comp'] ?? part['name'] ?? '');
    if (geomId && !compOf.has(geomId)) compOf.set(geomId, comp);
  }
  let scene: GlbScene | null = null;
  const cache = new Map<string, PartMesh[]>();
  const meshes = (geomId: string): PartMesh[] => into(cache, geomId, () => {
    const object = objects.get(compOf.get(geomId) ?? '');
    if (!object) return [];
    scene ??= readGlb(new Uint8Array(fs.readFileSync(glbFile)));
    try {
      return meshNodesForObject(scene, object).map(({ node, geometry, matrix }) => {
        const g = scene?.geometry.get(geometry);
        const vertices = new Float64Array(g?.vertices.length ?? 0);
        for (let i = 0; i < vertices.length / 3; i++) vertices.set(transformPoint(matrix, [g?.vertices[i * 3] ?? 0, g?.vertices[i * 3 + 1] ?? 0, g?.vertices[i * 3 + 2] ?? 0]), i * 3);
        return { mesh: Number(/--(\d+)$/.exec(node)?.[1] ?? 0), vertices, faces: g?.faces ?? new Int32Array(0) };
      });
    } catch { return []; }
  });
  const library: Library = { groups, meshes, holes: new Map(), revolved: new Map(), groupCount: Object.keys(doc.groups ?? {}).length };
  libraries.set(glbFile, { stamp, library });
  return library;
}

export const libraryHoles = (library: Library, geomId: string): Hole[] => into(library.holes, geomId, () => holesOf(library.meshes(geomId), library.groups.get(geomId) ?? []));

export const libraryRevolved = (library: Library, geomId: string, axis: Vec3, head: Vec3 | null): Revolved | null =>
  into(library.revolved, `${geomId}|${axis.map(x => x.toFixed(4)).join(',')}|${head ? head.map(x => x.toFixed(4)).join(',') : ''}`, () => {
    const meshes = library.meshes(geomId);
    const all = new Float64Array(meshes.reduce((n, m) => n + m.vertices.length, 0));
    let at = 0;
    for (const m of meshes) {
      all.set(m.vertices, at);
      at += m.vertices.length;
    }
    return revolvedOf(all, axis, head);
  });
