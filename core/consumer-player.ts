import * as THREE from 'three';
import { ST } from './state.js';
import { PLAYER_STATE } from './state-player.js';
import { CURSOR_STATE } from './state-cursor.js';
import { SURFACES_STATE } from './state-surfaces.js';
import { SEQUENCE_STATE } from './state-sequence.js';
import { MODEL_STATE } from './state-model.js';
import { at, must } from './checked.js';
import type { BuilderRegistryEntry } from './state.js';
import { applyCanonicalConfigureState } from './configure-state.js';
import { restoreGuideBaseline } from './configure-sizing.js';
import { memberRevision, partnerMesh, showStageMembers, stageContext, syncStageMembers, type StageContext } from './members.js';
import { sceneEpoch } from './scene-epoch.js';
import { narrationDuplicateRegistryRevision, narrationDuplicateVisibleInStage } from './narration-duplicates.js';
import { applySmartObjectRuntimeRow, resolveSmartObjectWindow } from './smart-objects.js';
import type { SmartObjectRuntimeRow } from './smart-objects.js';
import { claimOccurrenceSlot, effPose } from './instance.js';
import { activeBuild, applyBuildVisibility, meshInBuild, playbackVariant, variantInBuild } from './sequence.js';
import { applyPlaybackRuntimeRow, playbackFrameState, playbackSlotOffset, playbackTimelineFrame, playbackUsesTimelineTranslation } from './playback-runtime.js';
import type { PlaybackMagazinePlan } from './playback-runtime.js';
import { compilePlaybackStep, playbackTimelineTracks } from './playback-plan.js';
import type { ScrewThread } from './motion-progress.js';
import { slotPartEnd, trackRunMs } from './stagger-slots.js';
import { buildOverrides, clamp, inCell, inVar, meshOpacity, visIn } from './util.js';
import { playedDurationMs, sampleTimelineState, timelineRecord, trackPivot } from './stage-timeline.js';
import type { TimelineRecord, TimelineState, TimelineStep } from './stage-timeline.js';

type Vector3Tuple = readonly [number, number, number];
interface ConsumerMotionJob {
  step?: number;
  win?: [number, number];
  q?: number;
  keys?: string[]
}
interface CellPartPlan {
  start?: number;
  duration?: number;
  stagger?: number;
  slot?: number;
  offset?: number;
  begin?: number;
  end?: number;
  feed?: number;
  screw?: boolean;
  spreadGroup?: string;
  spread?: number;
  spreadStart?: number;
  spreadOrder?: number;
  spreadOffset?: number;
  spreadBase?: number;
  spreadMin?: number;
  spreadMax?: number;
}
interface ConsumerCellPlan {
  span?: number;
  dur?: number;
  stag?: number;
  delay?: number;
  entrance?: boolean;
  transformOwned?: boolean;
  parts?: Record<string, CellPartPlan>;
}
type ConsumerCells = Record<string, ConsumerCellPlan>;
interface ConsumerTiming {
  B: TimelineStep;
  S0: Partial<TimelineState>;
  S1: Partial<TimelineState>;
  dur: number;
  delay: number;
  visS: Set<string>;
  visF: Set<string>;
  cells: ConsumerCells;
  cellPlan: (cv: number) => ConsumerCellPlan | null | undefined;
  partPlan: (cv: number, k: string) => CellPartPlan | null;
  stag: number;
  span: number;
  kOf: (cv: number, k: string) => number;
}
interface ConsumerTimingCacheEntry {
  sequence: typeof SEQUENCE_STATE.SEQ;
  index: number;
  build: ReturnType<typeof activeBuild>;
  registry: typeof MODEL_STATE.registry;
  registryRevision: number;
  seqRev: number;
  value: ConsumerTiming;
}
interface ConsumerRenderRecord {
  entry: BuilderRegistryEntry;
  key: string;
  mesh: THREE.Mesh;
  cv: number;
  seat: THREE.Vector3;
  p0: Vector3Tuple;
  p1: Vector3Tuple;
  dx: number;
  dy: number;
  dz: number;
  dist: number;
  part: CellPartPlan | null;
  start: number;
  duration: number;
  stagger: number;
  slotOffset: number;
  scheduled: boolean;
  rotates: boolean;
  screw: boolean;
  thread?: ScrewThread | undefined;
  threadPivot?: (() => readonly number[]) | undefined;
  screwPhases?: import('./playback-runtime.js').PlaybackRuntimeRow['screwPhases'];
  magazine: PlaybackMagazinePlan | null;
  dynamic: boolean;
  driverOwned?: boolean;
  smart?: SmartObjectRuntimeRow | undefined;
}
interface ConsumerRenderPlan {
  timing: ConsumerTiming;
  registry: typeof MODEL_STATE.registry;
  registryRevision: number;
  memberRevision: number;
  context: StageContext;
  previewVariant: number | null;
  records: ConsumerRenderRecord[];
  dynamicRecords: ConsumerRenderRecord[];
  allMeshes: THREE.Mesh[];
  samplesTimeline: boolean;
  playedMs: number;
}

