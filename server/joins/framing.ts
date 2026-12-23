import * as THREE from 'three';
import { rectFit } from '../../core/camera-fit.js';
import { FIT_M, ISO } from '../../core/constants.js';
import { REFERENCE_TAN_HALF_H as TAN_H, REFERENCE_TAN_HALF_V as TAN_V } from '../../core/reference-frame.js';
import { boxCorners, type Box, type Vec3 } from './vec.ts';
export { boxCorners };

export const CAMERA_CLEAR_MM = 35;

const toScene = (p: readonly number[]): THREE.Vector3 => new THREE.Vector3(p[0], p[2], -(p[1] ?? 0));
const toCad = (p: THREE.Vector3): Vec3 => [p.x, -p.z, p.y];

export interface CameraFit {
  camera: Vec3;
  target: Vec3;
  back: Vec3;
  dist: number;
  zoom: number
}

const viewQuat = (q: readonly number[] | null): THREE.Quaternion => q && q.length === 4 ? new THREE.Quaternion(q[0], q[1], q[2], q[3]) : new THREE.Quaternion();
const F = ISO.clone().normalize();
const R = new THREE.Vector3(0, 1, 0).cross(F).normalize();
const U = F.clone().cross(R);
const onScreen = (p: readonly number[], view: THREE.Quaternion): Vec3 => {
  const s = toScene(p).applyQuaternion(view);
  return [s.dot(R), s.dot(U), s.dot(F)];
};
export function viewBasis(q: readonly number[] | null): { right: Vec3; up: Vec3; back: Vec3 } {
  const undo = viewQuat(q).invert();
  const back = (v: THREE.Vector3): Vec3 => toCad(v.clone().applyQuaternion(undo));
  return { right: back(R), up: back(U), back: back(F) };
}

export const partCorners = (local: Box, world: readonly (readonly number[])[], offset: readonly number[]): Vec3[] =>
  boxCorners(local).map(p => [0, 1, 2].map(i => (world[i]?.[0] ?? 0) * p[0] + (world[i]?.[1] ?? 0) * p[1] + (world[i]?.[2] ?? 0) * p[2] + (world[i]?.[3] ?? 0) + (offset[i] ?? 0)) as Vec3);

const scratch = new THREE.Vector3();

export function builderCamera(focus: readonly Vec3[], q: readonly number[] | null, zoom = 1, flat = false): CameraFit | null {
  if (!focus.length) return null;
  const view = viewQuat(q);
  const undo = view.clone().invert();
  const pts = new Float64Array(focus.length * 3);
  for (let i = 0; i < focus.length; i++) {
    const p = focus[i] as Vec3;
    scratch.set(p[0], p[2], -(p[1] ?? 0)).applyQuaternion(view);
    pts[i * 3] = scratch.x;
    pts[i * 3 + 1] = scratch.y;
    pts[i * 3 + 2] = scratch.z;
  }
  const fit = rectFit(pts, ISO, FIT_M);
  const z = zoom > 0 ? zoom : 1;
  const back = (v: THREE.Vector3): Vec3 => toCad(v.clone().applyQuaternion(undo));
  const dist = flat ? fit.flat : fit.dist;
  return { camera: back(fit.target.clone().addScaledVector(fit.f, dist / z)), target: back(fit.target), back: back(fit.f), dist, zoom: z };
}

