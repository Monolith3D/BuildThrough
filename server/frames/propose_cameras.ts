import { ISO, dot, unrotate, type Quat, type Vec3 } from './camera_path.ts';
import type { GizmoFace } from '../../core/gizmo-views.ts';

const PIVOT: Quat = [-Math.SQRT1_2, 0, 0, Math.SQRT1_2];
const BENCH_UP: Record<GizmoFace, Vec3> = { BOTTOM: [0, 0, 1], TOP: [0, 0, -1], FRONT: [0, 1, 0], BACK: [0, -1, 0], RIGHT: [-1, 0, 0], LEFT: [1, 0, 0] };
const FRAME_ASPECT = 4 / 3;
const MIRROR_VIEW_SIN = 0.05;
const FLAT_ASPECT = 3;
export const BELOW_BENCH = -0.3;
export const MIRROR_TOL_SHARE = 0.02;
export const MIRROR_TOL_MM = 2;

export function viewDirection(r: readonly number[]): Vec3 {
  const [ax, ay, az, aw] = [r[0] ?? 0, r[1] ?? 0, r[2] ?? 0, r[3] ?? 1], [bx, by, bz, bw] = PIVOT;
  return unrotate([aw * bx + ax * bw + ay * bz - az * by, aw * by - ax * bz + ay * bw + az * bx, aw * bz + ax * by - ay * bx + az * bw, aw * bw - ax * bx - ay * by - az * bz], ISO);
}

export function segmentHits(p: Vec3, d: Vec3, length: number, b: readonly [Vec3, Vec3]): boolean {
  let t0 = 1e-6, t1 = length;
  for (const a of [0, 1, 2] as const) {
    const lo = b[0][a];
    const hi = b[1][a];
    const pa = p[a];
    const da = d[a];
    if (Math.abs(da) < 1e-12) {
      if (pa < lo || pa > hi) return false;
      continue;
    }
    let u = (lo - pa) / da, v = (hi - pa) / da;
    if (u > v) [u, v] = [v, u];
    if ((t0 = Math.max(t0, u)) > (t1 = Math.min(t1, v))) return false;
  }
  return true;
}

export const benchUp = (face: GizmoFace = 'BOTTOM'): Vec3 => [...BENCH_UP[face]];
export const fromBelowBench = (r: readonly number[], up: Vec3): boolean => dot(viewDirection(r), up) < BELOW_BENCH;
export const onMirrorPlane = (direction: Vec3): boolean => Math.abs(direction[0]) < MIRROR_VIEW_SIN;
export const facingOf = (normal: Vec3, outward: Vec3): number => Math.abs(dot(normal, outward));
export const alongDegrees = (view: Vec3, travel: Vec3): number => Math.acos(Math.min(1, Math.abs(dot(view, travel)))) * 180 / Math.PI;
export const frameFill = (w: number, h: number): number => !(w > 0) || !(h > 0) ? 0 : w * h * Math.min(1 / h, FRAME_ASPECT / w) ** 2 / FRAME_ASPECT;

export function mirrorWork(movers: readonly (readonly [Vec3, Vec3])[], plane: number, tol: number): boolean {
  const near = (a: readonly [Vec3, Vec3], b: readonly [Vec3, Vec3]): boolean => [0, 1].every(c => [0, 1, 2].every(i => Math.abs((a[c]?.[i] ?? 0) - (b[c]?.[i] ?? 0)) <= tol));
  return movers.length > 0 && movers.every(b => movers.some(other => near([[2 * plane - b[1][0], b[0][1], b[0][2]], [2 * plane - b[0][0], b[1][1], b[1][2]]], other)));
}

export function flatPart(boxes: Iterable<readonly [string, readonly [Vec3, Vec3]]>): { key: string; normal: Vec3 } | null {
  let best: { key: string; extent: number[]; order: number[]; area: number } | null = null;
  for (const [key, b] of boxes) {
    const extent = [0, 1, 2].map(a => Math.max(0, (b[1][a] ?? 0) - (b[0][a] ?? 0)));
    const order = [0, 1, 2].sort((x, y) => (extent[x] ?? 0) - (extent[y] ?? 0));
    const area = (extent[order[1] ?? 1] ?? 0) * (extent[order[2] ?? 2] ?? 0);
    if (!best || area > best.area + 1e-9 || (Math.abs(area - best.area) <= 1e-9 && key < best.key)) best = { key, extent, order, area };
  }
  const [thin = 0, middle = 1] = best?.order ?? [];
  if (!best || !(best.area > 0) || (best.extent[thin] ?? 0) * FLAT_ASPECT > (best.extent[middle] ?? 0)) return null;
  const normal: Vec3 = [0, 0, 0];
  normal[thin] = 1;
  return { key: best.key, normal };
}

