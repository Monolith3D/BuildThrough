import fs from 'node:fs';
import type { GizmoFace } from '../../core/gizmo-views.ts';
import { GIZMO_CELLS, gizmoView, gizmoViewName, qangle, viewLevel } from '../../core/gizmo-views.ts';
import type { CameraRig, CameraStop, MeshPlacements, Quat, Vec3 } from '../frames/camera_path.ts';
import { cameraVerdict, cutSeverity, hiddenThreshold, type CutSeverity } from '../frames/camera_contract.ts';
import { BELOW_BENCH, MIRROR_TOL_MM, MIRROR_TOL_SHARE, benchUp, frameFill, mirrorWork, onMirrorPlane, rankStepCells, type RankedCameraCandidate } from '../frames/propose_cameras.ts';
import type { GeometryMeshes } from './mesh_library.ts';
import type { Join } from './model.ts';
import { Refused, continues } from './model.ts';
import type { Project, Sample } from './project.ts';
import type { GraphModel } from './resolve.ts';
import type { ViewJoinFacts } from './rest_lint.ts';
import type { CameraSlot } from './compile.ts';
import '../builder_contexts.ts';
const { focusOrigin, previousStepInStage, resolveStepViewDetails } = await import('../../core/view-link.js');

type Json = Record<string, unknown>;
type Visibility = typeof import('../frames/mesh_visibility.ts');
type Box = readonly [Vec3, Vec3];

const LONG_RATIO = 1.3;
const SIBLING_EXTENT_SHARE = 0.03;
const AIM_NAMED = 8;
const FRAMED_WHOLE = 0.98;
const MOVERS_READ = 16;
const LOADING_KINDS = new Set(['slide', 'place', 'stack']);

const dot = (a: readonly number[], b: readonly number[]): number => (a[0] ?? 0) * (b[0] ?? 0) + (a[1] ?? 0) * (b[1] ?? 0) + (a[2] ?? 0) * (b[2] ?? 0);
const norm = (a: readonly number[]): number => Math.sqrt(dot(a, a));
const unitOf = (a: readonly number[]): Vec3 => { const n = norm(a) || 1; return [(a[0] ?? 0) / n, (a[1] ?? 0) / n, (a[2] ?? 0) / n]; };
const centreOf = (b: Box): Vec3 => [(b[0][0] + b[1][0]) / 2, (b[0][1] + b[1][1]) / 2, (b[0][2] + b[1][2]) / 2];
const volumeOf = (b: Box): number => Math.max(0, b[1][0] - b[0][0]) * Math.max(0, b[1][1] - b[0][1]) * Math.max(0, b[1][2] - b[0][2]);
const extentsOf = (b: Box): number[] => [0, 1, 2].map(i => Math.max(0, (b[1][i] ?? 0) - (b[0][i] ?? 0))).sort((x, y) => x - y);
const r2 = (v: number): number => Math.round(v * 100) / 100 + 0;
const pick = <T>(list: readonly T[], n: number): T[] => list.length <= n ? [...list] : Array.from({ length: n }, (_, i) => list[Math.floor(i * list.length / n)]).filter((x): x is T => x !== undefined);

function longAxisOf(corners: readonly Vec3[]): Vec3 | null {
  const extent = [0, 1, 2].map(a => { let lo = Infinity, hi = -Infinity; for (const p of corners) { lo = Math.min(lo, p[a] ?? 0); hi = Math.max(hi, p[a] ?? 0); } return hi - lo; });
  const order = [0, 1, 2].sort((x, y) => (extent[y] ?? 0) - (extent[x] ?? 0));
  const [first = 0, second = 1] = order;
  if (!((extent[first] ?? 0) >= LONG_RATIO * (extent[second] ?? 0)) || !((extent[first] ?? 0) > 0)) return null;
  const axis: Vec3 = [0, 0, 0];
  axis[first] = 1;
  return axis;
}

function screenFill(corners: readonly Vec3[], basis: { right: Vec3; up: Vec3 }): { width: number; height: number; fill: number } {
  const along = (axis: Vec3): number => { let lo = Infinity, hi = -Infinity; for (const p of corners) { const v = dot(p, axis); lo = Math.min(lo, v); hi = Math.max(hi, v); } return hi - lo; };
  const width = along(basis.right), height = along(basis.up);
  return { width, height, fill: frameFill(width, height) };
}

