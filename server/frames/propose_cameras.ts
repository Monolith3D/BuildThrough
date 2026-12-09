import { ISO, dot, rotate } from './camera_path.ts';
import type { Vec3, Quat } from './camera_path.ts';
import type { GizmoFace } from '../../core/gizmo-views.ts';

const PIVOT: Quat = [-Math.SQRT1_2, 0, 0, Math.SQRT1_2];

export function viewDirection(r: readonly number[]): Vec3 {
  const [ax, ay, az, aw] = [r[0] ?? 0, r[1] ?? 0, r[2] ?? 0, r[3] ?? 1], [bx, by, bz, bw] = PIVOT;
  const world: Quat = [aw * bx + ax * bw + ay * bz - az * by, aw * by - ax * bz + ay * bw + az * bx, aw * bz + ax * by - ay * bx + az * bw, aw * bw - ax * bx - ay * by - az * bz];
  return rotate([-world[0], -world[1], -world[2], world[3]], ISO);
}

export function segmentHits(p: Vec3, d: Vec3, length: number, b: readonly [Vec3, Vec3]): boolean {
  let t0 = 1e-6, t1 = length;
  for (const a of [0, 1, 2] as const) {
    const lo = b[0][a], hi = b[1][a], pa = p[a], da = d[a];
    if (Math.abs(da) < 1e-12) { if (pa < lo || pa > hi) return false; continue; }
    let u = (lo - pa) / da, v = (hi - pa) / da;
    if (u > v) [u, v] = [v, u];
    t0 = Math.max(t0, u); t1 = Math.min(t1, v);
    if (t0 > t1) return false;
  }
  return true;
}

const BENCH_UP: Record<GizmoFace, Vec3> = { BOTTOM: [0, 0, 1], TOP: [0, 0, -1], FRONT: [0, 1, 0], BACK: [0, -1, 0], RIGHT: [-1, 0, 0], LEFT: [1, 0, 0] };
export function benchUp(face: GizmoFace = 'BOTTOM'): Vec3 {
  return [...BENCH_UP[face]];
}
export const BELOW_BENCH = -0.3;
export function fromBelowBench(r: readonly number[], up: Vec3): boolean {
  return dot(viewDirection(r), up) < BELOW_BENCH;
}

const FRAME_ASPECT = 4 / 3;
export function frameFill(width: number, height: number): number {
  if (!(width > 0) || !(height > 0)) return 0;
  const scale = Math.min(1 / height, FRAME_ASPECT / width);
  return width * height * scale * scale / FRAME_ASPECT;
}

const MIRROR_VIEW_SIN = 0.05;
export const MIRROR_TOL_SHARE = 0.02;
export const MIRROR_TOL_MM = 2;
export function mirrorWork(movers: readonly (readonly [Vec3, Vec3])[], plane: number, tol: number): boolean {
  if (!movers.length) return false;
  const near = (a: readonly [Vec3, Vec3], b: readonly [Vec3, Vec3]): boolean => [0, 1].every(c => [0, 1, 2].every(i => Math.abs((a[c]?.[i] ?? 0) - (b[c]?.[i] ?? 0)) <= tol));
  return movers.every(b => {
    const mirrored: [Vec3, Vec3] = [[2 * plane - b[1][0], b[0][1], b[0][2]], [2 * plane - b[0][0], b[1][1], b[1][2]]];
    return movers.some(other => near(mirrored, other));
  });
}
export function onMirrorPlane(direction: Vec3): boolean {
  return Math.abs(direction[0]) < MIRROR_VIEW_SIN;
}

