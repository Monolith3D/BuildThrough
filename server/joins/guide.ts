import { numAt } from '../checked.ts';
import type { Arrival, GraphModel, Instance, SampleModel } from './resolve.ts';
import type { Beat, Operation } from './operations.ts';
import { beatsOf } from './operations.ts';
import type { RunLayout, SegmentOf } from './operations.ts';
import type { Graph, Join } from './model.ts';
import { literalOf, movesInUnit, presentationOf, resultUses, statesUnit, teachingOf } from './model.ts';
import { instanceKey, windowKey } from './repeat.ts';
import { occurrenceTarget,isStandIn,realOf } from './tools.ts';
import { smartDescriptor,smartTarget } from './smart.ts';
import { narrationDuplicateTarget,narrationPatternId } from '../../core/narration-identity.js';
import { cellsSelected } from '../../core/matrix-selection-domain.js';
import { groundFacesOf } from './ground.ts';
import { sampleHasOccurrence } from './project.ts';
import { PartSet } from './part_set.ts';
import { singularName } from './copy.ts';
import type { Box, Vec3 } from './vec.ts';
import { cross,dot,transformBox } from './vec.ts';
import { transformedBox } from './working.ts';
import { boxCorners, fitExtent, screenShift, translatedFitDistance, viewBasis } from './framing.ts';
import type { GizmoFace } from '../../core/gizmo-views.ts';
import { groundUp } from '../../core/gizmo-views.ts';

export interface GuideStep {
  key: string
  join: string
  kind: 'taught' | 'copies'
  cls: number
  stage: string
}
export interface Represented {
  kind: 'grid' | 'seats'
  source: string[]
  copies: string[][]
  standsFor: string[]
  seats?: [string, string][]
  of: string
}
export interface StepState {
  active: boolean
  played: Instance | null
  smart?: Record<string, string>
  context?: import('./context.ts').ContextAt
  arrivals: Arrival[]
  finished: Instance[]
  represented?: Represented[]
  away?: ReadonlySet<string>
  hiddenInstalled?: ReadonlySet<string>
  start: ReadonlySet<string>
  finish: ReadonlySet<string>
  plan: Beat[]
  authoredPlan?: Beat[]
  beats: ReadonlySet<string>[]
  bench: boolean
}

type DraftState = Omit<StepState, 'active' | 'start' | 'finish' | 'away' | 'hiddenInstalled'> & { start: Set<string>; finish: Set<string>; away?: Set<string>; hiddenInstalled?: Set<string> };
export const stepJoin = (model: Pick<GraphModel, 'graph'>, id: string): boolean => { const v = model.graph.joins.find(j => j.id === id)?.verb; return !!v && v !== 'given' && v !== 'reference' && v !== 'smart'; };
export const stageKeyOf = (model: Pick<GraphModel, 'chapterOf' | 'chainStart'>, id: string): string => model.chapterOf.get(id) ?? '\u0000' + (model.chainStart.get(id) ?? id);

export function guideSteps(model: Pick<GraphModel, 'graph' | 'walk' | 'chapterOf' | 'chainStart'>, samples: readonly SampleModel[]): GuideStep[] {
  const stored = samples.filter(sm => sm.sample.stored);
  const out: GuideStep[] = [];
  const working = new Map<string, SampleModel[]>(), copied = new Map<string, boolean>();
  const workingOf = (id: string): SampleModel[] => {
    let rows = working.get(id);
    if (!rows) {
      rows = stored.filter(sm => !!sm.nodes.get(id)?.context || !!sm.nodes.get(id)?.preparation?.length || !!sm.nodes.get(id)?.worked?.size || (sm.nodes.get(id)?.join.verb === 'state' && !!sm.nodes.get(id)?.exists) || (sm.nodes.get(id)?.instances ?? []).some(i => i.arrivals.length || i.startParts.length));
      working.set(id, rows);
    }
    return rows;
  };
  const hasCopies = (id: string): boolean => {
    let yes = copied.get(id);
    if (yes === undefined) {
      yes = workingOf(id).some(sm => (sm.nodes.get(id)?.instances ?? []).some(i => sm.copies.instances.has(instanceKey(id, i.id)) || i.arrivals.some(a => sm.copies.windows.has(windowKey(id, i.id, a.order)))));
      copied.set(id, yes);
    }
    return yes;
  };
  const consumers = new Map<string, string[]>(), walkAt = new Map(model.walk.map((id, n) => [id, n]));
  for (const j of model.graph.joins) if (stepJoin(model, j.id)) for (const u of resultUses(j)) {
    if (stageKeyOf(model, u.result) === stageKeyOf(model, j.id) && (walkAt.get(u.result) ?? Infinity) < (walkAt.get(j.id) ?? -1)) consumers.set(u.result, [...(consumers.get(u.result) ?? []), j.id]);
  }
  const continuations = new Map<string, string[]>();
  for (const id of model.walk) if (hasCopies(id)) {
    const visited = new Set([id]), pending = [...(consumers.get(id) ?? [])], complete: string[] = [];
    while (pending.length) {
      const next = pending.pop();
      if (!next || visited.has(next)) continue;
      visited.add(next);
      if (hasCopies(next)) complete.push(next);
      pending.push(...(consumers.get(next) ?? []));
    }
    if (complete.length) continuations.set(id, complete);
  }
  const shownOnByContinuations = (id: string, by: readonly string[]): boolean => workingOf(id).every(sm => {
    const done = new Set(by.flatMap(k => (sm.nodes.get(k)?.instances ?? []).filter(i => sm.copies.instances.has(instanceKey(k, i.id))).flatMap(i => i.partsAfter)));
    return (sm.nodes.get(id)?.instances ?? []).filter(i => sm.copies.instances.has(instanceKey(id, i.id))).every(i => i.partsAfter.every(p => isStandIn(p) || done.has(p)));
  });
  const goesOn = new Set([...continuations].filter(([id, by]) => shownOnByContinuations(id, by)).map(([id]) => id));
  for (const id of model.walk) {
    if (!stepJoin(model, id)) continue;
    const working = workingOf(id);
    if (!working.length) continue;
    const classes = Math.max(1, ...working.map(sm => sm.copies.classes.get(id)?.length ?? 1));
    const stage = stageKeyOf(model, id);
    for (let k = 0; k < classes; k++) out.push({ key: k ? `js_${id}_${k + 1}` : `js_${id}`, join: id, kind: 'taught', cls: k, stage });
    if (hasCopies(id) && !goesOn.has(id)) out.push({ key: `js_${id}_copies`, join: id, kind: 'copies', cls: -1, stage });
  }
  return out;
}