function finiteNumber(v: unknown, fallback = 0) {
  return (typeof v === 'number' && Number.isFinite(v)) ? v : fallback;
}

export function filterPlaybackCellPlan(raw: ConsumerCellPlan | null | undefined, cv: number, durFallback: number): ConsumerCellPlan | null | undefined {
  if (!raw || !raw.parts) return raw;
  const entries = Object.entries(raw.parts).filter(([k]) => {
    if (!activeBuild()) return true;
    const e = MODEL_STATE.registry.get(k);
    return !!(e && variantInBuild(k, cv) && inVar(e, cv));
  });
  const delay = finiteNumber(raw.delay, 0), dur = finiteNumber(raw.dur, durFallback);
  const parts = Object.fromEntries(entries.map(([key, part]) => [key, Object.assign({}, part)]));
  let span = dur;
  Object.values(parts).forEach(rec => { span = Math.max(span, slotPartEnd(rec, delay, dur)); });
  return Object.assign({}, raw, { span: Math.max(1, span), dur, delay, parts });
}

const consumerTimingCache = new WeakMap<NonNullable<typeof SEQUENCE_STATE.SEQ>, Map<string, ConsumerTimingCacheEntry>>();
const CONSUMER_TIMING_CACHE_LIMIT = 8;

export function consumerStepTiming(i: number): ConsumerTiming {
  const sequence = SEQUENCE_STATE.SEQ;
  if (!sequence) throw new Error('Consumer playback requires an active sequence.');
  const B = at(sequence.steps, i);
  const build = activeBuild();
  const seqRev = SEQUENCE_STATE.seqRev || 0;
  const variant = playbackVariant();
  const cacheKey = i + ':' + String(variant == null ? 'all' : variant);
  const bucket = consumerTimingCache.get(sequence) || new Map<string, ConsumerTimingCacheEntry>();
  const cached = bucket.get(cacheKey);
  if (cached
    && cached.value.B === B
    && cached.sequence === sequence
    && cached.index === i
    && cached.build === build
    && cached.registry === MODEL_STATE.registry
    && cached.registryRevision === narrationDuplicateRegistryRevision()
    && cached.seqRev === seqRev) {
    bucket.delete(cacheKey);
    bucket.set(cacheKey, cached);
    return cached.value;
  }
  const S0 = B.start || {}, S1 = B.finish || {};
  const authored = (B.motion && typeof B.motion === 'object') ? B.motion as { v?: number; cells?: ConsumerCells } : null;
  const cells: ConsumerCells = (authored && (authored.v === 1 || authored.v === 2) && authored.cells) || compilePlaybackStep(i).motion.cells;
  const first = cells[String(variant ?? Object.keys(cells)[0])] || Object.values(cells)[0];
  const dur = finiteNumber(first?.dur, (B.anim && B.anim.duration) || 600);
  const delay = finiteNumber(first?.delay, 0);
  const visS = new Set(S0.visible);
  const visF = new Set(S1.visible);
  const filtered = new Map<string, ConsumerCellPlan | null | undefined>();
  const cellPlan = (cv: number) => {
    const key = String(cv);
    if (!filtered.has(key)) filtered.set(key, filterPlaybackCellPlan(cells[key] || null, cv, dur));
    return filtered.get(key);
  };
  const partPlan = (cv: number, k: string) => {
    const c = cellPlan(cv);
    return c && c.parts ? c.parts[k] || null : null;
  };
  const active = variant != null ? cellPlan(variant) : null;
  let span = dur;
  if (active && active.span) span = active.span;
  else Object.keys(cells).forEach(k => {
    const c = cells[k];
    if (c && typeof c.span === 'number' && c.span > span) span = c.span;
  });
  const stag = active && typeof active.stag === 'number' ? active.stag : 0;
  const value: ConsumerTiming = {
B, S0, S1, dur, delay, visS, visF, cells, cellPlan, partPlan, stag, span: Math.max(1, span), kOf: (cv, k) => {
      const p = partPlan(cv, k);
      return p ? p.slot || 0 : 0;
    }
};
  bucket.delete(cacheKey);
  bucket.set(cacheKey, { sequence, index: i, build, registry: MODEL_STATE.registry, registryRevision: narrationDuplicateRegistryRevision(), seqRev, value });
  if (bucket.size > CONSUMER_TIMING_CACHE_LIMIT) bucket.delete(must(bucket.keys().next().value, 'oldest timing key'));
  consumerTimingCache.set(sequence, bucket);
  return value;
}

