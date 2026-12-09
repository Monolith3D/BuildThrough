import { geometryMeshes } from './mesh_library.ts';
import { BUILDER_ROOT, matrixFileOf, registryRow } from './project.ts';
import type { Project } from './project.ts';
import type { LintFinding } from './hardware_lint.ts';
import type { CameraRig, MeshPlacements } from '../frames/camera_path.ts';
import type { GeometryMeshes } from './mesh_library.ts';
import type { MeshNode, MeshTree } from '../frames/mesh_visibility.ts';

type Json = Record<string, unknown>;
type V = [number, number, number];

export const PLAYED_INSTANTS = 32;
export const PAST_SEAT_MM = 0.3;
export const EDGE_STEP_MM = 1.5;
const SAME_POSE_MM = 0.01;
const BOX_GAP_MM = 0.05;

export interface PlayedOverlapRun { findings: LintFinding[]; steps: number; pairs: number; samples: string[]; ms: number }

export type PlayedRig = Pick<CameraRig, 'steps' | 'admits' | 'scene' | 'measurable' | 'placements'>;
export type TreeOf = (geomId: string) => MeshTree | null;

export async function playedOverlaps(project: Pick<Project, 'dataset' | 'root'> & Partial<Pick<Project, 'occ'>>, doc: Json, samples: readonly string[], joinOf: ReadonlyMap<string, string>, keys?: ReadonlySet<string>): Promise<PlayedOverlapRun> {
  const t0 = performance.now();
  const row = registryRow(project.dataset, project.root);
  if (!row.manifest || !row.lib) return { findings: [], steps: 0, pairs: 0, samples: [], ms: 0 };
  const pathTool = await import('../frames/camera_path.ts');
  const visibility = await import('../frames/mesh_visibility.ts');
  const fs = await import('node:fs');
  const { configCode, parseConfigCode } = await import('../../core/build-lanes.js');
  const matrixFile = matrixFileOf(row, project.root);
  const matrix = JSON.parse(fs.readFileSync(matrixFile, 'utf8')) as Parameters<typeof configCode>[0];
  const codes = [...new Set(samples.map(code => { const parsed = parseConfigCode(matrix, code); return parsed ? configCode(matrix, parsed) : null; }).filter((c): c is string => !!c))];
  const library = geometryMeshes(project, row.manifest, row.lib);
  if (!library) return { findings: [], steps: 0, pairs: 0, samples: codes, ms: Math.round(performance.now() - t0) };
  const rig = await pathTool.cameraRig(BUILDER_ROOT, project.root, project.dataset, doc);
  const name = (key: string): string => project.occ?.get(key.replace(/^occ\|/, ''))?.name ?? key.replace(/^occ\|/, '');
  try {
    const read = readPlayedOverlaps(rig, geomId => visibility.geometryTree(library, geomId), library, codes, joinOf, name, keys);
    return { ...read, samples: codes, ms: Math.round(performance.now() - t0) };
  } finally {
    rig.close();
    visibility.releaseGeometryTrees(library);
  }
}

