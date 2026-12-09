import * as THREE from 'three';
import { rectFit } from '../../core/camera-fit.js';
import { FIT_M, ISO } from '../../core/constants.js';
import { REFERENCE_TAN_HALF_H as TAN_H, REFERENCE_TAN_HALF_V as TAN_V } from '../../core/reference-frame.js';
import type { Box, Vec3 } from './vec.ts';

export const CAMERA_CLEAR_MM = 35;

const toScene = (p: readonly number[]): THREE.Vector3 => new THREE.Vector3(p[0], p[2], -(p[1] ?? 0));
const toCad = (p: THREE.Vector3): Vec3 => [p.x, -p.z, p.y];

export interface CameraFit { camera: Vec3; target: Vec3; back: Vec3; dist: number; zoom: number }

const viewQuat = (q: readonly number[] | null): THREE.Quaternion => q && q.length === 4 ? new THREE.Quaternion(q[0], q[1], q[2], q[3]) : new THREE.Quaternion();
const F = ISO.clone().normalize(), R = new THREE.Vector3(0, 1, 0).cross(F).normalize(), U = F.clone().cross(R);
const onScreen = (p: readonly number[], view: THREE.Quaternion): Vec3 => { const s = toScene(p).applyQuaternion(view); return [s.dot(R), s.dot(U), s.dot(F)]; };
export function viewBasis(q: readonly number[] | null): { right: Vec3; up: Vec3; back: Vec3 } {
  const undo = viewQuat(q).invert(), back = (v: THREE.Vector3): Vec3 => toCad(v.clone().applyQuaternion(undo));
  return { right: back(R), up: back(U), back: back(F) };
}

export function boxCorners(b: Box): Vec3[] {
  return Array.from({ length: 8 }, (_, k) => [k & 1 ? b.max[0] : b.min[0], k & 2 ? b.max[1] : b.min[1], k & 4 ? b.max[2] : b.min[2]] as Vec3);
}
export function partCorners(local: Box, world: readonly (readonly number[])[], offset: readonly number[]): Vec3[] {
  return boxCorners(local).map(p => [0, 1, 2].map(i => (world[i]?.[0] ?? 0) * p[0] + (world[i]?.[1] ?? 0) * p[1] + (world[i]?.[2] ?? 0) * p[2] + (world[i]?.[3] ?? 0) + (offset[i] ?? 0)) as Vec3);
}

export function builderCamera(focus: readonly Vec3[], q: readonly number[] | null, zoom = 1, flat = false): CameraFit | null {
  if (!focus.length) return null;
  const view = viewQuat(q), undo = view.clone().invert(), pts: number[] = [];
  for (const p of focus) pts.push(...toScene(p).applyQuaternion(view).toArray());
  const fit = rectFit(pts, ISO, FIT_M);
  const z = zoom > 0 ? zoom : 1, back = (v: THREE.Vector3): Vec3 => toCad(v.clone().applyQuaternion(undo));
  const dist = flat ? fit.flat : fit.dist;
  return { camera: back(fit.target.clone().addScaledVector(fit.f, dist / z)), target: back(fit.target), back: back(fit.f), dist, zoom: z };
}

export interface FitExtent { lo: Vec3; hi: Vec3; reach: [number, number, number, number] }
export function fitExtent(points: readonly Vec3[], q: readonly number[] | null): FitExtent | null {
  if (!points.length) return null;
  const view = viewQuat(q);
  const lo: Vec3 = [Infinity, Infinity, Infinity], hi: Vec3 = [-Infinity, -Infinity, -Infinity];
  const reach: [number, number, number, number] = [-Infinity, -Infinity, -Infinity, -Infinity];
  for (const p of points) {
    const [x, y, z] = onScreen(p, view);
    for (const [i, v] of [x, y, z].entries()) { lo[i] = Math.min(lo[i] as number, v); hi[i] = Math.max(hi[i] as number, v); }
    reach[0] = Math.max(reach[0], z + x / TAN_H); reach[1] = Math.max(reach[1], z - x / TAN_H);
    reach[2] = Math.max(reach[2], z + y / TAN_V); reach[3] = Math.max(reach[3], z - y / TAN_V);
  }
  return { lo, hi, reach };
}
export function screenShift(o: Vec3, q: readonly number[] | null): Vec3 {
  return onScreen(o, viewQuat(q));
}
export function translatedFitDistance(extent: FitExtent, shifts: readonly Vec3[]): number {
  if (!shifts.length) return FIT_M;
  let x0 = Infinity, y0 = Infinity, z0 = Infinity, x1 = -Infinity, y1 = -Infinity, z1 = -Infinity;
  for (const [x, y, z] of shifts) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); z0 = Math.min(z0, z); z1 = Math.max(z1, z); }
  const cx = (extent.lo[0] + x0 + extent.hi[0] + x1) / 2, cy = (extent.lo[1] + y0 + extent.hi[1] + y1) / 2, zc = (extent.lo[2] + z0 + extent.hi[2] + z1) / 2;
  const [a, b, c, d] = extent.reach;
  let need = 1;
  for (const [x, y, z] of shifts) need = Math.max(need, a + z + (x - cx) / TAN_H - zc, b + z - (x - cx) / TAN_H - zc, c + z + (y - cy) / TAN_V - zc, d + z - (y - cy) / TAN_V - zc);
  return need * FIT_M;
}

const grown = (b: Box, by: number): Box => ({ min: b.min.map(v => v - by) as Vec3, max: b.max.map(v => v + by) as Vec3 });
const inside = (p: Vec3, b: Box): boolean => [0, 1, 2].every(i => (p[i] as number) > (b.min[i] as number) && (p[i] as number) < (b.max[i] as number));

export function boxesAround(p: Vec3, boxes: readonly Box[], clear = CAMERA_CLEAR_MM): number[] {
  return boxes.flatMap((b, i) => inside(p, grown(b, clear)) ? [i] : []);
}

export function clearZoom(fit: CameraFit, boxes: readonly Box[], clear = CAMERA_CLEAR_MM): number {
  let t = fit.dist / fit.zoom;
  const at = (s: number): Vec3 => [fit.target[0] + fit.back[0] * s, fit.target[1] + fit.back[1] * s, fit.target[2] + fit.back[2] * s];
  for (let n = 0; n < 64; n++) {
    const hits = boxesAround(at(t), boxes, clear);
    if (!hits.length) break;
    let exit = t;
    for (const i of hits) {
      const b = grown(boxes[i] as Box, clear);
      let far = Infinity;
      for (let a = 0; a < 3; a++) {
        const d = fit.back[a] as number, o = fit.target[a] as number;
        if (Math.abs(d) < 1e-12) continue;
        const s1 = ((b.min[a] as number) - o) / d, s2 = ((b.max[a] as number) - o) / d;
        far = Math.min(far, Math.max(s1, s2));
      }
      if (Number.isFinite(far)) exit = Math.max(exit, far + 1e-3);
    }
    if (exit <= t) break;
    t = exit;
  }
  return Math.min(fit.zoom, fit.dist / t);
}
