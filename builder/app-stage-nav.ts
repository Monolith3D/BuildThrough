import { syncCameraLayers } from '../core/project-plugins.js';
import { ST } from '../core/state.js';
import { PLAYER_STATE, setPlayer } from '../core/state-player.js';
import { CURSOR_STATE, setCursor } from '../core/state-cursor.js';
import { SURFACES_STATE, setSurfaces, supersedeRoute } from '../core/state-surfaces.js';
import { PROJECT_STATE } from '../core/state-project.js';
import { currentPage, displayedStep, pages } from '../core/state-guide.js';
import { at } from '../core/checked.js';
import { arrangePages } from '../core/build-scene.js';
import { showPage } from '../core/page-player.js';
import { fitAll, fitStagePreview, startPreviewTransition } from '../core/consumer-fit.js';
import { projectSurfacePhase } from '../core/phase-surfaces.js';
import { recordReach, stagePhase } from '../core/store.js';
import { syncFaceHighlights } from '../core/face-highlights.js';
import { resolveDescription } from '../core/description-variables.js';
import { clamp } from '../core/util.js';
import { aimFlag, onFlagArrival, type FlagSubject } from '../core/flags.js';
import type { BuildPage } from '../core/guide.js';
import { markSceneForeign } from '../core/scene-epoch.js';
import { $, setDocTitle, exitSurface, enterSurface, builderPreviewModeKey, readerSurfaces, enterBuilder, exitBuilder } from './app.js';
import { requestBuilderFrame, invalidate } from './app-frame-loop.js';
import { clearStageEndBlock, showStepFromTop, syncTransportEnd, setPlayMore } from './app-island.js';
import { trackerEnsureBom, syncStageTracker } from './app-tracker.js';
import { rebuildUnits, clearMoveHighlight, updateMoveHighlight } from './app-highlight.js';
import { updatePlayLabel, clearManualJobs, beginPlay, stopPlay } from './app-playback.js';

interface ProgressOptions {
  apply?: boolean;
  fit?: boolean;
  render?: boolean;
  highlight?: boolean
}

export function setProgress(v: number, { apply = true, render = true, highlight = true }: ProgressOptions = {}): void {
  setCursor('t', clamp(v, 0, 1));
  syncStageTracker();
  if (apply) showPage(CURSOR_STATE.cur, CURSOR_STATE.t);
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
  return SURFACES_STATE.builderPreview ? PLAYER_STATE.builderPlaySteps ?? [] : [];
}
export { displayedStep };
export const chainNext = (index: number): number | null => pages()[index + 1]?.follows ? index + 1 : null;
export const chainPrev = (index: number): number | null => index > 0 && pages()[index]?.follows ? index - 1 : null;

export function adjacentPreviewStep(dir: number): number | null {
  const shown = previewStepIndexes(), at = shown.indexOf(displayedStep(CURSOR_STATE.cur));
  let next = at < 0 ? undefined : shown[at + (dir < 0 ? -1 : 1)];
  if (next === undefined) return null;
  if (dir < 0) while (pages()[next + 1]?.follows) next++;
  return next;
}

export const atPreviewEnd = (): boolean => !!(SURFACES_STATE.builderPreview && adjacentPreviewStep(1) == null);

function curStepNo(): [number, number] {
  if (SURFACES_STATE.builderPreview && PLAYER_STATE.builderPlayStart != null && PLAYER_STATE.builderPlayEnd != null) {
    const steps = previewStepIndexes();
    const pos = steps.indexOf(displayedStep(CURSOR_STATE.cur));
    return [Math.max(1, pos + 1), Math.max(1, steps.length)];
  }
  return [CURSOR_STATE.cur + 1, pages().length];
}

function stageKickerParts(number: number, group: string): [string, string] {
  const name = String(group || '');
  if (!name) return ['', ''];
  return [number > 0 ? String(number) : '', name];
}

const stepSubject = (page: BuildPage, number: number): FlagSubject => ({
  surface: 'guide_step', spot: 'step:' + page.id, label: page.stage.label + ', ' + number + ', ' + page.title,
  about: { project: String(PROJECT_STATE.projKey || ''), stageId: page.stage.id, stage: page.stage.label, stepId: page.id, step: page.title, stepNumber: number },
});