const FLAT_ASPECT = 3;
export function flatPart(boxes: Iterable<readonly [string, readonly [Vec3, Vec3]]>): { key: string; normal: Vec3 } | null {
  let best: { key: string; extent: number[]; order: number[]; area: number } | null = null;
  for (const [key, b] of boxes) {
    const extent = [0, 1, 2].map(a => Math.max(0, (b[1][a] ?? 0) - (b[0][a] ?? 0)));
    const order = [0, 1, 2].sort((x, y) => (extent[x] ?? 0) - (extent[y] ?? 0));
    const area = (extent[order[1] ?? 1] ?? 0) * (extent[order[2] ?? 2] ?? 0);
    if (!best || area > best.area + 1e-9 || (Math.abs(area - best.area) <= 1e-9 && key < best.key)) best = { key, extent, order, area };
  }
  if (!best || !(best.area > 0)) return null;
  const [thin = 0, middle = 1] = best.order;
  if ((best.extent[thin] ?? 0) * FLAT_ASPECT > (best.extent[middle] ?? 0)) return null;
  const normal: Vec3 = [0, 0, 0];
  normal[thin] = 1;
  return { key: best.key, normal };
}
export function facingOf(normal: Vec3, outward: Vec3): number {
  return Math.abs(normal[0] * outward[0] + normal[1] * outward[1] + normal[2] * outward[2]);
}
export function alongDegrees(view: Vec3, travel: Vec3): number {
  return Math.acos(Math.min(1, Math.abs(dot(view, travel)))) * 180 / Math.PI;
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
  configs?: readonly string[];
}

type ViewResolver = (view: string) => readonly number[] | null;

export function viewAngleDegrees(viewA: string | null | undefined, viewB: string | null | undefined, resolveView?: ViewResolver): number | null {
  if (!viewA || !viewB) return null;
  if (viewA === viewB) return 0;
  if (!resolveView) return null;
  const qa = resolveView(viewA), qb = resolveView(viewB);
  if (!qa || !qb) return null;
  const da = viewDirection(qa), db = viewDirection(qb);
  const cos = Math.max(-1, Math.min(1, dot(da, db)));
  return Math.round(Math.acos(cos) * 1800 / Math.PI) / 10;
}

export function tier1Pass(candidate: CameraCandidate): boolean {
  return !candidate.belowBench
    && candidate.hiddenMoversStart === 0
    && candidate.hiddenMoversFinish === 0
    && candidate.cutMovers === 0
    && candidate.hiddenReceivers === 0;
}

function cmpInt(a: number, b: number): number {
  return a === b ? 0 : a < b ? -1 : 1;
}

function cmpBool(goodA: boolean, goodB: boolean): number {
  return goodA === goodB ? 0 : goodA ? -1 : 1;
}

export function compareCameraCandidates(a: CameraCandidate, b: CameraCandidate, resolveView?: ViewResolver): number {
  const tier1 =
    cmpBool(!a.belowBench, !b.belowBench)
    || cmpInt(a.hiddenMoversStart, b.hiddenMoversStart)
    || cmpInt(a.hiddenMoversFinish, b.hiddenMoversFinish)
    || cmpInt(a.cutMovers, b.cutMovers)
    || cmpInt(a.hiddenReceivers, b.hiddenReceivers)
    || cmpInt(Math.round(a.maxHiddenShare * 1000), Math.round(b.maxHiddenShare * 1000));
  if (tier1 !== 0) return tier1;

  if (a.symmetric || b.symmetric) {
    const mirror = cmpBool(a.symmetric && a.onYZPlane, b.symmetric && b.onYZPlane);
    if (mirror !== 0) return mirror;
  }

  const samePrevA = !!a.previousView && a.view === a.previousView;
  const samePrevB = !!b.previousView && b.view === b.previousView;
  const prevMatch = cmpBool(samePrevA, samePrevB);
  if (prevMatch !== 0) return prevMatch;

  const angleA = a.angleFromPreviousDeg ?? viewAngleDegrees(a.view, a.previousView, resolveView);
  const angleB = b.angleFromPreviousDeg ?? viewAngleDegrees(b.view, b.previousView, resolveView);
  if (angleA !== null && angleB !== null) {
    const angleCmp = cmpInt(Math.round(angleA * 2), Math.round(angleB * 2));
    if (angleCmp !== 0) return angleCmp;
  }

  if (a.previousZoom != null && b.previousZoom != null) {
    const zoomCmp = cmpInt(Math.round(Math.abs(a.zoom - a.previousZoom) * 100), Math.round(Math.abs(b.zoom - b.previousZoom) * 100));
    if (zoomCmp !== 0) return zoomCmp;
  }

  const cutLint = cmpInt(a.cutReceivers, b.cutReceivers);
  if (cutLint !== 0) return cutLint;

  if (a.view !== b.view) return a.view < b.view ? -1 : 1;
  return cmpInt(Math.round(a.zoom * 1000), Math.round(b.zoom * 1000));
}

