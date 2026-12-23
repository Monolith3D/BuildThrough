import { ease, screwProgress, type ScrewThread } from '../../core/motion-progress.js';
import { NARRATION_DUPLICATE_TARGET_PREFIX, narrationDuplicateTarget } from '../../core/narration-identity.js';
import type { SceneCells } from '../../core/scene-assets.js';
import { at } from '../checked.ts';
import { cartAtomsAt, cartIndex, isStableSetEntry, setEntryAtoms, type Cart } from './carts.ts';
import type { ScopedOperation } from './scoped-operations.ts';
import type { CameraView } from './view-link.ts';
export { NARRATION_DUPLICATE_TARGET_PREFIX, narrationDuplicateTarget };

type Vector = number[];
type VectorMap = Record<string, Vector>;
export interface TimelineState {
  visible: string[];
  pose: VectorMap;
  rotation: VectorMap;
  rotationPivot: VectorMap
}
export interface TimelineVisibility { reveal: string[]; hide: string[] }
export interface TrackBehaviors {
  progress?: 'linear' | 'smooth' | 'screw';
  feed?: boolean;
  screwIn?: boolean;
  thread?: ScrewThread;
  magazine?: boolean;
  staggerMs?: number;
  spreadMm?: number;
  participantOrder?: string[];
  manualOrder?: boolean
}
export interface PivotFrame { target: string; point: number[] }
export interface TimelineTrack {
  id: string;
  target: string;
  channel: string;
  startMs: number;
  durationMs: number;
  from: unknown;
  to: unknown;
  mid?: unknown;
  pivot?: unknown;
  pivotFrame?: PivotFrame;
  behaviors?: TrackBehaviors;
  set?: string;
  setName?: string;
  calloutOwner?: string;
  xf?: string;
  slotSet?: string
}
interface StepBehaviors {
  staggerMs?: number;
  order?: string[];
  manualOrder?: boolean;
  staggerInside?: string[]
}
export interface TimelineItem { durationMs: number; visibility: TimelineVisibility; tracks: TimelineTrack[] }
export interface TimelineBridge extends TimelineItem { kind: 'bridge' }
export interface StepSet { id: string; name?: string; members?: string[] }
export interface TimelineSegment extends TimelineItem {
  kind: 'step';
  stepKey: string;
  behaviors: StepBehaviors;
  focusEffective: string[];
  bridgeBefore?: TimelineBridge;
  sets?: StepSet[]
}
export interface NarrationDuplicatePattern {
  kind?: 'context';
  buildCells?: SceneCells;
  clip?: string;
  id: string;
  sourceTarget: string;
  createdAtStepKey: string;
  copies: number;
  offset: [number, number, number];
  columns?: number;
  rowOffset?: [number, number, number];
  slot?: number;
  destinations?: { source: string; target: string }[];
  standsFor?: string[]
}
export interface SmartStepStateTimed { state: string; startMs?: number; durationMs?: number }
export type SmartStepState = string | SmartStepStateTimed;
export interface SmartObjectRecord {
  role?: 'build' | 'narration';
  buildCells?: SceneCells;
  id: string;
  kind: string;
  descriptor: string;
  initialState: string;
  stepStates: Record<string, SmartStepState>;
  represents?: string[];
  context?: unknown
}
export interface TimelineStage {
  version: number;
  id: string;
  label: string;
  initial: TimelineState;
  segments: TimelineSegment[];
  motionModel?: string;
  narrationDuplicates?: NarrationDuplicatePattern[];
  smartObjects?: SmartObjectRecord[]
}
export interface TimelineStep {
  key?: string;
  id?: string;
  title?: string;
  desc?: string;
  phase?: string | undefined;
  group?: string | undefined;
  stepGroup?: string;
  stageId?: string;
  continues?: true;
  focus?: string[];
  views?: Record<string, CameraView | number[]>;
  orientationLink?: { stepKey: string; transform: 'identity' | 'mirror-yz' };
  isStageThumbnail?: boolean;
  faceHighlights?: unknown[];
  scopedOperations?: ScopedOperation[];
  inspection?: boolean;
  borrowed?: boolean;
  inspectionTargets?: string[];
  stateTargets?: string[];
  cover?: { views?: Record<string, { r: number[]; f?: number; z?: number; projection?: 'orthographic' }>; focus?: string[] };
  internalWorkflow?: string;
}
export interface TimelineGroup {
  id: string;
  name?: string;
  parent?: string | null;
  cfgExclude?: boolean;
  cfgExcludeTabs?: string[];
  bomExclude?: boolean;
  members?: string[]
}
export interface SequenceAuthority {
  version: 1;
  authoring: 'sequence';
  joinGraphRev?: number;
  stages?: Record<string, { joinGraphRev: number }>
}
export interface TimelineSequence {
  timelineVersion?: number;
  stageOrder?: string[];
  stageTimelines?: Record<string, TimelineStage>;
  steps: TimelineStep[];
  subassembly?: string;
  unit?: string;
  groups: TimelineGroup[];
  roleGroup: Record<string, string>;
  faceGroups?: unknown;
  authority?: SequenceAuthority;
  covers?: Record<string, string>[];
  xforms?: Record<string, string>;
  carts?: Cart[]
}
export interface TimelineRecord {
  stage: TimelineStage;
  stageId: string;
  stageIndex: number;
  documentIndex: number;
  segment: TimelineSegment;
  readonly bridgeStart: TimelineState;
  readonly bridgeFinish: TimelineState;
  readonly start: TimelineState;
  readonly finish: TimelineState;
}

