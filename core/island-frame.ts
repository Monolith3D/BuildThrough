export type IslandPlacement = 'sidebar' | 'bottombar';

export const ISLAND_SELECTOR = '#pvIsland.island,#cfgBar.island,#introCol.island';
export const ISLAND_HEADER_SELECTOR = '#pvTop.builder-page-top,#cfgTop.builder-page-top,#introTop.builder-page-top';
export type DeviceCategory = 'desktop' | 'tablet' | 'mobile';
type IslandColumns = 'one' | 'two';

const TARGET = 4 / 3;

const ISLAND_SIZE: Record<DeviceCategory, { sidebar: number; bottombar: number }> = {
  desktop: { sidebar: 380, bottombar: 420 },
  tablet:  { sidebar: 430, bottombar: 512 },
  mobile:  { sidebar: 390, bottombar: 422 },
};

const MIN_SCENE_W = 320, MIN_SCENE_H = 240;

const TABLET_SHORT_EDGE = 600;

const SWITCH_MARGIN = 0.08;

const WIDE_ABOVE = 1.06, TALL_BELOW = 0.98;
const ROOMY_ABOVE = 444, CRAMPED_BELOW = 424;

let categoryMemo: DeviceCategory | null = null;
let currentPlacement: IslandPlacement | null = null;
let currentColumns: IslandColumns | null = null;

export function islandColumns(w: number, h: number, current: IslandColumns | null = null): IslandColumns {
  if (!(w > 0) || !(h > 0)) return current || 'one';
  const aspect = w / h;
  if (aspect >= WIDE_ABOVE && w >= ROOMY_ABOVE) return 'two';
  if (aspect <= TALL_BELOW || w <= CRAMPED_BELOW) return 'one';
  return current || 'one';
}

export function deviceCategory(): DeviceCategory {
  if (categoryMemo) return categoryMemo;
  if (typeof window === 'undefined' || typeof document === 'undefined') return 'desktop';
  if (document.documentElement.classList.contains('dev-pointer')) return (categoryMemo = 'desktop');
  let shortEdge = 0;
  try { shortEdge = Math.min(window.screen.width, window.screen.height) || 0; } catch (_ignored) { shortEdge = 0; }
  return (categoryMemo = shortEdge >= TABLET_SHORT_EDGE ? 'tablet' : 'mobile');
}

export interface FrameSolution {
  placement: IslandPlacement;
  size: number;
  scene: { w: number; h: number };
  cost: number;
}

export function aspectCost(w: number, h: number): number {
  if (!(w > 0) || !(h > 0)) return Infinity;
  return Math.abs(Math.log(w / h / TARGET));
}

export function frameCandidates(
  W: number, H: number, category: DeviceCategory = 'desktop',
): Record<IslandPlacement, FrameSolution> {
  const size = ISLAND_SIZE[category] || ISLAND_SIZE.desktop;
  const sidebar: FrameSolution = {
    placement: 'sidebar', size: size.sidebar,
    scene: { w: W - size.sidebar, h: H }, cost: aspectCost(W - size.sidebar, H),
  };
  const bottombar: FrameSolution = {
    placement: 'bottombar', size: size.bottombar,
    scene: { w: W, h: H - size.bottombar }, cost: aspectCost(W, H - size.bottombar),
  };
  if (bottombar.scene.h < MIN_SCENE_H) bottombar.cost = Infinity;
  if (sidebar.scene.w < MIN_SCENE_W) sidebar.cost = Infinity;
  return { sidebar, bottombar };
}

export function solveIslandFrame(W: number, H: number, category: DeviceCategory = 'desktop'): FrameSolution {
  return bestOf(frameCandidates(W, H, category));
}

function headerBandHeight(): number {
  if (typeof document === 'undefined') return 0;
  const els = document.querySelectorAll(ISLAND_HEADER_SELECTOR);
  for (let i = 0; i < els.length; i++) {
    const el = els[i] as HTMLElement;
    if (getComputedStyle(el).display === 'none') continue;
    const h = el.getBoundingClientRect().height;
    if (h > 1) return h;
  }
  return 0;
}

