import { magazineQueuePlan } from '../../core/magazine-motion.js';
import { type ScrewThread, UNKNOWN_THREAD, ease, screwProgress, screwRunMs, screwTimeSplit, screwTurn } from '../../core/motion-progress.js';
import { at as elemAt, must, numAt } from '../checked.ts';
import type { GuideStep, StepState } from './guide.ts';
import { type Graph, type Join, type Problem, type Teaching, STACK_SPREAD_MM, benchInspection, literalOf, teachingOf } from './model.ts';
import { BitBuilder, PartSet } from './part_set.ts';
import { admittedOccurrences, registrationOf } from './project.ts';
import { isCopy } from './repeat.ts';
import { type Arrival, type Hinged, type Instance, type SampleModel, insertionDir, stateMove } from './resolve.ts';
import { type Fastener, type FastenerState, addTo, fastenerTransition, into, looseFastener, memoWeak, pushTo, realOf } from './util.ts';
import { type Box, type Vec3, add, boxCorners, cross, growBoxBy, invertRigid, isZero, len, round, roundVec, scale, shiftBox, sub, transformDir, transformPoint, unionBox, unit } from './vec.ts';
import { type FrameRotation, IDENTITY, matrixQuaternion, rotationAt, sameRotation, sameTransform, transformedBox, turnMatrix } from './working.ts';
import { Snapshot, Timeline } from './timeline.ts';

export interface Pose { offset: Vec3; angle: number; fromStart?: Vec3 }
interface Permits {
  seat: boolean;
  deflection: boolean;
  thread: boolean;
  boundedFlexure?: true
}
export interface Phase {
  kind: 'line' | 'turn';
  from: Pose;
  to: Pose;
  permits: Permits;
  label: string;
  weight: number;
  screwIn?: boolean;
  thread?: ScrewThread
}
interface OpHinge {
  axis: Vec3;
  origin: Vec3;
  angle: number;
  through: string[];
  part: string;
  local: Vec3;
  axisLocal: Vec3
}
export interface Operation {
  key: string;
  join: string;
  instance: string;
  input: number;
  order: number;
  sub: number;
  kind: Arrival['kind']
  movers: string[];
  hinge: OpHinge | null;
  frame: Vec3;
  start: Pose;
  end: Pose;
  phases: Phase[];
  screw: boolean
  threadedOnto?: string;
  threadAxis?: Vec3;
  threadDriver?: string;
  fastenerState?: FastenerState
  stack: { screw: string; order: string[]; checkedQueue?: true; unstaged?: Vec3 } | null
  unit: string | null;
  returns: boolean;
  present: string[];
  displaced: [string, Vec3][]
  fromBench?: true;
  copy?: true;
  rotations?: Map<string, FrameRotation>
  concurrent?: { movers: string[]; displaced: [string, Vec3][]; phases: Phase[]; rotations?: Map<string, FrameRotation> }[]
}

export const phasePose = (phase: Pick<Phase, 'from' | 'to'>, f: number): Pose => ({ offset: add(phase.from.offset, scale(sub(phase.to.offset, phase.from.offset), f)), angle: phase.from.angle + (phase.to.angle - phase.from.angle) * f });

const NONE: Permits = { seat: false, deflection: false, thread: false };
const SEAT_ONLY: Permits = { seat: true, deflection: false, thread: false };
const SEAT_DEFLECT: Permits = { seat: true, deflection: true, thread: false };
const SEAT_THREAD: Permits = { seat: true, deflection: false, thread: true };
const LOWERED: Permits = { seat: false, deflection: true, thread: false, boundedFlexure: true };
const LOWERED_LABEL = 'lowered, held tilted';
const ZERO: Vec3 = [0, 0, 0];
const pose = (offset: Vec3, angle = 0): Pose => ({ offset: [...offset] as Vec3, angle });
const samePose = (a: Pose, b: Pose): boolean => len(sub(a.offset, b.offset)) < 1e-6 && Math.abs(a.angle - b.angle) < 1e-9;
const step = (kind: Phase['kind'], from: Pose, to: Pose, permits: Permits, label: string, screwIn?: boolean, thread?: ScrewThread): Phase => ({ kind, from, to, permits, label, weight: 1, ...(screwIn ? { screwIn: true, ...(thread ? { thread } : {}) } : {}) });
const restoreMap = <V>(dst: Map<string, V> | Timeline<V>, src: ReadonlyMap<string, V>): void => {
  for (const [k] of [...dst]) if (!src.has(k)) dst.delete(k);
  for (const [k, v] of src) dst.set(k, v);
};
const overlay = <V>(base: ReadonlyMap<string, V>, over: ReadonlyMap<string, V>): ReadonlyMap<string, V> => {
  const added = [...over.keys()].filter(k => !base.has(k));
  return new Snapshot(k => over.has(k) ? over.get(k) : base.get(k), function*() {
    yield* base.keys();
    yield* added;
  }, base.size + added.length);
};
const sortedTimes = (values: Iterable<number>): number[] => [...new Set([...values].map(t => Math.round(t * 1e9) / 1e9))].sort((x, y) => x - y);
const isScrewPhase = (op: Operation, ph: Phase): boolean => ph.screwIn ?? (op.phases.length === 1 && op.screw);
const screwOf = (op: Operation, ph: Phase): ScrewThread | null => isScrewPhase(op, ph) ? ph.thread ?? UNKNOWN_THREAD : null;
export const unitThreadHinge = (op: Operation, ph: Phase): OpHinge | null => ph.thread && op.threadDriver ? op.hinge : null;
const BEAT_MS = 500;
const playedBeats = (ph: Phase): number => ph.thread ? screwRunMs(BEAT_MS, len(sub(ph.to.offset, ph.from.offset)), ph.thread) / BEAT_MS : 1;
const orientedBox = (sm: SampleModel, op: Operation, p: string): Box | null => {
  const raw = sm.sample.seat(p)?.box;
  const r = raw ? op.rotations?.get(p) : undefined;
  return raw ? (r ? transformedBox(raw, r.matrix) : raw) : null;
};
const addConcurrent = (op: Operation, peer: Operation, finish: Vec3, phases: Phase[], turns?: { rotations?: Map<string, FrameRotation> }): void => {
  (op.concurrent ??= []).push({ movers: [...peer.movers], displaced: peer.movers.map(p => [p, sub(finish, op.frame)] as [string, Vec3]), phases, ...turns });
};

export function ownRotations(op: Operation): Operation {
  const reads = new Set([...op.movers, ...op.present, ...op.displaced.map(([p]) => p), ...(op.concurrent ?? []).flatMap(c => [...c.movers, ...c.displaced.map(([p]) => p)])]);
  const own = (m: Map<string, FrameRotation>): Map<string, FrameRotation> => new Map([...m].filter(([p]) => reads.has(p)));
  const extra = (m: Map<string, FrameRotation> | undefined): boolean => {
    if (m) for (const p of m.keys()) if (!reads.has(p)) return true;
    return false;
  };
  if (!extra(op.rotations) && !(op.concurrent ?? []).some(c => extra(c.rotations))) return op;
  return { ...op, ...(op.rotations ? { rotations: own(op.rotations) } : {}), ...(op.concurrent ? { concurrent: op.concurrent.map(c => ({ ...c, ...(c.rotations ? { rotations: own(c.rotations) } : {}) })) } : {}) };
}
export function beforeLoweredFlexure(op: Operation): Operation | null {
  const lowered = (ph: Phase): boolean => ph.label === LOWERED_LABEL && ph.permits.boundedFlexure === true;
  return op.phases.some(lowered) ? { ...op, phases: op.phases.map(ph => lowered(ph) ? { ...ph, permits: NONE } : ph) } : null;
}

function hingeOf(sm: SampleModel, h: Hinged | null): OpHinge | null {
  if (!h) return null;
  const part = h.through[0] ?? '';
  const at = sm.sample.seat(part);
  const inv = at ? invertRigid(at.world) : null;
  return { axis: h.axis, origin: h.origin, angle: h.angle, through: [...h.through], part, local: inv ? transformPoint(inv, h.origin) : [...h.origin] as Vec3, axisLocal: inv ? unit(transformDir(inv, h.axis)) : [...h.axis] as Vec3 };
}

const pickupTurn = (a: Arrival, start: Pose, angle: number, first: Vec3, inSight: boolean): Phase[] =>
  a.kind !== 'unit' || Math.abs(start.angle - angle) < 1e-9 || (!inSight && len(sub(start.offset, first)) < 1e-6) ? [] : [step('turn', pose(start.offset, start.angle), pose(start.offset, angle), NONE, 'tilted where it waits')];

function arrivalPhases(a: Arrival, frame: Vec3, start: Pose, inSight = false): Phase[] {
  const seatPermits: Permits = { seat: true, deflection: true, thread: a.screw || a.held === true };
  const angle = (a.hinge?.angle ?? 0) * Math.PI / 180;
  const legs = a.legs.length ? a.legs : a.dir ? [scale(a.dir, a.distance)] : [];
  if (a.rocking && a.hinge && a.slideIn) {
    const entry = a.coupled === 'entry';
    const out = entry ? [] : pickupTurn(a, start, angle, add(frame, legs[0] ?? ZERO), inSight);
    let from = pose(start.offset, entry ? 0 : angle), tilted = !entry;
    for (const v of legs) {
      const to = pose(add(frame, v), angle);
      if (!tilted && len(sub(from.offset, to.offset)) < 1e-9) continue;
      if (!samePose(from, to)) out.push(step(tilted ? 'line' : 'turn', from, to, NONE, tilted ? 'carried held tilted' : 'tilted during entry'));
      from = to;
      tilted = true;
    }
    out.push(step('turn', from, pose(from.offset), NONE, 'levelled clear of the seat'));
    if (len(sub(from.offset, frame)) > 1e-6) out.push(step('line', pose(from.offset), pose(frame), seatPermits, 'slid flat into the seat'));
    return out;
  }
  if (a.rocking && a.hinge) {
    const points = [...legs.map(v => pose(add(frame, v), angle)), ...(a.coupled ? [] : [pose(frame, angle)])];
    const out = pickupTurn(a, start, angle, add(frame, legs[0] ?? ZERO), inSight);
    let from = pose(start.offset, angle);
    for (const to of points) {
      if (!samePose(from, to)) out.push(step('line', from, to, LOWERED, LOWERED_LABEL));
      from = to;
    }
    out.push(step('turn', from, pose(frame), { ...SEAT_DEFLECT, boundedFlexure: true }, len(sub(from.offset, frame)) > 1e-6 ? 'turned into the seat as it goes in' : 'rocked into the seat'));
    return out;
  }
  if (a.alignment && a.hinge) return [step('turn', pose(start.offset, angle), pose(start.offset), NONE, 'aligned clear of the receiver'), ...arrivalPhases({ ...a, alignment: false, hinge: null }, frame, pose(start.offset))];
  if (a.hinge && a.kind === 'unit') {
    let at = add(frame, a.legs[0] ?? ZERO);
    const out: Phase[] = len(sub(start.offset, at)) > 1e-6 ? [step('line', pose(start.offset), pose(at), NONE, 'carried to its start')] : [];
    out.push(step('turn', pose(at), pose(at, angle), NONE, 'swung open at the start'));
    for (const to of a.legs.slice(1).map(v => add(frame, v))) {
      if (len(sub(to, at)) > 1e-6) out.push(step('line', pose(at, angle), pose(to, angle), NONE, 'carried held open'));
      at = to;
    }
    if (len(sub(at, frame)) > 1e-6) out.push(step('line', pose(at, angle), pose(frame, angle), SEAT_DEFLECT, 'lowered, held open'));
    return [...out, step('turn', pose(frame, angle), pose(frame), SEAT_ONLY, 'swung closed at the seat')];
  }
  const points: Pose[] = [...legs.map((v, k) => k < (a.startLegs ?? 0) ? { ...pose(add(start.offset, v)), fromStart: v } : pose(add(frame, v))), pose(frame)];
  const out: Phase[] = [];
  let from: Pose = a.startLegs ? { ...start, fromStart: ZERO } : start;
  points.forEach((to, k) => {
    if (len(sub(from.offset, to.offset)) >= 1e-6) {
      const last = k === points.length - 1;
      out.push(step('line', { ...from, offset: [...from.offset] }, { ...to, offset: [...to.offset] }, last ? seatPermits : NONE, last ? 'into the seat' : k === 0 && a.kind === 'unit' ? 'from its bench spot' : `to waypoint ${k + 1}`, last && a.screw, a.thread));
    }
    from = to;
  });
  return out;
}

const shortUnitPush = (a: Pick<Arrival, 'kind' | 'unit'>): boolean => a.kind === 'push' && !!a.unit;
export const carries = (a: Pick<Arrival, 'kind' | 'unit'>): boolean => a.kind === 'unit' || a.kind === 'actuate' || shortUnitPush(a);

function retainedThreadContact(op: Operation, sm: SampleModel): void {
  if (!looseFastener(op.fastenerState) || op.screw) return;
  const last = op.phases.at(-1);
  const axial = last?.kind === 'line' && op.movers.every(p => {
    const axis = sm.sample.seat(p)?.fastener?.axis;
    if (!axis) return false;
    const travel = unit(sub(last.to.offset, last.from.offset));
    const along = unit(transformDir(op.rotations?.get(p)?.matrix ?? IDENTITY, axis));
    return Math.min(len(sub(travel, along)), len(add(travel, along))) < 1e-6;
  });
  for (const ph of op.phases) ph.permits = { ...ph.permits, thread: ph === last && axial === true };
}

const EMPTY_ROT_SNAP: Map<string, FrameRotation> = new Snapshot<FrameRotation>(() => undefined, function*() {}, 0);
const EMPTY_OPS: Operation[] = [], EMPTY_PART_SET = PartSet.of([]);
const vecKey = (v: Vec3): string => `${v[0] + 0},${v[1] + 0},${v[2] + 0}`;
const isExactZero = (v: Vec3): boolean => v[0] === 0 && v[1] === 0 && v[2] === 0;
const optVecEq = (a: Vec3 | undefined, b: Vec3 | undefined): boolean => a === b || (!!a && !!b && a[0] === b[0] && a[1] === b[1] && a[2] === b[2]);
const rotKeyOf = (r: FrameRotation): string => `${r.part}|${r.matrix[0]?.join(',') ?? ''};${r.matrix[1]?.join(',') ?? ''};${r.matrix[2]?.join(',') ?? ''}|${vecKey(r.pivot)}|${vecKey(r.local)}|${r.axis ? vecKey(r.axis) : ''}`;

