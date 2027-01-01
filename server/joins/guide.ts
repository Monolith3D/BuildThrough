import { type GizmoFace, groundUp } from '../../core/gizmo-views.ts';
import { narrationDuplicateTarget, narrationPatternId } from '../../core/narration-identity.js';
import { must, numAt } from '../checked.ts';
import { singularName } from './copy.ts';
import { fitExtent, screenShift, translatedFitDistance, viewBasis } from './framing.ts';
import { groundFacesOf } from './ground.ts';
import { type Graph, type Join, literalOf, movesInUnit, presentationOf, resultUses, statesUnit } from './model.ts';
import type { Beat, BeatPlanner, Operation, Play, Played, Written } from './operations.ts';
import { BitBuilder, partsListed, PartSet } from './part_set.ts';
import { type Sample, sampleHasOccurrence } from './project.ts';
import { type Copies, instanceKey, windowKey } from './repeat.ts';
import type { Arrival, ContextAt, GraphModel, Instance, NodeModel, ResultFrame, SampleModel } from './resolve.ts';
import type { ShapedArrival, ShapedInstance, ShapedNode } from './shape.ts';
import { addTo, into, isStandIn, memoWeak, occurrenceTarget, pushTo, realOf, smartDescriptor, smartTarget } from './util.ts';
import { type Box, type Vec3, boxCorners, cross, dot, hull2, transformBox } from './vec.ts';
import { transformedBox } from './working.ts';

