const names: string[] = [], numbers = new Map<string, number>();
const numberOf = (name: string): number => { let n = numbers.get(name); if (n === undefined) numbers.set(name, n = names.push(name) - 1); return n; };
let shared: Map<number, PartSet[]> | null = null;
export const sharingParts = <T>(work: () => T): T => { const outer = shared; shared ??= new Map(); try { return work(); } finally { shared = outer; } };
const packed = (list: readonly number[]): Uint16Array | Uint32Array => list.some(n => n > 0xffff) ? Uint32Array.from(list) : Uint16Array.from(list);

export class PartSet implements ReadonlySet<string> {
  readonly #parts: Uint16Array | Uint32Array;
  readonly hash: number;
  constructor(parts: Iterable<string> = []) { const order = [...new Set(parts)].map(numberOf); this.hash = order.reduce((h, n) => (h * 31 + n) | 0, order.length); this.#parts = packed([...order, ...order.sort((a, b) => a - b)]); }
  static of(parts: Iterable<string>): PartSet { const set = new PartSet(parts), alike = shared?.get(set.hash) ?? []; shared?.set(set.hash, alike); return alike.find(other => other.equals(set)) ?? (alike.push(set), set); }
  equals(other: PartSet): boolean { return other.#parts.length === this.#parts.length && other.#parts.every((n, i) => n === this.#parts[i]); }
  get size(): number { return this.#parts.length / 2; }
  has(part: string): boolean {
    const n = numbers.get(part), sorted = this.#parts; let lo = this.size, hi = n === undefined ? -1 : sorted.length - 1;
    while (lo <= hi) { const mid = (lo + hi) >> 1, at = sorted[mid] as number; if (at === n) return true; if (at < (n as number)) lo = mid + 1; else hi = mid - 1; } return false;
  }
  values(): SetIterator<string> { return Array.from(this.#parts.subarray(0, this.size), n => names[n] as string).values(); }
  keys(): SetIterator<string> { return this.values(); } [Symbol.iterator](): SetIterator<string> { return this.values(); } toJSON(): Record<string, never> { return {}; }
  *entries(): SetIterator<[string, string]> { for (const part of this.values()) yield [part, part]; }
  forEach(each: (value: string, key: string, set: ReadonlySet<string>) => void, self?: unknown): void { for (const part of this.values()) each.call(self, part, part, this); }
}
