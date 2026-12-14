import { admittedOccurrences, bodiesOf, sampleHasOccurrence } from './project.ts';
import { isStandIn, realOf, standInId } from './tools.ts';
import { smartDescriptor, smartExists, smartTarget } from './smart.ts';
import { narrationContextId, narrationDuplicateTarget } from '../../core/narration-identity.js';
import { cellsSelected } from '../../core/matrix-selection-domain.js';
import { contextAt } from './context.ts';
import type { ContextAt } from './context.ts';
import { faceLibrary, seatedWithin, receiverEnclosure } from './faces.ts';
import type { PartMesh } from './faces.ts';
import type { ConnectionMember, Project, Sample, Seat } from './project.ts';
import { guideSamples, hardwareOf, modelsAt } from './project.ts';
import type { Approach, Axis, ForwardIdentity, Graph, How, Input, Join, Motion, Pivot, Problem, Rock, Selector, WorkingFrame } from './model.ts';
import { AXES, STACK_SPREAD_MM, SUPPLIED_TOUCH_MM, benchInspection, borrowsScene, buildsUnit, continues, globMatch, inspectsUnit, isRest, literalOf, presentationOf, presentationReferences, restJoinOf, resultUses, statesUnit, teachingOf, withRest } from './model.ts';
import { resolveCameras, resolveMechanics } from './vars.ts';
import type { Box, Vec3 } from './vec.ts';
import { add, boxDistance, boxOf, boxesOverlap, cross, dot, extentAlong, invertRigid, len, parseDirection, projectionsOverlap, scale, sub, turnPoint, unit, transformBox, transformDir, transformPoint } from './vec.ts';
import type { FrameRotation } from './working.ts';
import { transformedBox, turnMatrix } from './working.ts';
import type { Beat, Operation, SegmentOf } from './operations.ts';
import { beatsOf, runLayout, sampleOperations } from './operations.ts';
import { must, numAt } from '../checked.ts';
import { fastenerTransition, looseFastener, threadPartners } from './fastener.ts';
import type { FastenerState } from './fastener.ts';
import type { Copies } from './repeat.ts';
import { copiesOf } from './repeat.ts';
import type { GuideStep, StepState } from './guide.ts';
import { guideSteps, planBeats, playedOperations, stepStates } from './guide.ts';
import { PartSet } from './part_set.ts';

export interface Hinged { axis: Vec3; origin: Vec3; angle: number; through: string[] }
export interface Arrival {
  input: number
  kind: How['kind'] | 'unit' | 'actuate' | 'unscrew' | 'retighten' | 'leave' | 'push'
  occ: string[]
  dir: Vec3 | null
  distance: number
  legs: Vec3[]
  startLegs?: number
  screw: boolean
  threadedOnto?: string
  threadAxis?: Vec3
  order: number
  sub: number
  unit: string | null
  stackScrew: string | null
  blind: boolean
  authoredDistance: boolean
  hinge: Hinged | null
  alignment?: boolean
  rocking?: boolean
  slideIn?: boolean
  held?: boolean
  short?: number
  coupled?: boolean | 'entry'
  approach?: true
}
export interface Instance {
  id: string
  index: number
  origin: string[]
  startParts: string[]
  baseParts: string[]
  arrivals: Arrival[]
  partsAfter: string[]
  waits?: Arrival[]
}
export interface Preparation { id: string; instance: string; faces: [string, string[]][] }
export interface NodeModel {
  join: Join
  exists: boolean
  instances: Instance[]
  preparation?: Preparation[]
  context?: ContextAt
  worked?: Map<string, string[]>
  label: string
  chapter: string
  lifetime?: 'result'|'step'
}
interface ResultFrame {
  kind: 'seat' | 'bench'; offset: Vec3; installedBy: string | null; rotation?: FrameRotation
  authoredOffset?: true
}
type SeatOf = (occId: string) => Seat | undefined;
export interface SampleModel {
  sample: Sample
  nodes: Map<string, NodeModel>
  walk: string[]
  owner: Map<string, { join: string; role: 'base' | 'input' | 'given' | 'reference'; where?: string }>
  frames: Map<string, ResultFrame>
  instanceOf: Map<string, string>
  problems: Problem[]
  present: Map<string, ReadonlySet<string>>
  installedInto: Map<string, { join: string; into: string; arrival: Arrival }>
  filterHits: Map<string, number>
  operations: Map<string, Operation[]>
  initialPose: (occId: string) => Vec3
  posesAfter: Map<string, ReadonlyMap<string, Vec3>>
  posesBefore: Map<string, ReadonlyMap<string, Vec3>>
  rotationsBefore?: Map<string, ReadonlyMap<string, FrameRotation>>
  rotationsAfter?: Map<string, ReadonlyMap<string, FrameRotation>>
  copies: Copies
  states: Map<string, StepState>
}
export interface Use { join: string; role: 'base' | 'input'; index: number }
export interface GraphModel {
  graph: Graph
  project: Project
  samples: SampleModel[]
  walk: string[]
  uses: Map<string, Use[]>
  chainStart: Map<string, string>
  branchParent: Map<string, string>
  chapterOf: Map<string, string | null>
  steps: GuideStep[]
  problems: Problem[]
}

export const stateMove = (a: Pick<Arrival, 'kind'>): boolean => a.kind === 'actuate' || a.kind === 'unscrew' || a.kind === 'retighten' || a.kind === 'push';
export const insertionDir = (a: Pick<Arrival, 'legs' | 'dir'>): Vec3 | null => { const last = a.legs[a.legs.length - 1]; return last && len(last) > 1e-9 ? unit(last) : a.dir; };

const BIND_TIE_MM = 1.0;
export const STACK_AXIS_TOL_MM = 1.6;
const FASTENER_AXIS_TOL_DEG = 5;
const COAXIAL_NEAR_MM = 25;
const COAXIAL_CANDIDATES = 32;
const COAXIAL_READS = 12;
const MIN_APPROACH_MM = 12;
const MAX_APPROACH_MM = 400;
const CLUSTER_GAP_MM = 2;
const SIDE_PLANE_MM = 0.1;

export function selectorText(selector: Selector): string {
  if (selector.position) return `@${selector.position}`;
  if (selector.occ) return selector.occ.length === 1 ? `occ ${selector.occ[0]}` : `${selector.occ.length} occurrences`;
  return `${selector.name ?? '*'}${selector.in ? ' in ' + selector.in.join(', ') : ''}${selector.parent ? ' directly under ' + selector.parent : ''}${selector.side ? ' on the ' + selector.side + ' side' : ''}${selector.seatedIn ? ' seated in ' + selectorText(selector.seatedIn) : ''}${selector.along ? ' along ' + selector.along : ''}${selector.with?.length ? ' with ' + selector.with.map(selectorText).join(', ') + ' installed' : ''}${selector.supplied?.length ? ' supplied with ' + selector.supplied.map(selectorText).join(', ') : ''}`;
}

const selectorMemo = new WeakMap<Sample, Map<string, string[]>>();
export function resolveSelector(project: Project, graph: Graph, sample: Sample, selector: Selector, depth = 0): string[] {
  if (selector.position) {
    const named = graph.positions[selector.position];
    if (!named || depth > 0) return [];
    return resolveSelector(project, graph, sample, named, depth + 1);
  }
  let memo = selectorMemo.get(sample);
  if (!memo) { memo = new Map(); selectorMemo.set(sample, memo); }
  const memoKey = JSON.stringify(selector);
  const known = memo.get(memoKey);
  if (known) return [...known];
  const found = resolveFresh(project, sample, selector);
  memo.set(memoKey, found);
  return [...found];
}

function resolveFresh(project: Project, sample: Sample, selector: Selector): string[] {
  const out: string[] = [];
  if (selector.occ) {
    for (const id of selector.occ) if (sampleHasOccurrence(sample,id)) out.push(id);
    return out;
  }
  const scopes = (selector.in ?? []).map(glob => glob.toLowerCase());
  for (const id of admittedOccurrences(sample)) {
    const occ = project.occ.get(id);
    if (!occ) continue;
    if(occ.narration&&!scopes.includes(occ.narration.descriptor)) continue;
    if (selector.name !== undefined && !globMatch(selector.name, occ.name)) continue;
    if (scopes.length && !scopes.every(glob => occ.scope.some(segment => globMatch(glob, segment)))) continue;
    if (selector.parent !== undefined && !globMatch(selector.parent, occ.scope[occ.scope.length - 1] ?? '')) continue;
    out.push(id);
  }
  const order = orderOf(project, sample);
  const ordered = out.sort((a, b) => (order.get(a) ?? 0) - (order.get(b) ?? 0) || (a < b ? -1 : 1));
  const sorted = selector.along ? ordered.filter(id => longestAxis(sample.seat(id)) === selector.along) : ordered;
  if (!selector.seatedIn) return sorted;
  const at = sample.reference ?? sample;
  const holders = resolveFresh(project, at, selector.seatedIn);
  return sorted.filter(id => holders.some(h => h !== id && seatedIn(project, at, id, h)));
}

const ALONG_MARGIN_MM = 0.1;
export function longestAxis(seat: Seat | undefined): Axis | null {
  if (!seat) return null;
  const size = [0, 1, 2].map(k => (seat.box.max[k] ?? 0) - (seat.box.min[k] ?? 0));
  const k = size.indexOf(Math.max(...size));
  return size.every((v, i) => i === k || (size[k] ?? 0) - v > ALONG_MARGIN_MM) ? (AXES[k] ?? null) : null;
}

function holderMeshes(project: Project, id: string): readonly PartMesh[] {
  const geomId = project.occ.get(id)?.geomId;
  if (!geomId) return [];
  try { return faceLibrary(project)?.meshes(geomId) ?? []; } catch { return []; }
}
export function seatedIn(project: Project, sample: Sample, id: string, holder: string): boolean {
  const part = sample.seat(id), around = sample.seat(holder);
  return !!part && !!around && seatedWithin(part, around, holderMeshes(project, holder));
}

const orderCache = new WeakMap<Sample, Map<string, number>>();
function centreOrder(sample: Sample): Map<string, number> {
  let map = orderCache.get(sample);
  if (!map) {
    map = new Map();
    const centre = (k: string): Vec3 => sample.seat(k)?.center ?? [0, 0, 0];
    const sorted = [...admittedOccurrences(sample)].sort((a, b) => { const ca = centre(a), cb = centre(b); return ca[0] - cb[0] || ca[1] - cb[1] || ca[2] - cb[2] || (a < b ? -1 : 1); });
    sorted.forEach((occId, i) => map?.set(occId, i));
    orderCache.set(sample, map);
  }
  return map;
}
const referenceOrder = new WeakMap<Sample, Map<string, number>>();
function orderOf(project: Project, sample: Sample): Map<string, number> {
  const label = sample.geometry?.reference;
  const reference = label ? project.samples.find(s => s.stored && s.label === label) : undefined;
  if (!reference) return centreOrder(sample);
  let map = referenceOrder.get(sample);
  if (!map) {
    const known = centreOrder(reference), own = centreOrder(sample);
    map = new Map([...admittedOccurrences(sample)].map(id => [id, known.get(id) ?? known.size + (own.get(id) ?? 0)]));
    referenceOrder.set(sample, map);
  }
  return map;
}

function levenshtein(a: string, b: string): number {
  const row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let prev = row[0] ?? 0;
    row[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const tmp = row[j] ?? 0;
      row[j] = Math.min((row[j] ?? 0) + 1, (row[j - 1] ?? 0) + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1));
      prev = tmp;
    }
  }
  return row[b.length] ?? 0;
}

export function closeNames(project: Project, selector: Selector, limit = 6): string[] {
  const wanted = (selector.name ?? '').toLowerCase().replace(/\*/g, '');
  const names = new Map<string, number>();
  for (const occ of project.occ.values()) {
    if (selector.in && !selector.in.every(glob => occ.scope.some(segment => globMatch(glob, segment)))) continue;
    names.set(occ.name, (names.get(occ.name) ?? 0) + 1);
  }
  const scored = [...names.keys()].map(name => {
    const lower = name.toLowerCase();
    const score = wanted && lower.includes(wanted) ? 0 : levenshtein(wanted, lower) / Math.max(1, Math.max(wanted.length, lower.length));
    return { name, score };
  });
  scored.sort((a, b) => a.score - b.score || (a.name < b.name ? -1 : 1));
  return scored.slice(0, limit).map(s => `${s.name} (${names.get(s.name)} placed)`);
}

function occName(project: Project, id: string): string {
  return project.occ.get(id)?.name ?? id;
}
export function partsText(project: Project, ids: Iterable<string>): string {
  const counts = new Map<string, number>();
  for (const id of ids) counts.set(occName(project, id), (counts.get(occName(project, id)) ?? 0) + 1);
  return [...counts].map(([name, n]) => n > 1 ? `${n}x ${name}` : name).join(', ');
}

function boxOfIds(seat: SeatOf, ids: Iterable<string>): Box {
  const boxes: Box[] = [];
  for (const id of ids) {
    const at = seat(id);
    if (at) boxes.push(at.box);
  }
  return boxOf(boxes);
}

function setDistance(seat: SeatOf, a: readonly string[], b: readonly string[]): number {
  let best = Infinity;
  for (const x of a) {
    const bx = seat(x)?.box;
    if (!bx) continue;
    for (const y of b) {
      const by = seat(y)?.box;
      if (!by) continue;
      best = Math.min(best, boxDistance(bx, by));
      if (best === 0) return 0;
    }
  }
  return best;
}

function standing(ctx: Ctx, id: string): { positions: Map<string, Vec3>; short: Map<string, boolean> } {
  const positions = new Map<string, Vec3>(), short = new Map<string, boolean>(), turned = new Set<string>();
  for (const node of ctx.nodes.values()) for (const prior of node.instances) if (prior.id === id) for (const a of [...prior.arrivals].sort((x, y) => x.order - y.order)) {
    const into = a.short ? insertionDir(a) : null;
    if (into) for (const q of a.occ) { short.set(q, !a.unit); positions.set(q, scale(into, a.short ?? 0)); }
    else if (a.kind === 'push') { for (const q of a.occ) if (short.delete(q)) positions.delete(q); }
    else if (a.kind === 'retighten') { for (const q of a.occ) if (short.get(q)) { const [thread, ...more] = threadPartners(ctx.project, q); short.set(q, false); positions.set(q, (!more.length && thread && positions.get(thread)) || [0,0,0]); } }
    else if (a.kind === 'actuate' && node.join.returns === false) for (const q of a.occ) {
      const at = node.join.motion?.kind === 'translate' && a.dir && !turned.has(q) ? add(positions.get(q) ?? [0,0,0], scale(a.dir, a.distance)) : null;
      if (!at) { positions.delete(q); turned.add(q); } else { positions.set(q, at); if (len(at) <= 1e-6 && short.has(q)) short.set(q, false); }
    }
  }
  return { positions, short };
}

function cargoOf(ctx: Ctx, inst: Instance, moving: readonly string[], motion?: Motion): { rides: string[]; unknown: string[]; fastened: string[] } {
  const straight = motion?.kind === 'translate';
  const unit = new Set(inst.partsAfter), mover = new Set(moving), rides = new Set<string>(), unknown = new Set<string>();
  const pivots = pivotPairs(ctx, inst, mover, motion);
  const fixed = new Set([...unit].filter(p => !mover.has(p)));
  const history = new Set([inst.id]);
  for (let grown = true; grown;) {
    grown = false;
    for (const node of ctx.nodes.values()) for (const prior of node.instances) if (history.has(prior.id)) for (const a of prior.arrivals) {
      if (a.kind === 'unit' && a.unit && !history.has(a.unit)) { history.add(a.unit); grown = true; }
    }
  }
  const fasteners = new Map<string, FastenerState>();
  for (const node of ctx.nodes.values()) for (const prior of node.instances) if (history.has(prior.id)) for (const a of [...prior.arrivals].sort((x, y) => x.order - y.order)) {
    const state = fastenerTransition(a);
    if (state) for (const q of a.occ) fasteners.set(q, state);
  }
  const { positions, short } = standing(ctx, inst.id);
  let requestedAxis = straight ? parseDirection(motion?.dir) : null;
  if (straight && typeof motion?.dir === 'string' && motion.dir.startsWith('part:') && motion.through) {
    const anchors = moving.filter(q => matches(ctx, motion.through as Selector, q));
    if (anchors.length === 1) requestedAxis = relativeDirection(ctx, motion.dir, anchors, moving);
  }
  const travelled = new Set<string>();
  if (requestedAxis) for (const node of ctx.nodes.values()) if (node.join.verb === 'actuate') {
    for (const prior of node.instances) if (prior.id === inst.id) {
      const arrivals = prior.arrivals.filter(a => a.kind === 'actuate');
      if (node.join.motion?.kind !== 'translate') {
        if (node.join.returns === false) for (const a of arrivals) for (const q of a.occ) travelled.delete(q);
        continue;
      }
      const allMoved = new Set(arrivals.flatMap(a => a.occ));
      if (!node.join.parts?.length || allMoved.size >= prior.partsAfter.length) continue;
      for (const a of arrivals) if (a.dir && a.distance > 1e-6 && Math.abs(dot(a.dir, requestedAxis)) > (1 - 1e-6) * len(a.dir) * len(requestedAxis)) for (const q of a.occ) travelled.add(q);
    }
  }
  const separatesMechanism = straight && (articulatedTo(ctx.project, moving, fixed, pivots) || moving.some(q => len(positions.get(q) ?? [0,0,0]) > 1e-6 || travelled.has(q)));
  const isFastener = (id: string): boolean => ctx.sample.occIds.has(id) && !!ctx.project.occ.get(id)?.fastener;
  const released = straight ? new Set(ctx.project.connections.filter(c => { const screws = c.members.filter(m => m.role !== 'threaded-into' && isFastener(m.occId)); return screws.length > 0 && screws.every(m => !unit.has(m.occId) || looseFastener(fasteners.get(m.occId)) || short.get(m.occId) === true); }).map(c => c.id)) : new Set<string>();
  const stay = new Set(ctx.project.connections.filter(c => released.has(c.id)).flatMap(c => c.members.filter(m => !mover.has(m.occId) && !c.members.some(o => mover.has(o.occId) && threadPair(ctx.project, m, o, short))).map(m => m.occId)));
  const atNow = new Map<string, Box | undefined>();
  const currentBox = (q: string): Box | undefined => {
    if (atNow.has(q)) return atNow.get(q);
    const box = ctx.seat(q)?.box, off = positions.get(q) ?? [0,0,0];
    const out = box ? { min: add(box.min, off), max: add(box.max, off) } : undefined;
    atNow.set(q, out); return out;
  };
  const touching = (q: string, side: readonly string[]): boolean => {
    const a = currentBox(q); if (!a) return false;
    return side.some(p => { const b = currentBox(p); return !!b && boxDistance(a, b) <= 1e-3; });
  };
  const touchNow = (a: readonly string[], b: Iterable<string>): boolean => {
    for (const x of a) { const bx = currentBox(x); if (bx) for (const y of b) { const by = currentBox(y); if (by && boxDistance(bx, by) <= 1e-3) return true; } }
    return false;
  };
  const stationary = new Set([...unit].filter(q => !mover.has(q) && articulatedTo(ctx.project, [q], mover, pivots) && !fastenedTo(ctx.project, [q], mover, released, pivots, short)));
  for (const node of ctx.nodes.values()) for (const prior of node.instances) for (const a of prior.arrivals) {
    if (a.kind !== 'unit' || a.occ.length < 2 || !a.occ.every(q => unit.has(q) && !mover.has(q))) continue;
    const piece = new Set(a.occ), outside = new Set([...unit].filter(q => !piece.has(q) && !mover.has(q)));
    const flexible = ctx.project.connections.some(c => (ARTICULATED.has(c.kind) || released.has(c.id)) && c.members.filter(m => piece.has(m.occId)).length > 1);
    const receiver = [...prior.startParts, ...prior.baseParts, ...prior.arrivals.filter(before => before.order < a.order).flatMap(before => before.occ)].filter(q => unit.has(q) && !piece.has(q));
    const onStationary = receiver.length > 0 && receiver.every(q => !mover.has(q));
    const stationaryContact = (): boolean => touchNow(a.occ, receiver.filter(q => !mover.has(q))) && !touchNow(a.occ, receiver.filter(q => mover.has(q)));
    if (!flexible && !fastenedTo(ctx.project, a.occ, mover, released, pivots, short) && (onStationary || stationaryContact() || fastenedTo(ctx.project, a.occ, outside, released, pivots, short))) for (const q of a.occ) stationary.add(q);
  }
  const CELL = 100, cells = new Map<string, string[]>(), wide: string[] = [];
  const cellKeys = (box: Box, grow: number): string[] | null => {
    const [x0, y0, z0] = box.min.map(v => Math.floor((v - grow) / CELL)) as Vec3, [x1, y1, z1] = box.max.map(v => Math.floor((v + grow) / CELL)) as Vec3;
    if (![x0, y0, z0, x1, y1, z1].every(Number.isFinite) || (x1 - x0 + 1) * (y1 - y0 + 1) * (z1 - z0 + 1) > 4096) return null;
    const out: string[] = [];
    for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) for (let z = z0; z <= z1; z++) out.push(`${x},${y},${z}`);
    return out;
  };
  for (const q of unit) {
    const box = currentBox(q), keys = box ? cellKeys(box, 0) : [];
    if (!keys) wide.push(q);
    else for (const key of keys) { const list = cells.get(key); if (list) list.push(q); else cells.set(key, [q]); }
  }
  const touches = new Set<string>(), onMover = new Map<string, boolean>();
  const settle = (p: string): void => {
    const box = currentBox(p), keys = box ? cellKeys(box, 1e-2) : [];
    const near = keys ? [...keys.flatMap(key => cells.get(key) ?? []), ...wide] : unit;
    for (const q of near) if (!touches.has(q) && touchNow([q], [p])) touches.add(q);
  };
  for (const p of stationary) settle(p);
  const touchesMover = (q: string): boolean => { let known = onMover.get(q); if (known === undefined) onMover.set(q, known = touchNow([q], moving)); return known; };
  for (let grown = true; grown;) {
    grown = false;
    for (const q of unit) {
      if (mover.has(q) || stationary.has(q) || fastenedTo(ctx.project, [q], mover, released, pivots, short)) continue;
      if (fastenedTo(ctx.project, [q], stationary, released, pivots, short) || (touches.has(q) && !touchesMover(q))) { stationary.add(q); settle(q); grown = true; }
    }
  }
  for (const node of ctx.nodes.values()) for (const prior of node.instances) {
    const joined = prior.arrivals.filter(a => a.kind !== 'actuate' && a.kind !== 'unscrew' && a.kind !== 'retighten');
    let start: { held: string[]; still: string[]; all: Set<string> } | undefined;
    for (const a of joined) {
      if (!a.occ.every(q => unit.has(q))) continue;
      const free = a.occ.filter(q => !mover.has(q));
      if (!free.length) continue;
      const own = start ??= ((parts: string[]) => ({ held: parts.filter(q => mover.has(q)), still: parts.filter(q => !mover.has(q)), all: new Set(parts) }))([...prior.startParts, ...prior.baseParts].filter(q => unit.has(q)));
      const earlier = joined.filter(b => b.order < a.order).flatMap(b => b.occ).filter(q => unit.has(q)), more = new Set(earlier);
      const held = [...own.held, ...earlier.filter(q => mover.has(q))], stillMore = earlier.filter(q => !mover.has(q));
      if (!held.length) continue;
      let stillList: string[] | undefined;
      const still = { length: own.still.length + stillMore.length, list: (): string[] => stillList ??= [...own.still, ...stillMore] };
      const heldSet = new Set(held), stillSet = { has: (q: string): boolean => (own.all.has(q) || more.has(q)) && !mover.has(q) };
      for (const q of free) {
        if (stay.has(q) || stationary.has(q)) continue;
        const toMover = fastenedTo(ctx.project, [q], heldSet, released, pivots, short);
        if (!fastenedTo(ctx.project, [q], mover, released, pivots, short) && articulatedTo(ctx.project, [q], mover, pivots)) continue;
        if (!still.length) { rides.add(q); continue; }
        const toStill = fastenedTo(ctx.project, [q], stillSet, released, pivots, short);
        if (toMover !== toStill) { if (toMover) rides.add(q); continue; }
        const onMover = touching(q, held), onStill = touching(q, still.list());
        if (onMover !== onStill) { if (onMover) rides.add(q); continue; }
        if (!onMover && !onStill && separatesMechanism && prior.origin.length && prior.origin.every(p => !mover.has(p))) continue;
        unknown.add(q);
      }
    }
  }
  const stays = [...unit].filter(q => !mover.has(q)), staying = new Set(stays), fastened = new Set<string>();
  for (const q of stays) {
    if (!fastenedTo(ctx.project, [q], mover, released, pivots, short)) continue;
    if (fastenedTo(ctx.project, [q], { has: r => r !== q && staying.has(r) }, released, pivots, short)) fastened.add(q); else rides.add(q);
  }
  return { rides: [...rides], unknown: [...unknown].filter(q => !rides.has(q) && !fastened.has(q)), fastened: [...fastened].filter(q => !rides.has(q)) };
}

