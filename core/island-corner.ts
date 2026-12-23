import { ISLAND_SELECTOR, type IslandPlacement } from './island-frame.ts';

type CornerSlot = 'island' | 'header';
export const ISLAND_SLOT_MIN_H = 500;
const HOLD_BAND = 10;
const HOMES: ReadonlyArray<readonly [string, string, string]> = [['cfgCorner', 'cfgTop', 'cfgBar'], ['pvCorner', 'pvTop', 'pvIsland'], ['introCorner', 'introTop', 'introCol']];
let held: CornerSlot | null = null;

export function cornerSlot(islandHeight: number, placement: IslandPlacement | null, current: CornerSlot | null = null): CornerSlot {
  if (!(islandHeight > 0)) return current || 'header';
  if (placement === 'bottombar' || islandHeight < ISLAND_SLOT_MIN_H - HOLD_BAND) return 'header';
  if (islandHeight >= ISLAND_SLOT_MIN_H + HOLD_BAND) return 'island';
  return current || (islandHeight >= ISLAND_SLOT_MIN_H ? 'island' : 'header');
}

function islandHeightNow(): number {
  for (const node of document.querySelectorAll(ISLAND_SELECTOR)) {
    const el = node as HTMLElement;
    if (getComputedStyle(el).display === 'none') continue;
    const h = el.getBoundingClientRect().height;
    if (h > 1) return h;
  }
  return 0;
}

export function syncIslandCorner(): boolean {
  if (typeof document === 'undefined') return false;
  const root = document.documentElement, height = islandHeightNow();
  if (!(height > 0) && !held) return false;
  const raw = root.dataset.islandPlacement, placement = raw === 'bottombar' || raw === 'sidebar' ? raw : null;
  const slot = cornerSlot(height, placement, held);
  let moved = root.dataset.cornerSlot !== slot;
  if (moved) root.dataset.cornerSlot = slot;
  held = slot;
  for (const [cornerId, headerId, islandId] of HOMES) {
    const corner = document.getElementById(cornerId);
    const host = document.getElementById(slot === 'header' ? headerId : islandId);
    if (!corner || !host || corner.parentElement === host) continue;
    if (slot === 'header') host.appendChild(corner); else host.insertBefore(corner, host.firstElementChild);
    moved = true;
  }
  return moved;
}

export function resetIslandCorner(): void {
  held = null;
  if (typeof document !== 'undefined') delete document.documentElement.dataset.cornerSlot;
}
