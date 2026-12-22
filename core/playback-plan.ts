import { ST } from './state.js';
import { MATRIX_STATE } from './state-matrix.js';
import { SEQUENCE_STATE } from './state-sequence.js';
import { MODEL_STATE } from './state-model.js';
import { at } from './checked.js';
import { playbackParticipantLeaders, playbackParticipantSlots } from './playback-ordering.js';
import { ancestorsOf, effPose, functionalParticipantKey, movingParts } from './instance.js';
import { magazineQueuePlan, safeMagazineStagger } from './magazine-motion.js';
import { partMotionExtent, slotPartEnd, staggerSlotOffsets, trackRunMs, unionExtent, type SlotExtent } from './stagger-slots.js';
import { activeBuild, logicalBuildPaths, playbackVariant, variantInBuild } from './sequence.js';
import { stepHasResolvedFaceHighlights } from './scoped-operations.js';
import { sequenceSmartObjects, smartObjectTarget, smartStepStateTiming, timelineRecord, timelineRecordTracks, timelineTrackBehavior } from './stage-timeline.js';
import type { TimelineRecord, TimelineState, TimelineStep, TimelineTrack, TrackBehaviors } from './stage-timeline.js';
import { activeBuildOverrideTarget, buildOverrides, inVar } from './util.js';
import { playbackAutoOrder, playbackPartMotionBox, type PlaybackOrderingStep } from './playback-runtime.js';

export interface PlaybackTransformBundle {
  target: string;
  startMs: number;
  durationMs: number;
  tracks: TimelineTrack[];
  behaviors: TrackBehaviors;
  set?: string | undefined;
  xf?: string | undefined;
  targets?: string[];
  groups?: string[]
}
export interface PlaybackPartPlan {
  slot: number;
  start: number;
  duration: number;
  stagger: number;
  feed?: number;
  screw?: boolean;
  offset?: number;
  begin?: number;
  end?: number;
  spreadGroup?: string;
  spread?: number;
  spreadBase?: number;
  spreadStart?: number;
  spreadOrder?: number;
  spreadOffset?: number;
  spreadMin?: number;
  spreadMax?: number
}
export interface PlaybackCellPlan {
  span: number;
  dur: number;
  stag: number;
  delay: number;
  entrance: boolean;
  transformOwned: true;
  parts: Record<string, PlaybackPartPlan>
}
export interface PlaybackMotionPlan { v: 2; cells: Record<string, PlaybackCellPlan> }
export interface CompiledPlaybackStep {
  motion: PlaybackMotionPlan;
  slots: Map<number, Map<string, number>>;
  bundles: PlaybackTransformBundle[]
}

interface MagazineCellPlan {
  base: number;
  gap: number;
  orderBySlot: Map<number, number>;
  offsetBySlot: Map<number, number>;
  intervalBySlot: Map<number, { min: number; max: number }>
}
type MagazinePlans = Map<string, Map<number, MagazineCellPlan>>;
interface PlaybackPlanCacheEntry {
  sequence: typeof SEQUENCE_STATE.SEQ;
  revision: number;
  registry: typeof MODEL_STATE.registry;
  matrix: typeof MATRIX_STATE.MAT;
  build: ReturnType<typeof activeBuild>;
  previewVariant: number | null;
  variants: typeof MODEL_STATE.variants;
  paths: typeof ST._logicalBuildPaths;
  compiled: CompiledPlaybackStep;
}

const compiledPlaybackCache = new WeakMap<TimelineStep, PlaybackPlanCacheEntry>();
const baseKey = (target: string | undefined) => at(String(target || '').split('#'), 0);
const isMagazineBundle = (b: TrackBehaviors | undefined) => b?.magazine === true || Number(b?.spreadMm) > 0;
const bundlePlanId = (bundle: PlaybackTransformBundle) => bundle.xf ? ('xf|' + bundle.xf) : ('set|' + bundle.set);

export function transformBundles(tracks: TimelineTrack[]): PlaybackTransformBundle[] {
  const bundles = new Map<string, PlaybackTransformBundle>();
  for (const track of tracks) {
    const poolKey = track.xf ? ('xf|' + track.xf) : track.set ? ('set|' + track.set) : track.target;
    const key = [poolKey, +track.startMs || 0, +track.durationMs || 1].join('|');
    const bundle = bundles.get(key) || { target: track.target, startMs: +track.startMs || 0, durationMs: +track.durationMs || 1, tracks: [], behaviors: {}, set: track.set, xf: track.xf, targets: [], groups: [] };
    bundle.tracks.push(track);
    if (bundle.targets && !bundle.targets.includes(track.target)) bundle.targets.push(track.target);
    if (track.set && bundle.groups && !bundle.groups.includes(track.set)) bundle.groups.push(track.set);
    Object.assign(bundle.behaviors, track.behaviors || {});
    bundles.set(key, bundle);
  }
  bundles.forEach(bundle => {
    const riding = new Set(bundle.tracks.flatMap(t => t.slotSet && t.set && t.slotSet !== t.set && bundle.groups?.includes(t.slotSet) ? [t.set] : []));
    if (riding.size && bundle.groups) bundle.groups = bundle.groups.filter(g => !riding.has(g));
  });
  return [...bundles.values()].sort((a, b) => a.startMs - b.startMs || a.target.localeCompare(b.target));
}

