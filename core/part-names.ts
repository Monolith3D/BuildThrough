import { exactPartKey, partNameKey, partAliases, partKeys, partValue, type LibraryOccurrence, type PartKeys } from './library-parts.js'
import { isRecord } from './doc-check.js';
import { bundleLacksData, fetchData } from './data-transport.js';
import { LIBRARY_PART_NAMES } from './dataset-schema.js';

export { LIBRARY_PART_NAMES, partNameKey }

interface PartKitDocument {
  id: string;
  name: Record<string, string>;
  material?: string;
  when?: Record<string, string[]>;
  contents?: Record<string, Record<string, number>>;
  countBy?: string
}
export interface PartOrdering {
  spec?: string;
  shop?: string;
  pack?: number;
  hint?: string;
  file?: string;
  fileLabel?: string;
  seller?: string;
  url?: string;
  option?: string
}
interface PartShop { id: string; name: string }
interface PartDonor {
  id: string;
  label: string;
  when?: Record<string, string[]>;
  parts: Array<{ name: string; quantity: number; when?: Record<string, string[]> }>
}
const bindings = Symbol('library part keys')
const siteTexts = Symbol('site part texts')
const purchaseName = Symbol('formatted purchase name')
export interface PartNamesDocument {
  [bindings]?: PartKeys
  [siteTexts]?: PartTexts
  [purchaseName]?: string
  libraryAliases?: Record<string, string[]>
  version: number;
  names: Record<string, string>;
  callouts?: Record<string, string>;
  kitSubassembly?: string;
  supplyAxis?: string;
  platformAxis?: string;
  kits?: PartKitDocument[];
  donors?: PartDonor[];
  categories?: Record<string, string>;
  groups?: Record<string, string>;
  ordering?: Record<string, PartOrdering>;
  shops?: PartShop[];
  texts?: PartTexts;
}
export interface PartText { name?: string; description?: string }
type PartTexts = Record<string, PartText>;

let table: PartNamesDocument | null = null;
let library: Record<string, string> | null = null;
const filled = (v: unknown): v is string => typeof v === 'string' && !!v.trim();
const filledMap = (v: unknown): boolean => isRecord(v) && Object.values(v).every(filled);
const validWhen = (w: unknown): boolean => w === undefined || (isRecord(w) && Object.values(w).every(c => Array.isArray(c) && c.length > 0 && c.every(filled)));
const validPattern = (p: unknown): boolean => {
  if (typeof p !== 'string' || !p) return false;
  try {
    new RegExp(p);
    return true;
  } catch (_) {
    return false;
  }
};
const validOfferUrl = (u: unknown): boolean => {
  if (!filled(u) || /\s/.test(u)) return false;
  try {
    const p = new URL(u);
    return p.protocol === 'https:' && !p.username && !p.password && p.hostname.includes('.');
  } catch (_) {
    return false;
  }
};


function validShops(shops: unknown): shops is PartShop[] {
  if (!Array.isArray(shops)) return false;
  const ids = new Set<string>();
  return shops.every(s => isRecord(s) && filled(s.id) && filled(s.name) && !ids.has(s.id) && (ids.add(s.id), true));
}

function validOrdering(ordering: unknown, shops: PartShop[] | undefined): boolean {
  if (!isRecord(ordering)) return false;
  const known = new Set((shops || []).map(s => s.id));
  return Object.values(ordering).every(e => {
    if (!isRecord(e)) return false;
    const v = e as PartOrdering;
    return (v.spec === undefined || filled(v.spec)) && (v.hint === undefined || filled(v.hint))
      && (v.shop === undefined || (filled(v.shop) && known.has(v.shop)))
      && (v.pack === undefined || (Number.isInteger(v.pack) && v.pack > 1))
      && (v.file === undefined || filled(v.file))
      && (v.fileLabel === undefined || (filled(v.fileLabel) && v.file !== undefined))
      && (v.url === undefined || (validOfferUrl(v.url) && filled(v.seller)))
      && (v.seller === undefined || v.url !== undefined)
      && (v.option === undefined || (filled(v.option) && v.url !== undefined));
  });
}

