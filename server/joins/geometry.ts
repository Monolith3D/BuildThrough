import { AsyncLocalStorage } from 'node:async_hooks';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { atomicWriteFile, errMsg, looseFastener, occName as nameOf, realOf, sha256, threadPartners } from './util.ts';
import { deflectionMaxMm, deflectionPattern } from '../part_facts.ts';
import { familyLabel, modelsAt, withNarrationParticipants, type Project } from './project.ts';
import { clearingDistance, dirText, directionsWithHead, partsText, type GraphModel, type Instance, type SampleModel } from './resolve.ts';
import { playedOperations } from './guide.ts';
import { instanceKey, windowKey } from './repeat.ts';
import { beforeLoweredFlexure, checkPhases, ownRotations, phasePose, type Operation, type Phase, type Pose } from './operations.ts';
import { occTable, PartSet, type PartTable } from './part_set.ts';
import { IDENTITY, transformedBox, type FrameRotation } from './working.ts';
import { add, boxCorners, boxDistance, boxOf, boxesOverlap, cross, dot, growBoxBy, invertRigid, len, mul, orthoBasis, round, roundVec, scale, shiftBox, sub, transformDir, transformPoint, turnPoint, unionBox, unit, type Box, type Vec3 } from './vec.ts';
import type { Mat } from '../numeric.ts';
import { GeometryUnavailable, createMover, distanceAdvance, distanceBounds, distanceCommon, distanceDepth, distances, ensureMeshes, inLane, invalidateDesign, knownCatalog, laneCount, lanesFor, placementBounds, pointToSource, remainingMs, sessionInfo, solidCatalog, toSource, withGeometry, type BuildGeometry, type Catalog, type DistanceBound, type GeometryLane, type GeometryMover, type SolidRef } from './engine.ts';
export { closeSession, killSession, sessionInfo } from './engine.ts';
import { benchPlane, groundFacesOf, handJoins, planeGap, type BenchPlane } from './ground.ts';
import type { GizmoFace } from '../../core/gizmo-views.ts';
import { physicalAcceptanceEvidence, storePaths } from './store.ts';
import { globMatch, type Acceptance, type Graph, type Join, type ProjectAcceptance } from './model.ts';
import { CHECKER_VERSION } from '../checker_version.ts';
export { CHECKER_VERSION };

export interface StoredAnswer {
  status: 'clear' | 'collision';
  probes: number
  findings: { m: number; p: number; phase: number; at: number; reason?: string }[]
  seat: { m: number; p: number }[];
  deflection: { m: number; p: number }[];
  thread: { m: number; p: number }[];
  contact?: { m: number; p: number }[]
  excusedNames: string[];
  order?: string
}
const MAX_ANSWERS = Number(process.env['JOINS_MAX_ANSWERS'] ?? 40000);
const PRUNE_EVERY = 200;
let answerWrites = 0;
export const answersDir = (dataset: string): string => path.join(path.dirname(storePaths(dataset).cache), `${dataset}.answers`);
const answerFile = (dataset: string, key: string): string => path.join(answersDir(dataset), key.slice(0, 2), `${key}.json`);
export const hasAnswer = (dataset: string, key: string): boolean => {
  const file = answerFile(dataset, key), store = proofScope.getStore();
  if (store?.answers.has(file)) return store.answers.get(file) !== null;
  if (store?.present.has(file)) return store.present.get(file) === true;
  const exists = fs.existsSync(file);
  store?.present.set(file, exists);
  return exists;
};
export function readAnswer(dataset: string, key: string): StoredAnswer | null {
  const file = answerFile(dataset, key), store = proofScope.getStore();
  if (store?.answers.has(file)) return store.answers.get(file) ?? null;
  try {
    const answer = JSON.parse(fs.readFileSync(file, 'utf8')) as StoredAnswer, now = new Date();
    try { fs.utimesSync(file, now, now); } catch {}
    store?.answers.set(file, answer);
    store?.present.set(file, true);
    return answer;
  } catch {
    store?.answers.set(file, null);
    store?.present.set(file, false);
    return null;
  }
}
export function writeAnswer(dataset: string, key: string, answer: StoredAnswer): void {
  const file = answerFile(dataset, key), store = proofScope.getStore();
  atomicWriteFile(file, JSON.stringify(answer));
  store?.answers.set(file, answer);
  store?.present.set(file, true);
  if (++answerWrites % PRUNE_EVERY === 0) prune(dataset);
}
function eachAnswerFile(dataset: string, visit: (file: string) => void): void {
  const dir = answersDir(dataset);
  try {
    for (const shard of fs.readdirSync(dir)) {
      const sub = path.join(dir, shard);
      for (const name of fs.readdirSync(sub)) if (name.endsWith('.json')) visit(path.join(sub, name));
    }
  } catch {}
}
export function prune(dataset: string, limit = MAX_ANSWERS): number {
  const entries: { file: string; at: number }[] = [];
  eachAnswerFile(dataset, file => { try { entries.push({ file, at: fs.statSync(file).mtimeMs }); } catch {} });
  if (entries.length <= limit) return 0;
  const drop = entries.sort((a, b) => a.at - b.at).slice(0, entries.length - limit);
  const store = proofScope.getStore();
  for (const e of drop) {
    fs.rmSync(e.file, { force: true });
    store?.answers.delete(e.file);
    store?.present.delete(e.file);
  }
  return drop.length;
}
export function allAnswers(dataset: string): StoredAnswer[] {
  const out: StoredAnswer[] = [];
  eachAnswerFile(dataset, file => {
    try {
      out.push(JSON.parse(fs.readFileSync(file, 'utf8')) as StoredAnswer);
    } catch {}
  });
  return out;
}
const TOUCH_MM = 0.02;
const SEPARATION_MM = 0.3;
const MAX_PROBES = 160;
const MAX_BOUND_PROBES = 4000;
const SUPPORT_MM = 0.2;
const SEAT_FOLLOW_MM = 0.25;
const PRESS_FIT_MM = 0.5;
const ENTRY_FRACTION = 0.01;
const BOX_MARGIN_MM = 0.05;
const ACROSS_MM = 1;
const PINCH_MM3 = 0.1;
const START_STEP_MM = 0.1;
const START_CHECK = 'start-clear-1';
const BOUND_CAP_MM = 5;
const FINDING_GRACE_MS = 0;
const TRACE_SWEEP = !!process.env['JOINS_SWEEP_TRACE'];
const traceSweep = (row: Json): void => {
  process.stderr.write(JSON.stringify({ sweep: row }) + '\n');
};
type Json = Record<string, unknown>;
type SweepProof = 'opencascade' | 'solidcraft';
const sweepProof = (): SweepProof => process.env['SOLIDCRAFT_CLI'] ? 'solidcraft' : 'opencascade';
const isSwept = (proof: OpResult['proof']): boolean => proof === 'opencascade' || proof === 'solidcraft';

export interface Finding {
  mover: string;
  moverPart: string;
  blocker: string;
  blockerPart: string;
  phase: string;
  atMm: number;
  reason?: string;
  accepted?: Said
}
export interface OpResult {
  instance: string;
  input: number;
  order: number;
  parts: string;
  kind: string;
  status: 'clear' | 'collision' | 'unchecked' | 'accepted'
  proof: 'boxes' | SweepProof | 'none';
  findings: Finding[];
  seatPartners: { mover: string; partner: string }[];
  deflectionExcused: string[]
  threadExcused?: string[];
  probes: number;
  boundProbes?: number;
  reason?: string;
  reused?: boolean
  unitParts?: { total: number; swept: number; reused: number; clearByBoxes: number }
}
export interface JoinSampleResult {
  join: string;
  sample: string;
  config: string;
  cached: boolean;
  ms: number;
  status: 'clear' | 'collision' | 'unchecked' | 'accepted';
  arrivals: OpResult[];
  notRun?: boolean
}
interface HingeFrame { axis: Vec3; origin: Vec3 }

const poseBox = (base: Box, hinge: HingeFrame | null, pose: Pose): Box =>
  !hinge || Math.abs(pose.angle) < 1e-9 ? shiftBox(base, pose.offset)
    : shiftBox(boxOf(boxCorners(base).map(c => {
      const p = turnPoint(c, hinge.axis, hinge.origin, pose.angle);
      return { min: p, max: p };
    })), pose.offset);
const hingeReach = (base: Box, hinge: HingeFrame): number => Math.max(0, ...boxCorners(base).map(c => len(cross(sub(c, hinge.origin), hinge.axis))));
function sweptBoxOver(base: Box, hinge: HingeFrame | null, phase: Phase): Box {
  let swept = unionBox(poseBox(base, hinge, phase.from), poseBox(base, hinge, phase.to));
  if (phase.kind === 'turn' && hinge) {
    const n = 16;
    for (let k = 1; k < n; k++) swept = unionBox(swept, poseBox(base, hinge, phasePose(phase, k / n)));
    swept = growBoxBy(swept, hingeReach(base, hinge) * Math.abs(phase.to.angle - phase.from.angle) / n);
  }
  return swept;
}

const pairKey = (m: string, c: string): string => `${m}|${c}`;
const ZERO3: Vec3 = [0, 0, 0];
const ZERO_POSE: Pose = { offset: ZERO3, angle: 0 };
const inc = (map: Map<string, number>, key: string): void => { map.set(key, (map.get(key) ?? 0) + 1); };
const keptIn = <K, V>(map: { has(k: K): boolean; get(k: K): V | undefined; set(k: K, v: V): unknown }, key: K, make: () => NoInfer<V>): V => {
  const hit = map.get(key);
  if (hit !== undefined || map.has(key)) return hit as V;
  const v = make();
  map.set(key, v);
  return v;
};
const partnerBox = (spec: SweepSpec, id: string): Box | undefined => {
  const b = spec.box(id);
  return b && shiftBox(b, spec.displaced.get(id) ?? ZERO3);
};
const displacedPoses = (spec: SweepSpec): Map<string, Pose> => new Map([...spec.displaced].map(([c, offset]) => [c, { offset, angle: 0 }]));
const asBound = (raw: number | DistanceBound | undefined): DistanceBound | undefined => typeof raw === 'number' ? { lb: raw, ub: Infinity, overlap: false } : raw;
const boxReach = (b: Box, w: Vec3, far: boolean): number => [0, 1, 2].reduce((sum, i) => sum + (((w[i] as number) >= 0) === far ? b.max[i] as number : b.min[i] as number) * (w[i] as number), 0);
const boxExtentAlong = (b: Box, dir: Vec3): number => [0, 1, 2].reduce((sum, i) => sum + ((b.max[i] as number) - (b.min[i] as number)) * Math.abs(dir[i] as number), 0);
const phaseUnit = (phase: Phase, x: number, digits = 2): number => round(phase.kind === 'line' ? x : x * 180 / Math.PI, digits);
const phaseUnitLabel = (phase: Phase): string => phase.kind === 'line' ? 'mm' : 'degrees';
const ROLLUP_ORDER = ['collision', 'unchecked', 'accepted'] as const;
const rollupStatus = <S extends 'clear' | 'collision' | 'unchecked' | 'accepted'>(items: readonly { status: S }[], fallback: S = 'clear' as S): S => {
  for (const status of ROLLUP_ORDER) if (items.some(x => x.status === status)) return status as S;
  return fallback;
};

export interface Probe {
  measure(poses: Map<string, Pose>, pairs: [string, string][]): Promise<Map<string, number>>
  bound?(poses: Map<string, Pose>, pairs: [string, string][], within?: number, decide?: boolean): Promise<Map<string, number | DistanceBound>>
  advance?(from: Map<string, Pose>, to: Map<string, Pose>, pairs: [string, string][], starts: number[], continues: (Json | null)[], turn?: { axis: Vec3; origin: Vec3; angle: number; travel: Vec3 }): Promise<{ events: Map<string, AdvanceEvent>; calls: number }>
  depth?(poses: Map<string, Pose>, pairs: [string, string][]): Promise<Map<string, number>>
  common?(poses: Map<string, Pose>, pairs: [string, string][]): Promise<Map<string, { volume: number; small: number; area?: number }>>
  others?: () => readonly Probe[];
  warm?(): void
}
export interface AdvanceEvent {
  kind: 'apart' | 'within' | 'undecided' | 'paused' | 'bare';
  at: number;
  continuation?: Json
}
export interface SweepSpec {
  movers: string[];
  present: string[];
  displaced: Map<string, Vec3>;
  phases: Phase[];
  hinge: HingeFrame | null;
  box: (id: string) => Box | undefined
  turnsInto: ReadonlySet<string>;
  threadDriver?: string;
  deflects: (mover: string, partner: string) => boolean
  flexureMaxMm?: (mover: string, partner: string) => number | undefined;
  deflectionMaxMm?: (mover: string, partner: string) => number | undefined
  deadline?: number;
  end?: Pose
}
interface SweepAnswer {
  status: 'clear' | 'collision' | 'unchecked';
  proof: 'boxes' | SweepProof;
  probes: number;
  bounds?: number
  findings: { mover: string; partner: string; phase: number; at: number; reason?: string }[]
  seat: [string, string][];
  deflection: [string, string][];
  thread: [string, string][];
  reason?: string
}

function pairScan(spec: SweepSpec, moverBox: (box: Box) => Box, match: (a: Box, b: Box) => boolean, skip?: ReadonlySet<string>): [string, string][] {
  const pairs: [string, string][] = [];
  const movers = new Set(spec.movers);
  const partners = new Map<string, Box | undefined>();
  for (const m of spec.movers) {
    const box = spec.box(m);
    if (!box) continue;
    const at = moverBox(box);
    for (const c of spec.present) if (!movers.has(c) && !skip?.has(c)) {
      const other = keptIn(partners, c, () => partnerBox(spec, c));
      if (other && match(at, other)) pairs.push([m, c]);
    }
  }
  return pairs;
}
const phasePairs = (spec: SweepSpec, phase: Phase): [string, string][] => pairScan(spec, b => sweptBoxOver(b, spec.hinge, phase), (a, b) => boxesOverlap(a, b, BOX_MARGIN_MM));
const contactCandidates = (spec: SweepSpec): [string, string][] => pairScan(spec, b => poseBox(b, spec.hinge, spec.end ?? ZERO_POSE), (a, b) => boxDistance(a, b) <= SUPPORT_MM);
export const sweepWith = (spec: SweepSpec, probe: Probe): Promise<SweepAnswer> => sweepPhases(spec, probe);