interface WaitEdit {
  p: string;
  at: Vec3;
  dropZero: boolean;
  onlyIfAbsent?: true
}
interface OpMeta {
  instId: string;
  order: number;
  groupId: number;
  turnMovers: readonly string[];
  movingRot: FrameRotation | undefined
  addPresent: readonly string[];
  delPresent: readonly string[];
  waitEdits: WaitEdit[];
  concurrentDel: string[]
  turnOverrides: [string, FrameRotation][];
  rotDeltas: [string, FrameRotation | undefined][]
  endPose: Vec3;
  endKind: Operation['kind'];
  endFrame: Vec3;
  endState: FastenerState | undefined
}
interface FastenerDelta {
  p: string;
  state: FastenerState | undefined;
  off: Vec3 | undefined;
  short: Vec3 | undefined
}
interface JoinOpTemplate {
  ops: Operation[];
  meta: OpMeta[];
  gaps: [string, Vec3][];
  problems: Problem[]
  fastenerDeltas: FastenerDelta[];
  actuateChecks: { instParts: readonly string[]; movers: ReadonlySet<string> }[]
  finalPoses: [string, Vec3][];
  finalRots: [string, FrameRotation | undefined][];
  movedParts: string[];
  homeUpdates: [string, string][]
  variants: Map<string, Operation[]>
}
interface CanonMeta {
  anchors: readonly (string | undefined)[]; hasArrivals: boolean
  fastenerArrivals: readonly { instIdx: number; arrIdx: number; mates: readonly string[]; unit: ReadonlySet<string> }[]
}
interface RotBucket { id: number; view: Map<string, FrameRotation> }
export interface OpMemo {
  presentCache: WeakMap<PartSet, string[]>;
  partSetIds: WeakMap<PartSet, number>;
  nextPartSetId: number
  rotCache: Map<string, FrameRotation>;
  rotIds: WeakMap<FrameRotation, number>;
  nextRotId: number
  rotBuckets: Map<string, RotBucket[]>;
  nextRotStateId: number;
  partHashes: Map<string, number>;
  nextPartHash: number
  byJoin: Map<string, Map<string, JoinOpTemplate>>;
  canonMeta: Map<number, CanonMeta>
}
export const createOpMemo = (): OpMemo => ({
  presentCache: new WeakMap(), partSetIds: new WeakMap(), nextPartSetId: 1, rotCache: new Map(), rotIds: new WeakMap(), nextRotId: 1,
  rotBuckets: new Map(), nextRotStateId: 1, partHashes: new Map(), nextPartHash: 1, byJoin: new Map(), canonMeta: new Map(),
});
const presentArray = (ps: PartSet, cache: WeakMap<PartSet, string[]>): string[] => memoWeak(cache, ps, () => {
  const arr: string[] = [];
  let sorted = true, prev = '';
  for (const p of ps) {
    if (sorted && arr.length > 0 && !(prev < p)) sorted = false;
    prev = p;
    arr.push(p);
  }
  return sorted ? arr : arr.sort();
});
const partHashOf = (memo: OpMemo, p: string): number => into(memo.partHashes, p, () => memo.nextPartHash++);
const pairHash1 = (pid: number, rid: number): number => Math.imul(pid ^ 0x9e3779b9, 0x85ebca6b) ^ Math.imul(rid ^ 0x7f4a7c15, 0xc2b2ae35);
const pairHash2 = (pid: number, rid: number): number => Math.imul(pid ^ 0xc2b2ae35, 0x27d4eb2f) ^ Math.imul(rid ^ 0x165667b1, 0x9e3779b9);
const psIdOf = (memo: OpMemo, ps: PartSet): number => memoWeak(memo.partSetIds, ps, () => memo.nextPartSetId++);
const internRotOf = (memo: OpMemo | undefined, r: FrameRotation): FrameRotation => memo ? into(memo.rotCache, rotKeyOf(r), () => r) : r;
const rotIdOf = (memo: OpMemo, r: FrameRotation | undefined): number => !r ? 0 : memoWeak(memo.rotIds, r, () => memoWeak(memo.rotIds, internRotOf(memo, r), () => memo.nextRotId++));
const asPartSet = (set: ReadonlySet<string> | undefined): PartSet => !set || !set.size ? EMPTY_PART_SET : set instanceof PartSet ? set : PartSet.of(set);
const sortDisplaced = (list: [string, Vec3][]): [string, Vec3][] => list.length > 1 ? list.sort((a, b) => (a[0] < b[0] ? -1 : 1)) : list;

const turnLayers = new WeakMap<ReadonlyMap<string, FrameRotation>, { op: object; over: Map<string, FrameRotation>; added: string[] }>();
const setTurn = (op: Pick<Operation, 'rotations'>, part: string, rotation: FrameRotation): void => {
  if (!(op.rotations instanceof Snapshot)) {
    op.rotations?.set(part, rotation);
    return;
  }
  const was: ReadonlyMap<string, FrameRotation> = op.rotations;
  if (was.get(part) === rotation) return;
  let layer = turnLayers.get(was);
  if (layer?.op !== op) {
    const over = new Map<string, FrameRotation>(), added: string[] = [];
    turnLayers.set(op.rotations = new Snapshot(p => over.get(p) ?? was.get(p), function*() {
      yield* was.keys();
      yield* added;
    }, () => was.size + added.length), layer = { op, over, added });
  }
  if (!layer.over.has(part) && !was.has(part)) layer.added.push(part);
  layer.over.set(part, rotation);
};

