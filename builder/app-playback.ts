import { syncCameraLayers } from '../core/project-plugins.js';
import * as THREE from 'three';
import { ST } from '../core/state.js';
import { PLAYER_STATE, setPlayer } from '../core/state-player.js';
import { CURSOR_STATE } from '../core/state-cursor.js';
import { SURFACES_STATE } from '../core/state-surfaces.js';
import { SEQUENCE_STATE } from '../core/state-sequence.js';
import { MODEL_STATE } from '../core/state-model.js';
import { applyConsumerMotionJobs, applyConsumerState, consumerStepTiming } from '../core/consumer-player.js';
import { playbackMagazinePeerKeys } from '../core/playback-units.js';
import { captureRewind, returnToDefaultThen, runTransition, tickCamTween, tickPreviewTransition } from '../core/consumer-fit.js';
import { recordReach } from '../core/store.js';
import { stepHasResolvedFaceHighlights } from '../core/scoped-operations.js';
import { $ } from './app.js';
import { requestBuilderFrame, invalidate } from './app-frame-loop.js';
import { stepStill } from './app-island.js';
import { syncStageTracker } from './app-tracker.js';
import { type HighlightUnit, clearMoveHighlight, updateMoveHighlight } from './app-highlight.js';
import { setProgress, setFrameProgress, previewStepIndexes, displayedStep, chainNext, adjacentPreviewStep, atPreviewEnd, go, continueChain, transitionIntoStep } from './app-stage-nav.js';

export interface ManualMotionJob extends HighlightUnit {
  step: number;
  highlightKeys: string[];
  dir: number;
  t0: number;
  dur: number;
  q?: number
}
interface RewindPose {
  mesh: THREE.Object3D;
  p0: THREE.Vector3;
  q0: THREE.Quaternion;
  p1: THREE.Vector3;
  q1: THREE.Quaternion
}

let rewindPoses: RewindPose[] = [];
let rewindStart = 0;
let rewindDuration = 1;
let backAfterRewind = false;
const busy = (): boolean => !!(PLAYER_STATE.playing || PLAYER_STATE.pvTrans || PLAYER_STATE.camTween);
export const updatePlayLabel = (): void => {
  const el = $('playLbl');
  if (el) el.textContent = PLAYER_STATE.paused ? 'Resume' : busy() ? 'Pause' : CURSOR_STATE.t >= 0.999 ? 'Replay' : 'Play';
};
export const clearManualJobs = (): void => { setPlayer('manualJobs', []); };
export const manualJobsActive = (): boolean => !!PLAYER_STATE.manualJobs?.length;
export const rewinding = (): boolean => rewindPoses.length > 0;
export const syncPlayAll = (): void => { $('playAll')?.classList.toggle('on', PLAYER_STATE.playAll); };

function expireStaleMotion(): void {
  if (PLAYER_STATE.paused) return;
  if (PLAYER_STATE.camTween) tickCamTween();
  if (PLAYER_STATE.pvTrans) tickPreviewTransition();
  tickManualJobs();
}

export function tickManualJobs(): boolean {
  if (!manualJobsActive()) return false;
  const now = performance.now(), active: ManualMotionJob[] = [];
  setPlayer('manualJobs', PLAYER_STATE.manualJobs.filter((job: ManualMotionJob) => {
    if (job.step !== CURSOR_STATE.cur) return false;
    const dur = Math.max(1, job.dur || 600), age = now - job.t0;
    if (age >= dur) return false;
    active.push({ ...job, q: job.dir < 0 ? 1 - age / dur : age / dur });
    return true;
  }));
  if (!active.length) {
    syncStageTracker();
    applyConsumerState(CURSOR_STATE.cur, CURSOR_STATE.t);
    if (!PLAYER_STATE.playing) {
      if (CURSOR_STATE.t >= 0.999) continueChain(1);
      else if (CURSOR_STATE.t <= 0.001) continueChain(-1);
    }
    return false;
  }
  applyConsumerState(CURSOR_STATE.cur, CURSOR_STATE.t);
  applyConsumerMotionJobs(CURSOR_STATE.cur, active);
  return true;
}