export function frameShare(corners: readonly Vec3[], camera: { position: Vec3; right: Vec3; up: Vec3; outward: Vec3; tanHorizontal: number; tanVertical: number; distance?: number; orthographic?: boolean }): { share: number; offCentre: number } | null {
  let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
  const ortho = camera.orthographic === true;
  for (const p of corners) {
    const v: Vec3 = [p[0] - camera.position[0], p[1] - camera.position[1], p[2] - camera.position[2]];
    const depth = -dot(v, camera.outward);
    if (!ortho && !(depth > 1e-6)) continue;
    const scale = ortho ? (camera.distance ?? depth) : depth;
    if (!(scale > 1e-6)) continue;
    const x = dot(v, camera.right) / (scale * camera.tanHorizontal), y = dot(v, camera.up) / (scale * camera.tanVertical);
    x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y);
  }
  if (!(x1 >= x0)) return null;
  const w = Math.max(0, Math.min(1, x1) - Math.max(-1, x0)), h = Math.max(0, Math.min(1, y1) - Math.max(-1, y0));
  return { share: r2((w * h) / 4), offCentre: r2(Math.max(Math.abs((x0 + x1) / 2), Math.abs((y0 + y1) / 2))) };
}

export function cameraCells(face: GizmoFace): [string, Quat][] {
  return GIZMO_CELLS.filter(cell => cell.name.includes('+') || cell.dir[0] === 0).flatMap((cell): [string, Quat][] => {
    const name = `GROUND(${face}):${cell.name}`, q = gizmoView(name);
    return q && viewLevel(q, face).level ? [[name, q]] : [];
  }).sort((a, b) => a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0);
}

export function loadsLike(a: Join | undefined, b: Join | undefined): boolean {
  if (!a || !b || a.id === b.id) return false;
  const loads = (j: Join): string => [...new Set((j.inputs ?? []).filter(i => LOADING_KINDS.has(i.how.kind)).map(i => `${i.how.kind}|${JSON.stringify(i.how.dir ?? null)}`))].sort().join(';');
  const la = loads(a), lb = loads(b);
  return !!la && la === lb && (JSON.stringify(a.base ?? null) === JSON.stringify(b.base ?? null) || continues(b) === a.id);
}

export interface Measure {
  fill: number
  long: 'across' | 'upright' | null
  hidden: { part: string; role: 'mover' | 'receiver'; at: 'start' | 'finish'; share: number; by: string[] }[]
  cut: { part: string; role: 'mover' | 'receiver'; at: 'start' | 'finish'; share: number; severity: CutSeverity }[]
  insertion: { part: string; offAxisDeg: number; fromEntrySide: boolean }[]
  movers: { share: number; offCentre: number } | null
  belowBench: boolean
  onYZPlane: boolean
  symmetric: boolean
}
type Grouped<T> = T & { configs: string[] };
interface CameraDataStep {
  key: string; join: string; title: string; ground: GizmoFace; where: 'bench' | 'hand' | 'machine'
  configs: string[]
  moversRead?: { read: number; of: number }
  cells: { view: string; measures: Grouped<{ zoom: number } & Measure>[] }[]
  ranked: RankedCameraCandidate[]
  played: Grouped<{ direction: CameraSource & { view: string | null }; zoom: CameraSource & { value: number }; aim: CameraSource & { parts: number; names: string[] }; newGround: boolean; newUnit: boolean } & Measure>[]
  previous: Grouped<{ key: string | null; view: string | null; zoom: number | null }>[]
  siblings: { key: string; join: string; view: string | null; zoom: number }[]
  loadsLikePrevious: boolean
}

export type DataRig = Pick<CameraRig, 'steps' | 'admits' | 'scene' | 'measurable' | 'stop' | 'placements' | 'neighbours'>;
interface DataInput {
  keys: readonly string[]
  configs: readonly { code: string; rig: string; plays: (key: string) => boolean }[]
  joinOf: ReadonlyMap<string, string>
  facts: ReadonlyMap<string, ViewJoinFacts>
  joins: ReadonlyMap<string, Join>
  name: (key: string) => string
  receiversOf: (key: string) => string[]
  sourcesOf: (index: number, rig: string) => CameraSources
  playedOnly?: boolean
}

