import { benchInspection, isRest, restJoinOf, type Graph, type Problem } from './model.ts';
import type { GraphModel } from './resolve.ts';
import { type ShapedArrival, type ShapedInstance, instanceText, type ShapedNode, shapeText } from './shape.ts';
import { playedArrivals, stepAdmission, type GuideStep, type StepState } from './guide.ts';
import type { Project, Sample } from './project.ts';
import { instanceKey, windowKey, type Copies } from './repeat.ts';
import { readReceipts } from './history.ts';
import { into, isStandIn, memoWeak, occName, pushTo as pushMap, sha256, toolOf } from './util.ts';
import type { Beat, Move, Operation } from './operations.ts';
import { BitBuilder, EMPTY_SPAN, occTable, PartSet, setText, spanFrom, spanHasId, spanOutside, spansOverlap, spanWord, type BitSpan } from './part_set.ts';

export type Invariant = 1 | 2 | 3 | 4 | 5 | 6;
export interface Violation {
  invariant: Invariant;
  code: string;
  message: string;
  join?: string | undefined;
  sample?: string | undefined;
  part?: string | undefined;
  step?: string | undefined
}
export interface InvariantReport {
  ok: boolean;
  format: 'monolith-join-invariants-v1';
  rev: number;
  invariants: Record<Invariant, { ok: boolean; violations: number; information: number }>;
  violations: Violation[];
  information: Violation[]
}
interface InvariantOptions { history?: string | undefined; storedSha?: string | null | undefined }
interface UnitInfo {
  readonly span: BitSpan;
  readonly realSpan: BitSpan;
  readonly ids: Int32Array | null;
  readonly m0: number;
  readonly m1: number
}
interface ActiveUnit {
  parts: readonly string[];
  info: UnitInfo;
  m0: number;
  m1: number
}
type FixtureGroup = { idx: number; parts: string[] };
type BeatPlan = { continues?: boolean; workingSet: readonly string[]; moves: readonly { ops: readonly { kind: string; movers: readonly string[] }[] }[] };

const EMPTY_ARR: readonly string[] = [], EMPTY_SET: ReadonlySet<string> = new Set();
const EMPTY_INSTS: readonly ShapedInstance[] = [];
const EMPTY_ARRIVALS: readonly ShapedArrival[] = [];
const EMPTY_CLASSES: readonly string[][] = [];
const EMPTY_INFO: UnitInfo = { span: EMPTY_SPAN, realSpan: EMPTY_SPAN, ids: new Int32Array(0), m0: 0, m1: 0 };
const mechanism = (sm: Pick<CheckedBuild, 'nodes'>, op: CheckedOperation): boolean => op.kind === 'actuate' && !!sm.nodes.get(op.join)?.join.parts?.length;

const hasSplitCandidate = (units: readonly ActiveUnit[], shown: BitSpan, away: BitSpan): boolean => {
  const sb = shown.words;
  const sLen = shown.len;
  const aLen = away.len;
  if (sLen === 0) return false;
  let sM0 = 0, sM1 = 0;
  for (let i = 0; i < sLen; i++) if (sb[i] !== 0) {
    const w = shown.base + i;
    if (w < 32) sM0 |= 1 << w;
    else sM1 |= 1 << (w < 63 ? w - 32 : 31);
  }
  for (let r = 0; r < units.length; r++) {
    const u = units[r] as ActiveUnit;
    if (((u.m0 & sM0) | (u.m1 & sM1)) === 0) continue;
    const span = u.info.span, ids = u.info.ids;
    if (span.len === 1) {
      const mask = span.words[0] as number;
      const sw = spanWord(shown, span.base);
      const ov = mask & sw;
      if (ov !== 0 && ov !== mask && (mask & ~(sw | (aLen ? spanWord(away, span.base) : 0))) !== 0) return true;
      continue;
    }
    if (ids) {
      let hit = false, miss = false;
      for (let i = 0; i < ids.length; i++) {
        const id = ids[i] as number;
        if (spanHasId(shown, id)) {
          if (miss) return true;
          hit = true;
        }
        else if (!miss && (!aLen || !spanHasId(away, id))) {
          if (hit) return true;
          miss = true;
        }
      }
      continue;
    }
    if (spansOverlap(span, shown) && spanOutside(span, shown, aLen ? away : null)) return true;
  }
  return false;
};
const hasMissingAt = (shown: BitSpan, installed: BitSpan, own: BitSpan, due: BitSpan | null, away: BitSpan, standIn: BitSpan, arriving: BitSpan): boolean => {
  for (let w = 0, hi = Math.max(installed.base + installed.len, own.base + own.len, due ? due.base + due.len : 0); w < hi; w++) {
    const sw = spanWord(shown, w);
    const dw = due ? spanWord(due, w) : 0;
    const iw = spanWord(installed, w);
    if (((spanWord(own, w) | dw) & ~sw) !== 0 || (iw !== 0 && (iw & ~sw & ~spanWord(away, w) & ~spanWord(standIn, w) & ~(spanWord(arriving, w) & ~dw)) !== 0)) return true;
  }
  return false;
};
const hasFinishMissing = (finish: BitSpan, installed: BitSpan, own: BitSpan, done: BitSpan, arriving: BitSpan, away: BitSpan, standIn: BitSpan): boolean => {
  for (let w = 0, hi = Math.max(installed.base + installed.len, own.base + own.len, done.base + done.len, arriving.base + arriving.len); w < hi; w++) {
    const req = spanWord(installed, w) | spanWord(own, w) | spanWord(done, w) | spanWord(arriving, w);
    if (req !== 0 && (req & ~spanWord(finish, w) & ~spanWord(away, w) & ~spanWord(standIn, w)) !== 0) return true;
  }
  return false;
};
const hasNewMasked = (src: BitSpan, mask: BitSpan, dst: BitSpan): boolean => {
  for (let w = Math.max(src.base, mask.base), hi = Math.min(src.base + src.len, mask.base + mask.len); w < hi; w++) if ((spanWord(src, w) & spanWord(mask, w) & ~spanWord(dst, w)) !== 0) return true;
  return false;
};
const ownPartsOf = (rep: ShapedInstance | undefined, kind: GuideStep['kind'], away: ReadonlySet<string>): string[] => rep && kind === 'taught' ? [...rep.startParts, ...rep.baseParts].filter(p => !away.has(p)) : [];
const missingOf = (shown: ReadonlySet<string>, feed: (add: (p: string) => void) => void): string[] => {
  const out: string[] = [];
  const seen = new Set<string>();
  feed(p => {
    if (!shown.has(p) && !seen.has(p)) {
      seen.add(p);
      out.push(p);
    }
  });
  return out;
};
const anyDueMissing = (shown: BitSpan, ids: readonly number[], from: number): boolean => {
  for (let i = from; i < ids.length; i++) if (!spanHasId(shown, ids[i] as number)) return true;
  return false;
};
const eachBeatDue = (beat: BeatPlan | undefined, phase: 'start' | 'end', fn: (p: string) => void): void => {
  if (!beat) return;
  if (phase === 'start') { if (!beat.continues) for (const p of beat.workingSet) fn(p); }
  else for (const m of beat.moves) for (const op of m.ops) if (op.kind !== 'actuate') for (const p of op.movers) fn(p);
};
const collectDue = (plan: readonly BeatPlan[], k: number): string[] => {
  const due: string[] = [];
  const push = (p: string): void => {
    due.push(p);
  };
  for (let j = 0; j <= k; j++) {
    eachBeatDue(plan[j], 'start', push);
    if (j < k) eachBeatDue(plan[j], 'end', push);
  }
  return due;
};

