import type { Guide } from '../../core/guide.ts';
import { openPlaybackRig, type GeometryMeshes, type PlaybackRig } from './mesh_library.ts';
import type { Project } from './project.ts';
import type { LintFinding } from './hardware_lint.ts';
import type { CameraRig, MeshPlacements } from '../frames/camera_path.ts';
import { geometryTree, meshTree, releaseGeometryTrees, type Bounds, type MeshNode, type MeshTree } from '../frames/mesh_visibility.ts';
import { numAt } from '../checked.ts';
import { round, type Vec3 as V } from './vec.ts';
import { into, memoWeak } from './util.ts';
import { rowIds } from '../numeric.ts';

export const PLAYED_INSTANTS = 32;
export const PAST_SEAT_MM = 0.3;
export const EDGE_STEP_MM = 1.5;
const SAME_POSE_MM = 0.01, BOX_GAP_MM = 0.05, POINT_TRIPLES = 16;

export interface PlayedOverlapRun {
  findings: LintFinding[];
  steps: number;
  pairs: number;
  samples: string[];
  ms: number
}
export type PlayedRig = Pick<CameraRig, 'steps' | 'admits' | 'moving' | 'motionKey' | 'measurable' | 'placements'>;
export type TreeOf = (geomId: string) => MeshTree | null;

export async function playedOverlaps(project: Pick<Project, 'dataset' | 'root'> & Partial<Pick<Project, 'occ'>>, guide: Guide, samples: readonly string[], joinOf: ReadonlyMap<string, string>, keys?: ReadonlySet<string>, shared?: PlaybackRig): Promise<PlayedOverlapRun> {
  const t0 = performance.now();
  const playback = shared ?? await openPlaybackRig(project, guide, { requireLibrary: true });
  if (!playback?.library) return { findings: [], steps: 0, pairs: 0, samples: playback ? playback.rigCodes(samples) : [], ms: playback ? Math.round(performance.now() - t0) : 0 };
  const codes = playback.rigCodes(samples);
  const library = playback.library;
  const name = (key: string): string => {
    const id = key.replace(/^occ\|/, '');
    return project.occ?.get(id)?.name ?? id;
  };
  try {
    return { ...readPlayedOverlaps(playback.rig, geomId => geometryTree(library, geomId), library, codes, joinOf, name, keys), samples: codes, ms: Math.round(performance.now() - t0) };
  } finally {
    if (!shared) playback.close();
    releaseGeometryTrees(library);
  }
}

