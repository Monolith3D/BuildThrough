import { roundHalfEven } from './rounding.ts';
import { JsonFloat, toFloat } from './storage_json.ts';

export type Dict = Record<string, unknown>;
export type Vec = number[];
export type Bounds = [Vec, Vec];
export type StoredNumber = number | JsonFloat;

export const EPS = 1.0e-9;

export const pf = (value: number): StoredNumber => toFloat(value);
export const n = (value: StoredNumber): number => (value instanceof JsonFloat ? value.value : value);

export function outOfRange(index: number, length: number): never {
  throw new RangeError(`index ${index} out of range (length ${length})`);
}

export const sub = (a: Vec, b: Vec): Vec => a.map((value, index) => {
  const other = b[index];
  return other === undefined ? outOfRange(index, b.length) : value - other;
});

export function boundsOf(values: Float64Array): Bounds {
  const low = [Infinity, Infinity, Infinity], high = [-Infinity, -Infinity, -Infinity];
  for (let index = 0; index < values.length; index += 3) {
    for (let axis = 0; axis < 3; axis += 1) {
      const value = values[index + axis], lowest = low[axis], highest = high[axis];
      if (lowest === undefined || highest === undefined) return outOfRange(axis, low.length);
      if (value === undefined) continue;
      if (value < lowest) low[axis] = value;
      if (value > highest) high[axis] = value;
    }
  }
  return [low, high];
}

export function boundsJson(value: Bounds): StoredNumber[][] {
  return value.map(row => row.map(cell => pf(roundHalfEven(cell, 9))));
}

export function allclose(a: Vec, b: Vec, atol: number, rtol = 1e-5): boolean {
  return a.every((value, index) => {
    const other = b[index];
    return other === undefined ? outOfRange(index, b.length) : Math.abs(value - other) <= atol + rtol * Math.abs(other);
  });

}