export function sampleOperations(model: { walk: string[]; graph: Graph; nameOf?: (occId: string) => string; partOf?: (occId: string) => string; threadsInto?: (occId: string) => string[]; steps?: readonly GuideStep[]; states?: ReadonlyMap<string, StepState>; segmentOf?: SegmentOf; joinsById?: ReadonlyMap<string, Join>; firstStepAt?: ReadonlyMap<string, number>; opMemo?: OpMemo; planner?: BeatPlanner; teachingByJoin?: ReadonlyMap<string, Teaching | undefined>; staticPhysical?: boolean; canonIds?: ReadonlyMap<string, number> }, sm: SampleModel): { ops: Map<string, Operation[]>; problems: Problem[]; initial: (occId: string) => Vec3; after: Map<string, ReadonlyMap<string, Vec3>>; before: Map<string, ReadonlyMap<string, Vec3>>; gaps: Map<string, Vec3> } {
  const ops = new Map<string, Operation[]>();
  const problems: Problem[] = [];
  const poses = new Timeline<Vec3>();
  const gaps = new Map<string, Vec3>();
  const rotations = new Timeline<FrameRotation>();
  const memo = model.opMemo;
  const presentCache = memo?.presentCache ?? new WeakMap<PartSet, string[]>();
  const opPresentSet = new WeakMap<Operation, PartSet>();
  const admittedSet: ReadonlySet<string> = sm.sample.narration?.size ? new Set(admittedOccurrences(sm.sample)) : sm.sample.occIds;
  let hasExternalRotation = false;
  let cachedRotVer = -1;
  let cachedRotId = 0;
  let cachedRotView: Map<string, FrameRotation> = EMPTY_ROT_SNAP;
  let rotH1 = 0;
  let rotH2 = 0;
  const mixRot = (p: string, r: FrameRotation, sign: 1 | -1): void => {
    const pid = partHashOf(memo as OpMemo, p), rid = rotIdOf(memo as OpMemo, r);
    rotH1 ^= pairHash1(pid, rid);
    rotH2 = (rotH2 + sign * pairHash2(pid, rid)) | 0;
  };
  const setRotation = (p: string, r: FrameRotation): void => {
    if (!admittedSet.has(p)) hasExternalRotation = true;
    if (memo) {
      const prev = rotations.get(p);
      if (prev === r) return;
      if (prev) mixRot(p, prev, -1);
      mixRot(p, r, 1);
    }
    rotations.set(p, r);
  };
  const delRotation = (p: string): void => {
    if (memo) {
      const prev = rotations.get(p);
      if (!prev) return;
      mixRot(p, prev, -1);
    }
    rotations.delete(p);
  };
  let anyFrameRot = false, anyFrameOff = false;
  for (const f of sm.frames.values()) {
    if (f.rotation) anyFrameRot = true;
    if (!isZero(f.offset, 1e-6)) anyFrameOff = true;
  }
  if (anyFrameRot) for (const p of admittedSet) {
    const r = sm.frames.get(sm.instanceOf.get(p) ?? '')?.rotation;
    if (r) setRotation(p, r);
  }
  const rotationOf = (p: string): FrameRotation | undefined => rotations.get(p);
  const syncRotState = (): void => {
    if (!rotations.size) {
      cachedRotVer = rotations.version;
      cachedRotId = 0;
      cachedRotView = EMPTY_ROT_SNAP;
      return;
    }
    const version = rotations.version;
    if (version === cachedRotVer) return;
    cachedRotVer = version;
    if (!memo) {
      cachedRotId = version;
      cachedRotView = rotations.view() as Map<string, FrameRotation>;
      return;
    }
    const bucket = into(memo.rotBuckets, `${rotations.size}:${rotH1}:${rotH2}`, () => []);
    for (const entry of bucket) {
      let same = true;
      for (const [p, r] of entry.view) {
        const cur = rotations.get(p);
        if (cur !== r && (!cur || rotIdOf(memo, cur) !== rotIdOf(memo, r))) {
          same = false;
          break;
        }
      }
      if (same) {
        cachedRotId = entry.id;
        cachedRotView = entry.view;
        return;
      }
    }
    const id = memo.nextRotStateId++, view = rotations.view() as Map<string, FrameRotation>;
    bucket.push({ id, view });
    cachedRotId = id;
    cachedRotView = view;
  };
  const rotStateId = (): number => {
    syncRotState();
    return cachedRotId;
  };
  const rotView = (): Map<string, FrameRotation> => !rotations.size ? EMPTY_ROT_SNAP : memo && !hasExternalRotation ? (syncRotState(), cachedRotView) : rotations.view() as Map<string, FrameRotation>;
  const turnsNow = (movers: readonly string[] = [], moving?: FrameRotation): Map<string, FrameRotation> => {
    const version = rotations.version;
    if (!hasExternalRotation && movers.every(p => !admittedSet.has(p) || rotations.valueAt(p, version) === moving)) return rotView();
    const moved = new Set(movers.filter(p => admittedSet.has(p)));
    const read = (p: string): FrameRotation | undefined => moved.has(p) ? moving : admittedSet.has(p) ? rotations.valueAt(p, version) : undefined;
    return new Snapshot(read, function*() {
      for (const p of rotations.keysAt(version)) if (admittedSet.has(p) && (!moved.has(p) || moving)) yield p;
      if (moving) for (const p of moved) if (rotations.valueAt(p, version) === undefined) yield p;
    });
  };
  const rotationsBefore = sm.rotationsBefore = new Map<string, ReadonlyMap<string, FrameRotation>>();
  const rotationsAfter = sm.rotationsAfter = new Map<string, ReadonlyMap<string, FrameRotation>>();
  const waiting = new Map<string, { start: Vec3; seat: Vec3; rotation?: FrameRotation }>();
  for (const id of model.walk) for (const inst of sm.nodes.get(id)?.instances ?? []) for (const a of inst.waits ?? []) {
    const seat = sm.frames.get(inst.id)?.offset ?? ZERO;
    const start = add(seat, a.legs[0] ?? ZERO);
    const h = hingeOf(sm, a.rocking ? a.hinge : null);
    const rotation = h ? internRotOf(memo, { matrix: turnMatrix(h.axis, h.origin, h.angle * Math.PI / 180), pivot: h.origin, part: h.part, local: h.local, axis: h.axis }) : undefined;
    for (const p of a.occ) waiting.set(p, { start, seat, ...(rotation ? { rotation } : {}) });
  }
  const movedFromZero = new Set<string>();
  const setPose = (p: string, v: Vec3): void => {
    poses.set(p, v);
    if (isZero(v, 1e-6)) movedFromZero.delete(p);
    else movedFromZero.add(p);
  };
  for (const [p, w] of waiting) if (!isZero(w.start, 1e-6)) movedFromZero.add(p);
  if (anyFrameOff) for (const [p, rid] of sm.instanceOf) if (!waiting.has(p)) {
    const off = sm.frames.get(rid)?.offset;
    if (off && !isZero(off, 1e-6)) movedFromZero.add(p);
  }
  const stillWaiting = new Set(waiting.keys());
  const home = new Map<string, string>();
  const after = new Map<string, ReadonlyMap<string, Vec3>>();
  const before = new Map<string, ReadonlyMap<string, Vec3>>();
  const initial = (p: string): Vec3 => waiting.get(p)?.start ?? sm.frames.get(sm.instanceOf.get(p) ?? '')?.offset ?? ZERO;
  const poseOf = (p: string): Vec3 => poses.get(p) ?? initial(p);
  const placeOf = (p: string): Vec3 => stillWaiting.has(p) ? waiting.get(p)?.seat ?? ZERO : poseOf(p);
  const graph = model.graph;
  const fasteners = (p: string): boolean => !!sm.sample.seat(p)?.fastener?.head;
  const threadOf = (occ: readonly string[], unit: ReadonlySet<string>): string | undefined => {
    const intoUnit = [...new Set(occ.flatMap(threadsInto))].filter(q => unit.has(q) && poses.has(q));
    return intoUnit.length === 1 ? intoUnit[0] : undefined;
  };
  const frameOf = (rid: string | undefined): Vec3 => (rid ? sm.frames.get(rid)?.offset : undefined) ?? ZERO;
  const steps = model.steps ?? [];
  const states = model.states;
  const joinsById = model.joinsById ?? new Map(graph.joins.map(j => [j.id, j]));
  const firstStepAt = model.firstStepAt ?? (() => {
    const m = new Map<string, number>();
    steps.forEach((st, i) => {
      if (!m.has(st.join)) m.set(st.join, i);
    });
    return m;
  })();
  const shownBefore = (join: string, parts: readonly string[]): boolean => {
    const at = firstStepAt.get(join) ?? -1;
    const prev = at > 0 ? steps[at - 1] : undefined;
    const state = prev && prev.stage === steps[at]?.stage ? states?.get(prev.key) : undefined;
    return !!state && parts.length > 0 && parts.every(p => state.finish.has(p));
  };
  const playing = new Map<string, StepState>();
  for (const st of steps) if (st.kind === 'taught') {
    const state = states?.get(st.key);
    const key = `${st.join}|${state?.played?.id}`;
    if (state?.played && !playing.has(key)) playing.set(key, state);
  }
  const holdingSetOf = (join: string, instance: string): PartSet => {
    const base = asPartSet(sm.present.get(`${join}|${instance}`));
    const state = playing.get(`${join}|${instance}`);
    if (!state || !base.size) return base;
    const shownStart = asPartSet(state.start);
    const shownPs = state.hiddenInstalled?.size ? shownStart.union(state.hiddenInstalled) : shownStart;
    return base.isSubsetOf(shownPs) ? base : new BitBuilder(undefined, base.table).addIntersection(base, shownPs).freeze();
  };
  const fastenerAt = new Map<string, Fastener>();
  const fastener = (p: string): Fastener => into(fastenerAt, p, () => ({}));
  const threadsInto = (p: string): string[] => {
    const mate = fastenerAt.get(p)?.declared?.mate;
    return [...new Set([...model.threadsInto?.(p) ?? [], ...mate ? [mate] : []])];
  };
  const stands = (p: string, state: FastenerState): Vec3 | undefined => fastenerAt.get(p)?.state === state ? fastenerAt.get(p)?.off : undefined;
  let hasDeclared = false;
  for (const node of sm.nodes.values()) for (const inst of node.instances) for (const a of inst.arrivals) {
    if (a.threadedOnto && a.threadAxis && a.occ[0]) {
      fastener(a.threadDriver ?? a.occ[0]).declared = { mate: a.threadedOnto, axis: a.threadAxis };
      hasDeclared = true;
    }
    if (a.held) for (const p of a.occ) fastener(p).threads = threadsInto(p);
  }
  model.walk.forEach((id, at) => {
    for (const inst of sm.nodes.get(id)?.instances ?? []) for (const a of inst.arrivals) if (a.kind === 'retighten' && a.dir) for (const p of a.occ) {
      const f = fastenerAt.get(p);
      if (f?.threads && !f.home) f.home = { off: scale(a.dir, a.distance), until: at };
    }
  });
  const receiverPresent = (p: string, inst: Instance, arrival: Arrival, externalOnly = false): boolean => {
    const present = new Set([...inst.baseParts, ...inst.startParts, ...inst.arrivals.filter(b => b.order <= arrival.order).flatMap(b => b.occ)]);
    if (externalOnly) for (const q of arrival.occ) present.delete(q);
    return (fastenerAt.get(p)?.threads ?? []).some(q => present.has(q));
  };
  const installedIntoThreadBeforeRetighten = (p: string, from: number): boolean => model.walk.slice(from + 1, Math.max(from + 1, fastenerAt.get(p)?.home?.until ?? -1))
    .some(id => sm.nodes.get(id)?.instances.some(inst => inst.arrivals.some(b => b.kind === 'unit' && b.occ.includes(p) && (!fastenerAt.get(p)?.threads?.length || receiverPresent(p, inst, b, true)))));
  const short = (p: string): Vec3 | undefined => fastenerAt.get(p)?.short;
  const extra: Operation[] = [];
  const scenes = new Map<string, { poses: Map<string, Vec3>; turns: Map<string, FrameRotation>; fasteners: Map<string, Fastener> }>();
  const saveScene = (instId: string, parts: readonly string[], poseFor: (p: string) => Vec3, turnMap: Pick<ReadonlyMap<string, FrameRotation>, 'get'>): void => {
    scenes.set(instId, {
      poses: new Map(parts.map(p => [p, poseFor(p)])), turns: new Map(parts.flatMap(p => {
        const r = turnMap.get(p);
        return r ? [[p, r] as [string, FrameRotation]] : [];
      })), fasteners: new Map(parts.flatMap(p => {
        const f = fastenerAt.get(p);
        return f ? [[p, structuredClone(f)] as [string, Fastener]] : [];
      }))
    });
  };
  const canMemoSample = !!memo && model.staticPhysical === true && !(sm.sample.narration?.size);
  const forEachMovedIn = (ps: PartSet, visit: (p: string) => void): void => {
    if (!movedFromZero.size) return;
    if (movedFromZero.size <= ps.size) { for (const p of movedFromZero) if (ps.has(p)) visit(p); }
    else for (const p of ps) if (movedFromZero.has(p)) visit(p);
  };
  const displacedFromSet = (frame: Vec3, presentSet: PartSet): [string, Vec3][] => {
    const out: [string, Vec3][] = [];
    if (isExactZero(frame)) forEachMovedIn(presentSet, p => out.push([p, sub(poseOf(p), frame)]));
    else for (const p of presentSet) {
      const rel = sub(poseOf(p), frame);
      if (!isZero(rel, 1e-6)) out.push([p, rel]);
    }
    return sortDisplaced(out);
  };
  const canonMetaOf = (canonId: number, instances: readonly Instance[]): CanonMeta => into((memo as OpMemo).canonMeta, canonId, () => {
    const anchors: (string | undefined)[] = [];
    const fastenerArrivals: { instIdx: number; arrIdx: number; mates: readonly string[]; unit: ReadonlySet<string> }[] = [];
    let hasArrivals = false;
    instances.forEach((inst, instIdx) => {
      anchors.push(inst.origin.find(p => !fasteners(p)) ?? inst.baseParts.find(p => !fasteners(p)) ?? inst.startParts.find(p => !fasteners(p)));
      if (inst.arrivals.length) hasArrivals = true;
      inst.arrivals.forEach((a, arrIdx) => {
        if (a.kind !== 'unit' && a.kind !== 'actuate' && a.occ.length && a.occ.every(fasteners)) {
          const unitSet = new Set([...inst.startParts, ...inst.baseParts, ...inst.arrivals.filter(b => b.order < a.order).flatMap(b => b.occ)]);
          fastenerArrivals.push({ instIdx, arrIdx, mates: [...new Set(a.occ.flatMap(p => model.threadsInto?.(p) ?? []))].filter(q => unitSet.has(q)), unit: unitSet });
        }
      });
    });
    return { anchors, hasArrivals, fastenerArrivals };
  });
  const finishTmpl = (id: string, tmpl: JoinOpTemplate, resultOps: Operation[]): void => {
    for (const d of tmpl.fastenerDeltas) {
      const f = fastener(d.p);
      if (d.state !== undefined) f.state = d.state; else delete f.state;
      if (d.off !== undefined) f.off = d.off; else delete f.off;
      if (d.short !== undefined) f.short = d.short; else delete f.short;
    }
    for (const ac of tmpl.actuateChecks) for (const [p, f] of fastenerAt) if (f.state === 'backed-out' && f.off && !ac.movers.has(p) && ac.instParts.includes(p)) f.leftBehind = true;
    for (const [rid, gap] of tmpl.gaps) gaps.set(rid, gap);
    for (const pr of tmpl.problems) problems.push(pr.sample !== undefined ? { ...pr, sample: sm.sample.label } : pr);
    ops.set(id, resultOps);
    after.set(id, poses.view());
    rotationsAfter.set(id, hasExternalRotation ? rotations.view() : rotView());
  };
  for (let here = 0; here < model.walk.length; here++) {
    const id = model.walk[here] as string, node = sm.nodes.get(id);
    if (!node?.exists) {
      const snap = poses.view();
      before.set(id, snap);
      after.set(id, snap);
      continue;
    }
    if (benchInspection(node.join)) {
      const basePoses = poses.view();
      const baseTurns = rotView();
      const addedPoses = new Map<string, Vec3>();
      const addedTurns = new Map<string, FrameRotation>();
      for (const inst of node.instances) for (const p of inst.startParts) {
        if (!basePoses.has(p) && !addedPoses.has(p)) addedPoses.set(p, frameOf(inst.id));
        const r = sm.frames.get(inst.id)?.rotation;
        if (r) addedTurns.set(p, r);
      }
      const scene = addedPoses.size ? overlay(basePoses, addedPoses) : basePoses;
      const turned = addedTurns.size ? overlay(baseTurns, addedTurns) : baseTurns;
      for (const inst of node.instances) saveScene(inst.id, inst.startParts, p => scene.get(p) ?? frameOf(inst.id), turned);
      before.set(id, scene);
      after.set(id, scene);
      rotationsBefore.set(id, turned);
      rotationsAfter.set(id, turned);
      ops.set(id, []);
      continue;
    }
    const kept = node.lifetime === 'step' ? { poses: new Map(poses), moved: new Set(movedFromZero), rotations: new Map(rotations), rotH1, rotH2, waiting: new Set(stillWaiting), fasteners: new Map([...fastenerAt].map(([p, f]) => [p, structuredClone(f)] as [string, Fastener])) } : null;
    const restoreKept = (): void => {
      if (!kept) return;
      for (const inst of node.instances) saveScene(inst.id, inst.partsAfter, poseOf, rotations);
      restoreMap(poses, kept.poses);
      movedFromZero.clear();
      for (const p of kept.moved) movedFromZero.add(p);
      restoreMap(fastenerAt, kept.fasteners);
      restoreMap(rotations, kept.rotations);
      rotH1 = kept.rotH1;
      rotH2 = kept.rotH2;
      stillWaiting.clear();
      for (const p of kept.waiting) stillWaiting.add(p);
    };
    if (kept) for (const inst of node.instances) {
      const scene = scenes.get(inst.id);
      for (const p of inst.partsAfter) {
        setPose(p, scene?.poses.get(p) ?? frameOf(inst.id));
        const r = scene?.turns.get(p);
        if (r) setRotation(p, r); else delRotation(p);
        if (scene) {
          const f = scene.fasteners.get(p);
          if (f) fastenerAt.set(p, structuredClone(f));
          else fastenerAt.delete(p);
        }
      }
    }
    for (const inst of node.instances) for (const p of inst.startParts) if (!poses.has(p)) {
      setPose(p, waiting.get(p)?.start ?? frameOf(inst.id));
      home.set(p, inst.id);
      const turned = waiting.get(p)?.rotation;
      if (turned) setRotation(p, turned);
    }
    const beforePoses = poses.view();
    const beforeRots = hasExternalRotation ? turnsNow() : rotView();
    before.set(id, beforePoses);
    rotationsBefore.set(id, beforeRots);
    const teaching = model.teachingByJoin ? model.teachingByJoin.get(id) : teachingOf(graph, id, joinsById.get(id));
    if (!node.instances.some(i => i.arrivals.length) && !teaching?.feed) {
      ops.set(id, EMPTY_OPS);
      after.set(id, beforePoses);
      rotationsAfter.set(id, hasExternalRotation ? rotations.view() : beforeRots);
      restoreKept();
      continue;
    }
    const canonId = canMemoSample && !kept ? model.canonIds?.get(id) : undefined;
    let localKey: string | null = null;
    let holdsByInst: Map<string, PartSet> | null = null;
    let holdsList: PartSet[] | null = null;
    let variantKey: string | null = null;
    if (canonId !== undefined && memo) {
      const cmeta = canonMetaOf(canonId, node.instances);
      const keyParts: string[] = [String(canonId)];
      const copyExtra: number[] = [];
      const instFrames: Vec3[] = [];
      let copyBits = 0;
      let copyCount = 0;
      let refIssue = false;
      for (let ii = 0; ii < node.instances.length; ii++) {
        const inst = node.instances[ii] as Instance;
        const anc = cmeta.anchors[ii];
        const fi = sm.frames.get(inst.id);
        const fOff = fi?.offset ?? ZERO;
        const ancAt = anc ? placeOf(anc) : fOff;
        instFrames.push(ancAt);
        keyParts.push(fi ? `${fi.kind[0] ?? ''}:${vecKey(fOff)}:${rotIdOf(memo, fi.rotation)}:${fi.authoredOffset ? 1 : 0}` : '', anc ? `${vecKey(ancAt)}:${rotIdOf(memo, rotationOf(anc))}` : '');
        for (const a of inst.arrivals) {
          const copied = isCopy(sm.copies, id, inst.id, a.order) ? 1 : 0;
          if (copyCount < 30) copyBits |= copied << copyCount; else copyExtra.push(copied);
          copyCount++;
          if (a.kind === 'unit' && a.unit) {
            const uf = sm.frames.get(a.unit);
            const benchSeen = !a.startLegs && uf?.kind === 'bench' && shownBefore(id, a.occ) ? 1 : 0;
            keyParts.push(uf ? `${uf.kind[0] ?? ''}:${vecKey(uf.offset)}:${uf.authoredOffset ? 1 : 0}:${benchSeen}` : '');
          }
          if ((a.kind === 'unit' || a.kind === 'actuate') && a.occ.some(p => sm.owner.get(p)?.role === 'reference')) {
            refIssue = true;
            break;
          }
          if (a.occ.length) {
            const p0 = poseOf(a.occ[0] as string);
            const r0 = rotationOf(a.occ[0] as string);
            const r0Id = rotIdOf(memo, r0);
            let diff = '';
            for (let k = 1; k < a.occ.length; k++) {
              const p = a.occ[k] as string;
              const v = poseOf(p);
              const r = rotationOf(p);
              if (!optVecEq(v, p0)) diff += `,p${k}=${vecKey(v)}`;
              if (r !== r0) {
                const rid = rotIdOf(memo, r);
                if (rid !== r0Id) diff += `,r${k}=${rid}`;
              }
            }
            keyParts.push(`${vecKey(p0)}|${r0Id}${diff}`);
            for (let k = 0; k < a.occ.length; k++) {
              const p = a.occ[k] as string, f = fastenerAt.get(p);
              if (!f) continue;
              const h = f.home;
              let fk = `f${k}:${f.state ?? ''}:${f.off ? vecKey(f.off) : ''}:${f.leftBehind ? 1 : 0}:${f.short ? vecKey(f.short) : ''}:${f.declared ? `${f.declared.mate}@${vecKey(f.declared.axis)}` : ''}`;
              if (h && h.until > here) {
                const rp = a.held || (a.kind === 'unit' && f.state === 'held') ? (receiverPresent(p, inst, a) ? 1 : 0) : 0;
                const itbr = a.held && !rp ? (installedIntoThreadBeforeRetighten(p, here) ? 1 : 0) : 0;
                fk += `:h${vecKey(h.off)},${rp},${itbr},${f.threads?.length ? 1 : 0}`;
              }
              keyParts.push(fk);
            }
          }
        }
        if (refIssue) break;
      }
      if (!refIssue) {
        for (const fa of cmeta.fastenerArrivals) {
          if (!fa.mates.length && !hasDeclared) continue;
          const a = (node.instances[fa.instIdx] as Instance).arrivals[fa.arrIdx] as Arrival;
          const declMates: string[] = [];
          if (hasDeclared) for (const p of a.occ) {
            const m = fastenerAt.get(p)?.declared?.mate;
            if (m && fa.unit.has(m) && !fa.mates.includes(m)) declMates.push(m);
          }
          let found: string | null = null, count = 0;
          for (const q of declMates.length ? [...fa.mates, ...declMates] : fa.mates) if (poses.has(q)) {
            found = q;
            count++;
          }
          if (count === 1 && found) keyParts.push(`t${fa.instIdx}.${fa.arrIdx}=${found}:${vecKey(placeOf(found))}`);
        }
        keyParts.push(`c${copyBits}${copyExtra.length ? '.' + copyExtra.join('') : ''}`);
        localKey = keyParts.join('\u0001');
        holdsByInst = new Map();
        holdsList = [];
        for (const inst of node.instances) {
          const hps = holdingSetOf(id, inst.id);
          holdsByInst.set(inst.id, hps);
          holdsList.push(hps);
        }
        const dispParts: string[] = [];
        for (let ii = 0; ii < node.instances.length; ii++) {
          const hps = holdsList[ii] as PartSet, fr = instFrames[ii] as Vec3;
          if (isExactZero(fr)) {
            const hits: string[] = [];
            forEachMovedIn(hps, p => hits.push(p));
            if (hits.length) {
              hits.sort();
              for (const p of hits) dispParts.push(`${ii}:${p}=${vecKey(poseOf(p))}`);
            }
          } else for (const p of hps) dispParts.push(`${ii}:${p}=${vecKey(poseOf(p))}`);
        }
        variantKey = `${holdsList.map(h => psIdOf(memo, h)).join(',')}|${rotStateId()}|${hasExternalRotation ? 1 : 0}|${dispParts.join(';')}`;
        const tmpl = memo.byJoin.get(id)?.get(localKey);
        if (tmpl) {
          const exactOps = tmpl.variants.get(variantKey);
          if (exactOps) {
            for (const [p, v] of tmpl.finalPoses) setPose(p, v);
            for (const [p, r] of tmpl.finalRots) if (r) setRotation(p, r); else delRotation(p);
            for (const p of tmpl.movedParts) stillWaiting.delete(p);
            for (const [p, rid] of tmpl.homeUpdates) home.set(p, rid);
            finishTmpl(id, tmpl, exactOps);
            continue;
          }
          const clonedList: Operation[] = [];
          const groupRotSnaps = new Map<number, Map<string, FrameRotation>>();
          const groupBasePres = new Map<number, { ps: PartSet; disp: [string, Vec3][] }>();
          let winInst = '', winOrder = -1;
          const winEnds: { movers: readonly string[]; end: Vec3; kind: Operation['kind']; instId: string }[] = [];
          const flushWindow = (): void => {
            for (const e of winEnds) for (const p of e.movers) {
              setPose(p, e.end);
              stillWaiting.delete(p);
              if (e.kind !== 'actuate') home.set(p, e.instId);
            }
            winEnds.length = 0;
          };
          for (let oi = 0; oi < tmpl.ops.length; oi++) {
            const t = tmpl.ops[oi] as Operation, meta = tmpl.meta[oi] as OpMeta;
            if (meta.instId !== winInst || meta.order !== winOrder) {
              flushWindow();
              winInst = meta.instId;
              winOrder = meta.order;
            }
            const rotSnap = into(groupRotSnaps, meta.groupId, () => turnsNow(meta.turnMovers, meta.movingRot));
            const basePres = into(groupBasePres, meta.groupId, () => {
              let ps = holdsByInst?.get(meta.instId) ?? EMPTY_PART_SET;
              if (meta.addPresent.length) ps = ps.union(meta.addPresent);
              if (meta.delPresent.length) ps = ps.without(meta.delPresent);
              return { ps, disp: displacedFromSet(t.frame, ps) };
            });
            let opPs = basePres.ps, disp = basePres.disp;
            if (meta.waitEdits.length || meta.concurrentDel.length) {
              const dMap = new Map<string, Vec3>(disp);
              const addedP: string[] = [];
              const seenP = new Set<string>();
              for (const we of meta.waitEdits) {
                if (we.onlyIfAbsent && (opPs.has(we.p) || seenP.has(we.p))) continue;
                addedP.push(we.p);
                seenP.add(we.p);
                const rel = sub(we.at, t.frame);
                if (!we.dropZero || !isZero(rel, 1e-6)) dMap.set(we.p, rel); else dMap.delete(we.p);
              }
              if (addedP.length) opPs = opPs.union(addedP);
              if (meta.concurrentDel.length) {
                opPs = opPs.without(meta.concurrentDel);
                for (const p of meta.concurrentDel) dMap.delete(p);
              }
              disp = sortDisplaced([...dMap]);
            }
            const clone: Operation = { ...t, present: presentArray(opPs, presentCache), displaced: disp, ...(t.rotations ? { rotations: rotSnap } : {}) };
            for (const [p, r] of meta.turnOverrides) setTurn(clone, p, r);
            const partSig = operationParts.get(t);
            if (partSig !== undefined) operationParts.set(clone, partSig);
            clonedList.push(clone);
            for (const [p, r] of meta.rotDeltas) if (r) setRotation(p, r); else delRotation(p);
            winEnds.push({ movers: t.movers, end: meta.endPose, kind: meta.endKind, instId: meta.instId });
          }
          flushWindow();
          tmpl.variants.set(variantKey, clonedList);
          finishTmpl(id, tmpl, clonedList);
          continue;
        }
      }
    }
    const list: Operation[] = [];
    const probStart = problems.length;
    const recordMeta = localKey !== null;
    const opMetas = recordMeta ? new Map<Operation, OpMeta>() : null;
    const joinGaps: [string, Vec3][] = [];
    const preFasteners = new Map<string, { existed: boolean; state: FastenerState | undefined; off: Vec3 | undefined; short: Vec3 | undefined }>();
    const snapshotFastener = (p: string): void => {
      if (recordMeta && !preFasteners.has(p)) {
        const f = fastenerAt.get(p);
        preFasteners.set(p, { existed: !!f, state: f?.state, off: f?.off, short: f?.short });
      }
    };
    const actuateChecks: { instParts: readonly string[]; movers: ReadonlySet<string> }[] = [];
    const finalPoses = new Map<string, Vec3>();
    const finalRots = new Map<string, FrameRotation | undefined>();
    const movedParts = new Set<string>();
    const homeUpdates = new Map<string, string>();
    let nextGroupId = 0;
    for (const inst of node.instances) {
      let holdsPs: PartSet | undefined;
      const holding = (): PartSet => holdsPs ??= holdsByInst?.get(inst.id) ?? holdingSetOf(id, inst.id);
      const anchors = [...inst.origin, ...inst.baseParts, ...inst.startParts].filter(p => !fasteners(p));
      const anchor = anchors[0];
      const frame: Vec3 = anchor ? placeOf(anchor) : (sm.frames.get(inst.id)?.offset ?? ZERO);
      const bodyAnchors = new Map<string, string>();
      for (const p of anchors) {
        const body = registrationOf(sm.sample, p);
        if (!bodyAnchors.has(body)) bodyAnchors.set(body, p);
      }
      const anchorOf = (a: Arrival): string | undefined => stateMove(a) ? bodyAnchors.get(registrationOf(sm.sample, a.occ[0] ?? '')) ?? anchor : anchor;
      const byOrder = new Map<number, Arrival[]>();
      for (const a of inst.arrivals) pushTo(byOrder, a.order, a);
      for (const order of [...byOrder.keys()].sort((x, y) => x - y)) {
        const group = (byOrder.get(order) ?? []).sort((x, y) => x.sub - y.sub);
        const ends: [string[], Vec3, Operation['kind'], Vec3, FastenerState | undefined][] = [];
        for (const a of group) {
          if (recordMeta) for (const p of a.occ) snapshotFastener(p);
          const seen = !!a.startLegs || (a.kind === 'unit' && !!a.unit && sm.frames.get(a.unit)?.kind === 'bench' && shownBefore(id, a.occ));
          const screw = (a.kind === 'unscrew' || a.kind === 'retighten') && a.occ.length === 1 && fastenerAt.get(a.occ[0] ?? '')?.leftBehind ? a.occ[0] ?? '' : '';
          const out = screw ? stands(screw, 'backed-out') : undefined;
          const seat = out ? sub(poseOf(screw), out) : screw && a.kind === 'unscrew' && !stands(screw, 'held') ? poseOf(screw) : undefined;
          const thread = a.kind !== 'unit' && a.kind !== 'actuate' && a.occ.length && a.occ.every(fasteners)
            ? threadOf(a.occ, new Set([...inst.startParts, ...inst.baseParts, ...inst.arrivals.filter(b => b.order < a.order).flatMap(b => b.occ)])) : undefined;
          const own = anchorOf(a), anchorAt = own ? placeOf(own) : frame;
          const at = seat ?? (thread && len(sub(placeOf(thread), anchorAt)) > 1e-9 ? placeOf(thread) : anchorAt);
          const riding = carries(a) && a.occ.some(q => !stands(q, 'backed-out'));
          const transportingShort = a.kind === 'unit' || shortUnitPush(a);
          const offOf = (p: string): Vec3 | undefined => stands(p, 'held') ?? (transportingShort ? short(p) : undefined) ?? (riding ? stands(p, 'backed-out') : undefined);
          const rotation = a.kind === 'actuate' ? rotationOf(a.occ[0] ?? '') : own && !a.approach ? rotationOf(own) : sm.frames.get(inst.id)?.rotation;
          const back = rotation && seen && a.kind === 'unit' && !a.startLegs ? invertRigid(rotation.matrix) : null;
          const poseIn = back ? (p: string): Vec3 => a.occ.includes(p) ? add(at, transformDir(back, sub(poseOf(p), at))) : poseOf(p) : poseOf;
          const offIn = back ? (p: string): Vec3 | undefined => {
            const off = offOf(p);
            return off && a.occ.includes(p) ? transformDir(back, off) : off;
          } : offOf;
          const op = operationOf(sm, id, inst, a, at, poseIn, problems, model.nameOf ?? (p => p), seen, offIn);
          if (!op && a.kind === 'retighten') for (const p of a.occ) if (len(sub(poseOf(p), anchorAt)) <= 1e-6) delete fastenerAt.get(p)?.short;
          if (!op) continue;
          if (model.partOf) operationParts.set(op, a.occ.map(model.partOf).sort().join('+'));
          if ((a.kind === 'unit' || a.kind === 'actuate') && a.occ.some(p => !sameTransform(rotationOf(p), rotationOf(a.occ[0] ?? '')))) {
            problems.push({ code: 'MIXED_POSE', join: id, sample: sm.sample.label, message: `${id}: the moving result contains CAD parts left in different rigid working poses` });
            continue;
          }
          if (a.kind === 'unit' && a.occ.some(p => !sameRotation(rotationOf(p), rotation))) {
            problems.push({ code: 'WORKING_FRAME_MISMATCH', join: id, sample: sm.sample.label, message: `${model.nameOf?.(a.occ[0] ?? '') ?? id}: turn the prepared result to the receiver's working orientation before installing it` });
            continue;
          }
          const turnMovers = op.movers;
          op.rotations = turnsNow(turnMovers, rotation);
          const turn = (q: Vec3): Vec3 => rotation ? add(at, transformDir(rotation.matrix, sub(q, at))) : q;
          if (rotation) {
            const asInstalled = op.kind === 'unscrew' || op.kind === 'retighten';
            for (const ph of op.phases) for (const p of asInstalled ? [ph.to] : [ph.from, ph.to]) if (!asInstalled || op.kind === 'unscrew') p.offset = turn(p.offset);
            op.start = op.phases[0]?.from ?? op.start;
            op.end = { ...op.end, offset: asInstalled && op.kind === 'retighten' ? op.end.offset : turn(op.end.offset) };
            if (op.hinge) op.hinge = { ...op.hinge, origin: transformPoint(rotation.matrix, op.hinge.origin), axis: unit(transformDir(rotation.matrix, op.hinge.axis)) };
          }
          if (a.startLegs) {
            const p = elemAt(a.occ, 0);
            const point = sm.sample.seat(p)?.center ?? ZERO;
            const destination = rotation?.matrix ?? IDENTITY;
            const atStart = add(poseOf(p), sub(transformPoint(rotationOf(p)?.matrix ?? IDENTITY, point), transformPoint(destination, point)));
            for (const ph of op.phases) for (const pt of [ph.from, ph.to]) if (pt.fromStart) pt.offset = add(atStart, transformDir(destination, pt.fromStart));
            op.start = elemAt(op.phases, 0).from;
          }
          if (seen && op.phases.length && len(sub(op.start.offset, turn(add(at, a.legs[0] ?? ZERO)))) > 1e-6) op.fromBench = true;
          if (a.kind === 'unit' && a.unit && !a.startLegs && sm.frames.get(a.unit)?.kind === 'bench' && !sm.frames.get(a.unit)?.authoredOffset) {
            const first = a.occ[0] ?? '';
            const gap = sub(turn(add(at, a.legs[0] ?? (a.dir ? scale(a.dir, a.distance) : ZERO))), sub(poseOf(first), offOf(first) ?? ZERO));
            if (len(gap) > 1e-6) {
              gaps.set(a.unit, gap);
              if (recordMeta) joinGaps.push([a.unit, gap]);
            }
          }
          const homeOf = (p: string): { off: Vec3; until: number } | undefined => fastenerAt.get(p)?.home;
          const raw = a.held && op.movers.length && op.movers.every(p => (homeOf(p)?.until ?? -1) > here && (receiverPresent(p, inst, a) || !installedIntoThreadBeforeRetighten(p, here))) ? homeOf(op.movers[0] ?? '')?.off : undefined;
          const inPlace = raw && rotation ? transformDir(rotation.matrix, raw) : raw;
          if (raw && inPlace && op.movers.every(p => {
            const o = homeOf(p)?.off;
            return !!o && len(sub(o, raw)) < 1e-9;
          })) {
            const last = op.phases[op.phases.length - 1];
            if (last) op.phases[op.phases.length - 1] = { ...last, to: { ...last.to, offset: add(last.to.offset, inPlace) }, label: 'put in, held out of its thread' };
            op.end = { ...op.end, offset: add(op.end.offset, inPlace) };
            for (const p of op.movers) Object.assign(fastener(p), { state: 'held', off: inPlace });
          }
          const reachesThread = (p: string): boolean => a.kind === 'unit' && fastenerAt.get(p)?.state === 'held' && (homeOf(p)?.until ?? -1) > here && (!fastenerAt.get(p)?.threads?.length || receiverPresent(p, inst, a));
          const standing = carries(a) ? op.movers.filter(p => !!stands(p, 'held') || (riding && !!stands(p, 'backed-out')) || reachesThread(p)) : [];
          if (transportingShort) for (const p of op.movers) if (short(p) && !standing.includes(p)) standing.push(p);
          const turnedOut = op.phases.some(ph => ph.kind === 'turn') ? standing.filter(p => !!offOf(p)) : [];
          if (turnedOut.length) problems.push({ code: turnedOut.some(p => !!short(p)) ? 'SHORT_MEMBER_TURN' : 'HELD_STANDOFF_TURN', join: id, sample: sm.sample.label, warning: true, message: `${id} turns a unit whose retained members (${[...new Set(turnedOut.map(p => model.nameOf?.(p) ?? p))].slice(0, 3).join(', ')}) stand away from their seats: loose, they turn with it`, alternatives: [turnedOut.some(p => !!short(p)) ? 'push the staged members home before the turn' : 'retighten them before the turn', 'move the unit in a straight line instead'] });
          const byOff = new Map<string, { off: Vec3; movers: string[]; already: boolean; state: FastenerState | undefined }>();
          for (const p of standing) {
            const now = offOf(p);
            const rawOff = homeOf(p)?.off ?? ZERO;
            const off = now ?? (rotation ? transformDir(rotation.matrix, rawOff) : rawOff);
            const state = fastenerAt.get(p)?.state;
            into(byOff, `${off.map(v => Math.round(v * 1e6) / 1e6).join(',')}|${now ? 'out' : 'in'}|${state}`, () => ({ off, movers: [], already: !!now, state })).movers.push(p);
          }
          [...byOff.values()].forEach(({ off, movers, already, state }, n) => {
            const held: Operation = { ...op, key: `${op.key}|held${n ? n + 1 : ''}`, movers, ...(state ? { fastenerState: state } : {}), ...(op.rotations ? { rotations: op.rotations instanceof Snapshot ? op.rotations : new Map(op.rotations) } : {}), phases: op.phases.map(ph => ({ ...ph, from: { ...ph.from }, to: { ...ph.to } })) };
            const outAt = (atPose: Pose): Vec3 => already && op.hinge && Math.abs(atPose.angle) > 1e-12 ? transformDir(turnMatrix(op.hinge.axis, ZERO, atPose.angle), off) : off;
            if (already || a.short) for (const ph of held.phases) {
              ph.from = { ...ph.from, offset: add(ph.from.offset, outAt(ph.from)) };
              ph.to = { ...ph.to, offset: add(ph.to.offset, outAt(ph.to)) };
            }
            else {
              const last = held.phases[held.phases.length - 1];
              if (last) last.to = { ...last.to, offset: add(last.to.offset, off) };
            }
            held.end = { ...held.end, offset: add(held.end.offset, outAt(held.end)) };
            held.start = held.phases[0]?.from ?? held.start;
            for (const p of movers) if (!short(p)) fastener(p).off = outAt(held.end);
            extra.push(held);
          });
          if (standing.length) op.movers = op.movers.filter(p => !standing.includes(p));
          const addPresent: string[] = [], delPresent: string[] = [];
          for (const b of inst.arrivals) {
            if (b.order < a.order || (b.order === a.order && b.stackScrew && b.stackScrew === a.stackScrew && b.sub < a.sub)) addPresent.push(...b.occ);
            if (b.order === a.order && ((b.kind === 'leave') !== (a.kind === 'leave') || (b !== a && registrationOf(sm.sample, b.occ[0] ?? '') !== registrationOf(sm.sample, a.occ[0] ?? '')))) delPresent.push(...b.occ);
          }
          delPresent.push(...op.movers);
          let opPs = holding();
          if (addPresent.length) opPs = opPs.union(addPresent);
          if (delPresent.length) opPs = opPs.without(delPresent);
          op.present = presentArray(opPs, presentCache);
          op.displaced = displacedFromSet(op.frame, opPs);
          if (isCopy(sm.copies, id, inst.id, a.order)) op.copy = true;
          const groupId = nextGroupId++;
          for (const one of [op, ...extra.splice(0)]) {
            if (one !== op) {
              one.present = op.present;
              one.displaced = op.displaced;
              if (op.copy) one.copy = true;
            }
            if (!one.movers.length) continue;
            opPresentSet.set(one, opPs);
            const decl = one.movers.length === 1 ? fastenerAt.get(one.movers[0] ?? '')?.declared : undefined;
            if (decl) {
              one.threadedOnto = decl.mate;
              one.threadAxis = decl.axis;
            }
            retainedThreadContact(one, sm);
            list.push(one);
            for (const p of one.movers) if (a.short && !a.unit) fastener(p).short = sub(one.end.offset, one.frame);
            else if ((a.kind === 'push' && !a.unit) || a.kind === 'unscrew') delete fastenerAt.get(p)?.short;
            for (const f of a.kind === 'actuate' || a.kind === 'retighten' ? one.movers.map(p => fastenerAt.get(p)) : []) if (f?.short) {
              const o = a.kind === 'actuate' ? add(f.short, sub(one.end.offset, one.start.offset)) : sub(one.end.offset, anchorAt);
              if (len(o) <= 1e-6) delete f.short;
              else f.short = o;
            }
            const rotDeltas: [string, FrameRotation | undefined][] = [];
            for (const p of one.movers) {
              const rawR = rotationAt(one, p, one.end);
              const r = rawR ? internRotOf(memo, rawR) : undefined;
              if (r) setRotation(p, r); else delRotation(p);
              if (recordMeta) {
                rotDeltas.push([p, r]);
                finalRots.set(p, r);
              }
            }
            const endState = fastenerTransition(a);
            if (opMetas) opMetas.set(one, { instId: inst.id, order, groupId, turnMovers, movingRot: rotation, addPresent, delPresent, waitEdits: [], concurrentDel: [], turnOverrides: [], rotDeltas, endPose: one.end.offset, endKind: one.kind, endFrame: one.frame, endState });
            ends.push([one.movers, one.end.offset, one.kind, one.frame, endState]);
          }
        }
        for (const [movers, , kind] of ends) if (kind === 'actuate') {
          if (recordMeta) actuateChecks.push({ instParts: inst.partsAfter, movers: new Set(movers) });
          for (const [p, f] of fastenerAt) if (f.state === 'backed-out' && f.off && !movers.includes(p) && inst.partsAfter.includes(p)) f.leftBehind = true;
        }
        for (const [movers, end, kind, seat, state] of ends) for (const p of movers) {
          setPose(p, end);
          stillWaiting.delete(p);
          if (kind !== 'actuate') home.set(p, inst.id);
          if (state) fastener(p).state = state;
          if (kind === 'retighten') delete fastener(p).off;
          if (kind === 'unscrew') fastener(p).off = sub(end, seat);
          if (recordMeta) {
            finalPoses.set(p, end);
            movedParts.add(p);
            if (kind !== 'actuate') homeUpdates.set(p, inst.id);
          }
        }
      }
    }
    const inputCount = joinsById.get(id)?.inputs?.length ?? 0;
    for (const [key, n] of Object.entries(teaching?.feed ?? {})) if (Number(key) >= inputCount || list.some(op => op.input === Number(key) && op.phases.length <= n)) {
      problems.push({ code: 'BAD_TEACHING', join: id, sample: sm.sample.label, message: `teaching.feed input ${key} needs an existing input and at least one assembly phase after its ${n} feeding phases` });
    }
    const played = list.filter(op => !op.copy);
    if (played.length) {
      const nameOf = model.nameOf ?? (p => p);
      resolveMagazineQueues(played, sm, problems, nameOf, graph, joinsById.get(id));
      const insts = new Set(played.map(op => op.instance));
      const planFor = (group: Operation[]): Beat[] => model.planner ? model.planner.sampleBeats(group, teaching) : beatsOf(group, teaching, model.segmentOf);
      const groups: InstanceBeats[] = insts.size === 1
        ? [{ group: played, beats: planFor(played) }]
        : [...insts].map(inst => { const group = played.filter(op => op.instance === inst); return { group, beats: planFor(group) }; });
      timedThreads(list, groups);
      waitingParts(groups, opPresentSet, presentCache, opMetas);
      concurrentPathsApart(played, groups, teaching, sm, problems, nameOf, opPresentSet, presentCache, opMetas);
      pushedApart(played);
      parallelStacksApart(played, groups, sm, problems, nameOf);
    }
    if (recordMeta && localKey !== null && variantKey !== null && memo && opMetas) {
      const addedProblems = problems.slice(probStart);
      if (addedProblems.every(p => p.warning === true)) {
        const fastenerDeltas: FastenerDelta[] = [];
        for (const [p, pre] of preFasteners) {
          const cur = fastenerAt.get(p);
          if (cur && (!pre.existed || cur.state !== pre.state || !optVecEq(cur.off, pre.off) || !optVecEq(cur.short, pre.short))) fastenerDeltas.push({ p, state: cur.state, off: cur.off, short: cur.short });
        }
        into(memo.byJoin, id, () => new Map()).set(localKey, {
          ops: list, meta: list.map(op => must(opMetas.get(op), 'recorded operation meta')), gaps: joinGaps, problems: addedProblems, fastenerDeltas, actuateChecks,
          finalPoses: [...finalPoses], finalRots: [...finalRots], movedParts: [...movedParts], homeUpdates: [...homeUpdates], variants: new Map([[variantKey, list]]),
        });
      }
    }
    ops.set(id, list);
    after.set(id, poses.view());
    rotationsAfter.set(id, hasExternalRotation ? rotations.view() : rotView());
    restoreKept();
  }
  return { ops, problems, initial, after, before, gaps };
}

