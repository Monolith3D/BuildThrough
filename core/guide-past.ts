import type { BuildPage, Guide, GuidePage } from './guide.js';
import { markList, readList } from './guide-lists.js';

export interface Before { last: ReadonlyMap<string, number>; there: ReadonlySet<string>; went: ReadonlySet<string>; units: ReadonlyMap<string, readonly string[]>; built: ReadonlyMap<string, readonly string[]> }
interface Past { at: ReadonlyMap<GuidePage, number>; entries: ReadonlyMap<string, readonly number[]>; first: Record<'shows' | 'moving', Int32Array>; held: ReadonlyMap<number, readonly (readonly [cart: string, from: number, unit: boolean])[]>; members: ReadonlyMap<string, ReadonlyMap<number, number>>; marks: Uint8Array[] }

const pasts = new WeakMap<Guide, Past>();
function pastOf(guide: Guide): Past {
  const known = pasts.get(guide);
  if (known) return known;
  const { parts, pages, lists, carts } = guide, entries = new Map<string, number[]>(), heldBy = new Map<number, [string, number, boolean][]>(), members = new Map<string, Map<number, number>>(), first = { shows: new Int32Array(parts.length).fill(pages.length), moving: new Int32Array(parts.length).fill(pages.length) };
  const add = <K, V>(map: Map<K, V[]>, key: K, value: V): void => { const own = map.get(key); if (own) own.push(value); else map.set(key, [value]); };
  parts.forEach((entry, at) => { add(entries, typeof entry === 'string' ? entry : entry[0], at); });
  for (const what of ['shows', 'moving'] as const) pages.forEach((page, i) => { for (const at of readList(lists[page[what]] ?? [])) first[what][at] = Math.min(first[what][at] ?? 0, i); });
  for (const { id, unit = false, at } of carts) { const held = new Map<number, number>(); for (const [from, list] of at) for (const part of readList(lists[list] ?? [])) if (!held.has(part)) { held.set(part, from); add(heldBy, part, [id, from, unit]); } members.set(id, held); }
  const past = { at: new Map(pages.map((page, i) => [page, i])), entries, first, held: heldBy, members, marks: [] };
  pasts.set(guide, past);
  return past;
}

export function beforePage(page: BuildPage): Before {
  const { guide: { guide, pages }, index } = page, build = page.guide, past = pastOf(guide), last = new Map<string, number>(), there = new Set<string>(), went = new Set<string>(), units = new Map<string, string[]>(), built = new Map<string, string[]>();
  let head = index;
  while (head > 0 && pages[head]?.follows) head--;
  const placeOf = (k: number): number => past.at.get(pages[k]?.page as GuidePage) ?? 0, marked = (list: number): Uint8Array => past.marks[list] ??= (on => { markList(guide.lists[list] ?? [], on); return on; })(new Uint8Array(guide.parts.length));
  const next = pages[head - 1]?.stage === page.stage ? head - 1 : null, goes = new Set<string | null>([null, ...page.moving]), leaves = new Map<string, boolean>();
  const goesWhole = (unit: string): boolean => { const known = leaves.get(unit) ?? [...past.members.get(unit) ?? []].every(([at, from]) => from >= placeOf(head) || marked(page.page.shows)[at] !== 1 || goes.has(build.part(at))); leaves.set(unit, known); return known; };
  for (const part of page.moving) {
    const own = (past.entries.get(part) ?? []).filter(at => build.part(at) !== null);
    const latest = (what: 'shows' | 'moving', from: number, to = 0): number => {
      const first = Math.min(...own.map(at => past.first[what][at] ?? 0));
      for (let k = from - 1; k >= to && placeOf(k) >= first; k--) { const on = marked((pages[k]?.page as GuidePage)[what]); if (own.some(at => on[at] === 1)) return k; }
      return -1;
    };
    const chained = latest('moving', index, head) >= 0, seen = latest('shows', chained ? index : head), carts = own.flatMap(at => past.held.get(at) ?? []), held = [...new Set(carts.flatMap(([id, from, unit]) => unit && from < placeOf(head) && goesWhole(id) ? [id] : []))];
    if (seen >= 0) last.set(part, seen);
    if (next !== null && latest('shows', head, next) === next) there.add(part);
    if (chained || latest('moving', head) >= 0) went.add(part);
    if (held.length) units.set(part, held);
    built.set(part, [...new Set(carts.flatMap(([id, from]) => from < placeOf(index) ? [id] : []))]);
  }
  return { last, there, went, units, built };
}