async function sweepPhases(spec: SweepSpec, probe: Probe): Promise<SweepAnswer> {
  const all = spec.phases.map(ph => phasePairs(spec, ph));
  if (!all.some(p => p.length)) return { status: 'clear', proof: 'boxes', probes: 0, bounds: 0, findings: [], seat: [], deflection: [], thread: [] };
  const findings: SweepAnswer['findings'] = [];
  const seatPairs = new Map<string, [string, string]>();
  const deflected = new Map<string, [string, string]>();
  const threaded = new Map<string, [string, string]>();
  const poses = displacedPoses(spec), moverReach = new Map<string, number>();
  const at = (pose: Pose): Map<string, Pose> => {
    const out = new Map(poses);
    for (const m of spec.movers) out.set(m, pose);
    return out;
  };
  let partnerReach = new Map<string, number>();
  let probes = 0;
  let boundCalls = 0;
  let sweptCalls = 0;
  let unchecked: string | undefined;
  let graceUntil: number | undefined;
  const found = (f: SweepAnswer['findings'][number]): void => {
    findings.push(f);
    graceUntil ??= performance.now() + FINDING_GRACE_MS;
  };
  const lateReason = (where: string): string | undefined =>
    spec.deadline !== undefined && performance.now() > spec.deadline ? `the time budget ran out in ${where} after ${probes} exact and ${boundCalls + sweptCalls} bound probes`
      : graceUntil !== undefined && performance.now() > graceUntil ? `the rest of the operation was not swept after its first collision, in ${where}` : undefined;
  let exactPerPair = new Map<string, number>(), boundPerPair = new Map<string, number>();
  const measureExact = async (posed: Map<string, Pose>, pairs: [string, string][], limit: number): Promise<Map<string, number>> => {
    const exact = await probe.measure(posed, pairs);
    probes++;
    for (const pr of pairs) {
      const k = pairKey(...pr), d = exact.get(k);
      inc(exactPerPair, k);
      if (TRACE_SWEEP) traceSweep({ what: 'exact', pair: pr, limit, d });
      if (d === undefined) throw new GeometryUnavailable(`no distance for ${pr[0]} and ${pr[1]}`);
    }
    return exact;
  };
  const settle = async (posed: Map<string, Pose>, pairs: [string, string][], limit: number, asked?: Map<string, number | DistanceBound>, decide = false): Promise<Map<string, { within: boolean; d: number }>> => {
    const out = new Map<string, { within: boolean; d: number }>();
    let exactFor = pairs;
    if (probe.bound && pairs.length) {
      const b = asked ?? await probe.bound(posed, pairs, limit, decide || undefined);
      if (TRACE_SWEEP && !decide) for (const pr of pairs) traceSweep({ what: 'bound', pair: pr, limit, at: posed.get(spec.movers[0] ?? '') ?? null, bound: b.get(pairKey(...pr)) ?? null });
      boundCalls++;
      exactFor = [];
      for (const pr of pairs) {
        const k = pairKey(...pr), x = asBound(b.get(k));
        inc(boundPerPair, k);
        if (decide && (!x || !x.unresolved)) out.set(k, !x || x.overlap || x.lb <= limit ? { within: true, d: 0 } : { within: false, d: x.lb });
        else if (!x || x.unresolved) exactFor.push(pr);
        else if (x.overlap || x.ub <= limit) out.set(k, { within: true, d: 0 });
        else if (x.lb > limit) out.set(k, { within: false, d: x.lb });
        else exactFor.push(pr);
      }
    }
    if (exactFor.length) {
      const exact = await measureExact(posed, exactFor, limit);
      for (const pr of exactFor) {
        const k = pairKey(...pr);
        const d = exact.get(k) as number;
        out.set(k, { within: d <= limit, d });
      }
    }
    return out;
  };
  const inOrder = async <T>(first: number, next: (u: number) => number | null, look: (p: Probe, u: number) => Promise<T>, use: (u: number, seen: T) => Promise<boolean>): Promise<void> => {
    const ahead: { u: number; answer: Promise<{ v: T } | { error: unknown } | null> }[] = [];
    let u: number | null = first;
    let width = 1;
    let asked = 0;
    const fill = (): void => {
      const pool: readonly Probe[] = [probe, ...(probe.others?.() ?? [])];
      while (u !== null && ahead.length < Math.min(width, pool.length)) {
        const p = pool[asked++ % pool.length] as Probe, x: number = u;
        ahead.push({ u: x, answer: look(p, x).then(v => ({ v }), (error: unknown) => p === probe ? { error } : null) });
        u = next(x);
      }
    };
    fill();
    try {
      while (ahead.length) {
        const head = ahead.shift() as (typeof ahead)[number], got = await head.answer;
        if (got && 'error' in got) throw got.error;
        if (!await use(head.u, got ? got.v : await look(probe, head.u))) return;
        width++;
        fill();
      }
    } finally { for (const left of ahead) unread(left.answer); }
  };
  for (let pi = 0; pi < spec.phases.length && !unchecked; pi++) {
    const phase = spec.phases[pi] as Phase, pairs = all[pi] ?? [];
    if (!pairs.length) continue;
    exactPerPair = new Map();
    boundPerPair = new Map();
    partnerReach = new Map();
    const span = phase.kind === 'line' ? len(sub(phase.to.offset, phase.from.offset)) : Math.abs(phase.to.angle - phase.from.angle);
    const poseAt = (u: number): Pose => phasePose(phase, span > 0 ? Math.min(1, u / span) : 0);
    const atU = (u: number): Map<string, Pose> => at(poseAt(u));
    const checkLate = (): boolean => {
      const late = lateReason(phase.label);
      if (late) unchecked = late;
      return !!late;
    };
    const axisAt = phase.kind === 'turn' && spec.hinge ? { axis: spec.hinge.axis, origin: add(spec.hinge.origin, phase.from.offset) } : null;
    const travel = phase.kind === 'turn' ? len(sub(phase.to.offset, phase.from.offset)) : 0;
    const coupled = travel > 1e-6;
    if (coupled && (!axisAt || !(span > 0))) {
      unchecked = `${phase.label}: a coupled turn needs a hinge and a nonzero angle`;
      break;
    }
    const perRadian = coupled ? travel / span : 0;
    const radius = (m: string, c: string, dist: number): number => {
      if (!axisAt) return 1;
      const rm = keptIn(moverReach, m, () => {
        const b = spec.box(m);
        return b && spec.hinge ? hingeReach(b, spec.hinge) : Infinity;
      });
      if (coupled) return Math.max(1e-6, rm + perRadian);
      const rc = keptIn(partnerReach, c, () => {
        const b = partnerBox(spec, c);
        return b ? hingeReach(b, axisAt) : Infinity;
      });
      return Math.max(1e-6, Math.min(rm, rc + dist));
    };
    const live = new Map<string, [string, string]>(pairs.map(pr => [pairKey(...pr), pr]));
    if (phase.kind === 'line' && span > 0 && phase.from.angle === phase.to.angle) {
      for (const [key, [m, c]] of live) {
        const moving = spec.box(m), other = partnerBox(spec, c);
        if (!moving || !other) continue;
        const swept = sweptBoxOver(moving, spec.hinge, phase);
        if ([0, 1, 2].some(i => phase.from.offset[i] === phase.to.offset[i] && (swept.max[i] === other.min[i] || other.max[i] === swept.min[i]))) live.delete(key);
      }
    }
    const safeUntil = new Map<string, number>(), seatSwept = new Map<string, number>();
    const bumpSafe = (k: string, val: number): void => {
      safeUntil.set(k, Math.max(safeUntil.get(k) ?? -Infinity, val));
    };
    const lineDir = phase.kind === 'line' && span > 0 ? scale(sub(phase.to.offset, phase.from.offset), 1 / span) : null;
    const followOf = (pr: [string, string]): number => {
      const along = (b: Box | undefined): number => b ? (lineDir ? boxExtentAlong(b, lineDir) : Math.max(...[0, 1, 2].map(i => (b.max[i] as number) - (b.min[i] as number)))) : Infinity;
      return Math.min(SEAT_FOLLOW_MM, Math.max(TOUCH_MM, Math.min(along(spec.box(pr[0])), along(spec.box(pr[1]))) / 2)) / (axisAt ? Math.max(1e-6, radius(pr[0], pr[1], Infinity)) : 1);
    };
    type Graze = { kind: 'entry'; at: number; overlap?: string } | { kind: 'left'; at: number; d: number } | { kind: 'end' } | { kind: 'unchecked'; why: string };
    const graze = async (pr: [string, string], u0: number): Promise<Graze> => {
      if (!probe.depth || !probe.common) return { kind: 'entry', at: u0 };
      const k = pairKey(...pr), step = followOf(pr);
      type Common = { volume: number; small: number; area?: number };
      const entered = (c: Common): boolean => (c.volume <= 0 ? 0 : (c.area ?? 0) > 0 ? 2 * c.volume / (c.area as number) : Infinity) > TOUCH_MM || c.volume > ENTRY_FRACTION * c.small;
      const unmade = (c: Common | undefined): boolean => !c || c.volume < 0 || c.small <= 0 || (c.area ?? 0) < 0;
      const look = async (p: Probe, u: number): Promise<{ depth: number; c?: Common | undefined; b?: Map<string, number | DistanceBound> }> => {
        const posed = atU(u);
        const depth = (await (p.depth as NonNullable<Probe['depth']>)(posed, [pr])).get(k) ?? -1;
        if (depth < 0 || depth > TOUCH_MM) return { depth };
        const c = (await (p.common as NonNullable<Probe['common']>)(posed, [pr])).get(k);
        return unmade(c) || entered(c as Common) || !(u > u0) || !p.bound ? { depth, c } : { depth, c, b: await p.bound(posed, [pr], TOUCH_MM) };
      };
      let out: Graze = { kind: 'end' };
      const stop = (res: Graze): false => {
        out = res;
        return false;
      };
      await inOrder(u0, u => u >= span ? null : Math.min(span, u + step), look, async (u, seen) => {
        const late = lateReason(phase.label);
        if (late) return stop({ kind: 'unchecked', why: late });
        const depth = seen.depth;
        boundCalls++;
        if (depth < 0) return stop({ kind: 'unchecked', why: `${phase.label}: whether ${pr[0]} enters ${pr[1]} cannot be judged (a part without a tessellation)` });
        if (depth > TOUCH_MM) return stop({ kind: 'entry', at: u0, overlap: `overlapping at least ${round(depth, 3)} mm deep` });
        const c = seen.c;
        probes++;
        if (TRACE_SWEEP) traceSweep({ what: 'graze', phase: phase.label, pair: pr, u, depth, common: c ?? null });
        if (unmade(c)) return stop({ kind: 'unchecked', why: `${phase.label}: the common volume of ${pr[0]} and ${pr[1]} could not be made` });
        if (entered(c as Common)) return stop({ kind: 'entry', at: u0, overlap: `${round((c as Common).volume, 3)} mm3 of common material` });
        if (u > u0) {
          const r = (await settle(atU(u), [pr], TOUCH_MM, seen.b)).get(k);
          if (r && !r.within) return stop({ kind: 'left', at: u, d: r.d });
        }
        return u >= span ? stop({ kind: 'end' }) : true;
      });
      return out;
    };
    const resume = (pr: [string, string], u: number, d: number): number => u + (d - TOUCH_MM / 2) / radius(pr[0], pr[1], d);
    const onGraze = async (k: string, pr: [string, string], uAt: number, onLeft: (nu: number) => void): Promise<boolean> => {
      const g = await graze(pr, uAt);
      if (g.kind === 'unchecked') {
        unchecked = g.why;
        return false;
      }
      if (g.kind === 'entry') {
        live.delete(k);
        found({ mover: pr[0], partner: pr[1], phase: pi, at: phaseUnit(phase, g.at), ...(g.overlap ? { reason: g.overlap } : {}) });
        return true;
      }
      if (g.kind === 'end') {
        live.delete(k);
        return true;
      }
      onLeft(resume(pr, g.at, g.d));
      return true;
    };
    for (const [k, [m, c]] of [...live]) {
      const maxMm = phase.permits.boundedFlexure ? spec.flexureMaxMm?.(m, c) : spec.deflectionMaxMm?.(m, c);
      if (phase.permits.deflection && spec.deflects(m, c) && (!phase.permits.boundedFlexure || maxMm !== undefined)) {
        if (maxMm !== undefined) {
          if (!probe.depth) {
            unchecked = `${phase.label}: bounded deflection needs overlap depth geometry`;
            break;
          }
          const step = Math.min(followOf([m, c]), maxMm / (4 * (axisAt ? radius(m, c, Infinity) : 1)));
          for (let u = 0; ; u = Math.min(span, u + step)) {
            if (boundCalls >= MAX_BOUND_PROBES) {
              unchecked = `${phase.label}: bounded deflection exceeded the overlap-depth probe budget`;
              break;
            }
            if (checkLate()) break;
            const depth = (await probe.depth(atU(u), [[m, c]])).get(k) ?? -1;
            boundCalls++;
            if (depth < 0) {
              unchecked = `${phase.label}: bounded deflection overlap depth could not be measured`;
              break;
            }
            if (depth > maxMm + 1e-9) {
              found({ mover: m, partner: c, phase: pi, at: phaseUnit(phase, u), reason: `exceeding declared deflection: ${round(depth, 3)} mm overlap exceeds maxMm ${maxMm} mm` });
              break;
            }
            if (u >= span) {
              deflected.set(k, [m, c]);
              break;
            }
          }
        } else deflected.set(k, [m, c]);
        live.delete(k);
        continue;
      }
      if (phase.permits.thread && spec.turnsInto.has(c) && (spec.threadDriver ?? m) === m) {
        threaded.set(k, [m, c]);
        live.delete(k);
      }
    }
    if (phase.permits.seat && live.size) {
      const start = poseAt(0);
      const near = [...live.values()].filter(([m, c]) => {
        const a = spec.box(m);
        const b = partnerBox(spec, c);
        return !!a && !!b && boxDistance(poseBox(a, spec.hinge, start), b) <= TOUCH_MM;
      });
      const touching: [string, string][] = [];
      if (near.length) {
        const seat = await settle(at(start), near, TOUCH_MM);
        for (const pr of near) {
          const k = pairKey(...pr);
          const r = seat.get(k);
          if (r) {
            if (r.within) touching.push(pr);
            else safeUntil.set(k, resume(pr, 0, r.d));
          }
        }
      }
      if (touching.length && span > 0) {
        const reach = phase.kind === 'line' ? 1 : Math.max(1e-6, ...touching.map(([m]) => {
          const b = spec.box(m);
          return b && spec.hinge ? hingeReach(b, spec.hinge) : 1;
        })) + perRadian;
        const uh = Math.min(span, SEPARATION_MM / reach);
        const out = await settle(atU(uh), touching, TOUCH_MM / 2);
        let departing: [string, string][] = [], partners: [string, string][] = [];
        for (const pr of touching) {
          const k = pairKey(...pr);
          const r = out.get(k);
          if (r) {
            live.delete(k);
            (r.within ? partners : departing).push(pr);
          }
        }
        const contactAt = (u: number, list: [string, string][], asked?: Map<string, number | DistanceBound>) => settle(atU(u), list, TOUCH_MM, asked, true);
        const leaves = (pr: [string, string], u: number, d: number): void => {
          const k = pairKey(...pr);
          live.set(k, pr);
          safeUntil.set(k, resume(pr, u, d));
          seatSwept.set(k, u);
        };
        const step = (TOUCH_MM / 2) / reach;
        const contactLook = (p: Probe, u: number, list: [string, string][]): Promise<Map<string, number | DistanceBound> | undefined> =>
          probe.bound && p.bound ? p.bound(atU(u), list, TOUCH_MM, true) : Promise.resolve(undefined);
        if (departing.length && step < uh - 1e-12) await inOrder(step, u => u + step < uh - 1e-12 ? u + step : null, (p, u) => contactLook(p, u, departing), async (u, b) => {
          if (checkLate()) return false;
          const res = await contactAt(u, departing, b), still: [string, string][] = [];
          for (const pr of departing) {
            const r = res.get(pairKey(...pr));
            if (!r || r.within) still.push(pr);
            else leaves(pr, u, r.d);
          }
          departing = still;
          return departing.length > 0;
        });
        if (unchecked) break;
        for (const pr of departing) leaves(pr, uh, (out.get(pairKey(...pr)) as { d: number }).d);
        if (partners.length && probe.depth) {
          const seatDepth = new Map<string, number>();
          for (const u of [0, uh / 2, uh]) {
            const d = await probe.depth(atU(u), partners);
            boundCalls++;
            for (const pr of partners) {
              const k = pairKey(...pr);
              const v = d.get(k) ?? -1;
              const was = seatDepth.get(k);
              seatDepth.set(k, was === undefined ? v : v < 0 || was < 0 ? -1 : Math.max(was, v));
            }
          }
          const follow = Math.min(...partners.map(followOf));
          const seatCommon = probe.common ? await probe.common(atU(0), partners) : undefined;
          const fitLook = (p: Probe, u: number, list: [string, string][]) => Promise.all([(p.depth as NonNullable<Probe['depth']>)(atU(u), list), contactLook(p, u, list), seatCommon && p.common ? p.common(atU(u), list) : undefined]);
          await inOrder(Math.min(span, follow), u => u >= span ? null : Math.min(span, u + follow), (p, u) => fitLook(p, u, partners), async (u, [depth, asked, common]) => {
            if (checkLate()) return false;
            const res = await contactAt(u, partners, asked);
            const still: [string, string][] = [];
            boundCalls++;
            for (const pr of partners) {
              const k = pairKey(...pr);
              const d0 = seatDepth.get(k) ?? 0;
              const du = depth.get(k) ?? 0;
              const r = res.get(k);
              if (TRACE_SWEEP) traceSweep({ what: 'fit', phase: phase.label, pair: pr, u, seatDepth: d0, depth: du, contact: r ?? null });
              if (d0 < 0 || du < 0) {
                unchecked = `${phase.label}: the fit of ${pr[0]} and ${pr[1]} cannot be judged (a part without a tessellation)`;
                break;
              }
              const c0 = seatCommon?.get(k), cu = common?.get(k);
              if (c0 && cu && c0.volume >= 0 && cu.volume > c0.volume + ENTRY_FRACTION * cu.small) {
                found({ mover: pr[0], partner: pr[1], phase: pi, at: phaseUnit(phase, u), reason: `${round(cu.volume, 3)} mm3 of common material, ${round(c0.volume, 3)} at its seat` });
                continue;
              }
              if (du > d0 + PRESS_FIT_MM) {
                const fine = follow / 4;
                const around = [-3, -2, -1, 0, 1, 2, 3].map(n => u + n * fine).filter(x => x > 0 && x <= span + 1e-12);
                const looks: { x: number; deep: boolean }[] = [];
                for (const x of around) {
                  const v = x === u ? du : ((await (probe.depth as NonNullable<Probe['depth']>)(atU(x), [pr])).get(k) ?? -1);
                  if (x !== u) boundCalls++;
                  if (TRACE_SWEEP) traceSweep({ what: 'fit-closer', phase: phase.label, pair: pr, u: x, seatDepth: d0, depth: v });
                  looks.push({ x, deep: v > d0 + PRESS_FIT_MM });
                }
                const twice = looks.findIndex((l, i) => l.deep && looks[i + 1]?.deep);
                if (twice >= 0) {
                  found({ mover: pr[0], partner: pr[1], phase: pi, at: phaseUnit(phase, (looks[twice] as { x: number }).x) });
                  continue;
                }
                unchecked = `${phase.label}: ${pr[0]} is deeper into ${pr[1]} than a press fit beyond its seat at one look (${phaseUnit(phase, u)} ${phaseUnitLabel(phase)} out) and not at the looks around it: not resolved, so not cleared`;
                break;
              }
              if (r && !r.within) {
                leaves(pr, u, r.d);
                continue;
              }
              still.push(pr);
            }
            if (unchecked) return false;
            partners = still;
            return partners.length > 0 && u < span;
          });
          if (unchecked) break;
        }
        for (const pr of partners) seatPairs.set(pairKey(...pr), pr);
      }
    }
    const probeOver = (items: readonly [string, [string, string]][], checkBounds = false): boolean => {
      const over = items.find(([k]) => (exactPerPair.get(k) ?? 0) >= MAX_PROBES || (checkBounds && (boundPerPair.get(k) ?? 0) >= MAX_BOUND_PROBES));
      if (!over) return false;
      unchecked = `${phase.label}: ${over[1][0]} and ${over[1][1]} needed more than ${(exactPerPair.get(over[0]) ?? 0) >= MAX_PROBES ? `${MAX_PROBES} exact` : `${MAX_BOUND_PROBES} bound`} probes`;
      return true;
    };
    const advanceBy = (k: string, pr: [string, string], uk: number, d: number, bump: (nu: number) => void): void => {
      const rr = radius(pr[0], pr[1], d);
      if (d > (span - uk) * rr + TOUCH_MM) live.delete(k); else bump(uk + (d - TOUCH_MM / 2) / rr);
    };
    if ((phase.kind === 'line' || axisAt) && probe.advance && live.size && span > 0) {
      const from = poseAt(0);
      const to = poseAt(span);
      const turnOf = axisAt ? { axis: axisAt.axis, origin: axisAt.origin, angle: to.angle - from.angle, travel: sub(to.offset, from.offset) } : undefined;
      let pending = new Map<string, number>([...live.keys()].map(k => [k, Math.min(span, Math.max(seatSwept.get(k) ?? 0, safeUntil.get(k) ?? 0))]));
      let continuing = new Map<string, Json>();
      const bare = new Set<string>();
      while (pending.size) {
        if (checkLate()) break;
        const keys = [...pending.keys()];
        const { events, calls } = await probe.advance(at(from), at(to), keys.map(k => live.get(k) as [string, string]), keys.map(k => (pending.get(k) ?? 0) / span), keys.map(k => continuing.get(k) ?? null), turnOf);
        sweptCalls += calls;
        const next = new Map<string, number>();
        const exactAt = new Map<number, [string, [string, string]][]>();
        const schedule = (k: string, nu: number): void => { if (nu > span) live.delete(k); else next.set(k, nu); };
        continuing = new Map();
        for (const k of keys) {
          const ev = events.get(k), pr = live.get(k) as [string, string];
          if (!ev) throw new GeometryUnavailable(`no advancement for ${pr[0]} and ${pr[1]}`);
          if (TRACE_SWEEP) traceSweep({ what: 'advance', phase: phase.label, pair: pr, from: pending.get(k), event: ev });
          const uk = Math.min(span, ev.at * span);
          if (ev.kind === 'apart') live.delete(k);
          else if (ev.kind === 'within') { if (!await onGraze(k, pr, uk, nu => schedule(k, nu))) break; }
          else if (ev.kind === 'paused') {
            next.set(k, uk);
            if (ev.continuation) continuing.set(k, ev.continuation);
          }
          else if (ev.kind === 'bare') bare.add(k);
          else keptIn(exactAt, uk, () => []).push([k, pr]);
        }
        if (unchecked) break;
        for (const [uk, ks] of exactAt) {
          if (probeOver(ks)) break;
          const exact = await measureExact(atU(uk), ks.map(([, pr]) => pr), TOUCH_MM);
          for (const [k, pr] of ks) {
            const d = exact.get(k) as number;
            if (d <= TOUCH_MM) { if (!await onGraze(k, pr, uk, nu => schedule(k, nu))) break; }
            else schedule(k, resume(pr, uk, d));
          }
          if (unchecked) break;
        }
        if (unchecked) break;
        pending = next;
      }
      if (unchecked) break;
      for (const k of [...live.keys()]) if (!bare.has(k)) live.delete(k);
    }
    let u = 0;
    while (live.size && u <= span + 1e-12) {
      const late = lateReason(phase.label);
      if (late) {
        unchecked = `${late}, ${phaseUnit(phase, u, 1)} ${phaseUnitLabel(phase)} from its seat-side end`;
        break;
      }
      const pose = poseAt(u), due: [string, [string, string]][] = [];
      for (const [k, pr] of [...live]) {
        const a = spec.box(pr[0]);
        const b = partnerBox(spec, pr[1]);
        const bound = a && b ? boxDistance(poseBox(a, spec.hinge, pose), b) : 0;
        if (bound > TOUCH_MM) {
          advanceBy(k, pr, u, bound, nu => bumpSafe(k, nu));
          if (!live.has(k)) continue;
        }
        if ((safeUntil.get(k) ?? -Infinity) <= u + 1e-12) due.push([k, pr]);
      }
      if (due.length) {
        if (probeOver(due, true)) break;
        const res = await settle(at(pose), due.map(([, pr]) => pr), TOUCH_MM);
        for (const [k, pr] of due) {
          const r = res.get(k);
          if (!r) throw new GeometryUnavailable(`no distance for ${pr[0]} and ${pr[1]}`);
          if (r.within) { if (!await onGraze(k, pr, u, nu => bumpSafe(k, nu))) break; }
          else advanceBy(k, pr, u, r.d, nu => bumpSafe(k, nu));
        }
        if (unchecked) break;
      }
      if (!live.size) break;
      const next = Math.min(...[...live.keys()].map(k => safeUntil.get(k) ?? u));
      if (!(next > u)) {
        unchecked = `${phase.label}: the advancement stalled at ${round(u, 3)}`;
        break;
      }
      if ((u = next) > span) break;
    }
  }
  return {
    status: findings.length ? 'collision' : unchecked ? 'unchecked' : 'clear', proof: sweepProof(), probes, bounds: boundCalls + sweptCalls, findings,
    seat: [...seatPairs.values()], deflection: [...deflected.values()], thread: [...threaded.values()], ...(unchecked ? { reason: unchecked } : {}),
  };
}

