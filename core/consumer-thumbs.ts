import { projectKeys } from './project-links.js';
import * as THREE from 'three';
import { ORIENT_STATE, ST, setOrient } from './state.js';
import { CURSOR_STATE, setCursor } from './state-cursor.js';
import { PROJECT_STATE, projectLease } from './state-project.js';
import { staticBundleId } from './data-transport.js';
import { SURFACES_STATE } from './state-surfaces.js';
import { SEQUENCE_STATE } from './state-sequence.js';
import { MODEL_STATE } from './state-model.js';
import { at, must } from './checked.js';
import { fitAll, fitSamples, fitStagePreview, fitTo } from './consumer-fit.js';
import { applyCanonicalConfigureState } from './configure-state.js';
import { projectPictureDir, useCam } from './camera-fit.js';
import { PROJECT_TILE_COVER } from './constants.js';
import { showOverlayLayers } from './project-plugins.js';
import { routeConfigCode } from './builder-route.js';
import { applyLight } from './appearance.js';
import { buildLabel, currentBuildId } from './config-resolve.js';
import { invalidate, resetCells } from './instance.js';
import { applyConsumerState } from './consumer-player.js';
import { activeBuild, stepAffectsVariant } from './sequence.js';
import { chainCameraIndex } from './step-chain.js';
import { groupName } from './store.js';
import { applyReferenceFov } from './reference-frame.js';
import { paintRenderOverThumbnailBackdrop } from './thumb-backdrop.js';
import { createThumbCaptureTarget, type ThumbCaptureTarget } from './thumb-target.js';

const THUMB_W = 800;
const THUMB_H = 450;
const TILE_CROP_ASPECT = 4 / 3;
const STORED_PREFIX = 'monolith-stage-covers|';
interface ThumbnailJob { g: string; end: number; thumbnail: number }
type ViewCopy = { enabled: boolean; fullWidth: number; fullHeight: number; offsetX: number; offsetY: number; width: number; height: number };
interface ThumbnailSession {
  W: number;
  H: number;
  target: ThumbCaptureTarget;
  old: THREE.WebGLRenderTarget | null;
  cv: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
  fgCtx: CanvasRenderingContext2D;
  cam: THREE.PerspectiveCamera | null;
  a0: number | null;
  fov0: number | null;
  view0: ViewCopy | null;
  fitAspect0: number | undefined;
  sCur: number;
  sT: number;
  oldPv: number | null;
  oldZoom: number;
  clearColor: THREE.Color;
  clearAlpha: number;
  vi: number;
}
export interface ThumbnailCache {
  key: string | null;
  thumbs: Record<string, string>;
  running?: boolean;
  complete?: boolean;
  error?: string;
  onUpdate?: ((thumbs: Record<string, string>) => void) | null
}

const cacheKey = () => ([currentBuildId() || routeConfigCode(), buildLabel()].filter(Boolean).join('~') || 'build') + '|seq:' + (SEQUENCE_STATE.seqRev || 0) + '|steps:' + (SEQUENCE_STATE.SEQ ? SEQUENCE_STATE.SEQ.steps.length : 0);
const storedKey = (key: string, project = PROJECT_STATE.projKey || ''): string | null => {
  const b = staticBundleId();
  return b ? STORED_PREFIX + b + '|' + project + '|' + key : null;
};
const nextTask = () => new Promise<void>(r => setTimeout(r, 0));
const perspectiveOf = (cam: THREE.PerspectiveCamera | THREE.OrthographicCamera): THREE.PerspectiveCamera | null => 'isPerspectiveCamera' in cam && cam.isPerspectiveCamera === true ? cam : null;

function restorePerspective(cam: THREE.PerspectiveCamera | null, a0: number | null, fov0: number | null, view0: ViewCopy | null) {
  if (!cam || a0 == null) return;
  cam.aspect = a0;
  if (fov0 != null) cam.fov = fov0;
  if (view0?.enabled && cam.setViewOffset) cam.setViewOffset(view0.fullWidth, view0.fullHeight, view0.offsetX, view0.offsetY, view0.width, view0.height);
  else cam.clearViewOffset?.();
  cam.updateProjectionMatrix();
}

