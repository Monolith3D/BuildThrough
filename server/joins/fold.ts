import { cellsSelected } from '../../core/matrix-selection-domain.js';
import type { Cells, Guide } from '../../core/guide.ts';
import { writeList } from '../../core/guide-lists.ts';
import { BitBuilder, type PartSet, type PartTable } from './part_set.ts';
import { into } from './util.ts';

export interface FoldedBuild { config: Readonly<Record<string, string>>; own: PartSet }
type Shown = readonly (PartSet | undefined)[];

export class PartBook {
  readonly parts: Guide['parts'] = [];
  readonly lists: Guide['lists'] = [];
  split = 0;
  private readonly partIds = new Map<string, number>();
  private readonly listIds = new Map<string, number>();
  private readonly described = new Map<string, Cells[]>();
  private readonly builds: readonly FoldedBuild[];
  private readonly table: PartTable;
  private readonly keyOf: (id: string) => string;
  private readonly given: (key: string) => Cells | undefined;
  private readonly alike: (one: number, other: number) => void;

  constructor(builds: readonly FoldedBuild[], table: PartTable, keyOf: (id: string) => string, given: (key: string) => Cells | undefined, alike: (one: number, other: number) => void) {
    this.builds = builds;
    this.table = table;
    this.keyOf = keyOf;
    this.given = given;
    this.alike = alike;
  }

  meet(one: string, other: string): boolean { return this.builds.some(({ own }) => own.has(one) && own.has(other)); }
  part(id: string, only?: Cells): number {
    const key = this.keyOf(id), cells = { ...this.given(key), ...only }, plain = !Object.keys(cells).length;
    return into(this.partIds, plain ? key : key + JSON.stringify(cells), () => this.parts.push(plain ? key : [key, cells]) - 1);
  }
  write(ids: readonly number[]): number {
    const short = writeList(ids);
    return into(this.listIds, short.join(), () => this.lists.push(short) - 1);
  }
  list(ids: Iterable<string>): number { return this.write([...new Set([...ids].map(id => this.part(id)))].sort((a, b) => a - b)); }
  ordered(ids: Iterable<string>): number { return this.write([...new Set([...ids].map(id => this.part(id)))]); }

  fold(on: Shown, asked: (build: number) => boolean = () => true, order?: (a: string, b: string) => number): number {
    const all = new BitBuilder(undefined, this.table), apart = new BitBuilder(undefined, this.table), rest = new BitBuilder(undefined, this.table);
    for (const parts of on) if (parts) all.addSpan(parts);
    const every = all.freeze();
    this.builds.forEach(({ own }, b) => { if (asked(b)) apart.addSpan(rest.clear().addIntersection(every, own).deleteAll(on[b] ?? [])); });
    const ids = [...every];
    if (order) ids.sort(order);
    const out = ids.flatMap(id => apart.has(id) ? this.atoms(id, on, asked) : [this.part(id)]);
    return this.write(order ? out : out.sort((a, b) => a - b));
  }

  apart<T>(of: readonly (T | undefined)[]): { value: T; only?: Cells }[] {
    const builds = new Map<string, number[]>();
    of.forEach((value, b) => { if (value !== undefined) into(builds, JSON.stringify(value), () => []).push(b); });
    return [...builds].flatMap(([text, yes]) => {
      const value = JSON.parse(text) as T, no = [...builds.values()].flatMap(own => own === yes ? [] : own);
      return no.length ? this.describe(yes, no).map(only => ({ value, only })) : [{ value }];
    });
  }

  private atoms(id: string, on: Shown, asked: (build: number) => boolean): number[] {
    const yes: number[] = [], no: number[] = [];
    this.builds.forEach(({ own }, b) => { if (on[b]?.has(id)) yes.push(b); else if (asked(b) && own.has(id)) no.push(b); });
    this.split++;
    return into(this.described, yes.join() + '|' + no.join(), () => this.describe(yes, no)).map(cells => this.part(id, cells));
  }

  private describe(yes: readonly number[], no: readonly number[]): Cells[] {
    const config = (b: number): Readonly<Record<string, string>> => (this.builds[b] as FoldedBuild).config, codes = (axis: string, of: readonly number[]): Set<string> => new Set(of.map(b => config(b)[axis] ?? ''));
    const axes = [...new Set([...yes, ...no].flatMap(b => Object.keys(config(b))))].filter(axis => codes(axis, [...yes, ...no]).size > 1);
    const cells = (of: readonly string[]): Cells => Object.fromEntries(of.map(axis => [axis, Object.fromEntries([...codes(axis, yes)].map(code => [code, 'need' as const]))]));
    const apart = (of: readonly string[]): boolean => { const own = cells(of); return !no.some(b => cellsSelected(own, config(b))); };
    if (!apart(axes)) {
      const axis = axes.reduce((a, b) => codes(b, yes).size > codes(a, yes).size ? b : a, axes[0] ?? '');
      if (codes(axis, yes).size < 2) {
        this.alike(yes[0] as number, no.find(b => cellsSelected(cells(axes), config(b))) as number);
        return [cells(axes)];
      }
      return [...codes(axis, yes)].flatMap(code => this.describe(yes.filter(b => (config(b)[axis] ?? '') === code), no));
    }
    let kept = axes;
    for (const axis of axes) { const fewer = kept.filter(a => a !== axis); if (apart(fewer)) kept = fewer; }
    return [cells(kept)];
  }
}

export function inOneOrder(orders: readonly (readonly string[])[]): string[] | null {
  const after = new Map<string, Set<string>>(), before = new Map<string, number>(), names = new Set(orders.flat());
  for (const order of orders) for (let i = 1; i < order.length; i++) {
    const [a, b] = [order[i - 1] as string, order[i] as string];
    if (a !== b && !into(after, a, () => new Set()).has(b)) { after.get(a)?.add(b); before.set(b, (before.get(b) ?? 0) + 1); }
  }
  const out: string[] = [];
  for (let open = [...names].filter(name => !before.get(name)); open.length;) {
    const name = open.shift() as string;
    out.push(name);
    const next: string[] = [];
    for (const later of after.get(name) ?? []) { const left = (before.get(later) ?? 0) - 1; before.set(later, left); if (!left) next.push(later); }
    open = [...next, ...open];
  }
  return out.length === names.size ? out : null;
}
