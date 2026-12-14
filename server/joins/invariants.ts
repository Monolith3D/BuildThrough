import type { Graph, Problem } from './model.ts';
import type { GraphModel, SampleModel } from './resolve.ts';
import type { GuideStep, StepState } from './guide.ts';
import { playedArrivals, playedOperations, stepAdmission } from './guide.ts';
import { instanceKey, windowKey } from './repeat.ts';
import { readReceipts } from './audit.ts';
import { isStandIn, toolOf } from './tools.ts';
import { bodiesOf } from './project.ts';
import { benchInspection, isRest, restJoinOf } from './model.ts';
import type { Operation } from './operations.ts';
import type { Vec3 } from './vec.ts';
import { looseFastener } from './fastener.ts';

export type Invariant = 1 | 2 | 3 | 4 | 5 | 6;
export interface Violation { invariant: Invariant; code: string; message: string; join?: string | undefined; sample?: string | undefined; part?: string | undefined; step?: string | undefined }
export interface InvariantReport {
  ok: boolean
  format: 'monolith-join-invariants-v1'
  rev: number
  invariants: Record<Invariant, { ok: boolean; violations: number; information: number }>
  violations: Violation[]
  information: Violation[]
}
interface InvariantOptions {
  history?: string | undefined
  storedSha?: string | null | undefined
}

const mechanism = (sm: SampleModel, op: Operation): boolean => op.kind === 'actuate' && !!sm.nodes.get(op.join)?.join.parts?.length;

function addResults(sm: SampleModel, id: string, members: Map<string, string[]>): void {
  if (sm.nodes.get(id)?.lifetime === 'step') return;
  for (const inst of sm.nodes.get(id)?.instances ?? []) members.set(inst.id, [...inst.partsAfter]);
}

function unitsBefore(sm: SampleModel, walk: readonly string[]): Map<string, Map<string, string[]>> {
  const out = new Map<string, Map<string, string[]>>();
  const members = new Map<string, string[]>();
  for (const id of walk) {
    const units = new Map<string, string[]>();
    for (const parts of members.values()) for (const p of parts) units.set(p, parts);
    out.set(id, units);
    addResults(sm, id, members);
  }
  return out;
}

export function resultPatternsAt(model: GraphModel, sm: SampleModel, join: string, key: string): { parts: readonly string[]; offsets: ReadonlyMap<string, Vec3> | null }[] {
  const walk = model.walk.slice(0, model.walk.indexOf(join) + 1);
  const members = new Map<string, string[]>();
  for (const id of walk) addResults(sm, id, members);
  const step = model.steps?.find(st => st.join === join && (st.key === key || (key.startsWith(st.key + '_b') && /^\d+$/.test(key.slice(st.key.length + 2)))));
  const state = step && sm.states.get(step.key);
  const offsets = new Map(sm.posesAfter?.get(join));
  if (state?.played && step) {
    const before = sm.posesBefore.get(join);
    for (const p of state.played.partsAfter) offsets.set(p, before?.get(p) ?? sm.initialPose(p));
    const beat = key === step.key ? 0 : Number(key.slice(step.key.length + 2)) - 1;
    const arrived = new Set([...state.played.baseParts, ...state.played.startParts]);
    for (const b of state.plan.slice(0, beat + 1)) for (const move of b.moves) for (const op of move.ops) {
      const phase = op.phases[move.phase];
      if (!phase) continue;
      for (const p of op.movers) {
        offsets.set(p, phase.to.offset);
        if (move.phase === op.phases.length - 1) arrived.add(p);
      }
    }
    if (sm.nodes.get(join)?.lifetime !== 'step') members.set(state.played.id, state.played.partsAfter.filter(p => arrived.has(p)));
  }
  const moving = new Set(walk.flatMap(id => [
    ...(sm.operations.get(id) ?? []).filter(op => mechanism(sm, op) || looseFastener(op.fastenerState)
      || op.kind === 'unscrew' || op.kind === 'retighten' || op.kind === 'push').flatMap(op => op.movers),
    ...(sm.nodes.get(id)?.instances ?? []).flatMap(inst => inst.arrivals.filter(a => a.held || a.short !== undefined).flatMap(a => a.occ)),
  ]));
  return [...members.values()].flatMap(parts => bodiesOf(sm.sample, parts)).map(parts => ({ parts, offsets: parts.some(p => moving.has(p)) ? offsets : null }));
}

