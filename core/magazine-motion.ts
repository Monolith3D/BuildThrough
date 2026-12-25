import { ease } from './motion-progress.js';

type Vector3Tuple = readonly [number, number, number];
const finiteNonNegative = (v: unknown, fallback = 0) => typeof v === 'number' && Number.isFinite(v) ? Math.max(0, v) : fallback;

export const magazineFeed = (timeMs: number, durationMs: number, feed: readonly (readonly [start: number, by: number])[]) =>
  feed.reduce((mm, [start, by]) => mm + by * ease((timeMs - start) / Math.max(1, durationMs)), 0);

export function magazineQueuePose(p0: Vector3Tuple, p1: Vector3Tuple, stagedOffsetMm: unknown, feedDistanceMm: unknown = 0): Vector3Tuple {
  const dx = p1[0] - p0[0];
  const dy = p1[1] - p0[1];
  const dz = p1[2] - p0[2];
  const distance = Math.hypot(dx, dy, dz);
  const q = Math.max(0, finiteNonNegative(stagedOffsetMm) - finiteNonNegative(feedDistanceMm));
  if (distance <= 1e-3 || q <= 1e-9) return p0;
  const f = q / distance;
  return [p0[0] - dx * f, p0[1] - dy * f, p0[2] - dz * f];
}
