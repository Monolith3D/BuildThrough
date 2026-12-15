import { isCheckedSample, type Seat } from './project.ts';
import { numAt } from '../checked.ts';
import type { CopyContext } from './copy.ts';
import { groupMemberIndex, sampleTimelineRecordState, sampleTimelineState, visitTimelineStages, type TimelineRecord, type TimelineSequence, type TimelineState, type TimelineStep } from '../../core/stage-timeline.js';
import type { GraphModel, SampleModel } from './resolve.ts';
import type { Box, Vec3 } from './vec.ts';
import { boxCorners, builderCamera, clearZoom, partCorners, pointInGrown, type CameraFit } from './framing.ts';
import { parseContextTarget } from '../../core/project-plugins.js';
import { chainCameraIndex } from '../../core/step-chain.js';
import { qmul, qrotate, type Quat } from '../../core/gizmo-views.ts';
import type { CameraView } from '../../core/view-link.js';
import { into } from './util.ts';
import '../builder_contexts.ts';
const { resolveStepFocus, resolveStepViewDetails, resolveCoverView, resolveCoverFocus } = await import('../../core/view-link.js');

type Json = Record<string, unknown>;
export interface CameraInside {
  step: string;
  stage: string;
  sample: string;
  part: string;
  moment: number;
  zoom: number;
  clearZoom: number
}
export type { CameraView };
export type CameraPlayback = Pick<CopyContext, 'playbackSamples' | 'playbackSteps'>;

const keyOf = (s: TimelineStep): string => String(s.key ?? s.id ?? s._k ?? '');
const bare = (s: string): string => s.replace(/^occ\|/, '');

function ancestorsOf(seq: TimelineSequence, part: string, parents = new Map((seq.groups ?? []).map(g => [g.id, g.parent]))): string[] {
  const ancestors: string[] = [], seen = new Set<string>();
  for (let at: string | null | undefined = seq.roleGroup?.[part]; at && !seen.has(at); at = parents.get(at)) {
    seen.add(at);
    ancestors.push(at);
  }
  return ancestors;
}

export function playbackCorners(seq: TimelineSequence, state: TimelineState, part: string, corners: Vec3[], seat: Vec3, ancestors = ancestorsOf(seq, part)): Vec3[] {
  const offset = [part, ...ancestors].reduce<Vec3>((o, k) => o.map((v, i) => v + (state.pose[k]?.[i] ?? 0)) as Vec3, [0, 0, 0]);
  let center = [...seat] as Vec3, orientation: Quat = [0, 0, 0, 1];
  for (const key of [...ancestors].reverse().concat(part)) {
    const raw = state.rotation[key];
    if (!raw || raw.length !== 4) continue;
    const length = Math.hypot(...raw) || 1;
    const q = raw.map(v => v / length) as Quat;
    const pivot = state.rotationPivot[key] ?? [0, 0, 0];
    center = qrotate(q, center.map((v, i) => v - numAt(pivot, i)) as Vec3).map((v, i) => v + numAt(pivot, i)) as Vec3;
    orientation = qmul(orientation, q);
  }
  return corners.map(p => qrotate(orientation, p.map((v, i) => v - numAt(seat, i)) as Vec3).map((v, i) => v + numAt(center, i) + numAt(offset, i)) as Vec3);
}

export const viewRotation = (view: CameraView): number[] => view.f ? qmul([numAt(view.r, 0), numAt(view.r, 1), numAt(view.r, 2), numAt(view.r, 3)], [0, 1, 0, 0]) : view.r;

export function effectiveView(steps: readonly TimelineStep[], index: number, variant = '0'): CameraView | null {
  const v = resolveStepViewDetails(steps as TimelineStep[], index, variant)?.view;
  if (v) return Array.isArray(v) ? { r: v } : v;
  if (index < 0) return null;
  const stage = steps[index]?.stageId;
  for (let i = 0; i <= index; i++) {
    const s = steps[i];
    if (s && s.stageId === stage && (s.orientationLink || s.views?.[variant])) return null;
  }
  return { r: [0, 0, 0, 1], f: 0, z: 1 };
}

