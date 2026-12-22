import type { ScopedOperation } from './scoped-operations.js';
import { cartAtomsAt, cartCarriedAtomsAt, cartCarries, cartIndex, invalidateCartCarry, isStableSetEntry, setEntryAtoms, validateCarts, type Cart } from './carts.js';
import { chainSuccessorIndex, stepChainErrors, stepContinues, type ChainAdmits } from './step-chain.js';
import type { BuildConfig } from './build-lanes.js';
import type { CameraView } from './view-link.js';
import type { PhaseName } from './primitives.js';
import { at, must } from './checked.js';
import { isRecord } from './doc-check.js';
import { ease, screwProgress, type ScrewThread } from './motion-progress.js';
import { trackEnd, trackRunMs } from './stagger-slots.js';
import { contextGeneratorByKind, isContextGeneratorKind } from './project-plugins.js';
import { NARRATION_DUPLICATE_TARGET_PREFIX, narrationDuplicateTarget } from './narration-identity.js';
export { NARRATION_DUPLICATE_TARGET_PREFIX, narrationDuplicateTarget } from './narration-identity.js';

export const STAGE_TIMELINE_VERSION = 1;
export const SEQUENCE_VERSION = 2;
export const SEQUENCE_FORMAT = 'monolith-sequence-doc-v2';
export const SOURCE_INHERITED_MOTION_MODEL = 'source-inherited-v1';
export const MIN_INTER_STEP_BRIDGE_MS = 500;
export const MAX_NARRATION_DUPLICATE_COPIES = 32;
export const SMART_OBJECT_RESERVED_KINDS = new Set(['occ', 'set', 'unit', 'tmpdup']);
export const CARRIER_TRACK_PREFIX = 'carry|';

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
  buildCells?: import('./scene-assets.js').SceneCells;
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
  buildCells?: import('./scene-assets.js').SceneCells;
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
  _k?: string;
  _ins?: string;
  id?: string;
  title?: string;
  desc?: string;
  phase?: PhaseName | undefined;
  group?: string | undefined;
  stepGroup?: string;
  stageId?: string;
  continues?: true;
  focus?: string[];
  start?: Partial<TimelineState>;
  finish?: Partial<TimelineState>;
  anim?: { duration?: number; delay?: number; stagger?: number; staggerGroups?: boolean };
  order?: string[];
  orderManual?: boolean;
  staggerIn?: string[] | undefined;
  motion?: unknown;
  views?: Record<string, CameraView | number[]>;
  orientationLink?: { stepKey: string; transform: 'identity' | 'mirror-yz' };
  when?: { options?: Record<string, string | string[]>; configs?: BuildConfig[] };
  bCell?: Record<string, boolean | 0 | 1>;
  vCell?: Record<string, boolean | 0 | 1>;
  autoIns?: boolean;
  isStageThumbnail?: boolean;
  faceHighlights?: unknown[];
  scopedOperations?: ScopedOperation[];
  inspection?: boolean;
  borrowed?: boolean;
  inspectionTargets?: string[];
  stateTargets?: string[];
  cover?: { views?: Record<string, { r: number[]; f?: number; z?: number; projection?: 'orthographic' }>; focus?: string[] };
  coh?: boolean;
  internalWorkflow?: string;
}
export interface TimelineGroup {
  id: string;
  name?: string;
  parent?: string | null;
  spread?: number;
  cfgExclude?: boolean;
  cfgExcludeTabs?: string[];
  bomExclude?: boolean;
  screws?: boolean;
  members?: string[]
}
export interface SequenceAuthority {
  version: 1;
  authoring: 'sequence';
  migratedFrom?: string;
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
export type HydratedTimelineSequence = TimelineSequence;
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
  carryTracks?: TimelineTrack[];
  carryBridgeTracks?: TimelineTrack[]
}
interface CompiledTimeline {
  byStepKey: Map<string, TimelineRecord>;
  byIndex: Map<number, TimelineRecord>;
  records?: TimelineRecord[];
  documentFirstAppearance?: Map<string, number>;
  visibleAt?: (record: TimelineRecord) => TimelineVisibleBoundaries | null
}
export interface TimelineVisibleBoundaries {
  readonly bridgeStart: readonly string[];
  readonly bridgeFinish: readonly string[];
  readonly start: readonly string[];
  readonly finish: readonly string[]
}

const LEGACY_STEP_MOTION_FIELDS = ['start', 'finish', 'anim', 'order', 'orderManual', 'staggerIn', 'motion'];
const nonEmpty = (v: unknown): v is string => typeof v === 'string' && !!v;
const isFiniteNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const clone = <T>(v: T): T => v == null ? v : structuredClone(v);
const number = (v: unknown, fallback = 0) => isFiniteNum(v) ? v : fallback;
const vec3 = (v: unknown): Vector => Array.isArray(v) && v.length === 3 ? v.map(x => number(x, 0)) : [0, 0, 0];
const quat = (v: unknown): Vector => Array.isArray(v) && v.length === 4 ? v.map((x, i) => number(x, i === 3 ? 1 : 0)) : [0, 0, 0, 1];
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const sameArr = (a: unknown, b: readonly unknown[]) => Array.isArray(a) && a.length === b.length && a.every((v, i) => v === b[i]);
const unique = (values: unknown): string[] => [...new Set((Array.isArray(values) ? values : []).filter(nonEmpty))];
const stageIds = (seq: Pick<TimelineSequence, 'stageOrder' | 'stageTimelines'> | null | undefined) => seq?.stageOrder || Object.keys(seq?.stageTimelines || {});
const baseKey = (key: unknown) => at(String(key || '').split('#'), 0);
const sortTracks = <T extends Partial<Pick<TimelineTrack, 'startMs'>>>(tracks: readonly T[] | null | undefined) => [...(tracks || [])].sort((a, b) => number(a?.startMs, 0) - number(b?.startMs, 0));
const addToListMap = (map: Map<string, string[]>, key: string, value: string) => {
  let list = map.get(key);
  if (!list) map.set(key, list = []);
  if (!list.includes(value)) list.push(value);
};
const visibilityKeys = (v: Partial<TimelineVisibility> | null | undefined) => [...(v?.reveal || []), ...(v?.hide || [])];
const isScopedStep = (step: TimelineStep | undefined) => !!step?.scopedOperations?.length || step?.inspection === true;
const inheritedFocus = (step: TimelineStep | undefined, previous: string[] = []) => step && Object.hasOwn(step, 'focus') ? unique(step.focus) : unique(previous);
const stepStageLabel = (step: TimelineStep) => String(step.group || step.stepGroup || 'Assembly');
const shortHash = (value: unknown) => {
  let h = 2166136261;
  for (const ch of String(value || '')) {
    h ^= ch.charCodeAt(0);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(36).slice(0, 6);
};
const stageSlug = (label: unknown) => 'stage_' + (String(label || 'Assembly').toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 42) || 'assembly') + '_' + shortHash(label || 'Assembly');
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
export const stepTimelineKey = (step: TimelineStep | null | undefined, index = 0) => String(step && (step.key || step._k || step._ins || step.id) || ('step_' + (index + 1)));
export const smartObjectTarget = (record: Pick<SmartObjectRecord, 'kind' | 'id'>) => String(record.kind || '') + '|' + String(record.id || '');
export const sequenceSmartObjects = (seq: TimelineSequence | null | undefined): { stageId: string; record: SmartObjectRecord }[] =>
  seq ? stageIds(seq).flatMap(stageId => (seq.stageTimelines?.[stageId]?.smartObjects || []).map(record => ({ stageId, record }))) : [];
export const smartObjectTargets = (seq: TimelineSequence | null | undefined) => new Set(sequenceSmartObjects(seq).map(item => smartObjectTarget(item.record)));
export const smartRepresentsTokenProblem = (token: unknown): string | null =>
  typeof token !== 'string' || !token.startsWith('occ|') || token.length === 4 || token.includes('#') ? 'accepts occ| occurrence ids only - the stand-in covers real parts, never a copy, a set, a cart or an atom' : null;
export function smartRepresentationOverlaps(seq: TimelineSequence) {
  const owners = new Map<string, string[]>();
  for (const { record } of sequenceSmartObjects(seq)) for (const occ of new Set(Array.isArray(record.represents) ? record.represents : [])) addToListMap(owners, occ, smartObjectTarget(record));
  const shared = [...owners].filter(([, targets]) => targets.length > 1);
  const out: { stepKey: string; occurrence: string; targets: string[] }[] = [];
  if (shared.length) visitTimelineStages(seq, record => {
    const visible = new Set(record.finish.visible || []);
    for (const [occurrence, targets] of shared) {
      const shown = targets.filter(t => visible.has(t));
      if (shown.length > 1) out.push({ stepKey: record.segment.stepKey, occurrence, targets: shown.sort() });
    }
  });
  return out;
}
export function narrationCopyOffset(pattern: Pick<NarrationDuplicatePattern, 'offset' | 'columns' | 'rowOffset' | 'slot'>, copyIndex: number): [number, number, number] {
  const o = pattern.offset;
  if (!pattern.columns || pattern.columns < 1) return [o[0] * copyIndex, o[1] * copyIndex, o[2] * copyIndex];
  const pos = (pattern.slot && pattern.slot > 0 ? pattern.slot : 1) + copyIndex - 1;
  const col = pos % pattern.columns;
  const row = Math.floor(pos / pattern.columns);
  const r = pattern.rowOffset || [0, 0, 0];
  return [o[0] * col + r[0] * row, o[1] * col + r[1] * row, o[2] * col + r[2] * row];
}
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

