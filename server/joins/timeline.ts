const readOnly = (): never => { throw new Error('a snapshot is read only'); };

export class Timeline<V> {
  #size = 0; readonly #views = new Map<number, ReadonlyMap<string, V>>();
  readonly #last = new Map<string, number>(); readonly #values: (V | undefined)[] = [undefined]; readonly #before: number[] = [0]; readonly #keys: string[] = ['']; readonly #entries: { key: string; at: number }[] = [];
  get version(): number { return this.#values.length - 1; }
  get size(): number { return this.#size; }
  #atOrBefore(key: string, version: number): number {
    let at = this.#last.get(key) ?? 0;
    while (at > version) at = this.#before[at] as number;
    return at;
  }
  #put(key: string, value: V | undefined): void {
    this.#before.push(this.#last.get(key) ?? 0);
    this.#keys.push(key);
    this.#last.set(key, this.#values.push(value) - 1);
  }
  valueAt(key: string, version: number): V | undefined { return this.#values[this.#atOrBefore(key, version)]; }
  get(key: string): V | undefined { return this.#values[this.#last.get(key) ?? 0]; }
  has(key: string): boolean { return this.get(key) !== undefined; }
  set(key: string, value: V): this {
    const was = this.get(key);
    if (was === value) return this;
    this.#put(key, value);
    if (was === undefined) {
      this.#entries.push({ key, at: this.version });
      this.#size++;
    }
    return this;
  }
  delete(key: string): boolean {
    if (this.get(key) === undefined) return false;
    this.#put(key, undefined);
    this.#size--;
    return true;
  }
  clear(): void { for (const key of this.keysAt(this.version)) this.delete(key); }
  keysAt(version: number): string[] {
    const keys: string[] = [];
    for (const { key, at } of this.#entries) {
      if (at > version) break;
      let i = this.#atOrBefore(key, version);
      if (this.#values[i] === undefined) continue;
      while (this.#values[this.#before[i] as number] !== undefined) i = this.#before[i] as number;
      if (i === at) keys.push(key);
    }
    return keys;
  }
  *written(from: number, to: number): Generator<[string, V | undefined]> { for (let at = from + 1; at <= to; at++) yield [this.#keys[at] as string, this.#values[at]]; }
  *[Symbol.iterator](): Generator<[string, V]> {
    for (const key of this.keysAt(this.version)) yield [key, this.get(key) as V];
  }
  view(version = this.version): ReadonlyMap<string, V> {
    let view = this.#views.get(version);
    if (!view) this.#views.set(version, view = new Snapshot(key => this.valueAt(key, version), () => this.keysAt(version)));
    return view;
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
    for (const key of this.keyList()) each.call(self, this.#read(key) as V, key, this);
  }
  override set(): this { return readOnly(); }
  override delete(): boolean { return readOnly(); }
  override clear(): void { readOnly(); }
}