export function readPlayedOverlaps(rig: PlayedRig, treeOf: TreeOf, library: GeometryMeshes, codes: readonly string[], joinOf: ReadonlyMap<string, string>, name: (key: string) => string, keys?: ReadonlySet<string>): { findings: LintFinding[]; steps: number; pairs: number } {
  const found = new Map<string, LintFinding>();
  const points = new Map<string, Float64Array>();
  const pointsOf = (geomId: string): Float64Array => { let known = points.get(geomId); if (!known) points.set(geomId, known = surfacePoints(library(geomId)?.tris)); return known; };
  let measured = 0, pairsTested = 0;
  const instants = Array.from({ length: PLAYED_INSTANTS + 1 }, (_, k) => k / PLAYED_INSTANTS);
  for (const [index, step] of rig.steps().entries()) {
    const key = String(step['key'] ?? '');
    if (keys && !keys.has(key)) continue;
    const readSets = new Set<string>();
    for (const code of codes) {
      if (found.has(key)) break;
      if (!rig.admits(code, index)) continue;
      const movers = rig.scene(code, index).moving.filter(k => rig.measurable(k));
      if (movers.length < 2) continue;
      const poses = instants.map(t => rig.placements(code, index, t, movers));
      const sig = trajectoryKey(movers, poses);
      if (readSets.has(sig)) continue;
      readSets.add(sig);
      measured++;
      const start = poses[0] as Map<string, MeshPlacements>, end = poses[PLAYED_INSTANTS] as Map<string, MeshPlacements>;
      const worst: { a: string; b: string; depth: number; seat: number; at: number; inside: number }[] = [];
      for (let i = 0; i < movers.length; i++) for (let j = i + 1; j < movers.length; j++) {
        const a = movers[i] as string, b = movers[j] as string, ea = end.get(a), eb = end.get(b), sa = start.get(a), sb = start.get(b);
        if (!ea || !eb || !sa || !sb || !ea.meshes.length || !eb.meshes.length) continue;
        let seat: number | null = null, deepest = { depth: 0, at: 0, inside: 0 };
        for (const [k, pose] of poses.entries()) {
          const pa = pose.get(a), pb = pose.get(b);
          if (!pa || !pb || !boxesMeet(pa.box, pb.box)) continue;
          if (k === 0 || k === PLAYED_INSTANTS || samePose(pa, pb, ea, eb) || samePose(pa, pb, sa, sb)) continue;
          pairsTested++;
          const now = pairDepth(pa, pb, treeOf, pointsOf);
          if (now.depth <= deepest.depth) continue;
          seat ??= Math.max(boxesMeet(ea.box, eb.box) ? pairDepth(ea, eb, treeOf, pointsOf).depth : 0, boxesMeet(sa.box, sb.box) ? pairDepth(sa, sb, treeOf, pointsOf).depth : 0);
          deepest = { depth: now.depth, at: instants[k] as number, inside: now.inside };
        }
        if (seat !== null && deepest.depth > seat + PAST_SEAT_MM) worst.push({ a, b, depth: deepest.depth, seat, at: deepest.at, inside: deepest.inside });
      }
      if (!worst.length) continue;
      worst.sort((x, y) => (y.depth - y.seat) - (x.depth - x.seat));
      const top = worst[0] as typeof worst[number], join = joinOf.get(key);
      const round = (v: number): number => Math.round(v * 100) / 100;
      found.set(key, {
        code: 'PLAYED_PASS_THROUGH', ...(join ? { join } : {}), sample: code, subject: key, warning: true,
        message: `${key}: ${name(top.a)} and ${name(top.b)} pass ${round(top.depth)} mm into each other at ${Math.round(top.at * 100)} percent of the step as the Builder plays it${top.seat > 0.05 ? ` (${round(top.seat)} mm where the step starts or ends them)` : ''}${worst.length > 1 ? `, and ${worst.length - 1} more moving pairs` : ''}: the check sweeps the motion the graph states, the reader sees this one`,
        measured: `${round(top.depth)} mm deep at ${Math.round(top.at * 100)} percent of the step, ${round(top.seat)} mm at its start or end`,
        expected: `two parts moving in one step no more than ${PAST_SEAT_MM} mm deeper into each other than where the step starts or ends them, at every played instant`,
        verify: `compile: lint no longer lists PLAYED_PASS_THROUGH on ${key}`,
        score: top.depth - top.seat + worst.length / 1000,
        alternatives: ['play the parts in the order and slots the graph checks: a held fastener with its carrier, a stack deepest first in each configuration, or the moves in batches of their own'],
        detail: {
          step: key, sample: code,
          pairs: worst.slice(0, 6).map(w => ({ a: name(w.a), aOccurrence: w.a.replace(/^occ\|/, ''), b: name(w.b), bOccurrence: w.b.replace(/^occ\|/, ''), depth: round(w.depth), seat: round(w.seat), at: round(w.at), pointsInside: w.inside })),
          moversRead: movers.length,
        },
      });
    }
  }
  return { findings: [...found.values()].sort((a, b) => b.score - a.score), steps: measured, pairs: pairsTested };
}

const boxesMeet = (a: readonly (readonly number[])[], b: readonly (readonly number[])[]): boolean => [0, 1, 2].every(i => (a[0]?.[i] ?? 0) < (b[1]?.[i] ?? 0) - BOX_GAP_MM && (b[0]?.[i] ?? 0) < (a[1]?.[i] ?? 0) - BOX_GAP_MM);

function trajectoryKey(movers: readonly string[], poses: readonly Map<string, MeshPlacements>[]): string {
  return JSON.stringify([...movers].sort().map(m => [
    m,
    poses.map(pose => pose.get(m)?.meshes.map(mesh => [mesh.geomId, mesh.matrix.map(v => (v === 0 ? 0 : Number.isFinite(v) ? v : String(v)))]) ?? null),
  ]));
}

function carry(m: readonly number[], x: number, y: number, z: number): V {
  return [(m[0] ?? 0) * x + (m[4] ?? 0) * y + (m[8] ?? 0) * z + (m[12] ?? 0), (m[1] ?? 0) * x + (m[5] ?? 0) * y + (m[9] ?? 0) * z + (m[13] ?? 0), (m[2] ?? 0) * x + (m[6] ?? 0) * y + (m[10] ?? 0) * z + (m[14] ?? 0)];
}

