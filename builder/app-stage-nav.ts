import { syncCameraLayers } from '../core/project-plugins.js';
import { ST } from '../core/state.js';
import { PLAYER_STATE, setPlayer } from '../core/state-player.js';
import { CURSOR_STATE, setCursor } from '../core/state-cursor.js';
import { SURFACES_STATE, setSurfaces, supersedeRoute } from '../core/state-surfaces.js';
import { SEQUENCE_STATE } from '../core/state-sequence.js';
import { at } from '../core/checked.js';
import { applyConsumerState } from '../core/consumer-player.js';
import { fitAll, fitStagePreview, startPreviewTransition } from '../core/consumer-fit.js';
import { projectSurfacePhase } from '../core/phase-surfaces.js';
import { recordReach, stagePhase } from '../core/store.js';
import { stepAffectsBuildVariants } from '../core/sequence.js';
import { chainLastMemberIndex, chainPredecessorIndex, chainSuccessorIndex, displayedIndexOf, displayedStepIndexes } from '../core/step-chain.js';
import { syncFaceHighlights } from '../core/face-highlights.js';
import { resolveDescription } from '../core/description-variables.js';
import { clamp } from '../core/util.js';
import { markSceneForeign } from '../core/scene-epoch.js';
import { $, setProjectJourney, setDocTitle, activePreviewVariant, exitSurface, enterSurface, builderPreviewModeKey, readerSurfaces, enterBuilder, exitBuilder, histBack } from './app.js';
import { requestBuilderFrame, invalidate } from './app-frame-loop.js';
import { clearStageEndBlock, syncTransportEnd, setPlayMore } from './app-island.js';
import { trackerEnsureBom, syncStageTracker } from './app-tracker.js';
import { rebuildUnits, clearMoveHighlight, updateMoveHighlight } from './app-highlight.js';
import { updatePlayLabel, clearManualJobs, beginPlay, stopPlay, syncPlayAll } from './app-playback.js';

interface ProgressOptions {
  apply?: boolean;
  fit?: boolean;
  render?: boolean;
  highlight?: boolean
}

export function setProgress(v: number, { apply = true, render = true, highlight = true }: ProgressOptions = {}): void {
  setCursor('t', clamp(v, 0, 1));
  syncStageTracker();
  if (apply) applyConsumerState(CURSOR_STATE.cur, CURSOR_STATE.t);
  syncTransportEnd();
  if (highlight) {
    updateMoveHighlight();
    updatePlayLabel();
  }
  if (render && ST.renderer) {
    syncCameraLayers(ST.camera);
    ST.renderer.render(ST.scene, ST.camera);
  }
}

export const setFrameProgress = (v: number): void => {
  setProgress(v, { render: false, highlight: false });
  invalidate();
};

export function previewStepIndexes(): number[] {
  if (!SURFACES_STATE.builderPreview) return [];
  if (Array.isArray(PLAYER_STATE.builderPlaySteps) && PLAYER_STATE.builderPlaySteps.length) return PLAYER_STATE.builderPlaySteps;
  const start = PLAYER_STATE.builderPlayStart, end = PLAYER_STATE.builderPlayEnd;
  return start == null || end == null ? [] : Array.from({ length: end - start + 1 }, (_, i) => start + i);
}

function chainAdmits(index: number): boolean {
  const step = SEQUENCE_STATE.SEQ?.steps[index];
  return !!step && (CURSOR_STATE.previewVariant == null || stepAffectsBuildVariants(step, [CURSOR_STATE.previewVariant]));
}
export function displayedStep(index: number): number {
  const sequence = SEQUENCE_STATE.SEQ;
  if (!sequence) return index;
  const shown = previewStepIndexes();
  return displayedIndexOf(sequence.steps, index, i => shown.length ? shown.includes(i) : chainAdmits(i));
}
export const chainNext = (index: number): number | null => SEQUENCE_STATE.SEQ ? chainSuccessorIndex(SEQUENCE_STATE.SEQ.steps, index, chainAdmits) : null;
export const chainPrev = (index: number): number | null => SEQUENCE_STATE.SEQ ? chainPredecessorIndex(SEQUENCE_STATE.SEQ.steps, index, chainAdmits) : null;
const chainRest = (index: number): number => SEQUENCE_STATE.SEQ ? chainLastMemberIndex(SEQUENCE_STATE.SEQ.steps, index, chainAdmits) : index;