function validDonors(donors: unknown): donors is PartDonor[] {
  if (!Array.isArray(donors)) return false;
  const ids = new Set<unknown>();
  return donors.every(d => {
    if (!isRecord(d) || !filled(d.id) || ids.has(d.id) || !filled(d.label) || !validWhen(d.when) || !Array.isArray(d.parts)) return false;
    ids.add(d.id);
    const names = new Set<unknown>();
    return d.parts.every(p => isRecord(p) && filled(p.name) && !names.has(p.name) && typeof p.quantity === 'number' && Number.isSafeInteger(p.quantity) && p.quantity > 0 && validWhen(p.when) && (names.add(p.name), true));
  });
}

export function validPartNamesDocument(doc: unknown): doc is PartNamesDocument {
  if (!isRecord(doc)) return false;
  const v = doc as Partial<PartNamesDocument>;
  if (typeof v.version !== 'number' || !filledMap(v.names)) return false;
  if (v.libraryAliases !== undefined && (!isRecord(v.libraryAliases) || !Object.values(v.libraryAliases).every(names => Array.isArray(names) && names.every(filled)))) return false
  if (v.texts !== undefined && (!isRecord(v.texts) || !Object.values(v.texts).every(validPartText))) return false
  if (v.callouts !== undefined && !filledMap(v.callouts)) return false;
  if (v.kitSubassembly !== undefined && !validPattern(v.kitSubassembly)) return false;
  if ((v.supplyAxis !== undefined && !filled(v.supplyAxis)) || (v.platformAxis !== undefined && !filled(v.platformAxis))) return false;
  if ((v.categories !== undefined && !filledMap(v.categories)) || (v.groups !== undefined && !filledMap(v.groups))) return false;
  if (v.kits !== undefined && (!Array.isArray(v.kits) || !v.kits.every(k => !!k && typeof k.id === 'string' && isRecord(k.name) && (k.material === undefined || typeof k.material === 'string')
    && (k.contents === undefined || (isRecord(k.contents) && Object.values(k.contents).every(p => isRecord(p) && Object.values(p).every(c => typeof c === 'number' && Number.isInteger(c) && c > 0))))
    && (k.countBy === undefined || validPattern(k.countBy))))) return false;
  return (v.donors === undefined || validDonors(v.donors)) && (v.shops === undefined || validShops(v.shops)) && (v.ordering === undefined || validOrdering(v.ordering, v.shops));
}

export const setPartNames = (doc: unknown): void => { table = validPartNamesDocument(doc) ? doc : null; };
export const partNamesDocument = (): PartNamesDocument | null => table;
export const setLibraryPartNames = (doc: unknown): void => { library = validPartNamesDocument(doc) ? doc.names : null; };
function lookupKey(comp: string, source: PartNamesDocument | null): string {
  const exact = exactPartKey(comp)
  return source?.[bindings]?.byName.has(exact) ? exact : partNameKey(comp)
}
export const tablePartName = (comp: string, source: PartNamesDocument | null = table): string | null => partText(lookupKey(comp, source), source, 'name') || bundledPartName(comp, source)
export function bundledPartName(comp: string, source: PartNamesDocument | null = table): string | null {
  const key = lookupKey(comp, source)
  if (source?.[purchaseName] === key) return partValue(library ?? undefined, key) || partValue(source.names, key) || null
  return partValue(library ?? undefined, key, source?.[bindings]) || partValue(source?.names, key, source?.[bindings]) || null
}
function partText(key: string, source: PartNamesDocument | null, field: keyof PartText): string {
  const keys = field === 'name' && source?.[purchaseName] === key ? [key] : source?.[bindings]?.byName.get(key) ?? [key]
  for (const texts of [source?.[siteTexts], source?.texts]) {
    if (texts) for (const name of keys) {
      const value = Object.hasOwn(texts, name) && texts[name]?.[field]
      if (value) return value
    }
  }
  return ''
}
export const partDescription = (comp: string, source: PartNamesDocument | null = table): string => partText(lookupKey(comp, source), source, 'description')
export const hasLibraryBinding = (comp: string, source: PartNamesDocument | null = table): boolean =>
  !!source?.[bindings]?.byName.has(lookupKey(comp, source))

