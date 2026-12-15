import * as THREE from 'three';
import { PLAYER_STATE, setPlayer } from '../core/state-player.js';
import { CURSOR_STATE } from '../core/state-cursor.js';
import { SURFACES_STATE } from '../core/state-surfaces.js';
import { SEQUENCE_STATE } from '../core/state-sequence.js';
import { MODEL_STATE } from '../core/state-model.js';
import { at } from '../core/checked.js';
import { consumerStepTiming } from '../core/consumer-player.js';
import { HIGHLIGHT_END_T, activeHighlightUnit, heldHighlightUnit, playbackSubstepUnits } from '../core/playback-units.js';
import { builderCalloutName, manualPartName } from '../core/callout-name.js';
import { narrationCalloutRows } from '../core/narration-duplicates.js';
import { selEmissive, setPartHighlight } from '../core/appearance.js';
import { meshInBuild, stepInvolved, stepMotionInvolved } from '../core/sequence.js';
import { stepHasResolvedFaceHighlights } from '../core/scoped-operations.js';
import { $ } from './app.js';
import { invalidate } from './app-frame-loop.js';
import { onTrackerBomArrived, trackerAttachContents, trackerForgetDecorated, trackerIntroducedRows, trackerIsAssembly, trackerKeysContents, trackerRowDecorate } from './app-tracker.js';
import { TRACKER_SINGLE_COUNT, trackerLegendCopies, trackerLegendRows, trackerParts } from '../core/stage-tracker.js';
import { type ManualMotionJob, manualJobsActive, rewinding } from './app-playback.js';
import { displayedStep, chainNext, adjacentPreviewStep } from './app-stage-nav.js';

export interface HighlightUnit { keys: string[]; win: [number, number]; name: string }
let _hlHold: HighlightUnit | null = null;
let _installsBomHooked = false;
let _installsMarked = -1;

function previewStepKeys(index: number): string[] {
  const step = SEQUENCE_STATE.SEQ?.steps?.[index];
  if (!step || CURSOR_STATE.previewVariant == null) return [];
  try {
    const moving = stepMotionInvolved(step, CURSOR_STATE.previewVariant);
    return moving.length || stepHasResolvedFaceHighlights(step, MODEL_STATE.BUILD) ? moving : stepInvolved(step, CURSOR_STATE.previewVariant);
  } catch (_) { return []; }
}

function highlightHold(): HighlightUnit | null {
  if (!SURFACES_STATE.builderPreview || CURSOR_STATE.previewVariant == null || !PLAYER_STATE.hlUnits.length) return null;
  const next = chainNext(CURSOR_STATE.cur) ?? adjacentPreviewStep(1);
  if (next == null) return null;
  const keys = previewStepKeys(next);
  try {
    return heldHighlightUnit(PLAYER_STATE.hlUnits, keys.length ? playbackSubstepUnits(next, CURSOR_STATE.previewVariant, keys) : [], PLAYER_STATE.annoSpan || 1);
  } catch (_) {
    return null;
  }
}

export function rebuildUnits(): void {
  setPlayer('hlUnits', []);
  const keys = previewStepKeys(CURSOR_STATE.cur);
  if (keys.length) {
    const T = consumerStepTiming(CURSOR_STATE.cur);
    const head = displayedStep(CURSOR_STATE.cur);
    setPlayer('annoSpan', T.span);
    setPlayer('hlUnits', playbackSubstepUnits(CURSOR_STATE.cur, CURSOR_STATE.previewVariant, keys).map(({ keys: unitKeys, win }): HighlightUnit => ({ keys: unitKeys, win, name: builderCalloutName(SEQUENCE_STATE.SEQ, head, unitKeys, CURSOR_STATE.cur) })));
  }
  _hlHold = highlightHold();
  paintInstalls();
}