export function playedArrivals(sm: SampleModel, join: string, inst: Instance): Arrival[] {
  return inst.arrivals.filter(a => !sm.copies.windows.has(windowKey(join, inst.id, a.order)));
}

export function stepStates(model: Pick<GraphModel, 'graph' | 'walk'>, sm: SampleModel, steps: readonly GuideStep[]): Map<string, StepState> {
  const out = new Map<string, StepState>();
  const walkAt = new Map(model.walk.map((id, i) => [id, i]));
  const verbs = new Map<string, Join['verb']>([...model.graph.joins].reverse().map(join => [join.id, join.verb]));
  const fixed: string[] = [], fixedUpTo = model.walk.map(id => { const verb = verbs.get(id); if (!verb || verb === 'given' || verb === 'reference' || verb === 'smart') for (const i of sm.nodes.get(id)?.instances ?? []) for (const p of i.startParts) if (sm.sample.occIds.has(p)) fixed.push(p); return fixed.length; });
  const fixtures = (upTo: number): string[] => fixed.slice(0, fixedUpTo[Math.min(upTo, fixedUpTo.length - 1)] ?? 0);
  const installed = new Set<string>();
  const isBench = (inst: Instance): boolean => sm.frames.get(inst.id)?.kind === 'bench';
  let previous: { stage: string; finish: ReadonlySet<string>; bench: boolean; join: string; context: StepState['context'] } | null = null;
  const continued = (step: GuideStep): boolean => !!previous && previous.stage === step.stage && presentationOf(model.graph, step.join).continues === previous.join;
  const movedBy = new Map<string, Set<string>>();
  for (const step of steps) {
    if (step.kind !== 'taught') continue;
    const id = sm.copies.classes.get(step.join)?.[step.cls]?.[0];
    const inst = id ? sm.nodes.get(step.join)?.instances.find(i => i.id === id) : undefined;
    if (!inst) continue;
    const played = playedArrivals(sm, step.join, inst);
    const inUnit = played.some(a => a.kind === 'actuate' || a.kind === 'unscrew' || a.kind === 'retighten');
    const base = sm.nodes.get(step.join)?.join.base;
    const onCopy = !!base && 'result' in base && sm.copies.instances.has(instanceKey(base.result, inst.id));
    movedBy.set(step.key, new Set([...played.flatMap(a => a.occ), ...(inUnit ? inst.partsAfter : []), ...(onCopy ? inst.baseParts : [])]));
  }
  let away = { stage: '', parts: new Set<string>(), inPlace: new Set<string>() };
  steps.forEach((step, index) => {
    if (step.stage !== away.stage) away = { stage: step.stage, parts: new Set<string>(), inPlace: new Set<string>() };
    for (const p of movedBy.get(step.key) ?? []) { away.parts.delete(p); away.inPlace.delete(p); }
    const takenLater = (): ReadonlySet<string> => new Set(steps.slice(index + 1).filter(st => st.stage === step.stage).flatMap(st => [...(movedBy.get(st.key) ?? [])]));
    const state = stateOf(step, takenLater);
    if (away.parts.size) {
      for (const set of [state.start, state.finish]) for (const p of away.parts) set.delete(p);
      state.away = new Set(away.parts);
      if (away.inPlace.size) state.hiddenInstalled = new Set(away.inPlace);
    }
    for (const r of state.represented ?? []) for (const p of r.copies.flat()) { away.parts.add(p); if (!state.bench&&sm.sample.occIds.has(realOf(p))) away.inPlace.add(p); }
    if (!state.bench) for (const p of [...state.finish, ...(state.represented ?? []).flatMap(r => r.copies.flat())]) if(sm.sample.occIds.has(realOf(p))) installed.add(p);
    const gone = new Set(state.arrivals.filter(a => a.kind === 'leave').flatMap(a => a.occ));
    for (const p of gone) installed.delete(p);
    const introduces = [...state.start].some(p => !previous?.finish.has(p));
    const active = !!state.played || !!state.smart || (step.kind === 'copies'
      ? !!state.represented?.length
      : state.finished.length > 0 && (introduces || !!state.represented?.length));
    const kept: StepState = { ...state, start: PartSet.of(state.start), finish: PartSet.of(state.finish), ...(state.away ? { away: PartSet.of(state.away) } : {}), ...(state.hiddenInstalled ? { hiddenInstalled: PartSet.of(state.hiddenInstalled) } : {}), active };
    out.set(step.key, kept);
    previous = { stage: step.stage, finish: gone.size ? new Set([...state.finish].filter(p => !gone.has(p))) : kept.finish, bench: state.bench, join: step.join, context: state.context };
  });
  return out;

  function stateOf(step: GuideStep, takenLater: () => ReadonlySet<string>): DraftState {
    const node = sm.nodes.get(step.join);
    const at = walkAt.get(step.join) ?? 0;
    const inPlace = new Set([...installed, ...fixtures(at)]);
    const there = (inst: Instance): string[] => [...(sm.present.get(`${step.join}|${inst.id}`) ?? [])].filter(p => inPlace.has(p));
    const own = (inst: Instance): string[] => [...inst.startParts, ...inst.baseParts];
    let state: DraftState;
    const sets = Object.entries(node?.join.sets ?? {}).filter(([k]) => sm.nodes.get(k)?.exists);
    const inUnit = node?.join.verb === 'actuate' || node?.join.verb === 'push' || statesUnit(node?.join);
    const smartOf = (played: Instance | null): Pick<StepState, 'smart'> => sets.length && step.kind === 'taught' && (played || !inUnit) ? { smart: Object.fromEntries(sets) } : {};
    if (node?.join.verb === 'state' && !node.join.base) {
      const kept = previous?.stage === step.stage ? previous.finish : inPlace;
      return { played: null, arrivals: [], finished: [], start: new Set(kept), finish: new Set(kept), plan: [], beats: [], bench: previous?.stage === step.stage ? previous.bench : false, ...smartOf(null) };
    }
    if (step.kind === 'taught') {
      const id = sm.copies.classes.get(step.join)?.[step.cls]?.[0];
      const found = node?.exists && id ? node.instances.find(i => i.id === id) ?? null : null;
      const prepared = !!node?.preparation?.some(p => p.instance === found?.id) || (!!found && !!node?.worked?.has(found.id)) || (statesUnit(node?.join) && sets.length > 0);
      const startOnly = node?.join.verb !== 'prepare' && !(node?.join.inputs?.length) && !!found?.startParts.length;
      const played = found && (playedArrivals(sm, step.join, found).length || startOnly || prepared || !!node?.context) ? found : null;
      const kept = previous?.stage === step.stage ? previous.finish : inPlace;
      if (!played) state = { played: null, arrivals: [], finished: [], start: new Set(kept), finish: new Set(kept), plan: [], beats: [], bench: previous?.stage === step.stage ? previous.bench : false };
      else {
        const bench = isBench(played);
        const arrivals = playedArrivals(sm, step.join, played);
        const before = previous?.stage === step.stage ? previous.finish : null;
        const seen = before ? arrivals.filter(a => a.kind === 'unit' && a.occ.every(p => before.has(p))).flatMap(a => a.occ) : [];
        const start = new Set([...(bench ? [] : there(played)), ...own(played), ...seen]);
        state = { played, arrivals, finished: [], start, finish: new Set([...start, ...arrivals.flatMap(a => a.occ)]), plan: [], beats: [], bench };
        const declares = prepared || node?.join.verb === 'inspect' || movesInUnit(node?.join.verb);
        const context = declares && step.cls === 0 ? node?.context : undefined;
        if (context) state.context = context;
        else if (continued(step) && previous?.context) state.context = previous.context;
      }
    } else {
      const all = node?.exists ? [...node.instances] : [];
      const bench = all.length > 0 && all.every(isBench);
      if (bench) {
        const represented = representedCopies(sm, step.join, all, takenLater());
        const hidden = new Set(represented.flatMap(r => r.copies.flat()));
        const start = new Set(all.flatMap(i => i.partsAfter).filter(p => !hidden.has(p)));
        state = { played: null, arrivals: [], finished: all, represented, start, finish: new Set(start), plan: [], beats: [], bench };
      } else {
        const represented = representedCopies(sm, step.join, all, takenLater());
        const hidden = new Set(represented.flatMap(r => r.copies.flat()));
        const start = new Set([...inPlace, ...all.flatMap(there), ...all.flatMap(i => i.partsAfter)].filter(p => !hidden.has(p)));
        state = { played: null, arrivals: [], finished: all, represented, start, finish: new Set(start), plan: [], beats: [], bench };
      }
    }
    return { ...state, ...smartOf(state.played) };
  }
}