export function readPlayedOverlaps(rig: PlayedRig, treeOf: TreeOf, library: GeometryMeshes, codes: readonly string[], joinOf: ReadonlyMap<string, string>, name: (key: string) => string, keys?: ReadonlySet<string>): { findings: LintFinding[]; steps: number; pairs: number } {
  const found = new Map<string, LintFinding>();
  const clouds = new Map<string, MeshTree>(), paths = new Map<string, Track['path'][]>(), measuredPairs = new Map<string, { depth: number; seat: number; at: number; tested: number }>();
  const pointsOf = (geomId: string): MeshTree => into(clouds, geomId, () => surfacePoints(library(geomId)?.tris));
  const instants = Array.from({ length: PLAYED_INSTANTS + 1 }, (_, k) => k / PLAYED_INSTANTS);
  const r2 = (v: number): number => round(v, 2);
  let measured = 0, pairsTested = 0;
  const steps = rig.steps().map((step, index) => ({ key: String(step['key'] ?? ''), index, read: new Set<string>() })).filter(step => !keys || keys.has(step.key));
  for (const code of codes) {
    for (const { key, index, read } of steps) {
      if (found.has(key) || !rig.admits(code, index)) continue;
      const motion = rig.motionKey(code, index);
      if (motion !== null && read.has(motion)) continue;
      if (motion !== null) read.add(motion);
      const movers = rig.moving(code, index).filter(k => rig.measurable(k));
      if (movers.length < 2) continue;
      const poses = instants.map(t => rig.placements(code, index, t, movers));
      const tracks = movers.map(key => trackOf(key, poses, paths)), sig = tracks.map(track => track.path.id).join();
      if (read.has(sig)) continue;
      read.add(sig);
      measured++;
      const worst: { a: string; b: string; depth: number; seat: number; at: number }[] = [];
      tracks.forEach((a, i) => {
        for (const b of tracks.slice(i + 1)) if (boxesMeet(a.swept, b.swept)) {
          const { depth, seat, at, tested } = into(measuredPairs, `${a.path.id},${b.path.id}`, () => pairOverlap(a.poses, b.poses, treeOf, pointsOf));
          pairsTested += tested;
          if (depth > seat + PAST_SEAT_MM) worst.push({ a: a.key, b: b.key, depth, seat, at: instants[at] as number });
        }
      });
      if (!worst.length) continue;
      worst.sort((x, y) => (y.depth - y.seat) - (x.depth - x.seat));
      const top = worst[0] as typeof worst[number], join = joinOf.get(key);
      found.set(key, {
        code: 'PLAYED_PASS_THROUGH', ...(join ? { join } : {}), sample: code, subject: key, warning: true,
        message: `${key}: ${name(top.a)} and ${name(top.b)} pass ${r2(top.depth)} mm into each other at ${Math.round(top.at * 100)} percent of the step as the Builder plays it${top.seat > 0.05 ? ` (${r2(top.seat)} mm where the step starts or ends them)` : ''}${worst.length > 1 ? `, and ${worst.length - 1} more moving pairs` : ''}: the check sweeps the motion the graph states, the reader sees this one`,
        measured: `${r2(top.depth)} mm deep at ${Math.round(top.at * 100)} percent of the step, ${r2(top.seat)} mm at its start or end`,
        expected: `two parts moving in one step no more than ${PAST_SEAT_MM} mm deeper into each other than where the step starts or ends them, at every played instant`,
        score: top.depth - top.seat + worst.length / 1000,
        alternatives: ['play the parts in the order and slots the graph checks: a held fastener with its carrier, a stack deepest first in each configuration, or the moves in batches of their own'],
        detail: { step: key, sample: code, pairs: worst.slice(0, 6).map(w => ({ a: name(w.a), aOccurrence: w.a.replace(/^occ\|/, ''), b: name(w.b), bOccurrence: w.b.replace(/^occ\|/, ''), depth: r2(w.depth), seat: r2(w.seat), at: r2(w.at) })), moversRead: movers.length },
      });
    }
  }
  return { findings: steps.flatMap(({ key }) => found.get(key) ?? []).sort((a, b) => b.score - a.score), steps: measured, pairs: pairsTested };
}

