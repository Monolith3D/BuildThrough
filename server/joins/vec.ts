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
export function unit(a: Vec3): Vec3 {
  const l = len(a);
  return l > 0 ? [a[0] / l, a[1] / l, a[2] / l] : [0, 0, 0];
}
export const round = (value: number, digits = 3): number => {
  const f = 10 ** digits;
  const r = Math.round(value * f) / f;
  return Object.is(r, -0) ? 0 : r;
};
export const roundVec = (a: Vec3, digits = 3): Vec3 => [round(a[0], digits), round(a[1], digits), round(a[2], digits)];
export const isZero = (a: Vec3, tol = 1e-9): boolean => Math.abs(a[0]) <= tol && Math.abs(a[1]) <= tol && Math.abs(a[2]) <= tol;

export function asVec3(value: unknown): Vec3 | null {
  if (!Array.isArray(value) || value.length !== 3 || !value.every(x => typeof x === 'number' && Number.isFinite(x))) return null;
  return [value[0] as number, value[1] as number, value[2] as number];
}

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
  if (!vec || len(vec) < 1e-9) return null;
  return unit(vec);
}

export function transformPoint(m: Mat, p: Vec3): Vec3 {
  const r0 = at(m, 0), r1 = at(m, 1), r2 = at(m, 2);
  return [
    at(r0, 0) * p[0] + at(r0, 1) * p[1] + at(r0, 2) * p[2] + at(r0, 3),
    at(r1, 0) * p[0] + at(r1, 1) * p[1] + at(r1, 2) * p[2] + at(r1, 3),
    at(r2, 0) * p[0] + at(r2, 1) * p[1] + at(r2, 2) * p[2] + at(r2, 3),
  ];
}

export function transformDir(m: Mat, d: Vec3): Vec3 {
  const r0 = at(m, 0), r1 = at(m, 1), r2 = at(m, 2);
  return [
    at(r0, 0) * d[0] + at(r0, 1) * d[1] + at(r0, 2) * d[2],
    at(r1, 0) * d[0] + at(r1, 1) * d[1] + at(r1, 2) * d[2],
    at(r2, 0) * d[0] + at(r2, 1) * d[1] + at(r2, 2) * d[2],
  ];
}

export function turnPoint(p: Vec3, axis: Vec3, origin: Vec3, radians: number): Vec3 {
  const v = sub(p, origin), c = Math.cos(radians), s = Math.sin(radians), kv = cross(axis, v), kd = dot(axis, v);
  return add(origin, [v[0] * c + kv[0] * s + axis[0] * kd * (1 - c), v[1] * c + kv[1] * s + axis[1] * kd * (1 - c), v[2] * c + kv[2] * s + axis[2] * kd * (1 - c)]);
}
export function emptyBox(): Box { return { min: [Infinity, Infinity, Infinity], max: [-Infinity, -Infinity, -Infinity] } }
export function growBox(box: Box, p: Vec3): void {
  for (let i = 0; i < 3; i++) {
    box.min[i] = Math.min(at(box.min, i), at(p, i));
    box.max[i] = Math.max(at(box.max, i), at(p, i));
  }
}
export function unionBox(a: Box, b: Box): Box {
  return { min: [Math.min(a.min[0], b.min[0]), Math.min(a.min[1], b.min[1]), Math.min(a.min[2], b.min[2])], max: [Math.max(a.max[0], b.max[0]), Math.max(a.max[1], b.max[1]), Math.max(a.max[2], b.max[2])] };
}
export function boxOf(boxes: readonly Box[]): Box {
  let out = emptyBox();
  for (const b of boxes) out = unionBox(out, b);
  return out;
}
export const boxCenter = (b: Box): Vec3 => [(b.min[0] + b.max[0]) / 2, (b.min[1] + b.max[1]) / 2, (b.min[2] + b.max[2]) / 2];
export const boxSize = (b: Box): Vec3 => [b.max[0] - b.min[0], b.max[1] - b.min[1], b.max[2] - b.min[2]];
export const shiftBox = (b: Box, t: Vec3): Box => ({ min: add(b.min, t), max: add(b.max, t) });

export function transformBox(m: Mat, local: Box): Box {
  const out = emptyBox();
  for (let k = 0; k < 8; k++) {
    growBox(out, transformPoint(m, [k & 1 ? local.max[0] : local.min[0], k & 2 ? local.max[1] : local.min[1], k & 4 ? local.max[2] : local.min[2]]));
  }
  return out;
}

export function boxesOverlap(a: Box, b: Box, tol = 0): boolean {
  for (let i = 0; i < 3; i++) if (at(a.max, i) < at(b.min, i) - tol || at(b.max, i) < at(a.min, i) - tol) return false;
  return true;
}

export function boxDistance(a: Box, b: Box): number {
  let s = 0;
  for (let i = 0; i < 3; i++) {
    const gap = Math.max(0, at(b.min, i) - at(a.max, i), at(a.min, i) - at(b.max, i));
    s += gap * gap;
  }
  return Math.sqrt(s);
}

export function extentAlong(b: Box, d: Vec3): [number, number] {
  let lo = Infinity, hi = -Infinity;
  for (let k = 0; k < 8; k++) {
    const p: Vec3 = [k & 1 ? b.max[0] : b.min[0], k & 2 ? b.max[1] : b.min[1], k & 4 ? b.max[2] : b.min[2]];
    const s = dot(p, d);
    lo = Math.min(lo, s);
    hi = Math.max(hi, s);
  }
  return [lo, hi];
}

export function projectionsOverlap(a: Box, b: Box, d: Vec3, tol = 0): boolean {
  const helper: Vec3 = Math.abs(d[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
  const u = unit(cross(d, helper)), w = cross(d, u);
  for (const axis of [u, w]) {
    const [a0, a1] = extentAlong(a, axis), [b0, b1] = extentAlong(b, axis);
    if (a1 < b0 - tol || b1 < a0 - tol) return false;
  }
  return true;
}

export function invertRigid(m: Mat): Mat {
  const r = [0, 1, 2].map(i => [0, 1, 2].map(j => at(at(m, j), i)));
  const t: Vec3 = [at(at(m, 0), 3), at(at(m, 1), 3), at(at(m, 2), 3)];
  const out: Mat = [0, 1, 2].map(i => {
    const row = at(r, i);
    return [at(row, 0), at(row, 1), at(row, 2), -(at(row, 0) * t[0] + at(row, 1) * t[1] + at(row, 2) * t[2])];
  });
  out.push([0, 0, 0, 1]);
  return out;
}

export function mul(a: Mat, b: Mat): Mat {
  const out: Mat = [];
  for (let i = 0; i < 4; i++) {
    const row: number[] = [];
    for (let j = 0; j < 4; j++) {
      let s = 0;
      for (let k = 0; k < 4; k++) s += at(at(a, i), k) * at(at(b, k), j);
      row.push(s);
    }
    out.push(row);
  }
  return out;
}