export function representedCopies(sm: SampleModel, join: string, instances: readonly Instance[], takenLater: ReadonlySet<string> = new Set()): Represented[] {
  const out: Represented[] = [];
  const byId = new Map(instances.map(i => [i.id, i]));
  for (const cls of sm.copies.classes.get(join) ?? []) {
    const rep = byId.get(cls[0] ?? '');
    if (!rep) continue;
    const copies = cls.slice(1).map(id => byId.get(id)).filter((i): i is Instance => !!i && sm.copies.instances.has(instanceKey(join, i.id)));
    if (copies.length) out.push({ kind: 'grid', source: [...rep.partsAfter], copies: copies.map(i => [...i.partsAfter]), standsFor: copies.flatMap(i => i.partsAfter).filter(p => !takenLater.has(p)), of: rep.id });
    const windows = [...new Set(rep.arrivals.map(a => a.order))].filter(o => sm.copies.windows.has(windowKey(join, rep.id, o)));
    if (!windows.length) continue;
    const first = sm.copies.windows.get(windowKey(join, rep.id, windows[0] as number))?.of ?? '';
    const firstOrder = Number(first.split('|').pop());
    const source = rep.arrivals.filter(a => a.order === firstOrder).flatMap(a => a.occ);
    const seats: [string, string][] = [], each: string[][] = [];
    for (const order of windows) {
      const mapping = sm.copies.windows.get(windowKey(join, rep.id, order))?.mapping ?? new Map<string, string>();
      const parts = rep.arrivals.filter(a => a.order === order).flatMap(a => a.occ);
      if (parts.some(p => takenLater.has(p))) continue;
      each.push(parts);
      for (const p of source) { const q = mapping.get(p); if (q && parts.includes(q)) seats.push([p, q]); }
    }
    if (each.length) out.push({ kind: 'seats', source, copies: each, standsFor: each.flat(), seats, of: rep.id });
  }
  return out;
}

export function planBeats(graph: Graph, sm: SampleModel, steps: readonly GuideStep[], segmentOf?: SegmentOf, layoutOf?: (stepKey: string) => RunLayout | undefined): void {
  for (const step of steps) {
    const state = sm.states.get(step.key);
    if (!state) continue;
    state.plan = state.played ? beatsOf(playedOperations(sm, step.join, step.cls), teachingOf(graph, step.join), segmentOf, layoutOf?.(step.key)) : [];
    const shown = new Set(state.start);
    state.beats = state.plan.map(beat => {
      if (!beat.continues) for (const p of beat.workingSet) shown.add(p);
      return PartSet.of(shown);
    });
  }
}

