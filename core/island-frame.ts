export type IslandPlacement = 'sidebar' | 'bottombar';
export type DeviceCategory = 'desktop' | 'tablet' | 'mobile';
type IslandColumns = 'one' | 'two';
export interface FrameSolution {
  placement: IslandPlacement;
  size: number;
  scene: { w: number; h: number };
  cost: number
}

export const ISLAND_SELECTOR = '#pvIsland.island,#cfgBar.island,#introCol.island';
export const ISLAND_HEADER_SELECTOR = '#pvTop.builder-page-top,#cfgTop.builder-page-top,#introTop.builder-page-top';
const TARGET = 4 / 3;
const MIN_SCENE_W = 320;
const MIN_SCENE_H = 240;
const TABLET_SHORT_EDGE = 600;
const SWITCH_MARGIN = 0.08;
const ISLAND_SIZE: Record<DeviceCategory, { sidebar: number; bottombar: number }> = {
  desktop: { sidebar: 380, bottombar: 420 }, tablet: { sidebar: 430, bottombar: 512 }, mobile: { sidebar: 390, bottombar: 422 },
};

let categoryMemo: DeviceCategory | null = null;
let currentPlacement: IslandPlacement | null = null;
let currentColumns: IslandColumns | null = null;

export function islandColumns(w: number, h: number, current: IslandColumns | null = null): IslandColumns {
  if (!(w > 0) || !(h > 0)) return current || 'one';
  const aspect = w / h;
  return aspect >= 1.06 && w >= 444 ? 'two' : aspect <= 0.98 || w <= 424 ? 'one' : current || 'one';
}

export function deviceCategory(): DeviceCategory {
  if (categoryMemo) return categoryMemo;
  if (typeof window === 'undefined' || typeof document === 'undefined') return 'desktop';
  if (document.documentElement.classList.contains('dev-pointer')) return (categoryMemo = 'desktop');
  let shortEdge = 0;
  try { shortEdge = Math.min(window.screen.width, window.screen.height) || 0; } catch (_) {}
  return (categoryMemo = shortEdge >= TABLET_SHORT_EDGE ? 'tablet' : 'mobile');
}

export const aspectCost = (w: number, h: number): number => w > 0 && h > 0 ? Math.abs(Math.log(w / h / TARGET)) : Infinity;

export function frameCandidates(W: number, H: number, category: DeviceCategory = 'desktop'): Record<IslandPlacement, FrameSolution> {
  const size = ISLAND_SIZE[category] || ISLAND_SIZE.desktop;
  const sidebar: FrameSolution = { placement: 'sidebar', size: size.sidebar, scene: { w: W - size.sidebar, h: H }, cost: W - size.sidebar < MIN_SCENE_W ? Infinity : aspectCost(W - size.sidebar, H) };
  const bottombar: FrameSolution = { placement: 'bottombar', size: size.bottombar, scene: { w: W, h: H - size.bottombar }, cost: H - size.bottombar < MIN_SCENE_H ? Infinity : aspectCost(W, H - size.bottombar) };
  return { sidebar, bottombar };
}

const shortfall = (s: FrameSolution): number => s.cost !== Infinity ? 0 : s.placement === 'sidebar' ? (MIN_SCENE_W - s.scene.w) / MIN_SCENE_W : (MIN_SCENE_H - s.scene.h) / MIN_SCENE_H;
const bestOf = ({ sidebar, bottombar }: Record<IslandPlacement, FrameSolution>): FrameSolution =>
  bottombar.cost !== sidebar.cost ? (bottombar.cost < sidebar.cost ? bottombar : sidebar) : shortfall(bottombar) <= shortfall(sidebar) ? bottombar : sidebar;

export const solveIslandFrame = (W: number, H: number, category: DeviceCategory = 'desktop'): FrameSolution => bestOf(frameCandidates(W, H, category));

export function choosePlacement(candidates: Record<IslandPlacement, FrameSolution>, held: IslandPlacement | null, hold: boolean): FrameSolution {
  const best = bestOf(candidates);
  if (!held || held === best.placement) return best;
  const heldSolution = candidates[held];
  return heldSolution.cost === Infinity ? best : hold || heldSolution.cost - best.cost <= SWITCH_MARGIN ? heldSolution : best;
}

function headerBandHeight(): number {
  if (typeof document === 'undefined') return 0;
  for (const node of document.querySelectorAll(ISLAND_HEADER_SELECTOR)) {
    const el = node as HTMLElement;
    if (getComputedStyle(el).display === 'none') continue;
    const h = el.getBoundingClientRect().height;
    if (h > 1) return h;
  }
  return 0;
}

function islandContentBox(): { w: number; h: number } | null {
  if (typeof document === 'undefined') return null;
  for (const node of document.querySelectorAll(ISLAND_SELECTOR)) {
    const el = node as HTMLElement, cs = getComputedStyle(el);
    if (cs.display === 'none') continue;
    const r = el.getBoundingClientRect(), px = (v: string) => parseFloat(v) || 0;
    const w = r.width - px(cs.paddingLeft) - px(cs.paddingRight) - px(cs.borderLeftWidth) - px(cs.borderRightWidth);
    const h = r.height - px(cs.paddingTop) - px(cs.paddingBottom) - px(cs.borderTopWidth) - px(cs.borderBottomWidth);
    if (r.width > 1 && r.height > 1 && w > 1 && h > 1) return { w, h };
  }
  return null;
}

export function syncIslandFrame(): boolean {
  if (typeof document === 'undefined' || typeof window === 'undefined') return false;
  const root = document.documentElement, category = deviceCategory();
  let moved = false;
  if (root.dataset.device !== category) {
    root.dataset.device = category;
    moved = true;
  }
  const vv = window.visualViewport;
  const w = vv ? vv.width : window.innerWidth;
  const h = (vv ? vv.height : window.innerHeight) - headerBandHeight();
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
    if (root.dataset.islandColumns !== columns) {
      root.dataset.islandColumns = columns;
      moved = true;
    }
    currentColumns = columns;
  }
  return moved;
}

export function resetIslandFrame(): void {
  categoryMemo = currentPlacement = currentColumns = null;
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  delete root.dataset.device;
  delete root.dataset.islandPlacement;
  delete root.dataset.islandColumns;
  root.style.removeProperty('--island-size');
}