export const nonEmpty = (v: unknown): v is string => typeof v === 'string' && !!v;
export const isFiniteNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const clone = <T>(v: T): T => v == null ? v : structuredClone(v);
export const number = (v: unknown, fallback = 0) => isFiniteNum(v) ? v : fallback;
const vec3 = (v: unknown): Vector => Array.isArray(v) && v.length === 3 ? v.map(x => number(x, 0)) : [0, 0, 0];
const quat = (v: unknown): Vector => Array.isArray(v) && v.length === 4 ? v.map((x, i) => number(x, i === 3 ? 1 : 0)) : [0, 0, 0, 1];
export const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const sameArr = (a: unknown, b: readonly unknown[]) => Array.isArray(a) && a.length === b.length && a.every((v, i) => v === b[i]);
const unique = (values: unknown): string[] => [...new Set((Array.isArray(values) ? values : []).filter(nonEmpty))];
const stageIds = (seq: Pick<TimelineSequence, 'stageOrder' | 'stageTimelines'> | null | undefined) => seq?.stageOrder || Object.keys(seq?.stageTimelines || {});
export const baseKey = (key: unknown) => at(String(key || '').split('#'), 0);
const sortTracks = <T extends Partial<Pick<TimelineTrack, 'startMs'>>>(tracks: readonly T[] | null | undefined) => [...(tracks || [])].sort((a, b) => number(a?.startMs, 0) - number(b?.startMs, 0));
const addToListMap = (map: Map<string, string[]>, key: string, value: string) => {
  let list = map.get(key);
  if (!list) map.set(key, list = []);
  if (!list.includes(value)) list.push(value);
};
export const visibilityKeys = (v: Partial<TimelineVisibility> | null | undefined) => [...(v?.reveal || []), ...(v?.hide || [])];
const isScopedStep = (step: TimelineStep | undefined) => !!step?.scopedOperations?.length || step?.inspection === true;
export const inheritedFocus = (step: TimelineStep | undefined, previous: string[] = []) => step && Object.hasOwn(step, 'focus') ? unique(step.focus) : unique(previous);
const stateOf = (raw: Partial<TimelineState> | null | undefined): TimelineState => ({ visible: unique(raw?.visible), pose: clone(raw?.pose || {}), rotation: clone(raw?.rotation || {}), rotationPivot: clone(raw?.rotationPivot || {}) });