export function playedOperations(sm: SampleModel, join: string, cls?: number): Operation[] {
  const classes = sm.copies?.classes.get(join);
  const taught = new Set((classes ?? []).filter((_, k) => cls === undefined || k === cls).map(c => c[0]).filter((x): x is string => !!x));
  return (sm.operations.get(join) ?? []).filter(op => !op.copy && (!classes || taught.has(op.instance)));
}

export interface CopyPattern {
  id: string; createdAtStepKey: string; copies: number; offset: Vec3; columns: number; rowOffset: Vec3; slot: number
  kind?:'context';clip?:string;buildCells?:import('../../core/scene-assets.ts').SceneCells; sourceTarget?:string; sources: Set<string>; standsFor: Set<string>; destinations?: { source: string; target: string }[]; name?: string
  layout?: CopyLayout
}
export interface CopyLayout { axes: [Vec3, Vec3]; steps: [number, number]; unit: Vec3; gap: number; parts: Box[]; authored?: CopyGrid }
const COPY_GAP_MM = 10;
const r1 = (x: number): number => Math.round(x * 10) / 10;

function copyPattern(model: GraphModel, sm: SampleModel, step: GuideStep, r: Represented, byStage: Map<string, Map<string, CopyPattern>>, bySet: Map<string, Map<string, CopyPattern>>, stageId: string, restFace: GizmoFace | undefined): CopyPattern {
  const copies = r.copies.length;
  const rotation = sm.frames.get(r.of)?.rotation;
  const extentOf = (boxes: readonly Box[]) => (i: number): number => boxes.length ? Math.max(...boxes.map(b => b.max[i] as number)) - Math.min(...boxes.map(b => b.min[i] as number)) : 0;
  const turned = (b: Box): Box => rotation ? transformedBox(b, rotation.matrix) : b;
  const extent = extentOf(r.source.map(p => sm.sample.seat(p)?.box).filter((b): b is NonNullable<typeof b> => !!b).map(turned));
  const gap = literalOf(presentationOf(model.graph, step.join).spacing) ?? COPY_GAP_MM;
  const along = (axis: Vec3): Vec3 => {
    const i = axis.findIndex(v => Math.abs(v) > 0.5), out: Vec3 = [0, 0, 0];
    out[i] = r1(Math.sign(axis[i] as number) * (extent(i) + gap));
    return out;
  };
  const [first, second] = gridAxes(sm.frames.get(r.of)?.kind === 'bench' ? restFace : undefined);
  const reference = r.source.flatMap(p => { const o = model.project.occ.get(p); return o ? [turned(o.local ? transformBox(o.world, o.local) : o.box)] : []; });
  const footprint = extentOf(reference);
  const extentAlong = (axis: Vec3): number => footprint(axis.findIndex(v => Math.abs(v) > 0.5));
  const [columnAxis, rowAxis] = r.kind === 'grid' && extentAlong(second) < extentAlong(first) - 1e-6 ? [second, first] : [first, second];
  let offset = along(columnAxis), rowOffset = along(rowAxis);
  let columns = r.kind === 'grid' ? Math.max(2, Math.ceil(Math.sqrt(1 + copies))) : 0;
  const stepAlong = (axis: Vec3): number => r1(extent(axis.findIndex(v => Math.abs(v) > 0.5)) + gap);
  const middle = [0, 1, 2].map(i => reference.length ? (Math.min(...reference.map(b => b.min[i] as number)) + Math.max(...reference.map(b => b.max[i] as number))) / 2 : 0) as Vec3;
  const layout: CopyLayout | undefined = r.kind === 'grid' ? {
    axes: [columnAxis, rowAxis], steps: [stepAlong(columnAxis), stepAlong(rowAxis)], unit: [footprint(0), footprint(1), footprint(2)], gap,
    parts: reference.map(b => ({ min: [0, 1, 2].map(i => (b.min[i] as number) - (middle[i] as number)) as Vec3, max: [0, 1, 2].map(i => (b.max[i] as number) - (middle[i] as number)) as Vec3 })),
  } : undefined;
  const authored = presentationOf(model.graph, step.join).layout;
  if (layout && authored) {
    layout.authored = authored;
    offset = [...authored.offset]; rowOffset = [...authored.rowOffset]; columns = authored.columns;
  }
  const byKey = byStage.get(stageId) ?? new Map<string, CopyPattern>();
  byStage.set(stageId, byKey);
  const shape = r.kind === 'grid' ? `${offset.join(',')}|${rowOffset.join(',')}|${columns}` : 'seats';
  const types = [...new Set(r.source.map(p => model.project.occ.get(p)?.geomId ?? model.project.occ.get(p)?.name ?? p))].sort().join('+');
  const groupKey = `${step.key}|${r.kind}|${copies}|${shape}|${types}`;
  let pattern = byKey.get(groupKey);
  if (!pattern) {
    const n = [...byKey.values()].filter(x => x.createdAtStepKey === step.key).length + 1;
    pattern = { id: narrationPatternId({kind:'repeat',join:step.join,ordinal:n}), createdAtStepKey: step.key, copies, offset, columns, rowOffset, slot: 1, sources: new Set(), standsFor: new Set(), ...(r.kind === 'seats' ? { destinations: [] } : {}), ...(layout ? { layout } : {}) };
    byKey.set(groupKey, pattern);
    const sets = bySet.get(step.key) ?? new Map<string, CopyPattern>();
    sets.set(pattern.id, pattern);
    bySet.set(step.key, sets);
  }
  const name = r.kind === 'grid' ? bodyName(sm, r.of, step.join, model.walk) : presentationOf(model.graph, step.join).labels?.[String(sm.nodes.get(step.join)?.instances.find(i => i.id === r.of)?.arrivals.find(a => r.source.includes(a.occ[0] ?? ''))?.input ?? -1)];
  if (name && !pattern.name) pattern.name = singularName(name);
  for (const p of r.source) pattern.sources.add(occurrenceTarget(p));
  for (const p of r.standsFor) if(sm.sample.occIds.has(p)) pattern.standsFor.add(occurrenceTarget(p));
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
  const offsets = Array.from({length: copies + 1}, (_, n) => grid.offset.map((v, i) => v * (grid.columns ? n % grid.columns : n) + numAt(grid.rowOffset, i) * (grid.columns ? Math.floor(n / grid.columns) : 0)) as Vec3);
  for (let a = 0; a < offsets.length; a++) for (let b = a + 1; b < offsets.length; b++) {
    if ([0,1,2].every(i => Math.abs(numAt(offsets.at(a) ?? [0,0,0], i) - numAt(offsets.at(b) ?? [0,0,0], i)) < numAt(layout.unit, i) - 1e-6)) return 'completed copy extents overlap';
  }
  return null;
}