let pivotResolver: ((frame: PivotFrame) => number[] | null) | null = null;
export function setTimelinePivotResolver(resolve: ((frame: PivotFrame) => number[] | null) | null) {
  pivotResolver = resolve;
}
export const trackPivot = (track: Pick<TimelineTrack, 'pivot' | 'pivotFrame'>): Vector => {
  const resolved = track.pivotFrame && pivotResolver ? pivotResolver(track.pivotFrame) : null;
  return resolved ? vec3(resolved) : vec3(track.pivot);
};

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
    setChannel(state, 'rotationPivot', track.target, trackPivot(track));
  }
}

function visibilityDelta(from: string[] | undefined, to: string[] | undefined): TimelineVisibility {
  const a = new Set(from || []), b = new Set(to || []);
  return { reveal: [...b].filter(k => !a.has(k)), hide: [...a].filter(k => !b.has(k)) };
}
function translationTracks(fromPose: VectorMap | undefined, toPose: VectorMap | undefined, prefix: string, durationMs: unknown): TimelineTrack[] {
  return [...new Set([...Object.keys(fromPose || {}), ...Object.keys(toPose || {})])].flatMap(target => {
    const from = vec3(fromPose?.[target]), to = vec3(toPose?.[target]);
    return same(from, to) ? [] : [{ id: prefix + '_move_' + shortHash(target), target, channel: 'translation', startMs: 0, durationMs: Math.max(1, number(durationMs, 500)), from, to }];
  });
}
function bridgeFromStates(from: TimelineState, to: TimelineState, durationMs: unknown, prefix: string): TimelineBridge {
  const visibility = visibilityDelta(from.visible, to.visible);
  const requested = isFiniteNum(durationMs) ? Math.max(0, durationMs) : (!same(from.pose || {}, to.pose || {}) || visibility.reveal.length || visibility.hide.length ? 500 : 0);
  return { kind: 'bridge', durationMs: requested, visibility, tracks: translationTracks(from.pose, to.pose, prefix, Math.max(1, requested)) };
}
function migrateStepBehaviorsToTransforms(seq: TimelineSequence) {
  const groupById = new Map((seq.groups || []).map(g => [g.id, g]));
  for (const stage of Object.values(seq.stageTimelines || {})) for (const segment of stage.segments || []) {
    const legacy = segment.behaviors || {};
    const staggerMs = Math.max(0, number(legacy.staggerMs, 0));
    const magazineTargets = new Set(unique(legacy.staggerInside));
    if (magazineTargets.size) for (const track of segment.tracks || []) {
      const target = baseKey(track.target);
      if (!magazineTargets.has(target)) continue;
      const spread = Math.max(0, number(groupById.get(target)?.spread, 0));
      const b = (track.behaviors ||= {});
      b.staggerMs ??= staggerMs;
      b.magazine ??= true;
      if (b.spreadMm == null && spread > 0) b.spreadMm = spread;
    }
    segment.behaviors = {};
  }
}
export function normalizeStageBridgeDurations(seq: TimelineSequence) {
  if (!sequenceUsesStageTimelines(seq)) return seq;
  for (const stage of Object.values(seq.stageTimelines || {})) (stage.segments || []).forEach((segment, index) => {
    const bridge = segment.bridgeBefore || { kind: 'bridge' as const, durationMs: 0, visibility: { reveal: [], hide: [] }, tracks: [] };
    if (index > 0) bridge.durationMs = Math.max(MIN_INTER_STEP_BRIDGE_MS, number(bridge.durationMs, 0));
    segment.bridgeBefore = bridge;
  });
  invalidateStageTimeline(seq);
  return seq;
}
export const sequenceUsesStageTimelines = (seq: TimelineSequence | null | undefined): seq is TimelineSequence & { timelineVersion: 1; stageTimelines: Record<string, TimelineStage> } =>
  Boolean(seq && seq.timelineVersion === STAGE_TIMELINE_VERSION && seq.stageTimelines && typeof seq.stageTimelines === 'object');
export function synchronizeStageFocus(seq: TimelineSequence) {
  if (!sequenceUsesStageTimelines(seq)) return seq;
  const stepsByKey = new Map((seq.steps || []).map((step, index) => [stepTimelineKey(step, index), step]));
  for (const stageId of stageIds(seq)) {
    const stage = seq.stageTimelines[stageId];
    if (!stage) continue;
    let inherited: string[] = [];
    for (const segment of stage.segments || []) {
      inherited = inheritedFocus(stepsByKey.get(segment.stepKey), inherited);
      segment.focusEffective = inherited.slice();
    }
  }
  return seq;
}
export function migrateSequenceToStageTimelines(source: Partial<TimelineSequence> | null | undefined): TimelineSequence {
  const seq = clone(source || {}) as TimelineSequence;
  if (!sequenceUsesStageTimelines(seq)) {
    if (!Array.isArray(seq.steps)) seq.steps = [];
    const stages: Record<string, TimelineStage> = {};
    const stageOrder: string[] = [];
    const previousByStage = new Map<string, TimelineState>();
    const focusByStage = new Map<string, string[]>();
    seq.steps.forEach((step, index) => {
      const label = stepStageLabel(step);
      const stageId = String(step.stageId || stageSlug(label));
      step.stageId = stageId;
      if (!stages[stageId]) {
        stages[stageId] = { version: STAGE_TIMELINE_VERSION, id: stageId, label, initial: stateOf(step.start), segments: [] };
        stageOrder.push(stageId);
        previousByStage.set(stageId, stateOf(step.start));
        focusByStage.set(stageId, []);
      }
      const start = stateOf(step.start);
      const finish = stateOf(step.finish);
      const durationMs = Math.max(1, number(step?.anim?.duration, 500));
      const key = stepTimelineKey(step, index);
      const focus = inheritedFocus(step, focusByStage.get(stageId));
      stages[stageId].segments.push({
        kind: 'step', stepKey: key, durationMs, visibility: visibilityDelta(start.visible, finish.visible), tracks: translationTracks(start.pose, finish.pose, key, durationMs),
        behaviors: { staggerMs: Math.max(0, number(step?.anim?.stagger, 0)), staggerInside: unique(step?.staggerIn) }, focusEffective: focus,
        bridgeBefore: bridgeFromStates(previousByStage.get(stageId) || stateOf(start), start, step?.anim?.delay, key + '_bridge')
      });
      previousByStage.set(stageId, finish);
      focusByStage.set(stageId, focus);
    });
    seq.timelineVersion = STAGE_TIMELINE_VERSION;
    seq.stageOrder = stageOrder;
    seq.stageTimelines = stages;
  }
  seq.timelineVersion = STAGE_TIMELINE_VERSION;
  if (!Array.isArray(seq.stageOrder)) seq.stageOrder = Object.keys(seq.stageTimelines || {});
  normalizeStageBridgeDurations(seq);
  migrateStepBehaviorsToTransforms(seq);
  (seq.steps || []).forEach((step, index) => {
    step.stageId ||= stageSlug(stepStageLabel(step));
    step.key ||= stepTimelineKey(step, index);
    step.id ||= step.key;
    delete step.when;
    delete step._k;
    delete step._ins;
    LEGACY_STEP_MOTION_FIELDS.forEach(field => delete (step as unknown as Record<string, unknown>)[field]);
  });
  return synchronizeStageFocus(seq);
}
export const canonicalSequence = (source: Partial<TimelineSequence> | null | undefined): TimelineSequence => migrateSequenceToStageTimelines(source);

const compiledCache = new WeakMap<TimelineSequence, CompiledTimeline>();
const readerTimelines = new WeakSet<TimelineSequence>();
const READER_STAGE_CACHE_LIMIT = 2;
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
type VisibleCensusRecord = { documentIndex: number; bridgeStart: { readonly visible: readonly string[] }; bridgeFinish: { readonly visible: readonly string[] }; finish: { readonly visible: readonly string[] } };
function recordFirstAppearances(record: VisibleCensusRecord, first: Map<string, number>, seen: Set<string>) {
  if (record.documentIndex === 0) record.bridgeStart.visible.forEach(k => seen.add(baseKey(k)));
  for (const state of [record.bridgeFinish, record.finish]) for (const k of state.visible) {
    const b = baseKey(k);
    if (!seen.has(b)) {
      seen.add(b);
      first.set(b, record.documentIndex);
    }
  }
}

