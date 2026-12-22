import { at, numAt } from '../checked.ts';
import { numberValueOf as num, numberFrom as pyFloat, show } from '../json_value.ts';
import { toFixedHalfEven as formatFixed, roundHalfEven as pyRound, roundHalfEvenToInteger as pyRoundInt } from '../rounding.ts';
import { InputError as ValueError } from '../errors.ts';
import { toFloat, type JsonFloat } from '../storage_json.ts';

export type Vec3 = [number, number, number];
export type Mat4 = number[];
export type Rect = [number, number, number, number];
export type Triangle = [Vec3, Vec3, Vec3];
export type Float = number | JsonFloat;

export const DEFAULT_ASPECT_LABEL = '16:9';
export const DEFAULT_ASPECT = 16 / 9;
export const REFERENCE_FRAME_ASPECT = 4 / 3;
export const FOV_DEGREES = 35;
export const radians = (value: number): number => value * (Math.PI / 180);
export const REFERENCE_TAN_HALF_V = Math.tan(radians(FOV_DEGREES * 0.5));
export const REFERENCE_TAN_HALF_H = REFERENCE_TAN_HALF_V * REFERENCE_FRAME_ASPECT;
export const NEAR = 0.1;
export const FAR = 8000;
export const FIT_MARGIN = 1.18;
export const MESH_OCCLUSION_CONFIRM = 0.90;
export const MESH_RAY_SAMPLE_FLOOR = 3;
export const MESH_RAY_EPS_MM = 0.02;
export const ISO: Vec3 = [-0.5, Math.SQRT1_2, 0.5];

const F = (value: number): Float => toFloat(value);
export class ArgumentTypeError extends Error {}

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
export const referenceFovDegrees = (aspect: number): number => 2 * Math.atan(REFERENCE_TAN_HALF_V * Math.max(1, REFERENCE_FRAME_ASPECT / aspect)) * (180 / Math.PI);
export const round = (value: number, digits = 9): Float => F(pyRound(value, digits));
export const jsonVec = (value: readonly number[], digits = 9): Float[] => value.map(cell => round(cell, digits));

export function parseAspect(text: unknown): number {
  const raw = String(text).trim();
  let value: number;
  try {
    if (raw.includes(':')) {
      const i = raw.indexOf(':');
      const w = pyFloat(raw.slice(0, i));
      const h = pyFloat(raw.slice(i + 1));
      if (w <= 0 || h <= 0) throw new ValueError('non-positive');
      value = w / h;
    } else value = pyFloat(raw);
  } catch (error) {
    if (!(error instanceof ValueError)) throw error;
    throw new ArgumentTypeError(`--aspect must be W:H (16:9, 9:19.5) or a ratio, got ${show(raw)}`);
  }
  if (!Number.isFinite(value) || !(value >= 0.3 && value <= 8)) throw new ArgumentTypeError(`--aspect must land between 0.3 and 8 (a portrait phone is about 0.46), got ${formatFixed(value, 6)}`);
  return value;
}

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

export function unionRect(boxes: readonly Rect[]): Rect | null {
  if (!boxes.length) return null;
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (const [a, b, c, d] of boxes) {
    if (a < x0) x0 = a;
    if (b < y0) y0 = b;
    if (c > x1) x1 = c;
    if (d > y1) y1 = d;
  }
  return [x0, y0, x1, y1];
}

