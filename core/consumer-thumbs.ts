import { projectKeys } from './project-links.ts';
import * as THREE from 'three';
import { ST } from './state.ts';
import { CURSOR_STATE, setCursor } from './state-cursor.ts';
import { PROJECT_STATE, projectLease } from './state-project.ts';
import { staticBundleId } from './data-transport.ts';
import { SURFACES_STATE } from './state-surfaces.ts';
import { GUIDE_STATE, pages } from './state-guide.ts';
import { MODEL_STATE } from './state-model.ts';
import { MATRIX_STATE } from './state-matrix.ts';
import { at, must } from './checked.ts';
import { fitAll, fitSamples, fitStagePreview, fitTo } from './consumer-fit.ts';
import { applyCanonicalConfigureState } from './configure-state.ts';
import { projectPictureDir, useCam } from './camera-fit.ts';
import { PROJECT_CARD_H, PROJECT_CARD_W, PROJECT_TILE_COVER } from './constants.ts';
import { showOverlayLayers, syncCameraLayers } from './project-plugins.ts';
import { routeConfigCode } from './builder-route.ts';
import { applyLight } from './appearance.ts';
import { buildLabel, currentBuildId } from './config-resolve.ts';
import { invalidate, resetCells } from './instance.ts';
import type { BuildGuide, BuildPage } from './guide.ts';
import { clearFaceHighlights, syncFaceHighlights } from './face-highlights.ts';
import { inGuideOf } from './guest-guide.ts';
import { showPage } from './page-player.ts';
import { applyReferenceFov } from './reference-frame.ts';
import { paintRenderOverThumbnailBackdrop } from './thumb-backdrop.ts';
import { createThumbCaptureTarget, type ThumbCaptureTarget } from './thumb-target.ts';

const STORED_PREFIX = 'monolith-stage-covers|';
interface ThumbnailJob { g: string; page: BuildPage }
type ViewCopy = { enabled: boolean; fullWidth: number; fullHeight: number; offsetX: number; offsetY: number; width: number; height: number };
interface ThumbnailSession {
  W: number;
  H: number;
  target: ThumbCaptureTarget;
  cv: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
  fgCtx: CanvasRenderingContext2D;
}
export interface ThumbnailCache {
  key: string | null;
  thumbs: Record<string, string>;
  running?: boolean;
  complete?: boolean;
  error?: string;
  onCover?: ((stage: string, cover: string) => void) | null
}

const cacheKey = () => ([currentBuildId() || routeConfigCode(), buildLabel()].filter(Boolean).join('~') || 'build') + '|guide:' + (GUIDE_STATE.GUIDE?.rev || 0) + '|size:' + JSON.stringify(GUIDE_STATE.OPEN?.build.size ?? null) + '|pages:' + pages().length;
const storedKey = (key: string, project = PROJECT_STATE.projKey || ''): string | null => {
  const b = staticBundleId();
  return b ? STORED_PREFIX + b + '|' + project + '|' + key : null;
};
const nextTask = () => new Promise<void>(r => { requestAnimationFrame(() => setTimeout(r)); });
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
  return { cv: c, ctx: must(c.getContext('2d', { willReadFrequently: true }), 'thumbnail 2d context') };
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

const ofThisBuild = (key: string, project: string): boolean => {
  const start = storedKey(currentBuildId() || routeConfigCode(), project);
  return !!start && key.startsWith(start) && /^[~|]/.test(key.slice(start.length));
};
const forgetCovers = (keep: (key: string) => boolean): void => {
  for (const key of Object.keys(sessionStorage)) if (key.startsWith(STORED_PREFIX) && !keep(key)) sessionStorage.removeItem(key);
};
export function storeCovers(key: string, thumbs: Record<string, string>): void {
  try {
    const stored = storedKey(key), text = JSON.stringify(thumbs), partners = (MATRIX_STATE.MAT?.combination?.members ?? []).filter(({ id }) => id !== PROJECT_STATE.projKey);
    if (!stored) return;
    forgetCovers(name => name === stored || partners.some(({ id }) => ofThisBuild(name, id)));
    try { sessionStorage.setItem(stored, text); } catch (_) {
      forgetCovers(name => name === stored);
      sessionStorage.setItem(stored, text);
    }
  } catch (_) {}
}

export function storedCoversOf(project: string, { guide, pages: own }: BuildGuide): Record<string, string> {
  try {
    const key = Object.keys(sessionStorage).find(name => ofThisBuild(name, project) && name.includes('|guide:' + (guide.rev || 0) + '|') && name.endsWith('|pages:' + own.length));
    return (JSON.parse(key && sessionStorage.getItem(key) || '{}') ?? {}) as Record<string, string>;
  } catch (_) {}
  return {};
}

export function stageJobs(): ThumbnailJob[] {
  return (GUIDE_STATE.OPEN?.tiles ?? []).map(page => ({ g: page.stage.label, page }));
}

