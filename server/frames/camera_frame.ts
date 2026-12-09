import { at, numAt } from '../checked.ts';
import { numberValueOf as num, numberFrom as pyFloat, show } from '../json_value.ts';
import { toFixedHalfEven as formatFixed, roundHalfEven as pyRound, roundHalfEvenToInteger as pyRoundInt } from '../rounding.ts';
import { InputError as ValueError } from '../errors.ts';
import { toFloat } from '../storage_json.ts';
import type { JsonFloat } from '../storage_json.ts';

export type Vec3 = [number, number, number];
export type Mat4 = number[];
export type Rect = [number, number, number, number];
export type Triangle = [Vec3, Vec3, Vec3];
export type Float = number | JsonFloat;

export const DEFAULT_ASPECT_LABEL = '16:9';
export const DEFAULT_ASPECT = 16.0 / 9.0;
export const REFERENCE_FRAME_ASPECT = 4.0 / 3.0;
export const FOV_DEGREES = 35.0;
export const radians = (value: number): number => value * (Math.PI / 180);
const degrees = (value: number): number => value * (180 / Math.PI);
export const REFERENCE_TAN_HALF_V = Math.tan(radians(FOV_DEGREES * 0.5));
export const REFERENCE_TAN_HALF_H = REFERENCE_TAN_HALF_V * REFERENCE_FRAME_ASPECT;
export const NEAR = 0.1;
export const FAR = 8000.0;
export const FIT_MARGIN = 1.18;
export const ISO: Vec3 = [-0.5, Math.SQRT1_2, 0.5];
export const MESH_OCCLUSION_CONFIRM = 0.90;
export const MESH_RAY_SAMPLE_FLOOR = 3;
export const MESH_RAY_EPS_MM = 0.02;

const F = (value: number): Float => toFloat(value);

export class ArgumentTypeError extends Error {}

export const dot = (a: readonly number[], b: readonly number[]): number => (a[0] ?? 0) * (b[0] ?? 0) + (a[1] ?? 0) * (b[1] ?? 0) + (a[2] ?? 0) * (b[2] ?? 0);
export const sub = (a: readonly number[], b: readonly number[]): Vec3 => [(a[0] ?? 0) - (b[0] ?? 0), (a[1] ?? 0) - (b[1] ?? 0), (a[2] ?? 0) - (b[2] ?? 0)];
export const cross = (a: readonly number[], b: readonly number[]): Vec3 => [
  (a[1] ?? 0) * (b[2] ?? 0) - (a[2] ?? 0) * (b[1] ?? 0),
  (a[2] ?? 0) * (b[0] ?? 0) - (a[0] ?? 0) * (b[2] ?? 0),
  (a[0] ?? 0) * (b[1] ?? 0) - (a[1] ?? 0) * (b[0] ?? 0),
];
export const norm = (a: readonly number[]): number => Math.sqrt(dot(a, a));
export const unit = (a: readonly number[]): Vec3 => {
  const n = norm(a) || 1;
  return [(a[0] ?? 0) / n, (a[1] ?? 0) / n, (a[2] ?? 0) / n];
};

export function upOf(world: readonly number[]): Vec3 {
  const [a, b, c, w] = [-(world[0] ?? 0), -(world[1] ?? 0), -(world[2] ?? 0), world[3] ?? 1];
  return [2 * (a * b - w * c), 1 - 2 * (a * a + c * c), 2 * (w * a + b * c)];
}

export function parseAspect(text: unknown): number {
  const raw = String(text).trim();
  let value: number;
  try {
    if (raw.includes(':')) {
      const idx = raw.indexOf(':');
      const width = pyFloat(raw.slice(0, idx)), height = pyFloat(raw.slice(idx + 1));
      if (width <= 0 || height <= 0) throw new ValueError('non-positive');
      value = width / height;
    } else {
      value = pyFloat(raw);
    }
  } catch (error) {
    if (!(error instanceof ValueError)) throw error;
    throw new ArgumentTypeError(`--aspect must be W:H (16:9, 9:19.5) or a ratio, got ${show(raw)}`);
  }
  if (!Number.isFinite(value) || !(value >= 0.3 && value <= 8)) {
    throw new ArgumentTypeError(`--aspect must land between 0.3 and 8 (a portrait phone is about 0.46), got ${formatFixed(value, 6)}`);
  }
  return value;
}

export function referenceFovDegrees(aspect: number): number {
  const scale = Math.max(1.0, REFERENCE_FRAME_ASPECT / aspect);
  return degrees(2.0 * Math.atan(REFERENCE_TAN_HALF_V * scale));
}