function updatePreviewText(): void {
  const s = pages()[displayedStep(CURSOR_STATE.cur)];
  const n = curStepNo();
  const step = $('pvStep');
  const title = $('pvTitle');
  const desc = $('pvDesc');
  const stage = $('pvStage');
  const stageNo = $('pvStageNo');
  const flag = document.querySelector<HTMLElement>('#pvFlag .flagbtn');
  if (flag && s && SURFACES_STATE.builderPreview) aimFlag(flag, stepSubject(s, n[0]));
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
    desc.textContent = resolveDescription(s.text);
    desc.classList.toggle('on', !!desc.textContent);
  }
  syncTransportEnd();
  rebuildUnits();
  showStepFromTop();
  updatePlayLabel();
}

export function go(i: number, progressOverride: number | null = null, { apply = true, fit = true, render = true, highlight = true }: ProgressOptions = {}): void {
  clearManualJobs();
  setCursor('cur', Math.max(0, Math.min(i, pages().length - 1)));
  const page = currentPage();
  if (!page) {
    syncFaceHighlights(null);
    return;
  }
  arrangePages();
  updatePreviewText();
  setProgress(progressOverride == null ? (SURFACES_STATE.builderPreview ? 0 : 1) : progressOverride, { apply, render, highlight });
  syncFaceHighlights(page);
  if (fit) { if (SURFACES_STATE.builderPreview) fitStagePreview(); else fitAll(); }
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
  const fit = pages()[next]?.keepsCameraOf(currentPage()) === false;
  if (!PLAYER_STATE.animOn) {
    go(next, forward ? 1 : 0, { fit });
    return true;
  }
  go(next, forward ? 0 : 1, { fit });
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

export function keepStage({ start, end, steps }: { start: number; end: number; steps: number[] }): void {
  setPlayer('builderPlayStart', start);
  setPlayer('builderPlayEnd', end);
  setPlayer('builderPlaySteps', steps);
}

export function playGroup(g: string, start: number, end: number, from: number, stepIndexes: number[] | null = null): void {
  const stage = stepIndexes?.length ? stepIndexes : Array.from({ length: end - start + 1 }, (_, i) => start + i), steps = stage.filter((i, at) => pages()[i] && (at === 0 || !pages()[i]?.follows));
  if (!steps.length) return;
  start = at(steps, 0);
  end = at(stage, stage.length - 1);
  if (!steps.includes(from)) from = displayedStep(from);
  if (!steps.includes(from)) from = start;
  supersedeRoute();
  stopPlay();
  exitBuilder();
  setSurfaces('delivOn', false);
  setSurfaces('configOn', false);
  clearMoveHighlight();
  setSurfaces('builderPreview', true);
  setPlayer('builderPlayGroup', g);
  keepStage({ start, end, steps });
  trackerEnsureBom();
  setPlayMore(false, false);
  clearStageEndBlock();
  enterSurface('builder-preview', builderPreviewModeKey);
  readerSurfaces.setJourney(stagePhase(g) || projectSurfacePhase('builder.stage-preview'));
  markSceneForeign();
  go(from != null ? from : start);
  setProgress(0);
  setDocTitle();
}

onFlagArrival(spot => {
  const step = spot.startsWith('step:') ? spot.slice(5) : spot.startsWith('part:') ? (JSON.parse(spot.slice(5)) as string[])[0] : '';
  if (!step) return;
  const index = displayedStep(pages().findIndex(page => page.id === step)), run = readerSurfaces.stageRuns().find(stage => stage.steps.includes(index));
  if (run && (!SURFACES_STATE.builderPreview || displayedStep(CURSOR_STATE.cur) !== index)) playGroup(run.g, run.start, run.end, index, run.steps);
});

export function exitGroupPreview(): void {
  if (!SURFACES_STATE.builderPreview) return;
  stopPlay();
  clearMoveHighlight();
  setSurfaces('builderPreview', false);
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