interface InstanceBeats { group: Operation[]; beats: Beat[] }

const updateOpPresent = (op: Operation, opPresentSet: WeakMap<Operation, PartSet> | undefined, presentCache: WeakMap<PartSet, string[]> | undefined, next: (ps: PartSet) => PartSet, fallback: () => string[]): void => {
  const prev = opPresentSet?.get(op);
  if (prev && presentCache) {
    const ps = next(prev);
    opPresentSet?.set(op, ps);
    op.present = presentArray(ps, presentCache);
  }
  else op.present = fallback();
};

function waitingParts(groups: readonly InstanceBeats[], opPresentSet?: WeakMap<Operation, PartSet>, presentCache?: WeakMap<PartSet, string[]>, opMetas?: Map<Operation, OpMeta> | null): void {
  const applyDisplaced = (op: Operation, entries: Iterable<readonly [string, Vec3]>, dropZero = true): void => {
    const list = [...entries].filter(([p]) => !op.movers.includes(p));
    if (!list.length) return;
    const ids = list.map(([p]) => p);
    updateOpPresent(op, opPresentSet, presentCache, ps => ps.union(ids), () => [...new Set([...op.present, ...ids])].sort());
    const displaced = new Map(op.displaced);
    for (const [p, at] of list) {
      const rel = sub(at, op.frame);
      if (!dropZero || !isZero(rel, 1e-6)) displaced.set(p, rel);
      else displaced.delete(p);
    }
    op.displaced = sortDisplaced([...displaced]);
  };
  const recordTurn = (op: Operation, meta: OpMeta | undefined, p: string, r: FrameRotation | undefined): void => {
    if (r) {
      meta?.turnOverrides.push([p, r]);
      setTurn(op, p, r);
    }
  };
  for (const { group, beats } of groups) {
    const moverRot = new Map<string, FrameRotation>();
    const fromBenchOps = group.filter(next => next.fromBench);
    const moved = new Map<string, { at: Vec3; instance: string }>();
    for (const op of group) for (const p of op.movers) if (!moverRot.has(p)) {
      const r = op.rotations?.get(p);
      if (r) moverRot.set(p, r);
    }
    for (const [i, beat] of beats.entries()) {
      const ahead: [string, Vec3][] = [];
      const seen = new Set(beat.moves.flatMap(m => m.ops.flatMap(op => op.movers)));
      for (let k = i + 1; beats[k]?.continues; k++) {
        const next = beats[k] as Beat;
        for (const m of next.moves) for (const op of m.ops) if (op.kind !== 'actuate') {
          const at = (next.kind === 'magazine' ? op.stack?.unstaged : undefined) ?? op.phases[m.phase]?.from.offset;
          if (at) for (const p of op.movers) if (!seen.has(p) && !moved.has(p)) {
            seen.add(p);
            ahead.push([p, at]);
          }
        }
      }
      if (beat.kind === 'magazine') {
        for (const move of beat.moves) for (const op of move.ops) {
          const meta = opMetas?.get(op), queued: [string, Vec3][] = [];
          for (const next of move.ops) if (next.instance === op.instance && next.input === op.input && next.stack?.screw === op.stack?.screw && next.sub > op.sub) {
            for (const p of next.movers) {
              queued.push([p, next.start.offset]);
              if (meta && !op.movers.includes(p)) meta.waitEdits.push({ p, at: next.start.offset, dropZero: false });
              recordTurn(op, meta, p, next.rotations?.get(p));
            }
          }
          applyDisplaced(op, queued, false);
          for (const [p, at] of ahead) if (!op.movers.includes(p)) {
            meta?.waitEdits.push({ p, at, dropZero: true });
            recordTurn(op, meta, p, moverRot.get(p));
          }
          applyDisplaced(op, ahead);
          for (const p of op.movers) moved.set(p, { at: op.end.offset, instance: op.instance });
        }
        continue;
      }
      beat.moves.forEach((move, slot) => {
        const later: [string, Vec3][] = [];
        for (const next of beat.moves.slice(slot + 1)) for (const op of next.ops) if (op.kind !== 'actuate') {
          const at = op.phases[next.phase]?.from.offset;
          if (at) for (const p of op.movers) if (!moved.has(p)) later.push([p, at]);
        }
        later.push(...ahead);
        for (const op of move.ops) {
          const meta = opMetas?.get(op);
          const extra = new Map<string, Vec3>();
          const curPs = opPresentSet?.get(op);
          const hasP = (p: string): boolean => curPs ? curPs.has(p) : op.present.includes(p);
          for (const next of fromBenchOps) for (const p of next.movers) if (!op.movers.includes(p)) {
            const at = moved.get(p)?.at ?? next.start.offset;
            meta?.waitEdits.push({ p, at, dropZero: true, onlyIfAbsent: true });
            if (!hasP(p)) extra.set(p, at);
          }
          for (const [p, at] of later) if (!op.movers.includes(p)) {
            extra.set(p, at);
            meta?.waitEdits.push({ p, at, dropZero: true });
            recordTurn(op, meta, p, moverRot.get(p));
          }
          for (const [p, m] of moved) if (m.instance !== op.instance && !op.movers.includes(p) && !hasP(p)) extra.set(p, m.at);
          applyDisplaced(op, extra);
        }
        for (const op of move.ops) {
          const end = op.phases[move.phase]?.to.offset;
          if (end) for (const p of op.movers) moved.set(p, { at: end, instance: op.instance });
        }
      });
    }
  }
}

