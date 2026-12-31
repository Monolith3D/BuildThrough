import { GIZMO_CELLS, gizmoView, gizmoViewName, qangle, viewLevel, type GizmoFace } from '../../core/gizmo-views.ts';
import type { CameraRig, CameraStop, CoverParts, MeshPlacements, Quat } from '../frames/camera_path.ts';
import { boundsOfPoints, type Vec3 } from '../frames/camera_frame.ts';
import { pointInGrown, solidBoxes } from './framing.ts';
import { NEARLY_HIDDEN_PART, OFF_CENTRE, cameraVerdict, cutSeverity, hiddenThreshold, type CameraVerdictCover, type CoverLook, type CutSeverity } from '../frames/camera_contract.ts';
import { BELOW_BENCH, MIRROR_TOL_MM, MIRROR_TOL_SHARE, benchUp, frameFill, mirrorWork, onMirrorPlane, rankStepCells, type RankedCameraCandidate } from '../frames/propose_cameras.ts';
import { openPlaybackRig, type GeometryMeshes, type PlaybackRig } from './mesh_library.ts';
import { Refused, continues, type Join } from './model.ts';
import type { Project, Sample } from './project.ts';
import type { Guide } from '../../core/guide.ts';
import type { BuildConfig } from '../../core/build-lanes.js';
import type { ViewJoinFacts } from './rest_lint.ts';
import type { Compiled } from './build.ts';
import type { CameraSource, CameraSources } from './views.ts';
import { InputError } from '../errors.ts';
import { errMsg, into, occName, pushTo as pushMap } from './util.ts';
import { boxVolume, dot, len, round, sub, unit } from './vec.ts';
import '../builder_contexts.ts';

type Json = Record<string, unknown>;
type Visibility = typeof import('../frames/mesh_visibility.ts');
type Box = readonly [Vec3, Vec3];

const LONG_RATIO = 1.3;
const SIBLING_EXTENT_SHARE = 0.03;
const AIM_NAMED = 8;
const FRAMED_WHOLE = 0.98;
const MOVERS_READ = 16;
const LOADING_KINDS = new Set(['slide', 'place', 'stack']);

const centreOf = (b: Box): Vec3 => [(b[0][0] + b[1][0]) / 2, (b[0][1] + b[1][1]) / 2, (b[0][2] + b[1][2]) / 2];
const extentsOf = (b: Box): number[] => sub(b[1], b[0]).map(v => Math.max(0, v)).sort((x, y) => x - y);
const r2 = (v: number): number => round(v, 2);
const pick = <T>(list: readonly T[], n: number): T[] => list.length <= n ? [...list] : Array.from({ length: n }, (_, i) => list[Math.floor(i * list.length / n)]).filter((x): x is T => x !== undefined);
const largestByBox = (keys: Iterable<string>, placed: ReadonlyMap<string, MeshPlacements>): string | null => {
  let best: string | null = null, bestVol = -1;
  for (const k of keys) {
    const b = placed.get(k)?.box;
    if (!b) continue;
    const v = boxVolume({ min: b[0], max: b[1] });
    if (best === null || v > bestVol) {
      best = k;
      bestVol = v;
    }
  }
  return best;
};

function longAxisOf(corners: readonly Vec3[]): Vec3 | null {
  const b = boundsOfPoints(corners);
  if (!b) return null;
  const extent = sub(b[1], b[0]);
  const [first = 0, second = 1] = [0, 1, 2].sort((x, y) => (extent[y] ?? 0) - (extent[x] ?? 0));
  if (!((extent[first] ?? 0) >= LONG_RATIO * (extent[second] ?? 0)) || !((extent[first] ?? 0) > 0)) return null;
  const axis: Vec3 = [0, 0, 0];
  axis[first] = 1;
  return axis;
}

function screenFill(corners: readonly Vec3[], basis: { right: Vec3; up: Vec3 }): { width: number; height: number; fill: number } {
  const along = (axis: Vec3): number => {
    let lo = Infinity;
    let hi = -Infinity;
    for (const p of corners) {
      const v = dot(p, axis);
      if (v < lo) lo = v;
      if (v > hi) hi = v;
    }
    return hi - lo;
  };
  const width = along(basis.right), height = along(basis.up);
  return { width, height, fill: frameFill(width, height) };
}