export const smartStepStateId = (value: SmartStepState | null | undefined): string => typeof value === 'string' ? value : (value && typeof value === 'object' && typeof value.state === 'string' ? value.state : '');
export function smartStepStateTiming(value: SmartStepState | null | undefined): { startMs: number; durationMs: number } | null {
  if (!value || typeof value !== 'object') return null;
  const duration = isFiniteNum(value.durationMs) && value.durationMs > 0 ? value.durationMs : null;
  return duration == null && typeof value.startMs !== 'number' ? null : { startMs: Math.max(0, number(value.startMs, 0)), durationMs: duration ?? 0 };
}
export function sizeTableStages(seq: Pick<TimelineSequence, 'authority' | 'stageOrder' | 'stageTimelines'>, graphRev: number): Set<string> {
  const authority = seq.authority, all = Object.keys(seq.stageTimelines || {});
  return new Set(authority?.joinGraphRev === graphRev ? all : all.filter(id => authority?.stages?.[id]?.joinGraphRev === graphRev));
}
export const stepTimelineKey = (step: TimelineStep | null | undefined, index = 0) => String(step?.key || step?.id || 'step_' + (index + 1));
export const smartObjectTarget = (record: Pick<SmartObjectRecord, 'kind' | 'id'>) => String(record.kind || '') + '|' + String(record.id || '');
export const sequenceSmartObjects = (seq: TimelineSequence | null | undefined): { stageId: string; record: SmartObjectRecord }[] =>
  seq ? stageIds(seq).flatMap(stageId => (seq.stageTimelines?.[stageId]?.smartObjects || []).map(record => ({ stageId, record }))) : [];
export const isNarrationDuplicateTarget = (target: unknown) => typeof target === 'string' && target.startsWith(NARRATION_DUPLICATE_TARGET_PREFIX);
export function narrationDuplicatePattern(seq: TimelineSequence | null | undefined, target: unknown) {
  if (!seq || !isNarrationDuplicateTarget(target)) return null;
  for (const stageId of stageIds(seq)) {
    const stage = seq.stageTimelines?.[stageId];
    const pattern = (stage?.narrationDuplicates || []).find(item => narrationDuplicateTarget(item.id) === target);
    if (pattern) return { stageId, stage, pattern };
  }
  return null;
}

const groupMemberCache = new WeakMap<TimelineSequence, Map<string, string[]>>();
export const usefulGroupName = (group: TimelineGroup | undefined) => {
  const name = String(group?.name || '').replace(/\s+/g, ' ').trim();
  return /^group\s+\d+$/i.test(name) ? '' : name;
};