export function playedPose(ph: Pick<Phase, 'from' | 'to'> & { kind?: Phase['kind'] }, pt: number, screw: ScrewThread | null): Pose {
  const t = Math.min(1, Math.max(0, pt)), delta = sub(ph.to.offset, ph.from.offset);
  const progress = ph.kind === 'turn' ? t : screw ? screwProgress(t, len(delta), screw) : ease(t);
  return { offset: add(ph.from.offset, scale(delta, progress)), angle: ph.from.angle + (ph.to.angle - ph.from.angle) * t };
}
const CHORD_MM = 0.005;
function playedSamples(ph: Pick<Phase, 'from' | 'to'>, screw: ScrewThread | null): number[] {
  const distance = len(sub(ph.to.offset, ph.from.offset));
  const n = screw || distance < 1e-9 ? 1 : Math.max(1, Math.ceil(Math.sqrt((6 * distance) / (8 * CHORD_MM))));
  const out = new Set<number>([0, 1]);
  for (let k = 1; k < n; k++) out.add(k / n);
  const corner = screw ? screwTimeSplit(distance, screw) : null;
  if (corner !== null) out.add(corner);
  return [...out].sort((x, y) => x - y);
}

const strictBoxesMeet = (a: Box, b: Box): boolean => [0, 1, 2].every(i => (a.min[i] as number) < (b.max[i] as number) - 1e-6 && (b.min[i] as number) < (a.max[i] as number) - 1e-6);

function concurrentPathsApart(list: Operation[], groups: readonly InstanceBeats[], teaching: Teaching | undefined, sm: SampleModel, problems: Problem[], nameOf: (p: string) => string, opPresentSet?: WeakMap<Operation, PartSet>, presentCache?: WeakMap<PartSet, string[]>, opMetas?: Map<Operation, OpMeta> | null): void {
  const sameUnitMotion = (a: Operation, b: Operation): boolean => a.phases.length === b.phases.length && JSON.stringify(a.hinge) === JSON.stringify(b.hinge)
    && a.phases.every((ph, i) => {
      const peer = b.phases[i];
      return !!peer && ph.kind === peer.kind && samePose(ph.from, peer.from) && samePose(ph.to, peer.to) && Math.abs(ph.weight - peer.weight) < 1e-9 && !!ph.screwIn === !!peer.screwIn;
    });
  const captiveUnits = new Set(list.filter(op => op.unit && looseFastener(op.fastenerState) && list.some(peer => peer !== op && peer.unit === op.unit && peer.instance === op.instance && peer.input === op.input && peer.order === op.order && !sameUnitMotion(op, peer))).map(op => op.unit));
  const bodyOf = (op: Operation): string => {
    const registered = registrationOf(sm.sample, op.movers[0] ?? '');
    return op.unit && captiveUnits.has(op.unit) ? `unit:${op.unit}:${looseFastener(op.fastenerState) ? `fastener:${op.movers.join('|')}` : `body:${registered}`}` : registered;
  };
  const implicit = (a: Operation, b: Operation): boolean => stateMove(a) && stateMove(b) && a.instance === b.instance && a.input === b.input && a.order === b.order && a.sub === b.sub;
  if (!teaching?.concurrent?.length && !list.some((op, i) => list.slice(i + 1).some(o => implicit(op, o))) && list.every(op => !bodyOf(op))) return;
  const threads = (op: Operation, ph: Phase): boolean => !!unitThreadHinge(op, ph), turns = (op: Operation, ph: Phase): boolean => threads(op, ph) || Math.abs(ph.to.angle - ph.from.angle) > 1e-9 || Math.abs(ph.from.angle) > 1e-9;
  const swept = (op: Operation, ph: Phase): Box | null => {
    let out: Box | null = null;
    for (const p of op.movers) {
      const at = orientedBox(sm, op, p);
      if (!at) continue;
      let box = unionBox(shiftBox(at, ph.from.offset), shiftBox(at, ph.to.offset));
      if (turns(op, ph)) {
        if (op.hinge) {
          const h = op.hinge;
          const reach = Math.max(...boxCorners(at).map(c => len(sub(c, h.origin))));
          const around = (off: Vec3): Box => {
            const o = add(h.origin, off);
            return growBoxBy({ min: o, max: o }, reach);
          };
          box = unionBox(around(ph.from.offset), around(ph.to.offset));
        } else box = growBoxBy(box, len(sub(at.max, at.min)));
      }
      out = out ? unionBox(out, box) : box;
    }
    return out;
  };
  const turnsAt = (a: Operation, b: Operation, at: Pose): { rotations?: Map<string, FrameRotation> } => {
    const own = b.movers.map(p => [p, rotationAt(b, p, at)] as const);
    return own.every(([p, r]) => sameTransform(r, a.rotations?.get(p))) ? {} : { rotations: new Map(own.map(([p, r]) => [p, r ?? { matrix: IDENTITY, pivot: ZERO, part: p, local: ZERO }])) };
  };
  const remove = (op: Operation, peer: Operation): void => {
    const meta = opMetas?.get(op), moving = new Set(peer.movers);
    if (meta) meta.concurrentDel.push(...peer.movers);
    updateOpPresent(op, opPresentSet, presentCache, ps => ps.without(peer.movers), () => op.present.filter(part => !moving.has(part)));
    op.displaced = op.displaced.filter(([part]) => !moving.has(part));
  };
  for (const { beats } of groups) for (const beat of beats) {
    if (!beat.moves.some(m => m.train !== undefined || m.ops.filter(op => stateMove(op)).length > 1) && new Set(beat.moves.flatMap(m => m.ops.map(bodyOf))).size < 2) continue;
    const played: { op: Operation; ph: Phase; train: number; start: number; beats: number; screw: ScrewThread | null; box: Box | null }[] = [];
    const count = new Map<number, number>();
    for (const move of beat.moves) {
      const train = move.train ?? 0, k = move.at ?? count.get(train) ?? 0;
      const timed = move.at !== undefined, phases = move.ops.flatMap(op => op.phases[move.phase] ?? []);
      count.set(train, k + (timed ? 1 : Math.max(1, ...phases.map(playedBeats))));
      for (const op of move.ops) {
        const ph = op.phases[move.phase];
        if (ph) played.push({ op, ph, train, start: k, beats: timed ? 1 : playedBeats(ph), screw: screwOf(op, ph), box: swept(op, ph) });
      }
    }
    const completePairs = new Map<Operation, Set<Operation>>();
    if (beat.moves.some(move => move.at !== undefined)) {
      const paths = [...new Set(played.map(row => row.op))].map(op => ({ op, rows: played.filter(row => row.op === op).sort((a, b) => a.start - b.start) }));
      for (let i = 0; i < paths.length; i++) for (let j = i + 1; j < paths.length; j++) {
        const x = must(paths[i], 'scheduled train');
        const y = must(paths[j], 'scheduled peer train');
        const xr = x.rows[0];
        const yr = y.rows[0];
        if (!xr || !yr || xr.train === yr.train || ![...x.rows, ...y.rows].every(row => row.ph.kind === 'line' && !turns(row.op, row.ph) && !row.ph.from.fromStart && !row.ph.to.fromStart)) continue;
        const whole = (path: typeof x): Box | null => path.rows.reduce<Box | null>((box, row) => row.box ? (box ? unionBox(box, row.box) : row.box) : box, null);
        const xb = whole(x), yb = whole(y);
        if (!xb || !yb) continue;
        addTo(completePairs, x.op, y.op);
        if (!strictBoxesMeet(xb, yb)) continue;
        const [a, b] = (x.op.screw && !y.op.screw) || (x.op.screw === y.op.screw && xr.train <= yr.train) ? [x, y] : [y, x];
        const at = (path: typeof a, time: number): Pose => {
          let prev = must(path.rows[0], 'scheduled first leg').ph.from;
          for (const row of path.rows) {
            if (time < row.start) return prev;
            if (time <= row.start + 1) return playedPose(row.ph, time - row.start, row.screw);
            prev = row.ph.to;
          }
          return prev;
        };
        const times = sortedTimes([...a.rows, ...b.rows].flatMap(row => playedSamples(row.ph, row.screw).map(f => row.start + f)));
        const lastB = must(b.rows[b.rows.length - 1], 'scheduled final peer leg');
        const finish = lastB.ph.to.offset;
        const relative = relativePhases(times, time => at(a, time), time => at(b, time), finish, a.op.frame, (from, to, mid) => {
          const active = a.rows.find(row => mid >= row.start && mid < row.start + 1) ?? must(a.rows[a.rows.length - 1], 'scheduled final leg');
          return { ...active.ph, kind: 'line', from, to, label: `${active.ph.label}, while ${nameOf(b.op.movers[0] ?? '')} follows its complete train`, weight: len(sub(to.offset, from.offset)) };
        });
        remove(a.op, b.op);
        remove(b.op, a.op);
        if (relative.phases.length) addConcurrent(a.op, b.op, finish, relative.phases.map((ph, n) => ({ ...ph, permits: { ...ph.permits, seat: relative.seated && n === 0 && ph.permits.seat } })), turnsAt(a.op, b.op, lastB.ph.to));
      }
    }
    for (let i = 0; i < played.length; i++) for (let j = i + 1; j < played.length; j++) {
      const x = elemAt(played, i), y = elemAt(played, j);
      if (completePairs.get(x.op)?.has(y.op) || completePairs.get(y.op)?.has(x.op)) continue;
      const bodies = x.train === y.train, fitted = implicit(x.op, y.op) && x.start === y.start;
      if (fitted) {
        remove(x.op, y.op);
        remove(y.op, x.op);
      }
      if ((bodies && (x.start !== y.start || (bodyOf(x.op) === bodyOf(y.op) && !fitted))) || !x.box || !y.box || !strictBoxesMeet(x.box, y.box)) continue;
      const captive = bodies && x.op.unit && x.op.unit === y.op.unit && looseFastener(x.op.fastenerState) !== looseFastener(y.op.fastenerState);
      const first = captive ? looseFastener(x.op.fastenerState) : (x.op.screw && !y.op.screw) || (!y.op.screw && turns(x.op, x.ph) && !turns(y.op, y.ph)) || (x.op.screw === y.op.screw && turns(x.op, x.ph) === turns(y.op, y.ph) && x.train <= y.train);
      const [a, b] = first ? [x, y] : [y, x];
      if (turns(b.op, b.ph) || threads(a.op, a.ph)) {
        const ah = a.op.hinge;
        const bh = b.op.hinge;
        const apart = (end: 'from' | 'to'): Vec3 => sub(a.ph[end].offset, b.ph[end].offset);
        const commonTurn = ah && bh && a.start === b.start && len(sub(ah.axis, bh.axis)) < 1e-9 && len(cross(sub(ah.origin, bh.origin), ah.axis)) < 1e-6
          && JSON.stringify(a.ph.thread) === JSON.stringify(b.ph.thread) && Math.abs(a.ph.from.angle - b.ph.from.angle) < 1e-9 && Math.abs(a.ph.to.angle - b.ph.to.angle) < 1e-9
          && len(sub(apart('to'), transformDir(turnMatrix(ah.axis, ZERO, a.ph.to.angle - a.ph.from.angle), apart('from')))) < 1e-6
          && !a.ph.from.fromStart && !a.ph.to.fromStart && !b.ph.from.fromStart && !b.ph.to.fromStart && (!!a.ph.screwIn || a.op.screw) === (!!b.ph.screwIn || b.op.screw);
        if (!commonTurn) problems.push({ code: 'CONCURRENT_PATHS_MEET', join: a.op.join, sample: sm.sample.label, message: `${a.op.join}: ${nameOf(a.op.movers[0] ?? '')} and ${nameOf(b.op.movers[0] ?? '')} ${bodies ? 'move at once as bodies of their own' : 'play at once in concurrent trains'} whose paths could meet while ${turns(a.op, a.ph) ? 'both turn' : 'the second turns'}: their clearance cannot be swept`, alternatives: [bodies ? 'move these bodies one after the other: a join each' : 'play these batches one after the other (drop them from teaching.concurrent)'] });
        continue;
      }
      const at = (t: typeof x, time: number): Pose => playedPose(t.ph, (time - t.start) / t.beats, t.screw);
      const sampled = (t: typeof x): number[] => playedSamples(t.ph, t.screw).map(f => t.start + f * t.beats);
      const sharedEase = captive && a.start === b.start && !a.screw && !b.screw && !turns(a.op, a.ph) && !turns(b.op, b.ph);
      const times = sharedEase ? [a.start, a.start + 1] : sortedTimes([...sampled(a), ...sampled(b)]);
      const finish = b.ph.to.offset;
      const relative = relativePhases(times, time => at(a, time), time => at(b, time), finish, a.op.frame, (from, to) => ({ ...a.ph, kind: Math.abs(to.angle - from.angle) > 1e-9 ? 'turn' : 'line', from, to, label: `${a.ph.label}, while ${nameOf(b.op.movers[0] ?? '')} moves at once`, weight: len(sub(to.offset, from.offset)) }));
      if (relative.phases.length) addConcurrent(a.op, b.op, finish, relative.phases.map((ph, n) => n ? { ...ph, permits: { ...ph.permits, seat: false } } : ph), turnsAt(a.op, b.op, b.ph.to));
    }
  }
  for (const { group } of groups) for (const order of new Set(group.map(op => op.order))) {
    const window = group.filter(op => op.order === order);
    for (const x of window) for (const y of window) {
      const last = y.phases[y.phases.length - 1];
      if (!last || (bodyOf(x) === bodyOf(y) && !implicit(x, y)) || y.phases.length >= x.phases.length) continue;
      const later = x.phases.slice(y.phases.length);
      const there = swept(y, { ...last, from: y.end, to: y.end });
      if (!there || !later.some(ph => {
        const box = swept(x, ph);
        return !!box && strictBoxesMeet(box, there);
      })) continue;
      const phases = checkPhases({ ...x, phases: later, returns: false });
      if (phases.length) addConcurrent(x, y, y.end.offset, phases, turnsAt(x, y, y.end));
    }
  }
}

