import { at, numAt } from '../checked.ts';
import type { Mat } from '../numeric.ts';
import { invertRigid, mul, shiftBox, sub, transformBox, transformDir, transformPoint, type Box, type Vec3 } from './vec.ts';
import type { Operation, Pose } from './operations.ts';

export const HALF_TURN_RAD = Math.PI - 1e-2;
export interface FrameRotation {
  matrix: Mat;
  pivot: Vec3;
  part: string;
  local: Vec3;
  axis?: Vec3
}
export const IDENTITY: Mat = [[1, 0, 0, 0], [0, 1, 0, 0], [0, 0, 1, 0], [0, 0, 0, 1]];

export function turnMatrix(axis: Vec3, origin: Vec3, angle: number): Mat {
  const [x, y, z] = axis;
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  const t = 1 - c;
  const r = [[t * x * x + c, t * x * y - s * z, t * x * z + s * y, 0], [t * x * y + s * z, t * y * y + c, t * y * z - s * x, 0], [t * x * z - s * y, t * y * z + s * x, t * z * z + c, 0], [0, 0, 0, 1]];
  const v = sub(origin, transformDir(r, origin));
  for (let i = 0; i < 3; i++) at(r, i)[3] = numAt(v, i);
  return r;
}

export const transformedBox = (box: Box, matrix: Mat): Box => transformBox(matrix, box);
export const standingBox = (seat: Box, turn: FrameRotation | undefined, offset: Vec3 | undefined): Box => {
  const box = turn ? transformBox(turn.matrix, seat) : seat;
  return offset ? shiftBox(box, offset) : box;
};
const sameMat = (a: FrameRotation | undefined, b: FrameRotation | undefined, n: number): boolean => {
  const x = a?.matrix ?? IDENTITY, y = b?.matrix ?? IDENTITY;
  if (x === y) return true;
  for (let i = 0; i < n; i++) {
    const rx = at(x, i), ry = at(y, i);
    for (let j = 0; j < n; j++) if (!(Math.abs(numAt(rx, j) - numAt(ry, j)) < 1e-6)) return false;
  }
  return true;
};
export const sameRotation = (a?: FrameRotation, b?: FrameRotation): boolean => sameMat(a, b, 3);
export const sameTransform = (a?: FrameRotation, b?: FrameRotation): boolean => sameMat(a, b, 4);

export function rotationFrom({ hinge }: Pick<Operation, 'hinge'>, base: FrameRotation | undefined, { angle }: Pick<Pose, 'angle'>): FrameRotation | undefined {
  if (!hinge || Math.abs(angle) < 1e-12) return base;
  return { matrix: mul(turnMatrix(hinge.axis, hinge.origin, angle), base?.matrix ?? IDENTITY), pivot: base ? transformPoint(invertRigid(base.matrix), hinge.origin) : hinge.origin, part: hinge.part, local: hinge.local, axis: hinge.axis };
}
export const rotationAt = (op: Operation, part: string, pose: Pose): FrameRotation | undefined => rotationFrom(op, op.rotations?.get(part), pose);

export function matrixQuaternion(m: Mat): number[] {
  const a = at(m, 0);
  const b = at(m, 1);
  const c = at(m, 2);
  const a0 = numAt(a, 0);
  const a1 = numAt(a, 1);
  const a2 = numAt(a, 2);
  const b0 = numAt(b, 0);
  const b1 = numAt(b, 1);
  const b2 = numAt(b, 2);
  const c0 = numAt(c, 0);
  const c1 = numAt(c, 1);
  const c2 = numAt(c, 2);
  const trace = a0 + b1 + c2;
  let q: number[];
  if (trace > 0) {
    const s = 2 * Math.sqrt(1 + trace);
    q = [(c1 - b2) / s, (a2 - c0) / s, (b0 - a1) / s, s / 4];
  }
  else if (a0 > b1 && a0 > c2) {
    const s = 2 * Math.sqrt(1 + a0 - b1 - c2);
    q = [s / 4, (a1 + b0) / s, (a2 + c0) / s, (c1 - b2) / s];
  }
  else if (b1 > c2) {
    const s = 2 * Math.sqrt(1 + b1 - a0 - c2);
    q = [(a1 + b0) / s, s / 4, (b2 + c1) / s, (a2 - c0) / s];
  }
  else {
    const s = 2 * Math.sqrt(1 + c2 - a0 - b1);
    q = [(a2 + c0) / s, (b2 + c1) / s, s / 4, (b0 - a1) / s];
  }
  const n = Math.hypot(...q);
  return q.map(v => v / n);
}