const boxesMeet = ([a0, a1]: MeshPlacements['box'], [b0, b1]: MeshPlacements['box']): boolean => a0[0] < b1[0] - BOX_GAP_MM && b0[0] < a1[0] - BOX_GAP_MM && a0[1] < b1[1] - BOX_GAP_MM && b0[1] < a1[1] - BOX_GAP_MM && a0[2] < b1[2] - BOX_GAP_MM && b0[2] < a1[2] - BOX_GAP_MM;
interface Track { key: string; path: { id: string; numbers: number[] }; poses: (MeshPlacements | undefined)[]; swept: [V, V] }
function trackOf(key: string, frames: readonly Map<string, MeshPlacements>[], paths: Map<string, Track['path'][]>): Track {
  const poses = frames.map(frame => frame.get(key)), swept: [V, V] = [[Infinity, Infinity, Infinity], [-Infinity, -Infinity, -Infinity]];
  for (const pose of poses) if (pose) for (const a of [0, 1, 2] as const) {
    swept[0][a] = Math.min(swept[0][a], pose.box[0][a]);
    swept[1][a] = Math.max(swept[1][a], pose.box[1][a]);
  }
  const name = [key, ...new Set(poses.map(pose => pose?.meshes.map(mesh => mesh.geomId).join() ?? ''))].join('|'), known = into(paths, name, () => []);
  const numbers = poses.flatMap(pose => pose ? [pose.meshes.length, ...pose.meshes.flatMap(mesh => mesh.matrix)] : [-1]);
  let path = known.find(other => other.numbers.length === numbers.length && other.numbers.every((v, i) => v === numbers[i] || (Number.isNaN(v) && Number.isNaN(numbers[i]))));
  if (!path) known.push(path = { id: `${name}#${known.length}`, numbers });
  return { key, poses, swept, path };
}
function pairOverlap(a: Track['poses'], b: Track['poses'], treeOf: TreeOf, pointsOf: TreeOf): { depth: number; seat: number; at: number; tested: number } {
  const [sa, sb, ea, eb] = [a[0], b[0], a.at(-1), b.at(-1)], out = { depth: 0, seat: 0, at: 0, tested: 0 };
  if (!ea?.meshes.length || !eb?.meshes.length || !sa || !sb) return out;
  for (let k = 1; k < PLAYED_INSTANTS; k++) {
    const pa = a[k], pb = b[k];
    if (!pa || !pb || !boxesMeet(pa.box, pb.box) || samePose(pa, pb, ea, eb) || samePose(pa, pb, sa, sb)) continue;
    out.tested++;
    const now = pairDepth(pa, pb, treeOf, pointsOf, Math.max(out.depth, PAST_SEAT_MM));
    if (now) Object.assign(out, { depth: now, at: k });
  }
  if (out.depth) out.seat = Math.max(...[[ea, eb], [sa, sb]].map(([x, y]) => x && y && boxesMeet(x.box, y.box) ? pairDepth(x, y, treeOf, pointsOf) : 0));
  return out;
}
const carry = (m: readonly number[], x: number, y: number, z: number): V => [
  (m[0] as number) * x + (m[4] as number) * y + (m[8] as number) * z + (m[12] as number),
  (m[1] as number) * x + (m[5] as number) * y + (m[9] as number) * z + (m[13] as number),
  (m[2] as number) * x + (m[6] as number) * y + (m[10] as number) * z + (m[14] as number),
];
const PROBES: readonly V[] = [[0, 0, 0], [100, 0, 0], [0, 100, 0], [0, 0, 100]];
function samePose(a: MeshPlacements, b: MeshPlacements, endA: MeshPlacements, endB: MeshPlacements): boolean {
  const ma = a.meshes[0];
  const mb = b.meshes[0];
  const na = endA.meshes[0];
  const nb = endB.meshes[0];
  return !!ma && !!mb && !!na && !!nb && PROBES.every(probe => {
    const now = carry(mb.inverse, ...carry(ma.matrix, ...probe));
    const then = carry(nb.inverse, ...carry(na.matrix, ...probe));
    return Math.hypot(now[0] - then[0], now[1] - then[1], now[2] - then[2]) <= SAME_POSE_MM;
  });
}

export function surfacePoints(tris: Float64Array | undefined): MeshTree {
  const points: number[] = [], cells: number[] = [];
  const cell = (v: number): number => { const at = Math.abs(v) * 1000, n = Math.abs(at % 1 - 0.5) < 1e-3 ? Math.round(Number(Math.abs(v).toFixed(3)) * 1000) : Math.round(at); return v < 0 ? -n - 0.5 : n; };
  const push = (x: number, y: number, z: number): void => { points.push(x, y, z); cells.push(cell(x), cell(y), cell(z)); };
  if (tris) for (let i = 0; i + 8 < tris.length; i += 9) for (let e = 0; e < 3; e++) {
    const s = i + e * 3, t = i + ((e + 1) % 3) * 3, px = numAt(tris, s), py = numAt(tris, s + 1), pz = numAt(tris, s + 2), qx = numAt(tris, t), qy = numAt(tris, t + 1), qz = numAt(tris, t + 2);
    push(px, py, pz);
    const len = Math.hypot(qx - px, qy - py, qz - pz);
    if (len > 2 * EDGE_STEP_MM) for (let k = 1, n = Math.floor(len / EDGE_STEP_MM); k < n; k++) push(px + (qx - px) * k / n, py + (qy - py) * k / n, pz + (qz - pz) * k / n);
  }
  let next = 0;
  const first = rowIds(cells).map(id => id === next ? (next++, 1) : 0);
  const kept = points.filter((_, i) => first[Math.floor(i / 3)]);
  while (kept.length % 9) kept.push(...kept.slice(-3));
  return meshTree(kept, POINT_TRIPLES);
}