type CarrierItems = { bridge: TimelineTrack[]; step: TimelineTrack[] };
const withCarrierTracks = <T extends Partial<TimelineItem>>(item: T, extra: TimelineTrack[]): T => extra.length ? { ...item, tracks: [...(item.tracks || []), ...extra] } : item;
function foldStage(stage: TimelineStage, stageId: string, documentStart: number, expand: VisibilityExpander, installed: Set<string>, carried: CarrierItems[], visit: (record: TimelineRecord) => void) {
  const entry = stateOf(stage.initial);
  keepInstalledRotations(entry, installed);
  let state = seedCarrierSources(entry, stage, carried);
  state.visible = expandVisibleList(state.visible, expand, (stage.segments || [])[0]?.stepKey);
  [state.pose, state.rotation, state.rotationPivot].forEach(map => Object.values(map).forEach(v => Object.freeze(v)));
  freezeCompiledState(state);
  (stage.segments || []).forEach((segment, stageIndex) => {
    const extra = carried[stageIndex] || { bridge: [], step: [] };
    const bridgeItem = withCarrierTracks(segment.bridgeBefore || {}, extra.bridge);
    const stepItem = withCarrierTracks(segment, extra.step);
    const bridgeStart = compileBoundary(state, bridgeItem, expand, segment.stepKey, 'sources');
    const bridgeFinish = compileBoundary(bridgeStart, bridgeItem, expand, segment.stepKey, 'finish');
    const start = compileBoundary(bridgeFinish, stepItem, expand, segment.stepKey, 'sources');
    const finish = compileBoundary(start, stepItem, expand, segment.stepKey, 'finish');
    const record: TimelineRecord = { stage, stageId, stageIndex, documentIndex: documentStart + stageIndex, segment, bridgeStart, bridgeFinish, start, finish, ...(extra.step.length ? { carryTracks: extra.step } : {}), ...(extra.bridge.length ? { carryBridgeTracks: extra.bridge } : {}) };
    Object.freeze(record);
    visit(record);
    recordInstalled(finish, installed);
    state = finish;
  });
}
function foldStageVisibility(stage: TimelineStage, expand: VisibilityExpander): TimelineVisibleBoundaries[] {
  const segments = stage.segments || [];
  const after = (visible: string[], item: Partial<TimelineItem> | null | undefined, stepKey: string) => {
    const s = { visible } as TimelineState;
    applyVisibility(s, item?.visibility, expand, stepKey);
    return sameArr(s.visible, visible) ? visible : Object.freeze(s.visible) as string[];
  };
  let visible = Object.freeze(expandVisibleList(unique(stage.initial?.visible), expand, segments[0]?.stepKey)) as string[];
  return segments.map(segment => {
    const bridgeStart = visible;
    const bridgeFinish = after(bridgeStart, segment.bridgeBefore, segment.stepKey);
    const finish = after(bridgeFinish, segment, segment.stepKey);
    visible = finish;
    return Object.freeze({ bridgeStart, bridgeFinish, start: bridgeFinish, finish });
  });
}
export function visitTimelineStages(seq: TimelineSequence, visit: (record: TimelineRecord) => void, beforeStage?: (stageId: string, installed: ReadonlySet<string>) => void, throughStage?: string) {
  const installed = new Set<string>(), expand = makeVisibilityExpander(seq);
  let documentIndex = 0;
  for (const stageId of stageIds(seq)) {
    const stage = seq.stageTimelines?.[stageId];
    if (!stage) continue;
    beforeStage?.(stageId, installed);
    foldStage(stage, stageId, documentIndex, expand, installed, (stage.segments || []).map(s => ({ bridge: carrierTracks(seq, s, 'bridge'), step: carrierTracks(seq, s, 'step') })), visit);
    documentIndex += (stage.segments || []).length;
    if (stageId === throughStage) break;
  }
}
function compileSequence(seq: TimelineSequence): CompiledTimeline {
  const cached = compiledCache.get(seq);
  if (cached) return cached;
  const byStepKey = new Map<string, TimelineRecord>();
  const byIndex = new Map<number, TimelineRecord>();
  const indexByKey = new Map((seq.steps || []).map((step, index) => [stepTimelineKey(step, index), index]));
  const register = (record: TimelineRecord) => {
    byStepKey.set(record.segment.stepKey, record);
    const idx = indexByKey.get(record.segment.stepKey);
    if (idx != null) byIndex.set(idx, record);
  };
  if (readerTimelines.has(seq)) {
    type Context = { stage: TimelineStage; stageId: string; documentStart: number; installed?: Set<string>; carried: CarrierItems[] };
    const expand = makeVisibilityExpander(seq);
    const installed = new Set<string>();
    const contexts: Context[] = [];
    const materialized = new Map<string, TimelineRecord[]>();
    const visibleByStage = new Map<number, TimelineVisibleBoundaries[]>();
    const place = new WeakMap<TimelineRecord, [number, number]>();
    let documentIndex = 0;
    let prepared = 0;
    let census: Map<string, number> | null = null;
    const stageVisibility = (index: number) => {
      let v = visibleByStage.get(index);
      if (!v) visibleByStage.set(index, v = foldStageVisibility(at(contexts, index).stage, expand));
      return v;
    };
    const carry = (ctx: Context, index: number): CarrierItems => ctx.carried[index] ??= (() => {
      const s = at(ctx.stage.segments, index);
      return { bridge: carrierTracks(seq, s, 'bridge'), step: carrierTracks(seq, s, 'step') };
    })();
    const remember = (stageId: string, values: TimelineRecord[]) => {
      materialized.delete(stageId);
      materialized.set(stageId, values);
      if (materialized.size > READER_STAGE_CACHE_LIMIT) materialized.delete(must(materialized.keys().next().value, 'oldest resident stage'));
      return values;
    };
    const materialize = (ctx: Context, history: Set<string>) => {
      const values: TimelineRecord[] = [];
      foldStage(ctx.stage, ctx.stageId, ctx.documentStart, expand, history, ctx.stage.segments.map((_, i) => carry(ctx, i)), r => values.push(r));
      return remember(ctx.stageId, values);
    };
    const stageRecords = (index: number): TimelineRecord[] => {
      while (prepared <= index) {
        const ctx = at(contexts, prepared++);
        ctx.installed = new Set(installed);
        materialize(ctx, installed);
      }
      const ctx = at(contexts, index), resident = materialized.get(ctx.stageId);
      return resident ? remember(ctx.stageId, resident) : materialize(ctx, new Set(ctx.installed));
    };
    for (const stageId of stageIds(seq)) {
      const stage = seq.stageTimelines?.[stageId];
      if (!stage) continue;
      const ctx: Context = { stage, stageId, documentStart: documentIndex, carried: [] };
      const ci = contexts.length;
      contexts.push(ctx);
      stage.segments.forEach((segment, si) => {
        const record: TimelineRecord = {
          stage, stageId, stageIndex: si, documentIndex: documentIndex + si, segment,
          get bridgeStart() {
            return at(stageRecords(ci), si).bridgeStart;
          },
          get bridgeFinish() {
            return at(stageRecords(ci), si).bridgeFinish;
          },
          get start() {
            return at(stageRecords(ci), si).start;
          },
          get finish() {
            return at(stageRecords(ci), si).finish;
          }
        };
        Object.defineProperties(record, { carryTracks: { get: () => carry(ctx, si).step }, carryBridgeTracks: { get: () => carry(ctx, si).bridge } });
        Object.freeze(record);
        place.set(record, [ci, si]);
        register(record);
      });
      documentIndex += stage.segments.length;
    }
    const compiled: CompiledTimeline = {
      byStepKey, byIndex,
      get documentFirstAppearance() {
        if (!census) {
          const first = new Map<string, number>(), seen = new Set<string>();
          contexts.forEach((ctx, ci) => stageVisibility(ci).forEach((vis, si) => recordFirstAppearances({ documentIndex: ctx.documentStart + si, bridgeStart: { visible: vis.bridgeStart }, bridgeFinish: { visible: vis.bridgeFinish }, finish: { visible: vis.finish } }, first, seen)));
          census = first;
        }
        return census;
      },
      visibleAt(record) {
        const loc = place.get(record);
        return loc ? (stageVisibility(loc[0])[loc[1]] || null) : null;
      }
    };
    compiledCache.set(seq, compiled);
    return compiled;
  }
  const records: TimelineRecord[] = [];
  visitTimelineStages(seq, record => {
    records.push(record);
    register(record);
  });
  const compiled: CompiledTimeline = { byStepKey, byIndex, records };
  compiledCache.set(seq, compiled);
  return compiled;
}
export function invalidateStageTimeline(seq: TimelineSequence | null | undefined) {
  if (seq) {
    compiledCache.delete(seq);
    visibilityExpanderCache.delete(seq);
    invalidateCartCarry(seq);
  }
}

