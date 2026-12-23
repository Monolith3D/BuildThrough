import * as THREE from 'three';
import { applyReferenceFov, referenceFovDegrees } from './reference-frame.js';
import { ST } from './state.js';
import { SURFACES_STATE } from './state-surfaces.js';
import { islandBox, publishSceneRect, sceneAreaActive, sceneRectFromFrame, scrimFadeEdge, type SceneRect } from './viewport.js';

export interface SafeViewport {
  W: number;
  H: number;
  sx: number;
  sy: number;
  sw: number;
  sh: number;
  cx: number;
  cy: number
}

const BAND_COVERAGE = 0.6, MIN_SAFE = 0.3;
const CHROME_SELECTORS = '.play,#pvCap,#pvTop,.bartop,.builder-page-top,#orientBar,#orTop';
const POINTER_SELECTORS = '#pvIsland,#cfgBar,#introCol,#cfgHd';
let _frame: SafeViewport | null = null, _signature = '';
const _size = new THREE.Vector2();

function measure(): SafeViewport | null {
  const canvas = ST.canvas;
  if (!canvas || typeof document === 'undefined' || typeof getComputedStyle !== 'function' || (!SURFACES_STATE.configOn && !document.body)) return null;
  const rect = canvas.getBoundingClientRect();
  const W = rect.width;
  const H = rect.height;
  if (!(W > 1 && H > 1)) return null;
  let top = 0;
  let bottom = H;
  let left = 0;
  let right = W;
  document.querySelectorAll(sceneAreaActive() ? CHROME_SELECTORS : CHROME_SELECTORS + ',' + POINTER_SELECTORS).forEach(el => {
    if (el === canvas) return;
    const style = getComputedStyle(el);
    if (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity || '1') <= 0.01) return;
    const r = el.getBoundingClientRect();
    if (!(r.width > 0 && r.height > 0)) return;
    const x0 = r.left - rect.left;
    const y0 = r.top - rect.top;
    const x1 = x0 + r.width;
    const y1 = y0 + r.height;
    if (x1 <= 0 || y1 <= 0 || x0 >= W || y0 >= H) return;
    if (Math.min(x1, W) - Math.max(x0, 0) >= W * BAND_COVERAGE) {
      if ((y0 + y1) / 2 < H / 2) top = Math.max(top, Math.min(y1, H));
      else bottom = Math.min(bottom, Math.max(y0, 0));
    }
    else if (Math.min(y1, H) - Math.max(y0, 0) >= H * BAND_COVERAGE) {
      if ((x0 + x1) / 2 < W / 2) left = Math.max(left, Math.min(x1, W));
      else right = Math.min(right, Math.max(x0, 0));
    }
  });
  const fade = scrimFadeEdge(rect);
  if (fade?.side === 'right') right = Math.min(right, fade.at);
  else if (fade?.side === 'bottom') bottom = Math.min(bottom, fade.at);
  const relieve = (near: number, far: number, size: number) => {
    const span = far - near, floor = size * MIN_SAFE;
    if (span >= floor) return [near, far] as const;
    const total = near + size - far;
    return total <= 0 ? [0, size] as const : [near - (floor - span) * (near / total), far + (floor - span) * ((size - far) / total)] as const;
  };
  [top, bottom] = relieve(top, bottom, H);
  [left, right] = relieve(left, right, W);
  const sw = right - left, sh = bottom - top;
  return !(sw > 1 && sh > 1) || (sw >= W - 1 && sh >= H - 1) ? null : { W, H, sx: left, sy: top, sw, sh, cx: left + sw / 2, cy: top + sh / 2 };
}

export const compositionFrame = (): SafeViewport | null => _frame;