export function pairDepth(a: MeshPlacements, b: MeshPlacements, treeOf: TreeOf, pointsOf: TreeOf, over = 0): number {
  const depth = depthInside(a, b, treeOf, pointsOf, over);
  return depthInside(b, a, treeOf, pointsOf, Math.max(over, depth)) || depth;
}

const DIRS: V[] = ([[1, 0.0123, 0.0071], [0.0091, 1, 0.0137], [0.0113, 0.0067, 1]] as V[]).map(d => {
  const n = Math.hypot(...d);
  return [d[0] / n, d[1] / n, d[2] / n];
});

function depthInside(a: MeshPlacements, b: MeshPlacements, treeOf: TreeOf, pointsOf: TreeOf, over: number): number {
  const [low, high] = b.box;
  const targets = b.meshes.flatMap(mesh => {
    const tree = treeOf(mesh.geomId);
    return tree?.root ? [{ tree, root: tree.root, bounds: tree.root.bounds, mesh }] : [];
  });
  const last = targets.at(-1);
  let depth = over;
  const measure = (p: V): void => {
    if (p[0] <= low[0] || p[0] >= high[0] || p[1] <= low[1] || p[1] >= high[1] || p[2] <= low[2] || p[2] >= high[2]) return;
    for (const target of targets) {
      const { tree, root, bounds: bb } = target, q = carry(target.mesh.inverse, p[0], p[1], p[2]);
      if (q[0] <= bb[0] || q[0] >= bb[3] || q[1] <= bb[1] || q[1] >= bb[4] || q[2] <= bb[2] || q[2] >= bb[5]) continue;
      if (target === last && nearest(q, tree.tris, root, depth ** 2, true) < depth ** 2) continue;
      const first = crossesOdd(q, tree, 0);
      if (!(first === crossesOdd(q, tree, 1) ? first : crossesOdd(q, tree, 2))) continue;
      depth = Math.max(depth, Math.sqrt(nearest(q, tree.tris, root, Infinity, false)));
      return;
    }
  };
  for (const { geomId, matrix, inverse } of a.meshes) {
    const { root, tris } = pointsOf(geomId) ?? { root: null, tris: [] }, near = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity] as [number, number, number, number, number, number];
    for (const { bounds, mesh } of targets) for (let c = 0; c < 8; c++) carry(inverse, ...carry(mesh.matrix, bounds[c & 1 ? 3 : 0], bounds[c & 2 ? 4 : 1], bounds[c & 4 ? 5 : 2])).forEach((v, n) => {
      near[n as 0] = Math.min(near[n as 0], v - 1e-6);
      near[n + 3 as 3] = Math.max(near[n + 3 as 3], v + 1e-6);
    });
    const visit = (node: MeshNode): void => {
      const box = node.bounds;
      if (box[0] > near[3] || box[3] < near[0] || box[1] > near[4] || box[4] < near[1] || box[2] > near[5] || box[5] < near[2]) return;
      if (node.low && node.high) { visit(node.low); visit(node.high); return; }
      for (let i = node.from * 9; i < node.to * 9; i += 3) measure(carry(matrix, tris[i] as number, tris[i + 1] as number, tris[i + 2] as number));
    };
    if (root) visit(root);
  }
  return depth > over ? depth : 0;
}