export function travelOf(moves: Iterable<readonly [readonly [Vec3, Vec3], readonly [Vec3, Vec3]]>): Vec3 | null {
  const travel: Vec3 = [0, 0, 0];
  for (const [a, b] of moves) for (const i of [0, 1, 2] as const) travel[i] += (b[0][i] + b[1][i] - a[0][i] - a[1][i]) / 2;
  const length = Math.hypot(...travel);
  return length > 1e-6 ? travel.map(v => v / length) as Vec3 : null;
}

export interface CameraCandidate {
  view: string;
  zoom: number;
  belowBench: boolean;
  hiddenMoversStart: number;
  hiddenMoversFinish: number;
  hiddenReceivers: number;
  cutMovers: number;
  cutReceivers: number;
  maxHiddenShare: number;
  onYZPlane: boolean;
  symmetric: boolean;
  fromEntrySide?: boolean | null;
  configs?: readonly string[];
  previousView?: string | null;
  previousZoom?: number | null;
  angleFromPreviousDeg?: number | null;
}
export interface RankedCameraCandidate {
  view: string;
  zoom: number;
  tier1Pass: boolean;
  matchesPreviousView: boolean;
  onMirrorPlane: boolean;
  configs?: readonly string[]
}
type ViewResolver = (view: string) => readonly number[] | null;

export function viewAngleDegrees(viewA: string | null | undefined, viewB: string | null | undefined, resolveView?: ViewResolver): number | null {
  if (!viewA || !viewB) return null;
  if (viewA === viewB) return 0;
  const qa = resolveView?.(viewA), qb = resolveView?.(viewB);
  return qa && qb ? Math.round(Math.acos(Math.max(-1, Math.min(1, dot(viewDirection(qa), viewDirection(qb))))) * 1800 / Math.PI) / 10 : null;
}

export const tier1Pass = (c: CameraCandidate): boolean => !c.belowBench && c.hiddenMoversStart === 0 && c.hiddenMoversFinish === 0 && c.cutMovers === 0 && c.hiddenReceivers === 0;
const cmpInt = (a: number, b: number): number => Math.sign(a - b);
const cmpBool = (a: boolean, b: boolean): number => Number(b) - Number(a);
const entryRank = (v: boolean | null | undefined): number => v === true ? 0 : v === false ? 2 : 1;

export function compareCameraCandidates(a: CameraCandidate, b: CameraCandidate, resolveView?: ViewResolver): number {
  const angA = a.angleFromPreviousDeg ?? viewAngleDegrees(a.view, a.previousView, resolveView);
  const angB = b.angleFromPreviousDeg ?? viewAngleDegrees(b.view, b.previousView, resolveView);
  return cmpBool(!a.belowBench, !b.belowBench) || cmpInt(a.hiddenMoversStart, b.hiddenMoversStart) || cmpInt(a.hiddenMoversFinish, b.hiddenMoversFinish)
    || cmpInt(a.cutMovers, b.cutMovers) || cmpInt(a.hiddenReceivers, b.hiddenReceivers) || cmpInt(Math.round(a.maxHiddenShare * 1000), Math.round(b.maxHiddenShare * 1000))
    || cmpInt(entryRank(a.fromEntrySide), entryRank(b.fromEntrySide))
    || (a.symmetric || b.symmetric ? cmpBool(a.symmetric && a.onYZPlane, b.symmetric && b.onYZPlane) : 0)
    || cmpBool(!!a.previousView && a.view === a.previousView, !!b.previousView && b.view === b.previousView)
    || (angA !== null && angB !== null ? cmpInt(Math.round(angA * 2), Math.round(angB * 2)) : 0)
    || (a.previousZoom != null && b.previousZoom != null ? cmpInt(Math.round(Math.abs(a.zoom - a.previousZoom) * 100), Math.round(Math.abs(b.zoom - b.previousZoom) * 100)) : 0)
    || cmpInt(a.cutReceivers, b.cutReceivers) || (a.view !== b.view ? (a.view < b.view ? -1 : 1) : cmpInt(Math.round(a.zoom * 1000), Math.round(b.zoom * 1000)));
}

