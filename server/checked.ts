import { at, must } from '../core/checked.ts';

export { at, must };

export function got<K, V>(map: ReadonlyMap<K, V>, key: K): V {
  const value = map.get(key);
  if (value === undefined) throw new RangeError(`key ${String(key)} is missing from the map`);
  return value;
}

export const numAt = (list: ArrayLike<number>, index: number): number => at(list, index);
export const f64At = (list: Float64Array, index: number): number => at(list, index);
export const f32At = (list: Float32Array, index: number): number => at(list, index);
export const i32At = (list: Int32Array, index: number): number => at(list, index);
export const u32At = (list: Uint32Array, index: number): number => at(list, index);
export const u16At = (list: Uint16Array, index: number): number => at(list, index);
export const u8At = (list: Uint8Array, index: number): number => at(list, index);

export function present<T>(value: T | undefined, what = 'value'): T {
  if (value === undefined) throw new Error(`Internal error: ${what} is missing.`);
  return value;
}

export function nonNull<T>(value: T | null, what = 'value'): T {
  if (value === null) throw new Error(`Internal error: ${what} is null.`);
  return value;
}