export function adjacentPreviewStep(dir: number): number | null {
  const steps = previewStepIndexes();
  const pos = steps.indexOf(displayedStep(CURSOR_STATE.cur));
  const next = pos + (dir < 0 ? -1 : 1);
  if (pos < 0 || next < 0 || next >= steps.length) return null;
  return dir < 0 ? chainRest(at(steps, next)) : at(steps, next);
}

export const atPreviewEnd = (): boolean => !!(SURFACES_STATE.builderPreview && adjacentPreviewStep(1) == null);
export const atPreviewStart = (): boolean => !!(SURFACES_STATE.builderPreview && adjacentPreviewStep(-1) == null);

function curStepNo(): [number, number] {
  if (SURFACES_STATE.builderPreview && PLAYER_STATE.builderPlayStart != null && PLAYER_STATE.builderPlayEnd != null) {
    const steps = previewStepIndexes();
    const pos = steps.indexOf(displayedStep(CURSOR_STATE.cur));
    return [Math.max(1, pos + 1), Math.max(1, steps.length)];
  }
  return [CURSOR_STATE.cur + 1, SEQUENCE_STATE.SEQ?.steps.length || 0];
}

function stageKickerParts(number: number, group: string): [string, string] {
  const name = String(group || '');
  if (!name) return ['', ''];
  return [number > 0 ? String(number) : '', name];
}

function updatePreviewText(): void {
  const s = SEQUENCE_STATE.SEQ?.steps[displayedStep(CURSOR_STATE.cur)];
  const n = curStepNo();
  const step = $('pvStep');
  const title = $('pvTitle');
  const desc = $('pvDesc');
  const stage = $('pvStage');
  const stageNo = $('pvStageNo');
  if (stage || stageNo) {
    const group = String(PLAYER_STATE.builderPlayGroup || '');
    const number = SURFACES_STATE.builderPreview ? readerSurfaces.currentStageNumber() : 0;
    const [figureText, nameText] = SURFACES_STATE.builderPreview ? stageKickerParts(number, group) : ['', ''];
    if (stageNo) stageNo.textContent = figureText;
    if (stage) stage.textContent = nameText;
  }
  if (step && s) step.textContent = n[0] + ' / ' + n[1];
  const rail = $('playrail') || document.querySelector('.playrail');
  if (rail instanceof HTMLElement) {
    const total = Math.max(1, n[1]);
    rail.style.setProperty('--stage-segment', (100 / total).toFixed(4) + '%');
    rail.style.setProperty('--stage-progress', ((n[0] / total) * 100).toFixed(2) + '%');
  }
  if (title && s) title.textContent = s.title || '';
  if (desc && s) {
    desc.textContent = resolveDescription(s.desc || '', CURSOR_STATE.previewVariant);
    desc.classList.toggle('on', !!desc.textContent);
  }
  syncTransportEnd();
  rebuildUnits();
  updatePlayLabel();
}

export function go(i: number, progressOverride: number | null = null, { apply = true, fit = true, render = true, highlight = true }: ProgressOptions = {}): void {
  clearManualJobs();
  const sequence = SEQUENCE_STATE.SEQ;
  if (!sequence?.steps.length) {
    syncFaceHighlights(null);
    return;
  }
  setCursor('cur', Math.max(0, Math.min(i, sequence.steps.length - 1)));
  const s = sequence.steps[CURSOR_STATE.cur] ?? null;
  if (!s) {
    syncFaceHighlights(null);
    return;
  }
  updatePreviewText();
  setProgress(progressOverride == null ? (SURFACES_STATE.builderPreview ? 0 : 1) : progressOverride, { apply, render, highlight });
  syncFaceHighlights(s, CURSOR_STATE.previewVariant);
  if (fit) { if (SURFACES_STATE.builderPreview) fitStagePreview(CURSOR_STATE.previewVariant); else fitAll(); }
  if (SURFACES_STATE.builderPreview && PLAYER_STATE.builderPlayGroup) {
    const shown = displayedStep(CURSOR_STATE.cur);
    if (previewStepIndexes().includes(shown)) recordReach(shown);
  }
  if (SURFACES_STATE.builderPreview) readerSurfaces.syncPreviewRoute();
}

