import { isCheckedSample } from './project.ts';
import { numAt } from '../checked.ts';
import type { CopyContext } from './copy.ts';
import { groupMemberIndex, sampleTimelineState, visitTimelineStages } from '../../core/stage-timeline.js';
import type { TimelineRecord, TimelineSequence, TimelineState, TimelineStep } from '../../core/stage-timeline.js';
import type { GraphModel } from './resolve.ts';
import type { Box, Vec3 } from './vec.ts';
import { boxCorners, boxesAround, builderCamera, clearZoom, partCorners } from './framing.ts';
import { FRAME_CONTEXT_KIND } from '../../core/frame-context.js';
import { chainCameraIndex } from '../../core/step-chain.js';
import '../builder_contexts.ts';
const { resolveStepFocus, resolveStepViewDetails, resolveCoverView, resolveCoverFocus } = await import('../../core/view-link.js');
const CONTEXT_PREFIX = FRAME_CONTEXT_KIND + '|';

type Json = Record<string, unknown>;
export interface CameraInside { step: string; stage: string; sample: string; part: string; moment: number; zoom: number; clearZoom: number }
export interface CameraView { r: number[]; f?: number; z?: number; projection?: 'orthographic' }

const keyOf = (s: TimelineStep): string => String(s.key ?? s.id ?? s._k ?? '');
const bare = (s: string): string => s.replace(/^occ\|/, '');
type Quat = [number, number, number, number];
const multiply = (a: readonly number[], b: readonly number[]): Quat => {
  const [ax, ay, az, aw] = [numAt(a, 0), numAt(a, 1), numAt(a, 2), numAt(a, 3)], [bx, by, bz, bw] = [numAt(b, 0), numAt(b, 1), numAt(b, 2), numAt(b, 3)];
  return [aw * bx + ax * bw + ay * bz - az * by, aw * by - ax * bz + ay * bw + az * bx, aw * bz + ax * by - ay * bx + az * bw, aw * bw - ax * bx - ay * by - az * bz];
};
const rotate = (q: readonly number[], p: readonly number[]): Vec3 => multiply(multiply(q, [...p, 0]), [-numAt(q, 0), -numAt(q, 1), -numAt(q, 2), numAt(q, 3)]).slice(0, 3) as Vec3;

function ancestorsOf(seq: TimelineSequence, part: string, parents = new Map((seq.groups ?? []).map(g => [g.id, g.parent]))): string[] {
  const ancestors: string[] = [], seen = new Set<string>();
  for (let at: string | null | undefined = seq.roleGroup?.[part]; at && !seen.has(at); at = parents.get(at)) { seen.add(at); ancestors.push(at); }
  return ancestors;
}

export function playbackCorners(seq: TimelineSequence, state: TimelineState, part: string, corners: Vec3[], seat: Vec3, ancestors = ancestorsOf(seq, part)): Vec3[] {
  const offset = [part, ...ancestors].reduce<Vec3>((o, k) => o.map((v, i) => v + (state.pose[k]?.[i] ?? 0)) as Vec3, [0, 0, 0]);
  let center = [...seat] as Vec3, orientation: Quat = [0, 0, 0, 1];
  for (const key of [...ancestors].reverse().concat(part)) {
    const raw = state.rotation[key];
    if (!raw || raw.length !== 4) continue;
    const length = Math.hypot(...raw) || 1, q = raw.map(v => v / length) as Quat;
    const pivot = state.rotationPivot[key] ?? [0, 0, 0];
    center = rotate(q, center.map((v, i) => v - numAt(pivot, i)) as Vec3).map((v, i) => v + numAt(pivot, i)) as Vec3;
    orientation = multiply(orientation, q);
  }
  return corners.map(p => rotate(orientation, p.map((v, i) => v - numAt(seat, i)) as Vec3).map((v, i) => v + numAt(center, i) + numAt(offset, i)) as Vec3);
}

export function viewRotation(view: CameraView): number[] {
  return view.f ? multiply(view.r, [0, 1, 0, 0]) : view.r;
}

export function effectiveView(steps: readonly TimelineStep[], index: number): CameraView | null {
  const v = resolveStepViewDetails([...steps], index, '0')?.view;
  if (v) return Array.isArray(v) ? { r: v } : v;
  const stage = steps[index]?.stageId;
  if (index < 0 || steps.slice(0, index + 1).some(s => s.stageId === stage && (s.orientationLink || s.views?.['0']))) return null;
  return { r: [0, 0, 0, 1], f: 0, z: 1 };
}

