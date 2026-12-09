import { ISLAND_SELECTOR } from './island-frame.js';
import type { IslandPlacement } from './island-frame.js';

type CornerSlot = 'island' | 'header';

export const ISLAND_SLOT_MIN_H = 500;

const HOLD_BAND = 10;

const HOMES: ReadonlyArray<readonly [string, string, string]> = [
  ['cfgCorner', 'cfgTop', 'cfgBar'],
  ['pvCorner', 'pvTop', 'pvIsland'],
  ['introCorner', 'introTop', 'introCol'],
];

let held: CornerSlot | null = null;

export function cornerSlot(islandHeight: number, placement: IslandPlacement | null, current: CornerSlot | null = null): CornerSlot {
  if (!(islandHeight > 0)) return current || 'header';
  if (placement === 'bottombar') return 'header';
  if (islandHeight >= ISLAND_SLOT_MIN_H + HOLD_BAND) return 'island';
  if (islandHeight < ISLAND_SLOT_MIN_H - HOLD_BAND) return 'header';
  return current || (islandHeight >= ISLAND_SLOT_MIN_H ? 'island' : 'header');
}

function islandHeightNow(): number {
  const els = document.querySelectorAll(ISLAND_SELECTOR);
  for (let i = 0; i < els.length; i++) {
    const el = els[i] as HTMLElement;
    if (getComputedStyle(el).display === 'none') continue;
    const r = el.getBoundingClientRect();
    if (r.height > 1) return r.height;
  }
  return 0;
}

export function syncIslandCorner(): boolean {
  if (typeof document === 'undefined') return false;
  const root = document.documentElement;
  const height = islandHeightNow();
  if (!(height > 0) && !held) return false;
  const placement = root.dataset.islandPlacement === 'bottombar' ? 'bottombar' : root.dataset.islandPlacement === 'sidebar' ? 'sidebar' : null;
  const slot = cornerSlot(height, placement, held);
  let moved = false;
  if (root.dataset.cornerSlot !== slot) { root.dataset.cornerSlot = slot; moved = true; }
  held = slot;
  for (const [cornerId, headerId, islandId] of HOMES) {
    const corner = document.getElementById(cornerId);
    const host = document.getElementById(slot === 'header' ? headerId : islandId);
    if (!corner || !host || corner.parentElement === host) continue;
    if (slot === 'header') host.appendChild(corner);
    else host.insertBefore(corner, host.firstElementChild);
    moved = true;
  }
  return moved;
}

export function resetIslandCorner(): void {
  held = null;
  if (typeof document !== 'undefined') delete document.documentElement.dataset.cornerSlot;
}
