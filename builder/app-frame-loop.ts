import { drawArriving } from '../core/arrival-fade.ts';
import { syncCameraLayers } from '../core/project-plugins.ts';
import { ST } from '../core/state.ts';
import { PLAYER_STATE } from '../core/state-player.ts';
import { SURFACES_STATE } from '../core/state-surfaces.ts';
import { must } from '../core/checked.ts';
import { builderPixelRatio } from '../core/scene.ts';
import { useCam } from '../core/camera-fit.ts';
import { fitAll, fitStagePreview, tickCamTween, tickPreviewTransition } from '../core/consumer-fit.ts';
import { applyViewComposition, ensureViewComposition, refreshViewComposition } from '../core/viewport-safe.ts';
import { applyLight } from '../core/appearance.ts';
import { spaceMouseMotionActive, tickSpaceMouse } from '../core/spacemouse.ts';
import { sceneShown, scrimScissor, syncSceneArea } from '../core/viewport.ts';
import { syncIslandCorner } from '../core/island-corner.ts';
import { syncIslandFrame } from '../core/island-frame.ts';
import { bootComplete, introduction, configureShowcase, frameCfg, refitConfigureHome } from './app.ts';
import { syncTransportEnd } from './app-island.ts';
import { updateMoveHighlight } from './app-highlight.ts';
import { manualJobsActive, tickManualJobs, tickPlay } from './app-playback.ts';

const BUILDER_IDLE_HEARTBEAT_MS = 1000;
let _composeRefitPending = false;

export function requestBuilderFrame(): void {
  if (!bootComplete || window.__stop) return;
  if (ST._idleFrameTimer) {
    clearTimeout(ST._idleFrameTimer);
    ST._idleFrameTimer = 0;
  }
  if (!ST._frameRequest) ST._frameRequest = requestAnimationFrame(frame);
  armFrameWatchdog();
}
function armFrameWatchdog(): void {
  if (ST._frameWatchdog || window.__stop) return;
  ST._frameWatchdog = window.setTimeout(() => {
    ST._frameWatchdog = 0;
    if (window.__stop) return;
    if (ST._frameRequest && builderFramesActive()) {
      cancelAnimationFrame(ST._frameRequest);
      ST._frameRequest = 0;
      frame();
    }
    if (builderFramesActive()) armFrameWatchdog();
  }, 250);
}
function builderFramesActive(now = performance.now()): boolean {
  const s = configureShowcase.status().state;
  return !PLAYER_STATE.paused && !!(PLAYER_STATE.camTween || PLAYER_STATE.pvTrans || PLAYER_STATE.playing || manualJobsActive() || spaceMouseMotionActive(now) || s === 'spinning' || s === 'returning' || introduction.active());
}
export const invalidate = (n = 2): void => {
  ST.needsRender = Math.max(Number(ST.needsRender) || 0, n || 2);
  requestBuilderFrame();
};

function refitForComposition(): void {
  if (PLAYER_STATE.playing || PLAYER_STATE.camTween || PLAYER_STATE.pvTrans) {
    _composeRefitPending = true;
    ST._resizeDirty = true;
    return;
  }
  _composeRefitPending = false;
  try {
    if (SURFACES_STATE.configOn) {
      frameCfg();
      refitConfigureHome();
      return;
    }
    if (SURFACES_STATE.builderPreview) fitStagePreview(); else fitAll();
  } catch (_) {}
}