function relativePhases(times: readonly number[], at: (time: number) => Pose, other: (time: number) => Pose, finish: Vec3, frame: Vec3, phase: (from: Pose, to: Pose, mid: number) => Phase): { phases: Phase[]; seated: boolean } {
  const rel = (time: number): Pose => {
    const p = at(time);
    return { offset: sub(add(sub(p.offset, other(time).offset), finish), frame), angle: p.angle };
  };
  const phases: Phase[] = [];
  for (let n = 0; n + 1 < times.length; n++) {
    const t0 = times[n] as number;
    const t1 = times[n + 1] as number;
    const from = rel(t0);
    const to = rel(t1);
    if (!samePose(from, to)) phases.push(phase(from, to, (t0 + t1) / 2));
  }
  const last = phases[phases.length - 1];
  const seated = !!last && samePose(last.to, { offset: ZERO, angle: 0 });
  return { phases: seated ? phases.reverse().map(ph => ({ ...ph, from: ph.to, to: ph.from })) : phases, seated };
}

function pushedApart(list: Operation[]): void {
  for (const l of list.filter(op => op.kind === 'leave')) for (const p of list.filter(op => op !== l && op.kind !== 'leave' && op.instance === l.instance && op.order === l.order)) {
    const own = p.movers.includes(realOf(l.movers[0] ?? ''));
    const lp = l.phases[0];
    const pp = p.phases[0];
    if (!lp || !pp) continue;
    const screw = pp.screwIn || p.screw ? pp.thread ?? UNKNOWN_THREAD : null, beats = playedBeats(pp);
    const times = sortedTimes([...playedSamples(pp, screw).map(f => f * beats), ...playedSamples(lp, null)]);
    const finish = lp.to.offset;
    const relative = relativePhases(times, time => playedPose(pp, time / beats, screw), time => playedPose(lp, time, null), finish, p.frame, (from, to) => ({ ...pp, kind: Math.abs(to.angle - from.angle) > 1e-9 ? 'turn' : 'line', from, to, label: `${pp.label}, pushing out its stand-in`, weight: len(sub(to.offset, from.offset)) }));
    if (relative.phases.length) addConcurrent(p, l, finish, relative.phases.map((ph, n) => n || !own ? { ...ph, permits: { ...ph.permits, seat: false } } : ph));
  }
}

function parallelStacksApart(list: Operation[], groups: readonly InstanceBeats[], sm: SampleModel, problems: Problem[], nameOf: (p: string) => string): void {
  for (const { beats } of groups) for (const beat of beats) {
    if (beat.kind !== 'magazine') continue;
    const stacks = new Map<string, Box>();
    for (const op of beat.moves.flatMap(m => m.ops)) {
      const key = op.stack ? `${op.input}|${op.stack.screw}` : op.key;
      for (const p of op.movers) {
        const at = orientedBox(sm, op, p);
        if (at) for (const pt of [op.start, op.end, ...op.phases.flatMap(ph => [ph.from, ph.to])]) {
          const b = shiftBox(at, pt.offset), was = stacks.get(key);
          stacks.set(key, was ? unionBox(was, b) : b);
        }
      }
    }
    const all = [...stacks];
    for (const [i, [ka, a]] of all.entries()) for (const [kb, b] of all.slice(i + 1)) {
      if (strictBoxesMeet(a, b)) problems.push({ code: 'STACK_PATHS_MEET', join: list[0]?.join ?? '', sample: sm.sample.label, message: `${list[0]?.join ?? ''}: the stacks on ${nameOf(ka.slice(ka.indexOf('|') + 1))} and ${nameOf(kb.slice(kb.indexOf('|') + 1))} load at once and their paths could meet: each is checked on its own`, alternatives: ['load them one after the other (separate teaching batches)'] });
    }
  }
}

function resolveMagazineQueues(ops: Operation[], sm: SampleModel, problems: Problem[], nameOf: (p: string) => string, graph: Graph, join?: Join): void {
  const groups = new Map<string, Operation[]>();
  for (const op of ops) if (op.stack) pushTo(groups, `${op.instance}|${op.input}|${op.stack.screw}|${op.order}`, op);
  for (const group of groups.values()) {
    group.sort((a, b) => a.sub - b.sub);
    const rows = group.map(op => ({
      travel: sub(op.end.offset, op.start.offset), boxes: op.movers.flatMap(p => {
        const b = sm.sample.seat(p)?.box;
        return b ? [[add(b.min, op.start.offset), add(b.max, op.start.offset)] as const] : [];
      })
    }));
    const first = elemAt(group, 0);
    const spread = literalOf((join ?? graph.joins.find(j => j.id === first.join))?.inputs?.[first.input]?.how.spread) ?? STACK_SPREAD_MM;
    const queue = magazineQueuePlan(rows, spread);
    if (!queue) {
      problems.push({ code: 'STACK_UNSWEEPABLE', join: first.join, sample: sm.sample.label, message: `${group.flatMap(op => op.movers).map(nameOf).join(', ')}: a magazine needs nonzero parallel travel and every CAD box` });
      continue;
    }
    const staged = queue.map(entry => entry.offset);
    const over = group.findIndex((op, n) => n * spread - (staged[n] ?? 0) > len(sub(op.end.offset, op.start.offset)) + 1e-6);
    if (over >= 0) {
      problems.push({ code: 'STACK_FEED_OVERSHOOT', join: first.join, sample: sm.sample.label, message: `${group.flatMap(op => op.movers).map(nameOf).join(', ')}: the Builder would feed ${nameOf(group[over]?.movers[0] ?? '')} past its seat while the pieces before it go in (its queue spacing is under the spread over its approach)`, alternatives: ['give the stack a longer approach (distance)', 'a smaller spread'] });
      continue;
    }
    group.forEach((op, n) => {
      const direction = unit(sub(op.start.offset, op.end.offset));
      if (op.stack) {
        op.stack.unstaged = [...op.start.offset] as Vec3;
        op.stack.checkedQueue = true;
      }
      op.start = { ...op.start, offset: add(op.start.offset, scale(direction, numAt(staged, n))) };
      elemAt(op.phases, 0).from = op.start;
    });
  }
}

const operationParts = new WeakMap<Operation, string>();
const partOf = (op: Operation): string => operationParts.get(op) ?? op.movers.join('+');
export const stackKeyOf = (op: Operation): string => `${op.input}|${op.stack?.screw ?? ''}`;

export function copyTrains(beat: Beat): Map<string, { stacks: string[]; pieces: string[] }> {
  const out = new Map<string, { stacks: string[]; pieces: string[] }>();
  if (beat.kind !== 'magazine') return out;
  const ops = beat.moves.flatMap(m => m.ops).filter(op => op.stack);
  const stacks = [...new Set(ops.map(stackKeyOf))];
  const rank = new Map(stacks.map((k, i) => [k, i]));
  const parts = new Map<string, Set<string>>();
  const inputOf = new Map<string, number>();
  const orderOf = new Map<string, string[]>();
  for (const op of ops) {
    const k = stackKeyOf(op);
    addTo(parts, k, partOf(op));
    inputOf.set(k, op.input);
    if (!orderOf.has(k)) orderOf.set(k, op.stack?.order ?? []);
  }
  const root = new Map(stacks.map(k => [k, k]));
  const find = (k: string): string => {
    let r = k;
    while (root.get(r) !== r) r = root.get(r) as string;
    return r;
  };
  for (const [i, a] of stacks.entries()) for (const b of stacks.slice(i + 1)) {
    if (inputOf.get(a) === inputOf.get(b) || ![...(parts.get(a) ?? [])].some(q => parts.get(b)?.has(q))) continue;
    const ra = find(a), rb = find(b);
    if (ra !== rb) {
      const [lo, hi] = (rank.get(ra) ?? 0) < (rank.get(rb) ?? 0) ? [ra, rb] : [rb, ra];
      root.set(hi, lo);
    }
  }
  for (const k of stacks) {
    const train = stacks.filter(o => find(o) === find(k));
    if (train.length >= 2) out.set(k, { stacks: train, pieces: train.flatMap(t => orderOf.get(t) ?? []) });
  }
  return out;
}

export function copyTrainsAgreement(plans: readonly (readonly Beat[] | undefined)[], copyTrainsOf: (beat: Beat) => Map<string, { stacks: string[]; pieces: string[] }> = copyTrains): boolean {
  const nonEmpty = plans.filter((p): p is readonly Beat[] => !!p?.length);
  if (nonEmpty.length < 2 || !nonEmpty.some(p => p.some(b => b.kind === 'magazine'))) return true;
  const movedState = new Map<string, { val: string | null; mixed: boolean }>(), trains: [string, string][] = [], seenSigs = new Set<string>();
  for (const plan of nonEmpty) {
    const sig = plan.map(b => `${b.kind}:${b.moves.map(m => m.ops.map(o => `${o.key}|${o.stack ? `${stackKeyOf(o)}:${partOf(o)}:${o.stack.order.join(',')}` : ''}|${o.movers.join(',')}`).join(';')).join('/')}`).join('\x03');
    if (seenSigs.has(sig)) continue;
    seenSigs.add(sig);
    const of = new Map<string, string>(), moved = new Set<string>();
    for (const beat of plan) if (beat.kind === 'magazine') for (const t of copyTrainsOf(beat).values()) for (const p of t.pieces) of.set(p, JSON.stringify(t.pieces));
    for (const entry of of) trains.push(entry);
    for (const beat of plan) for (const move of beat.moves) for (const op of move.ops) for (const p of op.movers) moved.add(p);
    for (const p of moved) {
      const v = of.get(p) ?? null, cur = movedState.get(p);
      if (!cur) movedState.set(p, { val: v, mixed: false }); else if (cur.val !== v) cur.mixed = true;
    }
  }
  return !trains.some(([p, sig]) => { const m = movedState.get(p); return !!m && (m.mixed || m.val !== sig); });
}

export interface Move { kind: 'line' | 'turn' | 'magazine'; ops: Operation[]; phase: number; input: number; train?: number; at?: number }
export interface Beat { kind: Move['kind']; moves: Move[]; continues: boolean; workingSet: string[]; slot?: { batch: number; segment: number; phase: number; whole?: boolean } }
export type SegmentOf = (join: string, input: number) => number | undefined;
interface RunShape { serial: boolean; rows: number; start: ReadonlyMap<string, number> }
export type RunLayout = (batch: number, segment: number | undefined) => RunShape | undefined;
interface RunPart { id: string; moves: Move[] }
interface BatchRun { batch: number; segment: number | undefined; moves: Move[]; parts: RunPart[] }
interface TeachingIndex { teaching: Teaching | undefined; key: string; batchOf: ReadonlyMap<number, number>; groupOf: ReadonlyMap<number, number> }
interface BeatTemplate { beats: Beat[]; indices: number[][][] }
interface BasePlanEntry extends BeatTemplate { moves: Move[]; runs: BatchRun[]; hasMultiPhaseRun: boolean; opsRef: readonly Operation[] }
export interface BeatPlanner {
  sampleBeats(ops: readonly Operation[], teaching?: Teaching): Beat[];
  planStep(configurations: readonly (readonly Operation[])[], teaching?: Teaching): Beat[][];
  planAuthoredIfChanged(configurations: readonly (readonly Operation[])[], currentPlans: readonly (readonly Beat[])[], authored: Teaching | undefined, effective: Teaching | undefined): Beat[][] | null;
}
export interface StepRowLayout { rowsOf(plan: readonly Beat[]): number[] }

const EMPTY_TI: TeachingIndex = { teaching: undefined, key: '', batchOf: new Map(), groupOf: new Map() }, EMPTY_LAYOUT: RunLayout = () => undefined;