export interface FitExtent { lo: Vec3; hi: Vec3; reach: [number, number, number, number] }
export function fitExtent(points: readonly Vec3[], q: readonly number[] | null): FitExtent | null {
  if (!points.length) return null;
  const view = viewQuat(q);
  const lo: Vec3 = [Infinity, Infinity, Infinity];
  const hi: Vec3 = [-Infinity, -Infinity, -Infinity];
  const reach: [number, number, number, number] = [-Infinity, -Infinity, -Infinity, -Infinity];
  for (const p of points) {
    const [x, y, z] = onScreen(p, view);
    for (const [i, v] of [x, y, z].entries()) {
      lo[i] = Math.min(lo[i] as number, v);
      hi[i] = Math.max(hi[i] as number, v);
    }
    reach[0] = Math.max(reach[0], z + x / TAN_H);
    reach[1] = Math.max(reach[1], z - x / TAN_H);
    reach[2] = Math.max(reach[2], z + y / TAN_V);
    reach[3] = Math.max(reach[3], z - y / TAN_V);
  }
  return { lo, hi, reach };
}
export const screenShift = (o: Vec3, q: readonly number[] | null): Vec3 => onScreen(o, viewQuat(q));
export function translatedFitDistance(extent: FitExtent, shifts: readonly Vec3[]): number {
  if (!shifts.length) return FIT_M;
  let x0 = Infinity;
  let y0 = Infinity;
  let z0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  let z1 = -Infinity;
  for (const [x, y, z] of shifts) {
    x0 = Math.min(x0, x);
    x1 = Math.max(x1, x);
    y0 = Math.min(y0, y);
    y1 = Math.max(y1, y);
    z0 = Math.min(z0, z);
    z1 = Math.max(z1, z);
  }
  const cx = (extent.lo[0] + x0 + extent.hi[0] + x1) / 2;
  const cy = (extent.lo[1] + y0 + extent.hi[1] + y1) / 2;
  const zc = (extent.lo[2] + z0 + extent.hi[2] + z1) / 2;
  const [a, b, c, d] = extent.reach;
  let need = 1;
  for (const [x, y, z] of shifts) need = Math.max(need, a + z + (x - cx) / TAN_H - zc, b + z - (x - cx) / TAN_H - zc, c + z + (y - cy) / TAN_V - zc, d + z - (y - cy) / TAN_V - zc);
  return need * FIT_M;
}

export const pointInGrown = (px: number, py: number, pz: number, b: Box, clear = CAMERA_CLEAR_MM): boolean =>
  px > b.min[0] - clear && px < b.max[0] + clear
  && py > b.min[1] - clear && py < b.max[1] + clear
  && pz > b.min[2] - clear && pz < b.max[2] + clear;

export function solidBoxes(corners: readonly Vec3[]): Box[] {
  return Array.from({ length: corners.length / 8 }, (_, i) => {
    const min: Vec3 = [Infinity, Infinity, Infinity], max: Vec3 = [-Infinity, -Infinity, -Infinity];
    for (const p of corners.slice(i * 8, i * 8 + 8)) for (const a of [0, 1, 2] as const) { min[a] = Math.min(min[a], p[a]); max[a] = Math.max(max[a], p[a]); }
    return { min, max };
  });
}

export function clearZoom(fit: CameraFit, boxes: readonly Box[], clear = CAMERA_CLEAR_MM): number {
  let t = fit.dist / fit.zoom;
  const [tx, ty, tz] = fit.target, [bx, by, bz] = fit.back;
  for (let n = 0; n < 64; n++) {
    const px = tx + bx * t;
    const py = ty + by * t;
    const pz = tz + bz * t;
    let hit = false, exit = t;
    for (let i = 0; i < boxes.length; i++) {
      const b = boxes[i];
      if (!b || !pointInGrown(px, py, pz, b, clear)) continue;
      hit = true;
      let far = Infinity;
      for (let a = 0; a < 3; a++) {
        const d = fit.back[a] as number, o = fit.target[a] as number;
        if (Math.abs(d) < 1e-12) continue;
        const s1 = ((b.min[a] as number) - clear - o) / d, s2 = ((b.max[a] as number) + clear - o) / d;
        far = Math.min(far, Math.max(s1, s2));
      }
      if (Number.isFinite(far)) exit = Math.max(exit, far + 1e-3);
    }
    if (!hit || exit <= t) break;
    t = exit;
  }
  return Math.min(fit.zoom, fit.dist / t);
}
