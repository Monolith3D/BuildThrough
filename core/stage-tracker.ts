import { calloutMultiplier } from './callout-name.js';

interface TrackerIntroductionStep {
  index: number;
  movers: readonly string[];
  boundaries: readonly { visible?: readonly string[] }[];
  opening?: { visible?: readonly string[] };
  step?: { inspection?: boolean; borrowed?: boolean }
}
export interface TrackerUnitBefore { id: string; keys: readonly string[] }
export interface TrackerRow { name: string; count: number; keys: string[] }
interface TrackerDelta {
  name: string;
  added: number;
  isNew: boolean;
  keys: string[]
}
export interface TrackerAssembly { key: string; members: readonly string[] }
export interface TrackerLanding { units: readonly (readonly string[])[]; landed: number }
export interface TrackerRowParts { count: string; name: string }
export interface TrackerTint { names: string[]; at: number }

const TRACKER_CART_PREFIX = 'cart|';
export const TRACKER_SINGLE_COUNT = '1x';

export function trackerIntroductions(steps: readonly TrackerIntroductionStep[], live: (key: string) => boolean, riders: ReadonlySet<string>): Map<number, string[]> {
  const introduced = new Map<number, string[]>(), seen = new Set<string>();
  let first = true;
  for (const step of steps) {
    if (step.step?.borrowed === true || (step.step?.inspection === true && !step.movers.length)) continue;
    const moving = new Set(step.movers), fresh: string[] = [];
    const boundaries = first && step.opening ? [step.opening, ...step.boundaries] : step.boundaries;
    first = false;
    for (const state of boundaries) for (const value of state.visible || []) {
      const key = String(value || '');
      if (!key || seen.has(key)) continue;
      seen.add(key);
      if (!moving.has(key) && !riders.has(key) && live(key)) fresh.push(key);
    }
    if (fresh.length) introduced.set(step.index, fresh);
    step.movers.forEach(k => seen.add(k));
  }
  return introduced;
}

export function trackerAppearingUnits<U extends TrackerUnitBefore>(introduced: readonly string[], units: readonly U[]): { units: U[]; rest: string[] } {
  const order = new Map(introduced.map((k, i) => [k, i]));
  const taken = new Set<string>();
  const chosen: U[] = [];
  [...units].filter(u => u.keys.length).sort((a, b) => b.keys.length - a.keys.length).forEach(u => {
    if (!u.keys.every(k => order.has(k) && !taken.has(k))) return;
    u.keys.forEach(k => taken.add(k));
    chosen.push(u);
  });
  const first = (u: U) => Math.min(...u.keys.map(k => order.get(k) as number));
  return { units: chosen.sort((a, b) => first(a) - first(b)), rest: introduced.filter(k => !taken.has(k)) };
}

export function trackerStepDeltas(rows: readonly TrackerRow[], parts: readonly { key: string; name: string }[]): TrackerDelta[] {
  const listed = new Set(rows.map(r => r.name)), grouped = new Map<string, string[]>();
  for (const part of parts) {
    const name = String(part?.name || '');
    if (!name) continue;
    const keys = grouped.get(name) || [];
    if (!grouped.has(name)) grouped.set(name, keys);
    keys.push(String(part.key || ''));
  }
  return [...grouped].map(([name, keys]) => ({ name, added: keys.length, isNew: !listed.has(name), keys }));
}

export function applyTrackerDelta(rows: readonly TrackerRow[], delta: TrackerDelta): TrackerRow[] {
  const at = rows.findIndex(row => row.name === delta.name), keys = [...(delta.keys || [])];
  if (at < 0) return [{ name: delta.name, count: delta.added, keys }, ...rows];
  return rows.map((row, i) => i === at ? { name: row.name, count: row.count + delta.added, keys: [...(row.keys || []), ...keys] } : row);
}