function makeCanvas(w: number, h: number) {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return { cv: c, ctx: must(c.getContext('2d'), 'thumbnail 2d context') };
}

function readStoredCovers(key: string): Record<string, string> | null {
  try {
    let text: string | null = null;
    const build = currentBuildId() || routeConfigCode();
    for (const project of projectKeys(PROJECT_STATE.projKey || '')) {
      for (const name of projectKeys(build)) {
        const stored = storedKey(name + key.slice(build.length), project);
        if (stored) text ??= sessionStorage.getItem(stored);
      }
    }
    const value: unknown = text ? JSON.parse(text) : null;
    return value && typeof value === 'object' ? value as Record<string, string> : null;
  } catch (_) { return null; }
}

function storeCovers(key: string, thumbs: Record<string, string>): void {
  try {
    const stored = storedKey(key);
    if (!stored) return;
    for (let i = sessionStorage.length - 1; i >= 0; i--) {
      const k = sessionStorage.key(i);
      if (k?.startsWith(STORED_PREFIX) && k !== stored) sessionStorage.removeItem(k);
    }
    sessionStorage.setItem(stored, JSON.stringify(thumbs));
  } catch (_) {}
}

function stageJobs(vi: number) {
  const jobs: ThumbnailJob[] = [], steps = SEQUENCE_STATE.SEQ?.steps;
  if (!steps) return jobs;
  for (let i = 0; i < steps.length;) {
    const g = groupName(at(steps, i)), applicable: number[] = [];
    let j = i;
    while (j < steps.length && groupName(at(steps, j)) === g) {
      if (stepAffectsVariant(at(steps, j), vi)) applicable.push(j);
      j++;
    }
    if (applicable.length) {
      const thumb = applicable.find(index => at(steps, index).isStageThumbnail);
      jobs.push({ g, end: at(applicable, applicable.length - 1), thumbnail: thumb ?? -1 });
    }
    i = j;
  }
  return jobs;
}

function beginCapture() {
  const W = 800, H = 450;
  const target = createThumbCaptureTarget(ST.renderer, W, H);
  const old = ST.renderer.getRenderTarget();
  const { cv, ctx } = makeCanvas(W, H), { ctx: fgCtx } = makeCanvas(W, H);
  const perspectiveCamera = ST.cameraP instanceof THREE.PerspectiveCamera ? ST.cameraP : null;
  const a0 = perspectiveCamera ? perspectiveCamera.aspect : null;
  const fov0 = perspectiveCamera ? perspectiveCamera.fov : null;
  const view0 = perspectiveCamera?.view ? { ...perspectiveCamera.view } : null;
  const fitAspect0 = ST.fitAspect;
  const sCur = CURSOR_STATE.cur;
  const sT = CURSOR_STATE.t;
  const oldPv = CURSOR_STATE.previewVariant;
  const oldZoom = ORIENT_STATE.orientZ;
  const clearColor = new THREE.Color();
  ST.renderer.getClearColor(clearColor);
  const clearAlpha = ST.renderer.getClearAlpha();
  const vi = oldPv ?? (MODEL_STATE.BUILD?.variants?.size ? at([...MODEL_STATE.BUILD.variants], 0) : 0);
  ST.fitAspect = W / H;
  if (perspectiveCamera) {
    perspectiveCamera.clearViewOffset();
    perspectiveCamera.aspect = W / H;
    applyReferenceFov(perspectiveCamera, W / H);
    perspectiveCamera.updateProjectionMatrix();
  }
  ST.renderer.setClearColor(0x000000, 0);
  setCursor('previewVariant', vi);
  applyLight();
  return { W, H, target, old, cv, ctx, fgCtx, cam: perspectiveCamera, a0, fov0, view0, fitAspect0, sCur, sT, oldPv, oldZoom, clearColor, clearAlpha, vi };
}