function beginCapture(): ThumbnailSession {
  clearFaceHighlights();
  const W = 800, H = 450, { cv, ctx } = makeCanvas(W, H), { ctx: fgCtx } = makeCanvas(W, H);
  return { W, H, target: createThumbCaptureTarget(ST.renderer, W, H), cv, ctx, fgCtx };
}

function borrowView(aspect: number): () => void {
  const { renderer, fitAspect } = ST, { cur, t } = CURSOR_STATE, cam = ST.cameraP instanceof THREE.PerspectiveCamera ? ST.cameraP : null;
  const lens = cam && { aspect: cam.aspect, fov: cam.fov, view: cam.view ? { ...cam.view } : null }, clearColor = renderer.getClearColor(new THREE.Color()), clearAlpha = renderer.getClearAlpha(), { layers } = ST.camera, { mask } = layers;
  setCursor('t', 1);
  syncCameraLayers(ST.camera);
  ST.fitAspect = aspect;
  if (cam) {
    cam.clearViewOffset();
    cam.aspect = aspect;
    applyReferenceFov(cam, aspect);
    cam.updateProjectionMatrix();
  }
  renderer.setClearColor(0x000000, 0);
  return () => {
    ST.fitAspect = fitAspect;
    setCursor('cur', cur);
    setCursor('t', t);
    layers.mask = mask;
    if (lens) restorePerspective(cam, lens.aspect, lens.fov, lens.view);
    renderer.setClearColor(clearColor, clearAlpha);
  };
}

function captureJob(session: ThumbnailSession, { page }: ThumbnailJob) {
  const cover = !!page.page.tile, previousCover = !!ST.coverRender;
  const giveBack = borrowView(session.W / session.H);
  let framed = page.index;
  while (!cover && pages()[framed]?.follows && !pages()[framed]?.page.keyed) framed--;
  setCursor('cur', framed);
  ST.coverRender = cover;
  try {
    fitStagePreview();
    setCursor('cur', page.index);
    showPage(page.index, 1);
    applyLight();
    paintRenderOverThumbnailBackdrop(session.ctx, session.fgCtx, session.target.capture(ST.scene, ST.camera), session.W, session.H);
    return session.cv.toDataURL('image/jpeg', 0.82);
  } finally {
    ST.coverRender = previousCover;
    giveBack();
  }
}

function endCapture(session: ThumbnailSession) {
  session.target.dispose();
  resetCells();
  showPage(CURSOR_STATE.cur, CURSOR_STATE.t);
  syncFaceHighlights(pages()[CURSOR_STATE.cur] ?? null);
  if (SURFACES_STATE.builderPreview) fitStagePreview();
  else if (!SURFACES_STATE.introScene) fitAll();
  applyLight();
  invalidate();
}

type Within = <T>(run: () => T) => T | undefined;
const athome: Within = run => run();
const beside = new WeakMap<BuildGuide, ThumbnailCache>();
let drawing = Promise.resolve();
const noneComing = (stages: readonly string[], cache: ThumbnailCache): void => { for (const g of stages) if (!cache.thumbs[g]) cache.onCover?.(g, ''); };
export const coverLease = (): (() => boolean) => {
  const project = projectLease(), key = cacheKey();
  return () => project.current() && cacheKey() === key;
};
const settled = (cache: ThumbnailCache, stages: readonly string[]): void => { queueMicrotask(() => { noneComing(stages, cache); }); };
function drawCovers(cache: ThumbnailCache, stages: readonly string[], wanted: () => boolean, within = athome, shapes?: () => Promise<void>): void {
  const sameBuild = coverLease(), current = (): boolean => sameBuild() && wanted();
  const draw = (): void => { drawing = drawing.then(nextTask).then(() => captureIncrementally(cache, stages, current, within)).catch((error: unknown) => { console.warn('thumbs', error); }); };
  Object.assign(cache, { running: true, error: '' });
  if (!shapes) draw(); else void shapes().then(draw, (error: unknown) => {
    Object.assign(cache, { running: false, error: String(error) });
    if (current()) noneComing(stages, cache);
    console.warn('The stage pictures wait for a model that did not load', error);
  });
}
async function captureIncrementally(cache: ThumbnailCache, stages: readonly string[], wanted: () => boolean, within: Within) {
  if (!wanted()) { cache.running = false; return; }
  let session: ThumbnailSession | null = null;
  try {
    session = beginCapture();
    for (const g of (within(stageJobs) ?? []).map(job => job.g).filter(g => !cache.thumbs[g])) {
      if (!wanted() || !SURFACES_STATE.builderOn || SURFACES_STATE.builderPreview || SURFACES_STATE.configOn) return;
      const taken = session, cover = within(() => captureJob(taken, must(stageJobs().find(job => job.g === g), g)));
      if (cover) {
        cache.thumbs[g] = cover;
        cache.onCover?.(g, cover);
      }
      await nextTask();
    }
    if (!wanted()) return;
    cache.complete = true;
    within(() => { storeCovers(cacheKey(), cache.thumbs); });
  } catch (error) {
    cache.error = error instanceof Error ? error.message : String(error);
    console.warn('thumbs', error);
  } finally {
    if (session) endCapture(session);
    cache.running = false;
    if (cache.complete || (cache.error && wanted())) noneComing(stages, cache);
    if (cache.complete) ST.renderer.render(ST.scene, ST.camera);
  }
}