export const round = (value: number, digits = 9): Float => F(pyRound(value, digits));
export const jsonVec = (value: readonly number[], digits = 9): Float[] => value.map(cell => round(cell, digits));

export function transformPoint(point: Vec3, m: Mat4): Vec3 {
  const cell = (row: number, column: number): number => numAt(m, row + 4 * column);
  return [
    point[0] * cell(0, 0) + point[1] * cell(0, 1) + point[2] * cell(0, 2) + cell(0, 3),
    point[0] * cell(1, 0) + point[1] * cell(1, 1) + point[2] * cell(1, 2) + cell(1, 3),
    point[0] * cell(2, 0) + point[1] * cell(2, 1) + point[2] * cell(2, 2) + cell(2, 3),
  ];
}

export function bboxCorners(bounds: readonly (readonly number[])[]): Vec3[] {
  const corners: Vec3[] = [];
  for (let i = 0; i < 8; i++) corners.push([numAt(at(bounds, i & 1 ? 1 : 0), 0), numAt(at(bounds, i & 2 ? 1 : 0), 1), numAt(at(bounds, i & 4 ? 1 : 0), 2)]);
  return corners;
}

export class CameraFrame {
  readonly target: Vec3;
  readonly position: Vec3;
  readonly right: Vec3;
  readonly up: Vec3;
  readonly outward: Vec3;
  readonly aspect: number;
  readonly fovDegrees: Float;
  readonly tanVertical: number;
  readonly tanHorizontal: number;
  readonly distance: number;
  readonly zoom: number;
  readonly margin: number;
  readonly near: number;
  readonly orthographic: boolean;

  constructor(fields: { target: Vec3; position: Vec3; right: Vec3; up: Vec3; outward: Vec3; aspect: number; fovDegrees: Float; tanVertical: number; tanHorizontal: number; distance: number; zoom: number; margin: number; near?: number; orthographic?: boolean }) {
    this.target = fields.target;
    this.position = fields.position;
    this.right = fields.right;
    this.up = fields.up;
    this.outward = fields.outward;
    this.aspect = fields.aspect;
    this.fovDegrees = fields.fovDegrees;
    this.tanVertical = fields.tanVertical;
    this.tanHorizontal = fields.tanHorizontal;
    this.distance = fields.distance;
    this.zoom = fields.zoom;
    this.margin = fields.margin;
    this.near = fields.near ?? NEAR;
    this.orthographic = fields.orthographic === true;
  }

  get frameHeightMm(): number { return 2.0 * this.distance * REFERENCE_TAN_HALF_V; }
  get frameWidthMm(): number { return 2.0 * this.distance * REFERENCE_TAN_HALF_H; }
  get viewportHeightMm(): number { return 2.0 * this.distance * this.tanVertical; }
  get viewportWidthMm(): number { return 2.0 * this.distance * this.tanHorizontal; }

  toJson(): Record<string, unknown> {
    return {
      projection: this.orthographic ? 'orthographic' : 'perspective', fovDegrees: this.fovDegrees, near: F(this.near), far: F(FAR), aspect: round(this.aspect),
      target: jsonVec(this.target), position: jsonVec(this.position), directionTargetToCamera: jsonVec(this.outward),
      distance: round(this.distance), zoom: round(this.zoom), fitMargin: round(this.margin),
      frameHeightMm: round(this.frameHeightMm), frameWidthMm: round(this.frameWidthMm),
      viewportHeightMm: round(this.viewportHeightMm), viewportWidthMm: round(this.viewportWidthMm),
      extraHeightMm: round(Math.max(0.0, this.viewportHeightMm - this.frameHeightMm)),
      extraWidthMm: round(Math.max(0.0, this.viewportWidthMm - this.frameWidthMm)),
    };
  }
}

export function projectPoints(points: Vec3[], camera: CameraFrame): Vec3[] {
  return points.map(point => {
    const relative = sub(point, camera.target);
    const x = dot(relative, camera.right), y = dot(relative, camera.up), zOut = dot(relative, camera.outward);
    const depth = camera.distance + (camera.orthographic ? FAR : 0) - zOut;
    const safe = camera.orthographic ? camera.distance : depth > 1.0e-9 ? depth : Number.NaN;
    const ndcX = x / (safe * REFERENCE_TAN_HALF_H), ndcY = y / (safe * REFERENCE_TAN_HALF_V);
    return [(ndcX + 1.0) * 0.5, (1.0 - ndcY) * 0.5, depth];
  });
}

