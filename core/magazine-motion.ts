import { at } from './checked.js';

type Vector3Tuple = readonly [number, number, number];
export interface MagazineQueueRow {
  travel: readonly number[];
  boxes: (readonly [readonly number[], readonly number[]])[]
}

const finiteNonNegative = (v: unknown, fallback = 0) => typeof v === 'number' && Number.isFinite(v) ? Math.max(0, v) : fallback;

export function magazineQueuePlan(rows: MagazineQueueRow[], spreadMm: number): { min: number; max: number; offset: number }[] | null {
  if (!rows.length) return null;
  let direction: number[] | null = null;
  const intervals: { min: number; max: number }[] = [];
  for (const row of rows) {
    const length = Math.hypot(...row.travel);
    if (length <= 1e-3 || !row.boxes.length) return null;
    const unit = row.travel.map(v => v / length);
    if (direction && direction.reduce((s, v, i) => s + v * at(unit, i), 0) < 0.98) return null;
    direction ||= unit;
    let min = Infinity, max = -Infinity;
    for (const box of row.boxes) {
      let low = 0, high = 0;
      for (let i = 0; i < 3; i++) {
        const u = at(unit, i);
        low += u * at(box[u >= 0 ? 0 : 1], i);
        high += u * at(box[u >= 0 ? 1 : 0], i);
      }
      min = Math.min(min, low);
      max = Math.max(max, high);
    }
    intervals.push({ min, max });
  }
  const offsets = magazineStagedOffsets(intervals, spreadMm);
  return intervals.map((iv, i) => ({ ...iv, offset: at(offsets, i) }));
}

export function safeMagazineStagger(durationMs: unknown, staggerMs: unknown, enabled: boolean) {
  const duration = finiteNonNegative(durationMs), stagger = finiteNonNegative(staggerMs);
  return enabled && stagger > 0 ? Math.max(stagger, duration) : stagger;
}

export function magazineFeed(elapsedMs: unknown, durationMs: unknown, staggerMs: unknown) {
  const elapsed = finiteNonNegative(elapsedMs);
  const duration = Math.max(1, finiteNonNegative(durationMs, 1));
  const stagger = finiteNonNegative(staggerMs);
  if (stagger <= 0) return 0;
  const completed = Math.floor(elapsed / stagger);
  const phase = Math.min(1, (elapsed - completed * stagger) / duration);
  return completed + phase * phase * (3 - 2 * phase);
}

export const magazineFeedDistance = (feedSlots: unknown, partOrder: unknown, spreadMm: unknown) =>
  Math.min(finiteNonNegative(feedSlots), finiteNonNegative(partOrder)) * finiteNonNegative(spreadMm);

export function magazineStagedOffsets(intervals: { min?: number; max?: number }[] | null | undefined, spreadMm: unknown) {
  const gap = finiteNonNegative(spreadMm);
  if (!Array.isArray(intervals) || !intervals.length) return [];
  const offsets = [0];
  for (let i = 1; i < intervals.length; i++) {
    const prev = intervals[i - 1]?.min, cur = intervals[i]?.max;
    offsets.push(at(offsets, i - 1) + Math.max(0, (typeof cur === 'number' && Number.isFinite(cur) ? cur : 0) - (typeof prev === 'number' && Number.isFinite(prev) ? prev : 0) + gap));
  }
  return offsets;
}

export function magazineQueuePose(p0: Vector3Tuple, p1: Vector3Tuple, stagedOffsetMm: unknown, feedDistanceMm: unknown = 0): Vector3Tuple {
  const dx = p1[0] - p0[0];
  const dy = p1[1] - p0[1];
  const dz = p1[2] - p0[2];
  const distance = Math.hypot(dx, dy, dz);
  const q = finiteNonNegative(stagedOffsetMm) - finiteNonNegative(feedDistanceMm);
  if (distance <= 1e-3 || Math.abs(q) <= 1e-9) return p0;
  const f = q / distance;
  return [p0[0] - dx * f, p0[1] - dy * f, p0[2] - dz * f];
}