export function calloutPartName(comp: string, source: PartNamesDocument | null = table): string | null {
  const key = String(comp || '').trim()
  const bound = lookupKey(comp, source)
  if (source?.[bindings]?.byName.has(bound)) return partValue(source.callouts, bound, source[bindings]) || null
  return partValue(source?.callouts, key) || partValue(source?.callouts, bound) || null
}
export function partOrdering(comp: string, source: PartNamesDocument | null = table): PartOrdering | null {
  return partValue(source?.ordering, lookupKey(comp, source), source?.[bindings]) || null
}

export function withLibraryParts(doc: PartNamesDocument | null, parts: readonly LibraryOccurrence[]): PartNamesDocument | null {
  const keys = partKeys(parts)
  return keys.byName.size || keys.byId.size ? { ...(doc ?? { version: 1, names: {} }), [bindings]: keys } : doc
}

interface NamedItem {
  name?: string
  componentId?: string
  sizedPurchase?: boolean
}

export function itemKeys(doc: PartNamesDocument | null, item: NamedItem): string[] {
  const name = item.name || '', id = item.componentId
  if (!id?.startsWith('part:')) return [name]
  if (id.includes('@')) return item.sizedPurchase ? [name, id] : [id, name]
  const keys = doc?.[bindings]
  const saved = doc?.libraryAliases
  const aliases = (saved && Object.hasOwn(saved, id) ? saved[id] : undefined) ?? (keys ? partAliases(keys, id, name) : [name])
  return item.sizedPurchase ? [...new Set([name, id, ...aliases])] : [id, ...aliases]
}

export function namesForItem(doc: PartNamesDocument | null, item: NamedItem): PartNamesDocument | null {
  const id = item.componentId, name = partNameKey(item.name || '')
  const keys = doc?.[bindings]
  if (!id?.startsWith('part:')) {
    if (!doc || !keys) return doc
    const { [bindings]: _bindings, ...plain } = doc
    return plain
  }
  if (!name) return doc
  if (!item.sizedPurchase && keys?.byName.get(name)?.[0] === id) return doc
  const scope = keys ?? partKeys([])
  const byName = new Map([[name, itemKeys(doc, { ...item, name })]])
  return { ...(doc ?? { version: 1, names: {} }), [bindings]: { ...scope, byName }, ...(item.sizedPurchase ? { [purchaseName]: name } : {}) }
}

export const partShops = (source: PartNamesDocument | null = table): PartShop[] => source?.shops || [];
export const shopDisplayName = (id: string, source: PartNamesDocument | null = table): string => partShops(source).find(s => s.id === id)?.name || String(id || '');
export const categoryDisplayName = (category: string, source: PartNamesDocument | null = table): string => source?.categories?.[String(category || '')] || String(category || '');

export function orderHint(ordering: PartOrdering | null | undefined, quantity: number | null | undefined): string {
  if (!ordering) return '';
  const count = Number(quantity);
  const packs = ordering.pack && Number.isFinite(count) && count > 0 ? Math.ceil(count / ordering.pack) : 0;
  return [packs ? `Order ${packs} pack${packs === 1 ? '' : 's'} of ${ordering.pack}` : '', ordering.hint || ''].filter(Boolean).join('. ');
}