const _cEnR = new THREE.Vector3();
const consumerRenderPlanCache = new WeakMap<ConsumerTiming, Map<string, { registry: typeof MODEL_STATE.registry; registryRevision: number; plan: ConsumerRenderPlan }>>();
let consumerMeshIndexCache: { registry: typeof MODEL_STATE.registry; registryRevision: number; memberRevision: number; meshes: THREE.Mesh[] } | null = null;
let activeConsumerRenderPlan: ConsumerRenderPlan | null = null;
let activeConsumerFitPass: boolean | null = null;
let activeConsumerSceneEpoch = -1;

const stepContextCache = new WeakMap<ConsumerTiming, { variant: number | null; revision: number; value: StageContext }>();
function stepContext(T: ConsumerTiming, variant = playbackVariant()): StageContext {
  const cached = stepContextCache.get(T), revision = memberRevision();
  if (cached && cached.variant === variant && cached.revision === revision) return cached.value;
  const cells = buildOverrides(T.B.bCell);
  const value = stageContext(key => visIn(T.B, T.visF, key, variant ?? 0, cells) || visIn(T.B, T.visS, key, variant ?? 0, cells));
  stepContextCache.set(T, { variant, revision, value });
  return value;
}
export const showStepMembers = (i: number) => { showStageMembers(stepContext(consumerStepTiming(i))); };

