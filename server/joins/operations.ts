import { at as elemAt, must, numAt } from '../checked.ts';
import { realOf } from './tools.ts';
import { fastenerTransition, looseFastener } from './fastener.ts';
import type { Fastener, FastenerState } from './fastener.ts';
import type { Arrival, Hinged, Instance, SampleModel } from './resolve.ts';
import { insertionDir, stateMove } from './resolve.ts';
import { admittedOccurrences, registrationOf } from './project.ts';
import type { Graph, Problem, Teaching } from './model.ts';
import { STACK_SPREAD_MM, benchInspection, literalOf, teachingOf } from './model.ts';
import type { GuideStep, StepState } from './guide.ts';
import { isCopy } from './repeat.ts';
import type { Vec3 } from './vec.ts';
import { add, cross, invertRigid, isZero, len, round, roundVec, scale, sub, transformDir, transformPoint, unit } from './vec.ts';
import type { FrameRotation } from './working.ts';
import { IDENTITY, matrixQuaternion, rotationAt, sameRotation, sameTransform, turnMatrix } from './working.ts';
import { transformedBox } from './working.ts';
import { magazineQueuePlan } from '../../core/magazine-motion.js';
import { ease, screwProgress, screwTimeSplit } from '../../core/util.js';
import { Snapshot, Timeline } from './timeline.ts';

export interface Pose { offset: Vec3; angle: number; fromStart?: Vec3 }
interface Permits { seat: boolean; deflection: boolean; thread: boolean; boundedFlexure?: true }
export interface Phase { kind: 'line' | 'turn'; from: Pose; to: Pose; permits: Permits; label: string; weight: number; screwIn?: boolean }
interface OpHinge { axis: Vec3; origin: Vec3; angle: number; through: string[]; part: string; local: Vec3; axisLocal: Vec3 }
export interface Operation {
  key: string
  join: string
  instance: string
  input: number
  order: number
  sub: number
  kind: Arrival['kind']
  movers: string[]
  hinge: OpHinge | null
  frame: Vec3
  start: Pose
  end: Pose
  phases: Phase[]
  screw: boolean
  threadedOnto?: string
  threadAxis?: Vec3
  fastenerState?: FastenerState
  stack: { screw: string; order: string[]; checkedQueue?: true; unstaged?: Vec3 } | null
  unit: string | null
  returns: boolean
  present: string[]
  displaced: [string, Vec3][]
  fromBench?: true
  copy?: true
  rotations?: Map<string,FrameRotation>
  concurrent?: { movers: string[]; displaced: [string, Vec3][]; phases: Phase[]; rotations?: Map<string, FrameRotation> }[]
}

export function phasePose(phase: Pick<Phase, 'from' | 'to'>, f: number): Pose {
  return { offset: add(phase.from.offset, scale(sub(phase.to.offset, phase.from.offset), f)), angle: phase.from.angle + (phase.to.angle - phase.from.angle) * f };
}

const NONE: Permits = { seat: false, deflection: false, thread: false };
const LOWERED: Permits = { seat: false, deflection: true, thread: false, boundedFlexure: true };
const LOWERED_LABEL = 'lowered, held tilted';
export function ownRotations(op: Operation): Operation {
  const reads = new Set([...op.movers, ...op.present, ...op.displaced.map(([p]) => p), ...(op.concurrent ?? []).flatMap(c => [...c.movers, ...c.displaced.map(([p]) => p)])]);
  const own = (m: Map<string, FrameRotation>): Map<string, FrameRotation> => new Map([...m].filter(([p]) => reads.has(p)));
  const extra = (m: Map<string, FrameRotation> | undefined): boolean => !!m && [...m.keys()].some(p => !reads.has(p));
  if (!extra(op.rotations) && !(op.concurrent ?? []).some(c => extra(c.rotations))) return op;
  return { ...op, ...(op.rotations ? { rotations: own(op.rotations) } : {}), ...(op.concurrent ? { concurrent: op.concurrent.map(c => ({ ...c, ...(c.rotations ? { rotations: own(c.rotations) } : {}) })) } : {}) };
}
export function beforeLoweredFlexure(op: Operation): Operation | null {
  const lowered = (ph: Phase): boolean => ph.label === LOWERED_LABEL && ph.permits.boundedFlexure === true;
  if (!op.phases.some(lowered)) return null;
  return { ...op, phases: op.phases.map(ph => lowered(ph) ? { ...ph, permits: NONE } : ph) };
}
const ZERO: Vec3 = [0, 0, 0];
const pose = (offset: Vec3, angle = 0): Pose => ({ offset: [...offset] as Vec3, angle });
const samePose = (a: Pose, b: Pose): boolean => len(sub(a.offset, b.offset)) < 1e-6 && Math.abs(a.angle - b.angle) < 1e-9;

function hingeOf(sm: SampleModel, h: Hinged | null): OpHinge | null {
  if (!h) return null;
  const part = h.through[0] ?? '';
  const at = sm.sample.seat(part);
  const inv = at ? invertRigid(at.world) : null;
  return {
    axis: h.axis, origin: h.origin, angle: h.angle, through: [...h.through], part,
    local: inv ? transformPoint(inv, h.origin) : [...h.origin] as Vec3,
    axisLocal: inv ? unit(transformDir(inv, h.axis)) : [...h.axis] as Vec3,
  };
}

function pickupTurn(a: Arrival, start: Pose, angle: number, first: Vec3, inSight: boolean): Phase[] {
  if (a.kind !== 'unit' || Math.abs(start.angle - angle) < 1e-9 || (!inSight && len(sub(start.offset, first)) < 1e-6)) return [];
  return [{ kind: 'turn', from: pose(start.offset, start.angle), to: pose(start.offset, angle), permits: NONE, label: 'tilted where it waits', weight: 1 }];
}

