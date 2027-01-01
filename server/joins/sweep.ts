import { GeometryUnavailable, type DistanceBound } from './solidcraft.ts';
import { phasePose, type Phase, type Pose } from './operations.ts';
import { into } from './util.ts';
import { add, boxCorners, boxDistance, boxOf, boxesOverlap, cross, extentAlong, growBoxBy, len, orthoBasis, round, scale, shiftBox, sub, turnPoint, unionBox, type Box, type Vec3 } from './vec.ts';

export const TOUCH_MM = 0.02;
const SEPARATION_MM = 0.3;
const MAX_PROBES = 160;
const MAX_BOUND_PROBES = 4000;
export const SUPPORT_MM = 0.2;
const SEAT_FOLLOW_MM = 0.25;
const PRESS_FIT_MM = 0.5;
const ENTRY_FRACTION = 0.01;
export const BOX_MARGIN_MM = 0.05;
const ACROSS_MM = 1;
const PINCH_MM3 = 0.1;
const START_STEP_MM = 0.1;
type Common = { volume: number; small: number; area?: number; fits?: boolean };
const contradicted = (common: Common | undefined, depth: number): boolean => !!common && common.small > 0 && common.volume >= 0.999 * common.small && depth >= 0 && depth < 1e-6;
const contradiction = (phase: string, [m, c]: [string, string]): string => `${phase}: the common solid of ${m} and ${c} says that one is wholly inside the other, and their surfaces do not overlap at all: not resolved, so not cleared`;
const made = (c: Common | undefined): c is Common => !!c && c.volume >= 0 && c.small > 0 && (c.area ?? 0) >= 0;
const thicknessOf = (c: Common): number => c.volume <= 0 ? 0 : (c.area ?? 0) > 0 ? 2 * c.volume / (c.area as number) : Infinity;
const boxesPartWithin = (a: Box, b: Box, mm: number): boolean => a.max.some((max, i) => max - (b.min[i] as number) <= mm || (b.max[i] as number) - (a.min[i] as number) <= mm);
export const BOUND_CAP_MM = 5;
const FINDING_GRACE_MS = 0;
const TRACE_SWEEP = !!process.env['JOINS_SWEEP_TRACE'];
const traceSweep = (row: Json): void => {
  process.stderr.write(JSON.stringify({ sweep: row }) + '\n');
};
type Json = Record<string, unknown>;
export type SweepProof = 'opencascade' | 'solidcraft';
export const sweepProof = (): SweepProof => process.env['SOLIDCRAFT_CLI'] ? 'solidcraft' : 'opencascade';

export interface HingeFrame { axis: Vec3; origin: Vec3 }

export const poseBox = (base: Box, hinge: HingeFrame | null, pose: Pose): Box =>
  !hinge || Math.abs(pose.angle) < 1e-9 ? shiftBox(base, pose.offset)
    : shiftBox(boxOf(boxCorners(base).map(c => {
      const p = turnPoint(c, hinge.axis, hinge.origin, pose.angle);
      return { min: p, max: p };
    })), pose.offset);
const hingeReach = (base: Box, hinge: HingeFrame): number => Math.max(0, ...boxCorners(base).map(c => len(cross(sub(c, hinge.origin), hinge.axis))));
export function sweptBoxOver(base: Box, hinge: HingeFrame | null, phase: Phase): Box {
  let swept = unionBox(poseBox(base, hinge, phase.from), poseBox(base, hinge, phase.to));
  if (phase.kind === 'turn' && hinge) {
    const n = 16;
    for (let k = 1; k < n; k++) swept = unionBox(swept, poseBox(base, hinge, phasePose(phase, k / n)));
    swept = growBoxBy(swept, hingeReach(base, hinge) * Math.abs(phase.to.angle - phase.from.angle) / n);
  }
  return swept;
}

