import { screwRunMs, type ScrewThread } from './motion-progress.js';

interface SlotTrack {
  channel?: unknown;
  target?: unknown;
  startMs?: unknown;
  durationMs?: unknown;
  from?: unknown;
  to?: unknown;
  mid?: unknown;
  pivot?: unknown;
  pivotFrame?: unknown;
  behaviors?: { thread?: ScrewThread } | undefined;
}
export interface SlotExtent { lo: number; hi: number }
interface SlotPartTiming {
  start?: unknown;
  duration?: unknown;
  begin?: unknown;
  end?: unknown
}

const finite = (value: unknown, fallback: number) => typeof value === 'number' && Number.isFinite(value) ? value : fallback;
const trackStart = (track: SlotTrack) => Math.max(0, finite(track.startMs, 0));
export function trackRunMs(track: SlotTrack, furtherMm = 0): number {
  const own = Math.max(1, finite(track.durationMs, 1)), thread = track.behaviors?.thread;
  if (!thread || !Array.isArray(track.from) || !Array.isArray(track.to)) return own;
  const from = track.from as number[];
  return screwRunMs(own, Math.hypot(...(track.to as number[]).map((v, i) => v - (from[i] ?? 0))) + furtherMm, thread);
}
export const trackEnd = (track: SlotTrack) => trackStart(track) + trackRunMs(track);
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

export function trackChangesPlacement(track: SlotTrack, tracks: readonly SlotTrack[]): boolean {
  if (!same(track.from, track.to) || (track.mid != null && !same(track.mid, track.from)) || trackStart(track) > 0) return true;
  return tracks.some(other => other !== track && other.target === track.target && other.channel === track.channel
    && (['from', 'to', 'mid', 'pivot', 'pivotFrame'] as const).some(key => !same(other[key], track[key])));
}

export const rotationChangesPlacement = (tracks: readonly SlotTrack[]): boolean =>
  tracks.some(track => track.channel === 'rotation' && trackChangesPlacement(track, tracks));

export function partMotionExtent(tracks: readonly SlotTrack[], start: number, duration: number): SlotExtent {
  let lo = start, hi = start + duration;
  for (const track of tracks) if (trackChangesPlacement(track, tracks)) {
    lo = Math.min(lo, trackStart(track));
    hi = Math.max(hi, trackEnd(track));
  }
  return { lo, hi };
}

export const unionExtent = (a: SlotExtent | undefined, b: SlotExtent): SlotExtent => a ? { lo: Math.min(a.lo, b.lo), hi: Math.max(a.hi, b.hi) } : b;

export function staggerSlotOffsets(extents: ReadonlyMap<number, SlotExtent>, count: number, start: number, duration: number, stagger: number): number[] {
  const window: SlotExtent = { lo: start, hi: start + duration };
  const extentOf = (slot: number) => extents.get(slot) ?? window;
  const runsPast = (slot: number) => {
    const e = extentOf(slot);
    return e.lo < window.lo - 1e-9 || e.hi > window.hi + 1e-9;
  };
  const extended = stagger > 0 && Array.from({ length: count }, (_, slot) => slot).some(runsPast);
  const offsets: number[] = [];
  for (let slot = 0; slot < count; slot++) {
    if (!extended) {
      offsets.push(slot * stagger);
      continue;
    }
    if (slot === 0) {
      offsets.push(0);
      continue;
    }
    const previous = offsets[slot - 1] as number;
    let offset = previous + stagger;
    if (runsPast(slot - 1) || runsPast(slot)) offset = Math.max(offset, previous + extentOf(slot - 1).hi - extentOf(slot).lo);
    offsets.push(offset);
  }
  return offsets;
}

export function slotPartEnd(part: SlotPartTiming, start: number, duration: number): number {
  const own = finite(part.start, start) + finite(part.duration, duration);
  return Math.max(own, finite(part.end, own));
}

export function slotPartWindow(part: SlotPartTiming, start: number, duration: number): [number, number] {
  const own = finite(part.start, start);
  return [Math.min(own, finite(part.begin, own)), slotPartEnd(part, start, duration)];
}