interface Columns { low: [number, number]; per: [number, number]; side: number; starts: Uint32Array; list: Uint32Array }
const columnsOf = new WeakMap<MeshTree, Map<number, Columns>>();
function readColumns({ tris }: MeshTree, axis: 0 | 1 | 2): Columns {
  const d = DIRS[axis] as V, count = tris.length / 9, side = Math.max(1, Math.min(512, Math.ceil(Math.sqrt(count)))), spans = new Float64Array(count * 4);
  const low: [number, number] = [Infinity, Infinity], high: [number, number] = [-Infinity, -Infinity];
  for (let t = 0; t < count; t++) for (const n of [0, 1] as const) {
    const a = (axis + 1 + n) % 3, lean = (d[a] as number) / d[axis], at = [0, 3, 6].map(k => (tris[t * 9 + k + a] as number) - (tris[t * 9 + k + axis] as number) * lean), from = Math.min(...at) - 1e-6, to = Math.max(...at) + 1e-6;
    spans.set([from, to], t * 4 + n * 2);
    low[n] = Math.min(low[n], from);
    high[n] = Math.max(high[n], to);
  }
  const per: [number, number] = [side / (high[0] - low[0]), side / (high[1] - low[1])], starts = new Uint32Array(side * side + 1);
  const each = (visit: (cell: number, t: number) => void): void => {
    for (let t = 0; t < count; t++) {
      const [x0, x1, y0, y1] = [0, 1, 2, 3].map(k => { const n = (k >> 1) as 0 | 1; return Math.min(side - 1, Math.max(0, Math.floor(((spans[t * 4 + k] as number) - low[n]) * per[n]))); }) as [number, number, number, number];
      for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) visit(y * side + x, t);
    }
  };
  each(cell => { starts[cell + 1] = (starts[cell + 1] as number) + 1; });
  for (let c = 0; c < side * side; c++) starts[c + 1] = (starts[c + 1] as number) + (starts[c] as number);
  const list = new Uint32Array(starts[side * side] as number), next = starts.slice();
  each((cell, t) => { list[next[cell] as number] = t; next[cell] = (next[cell] as number) + 1; });
  return { low, per, side, starts, list };
}

function crossesOdd(p: V, tree: MeshTree, axis: 0 | 1 | 2): boolean {
  const { low, per, side, starts, list } = into(memoWeak(columnsOf, tree, () => new Map<number, Columns>()), axis, () => readColumns(tree, axis)), { tris } = tree, d = DIRS[axis] as V;
  const cell = (n: 0 | 1): number => { const a = (axis + 1 + n) % 3; return Math.floor(((p[a] as number) - p[axis] * ((d[a] as number) / d[axis]) - low[n]) * per[n]); };
  const x = cell(0), y = cell(1), [ox, oy, oz] = p, [dx, dy, dz] = d;
  if (!(x >= 0 && y >= 0 && x < side && y < side)) return false;
  let odd = false;
  for (let k = starts[y * side + x] as number, end = starts[y * side + x + 1] as number; k < end; k++) {
    const t = (list[k] as number) * 9, ax = tris[t] as number, ay = tris[t + 1] as number, az = tris[t + 2] as number;
    const e1x = tris[t + 3] as number - ax, e1y = tris[t + 4] as number - ay, e1z = tris[t + 5] as number - az, e2x = tris[t + 6] as number - ax, e2y = tris[t + 7] as number - ay, e2z = tris[t + 8] as number - az;
    const px = dy * e2z - dz * e2y, py = dz * e2x - dx * e2z, pz = dx * e2y - dy * e2x, det = e1x * px + e1y * py + e1z * pz;
    if (Math.abs(det) < 1e-12) continue;
    const inv = 1 / det, tx = ox - ax, ty = oy - ay, tz = oz - az, u = (tx * px + ty * py + tz * pz) * inv;
    if (u < 0 || u > 1) continue;
    const qx = ty * e1z - tz * e1y, qy = tz * e1x - tx * e1z, qz = tx * e1y - ty * e1x, v = (dx * qx + dy * qy + dz * qz) * inv;
    if (v >= 0 && u + v <= 1 && (e2x * qx + e2y * qy + e2z * qz) * inv > 1e-9) odd = !odd;
  }
  return odd;
}