type CheckedOperation = Pick<Operation, 'copy' | 'instance' | 'join' | 'kind' | 'input' | 'order' | 'sub' | 'movers'>;
type CheckedMove = Pick<Move, 'kind' | 'phase' | 'train' | 'at'> & { ops: readonly CheckedOperation[] };
type CheckedBeat = Pick<Beat, 'kind' | 'continues' | 'workingSet'> & { moves: readonly CheckedMove[] };
type CheckedState = Pick<StepState, 'start' | 'finish' | 'away' | 'hiddenInstalled' | 'beats' | 'active' | 'bench' | 'represented' | 'smart'> & { played: ShapedInstance | null; finished: readonly ShapedInstance[]; plan: readonly CheckedBeat[] };
interface CheckedGuide { walk: readonly string[]; steps: readonly GuideStep[]; rest: boolean; arrives: readonly string[]; background: readonly string[] }
interface CheckedBuild {
  sample: Pick<Sample, 'label' | 'occIds'>; admitted: readonly boolean[]; copies: Copies; frames: ReadonlyMap<string, { kind: string }>; owner: ReadonlyMap<string, { join: string }>;
  nodes: ReadonlyMap<string, ShapedNode>; states: ReadonlyMap<string, CheckedState>; operations: ReadonlyMap<string, readonly CheckedOperation[]>
}
const stateTexts = new WeakMap<CheckedState, string>(), listTexts = new WeakMap<readonly CheckedOperation[], string>(), copyTexts = new WeakMap<Copies, string>();
const operationsText = (list: readonly CheckedOperation[]): string => memoWeak(listTexts, list, () => sha256(JSON.stringify(list.map(({ copy, instance, join, kind, input, order, sub, movers }) => [copy, instance, join, kind, input, order, sub, movers]))));
const beatText = ({ kind, continues, workingSet, moves }: CheckedBeat): unknown => [kind, continues, workingSet, moves.map(({ kind, phase, train, at, ops }) => [kind, phase, train, at, operationsText(ops)])];
export const stateText = (state: CheckedState | undefined): string => state ? memoWeak(stateTexts, state, () => {
  const { start, finish, away, hiddenInstalled, beats, plan, active, bench, played, finished, represented, smart } = state;
  return sha256(JSON.stringify([[start, finish, ...away ? [away] : [], '|', ...hiddenInstalled ? [hiddenInstalled] : [], '|', ...beats].map(set => typeof set === 'string' ? set : setText(set)), plan.map(beatText), active, bench, played && instanceText(played), finished.map(instanceText), represented, smart]));
}) : '';
const copiesText = (copies: Copies): string => memoWeak(copyTexts, copies, () => sha256(JSON.stringify([[...copies.classes], [...copies.instances].map(([key, { of, mapping }]) => [key, of, ...mapping]), [...copies.windows].map(([key, { of, mapping }]) => [key, of, ...mapping])])));
const buildText = (guide: string, walk: readonly string[], { sample, admitted, copies, frames, owner, nodes, states, operations }: CheckedBuild): string => sha256(JSON.stringify([
  guide, sample.label, setText(sample.occIds), admitted, copiesText(copies), [...frames].map(([id, { kind }]) => [id, kind]), [...owner].map(([part, { join }]) => [part, join]), walk.map(id => shapeText(nodes.get(id))), [...states].map(([key, state]) => [key, stateText(state)]), walk.map(id => operationsText(operations.get(id) ?? NO_OPERATIONS)),
]));
const NO_OPERATIONS: readonly CheckedOperation[] = [];
type Found = Pick<InvariantReport, 'violations' | 'information'>;
const checkedBuilds = new WeakMap<Project, Map<string, { text: string; found: Found }>>();

export function modelInvariants(model: GraphModel): Found {
  const stored = model.samples.filter(sm => sm.sample.stored), admission = stepAdmission(model), out: Found = { violations: [], information: [] };
  for (const sm of model.samples) for (const p of sm.problems) {
    if (p.code === 'TRAY_RESULT') out.violations.push({ invariant: 2, code: p.code, join: p.join, sample: sm.sample.label, message: p.message, ...(p.subject ? { part: p.subject } : {}) });
    if (p.code === 'JOINED_TWICE') out.violations.push({ invariant: 3, code: p.code, join: p.join, sample: sm.sample.label, message: p.message });
  }
  const guide: CheckedGuide = { walk: model.walk, steps: model.steps, rest: !!restJoinOf(model.graph), arrives: model.walk.filter(id => stored.some(sm => (sm.nodes.get(id)?.instances ?? []).some(i => i.arrivals.length))), background: [...model.project.background].sort() };
  const known = memoWeak(checkedBuilds, model.project, () => new Map<string, { text: string; found: Found }>()), text = sha256(JSON.stringify(guide)), check = buildChecker(model.project, guide);
  for (const { sample, copies, frames, owner, nodes, states, operations } of stored) {
    const build: CheckedBuild = { sample, admitted: model.steps.map(step => !!admission.get(step.key)?.has(sample.key)), copies, frames, owner, nodes, states, operations }, own = buildText(text, model.walk, build), was = known.get(sample.key), now = was?.text === own ? was : { text: own, found: check(build) };
    known.set(sample.key, now);
    for (const one of now.found.violations) out.violations.push(one);
    for (const one of now.found.information) out.information.push(one);
  }
  return out;
}

