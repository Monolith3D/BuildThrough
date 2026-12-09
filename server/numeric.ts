import { at, numAt } from './checked.ts';

const SPLITTER = 134217729;
const view = new DataView(new ArrayBuffer(8));

function twoSum(a: number, b: number): [number, number] {
  const sum = a + b;
  const bVirtual = sum - a;
  const aVirtual = sum - bVirtual;
  return [sum, (a - aVirtual) + (b - bVirtual)];
}

function split(a: number): [number, number] {
  const c = SPLITTER * a;
  const high = c - (c - a);
  return [high, a - high];
}

function twoProduct(a: number, b: number): [number, number] {
  const product = a * b;
  const [ah, al] = split(a);
  const [bh, bl] = split(b);
  return [product, ((ah * bh - product) + ah * bl + al * bh) + al * bl];
}

function oddMantissa(value: number): boolean {
  view.setFloat64(0, value);
  return (view.getUint32(4) & 1) === 1;
}

function nextToward(value: number, toward: number): number {
  view.setFloat64(0, value);
  let bits = view.getBigUint64(0);
  const awayFromZero = (value > 0) === (toward > 0);
  bits = awayFromZero ? bits + 1n : bits - 1n;
  view.setBigUint64(0, bits);
  return view.getFloat64(0);
}

function addRoundToOdd(a: number, b: number): number {
  const [sum, error] = twoSum(a, b);
  if (error === 0 || oddMantissa(sum)) return sum;
  return nextToward(sum, error);
}

export function fma(a: number, b: number, c: number): number {
  const product = a * b;
  if (a === 0 || b === 0 || !Number.isFinite(product) || !Number.isFinite(c) || c === 0) return product + c;
  const magnitude = Math.abs(product);
  if (magnitude > 1e300 || magnitude < 1e-290 || Math.abs(a) > 1e300 || Math.abs(b) > 1e300) return product + c;
  const [high, low] = twoProduct(a, b);
  const [sumHigh, sumLow] = twoSum(c, high);
  return sumHigh + addRoundToOdd(sumLow, low);
}

export type Vec3 = [number, number, number];
export type Mat = number[][];

function outOfRange(index: number, length: number): never {
  throw new RangeError(`index ${index} out of range (length ${length})`);
}

function rowAt(m: readonly number[][], index: number): number[] {
  const row = m[index];
  if (row === undefined) return outOfRange(index, m.length);
  return row;
}

export function dot(a: readonly number[], b: readonly number[]): number {
  let sum = 0;
  for (let index = 0; index < a.length; index += 1) {
    const x = a[index], y = b[index];
    if (x === undefined) return outOfRange(index, a.length);
    if (y === undefined) return outOfRange(index, b.length);
    sum = index === 0 ? x * y : sum + x * y;
  }
  return sum;
}

export function norm(a: readonly number[]): number {
  return Math.sqrt(dot(a, a));
}

export function matmul(a: Mat, b: Mat): Mat {
  const firstRow = rowAt(b, 0);
  const rows = a.length, inner = b.length, columns = firstRow.length;
  const out: Mat = [];
  for (let i = 0; i < rows; i += 1) {
    const row = rowAt(a, i);
    const result = new Array<number>(columns);
    for (let j = 0; j < columns; j += 1) {
      const a0 = row[0], b0 = firstRow[j];
      if (a0 === undefined) return outOfRange(0, row.length);
      if (b0 === undefined) return outOfRange(j, firstRow.length);
      let sum = a0 * b0;
      for (let k = 1; k < inner; k += 1) {
        const bRow = b[k];
        if (bRow === undefined) return outOfRange(k, inner);
        const x = row[k], y = bRow[j];
        if (x === undefined) return outOfRange(k, row.length);
        if (y === undefined) return outOfRange(j, bRow.length);
        sum = fma(x, y, sum);
      }
      result[j] = sum;
    }
    out.push(result);
  }
  return out;
}