export class CameraFrame {
  readonly target: Vec3; readonly position: Vec3; readonly right: Vec3; readonly up: Vec3; readonly outward: Vec3;
  readonly aspect: number; readonly fovDegrees: Float; readonly tanVertical: number; readonly tanHorizontal: number;
  readonly distance: number; readonly zoom: number; readonly margin: number; readonly near: number; readonly orthographic: boolean;
  constructor(f: { target: Vec3; position: Vec3; right: Vec3; up: Vec3; outward: Vec3; aspect: number; fovDegrees: Float; tanVertical: number; tanHorizontal: number; distance: number; zoom: number; margin: number; near?: number; orthographic?: boolean }) {
    this.target = f.target;
    this.position = f.position;
    this.right = f.right;
    this.up = f.up;
    this.outward = f.outward;
    this.aspect = f.aspect;
    this.fovDegrees = f.fovDegrees;
    this.tanVertical = f.tanVertical;
    this.tanHorizontal = f.tanHorizontal;
    this.distance = f.distance;
    this.zoom = f.zoom;
    this.margin = f.margin;
    this.near = f.near ?? NEAR;
    this.orthographic = f.orthographic === true;
  }
  get frameHeightMm(): number { return 2 * this.distance * REFERENCE_TAN_HALF_V; }
  get frameWidthMm(): number { return 2 * this.distance * REFERENCE_TAN_HALF_H; }
  get viewportHeightMm(): number { return 2 * this.distance * this.tanVertical; }
  get viewportWidthMm(): number { return 2 * this.distance * this.tanHorizontal; }
  toJson(): Record<string, unknown> {
    return {
      projection: this.orthographic ? 'orthographic' : 'perspective', fovDegrees: this.fovDegrees, near: F(this.near), far: F(FAR), aspect: round(this.aspect),
      target: jsonVec(this.target), position: jsonVec(this.position), directionTargetToCamera: jsonVec(this.outward),
      distance: round(this.distance), zoom: round(this.zoom), fitMargin: round(this.margin),
      frameHeightMm: round(this.frameHeightMm), frameWidthMm: round(this.frameWidthMm), viewportHeightMm: round(this.viewportHeightMm), viewportWidthMm: round(this.viewportWidthMm),
      extraHeightMm: round(Math.max(0, this.viewportHeightMm - this.frameHeightMm)), extraWidthMm: round(Math.max(0, this.viewportWidthMm - this.frameWidthMm)),
    };
  }
}

export const projectPoints = (points: Vec3[], cam: CameraFrame): Vec3[] => points.map(p => {
  const rel = sub(p, cam.target);
  const depth = cam.distance + (cam.orthographic ? FAR : 0) - dot(rel, cam.outward);
  const safe = cam.orthographic ? cam.distance : depth > 1e-9 ? depth : Number.NaN;
  return [(dot(rel, cam.right) / (safe * REFERENCE_TAN_HALF_H) + 1) * 0.5, (1 - dot(rel, cam.up) / (safe * REFERENCE_TAN_HALF_V)) * 0.5, depth];
});

export const toRect = (v: readonly number[]): Rect => [numAt(v, 0), numAt(v, 1), numAt(v, 2), numAt(v, 3)];
export const rectArea = (r: Rect | null): number => (r === null ? 0 : Math.max(0, r[2] - r[0]) * Math.max(0, r[3] - r[1]));
const intersectRect = (r: Rect, b: Rect): Rect | null => {
  const c: Rect = [Math.max(b[0], r[0]), Math.max(b[1], r[1]), Math.min(b[2], r[2]), Math.min(b[3], r[3])];
  return c[2] > c[0] && c[3] > c[1] ? c : null;
};
export const inFrameShare = ([x0, y0, x1, y1]: Rect): number => {
  const axis = (lo: number, hi: number): number => (hi - lo > 1e-12 ? Math.max(0, Math.min(1, hi) - Math.max(0, lo)) / (hi - lo) : lo >= 0 && hi <= 1 ? 1 : 0);
  return axis(x0, x1) * axis(y0, y1);
};
const median = (values: number[]): number => {
  const s = [...values].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? numAt(s, m) : (numAt(s, m - 1) + numAt(s, m)) / 2;
};