export function stageTrackerState(steps: readonly number[], keysForStep: (i: number) => readonly string[], nameForKey: (k: string) => string, landing?: TrackerLanding | null, assembliesForStep?: ((i: number) => readonly TrackerAssembly[]) | null) {
  const seen = new Set<string>();
  const owned = new Map<string, string>();
  const contents = new Map<string, string[]>();
  let rows: TrackerRow[] = [];
  let before: TrackerRow[] = [];
  let base: TrackerRow[] = [];
  let deltas: TrackerDelta[] = [];
  const release = (list: TrackerRow[], key: string) => list.flatMap(r => {
    if (!(r.keys || []).includes(key)) return [r];
    const keys = r.keys.filter(e => e !== key);
    return keys.length ? [{ name: r.name, count: r.count - ((r.keys || []).length - keys.length), keys }] : [];
  });
  const land = (keys: readonly string[] | undefined, assemblies: readonly TrackerAssembly[]) => {
    const fresh: { key: string; name: string }[] = [];
    for (const value of keys || []) {
      const key = String(value || '');
      if (!key || seen.has(key)) continue;
      seen.add(key);
      const name = nameForKey(key);
      if (name) fresh.push({ key, name });
    }
    before = rows;
    let kept = rows, parts = fresh;
    for (const assembly of assemblies) {
      const key = String(assembly?.key || '');
      const members = [...new Set((assembly?.members || []).map(String).filter(m => m && m !== key))];
      if (!key || members.length < 2) continue;
      const took = contents.get(key) || [];
      for (const member of members) {
        const holder = owned.get(member);
        if (holder === key) continue;
        const drop = holder || member;
        kept = release(kept, drop);
        parts = parts.filter(p => p.key !== drop);
        if (holder) {
          (contents.get(holder) || []).forEach(inner => {
            owned.set(inner, key);
            if (!took.includes(inner)) took.push(inner);
          });
          owned.set(holder, key);
        }
        else {
          seen.add(member);
          owned.set(member, key);
          if (!took.includes(member)) took.push(member);
        }
      }
      contents.set(key, took);
      seen.add(key);
      if (!kept.some(r => (r.keys || []).includes(key)) && !parts.some(p => p.key === key)) {
        const name = nameForKey(key);
        if (name) parts = [...parts, { key, name }];
      }
    }
    base = kept;
    deltas = trackerStepDeltas(kept, parts);
    rows = kept;
    deltas.forEach(d => { rows = applyTrackerDelta(rows, d); });
  };
  const assembliesAt = (i: number) => assembliesForStep?.(i) || [];
  const last = landing ? steps.length - 1 : -1;
  steps.forEach((index, pos) => {
    if (!landing || pos !== last) {
      land(keysForStep(index) || [], assembliesAt(index));
      return;
    }
    before = rows;
    base = rows;
    deltas = [];
    const units = landing.units || [];
    const landed = Math.max(0, Math.min(units.length, Math.floor(landing.landed || 0)));
    for (let u = 0; u < landed; u++) land(units[u], u === units.length - 1 ? assembliesAt(index) : []);
  });
  return { rows, before, base, deltas, contents };
}

export function trackerInSightKeys(shown: Iterable<string>, expand: (target: string) => readonly string[], standsFor: (target: string) => readonly string[] | null): Set<string> {
  const out = new Set<string>();
  for (const target of shown) (standsFor(target) || expand(target)).forEach(k => out.add(k));
  return out;
}

export function trackerLegendRows<K>(units: readonly { name: string; count: number; keys: readonly K[]; assembly: boolean }[]) {
  const rows: { name: string; count: number; units: number[]; keys: K[]; assembly: boolean }[] = [];
  units.forEach((u, i) => {
    if (!u.name) return;
    const last = rows[rows.length - 1];
    if (last && !last.assembly && !u.assembly && last.name === u.name) {
      last.count += u.count;
      last.units.push(i);
      last.keys.push(...u.keys);
      return;
    }
    rows.push({ name: u.name, count: u.count, units: [i], keys: [...u.keys], assembly: u.assembly });
  });
  return rows;
}

