import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { buildOverrideToken } from '../../core/build-lanes.js';
import { contextGenerator } from '../../core/project-plugins.js';
import { type GizmoFace, viewTurn } from '../../core/gizmo-views.ts';
import '../builder_contexts.ts';
import { at as elemAt } from '../checked.ts';
import { projectFolder } from '../dataset_documents.ts';
import { effectiveView } from './camera_check.ts';
import { cleanDisplayName, displayCase, singularName } from './copy.ts';
import { groundFacesOf, restFaces } from './ground.ts';
import { type CopyGrid, type CopyLayout, type GuideStep, type StepState, authoredCopyGridProblem, bodyName, copyGridFor, guideScenes, narrationCopyRecord, stepAdmission } from './guide.ts';
import { type Graph, type Join, type Problem, type Ref, type Teaching, STACK_SPREAD_MM, benchInspection, borrowsScene, cameraOf, cameraOwnsView, continuationOwner, dimensionValues, literalOf, presentationOf, resolvedCamera, teachingOf } from './model.ts';
import { type Beat, type Operation, type Phase, type StepRowLayout, copyTrains, copyTrainsAgreement, operationSignature, stackKeyOf, stepRowLayout } from './operations.ts';
import { BitBuilder, occTable, PartSet, sharingParts } from './part_set.ts';
import { type ConfigSpace, BUILDER_ROOT, familyLabel, hardwareOf, modelsAt, sampleHasOccurrence } from './project.ts';
import { type GraphModel, type SampleModel, resolveSelector, stateMove } from './resolve.ts';
import { Snapshot } from './timeline.ts';
import { addTo, into, isStandIn, memoWeak, occName, occurrenceTarget as key, pushTo, realOf, smartDescriptor, smartDescriptors, smartTarget } from './util.ts';
import { type Vec3, isZero, len, roundVec, sub } from './vec.ts';
import { type ViewEntry, applyStepViews, linkProblem } from './views.ts';
import { type FrameRotation, HALF_TURN_RAD, applyWorkingFrameTracks, nonIdentityRotations, sameRotation } from './working.ts';
export { beatsOf } from './operations.ts';
const { focusOrigin, focusReplacements, resolveStepFocus } = await import('../../core/view-link.js');

const SEQUENCE_FORMAT = 'monolith-sequence-doc-v2';
const BEAT_MS = 500;
const BRIDGE_MS = 500;
type Json = Record<string, unknown>;
export interface Track {
  id: string;
  target: string;
  channel: 'translation' | 'rotation';
  startMs: number;
  durationMs: number;
  from: number[];
  to: number[];
  mid?: number[];
  pivot?: number[];
  pivotFrame?: { target: string; point: number[] };
  behaviors?: Json;
  set?: string;
  setName?: string;
  calloutOwner?: string;
  xf?: string;
  slotSet?: string;
  slot?: number;
  cfg?: string
}

const stripMagazine = (behaviors: Json | undefined): Json => Object.fromEntries(Object.entries(behaviors ?? {}).filter(([k]) => k !== 'magazine' && k !== 'manualOrder' && k !== 'participantOrder'));
const unionFind = () => {
  const parent = new Map<string, string>();
  const find = (x: string): string => {
    let r = x;
    while (parent.get(r) !== r) r = parent.get(r) ?? r;
    parent.set(x, r);
    return r;
  };
  const unite = (a: string, b: string): void => {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent.set(rb, ra);
  };
  return { parent, find, unite };
};

let builderBeat: Promise<number> | null = null;
export const builderBeatMs = (): Promise<number> => builderBeat ??= (async () => {
  const beat = (await import(pathToFileURL(path.join(BUILDER_ROOT, 'core', 'stage-timeline.js')).href) as { segmentDurationMs(segment: unknown): number }).segmentDurationMs({});
  if (!(beat > 0)) throw new Error(`the Builder's segment duration reads ${String(beat)}`);
  return beat;
})();

export interface CameraSlot {
  key: string;
  join: string;
  stage: string;
  follower: boolean;
  authored: boolean;
  protected?: true;
  face?: GizmoFace | undefined;
  local?: true;
  keepsView?: true;
  copies?: true;
  link?: string;
  zoom?: true;
  focus?: true
}
export interface StepViewMeta {
  key: string;
  join: string;
  stage: string;
  copies: boolean;
  cls: number;
  head: number;
  follower: boolean;
  keepsView?: true;
  face?: GizmoFace | undefined;
  coverFocus?: true
}
export interface CompileResult {
  doc: Json;
  steps: { key: string; join: string; kind: GuideStep['kind']; stage: string; title: string; beats: number; families: string[]; samples: string[] }[]
  warnings: Problem[];
  errors: Problem[];
  untitled: Problem[];
  cameraSlots: CameraSlot[]
  copyLayouts: CopyLayoutEntry[];
  copyViews: Record<string, number[]>
  stats: { steps: number; stages: number; tracks: number; groups: number; carts: number }
  divergentAxes?: Record<string, string[]>;
  stepViews?: StepViewMeta[]
}

const quaternion = (axis: Vec3, degrees: number): number[] => {
  const half = (degrees * Math.PI / 180) / 2, s = Math.sin(half);
  return [axis[0] * s, axis[1] * s, axis[2] * s, Math.cos(half)].map(v => Math.round(v * 1e6) / 1e6);
};
const slug = (text: string): string => text.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 40) || 'chapter';
const smartTargetOf = (model: Pick<GraphModel, 'project'>, join: Join): string => smartTarget(String(smartDescriptor(model.project, join.descriptor ?? '')?.kind ?? 'smart'), join.id);
const r3 = (v: Vec3): number[] => roundVec(v, 4);
const roundTo = (v: number): number => Math.round(v * 1e4) / 1e4 + 0;

const configWordsMemo = new WeakMap<object, string[]>();
export function configurationWords(project: { space: ConfigSpace; samples: readonly { stored: boolean; evaluation: string }[] }): string[] {
  return memoWeak(configWordsMemo, project, () => {
    const out = new Set(project.space.axes.flatMap(a => a.values.map(v => v.toLowerCase())));
    for (const s of project.samples) if (s.stored) for (const kv of s.evaluation.split(',')) {
      for (const t of (kv.includes('=') ? kv.slice(kv.indexOf('=') + 1) : '').split(/[_-]/)) if (t) out.add(t.toLowerCase());
    }
    return [...out];
  });
}

export function sizeNeutralNames(space: ConfigSpace, names: Iterable<string>, words: Iterable<string> = space.axes.flatMap(a => a.values)): Map<string, string> {
  const drop = new Set([...words].map(w => w.toLowerCase())), sizes = new Set(dimensionValues(space));
  const isSize = (t: string): boolean => {
    const m = /^(\d+)(mm)?$/i.exec(t);
    return !!m && sizes.has(Number(m[1]));
  };
  const norm = (name: string): string => {
    const tokens = name.split('_');
    const kept = tokens.filter(t => !isSize(t) && !drop.has(t.toLowerCase()));
    return kept.length && kept.length < tokens.length ? kept.join('_') : name;
  };
  const out = new Map<string, string>([...new Set(names)].map(n => [n, norm(n)]));
  const bySignature = new Map<string, Set<string>>();
  const shared = new Map<string, string>();
  for (const v of out.values()) addTo(bySignature, v.split(/[_-]/).map(t => t.replace(/\d+/g, '#')).join('|'), v);
  for (const group of bySignature.values()) {
    if (group.size < 2) continue;
    const split = [...group].map(v => v.split(/[_-]/));
    const kept = (split[0] ?? []).filter((t, i) => split.every(tokens => tokens[i] === t));
    if (!kept.length) continue;
    const sep = [...group][0]?.includes('_') ? '_' : '-';
    for (const v of group) shared.set(v, kept.join(sep));
  }
  for (const [n, v] of out) out.set(n, cleanDisplayName(shared.get(v) ?? v));
  return out;
}

export const readerName = (neutral: string): string => {
  const text = neutral.replace(/_+/g, ' ').replace(/\s+/g, ' ').trim();
  return text ? displayCase(text) : neutral;
};

export function partNamesOf(model: GraphModel): Record<string, string> {
  const neutral = sizeNeutralNames(model.project.space, [...model.project.occ.values()].map(o => o.name), configurationWords(model.project));
  const out: [string, string][] = [];
  for (const [raw, n] of neutral) if (n !== raw) {
    const text = singularName(readerName(n));
    if (text) out.push([raw, text]);
  }
  return Object.fromEntries(out.sort(([x], [y]) => x < y ? -1 : x > y ? 1 : 0));
}

function neutralLabel(model: GraphModel, labels: Iterable<string>, read = false): string {
  const neutral = [...new Set([...sizeNeutralNames(model.project.space, [...new Set(labels)].filter(Boolean), configurationWords(model.project)).values()])].map(n => read ? readerName(n) : n);
  return neutral.length > 2 ? `${neutral.slice(0, 2).join(', ')} and more` : neutral.join(' and ');
}

const titled = (title: string | undefined, missing: string): { title: string; missing?: string } => title ? { title } : { title: '', missing };
function authoredTitle(graph: Graph, step: GuideStep, head: number): { title: string; missing?: string } {
  const own = presentationOf(graph, step.join);
  if (step.kind === 'copies') return titled(own.copies, 'copies');
  if (head > 0) return titled(own.heads?.[head - 1], `heads[${head - 1}]`);
  if (step.cls > 0) return titled(own.classes?.[step.cls - 1], `classes[${step.cls - 1}]`);
  return titled(own.title, 'title');
}

export function branchLabel(model: GraphModel | undefined, id: string, graph?: Graph, samples = model?.samples): string {
  return (model && samples ? neutralLabel(model, samples.map(s => s.nodes.get(id)?.label ?? '')) : '') || graph?.joins.find(j => j.id === id)?.name || id;
}

export function compileGraph(model: GraphModel, opts: { beatMs?: number; headCameras?: false; familyAlone?: true; layoutCopies?: false; copyViews?: Readonly<Record<string, readonly number[]>> } = {}): CompileResult {
  return sharingParts(() => compileGraphInner(model, opts), occTable(model.project));
}

const ZERO3: Vec3 = [0, 0, 0], NOOP = (): void => {};
const EMPTY_STR_SET: ReadonlySet<string> = new Set();
const EMPTY_OBJ_MAP: ReadonlyMap<string, unknown> = new Map();
const EMPTY_COPY_TRAINS = new Map<string, { stacks: string[]; pieces: string[] }>();
const trackKey = (t: Track): string =>
  `${t.id}\0${t.target}\0${t.channel}\0${t.startMs}\0${t.durationMs}\0${t.from.join(',')}\0${t.to.join(',')}\0${t.mid?.join(',') ?? ''}\0${t.pivot?.join(',') ?? ''}\0${t.pivotFrame ? `${t.pivotFrame.target}:${t.pivotFrame.point.join(',')}` : ''}\0${t.set ?? ''}\0${t.slotSet ?? ''}\0${t.setName === undefined ? '\x01' : t.setName}\0${t.calloutOwner ?? ''}\0${t.xf ?? ''}\0${t.slot ?? ''}\0${t.behaviors ? JSON.stringify(t.behaviors) : ''}`;
interface TrackEntry { track: Track; samples: SampleModel[] }
interface BeatTrackGroup {
  byKey: Map<string, TrackEntry>;
  byCfgSig: Map<string, { entries: TrackEntry[]; samples: SampleModel[] }>;
  rotated: Set<string>
}
interface ShownEntry {
  parts: ReadonlySet<string>;
  standIns?: readonly string[] | undefined;
  extras?: readonly string[] | undefined
}
interface CachedBeat {
  entries: TrackEntry[];
  cfgSig: { entries: TrackEntry[]; samples: SampleModel[] } | null;
  offsets: [string, Vec3][];
  movers: ReadonlySet<string>;
  timeline: string[]
}
type OrderKey = readonly [number, number, number, number];
const cmpOrder = (a: OrderKey | undefined, b: OrderKey | undefined): number => !a || !b ? 0 : a[0] - b[0] || a[1] - b[1] || a[2] - b[2] || a[3] - b[3];
const sortMapByOrder = <V>(map: Map<string, V>, order: ReadonlyMap<string, OrderKey> | undefined): void => {
  if (!order || map.size < 2) return;
  const sorted = [...map.entries()].sort(([ka], [kb]) => cmpOrder(order.get(ka), order.get(kb)));
  map.clear();
  for (const [k, v] of sorted) map.set(k, v);
};
const forEachAdded = (before: ReadonlySet<string>, after: ReadonlySet<string>, onAdded: (part: string) => void): void => {
  if (before === after || after.size === 0) return;
  if (before instanceof PartSet && after instanceof PartSet) {
    before.forEachDiff(after, NOOP, onAdded);
    return;
  }
  for (const p of after) if (!before.has(p)) onAdded(p);
};
const internNum = (map: Map<string, number>, s: string): number => into(map, s, () => map.size + 1);
const rotIdMemo = new WeakMap<FrameRotation, number>(), rotStrIds = new Map<string, number>();
const rotSigOf = (r: FrameRotation): number => memoWeak(rotIdMemo, r, () => internNum(rotStrIds, `${r.matrix.map(row => row.join(',')).join(';')}|${r.pivot.join(',')}|${r.part}|${r.local.join(',')}`));
const seatWorldMemo = new WeakMap<object, number>(), seatStrIds = new Map<string, number>();
const seatWorldOf = (seat: { world: readonly (readonly number[])[] } | undefined): number => seat ? memoWeak(seatWorldMemo, seat, () => internNum(seatStrIds, seat.world.map(row => row.join(',')).join(';'))) : 0;