const EMPTY_STATE: TimelineState = { visible: [], pose: {}, rotation: {}, rotationPivot: {} };
const CAM_CACHE_CAP = 64;
const overlayMap = (base: Record<string, number[]>, delta: Record<string, number[]>): Record<string, number[]> =>
  Object.keys(delta).length ? Object.create(base, Object.getOwnPropertyDescriptors(delta)) as Record<string, number[]> : base;
function isNoMove(state: TimelineState, chain: readonly string[]): boolean {
  for (let i = 0; i < chain.length; i++) {
    const k = chain[i] as string, p = state.pose[k];
    if ((p !== undefined && (p.length !== 3 || p[0] !== 0 || p[1] !== 0 || p[2] !== 0)) || state.rotation[k] !== undefined) return false;
  }
  return true;
}
function pushRead(reads: number[], v: unknown): boolean {
  if (v === undefined) {
    reads.push(-1);
    return true;
  }
  if (!Array.isArray(v)) return false;
  reads.push(v.length);
  for (let i = 0; i < v.length; i++) {
    const x: unknown = v[i];
    if (typeof x !== 'number') return false;
    reads.push(x);
  }
  return true;
}
function placementReads(state: TimelineState, chain: readonly string[]): number[] | null {
  const reads: number[] = [];
  for (let i = 0; i < chain.length; i++) {
    const k = chain[i] as string;
    if (!pushRead(reads, state.pose[k]) || !pushRead(reads, state.rotation[k]) || !pushRead(reads, state.rotationPivot[k])) return null;
  }
  return reads;
}
const sameReads = (a: readonly number[], b: readonly number[]): boolean => a.length === b.length && a.every((v, i) => Object.is(v, b[i]));

interface PlacedPart { id: number; box: Box; corners: Vec3[] }
interface SeatSlot { seat: Seat | null; placed: PlacedPart | null; more: WeakMap<Seat, PlacedPart> | null }
type VisItem = { kind: 'occ'; key: string; id: string; focused: boolean; slot: SeatSlot } | { kind: 'ctx'; key: string; nodeId: string; focused: boolean };
type OccClass = { kind: 'common'; seat: Seat } | { kind: 'staticOpt'; seat: Seat } | { kind: 'dynamic' } | { kind: 'absent' };
interface StaticVis {
  idx: number;
  key: string;
  id: string;
  focused: boolean;
  seat: Seat;
  placed: PlacedPart | null
}
interface DynamicVis { idx: number; item: VisItem }
interface CamHit { commonIdx: number; commonKey: string; optHits: StaticVis[] }
interface MomentVis {
  common: StaticVis[];
  staticOpt: StaticVis[];
  dynamic: DynamicVis[];
  commonResolved: boolean;
  commonFocused: PlacedPart[];
  commonAll: PlacedPart[];
  camHitCache: Map<string, CamHit>;
  commonClear: WeakMap<CameraFit, number>
}
interface HeldFit { fit: CameraFit; flat: boolean }
const makeMomentVis = (common: StaticVis[], staticOpt: StaticVis[], dynamic: DynamicVis[]): MomentVis =>
  ({ common, staticOpt, dynamic, commonResolved: false, commonFocused: [], commonAll: [], camHitCache: new Map(), commonClear: new WeakMap() });

