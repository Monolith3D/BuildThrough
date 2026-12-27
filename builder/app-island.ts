import { PLAYER_STATE } from '../core/state-player.js';
import { CURSOR_STATE } from '../core/state-cursor.js';
import { SURFACES_STATE } from '../core/state-surfaces.js';
import { pages } from '../core/state-guide.js';
import { setDrawerOpen } from '../core/primitives.js';
import { $, readerSurfaces } from './app.js';
import { trackerListEl } from './app-tracker.js';
import { manualJobsActive } from './app-playback.js';

let _transportEndApplied: boolean | null = null, _transportStartApplied: boolean | null = null;
let _stageEndApplied: boolean | null = null, _stageEndPending: boolean | null = null;
let stageEndShown = '', tallCard = { wide: 0, high: 0 };
let stageEndClearToken = 0;
let islandScrollToken = 0;
let islandFollowToken = 0;
let islandStageEndAt: readonly [HTMLElement, number] | null = null, listAt = 0;

export const stepStill = (index: number): boolean => SURFACES_STATE.builderPreview && pages()[index]?.moving.length === 0;

function spent(dir: 1 | -1, played: boolean): boolean {
  const { cur } = CURSOR_STATE;
  return SURFACES_STATE.builderPreview && pages()[cur + dir]?.stage !== pages()[cur]?.stage && (played || stepStill(cur)) && !manualJobsActive();
}
const nextExhausted = (): boolean => spent(1, CURSOR_STATE.t >= 0.999);
const prevExhausted = (): boolean => spent(-1, CURSOR_STATE.t <= 0.001);
function syncTransportButton(id: string, off: boolean, applied: boolean | null): boolean | null {
  if (off === applied) return applied;
  const btn = $(id);
  if (btn instanceof HTMLButtonElement) {
    btn.disabled = off;
    if (off) btn.classList.remove('shortcut-pressed');
  }
  return off;
}

const STAGE_END_DRAWER_MS = 340;
export const stageEndReducedMotion = (): boolean => window.matchMedia('(prefers-reduced-motion: reduce)').matches;
function stageEndDrawerAnimate(): boolean { return !!PLAYER_STATE.animOn && !stageEndReducedMotion(); }
function setStageEndDrawer(host: HTMLElement, open: boolean, animate: boolean): void {
  setDrawerOpen(host, open, { animate, collapsedClass: 'pvcollapsed', noanimClass: 'pvnoanim', duration: STAGE_END_DRAWER_MS });
}
export function clearStageEndBlock(): void {
  const host = $('pvNext');
  stageEndShown = '';
  if (!host) return;
  const animate = stageEndDrawerAnimate();
  setStageEndDrawer(host, false, animate);
  islandFollowToken++;
  const restoring = closeIslandStageEnd(animate), token = ++stageEndClearToken;
  const done = () => {
    if (stageEndClearToken !== token || stageEndShown) return;
    host.replaceChildren();
    if (restoring) {
      $('pvIsland')?.classList.remove('nextopen');
      islandStageEndAt = null;
    }
  };
  if (animate) setTimeout(done, STAGE_END_DRAWER_MS + 60); else done();
}
function syncStageEndBlock(end: boolean): void {
  const host = $('pvNext');
  if (!host) return;
  const next = end && SURFACES_STATE.builderPreview ? readerSurfaces.nextStageTile() : null;
  if (!next) {
    if (stageEndShown) clearStageEndBlock();
    return;
  }
  if (stageEndShown === next.name) return;
  const kicker = document.createElement('div');
  kicker.className = 'island-kicker t-kicker';
  kicker.textContent = 'Next stage';
  host.replaceChildren(kicker, next.tile);
  stageEndShown = next.name;
  tallCard = { wide: 0, high: 0 };
  pickNextCard();
  setStageEndDrawer(host, true, stageEndDrawerAnimate());
  showStageEnd(stageEndDrawerAnimate(), false, true);
}
function settleStageEnd(): void {
  const pending = _stageEndPending;
  _stageEndPending = null;
  if (pending == null) return;
  const end = nextExhausted();
  if (end !== pending || end === _stageEndApplied) return;
  _stageEndApplied = end;
  document.body.classList.toggle('stage-end', end);
  syncStageEndBlock(end);
}
export function syncTransportEnd(): void {
  const end = nextExhausted();
  if (end !== _stageEndApplied && _stageEndPending !== end) {
    _stageEndPending = end;
    if (typeof requestAnimationFrame === 'function') requestAnimationFrame(settleStageEnd); else settleStageEnd();
  }
  _transportEndApplied = syncTransportButton('next', end, _transportEndApplied);
  _transportStartApplied = syncTransportButton('prev', prevExhausted(), _transportStartApplied);
}

