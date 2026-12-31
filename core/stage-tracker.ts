import { calloutMultiplier } from './callout-name.js';
import type { BuildPage } from './guide.js';

export interface TrackerUnitBefore { id: string; keys: readonly string[] }
export interface TrackerRow { name: string; count: number; keys: string[] }
export interface TrackerAssembly { key: string; members: readonly string[] }
export interface TrackerTint { names: string[]; at: number }

const TRACKER_CART_PREFIX = 'cart|';
export const TRACKER_SINGLE_COUNT = '1x';

export const namedParts = (page: BuildPage): readonly string[] => page.moving.length || page.marks.some(mark => mark.faces.length) ? page.moving : page.about;
export const landingParts = (page: BuildPage): readonly string[] => page.page.look ? page.moving : namedParts(page);

export function trackerIntroductions(pages: readonly BuildPage[], live: (key: string) => boolean): Map<number, string[]> {
  const introduced = new Map<number, string[]>(), seen = new Set<string>(), taught = pages.filter(page => !page.page.look);
  for (const page of taught) {
    const landing = new Set(landingParts(page)), fresh: string[] = [];
    for (const key of [...page.opens, ...page.shows]) {
      if (seen.has(key)) continue;
      seen.add(key);
      if (!landing.has(key) && !page.guide.drawsItself(key) && live(key)) fresh.push(key);
    }
    for (const key of landing) seen.add(key);
    if (fresh.length) introduced.set(page.index, fresh);
  }
  return introduced;
}

export function trackerAppearingUnits<U extends TrackerUnitBefore>(introduced: readonly string[], units: readonly U[]): { units: U[]; rest: string[] } {
  const order = new Map(introduced.map((k, i) => [k, i])), taken = new Set<string>(), chosen: U[] = [];
  for (const unit of units.filter(u => u.keys.length).sort((a, b) => b.keys.length - a.keys.length)) {
    if (!unit.keys.every(k => order.has(k) && !taken.has(k))) continue;
    unit.keys.forEach(k => taken.add(k));
    chosen.push(unit);
  }
  const first = (u: U) => Math.min(...u.keys.map(k => order.get(k) as number));
  return { units: chosen.sort((a, b) => first(a) - first(b)), rest: introduced.filter(k => !taken.has(k)) };
}

export function stageTrackerState(steps: readonly number[], keysForStep: (i: number) => readonly string[], nameForKey: (k: string) => string, assembliesForStep: (i: number) => readonly TrackerAssembly[] = () => [], quantity: (key: string) => number = () => 1) {
  const count = (keys: readonly string[]) => keys.reduce((sum, key) => sum + quantity(key), 0);
  const seen = new Set<string>(), owned = new Map<string, string>(), contents = new Map<string, string[]>();
  let rows: TrackerRow[] = [], before = rows, deltas: TrackerRow[] = [];
  for (const step of steps) {
    let fresh = keysForStep(step).filter(key => quantity(key) && !seen.has(key) && !!seen.add(key));
    before = rows;
    for (const { key, members: all } of assembliesForStep(step)) {
      const members = new Set(all.filter(quantity)), took = contents.get(key) ?? [];
      members.delete(key);
      if (members.size < 2) continue;
      contents.set(key, took);
      for (const member of members) {
        const holder = owned.get(member), gone = holder ?? member;
        if (holder === key) continue;
        rows = rows.flatMap(row => {
          const keys = row.keys.filter(k => k !== gone);
          return keys.length ? [keys.length === row.keys.length ? row : { name: row.name, count: count(keys), keys }] : [];
        });
        fresh = fresh.filter(k => k !== gone);
        for (const inner of holder ? contents.get(holder) ?? [] : [member]) {
          owned.set(inner, key);
          if (!took.includes(inner)) took.push(inner);
        }
        if (holder) owned.set(holder, key); else seen.add(member);
      }
      seen.add(key);
      if (!fresh.includes(key) && !rows.some(row => row.keys.includes(key))) fresh.push(key);
    }
    const added = new Map<string, string[]>();
    for (const key of fresh) {
      const name = nameForKey(key);
      if (name) added.set(name, [...added.get(name) ?? [], key]);
    }
    deltas = [...added].map(([name, keys]) => ({ name, count: count(keys), keys }));
    for (const { name, keys: more, count: addedCount } of deltas) {
      const listed = rows.find(row => row.name === name), keys = [...listed?.keys ?? [], ...more], grown = { name, count: (listed?.count ?? 0) + addedCount, keys };
      rows = listed ? rows.map(row => row === listed ? grown : row) : [grown, ...rows];
    }
  }
  return { rows, before, deltas, contents };
}