let resizedUnseen = false;
function resize(): void {
  const shown = sceneShown();
  if (!ST._resizeDirty && !(resizedUnseen && shown)) return;
  ST._resizeDirty = false;
  syncIslandFrame();
  syncIslandCorner();
  syncSceneArea();
  resizedUnseen = !shown;
  if (!shown) return;
  const canvas = must(ST.canvas, 'Builder canvas'), pixelRatio = builderPixelRatio();
  if (Math.abs(ST.renderer.getPixelRatio() - pixelRatio) > 1e-6) ST.renderer.setPixelRatio(pixelRatio);
  const w = canvas.clientWidth;
  const h = canvas.clientHeight;
  const pr = ST.renderer.getPixelRatio();
  const resized = w > 0 && h > 0 && (canvas.width !== Math.round(w * pr) || canvas.height !== Math.round(h * pr));
  if (resized) ST.renderer.setSize(w, h, false);
  const cut = scrimScissor(canvas), wasCut = ST.renderer.getScissorTest();
  if (cut) ST.renderer.setScissor(cut.x, cut.y, cut.w, cut.h);
  ST.renderer.setScissorTest(!!cut);
  if (cut || wasCut) ST.needsRender = Math.max(Number(ST.needsRender) || 0, 2);
  const recomposed = refreshViewComposition();
  if (!resized && !recomposed) {
    if (_composeRefitPending) refitForComposition();
    return;
  }
  if (ST.camera) {
    if (!introduction.active()) applyViewComposition(ST.camera);
    ST.camera.updateProjectionMatrix();
  }
  ST.needsRender = Math.max(Number(ST.needsRender) || 0, 2);
  if (recomposed) refitForComposition();
}

function frame(now = performance.now()): void {
  ST._frameRequest = 0;
  if (window.__stop) return;
  resize();
  if (!SURFACES_STATE.builderPreview) useCam(ST.cameraP);
  if (!sceneShown()) return;
  syncTransportEnd();
  if (!PLAYER_STATE.paused) {
    if (PLAYER_STATE.camTween) tickCamTween();
    else if (PLAYER_STATE.pvTrans) tickPreviewTransition();
    else if (PLAYER_STATE.playing) tickPlay();
    else tickManualJobs();
  }
  if (tickSpaceMouse(now)) configureShowcase.noteViewportInput(now);
  const showcaseMoved = configureShowcase.tick(now);
  const introMoved = introduction.tick(now);
  const controlsMoved = !PLAYER_STATE.pvTrans && !PLAYER_STATE.camTween && ST.controls ? !!ST.controls.update() : false;
  updateMoveHighlight();
  const p = ST.camera.position, q = ST.camera.quaternion;
  const sig = p.x.toFixed(2) + ',' + p.y.toFixed(2) + ',' + p.z.toFixed(2) + ',' + q.x.toFixed(4) + ',' + q.y.toFixed(4) + ',' + q.z.toFixed(4) + ',' + q.w.toFixed(4) + ',' + (ST.camera.zoom || 1);
  const cameraChanged = sig !== ST._camSig;
  if (cameraChanged) applyLight();
  if (PLAYER_STATE.playing || PLAYER_STATE.pvTrans || PLAYER_STATE.camTween || manualJobsActive() || showcaseMoved || introMoved || cameraChanged || ST.needsRender > 0) {
    ST._camSig = sig;
    if (ST.needsRender > 0) ST.needsRender--;
    ST.renderCount++;
    if (!introduction.active()) ensureViewComposition(ST.camera);
    if (ST.renderer && ST.scene && ST.camera) {
      syncCameraLayers(ST.camera);
      const arriving = PLAYER_STATE.pvTrans && 'arriving' in PLAYER_STATE.pvTrans ? PLAYER_STATE.pvTrans.arriving : undefined;
      if (arriving) drawArriving(ST.renderer, ST.scene, ST.camera, arriving); else ST.renderer.render(ST.scene, ST.camera);
    }
  }
  if (builderFramesActive(now) || controlsMoved || cameraChanged || ST.needsRender > 0 || PLAYER_STATE._fade.size) requestBuilderFrame();
  else if (!window.__stop && !ST._frameRequest && !ST._idleFrameTimer) ST._idleFrameTimer = window.setTimeout(() => {
    ST._idleFrameTimer = 0;
    requestBuilderFrame();
  }, BUILDER_IDLE_HEARTBEAT_MS);
}
