import * as THREE from 'three';
import { PLAYER_STATE, setPlayer } from '../core/state-player.js';
import { CURSOR_STATE } from '../core/state-cursor.js';
import { SURFACES_STATE } from '../core/state-surfaces.js';
import { MODEL_STATE } from '../core/state-model.js';
import { currentPage, pages } from '../core/state-guide.js';
import { at } from '../core/checked.js';
import type { BuildPage } from '../core/guide.js';
import { REACHED } from '../core/motion.js';
import { heldUnit, spanOf, unitAt, unitsOf } from '../core/page-player.js';
import { builderCalloutName, manualPartName } from '../core/callout-name.js';
import { copiesRevision, copyRows } from '../core/copies.js';
import { setPartHighlight } from '../core/appearance.js';
import { returnToSharedFinish, takeOwnFinish } from '../core/part-mesh.js';
import { $ } from './app.js';
import { invalidate, requestBuilderFrame } from './app-frame-loop.js';
import { onTrackerBomArrived, trackerForgetDecorated, trackerIntroducedRows, trackerIsAssembly, trackerRowDecorate } from './app-tracker.js';
import { TRACKER_SINGLE_COUNT, namedParts, trackerLegendCopies, trackerLegendRows, trackerParts } from '../core/stage-tracker.js';
import { type ManualMotionJob, manualJobsActive, rewinding } from './app-playback.js';
import { displayedStep } from './app-stage-nav.js';
import { followInstructions, showInstruction } from './app-island.js';

export interface HighlightUnit { keys: string[]; win: [number, number]; name: string }
let _hlHold: HighlightUnit | null = null;
let _installsBomHooked = false;
let _installsMarked = -1;
let _litCopies = -1;

const shownPage = (): BuildPage | null => SURFACES_STATE.builderPreview ? currentPage() : null;

const calloutOn = (page: BuildPage, keys: readonly string[]): string => builderCalloutName(page, keys, pages()[displayedStep(page.index)]);

export function rebuildUnits(): void {
  const page = shownPage(), next = page ? pages()[page.index + 1] : undefined;
  const units = page ? unitsOf(page, namedParts(page)).map((unit): HighlightUnit => ({ ...unit, name: calloutOn(page, unit.keys) })) : [];
  setPlayer('hlUnits', units);
  if (units.length) setPlayer('annoSpan', spanOf(page));
  _hlHold = next && next.stage === page?.stage ? heldUnit(units, unitsOf(next, namedParts(next)), PLAYER_STATE.annoSpan || 1, REACHED) : null;
  paintInstalls();
}

function paintInstalls(): void {
  if (!_installsBomHooked) {
    _installsBomHooked = true;
    onTrackerBomArrived(() => {
      const page = shownPage();
      if (!page) return;
      for (const unit of PLAYER_STATE.hlUnits) unit.name = calloutOn(page, unit.keys);
      paintInstalls();
    });
  }
  const installs = $('pvInstalls');
  if (!installs) return;
  const rows = renderInstalls(installs, PLAYER_STATE.hlUnits);
  installs.classList.toggle('on', SURFACES_STATE.builderPreview && rows > 0);
}

function legendParts(label: string): { count: string; name: string } {
  const m = /^(\d+x)\s+(.+)$/.exec(label || '');
  return m ? { count: at(m, 1), name: at(m, 2) } : { count: '', name: label || '' };
}

function installsRowEl(count: string, label: string, keys: readonly string[], contentsId = ''): HTMLElement {
  const el = Object.assign(document.createElement('div'), { className: 'pvInstalls-row' });
  const dot = Object.assign(document.createElement('span'), { className: 'pvInstalls-dot' });
  dot.setAttribute('aria-hidden', 'true');
  const name = Object.assign(document.createElement('span'), { className: 'pvtrack-nm pvPart' });
  name.append(document.createTextNode(label));
  el.append(dot, Object.assign(document.createElement('span'), { className: 'pvtrack-n', textContent: count || TRACKER_SINGLE_COUNT }), name);
  trackerRowDecorate(el, keys, contentsId);
  return el;
}

function renderInstalls(host: HTMLElement, units: readonly HighlightUnit[]): number {
  trackerForgetDecorated();
  const rows: HTMLElement[] = [], page = shownPage();
  trackerIntroducedRows(CURSOR_STATE.cur).forEach(row => {
    const parts = trackerParts(row.name, row.count);
    const el = installsRowEl(parts.count, parts.name, row.keys, row.assembly ? 'intro:' + CURSOR_STATE.cur + ':' + row.name : '');
    el.classList.add('pvInstalls-intro');
    rows.push(el);
  });
  const legend = trackerLegendRows(units.map(u => {
    const p = legendParts(u.name);
    return { name: p.name, count: p.count ? Number.parseInt(p.count, 10) : 1, keys: u.keys, assembly: trackerIsAssembly(u.keys) };
  }));
  trackerLegendCopies(page ? copyRows(page, manualPartName) : [], legend).forEach(row => {
    const el = installsRowEl(row.count, row.name, row.keys);
    el.classList.add('pvInstalls-intro');
    rows.push(el);
  });
  legend.forEach(row => {
    const el = installsRowEl(row.count + 'x', row.name, row.keys, row.assembly ? 'legend:' + CURSOR_STATE.cur + ':' + row.units[0] : '');
    el.dataset.unit = row.units.join(' ');
    rows.push(el);
  });
  host.replaceChildren(...rows);
  _installsMarked = -1;
  return rows.length;
}