export function modelInvariants(model: GraphModel): Pick<InvariantReport, 'violations' | 'information'> {
  const violations: Violation[] = [], information: Violation[] = [];
  const v = (x: Violation): void => { violations.push(x); };
  const name = (p: string): string => model.project.occ.get(p)?.name ?? p;
  const walkAt = new Map(model.walk.map((id, i) => [id, i]));
  const stored = model.samples.filter(sm => sm.sample.stored);
  const admission = stepAdmission(model);
  const arriving = new Map<string, boolean>();
  const arrivesSomewhere = (id: string): boolean => {
    let yes = arriving.get(id);
    if (yes === undefined) arriving.set(id, yes = stored.some(sm => (sm.nodes.get(id)?.instances ?? []).some(i => i.arrivals.length)));
    return yes;
  };

  for (const sm of model.samples) for (const p of sm.problems) {
    if (p.code === 'TRAY_RESULT') v({ invariant: 2, code: p.code, join: p.join, sample: sm.sample.label, message: p.message, ...(p.subject ? { part: p.subject } : {}) });
    if (p.code === 'JOINED_TWICE') v({ invariant: 3, code: p.code, join: p.join, sample: sm.sample.label, message: p.message });
  }

  const rest = restJoinOf(model.graph);
  for (const sm of stored) {
    const sample = sm.sample.label;
    const units = unitsBefore(sm, model.walk);
    const shownEver = new Set<string>();
    const stepsOf = new Map<string, GuideStep[]>();
    for (const step of model.steps) stepsOf.set(step.join, [...(stepsOf.get(step.join) ?? []), step]);
    const played = new Map<string, number>();
    const installed = new Set<string>();
    const fixtures = (upTo: number): string[] => model.walk.slice(0, upTo + 1).filter(id => { const verb = sm.nodes.get(id)?.join.verb; return verb === 'given' || verb === 'reference'; }).flatMap(id => (sm.nodes.get(id)?.instances ?? []).flatMap(i => i.startParts).filter(p=>sm.sample.occIds.has(p)));
    const benchOf = (inst: { id: string }): boolean => sm.frames.get(inst.id)?.kind === 'bench';
    let previousScene:{stage:string;finish:ReadonlySet<string>;sceneNamed:ReadonlySet<string>}|undefined;
    for (const step of model.steps) {
      const state = sm.states.get(step.key);
      if (!state) { v({ invariant: 2, code: 'STEP_MISSING', join: step.join, sample, step: step.key, message: `${step.key} has no state at ${sample}` }); continue; }
      const displayed = !!admission.get(step.key)?.has(sm.sample.key);
      const shows = (x: Violation): void => { if (displayed) v(x); };
      const at = walkAt.get(step.join) ?? 0;
      const before = units.get(step.join) ?? new Map<string, string[]>();
      for (const p of [...state.start, ...state.finish, ...(state.represented ?? []).flatMap(r => r.copies.flat())]) shownEver.add(p);
      const inspected = benchInspection(sm.nodes.get(step.join)?.join) ? new Set(sm.nodes.get(step.join)?.instances.flatMap(i => i.startParts) ?? []) : null;
      const unitMembers=new Set(sm.nodes.get(step.join)?.instances.flatMap(i=>i.partsAfter)??[]),sceneNamed=new Set<string>();
      const carriesScene=!state.played&&!state.finished.length&&previousScene?.stage===step.stage;
      for (const p of new Set([...state.start, ...state.finish])) {
        const carried=carriesScene&&previousScene?.sceneNamed.has(p)&&previousScene.finish.has(p)&&state.start.has(p)&&state.finish.has(p);
        if(unitMembers.has(p)||inspected?.has(p)||carried){sceneNamed.add(p);continue;}
        if (isStandIn(p) && (walkAt.get(toolOf(p) ?? '') ?? Infinity) <= at) continue;
        const owner = sm.owner.get(p);
        if (!owner || (walkAt.get(owner.join) ?? Infinity) > at) shows({ invariant: 1, code: 'SHOWN_BEFORE_NAMED', join: step.join, sample, step: step.key, part: p, message: `${step.key} shows ${name(p)} (${p}), which ${owner ? `${owner.join}, later in the walk,` : 'no join'} names` });
      }
      const grows = new Set(state.played ? state.played.partsAfter : []);
      const awayNow = new Set([...(state.away ?? []), ...(state.represented ?? []).flatMap(r => r.copies.flat())]);
      for (const [label, shown] of [['start', state.start], ['finish', state.finish]] as const) {
        const seen = new Set<string>();
        for (const p of shown) {
          const unit = before.get(p);
          const key = unit?.[0];
          if (!unit || key === undefined || seen.has(key)) continue;
          seen.add(key);
          const missing = unit.filter(q => !shown.has(q) && !awayNow.has(q) && !(label === 'finish' && step.kind === 'copies'));
          const inChain = benchInspection(sm.nodes.get(step.join)?.join) ? `. To work on that unit as one of its joins left it, move ${step.join} after that join: it then shows the whole unit` : '';
          if (missing.length && !(state.played && unit.every(q => grows.has(q)) && label === 'finish' && missing.every(q => !grows.has(q)))) shows({ invariant: 2, code: 'UNIT_SPLIT', join: step.join, sample, step: step.key, part: missing[0], message: `${step.key} shows part of a unit at its ${label}: ${name(p)} without ${missing.slice(0, 3).map(name).join(', ')}${missing.length > 3 ? ` and ${missing.length - 3} more` : ''}${inChain}` });
        }
      }
      if (state.played) {
        played.set(`${step.join}|${state.played.id}`, (played.get(`${step.join}|${state.played.id}`) ?? 0) + 1);
        const windows = new Map<string, string[]>();
        for (const op of playedOperations(sm, step.join, step.cls)) {
          if (op.kind === 'unscrew' || op.kind === 'retighten') continue;
          if (op.kind === 'leave') continue;
          if (op.kind === 'push') {
            const moved = new Set(op.movers);
            const cut = model.walk.slice(0, at).flatMap(id => sm.nodes.get(id)?.instances.flatMap(i => i.arrivals) ?? []).filter(a => a.short && a.occ.some(p => moved.has(p))).flatMap(a => a.occ.filter(p => !moved.has(p) && (before.get(op.movers[0] ?? '') ?? []).includes(p)));
            if (cut.length) shows({ invariant: 2, code: 'PART_MOVED_ALONE', join: step.join, sample, step: step.key, part: op.movers[0], message: `${step.key} pushes part of what went in short home without ${cut.slice(0, 3).map(name).join(', ')}` });
            continue;
          }
          if (mechanism(sm, op)) continue;
          const w = `${op.instance}|${op.input}|${op.order}|${op.sub}`;
          windows.set(w, [...(windows.get(w) ?? []), ...op.movers]);
        }
        for (const movers of windows.values()) {
          const op = { movers };
          const inUnits = op.movers.filter(p => before.has(p));
          const whole = new Set(inUnits.flatMap(p => before.get(p) ?? []));
          if (inUnits.length && (inUnits.length !== op.movers.length || [...whole].some(p => !op.movers.includes(p)))) shows({ invariant: 2, code: 'PART_MOVED_ALONE', join: step.join, sample, step: step.key, part: op.movers[0], message: `${step.key} moves ${op.movers.length} parts that are not whole units: ${op.movers.slice(0, 3).map(name).join(', ')}` });
        }
      }
      const node = sm.nodes.get(step.join);
      const instances = node?.exists ? node.instances : [];
      const rep = node?.exists ? instances.find(i => i.id === sm.copies.classes.get(step.join)?.[step.cls]?.[0]) : undefined;
      const benchStep = step.kind === 'taught' ? !!rep && benchOf(rep) : instances.length > 0 && instances.every(benchOf);
      for (const fixture of fixtures(at)) installed.add(fixture);
      const dueAt = (b: number): string[] => state.plan.slice(0, b + 1).flatMap((beat, k) => [
        ...(beat.continues ? [] : beat.workingSet),
        ...(k < b ? beat.moves.flatMap(m => m.ops.filter(op => op.kind !== 'actuate').flatMap(op => op.movers)) : []),
      ]);
      const away = state.away ?? new Set<string>();
      const own = rep && step.kind === 'taught' ? [...rep.startParts, ...rep.baseParts].filter(p => !away.has(p)) : [];
      const playedRep = rep && step.kind === 'taught' ? playedArrivals(sm, step.join, rep) : [];
      const arriving = playedRep.flatMap(a => a.occ);
      const represented = new Set((state.represented ?? []).flatMap(r => r.copies.flat()));
      const owed = new Set<string>();
      if (step.kind === 'copies') {
        const at = model.steps.indexOf(step);
        const takenLater = new Set(model.steps.slice(at + 1).filter(st => st.stage === step.stage).flatMap(st => { const s = sm.states.get(st.key); return s?.played && st.kind === 'taught' ? playedArrivals(sm, st.join, s.played).flatMap(a => a.occ) : []; }));
        for (const inst of instances) {
          if (sm.copies.instances.has(instanceKey(step.join, inst.id))) { for (const p of inst.partsAfter) owed.add(p); continue; }
          for (const order of new Set(inst.arrivals.map(a => a.order))) {
            if (!sm.copies.windows.has(windowKey(step.join, inst.id, order))) continue;
            const parts = inst.arrivals.filter(a => a.order === order).flatMap(a => a.occ);
            if (!parts.some(p => takenLater.has(p))) for (const p of parts) owed.add(p);
          }
        }
        const unrepresented = [...owed].filter(p => !represented.has(p));
        if (unrepresented.length) shows({ invariant: 6, code: 'COPY_NOT_REPRESENTED', join: step.join, sample, step: step.key, part: unrepresented[0], message: `${step.key} leaves ${unrepresented.slice(0, 3).map(name).join(', ')} without a render-only copy standing for ${unrepresented.length === 1 ? 'it' : 'them'}` });
      }
      const report = (code: string, label: string, hidden: string[], why: string): boolean => {
        if (!hidden.length) return false;
        shows({ invariant: 6, code, join: step.join, sample, step: step.key, part: hidden[0], message: `${step.key} hides ${hidden.slice(0, 3).map(name).join(', ')} at its ${label}: ${why}` });
        return true;
      };
      if (benchStep && step.kind === 'taught' && rep) {
        const expectedFinish = new Set([...own, ...arriving]);
        for (const p of arriving) installed.delete(p);
        const extra = [...new Set([...state.finish, ...state.beats.flatMap(b => [...b])])].filter(p => !expectedFinish.has(p));
        const ownParts = new Set(own), unitArrivals = new Set(playedRep.flatMap(a => a.kind === 'unit' ? a.occ : []));
        const extraStart = [...state.start].filter(p => !ownParts.has(p) && !unitArrivals.has(p));
        if (extra.length || extraStart.length) shows({ invariant: 6, code: 'BENCH_EXTRA_UNIT', join: step.join, sample, step: step.key, part: extra[0] ?? extraStart[0], message: `${step.key} is bench work and shows ${[...extra, ...extraStart].slice(0, 3).map(name).join(', ')}, which is neither the unit it works on nor what arrives into it` });
        const why = 'bench work shows all of the unit it works on and what has arrived into it';
        const boundaries: [string, ReadonlySet<string>, string[]][] = [['start', state.start, own], ...state.beats.map((b, k): [string, ReadonlySet<string>, string[]] => [`beat ${k + 1}`, b, [...own, ...dueAt(k)]]), ['finish', state.finish, [...expectedFinish]]];
        for (const [label, shown, required] of boundaries) if (report('BENCH_SUBJECT_HIDDEN', label, [...new Set(required)].filter(p => !shown.has(p)), why)) break;
      } else if (benchStep) {
        const all = new Set(instances.flatMap(i => i.partsAfter));
        for (const p of all) installed.delete(p);
        const copies = new Set([...all].filter(p => !represented.has(p)));
        const extra = [...state.finish, ...state.start].filter(p => !copies.has(p)), hidden = [...copies].filter(p => !state.finish.has(p));
        if (extra.length) shows({ invariant: 6, code: 'BENCH_EXTRA_UNIT', join: step.join, sample, step: step.key, part: extra[0], message: `${step.key} shows its finished copies on the bench, and ${extra.slice(0, 3).map(name).join(', ')} besides` });
        report('BENCH_SUBJECT_HIDDEN', 'finish', hidden, 'a bench copies step shows all of its taught units finished');
      } else {
        const done = step.kind === 'copies' ? instances.flatMap(i => i.partsAfter) : [];
        const standIn = new Set([...represented, ...owed]);
        const requiredAt = (due: string[]): string[] => { const now = new Set(due); return [...new Set([...[...installed].filter(p => (now.has(p) || !arriving.includes(p)) && !away.has(p) && !standIn.has(p)), ...own, ...due])]; };
        const why = `in place everything installed so far stays, with the unit worked on and what has arrived${step.kind === 'copies' ? ', and the copies show once done (render-only copies standing for them)' : ''}`;
        const boundaries: [string, ReadonlySet<string>, string[]][] = [['start', state.start, requiredAt([])], ...state.beats.map((b, k): [string, ReadonlySet<string>, string[]] => [`beat ${k + 1}`, b, requiredAt(dueAt(k))]), ['finish', state.finish, [...new Set([...installed, ...own, ...done, ...arriving])].filter(p => !away.has(p) && !standIn.has(p))]];
        for (const [label, shown, required] of boundaries) if (report('INSTALLED_HIDDEN', label, required.filter(p => !shown.has(p)), why)) break;
        const real = [...new Set([state.start, ...state.beats, state.finish].flatMap(shown => [...shown]))].filter(p => standIn.has(p) || away.has(p));
        if (real.length) shows({ invariant: 6, code: 'COPY_SHOWN_IN_PLACE', join: step.join, sample, step: step.key, part: real[0], message: `${step.key} shows ${real.slice(0, 3).map(name).join(', ')} where ${real.length === 1 ? 'it lies' : 'they lie'}, and a render-only copy stands for ${real.length === 1 ? 'it' : 'them'}: copies show as render-only copies only` });
        for (const p of [...done, ...own, ...arriving]) if(sm.sample.occIds.has(p))installed.add(p);
        for (const a of playedRep) if (a.kind === 'leave') for (const p of a.occ) installed.delete(p);
      }
      previousScene={stage:step.stage,finish:state.finish,sceneNamed};
    }
    for (const id of model.walk) {
      const node = sm.nodes.get(id);
      if (!node?.exists || node.join.verb === 'given' || node.join.verb === 'reference') continue;
      if (!node.instances.some(i => i.arrivals.length || i.startParts.length)) continue;
      if (node.join.verb === 'join' && !node.instances.some(i => i.arrivals.length) && !node.preparation?.length && !node.worked?.size && arrivesSomewhere(id)) continue;
      const classes = sm.copies.classes.get(id) ?? [];
      const steps = stepsOf.get(id) ?? [];
      if (classes.length > 1) information.push({ invariant: 2, code: 'SEVERAL_CLASSES', join: id, sample, message: `${id} has ${classes.length} kinds of instance at ${sample}: each is taught on its own, distinct joins would teach them more plainly` });
      classes.forEach((cls, k) => {
        const step = steps.find(st => st.kind === 'taught' && st.cls === k);
        const state: StepState | undefined = step ? sm.states.get(step.key) : undefined;
        if (!step || state?.played?.id !== cls[0]) v({ invariant: 2, code: 'STEP_MISSING', join: id, sample, message: `${id}: the first of its ${k ? `class ${k + 1}` : 'instances'} (${cls[0]}) is not taught by a step of its own` });
        if ((played.get(`${id}|${cls[0]}`) ?? 0) > 1) v({ invariant: 2, code: 'STEP_MISSING', join: id, sample, message: `${id}: ${cls[0]} is taught ${played.get(`${id}|${cls[0]}`)} times` });
      });
      const copiesStep = steps.find(st => st.kind === 'copies');
      const finished = new Set((copiesStep ? sm.states.get(copiesStep.key)?.finished ?? [] : []).map(i => i.id));
      if (!copiesStep) {
        const stage = steps[0]?.stage, at = walkAt.get(id) ?? 0;
        for (const st of model.steps) if (st.kind === 'copies' && st.stage === stage && (walkAt.get(st.join) ?? -1) > at) {
          for (const i of sm.states.get(st.key)?.finished ?? []) {
            finished.add(i.id);
            const shown = new Set(i.partsAfter);
            for (const child of node.instances) if (child.partsAfter.every(p => isStandIn(p) || shown.has(p))) finished.add(child.id);
          }
        }
      }
      const inUnit = node.join.verb === 'actuate' || node.join.verb === 'unscrew' || node.join.verb === 'retighten';
      for (const inst of node.instances) {
        if (inUnit && !inst.arrivals.length) continue;
        const reps = classes.map(c => c[0]);
        const instanceCopy = sm.copies.instances.get(instanceKey(id, inst.id));
        if (!reps.includes(inst.id) && (!instanceCopy || instanceCopy.mapping.size !== (node.instances.find(i => i.id === instanceCopy.of)?.partsAfter.length ?? -1))) v({ invariant: 2, code: 'COPY_UNPROVEN', join: id, sample, part: inst.origin[0], message: `${id}: ${inst.id} is neither taught nor a proven copy` });
        const windowCopies = [...new Set(inst.arrivals.map(a => a.order))].some(o => sm.copies.windows.has(windowKey(id, inst.id, o)));
        if ((instanceCopy || windowCopies) && !finished.has(inst.id)) v({ invariant: 2, code: 'STEP_MISSING', join: id, sample, part: inst.origin[0], message: `${id}: the copies of ${inst.id} are never shown done (no copies step shows it)` });
      }
    }
    for (const p of sm.sample.occIds) {
      const owner = sm.owner.get(p);
      if (!owner && !model.project.omitted.has(p) && !rest) v({ invariant: 3, code: 'PART_UNACCOUNTED', sample, part: p, message: `${name(p)} (${p}) is named by no join and declared by no omission` });
      else if (owner && !shownEver.has(p) && !isRest(sm.nodes.get(owner.join)?.join)) v({ invariant: 3, code: 'NEVER_SHOWN', join: owner.join, sample, part: p, message: `${name(p)} (${p}) is named by ${owner.join} and shown by no step` });
    }
  }
  return { violations, information };
}