function compileGraphInner(model: GraphModel, opts: { beatMs?: number; headCameras?: false; familyAlone?: true; layoutCopies?: false; copyViews?: Readonly<Record<string, readonly number[]>> }): CompileResult {
  const graph = model.graph;
  const beatMs = opts.beatMs ?? BEAT_MS;
  const hardware = hardwareOf(model.project);
  const warnings: Problem[] = [];
  const samples = model.samples.filter(m => m.sample.stored);
  const scenes = guideScenes(model);
  const toolSources = new Map([...scenes.members.values()].flatMap(member => member.kind === 'copy' && !member.pattern ? [[member.target, member.source] as const] : []));
  const byId = new Map(graph.joins.map(j => [j.id, j]));
  const stepByStepKey = new Map(model.steps.map(st => [st.key, st]));
  const conditionAxes = new Set(graph.joins.flatMap(join => Object.keys(join.motion?.when ?? {})));
  const whenJoinIds = graph.joins.filter(j => j.motion?.when).map(j => j.id);
  const conditionParts = new Set<string>();
  if (whenJoinIds.length) for (const sm of samples) for (const id of whenJoinIds) for (const op of sm.operations.get(id) ?? []) for (const p of op.movers) conditionParts.add(p);
  const scopedParts = new Map([...conditionParts].map(part => [key(part), part]));
  const divergentAxes = new Map<string, ReadonlySet<string>>();
  const scopeToken = (sm: SampleModel, part = ''): string => {
    const axes = divergentAxes.get(part) ?? conditionAxes;
    return buildOverrideToken(null, model.project.space.axes.map(axis => axes.has(axis.id) ? String(sm.sample.params[axis.id] ?? '') : '').join('|'));
  };
  const poseKey = (part: string, sm: SampleModel): string => key(part) + (conditionParts.has(part) || divergentAxes.has(part) ? '#' + scopeToken(sm, part) : '');
  const chapterLabel = (id: string): string => model.chapterOf.get(id) ?? branchLabel(model, model.chainStart.get(id) ?? id, undefined, samples);
  const stages: { id: string; label: string; steps: GuideStep[] }[] = [];
  const usedStageIds = new Set<string>();
  for (const step of model.steps) {
    const last = stages[stages.length - 1];
    if (last && last.steps[0]?.stage === step.stage) {
      last.steps.push(step);
      continue;
    }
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
  const addAtom = (atom: string, occIds: Iterable<string>): void => {
    const members = into(atomMembers, atom, () => new Set<string>());
    for (const id of occIds) if (!atomOf.has(id)) {
      atomOf.set(id, atom);
      members.add(id);
    }
  };
  for (const sm of samples) for (const id of [...model.walk.filter(j => byId.get(j)?.verb !== 'inspect'), ...model.walk.filter(j => byId.get(j)?.verb === 'inspect')]) {
    const node = sm.nodes.get(id);
    if (!node?.exists) continue;
    for (const inst of node.instances) {
      if (inst.startParts.length) addAtom(`grp_a_${id}_base`, inst.startParts);
      for (const a of inst.arrivals) if (a.kind !== 'unit' && !stateMove(a)) addAtom(`grp_a_${id}_${a.input}`, a.occ);
    }
  }
  for (const [atom, members] of atomMembers) if (members.size) {
    const name = neutralLabel(model, [...members].map(id => model.project.occ.get(id)?.name ?? id), true);
    groups.push({ id: atom, name: name.length > 60 ? name.slice(0, 57) + '...' : name, parent: null, members: [...members].sort().map(key) });
  }
  const omittedKeys: string[] = [];
  if (model.project.omitted.size) {
    for (const id of model.project.omitted) if (samples.some(sm => sm.sample.occIds.has(id) && !sm.owner.has(id))) omittedKeys.push(id);
    omittedKeys.sort();
  }
  if (omittedKeys.length) groups.push({ id: 'grp_omitted_duplicates', name: 'Duplicate representations', parent: null, members: omittedKeys.map(key), cfgExclude: true });

  const tracksByStep = new Map<string, Track[]>();
  const beatGroups = new Map<string, BeatTrackGroup>();
  const calloutsByStep = new Map<string, Map<string, { id: string; name: string; members: Set<string> }>>();
  const beatGroup = (beatKey: string): BeatTrackGroup => into(beatGroups, beatKey, () => ({ byKey: new Map(), byCfgSig: new Map(), rotated: new Set() }));
  const recordTracks = (beatKey: string, sm: SampleModel, own: Track[]): { entries: TrackEntry[]; cfgSig: { entries: TrackEntry[]; samples: SampleModel[] } | null } => {
    if (!own.length) return { entries: [], cfgSig: null };
    const group = beatGroup(beatKey);
    const entries: TrackEntry[] = [], keys: string[] = [];
    for (const t of own) {
      if (t.channel === 'rotation') group.rotated.add(t.target);
      const k = trackKey(t);
      keys.push(k);
      let entry = group.byKey.get(k);
      if (entry) entry.samples.push(sm); else group.byKey.set(k, entry = { track: t, samples: [sm] });
      entries.push(entry);
    }
    const cfgSig = into(group.byCfgSig, keys.join('\x02'), () => ({ entries, samples: [] }));
    cfgSig.samples.push(sm);
    return { entries, cfgSig };
  };
  const hideByStep = new Map<string, Set<string>>();
  const revealByStep = new Map<string, Set<string>>();
  const subjectByStep = new Map<string, Set<string>>();
  const shownByStep = new Map<string, Map<SampleModel, ShownEntry>>();
  const beatsOfStep = new Map<string, number>();
  const jumps: Problem[] = [];
  const misordered: Problem[] = [];
  const beatShape = new Map<string, { continues: boolean }>();
  const plannedRows = new Map<string, Map<SampleModel, { movers: ReadonlySet<string>; continues: boolean }>>();
  const stageEntry = new Map<string, { visible: Set<string>; pose: Map<string, Vec3> }>();
  const silentReveals = new Map<string, Map<string, Vec3>>();
  const stageEntryBits = new Map<string, BitBuilder>();
  const stageEntryExtras = new Map<string, Set<string>>();
  const stageSeededBits = new Map<string, BitBuilder>();
  const stageEntryStarts = new Map<string, Map<SampleModel, ReadonlySet<string>>>();
  const stageHasNonZero = new Map<string, Set<string>>();
  const stageSilentOrder = new Map<string, Map<string, OrderKey>>();
  const stageEntryOrder = new Map<string, Map<string, OrderKey>>();
  const table = occTable(model.project);
  const stageSeededOf = (stageId: string): BitBuilder => into(stageSeededBits, stageId, () => new BitBuilder(undefined, table));
  const recordOrder = (map: Map<string, Map<string, OrderKey>>, stageId: string, pk: string, order: OrderKey): void => {
    const m = into(map, stageId, () => new Map());
    if (!m.has(pk)) m.set(pk, order);
  };
  const appearing = new Map<string, Map<string, string>>();
  const stepSamples = stepAdmission(model);
  const motion = new Map<string, Map<SampleModel, string[]>>();
  let trackCount = 0;

  const patternsByStage = scenes.patterns;
  const setsByStep = scenes.sets;
  const faces = groundFacesOf(model);
  const physicalRests = restFaces(graph, model.chapterOf);
  const firstPoses = new Map<string, Map<string, Map<SampleModel, Vec3>>>();
  const entryPoses = new Map<string, Map<string, Map<SampleModel, Vec3>>>();
  const partOfPose = new Map<string, string>();
  const seedInitial = (sm: SampleModel, stage: string, part: string, pose: Vec3, order: OrderKey, fromEntry = false): void => {
    if (!fromEntry && stageEntryStarts.get(stage)?.get(sm)?.has(part)) return;
    const pk = poseKey(part, sm);
    partOfPose.set(pk, part);
    const requirements = into(into(firstPoses, stage, () => new Map()), pk, () => new Map());
    if (requirements.has(sm)) return;
    requirements.set(sm, pose);
    if (!isZero(pose, 1e-6)) addTo(stageHasNonZero, stage, part);
    const staged = into(silentReveals, stage, () => new Map());
    if (!staged.has(pk)) {
      staged.set(pk, pose);
      recordOrder(stageSilentOrder, stage, pk, order);
    }
    if (!conditionParts.has(part)) stageSeededOf(stage).add(part);
  };

  const teachingByJoin = new Map<string, Teaching | undefined>(), batchIdxByJoin = new Map<string, Map<number, number>>(), stepsByJoin = new Map<string, GuideStep[]>();
  for (const st of model.steps) {
    if (st.kind !== 'copies') pushTo(stepsByJoin, st.join, st);
    if (teachingByJoin.has(st.join)) continue;
    const t = teachingOf(graph, st.join, byId.get(st.join));
    teachingByJoin.set(st.join, t);
    if (t?.batches.length) {
      const m = new Map<number, number>();
      t.batches.forEach((list, idx) => { for (const inp of list) if (!m.has(inp)) m.set(inp, idx); });
      batchIdxByJoin.set(st.join, m);
    }
  }
  const mixedByStep = new Map<string, Set<number>>();
  const mixedBatchesOf = (stepKey: string, join: string): Set<number> => into(mixedByStep, stepKey, () => {
    const out = new Set<number>(), batchOf = batchIdxByJoin.get(join);
    if (!batchOf) return out;
    for (const other of samples) for (const beat of other.states.get(stepKey)?.plan ?? []) if (!beat.slot || beat.slot.whole) for (const move of beat.moves) {
      const batch = batchOf.get(move.input);
      if (batch !== undefined && !out.has(batch) && !move.ops.every(o => o.movers.every(q => hardware.has(q)))) out.add(batch);
    }
    return out;
  });
  const copyTrainsMemo = new Map<Beat, Map<string, { stacks: string[]; pieces: string[] }>>(), trainsAgreed = new Map<string, boolean>(), layouts = new Map<string, StepRowLayout>();
  const copyTrainsOf = (beat: Beat): Map<string, { stacks: string[]; pieces: string[] }> => beat.kind === 'magazine' ? into(copyTrainsMemo, beat, () => copyTrains(beat)) : EMPTY_COPY_TRAINS;
  const trainsAgree = (stepKey: string): boolean => into(trainsAgreed, stepKey, () => copyTrainsAgreement(samples.map(sm => sm.states.get(stepKey)?.plan), copyTrainsOf));
  const layoutOf = (stepKey: string): StepRowLayout => into(layouts, stepKey, () => stepRowLayout(samples.map(sm => sm.states.get(stepKey)?.plan), teachingByJoin.get(stepByStepKey.get(stepKey)?.join ?? '')));

  const numberings = new Map<string, HeadNumbering | null>();
  const authoredNumbering = new Map<string, boolean>();
  const numberingOf = (stepKey: string): HeadNumbering | null => into(numberings, stepKey, () => {
    const join = stepByStepKey.get(stepKey)?.join ?? '';
    const playing = samples.filter(sm => sm.states.get(stepKey)?.authoredPlan);
    if (!playing.length) return null;
    const now = layoutOf(stepKey);
    const before = stepRowLayout(playing.map(sm => sm.states.get(stepKey)?.authoredPlan), presentationOf(graph, join).teaching);
    const toBefore = new Map<number, number>();
    const continuedBefore = new Map<number, boolean>();
    const continuedNow = new Map<number, boolean>();
    let last = 0, rows = 0;
    for (const sm of playing) {
      const state = sm.states.get(stepKey) as StepState;
      const old = state.authoredPlan ?? [];
      const oldRows = before.rowsOf(old);
      const newRows = now.rowsOf(state.plan);
      old.forEach((beat, i) => {
        const r = oldRows[i] as number;
        last = Math.max(last, r);
        if (r > 0 && !continuedBefore.has(r)) continuedBefore.set(r, beat.continues);
      });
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
    if (!numbers.every((n, i) => n !== undefined && (i === 0 || n > (numbers[i - 1] as number)))) return null;
    const of = new Map(heads.map((r, i) => [r, numbers[i] as number])), shown = new Set(headAt);
    return { of: row => of.get(row), folded: [...shown].filter(h => h > 0 && !numbers.includes(h)).sort((a, b) => a - b), authored: shown };
  });
  const keepsNumbering = (join: string): boolean => into(authoredNumbering, join, () => {
    const own = presentationOf(graph, join).heads ?? [];
    if (!own.length) return false;
    const numbered = (stepsByJoin.get(join) ?? []).map(st => numberingOf(st.key)).filter((n): n is HeadNumbering => !!n);
    return numbered.some(n => n.folded.length) && numbered.every(n => [...n.authored].every(h => h === 0 || !!own[h - 1]));
  });

  const contextSteps = new Map<string, { stage: string; join: string; samples: SampleModel[] }>();
  const beatCache = new Map<string, CachedBeat>();
  const fixtureWalk = model.walk.filter(id => {
    const v = byId.get(id)?.verb;
    return !v || v === 'given' || v === 'reference' || v === 'smart';
  });
  const toolWalk = model.walk.filter(id => byId.get(id)?.verb === 'tool');
  const walkIndexOf = new Map(model.walk.map((id, i) => [id, i]));
  const localRankOf = (state: StepState): Map<string, number> => {
    const m = new Map<string, number>();
    const add = (p: string): void => { if (!m.has(p)) m.set(p, m.size); };
    if (state.played) {
      for (const p of state.played.startParts) add(p);
      for (const p of state.played.baseParts) add(p);
    }
    for (const a of state.arrivals) if (a.kind === 'unit') for (const p of a.occ) add(p);
    for (const i of state.finished) for (const p of i.partsAfter) add(p);
    return m;
  };
  for (let smIdx = 0; smIdx < samples.length; smIdx++) {
    const sm = samples[smIdx] as SampleModel;
    let previousFinish: ReadonlySet<string> = EMPTY_STR_SET;
    let previousBench = false;
    let nextInstalled = 0;
    let walkCursor = -1;
    let cursorDone = true;
    const sighted = new BitBuilder(undefined, table);
    const hasOffset = new BitBuilder(undefined, table);
    const offset = new Map<string, Vec3>();
    const held = new Map<string, { angle: number; op: Operation }>();
    const installedRank = new Map<string, number>();
    const fixtureRank = new Map<string, number>();
    for (const id of fixtureWalk) for (const i of sm.nodes.get(id)?.instances ?? []) for (const p of i.startParts) if (sm.sample.occIds.has(p) && !fixtureRank.has(p)) fixtureRank.set(p, fixtureRank.size);
    const smStandIns: string[] = [];
    if (toolWalk.length) {
      const seenSi = new Set<string>();
      for (const id of toolWalk) for (const i of sm.nodes.get(id)?.instances ?? []) for (const a of i.arrivals) for (const p of a.occ) if (isStandIn(p) && !seenSi.has(p)) {
        seenSi.add(p);
        smStandIns.push(p);
      }
    }
    let allSnapshots = true;
    for (const map of sm.posesBefore.values()) if (!(map instanceof Snapshot)) {
      allSnapshots = false;
      break;
    }
    if (allSnapshots) for (const map of sm.posesAfter.values()) if (!(map instanceof Snapshot)) {
      allSnapshots = false;
      break;
    }
    const nonZeroPoseBits = new BitBuilder(undefined, table);
    const interBuf = new BitBuilder(undefined, table);
    let nonZeroPoseSet: PartSet | null = null;
    const addIfNonZeroInit = (p: string): void => {
      if (!isZero(sm.initialPose(p), 1e-6)) nonZeroPoseBits.add(p);
    };
    for (const p of sm.sample.occIds) addIfNonZeroInit(p);
    if (sm.sample.narration) for (const p of sm.sample.narration.keys()) addIfNonZeroInit(p);
    for (const p of sm.instanceOf.keys()) addIfNonZeroInit(p);
    let fallbackCandidates: Set<string> | null = null;
    if (!allSnapshots) {
      fallbackCandidates = new Set<string>([...nonZeroPoseBits, ...conditionParts]);
      for (const maps of [sm.posesBefore, sm.posesAfter]) for (const map of maps.values()) for (const [p, v] of map) if (!isZero(v, 1e-6)) fallbackCandidates.add(p);
    }
    const collectWalkTouched = (w: number, includeStart: boolean, includeOps: boolean, out: Set<string>): void => {
      const id = model.walk[w], node = id ? sm.nodes.get(id) : undefined;
      if (!node?.exists || !id) return;
      if (includeStart || node.lifetime === 'step' || benchInspection(node.join)) for (const inst of node.instances) {
        for (const p of inst.startParts) out.add(p);
        if (node.lifetime === 'step') for (const p of inst.partsAfter) out.add(p);
      }
      if (includeOps) for (const op of sm.operations.get(id) ?? []) for (const p of op.movers) out.add(p);
    };
    const setOffset = (p: string, v: Vec3): void => {
      hasOffset.add(p);
      if (!isZero(v, 1e-6)) offset.set(p, v);
      else offset.delete(p);
    };
    const getOffset = (p: string): Vec3 => offset.get(p) ?? ZERO3;
    const smScenes = scenes.states.get(sm);
    const recordPlanned = (beatKey: string, movers: ReadonlySet<string>, continues: boolean): void => {
      const rowMap = into(plannedRows, beatKey, () => new Map());
      const cur = rowMap.get(sm);
      if (!cur) rowMap.set(sm, { movers, continues });
      else {
        const merged = new Set(cur.movers);
        for (const p of movers) merged.add(p);
        cur.movers = merged;
      }
    };
    for (const stage of stages) {
      let admitted = false;
      stage.steps.forEach((step, index) => {
        const state = sm.states.get(step.key);
        const join = byId.get(step.join);
        const scene = smScenes?.get(step.key);
        if (!state || !join || !scene) return;
        const waiting = !admitted && !state.active, entering = !admitted && state.active;
        if (state.active) admitted = true;
        const beforeParts = entering && index > 0 ? EMPTY_STR_SET : scene.beforeParts;
        const beforeExtras = entering && index > 0 ? EMPTY_OBJ_MAP : scene.beforeExtras;
        const startParts = scene.startParts;
        const startExtras = scene.extras;
        const previous = previousFinish;
        const continues = index > 0 || (!state.bench && !previousBench);
        previousFinish = state.finish;
        previousBench = state.bench;
        const before = sm.posesBefore.get(step.join);
        const after = sm.posesAfter.get(step.join);
        const poseAt = (p: string, done: boolean): Vec3 => (done ? after?.get(p) : before?.get(p)) ?? sm.initialPose(p);
        const done = step.kind === 'copies' || !state.played;
        const carried = index > 0 && step.kind === 'taught' && !state.played;
        let unitMovers: Set<string> | null = null;
        if (state.played) {
          const classes = sm.copies?.classes.get(step.join), taughtId = classes ? classes[step.cls]?.[0] : undefined;
          if (!classes || taughtId) for (const op of sm.operations.get(step.join) ?? []) if (op.kind === 'unit' && !op.copy && (!classes || op.instance === taughtId)) {
            unitMovers ??= new Set();
            for (const p of op.movers) { unitMovers.add(p); if (!previous.has(p)) setOffset(p, op.start.offset); }
          }
        }
        const checkOffset = (p: string): void => {
          if (!state.start.has(p)) return;
          const had = hasOffset.has(p);
          const at = previous.has(p) && had && (carried || unitMovers?.has(p)) ? (offset.get(p) ?? ZERO3) : poseAt(p, done);
          if (continues && had && previous.has(p)) lintSceneJump(jumps, model, step, sm, p, offset.get(p) ?? ZERO3, at);
          if (!isZero(at, 1e-6)) offset.set(p, at); else offset.delete(p);
        };
        const walkIdx = walkIndexOf.get(step.join) ?? -1;
        if (allSnapshots && walkIdx >= walkCursor) {
          const touched = new Set<string>();
          if (walkIdx === walkCursor) {
            if (cursorDone !== done) collectWalkTouched(walkIdx, false, true, touched);
          }
          else {
            if (walkCursor >= 0 && !cursorDone) collectWalkTouched(walkCursor, false, true, touched);
            for (let w = walkCursor + 1; w < walkIdx; w++) collectWalkTouched(w, true, true, touched);
            collectWalkTouched(walkIdx, true, done, touched);
          }
          walkCursor = walkIdx;
          cursorDone = done;
          for (const p of touched) {
            if (!isZero(poseAt(p, done), 1e-6)) {
              if (!nonZeroPoseBits.has(p)) {
                nonZeroPoseBits.add(p);
                nonZeroPoseSet = null;
              }
            }
            else if (nonZeroPoseBits.has(p)) {
              nonZeroPoseBits.delete(p);
              nonZeroPoseSet = null;
            }
          }
          if (nonZeroPoseBits.size && state.start.size) {
            nonZeroPoseSet ??= nonZeroPoseBits.freeze();
            interBuf.clear().addIntersection(nonZeroPoseSet, state.start);
            for (const p of interBuf) checkOffset(p);
          }
          else interBuf.clear();
          if (offset.size) for (const p of [...offset.keys()]) if (!interBuf.has(p)) checkOffset(p);
          if (unitMovers) for (const p of unitMovers) if (!interBuf.has(p)) checkOffset(p);
        } else if (fallbackCandidates) {
          const toCheck = new Set<string>(fallbackCandidates);
          for (const p of offset.keys()) toCheck.add(p);
          if (unitMovers) for (const p of unitMovers) toCheck.add(p);
          for (const p of toCheck) checkOffset(p);
        } else for (const p of state.start) checkOffset(p);
        hasOffset.addAll(state.start);
        let localRanks: Map<string, number> | null = null;
        const rankOf = (p: string): number => installedRank.get(p) ?? (fixtureRank.has(p) ? 1_000_000 + (fixtureRank.get(p) as number) : 2_000_000 + ((localRanks ??= localRankOf(state)).get(p) ?? 1_000_000));
        if (index === 0 && entering) {
          const entry = into(stageEntry, stage.id, () => ({ visible: new Set<string>(), pose: new Map<string, Vec3>() }));
          const seedEntryPart = (p: string): void => {
            if (!state.start.has(p)) return;
            const off = getOffset(p), ord: OrderKey = [smIdx, index, -1, rankOf(p)];
            seedInitial(sm, stage.id, p, off, ord, true);
            if (!isZero(off, 1e-6)) {
              const pk = poseKey(p, sm);
              if (!entry.pose.has(pk)) recordOrder(stageEntryOrder, stage.id, pk, ord);
              entry.pose.set(pk, off);
              into(into(entryPoses, stage.id, () => new Map()), p, () => new Map()).set(sm, off);
            }
          };
          for (const p of offset.keys()) seedEntryPart(p);
          if (conditionParts.size) for (const p of conditionParts) if (!offset.has(p)) seedEntryPart(p);
          const seeded = stageSeededOf(stage.id);
          const addZeroSilent = (p: string): boolean => {
            if (conditionParts.has(p)) return false;
            const pk = key(p);
            partOfPose.set(pk, p);
            const staged = into(silentReveals, stage.id, () => new Map());
            if (!staged.has(pk)) {
              staged.set(pk, ZERO3);
              recordOrder(stageSilentOrder, stage.id, pk, [smIdx, index, -1, rankOf(p)]);
            }
            return true;
          };
          if (state.start instanceof PartSet && state.start.table === seeded.table) seeded.addWhere(state.start, addZeroSilent);
          else for (const p of state.start) if (!seeded.has(p) && addZeroSilent(p)) seeded.add(p);
          into(stageEntryStarts, stage.id, () => new Map()).set(sm, state.start);
          into(stageEntryBits, stage.id, () => new BitBuilder(undefined, table)).addAll(scene.entryParts);
          if (scene.entryExtras.size) {
            const ex = into(stageEntryExtras, stage.id, () => new Set<string>());
            for (const target of scene.entryExtras.keys()) ex.add(target);
          }
        }
        if (!waiting) {
          const hides = into(hideByStep, step.key, () => new Set<string>());
          const reveals = into(revealByStep, step.key, () => new Set<string>());
          if (beforeParts !== startParts) {
            if (beforeParts instanceof PartSet && startParts instanceof PartSet) beforeParts.forEachDiff(startParts, p => hides.add(key(p)), p => reveals.add(key(p)));
            else {
              for (const p of beforeParts) if (!startParts.has(p)) hides.add(key(p));
              for (const p of startParts) if (!beforeParts.has(p)) reveals.add(key(p));
            }
          }
          if (beforeExtras !== startExtras) {
            for (const target of beforeExtras.keys()) if (!startExtras.has(target)) hides.add(target);
            for (const target of startExtras.keys()) if (!beforeExtras.has(target)) reveals.add(target);
          }
          if (!(index === 0 && entering)) {
            if (entering) for (const p of state.start) seedInitial(sm, stage.id, p, getOffset(p), [smIdx, index, -1, rankOf(p)]);
            else forEachAdded(previous, state.start, p => seedInitial(sm, stage.id, p, getOffset(p), [smIdx, index, -1, rankOf(p)]));
          }
        }
        const unit = waiting ? null : state.played;
        if (unit && !unit.id.startsWith(`${step.join}#`) && unit.baseParts.length && unit.baseParts.every(p => state.start.has(p) && !sighted.has(p))) {
          const name = bodyName(sm, unit.id, step.join, model.walk);
          if (name) into(appearing, step.key, () => new Map()).set(unit.id, singularName(name));
        }
        if (state.start !== previous) sighted.addAll(state.start);
        if (state.finish !== state.start) sighted.addAll(state.finish);
        for (const r of state.represented ?? []) for (const copy of r.copies) for (const p of copy) setOffset(p, after?.get(p) ?? sm.initialPose(p));
        if (state.active) for (const member of startExtras.values()) if (member.kind === 'generated') into(contextSteps, step.key, () => ({ stage: stage.id, join: member.join, samples: [] })).samples.push(sm);
        const beats = state.plan;
        const updateInstalled = (): void => {
          if (!state.bench) {
            const addInst = (p: string): void => {
              if (!installedRank.has(p) && sm.sample.occIds.has(realOf(p))) installedRank.set(p, nextInstalled++);
            };
            if (state.played) {
              for (const p of state.played.startParts) addInst(p);
              for (const p of state.played.baseParts) addInst(p);
              for (const a of state.arrivals) for (const p of a.occ) addInst(p);
            }
            else if (state.finished.length) {
              for (const i of state.finished) for (const p of i.partsAfter) addInst(p);
            }
            else if (fixtureRank.size) { for (const p of fixtureRank.keys()) if (state.start.has(p)) addInst(p); }
            if (state.represented) for (const r of state.represented) for (const copy of r.copies) for (const p of copy) addInst(p);
          }
          for (const a of state.arrivals) if (a.kind === 'leave') for (const p of a.occ) installedRank.delete(p);
        };
        if (!beats.length) {
          const si = smStandIns.length ? smStandIns.filter(p => startParts.has(p)).map(key) : undefined;
          const ex = startExtras.size ? [...startExtras.keys()] : undefined;
          into(shownByStep, step.key, () => new Map()).set(sm, { parts: startParts, ...(si?.length ? { standIns: si } : {}), ...(ex ? { extras: ex } : {}) });
          for (const p of sm.nodes.get(step.join)?.worked?.get(state.played?.id ?? '') ?? []) if (state.start.has(p)) addTo(subjectByStep, step.key, key(p));
          const tracks: Track[] = [];
          applyWorkingFrameTracks(tracks, sm, step.join, beats, 0, state.start, step.key, beatMs);
          recordTracks(step.key, sm, tracks);
          updateInstalled();
          return;
        }
        const rows = layoutOf(step.key).rowsOf(beats);
        lintRowOrder(misordered, step, sm, rows);
        beatsOfStep.set(step.key, Math.max(beatsOfStep.get(step.key) ?? 1, Math.max(-1, ...rows) + 1));
        const stepPres = presentationOf(graph, step.join);
        const labelsOf = stepPres.labels ?? {};
        /** A numeric label names an input, or a `parts` entry of a push or an actuate. */
        const labelOf = (op: Operation): string | undefined => {
          const at = op.kind === 'push' || op.kind === 'actuate' ? op.entry : op.input;
          return at !== undefined && at >= 0 ? labelsOf[String(at)] : undefined;
        };
        const stepTeaching = teachingByJoin.get(step.join);
        const allowMag = stepPres.teaching?.magazine !== false;
        const batchIdxOf = batchIdxByJoin.get(step.join);
        const rotBefore = sm.rotationsBefore?.get(step.join);
        const nonIdBefore = nonIdentityRotations(rotBefore);
        let stepHasHinge = false, stepHasNonIdOpRot = false;
        for (const bt of beats) for (const mv of bt.moves) for (const o of mv.ops) {
          if (o.hinge) stepHasHinge = true;
          if (o.rotations?.size && !stepHasNonIdOpRot) for (const p of o.movers) {
            const r = o.rotations.get(p);
            if (r && !sameRotation(r, undefined)) {
              stepHasNonIdOpRot = true;
              break;
            }
          }
        }
        const beatExtras = startExtras.size ? [...startExtras.values()].filter(m => m.kind !== 'occurrence').map(m => m.target) : undefined;
        const joined = new Set<string>(), stepTurned = new Map<string, FrameRotation | undefined>();
        beats.forEach((beat, b) => {
          const beatKey = beatKeyOf(step.key, rows[b] as number);
          const visible = state.beats[b] as ReadonlySet<string>;
          const beforeBeat = b === 0 ? state.start : state.beats[b - 1] as ReadonlySet<string>;
          if (!beat.continues) {
            const incoming = into(revealByStep, beatKey, () => new Set<string>());
            if (visible !== beforeBeat) {
              const run = [beat];
              for (let k = b + 1; beats[k]?.continues; k++) run.push(beats[k] as typeof beat);
              let firstByPart: Map<string, { from: Beat; first: Operation }> | null = null;
              let agree: boolean | undefined;
              const handleAdded = (p: string, ordIdx: number): void => {
                incoming.add(key(p));
                if (!firstByPart) {
                  firstByPart = new Map();
                  for (const r of run) for (const move of r.moves) for (const op of move.ops) for (const m of op.movers) if (!firstByPart.has(m)) firstByPart.set(m, { from: r, first: op });
                }
                const hit = firstByPart.get(p);
                const from = hit?.from;
                const first = hit?.first;
                const trained = !!first && from?.kind === 'magazine' && (agree ??= trainsAgree(step.key)) && copyTrainsOf(from).has(stackKeyOf(first));
                const at = (from?.kind === 'magazine' && !trained ? first?.stack?.unstaged : undefined) ?? first?.start.offset ?? offset.get(p) ?? ZERO3;
                setOffset(p, at);
                seedInitial(sm, stage.id, p, at, [smIdx, index, b, ordIdx]);
              };
              let addedCount = 0;
              const seenAdded = beat.workingSet.length > 1 ? new Set<string>() : null;
              for (const p of beat.workingSet) if (!beforeBeat.has(p) && visible.has(p) && !seenAdded?.has(p)) {
                seenAdded?.add(p);
                handleAdded(p, addedCount++);
              }
              if (addedCount < visible.size - beforeBeat.size) forEachAdded(beforeBeat, visible, p => {
                if (!seenAdded?.has(p)) handleAdded(p, addedCount++);
              });
            }
            if (step.kind === 'copies' || (join.verb === 'inspect' && join.base && join.parts?.length && step.kind === 'taught')) {
              const subject = into(subjectByStep, beatKey, () => new Set<string>());
              if (state.played) {
                for (const p of state.played.baseParts) if (visible.has(p)) subject.add(key(p));
                for (const p of state.played.startParts) if (visible.has(p)) subject.add(key(p));
                if (joined.size) for (const p of state.played.partsAfter) if (joined.has(p) && visible.has(p)) subject.add(key(p));
              }
              for (const p of beat.workingSet) if (visible.has(p)) subject.add(key(p));
            }
            const si = smStandIns.length ? smStandIns.filter(p => visible.has(p) || (visible.size < startParts.size && startParts.has(p))).map(key) : undefined;
            into(shownByStep, beatKey, () => new Map()).set(sm, { parts: visible, ...(si?.length ? { standIns: si } : {}), ...(beatExtras?.length ? { extras: beatExtras } : {}) });
          }
          if ((rows[b] as number) > 0) into(beatShape, beatKey, () => ({ continues: beat.continues }));
          const group = beatGroup(beatKey);
          for (const mv of beat.moves) for (const o of mv.ops) if (o.phases[mv.phase]) for (const p of o.movers) stepTurned.set(p, o.rotations?.get(p));
          let cacheKey: string | null = null;
          if (held.size === 0 && !stepHasHinge && (!stepHasNonIdOpRot || beats.length === 1)) {
            const parts: string[] = [beatKey, beat.kind, beat.slot ? `${beat.slot.batch},${beat.slot.segment},${beat.slot.phase},${beat.slot.whole ? 1 : 0}` : ''];
            if (nonIdBefore.size) for (const [p, r] of nonIdBefore) if (visible.has(p)) parts.push(`nb:${p}:${rotSigOf(r)}:${seatWorldOf(sm.sample.seat(r.part))}:${(before?.get(p) ?? sm.initialPose(p)).join(',')}`);
            if (group.rotated.size) for (const target of group.rotated) if (target.startsWith('occ|')) {
              const p = target.slice(4);
              if (!visible.has(p)) continue;
              const r = stepTurned.has(p) ? stepTurned.get(p) : rotBefore?.get(p);
              if (r) parts.push(`gr:${p}:${rotSigOf(r)}:${seatWorldOf(sm.sample.seat(r.part))}`);
            }
            for (const move of beat.moves) {
              parts.push(`m:${move.kind}:${move.input}:${move.phase}:${move.at ?? ''}:${move.train ?? ''}`);
              const hasUnitLike = move.ops.some(o => o.kind === 'unit' || o.kind === 'actuate' || o.kind === 'push');
              for (const op of move.ops) {
                const ph = op.phases[move.phase] as Phase;
                const unitLabel = op.unit && hasUnitLike ? (bodyName(sm, op.unit, step.join, model.walk) ?? '') : '';
                let activeRot = '';
                if (op.rotations?.size || rotBefore?.size) {
                  const ar: string[] = [];
                  for (const p of op.movers) {
                    const r = op.rotations?.get(p) ?? (stepTurned.has(p) ? stepTurned.get(p) : rotBefore?.get(p));
                    if (r) ar.push(`${p}:${rotSigOf(r)}:${seatWorldOf(sm.sample.seat(r.part))}`);
                  }
                  if (ar.length) activeRot = ar.join(';');
                }
                parts.push(`${op.key}\x01${op.join}\x01${op.input}\x01${op.sub}\x01${op.kind}\x01${op.screw ? 1 : 0}\x01${op.returns ? 1 : 0}\x01${op.phases.length}\x01${op.frame.join(',')}\x01${unitLabel}\x01${op.movers.join(',')}\x01${op.stack ? `${op.stack.screw}|${op.stack.order.join(',')}|${op.stack.unstaged?.join(',') ?? ''}` : ''}\x01${ph.kind}|${ph.from.offset.join(',')}|${ph.to.offset.join(',')}|${ph.from.angle}|${ph.to.angle}|${ph.from.fromStart?.join(',') ?? ''}|${ph.to.fromStart?.join(',') ?? ''}|${ph.screwIn ? 1 : 0}\x01${activeRot}`);
              }
            }
            cacheKey = parts.join('\x02');
          }
          const cached = cacheKey !== null ? beatCache.get(cacheKey) : undefined;
          if (cached) {
            recordPlanned(beatKey, cached.movers, beat.continues);
            for (const [p, v] of cached.offsets) setOffset(p, v);
            for (const entry of cached.entries) entry.samples.push(sm);
            if (cached.cfgSig) cached.cfgSig.samples.push(sm);
            into(motion, beatKey, () => new Map()).set(sm, cached.timeline);
            for (const p of cached.movers) joined.add(p);
            return;
          }
          const beatMovers = new Set<string>(), beatOffsets: [string, Vec3][] = [];
          for (const move of beat.moves) for (const op of move.ops) for (const p of op.movers) {
            beatMovers.add(p);
            joined.add(p);
          }
          recordPlanned(beatKey, beatMovers, beat.continues);
          const tracks: Track[] = [];
          const turning = new Set<string>();
          const trains = beat.kind === 'magazine' && trainsAgree(step.key) ? copyTrainsOf(beat) : EMPTY_COPY_TRAINS;
          const addCallout = (kind: string, idx: number, movers: readonly string[]): void => {
            const k = `${kind}:${idx}`, name = idx >= 0 ? labelsOf[k] : undefined;
            if (!name) return;
            const col = into(into(calloutsByStep, beatKey, () => new Map()), k, () => ({ id: `callout_${beatKey}_${kind}_${idx}`, name, members: new Set<string>() }));
            for (const p of movers) col.members.add(key(p));
          };
          const multiTrainTiming = beat.moves.length > 1 ? new Map<number, Pick<Track, 'xf' | 'behaviors'> | null>() : null;
          beat.moves.forEach((move, slot) => {
            const set = `mv_${beatKey}_${slot}`;
            const hasUnitLike = move.ops.some(o => o.kind === 'unit' || o.kind === 'actuate' || o.kind === 'push');
            const units = hasUnitLike ? [...new Set(move.ops.map(op => op.unit).filter((u): u is string => !!u))] : [];
            for (const op of move.ops) {
              const batch = batchIdxOf?.get(op.input) ?? -1;
              const concurrent = batch >= 0 ? (stepTeaching?.concurrent?.findIndex(g => g.includes(batch)) ?? -1) : -1;
              addCallout('batch', batch, op.movers);
              addCallout('concurrent', concurrent, op.movers);
            }
            const labels = [...new Set(move.ops.map(labelOf))];
            const unitNames = units.map(u => bodyName(sm, u, step.join, model.walk)).filter((n): n is string => !!n);
            const setName = labels.length === 1 && labels[0] ? singularName(labels[0]) : Object.hasOwn(labelsOf, 'motion') ? singularName(labelsOf['motion'] as string) : units.length && unitNames.length === units.length ? neutralLabel(model, unitNames.map(singularName), true) : undefined;
            let baseTiming: Pick<Track, 'xf' | 'behaviors'>;
            const trainId = move.train ?? 0;
            const sharedTiming = multiTrainTiming ? into(multiTrainTiming, trainId, () => {
              const trainMoves = beat.moves.filter(m => (m.train ?? 0) === trainId);
              if (trainMoves.length <= 1) return null;
              const xf = move.train !== undefined ? `xf_${beatKey}_${move.train}` : `xf_${beatKey}`;
              const loose = trainMoves.every(m => m.ops.every(o => o.kind !== 'unit' && o.movers.every(q => hardware.has(q))))
                && ((!!beat.slot && !beat.slot.whole) || !trainMoves.some(m => {
                  const bIdx = batchIdxOf?.get(m.input) ?? -1;
                  return bIdx >= 0 && mixedBatchesOf(step.key, step.join).has(bIdx);
                }));
              return { xf, behaviors: loose && allowMag ? { magazine: true, staggerMs: beatMs, manualOrder: true } : { staggerMs: beatMs } };
            }) : null;
            if (sharedTiming) baseTiming = sharedTiming;
            else {
              baseTiming = move.train !== undefined ? { xf: `xf_${beatKey}_${move.train}` } : {};
              if (allowMag && new Set(move.ops.flatMap(o => o.movers)).size > 1 && move.ops.every(o => o.kind !== 'unit' && o.movers.every(q => hardware.has(q)))) {
                baseTiming.xf ??= `xf_${beatKey}_${slot}`;
                baseTiming.behaviors = { magazine: true };
              }
            }
            for (const op of move.ops) {
              const ph = op.phases[move.phase] as Phase;
              if (op.stack && beat.kind === 'magazine') {
                const train = trains.get(stackKeyOf(op));
                const id = train ? `${beatKey}_copies_${train.pieces[0] ?? ''}` : `${beatKey}_${op.input}_${op.stack.screw}`;
                const spreadMm = train ? 0 : literalOf(byId.get(op.join)?.inputs?.[op.input]?.how.spread) ?? STACK_SPREAD_MM;
                const behaviors: Json = { magazine: true, spreadMm, staggerMs: beatMs, manualOrder: true, participantOrder: (train ? train.pieces : op.stack.order).map(key), ...(op.screw ? { screwIn: true } : {}) };
                const from = r3((train ? undefined : op.stack.unstaged) ?? ph.from.offset);
                for (const p of op.movers) {
                  tracks.push({ id: `t_${beatKey}_${p}`, target: key(p), channel: 'translation', startMs: 0, durationMs: beatMs, from, to: r3(ph.to.offset), behaviors: { ...behaviors }, xf: `xf_${id}`, set: `mg_${id}`, ...(labelsOf[String(op.input)] ? { setName: singularName(labelsOf[String(op.input)] as string) } : {}), slot: 0 });
                  setOffset(p, ph.to.offset);
                  beatOffsets.push([p, ph.to.offset]);
                }
                continue;
              }
              const inputLabel = labelOf(op), inputName = inputLabel ? singularName(inputLabel) : setName;
              const heldSet = /\|held\d*$/.test(op.key);
              const entrySet = !heldSet && inputLabel && op.entry !== undefined ? `_part${op.entry}` : '';
              const own = { set: heldSet ? `${set}_${op.key.slice(op.key.lastIndexOf('|') + 1)}` : set + entrySet, ...(heldSet ? { slotSet: set } : {}), ...(!heldSet && inputName !== undefined ? { setName: inputName } : {}), ...(inputName !== undefined ? { calloutOwner: `input_${beatKey}_${entrySet ? op.entry : op.input}` } : {}) };
              const timing: Pick<Track, 'xf' | 'behaviors'> = move.at !== undefined
                ? { xf: `xf_${beatKey}_${move.train}_${move.at}`, behaviors: { progress: ph.kind === 'turn' ? 'linear' : (ph.screwIn ?? (op.phases.length === 1 && op.screw)) ? 'screw' : 'smooth' } }
                : { ...(baseTiming.xf ? { xf: baseTiming.xf } : {}), ...(baseTiming.behaviors ? { behaviors: { ...baseTiming.behaviors } } : {}) };
              const isFeed = (stepTeaching?.feed?.[String(op.input)] ?? 0) > move.phase;
              const suffix = move.at === undefined ? '' : `_input${op.input}_phase${move.phase}`;
              const startMs = (move.at ?? 0) * beatMs;
              for (const p of op.movers) {
                if (ph.kind === 'line' || len(sub(ph.to.offset, ph.from.offset)) > 1e-6) {
                  const behaviors = timing.behaviors || ph.screwIn || isFeed ? { ...(timing.behaviors ?? {}), ...(ph.screwIn ? { screwIn: true } : {}), ...(isFeed ? { feed: true } : {}) } : undefined;
                  tracks.push({ id: `t_${beatKey}_${p}${suffix}`, target: key(p), channel: 'translation', startMs, durationMs: beatMs, from: r3(ph.from.offset), to: r3(ph.to.offset), ...own, slot, ...(timing.xf ? { xf: timing.xf } : {}), ...(behaviors ? { behaviors } : {}) });
                  setOffset(p, ph.to.offset);
                  beatOffsets.push([p, ph.to.offset]);
                }
                if (ph.kind === 'turn' && op.hinge) {
                  const stagger = timing.behaviors?.['staggerMs'];
                  const behaviors = stagger !== undefined || isFeed ? { ...(stagger !== undefined ? { staggerMs: stagger } : {}), ...(isFeed ? { feed: true } : {}) } : undefined;
                  tracks.push({ ...rotationTrack(`r_${beatKey}_${p}${suffix}`, p, op, ph.from.angle, ph.to.angle, beatMs), startMs, set, ...(setName !== undefined ? { setName } : {}), slot, ...(timing.xf ? { xf: timing.xf } : {}), ...(behaviors ? { behaviors } : {}) });
                  turning.add(p);
                  if (Math.abs(ph.to.angle) > 1e-9) held.set(p, { angle: ph.to.angle, op }); else held.delete(p);
                }
              }
            }
          });
          for (const [p, h] of held) if (!turning.has(p) && visible.has(p)) tracks.push(rotationTrack(`r_${beatKey}_${p}`, p, h.op, h.angle, h.angle, beatMs));
          applyWorkingFrameTracks(tracks, sm, step.join, beats, b, visible, beatKey, beatMs, 0, group.rotated);
          // A unit worked on turned and then turned over as a whole is back at its CAD attitude once it is on: its bench frame ends with this step, and so does that turn.
          if (held.size && b === beats.length - 1) for (const done of beats) for (const move of done.moves) for (const op of move.ops) {
            if (op.kind !== 'unit' || !op.unit || !sm.frames.get(op.unit)?.rotation) continue;
            const over = held.get(op.movers[0] ?? '')?.op;
            if (over?.kind === 'actuate' && op.movers.every(p => held.get(p)?.op === over)) for (const p of op.movers) held.delete(p);
          }
          const recorded = recordTracks(beatKey, sm, tracks);
          const timeline = beatTimeline(beat);
          into(motion, beatKey, () => new Map()).set(sm, timeline);
          if (cacheKey !== null && held.size === 0 && !stepHasHinge) beatCache.set(cacheKey, { entries: recorded.entries, cfgSig: recorded.cfgSig, offsets: beatOffsets, movers: beatMovers, timeline });
        });
        forEachAdded(state.beats[beats.length - 1] as ReadonlySet<string>, state.finish, p => addTo(revealByStep, step.key, key(p)));
        updateInstalled();
      });
    }
  }

  const backfillStarts = (starts: ReadonlyMap<SampleModel, ReadonlySet<string>> | undefined, part: string, existing: Map<SampleModel, Vec3> | undefined): Map<SampleModel, Vec3> | undefined => {
    if (!starts?.size) return existing;
    if (!existing) {
      const built = new Map<SampleModel, Vec3>();
      for (const sm of samples) if (starts.get(sm)?.has(part)) built.set(sm, ZERO3);
      return built.size ? built : undefined;
    }
    let extra = false;
    for (const [sm, start] of starts) if (start.has(part) && !existing.has(sm)) {
      extra = true;
      break;
    }
    if (!extra) return existing;
    const merged = new Map<SampleModel, Vec3>();
    for (const sm of samples) {
      const ex = existing.get(sm);
      if (ex !== undefined) merged.set(sm, ex);
      else if (starts.get(sm)?.has(part)) merged.set(sm, ZERO3);
    }
    return merged;
  };
  for (const [stageId, nonZeroParts] of stageHasNonZero) {
    const starts = stageEntryStarts.get(stageId), partsMap = firstPoses.get(stageId);
    if (!starts?.size || !partsMap) continue;
    for (const part of nonZeroParts) if (!conditionParts.has(part)) {
      const pk = key(part);
      const reqs = partsMap.get(pk);
      const merged = reqs ? backfillStarts(starts, part, reqs) : undefined;
      if (merged && merged !== reqs) partsMap.set(pk, merged);
    }
  }
  for (const stage of stages) {
    const sr = silentReveals.get(stage.id);
    const so = stageSilentOrder.get(stage.id);
    const fp = firstPoses.get(stage.id);
    const se = stageEntry.get(stage.id);
    const eo = stageEntryOrder.get(stage.id);
    if (sr && so) sortMapByOrder(sr, so);
    if (fp && so) sortMapByOrder(fp, so);
    if (se && eo) sortMapByOrder(se.pose, eo);
  }

  {
    const axisIds = model.project.space.axes.map(axis => axis.id);
    const partSources = new Map<string, (readonly (readonly SampleModel[])[])[]>();
    const addSource = (part: string, byValue: ReadonlyMap<string, SampleModel[]>): void => {
      if (byValue.size >= 2 && !conditionParts.has(part) && !isStandIn(part)) pushTo(partSources, part, [...byValue.values()]);
    };
    for (const group of beatGroups.values()) {
      const byTrack = new Map<string, { part: string; entries: TrackEntry[] }>();
      for (const entry of group.byKey.values()) {
        const part = partOfPose.get(entry.track.target);
        if (part) into(byTrack, entry.track.id, () => ({ part, entries: [] })).entries.push(entry);
      }
      for (const { part, entries } of byTrack.values()) if (entries.length >= 2) {
        const byValue = new Map<string, SampleModel[]>();
        for (const { track: t, samples: ss } of entries) {
          const list = into(byValue, JSON.stringify([t.channel, t.from, t.to, t.mid ?? null, t.pivot ?? null, t.startMs, t.durationMs]), () => []);
          for (const sm of ss) list.push(sm);
        }
        addSource(part, byValue);
      }
    }
    for (const parts of firstPoses.values()) for (const [k, poses] of parts) {
      const part = partOfPose.get(k);
      if (!part || poses.size < 2) continue;
      const byValue = new Map<string, SampleModel[]>();
      for (const [sm, pose] of poses) pushTo(byValue, JSON.stringify(r3(pose)), sm);
      addSource(part, byValue);
    }
    const smIndex = new Map<SampleModel, number>(samples.map((sm, i) => [sm, i]));
    const axisCodes: Int32Array[] = axisIds.map(axis => {
      const codes = new Int32Array(samples.length), seen = new Map<string, number>();
      for (let i = 0; i < samples.length; i++) codes[i] = into(seen, String((samples[i] as SampleModel).sample.params[axis] ?? ''), () => seen.size);
      return codes;
    });
    for (const [part, sources] of partSources) {
      const chosen = separatingAxesForSources(axisIds, axisCodes, smIndex, sources);
      if (!chosen.size) continue;
      divergentAxes.set(part, chosen);
      scopedParts.set(key(part), part);
      const plainKey = key(part);
      for (const stage of stages) {
        const parts = firstPoses.get(stage.id);
        const poses = backfillStarts(stageEntryStarts.get(stage.id), part, parts?.get(plainKey));
        if (!poses) continue;
        parts?.delete(plainKey);
        const dstParts = parts ?? into(firstPoses, stage.id, () => new Map());
        const staged = silentReveals.get(stage.id);
        const wasStaged = !!staged?.delete(plainKey);
        for (const [sm, pose] of poses) {
          const pk = poseKey(part, sm);
          into(dstParts, pk, () => new Map()).set(sm, pose);
          if (wasStaged && !staged?.has(pk)) staged?.set(pk, pose);
        }
      }
      for (const [stage, entry] of stageEntry) if (entry.pose.delete(plainKey)) for (const [sm, off] of entryPoses.get(stage)?.get(part) ?? []) entry.pose.set(poseKey(part, sm), off);
    }
  }

  const errors: Problem[] = [...jumps, ...misordered], untitled: Problem[] = [];
  const stepPlays = (beatKey: string): boolean => (motion.get(beatKey)?.size ?? 0) > 0 || stepSamples.has(beatKey);
  const beatKeys = (step: GuideStep): string[] => Array.from({ length: beatsOfStep.get(step.key) ?? 1 }, (_, b) => beatKeyOf(step.key, b));
  errors.push(...initialPoseCollisions(firstPoses), ...uncheckedPlayback(model, samples, (step, m) => beatKeys(step).map(k => motion.get(k)?.get(m))));

  for (const [stepKey, group] of beatGroups) {
    const tracks: Track[] = [];
    let hasScoped = false;
    for (const { track } of group.byKey.values()) if (scopedParts.has(track.target)) {
      hasScoped = true;
      break;
    }
    const emit = (entries: readonly TrackEntry[], sm: SampleModel, scoped: boolean): void => {
      for (const { track } of entries) {
        const t: Track = { ...track, ...(track.behaviors ? { behaviors: { ...track.behaviors } } : {}), cfg: sm.sample.key };
        const part = scoped ? scopedParts.get(t.target) : undefined;
        if (part) {
          t.target = poseKey(part, sm);
          t.id += '#' + scopeToken(sm, part);
        }
        tracks.push(t);
      }
    };
    for (const { entries, samples: cfgSamples } of group.byCfgSig.values()) {
      const scopedIn = hasScoped ? [...new Set(entries.flatMap(e => {
        const p = scopedParts.get(e.track.target);
        return p ? [p] : [];
      }))] : [];
      if (!scopedIn.length) {
        emit(entries, cfgSamples[0] as SampleModel, false);
        continue;
      }
      const seenTokens = new Set<string>();
      for (const sm of cfgSamples) {
        const tokenKey = scopedIn.map(p => scopeToken(sm, p)).join('\0');
        if (!seenTokens.has(tokenKey)) {
          seenTokens.add(tokenKey);
          emit(entries, sm, true);
        }
      }
    }
    const conflict = scheduleSlots(stepKey, tracks);
    const split = unifyTransforms(stepKey, tracks);
    if (conflict) errors.push(trackCollision(`${conflict} plays in a different order in ${stepKey} at different configurations`));
    if (split) errors.push(trackCollision(split));
    const seen = new Map<string, Track>();
    const kept: Track[] = [];
    const sig = (t: Track): string => JSON.stringify([t.from, t.to, t.mid ?? null, t.slot, t.pivot ?? null, t.startMs, t.durationMs]);
    for (const t of tracks) {
      const prior = seen.get(t.id);
      if (!prior) {
        seen.set(t.id, t);
        kept.push(t);
        continue;
      }
      if (sig(prior) !== sig(t)) {
        errors.push(trackCollision(`${t.target} would move two different ways in ${stepKey} (${t.channel})`));
        continue;
      }
      if (prior.calloutOwner !== t.calloutOwner) delete prior.calloutOwner;
      const transform = reconcileTransform(prior, t);
      if (transform) errors.push(trackCollision(`${t.target} ${transform} in ${stepKey} at different configurations`));
    }
    const riding = new Map(kept.flatMap(t => t.slotSet && t.set ? [[`${t.target}\u0000${t.set}`, t.slotSet] as const] : []));
    for (const t of kept) {
      const slotSet = t.set ? riding.get(`${t.target}\u0000${t.set}`) : undefined;
      if (slotSet && !t.slotSet) t.slotSet = slotSet;
    }
    kept.sort((a, b) => a.startMs - b.startMs || (a.slot ?? 0) - (b.slot ?? 0) || (a.target < b.target ? -1 : a.target > b.target ? 1 : a.channel < b.channel ? -1 : 1));
    tracksByStep.set(stepKey, kept);
    trackCount += kept.length;
  }

  const membersOf = new Map(groups.map(g => [String(g['id']), (g['members'] as string[] | undefined) ?? []]));
  const focusHidden = new Set<string>();
  const replacementAims = new Map<number, string[]>();
  const focusOf = (step: GuideStep, beatKey: string, cover = false, head = 0, headFocus?: Ref[]): string[] | undefined => {
    const join = byId.get(step.join);
    const camera = join ? resolvedCamera(cameraOf(graph, join)) : undefined;
    const authoredFocus = cover ? camera?.cover?.focus : headFocus ?? (head > 0 ? undefined : camera?.focus);
    if (join && authoredFocus) {
      const refs = authoredFocus.map(ref => {
        const tokens = focusRef(model, ref), views = new Set<string>();
        for (const sm of samples) for (const member of sm.states.get(step.key)?.context?.participants ?? []) {
          if (member.kind === 'smart' && 'result' in ref && member.source === ref.result) views.add(member.target);
          if (member.kind === 'occurrence' && member.sources.some(id => tokens.includes(key(id)))) views.add(member.target);
          if (member.kind === 'generated' && 'result' in ref && ref.result === step.join) views.add(member.target);
        }
        return views.size ? [...views] : tokens;
      });
      const active = Object.keys(join.sets ?? {}).flatMap(id => {
        const j = byId.get(id);
        if (j?.verb !== 'smart' || !j.descriptor) return [];
        return [{ id, descriptor: j.descriptor, kind: smartDescriptor(model.project, j.descriptor)?.kind ?? 'smart' }];
      });
      const targets = refs.map(tokens => {
        const source = active.find(r => tokens.includes(smartTarget(r.kind, r.id)));
        if (!source) return tokens;
        return [...tokens, ...focusReplacements(source, active, smartDescriptors(model.project))];
      });
      if (!cover && targets.some((tokens, i) => tokens.length !== refs[i]?.length)) replacementAims.set(steps.length, targets.flat());
      lintFocus(errors, focusHidden, join.id, cover, targets, shownByStep.get(beatKey) ?? shownByStep.get(step.key), membersOf, stepSamples.get(step.key), sm => {
        const sc = scenes.states.get(sm)?.get(step.key);
        return sc ? { has: sc.hasStart } : undefined;
      });
      return [...new Set(refs.flat())];
    }
    if (step.kind !== 'copies') return undefined;
    if (samples.some(sm => sm.states.get(step.key)?.represented?.length)) return [];
    const smartTokens = join?.sets ? [...new Set(samples.flatMap(sm => [...(scenes.states.get(sm)?.get(step.key)?.extras.values() ?? [])].flatMap(m => m.kind === 'smart' && Object.hasOwn(join.sets ?? {}, m.join) ? [m.target] : [])))] : [];
    const subject = subjectByStep.get(beatKey);
    if (subject?.size) return [...new Set([...subject, ...smartTokens])].sort();
    if (smartTokens.length && !(tracksByStep.get(beatKey) ?? []).length) return smartTokens.sort();
    const out = new Set<string>();
    for (const t of tracksByStep.get(beatKey) ?? []) out.add(atomOf.get(t.target.slice(4)) ?? t.target);
    if (!out.size) for (const k of revealByStep.get(beatKey) ?? []) if (scenes.members.get(k)?.kind !== 'generated') out.add(atomOf.get(k.slice(4)) ?? k);
    return [...out].sort();
  };

  for (const tracks of tracksByStep.values()) {
    const byXf = new Map<string, Track[]>();
    for (const t of tracks) if (t.xf && t.channel === 'translation' && t.behaviors?.['staggerMs'] !== undefined && t.behaviors['spreadMm'] === undefined) pushTo(byXf, t.xf, t);
    for (const train of byXf.values()) {
      if (train.some(t => !t.behaviors?.['magazine'])) {
        for (const t of train) t.behaviors = stripMagazine(t.behaviors);
        continue;
      }
      const order = [...new Set([...train].sort((a, b) => (a.slot ?? 0) - (b.slot ?? 0)).map(t => t.target.replace(/#build:.*$/, '')))];
      for (const t of train) t.behaviors = { ...t.behaviors, participantOrder: order };
    }
  }
  const steps: Json[] = [];
  const stepByKey = new Map<string, Json>();
  const rowJoin = new WeakMap<Json, string>();
  const rowStep = new Map<string, { step: string; first: boolean }>();
  const continuation = new Map<string, { after: string } | null>();
  const narrationRefused = new Set<string>();
  const firstHeadDone = new Set<string>();
  const headsSeen = new Map<string, number>();
  const headAddresses = new Map<string, Set<string>>();
  const foldedCameras = new Set<string>();
  const joinsPlayed = new Set<string>();
  const viewEntries: ViewEntry[] = [];
  const cameraSlots: CameraSlot[] = [];
  const stepViews: StepViewMeta[] = [];
  const stageTimelines: Record<string, Json> = {};
  const copyLayouts: CopyLayoutEntry[] = [];
  const report: CompileResult['steps'] = [];
  const smartRecords = new Map(stages.map(stage => [stage.id, scenes.smart.get(stage.steps[0]?.key ?? '') ?? []]));
  const playsStep = (step: string, sm: SampleModel): boolean => {
    for (let b = 0, n = beatsOfStep.get(step) ?? 1; b < n; b++) if (motion.get(beatKeyOf(step, b))?.has(sm)) return true;
    return false;
  };
  const rowPlays = (row: string, sm: SampleModel): boolean => {
    if (motion.get(row)?.has(sm)) return true;
    const at = rowStep.get(row);
    return !!at?.first && !!stepSamples.get(at.step)?.has(sm.sample.key) && !playsStep(at.step, sm);
  };
  const ownParts = new Map<SampleModel, PartSet>();
  const ownPartsOf = (sm: SampleModel): PartSet => into(ownParts, sm, () => new BitBuilder(undefined, table).addAll(sm.sample.occIds).freeze());
  const ownExtras = new Map<SampleModel, Set<string>>();
  for (const shown of shownByStep.values()) for (const [sm, entry] of shown) for (const target of entry.extras ?? []) if (!target.startsWith('occ|')) addTo(ownExtras, sm, target);
  for (const stage of stages) {
    const entry = stageEntry.get(stage.id) ?? { visible: new Set<string>(), pose: new Map<string, Vec3>() };
    for (const p of stageEntryBits.get(stage.id) ?? []) entry.visible.add(key(p));
    for (const t of stageEntryExtras.get(stage.id) ?? []) entry.visible.add(t);
    const pose: Record<string, number[]> = {};
    for (const [k, v] of entry.pose) if (!k.startsWith('tmpdup|')) pose[k] = r3(v);
    for (const [k, v] of silentReveals.get(stage.id) ?? []) if (!(k in pose) && !k.startsWith('tmpdup|')) pose[k] = r3(v);
    const segments: Json[] = [];
    const onScreen = new Set(entry.visible);
    const settleVisibility = (row: string, step: GuideStep, reveal: string[], hide: string[]): void => {
      const now = new BitBuilder(undefined, table), later = new BitBuilder(undefined, table), own = new BitBuilder(undefined, table);
      const nowExtras = new Set<string>(), laterExtras = new Set<string>(), extras = new Set<string>();
      for (const sm of samples) if (rowPlays(row, sm)) {
        own.addAll(ownPartsOf(sm));
        for (const target of ownExtras.get(sm) ?? []) extras.add(target);
        const at = shownByStep.has(row) ? row : step.key;
        for (const k of new Set([step.key, ...beatKeys(step)])) {
          const shown = shownByStep.get(k)?.get(sm);
          if (!shown) continue;
          later.addAll(shown.parts);
          for (const target of shown.extras ?? []) laterExtras.add(target);
          if (k !== at) continue;
          now.addAll(shown.parts);
          for (const target of shown.extras ?? []) if (extras.has(target)) nowExtras.add(target);
        }
      }
      for (const k of hide) onScreen.delete(k);
      for (const k of reveal) onScreen.add(k);
      if (!now.size) return;
      const move = (k: string, from: string[], to: string[]): void => {
        const at = from.indexOf(k);
        if (at >= 0) from.splice(at, 1);
        to.push(k);
      };
      const partKeys = (set: Iterable<string>): string[] => [...set].map(p => key(p)).filter(k => k.startsWith('occ|'));
      const missing = [...partKeys(now.freeze()), ...nowExtras].filter(k => !onScreen.has(k));
      const left = [...partKeys([...own.freeze()].filter(p => !later.has(p))), ...[...extras].filter(k => !laterExtras.has(k))].filter(k => onScreen.has(k));
      for (const k of missing) { move(k, hide, reveal); onScreen.add(k); }
      for (const k of left) { move(k, reveal, hide); onScreen.delete(k); }
      reveal.sort();
      hide.sort();
    };
    const waitsAtItsStart = (k: string, own: readonly Track[]): boolean => {
      if (entry.visible.has(k)) return false;
      for (const seg of segments) {
        const seen = [((seg['bridgeBefore'] as Json)['visibility'] as Json)['reveal'], (seg['visibility'] as Json)['reveal']] as string[][];
        if (seen.some(list => list.includes(k)) || (seg['tracks'] as Track[]).some(t => t.target === k)) return false;
      }
      const first = (channel: Track['channel']) => own.filter(t => t.target === k && t.channel === channel).sort((a, b) => a.startMs - b.startMs)[0];
      const at = pose[k] ?? [0, 0, 0];
      const moved = first('translation');
      const turned = first('rotation');
      return (!moved || !moved.from.some((v, i) => Math.abs(v - (at[i] ?? 0)) > 1e-6)) && (!turned || turned.from.slice(0, 3).every(v => Math.abs(v) <= 1e-6));
    };
    for (const step of stage.steps) {
      const join = byId.get(step.join) as Join;
      const text = presentationOf(graph, step.join);
      const copies = step.kind === 'copies';
      if (!continuation.has(join.id)) {
        const last = steps[steps.length - 1];
        const prior = last ? rowJoin.get(last) : undefined;
        const ok = !!text.continues && prior === text.continues && last?.['stageId'] === stage.id;
        continuation.set(join.id, ok ? { after: String(last?.['key'] ?? '') } : null);
        lintContinuation(errors, warnings, graph, join.id, ok ? prior : undefined, prior, physicalRests);
      }
      const explicit = !!continuation.get(join.id);
      const numbering = !copies && keepsNumbering(join.id) ? numberingOf(step.key) : null;
      let head = -1, stepTitle = '';
      if (numbering?.folded.length) lintFoldedHeads(warnings, foldedCameras, graph, join, step.cls, numbering.folded);
      beatKeys(step).forEach((beatKey, b) => {
        const tracks = (tracksByStep.get(beatKey) ?? []).map(({ slot: _slot, cfg: _cfg, ...t }) => t);
        rowStep.set(beatKey, { step: step.key, first: b === 0 });
        const follower = !!beatShape.get(beatKey)?.continues;
        const ownReveals = follower ? [] : [...(revealByStep.get(beatKey) ?? [])].sort();
        const carried = explicit && !follower ? ownReveals.filter(k => k.startsWith('occ|') && waitsAtItsStart(k, tracks)) : [];
        let chainHead: Json | undefined;
        if (carried.length) for (let i = segments.length - 1; i >= 0; i--) if (!stepByKey.get(String(segments[i]?.['stepKey']))?.['continues']) {
          chainHead = segments[i];
          break;
        }
        if (chainHead) {
          const vis = (chainHead['bridgeBefore'] as Json)['visibility'] as { reveal: string[] };
          vis.reveal = [...new Set([...vis.reveal, ...carried])].sort();
        }
        const bridgeReveals = chainHead ? ownReveals.filter(k => !carried.includes(k)) : ownReveals;
        const hides = follower ? [] : [...(hideByStep.get(beatKey) ?? [])].filter(k => !bridgeReveals.includes(k)).sort();
        for (const k of carried) onScreen.add(k);
        if (follower) for (const k of bridgeReveals) onScreen.add(k);
        else settleVisibility(beatKey, step, bridgeReveals, hides);
        const camera = resolvedCamera(cameraOf(graph, join));
        if (camera?.orientationLink && linkProblem(graph, join)) delete camera.orientationLink;
        const shape = b ? beatShape.get(beatKey) : undefined;
        if (!shape?.continues) {
          head = (numbering ? numbering.of(b) : undefined) ?? head + 1;
          const authored = authoredTitle(graph, step, head);
          const shown = copies ? stepSamples.has(step.key) : stepPlays(beatKey);
          stepTitle = authored.title;
          if (shown) joinsPlayed.add(join.id);
          if (shown && !copies && !explicit && (step.cls > 0 || head > 0)) addTo(headAddresses, join.id, `class${step.cls + 1}:${head}`);
          if (authored.missing && shown) untitled.push(titleMissing(step.join, authored.missing));
        }
        const chained = !!shape?.continues || explicit;
        const firstHead = !shape?.continues && !firstHeadDone.has(join.id);
        const address = copies ? null : `class${step.cls + 1}:${head}`;
        const own = opts.headCameras === false || !address ? undefined : camera?.heads?.[address] ?? (head > 0 ? camera?.heads?.[String(head)] : undefined);
        if (head > 0 && !explicit) headsSeen.set(join.id, Math.max(headsSeen.get(join.id) ?? 0, head));
        const headCamera: typeof camera = own ? { ...camera, ...(own.view !== undefined ? { view: own.view } : {}), ...(own.zoom !== undefined ? { zoom: own.zoom } : {}), reason: own.reason } : camera;
        if (own?.view !== undefined && headCamera) delete headCamera.orientationLink;
        const focus = follower || explicit || (camera?.focus === null && firstHead && !own?.focus) ? undefined : focusOf(step, beatKey, false, firstHead ? 0 : 1, own?.focus);
        if (!shape?.continues) firstHeadDone.add(join.id);
        const out: Json = { key: beatKey, id: beatKey, title: stepTitle, desc: b || copies ? '' : text.body ?? '', stageId: stage.id, group: stage.label, ...(focus ? { focus } : {}), ...(chained ? { continues: true } : {}), ...(text.phase ? { phase: text.phase } : {}) };
        rowJoin.set(out, join.id);
        if ((join.verb === 'prepare' || join.verb === 'inspect') && !b) out['scopedOperations'] = scopedOperations(model, samples, join.id);
        if (join.verb === 'inspect') out['inspection'] = true;
        else if (join.verb === 'actuate' && borrowsScene(join, byId)) Object.assign(out, { inspection: true, borrowed: true });
        if (join.verb === 'inspect' && join.base && join.parts?.length && step.kind === 'taught') out['inspectionTargets'] = [...(subjectByStep.get(step.key) ?? [])].sort();
        if (join.verb !== 'state' && join.sets) {
          const states = Object.keys(join.sets).flatMap(id => {
            const smart = byId.get(id);
            return smart?.verb === 'smart' ? [smartTargetOf(model, smart)] : [];
          });
          if (states.length) out['stateTargets'] = states.sort();
        }
        if (camera?.cover?.focus != null) out['cover'] = { focus: focusOf(step, beatKey, true) ?? [] };
        const face = faces.get(step.join);
        const keepsView = copies && steps.at(-1)?.['stageId'] === stage.id;
        viewEntries.push({ step: out, join, copies, follower: chained || copies, camera: copies ? undefined : headCamera, face });
        stepViews.push({ key: beatKey, join: join.id, stage: stage.id, copies, cls: step.cls, head, follower: chained || copies, ...(keepsView ? { keepsView: true as const } : {}), face, ...(camera?.cover?.focus != null ? { coverFocus: true as const } : {}) });
        cameraSlots.push({
          key: beatKey, join: join.id, stage: stage.id, follower: chained || keepsView, ...(own && !chained ? { local: true as const } : {}), ...(keepsView ? { keepsView: true as const } : {}), authored: !copies && !!(headCamera?.view || headCamera?.orientationLink),
          ...(copies ? { copies: true as const } : {}), ...(!copies && headCamera?.orientationLink ? { link: headCamera.orientationLink.join } : {}), ...(!copies && headCamera?.zoom !== undefined ? { zoom: true as const } : {}),
          ...(!copies && focus !== undefined ? { focus: true as const } : {}), ...(!copies && camera?.protected ? { protected: true } : {}), face
        });
        steps.push(out);
        stepByKey.set(beatKey, out);
        const inherited = focus === undefined && !follower && !explicit && !copies;
        const origin = inherited ? focusOrigin(steps, steps.length - 1).sourceIdx : -1;
        const aim = origin < 0 ? [] : replacementAims.get(origin) ?? resolveStepFocus(steps, origin);
        const unseen: Problem[] = [];
        if (aim.length && !focusHidden.has(join.id)) lintFocus(unseen, new Set(), join.id, false, [aim], shownByStep.get(beatKey) ?? shownByStep.get(step.key), membersOf, stepSamples.get(step.key), sm => {
          const sc = scenes.states.get(sm)?.get(step.key);
          return sc ? { has: sc.hasStart } : undefined;
        });
        if (unseen.length) {
          focusHidden.add(join.id);
          const where = unseen.flatMap(p => p.sample ? [p.sample] : []);
          const some = unseen.some(p => !p.sample) || !where.length ? '' : ` in ${where.length === 1 ? where[0] : `${where.length} configurations, ${where[0]} among them`}`;
          warnings.push({ code: 'FOCUS_HIDDEN', warning: true, join: join.id, message: `${join.id} carries on the aim of the step before it, parts it does not show${some}: the reader would look at empty space`, alternatives: ['name its aim: camera.focus, [] for all it shows'] });
        }
        const sets = [
          ...(b ? [] : [...(setsByStep.get(step.key)?.values() ?? [])].map(pt => ({ id: pt.id, ...(pt.name ? { name: `${pt.copies}x ${pt.name}` } : {}), members: [...pt.sources].sort() }))),
          ...[...(calloutsByStep.get(beatKey)?.values() ?? [])].map(s => ({ id: s.id, name: s.name, members: [...s.members].sort() })),
        ];
        segments.push({
          kind: 'step', stepKey: beatKey, durationMs: Math.max(beatMs, ...tracks.map(t => t.startMs + t.durationMs)),
          bridgeBefore: { kind: 'bridge', durationMs: segments.length ? BRIDGE_MS : 0, visibility: { reveal: bridgeReveals, hide: hides }, tracks: [] },
          visibility: { reveal: [], hide: [] }, tracks, behaviors: {}, focusEffective: resolveStepFocus(steps, steps.length - 1), ...(sets.length ? { sets } : {}),
        });
      });
      const keys = beatKeys(step);
      for (let head = 0; head < keys.length;) {
        let end = head + 1;
        while (end < keys.length && beatShape.get(elemAt(keys, end))?.continues) end++;
        const headKey = elemAt(keys, head);
        const at = samples.filter(b => rowPlays(headKey, b));
        const after = continuation.get(join.id)?.after;
        report.push({ key: headKey, join: step.join, kind: step.kind, stage: stage.id, title: String(stepByKey.get(headKey)?.['title'] ?? ''), beats: end - head, families: [...new Set(at.map(b => familyLabel(b.sample.family)))], samples: at.map(b => b.sample.label) });
        if (after && !narrationRefused.has(join.id)) {
          const missing = at.find(b => !rowPlays(after, b));
          if (missing) {
            narrationRefused.add(join.id);
            errors.push(previousNotAdmitted(join.id, text.continues ?? '', missing.sample.label));
          }
        }
        head = end;
      }
    }
    const copies = [...(patternsByStage.get(stage.steps[0]?.key ?? '')?.values() ?? [])];
    const standIns = new Map<string, { step: string; at: number[] }>();
    const now = new Map(Object.entries(pose));
    for (const seg of segments) {
      for (const t of [...(((seg['bridgeBefore'] as Json)['visibility'] as Json)['reveal'] as string[]), ...((seg['tracks'] as Track[]).map(t => t.target))]) {
        if (toolSources.has(t) && !standIns.has(t)) standIns.set(t, { step: String(seg['stepKey']), at: now.get(toolSources.get(t) ?? '') ?? [0, 0, 0] });
      }
      for (const t of seg['tracks'] as Track[]) if (t.channel === 'translation') now.set(t.target, t.to);
    }
    for (const [token, { step, at }] of standIns) {
      const id = token.slice('tmpdup|'.length);
      const sourceTarget = toolSources.get(token) ?? '';
      let offset = at.map(v => (v ? -v : 0));
      if (!offset.some(v => Math.abs(v) > 1e-9)) {
        const own = segments.flatMap(seg => (seg['tracks'] as Track[]).filter(t => t.target === token && t.channel === 'translation'));
        const start = own.map(t => t.from).find(v => v.some(x => Math.abs(x) > 1e-9)) ?? own.map(t => t.to).find(v => v.some(x => Math.abs(x) > 1e-9));
        if (start) {
          offset = start.map(roundTo);
          for (const t of own) {
            t.from = t.from.map((v, i) => roundTo(v - (start[i] ?? 0)));
            t.to = t.to.map((v, i) => roundTo(v - (start[i] ?? 0)));
          }
        }
      }
      copies.push({ id, sourceTarget, createdAtStepKey: step, copies: 1, offset: offset as Vec3, columns: 0, rowOffset: [0, 0, 0], slot: 1, sources: new Set([sourceTarget]), standsFor: new Set() });
    }
    errors.push(...stageCopyProblems(stage.label, entry.visible, toolSources, copies));
    const narration = copies.map(narrationCopyRecord);
    for (const pt of copies) if (pt.layout) copyLayouts.push({ stage: stage.id, id: pt.id, step: pt.createdAtStepKey, copies: pt.copies, layout: pt.layout, grid: { offset: pt.offset, rowOffset: pt.rowOffset, columns: pt.columns } });
    stageTimelines[stage.id] = {
      version: 1, id: stage.id, label: stage.label,
      initial: { visible: [...entry.visible].sort(), pose, rotation: {}, rotationPivot: {} }, segments,
      ...(narration.length ? { narrationDuplicates: narration } : {}),
      ...(smartRecords.get(stage.id)?.length ? { smartObjects: smartRecords.get(stage.id) } : {}),
    };
  }
  stageSmartObjects(model, stages.map(s => s.id), stageTimelines, steps, new Map(stages.map(stage => [stage.id, scenes.initials.get(stage.steps[0]?.key ?? '') ?? new Map<string, string>()])));
  errors.push(...rowAdmissionProblems(model, samples, { firstRow: String(steps[0]?.['key'] ?? ''), beatKeys, stepSamples, motion, plannedRows, tracksByStep, beatShape, toolSources }));
  for (const { stage, record } of contextRecords(model, contextSteps)) {
    const tl = stageTimelines[stage];
    if (tl) tl['smartObjects'] = [...((tl['smartObjects'] as Json[] | undefined) ?? []), record];
  }
  if (!opts.familyAlone) errors.push(...unknownCameraHeads(graph, joinsPlayed, foldedCameras, headAddresses, headsSeen));
  for (const p of applyStepViews(viewEntries, graph.presentation.home, { chapters: graph.presentation.chapters, admission: report })) (p.warning ? warnings : errors).push(p);
  const carts = unitCarts(model, samples, atomOf, new Map(steps.map((st, i) => [String(st['key']), i])));
  const cartIds = new Set(carts.map(cart => String(cart['id'])));
  const segmentByStep = new Map<string, Json>();
  for (const t of Object.values(stageTimelines)) for (const seg of t['segments'] as Json[]) {
    const k = String(seg['stepKey']);
    if (!segmentByStep.has(k)) segmentByStep.set(k, seg);
  }
  for (const [stepKey, units] of appearing) {
    const segment = segmentByStep.get(stepKey);
    const named = [...units].map(([unit, name]) => ({ id: unitCartId(unit), name })).filter(entry => cartIds.has(entry.id)).sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
    if (segment && named.length) segment['sets'] = [...((segment['sets'] as Json[] | undefined) ?? []), ...named];
  }
  const doc: Json = {
    version: 2, _rev: graph.rev, format: SEQUENCE_FORMAT, dataset: graph.dataset,
    seq: {
      subassembly: graph.presentation.title ?? model.project.projectId, unit: 'mm', steps, groups, roleGroup,
      ...(carts.length ? { carts } : {}), timelineVersion: 1, stageOrder: stages.map(s => s.id), stageTimelines,
      authority: { version: 1, authoring: 'sequence' }, ...(graph.covers ? { covers: graph.covers.map(entry => ({ ...entry })) } : {}),
    },
  };
  const copyViews = opts.layoutCopies === false ? {} : layoutCopyGrids(doc, copyLayouts, opts.copyViews);
  return { doc, steps: report, warnings, errors, untitled, cameraSlots, copyLayouts, copyViews, stats: { steps: steps.length, stages: stages.length, tracks: trackCount, groups: groups.length, carts: carts.length }, divergentAxes: Object.fromEntries([...divergentAxes].map(([p, set]) => [p, [...set].sort()])), stepViews };
}

function lintSceneJump(jumps: Problem[], model: GraphModel, step: GuideStep, sm: SampleModel, part: string, was: Vec3, at: Vec3): void {
  if (!isZero(sub(was, at), 1e-6) && !jumps.some(j => j.join === step.join && j.sample === sm.sample.label)) jumps.push({ code: 'SCENE_JUMP', join: step.join, sample: sm.sample.label, message: `${occName(model.project, part)} is shown at one spot when ${step.key} starts and the step needs it at another, ${Math.round(len(sub(at, was)))} mm away, with no move between: it would jump`, alternatives: ['build it in the chapter it is used in, or use it in a later chapter'] });
}

function lintRowOrder(misordered: Problem[], step: GuideStep, sm: SampleModel, rows: readonly number[]): void {
  const back = rows.findIndex((r, i) => i > 0 && r <= (rows[i - 1] ?? -1));
  if (back > 0 && !misordered.some(p => p.join === step.join && p.sample === sm.sample.label)) misordered.push({ code: 'BATCH_ROW_ADMISSION', join: step.join, sample: sm.sample.label, message: `${step.key} would lay ${sm.sample.label}'s beat ${back + 1} on row ${(rows[back] ?? 0) + 1}, at or before its beat ${back} on row ${(rows[back - 1] ?? 0) + 1}, out of the order it was checked in: a beat would be dropped or replayed`, alternatives: ['teach the batches of a concurrent group with no other input between them', 'give the input between them a batch of its own outside the group'] });
}

function initialPoseCollisions(firstPoses: ReadonlyMap<string, ReadonlyMap<string, ReadonlyMap<SampleModel, Vec3>>>): Problem[] {
  const out: Problem[] = [];
  for (const [stage, parts] of firstPoses) for (const [part, requirements] of parts) {
    const values = [...requirements].sort(([a], [b]) => a.sample.key.localeCompare(b.sample.key));
    const first = values[0];
    if (first && values.some(([, pose]) => !isZero(sub(pose, first[1]), 1e-6))) out.push({ code: 'INITIAL_POSE_COLLISION', subject: part, message: `${part} needs different initial poses in ${stage} for ${values.map(([sm]) => sm.sample.label).join(', ')}: one chapter cannot play both`, alternatives: ['use distinct occurrences or chapters for different teaching poses'] });
  }
  return out;
}

function uncheckedPlayback(model: GraphModel, samples: readonly SampleModel[], played: (step: GuideStep, m: SampleModel) => (string[] | undefined)[]): Problem[] {
  const byFamily = new Map<string, SampleModel[]>();
  for (const m of samples) pushTo(byFamily, m.sample.family, m);
  const groups: { checked: SampleModel; others: SampleModel[]; fam: string }[] = [];
  for (const [family, members] of byFamily) {
    if (members.length < 2) continue;
    const check = model.project.checkSamples.get(family);
    const checked = check && modelsAt(members, [check])[0];
    const others = checked ? members.filter(x => x !== checked) : [];
    if (checked && others.length) groups.push({ checked, others, fam: familyLabel(family) });
  }
  if (!groups.length) return [];
  const out: Problem[] = [];
  for (const step of model.steps) {
    const timelineOf = (m: SampleModel): string[] | undefined => {
      const beats = played(step, m);
      return beats.some(Boolean) ? beats.map(b => (b ?? []).join(' ; ')) : undefined;
    };
    for (const { checked, others, fam } of groups) {
      const reference = timelineOf(checked);
      const refJson = reference ? JSON.stringify(reference) : null;
      for (const m of others) {
        const timeline = timelineOf(m);
        if ((!reference && !timeline) || (reference && timeline && JSON.stringify(timeline) === refJson)) continue;
        const how = !reference ? `plays ${step.key}, which ${checked.sample.label} does not play` : !timeline ? `does not play ${step.key}, which ${checked.sample.label} plays` : `plays ${step.key} differently from ${checked.sample.label} (its moves, their motions or their behaviour)${firstDifference(reference, timeline)}`;
        const acrossBench = [checked, m].some(x => (x.operations.get(step.join) ?? []).some(op => op.fromBench));
        const alternatives = acrossBench ? [`build what ${step.join} moves across the bench in an earlier chapter: each chapter is its own scene, so it is taken up where it is joined, not carried there`] : ['select parts by a name pattern every size shares, with * where the name carries the size', 'an occurrence list (occ) that names other parts at other sizes cannot make one guide'];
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

const pairCount = (n: number, counts: Iterable<number>): number => {
  let sumSq = 0;
  for (const c of counts) sumSq += c * c;
  return (n * n - sumSq) / 2;
};

function separatingAxesForSources(axisIds: readonly string[], axisCodes: readonly Int32Array[], smIndex: ReadonlyMap<SampleModel, number>, sources: readonly (readonly (readonly SampleModel[])[])[]): Set<string> {
  const fallback = (): Set<string> => {
    const pairs = new Map<string, readonly [Json, Json]>();
    for (const groups of sources) for (let i = 0; i < groups.length; i++) for (let j = i + 1; j < groups.length; j++) for (const a of groups[i] as readonly SampleModel[]) for (const b of groups[j] as readonly SampleModel[]) pairs.set(`${a.sample.key}\u0000${b.sample.key}`, [a.sample.params, b.sample.params]);
    return separatingAxes(axisIds, [...pairs.values()]);
  };
  const first = sources[0] as readonly (readonly SampleModel[])[];
  const domain: number[] = [];
  const posInDomain = new Map<number, number>();
  const firstGid: number[] = [];
  for (let g = 0; g < first.length; g++) for (const sm of first[g] as readonly SampleModel[]) {
    const idx = smIndex.get(sm);
    if (idx === undefined || posInDomain.has(idx)) return fallback();
    posInDomain.set(idx, domain.length);
    domain.push(idx);
    firstGid.push(g);
  }
  const n = domain.length;
  let gids: Int32Array;
  if (sources.length === 1) gids = Int32Array.from(firstGid);
  else {
    const perSource: Int32Array[] = [Int32Array.from(firstGid)];
    for (let s = 1; s < sources.length; s++) {
      const groups = sources[s] as readonly (readonly SampleModel[])[];
      const arr = new Int32Array(n).fill(-1);
      let seen = 0;
      for (let g = 0; g < groups.length; g++) for (const sm of groups[g] as readonly SampleModel[]) {
        const idx = smIndex.get(sm);
        const pos = idx === undefined ? undefined : posInDomain.get(idx);
        if (pos === undefined || arr[pos] !== -1) return fallback();
        arr[pos] = g;
        seen++;
      }
      if (seen !== n) return fallback();
      perSource.push(arr);
    }
    gids = new Int32Array(n);
    const tupleIds = new Map<string, number>();
    for (let i = 0; i < n; i++) {
      let keyStr = String(perSource[0]?.[i] ?? 0);
      for (let s = 1; s < perSource.length; s++) keyStr += '|' + String(perSource[s]?.[i] ?? 0);
      gids[i] = into(tupleIds, keyStr, () => tupleIds.size);
    }
  }
  const chosen = new Set<string>(), used = new Uint8Array(axisIds.length);
  const openPairsOf = (cell: readonly number[]): number => {
    const counts = new Map<number, number>();
    for (const pos of cell) {
      const g = gids[pos] as number;
      counts.set(g, (counts.get(g) ?? 0) + 1);
    }
    return pairCount(cell.length, counts.values());
  };
  const all = Array.from({ length: n }, (_, i) => i);
  let cells: { items: number[]; total: number }[] = [{ items: all, total: openPairsOf(all) }];
  if ((cells[0]?.total ?? 0) === 0) return chosen;
  for (; ;) {
    let bestAxis = -1, bestSep = 0;
    for (let ai = 0; ai < axisIds.length; ai++) {
      if (used[ai]) continue;
      const codes = axisCodes[ai] as Int32Array;
      let sep = 0;
      for (const cell of cells) {
        const byVal = new Map<number, { n: number; byG: Map<number, number> }>();
        for (const pos of cell.items) {
          const bucket = into(byVal, codes[domain[pos] as number] as number, () => ({ n: 0, byG: new Map() }));
          const g = gids[pos] as number;
          bucket.n++;
          bucket.byG.set(g, (bucket.byG.get(g) ?? 0) + 1);
        }
        let same = 0;
        for (const bucket of byVal.values()) if (bucket.byG.size >= 2) same += pairCount(bucket.n, bucket.byG.values());
        sep += cell.total - same;
      }
      if (sep > bestSep) {
        bestSep = sep;
        bestAxis = ai;
      }
    }
    if (bestSep === 0 || bestAxis < 0) return chosen;
    used[bestAxis] = 1;
    chosen.add(axisIds[bestAxis] as string);
    const codes = axisCodes[bestAxis] as Int32Array;
    const nextCells: { items: number[]; total: number }[] = [];
    for (const cell of cells) {
      const split = new Map<number, number[]>();
      for (const pos of cell.items) pushTo(split, codes[domain[pos] as number] as number, pos);
      for (const sub of split.values()) {
        if (sub.length < 2) continue;
        const firstG = gids[sub[0] as number];
        if (sub.some(pos => gids[pos] !== firstG)) nextCells.push({ items: sub, total: openPairsOf(sub) });
      }
    }
    if (!nextCells.length) return chosen;
    cells = nextCells;
  }
}

const trackCollision = (what: string): Problem => ({ code: 'TRACK_COLLISION', message: `${what}: one occurrence plays one motion` });
const shownHas = (entry: ShownEntry, target: string): boolean =>
  target.startsWith('occ|') ? entry.parts.has(target.slice(4)) || (entry.extras !== undefined && entry.extras.includes(target))
    : (entry.standIns !== undefined && entry.standIns.includes(target)) || (entry.extras !== undefined && entry.extras.includes(target));

function lintFocus(errors: Problem[], reported: Set<string>, join: string, cover: boolean, refs: readonly (readonly string[])[], shown: ReadonlyMap<SampleModel, ShownEntry> | undefined,
  membersOf: ReadonlyMap<string, readonly string[]>, displays: ReadonlySet<string> | undefined, sceneStartOf: (sm: SampleModel) => { has(target: string): boolean } | undefined): void {
  const uniqueEntries: ShownEntry[] = [], seenEntry = new Map<ReadonlySet<string>, ShownEntry[]>();
  const uniqueEntryOf = (entry: ShownEntry): ShownEntry => {
    const bucket = into(seenEntry, entry.parts, () => []);
    const hit = bucket.find(other => other.standIns?.join('\0') === entry.standIns?.join('\0') && other.extras?.join('\0') === entry.extras?.join('\0'));
    if (hit) return hit;
    bucket.push(entry);
    uniqueEntries.push(entry);
    return entry;
  };
  for (const entry of shown?.values() ?? []) uniqueEntryOf(entry);
  const inUnion = (target: string): boolean => uniqueEntries.some(e => shownHas(e, target));
  refs.forEach((keys, i) => {
    if (keys.length && !keys.some(k => inUnion(k) || (membersOf.get(k) ?? []).some(inUnion)) && !reported.has(join)) {
      reported.add(join);
      errors.push({ code: 'FOCUS_HIDDEN', join, message: `camera.focus[${i}] of ${join} frames parts the step does not show: the reader would look at empty space`, alternatives: ['focus a part or result the step shows', 'remove camera.focus to carry on the aim of the step before it'] });
    }
  });
  if (!refs.length || !shown?.size) return;
  const expanded = [...new Set(refs.flat().flatMap(k => membersOf.get(k) ?? [k]))].map(k => ({ k, bare: k.slice(4) }));
  const visibleByEntry = new Map<ShownEntry, typeof expanded>();
  for (const [sm, visible] of shown) {
    if (!displays?.has(sm.sample.key)) continue;
    const identity = `${join}|${sm.sample.key}|${cover}`;
    if (reported.has(identity)) continue;
    const deduped = uniqueEntryOf(visible);
    const vis = into(visibleByEntry, deduped, () => expanded.filter(e => shownHas(deduped, e.k)));
    let hit = false;
    if (vis.length) {
      let sceneStart: { has(target: string): boolean } | undefined, readScene = false;
      for (const e of vis) {
        if (sampleHasOccurrence(sm.sample, e.bare)) {
          hit = true;
          break;
        }
        if (!readScene) {
          sceneStart = sceneStartOf(sm);
          readScene = true;
        }
        if (sceneStart?.has(e.k)) {
          hit = true;
          break;
        }
      }
    }
    if (!hit) {
      reported.add(identity);
      errors.push({ code: 'FOCUS_HIDDEN', join, sample: sm.sample.label, message: `camera.${cover ? 'cover.focus' : 'focus'} of ${join} resolves no visible subject in ${sm.sample.label}: the reader would look at empty space`, alternatives: ['focus parts or results covering every configuration that plays the step', 'remove camera.focus to carry on the aim of the step before it'] });
    }
  }
}

function lintContinuation(errors: Problem[], warnings: Problem[], graph: Graph, join: string, continued: string | undefined, prior: string | undefined, rests: ReadonlyMap<string, string>): void {
  const text = presentationOf(graph, join);
  if (text.continues && !continued) errors.push({ code: 'NARRATION_CONTINUATION_INVALID', join, message: `${join} continues ${text.continues}, which must be the join emitted just before it in its chapter${prior ? ` (it follows ${prior})` : ''}` });
  if (!continued) return;
  const owner = continuationOwner(graph, join) ?? continued;
  const ownRest = rests.get(join);
  const pageRest = rests.get(owner);
  if (cameraOwnsView(text.camera)) warnings.push({ code: 'CONTINUATION_CAMERA_IGNORED', warning: true, join, message: `${join} inherits ${owner}'s page view and zoom, so its own playback view declarations are ignored. Its own focus remains available.`, alternatives: [`set-camera ${join} camera: null`, `set-camera ${owner}`, `set-narration ${join} continues: null`] });
  if (ownRest && pageRest && ownRest !== pageRest) warnings.push({ code: 'CONTINUATION_REST_FACE_CHANGED', warning: true, join, message: `${join} declares rest face ${ownRest}, but its continued page keeps ${owner}'s ${pageRest} camera ground. Use the same physical bench face or give this real operation an independent page.`, alternatives: [`keep rest face ${pageRest}`, `set-narration ${join} continues: null`] });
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
    const msg = authoredCopyGridProblem(pt.layout, pt.copies);
    if (msg) out.push({ code: 'COPY_LAYOUT_INVALID', message: `${pt.createdAtStepKey}: ${msg}` });
  }
  return out;
}

function rowAdmissionProblems(model: GraphModel, samples: readonly SampleModel[], built: {
  firstRow: string; beatKeys: (step: GuideStep) => string[]; stepSamples: ReadonlyMap<string, ReadonlySet<string>>; motion: ReadonlyMap<string, ReadonlyMap<SampleModel, unknown>>
  plannedRows: ReadonlyMap<string, ReadonlyMap<SampleModel, { movers: ReadonlySet<string>; continues: boolean }>>; tracksByStep: ReadonlyMap<string, readonly Track[]>
  beatShape: ReadonlyMap<string, { continues: boolean }>; toolSources: ReadonlyMap<string, string>
}): Problem[] {
  const { firstRow, stepSamples, motion, plannedRows, tracksByStep, beatShape, toolSources } = built;
  const out: Problem[] = [];
  const allMoversByRow = new Map<string, string[]>(), trackOccsByRow = new Map<string, string[]>();
  const allMoversOf = (k: string): readonly string[] => into(allMoversByRow, k, () => [...new Set([...(plannedRows.get(k)?.values() ?? [])].flatMap(p => [...p.movers]))]);
  const trackOccsOf = (k: string): readonly string[] => into(trackOccsByRow, k, () => [...new Set((tracksByStep.get(k) ?? []).flatMap(t => {
    const s = toolSources.get(t.target) ?? t.target;
    return s.startsWith('occ|') ? [s.slice(4)] : [];
  }))]);
  for (const step of model.steps) {
    const keys = built.beatKeys(step), admitted = stepSamples.get(step.key);
    if (!admitted?.size) continue;
    const rowMovers = keys.map(allMoversOf);
    const rowMotion = keys.map(k => motion.get(k));
    const rowPlanned = keys.map(k => plannedRows.get(k));
    const rowCont = keys.map(k => !!beatShape.get(k)?.continues);
    for (const sm of samples) {
      if (!admitted.has(sm.sample.key)) continue;
      let reason = '', wrong = -1;
      for (let r = 0; r < keys.length; r++) {
        const k = keys[r] as string, mot = rowMotion[r];
        if (!mot?.has(sm)) {
          if (!mot?.size) continue;
          if (k === firstRow) {
            reason = 'the guide\'s first row is shown wherever the guide is';
            wrong = r;
            break;
          }
          if (trackOccsOf(k).some(p => sampleHasOccurrence(sm.sample, p))) {
            reason = 'a part another configuration moves there is in it';
            wrong = r;
            break;
          }
          continue;
        }
        const mine = rowPlanned[r]?.get(sm), all = rowMovers[r] as readonly string[];
        if (!mine || all.length > mine.movers.size) {
          const foreign = all.find(p => sampleHasOccurrence(sm.sample, p) && !mine?.movers.has(p));
          if (foreign) {
            reason = `another configuration moves its ${model.project.occ.get(foreign)?.name ?? foreign} there, which its own plan moves on another row`;
            wrong = r;
            break;
          }
        }
        if (mine && r > 0 && rowCont[r] !== mine.continues) {
          reason = mine.continues ? 'its own plan continues a step there, where the row heads a step of its own' : 'its own plan starts a step there, where the row continues the step before';
          wrong = r;
          break;
        }
        let at = r;
        while (at > 0 && rowCont[at]) if (rowMotion[--at]?.has(sm)) {
          at = r;
          break;
        }
        if (at !== r) {
          reason = 'it plays the row as a follower of a head it does not play';
          wrong = r;
          break;
        }
      }
      if (wrong >= 0) out.push({ code: 'BATCH_ROW_ADMISSION', join: step.join, sample: sm.sample.label, message: `the Builder would show ${sm.sample.label} row ${wrong + 1} of ${step.key} as laid out over the configurations (${reason}): it would stop on, or replay, another configuration's work`, alternatives: ['start the guide with a step every configuration plays, before a batch only some of them play', 'teach the inputs only some configurations play in a batch of their own, after the inputs every configuration plays'] });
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
    } else if (Number(n) > (headsSeen.get(join.id) ?? 0)) {
      out.push({ code: 'CAMERA_HEAD_UNKNOWN', join: join.id, message: `camera.heads.${n} of ${join.id} names a head it does not display: it shows ${headsSeen.get(join.id) ?? 0} later head${(headsSeen.get(join.id) ?? 0) === 1 ? '' : 's'} after its first step`, alternatives: ['name a head by its number in heads, from 1', `remove camera.heads.${n}`] });
    }
  }
  return out;
}

export interface CopyLayoutEntry {
  stage: string;
  id: string;
  step: string;
  copies: number;
  layout: CopyLayout;
  grid: CopyGrid
}

export function layoutCopyGrids(doc: Json, layouts: readonly CopyLayoutEntry[], views?: Readonly<Record<string, readonly number[]>>): Record<string, number[]> {
  const seq = doc['seq'] as Json;
  const steps = seq['steps'] as Json[];
  const timelines = seq['stageTimelines'] as Record<string, Json>;
  const used: Record<string, number[]> = {};
  for (const entry of layouts) {
    const record = ((timelines[entry.stage]?.['narrationDuplicates'] ?? []) as Json[]).find(r => r['id'] === entry.id);
    if (!record) continue;
    let q: number[] | undefined;
    if (views) {
      const named = views[entry.step];
      if (named) q = [...named];
    }
    else {
      const index = steps.findIndex(st => st['key'] === entry.step);
      const view = index < 0 ? null : effectiveView(steps, index);
      if (view?.r?.length === 4) q = viewTurn(view);
    }
    const laid = entry.layout.authored ?? (q ? copyGridFor(entry.layout, entry.copies, q) : null);
    const grid: CopyGrid = laid ?? entry.grid;
    if (q && laid) used[entry.step] = q;
    record['offset'] = grid.offset;
    if (grid.columns > 0) Object.assign(record, { rowOffset: grid.rowOffset, columns: grid.columns });
    else for (const field of ['columns', 'rowOffset', 'slot']) delete record[field];
  }
  return used;
}

const unitCartId = (unit: string): string => 'unit_' + [...unit].map(ch => /[A-Za-z0-9]/.test(ch) ? ch : `_${(ch.codePointAt(0) ?? 0).toString(16)}_`).join('');

function unitCarts(model: GraphModel, samples: readonly SampleModel[], atomOf: ReadonlyMap<string, string>, stepOrder: ReadonlyMap<string, number>): Json[] {
  const unitsOfAtom = new Map<string, Set<string>>();
  const unitsOfPart = new Map<string, Set<string>>();
  const label = new Map<string, string>();
  const stepByJoin = new Map<string, string>();
  const events = new Map<string, Map<string, { add: Set<string>; parts: Set<string>; nest: Set<string> }>>();
  const event = (unit: string, step: string) => into(into(events, unit, () => new Map()), step, () => ({ add: new Set<string>(), parts: new Set<string>(), nest: new Set<string>() }));
  for (const st of model.steps) if (stepOrder.has(st.key) && !stepByJoin.has(st.join)) stepByJoin.set(st.join, st.key);
  const byId = new Map(model.graph.joins.map(j => [j.id, j]));
  const remainderJoins = model.graph.joins.filter(j => j.verb === 'given' && !j.parts?.length).map(j => j.id);
  const activeWalk = model.walk.filter(id => {
    const v = byId.get(id)?.verb;
    return v !== 'given' && v !== 'reference' && stepByJoin.has(id);
  });
  const recordPart = (instId: string, step: string, p: string): void => {
    const atom = atomOf.get(p);
    if (!atom) return;
    addTo(unitsOfAtom, atom, instId);
    addTo(unitsOfPart, p, instId);
    const ev = event(instId, step);
    ev.add.add(atom);
    ev.parts.add(p);
  };
  for (const sm of samples) {
    let remainders: Map<string, readonly string[]> | null = null;
    if (remainderJoins.length) {
      remainders = new Map();
      for (const id of remainderJoins) for (const i of sm.nodes.get(id)?.instances ?? []) remainders.set(i.id, i.startParts);
    }
    const introduced = new Set<string>();
    for (const id of activeWalk) {
      const node = sm.nodes.get(id);
      if (!node?.exists || benchInspection(node.join)) continue;
      const step = stepByJoin.get(id) as string;
      for (const inst of node.instances) {
        if (node.join.name) label.set(inst.id, node.join.name);
        if (!introduced.has(inst.id)) {
          introduced.add(inst.id);
          for (const p of remainders?.get(inst.id) ?? []) recordPart(inst.id, step, p);
        }
        if (inst.id.startsWith(`${id}#`)) for (const p of inst.startParts) recordPart(inst.id, step, p);
        for (const a of inst.arrivals) {
          if (a.kind !== 'unit' && !stateMove(a)) for (const p of a.occ) recordPart(inst.id, step, p);
          else if (a.kind === 'unit' && a.unit && a.unit !== inst.id) event(inst.id, step).nest.add(a.unit);
        }
      }
    }
  }
  const unitSteps = new Map<string, [string, { add: string[]; nest: string[] }][]>();
  for (const [unit, byStep] of events) unitSteps.set(unit, [...byStep].sort(([a], [b]) => (stepOrder.get(a) ?? 0) - (stepOrder.get(b) ?? 0)).map(([step, e]) => [step, {
    add: [...[...e.add].filter(atom => unitsOfAtom.get(atom)?.size === 1), ...[...e.parts].filter(p => !isStandIn(p) && (unitsOfAtom.get(atomOf.get(p) ?? '')?.size ?? 0) > 1 && unitsOfPart.get(p)?.size === 1).map(key)].sort(),
    nest: [...e.nest].filter(child => events.has(child)),
  }]));
  const kept = new Set<string>();
  for (let changed = true; changed;) {
    changed = false;
    for (const unit of events.keys()) if (!kept.has(unit) && label.has(unit) && (unitSteps.get(unit) ?? []).some(([, e]) => e.add.length || e.nest.some(child => kept.has(child)))) {
      kept.add(unit);
      changed = true;
    }
  }
  return [...kept].map(unit => ({
    id: unitCartId(unit), label: label.get(unit) ?? unit, unit: true, ...(model.graph.presentation?.openUnits ? { open: true } : {}), history: (unitSteps.get(unit) ?? []).flatMap(([step, e]) => {
      const nest = e.nest.filter(child => kept.has(child)).map(unitCartId).sort();
      return e.add.length || nest.length ? [{ step, ...(e.add.length ? { add: e.add } : {}), ...(nest.length ? { nest } : {}) }] : [];
    })
  }));
}

const PREPARE_COLOR = '#ff2d20';
const faceGroupFiles = new Map<string, Record<string, { geometry: string; mesh: number }>>();
const faceGroupsOf = (model: GraphModel): Record<string, { geometry: string; mesh: number }> => {
  const file = path.join(projectFolder(model.project.root || BUILDER_ROOT, model.project.dataset), 'face_groups.json');
  return into(faceGroupFiles, file, () => {
    try {
      return (JSON.parse(fs.readFileSync(file, 'utf8')) as { groups?: Record<string, { geometry: string; mesh: number }> }).groups ?? {};
    } catch {
      return {};
    }
  });
};

function scopedOperations(model: GraphModel, samples: readonly SampleModel[], id: string): Json[] {
  const groups = faceGroupsOf(model);
  const join = model.graph.joins.find(j => j.id === id);
  const dimensions = new Set(model.project.space.dimensions.map(d => d.id));
  const out: Json[] = [];
  for (const op of join?.operations ?? []) {
    const targets = new Set<string>();
    const configs: Json[] = [];
    const highlights = new Map<string, Json>();
    const seenConfigs = new Set<string>();
    for (const sm of samples) {
      const here = (sm.nodes.get(id)?.preparation ?? []).filter(p => p.id === op.id);
      if (!here.length) continue;
      const config = Object.fromEntries(Object.entries(sm.sample.params).filter(([axis]) => !dimensions.has(axis) || Object.hasOwn(op.when ?? {}, axis)));
      const identity = JSON.stringify(Object.entries(config).sort(([a], [b]) => a.localeCompare(b)));
      if (!seenConfigs.has(identity)) {
        configs.push(config);
        seenConfigs.add(identity);
      }
      for (const prep of here) for (const [target, names] of prep.faces) {
        targets.add(key(target));
        const geometry = model.project.occ.get(target)?.geomId;
        for (const name of names) {
          const group = groups[name];
          if (group && group.geometry === geometry) highlights.set(`${target}|${name}`, { target: key(target), geometry: group.geometry, mesh: group.mesh, group: name, color: PREPARE_COLOR, ...(op.through ? { through: true } : {}) });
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
  return { id, target: key(part), channel: 'rotation', startMs: 0, durationMs: beatMs, from: quaternion(hinge.axis, fromAngle * 180 / Math.PI), to: quaternion(hinge.axis, toAngle * 180 / Math.PI), ...(mid ? { mid } : {}), pivot: r3(hinge.origin), pivotFrame: { target: key(hinge.part), point: r3(hinge.local) }, slot: 0 };
}

function stageSmartObjects(model: GraphModel, order: readonly string[], timelines: Record<string, Json>, steps: Json[], initials: ReadonlyMap<string, ReadonlyMap<string, string>>): void {
  const smart = model.graph.joins.filter(j => j.verb === 'smart');
  if (!smart.length) return;
  const byToken = new Map(smart.map(j => [smartTargetOf(model, j), j]));
  const seen = new Set<string>();
  const taken = new Set(byToken.keys());
  const collect = (value: unknown, out: Set<string>): void => {
    if (typeof value === 'string') { if (byToken.has(value)) out.add(value); }
    else if (Array.isArray(value)) for (const v of value) collect(v, out);
    else if (value && typeof value === 'object') for (const v of Object.values(value)) collect(v, out);
  };
  const rename = (value: unknown, map: ReadonlyMap<string, string>): unknown =>
    typeof value === 'string' ? map.get(value) ?? value : Array.isArray(value) ? value.map(v => rename(v, map)) : value && typeof value === 'object' ? Object.fromEntries(Object.entries(value).map(([k, v]) => [k, rename(v, map)])) : value;
  order.forEach((stageId, n) => {
    const timeline = timelines[stageId];
    if (!timeline) return;
    const records = (timeline['smartObjects'] as Json[] | undefined) ?? [];
    const own = steps.filter(st => st['stageId'] === stageId);
    const found = new Set<string>();
    for (const [k, v] of Object.entries(timeline)) if (k !== 'smartObjects') collect(v, found);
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
    const views = records.filter(r => !byToken.has(smartTarget(String(r['kind']), String(r['id']))));
    if (out.length || views.length) timeline['smartObjects'] = [...out, ...views];
  });
}

interface HeadNumbering {
  of: (row: number) => number | undefined;
  folded: number[];
  authored: ReadonlySet<number>
}

function contextRecords(model: GraphModel, steps: ReadonlyMap<string, { stage: string; join: string; samples: SampleModel[] }>): { stage: string; record: Json }[] {
  const out: { stage: string; record: Json }[] = [];
  const dimensions = new Set(model.project.space.dimensions.map(d => d.id));
  for (const { stage, join, samples } of steps.values()) {
    const declared = model.graph.joins.find(j => j.id === join)?.context;
    if (!declared?.generator || declared.region === undefined) continue;
    const gen = contextGenerator(declared.generator);
    if (!gen) continue;
    const resolved = samples.flatMap(sm => {
      const c = sm.nodes.get(join)?.context?.participants.find(p => p.kind === 'generated');
      return c?.kind === 'generated' ? [{ params: sm.sample.params, input: c.frame.input }] : [];
    });
    const clashes = (axes: string[]): number => resolved.reduce((n, a, i) => n + resolved.slice(i + 1).filter(b => axes.every(axis => String(a.params[axis]) === String(b.params[axis])) && JSON.stringify(a.input) !== JSON.stringify(b.input)).length, 0);
    const axes = Object.values(gen.hostAxes ?? {}).filter(axis => model.project.space.axes.some(a => a.id === axis));
    const candidates = model.project.space.axes.map(a => a.id).filter(axis => !dimensions.has(axis) && !axes.includes(axis));
    while (clashes(axes) && candidates.length) {
      const best = candidates.reduce((b, axis) => clashes([...axes, axis]) < clashes([...axes, b]) ? axis : b);
      axes.push(best);
      candidates.splice(candidates.indexOf(best), 1);
    }
    const inputs = new Map<string, { when: Record<string, Set<string>>; input: unknown }>();
    for (const r of resolved) {
      const entry = into(inputs, JSON.stringify(r.input), () => ({ when: Object.fromEntries(axes.map(axis => [axis, new Set<string>()])), input: r.input }));
      for (const axis of axes) entry.when[axis]?.add(String(r.params[axis] ?? ''));
    }
    const groupedInputs = [...inputs.values()].map(e => ({ when: Object.fromEntries(Object.entries(e.when).map(([k, v]) => [k, [...v].sort()])), input: e.input }));
    const compiled = gen.compileRecord({
      generator: declared.generator,
      region: declared.region,
      ...(declared.choices ? { choices: declared.choices } : {}),
      ...(declared.compare ? { compare: declared.compare } : {}),
      ...(declared.standoff ? { standoff: declared.standoff } : {}),
      ...(declared.subjects ? { subjects: declared.subjects } : {}),
    }, groupedInputs);
    out.push({ stage, record: { id: join, kind: gen.smartKind, descriptor: gen.id, role: 'narration', ...(declared.buildCells ? { buildCells: declared.buildCells } : {}), initialState: compiled.initialState, stepStates: {}, context: compiled.context } });
  }
  return out;
}

export function firstDifference(reference: readonly string[], timeline: readonly string[]): string {
  const at = Array.from({ length: Math.max(reference.length, timeline.length) }, (_, i) => i).find(i => reference[i] !== timeline[i]);
  if (at === undefined) return '';
  const cut = (text: string | undefined): string => text === undefined ? 'nothing' : text.length > 240 ? `${text.slice(0, 240)}...` : text;
  return `: beat ${at + 1} plays "${cut(timeline[at])}" here against "${cut(reference[at])}"`;
}

const beatTimeline = (beat: Beat): string[] => beat.moves.map((move, slot) => `${slot}:${move.at ?? 0}:${move.kind}:${[...new Set(move.ops.map(op => operationSignature(op, move.phase)))].sort().join(' + ')}`);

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
  kept.behaviors = plain ? stripMagazine(merged) : merged;
  return null;
}

export function unifyTransforms(beatKey: string, tracks: Track[]): string | null {
  const trained = tracks.filter(t => t.xf !== undefined);
  if (trained.length < 2) return null;
  const node = (t: Track): string => `${t.cfg ?? ''}\u0000${t.xf ?? ''}`;
  const { parent, find, unite } = unionFind();
  const byTarget = new Map<string, string>();
  for (const t of trained) {
    const n = node(t), phase = `${t.target}|${t.startMs}|${t.durationMs}`;
    if (!parent.has(n)) parent.set(n, n);
    const seen = byTarget.get(phase);
    if (seen === undefined) byTarget.set(phase, n); else unite(seen, n);
  }
  const classes = new Map<string, Set<string>>();
  for (const n of parent.keys()) addTo(classes, find(n), n);
  for (const members of classes.values()) {
    const perCfg = new Map<string, string>();
    for (const n of members) {
      const [cfg = '', xf = ''] = n.split('\u0000'), other = perCfg.get(cfg);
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
    for (const cfg of cfgs) addTo(used, cfg, name);
    names.set(root, name);
  }
  for (const t of trained) {
    const name = names.get(find(node(t)));
    if (name !== undefined) t.xf = name;
  }
  return null;
}

export function scheduleSlots(beatKey: string, tracks: Track[]): string | null {
  if (tracks.some(t => t.startMs > 0)) {
    const windows = new Map<string, Track[]>();
    for (const t of tracks) pushTo(windows, `${t.startMs}|${t.durationMs}`, t);
    for (const window of windows.values()) {
      const shifted = window.map(t => ({ ...t, startMs: 0 }));
      const failure = scheduleSlots(beatKey, shifted);
      if (failure) return failure;
      for (const [i, t] of window.entries()) {
        const next = shifted[i];
        if (next) {
          if (next.slot !== undefined) t.slot = next.slot;
          else delete t.slot;
          if (next.set !== undefined) t.set = next.set;
          if (next.xf !== undefined) t.xf = next.xf;
        }
      }
    }
    return null;
  }
  const moving = tracks.filter(t => t.set !== undefined);
  if (!moving.length || tracks.every(t => (t.slot ?? 0) === 0)) return null;
  const { parent, find, unite } = unionFind();
  const byCfg = new Map<string, Map<number, string[]>>();
  for (const t of moving) {
    if (!parent.has(t.target)) parent.set(t.target, t.target);
    pushTo(into(byCfg, t.cfg ?? '', () => new Map()), t.slot ?? 0, t.target);
  }
  for (const slots of byCfg.values()) for (const targets of slots.values()) for (const t of targets) unite(targets[0] ?? t, t);
  const after = new Map<string, Set<string>>();
  for (const slots of byCfg.values()) {
    const firsts = [...slots.keys()].sort((a, b) => a - b).map(k => slots.get(k)?.[0] ?? '');
    const order = firsts.map(find);
    for (let i = 0; i < order.length; i++) for (let j = i + 1; j < order.length; j++) {
      if (order[i] === order[j]) return firsts[j] ?? null;
      addTo(after, order[i] as string, order[j] as string);
    }
  }
  const level = new Map<string, number>();
  const state = new Map<string, 'open' | 'done'>();
  const before = new Map<string, string[]>();
  let cycle: string | null = null;
  for (const [m, later] of after) for (const l of later) pushTo(before, l, m);
  const depth = (m: string): number => {
    if (state.get(m) === 'done') return level.get(m) ?? 0;
    if (state.get(m) === 'open') {
      cycle ??= m;
      return 0;
    }
    state.set(m, 'open');
    const d = Math.max(-1, ...(before.get(m) ?? []).map(depth)) + 1;
    state.set(m, 'done');
    level.set(m, d);
    return d;
  };
  for (const m of new Set([...parent.keys()].map(find))) depth(m);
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
