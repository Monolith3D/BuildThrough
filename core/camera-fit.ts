import * as THREE from 'three';
import { ST } from './state.js';
import { ORIENT_STATE } from './state.js';
import { CURSOR_STATE } from './state-cursor.js';
import { SEQUENCE_STATE } from './state-sequence.js';
import { SETTINGS_STATE } from './state-settings.js';
import { REFERENCE_TAN_HALF_H, REFERENCE_TAN_HALF_V } from './reference-frame.js';
import { resolveCoverView, resolveStepView } from './view-link.js';
import { compositionFrame } from './viewport-safe.js';
import { at } from './checked.js';

export function useCam(cam: THREE.PerspectiveCamera | THREE.OrthographicCamera) {
  if (ST.camera === cam) return;
  cam.position.copy(ST.camera.position);
  cam.quaternion.copy(ST.camera.quaternion);
  cam.up.set(0, 1, 0);
  ST.camera = cam;
  ST.controls.object = cam;
}

const ISO_FLAT = new THREE.Vector3(-0.6124, 0.5, 0.6124);

function cfgCamDir() {
  const v = SETTINGS_STATE.cfgCamDir || (SETTINGS_STATE.BUILDER_SETTINGS && SETTINGS_STATE.BUILDER_SETTINGS.cfgCameraDir);
  if (Array.isArray(v) && v.length === 3 && v.every(Number.isFinite)) return new THREE.Vector3(v[0], v[1], v[2]).normalize();
  return null;
}

export function homeIso() { return configureIso(); }

export function configureIso() { return cfgCamDir() || ISO_FLAT; }

export function projectPictureDir(project: string) {
  const v: unknown = SETTINGS_STATE.BUILDER_SETTINGS?.projectPresentation?.[project]?.['thumbnailDir'];
  const dir = Array.isArray(v) && v.length === 3 && v.every(n => typeof n === 'number' && Number.isFinite(n)) ? (v as number[]) : [];
  return dir.some(n => n !== 0) ? new THREE.Vector3().fromArray(dir).normalize() : configureIso();
}

export interface FitToOptions { cover?: number; normalized?: boolean; revolve?: boolean }
export function fitCover(options: FitToOptions | undefined) {
  const value = Number(options && options.cover);
  return Number.isFinite(value) && value > 0 ? Math.min(1, value) : 1;
}

const REVOLVE_STEPS = 16;

export function revolvedSamples(pts: ArrayLike<number>, steps: number = REVOLVE_STEPS): Float64Array {
  const n = pts.length - pts.length % 3;
  if (!n || steps < 2) return Float64Array.from(pts);
  let xn = Infinity;
  let xx = -Infinity;
  let zn = Infinity;
  let zx = -Infinity;
  for (let i = 0; i < n; i += 3) {
    const x = at(pts, i);
    const z = at(pts, i + 2);
    if (x < xn) xn = x;
    if (x > xx) xx = x;
    if (z < zn) zn = z;
    if (z > zx) zx = z;
  }
  const ax = (xn + xx) / 2;
  const az = (zn + zx) / 2;
  const cos = new Float64Array(steps);
  const sin = new Float64Array(steps);
  for (let k = 0; k < steps; k++) {
    const a = k * 2 * Math.PI / steps;
    cos[k] = Math.cos(a);
    sin[k] = Math.sin(a);
  }
  const out = new Float64Array(n * steps);
  let w = 0;
  for (let i = 0; i < n; i += 3) {
    const dx = at(pts, i) - ax;
    const y = at(pts, i + 1);
    const dz = at(pts, i + 2) - az;
    for (let k = 0; k < steps; k++) {
      const c = at(cos, k);
      const s = at(sin, k);
      out[w++] = ax + dx * c - dz * s;
      out[w++] = y;
      out[w++] = az + dx * s + dz * c;
    }
  }
  return out;
}

export function explicitFitAspect() {
  const explicit = Number(ST.fitAspect);
  return Number.isFinite(explicit) && explicit > 0 ? explicit : null;
}

