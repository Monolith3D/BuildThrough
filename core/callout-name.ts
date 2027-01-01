import { MODEL_STATE } from './state-model.js';
import { GUIDE_STATE } from './state-guide.js';
import type { BuildGuide, BuildMove, BuildPage } from './guide.js';
import { at } from './checked.js';
import { bomItemForOccurrence, boughtNameAtSize, boughtUnit, type BomOccurrenceItem } from './bom.js';
import { COPY_PREFIX, isCopy } from './copies.js';
import { calloutPartName, tablePartName } from './part-names.js';
import { partTypeName } from './util.js';

const baseName = (comp: string): string => String(comp || '').replace(/__.*$/, '').trim();
export function manualNameForComp(comp: string): string {
  const base = baseName(comp);
  return tablePartName(base) || calloutPartName(base) || base.replace(/\s*\([^)]*\)/g, '').replace(/^_+/, '').replace(/_/g, ' ').replace(/\b(M\d+x\d+(?:\.\d+)?)mm\b/g, '$1').replace(/\s+/g, ' ').trim();
}
function nameAtSize(comp: string, item: BomOccurrenceItem | null): string {
  const plain = manualNameForComp(comp);
  return item && plain !== calloutPartName(baseName(comp)) ? boughtNameAtSize(item) || plain : plain;
}
export const listedName = (item: BomOccurrenceItem): string => nameAtSize(String(item.row.name || ''), item) || String(item.row.name || '');

const occurrenceOf = (key: string): string => MODEL_STATE.registry.get(key)?.occId || '';
const listed = (key: string): BomOccurrenceItem | null => bomItemForOccurrence(occurrenceOf(key));
const unitOf = (key: string): string | null => boughtUnit(key, occurrenceOf(key));
function boughtBodies(keys: readonly string[]): readonly string[] {
  const bought = keys.filter(unitOf);
  return bought.length ? bought : keys;
}

function partCount(guide: BuildGuide, keys: readonly string[]): number {
  const units = new Map<string, number>();
  for (const key of boughtBodies(keys.filter(own => guide.quantity(own)))) {
    const unit = unitOf(key) ?? key;
    units.set(unit, Math.max(units.get(unit) ?? 0, guide.quantity(key)));
  }
  return [...units.values()].reduce((sum, n) => sum + n, 0);
}

const partNames = (keys: readonly string[], sized: boolean): string[] => [...new Set(keys.map(key => partName(key, sized)).filter(Boolean))];
function sharedName(keys: readonly string[], sized: boolean): string {
  const plain = partNames(keys, false), atSize = partNames(keys, true);
  return plain.length === 1 && atSize.length === 1 ? (sized ? atSize : plain)[0] as string : '';
}
function boughtName(keys: readonly string[]): string {
  const rows = keys.map(listed), [first] = rows;
  return first && rows.every(own => own?.joined && own.item === first.item) ? listedName(first) || manualPartName(at(keys, 0)) : '';
}

function partName(key: string, sized: boolean): string {
  const { OPEN: open } = GUIDE_STATE, copy = isCopy(key) ? open?.guide.copies.find(({ id }) => COPY_PREFIX + id === key) : undefined, sources = copy && open ? open.parts(copy.of) : [];
  if (copy && open && sources.length) {
    const stands = copy.standsFor === undefined ? [] : open.parts(copy.standsFor), real = (stands.length ? stands : sources).filter(own => open.quantity(own)), count = partCount(open, real), bought = boughtBodies(real);
    return sharedName(sources, sized) || copy.title || (count === 1 ? sharedName(bought, sized) || boughtName(bought) : '') || count + ' parts';
  }
  const entry = MODEL_STATE.registry.get(key), comp = (entry?.sceneAsset ? entry.name : entry?.comp) || String(partTypeName(key) || entry?.name || '').replace(/_/g, ' ').replace(/\s+/g, ' ').trim();
  return sized ? nameAtSize(comp, listed(key)) : manualNameForComp(comp);
}
export const manualPartName = (key: string): string => partName(key, true);

export const calloutMultiplier = (name: string, count: number): string => count > 1 ? count + 'x ' + name : name;
export interface StepPart { name: string; count: number; keys: string[]; windows: number[] }
interface Written { name: string; count?: number }
function said(label: string): Written {
  const [, count, name] = /^(\d+)x\s+(.+)$/.exec(label) ?? [];
  return { name: name ?? label, count: Number(count ?? 1) };
}
const carried = (page: BuildPage, keys: readonly string[]): string[] => keys.filter(key => !isCopy(key) && !page.guide.drawsItself(key));

