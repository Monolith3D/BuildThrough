import { at, numAt } from '../checked.ts';
import { REFERENCE_FOV_DEGREES as FOV_DEGREES, REFERENCE_FRAME_ASPECT, REFERENCE_TAN_HALF_H, REFERENCE_TAN_HALF_V } from '../../core/reference-frame.ts';
export { FOV_DEGREES, REFERENCE_FRAME_ASPECT, REFERENCE_TAN_HALF_H, REFERENCE_TAN_HALF_V };

export type Vec3 = [number, number, number];
export type Mat4 = readonly number[];
export type Box = readonly [Vec3, Vec3];

export const NEAR = 0.1;
export const FAR = 8000;
export const MESH_RAY_SAMPLE_FLOOR = 3;
export const MESH_RAY_EPS_MM = 0.02;
export const ISO: Vec3 = [-0.5, Math.SQRT1_2, 0.5];

export const dot = (a: readonly number[], b: readonly number[]): number => (a[0] ?? 0) * (b[0] ?? 0) + (a[1] ?? 0) * (b[1] ?? 0) + (a[2] ?? 0) * (b[2] ?? 0);
export const sub = (a: readonly number[], b: readonly number[]): Vec3 => [(a[0] ?? 0) - (b[0] ?? 0), (a[1] ?? 0) - (b[1] ?? 0), (a[2] ?? 0) - (b[2] ?? 0)];
export const cross = (a: readonly number[], b: readonly number[]): Vec3 => [(a[1] ?? 0) * (b[2] ?? 0) - (a[2] ?? 0) * (b[1] ?? 0), (a[2] ?? 0) * (b[0] ?? 0) - (a[0] ?? 0) * (b[2] ?? 0), (a[0] ?? 0) * (b[1] ?? 0) - (a[1] ?? 0) * (b[0] ?? 0)];
export const norm = (a: readonly number[]): number => Math.sqrt(dot(a, a));
export const unit = (a: readonly number[]): Vec3 => {
  const n = norm(a) || 1;
  return [(a[0] ?? 0) / n, (a[1] ?? 0) / n, (a[2] ?? 0) / n];
};
export function unrotate(q: readonly number[], v: readonly number[]): Vec3 {
  const [x, y, z, w] = [-(q[0] ?? 0), -(q[1] ?? 0), -(q[2] ?? 0), q[3] ?? 1];
  const [vx, vy, vz] = [v[0] ?? 0, v[1] ?? 0, v[2] ?? 0];
  const tx = 2 * (y * vz - z * vy);
  const ty = 2 * (z * vx - x * vz);
  const tz = 2 * (x * vy - y * vx);
  return [vx + w * tx + (y * tz - z * ty) + 0, vy + w * ty + (z * tx - x * tz) + 0, vz + w * tz + (x * ty - y * tx) + 0];
}
export const rotate = (q: readonly number[], v: readonly number[]): Vec3 => unrotate([-(q[0] ?? 0), -(q[1] ?? 0), -(q[2] ?? 0), q[3] ?? 1], v);
export const upOf = (world: readonly number[]): Vec3 => unrotate(world, [0, 1, 0]);
export const transformPoint = ([x, y, z]: Vec3, m: Mat4): Vec3 => [
  x * numAt(m, 0) + y * numAt(m, 4) + z * numAt(m, 8) + numAt(m, 12),
  x * numAt(m, 1) + y * numAt(m, 5) + z * numAt(m, 9) + numAt(m, 13),
  x * numAt(m, 2) + y * numAt(m, 6) + z * numAt(m, 10) + numAt(m, 14),
];

export const bboxCorners = (bounds: readonly (readonly number[])[]): Vec3[] =>
  Array.from({ length: 8 }, (_, i): Vec3 => [numAt(at(bounds, i & 1 ? 1 : 0), 0), numAt(at(bounds, i & 2 ? 1 : 0), 1), numAt(at(bounds, i & 4 ? 1 : 0), 2)]);

export function boundsOfPoints(points: Iterable<Vec3>): [Vec3, Vec3] | null {
  let lo: Vec3 | null = null, hi: Vec3 | null = null;
  for (const [x, y, z] of points) {
    if (!lo || !hi) {
      lo = [x, y, z];
      hi = [x, y, z];
      continue;
    }
    if (x < lo[0]) lo[0] = x; else if (x > hi[0]) hi[0] = x;
    if (y < lo[1]) lo[1] = y; else if (y > hi[1]) hi[1] = y;
    if (z < lo[2]) lo[2] = z; else if (z > hi[2]) hi[2] = z;
  }
  return lo && hi ? [lo, hi] : null;
}