export interface GuideStep {
  key: string;
  join: string;
  kind: 'taught' | 'copies';
  cls: number;
  stage: string
}
export interface Represented {
  kind: 'grid' | 'seats';
  source: string[];
  copies: string[][];
  standsFor: string[];
  seats?: [string, string][];
  of: string
}
export interface StepState {
  active: boolean;
  played: Instance | null;
  smart?: Record<string, string>;
  context?: ContextAt
  arrivals: Arrival[];
  finished: Instance[];
  represented?: Represented[];
  away?: ReadonlySet<string>;
  hiddenInstalled?: ReadonlySet<string>
  start: ReadonlySet<string>;
  finish: ReadonlySet<string>;
  plan: Beat[];
  authoredPlan?: Beat[] | undefined;
  beats: ReadonlySet<string>[];
  bench: boolean
}
interface Planned { plan: readonly Beat[]; authored: readonly Beat[] | undefined; played: Played; read?: { plan: Beat[]; beats: ReadonlySet<string>[]; authored: Beat[] | undefined } }
const NOT_PLANNED = { plan: [], beats: [], authored: undefined };
type Facts = Omit<StepState, 'plan' | 'beats' | 'authoredPlan'>;
export class GuideState implements StepState {
  declare active: boolean; declare played: Instance | null; declare arrivals: Arrival[]; declare finished: Instance[]; declare start: ReadonlySet<string>; declare finish: ReadonlySet<string>; declare bench: boolean;
  declare smart?: Record<string, string>; declare context?: ContextAt; declare represented?: Represented[]; declare away?: ReadonlySet<string>; declare hiddenInstalled?: ReadonlySet<string>;
  planned: Planned | null = null;
  constructor(facts: Facts) { Object.assign(this, facts); }
  with(change: Partial<Facts>): GuideState {
    const { planned: _own, ...facts } = this;
    return new GuideState({ ...facts, ...change });
  }
  #read(): NonNullable<Planned['read']> { return this.planned ? this.planned.read ??= playedPlan(this.planned, this.start) : NOT_PLANNED; }
  get plan(): Beat[] { return this.#read().plan; }
  get beats(): ReadonlySet<string>[] { return this.#read().beats; }
  get authoredPlan(): Beat[] | undefined { return this.#read().authored; }
}
function playedPlan({ plan: drafted, authored, played: { play, ops } }: Planned, start: ReadonlySet<string>): NonNullable<Planned['read']> {
  const bound = ops(), own = new Map(play.list.map((op, i) => [op, bound[i] as Operation])), of = (beats: readonly Beat[]): Beat[] => beats.map(beat => ({ ...beat, moves: beat.moves.map(move => ({ ...move, ops: move.ops.map(op => own.get(op) ?? op) })) }));
  const plan = of(drafted), shown = new BitBuilder(start);
  let last: PartSet | null = null;
  const beats = plan.map(beat => {
    if (!beat.continues) {
      const before = shown.size;
      for (const part of beat.workingSet) shown.add(part);
      if (shown.size !== before) last = null;
    }
    return last ??= shown.freeze();
  });
  return { plan, beats, authored: authored && of(authored) };
}
type DraftState = Omit<Facts, 'active' | 'start' | 'finish' | 'away' | 'hiddenInstalled'> & { start: PartSet; finish: PartSet; away?: PartSet; hiddenInstalled?: PartSet };

const axisIndex = (axis: Vec3): number => axis.findIndex(v => Math.abs(v) > 0.5);
export const stepJoin = (model: Pick<GraphModel, 'graph'>, id: string): boolean => {
  const v = model.graph.joins.find(j => j.id === id)?.verb;
  return !!v && v !== 'given' && v !== 'reference' && v !== 'smart';
};
export const stageKeyOf = (model: Pick<GraphModel, 'chapterOf' | 'chainStart'>, id: string): string => model.chapterOf.get(id) ?? '\u0000' + (model.chainStart.get(id) ?? id);

export const playsIn = (node: NodeModel | undefined): boolean =>
  !!node && (!!node.context || !!node.preparation?.length || !!node.worked?.size || (node.join.verb === 'state' && node.exists) || node.instances.some(i => i.arrivals.length > 0 || i.startParts.length > 0));

export function guideSteps(model: Pick<GraphModel, 'graph' | 'walk' | 'chapterOf' | 'chainStart'>, samples: readonly SampleModel[]): GuideStep[] {
  const out: GuideStep[] = [];
  const working = new Map<string, SampleModel[]>();
  const copied = new Map<string, boolean>();
  const workingOf = (id: string): SampleModel[] => into(working, id, () => samples.filter(sm => playsIn(sm.nodes.get(id))));
  const hasCopies = (id: string): boolean => into(copied, id, () =>
    workingOf(id).some(sm => (sm.nodes.get(id)?.instances ?? []).some(i => sm.copies.instances.has(instanceKey(id, i.id)) || i.arrivals.some(a => sm.copies.windows.has(windowKey(id, i.id, a.order))))));
  const consumers = new Map<string, string[]>();
  const walkAt = new Map(model.walk.map((id, n) => [id, n]));
  const goesOn = new Set<string>();
  for (const j of model.graph.joins) if (stepJoin(model, j.id)) for (const u of resultUses(j)) {
    if (stageKeyOf(model, u.result) === stageKeyOf(model, j.id) && (walkAt.get(u.result) ?? Infinity) < (walkAt.get(j.id) ?? -1)) pushTo(consumers, u.result, j.id);
  }
  for (const id of model.walk) if (hasCopies(id)) {
    const visited = new Set([id]);
    const pending = [...(consumers.get(id) ?? [])];
    const complete: string[] = [];
    while (pending.length) {
      const next = pending.pop();
      if (!next || visited.has(next)) continue;
      visited.add(next);
      if (hasCopies(next)) complete.push(next);
      pending.push(...(consumers.get(next) ?? []));
    }
    if (complete.length && workingOf(id).every(sm => {
      const done = new Set(complete.flatMap(k => (sm.nodes.get(k)?.instances ?? []).filter(i => sm.copies.instances.has(instanceKey(k, i.id))).flatMap(i => i.partsAfter)));
      return (sm.nodes.get(id)?.instances ?? []).filter(i => sm.copies.instances.has(instanceKey(id, i.id))).every(i => i.partsAfter.every(p => isStandIn(p) || done.has(p)));
    })) goesOn.add(id);
  }
  for (const id of model.walk) {
    if (!stepJoin(model, id)) continue;
    const rows = workingOf(id);
    if (!rows.length) continue;
    const classes = Math.max(1, ...rows.map(sm => sm.copies.classes.get(id)?.length ?? 1));
    const stage = stageKeyOf(model, id);
    for (let k = 0; k < classes; k++) out.push({ key: k ? `js_${id}_${k + 1}` : `js_${id}`, join: id, kind: 'taught', cls: k, stage });
    if (hasCopies(id) && !goesOn.has(id)) out.push({ key: `js_${id}_copies`, join: id, kind: 'copies', cls: -1, stage });
  }
  return out;
}

export const playedArrivals = <A extends ShapedArrival>(sm: { copies: Copies }, join: string, inst: { id: string; arrivals: readonly A[] }): A[] =>
  inst.arrivals.filter(a => !sm.copies.windows.has(windowKey(join, inst.id, a.order)));

export interface StepsPlan { walk: readonly string[]; steps: readonly GuideStep[]; verbs: [string, Join['verb']][]; continues: [string, string][] }
export const stepPlanOf = ({ joins, presentation }: Pick<Graph, 'joins' | 'presentation'>, walk: readonly string[], steps: readonly GuideStep[]): StepsPlan => ({ walk, steps, verbs: joins.map(({ id, verb }) => [id, verb]), continues: Object.entries(presentation.steps ?? {}).flatMap(([id, step]) => step.continues ? [[id, step.continues]] : []) });
interface Shown<I extends ShapedInstance> { nodes: ReadonlyMap<string, ShapedNode<I>>; copies: Copies; frames: ReadonlyMap<string, Pick<ResultFrame, 'kind'>>; present: ReadonlyMap<string, ReadonlySet<string>>; sample: Pick<Sample, 'occIds'> }

export function stepStates({ walk, steps, verbs: verbOf, continues }: StepsPlan, sm: Shown<Instance>): Map<string, GuideState> {
  const goesOn = new Map(continues);
  const out = new Map<string, GuideState>(), walkAt = new Map(walk.map((id, i) => [id, i]));
  const installed = new BitBuilder();
  const table = installed.table;
  const startBuf = new BitBuilder(undefined, table);
  const verbs = new Map([...verbOf].reverse());
  const fixtureAcc = new BitBuilder(undefined, table);
  const emptyParts = fixtureAcc.freeze();
  let lastFixture = emptyParts;
  const fixtureAt: PartSet[] = walk.map(id => {
    const verb = verbs.get(id);
    if (!verb || verb === 'given' || verb === 'reference' || verb === 'smart') {
      const before = fixtureAcc.size;
      for (const i of sm.nodes.get(id)?.instances ?? []) for (const p of i.startParts) if (sm.sample.occIds.has(p)) fixtureAcc.add(p);
      if (fixtureAcc.size !== before) lastFixture = fixtureAcc.freeze();
    }
    return lastFixture;
  });
  const fixtures = (upTo: number): PartSet => fixtureAt[Math.min(upTo, fixtureAt.length - 1)] ?? emptyParts;
  const isBench = (inst: Instance): boolean => sm.frames.get(inst.id)?.kind === 'bench';
  let previous: { stage: string; finish: PartSet; bench: boolean; join: string; context: StepState['context'] } | null = null;
  const movedBy = new Map<string, PartSet>();
  for (const step of steps) {
    if (step.kind !== 'taught') continue;
    const id = sm.copies.classes.get(step.join)?.[step.cls]?.[0];
    const inst = id ? sm.nodes.get(step.join)?.instances.find(i => i.id === id) : undefined;
    if (!inst) continue;
    const played = playedArrivals(sm, step.join, inst);
    const inUnit = played.some(a => a.kind === 'actuate' || a.kind === 'unscrew' || a.kind === 'retighten');
    const base = sm.nodes.get(step.join)?.join.base;
    const onCopy = !!base && 'result' in base && sm.copies.instances.has(instanceKey(base.result, inst.id));
    startBuf.clear();
    for (const a of played) startBuf.addAll(partsListed(a.occ, table));
    if (inUnit) startBuf.addAll(partsListed(inst.partsAfter, table));
    if (onCopy) startBuf.addAll(partsListed(inst.baseParts, table));
    movedBy.set(step.key, startBuf.freeze());
  }
  let awayStage = '';
  const awayParts = new BitBuilder(undefined, table), awayInPlace = new BitBuilder(undefined, table);
  steps.forEach((step, index) => {
    if (step.stage !== awayStage) {
      awayStage = step.stage;
      awayParts.clear();
      awayInPlace.clear();
    }
    const moved = movedBy.get(step.key);
    if (moved) {
      awayParts.deleteAll(moved);
      awayInPlace.deleteAll(moved);
    }
    const takenLater = (): ReadonlySet<string> => {
      const taken = new BitBuilder(undefined, table);
      for (let j = index + 1; j < steps.length; j++) {
        const st = steps[j] as GuideStep;
        if (st.stage !== step.stage) continue;
        const m = movedBy.get(st.key);
        if (m) taken.addAll(m);
      }
      return taken.freeze();
    };
    const awaySet = awayParts.size ? awayParts.freeze() : undefined;
    const state = stateOf(step, takenLater, awaySet);
    if (awaySet) {
      state.away = awaySet;
      if (awayInPlace.size) state.hiddenInstalled = awayInPlace.freeze();
    }
    if (state.represented) for (const r of state.represented) for (const copy of r.copies) for (const p of copy) {
      awayParts.add(p);
      if (!state.bench && sm.sample.occIds.has(realOf(p))) awayInPlace.add(p);
    }
    if (!state.bench) {
      installed.addWhere(state.finish, p => sm.sample.occIds.has(realOf(p)));
      if (state.represented) for (const r of state.represented) for (const copy of r.copies) for (const p of copy) if (sm.sample.occIds.has(realOf(p))) installed.add(p);
    }
    let gone: string[] | null = null;
    for (const a of state.arrivals) if (a.kind === 'leave') {
      gone ??= [];
      for (const p of a.occ) {
        gone.push(p);
        installed.delete(p);
      }
    }
    const introduces = previous ? !state.start.isSubsetOf(previous.finish) : state.start.size > 0;
    const active = !!state.played || !!state.smart || (step.kind === 'copies' ? !!state.represented?.length : state.finished.length > 0 && (introduces || !!state.represented?.length));
    out.set(step.key, new GuideState({ ...state, active }));
    previous = { stage: step.stage, finish: gone ? state.finish.without(gone) : state.finish, bench: state.bench, join: step.join, context: state.context };
  });
  return out;

  function stateOf(step: GuideStep, takenLater: () => ReadonlySet<string>, awaySet: PartSet | undefined): DraftState {
    const node = sm.nodes.get(step.join);
    let inPlaceCache: PartSet | null = null;
    const inPlaceOf = (): PartSet => inPlaceCache ??= installed.unionFreeze(fixtures(walkAt.get(step.join) ?? 0));
    const sets = Object.entries(node?.join.sets ?? {}).filter(([k]) => sm.nodes.get(k)?.exists);
    const smart = sets.length && step.kind === 'taught' ? { smart: Object.fromEntries(sets) } : {};
    const prior = previous?.stage === step.stage ? previous : null;
    const idle = (): DraftState => {
      const base = prior ? prior.finish : inPlaceOf();
      const kept = awaySet ? base.without(awaySet) : base;
      return { played: null, arrivals: [], finished: [], start: kept, finish: kept, bench: prior ? prior.bench : false };
    };
    if (node?.join.verb === 'state' && !node.join.base) return { ...idle(), ...smart };
    let state: DraftState;
    if (step.kind === 'taught') {
      const id = sm.copies.classes.get(step.join)?.[step.cls]?.[0];
      const found = node?.exists && id ? node.instances.find(i => i.id === id) ?? null : null;
      const prepared = !!node?.preparation?.some(p => p.instance === found?.id) || (!!found && !!node?.worked?.has(found.id)) || (statesUnit(node?.join) && sets.length > 0);
      const startOnly = node?.join.verb !== 'prepare' && !(node?.join.inputs?.length) && !!found?.startParts.length;
      const foundArrivals = found ? playedArrivals(sm, step.join, found) : [];
      const played = found && (foundArrivals.length || startOnly || prepared || !!node?.context) ? found : null;
      if (!played) state = idle();
      else {
        const bench = isBench(played);
        const arrivals = foundArrivals;
        const before = prior ? prior.finish : null;
        startBuf.clear();
        if (!bench) {
          const present = sm.present.get(`${step.join}|${played.id}`);
          if (present) startBuf.addIntersection(present, inPlaceOf());
        }
        startBuf.addAll(partsListed(played.startParts, table)).addAll(partsListed(played.baseParts, table));
        if (before) for (const a of arrivals) if (a.kind === 'unit' && partsListed(a.occ, table).isSubsetOf(before)) startBuf.addAll(partsListed(a.occ, table));
        if (awaySet) startBuf.deleteAll(awaySet);
        const start = startBuf.freeze(), startSize = startBuf.size;
        for (const a of arrivals) startBuf.addAll(partsListed(a.occ, table));
        if (startBuf.size > startSize && awaySet) startBuf.deleteAll(awaySet);
        const finish = startBuf.size === startSize ? start : startBuf.freeze();
        state = { played, arrivals, finished: [], start, finish, bench };
        const context = (prepared || node?.join.verb === 'inspect' || movesInUnit(node?.join.verb)) && step.cls === 0 ? node?.context : undefined;
        if (context) state.context = context;
        else if (prior && goesOn.get(step.join) === prior.join && prior.context) state.context = prior.context;
      }
    } else {
      const all = node?.exists ? [...node.instances] : [], bench = all.length > 0 && all.every(isBench);
      const represented = representedCopies(sm, step.join, all, takenLater());
      startBuf.clear();
      if (!bench) startBuf.addAll(inPlaceOf());
      for (const i of all) startBuf.addAll(partsListed(i.partsAfter, table));
      for (const r of represented) for (const copy of r.copies) for (const p of copy) startBuf.delete(p);
      if (awaySet) startBuf.deleteAll(awaySet);
      const start = startBuf.freeze();
      state = { played: null, arrivals: [], finished: all, represented, start, finish: start, bench };
    }
    return { ...state, ...(state.played ? smart : {}) };
  }
}

export function representedCopies(sm: { copies: Copies }, join: string, instances: readonly ShapedInstance[], takenLater: ReadonlySet<string> = new Set()): Represented[] {
  const out: Represented[] = [], byId = new Map(instances.map(i => [i.id, i]));
  for (const cls of sm.copies.classes.get(join) ?? []) {
    const rep = byId.get(cls[0] ?? '');
    if (!rep) continue;
    const copies = cls.slice(1).map(id => byId.get(id)).filter((i): i is Instance => !!i && sm.copies.instances.has(instanceKey(join, i.id)));
    if (copies.length) out.push({ kind: 'grid', source: [...rep.partsAfter], copies: copies.map(i => [...i.partsAfter]), standsFor: copies.flatMap(i => i.partsAfter).filter(p => !takenLater.has(p)), of: rep.id });
    const windows = [...new Set(rep.arrivals.map(a => a.order))].filter(o => sm.copies.windows.has(windowKey(join, rep.id, o)));
    if (!windows.length) continue;
    const firstOrder = Number((sm.copies.windows.get(windowKey(join, rep.id, windows[0] as number))?.of ?? '').split('|').pop());
    const source = rep.arrivals.filter(a => a.order === firstOrder).flatMap(a => a.occ);
    const seats: [string, string][] = [], each: string[][] = [];
    for (const order of windows) {
      const mapping = sm.copies.windows.get(windowKey(join, rep.id, order))?.mapping ?? new Map<string, string>();
      const parts = rep.arrivals.filter(a => a.order === order).flatMap(a => a.occ);
      if (parts.some(p => takenLater.has(p))) continue;
      each.push(parts);
      for (const p of source) {
        const q = mapping.get(p);
        if (q && parts.includes(q)) seats.push([p, q]);
      }
    }
    if (each.length) out.push({ kind: 'seats', source, copies: each, standsFor: each.flat(), seats, of: rep.id });
  }
  return out;
}

export interface StepPlan { state: number; by: Written; text: string; drafts: readonly (readonly Operation[])[]; plans: Beat[][]; authored: Beat[][] | null }
const taughtDrafts = new WeakMap<Play, Map<string, Operation[]>>();
export function planBeats(graph: Graph, models: readonly SampleModel[], steps: readonly GuideStep[], planner: BeatPlanner, writtenBy: ReadonlyMap<string, Written>, { state: now, plans: known }: { state: number; plans: Map<string, StepPlan> }): void {
  for (const step of steps) if (step.kind === 'taught') {
    const playing: { m: SampleModel; state: GuideState; played: Played; at: number }[] = [], drafts: Operation[][] = [];
    for (const m of models) {
      const state = m.states.get(step.key) as GuideState | undefined, played = state?.played ? m.playback?.plays.get(step.join) : undefined;
      if (!state || !played) continue;
      const id = m.copies.classes.get(step.join)?.[step.cls]?.[0] ?? '', own = into(memoWeak(taughtDrafts, played.play, () => new Map<string, Operation[]>()), id, () => played.play.list.filter(op => !op.copy && op.instance === id)), at = drafts.indexOf(own);
      playing.push({ m, state, played, at: at < 0 ? drafts.push(own) - 1 : at });
    }
    if (!playing.length) continue;
    const by = must(writtenBy.get(step.join), 'what is written of a join'), { teaching: effective } = by, written = presentationOf(graph, step.join).teaching, text = JSON.stringify(written ?? null), was = known.get(step.key);
    const same = was?.by === by && was.text === text && was.drafts.length === drafts.length && was.drafts.every((own, i) => own === drafts[i]) ? was : null;
    const plan = same ?? (() => { const plans = planner.planStep(drafts, effective); return { state: now, by, text, drafts, plans, authored: planner.planAuthoredIfChanged(drafts, plans, written, effective) }; })();
    plan.state = now;
    if (!same) known.set(step.key, plan);
    for (const { m, state, played, at } of playing) {
      const own = plan.plans[at] ?? [], authored = plan.authored?.[at];
      if (state.planned?.plan === own && state.planned.authored === authored && state.planned.played === played) continue;
      const mine = state.planned ? state.with({}) : state;
      mine.planned = { plan: own, authored, played };
      if (mine !== state) m.states.set(step.key, mine);
    }
  }
}

export function playedOperations(sm: SampleModel, join: string, cls?: number): Operation[] {
  const list = sm.operations.get(join);
  if (!list?.length) return [];
  const classes = sm.copies?.classes.get(join);
  if (!classes) return list.filter(op => !op.copy);
  if (cls !== undefined) { const id = classes[cls]?.[0]; return id ? list.filter(op => !op.copy && op.instance === id) : []; }
  const taught = new Set(classes.map(c => c[0]).filter((x): x is string => !!x));
  return list.filter(op => !op.copy && taught.has(op.instance));
}

export interface CopyPattern {
  id: string;
  createdAtStepKey: string;
  copies: number;
  offset: Vec3;
  columns: number;
  rowOffset: Vec3;
  slot: number
  kind?: 'context';
  sources: Set<string>;
  standsFor: Set<string>;
  destinations?: { source: string; target: string }[];
  name?: string;
  layout?: CopyLayout;
  uses?: { sm: SampleModel; source: readonly string[]; key: string }[]
}
export interface CopyLayout {
  axes: [Vec3, Vec3];
  steps: [number, number];
  unit: Vec3;
  gap: number;
  spaced?: boolean;
  parts: Box[];
  authored?: CopyGrid
}
const COPY_GAP_MM = 10, r1 = (x: number): number => Math.round(x * 10) / 10;

interface CopyGeom {
  offset: Vec3;
  rowOffset: Vec3;
  columns: number;
  layout?: CopyLayout;
  shape: string;
  types: string
}
const rotKeys = new WeakMap<object, string>();
function sharesUnit(pattern: CopyPattern, sm: SampleModel, source: readonly string[], key: string): boolean {
  const uses = pattern.uses ?? [];
  const extra = (from: readonly string[], held: readonly string[]): string[] => from.filter(p => !held.includes(p));
  return uses.some(u => source.some(p => u.source.includes(p))) && uses.every(u => {
    const added = extra(source, u.source), missing = extra(u.source, source);
    return (added.length + missing.length > 0 || u.key === key) && !added.some(p => u.sm.sample.occIds.has(p)) && !missing.some(p => sm.sample.occIds.has(p));
  });
}
function widenLayout(layout: CopyLayout, other: CopyLayout): CopyLayout {
  const turned = axisIndex(layout.axes[0]) !== axisIndex(other.axes[0]), [a, b] = other.steps;
  const steps: [number, number] = [Math.max(layout.steps[0], turned ? b : a), Math.max(layout.steps[1], turned ? a : b)];
  return { ...layout, steps, unit: layout.unit.map((v, i) => Math.max(v, numAt(other.unit, i))) as Vec3, parts: [...layout.parts, ...other.parts] };
}
function copyPattern(model: GraphModel, sm: SampleModel, step: GuideStep, r: Represented, byStage: Map<string, Map<string, CopyPattern>>, bySet: Map<string, Map<string, CopyPattern>>, stageId: string, restFace: GizmoFace | undefined, geomMemo: Map<string, CopyGeom>): CopyPattern {
  const copies = r.copies.length;
  const frame = sm.frames.get(r.of);
  const rotation = frame?.rotation;
  const pres = presentationOf(model.graph, step.join);
  const face = frame?.kind === 'bench' ? restFace : undefined;
  const rotKey = rotation ? memoWeak(rotKeys, rotation.matrix, () => rotation.matrix.map(row => row.join(',')).join(';')) : '';
  const srcKey = r.source.map(p => {
    const b = sm.sample.seat(p)?.box;
    return b === model.project.occ.get(p)?.box ? p : `${p}\u0001${b ? `${b.min.join(',')}:${b.max.join(',')}` : ''}`;
  }).join('\0');
  const geom = into(geomMemo, `${step.join}|${r.kind}|${copies}|${face ?? ''}|${rotKey}|${srcKey}`, (): CopyGeom => {
    const extentOf = (boxes: readonly Box[]) => (i: number): number => boxes.length ? Math.max(...boxes.map(b => b.max[i] as number)) - Math.min(...boxes.map(b => b.min[i] as number)) : 0;
    const turned = (b: Box): Box => rotation ? transformedBox(b, rotation.matrix) : b;
    const extent = extentOf(r.source.map(p => sm.sample.seat(p)?.box).filter((b): b is Box => !!b).map(turned));
    const gap = literalOf(pres.spacing) ?? COPY_GAP_MM;
    const along = (axis: Vec3): Vec3 => {
      const i = axisIndex(axis);
      const out: Vec3 = [0, 0, 0];
      out[i] = r1(Math.sign(axis[i] as number) * (extent(i) + gap));
      return out;
    };
    const [first, second] = gridAxes(face);
    const reference = r.source.flatMap(p => {
      const o = model.project.occ.get(p);
      return o ? [turned(o.local ? transformBox(o.world, o.local) : o.box)] : [];
    });
    const footprint = extentOf(reference);
    const [columnAxis, rowAxis] = r.kind === 'grid' && footprint(axisIndex(second)) < footprint(axisIndex(first)) - 1e-6 ? [second, first] : [first, second];
    let offset = along(columnAxis);
    let rowOffset = along(rowAxis);
    let columns = r.kind === 'grid' ? Math.max(2, Math.ceil(Math.sqrt(1 + copies))) : 0;
    const stepAlong = (axis: Vec3): number => r1(extent(axisIndex(axis)) + gap);
    const middle = [0, 1, 2].map(i => reference.length ? (Math.min(...reference.map(b => b.min[i] as number)) + Math.max(...reference.map(b => b.max[i] as number))) / 2 : 0) as Vec3;
    const layout: CopyLayout | undefined = r.kind === 'grid' ? { axes: [columnAxis, rowAxis], steps: [stepAlong(columnAxis), stepAlong(rowAxis)], unit: [footprint(0), footprint(1), footprint(2)], gap, ...(pres.spacing === undefined ? {} : { spaced: true }), parts: reference.map(b => ({ min: [0, 1, 2].map(i => (b.min[i] as number) - (middle[i] as number)) as Vec3, max: [0, 1, 2].map(i => (b.max[i] as number) - (middle[i] as number)) as Vec3 })) } : undefined;
    if (layout && pres.layout) {
      layout.authored = pres.layout;
      offset = [...pres.layout.offset];
      rowOffset = [...pres.layout.rowOffset];
      columns = pres.layout.columns;
    }
    const shape = r.kind === 'grid' ? `${offset.join(',')}|${rowOffset.join(',')}|${columns}` : 'seats';
    const types = [...new Set(r.source.map(p => model.project.occ.get(p)?.geomId ?? model.project.occ.get(p)?.name ?? p))].sort().join('+');
    return { offset, rowOffset, columns, ...(layout ? { layout } : {}), shape, types };
  });
  const byKey = into(byStage, stageId, () => new Map<string, CopyPattern>());
  const key = `${step.key}|${r.kind}|${copies}|${geom.shape}|${geom.types}`;
  const shared = r.kind === 'grid' && !byKey.has(key) ? [...byKey.values()].find(p => p.createdAtStepKey === step.key && p.copies === copies && sharesUnit(p, sm, r.source, key)) : undefined;
  if (shared?.layout && geom.layout && !shared.layout.authored && !shared.uses?.some(u => u.key === key)) {
    const layout = shared.layout = widenLayout(shared.layout, geom.layout);
    const along = (axis: Vec3, by: number): Vec3 => axis.map(v => r1(v * by) + 0) as Vec3;
    shared.offset = along(layout.axes[0], layout.steps[0]);
    shared.rowOffset = along(layout.axes[1], layout.steps[1]);
  }
  const pattern = shared ?? into(byKey, key, () => {
    const n = [...byKey.values()].filter(x => x.createdAtStepKey === step.key).length + 1;
    const p: CopyPattern = { id: narrationPatternId({ kind: 'repeat', join: step.join, ordinal: n }), createdAtStepKey: step.key, copies, offset: geom.offset, columns: geom.columns, rowOffset: geom.rowOffset, slot: 1, sources: new Set(), standsFor: new Set(), ...(r.kind === 'seats' ? { destinations: [] } : {}), ...(geom.layout ? { layout: geom.layout } : {}) };
    into(bySet, step.key, () => new Map()).set(p.id, p);
    return p;
  });
  if (!pattern.name) {
    const name = r.kind === 'grid' ? bodyName(sm, r.of, step.join, model.walk) : pres.labels?.[String(sm.nodes.get(step.join)?.instances.find(i => i.id === r.of)?.arrivals.find(a => r.source.includes(a.occ[0] ?? ''))?.input ?? -1)];
    if (name) pattern.name = singularName(name);
  }
  if (r.kind === 'grid') (pattern.uses ??= []).push({ sm, source: r.source, key });
  for (const p of r.source) pattern.sources.add(occurrenceTarget(p));
  for (const p of r.standsFor) if (sm.sample.occIds.has(p)) pattern.standsFor.add(occurrenceTarget(p));
  if (pattern.destinations) for (const [source, target] of r.seats ?? []) if (!pattern.destinations.some(d => d.target === occurrenceTarget(target))) pattern.destinations.push({ source: occurrenceTarget(source), target: occurrenceTarget(target) });
  return pattern;
}

export const COPY_FIT_TIE = 0.02;
export const COPY_SIDE_SLACK = 0.25;
export interface CopyGrid { offset: Vec3; rowOffset: Vec3; columns: number }
export function authoredCopyGridProblem(layout: CopyLayout, copies: number): string | null {
  const grid = layout.authored;
  if (!grid) return null;
  const normal = cross(layout.axes[0], layout.axes[1]);
  if ([grid.offset, grid.rowOffset].some(v => Math.abs(dot(v, normal)) > 1e-6)) return 'copy offsets leave the bench plane';
  const offsets = Array.from({ length: copies + 1 }, (_, n) => grid.offset.map((v, i) => v * (grid.columns ? n % grid.columns : n) + numAt(grid.rowOffset, i) * (grid.columns ? Math.floor(n / grid.columns) : 0)) as Vec3);
  for (let a = 0; a < offsets.length; a++) for (let b = a + 1; b < offsets.length; b++) {
    if ([0, 1, 2].every(i => Math.abs(numAt(offsets.at(a) ?? [0, 0, 0], i) - numAt(offsets.at(b) ?? [0, 0, 0], i)) < numAt(layout.unit, i) - 1e-6)) return 'completed copy extents overlap';
  }
  return null;
}

export interface CopyGridChoice extends CopyGrid {
  rows: number;
  dist: number;
  overlapping: number;
  crossing: number;
  left: number;
  above: number
}

type Point2 = [number, number];
function rowSpan(outline: readonly Point2[], y: number): Point2 | null {
  let lo = Infinity, hi = -Infinity;
  outline.forEach((a, k) => {
    const b = outline[(k + 1) % outline.length] as Point2;
    if ((a[1] - y) * (b[1] - y) > 0) return;
    const xs = Math.abs(b[1] - a[1]) < 1e-12 ? [a[0], b[0]] : [a[0] + (y - a[1]) / (b[1] - a[1]) * (b[0] - a[0])];
    for (const x of xs) {
      lo = Math.min(lo, x);
      hi = Math.max(hi, x);
    }
  });
  return lo <= hi ? [lo, hi] : null;
}
const SCREEN_EPS_MM = 0.5;
export const COPY_COVER_SHARE = 0.25;

export function copyGridFor(layout: CopyLayout, copies: number, q: readonly number[]): CopyGridChoice | null {
  if (copies < 1) return null;
  const key = JSON.stringify([layout.axes, layout.unit, layout.gap, !!layout.spaced, layout.parts, copies, q]);
  let shape = copyShapes.get(key);
  if (shape === undefined) {
    if (copyShapes.size >= COPY_SHAPE_MEMO) copyShapes.clear();
    copyGridCounts.searches++;
    copyShapes.set(key, shape = chooseCopyShape(layout, copies, q));
  } else copyGridCounts.hits++;
  if (!shape) return null;
  const { along, sc, sr, room, ...rest } = shape, other = along === 0 ? 1 : 0;
  const vector = (axis: Vec3, step: number): Vec3 => axis.map(v => r1(v * step) + 0) as Vec3;
  return { offset: vector(layout.axes[along], sc * (layout.steps[along] + room[along])), rowOffset: vector(layout.axes[other], sr * (layout.steps[other] + room[other])), ...rest };
}

const LONG_SIDE_RATIO = 1.25;
export function longSide({ axes, unit }: CopyLayout): 0 | 1 | null {
  const [, second = 0, most = 0] = [...unit].sort((a, b) => a - b), at = axes.findIndex(axis => numAt(unit, axisIndex(axis)) === most);
  return at >= 0 && most >= second * LONG_SIDE_RATIO ? at as 0 | 1 : null;
}

export function commonSides(layouts: readonly CopyLayout[]): [long: Vec3, side: Vec3] | null {
  const pairs = layouts.map((layout): [Vec3, Vec3] | null => { const at = layout.authored ? null : longSide(layout); return at === null ? null : [layout.axes[at], layout.axes[at === 0 ? 1 : 0]]; }), [first] = pairs;
  return first && pairs.every(pair => pair && axisIndex(pair[0]) === axisIndex(first[0])) ? first : null;
}

type CopyShape = Omit<CopyGridChoice, 'offset' | 'rowOffset'> & { along: 0 | 1; sc: number; sr: number; room: [number, number] };
const copyShapes = new Map<string, CopyShape | null>();
const copyGridCounts = { searches: 0, hits: 0, crossingChecks: 0 };
export const copyGridStats = (): typeof copyGridCounts => ({ ...copyGridCounts });
const COPY_SHAPE_MEMO = 512;
const minFilter = <T>(list: readonly T[], score: (x: T) => number, slack = 0): T[] => {
  const best = Math.min(...list.map(score));
  return list.filter(x => slack ? score(x) <= best * (1 + slack) : score(x) === best);
};

function chooseCopyShape(layout: CopyLayout, copies: number, q: readonly number[]): CopyShape | null {
  const total = copies + 1, long = longSide(layout), half = layout.unit.map(v => v / 2) as Vec3;
  const parts = layout.parts.length ? layout.parts.map(boxCorners) : [boxCorners({ min: half.map(v => -v) as Vec3, max: half })];
  const extent = fitExtent(parts.flat(), q), { right, up } = viewBasis(q);
  const screen = (p: Vec3): Point2 => [dot(p, right), dot(p, up)];
  const outline = hull2(boxCorners({ min: half.map(v => -v) as Vec3, max: half }).map(screen), 1e-9);
  const pieces = parts.map(c => hull2(c.map(screen), 1e-9)).filter(h => h.length >= 3);
  if (!extent || outline.length < 3 || !pieces.length) return null;
  const rects = pieces.map(h => [Math.min(...h.map(p => p[0])), Math.max(...h.map(p => p[0])), Math.min(...h.map(p => p[1])), Math.max(...h.map(p => p[1]))] as [number, number, number, number]);
  const normals = outline.map((a, k) => {
    const b = outline[(k + 1) % outline.length] as Point2;
    const n: Point2 = [b[1] - a[1], a[0] - b[0]];
    const l = Math.hypot(...n) || 1;
    return [n[0] / l, n[1] / l] as Point2;
  });
  const widths = normals.map(n => {
    const s = outline.map(p => p[0] * n[0] + p[1] * n[1]);
    return Math.max(...s) - Math.min(...s);
  });
  const ref = (at: 0 | 1): number => (layout.unit[axisIndex(layout.axes[at])] ?? 0) + layout.gap, room: [number, number] = [0, 0];
  if (long !== null && !layout.spaced) {
    const side = long === 0 ? 1 : 0, step = screen(layout.axes[side]);
    const apart = Math.min(...normals.map((n, k) => (1 - COPY_COVER_SHARE) * (widths[k] as number) / Math.abs(step[0] * n[0] + step[1] * n[1]))) - ref(side);
    if (apart > 0 && apart < numAt(layout.unit, axisIndex(layout.axes[long]))) room[side] = Math.ceil(apart + SCREEN_EPS_MM);
  }
  const overlaps = (d: Point2): boolean => normals.every((n, k) => Math.abs(d[0] * n[0] + d[1] * n[1]) < (1 - COPY_COVER_SHARE) * (widths[k] as number));
  const crossesPiece = (unit: readonly Point2[], copy: readonly Point2[], d: Point2): boolean => {
    const ys = unit.map(p => p[1]), cs = copy.map(p => p[1] + d[1]);
    const lo = Math.max(Math.min(...ys), Math.min(...cs));
    const hi = Math.min(Math.max(...ys), Math.max(...cs));
    if (hi - lo <= SCREEN_EPS_MM) return false;
    return [lo, hi, ...ys, ...cs].filter(y => y >= lo && y <= hi).some(y => {
      const a = rowSpan(unit, y), b = rowSpan(copy, y - d[1]);
      return !!a && !!b && a[1] > b[0] + d[0] + SCREEN_EPS_MM;
    });
  };
  const crosses = (d: Point2): boolean => crossesPiece(outline, outline, d) && pieces.some((copy, i) => {
    const c = rects[i] as [number, number, number, number];
    return pieces.some((unit, k) => {
      const u = rects[k] as [number, number, number, number];
      return Math.min(u[3], c[3] + d[1]) - Math.max(u[2], c[2] + d[1]) > SCREEN_EPS_MM && u[1] > c[0] + d[0] + SCREEN_EPS_MM && crossesPiece(unit, copy, d);
    });
  });
  const covers = new Map<number, Map<number, boolean>>();
  let leastCovering = Infinity;
  const laid: (CopyShape & { flat: Point2[] })[] = [];
  for (const along of [0, 1] as const) for (const sc of [1, -1]) for (const sr of [1, -1]) for (let columns = 1; columns <= total; columns++) {
    const other = along === 0 ? 1 : 0;
    const colStep = layout.axes[along].map(v => v * sc * (ref(along) + room[along])) as Vec3;
    const rowStep = layout.axes[other].map(v => v * sr * (ref(other) + room[other])) as Vec3;
    const rows = Math.ceil(total / columns);
    const cells = Array.from({ length: total }, (_, p) => [p % columns, Math.floor(p / columns)] as const);
    const [cs, rs] = [screenShift(colStep, q), screenShift(rowStep, q)];
    const dist = translatedFitDistance(extent, cells.map(([c, r]) => [cs[0] * c + rs[0] * r, cs[1] * c + rs[1] * r, cs[2] * c + rs[2] * r] as Vec3));
    const [cf, rf] = [screen(colStep), screen(rowStep)];
    const flatAt = (c: number, r: number): Point2 => [cf[0] * c + rf[0] * r, cf[1] * c + rf[1] * r];
    const flat = cells.map(([c, r]) => flatAt(c, r));
    const covering: [number, number][] = [];
    const seen = into(covers, along * 4 + (sc > 0 ? 0 : 2) + (sr > 0 ? 0 : 1), () => new Map());
    for (let dc = 1 - columns; dc < columns; dc++) for (let dr = 1 - rows; dr < rows; dr++) if ((dc || dr) && into(seen, dc * 4096 + dr, () => overlaps(flatAt(dc, dr)))) covering.push([dc, dr]);
    let overlapping = 0, above = 0;
    if (covering.length) for (let p = 1; p < total && overlapping <= leastCovering; p++) {
      const c = p % columns, r = Math.floor(p / columns);
      if (covering.some(([dc, dr]) => {
        const c2 = c - dc;
        const r2 = r - dr;
        return c2 >= 0 && c2 < columns && r2 >= 0 && r2 * columns + c2 < total;
      })) overlapping++;
    }
    leastCovering = Math.min(leastCovering, overlapping);
    for (let p = 1; p < total; p++) if ((flat[p] as Point2)[1] > SCREEN_EPS_MM) above++;
    laid.push({ along, sc, sr, room, columns, rows, dist, overlapping, crossing: 0, left: 0, above, flat });
  }
  if (!laid.length) return null;
  const clear = minFilter(laid, c => c.overlapping), beside = clear.filter(c => long === null || (c.along === long ? c.columns : c.rows) === 1);
  let kept = minFilter(beside.length ? beside : clear, c => c.dist, COPY_SIDE_SLACK);
  let fewest = Infinity;
  for (const c of [...kept].sort((a, b) => a.dist - b.dist)) {
    let n = 0;
    for (let p = 1; p < c.flat.length && n <= fewest; p++) {
      copyGridCounts.crossingChecks++;
      if (crosses(c.flat[p] as Point2)) n++;
    }
    c.crossing = n;
    fewest = Math.min(fewest, n);
  }
  kept = kept.filter(c => c.crossing === fewest);
  for (const c of kept) c.left = c.flat.filter((d, p) => p > 0 && d[0] < -SCREEN_EPS_MM).length;
  kept = minFilter(kept, c => c.left);
  const best = Math.min(...kept.map(c => c.dist));
  const pool = minFilter(kept, c => c.dist, COPY_FIT_TIE);
  pool.sort((a, b) => a.above - b.above || (Math.abs(a.dist - b.dist) <= 1e-9 * best ? 0 : a.dist - b.dist));
  if (!pool[0]) return null;
  const { flat: _flat, ...shape } = pool[0];
  return shape;
}

function gridAxes(face: GizmoFace | undefined): [Vec3, Vec3] {
  const u = groundUp(face ?? 'BOTTOM'), up: Vec3 = [u[0], -u[2], u[1]];
  const turn = (v: Vec3): Vec3 => {
    if (up[2] > 0.5) return v;
    if (up[2] < -0.5) return [v[0], -v[1], -v[2]];
    const k: Vec3 = [-up[1], up[0], 0];
    const c = cross(k, v);
    const kv = dot(k, v);
    return [c[0] + k[0] * kv, c[1] + k[1] * kv, c[2] + k[2] * kv];
  };
  return [turn([1, 0, 0]), turn([0, -1, 0])];
}

export function bodyName(sm: SampleModel, rid: string, at?: string, walk: readonly string[] = []): string | undefined {
  if (at !== undefined) {
    for (let i = walk.indexOf(at) - 1; i >= 0; i--) {
      const node = sm.nodes.get(walk[i] as string);
      if (node?.join.name && node.instances.some(inst => inst.id === rid)) return node.join.name;
    }
  }
  return sm.nodes.get(rid.split('#')[0] ?? rid)?.join.name;
}

export interface GuideScenes {
  extras: Map<SampleModel, Map<string, Set<string>>>;
  patterns: Map<string, Map<string, CopyPattern>>;
  sets: Map<string, Map<string, CopyPattern>>;
  smart: Set<string>
}
const scenesMemo = new WeakMap<GraphModel, GuideScenes>();
export const guideScenes = (model: GraphModel): GuideScenes => memoWeak(scenesMemo, model, () => {
  const out: GuideScenes = { extras: new Map(), patterns: new Map(), sets: new Map(), smart: new Set() }, { samples } = model, byId = new Map(model.graph.joins.map(j => [j.id, j])), faces = groundFacesOf(model);
  const stageKeys = new Map<string, string>(), joinOf = new Map<string, string>(), copyGeomMemo = new Map<string, CopyGeom>(), benchByStep = new Map<string, { sm: SampleModel; targets: ReadonlySet<string>; extras: Set<string> }[]>();
  let chapter: string | null = null, head = '';
  for (const step of model.steps) {
    if (chapter !== step.stage) {
      chapter = step.stage;
      head = step.key;
    }
    stageKeys.set(step.key, head);
  }
  for (const sm of samples) {
    const states = new Map<string, Set<string>>(), smartOn = new Set<string>(), carried = new Map<string, Set<string>>();
    let stage: string | null = null, previousUnits: string[] = [];
    out.extras.set(sm, states);
    for (const step of model.steps) {
      const state = sm.states.get(step.key);
      if (!state) continue;
      const stageKey = stageKeys.get(step.key) ?? step.key, first = stage !== stageKey, extras = new Set<string>(), onBench = new Set<string>();
      stage = stageKey;
      const units = state.played || state.finished.length ? [...(state.played ? [state.played] : []), ...state.finished].map(i => i.id) : state.bench && !first ? previousUnits : [];
      previousUnits = units;
      const addSmart = (id: string): string => {
        const target = smartTarget(String(smartDescriptor(model.project, byId.get(id)?.descriptor ?? '')?.kind ?? 'smart'), id);
        joinOf.set(target, id);
        for (const on of [smartOn, out.smart, ...units.map(unit => into(carried, unit, () => new Set<string>()))]) on.add(target);
        return target;
      };
      if (first) for (const join of model.graph.joins) if (join.verb === 'smart' && join.initialVisible && join.chapter === step.stage && sm.nodes.get(join.id)?.exists) addSmart(join.id);
      if (!state.bench) for (const target of smartOn) extras.add(target);
      else for (const id of units) for (const target of carried.get(id) ?? []) onBench.add(target);
      for (const id of Object.keys(state.smart ?? {})) {
        const target = addSmart(id);
        if (!state.bench) extras.add(target); else if (units.length) onBench.add(target);
      }
      for (const target of onBench) extras.add(target);
      if (onBench.size) pushTo(benchByStep, step.key, { sm, targets: onBench, extras });
      for (const represented of state.represented ?? []) extras.add(narrationDuplicateTarget(copyPattern(model, sm, step, represented, out.patterns, out.sets, stageKey, faces.get(step.join), copyGeomMemo).id));
      for (const p of state.context?.participants ?? []) {
        if (p.kind === 'occurrence') {
          const pattern = into<string, CopyPattern>(into(out.patterns, stageKey, () => new Map()), p.id, () => ({ id: p.id, kind: 'context', createdAtStepKey: step.key, copies: 1, offset: p.offset, columns: 0, rowOffset: [0, 0, 0], slot: 1, sources: new Set(), standsFor: new Set() }));
          p.sources.forEach(s => pattern.sources.add(occurrenceTarget(s)));
          into(out.sets, step.key, () => new Map()).set(p.id, pattern);
        }
        extras.add(p.target);
      }
      states.set(step.key, extras);
    }
  }
  for (const [key, entries] of benchByStep) {
    const showing = samples.filter(sm => sm.states.get(key)?.active || entries.some(e => e.sm === sm));
    for (const target of new Set(entries.flatMap(e => [...e.targets]))) if (!showing.every(sm => !sm.nodes.get(joinOf.get(target) ?? '')?.exists || entries.some(e => e.sm === sm && e.targets.has(target)))) for (const e of entries) e.extras.delete(target);
  }
  return out;
});

export function stepAdmission(model: GraphModel): Map<string, Set<string>> {
  const out = new Map<string, Set<string>>();
  const { samples } = model;
  for (const sm of samples) for (const step of model.steps) if (sm.states.get(step.key)?.active) addTo(out, step.key, sm.sample.key);
  for (const patterns of guideScenes(model).patterns.values()) for (const pt of patterns.values()) for (const sm of samples) {
    if (pt.kind !== 'context' && [...pt.sources].some(k => sampleHasOccurrence(sm.sample, k.slice('occ|'.length)))) addTo(out, pt.createdAtStepKey, sm.sample.key);
  }
  return out;
}