export interface CopyGridChoice extends CopyGrid { rows: number; dist: number; overlapping: number; crossing: number; left: number; above: number }

type Point2 = [number, number];
function hull2(points: readonly Point2[]): Point2[] {
  const pts = [...points].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  if (pts.length < 3) return pts;
  const turn = (o: Point2, a: Point2, b: Point2): number => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const chain = (input: Point2[]): Point2[] => {
    const out: Point2[] = [];
    for (const q of input) {
      while (out.length >= 2 && turn(out[out.length - 2] as Point2, out[out.length - 1] as Point2, q) <= 1e-9) out.pop();
      out.push(q);
    }
    out.pop();
    return out;
  };
  return [...chain(pts), ...chain([...pts].reverse())];
}
function rowSpan(outline: readonly Point2[], y: number): Point2 | null {
  let lo = Infinity, hi = -Infinity;
  outline.forEach((a, k) => {
    const b = outline[(k + 1) % outline.length] as Point2;
    if ((a[1] - y) * (b[1] - y) > 0) return;
    const xs = Math.abs(b[1] - a[1]) < 1e-12 ? [a[0], b[0]] : [a[0] + (y - a[1]) / (b[1] - a[1]) * (b[0] - a[0])];
    for (const x of xs) { lo = Math.min(lo, x); hi = Math.max(hi, x); }
  });
  return lo <= hi ? [lo, hi] : null;
}
const SCREEN_EPS_MM = 0.5;
export const COPY_COVER_SHARE = 0.25;

export function copyGridStats(): { searches: number; hits: number; crossingChecks: number } {
  return { ...copyGridCounts };
}

export function copyGridFor(layout: CopyLayout, copies: number, q: readonly number[]): CopyGridChoice | null {
  if (copies < 1) return null;
  const key = JSON.stringify([layout.axes, layout.unit, layout.gap, layout.parts, copies, q]);
  let shape = copyShapes.get(key);
  if (shape === undefined) {
    if (copyShapes.size >= COPY_SHAPE_MEMO) copyShapes.clear();
    copyGridCounts.searches++;
    shape = chooseCopyShape(layout, copies, q);
    copyShapes.set(key, shape);
  } else {
    copyGridCounts.hits++;
  }
  if (!shape) return null;
  const { along, sc, sr, ...rest } = shape;
  const colAxis = layout.axes[along], rowAxis = layout.axes[along === 0 ? 1 : 0];
  const vector = (axis: Vec3, step: number): Vec3 => axis.map(v => r1(v * step) + 0) as Vec3;
  return { offset: vector(colAxis, sc * layout.steps[along]), rowOffset: vector(rowAxis, sr * layout.steps[along === 0 ? 1 : 0]), ...rest };
}

type CopyShape = Omit<CopyGridChoice, 'offset' | 'rowOffset'> & { along: 0 | 1; sc: number; sr: number };
const copyShapes = new Map<string, CopyShape | null>();
const copyGridCounts = { searches: 0, hits: 0, crossingChecks: 0 };
const COPY_SHAPE_MEMO = 512;