export interface StartSpec {
  pose: Pose;
  phase: number;
  at: number;
  along: Vec3 | null;
  approachMm: number;
  lengthMm: number | null
}
interface StartAnswer {
  status: 'clear' | 'collision' | 'unchecked';
  inside: { mover: string; partner: string; mm: number | null }[];
  looks: number;
  reason?: string
}
const acrossDirections = (start: StartSpec): Vec3[] => start.along ? orthoBasis(start.along) : [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
function startPairs(spec: SweepSpec, start: StartSpec, skip: ReadonlySet<string>): [string, string][] {
  const across = acrossDirections(start);
  return pairScan(spec, b => poseBox(b, spec.hinge, start.pose), (at, other) => boxesOverlap(at, other)
    && across.some(w => {
      const mid = (boxReach(at, w, false) + boxReach(at, w, true)) / 2;
      return boxReach(other, w, false) < mid - ACROSS_MM && boxReach(other, w, true) > mid + ACROSS_MM;
    }), skip);
}

export async function startInside(spec: SweepSpec, start: StartSpec, pairs: [string, string][], probe: Probe): Promise<StartAnswer> {
  if (!pairs.length) return { status: 'clear', inside: [], looks: 0 };
  const commonOf = probe.common?.bind(probe);
  if (!commonOf) return { status: 'unchecked', inside: [], looks: 0, reason: 'where it starts needs the common solids' };
  const across = acrossDirections(start), basePoses = displacedPoses(spec);
  let looks = 0;
  const posedAt = (e: number, shift: Vec3): Map<string, Pose> => {
    const out = new Map(basePoses);
    const offset = add(add(start.pose.offset, start.along ? scale(start.along, e) : ZERO3), shift);
    for (const m of spec.movers) out.set(m, { offset, angle: start.pose.angle });
    return out;
  };
  const pinched = async (e: number, list: [string, string][]): Promise<Map<string, boolean> | [string, string]> => {
    const out = new Map<string, boolean>(list.map(pr => [pairKey(...pr), false]));
    let near = list;
    if (probe.bound) {
      const b = await probe.bound(posedAt(e, ZERO3), list);
      looks++;
      near = list.filter(pr => {
        const raw = b.get(pairKey(...pr));
        const lb = typeof raw === 'number' ? raw : raw?.lb;
        return lb === undefined || lb < ACROSS_MM;
      });
    }
    if (!near.length) return out;
    const volumes: Map<string, { volume: number; small: number; area?: number }>[] = [];
    for (const shift of [ZERO3, ...across.flatMap(u => [scale(u, ACROSS_MM), scale(u, -ACROSS_MM)])]) {
      volumes.push(await commonOf(posedAt(e, shift), near));
      looks++;
    }
    for (const pr of near) {
      const k = pairKey(...pr), v = volumes.map(m => m.get(k)?.volume ?? -1);
      if (v.some(x => x < 0)) return pr;
      const here = v[0] as number;
      out.set(k, across.some((_, i) => (v[1 + 2 * i] as number) > here + PINCH_MM3 && (v[2 + 2 * i] as number) > here + PINCH_MM3));
    }
    return out;
  };
  const cannot = (pr: [string, string]): StartAnswer => ({ status: 'unchecked', inside: [], looks, reason: `whether ${pr[0]} starts inside ${pr[1]} cannot be judged (their common solid could not be made)` });
  const first = await pinched(0, pairs);
  if (Array.isArray(first)) return cannot(first);
  const out: StartAnswer['inside'] = [];
  for (const [m, c] of pairs.filter(pr => first.get(pairKey(...pr)))) {
    const along = start.along;
    if (!along) {
      out.push({ mover: m, partner: c, mm: null });
      continue;
    }
    const mb = poseBox(spec.box(m) as Box, spec.hinge, start.pose);
    const cb = partnerBox(spec, c) as Box;
    let lo = 0;
    let hi = Math.max(START_STEP_MM, boxReach(cb, along, true) - boxReach(mb, along, false));
    while (hi - lo > START_STEP_MM) {
      const mid = (lo + hi) / 2, r = await pinched(mid, [[m, c]]);
      if (Array.isArray(r)) return cannot(r);
      if (r.get(pairKey(m, c))) lo = mid; else hi = mid;
    }
    out.push({ mover: m, partner: c, mm: round(Math.ceil(hi / START_STEP_MM - 1e-9) * START_STEP_MM, 3) });
  }
  return { status: out.length ? 'collision' : 'clear', inside: out, looks };
}

function startReason(start: StartSpec, rows: { partner: string; mm: number | null }[], nameOf: (id: string) => string): string {
  const counts = new Map<string, number>();
  for (const r of [...rows].sort((a, b) => (b.mm ?? 0) - (a.mm ?? 0) || nameOf(a.partner).localeCompare(nameOf(b.partner)))) inc(counts, nameOf(r.partner));
  const names = [...counts].map(([n, k]) => k > 1 ? `${k}x ${n}` : n);
  const list = names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}` : names[0] ?? '';
  const depths = rows.map(r => r.mm).filter((x): x is number => x !== null);
  if (!depths.length || !start.along) return `starts inside ${list}: it must start clear of ${rows.length > 1 ? 'them' : 'it'}`;
  const deep = round(Math.max(...depths), 1);
  const approach = round(start.approachMm, 1);
  const needs = round(start.approachMm + Math.max(...depths), 1);
  const length = start.lengthMm === null ? null : round(start.lengthMm, 1);
  const must = length === null ? `at least ${needs} mm plus clearance` : needs <= length + 0.5 ? `at least ${length} mm, its length, plus clearance` : `at least ${needs} mm, more than its length of ${length} mm, plus clearance`;
  return `starts ${deep} mm inside ${list}: its approach of ${approach} mm must be ${must}`;
}

function solidBox(list: readonly SolidRef[] | undefined): Box | undefined {
  if (!list?.length) return undefined;
  if (list.length === 1) return (list[0] as SolidRef).box;
  const boxes = proofScope.getStore()?.boxes;
  return boxes ? keptIn(boxes, list, () => boxOf(list.map(s => s.box))) : boxOf(list.map(s => s.box));
}
const catalogBox = (catalog: Catalog) => (id: string): Box | undefined => solidBox(catalog.solids.get(realOf(id)));
const turnedBox = (box: Box, matrix: Mat): Box => {
  const turned = proofScope.getStore()?.turned;
  return turned ? keptIn(keptIn(turned, box, () => new WeakMap()), matrix, () => transformedBox(box, matrix)) : transformedBox(box, matrix);
};

const deflectionMatch = (project: Project, a: string, b: string, flexureOnly = false) => {
  const fact = project.occ.get(a)?.deflection, name = project.occ.get(b)?.name ?? '';
  return fact && (flexureOnly ? fact.kind === 'flexure' : fact.kind !== 'spring-named') && fact.into?.some(p => deflectionPattern(p) === name) ? { fact, name } : null;
};
const deflectionRule = (project: Project): ((m: string, c: string) => boolean) => (m, c) => !!deflectionMatch(project, m, c) || !!deflectionMatch(project, c, m);
const deflectionMaxRule = (project: Project, flexureOnly = false): ((m: string, c: string) => number | undefined) => (m, c) => {
  const bounds = ([[m, c], [c, m]] as const).flatMap(([a, b]) => {
    const hit = deflectionMatch(project, a, b, flexureOnly);
    const bound = hit ? deflectionMaxMm(hit.fact, hit.name) : undefined;
    return bound !== undefined ? [bound] : [];
  });
  return bounds.length ? Math.min(...bounds) : undefined;
};

interface Piece {
  op: Operation;
  movers: string[];
  phases: Phase[];
  relative?: true
}
interface SweepKey {
  key: string;
  order: string;
  ordered: string;
  bare: string;
  movers: string[];
  partners: string[]
}
const EMPTY_DISPLACED = new Map<string, Vec3>();
function specOf(project: Project, catalog: Catalog, piece: Piece, deadline?: number): SweepSpec {
  const op = piece.op;
  return {
    movers: piece.movers, present: op.present, displaced: op.displaced.length ? new Map(op.displaced) : EMPTY_DISPLACED, phases: piece.phases,
    hinge: op.hinge ? { axis: op.hinge.axis, origin: op.hinge.origin } : null,
    box: id => {
      const raw = catalogBox(catalog)(id);
      const rotation = op.rotations?.get(id);
      return raw && rotation ? turnedBox(raw, rotation.matrix) : raw;
    },
    ...(op.threadDriver ? { threadDriver: op.threadDriver } : {}), turnsInto: new Set(op.threadDriver ? [op.threadedOnto ?? ''] : op.screw || looseFastener(op.fastenerState) ? [...piece.movers.flatMap(p => threadPartners(project, p)), ...(op.threadedOnto ? [op.threadedOnto] : [])] : []), deflects: deflectionRule(project), flexureMaxMm: deflectionMaxRule(project, true), deflectionMaxMm: deflectionMaxRule(project),
    end: { offset: sub(op.end.offset, op.frame), angle: op.end.angle }, ...(deadline !== undefined ? { deadline } : {}),
  };
}

const relMatrix = (inv: Mat, world: Mat): string => mul(inv, world).slice(0, 3).map(row => row.map((x, j) => round(x, j === 3 ? 3 : 5)).join(',')).join(';');
function keyOf(project: Project, sm: SampleModel, catalog: Catalog, piece: Piece): SweepKey | null {
  const keys = proofScope.getStore()?.keys;
  if (!keys) return sweepKeyOf(project, sm, catalog, piece, specOf(project, catalog, piece));
  const bySample = keptIn(keptIn(keys, piece, () => new WeakMap()), catalog, () => new WeakMap());
  const known = bySample.get(sm);
  if (known && known.project === project) return known.key;
  const key = sweepKeyOf(project, sm, catalog, piece, specOf(project, catalog, piece));
  bySample.set(sm, { project, key });
  return key;
}

interface ProofScope {
  pieces: WeakMap<Operation, Piece[]>;
  keys: WeakMap<Piece, WeakMap<Catalog, WeakMap<SampleModel, { project: Project; key: SweepKey | null }>>>
  operations: WeakMap<Operation, KeptOperation>;
  boxes: WeakMap<readonly SolidRef[], Box>;
  turned: WeakMap<Box, WeakMap<Mat, Box>>
  answers: Map<string, StoredAnswer | null>;
  present: Map<string, boolean>
}
const proofScope = new AsyncLocalStorage<ProofScope>(), keptScopes = new WeakMap<object, ProofScope>();
const scratch = (): ProofScope => ({ pieces: new WeakMap(), keys: new WeakMap(), operations: new WeakMap(), boxes: new WeakMap(), turned: new WeakMap(), answers: new Map(), present: new Map() });
export const withProofScope = <T>(read: () => T, options: { fresh?: boolean } = {}): T => proofScope.getStore() && !options.fresh ? read() : proofScope.run(scratch(), read);
export const keptProofScope = <T>(owner: object, read: () => T): T => proofScope.run({ ...keptIn(keptScopes, owner, scratch), answers: new Map(), present: new Map() }, read);
const sweepsAny = (k: SweepKey): boolean => k.partners.length > 0;

function sweepKeyOf(project: Project, sm: SampleModel, catalog: Catalog, piece: Piece, spec: SweepSpec): SweepKey | null {
  const partners = new Set<string>();
  for (const ph of piece.phases) for (const [, c] of phasePairs(spec, ph)) partners.add(c);
  for (const [, c] of contactCandidates(spec)) partners.add(c);
  const first = catalog.solids.get(realOf(piece.movers[0] ?? ''))?.[0];
  if (!first) return null;
  const absent = absentParts(sm, catalog, piece, spec);
  if (absent.reachable.length) return null;
  const inv = invertRigid(first.world), desc = new Map<string, string>();
  const solids = (id: string, shift: Vec3): string | null => {
    const list = catalog.solids.get(realOf(id));
    if (!list?.length) return null;
    const T: Mat = [[1, 0, 0, shift[0]], [0, 1, 0, shift[1]], [0, 0, 1, shift[2]], [0, 0, 0, 1]];
    return list.map(s => `${s.hash}@${relMatrix(inv, mul(T, mul(piece.op.rotations?.get(id)?.matrix ?? IDENTITY, s.world)))}`).sort().join('+');
  };
  for (const id of [...piece.movers, ...partners]) {
    const d = solids(id, piece.movers.includes(id) ? ZERO3 : spec.displaced.get(id) ?? ZERO3);
    if (!d) return null;
    desc.set(id, d);
  }
  const order = (a: string, b: string): number => {
    const x = desc.get(a) ?? '';
    const y = desc.get(b) ?? '';
    return x < y ? -1 : x > y ? 1 : 0;
  };
  const movers = [...piece.movers].sort(order);
  const partnerList = [...partners].sort(order);
  const sweptOrder = JSON.stringify({ movers: piece.movers.map(id => movers.indexOf(id)), partners: spec.present.filter(id => partners.has(id)).map(id => partnerList.indexOf(id)) });
  const flags = partnerList.map(c => `${spec.turnsInto.has(c) ? 't' : ''}${movers.some(m => spec.deflects(m, c)) ? 'd' : ''}`);
  const dir = (v: Vec3): Vec3 => roundVec(transformDir(inv, v), 4), op = piece.op;
  const axis = op.threadAxis ?? (op.screw ? sm.sample.seat(op.movers[0] ?? '')?.fastener?.axis : undefined);
  const screwAxis = axis ? transformDir(op.rotations?.get(op.movers[0] ?? '')?.matrix ?? IDENTITY, axis) : null;
  const absentBoxes = absent.unreachable.map(id => {
    const b = sm.sample.seat(id)?.box as Box;
    return JSON.stringify([project.occ.get(id)?.geomId ?? id, roundVec(transformPoint(inv, b.min), 1), roundVec(transformPoint(inv, b.max), 1)]);
  }).sort();
  const hashOf = (marks: string[]): string => sha256(JSON.stringify({
    v: CHECKER_VERSION, movers: movers.map(id => desc.get(id)), partners: partnerList.map((id, i) => `${desc.get(id)}${marks[i]}`), fit: null,
    deflectionBounds: partnerList.map(c => movers.map(m => spec.deflects(m, c) ? (spec.deflectionMaxMm?.(m, c) ?? null) : null)),
    ...(piece.phases.some(ph => ph.permits.boundedFlexure) ? { flexureBounds: partnerList.map(c => movers.map(m => spec.flexureMaxMm?.(m, c) ?? null)) } : {}),
    ...(absentBoxes.length ? { absent: absentBoxes } : {}), ...(spec.threadDriver ? { threadDriver: movers.indexOf(spec.threadDriver) } : {}),
    phases: piece.phases.map(ph => [ph.kind, dir(ph.from.offset), round(ph.from.angle, 6), dir(ph.to.offset), round(ph.to.angle, 6), ph.permits.seat, ph.permits.deflection, ph.permits.thread, ph.weight, ph.screwIn ?? false, ...(ph.permits.boundedFlexure ? [true] : [])]),
    hinge: spec.hinge ? { axis: dir(spec.hinge.axis), origin: roundVec(transformPoint(inv, spec.hinge.origin), 3) } : null,
    screw: screwAxis ? dir(screwAxis) : null, end: spec.end ? [dir(spec.end.offset), round(spec.end.angle, 6)] : null,
  }));
  const key = hashOf(flags);
  return { key, order: sweptOrder, ordered: sha256(`${key}|${sweptOrder}`), bare: hashOf(flags.map(f => f.replace('d', ''))), movers, partners: partnerList };
}

const ABSENT_MARGIN_MM = 1;
function absentParts(sm: SampleModel, catalog: Catalog, piece: Piece, spec: SweepSpec): { reachable: string[]; unreachable: string[] } {
  const reachable: string[] = [];
  const unreachable: string[] = [];
  const moverBounds = new Map<string, { box: Box | undefined; phases: Map<Phase, Box> }>();
  for (const id of piece.op.present) {
    if (piece.movers.includes(id) || catalog.solids.get(realOf(id))?.length) continue;
    const seat = sm.sample.seat(id)?.box;
    if (!seat) {
      reachable.push(id);
      continue;
    }
    const raw = growBoxBy(seat, ABSENT_MARGIN_MM);
    const rotation = piece.op.rotations?.get(id);
    const stand = shiftBox(rotation ? transformedBox(raw, rotation.matrix) : raw, spec.displaced.get(id) ?? ZERO3);
    const meets = piece.movers.some(m => {
      const mover = keptIn(moverBounds, m, () => ({ box: spec.box(m) ?? sm.sample.seat(m)?.box, phases: new Map() }));
      const box = mover.box;
      return !box || piece.phases.some(ph => boxesOverlap(keptIn(mover.phases, ph, () => sweptBoxOver(box, spec.hinge, ph)), stand, BOX_MARGIN_MM));
    });
    (meets ? reachable : unreachable).push(id);
  }
  return { reachable, unreachable };
}

function piecesOf(op: Operation): Piece[] {
  const pieces = proofScope.getStore()?.pieces;
  const build = (): Piece[] => {
    const own = splitPieces(op, false);
    return own.length ? [...own, ...splitPieces(op, true)] : [];
  };
  return [...(pieces ? keptIn(pieces, op, build) : build())];
}
function splitPieces(op: Operation, concurrent: boolean): Piece[] {
  const phases = checkPhases(op);
  if (!phases.length) return [];
  const byPart = op.kind === 'unit' || looseFastener(op.fastenerState) || (op.kind === 'actuate' && !!op.hinge);
  const split = (one: Operation, along: Phase[], relative = false): Piece[] => (byPart ? op.movers.map(p => [p]) : [op.movers]).map(movers => ({ op: one, movers, phases: along, ...(relative ? { relative: true as const } : {}) }));
  if (!concurrent) return split(op, phases);
  return (op.concurrent ?? []).flatMap(c => split({ ...op, present: c.movers, displaced: c.displaced, ...(c.rotations ? { rotations: new Map([...(op.rotations ?? []), ...c.rotations]) } : {}) }, c.phases, true));
}

interface PieceResult {
  status: 'clear' | 'collision' | 'unchecked';
  proof: OpResult['proof'];
  probes: number;
  bounds?: number;
  findings: Finding[];
  seatPartners: OpResult['seatPartners'];
  deflectionExcused: string[];
  threadExcused: string[];
  reason?: string;
  reused?: boolean
}
const emptyPieceResult = (status: PieceResult['status'], proof: OpResult['proof'], reason?: string): PieceResult => ({ status, proof, probes: 0, findings: [], seatPartners: [], deflectionExcused: [], threadExcused: [], ...(reason ? { reason } : {}) });
const missingSolidsText = (project: Project, sm: SampleModel, catalog: Catalog, piece: Piece, spec: SweepSpec): string =>
  [...piece.movers.filter(id => !catalog.solids.get(realOf(id))?.length), ...absentParts(sm, catalog, piece, spec).reachable].slice(0, 3).map(id => `${nameOf(project, id)} (${catalog.missing.get(id) ?? 'not in the source'})`).join(', ');

const pieceResultFrom = (project: Project, phases: readonly Phase[], answer: SweepAnswer, reused: boolean): PieceResult => ({
  status: answer.status, proof: answer.proof, probes: answer.probes, ...(reused ? { reused: true } : { bounds: answer.bounds ?? 0 }),
  findings: nearestFirst(answer.findings).map(f => ({ mover: f.mover, moverPart: nameOf(project, f.mover), blocker: f.partner, blockerPart: nameOf(project, f.partner), phase: phases[f.phase]?.label ?? String(f.phase), atMm: f.at, ...(f.reason ? { reason: f.reason } : {}) })),
  seatPartners: answer.seat.map(([m, c]) => ({ mover: nameOf(project, m), partner: nameOf(project, c) })),
  deflectionExcused: answer.deflection.map(([m, c]) => `${nameOf(project, m)} x ${nameOf(project, c)}`),
  threadExcused: answer.thread.map(([, c]) => nameOf(project, c)),
  ...(answer.reason ? { reason: answer.reason.replace(/\bocc_[0-9a-f]+\b/g, occ => `${nameOf(project, occ)} (${occ})`) } : {}),
});

function fromStored(project: Project, k: { movers: string[]; partners: string[] }, a: StoredAnswer, phases: Phase[]): PieceResult {
  const m = (i: number): string => k.movers[i] ?? '?';
  const p = (i: number): string => k.partners[i] ?? '?';
  const pairs = (list: { m: number; p: number }[]): [string, string][] => list.map(x => [m(x.m), p(x.p)]);
  return pieceResultFrom(project, phases, { status: a.status, proof: sweepProof(), probes: a.probes, findings: a.findings.map(f => ({ mover: m(f.m), partner: p(f.p), phase: f.phase, at: f.at, ...(f.reason ? { reason: f.reason } : {}) })), seat: pairs(a.seat), deflection: pairs(a.deflection), thread: pairs(a.thread) }, true);
}

function keptAnswer(dataset: string, k: Pick<SweepKey, 'key' | 'order' | 'ordered' | 'bare'>, read: Kept['read'] = key => readAnswer(dataset, key)): StoredAnswer | null {
  const usable = (a: StoredAnswer | null): a is StoredAnswer => !!a && !a.findings.some(f => f.reason?.includes('intended fit refused'));
  const own = read(k.key);
  if (usable(own) && (own.status === 'clear' || own.order === k.order)) return own;
  const ordered = read(k.ordered);
  if (usable(ordered) && ordered.order === k.order) return ordered;
  const bare = k.bare !== k.key ? read(k.bare) : null;
  return bare && bare.status === 'clear' && !bare.deflection.length ? bare : null;
}

interface Kept { read: (key: string) => StoredAnswer | null; write: (key: string, answer: StoredAnswer) => void }
function keptOf(dataset: string, force = false): Kept {
  const own = force ? new Map<string, StoredAnswer>() : null;
  return {
    read: key => own ? own.get(key) ?? null : readAnswer(dataset, key), write: (key, answer) => {
      writeAnswer(dataset, key, answer);
      own?.set(key, answer);
    }
  };
}

const SEATED_STARTS: ReadonlySet<Operation['kind']> = new Set(['actuate', 'unscrew', 'retighten', 'leave', 'push']);
function startSpecOf(sm: SampleModel, piece: Piece, spec: SweepSpec): StartSpec | null {
  const op = piece.op;
  if (piece.relative || op.copy || SEATED_STARTS.has(op.kind) || !piece.phases.length) return null;
  const from: Pose = { offset: sub(op.start.offset, op.frame), angle: op.start.angle };
  const here = (p: Pose): boolean => len(sub(p.offset, from.offset)) < 1e-6 && Math.abs(Math.sin((p.angle - from.angle) / 2)) < 1e-9;
  const n = piece.phases.length - 1;
  const last = piece.phases[n] as Phase;
  const first = piece.phases[0] as Phase;
  const at = here(last.to) ? { phase: n, ph: last, out: sub(last.to.offset, last.from.offset), end: true } : here(first.from) ? { phase: 0, ph: first, out: sub(first.from.offset, first.to.offset), end: false } : null;
  if (!at) return null;
  const leg = len(at.out);
  const along = at.ph.kind === 'line' && leg > 1e-9 ? scale(at.out, 1 / leg) : null;
  const span = at.ph.kind === 'line' ? leg : Math.abs(at.ph.to.angle - at.ph.from.angle) * 180 / Math.PI;
  let lengthMm: number | null = null;
  const m = piece.movers.length === 1 ? piece.movers[0] as string : null;
  const fastener = m ? sm.sample.seat(m)?.fastener : null;
  const box = m ? spec.box(m) : undefined;
  if (along && fastener && box && Math.abs(dot(unit(transformDir(op.rotations?.get(m as string)?.matrix ?? IDENTITY, fastener.axis)), along)) > 0.99) lengthMm = boxExtentAlong(box, along);
  return { pose: from, phase: at.phase, at: round(at.end ? span : 0, 2), along, approachMm: at.ph.kind === 'line' ? leg : 0, lengthMm };
}

interface StartStored extends StoredAnswer { inside: { m: number; p: number; mm: number | null }[] }
function startPlan(sm: SampleModel, piece: Piece, spec: SweepSpec, k: SweepKey, answer: StoredAnswer): { start: StartSpec; pairs: [string, string][]; key: string } | null {
  const start = startSpecOf(sm, piece, spec);
  if (!start) return null;
  const skip = new Set(piece.op.kind === 'stack' && piece.op.stack ? [piece.op.stack.screw] : []);
  const found = new Set(answer.findings.map(f => pairKey(k.movers[f.m] ?? '', k.partners[f.p] ?? '')));
  const pairs = startPairs(spec, start, skip).filter(pr => !found.has(pairKey(...pr)) && k.movers.includes(pr[0]) && k.partners.includes(pr[1]));
  if (!pairs.length) return null;
  const index = pairs.map(([m, c]) => [k.movers.indexOf(m), k.partners.indexOf(c)]).sort((a, b) => (a[0] as number) - (b[0] as number) || (a[1] as number) - (b[1] as number));
  return { start, pairs, key: sha256(JSON.stringify({ v: START_CHECK, sweep: answer.status === 'clear' ? k.key : k.ordered, pairs: index, length: start.lengthMm === null ? null : round(start.lengthMm, 3) })) };
}
const startKept = (k: SweepKey, kept: StartStored): StartAnswer => ({ status: kept.inside.length ? 'collision' : 'clear', inside: kept.inside.map(r => ({ mover: k.movers[r.m] ?? '?', partner: k.partners[r.p] ?? '?', mm: r.mm })), looks: kept.probes });
const startFindings = (project: Project, piece: Piece, start: StartSpec, s: StartAnswer): Finding[] => {
  const name = (id: string): string => nameOf(project, id);
  return s.inside.map(r => ({ mover: r.mover, moverPart: name(r.mover), blocker: r.partner, blockerPart: name(r.partner), phase: piece.phases[start.phase]?.label ?? String(start.phase), atMm: start.at, reason: startReason(start, s.inside.filter(x => x.mover === r.mover), name) }));
};

function withMoverSession<T>(project: Project, sm: SampleModel, catalog: Catalog, spec: SweepSpec, piece: Piece, involved: ReadonlySet<string>, requestDeadline: number, run: (g: BuildGeometry, mover: GeometryMover) => Promise<T>, onError: (reason: string) => NoInfer<T>): Promise<T> {
  return withGeometry(project, sm.sample, catalog, async scene => {
    const { g } = scene;
    const mover = scene.mover(spec.hinge, piece.op.rotations, involved);
    await ensureMeshes(project, sm.sample, g, involved, remainingMs(requestDeadline));
    try { return await run(g, mover); }
    catch (error) {
      invalidateDesign();
      if (error instanceof GeometryUnavailable) throw error;
      return onError(errMsg(error));
    }
    finally { if (mover.alive) { try { await mover.reset(requestDeadline); } catch { invalidateDesign(); } } }
  }, requestDeadline);
}

async function startCheck(project: Project, sm: SampleModel, catalog: Catalog, piece: Piece, spec: SweepSpec, k: SweepKey, answer: StoredAnswer, requestDeadline: number, answers: Kept): Promise<{ start: StartSpec; answer: StartAnswer; fresh: boolean } | null> {
  const plan = startPlan(sm, piece, spec, k, answer);
  if (!plan) return null;
  const kept = answers.read(plan.key) as StartStored | null;
  if (kept?.inside) return { start: plan.start, answer: startKept(k, kept), fresh: false };
  const involved = new Set([...piece.movers, ...plan.pairs.map(([, c]) => c)]);
  const measured = await withMoverSession<StartAnswer>(project, sm, catalog, spec, piece, involved, requestDeadline, (g, mover) => {
    const { bound, common } = meshProbe(project, sm, g, poses => mover.sourcePoses(poses), requestDeadline);
    return startInside(spec, plan.start, plan.pairs, { measure: () => Promise.reject(new GeometryUnavailable('a start is judged by bounds and common solids, never an exact distance')), bound, common });
  }, reason => ({ status: 'unchecked', inside: [], looks: 0, reason }));
  if (measured.status !== 'unchecked') answers.write(plan.key, { status: measured.status === 'collision' ? 'collision' : 'clear', probes: measured.looks, findings: [], seat: [], deflection: [], thread: [], excusedNames: [], inside: measured.inside.map(r => ({ m: k.movers.indexOf(r.mover), p: k.partners.indexOf(r.partner), mm: r.mm })) } as StartStored);
  return { start: plan.start, answer: measured, fresh: true };
}

async function withStart(project: Project, sm: SampleModel, catalog: Catalog, piece: Piece, spec: SweepSpec, k: SweepKey, result: PieceResult, answer: StoredAnswer, requestDeadline: number, answers: Kept): Promise<PieceResult> {
  const checked = await startCheck(project, sm, catalog, piece, spec, k, answer, requestDeadline, answers);
  if (!checked) return result;
  const s = checked.answer, fresh = checked.fresh ? { reused: false } : {};
  if (s.status === 'unchecked') return result.status === 'collision' ? { ...result, ...fresh } : { ...result, ...fresh, status: 'unchecked', reason: [result.reason, `where it starts: ${s.reason ?? 'not judged'}`].filter(Boolean).join(' | ') };
  return s.inside.length ? { ...result, ...fresh, status: 'collision', findings: nearestFirstMm([...result.findings, ...startFindings(project, piece, checked.start, s)], piece.phases) } : { ...result, ...fresh };
}
const nearestFirstMm = (findings: Finding[], phases: readonly Phase[]): Finding[] => {
  const at = (label: string): number => {
    const i = phases.findIndex(ph => ph.label === label);
    return i < 0 ? phases.length : i;
  };
  return [...findings].sort((a, b) => at(a.phase) - at(b.phase) || a.atMm - b.atMm);
};

async function runPiece(project: Project, sm: SampleModel, catalog: Catalog, piece: Piece, deadline: number, requestDeadline = deadline, answers = keptOf(project.dataset)): Promise<PieceResult> {
  const spec = specOf(project, catalog, piece, deadline);
  const k = keyOf(project, sm, catalog, piece);
  if (!k) return emptyPieceResult('unchecked', 'none', `no CAD solid for ${missingSolidsText(project, sm, catalog, piece, spec)}, which the motion can reach: never left out of the sweep`);
  const started = (result: PieceResult, answer: StoredAnswer | null): Promise<PieceResult> => answer ? withStart(project, sm, catalog, piece, spec, k, result, answer, requestDeadline, answers) : Promise.resolve(result);
  const keptNow = (): StoredAnswer | null => keptAnswer(project.dataset, k, answers.read);
  const known = keptNow();
  if (known) return started(fromStored(project, k, known, piece.phases), known);
  if (!sweepsAny(k)) return emptyPieceResult('clear', 'boxes');
  const involved = new Set([...piece.movers, ...k.partners]);
  const missing = [...involved].filter(id => !catalog.solids.has(realOf(id)));
  if (missing.length) return emptyPieceResult('unchecked', 'none', `no CAD solid for ${missing.slice(0, 3).map(id => nameOf(project, id)).join(', ')}`);
  for (let running = sweeping.get(sweepKey(project, k.key)); running; running = sweeping.get(sweepKey(project, k.key))) {
    const waiting = laneNow.getStore();
    if (waiting && taskLanes.get(waiting.id)) {
      working(waiting.id, -1);
      try {
        await running;
      } finally {
        working(waiting.id, 1);
      }
    }
    else await running;
    const store = proofScope.getStore();
    if (store) for (const key of [k.key, k.ordered, k.bare]) {
      const file = answerFile(project.dataset, key);
      store.answers.delete(file);
      store.present.delete(file);
    }
    const kept = keptNow();
    if (kept) return started(fromStored(project, k, kept, piece.phases), kept);
  }
  let settle = (): void => {}, swept: PieceResult;
  sweeping.set(sweepKey(project, k.key), new Promise<void>(resolve => { settle = resolve; }));
  try { swept = await sweepPiece(project, sm, catalog, piece, spec, k, involved, requestDeadline, answers); }
  finally {
    sweeping.delete(sweepKey(project, k.key));
    settle();
  }
  return started(swept, swept.status === 'unchecked' ? null : keptNow());
}

const sweeping = new Map<string, Promise<void>>();
const sweepKey = (project: Project, key: string): string => `${project.dataset}|${key}`;
const laneNow = new AsyncLocalStorage<GeometryLane>();
const sweepingLanes = new Set<number>();
const claimedLanes = new Set<number>();
const taskLanes = new Map<number, number>();
const working = (id: number, by: number): void => { taskLanes.set(id, (taskLanes.get(id) ?? 0) + by); };
const spareLanes = (here: GeometryLane): GeometryLane[] => lanesFor(laneCount()).filter(lane => lane.id !== here.id && !(taskLanes.get(lane.id) ?? 0) && !sweepingLanes.has(lane.id) && !claimedLanes.has(lane.id));

interface OpenJoin { left: () => number; run: () => Promise<void>; helping: Promise<void>[] }
const openJoins = new Set<OpenJoin>();
async function helpJoins(lane: GeometryLane): Promise<void> {
  for (; ;) {
    let best: OpenJoin | null = null;
    for (const j of openJoins) if (j.left() > 0 && (!best || j.left() > best.left())) best = j;
    if (!best) return;
    claimedLanes.add(lane.id);
    const running = best.run();
    best.helping.push(running.catch(() => undefined));
    try { await running; } finally { claimedLanes.delete(lane.id); }
  }
}

const unanswered = new Set<Promise<unknown>>();
const unread = (work: Promise<unknown>): void => {
  const settled = work.then(() => undefined, () => undefined);
  unanswered.add(settled);
  void settled.then(() => unanswered.delete(settled));
};
const byPair = <T>(pairs: [string, string][], answer: T[]): Map<string, T> => new Map(pairs.map((pr, i) => [pairKey(...pr), answer[i] as T]));
function meshProbe(project: Project, sm: SampleModel, g: BuildGeometry, sourcePoses: (poses: Map<string, Pose>) => Record<string, number[]>, requestDeadline: number, run: <T>(work: () => Promise<T>) => Promise<T> = work => work()): Required<Pick<Probe, 'bound' | 'depth' | 'common'>> {
  const timeout = (): number => remainingMs(requestDeadline, 600000);
  return {
    bound: async (poses, pairs, within, decide) => byPair(pairs, await run(() => distanceBounds(project, sm.sample, g, pairs, sourcePoses(poses), BOUND_CAP_MM, timeout(), within, decide))),
    depth: async (poses, pairs) => byPair(pairs, (await run(() => distanceDepth(project, sm.sample, g, pairs, sourcePoses(poses), timeout()))).map(v => v ?? -1)),
    common: async (poses, pairs) => byPair(pairs, (await run(() => distanceCommon(project, sm.sample, g, pairs, sourcePoses(poses), timeout()))).map(v => v ?? { volume: -1, small: -1 })),
  };
}
function laneProbe(project: Project, sm: SampleModel, g: BuildGeometry, lane: GeometryLane, involved: ReadonlySet<string>, sourcePoses: (poses: Map<string, Pose>) => Record<string, number[]>, requestDeadline: number): Probe {
  const own: BuildGeometry = { ...g, meshed: new Set(), meshGen: -1 };
  const there = <T>(work: () => Promise<T>): Promise<T> => inLane(lane, work);
  return {
    measure: () => Promise.reject(new GeometryUnavailable('an exact distance is measured in the sweep\'s own session')), warm: () => {
      unread(there(() => ensureMeshes(project, sm.sample, own, involved, remainingMs(requestDeadline, 600000))));
    }, ...meshProbe(project, sm, own, sourcePoses, requestDeadline, there)
  };
}

async function sweepPiece(project: Project, sm: SampleModel, catalog: Catalog, piece: Piece, spec: SweepSpec, k: NonNullable<ReturnType<typeof keyOf>>, involved: Set<string>, requestDeadline: number, answers: Kept): Promise<PieceResult> {
  const here = laneNow.getStore()?.id;
  if (here !== undefined) sweepingLanes.add(here);
  try {
    const answer = await withMoverSession<SweepAnswer>(project, sm, catalog, spec, piece, involved, requestDeadline, (g, mover) => {
      const remote = new Map<GeometryLane, Probe>();
      const sourcePoses = (poses: Map<string, Pose>): Record<string, number[]> => mover.sourcePoses(poses);
      const probe: Probe = {
        others: () => {
          const cur = laneNow.getStore();
          return cur ? spareLanes(cur).map(lane => keptIn(remote, lane, () => laneProbe(project, sm, g, lane, involved, sourcePoses, requestDeadline))) : [];
        },
        measure: (poses, pairs) => mover.measure(poses, pairs, requestDeadline),
        advance: async (from, to, pairs, starts, continues, turn) => {
          const inSource = turn ? { axis: toSource(g, turn.axis), center: pointToSource(g, turn.origin), angle: turn.angle, travel: toSource(g, turn.travel) } : undefined;
          const ans = await distanceAdvance(project, sm.sample, g, pairs, starts, continues, mover.sourcePoses(from), mover.sourcePoses(to), TOUCH_MM, BOUND_CAP_MM, inSource, remainingMs(requestDeadline, 600000));
          return { events: byPair(pairs, ans.events), calls: ans.calls };
        },
        ...meshProbe(project, sm, g, sourcePoses, requestDeadline),
      };
      for (const other of probe.others?.() ?? []) other.warm?.();
      return sweepWith(spec, probe);
    }, reason => ({ status: 'unchecked', proof: sweepProof(), probes: 0, findings: [], seat: [], deflection: [], thread: [], reason }));
    if (answer.status !== 'unchecked') {
      const toIdx = (list: [string, string][]) => list.map(([m, c]) => ({ m: k.movers.indexOf(m), p: k.partners.indexOf(c) }));
      const stored: StoredAnswer = {
        status: answer.status, probes: answer.probes,
        findings: answer.findings.map(f => ({ m: k.movers.indexOf(f.mover), p: k.partners.indexOf(f.partner), phase: f.phase, at: f.at, ...(f.reason ? { reason: f.reason } : {}) })),
        seat: toIdx(answer.seat), deflection: toIdx(answer.deflection), thread: toIdx(answer.thread),
        excusedNames: answer.deflection.map(([m, c]) => `${nameOf(project, m)} x ${nameOf(project, c)}`),
      };
      answers.write(k.key, stored.status === 'clear' ? stored : { ...stored, order: k.order });
      if (stored.status !== 'clear') answers.write(k.ordered, { ...stored, order: k.order });
      if (stored.status === 'clear' && !stored.deflection.length && k.bare !== k.key) answers.write(k.bare, stored);
    }
    return pieceResultFrom(project, piece.phases, answer, false);
  } finally { if (here !== undefined) sweepingLanes.delete(here); }
}

const nearestFirst = <T extends { phase: number; at: number }>(findings: readonly T[]): T[] => [...findings].sort((a, b) => a.phase - b.phase || a.at - b.at);

function merge(head: Pick<OpResult, 'instance' | 'input' | 'order' | 'parts' | 'kind'>, pieces: PieceResult[], phases: readonly Phase[] = []): OpResult {
  const swept = pieces.filter(p => isSwept(p.proof));
  const reasons = [...new Set(pieces.map(p => p.reason).filter((r): r is string => !!r))];
  const threads = [...new Set(pieces.flatMap(p => p.threadExcused))];
  return {
    ...head, status: rollupStatus(pieces), proof: swept.length ? (swept[0] as PieceResult).proof : pieces.some(p => p.proof === 'boxes') ? 'boxes' : 'none',
    findings: nearestFirstMm(pieces.flatMap(p => p.findings), phases), seatPartners: pieces.flatMap(p => p.seatPartners), deflectionExcused: [...new Set(pieces.flatMap(p => p.deflectionExcused))],
    ...(threads.length ? { threadExcused: threads } : {}), probes: pieces.reduce((n, p) => n + p.probes, 0), boundProbes: pieces.reduce((n, p) => n + (p.bounds ?? 0), 0),
    ...(reasons.length ? { reason: reasons.slice(0, 3).join(' | ') } : {}), ...(swept.length && swept.every(p => p.reused) ? { reused: true } : {}),
    ...(pieces.length > 1 ? { unitParts: { total: pieces.length, swept: swept.filter(p => !p.reused).length, reused: swept.filter(p => p.reused).length, clearByBoxes: pieces.filter(p => p.proof === 'boxes').length } } : {}),
  };
}

const headOf = (project: Project, op: Operation): Pick<OpResult, 'instance' | 'input' | 'order' | 'parts' | 'kind'> => ({ instance: op.instance, input: op.input, order: op.order, parts: partsText(project, op.movers), kind: op.kind });

async function checkOne(project: Project, sm: SampleModel, catalog: Catalog, joinId: string, deadlineOf: () => number, requestDeadline: number, answers: Kept): Promise<{ status: JoinSampleResult['status']; arrivals: OpResult[] }> {
  const arrivals: OpResult[] = [];
  const work = guidedWork(sm, joinId).filter(w => w.pieces.length);
  const jobs = work.flatMap((w, at) => w.pieces.map(piece => ({ at, piece })));
  const done: ({ ok: PieceResult } | { error: unknown })[] = [];
  const here = laneNow.getStore();
  const lanes = here ? [here, ...spareLanes(here).slice(0, Math.max(0, jobs.length - 1))] : [];
  for (const lane of lanes.slice(1)) claimedLanes.add(lane.id);
  let next = 0;
  const runJob = async (): Promise<void> => {
    while (next < jobs.length) {
      const i = next++, job = jobs[i] as (typeof jobs)[number];
      if (jobs.slice(0, i).some((other, j) => other.at === job.at && done[j] && 'error' in (done[j] as object))) {
        done[i] = { error: null };
        continue;
      }
      try {
        done[i] = { ok: await runPiece(project, sm, catalog, job.piece, deadlineOf(), requestDeadline, answers) };
      } catch (error) {
        done[i] = { error };
      }
    }
  };
  const open: OpenJoin = { left: () => jobs.length - next, run: runJob, helping: [] };
  openJoins.add(open);
  try {
    if (lanes.length > 1) await Promise.all(lanes.map((lane, i) => i === 0 ? runJob() : inLane(lane, () => laneNow.run(lane, runJob))));
    else await runJob();
  } finally {
    openJoins.delete(open);
    for (const lane of lanes.slice(1)) claimedLanes.delete(lane.id);
  }
  await Promise.all(open.helping);
  for (const [at, { op, pieces }] of work.entries()) {
    const head = headOf(project, op);
    const mine = jobs.map((job, i) => ({ job, result: done[i] })).filter(x => x.job.at === at);
    const failed = mine.find(x => x.result && 'error' in x.result && x.result.error !== null);
    arrivals.push(failed ? { ...head, status: 'unchecked', proof: 'none', findings: [], seatPartners: [], deflectionExcused: [], probes: 0, reason: errMsg((failed.result as { error: unknown }).error) } : merge(head, mine.map(x => (x.result as { ok: PieceResult }).ok), pieces[0]?.phases ?? []));
  }
  return { status: rollupStatus(arrivals), arrivals };
}

export function familyCheck(project: Project, model: GraphModel, family: string): SampleModel | null {
  const sample = project.checkSamples.get(family);
  return (sample ? modelsAt(model.samples, [sample])[0] : undefined) ?? model.samples.find(m => m.sample.family === family) ?? null;
}

function joinAnswered(project: Project, sm: SampleModel, catalog: Catalog, joinId: string): boolean {
  for (const piece of guidedPieces(sm, joinId)) {
    const k = keyOf(project, sm, catalog, piece);
    if (!k) return false;
    if (!sweepsAny(k)) continue;
    const a = keptAnswer(project.dataset, k) ?? readAnswer(project.dataset, k.ordered);
    if (!a) return false;
    const plan = startPlan(sm, piece, specOf(project, catalog, piece), k, a);
    if (plan && !hasAnswer(project.dataset, plan.key)) return false;
  }
  return true;
}

const guidedWork = (sm: SampleModel, joinId: string): { op: Operation; pieces: Piece[] }[] => playedOperations(sm, joinId).map(op => ({ op, pieces: piecesOf(op) }));
const guidedPieces = (sm: SampleModel, joinId: string): Piece[] => guidedWork(sm, joinId).flatMap(w => w.pieces);
const movingJoins = (model: GraphModel, sm: SampleModel): string[] => model.walk.filter(id => guidedPieces(sm, id).length);

const cardinalCache = new WeakMap<FrameRotation, boolean>();
const cardinalWorkingRotation = (r: FrameRotation): boolean => keptIn(cardinalCache, r, () => {
  for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) {
    const a = Math.abs((r.matrix[i] as number[])[j] as number);
    if (a >= 1e-8 && Math.abs(a - 1) >= 1e-8) return false;
  }
  return true;
});
const workingBoxKey = (p: string, r: FrameRotation): string => p + '|' + JSON.stringify(r.matrix.map(row => row.map(x => round(x, 6))));
async function readWorkingBoxes(project: Project, sm: SampleModel, catalog: Catalog, deadline?: number, readOne?: (part: string, rotation: FrameRotation) => Promise<Box | undefined>): Promise<void> {
  const needed = new Map<string, [string, FrameRotation]>();
  for (const snapshots of [sm.rotationsBefore, sm.rotationsAfter]) for (const rotations of snapshots?.values() ?? []) for (const [p, r] of rotations) {
    const key = workingBoxKey(p, r);
    if (!cardinalWorkingRotation(r) && catalog.solids.has(realOf(p)) && !catalog.workingBoxes?.has(key)) needed.set(key, [p, r]);
  }
  if (!needed.size) return;
  const read = async (one: (part: string, rotation: FrameRotation) => Promise<Box | undefined>): Promise<void> => {
    catalog.workingBoxes ??= new Map();
    for (const [key, [p, r]] of needed) {
      const box = await one(p, r);
      if (box) catalog.workingBoxes.set(key, box);
    }
  };
  if (readOne) return read(readOne);
  await withGeometry(project, sm.sample, catalog, ({ g }) => read(async (p, r) => (await placementBounds(project, sm.sample, g, createMover(g, null, new Map([[p, r]])).sourcePoses(new Map()), deadline === undefined ? undefined : deadline - performance.now())).get(p)), deadline);
}
function turnedSeatBox(sm: SampleModel, catalog: Catalog, p: string, rotation: FrameRotation | undefined): Box | null {
  const raw = sm.sample.seat(p)?.box ?? solidBox(catalog.solids.get(realOf(p)));
  if (!raw || !rotation) return raw ?? null;
  return (catalog.workingBoxes?.size ? catalog.workingBoxes.get(workingBoxKey(p, rotation)) : undefined) ?? (cardinalWorkingRotation(rotation) ? turnedBox(raw, rotation.matrix) : null);
}
function seatedPlane(sm: SampleModel, catalog: Catalog, inst: Instance, parts: readonly string[], rotations: ReadonlyMap<string, FrameRotation> | undefined, face: GizmoFace, rotOf?: (p: string) => FrameRotation | undefined): { plane?: BenchPlane; unread: string[] } {
  const frame = sm.frames.get(inst.id);
  if (frame?.kind !== 'bench') return { unread: [] };
  const unread: string[] = [];
  const [ox, oy, oz] = frame.offset;
  const getRot = rotOf ?? (rotations?.size ? (p: string) => rotations.get(p) : undefined);
  let has = false;
  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;
  for (let i = 0; i < parts.length; i++) {
    const p = parts[i] as string, box = turnedSeatBox(sm, catalog, p, getRot?.(p));
    if (!box) {
      unread.push(p);
      continue;
    }
    has = true;
    const x0 = box.min[0] + ox;
    const y0 = box.min[1] + oy;
    const z0 = box.min[2] + oz;
    const x1 = box.max[0] + ox;
    const y1 = box.max[1] + oy;
    const z1 = box.max[2] + oz;
    if (x0 < minX) minX = x0;
    if (y0 < minY) minY = y0;
    if (z0 < minZ) minZ = z0;
    if (x1 > maxX) maxX = x1;
    if (y1 > maxY) maxY = y1;
    if (z1 > maxZ) maxZ = z1;
  }
  if (unread.length) return { unread };
  const plane = benchPlane(sm, inst, face, has ? { min: [minX, minY, minZ], max: [maxX, maxY, maxZ] } : undefined);
  return plane ? { plane, unread } : { unread };
}

interface BenchCrossing {
  op: Operation;
  mover: string;
  face: GizmoFace;
  phase: number;
  at: number;
  depth: number;
  startDepth?: number
}

function turnReach(base: Box, hinge: HingeFrame, d: Vec3, from: number, to: number): number {
  const lo = Math.min(from, to);
  const hi = Math.max(from, to);
  const dk = dot(d, hinge.axis);
  let reach = -Infinity;
  for (const corner of boxCorners(base)) {
    const v = sub(corner, hinge.origin);
    const kv = dot(hinge.axis, v);
    const c = dot(d, hinge.origin) + dk * kv;
    const a = dot(d, v) - dk * kv;
    const b = dot(d, cross(hinge.axis, v));
    reach = Math.max(reach, c + a * Math.cos(lo) + b * Math.sin(lo), c + a * Math.cos(hi) + b * Math.sin(hi));
    const peak = Math.atan2(b, a);
    const at = peak + 2 * Math.PI * Math.ceil((lo - peak) / (2 * Math.PI));
    if (at <= hi) reach = Math.max(reach, c + Math.hypot(a, b));
  }
  return reach;
}

function benchOpCrossings(sm: SampleModel, catalog: Catalog, op: Operation, phases: readonly Phase[], seated: ReturnType<typeof seatedPlane>, onCrossing: (c: Omit<BenchCrossing, 'op'>) => void, onOpen: () => { unread: string[]; turning: string[] }): void {
  if (!seated.plane) {
    if (seated.unread.length) onOpen().unread.push(...seated.unread);
    return;
  }
  const plane = seated.plane;
  const hinge = op.hinge ? { axis: op.hinge.axis, origin: op.hinge.origin } : null;
  const turned = (angle: number): boolean => !!hinge && Math.abs(angle) > 1e-9;
  const startPose: Pose = { offset: sub(op.start.offset, op.frame), angle: op.start.angle };
  for (const mover of op.movers) {
    const box = turnedSeatBox(sm, catalog, mover, op.rotations?.get(mover));
    if (!box) {
      onOpen().unread.push(mover);
      continue;
    }
    const gap = (pose: Pose): number => planeGap(plane, shiftBox(box, pose.offset), op.frame);
    const bound = (a: Pose, b: Pose): number => turnReach(box, hinge as HingeFrame, plane.outward, a.angle, b.angle) + Math.max(dot(a.offset, plane.outward), dot(b.offset, plane.outward)) + dot(op.frame, plane.outward) - plane.extent;
    let turning = false, startGap = -Infinity;
    if (!turned(startPose.angle)) startGap = gap(startPose);
    else if (bound(startPose, startPose) > SUPPORT_MM) turning = true;
    let deepest = startGap, first: { phase: number; at: number } | undefined;
    phases.forEach((ph, k) => {
      if (turned(ph.from.angle) || turned(ph.to.angle)) {
        if (bound(ph.from, ph.to) > SUPPORT_MM) turning = true;
        return;
      }
      const a = gap(ph.from), b = gap(ph.to);
      deepest = Math.max(deepest, a, b);
      if (!first && Math.max(a, b) > SUPPORT_MM) first = { phase: k, at: (a > SUPPORT_MM ? 0 : (SUPPORT_MM - a) / (b - a)) * len(sub(ph.to.offset, ph.from.offset)) };
    });
    if (turning) onOpen().turning.push(mover);
    if (!first && startGap > SUPPORT_MM) {
      const k = Math.max(0, phases.length - 1);
      const ph = phases[k];
      first = { phase: k, at: ph ? len(sub(ph.to.offset, ph.from.offset)) : 0 };
    }
    if (first) onCrossing({ mover, face: plane.face, phase: first.phase, at: round(first.at, 2), depth: round(deepest, 2), ...(startGap > SUPPORT_MM ? { startDepth: round(startGap, 2) } : {}) });
  }
}

function benchCrossings(sm: SampleModel, catalog: Catalog, id: string, face: GizmoFace | undefined, rotOf?: (p: string) => FrameRotation | undefined): { crossings: BenchCrossing[]; undecided: Map<Operation, { unread: string[]; turning: string[] }> } {
  const crossings: BenchCrossing[] = [];
  const undecided = new Map<Operation, { unread: string[]; turning: string[] }>();
  const node = sm.nodes.get(id);
  if (!node?.exists || !node.instances.some(i => sm.frames?.get(i.id)?.kind === 'bench')) return { crossings, undecided };
  const planes = new Map<Instance, ReturnType<typeof seatedPlane>>();
  for (const op of playedOperations(sm, id)) {
    const inst = node.instances.find(i => i.id === op.instance);
    if (!inst || sm.frames?.get(inst.id)?.kind !== 'bench') continue;
    const seated = keptIn(planes, inst, () => seatedPlane(sm, catalog, inst, inst.partsAfter, sm.rotationsAfter?.get(id), face ?? 'BOTTOM', rotOf));
    benchOpCrossings(sm, catalog, op, checkPhases(op), seated, c => crossings.push({ op, ...c }), () => keptIn(undecided, op, () => ({ unread: [], turning: [] })));
  }
  return { crossings, undecided };
}

const benchName = (face: GizmoFace): string => `the ${face} bench plane`;
const benchFinding = (project: Project, c: BenchCrossing, phases: readonly Phase[]): Finding => ({
  mover: c.mover, moverPart: nameOf(project, c.mover), blocker: `bench:${c.face}`, blockerPart: benchName(c.face), phase: phases[c.phase]?.label ?? String(c.phase), atMm: c.at,
  reason: `${c.depth} mm through ${benchName(c.face)}${c.startDepth !== undefined ? ' from where the step starts' : ''}`,
});
const benchUndecided = (project: Project, open: { unread: string[]; turning: string[] }[]): string => {
  const unread = [...new Set(open.flatMap(o => o.unread))];
  const turning = [...new Set(open.flatMap(o => o.turning))];
  return [...(unread.length ? [`The bench plane check needs the read turned bounds of ${partsText(project, unread).slice(0, 200)}`] : []),
  ...(turning.length ? [`The bench plane check cannot prove ${partsText(project, turning).slice(0, 200)} clear of the bench plane while turned`] : [])].join('; ');
};

export function geometryStatus(project: Project, model: GraphModel, joins: string[]): Promise<Json> {
  const stale: string[] = [];
  const unknown = new Map<string, string>();
  const answers = new Map<string, StoredAnswer | null>();
  const present = new Map<string, boolean>();
  let fresh = 0;
  for (const family of [...new Set(model.samples.map(m => m.sample.family))]) {
    const sm = familyCheck(project, model, family);
    if (!sm) continue;
    const catalog = knownCatalog(project, geometrySample(sm));
    if (!catalog) {
      unknown.set(familyLabel(family), `${sm.sample.label}: its CAD solids have not been read yet (a check reads them)`);
      continue;
    }
    proofScope.run({ ...scratch(), answers, present }, () => {
      for (const id of joins) if (guidedPieces(sm, id).length) {
        if (joinAnswered(project, sm, catalog, id)) fresh++;
        else stale.push(`${id} for ${familyLabel(family)}`);
      }
    });
  }
  return Promise.resolve({ cached: fresh, stale: stale.length, staleChecks: stale.slice(0, 50), ...(unknown.size ? { unknown: Object.fromEntries(unknown) } : {}) });
}

export const cachedAnswers = (dataset: string): { arrivals: { deflectionExcused: string[] }[] }[] =>
  allAnswers(dataset).map(a => ({ arrivals: [{ deflectionExcused: a.excusedNames ?? [] }] }));

interface ProgressFields {
  join: string;
  family: string;
  ms: number;
  done: number;
  total: number;
  cached: boolean
}
export type CheckProgress = ProgressFields & (
  { phase?: 'join'; status: JoinSampleResult['status'] } |
  { phase: 'catalog'; status: 'loading' | 'ready' | 'unchecked'; catalogDone: number; catalogTotal: number }
);

const geometrySamples = new WeakMap<SampleModel, SampleModel['sample']>();
export function geometrySample(sm: SampleModel): SampleModel['sample'] {
  if (!sm.sample.narration?.size) return sm.sample;
  return keptIn(geometrySamples, sm, () => {
    const parts = new Set<string>();
    for (const node of sm.nodes.values()) for (const instance of node.instances) for (const id of instance.partsAfter) parts.add(realOf(id));
    for (const operations of sm.operations.values()) for (const op of operations) {
      for (const id of op.movers) parts.add(realOf(id));
      for (const id of op.present) parts.add(realOf(id));
    }
    return withNarrationParticipants(sm.sample, parts);
  });
}

export function checkJoins(project: Project, model: GraphModel, joins: string[], families: string[], opts: { timeoutMs: number; arrivalTimeoutMs?: number; force?: boolean; onProgress?: (p: CheckProgress) => void }, catalogOf: typeof solidCatalog = solidCatalog): Promise<Json> {
  return withProofScope(async () => {
    const results: (JoinSampleResult & { family: string })[] = [];
    const t0 = performance.now();
    const deadline = t0 + opts.timeoutMs;
    const arrivalMs = opts.arrivalTimeoutMs ?? 600000;
    let ran = 0;
    let hits = 0;
    let done = 0;
    let catalogDone = 0;
    const answers = keptOf(project.dataset, opts.force);
    const order = model.walk.filter(id => joins.includes(id));
    const checks = families.map(family => ({ family, sm: familyCheck(project, model, family) })).filter((c): c is { family: string; sm: SampleModel } => !!c.sm);
    type Task = { family: string; sm: SampleModel; id: string };
    const tasks: Task[] = [];
    for (const { family, sm } of checks) for (const id of order) if (sm.nodes.get(id)?.exists) tasks.push({ family, sm, id });
    const needed = [...new Map(tasks.filter(t => withProofScope(() => guidedPieces(t.sm, t.id).length > 0, { fresh: true })).map(t => [t.sm.sample.key, t])).values()];
    const catalogs = new Map<string, Catalog | string>();
    const preparing = new Set(needed.map(t => t.sm.sample.key));
    const expired = (when: string): void => {
      if (performance.now() >= deadline) throw new GeometryUnavailable(`request budget expired ${when} CAD catalog preparation`);
    };
    for (const { family, sm, id } of needed) {
      const t1 = performance.now();
      const progress = (status: 'loading' | 'ready' | 'unchecked'): void => opts.onProgress?.({ phase: 'catalog', join: id, family: familyLabel(family), status, ms: Math.round(performance.now() - t1), done, total: tasks.length, cached: false, catalogDone, catalogTotal: needed.length });
      progress('loading');
      try {
        expired('before');
        const catalog = await catalogOf(project, geometrySample(sm), deadline, catalogDone ? [] : needed.slice(1).map(t => geometrySample(t.sm)));
        expired('during');
        catalogs.set(sm.sample.key, catalog);
        catalogDone++;
        progress('ready');
      } catch (error) {
        catalogs.set(sm.sample.key, errMsg(error));
        catalogDone++;
        progress('unchecked');
      }
    }
    const record = (r: JoinSampleResult & { family: string }): void => {
      results.push(r);
      opts.onProgress?.({ join: r.join, family: r.family, status: r.status, ms: r.ms, done: ++done, total: Math.max(tasks.length, done), cached: r.cached });
    };
    const unchecked = (reason: string): OpResult => ({ instance: '', input: 0, order: 0, parts: '', kind: '', status: 'unchecked', proof: 'none', findings: [], seatPartners: [], deflectionExcused: [], probes: 0, reason });
    const runTask = async ({ family, sm, id }: Task): Promise<void> => {
      const base = { join: id, sample: sm.sample.label, config: sm.sample.key, family: familyLabel(family) };
      if (!guidedPieces(sm, id).length) {
        if (sm.nodes.get(id)?.exists) record({ ...base, cached: true, ms: 0, status: 'clear', arrivals: [] });
        return;
      }
      const catalog = catalogs.get(sm.sample.key);
      if (!catalog || typeof catalog === 'string') {
        record({ ...base, cached: false, ms: 0, status: 'unchecked', arrivals: [unchecked(`${sm.sample.label}: ${String(catalog)}`)] });
        return;
      }
      if (performance.now() > deadline) {
        record({ ...base, cached: false, ms: 0, status: 'unchecked', arrivals: [], notRun: true });
        return;
      }
      const t1 = performance.now();
      const r = await checkOne(project, sm, catalog, id, () => Math.min(performance.now() + arrivalMs, deadline), deadline, answers);
      const allKept = r.arrivals.every(a => a.reused || a.proof === 'boxes');
      record({ ...base, cached: allKept, ms: Math.round(performance.now() - t1), ...r });
      if (allKept) hits++; else ran++;
    };
    const lanes = lanesFor(Math.min(laneCount(), Math.max(1, tasks.length)));
    let nextTask = 0;
    await Promise.all(lanes.map(lane => inLane(lane, () => laneNow.run(lane, async () => {
      while (nextTask < tasks.length) {
        working(lane.id, 1);
        try {
          const task = tasks[nextTask++] as Task;
          await withProofScope(() => runTask(task), { fresh: true });
        } finally {
          working(lane.id, -1);
        }
      }
      await helpJoins(lane);
    }))));
    while (unanswered.size) await Promise.all([...unanswered]);
    for (const { sm } of checks) if (!catalogs.has(sm.sample.key)) {
      const known = knownCatalog(project, geometrySample(sm));
      if (known) catalogs.set(sm.sample.key, known);
    }
    const grounds = groundFacesOf(model), held = handJoins(model.graph);
    for (const { family, sm } of checks) await withProofScope(async () => {
      const catalog = catalogs.get(sm.sample.key);
      if (!catalog || typeof catalog === 'string') return;
      if (preparing.has(sm.sample.key)) {
        try {
          await readWorkingBoxes(project, sm, catalog, deadline);
        } catch {}
      }
      for (const r of results) {
        if (r.family !== familyLabel(family) || held.has(r.join)) continue;
        const work = guidedWork(sm, r.join).filter(w => w.pieces.length);
        if (work.length !== r.arrivals.length) continue;
        const byOp = new Map(work.map((w, i) => [w.op, r.arrivals[i]]));
        const bench = benchCrossings(sm, catalog, r.join, grounds.get(r.join));
        for (const c of bench.crossings) {
          const a = byOp.get(c.op);
          if (!a) continue;
          a.findings.push(benchFinding(project, c, checkPhases(c.op)));
          a.status = 'collision';
          r.status = 'collision';
        }
        for (const [op, open] of bench.undecided) {
          const a = byOp.get(op);
          if (!a || a.status !== 'clear') continue;
          a.status = 'unchecked';
          a.reason = benchUndecided(project, [open]);
          if (r.status !== 'collision') r.status = 'unchecked';
        }
      }
    }, { fresh: true });
    const count = (list: JoinSampleResult[]) => {
      const arrivals = list.flatMap(r => r.arrivals);
      const of = (s: JoinSampleResult['status']) => list.filter(r => r.status === s).length;
      const accepted = of('accepted');
      return {
        checks: list.length, clear: of('clear'), ...(accepted ? { accepted } : {}), collision: of('collision'), unchecked: of('unchecked'), arrivals: arrivals.length,
        sweptHere: arrivals.filter(a => isSwept(a.proof) && !a.reused).length, reusedCongruent: arrivals.filter(a => a.reused).length,
        clearByBoxes: arrivals.filter(a => a.proof === 'boxes').length, collidingArrivals: arrivals.filter(a => a.status === 'collision').length,
      };
    };
    const walkAt = new Map(order.map((id, i) => [id, i]));
    const familyAt = new Map(checks.map(({ family }, i) => [familyLabel(family), i]));
    results.sort((a, b) => (familyAt.get(a.family) ?? 0) - (familyAt.get(b.family) ?? 0) || (walkAt.get(a.join) ?? 0) - (walkAt.get(b.join) ?? 0));
    let covered = 0;
    const said = !model.graph.acceptances?.length ? results : results.map(r => {
      const arrivals = r.arrivals.map(a => {
        const findings = a.findings.map(f => {
          const wide = projectAcceptanceOf(model, { code: 'SWEEP_COLLISION', parts: [f.mover, f.blocker] });
          if (!wide) return f;
          covered++;
          return { ...f, accepted: saidProjectWide(wide) };
        });
        return { ...a, status: a.status === 'collision' && findings.length > 0 && findings.every(f => f.accepted) ? 'accepted' as const : a.status, findings };
      });
      return { ...r, status: r.status !== 'collision' ? r.status : rollupStatus(arrivals, r.status), arrivals };
    });
    const familiesOut = checks.map(({ family, sm }) => withProofScope(() => {
      const label = familyLabel(family);
      const here = said.filter(r => r.family === label);
      const byJoin = new Map(here.map(x => [x.join, x]));
      const catalog = catalogs.get(sm.sample.key);
      const open: { join: string; why: string }[] = [];
      const required = movingJoins(model, sm);
      for (const id of required) {
        const r = byJoin.get(id);
        if (r) {
          if (r.status === 'unchecked' || r.arrivals.some(a => a.status === 'unchecked')) open.push({ join: id, why: r.notRun ? 'not run within the budget' : (r.arrivals.find(a => a.status === 'unchecked')?.reason ?? 'unchecked').slice(0, 160) });
          continue;
        }
        if (!catalog || typeof catalog === 'string') {
          open.push({ join: id, why: catalog === undefined ? 'its CAD solids were not read by this check' : 'its CAD solids could not be read' });
          continue;
        }
        if (!joinAnswered(project, sm, catalog, id)) open.push({ join: id, why: 'not checked yet' });
      }
      const status = open.length ? `partly checked: ${required.length - open.length} of ${required.length} joins have current answers (${open.slice(0, 6).map(o => `${o.join}: ${o.why}`).join('; ')})` : 'checked';
      return { family: label, checkedAt: sm.sample.label, status, joins: required.length, ...count(here), ...(open.length ? { notChecked: open.map(o => o.join) } : {}) };
    }, { fresh: true }));
    const summary = { ...count(said), ...(covered ? { acceptedProjectWide: { findings: covered, joins: said.filter(r => r.status === 'accepted').length } } : {}), ran, cached: hits, lanes: lanes.length, ms: Math.round(performance.now() - t0) };
    return { summary, families: familiesOut, session: sessionInfo(), results: said };
  });
}

function probeOp(op: Operation, legs: Vec3[]): Operation {
  const into = { seat: true, deflection: true, thread: op.screw };
  const none = { seat: false, deflection: false, thread: false };
  const points: Vec3[] = [...legs.map(v => add(op.frame, v)), op.frame];
  const phases: Phase[] = points.slice(0, -1).map((from, k) => ({ kind: 'line', from: { offset: from, angle: 0 }, to: { offset: points[k + 1] as Vec3, angle: 0 }, permits: k === points.length - 2 ? into : none, label: k === points.length - 2 ? 'into the seat' : `to waypoint ${k + 2}`, weight: 1 }));
  return { ...op, hinge: null, phases, start: phases[0]?.from ?? { offset: op.frame, angle: 0 }, end: { offset: op.frame, angle: 0 }, returns: false };
}

export async function freeDirections(project: Project, sm: SampleModel, joinId: string, opts: { timeoutMs: number; bench?: boolean }): Promise<Json[]> {
  const out: Json[] = [];
  const t0 = performance.now();
  const inst = sm.nodes.get(joinId)?.instances[0];
  if (!inst) return out;
  let catalog: Catalog;
  try {
    catalog = await solidCatalog(project, geometrySample(sm));
  } catch (error) {
    return [{ status: 'unchecked', reason: errMsg(error) }];
  }
  const seat = (id: string) => sm.sample.seat(id);
  for (const op of (sm.operations.get(joinId) ?? []).filter(o => o.instance === inst.id && o.kind !== 'unit' && o.kind !== 'actuate').sort((a, b) => a.order - b.order)) {
    const own = new Set([...inst.baseParts, ...inst.startParts, ...inst.arrivals.filter(o => o.order < op.order).flatMap(o => o.occ)]);
    const base = opts.bench ? { ...op, present: [...own].filter(p => !op.movers.includes(p)), displaced: [] } : op;
    const first = seat(op.movers[0] ?? ''), rows: Json[] = [];
    for (const [label, d] of directionsWithHead(op.movers.length === 1 ? first?.fastener?.head ?? null : null)) {
      if (performance.now() - t0 > opts.timeoutMs) {
        rows.push({ dir: label, status: 'unchecked', reason: 'time budget' });
        continue;
      }
      const distance = clearingDistance(seat, op.movers, base.present, d);
      try {
        const opNext = probeOp(base, [scale(d, distance)]);
        const r = await runPiece(project, sm, catalog, { op: opNext, movers: op.movers, phases: checkPhases(opNext) }, t0 + opts.timeoutMs);
        rows.push({ dir: label, distance: round(distance, 1), status: r.status, proof: r.proof, ...(r.findings.length ? { blockers: r.findings.slice(0, 4).map(f => `${f.blockerPart} at ${f.atMm} mm`) } : {}), ...(r.reason ? { reason: r.reason } : {}) });
      } catch (error) { rows.push({ dir: label, status: 'unchecked', reason: errMsg(error) }); }
    }
    const screw = op.movers.length === 1 && first?.fastener?.head ? first : null;
    out.push({
      input: op.input, order: op.order, parts: partsText(project, op.movers), current: op.phases.map(ph => ph.label).join(', '), directions: rows,
      ...(screw ? { driverAccess: rows.find(r => String(r['dir']).startsWith('head') || r['dir'] === dirText(screw.fastener?.head ?? [0, 0, 1])) ?? null } : {})
    });
  }
  return out;
}

export interface JoinProof {
  join: string;
  identity: string;
  formerIdentity?: string;
  motionKeys: string[];
  motionIncomplete?: string;
  status: 'proven' | 'collision' | 'unchecked' | 'pending'
  collisions?: { part: string; blocker: string; phase: string; at: number; reason?: string; mover?: string; other?: string; operation?: string; operationIdentity?: string; formerOperationIdentities?: string[]; contactIdentity?: string }[]
  why?: string
}

const physicalJson = (value: unknown): string => JSON.stringify(value, (_key, v: unknown) => v instanceof Map ? [...v].sort(([a], [b]) => String(a).localeCompare(String(b))) : v instanceof Set ? [...v].sort() : v);
const physicalHash = (value: unknown): string => sha256(physicalJson(value));

function operationJson(op: Operation, kept: RotationTexts): string {
  const maps: Map<string, FrameRotation>[] = [];
  const slot = (m: Map<string, FrameRotation> | undefined): Map<string, FrameRotation> | string | undefined => {
    if (!(m instanceof Map) || m.size < ROTATIONS_KEPT_FROM) return m;
    maps.push(m);
    return `\u0000rotations ${maps.length - 1}\u0000`;
  };
  const shallow = { ...op, ...(op.rotations !== undefined ? { rotations: slot(op.rotations) } : {}), ...(op.concurrent ? { concurrent: op.concurrent.map(c => c.rotations !== undefined ? { ...c, rotations: slot(c.rotations) } : c) } : {}) };
  if (!maps.length) return physicalJson(op);
  let text = physicalJson(shallow);
  for (let i = 0; i < maps.length; i++) {
    const parts = text.split(JSON.stringify(`\u0000rotations ${i}\u0000`));
    if (parts.length !== 2) return physicalJson(op);
    text = `${parts[0] as string}${rotationsJson(maps[i] as Map<string, FrameRotation>, kept)}${parts[1] as string}`;
  }
  return text;
}
interface RotationTexts { orders: Map<string, string[]>; texts: WeakMap<FrameRotation, string> }
const rotationTexts = (): RotationTexts => ({ orders: new Map(), texts: new WeakMap() });
const ROTATIONS_KEPT_FROM = 16;
const rotationText = (r: FrameRotation, kept: RotationTexts): string => keptIn(kept.texts, r, () => physicalJson(r));
function rotationsJson(rotations: Map<string, FrameRotation>, kept: RotationTexts): string {
  const keys = [...rotations.keys()];
  if (kept.orders.size > 512) kept.orders.clear();
  const sorted = keptIn(kept.orders, keys.join('\u0000'), () => [...keys].sort((a, b) => String(a).localeCompare(String(b))));
  return `[${sorted.map(key => `[${JSON.stringify(key)},${rotationText(rotations.get(key) as FrameRotation, kept)}]`).join(',')}]`;
}

function physicalFacts<T extends object>(value: T | undefined): T | undefined {
  const fastener: unknown = value && 'fastener' in value ? (value as { fastener?: unknown }).fastener : undefined;
  const derived = typeof fastener === 'object' && fastener !== null && (fastener as { threadedOnto?: unknown }).threadedOnto !== undefined;
  if (!value || (!('directional' in value) && !derived)) return value;
  return Object.fromEntries(Object.entries(value).filter(([key]) => key !== 'directional').map(([key, v]) => [key, derived && key === 'fastener' ? null : v])) as T;
}

function benchLocal(sm: SampleModel, op: Operation, digits?: number): Operation {
  const frame = sm.frames.get(op.instance);
  const at = frame?.kind === 'bench' ? frame.offset : null;
  if (!at || (digits === undefined && at[0] === 0 && at[1] === 0 && at[2] === 0)) return op;
  const v = (x: Vec3): Vec3 => digits === undefined ? x : roundVec(x, digits);
  const pose = (p: Pose): Pose => ({ ...p, offset: v(sub(p.offset, at)) });
  const weight = (w: number): number => digits === undefined ? w : round(w, digits);
  return {
    ...op, frame: v(sub(op.frame, at)), start: pose(op.start), end: pose(op.end), phases: op.phases.map(ph => ({ ...ph, from: pose(ph.from), to: pose(ph.to), weight: weight(ph.weight) })),
    ...(digits === undefined ? {} : { displaced: op.displaced.map(([id, x]) => [id, v(x)] as [string, Vec3]) }),
    ...(digits !== undefined && op.concurrent ? { concurrent: op.concurrent.map(c => ({ ...c, displaced: c.displaced.map(([id, x]) => [id, v(x)] as [string, Vec3]), phases: c.phases.map(ph => ({ ...ph, from: { ...ph.from, offset: v(ph.from.offset) }, to: { ...ph.to, offset: v(ph.to.offset) }, weight: weight(ph.weight) })) })) } : {}),
    ...(op.stack?.unstaged ? { stack: { ...op.stack, unstaged: v(sub(op.stack.unstaged, at)) } } : {})
  };
}
export const operationIdentity = (project: Project, sm: SampleModel, catalog: Catalog, op: Operation, everyRotation = false, asPlayed: false | 'played' | 'unit' = false): string =>
  operationIdentityWith(project, sm, catalog, op, everyRotation, new Map(), rotationTexts(), asPlayed);
const partIdentityObj = (project: Project, sm: SampleModel, catalog: Catalog | null, id: string, useReal: boolean, withConnections: boolean) => ({
  id, seat: physicalFacts(sm.sample.seat?.(id)), facts: physicalFacts(project.occ.get(id)), solids: catalog?.solids.get(useReal ? realOf(id) : id), missing: catalog?.missing.get(id),
  ...(withConnections ? { connections: project.connectionsOf?.get(id) ?? [] } : {}),
});
const bySeatSolids = <V>(multi: Map<string, WeakMap<object, WeakMap<readonly SolidRef[], V>>>, id: string, seat: object, solids: readonly SolidRef[], make: () => V): V =>
  keptIn(keptIn(keptIn(multi, id, () => new WeakMap()), seat, () => new WeakMap()), solids, make);
function operationIdentityWith(project: Project, sm: SampleModel, catalog: Catalog, played: Operation, everyRotation: boolean, partJson: Map<string, string>, kept: RotationTexts, asPlayed: false | 'played' | 'unit' = false, shared?: IdentityShared): string {
  const op = asPlayed === 'played' ? played : asPlayed === 'unit' ? benchLocal(sm, played) : benchLocal(sm, played, 3);
  const parts = [...new Set([...op.movers, ...op.present])].sort();
  const part = (id: string): string => keptIn(partJson, id, () => {
    const seat = shared ? sm.sample.seat?.(id) : undefined;
    const solids = shared ? catalog.solids.get(realOf(id)) : undefined;
    if (shared && seat && solids && catalog.missing.get(id) === undefined) {
      const fast = shared.opPartJson.get(id);
      if (fast?.seat === seat && fast.solids === solids) return fast.text;
      const text = bySeatSolids(shared.opPartJsonMulti, id, seat, solids, () => physicalJson(partIdentityObj(project, sm, catalog, id, true, true)));
      if (!fast) shared.opPartJson.set(id, { seat, solids, text });
      return text;
    }
    return physicalJson(partIdentityObj(project, sm, catalog, id, true, true));
  });
  const hash = crypto.createHash('sha256');
  hash.update(`{"version":"operation-finding-1","checker":${JSON.stringify(CHECKER_VERSION)},"family":${JSON.stringify(sm.sample.family)},"config":${JSON.stringify(sm.sample.key)},"op":`)
    .update(operationJson(everyRotation ? op : ownRotations(op), kept))
    .update(`,"motionKeys":${physicalJson(piecesOf(asPlayed ? played : op).map(piece => keyOf(project, sm, catalog, piece)?.key ?? null))},"parts":[`);
  parts.forEach((id, i) => {
    if (i) hash.update(',');
    hash.update(part(id));
  });
  return hash.update(']}').digest('hex');
}
type KeptOperation = { project: Project; sm: SampleModel; catalog: Catalog; identity: string; former: string[] };
function operationIdentities(project: Project, sm: SampleModel, catalog: Catalog, shared?: IdentityShared): (op: Operation) => KeptOperation {
  const parts = new Map<string, string>();
  const texts = shared?.rotationTexts ?? rotationTexts();
  const ops = proofScope.getStore()?.operations ?? new WeakMap<Operation, KeptOperation>();
  const of = (op: Operation, every: boolean, way: false | 'played' | 'unit' = false): string => operationIdentityWith(project, sm, catalog, op, every, parts, texts, way, shared);
  return op => {
    const known = ops.get(op);
    if (known?.project === project && known.sm === sm && known.catalog === catalog) return known;
    const identity = of(op, false), before = beforeLoweredFlexure(op);
    const played = sm.frames?.get(op.instance)?.kind === 'bench' ? (['played', 'unit'] as const).flatMap(way => [of(op, false, way), of(op, true, way), ...(before ? [of(before, true, way)] : [])]) : [];
    const kept = { project, sm, catalog, identity, former: [...new Set([of(op, true), ...(before ? [of(before, true)] : []), ...played])].filter(id => id !== identity) };
    ops.set(op, kept);
    return kept;
  };
}
export function contactIdentity(project: Project, sm: SampleModel, catalog: Catalog, op: Operation, mover: string, other: string): string {
  const pair = new Set([mover, other]);
  const own = <V>(m: Map<string, V> | undefined): Map<string, V> | undefined => m && new Map([...m].filter(([p]) => pair.has(p)));
  const motion = {
    ...op, movers: op.movers.filter(p => pair.has(p)), present: op.present.filter(p => pair.has(p)), displaced: op.displaced.filter(([p]) => pair.has(p)), rotations: own(op.rotations),
    concurrent: (op.concurrent ?? []).filter(c => c.movers.some(p => pair.has(p)) || c.displaced.some(([p]) => pair.has(p))).map(c => ({ ...c, movers: c.movers.filter(p => pair.has(p)), displaced: c.displaced.filter(([p]) => pair.has(p)), rotations: own(c.rotations) }))
  };
  return physicalHash({ version: 'contact-1', checker: CHECKER_VERSION, family: sm.sample.family, config: sm.sample.key, op: motion, parts: [...pair].sort().map(id => partIdentityObj(project, sm, catalog, id, true, false)) });
}
const shaBuf = (v: unknown): Buffer => crypto.createHash('sha256').update(typeof v === 'string' ? v : JSON.stringify(v)).digest();
const SEP1_BUF: Buffer = Buffer.from('\u0001');
const SEP2_BUF: Buffer = Buffer.from('\u0002');
const SEP3_BUF: Buffer = Buffer.from('\u0003');
const NUL_BUF: Buffer = Buffer.from('\0');
const NULL_CAT_BUF: Buffer = shaBuf('[null,null]');
const EMPTY_U32 = new Uint32Array(0);
const SPATIAL_PAD_MM = Math.max(BOX_MARGIN_MM, SUPPORT_MM, ABSENT_MARGIN_MM + BOX_MARGIN_MM) + 0.05;
const MAX_PIECE_CACHE = 8192;
const MAX_ROT_JSON = 8192;
const SMALL_PRESENT_MAX = 128;
const GROUND_HEAD_BUFS = new Map<string, Buffer>(), GROUND_TAIL_BUFS = new Map<string, Buffer>();
const groundHeadBuf = (g: string): Buffer => keptIn(GROUND_HEAD_BUFS, g, () => Buffer.from('\u0001' + g));
const groundTailBuf = (g: string): Buffer => keptIn(GROUND_TAIL_BUFS, g, () => Buffer.from('\0' + g));
const toDigest32 = (b: Buffer): Uint32Array => (b.byteOffset & 3) === 0 ? new Uint32Array(b.buffer, b.byteOffset, 8) : new Uint32Array(Uint8Array.from(b).buffer);
const ensureBuf = (buf: Buffer, need: number): Buffer => {
  if (need <= buf.length) return buf;
  let n = Math.max(256, buf.length);
  while (n < need) n <<= 1;
  const out = Buffer.allocUnsafe(n);
  out.set(buf);
  return out;
};
const ensureU32 = (buf: Uint32Array, need: number): Uint32Array => {
  if (need <= buf.length) return buf;
  let n = Math.max(256, buf.length);
  while (n < need) n <<= 1;
  const out = new Uint32Array(n);
  out.set(buf);
  return out;
};
const putD8 = (dst: Uint32Array, off: number, src: Uint32Array): void => {
  dst[off] = src[0] as number;
  dst[off + 1] = src[1] as number;
  dst[off + 2] = src[2] as number;
  dst[off + 3] = src[3] as number;
  dst[off + 4] = src[4] as number;
  dst[off + 5] = src[5] as number;
  dst[off + 6] = src[6] as number;
  dst[off + 7] = src[7] as number;
};
const u32Bytes = (buf: Uint32Array, words: number): Uint8Array => new Uint8Array(buf.buffer, buf.byteOffset, words << 2);
const setBit = (bits: Uint32Array, idx: number): void => {
  bits[idx >>> 5] = (bits[idx >>> 5] as number) | (1 << (idx & 31));
};
const forEachBit = (bits: Uint32Array, visit: (idx: number) => void): void => {
  for (let wi = 0; wi < bits.length; wi++) {
    let w = bits[wi] as number;
    while (w !== 0) {
      const low = w & -w;
      visit((wi << 5) + (31 - Math.clz32(low)));
      w ^= low;
    }
  }
};
interface RotMapInfo { bits: Uint32Array; ids: Uint16Array; extra: string[] | null }
interface PresentInfo { bits: Uint32Array; extra: string[]; isSorted: boolean }
export interface IdentityShared {
  rotIds: WeakMap<FrameRotation, number>;
  rotByJson: Map<string, number>;
  rotDigests: Uint32Array[];
  rotRefs: FrameRotation[];
  rotInvMats: (Mat | null | undefined)[]
  projectParts: Map<string, Buffer>;
  seats: WeakMap<object, Buffer>;
  solidRefDigests: WeakMap<readonly SolidRef[], Buffer>;
  missingDigests: Map<string, Buffer>;
  solidMissingDigests: WeakMap<readonly SolidRef[], Map<string, Buffer>>
  staticParts: Map<string, { seat: object; solids: readonly SolidRef[]; d: Uint32Array }>;
  combinedParts: Map<string, WeakMap<object, WeakMap<readonly SolidRef[], Uint32Array>>>;
  nullCatParts: Map<string, WeakMap<object, Uint32Array>>
  smallPresent: WeakMap<readonly string[], PresentInfo>;
  setBits: WeakMap<ReadonlySet<string>, { bits: Uint32Array; extra: Set<string> | null }>
  rotationTexts: RotationTexts;
  opPartJson: Map<string, { seat: object; solids: readonly SolidRef[]; text: string }>;
  opPartJsonMulti: Map<string, WeakMap<object, WeakMap<readonly SolidRef[], string>>>
  occNames?: string[];
  occIdx?: Map<string, number>;
  occKeyBufs?: Buffer[];
  occTable?: PartTable;
  wordCount?: number
  scratchBits?: Uint32Array;
  filterBits?: Uint32Array;
  opReadBits?: Uint32Array;
  keyScratch?: Buffer;
  groundScratch?: Buffer;
  digestScratch?: Uint32Array;
  rotDigestScratch?: Uint32Array
  familyRotMaps?: WeakMap<ReadonlyMap<string, FrameRotation>, RotMapInfo> | undefined;
  familyPresent?: WeakMap<readonly string[], PresentInfo> | undefined
  walk?: Map<string, number>;
  steps?: Map<string, string[]>;
  ground?: Map<string, string>
}
export function identityShared(model?: GraphModel, grounds?: Map<string, GizmoFace>, held?: ReadonlySet<string>): IdentityShared {
  const base: IdentityShared = {
    rotIds: new WeakMap(), rotByJson: new Map(), rotDigests: [EMPTY_U32], rotRefs: [null as unknown as FrameRotation], rotInvMats: [null],
    projectParts: new Map(), seats: new WeakMap(), solidRefDigests: new WeakMap(), missingDigests: new Map(), solidMissingDigests: new WeakMap(),
    staticParts: new Map(), combinedParts: new Map(), nullCatParts: new Map(), smallPresent: new WeakMap(), setBits: new WeakMap(),
    rotationTexts: rotationTexts(), opPartJson: new Map(), opPartJsonMulti: new Map(),
  };
  if (!model) return base;
  const walk = new Map<string, number>();
  const steps = new Map<string, string[]>();
  const ground = new Map<string, string>(grounds ?? groundFacesOf(model));
  model.walk.forEach((id, i) => { if (!walk.has(id)) walk.set(id, i); });
  for (const st of model.steps) keptIn(steps, st.join, () => []).push(st.key);
  for (const id of held ?? handJoins(model.graph)) ground.set(id, 'HAND');
  const occNames = [...model.project.occ.keys()].sort();
  const occIdx = new Map<string, number>();
  const wordCount = Math.ceil(occNames.length / 32);
  const occKeyBufs = new Array<Buffer>(occNames.length);
  let totalKeyBytes = 0;
  for (let i = 0; i < occNames.length; i++) {
    const name = occNames[i] as string;
    const kb = Buffer.from(name + '\0');
    occIdx.set(name, i);
    occKeyBufs[i] = kb;
    totalKeyBytes += kb.length;
  }
  const table = occTable(model.project);
  const tableOk = table.names.length >= occNames.length && occNames.every((n, i) => table.names[i] === n);
  const dWords = Math.max(256, occNames.length) * 8;
  return { ...base, walk, steps, ground, occNames, occIdx, occKeyBufs, ...(tableOk ? { occTable: table } : {}), wordCount, keyScratch: Buffer.allocUnsafe(Math.max(4096, totalKeyBytes + 256)), groundScratch: Buffer.allocUnsafe(8192), digestScratch: new Uint32Array(dWords), rotDigestScratch: new Uint32Array(dWords) };
}
function rotIdOf(r: FrameRotation, shared: IdentityShared): number {
  const hit = shared.rotIds.get(r);
  if (hit !== undefined) return hit;
  const text = JSON.stringify(r);
  let id = shared.rotByJson.get(text);
  if (id === undefined) {
    id = shared.rotDigests.length;
    shared.rotDigests.push(toDigest32(shaBuf(text)));
    shared.rotRefs.push(r);
    shared.rotInvMats.push(undefined);
    if (shared.rotByJson.size < MAX_ROT_JSON) shared.rotByJson.set(text, id);
  }
  shared.rotIds.set(r, id);
  return id;
}
const rotIdAt = (m: ReadonlyMap<string, FrameRotation>, ids: Uint16Array, idx: number, name: string, shared: IdentityShared): number => {
  let rid = ids[idx] as number;
  if (rid === 0) {
    rid = rotIdOf(m.get(name) as FrameRotation, shared);
    if (rid < 65536) ids[idx] = rid;
  }
  return rid;
};
const rotInvMatOf = (rid: number, shared: IdentityShared): Mat | null => {
  const hit = shared.rotInvMats[rid];
  return hit !== undefined ? hit : (shared.rotInvMats[rid] = cardinalWorkingRotation(shared.rotRefs[rid] as FrameRotation) ? invertRigid((shared.rotRefs[rid] as FrameRotation).matrix) : null);
};
const presentInfoOf = (arr: readonly string[], shared: IdentityShared, largeCache: WeakMap<readonly string[], PresentInfo>): PresentInfo =>
  keptIn(arr.length <= SMALL_PRESENT_MAX ? shared.smallPresent : largeCache, arr, () => {
    const bits = new Uint32Array(shared.wordCount ?? 0);
    const occIdx = shared.occIdx;
    const extra: string[] = [];
    let isSorted = true;
    for (let i = 0; i < arr.length; i++) {
      const p = arr[i] as string, idx = occIdx?.get(p);
      if (idx !== undefined) setBit(bits, idx); else extra.push(p);
      if (isSorted && i > 0 && !((arr[i - 1] as string) < p)) isSorted = false;
    }
    return { bits, extra, isSorted };
  });
function orSetInto(dst: Uint32Array, set: ReadonlySet<string>, shared: IdentityShared, extra: Set<string> | null): Set<string> | null {
  if (set instanceof PartSet && set.table === shared.occTable && set.table.size === (shared.occNames?.length ?? 0)) {
    const base = set.base;
    const bits = set.words;
    const len = set.len;
    for (let i = 0; i < len; i++) dst[base + i] = (dst[base + i] as number) | (bits[i] as number);
    return extra;
  }
  const sb = keptIn(shared.setBits, set, () => {
    const bits = new Uint32Array(shared.wordCount ?? 0), occIdx = shared.occIdx;
    let ex: Set<string> | null = null;
    for (const p of set) {
      const idx = occIdx?.get(p);
      if (idx !== undefined) setBit(bits, idx);
      else (ex ??= new Set()).add(p);
    }
    return { bits, extra: ex };
  });
  for (let w = 0; w < dst.length; w++) dst[w] = (dst[w] as number) | (sb.bits[w] as number);
  if (sb.extra) {
    const out = extra ?? new Set<string>();
    for (const p of sb.extra) out.add(p);
    return out;
  }
  return extra;
}
const rotMapInfoOf = (m: ReadonlyMap<string, FrameRotation>, shared: IdentityShared, mapCache: WeakMap<ReadonlyMap<string, FrameRotation>, RotMapInfo>): RotMapInfo =>
  keptIn(mapCache, m, () => {
    const bits = new Uint32Array(shared.wordCount ?? 0), occIdx = shared.occIdx;
    let extra: string[] | null = null;
    for (const k of m.keys()) {
      const idx = occIdx?.get(k);
      if (idx !== undefined) setBit(bits, idx);
      else (extra ??= []).push(k);
    }
    if (extra && extra.length > 1) extra.sort();
    return { bits, ids: new Uint16Array(shared.occNames?.length ?? 0), extra };
  });
function rotFromInfo(m: ReadonlyMap<string, FrameRotation>, info: RotMapInfo, p: string, shared: IdentityShared): FrameRotation | undefined {
  const idx = shared.occIdx?.get(p);
  if (idx === undefined) return info.extra ? m.get(p) : undefined;
  return ((info.bits[idx >>> 5] as number) & (1 << (idx & 31))) === 0 ? undefined : shared.rotRefs[rotIdAt(m, info.ids, idx, p, shared)];
}
function feedRotMap(h: crypto.Hash, m: ReadonlyMap<string, FrameRotation> | undefined, filterBits: Uint32Array | null, filterExtra: ReadonlySet<string> | null, memo: IdentityMemo): void {
  if (!m?.size) {
    h.update(SEP2_BUF);
    return;
  }
  const shared = memo.shared;
  const info = rotMapInfoOf(m, shared, memo.rotMaps);
  const occNames = shared.occNames ?? [];
  const occKeyBufs = shared.occKeyBufs ?? [];
  const rotDigests = shared.rotDigests;
  const ids = info.ids;
  const ex = info.extra;
  const rb = info.bits;
  let kBuf = shared.keyScratch ?? (shared.keyScratch = Buffer.allocUnsafe(4096));
  let dBuf = shared.rotDigestScratch ?? (shared.rotDigestScratch = new Uint32Array(Math.max(256, occNames.length) * 8));
  let kOff = 0;
  let dOff = 0;
  let ei = 0;
  const push = (kb: Buffer, d: Uint32Array): void => {
    if (kOff + kb.length > kBuf.length) kBuf = shared.keyScratch = ensureBuf(kBuf, kOff + kb.length);
    kBuf.set(kb, kOff);
    kOff += kb.length;
    if (dOff + 8 > dBuf.length) dBuf = shared.rotDigestScratch = ensureU32(dBuf, dOff + 8);
    putD8(dBuf, dOff, d);
    dOff += 8;
  };
  const nextEx = (): string | undefined => {
    if (!ex) return undefined;
    while (ei < ex.length && filterBits && !filterExtra?.has(ex[ei] as string)) ei++;
    return ei < ex.length ? ex[ei] : undefined;
  };
  const pushEx = (e: string): void => {
    push(Buffer.from(e + '\0'), rotDigests[rotIdOf(m.get(e) as FrameRotation, shared)] as Uint32Array);
    ei++;
  };
  for (let wi = 0; wi < rb.length; wi++) {
    let w = filterBits ? ((rb[wi] as number) & (filterBits[wi] as number)) : (rb[wi] as number);
    if (w === 0) continue;
    for (const base = wi << 5; w !== 0;) {
      const low = w & -w;
      const idx = base + (31 - Math.clz32(low));
      const name = occNames[idx] as string;
      w ^= low;
      if (ex) for (let e = nextEx(); e !== undefined && e < name; e = nextEx()) pushEx(e);
      push(occKeyBufs[idx] as Buffer, rotDigests[rotIdAt(m, ids, idx, name, shared)] as Uint32Array);
    }
  }
  if (ex) for (let e = nextEx(); e !== undefined; e = nextEx()) pushEx(e);
  if (kOff === 0) {
    h.update(SEP2_BUF);
    return;
  }
  h.update(kBuf.subarray(0, kOff));
  h.update(u32Bytes(dBuf, dOff));
  h.update(SEP2_BUF);
}
interface MoverIndex {
  ops: Operation[];
  opWalk: Int32Array;
  opDigests: (Uint32Array | undefined)[];
  opGroundBuf: Buffer[];
  byPart: Map<string, number[]>;
  byIdx: (number[] | undefined)[];
  moverBits: Uint32Array;
  earlierBits: Uint32Array
}
interface IdentityMemo {
  ground: Map<string, string>;
  walk: Map<string, number>;
  steps: Map<string, string[]>;
  ops: Map<Operation, Uint32Array>;
  parts: Map<string, Uint32Array>;
  partByIdx: (Uint32Array | undefined)[]
  rotMaps: WeakMap<ReadonlyMap<string, FrameRotation>, RotMapInfo>;
  largePresent: WeakMap<readonly string[], PresentInfo>;
  shared: IdentityShared;
  everyRotation: boolean;
  moverIndex?: MoverIndex
}
const identityMemo = (model: GraphModel, everyRotation = false, shared: IdentityShared = identityShared(model)): IdentityMemo => {
  const ready = shared.walk && shared.steps && shared.ground && shared.occNames ? shared : { ...shared, ...identityShared(model) };
  return { ground: ready.ground as Map<string, string>, walk: ready.walk as Map<string, number>, steps: ready.steps as Map<string, string[]>, ops: new Map(), parts: new Map(), partByIdx: new Array<Uint32Array | undefined>(ready.occNames?.length ?? 0), rotMaps: ready.familyRotMaps ?? new WeakMap(), largePresent: ready.familyPresent ?? new WeakMap(), shared: ready, everyRotation };
};
export const physicalIdentity = (model: GraphModel, sm: SampleModel, id: string, catalog: Catalog | null = knownCatalog(model.project, geometrySample(sm))): string => identityWith(model, sm, id, catalog, identityMemo(model));
export function physicalIdentities(model: GraphModel, sm: SampleModel, catalog: Catalog | null = knownCatalog(model.project, geometrySample(sm)), everyRotation = false, shared?: IdentityShared): (id: string) => string {
  const key = `${physicalContentKey(model)}|${sm.sample.key}|${sm.sample.family}|${sm.sample.seatsHash}|${catalog ? catalogSha(catalog) : ''}|${everyRotation}`;
  if (keptIdentities.size > 4096) keptIdentities.clear();
  const known = keptIn(keptIdentities, key, () => new Map());
  const memo = once(() => identityMemo(model, everyRotation, shared));
  return id => keptIn(known, id, () => identityWith(model, sm, id, catalog, memo()));
}
const keptIdentities = new Map<string, Map<string, string>>();
const contentKeys = new WeakMap<GraphModel, string>();
const once = <T>(make: () => T): (() => T) => {
  let v: T | undefined;
  return () => v ??= make();
};
function catalogSha(catalog: Catalog): string {
  return catalog.contentSha ?? sha256(JSON.stringify([catalog.key, [...catalog.solids], [...catalog.missing]]));
}
function physicalContentKey(model: GraphModel): string {
  const { presentation, rev: _rev, notesWrite: _notes, ...rest } = model.graph as Graph & { notesWrite?: unknown };
  const steps = Object.fromEntries(Object.entries(presentation?.steps ?? {}).map(([id, { title: _title, ...step }]) => [id, step]));
  return keptIn(contentKeys, model, () => sha256(JSON.stringify([model.project.contentHash, model.project.directionalHash, rest, { ...presentation, title: undefined, steps }])));
}
export const identityCounters = { computed: 0 };
function buildMoverIndex(model: GraphModel, sm: SampleModel, memo: IdentityMemo): MoverIndex {
  const shared = memo.shared;
  const ops: Operation[] = [];
  const walks: number[] = [];
  const opGroundBuf: Buffer[] = [];
  const byPart = new Map<string, number[]>();
  const occIdx = shared.occIdx;
  const byIdx = new Array<number[] | undefined>(shared.occNames?.length ?? 0);
  const moverBits = new Uint32Array(shared.wordCount ?? 0);
  for (let walkIdx = 0; walkIdx < model.walk.length; walkIdx++) {
    const join = model.walk[walkIdx] as string;
    const gb = groundTailBuf(memo.ground.get(join) ?? 'BOTTOM');
    for (const op of sm.operations.get(join) ?? []) {
      if (op.copy) continue;
      const idx = ops.length;
      ops.push(op);
      walks.push(walkIdx);
      opGroundBuf.push(gb);
      for (const p of op.movers) {
        let list = byPart.get(p);
        if (!list) {
          byPart.set(p, list = []);
          const pi = occIdx?.get(p);
          if (pi !== undefined) {
            byIdx[pi] = list;
            setBit(moverBits, pi);
          }
        }
        if (list[list.length - 1] !== idx) list.push(idx);
      }
    }
  }
  return { ops, opWalk: Int32Array.from(walks), opDigests: new Array<Uint32Array | undefined>(ops.length), opGroundBuf, byPart, byIdx, moverBits, earlierBits: new Uint32Array(Math.ceil(ops.length / 32)) };
}
const hashOpDigest = (sm: SampleModel, op: Operation, memo: IdentityMemo): Uint32Array => keptIn(memo.ops, op, () => {
  const shared = memo.shared;
  const local = benchLocal(sm, op);
  const { present, rotations, concurrent, ...rest } = local;
  const h = crypto.createHash('sha256').update(JSON.stringify(rest)).update(NUL_BUF);
  if (present.length) h.update(present.join('\0'));
  h.update(SEP1_BUF);
  let readBits: Uint32Array | null = null, readExtra: Set<string> | null = null;
  const ensureReads = (): Uint32Array => {
    if (readBits) return readBits;
    const occIdx = shared.occIdx;
    const rb = shared.opReadBits ?? (shared.opReadBits = new Uint32Array(shared.wordCount ?? 0));
    const addRead = (p: string): void => {
      const i = occIdx?.get(p);
      if (i !== undefined) setBit(rb, i);
      else (readExtra ??= new Set()).add(p);
    };
    if (present.length > 16) {
      const pInfo = presentInfoOf(present, shared, memo.largePresent);
      rb.set(pInfo.bits);
      if (pInfo.extra.length) readExtra = new Set(pInfo.extra);
    }
    else {
      rb.fill(0);
      for (let i = 0; i < present.length; i++) addRead(present[i] as string);
    }
    for (const p of local.movers) addRead(p);
    for (const [p] of local.displaced) addRead(p);
    for (const c of concurrent ?? []) {
      for (const p of c.movers) addRead(p);
      for (const [p] of c.displaced) addRead(p);
    }
    return readBits = rb;
  };
  const hashRot = (m: Map<string, FrameRotation> | undefined): void => {
    if (!m?.size) h.update(SEP2_BUF);
    else feedRotMap(h, m, memo.everyRotation ? null : ensureReads(), readExtra, memo);
  };
  hashRot(rotations);
  for (const c of concurrent ?? []) {
    const { rotations: cr, ...cRest } = c;
    h.update(JSON.stringify(cRest) + '\0');
    hashRot(cr);
  }
  return toDigest32(h.digest());
});
const hashPartDigest = (project: Project, sm: SampleModel, catalog: Catalog | null, p: string, memo: IdentityMemo): Uint32Array => keptIn(memo.parts, p, () => {
  const shared = memo.shared, seat = sm.sample.seat?.(p) ?? undefined;
  const projOf = (): Buffer => keptIn(shared.projectParts, p, () => shaBuf({ id: p, facts: physicalFacts(project.occ.get(p)), connections: project.connectionsOf?.get(p) ?? [] }));
  const seatOf = (s: object): Buffer => keptIn(shared.seats, s, () => shaBuf(physicalFacts(s)));
  const solidOf = (solids: readonly SolidRef[]): Buffer => keptIn(shared.solidRefDigests, solids, () => shaBuf([solids, undefined]));
  if (catalog) {
    const solids = catalog.solids.get(p), why = catalog.missing.get(p);
    if (seat && solids && why === undefined) {
      const fast = shared.staticParts.get(p);
      if (fast?.seat === seat && fast.solids === solids) return fast.d;
      const d = bySeatSolids(shared.combinedParts, p, seat, solids, () => toDigest32(crypto.createHash('sha256').update(projOf()).update(SEP1_BUF).update(seatOf(seat)).update(SEP1_BUF).update(solidOf(solids)).digest()));
      if (!fast) shared.staticParts.set(p, { seat, solids, d });
      return d;
    }
    const catBuf: Buffer = solids !== undefined
      ? (why === undefined ? solidOf(solids) : keptIn(keptIn(shared.solidMissingDigests, solids, () => new Map()), why, () => shaBuf([solids, why])))
      : (why === undefined ? NULL_CAT_BUF : keptIn(shared.missingDigests, why, () => shaBuf([undefined, why])));
    const h = crypto.createHash('sha256').update(projOf());
    if (seat) h.update(SEP1_BUF).update(seatOf(seat)); else h.update(NUL_BUF);
    return toDigest32(h.update(SEP1_BUF).update(catBuf).digest());
  }
  return seat ? keptIn(keptIn(shared.nullCatParts, p, () => new WeakMap()), seat, () => toDigest32(crypto.createHash('sha256').update(projOf()).update(SEP1_BUF).update(seatOf(seat)).update(NUL_BUF).digest())) : toDigest32(projOf());
});
function identityWith(model: GraphModel, sm: SampleModel, id: string, catalog: Catalog | null, memo: IdentityMemo): string {
  identityCounters.computed++;
  const shared = memo.shared;
  const ops = playedOperations(sm, id);
  const node = sm.nodes.get(id);
  const wc = shared.wordCount ?? 0;
  const occIdx = shared.occIdx;
  const occNames = shared.occNames ?? [];
  const bits = (shared.scratchBits ??= new Uint32Array(wc)).fill(0);
  let extraSet: Set<string> | null = null;
  const addPart = (p: string): void => {
    const i = occIdx?.get(p);
    if (i !== undefined) setBit(bits, i);
    else (extraSet ??= new Set()).add(p);
  };
  const addArr = (arr: readonly string[], cacheIt: boolean): void => {
    if (arr.length <= 16) {
      for (let i = 0; i < arr.length; i++) addPart(arr[i] as string);
      return;
    }
    const hit = cacheIt ? presentInfoOf(arr, shared, memo.largePresent) : (arr.length <= SMALL_PRESENT_MAX ? shared.smallPresent : memo.largePresent).get(arr);
    if (!hit) {
      for (let i = 0; i < arr.length; i++) addPart(arr[i] as string);
      return;
    }
    for (let w = 0; w < wc; w++) bits[w] = (bits[w] as number) | (hit.bits[w] as number);
    for (let i = 0; i < hit.extra.length; i++) (extraSet ??= new Set()).add(hit.extra[i] as string);
  };
  for (const op of ops) {
    for (const p of op.movers) addPart(p);
    if (op.present.length) addArr(op.present, true);
  }
  for (const inst of node?.instances ?? []) {
    if (inst.startParts.length) addArr(inst.startParts, false);
    if (inst.baseParts.length) addArr(inst.baseParts, false);
    if (inst.partsAfter.length) addArr(inst.partsAfter, false);
    const present = sm.present?.get(`${id}|${inst.id}`);
    if (present?.size) extraSet = orSetInto(bits, present, shared, extraSet);
  }
  let hasBits = false;
  for (let w = 0; w < wc; w++) if (bits[w] !== 0) {
    hasBits = true;
    break;
  }
  const walkAt = memo.walk.get(id) ?? Math.max(0, model.walk.length - 1);
  let moverIdx: MoverIndex | null = null, maxEarlierWord = -1;
  if (walkAt > 0 && (hasBits || extraSet !== null)) {
    const idx = moverIdx = memo.moverIndex ??= buildMoverIndex(model, sm, memo);
    const opWalk = idx.opWalk;
    const eb = idx.earlierBits;
    const collect = (list: number[]): void => {
      for (let i = 0; i < list.length; i++) {
        const opIdx = list[i] as number;
        if ((opWalk[opIdx] as number) >= walkAt) break;
        const wi = opIdx >>> 5;
        eb[wi] = (eb[wi] as number) | (1 << (opIdx & 31));
        if (wi > maxEarlierWord) maxEarlierWord = wi;
      }
    };
    if (hasBits) {
      const mBits = idx.moverBits, byIdx = idx.byIdx;
      for (let wi = 0; wi < wc; wi++) {
        let w = (bits[wi] as number) & (mBits[wi] as number);
        if (w === 0) continue;
        for (const base = wi << 5; w !== 0;) {
          const low = w & -w;
          const list = byIdx[base + (31 - Math.clz32(low))];
          if (list) collect(list);
          w ^= low;
        }
      }
    }
    if (extraSet) for (const p of extraSet) {
      const list = idx.byPart.get(p);
      if (list) collect(list);
    }
  }
  const hash = crypto.createHash('sha256').update(`merkle-2\0${CHECKER_VERSION}\0${sm.sample.family}\0${memo.everyRotation ? '1' : '0'}\0`);
  let dBuf = shared.digestScratch ?? (shared.digestScratch = new Uint32Array(Math.max(256, occNames.length) * 8));
  if (ops.length) {
    const need = ops.length * 8;
    if (need > dBuf.length) dBuf = shared.digestScratch = ensureU32(dBuf, need);
    for (let i = 0; i < ops.length; i++) putD8(dBuf, i * 8, hashOpDigest(sm, ops[i] as Operation, memo));
    hash.update(u32Bytes(dBuf, need));
  }
  hash.update(SEP1_BUF);
  const headG = groundHeadBuf(memo.ground.get(id) ?? 'BOTTOM');
  if (moverIdx && maxEarlierWord >= 0) {
    const eb = moverIdx.earlierBits;
    const opList = moverIdx.ops;
    const opDigests = moverIdx.opDigests;
    const opGroundBuf = moverIdx.opGroundBuf;
    let gBuf = shared.groundScratch ?? (shared.groundScratch = Buffer.allocUnsafe(8192));
    let gOff = headG.length;
    let dOff = 0;
    if (gOff + 2 > gBuf.length) gBuf = shared.groundScratch = ensureBuf(gBuf, gOff + 2);
    gBuf.set(headG, 0);
    for (let wi = 0; wi <= maxEarlierWord; wi++) {
      let w = eb[wi] as number;
      if (w === 0) continue;
      eb[wi] = 0;
      for (const base = wi << 5; w !== 0;) {
        const low = w & -w, opIdx = base + (31 - Math.clz32(low));
        w ^= low;
        const d = opDigests[opIdx] ?? (opDigests[opIdx] = hashOpDigest(sm, opList[opIdx] as Operation, memo));
        const gb = opGroundBuf[opIdx] as Buffer;
        if (dOff + 8 > dBuf.length) dBuf = shared.digestScratch = ensureU32(dBuf, dOff + 8);
        putD8(dBuf, dOff, d);
        dOff += 8;
        if (gOff + gb.length + 2 > gBuf.length) gBuf = shared.groundScratch = ensureBuf(gBuf, gOff + gb.length + 2);
        gBuf.set(gb, gOff);
        gOff += gb.length;
      }
    }
    hash.update(u32Bytes(dBuf, dOff));
    gBuf[gOff++] = 0;
    gBuf[gOff++] = 1;
    hash.update(gBuf.subarray(0, gOff));
  } else {
    hash.update(headG);
    hash.update('\0\u0001');
  }
  if (node?.instances.length) {
    for (let i = 0; i < node.instances.length; i++) {
      const inst = node.instances[i] as Instance;
      if (i > 0) hash.update(SEP3_BUF);
      if (inst.origin.length) hash.update(inst.origin.join('\0'));
      hash.update(SEP2_BUF);
      if (inst.baseParts.length) hash.update(inst.baseParts.join('\0'));
      hash.update(SEP2_BUF);
      if (inst.startParts.length) hash.update(inst.startParts.join('\0'));
      hash.update(SEP2_BUF);
      if (inst.partsAfter.length) hash.update(inst.partsAfter.join('\0'));
    }
    hash.update(SEP3_BUF);
  }
  let copiesStr = '';
  if (sm.copies && node?.instances.length) {
    const copies: unknown[] = [];
    for (const inst of node.instances) {
      const iw = sm.copies.instances.get(instanceKey(id, inst.id));
      if (iw) copies.push({ instance: inst.id, of: iw.of, mapping: iw.mapping });
      if (inst.arrivals.length) for (const order of new Set(inst.arrivals.map(a => a.order))) {
        const ww = sm.copies.windows.get(windowKey(id, inst.id, order));
        if (ww) copies.push({ instance: inst.id, order, of: ww.of, mapping: ww.mapping });
      }
    }
    if (copies.length) copiesStr = physicalJson(copies);
  }
  hash.update('\u0001' + copiesStr + '\u0001');
  const extraSorted = extraSet ? [...extraSet].sort() : [];
  if (hasBits || extraSorted.length) {
    const partByIdx = memo.partByIdx;
    let dOff = 0, ei = 0;
    const pushPart = (d: Uint32Array): void => {
      if (dOff + 8 > dBuf.length) dBuf = shared.digestScratch = ensureU32(dBuf, dOff + 8);
      putD8(dBuf, dOff, d);
      dOff += 8;
    };
    if (hasBits) for (let wi = 0; wi < wc; wi++) {
      let w = bits[wi] as number;
      if (w === 0) continue;
      for (const base = wi << 5; w !== 0;) {
        const low = w & -w;
        const idx = base + (31 - Math.clz32(low));
        const name = occNames[idx] as string;
        w ^= low;
        while (ei < extraSorted.length && (extraSorted[ei] as string) < name) pushPart(hashPartDigest(model.project, sm, catalog, extraSorted[ei++] as string, memo));
        pushPart(partByIdx[idx] ?? (partByIdx[idx] = hashPartDigest(model.project, sm, catalog, name, memo)));
      }
    }
    while (ei < extraSorted.length) pushPart(hashPartDigest(model.project, sm, catalog, extraSorted[ei++] as string, memo));
    if (dOff > 0) hash.update(u32Bytes(dBuf, dOff));
  }
  if (!memo.everyRotation) {
    hash.update(SEP1_BUF);
    const rotBefore = sm.rotationsBefore?.get(id);
    const rotAfter = sm.rotationsAfter?.get(id);
    if (rotBefore?.size || rotAfter?.size) {
      const stepStates = (memo.steps.get(id) ?? []).map(k => sm.states?.get(k)).filter((s): s is NonNullable<typeof s> => !!s);
      const feedTurned = (rotations: ReadonlyMap<string, FrameRotation> | undefined, end: boolean): void => {
        if (!rotations?.size) {
          hash.update(SEP2_BUF);
          return;
        }
        const fb = shared.filterBits ??= new Uint32Array(wc);
        fb.set(bits);
        let fExtra: Set<string> | null = extraSet ? new Set(extraSet) : null;
        for (const s of stepStates) {
          fExtra = orSetInto(fb, end ? s.finish : s.start, shared, fExtra);
          if (s.hiddenInstalled?.size) fExtra = orSetInto(fb, s.hiddenInstalled, shared, fExtra);
          if (end && s.represented?.length) for (const r of s.represented) for (const copy of r.copies) for (const p of copy) {
            const i = occIdx?.get(p);
            if (i !== undefined) setBit(fb, i);
            else (fExtra ??= new Set()).add(p);
          }
        }
        feedRotMap(hash, rotations, fb, fExtra, memo);
      };
      feedTurned(rotBefore, false);
      feedTurned(rotAfter, true);
    }
  }
  return hash.digest('hex');
}

export interface PhysicalIssue {
  code: 'SWEEP_COLLISION' | 'CAD_GEOMETRY_GAP';
  join: string;
  sample: string;
  identity: string;
  proofIdentity: string;
  motionKeys: string[];
  message: string
  parts: string[];
  operation?: string;
  phase?: string;
  at?: number;
  operationIdentity?: string;
  formerIdentities?: string[];
  contactReason?: string;
  contactIdentity?: string
}
const legacyFindingIdentity = (issue: PhysicalIssue): string => physicalHash([
  { join: issue.join, sample: issue.sample, proofIdentity: issue.proofIdentity, motionKeys: issue.motionKeys },
  { code: issue.code, parts: issue.parts, ...(issue.operation !== undefined ? { operation: issue.operation } : {}), ...(issue.phase !== undefined ? { phase: issue.phase } : {}), ...(issue.at !== undefined ? { at: issue.at } : {}) },
]);
const findingIdentity = (issue: PhysicalIssue): string => issue.code !== 'SWEEP_COLLISION' || !issue.operationIdentity ? legacyFindingIdentity(issue)
  : physicalHash(['operation-finding-1', issue.join, issue.sample, issue.operationIdentity, issue.code, issue.parts, issue.operation, issue.phase, issue.at, issue.contactReason ?? null]);
export function physicalIssues(rows: ReturnType<typeof proofOf>): PhysicalIssue[] {
  return rows.flatMap(f => f.joins.flatMap(j => {
    const base = { join: j.join, sample: f.checkedAt, proofIdentity: j.identity, motionKeys: j.motionKeys };
    const make = (issue: Omit<PhysicalIssue, keyof typeof base | 'identity'>): PhysicalIssue => {
      const result = { ...base, ...issue, identity: '' };
      const former = j.formerIdentity ? legacyFindingIdentity({ ...result, proofIdentity: j.formerIdentity }) : null;
      return { ...result, identity: findingIdentity(result), ...(former ? { formerIdentities: [former] } : {}) };
    };
    if (j.status === 'proven') return [];
    if (j.status === 'collision') return [
      ...(j.collisions?.length ? j.collisions : [{ part: '', blocker: '', phase: '', at: 0 }]).map(c => {
        const issue = make({ code: 'SWEEP_COLLISION', parts: [c.mover ?? c.part, c.other ?? c.blocker].filter(Boolean), operation: c.operation ?? j.join, phase: c.phase, at: c.at, ...(c.operationIdentity ? { operationIdentity: c.operationIdentity } : {}), ...(c.contactIdentity ? { contactIdentity: c.contactIdentity } : {}), ...(c.reason ? { contactReason: c.reason } : {}), message: `${c.part} meets ${c.blocker} during ${c.phase} at ${c.at}${c.reason ? ': ' + c.reason : ''}` });
        return c.formerOperationIdentities?.length ? { ...issue, formerIdentities: [...c.formerOperationIdentities.map(id => findingIdentity({ ...issue, operationIdentity: id })), ...issue.formerIdentities ?? []] } : issue;
      }),
      ...(j.motionIncomplete ? [make({ code: 'CAD_GEOMETRY_GAP', parts: [], message: j.motionIncomplete })] : []),
    ];
    return [make({ code: 'CAD_GEOMETRY_GAP', parts: [], message: j.why ?? `Motion proof is ${j.status}` })];
  }));
}

export interface AcceptanceLookup {
  joinsById: ReadonlyMap<string, Join>;
  witnesses: () => readonly PhysicalIssue[]
}
interface IndexedAcceptance { index: number; acceptance: Acceptance }
interface WitnessIndex {
  byCodeId: Map<string, PhysicalIssue[]>;
  byFindingId: Map<string, { pos: number; issue: PhysicalIssue; legacyId: string }[]>
}
interface AcceptanceCache {
  byArray: WeakMap<Acceptance[], Map<string, IndexedAcceptance>>;
  witnessIndex?: WitnessIndex
}
const acceptanceCaches = new WeakMap<AcceptanceLookup, AcceptanceCache>();
const indexAcceptances = (list: Acceptance[]): Map<string, IndexedAcceptance> => {
  const byKey = new Map<string, IndexedAcceptance>();
  for (let i = 0; i < list.length; i++) {
    const a = list[i] as Acceptance;
    const k = `${a.code}\0${a.identity}`;
    if (!byKey.has(k)) byKey.set(k, { index: i, acceptance: a });
  }
  return byKey;
};
const buildWitnessIndex = (list: readonly PhysicalIssue[]): WitnessIndex => {
  const byCodeId = new Map<string, PhysicalIssue[]>();
  const byFindingId = new Map<string, { pos: number; issue: PhysicalIssue; legacyId: string }[]>();
  list.forEach((old, pos) => {
    if (old.formerIdentities?.length) keptIn(byCodeId, `${old.code}\0${old.identity}`, () => []).push(old);
    if (old.code === 'SWEEP_COLLISION' && old.operationIdentity) keptIn(byFindingId, findingIdentity(old), () => []).push({ pos, issue: old, legacyId: legacyFindingIdentity(old) });
  });
  return { byCodeId, byFindingId };
};
export function acceptanceLookup(model: GraphModel): AcceptanceLookup {
  let loaded: PhysicalIssue[] | undefined;
  const lookup: AcceptanceLookup = { joinsById: new Map(model.graph.joins.map(j => [j.id, j])), witnesses: () => loaded ??= physicalAcceptanceEvidence(model.graph.dataset, model.project.root) };
  acceptanceCaches.set(lookup, { byArray: new WeakMap() });
  return lookup;
}
export function acceptedPhysicalIssue(model: GraphModel, issue: PhysicalIssue, prior: PhysicalIssue[] = [], lookup?: AcceptanceLookup): { acceptance: Acceptance; acceptanceEvidence?: PhysicalIssue } | null {
  if (issue.code === 'CAD_GEOMETRY_GAP') return null;
  const acceptances = (lookup ? lookup.joinsById.get(issue.join) : model.graph.joins.find(j => j.id === issue.join))?.intent?.acceptances;
  if (!acceptances?.length) return null;
  const cache = lookup ? keptIn(acceptanceCaches, lookup, () => ({ byArray: new WeakMap<Acceptance[], Map<string, IndexedAcceptance>>() })) : null;
  const byKey = cache ? keptIn(cache.byArray, acceptances, () => indexAcceptances(acceptances)) : indexAcceptances(acceptances);
  let bestIdx = Infinity;
  let bestAcc: Acceptance | undefined;
  let bestEv: PhysicalIssue | undefined;
  const consider = (identity: string, ev: PhysicalIssue | undefined): void => {
    const hit = byKey.get(`${issue.code}\0${identity}`);
    if (hit && hit.index < bestIdx) {
      bestIdx = hit.index;
      bestAcc = hit.acceptance;
      bestEv = ev;
    }
  };
  consider(issue.identity, undefined);
  if (bestIdx > 0 && issue.formerIdentities?.length) for (const fid of issue.formerIdentities) consider(fid, issue);
  if (bestIdx > 0 && findingIdentity(issue) === issue.identity) {
    const wIndex = cache && lookup ? (cache.witnessIndex ??= buildWitnessIndex(lookup.witnesses())) : buildWitnessIndex(physicalAcceptanceEvidence(model.graph.dataset, model.project.root));
    for (const old of prior) if (old.code === issue.code && old.identity === issue.identity && old.formerIdentities?.length) for (const fid of old.formerIdentities) consider(fid, old);
    for (const old of wIndex.byCodeId.get(`${issue.code}\0${issue.identity}`) ?? []) for (const fid of old.formerIdentities ?? []) consider(fid, old);
    if (bestIdx > 0 && issue.code === 'SWEEP_COLLISION' && issue.operationIdentity) {
      consider(legacyFindingIdentity(issue), issue);
      for (const old of prior) if (old.code === 'SWEEP_COLLISION' && old.operationIdentity) {
        const fid = findingIdentity(old);
        if (fid === issue.identity || issue.formerIdentities?.includes(fid)) consider(legacyFindingIdentity(old), old);
      }
      const matched = [...new Set([issue.identity, ...(issue.formerIdentities ?? [])])].flatMap(id => wIndex.byFindingId.get(id) ?? []);
      if (matched.length > 1) matched.sort((a, b) => a.pos - b.pos);
      for (const item of matched) consider(item.legacyId, item.issue);
    }
  }
  return bestAcc ? { acceptance: bestAcc, ...(bestEv ? { acceptanceEvidence: bestEv } : {}) } : null;
}
function projectAcceptanceOf(model: GraphModel, issue: Pick<PhysicalIssue, 'code' | 'parts'>): ProjectAcceptance | null {
  if (issue.code !== 'SWEEP_COLLISION' || !model.graph.acceptances?.length) return null;
  const names = issue.parts.map(id => nameOf(model.project, realOf(id)));
  return model.graph.acceptances.find(r => r.components.some(c => names.some(name => globMatch(c, name)))) ?? null;
}
export function acceptedBy(model: GraphModel, issue: PhysicalIssue, lookup?: AcceptanceLookup): Said | null {
  const own = acceptedPhysicalIssue(model, issue, [], lookup);
  const wide = own ? null : projectAcceptanceOf(model, issue);
  return own ? saidOf(own.acceptance) : wide ? saidProjectWide(wide) : null;
}
const saidProjectWide = (wide: ProjectAcceptance): Said => ({ reason: wide.reason, projectWide: { name: wide.name, by: wide.by, on: wide.on } });
export interface Said {
  reason?: string;
  decision?: string;
  projectWide?: Pick<ProjectAcceptance, 'name' | 'by' | 'on'>
}
export const saidOf = (a: Acceptance): Said => ({ ...(a.reason ? { reason: a.reason } : {}), ...(a.decision ? { decision: a.decision } : {}) });

const vecKey = (v: Vec3): string => `${v[0]},${v[1]},${v[2]}`;
const boxKey = (b: Box | undefined | null): string => b ? `${b.min[0]},${b.min[1]},${b.min[2]},${b.max[0]},${b.max[1]},${b.max[2]}` : '';
interface PieceEval {
  sweepKey: SweepKey | null;
  open: boolean;
  gap?: string;
  collisions: { mover: string; other: string; phase: string; at: number; reason?: string }[]
}
export function proofOf(project: Project, model: GraphModel, unchecked: ReadonlyMap<string, string> = new Map(), catalogOf: (sm: SampleModel) => Catalog | null = sm => knownCatalog(project, geometrySample(sm)), only?: string | ReadonlySet<string>, onlyFamilies?: ReadonlySet<string>): { family: string; checkedAt: string; joins: JoinProof[] }[] {
  return withProofScope(() => {
    const wanted = only === undefined ? null : typeof only === 'string' ? new Set([only]) : only;
    const grounds = groundFacesOf(model);
    const held = handJoins(model.graph);
    const shared = identityShared(model, grounds, held);
    const wc = shared.wordCount ?? 0;
    const occNames = shared.occNames ?? [];
    const occIdx = shared.occIdx;
    const pieceCache = new Map<string, PieceEval>();
    const solidIds = new WeakMap<readonly SolidRef[], number>(), matKeys = new WeakMap<Mat, string>();
    let nextSolidId = 0;
    const solidIdOf = (list: readonly SolidRef[] | undefined): number => list?.length ? keptIn(solidIds, list, () => ++nextSolidId) : 0;
    const matKeyOf = (m: Mat | undefined): string => m ? keptIn(matKeys, m, () => `${(m[0] ?? []).join(',')};${(m[1] ?? []).join(',')};${(m[2] ?? []).join(',')}`) : '';
    const candBits = new Uint32Array(wc);
    const absentBits = new Uint32Array(wc);
    const sampleNoSolidBits = new Uint32Array(wc);
    const sampleBoxes = new Float64Array(occNames.length * 6);
    const sampleRawBoxes = new Array<Box | undefined>(occNames.length);
    const outerScope = proofScope.getStore() as ProofScope;
    const out: { family: string; checkedAt: string; joins: JoinProof[] }[] = [];
    const hitBox = (o: number, x0: number, y0: number, z0: number, x1: number, y1: number, z1: number): boolean =>
      (sampleBoxes[o + 3] as number) >= x0 && x1 >= (sampleBoxes[o] as number) && (sampleBoxes[o + 4] as number) >= y0 && y1 >= (sampleBoxes[o + 1] as number) && (sampleBoxes[o + 5] as number) >= z0 && z1 >= (sampleBoxes[o + 2] as number);
    try {
      for (const family of [...new Set(model.samples.map(m => m.sample.family))]) {
        if (onlyFamilies && !onlyFamilies.has(family)) continue;
        const sm = familyCheck(project, model, family);
        if (!sm) continue;
        if (outerScope.answers.size > 32768) {
          outerScope.answers.clear();
          outerScope.present.clear();
        }
        const familyRotMaps = new WeakMap<ReadonlyMap<string, FrameRotation>, RotMapInfo>();
        const familyPresent = new WeakMap<readonly string[], PresentInfo>();
        shared.familyRotMaps = familyRotMaps;
        shared.familyPresent = familyPresent;
        out.push(proofScope.run({ ...outerScope, boxes: new WeakMap(), turned: new WeakMap() }, () => {
          const label = familyLabel(family), catalog = catalogOf(sm);
          const identityOf = physicalIdentities(model, sm, catalog, false, shared);
          const formerOf = once(() => physicalIdentities(model, sm, catalog, true, shared));
          const steps = model.walk.filter(id => {
            const n = sm.nodes.get(id);
            return (!wanted || wanted.has(id)) && !!n?.exists && n.join.verb !== 'given' && n.join.verb !== 'reference';
          });
          if (!catalog) return { family: label, checkedAt: sm.sample.label, joins: steps.map(join => ({ join, identity: identityOf(join), motionKeys: [], status: unchecked.has(`${label}|${join}`) ? 'unchecked' as const : 'pending' as const, why: unchecked.get(`${label}|${join}`) ?? `${sm.sample.label}: its CAD solids have not been read yet (a proof reads them)` })) };
          sampleNoSolidBits.fill(0);
          for (let i = 0; i < occNames.length; i++) {
            const sol = catalog.solids.get(realOf(occNames[i] as string));
            const b = solidBox(sol);
            sampleRawBoxes[i] = b;
            if (!sol?.length || !b) {
              setBit(sampleNoSolidBits, i);
              continue;
            }
            const o = i * 6;
            sampleBoxes[o] = b.min[0];
            sampleBoxes[o + 1] = b.min[1];
            sampleBoxes[o + 2] = b.min[2];
            sampleBoxes[o + 3] = b.max[0];
            sampleBoxes[o + 4] = b.max[1];
            sampleBoxes[o + 5] = b.max[2];
          }
          const opIdentity = operationIdentities(project, sm, catalog, shared);
          const joins: JoinProof[] = [];
          const evalPiece = (piece: Piece): PieceEval => {
            const op = piece.op;
            if (!piece.movers.length || piece.movers.some(m => !catalog.solids.get(realOf(m))?.length)) return { sweepKey: keyOf(project, sm, catalog, piece), open: true, gap: `Required CAD solids are unavailable: ${missingSolidsText(project, sm, catalog, piece, specOf(project, catalog, piece))}`, collisions: [] };
            const hinge = op.hinge ? { axis: op.hinge.axis, origin: op.hinge.origin } : null;
            const end: Pose = { offset: sub(op.end.offset, op.frame), angle: op.end.angle };
            const rInfo = op.rotations?.size ? rotMapInfoOf(op.rotations, shared, familyRotMaps) : null;
            const rotOf = (id: string): FrameRotation | undefined => rInfo ? rotFromInfo(op.rotations as Map<string, FrameRotation>, rInfo, id, shared) : undefined;
            const boxOfPart = (id: string): Box | undefined => {
              const raw = solidBox(catalog.solids.get(realOf(id)));
              const r = rotOf(id);
              return raw && r ? turnedBox(raw, r.matrix) : raw;
            };
            const moverBoxes = piece.movers.map(m => boxOfPart(m) as Box);
            let u = poseBox(moverBoxes[0] as Box, hinge, end);
            for (let mi = 0; mi < moverBoxes.length; mi++) {
              const mb = moverBoxes[mi] as Box;
              if (mi > 0) u = unionBox(u, poseBox(mb, hinge, end));
              for (const ph of piece.phases) u = unionBox(u, sweptBoxOver(mb, hinge, ph));
            }
            const U = growBoxBy(u, SPATIAL_PAD_MM);
            const dispMap = op.displaced.length ? new Map(op.displaced) : EMPTY_DISPLACED;
            const moverSet = piece.movers.length === 1 ? null : new Set(piece.movers);
            const isMover = (c: string): boolean => moverSet ? moverSet.has(c) : c === piece.movers[0];
            const placedBox = (c: string): Box | undefined => {
              const b = boxOfPart(c);
              if (!b) return undefined;
              const d = dispMap.size ? dispMap.get(c) : undefined;
              return d ? shiftBox(b, d) : b;
            };
            const localCandidates: string[] = [], absentInPresent: string[] = [];
            if (op.present.length <= 32 || wc === 0) {
              for (const c of op.present) {
                if (isMover(c)) continue;
                if (!catalog.solids.get(realOf(c))?.length) {
                  absentInPresent.push(c);
                  continue;
                }
                const pb = placedBox(c);
                if (pb && boxesOverlap(pb, U)) localCandidates.push(c);
              }
            } else {
              const pInfo = presentInfoOf(op.present, shared, familyPresent);
              const [ux0, uy0, uz0] = U.min;
              const [ux1, uy1, uz1] = U.max;
              let invBoxes: (Box | null | undefined)[] | null = null;
              for (let w = 0; w < wc; w++) {
                const pw = pInfo.bits[w] as number;
                const absW = pw & (sampleNoSolidBits[w] as number);
                const solidW = pw & ~absW;
                absentBits[w] = absW;
                if (solidW === 0) {
                  candBits[w] = 0;
                  continue;
                }
                const rb = rInfo ? (rInfo.bits[w] as number) : 0, base = w << 5;
                let candW = 0;
                let unrotW = solidW & ~rb;
                let rotW = solidW & rb;
                while (unrotW !== 0) {
                  const low = unrotW & -unrotW;
                  unrotW ^= low;
                  if (hitBox((base + (31 - Math.clz32(low))) * 6, ux0, uy0, uz0, ux1, uy1, uz1)) candW |= low;
                }
                if (rotW !== 0) {
                  const rIds = (rInfo as RotMapInfo).ids;
                  const rotMap = op.rotations as Map<string, FrameRotation>;
                  while (rotW !== 0) {
                    const low = rotW & -rotW, idx = base + (31 - Math.clz32(low));
                    rotW ^= low;
                    const rid = rotIdAt(rotMap, rIds, idx, occNames[idx] as string, shared);
                    let ib = (invBoxes ??= [])[rid];
                    if (ib === undefined) {
                      const invMat = rotInvMatOf(rid, shared);
                      ib = invBoxes[rid] = invMat ? growBoxBy(transformedBox(U, invMat), 1e-3) : null;
                    }
                    if (ib !== null) {
                      if (hitBox(idx * 6, ib.min[0], ib.min[1], ib.min[2], ib.max[0], ib.max[1], ib.max[2])) candW |= low;
                    }
                    else {
                      const raw = sampleRawBoxes[idx];
                      if (raw && boxesOverlap(turnedBox(raw, (shared.rotRefs[rid] as FrameRotation).matrix), U)) candW |= low;
                    }
                  }
                }
                candBits[w] = candW;
              }
              if (dispMap.size) for (const [c, off] of dispMap) {
                if (isMover(c)) continue;
                const idx = occIdx?.get(c);
                if (idx === undefined) continue;
                const w = idx >>> 5, bit = 1 << (idx & 31);
                if (((pInfo.bits[w] as number) & bit) === 0 || ((sampleNoSolidBits[w] as number) & bit) !== 0) continue;
                const b = boxOfPart(c);
                candBits[w] = b && boxesOverlap(shiftBox(b, off), U) ? ((candBits[w] as number) | bit) : ((candBits[w] as number) & ~bit);
              }
              for (const m of piece.movers) {
                const idx = occIdx?.get(m);
                if (idx !== undefined) {
                  const w = idx >>> 5;
                  const bit = ~(1 << (idx & 31));
                  candBits[w] = (candBits[w] as number) & bit;
                  absentBits[w] = (absentBits[w] as number) & bit;
                }
              }
              const candExtra: string[] = [], absentExtra: string[] = [];
              for (const c of pInfo.extra) {
                if (isMover(c)) continue;
                if (!catalog.solids.get(realOf(c))?.length) {
                  absentExtra.push(c);
                  continue;
                }
                const pb = placedBox(c);
                if (pb && boxesOverlap(pb, U)) candExtra.push(c);
              }
              const mergeSorted = (src: Uint32Array, ex: string[], dst: string[], check: boolean): void => {
                if (ex.length > 1) ex.sort();
                let ei = 0;
                forEachBit(src, idx => {
                  const c = occNames[idx] as string;
                  if (check) {
                    const pb = placedBox(c);
                    if (!pb || !boxesOverlap(pb, U)) return;
                  }
                  while (ei < ex.length && (ex[ei] as string) < c) dst.push(ex[ei++] as string);
                  dst.push(c);
                });
                while (ei < ex.length) dst.push(ex[ei++] as string);
              };
              if (pInfo.isSorted) {
                mergeSorted(candBits, candExtra, localCandidates, true);
                mergeSorted(absentBits, absentExtra, absentInPresent, false);
              }
              else {
                const candSet = new Set<string>(candExtra), absentSet = new Set<string>(absentExtra);
                forEachBit(candBits, idx => {
                  const c = occNames[idx] as string;
                  const pb = placedBox(c);
                  if (pb && boxesOverlap(pb, U)) candSet.add(c);
                });
                forEachBit(absentBits, idx => { absentSet.add(occNames[idx] as string); });
                if (candSet.size || absentSet.size) for (const c of op.present) {
                  if (candSet.has(c)) localCandidates.push(c);
                  else if (absentSet.has(c)) absentInPresent.push(c);
                }
              }
            }
            const axis = op.threadAxis ?? (op.screw ? sm.sample.seat(op.movers[0] ?? '')?.fastener?.axis : undefined);
            const screwAxis = axis ? transformDir(rotOf(op.movers[0] ?? '')?.matrix ?? IDENTITY, axis) : null;
            const canStart = !(piece.relative || op.copy || SEATED_STARTS.has(op.kind) || !piece.phases.length);
            const turnsActive = Boolean(op.screw || looseFastener(op.fastenerState));
            const mKey = piece.movers.map(m => `${m}:${solidIdOf(catalog.solids.get(realOf(m)))}:${matKeyOf(rotOf(m)?.matrix)}`).join('|');
            const phKey = piece.phases.map(ph => `${ph.kind},${vecKey(ph.from.offset)},${ph.from.angle},${vecKey(ph.to.offset)},${ph.to.angle},${ph.permits.seat ? 1 : 0}${ph.permits.deflection ? 1 : 0}${ph.permits.thread ? 1 : 0}${ph.permits.boundedFlexure ? 1 : 0},${ph.weight},${ph.screwIn ? 1 : 0},${ph.label}`).join(';');
            const firstFastener = piece.movers.length === 1 ? sm.sample.seat(piece.movers[0] as string)?.fastener : undefined;
            const startKey = canStart ? `${vecKey(sub(op.start.offset, op.frame))},${op.start.angle},${op.kind === 'stack' && op.stack ? op.stack.screw : ''},${firstFastener ? vecKey(firstFastener.axis) : ''}` : '';
            const cKey = localCandidates.map(c => {
              const d = dispMap.size ? dispMap.get(c) : undefined;
              return `${c}:${solidIdOf(catalog.solids.get(realOf(c)))}:${d ? vecKey(d) : ''}:${matKeyOf(rotOf(c)?.matrix)}`;
            }).join('|');
            const aKey = absentInPresent.length ? absentInPresent.map(a => {
              const d = dispMap.size ? dispMap.get(a) : undefined;
              return `${a}:${boxKey(sm.sample.seat(a)?.box)}:${d ? vecKey(d) : ''}:${matKeyOf(rotOf(a)?.matrix)}:${catalog.missing.get(a) ?? ''}`;
            }).join('|') : '';
            const eqKey = `${mKey}\0${phKey}\0${piece.relative ? 1 : 0}\0${hinge ? `${vecKey(hinge.axis)}:${vecKey(hinge.origin)}` : ''}\0${vecKey(end.offset)},${end.angle}\0${screwAxis ? vecKey(screwAxis) : ''}\0${startKey}\0${turnsActive ? `1:${op.threadedOnto ?? ''}:${op.threadDriver ?? ''}` : '0'}\0${cKey}\0${aKey}`;
            let ev = pieceCache.get(eqKey);
            if (!ev) {
              const narrowPiece: Piece = { ...piece, op: { ...op, present: absentInPresent.length ? [...localCandidates, ...absentInPresent] : localCandidates } };
              const spec = specOf(project, catalog, narrowPiece);
              const k = sweepKeyOf(project, sm, catalog, narrowPiece, spec);
              if (!k) ev = { sweepKey: null, open: true, gap: `Required CAD solids are unavailable: ${missingSolidsText(project, sm, catalog, narrowPiece, spec)}`, collisions: [] };
              else if (!sweepsAny(k)) ev = { sweepKey: k, open: false, collisions: [] };
              else {
                const a = keptAnswer(project.dataset, k);
                if (!a) ev = { sweepKey: k, open: true, collisions: [] };
                else {
                  let pOpen = a.status !== 'clear' && !a.findings.length;
                  const pGap = pOpen ? 'The kept answer does not establish clearance' : undefined;
                  const plan = startPlan(sm, narrowPiece, spec, k, a);
                  const startStored = plan ? readAnswer(project.dataset, plan.key) as StartStored | null : null;
                  if (plan && !startStored?.inside) pOpen = true;
                  const cols: PieceEval['collisions'] = [
                    ...nearestFirst(a.findings).map(f => ({ mover: k.movers[f.m] ?? '', other: k.partners[f.p] ?? '', phase: piece.phases[f.phase]?.label ?? String(f.phase), at: f.at, ...(f.reason ? { reason: f.reason } : {}) })),
                    ...(plan && startStored?.inside ? startFindings(project, narrowPiece, plan.start, startKept(k, startStored)) : []).map(f => ({ mover: f.mover, other: f.blocker, phase: f.phase, at: f.atMm, ...(f.reason ? { reason: f.reason } : {}) })),
                  ];
                  ev = { sweepKey: k, open: pOpen, ...(pGap !== undefined ? { gap: pGap } : {}), collisions: cols };
                }
              }
              if (pieceCache.size >= MAX_PIECE_CACHE) pieceCache.delete(pieceCache.keys().next().value as string);
              pieceCache.set(eqKey, ev);
            }
            if (ev.collisions.length) keptIn(keptIn(outerScope.keys, piece, () => new WeakMap()), catalog, () => new WeakMap()).set(sm, { project, key: ev.sweepKey });
            return ev;
          };
          for (const id of steps) {
            const collisions: NonNullable<JoinProof['collisions']> = [], motionKeys: string[] = [];
            let open = false, gap: string | undefined;
            const pushCollision = (op: Operation, ids: KeptOperation | undefined, mover: string, other: string, phase: string, at: number, reason?: string, part = nameOf(project, mover), blocker = nameOf(project, other)): void => {
              collisions.push({ part, blocker, mover, other, operation: op.key, ...(ids ? { operationIdentity: ids.identity } : {}), contactIdentity: contactIdentity(project, sm, catalog, op, mover, other), ...(ids?.former.length ? { formerOperationIdentities: ids.former } : {}), phase, at, ...(reason ? { reason } : {}) });
            };
            for (const piece of guidedPieces(sm, id)) {
              const ev = evalPiece(piece);
              if (ev.sweepKey) motionKeys.push(ev.sweepKey.key);
              if (ev.open) open = true;
              if (ev.gap !== undefined) gap = ev.gap;
              if (ev.collisions.length) {
                const ids = opIdentity(piece.op);
                for (const f of ev.collisions) pushCollision(piece.op, ids, f.mover, f.other, f.phase, f.at, f.reason);
              }
            }
            const rotAfter = sm.rotationsAfter?.get(id);
            const rotAfterInfo = rotAfter?.size ? rotMapInfoOf(rotAfter, shared, familyRotMaps) : null;
            const bench = held.has(id) ? { crossings: [], undecided: new Map<Operation, { unread: string[]; turning: string[] }>() } : benchCrossings(sm, catalog, id, grounds.get(id), rotAfterInfo ? p => rotFromInfo(rotAfter as ReadonlyMap<string, FrameRotation>, rotAfterInfo, p, shared) : undefined);
            for (const c of bench.crossings) {
              const f = benchFinding(project, c, checkPhases(c.op));
              pushCollision(c.op, opIdentity(c.op), f.mover, f.blocker, f.phase, f.atMm, f.reason, f.moverPart, f.blockerPart);
            }
            if (bench.undecided.size) {
              open = true;
              gap ??= benchUndecided(project, [...bench.undecided.values()]);
            }
            const why = unchecked.get(`${label}|${id}`) ?? gap;
            const identity = identityOf(id);
            const old = collisions.length ? formerOf()(id) : identity;
            const base = { join: id, identity, motionKeys, ...(open ? { motionIncomplete: why ?? 'A required piece has no current motion proof' } : {}) };
            if (collisions.length) joins.push({ ...base, ...(old !== identity ? { formerIdentity: old } : {}), status: 'collision', collisions });
            else if (!open) joins.push({ ...base, status: 'proven' });
            else if (why) joins.push({ ...base, status: 'unchecked', why });
            else joins.push({ ...base, status: 'pending' });
          }
          return { family: label, checkedAt: sm.sample.label, joins };
        }));
      }
    } finally {
      shared.familyRotMaps = undefined;
      shared.familyPresent = undefined;
    }
    return out;
  });
}

export const testing = {
  absentParts, phasePairs, readWorkingBoxes, sweepWith, startInside, startPairs, startReason, poseBox, sweptBoxOver, turnReach, distances, piecesOf, keptAnswer, guidedPieces,
  specOf: (project: Project, catalog: Catalog, op: Operation) => specOf(project, catalog, { op, movers: op.movers, phases: checkPhases(op) }),
  mover: (g: BuildGeometry, hinge: HingeFrame | null, rotations?: Map<string, FrameRotation>) => createMover(g, hinge, rotations),
  keyOf: (project: Project, sm: SampleModel, catalog: Catalog, op: Operation, movers: string[]) => keyOf(project, sm, catalog, { op, movers, phases: checkPhases(op) }),
  startSpecOf: (sm: SampleModel, piece: Piece, spec: SweepSpec) => startSpecOf(sm, piece, spec),
  startPlan: (project: Project, sm: SampleModel, catalog: Catalog, piece: Piece, answer: StoredAnswer) => {
    const k = keyOf(project, sm, catalog, piece);
    return k ? startPlan(sm, piece, specOf(project, catalog, piece), k, answer) : null;
  },
  pieceKey: (project: Project, sm: SampleModel, catalog: Catalog, piece: Piece) => keyOf(project, sm, catalog, piece),
};