export function groupMemberIndex(seq: TimelineSequence | null | undefined) {
  const cached = seq && groupMemberCache.get(seq);
  if (cached) return cached;
  const index = new Map<string, string[]>();
  const groups = Array.isArray(seq?.groups) ? seq.groups : [];
  const byId = new Map(groups.map(g => [g.id, g]));
  const chain = (groupId: string) => {
    const out: string[] = [];
    const seen = new Set<string>();
    for (let cur = groupId; cur && byId.has(cur) && !seen.has(cur); cur = String(byId.get(cur)?.parent || '')) {
      seen.add(cur);
      out.push(cur);
    }
    return out;
  };
  for (const group of groups) for (const member of Array.isArray(group.members) ? group.members : []) for (const id of chain(group.id)) addToListMap(index, id, String(member));
  for (const [key, groupId] of Object.entries(seq?.roleGroup || {})) for (const id of chain(String(groupId))) addToListMap(index, id, key);
  if (seq) groupMemberCache.set(seq, index);
  return index;
}
export function segmentSetMembers(segment: Partial<TimelineSegment> | null | undefined, seq?: TimelineSequence | null) {
  const map = new Map<string, string[]>();
  if (!segment || typeof segment !== 'object') return map;
  const atoms = seq ? groupMemberIndex(seq) : null;
  for (const set of Array.isArray(segment.sets) ? segment.sets : []) if (set?.id) map.set(String(set.id), [...new Set(setEntryAtoms(seq, set, segment.stepKey).flatMap(m => atoms?.get(String(m)) || [String(m)]))]);
  for (const track of [...(segment.tracks || []), ...(segment.bridgeBefore?.tracks || [])]) if (track?.set && typeof track.target === 'string') addToListMap(map, String(track.set), track.target);
  return map;
}
type VisibilityExpander = (target: string, stepKey?: string | null) => string[];
const visibilityExpanderCache = new WeakMap<TimelineSequence, { expand: VisibilityExpander; carts: unknown }>();
export function makeVisibilityExpander(seq: TimelineSequence | null | undefined) {
  const cached = seq && visibilityExpanderCache.get(seq);
  if (cached && cached.carts === cartIndex(seq)) return cached.expand;
  const byId = new Map((Array.isArray(seq?.groups) ? seq.groups : []).map(g => [g.id, g]));
  const stepSets = new Map<string, string[]>();
  const stableIds = new Set<string>();
  for (const stage of Object.values(seq?.stageTimelines || {})) for (const segment of stage?.segments || []) {
    for (const set of Array.isArray(segment.sets) ? segment.sets : []) if (set?.id && isStableSetEntry(set)) stableIds.add(String(set.id));
    segmentSetMembers(segment, seq).forEach((list, id) => {
      if (stableIds.has(id)) return;
      if (!stepSets.has(id)) stepSets.set(id, []);
      list.forEach(m => addToListMap(stepSets, id, m));
    });
  }
  const members = groupMemberIndex(seq), knownCarts = cartIndex(seq);
  const cartMembers = (cartId: string, stepKey?: string | null) => [...new Set(cartAtomsAt(seq, cartId, stepKey).flatMap(a => members.get(a) || [a]))];
  const expandSet = (setId: string, stepKey?: string | null) => {
    if (stableIds.has(setId)) return cartMembers(setId, stepKey);
    const local = stepSets.get(setId);
    if (local) return local;
    return knownCarts.has(setId) ? cartMembers(setId, stepKey) : [];
  };
  const expand = (target: string, stepKey?: string | null) => {
    if (target.startsWith('set|')) return expandSet(target.slice(4), stepKey);
    return byId.has(target) ? members.get(target) || [] : [target];
  };
  if (seq) visibilityExpanderCache.set(seq, { expand, carts: knownCarts });
  return expand;
}
const expandVisibleList = (list: string[] | null | undefined, expand: VisibilityExpander, stepKey?: string | null) => [...new Set(unique(list).flatMap(target => expand(target, stepKey)))];
function applyVisibility(state: TimelineState, visibility: Partial<TimelineVisibility> | null | undefined, expand: VisibilityExpander, stepKey?: string | null) {
  if (!visibility?.reveal?.length && !visibility?.hide?.length && state.visible) return;
  const visible = new Set(state.visible || []);
  unique(visibility?.reveal).forEach(k => expand(k, stepKey).forEach(m => visible.add(m)));
  unique(visibility?.hide).forEach(k => expand(k, stepKey).forEach(m => visible.delete(m)));
  state.visible = [...visible];
}

function setChannel(state: TimelineState, field: 'pose' | 'rotation' | 'rotationPivot', key: string, value: Vector) {
  const map = state[field];
  if (Object.hasOwn(map, key) && sameArr(map[key], value)) return;
  if (Object.isFrozen(map)) state[field] = { ...map };
  state[field][key] = value;
}
function applyTrackValue(state: TimelineState, track: TimelineTrack | null | undefined, edge: 'from' | 'to', seed = false, overwriteZero = false) {
  if (!track?.target) return;
  if (track.channel === 'translation') {
    if (!seed || !Object.hasOwn(state.pose, track.target) || (overwriteZero && number(track.startMs, 0) <= 0)) setChannel(state, 'pose', track.target, vec3(track[edge]));
  } else if (track.channel === 'rotation' && (!seed || !Object.hasOwn(state.rotation, track.target))) {
    setChannel(state, 'rotation', track.target, quat(track[edge]));
    setChannel(state, 'rotationPivot', track.target, vec3(track.pivot));
  }
}