export function trackerLegendRows<K>(units: readonly { name: string; count: number; keys: readonly K[]; assembly: boolean; counted?: readonly K[] }[], partCount: (keys: readonly K[]) => number = keys => keys.length) {
  const rows: { name: string; count: number; units: number[]; keys: K[]; assembly: boolean; named: number; counted: K[] }[] = [];
  units.forEach((u, i) => {
    if (!u.name) return;
    const last = rows.at(-1), named = u.counted?.length ? 0 : u.count, counted = u.counted ?? [];
    const row = u.assembly ? undefined : [...rows].reverse().find(own => !own.assembly && own.name === u.name && (own === last || partCount([...own.counted, ...counted]) < partCount(own.counted) + partCount(counted)));
    if (row) {
      row.named += named;
      row.counted.push(...counted);
      row.count = row.named + partCount(row.counted);
      row.units.push(i);
      row.keys.push(...u.keys);
      return;
    }
    rows.push({ name: u.name, count: u.count, units: [i], keys: [...u.keys], assembly: u.assembly, named, counted: [...counted] });
  });
  return rows;
}

export const trackerLegendCopies = <R extends { count: string; keys: readonly string[] }>(copies: readonly R[], legend: readonly { count: number; keys: readonly string[] }[]) =>
  copies.filter(c => {
    const shown = Number.parseInt(c.count, 10) || 1;
    return !c.keys.length || !legend.some(r => r.count >= shown && c.keys.every(k => r.keys.includes(k)));
  });

export const trackerRowsSame = (a: readonly TrackerRow[], b: readonly TrackerRow[]): boolean => {
  const keys = (r: TrackerRow) => [...r.keys].sort().join('\n');
  return a.length === b.length && a.every((r, i) => {
    const o = b[i];
    return !!o && o.name === r.name && o.count === r.count && keys(o) === keys(r);
  });
};

export function trackerFittedOwners(carts: readonly { id: string; unit: boolean; parts: readonly string[]; inside: string | null }[]): Map<string, string> {
  const inside = new Map(carts.map(u => [u.id, u.inside])), out = new Map<string, string>();
  const depth = (id: string) => {
    let n = 0;
    for (let cur = inside.get(id); cur && n < carts.length; cur = inside.get(cur)) n++;
    return n;
  };
  const level = new Map(carts.map(u => [u.id, depth(u.id)]));
  for (const { id, unit, parts } of carts) if (unit && inside.get(id)) for (const part of parts) {
    const held = out.get(part);
    if (held === undefined || (level.get(id) ?? 0) < (level.get(held) ?? 0)) out.set(part, id);
  }
  return out;
}

export const trackerCartKey = (cartId: string) => TRACKER_CART_PREFIX + cartId;
export const isTrackerCartKey = (key: string) => key.startsWith(TRACKER_CART_PREFIX);
export const trackerCartId = (key: string) => isTrackerCartKey(key) ? key.slice(TRACKER_CART_PREFIX.length) : '';

export function trackerFold(keys: readonly string[], unitOf: (key: string) => { unit: string; item: string } | null, owners: ReadonlyMap<string, string>, assembled: ReadonlySet<string>, units?: ReadonlyMap<string, string>): Map<string, Set<string>> {
  const rows = new Map<string, Set<string>>(), kinds = new Map<string, Set<string>>();
  for (const key of keys) {
    const owner = owners.get(key), item = unitOf(key)?.item;
    if (owner && item) kinds.set(owner, (kinds.get(owner) ?? new Set<string>()).add(item));
  }
  for (const key of keys) {
    const owner = owners.get(key) ?? '', unit = unitOf(key)?.unit, cart = units?.get(key) ?? (assembled.has(key) && (kinds.get(owner)?.size ?? 0) > 1 ? owner : ''), row = cart ? trackerCartKey(cart) : unit;
    if (!row) continue;
    const parts = rows.get(row) ?? new Set<string>();
    rows.set(row, unit ? parts.add(unit) : parts);
  }
  return rows;
}

export function trackerParts(name: string, count: number): { count: string; name: string } {
  const label = calloutMultiplier(name, count);
  return { count: label.slice(0, Math.max(0, label.length - name.length)).trim() || TRACKER_SINGLE_COUNT, name };
}

export const trackerTintAfter = (prev: TrackerTint | null, arrived: readonly string[], sameStep: boolean, now: number, life: number): TrackerTint | null =>
  arrived.length ? { names: [...arrived], at: now } : !sameStep ? null : prev && now - prev.at < life ? prev : null;