function samePose(a: MeshPlacements, b: MeshPlacements, endA: MeshPlacements, endB: MeshPlacements): boolean {
  const ma = a.meshes[0], mb = b.meshes[0], na = endA.meshes[0], nb = endB.meshes[0];
  if (!ma || !mb || !na || !nb) return false;
  for (const probe of [[0, 0, 0], [100, 0, 0], [0, 100, 0], [0, 0, 100]] as V[]) {
    const now = carry(mb.inverse, ...carry(ma.matrix, ...probe)), then = carry(nb.inverse, ...carry(na.matrix, ...probe));
    if (Math.hypot(now[0] - then[0], now[1] - then[1], now[2] - then[2]) > SAME_POSE_MM) return false;
  }
  return true;
}

export function surfacePoints(tris: Float64Array | undefined): Float64Array {
  if (!tris) return new Float64Array(0);
  const out: number[] = [], seen = new Set<string>();
  const push = (x: number, y: number, z: number): void => { const id = `${x.toFixed(3)},${y.toFixed(3)},${z.toFixed(3)}`; if (!seen.has(id)) { seen.add(id); out.push(x, y, z); } };
  for (let i = 0; i + 8 < tris.length; i += 9) for (let e = 0; e < 3; e++) {
    const s = i + e * 3, t = i + ((e + 1) % 3) * 3;
    const px = tris[s] ?? 0, py = tris[s + 1] ?? 0, pz = tris[s + 2] ?? 0, qx = tris[t] ?? 0, qy = tris[t + 1] ?? 0, qz = tris[t + 2] ?? 0;
    push(px, py, pz);
    const len = Math.hypot(qx - px, qy - py, qz - pz);
    if (len > 2 * EDGE_STEP_MM) { const n = Math.floor(len / EDGE_STEP_MM); for (let k = 1; k < n; k++) { const f = k / n; push(px + (qx - px) * f, py + (qy - py) * f, pz + (qz - pz) * f); } }
  }
  return Float64Array.from(out);
}

export function pairDepth(a: MeshPlacements, b: MeshPlacements, treeOf: TreeOf, pointsOf: (geomId: string) => Float64Array): { depth: number; inside: number } {
  const x = depthInside(a, b, treeOf, pointsOf), y = depthInside(b, a, treeOf, pointsOf);
  return { depth: Math.max(x.depth, y.depth), inside: x.inside + y.inside };
}

const DIRS: V[] = ([[1, 0.0123, 0.0071], [0.0091, 1, 0.0137], [0.0113, 0.0067, 1]] as V[]).map(d => { const n = Math.hypot(...d); return [d[0] / n, d[1] / n, d[2] / n]; });

function depthInside(a: MeshPlacements, b: MeshPlacements, treeOf: TreeOf, pointsOf: (geomId: string) => Float64Array): { depth: number; inside: number } {
  const [low, high] = b.box;
  const targets = b.meshes.flatMap(mesh => { const tree = treeOf(mesh.geomId); return tree?.root ? [{ tree, inverse: mesh.inverse }] : []; });
  let depth = 0, inside = 0;
  if (!targets.length) return { depth, inside };
  for (const mesh of a.meshes) {
    const pts = pointsOf(mesh.geomId), m = mesh.matrix;
    for (let i = 0; i + 2 < pts.length; i += 3) {
      const p = carry(m, pts[i] ?? 0, pts[i + 1] ?? 0, pts[i + 2] ?? 0);
      if (p[0] <= low[0] || p[0] >= high[0] || p[1] <= low[1] || p[1] >= high[1] || p[2] <= low[2] || p[2] >= high[2]) continue;
      for (const { tree, inverse } of targets) {
        const q = carry(inverse, ...p), root = tree.root as MeshNode, bb = root.bounds;
        if (q[0] <= (bb[0] ?? 0) || q[0] >= (bb[3] ?? 0) || q[1] <= (bb[1] ?? 0) || q[1] >= (bb[4] ?? 0) || q[2] <= (bb[2] ?? 0) || q[2] >= (bb[5] ?? 0)) continue;
        let votes = 0;
        for (const d of DIRS) if (crossings(q, d, root) % 2 === 1) votes++;
        if (votes < 2) continue;
        const d = Math.sqrt(nearestSquared(q, root));
        if (d > 0.05) inside++;
        if (d > depth) depth = d;
        break;
      }
    }
  }
  return { depth, inside };
}