export class CameraFrame {
  readonly target: Vec3; readonly position: Vec3; readonly right: Vec3; readonly up: Vec3; readonly outward: Vec3;
  readonly distance: number; readonly near: number; readonly orthographic: boolean;
  readonly tanVertical = REFERENCE_TAN_HALF_V; readonly tanHorizontal = REFERENCE_TAN_HALF_H;
  constructor(f: { target: Vec3; position: Vec3; right: Vec3; up: Vec3; outward: Vec3; distance: number; near?: number; orthographic?: boolean }) {
    this.target = f.target;
    this.position = f.position;
    this.right = f.right;
    this.up = f.up;
    this.outward = f.outward;
    this.distance = f.distance;
    this.near = f.near ?? NEAR;
    this.orthographic = f.orthographic === true;
  }
  get frameHeightMm(): number { return 2 * this.distance * REFERENCE_TAN_HALF_V; }
}

export const projectPoints = (points: Vec3[], cam: CameraFrame): Vec3[] => points.map(p => {
  const rel = sub(p, cam.target);
  const depth = cam.distance + (cam.orthographic ? FAR : 0) - dot(rel, cam.outward);
  const safe = cam.orthographic ? cam.distance : depth > 1e-9 ? depth : Number.NaN;
  return [(dot(rel, cam.right) / (safe * REFERENCE_TAN_HALF_H) + 1) * 0.5, (1 - dot(rel, cam.up) / (safe * REFERENCE_TAN_HALF_V)) * 0.5, depth];
});

export interface Framed { share: number; offCentre: number }
export function framedPoints(points: Vec3[], camera: CameraFrame): Framed | null {
  const seen = projectPoints(points, camera).filter(([x, y, depth]) => Number.isFinite(x) && Number.isFinite(y) && depth > NEAR);
  if (!seen.length) return null;
  const [x0, x1, y0, y1] = [Math.min(...seen.map(p => p[0])), Math.max(...seen.map(p => p[0])), Math.min(...seen.map(p => p[1])), Math.max(...seen.map(p => p[1]))];
  const along = (low: number, high: number): number => high - low > 1e-12 ? Math.max(0, Math.min(1, high) - Math.max(0, low)) / (high - low) : low >= 0 && high <= 1 ? 1 : 0;
  return { share: points.length > seen.length ? 0 : along(x0, x1) * along(y0, y1), offCentre: Math.hypot((x0 + x1) / 2 - 0.5, (y0 + y1) / 2 - 0.5) };
}

export function rayTriangleDistance(origin: Vec3, direction: Vec3, tris: ArrayLike<number>, from = 0, to = tris.length / 9): number | null {
  let best: number | null = null;
  const point = (at: number): Vec3 => [numAt(tris, at), numAt(tris, at + 1), numAt(tris, at + 2)];
  for (let i = from; i < to; i++) {
    const v0 = point(i * 9), v1 = point(i * 9 + 3), v2 = point(i * 9 + 6);
    const e1 = sub(v1, v0);
    const e2 = sub(v2, v0);
    const h = cross(direction, e2);
    const a = dot(e1, h);
    if (!(Math.abs(a) > 1e-10)) continue;
    const inv = 1 / a;
    const s = sub(origin, v0);
    const u = inv * dot(s, h);
    if (!(u >= -1e-9 && u <= 1 + 1e-9)) continue;
    const q = cross(s, e1), v = inv * dot(direction, q);
    if (!(v >= -1e-9 && u + v <= 1 + 1e-9)) continue;
    const t = inv * dot(e2, q);
    if (t > 1e-9 && (best === null || t < best)) best = t;
  }
  return best;
}

export function rayForFrame(cam: CameraFrame, frameX: number, frameY: number): [Vec3, Vec3] {
  const sx = (2 * frameX - 1) * REFERENCE_TAN_HALF_H;
  const sy = (1 - 2 * frameY) * REFERENCE_TAN_HALF_V;
  const { outward: o, right: r, up: u } = cam;
  if (cam.orthographic) {
    const d = cam.distance;
    const from = (i: 0 | 1 | 2): number => cam.target[i] + d * (sx * r[i] + sy * u[i]) + (d + FAR) * o[i];
    return [[from(0), from(1), from(2)], [-o[0], -o[1], -o[2]]];
  }
  return [[...cam.position], unit([(-o[0] + sx * r[0]) + sy * u[0], (-o[1] + sx * r[1]) + sy * u[1], (-o[2] + sx * r[2]) + sy * u[2]])];
}