interface CameraSource { from: 'written' | 'linked' | 'carried' | 'home' | 'copies' | 'everything'; step: string | null }
export interface CameraSources { direction: CameraSource; zoom: CameraSource; aim: CameraSource }
export type WrittenCameras = ReadonlyMap<string, Pick<CameraSlot, 'join' | 'authored' | 'copies' | 'link' | 'zoom' | 'focus'>>;

export function cameraSources(steps: readonly Json[], index: number, variant: string, written?: WrittenCameras): CameraSources {
  type Step = Parameters<typeof resolveStepViewDetails>[0];
  const rows = steps as unknown as Step, keyAt = (i: number): string => String(steps[i]?.['key'] ?? '');
  const slot = (i: number) => written?.get(keyAt(i));
  const firstOf = (join: string): string | null => { for (const [key, s] of written ?? []) if (s.join === join) return key; return null; };
  const holder = (i: number): number | null => { const d = resolveStepViewDetails(rows, i, variant); return !d ? null : d.kind === 'inherited' ? d.sourceIdx : i; };
  const carriedOn = (i: number): CameraSource => {
    const prev = previousStepInStage(rows, i), h = prev < 0 ? null : holder(prev);
    return h === null ? { from: 'home', step: keyAt(i) } : { from: 'carried', step: keyAt(h) };
  };
  const view = (what: 'direction' | 'zoom'): CameraSource => {
    const d = resolveStepViewDetails(rows, index, variant);
    if (!d) return { from: 'home', step: null };
    if (d.kind !== 'explicit') return { from: d.kind === 'inherited' ? 'carried' : 'linked', step: keyAt(d.sourceIdx) };
    const s = slot(index);
    if (!written || !s) return { from: 'written', step: keyAt(index) };
    if (what === 'zoom' && s.zoom) return { from: 'written', step: keyAt(index) };
    if (s.authored) return s.link ? { from: 'linked', step: firstOf(s.link) } : what === 'zoom' ? carriedOn(index) : { from: 'written', step: keyAt(index) };
    if (what === 'zoom' && s.copies) return { from: 'copies', step: keyAt(index) };
    return carriedOn(index);
  };
  const origin = focusOrigin(rows, index);
  const aim: CameraSource = origin.kind === 'none' ? { from: 'everything', step: null }
    : origin.sourceIdx !== index ? { from: 'carried', step: keyAt(origin.sourceIdx) }
    : { from: slot(index)?.copies ? 'copies' : 'written', step: keyAt(index) };
  return { direction: view('direction'), zoom: view('zoom'), aim };
}

export function groupConfigs<T extends object>(rows: readonly { code: string; value: T }[]): Grouped<T>[] {
  const out = new Map<string, Grouped<T>>();
  for (const { code, value } of rows) {
    const key = JSON.stringify(value), known = out.get(key);
    if (known) known.configs.push(code); else out.set(key, { configs: [code], ...value });
  }
  return [...out.values()];
}

interface StepRead {
  index: number; face: GizmoFace; movers: string[]; allMovers: string[]; receivers: string[]
  start: Map<string, MeshPlacements>; end: Map<string, MeshPlacements>
  startScene: ReturnType<Visibility['placedScene']>; endScene: ReturnType<Visibility['placedScene']>
  travel: Map<string, Vec3>; symmetric: boolean
}