export const trackSlotGroup = (bundle: Pick<PlaybackTransformBundle, 'groups'>, track: Pick<TimelineTrack, 'set' | 'slotSet'>): string | undefined =>
  track.slotSet && bundle.groups?.includes(track.slotSet) ? track.slotSet : track.set;

export function bundleParticipantOrder(bundle: PlaybackTransformBundle, members: readonly string[]): readonly string[] {
  if (!bundle.behaviors.manualOrder) return [];
  const present = new Set(members), orders = new Map<string, { order: string[]; named: number; first: number }>();
  for (const track of bundle.tracks) {
    const order = track.behaviors?.participantOrder;
    if (!Array.isArray(order) || !present.has(baseKey(track.target))) continue;
    const id = JSON.stringify(order);
    if (!orders.has(id)) orders.set(id, { order, named: order.filter(k => present.has(baseKey(k))).length, first: orders.size });
  }
  if (!orders.size) return Array.isArray(bundle.behaviors.participantOrder) ? bundle.behaviors.participantOrder : [];
  const merged: string[] = [], seen = new Set<string>();
  [...orders.values()].sort((a, b) => b.named - a.named || a.first - b.first).forEach(r => r.order.forEach(k => {
    if (!seen.has(k)) {
      seen.add(k);
      merged.push(k);
    }
  }));
  return merged;
}

function stepSequence() {
  if (!SEQUENCE_STATE.SEQ) throw new Error('Playback planning requires an active sequence.');
  return SEQUENCE_STATE.SEQ;
}

export function playbackTimelineTracks(record: TimelineRecord | null, key: string, cv: number): TimelineTrack[] {
  if (!record) return [];
  const targets = new Set([key, key + '#' + cv, ...ancestorsOf(key)]);
  const tracks = timelineRecordTracks(record);
  const scoped = activeBuildOverrideTarget(key, tracks.map(t => t.target));
  if (scoped) targets.add(scoped);
  return tracks.filter(t => targets.has(t.target));
}

export function playbackTransformBundles(step: TimelineStep): PlaybackTransformBundle[] {
  const sequence = stepSequence();
  const record = timelineRecord(sequence, sequence.steps.indexOf(step));
  const bundles = transformBundles(timelineRecordTracks(record));
  if (!bundles.length) {
    const duration = Math.max(1, Number(step.anim?.duration) || 600);
    const stagger = Math.max(0, Number(step.anim?.stagger) || 0);
    new Set(step.staggerIn || []).forEach(target => {
      const spread = Math.max(0, Number(sequence.groups.find(g => g.id === target)?.spread) || 0);
      bundles.push({ target, startMs: 0, durationMs: duration, tracks: [], behaviors: { magazine: spread > 0, staggerMs: stagger, spreadMm: spread } });
    });
  }
  return bundles.sort((a, b) => a.startMs - b.startMs || a.target.localeCompare(b.target));
}

const transformMembers = (target: string, movers: Set<string>) => {
  const base = baseKey(target);
  return MODEL_STATE.registry.has(base) ? (movers.has(base) ? [base] : []) : [...movers].filter(key => ancestorsOf(key).includes(base));
};

function bundleMembers(bundle: PlaybackTransformBundle, movers: Set<string>): string[] {
  if ((bundle.set || bundle.xf) && bundle.targets?.length) {
    const out: string[] = [];
    for (const target of bundle.targets) {
      const base = baseKey(target);
      if (base && movers.has(base) && !out.includes(base)) out.push(base);
    }
    return out;
  }
  return transformMembers(bundle.target, movers);
}