const ISLAND_FOLLOW_SETTLE_MS = 60;
const STAGE_END_LIST_PX = 84, BODY_LEAST_PX = 98, NEXT_CARD_EDGE_PX = 15;
const oneScroll = (): boolean => !!$('pvIsland')?.classList.contains('onescroll');
const islandSizes = typeof ResizeObserver === 'function' ? new ResizeObserver(entries => {
  const was = oneScroll();
  islandScroller();
  const turned = was !== oneScroll() || entries.some(({ target }) => target.id === 'pvMiddle'), drawer = $('pvDrawer'), next = $('pvNext');
  if (!turned && entries.every(({ target }) => target === drawer || (target === next && next.style.height))) return;
  if (stageEndShown) showStageEnd(false, !turned); else if (drawer && playMoreOpen()) revealDrawerBlock(drawer, false);
}) : null;
let following = true;
const letGo = (event: Event): void => { if (!(event instanceof KeyboardEvent) || /^(Arrow(Up|Down)|Page(Up|Down)|Home|End|Tab)$/.test(event.key)) following = false; };
const roomUnderStep = (middle: HTMLElement, body: HTMLElement): number => {
  const { top, height } = middle.getBoundingClientRect();
  return top + height - middle.scrollTop - body.getBoundingClientRect().top;
};
function pickNextCard(): void {
  const island = $('pvIsland'), middle = $('pvMiddle'), body = $('pvBody'), kicker = $('pvNext')?.firstElementChild, card = kicker?.nextElementSibling;
  if (!island || !middle || !body || !kicker || !card) return;
  if (tallCard.wide !== body.clientWidth) {
    const probe = card.cloneNode(true) as Element;
    island.classList.remove('nextsmall');
    kicker.after(probe);
    tallCard = { wide: body.clientWidth, high: probe.getBoundingClientRect().bottom - kicker.getBoundingClientRect().top + NEXT_CARD_EDGE_PX };
    probe.remove();
  }
  island.classList.toggle('nextsmall', tallCard.high > roomUnderStep(middle, body) + 1);
}
function islandScroller(): HTMLElement | null {
  const middle = $('pvMiddle'), body = $('pvBody'), drawer = $('pvDrawer');
  if (!middle || !body || !drawer) return null;
  for (const el of [middle, $('pvInstalls'), $('pvDesc'), trackerListEl(), $('pvNext'), drawer]) if (el) islandSizes?.observe(el);
  for (const by of ['wheel', 'touchmove', 'keydown']) middle.addEventListener(by, letGo, { passive: true });
  const least = playMoreOpen() ? drawer.scrollHeight : stageEndShown ? $('pvNext')?.scrollHeight ?? 0 : Math.min(BODY_LEAST_PX, body.scrollHeight);
  const one = middle.clientHeight > 0 && least > roomUnderStep(middle, body) + 1, was = oneScroll();
  if (one && !was) listAt = body.scrollTop;
  $('pvIsland')?.classList.toggle('onescroll', one);
  if (one !== was) middle.scrollTop = 0;
  if (was && !one) body.scrollTop = listAt;
  return one ? middle : body;
}
export const followInstructions = (): void => { following = true; };
export function showInstruction(row: HTMLElement): void {
  if (following && !playMoreOpen() && islandScroller() && oneScroll()) row.scrollIntoView({ block: 'nearest', behavior: stageEndReducedMotion() ? 'auto' : 'smooth' });
}
export function showStepFromTop(): void {
  followInstructions();
  const body = islandScroller();
  if (!body || !oneScroll() || playMoreOpen()) return;
  islandScrollToken++;
  islandFollowToken++;
  islandStageEndAt = null;
  body.scrollTop = 0;
}
function islandRevealTop(body: HTMLElement, top: number, height: number): number | null {
  const box = body.clientHeight;
  const at = body.scrollTop;
  const max = Math.max(0, body.scrollHeight - box);
  const raw = height >= box || top < at ? top : top + height > at + box ? top + height - box : at;
  const want = Math.max(0, Math.min(max, raw));
  return Math.abs(want - at) < 0.5 ? null : want;
}
function islandScrollTo(body: HTMLElement, top: number, duration: number): void {
  const token = ++islandScrollToken, from = body.scrollTop;
  if (!(duration > 0) || typeof requestAnimationFrame !== 'function') {
    body.scrollTop = top;
    return;
  }
  const t0 = performance.now();
  const tick = () => {
    if (token !== islandScrollToken) return;
    const q = Math.min(1, (performance.now() - t0) / duration);
    body.scrollTop = from + (top - from) * (1 - Math.pow(1 - q, 3));
    if (q < 1) requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}
export function revealIslandSpan(host: HTMLElement, top: number, height: number, duration: number): void {
  const body = islandScroller();
  if (!body || !host.getClientRects().length) return;
  const want = islandRevealTop(body, host.getBoundingClientRect().top - body.getBoundingClientRect().top + body.scrollTop + top, height);
  if (want != null) islandScrollTo(body, want, duration);
}
export function revealTrackerRows(names: readonly string[], duration: number): void {
  const list = trackerListEl();
  if (!list || !names.length || !islandScroller() || oneScroll()) return;
  const rows = [...list.children].filter((el): el is HTMLElement => el instanceof HTMLElement && names.includes(el.dataset.part || ''));
  if (!rows.length) return;
  const top = Math.min(...rows.map(el => el.offsetTop));
  const bottom = Math.max(...rows.map(el => el.offsetTop + el.offsetHeight));
  revealIslandSpan(list, top, bottom - top, duration);
}
const heightWith = (el: HTMLElement | null, inner = el?.scrollHeight ?? 0): number => {
  if (!el) return 0;
  const { marginTop, marginBottom, borderTopWidth, borderBottomWidth } = getComputedStyle(el);
  return [marginTop, marginBottom, borderTopWidth, borderBottomWidth].reduce((sum, own) => sum + (parseFloat(own) || 0), inner);
};
function giveListRoom(island: HTMLElement, fits: boolean, gap: string): void {
  island.classList.toggle('nextroom', fits);
  island.style.setProperty('--stage-end-gap', gap);
}
function showStageEnd(animate: boolean, resized = false, fresh = false): void {
  const island = $('pvIsland'), host = $('pvNext'), list = $('pvTracker'), drawer = $('pvDrawer');
  if (!island || !host || !stageEndShown) return;
  pickNextCard();
  const body = islandScroller();
  if (!body) return;
  if (!island.classList.contains('nextopen')) islandStageEndAt = [body, body.scrollTop];
  const had = island.classList.contains('nextroom'), below = body.scrollHeight - body.clientHeight - body.scrollTop;
  island.classList.add('nextopen');
  if (fresh && list) {
    giveListRoom(island, true, '');
    list.scrollTop = 0;
  }
  giveListRoom(island, false, '0px');
  const more = playMoreOpen(), room = body.clientHeight - heightWith(host) - (more ? heightWith(drawer) : 0), fits = room - heightWith(list, 0) >= Math.min(STAGE_END_LIST_PX, list?.scrollHeight ?? 0);
  giveListRoom(island, fits, fits ? '' : Math.max(0, room) + 'px');
  if (!resized || (had && !fits) || below < 2) revealDrawerBlock(more && drawer ? drawer : host, animate);
}
function closeIslandStageEnd(animate: boolean): boolean {
  const island = $('pvIsland'), body = islandScroller();
  if (!island || !body || !island.classList.contains('nextopen')) return false;
  giveListRoom(island, false, '');
  if (islandStageEndAt?.[0] === body) islandScrollTo(body, islandStageEndAt[1], animate ? STAGE_END_DRAWER_MS : 0);
  return true;
}
function revealDrawerBlock(host: HTMLElement, animate: boolean): void {
  islandScrollToken++;
  const reveal = () => { revealIslandSpan(host, 0, host.getBoundingClientRect().height, 0); };
  if (!animate || typeof requestAnimationFrame !== 'function') {
    reveal();
    return;
  }
  const token = ++islandFollowToken;
  const until = performance.now() + STAGE_END_DRAWER_MS + ISLAND_FOLLOW_SETTLE_MS;
  const tick = () => {
    if (token !== islandFollowToken) return;
    reveal();
    if (performance.now() < until) requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}

export const playMoreOpen = (): boolean => !!$('pvIsland')?.classList.contains('moreopen');
export function setPlayMore(open: boolean, animate = true): void {
  $('pvIsland')?.classList.toggle('moreopen', open);
  $('pvMore')?.setAttribute('aria-expanded', open ? 'true' : 'false');
  const drawer = $('pvDrawer');
  if (!drawer) return;
  const move = animate && stageEndDrawerAnimate();
  setStageEndDrawer(drawer, open, move);
  if (stageEndShown) showStageEnd(move); else if (open) revealDrawerBlock(drawer, move); else islandFollowToken++;
}
export const togglePlayMore = (): void => { setPlayMore(!playMoreOpen()); };