function installsIndex(unit: HighlightUnit | null | undefined): number {
  if (!unit) return -1;
  const units = PLAYER_STATE.hlUnits, own = units.indexOf(unit);
  return own >= 0 ? own : units.findIndex(e => e.win[0] === unit.win[0] && unit.keys.some(key => e.keys.includes(key)));
}

function markInstalls(index: number, pulse: number): void {
  const installs = $('pvInstalls');
  if (!installs) return;
  installs.style.setProperty('--pv-pulse', index >= 0 ? pulse.toFixed(3) : '0');
  if (index === _installsMarked) return;
  _installsMarked = index;
  installs.querySelectorAll<HTMLElement>('.pvInstalls-row').forEach(row => {
    const on = index >= 0 && (row.dataset.unit || '').split(' ').includes(String(index));
    row.classList.toggle('named', on);
    if (on) row.setAttribute('aria-current', 'true'); else row.removeAttribute('aria-current');
    if (on) showInstruction(row);
  });
}

export function followInstalls(): void {
  _installsMarked = -1;
  followInstructions();
}

const setKeyHighlight = (key: string, iv: number): void => {
  MODEL_STATE.registry.get(key)?.meshes.forEach((m: THREE.Mesh) => {
    if (iv > 0) takeOwnFinish(m);
    for (const mat of [m.material].flat()) if (mat instanceof THREE.MeshStandardMaterial) setPartHighlight(mat, iv);
    returnToSharedFinish(m);
  });
};

export function clearMoveHighlight(): void {
  PLAYER_STATE._hlPrev?.forEach((_iv: number, k: string) => setKeyHighlight(k, 0));
  PLAYER_STATE._fade?.forEach((_v: number, k: string) => setKeyHighlight(k, 0));
  setPlayer('_hlPrev', new Map());
  setPlayer('_fade', new Map());
  _hlHold = null;
  markInstalls(-1, 0);
}

export function updateMoveHighlight(): void {
  const want = new Map<string, number>();
  const now = performance.now();
  const pulse = 0.5 + 0.5 * Math.max(0, Math.sin(now / 170));
  let barName = '';
  let barIv = 0;
  let barUnit: HighlightUnit | null = null;
  const live = SURFACES_STATE.builderPreview;
  const inPv = live && !PLAYER_STATE.pvTrans && !PLAYER_STATE.camTween;
  const pick = (unit: HighlightUnit, keys: readonly string[] = unit.keys): void => {
    keys.forEach((k: string) => want.set(k, pulse));
    barName = unit.name || '';
    barUnit = unit;
    barIv = pulse;
  };
  if (inPv && manualJobsActive()) PLAYER_STATE.manualJobs.filter((j: ManualMotionJob) => j.step === CURSOR_STATE.cur).forEach((j: ManualMotionJob) => pick(j, j.highlightKeys || j.keys || []));
  else if (inPv && CURSOR_STATE.t < REACHED && PLAYER_STATE.hlUnits?.length && !rewinding()) {
    const target = unitAt(PLAYER_STATE.hlUnits, CURSOR_STATE.t * (PLAYER_STATE.annoSpan || 1));
    if (target) pick(target);
  }
  else if (live && CURSOR_STATE.t >= REACHED && _hlHold && !manualJobsActive()) pick(_hlHold);
  PLAYER_STATE._hlPrev.forEach((_iv: number, k: string) => {
    if (!want.has(k) && !PLAYER_STATE._fade.has(k)) PLAYER_STATE._fade.set(k, now);
  });
  PLAYER_STATE._fade.forEach((st: number, k: string) => {
    const f = want.has(k) ? 0 : 1 - (now - st) / 150;
    if (f <= 0) PLAYER_STATE._fade.delete(k);
    else want.set(k, pulse * f);
  });
  markInstalls(barName ? installsIndex(barUnit) : -1, barIv);
  const lit = PLAYER_STATE._hlPrev, redrawn = _litCopies !== copiesRevision(), changed = [...want].filter(([k, iv]) => redrawn || lit.get(k) !== iv), gone = [...lit.keys()].filter(k => !want.has(k));
  for (const [k, iv] of changed) setKeyHighlight(k, iv);
  for (const k of gone) setKeyHighlight(k, 0);
  setPlayer('_hlPrev', want);
  _litCopies = copiesRevision();
  if (changed.length || gone.length) invalidate(); else if (want.size) requestBuilderFrame();
}
