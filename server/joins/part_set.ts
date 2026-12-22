const EMPTY_U32 = new Uint32Array(0);
export interface BitSpan { readonly base: number; readonly words: ArrayLike<number>; readonly len: number }
export const EMPTY_SPAN: BitSpan = { base: 0, words: EMPTY_U32, len: 0 };
const popcount32 = (x: number): number => {
  x -= (x >>> 1) & 0x55555555;
  x = (x & 0x33333333) + ((x >>> 2) & 0x33333333);
  return Math.imul((x + (x >>> 4)) & 0x0f0f0f0f, 0x01010101) >>> 24;
};
const mix = (h: number, v: number): number => Math.imul(h ^ v, 0x01000193);
const growU32 = (cur: Uint32Array, min: number): Uint32Array => {
  const next = new Uint32Array(Math.max(cur.length * 2, min));
  next.set(cur);
  return next;
};

export const spanWord = (s: BitSpan, w: number): number => {
  const i = w - s.base;
  return i >= 0 && i < s.len ? (s.words[i] as number) : 0;
};
export const spanHasId = (s: BitSpan, id: number): boolean => id >= 0 && ((spanWord(s, id >>> 5) & (1 << (id & 31))) !== 0);
export const spanOutside = (src: BitSpan, a: BitSpan, b?: BitSpan | null, c?: BitSpan | null): boolean => {
  const sw = src.words, sBase = src.base;
  for (let i = 0; i < src.len; i++) {
    let m = sw[i] as number;
    if (m === 0) continue;
    const w = sBase + i;
    m &= ~spanWord(a, w);
    if (b) m &= ~spanWord(b, w);
    if (c) m &= ~spanWord(c, w);
    if (m !== 0) return true;
  }
  return false;
};
export const spansOverlap = (a: BitSpan, b: BitSpan): boolean => {
  const lo = Math.max(a.base, b.base);
  const hi = Math.min(a.base + a.len, b.base + b.len);
  const aw = a.words;
  const bw = b.words;
  for (let w = lo; w < hi; w++) if (((aw[w - a.base] ?? 0) & (bw[w - b.base] ?? 0)) !== 0) return true;
  return false;
};

export class PartTable {
  readonly names: string[] = [];
  readonly ids = new Map<string, number>();
  scratch: Uint32Array = new Uint32Array(16);
  scratchBusy = false;
  constructor(seed?: Iterable<string>) { if (seed) for (const name of seed) this.idOf(name); }
  get size(): number { return this.names.length; }
  ensureScratch(words: number): Uint32Array {
    if (words > this.scratch.length) this.scratch = growU32(this.scratch, words);
    return this.scratch;
  }
  idOf(name: string): number {
    let id = this.ids.get(name);
    if (id === undefined) {
      id = this.names.push(name) - 1;
      this.ids.set(name, id);
      if ((id >>> 5) >= this.scratch.length) this.ensureScratch((id >>> 5) + 1);
    }
    return id;
  }
  tryId(name: string): number { return this.ids.get(name) ?? -1; }
  nameOf(id: number): string { return this.names[id] ?? ''; }
}

const occTables = new WeakMap<object, PartTable>();
export const occTable = (project: { occ: ReadonlyMap<string, unknown> }): PartTable => {
  let table = occTables.get(project);
  if (!table) occTables.set(project, table = new PartTable([...project.occ.keys()].sort()));
  return table;
};

interface Scope { table: PartTable; map: Map<number, PartSet[]> }
let active: Scope | null = null;
export const sharingParts = <T>(work: () => T, table?: PartTable): T => {
  const outer = active;
  if (!active || (table !== undefined && table !== active.table)) active = { table: table ?? new PartTable(), map: new Map() };
  try { return work(); } finally { active = outer; }
};

let rawTable: PartTable | null = null;
let rawBase = 0;
let rawBits: Uint32Array = EMPTY_U32;
let rawSize = 0;
let rawHash = 0;
const makePartSet = (table: PartTable, base: number, bits: Uint32Array, size: number, hash: number): PartSet => {
  rawTable = table;
  rawBase = base;
  rawBits = bits;
  rawSize = size;
  rawHash = hash;
  return new PartSet();
};
const internBucket = (table: PartTable, hash: number): PartSet[] | null => {
  if (active?.table !== table) return null;
  let b = active.map.get(hash);
  if (!b) active.map.set(hash, b = []);
  return b;
};
const internExisting = (set: PartSet): PartSet => {
  const bucket = internBucket(set.table, set.hash);
  if (!bucket) return set;
  for (const other of bucket) if (other === set || other.equals(set)) return other;
  bucket.push(set);
  return set;
};