function indexTeaching(teaching: Teaching | undefined): TeachingIndex {
  if (!teaching) return EMPTY_TI;
  const batchOf = new Map<number, number>(), groupOf = new Map<number, number>();
  teaching.batches.forEach((batch, idx) => { for (const inp of batch) if (!batchOf.has(inp)) batchOf.set(inp, idx); });
  for (const group of teaching.concurrent ?? []) { const min = Math.min(...group); for (const b of group) if (!groupOf.has(b)) groupOf.set(b, Math.min(b, min)); }
  return { teaching, batchOf, groupOf, key: `${teaching.magazine === false ? '0' : '1'}${teaching.stops ? '1' : '0'}|${teaching.batches.map(b => b.join(',')).join(';')}|${(teaching.concurrent ?? []).map(g => g.join(',')).join(';')}` };
}

const opSchedSig = (op: Operation): string => `${op.join}\x00${op.input}\x00${op.order}\x00${op.sub}\x00${op.stack ? 1 : 0}${op.kind === 'unscrew' || op.kind === 'retighten' ? 1 : 0}\x00${op.phases.map(p => p.kind === 'turn' ? 'T' : 'L').join('')}`;

function opsShapeKey(ops: readonly Operation[], opSigs?: Map<Operation, string>, exactMovers = false): string {
  const moverIds = exactMovers ? null : new Map<string, number>(), seenOps = ops.length > 1 ? new Map<Operation, number>() : null;
  let out = '';
  for (let i = 0; i < ops.length; i++) {
    const op = ops[i] as Operation;
    let sig = opSigs ? into(opSigs, op, () => opSchedSig(op)) : opSchedSig(op);
    const movers = moverIds ? op.movers.map(m => into(moverIds, m, () => moverIds.size)).join(',') : op.movers.join('\x01');
    if (seenOps) { const first = seenOps.get(op); if (first !== undefined) sig += `\x03${first}`; else seenOps.set(op, i); }
    out += (i ? '\x02' : '') + sig + '\x01' + movers;
  }
  return out;
}

const sameOpRefs = (a: readonly Operation[], b: readonly Operation[]): boolean => a === b || (a.length === b.length && a.every((op, i) => op === b[i]));
const sameMovers = (a: readonly Operation[], b: readonly Operation[]): boolean => a.length === b.length && a.every((op, i) => op.movers.length === (b[i] as Operation).movers.length && op.movers.every((m, j) => m === (b[i] as Operation).movers[j]));
const beatOpIndices = (ops: readonly Operation[], beats: readonly Beat[]): number[][][] => {
  const idxOf = new Map<Operation, number>(ops.map((op, i) => [op, i]));
  return beats.map(b => b.moves.map(m => m.ops.map(op => idxOf.get(op) ?? 0)));
};
function fillWorkingSets(beats: Beat[]): void {
  for (let head = 0; head < beats.length;) {
    let end = head + 1;
    while (beats[end]?.continues) end++;
    const workingSet = [...new Set(beats.slice(head, end).flatMap(beat => beat.moves.flatMap(move => move.ops.flatMap(op => op.movers))))].sort();
    for (let k = head; k < end; k++) (beats[k] as Beat).workingSet = workingSet;
    head = end;
  }
}
function remapBeats(ops: readonly Operation[], template: BeatTemplate, recomputeWorking: boolean): Beat[] {
  const beats = template.beats.map((b, bi) => ({ ...b, moves: b.moves.map((m, mi) => ({ ...m, ops: (template.indices[bi]?.[mi] ?? []).map(idx => ops[idx] as Operation) })) }));
  if (recomputeWorking) fillWorkingSets(beats);
  return beats;
}
const planShape = (plan: readonly Beat[]): string => plan.map(b => `${b.continues ? '+' : ''}${b.moves.map(m => `${m.ops[0]?.key ?? ''}@${m.phase}`).join(',')}`).join('|');

function movesOf(ops: readonly Operation[], teaching: Teaching | undefined, batchMap: ReadonlyMap<number, number>): Move[] {
  const byOrder = new Map<number, Operation[]>(), moves: Move[] = [];
  for (const op of ops) pushTo(byOrder, op.order, op);
  for (const order of [...byOrder.keys()].sort((a, b) => a - b)) {
    const window = byOrder.get(order) ?? [];
    if (window.some(op => op.stack)) {
      if (teaching?.magazine !== false || !batchMap.has(window[0]?.input ?? -1)) {
        moves.push({ kind: 'magazine', ops: window, phase: 0, input: window[0]?.input ?? 0 });
        continue;
      }
      const bySub = new Map<number, Operation[]>();
      for (const op of window) pushTo(bySub, op.sub, op);
      for (const sub of [...bySub.keys()].sort((a, b) => a - b)) {
        const here = bySub.get(sub) ?? [];
        moves.push({ kind: 'line', ops: here, phase: 0, input: here[0]?.input ?? 0 });
      }
      continue;
    }
    for (let k = 0, count = Math.max(0, ...window.map(op => op.phases.length)); k < count; k++) {
      const here = window.filter(op => op.phases.length > k);
      moves.push({ kind: here.some(op => op.phases[k]?.kind === 'turn') ? 'turn' : 'line', ops: here, phase: k, input: here[0]?.input ?? 0 });
    }
  }
  return moves;
}

function batchRuns(moves: readonly Move[], batchMap: ReadonlyMap<number, number>, segmentOf?: SegmentOf): BatchRun[] {
  if (!batchMap.size) return [];
  const segOf = (m: Move): number | undefined => segmentOf?.(m.ops[0]?.join ?? '', m.input);
  const runs: BatchRun[] = [];
  for (let at = 0; at < moves.length;) {
    const first = moves[at] as Move, batch = batchMap.get(first.input) ?? -1, seg = segOf(first);
    let end = at + 1;
    while (batch >= 0 && first.kind !== 'magazine' && end < moves.length && (moves[end] as Move).kind !== 'magazine' && (batchMap.get((moves[end] as Move).input) ?? -1) === batch && segOf(moves[end] as Move) === seg) end++;
    if (batch >= 0 && first.kind !== 'magazine') {
      const run: BatchRun = { batch, segment: seg, moves: moves.slice(at, end), parts: [] };
      for (const m of run.moves) {
        if (m.phase === 0 || !run.parts.length) run.parts.push({ id: `${m.input}|${[...new Set(m.ops.flatMap(op => op.movers))].sort().join(',')}`, moves: [] });
        run.parts.at(-1)?.moves.push(m);
      }
      runs.push(run);
    }
    at = end;
  }
  return runs;
}

function layoutFromRuns(runLists: Iterable<readonly BatchRun[]>): RunLayout {
  const sequences = new Map<string, RunPart[][]>();
  for (const runs of runLists) for (const run of runs) pushTo(sequences, `${run.batch}|${run.segment ?? ''}`, run.parts);
  if (!sequences.size) return EMPTY_LAYOUT;
  const shapes = new Map<string, RunShape>();
  for (const [key, runs] of sequences) {
    const legs = new Map<string, number>(), before = new Map<string, Set<string>>(), place = new Map<string, number>(), open = new Set<string>();
    for (const parts of runs) parts.forEach((part, i) => {
      legs.set(part.id, Math.max(legs.get(part.id) ?? 0, part.moves.length));
      if (i > 0) addTo(before, part.id, (parts[i - 1] as RunPart).id);
    });
    let contradicted = false;
    const placeOf = (id: string): number => {
      const known = place.get(id);
      if (known !== undefined) return known;
      if (open.has(id)) { contradicted = true; return 0; }
      open.add(id);
      const at = Math.max(-1, ...[...(before.get(id) ?? [])].map(placeOf)) + 1;
      open.delete(id);
      place.set(id, at);
      return at;
    };
    for (const id of legs.keys()) placeOf(id);
    if (contradicted) continue;
    const width = new Map<number, number>(), first = new Map<number, number>();
    for (const [id, n] of legs) width.set(place.get(id) ?? 0, Math.max(width.get(place.get(id) ?? 0) ?? 0, n));
    let rows = 0;
    for (const at of [...width.keys()].sort((a, b) => a - b)) { first.set(at, rows); rows += width.get(at) ?? 0; }
    shapes.set(key, { serial: [...legs.values()].some(n => n > 1), rows, start: new Map([...place].map(([id, at]) => [id, first.get(at) ?? 0])) });
  }
  return shapes.size ? (batch, segment) => shapes.get(`${batch}|${segment ?? ''}`) : EMPTY_LAYOUT;
}

const layoutMatters = (runs: readonly BatchRun[], layout?: RunLayout): boolean =>
  !!layout && layout !== EMPTY_LAYOUT && runs.some(run => { const s = layout(run.batch, run.segment); return !!s && (s.serial || run.moves.some(m => m.phase > 0)); });

export function createBeatPlanner(segmentOf?: SegmentOf): BeatPlanner {
  const opSigs = new Map<Operation, string>(), teachingIndex = new Map<Teaching, TeachingIndex>(), baseCache = new Map<string, Map<string, BasePlanEntry>>();
  const tiOf = (teaching: Teaching | undefined): TeachingIndex => teaching ? into(teachingIndex, teaching, () => indexTeaching(teaching)) : EMPTY_TI;
  const getBase = (ops: readonly Operation[], ti: TeachingIndex): BasePlanEntry => into(into(baseCache, ti.key, () => new Map()), opsShapeKey(ops, opSigs), () => {
    const moves = movesOf(ops, ti.teaching, ti.batchOf), runs = batchRuns(moves, ti.batchOf, segmentOf);
    const beats = computeBeatsFrom(moves, runs, ti, segmentOf, undefined);
    return { moves, runs, hasMultiPhaseRun: runs.some(r => r.moves.some(m => m.phase > 0)), beats, indices: beatOpIndices(ops, beats), opsRef: ops };
  });
  const materialize = (ops: readonly Operation[], entry: BasePlanEntry, template: BeatTemplate, cloneBeats: boolean): Beat[] =>
    sameOpRefs(ops, entry.opsRef) ? (cloneBeats ? template.beats.map(b => ({ ...b })) : template.beats) : remapBeats(ops, template, !sameMovers(ops, entry.opsRef));
  const planStep = (configurations: readonly (readonly Operation[])[], teaching?: Teaching): Beat[][] => {
    const ti = tiOf(teaching), entries = configurations.map(ops => ops.length ? getBase(ops, ti) : null);
    if (!ti.batchOf.size || !entries.some(e => e?.hasMultiPhaseRun)) return configurations.map((ops, i) => { const entry = entries[i]; return entry ? materialize(ops, entry, entry, true) : []; });
    const byExact = new Map<string, { moves: Move[]; runs: BatchRun[]; opsRef: readonly Operation[]; laid?: BeatTemplate }>();
    const exactKeys = configurations.map((ops, i) => {
      const entry = entries[i];
      if (!entry) return '';
      const k = opsShapeKey(ops, opSigs, true);
      if (!byExact.has(k)) {
        const sameM = sameMovers(ops, entry.opsRef), moves = sameM ? entry.moves : movesOf(ops, ti.teaching, ti.batchOf);
        byExact.set(k, { moves, runs: sameM ? entry.runs : batchRuns(moves, ti.batchOf, segmentOf), opsRef: sameM ? entry.opsRef : ops });
      }
      return k;
    });
    const layout = layoutFromRuns([...byExact.values()].filter(v => v.runs.length).map(v => v.runs));
    return configurations.map((ops, i) => {
      const entry = entries[i], exact = byExact.get(exactKeys[i] as string);
      if (!entry || !exact) return [];
      if (!layoutMatters(exact.runs, layout)) return materialize(ops, entry, entry, true);
      exact.laid ??= (() => { const beats = computeBeatsFrom(exact.moves, exact.runs, ti, segmentOf, layout); return { beats, indices: beatOpIndices(exact.opsRef, beats) }; })();
      return sameOpRefs(ops, exact.opsRef) ? exact.laid.beats.map(b => ({ ...b })) : remapBeats(ops, exact.laid, false);
    });
  };
  return {
    sampleBeats(ops, teaching) { if (!ops.length) return []; const entry = getBase(ops, tiOf(teaching)); return materialize(ops, entry, entry, false); },
    planStep,
    planAuthoredIfChanged(configurations, currentPlans, authored, effective) {
      if (authored === effective || tiOf(authored).key === tiOf(effective).key) return null;
      const plans = planStep(configurations, authored);
      return plans.every((plan, i) => planShape(plan) === planShape(currentPlans[i] ?? [])) ? null : plans;
    },
  };
}

export function runLayout(configurations: readonly (readonly Operation[])[], teaching?: Teaching, segmentOf?: SegmentOf): RunLayout {
  const ti = indexTeaching(teaching);
  if (!ti.batchOf.size) return EMPTY_LAYOUT;
  const runLists: BatchRun[][] = [], seen = configurations.length > 1 ? new Set<string>() : null;
  for (const ops of configurations) if (ops.length) {
    if (seen) { const k = opsShapeKey(ops, undefined, true); if (seen.has(k)) continue; seen.add(k); }
    const runs = batchRuns(movesOf(ops, teaching, ti.batchOf), ti.batchOf, segmentOf);
    if (runs.length) runLists.push(runs);
  }
  return layoutFromRuns(runLists);
}

export function beatsOf(ops: readonly Operation[], teaching?: Teaching, segmentOf?: SegmentOf, layout?: RunLayout): Beat[] {
  if (!ops.length) return [];
  const ti = indexTeaching(teaching), moves = movesOf(ops, teaching, ti.batchOf);
  return computeBeatsFrom(moves, batchRuns(moves, ti.batchOf, segmentOf), ti, segmentOf, layout);
}

function computeBeatsFrom(moves: readonly Move[], runs: readonly BatchRun[], ti: TeachingIndex, segmentOf?: SegmentOf, layout?: RunLayout): Beat[] {
  const { teaching, batchOf: batchMap, groupOf: groupMap } = ti;
  const batchOf = (input: number): number => batchMap.get(input) ?? -1;
  const serial = new Map<Move, (Move | null)[]>();
  const inSerial = new Set<Move>();
  const empty = new Map<Beat, { batch: number; segment: number | undefined }>();
  for (const run of runs) {
    const shape = layout?.(run.batch, run.segment);
    if (!(shape ? shape.serial : run.moves.some(m => m.phase > 0))) continue;
    let rows: (Move | null)[] = [...run.moves];
    if (shape) {
      const laid: (Move | null)[] = Array.from({ length: shape.rows }, () => null);
      if (run.parts.every(part => {
        const start = shape.start.get(part.id);
        return start !== undefined && part.moves.every((m, j) => {
          if (laid[start + j] !== null || start + j >= shape.rows) return false;
          laid[start + j] = m;
          return true;
        });
      })) rows = laid;
    }
    serial.set(run.moves[0] as Move, rows);
    for (const m of run.moves) inSerial.add(m);
  }
  const beats: Beat[] = [];
  const stateOnly = (m: Move): boolean => m.ops.every(op => op.kind === 'unscrew' || op.kind === 'retighten');
  const sameBatch = (a: Move, b: Move): boolean => (batchOf(a.input) >= 0 && batchOf(a.input) === batchOf(b.input)) || (stateOnly(a) && stateOnly(b) && batchOf(a.input) < 0 && batchOf(b.input) < 0);
  let moved = new Set<string>(), segment: { batch: number; at: number } | undefined;
  for (const move of moves) {
    const last = beats[beats.length - 1], parts = move.ops.flatMap(op => op.movers);
    const seg = move.phase === 0 && move.ops[0] ? segmentOf?.(move.ops[0].join, move.input) : undefined;
    if (inSerial.has(move)) {
      const rows = serial.get(move);
      if (!rows) continue;
      const next = seg !== undefined && !!last && segment?.batch === batchOf(move.input) && seg > segment.at;
      segment = seg !== undefined ? { batch: batchOf(move.input), at: seg } : undefined;
      rows.forEach((m, r) => {
        const beat: Beat = { kind: m?.kind ?? 'line', moves: m ? [m] : [], continues: r > 0 || next, workingSet: [] };
        if (!m) empty.set(beat, { batch: batchOf(move.input), segment: segmentOf?.(move.ops[0]?.join ?? '', move.input) });
        beats.push(beat);
      });
      moved = new Set(rows.flatMap(m => m?.ops.flatMap(op => op.movers) ?? []));
      continue;
    }
    if (seg !== undefined && last && segment?.batch === batchOf(move.input) && seg > segment.at && !parts.some(p => moved.has(p))) {
      beats.push({ kind: move.kind, moves: [move], continues: true, workingSet: [] });
      segment = { batch: batchOf(move.input), at: seg };
      moved = new Set(parts);
      continue;
    }
    if (move.phase === 0) segment = seg !== undefined ? { batch: batchOf(move.input), at: seg } : undefined;
    if (move.kind === 'magazine' && last?.kind === 'magazine' && (last.moves[0]?.input === move.input || (!!last.moves[0] && sameBatch(last.moves[0], move)))) {
      last.moves.push(move);
      continue;
    }
    if (move.kind !== 'magazine' && last?.kind === move.kind && !!last.moves[0] && sameBatch(last.moves[0], move) && !parts.some(p => moved.has(p)) && last.moves.every(m => m.phase === move.phase)) {
      last.moves.push(move);
      for (const p of parts) moved.add(p);
      continue;
    }
    const continues = !!last && move.phase > 0 && move.ops.every(op => last.moves.some(prior => prior.ops.includes(op) && prior.phase === move.phase - 1));
    beats.push({ kind: move.kind, moves: [move], continues, workingSet: [] });
    moved = new Set(parts);
  }
  for (const group of teaching?.concurrent ?? []) {
    const ofBatch = (beat: Beat): number => beat.kind !== 'magazine' ? (beat.moves[0] ? batchOf(beat.moves[0].input) : empty.get(beat)?.batch ?? -1) : -1;
    const at = beats.findIndex(beat => group.includes(ofBatch(beat)));
    if (at < 0) continue;
    let end = at;
    while (end + 1 < beats.length && group.includes(ofBatch(beats[end + 1] as Beat))) end++;
    const merged = beats.slice(at, end + 1);
    const batches = [...new Set(merged.map(ofBatch))];
    if (batches.length < 2) continue;
    const scheduled = merged.some(beat => beat.continues);
    const slots = new Map<number, number>();
    const moves = merged.flatMap(beat => {
      const train = batches.indexOf(ofBatch(beat)), start = slots.get(train) ?? 0;
      slots.set(train, start + Math.max(1, beat.moves.length));
      return beat.moves.map((move, i) => ({ ...move, train, ...(scheduled ? { at: start + i } : {}) }));
    });
    const beat: Beat = { kind: moves.some(m => m.kind === 'turn') ? 'turn' : 'line', moves, continues: false, workingSet: [] };
    const lacking = merged.map(b => empty.get(b)).find(e => !!e);
    if (!moves.length && lacking) empty.set(beat, lacking);
    beats.splice(at, end - at + 1, beat);
  }
  const placed = new Map<string, number>();
  for (const beat of beats) {
    const move = beat.moves[0];
    const op = move?.ops[0];
    const of = move && op ? { batch: batchOf(move.input), segment: segmentOf?.(op.join, move.input) } : empty.get(beat);
    if (!of || of.batch < 0) continue;
    const seg = of.segment;
    const batch = groupMap.get(of.batch) ?? of.batch;
    const at = `${batch}|${seg ?? 0}`;
    const n = placed.get(at) ?? 0;
    placed.set(at, n + 1);
    beat.slot = { batch, segment: seg ?? 0, phase: n, ...(seg === undefined ? { whole: true } : {}) };
  }
  if (teaching?.stops) for (const beat of beats) beat.continues = false;
  fillWorkingSets(beats);
  return beats;
}