function consumerRenderPlan(T: ConsumerTiming, timeline: TimelineRecord | null): ConsumerRenderPlan {
  const variant = playbackVariant();
  const cacheKey = String(variant == null ? 'all' : variant);
  const cachedByTiming = consumerRenderPlanCache.get(T);
  const cached = cachedByTiming && cachedByTiming.get(cacheKey);
  const registryRevision = narrationDuplicateRegistryRevision();
  if (cached && cached.registry === MODEL_STATE.registry && cached.registryRevision === registryRevision && cached.plan.memberRevision === memberRevision()) return cached.plan;
  const meshIndex = consumerMeshIndexCache;
  const records: ConsumerRenderRecord[] = [];
  const buildMeshIndex = !meshIndex || meshIndex.registry !== MODEL_STATE.registry || meshIndex.registryRevision !== registryRevision || meshIndex.memberRevision !== memberRevision();
  const allMeshes: THREE.Mesh[] = meshIndex && !buildMeshIndex ? meshIndex.meshes : [];
  const occurrenceOwners = new Map<string, string>();
  const cells = buildOverrides(T.B.bCell);
  const poses0 = buildOverrides(T.S0.pose);
  const poses1 = buildOverrides(T.S1.pose);
  const context = stepContext(T, variant);
  MODEL_STATE.registry.forEach((entry, key) => {
    if (!entry.meshes.length) return;
    entry.meshes.forEach(mesh => {
      if (buildMeshIndex && !partnerMesh(mesh)) allMeshes.push(mesh);
      if (!narrationDuplicateVisibleInStage(entry, timeline?.stageId)) return;
      if (variant != null && !inVar(entry, variant)) return;
      const cv = (mesh.userData.cellVi != null ? mesh.userData.cellVi : (variant != null ? variant : entry.vi)) as number;
      const smart = entry.smartObject;
      if (smart) {
        if (!inCell(mesh) || !visIn(T.B, T.visF, key, cv, cells) || !variantInBuild(key, cv)) return;
        const instance = smart.instances.get(cv);
        if (!instance) return;
        const seat = mesh.userData.seat as THREE.Vector3;
        const window = resolveSmartObjectWindow(SEQUENCE_STATE.SEQ, timeline?.stageId ?? null, timeline?.segment.stepKey ?? null, smart);
        const primary = instance.meshes[0] === mesh;
        const part = T.partPlan(cv, key);
        const start = part && typeof part.start === 'number' ? part.start : T.delay;
        const duration = finiteNumber(part && part.duration, T.dur);
        records.push({ entry, key, mesh, cv, seat, p0: [0, 0, 0], p1: [0, 0, 0], dx: 0, dy: 0, dz: 0, dist: 0, part, start, duration, stagger: 0, slotOffset: 0, scheduled: false, rotates: false, screw: false, magazine: null, dynamic: primary && (window.start !== window.end || !!instance.followsCarriers?.()), driverOwned: !primary, smart: primary ? { instance, startState: window.start, endState: window.end, start, duration } : undefined });
        return;
      }
      if (!meshInBuild(key, mesh) || context.replaced.has(key) || !inCell(mesh) || !visIn(T.B, T.visF, key, cv, cells) || !claimOccurrenceSlot(occurrenceOwners, key, cv)) return;
      const seat = (context.seated && mesh.userData.placedSeat || mesh.userData.seat) as THREE.Vector3;
      const p0 = effPose(T.S0, key, cv, poses0);
      const p1 = effPose(T.S1, key, cv, poses1);
      const dx = p1[0] - p0[0];
      const dy = p1[1] - p0[1];
      const dz = p1[2] - p0[2];
      const dist = Math.hypot(dx, dy, dz);
      const part = T.partPlan(cv, key);
      const start = part && typeof part.start === 'number' ? part.start : T.delay;
      const duration = finiteNumber(part && part.duration, T.dur);
      const stagger = finiteNumber(part && part.stagger, T.stag);
      const tracks = playbackTimelineTracks(timeline, key, cv);
      const scheduled = playbackUsesTimelineTranslation(tracks, T.dur);
      const rotates = tracks.some(track => track.channel === 'rotation');
      const screw = (part?.screw === true || tracks.some(track => track.behaviors?.screwIn === true)) && dist > 1e-3;
      const magazine = part && part.spreadGroup && finiteNumber(part.spread, 0) > 0 && dist > 1e-3 ? {
        groupStart: finiteNumber(part.spreadStart, T.delay),
        ...(part.feed !== undefined ? { feed: part.feed } : {}),
        order: finiteNumber(part.spreadOrder, 0),
        gap: finiteNumber(part.spread, 0),
        stagedOffset: finiteNumber(part.spreadOffset, finiteNumber(part.spreadOrder, 0) * finiteNumber(part.spread, 0)),
      } : null;
      const translations = tracks.filter(t => t.channel === 'translation');
      const threaded = translations.find(t => t.behaviors?.thread), pivoted = threaded?.pivotFrame ? threaded : undefined;
      const timeOrigin = start - Math.min(...translations.map(t => t.startMs));
      const screwPhases = scheduled ? translations.filter(t => t.behaviors?.screwIn === true).map(t => ({ startMs: timeOrigin + t.startMs, durationMs: trackRunMs(t), from: t.from as Vector3Tuple, to: t.to as Vector3Tuple, thread: t.behaviors?.thread })) : undefined;
      records.push({ entry, key, mesh, cv, seat, p0, p1, dx, dy, dz, dist, part, start, duration, stagger, slotOffset: playbackSlotOffset(part), scheduled, rotates, screw, thread: threaded?.behaviors?.thread, threadPivot: pivoted && (() => trackPivot(pivoted)), screwPhases, magazine, dynamic: dist > 1e-3 || scheduled || rotates });
    });
  });
  if (buildMeshIndex) consumerMeshIndexCache = { registry: MODEL_STATE.registry, registryRevision, memberRevision: memberRevision(), meshes: allMeshes };
  const ordered = [...records.filter(record => !record.smart), ...records.filter(record => !!record.smart)];
  records.length = 0;
  records.push(...ordered);
  const plan: ConsumerRenderPlan = { timing: T, registry: MODEL_STATE.registry, registryRevision, memberRevision: memberRevision(), context, previewVariant: variant, records, dynamicRecords: records.filter(record => record.dynamic), allMeshes, samplesTimeline: records.some(record => record.scheduled || record.rotates), playedMs: timeline ? playedDurationMs(timeline) : T.dur };
  const bucket = cachedByTiming || new Map<string, { registry: typeof MODEL_STATE.registry; registryRevision: number; plan: ConsumerRenderPlan }>();
  bucket.set(cacheKey, { registry: MODEL_STATE.registry, registryRevision, plan });
  if (!cachedByTiming) consumerRenderPlanCache.set(T, bucket);
  return plan;
}