export function rankCameraCandidates(candidates: readonly CameraCandidate[], resolveView?: ViewResolver): RankedCameraCandidate[] {
  return [...candidates].sort((a, b) => compareCameraCandidates(a, b, resolveView)).map(c => ({
    view: c.view,
    zoom: c.zoom,
    tier1Pass: tier1Pass(c),
    matchesPreviousView: !!c.previousView && c.view === c.previousView,
    onMirrorPlane: c.onYZPlane,
    ...(c.configs ? { configs: c.configs } : {}),
  }));
}

interface CellMeasureSummary {
  zoom: number;
  configs?: readonly string[];
  belowBench: boolean;
  onYZPlane: boolean;
  symmetric: boolean;
  hidden: readonly { role: 'mover' | 'receiver'; at: 'start' | 'finish'; share: number }[];
  cut: readonly { severity: 'error' | 'lint' }[];
}

interface RankStepCellsOptions {
  limit?: number;
  bench?: boolean;
  expectedConfigs?: readonly string[];
  resolveView?: ViewResolver;
}

export function rankStepCells(
  cells: readonly { view: string; measures: readonly CellMeasureSummary[] }[],
  previous?: { view: string | null; zoom: number | null } | null,
  options: RankStepCellsOptions = {},
): RankedCameraCandidate[] {
  const { limit = 3, bench = true, expectedConfigs, resolveView } = options;
  const byViewZoom = new Map<string, { candidate: CameraCandidate; configs: Set<string> }>();
  for (const cell of cells) {
    for (const m of cell.measures) {
      const k = `${cell.view}|${m.zoom}`;
      const hiddenMoversStart = m.hidden.filter(h => h.role === 'mover' && h.at === 'start').length;
      const hiddenMoversFinish = m.hidden.filter(h => h.role === 'mover' && h.at === 'finish').length;
      const hiddenReceivers = m.hidden.filter(h => h.role === 'receiver').length;
      const cutMovers = m.cut.filter(c => c.severity === 'error').length;
      const cutReceivers = m.cut.filter(c => c.severity === 'lint').length;
      const maxHiddenShare = m.hidden.reduce((hi, h) => Math.max(hi, h.share), 0);
      const below = bench && m.belowBench;
      const entry = byViewZoom.get(k);
      if (!entry) {
        byViewZoom.set(k, {
          candidate: {
            view: cell.view,
            zoom: m.zoom,
            belowBench: below,
            hiddenMoversStart,
            hiddenMoversFinish,
            hiddenReceivers,
            cutMovers,
            cutReceivers,
            maxHiddenShare,
            onYZPlane: m.onYZPlane,
            symmetric: m.symmetric,
            previousView: previous?.view ?? null,
            previousZoom: previous?.zoom ?? null,
            angleFromPreviousDeg: viewAngleDegrees(cell.view, previous?.view, resolveView),
          },
          configs: new Set(m.configs ?? []),
        });
      } else {
        const prev = entry.candidate;
        prev.belowBench ||= below;
        prev.hiddenMoversStart = Math.max(prev.hiddenMoversStart, hiddenMoversStart);
        prev.hiddenMoversFinish = Math.max(prev.hiddenMoversFinish, hiddenMoversFinish);
        prev.hiddenReceivers = Math.max(prev.hiddenReceivers, hiddenReceivers);
        prev.cutMovers = Math.max(prev.cutMovers, cutMovers);
        prev.cutReceivers = Math.max(prev.cutReceivers, cutReceivers);
        prev.maxHiddenShare = Math.max(prev.maxHiddenShare, maxHiddenShare);
        prev.onYZPlane &&= m.onYZPlane;
        prev.symmetric ||= m.symmetric;
        for (const c of m.configs ?? []) entry.configs.add(c);
      }
    }
  }
  const all = [...byViewZoom.values()].map(({ candidate, configs }) => ({
    ...candidate,
    ...(configs.size ? { configs: [...configs].sort() } : {}),
  }));
  const required = expectedConfigs?.length ? new Set(expectedConfigs) : null;
  const complete = required ? all.filter(c => c.configs && [...required].every(r => c.configs?.includes(r))) : all;
  return rankCameraCandidates(complete.length ? complete : all, resolveView).slice(0, limit);
}