function captureJob(session: ThumbnailSession, job: ThumbnailJob) {
  const index = job.thumbnail >= 0 ? job.thumbnail : job.end;
  const cover = job.thumbnail >= 0;
  const previousCover = !!ST.coverRender;
  const steps = SEQUENCE_STATE.SEQ?.steps ?? [];
  setCursor('cur', cover ? index : chainCameraIndex(steps, index, i => !!steps[i] && stepAffectsVariant(must(steps[i], 'chain member'), session.vi)));
  ST.coverRender = cover;
  try {
    fitStagePreview(session.vi);
    setCursor('cur', index);
    applyConsumerState(index, 1);
    applyLight();
    paintRenderOverThumbnailBackdrop(session.ctx, session.fgCtx, session.target.capture(ST.scene, ST.camera), session.W, session.H);
    return session.cv.toDataURL('image/jpeg', 0.82);
  } finally {
    ST.coverRender = previousCover;
    resetCells();
    applyLight();
  }
}

function endCapture(session: ThumbnailSession, restoreStep = session.sCur, restorePreview: number | null = session.oldPv) {
  ST.fitAspect = session.fitAspect0;
  setCursor('previewVariant', restorePreview);
  setOrient('orientZ', session.oldZoom);
  setCursor('cur', Math.max(0, Math.min((SEQUENCE_STATE.SEQ?.steps.length || 1) - 1, restoreStep)));
  restorePerspective(session.cam, session.a0, session.fov0, session.view0);
  ST.renderer.setRenderTarget(session.old);
  ST.renderer.setClearColor(session.clearColor, session.clearAlpha);
  session.target.dispose();
  resetCells();
  applyConsumerState(CURSOR_STATE.cur, CURSOR_STATE.t === session.sT ? session.sT : CURSOR_STATE.t);
  if (SURFACES_STATE.builderPreview && CURSOR_STATE.previewVariant != null) fitStagePreview(CURSOR_STATE.previewVariant);
  else if (!SURFACES_STATE.introScene) fitAll();
  applyLight();
  invalidate();
}

async function captureIncrementally(cache: ThumbnailCache) {
  const project = projectLease();
  await nextTask();
  if (ST._thumbCache !== cache) return;
  if (!project.current()) {
    cache.running = false;
    return;
  }
  let session: ThumbnailSession | null = null;
  try {
    session = beginCapture();
    for (const job of stageJobs(session.vi).filter(j => !cache.thumbs[j.g])) {
      if (!project.current() || ST._thumbCache !== cache || !SURFACES_STATE.builderOn || SURFACES_STATE.builderPreview || SURFACES_STATE.configOn) {
        cache.running = false;
        return;
      }
      cache.thumbs[job.g] = captureJob(session, job);
      await nextTask();
    }
    cache.complete = true;
    storeCovers(cache.key || '', cache.thumbs);
  } catch (error) {
    cache.error = error instanceof Error ? error.message : String(error);
    console.warn('thumbs', error);
  } finally {
    if (session) {
      const interrupted = !project.current() || SURFACES_STATE.builderPreview || SURFACES_STATE.configOn;
      endCapture(session, interrupted ? CURSOR_STATE.cur : session.sCur, interrupted ? CURSOR_STATE.previewVariant : session.oldPv);
    }
    if (ST._thumbCache === cache) {
      cache.running = false;
      const notify = cache.onUpdate;
      if (cache.complete && typeof notify === 'function') setTimeout(() => {
        if (ST._thumbCache === cache) notify(cache.thumbs);
      }, 0);
    }
  }
}

