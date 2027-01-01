import { MODEL_STATE } from './state-model.js';
import { GUIDE_STATE } from './state-guide.js';
import type { BuildGuide, BuildMove, BuildPage } from './guide.js';
import { bomItemForOccurrence, boughtNameAtSize, boughtUnit } from './bom.js';
import { COPY_PREFIX, isCopy } from './copies.js';
import { calloutPartName, tablePartName } from './part-names.js';
import { partTypeName } from './util.js';

const baseName = (comp: string): string => String(comp || '').replace(/__.*$/, '').trim();
const projectName = (base: string): string | null => tablePartName(base) || calloutPartName(base);
export function manualNameForComp(comp: string): string {
  const base = baseName(comp);
  return projectName(base) || base.replace(/\s*\([^)]*\)/g, '').replace(/^_+/, '').replace(/_/g, ' ').replace(/\b(M\d+x\d+(?:\.\d+)?)mm\b/g, '$1').replace(/\s+/g, ' ').trim();
}

export function manualPartName(key: string): string {
  const { OPEN: open } = GUIDE_STATE, copy = isCopy(key) ? open?.guide.copies.find(({ id }) => COPY_PREFIX + id === key) : undefined, sources = copy && open ? open.parts(copy.of) : [];
  if (copy && open && sources.length) {
    const names = [...new Set(sources.map(manualPartName).filter(Boolean))], stands = copy.standsFor === undefined ? [] : open.parts(copy.standsFor), real = stands.length ? stands : sources, count = open.count(real);
    return (names.length === 1 ? names[0] : copy.title) || (count === 1 ? manualPartName(real[0] as string) : count + ' parts');
  }
  return manualNameForComp(compOf(key));
}
function compOf(key: string): string {
  const entry = MODEL_STATE.registry.get(key);
  return (entry?.sceneAsset ? entry.name : entry?.comp) || String(partTypeName(key) || entry?.name || '').replace(/_/g, ' ').replace(/\s+/g, ' ').trim();
}

export const calloutMultiplier = (name: string, count: number): string => count > 1 ? count + 'x ' + name : name;
const listed = (key: string) => bomItemForOccurrence(MODEL_STATE.registry.get(key)?.occId || '');
function unitCount(guide: BuildGuide, keys: readonly string[]): number {
  const units = new Map<string, number>();
  for (const key of keys) {
    const item = listed(key), unit = item ? boughtUnit(item) : key;
    units.set(unit, Math.max(units.get(unit) ?? 0, guide.quantity(key)));
  }
  return [...units.values()].reduce((sum, n) => sum + n, 0);
}
const namedByProject = (key: string): boolean => !!projectName(baseName(compOf(key)));
function nameAtSize(key: string): string {
  const item = namedByProject(key) ? null : listed(key);
  return (item && boughtNameAtSize(item)) || manualPartName(key);
}
function madeName(page: BuildPage, keys: readonly string[], name: string): string {
  if (keys.some(namedByProject)) return calloutMultiplier(name, page.guide.count(keys));
  const [sized = name, ...others] = new Set(keys.map(nameAtSize));
  const own = !others.length && (sized === name || page.moving.every(key => nameAtSize(key) !== sized || manualPartName(key) === name));
  return calloutMultiplier(own ? sized : name, unitCount(page.guide, keys));
}
const carried = (page: BuildPage, keys: readonly string[]): string[] => keys.filter(key => !isCopy(key) && !page.guide.drawsItself(key));

function writtenName(page: BuildPage, keys: readonly string[], made = page): string | null {
  const types = [...new Set(keys.map(manualPartName).filter(Boolean))];
  const mains = new Map<string, Map<string, BuildMove>>();
  for (const move of page.moves) if (move.owner && move.cart && move.name !== undefined) mains.set(move.owner, (mains.get(move.owner) ?? new Map<string, BuildMove>()).set(JSON.stringify([move.cart, move.name]), move));
  const own = (move: BuildMove): BuildMove => {
    const main = types.length > 1 && move.owner && move.name === undefined ? mains.get(move.owner) : undefined, [only] = main?.values() ?? [];
    return main?.size === 1 && only?.cart && only.name !== undefined ? { ...move, cart: only.cart, name: only.name } : move;
  };
  const moves = new Map(keys.map(key => [key, page.movesOf(key).map(own)] as const)), parts = carried(page, keys), owned = parts.length ? parts : [...keys];
  const said = owned.map(key => moves.get(key)?.find(move => move.name !== undefined));
  if (said.length && said.every(move => move?.name === '')) return '';
  const named = keys.map(key => moves.get(key)?.find(move => move.cart && move.name)), first = named[0], sets = page.sets;
  if (first?.name && !sets.some(set => set.id === first.cart) && named.every(move => move?.cart === first.cart && move?.name === first.name)) return types.length === 1 && !/^\d+x\s/.test(first.name) ? calloutMultiplier(first.name, page.guide.count(keys)) : first.name;
  if (types.length === 1) return madeName(made, keys, types[0] as string);
  const smallest = sets.filter(set => owned.every(key => set.parts.includes(key))).sort((a, b) => a.parts.length - b.parts.length)[0];
  if (smallest?.name) return smallest.name;
  const holders = owned.map(key => {
    const set = sets.find(({ parts: inside }) => inside.includes(key)), move = set ? undefined : moves.get(key)?.find(({ cart }) => cart);
    return set ? { id: set.id, name: set.name } : move ? { id: move.cart as string, name: move.name ?? '' } : null;
  }), [holder] = holders;
  return holder && holders.every(other => other && (other.id === holder.id || (holder.name && other.name === holder.name))) ? holder.name || null : null;
}

export function builderCalloutName(page: BuildPage, keys: readonly string[], head: BuildPage = page): string {
  if (page.guide.build.quantities) keys = keys.filter(key => page.guide.quantity(key));
  if (!keys.length) return '';
  const written = writtenName(head, keys, page) ?? (head === page ? null : writtenName(page, keys));
  if (written) return written;
  const real = carried(page, keys), parts = real.length ? real : keys, types = [...new Set(parts.map(manualPartName).filter(Boolean))];
  if (types.length === 1) return madeName(page, parts, types[0] as string);
  if (!real.length) return types.length <= 2 ? types.join(' + ') : types.slice(0, 2).join(' + ') + ' + ' + (types.length - 2) + ' more';
  return page.guide.count(parts) + ' parts';
}