function meaningfulBehaviors(value: TrackBehaviors | undefined): TrackBehaviors {
  const out: Record<string, unknown> = {};
  if (value && typeof value === 'object') for (const key of Object.keys(value).sort()) {
    const item = (value as Record<string, unknown>)[key];
    if (item != null && item !== false && item !== 0 && (!Array.isArray(item) || item.length)) out[key] = clone(item);
  }
  return out;
}
const blanketSignature = (t: TimelineTrack) => JSON.stringify([String(t.channel || ''), t.from ?? null, t.to ?? null, t.mid ?? null, number(t.startMs, 0), number(t.durationMs, 0), t.pivot ?? null, meaningfulBehaviors(t.behaviors)]);
function atomOccurrenceTargets(seq: TimelineSequence, atomId: string): string[] {
  const members = (seq.groups || []).find(item => item?.id === atomId)?.members;
  return unique((Array.isArray(members) ? members : []).map(m => {
    const t = baseKey(m);
    return t.startsWith('occ|') ? t : 'occ|' + t;
  }));
}
export function carrierTracks(seq: TimelineSequence, segment: TimelineSegment, phase: 'step' | 'bridge'): TimelineTrack[] {
  const item = phase === 'step' ? segment : segment.bridgeBefore;
  if (!item || !Array.isArray(segment.sets) || !segment.sets.length) return [];
  const tracks = Array.isArray(item.tracks) ? item.tracks : [];
  const claimed = new Set(tracks.map(t => String(t?.channel || '') + '|' + baseKey(t?.target)));
  const out: TimelineTrack[] = [];
  for (const set of segment.sets) {
    if (!set?.id || !isStableSetEntry(set) || !cartCarries(seq, String(set.id))) continue;
    const own = tracks.filter(t => t?.set === set.id);
    if (!own.length) continue;
    const tpl = own[0] as TimelineTrack, sig = blanketSignature(tpl);
    if (own.some(t => blanketSignature(t) !== sig)) continue;
    const xf = own.every(t => t.xf === tpl.xf) ? tpl.xf : undefined;
    const setName = own.find(t => typeof t.setName === 'string')?.setName;
    const behaviors = meaningfulBehaviors(tpl.behaviors);
    for (const atom of cartCarriedAtomsAt(seq, String(set.id), segment.stepKey)) for (const target of atomOccurrenceTargets(seq, atom)) {
      const key = String(tpl.channel || '') + '|' + target;
      if (claimed.has(key)) continue;
      claimed.add(key);
      out.push({
        id: CARRIER_TRACK_PREFIX + set.id + '|' + target, target, channel: tpl.channel, startMs: number(tpl.startMs, 0), durationMs: number(tpl.durationMs, 0), from: clone(tpl.from), to: clone(tpl.to), set: String(set.id),
        ...(tpl.mid !== undefined ? { mid: clone(tpl.mid) } : {}), ...(tpl.pivot !== undefined ? { pivot: clone(tpl.pivot) } : {}), ...(Object.keys(behaviors).length ? { behaviors: clone(behaviors) } : {}), ...(xf ? { xf } : {}), ...(setName !== undefined ? { setName } : {})
      });
    }
  }
  return out;
}
function seedCarrierSources(state: TimelineState, stage: TimelineStage, carried: CarrierItems[]): TimelineState {
  if (!carried.some(e => e.bridge.length || e.step.length)) return state;
  const first = new Map<string, TimelineTrack>();
  (stage.segments || []).forEach((segment, index) => {
    const extra = carried[index] || { bridge: [], step: [] };
    for (const tracks of [[...(segment.bridgeBefore?.tracks || []), ...extra.bridge], [...(segment.tracks || []), ...extra.step]])
      for (const track of sortTracks(tracks)) if (track?.target) {
        const key = track.target + '|' + track.channel;
        if (!first.has(key)) first.set(key, track);
      }
  });
  first.forEach(track => {
    if (String(track.id || '').startsWith(CARRIER_TRACK_PREFIX)) applyTrackValue(state, track, 'from', true);
  });
  return state;
}
const mergeCarryTracks = (own: TimelineTrack[] | undefined, carry: TimelineTrack[] | undefined) => carry?.length ? [...(own || []), ...carry] : (own || []);
export const timelineRecordTracks = (record: Pick<TimelineRecord, 'segment' | 'carryTracks'> | null | undefined): TimelineTrack[] => record ? mergeCarryTracks(record.segment.tracks, record.carryTracks) : [];
export const timelineRecordBridgeTracks = (record: Pick<TimelineRecord, 'segment' | 'carryBridgeTracks'> | null | undefined): TimelineTrack[] => record ? mergeCarryTracks(record.segment.bridgeBefore?.tracks, record.carryBridgeTracks) : [];

export function timelineRecord(seq: TimelineSequence, stepOrIndex: TimelineStep | number): TimelineRecord | null {
  const compiled = compileSequence(seq);
  if (typeof stepOrIndex === 'number') return compiled.byIndex.get(stepOrIndex) || null;
  const index = (seq.steps || []).indexOf(stepOrIndex);
  return (index >= 0 && compiled.byIndex.get(index)) || compiled.byStepKey.get(stepTimelineKey(stepOrIndex, index < 0 ? 0 : index)) || null;
}
export function timelineVisible(seq: TimelineSequence | null | undefined, step: TimelineStep | null | undefined, edge: 'start' | 'finish'): readonly string[] {
  if (seq && step && readerTimelines.has(seq) && sequenceUsesStageTimelines(seq)) {
    const record = timelineRecord(seq, step);
    const visible = record && compileSequence(seq).visibleAt?.(record);
    if (visible) return visible[edge];
  }
  return step?.[edge]?.visible || [];
}
const recordBoundary = (r: TimelineRecord, edge: string) => {
  if (edge === 'start') return r.start;
  if (edge === 'bridge-start') return r.bridgeStart;
  if (edge === 'bridge-finish') return r.bridgeFinish;
  return r.finish;
};
export function timelineBoundary(seq: TimelineSequence, stepOrIndex: TimelineStep | number, edge = 'finish') {
  const r = timelineRecord(seq, stepOrIndex);
  return stateOf(r && recordBoundary(r, edge));
}
const bridgeDurationOf = (r: TimelineRecord) => r.stageIndex === 0 ? 0 : Math.max(MIN_INTER_STEP_BRIDGE_MS, number(r.segment.bridgeBefore?.durationMs, 0));
export const timelineBridgeDuration = (seq: TimelineSequence, stepOrIndex: TimelineStep | number) => {
  const r = timelineRecord(seq, stepOrIndex);
  return r ? bridgeDurationOf(r) : 0;
};
const expandTargetsInto = (targets: Set<string>, keys: readonly string[], localSets: Map<string, string[]>) => {
  for (const k of unique(keys)) if (k.startsWith('set|')) (localSets.get(k.slice(4)) || []).forEach(m => targets.add(m));
  else targets.add(k);
};
const addSmartStepTargets = (targets: Set<string>, r: TimelineRecord) => {
  for (const s of r.stage.smartObjects || []) if (s.stepStates && Object.hasOwn(s.stepStates, r.segment.stepKey)) targets.add(smartObjectTarget(s));
};