function paintInstalls(): void {
  if (!_installsBomHooked) {
    _installsBomHooked = true;
    onTrackerBomArrived(() => {
      if (SURFACES_STATE.builderPreview) paintInstalls();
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

function installsRowEl(count: string, label: string, keys: readonly string[]): HTMLElement {
  const el = Object.assign(document.createElement('div'), { className: 'pvInstalls-row' });
  const dot = Object.assign(document.createElement('span'), { className: 'pvInstalls-dot' });
  dot.setAttribute('aria-hidden', 'true');
  const name = Object.assign(document.createElement('span'), { className: 'pvtrack-nm pvPart' });
  name.append(document.createTextNode(label));
  el.append(dot, Object.assign(document.createElement('span'), { className: 'pvtrack-n', textContent: count || TRACKER_SINGLE_COUNT }), name);
  trackerRowDecorate(el, keys);
  return el;
}

function renderInstalls(host: HTMLElement, units: readonly HighlightUnit[]): number {
  trackerForgetDecorated();
  const rows: HTMLElement[] = [];
  trackerIntroducedRows(CURSOR_STATE.cur).forEach(row => {
    const parts = trackerParts(row.name, row.count);
    const el = installsRowEl(parts.count, parts.name, row.keys);
    el.classList.add('pvInstalls-intro');
    if (row.assembly) trackerAttachContents(el, () => trackerKeysContents(row.keys), 'intro:' + CURSOR_STATE.cur + ':' + row.name);
    rows.push(el);
  });
  const legend = trackerLegendRows(units.map(u => {
    const p = legendParts(u.name);
    return { name: p.name, count: p.count ? Number.parseInt(p.count, 10) : 1, keys: u.keys, assembly: trackerIsAssembly(u.keys) };
  }));
  trackerLegendCopies(narrationCalloutRows(SEQUENCE_STATE.SEQ, CURSOR_STATE.cur, manualPartName, key => MODEL_STATE.registry.get(key)?.meshes.some(mesh => meshInBuild(key, mesh)) ?? false), legend).forEach(row => {
    const el = installsRowEl(row.count, row.name, row.keys);
    el.classList.add('pvInstalls-intro');
    rows.push(el);
  });
  legend.forEach(row => {
    const el = installsRowEl(row.count + 'x', row.name, row.keys);
    el.dataset.unit = row.units.join(' ');
    if (row.assembly) trackerAttachContents(el, () => trackerKeysContents(row.keys), 'legend:' + CURSOR_STATE.cur + ':' + row.units[0]);
    rows.push(el);
  });
  host.replaceChildren(...rows);
  _installsMarked = -1;
  return rows.length;
}

function installsIndex(unit: HighlightUnit | null | undefined): number {
  if (!unit) return -1;
  const units = PLAYER_STATE.hlUnits, own = units.indexOf(unit);
  return own >= 0 ? own : units.findIndex(e => e.name === unit.name && e.win[0] === unit.win[0]);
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
  });
}

const setKeyHighlight = (key: string, iv: number): void => {
  MODEL_STATE.registry.get(key)?.meshes.forEach((m: THREE.Mesh) => (Array.isArray(m.material) ? m.material : [m.material]).forEach((mat: THREE.Material) => {
    if (mat instanceof THREE.MeshStandardMaterial) setPartHighlight(mat, iv);
  }));
};

export function clearMoveHighlight(): void {
  PLAYER_STATE._hlPrev?.forEach((k: string) => setKeyHighlight(k, 0));
  PLAYER_STATE._fade?.forEach((_v: number, k: string) => setKeyHighlight(k, 0));
  setPlayer('_hlPrev', new Set());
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
  const live = SURFACES_STATE.builderPreview && CURSOR_STATE.previewVariant != null;
  const inPv = live && !PLAYER_STATE.pvTrans && !PLAYER_STATE.camTween;
  const pick = (unit: HighlightUnit, keys: readonly string[] = unit.keys): void => {
    keys.forEach((k: string) => want.set(k, pulse));
    barName = unit.name || '';
    barUnit = unit;
    barIv = pulse;
    invalidate();
  };
  if (inPv && manualJobsActive()) PLAYER_STATE.manualJobs.filter((j: ManualMotionJob) => j.step === CURSOR_STATE.cur).forEach((j: ManualMotionJob) => pick(j, j.highlightKeys || j.keys || []));
  else if (inPv && CURSOR_STATE.t < HIGHLIGHT_END_T && PLAYER_STATE.hlUnits?.length && !rewinding()) {
    const target = activeHighlightUnit(PLAYER_STATE.hlUnits, CURSOR_STATE.t * (PLAYER_STATE.annoSpan || 1));
    if (target) pick(target);
  }
  else if (live && CURSOR_STATE.t >= HIGHLIGHT_END_T && _hlHold && !manualJobsActive()) pick(_hlHold);
  PLAYER_STATE._hlPrev.forEach((k: string) => {
    if (!want.has(k) && !PLAYER_STATE._fade.has(k)) PLAYER_STATE._fade.set(k, now);
  });
  PLAYER_STATE._fade.forEach((st: number, k: string) => {
    const f = want.has(k) ? 0 : 1 - (now - st) / 150;
    if (f <= 0) PLAYER_STATE._fade.delete(k);
    else {
      want.set(k, pulse * f);
      invalidate();
    }
  });
  const accent = want.size ? selEmissive() : null;
  markInstalls(barName ? installsIndex(barUnit) : -1, barIv);
  if (accent) want.forEach((iv: number, k: string) => setKeyHighlight(k, iv));
  PLAYER_STATE._hlPrev.forEach((k: string) => { if (!want.has(k)) setKeyHighlight(k, 0); });
  setPlayer('_hlPrev', new Set(want.keys()));
}