function launchManualUnit(unit: HighlightUnit | undefined, dir: number): boolean {
  if (!unit) return false;
  const sp = PLAYER_STATE.annoSpan || 1, T = consumerStepTiming(CURSOR_STATE.cur);
  PLAYER_STATE.manualJobs.push({
    step: CURSOR_STATE.cur, keys: playbackMagazinePeerKeys(CURSOR_STATE.cur, CURSOR_STATE.previewVariant, unit.keys),
    highlightKeys: [...unit.keys], win: [unit.win[0], unit.win[1]], name: unit.name,
    dir: dir < 0 ? -1 : 1, t0: performance.now(), dur: Math.max(1, T.dur || ((unit.win[1] - unit.win[0]) || 600), ...unit.keys.map(key => T.partPlan(CURSOR_STATE.previewVariant ?? 0, key)?.duration ?? 0)),
  });
  setProgress((dir < 0 ? unit.win[0] : unit.win[1]) / sp, { render: false });
  tickManualJobs();
  updateMoveHighlight();
  if (ST.renderer && ST.scene && ST.camera) {
    syncCameraLayers(ST.camera);
    ST.renderer.render(ST.scene, ST.camera);
  }
  requestBuilderFrame();
  return true;
}

function drawRewind(): void {
  if (!rewindPoses.length) return;
  const s = Math.max(0, Math.min(1, (performance.now() - rewindStart) / rewindDuration));
  const e = 0.5 - 0.5 * Math.cos(Math.PI * s);
  rewindPoses.forEach(p => {
    p.mesh.position.lerpVectors(p.p0, p.p1, e);
    p.mesh.quaternion.slerpQuaternions(p.q0, p.q1, e);
  });
}

function beginRewind(): void {
  if (!SURFACES_STATE.builderPreview) return;
  const span = PLAYER_STATE.annoSpan || consumerStepTiming(CURSOR_STATE.cur).span || 1;
  const tt = CURSOR_STATE.t * span;
  const t = CURSOR_STATE.t;
  const longest = Math.max(0, ...PLAYER_STATE.hlUnits.filter((u: HighlightUnit) => u.win[0] < tt - 1).map((u: HighlightUnit) => Math.min(tt, u.win[1]) - u.win[0]));
  const back = Math.max(1, longest > 0 ? longest / 2 : tt / 2);
  beginPlay(-1, Math.max(1e-6, tt) / back);
  rewindDuration = back;
  if (!PLAYER_STATE.animOn || tt <= 1) return;
  const seen = new Set<THREE.Object3D>();
  PLAYER_STATE.hlUnits.forEach((u: HighlightUnit) => u.keys.forEach((k: string) => (MODEL_STATE.registry.get(k)?.meshes || []).forEach((m: THREE.Object3D) => {
    seen.add(m);
  })));
  if (!seen.size) return;
  const poses: RewindPose[] = [...seen].map(mesh => ({ mesh, p0: mesh.position.clone(), q0: mesh.quaternion.clone(), p1: new THREE.Vector3(), q1: new THREE.Quaternion() }));
  applyConsumerState(CURSOR_STATE.cur, 0);
  poses.forEach(p => {
    p.p1.copy(p.mesh.position);
    p.q1.copy(p.mesh.quaternion);
  });
  applyConsumerState(CURSOR_STATE.cur, t);
  rewindPoses = poses.filter(p => p.p0.distanceToSquared(p.p1) > 1e-10 || p.q0.angleTo(p.q1) > 1e-6);
  rewindStart = performance.now();
  drawRewind();
}

export function beginPlay(dir = 1, speed = 1): void {
  if (!SURFACES_STATE.builderPreview) return;
  clearManualJobs();
  rewindPoses = [];
  setPlayer('playGate', null);
  setPlayer('playing', true);
  setPlayer('paused', false);
  setPlayer('playDir', dir < 0 ? -1 : 1);
  setPlayer('playSpan', (PLAYER_STATE.animOn ? consumerStepTiming(CURSOR_STATE.cur).span : 1) / (speed || 1));
  setPlayer('playStart', performance.now() - (PLAYER_STATE.playDir > 0 ? CURSOR_STATE.t : (1 - CURSOR_STATE.t)) * PLAYER_STATE.playSpan);
  updatePlayLabel();
  invalidate();
}