function placementReads(state: TimelineState, chain: readonly string[]): number[] | null {
  const reads: number[] = [];
  for (const k of chain) for (const v of [state.pose[k], state.rotation[k], state.rotationPivot[k]] as unknown[]) {
    if (v === undefined) { reads.push(-1); continue; }
    if (!Array.isArray(v) || !v.every(x => typeof x === 'number')) return null;
    reads.push(v.length, ...v);
  }
  return reads;
}
const sameReads = (a: readonly number[], b: readonly number[]): boolean => a.length === b.length && a.every((v, i) => Object.is(v, b[i]));

export type CameraPlayback = Pick<CopyContext, 'playbackSamples' | 'playbackSteps'>;

export function cameraInside(doc: unknown, model: GraphModel, cover = false, onFit?: (step: string, sample: string, dist: number) => void, playback?: CameraPlayback): CameraInside[] {
  const seq = ((doc as Json)['seq'] ?? doc) as TimelineSequence;
  const records: TimelineRecord[] = [];
  visitTimelineStages(seq, r => records.push(r));
  const steps = seq.steps;
  const members = groupMemberIndex(seq);
  const samples = model.project?.checkSamples ? model.samples.filter(s => typeof s.sample?.seat === 'function' && s.sample.occIds && isCheckedSample(model.project, s.sample)) : [];
  const indexOf = new Map<string, number>();
  steps.forEach((s, i) => { if (!indexOf.has(keyOf(s))) indexOf.set(keyOf(s), i); });
  const parents = new Map((seq.groups ?? []).map(g => [g.id, g.parent]));
  const chains = new Map<string, string[]>();
  const chainOf = (part: string): string[] => { let c = chains.get(part); if (!c) chains.set(part, c = ancestorsOf(seq, part, parents)); return c; };
  const placings = samples.map(sm => ({ sm, seats: new Map<string, { raw: Vec3[]; origin: Vec3 } | null>(), last: new Map<string, { reads: number[]; box: Box; corners: Vec3[] }>() }));
  const seatOf = ({ sm, seats }: typeof placings[number], part: string): { raw: Vec3[]; origin: Vec3 } | null => {
    if (seats.has(part)) return seats.get(part) ?? null;
    const id = bare(part), seat = sm.sample.seat(id);
    let found: { raw: Vec3[]; origin: Vec3 } | null = null;
    if (seat && sm.sample.occIds.has(id)) {
      const local = model.project.occ.get(id)?.local;
      found = { raw: local ? partCorners(local, seat.world, [0, 0, 0]) : boxCorners(seat.box), origin: [0, 1, 2].map(i => seat.world[i]?.[3] ?? 0) as Vec3 };
    }
    seats.set(part, found);
    return found;
  };
  const readLast = new Map<string, number[]>();
  const known = new Set(playback?.playbackSteps ?? []), admitted = new Map(playback?.playbackSamples?.map(s => [s.sample, new Set(s.steps)]));
  const out: CameraInside[] = [];
  const fits = new Map<string, { fit: NonNullable<ReturnType<typeof builderCamera>>; flat: boolean }>();
  const tiled = new Set<string>();
  for (const r of records) {
    const index = indexOf.get(r.segment.stepKey) ?? -1;
    if (cover && !(steps[index] as TimelineStep & { isStageThumbnail?: boolean })?.isStageThumbnail) continue;
    const raw = cover ? resolveCoverView(steps, index, '0') : effectiveView(steps, index);
    const view = Array.isArray(raw) ? { r: raw } : raw;
    if (!view) continue;
    const focus = new Set(cover ? resolveCoverFocus(steps, index) : resolveStepFocus(steps, index));
    const focused = new Set([...focus, ...[...focus].flatMap(f => members.get(f) ?? [])]);
    const inFocus = (k: string): boolean => !focus.size || focused.has(k);
    const moments = cover ? [0, r.segment.durationMs ?? 500] : [0, (r.segment.durationMs ?? 500) / 2, r.segment.durationMs ?? 500];
    const states = new Map<number, TimelineState>();
    const stateAt = (moment: number): TimelineState => { let s = states.get(moment); if (!s) states.set(moment, s = cover ? (moment ? r.finish : r.start) : sampleTimelineState(seq, index, moment)); return s; };
    const readAt = moments.map(() => new Map<string, number[] | null>());
    const readsOf = (read: Map<string, number[] | null>, state: TimelineState, part: string, ancestors: string[]): number[] | null => {
      let reads = read.get(part);
      if (reads !== undefined) return reads;
      reads = placementReads(state, [part, ...ancestors]);
      const before = readLast.get(part);
      if (reads && before && sameReads(before, reads)) reads = before; else if (reads) readLast.set(part, reads);
      read.set(part, reads);
      return reads;
    };
    for (const placing of placings) {
      const { sm, last } = placing;
      if (known.has(r.segment.stepKey) && !admitted.get(sm.sample.label)?.has(r.segment.stepKey)) continue;
      if (cover) { const tile = `${r.stageId}|${sm.sample.label}`; if (tiled.has(tile)) continue; tiled.add(tile); }
      const shownAt = moments.map((moment, m) => {
        const state = stateAt(moment), read = readAt[m] ?? new Map<string, number[] | null>();
        const placed = (part: string): { box: Box; corners: Vec3[] } | null => {
          const seat = seatOf(placing, part);
          if (!seat) return null;
          const ancestors = chainOf(part);
          const reads = readsOf(read, state, part, ancestors), kept = last.get(part);
          if (reads && kept && (kept.reads === reads || sameReads(kept.reads, reads))) return kept;
          const corners = playbackCorners(seq, state, part, seat.raw, seat.origin, ancestors).map(p => p.map(v => v + 0) as Vec3);
          const box: Box = { min: ([0, 1, 2] as const).map(i => Math.min(...corners.map(p => p[i]))) as Vec3, max: ([0, 1, 2] as const).map(i => Math.max(...corners.map(p => p[i]))) as Vec3 };
          if (reads) last.set(part, { reads, box, corners });
          return { box, corners };
        };
        const shown: { key: string; box: Box; corners: Vec3[] }[] = [];
        for (const part of state.visible) {
          const context = part.startsWith(CONTEXT_PREFIX) ? sm.nodes.get(part.slice(CONTEXT_PREFIX.length))?.context?.participants.find(p=>p.kind==='generated') : undefined;
          if (context?.kind==='generated') { shown.push({ key: part, box: context.frame.box, corners: boxCorners(context.frame.box) }); continue; }
          if (!part.startsWith('occ|')) continue;
          const p = placed(part);
          if (p) shown.push({ key: part, ...p });
        }
        return { moment, shown };
      });
      const ends = shownAt.filter((_, i) => i === 0 || i === shownAt.length - 1);
      const framed = ends.flatMap(a => a.shown.filter(s => inFocus(s.key)).flatMap(s => s.corners));
      const all = ends.flatMap(a => a.shown.flatMap(s => s.corners));
      const ownFlat = view.projection === 'orthographic';
      const own = all.length ? builderCamera(framed.length ? framed : all, viewRotation(view), view.z ?? 1, ownFlat) : null;
      const plays = (i: number): boolean => { const key = keyOf(steps[i] as TimelineStep); return !known.has(key) || !!admitted.get(sm.sample.label)?.has(key); };
      const holder = cover ? index : chainCameraIndex(steps, index, plays);
      if (own && holder === index) fits.set(`${index}|${sm.sample.label}|${cover}`, { fit: own, flat: ownFlat });
      const held = holder === index ? undefined : fits.get(`${holder}|${sm.sample.label}|${cover}`);
      const fit = held?.fit ?? own, flat = held ? held.flat : ownFlat;
      if (!fit) continue;
      onFit?.(r.segment.stepKey, sm.sample.label, fit.dist);
      const found: CameraInside[] = [];
      for (const { moment, shown } of flat ? [] : cover ? shownAt.slice(-1) : shownAt) {
        const hits = boxesAround(fit.camera, shown.map(s => s.box));
        if (!hits.length) continue;
        found.push({ step: r.segment.stepKey, stage: r.stageId, sample: sm.sample.label, part: (shown[hits[0] as number] as { key: string }).key, moment, zoom: fit.zoom, clearZoom: clearZoom(fit, shown.map(s => s.box)) });
      }
      out.push(...found);
    }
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