export function timelineMovingTargets(seq: TimelineSequence, stepOrIndex: TimelineStep | number) {
  const r = timelineRecord(seq, stepOrIndex);
  if (!r) return [];
  const targets = new Set(timelineStepMovingTargets(seq, stepOrIndex));
  timelineRecordBridgeTracks(r).forEach(t => targets.add(t.target));
  expandTargetsInto(targets, visibilityKeys(r.segment.bridgeBefore?.visibility), segmentSetMembers(r.segment, seq));
  return [...targets];
}
function documentFirstAppearances(seq: TimelineSequence) {
  const compiled = compileSequence(seq);
  if (!compiled.documentFirstAppearance) {
    const first = new Map<string, number>(), seen = new Set<string>();
    for (const r of compiled.records || []) recordFirstAppearances(r, first, seen);
    compiled.documentFirstAppearance = first;
  }
  return compiled.documentFirstAppearance;
}
export function timelineWorkTargets(seq: TimelineSequence, stepOrIndex: TimelineStep | number) {
  const r = timelineRecord(seq, stepOrIndex);
  if (!r) return [];
  const targets = new Set<string>([...timelineRecordTracks(r), ...timelineRecordBridgeTracks(r)].map(t => t.target));
  addSmartStepTargets(targets, r);
  return [...targets];
}
export function timelineAdmissionTargets(seq: TimelineSequence, stepOrIndex: TimelineStep | number, cannotAppear?: (key: string) => boolean) {
  const r = timelineRecord(seq, stepOrIndex);
  if (!r) return [];
  const targets = new Set(timelineWorkTargets(seq, stepOrIndex));
  const position = r.documentIndex;
  const first = documentFirstAppearances(seq);
  const localSets = segmentSetMembers(r.segment, seq);
  const expand = makeVisibilityExpander(seq);
  for (const key of unique([...(r.segment.bridgeBefore?.visibility?.reveal || []), ...(r.segment.visibility?.reveal || [])]))
    for (const member of key.startsWith('set|') ? (localSets.get(key.slice(4)) || []) : expand(key)) {
      const root = baseKey(member);
      if (first.get(root) === position && (!cannotAppear || !cannotAppear(root))) targets.add(member);
    }
  return [...targets];
}
export function timelineStepMovingTargets(seq: TimelineSequence, stepOrIndex: TimelineStep | number) {
  const r = timelineRecord(seq, stepOrIndex);
  if (!r) return [];
  const scoped = isScopedStep(seq.steps[r.documentIndex]);
  const targets = new Set(timelineRecordTracks(r).filter(t => !scoped || !same(t.from, t.to) || t.mid != null).map(t => t.target));
  expandTargetsInto(targets, visibilityKeys(r.segment.visibility), segmentSetMembers(r.segment, seq));
  addSmartStepTargets(targets, r);
  return [...targets];
}
export function timelineStepContextSmartTargets(seq: TimelineSequence, stepOrIndex: TimelineStep | number) {
  const r = timelineRecord(seq, stepOrIndex);
  if (!r || !isScopedStep(seq.steps[r.documentIndex])) return [];
  const out: string[] = [];
  for (const smart of r.stage.smartObjects || []) {
    if (!smart.stepStates || !Object.hasOwn(smart.stepStates, r.segment.stepKey)) continue;
    let state: string | undefined = smart.initialState;
    for (const seg of r.stage.segments || []) {
      if (seg.stepKey === r.segment.stepKey) break;
      if (seg.stepKey && Object.hasOwn(smart.stepStates, seg.stepKey)) state = smartStepStateId(smart.stepStates[seg.stepKey]);
    }
    if (state === smartStepStateId(smart.stepStates[r.segment.stepKey])) out.push(smartObjectTarget(smart));
  }
  return out;
}
export function timelineTrackBehavior(seq: TimelineSequence, stepOrIndex: TimelineStep | number, targets: Iterable<string>) {
  const r = timelineRecord(seq, stepOrIndex);
  const accepted = new Set(targets || []);
  const behavior: TrackBehaviors = {};
  if (r) for (const track of timelineRecordTracks(r)) if (accepted.has(track.target) && track.behaviors) Object.assign(behavior, track.behaviors);
  return behavior;
}
export function continuedMagazineEntryTargets(seq: TimelineSequence | null | undefined, toStep: number, admits: ChainAdmits): Set<string> {
  const out = new Set<string>();
  const steps = seq?.steps || [];
  const head = steps[toStep];
  const authority = seq?.authority;
  if (!seq || !head || stepContinues(head) || (typeof authority?.joinGraphRev !== 'number' && typeof authority?.stages?.[String(head.stageId || '')]?.joinGraphRev !== 'number')) return out;
  const members = [toStep];
  for (let idx = chainSuccessorIndex(steps, toStep, admits); idx !== null; idx = chainSuccessorIndex(steps, idx, admits)) members.push(idx);
  if (members.length > 1) members.forEach(index => timelineRecordTracks(timelineRecord(seq, index)).forEach(t => {
    if (t.behaviors?.magazine === true) out.add(t.target);
  }));
  return out;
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
  thread?: ScrewThread;
  target: string;
  channel: string;
  startMs: number;
  durationMs: number;
  from: Vector;
  to: Vector;
  mid?: Vector;
  pivot: Vector;
  pivotFrame?: PivotFrame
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
    target: t.target, channel: t.channel, startMs: Math.max(0, number(t.startMs, 0)), durationMs: trackRunMs(t),
    from: t.channel === 'rotation' ? quat(t.from) : vec3(t.from), to: t.channel === 'rotation' ? quat(t.to) : vec3(t.to),
    ...(t.channel === 'rotation' && t.mid != null ? { mid: quat(t.mid) } : {}), pivot: vec3(t.pivot), ...(t.behaviors?.progress ? { progress: t.behaviors.progress } : {}), ...(t.behaviors?.thread ? { thread: t.behaviors.thread } : {}), ...(t.pivotFrame ? { pivotFrame: t.pivotFrame } : {})
  }));
  const compiled = { span: playedDurationMs(record), reveal: unique(vis.reveal).flatMap(k => expand(k, record.segment.stepKey)), hide: unique(vis.hide).flatMap(k => expand(k, record.segment.stepKey)), tracks };
  timelineSampleCache.set(record, compiled);
  return compiled;
}
export const sampleTimelineState = (seq: TimelineSequence, stepOrIndex: TimelineStep | number, timeMs: number) => {
  const r = timelineRecord(seq, stepOrIndex);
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
      state.rotationPivot[track.target] = track.pivotFrame ? trackPivot(track) : track.pivot.slice();
    }
  }
  return state;
}
export const segmentDurationMs = (segment: { durationMs?: unknown } | null | undefined) => Math.max(1, number(segment?.durationMs, 500));
export const playedDurationMs = (record: TimelineRecord) => Math.max(segmentDurationMs(record.segment), ...timelineRecordTracks(record).filter(t => t.behaviors?.thread).map(trackEnd));
export function hydrateTimelineRuntime(seq: TimelineSequence, options: { mode?: 'reader' | 'authoring' } = {}) {
  if (!sequenceUsesStageTimelines(seq)) return seq;
  if (options.mode === 'reader') readerTimelines.add(seq); else if (options.mode === 'authoring') readerTimelines.delete(seq);
  const reader = readerTimelines.has(seq);
  invalidateStageTimeline(seq);
  (seq.steps || []).forEach((step, index) => {
    const r = timelineRecord(seq, index);
    if (!r) return;
    step._k = step.key || stepTimelineKey(step, index);
    if (/^ins_\d+$/.test(step._k)) step._ins = step._k;
    const prop = (edge: 'start' | 'finish'): PropertyDescriptor => reader ? { configurable: true, enumerable: false, get: () => timelineRecord(seq, step)?.[edge] } : { configurable: true, enumerable: true, writable: true, value: stateOf(r[edge]) };
    Object.defineProperties(step, { start: prop('start'), finish: prop('finish') });
    const b = r.segment.behaviors;
    step.anim = { duration: segmentDurationMs(r.segment), delay: bridgeDurationOf(r), stagger: Math.max(0, number(b?.staggerMs, 0)) };
    step.order = unique(b?.order);
    step.orderManual = !!b?.manualOrder;
    step.staggerIn = unique(b?.staggerInside);
  });
  return seq;
}

const timelineFiniteVector = (value: unknown, width: number): value is number[] => Array.isArray(value) && value.length === width && value.every(isFiniteNum);
const timelineUnitQuaternion = (value: unknown) => timelineFiniteVector(value, 4) && Math.hypot(...value) > 1e-8 && Math.abs(Math.hypot(...value) - 1) <= 1e-3;
const SLUG_ID_RE = /^[A-Za-z0-9_~-]+$/;
const FIELDS = {
  track: ['id', 'target', 'channel', 'startMs', 'durationMs', 'from', 'to', 'mid', 'pivot', 'pivotFrame', 'behaviors', 'set', 'setName', 'calloutOwner', 'xf', 'slotSet'],
  trackBehavior: ['screwIn', 'thread', 'magazine', 'staggerMs', 'spreadMm', 'participantOrder', 'manualOrder', 'progress', 'feed'],
  narrationDup: ['id', 'sourceTarget', 'createdAtStepKey', 'copies', 'offset', 'columns', 'rowOffset', 'slot', 'destinations', 'standsFor', 'kind', 'clip', 'buildCells'],
  smartObject: ['id', 'kind', 'descriptor', 'initialState', 'stepStates', 'represents', 'context', 'role', 'buildCells'],
  stage: ['version', 'id', 'label', 'initial', 'segments', 'motionModel', 'narrationDuplicates', 'smartObjects'],
  initial: ['visible', 'pose', 'rotation', 'rotationPivot'],
  segment: ['kind', 'stepKey', 'durationMs', 'visibility', 'tracks', 'behaviors', 'focusEffective', 'bridgeBefore', 'sets'],
  segmentBehavior: ['staggerMs', 'order', 'manualOrder', 'staggerInside'],
  bridge: ['kind', 'durationMs', 'visibility', 'tracks']
} as const;
interface NarrationEntry {
  pattern: NarrationDuplicatePattern;
  creationIndex: number;
  reveals: { index: number; phase: string }[];
  hides: { index: number; phase: string }[];
  standsFor: string[]
}
function collectResolvedBases(key: string, localSets: Map<string, string[]> | null, stageAtoms: Map<string, string[]>, out: Set<string>, onlyOcc = false) {
  if (key.startsWith('set|')) (localSets?.get(key.slice(4)) || []).forEach(m => out.add(baseKey(m)));
  else if (stageAtoms.has(key)) (stageAtoms.get(key) || []).forEach(m => out.add(baseKey(m)));
  else if (!onlyOcc || key.startsWith('occ|')) out.add(key);
}