const copySpan = (dst: Uint32Array, s: BitSpan): void => {
  const src = s.words;
  const base = s.base;
  if (s.len === src.length) dst.set(src, base);
  else for (let i = 0; i < s.len; i++) dst[base + i] = src[i] as number;
};
const finishWords = (table: PartTable, words: Uint32Array, lo: number, hi: number, intern: boolean): PartSet => {
  let s = lo, e = hi;
  while (s < e && words[s] === 0) s++;
  while (e > s && words[e - 1] === 0) e--;
  const len = e > s ? e - s : 0;
  if (!len) s = 0;
  let size = 0, h = 0;
  if (len) {
    for (let i = s; i < e; i++) {
      const w = words[i] as number;
      if (w !== 0) size += popcount32(w);
    }
    h = mix(mix(0x811c9dc5, s), size);
    for (let i = s; i < e; i++) h = mix(h, words[i] as number);
  }
  const bucket = intern ? internBucket(table, h) : null;
  if (bucket) for (const other of bucket) {
    if (other.table !== table || other.size !== size || other.base !== s || other.len !== len) continue;
    let same = true;
    for (let i = 0; i < len; i++) if (other.words[i] !== words[s + i]) {
      same = false;
      break;
    }
    if (same) return other;
  }
  const created = makePartSet(table, s, len ? words.slice(s, e) : EMPTY_U32, size, h);
  if (bucket) bucket.push(created);
  return created;
};

const fromIterable = (table: PartTable, parts: Iterable<string>, intern: boolean, init?: BitSpan): PartSet => {
  let lo = init && init.len ? init.base : Infinity, hi = init && init.len ? init.base + init.len : 0;
  const own = !table.scratchBusy;
  let buf = own ? table.ensureScratch(hi) : new Uint32Array(Math.max(hi, table.scratch.length));
  table.scratchBusy = true;
  try {
    if (init && init.len) copySpan(buf, init);
    for (const part of parts) {
      const id = table.idOf(part), w = id >>> 5;
      if (own) buf = table.scratch; else if (w >= buf.length) buf = growU32(buf, w + 1);
      buf[w] = (buf[w] ?? 0) | (1 << (id & 31));
      if (w < lo) lo = w;
      if (w + 1 > hi) hi = w + 1;
    }
    return finishWords(table, buf, lo < hi ? lo : 0, hi, intern);
  } finally {
    if (own) {
      table.scratchBusy = false;
      if (lo < hi) table.scratch.fill(0, lo, hi);
    }
  }
};
export const spanFrom = (table: PartTable, parts: Iterable<string>): BitSpan => fromIterable(table, parts, false);

const orWords = (table: PartTable, a: BitSpan, b: BitSpan): PartSet => {
  const lo = Math.min(a.base, b.base);
  const hi = Math.max(a.base + a.len, b.base + b.len);
  const own = !table.scratchBusy;
  const scratch = own ? table.ensureScratch(hi) : new Uint32Array(hi);
  table.scratchBusy = true;
  try {
    copySpan(scratch, a);
    for (let i = 0; i < b.len; i++) scratch[b.base + i] = (scratch[b.base + i] ?? 0) | (b.words[i] ?? 0);
    return finishWords(table, scratch, lo, hi, true);
  } finally {
    if (own) {
      table.scratchBusy = false;
      scratch.fill(0, lo, hi);
    }
  }
};

function* iterWords(names: readonly string[], words: Uint32Array, base: number, len: number): SetIterator<string> {
  for (let i = 0; i < len; i++) {
    let w = words[i] as number;
    if (w === 0) continue;
    for (const baseBit = (base + i) << 5; w !== 0;) {
      const low = w & -w;
      yield names[baseBit + 31 - Math.clz32(low)] as string;
      w ^= low;
    }
  }
}