function crossings(p: V, d: V, node: MeshNode): number {
  const b = node.bounds;
  let t0 = 0, t1 = Infinity;
  for (let a = 0; a < 3; a++) {
    const o = p[a] as number, inv = 1 / (d[a] as number), u = ((b[a] ?? 0) - o) * inv, v = ((b[a + 3] ?? 0) - o) * inv;
    t0 = Math.max(t0, Math.min(u, v)); t1 = Math.min(t1, Math.max(u, v));
    if (t0 > t1) return 0;
  }
  if (node.triangles) {
    let n = 0;
    for (const [A, B, C] of node.triangles) {
      const e1x = B[0] - A[0], e1y = B[1] - A[1], e1z = B[2] - A[2], e2x = C[0] - A[0], e2y = C[1] - A[1], e2z = C[2] - A[2];
      const px = d[1] * e2z - d[2] * e2y, py = d[2] * e2x - d[0] * e2z, pz = d[0] * e2y - d[1] * e2x;
      const det = e1x * px + e1y * py + e1z * pz;
      if (Math.abs(det) < 1e-12) continue;
      const inv = 1 / det, tx = p[0] - A[0], ty = p[1] - A[1], tz = p[2] - A[2];
      const u = (tx * px + ty * py + tz * pz) * inv; if (u < 0 || u > 1) continue;
      const qx = ty * e1z - tz * e1y, qy = tz * e1x - tx * e1z, qz = tx * e1y - ty * e1x;
      const v = (d[0] * qx + d[1] * qy + d[2] * qz) * inv; if (v < 0 || u + v > 1) continue;
      if ((e2x * qx + e2y * qy + e2z * qz) * inv > 1e-9) n++;
    }
    return n;
  }
  return (node.low ? crossings(p, d, node.low) : 0) + (node.high ? crossings(p, d, node.high) : 0);
}

function nearestSquared(p: V, root: MeshNode): number {
  let best = Infinity;
  const boxSquared = (b: Float64Array): number => { let s = 0; for (let a = 0; a < 3; a++) { const lo = b[a] ?? 0, hi = b[a + 3] ?? 0, v = p[a] as number, d = v < lo ? lo - v : v > hi ? v - hi : 0; s += d * d; } return s; };
  const visit = (node: MeshNode): void => {
    if (boxSquared(node.bounds) >= best) return;
    if (node.triangles) { for (const t of node.triangles) { const d = pointTriangleSquared(p, t[0], t[1], t[2]); if (d < best) best = d; } return; }
    const kids = [node.low, node.high].filter((n): n is MeshNode => !!n).sort((x, y) => boxSquared(x.bounds) - boxSquared(y.bounds));
    for (const kid of kids) visit(kid);
  };
  visit(root);
  return best;
}

function pointTriangleSquared(p: V, a: readonly number[], b: readonly number[], c: readonly number[]): number {
  const sub = (x: readonly number[], y: readonly number[]): V => [(x[0] ?? 0) - (y[0] ?? 0), (x[1] ?? 0) - (y[1] ?? 0), (x[2] ?? 0) - (y[2] ?? 0)];
  const dot = (x: V, y: V): number => x[0] * y[0] + x[1] * y[1] + x[2] * y[2];
  const len = (x: V): number => dot(x, x);
  const ab = sub(b, a), ac = sub(c, a), ap = sub(p, a);
  const d1 = dot(ab, ap), d2 = dot(ac, ap); if (d1 <= 0 && d2 <= 0) return len(ap);
  const bp = sub(p, b), d3 = dot(ab, bp), d4 = dot(ac, bp); if (d3 >= 0 && d4 <= d3) return len(bp);
  const vc = d1 * d4 - d3 * d2;
  if (vc <= 0 && d1 >= 0 && d3 <= 0) { const v = d1 / (d1 - d3); return len(sub(p, [(a[0] ?? 0) + v * ab[0], (a[1] ?? 0) + v * ab[1], (a[2] ?? 0) + v * ab[2]])); }
  const cp = sub(p, c), d5 = dot(ab, cp), d6 = dot(ac, cp); if (d6 >= 0 && d5 <= d6) return len(cp);
  const vb = d5 * d2 - d1 * d6;
  if (vb <= 0 && d2 >= 0 && d6 <= 0) { const w = d2 / (d2 - d6); return len(sub(p, [(a[0] ?? 0) + w * ac[0], (a[1] ?? 0) + w * ac[1], (a[2] ?? 0) + w * ac[2]])); }
  const va = d3 * d6 - d5 * d4;
  if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) { const w = (d4 - d3) / ((d4 - d3) + (d5 - d6)); return len(sub(p, [(b[0] ?? 0) + w * ((c[0] ?? 0) - (b[0] ?? 0)), (b[1] ?? 0) + w * ((c[1] ?? 0) - (b[1] ?? 0)), (b[2] ?? 0) + w * ((c[2] ?? 0) - (b[2] ?? 0))])); }
  const den = 1 / (va + vb + vc), v = vb * den, w = vc * den;
  return len(sub(p, [(a[0] ?? 0) + ab[0] * v + ac[0] * w, (a[1] ?? 0) + ab[1] * v + ac[1] * w, (a[2] ?? 0) + ab[2] * v + ac[2] * w]));
}