export function ensureConsumerBuildThumbs(onUpdate?: ((thumbs: Record<string, string>) => void) | null): Record<string, string> {
  const key = cacheKey(), notify = typeof onUpdate === 'function' ? onUpdate : null;
  let cache = ST._thumbCache;
  if (cache && cache.key === key) {
    if (notify) cache.onUpdate = notify;
    if (!cache.complete && !cache.running) {
      cache.running = true;
      void captureIncrementally(cache);
    }
    return cache.thumbs || {};
  }
  const stored = readStoredCovers(key);
  if (stored) {
    ST._thumbCache = { key, thumbs: stored, running: false, complete: true, error: '', onUpdate: notify };
    return stored;
  }
  cache = { key, thumbs: {}, running: true, complete: false, error: '', onUpdate: notify };
  ST._thumbCache = cache;
  void captureIncrementally(cache);
  return cache.thumbs;
}

export function ensureConsumerStageThumb(g: string): string {
  if (!g || !SEQUENCE_STATE.SEQ?.steps?.length || !ST.renderer || typeof THREE === 'undefined') return '';
  const key = cacheKey();
  let cache = ST._thumbCache;
  if (!cache || cache.key !== key) {
    cache = { key, thumbs: {}, running: false, complete: false, error: '', onUpdate: null };
    ST._thumbCache = cache;
  }
  if (cache.thumbs[g]) return cache.thumbs[g];
  if (cache.running) return '';
  const camera = ST.camera;
  const controls = ST.controls;
  const orientZ = ORIENT_STATE.orientZ;
  const pos = camera.position.clone();
  const quat = camera.quaternion.clone();
  const up = camera.up.clone();
  const target = controls?.target?.clone() || null;
  const session = beginCapture();
  try {
    const job = stageJobs(session.vi).find(item => item.g === g);
    if (job) cache.thumbs[g] = captureJob(session, job);
  } catch (error) {
    cache.error = error instanceof Error ? error.message : String(error);
    console.warn('thumbs', error);
  } finally {
    endCapture(session, session.sCur, session.oldPv);
    setOrient('orientZ', orientZ);
    camera.position.copy(pos);
    camera.quaternion.copy(quat);
    camera.up.copy(up);
    if (target && controls?.target) {
      controls.target.copy(target);
      controls.update();
    }
    invalidate();
  }
  return cache.thumbs[g] || '';
}

export function thumbBufferIsBlank(buffer: ArrayLike<number>): boolean {
  for (let i = 3; i < buffer.length; i += 4) if ((buffer[i] ?? 0) > 0) return false;
  return true;
}

export function frameProjectedSamples(rawPts: unknown, camera: THREE.Camera, controls: { target: THREE.Vector3; update(): void }, cover: number) {
  const raw = Array.isArray(rawPts) ? rawPts as unknown[] : [];
  const pts = raw.length && Array.isArray(raw[0]) ? (raw as number[][]).flat() : raw as number[];
  const persp = perspectiveOf(camera as THREE.PerspectiveCamera | THREE.OrthographicCamera);
  if (!persp || pts.length < 3) return;
  const v = new THREE.Vector3();
  for (let pass = 0; pass < 2; pass++) {
    persp.updateMatrixWorld(true);
    persp.updateProjectionMatrix();
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    for (let i = 0; i + 2 < pts.length; i += 3) {
      v.set(at(pts, i), at(pts, i + 1), at(pts, i + 2)).project(persp);
      if (v.x < minX) minX = v.x;
      if (v.x > maxX) maxX = v.x;
      if (v.y < minY) minY = v.y;
      if (v.y > maxY) maxY = v.y;
    }
    if (!Number.isFinite(minX) || !Number.isFinite(minY)) return;
    const dist = persp.position.distanceTo(controls.target);
    const halfH = dist * Math.tan(THREE.MathUtils.degToRad(persp.fov) / 2);
    const halfW = halfH * persp.aspect;
    const right = new THREE.Vector3().setFromMatrixColumn(persp.matrixWorld, 0).normalize();
    const up = new THREE.Vector3().setFromMatrixColumn(persp.matrixWorld, 1).normalize();
    const shift = right.multiplyScalar((minX + maxX) / 2 * halfW).add(up.multiplyScalar((minY + maxY) / 2 * halfH));
    persp.position.add(shift);
    controls.target.add(shift);
    const binding = Math.max((maxX - minX) / 2, (maxY - minY) / 2);
    if (binding > 1e-6 && cover > 0) {
      const back = persp.position.clone().sub(controls.target).normalize();
      const scale = binding / cover;
      if (Number.isFinite(scale) && scale > 0 && back.lengthSq() > 1e-12) persp.position.copy(controls.target).addScaledVector(back, dist * scale);
    }
    controls.update();
  }
}