export const toRect = (values: readonly number[]): Rect => [numAt(values, 0), numAt(values, 1), numAt(values, 2), numAt(values, 3)];
export const rectArea = (rect: Rect | null): number => (rect === null ? 0.0 : Math.max(0.0, rect[2] - rect[0]) * Math.max(0.0, rect[3] - rect[1]));

function clipRect(rect: Rect | null): Rect | null {
  if (rect === null) return null;
  const clipped: Rect = [Math.max(0.0, rect[0]), Math.max(0.0, rect[1]), Math.min(1.0, rect[2]), Math.min(1.0, rect[3])];
  return clipped[2] > clipped[0] && clipped[3] > clipped[1] ? clipped : null;
}

export function inFrameShare(rect: Rect): number {
  const axis = (low: number, high: number): number => (high - low > 1.0e-12
    ? Math.max(0.0, Math.min(1.0, high) - Math.max(0.0, low)) / (high - low)
    : low >= 0.0 && high <= 1.0 ? 1.0 : 0.0);
  return axis(rect[0], rect[2]) * axis(rect[1], rect[3]);
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = sorted.length >> 1;
  if (!sorted.length) return Number.NaN;
  return sorted.length % 2 ? numAt(sorted, middle) : (numAt(sorted, middle - 1) + numAt(sorted, middle)) / 2;
}

const EMPTY_METRICS = (): Record<string, unknown> => ({
  screenBox: null, clippedScreenBox: null, inFrameFraction: F(0.0), cornerInFrameFraction: F(0.0), projectedAreaFraction: F(0.0),
  screenAreaFraction: F(0.0), center: null, centerOffset: null, depth: null,
});

function centerOf(rect: Rect): { center: Float[]; centerOffset: Record<string, unknown> } {
  const center = [(rect[0] + rect[2]) * 0.5, (rect[1] + rect[3]) * 0.5] as const;
  const offset = [center[0] - 0.5, center[1] - 0.5] as const;
  return { center: jsonVec(center), centerOffset: { dx: round(offset[0]), dy: round(offset[1]), norm: round(Math.hypot(offset[0], offset[1])) } };
}