function chooseCopyShape(layout: CopyLayout, copies: number, q: readonly number[]): CopyShape | null {
  const total = copies + 1;
  const index = (axis: Vec3): number => axis.findIndex(v => Math.abs(v) > 0.5);
  const half = layout.unit.map(v => v / 2) as Vec3;
  const parts = layout.parts.length ? layout.parts.map(boxCorners) : [boxCorners({ min: half.map(v => -v) as Vec3, max: half })];
  const extent = fitExtent(parts.flat(), q);
  const { right, up } = viewBasis(q);
  const screen = (p: Vec3): Point2 => [dot(p, right), dot(p, up)];
  const outline = hull2(boxCorners({ min: half.map(v => -v) as Vec3, max: half }).map(screen));
  const pieces = parts.map(c => hull2(c.map(screen))).filter(h => h.length >= 3);
  if (!extent || outline.length < 3 || !pieces.length) return null;
  const rect = (h: readonly Point2[]): [number, number, number, number] => [Math.min(...h.map(p => p[0])), Math.max(...h.map(p => p[0])), Math.min(...h.map(p => p[1])), Math.max(...h.map(p => p[1]))];
  const rects = pieces.map(rect);
  const normals = outline.map((a, k) => { const b = outline[(k + 1) % outline.length] as Point2, n: Point2 = [b[1] - a[1], a[0] - b[0]], l = Math.hypot(...n) || 1; return [n[0] / l, n[1] / l] as Point2; });
  const widths = normals.map(n => { const s = outline.map(p => p[0] * n[0] + p[1] * n[1]); return Math.max(...s) - Math.min(...s); });
  const overlaps = (d: Point2): boolean => normals.every((n, k) => Math.abs(d[0] * n[0] + d[1] * n[1]) < (1 - COPY_COVER_SHARE) * (widths[k] as number));
  const crossesPiece = (unit: readonly Point2[], copy: readonly Point2[], d: Point2): boolean => {
    const ys = unit.map(p => p[1]), cs = copy.map(p => p[1] + d[1]);
    const lo = Math.max(Math.min(...ys), Math.min(...cs)), hi = Math.min(Math.max(...ys), Math.max(...cs));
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
      if (Math.min(u[3], c[3] + d[1]) - Math.max(u[2], c[2] + d[1]) <= SCREEN_EPS_MM || u[1] <= c[0] + d[0] + SCREEN_EPS_MM) return false;
      return crossesPiece(unit, copy, d);
    });
  });
  type Laid = CopyShape & { flat: Point2[] };
  const covers = new Map<number, Map<number, boolean>>();
  let leastCovering = Infinity;
  const laid: Laid[] = [];
  for (const along of [0, 1] as const) for (const sc of [1, -1]) for (const sr of [1, -1]) for (let columns = 1; columns <= total; columns++) {
    const colAxis = layout.axes[along], rowAxis = layout.axes[along === 0 ? 1 : 0];
    const ref = (axis: Vec3): number => (layout.unit[index(axis)] ?? 0) + layout.gap;
    const colStep = colAxis.map(v => v * sc * ref(colAxis)) as Vec3, rowStep = rowAxis.map(v => v * sr * ref(rowAxis)) as Vec3;
    const rows = Math.ceil(total / columns);
    const cells = Array.from({ length: total }, (_, p) => [p % columns, Math.floor(p / columns)] as const);
    const [cs, rs] = [screenShift(colStep, q), screenShift(rowStep, q)];
    const dist = translatedFitDistance(extent, cells.map(([c, r]) => [cs[0] * c + rs[0] * r, cs[1] * c + rs[1] * r, cs[2] * c + rs[2] * r] as Vec3));
    const [cf, rf] = [screen(colStep), screen(rowStep)];
    const flatAt = (c: number, r: number): Point2 => [cf[0] * c + rf[0] * r, cf[1] * c + rf[1] * r];
    const flat = cells.map(([c, r]) => flatAt(c, r));
    const covering: [number, number][] = [];
    const seen = covers.get(along * 4 + (sc > 0 ? 0 : 2) + (sr > 0 ? 0 : 1)) ?? new Map<number, boolean>();
    covers.set(along * 4 + (sc > 0 ? 0 : 2) + (sr > 0 ? 0 : 1), seen);
    for (let dc = 1 - columns; dc < columns; dc++) for (let dr = 1 - rows; dr < rows; dr++) {
      if (!dc && !dr) continue;
      const k = dc * 4096 + dr;
      let hit = seen.get(k);
      if (hit === undefined) { hit = overlaps(flatAt(dc, dr)); seen.set(k, hit); }
      if (hit) covering.push([dc, dr]);
    }
    let overlapping = 0, above = 0;
    if (covering.length) for (let p = 1; p < total && overlapping <= leastCovering; p++) {
      const c = p % columns, r = Math.floor(p / columns);
      if (covering.some(([dc, dr]) => { const c2 = c - dc, r2 = r - dr; return c2 >= 0 && c2 < columns && r2 >= 0 && r2 * columns + c2 < total; })) overlapping++;
    }
    leastCovering = Math.min(leastCovering, overlapping);
    for (let p = 1; p < total; p++) if ((flat[p] as Point2)[1] > SCREEN_EPS_MM) above++;
    laid.push({ along, sc, sr, columns, rows, dist, overlapping, crossing: 0, left: 0, above, flat });
  }
  if (!laid.length) return null;
  const clearOf = Math.min(...laid.map(c => c.overlapping)), clear = laid.filter(c => c.overlapping === clearOf);
  const largest = Math.min(...clear.map(c => c.dist));
  let kept = clear.filter(c => c.dist <= largest * (1 + COPY_SIDE_SLACK)), fewest = Infinity;
  for (const c of [...kept].sort((a, b) => a.dist - b.dist)) {
    let n = 0;
    for (let p = 1; p < c.flat.length && n <= fewest; p++) { copyGridCounts.crossingChecks++; if (crosses(c.flat[p] as Point2)) n++; }
    c.crossing = n;
    fewest = Math.min(fewest, n);
  }
  kept = kept.filter(c => c.crossing === fewest);
  for (const c of kept) c.left = c.flat.filter((d, p) => p > 0 && d[0] < -SCREEN_EPS_MM).length;
  const leftOf = Math.min(...kept.map(c => c.left));
  kept = kept.filter(c => c.left === leftOf);
  const best = Math.min(...kept.map(c => c.dist));
  const pool = kept.filter(c => c.dist <= best * (1 + COPY_FIT_TIE));
  pool.sort((a, b) => a.above - b.above || (Math.abs(a.dist - b.dist) <= 1e-9 * best ? 0 : a.dist - b.dist));
  const chosen = pool[0];
  if (!chosen) return null;
  const { flat: _flat, ...shape } = chosen;
  return shape;
}

