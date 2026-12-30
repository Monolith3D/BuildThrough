export type Matrix16 = readonly number[];

export const IDENTITY16: Matrix16 = Object.freeze([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);

type Sixteen = readonly [number, number, number, number, number, number, number, number, number, number, number, number, number, number, number, number];
const whole = (m: Matrix16): Sixteen => {
  if (m.length !== 16) throw new RangeError(`a matrix has 16 numbers, not ${m.length}`);
  return m as Sixteen;
};

/** Below zero for a matrix that mirrors. */
export function determinant(matrix: Matrix16): number {
  const m = whole(matrix);
  return m[0] * (m[5] * m[10] - m[6] * m[9]) - m[1] * (m[4] * m[10] - m[6] * m[8]) + m[2] * (m[4] * m[9] - m[5] * m[8]);
}

export function multiply(left: Matrix16, right: Matrix16): number[] {
  const a = whole(left), b = whole(right), out: number[] = [];
  for (let row = 0; row < 16; row += 4) {
    const x = a[row] as number, y = a[row + 1] as number, z = a[row + 2] as number, w = a[row + 3] as number;
    for (let i = 0; i < 4; i++) out.push(0 + x * (b[i] as number) + y * (b[i + 4] as number) + z * (b[i + 8] as number) + w * (b[i + 12] as number));
  }
  return out;
}

export function invertRigid(matrix: Matrix16): number[] {
  const m = whole(matrix), out: number[] = [];
  for (let i = 0; i < 3; i++) {
    const a = m[i] as number, b = m[i + 4] as number, c = m[i + 8] as number;
    out.push(a, b, c, -(a * m[3] + b * m[7] + c * m[11]));
  }
  out.push(0, 0, 0, 1);
  return out;
}
