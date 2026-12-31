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

export function partCount(guide: BuildGuide, keys: readonly string[]): number {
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
export interface Callout { label: string; counted: readonly string[] }
const said = (label: string): Callout => ({ label, counted: [] });
const countedCallout = (guide: BuildGuide, name: string, keys: readonly string[]): Callout => ({ label: calloutMultiplier(name, partCount(guide, keys)), counted: keys });
const carried = (page: BuildPage, keys: readonly string[]): string[] => keys.filter(key => !isCopy(key) && !page.guide.drawsItself(key));

function writtenCallout(page: BuildPage, keys: readonly string[]): Callout | null {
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
  if (first?.name && !sets.some(set => set.id === first.cart) && named.every(move => move?.cart === first.cart && move?.name === first.name)) return types.length === 1 && !/^\d+x\s/.test(first.name) ? countedCallout(page.guide, first.name, keys) : said(first.name);
  if (alike) return said('');
  const smallest = sets.filter(set => owned.every(key => set.parts.includes(key))).sort((a, b) => a.parts.length - b.parts.length)[0];
  if (smallest?.name) return said(smallest.name);
  const holders = owned.map(key => {
    const set = sets.find(({ parts: inside }) => inside.includes(key)), move = set ? undefined : moves.get(key)?.find(({ cart }) => cart);
    return set ? { id: set.id, name: set.name } : move ? { id: move.cart as string, name: move.name ?? '' } : null;
  }), [holder] = holders;
  return holder && holders.every(other => other && (other.id === holder.id || (holder.name && other.name === holder.name))) && holder.name ? said(holder.name) : null;
}

function generatedCallout(page: BuildPage, keys: readonly string[], step: readonly string[]): Callout {
  const real = carried(page, keys), parts = boughtBodies(!real.length || sharedName(keys, true) ? keys : real), units = new Set(parts.map(unitOf));
  const types = partNames(parts, true), alike = sharedName([...parts, ...step.filter(key => unitOf(key) && units.has(unitOf(key)))], true) || boughtName(parts);
  if (alike) return countedCallout(page.guide, alike, parts);
  if (!real.length) return said(types.length <= 2 ? types.join(' + ') : types.slice(0, 2).join(' + ') + ' + ' + (types.length - 2) + ' more');
  return said(partCount(page.guide, parts) + ' parts');
}

export function stepCallouts(page: BuildPage, windows: readonly (readonly string[])[], head: BuildPage = page): Callout[] {
  const shown = page.guide.build.quantities ? windows.map(keys => keys.filter(key => page.guide.quantity(key))) : windows;
  const written = shown.map(keys => writtenCallout(head, keys) ?? (head === page ? null : writtenCallout(page, keys)) ?? said(''));
  const step = shown.filter((_, i) => !at(written, i).label).flat();
  return shown.map((keys, i) => at(written, i).label ? at(written, i) : generatedCallout(page, keys, step));
}
export const builderCalloutName = (page: BuildPage, keys: readonly string[], head: BuildPage = page): string => at(stepCallouts(page, [keys], head), 0).label;