interface BeatPlace { key: string; batch?: number; input: number; segment: number; phase: number }
function placesOfPlan(plan: readonly Beat[]): BeatPlace[] {
  const seen = new Map<string, number>();
  return plan.map(beat => {
    const input = beat.moves[0]?.input ?? 0;
    if (beat.slot) return { key: `batch|${beat.slot.batch}`, batch: beat.slot.batch, input, segment: beat.slot.segment, phase: beat.slot.phase };
    const k = `input|${input}`, phase = seen.get(k) ?? 0;
    seen.set(k, phase + 1);
    return { key: k, input, segment: 0, phase };
  });
}

export function stepRowLayout(plans: readonly (readonly Beat[] | undefined)[], teaching?: Teaching): StepRowLayout {
  const firstOfBatch = (batch: number): number => Math.min(...[batch, ...(teaching?.concurrent?.find(g => g.includes(batch)) ?? [])].flatMap(b => teaching?.batches[b] ?? []), Infinity);
  const width = new Map<string, { first: number; segments: Map<number, number> }>(), planPlaces = new Map<readonly Beat[], BeatPlace[]>();
  for (const plan of plans) if (plan?.length && !planPlaces.has(plan)) {
    const places = placesOfPlan(plan);
    planPlaces.set(plan, places);
    for (const p of places) {
      const e = into(width, p.key, () => ({ first: p.batch !== undefined ? firstOfBatch(p.batch) : p.input, segments: new Map<number, number>() }));
      e.segments.set(p.segment, Math.max(e.segments.get(p.segment) ?? 0, p.phase + 1));
    }
  }
  const start = new Map<string, number>(), segStarts = new Map<string, Map<number, number>>(), rowsCache = new Map<readonly Beat[], number[]>();
  let cursor = 0;
  for (const [k, entry] of [...width].sort(([ka, a], [kb, b]) => a.first - b.first || (ka < kb ? -1 : ka > kb ? 1 : 0))) {
    start.set(k, cursor);
    const map = new Map<number, number>();
    for (const [seg, w] of [...entry.segments].sort(([a], [b]) => a - b)) { map.set(seg, cursor); cursor += w; }
    segStarts.set(k, map);
  }
  const rowOf = (p: BeatPlace): number => (segStarts.get(p.key)?.get(p.segment) ?? ((start.get(p.key) ?? 0) + [...(width.get(p.key)?.segments ?? [])].reduce((n, [s, w]) => s < p.segment ? n + w : n, 0))) + p.phase;
  return { rowsOf: plan => !plan.length ? [] : into(rowsCache, plan, () => (planPlaces.get(plan) ?? placesOfPlan(plan)).map(rowOf)) };
}

function operationOf(sm: SampleModel, joinId: string, inst: Instance, a: Arrival, frame: Vec3, poseOf: (p: string) => Vec3, problems: Problem[], nameOf: (occId: string) => string, fromWhereItIs = false, standsOff: (p: string) => Vec3 | undefined = () => undefined): Operation | null {
  const ref = a.occ.find(p => sm.owner.get(p)?.role === 'reference');
  if (ref && (a.kind === 'unit' || a.kind === 'actuate')) {
    problems.push({ code: 'REFERENCE_MOVES', join: joinId, sample: sm.sample.label, message: `${joinId} would move ${sm.nodes.get(sm.owner.get(ref)?.join ?? '')?.label ?? 'a reference'} (${ref}), which is a reference: shown, never installed or moved`, alternatives: ['actuate a unit that holds no reference part'] });
    return null;
  }
  const key = `${joinId}|${inst.id}|${a.input}|${a.order}|${a.sub}|${a.occ[0] ?? ''}`;
  const hinge = hingeOf(sm, a.hinge ?? (a.threadDriver && a.threadAxis && a.threadOrigin ? { axis: a.threadAxis, origin: a.threadOrigin, angle: 0, through: [a.threadDriver] } : null));
  const startOffset = carries(a) ? sub(poseOf(a.occ[0] ?? ''), standsOff(a.occ[0] ?? '') ?? ZERO) : poseOf(a.occ[0] ?? '');
  const approachStart = add(frame, a.legs[0] ?? (a.dir ? scale(a.dir, a.distance) : ZERO));
  if (carries(a)) {
    const at = (p: string, q: Vec3): boolean => len(sub(sub(poseOf(p), standsOff(p) ?? ZERO), q)) <= 1e-6;
    const home: Vec3 = a.kind === 'unit' && a.unit ? (sm.frames.get(a.unit)?.offset ?? ZERO) : frame;
    const apart = a.occ.every(p => at(p, startOffset)) ? [] : a.occ.some(p => at(p, home)) ? a.occ.filter(p => !at(p, home)) : a.occ.filter(p => !at(p, startOffset));
    if (apart.length) {
      const names = [...new Set(apart.map(nameOf))];
      problems.push({ code: 'MIXED_POSE', join: joinId, sample: sm.sample.label, message: `${joinId} moves ${a.occ.length} parts as one body, and ${names.slice(0, 4).join(', ')}${names.length > 4 ? ` and ${names.length - 4} more` : ''} ${apart.length === 1 ? 'is' : 'are'} not where the rest of it is (an earlier operation left ${apart.length === 1 ? 'it' : 'them'} moved): the body would jump`, alternatives: ['return what was moved first (returns: true on the actuate)'] });
      return null;
    }
  }
  const start = pose(a.kind === 'actuate' || a.kind === 'unscrew' || a.kind === 'retighten' || a.kind === 'leave' || a.kind === 'push' || fromWhereItIs ? startOffset : approachStart);
  let phases: Phase[] = [];
  let end: Pose = pose(frame);
  let returns = false;
  const angle = (a.hinge?.angle ?? 0) * Math.PI / 180;
  if (a.kind === 'actuate') {
    returns = sm.nodes.get(joinId)?.join.returns === true;
    const to = a.hinge ? pose(start.offset, angle) : pose(add(start.offset, a.legs[0] ?? ZERO));
    const kind: Phase['kind'] = a.hinge ? 'turn' : 'line';
    const permits = a.hinge ? SEAT_ONLY : SEAT_DEFLECT;
    phases = [step(kind, pose(start.offset), to, permits, a.hinge ? 'turned on its hinge' : 'moved out')];
    if (returns) phases.push(step(kind, to, pose(start.offset), permits, a.hinge ? 'turned back' : 'moved back'));
    end = returns ? pose(start.offset) : to;
  } else if (a.kind === 'unscrew' || a.kind === 'leave') {
    const out = add(frame, a.legs[0] ?? ZERO), unscrew = a.kind === 'unscrew';
    phases = [step('line', pose(start.offset), pose(out), unscrew ? SEAT_THREAD : SEAT_ONLY, unscrew ? 'backed out' : 'pushed out', unscrew, a.thread)];
    end = pose(out);
  } else if (a.kind === 'retighten' || (a.kind === 'push' && !a.approach)) {
    const retighten = a.kind === 'retighten';
    phases = len(sub(start.offset, frame)) > 1e-6 ? [step('line', pose(start.offset), pose(frame), retighten ? SEAT_THREAD : SEAT_DEFLECT, retighten ? 'screwed back in' : 'pushed home', retighten, a.thread)] : [];
  } else if (a.kind === 'push') {
    phases = len(sub(start.offset, add(frame, a.legs[0] ?? ZERO))) <= 1e-6 ? arrivalPhases(a, frame, start, true) : [];
  } else {
    phases = arrivalPhases(a, frame, start, fromWhereItIs);
    if (a.coupled === 'entry' && !phases.some(p => p.kind === 'turn' && len(sub(p.from.offset, p.to.offset)) > 1e-9)) problems.push({ code: 'ROUTE_ENTRY_EMPTY', join: joinId, sample: sm.sample.label, message: `${joinId}: entry coupling needs a nonzero leg to turn during` });
    const into = a.short ? insertionDir(a) : null;
    if (a.short && into) {
      const stop = add(frame, scale(into, a.short));
      const last = phases[phases.length - 1];
      if (last) phases[phases.length - 1] = { ...last, to: { ...last.to, offset: stop }, label: 'into the seat, stopping short' };
      if (last && len(sub(last.from.offset, stop)) <= 1e-9) phases.pop();
      end = pose(stop);
    }
  }
  if (!phases.length) {
    if (a.kind === 'push') problems.push({ code: 'NOT_SHORT', join: joinId, sample: sm.sample.label, message: `${joinId} pushes ${nameOf(a.occ[0] ?? '')} home, which is already home`, alternatives: ['remove the push, or give its input short: <mm>'] });
    if (a.kind === 'retighten') problems.push({ code: 'NOT_LOOSE', join: joinId, sample: sm.sample.label, message: `${joinId} retightens ${nameOf(a.occ[0] ?? '')}, which is already home: nothing backs it out or holds it out before`, alternatives: ['unscrew it first, or put it in held'] });
    return null;
  }
  const stack = a.stackScrew ? { screw: a.stackScrew, order: inst.arrivals.filter(b => b.stackScrew === a.stackScrew && b.input === a.input && b.order === a.order).sort((x, y) => x.sub - y.sub).flatMap(b => b.occ) } : null;
  return {
    key, join: joinId, instance: inst.id, input: a.input, order: a.order, sub: a.sub, kind: a.kind,
    movers: [...a.occ], hinge, frame: [...frame] as Vec3, start: phases[0]?.from ?? start, end, phases, screw: a.kind === 'push' && !a.approach ? false : a.screw, stack, unit: a.unit, returns,
    ...(a.held ? { fastenerState: 'held' as const } : {}), ...(a.threadedOnto && a.threadAxis ? { threadedOnto: a.threadedOnto, threadAxis: a.threadAxis, ...(a.threadDriver ? { threadDriver: a.threadDriver } : {}) } : {}), present: [], displaced: [],
  };
}

function timedThreads(list: readonly Operation[], groups: readonly InstanceBeats[]): void {
  const timed = new Set(groups.flatMap(g => g.beats).flatMap(b => b.moves).filter(m => m.at !== undefined).flatMap(m => m.ops.map(op => `${op.input}|${m.phase}`)));
  if (timed.size) for (const op of list) op.phases = op.phases.map((ph, k) => {
    if (!ph.thread || !timed.has(`${op.input}|${k}`)) return ph;
    const { thread, ...rest } = ph, once = Math.min(UNKNOWN_THREAD.travelMm, thread.travelMm);
    return unitThreadHinge(op, ph) ? { ...rest, thread: { pitchMm: once, travelMm: once } } : rest;
  });
}

function turnedIn(ph: Phase, thread: ScrewThread): Phase[] {
  const dist = len(sub(ph.to.offset, ph.from.offset)), corner = screwProgress(screwTimeSplit(dist, thread) ?? 0, dist, thread), meets = phasePose(ph, corner);
  const turn: Phase = { ...ph, kind: 'turn', from: { ...meets, angle: ph.to.angle + screwTurn(1, dist, thread).angle } };
  return corner > 1e-9 ? [{ ...ph, to: meets, permits: { ...ph.permits, seat: false, thread: false } }, turn] : [turn];
}

export function checkPhases(op: Operation): Phase[] {
  const rel = (p: Pose): Pose => ({ offset: sub(p.offset, op.frame), angle: p.angle });
  const atSeat = (p: Pose): boolean => samePose(p, { offset: ZERO, angle: 0 });
  const phases = op.phases.flatMap(ph => {
    const moved = { ...ph, from: rel(ph.from), to: rel(ph.to) };
    if (ph.thread && unitThreadHinge(op, ph)) return turnedIn(moved, ph.thread);
    if (!(Math.abs(ph.to.angle - ph.from.angle) > 1e-9 && len(sub(ph.to.offset, ph.from.offset)) > 1e-6)) return [moved];
    const fs = playedSamples(moved, null);
    const seatEnd = atSeat(moved.to) ? fs.length - 2 : atSeat(moved.from) ? 0 : -1;
    return fs.slice(1).map((f, k) => ({ ...moved, from: playedPose(moved, fs[k] ?? 0, null), to: playedPose(moved, f, null), permits: k === seatEnd ? moved.permits : { ...moved.permits, seat: false } }));
  });
  if (op.returns) return phases.slice(0, Math.max(1, Math.floor(phases.length / 2)));
  return phases.length && atSeat(phases[phases.length - 1]?.to as Pose) ? [...phases].reverse().map(ph => ({ ...ph, from: ph.to, to: ph.from })) : phases;
}

export function operationSignature(op: Operation, phase?: number): string {
  const r = (v: Vec3): string => roundVec(v, 1).map(x => x + 0).join(',');
  const relPose = (p: Pose): string => `${p.fromStart ? 'start:' + r(p.fromStart) : r(sub(p.offset, op.frame))}@${round(p.angle * 180 / Math.PI, 2)}`;
  const phases = phase === undefined ? op.phases : op.phases.slice(phase, phase + 1);
  const rot = op.rotations?.get(op.movers[0] ?? '');
  return [
    op.kind, op.input, op.sub, op.screw ? 's' : '', op.stack ? `m${op.stack.order.length}` : '', op.returns ? 'r' : '',
    rot ? matrixQuaternion(rot.matrix).map(x => round(x, 6)).join(',') : '',
    op.hinge ? `h${round(op.hinge.angle, 2)}:${r(scale(op.hinge.axis, 1000))}` : '',
    phases.map(ph => `${ph.kind}:${relPose(ph.from)}>${relPose(ph.to)}${ph.screwIn ? 's' : ''}`).join(';'),
  ].join('|');
}