const pivotPair = (connection: string, a: string, b: string): string => `${connection}|${[a, b].sort().join('|')}`;
function pivotPairs(ctx: Ctx, inst: Instance, mover: ReadonlySet<string>, motion?: Motion): Set<string> {
  const out = new Set<string>();
  const axis = motion?.kind === 'hinge' && Number(motion.angle) && motion.through ? parseDirection(motion.axis) : null;
  if (!axis || !motion?.through) return out;
  const eligible = ctx.project.connections.filter(c => c.kind === 'pivots-on' && c.status === 'verified' && c.axis && Math.abs(dot(unit(c.axis), axis)) > 1 - 1e-6
    && c.members.filter(m => m.role === 'bearing').length === 1 && c.members.some(m => m.role === 'fastener'));
  const installed = new Set(inst.partsAfter);
  const through = resolveSelector(ctx.project, ctx.graph, ctx.sample, motion.through).filter(id => installed.has(id));
  if (!through.length || !through.every(id => eligible.some(c => c.members.some(m => m.role === 'fastener' && m.occId === id)))) return out;
  const origin = ctx.seat(must(through[0], 'through'))?.center;
  if (!origin || through.some(id => { const c = ctx.seat(id)?.center; return !c || len(cross(sub(c, origin), axis)) > HINGE_LINE_MM; })) return out;
  for (const c of eligible) {
    const bearing = must(c.members.find(m => m.role === 'bearing'), 'bearing');
    if (!mover.has(bearing.occId)) continue;
    for (const m of c.members) if (m !== bearing) out.add(pivotPair(c.id, bearing.occId, m.occId));
  }
  return out;
}

function connected(project: Project, a: readonly string[], b: ReadonlySet<string>): boolean {
  for (const id of a) for (const connection of project.connectionsOf.get(id) ?? []) if (connection.members.some(m => b.has(m.occId))) return true;
  return false;
}
const ARTICULATED = new Set(['slides-on']);
function articulatedTo(project: Project, a: readonly string[], b: ReadonlySet<string>, pivots: ReadonlySet<string> = new Set()): boolean {
  for (const id of a) for (const connection of project.connectionsOf.get(id) ?? []) if (connection.members.some(m => b.has(m.occId) && (ARTICULATED.has(connection.kind) || pivots.has(pivotPair(connection.id, id, m.occId))))) return true;
  return false;
}
const isFastenerMember = (project: Project, m: ConnectionMember): boolean => m.role === 'fastener' || !!project.occ.get(m.occId)?.fastener;
const threadPair = (project: Project, a: ConnectionMember, b: ConnectionMember, short: ReadonlyMap<string, boolean>): boolean =>
  (isFastenerMember(project, a) && short.get(a.occId) !== true && b.role === 'threaded-into') || (a.role === 'threaded-into' && isFastenerMember(project, b) && short.get(b.occId) !== true);
function fastenedTo(project: Project, a: readonly string[], b: Pick<ReadonlySet<string>, 'has'>, released: ReadonlySet<string>, pivots: ReadonlySet<string>, short: ReadonlyMap<string, boolean>): boolean {
  for (const id of a) for (const connection of project.connectionsOf.get(id) ?? []) {
    if (ARTICULATED.has(connection.kind)) continue;
    const self = released.has(connection.id) ? connection.members.find(m => m.occId === id) : null;
    if (connection.members.some(m => b.has(m.occId) && !pivots.has(pivotPair(connection.id, id, m.occId)) && (!self || threadPair(project, self, m, short)))) return true;
  }
  return false;
}

function sharedPath(project: Project, a: string, b: string): number {
  const pa = project.occ.get(a)?.path ?? [], pb = project.occ.get(b)?.path ?? [];
  let n = 0;
  while (n < pa.length - 1 && n < pb.length - 1 && pa[n] === pb[n]) n++;
  return n;
}

function bindInstance(project: Project, seat: SeatOf, moving: readonly string[], instances: readonly { parts: string[]; origin?: string[] }[]): { index: number } | { tie: [number, number] } | { none: true } {
  if (instances.length === 1) return { index: 0 };
  if (!instances.length) return { none: true };
  const linked = instances.map((inst, i) => connected(project, moving, new Set(inst.parts)) ? i : -1).filter(i => i >= 0);
  if (linked.length === 1) return { index: linked[0] as number };
  let pool = linked.length > 1 ? linked : instances.map((_, i) => i);
  const depth = (i: number): number => Math.max(0, ...moving.flatMap(m => (instances[i]?.origin ?? instances[i]?.parts ?? []).map(o => sharedPath(project, m, o))));
  const deepest = Math.max(...pool.map(depth));
  const sharing = pool.filter(i => depth(i) === deepest);
  if (sharing.length === 1) return { index: sharing[0] as number };
  pool = sharing;
  const scored = pool.map(i => ({ i, d: setDistance(seat, moving, instances[i]?.parts ?? []) })).sort((a, b) => a.d - b.d);
  const best = scored[0], second = scored[1];
  if (!best || !Number.isFinite(best.d)) return { none: true };
  if (second && second.d - best.d < BIND_TIE_MM) return { tie: [best.i, second.i] };
  return { index: best.i };
}

function axisPierces(box: Box, point: Vec3, axis: Vec3, tol: number): boolean {
  let t0 = -Infinity, t1 = Infinity;
  for (let i = 0; i < 3; i++) {
    const lo = (box.min[i] ?? 0) - tol, hi = (box.max[i] ?? 0) + tol, p = point[i] ?? 0, d = axis[i] ?? 0;
    if (Math.abs(d) < 1e-12) { if (p < lo || p > hi) return false; continue; }
    let a = (lo - p) / d, b = (hi - p) / d;
    if (a > b) [a, b] = [b, a];
    t0 = Math.max(t0, a);
    t1 = Math.min(t1, b);
    if (t0 > t1) return false;
  }
  return true;
}

const angleDeg = (a: Vec3, b: Vec3): number => Math.acos(Math.max(-1, Math.min(1, dot(unit(a), unit(b))))) * 180 / Math.PI;

export function clearingDistance(seat: SeatOf, moving: readonly string[], present: Iterable<string>, d: Vec3): number {
  const mbox = boxOfIds(seat, moving);
  const [moverLo, moverHi] = extentAlong(mbox, d);
  const candidates: { lo: number; hi: number }[] = [];
  for (const id of present) {
    if (moving.includes(id)) continue;
    const at = seat(id);
    if (!at || !projectionsOverlap(mbox, at.box, d, 0.05)) continue;
    const [lo, hi] = extentAlong(at.box, d);
    if (hi <= moverLo + 1e-6) continue;
    candidates.push({ lo, hi });
  }
  candidates.sort((a, b) => a.lo - b.lo);
  let reach = moverHi, travel = 0;
  for (const c of candidates) {
    if (c.lo > reach + CLUSTER_GAP_MM + (moverHi - moverLo)) break;
    travel = Math.max(travel, c.hi - moverLo);
    reach = Math.max(reach, moverHi + travel);
  }
  const margin = Math.min(60, Math.max(10, 0.5 * (moverHi - moverLo)));
  return Math.min(MAX_APPROACH_MM, Math.max(MIN_APPROACH_MM, travel + margin));
}

interface Ctx {
  project: Project
  graph: Graph
  sample: Sample
  seat: SeatOf
  problems: Problem[]
  byId: Map<string, Join>
  nodes: Map<string, NodeModel>
  claims: SampleModel['owner']
  consumedBy: Map<string, { join: string; role: 'base' | 'input'; where: string }>
  tip: Map<string, string>
  filterHits: Map<string, number>
  rest?: string[]
  taken?: Set<string>
}

const inventoryOf = (ctx: Ctx): string[] => [...ctx.sample.occIds].filter(id => !ctx.project.omitted.has(id) && !isStandIn(id));

function claim(ctx: Ctx, join: Join, ids: readonly string[], role: 'base' | 'input' | 'given' | 'reference', where: string = role): void {
  if (ctx.taken && !isRest(join)) for (const id of ids) ctx.taken.add(id);
  for (const id of ids) {
    const claimed=ctx.claims.get(id);
    const prior=ctx.sample.occIds.has(id)||claimed?.join===join.id?claimed:undefined;
    if (prior && prior.join !== join.id) {
      ctx.problems.push({
        code: 'JOINED_TWICE', join: join.id, sample: ctx.sample.label,
        message: `${occName(ctx.project, id)} (${id}) is already ${prior.role === 'reference' ? 'a reference' : prior.role === 'given' ? 'given' : 'joined'} in ${prior.join}, so ${join.id} cannot join it again`,
        alternatives: [`remove it from ${join.id}`, `remove it from ${prior.join}`, 'later motion of an installed unit is an actuate of the whole unit'],
      });
    } else if (prior) {
      ctx.problems.push({
        code: 'JOINED_TWICE', join: join.id, sample: ctx.sample.label,
        message: `${occName(ctx.project, id)} (${id}) is named twice in ${join.id}, by ${prior.where ?? prior.role} and by ${where}: a part arrives once`,
        alternatives: [`narrow ${where} or ${prior.where ?? prior.role} so only one names it`],
      });
    } else ctx.claims.set(id, { join: join.id, role, where });
  }
}

function selectorParts(ctx: Ctx, join: Join, selector: Selector, where: string): string[] {
  const ids = resolveSelector(ctx.project, ctx.graph, ctx.sample, selector);
  if (selector.position && !ctx.graph.positions[selector.position]) {
    ctx.problems.push({ code: 'UNKNOWN_POSITION', join: join.id, message: `${where} names position ${selector.position}, which is not defined`, alternatives: Object.keys(ctx.graph.positions).slice(0, 8).map(n => '@' + n) });
  }
  if (selector.seatedIn) {
    const holders = resolveSelector(ctx.project, ctx.graph, ctx.sample, selector.seatedIn);
    const unread = holders.filter(h => !holderMeshes(ctx.project, h).length);
    if (unread.length) ctx.problems.push({ code: 'GEOMETRY_UNAVAILABLE', join: join.id, sample: ctx.sample.label, message: `${where}.seatedIn: ${partsText(ctx.project, unread)} ${unread.length === 1 ? 'has' : 'have'} no Builder mesh in ${ctx.project.dataset}'s library, so which parts are seated in ${unread.length === 1 ? 'it' : 'them'} is not decided` });
    const unfiltered: Selector = { ...selector };
    delete unfiltered.seatedIn;
    if (resolveSelector(ctx.project, ctx.graph, ctx.sample, unfiltered).length) ctx.filterHits.set(`${join.id}|${where}.seatedIn`, (ctx.filterHits.get(`${join.id}|${where}.seatedIn`) ?? 0) + ids.length);
  }
  if (selector.along) {
    const unfiltered: Selector = { ...selector };
    delete unfiltered.along;
    if (resolveSelector(ctx.project, ctx.graph, ctx.sample, unfiltered).length) ctx.filterHits.set(`${join.id}|${where}.along`, (ctx.filterHits.get(`${join.id}|${where}.along`) ?? 0) + ids.length);
  }
  return ids;
}

function connectedMembers(sample: Sample, part: string, candidates: readonly string[]): string[] {
  const at = sample.reference ?? sample;
  const left = new Set(candidates.filter(id => id !== part)), reached = new Set<string>();
  for (const queue = [part]; queue.length;) {
    const box = at.seat(queue.pop() as string)?.box;
    if (box) for (const id of [...left]) {
      const other = at.seat(id)?.box;
      if (other && boxDistance(box, other) <= SUPPLIED_TOUCH_MM) { left.delete(id); reached.add(id); queue.push(id); }
    }
  }
  return candidates.filter(id => reached.has(id));
}

function preinstalled(ctx: Ctx, join: Join, selector: Selector, holder: string, where: string, role: 'base' | 'input'): string[] {
  if (!selector.with?.length && !selector.supplied?.length) return [];
  const at = ctx.sample.reference ?? ctx.sample;
  const seated: string[] = [];
  if (selector.with?.length) {
    if (!holderMeshes(ctx.project, holder).length) ctx.problems.push({ code: 'GEOMETRY_UNAVAILABLE', join: join.id, sample: ctx.sample.label, message: `${where}.with: ${occName(ctx.project, holder)} has no Builder mesh in ${ctx.project.dataset}'s library, so which parts are installed in it is not decided` });
    selector.with.forEach((entry, i) => {
      const kept = resolveSelector(ctx.project, ctx.graph, ctx.sample, entry).filter(id => id !== holder && seatedIn(ctx.project, at, id, holder));
      const key = `${join.id}|${where}.with[${i}]`;
      ctx.filterHits.set(key, (ctx.filterHits.get(key) ?? 0) + kept.length);
      seated.push(...kept);
    });
  }
  const cargo = [...new Set(seated)];
  claim(ctx, join, cargo, role, `${where}.with`);
  if (selector.supplied?.length) {
    const own = new Set(resolveSelector(ctx.project, ctx.graph, ctx.sample, selector));
    const named = selector.supplied.map(entry => resolveSelector(ctx.project, ctx.graph, ctx.sample, entry).filter(id => !own.has(id)));
    const members = new Set(connectedMembers(ctx.sample, holder, [...new Set(named.flat())]));
    const supplied: string[] = [];
    named.forEach((ids, i) => {
      const kept = ids.filter(id => members.has(id));
      const key = `${join.id}|${where}.supplied[${i}]`;
      ctx.filterHits.set(key, (ctx.filterHits.get(key) ?? 0) + kept.length);
      for (const id of kept) if (!cargo.includes(id) && !supplied.includes(id)) supplied.push(id);
    });
    claim(ctx, join, supplied, role, `${where}.supplied`);
    cargo.push(...supplied);
  }
  return cargo;
}

function suppliedSelection(project: Project, graph: Graph, sample: Sample, form: Selector): Set<string> | null {
  const own = resolveSelector(project, graph, sample, form);
  const named = [...new Set((form.supplied ?? []).flatMap(entry => resolveSelector(project, graph, sample, entry)))].filter(id => !own.includes(id));
  const out = new Set(own);
  for (const part of own) for (const id of connectedMembers(sample, part, named)) {
    if (out.has(id)) return null;
    out.add(id);
  }
  return out;
}

export function suppliedFormOf(project: Project, graph: Graph, join: Join): string[] {
  if (join.verb !== 'given' || !join.parts?.length) return [];
  const samples = guideSamples(project, graph.covers);
  const listed = new Map(samples.map(sample => [sample, new Set((join.parts ?? []).flatMap(sel => resolveSelector(project, graph, sample, sel)))]));
  const nameOf = (id: string): string => project.occ.get(id)?.name ?? id;
  const strip = (segment: string): string => segment.replace(/:\d+$/, '');
  const exact = (form: Selector): boolean => [...listed].every(([sample, ids]) => {
    const own = resolveSelector(project, graph, sample, form);
    if (!own.length) return true;
    const taken = own.length === 1 ? suppliedSelection(project, graph, sample, form) : null;
    return !!taken && taken.size === ids.size && [...taken].every(id => ids.has(id));
  });
  const takes = (form: Selector, sample: Sample): boolean => resolveSelector(project, graph, sample, form).length > 0;
  const forms: Selector[] = [];
  for (const [sample, set] of listed) {
    const ids = [...set];
    if (ids.length < 2 || forms.some(form => takes(form, sample))) continue;
    const volume = (id: string): number => { const b = sample.seat(id)?.box; return b ? [0, 1, 2].reduce((v, k) => v * Math.max(0, (b.max[k] ?? 0) - (b.min[k] ?? 0)), 1) : 0; };
    const unique = ids.filter(id => ids.filter(other => nameOf(other) === nameOf(id)).length === 1);
    const primary = [...(unique.length ? unique : ids)].sort((a, b) => volume(b) - volume(a) || (a < b ? -1 : 1))[0] as string;
    if (connectedMembers(sample, primary, ids).length !== ids.length - 1) return [];
    const paths = ids.map(id => project.occ.get(id)?.path ?? []);
    let depth = 0;
    while (paths.every(p => p.length - 1 > depth && p[depth] === paths[0]?.[depth])) depth++;
    const holder = paths[0]?.slice(0, depth) ?? [];
    const scope = holder.length ? [strip(holder[holder.length - 1] ?? '')] : undefined;
    const under = holder.length ? [...admittedOccurrences(sample)].filter(id => { const p = project.occ.get(id)?.path ?? []; return p.length > depth && holder.every((seg, i) => p[i] === seg); }) : [];
    const whole = !!scope && under.length === ids.length && under.every(id => ids.includes(id));
    const named = (id: string): Selector => ({ name: nameOf(id), ...(scope ? { in: scope } : {}) });
    const entries = whole ? [{ name: '*', in: scope } as Selector] : [...new Map(ids.filter(id => id !== primary).map(id => [JSON.stringify(named(id)), named(id)])).values()];
    const above = (project.occ.get(primary)?.path ?? []).slice(0, -1).map(strip);
    const scopes: Selector[] = [scope ? { in: scope } : {}, ...(above.length ? [{ parent: above[above.length - 1] as string }, { in: [...new Set(above)] }] : [])];
    const axis = longestAxis(sample.seat(primary));
    const at = sample.reference ?? sample, box = at.seat(primary)?.box;
    const seat = box ? [...admittedOccurrences(sample)].filter(id => id !== primary && !set.has(id) && !!at.seat(id) && boxesOverlap(box, (at.seat(id) as Seat).box) && seatedIn(project, at, primary, id))
      .sort((a, b) => volume(a) - volume(b))[0] : undefined;
    const seatScope = seat ? (project.occ.get(seat)?.path ?? []).slice(0, -1).map(strip) : [];
    const narrowings: Selector[] = [{}, ...(axis ? [{ along: axis }] : []), ...(seat ? [{ seatedIn: { name: nameOf(seat), ...(seatScope.length ? { in: [...new Set(seatScope)] } : {}) } }] : [])];
    const candidates = [...new Map(narrowings.flatMap(narrow => scopes.map(where => ({ name: nameOf(primary), ...where, ...narrow, supplied: entries }))).map(f => [JSON.stringify(f), f])).values()];
    const form = candidates.find(exact);
    if (!form) return [];
    forms.push(form);
    if (forms.length > 4) return [];
  }
  for (const [sample, ids] of listed) if (ids.size && forms.filter(form => takes(form, sample)).length !== 1) return [];
  return forms.map(form => `{"part": ${JSON.stringify(form)}}`);
}

function headSide(seat: Seat | undefined): Vec3 | null {
  return seat?.fastener?.head ?? null;
}

function warnLeadingSide(ctx: Ctx, join: Join, sample: string, where: string, id: string, approach: Vec3 | null | undefined, receivers:readonly string[]=[]): void {
  const turned = ctx.seat(id)?.directional;
  if (!turned || headSide(ctx.seat(id)) || !approach || len(approach) < 1e-9) return;
  const from = unit(approach);
  if (angleDeg(from, scale(turned.trailing, -1)) > FASTENER_AXIS_TOL_DEG) return;
  const piece=ctx.seat(id),candidates=receivers.filter(p=>p!==id&&piece&&carrierSurrounds(ctx.seat(p),piece,from)&&ctx.seat(p)&&boxesOverlap(piece.box,must(ctx.seat(p),'receiver').box,1));
  const boundaries=candidates.map(p=>receiverEnclosure(must(piece,'directional member'),must(ctx.seat(p),'receiver'),holderMeshes(ctx.project,p),from));
  const boundary=boundaries.includes('bore')?'bore':boundaries.length&&boundaries.every(s=>s==='open')?'open':'unproven';
  if(boundary==='open'){
    ctx.problems.push({code:'ENTRY_THROUGH_OPEN_GAP',join:join.id,sample,warning:true,subject:id,message:`${where}: the receiver has an open lateral gap, not a closed bore at ${occName(ctx.project,id)}; leading-end classification establishes no collision or clearance`});return;
  }
  if(boundary==='unproven')ctx.problems.push({code:'ENTRY_SIDE_UNPROVEN',join:join.id,sample,warning:true,subject:id,message:`${where}: receiver geometry does not establish whether ${occName(ctx.project,id)} enters a closed bore or an open gap; its directional warning is unproven`});
  ctx.problems.push({
    code: 'ARRIVAL_FROM_LEADING_SIDE', join: join.id, sample, warning: true, subject: id,
    message: `${where}: ${occName(ctx.project, id)} arrives from ${dirText(from)}, its narrow end's side, so its wide end (knurl or flange) would go in first. It arrives from its wide end's side, ${dirText(turned.trailing)}`,
    alternatives: [`how.dir: "${dirText(turned.trailing)}"`],
  });
}

