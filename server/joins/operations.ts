import { magazineQueuePlan } from '../../core/magazine-motion.js';
import { type ScrewThread, UNKNOWN_THREAD, ease, screwProgress, screwRunMs, screwTimeSplit, screwTurn } from '../../core/motion-progress.js';
import { at as elemAt, must, numAt } from '../checked.ts';
import { BEAT_MS } from '../guide_file.ts';
import type { GuideStep, StepState } from './guide.ts';
import { type Join, type Problem, type Teaching, STACK_SPREAD_MM, benchInspection, literalOf } from './model.ts';
import { BitBuilder, PartSet } from './part_set.ts';
import { admittedOccurrences, type Occurrence, type Project, registrationOf, type Seat } from './project.ts';
import { isCopy } from './repeat.ts';
import { type Arrival, type Hinged, type Instance, type NodeModel, type SampleModel, insertionDir, stateMove } from './resolve.ts';
import { type Fastener, type FastenerState, addTo, fastenerTransition, into, looseFastener, memoWeak, occName, pushTo, realOf, sha256 } from './util.ts';
import { type Box, type Vec3, add, boxCorners, cross, dot, growBoxBy, invertRigid, isZero, len, round, roundVec, scale, shiftBox, sub, transformDir, transformPoint, unionBox, unit } from './vec.ts';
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
  entry?: number;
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
  present: readonly string[] | PartSet;
  displaced: [string, Vec3][] | Offsets
  fromBench?: true;
  copy?: true;
  rotations?: Map<string, FrameRotation>
  concurrent?: { movers: string[]; displaced: [string, Vec3][]; phases: Phase[]; rotations?: Map<string, FrameRotation> }[]
}