export function cameraInside(doc: unknown, model: GraphModel, cover = false, onFit?: (step: string, sample: string, dist: number) => void, playback?: CameraPlayback, onlySteps?: ReadonlySet<string>, firstPerStep = false, checked?: readonly SampleModel[]): CameraInside[] {
  const seq = ((doc as Json)['seq'] ?? doc) as TimelineSequence, records: TimelineRecord[] = [];
  visitTimelineStages(seq, r => records.push(r));
  const steps = seq.steps, members = groupMemberIndex(seq);
  const samples = model.project?.checkSamples ? (checked ?? model.samples).filter(s => typeof s.sample?.seat === 'function' && s.sample.occIds && (!!checked || isCheckedSample(model.project, s.sample))) : [];
  if (!samples.length) return [];
  const indexOf = new Map<string, number>(), stepKeys = steps.map(keyOf);
  stepKeys.forEach((k, i) => { if (!indexOf.has(k)) indexOf.set(k, i); });
  const parents = new Map((seq.groups ?? []).map(g => [g.id, g.parent]));
  const chains = new Map<string, string[]>();
  const fullChains = new Map<string, string[]>();
  const chainOf = (part: string): string[] => into(chains, part, () => ancestorsOf(seq, part, parents));
  const fullChainOf = (part: string): string[] => into(fullChains, part, () => [part, ...chainOf(part)]);
  const seatRaw = new WeakMap<Seat, { local: Box | undefined; raw: Vec3[]; origin: Vec3 }>();
  const seatBase = (id: string, seat: Seat): { raw: Vec3[]; origin: Vec3 } => {
    const local = model.project.occ.get(id)?.local, cached = seatRaw.get(seat);
    if (cached && cached.local === local) return cached;
    const value = { local, raw: local ? partCorners(local, seat.world, [0, 0, 0]) : boxCorners(seat.box), origin: [seat.world[0]?.[3] ?? 0, seat.world[1]?.[3] ?? 0, seat.world[2]?.[3] ?? 0] as Vec3 };
    if (!cached) seatRaw.set(seat, value);
    return value;
  };
  const lastByPart = new Map<string, WeakMap<Seat, { reads: number[]; placed: PlacedPart }>>();
  const ctxCache = new WeakMap<Box, PlacedPart>();
  const unmovedBySeat = new WeakMap<Seat, { local: Box | undefined; placed: PlacedPart }>();
  const readLast = new Map<string, number[]>();
  const known = new Set(playback?.playbackSteps ?? []);
  const admitted = new Map(playback?.playbackSamples?.map(s => [s.sample, new Set(s.steps)]));
  const stepKnown = stepKeys.map(k => known.has(k));
  const sampleAdmitted = samples.map(sm => admitted.get(sm.sample.label));
  const uniqueStepKeys = new Set(records.map(x => x.segment.stepKey)).size === records.length;
  const occClassCache = new Map<string, OccClass>();
  const classifyOcc = (id: string): OccClass => into(occClassCache, id, () => {
    const base = model.project.occ?.get(id);
    if (!base) return { kind: 'dynamic' };
    let allPresent = true, anyPresent = false;
    for (let i = 0; i < samples.length; i++) {
      const s = (samples[i] as SampleModel).sample;
      if (!s.occIds.has(id)) {
        allPresent = false;
        continue;
      }
      anyPresent = true;
      if (s.seat(id) !== base) return { kind: 'dynamic' };
    }
    if (!anyPresent) return { kind: 'absent' };
    return allPresent ? { kind: 'common', seat: base } : { kind: 'staticOpt', seat: base };
  });
  const mayBeHeld = new Set<number>();
  if (!cover) for (let i = 0; i + 1 < steps.length; i++) {
    const cur = steps[i], next = steps[i + 1];
    if (cur && next?.continues === true && String(next.stageId ?? '') === String(cur.stageId ?? '')) mayBeHeld.add(i);
  }
  const lastStageIndex = new Map<string, number>();
  records.forEach((r, ri) => { lastStageIndex.set(r.stageId, ri); });
  const out: CameraInside[] = [];
  const fitsByStage = new Map<string, Map<string, HeldFit>>();
  const tiled = new Set<string>();
  const hitSteps = firstPerStep && !onFit ? new Set<string>() : null;
  let nextPlacedId = 1;
  const collectCorners = (a: readonly PlacedPart[], b: readonly PlacedPart[]): Vec3[] => {
    const seen = new Set<PlacedPart>(), pts: Vec3[] = [];
    const add = (list: readonly PlacedPart[]): void => {
      for (let i = 0; i < list.length; i++) {
        const p = list[i] as PlacedPart;
        if (!seen.has(p)) {
          seen.add(p);
          for (const c of p.corners) pts.push(c);
        }
      }
    };
    add(a);
    add(b);
    return pts;
  };
  for (let ri = 0; ri < records.length; ri++) {
    const r = records[ri] as TimelineRecord;
    const stepKey = r.segment.stepKey;
    const index = indexOf.get(stepKey) ?? -1;
    const inScope = !onlySteps || onlySteps.has(stepKey);
    try {
      if ((cover && !(steps[index] as TimelineStep & { isStageThumbnail?: boolean })?.isStageThumbnail) || (!inScope && !mayBeHeld.has(index))) continue;
      const raw = cover ? resolveCoverView(steps, index, '0') : effectiveView(steps, index);
      const view = Array.isArray(raw) ? { r: raw } : raw;
      if (!view) continue;
      const stageFits = fitsByStage.get(r.stageId);
      const isKnown = known.has(stepKey);
      const curStep = steps[index];
      const prevStep = index > 0 ? steps[index - 1] : undefined;
      const mayChain = !cover && !!curStep && curStep.continues === true && String(curStep.stageId ?? '') === String(prevStep?.stageId ?? '') && !Object.prototype.hasOwnProperty.call(curStep, 'focus') && !curStep.views;
      interface ActiveSample {
        sm: SampleModel;
        label: string;
        holder: number;
        held: HeldFit | undefined;
        own: HeldFit | null
      }
      const active: ActiveSample[] = [], needOwn: ActiveSample[] = [];
      for (let si = 0; si < samples.length; si++) {
        const sm = samples[si] as SampleModel;
        const label = sm.sample.label;
        const admittedSet = sampleAdmitted[si];
        if (isKnown && !admittedSet?.has(stepKey)) continue;
        if (cover) {
          const tile = `${r.stageId}|${label}`;
          if (tiled.has(tile)) continue;
          tiled.add(tile);
        }
        const holder = mayChain ? chainCameraIndex(steps, index, i => !stepKnown[i] || !!admittedSet?.has(stepKeys[i] as string)) : index;
        const held = holder === index ? undefined : stageFits?.get(`${holder}|${label}`);
        const entry: ActiveSample = { sm, label, holder, held, own: null };
        active.push(entry);
        if (!held) needOwn.push(entry);
      }
      if (!active.length) continue;
      const focus = new Set(cover ? resolveCoverFocus(steps, index) : resolveStepFocus(steps, index));
      const focused = new Set([...focus, ...[...focus].flatMap(f => members.get(f) ?? [])]);
      const inFocus = (k: string): boolean => !focus.size || focused.has(k);
      const rot = viewRotation(view);
      const zoom = view.z ?? 1;
      const ownFlat = view.projection === 'orthographic';
      const dur = r.segment.durationMs ?? 500;
      const moments = cover ? [0, dur] : [0, dur / 2, dur];
      const lastIdx = moments.length - 1;
      const states: (TimelineState | undefined)[] = new Array<TimelineState | undefined>(moments.length);
      const readAt: Map<string, number[] | null>[] = moments.map(() => new Map<string, number[] | null>());
      const visCache: (MomentVis | undefined)[] = new Array<MomentVis | undefined>(moments.length);
      let dummyRec: TimelineRecord | null = null;
      const fastSample = !cover && uniqueStepKeys && index >= 0 && !r.segment.visibility?.reveal?.length && !r.segment.visibility?.hide?.length;
      const carryTracks = (r as TimelineRecord & { carryTracks?: { target?: string }[] }).carryTracks;
      const hasTracks = !!(r.segment.tracks?.length || carryTracks?.length);
      let changedTargets: Set<string> | null = null;
      if (fastSample && hasTracks) {
        changedTargets = new Set<string>();
        for (const t of r.segment.tracks ?? []) if (t.target) changedTargets.add(t.target);
        for (const t of carryTracks ?? []) if (t.target) changedTargets.add(t.target);
      }
      const touchesChanged = (key: string): boolean => !!changedTargets && fullChainOf(key).some(c => changedTargets.has(c));
      const stateAt = (m: number): TimelineState => {
        let s = states[m];
        if (!s) {
          const moment = moments[m] as number;
          if (cover) s = moment ? r.finish : r.start;
          else if (fastSample) {
            if (!hasTracks) s = r.start;
            else {
              const delta = sampleTimelineRecordState(dummyRec ??= { ...r, start: EMPTY_STATE }, moment);
              s = { visible: r.start.visible, pose: overlayMap(r.start.pose, delta.pose), rotation: overlayMap(r.start.rotation, delta.rotation), rotationPivot: overlayMap(r.start.rotationPivot, delta.rotationPivot) };
            }
          } else s = sampleTimelineState(seq, index, moment);
          states[m] = s;
        }
        return s;
      };
      const momentVis = (m: number): MomentVis => {
        const mv = visCache[m];
        if (mv) return mv;
        if (fastSample && m > 0) {
          const mv0 = momentVis(0);
          if (!hasTracks) return visCache[m] = mv0;
          return visCache[m] = makeMomentVis(
            mv0.common.map(c => touchesChanged(c.key) ? { ...c, placed: null } : c),
            mv0.staticOpt.map(s => touchesChanged(s.key) ? { ...s, placed: null } : s),
            mv0.dynamic.map(d => d.item.kind === 'occ' && touchesChanged(d.item.key) ? { idx: d.idx, item: { ...d.item, slot: { seat: null, placed: null, more: null } } } : d),
          );
        }
        const common: StaticVis[] = [];
        const staticOpt: StaticVis[] = [];
        const dynamic: DynamicVis[] = [];
        let idx = 0;
        for (const part of stateAt(m).visible) {
          if (part.startsWith('occ|')) {
            const id = bare(part);
            const f = inFocus(part);
            const cls = classifyOcc(id);
            const myIdx = idx++;
            if (cls.kind === 'common') common.push({ idx: myIdx, key: part, id, focused: f, seat: cls.seat, placed: null });
            else if (cls.kind === 'staticOpt') staticOpt.push({ idx: myIdx, key: part, id, focused: f, seat: cls.seat, placed: null });
            else if (cls.kind === 'dynamic') dynamic.push({ idx: myIdx, item: { kind: 'occ', key: part, id, focused: f, slot: { seat: null, placed: null, more: null } } });
          } else {
            const ctx = parseContextTarget(part);
            const bar = ctx ? -1 : part.indexOf('|');
            const fallbackId = bar > 0 ? part.slice(bar + 1) : '';
            const nodeId = ctx ? ctx.id : (fallbackId && samples.some(sm => sm.nodes?.get(fallbackId)?.context?.participants.some(p => p.kind === 'generated' && p.target === part)) ? fallbackId : null);
            if (nodeId !== null) dynamic.push({ idx: idx++, item: { kind: 'ctx', key: part, nodeId, focused: inFocus(part) } });
          }
        }
        return visCache[m] = makeMomentVis(common, staticOpt, dynamic);
      };
      const readsOf = (read: Map<string, number[] | null>, state: TimelineState, part: string): number[] | null => {
        let reads = read.get(part);
        if (reads !== undefined) return reads;
        reads = placementReads(state, fullChainOf(part));
        const before = readLast.get(part);
        if (reads && before && sameReads(before, reads)) reads = before; else if (reads) readLast.set(part, reads);
        read.set(part, reads);
        return reads;
      };
      const makePlaced = (rawCorners: readonly Vec3[]): PlacedPart => {
        const corners = new Array<Vec3>(rawCorners.length);
        let x0 = Infinity;
        let y0 = Infinity;
        let z0 = Infinity;
        let x1 = -Infinity;
        let y1 = -Infinity;
        let z1 = -Infinity;
        for (let i = 0; i < rawCorners.length; i++) {
          const p = rawCorners[i] as Vec3;
          const x = p[0] + 0;
          const y = p[1] + 0;
          const z = p[2] + 0;
          corners[i] = [x, y, z];
          if (x < x0) x0 = x;
          if (x > x1) x1 = x;
          if (y < y0) y0 = y;
          if (y > y1) y1 = y;
          if (z < z0) z0 = z;
          if (z > z1) z1 = z;
        }
        return { id: nextPlacedId++, box: { min: [x0, y0, z0], max: [x1, y1, z1] }, corners };
      };
      const resolveOccSeat = (key: string, id: string, seat: Seat, state: TimelineState, read: Map<string, number[] | null>): PlacedPart => {
        if (isNoMove(state, fullChainOf(key))) {
          const local = model.project.occ.get(id)?.local;
          const cached = unmovedBySeat.get(seat);
          if (cached && cached.local === local) return cached.placed;
          const base = seatBase(id, seat);
          const placed = makePlaced(playbackCorners(seq, EMPTY_STATE, key, base.raw, base.origin, []));
          if (!cached) unmovedBySeat.set(seat, { local, placed });
          return placed;
        }
        const reads = readsOf(read, state, key);
        let bySeat = lastByPart.get(key);
        const kept = bySeat?.get(seat);
        if (reads && kept && (kept.reads === reads || sameReads(kept.reads, reads))) return kept.placed;
        const base = seatBase(id, seat);
        const placed = makePlaced(playbackCorners(seq, state, key, base.raw, base.origin, chainOf(key)));
        if (reads) {
          if (!bySeat) lastByPart.set(key, bySeat = new WeakMap());
          bySeat.set(seat, { reads, placed });
        }
        return placed;
      };
      const resolveOcc = (item: Extract<VisItem, { kind: 'occ' }>, sm: SampleModel, state: TimelineState, read: Map<string, number[] | null>): PlacedPart | null => {
        if (!sm.sample.occIds.has(item.id)) return null;
        const seat = sm.sample.seat(item.id);
        if (!seat) return null;
        const slot = item.slot;
        if (slot.seat === seat && slot.placed) return slot.placed;
        const fromMore = slot.more?.get(seat);
        if (fromMore) return fromMore;
        const placed = resolveOccSeat(item.key, item.id, seat, state, read);
        if (slot.seat === null) {
          slot.seat = seat;
          slot.placed = placed;
        }
        else {
          slot.more ??= new WeakMap();
          slot.more.set(seat, placed);
        }
        return placed;
      };
      const resolveCtx = (item: Extract<VisItem, { kind: 'ctx' }>, sm: SampleModel): PlacedPart | null => {
        const context = sm.nodes?.get(item.nodeId)?.context?.participants.find(p => p.kind === 'generated' && p.target === item.key);
        if (context?.kind !== 'generated') return null;
        const box = context.frame.box;
        let placed = ctxCache.get(box);
        if (!placed) ctxCache.set(box, placed = { id: nextPlacedId++, box, corners: boxCorners(box) });
        return placed;
      };
      const resolveDyn = (item: VisItem, sm: SampleModel, m: number): PlacedPart | null =>
        item.kind === 'occ' ? resolveOcc(item, sm, stateAt(m), readAt[m] as Map<string, number[] | null>) : resolveCtx(item, sm);
      const ensureCommon = (mv: MomentVis, m: number): void => {
        if (mv.commonResolved) return;
        mv.commonResolved = true;
        const state = stateAt(m), read = readAt[m] as Map<string, number[] | null>;
        for (let i = 0; i < mv.common.length; i++) {
          const c = mv.common[i] as StaticVis;
          const placed = c.placed ?? (c.placed = resolveOccSeat(c.key, c.id, c.seat, state, read));
          mv.commonAll.push(placed);
          if (c.focused) mv.commonFocused.push(placed);
        }
      };
      const resolveStaticOpt = (s: StaticVis, m: number): PlacedPart => s.placed ??= resolveOccSeat(s.key, s.id, s.seat, stateAt(m), readAt[m] as Map<string, number[] | null>);
      if (needOwn.length) {
        const mv0 = momentVis(0), mvL = momentVis(lastIdx);
        ensureCommon(mv0, 0);
        ensureCommon(mvL, lastIdx);
        const hasCommonFoc = mv0.commonFocused.length > 0 || mvL.commonFocused.length > 0;
        const hasCommonAll = mv0.commonAll.length > 0 || mvL.commonAll.length > 0;
        const optFoc0 = mv0.staticOpt.filter(s => s.focused);
        const optFocL = mvL.staticOpt.filter(s => s.focused);
        const dynFoc0 = mv0.dynamic.filter(d => d.item.focused);
        const dynFocL = mvL.dynamic.filter(d => d.item.focused);
        let commonFocPts: Vec3[] | null = null, commonAllPts: Vec3[] | null = null;
        const getCommonFocPts = (): Vec3[] => commonFocPts ??= collectCorners(mv0.commonFocused, mvL.commonFocused);
        const getCommonAllPts = (): Vec3[] => commonAllPts ??= collectCorners(mv0.commonAll, mvL.commonAll);
        if (!optFoc0.length && !optFocL.length && !dynFoc0.length && !dynFocL.length && (hasCommonFoc || (!mv0.staticOpt.length && !mv0.dynamic.length && !mvL.staticOpt.length && !mvL.dynamic.length))) {
          const pts = hasCommonFoc ? getCommonFocPts() : getCommonAllPts();
          const own = pts.length ? builderCamera(pts, rot, zoom, ownFlat) : null;
          const heldOwn = own ? { fit: own, flat: ownFlat } : null;
          for (let i = 0; i < needOwn.length; i++) (needOwn[i] as ActiveSample).own = heldOwn;
        }
        else {
          const stepFits = new Map<string, HeldFit | null>(), varParts: PlacedPart[] = [];
          const fitVariant = (prefix: string, opt0: readonly StaticVis[], dyn0: readonly DynamicVis[], optL: readonly StaticVis[], dynL: readonly DynamicVis[], hasCommon: boolean, getCommonPts: () => Vec3[], sm: SampleModel, occIds: ReadonlySet<string>): HeldFit | null | undefined => {
            varParts.length = 0;
            let fk = prefix;
            for (let i = 0; i < opt0.length; i++) {
              const s = opt0[i] as StaticVis;
              if (occIds.has(s.id)) {
                const p = resolveStaticOpt(s, 0);
                varParts.push(p);
                fk += `${p.id},`;
              }
            }
            for (let i = 0; i < dyn0.length; i++) {
              const p = resolveDyn((dyn0[i] as DynamicVis).item, sm, 0);
              if (p) {
                varParts.push(p);
                fk += `${p.id},`;
              }
            }
            fk += '|';
            for (let i = 0; i < optL.length; i++) {
              const s = optL[i] as StaticVis;
              if (occIds.has(s.id)) {
                const p = resolveStaticOpt(s, lastIdx);
                varParts.push(p);
                fk += `${p.id},`;
              }
            }
            for (let i = 0; i < dynL.length; i++) {
              const p = resolveDyn((dynL[i] as DynamicVis).item, sm, lastIdx);
              if (p) {
                varParts.push(p);
                fk += `${p.id},`;
              }
            }
            if (!hasCommon && !varParts.length) return undefined;
            let cached = stepFits.get(fk);
            if (cached === undefined) {
              const pts = hasCommon ? [...getCommonPts()] : [];
              for (let i = 0; i < varParts.length; i++) for (const c of (varParts[i] as PlacedPart).corners) pts.push(c);
              const fit = builderCamera(pts, rot, zoom, ownFlat);
              cached = fit ? { fit, flat: ownFlat } : null;
              if (stepFits.size < CAM_CACHE_CAP) stepFits.set(fk, cached);
            }
            return cached;
          };
          for (let ai = 0; ai < needOwn.length; ai++) {
            const a = needOwn[ai] as ActiveSample, occIds = a.sm.sample.occIds;
            const focusedFit = fitVariant('F|', optFoc0, dynFoc0, optFocL, dynFocL, hasCommonFoc, getCommonFocPts, a.sm, occIds);
            if (focusedFit !== undefined) a.own = focusedFit;
            else {
              const allFit = fitVariant('A|', mv0.staticOpt, mv0.dynamic, mvL.staticOpt, mvL.dynamic, hasCommonAll, getCommonAllPts, a.sm, occIds);
              if (allFit !== undefined) a.own = allFit;
            }
          }
        }
      }
      if (mayBeHeld.has(index)) {
        let bucket = fitsByStage.get(r.stageId);
        for (let i = 0; i < active.length; i++) {
          const a = active[i] as ActiveSample;
          if (!a.held && a.own && a.holder === index) {
            if (!bucket) fitsByStage.set(r.stageId, bucket = new Map<string, HeldFit>());
            bucket.set(`${index}|${a.label}`, a.own);
          }
        }
      }
      if (inScope && !hitSteps?.has(stepKey)) {
        const checkMoments = cover ? [lastIdx] : [0, 1, 2];
        let stepHit = false;
        for (let ai = 0; ai < active.length && !stepHit; ai++) {
          const a = active[ai] as ActiveSample, resolved = a.held ?? a.own;
          if (!resolved) continue;
          const { fit, flat } = resolved;
          onFit?.(stepKey, a.label, fit.dist);
          if (flat) continue;
          const cx = fit.camera[0];
          const cy = fit.camera[1];
          const cz = fit.camera[2];
          const camKey = `${cx},${cy},${cz}`;
          const occIds = a.sm.sample.occIds;
          for (let mi = 0; mi < checkMoments.length; mi++) {
            const m = checkMoments[mi] as number, mv = momentVis(m);
            let camHit = mv.camHitCache.get(camKey);
            if (!camHit) {
              ensureCommon(mv, m);
              let commonIdx = Infinity, commonKey = '';
              for (let i = 0; i < mv.common.length; i++) {
                const c = mv.common[i] as StaticVis;
                if (pointInGrown(cx, cy, cz, (c.placed as PlacedPart).box)) {
                  commonIdx = c.idx;
                  commonKey = c.key;
                  break;
                }
              }
              const optHits: StaticVis[] = [];
              for (let i = 0; i < mv.staticOpt.length; i++) {
                const s = mv.staticOpt[i] as StaticVis;
                if (s.idx >= commonIdx) break;
                if (pointInGrown(cx, cy, cz, resolveStaticOpt(s, m).box)) optHits.push(s);
              }
              camHit = { commonIdx, commonKey, optHits };
              if (mv.camHitCache.size < CAM_CACHE_CAP) mv.camHitCache.set(camKey, camHit);
            }
            let hitIdx = camHit.commonIdx, hitKey = camHit.commonKey;
            for (let i = 0; i < camHit.optHits.length; i++) {
              const s = camHit.optHits[i] as StaticVis;
              if (occIds.has(s.id)) {
                hitIdx = s.idx;
                hitKey = s.key;
                break;
              }
            }
            for (let i = 0; i < mv.dynamic.length; i++) {
              const d = mv.dynamic[i] as DynamicVis;
              if (d.idx >= hitIdx) break;
              const p = resolveDyn(d.item, a.sm, m);
              if (p && pointInGrown(cx, cy, cz, p.box)) {
                hitIdx = d.idx;
                hitKey = d.item.key;
                break;
              }
            }
            if (hitIdx < Infinity) {
              let czoom: number;
              if (!mv.staticOpt.length && !mv.dynamic.length) {
                let cachedClear = mv.commonClear.get(fit);
                if (cachedClear === undefined) mv.commonClear.set(fit, cachedClear = clearZoom(fit, mv.commonAll.map(p => p.box)));
                czoom = cachedClear;
              } else {
                const boxes = mv.commonAll.map(p => p.box);
                for (let i = 0; i < mv.staticOpt.length; i++) {
                  const s = mv.staticOpt[i] as StaticVis;
                  if (occIds.has(s.id)) boxes.push(resolveStaticOpt(s, m).box);
                }
                for (let i = 0; i < mv.dynamic.length; i++) {
                  const p = resolveDyn((mv.dynamic[i] as DynamicVis).item, a.sm, m);
                  if (p) boxes.push(p.box);
                }
                czoom = clearZoom(fit, boxes);
              }
              out.push({ step: stepKey, stage: r.stageId, sample: a.label, part: hitKey, moment: moments[m] as number, zoom: fit.zoom, clearZoom: czoom });
              if (hitSteps) {
                hitSteps.add(stepKey);
                stepHit = true;
                break;
              }
            }
          }
        }
      }
    } finally { if (ri === lastStageIndex.get(r.stageId)) fitsByStage.delete(r.stageId); }
  }
  return out;
}

export function frameCopies(doc: unknown, copies: ReadonlySet<string>): number {
  const seq = ((doc as Json)['seq'] ?? doc) as TimelineSequence;
  const steps = seq.steps as (TimelineStep & { views?: Record<string, CameraView>; continues?: boolean })[];
  const before = steps.map((_, i) => effectiveView(steps, i));
  const sameStage = (a: number, b: number): boolean => steps[a]?.stageId === steps[b]?.stageId;
  const writes = new Map<number, CameraView>();
  steps.forEach((step, i) => {
    if (!i || step.continues || !copies.has(keyOf(step)) || !sameStage(i, i - 1)) return;
    const view = before[i - 1];
    if (view && (view.z ?? 1) !== 1) writes.set(i, { ...view, z: 1 });
  });
  for (const [i, view] of writes) {
    const step = steps[i];
    if (!step) continue;
    step.views = { '0': view };
    const after = steps[i + 1], was = before[i + 1];
    if (after && was && sameStage(i, i + 1) && !after.views && !after.orientationLink && !writes.has(i + 1)) after.views = { '0': { ...was } };
  }
  return writes.size;
}
