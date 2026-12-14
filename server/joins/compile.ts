import { PartSet } from './part_set.ts';
import { buildOverrideToken } from '../../core/build-lanes.js';
import { occurrenceTarget as key, isStandIn } from './tools.ts';
import type { Graph, Join, Problem, Ref, Teaching } from './model.ts';
import { STACK_SPREAD_MM, borrowsScene, cameraOf, literalOf, presentationOf, resolvedCamera, teachingOf } from './model.ts';
import type { GraphModel, SampleModel } from './resolve.ts';
import { stateMove } from './resolve.ts';
import { at as elemAt } from '../checked.ts';
import type { Beat, Operation, Phase } from './operations.ts';
import { copyTrains, operationSignature, stackKeyOf } from './operations.ts';
export { beatsOf } from './operations.ts';
import { resolveSelector } from './resolve.ts';
import type { GuideStep, StepState } from './guide.ts';
import { playedOperations,guideScenes,bodyName,narrationCopyRecord,copyGridFor,stepAdmission } from './guide.ts';
import { authoredCopyGridProblem } from './guide.ts';
import type { CopyGrid, CopyLayout } from './guide.ts';
import { groundFacesOf, restFaces } from './ground.ts';
import { familyLabel, hardwareOf, modelsAt, sampleHasOccurrence } from './project.ts';
import { applyStepViews, linkProblem } from './views.ts';
import type { ViewEntry } from './views.ts';
import type { GizmoFace } from '../../core/gizmo-views.ts';
import type { ConfigSpace } from './project.ts';
import type { Vec3 } from './vec.ts';
import { isZero, len, roundVec, sub } from './vec.ts';
import { cleanDisplayName, displayCase, singularName } from './copy.ts';
import { effectiveView, viewRotation } from './camera_check.ts';
import { smartDescriptor, smartTarget } from './smart.ts';
import { FRAME_CONTEXT_GENERATOR, FRAME_CONTEXT_KIND, FRAME_HOST_AXES } from '../../core/frame-context.js';
import type { FrameContextSpec } from '../../core/frame-context.js';
import { HALF_TURN_RAD, applyWorkingFrameTracks } from './working.ts';
import fs from 'node:fs';
import path from 'node:path';
import { BUILDER_ROOT } from './project.ts';
import '../builder_contexts.ts';
import { projectFolder } from '../dataset_documents.ts';
const { resolveStepFocus } = await import('../../core/view-link.js');

const SEQUENCE_FORMAT = 'monolith-sequence-doc-v2';
const BEAT_MS = 500;
const BRIDGE_MS = 500;

type Json = Record<string, unknown>;
export interface Track { id: string; target: string; channel: 'translation' | 'rotation'; startMs: number; durationMs: number; from: number[]; to: number[]; mid?: number[]; pivot?: number[]; pivotFrame?: { target: string; point: number[] }; behaviors?: Json; set?: string; setName?: string; calloutOwner?: string; xf?: string; slotSet?: string; slot?: number; cfg?: string }

let builderBeat: Promise<number> | null = null;
export function builderBeatMs(): Promise<number> {
  builderBeat ??= (async () => {
    const { pathToFileURL } = await import('node:url');
    const path = await import('node:path');
    const { BUILDER_ROOT } = await import('./project.ts');
    const mod = await import(pathToFileURL(path.join(BUILDER_ROOT, 'core', 'stage-timeline.js')).href) as { segmentDurationMs(segment: unknown): number };
    const beat = mod.segmentDurationMs({});
    if (!(beat > 0)) throw new Error(`the Builder's segment duration reads ${String(beat)}`);
    return beat;
  })();
  return builderBeat;
}

export interface CameraSlot { key: string; join: string; stage: string; follower: boolean; authored: boolean; protected?: true; face?: GizmoFace | undefined
  local?: true
  keepsView?: true
  copies?: true
  link?: string
  zoom?: true
  focus?: true }

export interface CompileResult {
  doc: Json
  steps: { key: string; join: string; kind: GuideStep['kind']; stage: string; title: string; beats: number; families: string[]; samples: string[] }[]
  warnings: Problem[]
  errors: Problem[]
  untitled: Problem[]
  cameraSlots: CameraSlot[]
  copyLayouts: CopyLayoutEntry[]
  copyViews: Record<string, number[]>
  stats: { steps: number; stages: number; tracks: number; groups: number; carts: number }
}

function quaternion(axis: Vec3, degrees: number): number[] {
  const half = (degrees * Math.PI / 180) / 2, s = Math.sin(half);
  return [axis[0] * s, axis[1] * s, axis[2] * s, Math.cos(half)].map(v => Math.round(v * 1e6) / 1e6);
}

const slug = (text: string): string => text.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 40) || 'chapter';
function smartTargetOf(model: Pick<GraphModel, 'project'>, join: Join): string {
  return smartTarget(String(smartDescriptor(model.project, join.descriptor ?? '')?.kind ?? 'smart'), join.id);
}
const r3 = (v: Vec3): number[] => roundVec(v, 4);
const roundTo = (v: number): number => Math.round(v * 1e4) / 1e4 + 0;

export function configurationWords(project: { space: ConfigSpace; samples: readonly { stored: boolean; evaluation: string }[] }): string[] {
  const out = new Set(project.space.axes.flatMap(a => a.values.map(v => v.toLowerCase())));
  for (const s of project.samples) if (s.stored) for (const kv of s.evaluation.split(',')) {
    const value = kv.includes('=') ? kv.slice(kv.indexOf('=') + 1) : '';
    for (const t of value.split(/[_-]/)) if (t) out.add(t.toLowerCase());
  }
  return [...out];
}

export function sizeNeutralNames(space: ConfigSpace, names: Iterable<string>, words: Iterable<string> = space.axes.flatMap(a => a.values)): Map<string, string> {
  const drop = new Set([...words].map(w => w.toLowerCase()));
  const sizes = new Set<number>();
  for (const d of space.dimensions) for (let v = d.min; v <= d.max && d.step > 0; v += d.step) sizes.add(v);
  const isSize = (t: string): boolean => { const m = /^(\d+)(mm)?$/i.exec(t); return !!m && sizes.has(Number(m[1])); };
  const norm = (name: string): string => {
    const tokens = name.split('_');
    const kept = tokens.filter(t => !isSize(t) && !drop.has(t.toLowerCase()));
    return kept.length && kept.length < tokens.length ? kept.join('_') : name;
  };
  const list = [...new Set(names)];
  const out = new Map<string, string>(list.map(n => [n, norm(n)]));
  const bySignature = new Map<string, Set<string>>();
  for (const v of out.values()) {
    const sig = v.split(/[_-]/).map(t => t.replace(/\d+/g, '#')).join('|');
    bySignature.set(sig, new Set([...(bySignature.get(sig) ?? []), v]));
  }
  const shared = new Map<string, string>();
  for (const group of bySignature.values()) {
    if (group.size < 2) continue;
    const split = [...group].map(v => v.split(/[_-]/));
    const first = split[0] ?? [];
    const kept = first.filter((t, i) => split.every(tokens => tokens[i] === t));
    if (!kept.length) continue;
    const sep = [...group][0]?.includes('_') ? '_' : '-';
    for (const v of group) shared.set(v, kept.join(sep));
  }
  for (const [n, v] of out) out.set(n, cleanDisplayName(shared.get(v) ?? v));
  return out;
}

export function readerName(neutral: string): string {
  const text = neutral.replace(/_+/g, ' ').replace(/\s+/g, ' ').trim();
  return text ? displayCase(text) : neutral;
}

export function partNamesOf(model: GraphModel): Record<string, string> {
  const names = [...new Set([...model.project.occ.values()].map(o => o.name))];
  const neutral = sizeNeutralNames(model.project.space, names, configurationWords(model.project));
  const out: Record<string, string> = {};
  for (const [raw, n] of neutral) {
    if (n === raw) continue;
    const text = singularName(readerName(n));
    if (text) out[raw] = text;
  }
  return Object.fromEntries(Object.entries(out).sort(([x], [y]) => x < y ? -1 : x > y ? 1 : 0));
}

function neutralLabel(model: GraphModel, labels: Iterable<string>, read = false): string {
  const list = [...new Set(labels)].filter(Boolean);
  const neutral = [...new Set([...sizeNeutralNames(model.project.space, list, configurationWords(model.project)).values()])].map(n => read ? readerName(n) : n);
  return neutral.length > 2 ? `${neutral.slice(0, 2).join(', ')} and more` : neutral.join(' and ');
}

function authoredTitle(graph: Graph, step: GuideStep, head: number): { title: string; missing?: string } {
  const own = presentationOf(graph, step.join);
  if (step.kind === 'copies') return own.copies ? { title: own.copies } : { title: '', missing: 'copies' };
  if (head > 0) { const t = own.heads?.[head - 1]; return t ? { title: t } : { title: '', missing: `heads[${head - 1}]` }; }
  if (step.cls > 0) { const t = own.classes?.[step.cls - 1]; return t ? { title: t } : { title: '', missing: `classes[${step.cls - 1}]` }; }
  return own.title ? { title: own.title } : { title: '', missing: 'title' };
}