export const trackerLegendCopies = <R extends { count: string; keys: readonly string[] }>(copies: readonly R[], legend: readonly { count: number; keys: readonly string[] }[]) =>
  copies.filter(c => {
    const shown = Number.parseInt(c.count, 10) || 1;
    return !c.keys.length || !legend.some(r => r.count >= shown && c.keys.every(k => r.keys.includes(k)));
  });

export const trackerRowsSame = (a: readonly TrackerRow[], b: readonly TrackerRow[]): boolean => {
  const keys = (r: TrackerRow) => [...(r.keys || [])].map(String).sort().join('\n');
  return a.length === b.length && a.every((r, i) => {
    const o = b[i];
    return !!o && o.name === r.name && o.count === r.count && keys(o) === keys(r);
  });
};

export function trackerOutermostOwners(units: readonly { id: string; keys: readonly string[]; parent?: string | null }[]): Map<string, string> {
  const parentOf = new Map(units.map(u => [u.id, u.parent ?? null]));
  const depth = (id: string) => {
    let n = 0;
    for (let cur = parentOf.get(id), g = 0; cur && g < units.length; cur = parentOf.get(cur), g++) n++;
    return n;
  };
  const out = new Map<string, string>(), level = new Map(units.map(u => [u.id, depth(u.id)]));
  units.forEach(u => u.keys.forEach(k => {
    const held = out.get(k);
    if (held === undefined || (level.get(u.id) ?? 0) < (level.get(held) ?? 0)) out.set(k, u.id);
  }));
  return out;
}

export const trackerCartKey = (cartId: string) => TRACKER_CART_PREFIX + String(cartId || '');
export const isTrackerCartKey = (key: unknown): key is string => typeof key === 'string' && key.startsWith(TRACKER_CART_PREFIX);
export const trackerCartId = (key: string) => isTrackerCartKey(key) ? key.slice(TRACKER_CART_PREFIX.length) : '';

export function trackerAssembledBefore(steps: readonly number[], keysForStep: (i: number) => readonly string[], standsForStep: (i: number) => readonly string[]): Set<string> {
  const out = new Set<string>();
  for (const i of steps) for (const list of [keysForStep(i), standsForStep(i)]) for (const v of list || []) if (v) out.add(String(v));
  return out;
}

export function trackerSplitKeys(keys: readonly string[], assembled: ReadonlySet<string>, cartForKey: (k: string) => string | null | undefined, itemForKey: (k: string) => string | null | undefined): string[] {
  const out: string[] = [], seen = new Set<string>();
  (keys || []).forEach(value => {
    const key = String(value || '');
    if (!key) return;
    const cart = assembled.has(key) ? cartForKey(key) : null;
    const id = cart ? trackerCartKey(cart) : String(itemForKey(key) || '');
    if (!id || seen.has(id)) return;
    seen.add(id);
    out.push(id);
  });
  return out;
}

export const trackerUnitOrder = <T extends { win: readonly [number, number] }>(units: readonly T[]): T[] => [...units].sort((a, b) => a.win[1] - b.win[1] || a.win[0] - b.win[0]);

export function trackerParts(name: string, count: number): TrackerRowParts {
  const label = calloutMultiplier(name, count);
  const cut = label.slice(0, Math.max(0, label.length - name.length)).trim();
  return { count: cut || TRACKER_SINGLE_COUNT, name };
}

export const trackerRowParts = (row: TrackerRow): TrackerRowParts => trackerParts(row.name, row.count);
export const trackerTintAfter = (prev: TrackerTint | null, arrived: readonly string[], sameStep: boolean, now: number, life: number): TrackerTint | null =>
  arrived.length ? { names: [...arrived], at: now } : !sameStep ? null : prev && now - prev.at < life ? prev : null;