function buildChecker(project: Pick<Project, 'occ'>, { walk, steps, rest, arrives, background }: CheckedGuide): (build: CheckedBuild) => Found {
  let violations: Violation[] = [], information: Violation[] = [];
  const name = (p: string): string => occName(project, p);
  const few = (ids: readonly string[]): string => ids.slice(0, 3).map(name).join(', ');
  const walkAt = new Map(walk.map((id, i) => [id, i])), arriving = new Set(arrives), leftOut = new Set(background);
  const stepsOf = new Map<string, GuideStep[]>();
  const taughtByJoin = new Map<string, (GuideStep | undefined)[]>();
  const copiesByStage = new Map<string, { at: number; key: string }[]>();
  const stepWalkAt = steps.map(st => walkAt.get(st.join) ?? 0);
  for (const step of steps) {
    pushMap(stepsOf, step.join, step);
    if (step.kind === 'taught') into(taughtByJoin, step.join, () => [])[step.cls] = step;
    if (step.kind === 'copies') pushMap(copiesByStage, step.stage, { at: walkAt.get(step.join) ?? -1, key: step.key });
  }
  const table = occTable(project);
  const unitCache = new Map<readonly string[], UnitInfo>();
  const spanOf = (set: ReadonlySet<string> | null | undefined): BitSpan => !set || set.size === 0 ? EMPTY_SPAN : set instanceof PartSet && set.table === table ? set : spanFrom(table, set);
  const buildUnitInfo = (arr: readonly string[], from: number, seed: UnitInfo | null): UnitInfo => {
    let lo = seed ? seed.span.base : Infinity;
    let hi = seed ? lo + seed.span.len : 0;
    let m0 = seed?.m0 ?? 0;
    let m1 = seed?.m1 ?? 0;
    let hasStandIn = false;
    if (seed) table.ensureScratch(hi).set(seed.span.words, lo);
    const ids = arr.length <= 16 && (!seed || seed.ids) ? new Int32Array(arr.length) : null;
    if (ids && seed?.ids) ids.set(seed.ids, 0);
    for (let i = from; i < arr.length; i++) {
      const p = arr[i] as string;
      const id = table.idOf(p);
      const w = id >>> 5;
      table.scratch[w] = (table.scratch[w] as number) | (1 << (id & 31));
      if (ids) ids[i] = id;
      if (w < lo) lo = w;
      if (w + 1 > hi) hi = w + 1;
      if (w < 32) m0 |= 1 << w; else m1 |= 1 << (w < 63 ? w - 32 : 31);
      if (isStandIn(p)) hasStandIn = true;
    }
    const words = table.scratch.slice(lo, hi);
    table.scratch.fill(0, lo, hi);
    const span: BitSpan = { base: lo, words, len: words.length };
    const info: UnitInfo = { span, realSpan: hasStandIn ? spanFrom(table, arr.filter(p => !isStandIn(p))) : span, ids, m0, m1 };
    unitCache.set(arr, info);
    return info;
  };
  const unitInfoOf = (arr: readonly string[]): UnitInfo => !arr.length ? EMPTY_INFO : (unitCache.get(arr) ?? buildUnitInfo(arr, 0, null));
  const unitInfoForInst = (inst: ShapedInstance): UnitInfo => {
    const arr = inst.partsAfter, hit = unitCache.get(arr);
    if (hit) return hit;
    const base = inst.baseParts;
    if (base.length > 0 && arr.length >= base.length && Object.isFrozen(arr) && Object.isFrozen(base)) {
      const b = unitCache.get(base);
      if (b && b.realSpan === b.span && arr[0] === base[0] && arr[base.length - 1] === base[base.length - 1] && !inst.arrivals.some(a => a.kind === 'leave')) {
        if (arr.length === base.length) {
          unitCache.set(arr, b);
          return b;
        }
        return buildUnitInfo(arr, base.length, b);
      }
    }
    return unitInfoOf(arr);
  };

  const makeBits = (): BitBuilder => new BitBuilder(undefined, table);
  const shownEver = makeBits();
  const namedBits = makeBits();
  const activeAny = makeBits();
  const installed = makeBits();
  const ownBits = makeBits();
  const doneBits = makeBits();
  const arrivingBits = makeBits();
  const standInBits = makeBits();
  const dueBits = makeBits();
  const unitArrBits = makeBits();
  const awayNowBuf = makeBits();
  const dueIds: number[] = [];
  let sceneA = makeBits(), sceneB = makeBits();
  const addDueId = (p: string): void => {
    dueIds.push(table.idOf(p));
  };
  const addDueBit = (p: string): void => {
    dueBits.add(p);
  };

  function checkSample(sm: CheckedBuild): void {
    let sampleOccCache: BitSpan | null = null;
    let walkCursor = 0;
    let namedCursor = -1;
    let fixtureCursor = 0;
    let fixturesDirty = false;
    let activeAnyDirty = false;
    let prevAt = -1;
    const sample = sm.sample.label;
    const activeUnits: ActiveUnit[] = [];
    const unitIdx = new Map<string, number>();
    const shortArrivals: ShapedArrival[] = [];
    shownEver.clear();
    namedBits.clear();
    activeAny.clear();
    installed.clear();
    sceneA.clear();
    sceneB.clear();
    const namedAtWalk: number[][] = Array.from({ length: walk.length }, () => []);
    for (const [p, owner] of sm.owner) {
      const w = walkAt.get(owner.join);
      if (w !== undefined) (namedAtWalk[w] as number[]).push(table.idOf(p));
    }
    const playedFirst = new Map<string, string>();
    const playedMulti = new Map<string, Map<string, number>>();
    const installedOrder = new Set<string>();
    const fixtureSet = new Set<string>();
    const addInstalled = (p: string): void => {
      const n = installed.size;
      if (installed.add(p).size !== n) installedOrder.add(p);
    };
    const dropInstalled = (p: string): void => {
      const n = installed.size;
      if (installed.delete(p).size !== n) {
        installedOrder.delete(p);
        if (fixtureSet.has(p)) fixturesDirty = true;
      }
    };
    const stepFail = (invariant: Invariant, code: string, step: GuideStep, message: string, part?: string): void => {
      violations.push({ invariant, code, join: step.join, sample, step: step.key, ...(part !== undefined ? { part } : {}), message });
    };
    const reportHidden = (code: string, step: GuideStep, where: string, why: string, h: string[]): boolean => {
      if (!h.length) return false;
      stepFail(6, code, step, `${step.key} hides ${few(h)} at its ${where}: ${why}`, h[0]);
      return true;
    };
    const beforeUnitOf = (p: string): ActiveUnit | undefined => {
      const id = table.tryId(p);
      if (id < 0) return undefined;
      if (activeAnyDirty) {
        activeAny.clear();
        for (let r = 0; r < activeUnits.length; r++) activeAny.addSpan((activeUnits[r] as ActiveUnit).info.span);
        activeAnyDirty = false;
      }
      if (!activeAny.hasId(id)) return undefined;
      for (let r = activeUnits.length - 1; r >= 0; r--) if (spanHasId((activeUnits[r] as ActiveUnit).info.span, id)) return activeUnits[r];
      return undefined;
    };
    const checkNamedSlow = (step: GuideStep, at: number, currScene: BitBuilder, shown: ReadonlySet<string>, skip: ReadonlySet<string> | null): void => {
      for (const p of shown) {
        if (skip?.has(p) || namedBits.has(p) || currScene.has(p)) continue;
        if (isStandIn(p)) {
          const tw = walkAt.get(toolOf(p) ?? '');
          if (tw !== undefined && tw <= at) {
            const id = table.idOf(p);
            if (!namedBits.hasId(id)) {
              namedBits.addId(id);
              (namedAtWalk[tw] as number[]).push(id);
            }
            continue;
          }
        }
        const owner = sm.owner.get(p);
        if (!owner || (walkAt.get(owner.join) ?? Infinity) > at) stepFail(1, 'SHOWN_BEFORE_NAMED', step, `${step.key} shows ${name(p)} (${p}), which ${owner ? `${owner.join}, later in the walk,` : 'no join'} names`, p);
      }
    };
    const runSplitSlow = (step: GuideStep, label: 'start' | 'finish', shown: ReadonlySet<string>, awayNowSpan: BitSpan, grows: BitSpan | null, inChain: string): void => {
      const seen = new Set<string>();
      for (const p of shown) {
        const unit = beforeUnitOf(p)?.parts, key = unit?.[0];
        if (!unit || key === undefined || seen.has(key)) continue;
        seen.add(key);
        let missing: string[] | null = null;
        for (const q of unit) if (!shown.has(q) && !spanHasId(awayNowSpan, table.tryId(q))) (missing ??= []).push(q);
        if (missing && !(grows && label === 'finish' && unit.every(q => spanHasId(grows, table.tryId(q))) && missing.every(q => !spanHasId(grows, table.tryId(q))))) {
          stepFail(2, 'UNIT_SPLIT', step, `${step.key} shows part of a unit at its ${label}: ${name(p)} without ${few(missing)}${missing.length > 3 ? ` and ${missing.length - 3} more` : ''}${inChain}`, missing[0]);
        }
      }
    };
    const mayOweCopy = (join: string, inst: ShapedInstance): boolean => {
      if (sm.copies.instances.has(instanceKey(join, inst.id))) return spanOutside(unitInfoForInst(inst).span, standInBits);
      return sm.copies.windows.size > 0 && inst.arrivals.some(a => sm.copies.windows.has(windowKey(join, inst.id, a.order)));
    };
    const fixtureGroups: FixtureGroup[] = [];
    for (let idx = 0; idx < walk.length; idx++) {
      const node = sm.nodes.get(walk[idx] as string);
      if (node?.join.verb !== 'given' && node?.join.verb !== 'reference') continue;
      const parts = node.instances.flatMap(i => i.startParts.filter(p => sm.sample.occIds.has(p)));
      if (parts.length) fixtureGroups.push({ idx, parts });
    }
    let previousScene: { stage: string; finishSpan: BitSpan; sceneNamed: BitBuilder } | undefined;
    const sampleOccIds = sm.sample.occIds;

    for (let stepIndex = 0; stepIndex < steps.length; stepIndex++) {
      const step = steps[stepIndex] as GuideStep, state = sm.states.get(step.key);
      if (!state) {
        stepFail(2, 'STEP_MISSING', step, `${step.key} has no state at ${sample}`);
        continue;
      }
      const displayed = !!sm.admitted[stepIndex], at = stepWalkAt[stepIndex] as number;
      if (at < walkCursor) {
        activeUnits.length = 0;
        unitIdx.clear();
        activeAny.clear();
        activeAnyDirty = false;
        shortArrivals.length = 0;
        walkCursor = 0;
      }
      while (walkCursor < at) {
        const wNode = sm.nodes.get(walk[walkCursor++] as string);
        if (!wNode) continue;
        for (const inst of wNode.instances) {
          for (const a of inst.arrivals) if (a.short) shortArrivals.push(a);
          if (wNode.lifetime === 'step') continue;
          const nextParts = inst.partsAfter;
          const info = unitInfoForInst(inst);
          const idx = unitIdx.get(inst.id);
          const m0 = nextParts.length > 1 ? info.m0 : 0, m1 = nextParts.length > 1 ? info.m1 : 0;
          if (idx === undefined) {
            unitIdx.set(inst.id, activeUnits.length);
            activeUnits.push({ parts: nextParts, info, m0, m1 });
            if (!activeAnyDirty) activeAny.addSpan(info.span);
          }
          else {
            const u = activeUnits[idx] as ActiveUnit;
            if (!activeAnyDirty && (nextParts.length < u.parts.length || inst.arrivals.some(a => a.kind === 'leave'))) activeAnyDirty = true;
            else if (!activeAnyDirty) activeAny.addSpan(info.span);
            u.parts = nextParts;
            u.info = info;
            u.m0 = m0;
            u.m1 = m1;
          }
        }
      }
      if (at < namedCursor) {
        namedBits.clear();
        namedCursor = -1;
      }
      while (namedCursor < at && namedCursor + 1 < namedAtWalk.length) for (const id of namedAtWalk[++namedCursor] as number[]) namedBits.addId(id);
      const node = sm.nodes.get(step.join);
      const representedList = state.represented?.length ? state.represented.flatMap(r => r.copies.flat()) : EMPTY_ARR;
      const startSpan = spanOf(state.start);
      const finishSpan = state.finish === state.start ? startSpan : spanOf(state.finish);
      shownEver.addSpan(startSpan);
      if (state.finish !== state.start) shownEver.addSpan(finishSpan);
      for (const p of representedList) shownEver.add(p);
      const currScene = sceneA.clear();
      if (node) {
        for (const inst of node.instances) currScene.addSpan(unitInfoForInst(inst).span);
        if (benchInspection(node.join)) for (const inst of node.instances) for (const p of inst.startParts) currScene.add(p);
      }
      if (!state.played && !state.finished.length && previousScene?.stage === step.stage) currScene.addIntersect4(previousScene.sceneNamed, previousScene.finishSpan, startSpan, finishSpan);
      if (displayed) {
        if (spanOutside(startSpan, namedBits, currScene)) checkNamedSlow(step, at, currScene, state.start, null);
        if (state.finish !== state.start && spanOutside(finishSpan, namedBits, currScene, startSpan)) checkNamedSlow(step, at, currScene, state.finish, state.start);
      }
      const away = state.away ?? EMPTY_SET, awaySpan = spanOf(away);
      if (displayed && activeUnits.length) {
        let awayNowSpan: BitSpan = awaySpan;
        if (representedList.length) {
          awayNowBuf.clear().addSpan(awaySpan);
          for (const p of representedList) awayNowBuf.add(p);
          awayNowSpan = awayNowBuf;
        }
        const startCand = hasSplitCandidate(activeUnits, startSpan, awayNowSpan);
        const finishCand = step.kind !== 'copies' && (state.finish === state.start ? startCand : hasSplitCandidate(activeUnits, finishSpan, awayNowSpan));
        if (startCand || finishCand) {
          const grows = state.played ? unitInfoForInst(state.played).span : null;
          const inChain = benchInspection(node?.join) ? `. To work on that unit as one of its joins left it, move ${step.join} after that join: it then shows the whole unit` : '';
          if (startCand) runSplitSlow(step, 'start', state.start, awayNowSpan, grows, inChain);
          if (finishCand) runSplitSlow(step, 'finish', state.finish, awayNowSpan, grows, inChain);
        }
      }
      if (state.played) {
        const pid = state.played.id, prev = playedFirst.get(step.join);
        if (prev === undefined) playedFirst.set(step.join, pid);
        else {
          const map = into(playedMulti, step.join, () => new Map([[prev, 1]]));
          map.set(pid, (map.get(pid) ?? 0) + 1);
        }
        const rawOps = displayed ? sm.operations.get(step.join) : undefined;
        if (rawOps?.length) {
          const classes = sm.copies?.classes.get(step.join);
          const repId = classes ? (classes[step.cls]?.[0] || null) : undefined;
          let windows: Map<string, string[]> | null = null;
          for (const op of rawOps) {
            if (op.copy || (classes && op.instance !== repId) || op.kind === 'unscrew' || op.kind === 'retighten' || op.kind === 'leave' || mechanism(sm, op)) continue;
            if (op.kind === 'push') {
              const moved = new Set(op.movers);
              const baseUnit = beforeUnitOf(op.movers[0] ?? '')?.parts;
              const cut: string[] = [];
              if (baseUnit) for (const a of shortArrivals) if (a.occ.some(p => moved.has(p))) for (const p of a.occ) if (!moved.has(p) && baseUnit.includes(p)) cut.push(p);
              if (cut.length) stepFail(2, 'PART_MOVED_ALONE', step, `${step.key} pushes part of what went in short home without ${few(cut)}`, op.movers[0]);
              continue;
            }
            into(windows ??= new Map<string, string[]>(), `${op.instance}|${op.input}|${op.order}|${op.sub}`, () => []).push(...op.movers);
          }
          if (windows) for (const movers of windows.values()) {
            let inCount = 0;
            let seenUnits: Set<ActiveUnit> | null = null;
            let firstUnit: ActiveUnit | undefined;
            for (const m of movers) {
              const u = beforeUnitOf(m);
              if (!u) continue;
              inCount++;
              if (!firstUnit) firstUnit = u;
              else if (u !== firstUnit) (seenUnits ??= new Set([firstUnit])).add(u);
            }
            if (!inCount) continue;
            let split = inCount !== movers.length;
            if (!split) {
              const moverSpan = spanFrom(table, movers);
              if (seenUnits) {
                for (const u of seenUnits) if (spanOutside(u.info.span, moverSpan)) {
                  split = true;
                  break;
                }
              }
              else if (firstUnit && spanOutside(firstUnit.info.span, moverSpan)) split = true;
            }
            if (split) stepFail(2, 'PART_MOVED_ALONE', step, `${step.key} moves ${movers.length} parts that are not whole units: ${few(movers)}`, movers[0]);
          }
        }
      }
      const instances = node?.exists ? node.instances : EMPTY_INSTS;
      const repKey = node?.exists ? sm.copies.classes.get(step.join)?.[step.cls]?.[0] : undefined;
      const rep = repKey !== undefined ? instances.find(i => i.id === repKey) : undefined;
      const benchStep = step.kind === 'taught' ? !!rep && sm.frames.get(rep.id)?.kind === 'bench' : instances.length > 0 && instances.every(i => sm.frames.get(i.id)?.kind === 'bench');
      if (at < prevAt) {
        fixtureCursor = 0;
        fixturesDirty = true;
      }
      prevAt = at;
      while (fixtureCursor < fixtureGroups.length) {
        const group = fixtureGroups[fixtureCursor] as FixtureGroup;
        if (group.idx > at) break;
        fixtureCursor++;
        for (const f of group.parts) {
          addInstalled(f);
          fixtureSet.add(f);
        }
      }
      if (fixturesDirty) {
        for (let i = 0; i < fixtureCursor; i++) for (const f of (fixtureGroups[i] as FixtureGroup).parts) addInstalled(f);
        fixturesDirty = false;
      }
      let ownSpan: BitSpan = EMPTY_SPAN;
      if (rep && step.kind === 'taught') {
        if (!away.size && (!rep.startParts.length || !rep.baseParts.length)) ownSpan = unitInfoOf(rep.startParts.length ? rep.startParts : rep.baseParts).span;
        else {
          ownBits.clear().addSpan(unitInfoOf(rep.startParts).span).addSpan(unitInfoOf(rep.baseParts).span);
          if (away.size) ownBits.deleteSpan(awaySpan);
          ownSpan = ownBits;
        }
      }
      let playedRep: readonly ShapedArrival[] = EMPTY_ARRIVALS;
      if (rep && step.kind === 'taught') playedRep = rep.arrivals.length && sm.copies.windows.size ? playedArrivals(sm, step.join, rep) : rep.arrivals;
      standInBits.clear();
      if (displayed) {
        for (const p of representedList) standInBits.add(p);
        if (step.kind === 'copies' && instances.some(inst => mayOweCopy(step.join, inst))) {
          const represented = representedList.length ? new Set(representedList) : EMPTY_SET;
          const owed = new Set<string>();
          let takenLater: Set<string> | null = null;
          for (const inst of instances) {
            if (sm.copies.instances.has(instanceKey(step.join, inst.id))) {
              for (const p of inst.partsAfter) owed.add(p);
              continue;
            }
            if (!sm.copies.windows.size) continue;
            for (const order of new Set(inst.arrivals.map(a => a.order))) if (sm.copies.windows.has(windowKey(step.join, inst.id, order))) {
              const taken = takenLater ??= new Set(steps.slice(stepIndex + 1).filter(st => st.stage === step.stage).flatMap(st => {
                const s = sm.states.get(st.key);
                return s?.played && st.kind === 'taught' ? playedArrivals(sm, st.join, s.played).flatMap(a => a.occ) : [];
              }));
              const parts = inst.arrivals.filter(a => a.order === order).flatMap(a => a.occ);
              if (!parts.some(p => taken.has(p))) for (const p of parts) owed.add(p);
            }
          }
          const unrep = [...owed].filter(p => !represented.has(p));
          if (unrep.length) stepFail(6, 'COPY_NOT_REPRESENTED', step, `${step.key} leaves ${few(unrep)} without a render-only copy standing for ${unrep.length === 1 ? 'it' : 'them'}`, unrep[0]);
          for (const p of owed) standInBits.add(p);
        }
      }
      if (benchStep && step.kind === 'taught' && rep) {
        arrivingBits.clear();
        unitArrBits.clear();
        for (const a of playedRep) for (const p of a.occ) {
          dropInstalled(p);
          if (displayed) {
            const id = table.idOf(p);
            arrivingBits.addId(id);
            if (a.kind === 'unit') unitArrBits.addId(id);
          }
        }
        if (displayed) {
          let hasExtra = spanOutside(finishSpan, ownSpan, arrivingBits) || spanOutside(startSpan, ownSpan, unitArrBits);
          if (!hasExtra) for (let k = 0; k < state.beats.length; k++) {
            const b = state.beats[k] as ReadonlySet<string>;
            if (b !== state.finish && (k === 0 || b !== state.beats[k - 1]) && spanOutside(spanOf(b), ownSpan, arrivingBits)) {
              hasExtra = true;
              break;
            }
          }
          if (hasExtra) {
            const own = ownPartsOf(rep, step.kind, away);
            const expectedFinish = new Set([...own, ...playedRep.flatMap(a => a.occ)]);
            const ownParts = new Set(own);
            const unitArrivals = new Set(playedRep.flatMap(a => a.kind === 'unit' ? a.occ : []));
            const extra = missingOf(expectedFinish, add => {
              for (const p of state.finish) add(p);
              for (const b of state.beats) for (const p of b) add(p);
            });
            const extraStart = [...state.start].filter(p => !ownParts.has(p) && !unitArrivals.has(p));
            if (extra.length || extraStart.length) stepFail(6, 'BENCH_EXTRA_UNIT', step, `${step.key} is bench work and shows ${few([...extra, ...extraStart])}, which is neither the unit it works on nor what arrives into it`, extra[0] ?? extraStart[0]);
          }
          const why = 'bench work shows all of the unit it works on and what has arrived into it';
          let failed = spanOutside(ownSpan, startSpan) && reportHidden('BENCH_SUBJECT_HIDDEN', step, 'start', why, missingOf(state.start, add => {
            for (const p of ownPartsOf(rep, step.kind, away)) add(p);
          }));
          if (!failed && state.beats.length) {
            dueIds.length = 0;
            for (let k = 0, checkedDueLen = 0; k < state.beats.length; k++) {
              const beat = state.plan[k];
              const bSet = state.beats[k] as ReadonlySet<string>;
              const bSpan = spanOf(bSet);
              const sameAsPrev = k === 0 ? bSet === state.start : bSet === state.beats[k - 1];
              eachBeatDue(beat, 'start', addDueId);
              const mayHide = (!sameAsPrev && spanOutside(ownSpan, bSpan)) || anyDueMissing(bSpan, dueIds, sameAsPrev ? checkedDueLen : 0);
              if (mayHide && reportHidden('BENCH_SUBJECT_HIDDEN', step, `beat ${k + 1}`, why, missingOf(bSet, add => {
                for (const p of ownPartsOf(rep, step.kind, away)) add(p);
                for (const p of collectDue(state.plan, k)) add(p);
              }))) {
                failed = true;
                break;
              }
              checkedDueLen = dueIds.length;
              if (k + 1 < state.beats.length) eachBeatDue(beat, 'end', addDueId);
            }
          }
          if (!failed && (spanOutside(ownSpan, finishSpan) || spanOutside(arrivingBits, finishSpan))) reportHidden('BENCH_SUBJECT_HIDDEN', step, 'finish', why, missingOf(state.finish, add => {
            for (const p of ownPartsOf(rep, step.kind, away)) add(p);
            for (const a of playedRep) for (const p of a.occ) add(p);
          }));
        }
      } else if (benchStep) {
        doneBits.clear();
        for (const inst of instances) doneBits.addSpan(unitInfoForInst(inst).span);
        if (spansOverlap(doneBits, installed)) for (const i of instances) for (const p of i.partsAfter) dropInstalled(p);
        if (displayed) {
          for (const p of representedList) doneBits.delete(p);
          const extraFlag = spanOutside(finishSpan, doneBits) || spanOutside(startSpan, doneBits);
          const missFlag = spanOutside(doneBits, finishSpan);
          if (extraFlag || missFlag) {
            const repSet = representedList.length ? new Set(representedList) : EMPTY_SET;
            const copies = new Set(instances.flatMap(i => i.partsAfter).filter(p => !repSet.has(p)));
            if (extraFlag) {
              const extra = [...state.finish, ...state.start].filter(p => !copies.has(p));
              if (extra.length) stepFail(6, 'BENCH_EXTRA_UNIT', step, `${step.key} shows its finished copies on the bench, and ${few(extra)} besides`, extra[0]);
            }
            if (missFlag) reportHidden('BENCH_SUBJECT_HIDDEN', step, 'finish', 'a bench copies step shows all of its taught units finished', [...copies].filter(p => !state.finish.has(p)));
          }
        }
      } else {
        doneBits.clear();
        if (step.kind === 'copies') for (const inst of instances) doneBits.addSpan(unitInfoForInst(inst).span);
        if (displayed) {
          arrivingBits.clear();
          for (const a of playedRep) for (const p of a.occ) arrivingBits.add(p);
          const why = `in place everything installed so far stays, with the unit worked on and what has arrived${step.kind === 'copies' ? ', and the copies show once done (render-only copies standing for them)' : ''}`;
          const missingInPlace = (shown: ReadonlySet<string>, due: readonly string[] | null, dueSet: ReadonlySet<string> | null): string[] => missingOf(shown, add => {
            for (const p of installedOrder) if ((dueSet?.has(p) || !arrivingBits.has(p)) && !away.has(p) && !standInBits.has(p)) add(p);
            for (const p of ownPartsOf(rep, step.kind, away)) add(p);
            if (due) for (const p of due) add(p);
          });
          let failed = hasMissingAt(startSpan, installed, ownSpan, null, awaySpan, standInBits, arrivingBits) && reportHidden('INSTALLED_HIDDEN', step, 'start', why, missingInPlace(state.start, null, null));
          if (!failed && state.beats.length) {
            dueBits.clear();
            for (let k = 0; k < state.beats.length; k++) {
              const beat = state.plan[k];
              eachBeatDue(beat, 'start', addDueBit);
              if (hasMissingAt(spanOf(state.beats[k]), installed, ownSpan, dueBits, awaySpan, standInBits, arrivingBits)) {
                const due = collectDue(state.plan, k);
                if (reportHidden('INSTALLED_HIDDEN', step, `beat ${k + 1}`, why, missingInPlace(state.beats[k] as ReadonlySet<string>, due, new Set(due)))) {
                  failed = true;
                  break;
                }
              }
              if (k + 1 < state.beats.length) eachBeatDue(beat, 'end', addDueBit);
            }
          }
          if (!failed && hasFinishMissing(finishSpan, installed, ownSpan, doneBits, arrivingBits, awaySpan, standInBits)) {
            reportHidden('INSTALLED_HIDDEN', step, 'finish', why, missingOf(state.finish, add => {
              const addVis = (p: string): void => { if (!away.has(p) && !standInBits.has(p)) add(p); };
              for (const p of installedOrder) addVis(p);
              for (const p of ownPartsOf(rep, step.kind, away)) addVis(p);
              if (step.kind === 'copies') for (const i of instances) for (const p of i.partsAfter) addVis(p);
              for (const a of playedRep) for (const p of a.occ) addVis(p);
            }));
          }
          if (standInBits.size > 0 || awaySpan.len > 0) {
            const hit = (s: BitSpan): boolean => spansOverlap(s, standInBits) || spansOverlap(s, awaySpan);
            let hitReal = hit(startSpan) || (state.finish !== state.start && hit(finishSpan));
            if (!hitReal) for (let k = 0; k < state.beats.length; k++) if (hit(spanOf(state.beats[k]))) {
              hitReal = true;
              break;
            }
            if (hitReal) {
              const real = missingOf(EMPTY_SET, add => {
                for (const shown of [state.start, ...state.beats, state.finish]) for (const p of shown) if (standInBits.has(p) || away.has(p)) add(p);
              });
              if (real.length) stepFail(6, 'COPY_SHOWN_IN_PLACE', step, `${step.key} shows ${few(real)} where ${real.length === 1 ? 'it lies' : 'they lie'}, and a render-only copy stands for ${real.length === 1 ? 'it' : 'them'}: copies show as render-only copies only`, real[0]);
            }
          }
        }
        const occ = sampleOccCache ??= spanFrom(table, sampleOccIds);
        if (doneBits.size > 0 && hasNewMasked(doneBits, occ, installed)) for (const i of instances) for (const p of i.partsAfter) if (sampleOccIds.has(p)) addInstalled(p);
        if (rep && step.kind === 'taught' && ownSpan.len > 0 && hasNewMasked(ownSpan, occ, installed)) for (const list of [rep.startParts, rep.baseParts]) for (const p of list) if (!away.has(p) && sampleOccIds.has(p)) addInstalled(p);
        for (const a of playedRep) for (const p of a.occ) if (sampleOccIds.has(p)) addInstalled(p);
        for (const a of playedRep) if (a.kind === 'leave') for (const p of a.occ) dropInstalled(p);
      }
      previousScene = { stage: step.stage, finishSpan, sceneNamed: currScene };
      sceneA = sceneB;
      sceneB = currScene;
    }

    for (let wi = 0; wi < walk.length; wi++) {
      const id = walk[wi] as string, node = sm.nodes.get(id);
      if (!node?.exists || node.join.verb === 'given' || node.join.verb === 'reference') continue;
      const insts = node.instances;
      let hasAny = false, hasArr = false;
      for (const ins of insts) {
        if (ins.arrivals.length) {
          hasAny = true;
          hasArr = true;
          break;
        }
        if (ins.startParts.length) hasAny = true;
      }
      if (!hasAny || (node.join.verb === 'join' && !hasArr && !node.preparation?.length && !node.worked?.size && arriving.has(id))) continue;
      const classes = sm.copies.classes.get(id) ?? EMPTY_CLASSES;
      const taughtSteps = taughtByJoin.get(id);
      const multiMap = playedMulti.size ? playedMulti.get(id) : undefined;
      if (classes.length > 1) information.push({ invariant: 2, code: 'SEVERAL_CLASSES', join: id, sample, message: `${id} has ${classes.length} kinds of instance at ${sample}: each is taught on its own, distinct joins would teach them more plainly` });
      for (let k = 0; k < classes.length; k++) {
        const repId = (classes[k] as string[])[0] as string;
        const step = taughtSteps?.[k];
        const state = step ? sm.states.get(step.key) : undefined;
        if (!step || state?.played?.id !== repId) violations.push({ invariant: 2, code: 'STEP_MISSING', join: id, sample, message: `${id}: the first of its ${k ? `class ${k + 1}` : 'instances'} (${repId}) is not taught by a step of its own` });
        if (multiMap && (multiMap.get(repId) ?? 0) > 1) violations.push({ invariant: 2, code: 'STEP_MISSING', join: id, sample, message: `${id}: ${repId} is taught ${multiMap.get(repId)} times` });
      }
      let finishedCache: Set<string> | null = null;
      const inUnit = node.join.verb === 'actuate' || node.join.verb === 'unscrew' || node.join.verb === 'retighten';
      const hasWin = sm.copies.windows.size > 0;
      for (const inst of insts) {
        if (inUnit && !inst.arrivals.length) continue;
        const isRep = classes.some(cls => cls[0] === inst.id);
        const instanceCopy = sm.copies.instances.get(instanceKey(id, inst.id));
        if (!isRep && (!instanceCopy || instanceCopy.mapping.size !== (insts.find(i => i.id === instanceCopy.of)?.partsAfter.length ?? -1))) violations.push({ invariant: 2, code: 'COPY_UNPROVEN', join: id, sample, part: inst.origin[0], message: `${id}: ${inst.id} is neither taught nor a proven copy` });
        if (instanceCopy || (hasWin && inst.arrivals.some(a => sm.copies.windows.has(windowKey(id, inst.id, a.order))))) {
          if (!finishedCache) {
            const jSteps = stepsOf.get(id) ?? [];
            const copiesStep = jSteps.find(st => st.kind === 'copies');
            const finished = new Set((copiesStep ? sm.states.get(copiesStep.key)?.finished ?? [] : []).map(i => i.id));
            const stage = jSteps[0]?.stage;
            const stageCopies = !copiesStep && stage ? copiesByStage.get(stage) ?? [] : [];
            for (const st of stageCopies) if (st.at > wi) {
              for (const i of sm.states.get(st.key)?.finished ?? []) {
                finished.add(i.id);
                const shown = unitInfoForInst(i).span;
                for (const child of insts) if (!finished.has(child.id) && !spanOutside(unitInfoForInst(child).realSpan, shown)) finished.add(child.id);
              }
            }
            finishedCache = finished;
          }
          if (!finishedCache.has(inst.id)) violations.push({ invariant: 2, code: 'STEP_MISSING', join: id, sample, part: inst.origin[0], message: `${id}: the copies of ${inst.id} are never shown done (no copies step shows it)` });
        }
      }
    }
    for (const p of sampleOccIds) {
      const owner = sm.owner.get(p);
      if (!owner && !leftOut.has(p) && !rest) violations.push({ invariant: 3, code: 'PART_UNACCOUNTED', sample, part: p, message: `${name(p)} (${p}) is named by no join and is no background part of its row in decision_matrix.json` });
      else if (owner && !shownEver.has(p) && !isRest(sm.nodes.get(owner.join)?.join)) violations.push({ invariant: 3, code: 'NEVER_SHOWN', join: owner.join, sample, part: p, message: `${name(p)} (${p}) is named by ${owner.join} and shown by no step` });
    }
  }

  return build => {
    violations = [];
    information = [];
    checkSample(build);
    return { violations, information };
  };
}