export const pairKey = (m: string, c: string): string => `${m}|${c}`;
export const ZERO3: Vec3 = [0, 0, 0];
export const ZERO_POSE: Pose = { offset: ZERO3, angle: 0 };
const inc = (map: Map<string, number>, key: string): void => { map.set(key, (map.get(key) ?? 0) + 1); };
export const partnerBox = (spec: SweepSpec, id: string): Box | undefined => {
  const b = spec.box(id);
  return b && shiftBox(b, spec.displaced.get(id) ?? ZERO3);
};
const displacedPoses = (spec: SweepSpec): Map<string, Pose> => new Map([...spec.displaced].map(([c, offset]) => [c, { offset, angle: 0 }]));
const asBound = (raw: number | DistanceBound | undefined): DistanceBound | undefined => typeof raw === 'number' ? { lb: raw, ub: Infinity, overlap: false } : raw;
export const lengthAlong = (b: Box, dir: Vec3): number => {
  const [low, high] = extentAlong(b, dir);
  return high - low;
};
const phaseUnit = (phase: Phase, x: number, digits = 2): number => round(phase.kind === 'line' ? x : x * 180 / Math.PI, digits);
const phaseUnitLabel = (phase: Phase): string => phase.kind === 'line' ? 'mm' : 'degrees';