export function compileGraph(model: GraphModel, opts: { beatMs?: number; headCameras?: false; familyAlone?: true; copyViews?: Readonly<Record<string, readonly number[]>> } = {}): CompileResult {
  const graph = model.graph;
  const beatMs = opts.beatMs ?? BEAT_MS;
  const hardware = hardwareOf(model.project);
  const warnings: Problem[] = [];
  const samples = model.samples.filter(m => m.sample.stored);
  const scenes=guideScenes(model);
  const toolSources=new Map([...scenes.members.values()].flatMap(member=>member.kind==='copy'&&!member.pattern?[[member.target,member.source] as const]:[]));
  const byId = new Map(graph.joins.map(j => [j.id, j]));
  const conditionAxes = new Set(graph.joins.flatMap(join => Object.keys(join.motion?.when ?? {})));
  const conditionParts = new Set(samples.flatMap(sm => [...sm.operations].flatMap(([id, ops]) => byId.get(id)?.motion?.when ? ops.flatMap(op => op.movers) : [])));
  const scopedParts = new Map([...conditionParts].map(part => [key(part), part]));
  const divergentAxes = new Map<string, ReadonlySet<string>>();
  const scopeToken = (sm: SampleModel, part = ''): string => { const axes = divergentAxes.get(part) ?? conditionAxes; return buildOverrideToken(null, model.project.space.axes.map(axis => axes.has(axis.id) ? String(sm.sample.params[axis.id] ?? '') : '').join('|')); };
  const poseKey = (part: string, sm: SampleModel): string => key(part) + (conditionParts.has(part) || divergentAxes.has(part) ? '#' + scopeToken(sm, part) : '');
  const chainStart = model.chainStart;
  const labelOf = (id: string): string => neutralLabel(model, samples.map(b => b.nodes.get(id)?.label ?? '')) || id;

  const chapterLabel = (id: string): string => model.chapterOf.get(id) ?? labelOf(chainStart.get(id) ?? id);
  const stages: { id: string; label: string; steps: GuideStep[] }[] = [];
  const usedStageIds = new Set<string>();
  for (const step of model.steps) {
    const last = stages[stages.length - 1];
    if (last && last.steps[0]?.stage === step.stage) { last.steps.push(step); continue; }
    const label = chapterLabel(step.join);
    let id = 'stage_' + slug(label), n = 2;
    while (usedStageIds.has(id)) id = `stage_${slug(label)}_${n++}`;
    usedStageIds.add(id);
    stages.push({ id, label, steps: [step] });
  }
  const labelCount = new Map<string, number>();
  for (const stage of stages) {
    const n = (labelCount.get(stage.label) ?? 0) + 1;
    labelCount.set(stage.label, n);
    if (n > 1) stage.label = `${stage.label} (${n})`;
  }

  const groups: Json[] = [];
  const roleGroup: Record<string, string> = {};
  const atomOf = new Map<string, string>();
  const atomMembers = new Map<string, Set<string>>();
  const addAtom = (atom: string, occIds: Iterable<string>) => {
    const members = atomMembers.get(atom) ?? new Set<string>();
    for (const id of occIds) {
      if (atomOf.has(id)) continue;
      atomOf.set(id, atom);
      members.add(id);
    }
    atomMembers.set(atom, members);
  };
  const walkOrder = [...model.walk.filter(id => byId.get(id)?.verb !== 'inspect'), ...model.walk.filter(id => byId.get(id)?.verb === 'inspect')];
  for (const sm of samples) for (const id of walkOrder) {
    const node = sm.nodes.get(id);
    if (!node?.exists) continue;
    for (const inst of node.instances) {
      if (inst.startParts.length) addAtom(`grp_a_${id}_base`, inst.startParts);
      for (const a of inst.arrivals) {
        if (a.kind === 'unit' || stateMove(a)) continue;
        addAtom(`grp_a_${id}_${a.input}`, a.occ);
      }
    }
  }
  for (const [atom, members] of atomMembers) {
    if (!members.size) continue;
    const name = neutralLabel(model, [...members].map(id => model.project.occ.get(id)?.name ?? id), true);
    groups.push({ id: atom, name: name.length > 60 ? name.slice(0, 57) + '...' : name, parent: null, members: [...members].sort().map(key) });
  }

  const omittedKeys = [...new Set(samples.flatMap(sm => [...sm.sample.occIds].filter(id => model.project.omitted.has(id) && !sm.owner.has(id))))].sort().map(key);
  if (omittedKeys.length) {
    groups.push({ id: 'grp_omitted_duplicates', name: 'Duplicate representations', parent: null, members: omittedKeys, cfgExclude: true });
  }

  const tracksByStep = new Map<string, Track[]>();
  const calloutsByStep = new Map<string, Map<string, {id:string;name:string;members:Set<string>}>>();
  const hideByStep = new Map<string, Set<string>>();
  const revealByStep = new Map<string, Set<string>>();
  const subjectByStep = new Map<string, Set<string>>();
  const shownByStep = new Map<string, Map<SampleModel, ReadonlySet<string>>>();
  const beatsOfStep = new Map<string, number>();
  const jumps: Problem[] = [];
  const misordered: Problem[] = [];
  const beatShape = new Map<string, { continues: boolean }>();
  const plannedRows = new Map<string, Map<SampleModel, { movers: Set<string>; continues: boolean }>>();
  const stageEntry = new Map<string, { visible: Set<string>; pose: Map<string, Vec3> }>();
  const silentReveals = new Map<string, Map<string, Vec3>>();
  const appearing = new Map<string, Map<string, string>>();
  const stepSamples = stepAdmission(model);
  const motion = new Map<string, Map<SampleModel, string[]>>();
  let trackCount = 0;
  const into = <K, T>(map: Map<K, T>, k: K, make: () => T): T => { let v = map.get(k); if (v === undefined) { v = make(); map.set(k, v); } return v; };

  const patternsByStage=scenes.patterns,setsByStep=scenes.sets;
  const faces = groundFacesOf(model);
  const physicalRests = restFaces(graph, model.chapterOf);
  const firstPoses = new Map<string, Map<string, Map<SampleModel, Vec3>>>();
  const entryPoses = new Map<string, Map<string, Map<SampleModel, Vec3>>>();
  const partOfPose = new Map<string, string>();
  const seedInitial = (sm: SampleModel, stage: string, part: string, pose: Vec3): void => {
    partOfPose.set(poseKey(part, sm), part);
    const requirements = into(into(firstPoses, stage, () => new Map<string, Map<SampleModel, Vec3>>()), poseKey(part, sm), () => new Map<SampleModel, Vec3>());
    if (requirements.has(sm)) return;
    requirements.set(sm, pose);
    const staged = into(silentReveals, stage, () => new Map<string, Vec3>());
    if (!staged.has(poseKey(part, sm))) staged.set(poseKey(part, sm), pose);
  };

  const layouts = new Map<string, { row: (place: Place) => number; batches: () => number[] }>();
  const mixedTrains = new Set<string>();
  for (const other of samples) for (const [stepKey, state] of other.states) {
    const join = stepKey && model.steps.find(st => st.key === stepKey)?.join;
    const batchesOf = join ? teachingOf(graph, join)?.batches ?? [] : [];
    for (const beat of state.plan ?? []) {
      if (beat.slot && !beat.slot.whole) continue;
      for (const move of beat.moves) {
        const batch = batchesOf.findIndex(b => b.includes(move.input));
        if (batch >= 0 && !move.ops.every(o => o.movers.every(q => hardware.has(q)))) mixedTrains.add(`${stepKey}|${batch}`);
      }
    }
  }
  const trainsAgreed = new Map<string, boolean>();
  const trainsAgree = (stepKey: string): boolean => {
    const known = trainsAgreed.get(stepKey);
    if (known !== undefined) return known;
    const plans = samples.flatMap(sm => { const plan = sm.states.get(stepKey)?.plan; return plan?.length ? [plan] : []; });
    const trainOf = plans.map(plan => {
      const of = new Map<string, string>();
      for (const beat of plan) for (const train of copyTrains(beat).values()) for (const p of train.pieces) of.set(p, JSON.stringify(train.pieces));
      return of;
    });
    const moved = plans.map(plan => new Set(plan.flatMap(beat => beat.moves.flatMap(move => move.ops.flatMap(op => op.movers)))));
    const agree = trainOf.every((of, i) => [...of].every(([p, train]) => trainOf.every((other, j) => j === i || !moved[j]?.has(p) || other.get(p) === train)));
    trainsAgreed.set(stepKey, agree);
    return agree;
  };
  const layoutOf = (stepKey: string) => {
    const known = layouts.get(stepKey);
    if (known) return known;
    const layout = layoutBy(sm => sm.states.get(stepKey)?.plan, teachingOf(graph, model.steps.find(st => st.key === stepKey)?.join ?? ''));
    layouts.set(stepKey, layout);
    return layout;
  };
  function layoutBy(planOf: (sm: SampleModel) => readonly Beat[] | undefined, teaching: Teaching | undefined): { row: (place: Place) => number; batches: () => number[] } {
    const firstOfBatch = (batch: number): number => Math.min(...[batch, ...(teaching?.concurrent?.find(group => group.includes(batch)) ?? [])].flatMap(b => teaching?.batches[b] ?? []), Infinity);
    const width = new Map<string, { first: number; segments: Map<number, number> }>();
    for (const other of samples) for (const place of placesOf(planOf(other) ?? [])) {
      const entry = width.get(place.key) ?? { first: place.batch !== undefined ? firstOfBatch(place.batch) : place.input, segments: new Map<number, number>() };
      entry.segments.set(place.segment, Math.max(entry.segments.get(place.segment) ?? 0, place.phase + 1));
      width.set(place.key, entry);
    }
    const offset = (key: string, segment: number): number => [...(width.get(key)?.segments ?? [])].reduce((n, [s, w]) => s < segment ? n + w : n, 0);
    const start = new Map<string, number>();
    let cursor = 0;
    for (const [key, entry] of [...width].sort(([ka, a], [kb, b]) => a.first - b.first || (ka < kb ? -1 : ka > kb ? 1 : 0))) {
      start.set(key, cursor);
      cursor += [...entry.segments.values()].reduce((n, w) => n + w, 0);
    }
    return {
      row: (place: Place): number => (start.get(place.key) ?? 0) + offset(place.key, place.segment) + place.phase,
      batches: () => [...width.keys()].filter(k => k.startsWith('batch|')).map(k => Number(k.slice('batch|'.length))),
    };
  }

  const numberings = new Map<string, HeadNumbering | null>();
  const numberingOf = (stepKey: string): HeadNumbering | null => {
    if (numberings.has(stepKey)) return numberings.get(stepKey) ?? null;
    const join = model.steps.find(st => st.key === stepKey)?.join ?? '';
    const playing = samples.filter(sm => sm.states.get(stepKey)?.authoredPlan);
    let out: HeadNumbering | null = null;
    if (playing.length) {
      const now = layoutOf(stepKey), before = layoutBy(sm => sm.states.get(stepKey)?.authoredPlan, presentationOf(graph, join).teaching);
      const toBefore = new Map<number, number>(), continuedBefore = new Map<number, boolean>(), continuedNow = new Map<number, boolean>();
      let last = 0, rows = 0;
      for (const sm of playing) {
        const state = sm.states.get(stepKey) as StepState, old = state.authoredPlan ?? [];
        const oldRows = placesOf(old).map(place => before.row(place)), newRows = placesOf(state.plan).map(place => now.row(place));
        old.forEach((beat, i) => { const r = oldRows[i] as number; last = Math.max(last, r); if (r > 0 && !continuedBefore.has(r)) continuedBefore.set(r, beat.continues); });
        state.plan.forEach((beat, i) => {
          const r = newRows[i] as number;
          rows = Math.max(rows, r + 1);
          if (r > 0 && !continuedNow.has(r)) continuedNow.set(r, beat.continues);
          const first = beat.moves[0];
          const j = first ? old.findIndex(o => o.moves.some(m => m.ops[0] === first.ops[0] && m.phase === first.phase)) : -1;
          if (j >= 0 && !toBefore.has(r)) toBefore.set(r, oldRows[j] as number);
        });
      }
      const headAt: number[] = [];
      for (let r = 0, h = -1; r <= last; r++) headAt[r] = continuedBefore.get(r) ? h : ++h;
      const heads = Array.from({ length: rows }, (_, r) => r).filter(r => !continuedNow.get(r));
      const numbers = heads.map(r => toBefore.has(r) ? headAt[toBefore.get(r) as number] : undefined);
      if (numbers.every((n, i) => n !== undefined && (i === 0 || n > (numbers[i - 1] as number)))) {
        const of = new Map(heads.map((r, i) => [r, numbers[i] as number]));
        const shown = new Set(headAt);
        out = { of: row => of.get(row), folded: [...shown].filter(h => h > 0 && !numbers.includes(h)).sort((a, b) => a - b), authored: shown };
      }
    }
    numberings.set(stepKey, out);
    return out;
  };
  const authoredNumbering = new Map<string, boolean>();
  const keepsNumbering = (join: string): boolean => {
    const known = authoredNumbering.get(join);
    if (known !== undefined) return known;
    const own = presentationOf(graph, join).heads ?? [];
    const numbered = model.steps.filter(st => st.join === join && st.kind !== 'copies').map(st => numberingOf(st.key)).filter((n): n is HeadNumbering => !!n);
    const keeps = numbered.some(n => n.folded.length) && numbered.every(n => [...n.authored].every(h => h === 0 || !!own[h - 1]));
    authoredNumbering.set(join, keeps);
    return keeps;
  };

  const contextSteps = new Map<string, { stage: string; join: string; samples: SampleModel[] }>();
  for (const sm of samples) {
    let previousFinish: ReadonlySet<string> = new Set<string>(), previousBench = false;
    const sighted = new Set<string>();
    const offset = new Map<string, Vec3>();
    const held = new Map<string, { angle: number; op: Operation }>();
    for (const stage of stages) {
      let admitted = false;
      stage.steps.forEach((step, index) => {
        const state = sm.states.get(step.key);
        const join = byId.get(step.join);
        const scene=scenes.states.get(sm)?.get(step.key);
        if (!state || !join || !scene) return;
        const waiting = !admitted && !state.active, entering = !admitted && state.active;
        if (state.active) admitted = true;
        const sceneBefore=entering&&index>0?new Map<string,unknown>():scene.before,sceneStart=scene.start;
        const previous = previousFinish, continues = index > 0 || (!state.bench && !previousBench);
        previousFinish = state.finish;
        previousBench = state.bench;
        const before = sm.posesBefore.get(step.join), after = sm.posesAfter.get(step.join);
        const poseAt = (p: string, done: boolean): Vec3 => (done ? after?.get(p) : before?.get(p)) ?? sm.initialPose(p);
        const done = step.kind === 'copies' || !state.played;
        const ops = state.played ? playedOperations(sm, step.join, step.cls) : [];
        for (const op of ops) if (op.kind === 'unit') for (const p of op.movers) if (!previous.has(p)) offset.set(p, op.start.offset);
        for (const p of state.start) {
          const at = previous.has(p) && ops.some(op => op.kind === 'unit' && op.movers.includes(p)) ? (offset.get(p) ?? poseAt(p, done)) : poseAt(p, done);
          const was = offset.get(p);
          if (continues && was && previous.has(p)) lintSceneJump(jumps, model, step, sm, p, was, at);
          offset.set(p, at);
        }
        if (index === 0 && entering) {
          const entry = into(stageEntry, stage.id, () => ({ visible: new Set<string>(), pose: new Map<string, Vec3>() }));
          for (const p of state.start) {
            const off = offset.get(p) ?? [0, 0, 0];
            seedInitial(sm, stage.id, p, off);
            if (!isZero(off, 1e-6)) { entry.pose.set(poseKey(p, sm), off); into(into(entryPoses, stage.id, () => new Map<string, Map<SampleModel, Vec3>>()), p, () => new Map<SampleModel, Vec3>()).set(sm, off); }
          }
        }
        if(index===0&&entering){
          const entry=into(stageEntry,stage.id,()=>({visible:new Set<string>(),pose:new Map<string,Vec3>()}));
          for(const target of scene.entry.keys())entry.visible.add(target);
        }
        if(!waiting){
          const hides=into(hideByStep,step.key,()=>new Set<string>()),reveals=into(revealByStep,step.key,()=>new Set<string>());
          for(const target of sceneBefore.keys())if(!sceneStart.has(target))hides.add(target);
          for(const target of sceneStart.keys())if(!sceneBefore.has(target))reveals.add(target);
          for(const p of state.start)if(entering||!previous.has(p))seedInitial(sm,stage.id,p,offset.get(p)??[0,0,0]);
        }
        const unit = waiting ? null : state.played;
        if (unit && !unit.id.startsWith(`${step.join}#`) && unit.baseParts.length && unit.baseParts.every(p => state.start.has(p) && !sighted.has(p))) {
          const name = bodyName(sm, unit.id, step.join, model.walk);
          if (name) into(appearing, step.key, () => new Map<string, string>()).set(unit.id, singularName(name));
        }
        for (const p of state.start) sighted.add(p);
        for (const p of state.finish) sighted.add(p);
        for(const r of state.represented??[])for(const p of r.copies.flat())offset.set(p,sm.posesAfter.get(step.join)?.get(p)??sm.initialPose(p));
        for(const member of sceneStart.values())if(member.kind==='generated'&&state.active)into(contextSteps,step.key,()=>({stage:stage.id,join:member.join,samples:[]})).samples.push(sm);
        const beats = state.plan;
        const layout = layoutOf(step.key);
        const rows = placesOf(beats).map(place => layout.row(place));
        lintRowOrder(misordered, step, sm, rows);
        beatsOfStep.set(step.key, Math.max(beatsOfStep.get(step.key) ?? 1, Math.max(-1, ...rows) + 1));
        if (!beats.length) {
          const shown = into(into(shownByStep, step.key, () => new Map<SampleModel, ReadonlySet<string>>()), sm, () => new Set<string>()) as Set<string>;
          for (const target of sceneStart.keys()) shown.add(target);
          for (const p of sm.nodes.get(step.join)?.worked?.get(state.played?.id ?? '') ?? []) if (state.start.has(p)) into(subjectByStep, step.key, () => new Set<string>()).add(key(p));
          const tracks: Track[] = [];
          applyWorkingFrameTracks(tracks, sm, step.join, beats, 0, state.start, step.key, beatMs);
          for (const track of tracks) track.cfg ??= sm.sample.key;
          into(tracksByStep, step.key, () => [] as Track[]).push(...tracks);
          return;
        }
        beats.forEach((beat, b) => {
          const beatKey = beatKeyOf(step.key, rows[b] as number);
          const visible = state.beats[b] as ReadonlySet<string>;
          const beforeBeat = b === 0 ? state.start : state.beats[b - 1] as ReadonlySet<string>;
          if (!beat.continues) {
            const incoming = into(revealByStep, beatKey, () => new Set<string>());
            const run = [beat];
            for (let k = b + 1; beats[k]?.continues; k++) run.push(beats[k] as typeof beat);
            for (const p of visible) {
              if (beforeBeat.has(p)) continue;
              incoming.add(key(p));
              const from = run.find(r => r.moves.some(move => move.ops.some(op => op.movers.includes(p))));
              const first = from?.moves.flatMap(move => move.ops).find(op => op.movers.includes(p));
              const trained = !!first && !!from && trainsAgree(step.key) && copyTrains(from).has(stackKeyOf(first));
              const at = (from?.kind === 'magazine' && !trained ? first?.stack?.unstaged : undefined) ?? first?.start.offset ?? offset.get(p) ?? [0, 0, 0];
              offset.set(p, at);
              seedInitial(sm, stage.id, p, at);
            }
            const joined = new Set(beats.slice(0, b).flatMap(earlier => earlier.moves.flatMap(move => move.ops.flatMap(op => op.movers))));
            const receivers = state.played ? [...state.played.baseParts, ...state.played.startParts, ...state.played.partsAfter.filter(p => joined.has(p))] : [];
            const subject = into(subjectByStep, beatKey, () => new Set<string>());
            for (const p of [...receivers, ...beat.workingSet]) if (visible.has(p)) subject.add(key(p));
            const shown = into(into(shownByStep, beatKey, () => new Map<SampleModel, ReadonlySet<string>>()), sm, () => new Set<string>()) as Set<string>;
            for (const p of visible) shown.add(key(p));
            for(const member of sceneStart.values())if(member.kind!=='occurrence')shown.add(member.target);
          }
          if ((rows[b] as number) > 0) into(beatShape, beatKey, () => ({ continues: beat.continues }));
          const planned = into(into(plannedRows, beatKey, () => new Map<SampleModel, { movers: Set<string>; continues: boolean }>()), sm, () => ({ movers: new Set<string>(), continues: beat.continues }));
          for (const move of beat.moves) for (const op of move.ops) for (const p of op.movers) planned.movers.add(p);
          const tracks = into(tracksByStep, beatKey, () => [] as Track[]);
          const ownFrom = tracks.length;
          const turning = new Set<string>();
          const trains = trainsAgree(step.key) ? copyTrains(beat) : new Map<string, { stacks: string[]; pieces: string[] }>();
          beat.moves.forEach((move, slot) => {
            const set = `mv_${beatKey}_${slot}`;
            const units = [...new Set(move.ops.map(op => op.unit).filter((u): u is string => !!u && move.ops.some(o => o.kind === 'unit' || o.kind === 'actuate' || o.kind === 'push')))];
            const labelsOf = presentationOf(graph, step.join).labels ?? {};
            const teaching = teachingOf(graph, step.join);
            for (const op of move.ops) {
              const batch = teaching?.batches.findIndex(b=>b.includes(op.input)) ?? -1;
              const concurrent = teaching?.concurrent?.findIndex(group=>group.includes(batch)) ?? -1;
              for (const scope of [...(batch>=0?[`batch:${batch}`]:[]), ...(concurrent>=0?[`concurrent:${concurrent}`]:[])]) {
                const name = labelsOf[scope];
                if (!name) continue;
                const collection = into(into(calloutsByStep, beatKey, ()=>new Map<string, {id:string;name:string;members:Set<string>}>()),scope,()=>({id:`callout_${beatKey}_${scope.replace(':','_')}`,name,members:new Set<string>()}));
                for (const p of op.movers) collection.members.add(key(p));
              }
            }
            const labels = [...new Set(move.ops.map(op => op.input >= 0 ? labelsOf[String(op.input)] : undefined))];
            const unitNames = units.map(u => bodyName(sm, u, step.join, model.walk)).filter((n): n is string => !!n);
            const setName = labels.length === 1 && labels[0] ? singularName(labels[0]) : Object.hasOwn(labelsOf, 'motion') ? singularName(labelsOf['motion'] as string) : units.length && unitNames.length === units.length ? neutralLabel(model, unitNames.map(singularName), true) : undefined;
            for (const op of move.ops) {
              const ph = op.phases[move.phase] as Phase;
              if (op.stack && beat.kind === 'magazine') {
                const train = trains.get(stackKeyOf(op));
                if (train) {
                  const id = `${beatKey}_copies_${train.pieces[0] ?? ''}`;
                  for (const p of op.movers) {
                    const behaviors: Json = { magazine: true, spreadMm: 0, staggerMs: beatMs, manualOrder: true, participantOrder: train.pieces.map(key) };
                    if (op.screw) behaviors['screwIn'] = true;
                    tracks.push({ id: `t_${beatKey}_${p}`, target: key(p), channel: 'translation', startMs: 0, durationMs: beatMs, from: r3(ph.from.offset), to: r3(ph.to.offset), behaviors, xf: `xf_${id}`, set: `mg_${id}`, ...(labelsOf[String(op.input)] ? { setName: singularName(labelsOf[String(op.input)] as string) } : {}), slot: 0 });
                    offset.set(p, ph.to.offset);
                  }
                  continue;
                }
                for (const p of op.movers) {
                  const spread = literalOf(graph.joins.find(j => j.id === op.join)?.inputs?.[op.input]?.how.spread) ?? STACK_SPREAD_MM;
                  const behaviors: Json = { magazine: true, spreadMm: spread, staggerMs: beatMs, manualOrder: true, participantOrder: op.stack.order.map(key) };
                  if (op.screw) behaviors['screwIn'] = true;
                  tracks.push({ id: `t_${beatKey}_${p}`, target: key(p), channel: 'translation', startMs: 0, durationMs: beatMs, from: r3(op.stack.unstaged ?? ph.from.offset), to: r3(ph.to.offset), behaviors, xf: `xf_${beatKey}_${op.input}_${op.stack.screw}`, set: `mg_${beatKey}_${op.input}_${op.stack.screw}`, ...(labelsOf[String(op.input)] ? { setName: singularName(labelsOf[String(op.input)] as string) } : {}), slot: 0 });
                  offset.set(p, ph.to.offset);
                }
                continue;
              }
              const inputName = op.input >= 0 && labelsOf[String(op.input)] ? singularName(labelsOf[String(op.input)] as string) : setName;
              const heldSet = /\|held\d*$/.test(op.key);
              const own = { set: heldSet ? `${set}_${op.key.slice(op.key.lastIndexOf('|') + 1)}` : set, ...(heldSet ? { slotSet: set } : {}), ...(!heldSet && inputName !== undefined ? { setName: inputName } : {}), ...(inputName !== undefined ? { calloutOwner: `input_${beatKey}_${op.input}` } : {}) };
              for (const p of op.movers) {
                const train = beat.moves.filter(m => (m.train ?? 0) === (move.train ?? 0)).length;
                const timing: Pick<Track, 'xf' | 'behaviors'> = move.train !== undefined ? { xf: `xf_${beatKey}_${move.train}` } : {};
                if (train > 1) {
                  timing.xf ??= `xf_${beatKey}`;
                  const trainMoves = beat.moves.filter(m => (m.train ?? 0) === (move.train ?? 0));
                  const teachingBatches = teachingOf(graph, step.join)?.batches ?? [];
                  const loose = trainMoves.every(m => m.ops.every(o => o.kind !== 'unit' && o.movers.every(q => hardware.has(q))))
                    && ((!!beat.slot && !beat.slot.whole) || !trainMoves.some(m => mixedTrains.has(`${step.key}|${teachingBatches.findIndex(b => b.includes(m.input))}`)));
                  timing.behaviors = loose && presentationOf(graph, step.join).teaching?.magazine !== false ? { magazine: true, staggerMs: beatMs, manualOrder: true } : { staggerMs: beatMs };
                } else if (presentationOf(graph, step.join).teaching?.magazine !== false && new Set(move.ops.flatMap(o => o.movers)).size > 1 && move.ops.every(o => o.kind !== 'unit' && o.movers.every(q => hardware.has(q)))) {
                  timing.xf ??= `xf_${beatKey}_${slot}`;
                  timing.behaviors = { magazine: true };
                }
                if(move.at!==undefined){
                  timing.xf=`xf_${beatKey}_${move.train}_${move.at}`;timing.behaviors={progress:ph.kind==='turn'?'linear':(ph.screwIn??(op.phases.length===1&&op.screw))?'screw':'smooth'};
                }
                if (ph.kind === 'line' || len(sub(ph.to.offset, ph.from.offset)) > 1e-6) {
                  const track: Track = { id: `t_${beatKey}_${p}${move.at===undefined?'':`_input${op.input}_phase${move.phase}`}`, target: key(p), channel: 'translation', startMs: (move.at??0)*beatMs, durationMs: beatMs, from: r3(ph.from.offset), to: r3(ph.to.offset), ...own, slot, ...timing };
                  if (ph.screwIn) track.behaviors = { ...(track.behaviors ?? {}), screwIn: true };
                  if((teaching?.feed?.[String(op.input)]??0)>move.phase)track.behaviors={...(track.behaviors??{}),feed:true};
                  tracks.push(track);
                  offset.set(p, ph.to.offset);
                }
                if (ph.kind === 'turn' && op.hinge) {
                  const stagger = timing.behaviors?.['staggerMs'];
                  tracks.push({ ...rotationTrack(`r_${beatKey}_${p}${move.at===undefined?'':`_input${op.input}_phase${move.phase}`}`, p, op, ph.from.angle, ph.to.angle, beatMs), startMs:(move.at??0)*beatMs, set, ...(setName !== undefined ? { setName } : {}), slot, ...(timing.xf ? { xf: timing.xf } : {}), ...(stagger !== undefined ? { behaviors: { staggerMs: stagger } } : {}) });
                  if((teaching?.feed?.[String(op.input)]??0)>move.phase){const own=tracks[tracks.length-1];if(own)own.behaviors={...(own.behaviors??{}),feed:true};}
                  turning.add(p);
                  if (Math.abs(ph.to.angle) > 1e-9) held.set(p, { angle: ph.to.angle, op }); else held.delete(p);
                }
              }
            }
          });
          for (const [p, h] of held) if (!turning.has(p) && visible.has(p)) tracks.push(rotationTrack(`r_${beatKey}_${p}`, p, h.op, h.angle, h.angle, beatMs));
          applyWorkingFrameTracks(tracks, sm, step.join, beats, b, visible, beatKey, beatMs, ownFrom);
          for (let t = ownFrom; t < tracks.length; t++) (tracks[t] as Track).cfg ??= sm.sample.key;
          const played = into(motion, beatKey, () => new Map<SampleModel, string[]>());
          played.set(sm, beatTimeline(beat));
        });
        const lastShown = state.beats[beats.length - 1] as ReadonlySet<string>;
        for (const p of state.finish) if (!lastShown.has(p)) into(revealByStep, step.key, () => new Set<string>()).add(key(p));
      });
    }
    for (const shown of shownByStep.values()) { const own = shown.get(sm); if (own) shown.set(sm, PartSet.of(own)); }
  }

  const bySampleKey = new Map(samples.map(sm => [sm.sample.key, sm]));
  {
    const conflicts = new Map<string, Map<string, readonly [Json, Json]>>(), unscopable = new Set<string>();
    const conflict = (part: string, played: Iterable<readonly [SampleModel, string]>): void => {
      const byValue = new Map<string, SampleModel[]>();
      for (const [sm, v] of played) into(byValue, v, () => [] as SampleModel[]).push(sm);
      [...byValue.values()].forEach((one, i, all) => { for (const other of all.slice(i + 1)) for (const a of one) for (const b of other) into(conflicts, part, () => new Map()).set(`${a.sample.key}\u0000${b.sample.key}`, [a.sample.params, b.sample.params]); });
    };
    for (const tracks of tracksByStep.values()) {
      const byTrack = new Map<string, { part: string; played: [SampleModel, string][] }>();
      for (const t of tracks) {
        const part = partOfPose.get(t.target), sm = t.cfg ? bySampleKey.get(t.cfg) : undefined;
        if (part && !sm) unscopable.add(part);
        else if (part && sm) into(byTrack, t.id, () => ({ part, played: [] })).played.push([sm, JSON.stringify([t.channel, t.from, t.to, t.mid ?? null, t.pivot ?? null, t.startMs, t.durationMs])]);
      }
      for (const { part, played } of byTrack.values()) conflict(part, played);
    }
    for (const parts of firstPoses.values()) for (const [k, poses] of parts) { const part = partOfPose.get(k); if (part) conflict(part, [...poses].map(([sm, pose]) => [sm, JSON.stringify(r3(pose))] as const)); }
    for (const [part, pairs] of conflicts) {
      const chosen = unscopable.has(part) || conditionParts.has(part) || isStandIn(part) ? new Set<string>() : separatingAxes(model.project.space.axes.map(axis => axis.id), [...pairs.values()]);
      if (!chosen.size) continue;
      divergentAxes.set(part, chosen);
      scopedParts.set(key(part), part);
      for (const [stage, parts] of firstPoses) {
        const poses = parts.get(key(part)), staged = silentReveals.get(stage);
        if (!poses || !parts.delete(key(part))) continue;
        const wasStaged = !!staged?.delete(key(part));
        for (const [sm, pose] of poses) {
          into(parts, poseKey(part, sm), () => new Map<SampleModel, Vec3>()).set(sm, pose);
          if (wasStaged && !staged?.has(poseKey(part, sm))) staged?.set(poseKey(part, sm), pose);
        }
      }
      for (const [stage, entry] of stageEntry) if (entry.pose.delete(key(part))) for (const [sm, off] of entryPoses.get(stage)?.get(part) ?? []) entry.pose.set(poseKey(part, sm), off);
    }
  }

  const errors: Problem[] = [...jumps, ...misordered];
  const untitled: Problem[] = [];
  const stepPlays = (beatKey: string): boolean => (motion.get(beatKey)?.size ?? 0) > 0 || stepSamples.has(beatKey);
  errors.push(...initialPoseCollisions(firstPoses));
  const beatKeys = (step: GuideStep): string[] => Array.from({ length: beatsOfStep.get(step.key) ?? 1 }, (_, b) => beatKeyOf(step.key, b));
  errors.push(...uncheckedPlayback(model, samples, (step, m) => beatKeys(step).map(k => motion.get(k)?.get(m))));

  for (const tracks of tracksByStep.values()) for (const track of tracks) {
    const part = scopedParts.get(track.target), sm = track.cfg ? bySampleKey.get(track.cfg) : undefined;
    if (!part || !sm) continue;
    track.target = poseKey(part, sm);
    track.id += '#' + scopeToken(sm, part);
  }

  for (const [stepKey, tracks] of tracksByStep) {
    const conflict = scheduleSlots(stepKey, tracks);
    if (conflict) errors.push(trackCollision(`${conflict} plays in a different order in ${stepKey} at different configurations`));
    const split = unifyTransforms(stepKey, tracks);
    if (split) errors.push(trackCollision(split));
    const seen = new Map<string, Track>();
    const kept: Track[] = [];
    for (const t of tracks) {
      const prior = seen.get(t.id);
      if (!prior) { seen.set(t.id, t); kept.push(t); continue; }
      if (JSON.stringify([prior.from, prior.to, prior.mid ?? null, prior.slot, prior.pivot ?? null, prior.startMs, prior.durationMs]) !== JSON.stringify([t.from, t.to, t.mid ?? null, t.slot, t.pivot ?? null, t.startMs, t.durationMs])) {
        errors.push(trackCollision(`${t.target} would move two different ways in ${stepKey} (${t.channel})`));
        continue;
      }
      if (prior.calloutOwner !== t.calloutOwner) delete prior.calloutOwner;
      const transform = reconcileTransform(prior, t);
      if (transform) errors.push(trackCollision(`${t.target} ${transform} in ${stepKey} at different configurations`));
    }
    const riding = new Map(kept.flatMap(t => t.slotSet && t.set ? [[`${t.target}\u0000${t.set}`, t.slotSet] as const] : []));
    for (const t of kept) { const slotSet = t.set ? riding.get(`${t.target}\u0000${t.set}`) : undefined; if (slotSet && !t.slotSet) t.slotSet = slotSet; }
    kept.sort((a, b) => a.startMs-b.startMs || (a.slot ?? 0) - (b.slot ?? 0) || (a.target < b.target ? -1 : a.target > b.target ? 1 : a.channel < b.channel ? -1 : 1));
    tracksByStep.set(stepKey, kept);
    trackCount += kept.length;
  }

  const membersOf = new Map(groups.map(g => [String(g['id']), (g['members'] as string[] | undefined) ?? []]));
  const focusHidden = new Set<string>();
  const focusOf = (step: GuideStep, beatKey: string, cover = false, head = 0, headFocus?: Ref[]): string[] | undefined => {
    const join = byId.get(step.join);
    const camera = join ? resolvedCamera(cameraOf(graph, join)) : undefined;
    const authoredFocus = cover ? camera?.cover?.focus : headFocus ?? (head > 0 ? undefined : camera?.focus);
    if (join && authoredFocus) {
      const shown = shownByStep.get(beatKey) ?? shownByStep.get(step.key);
      const refs = authoredFocus.map(ref => {
        const tokens=focusRef(model,ref),views=new Set<string>();
        for(const sm of samples)for(const member of sm.states.get(step.key)?.context?.participants??[]){
          if(member.kind==='smart'&&'result'in ref&&member.source===ref.result)views.add(member.target);
          if(member.kind==='occurrence'&&member.sources.some(id=>tokens.includes(key(id))))views.add(member.target);
          if(member.kind==='generated'&&'result'in ref&&ref.result===step.join)views.add(member.target);
        }
        return views.size?[...views]:tokens;
      });
      lintFocus(errors, focusHidden, join.id, cover, refs, shown, membersOf, stepSamples.get(step.key), sm => scenes.states.get(sm)?.get(step.key)?.start);
      return [...new Set(refs.flat())];
    }
    if (step.kind !== 'copies') return undefined;
    if (samples.some(sm => sm.states.get(step.key)?.represented?.length)) return [];
    const smartTokens = [...new Set(samples.flatMap(sm=>[...(scenes.states.get(sm)?.get(step.key)?.start.values()??[])].flatMap(member=>member.kind==='smart'&&Object.hasOwn(join?.sets??{},member.join)?[member.target]:[])))];
    const subject = subjectByStep.get(beatKey);
    if (subject?.size) return [...new Set([...subject, ...smartTokens])].sort();
    if (smartTokens.length && !(tracksByStep.get(beatKey) ?? []).length) return smartTokens.sort();
    const out = new Set<string>();
    for (const t of tracksByStep.get(beatKey) ?? []) out.add(atomOf.get(t.target.slice(4)) ?? t.target);
    if (!out.size) for (const k of revealByStep.get(beatKey) ?? []) if (scenes.members.get(k)?.kind!=='generated') out.add(atomOf.get(k.slice(4)) ?? k);
    return [...out].sort();
  };

  for (const tracks of tracksByStep.values()) {
    const byXf = new Map<string, Track[]>();
    for (const t of tracks) if (t.xf && t.channel === 'translation' && t.behaviors?.['staggerMs'] !== undefined && t.behaviors['spreadMm'] === undefined) byXf.set(t.xf, [...(byXf.get(t.xf) ?? []), t]);
    for (const train of byXf.values()) {
      if (train.some(t => !t.behaviors?.['magazine'])) {
        for (const t of train) t.behaviors = Object.fromEntries(Object.entries(t.behaviors ?? {}).filter(([k]) => k !== 'magazine' && k !== 'manualOrder' && k !== 'participantOrder'));
        continue;
      }
      const order = [...new Set([...train].sort((a, b) => (a.slot ?? 0) - (b.slot ?? 0)).map(t => t.target.replace(/#build:.*$/, '')))];
      for (const t of train) t.behaviors = { ...t.behaviors, participantOrder: order };
    }
  }
  const steps: Json[] = [];
  const rowJoin = new WeakMap<Json, string>();
  const rowStep = new Map<string, { step: string; first: boolean }>();
  const continuation = new Map<string, { after: string } | null>();
  const narrationRefused = new Set<string>();
  const firstHeadDone = new Set<string>();
  const headsSeen = new Map<string, number>();
  const headAddresses = new Map<string, Set<string>>();
  const foldedCameras = new Set<string>();
  const joinsPlayed = new Set<string>();
  const playsStep = (step: string, sm: SampleModel): boolean => Array.from({ length: beatsOfStep.get(step) ?? 1 }, (_, b) => beatKeyOf(step, b)).some(k => !!motion.get(k)?.has(sm));
  const rowPlays = (row: string, sm: SampleModel): boolean => {
    if (motion.get(row)?.has(sm)) return true;
    const at = rowStep.get(row);
    return !!at?.first && !!stepSamples.get(at.step)?.has(sm.sample.key) && !playsStep(at.step, sm);
  };
  const viewEntries: ViewEntry[] = [];
  const cameraSlots: CameraSlot[] = [];
  const stageTimelines: Record<string, Json> = {};
  const copyLayouts: CopyLayoutEntry[] = [];
  const smartRecords=new Map(stages.map(stage=>[stage.id,scenes.smart.get(stage.steps[0]?.key??'')??[]]));
  const report: CompileResult['steps'] = [];
  for (const stage of stages) {
    const entry = stageEntry.get(stage.id) ?? { visible: new Set<string>(), pose: new Map<string, Vec3>() };
    const pose: Record<string, number[]> = {};
    for (const [k, v] of entry.pose) if (!k.startsWith('tmpdup|')) pose[k] = r3(v);
    for (const [k, v] of silentReveals.get(stage.id) ?? []) if (!(k in pose) && !k.startsWith('tmpdup|')) pose[k] = r3(v);
    const segments: Json[] = [];
    const waitsAtItsStart = (k: string, own: readonly Track[]): boolean => {
      if (entry.visible.has(k)) return false;
      for (const seg of segments) {
        const seen = [((seg['bridgeBefore'] as Json)['visibility'] as Json)['reveal'], (seg['visibility'] as Json)['reveal']] as string[][];
        if (seen.some(list => list.includes(k)) || (seg['tracks'] as Track[]).some(t => t.target === k)) return false;
      }
      const first = (channel: Track['channel']) => own.filter(t => t.target === k && t.channel === channel).sort((a, b) => a.startMs - b.startMs)[0];
      const at = pose[k] ?? [0, 0, 0], moved = first('translation'), turned = first('rotation');
      if (moved && moved.from.some((v, i) => Math.abs(v - (at[i] ?? 0)) > 1e-6)) return false;
      return !turned || turned.from.slice(0, 3).every(v => Math.abs(v) <= 1e-6);
    };
    for (const step of stage.steps) {
      const join = byId.get(step.join) as Join;
      const text = presentationOf(graph, step.join);
      if (!continuation.has(join.id)) {
        const last = steps[steps.length - 1], prior = last ? rowJoin.get(last) : undefined;
        const ok = !!text.continues && prior === text.continues && last?.['stageId'] === stage.id;
        continuation.set(join.id, ok ? { after: String(last?.['key'] ?? '') } : null);
        lintContinuation(errors, warnings, graph, join.id, ok ? prior : undefined, prior, physicalRests);
      }
      const explicit = !!continuation.get(join.id);
      let head = -1, stepTitle = '';
      const numbering = step.kind !== 'copies' && keepsNumbering(join.id) ? numberingOf(step.key) : null;
      if (numbering?.folded.length) lintFoldedHeads(warnings, foldedCameras, graph, join, step.cls, numbering.folded);
      beatKeys(step).forEach((beatKey, b) => {
        const tracks = (tracksByStep.get(beatKey) ?? []).map(({ slot: _slot, cfg: _cfg, ...t }) => t);
        const follower = !!beatShape.get(beatKey)?.continues;
        const ownReveals = follower ? [] : [...(revealByStep.get(beatKey) ?? [])].sort();
        const carried = explicit && !follower ? ownReveals.filter(k => k.startsWith('occ|') && waitsAtItsStart(k, tracks)) : [];
        const chainHead = carried.length ? (() => {
          for (let i = segments.length - 1; i >= 0; i--) {
            const seg = segments[i] as Json;
            let row: Json | undefined;
            for (let k = steps.length - 1; k >= 0 && !row; k--) if (steps[k]?.['key'] === seg['stepKey']) row = steps[k];
            if (!row?.['continues']) return seg;
          }
          return undefined;
        })() : undefined;
        if (chainHead) {
          const visibility = (chainHead['bridgeBefore'] as Json)['visibility'] as { reveal: string[] };
          visibility.reveal = [...new Set([...visibility.reveal, ...carried])].sort();
        }
        const bridgeReveals = chainHead ? ownReveals.filter(k => !carried.includes(k)) : ownReveals;
        const hides = follower ? [] : [...(hideByStep.get(beatKey) ?? [])].filter(k => !bridgeReveals.includes(k)).sort();
        const camera = resolvedCamera(cameraOf(graph, join));
        if (camera?.orientationLink && linkProblem(graph, join)) delete camera.orientationLink;
        const shape = b ? beatShape.get(beatKey) : undefined;
        if (!shape?.continues) {
          head = (numbering ? numbering.of(b) : undefined) ?? head + 1;
          const authored = authoredTitle(graph, step, head);
          stepTitle = authored.title;
          const shown = step.kind === 'copies' ? stepSamples.has(step.key) : stepPlays(beatKey);
          if (shown) joinsPlayed.add(join.id);
          if (shown && step.kind !== 'copies' && !explicit && (step.cls > 0 || head > 0)) headAddresses.set(join.id, (headAddresses.get(join.id) ?? new Set()).add(`class${step.cls + 1}:${head}`));
          if (authored.missing && shown) untitled.push(titleMissing(step.join, authored.missing));
        }
        const chained = !!shape?.continues || explicit;
        const firstHead = !shape?.continues && !firstHeadDone.has(join.id);
        const address = step.kind === 'copies' ? null : `class${step.cls + 1}:${head}`;
        const own = opts.headCameras === false || !address ? undefined : camera?.heads?.[address] ?? (head > 0 ? camera?.heads?.[String(head)] : undefined);
        if (head > 0 && !explicit) headsSeen.set(join.id, Math.max(headsSeen.get(join.id) ?? 0, head));
        const headCamera: typeof camera = own ? { ...camera, ...(own.view !== undefined ? { view: own.view } : {}), ...(own.zoom !== undefined ? { zoom: own.zoom } : {}), reason: own.reason } : camera;
        if (own?.view !== undefined && headCamera) delete headCamera.orientationLink;
        const focus = follower || explicit || (camera?.focus === null && firstHead && !own?.focus) ? undefined : focusOf(step, beatKey, false, firstHead ? 0 : 1, own?.focus);
        if (!shape?.continues) firstHeadDone.add(join.id);
        const desc = b || step.kind === 'copies' ? '' : text.body ?? '';
        const out: Json = { key: beatKey, id: beatKey, title: stepTitle, desc, stageId: stage.id, group: stage.label, ...(focus ? { focus } : {}), ...(chained ? { continues: true } : {}), ...(text.phase ? { phase: text.phase } : {}) };
        rowJoin.set(out, join.id);
        rowStep.set(beatKey, { step: step.key, first: b === 0 });
        if ((join.verb === 'prepare' || join.verb === 'inspect') && !b) out['scopedOperations'] = scopedOperations(model, samples, join.id);
        if (join.verb === 'inspect') out['inspection'] = true;
        else if (join.verb === 'actuate' && borrowsScene(join, byId)) Object.assign(out, { inspection: true, borrowed: true });
        if (join.verb === 'inspect' && join.base && join.parts?.length && step.kind === 'taught') out['inspectionTargets'] = [...(subjectByStep.get(step.key) ?? [])].sort();
        if (join.verb !== 'state' && join.sets) {
          const states = Object.keys(join.sets).flatMap(id => { const smart = byId.get(id); return smart?.verb === 'smart' ? [`${String(smartDescriptor(model.project, smart.descriptor ?? '')?.kind ?? 'smart')}|${id}`] : []; });
          if (states.length) out['stateTargets'] = states.sort();
        }
        if (camera?.cover?.focus != null) out['cover'] = { focus: focusOf(step, beatKey, true) ?? [] };
        viewEntries.push({ step: out, join, copies: step.kind === 'copies', follower: chained || step.kind === 'copies', camera: step.kind === 'copies' ? undefined : headCamera, face: faces.get(step.join) });
        const keepsView = step.kind === 'copies' && steps.at(-1)?.['stageId'] === stage.id;
        const authoredView = step.kind !== 'copies' && !!(headCamera?.view || headCamera?.orientationLink);
        const copies = step.kind === 'copies';
        cameraSlots.push({ key: beatKey, join: join.id, stage: stage.id, follower: chained || keepsView, ...(own && !chained ? { local: true as const } : {}), ...(keepsView ? { keepsView: true as const } : {}), authored: authoredView,
          ...(copies ? { copies: true as const } : {}), ...(!copies && headCamera?.orientationLink ? { link: headCamera.orientationLink.join } : {}), ...(!copies && headCamera?.zoom !== undefined ? { zoom: true as const } : {}),
          ...(!copies && focus !== undefined ? { focus: true as const } : {}), ...(!copies && camera?.protected ? { protected: true } : {}), face: faces.get(step.join) });
        steps.push(out);
        const aim = focus === undefined && !follower && !explicit && !copies ? resolveStepFocus(steps, steps.length - 1) : [];
        const unseen: Problem[] = [];
        if (aim.length && !focusHidden.has(join.id)) lintFocus(unseen, new Set(), join.id, false, [aim], shownByStep.get(beatKey) ?? shownByStep.get(step.key), membersOf, stepSamples.get(step.key), sm => scenes.states.get(sm)?.get(step.key)?.start);
        if (unseen.length) {
          focusHidden.add(join.id);
          const where = unseen.flatMap(p => p.sample ? [p.sample] : []);
          const some = unseen.some(p => !p.sample) || !where.length ? '' : ` in ${where.length === 1 ? where[0] : `${where.length} configurations, ${where[0]} among them`}`;
          warnings.push({ code: 'FOCUS_HIDDEN', warning: true, join: join.id, message: `${join.id} carries on the aim of the step before it, parts it does not show${some}: the reader would look at empty space`, alternatives: ['name its aim: camera.focus, [] for all it shows'] });
        }
        const sets = b ? [] : [...(setsByStep.get(step.key)?.values() ?? [])].map(pt => ({ id: pt.id, ...(pt.name ? { name: `${pt.copies}x ${pt.name}` } : {}), members: [...pt.sources].sort() }));
        sets.push(...[...(calloutsByStep.get(beatKey)?.values() ?? [])].map(s=>({id:s.id,name:s.name,members:[...s.members].sort()})));
        segments.push({
          kind: 'step', stepKey: beatKey, durationMs: Math.max(beatMs,...tracks.map(t=>t.startMs+t.durationMs)),
          bridgeBefore: { kind: 'bridge', durationMs: segments.length ? BRIDGE_MS : 0, visibility: { reveal: bridgeReveals, hide: hides }, tracks: [] },
          visibility: { reveal: [], hide: [] }, tracks, behaviors: {},
          focusEffective: resolveStepFocus(steps, steps.length - 1),
          ...(sets.length ? { sets } : {}),
        });
      });
      const keys = beatKeys(step);
      for (let head = 0; head < keys.length;) {
        let end = head + 1;
        while (end < keys.length && beatShape.get(elemAt(keys, end))?.continues) end++;
        const headKey = elemAt(keys, head);
        const at = samples.filter(b => rowPlays(headKey, b));
        report.push({ key: headKey, join: step.join, kind: step.kind, stage: stage.id, title: String(steps.find(s => s['key'] === headKey)?.['title'] ?? ''), beats: end - head, families: [...new Set(at.map(b => familyLabel(b.sample.family)))], samples: at.map(b => b.sample.label) });
        const after = continuation.get(join.id)?.after;
        if (after && !narrationRefused.has(join.id)) {
          const missing = at.find(b => !rowPlays(after, b));
          if (missing) { narrationRefused.add(join.id); errors.push(previousNotAdmitted(join.id, text.continues ?? '', missing.sample.label)); }
        }
        head = end;
      }
    }
    const copies=[...(patternsByStage.get(stage.steps[0]?.key??'')?.values()??[])];
    const standIns = new Map<string, { step: string; at: number[] }>();
    const now = new Map(Object.entries(pose));
    for (const seg of segments) {
      const brought = [...(((seg['bridgeBefore'] as Json)['visibility'] as Json)['reveal'] as string[]), ...((seg['tracks'] as Track[]).map(t => t.target))];
      for (const t of brought) if (toolSources.has(t) && !standIns.has(t)) standIns.set(t, { step: String(seg['stepKey']), at: now.get(toolSources.get(t)??'') ?? [0, 0, 0] });
      for (const t of seg['tracks'] as Track[]) if (t.channel === 'translation') now.set(t.target, t.to);
    }
    for (const [token, { step, at }] of standIns) {
      const id = token.slice('tmpdup|'.length), sourceTarget=toolSources.get(token)??'';
      let offset = at.map(v => (v ? -v : 0));
      if (!offset.some(v => Math.abs(v) > 1e-9)) {
        const own = segments.flatMap(seg => (seg['tracks'] as Track[]).filter(t => t.target === token && t.channel === 'translation'));
        const start = own.map(t => t.from).find(v => v.some(x => Math.abs(x) > 1e-9)) ?? own.map(t => t.to).find(v => v.some(x => Math.abs(x) > 1e-9));
        if (start) {
          offset = start.map(v => roundTo(v));
          for (const t of own) { t.from = t.from.map((v, i) => roundTo(v - (start[i] ?? 0))); t.to = t.to.map((v, i) => roundTo(v - (start[i] ?? 0))); }
        }
      }
      copies.push({id,sourceTarget,createdAtStepKey:step,copies:1,offset:offset as Vec3,columns:0,rowOffset:[0,0,0],slot:1,sources:new Set([sourceTarget]),standsFor:new Set()});
    }
    errors.push(...stageCopyProblems(stage.label, entry.visible, toolSources, copies));
    const narration=copies.map(narrationCopyRecord);
    for (const pt of copies) if (pt.layout) copyLayouts.push({ stage: stage.id, id: pt.id, step: pt.createdAtStepKey, copies: pt.copies, layout: pt.layout, grid: { offset: pt.offset, rowOffset: pt.rowOffset, columns: pt.columns } });
    stageTimelines[stage.id] = {
      version: 1, id: stage.id, label: stage.label,
      initial: { visible: [...entry.visible].sort(), pose, rotation: {}, rotationPivot: {} },
      segments,
      ...(narration.length ? { narrationDuplicates: narration } : {}),
      ...(smartRecords.get(stage.id)?.length ? { smartObjects: smartRecords.get(stage.id) } : {}),
    };
  }
  stageSmartObjects(model, stages.map(s => s.id), stageTimelines, steps,new Map(stages.map(stage=>[stage.id,scenes.initials.get(stage.steps[0]?.key??'')??new Map<string,string>()])));
  errors.push(...rowAdmissionProblems(model, samples, { firstRow: String(steps[0]?.['key'] ?? ''), beatKeys, stepSamples, motion, plannedRows, tracksByStep, beatShape, toolSources }));
  const contexts = contextRecords(model, contextSteps);
  for (const { stage, record } of contexts) {
    const timeline = stageTimelines[stage];
    if (timeline) timeline['smartObjects'] = [...((timeline['smartObjects'] as Json[] | undefined) ?? []), record];
  }
  if (!opts.familyAlone) errors.push(...unknownCameraHeads(graph, joinsPlayed, foldedCameras, headAddresses, headsSeen));
  for (const p of applyStepViews(viewEntries, graph.presentation.home, { chapters: graph.presentation.chapters, admission: report })) (p.warning ? warnings : errors).push(p);
  const carts = unitCarts(model, samples, atomOf, new Map(steps.map((st, i) => [String(st['key']), i])));
  const cartIds = new Set(carts.map(cart => String(cart['id'])));
  for (const [stepKey, units] of appearing) {
    const segment = Object.values(stageTimelines).flatMap(t => t['segments'] as Json[]).find(seg => seg['stepKey'] === stepKey);
    const named = [...units].map(([unit, name]) => ({ id: unitCartId(unit), name })).filter(entry => cartIds.has(entry.id)).sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
    if (segment && named.length) segment['sets'] = [...((segment['sets'] as Json[] | undefined) ?? []), ...named];
  }
  const doc: Json = {
    version: 2, _rev: graph.rev, format: SEQUENCE_FORMAT, dataset: graph.dataset,
    seq: {
      subassembly: graph.presentation.title ?? model.project.projectId, unit: 'mm', steps, groups, roleGroup,
      ...(carts.length ? { carts } : {}),
      timelineVersion: 1, stageOrder: stages.map(s => s.id), stageTimelines,
      authority: { version: 1, authoring: 'sequence' },
      ...(graph.covers ? { covers: graph.covers.map(entry => ({ ...entry })) } : {}),
    },
  };
  const copyViews = layoutCopyGrids(doc, copyLayouts, opts.copyViews);
  return { doc, steps: report, warnings, errors, untitled, cameraSlots, copyLayouts, copyViews, stats: { steps: steps.length, stages: stages.length, tracks: trackCount, groups: groups.length, carts: carts.length } };
}

function lintSceneJump(jumps: Problem[], model: GraphModel, step: GuideStep, sm: SampleModel, part: string, was: Vec3, at: Vec3): void {
  if (isZero(sub(was, at), 1e-6) || jumps.some(j => j.join === step.join && j.sample === sm.sample.label)) return;
  jumps.push({ code: 'SCENE_JUMP', join: step.join, sample: sm.sample.label, message: `${model.project.occ.get(part)?.name ?? part} is shown at one spot when ${step.key} starts and the step needs it at another, ${Math.round(len(sub(at, was)))} mm away, with no move between: it would jump`, alternatives: ['build it in the chapter it is used in, or use it in a later chapter'] });
}

function lintRowOrder(misordered: Problem[], step: GuideStep, sm: SampleModel, rows: readonly number[]): void {
  const back = rows.findIndex((r, i) => i > 0 && r <= (rows[i - 1] ?? -1));
  if (back > 0 && !misordered.some(p => p.join === step.join && p.sample === sm.sample.label)) misordered.push({ code: 'BATCH_ROW_ADMISSION', join: step.join, sample: sm.sample.label,
    message: `${step.key} would lay ${sm.sample.label}'s beat ${back + 1} on row ${(rows[back] ?? 0) + 1}, at or before its beat ${back} on row ${(rows[back - 1] ?? 0) + 1}, out of the order it was checked in: a beat would be dropped or replayed`,
    alternatives: ['teach the batches of a concurrent group with no other input between them', 'give the input between them a batch of its own outside the group'] });
}

function initialPoseCollisions(firstPoses: ReadonlyMap<string, ReadonlyMap<string, ReadonlyMap<SampleModel, Vec3>>>): Problem[] {
  const out: Problem[] = [];
  for (const [stage, parts] of firstPoses) for (const [part, requirements] of parts) {
    const values = [...requirements].sort(([a], [b]) => a.sample.key.localeCompare(b.sample.key));
    const first = values[0];
    if (first && values.some(([, pose]) => !isZero(sub(pose, first[1]), 1e-6))) {
      out.push({ code: 'INITIAL_POSE_COLLISION', subject: part, message: `${part} needs different initial poses in ${stage} for ${values.map(([sm]) => sm.sample.label).join(', ')}: one chapter cannot play both`, alternatives: ['use distinct occurrences or chapters for different teaching poses'] });
    }
  }
  return out;
}

function uncheckedPlayback(model: GraphModel, samples: readonly SampleModel[], played: (step: GuideStep, m: SampleModel) => (string[] | undefined)[]): Problem[] {
  const out: Problem[] = [];
  for (const step of model.steps) {
    const timelineOf = (m: SampleModel): string[] | undefined => {
      const beats = played(step, m);
      return beats.some(Boolean) ? beats.map(b => (b ?? []).join(' ; ')) : undefined;
    };
    for (const family of new Set(samples.map(m => m.sample.family))) {
      const check = model.project.checkSamples.get(family), checked = check && modelsAt(samples, [check])[0];
      if (!checked) continue;
      const reference = timelineOf(checked);
      const fam = familyLabel(family);
      for (const m of samples.filter(x => x.sample.family === family && x !== checked)) {
        const timeline = timelineOf(m);
        if (!reference && !timeline) continue;
        if (reference && timeline && JSON.stringify(timeline) === JSON.stringify(reference)) continue;
        const how = !reference ? `plays ${step.key}, which ${checked.sample.label} does not play`
          : !timeline ? `does not play ${step.key}, which ${checked.sample.label} plays`
          : `plays ${step.key} differently from ${checked.sample.label} (its moves, their motions or their behaviour)${firstDifference(reference, timeline)}`;
        const acrossBench = [checked, m].some(x => (x.operations.get(step.join) ?? []).some(op => op.fromBench));
        const alternatives = acrossBench
          ? [`build what ${step.join} moves across the bench in an earlier chapter: each chapter is its own scene, so it is taken up where it is joined, not carried there`]
          : ['select parts by a name pattern every size shares, with * where the name carries the size', 'an occurrence list (occ) that names other parts at other sizes cannot make one guide'];
        out.push({ code: 'UNCHECKED_PLAYBACK', join: step.join, sample: m.sample.label, message: `${m.sample.label} ${how}${acrossBench ? ' (it moves a body across the bench from where it was built, by a distance each size lays out differently)' : ''}. The ${fam} family is checked at ${checked.sample.label}, and every configuration of it plays the motion checked there`, alternatives });
      }
    }
  }
  return out;
}

function separatingAxes(axes: readonly string[], pairs: readonly (readonly [Readonly<Json>, Readonly<Json>])[]): Set<string> {
  const told = (axis: string, [a, b]: readonly [Readonly<Json>, Readonly<Json>]): boolean => String(a[axis] ?? '') !== String(b[axis] ?? '');
  const chosen = new Set<string>();
  for (let open = [...pairs]; ;) {
    const best = axes.map(axis => ({ axis, n: open.filter(pair => told(axis, pair)).length })).reduce((a, b) => b.n > a.n ? b : a, { axis: '', n: 0 });
    if (!best.n) return chosen;
    chosen.add(best.axis);
    open = open.filter(pair => !told(best.axis, pair));
  }
}

const trackCollision = (what: string): Problem => ({ code: 'TRACK_COLLISION', message: `${what}: one occurrence plays one motion` });

function lintFocus(errors: Problem[], reported: Set<string>, join: string, cover: boolean, refs: readonly (readonly string[])[], shown: ReadonlyMap<SampleModel, ReadonlySet<string>> | undefined,
  membersOf: ReadonlyMap<string, readonly string[]>, displays: ReadonlySet<string> | undefined, sceneStartOf: (sm: SampleModel) => { has(target: string): boolean } | undefined): void {
  const union = new Set([...(shown?.values() ?? [])].flatMap(parts => [...parts]));
  refs.forEach((keys, i) => {
    if (keys.length && !keys.some(k => union.has(k) || (membersOf.get(k) ?? []).some(m => union.has(m))) && !reported.has(join)) {
      reported.add(join);
      errors.push({ code: 'FOCUS_HIDDEN', join, message: `camera.focus[${i}] of ${join} frames parts the step does not show: the reader would look at empty space`, alternatives: ['focus a part or result the step shows', 'remove camera.focus to carry on the aim of the step before it'] });
    }
  });
  for (const [sm, visible] of shown ?? []) {
    if (!displays?.has(sm.sample.key)) continue;
    const sceneStart = sceneStartOf(sm);
    const configured = refs.flat().flatMap(k => membersOf.get(k) ?? [k]).filter(k => sampleHasOccurrence(sm.sample,k.slice(4))||sceneStart?.has(k));
    const identity = `${join}|${sm.sample.key}|${cover}`;
    if (refs.length && !configured.some(k => visible.has(k)) && !reported.has(identity)) {
      reported.add(identity);
      errors.push({ code: 'FOCUS_HIDDEN', join, sample: sm.sample.label, message: `camera.${cover ? 'cover.focus' : 'focus'} of ${join} resolves no visible subject in ${sm.sample.label}: the reader would look at empty space`, alternatives: ['focus parts or results covering every configuration that plays the step', 'remove camera.focus to carry on the aim of the step before it'] });
    }
  }
}

function lintContinuation(errors: Problem[], warnings: Problem[], graph: Graph, join: string, continued: string | undefined, prior: string | undefined, rests: ReadonlyMap<string, string>): void {
  const text = presentationOf(graph, join);
  if (text.continues && !continued) errors.push({ code: 'NARRATION_CONTINUATION_INVALID', join, message: `${join} continues ${text.continues}, which must be the join emitted just before it in its chapter${prior ? ` (it follows ${prior})` : ''}` });
  if (!continued) return;
  let owner = continued;
  const seen = new Set<string>();
  while (!seen.has(owner)) {
    seen.add(owner);
    const parent = presentationOf(graph, owner).continues;
    if (!parent) break;
    owner = parent;
  }
  const ignoredView = text.camera && (text.camera.view !== undefined || text.camera.zoom !== undefined || text.camera.orientationLink
    || Object.values(text.camera.heads ?? {}).some(head => head.view !== undefined || head.zoom !== undefined));
  if (ignoredView) warnings.push({ code: 'CONTINUATION_CAMERA_IGNORED', warning: true, join,
    message: `${join} inherits ${owner}'s page view and zoom, so its own playback view declarations are ignored. Its own focus remains available.`,
    alternatives: [`set-camera ${join} camera: null`, `set-camera ${owner}`, `set-narration ${join} continues: null`] });
  const ownRest = rests.get(join), pageRest = rests.get(owner);
  if (ownRest && pageRest && ownRest !== pageRest) warnings.push({ code: 'CONTINUATION_REST_FACE_CHANGED', warning: true, join,
    message: `${join} declares rest face ${ownRest}, but its continued page keeps ${owner}'s ${pageRest} camera ground. Use the same physical bench face or give this real operation an independent page.`,
    alternatives: [`keep rest face ${pageRest}`, `set-narration ${join} continues: null`] });
}

function lintFoldedHeads(warnings: Problem[], reported: Set<string>, graph: Graph, join: Join, cls: number, folded: readonly number[]): void {
  const heads = presentationOf(graph, join.id).heads;
  for (const h of folded) {
    const title = heads?.[h - 1];
    if (title && !reported.has(`${join.id}|heads[${h - 1}]`) && reported.add(`${join.id}|heads[${h - 1}]`)) warnings.push({ code: 'HEAD_FOLDED', warning: true, join: join.id, message: `heads[${h - 1}] of ${join.id} ("${title}") titled a copy that now goes in staggered in the step before it, so it titles nothing: remove it. Once its heads title only its displayed steps, heads and camera.heads number those steps`, alternatives: [`set-text ${join.id} heads`] });
    for (const address of [String(h), `class${cls + 1}:${h}`]) if (cameraOf(graph, join)?.heads?.[address] && !reported.has(`${join.id}|${address}`)) {
      reported.add(`${join.id}|${address}`);
      warnings.push({ code: 'HEAD_FOLDED', warning: true, join: join.id, message: `camera.heads.${address} of ${join.id} framed a copy that now goes in staggered in the step before it, so it frames nothing: remove it`, alternatives: [`remove camera.heads.${address}`] });
    }
  }
}

const titleMissing = (join: string, missing: string): Problem => ({ code: 'TITLE_MISSING', join, message: `${join} has no authored title for its ${missing === 'title' ? 'first step' : missing === 'copies' ? 'remaining copies step' : `step ${missing}`}: a step title is always authored, never generated`, alternatives: [`set-text ${join} ${missing.replace(/\[\d+\]$/, '')}`] });

const previousNotAdmitted = (join: string, continues: string, sample: string): Problem => ({ code: 'NARRATION_PREVIOUS_NOT_ADMITTED', join, sample, message: `${join} continues ${continues}, whose step just before it ${sample} does not play: a continued step needs the step it continues wherever it plays` });

function stageCopyProblems(stage: string, visible: ReadonlySet<string>, toolSources: ReadonlyMap<string, string>, copies: readonly { layout?: CopyLayout | undefined; copies: number; createdAtStepKey: string }[]): Problem[] {
  const out: Problem[] = [];
  for (const t of visible) if (toolSources.has(t)) out.push({ code: 'TOOL_ACROSS_STAGES', message: `a tool's stand-in (${t.slice('tmpdup|'.length)}) is still in place when ${stage} starts: a tool is taken out in the stage it is put in` });
  for (const pt of copies) if (pt.layout) {
    const message = authoredCopyGridProblem(pt.layout, pt.copies);
    if (message) out.push({code: 'COPY_LAYOUT_INVALID', message: `${pt.createdAtStepKey}: ${message}`});
  }
  return out;
}

function rowAdmissionProblems(model: GraphModel, samples: readonly SampleModel[], built: {
  firstRow: string; beatKeys: (step: GuideStep) => string[]; stepSamples: ReadonlyMap<string, ReadonlySet<string>>; motion: ReadonlyMap<string, ReadonlyMap<SampleModel, unknown>>
  plannedRows: ReadonlyMap<string, ReadonlyMap<SampleModel, { movers: ReadonlySet<string>; continues: boolean }>>; tracksByStep: ReadonlyMap<string, readonly Track[]>
  beatShape: ReadonlyMap<string, { continues: boolean }>; toolSources: ReadonlyMap<string, string>
}): Problem[] {
  const { firstRow, stepSamples, motion, plannedRows, tracksByStep, beatShape, toolSources } = built, out: Problem[] = [];
  for (const step of model.steps) {
    const keys = built.beatKeys(step);
    for (const sm of samples) {
      if (!stepSamples.get(step.key)?.has(sm.sample.key)) continue;
      const plays = (k: string): boolean => !!motion.get(k)?.has(sm);
      const occOf = (target: string): string => {const source=toolSources.get(target)??target;return source.startsWith('occ|')?source.slice('occ|'.length):'';};
      const own = (k: string) => plannedRows.get(k)?.get(sm);
      let reason = '';
      const wrong = keys.findIndex((k, r) => {
        if (!plays(k)) {
          if (!motion.get(k)?.size) return false;
          if (k === firstRow) { reason = 'the guide\'s first row is shown wherever the guide is'; return true; }
          if ((tracksByStep.get(k) ?? []).some(t => sampleHasOccurrence(sm.sample,occOf(t.target)))) { reason = 'a part another configuration moves there is in it'; return true; }
          return false;
        }
        const mine = own(k);
        const foreign = [...(plannedRows.get(k) ?? [])].flatMap(([other, plan]) => other === sm ? [] : [...plan.movers]).find(p => sampleHasOccurrence(sm.sample,p) && !mine?.movers.has(p));
        if (foreign) { reason = `another configuration moves its ${model.project.occ.get(foreign)?.name ?? foreign} there, which its own plan moves on another row`; return true; }
        if (mine && r > 0 && !!beatShape.get(k)?.continues !== mine.continues) { reason = mine.continues ? 'its own plan continues a step there, where the row heads a step of its own' : 'its own plan starts a step there, where the row continues the step before'; return true; }
        let at = r;
        while (at > 0 && beatShape.get(keys[at] as string)?.continues) if (plays(keys[--at] as string)) return false;
        if (at !== r) { reason = 'it plays the row as a follower of a head it does not play'; return true; }
        return false;
      });
      if (wrong < 0) continue;
      out.push({ code: 'BATCH_ROW_ADMISSION', join: step.join, sample: sm.sample.label,
        message: `the Builder would show ${sm.sample.label} row ${wrong + 1} of ${step.key} as laid out over the configurations (${reason}): it would stop on, or replay, another configuration's work`,
        alternatives: ['start the guide with a step every configuration plays, before a batch only some of them play', 'teach the inputs only some configurations play in a batch of their own, after the inputs every configuration plays'] });
    }
  }
  return out;
}

function unknownCameraHeads(graph: Graph, played: ReadonlySet<string>, folded: ReadonlySet<string>, headAddresses: ReadonlyMap<string, ReadonlySet<string>>, headsSeen: ReadonlyMap<string, number>): Problem[] {
  const out: Problem[] = [];
  for (const join of graph.joins) if (played.has(join.id)) for (const n of Object.keys(cameraOf(graph, join)?.heads ?? {})) {
    if (folded.has(`${join.id}|${n}`)) continue;
    if (!/^[0-9]+$/.test(n)) {
      const shown = [...headAddresses.get(join.id) ?? []].sort();
      if (!shown.includes(n)) out.push({ code: 'CAMERA_HEAD_UNKNOWN', join: join.id, message: `camera.heads.${n} of ${join.id} names a head it does not display: it displays ${shown.length ? shown.join(', ') : 'no head of a further identity class'}`, alternatives: [...shown.map(a => `camera.heads.${a}`), `remove camera.heads.${n}`] });
      continue;
    }
    if (Number(n) > (headsSeen.get(join.id) ?? 0)) out.push({ code: 'CAMERA_HEAD_UNKNOWN', join: join.id, message: `camera.heads.${n} of ${join.id} names a head it does not display: it shows ${headsSeen.get(join.id) ?? 0} later head${(headsSeen.get(join.id) ?? 0) === 1 ? '' : 's'} after its first step`, alternatives: ['name a head by its number in heads, from 1', `remove camera.heads.${n}`] });
  }
  return out;
}

interface CopyLayoutEntry { stage: string; id: string; step: string; copies: number; layout: CopyLayout; grid: CopyGrid }

export function layoutCopyGrids(doc: Json, layouts: readonly CopyLayoutEntry[], views?: Readonly<Record<string, readonly number[]>>): Record<string, number[]> {
  const seq = doc['seq'] as Json, steps = seq['steps'] as Json[], timelines = seq['stageTimelines'] as Record<string, Json>;
  const used: Record<string, number[]> = {};
  for (const entry of layouts) {
    const record = ((timelines[entry.stage]?.['narrationDuplicates'] ?? []) as Json[]).find(r => r['id'] === entry.id);
    if (!record) continue;
    let q: number[] | undefined;
    if (views) { const named = views[entry.step]; if (named) q = [...named]; }
    else {
      const index = steps.findIndex(st => st['key'] === entry.step);
      const view = index < 0 ? null : effectiveView(steps, index);
      if (view?.r?.length === 4) q = viewRotation(view);
    }
    const laid = entry.layout.authored ?? (q ? copyGridFor(entry.layout, entry.copies, q) : null);
    const grid: CopyGrid = laid ?? entry.grid;
    if (q && laid) used[entry.step] = q;
    Object.assign(record, { offset: grid.offset });
    if(grid.columns>0)Object.assign(record,{rowOffset:grid.rowOffset,columns:grid.columns});
    else for(const field of ['columns','rowOffset','slot'])delete record[field];
  }
  return used;
}

function unitCartId(unit: string): string {
  return 'unit_' + [...unit].map(ch => /[A-Za-z0-9]/.test(ch) ? ch : `_${(ch.codePointAt(0) ?? 0).toString(16)}_`).join('');
}

function unitCarts(model: GraphModel, samples: readonly SampleModel[], atomOf: ReadonlyMap<string, string>, stepOrder: ReadonlyMap<string, number>): Json[] {
  const unitsOfAtom = new Map<string, Set<string>>(), unitsOfPart = new Map<string, Set<string>>(), label = new Map<string, string>();
  const events = new Map<string, Map<string, { add: Set<string>; parts: Set<string>; nest: Set<string> }>>();
  const event = (unit: string, step: string): { add: Set<string>; parts: Set<string>; nest: Set<string> } => {
    let byStep = events.get(unit);
    if (!byStep) { byStep = new Map(); events.set(unit, byStep); }
    let e = byStep.get(step);
    if (!e) { e = { add: new Set(), parts: new Set(), nest: new Set() }; byStep.set(step, e); }
    return e;
  };
  for (const sm of samples) {
    const remainders = new Map([...sm.nodes.values()].filter(n => n.join.verb === 'given' && !n.join.parts?.length).flatMap(n => n.instances.map(i => [i.id, i.startParts] as const)));
    const introduced = new Set<string>();
    for (const id of model.walk) {
      const node = sm.nodes.get(id);
      if (!node?.exists || node.join.verb === 'given' || node.join.verb === 'reference') continue;
      const step = model.steps.find(st => st.join === id && stepOrder.has(st.key))?.key;
      if (!step) continue;
      for (const inst of node.instances) {
        if (node.join.name) label.set(inst.id, node.join.name);
        const existing = introduced.has(inst.id) ? [] : remainders.get(inst.id) ?? [];
        introduced.add(inst.id);
        const own = [...existing, ...(inst.id.startsWith(`${id}#`) ? inst.startParts : []), ...inst.arrivals.filter(a => a.kind !== 'unit' && !stateMove(a)).flatMap(a => a.occ)];
        for (const p of own) {
          const atom = atomOf.get(p);
          if (!atom) continue;
          const units = unitsOfAtom.get(atom) ?? new Set<string>();
          units.add(inst.id);
          unitsOfAtom.set(atom, units);
          const owners = unitsOfPart.get(p) ?? new Set<string>();
          owners.add(inst.id);
          unitsOfPart.set(p, owners);
          event(inst.id, step).add.add(atom);
          event(inst.id, step).parts.add(p);
        }
        for (const a of inst.arrivals) if (a.kind === 'unit' && a.unit && a.unit !== inst.id) event(inst.id, step).nest.add(a.unit);
      }
    }
  }
  const steps = (unit: string): [string, { add: string[]; nest: string[] }][] => [...events.get(unit) ?? []]
    .sort(([a], [b]) => (stepOrder.get(a) ?? 0) - (stepOrder.get(b) ?? 0))
    .map(([step, e]) => [step, {
      add: [
        ...[...e.add].filter(atom => unitsOfAtom.get(atom)?.size === 1),
        ...[...e.parts].filter(p => !isStandIn(p) && (unitsOfAtom.get(atomOf.get(p) ?? '')?.size ?? 0) > 1 && unitsOfPart.get(p)?.size === 1).map(key),
      ].sort(),
      nest: [...e.nest].filter(child => events.has(child)),
    }]);
  const kept = new Set<string>();
  for (let changed = true; changed;) {
    changed = false;
    for (const unit of events.keys()) {
      if (kept.has(unit) || !label.has(unit)) continue;
      if (steps(unit).some(([, e]) => e.add.length || e.nest.some(child => kept.has(child)))) { kept.add(unit); changed = true; }
    }
  }
  return [...kept].map(unit => ({ id: unitCartId(unit), label: label.get(unit) ?? unit, unit: true,
    history: steps(unit).flatMap(([step, e]) => {
      const nest = e.nest.filter(child => kept.has(child)).map(unitCartId).sort();
      return e.add.length || nest.length ? [{ step, ...(e.add.length ? { add: e.add } : {}), ...(nest.length ? { nest } : {}) }] : [];
    }) }));
}

const PREPARE_COLOR = '#ff2d20';
const faceGroupFiles = new Map<string, Record<string, { geometry: string; mesh: number }>>();
function faceGroupsOf(model: GraphModel): Record<string, { geometry: string; mesh: number }> {
  const file = path.join(projectFolder(model.project.root || BUILDER_ROOT, model.project.dataset), 'face_groups.json');
  let groups = faceGroupFiles.get(file);
  if (!groups) {
    try { groups = (JSON.parse(fs.readFileSync(file, 'utf8')) as { groups?: Record<string, { geometry: string; mesh: number }> }).groups ?? {}; } catch { groups = {}; }
    faceGroupFiles.set(file, groups);
  }
  return groups;
}

function scopedOperations(model: GraphModel, samples: readonly SampleModel[], id: string): Json[] {
  const groups = faceGroupsOf(model);
  const join = model.graph.joins.find(j => j.id === id);
  const dimensions = new Set(model.project.space.dimensions.map(d => d.id));
  const out: Json[] = [];
  for (const op of join?.operations ?? []) {
    const targets = new Set<string>(), configs: Json[] = [], highlights = new Map<string, Json>();
    const seenConfigs = new Set<string>();
    for (const sm of samples) {
      const here = (sm.nodes.get(id)?.preparation ?? []).filter(p => p.id === op.id);
      if (!here.length) continue;
      const config = Object.fromEntries(Object.entries(sm.sample.params).filter(([axis]) => !dimensions.has(axis) || Object.hasOwn(op.when ?? {}, axis)));
      const identity = JSON.stringify(Object.entries(config).sort(([a], [b]) => a.localeCompare(b)));
      if (!seenConfigs.has(identity)) { configs.push(config); seenConfigs.add(identity); }
      for (const prep of here) for (const [target, names] of prep.faces) {
        targets.add(key(target));
        const geometry = model.project.occ.get(target)?.geomId;
        for (const name of names) {
          const group = groups[name];
          if (!group || group.geometry !== geometry) continue;
          highlights.set(`${target}|${name}`, { target: key(target), geometry: group.geometry, mesh: group.mesh, group: name, color: PREPARE_COLOR, ...(op.through ? { through: true } : {}) });
        }
      }
    }
    if (targets.size) out.push({ id: op.id, targets: [...targets], when: { configs }, faceHighlights: [...highlights.values()] });
  }
  return out;
}

const beatKeyOf = (planKey: string, beat: number): string => beat ? `${planKey}_b${beat + 1}` : planKey;

function rotationTrack(id: string, part: string, op: Operation, fromAngle: number, toAngle: number, beatMs: number): Track {
  const hinge = op.hinge as NonNullable<Operation['hinge']>;
  const mid = Math.abs(toAngle - fromAngle) >= HALF_TURN_RAD ? quaternion(hinge.axis, (fromAngle + toAngle) / 2 * 180 / Math.PI) : undefined;
  return {
    id, target: key(part), channel: 'rotation', startMs: 0, durationMs: beatMs,
    from: quaternion(hinge.axis, fromAngle * 180 / Math.PI), to: quaternion(hinge.axis, toAngle * 180 / Math.PI),
    ...(mid ? { mid } : {}),
    pivot: r3(hinge.origin), pivotFrame: { target: key(hinge.part), point: r3(hinge.local) }, slot: 0,
  };
}

function stageSmartObjects(model: GraphModel, order: readonly string[], timelines: Record<string, Json>, steps: Json[],initials:ReadonlyMap<string,ReadonlyMap<string,string>>): void {
  const smart = model.graph.joins.filter(j => j.verb === 'smart');
  if (!smart.length) return;
  const byToken = new Map(smart.map(j => [smartTargetOf(model, j), j]));
  const seen = new Set<string>(), taken = new Set(byToken.keys());
  const collect = (value: unknown, out: Set<string>): void => {
    if (typeof value === 'string') { if (byToken.has(value)) out.add(value); return; }
    if (Array.isArray(value)) { for (const v of value) collect(v, out); return; }
    if (value && typeof value === 'object') for (const v of Object.values(value)) collect(v, out);
  };
  const rename = (value: unknown, map: ReadonlyMap<string, string>): unknown => {
    if (typeof value === 'string') return map.get(value) ?? value;
    if (Array.isArray(value)) return value.map(v => rename(v, map));
    if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, rename(v, map)]));
    return value;
  };
  order.forEach((stageId, n) => {
    const timeline = timelines[stageId];
    if (!timeline) return;
    const records = (timeline['smartObjects'] as Json[] | undefined) ?? [];
    const own = steps.filter(st => st['stageId'] === stageId);
    const found = new Set<string>();
    collect(Object.fromEntries(Object.entries(timeline).filter(([k]) => k !== 'smartObjects')), found);
    collect(own, found);
    for (const r of records) found.add(smartTarget(String(r['kind']), String(r['id'])));
    const map = new Map<string, string>(), out: Json[] = [];
    for (const token of [...found].sort()) {
      const join = byToken.get(token);
      if (!join) continue;
      const kind = token.slice(0, token.indexOf('|'));
      let id = join.id;
      if (seen.has(join.id)) {
        const base = `${join.id}-${n + 1}`;
        id = base;
        for (let more = 2; taken.has(smartTarget(kind, id)); more++) id = `${base}-${more}`;
      }
      seen.add(join.id);
      taken.add(smartTarget(kind, id));
      if (id !== join.id) map.set(token, smartTarget(kind, id));
      const record = records.find(r => r['id'] === join.id);
      out.push(record ? { ...record, id } : { id, kind, descriptor: join.descriptor ?? '', initialState: initials.get(stageId)?.get(join.id) ?? join.initial ?? '', stepStates: {} });
    }
    if (map.size) {
      for (const [k, v] of Object.entries(timeline)) if (k !== 'smartObjects') timeline[k] = rename(v, map);
      for (const st of own) for (const [k, v] of Object.entries(st)) st[k] = rename(v, map);
    }
    const views=records.filter(r=>!byToken.has(smartTarget(String(r['kind']),String(r['id']))));
    if (out.length||views.length) timeline['smartObjects'] = [...out,...views];
  });
}

interface HeadNumbering { of: (row: number) => number | undefined; folded: number[]; authored: ReadonlySet<number> }

interface Place { key: string; batch?: number; input: number; segment: number; phase: number }
function placesOf(plan: readonly Beat[]): Place[] {
  const seen = new Map<string, number>();
  return plan.map(beat => {
    const input = beat.moves[0]?.input ?? 0;
    if (beat.slot) return { key: `batch|${beat.slot.batch}`, batch: beat.slot.batch, input, segment: beat.slot.segment, phase: beat.slot.phase };
    const key = `input|${input}`, phase = seen.get(key) ?? 0;
    seen.set(key, phase + 1);
    return { key, input, segment: 0, phase };
  });
}

function contextRecords(model: GraphModel, steps: ReadonlyMap<string, { stage: string; join: string; samples: SampleModel[] }>): { stage: string; record: Json }[] {
  const out: { stage: string; record: Json }[] = [];
  const dimensions = new Set(model.project.space.dimensions.map(d => d.id));
  for (const { stage, join, samples } of steps.values()) {
    const declared = model.graph.joins.find(j => j.id === join)?.context;
    if (!declared?.generator || !declared.region) continue;
    const resolved = samples.flatMap(sm => { const c = sm.nodes.get(join)?.context?.participants.find(p=>p.kind==='generated'); return c?.kind==='generated' ? [{ params: sm.sample.params, input: c.frame.input }] : []; });
    const clashes = (axes: string[]): number => resolved.reduce((n, a, i) => n + resolved.slice(i + 1).filter(b => axes.every(axis => String(a.params[axis]) === String(b.params[axis])) && JSON.stringify(a.input) !== JSON.stringify(b.input)).length, 0);
    const axes = Object.values(FRAME_HOST_AXES).filter(axis => model.project.space.axes.some(a => a.id === axis));
    const candidates = model.project.space.axes.map(a => a.id).filter(axis => !dimensions.has(axis) && !axes.includes(axis));
    while (clashes(axes) && candidates.length) {
      const best = candidates.reduce((b, axis) => clashes([...axes, axis]) < clashes([...axes, b]) ? axis : b);
      axes.push(best); candidates.splice(candidates.indexOf(best), 1);
    }
    const inputs = new Map<string, { when: Record<string, string[]>; input: Json }>();
    for (const r of resolved) {
      const id = JSON.stringify(r.input);
      const entry = inputs.get(id) ?? { when: Object.fromEntries(axes.map(axis => [axis, [] as string[]])), input: r.input as unknown as Json };
      for (const axis of axes) { const v = String(r.params[axis] ?? ''); if (!(entry.when[axis] as string[]).includes(v)) (entry.when[axis] as string[]).push(v); }
      inputs.set(id, entry);
    }
    const context: FrameContextSpec = {
      region: declared.region, ...(declared.standoff ? { standoff: declared.standoff } : {}), ...(declared.subjects ? { subjects: declared.subjects } : {}),
      inputs: [...inputs.values()].map(e => ({ when: Object.fromEntries(Object.entries(e.when).map(([k, v]) => [k, [...v].sort()])), input: e.input as unknown as FrameContextSpec['inputs'][number]['input'] })),
    };
    out.push({ stage, record: { id: join, kind: FRAME_CONTEXT_KIND, descriptor: FRAME_CONTEXT_GENERATOR, role: 'narration', ...(declared.buildCells?{buildCells:declared.buildCells}:{}), initialState: declared.subjects?.length ? 'subject' : 'context', stepStates: {}, context } });
  }
  return out;
}

export function firstDifference(reference: readonly string[], timeline: readonly string[]): string {
  const at = Array.from({ length: Math.max(reference.length, timeline.length) }, (_, i) => i).find(i => reference[i] !== timeline[i]);
  if (at === undefined) return '';
  const cut = (text: string | undefined): string => text === undefined ? 'nothing' : text.length > 240 ? `${text.slice(0, 240)}...` : text;
  return `: beat ${at + 1} plays "${cut(timeline[at])}" here against "${cut(reference[at])}"`;
}

function beatTimeline(beat: Beat): string[] {
  return beat.moves.map((move, slot) => `${slot}:${move.at??0}:${move.kind}:${[...new Set(move.ops.map(op => operationSignature(op, move.phase)))].sort().join(' + ')}`);
}

function focusRef(model: GraphModel, ref: Ref): string[] {
  const smart = 'result' in ref ? model.graph.joins.find(j => j.id === ref.result && j.verb === 'smart') : undefined;
  if (smart) return [smartTargetOf(model, smart)];
  if ('result' in ref) {
    const within = ref.in;
    return [...new Set(model.samples.flatMap(sm => (sm.nodes.get(ref.result)?.instances ?? []).filter(inst => !within || inst.origin.some(id => resolveSelector(model.project, model.graph, sm.sample, { name: '*', in: within }).includes(id))).flatMap(inst => inst.partsAfter).map(key)))];
  }
  const out = new Set<string>();
  for (const b of model.samples) for (const id of resolveSelector(model.project, model.graph, b.sample, ref.part)) out.add(key(id));
  return [...out];
}

function reconcileTransform(kept: Track, other: Track): string | null {
  if (kept.xf && other.xf && kept.xf !== other.xf) return `plays in two different transforms (${kept.xf}, ${other.xf})`;
  if (kept.xf === undefined && other.xf !== undefined) kept.xf = other.xf;
  if (!other.behaviors) return null;
  const plain = [kept, other].some(t => t.behaviors?.['staggerMs'] !== undefined && !t.behaviors['magazine']);
  const merged: Json = { ...other.behaviors, ...(kept.behaviors ?? {}) };
  kept.behaviors = plain ? Object.fromEntries(Object.entries(merged).filter(([k]) => k !== 'magazine' && k !== 'manualOrder' && k !== 'participantOrder')) : merged;
  return null;
}

export function unifyTransforms(beatKey: string, tracks: Track[]): string | null {
  const node = (t: Track): string => `${t.cfg ?? ''}\u0000${t.xf ?? ''}`;
  const parent = new Map<string, string>();
  const find = (x: string): string => { let r = x; while (parent.get(r) !== r) r = parent.get(r) ?? r; parent.set(x, r); return r; };
  const trained = tracks.filter(t => t.xf !== undefined);
  for (const t of trained) if (!parent.has(node(t))) parent.set(node(t), node(t));
  const byTarget = new Map<string, string>();
  for (const t of trained) {
    const phase=`${t.target}|${t.startMs}|${t.durationMs}`;
    const seen = byTarget.get(phase);
    if (seen === undefined) { byTarget.set(phase, node(t)); continue; }
    const a = find(seen), b = find(node(t));
    if (a !== b) parent.set(b, a);
  }
  const classes = new Map<string, Set<string>>();
  for (const n of parent.keys()) { const r = find(n); classes.set(r, (classes.get(r) ?? new Set()).add(n)); }
  for (const members of classes.values()) {
    const perCfg = new Map<string, string>();
    for (const n of members) {
      const [cfg = '', xf = ''] = n.split('\u0000');
      const other = perCfg.get(cfg);
      if (other !== undefined && other !== xf) return `${beatKey} plays ${other} and ${xf} as one train at one configuration and as two at another`;
      perCfg.set(cfg, xf);
    }
  }
  const names = new Map<string, string>(), used = new Map<string, Set<string>>();
  const ordered = [...classes].map(([root, members]) => ({ root, cfgs: [...new Set([...members].map(n => n.split('\u0000')[0] ?? ''))], raw: [...new Set([...members].map(n => n.split('\u0000')[1] ?? ''))].sort() }))
    .sort((a, b) => (a.raw[0] ?? '') < (b.raw[0] ?? '') ? -1 : (a.raw[0] ?? '') > (b.raw[0] ?? '') ? 1 : 0);
  for (const { root, cfgs, raw } of ordered) {
    const free = (n: string): boolean => cfgs.every(cfg => !used.get(cfg)?.has(n));
    let name = raw.find(free);
    for (let k = 2; name === undefined; k++) if (free(`${raw[0] ?? `xf_${beatKey}`}_${k}`)) name = `${raw[0] ?? `xf_${beatKey}`}_${k}`;
    for (const cfg of cfgs) used.set(cfg, (used.get(cfg) ?? new Set()).add(name));
    names.set(root, name);
  }
  for (const t of trained) { const name = names.get(find(node(t))); if (name !== undefined) t.xf = name; }
  return null;
}

export function scheduleSlots(beatKey: string, tracks: Track[]): string | null {
  if(tracks.some(t=>t.startMs>0)){
    const windows=new Map<string,Track[]>();
    for(const t of tracks){const k=`${t.startMs}|${t.durationMs}`;windows.set(k,[...(windows.get(k)??[]),t]);}
    for(const window of windows.values()){
      const shifted=window.map(t=>({...t,startMs:0})),failure=scheduleSlots(beatKey,shifted);if(failure)return failure;
      for(const [i,t] of window.entries()){const next=shifted[i];if(next){if(next.slot!==undefined)t.slot=next.slot;else delete t.slot;if(next.set!==undefined)t.set=next.set;if(next.xf!==undefined)t.xf=next.xf;}}
    }
    return null;
  }
  const parent = new Map<string, string>();
  const find = (x: string): string => { let r = x; while (parent.get(r) !== r) r = parent.get(r) ?? r; parent.set(x, r); return r; };
  const unite = (a: string, b: string): void => { const ra = find(a), rb = find(b); if (ra !== rb) parent.set(rb, ra); };
  const moving = tracks.filter(t => t.set !== undefined);
  for (const t of moving) if (!parent.has(t.target)) parent.set(t.target, t.target);
  const byCfg = new Map<string, Map<number, string[]>>();
  for (const t of moving) {
    const slots = byCfg.get(t.cfg ?? '') ?? new Map<number, string[]>();
    slots.set(t.slot ?? 0, [...(slots.get(t.slot ?? 0) ?? []), t.target]);
    byCfg.set(t.cfg ?? '', slots);
  }
  for (const slots of byCfg.values()) for (const targets of slots.values()) for (const t of targets) unite(targets[0] ?? t, t);
  const after = new Map<string, Set<string>>();
  for (const slots of byCfg.values()) {
    const firsts = [...slots.keys()].sort((a, b) => a - b).map(k => slots.get(k)?.[0] ?? '');
    const order = firsts.map(find);
    for (let i = 0; i < order.length; i++) for (let j = i + 1; j < order.length; j++) {
      if (order[i] === order[j]) return firsts[j] ?? null;
      after.set(order[i] as string, new Set([...(after.get(order[i] as string) ?? []), order[j] as string]));
    }
  }
  const moves = [...new Set([...parent.keys()].map(find))];
  const level = new Map<string, number>(), state = new Map<string, 'open' | 'done'>();
  let cycle: string | null = null;
  const before = new Map<string, string[]>();
  for (const [m, later] of after) for (const l of later) before.set(l, [...(before.get(l) ?? []), m]);
  const depth = (m: string): number => {
    if (state.get(m) === 'done') return level.get(m) ?? 0;
    if (state.get(m) === 'open') { cycle ??= m; return 0; }
    state.set(m, 'open');
    const d = Math.max(-1, ...(before.get(m) ?? []).map(depth)) + 1;
    state.set(m, 'done'); level.set(m, d);
    return d;
  };
  for (const m of moves) depth(m);
  if (cycle) return cycle;
  for (const t of tracks) {
    if (!parent.has(t.target)) continue;
    const old = t.slot ?? 0, next = level.get(find(t.target)) ?? old;
    if (old === next) continue;
    if (t.set === `mv_${beatKey}_${old}` || t.set?.startsWith(`mv_${beatKey}_${old}_held`)) t.set = `mv_${beatKey}_${next}${t.set.slice(`mv_${beatKey}_${old}`.length)}`;
    if (t.slotSet === `mv_${beatKey}_${old}`) t.slotSet = `mv_${beatKey}_${next}`;
    if (t.xf === `xf_${beatKey}_${old}` && !t.behaviors?.['staggerMs']) t.xf = `xf_${beatKey}_${next}`;
    t.slot = next;
  }
  return null;
}