export const rankCameraCandidates = (candidates: readonly CameraCandidate[], resolveView?: ViewResolver): RankedCameraCandidate[] =>
  [...candidates].sort((a, b) => compareCameraCandidates(a, b, resolveView)).map(c => ({
    view: c.view, zoom: c.zoom, tier1Pass: tier1Pass(c), matchesPreviousView: !!c.previousView && c.view === c.previousView, onMirrorPlane: c.onYZPlane, ...(c.configs ? { configs: c.configs } : {}),
  }));

interface CellMeasureSummary {
  zoom: number;
  configs?: readonly string[];
  belowBench: boolean;
  onYZPlane: boolean;
  symmetric: boolean;
  hidden: readonly { role: 'mover' | 'receiver'; at: 'start' | 'finish'; share: number }[];
  cut: readonly { severity: 'error' | 'lint' }[];
  insertion?: readonly { fromEntrySide: boolean }[];
}

export function rankStepCells(
  cells: readonly { view: string; measures: readonly CellMeasureSummary[] }[],
  previous?: { view: string | null; zoom: number | null } | null,
  options: { limit?: number; bench?: boolean; expectedConfigs?: readonly string[]; resolveView?: ViewResolver } = {},
): RankedCameraCandidate[] {
  const { limit = 3, bench = true, expectedConfigs, resolveView } = options;
  const byViewZoom = new Map<string, { candidate: CameraCandidate; configs: Set<string> }>();
  for (const cell of cells) for (const m of cell.measures) {
    let hStart = 0;
    let hFinish = 0;
    let hRecv = 0;
    let maxH = 0;
    let cMov = 0;
    let cRecv = 0;
    for (const h of m.hidden) {
      if (h.share > maxH) maxH = h.share;
      if (h.role === 'receiver') hRecv++;
      else if (h.at === 'start') hStart++;
      else hFinish++;
    }
    for (const c of m.cut) { if (c.severity === 'error') cMov++; else cRecv++; }
    const k = `${cell.view}|${m.zoom}`;
    let entry = byViewZoom.get(k);
    if (!entry) byViewZoom.set(k, entry = {
      candidate: { view: cell.view, zoom: m.zoom, belowBench: false, hiddenMoversStart: 0, hiddenMoversFinish: 0, hiddenReceivers: 0, cutMovers: 0, cutReceivers: 0, maxHiddenShare: 0, onYZPlane: true, symmetric: false, fromEntrySide: null, previousView: previous?.view ?? null, previousZoom: previous?.zoom ?? null, angleFromPreviousDeg: viewAngleDegrees(cell.view, previous?.view, resolveView) },
      configs: new Set<string>(),
    });
    const p = entry.candidate;
    p.belowBench ||= bench && m.belowBench;
    p.onYZPlane &&= m.onYZPlane;
    p.symmetric ||= m.symmetric;
    p.hiddenMoversStart = Math.max(p.hiddenMoversStart, hStart);
    p.hiddenMoversFinish = Math.max(p.hiddenMoversFinish, hFinish);
    p.hiddenReceivers = Math.max(p.hiddenReceivers, hRecv);
    p.cutMovers = Math.max(p.cutMovers, cMov);
    p.cutReceivers = Math.max(p.cutReceivers, cRecv);
    p.maxHiddenShare = Math.max(p.maxHiddenShare, maxH);
    if (m.insertion?.length) {
      const ok = m.insertion.every(i => i.fromEntrySide);
      p.fromEntrySide = p.fromEntrySide == null ? ok : p.fromEntrySide && ok;
    }
    for (const c of m.configs ?? []) entry.configs.add(c);
  }
  const all = [...byViewZoom.values()].map(({ candidate, configs }) => ({ ...candidate, ...(configs.size ? { configs: [...configs].sort() } : {}) }));
  const required = expectedConfigs?.length ? new Set(expectedConfigs) : null;
  const complete = required ? all.filter(c => c.configs && [...required].every(r => c.configs?.includes(r))) : all;
  return rankCameraCandidates(complete.length ? complete : all, resolveView).slice(0, limit);
}
