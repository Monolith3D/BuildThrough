import * as matrix from '../../core/matrix.ts';
import type { Matrix16 } from '../../core/matrix.ts';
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

type Row = readonly [number, number, number, number];
const rowOf = (m: Mat, i: number): Row => at(m, i) as unknown as Row;
const along = (r: Row, v: Vec3): number => r[0] * v[0] + r[1] * v[1] + r[2] * v[2];
export const transformPoint = (m: Mat, p: Vec3): Vec3 => {
  const a = rowOf(m, 0), b = rowOf(m, 1), c = rowOf(m, 2);
  return [along(a, p) + a[3], along(b, p) + b[3], along(c, p) + c[3]];
};
export const transformDir = (m: Mat, d: Vec3): Vec3 => [along(rowOf(m, 0), d), along(rowOf(m, 1), d), along(rowOf(m, 2), d)];

export function turnPoint(p: Vec3, axis: Vec3, origin: Vec3, radians: number): Vec3 {
  const v = sub(p, origin);
  const c = Math.cos(radians);
  const s = Math.sin(radians);
  const kv = cross(axis, v);
  const kd = dot(axis, v);
  return add(origin, [v[0] * c + kv[0] * s + axis[0] * kd * (1 - c), v[1] * c + kv[1] * s + axis[1] * kd * (1 - c), v[2] * c + kv[2] * s + axis[2] * kd * (1 - c)]);
}
export const unionBox = (a: Box, b: Box): Box => ({ min: [Math.min(a.min[0], b.min[0]), Math.min(a.min[1], b.min[1]), Math.min(a.min[2], b.min[2])], max: [Math.max(a.max[0], b.max[0]), Math.max(a.max[1], b.max[1]), Math.max(a.max[2], b.max[2])] });
export const boxOf = (boxes: readonly Box[]): Box => boxes.reduce(unionBox, { min: [Infinity, Infinity, Infinity], max: [-Infinity, -Infinity, -Infinity] });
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

const least = (b: Box, x: number, y: number, z: number): number => x * (x < 0 ? b.max : b.min)[0] + y * (y < 0 ? b.max : b.min)[1] + z * (z < 0 ? b.max : b.min)[2];
const most = (b: Box, x: number, y: number, z: number): number => x * (x < 0 ? b.min : b.max)[0] + y * (y < 0 ? b.min : b.max)[1] + z * (z < 0 ? b.min : b.max)[2];
export const extentAlong = (b: Box, [x, y, z]: Vec3): [number, number] => [least(b, x, y, z), most(b, x, y, z)];
export function transformBox(m: Mat, b: Box): Box {
  const r = rowOf(m, 0), s = rowOf(m, 1), t = rowOf(m, 2);
  return {
    min: [least(b, r[0], r[1], r[2]) + r[3], least(b, s[0], s[1], s[2]) + s[3], least(b, t[0], t[1], t[2]) + t[3]],
    max: [most(b, r[0], r[1], r[2]) + r[3], most(b, s[0], s[1], s[2]) + s[3], most(b, t[0], t[1], t[2]) + t[3]],
  };
}
export const boxesOverlap = (a: Box, b: Box, tol = 0): boolean => a.max[0] >= b.min[0] - tol && b.max[0] >= a.min[0] - tol && a.max[1] >= b.min[1] - tol && b.max[1] >= a.min[1] - tol && a.max[2] >= b.min[2] - tol && b.max[2] >= a.min[2] - tol;
export const boxDistance = (a: Box, b: Box): number => Math.hypot(Math.max(0, b.min[0] - a.max[0], a.min[0] - b.max[0]), Math.max(0, b.min[1] - a.max[1], a.min[1] - b.max[1]), Math.max(0, b.min[2] - a.max[2], a.min[2] - b.max[2]));
function segmentSquared(px: number, py: number, pz: number, dx: number, dy: number, dz: number): number {
  const sq = dx * dx + dy * dy + dz * dz, t = sq ? Math.max(0, Math.min(1, (px * dx + py * dy + pz * dz) / sq)) : 0;
  const x = px - t * dx, y = py - t * dy, z = pz - t * dz;
  return x * x + y * y + z * z;
}
const FLAT_TRIANGLE = 1e-17;
export function triangleSquared(p: Vec3, tris: Float64Array, t: number): number {
  const ax = tris[t] as number, ay = tris[t + 1] as number, az = tris[t + 2] as number, bx = tris[t + 3] as number, by = tris[t + 4] as number, bz = tris[t + 5] as number, cx = tris[t + 6] as number, cy = tris[t + 7] as number, cz = tris[t + 8] as number;
  const ux = bx - ax, uy = by - ay, uz = bz - az, vx = cx - bx, vy = cy - by, vz = cz - bz, wx = ax - cx, wy = ay - cy, wz = az - cz;
  const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx, n = nx * nx + ny * ny + nz * nz, reach = ux * ux + uy * uy + uz * uz + vx * vx + vy * vy + vz * vz + wx * wx + wy * wy + wz * wz;
  const apx = p[0] - ax, apy = p[1] - ay, apz = p[2] - az, bpx = p[0] - bx, bpy = p[1] - by, bpz = p[2] - bz, cpx = p[0] - cx, cpy = p[1] - cy, cpz = p[2] - cz;
  if (n > FLAT_TRIANGLE * reach * reach && nx * (uy * apz - uz * apy) + ny * (uz * apx - ux * apz) + nz * (ux * apy - uy * apx) >= 0
    && nx * (vy * bpz - vz * bpy) + ny * (vz * bpx - vx * bpz) + nz * (vx * bpy - vy * bpx) >= 0
    && nx * (wy * cpz - wz * cpy) + ny * (wz * cpx - wx * cpz) + nz * (wx * cpy - wy * cpx) >= 0) {
    const off = nx * apx + ny * apy + nz * apz;
    return off * (off / n);
  }
  return Math.min(segmentSquared(apx, apy, apz, ux, uy, uz), segmentSquared(bpx, bpy, bpz, vx, vy, vz), segmentSquared(cpx, cpy, cpz, wx, wy, wz));
}
export const projectionsOverlap = (a: Box, b: Box, d: Vec3, tol = 0): boolean => orthoBasis(d).every(axis => {
  const [a0, a1] = extentAlong(a, axis);
  const [b0, b1] = extentAlong(b, axis);
  return a1 >= b0 - tol && b1 >= a0 - tol;
});

export const rowsOf = (m: Matrix16): Mat => [m.slice(0, 4), m.slice(4, 8), m.slice(8, 12), m.slice(12)];
const flat = (m: Mat): number[] => {
  const out: number[] = [];
  for (const row of m) out.push(...row);
  return out;
};
export const mul = (a: Mat, b: Mat): Mat => rowsOf(matrix.multiply(flat(a), flat(b)));
export const invertRigid = (m: Mat): Mat => rowsOf(matrix.invertRigid(flat(m)));
