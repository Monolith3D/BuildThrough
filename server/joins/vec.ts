import type { Mat } from '../numeric.ts';
import { at } from '../checked.ts';

export type Vec3 = [number, number, number];
export interface Box { min: Vec3; max: Vec3 }

export const add = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
export const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
export const scale = (a: Vec3, s: number): Vec3 => [a[0] * s, a[1] * s, a[2] * s];
export const dot = (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
export const len = (a: Vec3): number => Math.hypot(a[0], a[1], a[2]);
export const unit = (a: Vec3): Vec3 => {
  const l = len(a);
  return l > 0 ? [a[0] / l, a[1] / l, a[2] / l] : [0, 0, 0];
};
export const round = (value: number, digits = 3): number => {
  const f = 10 ** digits;
  const r = Math.round(value * f) / f;
  return Object.is(r, -0) ? 0 : r;
};
export const roundVec = (a: Vec3, digits = 3): Vec3 => [round(a[0], digits), round(a[1], digits), round(a[2], digits)];
export const isZero = (a: Vec3, tol = 1e-9): boolean => Math.abs(a[0]) <= tol && Math.abs(a[1]) <= tol && Math.abs(a[2]) <= tol;
export const asVec3 = (value: unknown): Vec3 | null => Array.isArray(value) && value.length === 3 && value.every(x => typeof x === 'number' && Number.isFinite(x)) ? [value[0], value[1], value[2]] : null;

export function parseDirection(value: unknown): Vec3 | null {
  if (typeof value === 'string') {
    const text = value.trim().toLowerCase();
    const numbers = /^(-?\d*\.?\d+),(-?\d*\.?\d+),(-?\d*\.?\d+)$/.exec(text);
    if (numbers) {
      const v: Vec3 = [Number(numbers[1]), Number(numbers[2]), Number(numbers[3])];
      return len(v) < 1e-9 ? null : unit(v);
    }
    if (!/^(?:[+-]?[xyz])(?:[+-][xyz]){0,2}$/.test(text)) return null;
    const out: Vec3 = [0, 0, 0];
    for (const [, sign, axis] of text.matchAll(/([+-]?)([xyz])/g)) {
      const i = 'xyz'.indexOf(axis ?? '');
      if (out[i] !== 0) return null;
      out[i] = sign === '-' ? -1 : 1;
    }
    return unit(out);
  }
  const vec = asVec3(value);
  return vec && len(vec) >= 1e-9 ? unit(vec) : null;
}

export const transformPoint = (m: Mat, p: Vec3): Vec3 => [0, 1, 2].map(i => {
  const r = at(m, i);
  return at(r, 0) * p[0] + at(r, 1) * p[1] + at(r, 2) * p[2] + at(r, 3);
}) as Vec3;
export const transformDir = (m: Mat, d: Vec3): Vec3 => [0, 1, 2].map(i => {
  const r = at(m, i);
  return at(r, 0) * d[0] + at(r, 1) * d[1] + at(r, 2) * d[2];
}) as Vec3;

export function turnPoint(p: Vec3, axis: Vec3, origin: Vec3, radians: number): Vec3 {
  const v = sub(p, origin);
  const c = Math.cos(radians);
  const s = Math.sin(radians);
  const kv = cross(axis, v);
  const kd = dot(axis, v);
  return add(origin, [v[0] * c + kv[0] * s + axis[0] * kd * (1 - c), v[1] * c + kv[1] * s + axis[1] * kd * (1 - c), v[2] * c + kv[2] * s + axis[2] * kd * (1 - c)]);
}
export const emptyBox = (): Box => ({ min: [Infinity, Infinity, Infinity], max: [-Infinity, -Infinity, -Infinity] });
export function growBox(box: Box, p: Vec3): void {
  for (let i = 0; i < 3; i++) {
    box.min[i] = Math.min(at(box.min, i), at(p, i));
    box.max[i] = Math.max(at(box.max, i), at(p, i));
  }
}
export const unionBox = (a: Box, b: Box): Box => ({ min: [Math.min(a.min[0], b.min[0]), Math.min(a.min[1], b.min[1]), Math.min(a.min[2], b.min[2])], max: [Math.max(a.max[0], b.max[0]), Math.max(a.max[1], b.max[1]), Math.max(a.max[2], b.max[2])] });
export const boxOf = (boxes: readonly Box[]): Box => boxes.reduce(unionBox, emptyBox());
export const boxCenter = (b: Box): Vec3 => [(b.min[0] + b.max[0]) / 2, (b.min[1] + b.max[1]) / 2, (b.min[2] + b.max[2]) / 2];
export const boxSize = (b: Box): Vec3 => [b.max[0] - b.min[0], b.max[1] - b.min[1], b.max[2] - b.min[2]];
export const boxVolume = (b: Box, minAxis = 0): number => Math.max(minAxis, b.max[0] - b.min[0]) * Math.max(minAxis, b.max[1] - b.min[1]) * Math.max(minAxis, b.max[2] - b.min[2]);
export const shiftBox = (b: Box, t: Vec3): Box => ({ min: add(b.min, t), max: add(b.max, t) });
export const growBoxBy = (b: Box, by: number): Box => ({ min: [b.min[0] - by, b.min[1] - by, b.min[2] - by], max: [b.max[0] + by, b.max[1] + by, b.max[2] + by] });
export const boxCorners = (b: Box): Vec3[] => Array.from({ length: 8 }, (_, k) => [k & 1 ? b.max[0] : b.min[0], k & 2 ? b.max[1] : b.min[1], k & 4 ? b.max[2] : b.min[2]] as Vec3);
export function orthoBasis(axis: Vec3): [Vec3, Vec3] {
  const a = unit(axis);
  const u = unit(cross(a, Math.abs(a[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0]));
  return [u, cross(a, u)];
}

export function hull2(points: readonly (readonly [number, number])[], eps = 0): [number, number][] {
  const pts: [number, number][] = points.map((p): [number, number] => [p[0], p[1]]).sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  if (pts.length < 3) return pts;
  const turn = (o: [number, number], a: [number, number], b: [number, number]): number => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const chain = (input: [number, number][]): [number, number][] => {
    const out: [number, number][] = [];
    for (const q of input) {
      while (out.length >= 2 && turn(out[out.length - 2] as [number, number], out[out.length - 1] as [number, number], q) <= eps) out.pop();
      out.push(q);
    }
    out.pop();
    return out;
  };
  return [...chain(pts), ...chain([...pts].reverse())];
}

export function transformBox(m: Mat, local: Box): Box {
  const out = emptyBox();
  for (const c of boxCorners(local)) growBox(out, transformPoint(m, c));
  return out;
}
export const boxesOverlap = (a: Box, b: Box, tol = 0): boolean => [0, 1, 2].every(i => at(a.max, i) >= at(b.min, i) - tol && at(b.max, i) >= at(a.min, i) - tol);
export const boxDistance = (a: Box, b: Box): number => Math.hypot(...[0, 1, 2].map(i => Math.max(0, at(b.min, i) - at(a.max, i), at(a.min, i) - at(b.max, i))));
export function extentAlong(b: Box, d: Vec3): [number, number] {
  let lo = Infinity, hi = -Infinity;
  for (const p of boxCorners(b)) {
    const s = dot(p, d);
    lo = Math.min(lo, s);
    hi = Math.max(hi, s);
  }
  return [lo, hi];
}
export const projectionsOverlap = (a: Box, b: Box, d: Vec3, tol = 0): boolean => orthoBasis(d).every(axis => {
  const [a0, a1] = extentAlong(a, axis);
  const [b0, b1] = extentAlong(b, axis);
  return a1 >= b0 - tol && b1 >= a0 - tol;
});

export function invertRigid(m: Mat): Mat {
  const t: Vec3 = [at(at(m, 0), 3), at(at(m, 1), 3), at(at(m, 2), 3)];
  return [...[0, 1, 2].map(i => {
    const row = [0, 1, 2].map(j => at(at(m, j), i));
    return [at(row, 0), at(row, 1), at(row, 2), -(at(row, 0) * t[0] + at(row, 1) * t[1] + at(row, 2) * t[2])];
  }), [0, 0, 0, 1]];
}
export const mul = (a: Mat, b: Mat): Mat => [0, 1, 2, 3].map(i => [0, 1, 2, 3].map(j => [0, 1, 2, 3].reduce((s, k) => s + at(at(a, i), k) * at(at(b, k), j), 0)));