function activateConsumerRenderPlan(plan: ConsumerRenderPlan) {
  if (activeConsumerRenderPlan && (activeConsumerRenderPlan.registry !== plan.registry || activeConsumerRenderPlan.registryRevision !== plan.registryRevision)) activeConsumerRenderPlan = null;
  if (activeConsumerRenderPlan) activeConsumerRenderPlan.records.forEach(record => { record.mesh.visible = false; });
  else plan.allMeshes.forEach(mesh => { mesh.visible = false; });
  plan.records.forEach(record => {
    record.mesh.visible = true;
    meshOpacity(record.mesh, 1);
  });
  showStageMembers(plan.context);
  activeConsumerRenderPlan = plan;
  activeConsumerFitPass = !!ST.fitPass;
  activeConsumerSceneEpoch = sceneEpoch();
}

type TimelineAt = (slotOffset?: number) => ReturnType<typeof playbackFrameState>;
function applyConsumerRenderRecord(record: ConsumerRenderRecord, tt: number, timelineAt: TimelineAt, entranceDistance: number, entranceRight: THREE.Vector3) {
  if (record.smart) {
    applySmartObjectRuntimeRow(record.smart, tt, { entranceDistance, entranceRight });
    return;
  }
  if (record.driverOwned) return;
  const state = record.scheduled || record.rotates ? timelineAt(record.slotOffset) : timelineAt();
  applyPlaybackRuntimeRow(record, { tt, ...state, entranceDistance, entranceRight, unison: PLAYER_STATE.unison });
}

function entranceDisplacement(): number {
  ST.camera.updateMatrixWorld();
  const ce = ST.camera.matrixWorld.elements;
  _cEnR.set(ce[0], ce[1], ce[2]).normalize();
  const fov = ST.camera instanceof THREE.PerspectiveCamera ? ST.camera.fov : 35;
  const canvas = must(ST.canvas, 'canvas');
  return ST.camera.position.distanceTo(ST.controls.target) * Math.tan(THREE.MathUtils.degToRad((fov || 35) * 0.5)) * Math.max(2.5, (canvas.clientWidth / Math.max(1, canvas.clientHeight))) * 3;
}