export function matvec(m: Mat, v: readonly number[]): number[] {
  return m.map(row => {
    let sum: number;
    if (v.length === 3) {
      const r0 = row[0], r1 = row[1], r2 = row[2], v0 = v[0], v1 = v[1], v2 = v[2];
      if (r0 === undefined || r1 === undefined || r2 === undefined) return outOfRange(2, row.length);
      if (v0 === undefined || v1 === undefined || v2 === undefined) return outOfRange(2, v.length);
      sum = fma(r2, v2, fma(r0, v0, r1 * v1));
    } else {
      const r0 = row[0], v0 = v[0];
      if (r0 === undefined) return outOfRange(0, row.length);
      if (v0 === undefined) return outOfRange(0, v.length);
      sum = r0 * v0;
      for (let k = 1; k < v.length; k += 1) {
        const x = row[k], y = v[k];
        if (x === undefined) return outOfRange(k, row.length);
        if (y === undefined) return outOfRange(k, v.length);
        sum = fma(x, y, sum);
      }
    }
    return 0 + sum;
  });
}

export function identity4(): Mat {
  return [[1, 0, 0, 0], [0, 1, 0, 0], [0, 0, 1, 0], [0, 0, 0, 1]];
}

export function transformPoints(points: Float64Array, matrix: Mat): Float64Array {
  const out = new Float64Array(points.length);
  const r0 = rowAt(matrix, 0), r1 = rowAt(matrix, 1), r2 = rowAt(matrix, 2);
  const m00 = numAt(r0, 0), m01 = numAt(r0, 1), m02 = numAt(r0, 2), m03 = numAt(r0, 3);
  const m10 = numAt(r1, 0), m11 = numAt(r1, 1), m12 = numAt(r1, 2), m13 = numAt(r1, 3);
  const m20 = numAt(r2, 0), m21 = numAt(r2, 1), m22 = numAt(r2, 2), m23 = numAt(r2, 3);
  for (let index = 0; index < points.length; index += 3) {
    const x = points[index], y = points[index + 1], z = points[index + 2];
    if (x === undefined || y === undefined || z === undefined) return outOfRange(index + 2, points.length);
    out[index] = fma(z, m02, fma(y, m01, x * m00)) + m03;
    out[index + 1] = fma(z, m12, fma(y, m11, x * m10)) + m13;
    out[index + 2] = fma(z, m22, fma(y, m21, x * m20)) + m23;
  }
  return out;
}

export function rint(value: number): number {
  if (!Number.isFinite(value)) return value;
  const floor = Math.floor(value);
  const difference = value - floor;
  const rounded = difference < 0.5 ? floor : difference > 0.5 ? floor + 1 : floor % 2 === 0 ? floor : floor + 1;
  return rounded === 0 && (value < 0 || Object.is(value, -0)) ? -0 : rounded;
}

export function npRound(value: number, decimals: number): number {
  const scale = 10 ** decimals;
  return rint(value * scale) / scale;
}

export function meanRows(rows: readonly (readonly number[])[]): number[] {
  const width = at(rows, 0).length;
  const sums = new Array<number>(width).fill(0);
  rows.forEach((row, index) => {
    for (let column = 0; column < width; column += 1) {
      const value = row[column], sum = sums[column];
      if (value === undefined) outOfRange(column, row.length);
      if (sum === undefined) outOfRange(column, sums.length);
      sums[column] = index === 0 ? value : sum + value;
    }
  });
  return sums.map(sum => sum / rows.length);
}

export function det3(input: Mat): number {
  const a = input.map(row => [...row]);
  let sign = 1;
  for (let k = 0; k < 3; k += 1) {
    let pivot = k;
    for (let i = k + 1; i < 3; i += 1) if (Math.abs(numAt(rowAt(a, i), k)) > Math.abs(numAt(rowAt(a, pivot), k))) pivot = i;
    if (pivot !== k) {
      const swapped = rowAt(a, k);
      a[k] = rowAt(a, pivot);
      a[pivot] = swapped;
      sign = -sign;
    }
    const pivotRow = rowAt(a, k);
    const diagonal = numAt(pivotRow, k);
    if (diagonal === 0) return 0;
    for (let i = k + 1; i < 3; i += 1) {
      const rowI = rowAt(a, i);
      const factor = numAt(rowI, k) / diagonal;
      rowI[k] = factor;
      for (let j = k + 1; j < 3; j += 1) rowI[j] = fma(-factor, numAt(pivotRow, j), numAt(rowI, j));
    }
  }
  return sign * numAt(rowAt(a, 0), 0) * numAt(rowAt(a, 1), 1) * numAt(rowAt(a, 2), 2);
}

