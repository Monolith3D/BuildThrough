const latest = (at: readonly number[], version: number): number => { let lo = 0, hi = at.length - 1; while (lo <= hi) { const mid = (lo + hi) >> 1; if ((at[mid] as number) <= version) lo = mid + 1; else hi = mid - 1; } return hi; };

export class Timeline<V> {
  #version = 0; #size = 0;
  readonly #keys = new Map<string, { at: number[]; values: (V | undefined)[] }>(); readonly #entries: { key: string; at: number }[] = [];
  get version(): number { return this.#version; } get size(): number { return this.#size; }
  valueAt(key: string, version: number): V | undefined { const h = this.#keys.get(key); return h?.values[latest(h.at, version)]; }
  get(key: string): V | undefined { return this.valueAt(key, this.#version); } has(key: string): boolean { return this.get(key) !== undefined; }
  set(key: string, value: V): this {
    const h = this.#keys.get(key) ?? { at: [], values: [] }, was = h.values[h.values.length - 1];
    if (was !== value) { this.#keys.set(key, h); h.at.push(++this.#version); h.values.push(value); } if (was === undefined) { this.#entries.push({ key, at: this.#version }); this.#size++; } return this;
  }
  delete(key: string): boolean { const h = this.#keys.get(key); if (h?.values[h.values.length - 1] === undefined) return false; h.at.push(++this.#version); h.values.push(undefined); this.#size--; return true; }
  clear(): void { for (const key of [...this.keysAt(this.#version)]) this.delete(key); }
  *keysAt(version: number): Generator<string> {
    for (const { key, at } of this.#entries) { if (at > version) return; const h = this.#keys.get(key); let i = h ? latest(h.at, version) : -1; if (h?.values[i] === undefined) continue; while (i > 0 && h.values[i - 1] !== undefined) i--; if (h.at[i] === at) yield key; }
  }
  *[Symbol.iterator](): Generator<[string, V]> { for (const key of this.keysAt(this.#version)) yield [key, this.get(key) as V]; }
  view(): ReadonlyMap<string, V> { const version = this.#version; return new Snapshot(key => this.valueAt(key, version), () => this.keysAt(version), this.#size); }
}

export class Snapshot<V> extends Map<string, V> {
  readonly #read: (key: string) => V | undefined; readonly #keys: () => Iterable<string>; #size: number | (() => number);
  constructor(read: (key: string) => V | undefined, keys: () => Iterable<string>, size: number | (() => number) = -1) { super(); this.#read = read; this.#keys = keys; this.#size = size; }
  override get size(): number { if (typeof this.#size === 'function') return this.#size(); if (this.#size < 0) this.#size = [...this.#keys()].length; return this.#size; }
  override get(key: string): V | undefined { return this.#read(key); } override has(key: string): boolean { return this.#read(key) !== undefined; }
  override *keys(): MapIterator<string> { yield* this.#keys(); } override *values(): MapIterator<V> { for (const key of this.#keys()) yield this.#read(key) as V; }
  override *entries(): MapIterator<[string, V]> { for (const key of this.#keys()) yield [key, this.#read(key) as V]; } override [Symbol.iterator](): MapIterator<[string, V]> { return this.entries(); }
  override forEach(each: (value: V, key: string, map: Map<string, V>) => void, self?: unknown): void { for (const [key, value] of this.entries()) each.call(self, value, key, this); }
  override set(): this { throw new Error('a snapshot is read only'); } override delete(): boolean { throw new Error('a snapshot is read only'); } override clear(): void { throw new Error('a snapshot is read only'); }
}