function pointerSceneRect(frame: SafeViewport | null): SceneRect | null {
  if (!frame || typeof document === 'undefined' || typeof (document as { querySelector?: unknown }).querySelector !== 'function' || !islandBox()) return null;
  const stage = document.querySelector('.stage'), canvas = ST.canvas;
  return stage && canvas && typeof stage.getBoundingClientRect === 'function' ? sceneRectFromFrame(frame, canvas.getBoundingClientRect(), stage.getBoundingClientRect()) : null;
}

export function refreshViewComposition(): boolean {
  const next = measure();
  const signature = next ? [next.W, next.H, next.sx, next.sy, next.sw, next.sh].map(v => Math.round(v / 4) * 4).join(':') : 'full';
  if (!sceneAreaActive()) publishSceneRect(pointerSceneRect(next));
  if (signature === _signature) return false;
  _frame = next;
  _signature = signature;
  return true;
}

export function applyViewComposition(camera: THREE.Camera | null | undefined) {
  if (camera instanceof THREE.OrthographicCamera) {
    applyViewComposition(ST.cameraP);
    matchOrthographic(camera);
    return;
  }
  if (!(camera instanceof THREE.PerspectiveCamera)) return;
  if (!_frame) {
    const W = ST.canvas?.clientWidth || 0, H = ST.canvas?.clientHeight || 0;
    camera.clearViewOffset();
    if (W > 0 && H > 0) camera.aspect = W / H;
    applyReferenceFov(camera, W > 0 && H > 0 ? W / H : camera.aspect);
    camera.updateProjectionMatrix();
    return;
  }
  camera.aspect = _frame.W / _frame.H;
  applyReferenceFov(camera, _frame.sw / _frame.sh, _frame.sh / _frame.H);
  camera.setViewOffset(_frame.W, _frame.H, _frame.W / 2 - _frame.cx, _frame.H / 2 - _frame.cy, _frame.W, _frame.H);
  camera.updateProjectionMatrix();
}

export function ensureViewComposition(camera: THREE.Camera | null | undefined) {
  if (camera instanceof THREE.OrthographicCamera) {
    ensureViewComposition(ST.cameraP);
    matchOrthographic(camera);
    return;
  }
  if (!(camera instanceof THREE.PerspectiveCamera) || !_frame) return;
  const size = ST.renderer?.getSize(_size);
  if (size && (Math.abs(size.x - _frame.W) > 1 || Math.abs(size.y - _frame.H) > 1)) {
    ST._resizeDirty = true;
    return;
  }
  const view = camera.view;
  const composed = !!view?.enabled && Math.abs(view.fullWidth - _frame.W) < 0.5 && Math.abs(view.fullHeight - _frame.H) < 0.5
    && Math.abs(view.offsetX - (_frame.W / 2 - _frame.cx)) < 0.5 && Math.abs(view.offsetY - (_frame.H / 2 - _frame.cy)) < 0.5
    && Math.abs(camera.aspect - _frame.W / _frame.H) < 1e-6 && Math.abs(camera.fov - referenceFovDegrees(_frame.sw / _frame.sh, _frame.sh / _frame.H)) < 1e-6;
  if (!composed) applyViewComposition(camera);
}

export function matchOrthographic(camera: THREE.OrthographicCamera, p: THREE.PerspectiveCamera = ST.cameraP) {
  const target = ST.controls.target;
  if (camera.zoom !== 1) {
    camera.position.sub(target).divideScalar(camera.zoom).add(target);
    camera.zoom = 1;
  }
  const h = camera.position.distanceTo(target) * Math.tan(THREE.MathUtils.degToRad(p.fov) / 2), w = h * p.aspect;
  camera.left = -w;
  camera.right = w;
  camera.top = h;
  camera.bottom = -h;
  camera.near = -p.far;
  camera.far = p.far;
  if (p.view?.enabled) camera.setViewOffset(p.view.fullWidth, p.view.fullHeight, p.view.offsetX, p.view.offsetY, p.view.width, p.view.height);
  else camera.clearViewOffset();
  camera.updateProjectionMatrix();
}