export function projectedMetrics(projected: Vec3[]): Record<string, unknown> {
  const valid = projected.filter(row => row.every(Number.isFinite) && row[2] > NEAR);
  if (!valid.length) return EMPTY_METRICS();
  const xs = valid.map(row => row[0]), ys = valid.map(row => row[1]);
  const rect: Rect = [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
  const clipped = clipRect(rect);
  const rawArea = rectArea(rect), clippedArea = rectArea(clipped);
  const { center, centerOffset } = centerOf(rect);
  const cornersIn = valid.filter(row => row[0] >= 0.0 && row[0] <= 1.0 && row[1] >= 0.0 && row[1] <= 1.0).length;
  return {
    screenBox: jsonVec(rect), clippedScreenBox: clipped ? jsonVec(clipped) : null,
    inFrameFraction: round(rawArea > 1.0e-15 ? clippedArea / rawArea : 0.0),
    cornerInFrameFraction: round(cornersIn / projected.length),
    projectedAreaFraction: round(rawArea), screenAreaFraction: round(clippedArea),
    center, centerOffset, depth: round(median(valid.map(row => row[2]))),
  };
}

export function aggregateMetrics(records: Record<string, unknown>[]): Record<string, unknown> {
  const valid = records.filter(row => row['screenBox'] !== null && row['screenBox'] !== undefined);
  if (!valid.length) return projectedMetrics([]);
  const boxes = valid.map(row => toRect((row['screenBox'] as unknown[]).map(num)));
  const rect: Rect = [Math.min(...boxes.map(box => box[0])), Math.min(...boxes.map(box => box[1])), Math.max(...boxes.map(box => box[2])), Math.max(...boxes.map(box => box[3]))];
  const clipped = clipRect(rect);
  const rawArea = rectArea(rect), clippedArea = rectArea(clipped);
  const { center, centerOffset } = centerOf(rect);
  const ranks = valid.filter(row => row['depthRank'] !== null && row['depthRank'] !== undefined).map(row => Math.trunc(num(row['depthRank'])));
  return {
    screenBox: jsonVec(rect), clippedScreenBox: clipped ? jsonVec(clipped) : null,
    inFrameFraction: round(rawArea > 1.0e-15 ? clippedArea / rawArea : 0.0), cornerInFrameFraction: null,
    projectedAreaFraction: round(rawArea), screenAreaFraction: round(clippedArea), center, centerOffset,
    depth: round(median(valid.filter(row => row['depth'] !== null && row['depth'] !== undefined).map(row => num(row['depth'])))),
    depthRank: ranks.length ? pyRoundInt(median(ranks)) : null,
    nearestDepthRank: ranks.length ? Math.min(...ranks) : null,
  };
}

export function rectUnionArea(rectangles: readonly (readonly unknown[])[], clip: readonly unknown[] | null = null): number {
  const rects: Rect[] = [];
  for (const source of rectangles) {
    let [x0, y0, x1, y1] = source.map(num) as Rect;
    if (clip !== null) {
      const c = toRect(clip.map(num));
      x0 = Math.max(x0, c[0]); y0 = Math.max(y0, c[1]);
      x1 = Math.min(x1, c[2]); y1 = Math.min(y1, c[3]);
    }
    if (x1 > x0 && y1 > y0) rects.push([x0, y0, x1, y1]);
  }
  if (!rects.length) return 0.0;
  const xs = [...new Set(rects.flatMap(rect => [rect[0], rect[2]]))].sort((a, b) => a - b);
  let area = 0.0;
  for (let index = 0; index + 1 < xs.length; index++) {
    const left = numAt(xs, index), right = numAt(xs, index + 1);
    if (right <= left) continue;
    const intervals = rects.filter(rect => rect[0] < right && rect[2] > left).map(rect => [rect[1], rect[3]] as const)
      .sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    let covered = 0.0;
    let start: number | null = null, finish = 0;
    for (const [low, high] of intervals) {
      if (start === null) {
        start = low; finish = high;
      } else if (low > finish) {
        covered += finish - start;
        start = low; finish = high;
      } else {
        finish = Math.max(finish, high);
      }
    }
    if (start !== null) covered += finish - start;
    area += (right - left) * covered;
  }
  return area;
}

function rayTriangleHit(origin: Vec3, direction: Vec3, [v0, v1, v2]: Triangle): number | null {
  const edge1 = sub(v1, v0), edge2 = sub(v2, v0);
  const h = cross(direction, edge2);
  const a = dot(edge1, h);
  if (!(Math.abs(a) > 1.0e-10)) return null;
  const inv = 1.0 / a;
  const s = sub(origin, v0);
  const u = inv * dot(s, h);
  if (!(u >= -1.0e-9 && u <= 1.0 + 1.0e-9)) return null;
  const q = cross(s, edge1);
  const v = inv * dot(direction, q);
  if (!(v >= -1.0e-9 && u + v <= 1.0 + 1.0e-9)) return null;
  const t = inv * dot(edge2, q);
  return t > 1.0e-9 ? t : null;
}

export function rayTriangleDistance(origin: Vec3, direction: Vec3, triangles: Triangle[]): number | null {
  let best: number | null = null;
  for (const triangle of triangles) {
    const t = rayTriangleHit(origin, direction, triangle);
    if (t !== null && (best === null || t < best)) best = t;
  }
  return best;
}

export function rayForFrame(camera: CameraFrame, frameX: number, frameY: number): [Vec3, Vec3] {
  const ndcX = 2.0 * frameX - 1.0, ndcY = 1.0 - 2.0 * frameY;
  const sx = ndcX * REFERENCE_TAN_HALF_H, sy = ndcY * REFERENCE_TAN_HALF_V;
  const { outward, right, up } = camera;
  if (camera.orthographic) {
    const d = camera.distance, from = (i: 0 | 1 | 2): number => camera.target[i] + d * (sx * right[i] + sy * up[i]) + (d + FAR) * outward[i];
    return [[from(0), from(1), from(2)], [-outward[0], -outward[1], -outward[2]]];
  }
  const direction: Vec3 = [
    (-outward[0] + sx * right[0]) + sy * up[0],
    (-outward[1] + sx * right[1]) + sy * up[1],
    (-outward[2] + sx * right[2]) + sy * up[2],
  ];
  const length = norm(direction);
  return [[...camera.position], [direction[0] / length, direction[1] / length, direction[2] / length]];
}

export const cornerDepths = (row: Record<string, unknown>, pick: (...depths: number[]) => number): number => {
  const depths = ((row['cornersNormalized'] ?? []) as unknown[][]).map(corner => num(corner[2])).filter(Number.isFinite);
  return depths.length ? pick(...depths) : num(row['depth']);
};