function islandContentBox(): { w: number; h: number } | null {
  if (typeof document === 'undefined') return null;
  const els = document.querySelectorAll(ISLAND_SELECTOR);
  for (let i = 0; i < els.length; i++) {
    const el = els[i] as HTMLElement;
    const cs = getComputedStyle(el);
    if (cs.display === 'none') continue;
    const r = el.getBoundingClientRect();
    if (!(r.width > 1 && r.height > 1)) continue;
    const px = (value: string) => parseFloat(value) || 0;
    const w = r.width - px(cs.paddingLeft) - px(cs.paddingRight) - px(cs.borderLeftWidth) - px(cs.borderRightWidth);
    const h = r.height - px(cs.paddingTop) - px(cs.paddingBottom) - px(cs.borderTopWidth) - px(cs.borderBottomWidth);
    if (w > 1 && h > 1) return { w, h };
  }
  return null;
}

function viewportBox(): { w: number; h: number } {
  const vv = window.visualViewport;
  const w = vv ? vv.width : window.innerWidth;
  const h = (vv ? vv.height : window.innerHeight) - headerBandHeight();
  return { w, h };
}

function shortfall(solution: FrameSolution): number {
  if (solution.cost !== Infinity) return 0;
  const floor = solution.placement === 'sidebar' ? MIN_SCENE_W : MIN_SCENE_H;
  const room = solution.placement === 'sidebar' ? solution.scene.w : solution.scene.h;
  return (floor - room) / floor;
}

function bestOf(candidates: Record<IslandPlacement, FrameSolution>): FrameSolution {
  const { sidebar, bottombar } = candidates;
  if (bottombar.cost !== sidebar.cost) return bottombar.cost < sidebar.cost ? bottombar : sidebar;
  return shortfall(bottombar) <= shortfall(sidebar) ? bottombar : sidebar;
}

export function choosePlacement(
  candidates: Record<IslandPlacement, FrameSolution>,
  held: IslandPlacement | null,
  hold: boolean,
): FrameSolution {
  const best = bestOf(candidates);
  if (!held || held === best.placement) return best;
  const heldSolution = candidates[held];
  if (heldSolution.cost === Infinity) return best;
  if (hold) return heldSolution;
  return heldSolution.cost - best.cost > SWITCH_MARGIN ? best : heldSolution;
}

export function syncIslandFrame(): boolean {
  if (typeof document === 'undefined' || typeof window === 'undefined') return false;
  const root = document.documentElement;
  let moved = false;
  const category = deviceCategory();
  if (root.dataset.device !== category) { root.dataset.device = category; moved = true; }

  const { w, h } = viewportBox();
  if (!(w > 1 && h > 1)) return moved;

  const chosen = choosePlacement(frameCandidates(w, h, category), currentPlacement, false);
  if (root.dataset.islandPlacement !== chosen.placement) {
    root.dataset.islandPlacement = chosen.placement;
    moved = true;
  }
  currentPlacement = chosen.placement;
  const sizePx = Math.max(1, Math.floor(chosen.size)) + 'px';
  if (root.style.getPropertyValue('--island-size') !== sizePx) {
    root.style.setProperty('--island-size', sizePx);
    moved = true;
  }

  const box = islandContentBox();
  if (box || currentColumns) {
    const columns = islandColumns(box ? box.w : 0, box ? box.h : 0, currentColumns);
    if (root.dataset.islandColumns !== columns) { root.dataset.islandColumns = columns; moved = true; }
    currentColumns = columns;
  }
  return moved;
}

export function resetIslandFrame(): void {
  categoryMemo = null;
  currentPlacement = null;
  currentColumns = null;
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  delete root.dataset.device;
  delete root.dataset.islandPlacement;
  delete root.dataset.islandColumns;
  root.style.removeProperty('--island-size');
}