export function validateStageTimelineSequence(seq: unknown) {
  const errors: string[] = [], trackIds = new Set<string>();
  const fail = (msg: string) => { errors.push(msg); };
  const check = (rules: readonly [unknown, string][]) => { for (const [bad, msg] of rules) if (bad) fail(msg); };
  const uniqueAdd = (set: Set<string>, id: string, msg: string) => { if (set.has(id)) fail(msg); else set.add(id); };
  const record = (v: unknown, prefix: string): v is Record<string, unknown> => isRecord(v) || (fail(prefix + ' must be an object'), false);
  const strict = (v: unknown, allowed: readonly string[], prefix: string): v is Record<string, unknown> => {
    if (!record(v, prefix)) return false;
    const bad = Object.keys(v).filter(f => !allowed.includes(f));
    if (bad.length) fail(prefix + ' has unsupported fields ' + bad.sort().join(', '));
    return true;
  };
  const stringList = (v: unknown, prefix: string): string[] => {
    if (!Array.isArray(v) || v.some(item => !nonEmpty(item))) {
      fail(prefix + ' must be list[str]');
      return [];
    }
    if (new Set(v).size !== v.length) fail(prefix + ' must not contain duplicates');
    return v as string[];
  };
  const nonNeg = (obj: Record<string, unknown>, field: string, prefix: string, msg = ' must be >= 0') => {
    if (field in obj && (!isFiniteNum(obj[field]) || obj[field] < 0)) fail(prefix + '.' + field + msg);
  };
  const vec = (v: unknown, width: number, prefix: string) => timelineFiniteVector(v, width) || (fail(prefix + ' must contain ' + width + ' finite numbers'), false);
  const quatCheck = (v: unknown, prefix: string) => {
    if (vec(v, 4, prefix) && !timelineUnitQuaternion(v)) fail(prefix + ' must be a unit quaternion');
  };
  const boolFields = (obj: Record<string, unknown>, fields: readonly string[], prefix: string) => {
    for (const f of fields) if (f in obj && typeof obj[f] !== 'boolean') fail(prefix + '.' + f + ' must be bool');
  };
  const intRange = (v: unknown, min: number, max: number, msg: string) => {
    if (!Number.isInteger(v) || number(v, 0) < min || number(v, 0) > max) fail(msg);
  };
  const listOf = (raw: unknown, prefix: string): unknown[] => {
    if (raw != null && !Array.isArray(raw)) fail(prefix + ' must be a list');
    return Array.isArray(raw) ? raw : [];
  };
  const cells = (v: unknown, prefix: string, owner: unknown, expected: string) => {
    if (v === undefined) return;
    if (!isRecord(v) || !Object.keys(v).length || Object.values(v).some(m => !isRecord(m) || !Object.keys(m).length || Object.values(m).some(val => val !== 'need' && val !== 'out'))) fail(prefix + '.buildCells must name matrix cells with need or out');
    if (owner !== expected) fail(prefix + '.buildCells belongs to a ' + expected + ' view');
  };
  const visibility = (v: unknown, prefix: string): TimelineVisibility => {
    if (!strict(v, ['reveal', 'hide'], prefix)) return { reveal: [], hide: [] };
    const reveal = stringList(v.reveal, prefix + '.reveal');
    const hide = stringList(v.hide, prefix + '.hide');
    const revealed = new Set(reveal);
    if (hide.some(t => revealed.has(t))) fail(prefix + ' cannot reveal and hide the same target');
    return { reveal, hide };
  };
  const validateTracks = (list: unknown, span: number, prefix: string) => {
    const channelClaims = new Map<string, [number, number][]>();
    if (!Array.isArray(list)) {
      fail(prefix + ' must be a list');
      return;
    }
    list.forEach((track, i) => {
      const tp = prefix + '[' + i + ']';
      if (!strict(track, FIELDS.track, tp)) return;
      for (const f of ['slotSet', 'calloutOwner'] as const) if (f in track && (typeof track[f] !== 'string' || !track[f].trim())) fail(tp + '.' + f + ' must be non-empty');
      if ('setName' in track && typeof track.setName !== 'string') fail(tp + '.setName must be a string (empty requests native part names/counts)');
      if (!nonEmpty(track.id)) fail(tp + '.id must be non-empty');
      else uniqueAdd(trackIds, track.id, tp + '.id must be unique across the sequence');
      check([[!nonEmpty(track.target), tp + '.target must be non-empty'], [track.channel !== 'translation' && track.channel !== 'rotation', tp + '.channel must be translation or rotation']]);
      if (track.channel === 'rotation') {
        quatCheck(track.from, tp + '.from');
        quatCheck(track.to, tp + '.to');
        if (track.mid != null) quatCheck(track.mid, tp + '.mid');
        vec(track.pivot, 3, tp + '.pivot');
      } else {
        check([[track.mid != null, tp + '.mid is for a rotation'], [track.pivotFrame != null && !(isRecord(track.behaviors) && track.behaviors.thread), tp + '.pivotFrame is for a rotation or a thread']]);
        vec(track.from, 3, tp + '.from');
        vec(track.to, 3, tp + '.to');
      }
      if (track.pivotFrame != null && strict(track.pivotFrame, ['target', 'point'], tp + '.pivotFrame')) {
        if (!nonEmpty(track.pivotFrame.target)) fail(tp + '.pivotFrame.target must be non-empty');
        vec(track.pivotFrame.point, 3, tp + '.pivotFrame.point');
      }
      if (track.behaviors != null && strict(track.behaviors, FIELDS.trackBehavior, tp + '.behaviors')) {
        const bp = tp + '.behaviors';
        boolFields(track.behaviors, ['screwIn', 'magazine', 'feed', 'manualOrder'], bp);
        if ('progress' in track.behaviors && (!['linear', 'smooth', 'screw'].includes(String(track.behaviors.progress)) || track.channel !== 'translation')) fail(bp + '.progress is linear, smooth or screw on a translation');
        const thread = track.behaviors.thread;
        if (thread !== undefined && (!isRecord(thread) || Object.keys(thread).sort().join() !== 'pitchMm,travelMm' || !Object.values(thread).every(v => isFiniteNum(v) && v > 0) || track.channel !== 'translation' || track.behaviors.screwIn !== true)) fail(bp + '.thread is {pitchMm, travelMm}, both positive, on a screwIn translation');
        nonNeg(track.behaviors, 'staggerMs', bp);
        nonNeg(track.behaviors, 'spreadMm', bp);
        if ('participantOrder' in track.behaviors) stringList(track.behaviors.participantOrder, bp + '.participantOrder');
      }
      const start = number(track.startMs, -1);
      const duration = number(track.durationMs, -1);
      const end = start + duration;
      const claim = String(track.target) + '|' + String(track.channel);
      const ranges = channelClaims.get(claim) || [];
      check([[start < 0, tp + '.startMs must be >= 0'], [duration <= 0, tp + '.durationMs must be positive'], [end > span + 1e-6, tp + ' exceeds its containing span'], [ranges.some(([a, b]) => start < b && end > a), tp + ' overlaps another track on the same target channel']]);
      ranges.push([start, end]);
      channelClaims.set(claim, ranges);
    });
  };
  if (!record(seq, 'seq')) return errors;
  if (seq.timelineVersion !== STAGE_TIMELINE_VERSION) fail('seq.timelineVersion must be 1');
  if (!Array.isArray(seq.steps)) {
    fail('seq.steps must be a list');
    return errors;
  }
  if (!Array.isArray(seq.stageOrder)) {
    fail('seq.stageOrder must be list[str]');
    return errors;
  }
  const stageOrder = stringList(seq.stageOrder, 'seq.stageOrder');
  if (!record(seq.stageTimelines, 'seq.stageTimelines')) return errors;
  const authority = isRecord(seq.authority) ? seq.authority : null;
  if (authority?.stages !== undefined && record(authority.stages, 'seq.authority.stages')) for (const [id, own] of Object.entries(authority.stages)) {
    const rev = isRecord(own) ? own.joinGraphRev : undefined;
    if (!stageOrder.includes(id)) fail('seq.authority.stages names ' + id + ', which is not a stage of this sequence');
    if (typeof rev !== 'number' || !Number.isInteger(rev) || rev < 0 || Object.keys(own as object).some(k => k !== 'joinGraphRev')) fail('seq.authority.stages.' + id + ' must be {joinGraphRev: <graph revision>}');
    else if (authority.joinGraphRev !== undefined && authority.joinGraphRev !== rev) fail('seq.authority.stages.' + id + '.joinGraphRev ' + rev + ' disagrees with the sequence revision ' + String(authority.joinGraphRev));
  }
  if (seq.covers !== undefined && (!Array.isArray(seq.covers) || !seq.covers.length || seq.covers.some(e => !isRecord(e) || !Object.keys(e).length || Object.values(e).some(val => !nonEmpty(val)))))
    fail('seq.covers must be a non-empty list of configurations, each {axis: value} with at least one value');
  const stepByKey = new Map<string, TimelineStep>();
  seq.steps.forEach((step, index) => {
    const prefix = 'seq.steps[' + index + ']';
    if (!record(step, prefix)) return;
    if (!nonEmpty(step.key)) fail(prefix + '.key must be non-empty');
    else if (stepByKey.has(step.key)) fail('seq.steps keys must be unique');
    else stepByKey.set(step.key, step);
    for (const retired of ['centeringExclusions', 'focusTargets']) if (retired in step) fail(prefix + '.' + retired + ' is retired; express it as .focus');
    if ('focus' in step) stringList(step.focus, prefix + '.focus');
    for (const [label, views] of [['views', step.views], ['cover.views', (step.cover as { views?: unknown } | undefined)?.views]] as const)
      for (const [vi, view] of Object.entries(isRecord(views) ? views : {})) if (isRecord(view) && 'projection' in view && view.projection !== 'orthographic') fail(prefix + '.' + label + '[' + vi + '].projection must be orthographic when present');
  });
  errors.push(...stepChainErrors(seq.steps));
  const rawGroups = Array.isArray(seq.groups) ? seq.groups : [];
  const declaredGroupIds = new Set(rawGroups.map(g => isRecord(g) ? String(g.id || '') : '').filter(Boolean));
  rawGroups.forEach((group, index) => {
    if (!isRecord(group) || group.members == null) return;
    const gp = 'seq.groups[' + index + ']';
    if (!Array.isArray(group.members) || group.members.some(m => !nonEmpty(m))) fail(gp + '.members must be non-empty strings');
    else if (group.members.some(m => declaredGroupIds.has(String(m)))) fail(gp + '.members must list occurrences, not other atoms; use parent for composites');
  });
  if (seq.xforms != null && record(seq.xforms, 'seq.xforms')) for (const [xfId, name] of Object.entries(seq.xforms)) if (typeof name !== 'string' || !name.trim()) fail('seq.xforms[' + xfId + '] must be a non-empty name');
  const stepKeys = new Set(stepByKey.keys());
  const stageIdsSet = new Set(stageOrder);
  const narrationOwners = new Map<string, string>();
  for (const [stageId, stage] of Object.entries(seq.stageTimelines)) {
    if (!stageIdsSet.has(stageId)) fail('seq.stageTimelines.' + stageId + ' is not present in seq.stageOrder');
    if (isRecord(stage) && Array.isArray(stage.narrationDuplicates)) for (const p of stage.narrationDuplicates)
      if (isRecord(p) && nonEmpty(p.id)) {
        const t = narrationDuplicateTarget(p.id);
        if (!narrationOwners.has(t)) narrationOwners.set(t, stageId);
      }
  }
  const claimed = new Set<string>();
  const narrationIds = new Set<string>();
  const smartTargets = new Set<string>();
  const stageLabels = new Set<string>();
  const flattenedStepKeys: string[] = [];
  const typedSeq = seq as unknown as TimelineSequence;
  const stageAtoms = groupMemberIndex(typedSeq);
  const knownCarts = cartIndex(seq as unknown as Parameters<typeof cartIndex>[0]);
  const trackTargets = (item: unknown): unknown[] => isRecord(item) && Array.isArray(item.tracks) ? item.tracks.map(t => isRecord(t) ? t.target : null) : [];
  for (const stageId of stageOrder) {
    const stage = seq.stageTimelines[stageId], stagePrefix = 'seq.stageTimelines[' + stageId + ']';
    if (!strict(stage, FIELDS.stage, stagePrefix)) continue;
    check([[stage.version !== STAGE_TIMELINE_VERSION, stagePrefix + '.version must be 1'], [stage.id !== stageId, stagePrefix + '.id must match its key'], [stage.motionModel != null && stage.motionModel !== SOURCE_INHERITED_MOTION_MODEL, stagePrefix + '.motionModel is unsupported']]);
    if (!nonEmpty(stage.label)) fail(stagePrefix + '.label must be non-empty');
    else uniqueAdd(stageLabels, stage.label, stagePrefix + '.label must be unique');
    if (strict(stage.initial, FIELDS.initial, stagePrefix + '.initial')) {
      stringList(stage.initial.visible, stagePrefix + '.initial.visible');
      for (const field of ['pose', 'rotation', 'rotationPivot']) {
        const values = stage.initial[field];
        if (!record(values, stagePrefix + '.initial.' + field)) continue;
        for (const [target, val] of Object.entries(values)) {
          if (!target) fail(stagePrefix + '.initial.' + field + ' keys must be non-empty');
          if (field === 'rotation') quatCheck(val, stagePrefix + '.initial.' + field + '[' + target + ']');
          else vec(val, 3, stagePrefix + '.initial.' + field + '[' + target + ']');
        }
      }
    }
    if (!Array.isArray(stage.segments)) {
      fail(stagePrefix + '.segments must be list');
      continue;
    }
    const stageSegments = stage.segments;
    const stageMoved = new Set<string>();
    const narrationLifecycle = new Map<string, NarrationEntry>();
    if (!stageSegments.length) fail(stagePrefix + '.segments must contain at least one step');
    listOf(stage.narrationDuplicates, stagePrefix + '.narrationDuplicates').forEach((raw, index) => {
      const prefix = stagePrefix + '.narrationDuplicates[' + index + ']';
      if (!strict(raw, FIELDS.narrationDup, prefix)) return;
      if (raw.destinations != null) {
        if (!Array.isArray(raw.destinations) || !raw.destinations.length) fail(prefix + '.destinations must be a non-empty list');
        else raw.destinations.forEach((d, i) => {
          if (strict(d, ['source', 'target'], prefix + '.destinations[' + i + ']')) {
            for (const f of ['source', 'target']) if (typeof d[f] !== 'string' || !String(d[f]).startsWith('occ|')) fail(prefix + '.destinations[' + i + '].' + f + ' must name an occurrence');
            check([[d.source === d.target, prefix + '.destinations must represent a different occurrence'], [!Array.isArray(raw.standsFor) || !raw.standsFor.includes(d.target), prefix + '.destinations target must be in standsFor']]);
          }
        });
      }
      if (raw.columns != null) intRange(raw.columns, 1, MAX_NARRATION_DUPLICATE_COPIES, prefix + '.columns must be an integer from 1 to ' + MAX_NARRATION_DUPLICATE_COPIES);
      if (raw.rowOffset != null) vec(raw.rowOffset, 3, prefix + '.rowOffset');
      const id = typeof raw.id === 'string' ? raw.id : '';
      const target = narrationDuplicateTarget(id);
      const sourceTarget = typeof raw.sourceTarget === 'string' ? raw.sourceTarget : '';
      if (!SLUG_ID_RE.test(id)) fail(prefix + '.id must contain only letters, numbers, _, ~ or -');
      else uniqueAdd(narrationIds, id, prefix + '.id must be unique across the sequence');
      const creationIndex = stageSegments.findIndex(seg => isRecord(seg) && seg.stepKey === (typeof raw.createdAtStepKey === 'string' ? raw.createdAtStepKey : ''));
      const init = stage.initial as TimelineState;
      intRange(raw.copies, 1, MAX_NARRATION_DUPLICATE_COPIES, prefix + '.copies must be an integer from 1 to ' + MAX_NARRATION_DUPLICATE_COPIES);
      const validOff = vec(raw.offset, 3, prefix + '.offset');
      cells(raw.buildCells, prefix, raw.kind, 'context');
      check([
        [raw.slot != null && (!Number.isInteger(raw.slot) || number(raw.slot, 0) < 1), prefix + '.slot must be a positive integer'],
        [(raw.rowOffset != null || raw.slot != null) && raw.columns == null, prefix + ' lays its copies in a grid only with columns'],
        [!sourceTarget || sourceTarget.includes('#') || isNarrationDuplicateTarget(sourceTarget), prefix + '.sourceTarget must identify one real part or group'],
        [sourceTarget === target, prefix + '.sourceTarget cannot reference itself'],
        [creationIndex < 0, prefix + '.createdAtStepKey must identify a step in the same stage'],
        [validOff && raw.kind !== 'context' && !(raw.offset as number[]).some(val => Math.abs(val) > 1e-9), prefix + '.offset must be non-zero'],
        [raw.kind !== undefined && raw.kind !== 'context', prefix + '.kind must be context'],
        [raw.kind === 'context' && (raw.copies !== 1 || raw.standsFor !== undefined || raw.destinations !== undefined || raw.columns !== undefined), prefix + ' context borrows one view, without assembled inventory or a copy grid'],
        [raw.clip !== undefined && (raw.kind !== 'context' || typeof raw.clip !== 'string' || !sequenceSmartObjects(typedSeq).some(o => smartObjectTarget(o.record) === raw.clip && (isContextGeneratorKind(o.record.kind) || o.record.context !== undefined))), prefix + '.clip must name a generated context'],
        [(init.visible || []).includes(target) || ['pose', 'rotation', 'rotationPivot'].some(f => Object.hasOwn((init as unknown as Record<string, Record<string, unknown>>)[f] || {}, target)), prefix + ' target must not appear in stage.initial'],
      ]);
      const standsFor = raw.standsFor == null ? [] : stringList(raw.standsFor, prefix + '.standsFor');
      const standsSeen = new Set<string>();
      for (const token of standsFor) {
        if (!token.startsWith('occ|') || token.includes('#')) fail(prefix + '.standsFor accepts occ| occurrence ids only: ' + token);
        else uniqueAdd(standsSeen, token, prefix + '.standsFor lists ' + token + ' twice');
        if (token === sourceTarget) fail(prefix + '.standsFor must not repeat the source the copy is rendered from: ' + token);
      }
      narrationLifecycle.set(target, { pattern: raw as unknown as NarrationDuplicatePattern, creationIndex, reveals: [], hides: [], standsFor });
    });
    const stageStepKeySet = new Set(stageSegments.filter(isRecord).map(s => String(s.stepKey || '')));
    listOf(stage.smartObjects, stagePrefix + '.smartObjects').forEach((raw, index) => {
      const prefix = stagePrefix + '.smartObjects[' + index + ']';
      if (!strict(raw, FIELDS.smartObject, prefix)) return;
      cells(raw.buildCells, prefix, raw.role, 'narration');
      const id = typeof raw.id === 'string' ? raw.id : '';
      const kind = typeof raw.kind === 'string' ? raw.kind : '';
      const target = kind + '|' + id;
      const contextGen = contextGeneratorByKind(kind);
      check([
        [raw.role !== undefined && raw.role !== 'build' && raw.role !== 'narration', prefix + '.role must be build or narration'],
        [raw.role === 'narration' && raw.represents !== undefined, prefix + ' narration never represents assembled inventory'],
        [Boolean(contextGen) && isRecord(raw.stepStates) && Object.keys(raw.stepStates).length, prefix + '.stepStates must be empty: a context holds its initial state in its one step'],
        [!contextGen && raw.context !== undefined, prefix + '.context requires a registered context generator'],
        [!SLUG_ID_RE.test(id), prefix + '.id must contain only letters, numbers, _, ~ or -'],
      ]);
      if (contextGen) contextGen.specProblems(raw.context).forEach(p => fail(prefix + '.' + p));
      if (raw.represents !== undefined) {
        const represents = stringList(raw.represents, prefix + '.represents');
        if (Array.isArray(raw.represents) && !raw.represents.length) fail(prefix + '.represents must not be empty (omit it instead)');
        represents.forEach(token => {
          const p = smartRepresentsTokenProblem(token);
          if (p) fail(prefix + '.represents ' + p + ': ' + token);
        });
      }
      if (!/^[a-z0-9_-]+$/.test(kind)) fail(prefix + '.kind must be a lowercase slug');
      else if (SMART_OBJECT_RESERVED_KINDS.has(kind)) fail(prefix + '.kind must not shadow the reserved target grammar ' + kind + '|');
      uniqueAdd(smartTargets, target, prefix + ' target ' + target + ' must be unique across the sequence');
      for (const f of ['descriptor', 'initialState']) if (!nonEmpty(raw[f])) fail(prefix + '.' + f + ' must be a non-empty string');
      if (!record(raw.stepStates, prefix + '.stepStates')) return;
      for (const [stepKey, state] of Object.entries(raw.stepStates)) {
        if (!stageStepKeySet.has(stepKey)) fail(prefix + '.stepStates key ' + stepKey + ' must identify a step in the same stage');
        const item = prefix + '.stepStates[' + stepKey + ']';
        if (typeof state === 'string') {
          if (!state) fail(item + ' must be a non-empty state id');
          continue;
        }
        if (!isRecord(state)) {
          fail(item + ' must be a state id or a timed state {state,startMs,durationMs}');
          continue;
        }
        const bad = Object.keys(state).filter(f => !['state', 'startMs', 'durationMs'].includes(f));
        check([[bad.length, item + ' has unknown fields: ' + bad.join(', ')], [!nonEmpty(state.state), item + '.state must be a non-empty state id'], ['durationMs' in state && !(isFiniteNum(state.durationMs) && state.durationMs > 0), item + '.durationMs must be a positive number']]);
        nonNeg(state, 'startMs', item, ' must be a non-negative number');
      }
    });
    let heldFocus: string[] = [];
    stageSegments.forEach((segment, index) => {
      const prefix = stagePrefix + '.segments[' + index + ']';
      if (!strict(segment, FIELDS.segment, prefix)) return;
      (Array.isArray(segment.sets) ? segment.sets : []).forEach((set, setIndex) => {
        const sp = prefix + '.sets[' + setIndex + ']';
        if (!set || typeof set !== 'object') {
          fail(sp + ' must be object');
          return;
        }
        if (!strict(set, ['id', 'name', 'members'], sp)) return;
        check([[!nonEmpty(set.id), sp + '.id must be non-empty string'], [set.name != null && typeof set.name !== 'string', sp + '.name must be string']]);
        if (isStableSetEntry(set)) return;
        if (!Array.isArray(set.members) || set.members.some(m => !nonEmpty(m))) fail(sp + '.members must be non-empty strings');
        else if (set.members.some(m => declaredGroupIds.has(String(m))) && !set.members.every(m => declaredGroupIds.has(String(m)))) fail(sp + '.members mixes permanent atoms with loose occurrences; a selection set references whole atoms only (split the atom instead of listing part of it)');
      });
      const segKey = typeof segment.stepKey === 'string' ? segment.stepKey : '';
      const step = stepByKey.get(segKey);
      const duration = number(segment.durationMs, -1);
      if (segKey) flattenedStepKeys.push(segKey);
      if (!stepKeys.has(segKey)) fail(prefix + '.stepKey must identify a step');
      else uniqueAdd(claimed, segKey, prefix + '.stepKey must be unique across timelines');
      const segVis = visibility(segment.visibility, prefix + '.visibility');
      const focusEff = stringList(segment.focusEffective, prefix + '.focusEffective');
      heldFocus = inheritedFocus(step, heldFocus);
      check([[segment.kind !== 'step', prefix + '.kind must be step'], [step && step.stageId !== stageId, prefix + '.stepKey belongs to a different stageId'], [duration <= 0, prefix + '.durationMs must be positive'], [step && JSON.stringify([...focusEff].sort()) !== JSON.stringify([...heldFocus].sort()), prefix + '.focusEffective must match the effective step focus visible in the Sets panel']]);
      if (strict(segment.behaviors, FIELDS.segmentBehavior, prefix + '.behaviors')) {
        nonNeg(segment.behaviors, 'staggerMs', prefix + '.behaviors');
        boolFields(segment.behaviors, ['manualOrder'], prefix + '.behaviors');
        for (const f of ['order', 'staggerInside']) if (f in segment.behaviors) stringList(segment.behaviors[f], prefix + '.behaviors.' + f);
      }
      validateTracks(segment.tracks, Math.max(0, duration), prefix + '.tracks');
      const xfBehaviors = new Map<string, Record<string, unknown>>(), xfScrewConflicts = new Set<string>();
      for (const track of Array.isArray(segment.tracks) ? segment.tracks : []) {
        if (!isRecord(track) || !(track as unknown as TimelineTrack).xf) continue;
        const cast = track as unknown as TimelineTrack;
        const xfId = String(cast.xf);
        const merged = xfBehaviors.get(xfId) || {};
        for (const [k, val] of Object.entries((cast.behaviors as Record<string, unknown>) || {})) {
          if (k === 'participantOrder' || k === 'feed' || k === 'thread') continue;
          if (k in merged && !same(merged[k], val)) {
            if (k === 'screwIn') xfScrewConflicts.add(xfId);
            else fail(prefix + ' linked transform ' + xfId + ' has conflicting ' + k + ' values across its tracks; one transform means one behavior');
          }
          merged[k] = val;
        }
        xfBehaviors.set(xfId, merged);
      }
      for (const xfId of xfScrewConflicts) {
        const m = xfBehaviors.get(xfId) || {};
        if (!(m.magazine === true || Number(m.spreadMm) > 0)) fail(prefix + ' linked transform ' + xfId + ' has conflicting screwIn values across its tracks; one transform means one behavior');
      }
      const bridge = segment.bridgeBefore, bridgePrefix = prefix + '.bridgeBefore';
      let bridgeVis: TimelineVisibility = { reveal: [], hide: [] };
      if (strict(bridge, FIELDS.bridge, bridgePrefix)) {
        const bd = number(bridge.durationMs, -1);
        check([[bridge.kind !== 'bridge', bridgePrefix + '.kind must be bridge'], [bd < 0, bridgePrefix + '.durationMs must be >= 0']]);
        bridgeVis = visibility(bridge.visibility, bridgePrefix + '.visibility');
        validateTracks(bridge.tracks, Math.max(1, bd), bridgePrefix + '.tracks');
      }
      const localSets = segmentSetMembers(segment, typedSeq);
      for (const [phase, vis] of [['bridge', bridgeVis], ['step', segVis]] as const) {
        for (const target of visibilityKeys(vis)) if (typeof target === 'string' && target.startsWith('set|') && !localSets.has(target.slice(4)) && !knownCarts.has(target.slice(4))) fail(prefix + ' ' + phase + ' visibility references group ' + target + ' that is not declared on this step (bridge and step form one unit)');
        vis.reveal.forEach(t => narrationLifecycle.get(t)?.reveals.push({ index, phase }));
        vis.hide.forEach(t => narrationLifecycle.get(t)?.hides.push({ index, phase }));
      }
      for (const target of [...visibilityKeys(segVis), ...visibilityKeys(bridgeVis), ...trackTargets(segment), ...trackTargets(bridge)]) {
        const key = baseKey(target);
        if (key && !isNarrationDuplicateTarget(key)) collectResolvedBases(key, localSets, stageAtoms, stageMoved);
        if (typeof target === 'string' && isNarrationDuplicateTarget(target)) {
          const owner = narrationOwners.get(target);
          if (!owner) fail(prefix + ' references unknown narration duplicate ' + target);
          else if (owner !== stageId) fail(prefix + ' references narration duplicate owned by stage ' + owner);
        }
      }
    });
    narrationLifecycle.forEach(({ pattern, creationIndex, reveals, hides, standsFor }, target) => {
      const prefix = stagePrefix + '.narrationDuplicates[' + pattern.id + ']';
      standsFor.forEach(token => {
        if (stageMoved.has(token)) fail(prefix + '.standsFor names ' + token + ', which a step of this stage already moves; a copy stands for the twin, never for the parts the stage builds');
      });
      if (standsFor.length) {
        const sourceOccurrences = new Set<string>(), creation: unknown = stageSegments[creationIndex];
        collectResolvedBases(String(pattern.sourceTarget || ''), isRecord(creation) ? segmentSetMembers(creation, typedSeq) : null, stageAtoms, sourceOccurrences, true);
        standsFor.forEach(token => {
          if (sourceOccurrences.has(token)) fail(prefix + '.standsFor must not repeat the occurrences the copy is rendered from: ' + token);
        });
      }
      check([
        [reveals.length !== 1 || reveals[0]?.index !== creationIndex || reveals[0]?.phase !== 'bridge', prefix + ' must be revealed exactly once by its creation step bridge'],
        [hides.length > 1, prefix + ' may be removed only once'],
        [hides.some(item => item.index <= creationIndex), prefix + ' can only be removed after its creation step'],
        [reveals.some((item, i) => i > 0 || item.index !== creationIndex || item.phase !== 'bridge'), prefix + ' cannot be revealed again after creation'],
        [narrationOwners.get(target) !== stageId, prefix + ' target ownership is invalid'],
      ]);
    });
  }
  stepKeys.forEach(k => { if (!claimed.has(k)) fail('step ' + k + ' is not present in a stage timeline'); });
  if (!same(seq.steps.map(step => isRecord(step) && typeof step.key === 'string' ? step.key : ''), flattenedStepKeys)) fail('seq.steps must exactly follow stageOrder and each stage segment order');
  errors.push(...validateCarts(seq as unknown as Parameters<typeof validateCarts>[0]));
  if (!errors.length) {
    try {
      smartRepresentationOverlaps(typedSeq).forEach(({ stepKey, occurrence, targets }) => fail('smart objects ' + targets.join(' and ') + ' both represent ' + occurrence + ' while visible at the end of step ' + stepKey + ' (an occurrence stands behind one visible smart object at a time)'));
    } catch (error) {
      fail('smart object represents could not be checked against the step ends: ' + (error instanceof Error ? error.message : String(error)));
    }
  }
  return errors;
}