const GLUE = /^(?:select|for|example|and|one|configuration)$/i, SIZE = /^\(?\D?\d+(?:[.,]\d+)?(?:[x\u00d7]\D?\d+(?:[.,]\d+)?)*(?:mm|cm|m|v|w|a|g|kg|nm|t)?\)?$/i;
const spaced = (text: string): string => ' ' + text.toLowerCase().replace(/[^a-z0-9]+/g, ' ').replace(/\d(?=[a-z])|[a-z](?=\d)/g, '$& ').trim() + ' ';
const wordsOf = (text: string): string[] => text.replace(/(\d)\s+(?=(?:mm|cm|m|v|w|a|g|kg|nm|t)\b)/gi, '$1').split(/\s+/).filter(word => /[a-z0-9]/i.test(word));
const said = (text: string, before: string): boolean => wordsOf(text).every(word => GLUE.test(word) || before.includes(spaced(word)));
const sentences = (text: string): string[] => text.split(/(?<=\.)\s+/).filter(Boolean);
export function orderingWords(name: string, ordering: PartOrdering | null, quantity?: number | null, description = ''): { says: string; order: string } {
  const { spec = '', option = '' } = ordering ?? {}, title = spaced(name), shop = spaced(option), moved: string[] = [];
  const isOrderCode = (word: string): boolean => word.length > 3 && /\d/.test(word) && /[a-z]/i.test(word) && !SIZE.test(word) && shop.includes(spaced(word)) && !title.includes(spaced(word));
  const says = sentences(spec).flatMap(sentence => {
    const clauses = sentence.replace(/\.$/, '').split(/,\s+(?![^(]*\))/), kept = clauses.filter(clause => {
      if (said(clause, title)) return false;
      if (!wordsOf(clause).some(isOrderCode)) return true;
      if (!said(clause, title + shop)) moved.push(clause);
      return false;
    }), text = kept.join(', ');
    return text ? [(kept[0] === clauses[0] ? text : text.charAt(0).toUpperCase() + text.slice(1)) + (sentence.endsWith('.') ? '.' : '')] : [];
  }).join(' ');
  const hint = sentences(orderHint(ordering, quantity)).filter(sentence => !option || / or /.test(option) || !said(sentence, title + shop)).join(' ');
  return { says: description || says, order: [option && 'Option: ' + option, ...moved, hint].filter(Boolean).join(' \u00b7 ') };
}

async function readNames(path: string): Promise<PartNamesDocument | null> {
  if (bundleLacksData(path)) return null;
  try {
    const r = await fetchData(path);
    const doc: unknown = r.ok ? await r.json() : null;
    if (validPartNamesDocument(doc)) return doc;
  } catch (_) {}
  return null;
}

export async function loadPartNames(base: string, present = true, parts: readonly LibraryOccurrence[] = []): Promise<void> {
  table = null;
  const [own, shared] = await Promise.all([readPartNames(base, present), readNames(LIBRARY_PART_NAMES)]);
  table = withLibraryParts(own, parts)
  setLibraryPartNames(shared);
}

export async function readPartNames(base: string, present = true): Promise<PartNamesDocument | null> {
  if (!base || !present) return null;
  const folder = String(base).replace(/\/?$/, '/'), [doc, texts] = await Promise.all([readNames(folder + 'part_names.json'), readPartTexts(folder.split('/').at(-2) || '')]);
  if (!doc || !texts) return doc
  return { ...doc, [siteTexts]: texts }
}

const validPartText = (v: unknown): v is PartText => isRecord(v) && [v.name, v.description].every(words => words === undefined || filled(words));
const TEXTS_WAIT_MS = 4000;
async function readPartTexts(project: string): Promise<PartTexts | null> {
  const path = globalThis.document?.documentElement?.dataset?.builderTexts;
  if (!path) return null;
  try {
    const r = await fetch(path, { cache: 'no-store', signal: AbortSignal.timeout(TEXTS_WAIT_MS) }), doc: unknown = r.ok ? await r.json() : null;
    const own = isRecord(doc) && doc.version === 1 && isRecord(doc.projects) && Object.hasOwn(doc.projects, project) ? doc.projects[project] : null;
    return isRecord(own) ? Object.fromEntries(Object.entries(own).filter((entry): entry is [string, PartText] => validPartText(entry[1]))) : null;
  } catch (_) { return null; }
}
