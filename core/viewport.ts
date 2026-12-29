import { ST } from './state.js';
import { SURFACES_STATE } from './state-surfaces.js';
import { ISLAND_SELECTOR, syncIslandFrame } from './island-frame.js';
import { syncIslandCorner } from './island-corner.js';

const SCENE_W = '--scene-area-w', SCENE_H = '--scene-area-h';
const SCENE_RECT_PROPS = ['--scene-x', '--scene-y', '--scene-w', '--scene-h'] as const;

interface BoxLike {
  left: number;
  top: number;
  width: number;
  height: number
}
export interface SceneRect {
  x: number;
  y: number;
  w: number;
  h: number
}

export const sceneRectFromFrame = (frame: { sx: number; sy: number; sw: number; sh: number } | null, canvas: BoxLike | null, stage: BoxLike | null): SceneRect | null =>
  frame && canvas && stage && stage.width > 1 && stage.height > 1 && frame.sw > 1 && frame.sh > 1
    ? { x: canvas.left - stage.left + frame.sx, y: canvas.top - stage.top + frame.sy, w: frame.sw, h: frame.sh } : null;

export function publishSceneRect(rect: SceneRect | null): boolean {
  const style = typeof document === 'undefined' ? null : document.documentElement?.style as CSSStyleDeclaration | undefined;
  if (!style || typeof style.setProperty !== 'function') return false;
  const read = (name: string) => typeof style.getPropertyValue === 'function' ? style.getPropertyValue(name) : '';
  if (!rect || !(rect.w > 1 && rect.h > 1)) {
    if (typeof style.removeProperty !== 'function' || SCENE_RECT_PROPS.every(p => !read(p))) return false;
    SCENE_RECT_PROPS.forEach(p => style.removeProperty(p));
    return true;
  }
  const next: [string, string][] = [[SCENE_RECT_PROPS[0], Math.round(rect.x) + 'px'], [SCENE_RECT_PROPS[1], Math.round(rect.y) + 'px'], [SCENE_RECT_PROPS[2], Math.max(1, Math.floor(rect.w)) + 'px'], [SCENE_RECT_PROPS[3], Math.max(1, Math.floor(rect.h)) + 'px']];
  if (next.every(([k, v]) => read(k) === v)) return false;
  next.forEach(([k, v]) => style.setProperty(k, v));
  return true;
}

export const sceneAreaActive = (): boolean => typeof document !== 'undefined' && !!document.documentElement?.classList && !!document.body?.classList && document.documentElement.classList.contains('dev-touch');

export function islandBox(): DOMRect | null {
  if (typeof document === 'undefined') return null;
  let list: NodeListOf<Element>;
  try { list = document.querySelectorAll(ISLAND_SELECTOR); } catch (_) { return null; }
  for (let i = 0; i < list.length; i++) {
    const el = list[i] as HTMLElement;
    if (getComputedStyle(el).display === 'none') continue;
    const r = el.getBoundingClientRect();
    if (r.width > 1 && r.height > 1) return r;
  }
  return null;
}

const isSheet = (island: DOMRect, stage: DOMRect) => island.width / stage.width >= island.height / stage.height;
const hasIslandBody = (body: DOMTokenList) => body.contains('config') || body.contains('preview') || body.contains('intro');
export const sceneShown = (): boolean => hasIslandBody(document.body.classList);
const scrimFadePx = () => {
  const px = parseFloat(getComputedStyle(document.body).getPropertyValue('--island-scrim-fade'));
  return Number.isFinite(px) && px > 0 ? px : 0;
};

function writeSceneArea(w: number, h: number): boolean {
  const root = document.documentElement;
  publishSceneRect({ x: 0, y: 0, w, h });
  const ws = Math.max(1, Math.floor(w)) + 'px', hs = Math.max(1, Math.floor(h)) + 'px';
  if (root.style.getPropertyValue(SCENE_W) === ws && root.style.getPropertyValue(SCENE_H) === hs) return false;
  root.style.setProperty(SCENE_W, ws);
  root.style.setProperty(SCENE_H, hs);
  return true;
}

