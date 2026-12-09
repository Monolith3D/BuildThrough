export function at<T>(list: ArrayLike<T>, index: number): T {
  const value = list[index];
  if (value === undefined) return outOfRange(index, list.length);
  return value;
}

export function must<T>(value: T | null | undefined, what: string): T {
  if (value === undefined || value === null) throw new TypeError(`${what} is missing`);
  return value;
}

export function got<K, V>(map: ReadonlyMap<K, V>, key: K): V {
  const value = map.get(key);
  if (value === undefined) throw new RangeError(`key ${String(key)} is missing from the map`);
  return value;
}

export function numAt(list: readonly number[], index: number): number {
  const value = list[index];
  if (value === undefined) return outOfRange(index, list.length);
  return value;
}

export function f64At(list: Float64Array, index: number): number {
  const value = list[index];
  if (value === undefined) return outOfRange(index, list.length);
  return value;
}

export function f32At(list: Float32Array, index: number): number {
  const value = list[index];
  if (value === undefined) return outOfRange(index, list.length);
  return value;
}

export function i32At(list: Int32Array, index: number): number {
  const value = list[index];
  if (value === undefined) return outOfRange(index, list.length);
  return value;
}

export function u32At(list: Uint32Array, index: number): number {
  const value = list[index];
  if (value === undefined) return outOfRange(index, list.length);
  return value;
}

export function u16At(list: Uint16Array, index: number): number {
  const value = list[index];
  if (value === undefined) return outOfRange(index, list.length);
  return value;
}

export function u8At(list: Uint8Array, index: number): number {
  const value = list[index];
  if (value === undefined) return outOfRange(index, list.length);
  return value;
}

function outOfRange(index: number, length: number): never {
  throw new RangeError(`index ${index} out of range (length ${length})`);
}

export function present<T>(value: T | undefined, what = 'value'): T {
  if (value === undefined) throw new Error(`Internal error: ${what} is missing.`);
  return value;
}

export function nonNull<T>(value: T | null, what = 'value'): T {
  if (value === null) throw new Error(`Internal error: ${what} is null.`);
  return value;
}
