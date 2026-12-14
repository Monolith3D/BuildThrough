import { realOf } from './tools.ts';
import { looseFastener, threadPartners } from './fastener.ts';
import { AsyncLocalStorage } from 'node:async_hooks';
import crypto from 'node:crypto';
import { deflectionMaxMm, deflectionPattern } from '../part_facts.ts';
import type { Project } from './project.ts';
import { familyLabel, modelsAt, withNarrationParticipants } from './project.ts';
import type { GraphModel, SampleModel } from './resolve.ts';
import { clearingDistance, dirText, partsText } from './resolve.ts';
import type { Instance } from './resolve.ts';
import { playedOperations } from './guide.ts';
import { instanceKey, windowKey } from './repeat.ts';
import type { Operation, Phase, Pose } from './operations.ts';
import { beforeLoweredFlexure, checkPhases, ownRotations, phasePose } from './operations.ts';
import type { FrameRotation } from './working.ts';
import { IDENTITY, transformedBox } from './working.ts';
import type { Box, Vec3 } from './vec.ts';
import { add, boxDistance, boxOf, boxesOverlap, cross, dot, invertRigid, len, mul, round, roundVec, scale, shiftBox, sub, transformDir, transformPoint, turnPoint, unionBox, unit } from './vec.ts';
import type { Mat } from '../numeric.ts';
import type { BuildGeometry, Catalog, DistanceBound, GeometryLane } from './engine.ts';
import { GeometryUnavailable, createMover, distanceAdvance, distanceBounds, distanceCommon, distanceDepth, distances, ensureMeshes, inLane, invalidateDesign, knownCatalog, laneCount, lanesFor, placementBounds, pointToSource, remainingMs, sessionInfo, solidCatalog, toSource, withGeometry } from './engine.ts';
export { closeSession, killSession, sessionInfo } from './engine.ts';
import type { StoredAnswer } from './answers.ts';
import { allAnswers, hasAnswer, readAnswer, writeAnswer } from './answers.ts';
import { benchPlane, groundFacesOf, handJoins, planeGap } from './ground.ts';
import type { BenchPlane } from './ground.ts';
import type { GizmoFace } from '../../core/gizmo-views.ts';
import { physicalAcceptanceEvidence } from './store.ts';
import type { Acceptance, Graph, ProjectAcceptance } from './model.ts';
import { globMatch } from './model.ts';

import { CHECKER_VERSION } from '../checker_version.ts';
export { CHECKER_VERSION };
const TOUCH_MM = 0.02;
const SEPARATION_MM = 0.3;
const MAX_PROBES = 160;
const MAX_BOUND_PROBES = 4000;
const SUPPORT_MM = 0.2;
const SEAT_FOLLOW_MM = 0.25;
const PRESS_FIT_MM = 0.5;
const ENTRY_FRACTION = 0.01;
const BOX_MARGIN_MM = 0.05;
const TRACE_SWEEP = !!process.env['JOINS_SWEEP_TRACE'];
const traceSweep = (row: Json): void => { process.stderr.write(JSON.stringify({ sweep: row }) + '\n'); };
const ACROSS_MM = 1;
const PINCH_MM3 = 0.1;
const START_STEP_MM = 0.1;
const START_CHECK = 'start-clear-1';
const BOUND_CAP_MM = 5;
const FINDING_GRACE_MS = 0;

type Json = Record<string, unknown>;

type SweepProof = 'opencascade' | 'solidcraft';
const sweepProof = (): SweepProof => process.env['SOLIDCRAFT_CLI'] ? 'solidcraft' : 'opencascade';
const isSwept = (proof: OpResult['proof']): boolean => proof === 'opencascade' || proof === 'solidcraft';

export interface Finding { mover: string; moverPart: string; blocker: string; blockerPart: string; phase: string; atMm: number; reason?: string; accepted?: Said }
export interface OpResult {
  instance: string; input: number; order: number; parts: string; kind: string
  status: 'clear' | 'collision' | 'unchecked' | 'accepted'
  proof: 'boxes' | SweepProof | 'none'
  findings: Finding[]
  seatPartners: { mover: string; partner: string }[]
  deflectionExcused: string[]
  threadExcused?: string[]
  probes: number
  boundProbes?: number
  reason?: string
  reused?: boolean
  unitParts?: { total: number; swept: number; reused: number; clearByBoxes: number }
}
export interface JoinSampleResult { join: string; sample: string; config: string; cached: boolean; ms: number; status: 'clear' | 'collision' | 'unchecked' | 'accepted'; arrivals: OpResult[]; notRun?: boolean }

interface HingeFrame { axis: Vec3; origin: Vec3 }

function poseBox(base: Box, hinge: HingeFrame | null, pose: Pose): Box {
  if (!hinge || Math.abs(pose.angle) < 1e-9) return shiftBox(base, pose.offset);
  const corners: Vec3[] = [];
  for (let k = 0; k < 8; k++) corners.push(turnPoint([k & 1 ? base.max[0] : base.min[0], k & 2 ? base.max[1] : base.min[1], k & 4 ? base.max[2] : base.min[2]], hinge.axis, hinge.origin, pose.angle));
  return shiftBox(boxOf(corners.map(c => ({ min: c, max: c }))), pose.offset);
}
function hingeReach(base: Box, hinge: HingeFrame): number {
  let r = 0;
  for (let k = 0; k < 8; k++) {
    const c: Vec3 = [k & 1 ? base.max[0] : base.min[0], k & 2 ? base.max[1] : base.min[1], k & 4 ? base.max[2] : base.min[2]];
    r = Math.max(r, len(cross(sub(c, hinge.origin), hinge.axis)));
  }
  return r;
}
function sweptBoxOver(base: Box, hinge: HingeFrame | null, phase: Phase): Box {
  let swept = unionBox(poseBox(base, hinge, phase.from), poseBox(base, hinge, phase.to));
  if (phase.kind === 'turn' && hinge) {
    const n = 16, reach = hingeReach(base, hinge);
    for (let k = 1; k < n; k++) swept = unionBox(swept, poseBox(base, hinge, phasePose(phase, k / n)));
    const chord = reach * Math.abs(phase.to.angle - phase.from.angle) / n;
    swept = { min: sub(swept.min, [chord, chord, chord]), max: add(swept.max, [chord, chord, chord]) };
  }
  return swept;
}

const pairKey = (m: string, c: string): string => `${m}|${c}`;

export interface Probe {
  measure(poses: Map<string, Pose>, pairs: [string, string][]): Promise<Map<string, number>>
  bound?(poses: Map<string, Pose>, pairs: [string, string][], within?: number, decide?: boolean): Promise<Map<string, number | DistanceBound>>
  advance?(from: Map<string, Pose>, to: Map<string, Pose>, pairs: [string, string][], starts: number[], continues: (Json | null)[], turn?: { axis: Vec3; origin: Vec3; angle: number }): Promise<{ events: Map<string, AdvanceEvent>; calls: number }>
  depth?(poses: Map<string, Pose>, pairs: [string, string][]): Promise<Map<string, number>>
  common?(poses: Map<string, Pose>, pairs: [string, string][]): Promise<Map<string, { volume: number; small: number; area?: number }>>
  others?: () => readonly Probe[]
  warm?(): void
}
export interface AdvanceEvent { kind: 'apart' | 'within' | 'undecided' | 'paused' | 'bare'; at: number; continuation?: Json }
export interface SweepSpec {
  movers: string[]
  present: string[]
  displaced: Map<string, Vec3>
  phases: Phase[]
  hinge: HingeFrame | null
  box: (id: string) => Box | undefined
  turnsInto: ReadonlySet<string>
  deflects: (mover: string, partner: string) => boolean
  flexureMaxMm?: (mover: string, partner: string) => number | undefined
  deflectionMaxMm?: (mover: string, partner: string) => number | undefined
  deadline?: number
  end?: Pose
}
interface SweepAnswer {
  status: 'clear' | 'collision' | 'unchecked'
  proof: 'boxes' | SweepProof
  probes: number
  bounds?: number
  findings: { mover: string; partner: string; phase: number; at: number; reason?: string }[]
  seat: [string, string][]
  deflection: [string, string][]
  thread: [string, string][]
  reason?: string
}

function phasePairs(spec: SweepSpec, phase: Phase): [string, string][] {
  const pairs: [string, string][] = [];
  const movers = new Set(spec.movers), partners = new Map<string, Box | undefined>();
  for (const m of spec.movers) {
    const box = spec.box(m);
    if (!box) continue;
    const swept = sweptBoxOver(box, spec.hinge, phase);
    for (const c of spec.present) {
      if (movers.has(c)) continue;
      if (!partners.has(c)) {
        const box = spec.box(c);
        partners.set(c, box ? shiftBox(box, spec.displaced.get(c) ?? [0, 0, 0]) : undefined);
      }
      const other = partners.get(c);
      if (other && boxesOverlap(swept, other, BOX_MARGIN_MM)) pairs.push([m, c]);
    }
  }
  return pairs;
}

const ZERO_POSE: Pose = { offset: [0, 0, 0], angle: 0 };

function contactCandidates(spec: SweepSpec): [string, string][] {
  const end = spec.end ?? ZERO_POSE, out: [string, string][] = [];
  for (const m of spec.movers) {
    const box = spec.box(m);
    if (!box) continue;
    const at = poseBox(box, spec.hinge, end);
    for (const c of spec.present) {
      if (spec.movers.includes(c)) continue;
      const other = spec.box(c);
      if (other && boxDistance(at, shiftBox(other, spec.displaced.get(c) ?? [0, 0, 0])) <= SUPPORT_MM) out.push([m, c]);
    }
  }
  return out;
}

export const sweepWith = (spec: SweepSpec, probe: Probe): Promise<SweepAnswer> => sweepPhases(spec, probe);