function boxSquared(p: V, b: Bounds): number {
  const [x, y, z] = p, dx = x < b[0] ? b[0] - x : x > b[3] ? x - b[3] : 0, dy = y < b[1] ? b[1] - y : y > b[4] ? y - b[4] : 0, dz = z < b[2] ? b[2] - z : z > b[5] ? z - b[5] : 0;
  return dx * dx + dy * dy + dz * dz;
}

function nearest(p: V, tris: Float64Array, node: MeshNode, best: number, any: boolean): number {
  const { low, high } = node, limit = best;
  if (!low || !high) {
    for (let t = node.from * 9; t < node.to * 9 && !(any && best < limit); t += 9) best = Math.min(best, triangleSquared(p, tris, t));
    return best;
  }
  const dl = boxSquared(p, low.bounds), dh = boxSquared(p, high.bounds), lowFirst = dl <= dh;
  if (Math.min(dl, dh) < best) best = nearest(p, tris, lowFirst ? low : high, best, any);
  return Math.max(dl, dh) < best && !(any && best < limit) ? nearest(p, tris, lowFirst ? high : low, best, any) : best;
}

function triangleSquared(p: V, tris: Float64Array, t: number): number {
  const [px, py, pz] = p, ax = tris[t] as number, ay = tris[t + 1] as number, az = tris[t + 2] as number, bx = tris[t + 3] as number, by = tris[t + 4] as number, bz = tris[t + 5] as number, cx = tris[t + 6] as number, cy = tris[t + 7] as number, cz = tris[t + 8] as number;
  const abx = bx - ax, aby = by - ay, abz = bz - az, acx = cx - ax, acy = cy - ay, acz = cz - az, apx = px - ax, apy = py - ay, apz = pz - az;
  const off = (x: number, y: number, z: number): number => x * x + y * y + z * z;
  const d1 = abx * apx + aby * apy + abz * apz, d2 = acx * apx + acy * apy + acz * apz;
  if (d1 <= 0 && d2 <= 0) return off(apx, apy, apz);
  const bpx = px - bx, bpy = py - by, bpz = pz - bz, d3 = abx * bpx + aby * bpy + abz * bpz, d4 = acx * bpx + acy * bpy + acz * bpz;
  if (d3 >= 0 && d4 <= d3) return off(bpx, bpy, bpz);
  const vc = d1 * d4 - d3 * d2;
  if (vc <= 0 && d1 >= 0 && d3 <= 0) {
    const v = d1 / (d1 - d3);
    return off(apx - v * abx, apy - v * aby, apz - v * abz);
  }
  const cpx = px - cx, cpy = py - cy, cpz = pz - cz, d5 = abx * cpx + aby * cpy + abz * cpz, d6 = acx * cpx + acy * cpy + acz * cpz;
  if (d6 >= 0 && d5 <= d6) return off(cpx, cpy, cpz);
  const vb = d5 * d2 - d1 * d6;
  if (vb <= 0 && d2 >= 0 && d6 <= 0) {
    const w = d2 / (d2 - d6);
    return off(apx - w * acx, apy - w * acy, apz - w * acz);
  }
  const va = d3 * d6 - d5 * d4;
  if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) {
    const w = (d4 - d3) / ((d4 - d3) + (d5 - d6));
    return off(bpx - w * (cx - bx), bpy - w * (cy - by), bpz - w * (cz - bz));
  }
  const den = 1 / (va + vb + vc), v = vb * den, w = vc * den;
  return off(apx - (abx * v + acx * w), apy - (aby * v + acy * w), apz - (abz * v + acz * w));
}