export function stopPlay(opts: { clearAll?: boolean; clearTransitions?: boolean } = {}): void {
  backAfterRewind = false;
  rewindPoses = [];
  setPlayer('playing', false);
  clearManualJobs();
  if (opts.clearAll !== false) setPlayer('playAll', false);
  setPlayer('paused', false);
  setPlayer('replayPhase', 0);
  setPlayer('playGate', null);
  setPlayer('replayEndGate', null);
  if (opts.clearTransitions !== false) {
    setPlayer('pvTrans', null);
    setPlayer('camTween', null);
  }
  updatePlayLabel();
  syncPlayAll();
}

function finishReplayRewind(): void {
  setPlayer('replayPhase', 2);
  beginPlay(PLAYER_STATE.replayHome > 0 ? 1 : -1, 1);
  if (PLAYER_STATE.replayEndGate != null && PLAYER_STATE.replayEndGate < 0.999) setPlayer('playGate', PLAYER_STATE.replayEndGate);
  setPlayer('replayEndGate', null);
}
const startReplayRewind = (endGate: number | null = null): void => {
  setPlayer('replayHome', 1);
  setPlayer('replayPhase', 1);
  setPlayer('replayEndGate', endGate);
  setPlayer('playGate', null);
};
function findSubstepUnit(dir: 1 | -1): { sp: number; u: HighlightUnit | undefined } {
  const sp = PLAYER_STATE.annoSpan || 1, tt = CURSOR_STATE.t * sp;
  const u = dir > 0 ? PLAYER_STATE.hlUnits.find((unit: HighlightUnit) => unit.win[1] > tt + 1) : [...PLAYER_STATE.hlUnits].reverse().find((unit: HighlightUnit) => unit.win[0] < tt - 1);
  return { sp, u };
}

export function tickPlay(): void {
  if (!PLAYER_STATE.playing || PLAYER_STATE.paused) return;
  const q = (performance.now() - PLAYER_STATE.playStart) / PLAYER_STATE.playSpan;
  if (PLAYER_STATE.playGate != null && (PLAYER_STATE.playDir > 0 ? q >= PLAYER_STATE.playGate : (1 - q) <= PLAYER_STATE.playGate)) {
    const g = PLAYER_STATE.playGate;
    setPlayer('playGate', null);
    setFrameProgress(g);
    if (PLAYER_STATE.replayPhase === 1) {
      finishReplayRewind();
      return;
    }
    if (PLAYER_STATE.replayPhase === 2) setPlayer('replayPhase', 0);
    setPlayer('playing', false);
    updatePlayLabel();
    return;
  }
  if (q < 1) {
    setFrameProgress(PLAYER_STATE.playDir > 0 ? q : 1 - q);
    drawRewind();
    return;
  }
  setFrameProgress(PLAYER_STATE.playDir > 0 ? 1 : 0);
  recordReach(displayedStep(CURSOR_STATE.cur));
  if (PLAYER_STATE.replayPhase === 1 && PLAYER_STATE.playDir < 0 && continueChain(-1, 2)) {
    beginRewind();
    return;
  }
  if (PLAYER_STATE.replayPhase === 1) {
    finishReplayRewind();
    return;
  }
  if (PLAYER_STATE.replayPhase === 2 && PLAYER_STATE.playDir > 0 && continueChain(1)) return;
  if (PLAYER_STATE.replayPhase === 2) {
    setPlayer('replayPhase', 0);
    if (!PLAYER_STATE.playAll) {
      setPlayer('playing', false);
      updatePlayLabel();
      return;
    }
  }
  if (continueChain(PLAYER_STATE.playDir > 0 ? 1 : -1)) {
    if (PLAYER_STATE.playDir < 0 && backAfterRewind) beginRewind();
    return;
  }
  const nx = PLAYER_STATE.playDir > 0 ? adjacentPreviewStep(1) : null;
  if (PLAYER_STATE.playDir > 0 && PLAYER_STATE.playAll && nx != null) {
    returnToDefaultThen(() => transitionIntoStep(nx, () => beginPlay(1)));
    return;
  }
  if (PLAYER_STATE.playDir < 0 && backAfterRewind) {
    stopPlay();
    const prev = adjacentPreviewStep(-1);
    if (prev != null) rewindIntoStep(prev);
    return;
  }
  const ended = PLAYER_STATE.playDir > 0 && atPreviewEnd();
  if (ended && PLAYER_STATE.playAll && PLAYER_STATE.repeatAll) {
    const first = previewStepIndexes()[0];
    if (first != null) {
      returnToDefaultThen(() => transitionIntoStep(first, () => beginPlay(1), true));
      return;
    }
  }
  stopPlay();
}