export function readCameraData(rig: DataRig, visibility: Visibility, library: GeometryMeshes | null, input: DataInput): CameraDataStep[] {
  const steps = rig.steps();
  const indexOf = new Map(steps.map((s, i) => [String(s['key'] ?? ''), i]));
  const faceOf = (key: string): GizmoFace => input.facts.get(input.joinOf.get(key) ?? '')?.face ?? 'BOTTOM';
  const cellsOf = new Map<GizmoFace, [string, Quat][]>();
  const cells = (face: GizmoFace): [string, Quat][] => { let c = cellsOf.get(face); if (!c) cellsOf.set(face, c = cameraCells(face)); return c; };
  const viewName = (stop: CameraStop, face: GizmoFace): string | null => {
    const v = stop.view;
    if (!v) return null;
    const cell = v.f ? undefined : cells(face).find(([, q]) => qangle(q, v.r) < 1e-3);
    return cell?.[0] ?? gizmoViewName({ r: v.r, f: v.f });
  };
  const zoomOf = (stop: CameraStop): number => r2(stop.view?.z ?? 1);
  const shownReceivers = (movers: readonly string[], end: ReadonlyMap<string, MeshPlacements>): string[] => {
    const moving = new Set(movers);
    return [...new Set(movers.flatMap(k => input.receiversOf(k)))].filter(k => !moving.has(k) && end.has(k) && rig.measurable(k));
  };

  const readStep = (code: string, index: number, key: string): StepRead => {
    const face = faceOf(key), facts = input.facts.get(input.joinOf.get(key) ?? '');
    const allMovers = rig.scene(code, index).moving.filter(k => rig.measurable(k));
    const movers = pick(allMovers, MOVERS_READ);
    const start = rig.placements(code, index, 0), end = rig.placements(code, index, 1);
    const receivers = shownReceivers(allMovers, end);
    if (facts?.bench || facts?.hand) {
      const moving = new Set(allMovers), focus = rig.stop(code, index)?.focus ?? [];
      const host = [...new Set([...receivers, ...focus])].filter(k => !moving.has(k) && end.has(k) && rig.measurable(k))
        .reduce<string | null>((best, k) => { const b = end.get(k)?.box, bb = best ? end.get(best)?.box : undefined; return b && (!bb || volumeOf(b) > volumeOf(bb)) ? k : best; }, null);
      if (host && !receivers.includes(host)) receivers.push(host);
    }
    const travel = new Map(allMovers.flatMap(k => {
      const a = start.get(k)?.box, b = end.get(k)?.box;
      if (!a || !b) return [];
      const t = [0, 1, 2].map(i => (centreOf(b)[i] ?? 0) - (centreOf(a)[i] ?? 0)) as Vec3;
      return norm(t) > 1 ? [[k, t] as [string, Vec3]] : [];
    }));
    const lo: Vec3 = [Infinity, Infinity, Infinity], hi: Vec3 = [-Infinity, -Infinity, -Infinity];
    for (const p of end.values()) for (const a of [0, 1, 2] as const) { lo[a] = Math.min(lo[a], p.box[0][a]); hi[a] = Math.max(hi[a], p.box[1][a]); }
    const size = Math.max(1, norm([hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]]));
    const swept = allMovers.flatMap(k => { const a = start.get(k)?.box, b = end.get(k)?.box; return b ? [a ? [[Math.min(a[0][0], b[0][0]), Math.min(a[0][1], b[0][1]), Math.min(a[0][2], b[0][2])], [Math.max(a[1][0], b[1][0]), Math.max(a[1][1], b[1][1]), Math.max(a[1][2], b[1][2])]] as [Vec3, Vec3] : b] : []; });
    const symmetric = mirrorWork(swept, (lo[0] + hi[0]) / 2, Math.max(MIRROR_TOL_MM, MIRROR_TOL_SHARE * size));
    return { index, face, movers, allMovers, receivers, start, end, startScene: visibility.placedScene(library, start), endScene: visibility.placedScene(library, end), travel, symmetric };
  };

  const measure = (s: StepRead, stop: CameraStop): Measure => {
    const camera = visibility.stopCamera(stop), outward = unitOf(camera.outward);
    const framed = stop.focus.filter(k => s.end.has(k) && rig.measurable(k));
    const corners = (framed.length ? framed : [...s.end.keys()].filter(k => rig.measurable(k))).flatMap(k => s.end.get(k)?.solids.flat() ?? []);
    const screen = screenFill(corners, camera), longAxis = corners.length ? longAxisOf(corners) : null;
    const long = longAxis ? (Math.abs(dot(longAxis, camera.up)) > Math.abs(dot(longAxis, camera.right)) && screen.height > screen.width ? 'upright' : 'across') : null;
    const moving = new Set(s.allMovers), cluster = new Set([...s.allMovers, ...s.receivers]);
    const subjects: [string, 'mover' | 'receiver'][] = [...s.movers.map(k => [k, 'mover'] as [string, 'mover']), ...s.receivers.map(k => [k, 'receiver'] as [string, 'receiver'])];
    const hidden: Measure['hidden'] = [], cut: Measure['cut'] = [];
    for (const at of ['start', 'finish'] as const) {
      const placed = at === 'start' ? s.start : s.end, scene = at === 'start' ? s.startScene : s.endScene;
      for (const [k, role] of subjects) {
        if (!placed.has(k)) continue;
        const inFrame = visibility.framedShare(camera, k, scene);
        if (inFrame < FRAMED_WHOLE) cut.push({ part: input.name(k), role, at, share: r2(1 - inFrame), severity: cutSeverity(role) });
        const blockers = [...placed.keys()].filter(o => o !== k && (at === 'start' ? !cluster.has(o) : role === 'mover' || !moving.has(o)));
        const travel = s.travel.get(k), seat = s.end.get(k)?.box;
        const within = at === 'finish' && role === 'mover' && travel && seat ? visibility.exposedEnd(seat, travel) ?? undefined : undefined;
        const read = visibility.meshHiddenShare(camera, k, blockers, scene, within, true);
        if (read && read.share >= hiddenThreshold(at, role) - 1e-9) {
          const by = [...new Set(Object.entries(read.by ?? {}).sort((a, b) => b[1] - a[1]).map(([o]) => input.name(o)))].slice(0, 3);
          hidden.push({ part: input.name(k), role, at, share: r2(read.share), by });
        }
      }
    }
    const insertion = s.movers.flatMap(k => {
      const t = s.travel.get(k);
      if (!t) return [];
      const along = dot(outward, unitOf(t));
      return [{ part: input.name(k), offAxisDeg: Math.round(Math.acos(Math.min(1, Math.abs(along))) * 180 / Math.PI), fromEntrySide: along < -1e-6 }];
    });
    const moverCorners = s.allMovers.flatMap(k => [...(s.start.get(k)?.solids.flat() ?? []), ...(s.end.get(k)?.solids.flat() ?? [])]);
    const movers = moverCorners.length ? frameShare(moverCorners, camera) : null;
    const order = (a: { part: string; at?: string }, b: { part: string; at?: string }): number => a.part < b.part ? -1 : a.part > b.part ? 1 : (a.at ?? '') < (b.at ?? '') ? -1 : (a.at ?? '') > (b.at ?? '') ? 1 : 0;
    return {
      fill: r2(screen.fill), long, hidden: hidden.sort(order), cut: cut.sort(order), insertion: insertion.sort(order), movers,
      belowBench: dot(outward, benchUp(s.face)) < BELOW_BENCH, onYZPlane: onMirrorPlane(outward), symmetric: s.symmetric,
    };
  };

  const units = new Map<string, string>();
  const workUnitOf = (id: string): string => {
    const known = units.get(id);
    if (known !== undefined) return known;
    const facts = input.facts.get(id);
    let root = id;
    if (facts?.bench || facts?.hand) for (let guard = 0, prev = continues(input.joins.get(root) ?? ({} as Join)); prev && input.joins.has(prev) && guard < 10000; guard++, prev = continues(input.joins.get(root) ?? ({} as Join))) root = prev;
    const unit = facts?.bench || facts?.hand ? `bench:${root}` : 'machine';
    units.set(id, unit);
    return unit;
  };

  const firstCode = (index: number, key: string): string | undefined => input.configs.find(c => c.plays(key) && rig.admits(c.rig, index))?.rig;
  let byMovers: Map<string, { key: string; index: number; code: string; movers: string[] }[]> | null = null;
  const moverNames = (movers: readonly string[]): string => movers.map(input.name).sort().join('|');
  const receiverOf = (code: string, index: number, movers: readonly string[]): { key: string; extents: number[] } | null => {
    const end = rig.placements(code, index, 1, [...movers, ...new Set(movers.flatMap(k => input.receiversOf(k)))]);
    const best = shownReceivers(movers, end).reduce<string | null>((b, k) => { const x = end.get(k)?.box, y = b ? end.get(b)?.box : undefined; return x && (!y || volumeOf(x) > volumeOf(y)) ? k : b; }, null);
    const box = best ? end.get(best)?.box : undefined;
    return best && box ? { key: best, extents: extentsOf(box) } : null;
  };
  const siblingsOf = (key: string, join: string, code: string, s: StepRead): CameraDataStep['siblings'] => {
    if (!s.allMovers.length) return [];
    if (!byMovers) {
      byMovers = new Map();
      for (const [index, row] of steps.entries()) {
        const k = String(row['key'] ?? ''), c = firstCode(index, k);
        if (!c) continue;
        const movers = rig.scene(c, index).moving.filter(m => rig.measurable(m));
        if (movers.length) { const sig = moverNames(movers); byMovers.set(sig, [...(byMovers.get(sig) ?? []), { key: k, index, code: c, movers }]); }
      }
    }
    const own = receiverOf(code, s.index, s.allMovers);
    if (!own) return [];
    return (byMovers.get(moverNames(s.allMovers)) ?? []).flatMap(other => {
      const otherJoin = input.joinOf.get(other.key);
      if (other.key === key || !otherJoin || otherJoin === join) return [];
      const theirs = receiverOf(other.code, other.index, other.movers);
      if (!theirs || theirs.key === own.key || !theirs.extents.every((e, n) => Math.abs(e - (own.extents[n] ?? 0)) <= SIBLING_EXTENT_SHARE * Math.max(e, 1))) return [];
      const stop = rig.stop(other.code, other.index);
      return stop ? [{ key: other.key, join: otherJoin, view: viewName(stop, faceOf(other.key)), zoom: zoomOf(stop) }] : [];
    });
  };

  const out: CameraDataStep[] = [];
  for (const key of input.keys) {
    const index = indexOf.get(key), join = input.joinOf.get(key);
    if (index === undefined || join === undefined) continue;
    const playing = input.configs.filter(c => c.plays(key) && rig.admits(c.rig, index));
    if (!playing.length) continue;
    const facts = input.facts.get(join), face = faceOf(key);
    const cellRows = new Map<string, { code: string; value: { zoom: number } & Measure }[]>();
    const played: { code: string; value: CameraDataStep['played'][number] extends Grouped<infer V> ? V : never }[] = [];
    const previous: { code: string; value: { key: string | null; view: string | null; zoom: number | null } }[] = [];
    let first: { rig: string; read: StepRead } | null = null, moversRead: CameraDataStep['moversRead'];
    for (const config of playing) {
      const s = readStep(config.rig, index, key);
      first ??= { rig: config.rig, read: s };
      if (s.allMovers.length > s.movers.length) moversRead = { read: s.movers.length, of: s.allMovers.length };
      const held = rig.stop(config.rig, index);
      if (held && held.distance > 0) {
        const { direction, zoom, aim } = input.sourcesOf(index, config.rig);
        const from = direction.from === 'carried' ? direction.step : null;
        const names = [...new Set(held.focus.map(input.name))].sort().slice(0, AIM_NAMED);
        played.push({ code: config.code, value: { direction: { view: viewName(held, face), ...direction }, zoom: { value: zoomOf(held), ...zoom }, aim: { ...aim, parts: held.focus.length, names },
          newGround: from !== null && faceOf(from) !== face, newUnit: from !== null && workUnitOf(input.joinOf.get(from) ?? '') !== workUnitOf(join), ...measure(s, held) } });
      }
      const zooms = [...new Set([1, held ? zoomOf(held) : 1])];
      const projection = held?.projection === 'orthographic' ? { projection: 'orthographic' as const } : {};
      if (!input.playedOnly) for (const [name, r] of cells(face)) for (const z of zooms) {
        const stop = rig.stop(config.rig, index, { view: { r, z, f: 0, ...projection } });
        if (!stop || !(stop.distance > 0)) continue;
        cellRows.set(name, [...(cellRows.get(name) ?? []), { code: config.code, value: { zoom: z, ...measure(s, stop) } }]);
      }
      const prev = rig.neighbours(config.rig, index).prev, prevStop = prev === null ? null : rig.stop(config.rig, prev);
      const prevKey = prev === null ? null : String(steps[prev]?.['key'] ?? '');
      previous.push({ code: config.code, value: { key: prevKey, view: prevStop && prevKey !== null ? viewName(prevStop, faceOf(prevKey)) : null, zoom: prevStop ? zoomOf(prevStop) : null } });
    }
    const prevKey = previous[0]?.value.key ?? null;
    const where: CameraDataStep['where'] = facts?.hand ? 'hand' : facts?.bench ? 'bench' : 'machine';
    const playingCodes = playing.map(c => c.code);
    const groupedCells = [...cellRows].map(([view, rows]) => ({ view, measures: groupConfigs(rows).sort((a, b) => a.zoom - b.zoom) }));
    const groupedPrev = groupConfigs(previous);
    out.push({
      key, join, title: String(steps[index]?.['title'] ?? ''), ground: face, where,
      configs: playingCodes, ...(moversRead ? { moversRead } : {}),
      cells: groupedCells,
      ranked: input.playedOnly ? [] : rankStepCells(groupedCells, groupedPrev[0] ?? null, { bench: where === 'bench', expectedConfigs: playingCodes, resolveView: gizmoView }),
      played: groupConfigs(played), previous: groupedPrev,
      siblings: !input.playedOnly && first ? siblingsOf(key, join, first.rig, first.read) : [],
      loadsLikePrevious: prevKey !== null && loadsLike(input.joins.get(input.joinOf.get(prevKey) ?? ''), input.joins.get(join)),
    });
  }
  return out;
}