export function applyConsumerState(i: number, prog: number): ConsumerRenderPlan | undefined {
  if (SURFACES_STATE.configOn) {
    activeConsumerRenderPlan = null;
    applyCanonicalConfigureState();
    return;
  }
  if (SURFACES_STATE.introScene) {
    activeConsumerRenderPlan = null;
    return;
  }
  restoreGuideBaseline();
  syncStageMembers();
  if (!SEQUENCE_STATE.SEQ || !Array.isArray(SEQUENCE_STATE.SEQ.steps) || !SEQUENCE_STATE.SEQ.steps[i]) {
    activeConsumerRenderPlan = null;
    applyBuildVisibility();
    return;
  }
  const T = consumerStepTiming(i), tt = clamp(prog, 0, 1) * T.span;
  const sequence = SEQUENCE_STATE.SEQ;
  if (!sequence) return;
  const timeline = timelineRecord(sequence, i);
  const plan = consumerRenderPlan(T, timeline);
  const entry = playbackFrameState(T.S0);
  const timelineAt: TimelineAt = plan.samplesTimeline ? playbackTimelineFrame(tt, plan.playedMs, time => playbackFrameState(sampleTimelineState(sequence, i, time))) : () => entry;
  const variant = playbackVariant();
  const entrance = !ST.fitPass && variant != null && !!T.cellPlan(variant)?.entrance;
  const entD = entrance ? entranceDisplacement() : 0;
  if (activeConsumerRenderPlan && activeConsumerSceneEpoch !== sceneEpoch()) activeConsumerRenderPlan = null;
  const activate = activeConsumerRenderPlan !== plan || activeConsumerFitPass !== !!ST.fitPass;
  if (activate) activateConsumerRenderPlan(plan);
  (activate || entrance ? plan.records : plan.dynamicRecords).forEach(record => applyConsumerRenderRecord(record, tt, timelineAt, entrance && T.cellPlan(record.cv)?.entrance ? entD : 0, _cEnR));
  return plan;
}

export function applyConsumerMotionJobs(i: number, jobs: ConsumerMotionJob[] | null | undefined) {
  if (SURFACES_STATE.configOn) {
    applyCanonicalConfigureState();
    return;
  }
  restoreGuideBaseline();
  syncStageMembers();
  if (!jobs || !jobs.length) return;
  const T = consumerStepTiming(i), sequence = SEQUENCE_STATE.SEQ;
  if (!sequence) return;
  const variant = playbackVariant();
  const timeline = timelineRecord(sequence, i);
  const plan = consumerRenderPlan(T, timeline);
  const activeCell = variant != null ? T.cellPlan(variant) : null;
  const entD = !ST.fitPass && activeCell?.entrance ? entranceDisplacement() : 0;
  const replayed = new Map<ConsumerRenderRecord, { tt: number; timelineAt: TimelineAt }>();
  jobs.forEach(job => {
    if (job.step != null && job.step !== i) return;
    const keys = new Set(job.keys || []);
    const win = job.win || [0, T.dur];
    const local = clamp(Number(job.q) || 0, 0, 1);
    const tt = win[0] + local * (win[1] - win[0] || T.dur);
    const timelineAt = playbackTimelineFrame(tt, plan.playedMs, time => playbackFrameState(sampleTimelineState(sequence, i, time)));
    plan.records.forEach(record => {
      if (keys.has(record.key) && record.mesh.visible) {
        applyConsumerRenderRecord(record, tt, timelineAt, entD, _cEnR);
        replayed.set(record, { tt, timelineAt });
      }
    });
  });
  const stepTime = clamp(Number(CURSOR_STATE.t) || 0, 0, 1) * T.span;
  const held = playbackFrameState(T.S0);
  plan.records.forEach(record => {
    if (!record.smart || !record.mesh.visible || !record.smart.instance.followsCarriers?.()) return;
    const own = replayed.get(record);
    if (own) applyConsumerRenderRecord(record, own.tt, own.timelineAt, entD, _cEnR);
    else applyConsumerRenderRecord(record, stepTime, () => held, entD, _cEnR);
  });
}