function replayCurrentStep(): boolean {
  if (!SURFACES_STATE.builderPreview || busy() || !PLAYER_STATE.animOn) return false;
  const inChain = displayedStep(CURSOR_STATE.cur) !== CURSOR_STATE.cur || chainNext(CURSOR_STATE.cur) != null;
  if (inChain || !PLAYER_STATE.substepsOn) {
    if (!inChain && CURSOR_STATE.t < 0.999) return false;
    setPlayer('playAll', false);
    syncPlayAll();
    startReplayRewind();
    beginRewind();
    return true;
  }
  const sp = PLAYER_STATE.annoSpan || 1, tt = CURSOR_STATE.t * sp;
  const unit = CURSOR_STATE.t >= 0.999 ? PLAYER_STATE.hlUnits[PLAYER_STATE.hlUnits.length - 1]
    : [...PLAYER_STATE.hlUnits].reverse().find((c: HighlightUnit) => Math.abs(c.win[1] - tt) <= 1) || PLAYER_STATE.hlUnits.find((c: HighlightUnit) => tt > c.win[0] + 1 && tt < c.win[1] - 1);
  if (!unit) return false;
  setPlayer('playAll', false);
  syncPlayAll();
  startReplayRewind(Math.min(1, unit.win[1] / sp));
  beginPlay(-1, 2);
  if (unit.win[0] > 1) setPlayer('playGate', Math.max(0, unit.win[0] / sp));
  return true;
}

function rewindIntoStep(prev: number): void {
  clearMoveHighlight();
  const P = PLAYER_STATE.animOn ? captureRewind(prev) : null;
  if (P) runTransition(P, 'back', () => { go(prev, 1, { fit: false, render: false, highlight: false }); });
  else go(prev, 1);
}

function playLandedStep(): void {
  if (!SURFACES_STATE.builderPreview || !PLAYER_STATE.animOn) return;
  if (stepStill(CURSOR_STATE.cur)) {
    setProgress(1);
    return;
  }
  if (PLAYER_STATE.substepsOn && launchManualUnit(PLAYER_STATE.hlUnits.find((u: HighlightUnit) => u.win[1] > 1), 1)) return;
  beginPlay(1);
}
const advanceIntoStep = (nx: number): void => {
  if (PLAYER_STATE.animOn) returnToDefaultThen(() => transitionIntoStep(nx, playLandedStep));
  else go(nx);
};