export function frameShare(corners: readonly Vec3[], camera: { position: Vec3; right: Vec3; up: Vec3; outward: Vec3; tanHorizontal: number; tanVertical: number; distance?: number; orthographic?: boolean }): { share: number; offCentre: number } | null {
  let x0 = Infinity;
  let x1 = -Infinity;
  let y0 = Infinity;
  let y1 = -Infinity;
  const ortho = camera.orthographic === true;
  for (const p of corners) {
    const v = sub(p, camera.position);
    const depth = -dot(v, camera.outward);
    const scale = ortho ? (camera.distance ?? depth) : depth;
    if ((!ortho && !(depth > 1e-6)) || !(scale > 1e-6)) continue;
    const x = dot(v, camera.right) / (scale * camera.tanHorizontal);
    const y = dot(v, camera.up) / (scale * camera.tanVertical);
    if (x < x0) x0 = x;
    if (x > x1) x1 = x;
    if (y < y0) y0 = y;
    if (y > y1) y1 = y;
  }
  if (!(x1 >= x0)) return null;
  const w = Math.max(0, Math.min(1, x1) - Math.max(-1, x0));
  const h = Math.max(0, Math.min(1, y1) - Math.max(-1, y0));
  return { share: Number(((w * h) / 4).toPrecision(3)), offCentre: r2(Math.max(Math.abs((x0 + x1) / 2), Math.abs((y0 + y1) / 2))) };
}

export const cameraCells = (face: GizmoFace): [string, Quat][] => GIZMO_CELLS.filter(cell => cell.name.includes('+') || cell.dir[0] === 0)
  .flatMap((cell): [string, Quat][] => {
    const name = `GROUND(${face}):${cell.name}`;
    const q = gizmoView(name);
    return q && viewLevel(q, face).level ? [[name, q]] : [];
  })
  .sort((a, b) => a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0);

export function loadsLike(a: Join | undefined, b: Join | undefined): boolean {
  if (!a || !b || a.id === b.id) return false;
  const loads = (j: Join): string => [...new Set((j.inputs ?? []).filter(i => LOADING_KINDS.has(i.how.kind)).map(i => `${i.how.kind}|${JSON.stringify(i.how.dir ?? null)}`))].sort().join(';');
  const la = loads(a);
  return !!la && la === loads(b) && (JSON.stringify(a.base ?? null) === JSON.stringify(b.base ?? null) || continues(b) === a.id);
}

type Role = 'mover' | 'receiver' | 'aim';
interface Cut { part: string; role: Role; at: 'start' | 'finish'; share: number; severity: CutSeverity }
export interface Measure {
  fill: number;
  long: 'across' | 'upright' | null;
  movers: { share: number; offCentre: number } | null;
  belowBench: boolean;
  inside: string | null;
  frameMm: number;
  onYZPlane: boolean;
  symmetric: boolean;
  hidden: { part: string; role: 'mover' | 'receiver'; at: 'start' | 'finish'; share: number; by: string[] }[];
  nearlyHidden?: { part: string; share: number; by: string[] }[];
  cut: Cut[];
  aside: { part: string; at: 'start' | 'finish'; share: number }[];
  insertion: { part: string; offAxisDeg: number; fromEntrySide: boolean }[];
}
type Grouped<T> = T & { configs: string[] };
type Played = { direction: CameraSource & { view: string | null }; zoom: CameraSource & { value: number }; aim: CameraSource & { parts: number; names: string[] }; newGround: boolean; newUnit: boolean; bare?: string[] } & Measure;
type Cover = Omit<CameraVerdictCover, 'configs'> & { zoom: number };
export interface CameraDataStep {
  key: string;
  join: string;
  title: string;
  ground: GizmoFace;
  where: 'bench' | 'hand' | 'machine';
  configs: string[];
  moversRead?: { read: number; of: number };
  cells: { view: string; measures: Grouped<{ zoom: number } & Measure>[] }[];
  ranked: RankedCameraCandidate[];
  played: Grouped<Played>[];
  covers?: Grouped<Cover>[];
  failed?: Grouped<{ why: string }>[];
  previous: Grouped<{ key: string | null; view: string | null; zoom: number | null }>[];
  siblings: { key: string; join: string; view: string | null; zoom: number }[];
  loadsLikePrevious: boolean;
}
export type DataRig = Pick<CameraRig, 'steps' | 'admits' | 'scene' | 'things' | 'picture' | 'covers' | 'measurable' | 'stop' | 'placements' | 'previous'>;
interface DataInput {
  keys: readonly string[];
  configs: readonly { code: string; rig: string; plays: (key: string) => boolean }[];
  joinOf: ReadonlyMap<string, string>;
  facts: ReadonlyMap<string, ViewJoinFacts>;
  joins: ReadonlyMap<string, Join>;
  name: (key: string) => string;
  receiversOf: (key: string) => string[];
  sourcesOf: (key: string) => CameraSources;
  playedOnly?: boolean;
  coversOnly?: boolean;
}
export function groupConfigs<T extends object>(rows: readonly { code: string; value: T }[]): Grouped<T>[] {
  const out = new Map<string, Grouped<T>>();
  for (const { code, value } of rows) {
    const k = JSON.stringify(value);
    const known = out.get(k);
    if (known) known.configs.push(code);
    else out.set(k, { configs: [code], ...value });
  }
  return [...out.values()];
}