export function checkInvariants(model: GraphModel, graph: Graph = model.graph, options: InvariantOptions = {}, own = modelInvariants(model)): InvariantReport {
  const violations = [...own.violations];
  const information = [...own.information];
  const since = graph.audit?.since;
  const lines = options.history ? readReceipts(options.history) : [];
  const v4 = (code: string, message: string): void => { violations.push({ invariant: 4, code, message }); };
  if (since === undefined) {
    if (lines.length) information.push({ invariant: 4, code: 'PRE_AUDIT_HISTORY', message: `${lines.filter(l => !l.receipt?.reason.trim()).length} of ${lines.length} history records before the v2 audit baseline have no reason (history is never rewritten)` });
    if (graph.rev > 0 && options.history !== undefined) {
      if (graph.audit) information.push({ invariant: 4, code: 'AUDIT_BASELINE_UNSET', message: `revision ${graph.rev} has no audit baseline yet: the graph started from a template with an empty audit record. Expected, nothing to do: its next write sets the baseline and receipts are checked from there` });
      else v4('AUDIT_INCOMPLETE', `revision ${graph.rev} has no audit baseline: every v2 write records one`);
    }
  } else {
    const before = lines.filter(l => l.receipt && l.receipt.rev < since);
    const byRev = new Map<number, typeof lines>();
    if (before.length) information.push({ invariant: 4, code: 'PRE_AUDIT_HISTORY', message: `${before.filter(l => !l.receipt?.reason.trim()).length} of ${before.length} history records before revision ${since} (the v2 audit baseline) have no reason` });
    for (const l of lines) if (l.receipt) pushMap(byRev, l.receipt.rev, l);
    for (let rev = graph.rev, first = true, expect: string | null | undefined = options.storedSha; rev >= since; first = false) {
      const found = byRev.get(rev) ?? [];
      const r = found.find(l => expect === undefined || l.receipt?.graphSha256 === expect)?.receipt;
      if (!r) {
        v4('AUDIT_INCOMPLETE', first && found.length && options.storedSha !== undefined ? `the stored graph is not the one revision ${graph.rev}'s receipt names` : `revision ${rev} has no audit receipt${found.length ? ' chained to the revision after it' : ''}`);
        break;
      }
      if (!r.reason.trim()) v4('WRITE_WITHOUT_INTENT', `revision ${rev} records no reason`);
      if (!r.changes || !r.presentation || !r.positions || !r.graphSha256) v4('WRITE_WITHOUT_INTENT', `revision ${rev}'s receipt lacks ${[['changes', r.changes], ['presentation', r.presentation], ['positions', r.positions], ['graph sha256', r.graphSha256]].filter(([, x]) => !x).map(([k]) => k).join(', ')}`);
      if (rev === since) break;
      const prev = r.previousRev ?? rev - 1;
      if (prev >= rev) {
        v4('AUDIT_INCOMPLETE', `revision ${rev}'s receipt names no earlier revision`);
        break;
      }
      if (prev < since) {
        v4('AUDIT_INCOMPLETE', `revision ${rev}'s receipt names revision ${prev}, before the audit baseline ${since}`);
        break;
      }
      expect = r.previousGraphSha256;
      rev = prev;
    }
    if (lines.some(l => l.malformed && l.receipt?.rev !== undefined && l.receipt.rev >= since)) v4('AUDIT_INCOMPLETE', 'a receipt from the audit baseline on is malformed');
  }
  for (const join of graph.joins) for (const a of join.intent?.acceptances ?? []) {
    const missing = ([['mover', a.mover], ['other', a.other], ['phase', a.phase], ['at', a.at], ['extent', a.extent === null && a.extentNote ? true : a.extent]] as [string, unknown][]).filter(([, x]) => x === undefined || x === '').map(([k]) => k);
    if (missing.length) violations.push({ invariant: 5, code: 'ACCEPTANCE_UNREADABLE', join: join.id, message: `${join.id}'s acceptance of ${a.code} ${a.identity.slice(0, 12)} does not say ${missing.join(', ')}` });
  }
  const invariants = Object.fromEntries(([1, 2, 3, 4, 5, 6] as Invariant[]).map(n => [n, { ok: !violations.some(x => x.invariant === n), violations: violations.filter(x => x.invariant === n).length, information: information.filter(x => x.invariant === n).length }])) as InvariantReport['invariants'];
  return { ok: !violations.length, format: 'monolith-join-invariants-v1', rev: graph.rev, invariants, violations, information };
}

export const violationKey = (x: Violation): string => [x.invariant, x.code, x.join ?? '', x.sample ?? '', x.part ?? '', x.step ?? ''].join('|');
export const asProblem = (x: Violation): Problem => ({ code: `INVARIANT_${x.invariant}_${x.code}`, message: x.message, ...(x.join ? { join: x.join } : {}), ...(x.sample ? { sample: x.sample } : {}), ...(x.part ? { subject: x.part } : {}) });