function boxMetrics(rect: Rect, cornerInFrameFraction: Float | null, depth: Float | null): Record<string, unknown> {
  const clipped = intersectRect(rect, [0, 0, 1, 1]);
  const rawArea = rectArea(rect);
  const clippedArea = rectArea(clipped);
  const cx = (rect[0] + rect[2]) * 0.5;
  const cy = (rect[1] + rect[3]) * 0.5;
  const dx = cx - 0.5;
  const dy = cy - 0.5;
  return {
    screenBox: jsonVec(rect), clippedScreenBox: clipped ? jsonVec(clipped) : null, inFrameFraction: round(rawArea > 1e-15 ? clippedArea / rawArea : 0),
    cornerInFrameFraction, projectedAreaFraction: round(rawArea), screenAreaFraction: round(clippedArea),
    center: jsonVec([cx, cy]), centerOffset: { dx: round(dx), dy: round(dy), norm: round(Math.hypot(dx, dy)) }, depth,
  };
}

export function projectedMetrics(projected: Vec3[]): Record<string, unknown> {
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  let cornersIn = 0;
  const depths: number[] = [];
  for (const [x, y, z] of projected) {
    if (!(Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z) && z > NEAR)) continue;
    if (x < x0) x0 = x;
    if (y < y0) y0 = y;
    if (x > x1) x1 = x;
    if (y > y1) y1 = y;
    if (x >= 0 && x <= 1 && y >= 0 && y <= 1) cornersIn++;
    depths.push(z);
  }
  return depths.length ? boxMetrics([x0, y0, x1, y1], round(cornersIn / projected.length), round(median(depths)))
    : { screenBox: null, clippedScreenBox: null, inFrameFraction: F(0), cornerInFrameFraction: F(0), projectedAreaFraction: F(0), screenAreaFraction: F(0), center: null, centerOffset: null, depth: null };
}

export function aggregateMetrics(records: Record<string, unknown>[]): Record<string, unknown> {
  const valid = records.filter(row => row['screenBox'] != null);
  const rect = unionRect(valid.map(row => toRect((row['screenBox'] as unknown[]).map(num))));
  if (!rect) return projectedMetrics([]);
  const depths = valid.filter(row => row['depth'] != null).map(row => num(row['depth']));
  const ranks = valid.filter(row => row['depthRank'] != null).map(row => Math.trunc(num(row['depthRank'])));
  return { ...boxMetrics(rect, null, depths.length ? round(median(depths)) : null), depthRank: ranks.length ? pyRoundInt(median(ranks)) : null, nearestDepthRank: ranks.length ? Math.min(...ranks) : null };
}

export function rectUnionArea(rectangles: readonly (readonly unknown[])[], clip: readonly unknown[] | null = null): number {
  const bounds = clip !== null ? toRect(clip.map(num)) : null;
  const rects = rectangles.flatMap(source => {
    const raw = toRect(source.map(num));
    const r = bounds !== null ? intersectRect(raw, bounds) : (raw[2] > raw[0] && raw[3] > raw[1] ? raw : null);
    return r ? [r] : [];
  });
  if (!rects.length) return 0;
  const xs = [...new Set(rects.flatMap(r => [r[0], r[2]]))].sort((a, b) => a - b);
  let area = 0;
  for (let i = 0; i + 1 < xs.length; i++) {
    const left = numAt(xs, i), right = numAt(xs, i + 1);
    let covered = 0;
    let start: number | null = null;
    let finish = 0;
    for (const [lo, hi] of rects.filter(r => r[0] < right && r[2] > left).map(r => [r[1], r[3]] as const).sort((a, b) => a[0] - b[0] || a[1] - b[1])) {
      if (start === null || lo > finish) {
        if (start !== null) covered += finish - start;
        start = lo;
        finish = hi;
      }
      else if (hi > finish) finish = hi;
    }
    if (start !== null) area += (right - left) * (covered + finish - start);
  }
  return area;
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

export const cornerDepths = (row: Record<string, unknown>, pick: (...depths: number[]) => number): number => {
  const depths = ((row['cornersNormalized'] ?? []) as unknown[][]).map(corner => num(corner[2])).filter(Number.isFinite);
  return depths.length ? pick(...depths) : num(row['depth']);
};