const freezeCompiledState = (s: TimelineState): TimelineState => {
  Object.freeze(s.visible);
  Object.freeze(s.pose);
  Object.freeze(s.rotation);
  Object.freeze(s.rotationPivot);
  return Object.freeze(s);
};
function compileBoundary(previous: TimelineState, item: Partial<TimelineItem>, expand: VisibilityExpander, stepKey: string, edge: 'sources' | 'finish'): TimelineState {
  const state = { ...previous }, tracks = item.tracks || [];
  if (edge === 'sources') sortTracks(tracks).forEach(t => applyTrackValue(state, t, 'from', true, true));
  else {
    applyVisibility(state, item.visibility, expand, stepKey);
    sortTracks(tracks).forEach(t => applyTrackValue(state, t, 'to'));
    if (state.visible !== previous.visible && sameArr(state.visible, previous.visible)) state.visible = previous.visible;
  }
  for (const track of tracks) {
    if (!track?.target) continue;
    if (track.channel === 'translation') Object.freeze(state.pose[track.target]);
    else if (track.channel === 'rotation') {
      Object.freeze(state.rotation[track.target]);
      Object.freeze(state.rotationPivot[track.target]);
    }
  }
  return freezeCompiledState(state);
}
const ownIsIdentity = (v: unknown) => !Array.isArray(v) || v.length !== 4 || (v as number[]).every((x, i) => Math.abs(i === 3 ? Math.abs(x ?? 1) - 1 : (x ?? 0)) < 1e-6);
const ownIsZero = (v: unknown) => !Array.isArray(v) || (v as number[]).every(x => Math.abs(Number(x) || 0) < 1e-6);
const recordInstalled = (s: TimelineState, installed: Set<string>) => {
  for (const key of s.visible || []) {
    const own = String(key);
    if (!installed.has(own) && own.startsWith('occ|') && !own.includes('#') && ownIsZero(s.pose[own]) && ownIsIdentity(s.rotation[own])) installed.add(own);
  }
};
const keepInstalledRotations = (s: TimelineState, installed: Set<string>) => {
  for (const k of Object.keys(s.rotation || {})) if (installed.has(k) && !ownIsIdentity(s.rotation[k])) {
    delete s.rotation[k];
    if (s.rotationPivot) delete s.rotationPivot[k];
  }
};
function foldStage(stage: TimelineStage, stageId: string, documentStart: number, expand: VisibilityExpander, installed: Set<string>, visit: (record: TimelineRecord) => void) {
  let state = stateOf(stage.initial);
  keepInstalledRotations(state, installed);
  state.visible = expandVisibleList(state.visible, expand, (stage.segments || [])[0]?.stepKey);
  [state.pose, state.rotation, state.rotationPivot].forEach(map => Object.values(map).forEach(v => Object.freeze(v)));
  freezeCompiledState(state);
  (stage.segments || []).forEach((segment, stageIndex) => {
    const bridgeStart = compileBoundary(state, segment.bridgeBefore || {}, expand, segment.stepKey, 'sources');
    const bridgeFinish = compileBoundary(bridgeStart, segment.bridgeBefore || {}, expand, segment.stepKey, 'finish');
    const start = compileBoundary(bridgeFinish, segment, expand, segment.stepKey, 'sources');
    const finish = compileBoundary(start, segment, expand, segment.stepKey, 'finish');
    visit(Object.freeze({ stage, stageId, stageIndex, documentIndex: documentStart + stageIndex, segment, bridgeStart, bridgeFinish, start, finish }));
    recordInstalled(finish, installed);
    state = finish;
  });
}
export function visitTimelineStages(seq: TimelineSequence, visit: (record: TimelineRecord) => void, beforeStage?: (stageId: string, installed: ReadonlySet<string>) => void, throughStage?: string) {
  const installed = new Set<string>(), expand = makeVisibilityExpander(seq);
  let documentIndex = 0;
  for (const stageId of stageIds(seq)) {
    const stage = seq.stageTimelines?.[stageId];
    if (!stage) continue;
    beforeStage?.(stageId, installed);
    foldStage(stage, stageId, documentIndex, expand, installed, visit);
    documentIndex += (stage.segments || []).length;
    if (stageId === throughStage) break;
  }
}

