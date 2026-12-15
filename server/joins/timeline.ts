const latest = (at: readonly number[], version: number): number => {
  const last = at.length - 1;
  if (last < 0 || version < (at[0] as number)) return -1;
  if (version >= (at[last] as number)) return last;
  let lo = 1, hi = last - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if ((at[mid] as number) <= version) lo = mid + 1; else hi = mid - 1;
  }
  return hi;
};
const readOnly = (): never => { throw new Error('a snapshot is read only'); };
interface History<V> { at: number[]; values: (V | undefined)[] }
const currentOf = <V>(h: History<V> | undefined): V | undefined => h ? h.values[h.values.length - 1] : undefined;

export class Timeline<V> {
  #version = 0; #size = 0; #lastViewVersion = -1; #lastView: ReadonlyMap<string, V> | null = null;
  readonly #keys = new Map<string, History<V>>();
  readonly #entries: { key: string; at: number }[] = [];
  get version(): number { return this.#version; }
  get size(): number { return this.#size; }
  valueAt(key: string, version: number): V | undefined {
    const h = this.#keys.get(key);
    const i = h ? latest(h.at, version) : -1;
    return i >= 0 ? h?.values[i] : undefined;
  }
  get(key: string): V | undefined { return currentOf(this.#keys.get(key)); }
  has(key: string): boolean { return this.get(key) !== undefined; }
  set(key: string, value: V): this {
    const h: History<V> = this.#keys.get(key) ?? { at: [], values: [] };
    const was = currentOf(h);
    if (was !== value) {
      this.#keys.set(key, h);
      h.at.push(++this.#version);
      h.values.push(value);
      if (was === undefined) {
        this.#entries.push({ key, at: this.#version });
        this.#size++;
      }
    }
    return this;
  }
  delete(key: string): boolean {
    const h = this.#keys.get(key);
    if (!h || currentOf(h) === undefined) return false;
    h.at.push(++this.#version);
    h.values.push(undefined);
    this.#size--;
    return true;
  }
  clear(): void { for (const key of [...this.keysAt(this.#version)]) this.delete(key); }
  *keysAt(version: number): Generator<string> {
    for (const { key, at } of this.#entries) {
      if (at > version) return;
      const h = this.#keys.get(key);
      if (!h) continue;
      let i = latest(h.at, version);
      if (i < 0 || h.values[i] === undefined) continue;
      while (i > 0 && h.values[i - 1] !== undefined) i--;
      if (h.at[i] === at) yield key;
    }
  }
  *[Symbol.iterator](): Generator<[string, V]> {
    for (const key of this.keysAt(this.#version)) yield [key, this.get(key) as V];
  }
  view(): ReadonlyMap<string, V> {
    if (this.#lastView && this.#lastViewVersion === this.#version) return this.#lastView;
    const version = this.#lastViewVersion = this.#version;
    return this.#lastView = new Snapshot(key => this.valueAt(key, version), () => this.keysAt(version), this.#size);
  }
}

export class Snapshot<V> extends Map<string, V> {
  readonly #read: (key: string) => V | undefined; readonly #keys: () => Iterable<string>; #size: number | (() => number); #cachedKeys: string[] | null = null;
  constructor(read: (key: string) => V | undefined, keys: () => Iterable<string>, size: number | (() => number) = -1) {
    super();
    this.#read = read;
    this.#keys = keys;
    this.#size = size;
  }
  override get size(): number {
    if (typeof this.#size === 'function') return this.#size();
    if (this.#size < 0) this.#size = this.keyList().length;
    return this.#size;
  }
  override get(key: string): V | undefined { return this.#read(key); }
  override has(key: string): boolean { return this.#read(key) !== undefined; }
  private keyList(): string[] { return this.#cachedKeys ??= [...this.#keys()]; }
  override *keys(): MapIterator<string> { yield* this.keyList(); }
  override *values(): MapIterator<V> { for (const key of this.keyList()) yield this.#read(key) as V; }
  override *entries(): MapIterator<[string, V]> {
    for (const key of this.keyList()) yield [key, this.#read(key) as V];
  }
  override[Symbol.iterator](): MapIterator<[string, V]> { return this.entries(); }
  override forEach(each: (value: V, key: string, map: Map<string, V>) => void, self?: unknown): void {
    for (const [key, value] of this.entries()) each.call(self, value, key, this);
  }
  override set(): this { return readOnly(); }
  override delete(): boolean { return readOnly(); }
  override clear(): void { readOnly(); }
}