function arrivalPhases(a: Arrival, frame: Vec3, start: Pose, inSight = false): Phase[] {
  const into: Permits = { seat: true, deflection: true, thread: a.screw || a.held === true };
  const angle = (a.hinge?.angle ?? 0) * Math.PI / 180;
  if (a.rocking && a.hinge && a.slideIn) {
    const legs = a.legs.length ? a.legs : a.dir ? [scale(a.dir, a.distance)] : [];
    const entry = a.coupled === 'entry';
    const out: Phase[] = entry ? [] : pickupTurn(a, start, angle, add(frame, legs[0] ?? ZERO), inSight);
    let from = pose(start.offset, entry ? 0 : angle), tilted = !entry;
    for (const v of legs) {
      const to = pose(add(frame, v), angle);
      if (!tilted && len(sub(from.offset, to.offset)) < 1e-9) continue;
      if (!samePose(from, to)) out.push({ kind: tilted ? 'line' : 'turn', from, to, permits: NONE, label: tilted ? 'carried held tilted' : 'tilted during entry', weight: 1 });
      from = to; tilted = true;
    }
    out.push({ kind: 'turn', from, to: pose(from.offset), permits: NONE, label: 'levelled clear of the seat', weight: 1 });
    if (len(sub(from.offset, frame)) > 1e-6) out.push({ kind: 'line', from: pose(from.offset), to: pose(frame), permits: into, label: 'slid flat into the seat', weight: 1 });
    return out;
  }
  if (a.rocking && a.hinge) {
    const legs = a.legs.length ? a.legs : a.dir ? [scale(a.dir, a.distance)] : [];
    const points = a.coupled ? legs.map(v => pose(add(frame, v), angle)) : [...legs.map(v => pose(add(frame, v), angle)), pose(frame, angle)];
    const out: Phase[] = pickupTurn(a, start, angle, add(frame, legs[0] ?? ZERO), inSight);
    let from = pose(start.offset, angle);
    for (const to of points) {
      if (!samePose(from, to)) out.push({ kind: 'line', from, to, permits: LOWERED, label: LOWERED_LABEL, weight: 1 });
      from = to;
    }
    const moving = len(sub(from.offset, frame)) > 1e-6;
    out.push({ kind: 'turn', from, to: pose(frame), permits: { seat: true, deflection: true, thread: false, boundedFlexure: true }, label: moving ? 'turned into the seat as it goes in' : 'rocked into the seat', weight: 1 });
    return out;
  }
  if(a.alignment&&a.hinge) return [
    {kind:'turn',from:pose(start.offset,angle),to:pose(start.offset),permits:NONE,label:'aligned clear of the receiver',weight:1},
    ...arrivalPhases({...a,alignment:false,hinge:null},frame,pose(start.offset)),
  ];
  if (a.hinge && a.kind === 'unit') {
    let at = add(frame, a.legs[0] ?? ZERO);
    const out: Phase[] = [];
    if (len(sub(start.offset, at)) > 1e-6) out.push({ kind: 'line', from: pose(start.offset), to: pose(at), permits: NONE, label: 'carried to its start', weight: 1 });
    out.push({ kind: 'turn', from: pose(at), to: pose(at, angle), permits: NONE, label: 'swung open at the start', weight: 1 });
    for (const to of a.legs.slice(1).map(v => add(frame, v))) { if (len(sub(to, at)) > 1e-6) out.push({ kind: 'line', from: pose(at, angle), to: pose(to, angle), permits: NONE, label: 'carried held open', weight: 1 }); at = to; }
    if (len(sub(at, frame)) > 1e-6) out.push({ kind: 'line', from: pose(at, angle), to: pose(frame, angle), permits: { seat: true, deflection: true, thread: false }, label: 'lowered, held open', weight: 1 });
    out.push({ kind: 'turn', from: pose(frame, angle), to: pose(frame), permits: { seat: true, deflection: false, thread: false }, label: 'swung closed at the seat', weight: 1 });
    return out;
  }
  const legs = a.legs.length ? a.legs : a.dir ? [scale(a.dir, a.distance)] : [];
  const points: Pose[] = [...legs.map((v,k) => k<(a.startLegs??0)?{...pose(add(start.offset,v)),fromStart:v}:pose(add(frame,v))),pose(frame)];
  const out: Phase[] = [];
  let from: Pose = a.startLegs?{...start,fromStart:ZERO}:start;
  for (let k = 0; k < points.length; k++) {
    const to = elemAt(points, k);
    if (len(sub(from.offset, to.offset)) < 1e-6) { from = to; continue; }
    const last = k === points.length - 1;
    out.push({ kind: 'line', from:{...from,offset:[...from.offset]}, to:{...to,offset:[...to.offset]}, permits: last ? into : NONE, label: last ? 'into the seat' : k === 0 && a.kind === 'unit' ? 'from its bench spot' : `to waypoint ${k + 1}`, weight: 1, ...(last && a.screw ? { screwIn: true } : {}) });
    from = to;
  }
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

function shareSnapshots<V>(): (current: Timeline<V> | ReadonlyMap<string, V>) => ReadonlyMap<string, V> {
  let previous: ReadonlyMap<string, V> | undefined;
  return current => {
    if (previous && previous.size === current.size) {
      let same = true;
      for (const [key, value] of current) if (!previous.has(key) || previous.get(key) !== value) { same = false; break; }
      if (same) return previous;
    }
    return previous = current instanceof Timeline ? current.view() : current instanceof Snapshot ? current : new Map(current);
  };
}

const turnLayers = new WeakMap<ReadonlyMap<string, FrameRotation>, { op: object; over: Map<string, FrameRotation>; added: string[] }>();
const setTurn = (op: Pick<Operation, 'rotations'>, part: string, rotation: FrameRotation): void => {
  if (!(op.rotations instanceof Snapshot)) { op.rotations?.set(part, rotation); return; }
  const was: ReadonlyMap<string, FrameRotation> = op.rotations;
  let layer = turnLayers.get(was);
  if (layer?.op !== op) { const over = new Map<string, FrameRotation>(), added: string[] = []; turnLayers.set(op.rotations = new Snapshot(p => over.get(p) ?? was.get(p), function* () { yield* was.keys(); yield* added; }, () => was.size + added.length), layer = { op, over, added }); }
  if (!layer.over.has(part) && !was.has(part)) layer.added.push(part);
  layer.over.set(part, rotation);
};

export function sampleOperations(model: { walk: string[]; graph: Graph; nameOf?: (occId: string) => string; partOf?: (occId: string) => string; threadsInto?: (occId: string) => string[]; steps?: readonly GuideStep[]; states?: ReadonlyMap<string, StepState>; segmentOf?: SegmentOf }, sm: SampleModel): { ops: Map<string, Operation[]>; problems: Problem[]; initial: (occId: string) => Vec3; after: Map<string, ReadonlyMap<string, Vec3>>; before: Map<string, ReadonlyMap<string, Vec3>>; gaps: Map<string, Vec3> } {
  const ops = new Map<string, Operation[]>();
  const problems: Problem[] = [];
  const poses = new Timeline<Vec3>();
  const poseSnapshot = shareSnapshots<Vec3>(), rotationSnapshot = shareSnapshots<FrameRotation>();
  const gaps = new Map<string, Vec3>();
  const rotations=new Timeline<FrameRotation>();
  const admitted = [...admittedOccurrences(sm.sample)], admittedSet = new Set(admitted);
  for(const p of admitted) { const r=sm.frames.get(sm.instanceOf.get(p)??'')?.rotation; if(r) rotations.set(p,r); }
  const rotationOf=(p:string):FrameRotation|undefined=>rotations.get(p);
  const turnsNow = (movers: readonly string[] = [], moving?: FrameRotation): Map<string, FrameRotation> => {
    const version = rotations.version, moved = new Set(movers.filter(p => admittedSet.has(p)));
    const read = (p: string): FrameRotation | undefined => moved.has(p) ? moving : admittedSet.has(p) ? rotations.valueAt(p, version) : undefined;
    return new Snapshot(read, function* () { for (const p of admitted) if (read(p)) yield p; });
  };
  sm.rotationsBefore=new Map(); sm.rotationsAfter=new Map();
  const waiting = new Map<string, { start: Vec3; seat: Vec3; rotation?: FrameRotation }>();
  for (const id of model.walk) for (const inst of sm.nodes.get(id)?.instances ?? []) for (const a of inst.waits ?? []) {
    const seat = sm.frames.get(inst.id)?.offset ?? ZERO, start = add(seat, a.legs[0] ?? ZERO), h = hingeOf(sm, a.rocking ? a.hinge : null);
    const rotation = h ? { matrix: turnMatrix(h.axis, h.origin, h.angle * Math.PI / 180), pivot: h.origin, part: h.part, local: h.local, axis: h.axis } : undefined;
    for (const p of a.occ) waiting.set(p, { start, seat, ...(rotation ? { rotation } : {}) });
  }
  const stillWaiting = new Set(waiting.keys());
  const placeOf = (p: string): Vec3 => stillWaiting.has(p) ? waiting.get(p)?.seat ?? ZERO : poseOf(p);
  const initial = (p: string): Vec3 => waiting.get(p)?.start ?? sm.frames.get(sm.instanceOf.get(p) ?? '')?.offset ?? ZERO;
  const poseOf = (p: string): Vec3 => poses.get(p) ?? initial(p);
  const graph = model.graph;
  const fasteners = (p: string): boolean => !!sm.sample.seat(p)?.fastener?.head;
  const threadOf = (occ: readonly string[], unit: ReadonlySet<string>): string | undefined => {
    const into = [...new Set(occ.flatMap(threadsInto))].filter(q => unit.has(q) && poses.has(q));
    return into.length === 1 ? into[0] : undefined;
  };
  const frameOf = (rid: string | undefined): Vec3 => (rid ? sm.frames.get(rid)?.offset : undefined) ?? ZERO;
  const home = new Map<string, string>();
  const after = new Map<string, ReadonlyMap<string, Vec3>>(), before = new Map<string, ReadonlyMap<string, Vec3>>();
  const steps = model.steps ?? [], states = model.states;
  const shownBefore = (join: string, parts: readonly string[]): boolean => {
    const at = steps.findIndex(st => st.join === join);
    const prev = at > 0 ? steps[at - 1] : undefined;
    const state = prev && prev.stage === steps[at]?.stage ? states?.get(prev.key) : undefined;
    return !!state && parts.length > 0 && parts.every(p => state.finish.has(p));
  };
  const playing = new Map<string, StepState>();
  for (const st of steps) if (st.kind === 'taught') { const state = states?.get(st.key), key = `${st.join}|${state?.played?.id}`; if (state?.played && !playing.has(key)) playing.set(key, state); }
  const shownAtStart = (join: string, instance: string): Set<string> | null => {
    const state = playing.get(`${join}|${instance}`);
    return state ? new Set([...state.start, ...(state.hiddenInstalled ?? [])]) : null;
  };
  const fastenerAt = new Map<string, Fastener>(), fastener = (p: string): Fastener => fastenerAt.get(p) ?? (fastenerAt.set(p, {}).get(p) as Fastener);
  const threadsInto = (p: string): string[] => { const mate = fastenerAt.get(p)?.declared?.mate; return [...new Set([...model.threadsInto?.(p) ?? [], ...mate ? [mate] : []])]; };
  const stands = (p: string, state: FastenerState): Vec3 | undefined => fastenerAt.get(p)?.state === state ? fastenerAt.get(p)?.off : undefined;
  const arrivals = [...sm.nodes.values()].flatMap(node => node.instances.flatMap(inst => inst.arrivals));
  for (const a of arrivals) if (a.threadedOnto && a.threadAxis && a.occ[0]) fastener(a.occ[0]).declared = { mate: a.threadedOnto, axis: a.threadAxis };
  for (const a of arrivals) if (a.held) for (const p of a.occ) fastener(p).threads = threadsInto(p);
  model.walk.forEach((id, at) => { for (const inst of sm.nodes.get(id)?.instances ?? []) for (const a of inst.arrivals) if (a.kind === 'retighten' && a.dir) for (const p of a.occ) { const f = fastenerAt.get(p); if (f?.threads && !f.home) f.home = { off: scale(a.dir, a.distance), until: at }; } });
  const receiverPresent = (p: string, inst: Instance, arrival: Arrival, externalOnly = false): boolean => {
    const present = new Set([...inst.baseParts, ...inst.startParts]);
    for (const b of inst.arrivals) if (b.order <= arrival.order) for (const q of b.occ) present.add(q);
    if (externalOnly) for (const q of arrival.occ) present.delete(q);
    return (fastenerAt.get(p)?.threads ?? []).some(q => present.has(q));
  };
  const installedIntoThreadBeforeRetighten = (p: string, from: number): boolean => model.walk.slice(from + 1, Math.max(from + 1, fastenerAt.get(p)?.home?.until ?? -1))
    .some(id => sm.nodes.get(id)?.instances.some(inst => inst.arrivals.some(b => b.kind === 'unit' && b.occ.includes(p) && (!fastenerAt.get(p)?.threads?.length || receiverPresent(p, inst, b, true)))));
  const short = (p: string): Vec3 | undefined => fastenerAt.get(p)?.short;
  const extra: Operation[] = [];
  const scenes = new Map<string, { poses: Map<string, Vec3>; turns: Map<string, FrameRotation>; fasteners: Map<string, Fastener> }>();
  const fastenersOf = (parts: readonly string[]): Map<string, Fastener> => new Map(parts.flatMap(p => { const f = fastenerAt.get(p); return f ? [[p, structuredClone(f)] as [string, Fastener]] : []; }));
  for (const id of model.walk) {
    const node = sm.nodes.get(id);
    if (!node?.exists) { before.set(id, poseSnapshot(poses)); after.set(id, poseSnapshot(poses)); continue; }
    if (benchInspection(node.join)) {
      const scene = new Map(poses), turned = new Map(rotations);
      for (const inst of node.instances) for (const p of inst.startParts) {
        if (!scene.has(p)) scene.set(p, frameOf(inst.id));
        const r = sm.frames.get(inst.id)?.rotation;
        if (r) turned.set(p, r);
      }
      for (const inst of node.instances) scenes.set(inst.id, {
        poses: new Map(inst.startParts.map(p => [p, scene.get(p) ?? frameOf(inst.id)])),
        turns: new Map(inst.startParts.flatMap(p => { const r = turned.get(p); return r ? [[p, r] as [string, FrameRotation]] : []; })),
        fasteners: fastenersOf(inst.startParts),
      });
      before.set(id, poseSnapshot(scene)); after.set(id, poseSnapshot(scene));
      sm.rotationsBefore.set(id, rotationSnapshot(turned)); sm.rotationsAfter.set(id, rotationSnapshot(turned));
      ops.set(id, []);
      continue;
    }
    const kept = node.lifetime === 'step' ? { poses: new Map(poses), rotations: new Map(rotations), waiting: new Set(stillWaiting), fasteners: new Map([...fastenerAt].map(([p, f]) => [p, structuredClone(f)] as [string, Fastener])) } : null;
    if (kept) for (const inst of node.instances) {
      const scene = scenes.get(inst.id);
      for (const p of inst.partsAfter) {
        poses.set(p, scene?.poses.get(p) ?? frameOf(inst.id));
        const r = scene?.turns.get(p);
        if (r) rotations.set(p, r); else rotations.delete(p);
        if (scene) { const f = scene.fasteners.get(p); if (f) fastenerAt.set(p, structuredClone(f)); else fastenerAt.delete(p); }
      }
    }
    const list: Operation[] = [];
    for (const inst of node.instances) for (const p of inst.startParts) if (!poses.has(p)) {
      poses.set(p, waiting.get(p)?.start ?? frameOf(inst.id)); home.set(p, inst.id);
      const turned = waiting.get(p)?.rotation;
      if (turned) rotations.set(p, turned);
    }
    before.set(id, poseSnapshot(poses));
    sm.rotationsBefore.set(id, rotationSnapshot(turnsNow()));
    for (const inst of node.instances) {
      let holds: { list: string[]; set: Set<string> } | undefined;
      const holding = (): { list: string[]; set: Set<string> } => {
        if (holds) return holds;
        const shown = shownAtStart(id, inst.id), list = [...(sm.present.get(`${id}|${inst.id}`) ?? [])].filter(q => !shown || shown.has(q)).sort();
        return holds = { list, set: new Set(list) };
      };
      const anchors = [...inst.origin, ...inst.baseParts, ...inst.startParts].filter(p => !fasteners(p));
      const anchor = anchors[0];
      const frame: Vec3 = anchor ? placeOf(anchor) : (sm.frames.get(inst.id)?.offset ?? ZERO);
      const bodyAnchors = new Map<string, string>();
      for (const p of anchors) { const body = registrationOf(sm.sample, p); if (!bodyAnchors.has(body)) bodyAnchors.set(body, p); }
      const anchorOf = (a: Arrival): string | undefined => stateMove(a) ? bodyAnchors.get(registrationOf(sm.sample, a.occ[0] ?? '')) ?? anchor : anchor;
      const byOrder = new Map<number, Arrival[]>();
      for (const a of inst.arrivals) byOrder.set(a.order, [...(byOrder.get(a.order) ?? []), a]);
      for (const order of [...byOrder.keys()].sort((x, y) => x - y)) {
        const group = (byOrder.get(order) ?? []).sort((x, y) => x.sub - y.sub);
        const ends: [string[], Vec3, Operation['kind'], Vec3, FastenerState | undefined][] = [];
        for (const a of group) {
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
          const rotation=a.kind==='actuate'?rotationOf(a.occ[0]??''):a.approach?sm.frames.get(inst.id)?.rotation:own?rotationOf(own):sm.frames.get(inst.id)?.rotation;
          const back = rotation && seen && a.kind === 'unit' && !a.startLegs ? invertRigid(rotation.matrix) : null;
          const poseIn = back ? (p: string): Vec3 => a.occ.includes(p) ? add(at, transformDir(back, sub(poseOf(p), at))) : poseOf(p) : poseOf;
          const offIn = back ? (p: string): Vec3 | undefined => { const off = offOf(p); return off && a.occ.includes(p) ? transformDir(back, off) : off; } : offOf;
          const op = operationOf(sm, id, inst, a, at, poseIn, problems, model.nameOf ?? (p => p), seen, offIn);
          if (!op && a.kind === 'retighten') for (const p of a.occ) if (len(sub(poseOf(p), anchorAt)) <= 1e-6) delete fastenerAt.get(p)?.short;
          if (!op) continue;
          if (model.partOf) operationParts.set(op, a.occ.map(model.partOf).sort().join('+'));
          if((a.kind==='unit'||a.kind==='actuate')&&a.occ.some(p=>!sameTransform(rotationOf(p),rotationOf(a.occ[0]??'')))) {
            problems.push({code:'MIXED_POSE',join:id,sample:sm.sample.label,message:`${id}: the moving result contains CAD parts left in different rigid working poses`});
            continue;
          }
          if(a.kind==='unit'&&a.occ.some(p=>!sameRotation(rotationOf(p),rotation))) {
            problems.push({code:'WORKING_FRAME_MISMATCH',join:id,sample:sm.sample.label,message:`${model.nameOf?.(a.occ[0]??'')??id}: turn the prepared result to the receiver's working orientation before installing it`});
            continue;
          }
          op.rotations = turnsNow(op.movers, rotation);
          const turn=(q:Vec3):Vec3=>rotation?add(at,transformDir(rotation.matrix,sub(q,at))):q;
          if(rotation) {
            const asInstalled=op.kind==='unscrew'||op.kind==='retighten';
            for(const ph of op.phases) for(const p of asInstalled?[ph.to]:[ph.from,ph.to]) if(!asInstalled||op.kind==='unscrew') p.offset=turn(p.offset);
            op.start=op.phases[0]?.from??op.start;
            op.end={...op.end,offset:asInstalled&&op.kind==='retighten'?op.end.offset:turn(op.end.offset)};
            if(op.hinge) { op.hinge={...op.hinge,origin:transformPoint(rotation.matrix,op.hinge.origin),axis:unit(transformDir(rotation.matrix,op.hinge.axis))}; }
          }
          if(a.startLegs) {
            const p=elemAt(a.occ,0),point=sm.sample.seat(p)?.center??ZERO,destination=rotation?.matrix??IDENTITY;
            const at=add(poseOf(p),sub(transformPoint(rotationOf(p)?.matrix??IDENTITY,point),transformPoint(destination,point)));
            for(const ph of op.phases) for(const point of [ph.from,ph.to]) if(point.fromStart) point.offset=add(at,transformDir(destination,point.fromStart));
            op.start=elemAt(op.phases,0).from;
          }
          if (seen && op.phases.length && len(sub(op.start.offset, turn(add(at, a.legs[0] ?? ZERO)))) > 1e-6) op.fromBench = true;
          if (a.kind === 'unit' && a.unit && !a.startLegs && sm.frames.get(a.unit)?.kind === 'bench' && !sm.frames.get(a.unit)?.authoredOffset) {
            const first = a.occ[0] ?? '', gap = sub(turn(add(at, a.legs[0] ?? (a.dir ? scale(a.dir, a.distance) : ZERO))), sub(poseOf(first), offOf(first) ?? ZERO));
            if (len(gap) > 1e-6) gaps.set(a.unit, gap);
          }
          const here = model.walk.indexOf(id);
          const homeOf = (p: string): { off: Vec3; until: number } | undefined => fastenerAt.get(p)?.home;
          const raw = a.held && op.movers.length && op.movers.every(p => (homeOf(p)?.until ?? -1) > here && (receiverPresent(p, inst, a) || !installedIntoThreadBeforeRetighten(p, here))) ? homeOf(op.movers[0] ?? '')?.off : undefined;
          const inPlace = raw && rotation ? transformDir(rotation.matrix, raw) : raw;
          if (raw && inPlace && op.movers.every(p => { const o = homeOf(p)?.off; return !!o && len(sub(o, raw)) < 1e-9; })) {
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
            const now = offOf(p), raw = homeOf(p)?.off ?? ZERO, off = now ?? (rotation ? transformDir(rotation.matrix, raw) : raw), state = fastenerAt.get(p)?.state;
            const key = `${off.map(v => Math.round(v * 1e6) / 1e6).join(',')}|${now ? 'out' : 'in'}|${state}`;
            byOff.set(key, { off, movers: [...(byOff.get(key)?.movers ?? []), p], already: !!now, state });
          }
          [...byOff.values()].forEach(({ off, movers, already, state }, n) => {
            const held: Operation = { ...op, key: `${op.key}|held${n ? n + 1 : ''}`, movers, ...(state ? { fastenerState: state } : {}), ...(op.rotations ? { rotations: op.rotations instanceof Snapshot ? op.rotations : new Map(op.rotations) } : {}), phases: op.phases.map(ph => ({ ...ph, from: { ...ph.from }, to: { ...ph.to } })) };
            const rides = already || !!a.short;
            const out = (at: Pose): Vec3 => already && op.hinge && Math.abs(at.angle) > 1e-12 ? transformDir(turnMatrix(op.hinge.axis, ZERO, at.angle), off) : off;
            if (rides) for (const ph of held.phases) { ph.from = { ...ph.from, offset: add(ph.from.offset, out(ph.from)) }; ph.to = { ...ph.to, offset: add(ph.to.offset, out(ph.to)) }; }
            else { const last = held.phases[held.phases.length - 1]; if (last) last.to = { ...last.to, offset: add(last.to.offset, off) }; }
            held.end = { ...held.end, offset: add(held.end.offset, out(held.end)) };
            held.start = held.phases[0]?.from ?? held.start;
            for (const p of movers) if (!short(p)) fastener(p).off = out(held.end);
            extra.push(held);
          });
          if (standing.length) op.movers = op.movers.filter(p => !standing.includes(p));
          const meets = holding(), present = new Set(meets.list);
          for (const b of inst.arrivals) if (b.order < a.order || (b.order === a.order && b.stackScrew && b.stackScrew === a.stackScrew && b.sub < a.sub)) for (const q of b.occ) present.add(q);
          for (const b of inst.arrivals) if (b.order === a.order && (b.kind === 'leave') !== (a.kind === 'leave')) for (const q of b.occ) present.delete(q);
          for (const b of inst.arrivals) if (b.order === a.order && b !== a && registrationOf(sm.sample, b.occ[0] ?? '') !== registrationOf(sm.sample, a.occ[0] ?? '')) for (const q of b.occ) present.delete(q);
          for (const q of op.movers) present.delete(q);
          const kept: string[] = [], added: string[] = [];
          for (const q of present) (meets.set.has(q) ? kept : added).push(q);
          added.sort();
          op.present = [];
          for (let i = 0, j = 0; i < kept.length || j < added.length;) op.present.push(j >= added.length || (i < kept.length && (kept[i] as string) < (added[j] as string)) ? kept[i++] as string : added[j++] as string);
          op.displaced = displacedPresent(op, op.present, poseOf);
          if (isCopy(sm.copies, id, inst.id, a.order)) op.copy = true;
          for (const one of [op, ...extra.splice(0)]) {
            if (one !== op) { one.present = op.present; one.displaced = op.displaced; if (op.copy) one.copy = true; }
            if (!one.movers.length) continue;
            const thread = one.movers.length === 1 ? fastenerAt.get(one.movers[0] ?? '')?.declared : undefined;
            if (thread) { one.threadedOnto = thread.mate; one.threadAxis = thread.axis; }
            retainedThreadContact(one, sm);
            list.push(one);
            for (const p of one.movers) if (a.short && !a.unit) fastener(p).short = sub(one.end.offset, one.frame); else if ((a.kind === 'push' && !a.unit) || a.kind === 'unscrew') delete fastenerAt.get(p)?.short;
            for (const f of a.kind === 'actuate' || a.kind === 'retighten' ? one.movers.map(p => fastenerAt.get(p)) : []) if (f?.short) { const o = a.kind === 'actuate' ? add(f.short, sub(one.end.offset, one.start.offset)) : sub(one.end.offset, anchorAt); if (len(o) <= 1e-6) delete f.short; else f.short = o; }
            for(const p of one.movers) { const r=rotationAt(one,p,one.end); if(r) rotations.set(p,r); else rotations.delete(p); }
            ends.push([one.movers, one.end.offset, one.kind, one.frame, fastenerTransition(a)]);
          }
        }
        for (const [movers, , kind] of ends) if (kind === 'actuate') for (const [p, f] of fastenerAt) if (f.state === 'backed-out' && f.off && !movers.includes(p) && inst.partsAfter.includes(p)) f.leftBehind = true;
        for (const [movers, end, kind, seat, state] of ends) for (const p of movers) {
          poses.set(p, end); stillWaiting.delete(p);
          if (kind !== 'actuate') home.set(p, inst.id);
          if (state) fastener(p).state = state;
          if (kind === 'retighten') delete fastener(p).off;
          if (kind === 'unscrew') fastener(p).off = sub(end, seat);
        }
      }
    }
    const feeds=teachingOf(graph,id)?.feed??{},inputCount=graph.joins.find(join=>join.id===id)?.inputs?.length??0;
    for(const [key,n]of Object.entries(feeds)){
      const input=Number(key),own=list.filter(op=>op.input===input);
      if(input>=inputCount||own.some(op=>op.phases.length<=n))problems.push({code:'BAD_TEACHING',join:id,sample:sm.sample.label,message:`teaching.feed input ${key} needs an existing input and at least one assembly phase after its ${n} feeding phases`});
    }
    const played = list.filter(op => !op.copy);
    resolveMagazineQueues(played,sm,problems,model.nameOf??(p=>p),graph);
    waitingParts(played, teachingOf(graph, id), model.segmentOf);
    concurrentPathsApart(played, teachingOf(graph, id), sm, problems, model.nameOf ?? (p => p), model.segmentOf);
    pushedApart(played);
    parallelStacksApart(played, teachingOf(graph, id), sm, problems, model.nameOf ?? (p => p), model.segmentOf);
    ops.set(id, list);
    after.set(id, poseSnapshot(poses));
    sm.rotationsAfter.set(id,rotationSnapshot(rotations));
    if (kept) {
      for (const inst of node.instances) scenes.set(inst.id, {
        poses: new Map(inst.partsAfter.map(p => [p, poseOf(p)])),
        turns: new Map(inst.partsAfter.flatMap(p => { const r = rotations.get(p); return r ? [[p, r] as [string, FrameRotation]] : []; })),
        fasteners: fastenersOf(inst.partsAfter),
      });
      poses.clear(); for (const [p, v] of kept.poses) poses.set(p, v);
      fastenerAt.clear(); for (const [p, f] of kept.fasteners) fastenerAt.set(p, f);
      rotations.clear(); for (const [p, r] of kept.rotations) rotations.set(p, r);
      stillWaiting.clear(); for (const p of kept.waiting) stillWaiting.add(p);
    }
  }
  return { ops, problems, initial, after, before, gaps };
}

function waitingParts(list: Operation[], teaching?: Teaching, segmentOf?: SegmentOf): void {
  const groups = [...new Set(list.map(op => op.instance))].map(i => list.filter(op => op.instance === i));
  for (const group of groups) {
    const moved = new Map<string, { at: Vec3; instance: string }>();
    const beats = beatsOf(group, teaching, segmentOf);
    for (const [i, beat] of beats.entries()) {
      const ahead: [string, Vec3][] = [], seen = new Set(beat.moves.flatMap(m => m.ops.flatMap(op => op.movers)));
      for (let k = i + 1; beats[k]?.continues; k++) {
        const next = beats[k] as Beat;
        for (const m of next.moves) for (const op of m.ops) {
          if (op.kind === 'actuate') continue;
          const at = (next.kind === 'magazine' ? op.stack?.unstaged : undefined) ?? op.phases[m.phase]?.from.offset;
          if (at) for (const p of op.movers) if (!seen.has(p) && !moved.has(p)) { seen.add(p); ahead.push([p, at]); }
        }
      }
      const wait = (op: Operation, parts: [string, Vec3][]): void => {
        const extra = parts.filter(([p]) => !op.movers.includes(p));
        if (!extra.length) return;
        op.present = [...new Set([...op.present, ...extra.map(([p]) => p)])].sort();
        const displaced = new Map(op.displaced);
        for (const [p, at] of extra) {
          const rel = sub(at, op.frame);
          if (!isZero(rel, 1e-6)) displaced.set(p, rel); else displaced.delete(p);
          const rotation = group.find(next => next.movers.includes(p))?.rotations?.get(p);
          if (rotation) setTurn(op, p, rotation);
        }
        op.displaced = [...displaced].sort((x, y) => (x[0] < y[0] ? -1 : 1));
      };
      if (beat.kind === 'magazine') {
        for (const move of beat.moves) for (const op of move.ops) {
          const displaced = new Map(op.displaced);
          for (const next of move.ops.filter(next => next.instance === op.instance && next.input === op.input && next.stack?.screw === op.stack?.screw && next.sub > op.sub)) for (const p of next.movers) {
            if (!op.present.includes(p)) op.present.push(p);
            displaced.set(p, sub(next.start.offset, op.frame));
            const rotation = next.rotations?.get(p);
            if (rotation) setTurn(op, p, rotation);
          }
          op.present.sort(); op.displaced = [...displaced].sort((a,b)=>a[0]<b[0]?-1:1);
          wait(op, ahead);
          for (const p of op.movers) moved.set(p, { at: op.end.offset, instance: op.instance });
        }
        continue;
      }
      beat.moves.forEach((move, slot) => {
        const later: [string, Vec3][] = [];
        for (const next of beat.moves.slice(slot + 1)) for (const op of next.ops) {
          if (op.kind === 'actuate') continue;
          const at = op.phases[next.phase]?.from.offset;
          if (at) for (const p of op.movers) if (!moved.has(p)) later.push([p, at]);
        }
        later.push(...ahead);
        for (const op of move.ops) {
          const extra = new Map<string, Vec3>();
          for (const next of group.filter(next => next.fromBench)) for (const p of next.movers) {
            if (!op.movers.includes(p) && !op.present.includes(p)) extra.set(p, moved.get(p)?.at ?? next.start.offset);
          }
          for (const [p, at] of later) if (!op.movers.includes(p)) {
            extra.set(p, at);
            const rotation = group.find(next => next.movers.includes(p))?.rotations?.get(p);
            if (rotation) setTurn(op, p, rotation);
          }
          for (const [p, m] of moved) if (m.instance !== op.instance && !op.movers.includes(p) && !op.present.includes(p)) extra.set(p, m.at);
          if (!extra.size) continue;
          op.present = [...new Set([...op.present, ...extra.keys()])].sort();
          const displaced = new Map(op.displaced);
          for (const [p, at] of extra) { const rel = sub(at, op.frame); if (!isZero(rel, 1e-6)) displaced.set(p, rel); else displaced.delete(p); }
          op.displaced = [...displaced].sort((a, b) => (a[0] < b[0] ? -1 : 1));
        }
        for (const op of move.ops) { const end = op.phases[move.phase]?.to.offset; if (end) for (const p of op.movers) moved.set(p, { at: end, instance: op.instance }); }
      });
    }
  }
}

export function playedPose(ph: Pick<Phase, 'from' | 'to'> & {kind?:Phase['kind']}, pt: number, screw: boolean): Pose {
  const t = Math.min(1, Math.max(0, pt));
  const progress = ph.kind==='turn' ? t : screw ? screwProgress(t, len(sub(ph.to.offset, ph.from.offset))) : ease(t);
  return { offset: add(ph.from.offset, scale(sub(ph.to.offset, ph.from.offset), progress)), angle: ph.from.angle + (ph.to.angle - ph.from.angle) * t };
}
const CHORD_MM = 0.005;
function playedSamples(ph: Pick<Phase, 'from' | 'to'>, screw: boolean): number[] {
  const distance = len(sub(ph.to.offset, ph.from.offset));
  const n = screw || distance < 1e-9 ? 1 : Math.max(1, Math.ceil(Math.sqrt((6 * distance) / (8 * CHORD_MM))));
  const out = new Set<number>([0, 1]);
  for (let k = 1; k < n; k++) out.add(k / n);
  const corner = screw ? screwTimeSplit(distance) : null;
  if (corner !== null) out.add(corner);
  return [...out].sort((x, y) => x - y);
}

function concurrentPathsApart(list: Operation[], teaching: Teaching | undefined, sm: SampleModel, problems: Problem[], nameOf: (p: string) => string, segmentOf?: SegmentOf): void {
  const sameUnitMotion = (a: Operation, b: Operation): boolean => a.phases.length === b.phases.length
    && JSON.stringify(a.hinge) === JSON.stringify(b.hinge)
    && a.phases.every((phase, i) => {
      const peer = b.phases[i];
      return !!peer && phase.kind === peer.kind && samePose(phase.from, peer.from) && samePose(phase.to, peer.to)
        && Math.abs(phase.weight - peer.weight) < 1e-9 && !!phase.screwIn === !!peer.screwIn;
    });
  const captiveUnits = new Set(list.filter(op => op.unit && looseFastener(op.fastenerState)
    && list.some(peer => peer !== op && peer.unit === op.unit && peer.instance === op.instance
      && peer.input === op.input && peer.order === op.order && !sameUnitMotion(op, peer))).map(op => op.unit));
  const bodyOf = (op: Operation): string => {
    const registered = registrationOf(sm.sample, op.movers[0] ?? '');
    return op.unit && captiveUnits.has(op.unit)
      ? `unit:${op.unit}:${looseFastener(op.fastenerState) ? `fastener:${op.movers.join('|')}` : `body:${registered}`}`
      : registered;
  };
  const implicit = (a: Operation, b: Operation): boolean => stateMove(a) && stateMove(b) && a.instance === b.instance && a.input === b.input && a.order === b.order && a.sub === b.sub;
  const sharedWork = list.some((op, index) => list.slice(index + 1).some(other => implicit(op, other)));
  if (!teaching?.concurrent?.length && !sharedWork && list.every(op => !bodyOf(op))) return;
  type Box = { min: Vec3; max: Vec3 };
  const hull = (a: Box | null, b: Box): Box => a ? { min: a.min.map((v, i) => Math.min(v, b.min[i] as number)) as Vec3, max: a.max.map((v, i) => Math.max(v, b.max[i] as number)) as Vec3 } : b;
  const turns = (ph: Phase): boolean => Math.abs(ph.to.angle - ph.from.angle) > 1e-9 || Math.abs(ph.from.angle) > 1e-9;
  const swept = (op: Operation, ph: Phase): Box | null => {
    let out: Box | null = null;
    for (const p of op.movers) {
      const raw = sm.sample.seat(p)?.box;
      if (!raw) continue;
      const r = op.rotations?.get(p), at = r ? transformedBox(raw, r.matrix) : raw;
      let box: Box = hull({ min: add(at.min, ph.from.offset), max: add(at.max, ph.from.offset) }, { min: add(at.min, ph.to.offset), max: add(at.max, ph.to.offset) });
      if (turns(ph)) {
        const corners = [0, 1, 2, 3, 4, 5, 6, 7].map(k => [0, 1, 2].map(i => ((k >> i) & 1 ? at.max : at.min)[i] as number) as Vec3);
        const hinge = op.hinge;
        if (hinge) {
          const reach = Math.max(...corners.map(c => len(sub(c, hinge.origin))));
          const around = (offset: Vec3): Box => { const o = add(hinge.origin, offset); return { min: o.map(v => v - reach) as Vec3, max: o.map(v => v + reach) as Vec3 }; };
          box = hull(around(ph.from.offset), around(ph.to.offset));
        }
        else { const reach = len(sub(at.max, at.min)); box = { min: box.min.map(v => v - reach) as Vec3, max: box.max.map(v => v + reach) as Vec3 }; }
      }
      out = hull(out, box);
    }
    return out;
  };
  const meet = (a: Box, b: Box): boolean => [0, 1, 2].every(i => (a.min[i] as number) < (b.max[i] as number) - 1e-6 && (b.min[i] as number) < (a.max[i] as number) - 1e-6);
  const turnsAt = (a: Operation, b: Operation, at: Pose): { rotations?: Map<string, FrameRotation> } => {
    const own = b.movers.map(p => [p, rotationAt(b, p, at)] as const);
    return own.every(([p, r]) => sameTransform(r, a.rotations?.get(p))) ? {} : { rotations: new Map(own.map(([p, r]) => [p, r ?? { matrix: IDENTITY, pivot: ZERO, part: p, local: ZERO }])) };
  };
  const groups = [...new Set(list.map(op => op.instance))].map(i => list.filter(op => op.instance === i));
  for (const group of groups) for (const beat of beatsOf(group, teaching, segmentOf)) {
    if (!beat.moves.some(m => m.train !== undefined || m.ops.filter(op => stateMove(op)).length > 1) && new Set(beat.moves.flatMap(m => m.ops.map(bodyOf))).size < 2) continue;
    const played: { op: Operation; ph: Phase; train: number; start: number; box: Box | null }[] = [];
    const count = new Map<number, number>();
    for (const move of beat.moves) {
      const train = move.train ?? 0, k = move.at ?? count.get(train) ?? 0;
      count.set(train, k + 1);
      for (const op of move.ops) { const ph = op.phases[move.phase]; if (ph) played.push({ op, ph, train, start: k, box: swept(op, ph) }); }
    }
    const completePairs = new Map<Operation, Set<Operation>>();
    if (beat.moves.some(move => move.at !== undefined)) {
      const paths = [...new Set(played.map(row => row.op))].map(op => ({op, rows: played.filter(row => row.op === op).sort((a,b) => a.start-b.start)}));
      const remove = (op: Operation, peer: Operation): void => { const moving = new Set(peer.movers); op.present = op.present.filter(part => !moving.has(part)); op.displaced = op.displaced.filter(([part]) => !moving.has(part)); };
      for (let i=0;i<paths.length;i++) for (let j=i+1;j<paths.length;j++) {
        const x=must(paths[i], 'scheduled train'), y=must(paths[j], 'scheduled peer train'), xr=x.rows[0], yr=y.rows[0];
        if (!xr || !yr || xr.train===yr.train || ![...x.rows,...y.rows].every(row => row.ph.kind==='line' && !turns(row.ph) && !row.ph.from.fromStart && !row.ph.to.fromStart)) continue;
        const whole=(path:typeof x):Box|null => path.rows.reduce<Box|null>((box,row) => row.box ? hull(box,row.box) : box,null);
        const xb=whole(x), yb=whole(y); if (!xb || !yb) continue;
        let peers=completePairs.get(x.op);if(!peers){peers=new Set();completePairs.set(x.op,peers);}peers.add(y.op);
        if (!meet(xb,yb)) continue;
        const [a,b]=(x.op.screw&&!y.op.screw)||x.op.screw===y.op.screw&&xr.train<=yr.train ? [x,y] : [y,x];
        const at=(path:typeof a,time:number):Pose => {
          let previous=must(path.rows[0], 'scheduled first leg').ph.from;
          for (const row of path.rows) {
            if (time<row.start) return previous;
            if (time<=row.start+1) return playedPose(row.ph,time-row.start,row.ph.screwIn ?? (row.op.phases.length===1&&row.op.screw));
            previous=row.ph.to;
          }
          return previous;
        };
        const times=[...new Set([...a.rows,...b.rows].flatMap(row => playedSamples(row.ph,row.ph.screwIn ?? (row.op.phases.length===1&&row.op.screw)).map(f => Math.round((row.start+f)*1e9)/1e9)))].sort((p,q) => p-q);
        const lastB=must(b.rows[b.rows.length-1], 'scheduled final peer leg'), finish=lastB.ph.to.offset;
        const relative=relativePhases(times,time => at(a,time),time => at(b,time),finish,a.op.frame,(from,to,mid) => {
          const active=a.rows.find(row => mid>=row.start&&mid<row.start+1) ?? must(a.rows[a.rows.length-1], 'scheduled final leg');
          return {...active.ph,kind:'line',from,to,label:`${active.ph.label}, while ${nameOf(b.op.movers[0]??'')} follows its complete train`,weight:len(sub(to.offset,from.offset))};
        });
        remove(a.op,b.op);remove(b.op,a.op);
        if(!relative.phases.length)continue;
        const phases=relative.phases.map((ph,n)=>({...ph,permits:{...ph.permits,seat:relative.seated&&n===0&&ph.permits.seat}}));
        (a.op.concurrent??=[]).push({movers:[...b.op.movers],displaced:b.op.movers.map(p=>[p,sub(finish,a.op.frame)] as [string,Vec3]),phases,...turnsAt(a.op,b.op,lastB.ph.to)});
      }
    }
    for (let i = 0; i < played.length; i++) for (let j = i + 1; j < played.length; j++) {
      const x = elemAt(played, i), y = elemAt(played, j);
      if (completePairs.get(x.op)?.has(y.op) || completePairs.get(y.op)?.has(x.op)) continue;
      const bodies = x.train === y.train;
      const fitted = implicit(x.op, y.op) && x.start === y.start;
      if (fitted) {
        const remove = (op: Operation, peer: Operation): void => { const moving = new Set(peer.movers); op.present = op.present.filter(part => !moving.has(part)); op.displaced = op.displaced.filter(([part]) => !moving.has(part)); };
        remove(x.op, y.op); remove(y.op, x.op);
      }
      if ((bodies && (x.start !== y.start || (bodyOf(x.op) === bodyOf(y.op) && !fitted))) || !x.box || !y.box || !meet(x.box, y.box)) continue;
      const captive = bodies && x.op.unit && x.op.unit === y.op.unit
        && looseFastener(x.op.fastenerState) !== looseFastener(y.op.fastenerState);
      const first = captive ? looseFastener(x.op.fastenerState)
        : (x.op.screw && !y.op.screw) || (!y.op.screw && turns(x.ph) && !turns(y.ph)) || (x.op.screw === y.op.screw && turns(x.ph) === turns(y.ph) && x.train <= y.train);
      const [a, b] = first ? [x, y] : [y, x];
      if (turns(b.ph)) {
        const ah = a.op.hinge, bh = b.op.hinge, apart = (end: 'from' | 'to'): Vec3 => sub(a.ph[end].offset, b.ph[end].offset);
        const commonTurn = ah && bh && a.start === b.start
          && len(sub(ah.axis, bh.axis)) < 1e-9
          && len(cross(sub(ah.origin, bh.origin), ah.axis)) < 1e-6
          && Math.abs(a.ph.from.angle - b.ph.from.angle) < 1e-9 && Math.abs(a.ph.to.angle - b.ph.to.angle) < 1e-9
          && len(sub(apart('to'), transformDir(turnMatrix(ah.axis, ZERO, a.ph.to.angle - a.ph.from.angle), apart('from')))) < 1e-6
          && !a.ph.from.fromStart && !a.ph.to.fromStart && !b.ph.from.fromStart && !b.ph.to.fromStart
          && (!!a.ph.screwIn || a.op.screw) === (!!b.ph.screwIn || b.op.screw);
        if (commonTurn) continue;
        const what = bodies ? 'move at once as bodies of their own' : 'play at once in concurrent trains';
        problems.push({ code: 'CONCURRENT_PATHS_MEET', join: a.op.join, sample: sm.sample.label, message: `${a.op.join}: ${nameOf(a.op.movers[0] ?? '')} and ${nameOf(b.op.movers[0] ?? '')} ${what} whose paths could meet while ${turns(a.ph) ? 'both turn' : 'the second turns'}: their clearance cannot be swept`, alternatives: [bodies ? 'move these bodies one after the other: a join each' : 'play these batches one after the other (drop them from teaching.concurrent)'] });
        continue;
      }
      const screwOf = (t: { op: Operation; ph: Phase }): boolean => t.ph.screwIn ?? (t.op.phases.length === 1 && t.op.screw);
      const at = (t: { op: Operation; ph: Phase; start: number }, time: number): Pose => playedPose(t.ph, time - t.start, screwOf(t));
      const sampled = (t: { op: Operation; ph: Phase; start: number }): number[] => playedSamples(t.ph, screwOf(t)).map(f => t.start + f);
      const sharedEase = captive && a.start === b.start && !screwOf(a) && !screwOf(b) && !turns(a.ph) && !turns(b.ph);
      const times = sharedEase ? [a.start, a.start + 1]
        : [...new Set([...sampled(a), ...sampled(b)].map(t => Math.round(t * 1e9) / 1e9))].sort((p, q) => p - q);
      const finish = b.ph.to.offset;
      const relative = relativePhases(times, time => at(a, time), time => at(b, time), finish, a.op.frame, (from, to) => ({ ...a.ph, kind: Math.abs(to.angle - from.angle) > 1e-9 ? 'turn' : 'line', from, to, label: `${a.ph.label}, while ${nameOf(b.op.movers[0] ?? '')} moves at once`, weight: len(sub(to.offset, from.offset)) }));
      if (!relative.phases.length) continue;
      const phases = relative.phases.map((ph, n) => n ? { ...ph, permits: { ...ph.permits, seat: false } } : ph);
      (a.op.concurrent ??= []).push({ movers: [...b.op.movers], displaced: b.op.movers.map(p => [p, sub(finish, a.op.frame)] as [string, Vec3]), phases, ...turnsAt(a.op, b.op, b.ph.to) });
    }
  }
  for (const group of groups) for (const order of new Set(group.map(op => op.order))) {
    const window = group.filter(op => op.order === order);
    for (const x of window) for (const y of window) {
      const last = y.phases[y.phases.length - 1];
      if (!last || (bodyOf(x) === bodyOf(y) && !implicit(x, y)) || y.phases.length >= x.phases.length) continue;
      const later = x.phases.slice(y.phases.length), there = swept(y, { ...last, from: y.end, to: y.end });
      if (!there || !later.some(ph => { const box = swept(x, ph); return !!box && meet(box, there); })) continue;
      const phases = checkPhases({ ...x, phases: later, returns: false });
      if (phases.length) (x.concurrent ??= []).push({ movers: [...y.movers], displaced: y.movers.map(p => [p, sub(y.end.offset, x.frame)] as [string, Vec3]), phases, ...turnsAt(x, y, y.end) });
    }
  }
}

function relativePhases(times: readonly number[], at: (time: number) => Pose, other: (time: number) => Pose, finish: Vec3, frame: Vec3, phase: (from: Pose, to: Pose, mid: number) => Phase): { phases: Phase[]; seated: boolean } {
  const rel = (time: number): Pose => { const p = at(time); return { offset: sub(add(sub(p.offset, other(time).offset), finish), frame), angle: p.angle }; };
  const phases: Phase[] = [];
  for (let n = 0; n + 1 < times.length; n++) {
    const t0 = times[n] as number, t1 = times[n + 1] as number, from = rel(t0), to = rel(t1);
    if (!samePose(from, to)) phases.push(phase(from, to, (t0 + t1) / 2));
  }
  const last = phases[phases.length - 1], seated = !!last && samePose(last.to, { offset: ZERO, angle: 0 });
  return { phases: seated ? phases.reverse().map(ph => ({ ...ph, from: ph.to, to: ph.from })) : phases, seated };
}

function pushedApart(list: Operation[]): void {
  for (const l of list.filter(op => op.kind === 'leave')) for (const p of list.filter(op => op !== l && op.kind !== 'leave' && op.instance === l.instance && op.order === l.order)) {
    const own = p.movers.includes(realOf(l.movers[0] ?? ''));
    const lp = l.phases[0], pp = p.phases[0];
    if (!lp || !pp) continue;
    const screw = !!pp.screwIn || p.screw;
    const times = [...new Set([...playedSamples(pp, screw), ...playedSamples(lp, false)].map(t => Math.round(t * 1e9) / 1e9))].sort((x, y) => x - y);
    const finish = lp.to.offset;
    const relative = relativePhases(times, time => playedPose(pp, time, screw), time => playedPose(lp, time, false), finish, p.frame, (from, to) => ({ ...pp, kind: Math.abs(to.angle - from.angle) > 1e-9 ? 'turn' : 'line', from, to, label: `${pp.label}, pushing out its stand-in`, weight: len(sub(to.offset, from.offset)) }));
    if (!relative.phases.length) continue;
    const phases = relative.phases.map((ph, n) => n || !own ? { ...ph, permits: { ...ph.permits, seat: false } } : ph);
    (p.concurrent ??= []).push({ movers: [...l.movers], displaced: l.movers.map(q => [q, sub(finish, p.frame)] as [string, Vec3]), phases });
  }
}

function parallelStacksApart(list: Operation[], teaching: Teaching | undefined, sm: SampleModel, problems: Problem[], nameOf: (p: string) => string, segmentOf?: SegmentOf): void {
  type Box = { min: Vec3; max: Vec3 };
  const groups = [...new Set(list.map(op => op.instance))].map(i => list.filter(op => op.instance === i));
  for (const group of groups) for (const beat of beatsOf(group, teaching, segmentOf)) {
    if (beat.kind !== 'magazine') continue;
    const stacks = new Map<string, Box>();
    for (const op of beat.moves.flatMap(m => m.ops)) {
      const key = op.stack ? `${op.input}|${op.stack.screw}` : op.key;
      for (const p of op.movers) {
        const raw = sm.sample.seat(p)?.box;
        if (!raw) continue;
        const r = op.rotations?.get(p), at = r ? transformedBox(raw, r.matrix) : raw;
        for (const pose of [op.start, op.end, ...op.phases.flatMap(ph => [ph.from, ph.to])]) {
          const b = { min: add(at.min, pose.offset), max: add(at.max, pose.offset) }, was = stacks.get(key);
          stacks.set(key, was ? { min: was.min.map((v, i) => Math.min(v, b.min[i] as number)) as Vec3, max: was.max.map((v, i) => Math.max(v, b.max[i] as number)) as Vec3 } : b);
        }
      }
    }
    const all = [...stacks];
    for (const [i, [ka, a]] of all.entries()) for (const [kb, b] of all.slice(i + 1)) {
      if ([0, 1, 2].every(k => (a.min[k] as number) < (b.max[k] as number) - 1e-6 && (b.min[k] as number) < (a.max[k] as number) - 1e-6)) {
        problems.push({ code: 'STACK_PATHS_MEET', join: list[0]?.join ?? '', sample: sm.sample.label, message: `${list[0]?.join ?? ''}: the stacks on ${nameOf(ka.slice(ka.indexOf('|') + 1))} and ${nameOf(kb.slice(kb.indexOf('|') + 1))} load at once and their paths could meet: each is checked on its own`, alternatives: ['load them one after the other (separate teaching batches)'] });
      }
    }
  }
}

function resolveMagazineQueues(ops:Operation[],sm:SampleModel,problems:Problem[],nameOf:(p:string)=>string,graph:Graph):void {
  const groups=new Map<string,Operation[]>();
  for(const op of ops) if(op.stack) {
    const key=op.instance+'|'+op.input+'|'+op.stack.screw+'|'+op.order;
    groups.set(key,[...(groups.get(key)??[]),op]);
  }
  for(const group of groups.values()) {
    group.sort((a,b)=>a.sub-b.sub);
    const rows=group.map(op=>({travel:sub(op.end.offset,op.start.offset),boxes:op.movers.flatMap(p=>{
      const b=sm.sample.seat(p)?.box;
      return b?[[add(b.min,op.start.offset),add(b.max,op.start.offset)] as const]:[];
    })}));
    const first=elemAt(group,0);
    const spread=literalOf(graph.joins.find(join=>join.id===first.join)?.inputs?.[first.input]?.how.spread)??STACK_SPREAD_MM;
    const queue=magazineQueuePlan(rows,spread);
    if(!queue) { problems.push({code:'STACK_UNSWEEPABLE',join:group[0]?.join??'',sample:sm.sample.label,message:`${group.flatMap(op=>op.movers).map(nameOf).join(', ')}: a magazine needs nonzero parallel travel and every CAD box`}); continue; }
    const staged=queue.map(entry=>entry.offset);
    const over=group.findIndex((op,n)=>n*spread-(staged[n]??0)>len(sub(op.end.offset,op.start.offset))+1e-6);
    if(over>=0) { problems.push({code:'STACK_FEED_OVERSHOOT',join:group[0]?.join??'',sample:sm.sample.label,message:`${group.flatMap(op=>op.movers).map(nameOf).join(', ')}: the Builder would feed ${nameOf(group[over]?.movers[0]??'')} past its seat while the pieces before it go in (its queue spacing is under the spread over its approach)`,alternatives:['give the stack a longer approach (distance)','a smaller spread']}); continue; }
    group.forEach((op,n)=>{
      const direction=unit(sub(op.start.offset,op.end.offset));
      if(op.stack) op.stack.unstaged=[...op.start.offset] as Vec3;
      const start=add(op.start.offset,scale(direction,numAt(staged,n)));
      op.start={...op.start,offset:start};
      elemAt(op.phases,0).from=op.start;
      if(op.stack) op.stack.checkedQueue=true;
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
  const parts = new Map(stacks.map(k => [k, new Set(ops.filter(op => stackKeyOf(op) === k).map(partOf))]));
  const inputOf = new Map(ops.map(op => [stackKeyOf(op), op.input]));
  const root = new Map(stacks.map(k => [k, k]));
  const find = (k: string): string => { let r = k; while (root.get(r) !== r) r = root.get(r) as string; return r; };
  for (const [i, a] of stacks.entries()) for (const b of stacks.slice(i + 1)) {
    if (inputOf.get(a) === inputOf.get(b) || ![...(parts.get(a) ?? [])].some(q => parts.get(b)?.has(q))) continue;
    const ra = find(a), rb = find(b);
    if (ra !== rb) root.set(stacks.indexOf(ra) < stacks.indexOf(rb) ? rb : ra, stacks.indexOf(ra) < stacks.indexOf(rb) ? ra : rb);
  }
  for (const k of stacks) {
    const train = stacks.filter(o => find(o) === find(k));
    if (train.length < 2) continue;
    const pieces = train.flatMap(t => ops.find(op => stackKeyOf(op) === t)?.stack?.order ?? []);
    out.set(k, { stacks: train, pieces });
  }
  return out;
}

export interface Move { kind: 'line' | 'turn' | 'magazine'; ops: Operation[]; phase: number; input: number; train?: number; at?: number }
export interface Beat {
  kind: Move['kind']; moves: Move[]
  continues: boolean
  workingSet: string[]
  slot?: { batch: number; segment: number; phase: number; whole?: boolean }
}

export type SegmentOf = (join: string, input: number) => number | undefined;

interface RunShape { serial: boolean; rows: number; start: ReadonlyMap<string, number> }
export type RunLayout = (batch: number, segment: number | undefined) => RunShape | undefined;
interface RunPart { id: string; moves: Move[] }
interface BatchRun { batch: number; segment: number | undefined; moves: Move[]; parts: RunPart[] }

function movesOf(ops: readonly Operation[], teaching?: Teaching): Move[] {
  const moves: Move[] = [];
  for (const order of [...new Set(ops.map(op => op.order))].sort((a, b) => a - b)) {
    const window = ops.filter(op => op.order === order);
    if (window.some(op => op.stack)) {
      if (teaching?.magazine !== false || !teaching.batches.some(batch => batch.includes(window[0]?.input ?? -1))) {
        moves.push({kind:'magazine',ops:window,phase:0,input:window[0]?.input??0});
        continue;
      }
      for (const sub of [...new Set(window.map(op => op.sub))].sort((a,b)=>a-b)) {
        const here=window.filter(op=>op.sub===sub);
        moves.push({kind:'line',ops:here,phase:0,input:here[0]?.input??0});
      }
      continue;
    }
    const count = Math.max(0, ...window.map(op => op.phases.length));
    for (let k = 0; k < count; k++) {
      const here = window.filter(op => op.phases.length > k);
      moves.push({ kind: here.some(op => op.phases[k]?.kind === 'turn') ? 'turn' : 'line', ops: here, phase: k, input: here[0]?.input ?? 0 });
    }
  }
  return moves;
}

function batchRuns(moves: readonly Move[], teaching?: Teaching, segmentOf?: SegmentOf): BatchRun[] {
  const batchOf = (input: number): number => teaching?.batches.findIndex(batch => batch.includes(input)) ?? -1;
  const segOf = (m: Move): number | undefined => segmentOf?.(m.ops[0]?.join ?? '', m.input);
  const runs: BatchRun[] = [];
  for (let at = 0; at < moves.length;) {
    const first = moves[at] as Move, batch = batchOf(first.input), seg = segOf(first);
    let end = at + 1;
    while (batch >= 0 && first.kind !== 'magazine' && end < moves.length && (moves[end] as Move).kind !== 'magazine' && batchOf((moves[end] as Move).input) === batch && segOf(moves[end] as Move) === seg) end++;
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

export function runLayout(configurations: readonly (readonly Operation[])[], teaching?: Teaching, segmentOf?: SegmentOf): RunLayout {
  const sequences = new Map<string, RunPart[][]>();
  for (const ops of configurations) for (const run of batchRuns(movesOf(ops, teaching), teaching, segmentOf)) {
    const key = `${run.batch}|${run.segment ?? ''}`;
    sequences.set(key, [...(sequences.get(key) ?? []), run.parts]);
  }
  const shapes = new Map<string, RunShape>();
  for (const [key, runs] of sequences) {
    const legs = new Map<string, number>(), before = new Map<string, Set<string>>();
    for (const parts of runs) parts.forEach((part, i) => {
      legs.set(part.id, Math.max(legs.get(part.id) ?? 0, part.moves.length));
      const prior = before.get(part.id) ?? new Set<string>();
      if (i > 0) prior.add((parts[i - 1] as RunPart).id);
      before.set(part.id, prior);
    });
    const place = new Map<string, number>(), open = new Set<string>();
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
    const width = new Map<number, number>();
    for (const [id, n] of legs) width.set(place.get(id) ?? 0, Math.max(width.get(place.get(id) ?? 0) ?? 0, n));
    const first = new Map<number, number>();
    let rows = 0;
    for (const at of [...width.keys()].sort((a, b) => a - b)) { first.set(at, rows); rows += width.get(at) ?? 0; }
    shapes.set(key, { serial: [...legs.values()].some(n => n > 1), rows, start: new Map([...place].map(([id, at]) => [id, first.get(at) ?? 0])) });
  }
  return (batch, segment) => shapes.get(`${batch}|${segment ?? ''}`);
}

export function beatsOf(ops: readonly Operation[], teaching?: Teaching, segmentOf?: SegmentOf, layout?: RunLayout): Beat[] {
  const moves = movesOf(ops, teaching);
  const batchOf = (input: number): number => teaching?.batches.findIndex(batch => batch.includes(input)) ?? -1;
  const serial = new Map<Move, (Move | null)[]>(), inSerial = new Set<Move>(), empty = new Map<Beat, { batch: number; segment: number | undefined }>();
  for (const run of batchRuns(moves, teaching, segmentOf)) {
    const shape = layout?.(run.batch, run.segment);
    if (!(shape ? shape.serial : run.moves.some(m => m.phase > 0))) continue;
    let rows: (Move | null)[] = [...run.moves];
    if (shape) {
      const laid: (Move | null)[] = Array.from({ length: shape.rows }, () => null);
      const fits = run.parts.every(part => {
        const start = shape.start.get(part.id);
        return start !== undefined && part.moves.every((m, j) => { if (laid[start + j] !== null || start + j >= shape.rows) return false; laid[start + j] = m; return true; });
      });
      if (fits) rows = laid;
    }
    serial.set(run.moves[0] as Move, rows);
    for (const m of run.moves) inSerial.add(m);
  }
  const beats: Beat[] = [];
  let moved = new Set<string>();
  const stateOnly = (m: Move): boolean => m.ops.every(op => op.kind === 'unscrew' || op.kind === 'retighten');
  const sameBatch = (a: Move, b: Move): boolean => (batchOf(a.input) >= 0 && batchOf(a.input) === batchOf(b.input)) || (stateOnly(a) && stateOnly(b) && batchOf(a.input) < 0 && batchOf(b.input) < 0);
  let segment: { batch: number; at: number } | undefined;
  for (const move of moves) {
    const last = beats[beats.length - 1];
    const parts = move.ops.flatMap(op => op.movers);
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
    if (move.kind === 'magazine' && last?.kind === 'magazine' && (last.moves[0]?.input === move.input || (!!last.moves[0] && sameBatch(last.moves[0], move)))) { last.moves.push(move); continue; }
    if (move.kind !== 'magazine' && last?.kind === move.kind && !!last.moves[0] && sameBatch(last.moves[0], move) && !parts.some(p => moved.has(p)) && last.moves.every(m => m.phase === move.phase)) { last.moves.push(move); for (const p of parts) moved.add(p); continue; }
    const continues = !!last && move.phase > 0 && move.ops.every(op => last.moves.some(prior => prior.ops.includes(op) && prior.phase === move.phase - 1));
    beats.push({ kind: move.kind, moves: [move], continues, workingSet: [] });
    moved = new Set(parts);
  }
  for (const group of teaching?.concurrent ?? []) {
    const ofBatch=(beat:Beat):number=>beat.kind!=='magazine'?(beat.moves[0]?batchOf(beat.moves[0].input):empty.get(beat)?.batch??-1):-1;
    const at=beats.findIndex(beat=>group.includes(ofBatch(beat)));
    if(at<0)continue;
    let end=at;while(end+1<beats.length&&group.includes(ofBatch(beats[end+1] as Beat)))end++;
    const merged=beats.slice(at,end+1),batches=[...new Set(merged.map(ofBatch))];
    if(batches.length<2)continue;
    const scheduled=merged.some(beat=>beat.continues),slots=new Map<number,number>();
    const moves=merged.flatMap(beat=>{
      const batch=ofBatch(beat),train=batches.indexOf(batch);
      const start=slots.get(train)??0;slots.set(train,start+Math.max(1,beat.moves.length));
      return beat.moves.map((move,i)=>({...move,train,...(scheduled?{at:start+i}:{})}));
    });
    const beat: Beat = { kind: moves.some(m => m.kind === 'turn') ? 'turn' : 'line', moves, continues: false, workingSet: [] };
    const lacking = merged.map(b => empty.get(b)).find(e => !!e);
    if (!moves.length && lacking) empty.set(beat, lacking);
    beats.splice(at, end - at + 1, beat);
  }
  const groupOf = (batch: number): number => Math.min(batch, ...(teaching?.concurrent?.find(group => group.includes(batch)) ?? []));
  const placed = new Map<string, number>();
  for (const beat of beats) {
    const move = beat.moves[0], op = move?.ops[0];
    const of = move && op ? { batch: batchOf(move.input), segment: segmentOf?.(op.join, move.input) } : empty.get(beat);
    if (!of || of.batch < 0) continue;
    const seg = of.segment, batch = groupOf(of.batch);
    const at = `${batch}|${seg ?? 0}`, n = placed.get(at) ?? 0;
    placed.set(at, n + 1);
    beat.slot = { batch, segment: seg ?? 0, phase: n, ...(seg === undefined ? { whole: true } : {}) };
  }
  if (teaching?.stops) for (const beat of beats) beat.continues = false;
  for (let head = 0; head < beats.length;) {
    let end = head + 1;
    while (beats[end]?.continues) end++;
    const workingSet = [...new Set(beats.slice(head, end).flatMap(beat => beat.moves.flatMap(move => move.ops.flatMap(op => op.movers))))].sort();
    for (const beat of beats.slice(head, end)) beat.workingSet = workingSet;
    head = end;
  }
  return beats;
}

function operationOf(sm: SampleModel, joinId: string, inst: Instance, a: Arrival, frame: Vec3, poseOf: (p: string) => Vec3, problems: Problem[], nameOf: (occId: string) => string, fromWhereItIs = false, standsOff: (p: string) => Vec3 | undefined = () => undefined): Operation | null {
  const owners = a.occ.map(p => sm.owner.get(p));
  const ref = a.occ.find((_p, i) => owners[i]?.role === 'reference');
  if (ref && (a.kind === 'unit' || a.kind === 'actuate')) {
    problems.push({ code: 'REFERENCE_MOVES', join: joinId, sample: sm.sample.label, message: `${joinId} would move ${sm.nodes.get(sm.owner.get(ref)?.join ?? '')?.label ?? 'a reference'} (${ref}), which is a reference: shown, never installed or moved`, alternatives: ['actuate a unit that holds no reference part'] });
    return null;
  }
  const key = `${joinId}|${inst.id}|${a.input}|${a.order}|${a.sub}|${a.occ[0] ?? ''}`;
  const hinge = hingeOf(sm, a.hinge);
  const startOffset = carries(a) ? sub(poseOf(a.occ[0] ?? ''), standsOff(a.occ[0] ?? '') ?? ZERO) : poseOf(a.occ[0] ?? '');
  const approachStart = add(frame, (a.legs[0] ?? (a.dir ? scale(a.dir, a.distance) : ZERO)));
  if (carries(a)) {
    const at = (p: string, q: Vec3): boolean => len(sub(sub(poseOf(p), standsOff(p) ?? ZERO), q)) <= 1e-6;
    const home: Vec3 = a.kind === 'unit' && a.unit ? (sm.frames.get(a.unit)?.offset ?? ZERO) : frame;
    const apart = a.occ.every(p => at(p, startOffset)) ? [] : a.occ.some(p => at(p, home)) ? a.occ.filter(p => !at(p, home)) : a.occ.filter(p => !at(p, startOffset));
    if (apart.length) {
      const names = [...new Set(apart.map(nameOf))];
      problems.push({
        code: 'MIXED_POSE', join: joinId, sample: sm.sample.label,
        message: `${joinId} moves ${a.occ.length} parts as one body, and ${names.slice(0, 4).join(', ')}${names.length > 4 ? ` and ${names.length - 4} more` : ''} ${apart.length === 1 ? 'is' : 'are'} not where the rest of it is (an earlier operation left ${apart.length === 1 ? 'it' : 'them'} moved): the body would jump`,
        alternatives: ['return what was moved first (returns: true on the actuate)'],
      });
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
    if (a.hinge) {
      phases = [
        { kind: 'turn', from: pose(start.offset), to: pose(start.offset, angle), permits: { seat: true, deflection: false, thread: false }, label: 'turned on its hinge', weight: 1 },
        { kind: 'turn', from: pose(start.offset, angle), to: pose(start.offset), permits: { seat: true, deflection: false, thread: false }, label: 'turned back', weight: 1 },
      ];
      if(!returns) phases.pop();
      end = pose(start.offset,returns?0:angle);
    } else {
      const out = add(start.offset, a.legs[0] ?? ZERO);
      phases = [{ kind: 'line', from: pose(start.offset), to: pose(out), permits: { seat: true, deflection: true, thread: false }, label: 'moved out', weight: 1 }];
      if (returns) phases.push({ kind: 'line', from: pose(out), to: pose(start.offset), permits: { seat: true, deflection: true, thread: false }, label: 'moved back', weight: 1 });
      end = pose(returns ? start.offset : out);
    }
  } else if (a.kind === 'unscrew') {
    const out = add(frame, a.legs[0] ?? ZERO);
    phases = [{ kind: 'line', from: pose(start.offset), to: pose(out), permits: { seat: true, deflection: false, thread: true }, label: 'backed out', weight: 1, screwIn: true }];
    end = pose(out);
  } else if (a.kind === 'leave') {
    const out = add(frame, a.legs[0] ?? ZERO);
    phases = [{ kind: 'line', from: pose(start.offset), to: pose(out), permits: { seat: true, deflection: false, thread: false }, label: 'pushed out', weight: 1 }];
    end = pose(out);
  } else if (a.kind === 'retighten') {
    phases = len(sub(start.offset, frame)) > 1e-6 ? [{ kind: 'line', from: pose(start.offset), to: pose(frame), permits: { seat: true, deflection: false, thread: true }, label: 'screwed back in', weight: 1, screwIn: true }] : [];
    end = pose(frame);
  } else if (a.kind === 'push' && a.approach) {
    phases = len(sub(start.offset, add(frame, a.legs[0] ?? ZERO))) <= 1e-6 ? arrivalPhases(a, frame, start, true) : [];
    end = pose(frame);
  } else if (a.kind === 'push') {
    phases = len(sub(start.offset, frame)) > 1e-6 ? [{ kind: 'line', from: pose(start.offset), to: pose(frame), permits: { seat: true, deflection: true, thread: false }, label: 'pushed home', weight: 1 }] : [];
    end = pose(frame);
  } else {
    phases = arrivalPhases(a, frame, start, fromWhereItIs);
    if (a.coupled === 'entry' && !phases.some(p=>p.kind==='turn' && len(sub(p.from.offset,p.to.offset))>1e-9)) problems.push({code:'ROUTE_ENTRY_EMPTY',join:joinId,sample:sm.sample.label,message:`${joinId}: entry coupling needs a nonzero leg to turn during`});
    end = pose(frame);
    const into = a.short ? insertionDir(a) : null;
    if (a.short && into) {
      const stop = add(frame, scale(into, a.short)), last = phases[phases.length - 1];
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
  const stack = a.stackScrew ? { screw: a.stackScrew, order: inst.arrivals.filter(b => b.stackScrew === a.stackScrew&&b.input===a.input&&b.order===a.order).sort((x, y) => x.sub - y.sub).flatMap(b => b.occ) } : null;
  return {
    key, join: joinId, instance: inst.id, input: a.input, order: a.order, sub: a.sub, kind: a.kind,
    movers: [...a.occ], hinge, frame: [...frame] as Vec3, start: phases[0]?.from ?? start, end, phases, screw: a.kind === 'push' && !a.approach ? false : a.screw, stack, unit: a.unit, returns,
    ...(a.held ? { fastenerState: 'held' as const } : {}),
    ...(a.threadedOnto && a.threadAxis ? { threadedOnto: a.threadedOnto, threadAxis: a.threadAxis } : {}),
    present: [], displaced: [],
  };
}

export function checkPhases(op: Operation): Phase[] {
  const rel = (p: Pose): Pose => ({ offset: sub(p.offset, op.frame), angle: p.angle });
  const atSeat = (p: Pose): boolean => samePose(p, { offset: ZERO, angle: 0 });
  const phases = op.phases.flatMap(ph => {
    const moved = { ...ph, from: rel(ph.from), to: rel(ph.to) };
    const coupled = Math.abs(ph.to.angle - ph.from.angle) > 1e-9 && len(sub(ph.to.offset, ph.from.offset)) > 1e-6;
    if (!coupled) return [moved];
    const fs = playedSamples(moved, false), seatEnd = atSeat(moved.to) ? fs.length - 2 : atSeat(moved.from) ? 0 : -1;
    return fs.slice(1).map((f, k) => ({ ...moved, from: playedPose(moved, fs[k] ?? 0, false), to: playedPose(moved, f, false), permits: k === seatEnd ? moved.permits : { ...moved.permits, seat: false } }));
  });
  if (op.returns) return phases.slice(0, Math.max(1, Math.floor(phases.length / 2)));
  if (phases.length && atSeat(phases[phases.length - 1]?.to as Pose)) return [...phases].reverse().map(ph => ({ ...ph, from: ph.to, to: ph.from }));
  return phases;
}

export function operationSignature(op: Operation, phase?: number): string {
  const r = (v: Vec3): string => roundVec(v, 1).map(x => x + 0).join(',');
  const relPose = (p: Pose): string => `${p.fromStart?'start:'+r(p.fromStart):r(sub(p.offset, op.frame))}@${round(p.angle * 180 / Math.PI, 2)}`;
  const phases = phase === undefined ? op.phases : op.phases.slice(phase, phase + 1), rot = op.rotations?.get(op.movers[0] ?? '');
  return [
    op.kind, op.input, op.sub, op.screw ? 's' : '', op.stack ? `m${op.stack.order.length}` : '', op.returns ? 'r' : '',
    rot ? matrixQuaternion(rot.matrix).map(x=>round(x,6)).join(',') : '',
    op.hinge ? `h${round(op.hinge.angle, 2)}:${r(scale(op.hinge.axis, 1000))}` : '',
    phases.map(ph => `${ph.kind}:${relPose(ph.from)}>${relPose(ph.to)}${ph.screwIn ? 's' : ''}`).join(';'),
  ].join('|');
}

function displacedPresent(op: Operation, present: Iterable<string>, poseOf: (p: string) => Vec3): [string, Vec3][] {
  const out: [string, Vec3][] = [];
  for (const p of present) {
    const rel = sub(poseOf(p), op.frame);
    if (!isZero(rel, 1e-6)) out.push([p, rel]);
  }
  return out.sort((a, b) => (a[0] < b[0] ? -1 : 1));
}