export function fitAspect() {
  const explicit = explicitFitAspect();
  if (explicit != null) return Math.min(8, Math.max(0.3, explicit));
  const safe = compositionFrame();
  if (safe) return Math.min(8, Math.max(0.3, safe.sw / safe.sh));
  const cam = ST.camera;
  if (cam instanceof THREE.PerspectiveCamera && Number.isFinite(cam.aspect) && cam.aspect > 0) return Math.min(8, Math.max(0.3, cam.aspect));
  const c = ST.canvas, raw = (c && c.clientHeight) ? (c.clientWidth / c.clientHeight) : 1.6;
  return Math.min(8, Math.max(0.3, raw || 1.6));
}

export function rectFit(pts: ArrayLike<number>, dir: THREE.Vector3, m: number, cover: number = 1) {
  const f = dir.clone().normalize();
  const r = new THREE.Vector3(0, 1, 0).cross(f);
  if (r.lengthSq() < 1e-8) r.set(1, 0, 0);
  r.normalize();
  const u = f.clone().cross(r);
  const n = pts.length - pts.length % 3;
  let xn = 1e30;
  let xx = -1e30;
  let yn = 1e30;
  let yx = -1e30;
  let zn = 1e30;
  let zx = -1e30;
  for (let i = 0; i < n; i += 3) {
    const px = at(pts, i);
    const py = at(pts, i + 1);
    const pz = at(pts, i + 2);
    const x = px * r.x + py * r.y + pz * r.z;
    const y = px * u.x + py * u.y + pz * u.z;
    const z = px * f.x + py * f.y + pz * f.z;
    if (x < xn) xn = x;
    if (x > xx) xx = x;
    if (y < yn) yn = y;
    if (y > yx) yx = y;
    if (z < zn) zn = z;
    if (z > zx) zx = z;
  }
  const cx = (xn + xx) / 2;
  const cy = (yn + yx) / 2;
  const zc = (zn + zx) / 2;
  const k = (Number.isFinite(cover) && cover > 0 ? Math.min(1, cover) : 1);
  const fitV = REFERENCE_TAN_HALF_V * k;
  const fitH = REFERENCE_TAN_HALF_H * k;
  let need = 1, flat = 1;
  for (let i = 0; i < n; i += 3) {
    const px = at(pts, i);
    const py = at(pts, i + 1);
    const pz = at(pts, i + 2);
    const x = px * r.x + py * r.y + pz * r.z;
    const y = px * u.x + py * u.y + pz * u.z;
    const z = px * f.x + py * f.y + pz * f.z;
    const across = Math.max(Math.abs(x - cx) / fitH, Math.abs(y - cy) / fitV);
    const d = (z - zc) + across;
    if (d > need) need = d;
    if (across > flat) flat = across;
  }
  const dist = need * m;
  const target = r.clone().multiplyScalar(cx).addScaledVector(u, cy).addScaledVector(f, zc);
  return { target, dist, flat: flat * m, f, u };
}

export function effectiveViewAt(stepIdx: number, vi: number) {
  const steps = SEQUENCE_STATE.SEQ && SEQUENCE_STATE.SEQ.steps;
  return ST.coverRender ? resolveCoverView(steps, stepIdx, vi) : resolveStepView(steps, stepIdx, vi);
}

export function orthographicAt(stepIdx: number, vi: number) {
  const v = effectiveViewAt(stepIdx, vi);
  return !!v && !Array.isArray(v) && v.projection === 'orthographic';
}

export function savedZoom(stepIdx: number, vi: number) {
  const q = effectiveViewAt(stepIdx, vi);
  return (q && !Array.isArray(q) && typeof q.z === 'number' && q.z > 0) ? q.z : 1;
}

export function effZoom(stepIdx: number, vi: number) {
  return (ORIENT_STATE.orienting === vi && stepIdx === CURSOR_STATE.cur) ? ORIENT_STATE.orientZ : savedZoom(stepIdx, vi);
}