export function continueChain(dir = 1, speed = 1): boolean {
  if (!SURFACES_STATE.builderPreview) return false;
  const forward = dir > 0, next = forward ? chainNext(CURSOR_STATE.cur) : chainPrev(CURSOR_STATE.cur);
  if (next == null) return false;
  const step = SEQUENCE_STATE.SEQ?.steps[next];
  const keyed = !!step && (Object.prototype.hasOwnProperty.call(step, 'focus') || !!step.views);
  if (!PLAYER_STATE.animOn) {
    go(next, forward ? 1 : 0, { fit: keyed });
    return true;
  }
  go(next, forward ? 0 : 1, { fit: keyed });
  beginPlay(forward ? 1 : -1, speed);
  return true;
}

export function transitionIntoStep(i: number, after: (() => void) | null = null, wrap = false): void {
  let transition: { mode?: string } | null = null;
  startPreviewTransition(i, () => {
    const landedOnCapturedFrame = transition?.mode === 'fwd';
    go(i, null, landedOnCapturedFrame ? { fit: false, render: false, highlight: false } : undefined);
    if (landedOnCapturedFrame) {
      ST.needsRender = Math.max(ST.needsRender || 0, 1);
      requestBuilderFrame();
    }
    after?.();
  }, wrap);
  transition = PLAYER_STATE.pvTrans;
}

export function playGroup(g: string, start: number, end: number, from: number, stepIndexes: number[] | null = null): void {
  const sequence = SEQUENCE_STATE.SEQ;
  if (!sequence?.steps[start]) return;
  const vi = activePreviewVariant();
  const candidates = Array.isArray(stepIndexes) && stepIndexes.length ? stepIndexes : Array.from({ length: end - start + 1 }, (_, i) => start + i);
  const admitted = candidates.filter(i => Number.isInteger(i) && i >= 0 && i < sequence.steps.length).filter(i => stepAffectsBuildVariants(at(sequence.steps, i), [vi]));
  const steps = displayedStepIndexes(sequence.steps, admitted);
  if (!steps.length) return;
  start = at(steps, 0);
  end = at(admitted, admitted.length - 1);
  if (!steps.includes(from)) from = displayedIndexOf(sequence.steps, from, i => steps.includes(i));
  if (!steps.includes(from)) from = start;
  supersedeRoute();
  exitBuilder();
  setSurfaces('delivOn', false);
  setSurfaces('configOn', false);
  clearMoveHighlight();
  setSurfaces('builderPreview', true);
  setPlayer('builderPlayStart', start);
  setPlayer('builderPlayEnd', end);
  setPlayer('builderPlayGroup', g);
  setPlayer('builderPlaySteps', steps);
  setCursor('previewVariant', vi);
  trackerEnsureBom();
  setPlayMore(false, false);
  clearStageEndBlock();
  enterSurface('builder-preview', builderPreviewModeKey);
  setProjectJourney(stagePhase(g) || projectSurfacePhase('builder.stage-preview'));
  markSceneForeign();
  go(from != null ? from : start);
  setProgress(0);
  setPlayer('paused', false);
  setPlayer('playAll', false);
  setPlayer('playing', false);
  syncPlayAll();
  setDocTitle();
}

export function exitGroupPreview(): void {
  if (!SURFACES_STATE.builderPreview) return;
  stopPlay();
  clearMoveHighlight();
  setSurfaces('builderPreview', false);
  setCursor('previewVariant', null);
  setPlayer('builderPlayStart', null);
  setPlayer('builderPlayEnd', null);
  setPlayer('builderPlayGroup', null);
  setPlayer('builderPlaySteps', []);
  clearStageEndBlock();
  syncStageTracker();
  setPlayMore(false, false);
  exitSurface('builder-preview');
  enterBuilder();
}
export function exitPreview(): boolean {
  if (SURFACES_STATE.builderPreview) exitGroupPreview();
  return histBack();
}