export function eigh3(input: Mat): { values: number[]; vectors: Mat } {
  const a = input.map(row => [...row]);
  const v = identity4().slice(0, 3).map(row => row.slice(0, 3));
  for (let sweep = 0; sweep < 64; sweep += 1) {
    const off = Math.abs(numAt(rowAt(a, 0), 1)) + Math.abs(numAt(rowAt(a, 0), 2)) + Math.abs(numAt(rowAt(a, 1), 2));
    if (off === 0) break;
    for (let p = 0; p < 2; p += 1) {
      for (let q = p + 1; q < 3; q += 1) {
        const rowP = rowAt(a, p), rowQ = rowAt(a, q);
        const apq = numAt(rowP, q);
        if (apq === 0) continue;
        const app = numAt(rowP, p), aqq = numAt(rowQ, q);
        const theta = (aqq - app) / (2 * apq);
        const t = Math.sign(theta || 1) / (Math.abs(theta) + Math.sqrt(theta * theta + 1));
        const c = 1 / Math.sqrt(t * t + 1), s = t * c;
        for (let k = 0; k < 3; k += 1) {
          const rowK = rowAt(a, k);
          const akp = numAt(rowK, p), akq = numAt(rowK, q);
          rowK[p] = c * akp - s * akq;
          rowK[q] = s * akp + c * akq;
        }
        for (let k = 0; k < 3; k += 1) {
          const apk = numAt(rowP, k), aqk = numAt(rowQ, k);
          rowP[k] = c * apk - s * aqk;
          rowQ[k] = s * apk + c * aqk;
        }
        for (let k = 0; k < 3; k += 1) {
          const vRow = rowAt(v, k);
          const vkp = numAt(vRow, p), vkq = numAt(vRow, q);
          vRow[p] = c * vkp - s * vkq;
          vRow[q] = s * vkp + c * vkq;
        }
      }
    }
  }
  const order = [0, 1, 2].sort((i, j) => numAt(rowAt(a, i), i) - numAt(rowAt(a, j), j));
  return {
    values: order.map(i => numAt(rowAt(a, i), i)),
    vectors: [0, 1, 2].map(row => order.map(column => numAt(rowAt(v, row), column))),
  };
}

function valueAt(values: ArrayLike<number>, index: number): number {
  const value = values[index];
  if (value === undefined) return outOfRange(index, values.length);
  return value;
}

export function pairwiseSum(values: ArrayLike<number>, start = 0, count = values.length - start): number {
  if (count < 8) {
    let sum = 0;
    for (let index = 0; index < count; index += 1) sum += valueAt(values, start + index);
    return sum;
  }
  if (count <= 128) {
    let r0 = valueAt(values, start), r1 = valueAt(values, start + 1), r2 = valueAt(values, start + 2), r3 = valueAt(values, start + 3);
    let r4 = valueAt(values, start + 4), r5 = valueAt(values, start + 5), r6 = valueAt(values, start + 6), r7 = valueAt(values, start + 7);
    let index = 8;
    for (; index < count - (count % 8); index += 8) {
      const base = start + index;
      r0 = r0 + valueAt(values, base); r1 = r1 + valueAt(values, base + 1); r2 = r2 + valueAt(values, base + 2); r3 = r3 + valueAt(values, base + 3);
      r4 = r4 + valueAt(values, base + 4); r5 = r5 + valueAt(values, base + 5); r6 = r6 + valueAt(values, base + 6); r7 = r7 + valueAt(values, base + 7);
    }
    let sum = ((r0 + r1) + (r2 + r3)) + ((r4 + r5) + (r6 + r7));
    for (; index < count; index += 1) sum += valueAt(values, start + index);
    return sum;
  }
  let half = Math.floor(count / 2);
  half -= half % 8;
  return pairwiseSum(values, start, half) + pairwiseSum(values, start + half, count - half);
}

export function compensatedSum(values: readonly number[]): number {
  if (!values.length) return 0;
  let total = 0 + numAt(values, 0);
  let compensation = 0.0;
  for (let index = 1; index < values.length; index++) {
    const x = numAt(values, index);
    const t = total + x;
    if (Math.abs(total) >= Math.abs(x)) compensation += (total - t) + x;
    else compensation += (x - t) + total;
    total = t;
  }
  if (compensation && Number.isFinite(compensation)) total += compensation;
  return total;
}

export function mean1d(values: ArrayLike<number>): number {
  return pairwiseSum(values) / values.length;
}