export function ensureConsumerBuildThumbs(onCover: ThumbnailCache['onCover'] = null): Record<string, string> {
  const key = cacheKey();
  let cache = ST._thumbCache;
  if (cache && cache.key === key) {
    cache.onCover = onCover;
    if (!cache.complete && !cache.running) drawOwn(cache);
    else if (cache.complete) settled(cache, stageJobs().map(({ g }) => g));
    return cache.thumbs || {};
  }
  const stored = readStoredCovers(key);
  if (stored) {
    ST._thumbCache = { key, thumbs: stored, running: false, complete: true, error: '', onCover };
    settled(ST._thumbCache, stageJobs().map(({ g }) => g));
    return stored;
  }
  cache = { key, thumbs: {}, running: true, complete: false, error: '', onCover };
  ST._thumbCache = cache;
  drawOwn(cache);
  return cache.thumbs;
}
const drawOwn = (cache: ThumbnailCache): void => { drawCovers(cache, stageJobs().map(({ g }) => g), () => ST._thumbCache === cache); };

export function ensureCoversBeside(project: string, open: BuildGuide, onCover: (stage: string, cover: string) => void, shapes: () => Promise<void>): Record<string, string> {
  const key = cacheKey(), known = beside.get(open), cache: ThumbnailCache = known?.key === key ? known : { key, thumbs: storedCoversOf(project, open) };
  beside.set(open, cache);
  cache.onCover = onCover;
  const stages = open.tiles.map(({ stage }) => stage.label);
  if (!cache.running && !cache.complete && stages.some(g => !cache.thumbs[g])) drawCovers(cache, stages, () => beside.get(open) === cache, run => inGuideOf(project, run), shapes);
  else if (cache.complete) settled(cache, stages);
  return cache.thumbs;
}

export function ensureConsumerStageThumb(g: string): string {
  if (!g || !pages().length || !ST.renderer || typeof THREE === 'undefined') return '';
  const key = cacheKey();
  let cache = ST._thumbCache;
  if (!cache || cache.key !== key) {
    cache = { key, thumbs: {}, running: false, complete: false, error: '', onCover: null };
    ST._thumbCache = cache;
  }
  if (cache.thumbs[g]) return cache.thumbs[g];
  if (cache.running) return '';
  const camera = ST.camera;
  const controls = ST.controls;
  const pos = camera.position.clone();
  const quat = camera.quaternion.clone();
  const up = camera.up.clone();
  const target = controls?.target?.clone() || null;
  const session = beginCapture();
  try {
    const job = stageJobs().find(item => item.g === g);
    if (job) cache.thumbs[g] = captureJob(session, job);
  } catch (error) {
    cache.error = error instanceof Error ? error.message : String(error);
    console.warn('thumbs', error);
  } finally {
    endCapture(session);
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
    const { cv, ctx } = makeCanvas(PROJECT_CARD_W, PROJECT_CARD_H);
    const { ctx: fgCtx } = makeCanvas(PROJECT_CARD_W, PROJECT_CARD_H);
    const target = createThumbCaptureTarget(renderer, PROJECT_CARD_W, PROJECT_CARD_H);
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
      ST.fitAspect = PROJECT_CARD_W / PROJECT_CARD_H;
      if (persp) {
        persp.clearViewOffset?.();
        persp.aspect = PROJECT_CARD_W / PROJECT_CARD_H;
        applyReferenceFov(persp, PROJECT_CARD_W / PROJECT_CARD_H);
        persp.updateProjectionMatrix();
      }
      renderer.setClearColor(0x000000, 0);
      applyCanonicalConfigureState({ baseline: true });
      ST.spreadRoot.updateMatrixWorld(true);
      const samples = fitSamples(undefined, { asIs: true });
      if (!samples.pts.length) throw new Error('project thumbnail has nothing visible to frame in this build');
      fitTo(samples, projectPictureDir(String(PROJECT_STATE.projKey || '')), 1, { cover: PROJECT_TILE_COVER, normalized: false });
      frameProjectedSamples(samples.pts, persp || camera, controls, PROJECT_TILE_COVER);
      applyLight();
      const buffer = target.capture(ST.scene, camera);
      if (thumbBufferIsBlank(buffer)) throw new Error('project thumbnail capture produced an empty frame');
      paintRenderOverThumbnailBackdrop(ctx, fgCtx, buffer, PROJECT_CARD_W, PROJECT_CARD_H);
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
      if (MODEL_STATE.BUILD && pages().length) showPage(CURSOR_STATE.cur, CURSOR_STATE.t);
    } catch (_) {}
    invalidate();
  }
}