export interface Probe {
  measure(poses: Map<string, Pose>, pairs: [string, string][]): Promise<Map<string, number>>
  bound?(poses: Map<string, Pose>, pairs: [string, string][], within?: number, decide?: boolean): Promise<Map<string, number | DistanceBound>>
  advance?(from: Map<string, Pose>, to: Map<string, Pose>, pairs: [string, string][], starts: number[], continues: (Json | null)[], turn?: { axis: Vec3; origin: Vec3; angle: number; travel: Vec3 }): Promise<{ events: Map<string, AdvanceEvent>; calls: number }>
  depth?(poses: Map<string, Pose>, pairs: [string, string][]): Promise<Map<string, number>>
  common?(poses: Map<string, Pose>, pairs: [string, string][], within?: number): Promise<Map<string, Common>>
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
  present: readonly string[];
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
export const unanswered = new Set<Promise<unknown>>();
export const unread = (work: Promise<unknown>): void => {
  const settled = work.then(() => undefined, () => undefined);
  unanswered.add(settled);
  void settled.then(() => unanswered.delete(settled));
};
export interface SweepAnswer {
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
  const partners = new Map<string, Box | null>();
  for (const m of spec.movers) {
    const box = spec.box(m);
    if (!box) continue;
    const at = moverBox(box);
    for (const c of spec.present) if (!movers.has(c) && !skip?.has(c)) {
      const other = into(partners, c, () => partnerBox(spec, c) ?? null);
      if (other && match(at, other)) pairs.push([m, c]);
    }
  }
  return pairs;
}
export const phasePairs = (spec: SweepSpec, phase: Phase): [string, string][] => pairScan(spec, b => sweptBoxOver(b, spec.hinge, phase), (a, b) => boxesOverlap(a, b, BOX_MARGIN_MM));
export const contactCandidates = (spec: SweepSpec): [string, string][] => pairScan(spec, b => poseBox(b, spec.hinge, spec.end ?? ZERO_POSE), (a, b) => boxDistance(a, b) <= SUPPORT_MM);

export async function sweepWith(spec: SweepSpec, probe: Probe): Promise<SweepAnswer> {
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
      const rm = into(moverReach, m, () => {
        const b = spec.box(m);
        return b && spec.hinge ? hingeReach(b, spec.hinge) : Infinity;
      });
      if (coupled) return Math.max(1e-6, rm + perRadian);
      const rc = into(partnerReach, c, () => {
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
      const along = (b: Box | undefined): number => b ? (lineDir ? lengthAlong(b, lineDir) : Math.max(...[0, 1, 2].map(i => (b.max[i] as number) - (b.min[i] as number)))) : Infinity;
      return Math.min(SEAT_FOLLOW_MM, Math.max(TOUCH_MM, Math.min(along(spec.box(pr[0])), along(spec.box(pr[1]))) / 2)) / (axisAt ? Math.max(1e-6, radius(pr[0], pr[1], Infinity)) : 1);
    };
    type Graze = { kind: 'entry'; at: number; overlap?: string } | { kind: 'left'; at: number; d: number } | { kind: 'end' } | { kind: 'unchecked'; why: string };
    const graze = async (pr: [string, string], u0: number): Promise<Graze> => {
      if (!probe.depth || !probe.common) return { kind: 'entry', at: u0 };
      const k = pairKey(...pr), step = followOf(pr);
      const entered = (c: Common): boolean => thicknessOf(c) > TOUCH_MM || c.volume > ENTRY_FRACTION * c.small;
      const look = async (p: Probe, u: number): Promise<{ depth: number; c?: Common | undefined; b?: Map<string, number | DistanceBound> }> => {
        const posed = atU(u);
        const depth = (await (p.depth as NonNullable<Probe['depth']>)(posed, [pr])).get(k) ?? -1;
        if (depth < 0 || depth > TOUCH_MM) return { depth };
        const c = (await (p.common as NonNullable<Probe['common']>)(posed, [pr])).get(k);
        return !made(c) || entered(c) || !(u > u0) || !p.bound ? { depth, c } : { depth, c, b: await p.bound(posed, [pr], TOUCH_MM) };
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
        if (!made(c)) return stop({ kind: 'unchecked', why: `${phase.label}: the common volume of ${pr[0]} and ${pr[1]} could not be made` });
        if (contradicted(c, depth)) return stop({ kind: 'unchecked', why: contradiction(phase.label, pr) });
        if (entered(c)) return stop({ kind: 'entry', at: u0, overlap: `${round(c.volume, 3)} mm3 of common material` });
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
            const moving = spec.box(m), other = partnerBox(spec, c);
            if (!moving || !other || !boxesPartWithin(poseBox(moving, spec.hinge, poseAt(u)), other, maxMm)) {
              const common = (await probe.common?.(atU(u), [[m, c]], maxMm + 1e-9))?.get(k);
              if (TRACE_SWEEP) traceSweep({ what: 'bounded', phase: phase.label, pair: [m, c], u, depth, common: common ?? null });
              probes++;
              if (!made(common)) unchecked = `${phase.label}: the common volume of ${m} and ${c} could not be made`;
              else if (contradicted(common, depth)) unchecked = contradiction(phase.label, [m, c]);
              else if (!common.fits || thicknessOf(common) > maxMm + 1e-9) unchecked = `${phase.label}: ${m} and ${c} share ${round(common.volume, 3)} mm3 of material that is not shown to stay within maxMm ${maxMm} mm: not resolved, so not cleared`;
              if (unchecked) break;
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
          const seatDepth = new Map<string, number>(), depthAtSeat = await probe.depth(atU(0), partners);
          let doubt = '';
          for (const u of [0, uh / 2, uh]) {
            const d = u ? await probe.depth(atU(u), partners) : depthAtSeat;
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
              const doubted = contradicted(c0, depthAtSeat.get(k) ?? -1) || contradicted(cu, du);
              if (!doubted && c0 && cu && c0.volume >= 0 && cu.volume > c0.volume + ENTRY_FRACTION * cu.small) {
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
              if (doubted) doubt ||= contradiction(phase.label, pr);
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
          if (doubt) unchecked ||= doubt;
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
      const advance = async (p: Probe, keys: string[]): Promise<{ events: Map<string, AdvanceEvent>; calls: number }> =>
        (p.advance as NonNullable<Probe['advance']>)(at(from), at(to), keys.map(k => live.get(k) as [string, string]), keys.map(k => (pending.get(k) ?? 0) / span), keys.map(k => continuing.get(k) ?? null), turnOf);
      const gone = new Set<Probe>();
      let first = true;
      while (pending.size) {
        if (checkLate()) break;
        const keys = [...pending.keys()];
        const pool = [probe, ...(first ? [] : probe.others?.() ?? []).filter(p => typeof p.advance === 'function' && !gone.has(p))].slice(0, keys.length), events = new Map<string, AdvanceEvent>();
        first = false;
        const shares = pool.map((p, n) => ({ p, own: keys.filter((_, i) => i % pool.length === n) }));
        const calls = shares.map(({ p, own }) => p === probe ? advance(p, own) : advance(p, own).catch(() => { gone.add(p); return null; }));
        let answers: Awaited<(typeof calls)[number]>[];
        try { answers = await Promise.all(calls); } catch (error) { for (const call of calls) unread(call); throw error; }
        const missed = shares.flatMap(({ own }, n) => answers[n] ? [] : own);
        if (missed.length) {
          if (checkLate()) break;
          answers.push(await advance(probe, missed));
        }
        for (const got of answers) {
          for (const [k, event] of got?.events ?? []) events.set(k, event);
          sweptCalls += got?.calls ?? 0;
        }
        const next = new Map<string, number>();
        const meetAt = new Map<number, [string, [string, string], boolean][]>();
        const schedule = (k: string, nu: number): void => { if (nu > span) live.delete(k); else next.set(k, nu); };
        continuing = new Map();
        for (const k of keys) {
          const ev = events.get(k), pr = live.get(k) as [string, string];
          if (!ev) throw new GeometryUnavailable(`no advancement for ${pr[0]} and ${pr[1]}`);
          if (TRACE_SWEEP) traceSweep({ what: 'advance', phase: phase.label, pair: pr, from: pending.get(k), event: ev });
          const uk = Math.min(span, ev.at * span);
          if (ev.kind === 'apart') live.delete(k);
          else if (ev.kind === 'paused') {
            next.set(k, uk);
            if (ev.continuation) continuing.set(k, ev.continuation);
          }
          else if (ev.kind === 'bare') bare.add(k);
          else into(meetAt, uk, () => []).push([k, pr, ev.kind === 'within']);
        }
        for (const [uk, ks] of [...meetAt].sort(([a], [b]) => a - b)) {
          const open = ks.flatMap(([k, pr, within]): [string, [string, string]][] => within ? [] : [[k, pr]]);
          if (probeOver(open)) break;
          const exact = open.length ? await measureExact(atU(uk), open.map(([, pr]) => pr), TOUCH_MM) : null;
          for (const [k, pr, within] of ks) {
            const d = within ? 0 : exact?.get(k) as number;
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
export interface StartAnswer {
  status: 'clear' | 'collision' | 'unchecked';
  inside: { mover: string; partner: string; mm: number | null }[];
  looks: number;
  reason?: string
}
const acrossDirections = (start: StartSpec): Vec3[] => start.along ? orthoBasis(start.along) : [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
export function startPairs(spec: SweepSpec, start: StartSpec, skip: ReadonlySet<string>): [string, string][] {
  const across = acrossDirections(start);
  return pairScan(spec, b => poseBox(b, spec.hinge, start.pose), (at, other) => boxesOverlap(at, other)
    && across.some(w => {
      const [low, high] = extentAlong(at, w), mid = (low + high) / 2, [from, to] = extentAlong(other, w);
      return from < mid - ACROSS_MM && to > mid + ACROSS_MM;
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
    const volumes: Map<string, Common>[] = [];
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
    let hi = Math.max(START_STEP_MM, extentAlong(cb, along)[1] - extentAlong(mb, along)[0]);
    while (hi - lo > START_STEP_MM) {
      const mid = (lo + hi) / 2, r = await pinched(mid, [[m, c]]);
      if (Array.isArray(r)) return cannot(r);
      if (r.get(pairKey(m, c))) lo = mid; else hi = mid;
    }
    out.push({ mover: m, partner: c, mm: round(Math.ceil(hi / START_STEP_MM - 1e-9) * START_STEP_MM, 3) });
  }
  return { status: out.length ? 'collision' : 'clear', inside: out, looks };
}

export function startReason(start: StartSpec, rows: { partner: string; mm: number | null }[], nameOf: (id: string) => string): string {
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