interface Folded { records: TimelineRecord[]; byIndex: Map<number, TimelineRecord>; first?: Map<string, number> }
const foldedCache = new WeakMap<TimelineSequence, Folded>();
function folded(seq: TimelineSequence): Folded {
  let known = foldedCache.get(seq);
  if (!known) {
    const indexByKey = new Map((seq.steps || []).map((step, index) => [stepTimelineKey(step, index), index])), own: Folded = known = { records: [], byIndex: new Map() };
    visitTimelineStages(seq, record => {
      own.records.push(record);
      const index = indexByKey.get(record.segment.stepKey);
      if (index !== undefined) own.byIndex.set(index, record);
    });
    foldedCache.set(seq, known);
  }
  return known;
}
export const timelineRecord = (seq: TimelineSequence, index: number): TimelineRecord | null => folded(seq).byIndex.get(index) ?? null;
export const timelineRecordTracks = (record: Pick<TimelineRecord, 'segment'> | null | undefined): TimelineTrack[] => record?.segment.tracks ?? [];
const expandTargetsInto = (targets: Set<string>, keys: readonly string[], localSets: Map<string, string[]>) => {
  for (const k of unique(keys)) if (k.startsWith('set|')) (localSets.get(k.slice(4)) || []).forEach(m => targets.add(m));
  else targets.add(k);
};
const addSmartStepTargets = (targets: Set<string>, r: TimelineRecord) => {
  for (const s of r.stage.smartObjects || []) if (s.stepStates && Object.hasOwn(s.stepStates, r.segment.stepKey)) targets.add(smartObjectTarget(s));
};

export const timelineBoundary = (seq: TimelineSequence, index: number, edge: 'bridgeStart' | 'bridgeFinish' | 'start' | 'finish' = 'finish'): TimelineState => stateOf(timelineRecord(seq, index)?.[edge]);
function firstAppearances(seq: TimelineSequence): Map<string, number> {
  const own = folded(seq);
  if (own.first) return own.first;
  const first = new Map<string, number>(), seen = new Set((own.records[0]?.bridgeStart.visible ?? []).map(baseKey));
  for (const { documentIndex, bridgeFinish, finish } of own.records) for (const key of [...bridgeFinish.visible, ...finish.visible].map(baseKey)) if (!seen.has(key)) {
    seen.add(key);
    first.set(key, documentIndex);
  }
  return own.first = first;
}
export function timelineWorkTargets(seq: TimelineSequence, index: number): string[] {
  const r = timelineRecord(seq, index), targets = new Set([...timelineRecordTracks(r), ...r?.segment.bridgeBefore?.tracks ?? []].map(t => t.target));
  if (r) addSmartStepTargets(targets, r);
  return [...targets];
}
export function timelineAdmissionTargets(seq: TimelineSequence, index: number): string[] {
  const r = timelineRecord(seq, index);
  if (!r) return [];
  const targets = new Set(timelineWorkTargets(seq, index)), first = firstAppearances(seq), localSets = segmentSetMembers(r.segment, seq), expand = makeVisibilityExpander(seq);
  for (const key of unique([...(r.segment.bridgeBefore?.visibility?.reveal || []), ...(r.segment.visibility?.reveal || [])]))
    for (const member of key.startsWith('set|') ? (localSets.get(key.slice(4)) || []) : expand(key)) if (first.get(baseKey(member)) === r.documentIndex) targets.add(member);
  return [...targets];
}
export function timelineStepMovingTargets(seq: TimelineSequence, index: number) {
  const r = timelineRecord(seq, index);
  if (!r) return [];
  const scoped = isScopedStep(seq.steps[r.documentIndex]);
  const targets = new Set(timelineRecordTracks(r).filter(t => !scoped || !same(t.from, t.to) || t.mid != null).map(t => t.target));
  expandTargetsInto(targets, visibilityKeys(r.segment.visibility), segmentSetMembers(r.segment, seq));
  addSmartStepTargets(targets, r);
  return [...targets];
}
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
function slerpQuaternion(a: unknown, b: unknown, t: number): Vector {
  const qa = quat(a);
  let qb = quat(b), dot = qa.reduce((sum, v, i) => sum + v * at(qb, i), 0);
  if (dot < 0) {
    qb = qb.map(v => -v);
    dot = -dot;
  }
  const out = dot > 0.9995 ? qa.map((v, i) => lerp(v, at(qb, i), t)) : (() => {
    const th = Math.acos(Math.max(-1, Math.min(1, dot)));
    const s = Math.sin(th);
    const wa = Math.sin((1 - t) * th) / s;
    const wb = Math.sin(t * th) / s;
    return qa.map((v, i) => v * wa + at(qb, i) * wb);
  })();
  const len = Math.hypot(...out) || 1;
  return out.map(v => v / len);
}
const rotationAt = (track: { from: Vector; to: Vector; mid?: Vector }, p: number): Vector => {
  if (!track.mid) return slerpQuaternion(track.from, track.to, p);
  return p <= 0.5 ? slerpQuaternion(track.from, track.mid, p * 2) : slerpQuaternion(track.mid, track.to, (p - 0.5) * 2);
};
const progress = (item: Pick<TimelineTrack, 'startMs' | 'durationMs'> | null | undefined, timeMs: number) => Math.max(0, Math.min(1, (timeMs - Math.max(0, number(item?.startMs, 0))) / Math.max(1, number(item?.durationMs, 1))));