function carrierSurrounds(carrier: Seat | undefined, piece: Seat | undefined, axis: Vec3): boolean {
  if (!carrier || !piece) return false;
  const a = unit(axis), helper: Vec3 = Math.abs(a[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
  const u = unit(cross(a, helper)), v = cross(a, u), body = piece.directional?.leadingRadius;
  return [u, v].every(d => {
    const [c0, c1] = extentAlong(carrier.box, d), [p0, p1] = extentAlong(piece.box, d);
    return c1 - c0 >= (body !== undefined ? 2 * body : p1 - p0) - 1e-6;
  });
}

const RELATIVE = new Set(['outward', 'inward', 'axis', '-axis']);
const isRelative = (dir: unknown): dir is string => typeof dir === 'string' && (RELATIVE.has(dir) || dir.startsWith('base:') || dir.startsWith('part:'));

function relativeDirection(ctx: Ctx, token: string, moving: readonly string[], baseParts: readonly string[], origin: readonly string[] = baseParts): Vec3 | null {
  if (token === 'axis' || token === '-axis') {
    const axis = ctx.seat(moving[0] ?? '')?.fastener?.axis;
    return axis ? (token === 'axis' ? axis : scale(axis, -1)) : null;
  }
  if (token.startsWith('base:') || token.startsWith('part:')) {
    const local = parseDirection(token.slice(5));
    const base = ctx.seat((token.startsWith('part:') ? moving : origin)[0] ?? '');
    if (!local || !base) return null;
    const w = base.world;
    return unit([0, 1, 2].map(i => (w[i]?.[0] ?? 0) * local[0] + (w[i]?.[1] ?? 0) * local[1] + (w[i]?.[2] ?? 0) * local[2]) as Vec3);
  }
  const m = boxOfIds(ctx.seat, moving), b = boxOfIds(ctx.seat, baseParts);
  const out = sub([(m.min[0] + m.max[0]) / 2, (m.min[1] + m.max[1]) / 2, (m.min[2] + m.max[2]) / 2], [(b.min[0] + b.max[0]) / 2, (b.min[1] + b.max[1]) / 2, (b.min[2] + b.max[2]) / 2]);
  if (len(out) < 1e-6) return null;
  return token === 'inward' ? scale(unit(out), -1) : unit(out);
}

function resolveDirection(ctx: Ctx, join: Join, how: How, moving: readonly string[], where: string, baseParts: readonly string[] = [], fastenerCheck = true, origin: readonly string[] = baseParts): Vec3 | null {
  if (how.kind === 'screw' || how.kind === 'stack') return null;
  if (how.kind === 'path') return null;
  if (how.distance !== undefined && !((literalOf(how.distance) ?? 0) > 0)) {
    ctx.problems.push({ code: 'ZERO_MOVE', join: join.id, message: `${where}: distance ${literalOf(how.distance) ?? 0} moves nothing. Give a positive distance in mm` });
    return null;
  }
  const d = isRelative(how.dir) ? relativeDirection(ctx, how.dir, moving, baseParts, origin) : parseDirection(how.dir);
  if (!d) {
    ctx.problems.push({ code: 'BAD_DIRECTION', join: join.id, message: `${where}: dir ${JSON.stringify(how.dir)} is not a direction. Use an axis such as "+z" or "-x", "outward" or "inward" (relative to the base), "axis" or "-axis" (the part's own axis), "base:-y" (the base part's frame), "part:+x" (the arriving part or unit's frame), or a non-zero [x, y, z] in the CAD frame` });
    return null;
  }
  if (fastenerCheck) for (const id of moving) {
    const occ = ctx.project.occ.get(id), head = headSide(ctx.seat(id));
    if (head && angleDeg(d, head) > FASTENER_AXIS_TOL_DEG) {
      ctx.problems.push({
        code: 'FASTENER_OFF_AXIS', join: join.id, sample: ctx.sample.label,
        message: `${where}: ${occ?.name} is a fastener and arrives along its own axis from its head side (${dirText(head)}), not ${dirText(d)}`,
        alternatives: ['how: {kind: "screw"}', `how: {kind: "${how.kind}", dir: "${dirText(head)}"}`],
      });
      break;
    }
  }
  return d;
}

function dirText(d: Vec3): string {
  const names = ['x', 'y', 'z'];
  for (let i = 0; i < 3; i++) if (Math.abs(Math.abs(d[i] ?? 0) - 1) < 1e-3) return ((d[i] ?? 0) > 0 ? '+' : '-') + names[i];
  return '[' + d.map(x => Math.round(x * 1000) / 1000).join(', ') + ']';
}

const mm = (v: number): string => String(Math.round(v * 100) / 100 + 0);
const pointText = (p: Vec3): string => `(${p.map(mm).join(', ')})`;
const offLine = (p: Vec3, point: Vec3, dir: Vec3): number => len(cross(sub(p, point), unit(dir)));
function lineMiss(box: Box, point: Vec3, dir: Vec3): number {
  if (axisPierces(box, point, dir, 0)) return 0;
  let lo = 0, hi = 1;
  while (!axisPierces(box, point, dir, hi) && hi < 1e5) hi *= 2;
  for (let n = 0; n < 30; n++) { const mid = (lo + hi) / 2; if (axisPierces(box, point, dir, mid)) hi = mid; else lo = mid; }
  return hi;
}
const PLACE_CELL_MM = 64, PLACE_SPAN_CELLS = 4;
interface Places { cells: Map<string, { id: string; box: Box }[]>; large: { id: string; box: Box }[] }
const placesOf = new WeakMap<Sample, Places>();
const cellOf = (v: number): number => Math.floor(v / PLACE_CELL_MM);
function placesNear(sample: Sample, seat: SeatOf, region: Box): { id: string; box: Box }[] {
  let places = placesOf.get(sample);
  if (!places) {
    places = { cells: new Map(), large: [] };
    for (const id of sample.occIds) {
      const box = seat(id)?.box;
      if (!box) continue;
      const lo = box.min.map(cellOf), hi = box.max.map(cellOf);
      if (hi.some((h, i) => h - (lo[i] ?? h) >= PLACE_SPAN_CELLS)) { places.large.push({ id, box }); continue; }
      for (let x = lo[0] ?? 0; x <= (hi[0] ?? 0); x++) for (let y = lo[1] ?? 0; y <= (hi[1] ?? 0); y++) for (let z = lo[2] ?? 0; z <= (hi[2] ?? 0); z++) {
        const key = `${x},${y},${z}`, list = places.cells.get(key);
        if (list) list.push({ id, box }); else places.cells.set(key, [{ id, box }]);
      }
    }
    placesOf.set(sample, places);
  }
  const found = new Map<string, Box>();
  const lo = region.min.map(cellOf), hi = region.max.map(cellOf);
  for (let x = lo[0] ?? 0; x <= (hi[0] ?? 0); x++) for (let y = lo[1] ?? 0; y <= (hi[1] ?? 0); y++) for (let z = lo[2] ?? 0; z <= (hi[2] ?? 0); z++) {
    for (const c of places.cells.get(`${x},${y},${z}`) ?? []) if (!found.has(c.id) && boxesOverlap(c.box, region)) found.set(c.id, c.box);
  }
  for (const c of places.large) if (!found.has(c.id) && boxesOverlap(c.box, region)) found.set(c.id, c.box);
  return [...found].map(([id, box]) => ({ id, box }));
}
const ownAxes = new WeakMap<Seat, Vec3 | null>();
function ownAxis(seat: Seat | undefined): Vec3 | null {
  if (!seat) return null;
  const known = ownAxes.get(seat);
  if (known !== undefined) return known;
  const axis = readOwnAxis(seat);
  ownAxes.set(seat, axis);
  return axis;
}
function readOwnAxis(seat: Seat): Vec3 | null {
  if (seat.fastener) return unit(seat.fastener.axis);
  const bounds = seat.local ?? transformBox(invertRigid(seat.world), seat.box);
  const e = [0, 1, 2].map(i => (bounds.max[i] ?? 0) - (bounds.min[i] ?? 0));
  const same = (a: number, b: number): boolean => Math.abs(a - b) <= Math.max(0.05, 0.02 * Math.max(a, b));
  for (let i = 0; i < 3; i++) {
    const [a, b] = [0, 1, 2].filter(j => j !== i).map(j => e[j] as number) as [number, number];
    if (same(a, b) && !same(a, e[i] as number)) return unit(transformDir(seat.world, [i === 0 ? 1 : 0, i === 1 ? 1 : 0, i === 2 ? 1 : 0]));
  }
  return null;
}
const axisAngle = (a: Vec3, b: Vec3): number => Math.min(angleDeg(a, b), angleDeg(a, scale(b, -1)));
const pivotText = (pivot: Pivot): string => `${selectorText(pivot.part)} ${pivot.at ? `at ${JSON.stringify(pivot.at)}` : `point ${JSON.stringify(pivot.point)}`}`;

const isTriple = (point: unknown): point is Vec3 => Array.isArray(point) && point.length === 3 && point.every(x => typeof x === 'number' && Number.isFinite(x));
const relativeVia = (how: How): boolean => (how.via ?? []).some(point => !isTriple(point));

function pathLegs(ctx: Ctx, join: Join, how: How, where: string, moving: readonly string[] = [], baseParts: readonly string[] = [], origin: readonly string[] = baseParts): Vec3[] | null {
  const via = how.via ?? [];
  const legs: Vec3[] = [];
  const bad = (message: string): null => { ctx.problems.push({ code: 'BAD_DIRECTION', join: join.id, message: `${where}: ${message}` }); return null; };
  let seatRelative = false;
  for (const point of via) {
    if (point && typeof point === 'object' && !Array.isArray(point)) {
      const value = point as {from?: unknown; at?: unknown};
      if (value.from !== 'start' || !isTriple(value.at) || Object.keys(value).some(k=>k!=='from'&&k!=='at')) return bad('a pickup waypoint is {from: "start", at: [x, y, z]} in mm');
      if (seatRelative) return bad('start-relative waypoints must precede all seat-relative waypoints');
      legs.push(value.at);
      continue;
    }
    seatRelative = true;
    if (isTriple(point)) { legs.push(point); continue; }
    if (!Array.isArray(point) || !point.length) return bad('path waypoints are [x, y, z] offsets from the seat in mm, or lists of moves [{dir, distance}]');
    let sum: Vec3 = [0, 0, 0];
    for (const move of point) {
      const term = move as { dir?: unknown; distance?: unknown };
      const distance = Number(term?.distance);
      if (!term || typeof term !== 'object' || !Number.isFinite(distance)) return bad('a waypoint move is {dir, distance: mm}');
      const d = term.dir === 'head' ? headSide(ctx.seat(moving[0] ?? '')) : isRelative(term.dir) ? relativeDirection(ctx, term.dir, moving, baseParts, origin) : parseDirection(term.dir);
      if (!d) return bad(`waypoint move dir ${JSON.stringify(term.dir)} is not a direction here (head needs a fastener, base:<axis> a base part, part:<axis> an arriving part or unit)`);
      sum = add(sum, scale(d, distance));
    }
    legs.push(sum);
  }
  if (!legs.length) { ctx.problems.push({ code: 'ZERO_MOVE', join: join.id, message: `${where}: a path needs at least one waypoint away from the seat` }); return null; }
  if (legs.some(v => len(v) < 1e-6)) { ctx.problems.push({ code: 'ZERO_MOVE', join: join.id, message: `${where}: a waypoint at the seat moves nothing, the seat is the implicit last point` }); return null; }
  return legs;
}

function joinLabel(ctx: Ctx, join: Join, startParts: readonly string[]): string {
  if (join.name) return join.name;
  const cont = continues(join);
  if (cont) return ctx.nodes.get(cont)?.label ?? cont;
  const first = startParts[0];
  return first ? occName(ctx.project, first) : join.id;
}

function matches(ctx: Ctx, selector: Selector, id: string): boolean {
  if (selector.position) {
    const named = ctx.graph.positions[selector.position];
    return !!named && !named.position && matches(ctx, named, id);
  }
  if (selector.occ) return selector.occ.includes(id);
  const occ = ctx.project.occ.get(id);
  if (!occ) return false;
  if (selector.name !== undefined && !globMatch(selector.name, occ.name)) return false;
  if (selector.parent !== undefined && !globMatch(selector.parent, occ.scope[occ.scope.length - 1] ?? '')) return false;
  return !selector.in || selector.in.every(glob => occ.scope.some(segment => globMatch(glob, segment)));
}

function affinity(ctx: Ctx, inst: Instance, target: readonly string[]): [number, number, number] {
  if (!target.length) return [0, 0, -inst.index];
  const linked = connected(ctx.project, inst.partsAfter, new Set(target)) ? 1 : 0;
  const depth = Math.max(0, ...inst.origin.flatMap(o => target.map(t => sharedPath(ctx.project, o, t))));
  const distance = setDistance(ctx.seat, inst.partsAfter, target);
  return [linked, depth, Number.isFinite(distance) ? -distance : -Infinity];
}
const better = (a: [number, number, number], b: [number, number, number]): number => b[0] - a[0] || b[1] - a[1] || b[2] - a[2];

function takeInstances(ctx: Ctx, join: Join, result: string, choice: { count?: number | undefined; in?: string[] | undefined; origin?: Selector | undefined }, role: 'base' | 'input', where: string, target: readonly string[] = []): Instance[] {
  const node = ctx.nodes.get(result);
  if (!node?.exists) return [];
  const sample = ctx.sample.label;
  if(role==='input'&&node.join.verb==='reference'&&node.instances.some(i=>i.partsAfter.some(p=>ctx.sample.occIds.has(p)))){
    ctx.problems.push({code:'REFERENCE_MOVES',join:join.id,sample,message:`${result} is a reference (shown, never installed), so ${join.id} cannot move it as an input`,alternatives:[`use it as the base: base: {result: "${result}"}`]});
    return [];
  }
  const within = choice.in, origin = choice.origin;
  const scoped = within ? node.instances.filter(inst => inst.origin.some(id => matches(ctx, { in: within }, id)))
    : origin ? node.instances.filter(inst => inst.origin.some(id => matches(ctx, origin, id))) : node.instances;
  if (origin && scoped.length > 1) {
    ctx.problems.push({ code: 'AMBIGUOUS_INSTANCE', join: join.id, sample, message: `${where}: origin ${selectorText(origin)} names parts that started ${scoped.length} instances of ${result} (${scoped.map(inst => describeInstance(ctx, inst)).join(', ')}): it binds one whole instance, so which one is not decided`, alternatives: ['name the one part its instance started from', 'take several instances with count or in'] });
    return [];
  }
  const free: Instance[] = [];
  for (const inst of scoped) {
    const prior = ctx.consumedBy.get(`${result}|${inst.id}`);
    if (prior && prior.join === join.id) {
      ctx.problems.push({ code: 'JOINED_TWICE', join: join.id, sample, subject: inst.id,
        message: `${node.label} (${partsText(ctx.project, inst.origin)}) from ${result} is named twice in ${join.id}, by ${prior.where} and by ${where}: a unit is used once`,
        alternatives: [`give ${where} or ${prior.where} its own in, so they take different instances`, 'remove one of them'] });
      continue;
    }
    if (prior) {
      if (choice.count === undefined) ctx.problems.push({ code: 'RESULT_CONSUMED', join: join.id, sample, subject: inst.id, message: `${where}: ${node.label} (${partsText(ctx.project, inst.origin)}) from ${result} is already ${prior.role === 'base' ? 'continued' : 'installed'} by ${prior.join}, and each unit is used once`, alternatives: [`use the result of ${ctx.tip.get(inst.id) ?? prior.join}, the current end of that branch`, 'take whole instances with count or in'] });
      continue;
    }
    free.push(inst);
  }
  let picked = free;
  if (choice.count !== undefined) {
    const ranked = free.map(inst => ({ inst, score: affinity(ctx, inst, target) })).sort((a, b) => better(a.score, b.score) || a.inst.index - b.inst.index);
    const last = ranked[choice.count - 1], next = ranked[choice.count];
    if (ranked.length < choice.count) {
      ctx.problems.push({ code: 'RESULT_CONSUMED', join: join.id, sample, message: `${where} takes ${choice.count} of ${result}, and ${ranked.length} of its instances are left in ${sample}`, alternatives: ['take fewer', `check which joins take ${result} (brief)`] });
    } else if (last && next && better(last.score, next.score) === 0) {
      ctx.problems.push({ code: 'AMBIGUOUS_INSTANCE', join: join.id, sample, message: `${where} takes ${choice.count} of ${result}, and ${describeInstance(ctx, last.inst)} and ${describeInstance(ctx, next.inst)} are tied to it alike: which one is not decided`, alternatives: ['name the CAD subassemblies the instances sit in with in'] });
    }
    picked = ranked.slice(0, choice.count).map(r => r.inst);
  }
  for (const inst of picked) ctx.consumedBy.set(`${result}|${inst.id}`, { join: join.id, role, where });
  if (choice.in || choice.count !== undefined || origin) ctx.filterHits.set(`${join.id}|${where}`, (ctx.filterHits.get(`${join.id}|${where}`) ?? 0) + picked.length);
  return picked;
}

function preparationOf(ctx: Ctx, join: Join, instances: readonly Instance[]): NonNullable<NodeModel['preparation']> {
  const params = ctx.sample.params as Record<string, unknown>;
  const out: NonNullable<NodeModel['preparation']> = [];
  for (const op of join.operations ?? []) {
    if (op.when && !Object.entries(op.when).every(([axis, values]) => values.some(v => globMatch(v, String(params[axis] ?? ''))))) continue;
    for (const inst of instances) {
      const faces: [string, string[]][] = [];
      op.faces.forEach((f, i) => { for (const p of selectorParts(ctx, join, f.part, `operations.${op.id}.faces[${i}]`)) if (inst.partsAfter.includes(p)) faces.push([p, f.groups]); });
      if (faces.length) out.push({ id: op.id, instance: inst.id, faces });
    }
  }
  return out;
}

function inspectionContext(ctx:Ctx,join:Join):ContextAt|undefined{
  if(!join.context||!cellsSelected(join.context.buildCells,ctx.sample.params))return undefined;
  const participants:ContextAt['participants']=[];
  const frame=contextAt(ctx.project,ctx.sample,join,ctx.problems);
  if(frame)participants.push({kind:'generated',target:frame.target,frame});
  for(const p of join.context.participants??[]){
    if(p.clip&&!frame)continue;
    const source=p.source,id=narrationContextId(join.id,p.id);
    if('result'in source){
      const from=ctx.nodes.get(source.result),declared=ctx.byId.get(source.result);
      if(declared?.verb==='smart'){
        if(!from?.exists)continue;
        const descriptor=smartDescriptor(ctx.project,declared.descriptor??'');
        if(p.offset?.some(v=>v!==0)||p.clip){ctx.problems.push({code:'CONTEXT_SMART_VIEW',join:join.id,message:`${p.id}: a native smart view keeps its driver's placement; offset and clip apply to occurrence views`});continue;}
        participants.push({kind:'smart',id,target:smartTarget(String(descriptor?.kind??'smart'),id),source:source.result,descriptor:declared.descriptor??''});continue;
      }
      if(borrowsScene(declared,ctx.byId)){ctx.problems.push({code:'INSPECTION_HAS_NO_RESULT',join:join.id,message:`${source.result} is an inspection, not a context source result`});continue;}
      const sources=[...new Set(from?.instances.flatMap(i=>i.partsAfter)??[])];
      if(sources.length)participants.push({kind:'occurrence',id,target:narrationDuplicateTarget(id),sources,offset:p.offset??[0,0,0],...(p.clip&&frame?{clip:frame.target}:{})});
    }else{
      const sources=selectorParts(ctx,join,source.part,`context.${p.id}.source`);
      if(sources.length)participants.push({kind:'occurrence',id,target:narrationDuplicateTarget(id),sources,offset:p.offset??[0,0,0],...(p.clip&&frame?{clip:frame.target}:{})});
    }
  }
  return participants.length?{participants}:undefined;
}

function expandJoin(ctx: Ctx, join: Join): NodeModel {
  const node: NodeModel = { join, exists: false, instances: [], label: join.id, chapter: join.chapter ?? '',lifetime:borrowsScene(join,ctx.byId)?'step':'result' };
  if (benchInspection(join)) {
    const ids: string[] = [];
    (join.parts ?? []).forEach((sel, i) => ids.push(...selectorParts(ctx, join, sel, `parts[${i}]`)));
    const unique = [...new Set(ids)];
    const context=inspectionContext(ctx,join);if(context)node.context=context;
    node.exists = unique.length > 0 || !!node.context;
    node.label = joinLabel(ctx, join, unique);
    node.chapter = join.chapter ?? node.label;
    if (!node.exists) return node;
    const inst: Instance = { id: `${join.id}#0`, index: 0, origin: unique, startParts: unique, baseParts: [], arrivals: [], partsAfter: unique };
    node.instances = [inst];
    node.preparation = preparationOf(ctx, join, node.instances);
    return node;
  }
  if (join.verb === 'given' || join.verb === 'reference') {
    const ids: string[] = isRest(join) ? ctx.rest ?? inventoryOf(ctx) : [];
    (join.parts ?? []).forEach((sel, i) => ids.push(...selectorParts(ctx, join, sel, `parts[${i}]`)));
    const unique = [...new Set(ids)];
    claim(ctx, join, unique, join.verb === 'given' ? 'given' : 'reference', 'parts');
    node.exists = unique.length > 0;
    const datum = isRest(join) && join.workingFrame?.pivot
      ? resolveSelector(ctx.project, ctx.graph, ctx.sample, join.workingFrame.pivot.part).filter(id => unique.includes(id)) : [];
    const origin = datum.length === 1 ? [...datum, ...unique.filter(id => id !== datum[0])] : unique;
    if (node.exists) node.instances.push({ id: `${join.id}#0`, index: 0, origin, startParts: unique, baseParts: [], arrivals: [], partsAfter: unique });
    const given = node.instances[0];
    if (join.how && given) given.waits = waitsOf(ctx, join, join.how, given);
    node.label = joinLabel(ctx, join, unique);
    node.chapter = join.chapter ?? node.label;
    return node;
  }
  if (join.verb === 'smart') {
    node.exists = !!join.descriptor && smartExists(ctx.project, join.descriptor, ctx.sample);
    node.chapter = join.chapter ?? '';
    return node;
  }
  if (join.verb === 'state' && !join.base) {
    node.exists = Object.keys(join.sets ?? {}).some(k => { const o = ctx.byId.get(k); return o?.verb === 'smart' && !!o.descriptor && smartExists(ctx.project, o.descriptor, ctx.sample); });
    return node;
  }
  let instances: Instance[] = [];
  const base = join.base;
  if (base && 'part' in base) {
    const ids = selectorParts(ctx, join, base.part, 'base');
    claim(ctx, join, ids, 'base', 'base');
    instances = ids.map((pid, i) => { const start = [pid, ...preinstalled(ctx, join, base.part, pid, 'base', 'base')]; return { id: `${join.id}#${i}`, index: i, origin: [pid], startParts: start, baseParts: [], arrivals: [], partsAfter: [...start] }; });
  } else if (base) {
    instances = takeInstances(ctx, join, base.result, base, 'base', 'base').map(inst => ({ id: inst.id, index: inst.index, origin: [...inst.origin], startParts: [], baseParts: [...inst.partsAfter], arrivals: [], partsAfter: [...inst.partsAfter] }));
  }
  node.exists = instances.length > 0;
  node.label = joinLabel(ctx, join, instances.flatMap(i => i.startParts));
  node.chapter = join.chapter ?? node.label;
  if (!node.exists) return node;
  for (const inst of instances) ctx.tip.set(inst.id, join.id);
  const order = new Map<string, number>(instances.map(inst => [inst.id, 0]));
  const bump = (inst: Instance, by: number): number => { const at = order.get(inst.id) ?? 0; order.set(inst.id, at + by); return at; };

  if (join.verb === 'prepare') {
    node.preparation = preparationOf(ctx, join, instances);
    if (join.context && node.preparation.length) {
      const context = inspectionContext(ctx, join);
      if (context) node.context = context;
    }
    node.instances = instances;
    return node;
  }

  if (statesUnit(join)) {
    node.instances = instances;
    return node;
  }

  if (inspectsUnit(join)) {
    const { named, of } = partsInUnit(ctx, join, instances);
    for (const id of new Set(named)) if (!instances.some(inst => inst.partsAfter.includes(id))) {
      ctx.problems.push({ code: 'NOT_INSTALLED', join: join.id, sample: ctx.sample.label, message: `${occName(ctx.project, id)} is not joined in ${node.label} at ${join.id}, so it cannot be worked on there`, alternatives: [`move ${join.id} after the join that brings ${occName(ctx.project, id)} into the unit`, 'narrow parts to the unit with in'] });
    }
    node.worked = new Map(instances.flatMap(inst => { const parts = [...new Set(of(inst))]; return parts.length ? [[inst.id, parts] as [string, string[]]] : []; }));
    node.preparation = preparationOf(ctx, join, instances);
    if (join.context && (node.worked.size || node.preparation.length || !join.parts?.length)) {
      const context = inspectionContext(ctx, join);
      if (context) node.context = context;
    }
    node.instances = instances;
    return node;
  }

  if (join.verb === 'unscrew' || join.verb === 'retighten') {
    const { named: wanted, groupsOf } = partsInUnit(ctx, join, instances);
    for (const inst of instances) {
      for (const id of wanted) if (!instances.some(other => other.partsAfter.includes(id))) {
        ctx.problems.push({ code: 'NOT_INSTALLED', join: join.id, sample: ctx.sample.label, message: `${occName(ctx.project, id)} is not joined in ${node.label} at ${join.id}, so it cannot be ${join.verb === 'unscrew' ? 'unscrewed' : 'retightened'}` });
      }
      for (const [input, ids] of groupsOf(inst).entries()) for (const id of ids) {
        const at = bump(inst, 1);
        const head = headSide(ctx.seat(id));
        if (!head) { ctx.problems.push({ code: 'NOT_A_FASTENER', join: join.id, sample: ctx.sample.label, message: `${occName(ctx.project, id)} has no fastener axis and head side, so it cannot be ${join.verb === 'unscrew' ? 'unscrewed' : 'retightened'}` }); continue; }
        const distance = join.distance ?? 6;
        inst.arrivals.push({ input, kind: join.verb, occ: [id], dir: head, distance, legs: [scale(head, distance)], screw: true, order: at, sub: 0, unit: null, stackScrew: null, blind: false, authoredDistance: true, hinge: null });
      }
    }
    node.instances = instances;
    inUnitContext(ctx, join, node);
    return node;
  }

  if (join.verb === 'push') {
    const short = new Map<string, Arrival>(), waiting = new Map<string, Arrival>();
    for (const n of ctx.nodes.values()) for (const i of n.instances) {
      for (const a of i.arrivals) if (a.short && insertionDir(a)) for (const p of a.occ) short.set(p, a);
      for (const a of i.waits ?? []) for (const p of a.occ) waiting.set(p, a);
    }
    const { named: wanted, of } = partsInUnit(ctx, join, instances);
    for (const inst of instances) {
      for (const id of wanted) if (!instances.some(other => other.partsAfter.includes(id))) {
        ctx.problems.push({ code: 'NOT_INSTALLED', join: join.id, sample: ctx.sample.label, message: `${occName(ctx.project, id)} is not joined in ${node.label} at ${join.id}, so it cannot be pushed home` });
      }
      const mine = of(inst);
      for (const id of mine.filter(p => !short.has(p) && !waiting.has(p))) ctx.problems.push({ code: 'NOT_SHORT', join: join.id, sample: ctx.sample.label, message: `${join.id} pushes ${occName(ctx.project, id)} home, which did not go in short of its seat`, alternatives: ['give its input short: <mm>', 'give its given the approach it waits at: how', 'remove it from parts'] });
      const sets = new Map<Arrival, string[]>();
      for (const id of mine) { const a = short.get(id) ?? waiting.get(id); if (a) sets.set(a, a.occ.filter(p => inst.partsAfter.includes(p))); }
      if (!sets.size) continue;
      const at = bump(inst, 1), now = standing(ctx, inst.id);
      for (const [a, occ] of sets) {
        if (!a.short) { inst.arrivals.push({ ...a, input: 0, kind: 'push', occ, order: at, sub: 0, unit: null, approach: true }); continue; }
        const dir = insertionDir(a) as Vec3, left = now.short.has(occ[0] ?? '') && now.positions.get(occ[0] ?? ''), distance = left ? len(left) : a.short ?? 0;
        inst.arrivals.push({ input: 0, kind: 'push', occ, dir, distance, legs: [scale(dir, distance)], screw: a.screw, order: at, sub: 0, unit: a.kind === 'unit' ? a.unit : null, stackScrew: null, blind: false, authoredDistance: true, hinge: null });
      }
    }
    pushOut(ctx, instances);
    node.instances = instances;
    inUnitContext(ctx, join, node);
    return node;
  }

  if (join.verb === 'actuate') {
    const when = join.motion?.when;
    if (when) {
      for (const axis of Object.keys(when)) if (!ctx.project.space.axes.some(candidate => candidate.id === axis)) {
        ctx.problems.push({ code: 'UNKNOWN_CONDITION_AXIS', join: join.id, sample: ctx.sample.label, message: `motion.when names unknown configuration axis ${axis}` });
      }
      if (!Object.entries(when).every(([axis, values]) => values.some(value => globMatch(value, String(ctx.sample.params[axis] ?? ''))))) {
        node.instances = instances;
        return node;
      }
    }
    const { named, of } = partsInUnit(ctx, join, instances);
    for (const id of named) if (!instances.some(inst => inst.partsAfter.includes(id))) {
      ctx.problems.push({ code: 'NOT_INSTALLED', join: join.id, sample: ctx.sample.label, message: `${occName(ctx.project, id)} is not joined in ${node.label} at ${join.id}, so it cannot move in it` });
    }
    for (const inst of instances) {
      const motion = join.motion;
      const own = new Set(of(inst));
      const moving = join.parts?.length ? inst.partsAfter.filter(p => own.has(p)) : [...inst.partsAfter];
      if (!moving.length) continue;
      if (join.parts?.length) {
        const { rides, unknown, fastened } = cargoOf(ctx, inst, moving, motion);
        const apart = (parts: readonly string[], message: string, alternatives: string[]): void => { if (parts.length) ctx.problems.push({ code: 'PARTIAL_MOVER', warning: true, join: join.id, sample: ctx.sample.label, message, alternatives }); };
        apart(fastened, `${partsText(ctx.project, fastened)} ${fastened.length === 1 ? 'fastens' : 'fasten'} what ${join.id} moves in ${node.label} to parts that stay, by a CAD connection`, [`add ${partsText(ctx.project, fastened)} and what ${fastened.length === 1 ? 'it holds' : 'they hold'} to the parts of ${join.id}`, 'loosen the fastener first', 'say in the reason why they part here']);
        apart(rides, `${partsText(ctx.project, rides)} ${rides.length === 1 ? 'is' : 'are'} joined onto what ${join.id} moves in ${node.label} and ${rides.length === 1 ? 'stays' : 'stay'} behind`, [`add ${partsText(ctx.project, rides)} to the parts of ${join.id}`, 'say in the reason why they part here']);
        apart(unknown, `whether ${partsText(ctx.project, unknown)} ${unknown.length === 1 ? 'rides' : 'ride'} with what ${join.id} moves in ${node.label} is not established: no CAD connection, and ${unknown.length === 1 ? 'its seat touches' : 'their seats touch'} both sides or neither`, [`add ${partsText(ctx.project, unknown)} to the parts of ${join.id} if ${unknown.length === 1 ? 'it rides' : 'they ride'} along`]);
      }
      const moves: Arrival[] = [];
      for (const body of bodiesOf(ctx.sample, moving)) {
        const physical = motion?.kind === 'turn' && motion.pivot ? physicalRotation(ctx.project,ctx.graph,ctx.sample, {axis:motion.axis,pivot:motion.pivot,angle:Number(motion.angle)}, body, join.id, ctx.problems) : null;
        const pin = motion?.kind === 'hinge' ? motion.through : undefined;
        const anchors = pin && !body.some(id => matches(ctx, pin, id)) ? inst.partsAfter : body;
        const hinge = physical ? {axis:physical.axis,origin:physical.pivot,angle:Number(motion?.angle),through:[physical.part]} : motion?.kind === 'hinge' && motion.through ? resolveHinge(ctx, join, { kind: 'place', open: { axis: motion.axis, through: motion.through, angle: Number(motion.angle) } }, anchors, 'motion') : null;
        const d = motion?.kind === 'translate' ? straightDirection(ctx, join, motion, body) : null;
        const refused = !d && typeof motion?.dir === 'string' && motion.dir.startsWith('part:');
        if (motion?.kind === 'translate' && !refused && (!d || !(Number(motion.distance) > 0))) {
          ctx.problems.push({ code: 'ZERO_MOVE', join: join.id, message: 'a translate actuate needs dir and a positive distance' });
        }
        if (motion?.kind === 'hinge' && !hinge) continue;
        if (motion?.kind === 'turn' && !hinge) continue;
        if (refused) continue;
        moves.push({ input: 0, kind: 'actuate', occ: body, dir: d, distance: Number(motion?.distance ?? 0), legs: d ? [scale(d, Number(motion?.distance ?? 0))] : [], screw: false, order: 0, sub: 0, unit: inst.id, stackScrew: null, blind: false, authoredDistance: true, hinge });
      }
      if (!moves.length) continue;
      const at = bump(inst, 1);
      for (const a of moves) { a.order = at; inst.arrivals.push(a); }
    }
    node.instances = instances;
    inUnitContext(ctx, join, node);
    const scene = node.lifetime === 'step' && !node.context && join.base && 'result' in join.base ? ctx.nodes.get(join.base.result)?.context : undefined;
    if (scene) node.context = scene;
    return node;
  }

  if (join.verb === 'tool') {
    (join.inputs ?? []).forEach((input, k) => {
      const where = `inputs[${k}]`;
      const reals = input.part ? selectorParts(ctx, join, input.part, where) : [];
      const window = new Map<string, number>(), side = input.part?.side;
      let sided = 0;
      for (const real of reals) {
        const found = bindInstance(ctx.project, ctx.seat, [real], instances.map(inst => ({ parts: inst.partsAfter, origin: inst.origin })));
        const target = 'index' in found ? instances[found.index] : instances.length === 1 ? instances[0] : undefined;
        if (!target) { ctx.problems.push({ code: 'INSTANCE_UNBOUND', join: join.id, sample: ctx.sample.label, message: `${where}: the stand-in for ${occName(ctx.project, real)} has no base instance to go into` }); continue; }
        if (side) { if (!onSideOf(ctx, join, target, side, real, where + '.part')) continue; sided++; }
        if (input.how.kind !== 'place' && input.how.kind !== 'slide' && input.how.kind !== 'path') { ctx.problems.push({ code: 'BAD_SHAPE', join: join.id, sample: ctx.sample.label, message: `${where}: a stand-in goes in by place, slide or path, not ${input.how.kind}` }); continue; }
        const path = input.how.kind === 'path' ? (relativeVia(input.how) ? pathLegs(ctx, join, input.how, where, [real], target.partsAfter, target.origin) : pathLegs(ctx, join, input.how, where)) : null;
        if (input.how.kind === 'path' && !path) continue;
        const dir = path ? null : resolveDirection(ctx, join, input.how, [real], where, target.partsAfter, isRelative(input.how.dir), target.origin);
        if (!window.has(target.id)) window.set(target.id, bump(target, 1));
        const distance = path ? len(path[0] ?? [0, 0, 0]) : literalOf(input.how.distance) ?? 0;
        target.arrivals.push({ input: k, kind: path ? 'path' : input.how.kind, occ: [standInId(real, join.id)], dir, distance, legs: path ?? (dir ? [scale(dir, distance)] : []), screw: false, order: window.get(target.id) ?? 0, sub: 0, unit: null, stackScrew: null, blind: false, authoredDistance: input.how.distance !== undefined, hinge: null, ...(input.short ? { short: input.short } : {}) });
      }
      if (side) sideHits(ctx, join, where + '.part', reals.length, sided);
    });
    shortOnLastLeg(ctx, join, instances);
    for (const inst of instances) inst.partsAfter = [...new Set([...inst.baseParts, ...inst.startParts, ...inst.arrivals.flatMap(a => a.occ)])];
    node.instances = instances;
    return node;
  }

  (join.inputs ?? []).forEach((input, k) => expandInput(ctx, join, instances, input, k, bump));
  shortOnLastLeg(ctx, join, instances);
  pushOut(ctx, instances);
  node.instances = instances;
  return node;
}

function shortOnLastLeg(ctx: Ctx, join: Join, instances: readonly Instance[]): void {
  for (const inst of instances) for (const a of inst.arrivals) if (a.short) {
    const last = a.legs[a.legs.length - 1] ?? (a.dir ? scale(a.dir, a.distance) : null);
    if (!last || len(last) < a.short - 1e-9 || (Math.abs(len(last) - a.short) <= 1e-9 && a.legs.length < 2)) ctx.problems.push({ code: 'BAD_SHAPE', join: join.id, sample: ctx.sample.label, message: `inputs[${a.input}].short: ${a.short} mm short of its seat is not on its last leg into the seat (${last ? `${Math.round(len(last) * 10) / 10} mm long` : 'none'})`, alternatives: ['a shorter short', 'start the last leg farther out'] });
  }
}

function pushOut(ctx: Ctx, instances: Instance[]): void {
  const left = new Set<string>();
  for (const inst of instances) for (const a of [...inst.arrivals]) for (const real of a.occ) {
    for (const s of inst.baseParts.filter(p => isStandIn(p) && realOf(p) === real && !left.has(p))) {
      const tool = [...ctx.nodes.values()].find(n => n.join.verb === 'tool' && s.endsWith(`~${n.join.id}`));
      const into = tool?.instances.flatMap(i => i.arrivals).find(b => b.occ.includes(s));
      const out = into?.legs.at(-1) ?? (into?.dir ? scale(into.dir, into.distance) : null);
      if (!into || !out || !tool) continue;
      const leave = tool.join.inputs?.[into.input]?.leave;
      const dir = leave ? resolveDirection(ctx, tool.join, leave, [real], `inputs[${into.input}].leave`, inst.baseParts, isRelative(leave.dir), inst.origin) : into.dir;
      const distance = leave ? literalOf(leave.distance) ?? 0 : into.distance;
      const legs = leave && dir ? [scale(dir, distance)] : [out];
      left.add(s);
      inst.arrivals.push({ input: a.input, kind: 'leave', occ: [s], dir, distance, legs, screw: false, order: a.order, sub: 0, unit: null, stackScrew: null, blind: false, authoredDistance: true, hinge: null });
    }
  }
  for (const inst of instances) inst.partsAfter = [...new Set([...inst.baseParts, ...inst.startParts, ...inst.arrivals.flatMap(a => a.occ)])].filter(p => !left.has(p));
}

function straightDirection(ctx: Ctx, join: Join, motion: Motion, body: readonly string[]): Vec3 | null {
  if (!(typeof motion.dir === 'string' && motion.dir.startsWith('part:'))) return parseDirection(motion.dir);
  const through = motion.through ? body.filter(id => matches(ctx, motion.through as Selector, id)) : [];
  if (through.length !== 1) {
    ctx.problems.push({ code: 'BAD_DIRECTION', join: join.id, sample: ctx.sample.label, message: `motion: ${motion.dir} is read in the own frame of one part of each body it moves, and through names ${through.length} parts of ${partsText(ctx.project, body)}`, alternatives: ['through: the one part of each moving body whose own frame the direction is in'] });
    return null;
  }
  const d = relativeDirection(ctx, motion.dir, through, body);
  if (!d) ctx.problems.push({ code: 'BAD_DIRECTION', join: join.id, sample: ctx.sample.label, message: `motion: ${JSON.stringify(motion.dir)} is not a direction in the own frame of ${partsText(ctx.project, through)}`, alternatives: ['part:+x, part:-y and the like: an axis of the through part\'s own frame'] });
  return d;
}

function waitsOf(ctx: Ctx, join: Join, approaches: How | Approach[], inst: Instance): Arrival[] {
  const out: Arrival[] = [];
  for (const body of bodiesOf(ctx.sample, inst.startParts)) {
    const own = Array.isArray(approaches) ? approaches.filter(entry => body.some(id => matches(ctx, entry.part, id))) : [{ how: approaches }];
    if (own.length > 1) {
      ctx.problems.push({ code: 'APPROACH_AMBIGUOUS', join: join.id, sample: ctx.sample.label, message: `how names ${own.length} approaches for one body, ${partsText(ctx.project, body)}: each body waits at the start of one`, alternatives: ['name each body\'s approach by a part of that body only'] });
      continue;
    }
    const how = own[0]?.how;
    if (!how) continue;
    const legs = how.kind === 'path' ? (relativeVia(how) ? pathLegs(ctx, join, how, 'how', body, inst.partsAfter, inst.origin) : pathLegs(ctx, join, how, 'how')) : null;
    if (how.kind === 'path' && !legs) continue;
    const d = how.kind === 'path' ? null : resolveDirection(ctx, join, how, body, 'how', inst.partsAfter, false, inst.origin);
    if (how.kind !== 'path' && !d) continue;
    const rock = rockOf(how);
    const rocking = rock ? physicalRotation(ctx.project, ctx.graph, ctx.sample, rock, body, join.id, ctx.problems) : null;
    if (rock && !rocking) continue;
    const approach = legs ?? (d ? [scale(d, literalOf(how.distance) ?? 0)] : []);
    out.push({ input: 0, kind: how.kind, occ: [...body], dir: d, distance: len(approach[0] ?? [0, 0, 0]), legs: approach, screw: false, order: 0, sub: 0, unit: null, stackScrew: null, blind: false, authoredDistance: true,
      hinge: rocking && rock ? { axis: rocking.axis, origin: rocking.pivot, angle: rock.angle, through: [rocking.part] } : null,
      ...(rocking && rock ? { rocking: true as const, ...(rock.coupled ? { coupled: rock.coupled } : {}), ...(rock.slideIn ? { slideIn: true as const } : {}) } : {}) });
  }
  return out;
}

function inUnitContext(ctx: Ctx, join: Join, node: NodeModel): void {
  if (!join.context || !node.instances.some(inst => inst.arrivals.length)) return;
  const context = inspectionContext(ctx, join);
  if (context) node.context = context;
}

function resolveHinge(ctx: Ctx, join: Join, how: How, unitParts: readonly string[], where: string): Hinged | null {
  const open = how.open;
  if (!open) return null;
  const axis = parseDirection(open.axis);
  const through = unitParts.filter(id => matches(ctx, open.through, id));
  if (!axis || !through.length) {
    ctx.problems.push({
      code: 'HINGE_UNRESOLVED', join: join.id, sample: ctx.sample.label,
      message: `${where}: open needs an axis direction and a hinge part inside the arriving unit, and ${!axis ? `axis ${JSON.stringify(open.axis)} is not a direction` : `${selectorText(open.through)} names no part of it`}`,
      alternatives: ['through: the pin or knuckle the hinge axis passes through, for example {name: "24mm_pivot_pin"}'],
    });
    return null;
  }
  const box = boxOfIds(ctx.seat, through);
  const origin: Vec3 = [(box.min[0] + box.max[0]) / 2, (box.min[1] + box.max[1]) / 2, (box.min[2] + box.max[2]) / 2];
  const off = through.map(id => { const c = ctx.seat(id)?.center ?? origin; return { id, d: len(cross(sub(c, origin), axis)) }; }).filter(x => x.d > HINGE_LINE_MM);
  if (off.length) {
    ctx.problems.push({
      code: 'HINGE_UNRESOLVED', join: join.id, sample: ctx.sample.label,
      message: `${where}: ${selectorText(open.through)} names ${through.length} parts that are not on one ${dirText(axis)} line (${off.slice(0, 3).map(x => `${occName(ctx.project, x.id)} ${x.d.toFixed(1)} mm off`).join(', ')}): the turn would not be about the hinge`,
      alternatives: ['narrow through to the pins or knuckles of one hinge line'],
    });
    return null;
  }
  return { axis, origin, angle: open.angle, through };
}

const HINGE_LINE_MM = 1;

function turnSweptBox(box: Box, axis: Vec3, origin: Vec3, degrees: number): Box {
  const n = 12, rad = degrees * Math.PI / 180;
  const pts: Vec3[] = [];
  let reach = 0;
  for (let k = 0; k < 8; k++) {
    const c: Vec3 = [k & 1 ? box.max[0] : box.min[0], k & 2 ? box.max[1] : box.min[1], k & 4 ? box.max[2] : box.min[2]];
    reach = Math.max(reach, len(cross(sub(c, origin), axis)));
    for (let i = 0; i <= n; i++) pts.push(turnPoint(c, axis, origin, rad * i / n));
  }
  const grown = reach * Math.abs(rad) / n;
  const b = boxOf(pts.map(p => ({ min: p, max: p })));
  return { min: sub(b.min, [grown, grown, grown]), max: add(b.max, [grown, grown, grown]) };
}

type Binding = ReturnType<typeof bindInstance>;
function onSideOf(ctx: Ctx, join: Join, inst: Instance, side: string, id: string, selector: string): boolean {
  const receiver = ctx.seat(inst.origin[0] ?? ''), at = ctx.seat(id), d = relativeDirection(ctx, side, [id], inst.partsAfter, inst.origin);
  if (!receiver || !at || !d) {
    ctx.problems.push({ code: 'BAD_DIRECTION', join: join.id, sample: ctx.sample.label, message: `${selector}.side: ${side} cannot be read for ${occName(ctx.project, id)}, its instance has no seated base part` });
    return false;
  }
  const along = dot(sub(at.center, receiver.center), d);
  if (Math.abs(along) < SIDE_PLANE_MM) {
    ctx.problems.push({ code: 'SIDE_UNDECIDED', join: join.id, sample: ctx.sample.label, subject: id, message: `${selector}.side: ${occName(ctx.project, id)} sits ${Math.abs(along).toFixed(2)} mm from the plane through ${occName(ctx.project, inst.origin[0] ?? '')}'s centre across ${side}, so which side it is on is not decided`, alternatives: ['choose a side direction that separates the pockets clearly', 'narrow the selector with in or parent'] });
    return false;
  }
  return along > 0;
}
function sideHits(ctx: Ctx, join: Join, selector: string, matched: number, kept: number): void {
  if (matched) ctx.filterHits.set(`${join.id}|${selector}.side`, (ctx.filterHits.get(`${join.id}|${selector}.side`) ?? 0) + kept);
}

function partsInUnit(ctx: Ctx, join: Join, instances: readonly Instance[]): { named: string[]; of: (inst: Instance) => string[]; groupsOf: (inst: Instance) => string[][] } {
  const named: string[] = [], own = new Map<string, string[]>(instances.map(inst => [inst.id, []]));
  const groups = new Map(instances.map(inst => [inst.id, (join.parts ?? []).map(() => [] as string[])]));
  (join.parts ?? []).forEach((sel, i) => {
    const where = `parts[${i}]`, ids = selectorParts(ctx, join, sel, where);
    named.push(...ids);
    let matched = 0, kept = 0;
    for (const inst of instances) for (const id of ids) {
      if (!inst.partsAfter.includes(id)) continue;
      matched++;
      if (sel.side && !onSideOf(ctx, join, inst, sel.side, id, where)) continue;
      kept++;
      own.get(inst.id)?.push(id);
      groups.get(inst.id)?.[i]?.push(id);
    }
    if (sel.side) sideHits(ctx, join, where, matched, kept);
  });
  return { named, of: inst => own.get(inst.id) ?? [], groupsOf: inst => groups.get(inst.id) ?? [] };
}

function onSide(ctx: Ctx, join: Join, instances: readonly Instance[], side: string, ids: readonly string[], where: string): Map<string, Binding> {
  const kept = new Map<string, Binding>(), bound = new Map<string, string[]>(instances.map(inst => [inst.id, []]));
  for (const id of ids) {
    const found = bindInstance(ctx.project, ctx.seat, [id], instances.map(inst => ({ parts: [...inst.partsAfter, ...(bound.get(inst.id) ?? [])], origin: inst.origin })));
    const inst = 'index' in found ? instances[found.index] : undefined;
    if (!inst) { kept.set(id, found); continue; }
    bound.get(inst.id)?.push(id);
    if (onSideOf(ctx, join, inst, side, id, where + '.part')) kept.set(id, found);
  }
  sideHits(ctx, join, where + '.part', ids.length, kept.size);
  return kept;
}

function checkStackOrder(ctx:Ctx,join:Join,where:string,ordered:readonly string[],direction:Vec3):void{
  for(let n=1;n<ordered.length;n++){
    const a=ctx.seat(ordered[n-1]??''),b=ctx.seat(ordered[n]??'');
    if(!a||!b||dot(sub(b.center,a.center),direction)>=-STACK_AXIS_TOL_MM)continue;
    const separated=extentAlong(b.box,direction)[1]<extentAlong(a.box,direction)[0]-STACK_AXIS_TOL_MM;
    ctx.problems.push({code:separated?'STACK_ORDER':'STACK_ORDER_UNPROVEN',join:join.id,sample:ctx.sample.label,...(separated?{}:{warning:true}),
      message:separated?`${where}: the physical stack must load its deepest piece first`:`${where}: the axial envelopes of ${occName(ctx.project,ordered[n-1]??'')} and ${occName(ctx.project,ordered[n]??'')} overlap; their centers cannot establish loading order. Keep the authored order pending contact-face and native route evidence`});
  }
}

function declaredThread(ctx: Ctx, join: Join, input: Input, where: string, id: string, target: Instance): { mate: string; axis: Vec3 } | null | 'no direction' {
  const sample = ctx.sample.label, threadSelector = must(input.threadedOnto ?? input.threadedInto, 'a declared thread');
  const threadField = input.threadedInto ? 'threadedInto' : 'threadedOnto';
  const undeclared = (code: string, message: string): void => { ctx.problems.push({ code, warning: true, join: join.id, sample, message: `${message}: ${occName(ctx.project, id)} arrives as written, without this thread` }); };
  const named = selectorParts(ctx, join, threadSelector, where + '.' + threadField);
  const installed = named.filter(p => p !== id && target.partsAfter.includes(p));
  const nut = ctx.seat(id);
  const candidates = installed.flatMap(p => {
    const receiver = ctx.seat(p), axis = ownAxis(receiver);
    if (!receiver || !axis || !nut) return [];
    const off = sub(nut.center, receiver.center);
    return len(cross(off, axis)) <= STACK_AXIS_TOL_MM ? [{ id: p, axis }] : [];
  });
  if (named.length > 1 && candidates.length !== 1) {
    undeclared('THREAD_AMBIGUOUS', `${where}.${threadField} must resolve to one installed coaxial mate, found ${candidates.length}`);
    return null;
  }
  const mate = candidates[0];
  if (!mate) {
    undeclared(installed.length ? 'THREAD_NOT_COAXIAL' : 'THREAD_NOT_INSTALLED', `${where}.${threadField} names no installed mate with a physical axis through it`);
    return null;
  }
  if (input.how.dir === undefined && !input.threadedInto) {
    ctx.problems.push({ code: 'THREAD_DIRECTION_REQUIRED', join: join.id, sample, message: `${where}: name the free end from which the headless part threads onto its mate with how.dir` });
    return 'no direction';
  }
  if (input.threadedInto) {
    const head = headSide(ctx.seat(id));
    if (!head) {
      undeclared('THREAD_NO_HEAD', `${where}.threadedInto needs a headed screw with its own axis and head side`);
      return null;
    }
    const requested = input.how.dir === undefined || input.how.dir === 'head' ? head : resolveDirection(ctx, join, { ...input.how, kind: 'place' }, [id], where, target.partsAfter, false, target.origin);
    if (!requested || angleDeg(requested, head) > FASTENER_AXIS_TOL_DEG) {
      undeclared('FASTENER_OFF_AXIS', `${where}.threadedInto enters along the headed screw's own head side`);
      return null;
    }
  }
  const knownAxis = ctx.seat(id)?.fastener?.axis;
  if (headSide(ctx.seat(id)) && !input.threadedInto) {
    undeclared('THREAD_HAS_HEAD', `${where}.threadedOnto is for a headless part, a headed fastener keeps its own head-side installation`);
    return null;
  }
  if (knownAxis && Math.min(angleDeg(knownAxis, mate.axis), angleDeg(knownAxis, scale(mate.axis, -1))) > FASTENER_AXIS_TOL_DEG) {
    undeclared('FASTENER_OFF_AXIS', `${where}.${threadField} does not agree with the arriving part's own fastener axis`);
    return null;
  }
  return { mate: mate.id, axis: mate.axis };
}

function lintScrewAxis(ctx: Ctx, join: Join, where: string, id: string, threadedOn: Vec3 | null, axisOf: Vec3 | undefined): void {
  if (!threadedOn || !axisOf || Math.min(angleDeg(threadedOn, axisOf), angleDeg(threadedOn, scale(axisOf, -1))) <= FASTENER_AXIS_TOL_DEG) return;
  ctx.problems.push({ code: 'FASTENER_OFF_AXIS', warning: true, join: join.id, sample: ctx.sample.label, message: `${where}: ${occName(ctx.project, id)} has its own axis along ${dirText(axisOf)} and is written to screw on along ${dirText(threadedOn)}: it plays as written`, alternatives: ['how: {kind: "screw", dir: "axis"}', 'how: {kind: "screw", dir: "-axis"}'] });
}

function lintPathAcross(ctx: Ctx, join: Join, where: string, id: string, lastLeg: Vec3, head: Vec3): void {
  const reach = Math.max(1, Math.round(len(lastLeg) * 10) / 10);
  ctx.problems.push({
    code: 'FASTENER_OFF_AXIS', warning: true, join: join.id, sample: ctx.sample.label,
    message: `${where}: ${occName(ctx.project, id)} is a fastener, and its path's last leg comes from ${dirText(unit(lastLeg))}, not along its own axis from its head side (${dirText(head)}): it plays as written, without a screw turn`,
    alternatives: [`end the path along the axis: make its last waypoint [{"dir": "head", "distance": ${reach}}]`, 'how: {kind: "screw"}'],
  });
}

function screwDirected(ctx: Ctx, join: Join, input: Input, where: string, id: string): boolean {
  const at = ctx.seat(id), axis = at?.fastener?.axis;
  if (input.how.kind !== 'screw' || input.threadedOnto || input.threadedInto || headSide(at)) return true;
  const directed = input.how.dir !== undefined || (!!axis && !!at?.fastener?.threadedOnto);
  if (directed && axis) return true;
  ctx.problems.push({
    code: 'NOT_A_FASTENER', join: join.id, sample: ctx.sample.label, ...(directed ? { warning: true } : {}),
    message: `${where}: ${occName(ctx.project, id)} has no ${axis ? 'head side' : 'fastener axis and head side'}, ${directed ? 'so it screws in along the direction as written' : `so it cannot be screwed${axis ? ' without a direction along its axis' : ''}`}`,
    alternatives: axis ? ['how: {kind: "screw", dir: "axis"}', 'how: {kind: "screw", dir: "-axis"}', `how: {kind: "place", dir: "${dirText(axis)}"}`] : ['how: {kind: "place", dir: ...}'],
  });
  return directed;
}

const notHeld = (ctx: Ctx, join: Join, where: string, id: string): Problem => ({ code: 'NOT_A_FASTENER', warning: true, join: join.id, sample: ctx.sample.label, message: `${where}: ${occName(ctx.project, id)} has no fastener axis and head side, so it arrives as written and is not held`, alternatives: ['remove held: true'] });

const countMismatch = (ctx: Ctx, join: Join, where: string, part: Selector, found: number): Problem => ({ code: 'COUNT_MISMATCH', join: join.id, sample: ctx.sample.label, message: `${where}: ${selectorText(part)} names ${found} parts in ${ctx.sample.label}, the join says ${part.count}`, alternatives: [`count: ${found}`, 'remove count'] });

function unbound(ctx: Ctx, join: Join, where: string, label: string, tie: [Instance | undefined, Instance | undefined] | null): Problem {
  return tie ? {
    code: 'AMBIGUOUS_BINDING', join: join.id, sample: ctx.sample.label,
    message: `${where}: ${label} is as near to ${describeInstance(ctx, tie[0])} as to ${describeInstance(ctx, tie[1])}, so it is not clear which base instance it joins`,
    alternatives: ['narrow the input selector with in: <CAD subassembly glob>', 'split the join per instance'],
  } : { code: 'INSTANCE_UNBOUND', join: join.id, sample: ctx.sample.label, message: `${where}: ${label} has no base instance to join` };
}

function lintListedOrder(ctx: Ctx, join: Join, where: string, selectors: readonly Selector[], screwName: string, loaded: readonly string[]): void {
  const pieces = selectors.slice(0, -1), kindsOrder = pieces.map(sel => selectorText(sel)), seen: number[] = [];
  for (const id of loaded) {
    const idx = pieces.findIndex(sel => matches(ctx, sel, id));
    if (!seen.includes(idx)) seen.push(idx);
  }
  if (!seen.some((v, i) => i > 0 && v < (seen[i - 1] ?? 0))) return;
  ctx.problems.push({ code: 'STACK_ORDER', join: join.id, sample: ctx.sample.label, message: `${where}: along the axis of ${screwName} the pieces load ${seen.map(i => kindsOrder[i]).join(' then ')}, not in the listed order`, alternatives: [`stack: [${seen.map(i => JSON.stringify(kindsOrder[i])).join(', ')}, ${JSON.stringify(selectorText(must(selectors[selectors.length - 1], 'the stack screw')))}]`] });
}

function lintStackHeads(ctx:Ctx,join:Join,where:string,pieces:readonly string[]):void{
  for(const p of pieces) if(headSide(ctx.seat(p))) ctx.problems.push({code:'STACK_ORDER',join:join.id,sample:ctx.sample.label,message:`${where}: name ${occName(ctx.project,p)} as the optional terminal screw`});
}

function lintCarrierStack(ctx:Ctx,join:Join,where:string,carrier:string,placed:readonly string[],terminal:readonly string[],direction:Vec3,physical:boolean):void{
  const sample=ctx.sample.label;
  for(const p of placed) if(carrierSurrounds(ctx.seat(carrier),ctx.seat(p),direction)) warnLeadingSide(ctx,join,sample,where,p,direction,[carrier]);
  if(terminal.length>1) ctx.problems.push({code:'STACK_ORDER',join:join.id,sample,message:`${where}: ${occName(ctx.project,carrier)} has more than one terminal screw`});
  for(const p of terminal) if(!headSide(ctx.seat(p))) ctx.problems.push({code:'NOT_A_FASTENER',join:join.id,sample,message:`${where}: ${occName(ctx.project,p)} is not a terminal screw with a head side`});
  for(const p of terminal) if(headSide(ctx.seat(p))&&angleDeg(direction,headSide(ctx.seat(p)) as Vec3)>FASTENER_AXIS_TOL_DEG) ctx.problems.push({code:'FASTENER_OFF_AXIS',join:join.id,sample,message:`${where}: ${occName(ctx.project,p)} must arrive from its own head side`});
  if(physical) checkStackOrder(ctx,join,where,placed,direction);
}

type StackLine = { target: Instance; direction: Vec3; physical: ReturnType<typeof physicalRotation>; point: Vec3; box: Box };

function stackRefusals(ctx: Ctx, join: Join, input: Input, where: string, stack: {
  instances: readonly Instance[]; carriers: readonly string[]; pieces: readonly string[]; screws: readonly string[]; selectors: readonly Selector[]; entries: readonly (readonly string[])[]
  lines: ReadonlyMap<string, StackLine>; carrierOf: ReadonlyMap<string, string>; span: (carrier: string) => [number, number]
}) {
  const { instances, carriers, pieces, screws, selectors, entries, lines, carrierOf, span } = stack, sample = ctx.sample.label;
  const carrierSelector=input.carrier??must(input.axis,'a carrier stack names a carrier or an axis').through.part;
  const lineWords=input.axis?`authored axis ${JSON.stringify(input.axis.dir)} through ${pivotText(input.axis.through)}`:`carrier ${selectorText(carrierSelector)}`;
  const dirWhy=(from:readonly string[]):string=>input.how.dir===undefined?'how.dir is not given':isRelative(input.how.dir)?`how.dir ${JSON.stringify(input.how.dir)} is relative, and reads no direction from ${from.length?partsText(ctx.project,from):'no piece'} on it`:`how.dir ${JSON.stringify(input.how.dir)} is not a direction`;
  const axisAlternatives=(carrier:string):string[]=>{
    const name=JSON.stringify({name:occName(ctx.project,carrier)});
    return [`how.dir: "+x".."-z", the way the pieces load onto it`,`axis: {dir: "+x".."-z", through: {part: ${name}, at: [0.5, 0.5, 0.5]}} (its centre)`];
  };
  let present0:Set<string>|null=null,pool:{id:string;box:Box}[]|null=null;
  const presentNow=():Set<string>=>present0??=new Set(instances.flatMap(i=>i.partsAfter));
  const nearPool=():{id:string;box:Box}[]=>{
    if(pool) return pool;
    const boxes=[...pieces,...screws].flatMap(p=>{ const b=ctx.seat(p)?.box; return b?[b]:[]; });
    pool=[];
    if(!boxes.length) return pool;
    const all=boxOf(boxes),region:Box={min:all.min.map(v=>v-COAXIAL_NEAR_MM) as Vec3,max:all.max.map(v=>v+COAXIAL_NEAR_MM) as Vec3};
    pool=placesNear(ctx.sample,ctx.seat,region);
    const seen=new Set(pool.map(c=>c.id));
    for(const c of [...presentNow(),...pieces,...screws]) {
      const b=seen.has(c)?undefined:ctx.seat(c)?.box;
      if(b&&boxesOverlap(b,region)) { seen.add(c); pool.push({id:c,box:b}); }
    }
    return pool;
  };
  let absentReads=0;
  const coaxial=(p:string,dir:Vec3|null):{id:string;off:number;axis:Vec3;span:[number,number];covers:boolean;present:boolean}|null=>{
    const at=ctx.seat(p);
    if(!at) return null;
    const mine=ownAxis(at),line=mine??dir,near:{id:string;d:number;across:number}[]=[];
    for(const c of nearPool()) {
      if(c.id===p||!boxesOverlap(c.box,at.box,COAXIAL_NEAR_MM)) continue;
      const d=boxDistance(c.box,at.box);
      if(d>COAXIAL_NEAR_MM) continue;
      const centre:Vec3=[0,1,2].map(i=>((c.box.min[i]??0)+(c.box.max[i]??0))/2) as Vec3;
      near.push({id:c.id,d,across:line?offLine(centre,at.center,line):0});
    }
    const cut=near.length>COAXIAL_CANDIDATES;
    const read=cut?near.sort((a,b)=>a.across-b.across||a.d-b.d).slice(0,COAXIAL_CANDIDATES):near;
    let best:{id:string;off:number;axis:Vec3;span:[number,number];covers:boolean;present:boolean}|null=null;
    for(const {id:c} of read) {
      const sc=ctx.seat(c),own=ownAxis(sc),axis=own&&dir&&dot(own,dir)<0?scale(own,-1):own??dir;
      if(!sc||!axis) continue;
      if(mine&&axisAngle(mine,axis)>FASTENER_AXIS_TOL_DEG) continue;
      const off=offLine(at.center,sc.center,axis);
      if(off>STACK_AXIS_TOL_MM) continue;
      const span=extentAlong(sc.box,unit(axis)),[p0,p1]=extentAlong(at.box,unit(axis));
      const covers=span[0]<=p0+STACK_AXIS_TOL_MM&&span[1]>=p1-STACK_AXIS_TOL_MM;
      const here=presentNow().has(c),length=(x:[number,number]):number=>x[1]-x[0];
      const better=!best?true:covers!==best.covers?covers:here!==best.present?here:length(span)>length(best.span);
      if(better) best={id:c,off,axis,span,covers,present:here};
    }
    if(!best&&cut) searchCut.add(p);
    return best;
  };
  const searchCut=new Set<string>();
  const noCoaxial=(p:string):string=>searchCut.has(p)?`no coaxial part among the nearest ${COAXIAL_CANDIDATES} checked`:`coaxial with no part within ${COAXIAL_NEAR_MM} mm of it`;
  const coaxialText=(c:NonNullable<ReturnType<typeof coaxial>>):string=>`coaxial with ${occName(ctx.project,c.id)} (${mm(c.off)} mm, which spans ${mm(c.span[0])}..${mm(c.span[1])} along ${dirText(unit(c.axis))}${c.present?'':', and is not present before this input'})`;
  const absent=(p:string):Problem=>{
    const named=carriers.length?`names ${partsText(ctx.project,carriers)} in this configuration, none of them present when this input plays`:'names no part in this configuration';
    const fixed=input.axis?parseDirection(input.axis.dir):isRelative(input.how.dir)?null:parseDirection(input.how.dir);
    const c=absentReads++<COAXIAL_READS?coaxial(p,fixed):null,selector=selectors.find((_sel,i)=>entries[i]?.includes(p));
    const on=c?`, and ${occName(ctx.project,p)} at ${pointText(ctx.seat(p)?.center??[0,0,0])} is ${coaxialText(c)}`:'';
    return {code:'STACK_CARRIER_UNRESOLVED',join:join.id,sample,message:`${where}: ${occName(ctx.project,p)} needs one already present carrier: the ${lineWords} ${named}${on}`,
      alternatives:[...(c?.present?[`carrier: ${JSON.stringify({name:occName(ctx.project,c.id),...(selector?.in?{in:selector.in}:{})})}`]:[]),'join the carrier before this input','name a carrier already present in the base']};
  };
  const noAxis=(carrier:string,why:string):Problem=>({code:'STACK_AXIS_UNRESOLVED',join:join.id,sample,message:`${where}: ${occName(ctx.project,carrier)} needs an explicit loading direction or physical axis: ${why}`,alternatives:axisAlternatives(carrier)});
  const offAxis=(i:number,list:readonly string[]):{message:string;alternatives:string[]}=>{
    const lineOf=(p:string):string=>{
      const box=ctx.seat(p)?.box,miss=(c:string):number=>{ const l=lines.get(c); return box&&l?lineMiss(box,l.point,l.direction):0; };
      return must([...lines.keys()].sort((a,b)=>miss(a)-miss(b))[0],'a refused stack entry has a line');
    };
    const used=[...new Set(list.map(lineOf))];
    const lineText=(carrier:string):string=>{
      const l=must(lines.get(carrier),'the line of a carrier'),name=occName(ctx.project,carrier),centre=ctx.seat(carrier)?.center,off=centre?offLine(centre,l.point,l.direction):0,[a,b]=span(carrier);
      const away=input.axis&&centre&&off>STACK_AXIS_TOL_MM?`, ${mm(off)} mm across it from the centre of ${name} ${pointText(centre)}${input.axis.through.at?' (at is a fraction of the part\'s own bounds, [0.5, 0.5, 0.5] its centre)':''}`:'';
      const screwed=screws.some(s=>carrierOf.get(s)===carrier)?` and its terminal screw`:'';
      return `the line along ${dirText(l.direction)} through ${pointText(l.point)}${away}, reaching ${mm(a)}..${mm(b)} along it (the length of ${name}${screwed}, ${STACK_AXIS_TOL_MM} mm tolerance at each end)`;
    };
    const tol=`${STACK_AXIS_TOL_MM} mm`,suggest:string[]=[],withOf=new Map<string,string|null>(),entryIn=selectors[i]?.in;
    const copies=list.slice(0,6).map(p=>{
      const at=ctx.seat(p),carrier=lineOf(p),l=must(lines.get(carrier),'the line of a carrier');
      if(!at) return occName(ctx.project,p);
      const miss=lineMiss(at.box,l.point,l.direction),mine=ownAxis(at),[p0,p1]=extentAlong(at.box,l.direction),[a,b]=span(carrier);
      const across=`${mm(offLine(at.center,l.point,l.direction))} mm from the line${miss>STACK_AXIS_TOL_MM?`, which misses it by ${mm(miss)} mm (tolerance ${tol})`:miss>0?`, which misses it by ${mm(miss)} mm, within the ${tol} tolerance`:', which passes through it'}`;
      const angle=mine?`, its own axis ${axisAngle(mine,l.direction).toFixed(1)} deg from it`:'';
      const outside=p1<a-STACK_AXIS_TOL_MM||p0>b+STACK_AXIS_TOL_MM?`, at ${mm(p0)}..${mm(p1)} along it, ${mm(p1<a?a-p1:p0-b)} mm beyond the reach`:`, at ${mm(p0)}..${mm(p1)} along it`;
      const c=coaxial(p,l.direction);
      withOf.set(p,c?`coaxial with ${occName(ctx.project,c.id)}`:searchCut.has(p)?noCoaxial(p):null);
      if(c&&c.id!==carrier) {
        const selector={name:occName(ctx.project,c.id),...(entryIn?{in:entryIn}:{})};
        const shaftDir=dirText(unit(c.axis)),dirWords=shaftDir.startsWith('[')?shaftDir:JSON.stringify(shaftDir);
        const line=input.axis?`axis: {dir: ${dirWords}, through: {part: ${JSON.stringify(selector)}, at: [0.5, 0.5, 0.5]}}`:`carrier: ${JSON.stringify(selector)}${axisAngle(c.axis,l.direction)<1e-3?'':`, how.dir: ${dirWords}`}`;
        suggest.push(`coaxial with ${occName(ctx.project,c.id)}|${line}${c.present?'':' once it is present'}`);
      }
      return `${occName(ctx.project,p)} at ${pointText(at.center)} is ${across}${angle}${outside}${c?`, ${coaxialText(c)}`:`, and ${noCoaxial(p)}`}`;
    });
    const more=list.length>6?`, and ${list.length-6} more`:'';
    const groups=new Map<string|null,string[]>();
    for(const [p,w] of withOf) groups.set(w,[...(groups.get(w)??[]),p]);
    const ranked=[...groups].sort((a,b)=>b[1].length-a[1].length),main=ranked[0]?.[0]??null;
    const split=groups.size>1?` Of the ${withOf.size} ${occName(ctx.project,list[0] as string)}, ${ranked.map(([w,ps])=>`${ps.length} (${ps.map(q=>pointText(ctx.seat(q)?.center??[0,0,0])).join(', ')}) ${w??'coaxial with nothing near'}`).join(', ')}.`:'';
    const kept0=suggest.filter(x=>x.split('|')[0]===main||!x.includes('|')).map(x=>x.includes('|')?x.slice(x.indexOf('|')+1):x);
    suggest.length=0;
    suggest.push(...kept0);
    if(input.axis) {
      const first=must(used[0],'a refused stack entry has a line'),l=must(lines.get(first),'the line of a carrier'),centre=ctx.seat(first)?.center;
      if(centre&&offLine(centre,l.point,l.direction)>STACK_AXIS_TOL_MM) suggest.unshift(`axis.through: {part: ${JSON.stringify(input.axis.through.part)}, at: [0.5, 0.5, 0.5]}, the centre of ${occName(ctx.project,first)}`);
    }
    const message=`${where}.stack[${i}]: ${partsText(ctx.project,list)} ${list.length===1?'is':'are'} not on the stack's ${input.axis?'authored axis':'carrier'}, so the entry brings nothing. The ${lineWords} resolved to ${used.map(lineText).join(', and ')}. ${copies.join('. ')}${more}.${split}`;
    return {message,alternatives:['join it in its own input',`check the stack's ${input.axis?'axis':'carrier'}`,...new Set(suggest)]};
  };
  return { lineWords, dirWhy, noAxis, absent, offAxis };
}

function expandInput(ctx: Ctx, join: Join, instances: Instance[], input: Input, k: number, bump: (inst: Instance, by: number) => number): void {
  const where = `inputs[${k}]`;
  const sample = ctx.sample.label;
  const bucket = new Map<string, Arrival[]>(instances.map(inst => [inst.id, []]));
  const bindAll = (moving: string[], label: string, given?: Binding): Instance | null => {
    const found = given ?? bindInstance(ctx.project, ctx.seat, moving, instances.map(inst => ({ parts: [...inst.partsAfter, ...(bucket.get(inst.id) ?? []).flatMap(a => a.occ)], origin: inst.origin })));
    if ('index' in found) return instances[found.index] ?? null;
    ctx.problems.push(unbound(ctx, join, where, label, 'tie' in found ? [instances[found.tie[0]], instances[found.tie[1]]] : null));
    return null;
  };
  const base = { input: k, screw: false, order: 0, sub: 0, stackScrew: null, blind: false, hinge: null, ...(input.short ? { short: input.short } : {}) } as const;
  if (input.result !== undefined) {
    const source = ctx.nodes.get(input.result);
    for (const unitInst of takeInstances(ctx, join, input.result, input, 'input', where, instances.flatMap(inst => inst.partsAfter))) {
      const target = bindAll(unitInst.partsAfter, `${source?.label ?? input.result} (${partsText(ctx.project, unitInst.origin)})`);
      if (!target) continue;
      const d = resolveDirection(ctx, join, input.how, unitInst.partsAfter, where, target.partsAfter, false, target.origin);
      const legs = input.how.kind === 'path' ? (relativeVia(input.how) ? pathLegs(ctx, join, input.how, where, unitInst.partsAfter, target.partsAfter, target.origin) : pathLegs(ctx, join, input.how, where)) : null;
      if(input.how.kind==='path'&&!legs) continue;
      const startLegs = input.how.kind==='path' ? (input.how.via ?? []).filter(p=>p&&typeof p==='object'&&!Array.isArray(p)).length : 0;
      const rock = rockOf(input.how);
      const rocking = rock ? physicalRotation(ctx.project, ctx.graph, ctx.sample, rock, unitInst.partsAfter, join.id, ctx.problems) : null;
      if (rock && !rocking) continue;
      if (rock?.slideIn && !(legs ?? []).length && !(d && (literalOf(input.how.distance) ?? 0) > 0)) { ctx.problems.push({ code: 'BAD_DIRECTION', join: join.id, sample, message: `${where}: a unit levelled before it slides in needs an approach to level at: a path, or a direction and distance` }); continue; }
      const hinge = rocking && rock ? { axis: rocking.axis, origin: rocking.pivot, angle: rock.angle, through: [rocking.part] } : resolveHinge(ctx, join, input.how, unitInst.partsAfter, where);
      if(startLegs&&hinge) { ctx.problems.push({code:'BAD_DIRECTION',join:join.id,message:`${where}: pickup waypoints need an ordinary unit path, without open or rock`}); continue; }
      for (const p of unitInst.origin) warnLeadingSide(ctx, join, sample, where, p, legs ? legs[legs.length - 1] : d, target.partsAfter);
      bucket.get(target.id)?.push({ ...base, blind: !!input.blind, kind: 'unit', occ: [...unitInst.partsAfter], dir: d, distance: literalOf(input.how.distance) ?? 0, legs: legs ?? [], ...(startLegs?{startLegs}:{}), unit: unitInst.id, authoredDistance: input.how.distance !== undefined, hinge,
        ...(rocking && rock ? { rocking: true as const, ...(rock.coupled ? { coupled: rock.coupled } : {}), ...(rock.slideIn ? { slideIn: true as const } : {}) } : {}) });
    }
  } else if (input.part) {
    if((input.how.via??[]).some(p=>p&&typeof p==='object'&&!Array.isArray(p))) { ctx.problems.push({code:'BAD_DIRECTION',join:join.id,message:`${where}: pickup waypoints need a prepared result input`}); return; }
    const matched = selectorParts(ctx, join, input.part, where);
    const sided = input.part.side ? onSide(ctx, join, instances, input.part.side, matched, where) : null;
    const ids = sided ? [...sided.keys()] : matched;
    claim(ctx, join, ids, 'input', where);
    const relative = isRelative(input.how.dir);
    const d = relative ? null : resolveDirection(ctx, join, input.how, ids, where);
    const perArrival = input.how.kind === 'path' && relativeVia(input.how);
    const legs = input.how.kind === 'path' && !perArrival ? pathLegs(ctx, join, input.how, where) : null;
    for (const id of ids) {
      if (!screwDirected(ctx, join, input, where, id)) continue;
      const target = bindAll([id], occName(ctx.project, id), sided?.get(id));
      if (!target) continue;
      const threadSelector = input.threadedOnto ?? input.threadedInto;
      const thread = threadSelector ? declaredThread(ctx, join, input, where, id, target) : null;
      if (thread === 'no direction') continue;
      const declaredMate = thread?.mate, declaredAxis = thread?.axis;
      const written = threadSelector && !declaredMate && input.how.kind === 'screw' && input.how.dir !== undefined && input.how.dir !== 'head' ? resolveDirection(ctx, join, { ...input.how, kind: 'place' }, [id], where, target.partsAfter, false, target.origin) : null;
      const threadedOn = input.how.kind === 'screw' && (!headSide(ctx.seat(id)) || declaredMate) ? (declaredMate && input.threadedInto ? headSide(ctx.seat(id)) : input.how.dir === undefined ? ctx.seat(id)?.fastener?.axis ?? null : resolveDirection(ctx, join, { ...input.how, kind: 'place' }, [id], where, target.partsAfter, false, target.origin)) : null;
      const axisOf = declaredAxis ?? ctx.seat(id)?.fastener?.axis;
      lintScrewAxis(ctx, join, where, id, threadedOn, axisOf);
      const head = headSide(ctx.seat(id)) ?? threadedOn;
      const dir = input.how.kind === 'screw' ? written ?? head : relative ? resolveDirection(ctx, join, input.how, [id], where, target.partsAfter, true, target.origin) : d;
      const own = perArrival ? pathLegs(ctx, join, input.how, where, [id], target.partsAfter, target.origin) : legs;
      if (perArrival && !own) continue;
      const lastLeg = own?.[own.length - 1];
      const across = input.how.kind === 'path' && !!head && !!lastLeg && angleDeg(lastLeg, head) > FASTENER_AXIS_TOL_DEG;
      if (across && head && lastLeg) lintPathAcross(ctx, join, where, id, lastLeg, head);
      if (input.how.kind !== 'screw') warnLeadingSide(ctx, join, sample, where, id, input.how.kind === 'path' ? lastLeg : dir, target.partsAfter);
      const screwed = !!head && !across;
      const rock = rockOf(input.how);
      if (rock && screwed) {
        ctx.problems.push({ code: 'ROCK_FASTENER', join: join.id, sample, message: `${where}: rock cannot install a headed fastener without its axial drive`, alternatives: ['use a screw input, or align clear before its axial drive'] });
        continue;
      }
      const rocking = rock ? physicalRotation(ctx.project, ctx.graph, ctx.sample, rock, [id], join.id, ctx.problems) : null;
      if (rock && !rocking) continue;
      const alignment=input.how.align?physicalRotation(ctx.project,ctx.graph,ctx.sample,input.how.align,[id],join.id,ctx.problems):null;
      if(input.how.align&&!alignment) continue;
      if(alignment&&input.how.kind==='path') {
        const axis=head??parseDirection(input.how.dir);
        if(!axis||!lastLeg||angleDeg(lastLeg,axis)>FASTENER_AXIS_TOL_DEG) {
          ctx.problems.push({code:'ALIGNMENT_OFF_AXIS',join:join.id,sample,message:`${occName(ctx.project,id)}: an alignment path needs its authored seat axis in how.dir and a final leg along that axis`});
          continue;
        }
      }
      if (input.held && !head) ctx.problems.push(notHeld(ctx, join, where, id));
      const cargo = preinstalled(ctx, join, input.part, id, `${where}.part`, 'input');
      bucket.get(target.id)?.push({ ...base, kind: input.how.kind, occ: [id, ...cargo], dir, distance: literalOf(input.how.distance) ?? 0, legs: own ?? [], screw: screwed && (!input.held || input.held === 'threaded'), ...(declaredMate && declaredAxis ? { threadedOnto: declaredMate, threadAxis: declaredAxis } : {}), unit: null, blind: !!input.blind, authoredDistance: input.how.distance !== undefined, ...(input.held && head ? { held: true as const } : {}),
        ...(rocking && rock ? { rocking: true as const, ...(rock.coupled ? { coupled: rock.coupled } : {}), ...(rock.slideIn ? { slideIn: true as const } : {}), hinge: { axis: rocking.axis, origin: rocking.pivot, angle: rock.angle, through: [id] } } : {}),
        ...(alignment&&input.how.align?{alignment:true as const,hinge:{axis:alignment.axis,origin:alignment.pivot,angle:input.how.align.angle,through:[id]}}:{}) });
    }
    if (input.part.count !== undefined && ids.length && ids.length !== input.part.count) ctx.problems.push(countMismatch(ctx, join, where, input.part, ids.length));
  } else if (input.stack) {
    if(input.carrier||input.axis) {
      const carrierSelector=input.carrier??must(input.axis,'stack axis').through.part;
      const carriers=selectorParts(ctx,join,carrierSelector,where+'.carrier');
      const selectors=input.stack,entries=selectors.map((sel,i)=>selectorParts(ctx,join,sel,`${where}.stack[${i}]`));
      const pieces=[...new Set(entries.flat())];
      const screws=input.screw?selectorParts(ctx,join,input.screw,where+'.screw'):[];
      const present=carriers.filter(c=>instances.some(i=>i.partsAfter.includes(c)));
      const nearest=(p:string,among:readonly string[]):string[]=>{
        const sp=ctx.seat(p),ranked=among.map(c=>{ const sc=ctx.seat(c); return {id:c,d:sc&&sp?boxDistance(sc.box,sp.box):Infinity}; }).filter(r=>Number.isFinite(r.d)).sort((a,b)=>a.d-b.d);
        const best=ranked[0];
        return best?ranked.filter(r=>r.d-best.d<BIND_TIE_MM).map(r=>r.id):[];
      };
      const lines=new Map<string,StackLine>(),carrierOf=new Map<string,string>();
      const told=stackRefusals(ctx,join,input,where,{instances,carriers,pieces,screws,selectors,entries,lines,carrierOf,span:c=>span(c)});
      for(const carrier of present) {
        const datum=[...pieces,...screws].filter(p=>nearest(p,present).includes(carrier));
        const target=instances.find(i=>i.partsAfter.includes(carrier)),at=ctx.seat(carrier);
        if(!datum.length||!target||!at) continue;
        const direction=input.axis?parseDirection(input.axis.dir):isRelative(input.how.dir)?relativeDirection(ctx,input.how.dir,datum,target.partsAfter,[carrier]):parseDirection(input.how.dir);
        const before=ctx.problems.length;
        const physical=input.axis?physicalRotation(ctx.project,ctx.graph,ctx.sample,{axis:input.axis.dir,pivot:input.axis.through,angle:1},[carrier],join.id,ctx.problems):null;
        if(!direction||input.axis&&!physical) {
          const pivotWhy=ctx.problems.slice(before).map(p=>p.message.replace(`${join.id}: `,'')).join(', and ');
          ctx.problems.push(told.noAxis(carrier,input.axis?!direction?`axis.dir ${JSON.stringify(input.axis.dir)} is not a direction`:`the ${told.lineWords} does not resolve on it${pivotWhy?`: ${pivotWhy}`:''}`:told.dirWhy(datum)));
          continue;
        }
        lines.set(carrier,{target,direction,physical,point:physical?physical.pivot:at.center,box:at.box});
      }
      const reach=(id:string,d:Vec3):[number,number]=>{ const b=ctx.seat(id)?.box; return b?extentAlong(b,unit(d)):[Infinity,-Infinity]; };
      const sits=(p:string,carrier:string,span:[number,number]):boolean=>{
        const l=lines.get(carrier),at=ctx.seat(p);
        if(!l||!at) return false;
        const across=axisPierces(at.box,l.point,l.direction,STACK_AXIS_TOL_MM)||!input.axis&&axisPierces(l.box,at.center,l.direction,STACK_AXIS_TOL_MM);
        const [p0,p1]=reach(p,l.direction);
        return across&&p1>=span[0]-STACK_AXIS_TOL_MM&&p0<=span[1]+STACK_AXIS_TOL_MM;
      };
      const unresolved=new Set<string>();
      const seat=(p:string,spanOf:(carrier:string)=>[number,number]):void=>{
        const on=[...lines.keys()].filter(c=>sits(p,c,spanOf(c)));
        if(!on.length) return;
        const near=nearest(p,on);
        if(near.length!==1) {
          unresolved.add(p);
          const ties=near.map(c=>`${occName(ctx.project,c)} at ${pointText(ctx.seat(c)?.center??[0,0,0])}`).join(', ');
          ctx.problems.push({code:'STACK_CARRIER_UNRESOLVED',join:join.id,sample,message:`${where}: ${occName(ctx.project,p)} needs one already present carrier: its line passes through ${near.length} carriers the ${told.lineWords} names, equally near it (within ${BIND_TIE_MM} mm): ${ties}`,alternatives:['narrow the carrier selector to one of them (in, parent or seatedIn)','join it in its own input']});
          return;
        }
        carrierOf.set(p,near[0] as string);
      };
      if(!present.length) for(const p of [...pieces,...screws]) { unresolved.add(p); ctx.problems.push(told.absent(p)); }
      const own=(carrier:string):[number,number]=>reach(carrier,lines.get(carrier)?.direction??[0,0,1]);
      for(const s of screws) if(!unresolved.has(s)) seat(s,own);
      const span=(carrier:string):[number,number]=>screws.filter(s=>carrierOf.get(s)===carrier).reduce<[number,number]>((acc,s)=>{ const [a,b]=reach(s,lines.get(carrier)?.direction??[0,0,1]); return [Math.min(acc[0],a),Math.max(acc[1],b)]; },own(carrier));
      for(const p of pieces) if(!unresolved.has(p)&&!screws.includes(p)) seat(p,span);
      const kept=entries.map((list,i)=>{
        const on=list.filter(p=>carrierOf.has(p)||unresolved.has(p)),side=selectors[i]?.side;
        if(list.length&&!on.length&&lines.size) ctx.problems.push({code:'STACK_OFF_AXIS',join:join.id,sample,...told.offAxis(i,list)});
        if(!side) return on;
        const sided=on.filter(p=>{ const target=lines.get(carrierOf.get(p)??'')?.target; return !!target&&onSideOf(ctx,join,target,side,p,`${where}.stack[${i}]`); });
        sideHits(ctx,join,`${where}.stack[${i}]`,on.length,sided.length);
        return sided;
      });
      const members=new Set([...kept.flat(),...screws.filter(s=>carrierOf.has(s)||unresolved.has(s))]);
      claim(ctx,join,[...pieces,...screws].filter(p=>members.has(p)),'input',where);
      lintStackHeads(ctx,join,where,pieces.filter(p=>members.has(p)&&!screws.includes(p)));
      for(const [carrier,l] of lines) {
        const target=l.target;
        const along=(p:string):number=>dot(ctx.seat(p)?.center??[0,0,0],l.direction);
        const placed=pieces.filter(p=>members.has(p)&&!screws.includes(p)&&carrierOf.get(p)===carrier).sort((a,b)=>along(a)-along(b));
        const terminal=screws.filter(p=>carrierOf.get(p)===carrier);
        if(!placed.length&&!terminal.length) continue;
        const entryOf=new Map<string,number>();
        if(!placed.some(p=>kept.filter(list=>list.includes(p)).length>1)) for(const p of placed) entryOf.set(p,kept.findIndex(list=>list.includes(p)));
        else {
          let at=0;
          for(const p of placed) {
            if(!kept[at]?.includes(p)) {
              const next=kept.findIndex((list,i)=>i>at&&list.includes(p));
              if(next<0) ctx.problems.push({code:'STACK_ORDER',join:join.id,sample,message:`${where}: along the axis of ${occName(ctx.project,carrier)} the pieces load ${placed.map(q=>occName(ctx.project,q)).join(' then ')}, not in the listed order`});
              at=next<0?kept.findIndex(list=>list.includes(p)):next;
            }
            entryOf.set(p,at);
          }
        }
        const ordered=[...placed.sort((a,b)=>(entryOf.get(a)??0)-(entryOf.get(b)??0)),...terminal];
        const direction=input.axis||!isRelative(input.how.dir)?l.direction:relativeDirection(ctx,input.how.dir,ordered,target.partsAfter,[carrier]);
        if(!direction) {
          ctx.problems.push(told.noAxis(carrier,told.dirWhy(ordered)));
          continue;
        }
        lintCarrierStack(ctx,join,where,carrier,placed,terminal,direction,!!l.physical);
        const distance=literalOf(input.how.distance)??0;
        ordered.forEach((p,n)=>bucket.get(target.id)?.push({...base,kind:terminal.includes(p)?'screw':'stack',occ:[p],dir:direction,distance:terminal.includes(p)?distance:distance-magazineLead(ctx,placed,p,direction,literalOf(input.how.spread)??STACK_SPREAD_MM,distance),legs:[],screw:terminal.includes(p),sub:n,unit:null,stackScrew:carrier,authoredDistance:input.how.distance!==undefined}));
      }
    } else {
    const selectors = input.stack;
    const screwSel = selectors[selectors.length - 1];
    if (!screwSel) return;
    const screws = selectorParts(ctx, join, screwSel, `${where}.stack[last]`);
    const pieces: string[] = [];
    selectors.slice(0, -1).forEach((sel, i) => pieces.push(...selectorParts(ctx, join, sel, `${where}.stack[${i}]`)));
    claim(ctx, join, [...screws, ...pieces], 'input', where);
    const byScrew = new Map<string, string[]>(screws.map(id => [id, []]));
    for (const id of screws) if (!headSide(ctx.seat(id))) {
      const screwAt = selectors.findIndex(sel => selectorParts(ctx, join, sel, where).some(p => !!headSide(ctx.seat(p))));
      const reordered = screwAt >= 0 ? [...selectors.filter((_, i) => i !== screwAt), selectors[screwAt] as Selector] : null;
      ctx.problems.push({
        code: 'NOT_A_FASTENER', join: join.id, sample, message: `${where}: the last stack entry is the screw, and ${occName(ctx.project, id)} has no fastener axis and head side`,
        ...(reordered ? { alternatives: [`stack: ${JSON.stringify(reordered)} (pieces in loading order, the screw last)`] } : {}),
      });
    }
    for (const id of pieces) {
      const at = ctx.seat(id);
      if (!at) continue;
      let best: string | null = null, bestOff = Infinity;
      for (const screw of screws) {
        const s = ctx.seat(screw);
        if (!s?.fastener) continue;
        const pierced = axisPierces(at.box, s.center, s.fastener.axis, STACK_AXIS_TOL_MM);
        const off = pierced ? 0 : len(cross(sub(at.center, s.center), s.fastener.axis));
        if (off < bestOff) { bestOff = off; best = screw; }
      }
      if (!best || bestOff > STACK_AXIS_TOL_MM) ctx.problems.push({ code: 'STACK_OFF_AXIS', join: join.id, sample, ...(best ? { warning: true } : {}), message: `${where}: ${occName(ctx.project, id)} is ${Number.isFinite(bestOff) ? bestOff.toFixed(1) + ' mm' : 'far'} off the axis of the nearest stack screw${best ? ': it loads with that screw\'s stack as written' : ', so it is not on this stack'}`, alternatives: ['join it in its own input', 'check the stack screw selector'] });
      if (best) byScrew.get(best)?.push(id);
    }
    for (const screw of screws) {
      const s = ctx.project.occ.get(screw);
      const head = headSide(ctx.seat(screw));
      if (!s || !head) continue;
      const mine = (byScrew.get(screw) ?? []).sort((a, b) => dot(ctx.seat(a)?.center ?? [0, 0, 0], head) - dot(ctx.seat(b)?.center ?? [0, 0, 0], head));
      lintListedOrder(ctx, join, where, selectors, s.name, mine);
      const target = bindAll([screw, ...mine], `the stack of ${s.name}`);
      if (!target) continue;
      const list = bucket.get(target.id);
      mine.forEach((id, n) => list?.push({ ...base, kind: 'stack', occ: [id], dir: head, distance: literalOf(input.how.distance) ?? 0, legs: [], sub: n, unit: null, stackScrew: screw, authoredDistance: input.how.distance !== undefined }));
      list?.push({ ...base, kind: 'screw', occ: [screw], dir: head, distance: literalOf(input.how.distance) ?? 0, legs: [], screw: true, sub: mine.length, unit: null, stackScrew: screw, authoredDistance: input.how.distance !== undefined });
    }
    }
  }
  for (const inst of instances) {
    const list = bucket.get(inst.id) ?? [];
    if (!list.length) continue;
    if (input.together) {
      const windows: number[] = [], copies = new Map<string, number>();
      for (const a of list) {
        const part = a.occ.map(id => ctx.project.occ.get(id)?.geomId ?? id).sort().join('+');
        const n = copies.get(part) ?? 0;
        copies.set(part, n + 1);
        while (windows.length <= n) windows.push(bump(inst, 1));
        a.order = windows[n] ?? 0;
        inst.arrivals.push(a);
      }
    } else if (input.stack) {
      const windows = new Map<string, number>();
      for (const a of list) {
        const screw = a.stackScrew ?? '';
        if (!windows.has(screw)) windows.set(screw, bump(inst, 1));
        a.order = windows.get(screw) ?? 0;
        inst.arrivals.push(a);
      }
    } else {
      for (const a of list) { a.order = bump(inst, 1); inst.arrivals.push(a); }
    }
  }
}

function describeInstance(ctx: Ctx, inst: Instance | undefined): string {
  if (!inst) return 'an instance';
  const first = inst.origin[0];
  const occ = first ? ctx.project.occ.get(first) : undefined;
  return occ ? `${occ.name} in ${occ.path.slice(-2, -1)[0] ?? ''} (${occ.occId})` : inst.id;
}

export function looseInstanceProblems(model: Pick<GraphModel, 'graph' | 'samples' | 'walk' | 'project'>): Problem[] {
  const rest = restJoinOf(model.graph)?.id ?? 'rest';
  const loose = new Map<string, { join: string; instance: string; origin: string[]; samples: string[] }>();
  for (const l of looseInstances(model)) {
    const key = `${l.join}|${l.instance}`, known = loose.get(key);
    if (known) known.samples.push(l.sample.label);
    else loose.set(key, { join: l.join, instance: l.instance, origin: l.origin, samples: [l.sample.label] });
  }
  return [...loose.values()].map(l => ({
    code: 'REVERSE_AUTHORING_REQUIRED', join: l.join, sample: l.samples.join(', '), subject: l.instance,
    message: `${l.join}: instance ${l.instance} (${partsText(model.project, l.origin)}) is built from loose parts that never come off the assembled machine at ${l.samples.join(', ')}: no join installs it back into the rest of the machine (${rest})`,
    alternatives: [
      `install every instance of it: take {"result": "${l.join}"} without count, in or origin, or install the others in joins of their own`,
      `or take it off the rest: base the first join of its chain on {"result": "${rest}"}`,
    ],
  }));
}

export function forwardMemberIdentities(model: Pick<GraphModel, 'graph' | 'samples' | 'walk' | 'project'>): ForwardIdentity[] {
  const givens = model.graph.joins.filter(j => j.verb === 'given' && !!j.parts?.length);
  const held = model.samples.flatMap(sm => givens.flatMap(join => {
    const node = sm.nodes.get(join.id);
    return node?.exists ? [...new Set(node.instances.flatMap(i => i.origin))].sort().map(p => ({ identity: `given|${sm.sample.key}|${join.id}|part:${p}`, join: join.id, what: `${partsText(model.project, [p])} held by ${join.id} at ${sm.sample.label}` })) : [];
  }));
  return [...held, ...looseInstances(model).flatMap(l => {
    const at = `${l.sample.key}|${l.instance}`, where = `${l.instance} at ${l.sample.label}`;
    return [
      { identity: `loose|${at}`, join: l.join, subject: l.instance, what: `the loose instance ${where}` },
      ...l.joins.map(j => ({ identity: `loose|${at}|join:${j}`, join: l.join, subject: l.instance, what: `the join ${j} working the loose instance ${where}` })),
      ...l.parts.map(p => ({ identity: `loose|${at}|part:${p}`, join: l.join, subject: l.instance, what: `${partsText(model.project, [p])} in the loose instance ${where}` })),
    ];
  })];
}

function looseInstances(model: Pick<GraphModel, 'graph' | 'samples' | 'walk' | 'project'>): { sample: Sample; join: string; instance: string; origin: string[]; joins: string[]; parts: string[] }[] {
  const graph = model.graph;
  const rests = new Set([...graph.joins.filter(isRest).map(j => j.id), ...(restJoinOf(graph) ? [restJoinOf(graph)?.id as string] : [])]);
  const units = new Set(graph.joins.filter(buildsUnit).map(j => j.id));
  const order = [...model.walk, ...graph.joins.map(j => j.id).filter(id => !model.walk.includes(id))];
  const startOf = (instance: string): string => instance.slice(0, instance.lastIndexOf('#'));
  const out: { sample: Sample; join: string; instance: string; origin: string[]; joins: string[]; parts: string[] }[] = [];
  for (const sm of model.samples) {
    const connected = (instance: string): boolean => {
      for (let at: string | undefined = instance, seen = new Set<string>(); at && !seen.has(at); at = sm.installedInto.get(at)?.into) {
        if (rests.has(startOf(at))) return true;
        seen.add(at);
      }
      return false;
    };
    const last = new Map<string, { join: string; origin: string[]; joins: string[]; parts: Set<string> }>();
    for (const id of order) {
      if (!units.has(id)) continue;
      const node = sm.nodes.get(id);
      if (!node?.exists) continue;
      for (const inst of node.instances) {
        const held = last.get(inst.id) ?? { join: id, origin: inst.origin, joins: [], parts: new Set<string>() };
        held.join = id;
        held.origin = inst.origin;
        held.joins.push(id);
        for (const p of [...inst.origin, ...inst.partsAfter]) held.parts.add(p);
        last.set(inst.id, held);
      }
    }
    for (const [instance, at] of last) if (!connected(instance)) out.push({ sample: sm.sample, join: at.join, instance, origin: at.origin, joins: at.joins, parts: [...at.parts].sort() });
  }
  return out;
}

function presentationReferenceProblems(graph: Graph): Problem[] {
  const byId = new Set(graph.joins.map(j => j.id));
  const problems: Problem[] = [];
  for (const ref of presentationReferences(graph)) {
    if (ref.from.endsWith('.camera.orientationLink')) continue;
    if (!byId.has(ref.join)) problems.push({ code: 'UNKNOWN_RESULT', join: ref.join, message: `${ref.from} refers to ${ref.join}, which is not a join`, alternatives: graph.joins.slice(-6).map(j => j.id) });
  }
  return problems;
}

export function structure(written: Graph): { uses: Map<string, Use[]>; walk: string[]; chainStart: Map<string, string>; branchParent: Map<string, string>; chapterOf: Map<string, string | null>; problems: Problem[] } {
  const graph = withRest(written);
  const own = structureMechanics(graph);
  return { ...own, problems: [...presentationReferenceProblems(graph), ...own.problems] };
}

function structureMechanics(graph: Graph): { uses: Map<string, Use[]>; walk: string[]; chainStart: Map<string, string>; branchParent: Map<string, string>; chapterOf: Map<string, string | null>; problems: Problem[] } {
  const problems: Problem[] = [];
  const byId = new Map(graph.joins.map(j => [j.id, j]));
  const uses = new Map<string, Use[]>();
  for (const join of graph.joins) for (const use of resultUses(join)) {
    if (!byId.has(use.result)) {
      problems.push({ code: 'UNKNOWN_RESULT', join: join.id, message: `${join.id} uses the result of ${use.result}, which is not a join`, alternatives: graph.joins.slice(-6).map(j => j.id) });
      continue;
    }
    if (use.result === join.id) { problems.push({ code: 'CYCLE', join: join.id, message: `${join.id} cannot use its own result` }); continue; }
    if (borrowsScene(byId.get(use.result), byId) && !(join.verb === 'actuate' && use.role === 'base')) { problems.push({ code: 'INSPECTION_HAS_NO_RESULT', join: join.id, message: benchInspection(byId.get(use.result)) ? `${use.result} is an inspection on the bench (shown, never built), so ${join.id} cannot continue or install it` : `${use.result} moves parts of a scene on the bench (shown, never built), so ${join.id} cannot continue or install it: only a further actuate continues it`, alternatives: ['name the parts again in the join that builds them', `to work on a unit in its chain, move ${use.result} after the join whose unit it works on (it takes base: {result: <that join>}), then ${join.id} continues it`] }); continue; }
    const list = uses.get(use.result) ?? [];
    const unfiltered = list.find(prior => prior.join !== join.id);
    const priorJoin = unfiltered ? byId.get(unfiltered.join) : undefined;
    const priorChose = priorJoin ? resultUses(priorJoin).some(u => u.result === use.result && u.choice) : false;
    if (unfiltered && !use.choice && !priorChose) {
      problems.push({ code: 'RESULT_CONSUMED', join: join.id, message: `the result of ${use.result} is already ${unfiltered.role === 'base' ? 'continued' : 'used'} by ${unfiltered.join}, and each unit is used once`, alternatives: [`use the result of ${tipOf(uses, use.result)} (the current end of that branch)`, 'take whole instances of it with count or in'] });
      continue;
    }
    list.push({ join: join.id, role: use.role, index: use.index });
    uses.set(use.result, list);
  }
  for (const join of graph.joins) for (const id of Object.keys(join.sets ?? {})) {
    if (byId.get(id)?.verb !== 'smart') problems.push({ code: 'UNKNOWN_SMART', join: join.id, message: `${join.id} sets the state of ${id}, which is not a smart object of the graph`, alternatives: graph.joins.filter(j => j.verb === 'smart').map(j => j.id).slice(0, 6) });
  }
  const state = new Map<string, number>();
  const contextDeps=(j:Join):string[]=>(j.context?.participants??[]).flatMap(p=>'result'in p.source?[p.source.result]:[]);
  for(const j of graph.joins)for(const id of contextDeps(j)){
    if(!byId.has(id))problems.push({code:'UNKNOWN_RESULT',join:j.id,message:`${j.id} borrows unknown context result ${id}`});
    if(id===j.id)problems.push({code:'CYCLE',join:j.id,message:`${j.id} cannot borrow itself as context`});
  }
  const deps = (j: Join): string[] => [...resultUses(j).map(u => u.result),...contextDeps(j)].filter(id => byId.has(id) && id !== j.id);
  const cyc = (id: string, trail: string[]): boolean => {
    const s = state.get(id);
    if (s === 1) { problems.push({ code: 'CYCLE', join: id, message: `the joins ${[...trail, id].join(' -> ')} form a cycle: a result cannot be built from itself` }); return true; }
    if (s === 2) return false;
    state.set(id, 1);
    const j = byId.get(id);
    if (j) for (const dep of deps(j)) if (cyc(dep, [...trail, id])) { state.set(id, 2); return true; }
    state.set(id, 2);
    return false;
  };
  for (const j of graph.joins) cyc(j.id, []);
  const chainStart = new Map<string, string>();
  const branchParent = new Map<string, string>();
  if (problems.some(p => p.code === 'CYCLE')) return { uses, walk: [], chainStart, branchParent, chapterOf: new Map(), problems };
  const startOf = (id: string, seen = new Set<string>()): string => {
    const known = chainStart.get(id);
    if (known) return known;
    const j = byId.get(id);
    const cont = j ? continues(j) : null;
    const start = cont && byId.has(cont) && !seen.has(id) ? startOf(cont, new Set([...seen, id])) : id;
    chainStart.set(id, start);
    return start;
  };
  for (const j of graph.joins) startOf(j.id);
  for (const j of graph.joins) for (const use of resultUses(j)) {
    if (!byId.has(use.result)) continue;
    if (use.role === 'input') branchParent.set(startOf(use.result), startOf(j.id));
  }

  const index = new Map(graph.joins.map((j, i) => [j.id, i]));
  const stepJoin = (id: string): boolean => { const j = byId.get(id); return !!j && j.verb !== 'given' && j.verb !== 'reference' && j.verb !== 'smart'; };
  const chapterOf = new Map<string, string | null>();
  const chapterFrom = (id: string): string | null => {
    if (chapterOf.has(id)) return chapterOf.get(id) ?? null;
    const j = byId.get(id);
    const cont = j ? continues(j) : null;
    const chapter = j?.chapter ?? (cont && byId.has(cont) ? chapterFrom(cont) : null);
    chapterOf.set(id, chapter);
    return chapter;
  };
  for (const j of graph.joins) chapterFrom(j.id);
  const keyOf = (id: string): string => chapterOf.get(id) ?? '\u0000' + startOf(id);
  const chapterName = (id: string): string => chapterOf.get(id) ? `the chapter "${chapterOf.get(id)}"` : `the unnamed chapter of the branch ${startOf(id)}`;

  const firstStep = new Map<string, number>(), firstAny = new Map<string, number>();
  graph.joins.forEach((j, i) => {
    const key = keyOf(j.id);
    if (!firstAny.has(key)) firstAny.set(key, i);
    if (stepJoin(j.id) && !firstStep.has(key)) firstStep.set(key, i);
  });
  const authored = graph.presentation?.chapterOrder ?? [];
  const writeRank = (key: string): number => authored.includes(key) ? authored.indexOf(key) - authored.length - graph.joins.length * 2 : firstStep.get(key) ?? graph.joins.length + (firstAny.get(key) ?? 0);
  const keys = [...firstAny.keys()].sort((a, b) => writeRank(a) - writeRank(b));
  const feeds = new Map<string, Set<string>>();
  for (const j of graph.joins) if (stepJoin(j.id)) for (const dep of deps(j)) {
    const from = keyOf(dep), to = keyOf(j.id);
    if (!stepJoin(dep) || from === to) continue;
    const set = feeds.get(from) ?? new Set<string>();
    set.add(to);
    feeds.set(from, set);
  }
  const waiting = new Map(keys.map(k => [k, 0]));
  for (const tos of feeds.values()) for (const to of tos) waiting.set(to, (waiting.get(to) ?? 0) + 1);
  const chapterOrder: string[] = [];
  const left = new Set(keys);
  while (left.size) {
    const next = keys.find(k => left.has(k) && waiting.get(k) === 0) ?? keys.find(k => left.has(k));
    if (next === undefined) break;
    left.delete(next);
    chapterOrder.push(next);
    for (const to of feeds.get(next) ?? []) waiting.set(to, (waiting.get(to) ?? 0) - 1);
  }
  const rank = new Map(chapterOrder.map((k, i) => [k, i]));
  for (const j of graph.joins) if (stepJoin(j.id)) for (const dep of deps(j)) {
    if (!stepJoin(dep) || (rank.get(keyOf(dep)) ?? 0) <= (rank.get(keyOf(j.id)) ?? 0)) continue;
    problems.push({ code: 'CHAPTER_ORDER', join: j.id, message: `${j.id} is in ${chapterName(j.id)} and uses the result of ${dep}, in ${chapterName(dep)}, which also takes from ${chapterName(j.id)}: each chapter is walked whole before the next, so one of the two has to move`, alternatives: [`put ${dep} in ${chapterName(j.id)}`, `put ${j.id} in ${chapterName(dep)}`] });
  }

  const nextInChain = (id: string): string | null => {
    for (const use of uses.get(id) ?? []) {
      const j = byId.get(use.join);
      if (use.role === 'base' && j && continues(j) === id) return use.join;
    }
    return null;
  };
  const segStart = new Map<string, string>();
  const segOf = (id: string): string => {
    const known = segStart.get(id);
    if (known) return known;
    const j = byId.get(id);
    const cont = j ? continues(j) : null;
    const start = cont && byId.has(cont) && keyOf(cont) === keyOf(id) && nextInChain(cont) === id ? segOf(cont) : id;
    segStart.set(id, start);
    return start;
  };
  const segment = (start: string): string[] => {
    const out = [start];
    for (let next = nextInChain(start); next && !out.includes(next) && keyOf(next) === keyOf(start); next = nextInChain(next)) out.push(next);
    return out;
  };
  const firstWrite = (start: string): number => Math.min(...segment(start).map(id => index.get(id) ?? 0));

  const after = new Map<string, string>();
  const stepAfter = new Map<string, string>();
  for (const j of graph.joins) {
    const hint = j.walk;
    if (!hint || hint === 'early') continue;
    if (hint.scope === 'step') {
      if (!byId.has(hint.after)) problems.push({ code: 'UNKNOWN_RESULT', join: j.id, message: `${j.id} is walked after ${hint.after}, which is not a join` });
      else if (!stepJoin(j.id) || !stepJoin(hint.after) || keyOf(hint.after) !== keyOf(j.id)) problems.push({ code: 'WALK_HINT', join: j.id, message: `step order names two played steps in the same chapter: ${j.id} after ${hint.after}` });
      else stepAfter.set(j.id, hint.after);
      continue;
    }
    const seg = segOf(j.id);
    if (seg !== j.id) { problems.push({ code: 'WALK_HINT', join: j.id, message: `walk orders a branch, and ${j.id} is inside the branch that starts at ${seg}: its place in that branch is its base`, alternatives: [`put walk: {after: "${hint.after}"} on ${seg}`, `remove the walk hint of ${j.id} and move it after the join of the branch it follows`] }); continue; }
    if (!byId.has(hint.after)) { problems.push({ code: 'UNKNOWN_RESULT', join: j.id, message: `${j.id} is walked after ${hint.after}, which is not a join`, alternatives: graph.joins.slice(-6).map(x => x.id) }); continue; }
    if (keyOf(hint.after) !== keyOf(j.id)) { problems.push({ code: 'WALK_HINT', join: j.id, message: `${j.id} is in ${chapterName(j.id)} and ${hint.after} in ${chapterName(hint.after)}: chapters are walked in their order, so walk.after orders branches within one chapter`, alternatives: [`name a join of ${chapterName(j.id)}`, 'remove the walk hint'] }); continue; }
    if (segOf(hint.after) === seg) { problems.push({ code: 'WALK_HINT', join: j.id, message: `${hint.after} is in ${j.id}'s own branch`, alternatives: ['name a join of another branch in this chapter'] }); continue; }
    after.set(seg, segOf(hint.after));
  }
  const circle = new Set<string>();
  for (const seg of after.keys()) {
    const trail = [seg];
    for (let cur = after.get(seg); cur; cur = after.get(cur)) {
      if (cur === seg) { circle.add(seg); problems.push({ code: 'WALK_HINT', join: seg, message: `the walk hints ${[...trail, seg].join(' after ')} go round in a circle, so these branches are walked in write order`, alternatives: [`remove the walk hint of ${seg}`] }); break; }
      if (trail.includes(cur)) break;
      trail.push(cur);
    }
  }
  for (const seg of circle) after.delete(seg);
  const followers = new Map<string, string[]>();
  for (const [seg, target] of after) followers.set(target, [...(followers.get(target) ?? []), seg]);
  for (const list of followers.values()) list.sort((a, b) => firstWrite(a) - firstWrite(b));

  const walk: string[] = [];
  const pushed = new Set<string>(), active = new Set<string>();
  const walked = new Set<string>(), walking = new Set<string>();
  const place = (id: string): void => {
    if (pushed.has(id) || active.has(id)) return;
    const j = byId.get(id);
    if (!j) return;
    active.add(id);
    for (const dep of deps(j)) {
      if (!pushed.has(dep) && stepJoin(dep) && keyOf(dep) === keyOf(id)) branch(segOf(dep));
      if (!pushed.has(dep)) place(dep);
    }
    active.delete(id);
    if (deps(j).every(dep => pushed.has(dep))) { walk.push(id); pushed.add(id); }
  };
  const branch = (seg: string): void => {
    if (walked.has(seg) || walking.has(seg)) return;
    walking.add(seg);
    const members = segment(seg);
    for (const m of members) for (const dep of deps(byId.get(m) as Join)) {
      const s = segOf(dep);
      if (s !== seg && keyOf(dep) === keyOf(seg) && byId.get(s)?.walk === 'early') branch(s);
    }
    for (const m of members) place(m);
    walking.delete(seg);
    walked.add(seg);
    for (const f of followers.get(seg) ?? []) branch(f);
  };
  const branches = new Map<string, string[]>();
  for (const j of graph.joins) {
    if (segOf(j.id) !== j.id || after.has(j.id)) continue;
    branches.set(keyOf(j.id), [...(branches.get(keyOf(j.id)) ?? []), j.id]);
  }
  for (const key of chapterOrder) for (const seg of (branches.get(key) ?? []).sort((a, b) => firstWrite(a) - firstWrite(b))) branch(seg);
  for (let round = 0; walk.length < graph.joins.length && round <= graph.joins.length; round++) for (const j of graph.joins) place(j.id);
  for (const key of new Set([...stepAfter.keys()].map(keyOf))) {
    const positions = walk.flatMap((id, i) => keyOf(id) === key ? [i] : []);
    const ids = positions.map(i => walk[i] as string), local = new Set(ids);
    const outgoing = new Map(ids.map(id => [id, new Set<string>()]));
    const waiting = new Map(ids.map(id => [id, 0]));
    const edge = (from: string, to: string): void => {
      if (!local.has(from) || !local.has(to) || outgoing.get(from)?.has(to)) return;
      outgoing.get(from)?.add(to); waiting.set(to, (waiting.get(to) ?? 0) + 1);
    };
    for (const id of ids) for (const dep of deps(byId.get(id) as Join)) edge(dep, id);
    for (const [id, target] of stepAfter) edge(target, id);
    for (const [seg, target] of after) edge(segment(target).at(-1) as string, seg);
    const ordered: string[] = [], placed = new Set<string>();
    while (ordered.length < ids.length) {
      const id = ids.find(id => !placed.has(id) && waiting.get(id) === 0);
      if (!id) break;
      ordered.push(id); placed.add(id);
      for (const to of outgoing.get(id) ?? []) waiting.set(to, (waiting.get(to) ?? 0) - 1);
    }
    if (ordered.length !== ids.length) {
      const hint = [...stepAfter].find(([id]) => local.has(id) && !placed.has(id));
      problems.push({ code: 'WALK_HINT', ...(hint ? { join: hint[0] } : {}), message: `step order conflicts with a physical dependency or another teaching hint in ${chapterName(ids[0] as string)}; unfinished steps: ${ids.filter(id => !placed.has(id)).slice(0,6).join(', ')}` });
    } else positions.forEach((at, i) => { walk[at] = ordered[i] as string; });
  }
  return { uses, walk, chainStart, branchParent, chapterOf, problems };
}

function tipOf(uses: Map<string, Use[]>, id: string): string {
  let cur = id;
  const seen = new Set<string>();
  for (;;) {
    const next = (uses.get(cur) ?? []).find(u => u.role === 'base');
    if (!next || seen.has(next.join)) return cur;
    seen.add(cur);
    cur = next.join;
  }
}

export function physicalRotation(project:Project, graph:Graph, sample:Sample, frame:WorkingFrame, members:readonly string[], join:string, problems:Problem[]):(FrameRotation&{axis:Vec3})|null {
  const parts=resolveSelector(project,graph,sample,frame.pivot.part).filter(p=>members.includes(p));
  const part=parts[0], seat=part?sample.seat(part):undefined;
  const localAxis=typeof frame.axis==='string'&&frame.axis.startsWith('part:')?parseDirection(frame.axis.slice(5)):null;
  const axis=typeof frame.axis==='string'&&frame.axis.startsWith('part:')?(localAxis&&seat?unit(transformDir(seat.world,localAxis)):null):parseDirection(frame.axis);
  if(!axis||parts.length!==1||!seat) {
    problems.push({code:'PIVOT_UNRESOLVED',join,sample:sample.label,message:`${join}: the physical pivot must name one participating CAD part and a valid rotation axis: a world axis such as "+z", an [x, y, z] vector, or "part:-z" in the pivot part's own CAD frame`});
    return null;
  }
  const bounds=seat.local??transformBox(invertRigid(seat.world),seat.box);
  const local:Vec3=frame.pivot.at
    ? frame.pivot.at.map((fraction,i)=>numAt(bounds.min,i)+fraction*(numAt(bounds.max,i)-numAt(bounds.min,i))) as Vec3
    : frame.pivot.point;
  const pivot=transformPoint(seat.world,local);
  const tolerance=0.2;
  if(pivot.some((v,i)=>v<numAt(seat.box.min,i)-tolerance||v>numAt(seat.box.max,i)+tolerance)) {
    const outside=Math.max(...pivot.map((v,i)=>Math.max((seat.box.min[i]??v)-v,v-(seat.box.max[i]??v),0)));
    const centre=bounds.min.map((v,i)=>(v+(bounds.max[i]??v))/2) as Vec3;
    const written=frame.pivot.at?`at ${JSON.stringify(frame.pivot.at)} (fractions of its own bounds)`:`point ${JSON.stringify(frame.pivot.point)} (mm in its own CAD frame)`;
    problems.push({code:'PIVOT_OFF_PART',join,sample:sample.label,warning:true,message:`${join}: the pivot is outside ${project.occ.get(part as string)?.name??part}: ${written} lands at ${pointText(pivot)}, ${mm(outside)} mm outside it. Its own bounds run ${pointText(bounds.min)}..${pointText(bounds.max)}, so its centre is at: [0.5, 0.5, 0.5] or point: [${centre.map(mm).join(', ')}]`});
  }
  return {matrix:turnMatrix(axis,pivot,frame.angle*Math.PI/180),pivot,part:part as string,local,axis};
}

function batchSegments(project: Project, graph: Graph, models: readonly SampleModel[]): { segmentOf: SegmentOf; problems: Problem[] } {
  const hardware = hardwareOf(project), joins = new Map(graph.joins.map(j => [j.id, j]));
  const kinds = new Map<string, string>(), plays = new Map<string, Set<SampleModel>>();
  for (const sm of models) for (const [id, node] of sm.nodes) for (const inst of node.instances) for (const a of inst.arrivals) {
    const key = `${id}|${a.input}`;
    const kind = joins.get(id)?.inputs?.[a.input]?.how.kind === 'stack' ? 'stack' : a.kind !== 'unit' && !stateMove(a) && a.occ.every(p => hardware.has(p)) ? 'loose' : 'part';
    const known = kinds.get(key);
    kinds.set(key, known === undefined || known === kind ? kind : known === 'stack' || kind === 'stack' ? 'stack' : 'part');
    const seen = plays.get(key) ?? new Set<SampleModel>();
    plays.set(key, seen.add(sm));
  }
  const segments = new Map<string, number>(), problems: Problem[] = [];
  for (const join of graph.joins) {
    const teaching = teachingOf(graph, join.id);
    if (!teaching || teaching.magazine === false) continue;
    teaching.batches.forEach((batch, k) => {
      const inputs = [...batch].sort((x, y) => x - y).filter(n => kinds.has(`${join.id}|${n}`));
      const kindOf = (n: number): string => kinds.get(`${join.id}|${n}`) as string;
      const runs = inputs.map((_n, i) => inputs.slice(1, i + 1).filter((m, j) => kindOf(m) !== kindOf(inputs[j] as number)).length);
      if (new Set(runs).size < 2 || teaching.concurrent?.some(group => group.includes(k))) return;
      const playing = new Set(inputs.flatMap(n => [...(plays.get(`${join.id}|${n}`) ?? [])]));
      const heads = new Set(inputs.filter((_n, i) => runs[i] === 0).flatMap(n => [...(plays.get(`${join.id}|${n}`) ?? [])]));
      const headless = [...playing].filter(sm => !heads.has(sm));
      if (headless.length) {
        const mixing = [...playing].filter(sm => { const own = inputs.filter(n => plays.get(`${join.id}|${n}`)?.has(sm)); return own.length > 1 && own.some(n => kindOf(n) === 'stack'); });
        if (mixing.length) problems.push({ code: 'BATCH_MIXES_MAGAZINE', join: join.id, message: `a teaching batch of ${join.id} puts a stack magazine with other inputs in ${mixing.map(sm => sm.sample.label).join(', ')}, and ${headless.map(sm => sm.sample.label).join(', ')} ${headless.length === 1 ? 'plays' : 'play'} it without its first inputs (${inputs.filter((_n, i) => runs[i] === 0).join(', ')}): the batch plays as one train, where the stack would be a step of its own`, alternatives: [`teach the stack in a batch of its own`, `teaching.magazine: false, so the batch plays its pieces as ordered slots`, `start the batch with inputs every configuration plays`] });
        return;
      }
      inputs.forEach((n, i) => segments.set(`${join.id}|${n}`, runs[i] as number));
    });
  }
  return { segmentOf: (join, input) => segments.get(`${join}|${input}`), problems };
}

const rockOf = (how: How): (WorkingFrame & Pick<Rock, 'coupled' | 'slideIn'>) | undefined => how.rock && typeof how.rock.angle === 'number' ? { ...how.rock, angle: how.rock.angle } : undefined;

export interface MechanicsModel {
  model: GraphModel
  structural: Problem[]
  expansion: Problem[]
}

export function buildMechanics(project: Project, authored: Graph, samples: readonly Sample[] = guideSamples(project, authored.covers)): MechanicsModel {
  const graph = resolveMechanics(authored).graph;
  const { uses, walk, chainStart, branchParent, chapterOf, problems: structural } = structureMechanics(graph);
  const problems: Problem[] = [];
  for (const join of graph.joins) if (join.verb === 'smart' && join.descriptor && !smartDescriptor(project, join.descriptor)) {
    problems.push({ code: 'UNKNOWN_SMART', join: join.id, message: `${join.id} declares a smart object of descriptor ${join.descriptor}, which the project's smart_objects.json does not register` });
  }
  for(const join of graph.joins)for(const [axis,marks]of Object.entries(join.context?.buildCells??{})){
    const declared=project.space.axes.find(a=>a.id===axis);
    if(!declared)problems.push({code:'CONTEXT_CELLS',join:join.id,message:`context names unknown matrix axis ${axis}`});
    else for(const code of Object.keys(marks))if(!declared.values.includes(code))problems.push({code:'CONTEXT_CELLS',join:join.id,message:`context names unknown matrix code ${axis}.${code}`});
  }
  const models: SampleModel[] = [];
  const steps: GuideStep[] = [];
  if (!structural.some(p => p.code === 'CYCLE')) {
    const lists = new Map<number, string[][]>(), same = (a: readonly string[], b: readonly string[]): boolean => a.length === b.length && a.every((p, i) => p === b[i]);
    const shared = (list: string[]): string[] => { let h = list.length; for (const p of list) for (let i = 0; i < p.length; i++) h = (h * 31 + p.charCodeAt(i)) | 0; const known = lists.get(h) ?? []; lists.set(h, known); return known.find(other => same(other, list)) ?? (known.push(Object.freeze(list) as string[]), list); };
    for (const sample of samples) { const m = expandSample(project, graph, sample, walk); for (const node of m.nodes.values()) for (const inst of node.instances) { inst.baseParts = shared(inst.baseParts); inst.partsAfter = shared(inst.partsAfter); } models.push(m); }
    oneMotionPerFamily(project, models);
    for (const m of models) m.frames = framesOf(m, project, graph);
    const base = { graph, project, walk, uses, chainStart, branchParent, chapterOf, problems, samples: models, steps };
    for (const m of models) m.copies = copiesOf(base, m);
    steps.push(...guideSteps(base, models));
    for (const m of models) m.states = stepStates(base, m, steps);
    const { segmentOf, problems: batchProblems } = batchSegments(project, graph, models);
    problems.push(...batchProblems);
    for (const m of models) {
      const threadsInto = (id: string): string[] => (project.connectionsOf.get(id) ?? []).flatMap(c => c.members.some(x => x.occId === id && x.role !== 'threaded-into') ? c.members.filter(x => x.role === 'threaded-into' && x.occId !== id).map(x => x.occId) : []);
      const run = () => sampleOperations({ walk, graph, nameOf: id => project.occ.get(id)?.name ?? id, partOf: id => project.occ.get(id)?.geomId ?? id, threadsInto, steps, states: m.states, segmentOf }, m);
      let r = run();
      const levels = [...m.frames.values()].filter(f => f.kind === 'bench').length;
      for (let pass = 0; pass <= levels && r.gaps.size; pass++) {
        for (const [rid, gap] of r.gaps) { const frame = m.frames.get(rid); if (frame) m.frames.set(rid, { ...frame, offset: add(frame.offset, gap) }); }
        r = run();
      }
      if (r.gaps.size) m.problems.push({ code: 'WAIT_UNRESOLVED', sample: m.sample.label, message: `${[...r.gaps.keys()].slice(0, 3).join(', ')} cannot be built where its installation begins: its bench work does not move with it` });
      m.operations = r.ops;
      m.initialPose = r.initial;
      m.posesAfter = r.after;
      m.posesBefore = r.before;
      m.problems.push(...r.problems);
      for(const [id,ops] of m.operations) for(const op of ops) {
        const arrival=m.nodes.get(id)?.instances.flatMap(i=>i.arrivals).find(a=>a.input===op.input&&a.order===op.order&&a.sub===op.sub&&a.occ[0]===op.movers[0]);
        if(op.copy||!arrival?.alignment||!op.hinge) continue;
        const phase=op.phases[0];
        if(!phase) continue;
        const clear=sub(phase.from.offset,op.frame);
        const moving=boxOfIds(p=>m.sample.seat(p),op.movers);
        const baseline=op.rotations?.get(op.movers[0]??'');
        const oriented=baseline?transformedBox(moving,baseline.matrix):moving;
        const swept=turnSweptBox(oriented,op.hinge.axis,op.hinge.origin,must(arrival.hinge,'hinge').angle);
        const placed={min:add(swept.min,clear),max:add(swept.max,clear)};
        const blockers=op.present.filter(p=>{
          const raw=m.sample.seat(p)?.box;
          if(!raw) return true;
          const rotation=op.rotations?.get(p),b=rotation?transformedBox(raw,rotation.matrix):raw,off=new Map(op.displaced).get(p)??[0,0,0] as Vec3;
          return boxesOverlap(placed,{min:add(b.min,off),max:add(b.max,off)},0.2);
        });
        if(blockers.length) m.problems.push({code:'ALIGNMENT_NOT_CLEAR',join:id,sample:m.sample.label,message:`${partsText(project,op.movers)} cannot be established clear of ${partsText(project,blockers)} for its alignment turn`,alternatives:['author a farther clear position with how.distance or the first path waypoint','keep the turn clear, then enter along the seat axis']});
      }
    }
    const layouts = new Map(steps.map(step => [step.key, runLayout(models.filter(m => m.states.get(step.key)?.played).map(m => playedOperations(m, step.join, step.cls)), teachingOf(graph, step.join), segmentOf)]));
    for (const m of models) planBeats(graph, m, steps, segmentOf, key => layouts.get(key));
    const shape = (plan: readonly Beat[]): string => plan.map(b => `${b.continues ? '+' : ''}${b.moves.map(m => `${m.ops[0]?.key ?? ''}@${m.phase}`).join(',')}`).join('|');
    for (const step of steps) {
      const playing = models.filter(m => m.states.get(step.key)?.played);
      if (!playing.length) continue;
      const authored = presentationOf(graph, step.join).teaching;
      const ops = playing.map(m => playedOperations(m, step.join, step.cls));
      const layout = runLayout(ops, authored, segmentOf);
      const plans = ops.map(list => beatsOf(list, authored, segmentOf, layout));
      if (plans.every((plan, i) => shape(plan) === shape(must(playing[i], 'model').states.get(step.key)?.plan ?? []))) continue;
      playing.forEach((m, i) => { const state = m.states.get(step.key); if (state) state.authoredPlan = plans[i] ?? []; });
    }
    const hits = new Map<string, number>();
    for (const m of models) for (const [k, n] of m.filterHits) hits.set(k, (hits.get(k) ?? 0) + n);
    for (const [k, n] of hits) if (n === 0) {
      const [join = '', where = ''] = k.split('|');
      if (where.endsWith('.side')) problems.push({ code: 'FILTER_EMPTY', join, message: `${where}: no part its selector names lies on that side of its base part at any configuration, so the ${where.includes('.stack[') ? 'entry brings' : where.startsWith('parts[') ? 'selector names' : 'input brings'} nothing`, alternatives: ['check the side against the base part\'s own frame (part reads), or remove it'] });
      else if (where.endsWith('.along')) problems.push({ code: 'FILTER_EMPTY', join, message: `${where}: no part its selector names has its longest extent along that world axis at any configuration, so the ${where.includes('.stack[') ? 'entry brings' : where.startsWith('parts[') ? 'selector names' : 'selector takes'} nothing`, alternatives: ['along names the world axis of a part\'s longest extent in each configuration (brief facts give each size)', 'check the axis (x, y or z), or remove along'] });
      else if (/\.with\[\d+\]$/.test(where)) problems.push({ code: 'FILTER_EMPTY', join, message: `${where}: no part it names is seated in a part the selector takes (in a bore or pocket of it) at any configuration, so it names no part supplied installed in it`, alternatives: ['the part read of the name lists, per unit, the part each occurrence is seated in', 'check the entry names the parts installed in that part, or remove it'] });
      else if (/\.supplied\[\d+\]$/.test(where)) problems.push({ code: 'FILTER_EMPTY', join, message: `${where}: no part it names is connected to a part the selector takes (touching it, or touching a member that does) at any configuration, so it names no member of a supplied assembly`, alternatives: ['name the other bodies of the supplied assembly the part is one of (a CAD subassembly that is the whole unit: {"name": "*", "in": <that subassembly>})', 'or remove the entry'] });
      else if (where.endsWith('.seatedIn')) problems.push({ code: 'FILTER_EMPTY', join, message: `${where}: no part its selector names is seated in a part seatedIn names (in a bore or pocket of it) at any configuration, so the ${where.includes('.stack[') ? 'entry brings' : where.startsWith('parts[') ? 'selector names' : 'selector takes'} nothing`, alternatives: ['the part read of the name lists, per unit, the part each occurrence is seated in', 'check seatedIn names the part around them, or remove it'] });
      else problems.push({ code: 'FILTER_EMPTY', join, message: `${where}: its count, in or origin keeps none of the result's instances at any configuration, so ${join} would do nothing`, alternatives: ['check in against where the instances sit (brief), or remove it'] });
    }
  }
  const model: GraphModel = { graph, project, samples: models, walk, uses, chainStart, branchParent, chapterOf, steps, problems: [] };
  return { model, structural, expansion: problems };
}

export function finishModel(base: MechanicsModel, authored: Graph): GraphModel {
  const mechanics = resolveMechanics(authored), graph = mechanics.graph;
  const cameras = resolveCameras(base.model, graph);
  const problems = [
    ...presentationReferenceProblems(graph),
    ...base.structural,
    ...mechanics.problems,
    ...base.expansion,
    ...cameras.problems,
  ];
  return { ...base.model, graph: cameras.graph, problems };
}

export function buildModel(project: Project, authored: Graph, samples: readonly Sample[] = guideSamples(project, authored.covers)): GraphModel {
  return finishModel(buildMechanics(project, authored, samples), authored);
}

function oneMotionPerFamily(project: Project, models: SampleModel[]): void {
  const families = new Map<string, SampleModel[]>();
  for (const m of models) families.set(m.sample.family, [...(families.get(m.sample.family) ?? []), m]);
  for (const group of families.values()) {
    const check = project.checkSamples.get(group[0]?.sample.family ?? ''), checked = (check && modelsAt(group, [check])[0]) ?? group[0];
    if (!checked) continue;
    const directions = new Map<string, Vec3[]>();
    for (const [id, node] of checked.nodes) for (const inst of node.instances) for (const a of inst.arrivals) {
      if (!a.dir || stateMove(a)) continue;
      const k = `${id}|${a.input}`, list = directions.get(k) ?? [];
      if (!list.some(e => angleDeg(e, a.dir as Vec3) <= SAME_DIRECTION_DEG)) list.push(a.dir);
      directions.set(k, list);
    }
    for (const m of group) for (const [id, node] of m.nodes) for (const inst of node.instances) for (const a of inst.arrivals) {
      if (!a.dir || stateMove(a)) continue;
      const one = (directions.get(`${id}|${a.input}`) ?? []).find(e => angleDeg(e, a.dir as Vec3) <= SAME_DIRECTION_DEG);
      if (one) a.dir = one;
      if (a.kind !== 'path') a.legs = straightLegs(a);
    }
  }
}

const straightLegs = (a: Arrival): Vec3[] => a.dir && a.distance > 0 ? [scale(a.dir, a.distance)] : [];

function declaredBench(nodes: ReadonlyMap<string, NodeModel>, walk: readonly string[]): Set<string> {
  const out = new Set<string>();
  for (const id of walk) {
    const join = nodes.get(id)?.join;
    if (!join?.rests) continue;
    for (const inst of nodes.get(id)?.instances ?? []) {
      const start = nodes.get(inst.id.split('#')[0] ?? '')?.join.verb;
      if (start === 'reference' || (start === 'given' && !join.inputs?.length)) continue;
      out.add(inst.id);
    }
  }
  return out;
}

function framesOf(m: SampleModel, project:Project, graph:Graph): Map<string, ResultFrame> {
  const frames = new Map<string, ResultFrame>();
  const rotations=new Map<string,FrameRotation>(),placements=new Map<string,Vec3>();
  for(const id of m.walk) {
    const node=m.nodes.get(id);
    if(!node?.join.workingFrame) continue;
    for(const inst of node.instances) {
      if(!inst.id.startsWith(id+'#')) { m.problems.push({code:'WORKING_FRAME_REDEFINED',join:id,message:`${id}: declare the working frame when the result starts, then turn it with an authored actuate`}); continue; }
      if(rotations.has(inst.id)) { m.problems.push({code:'WORKING_FRAME_REDEFINED',join:id,message:`${id}: turn the result with an authored actuate instead of replacing its working frame`}); continue; }
      const setup=node.join.workingFrame;
      if('offset' in setup&&setup.offset){
        if(node.join.verb==='reference'){m.problems.push({code:'WORKING_FRAME_REFERENCE',join:id,message:`${id}: reference parts stay at their installed seats; an initial bench displacement belongs to a unit being built`});continue;}
        placements.set(inst.id,setup.offset);
      }
      if(setup.angle!==undefined){
        const rotation=physicalRotation(project,graph,m.sample,setup,[...inst.startParts,...inst.baseParts],id,m.problems);
        if(rotation) rotations.set(inst.id,rotation);
      }
    }
  }
  const benchOf = (rid: string): string | null => m.installedInto.get(rid)?.join ?? null;
  const declared = declaredBench(m.nodes, m.walk);
  for (const id of m.walk) {
    const node = m.nodes.get(id);
    if (!node?.exists) continue;
    for (const inst of node.instances.filter(i => i.id.startsWith(`${id}#`) && !frames.has(i.id))) {
      const by = benchOf(inst.id);
      const rotation = rotations.get(inst.id);
      const raw = boxOfIds(id2 => m.sample.seat(id2), [...inst.startParts, ...inst.baseParts]);
      if(node.lifetime==='step'&&!Number.isFinite(raw.min[0])){frames.set(inst.id,{kind:'bench',offset:[0,0,0],installedBy:null});continue;}
      if ((!by && !rotation && !placements.has(inst.id) && !declared.has(inst.id) && node.lifetime !== 'step') || !Number.isFinite(raw.min[0])) { frames.set(inst.id, { kind: 'seat', offset: [0, 0, 0], installedBy: null }); continue; }
      frames.set(inst.id, { kind: 'bench', offset: placements.get(inst.id) ?? [0, 0, 0], installedBy: by, ...(rotation ? { rotation } : {}), ...(placements.has(inst.id)?{authoredOffset:true as const}:{}) });
    }
  }
  for (const id of m.walk) for (const inst of m.nodes.get(id)?.instances ?? []) if (!frames.has(inst.id)) frames.set(inst.id, { kind: 'seat', offset: [0, 0, 0], installedBy: null });
  const waiting = new Map<string, Vec3>(), solving = new Set<string>();
  const waitOf = (rid: string): Vec3 => {
    const known = waiting.get(rid);
    if (known) return known;
    const frame = frames.get(rid), into = m.installedInto.get(rid);
    let offset: Vec3 = frame?.offset ?? [0, 0, 0];
    const start = into ? into.arrival.legs[0] ?? (into.arrival.dir ? scale(into.arrival.dir, into.arrival.distance) : null) : null;
    if (frame?.kind === 'bench' && !frame.authoredOffset && into && start && !solving.has(rid)) {
      solving.add(rid);
      offset = add(waitOf(into.into), frame.rotation ? transformDir(frame.rotation.matrix, start) : start);
      solving.delete(rid);
    }
    waiting.set(rid, offset);
    return offset;
  };
  for (const [rid, frame] of frames) {
    const offset = waitOf(rid);
    if (frame.kind === 'bench' && len(sub(offset, frame.offset)) > 0) frames.set(rid, { ...frame, offset });
  }
  return frames;
}

const SAME_DIRECTION_DEG = 2;

function expandSample(project: Project, graph: Graph, given: Sample, walk: string[]): SampleModel {
  const sample: Sample = graph.joins.some(j => j.verb === 'tool') ? { ...given, seat: (id: string) => given.seat(realOf(id)) } : given;
  const seat: SeatOf = id => sample.seat(id);
  const fresh = (): Ctx => ({ project, graph, sample, seat, problems: [], byId: new Map(graph.joins.map(j => [j.id, j])), nodes: new Map(), claims: new Map(), consumedBy: new Map(), tip: new Map(), filterHits: new Map() });
  const expand = (ctx: Ctx): Ctx => {
    for (const id of walk) {
      const join = ctx.byId.get(id);
      if (join) ctx.nodes.set(id, expandJoin(ctx, join));
    }
    return ctx;
  };
  const rests = graph.joins.filter(isRest);
  let ctx: Ctx;
  if (rests.length) {
    const measure = fresh();
    measure.taken = new Set();
    expand(measure);
    ctx = fresh();
    ctx.rest = inventoryOf(measure).filter(id => !measure.taken?.has(id));
    expand(ctx);
    const empty = rests.find(() => !ctx.rest?.length);
    if (empty) ctx.problems.push({ code: 'REST_EMPTY', join: empty.id, sample: sample.label, message: `${empty.id}, the rest of the assembly, holds no part here: every part is taken off it, so the join built on it has no base`, alternatives: ['leave the part the machine is built on in the rest: take one part fewer off it', `base the last join on that part ({part}) instead of ${empty.id}`] });
    if (rests.length > 1) ctx.problems.push({ code: 'BAD_SHAPE', join: must(rests[1], 'rest').id, sample: sample.label, message: `${rests.map(j => j.id).join(', ')} are each the rest of the assembly: one given without parts holds what no join takes` });
  } else ctx = expand(fresh());
  const installedInto = new Map<string, { join: string; into: string; arrival: Arrival }>();
  for (const id of walk) for (const inst of ctx.nodes.get(id)?.instances ?? []) {
    for (const a of inst.arrivals) if (a.kind === 'unit' && a.unit) installedInto.set(a.unit, { join: id, into: inst.id, arrival: a });
  }
  const declared = declaredBench(ctx.nodes, walk);
  const benchOf = (rid: string): boolean => !!ctx.nodes.get(rid.split('#')[0]??'')?.join.workingFrame || installedInto.has(rid) || declared.has(rid);
  for (const id of walk) {
    const node = ctx.nodes.get(id);
    if (!node?.exists || node.join.verb !== 'join' || node.instances.length < 2) continue;
    if (!node.instances.some(i => i.arrivals.length)) continue;
    for (const inst of node.instances) if (!inst.arrivals.length) ctx.problems.push({ code: 'TRAY_RESULT', join: id, sample: sample.label, subject: inst.id,
      message: `${id} works on ${node.instances.length} instances and ${describeInstance(ctx, inst)} receives nothing: the instances of one join are copies that get the same work, never a tray`,
      alternatives: ['give the instances that get this work a base of their own (a selector or in)', 'take only those instances with count or in'] });
  }
  const present = new Map<string, ReadonlySet<string>>();
  const instanceOf = new Map<string, string>();
  const inPlace = new Set<string>();
  const parts = new Map<string, Set<string>>();
  const unstated = new Set<string>();
  for (const id of walk) {
    const node = ctx.nodes.get(id);
    if (!node?.exists) continue;
    if (node.lifetime === 'step') { for (const inst of node.instances) present.set(`${id}|${inst.id}`, PartSet.of([...inst.startParts, ...inst.baseParts])); continue; }
    for (const inst of node.instances) {
      const mine = parts.get(inst.id) ?? new Set<string>();
      parts.set(inst.id, mine);
      for (const p of [...inst.baseParts, ...inst.startParts]) {
        mine.add(p);
        if (!instanceOf.has(p)) instanceOf.set(p, inst.id);
      }
      const onBench = benchOf(inst.id);
      present.set(`${id}|${inst.id}`, PartSet.of(onBench ? mine : [...inPlace, ...mine]));
      for (const a of inst.arrivals) {
        if (a.kind === 'path') a.distance = len(a.legs[0] ?? [0, 0, 0]);
        else if (a.dir && !stateMove(a)) {
          a.legs = straightLegs(a);
          if (!a.legs.length && a.kind !== 'leave' && !unstated.has(`${id}|${a.input}`) && unstated.add(`${id}|${a.input}`)) ctx.problems.push({ code: 'ZERO_MOVE', join: id, message: `inputs[${a.input}]: how.distance is not given, so nothing moves and its parts appear in place. Give the distance in mm from the seat out to where the approach starts` });
        }
        if (a.kind !== 'unit') for (const p of a.occ) if (!instanceOf.has(p)) instanceOf.set(p, inst.id);
      }
      for (const a of inst.arrivals) for (const p of a.occ) mine.add(p);
      if (!onBench) for (const p of mine) if(sample.occIds.has(realOf(p))) inPlace.add(p);
    }
  }
  connectionOrder(ctx, walk, present);
  return { sample, nodes: ctx.nodes, walk, owner: new Map([...ctx.claims].filter(([id])=>sample.occIds.has(id))), frames: new Map(), instanceOf, problems: ctx.problems, present, installedInto, filterHits: ctx.filterHits, operations: new Map(), initialPose: () => [0, 0, 0], posesAfter: new Map(), posesBefore: new Map(), copies: { instances: new Map(), windows: new Map(), classes: new Map() }, states: new Map() };
}

function connectionOrder(ctx: Ctx, walk: string[], present: ReadonlyMap<string, ReadonlySet<string>>): void {
  const sample = ctx.sample.label;
  const arrivedAt = new Map<string, { join: string; order: number; blind: boolean }>();
  const blindArrivals = new Map<string, { at: number; order: number; receiver: ReadonlySet<string> }[]>();
  for (const [at, id] of walk.entries()) for (const inst of ctx.nodes.get(id)?.lifetime === 'step' ? [] : ctx.nodes.get(id)?.instances ?? []) {
    for (const p of inst.startParts) if (!arrivedAt.has(p)) arrivedAt.set(p, { join: id, order: -1, blind: false });
    for (const a of inst.arrivals) for (const p of a.occ) if (!arrivedAt.has(p)) arrivedAt.set(p, { join: id, order: a.order, blind: a.blind });
    for (const a of inst.arrivals) if (a.blind) {
      const receiver = new Set([...inst.baseParts, ...inst.startParts]);
      for (const b of inst.arrivals) if (b.order < a.order) for (const p of b.occ) receiver.add(p);
      const event = { at, order: a.order, receiver };
      for (const p of a.occ) blindArrivals.set(p, [...(blindArrivals.get(p) ?? []), event]);
    }
  }
  const reported = new Set<string>();
  for (const [at, id] of walk.entries()) {
    const node = ctx.nodes.get(id);
    if (!node) continue;
    for (const inst of node.instances) for (const a of inst.arrivals) {
      if (!a.screw) continue;
      const screw = a.occ[0];
      if (!screw) continue;
      const before = new Set(present.get(`${id}|${inst.id}`) ?? []);
      for (const b of inst.arrivals) if (b.order < a.order || (b.order === a.order && b.stackScrew && b.stackScrew === a.stackScrew && b.sub < a.sub)) for (const p of b.occ) before.add(p);
      for (const p of inst.baseParts) before.add(p);
      for (const p of inst.startParts) before.add(p);
      for (const connection of ctx.project.connectionsOf.get(screw) ?? []) {
        if (!connection.members.some(m => m.occId === screw && m.role === 'fastener')) continue;
        for (const member of connection.members) {
          if (member.role === 'fastener' || member.occId === screw || before.has(member.occId) || !ctx.sample.occIds.has(member.occId) || (member.role === 'clamped' && ctx.project.omitted.has(member.occId))) continue;
          if ((a.held || a.short) && member.role === 'clamped') continue;
          const later = arrivedAt.get(member.occId);
          if (member.role === 'clamped' && (
            (blindArrivals.get(member.occId) ?? []).some(b => b.receiver.has(screw) && (b.at > at || (b.at === at && b.order > a.order))) ||
            (blindArrivals.get(screw) ?? []).some(b => b.receiver.has(member.occId) && (b.at > at || (b.at === at && b.order > a.order)))
          )) continue;
          const key = `${screw}|${member.occId}`;
          if (reported.has(key)) continue;
          reported.add(key);
          const name = occName(ctx.project, member.occId);
          const verified = connection.status === 'verified';
          ctx.problems.push({
            code: 'CONNECTION_ORDER', join: id, sample, warning: !verified,
            message: `${occName(ctx.project, screw)} ${member.role === 'threaded-into' ? 'threads into' : 'clamps'} ${name} (${connection.status} connection ${connection.id}), and ${name} is ${later ? `only joined later, in ${later.join}` : 'not joined yet'}, so it is not present when the screw arrives`,
            alternatives: [
              `if ${occName(ctx.project, screw)} fastens ${name} to this unit, leave it out of ${id} and install it in ${later ? later.join : `the join that brings ${name} in`}, where ${name} is present`,
              later ? `join ${name} before ${id}` : `add ${name} as an input before the screw, or join it first`,
              `if ${name} slides over the screw head, mark its input blind: true`,
            ],
          });
        }
      }
    }
  }
}

export { dirText };

function magazineLead(ctx:Ctx,placed:readonly string[],p:string,direction:Vec3,spread:number,distance:number):number {
  if(placed.length<2||!placed.includes(p)) return 0;
  const span=(q:string):[number,number]|null=>{ const b=ctx.seat(q)?.box; return b?extentAlong(b,direction):null; };
  const spans=placed.map(span);
  if(spans.some(x=>!x)) return 0;
  const sorted=[...(spans as [number,number][])].sort((a,b)=>a[0]-b[0]);
  const spaced=sorted.some((x,i)=>i>0&&x[0]-(sorted[i-1] as [number,number])[1]>spread);
  if(!spaced) return 0;
  const deepest=Math.min(...sorted.map(x=>x[0])),mine=span(p) as [number,number];
  if(distance-(Math.max(...sorted.map(x=>x[0]))-deepest)<spread) return 0;
  return mine[0]-deepest;
}