export class Offsets {
  readonly poses: Timeline<Vec3>; readonly version: number; readonly initial: (part: string) => Vec3; readonly frame: Vec3; edits?: Map<string, Vec3 | null>;
  constructor(poses: Timeline<Vec3>, initial: (part: string) => Vec3, frame: Vec3, version = poses.version) {
    this.poses = poses;
    this.version = version;
    this.initial = initial;
    this.frame = frame;
  }
  of(part: string): Vec3 | null {
    const edit = this.edits?.get(part);
    if (edit !== undefined) return edit;
    const off = sub(this.poses.valueAt(part, this.version) ?? this.initial(part), this.frame);
    return isZero(off, 1e-6) ? null : off;
  }
}
export const presentOf = ({ present }: Pick<Operation, 'present'>): readonly string[] => present instanceof PartSet ? present.sorted() : present;
export function displacedOf({ present, displaced }: Pick<Operation, 'present' | 'displaced'>): [string, Vec3][] {
  if (!(displaced instanceof Offsets)) return displaced;
  return presentOf({ present }).flatMap((p): [string, Vec3][] => {
    const off = displaced.of(p);
    return off ? [[p, off]] : [];
  });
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
const playedBeats = (ph: Phase): number => ph.thread ? screwRunMs(BEAT_MS, len(sub(ph.to.offset, ph.from.offset)), ph.thread) / BEAT_MS : 1;
interface SeenBuild { sample: { seat: (part: string) => Seat | undefined; label: string; narration: Pick<ReadonlyMap<string, Occurrence>, 'get'> } }
const orientedBox = (sm: SeenBuild, op: Operation, p: string): Box | null => {
  const raw = sm.sample.seat(p)?.box;
  const r = raw ? op.rotations?.get(p) : undefined;
  return raw ? (r ? transformedBox(raw, r.matrix) : raw) : null;
};
const addConcurrent = (op: Operation, peer: Operation, finish: Vec3, phases: Phase[], turns?: { rotations?: Map<string, FrameRotation> }): void => {
  (op.concurrent ??= []).push({ movers: peer.movers, displaced: peer.movers.map(p => [p, sub(finish, op.frame)] as [string, Vec3]), phases, ...turns });
};

export function ownRotations(op: Operation): Operation {
  const reads = new Set([...op.movers, ...op.present, ...displacedOf(op).map(([p]) => p), ...(op.concurrent ?? []).flatMap(c => [...c.movers, ...c.displaced.map(([p]) => p)])]);
  const own = (m: Map<string, FrameRotation>): Map<string, FrameRotation> => new Map([...m].filter(([p]) => reads.has(p)));
  const extra = (m: Map<string, FrameRotation> | undefined): boolean => {
    if (m) for (const p of m.keys()) if (!reads.has(p)) return true;
    return false;
  };
  if (!extra(op.rotations) && !(op.concurrent ?? []).some(c => extra(c.rotations))) return op;
  return { ...op, ...(op.rotations ? { rotations: own(op.rotations) } : {}), ...(op.concurrent ? { concurrent: op.concurrent.map(c => ({ ...c, ...(c.rotations ? { rotations: own(c.rotations) } : {}) })) } : {}) };
}

function hingeOf(sm: { sample: Pick<SeenBuild['sample'], 'seat'> }, h: Hinged | null): OpHinge | null {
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

function alongThread(op: Operation, sm: { sample: Pick<SeenBuild['sample'], 'seat'> }, part: string, way: Vec3, axis = sm.sample.seat(part)?.fastener?.axis): boolean {
  if (!axis) return false;
  const travel = unit(way), along = unit(transformDir(op.rotations?.get(part)?.matrix ?? IDENTITY, axis));
  return Math.min(len(sub(travel, along)), len(add(travel, along))) < 1e-6;
}
export function threadSide(op: Operation, sm: { sample: Pick<SeenBuild['sample'], 'seat'> }, movers: string[], partnersOf: (part: string) => string[], out: Vec3): 'open' | 'far' | 'shut' | null {
  if (!(op.screw || looseFastener(op.fastenerState))) return null;
  const lead = op.threadDriver ?? op.movers[0];
  const sides = movers.flatMap((part): ('open' | 'far' | 'shut')[] => {
    const onto = [...(op.threadDriver ? [] : partnersOf(part)), ...(part === lead && op.threadedOnto ? [op.threadedOnto] : [])];
    if (!onto.length) return [];
    if (!alongThread(op, sm, part, out, part === lead ? op.threadAxis : undefined)) return ['shut'];
    const head = sm.sample.seat(part)?.fastener?.head;
    if (head) return [dot(transformDir(op.rotations?.get(part)?.matrix ?? IDENTITY, head), out) > 0 ? 'open' : 'shut'];
    const run = op.phases.find(ph => ph.kind === 'line' && ph.permits.thread);
    if (!run || onto.some(p => op.movers.includes(p))) return ['far'];
    const [a, b] = [run.from, run.to].map(p => sub(p.offset, op.frame)) as [Vec3, Vec3];
    return [dot(len(a) > len(b) ? sub(a, b) : sub(b, a), out) > 0 ? 'open' : 'far'];
  });
  return (['shut', 'far', 'open'] as const).find(side => sides.includes(side)) ?? null;
}
function retainedThreadContact(op: Operation, sm: SeenBuild): void {
  if (!looseFastener(op.fastenerState) || op.screw) return;
  const last = op.phases.at(-1);
  const axial = last?.kind === 'line' && op.movers.every(p => alongThread(op, sm, p, sub(last.to.offset, last.from.offset)));
  for (const ph of op.phases) ph.permits = { ...ph.permits, thread: ph === last && axial === true };
}

const EMPTY_OPS: Operation[] = [];
const asPartSet = (set: ReadonlySet<string> | undefined): PartSet => set instanceof PartSet ? set : PartSet.of(set ?? []);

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

type Waiting = Map<string, { start: Vec3; seat: Vec3; rotation?: FrameRotation }>;
const startsAt = ({ frames, instanceOf }: Pick<SampleModel, 'frames' | 'instanceOf'>, waiting: Waiting) => (p: string): Vec3 => waiting.get(p)?.start ?? frames.get(instanceOf.get(p) ?? '')?.offset ?? ZERO;
export interface Written { state: number; join: Join; teaching: Teaching | undefined; segments: readonly (number | undefined)[]; plays: Map<string, Play[]> }
type PlayedInstance = Pick<Instance, 'id' | 'origin' | 'startParts' | 'arrivals'>;
interface PlayedNode { instances: readonly PlayedInstance[] }
const playedTexts = new WeakMap<PlayedNode, string>();
const playedText = (node: PlayedNode): string => memoWeak(playedTexts, node, () => sha256(JSON.stringify(node.instances.map(({ id, origin, startParts, arrivals }) => [id, origin, startParts, arrivals]))));
interface OperationModel { project: Project; walk: readonly string[]; steps: readonly GuideStep[]; states: ReadonlyMap<string, StepState>; firstStepAt: ReadonlyMap<string, number>; planner: BeatPlanner; written: ReadonlyMap<string, Written>; movable: ReadonlySet<string>; facts: PlayFacts }
interface PartState { pose: Vec3 | undefined; turn: FrameRotation | undefined; fastener: Fastener | undefined; waits?: boolean }
export interface PlayFacts { state: number; fasteners: Map<string, Fastener>; turns: Map<string, FrameRotation> }
interface Marks { poses: number; turns: number; fasteners: number; waits: number }
interface Stage {
  sm: SampleModel; id: string; here: number; node: NodeModel; at: Marks; groups: number[]; gaps: Map<string, Vec3>;
  poses: Timeline<Vec3>; rotations: Timeline<FrameRotation>; fasteners: Timeline<Fastener>; waits: Timeline<true>; waiting: Waiting;
  initial(part: string): Vec3; pose(part: string): Vec3; placed(part: string): boolean; turnOf(part: string): FrameRotation | undefined; fastener(part: string): Fastener | undefined; waitsFor(part: string): boolean;
  turn(part: string, to: FrameRotation | undefined): void; frameTurn(instance: string): FrameRotation | undefined; turnsAt(version: number, movers: readonly string[], moving: FrameRotation | undefined): Map<string, FrameRotation>; begin(): void; shownBefore(parts: readonly string[]): boolean; holding(join: string, instance: string): PartSet; installedLater(part: string): boolean; loose(instance: Instance): string; reference(parts: readonly string[]): string | undefined
}
interface Book { instance: string; group: number; turning: readonly string[]; to: FrameRotation | undefined; changes: [boolean, readonly string[]][]; edits?: Map<string, Vec3 | null>; turns: [string, FrameRotation][] }
interface Books { of: Map<Operation, Book>; holds: (op: Operation, part: string) => boolean }
export interface Play { state: number; trail: readonly [(at: Stage) => unknown, unknown][]; acts: readonly ((at: Stage) => void)[]; effect: string; problems: readonly Problem[]; list: readonly Operation[]; books: readonly Book[] }
export interface Played { play: Play; ops: () => Operation[] }

const sameSeen = (a: unknown, b: unknown): boolean => a === b || (Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((v, i) => v === b[i]));
const fits = ({ trail }: Play, stage: Stage): boolean => trail.every(([read, seen]) => sameSeen(read(stage), seen));
const NOW = Infinity, LATEST: Marks = { poses: NOW, turns: NOW, fasteners: NOW, waits: NOW };

export interface Playback {
  ops: ReadonlyMap<string, Operation[]>; plays: ReadonlyMap<string, Played>; problems: Problem[]; gaps: Map<string, Vec3>; initial: (occId: string) => Vec3;
  after: ReadonlyMap<string, ReadonlyMap<string, Vec3>>; before: ReadonlyMap<string, ReadonlyMap<string, Vec3>>; turnsAfter: ReadonlyMap<string, ReadonlyMap<string, FrameRotation>>; turnsBefore: ReadonlyMap<string, ReadonlyMap<string, FrameRotation>>;
  courses: () => ReadonlyMap<string, string>
}

export function sampleOperations(model: OperationModel, sm: SampleModel): Playback {
  const { steps, states, facts, walk } = model, gaps = new Map<string, Vec3>();
  const poses = new Timeline<Vec3>(), rotations = new Timeline<FrameRotation>(), fasteners = new Timeline<Fastener>(), waits = new Timeline<true>();
  const admitted: ReadonlySet<string> = sm.sample.narration?.size ? new Set(admittedOccurrences(sm.sample)) : sm.sample.occIds;
  const turnFact = (turn: FrameRotation): FrameRotation => into(facts.turns, JSON.stringify(turn), () => turn);
  const frameTurns = new Map([...sm.frames].flatMap(([id, { rotation }]) => rotation ? [[id, turnFact(rotation)] as const] : []));
  let foreignSince = NOW;
  const setRotation = (p: string, r: FrameRotation | undefined): void => {
    if (!r) { rotations.delete(p); return; }
    rotations.set(p, r);
    if (!admitted.has(p)) foreignSince = Math.min(foreignSince, rotations.version);
  };
  if (frameTurns.size) for (const p of admitted) setRotation(p, frameTurns.get(sm.instanceOf.get(p) ?? ''));
  const turnsAt = (version: number, movers: readonly string[] = [], moving?: FrameRotation): Map<string, FrameRotation> => {
    const foreign = version >= foreignSince;
    if (!foreign && movers.every(p => rotations.valueAt(p, version) === moving || !admitted.has(p))) return rotations.view(version) as Map<string, FrameRotation>;
    const moved = new Set(movers.filter(p => admitted.has(p)));
    const read = (p: string): FrameRotation | undefined => moved.has(p) ? moving : admitted.has(p) ? rotations.valueAt(p, version) : undefined;
    return new Snapshot(read, function*() {
      for (const p of rotations.keysAt(version)) if (admitted.has(p) && (!moved.has(p) || moving)) yield p;
      if (moving) for (const p of moved) if (rotations.valueAt(p, version) === undefined) yield p;
    });
  };
  const waiting: Waiting = new Map();
  for (const id of walk) for (const inst of sm.nodes.get(id)?.instances ?? []) for (const a of inst.waits ?? []) {
    const seat = sm.frames.get(inst.id)?.offset ?? ZERO;
    const start = add(seat, a.legs[0] ?? ZERO);
    const h = hingeOf(sm, a.rocking ? a.hinge : null);
    const rotation = h ? turnFact({ matrix: turnMatrix(h.axis, h.origin, h.angle * Math.PI / 180), pivot: h.origin, part: h.part, local: h.local, axis: h.axis }) : undefined;
    for (const p of a.occ) waiting.set(p, { start, seat, ...(rotation ? { rotation } : {}) });
  }
  for (const p of waiting.keys()) waits.set(p, true);
  const initial = startsAt(sm, waiting);
  const frameOf = (rid: string | undefined): Vec3 => (rid ? sm.frames.get(rid)?.offset : undefined) ?? ZERO;
  const playing = new Map<string, Pick<StepState, 'start' | 'hiddenInstalled'>>();
  for (const st of steps) if (st.kind === 'taught') {
    const state = states.get(st.key), key = `${st.join}|${state?.played?.id}`;
    if (state?.played && !playing.has(key)) playing.set(key, { start: state.start, ...(state.hiddenInstalled ? { hiddenInstalled: state.hiddenInstalled } : {}) });
  }
  const drafts = new Map<string, Fastener>();
  for (const node of sm.nodes.values()) for (const inst of node.instances) for (const a of inst.arrivals) {
    if (a.threadedOnto && a.threadAxis && a.occ[0]) into(drafts, a.threadDriver ?? a.occ[0], () => ({})).declared = { mate: a.threadedOnto, axis: a.threadAxis };
    if (a.held) for (const p of a.occ) into(drafts, p, () => ({})).threads = threadsOf(model.project, p, drafts.get(p));
  }
  walk.forEach((id, at) => {
    for (const inst of sm.nodes.get(id)?.instances ?? []) for (const a of inst.arrivals) if (a.kind === 'retighten' && a.dir) for (const p of a.occ) {
      const f = drafts.get(p);
      if (f?.threads && !f.home) f.home = { off: scale(a.dir, a.distance), until: at };
    }
  });
  for (const [p, f] of drafts) fasteners.set(p, fastenerFact(facts, f));
  const references = new Set([...sm.owner].flatMap(([p, { role }]) => role === 'reference' ? [p] : []));
  const begun = new Map<string, Marks>(), ended = new Map<string, Marks>(), scenes = new Map<string, Map<string, PartState>>(), bench = new Map<string, { poses: ReadonlyMap<string, Vec3>; turns: ReadonlyMap<string, FrameRotation> }>();
  const marks = (): Marks => ({ poses: poses.version, turns: rotations.version, fasteners: fasteners.version, waits: waits.version });
  const stage: Stage = {
    sm, id: '', here: 0, node: undefined as unknown as NodeModel, at: LATEST, groups: [], gaps, poses, rotations, fasteners, waits, waiting, initial, turn: setRotation, frameTurn: rid => frameTurns.get(rid), turnsAt,
    pose: p => poses.valueAt(p, stage.at.poses) ?? initial(p), placed: p => poses.valueAt(p, stage.at.poses) !== undefined, turnOf: p => rotations.valueAt(p, stage.at.turns), fastener: p => fasteners.valueAt(p, stage.at.fasteners), waitsFor: p => waits.valueAt(p, stage.at.waits) !== undefined,
    begin: () => { begun.set(stage.id, marks()); },
    shownBefore: parts => {
      const at = model.firstStepAt.get(stage.id) ?? -1, prev = at > 0 ? steps[at - 1] : undefined;
      const state = prev && prev.stage === steps[at]?.stage ? states.get(prev.key) : undefined;
      return !!state && parts.length > 0 && parts.every(p => state.finish.has(p));
    },
    holding: (join, instance) => {
      const base = asPartSet(sm.present.get(`${join}|${instance}`)), state = playing.get(`${join}|${instance}`);
      if (!state || !base.size) return base;
      const start = asPartSet(state.start), shown = state.hiddenInstalled?.size ? start.union(state.hiddenInstalled) : start;
      return base.isSubsetOf(shown) ? base : new BitBuilder(undefined, base.table).addIntersection(base, shown).freeze();
    },
    installedLater: p => {
      const { home, threads } = stage.fastener(p) ?? {};
      return walk.slice(stage.here + 1, Math.max(stage.here + 1, home?.until ?? -1)).some(id => sm.nodes.get(id)?.instances.some(inst => inst.arrivals.some(b => b.kind === 'unit' && b.occ.includes(p)
        && (!threads?.length || threads.some(q => !b.occ.includes(q) && (inst.startParts.includes(q) || inst.baseParts.includes(q) || inst.arrivals.some(c => c.order <= b.order && c.occ.includes(q))))))));
    },
    loose: inst => fasteners.size ? fasteners.keysAt(Math.min(stage.at.fasteners, fasteners.version)).filter(p => { const f = stage.fastener(p); return f?.state === 'backed-out' && f.off && inst.partsAfter.includes(p); }).join(' ') : '',
    reference: parts => { const p = references.size ? parts.find(q => references.has(q)) : undefined; return p && `${sm.nodes.get(sm.owner.get(p)?.join ?? '')?.label ?? 'a reference'} (${p})`; },
  };
  const played = ({ list, books }: Play, id: string, groups: readonly number[]): (() => Operation[]) => {
    let own: Operation[] | undefined;
    return () => own ??= list.map((op, i) => {
      const { instance, group, turning, to, changes, edits, turns } = books[i] as Book, displaced = new Offsets(poses, initial, op.frame, groups[2 * group]);
      let present = stage.holding(id, instance);
      for (const [adds, parts] of changes) present = adds ? present.union(parts) : present.without(parts);
      if (edits) displaced.edits = edits;
      const bound: Operation = { ...op, present, displaced, rotations: turnsAt(groups[2 * group + 1] as number, turning, to) }, parts = operationParts.get(op);
      for (const [part, turn] of turns) setTurn(bound, part, turn);
      if (parts !== undefined) operationParts.set(bound, parts);
      return bound;
    });
  };
  const stateNow = (p: string): PartState => ({ pose: poses.get(p), turn: rotations.get(p), fastener: fasteners.get(p), waits: waits.has(p) });
  const putState = (p: string, { pose: at, turn, fastener: f, waits: still }: PartState): void => {
    if (at) poses.set(p, at); else poses.delete(p);
    setRotation(p, turn);
    if (f) fasteners.set(p, f); else fasteners.delete(p);
    if (still) waits.set(p, true);
  };
  const plays = new Map<string, Played>();
  for (const [here, id] of walk.entries()) {
    const node = sm.nodes.get(id), start = marks();
    if (!node?.exists) {
      begun.set(id, start);
      ended.set(id, start);
      continue;
    }
    if (benchInspection(node.join)) {
      const basePoses = poses.view(), baseTurns = rotations.view(), addedPoses = new Map<string, Vec3>(), addedTurns = new Map<string, FrameRotation>();
      for (const inst of node.instances) for (const p of inst.startParts) {
        if (!basePoses.has(p) && !addedPoses.has(p)) addedPoses.set(p, frameOf(inst.id));
        const turn = frameTurns.get(inst.id);
        if (turn) addedTurns.set(p, turn);
      }
      const scene = addedPoses.size ? overlay(basePoses, addedPoses) : basePoses, turned = addedTurns.size ? overlay(baseTurns, addedTurns) : baseTurns;
      for (const inst of node.instances) scenes.set(inst.id, new Map(inst.startParts.map(p => [p, { pose: scene.get(p) ?? frameOf(inst.id), turn: turned.get(p), fastener: fasteners.get(p) }])));
      bench.set(id, { poses: scene, turns: turned });
      continue;
    }
    const borrowed = node.lifetime === 'step' ? new Map(node.instances.flatMap(inst => inst.partsAfter.map(p => [p, stateNow(p)] as const))) : null;
    if (borrowed) for (const inst of node.instances) {
      const scene = scenes.get(inst.id);
      for (const p of inst.partsAfter) putState(p, { pose: scene?.get(p)?.pose ?? frameOf(inst.id), turn: scene?.get(p)?.turn, fastener: scene ? scene.get(p)?.fastener : fasteners.get(p) });
    }
    Object.assign(stage, { id, here, node, groups: [] });
    const play = playJoin(model, stage, admitted);
    plays.set(id, { play, ops: played(play, id, stage.groups) });
    ended.set(id, marks());
    if (!borrowed) continue;
    for (const inst of node.instances) scenes.set(inst.id, new Map(inst.partsAfter.map(p => [p, { ...stateNow(p), pose: poses.get(p) ?? initial(p) }])));
    for (const [p, state] of borrowed) putState(p, state);
  }
  const ids = [...plays.keys(), ...bench.keys()].length === plays.size ? [...plays.keys()] : walk.filter(id => plays.has(id) || bench.has(id));
  const posed = (at: ReadonlyMap<string, Marks>) => new Snapshot<ReadonlyMap<string, Vec3>>(id => { const own = at.get(id); return own ? poses.view(own.poses) : bench.get(id)?.poses; }, () => walk);
  const turnedAt = (at: ReadonlyMap<string, Marks>, whole: boolean) => new Snapshot<ReadonlyMap<string, FrameRotation>>(id => { const own = plays.has(id) ? at.get(id) : undefined; return own ? whole ? rotations.view(own.turns) : turnsAt(own.turns) : bench.get(id)?.turns; }, () => ids);
  const courses = (): ReadonlyMap<string, string> => {
    const out = new Map([...admitted].map(part => [part, String(initial(part))]));
    let from = { poses: 0, turns: 0 };
    for (const id of ['', ...walk]) {
      const to = id ? ended.get(id) : begun.get(walk[0] ?? '');
      if (!to) continue;
      for (const [part, at] of poses.written(from.poses, to.poses)) out.set(part, `${out.get(part)};${id}@${String(at)}`);
      for (const [part, turn] of rotations.written(from.turns, to.turns)) out.set(part, `${out.get(part)};${id}/${String(turn?.matrix)}`);
      from = to;
    }
    return out;
  };
  return {
    courses, gaps, initial, before: posed(begun), after: posed(ended), turnsBefore: turnedAt(begun, false), turnsAfter: turnedAt(ended, true),
    plays, ops: new Snapshot<Operation[]>(id => bench.has(id) ? EMPTY_OPS : plays.get(id)?.ops(), () => ids),
    problems: [...plays.values()].flatMap(({ play }) => play.problems.map(problem => ({ ...problem, sample: sm.sample.label }))),
  };
}

const fastenerFact = ({ fasteners }: PlayFacts, f: Fastener): Fastener => into(fasteners, JSON.stringify(f), () => f);
const receivers = new WeakMap<Project, Map<string, string[]>>();
const threadsInto = (project: Project, id: string): string[] => into(memoWeak(receivers, project, () => new Map<string, string[]>()), id, () => (project.connectionsOf.get(id) ?? []).flatMap(c => c.members.some(x => x.occId === id && x.role !== 'threaded-into') ? c.members.filter(x => x.role === 'threaded-into' && x.occId !== id).map(x => x.occId) : []));
const threadsOf = (project: Project, p: string, f: Fastener | undefined): string[] => [...new Set([...threadsInto(project, p), ...f?.declared ? [f.declared.mate] : []])];

function playJoin(model: OperationModel, stage: Stage, admitted: ReadonlySet<string>): Play {
  const written = must(model.written.get(stage.id), 'what is written of a join'), known = into(written.plays, playedText(stage.node), () => []), k = known.findIndex(one => fits(one, stage)), play = known[k];
  if (play) {
    play.state = model.facts.state;
    for (const change of play.acts) change(stage);
    if (k) known.unshift(...known.splice(k, 1));
    return play;
  }
  const { project, movable, planner, facts } = model, made: Play = { state: facts.state, ...draftJoin({ project, movable, facts }, written, stage.node, { stage, planner }) };
  if (stage.node.instances.every(inst => inst.arrivals.every(a => a.occ.every(p => admitted.has(p))))) known.unshift(made);
  return made;
}

interface Drafting { project: Project; movable: ReadonlySet<string>; facts: PlayFacts }
interface Open { stage: Stage | null; planner: BeatPlanner | null }
function draftJoin(model: Drafting, { join, teaching }: Pick<Written, 'join' | 'teaching'>, node: PlayedNode, open: Open): Omit<Play, 'state'> {
  const { project, movable, facts } = model, { id } = join, label = '', here = (): Stage => must(open.stage, 'the build being drafted'), nameOf = (p: string): string => occName(project, p), partOf = (p: string): string => project.occ.get(p)?.geomId ?? p;
  const trail: [(at: Stage) => unknown, unknown][] = [], acts: ((at: Stage) => void)[] = [], effect: unknown[] = [], once = new Set<string>(), problems: Problem[] = [], list: Operation[] = [];
  const { poses: { version: posesAt }, rotations: { version: turnsAt }, fasteners: { version: fastenersAt }, waits: { version: waitsAt } } = here();
  const look = <T>(read: (at: Stage) => T, seen: T = read(here())): T => { trail.push([read, seen]); return seen; };
  const act = (does: unknown, change: (at: Stage) => void): void => { change(here()); acts.push(change); effect.push(does); };
  const seats = new Map<string, Seat | undefined>(), seatOf = (p: string): Seat | undefined => movable.has(realOf(p)) ? into(seats, p, () => look(at => at.sm.sample.seat(p))) : project.occ.get(realOf(p));
  const sm: SeenBuild = { sample: { seat: seatOf, label, narration: { get: p => look(at => at.sm.sample.narration?.get(p)) } } }, lentFrom = (p: string): string => registrationOf(sm.sample, p);
  const first = (key: string): boolean => !once.has(key) && !!once.add(key);
  const frameAt = (rid: string | undefined): Vec3 => rid ? look(at => at.sm.frames.get(rid)?.offset) ?? ZERO : ZERO;
  const onBench = (rid: string): boolean => look(at => at.sm.frames.get(rid)?.kind === 'bench');
  const hasPose = (p: string): boolean => { if (first(`has ${p}`)) look(at => at.placed(p), here().poses.valueAt(p, posesAt) !== undefined); return here().poses.has(p); };
  const poseOf = (p: string): Vec3 => { if (first(`pose ${p}`)) look(at => at.pose(p), here().poses.valueAt(p, posesAt) ?? here().initial(p)); return here().poses.get(p) ?? here().initial(p); };
  const knowsTurn = (p: string): void => { if (first(`turn ${p}`)) look(at => at.turnOf(p), here().rotations.valueAt(p, turnsAt)); };
  const rotationOf = (p: string): FrameRotation | undefined => { knowsTurn(p); return here().rotations.get(p); };
  const fastener = (p: string): Fastener | undefined => { if (first(`fastener ${p}`)) look(at => at.fastener(p), here().fasteners.valueAt(p, fastenersAt)); return here().fasteners.get(p); };
  const change = (p: string, to: (f: Fastener) => Fastener): void => {
    const next = fastenerFact(facts, to({ ...fastener(p) }));
    act([p, next], at => { at.fasteners.set(p, next); });
  };
  const without = (key: 'short' | 'off') => (f: Fastener): Fastener => { const { [key]: _gone, ...rest } = f; return rest; };
  const stillWaits = (p: string): boolean => { if (first(`waits ${p}`)) look(at => at.waitsFor(p), here().waits.valueAt(p, waitsAt) !== undefined); return here().waits.has(p); };
  const placeOf = (p: string): Vec3 => stillWaits(p) ? look(at => at.waiting.get(p)?.seat) ?? ZERO : poseOf(p);
  const headed = (p: string): boolean => !!seatOf(p)?.fastener?.head;
  const threadsFrom = (p: string): string[] => threadsOf(project, p, fastener(p));
  const stands = (p: string, state: FastenerState): Vec3 | undefined => fastener(p)?.state === state ? fastener(p)?.off : undefined;
  const short = (p: string): Vec3 | undefined => fastener(p)?.short;
  const homeOf = (p: string): Fastener['home'] => fastener(p)?.home;
  const homeLater = (p: string): boolean => { fastener(p); return look(at => (at.fastener(p)?.home?.until ?? -1) > at.here); };
  const books: Books = {
    of: new Map(), holds: (op, p) => {
      const { instance, changes } = must(books.of.get(op), 'the parts around an operation');
      for (let i = changes.length - 1; i >= 0; i--) if (changes[i]?.[1].includes(p)) return !!changes[i]?.[0];
      return look(at => at.holding(id, instance).has(p));
    },
  };
  let groups = 0;

  for (const inst of node.instances) for (const p of inst.startParts) if (!hasPose(p)) {
    const start = look(at => at.waiting.get(p)?.start) ?? frameAt(inst.id), turned = look(at => at.waiting.get(p)?.rotation);
    act([p, start, turned], at => {
      at.poses.set(p, start);
      if (turned) at.turn(p, turned);
    });
  }
  act('begin', at => { at.begin(); });
  if (!node.instances.some(i => i.arrivals.length) && !teaching?.feed) { Object.assign(open, { stage: null, planner: null }); return { trail, acts, effect: sha256(JSON.stringify(effect)), problems, list, books: [] }; }
  node.instances.forEach((inst, n) => {
    const heldBy = (q: string, earlier: (b: Arrival) => boolean): boolean => inst.startParts.includes(q) || inst.arrivals.some(b => earlier(b) && b.occ.includes(q)) || look(at => !!at.node.instances[n]?.baseParts.includes(q));
    const receiverPresent = (p: string, arrival: Arrival): boolean => (fastener(p)?.threads ?? []).some(q => heldBy(q, b => b.order <= arrival.order));
    const threadOf = (occ: readonly string[], order: number): string | undefined => {
      const mates = [...new Set(occ.flatMap(threadsFrom))].filter(q => hasPose(q) && heldBy(q, b => b.order < order));
      return mates.length === 1 ? mates[0] : undefined;
    };
    const anchorFor = (fits: (p: string, at: Stage) => boolean): string | undefined => {
      const holds = (at: Stage) => (p: string): boolean => !at.sm.sample.seat(p)?.fastener?.head && fits(p, at);
      return look(at => inst.origin.find(holds(at)) ?? at.node.instances[n]?.baseParts.find(holds(at)) ?? inst.startParts.find(holds(at)));
    };
    const anchor = anchorFor(() => true), frame: Vec3 = anchor ? placeOf(anchor) : frameAt(inst.id);
    const anchorOf = (a: Arrival): string | undefined => {
      if (!stateMove(a)) return anchor;
      const body = lentFrom(a.occ[0] ?? '');
      return anchorFor((p, at) => registrationOf(at.sm.sample, p) === body) ?? anchor;
    };
    const byOrder = new Map<number, Arrival[]>();
    for (const a of inst.arrivals) pushTo(byOrder, a.order, a);
    const loose = inst.arrivals.some(a => a.kind === 'actuate') ? look(at => { const own = at.node.instances[n]; return own ? at.loose(own) : ''; }).split(' ').filter(Boolean) : [];
    for (const order of [...byOrder.keys()].sort((x, y) => x - y)) {
      const window = (byOrder.get(order) ?? []).sort((x, y) => x.sub - y.sub);
      const ends: [readonly string[], Vec3, Operation['kind'], Vec3, FastenerState | undefined][] = [];
      for (const a of window) {
        const lead = a.occ[0] ?? '';
        const seen = !!a.startLegs || (a.kind === 'unit' && !!a.unit && onBench(a.unit) && look(at => at.shownBefore(a.occ)));
        const screw = (a.kind === 'unscrew' || a.kind === 'retighten') && a.occ.length === 1 && fastener(lead)?.leftBehind ? lead : '';
        const out = screw ? stands(screw, 'backed-out') : undefined;
        const seat = out ? sub(poseOf(screw), out) : screw && a.kind === 'unscrew' && !stands(screw, 'held') ? poseOf(screw) : undefined;
        const thread = a.kind !== 'unit' && a.kind !== 'actuate' && a.occ.length && a.occ.every(headed) ? threadOf(a.occ, a.order) : undefined;
        const own = anchorOf(a), anchorAt = own ? placeOf(own) : frame;
        const carrier = a.stackScrew && join.inputs?.[a.input]?.screw ? a.stackScrew : undefined;
        const at = seat ?? (carrier ? placeOf(carrier) : thread && len(sub(placeOf(thread), anchorAt)) > 1e-9 ? placeOf(thread) : anchorAt);
        const riding = carries(a) && a.occ.some(q => !stands(q, 'backed-out'));
        const transportingShort = a.kind === 'unit' || shortUnitPush(a);
        const offOf = (p: string): Vec3 | undefined => stands(p, 'held') ?? (transportingShort ? short(p) : undefined) ?? (riding ? stands(p, 'backed-out') : undefined);
        const rotation = a.kind === 'actuate' ? rotationOf(lead) : own && !a.approach ? rotationOf(own) : look(s => s.frameTurn(inst.id));
        const back = rotation && seen && a.kind === 'unit' && !a.startLegs ? invertRigid(rotation.matrix) : null, moves = back ? new Set(a.occ) : null;
        const poseIn = back ? (p: string): Vec3 => moves?.has(p) ? add(at, transformDir(back, sub(poseOf(p), at))) : poseOf(p) : poseOf;
        const offIn = back ? (p: string): Vec3 | undefined => {
          const off = offOf(p);
          return off && moves?.has(p) ? transformDir(back, off) : off;
        } : offOf;
        const reference = a.kind === 'unit' || a.kind === 'actuate' ? look(s => s.reference(a.occ)) : undefined;
        const op = operationOf(sm, join, inst, a, at, poseIn, problems, nameOf, { reference, unitFrame: () => frameAt(a.unit ?? undefined), fromWhereItIs: seen, standsOff: offIn });
        if (!op && a.kind === 'retighten') for (const p of a.occ) if (len(sub(poseOf(p), anchorAt)) <= 1e-6 && short(p)) change(p, without('short'));
        if (!op) continue;
        if (op.stack) operationParts.set(op, a.occ.map(partOf).sort().join('+'));
        if ((a.kind === 'unit' || a.kind === 'actuate') && a.occ.some(p => !sameTransform(rotationOf(p), rotationOf(lead)))) {
          problems.push({ code: 'MIXED_POSE', join: id, sample: label, message: `${id}: the moving result contains CAD parts left in different rigid working poses` });
          continue;
        }
        if (a.kind === 'unit' && a.occ.some(p => !sameRotation(rotationOf(p), rotation))) {
          problems.push({ code: 'WORKING_FRAME_MISMATCH', join: id, sample: label, message: `${nameOf(lead)}: turn the prepared result to the receiver's working orientation before installing it` });
          continue;
        }
        const turning = op.movers, group = groups++;
        act(['turning', turning, rotation], s => { s.groups.push(s.poses.version, s.rotations.version); });
        op.rotations = here().turnsAt(here().rotations.version, turning, rotation);
        const about = a.kind === 'actuate' ? op.start.offset : at, turn = (q: Vec3): Vec3 => rotation ? add(about, transformDir(rotation.matrix, sub(q, about))) : q;
        if (rotation) {
          const asInstalled = op.kind === 'unscrew' || op.kind === 'retighten' || (op.kind === 'push' && !a.approach), { offset: end } = op.end;
          for (const ph of op.phases) for (const p of asInstalled ? [ph.to] : [ph.from, ph.to]) if (!asInstalled || op.kind === 'unscrew') p.offset = turn(p.offset);
          op.start = op.phases[0]?.from ?? op.start;
          op.end = { ...op.end, offset: op.kind === 'retighten' ? end : turn(end) };
          if (op.hinge) op.hinge = { ...op.hinge, origin: transformPoint(rotation.matrix, op.hinge.origin), axis: unit(transformDir(rotation.matrix, op.hinge.axis)) };
        }
        if (a.startLegs) {
          const p = elemAt(a.occ, 0);
          const point = seatOf(p)?.center ?? ZERO;
          const destination = rotation?.matrix ?? IDENTITY;
          const atStart = add(poseOf(p), sub(transformPoint(rotationOf(p)?.matrix ?? IDENTITY, point), transformPoint(destination, point)));
          for (const ph of op.phases) for (const pt of [ph.from, ph.to]) if (pt.fromStart) pt.offset = add(atStart, transformDir(destination, pt.fromStart));
          op.start = elemAt(op.phases, 0).from;
        }
        if (seen && op.phases.length && len(sub(op.start.offset, turn(add(at, a.legs[0] ?? ZERO)))) > 1e-6) op.fromBench = true;
        if (a.kind === 'unit' && a.unit && !a.startLegs) {
          const { unit: rid } = a;
          if (look(({ sm: { frames } }) => frames.get(rid)?.kind === 'bench' && !frames.get(rid)?.authoredOffset)) {
            const gap = sub(turn(add(at, a.legs[0] ?? (a.dir ? scale(a.dir, a.distance) : ZERO))), sub(poseOf(lead), offOf(lead) ?? ZERO));
            if (len(gap) > 1e-6) act([rid, gap], s => { s.gaps.set(rid, gap); });
          }
        }
        const raw = a.held && op.movers.length && op.movers.every(p => homeLater(p) && (receiverPresent(p, a) || !look(s => s.installedLater(p)))) ? homeOf(op.movers[0] ?? '')?.off : undefined;
        const inPlace = raw && rotation ? transformDir(rotation.matrix, raw) : raw;
        if (raw && inPlace && op.movers.every(p => {
          const o = homeOf(p)?.off;
          return !!o && len(sub(o, raw)) < 1e-9;
        })) {
          const last = op.phases[op.phases.length - 1];
          if (last) op.phases[op.phases.length - 1] = { ...last, to: { ...last.to, offset: add(last.to.offset, inPlace) }, label: 'put in, held out of its thread' };
          op.end = { ...op.end, offset: add(op.end.offset, inPlace) };
          for (const p of op.movers) change(p, f => ({ ...f, state: 'held', off: inPlace }));
        }
        const reachesThread = (p: string): boolean => a.kind === 'unit' && fastener(p)?.state === 'held' && homeLater(p) && (!fastener(p)?.threads?.length || receiverPresent(p, a));
        const standing = carries(a) ? op.movers.filter(p => !!fastener(p) && (!!stands(p, 'held') || (riding && !!stands(p, 'backed-out')) || reachesThread(p))) : [];
        if (transportingShort) for (const p of op.movers) if (short(p) && !standing.includes(p)) standing.push(p);
        const turnedOut = op.phases.some(ph => ph.kind === 'turn') ? standing.filter(p => !!offOf(p)) : [];
        if (turnedOut.length) problems.push({ code: turnedOut.some(p => !!short(p)) ? 'SHORT_MEMBER_TURN' : 'HELD_STANDOFF_TURN', join: id, sample: label, warning: true, message: `${id} turns a unit whose retained members (${[...new Set(turnedOut.map(nameOf))].slice(0, 3).join(', ')}) stand away from their seats: loose, they turn with it`, alternatives: [turnedOut.some(p => !!short(p)) ? 'push the staged members home before the turn' : 'retighten them before the turn', 'move the unit in a straight line instead'] });
        const byOff = new Map<string, { off: Vec3; movers: string[]; already: boolean; state: FastenerState | undefined }>();
        for (const p of standing) {
          const now = offOf(p);
          const rawOff = homeOf(p)?.off ?? ZERO;
          const off = now ?? (rotation ? transformDir(rotation.matrix, rawOff) : rawOff);
          const state = fastener(p)?.state;
          into(byOff, `${off.map(v => Math.round(v * 1e6) / 1e6).join(',')}|${now ? 'out' : 'in'}|${state}`, () => ({ off, movers: [], already: !!now, state })).movers.push(p);
        }
        const extra = [...byOff.values()].map(({ off, movers, already, state }, k) => {
          const held: Operation = { ...op, key: `${op.key}|held${k ? k + 1 : ''}`, movers, ...(state ? { fastenerState: state } : {}), phases: op.phases.map(ph => ({ ...ph, from: { ...ph.from }, to: { ...ph.to } })) };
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
          for (const p of movers) if (!short(p)) change(p, f => ({ ...f, off: outAt(held.end) }));
          return held;
        });
        if (standing.length) op.movers = op.movers.filter(p => !standing.includes(p));
        const added: string[] = [], gone: string[] = [];
        for (const b of inst.arrivals) {
          if (b.order < a.order || (b.order === a.order && b.stackScrew && b.stackScrew === a.stackScrew && b.sub < a.sub)) added.push(...b.occ);
          if (b.order === a.order && ((b.kind === 'leave') !== (a.kind === 'leave') || (b !== a && lentFrom(b.occ[0] ?? '') !== lentFrom(lead)))) gone.push(...b.occ);
        }
        gone.push(...op.movers);
        const copy = look(s => isCopy(s.sm.copies, id, inst.id, a.order));
        for (const one of [op, ...extra]) {
          books.of.set(one, { instance: inst.id, group, turning, to: rotation, changes: [...(added.length ? [[true, added] as [boolean, string[]]] : []), [false, gone]], turns: [] });
          if (copy) one.copy = true;
          if (!one.movers.length) continue;
          const decl = one.movers.length === 1 ? fastener(one.movers[0] ?? '')?.declared : undefined;
          if (decl) {
            one.threadedOnto = decl.mate;
            one.threadAxis = decl.axis;
          }
          retainedThreadContact(one, sm);
          list.push(one);
          for (const p of one.movers) if (a.short && !a.unit) change(p, f => ({ ...f, short: sub(one.end.offset, one.frame) }));
          else if (((a.kind === 'push' && !a.unit) || a.kind === 'unscrew') && short(p)) change(p, without('short'));
          if (a.kind === 'actuate' || a.kind === 'retighten') for (const p of one.movers) {
            const f = fastener(p);
            if (!f?.short) continue;
            const o = a.kind === 'actuate' ? add(f.short, sub(one.end.offset, one.start.offset)) : sub(one.end.offset, anchorAt);
            change(p, len(o) <= 1e-6 ? without('short') : was => ({ ...was, short: o }));
          }
          const turned = new Map<FrameRotation | undefined, FrameRotation | undefined>(), turns: [string, FrameRotation | undefined][] = [];
          for (const p of one.movers) {
            const was = one.rotations?.get(p);
            if (!turned.has(was)) turned.set(was, rotationAt(one, p, one.end));
            turns.push([p, turned.get(was)]);
          }
          act(turns, s => { for (const [p, to] of turns) s.turn(p, to); });
          ends.push([one.movers, one.end.offset, one.kind, one.frame, fastenerTransition(a)]);
        }
      }
      for (const [movers, , kind] of ends) if (kind === 'actuate') for (const p of loose) if (!movers.includes(p) && fastener(p)?.state === 'backed-out' && fastener(p)?.off) change(p, f => ({ ...f, leftBehind: true }));
      for (const [movers, end, kind, seat, state] of ends) {
        act([movers, end], s => {
          for (const p of movers) {
            s.poses.set(p, end);
            s.waits.delete(p);
          }
        });
        for (const p of movers) if (state || (kind === 'retighten' && fastener(p)?.off) || kind === 'unscrew') change(p, f => ({ ...(kind === 'retighten' ? without('off')(f) : f), ...(state ? { state } : {}), ...(kind === 'unscrew' ? { off: sub(end, seat) } : {}) }));
      }
    }
  });
  const inputCount = join.inputs?.length ?? 0;
  for (const [key, n] of Object.entries(teaching?.feed ?? {})) if (Number(key) >= inputCount || list.some(op => op.input === Number(key) && op.phases.length <= n)) {
    problems.push({ code: 'BAD_TEACHING', join: id, sample: label, message: `teaching.feed input ${key} needs an existing input and at least one assembly phase after its ${n} feeding phases` });
  }
  concurrentThreads(list, teaching);
  const played = list.filter(op => !op.copy);
  if (played.length) {
    resolveMagazineQueues(played, sm, problems, nameOf, join);
    const groups = [...new Set(played.map(op => op.instance))].map((inst): InstanceBeats => {
      const group = played.filter(op => op.instance === inst);
      return { group, beats: must(open.planner, 'the planner').sampleBeats(group, teaching) };
    });
    waitingParts(groups, books);
    concurrentPathsApart(played, groups, teaching, sm, problems, nameOf, books, knowsTurn);
    pushedApart(played);
    parallelStacksApart(played, groups, sm, problems, nameOf);
  }
  const bookOf = list.map(op => must(books.of.get(op), 'the parts around an operation'));
  for (const op of list) delete op.rotations;
  Object.assign(open, { stage: null, planner: null });
  return { trail, acts, effect: sha256(JSON.stringify(effect)), problems, list, books: bookOf };
}

interface InstanceBeats { group: Operation[]; beats: Beat[] }

function waitingParts(groups: readonly InstanceBeats[], { of, holds }: Books): void {
  const displace = (op: Operation, entries: Iterable<readonly [string, Vec3]>, dropZero = true): void => {
    const list = [...entries].filter(([p]) => !op.movers.includes(p)), book = of.get(op);
    if (!list.length || !book) return;
    const edits = book.edits ??= new Map();
    book.changes.push([true, list.map(([p]) => p)]);
    for (const [p, at] of list) {
      const off = sub(at, op.frame);
      edits.set(p, dropZero && isZero(off, 1e-6) ? null : off);
    }
  };
  const turn = (op: Operation, p: string, r: FrameRotation | undefined): void => {
    if (!r) return;
    setTurn(op, p, r);
    of.get(op)?.turns.push([p, r]);
  };
  for (const { group, beats } of groups) {
    const moverRot = new Map<string, FrameRotation>(), fromBench = group.filter(next => next.fromBench), moved = new Map<string, { at: Vec3; instance: string }>();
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
          const queued: [string, Vec3][] = [];
          for (const next of move.ops) if (next.instance === op.instance && next.input === op.input && next.stack?.screw === op.stack?.screw && next.sub > op.sub) for (const p of next.movers) {
            queued.push([p, next.start.offset]);
            turn(op, p, next.rotations?.get(p));
          }
          displace(op, queued, false);
          for (const [p] of ahead) if (!op.movers.includes(p)) turn(op, p, moverRot.get(p));
          displace(op, ahead);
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
          const extra = new Map<string, Vec3>(), here = (p: string): boolean => holds(op, p), away = (p: string): boolean => !op.movers.includes(p);
          for (const next of fromBench) for (const p of next.movers) if (away(p) && !here(p)) extra.set(p, moved.get(p)?.at ?? next.start.offset);
          for (const [p, at] of later) if (away(p)) {
            extra.set(p, at);
            turn(op, p, moverRot.get(p));
          }
          for (const [p, m] of moved) if (m.instance !== op.instance && away(p) && !here(p)) extra.set(p, m.at);
          displace(op, extra);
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

function concurrentPathsApart(list: Operation[], groups: readonly InstanceBeats[], teaching: Teaching | undefined, sm: SeenBuild, problems: Problem[], nameOf: (p: string) => string, books: Books, knowsTurn: (p: string) => void): void {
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
    b.movers.forEach(knowsTurn);
    return own.every(([p, r]) => sameTransform(r, a.rotations?.get(p))) ? {} : { rotations: new Map(own.map(([p, r]) => [p, r ?? { matrix: IDENTITY, pivot: ZERO, part: p, local: ZERO }])) };
  };
  const remove = (op: Operation, peer: Operation): void => { books.of.get(op)?.changes.push([false, peer.movers]); };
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

function parallelStacksApart(list: Operation[], groups: readonly InstanceBeats[], sm: SeenBuild, problems: Problem[], nameOf: (p: string) => string): void {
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

function resolveMagazineQueues(ops: Operation[], sm: SeenBuild, problems: Problem[], nameOf: (p: string) => string, join?: Join): void {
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
    const spread = literalOf(join?.inputs?.[first.input]?.how.spread) ?? STACK_SPREAD_MM;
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
    const last = new Map<number, { moment: number; leg: number }>(), legs: number[] = [];
    const rows = merged.flatMap(beat => beat.moves.map(move => {
      const train = batches.indexOf(ofBatch(beat)), before = last.get(train), row = before && move.phase > 0 ? { moment: before.moment, leg: before.leg + 1 } : { moment: before ? before.moment + 1 : 0, leg: 0 };
      last.set(train, row);
      legs[row.moment] = Math.max(legs[row.moment] ?? 0, row.leg + 1);
      return { move, train, ...row };
    }));
    const moves = rows.map(({ move, train, moment, leg }) => ({ ...move, train, ...(scheduled ? { at: legs.slice(0, moment).reduce((sum, own) => sum + own, leg) } : {}) }));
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

function operationOf(sm: SeenBuild, { id: joinId, returns: goesBack }: Join, inst: PlayedInstance, a: Arrival, frame: Vec3, poseOf: (p: string) => Vec3, problems: Problem[], nameOf: (occId: string) => string,
  { reference, unitFrame, fromWhereItIs, standsOff }: { reference: string | undefined; unitFrame: () => Vec3; fromWhereItIs: boolean; standsOff: (p: string) => Vec3 | undefined }): Operation | null {
  if (reference) {
    problems.push({ code: 'REFERENCE_MOVES', join: joinId, sample: sm.sample.label, message: `${joinId} would move ${reference}, which is a reference: shown, never installed or moved`, alternatives: ['actuate a unit that holds no reference part'] });
    return null;
  }
  const key = [joinId, inst.id, a.input, a.order, a.sub, a.occ[0] ?? ''].join('|');
  const hinge = hingeOf(sm, a.hinge ?? (a.threadDriver && a.threadAxis && a.threadOrigin ? { axis: a.threadAxis, origin: a.threadOrigin, angle: 0, through: [a.threadDriver] } : null));
  const startOffset = carries(a) ? sub(poseOf(a.occ[0] ?? ''), standsOff(a.occ[0] ?? '') ?? ZERO) : poseOf(a.occ[0] ?? '');
  const approachStart = add(frame, a.legs[0] ?? (a.dir ? scale(a.dir, a.distance) : ZERO));
  if (carries(a)) {
    const at = (p: string, q: Vec3): boolean => len(sub(sub(poseOf(p), standsOff(p) ?? ZERO), q)) <= 1e-6;
    const home: Vec3 = a.kind === 'unit' && a.unit ? unitFrame() : frame;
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
    returns = goesBack === true;
    const to = a.hinge ? pose(start.offset, angle) : pose(add(start.offset, a.legs[0] ?? ZERO));
    const kind: Phase['kind'] = a.hinge ? 'turn' : 'line';
    const permits = a.hinge ? SEAT_ONLY : a.screw ? SEAT_THREAD : SEAT_DEFLECT;
    phases = [step(kind, pose(start.offset), to, permits, a.hinge ? 'turned on its hinge' : 'moved out', a.screw)];
    if (returns) phases.push(step(kind, to, pose(start.offset), permits, a.hinge ? 'turned back' : 'moved back', a.screw));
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
    key, join: joinId, instance: inst.id, input: a.input, ...(a.entry !== undefined ? { entry: a.entry } : {}), order: a.order, sub: a.sub, kind: a.kind,
    movers: a.occ, hinge, frame: [...frame] as Vec3, start: phases[0]?.from ?? start, end, phases, screw: a.kind === 'push' && !a.approach ? false : a.screw, stack, unit: a.unit, returns,
    ...(a.held ? { fastenerState: 'held' as const } : {}), ...(a.threadedOnto && a.threadAxis ? { threadedOnto: a.threadedOnto, threadAxis: a.threadAxis, ...(a.threadDriver ? { threadDriver: a.threadDriver } : {}) } : {}), present: [], displaced: [],
  };
}

function concurrentThreads(list: readonly Operation[], teaching: Teaching | undefined): void {
  const inputs = new Set((teaching?.concurrent ?? []).flat().flatMap(batch => teaching?.batches[batch] ?? []));
  for (const op of list) if (inputs.has(op.input)) op.phases = op.phases.map(ph => {
    if (!ph.thread) return ph;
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