type Scene = ReturnType<Visibility['placedScene']> & { placed: Map<string, MeshPlacements> };
interface ThingRead { keys: string[]; name: string; beat: string; start: Scene; finish: Scene; seat: Box | null; travel: Vec3 | null }
interface StepRead {
  index: number;
  face: GizmoFace;
  things: ThingRead[];
  read: ThingRead[];
  movers: Set<string>;
  receivers: string[];
  at: (moment: number) => Scene;
  symmetric: boolean;
}
interface Answer { played: Played | null; cells: { view: string; value: { zoom: number } & Measure }[]; moversRead?: { read: number; of: number } }

export function readCameraData(rig: DataRig, visibility: Visibility, library: GeometryMeshes | null, input: DataInput): CameraDataStep[] {
  const steps = rig.steps();
  const indexOf = new Map(steps.map((s, i) => [s.key, i]));
  const factsOf = (key: string): ViewJoinFacts | undefined => input.facts.get(input.joinOf.get(key) ?? '');
  const faceOf = (key: string): GizmoFace => factsOf(key)?.face ?? steps[indexOf.get(key) ?? -1]?.rests ?? 'BOTTOM';
  const cellsOf = new Map<GizmoFace, [string, Quat][]>();
  const cells = (face: GizmoFace): [string, Quat][] => into(cellsOf, face, () => cameraCells(face));
  const viewName = (stop: CameraStop, face: GizmoFace): string | null => !stop.view ? null : (stop.view.f ? undefined : cells(face).find(([, q]) => qangle(q, stop.view?.r ?? [0, 0, 0, 1]) < 1e-3))?.[0] ?? gizmoViewName({ r: stop.view.r, f: stop.view.f });
  const zoomOf = (stop: CameraStop): number => r2(stop.view?.z ?? 1);
  const shownReceivers = (movers: readonly string[], end: ReadonlyMap<string, MeshPlacements>): string[] => {
    const moving = new Set(movers);
    return [...new Set(movers.flatMap(input.receiversOf))].filter(k => !moving.has(k) && end.has(k) && rig.measurable(k));
  };
  const boxOf = (keys: readonly string[], placed: ReadonlyMap<string, MeshPlacements>): Box | null => boundsOfPoints(keys.flatMap(k => placed.get(k)?.box ?? []));

  const readStep = (code: string, index: number, key: string): StepRead => {
    const face = faceOf(key), facts = factsOf(key), scenes = new Map<number, Scene>();
    const at = (moment: number): Scene => into(scenes, moment, () => { const placed = rig.placements(code, index, moment); return Object.assign(visibility.placedScene(library, placed), { placed }); });
    const things = rig.things(code, index).flatMap(({ keys: all, from, to }): ThingRead[] => {
      const keys = all.filter(k => rig.measurable(k));
      if (!keys.length) return [];
      const start = at(from), finish = at(to), before = boxOf(keys, start.placed), seat = boxOf(keys, finish.placed), travel = before && seat ? sub(centreOf(seat), centreOf(before)) : null;
      return [{ keys, name: input.name(largestByBox(keys, finish.placed) ?? keys[0] as string), beat: `${from}|${to}`, start, finish, seat, travel: travel && len(travel) > 1 ? travel : null }];
    });
    const movers = new Set(things.flatMap(({ keys }) => keys)), end = at(1).placed, receivers = shownReceivers([...movers], end);
    if (facts?.bench || facts?.hand) {
      const host = largestByBox([...new Set([...receivers, ...(rig.stop(code, index)?.focus ?? [])])].filter(k => !movers.has(k) && end.has(k) && rig.measurable(k)), end);
      if (host && !receivers.includes(host)) receivers.push(host);
    }
    const swept = [...movers].flatMap(k => { const own = boundsOfPoints([...(at(0).placed.get(k)?.box ?? []), ...(end.get(k)?.box ?? [])]); return own ? [own] : []; });
    const whole = boundsOfPoints([...end.values()].flatMap(p => p.box)), size = whole ? Math.max(1, len(sub(whole[1], whole[0]))) : 1;
    return { index, face, things, read: input.playedOnly ? things : pick(things, MOVERS_READ), movers, receivers, at, symmetric: !!whole && mirrorWork(swept, (whole[0][0] + whole[1][0]) / 2, Math.max(MIRROR_TOL_MM, MIRROR_TOL_SHARE * size)) };
  };

  const order = (a: { part: string; at?: string }, b: { part: string; at?: string }): number => a.part < b.part ? -1 : a.part > b.part ? 1 : (a.at ?? '') < (b.at ?? '') ? -1 : (a.at ?? '') > (b.at ?? '') ? 1 : 0;
  const cutOf = (camera: ReturnType<Visibility['stopCamera']>, keys: readonly string[], scene: Scene, part: string, role: Role, at: 'start' | 'finish'): Cut[] => {
    const inFrame = visibility.framed(camera, keys, scene)?.share ?? 0;
    return inFrame < FRAMED_WHOLE ? [{ part, role, at, share: r2(1 - inFrame), severity: cutSeverity(role) }] : [];
  };
  const insideOf = (stop: CameraStop, scenes: readonly Scene[]): string | null => {
    if (stop.projection === 'orthographic') return null;
    for (const { placed } of scenes) for (const [key, { box: [min, max], solids }] of placed) if (/^(occ|tmpdup)\|/.test(key) && pointInGrown(...stop.eye, { min, max }) && solidBoxes(solids.flat()).some(box => pointInGrown(...stop.eye, box))) return input.name(key);
    return null;
  };

  const blockersOf = (by: Record<string, number> | undefined): string[] => [...new Set(Object.entries(by ?? {}).sort((a, b) => b[1] - a[1]).map(([o]) => input.name(o)))].slice(0, 3);
  const measure = (s: StepRead, stop: CameraStop): Measure => {
    const camera = visibility.stopCamera(stop), outward = unit(camera.outward), end = s.at(1), first = s.at(0);
    const framed = stop.focus.filter(k => end.placed.has(k) && rig.measurable(k));
    const corners = (framed.length ? framed : [...end.placed.keys()]).flatMap(k => end.placed.get(k)?.solids.flat() ?? []);
    const screen = screenFill(corners, camera);
    const longAxis = corners.length ? longAxisOf(corners) : null;
    const long = longAxis ? (Math.abs(dot(longAxis, camera.up)) > Math.abs(dot(longAxis, camera.right)) && screen.height > screen.width ? 'upright' : 'across') : null;
    const cluster = new Set([...s.movers, ...s.receivers]), hidden: Measure['hidden'] = [], nearlyHidden: NonNullable<Measure['nearlyHidden']> = [], cut: Cut[] = [];
    const hide = (keys: readonly string[], part: string, role: 'mover' | 'receiver', at: 'start' | 'finish', scene: Scene, limit: number, blocks: (key: string) => boolean, end?: Box): boolean => {
      const blockers = [...scene.placed.keys()].filter(blocks), shareOf = (within?: Box) => visibility.meshHiddenShare(camera, keys, blockers, scene, within, true), past = (read: ReturnType<typeof shareOf>, most: number): boolean => !!read && read.share >= most - 1e-9;
      const read = shareOf(), nearly = role === 'mover' && at === 'finish' && past(read, NEARLY_HIDDEN_PART);
      if (!read || !(nearly || past(read, limit))) return false;
      const share = r2(read.share), by = blockersOf(read.by), whole = past(read, limit) && (!end || past(shareOf(end), limit));
      if (whole) hidden.push({ part, role, at, share, by }); else if (nearly) nearlyHidden.push({ part, share, by });
      return whole;
    };
    for (const { keys, name, start, finish, seat, travel } of s.read) {
      cut.push(...cutOf(camera, keys, start, name, 'mover', 'start'), ...cutOf(camera, keys, finish, name, 'mover', 'finish'));
      if (!hide(keys, name, 'mover', 'start', start, hiddenThreshold('start', 'mover'), o => !cluster.has(o))) hide(keys, name, 'mover', 'start', start, hiddenThreshold('finish', 'mover'), () => true);
      hide(keys, name, 'mover', 'finish', finish, hiddenThreshold('finish', 'mover'), () => true, travel && seat ? visibility.exposedEnd(seat, travel) ?? undefined : undefined);
    }
    for (const key of s.receivers) for (const [at, scene] of [['start', first], ['finish', end]] as const) if (scene.placed.has(key)) {
      cut.push(...cutOf(camera, [key], scene, input.name(key), 'receiver', at));
      hide([key], input.name(key), 'receiver', at, scene, hiddenThreshold(at, 'receiver'), o => at === 'start' ? !cluster.has(o) : !s.movers.has(o));
    }
    for (const key of stop.focus) if (!cluster.has(key) && end.placed.has(key)) cut.push(...cutOf(camera, [key], end, input.name(key), 'aim', 'finish'));
    const beats = new Map<string, ThingRead[]>(), aside: Measure['aside'] = [];
    for (const thing of s.things) pushMap(beats, thing.beat, thing);
    for (const [lead, ...more] of beats.values()) if (lead) for (const at of ['start', 'finish'] as const) {
      const off = visibility.framed(camera, [lead, ...more].flatMap(({ keys }) => keys), lead[at])?.offCentre ?? 0;
      if (off > OFF_CENTRE) aside.push({ part: lead.name, at, share: r2(off) });
    }
    const moverCorners = [...s.movers].flatMap(k => [...(first.placed.get(k)?.solids.flat() ?? []), ...(end.placed.get(k)?.solids.flat() ?? [])]);
    return {
      fill: r2(screen.fill), long, hidden: hidden.sort(order), ...(nearlyHidden.length ? { nearlyHidden: nearlyHidden.sort(order) } : {}), cut: cut.sort(order), aside: aside.sort(order),
      insertion: s.read.flatMap(({ name, travel }) => {
        if (!travel) return [];
        const along = dot(outward, unit(travel));
        return [{ part: name, offAxisDeg: Math.round(Math.acos(Math.min(1, Math.abs(along))) * 180 / Math.PI), fromEntrySide: along < -1e-6 }];
      }).sort(order),
      movers: moverCorners.length ? frameShare(moverCorners, camera) : null, belowBench: dot(outward, benchUp(s.face)) < BELOW_BENCH, inside: insideOf(stop, [first, s.at(0.5), end]), frameMm: Math.round(camera.frameHeightMm), onYZPlane: onMirrorPlane(outward), symmetric: s.symmetric,
    };
  };

  const units = new Map<string, string>();
  const workUnitOf = (id: string): string => into(units, id, () => {
    const facts = input.facts.get(id);
    let root = id;
    if (facts?.bench || facts?.hand) for (let guard = 0, prev = continues(input.joins.get(root) ?? ({} as Join)); prev && input.joins.has(prev) && guard < 10000; guard++, prev = continues(input.joins.get(root) ?? ({} as Join))) root = prev;
    return facts?.bench || facts?.hand ? `bench:${root}` : 'machine';
  });

  let byMovers: Map<string, { key: string; index: number; code: string; movers: string[] }[]> | null = null;
  const moverNames = (movers: readonly string[]): string => movers.map(input.name).sort().join('|'), moversOn = (code: string, index: number): string[] => rig.scene(code, index).moving.filter(k => rig.measurable(k));
  const receiverOf = (code: string, index: number, movers: readonly string[]): { key: string; extents: number[] } | null => {
    const end = rig.placements(code, index, 1, [...movers, ...new Set(movers.flatMap(input.receiversOf))]);
    const best = largestByBox(shownReceivers(movers, end), end);
    const box = best ? end.get(best)?.box : undefined;
    return best && box ? { key: best, extents: extentsOf(box) } : null;
  };
  const siblingsOf = (key: string, join: string, code: string, at: number): CameraDataStep['siblings'] => {
    const mine = moversOn(code, at);
    if (!mine.length) return [];
    if (!byMovers) {
      byMovers = new Map();
      for (const config of input.configs) for (const [index, { key: k }] of steps.entries()) {
        if (!config.plays(k) || !rig.admits(config.rig, index) || [...byMovers.values()].some(rows => rows.some(row => row.key === k))) continue;
        const movers = moversOn(config.rig, index);
        if (movers.length) pushMap(byMovers, moverNames(movers), { key: k, index, code: config.rig, movers });
      }
    }
    const own = receiverOf(code, at, mine);
    if (!own) return [];
    return (byMovers.get(moverNames(mine)) ?? []).flatMap(other => {
      const otherJoin = input.joinOf.get(other.key);
      if (other.key === key || !otherJoin || otherJoin === join) return [];
      const theirs = receiverOf(other.code, other.index, other.movers);
      if (!theirs || theirs.key === own.key || !theirs.extents.every((e, n) => Math.abs(e - (own.extents[n] ?? 0)) <= SIBLING_EXTENT_SHARE * Math.max(e, 1))) return [];
      const stop = rig.stop(other.code, other.index);
      return stop ? [{ key: other.key, join: otherJoin, view: viewName(stop, faceOf(other.key)), zoom: zoomOf(stop) }] : [];
    });
  };

  const seen = <T extends CameraStop | null>(stop: T): T => {
    if (stop && !(stop.distance > 0)) throw new Error(`nothing it looks at has a shape: ${stop.focus.map(input.name).sort().slice(0, AIM_NAMED).join(', ')}`);
    return stop;
  };
  const answerOf = (code: string, index: number, key: string, join: string): Answer => {
    const held = seen(rig.stop(code, index)), s = readStep(code, index, key), { face } = s, out: Answer = { played: null, cells: [], ...(s.things.length > s.read.length ? { moversRead: { read: s.read.length, of: s.things.length } } : {}) };
    if (held) {
      const { direction, zoom, aim } = input.sourcesOf(key), from = direction.from === 'carried' ? direction.step : null, { start, finish } = rig.scene(code, index), bare = [...new Set([...start, ...finish])].filter(k => !rig.measurable(k)).map(input.name).sort();
      out.played = {
        direction: { view: viewName(held, face), ...direction }, zoom: { value: zoomOf(held), ...zoom }, aim: { ...aim, parts: held.focus.length, names: [...new Set(held.focus.map(input.name))].sort().slice(0, AIM_NAMED) },
        newGround: from !== null && faceOf(from) !== face, newUnit: from !== null && workUnitOf(input.joinOf.get(from) ?? '') !== workUnitOf(join), ...(bare.length ? { bare } : {}), ...measure(s, held)
      };
    }
    if (input.playedOnly) return out;
    const projection = held?.projection === 'orthographic' ? { projection: 'orthographic' as const } : {};
    for (const [view, r] of cells(face)) for (const z of new Set([1, held ? zoomOf(held) : 1])) {
      const stop = rig.stop(code, index, { view: { r, z, f: 0, ...projection } });
      if (stop && stop.distance > 0) out.cells.push({ view, value: { zoom: z, ...measure(s, stop) } });
    }
    return out;
  };
  const coverOf = (code: string, stop: CameraStop, { work, own, added }: CoverParts): Cover => {
    const placed = rig.placements(code, stop.index, 1), scene = Object.assign(visibility.placedScene(library, placed), { placed }), camera = visibility.stopCamera(stop);
    const aimed = work === 'prepares' ? stop.focus.filter(k => placed.has(k)) : [], { fill, looks } = visibility.pictureLooks(camera, [aimed.length ? aimed : own, added].map(keys => new Set(keys)), scene);
    const [ownLook, addedLook] = looks.map(({ area, seen, by }): CoverLook => ({ seen: seen && round(seen, 3), area: round(area, 3), by: blockersOf(by) })) as [CoverLook, CoverLook];
    return { stage: steps[stop.index]?.stage ?? '', view: viewName(stop, faceOf(stop.key)), zoom: zoomOf(stop), inside: insideOf(stop, [scene]), work, fill: round(fill, 3), own: ownLook, added: addedLook };
  };

  const viewed = new Map<string, Map<string, boolean>>(), judged = new Map<string, Cover>();
  /** Builds whose stage picture has the same camera, shows the same parts and is about the same parts share one answer. */
  const judgedCover = (code: string, index: number, cover: ReturnType<DataRig['covers']>[number]): Cover => {
    const stop = seen(cover.stop()), view = JSON.stringify(stop), inView = into(viewed, view, () => new Map()), shown = rig.scene(code, index).finish, unread = shown.filter(k => !inView.has(k));
    if (unread.length) {
      const placed = rig.placements(code, index, 1, unread), camera = visibility.stopCamera(stop);
      for (const k of unread) { const own = placed.get(k); inView.set(k, !own || visibility.inPicture(camera, own.box)); }
    }
    return into(judged, JSON.stringify([view, cover.parts, shown.filter(k => inView.get(k))]), () => coverOf(code, stop, cover.parts));
  };

  interface Gathered { answers: { code: string; value: Answer }[]; covers: { code: string; value: Cover }[]; failed: { code: string; value: { why: string } }[]; previous: { code: string; value: { key: string | null; view: string | null; zoom: number | null } }[]; siblings: CameraDataStep['siblings'] }
  const gathered = new Map<string, Gathered>(), known = new Map<string, Answer>();
  const stopOf = (code: string, index: number): CameraStop | null => { try { return rig.stop(code, index); } catch { return null; } };
  for (const config of input.configs) {
    const covers = new Map(rig.covers(config.rig).map(cover => [cover.key, cover]));
    for (const key of input.keys) {
      const index = indexOf.get(key), join = input.joinOf.get(key);
      const cover = covers.get(key);
      if (index === undefined || join === undefined || !config.plays(key) || !rig.admits(config.rig, index) || (input.coversOnly && !cover)) continue;
      const own = into(gathered, key, () => ({ answers: [], covers: [], failed: [], previous: [], siblings: [] })), { code } = config;
      try {
        if (!input.coversOnly) own.answers.push({ code, value: into(known, rig.picture(config.rig, index), () => answerOf(config.rig, index, key, join)) });
        if (cover) own.covers.push({ code, value: judgedCover(config.rig, index, cover) });
        if (input.coversOnly) continue;
        const before = rig.previous(config.rig, index), stop = before === null ? null : stopOf(config.rig, before), beforeKey = before === null ? null : steps[before]?.key ?? '';
        own.previous.push({ code, value: { key: beforeKey, view: stop && beforeKey !== null ? viewName(stop, faceOf(beforeKey)) : null, zoom: stop ? zoomOf(stop) : null } });
        if (!input.playedOnly && own.previous.length === 1) own.siblings = siblingsOf(key, join, config.rig, index);
      } catch (error) { own.failed.push({ code, value: { why: errMsg(error) } }); }
    }
  }
  return input.keys.flatMap(key => {
    const own = gathered.get(key), join = input.joinOf.get(key);
    if (!own || join === undefined) return [];
    const { answers, covers, failed, previous, siblings } = own, facts = factsOf(key), step = steps[indexOf.get(key) ?? -1], prevKey = previous[0]?.value.key ?? null, cellRows = new Map<string, { code: string; value: { zoom: number } & Measure }[]>();
    const where: CameraDataStep['where'] = facts?.hand ? 'hand' : facts?.bench || (!facts && step?.rests) ? 'bench' : 'machine', playing = [...new Set([...answers, ...covers, ...failed].map(({ code }) => code))], before = groupConfigs(previous);
    for (const { code, value } of answers) for (const cell of value.cells) pushMap(cellRows, cell.view, { code, value: cell.value });
    const groupedCells = [...cellRows].map(([view, rows]) => ({ view, measures: groupConfigs(rows).sort((a, b) => a.zoom - b.zoom) })), moversRead = answers.find(({ value }) => value.moversRead)?.value.moversRead;
    return [{
      key, join, title: step?.title ?? '', ground: faceOf(key), where, configs: playing, ...(moversRead ? { moversRead } : {}),
      cells: groupedCells, ranked: input.playedOnly ? [] : rankStepCells(groupedCells, before[0] ?? null, { bench: where === 'bench', expectedConfigs: playing, resolveView: gizmoView }),
      played: groupConfigs(answers.flatMap(({ code, value }) => value.played ? [{ code, value: value.played }] : [])), ...(covers.length ? { covers: groupConfigs(covers) } : {}), ...(failed.length ? { failed: groupConfigs(failed) } : {}),
      previous: before, siblings, loadsLikePrevious: prevKey !== null && loadsLike(input.joins.get(input.joinOf.get(prevKey) ?? ''), input.joins.get(join)),
    }];
  });
}