export function checkInvariants(model: GraphModel, graph: Graph = model.graph, options: InvariantOptions = {}, own = modelInvariants(model)): InvariantReport {
  const violations = [...own.violations], information = [...own.information];
  const v = (x: Violation): void => { violations.push(x); };
  const since = graph.audit?.since;
  const lines = options.history ? readReceipts(options.history) : [];
  if (since === undefined) {
    const without = lines.filter(l => !l.receipt?.reason.trim()).length;
    if (lines.length) information.push({ invariant: 4, code: 'PRE_AUDIT_HISTORY', message: `${without} of ${lines.length} history records before the v2 audit baseline have no reason (history is never rewritten)` });
    if (graph.rev > 0 && graph.audit && options.history !== undefined) information.push({ invariant: 4, code: 'AUDIT_BASELINE_UNSET', message: `revision ${graph.rev} has no audit baseline yet: the graph started from a template with an empty audit record. Expected, nothing to do: its next write sets the baseline and receipts are checked from there` });
    else if (graph.rev > 0 && options.history !== undefined) v({ invariant: 4, code: 'AUDIT_INCOMPLETE', message: `revision ${graph.rev} has no audit baseline: every v2 write records one` });
  } else {
    const before = lines.filter(l => l.receipt && l.receipt.rev < since);
    if (before.length) information.push({ invariant: 4, code: 'PRE_AUDIT_HISTORY', message: `${before.filter(l => !l.receipt?.reason.trim()).length} of ${before.length} history records before revision ${since} (the v2 audit baseline) have no reason` });
    const byRev = new Map<number, typeof lines>();
    for (const l of lines) if (l.receipt) byRev.set(l.receipt.rev, [...(byRev.get(l.receipt.rev) ?? []), l]);
    let expect: string | null | undefined = options.storedSha;
    for (let rev = graph.rev, first = true; rev >= since; first = false) {
      const found = byRev.get(rev) ?? [];
      const r = found.find(l => expect === undefined || l.receipt?.graphSha256 === expect)?.receipt;
      if (!r) {
        if (first && found.length && options.storedSha !== undefined) v({ invariant: 4, code: 'AUDIT_INCOMPLETE', message: `the stored graph is not the one revision ${graph.rev}'s receipt names` });
        else v({ invariant: 4, code: 'AUDIT_INCOMPLETE', message: `revision ${rev} has no audit receipt${found.length ? ' chained to the revision after it' : ''}` });
        break;
      }
      if (!r.reason.trim()) v({ invariant: 4, code: 'WRITE_WITHOUT_INTENT', message: `revision ${rev} records no reason` });
      if (!r.changes || !r.presentation || !r.positions || !r.graphSha256) v({ invariant: 4, code: 'WRITE_WITHOUT_INTENT', message: `revision ${rev}'s receipt lacks ${[['changes', r.changes], ['presentation', r.presentation], ['positions', r.positions], ['graph sha256', r.graphSha256]].filter(([, x]) => !x).map(([k]) => k).join(', ')}` });
      if (rev === since) break;
      const before = r.previousRev ?? rev - 1;
      if (before >= rev) { v({ invariant: 4, code: 'AUDIT_INCOMPLETE', message: `revision ${rev}'s receipt names no earlier revision` }); break; }
      if (before < since) { v({ invariant: 4, code: 'AUDIT_INCOMPLETE', message: `revision ${rev}'s receipt names revision ${before}, before the audit baseline ${since}` }); break; }
      expect = r.previousGraphSha256;
      rev = before;
    }
    if (lines.some(l => l.malformed && l.receipt?.rev !== undefined && l.receipt.rev >= since)) v({ invariant: 4, code: 'AUDIT_INCOMPLETE', message: 'a receipt from the audit baseline on is malformed' });
  }

  for (const join of graph.joins) for (const a of join.intent?.acceptances ?? []) {
    const fields: Array<[string, unknown]> = [['mover', a.mover], ['other', a.other], ['phase', a.phase], ['at', a.at], ['extent', a.extent === null && a.extentNote ? true : a.extent]];
    const missing = fields.filter(([, x]) => x === undefined || x === '').map(([k]) => k);
    if (missing.length) v({ invariant: 5, code: 'ACCEPTANCE_UNREADABLE', join: join.id, message: `${join.id}'s acceptance of ${a.code} ${a.identity.slice(0, 12)} does not say ${missing.join(', ')}` });
  }

  const invariants = Object.fromEntries(([1, 2, 3, 4, 5, 6] as Invariant[]).map(n => [n, { ok: !violations.some(x => x.invariant === n), violations: violations.filter(x => x.invariant === n).length, information: information.filter(x => x.invariant === n).length }])) as InvariantReport['invariants'];
  return { ok: !violations.length, format: 'monolith-join-invariants-v1', rev: graph.rev, invariants, violations, information };
}

export const violationKey = (x: Violation): string => [x.invariant, x.code, x.join ?? '', x.sample ?? '', x.part ?? '', x.step ?? ''].join('|');
export const asProblem = (x: Violation): Problem => ({ code: `INVARIANT_${x.invariant}_${x.code}`, message: x.message, ...(x.join ? { join: x.join } : {}), ...(x.sample ? { sample: x.sample } : {}), ...(x.part ? { subject: x.part } : {}) });