function writtenCallout(page: BuildPage, keys: readonly string[]): Written | null {
  const types = partNames(keys, false), alike = sharedName(keys, true);
  const mains = new Map<string, Map<string, BuildMove>>();
  for (const move of page.moves) if (move.owner && move.cart && move.name !== undefined) mains.set(move.owner, (mains.get(move.owner) ?? new Map<string, BuildMove>()).set(JSON.stringify([move.cart, move.name]), move));
  const own = (move: BuildMove): BuildMove => {
    const main = types.length > 1 && move.owner && move.name === undefined ? mains.get(move.owner) : undefined, [only] = main?.values() ?? [];
    return main?.size === 1 && only?.cart && only.name !== undefined ? { ...move, cart: only.cart, name: only.name } : move;
  };
  const moves = new Map(keys.map(key => [key, page.movesOf(key).map(own)] as const)), parts = carried(page, keys), owned = parts.length ? parts : [...keys];
  const spoken = owned.map(key => moves.get(key)?.find(move => move.name !== undefined));
  if (spoken.length && spoken.every(move => move?.name === '')) return said('');
  const named = keys.map(key => moves.get(key)?.find(move => move.cart && move.name)), first = named[0], sets = page.sets;
  if (first?.name && !sets.some(set => set.id === first.cart) && named.every(move => move?.cart === first.cart && move?.name === first.name)) return types.length === 1 && !/^\d+x\s/.test(first.name) ? { name: first.name } : said(first.name);
  if (alike) return said('');
  const smallest = sets.filter(set => owned.every(key => set.parts.includes(key))).sort((a, b) => a.parts.length - b.parts.length)[0];
  if (smallest?.name) return said(smallest.name);
  const holders = owned.map(key => {
    const set = sets.find(({ parts: inside }) => inside.includes(key)), move = set ? undefined : moves.get(key)?.find(({ cart }) => cart);
    return set ? { id: set.id, name: set.name } : move ? { id: move.cart as string, name: move.name ?? '' } : null;
  }), [holder] = holders;
  return holder && holders.every(other => other && (other.id === holder.id || (holder.name && other.name === holder.name))) && holder.name ? said(holder.name) : null;
}

interface OwnedPart { written: Written | undefined; names: string[]; units: Map<string, number>; bodies: string[]; riders: string[]; windows: Set<number>; leftOut: boolean }
function partTitle(page: BuildPage, keys: readonly string[], count: number): { name: string; count: number } {
  const types = partNames(keys, true), alike = sharedName(keys, true) || boughtName(keys);
  if (alike) return { name: alike, count };
  return { name: carried(page, keys).length ? count + ' parts' : types.length <= 2 ? types.join(' + ') : types.slice(0, 2).join(' + ') + ' + ' + (types.length - 2) + ' more', count: 1 };
}

export function stepParts(page: BuildPage, windows: readonly (readonly string[])[], head: BuildPage = page): StepPart[] {
  const { guide } = page, shown = guide.build.quantities ? windows.map(keys => keys.filter(key => guide.quantity(key))) : windows, drawn = !carried(page, shown.flat()).some(unitOf);
  const speaks = (keys: readonly string[]): Written | null => writtenCallout(head, keys) ?? (head === page ? null : writtenCallout(page, keys));
  const moves = shown.map(all => {
    const bought = drawn ? all : all.filter(unitOf), leftOut = !bought.length, keys = leftOut ? all : bought, found = speaks(all) ?? speaks(keys);
    const real = carried(page, keys), bodies = leftOut && !found?.name ? [] : !real.length || sharedName(keys, true) ? keys : real;
    return { written: found?.name ? found : undefined, leftOut, bodies: bodies.map(key => ({ key, unit: unitOf(key) ?? key })), riders: bodies.length ? keys.filter(key => !bodies.includes(key)) : [] };
  });
  const named = new Map<string, Written>(), owners = new Map<string, OwnedPart>(), parts: OwnedPart[] = [];
  for (const { written, bodies } of moves) if (written) for (const { unit } of bodies) if (!named.has(unit)) named.set(unit, written);
  for (const [window, { bodies, riders, leftOut }] of moves.entries()) {
    let fresh: OwnedPart | undefined;
    for (const { key, unit } of bodies) {
      const written = named.get(unit);
      let part = owners.get(unit) ?? (written ? parts.find(own => own.written === written) : fresh);
      if (!part) parts.push(part = { written, names: written ? [written.name] : [], units: new Map(), bodies: [], riders: [], windows: new Set(), leftOut });
      if (!written && !owners.has(unit)) fresh = part;
      owners.set(unit, part);
      part.units.set(unit, Math.max(part.units.get(unit) ?? 0, guide.quantity(key)));
      part.bodies.push(key);
      part.windows.add(window);
    }
    parts.find(part => part.windows.has(window))?.riders.push(...riders);
  }
  for (const { written, bodies: [first] } of moves) if (written && first && !parts.some(({ names }) => names.includes(written.name))) owners.get(first.unit)?.names.push(written.name);
  const titled = parts.map(({ written, names, units, bodies, riders, windows: own, leftOut }) => {
    const count = [...units.values()].reduce((sum, n) => sum + n, 0);
    return { leftOut, part: { ...(written ? { name: names.join(' + '), count: written.count ?? count } : partTitle(page, bodies, count)), keys: [...bodies, ...riders], windows: [...own] } };
  }), rows = titled.flatMap(({ leftOut, part }) => part.name && !leftOut ? [part] : []);
  return titled.flatMap(({ leftOut, part }) => {
    const same = leftOut ? rows.find(({ name }) => name === part.name) : undefined;
    same?.windows.push(...part.windows);
    return part.name && !same ? [part] : [];
  });
}
export const builderCalloutName = (page: BuildPage, keys: readonly string[], head: BuildPage = page): string => stepParts(page, [keys], head).map(({ name, count }) => calloutMultiplier(name, count)).join(' + ');