async function sweepPhases(spec: SweepSpec, probe: Probe): Promise<SweepAnswer> {
  const all = spec.phases.map(ph => phasePairs(spec, ph));
  if (!all.some(p => p.length)) return { status: 'clear', proof: 'boxes', probes: 0, bounds: 0, findings: [], seat: [], deflection: [], thread: [] };
  const findings: SweepAnswer['findings'] = [];
  const seatPairs = new Map<string, [string, string]>();
  const deflected = new Map<string, [string, string]>();
  const threaded = new Map<string, [string, string]>();
  const poses = new Map<string, Pose>();
  for (const [c, off] of spec.displaced) poses.set(c, { offset: off, angle: 0 });
  const at = (pose: Pose): Map<string, Pose> => { const out = new Map(poses); for (const m of spec.movers) out.set(m, pose); return out; };
  const moverReach = new Map<string, number>();
  let partnerReach = new Map<string, number>();
  let probes = 0, boundCalls = 0, sweptCalls = 0;
  let unchecked: string | undefined;
  let graceUntil: number | undefined;
  const found = (f: SweepAnswer['findings'][number]): void => { findings.push(f); graceUntil ??= performance.now() + FINDING_GRACE_MS; };
  const lateReason = (where: string): string | undefined => {
    if (spec.deadline !== undefined && performance.now() > spec.deadline) return `the time budget ran out in ${where} after ${probes} exact and ${boundCalls + sweptCalls} bound probes`;
    if (graceUntil !== undefined && performance.now() > graceUntil) return `the rest of the operation was not swept after its first collision, in ${where}`;
    return undefined;
  };
  let exactPerPair = new Map<string, number>(), boundPerPair = new Map<string, number>();
  const settle = async (posed: Map<string, Pose>, pairs: [string, string][], limit: number, asked?: Map<string, number | DistanceBound>): Promise<Map<string, { within: boolean; d: number }>> => {
    const out = new Map<string, { within: boolean; d: number }>();
    let exactFor = pairs;
    if (probe.bound && pairs.length) {
      const b = asked ?? await probe.bound(posed, pairs, limit);
      if (TRACE_SWEEP) for (const pr of pairs) traceSweep({ what: 'bound', pair: pr, limit, at: posed.get(spec.movers[0] ?? '') ?? null, bound: b.get(pairKey(...pr)) ?? null });
      boundCalls++;
      exactFor = [];
      for (const pr of pairs) {
        const k = pairKey(...pr), raw = b.get(k);
        const x = typeof raw === 'number' ? { lb: raw, ub: Infinity, overlap: false } : raw;
        boundPerPair.set(k, (boundPerPair.get(k) ?? 0) + 1);
        if (!x || x.unresolved) exactFor.push(pr);
        else if (x.overlap || x.ub <= limit) out.set(k, { within: true, d: 0 });
        else if (x.lb > limit) out.set(k, { within: false, d: x.lb });
        else exactFor.push(pr);
      }
    }
    if (exactFor.length) {
      const exact = await probe.measure(posed, exactFor);
      probes++;
      for (const pr of exactFor) {
        const k = pairKey(...pr);
        exactPerPair.set(k, (exactPerPair.get(k) ?? 0) + 1);
        const d = exact.get(k);
        if (TRACE_SWEEP) traceSweep({ what: 'exact', pair: pr, limit, d });
        if (d === undefined) throw new GeometryUnavailable(`no distance for ${pr[0]} and ${pr[1]}`);
        out.set(k, { within: d <= limit, d });
      }
    }
    return out;
  };
  const inOrder = async <T>(first: number, next: (u: number) => number | null, look: (p: Probe, u: number) => Promise<T>, use: (u: number, seen: T) => Promise<boolean>): Promise<void> => {
    const ahead: { u: number; answer: Promise<{ v: T } | { error: unknown } | null> }[] = [];
    let u: number | null = first, width = 1, asked = 0;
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
        const head = ahead.shift() as (typeof ahead)[number];
        const got = await head.answer;
        if (got && 'error' in got) throw got.error;
        if (!await use(head.u, got ? got.v : await look(probe, head.u))) return;
        width++;
        fill();
      }
    } finally { for (const left of ahead) unread(left.answer); }
  };
  for (let pi = 0; pi < spec.phases.length && !unchecked; pi++) {
    const phase = spec.phases[pi] as Phase;
    const pairs = all[pi] ?? [];
    if (!pairs.length) continue;
    exactPerPair = new Map();
    boundPerPair = new Map();
    partnerReach = new Map();
    const span = phase.kind === 'line' ? len(sub(phase.to.offset, phase.from.offset)) : Math.abs(phase.to.angle - phase.from.angle);
    const poseAt = (u: number): Pose => phasePose(phase, span > 0 ? Math.min(1, u / span) : 0);
    const axisAt = phase.kind === 'turn' && spec.hinge ? { axis: spec.hinge.axis, origin: add(spec.hinge.origin, phase.from.offset) } : null;
    const travel = phase.kind === 'turn' ? len(sub(phase.to.offset, phase.from.offset)) : 0;
    const coupled = travel > 1e-6;
    if (coupled && (!axisAt || !(span > 0))) { unchecked = `${phase.label}: a coupled turn needs a hinge and a nonzero angle`; break; }
    const perRadian = coupled ? travel / span : 0;
    const radius = (m: string, c: string, dist: number): number => {
      if (!axisAt) return 1;
      let rm = moverReach.get(m);
      if (rm === undefined) { const b = spec.box(m); rm = b && spec.hinge ? hingeReach(b, spec.hinge) : Infinity; moverReach.set(m, rm); }
      if (coupled) return Math.max(1e-6, rm + perRadian);
      let rc = partnerReach.get(c);
      if (rc === undefined) { const b = spec.box(c); rc = b ? hingeReach(shiftBox(b, spec.displaced.get(c) ?? [0, 0, 0]), axisAt) : Infinity; partnerReach.set(c, rc); }
      return Math.max(1e-6, Math.min(rm, rc + dist));
    };
    const live = new Map<string, [string, string]>(pairs.map(pr => [pairKey(...pr), pr]));
    if (phase.kind === 'line' && span > 0 && phase.from.angle === phase.to.angle) {
      for (const [key, [m, c]] of live) {
        const moving = spec.box(m), fixed = spec.box(c);
        if (!moving || !fixed) continue;
        const swept = sweptBoxOver(moving, spec.hinge, phase);
        const other = shiftBox(fixed, spec.displaced.get(c) ?? [0, 0, 0]);
        if ([0, 1, 2].some(i => phase.from.offset[i] === phase.to.offset[i]
          && (swept.max[i] === other.min[i] || other.max[i] === swept.min[i]))) live.delete(key);
      }
    }
    const safeUntil = new Map<string, number>();
    const seatSwept = new Map<string, number>();
    const lineDir = phase.kind === 'line' && span > 0 ? scale(sub(phase.to.offset, phase.from.offset), 1 / span) : null;
    const followOf = (pr: [string, string]): number => {
      const along = (b: Box | undefined): number => b ? (lineDir ? [0, 1, 2].reduce((sum, i) => sum + ((b.max[i] as number) - (b.min[i] as number)) * Math.abs(lineDir[i] as number), 0) : Math.max(...[0, 1, 2].map(i => (b.max[i] as number) - (b.min[i] as number)))) : Infinity;
      const mm = Math.min(SEAT_FOLLOW_MM, Math.max(TOUCH_MM, Math.min(along(spec.box(pr[0])), along(spec.box(pr[1]))) / 2));
      return mm / (axisAt ? Math.max(1e-6, radius(pr[0], pr[1], Infinity)) : 1);
    };
    const graze = async (pr: [string, string], u0: number): Promise<{ kind: 'entry'; at: number; overlap?: string } | { kind: 'left'; at: number; d: number } | { kind: 'end' } | { kind: 'unchecked'; why: string }> => {
      if (!probe.depth || !probe.common) return { kind: 'entry', at: u0 };
      const k = pairKey(...pr), step = followOf(pr);
      type Common = { volume: number; small: number; area?: number };
      const entered = (c: Common): boolean => {
        const thickness = c.volume <= 0 ? 0 : (c.area ?? 0) > 0 ? 2 * c.volume / (c.area as number) : Infinity;
        return thickness > TOUCH_MM || c.volume > ENTRY_FRACTION * c.small;
      };
      const unmade = (c: Common | undefined): boolean => !c || c.volume < 0 || c.small <= 0 || (c.area ?? 0) < 0;
      const look = async (p: Probe, u: number): Promise<{ depth: number; c?: Common | undefined; b?: Map<string, number | DistanceBound> }> => {
        const posed = at(poseAt(u));
        const depth = (await (p.depth as NonNullable<Probe['depth']>)(posed, [pr])).get(k) ?? -1;
        if (depth < 0 || depth > TOUCH_MM) return { depth };
        const c = (await (p.common as NonNullable<Probe['common']>)(posed, [pr])).get(k);
        if (unmade(c) || entered(c as Common) || !(u > u0) || !p.bound) return { depth, c };
        return { depth, c, b: await p.bound(posed, [pr], TOUCH_MM) };
      };
      let out: Awaited<ReturnType<typeof graze>> = { kind: 'end' };
      await inOrder(u0, u => u >= span ? null : Math.min(span, u + step), look, async (u, seen) => {
        const late = lateReason(phase.label);
        if (late) { out = { kind: 'unchecked', why: late }; return false; }
        const depth = seen.depth;
        boundCalls++;
        if (depth < 0) { out = { kind: 'unchecked', why: `${phase.label}: whether ${pr[0]} enters ${pr[1]} cannot be judged (a part without a tessellation)` }; return false; }
        if (depth > TOUCH_MM) { out = { kind: 'entry', at: u0, overlap: `overlapping at least ${round(depth, 3)} mm deep` }; return false; }
        const c = seen.c;
        probes++;
        if (TRACE_SWEEP) traceSweep({ what: 'graze', phase: phase.label, pair: pr, u, depth, common: c ?? null });
        if (unmade(c)) { out = { kind: 'unchecked', why: `${phase.label}: the common volume of ${pr[0]} and ${pr[1]} could not be made` }; return false; }
        if (entered(c as Common)) { out = { kind: 'entry', at: u0, overlap: `${round((c as Common).volume, 3)} mm3 of common material` }; return false; }
        if (u > u0) {
          const r = (await settle(at(poseAt(u)), [pr], TOUCH_MM, seen.b)).get(k);
          if (r && !r.within) { out = { kind: 'left', at: u, d: r.d }; return false; }
        }
        if (u >= span) { out = { kind: 'end' }; return false; }
        return true;
      });
      return out;
    };
    const resume = (pr: [string, string], u: number, d: number): number => u + (d - TOUCH_MM / 2) / radius(pr[0], pr[1], d);
    const entry = (pr: [string, string], g: { overlap?: string }, at: number): void => {
      found({ mover: pr[0], partner: pr[1], phase: pi, at, ...(g.overlap ? { reason: g.overlap } : {}) });
    };
    for (const [k, [m, c]] of [...live]) {
      const maxMm = phase.permits.boundedFlexure ? spec.flexureMaxMm?.(m, c) : spec.deflectionMaxMm?.(m, c);
      const boundedFlexure = !phase.permits.boundedFlexure || maxMm !== undefined;
      if (phase.permits.deflection && spec.deflects(m, c) && boundedFlexure) {
        if (maxMm !== undefined) {
          if (!probe.depth) { unchecked = `${phase.label}: bounded deflection needs overlap depth geometry`; break; }
          const step = Math.min(followOf([m, c]), maxMm / (4 * (axisAt ? radius(m, c, Infinity) : 1)));
          for (let u = 0; ; u = Math.min(span, u + step)) {
            if (boundCalls >= MAX_BOUND_PROBES) { unchecked = `${phase.label}: bounded deflection exceeded the overlap-depth probe budget`; break; }
            const late = lateReason(phase.label);
            if (late) { unchecked = late; break; }
            const depth = (await probe.depth(at(poseAt(u)), [[m, c]])).get(k) ?? -1;
            boundCalls++;
            if (depth < 0) { unchecked = `${phase.label}: bounded deflection overlap depth could not be measured`; break; }
            if (depth > maxMm + 1e-9) {
              found({ mover: m, partner: c, phase: pi, at: round(phase.kind === 'line' ? u : u * 180 / Math.PI, 2), reason: `exceeding declared deflection: ${round(depth, 3)} mm overlap exceeds maxMm ${maxMm} mm` });
              break;
            }
            if (u >= span) { deflected.set(k, [m, c]); break; }
          }
        } else deflected.set(k, [m, c]);
        live.delete(k);
        continue;
      }
      if (phase.permits.thread && spec.turnsInto.has(c)) { threaded.set(k, [m, c]); live.delete(k); }
    }
    if (phase.permits.seat && live.size) {
      const start = poseAt(0);
      const near = [...live.values()].filter(([m, c]) => {
        const a = spec.box(m), b = spec.box(c);
        return !!a && !!b && boxDistance(poseBox(a, spec.hinge, start), shiftBox(b, spec.displaced.get(c) ?? [0, 0, 0])) <= TOUCH_MM;
      });
      const touching: [string, string][] = [];
      if (near.length) {
        const seat = await settle(at(start), near, TOUCH_MM);
        for (const pr of near) {
          const k = pairKey(...pr), r = seat.get(k);
          if (!r) continue;
          if (r.within) touching.push(pr);
          else safeUntil.set(k, (r.d - TOUCH_MM / 2) / radius(pr[0], pr[1], r.d));
        }
      }
      if (touching.length && span > 0) {
        const reach = phase.kind === 'line' ? 1 : Math.max(1e-6, ...touching.map(([m]) => { const b = spec.box(m); return b && spec.hinge ? hingeReach(b, spec.hinge) : 1; })) + perRadian;
        const uh = Math.min(span, SEPARATION_MM / reach);
        const out = await settle(at(poseAt(uh)), touching, TOUCH_MM / 2);
        let departing: [string, string][] = [];
        let partners: [string, string][] = [];
        for (const pr of touching) {
          const k = pairKey(...pr), r = out.get(k);
          if (!r) continue;
          live.delete(k);
          if (r.within) partners.push(pr); else departing.push(pr);
        }
        const contactAt = async (u: number, list: [string, string][], asked?: Map<string, number | DistanceBound>): Promise<Map<string, { within: boolean; d: number }>> => {
          if (!probe.bound) return settle(at(poseAt(u)), list, TOUCH_MM);
          const b = asked ?? await probe.bound(at(poseAt(u)), list, TOUCH_MM, true);
          boundCalls++;
          const unfinished = list.filter(pr => {
            const raw = b.get(pairKey(...pr));
            return typeof raw === 'object' && raw.unresolved;
          });
          const exact = unfinished.length ? await settle(at(poseAt(u)), unfinished, TOUCH_MM, b) : new Map<string, { within: boolean; d: number }>();
          return new Map(list.map(pr => {
            const k = pairKey(...pr), raw = b.get(k), x = typeof raw === 'number' ? { lb: raw, ub: Infinity, overlap: false } : raw;
            boundPerPair.set(k, (boundPerPair.get(k) ?? 0) + 1);
            return [k, exact.get(k) ?? (!x || x.overlap || x.lb <= TOUCH_MM ? { within: true, d: 0 } : { within: false, d: x.lb })];
          }));
        };
        const leaves = (pr: [string, string], u: number, d: number): void => {
          const k = pairKey(...pr);
          live.set(k, pr);
          safeUntil.set(k, u + (d - TOUCH_MM / 2) / radius(pr[0], pr[1], d));
          seatSwept.set(k, u);
        };
        const step = (TOUCH_MM / 2) / reach;
        const contactLook = (p: Probe, u: number, list: [string, string][]): Promise<Map<string, number | DistanceBound> | undefined> =>
          probe.bound && p.bound ? p.bound(at(poseAt(u)), list, TOUCH_MM, true) : Promise.resolve(undefined);
        if (departing.length && step < uh - 1e-12) await inOrder(step, u => u + step < uh - 1e-12 ? u + step : null, (p, u) => contactLook(p, u, departing), async (u, b) => {
          const late = lateReason(phase.label);
          if (late) { unchecked = late; return false; }
          const res = await contactAt(u, departing, b);
          const still: [string, string][] = [];
          for (const pr of departing) {
            const r = res.get(pairKey(...pr));
            if (!r || r.within) still.push(pr); else leaves(pr, u, r.d);
          }
          departing = still;
          return departing.length > 0;
        });
        if (unchecked) break;
        for (const pr of departing) leaves(pr, uh, (out.get(pairKey(...pr)) as { d: number }).d);
        if (partners.length && probe.depth) {
          const seatDepth = new Map<string, number>();
          for (const u of [0, uh / 2, uh]) {
            const d = await probe.depth(at(poseAt(u)), partners);
            boundCalls++;
            for (const pr of partners) { const k = pairKey(...pr), v = d.get(k) ?? -1, was = seatDepth.get(k); seatDepth.set(k, was === undefined ? v : v < 0 || was < 0 ? -1 : Math.max(was, v)); }
          }
          const follow = Math.min(...partners.map(followOf));
          const seatCommon = probe.common ? await probe.common(at(poseAt(0)), partners) : undefined;
          const fitLook = (p: Probe, u: number, list: [string, string][]) => Promise.all([(p.depth as NonNullable<Probe['depth']>)(at(poseAt(u)), list), contactLook(p, u, list), seatCommon && p.common ? p.common(at(poseAt(u)), list) : undefined]);
          await inOrder(Math.min(span, follow), u => u >= span ? null : Math.min(span, u + follow), (p, u) => fitLook(p, u, partners), async (u, [depth, asked, common]) => {
            const late = lateReason(phase.label);
            if (late) { unchecked = late; return false; }
            const res = await contactAt(u, partners, asked);
            boundCalls++;
            const still: [string, string][] = [];
            for (const pr of partners) {
              const k = pairKey(...pr), d0 = seatDepth.get(k) ?? 0, du = depth.get(k) ?? 0, r = res.get(k);
              if (TRACE_SWEEP) traceSweep({ what: 'fit', phase: phase.label, pair: pr, u, seatDepth: d0, depth: du, contact: r ?? null });
              if (d0 < 0 || du < 0) { unchecked = `${phase.label}: the fit of ${pr[0]} and ${pr[1]} cannot be judged (a part without a tessellation)`; break; }
              const c0 = seatCommon?.get(k), cu = common?.get(k);
              if (c0 && cu && c0.volume >= 0 && cu.volume > c0.volume + ENTRY_FRACTION * cu.small) { found({ mover: pr[0], partner: pr[1], phase: pi, at: round(phase.kind === 'line' ? u : u * 180 / Math.PI, 2), reason: `${round(cu.volume, 3)} mm3 of common material, ${round(c0.volume, 3)} at its seat` }); continue; }
              if (du > d0 + PRESS_FIT_MM) {
                const fine = follow / 4;
                const around = [-3, -2, -1, 0, 1, 2, 3].map(n => u + n * fine).filter(x => x > 0 && x <= span + 1e-12);
                const looks: { x: number; deep: boolean }[] = [];
                for (const x of around) {
                  const v = x === u ? du : ((await (probe.depth as NonNullable<Probe['depth']>)(at(poseAt(x)), [pr])).get(k) ?? -1);
                  if (x !== u) boundCalls++;
                  if (TRACE_SWEEP) traceSweep({ what: 'fit-closer', phase: phase.label, pair: pr, u: x, seatDepth: d0, depth: v });
                  looks.push({ x, deep: v > d0 + PRESS_FIT_MM });
                }
                const twice = looks.findIndex((l, i) => l.deep && looks[i + 1]?.deep);
                if (twice >= 0) { const first = (looks[twice] as { x: number }).x; found({ mover: pr[0], partner: pr[1], phase: pi, at: round(phase.kind === 'line' ? first : first * 180 / Math.PI, 2) }); continue; }
                unchecked = `${phase.label}: ${pr[0]} is deeper into ${pr[1]} than a press fit beyond its seat at one look (${round(phase.kind === 'line' ? u : u * 180 / Math.PI, 2)} ${phase.kind === 'line' ? 'mm' : 'degrees'} out) and not at the looks around it: not resolved, so not cleared`;
                break;
              }
              if (r && !r.within) { leaves(pr, u, r.d); continue; }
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
    if ((phase.kind === 'line' || (axisAt && !coupled)) && probe.advance && live.size && span > 0) {
      const from = poseAt(0), to = poseAt(span);
      const turnOf = axisAt ? { axis: axisAt.axis, origin: axisAt.origin, angle: to.angle - from.angle } : undefined;
      const unit = (x: number): number => round(phase.kind === 'line' ? x : x * 180 / Math.PI, 2);
      let pending = new Map<string, number>(), continuing = new Map<string, Json>();
      for (const k of live.keys()) pending.set(k, Math.min(span, Math.max(seatSwept.get(k) ?? 0, safeUntil.get(k) ?? 0)));
      const bare = new Set<string>();
      while (pending.size) {
        const late = lateReason(phase.label);
        if (late) { unchecked = late; break; }
        const keys = [...pending.keys()];
        const pairsNow = keys.map(k => live.get(k) as [string, string]);
        const { events, calls } = await probe.advance(at(from), at(to), pairsNow, keys.map(k => (pending.get(k) ?? 0) / span), keys.map(k => continuing.get(k) ?? null), turnOf);
        sweptCalls += calls;
        const next = new Map<string, number>();
        continuing = new Map();
        const exactAt = new Map<number, string[]>();
        for (const k of keys) {
          const ev = events.get(k), pr = live.get(k) as [string, string];
          if (!ev) throw new GeometryUnavailable(`no advancement for ${pr[0]} and ${pr[1]}`);
          if (TRACE_SWEEP) traceSweep({ what: 'advance', phase: phase.label, pair: pr, from: pending.get(k), event: ev });
          const uk = Math.min(span, ev.at * span);
          if (ev.kind === 'apart') { live.delete(k); continue; }
          if (ev.kind === 'within') {
            const g = await graze(pr, uk);
            if (g.kind === 'unchecked') { unchecked = g.why; break; }
            if (g.kind === 'entry') { live.delete(k); entry(pr, g, unit(g.at)); continue; }
            if (g.kind === 'end') { live.delete(k); continue; }
            const nu = resume(pr, g.at, g.d);
            if (nu > span) live.delete(k); else next.set(k, nu);
            continue;
          }
          if (ev.kind === 'paused') { next.set(k, uk); if (ev.continuation) continuing.set(k, ev.continuation); continue; }
          if (ev.kind === 'bare') { bare.add(k); continue; }
          exactAt.set(uk, [...(exactAt.get(uk) ?? []), k]);
        }
        if (unchecked) break;
        for (const [uk, ks] of exactAt) {
          const over = ks.find(k => (exactPerPair.get(k) ?? 0) >= MAX_PROBES);
          if (over) { const pr = live.get(over) as [string, string]; unchecked = `${phase.label}: ${pr[0]} and ${pr[1]} needed more than ${MAX_PROBES} exact probes`; break; }
          const prs = ks.map(k => live.get(k) as [string, string]);
          const exact = await probe.measure(at(poseAt(uk)), prs);
          probes++;
          for (const k of ks) {
            const pr = live.get(k) as [string, string], d = exact.get(k);
            exactPerPair.set(k, (exactPerPair.get(k) ?? 0) + 1);
            if (TRACE_SWEEP) traceSweep({ what: 'exact', pair: pr, limit: TOUCH_MM, d });
            if (d === undefined) throw new GeometryUnavailable(`no distance for ${pr[0]} and ${pr[1]}`);
            if (d <= TOUCH_MM) {
              const g = await graze(pr, uk);
              if (g.kind === 'unchecked') { unchecked = g.why; break; }
              if (g.kind === 'entry') { live.delete(k); entry(pr, g, unit(g.at)); continue; }
              if (g.kind === 'end') { live.delete(k); continue; }
              const nu = resume(pr, g.at, g.d);
              if (nu > span) live.delete(k); else next.set(k, nu);
              continue;
            }
            const nu = uk + (d - TOUCH_MM / 2) / radius(pr[0], pr[1], d);
            if (nu > span) { live.delete(k); continue; }
            next.set(k, nu);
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
      if (late) { unchecked = `${late}, ${round(phase.kind === 'line' ? u : u * 180 / Math.PI, 1)} ${phase.kind === 'line' ? 'mm' : 'degrees'} from its seat-side end`; break; }
      const pose = poseAt(u);
      const due: [string, [string, string]][] = [];
      for (const [k, pr] of [...live]) {
        const a = spec.box(pr[0]), b = spec.box(pr[1]);
        const bound = a && b ? boxDistance(poseBox(a, spec.hinge, pose), shiftBox(b, spec.displaced.get(pr[1]) ?? [0, 0, 0])) : 0;
        if (bound > TOUCH_MM) {
          const r = radius(pr[0], pr[1], bound);
          if (bound > (span - u) * r + TOUCH_MM) { live.delete(k); continue; }
          safeUntil.set(k, Math.max(safeUntil.get(k) ?? -Infinity, u + (bound - TOUCH_MM / 2) / r));
        }
        if ((safeUntil.get(k) ?? -Infinity) <= u + 1e-12) due.push([k, pr]);
      }
      if (due.length) {
        const over = due.find(([k]) => (exactPerPair.get(k) ?? 0) >= MAX_PROBES || (boundPerPair.get(k) ?? 0) >= MAX_BOUND_PROBES);
        if (over) { unchecked = `${phase.label}: ${over[1][0]} and ${over[1][1]} needed more than ${(exactPerPair.get(over[0]) ?? 0) >= MAX_PROBES ? `${MAX_PROBES} exact` : `${MAX_BOUND_PROBES} bound`} probes`; break; }
        const res = await settle(at(pose), due.map(([, pr]) => pr), TOUCH_MM);
        for (const [k, pr] of due) {
          const r = res.get(k);
          if (!r) throw new GeometryUnavailable(`no distance for ${pr[0]} and ${pr[1]}`);
          if (r.within) {
            const g = await graze(pr, u);
            if (g.kind === 'unchecked') { unchecked = g.why; break; }
            if (g.kind === 'entry') { live.delete(k); entry(pr, g, round(phase.kind === 'line' ? g.at : g.at * 180 / Math.PI, 2)); continue; }
            if (g.kind === 'end') { live.delete(k); continue; }
            safeUntil.set(k, Math.max(safeUntil.get(k) ?? -Infinity, resume(pr, g.at, g.d)));
            continue;
          }
          const rr = radius(pr[0], pr[1], r.d);
          if (r.d > (span - u) * rr + TOUCH_MM) { live.delete(k); continue; }
          safeUntil.set(k, Math.max(safeUntil.get(k) ?? -Infinity, u + (r.d - TOUCH_MM / 2) / rr));
        }
        if (unchecked) break;
      }
      if (!live.size) break;
      const next = Math.min(...[...live.keys()].map(k => safeUntil.get(k) ?? u));
      if (!(next > u)) { unchecked = `${phase.label}: the advancement stalled at ${round(u, 3)}`; break; }
      u = next;
      if (u > span) break;
    }
  }
  return {
    status: findings.length ? 'collision' : unchecked ? 'unchecked' : 'clear', proof: sweepProof(), probes, bounds: boundCalls + sweptCalls, findings,
    seat: [...seatPairs.values()], deflection: [...deflected.values()], thread: [...threaded.values()], ...(unchecked ? { reason: unchecked } : {}),
  };
}

export interface StartSpec { pose: Pose; phase: number; at: number; along: Vec3 | null; approachMm: number; lengthMm: number | null }
interface StartAnswer { status: 'clear' | 'collision' | 'unchecked'; inside: { mover: string; partner: string; mm: number | null }[]; looks: number; reason?: string }

function startPairs(spec: SweepSpec, start: StartSpec, skip: ReadonlySet<string>): [string, string][] {
  const out: [string, string][] = [], across = acrossDirections(start);
  const along = (b: Box, w: Vec3, far: boolean): number => [0, 1, 2].reduce((sum, i) => sum + (((w[i] as number) >= 0) === far ? b.max[i] as number : b.min[i] as number) * (w[i] as number), 0);
  for (const m of spec.movers) {
    const box = spec.box(m);
    if (!box) continue;
    const at = poseBox(box, spec.hinge, start.pose);
    for (const c of spec.present) {
      if (spec.movers.includes(c) || skip.has(c)) continue;
      const seat = spec.box(c);
      if (!seat) continue;
      const other = shiftBox(seat, spec.displaced.get(c) ?? [0, 0, 0]);
      if (!boxesOverlap(at, other)) continue;
      const about = across.some(w => { const mid = (along(at, w, false) + along(at, w, true)) / 2; return along(other, w, false) < mid - ACROSS_MM && along(other, w, true) > mid + ACROSS_MM; });
      if (about) out.push([m, c]);
    }
  }
  return out;
}

const acrossDirections = (start: StartSpec): Vec3[] => start.along ? acrossOf(start.along) : [[1, 0, 0], [0, 1, 0], [0, 0, 1]];

function acrossOf(along: Vec3): [Vec3, Vec3] {
  const helper: Vec3 = Math.abs(along[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
  const u = unit(cross(along, helper));
  return [u, unit(cross(along, u))];
}

export async function startInside(spec: SweepSpec, start: StartSpec, pairs: [string, string][], probe: Probe): Promise<StartAnswer> {
  if (!pairs.length) return { status: 'clear', inside: [], looks: 0 };
  const commonOf = probe.common?.bind(probe);
  if (!commonOf) return { status: 'unchecked', inside: [], looks: 0, reason: 'where it starts needs the common solids' };
  const across = acrossDirections(start);
  let looks = 0;
  const posedAt = (e: number, shift: Vec3): Map<string, Pose> => {
    const out = new Map<string, Pose>();
    for (const [c, off] of spec.displaced) out.set(c, { offset: off, angle: 0 });
    const offset = add(add(start.pose.offset, start.along ? scale(start.along, e) : [0, 0, 0]), shift);
    for (const m of spec.movers) out.set(m, { offset, angle: start.pose.angle });
    return out;
  };
  const pinched = async (e: number, list: [string, string][]): Promise<Map<string, boolean> | [string, string]> => {
    const out = new Map<string, boolean>(list.map(pr => [pairKey(...pr), false]));
    let near = list;
    if (probe.bound) {
      const b = await probe.bound(posedAt(e, [0, 0, 0]), list);
      looks++;
      near = list.filter(pr => { const raw = b.get(pairKey(...pr)), lb = typeof raw === 'number' ? raw : raw?.lb; return lb === undefined || lb < ACROSS_MM; });
    }
    if (!near.length) return out;
    const volumes: Map<string, { volume: number; small: number; area?: number }>[] = [];
    for (const shift of [[0, 0, 0] as Vec3, ...across.flatMap(u => [scale(u, ACROSS_MM), scale(u, -ACROSS_MM)])]) { volumes.push(await commonOf(posedAt(e, shift), near)); looks++; }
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
  const inside = pairs.filter(pr => first.get(pairKey(...pr)));
  const out: StartAnswer['inside'] = [];
  for (const [m, c] of inside) {
    const along = start.along;
    if (!along) { out.push({ mover: m, partner: c, mm: null }); continue; }
    const mb = poseBox(spec.box(m) as Box, spec.hinge, start.pose), cb = shiftBox(spec.box(c) as Box, spec.displaced.get(c) ?? [0, 0, 0]);
    const reach = (b: Box, far: boolean): number => [0, 1, 2].reduce((sum, i) => sum + (((along[i] as number) >= 0) === far ? b.max[i] as number : b.min[i] as number) * (along[i] as number), 0);
    let lo = 0, hi = Math.max(START_STEP_MM, reach(cb, true) - reach(mb, false));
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
  for (const r of [...rows].sort((a, b) => (b.mm ?? 0) - (a.mm ?? 0) || nameOf(a.partner).localeCompare(nameOf(b.partner)))) counts.set(nameOf(r.partner), (counts.get(nameOf(r.partner)) ?? 0) + 1);
  const names = [...counts].map(([n, k]) => k > 1 ? `${k}x ${n}` : n);
  const list = names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}` : names[0] ?? '';
  const depths = rows.map(r => r.mm).filter((x): x is number => x !== null);
  if (!depths.length || !start.along) return `starts inside ${list}: it must start clear of ${rows.length > 1 ? 'them' : 'it'}`;
  const deep = round(Math.max(...depths), 1), approach = round(start.approachMm, 1), needs = round(start.approachMm + Math.max(...depths), 1);
  const length = start.lengthMm === null ? null : round(start.lengthMm, 1);
  const must = length === null ? `at least ${needs} mm plus clearance`
    : needs <= length + 0.5 ? `at least ${length} mm, its length, plus clearance`
    : `at least ${needs} mm, more than its length of ${length} mm, plus clearance`;
  return `starts ${deep} mm inside ${list}: its approach of ${approach} mm must be ${must}`;
}

const keptIn = <K, V>(map: { has(k: K): boolean; get(k: K): V | undefined; set(k: K, v: V): unknown }, key: K, make: () => V): V => { if (!map.has(key)) map.set(key, make()); return map.get(key) as V; };
const catalogBox = (catalog: Catalog) => (id: string): Box | undefined => {
  const boxes = proofScope.getStore()?.boxes, of = (): Box | undefined => { const list = catalog.solids.get(realOf(id)); return list?.length ? boxOf(list.map(s => s.box)) : undefined; };
  return boxes ? keptIn(keptIn(boxes, catalog, () => new Map<string, Box | undefined>()), id, of) : of();
};
function turnedBox(box: Box, matrix: Mat): Box {
  const turned = proofScope.getStore()?.turned;
  return turned ? keptIn(keptIn(turned, box, () => new WeakMap<Mat, Box>()), matrix, () => transformedBox(box, matrix)) : transformedBox(box, matrix);
}

function deflectionRule(project: Project): (mover: string, partner: string) => boolean {
  const declared = (id: string): readonly string[] | null => {
    const fact = project.occ.get(id)?.deflection;
    return fact && fact.kind !== 'spring-named' && fact.into !== null ? fact.into.map(deflectionPattern) : null;
  };
  return (mover, partner) => {
    const own = declared(mover), theirs = declared(partner);
    const moverName = project.occ.get(mover)?.name ?? '', partnerName = project.occ.get(partner)?.name ?? '';
    return !!own?.includes(partnerName) || !!theirs?.includes(moverName);
  };
}

function deflectionMaxRule(project: Project, flexureOnly = false): (mover: string, partner: string) => number | undefined {
  return (m, c) => {
    const bounds = ([[m, c], [c, m]] as const).flatMap(([a, b]) => {
      const fact = project.occ.get(a)?.deflection, name = project.occ.get(b)?.name;
      if (!fact || (flexureOnly ? fact.kind !== 'flexure' : fact.kind === 'spring-named') || !fact.into?.some(p => deflectionPattern(p) === name)) return [];
      const bound = deflectionMaxMm(fact, name ?? '');
      return bound !== undefined ? [bound] : [];
    });
    return bounds.length ? Math.min(...bounds) : undefined;
  };
}

interface Piece { op: Operation; movers: string[]; phases: Phase[]; relative?: true }
interface SweepKey { key: string; order: string; ordered: string; bare: string; movers: string[]; partners: string[] }

function specOf(project: Project, catalog: Catalog, piece: Piece, deadline?: number): SweepSpec {
  const op = piece.op;
  return {
    movers: piece.movers, present: op.present, displaced: new Map(op.displaced), phases: piece.phases,
    hinge: op.hinge ? { axis: op.hinge.axis, origin: op.hinge.origin } : null,
    box: id => { const raw = catalogBox(catalog)(id), rotation = op.rotations?.get(id); return raw && rotation ? turnedBox(raw, rotation.matrix) : raw; },
    turnsInto: new Set(op.screw || looseFastener(op.fastenerState) ? [...piece.movers.flatMap(p => threadPartners(project, p)), ...(op.threadedOnto ? [op.threadedOnto] : [])] : []), deflects: deflectionRule(project), flexureMaxMm: deflectionMaxRule(project, true), deflectionMaxMm: deflectionMaxRule(project),
    end: { offset: sub(op.end.offset, op.frame), angle: op.end.angle },
    ...(deadline !== undefined ? { deadline } : {}),
  };
}

const rnd = (v: number, digits: number): number => { const x = round(v, digits); return x === 0 ? 0 : x; };
const relMatrix = (inv: Mat, world: Mat): string => mul(inv, world).slice(0, 3).map((row, i) => row.map((x, j) => rnd(x, j === 3 ? 3 : 5)).join(',') + (i < 2 ? '' : '')).join(';');

function keyOf(project: Project, sm: SampleModel, catalog: Catalog, piece: Piece): SweepKey | null {
  const keys = proofScope.getStore()?.keys;
  if (!keys) return sweepKeyOf(project, sm, catalog, piece, specOf(project, catalog, piece));
  const bySample = keptIn(keptIn(keys, piece, () => new WeakMap()), catalog, () => new WeakMap<SampleModel, { project: Project; key: SweepKey | null }>());
  const known = bySample.get(sm);
  if (known && known.project === project) return known.key;
  const key = sweepKeyOf(project, sm, catalog, piece, specOf(project, catalog, piece));
  bySample.set(sm, { project, key });
  return key;
}

interface ProofScope {
  pieces: WeakMap<Operation, Piece[]>
  keys: WeakMap<Piece, WeakMap<Catalog, WeakMap<SampleModel, { project: Project; key: SweepKey | null }>>>
  operations: WeakMap<Operation, KeptOperation>
  boxes: WeakMap<Catalog, Map<string, Box | undefined>>
  turned: WeakMap<Box, WeakMap<Mat, Box>>
}
const proofScope = new AsyncLocalStorage<ProofScope>();
const scratch = (): ProofScope => ({ pieces: new WeakMap(), keys: new WeakMap(), operations: new WeakMap(), boxes: new WeakMap(), turned: new WeakMap() });
export function withProofScope<T>(read: () => T, options: {fresh?: boolean} = {}): T {
  return proofScope.getStore() && !options.fresh ? read() : proofScope.run(scratch(), read);
}
const keptScopes = new WeakMap<object, ProofScope>();
export function keptProofScope<T>(owner: object, read: () => T): T {
  let scope = keptScopes.get(owner);
  if (!scope) keptScopes.set(owner, scope = scratch());
  return proofScope.run(scope, read);
}
const sweepsAny = (k: SweepKey): boolean => k.partners.length > 0;

function sweepKeyOf(project: Project, sm: SampleModel, catalog: Catalog, piece: Piece, spec: SweepSpec): SweepKey | null {
  const partners = new Set<string>();
  for (const ph of piece.phases) for (const [, c] of phasePairs(spec, ph)) partners.add(c);
  for (const [, c] of contactCandidates(spec)) partners.add(c);
  const first = catalog.solids.get(realOf(piece.movers[0] ?? ''))?.[0];
  if (!first) return null;
  const absent = absentParts(sm, catalog, piece, spec);
  if (absent.reachable.length) return null;
  const inv = invertRigid(first.world);
  const solids = (id: string, shift: Vec3): string | null => {
    const list = catalog.solids.get(realOf(id));
    if (!list?.length) return null;
    const T: Mat = [[1, 0, 0, shift[0]], [0, 1, 0, shift[1]], [0, 0, 1, shift[2]], [0, 0, 0, 1]];
    return list.map(s => `${s.hash}@${relMatrix(inv, mul(T, mul(piece.op.rotations?.get(id)?.matrix??IDENTITY,s.world)))}`).sort().join('+');
  };
  const desc = new Map<string, string>();
  for (const id of [...piece.movers, ...partners]) {
    const d = solids(id, piece.movers.includes(id) ? [0, 0, 0] : spec.displaced.get(id) ?? [0, 0, 0]);
    if (!d) return null;
    desc.set(id, d);
  }
  const order = (a: string, b: string): number => { const x = desc.get(a) ?? '', y = desc.get(b) ?? ''; return x < y ? -1 : x > y ? 1 : 0; };
  const movers = [...piece.movers].sort(order), partnerList = [...partners].sort(order);
  const sweptOrder = JSON.stringify({ movers: piece.movers.map(id => movers.indexOf(id)), partners: spec.present.filter(id => partners.has(id)).map(id => partnerList.indexOf(id)) });
  const flags = partnerList.map(c => `${spec.turnsInto.has(c) ? 't' : ''}${movers.some(m => spec.deflects(m, c)) ? 'd' : ''}`);
  const dir = (v: Vec3): number[] => roundVec(transformDir(inv, v), 4).map(x => x + 0);
  const op = piece.op, axis = op.threadAxis ?? (op.screw ? sm.sample.seat(op.movers[0] ?? '')?.fastener?.axis : undefined);
  const screwAxis = axis ? transformDir(op.rotations?.get(op.movers[0] ?? '')?.matrix ?? IDENTITY, axis) : null;
  const absentBoxes = absent.unreachable.map(id => {
    const b = sm.sample.seat(id)?.box as Box;
    return [project.occ.get(id)?.geomId ?? id, roundVec(transformPoint(inv, b.min), 1), roundVec(transformPoint(inv, b.max), 1)];
  }).map(x => JSON.stringify(x)).sort();
  const hashOf = (marks: string[]): string => crypto.createHash('sha256').update(JSON.stringify({
    v: CHECKER_VERSION,
    movers: movers.map(id => desc.get(id)), partners: partnerList.map((id, i) => `${desc.get(id)}${marks[i]}`),
    fit: null,
    deflectionBounds: partnerList.map(c => movers.map(m => spec.deflects(m, c) ? (spec.deflectionMaxMm?.(m, c) ?? null) : null)),
    ...(piece.phases.some(ph => ph.permits.boundedFlexure) ? { flexureBounds: partnerList.map(c => movers.map(m => spec.flexureMaxMm?.(m, c) ?? null)) } : {}),
    ...(absentBoxes.length ? { absent: absentBoxes } : {}),
    phases: piece.phases.map(ph => [ph.kind, dir(ph.from.offset), rnd(ph.from.angle, 6), dir(ph.to.offset), rnd(ph.to.angle, 6), ph.permits.seat, ph.permits.deflection, ph.permits.thread, ph.weight, ph.screwIn ?? false, ...(ph.permits.boundedFlexure ? [true] : [])]),
    hinge: spec.hinge ? { axis: dir(spec.hinge.axis), origin: roundVec(transformPoint(inv, spec.hinge.origin), 3).map(x => x + 0) } : null,
    screw: screwAxis ? dir(screwAxis) : null,
    end: spec.end ? [dir(spec.end.offset), rnd(spec.end.angle, 6)] : null,
  })).digest('hex');
  const key = hashOf(flags);
  return { key, order: sweptOrder, ordered: crypto.createHash('sha256').update(`${key}|${sweptOrder}`).digest('hex'), bare: hashOf(flags.map(f => f.replace('d', ''))), movers, partners: partnerList };
}

const ABSENT_MARGIN_MM = 1;

function absentParts(sm: SampleModel, catalog: Catalog, piece: Piece, spec: SweepSpec): { reachable: string[]; unreachable: string[] } {
  const reachable: string[] = [], unreachable: string[] = [];
  const moverBounds = new Map<string, { box: Box | undefined; phases: Map<Phase, Box> }>();
  for (const id of piece.op.present) {
    if (piece.movers.includes(id) || catalog.solids.get(realOf(id))?.length) continue;
    const seat = sm.sample.seat(id)?.box;
    if (!seat) { reachable.push(id); continue; }
    const raw = { min: sub(seat.min, [ABSENT_MARGIN_MM, ABSENT_MARGIN_MM, ABSENT_MARGIN_MM]), max: add(seat.max, [ABSENT_MARGIN_MM, ABSENT_MARGIN_MM, ABSENT_MARGIN_MM]) };
    const rotation=piece.op.rotations?.get(id);
    const stand = shiftBox(rotation?transformedBox(raw,rotation.matrix):raw, spec.displaced.get(id) ?? [0, 0, 0]);
    const meets = piece.movers.some(m => {
      const mover = moverBounds.get(m) ?? (() => {
        const bounds = { box: spec.box(m) ?? sm.sample.seat(m)?.box, phases: new Map<Phase, Box>() };
        moverBounds.set(m, bounds);
        return bounds;
      })();
      const box = mover.box;
      return !box || piece.phases.some(ph => {
        let swept = mover.phases.get(ph);
        if (!swept) { swept = sweptBoxOver(box, spec.hinge, ph); mover.phases.set(ph, swept); }
        return boxesOverlap(swept, stand, BOX_MARGIN_MM);
      });
    });
    (meets ? reachable : unreachable).push(id);
  }
  return { reachable, unreachable };
}

function piecesOf(op: Operation): Piece[] {
  const pieces = proofScope.getStore()?.pieces;
  let all = pieces?.get(op);
  if (!all) {
    const own = splitPieces(op, false);
    all = own.length ? [...own, ...splitPieces(op, true)] : [];
    pieces?.set(op, all);
  }
  return [...all];
}
function splitPieces(op: Operation, concurrent: boolean): Piece[] {
  const phases = checkPhases(op);
  if (!phases.length) return [];
  const byPart = op.kind === 'unit' || looseFastener(op.fastenerState) || (op.kind === 'actuate' && !!op.hinge);
  const split = (one: Operation, along: Phase[], relative = false): Piece[] => (byPart ? op.movers.map(p => [p]) : [op.movers]).map(movers => ({ op: one, movers, phases: along, ...(relative ? { relative: true as const } : {}) }));
  if (!concurrent) return split(op, phases);
  return (op.concurrent ?? []).flatMap(c => split({ ...op, present: c.movers, displaced: c.displaced, ...(c.rotations ? { rotations: new Map([...(op.rotations ?? []), ...c.rotations]) } : {}) }, c.phases, true));
}

interface PieceResult { status: 'clear' | 'collision' | 'unchecked'; proof: OpResult['proof']; probes: number; bounds?: number; findings: Finding[]; seatPartners: OpResult['seatPartners']; deflectionExcused: string[]; threadExcused: string[]; reason?: string; reused?: boolean }

const nameOf = (project: Project, id: string): string => project.occ.get(id)?.name ?? id;

function fromStored(project: Project, k: { movers: string[]; partners: string[] }, a: StoredAnswer, phases: Phase[]): PieceResult {
  const m = (i: number): string => k.movers[i] ?? '?', p = (i: number): string => k.partners[i] ?? '?';
  return {
    status: a.status, proof: sweepProof(), probes: a.probes, reused: true,
    findings: nearestFirst(a.findings).map(f => ({ mover: m(f.m), moverPart: nameOf(project, m(f.m)), blocker: p(f.p), blockerPart: nameOf(project, p(f.p)), phase: phases[f.phase]?.label ?? String(f.phase), atMm: f.at, ...(f.reason ? { reason: f.reason } : {}) })),
    seatPartners: a.seat.map(x => ({ mover: nameOf(project, m(x.m)), partner: nameOf(project, p(x.p)) })),
    deflectionExcused: a.deflection.map(x => `${nameOf(project, m(x.m))} x ${nameOf(project, p(x.p))}`),
    threadExcused: a.thread.map(x => nameOf(project, p(x.p))),
  };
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
  return { read: key => own ? own.get(key) ?? null : readAnswer(dataset, key), write: (key, answer) => { writeAnswer(dataset, key, answer); own?.set(key, answer); } };
}

const SEATED_STARTS: ReadonlySet<Operation['kind']> = new Set(['actuate', 'unscrew', 'retighten', 'leave', 'push']);

function startSpecOf(sm: SampleModel, piece: Piece, spec: SweepSpec): StartSpec | null {
  const op = piece.op;
  if (piece.relative || op.copy || SEATED_STARTS.has(op.kind) || !piece.phases.length) return null;
  const from: Pose = { offset: sub(op.start.offset, op.frame), angle: op.start.angle };
  const here = (p: Pose): boolean => len(sub(p.offset, from.offset)) < 1e-6 && Math.abs(p.angle - from.angle) < 1e-9;
  const n = piece.phases.length - 1, last = piece.phases[n] as Phase, first = piece.phases[0] as Phase;
  const at = here(last.to) ? { phase: n, ph: last, out: sub(last.to.offset, last.from.offset), end: true } : here(first.from) ? { phase: 0, ph: first, out: sub(first.from.offset, first.to.offset), end: false } : null;
  if (!at) return null;
  const leg = len(at.out), along = at.ph.kind === 'line' && leg > 1e-9 ? scale(at.out, 1 / leg) : null;
  const span = at.ph.kind === 'line' ? leg : Math.abs(at.ph.to.angle - at.ph.from.angle) * 180 / Math.PI;
  let lengthMm: number | null = null;
  const m = piece.movers.length === 1 ? piece.movers[0] as string : null, fastener = m ? sm.sample.seat(m)?.fastener : null, box = m ? spec.box(m) : undefined;
  if (along && fastener && box) {
    const axis = unit(transformDir(op.rotations?.get(m as string)?.matrix ?? IDENTITY, fastener.axis));
    if (Math.abs(dot(axis, along)) > 0.99) lengthMm = [0, 1, 2].reduce((sum, i) => sum + ((box.max[i] as number) - (box.min[i] as number)) * Math.abs(along[i] as number), 0);
  }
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
  const key = crypto.createHash('sha256').update(JSON.stringify({ v: START_CHECK, sweep: answer.status === 'clear' ? k.key : k.ordered, pairs: index, length: start.lengthMm === null ? null : round(start.lengthMm, 3) })).digest('hex');
  return { start, pairs, key };
}

function startKept(k: SweepKey, kept: StartStored): StartAnswer {
  return { status: kept.inside.length ? 'collision' : 'clear', inside: kept.inside.map(r => ({ mover: k.movers[r.m] ?? '?', partner: k.partners[r.p] ?? '?', mm: r.mm })), looks: kept.probes };
}

function startFindings(project: Project, piece: Piece, start: StartSpec, s: StartAnswer): Finding[] {
  const name = (id: string): string => nameOf(project, id);
  return s.inside.map(r => ({
    mover: r.mover, moverPart: name(r.mover), blocker: r.partner, blockerPart: name(r.partner), phase: piece.phases[start.phase]?.label ?? String(start.phase), atMm: start.at,
    reason: startReason(start, s.inside.filter(x => x.mover === r.mover), name),
  }));
}

async function startCheck(project: Project, sm: SampleModel, catalog: Catalog, piece: Piece, spec: SweepSpec, k: SweepKey, answer: StoredAnswer, requestDeadline: number, answers: Kept): Promise<{ start: StartSpec; answer: StartAnswer; fresh: boolean } | null> {
  const plan = startPlan(sm, piece, spec, k, answer);
  if (!plan) return null;
  const kept = answers.read(plan.key) as StartStored | null;
  if (kept?.inside) return { start: plan.start, answer: startKept(k, kept), fresh: false };
  const involved = new Set([...piece.movers, ...plan.pairs.map(([, c]) => c)]);
  const measured = await withGeometry(project, sm.sample, catalog, async (scene): Promise<StartAnswer> => {
    const g = scene.g, mover = scene.mover(spec.hinge, piece.op.rotations, involved);
    await ensureMeshes(project, sm.sample, g, involved, remainingMs(requestDeadline));
    const probe: Probe = {
      measure: () => Promise.reject(new GeometryUnavailable('a start is judged by bounds and common solids, never an exact distance')),
      bound: async (poses, pairs) => {
        const answer = await distanceBounds(project, sm.sample, g, pairs, mover.sourcePoses(poses), BOUND_CAP_MM, remainingMs(requestDeadline, 600000));
        return new Map(pairs.map((pr, i) => [pairKey(...pr), answer[i] as DistanceBound]));
      },
      common: async (poses, pairs) => {
        const answer = await distanceCommon(project, sm.sample, g, pairs, mover.sourcePoses(poses), remainingMs(requestDeadline, 600000));
        return new Map(pairs.map((pr, i) => [pairKey(...pr), answer[i] ?? { volume: -1, small: -1 }]));
      },
    };
    try { return await startInside(spec, plan.start, plan.pairs, probe); }
    catch (error) {
      invalidateDesign();
      if (error instanceof GeometryUnavailable) throw error;
      return { status: 'unchecked', inside: [], looks: 0, reason: error instanceof Error ? error.message : String(error) };
    } finally {
      if (mover.alive) { try { await mover.reset(requestDeadline); } catch { invalidateDesign(); } }
    }
  }, requestDeadline);
  if (measured.status !== 'unchecked') {
    const stored: StartStored = {
      status: measured.status === 'collision' ? 'collision' : 'clear', probes: measured.looks, findings: [], seat: [], deflection: [], thread: [], excusedNames: [],
      inside: measured.inside.map(r => ({ m: k.movers.indexOf(r.mover), p: k.partners.indexOf(r.partner), mm: r.mm })),
    };
    answers.write(plan.key, stored);
  }
  return { start: plan.start, answer: measured, fresh: true };
}

async function withStart(project: Project, sm: SampleModel, catalog: Catalog, piece: Piece, spec: SweepSpec, k: SweepKey, result: PieceResult, answer: StoredAnswer, requestDeadline: number, answers: Kept): Promise<PieceResult> {
  const checked = await startCheck(project, sm, catalog, piece, spec, k, answer, requestDeadline, answers);
  if (!checked) return result;
  const s = checked.answer, fresh = checked.fresh ? { reused: false } : {};
  if (s.status === 'unchecked') return result.status === 'collision' ? { ...result, ...fresh } : { ...result, ...fresh, status: 'unchecked', reason: [result.reason, `where it starts: ${s.reason ?? 'not judged'}`].filter(Boolean).join(' | ') };
  if (!s.inside.length) return { ...result, ...fresh };
  return { ...result, ...fresh, status: 'collision', findings: nearestFirstMm([...result.findings, ...startFindings(project, piece, checked.start, s)], piece.phases) };
}
function nearestFirstMm(findings: Finding[], phases: readonly Phase[]): Finding[] {
  const at = (label: string): number => { const i = phases.findIndex(ph => ph.label === label); return i < 0 ? phases.length : i; };
  return [...findings].sort((a, b) => at(a.phase) - at(b.phase) || a.atMm - b.atMm);
}

async function runPiece(project: Project, sm: SampleModel, catalog: Catalog, piece: Piece, deadline: number, requestDeadline = deadline, answers = keptOf(project.dataset)): Promise<PieceResult> {
  const spec = specOf(project, catalog, piece, deadline);
  const k = keyOf(project, sm, catalog, piece);
  if (!k) {
    const lost = [...piece.movers.filter(id => !catalog.solids.get(realOf(id))?.length), ...absentParts(sm, catalog, piece, spec).reachable].slice(0, 3);
    return { status: 'unchecked', proof: 'none', probes: 0, findings: [], seatPartners: [], deflectionExcused: [], threadExcused: [], reason: `no CAD solid for ${lost.map(id => `${nameOf(project, id)} (${catalog.missing.get(id) ?? 'not in the source'})`).join(', ')}, which the motion can reach: never left out of the sweep` };
  }
  const started = (result: PieceResult, answer: StoredAnswer | null): Promise<PieceResult> => answer ? withStart(project, sm, catalog, piece, spec, k, result, answer, requestDeadline, answers) : Promise.resolve(result);
  const keptNow = (): StoredAnswer | null => keptAnswer(project.dataset, k, answers.read);
  const known = keptNow();
  if (known) return started(fromStored(project, k, known, piece.phases), known);
  if (!sweepsAny(k)) return { status: 'clear', proof: 'boxes', probes: 0, findings: [], seatPartners: [], deflectionExcused: [], threadExcused: [] };
  const involved = new Set([...piece.movers, ...k.partners]);
  const missing = [...involved].filter(id => !catalog.solids.has(realOf(id)));
  if (missing.length) return { status: 'unchecked', proof: 'none', probes: 0, findings: [], seatPartners: [], deflectionExcused: [], threadExcused: [], reason: `no CAD solid for ${missing.slice(0, 3).map(id => nameOf(project, id)).join(', ')}` };
  for (let running = sweeping.get(sweepKey(project, k.key)); running; running = sweeping.get(sweepKey(project, k.key))) {
    const waiting = laneNow.getStore();
    if (waiting && taskLanes.get(waiting.id)) { working(waiting.id, -1); try { await running; } finally { working(waiting.id, 1); } }
    else await running;
    const kept = keptNow();
    if (kept) return started(fromStored(project, k, kept, piece.phases), kept);
  }
  let settle = (): void => {};
  sweeping.set(sweepKey(project, k.key), new Promise<void>(resolve => { settle = resolve; }));
  let swept: PieceResult;
  try { swept = await sweepPiece(project, sm, catalog, piece, spec, k, involved, requestDeadline, answers); }
  finally { sweeping.delete(sweepKey(project, k.key)); settle(); }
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
  for (;;) {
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

function laneProbe(project: Project, sm: SampleModel, g: BuildGeometry, lane: GeometryLane, involved: ReadonlySet<string>, sourcePoses: (poses: Map<string, Pose>) => Record<string, number[]>, requestDeadline: number): Probe {
  const own: BuildGeometry = { ...g, meshed: new Set(), meshGen: -1 };
  const there = <T>(work: () => Promise<T>): Promise<T> => inLane(lane, work);
  const byPair = <T>(pairs: [string, string][], answer: T[]): Map<string, T> => new Map(pairs.map((pr, i) => [pairKey(...pr), answer[i] as T]));
  return {
    measure: () => Promise.reject(new GeometryUnavailable('an exact distance is measured in the sweep\'s own session')),
    warm: () => { unread(there(() => ensureMeshes(project, sm.sample, own, involved, remainingMs(requestDeadline, 600000)))); },
    bound: async (poses, pairs, within, decide) => byPair(pairs, await there(() => distanceBounds(project, sm.sample, own, pairs, sourcePoses(poses), BOUND_CAP_MM, remainingMs(requestDeadline, 600000), within, decide))),
    depth: async (poses, pairs) => new Map([...byPair(pairs, await there(() => distanceDepth(project, sm.sample, own, pairs, sourcePoses(poses), remainingMs(requestDeadline, 600000))))].map(([k, v]) => [k, v ?? -1])),
    common: async (poses, pairs) => new Map([...byPair(pairs, await there(() => distanceCommon(project, sm.sample, own, pairs, sourcePoses(poses), remainingMs(requestDeadline, 600000))))].map(([k, v]) => [k, v ?? { volume: -1, small: -1 }])),
  };
}

async function sweepPiece(project: Project, sm: SampleModel, catalog: Catalog, piece: Piece, spec: SweepSpec, k: NonNullable<ReturnType<typeof keyOf>>, involved: Set<string>, requestDeadline: number, answers: Kept): Promise<PieceResult> {
  const here = laneNow.getStore()?.id;
  if (here !== undefined) sweepingLanes.add(here);
  try { return await sweepPieceNow(project, sm, catalog, piece, spec, k, involved, requestDeadline, answers); }
  finally { if (here !== undefined) sweepingLanes.delete(here); }
}

async function sweepPieceNow(project: Project, sm: SampleModel, catalog: Catalog, piece: Piece, spec: SweepSpec, k: NonNullable<ReturnType<typeof keyOf>>, involved: Set<string>, requestDeadline: number, answers: Kept): Promise<PieceResult> {
  const measure = (spec: SweepSpec): Promise<SweepAnswer> => withGeometry(project, sm.sample, catalog, async (geom) => {
    const { g } = geom;
    const mover = geom.mover(spec.hinge, piece.op.rotations, involved);
    await ensureMeshes(project, sm.sample, g, involved, remainingMs(requestDeadline));
    const cap = BOUND_CAP_MM;
    const remote = new Map<GeometryLane, Probe>();
    const probe: Probe = {
      others: () => {
        const here = laneNow.getStore();
        if (!here) return [];
        return spareLanes(here).map(lane => {
          let known = remote.get(lane);
          if (!known) remote.set(lane, known = laneProbe(project, sm, g, lane, involved, sourcePoses => mover.sourcePoses(sourcePoses), requestDeadline));
          return known;
        });
      },
      measure: (poses, pairs) => mover.measure(poses, pairs, requestDeadline),
      bound: async (poses, pairs, within, decide) => {
        const answer = await distanceBounds(project, sm.sample, g, pairs, mover.sourcePoses(poses), cap, remainingMs(requestDeadline, 600000), within, decide);
        return new Map(pairs.map((pr, i) => [pairKey(...pr), answer[i] as DistanceBound]));
      },
      advance: async (from, to, pairs, starts, continues, turn) => {
        const inSource = turn ? { axis: toSource(g, turn.axis), center: pointToSource(g, turn.origin), angle: turn.angle } : undefined;
        const answer = await distanceAdvance(project, sm.sample, g, pairs, starts, continues, mover.sourcePoses(from), mover.sourcePoses(to), TOUCH_MM, BOUND_CAP_MM, inSource, remainingMs(requestDeadline, 600000));
        return { events: new Map(pairs.map((pr, i) => [pairKey(...pr), answer.events[i] as AdvanceEvent])), calls: answer.calls };
      },
      depth: async (poses, pairs) => {
        const answer = await distanceDepth(project, sm.sample, g, pairs, mover.sourcePoses(poses), remainingMs(requestDeadline, 600000));
        return new Map(pairs.map((pr, i) => [pairKey(...pr), answer[i] ?? -1]));
      },
      common: async (poses, pairs) => {
        const answer = await distanceCommon(project, sm.sample, g, pairs, mover.sourcePoses(poses), remainingMs(requestDeadline, 600000));
        return new Map(pairs.map((pr, i) => [pairKey(...pr), answer[i] ?? { volume: -1, small: -1 }]));
      },
    };
    for (const other of probe.others?.() ?? []) other.warm?.();
    try {
      return await sweepWith(spec, probe);
    } catch (error) {
      invalidateDesign();
      if (error instanceof GeometryUnavailable) throw error;
      return { status: 'unchecked', proof: sweepProof(), probes: 0, findings: [], seat: [], deflection: [], thread: [], reason: error instanceof Error ? error.message : String(error) };
    } finally {
      if (mover.alive) {
        try { await mover.reset(requestDeadline); } catch { invalidateDesign(); }
      }
    }
  }, requestDeadline);
  const remember = (answer: SweepAnswer): void => {
  const idx = (list: string[], id: string): number => list.indexOf(id);
  if (answer.status !== 'unchecked') {
    const stored: StoredAnswer = {
      status: answer.status, probes: answer.probes,
      findings: answer.findings.map(f => ({ m: idx(k.movers, f.mover), p: idx(k.partners, f.partner), phase: f.phase, at: f.at, ...(f.reason ? { reason: f.reason } : {}) })),
      seat: answer.seat.map(([m, c]) => ({ m: idx(k.movers, m), p: idx(k.partners, c) })),
      deflection: answer.deflection.map(([m, c]) => ({ m: idx(k.movers, m), p: idx(k.partners, c) })),
      thread: answer.thread.map(([m, c]) => ({ m: idx(k.movers, m), p: idx(k.partners, c) })),
      excusedNames: answer.deflection.map(([m, c]) => `${nameOf(project, m)} x ${nameOf(project, c)}`),
    };
    answers.write(k.key, stored.status === 'clear' ? stored : { ...stored, order: k.order });
    if (stored.status !== 'clear') answers.write(k.ordered, { ...stored, order: k.order });
    if (stored.status === 'clear' && !stored.deflection.length && k.bare !== k.key) answers.write(k.bare, stored);
  }
  };
  const answer = await measure(spec);
  remember(answer);

  return {
    status: answer.status, proof: answer.proof, probes: answer.probes, bounds: answer.bounds ?? 0,
    findings: nearestFirst(answer.findings).map(f => ({ mover: f.mover, moverPart: nameOf(project, f.mover), blocker: f.partner, blockerPart: nameOf(project, f.partner), phase: piece.phases[f.phase]?.label ?? String(f.phase), atMm: f.at, ...(f.reason ? { reason: f.reason } : {}) })),
    seatPartners: answer.seat.map(([m, c]) => ({ mover: nameOf(project, m), partner: nameOf(project, c) })),
    deflectionExcused: answer.deflection.map(([m, c]) => `${nameOf(project, m)} x ${nameOf(project, c)}`),
    threadExcused: answer.thread.map(([, c]) => nameOf(project, c)),
    ...(answer.reason ? { reason: answer.reason.replace(/\bocc_[0-9a-f]+\b/g, occ => `${nameOf(project, occ)} (${occ})`) } : {}),
  };
}

function nearestFirst<T extends { phase: number; at: number }>(findings: readonly T[]): T[] {
  return [...findings].sort((a, b) => a.phase - b.phase || a.at - b.at);
}

function merge(head: Pick<OpResult, 'instance' | 'input' | 'order' | 'parts' | 'kind'>, pieces: PieceResult[], phases: readonly Phase[] = []): OpResult {
  const phaseAt = (label: string): number => { const i = phases.findIndex(ph => ph.label === label); return i < 0 ? phases.length : i; };
  const swept = pieces.filter(p => isSwept(p.proof));
  const reasons = [...new Set(pieces.map(p => p.reason).filter((r): r is string => !!r))];
  const threads = [...new Set(pieces.flatMap(p => p.threadExcused))];
  return {
    ...head,
    status: pieces.some(p => p.status === 'collision') ? 'collision' : pieces.some(p => p.status === 'unchecked') ? 'unchecked' : 'clear',
    proof: swept.length ? (swept[0] as PieceResult).proof : pieces.some(p => p.proof === 'boxes') ? 'boxes' : 'none',
    findings: pieces.flatMap(p => p.findings).sort((a, b) => phaseAt(a.phase) - phaseAt(b.phase) || a.atMm - b.atMm),
    seatPartners: pieces.flatMap(p => p.seatPartners),
    deflectionExcused: [...new Set(pieces.flatMap(p => p.deflectionExcused))],
    ...(threads.length ? { threadExcused: threads } : {}),
    probes: pieces.reduce((n, p) => n + p.probes, 0),
    boundProbes: pieces.reduce((n, p) => n + (p.bounds ?? 0), 0),
    ...(reasons.length ? { reason: reasons.slice(0, 3).join(' | ') } : {}),
    ...(swept.length && swept.every(p => p.reused) ? { reused: true } : {}),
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
      if (jobs.slice(0, i).some((other, j) => other.at === job.at && done[j] && 'error' in (done[j] as object))) { done[i] = { error: null }; continue; }
      try { done[i] = { ok: await runPiece(project, sm, catalog, job.piece, deadlineOf(), requestDeadline, answers) }; }
      catch (error) { done[i] = { error }; }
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
    if (failed) {
      const error = (failed.result as { error: unknown }).error;
      arrivals.push({ ...head, status: 'unchecked', proof: 'none', findings: [], seatPartners: [], deflectionExcused: [], probes: 0, reason: error instanceof Error ? error.message : String(error) });
      continue;
    }
    arrivals.push(merge(head, mine.map(x => (x.result as { ok: PieceResult }).ok), pieces[0]?.phases ?? []));
  }
  const status = arrivals.some(a => a.status === 'collision') ? 'collision' : arrivals.some(a => a.status === 'unchecked') ? 'unchecked' : 'clear';
  return { status, arrivals };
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
    const spec = specOf(project, catalog, piece);
    const a = keptAnswer(project.dataset, k) ?? readAnswer(project.dataset, k.ordered);
    if (!a) return false;
    const plan = startPlan(sm, piece, spec, k, a);
    if (plan && !hasAnswer(project.dataset, plan.key)) return false;
  }
  return true;
}

function guidedWork(sm: SampleModel, joinId: string): { op: Operation; pieces: Piece[] }[] {
  return playedOperations(sm, joinId).map(op => ({ op, pieces: piecesOf(op) }));
}
const guidedPieces = (sm: SampleModel, joinId: string): Piece[] => guidedWork(sm, joinId).flatMap(w => w.pieces);
const movingJoins = (model: GraphModel, sm: SampleModel): string[] => model.walk.filter(id => guidedPieces(sm, id).length);

const cardinalWorkingRotation=(r:FrameRotation):boolean=>r.matrix.slice(0,3).every(row=>row.slice(0,3).every(v=>Math.abs(v)<1e-8||Math.abs(Math.abs(v)-1)<1e-8));
const workingBoxKey=(p:string,r:FrameRotation):string=>p+'|'+JSON.stringify(r.matrix.map(row=>row.map(x=>round(x,6))));
async function readWorkingBoxes(project:Project,sm:SampleModel,catalog:Catalog,deadline?:number,readOne?:(part:string,rotation:FrameRotation)=>Promise<Box|undefined>):Promise<void> {
  const needed=new Map<string,[string,FrameRotation]>();
  for(const snapshots of [sm.rotationsBefore,sm.rotationsAfter]) for(const rotations of snapshots?.values()??[]) for(const [p,r] of rotations) {
    const key=workingBoxKey(p,r);
    if(!cardinalWorkingRotation(r)&&catalog.solids.has(realOf(p))&&!catalog.workingBoxes?.has(key)) needed.set(key,[p,r]);
  }
  if(!needed.size) return;
  const read = async (one:(part:string,rotation:FrameRotation)=>Promise<Box|undefined>):Promise<void> => {
    catalog.workingBoxes??=new Map();
    for(const [key,[p,r]] of needed) {
      const box=await one(p,r);
      if(box) catalog.workingBoxes.set(key,box);
    }
  };
  if(readOne) return read(readOne);
  await withGeometry(project,sm.sample,catalog,async({g})=>{
    await read(async(p,r)=>{
      const mover=createMover(g,null,new Map([[p,r]]));
      const boxes=await placementBounds(project,sm.sample,g,mover.sourcePoses(new Map()), deadline === undefined ? undefined : deadline - performance.now());
      return boxes.get(p);
    });
  }, deadline);
}
function turnedSeatBox(sm: SampleModel, catalog: Catalog, p: string, rotation: FrameRotation | undefined): Box | null {
  const raw = sm.sample.seat(p)?.box ?? catalogBox(catalog)(p);
  const exact = rotation && catalog.workingBoxes?.get(workingBoxKey(p, rotation));
  const cardinal = !rotation || cardinalWorkingRotation(rotation);
  if (!raw || (!cardinal && !exact)) return null;
  return rotation ? exact || turnedBox(raw, rotation.matrix) : raw;
}

function seatedPlane(sm: SampleModel, catalog: Catalog, inst: Instance, parts: readonly string[], rotations: ReadonlyMap<string, FrameRotation> | undefined, face: GizmoFace): { plane?: BenchPlane; unread: string[] } {
  const frame = sm.frames.get(inst.id);
  if (frame?.kind !== 'bench') return { unread: [] };
  const unread: string[] = [];
  const boxes = parts.flatMap(p => {
    const box = turnedSeatBox(sm, catalog, p, rotations?.get(p));
    if (!box) { unread.push(p); return []; }
    return [shiftBox(box, frame.offset)];
  });
  if (unread.length) return { unread };
  const plane = benchPlane(sm, inst, face, boxes.length ? boxOf(boxes) : undefined);
  return plane ? { plane, unread } : { unread };
}

interface BenchCrossing { op: Operation; mover: string; face: GizmoFace; phase: number; at: number; depth: number; startDepth?: number }

function turnReach(base: Box, hinge: HingeFrame, d: Vec3, from: number, to: number): number {
  const lo = Math.min(from, to), hi = Math.max(from, to), dk = dot(d, hinge.axis);
  let reach = -Infinity;
  for (let k = 0; k < 8; k++) {
    const v = sub([k & 1 ? base.max[0] : base.min[0], k & 2 ? base.max[1] : base.min[1], k & 4 ? base.max[2] : base.min[2]], hinge.origin), kv = dot(hinge.axis, v);
    const c = dot(d, hinge.origin) + dk * kv, a = dot(d, v) - dk * kv, b = dot(d, cross(hinge.axis, v));
    reach = Math.max(reach, c + a * Math.cos(lo) + b * Math.sin(lo), c + a * Math.cos(hi) + b * Math.sin(hi));
    const peak = Math.atan2(b, a), at = peak + 2 * Math.PI * Math.ceil((lo - peak) / (2 * Math.PI));
    if (at <= hi) reach = Math.max(reach, c + Math.hypot(a, b));
  }
  return reach;
}

function benchCrossings(sm: SampleModel, catalog: Catalog, id: string, face: GizmoFace | undefined): { crossings: BenchCrossing[]; undecided: Map<Operation, { unread: string[]; turning: string[] }> } {
  const crossings: BenchCrossing[] = [], undecided = new Map<Operation, { unread: string[]; turning: string[] }>();
  const open = (op: Operation): { unread: string[]; turning: string[] } => undecided.get(op) ?? (undecided.set(op, { unread: [], turning: [] }).get(op) as { unread: string[]; turning: string[] });
  const node = sm.nodes.get(id);
  if (!node?.exists) return { crossings, undecided };
  const planes = new Map<Instance, ReturnType<typeof seatedPlane>>();
  for (const op of playedOperations(sm, id)) {
    const inst = node.instances.find(i => i.id === op.instance);
    if (!inst || sm.frames.get(inst.id)?.kind !== 'bench') continue;
    let seated = planes.get(inst);
    if (!seated) planes.set(inst, seated = seatedPlane(sm, catalog, inst, inst.partsAfter, sm.rotationsAfter?.get(id), face ?? 'BOTTOM'));
    if (!seated.plane) { if (seated.unread.length) open(op).unread.push(...seated.unread); continue; }
    const plane = seated.plane, hinge = op.hinge ? { axis: op.hinge.axis, origin: op.hinge.origin } : null;
    const turned = (angle: number): boolean => !!hinge && Math.abs(angle) > 1e-9;
    const phases = checkPhases(op), startPose: Pose = { offset: sub(op.start.offset, op.frame), angle: op.start.angle };
    for (const mover of op.movers) {
      const box = turnedSeatBox(sm, catalog, mover, op.rotations?.get(mover));
      if (!box) { open(op).unread.push(mover); continue; }
      const gap = (pose: Pose): number => planeGap(plane, shiftBox(box, pose.offset), op.frame);
      const bound = (a: Pose, b: Pose): number => turnReach(box, hinge as HingeFrame, plane.outward, a.angle, b.angle) + Math.max(dot(a.offset, plane.outward), dot(b.offset, plane.outward)) + dot(op.frame, plane.outward) - plane.extent;
      let turning = false, startGap = -Infinity;
      if (!turned(startPose.angle)) startGap = gap(startPose);
      else if (bound(startPose, startPose) > SUPPORT_MM) turning = true;
      let deepest = startGap, first: { phase: number; at: number } | undefined;
      phases.forEach((ph, k) => {
        if (turned(ph.from.angle) || turned(ph.to.angle)) { if (bound(ph.from, ph.to) > SUPPORT_MM) turning = true; return; }
        const a = gap(ph.from), b = gap(ph.to);
        deepest = Math.max(deepest, a, b);
        if (first || Math.max(a, b) <= SUPPORT_MM) return;
        first = { phase: k, at: (a > SUPPORT_MM ? 0 : (SUPPORT_MM - a) / (b - a)) * len(sub(ph.to.offset, ph.from.offset)) };
      });
      if (turning) open(op).turning.push(mover);
      if (!first && startGap > SUPPORT_MM) { const k = Math.max(0, phases.length - 1), ph = phases[k]; first = { phase: k, at: ph ? len(sub(ph.to.offset, ph.from.offset)) : 0 }; }
      if (first) crossings.push({ op, mover, face: plane.face, phase: first.phase, at: round(first.at, 2), depth: round(deepest, 2), ...(startGap > SUPPORT_MM ? { startDepth: round(startGap, 2) } : {}) });
    }
  }
  return { crossings, undecided };
}

const benchName = (face: GizmoFace): string => `the ${face} bench plane`;
const benchFinding = (project: Project, c: BenchCrossing, phases: readonly Phase[]): Finding => ({
  mover: c.mover, moverPart: nameOf(project, c.mover), blocker: `bench:${c.face}`, blockerPart: benchName(c.face), phase: phases[c.phase]?.label ?? String(c.phase), atMm: c.at,
  reason: `${c.depth} mm through ${benchName(c.face)}${c.startDepth !== undefined ? ' from where the step starts' : ''}`,
});

const benchUndecided = (project: Project, open: { unread: string[]; turning: string[] }[]): string => {
  const unread = [...new Set(open.flatMap(o => o.unread))], turning = [...new Set(open.flatMap(o => o.turning))];
  return [...(unread.length ? [`The bench plane check needs the read turned bounds of ${partsText(project, unread).slice(0, 200)}`] : []),
    ...(turning.length ? [`The bench plane check cannot prove ${partsText(project, turning).slice(0, 200)} clear of the bench plane while turned`] : [])].join('; ');
};

export function geometryStatus(project: Project, model: GraphModel, joins: string[]): Promise<Json> {
  const stale: string[] = [];
  const unknown = new Map<string, string>();
  let fresh = 0;
  for (const family of [...new Set(model.samples.map(m => m.sample.family))]) {
    const sm = familyCheck(project, model, family);
    if (!sm) continue;
    const catalog = knownCatalog(project, geometrySample(sm));
    if (!catalog) { unknown.set(familyLabel(family), `${sm.sample.label}: its CAD solids have not been read yet (a check reads them)`); continue; }
    withProofScope(() => {
    for (const id of joins) {
      if (!guidedPieces(sm, id).length) continue;
      if (joinAnswered(project, sm, catalog, id)) fresh++;
      else stale.push(`${id} for ${familyLabel(family)}`);
    }
    }, {fresh: true});
  }
  return Promise.resolve({ cached: fresh, stale: stale.length, staleChecks: stale.slice(0, 50), ...(unknown.size ? { unknown: Object.fromEntries(unknown) } : {}) });
}

export function cachedAnswers(dataset: string): { arrivals: { deflectionExcused: string[] }[] }[] {
  return allAnswers(dataset).map(a => ({ arrivals: [{ deflectionExcused: a.excusedNames ?? [] }] }));
}

interface ProgressFields { join: string; family: string; ms: number; done: number; total: number; cached: boolean }
export type CheckProgress = ProgressFields & (
  { phase?: 'join'; status: JoinSampleResult['status'] } |
  { phase: 'catalog'; status: 'loading' | 'ready' | 'unchecked'; catalogDone: number; catalogTotal: number }
);

export function geometrySample(sm:SampleModel):SampleModel['sample']{
  if(!sm.sample.narration?.size)return sm.sample;
  const parts=new Set<string>();
  for(const node of sm.nodes.values())for(const instance of node.instances)for(const id of instance.partsAfter)parts.add(realOf(id));
  for(const operations of sm.operations.values())for(const op of operations)for(const id of [...op.movers,...op.present])parts.add(realOf(id));
  return withNarrationParticipants(sm.sample,parts);
}

export function checkJoins(project: Project, model: GraphModel, joins: string[], families: string[], opts: { timeoutMs: number; arrivalTimeoutMs?: number; force?: boolean; onProgress?: (p: CheckProgress) => void }, catalogOf: typeof solidCatalog = solidCatalog): Promise<Json> {
  return withProofScope(() => checkJoinsRead(project, model, joins, families, opts, catalogOf));
}
async function checkJoinsRead(project: Project, model: GraphModel, joins: string[], families: string[], opts: { timeoutMs: number; arrivalTimeoutMs?: number; force?: boolean; onProgress?: (p: CheckProgress) => void }, catalogOf: typeof solidCatalog): Promise<Json> {
  const results: (JoinSampleResult & { family: string })[] = [];
  const t0 = performance.now();
  const deadline = t0 + opts.timeoutMs;
  const arrivalMs = opts.arrivalTimeoutMs ?? 600000;
  let ran = 0, hits = 0, laneUse = 1;
  const answers = keptOf(project.dataset, opts.force);
  const order = model.walk.filter(id => joins.includes(id));
  const checks = families.map(family => ({ family, sm: familyCheck(project, model, family) })).filter((c): c is { family: string; sm: SampleModel } => !!c.sm);
  type Task = { family: string; sm: SampleModel; id: string };
  const tasks: Task[] = [];
  for (const { family, sm } of checks) for (const id of order) if (sm.nodes.get(id)?.exists) tasks.push({ family, sm, id });
  const physical = (task: Task): boolean => withProofScope(() => guidedPieces(task.sm, task.id).length > 0, {fresh: true});
  const needed = [...new Map(tasks.filter(physical).map(task => [task.sm.sample.key, task])).values()];
  const catalogs = new Map<string, Catalog | string>();
  const preparing = new Set(needed.map(task => task.sm.sample.key));
  let done = 0, catalogDone = 0;
  for (const { family, sm, id } of needed) {
    const t1 = performance.now();
    const progress = (status: 'loading' | 'ready' | 'unchecked'): void => opts.onProgress?.({ phase: 'catalog', join: id, family: familyLabel(family), status, ms: Math.round(performance.now() - t1), done, total: tasks.length, cached: false, catalogDone, catalogTotal: needed.length });
    progress('loading');
    try {
      if (performance.now() >= deadline) throw new GeometryUnavailable('request budget expired before CAD catalog preparation');
      const catalog = await catalogOf(project, geometrySample(sm), deadline, catalogDone ? [] : needed.slice(1).map(task => geometrySample(task.sm)));
      if (performance.now() >= deadline) throw new GeometryUnavailable('request budget expired during CAD catalog preparation');
      catalogs.set(sm.sample.key, catalog);
      catalogDone++; progress('ready');
    } catch (error) {
      catalogs.set(sm.sample.key, error instanceof Error ? error.message : String(error));
      catalogDone++; progress('unchecked');
    }
  }
  const record = (r: JoinSampleResult & { family: string }): void => {
    results.push(r);
    opts.onProgress?.({ join: r.join, family: r.family, status: r.status, ms: r.ms, done: ++done, total: Math.max(tasks.length, done), cached: r.cached });
  };
  const unchecked = (reason: string): OpResult => ({ instance: '', input: 0, order: 0, parts: '', kind: '', status: 'unchecked', proof: 'none', findings: [], seatPartners: [], deflectionExcused: [], probes: 0, reason });
  const pieceDeadline = (): number => Math.min(performance.now() + arrivalMs, deadline);
  const runTask = async ({ family, sm, id }: Task): Promise<void> => {
    const base = { join: id, sample: sm.sample.label, config: sm.sample.key, family: familyLabel(family) };
    if (!guidedPieces(sm, id).length) {
      if (sm.nodes.get(id)?.exists) record({ ...base, cached: true, ms: 0, status: 'clear', arrivals: [] });
      return;
    }
    const catalog = catalogs.get(sm.sample.key);
    if (!catalog || typeof catalog === 'string') { record({ ...base, cached: false, ms: 0, status: 'unchecked', arrivals: [unchecked(`${sm.sample.label}: ${String(catalog)}`)] }); return; }
    if (performance.now() > deadline) { record({ ...base, cached: false, ms: 0, status: 'unchecked', arrivals: [], notRun: true }); return; }
    const t1 = performance.now();
    const r = await checkOne(project, sm, catalog, id, pieceDeadline, deadline, answers);
    const allKept = r.arrivals.every(a => a.reused || a.proof === 'boxes');
    const msHere = Math.round(performance.now() - t1);
    record({ ...base, cached: allKept, ms: msHere, ...r });
    if (allKept) hits++; else ran++;
  };
  const lanes = lanesFor(Math.min(laneCount(), Math.max(1, tasks.length)));
  laneUse = lanes.length;
  let nextTask = 0;
  await Promise.all(lanes.map(lane => inLane(lane, () => laneNow.run(lane, async () => {
    while (nextTask < tasks.length) {
      working(lane.id, 1);
      try { const task=tasks[nextTask++] as Task; await withProofScope(() => runTask(task), {fresh: true}); } finally { working(lane.id, -1); }
    }
    await helpJoins(lane);
  }))));
  while (unanswered.size) await Promise.all([...unanswered]);
  for (const { sm } of checks) if (!catalogs.has(sm.sample.key)) {
    const known = knownCatalog(project, geometrySample(sm));
    if (known) catalogs.set(sm.sample.key, known);
  }
  for (const { family, sm } of checks) await withProofScope(async () => {
    const catalog = catalogs.get(sm.sample.key);
    if (!catalog || typeof catalog === 'string') return;
    if (preparing.has(sm.sample.key)) {
      try { await readWorkingBoxes(project, sm, catalog, deadline); }
      catch { /* a box that could not be read leaves its bench crossing undecided below */ }
    }
    const grounds = groundFacesOf(model), held = handJoins(model.graph);
    for (const r of results) {
      if (r.family !== familyLabel(family) || held.has(r.join)) continue;
      const work = guidedWork(sm, r.join).filter(w => w.pieces.length);
      if (work.length !== r.arrivals.length) continue;
      const bench = benchCrossings(sm, catalog, r.join, grounds.get(r.join));
      for (const c of bench.crossings) {
        const a = r.arrivals[work.findIndex(w => w.op === c.op)];
        if (!a) continue;
        a.findings.push(benchFinding(project, c, checkPhases(c.op)));
        a.status = 'collision'; r.status = 'collision';
      }
      for (const [op, open] of bench.undecided) {
        const a = r.arrivals[work.findIndex(w => w.op === op)];
        if (!a || a.status !== 'clear') continue;
        a.status = 'unchecked'; a.reason = benchUndecided(project, [open]);
        if (r.status !== 'collision') r.status = 'unchecked';
      }
    }
  }, {fresh: true});
  const count = (list: JoinSampleResult[]) => {
    const arrivals = list.flatMap(r => r.arrivals);
    const accepted = list.filter(r => r.status === 'accepted').length;
    return {
      checks: list.length,
      clear: list.filter(r => r.status === 'clear').length,
      ...(accepted ? { accepted } : {}),
      collision: list.filter(r => r.status === 'collision').length,
      unchecked: list.filter(r => r.status === 'unchecked').length,
      arrivals: arrivals.length,
      sweptHere: arrivals.filter(a => isSwept(a.proof) && !a.reused).length,
      reusedCongruent: arrivals.filter(a => a.reused).length,
      clearByBoxes: arrivals.filter(a => a.proof === 'boxes').length,
      collidingArrivals: arrivals.filter(a => a.status === 'collision').length,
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
      const status: OpResult['status'] = a.status === 'collision' && findings.length > 0 && findings.every(f => f.accepted) ? 'accepted' : a.status;
      return { ...a, status, findings };
    });
    const status: JoinSampleResult['status'] = r.status !== 'collision' ? r.status
      : arrivals.some(a => a.status === 'collision') ? 'collision'
      : arrivals.some(a => a.status === 'unchecked') ? 'unchecked'
      : arrivals.some(a => a.status === 'accepted') ? 'accepted'
      : r.status;
    return { ...r, status, arrivals };
  });
  const familiesOut = checks.map(({ family, sm }) => withProofScope(() => {
    const label = familyLabel(family);
    const here = said.filter(r => r.family === label);
    const catalog = catalogs.get(sm.sample.key);
    const open: { join: string; why: string }[] = [];
    const required = movingJoins(model, sm);
    for (const id of required) {
      const r = here.find(x => x.join === id);
      if (r) {
        if (r.status === 'unchecked' || r.arrivals.some(a => a.status === 'unchecked')) open.push({ join: id, why: r.notRun ? 'not run within the budget' : (r.arrivals.find(a => a.status === 'unchecked')?.reason ?? 'unchecked').slice(0, 160) });
        continue;
      }
      if (!catalog || typeof catalog === 'string') { open.push({ join: id, why: catalog === undefined ? 'its CAD solids were not read by this check' : 'its CAD solids could not be read' }); continue; }
      if (!joinAnswered(project, sm, catalog, id)) open.push({ join: id, why: 'not checked yet' });
    }
    const status = open.length ? `partly checked: ${required.length - open.length} of ${required.length} joins have current answers (${open.slice(0, 6).map(o => `${o.join}: ${o.why}`).join('; ')})` : 'checked';
    return { family: label, checkedAt: sm.sample.label, status, joins: required.length, ...count(here), ...(open.length ? { notChecked: open.map(o => o.join) } : {}) };
  }, {fresh: true}));
  const whole = said.filter(r => r.status === 'accepted').length;
  const summary = { ...count(said), ...(covered ? { acceptedProjectWide: { findings: covered, joins: whole } } : {}), ran, cached: hits, lanes: laneUse, ms: Math.round(performance.now() - t0) };
  return { summary, families: familiesOut, session: sessionInfo(), results: said };
}

function probeOp(op: Operation, legs: Vec3[]): Operation {
  const into = { seat: true, deflection: true, thread: op.screw };
  const none = { seat: false, deflection: false, thread: false };
  const points: Vec3[] = [...legs.map(v => add(op.frame, v)), op.frame];
  const phases: Phase[] = [];
  for (let k = 0; k < points.length - 1; k++) phases.push({ kind: 'line', from: { offset: points[k] as Vec3, angle: 0 }, to: { offset: points[k + 1] as Vec3, angle: 0 }, permits: k === points.length - 2 ? into : none, label: k === points.length - 2 ? 'into the seat' : `to waypoint ${k + 2}`, weight: 1 });
  return { ...op, hinge: null, phases, start: phases[0]?.from ?? { offset: op.frame, angle: 0 }, end: { offset: op.frame, angle: 0 }, returns: false };
}

const AXES: [string, Vec3][] = [['+x', [1, 0, 0]], ['-x', [-1, 0, 0]], ['+y', [0, 1, 0]], ['-y', [0, -1, 0]], ['+z', [0, 0, 1]], ['-z', [0, 0, -1]]];

export async function freeDirections(project: Project, sm: SampleModel, joinId: string, opts: { timeoutMs: number; bench?: boolean }): Promise<Json[]> {
  const out: Json[] = [];
  const t0 = performance.now();
  const node = sm.nodes.get(joinId);
  const inst = node?.instances[0];
  if (!inst) return out;
  let catalog: Catalog;
  try { catalog = await solidCatalog(project, geometrySample(sm)); } catch (error) { return [{ status: 'unchecked', reason: error instanceof Error ? error.message : String(error) }]; }
  const seat = (id: string) => sm.sample.seat(id);
  for (const op of (sm.operations.get(joinId) ?? []).filter(o => o.instance === inst.id && o.kind !== 'unit' && o.kind !== 'actuate').sort((a, b) => a.order - b.order)) {
    const own = new Set([...inst.baseParts, ...inst.startParts]);
    for (const other of inst.arrivals) if (other.order < op.order) for (const p of other.occ) own.add(p);
    const base = opts.bench ? { ...op, present: [...own].filter(p => !op.movers.includes(p)), displaced: [] } : op;
    const first = seat(op.movers[0] ?? '');
    const dirs = [...AXES];
    if (op.movers.length === 1 && first?.fastener?.head && !dirs.some(([, v]) => len(sub(v, first.fastener?.head ?? [0, 0, 0])) < 1e-6)) dirs.push(['head ' + dirText(first.fastener.head), first.fastener.head]);
    const rows: Json[] = [];
    for (const [label, d] of dirs) {
      if (performance.now() - t0 > opts.timeoutMs) { rows.push({ dir: label, status: 'unchecked', reason: 'time budget' }); continue; }
      const distance = clearingDistance(seat, op.movers, base.present, d);
      try {
        const piece: Piece = { op: probeOp(base, [scale(d, distance)]), movers: op.movers, phases: [] };
        piece.phases = checkPhases(piece.op);
        const r = await runPiece(project, sm, catalog, piece, t0 + opts.timeoutMs);
        rows.push({ dir: label, distance: round(distance, 1), status: r.status, proof: r.proof, ...(r.findings.length ? { blockers: r.findings.slice(0, 4).map(f => `${f.blockerPart} at ${f.atMm} mm`) } : {}), ...(r.reason ? { reason: r.reason } : {}) });
      } catch (error) {
        rows.push({ dir: label, status: 'unchecked', reason: error instanceof Error ? error.message : String(error) });
      }
    }
    const screw = op.movers.length === 1 && first?.fastener?.head ? first : null;
    out.push({
      input: op.input, order: op.order, parts: partsText(project, op.movers), current: op.phases.map(ph => ph.label).join(', '),
      directions: rows,
      ...(screw ? { driverAccess: rows.find(r => String(r['dir']).startsWith('head') || r['dir'] === dirText(screw.fastener?.head ?? [0, 0, 1])) ?? null } : {}),
    });
  }
  return out;
}

export interface JoinProof {
  join: string
  identity: string
  formerIdentity?: string
  motionKeys: string[]
  motionIncomplete?: string
  status: 'proven' | 'collision' | 'unchecked' | 'pending'
  collisions?: { part: string; blocker: string; phase: string; at: number; reason?: string; mover?: string; other?: string; operation?: string; operationIdentity?: string; formerOperationIdentities?: string[]; contactIdentity?: string }[]
  why?: string
}

const physicalJson = (value: unknown): string => JSON.stringify(value, (_key, v: unknown) => v instanceof Map ? [...v].sort(([a], [b]) => String(a).localeCompare(String(b))) : v instanceof Set ? [...v].sort() : v);
const physicalHash = (value: unknown): string => crypto.createHash('sha256').update(physicalJson(value)).digest('hex');

function operationJson(op: Operation, kept: RotationTexts): string {
  const maps: Map<string, FrameRotation>[] = [];
  const slot = (m: Map<string, FrameRotation> | undefined): Map<string, FrameRotation> | string | undefined => { if (!(m instanceof Map) || m.size < ROTATIONS_KEPT_FROM) return m; maps.push(m); return `\u0000rotations ${maps.length - 1}\u0000`; };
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
function rotationsJson(rotations: Map<string, FrameRotation>, kept: RotationTexts): string {
  const keys = [...rotations.keys()], list = keys.join('\u0000');
  let sorted = kept.orders.get(list);
  if (!sorted) kept.orders.set(list, sorted = [...keys].sort((a, b) => String(a).localeCompare(String(b))));
  let out = '[';
  sorted.forEach((key, i) => { out += `${i ? ',' : ''}[${JSON.stringify(key)},${rotationText(rotations.get(key) as FrameRotation, kept)}]`; });
  return out + ']';
}
function rotationText(r: FrameRotation, kept: RotationTexts): string {
  let text = kept.texts.get(r);
  if (text === undefined) kept.texts.set(r, text = physicalJson(r));
  return text;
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
  const v = (x: Vec3): Vec3 => digits === undefined ? x : roundVec(x, digits).map(n => n + 0) as Vec3;
  const pose = (p: Pose): Pose => ({ ...p, offset: v(sub(p.offset, at)) });
  const weight = (w: number): number => digits === undefined ? w : Math.round(w * 10 ** digits) / 10 ** digits + 0;
  const phases = (list: Phase[]): Phase[] => list.map(ph => ({ ...ph, from: pose(ph.from), to: pose(ph.to), weight: weight(ph.weight) }));
  const relative = (p: Pose): Pose => ({ ...p, offset: v(p.offset) });
  return { ...op, frame: v(sub(op.frame, at)), start: pose(op.start), end: pose(op.end), phases: phases(op.phases),
    ...(digits === undefined ? {} : { displaced: op.displaced.map(([id, x]) => [id, v(x)] as [string, Vec3]) }),
    ...(digits !== undefined && op.concurrent ? { concurrent: op.concurrent.map(c => ({ ...c, displaced: c.displaced.map(([id, x]) => [id, v(x)] as [string, Vec3]), phases: c.phases.map(ph => ({ ...ph, from: relative(ph.from), to: relative(ph.to), weight: weight(ph.weight) })) })) } : {}),
    ...(op.stack?.unstaged ? { stack: { ...op.stack, unstaged: v(sub(op.stack.unstaged, at)) } } : {}) };
}
export function operationIdentity(project: Project, sm: SampleModel, catalog: Catalog, op: Operation, everyRotation = false, asPlayed: false | 'played' | 'unit' = false): string {
  return operationIdentityWith(project, sm, catalog, op, everyRotation, new Map(), rotationTexts(), asPlayed);
}
function operationIdentityWith(project: Project, sm: SampleModel, catalog: Catalog, played: Operation, everyRotation: boolean, partJson: Map<string, string>, kept: RotationTexts, asPlayed: false | 'played' | 'unit' = false): string {
  const op = asPlayed === 'played' ? played : asPlayed === 'unit' ? benchLocal(sm, played) : benchLocal(sm, played, 3);
  const parts = [...new Set([...op.movers, ...op.present])].sort();
  const part = (id: string): string => {
    let json = partJson.get(id);
    if (json === undefined) partJson.set(id, json = physicalJson({ id, seat: physicalFacts(sm.sample.seat(id)), facts: physicalFacts(project.occ.get(id)), solids: catalog.solids.get(realOf(id)), missing: catalog.missing.get(id), connections: project.connectionsOf.get(id) ?? [] }));
    return json;
  };
  const hash = crypto.createHash('sha256');
  hash.update(`{"version":"operation-finding-1","checker":${JSON.stringify(CHECKER_VERSION)},"family":${JSON.stringify(sm.sample.family)},"config":${JSON.stringify(sm.sample.key)},"op":`);
  hash.update(operationJson(everyRotation ? op : ownRotations(op), kept));
  hash.update(`,"motionKeys":${physicalJson(piecesOf(asPlayed ? played : op).map(piece => keyOf(project, sm, catalog, piece)?.key ?? null))},"parts":[`);
  parts.forEach((id, i) => { if (i) hash.update(','); hash.update(part(id)); });
  return hash.update(']}').digest('hex');
}
type KeptOperation = { project: Project; sm: SampleModel; catalog: Catalog; identity: string; former: string[] };
function operationIdentities(project: Project, sm: SampleModel, catalog: Catalog): (op: Operation) => KeptOperation {
  const parts = new Map<string, string>(), texts = rotationTexts(), ops = proofScope.getStore()?.operations ?? new WeakMap<Operation, KeptOperation>();
  const of = (op: Operation, every: boolean, way: false | 'played' | 'unit' = false): string => operationIdentityWith(project, sm, catalog, op, every, parts, texts, way);
  return op => {
    const known = ops.get(op);
    if (known?.project === project && known.sm === sm && known.catalog === catalog) return known;
    const identity = of(op, false), before = beforeLoweredFlexure(op);
    const played = sm.frames.get(op.instance)?.kind === 'bench' ? (['played', 'unit'] as const).flatMap(way => [of(op, false, way), of(op, true, way), ...(before ? [of(before, true, way)] : [])]) : [];
    const kept = { project, sm, catalog, identity, former: [...new Set([of(op, true), ...(before ? [of(before, true)] : []), ...played])].filter(id => id !== identity) };
    ops.set(op, kept);
    return kept;
  };
}
export function contactIdentity(project: Project, sm: SampleModel, catalog: Catalog, op: Operation, mover: string, other: string): string {
  const pair = new Set([mover, other]);
  const own = <V>(m: Map<string, V> | undefined): Map<string, V> | undefined => m && new Map([...m].filter(([p]) => pair.has(p)));
  const motion = { ...op, movers: op.movers.filter(p => pair.has(p)), present: op.present.filter(p => pair.has(p)), displaced: op.displaced.filter(([p]) => pair.has(p)), rotations: own(op.rotations),
    concurrent: (op.concurrent ?? []).filter(c => c.movers.some(p => pair.has(p)) || c.displaced.some(([p]) => pair.has(p))).map(c => ({ ...c, movers: c.movers.filter(p => pair.has(p)), displaced: c.displaced.filter(([p]) => pair.has(p)), rotations: own(c.rotations) })) };
  return physicalHash({
    version: 'contact-1', checker: CHECKER_VERSION, family: sm.sample.family, config: sm.sample.key, op: motion,
    parts: [...pair].sort().map(id => ({ id, seat: physicalFacts(sm.sample.seat(id)), facts: physicalFacts(project.occ.get(id)), solids: catalog.solids.get(realOf(id)), missing: catalog.missing.get(id) })),
  });
}
interface IdentityMemo { ground: Map<string, string>; walk: Map<string, number>; steps: Map<string, string[]>; ops: WeakMap<Operation, Buffer>; parts: Map<string, Buffer>; rotations: RotationTexts; everyRotation: boolean }
const identityMemo = (model: GraphModel, everyRotation = false): IdentityMemo => {
  const walk = new Map<string, number>(), steps = new Map<string, string[]>();
  model.walk.forEach((id, i) => { if (!walk.has(id)) walk.set(id, i); });
  for (const st of model.steps) steps.set(st.join, [...steps.get(st.join) ?? [], st.key]);
  const ground = new Map<string, string>(groundFacesOf(model));
  for (const id of handJoins(model.graph)) ground.set(id, 'HAND');
  return { ground, walk, steps, ops: new WeakMap(), parts: new Map(), rotations: rotationTexts(), everyRotation };
};
export function physicalIdentity(model: GraphModel, sm: SampleModel, id: string, catalog: Catalog | null = knownCatalog(model.project, geometrySample(sm))): string {
  return identityWith(model, sm, id, catalog, identityMemo(model));
}
export function physicalIdentities(model: GraphModel, sm: SampleModel, catalog: Catalog | null = knownCatalog(model.project, geometrySample(sm)), everyRotation = false): (id: string) => string {
  const solids = catalog ? crypto.createHash('sha256').update(JSON.stringify([catalog.key, [...catalog.solids], [...catalog.missing]])).digest('hex') : '';
  const key = `${physicalContentKey(model)}|${sm.sample.key}|${sm.sample.family}|${sm.sample.seatsHash}|${solids}|${everyRotation}`;
  if (keptIdentities.size > 4096) keptIdentities.clear();
  const known = keptIdentities.get(key) ?? new Map<string, string>(), memo = once(() => identityMemo(model, everyRotation));
  keptIdentities.set(key, known);
  return id => { let identity = known.get(id); if (identity === undefined) known.set(id, identity = identityWith(model, sm, id, catalog, memo())); return identity; };
}
const keptIdentities = new Map<string, Map<string, string>>(), contentKeys = new WeakMap<GraphModel, string>(), once = <T>(make: () => T): (() => T) => { let v: T | undefined; return () => v ??= make(); };
function physicalContentKey(model: GraphModel): string {
  const { presentation, rev: _rev, notesWrite: _notes, ...rest } = model.graph as Graph & { notesWrite?: unknown };
  const steps = Object.fromEntries(Object.entries(presentation?.steps ?? {}).map(([id, { title: _title, ...step }]) => [id, step]));
  return keptIn(contentKeys, model, () => crypto.createHash('sha256').update(JSON.stringify([model.project.contentHash, model.project.directionalHash, rest, { ...presentation, title: undefined, steps }])).digest('hex'));
}
export const identityCounters = { computed: 0 };
function identityWith(model: GraphModel, sm: SampleModel, id: string, catalog: Catalog | null, memo: IdentityMemo): string {
  identityCounters.computed++;
  const ops = playedOperations(sm, id), node = sm.nodes.get(id);
  const copies = !sm.copies ? [] : (node?.instances ?? []).flatMap(inst => [
    ...[sm.copies.instances.get(instanceKey(id, inst.id))].flatMap(w => w ? [{ instance: inst.id, of: w.of, mapping: w.mapping }] : []),
    ...[...new Set(inst.arrivals.map(a => a.order))].flatMap(order => { const w = sm.copies.windows.get(windowKey(id, inst.id, order)); return w ? [{ instance: inst.id, order, of: w.of, mapping: w.mapping }] : []; }),
  ]);
  const parts = new Set(ops.flatMap(op => [...op.movers, ...op.present]));
  for (const inst of node?.instances ?? []) for (const p of [...inst.startParts, ...inst.baseParts, ...inst.partsAfter, ...(sm.present?.get(`${id}|${inst.id}`) ?? [])]) parts.add(p);
  const earlier = model.walk.slice(0, memo.walk.get(id) ?? -1).flatMap(j => (sm.operations.get(j) ?? []).filter(op => !op.copy && op.movers.some(p => parts.has(p))));
  const ground = memo.ground;
  const opJson = (op: Operation): Buffer => { let json = memo.ops.get(op); if (!json) { const local = benchLocal(sm, op); memo.ops.set(op, json = Buffer.from(operationJson(memo.everyRotation ? local : ownRotations(local), memo.rotations))); } return json; };
  const turned = memo.everyRotation ? undefined : (() => {
    const shown = new Set<string>(parts), ends = new Set<string>(parts);
    for (const key of memo.steps.get(id) ?? []) {
      const state = sm.states.get(key);
      if (!state) continue;
      for (const p of [...state.start, ...(state.hiddenInstalled ?? [])]) shown.add(p);
      for (const p of [...state.finish, ...(state.hiddenInstalled ?? []), ...(state.represented ?? []).flatMap(r => r.copies.flat())]) ends.add(p);
    }
    const of = (rotations: ReadonlyMap<string, FrameRotation> | undefined, parts: Set<string>): string => `[${[...parts].filter(p => rotations?.get(p)).sort().map(p => `[${JSON.stringify(p)},${rotationText(rotations?.get(p) as FrameRotation, memo.rotations)}]`).join(',')}]`;
    return `{"start":${of(sm.rotationsBefore?.get(id), shown)},"end":${of(sm.rotationsAfter?.get(id), ends)}}`;
  })();
  const partJson = (p: string): Buffer => {
    let json = memo.parts.get(p);
    if (!json) memo.parts.set(p, json = Buffer.from(physicalJson({ id: p, seat: physicalFacts(sm.sample.seat?.(p)), facts: physicalFacts(model.project.occ.get(p)), solids: catalog?.solids.get(p), missing: catalog?.missing.get(p), connections: model.project.connectionsOf?.get(p) ?? [] })));
    return json;
  };
  const hash = crypto.createHash('sha256');
  const list = (items: Buffer[]): void => { hash.update('['); items.forEach((item, i) => { if (i) hash.update(','); hash.update(item); }); hash.update(']'); };
  const fields: [string, string | (() => void) | undefined][] = [
    ['version', physicalJson(CHECKER_VERSION)], ['family', physicalJson(sm.sample.family)],
    ['ops', () => list(ops.map(opJson))], ['earlier', () => list(earlier.map(opJson))],
    ['ground', physicalJson([ground.get(id) ?? 'BOTTOM', ...earlier.map(op => ground.get(op.join) ?? 'BOTTOM')])],
    ['instances', physicalJson(node?.instances.map(i => ({ origin: i.origin, base: i.baseParts, start: i.startParts, after: i.partsAfter })))],
    ['copies', physicalJson(copies)],
    ['parts', () => list([...parts].sort().map(partJson))],
    ['turned', turned],
  ];
  let first = true;
  for (const [key, json] of fields) {
    if (json === undefined) continue;
    hash.update(`${first ? '{' : ','}${JSON.stringify(key)}:`);
    first = false;
    if (typeof json === 'string') hash.update(json);
    else json();
  }
  return hash.update(first ? '{}' : '}').digest('hex');
}

export interface PhysicalIssue {
  code: 'SWEEP_COLLISION' | 'CAD_GEOMETRY_GAP'
  join: string; sample: string; identity: string; proofIdentity: string; motionKeys: string[]; message: string
  parts: string[]; operation?: string; phase?: string; at?: number
  operationIdentity?: string
  formerIdentities?: string[]
  contactReason?: string
  contactIdentity?: string
}
function legacyFindingIdentity(issue: PhysicalIssue): string {
  const base = { join: issue.join, sample: issue.sample, proofIdentity: issue.proofIdentity, motionKeys: issue.motionKeys };
  const physical = { code: issue.code, parts: issue.parts, ...(issue.operation !== undefined ? { operation: issue.operation } : {}), ...(issue.phase !== undefined ? { phase: issue.phase } : {}), ...(issue.at !== undefined ? { at: issue.at } : {}) };
  return physicalHash([base, physical]);
}
function findingIdentity(issue: PhysicalIssue): string {
  if (issue.code !== 'SWEEP_COLLISION' || !issue.operationIdentity) return legacyFindingIdentity(issue);
  return physicalHash(['operation-finding-1', issue.join, issue.sample, issue.operationIdentity, issue.code, issue.parts, issue.operation, issue.phase, issue.at, issue.contactReason ?? null]);
}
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

export function acceptedPhysicalIssue(model: GraphModel, issue: PhysicalIssue, prior: PhysicalIssue[] = []): { acceptance: Acceptance; acceptanceEvidence?: PhysicalIssue } | null {
  if (issue.code === 'CAD_GEOMETRY_GAP') return null;
  const join = model.graph.joins.find(j => j.id === issue.join);
  let evidence: PhysicalIssue | undefined;
  const entry = join?.intent?.acceptances?.find(a => {
    if (a.code !== issue.code) return false;
    if (a.identity === issue.identity) return true;
    if (issue.formerIdentities?.includes(a.identity)) { evidence = issue; return true; }
    if (findingIdentity(issue) !== issue.identity) return false;
    const witnesses = [...prior, ...physicalAcceptanceEvidence(model.graph.dataset, model.project.root)];
    const bound = witnesses.find(old => old.code === issue.code && old.identity === issue.identity && !!old.formerIdentities?.includes(a.identity));
    if (bound) { evidence = bound; return true; }
    if (issue.code !== 'SWEEP_COLLISION' || !issue.operationIdentity) return false;
    evidence = [issue, ...witnesses].find(old =>
      old.code === 'SWEEP_COLLISION' && !!old.operationIdentity && (findingIdentity(old) === issue.identity || !!issue.formerIdentities?.includes(findingIdentity(old))) && legacyFindingIdentity(old) === a.identity);
    return !!evidence;
  });
  return entry ? { acceptance: entry, ...(evidence ? { acceptanceEvidence: evidence } : {}) } : null;
}
function projectAcceptanceOf(model: GraphModel, issue: Pick<PhysicalIssue, 'code' | 'parts'>): ProjectAcceptance | null {
  if (issue.code !== 'SWEEP_COLLISION' || !model.graph.acceptances?.length) return null;
  const names = issue.parts.map(id => nameOf(model.project, realOf(id)));
  return model.graph.acceptances.find(r => r.components.some(c => names.some(name => globMatch(c, name)))) ?? null;
}
export function acceptedBy(model: GraphModel, issue: PhysicalIssue): Said | null {
  const own = acceptedPhysicalIssue(model, issue), wide = own ? null : projectAcceptanceOf(model, issue);
  return own ? saidOf(own.acceptance) : wide ? saidProjectWide(wide) : null;
}
const saidProjectWide = (wide: ProjectAcceptance): Said => ({ reason: wide.reason, projectWide: { name: wide.name, by: wide.by, on: wide.on } });
export interface Said { reason?: string; decision?: string; projectWide?: Pick<ProjectAcceptance, 'name' | 'by' | 'on'> }
export const saidOf = (a: Acceptance): Said => ({ ...(a.reason ? { reason: a.reason } : {}), ...(a.decision ? { decision: a.decision } : {}) });

export function proofOf(project: Project, model: GraphModel, unchecked: ReadonlyMap<string, string> = new Map(), catalogOf: (sm: SampleModel) => Catalog | null = sm => knownCatalog(project, geometrySample(sm))): { family: string; checkedAt: string; joins: JoinProof[] }[] {
  return withProofScope(() => proofOfRead(project, model, unchecked, catalogOf));
}
function proofOfRead(project: Project, model: GraphModel, unchecked: ReadonlyMap<string, string>, catalogOf: (sm: SampleModel) => Catalog | null): { family: string; checkedAt: string; joins: JoinProof[] }[] {
  const out: { family: string; checkedAt: string; joins: JoinProof[] }[] = [];
  for (const family of [...new Set(model.samples.map(m => m.sample.family))]) {
    const sm = familyCheck(project, model, family);
    if (!sm) continue;
    out.push(proofScope.run({ ...proofScope.getStore() as ProofScope, boxes: new WeakMap(), turned: new WeakMap() }, () => {
    const label = familyLabel(family);
    const catalog = catalogOf(sm);
    const identityOf = physicalIdentities(model, sm, catalog), formerOf = physicalIdentities(model, sm, catalog, true);
    const formerProof = (join: string, identity: string): { formerIdentity?: string } => { const old = formerOf(join); return old !== identity ? { formerIdentity: old } : {}; };
    const steps = model.walk.filter(id => { const n = sm.nodes.get(id); return !!n?.exists && n.join.verb !== 'given' && n.join.verb !== 'reference'; });
    if (!catalog) return { family: label, checkedAt: sm.sample.label, joins: steps.map(join => ({ join, identity: identityOf(join), motionKeys: [], status: unchecked.has(`${label}|${join}`) ? 'unchecked' as const : 'pending' as const, why: unchecked.get(`${label}|${join}`) ?? `${sm.sample.label}: its CAD solids have not been read yet (a proof reads them)` })) };
    const grounds = groundFacesOf(model), held = handJoins(model.graph);
    const opIdentity = operationIdentities(project, sm, catalog);
    const joins: JoinProof[] = [];
    for (const id of steps) {
      const collisions: NonNullable<JoinProof['collisions']> = [];
      const motionKeys: string[] = [];
      let open = false;
      let gap: string | undefined;
      for (const piece of guidedPieces(sm, id)) {
        const op = piece.op;
        const spec = specOf(project, catalog, piece);
        const k = keyOf(project, sm, catalog, piece);
        if (!k) {
          open = true;
          const lost = [...piece.movers.filter(p => !catalog.solids.get(realOf(p))?.length), ...absentParts(sm, catalog, piece, spec).reachable];
          gap = `Required CAD solids are unavailable: ${lost.slice(0, 3).map(p => `${nameOf(project, p)} (${catalog.missing.get(p) ?? 'not in the source'})`).join(', ')}`;
          continue;
        }
        if (k) motionKeys.push(k.key);
        if (!sweepsAny(k)) continue;
        const a = k ? keptAnswer(project.dataset, k) : null;
        if (!a) { open = true; continue; }
        if (a.status !== 'clear' && !a.findings.length) { open = true; gap = 'The kept answer does not establish clearance'; }
        const plan = startPlan(sm, piece, spec, k, a);
        const startStored = plan ? readAnswer(project.dataset, plan.key) as StartStored | null : null;
        if (plan && !startStored?.inside) open = true;
        const starts = plan && startStored?.inside ? startFindings(project, piece, plan.start, startKept(k, startStored)) : [];
        const ids = a.findings.length || starts.length ? opIdentity(op) : undefined;
        const rows = [
          ...nearestFirst(a.findings).map(f => ({ mover: k.movers[f.m] ?? '', other: k.partners[f.p] ?? '', phase: piece.phases[f.phase]?.label ?? String(f.phase), at: f.at, reason: f.reason })),
          ...starts.map(f => ({ mover: f.mover, other: f.blocker, phase: f.phase, at: f.atMm, reason: f.reason })),
        ];
        for (const f of rows) collisions.push({ part: nameOf(project, f.mover), blocker: nameOf(project, f.other), mover: f.mover, other: f.other, operation: op.key, ...(ids ? { operationIdentity: ids.identity } : {}), contactIdentity: contactIdentity(project, sm, catalog, op, f.mover, f.other), ...(ids?.former.length ? { formerOperationIdentities: ids.former } : {}), phase: f.phase, at: f.at, ...(f.reason ? { reason: f.reason } : {}) });
      }
      const bench: ReturnType<typeof benchCrossings> = held.has(id) ? { crossings: [], undecided: new Map() } : benchCrossings(sm, catalog, id, grounds.get(id));
      for (const c of bench.crossings) {
        const f = benchFinding(project, c, checkPhases(c.op));
        const ids = opIdentity(c.op);
        collisions.push({ part: f.moverPart, blocker: f.blockerPart, mover: f.mover, other: f.blocker, operation: c.op.key, operationIdentity: ids.identity, contactIdentity: contactIdentity(project, sm, catalog, c.op, f.mover, f.blocker), ...(ids.former.length ? { formerOperationIdentities: ids.former } : {}), phase: f.phase, at: f.atMm, ...(f.reason ? { reason: f.reason } : {}) });
      }
      if (bench.undecided.size) { open = true; gap ??= benchUndecided(project, [...bench.undecided.values()]); }
      const why = unchecked.get(`${label}|${id}`) ?? gap;
      const identity = identityOf(id);
      const base = { join: id, identity, motionKeys, ...(open ? { motionIncomplete: why ?? 'A required piece has no current motion proof' } : {}) };
      if (collisions.length) joins.push({ ...base, ...formerProof(id, identity), status: 'collision', collisions });
      else if (open) joins.push({ ...base, status: why ? 'unchecked' : 'pending', ...(why ? { why } : {}) });
      else joins.push({ ...base, status: 'proven' });
    }
    return { family: label, checkedAt: sm.sample.label, joins };
    }));
  }
  return out;
}

export const testing = {
  absentParts,
  phasePairs,
  readWorkingBoxes,
  specOf:(project:Project,catalog:Catalog,op:Operation)=>specOf(project,catalog,{op,movers:op.movers,phases:checkPhases(op)}),
  mover:(g:BuildGeometry,hinge:HingeFrame|null,rotations?:Map<string,FrameRotation>)=>createMover(g,hinge,rotations),
  keyOf: (project: Project, sm: SampleModel, catalog: Catalog, op: Operation, movers: string[]) => keyOf(project, sm, catalog, { op, movers, phases: checkPhases(op) }),
  sweepWith,
  startInside,
  startSpecOf: (sm: SampleModel, piece: Piece, spec: SweepSpec) => startSpecOf(sm, piece, spec),
  startPairs,
  startReason,
  startPlan: (project: Project, sm: SampleModel, catalog: Catalog, piece: Piece, answer: StoredAnswer) => { const k = keyOf(project, sm, catalog, piece); return k ? startPlan(sm, piece, specOf(project, catalog, piece), k, answer) : null; },
  poseBox,
  sweptBoxOver,
  turnReach,
  distances,
  piecesOf,
  keptAnswer,
  guidedPieces,
  pieceKey: (project: Project, sm: SampleModel, catalog: Catalog, piece: Piece) => keyOf(project, sm, catalog, piece),
};