function stepPreview(dir: number): void {
  if (!SURFACES_STATE.builderPreview) return;
  if (PLAYER_STATE.paused) stopPlay();
  backAfterRewind = false;
  expireStaleMotion();
  if (busy()) return;
  setPlayer('playAll', false);
  syncPlayAll();
  if (dir > 0 && CURSOR_STATE.t < 0.999 && stepStill(CURSOR_STATE.cur)) setProgress(1, { render: false });
  if (dir < 0 && CURSOR_STATE.t > 0.001 && stepStill(CURSOR_STATE.cur)) setProgress(0, { render: false });
  if (!PLAYER_STATE.substepsOn) {
    if (dir > 0) {
      if (CURSOR_STATE.t < 0.999) {
        clearManualJobs();
        if (PLAYER_STATE.animOn) beginPlay(1);
        else setProgress(1);
        return;
      }
      if (manualJobsActive() || continueChain()) return;
      const nx = adjacentPreviewStep(1);
      if (nx != null) advanceIntoStep(nx);
      return;
    }
    if (manualJobsActive()) return;
    if (CURSOR_STATE.t > 0.001) {
      clearManualJobs();
      if (!PLAYER_STATE.animOn) {
        setProgress(0);
        return;
      }
      backAfterRewind = adjacentPreviewStep(-1) != null;
      beginRewind();
      return;
    }
    backAfterRewind = PLAYER_STATE.animOn && adjacentPreviewStep(-1) != null;
    if (continueChain(-1)) {
      if (PLAYER_STATE.animOn) beginRewind();
      return;
    }
    backAfterRewind = false;
    const prev = adjacentPreviewStep(-1);
    if (prev != null) rewindIntoStep(prev);
    return;
  }
  if (dir > 0) {
    if (CURSOR_STATE.t < 0.999) {
      const { sp, u } = findSubstepUnit(1);
      if (!PLAYER_STATE.animOn) {
        if (u) {
          setProgress(Math.min(1, u.win[1] / sp));
          return;
        }
        setProgress(1);
        if (continueChain()) return;
        const nx = adjacentPreviewStep(1);
        if (nx != null) go(nx);
        return;
      }
      if (launchManualUnit(u, 1)) return;
      setProgress(1);
      if (continueChain()) return;
      const nx = adjacentPreviewStep(1);
      if (nx != null) advanceIntoStep(nx);
      return;
    }
    if ((PLAYER_STATE.animOn && manualJobsActive()) || continueChain()) return;
    const nx = adjacentPreviewStep(1);
    if (nx != null) advanceIntoStep(nx);
    return;
  }
  if (CURSOR_STATE.t > 0.001) {
    const { sp, u } = findSubstepUnit(-1);
    const step = SEQUENCE_STATE.SEQ?.steps?.[CURSOR_STATE.cur];
    if (!PLAYER_STATE.animOn) {
      if (u) {
        setProgress(Math.max(0, u.win[0] / sp));
        return;
      }
      setProgress(0);
      if (continueChain(-1)) return;
      if (stepHasResolvedFaceHighlights(step, MODEL_STATE.BUILD)) {
        const prev = adjacentPreviewStep(-1);
        if (prev != null) rewindIntoStep(prev);
      }
      return;
    }
    if (launchManualUnit(u, -1)) return;
    if (stepHasResolvedFaceHighlights(step, MODEL_STATE.BUILD)) {
      setProgress(0);
      const prev = adjacentPreviewStep(-1);
      if (prev != null) rewindIntoStep(prev);
      return;
    }
  }
  if (manualJobsActive()) return;
  if (continueChain(-1)) return;
  const prev = adjacentPreviewStep(-1);
  if (prev != null) rewindIntoStep(prev);
}

export function playToggle(): void {
  if (!SURFACES_STATE.builderPreview) return;
  expireStaleMotion();
  if (PLAYER_STATE.playAll && busy()) {
    if (PLAYER_STATE.paused) {
      const dt = performance.now() - PLAYER_STATE.pausedAt;
      setPlayer('paused', false);
      setPlayer('playStart', PLAYER_STATE.playStart + dt);
      if (PLAYER_STATE.pvTrans?.t0 != null) PLAYER_STATE.pvTrans.t0 += dt;
      if (PLAYER_STATE.camTween?.t0 != null) PLAYER_STATE.camTween.t0 += dt;
    } else {
      setPlayer('paused', true);
      setPlayer('pausedAt', performance.now());
    }
    updatePlayLabel();
    return;
  }
  if (busy()) {
    stopPlay();
    return;
  }
  setPlayer('playAll', false);
  syncPlayAll();
  if (CURSOR_STATE.t > 0.001 && replayCurrentStep()) return;
  beginPlay(1);
}

export function playAllToggle(): void {
  if (!SURFACES_STATE.builderPreview) return;
  if (PLAYER_STATE.playAll || PLAYER_STATE.pvTrans || PLAYER_STATE.camTween) {
    stopPlay();
    return;
  }
  setPlayer('playAll', true);
  syncPlayAll();
  if (PLAYER_STATE.playing) {
    setPlayer('replayPhase', 0);
    setPlayer('playGate', null);
    setPlayer('replayEndGate', null);
    if (PLAYER_STATE.playDir < 0) beginPlay(1);
    updatePlayLabel();
    return;
  }
  if (CURSOR_STATE.t >= 0.999) {
    startReplayRewind();
    beginRewind();
    return;
  }
  beginPlay(1);
}
export const previewPrev = (): void => { stepPreview(-1); };
export const previewNext = (): void => { stepPreview(1); };
