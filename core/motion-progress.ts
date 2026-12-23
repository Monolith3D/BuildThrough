export interface ScrewThread { pitchMm: number; travelMm: number }
export const UNKNOWN_THREAD: ScrewThread = { pitchMm: 5, travelMm: 5 };
export const SCREW_TURN_MS = 250;
const SCREW_SLOW = 5;
export const ease=(x:number)=>x<=0?0:x>=1?1:x*x*(3-2*x);
const threadedMm = (dist: number, { pitchMm, travelMm }: ScrewThread) => Math.min(dist, Math.max(1, Math.ceil(travelMm / pitchMm - 1e-6)) * pitchMm);
const turnsOver = (threaded: number, thread: ScrewThread) => Math.max(1, Math.round(threaded / thread.pitchMm));
export function screwTimeSplit(dist: number, thread = UNKNOWN_THREAD): number | null {
  const threaded = threadedMm(dist, thread);
  return dist <= threaded ? null : Math.min((dist - threaded) / (dist + (SCREW_SLOW - 1) * threaded), 1 / (turnsOver(threaded, thread) + 1));
}
export function screwProgress(pt: number, dist: number, thread = UNKNOWN_THREAD) {
  const timeSplit = screwTimeSplit(dist, thread);
  if (timeSplit === null) return pt;
  const travelSplit = 1 - threadedMm(dist, thread) / dist;
  return pt <= timeSplit ? pt * travelSplit / timeSplit : travelSplit + (pt - timeSplit) * (1 - travelSplit) / (1 - timeSplit);
}
export function screwTurn(progress: number, dist: number, thread = UNKNOWN_THREAD): { threadProgress: number; angle: number } {
  if (!(dist > 1e-9)) return { threadProgress: 0, angle: 0 };
  const threaded = threadedMm(dist, thread), start = Math.max(0, 1 - threaded / dist);
  const threadProgress = Math.min(1, Math.max(0, (progress - start) / (1 - start || 1)));
  return { threadProgress, angle: threadProgress * turnsOver(threaded, thread) * 2 * Math.PI };
}
export const screwRunMs = (durationMs: number, dist: number, thread: ScrewThread) =>
  Math.max(durationMs, SCREW_TURN_MS * turnsOver(threadedMm(dist, thread), thread) / (1 - (screwTimeSplit(dist, thread) ?? 0)));