export function playbackBuildSlots(step: TimelineStep, bundles: PlaybackTransformBundle[] = playbackTransformBundles(step)): Map<number, Map<string, number>> {
  const moversArr = movingParts(step);
  const movers = new Set(moversArr);
  const activeVariant = playbackVariant();
  const cells: number[] = activeVariant != null ? [activeVariant] : MODEL_STATE.variants.flatMap(v => v != null ? [v.vi] : []);
  const slotByCell = new Map<number, Map<string, number>>();
  for (const vi of cells) {
    const slot = new Map<string, number>();
    slotByCell.set(vi, slot);
    for (const path of logicalBuildPaths(vi) || [null]) {
      const local = new Map<string, number>();
      const here = (key: string) => {
        const entry = MODEL_STATE.registry.get(key);
        if (!(entry && inVar(entry, vi) && variantInBuild(key, vi))) return false;
        if (!path?.spec) return true;
        return path.spec.exclude ? !path.spec.exclude.has(key) : (!path.spec.keep || path.spec.keep.has(key));
      };
      const moversHere = new Set(moversArr.filter(here));
      moversHere.forEach(key => local.set(key, 0));
      for (const bundle of bundles) {
        const members = bundleMembers(bundle, movers).filter(here);
        if (!members.length) continue;
        const groupOf = new Map<string, string>();
        const groups = bundle.xf && bundle.groups && bundle.groups.length > 1 ? bundle.groups : [];
        if (groups.length) for (const track of bundle.tracks) {
          const base = baseKey(track.target);
          const group = trackSlotGroup(bundle, track);
          if (base && group && (!groupOf.has(base) || group !== track.set)) groupOf.set(base, group);
        }
        const participants = members.map(id => ({ id, representative: functionalParticipantKey((bundle.set || bundle.xf) ? id : bundle.target, id), group: groupOf.get(id) || '' }));
        const spatial = playbackAutoOrder(step as PlaybackOrderingStep, playbackParticipantLeaders(participants), moversHere, isMagazineBundle(bundle.behaviors), vi);
        playbackParticipantSlots(participants, spatial, { groups, participantOrder: bundleParticipantOrder(bundle, members) }).slots.forEach((s, k) => local.set(k, s));
      }
      local.forEach((value, key) => slot.set(key, Math.max(slot.get(key) ?? -1, value)));
    }
  }
  return slotByCell;
}

function buildMagazinePlans(step: TimelineStep, S0: Partial<TimelineState>, S1: Partial<TimelineState>, poses0: ReturnType<typeof buildOverrides>, poses1: ReturnType<typeof buildOverrides>, slots: Map<number, Map<string, number>>, bundles: PlaybackTransformBundle[]): MagazinePlans {
  const sequence = stepSequence();
  const index = sequence.steps.indexOf(step);
  const selected = new Set(step.staggerIn || []);
  const groups: { id: string; spread: number; members?: Set<string> }[] = [];
  for (const bundle of bundles) {
    if (!isMagazineBundle(bundle.behaviors)) continue;
    if ((bundle.set || bundle.xf) && bundle.targets?.length) {
      const spread = Number(bundle.behaviors.spreadMm) || 0;
      if (spread > 0) groups.push({ id: bundlePlanId(bundle), spread, members: new Set(bundle.targets.map(baseKey)) });
    }
    else selected.add(baseKey(bundle.target));
  }
  for (const group of sequence.groups) {
    if (!selected.has(group.id)) continue;
    const behavior = timelineTrackBehavior(sequence, index, [group.id]);
    const spread = behavior.spreadMm != null ? +behavior.spreadMm : Number(group.spread) || 0;
    if (spread > 0) groups.push({ id: group.id, spread });
  }
  const plans: MagazinePlans = new Map();
  for (const group of groups) {
    slots.forEach((cellSlots, cv) => {
      const bySlot = new Map<number, string[]>();
      cellSlots.forEach((slot, key) => {
        if (!(group.members ? group.members.has(key) : ancestorsOf(key).includes(group.id))) return;
        const p0 = effPose(S0, key, cv, poses0), p1 = effPose(S1, key, cv, poses1);
        if (Math.hypot(p1[0] - p0[0], p1[1] - p0[1], p1[2] - p0[2]) > 1e-3) {
          const list = bySlot.get(slot) || [];
          list.push(key);
          bySlot.set(slot, list);
        }
      });
      const rows = [...bySlot].sort((a, b) => a[0] - b[0]).map(([slot, keys]) => ({ slot, keys }));
      const queue = magazineQueuePlan(rows.map(row => {
        const p0 = effPose(S0, at(row.keys, 0), cv, poses0);
        const p1 = effPose(S1, at(row.keys, 0), cv, poses1);
        const boxes = row.keys.flatMap(key => {
          const box = playbackPartMotionBox(key, S0, cv, poses0);
          return box ? [[box.min.toArray(), box.max.toArray()] as const] : [];
        });
        return { travel: p1.map((v, i) => v - at(p0, i)), boxes };
      }), group.spread);
      if (!queue) return;
      const orderBySlot = new Map<number, number>();
      const offsetBySlot = new Map<number, number>();
      const intervalBySlot = new Map<number, { min: number; max: number }>();
      rows.forEach((row, order) => {
        orderBySlot.set(row.slot, order);
        offsetBySlot.set(row.slot, at(queue, order).offset);
        intervalBySlot.set(row.slot, at(queue, order));
      });
      let gp = plans.get(group.id);
      if (!gp) {
        gp = new Map();
        plans.set(group.id, gp);
      }
      gp.set(cv, { base: at(rows, 0).slot, gap: group.spread, orderBySlot, offsetBySlot, intervalBySlot });
    });
  }
  return plans;
}