interface CompiledSampleTrack {
  progress?: TrackBehaviors['progress'];
  thread?: ScrewThread | undefined;
  target: string;
  channel: string;
  startMs: number;
  durationMs: number;
  from: Vector;
  to: Vector;
  mid?: Vector;
  pivot: Vector
}
interface CompiledSampleRecord {
  span: number;
  reveal: string[];
  hide: string[];
  tracks: CompiledSampleTrack[]
}
const timelineSampleCache = new WeakMap<TimelineRecord, CompiledSampleRecord>();
function compiledSampleRecord(record: TimelineRecord, expand: VisibilityExpander): CompiledSampleRecord {
  const cached = timelineSampleCache.get(record);
  if (cached) return cached;
  const vis = record.segment.visibility || {}, tracks = sortTracks(timelineRecordTracks(record)).map(t => ({
    target: t.target, channel: t.channel, startMs: Math.max(0, number(t.startMs, 0)), durationMs: Math.max(1, number(t.durationMs, 1)),
    from: t.channel === 'rotation' ? quat(t.from) : vec3(t.from), to: t.channel === 'rotation' ? quat(t.to) : vec3(t.to),
    ...(t.channel === 'rotation' && t.mid != null ? { mid: quat(t.mid) } : {}), pivot: vec3(t.pivot), ...(t.behaviors?.progress ? { progress: t.behaviors.progress } : {}), ...(t.behaviors?.thread ? { thread: t.behaviors.thread } : {})
  }));
  const compiled = { span: segmentDurationMs(record.segment), reveal: unique(vis.reveal).flatMap(k => expand(k, record.segment.stepKey)), hide: unique(vis.hide).flatMap(k => expand(k, record.segment.stepKey)), tracks };
  timelineSampleCache.set(record, compiled);
  return compiled;
}
export const sampleTimelineState = (seq: TimelineSequence, index: number, timeMs: number) => {
  const r = timelineRecord(seq, index);
  return r ? sampleTimelineRecordState(r, timeMs, makeVisibilityExpander(seq)) : stateOf(null);
};
export function sampleTimelineRecordState(record: TimelineRecord, timeMs: number, expand: VisibilityExpander = key => [key]) {
  const state = stateOf(record.start);
  const compiled = compiledSampleRecord(record, expand);
  const span = compiled.span;
  const t = Math.max(0, Math.min(span, number(timeMs, 0)));
  if (t > 0) compiled.reveal.forEach(k => { if (!state.visible.includes(k)) state.visible.push(k); });
  if (t >= span) applyVisibility(state, { hide: compiled.hide }, expand);
  for (const track of compiled.tracks) {
    if (t < track.startMs) continue;
    let p = progress(track, t);
    if (track.channel === 'translation') {
      if (track.progress === 'smooth') p = ease(p);
      else if (track.progress === 'screw') p = screwProgress(p, Math.hypot(...track.to.map((v, i) => v - at(track.from, i))), track.thread);
      state.pose[track.target] = track.from.map((v, i) => lerp(v, at(track.to, i), p));
    } else if (track.channel === 'rotation') {
      state.rotation[track.target] = rotationAt(track, p);
      state.rotationPivot[track.target] = track.pivot.slice();
    }
  }
  return state;
}
export const segmentDurationMs = (segment: { durationMs?: unknown } | null | undefined) => Math.max(1, number(segment?.durationMs, 500));
