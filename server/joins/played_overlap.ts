import { openPlaybackRig, type GeometryMeshes, type PlaybackRig } from './mesh_library.ts';
import type { Project } from './project.ts';
import type { LintFinding } from './hardware_lint.ts';
import type { CameraRig, MeshPlacements } from '../frames/camera_path.ts';
import type { MeshNode, MeshTree } from '../frames/mesh_visibility.ts';
import { dot, round, sub, type Vec3 as V } from './vec.ts';
import { into } from './util.ts';

type Json = Record<string, unknown>;
export const PLAYED_INSTANTS = 32;
export const PAST_SEAT_MM = 0.3;
export const EDGE_STEP_MM = 1.5;
const SAME_POSE_MM = 0.01, BOX_GAP_MM = 0.05;

export interface PlayedOverlapRun {
  findings: LintFinding[];
  steps: number;
  pairs: number;
  samples: string[];
  ms: number
}
export type PlayedRig = Pick<CameraRig, 'steps' | 'admits' | 'scene' | 'measurable' | 'placements'> & Partial<Pick<CameraRig, 'moving' | 'motionKey'>>;
export type TreeOf = (geomId: string) => MeshTree | null;

export async function playedOverlaps(project: Pick<Project, 'dataset' | 'root'> & Partial<Pick<Project, 'occ'>>, doc: Json, samples: readonly string[], joinOf: ReadonlyMap<string, string>, keys?: ReadonlySet<string>, shared?: PlaybackRig): Promise<PlayedOverlapRun> {
  const t0 = performance.now();
  const playback = shared ?? await openPlaybackRig(project, doc, { requireLibrary: true });
  if (!playback?.library) return { findings: [], steps: 0, pairs: 0, samples: playback ? playback.rigCodes(samples) : [], ms: playback ? Math.round(performance.now() - t0) : 0 };
  const visibility = await import('../frames/mesh_visibility.ts');
  const codes = playback.rigCodes(samples);
  const library = playback.library;
  const name = (key: string): string => {
    const id = key.replace(/^occ\|/, '');
    return project.occ?.get(id)?.name ?? id;
  };
  try {
    return { ...readPlayedOverlaps(playback.rig, geomId => visibility.geometryTree(library, geomId), library, codes, joinOf, name, keys), samples: codes, ms: Math.round(performance.now() - t0) };
  } finally {
    if (!shared) playback.close();
    visibility.releaseGeometryTrees(library);
  }
}