export function captureConfiguredBuildThumb(): string {
  try {
    if (!ST.renderer || !ST.scene || !ST.camera || !ST.controls) throw new Error('3D view is not ready');
    useCam(ST.cameraP);
    const { renderer, camera, controls } = ST;
    const { cv, ctx } = makeCanvas(THUMB_W, THUMB_H);
    const { ctx: fgCtx } = makeCanvas(THUMB_W, THUMB_H);
    const target = createThumbCaptureTarget(renderer, THUMB_W, THUMB_H);
    const oldTarget = renderer.getRenderTarget();
    const oldClear = new THREE.Color();
    renderer.getClearColor(oldClear);
    const oldAlpha = renderer.getClearAlpha(), oldFitAspect = ST.fitAspect;
    const oldPos = camera.position.clone();
    const oldUp = camera.up.clone();
    const oldCtrlTarget = controls.target.clone();
    const persp = perspectiveOf(camera);
    const oldAspect = persp ? persp.aspect : null;
    const oldFov = persp ? persp.fov : null;
    const oldView = persp?.view ? { ...persp.view } : null;
    const restoreLayers = showOverlayLayers(camera);
    try {
      ST.fitAspect = THUMB_W / THUMB_H;
      if (persp) {
        persp.clearViewOffset?.();
        persp.aspect = THUMB_W / THUMB_H;
        applyReferenceFov(persp, THUMB_W / THUMB_H);
        persp.updateProjectionMatrix();
      }
      renderer.setClearColor(0x000000, 0);
      applyCanonicalConfigureState({ baseline: true });
      ST.spreadRoot.updateMatrixWorld(true);
      const samples = fitSamples(undefined, { asIs: true });
      if (!samples.pts.length) throw new Error('project thumbnail has nothing visible to frame in this build');
      ST.fitAspect = TILE_CROP_ASPECT;
      if (persp) {
        persp.aspect = TILE_CROP_ASPECT;
        persp.updateProjectionMatrix();
      }
      fitTo(samples, projectPictureDir(String(PROJECT_STATE.projKey || '')), 1, { cover: PROJECT_TILE_COVER, normalized: false });
      frameProjectedSamples(samples.pts, persp || camera, controls, PROJECT_TILE_COVER);
      ST.fitAspect = THUMB_W / THUMB_H;
      if (persp) {
        persp.aspect = THUMB_W / THUMB_H;
        persp.updateProjectionMatrix();
      }
      applyLight();
      const buffer = target.capture(ST.scene, camera);
      if (thumbBufferIsBlank(buffer)) throw new Error('project thumbnail capture produced an empty frame');
      paintRenderOverThumbnailBackdrop(ctx, fgCtx, buffer, THUMB_W, THUMB_H);
      return cv.toDataURL('image/jpeg', 0.88);
    } finally {
      renderer.setRenderTarget(oldTarget);
      renderer.setClearColor(oldClear, oldAlpha);
      restoreLayers();
      ST.fitAspect = oldFitAspect;
      camera.position.copy(oldPos);
      camera.up.copy(oldUp);
      controls.target.copy(oldCtrlTarget);
      restorePerspective(persp, oldAspect, oldFov, oldView);
      controls.update();
      applyLight();
      target.dispose();
      invalidate(2);
    }
  } catch (error) {
    console.warn('build thumb', error);
    return '';
  } finally {
    try {
      if (activeBuild() && SEQUENCE_STATE.SEQ?.steps.length) applyConsumerState(CURSOR_STATE.cur, CURSOR_STATE.t);
    } catch (_) {}
    invalidate();
  }
}