function clearSceneArea(): boolean {
  const root = document.documentElement;
  if (!root.style.getPropertyValue(SCENE_W) && !root.style.getPropertyValue(SCENE_H)) return false;
  root.style.removeProperty(SCENE_W);
  root.style.removeProperty(SCENE_H);
  return true;
}

function clearTouchScene(): boolean {
  const moved = clearSceneArea();
  publishSceneRect(null);
  return moved;
}

export function syncSceneArea(): boolean {
  if (typeof document === 'undefined') return false;
  if (!sceneAreaActive()) return clearSceneArea();
  const stage = document.querySelector('.stage')?.getBoundingClientRect();
  if (!stage || !(stage.width > 1 && stage.height > 1)) return clearTouchScene();
  const island = islandBox();
  if (island) return isSheet(island, stage) ? writeSceneArea(stage.width, island.top - stage.top) : writeSceneArea(island.left - stage.left, stage.height);
  if (!hasIslandBody(document.body.classList)) return clearTouchScene();
  const root = document.documentElement;
  const placement = root.dataset.islandPlacement;
  const size = parseFloat(root.style.getPropertyValue('--island-size'));
  if (!(size > 0)) return clearTouchScene();
  if (placement === 'sidebar') return writeSceneArea(stage.width - size, stage.height);
  if (placement === 'bottombar') return writeSceneArea(stage.width, stage.height - size);
  return clearTouchScene();
}

export function scrimFadeEdge(canvas: DOMRect): { side: 'right' | 'bottom'; at: number } | null {
  if (sceneAreaActive() || typeof document === 'undefined' || !document.body?.classList || !hasIslandBody(document.body.classList)) return null;
  const island = islandBox();
  const stage = document.querySelector('.stage')?.getBoundingClientRect();
  if (!island || !stage?.width) return null;
  const fade = scrimFadePx();
  return isSheet(island, stage) ? { side: 'bottom', at: island.top - canvas.top - fade } : { side: 'right', at: island.left - canvas.left - fade };
}

export function scrimScissor(canvas: Element | null): SceneRect | null {
  if (typeof document === 'undefined' || !canvas) return null;
  const root = document.documentElement?.classList, body = document.body?.classList;
  if (!root || !body || root.contains('dev-touch') || !hasIslandBody(body)) return null;
  const c = canvas.getBoundingClientRect();
  if (!(c.width > 1 && c.height > 1)) return null;
  const island = islandBox();
  const stage = document.querySelector('.stage')?.getBoundingClientRect();
  if (!island || !stage?.width) return null;
  const under = scrimFadePx();
  if (isSheet(island, stage)) {
    const h = Math.max(0, Math.min(c.height, Math.ceil(island.top - c.top + under)));
    return h >= c.height ? null : { x: 0, y: c.height - h, w: c.width, h };
  }
  const w = Math.max(0, Math.min(c.width, Math.ceil(island.left - c.left + under)));
  return w >= c.width ? null : { x: 0, y: 0, w, h: c.height };
}

export function installAppHeight(onApply?: () => void) {
  const vv = window.visualViewport, root = document.documentElement;
  let raf = 0;
  const apply = () => {
    raf = 0;
    const height = (vv?.height ?? window.innerHeight) + 'px';
    const resized = root.style.getPropertyValue('--app-h') !== height;
    root.style.setProperty('--app-h', height);
    root.style.setProperty('--app-top', (vv?.offsetTop ?? 0) + 'px');
    const framed = syncIslandFrame(), cornered = syncIslandCorner();
    if (syncSceneArea() || framed || cornered) ST._resizeDirty = true;
    if (SURFACES_STATE.configOn && onApply) onApply();
    const field = document.activeElement;
    if (resized && field?.matches('input, textarea, [contenteditable="true"]')) field.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  };
  const schedule = () => { if (!raf) raf = requestAnimationFrame(apply); };
  vv?.addEventListener('resize', schedule);
  vv?.addEventListener('scroll', schedule);
  window.addEventListener('resize', schedule);
  window.addEventListener('orientationchange', () => setTimeout(apply, 250));
  apply();
}