export function readPlayedOverlaps(rig: PlayedRig, treeOf: TreeOf, library: GeometryMeshes, codes: readonly string[], joinOf: ReadonlyMap<string, string>, name: (key: string) => string, keys?: ReadonlySet<string>): { findings: LintFinding[]; steps: number; pairs: number } {
  const found = new Map<string, LintFinding>();
  const points = new Map<string, Float64Array>();
  const pointsOf = (geomId: string): Float64Array => into(points, geomId, () => surfacePoints(library(geomId)?.tris));
  const instants = Array.from({ length: PLAYED_INSTANTS + 1 }, (_, k) => k / PLAYED_INSTANTS);
  const r2 = (v: number): number => round(v, 2);
  let measured = 0, pairsTested = 0;
  for (const [index, step] of rig.steps().entries()) {
    const key = String(step['key'] ?? '');
    if (keys && !keys.has(key)) continue;
    const readSets = new Set<string>(), seenMotion = new Set<string>();
    for (const code of codes) {
      if (found.has(key)) break;
      if (!rig.admits(code, index)) continue;
      const movers = (rig.moving ? rig.moving(code, index) : rig.scene(code, index).moving).filter(k => rig.measurable(k));
      if (movers.length < 2) continue;
      const preKey = rig.motionKey ? rig.motionKey(code, index, movers) : null;
      if (preKey !== null) {
        if (seenMotion.has(preKey)) continue;
        seenMotion.add(preKey);
      }
      const poses = instants.map(t => rig.placements(code, index, t, movers));
      const sig = trajectoryKey(movers, poses);
      if (readSets.has(sig)) continue;
      readSets.add(sig);
      measured++;
      const start = poses[0] as Map<string, MeshPlacements>;
      const end = poses[PLAYED_INSTANTS] as Map<string, MeshPlacements>;
      const worst: { a: string; b: string; depth: number; seat: number; at: number }[] = [];
      for (let i = 0; i < movers.length; i++) for (let j = i + 1; j < movers.length; j++) {
        const a = movers[i] as string;
        const b = movers[j] as string;
        const ea = end.get(a);
        const eb = end.get(b);
        const sa = start.get(a);
        const sb = start.get(b);
        if (!ea?.meshes.length || !eb?.meshes.length || !sa || !sb) continue;
        let seat: number | null = null, deepest = { depth: 0, at: 0 };
        for (const [k, pose] of poses.entries()) {
          const pa = pose.get(a), pb = pose.get(b);
          if (!pa || !pb || k === 0 || k === PLAYED_INSTANTS || !boxesMeet(pa.box, pb.box) || samePose(pa, pb, ea, eb) || samePose(pa, pb, sa, sb)) continue;
          pairsTested++;
          const now = pairDepth(pa, pb, treeOf, pointsOf, Math.max(deepest.depth, PAST_SEAT_MM));
          if (!now) continue;
          seat ??= Math.max(boxesMeet(ea.box, eb.box) ? pairDepth(ea, eb, treeOf, pointsOf) : 0, boxesMeet(sa.box, sb.box) ? pairDepth(sa, sb, treeOf, pointsOf) : 0);
          deepest = { depth: now, at: instants[k] as number };
        }
        if (seat !== null && deepest.depth > seat + PAST_SEAT_MM) worst.push({ a, b, depth: deepest.depth, seat, at: deepest.at });
      }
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
  return { findings: [...found.values()].sort((a, b) => b.score - a.score), steps: measured, pairs: pairsTested };
}

const boxesMeet = (a: readonly (readonly number[])[], b: readonly (readonly number[])[]): boolean => {
  const a0 = a[0];
  const a1 = a[1];
  const b0 = b[0];
  const b1 = b[1];
  return (a0?.[0] ?? 0) < (b1?.[0] ?? 0) - BOX_GAP_MM && (b0?.[0] ?? 0) < (a1?.[0] ?? 0) - BOX_GAP_MM
    && (a0?.[1] ?? 0) < (b1?.[1] ?? 0) - BOX_GAP_MM && (b0?.[1] ?? 0) < (a1?.[1] ?? 0) - BOX_GAP_MM
    && (a0?.[2] ?? 0) < (b1?.[2] ?? 0) - BOX_GAP_MM && (b0?.[2] ?? 0) < (a1?.[2] ?? 0) - BOX_GAP_MM;
};
const trajectoryKey = (movers: readonly string[], poses: readonly Map<string, MeshPlacements>[]): string =>
  JSON.stringify([...movers].sort().map(m => [m, poses.map(pose => pose.get(m)?.meshes.map(mesh => [mesh.geomId, mesh.matrix.map(v => (v === 0 ? 0 : Number.isFinite(v) ? v : String(v)))]) ?? null)]));
const carry = (m: readonly number[], x: number, y: number, z: number): V => [
  (m[0] ?? 0) * x + (m[4] ?? 0) * y + (m[8] ?? 0) * z + (m[12] ?? 0),
  (m[1] ?? 0) * x + (m[5] ?? 0) * y + (m[9] ?? 0) * z + (m[13] ?? 0),
  (m[2] ?? 0) * x + (m[6] ?? 0) * y + (m[10] ?? 0) * z + (m[14] ?? 0),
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

export function surfacePoints(tris: Float64Array | undefined): Float64Array {
  if (!tris) return new Float64Array(0);
  const out: number[] = [], seen = new Set<string>();
  const push = (x: number, y: number, z: number): void => {
    const id = `${x.toFixed(3)},${y.toFixed(3)},${z.toFixed(3)}`;
    if (!seen.has(id)) {
      seen.add(id);
      out.push(x, y, z);
    }
  };
  for (let i = 0; i + 8 < tris.length; i += 9) for (let e = 0; e < 3; e++) {
    const s = i + e * 3, t = i + ((e + 1) % 3) * 3;
    const px = tris[s] ?? 0;
    const py = tris[s + 1] ?? 0;
    const pz = tris[s + 2] ?? 0;
    const qx = tris[t] ?? 0;
    const qy = tris[t + 1] ?? 0;
    const qz = tris[t + 2] ?? 0;
    push(px, py, pz);
    const len = Math.hypot(qx - px, qy - py, qz - pz);
    if (len > 2 * EDGE_STEP_MM) for (let k = 1, n = Math.floor(len / EDGE_STEP_MM); k < n; k++) push(px + (qx - px) * k / n, py + (qy - py) * k / n, pz + (qz - pz) * k / n);
  }
  return Float64Array.from(out);
}

export function pairDepth(a: MeshPlacements, b: MeshPlacements, treeOf: TreeOf, pointsOf: (geomId: string) => Float64Array, over = 0): number {
  const depth = depthInside(a, b, treeOf, pointsOf, over);
  return depthInside(b, a, treeOf, pointsOf, Math.max(over, depth)) || depth;
}

const DIRS: V[] = ([[1, 0.0123, 0.0071], [0.0091, 1, 0.0137], [0.0113, 0.0067, 1]] as V[]).map(d => {
  const n = Math.hypot(...d);
  return [d[0] / n, d[1] / n, d[2] / n];
});

const APART = 3 * 32;
function depthInside(a: MeshPlacements, b: MeshPlacements, treeOf: TreeOf, pointsOf: (geomId: string) => Float64Array, over: number): number {
  const [low, high] = b.box;
  const targets = b.meshes.flatMap(mesh => {
    const tree = treeOf(mesh.geomId);
    return tree?.root ? [{ root: tree.root, inverse: mesh.inverse }] : [];
  });
  const last = targets.at(-1);
  let depth = over;
  for (const mesh of a.meshes) {
    const pts = pointsOf(mesh.geomId), m = mesh.matrix;
    for (let from = 0; from < APART; from += 3) for (let i = from; i + 2 < pts.length; i += APART) {
      const p = carry(m, pts[i] ?? 0, pts[i + 1] ?? 0, pts[i + 2] ?? 0);
      if (p[0] <= low[0] || p[0] >= high[0] || p[1] <= low[1] || p[1] >= high[1] || p[2] <= low[2] || p[2] >= high[2]) continue;
      for (const target of targets) {
        const { root, inverse } = target;
        const q = carry(inverse, ...p), bb = root.bounds;
        if (q[0] <= (bb[0] ?? 0) || q[0] >= (bb[3] ?? 0) || q[1] <= (bb[1] ?? 0) || q[1] >= (bb[4] ?? 0) || q[2] <= (bb[2] ?? 0) || q[2] >= (bb[5] ?? 0)) continue;
        if (target === last && within(q, root, depth ** 2)) continue;
        const [one, two, three] = DIRS as [V, V, V], odd = (d: V): boolean => crossings(q, d, root) % 2 === 1, first = odd(one);
        if (!(first === odd(two) ? first : odd(three))) continue;
        depth = Math.max(depth, Math.sqrt(nearestSquared(q, root)));
        break;
      }
    }
  }
  return depth > over ? depth : 0;
}

function crossings(p: V, d: V, node: MeshNode): number {
  const b = node.bounds;
  let t0 = 0, t1 = Infinity;
  for (let a = 0; a < 3; a++) {
    const o = p[a] as number;
    const inv = 1 / (d[a] as number);
    const u = ((b[a] ?? 0) - o) * inv;
    const v = ((b[a + 3] ?? 0) - o) * inv;
    t0 = Math.max(t0, Math.min(u, v));
    t1 = Math.min(t1, Math.max(u, v));
    if (t0 > t1) return 0;
  }
  if (!node.triangles) return (node.low ? crossings(p, d, node.low) : 0) + (node.high ? crossings(p, d, node.high) : 0);
  let n = 0;
  for (const [A, B, C] of node.triangles) {
    const e1x = B[0] - A[0];
    const e1y = B[1] - A[1];
    const e1z = B[2] - A[2];
    const e2x = C[0] - A[0];
    const e2y = C[1] - A[1];
    const e2z = C[2] - A[2];
    const px = d[1] * e2z - d[2] * e2y;
    const py = d[2] * e2x - d[0] * e2z;
    const pz = d[0] * e2y - d[1] * e2x;
    const det = e1x * px + e1y * py + e1z * pz;
    if (Math.abs(det) < 1e-12) continue;
    const inv = 1 / det;
    const tx = p[0] - A[0];
    const ty = p[1] - A[1];
    const tz = p[2] - A[2];
    const u = (tx * px + ty * py + tz * pz) * inv;
    if (u < 0 || u > 1) continue;
    const qx = ty * e1z - tz * e1y;
    const qy = tz * e1x - tx * e1z;
    const qz = tx * e1y - ty * e1x;
    const v = (d[0] * qx + d[1] * qy + d[2] * qz) * inv;
    if (v >= 0 && u + v <= 1 && (e2x * qx + e2y * qy + e2z * qz) * inv > 1e-9) n++;
  }
  return n;
}

function boxSquared(p: V, b: Float64Array): number {
  let s = 0;
  for (let a = 0; a < 3; a++) {
    const lo = b[a] ?? 0;
    const hi = b[a + 3] ?? 0;
    const v = p[a] as number;
    const d = v < lo ? lo - v : v > hi ? v - hi : 0;
    s += d * d;
  }
  return s;
}

function within(p: V, node: MeshNode, squared: number): boolean {
  if (node.triangles) return node.triangles.some(([a, b, c]) => pointTriangleSquared(p, a, b, c) < squared);
  const { low, high } = node, dl = low ? boxSquared(p, low.bounds) : Infinity, dh = high ? boxSquared(p, high.bounds) : Infinity, [near, far] = dl <= dh ? [low, high] : [high, low];
  return (!!near && Math.min(dl, dh) < squared && within(p, near, squared)) || (!!far && Math.max(dl, dh) < squared && within(p, far, squared));
}

function nearestSquared(p: V, root: MeshNode): number {
  let best = Infinity;
  const visit = (node: MeshNode, dNode: number): void => {
    if (dNode >= best) return;
    if (node.triangles) {
      for (const [a, b, c] of node.triangles) {
        const d = pointTriangleSquared(p, a, b, c);
        if (d < best) best = d;
      }
      return;
    }
    const dl = node.low ? boxSquared(p, node.low.bounds) : Infinity;
    const dh = node.high ? boxSquared(p, node.high.bounds) : Infinity;
    if (dl <= dh) {
      if (node.low) visit(node.low, dl);
      if (node.high) visit(node.high, dh);
    }
    else {
      if (node.high) visit(node.high, dh);
      if (node.low) visit(node.low, dl);
    }
  };
  visit(root, boxSquared(p, root.bounds));
  return best;
}

function pointTriangleSquared(p: V, a: readonly number[], b: readonly number[], c: readonly number[]): number {
  const A: V = [a[0] ?? 0, a[1] ?? 0, a[2] ?? 0];
  const B: V = [b[0] ?? 0, b[1] ?? 0, b[2] ?? 0];
  const C: V = [c[0] ?? 0, c[1] ?? 0, c[2] ?? 0];
  const ab = sub(B, A);
  const ac = sub(C, A);
  const ap = sub(p, A);
  const sq = (x: V): number => dot(x, x);
  const d1 = dot(ab, ap), d2 = dot(ac, ap);
  if (d1 <= 0 && d2 <= 0) return sq(ap);
  const bp = sub(p, B);
  const d3 = dot(ab, bp);
  const d4 = dot(ac, bp);
  if (d3 >= 0 && d4 <= d3) return sq(bp);
  const vc = d1 * d4 - d3 * d2;
  if (vc <= 0 && d1 >= 0 && d3 <= 0) {
    const v = d1 / (d1 - d3);
    return sq(sub(ap, [v * ab[0], v * ab[1], v * ab[2]]));
  }
  const cp = sub(p, C);
  const d5 = dot(ab, cp);
  const d6 = dot(ac, cp);
  if (d6 >= 0 && d5 <= d6) return sq(cp);
  const vb = d5 * d2 - d1 * d6;
  if (vb <= 0 && d2 >= 0 && d6 <= 0) {
    const w = d2 / (d2 - d6);
    return sq(sub(ap, [w * ac[0], w * ac[1], w * ac[2]]));
  }
  const va = d3 * d6 - d5 * d4;
  if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) {
    const w = (d4 - d3) / ((d4 - d3) + (d5 - d6));
    return sq(sub(bp, [w * (C[0] - B[0]), w * (C[1] - B[1]), w * (C[2] - B[2])]));
  }
  const den = 1 / (va + vb + vc);
  const v = vb * den;
  const w = vc * den;
  return sq(sub(ap, [ab[0] * v + ac[0] * w, ab[1] * v + ac[1] * w, ab[2] * v + ac[2] * w]));
}
