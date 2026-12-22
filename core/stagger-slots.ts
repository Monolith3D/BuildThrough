interface SlotTrack { startMs?: unknown; durationMs?: unknown }
export interface SlotExtent { lo: number; hi: number }
interface SlotPartTiming {
  start?: unknown;
  duration?: unknown;
  begin?: unknown;
  end?: unknown
}

const finite = (value: unknown, fallback: number) => typeof value === 'number' && Number.isFinite(value) ? value : fallback;
const trackStart = (track: SlotTrack) => Math.max(0, finite(track.startMs, 0));
const trackEnd = (track: SlotTrack) => trackStart(track) + Math.max(1, finite(track.durationMs, 1));

export function partMotionExtent(tracks: readonly SlotTrack[], start: number, duration: number): SlotExtent {
  let lo = start, hi = start + duration;
  for (const track of tracks) {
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