const partId = (key: string): string => key.replace(/^occ\|/, '');
const namesOf = (project: Pick<Project, 'occ' | 'connectionsOf'>, rig: Pick<CameraRig, 'name'>): Pick<DataInput, 'name' | 'receiversOf'> => ({
  name: key => project.occ.has(partId(key)) ? occName(project, partId(key)) : rig.name(key),
  receiversOf: key => [...new Set((project.connectionsOf.get(partId(key)) ?? []).flatMap(c => c.members.filter(m => m.occId !== partId(key) && !project.occ.get(m.occId)?.fastener).map(m => `occ|${m.occId}`)))],
});
async function onRig<T>(project: Project, guide: Guide, work: (playback: PlaybackRig, visibility: Visibility) => T): Promise<T> {
  const playback = await openPlaybackRig(project, guide);
  if (!playback) throw new Refused([{ code: 'NO_RENDER_SAMPLE', message: 'the registered project has no manifest' }]);
  const visibility = await import('../frames/mesh_visibility.ts');
  try { return work(playback, visibility); }
  finally {
    playback.close();
    if (playback.library) visibility.releaseGeometryTrees(playback.library);
  }
}

const EVERYTHING: CameraSource = { from: 'everything', step: null }, HOME: CameraSource = { from: 'home', step: null };
export async function cameraData({ project, graph, checked: { model }, made }: Compiled, ids: readonly string[], samples: readonly Sample[], options: { playedOnly?: boolean } = {}): Promise<Json> {
  const { viewJoinFacts } = await import('./rest_lint.ts'), wanted = new Set(ids), target = made.steps.filter(s => wanted.has(s.join)), labelsOf = new Map(made.steps.map(s => [s.key, new Set(s.samples)]));
  return onRig(project, made.guide, ({ rig, library, rigCode }, visibility) => {
    const steps = readCameraData(rig, visibility, library, {
      keys: target.map(s => s.key), configs: samples.flatMap(({ code, label }) => { const own = rigCode(code); return own ? [{ code, rig: own, plays: (key: string) => !!labelsOf.get(key)?.has(label) }] : []; }),
      joinOf: new Map([...made.pages].map(([page, { join }]) => [page, join])), facts: viewJoinFacts(model), joins: new Map(model.graph.joins.map(j => [j.id, j])),
      ...namesOf(project, rig), sourcesOf: key => made.cameras.get(key) ?? { direction: HOME, zoom: HOME, aim: EVERYTHING }, ...(options.playedOnly ? { playedOnly: true } : {}),
    });
    const expected = target.flatMap(s => { const configs = samples.filter(sample => s.samples.includes(sample.label)).map(sample => sample.code); return configs.length ? [{ key: s.key, join: s.join, configs }] : []; });
    return { rev: graph.rev, readOnly: true, configs: samples.map(s => ({ code: s.code, label: s.label })), verdict: cameraVerdict(steps, expected), steps };
  });
}

export function checkGuide(project: Project, guide: Guide, wants: (builds: ReadonlyMap<string, BuildConfig>) => { codes: readonly string[]; keys?: ReadonlySet<string> }, coversOnly = false): Promise<{ codes: readonly string[]; steps: CameraDataStep[] }> {
  return onRig(project, guide, ({ rig, library }, visibility) => {
    if (!library) throw new InputError(`${project.dataset} has no shapes to look at`);
    const { codes, keys } = wants(rig.builds), pages = guide.pages.map(({ id }) => id).filter(id => !keys || keys.has(id));
    return { codes, steps: readCameraData(rig, visibility, library, {
      keys: pages, configs: codes.map(code => ({ code, rig: code, plays: () => true })), joinOf: new Map(pages.map(id => [id, id])), facts: new Map(), joins: new Map(),
      ...namesOf(project, rig), sourcesOf: () => ({ direction: HOME, zoom: HOME, aim: EVERYTHING }), playedOnly: true, coversOnly,
    }) };
  });
}