export function compilePlaybackStep(index: number): CompiledPlaybackStep {
  const sequence = stepSequence();
  const step = sequence.steps[index];
  const build = activeBuild();
  const activeVariant = playbackVariant();
  if (!step) throw new Error('Playback step ' + index + ' does not exist.');
  const cached = compiledPlaybackCache.get(step);
  if (cached && cached.sequence === sequence && cached.revision === (SEQUENCE_STATE.seqRev || 0) && cached.registry === MODEL_STATE.registry && cached.matrix === MATRIX_STATE.MAT && cached.build === build && cached.previewVariant === activeVariant && cached.variants === MODEL_STATE.variants && cached.paths === ST._logicalBuildPaths) return cached.compiled;
  const S0 = step.start || { visible: [], pose: {} };
  const S1 = step.finish || { visible: [], pose: {} };
  const poses0 = buildOverrides(S0.pose);
  const poses1 = buildOverrides(S1.pose);
  const dur = step.anim?.duration || 600;
  const record = timelineRecord(sequence, index);
  const bundles = playbackTransformBundles(step);
  const slots = playbackBuildSlots(step, bundles);
  const movers = movingParts(step);
  const moverSet = new Set(movers);
  const magazinePlans = buildMagazinePlans(step, S0, S1, poses0, poses1, slots, bundles);
  const queueOf = (key: string, slot: number, cv: number) => {
    let group = ancestorsOf(key).find(id => magazinePlans.has(id));
    if (!group) {
      const owner = bundles.find(i => (i.set || i.xf) && i.targets && isMagazineBundle(i.behaviors) && i.targets.some(t => baseKey(t) === key));
      if (owner) {
        const planId = bundlePlanId(owner);
        if (magazinePlans.has(planId)) group = planId;
      }
    }
    const plan = group ? magazinePlans.get(group)?.get(cv) : undefined;
    const order = plan?.orderBySlot.get(slot), interval = plan?.intervalBySlot.get(slot), offset = plan?.offsetBySlot.get(slot);
    return group && plan && order != null && interval && offset != null ? { group, plan, order, interval, offset } : null;
  };
  const motionFor = (key: string, slot: number, cv: number) => {
    const tracks = playbackTimelineTracks(record, key, cv);
    const owned = new Set(tracks);
    const trans = new Set(tracks.filter(t => t.channel === 'translation'));
    const bundle = bundles.find(i => i.tracks.some(t => trans.has(t))) || bundles.find(i => i.tracks.some(t => owned.has(t))) || (!record ? bundles.find(i => transformMembers(i.target, new Set([key])).includes(key)) : null) || null;
    const duration = bundle?.durationMs || dur, stagger = safeMagazineStagger(duration, Math.max(0, Number(bundle?.behaviors.staggerMs) || 0), isMagazineBundle(bundle?.behaviors));
    const queue = stagger > 0 ? queueOf(key, slot, cv) : null, behind = queue ? queue.offset - queue.order * queue.plan.gap : 0;
    const run = Math.max(duration, ...[...trans].filter(t => t.behaviors?.thread).map(t => trackRunMs(t, behind)));
    return { bundle, queue, start: bundle?.startMs || 0, duration, run, stagger };
  };
  const timelineTargets = timelineRecordTracks(record).map(t => t.target);
  const isScrew = (key: string, cv: number) => {
    const targets = [key, key + '#' + cv, ...ancestorsOf(key)];
    const scoped = activeBuildOverrideTarget(key, timelineTargets);
    if (scoped) targets.push(scoped);
    return timelineTrackBehavior(sequence, index, targets).screwIn === true;
  };
  const cells: Record<string, PlaybackCellPlan> = {};
  const stag = Math.max(0, ...bundles.map(b => safeMagazineStagger(b.durationMs, Math.max(0, Number(b.behaviors.staggerMs) || 0), isMagazineBundle(b.behaviors))));
  slots.forEach((cellSlots, cv) => {
    const parts: Record<string, PlaybackPartPlan> = {};
    const visibleStart = new Set(S0.visible || []);
    const visibleFinish = new Set(S1.visible || []);
    let span = dur;
    const pools = new Map<PlaybackTransformBundle | null, { extents: Map<number, SlotExtent>; count: number }>();
    const extentOf = new Map<string, SlotExtent>();
    cellSlots.forEach((slot, key) => {
      if (!MODEL_STATE.registry.get(key) || !moverSet.has(key)) return;
      const timing = motionFor(key, slot, cv);
      const extent = partMotionExtent(playbackTimelineTracks(record, key, cv), timing.start, timing.run);
      const pool = pools.get(timing.bundle) || { extents: new Map<number, SlotExtent>(), count: 0 };
      pool.extents.set(slot, unionExtent(pool.extents.get(slot), extent));
      pool.count = Math.max(pool.count, slot + 1);
      pools.set(timing.bundle, pool);
      extentOf.set(key, extent);
    });
    const offsetsOf = new Map<PlaybackTransformBundle | null, number[]>();
    const slotOffset = (timing: ReturnType<typeof motionFor>, slot: number) => {
      let offsets = offsetsOf.get(timing.bundle);
      if (!offsets) {
        const pool = pools.get(timing.bundle);
        offsets = staggerSlotOffsets(pool?.extents || new Map(), pool?.count || 0, timing.start, timing.duration, timing.stagger);
        offsetsOf.set(timing.bundle, offsets);
      }
      return offsets[slot] ?? slot * timing.stagger;
    };
    cellSlots.forEach((slot, key) => {
      const entry = MODEL_STATE.registry.get(key);
      if (!entry || !moverSet.has(key)) return;
      const timing = motionFor(key, slot, cv);
      const offset = slotOffset(timing, slot);
      const start = timing.start + offset;
      const p0 = effPose(S0, key, cv, poses0);
      const p1 = effPose(S1, key, cv, poses1);
      const dist = Math.hypot(p1[0] - p0[0], p1[1] - p0[1], p1[2] - p0[2]);
      const part: PlaybackPartPlan = { slot, start, duration: timing.run, stagger: timing.stagger };
      if (offset !== slot * timing.stagger) part.offset = offset;
      const extent = extentOf.get(key);
      if (extent && offset + extent.lo < start) part.begin = offset + extent.lo;
      if (extent && offset + extent.hi > start + timing.run) part.end = offset + extent.hi;
      if (isScrew(key, cv) && dist > 1e-3) part.screw = true;
      if (timing.queue && dist > 1e-3) {
        const { group, plan, order, interval, offset: behind } = timing.queue;
        part.spreadGroup = group;
        part.feed = timing.duration;
        part.spread = plan.gap;
        part.spreadBase = plan.base;
        part.spreadStart = timing.start + slotOffset(timing, plan.base);
        part.spreadOrder = order;
        part.spreadOffset = behind;
        part.spreadMin = interval.min;
        part.spreadMax = interval.max;
      }
      parts[key] = part;
      if (entry.meshes.length && (visibleStart.has(key) || visibleFinish.has(key))) span = Math.max(span, slotPartEnd(part, start, timing.run));
    });
    if (record) for (const item of sequenceSmartObjects(sequence)) {
      if (item.stageId !== record.stageId) continue;
      const timing = smartStepStateTiming(item.record.stepStates?.[record.segment.stepKey]);
      if (!timing || !(timing.durationMs > 0)) continue;
      parts[smartObjectTarget(item.record)] = { slot: 0, start: timing.startMs, duration: timing.durationMs, stagger: 0 };
      span = Math.max(span, timing.startMs + timing.durationMs);
    }
    const inCell = (key: string) => {
      const entry = MODEL_STATE.registry.get(key);
      return !!entry && inVar(entry, cv);
    };
    const entrance = index === 0 && !stepHasResolvedFaceHighlights(step, build) && !movers.some(inCell) && (step.finish?.visible || []).some(inCell);
    cells[String(cv)] = { span: Math.max(1, span), dur, stag, delay: 0, entrance, transformOwned: true, parts };
  });
  const compiled: CompiledPlaybackStep = { motion: { v: 2, cells }, slots, bundles };
  compiledPlaybackCache.set(step, { sequence, revision: SEQUENCE_STATE.seqRev || 0, registry: MODEL_STATE.registry, matrix: MATRIX_STATE.MAT, build, previewVariant: activeVariant, variants: MODEL_STATE.variants, paths: ST._logicalBuildPaths, compiled });
  return compiled;
}