export async function cameraData(project: Project, ids: readonly string[], built: { doc: Json; meta: { steps: unknown[]; graphRev?: unknown }; cameraSlots?: readonly CameraSlot[] }, model: GraphModel, samples: readonly Sample[], options: { playedOnly?: boolean } = {}): Promise<Json> {
  const { matrixFileOf, registryRow, BUILDER_ROOT } = await import('./project.ts');
  const row = registryRow(project.dataset, project.root);
  if (!row.manifest) throw new Refused([{ code: 'NO_RENDER_SAMPLE', message: 'the registered project has no manifest' }]);
  const pathTool = await import('../frames/camera_path.ts');
  const visibility = await import('../frames/mesh_visibility.ts');
  const { geometryMeshes } = await import('./mesh_library.ts');
  const { viewJoinFacts } = await import('./rest_lint.ts');
  const { configCode, parseConfigCode } = await import('../../core/build-lanes.js');
  const matrixFile = matrixFileOf(row, project.root);
  const matrix = JSON.parse(fs.readFileSync(matrixFile, 'utf8')) as Parameters<typeof configCode>[0];
  const wanted = new Set(ids), all = built.meta.steps as { key: string; join: string; samples: string[] }[];
  const joinOf = new Map(all.map(s => [s.key, s.join])), labelsOf = new Map(all.map(s => [s.key, new Set(s.samples)]));
  const configs = samples.flatMap(sample => {
    const parsed = parseConfigCode(matrix, sample.code), rig = parsed ? configCode(matrix, parsed) : null;
    return rig ? [{ code: sample.code, rig, plays: (key: string) => !!labelsOf.get(key)?.has(sample.label) }] : [];
  });
  const library = row.lib ? geometryMeshes(project, row.manifest, row.lib) : null;
  const rig = await pathTool.cameraRig(BUILDER_ROOT, project.root, project.dataset, built.doc);
  const id = (key: string): string => key.replace(/^occ\|/, '');
  const written: WrittenCameras | undefined = built.cameraSlots ? new Map(built.cameraSlots.map(s => [s.key, s])) : undefined;
  try {
    const targetSteps = all.filter(s => wanted.has(s.join));
    const expected = targetSteps.flatMap(s => {
      const codes = samples.filter(sample => s.samples.includes(sample.label)).map(sample => sample.code);
      return codes.length ? [{ key: s.key, join: s.join, configs: codes }] : [];
    });
    const steps = readCameraData(rig, visibility, library, {
      keys: targetSteps.map(s => s.key), configs, joinOf,
      facts: viewJoinFacts(model), joins: new Map(model.graph.joins.map(j => [j.id, j])),
      name: key => project.occ.get(id(key))?.name ?? id(key),
      receiversOf: key => [...new Set((project.connectionsOf.get(id(key)) ?? []).flatMap(c => c.members.filter(m => m.occId !== id(key) && !project.occ.get(m.occId)?.fastener).map(m => `occ|${m.occId}`)))],
      sourcesOf: (index, code) => cameraSources(rig.steps(), index, String(rig.variant(code)), written),
      ...(options.playedOnly ? { playedOnly: true } : {}),
    });
    return { rev: model.graph.rev, readOnly: true, configs: samples.map(s => ({ code: s.code, label: s.label })), verdict: cameraVerdict(steps, expected), steps };
  } finally {
    rig.close();
    if (library) visibility.releaseGeometryTrees(library);
  }
}