export class PartSet implements ReadonlySet<string>, BitSpan {
  readonly #table: PartTable; readonly #base: number; readonly #bits: Uint32Array; readonly #size: number; readonly hash: number;
  constructor(parts: Iterable<string> = []) {
    if (rawTable) {
      this.#table = rawTable;
      this.#base = rawBase;
      this.#bits = rawBits;
      this.#size = rawSize;
      this.hash = rawHash;
      rawTable = null;
      rawBits = EMPTY_U32;
      return;
    }
    const built = parts instanceof PartSet && (!active || parts.#table === active.table) ? parts : fromIterable(active?.table ?? new PartTable(), parts, false);
    this.#table = built.#table;
    this.#base = built.#base;
    this.#bits = built.#bits;
    this.#size = built.#size;
    this.hash = built.hash;
  }
  static of(parts: Iterable<string>): PartSet {
    if (parts instanceof PartSet) {
      if (!active) return parts;
      if (parts.#table === active.table) return internExisting(parts);
      return fromIterable(active.table, parts, true);
    }
    if (parts instanceof BitBuilder && (!active || parts.table === active.table)) return parts.freeze();
    return fromIterable(active?.table ?? new PartTable(), parts, !!active);
  }
  get table(): PartTable { return this.#table; }
  get base(): number { return this.#base; }
  get words(): ArrayLike<number> { return this.#bits; }
  get len(): number { return this.#bits.length; }
  get size(): number { return this.#size; }
  bitWords(): { base: number; bits: ArrayLike<number> } { return { base: this.#base, bits: this.#bits }; }
  hasId(id: number): boolean { return spanHasId(this, id); }
  has(part: string): boolean {
    const id = this.#table.tryId(part);
    return id >= 0 && this.hasId(id);
  }
  equals(other: PartSet): boolean {
    if (other === this) return true;
    if (other.#size !== this.#size) return false;
    if (other.#table === this.#table) {
      if (other.#base !== this.#base || other.#bits.length !== this.#bits.length) return false;
      for (let i = 0; i < this.#bits.length; i++) if (this.#bits[i] !== other.#bits[i]) return false;
      return true;
    }
    for (const part of this) if (!other.has(part)) return false;
    return true;
  }
  isSubsetOf(other: ReadonlySet<string> | BitBuilder): boolean {
    if (other === this || this.#size === 0) return true;
    if (this.#size > other.size) return false;
    if ((other instanceof PartSet || other instanceof BitBuilder) && other.table === this.#table) return !spanOutside(this, other);
    for (const part of this) if (!other.has(part)) return false;
    return true;
  }
  union(other: PartSet | Iterable<string>): PartSet {
    const table = this.#table;
    if (other === this) return internExisting(this);
    if (other instanceof PartSet && other.#table === table) {
      if (other.#size === 0) return internExisting(this);
      if (this.#size === 0) return internExisting(other);
      return orWords(table, this, other);
    }
    return fromIterable(table, other, true, this);
  }
  without(other: PartSet | Iterable<string>): PartSet {
    const table = this.#table;
    if (this.#size === 0) return internExisting(this);
    if (other === this) return finishWords(table, EMPTY_U32, 0, 0, true);
    const aBase = this.#base;
    const aBits = this.#bits;
    const aEnd = aBase + aBits.length;
    const same = other instanceof PartSet && other.#table === table ? other : null;
    if (same && (same.#size === 0 || Math.max(aBase, same.#base) >= Math.min(aEnd, same.#base + same.#bits.length))) return internExisting(this);
    const own = !table.scratchBusy, scratch = own ? table.ensureScratch(aEnd) : new Uint32Array(aEnd);
    table.scratchBusy = true;
    try {
      scratch.set(aBits, aBase);
      if (same) {
        const bBase = same.#base;
        const bBits = same.#bits;
        const lo = Math.max(aBase, bBase);
        const hi = Math.min(aEnd, bBase + bBits.length);
        for (let w = lo; w < hi; w++) scratch[w] = (scratch[w] ?? 0) & ~(bBits[w - bBase] ?? 0);
      } else for (const part of other) {
        const id = table.tryId(part), w = id >>> 5;
        if (id >= 0 && w >= aBase && w < aEnd) scratch[w] = (scratch[w] ?? 0) & ~(1 << (id & 31));
      }
      return finishWords(table, scratch, aBase, aEnd, true);
    } finally {
      if (own) {
        table.scratchBusy = false;
        table.scratch.fill(0, aBase, aEnd);
      }
    }
  }
  within(other: BitSpan): PartSet {
    const table = this.#table, lo = Math.max(this.#base, other.base), hi = Math.min(this.#base + this.#bits.length, other.base + other.len), own = !table.scratchBusy;
    if (lo >= hi) return finishWords(table, EMPTY_U32, 0, 0, true);
    const scratch = own ? table.ensureScratch(hi) : new Uint32Array(hi);
    for (let w = lo; w < hi; w++) scratch[w] = (this.#bits[w - this.#base] ?? 0) & (other.words[w - other.base] ?? 0);
    const made = finishWords(table, scratch, lo, hi, true);
    if (own) scratch.fill(0, lo, hi);
    return made;
  }
  forEachDiff(other: PartSet, onRemoved: (part: string) => void, onAdded: (part: string) => void): void {
    if (other === this) return;
    if (other.#table !== this.#table) {
      for (const part of this) if (!other.has(part)) onRemoved(part);
      for (const part of other) if (!this.has(part)) onAdded(part);
      return;
    }
    const names = this.#table.names;
    const aBase = this.#base;
    const aEnd = aBase + this.#bits.length;
    const bBase = other.#base;
    const bEnd = bBase + other.#bits.length;
    let lo = bBase;
    if (this.#bits.length) lo = other.#bits.length ? Math.min(aBase, bBase) : aBase;
    const hi = Math.max(aEnd, bEnd);
    for (let w = lo; w < hi; w++) {
      const a = spanWord(this, w), b = spanWord(other, w);
      for (let d = a ^ b, baseBit = w << 5; d !== 0;) {
        const low = d & -d, name = names[baseBit + 31 - Math.clz32(low)] as string;
        if ((a & low) !== 0) onRemoved(name); else onAdded(name);
        d ^= low;
      }
    }
  }
  values(): SetIterator<string> { return iterWords(this.#table.names, this.#bits, this.#base, this.#bits.length); }
  keys(): SetIterator<string> { return this.values(); }
  [Symbol.iterator](): SetIterator<string> { return this.values(); }
  sorted(): string[] {
    const parts = [...this];
    return parts.every((part, i) => !i || (parts[i - 1] as string) < part) ? parts : parts.sort();
  }
  toJSON(): Record<string, never> { return {}; }
  *entries(): SetIterator<[string, string]> { for (const part of this.values()) yield [part, part]; }
  forEach(each: (value: string, key: string, set: ReadonlySet<string>) => void, self?: unknown): void {
    for (const part of this.values()) each.call(self, part, part, this);
  }
}

export class BitBuilder implements BitSpan {
  readonly table: PartTable; #words: Uint32Array; #hi = 0; #size = 0;
  constructor(initial?: PartSet | Iterable<string>, table?: PartTable) {
    this.table = table ?? active?.table ?? (initial instanceof PartSet || initial instanceof BitBuilder ? initial.table : new PartTable());
    this.#words = new Uint32Array(Math.max(4, this.table.scratch.length));
    if (initial) this.addAll(initial);
  }
  get base(): number { return 0; }
  get words(): ArrayLike<number> { return this.#words; }
  get len(): number { return this.#hi; }
  get size(): number { return this.#size; }
  #ensure(word: number): void { if (word >= this.#words.length) this.#words = growU32(this.#words, word + 1); }
  #orWord(w: number, mask: number): void {
    const prev = this.#words[w] as number, added = mask & ~prev;
    if (added !== 0) {
      this.#words[w] = prev | added;
      this.#size += popcount32(added);
      if (w + 1 > this.#hi) this.#hi = w + 1;
    }
  }
  addSpan(s: BitSpan): this {
    if (!s.len) return this;
    const base = s.base, src = s.words;
    this.#ensure(base + s.len - 1);
    for (let i = 0; i < s.len; i++) this.#orWord(base + i, src[i] as number);
    return this;
  }
  deleteSpan(s: BitSpan): this {
    if (this.#size === 0 || !s.len) return this;
    const base = s.base;
    const end = Math.min(this.#hi, base + s.len);
    const dst = this.#words;
    const src = s.words;
    for (let w = base; w < end; w++) {
      const prev = dst[w] ?? 0;
      const removed = prev & (src[w - base] ?? 0);
      if (removed !== 0) {
        dst[w] = prev & ~removed;
        this.#size -= popcount32(removed);
      }
    }
    return this;
  }
  addId(id: number): this {
    if (id < 0) return this;
    const w = id >>> 5, mask = 1 << (id & 31);
    this.#ensure(w);
    const prev = this.#words[w] as number;
    if ((prev & mask) === 0) {
      this.#words[w] = prev | mask;
      this.#size++;
      if (w + 1 > this.#hi) this.#hi = w + 1;
    }
    return this;
  }
  add(part: string): this { return this.addId(this.table.idOf(part)); }
  addAll(parts: BitBuilder | PartSet | Iterable<string>): this {
    if ((parts instanceof PartSet || parts instanceof BitBuilder) && parts.table === this.table) return this.addSpan(parts);
    for (const part of parts) this.add(part);
    return this;
  }
  addIntersection(a: PartSet | ReadonlySet<string>, b: PartSet | ReadonlySet<string>): this {
    if (a.size === 0 || b.size === 0) return this;
    if (a instanceof PartSet && b instanceof PartSet && a.table === this.table && b.table === this.table) {
      const lo = Math.max(a.base, b.base);
      const hi = Math.min(a.base + a.len, b.base + b.len);
      if (lo >= hi) return this;
      this.#ensure(hi - 1);
      for (let w = lo; w < hi; w++) this.#orWord(w, (a.words[w - a.base] ?? 0) & (b.words[w - b.base] ?? 0));
      return this;
    }
    const [small, big] = a.size <= b.size ? [a, b] : [b, a];
    for (const part of small) if (big.has(part)) this.add(part);
    return this;
  }
  addIntersect4(a: BitSpan, b: BitSpan, c: BitSpan, d: BitSpan): this {
    const lo = Math.max(a.base, b.base, c.base, d.base);
    const hi = Math.min(a.base + a.len, b.base + b.len, c.base + c.len, d.base + d.len);
    if (lo >= hi) return this;
    this.#ensure(hi - 1);
    for (let w = lo; w < hi; w++) this.#orWord(w, (a.words[w - a.base] ?? 0) & (b.words[w - b.base] ?? 0) & (c.words[w - c.base] ?? 0) & (d.words[w - d.base] ?? 0));
    return this;
  }
  addWhere(parts: PartSet, predicate: (part: string) => boolean): this {
    if (parts.size === 0) return this;
    if (parts.table === this.table) {
      const base = parts.base;
      const bits = parts.words;
      const names = this.table.names;
      for (let i = 0; i < parts.len; i++) {
        const w = base + i;
        for (let diff = (bits[i] ?? 0) & ~(w < this.#hi ? (this.#words[w] ?? 0) : 0), baseBit = w << 5; diff !== 0;) {
          const low = diff & -diff;
          if (predicate(names[baseBit + 31 - Math.clz32(low)] as string)) {
            this.#ensure(w);
            this.#words[w] = (this.#words[w] ?? 0) | low;
            this.#size++;
            if (w + 1 > this.#hi) this.#hi = w + 1;
          }
          diff ^= low;
        }
      }
      return this;
    }
    for (const part of parts) if (!this.has(part) && predicate(part)) this.add(part);
    return this;
  }
  delete(part: string): this {
    const id = this.table.tryId(part), w = id >>> 5;
    if (id < 0 || w >= this.#hi) return this;
    const mask = 1 << (id & 31), prev = this.#words[w] as number;
    if ((prev & mask) !== 0) {
      this.#words[w] = prev & ~mask;
      this.#size--;
    }
    return this;
  }
  deleteAll(parts: BitBuilder | PartSet | Iterable<string>): this {
    if (this.#size === 0) return this;
    if ((parts instanceof PartSet || parts instanceof BitBuilder) && parts.table === this.table) return this.deleteSpan(parts);
    for (const part of parts) this.delete(part);
    return this;
  }
  hasId(id: number): boolean { return spanHasId(this, id); }
  has(part: string): boolean { return this.hasId(this.table.tryId(part)); }
  clear(): this {
    this.#words.fill(0, 0, this.#hi);
    this.#hi = 0;
    this.#size = 0;
    return this;
  }
  clone(): BitBuilder {
    const copy = new BitBuilder(undefined, this.table);
    if (this.#hi > 0) {
      copy.#ensure(this.#hi - 1);
      copy.#words.set(this.#words.subarray(0, this.#hi));
      copy.#hi = this.#hi;
      copy.#size = this.#size;
    }
    return copy;
  }
  freeze(): PartSet { return finishWords(this.table, this.#words, 0, this.#hi, true); }
  unionFreeze(other: BitBuilder | PartSet): PartSet {
    const table = this.table;
    if (this.#size === 0) {
      if (other.table !== table) return fromIterable(table, other, true);
      return other instanceof PartSet ? internExisting(other) : other.freeze();
    }
    if (other.size === 0) return this.freeze();
    if (other.table === table) return orWords(table, this, other);
    return fromIterable(table, other, true, this);
  }
  [Symbol.iterator](): SetIterator<string> { return iterWords(this.table.names, this.#words, 0, this.#hi); }
}

const listed = new WeakMap<readonly string[], PartSet>();
export const partsListed = (list: readonly string[], table: PartTable): PartSet => {
  let set = listed.get(list);
  if (set?.table !== table) listed.set(list, set = new BitBuilder(list, table).freeze());
  return set;
};