function gridAxes(face: GizmoFace | undefined): [Vec3, Vec3] {
  const u = groundUp(face ?? 'BOTTOM'), up: Vec3 = [u[0], -u[2], u[1]];
  const turn = (v: Vec3): Vec3 => {
    if (up[2] > 0.5) return v;
    if (up[2] < -0.5) return [v[0], -v[1], -v[2]];
    const k: Vec3 = [-up[1], up[0], 0], c = cross(k, v), kv = dot(k, v);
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
  const join = rid.split('#')[0] ?? rid;
  return sm.nodes.get(join)?.join.name;
}

export type SceneMember =
  | {kind:'occurrence';target:string;source:string;role:'build'|'narration'}
  | {kind:'copy';target:string;role:'narration';source:string;pattern?:CopyPattern}
  | {kind:'smart';target:string;role:'build'|'narration';join:string}
  | {kind:'generated';target:string;role:'narration';join:string};
export interface SceneState {
  entry:ReadonlyMap<string,SceneMember>;
  before:ReadonlyMap<string,SceneMember>;
  start:ReadonlyMap<string,SceneMember>;
  finish:ReadonlyMap<string,SceneMember>;
  represents:ReadonlyMap<string,readonly string[]>;
}
export interface SmartRecord {role?:'narration';buildCells?:import('../../core/scene-assets.ts').SceneCells;id:string;kind:string;descriptor:string;initialState:string;stepStates:Record<string,string>}
export interface GuideScenes {
  states:Map<SampleModel,Map<string,SceneState>>;
  patterns:Map<string,Map<string,CopyPattern>>;
  sets:Map<string,Map<string,CopyPattern>>;
  smart:Map<string,SmartRecord[]>;
  initials:Map<string,Map<string,string>>;
  members:Map<string,SceneMember>;
}
const scenesMemo=new WeakMap<GraphModel,GuideScenes>();
export function guideScenes(model:GraphModel):GuideScenes{
  const known=scenesMemo.get(model);if(known)return known;
  const out:GuideScenes={states:new Map(),patterns:new Map(),sets:new Map(),smart:new Map(),initials:new Map(),members:new Map()};
  const samples=model.samples.filter(sm=>sm.sample.stored),byId=new Map(model.graph.joins.map(j=>[j.id,j]));
  const faces=groundFacesOf(model);
  const stageKeys=new Map<string,string>();let chapter:string|null=null,head='';
  for(const step of model.steps){if(chapter!==step.stage){chapter=step.stage;head=step.key;}stageKeys.set(step.key,head);}
  const occurrence=(id:string):SceneMember=>{
    const target=occurrenceTarget(id),known=out.members.get(target);if(known)return known;
    const member:SceneMember=isStandIn(id)?{kind:'copy',role:'narration',target,source:occurrenceTarget(realOf(id))}
      :{kind:'occurrence',target,source:id,role:model.project.occ.get(id)?.narration?'narration':'build'};
    out.members.set(target,member);return member;
  };
  const members=(ids:Iterable<string>,extras:ReadonlyMap<string,SceneMember>)=>new Map([...ids].map(id=>{const member=occurrence(id);return [member.target,member] as const;}).concat([...extras]));
  const benchSmart:{sm:SampleModel;step:string;targets:ReadonlyMap<string,SceneMember>;extras:Map<string,SceneMember>;initial:Map<string,SceneMember>}[]=[];
  for(const sm of samples){
    const states=new Map<string,SceneState>();out.states.set(sm,states);
    const smartOn=new Map<string,SceneMember>();
    const carried=new Map<string,Map<string,SceneMember>>();
    let previous:SceneState|null=null,stage:string|null=null,previousUnits:string[]=[];
    for(const node of sm.nodes.values())if(node.join.verb==='tool')for(const inst of node.instances)for(const arrival of inst.arrivals)for(const id of arrival.occ)occurrence(id);
    for(const step of model.steps){
      const state=sm.states.get(step.key);if(!state)continue;
      const stageKey=stageKeys.get(step.key)??step.key;
      const first=stage!==stageKey;stage=stageKey;
      const extras=new Map<string,SceneMember>(),initial=new Map<string,SceneMember>();
      const units=state.played||state.finished.length?[...(state.played?[state.played]:[]),...state.finished].map(i=>i.id):state.bench&&!first?previousUnits:[];
      previousUnits=units;
      if(first)for(const join of model.graph.joins){
        if(join.verb!=='smart'||!join.initialVisible||join.chapter!==step.stage||!sm.nodes.get(join.id)?.exists)continue;
        const descriptor=smartDescriptor(model.project,join.descriptor??''),target=smartTarget(String(descriptor?.kind??'smart'),join.id);
        const member:SceneMember={kind:'smart',target,join:join.id,role:descriptor?.role==='narration'?'narration':'build'};
        smartOn.set(target,member);out.members.set(target,member);
        for(const unit of units)carried.set(unit,(carried.get(unit)??new Map<string,SceneMember>()).set(target,member));
      }
      const onBench=new Map<string,SceneMember>();
      if(!state.bench)for(const [target,member]of smartOn){extras.set(target,member);if(first)initial.set(target,member);}
      else for(const id of units)for(const [target,member]of carried.get(id)??[])onBench.set(target,member);
      for(const id of Object.keys(state.smart??{})){
        const join=byId.get(id),descriptor=smartDescriptor(model.project,join?.descriptor??'');
        const target=smartTarget(String(descriptor?.kind??'smart'),id);
        const member:SceneMember={kind:'smart',target,join:id,role:descriptor?.role==='narration'?'narration':'build'};
        smartOn.set(target,member);out.members.set(target,member);
        for(const unit of units)carried.set(unit,(carried.get(unit)??new Map<string,SceneMember>()).set(target,member));
        if(!state.bench)extras.set(target,member);else if(units.length)onBench.set(target,member);
      }
      for(const [target,member]of onBench){extras.set(target,member);if(first)initial.set(target,member);}
      if(onBench.size)benchSmart.push({sm,step:step.key,targets:onBench,extras,initial});
      const represents=new Map<string,string[]>();
      for(const represented of state.represented??[]){
        const pattern=copyPattern(model,sm,step,represented,out.patterns,out.sets,stageKey,faces.get(step.join));
        const target=narrationDuplicateTarget(pattern.id),member:SceneMember={kind:'copy',target,role:'narration',source:`set|${pattern.id}`,pattern};
        extras.set(target,member);out.members.set(target,member);
        represents.set(target,[...(represents.get(target)??[]),...represented.standsFor]);
      }
      const contextCells=byId.get(step.join)?.context?.buildCells;
      for(const p of state.context?.participants??[]){
        let member:SceneMember;
        if(p.kind==='generated')member={kind:'generated',target:p.target,role:'narration',join:step.join};
        else if(p.kind==='smart')member={kind:'smart',target:p.target,role:'narration',join:p.source};
        else{
          const byKey=out.patterns.get(stageKey)??new Map<string,CopyPattern>();out.patterns.set(stageKey,byKey);
          let pattern=byKey.get(p.id);
          if(!pattern){pattern={id:p.id,kind:'context',createdAtStepKey:step.key,copies:1,offset:p.offset,columns:0,rowOffset:[0,0,0],slot:1,sources:new Set(),standsFor:new Set(),...(contextCells?{buildCells:contextCells}:{}),...(p.clip?{clip:p.clip}:{})};byKey.set(p.id,pattern);}
          p.sources.forEach(s=>pattern.sources.add(occurrenceTarget(s)));
          const sets=out.sets.get(step.key)??new Map<string,CopyPattern>();out.sets.set(step.key,sets);sets.set(p.id,pattern);
          member={kind:'copy',target:p.target,role:'narration',source:`set|${p.id}`,pattern};
        }
        extras.set(p.target,member);out.members.set(p.target,member);
        if(first&&p.kind!=='occurrence')initial.set(p.target,member);
      }
      const prior=previous;
      const scene:SceneState={get entry(){return members(first?state.start:[],initial);},get before(){return first?scene.entry:prior?.finish??new Map();},get start(){return members(state.start,extras);},get finish(){return members(state.finish,extras);},represents};
      states.set(step.key,scene);previous=scene;
    }
  }
  const benchByStep=new Map<string,typeof benchSmart>();
  for(const entry of benchSmart)benchByStep.set(entry.step,[...(benchByStep.get(entry.step)??[]),entry]);
  for(const [key,entries]of benchByStep){
    const showing=samples.filter(sm=>sm.states.get(key)?.active||entries.some(e=>e.sm===sm));
    for(const target of new Set(entries.flatMap(e=>[...e.targets.keys()]))){
      const join=entries.flatMap(e=>[...e.targets.values()]).find(m=>m.target===target);
      const smartJoin=join?.kind==='smart'?join.join:'';
      const agree=showing.every(sm=>!sm.nodes.get(smartJoin)?.exists||entries.some(e=>e.sm===sm&&e.targets.has(target)));
      if(!agree)for(const e of entries){e.extras.delete(target);e.initial.delete(target);}
    }
  }
  const current=new Map(model.graph.joins.filter(j=>j.verb==='smart').map(j=>[j.id,j.initial??'']));
  const records=new Map<string,Map<string,SmartRecord>>();
  for(const step of model.steps){
    const stageKey=stageKeys.get(step.key)??step.key;
    if(!records.has(stageKey))out.initials.set(stageKey,new Map(current));
    const stage=records.get(stageKey)??new Map<string,SmartRecord>();records.set(stageKey,stage);
    if(step.kind!=='taught'||step.cls||!samples.some(sm=>sm.states.get(step.key)?.active))continue;
    const contextCells=byId.get(step.join)?.context?.buildCells;
    for(const p of samples.flatMap(sm=>sm.states.get(step.key)?.context?.participants??[])){
      if(p.kind!=='smart'||stage.has(p.id))continue;
      const source=byId.get(p.source);stage.set(p.id,{id:p.id,kind:p.target.slice(0,p.target.indexOf('|')),descriptor:p.descriptor,role:'narration',...(contextCells?{buildCells:contextCells}:{}),initialState:current.get(p.source)??source?.initial??'',stepStates:{}});
    }
    const admitted=new Set(samples.flatMap(sm=>Object.keys(sm.states.get(step.key)?.smart??{})));
    for(const [id,to]of Object.entries(byId.get(step.join)?.sets??{})){
      const join=byId.get(id);if(join?.verb!=='smart'||!admitted.has(id))continue;
      let record=stage.get(id);if(!record){record={id,kind:String(smartDescriptor(model.project,join.descriptor??'')?.kind??'smart'),descriptor:join.descriptor??'',initialState:current.get(id)??'',stepStates:{}};stage.set(id,record);}
      record.stepStates[step.key]=to;current.set(id,to);
    }
  }
  for(const [stage,recordsOfStage]of records)out.smart.set(stage,[...recordsOfStage.values()]);
  scenesMemo.set(model,out);return out;
}

export function stepAdmission(model:GraphModel):Map<string,Set<string>>{
  const out=new Map<string,Set<string>>(),samples=model.samples.filter(sm=>sm.sample.stored);
  const admit=(step:string,sm:SampleModel):void=>{let at=out.get(step);if(!at)out.set(step,at=new Set());at.add(sm.sample.key);};
  for(const sm of samples)for(const step of model.steps)if(sm.states.get(step.key)?.active)admit(step.key,sm);
  for(const patterns of guideScenes(model).patterns.values())for(const pt of patterns.values())for(const sm of samples){
    if(cellsSelected(pt.buildCells,sm.sample.params)&&[...pt.sources].some(k=>sampleHasOccurrence(sm.sample,k.slice('occ|'.length))))admit(pt.createdAtStepKey,sm);
  }
  return out;
}

export function narrationCopyRecord(pt:CopyPattern):Record<string,unknown>{
  return {id:pt.id,sourceTarget:pt.sourceTarget??`set|${pt.id}`,createdAtStepKey:pt.createdAtStepKey,copies:pt.copies,offset:pt.offset,
    ...(pt.kind==='context'?{kind:pt.kind,...(pt.buildCells?{buildCells:pt.buildCells}:{}),...(pt.clip?{clip:pt.clip}:{})}:!pt.sourceTarget?(pt.destinations?{destinations:pt.destinations}:{columns:pt.columns,rowOffset:pt.rowOffset,slot:pt.slot}):{}),
    ...(pt.standsFor.size?{standsFor:[...pt.standsFor].sort()}:{}),
  };
}
