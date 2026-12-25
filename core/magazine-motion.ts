import type { Vec } from './guide.js';
import { ease } from './motion-progress.js';

export const magazineFeed = (timeMs: number, feed: readonly (readonly [start: number, by: number, ms: number])[]): number =>
  feed.reduce((mm, [start, by, ms]) => mm + by * ease((timeMs - start) / Math.max(1, ms)), 0);

export function magazineQueuePose(from: Vec, to: Vec, offset: number, fed: number): Vec {
  const go = to.map((v, i) => v - (from[i] ?? 0)), far = Math.hypot(...go), back = Math.max(0, offset - fed) / far;
  return far > 1e-3 && back * far > 1e-9 ? from.map((v, i) => v - (go[i] ?? 0) * back) as Vec : from;
}
