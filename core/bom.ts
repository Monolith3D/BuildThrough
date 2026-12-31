import { GUIDE_STATE } from './state-guide.js';
import { ST } from './state.js';
import { CONFIGURATION_STATE } from './state-configuration.js';
import { BUILDER_DOCS_STATE } from './state-builder-docs.js';
import { MATRIX_STATE } from './state-matrix.js';
import { MODEL_STATE } from './state-model.js';
import { PROJECT_STATE } from './state-project.js';
import { at } from './checked.js';
import { occurrenceRegistryKey } from './util.js';
import { matrixTabs, type BuildConfig } from './build-lanes.js';
import { checkArrayItems, checkOptionalStrings, checkRecordEntries, childPath, isRecord, problemAt, requireArray, requireBoolean, requireEnum, requireFiniteNumber, requireNumberTuple, requireRecord, requireString, requireStringArray, requireStringMap } from './doc-check.js';
import { selectorBuildParts, type BuildPart } from './project-selector.js';
import { alignmentOf, chosenParts, currentBuild, guideOf, leftOut, partnerOf, type Build, type BuildProject } from './build-projects.js';
import { standsOf } from './build-scene.js';
import { matches } from './pairs.js';
import { generatorBomLines, generatorCutFiles, supplyQuantity, type SupplyAnswer } from './project-plugins.js';
import { plateDxf, type PlateOutline } from './profile-sweep.js';
import type { PartDetails } from './part-details.js';
import { bundledPartName, categoryDisplayName, orderHint, partDescription, partNameKey, partNamesDocument, partOrdering, partShops, shopDisplayName, tablePartName, type PartNamesDocument, type PartOrdering } from './part-names.js';

const BOM_CAT_ORDER = ['Parts', 'Hardware', 'Motion', 'Files'];
const ANY_BUILD = '*';
export const REUSED_CATEGORY = 'reused';
export const BOM_ROW_KINDS: readonly BomRowKind[] = ['part', 'assembly'];
export const SUPPLY_QUANTITY_UNAVAILABLE = 'Quantity unavailable for this build.';
export const MANIFEST_DOCUMENT_LABEL = 'Project manifest', BOM_DOCUMENT_LABEL = 'Bill of materials';

export interface ExternalLink { title: string; url: string; label?: string }
export interface ExternalLinkInput { title?: string; url?: string; label?: string }
export interface BomUse { project: string; label: string; quantity: number | undefined; from: string; inKit?: boolean }
export type BomRowKind = 'part' | 'assembly';
const selectedSize = Symbol('selected size');
export interface BomItem {
  [selectedSize]?: { tick: string } | { stl: string; tick: string | undefined };
  category?: string;
  name?: string;
  componentId?: string;
  geomId?: string;
  description?: string;
  note?: string;
  quantity?: number;
  url?: string;
  fileLabel?: string;
  external_links?: ExternalLinkInput[];
  items?: BomItem[];
  unit?: string;
  categories?: Record<string, string>;
  kind?: BomRowKind;
  mergedFrom?: string[];
  project?: string;
  section?: string;
  selectors?: string[];
  kit?: { id: string; items: BomItem[] };
  perKit?: number;
  donor?: string;
  cadNames?: string[];
  orderingFiles?: ExternalLinkInput[];
  fileFolder?: string;
  cutOutline?: PlateOutline;
  preview?: readonly string[];
  uses?: BomUse[];
  sources?: BomItem[];
}
export interface ManifestPart extends BomItem {
  occId?: string;
  rel?: string[];
  comp?: string;
  path?: string;
  sec?: string;
  fgroup?: string;
  cfg?: BuildConfig;
  ungrouped?: boolean;
  c?: number[];
  m?: number[]
}
export interface ManifestEntry {
  parts?: ManifestPart[];
  variant?: string;
  doc?: string;
  objects?: Record<string, string>
}
export type ManifestDocument = Record<string, ManifestEntry>;
export interface BomOccurrenceRef { item: string; unit?: string }
export interface BomCategoryRules { default?: string; order?: string[]; rules?: unknown[] }
export interface BomSupply {
  name?: string;
  category?: string;
  unit?: string;
  quantity?: number;
  quantityFrom?: string;
  note?: string
}
export interface BomSizeLaw { mm: number | string; per?: Record<string, number> }
export interface BomReleasedPrintType { label: string; folder: string; released: { mm: number; file: string }[] }
export interface BomPrints {
  root: string;
  files: Record<string, string>;
  types: Record<string, BomReleasedPrintType>;
  occurrences: Record<string, BomSizeLaw & { type: string }>
}
export interface BomSizedRules {
  at: Record<string, number>;
  bought?: Record<string, BomSizeLaw & { name: string; descriptionFrom?: string }>;
  counts?: Record<string, string>;
  lengths?: Record<string, BomSizeLaw & { supply: string }>;
  sheets?: Record<string, { thicknessMm: number; cut: [BomSizeLaw, BomSizeLaw]; outline?: { cornerRadiusMm: number } }>;
  cuts?: Record<string, BomSizeLaw>;
  supplies?: Record<string, { roundUpM?: number }>;
  prints?: BomPrints;
}
export interface BomOccurrenceView { ids: Iterable<string>; itemOf: (id: string) => string | undefined }
export interface BomDocumentRules {
  version?: number;
  ignoreComponents?: string[];
  aliases?: Record<string, string>;
  categories?: BomCategoryRules;
  supplies?: BomSupply[];
  purchasedComponents?: string[];
  ignoreContainers?: string[];
  separateParts?: Array<{ container: string; component: string; name: string }>;
  sized?: BomSizedRules;
}
export interface BomDocument {
  schemaVersion?: number;
  data?: BomItem[];
  occurrences?: Record<string, BomOccurrenceRef>;
  rules?: BomDocumentRules
}
export interface BomOccurrenceItem { item: string; unit: string; joined: boolean; row: BomItem }
export interface BomMember {
  project: string;
  partNames?: PartNamesDocument | null;
  source: BomDocument | null;
  manifest: ManifestDocument | null;
  occurrences: Iterable<string>;
  geometryMeta: GeometryMetadata;
  material: string;
  leftOut?: ReadonlySet<string>;
  size?: Readonly<Record<string, number>> | null;
  sets?: number;
  supply?: (name: string) => SupplyAnswer;
  optional?: boolean
}
export interface GeneratedPackageFile { folder: string; name: string; text: string }
export interface BomSection { label: string; categories: Array<[string, BomItem[]]> }
type GeometryMetadata = NonNullable<PartDetails['geometryMeta']>;
interface BomOccurrenceResult {
  applied: boolean;
  reason?: string;
  matchedOccurrences: number;
  rows: BomItem[]
}

const stripOcc = (v: unknown) => String(v || '').replace(/^occ\|/, '');
const stripOccTrim = (v: unknown) => stripOcc(v).trim();
const round3 = (n: number) => Math.round(n * 1000) / 1000;
const bomRulesOf = (source: BomDocument | null | undefined): BomDocumentRules | null => source?.rules ?? null;
const addCount = (map: Map<string, number>, key: string, delta: number) => { map.set(key, (map.get(key) || 0) + delta); };
const addToSetMap = (map: Map<string, Set<string>>, key: string, value: string) => {
  let set = map.get(key);
  if (!set) map.set(key, set = new Set());
  set.add(value);
};
const bomSource = (): BomDocument | null => BUILDER_DOCS_STATE._deliv?.bom || null;
const bomOccurrences = (source: BomDocument | null | undefined): Record<string, BomOccurrenceRef> | null => {
  const occ = source?.occurrences;
  return occ && typeof occ === 'object' && !Array.isArray(occ) ? occ : null;
};

export function prettyBomName(value: unknown) {
  const text = String(value || '').replace(/^_+/, '').replace(/_/g, ' ').trim();
  return text ? text.charAt(0).toUpperCase() + text.slice(1) : '';
}
export const bomSourceRows = (source: BomDocument | null | undefined): BomItem[] => Array.isArray(source?.data) ? source.data : [];
export function bomCategoryFor(item: BomItem | null | undefined, material: string): string | undefined {
  const categories = item?.categories;
  if (!categories || typeof categories !== 'object') return item?.category || undefined;
  const key = String(material || '').trim();
  return (key && categories[key]) || categories[ANY_BUILD] || item.category || undefined;
}
export function bomCategoryOrder(source: BomDocument | null | undefined = bomSource()): string[] {
  const order = bomRulesOf(source)?.categories?.order;
  return Array.isArray(order) && order.length ? order.map(String) : BOM_CAT_ORDER;
}
export const bomIdentity = (item: BomItem | null | undefined) => String(item?.componentId || item?.geomId || item?.name || '').trim().toLowerCase();

const bomTemplateCache = new WeakMap<BomItem[], Map<string, BomItem>>();
function bomTemplates(rows: BomItem[]): Map<string, BomItem> {
  let templates = bomTemplateCache.get(rows);
  if (!templates) {
    templates = new Map();
    for (const row of rows) {
      const key = bomIdentity(row);
      if (key && !templates.has(key)) templates.set(key, row);
    }
    bomTemplateCache.set(rows, templates);
  }
  return templates;
}

const unitOf = (ref: BomOccurrenceRef, id: string): string => JSON.stringify([bomIdentity({ componentId: ref.item }), String(ref.unit || id)]);
const joinedUnitsCache = new WeakMap<object, Set<string>>();
function joinedUnits(occurrences: Record<string, BomOccurrenceRef>): Set<string> {
  let units = joinedUnitsCache.get(occurrences);
  if (!units) joinedUnitsCache.set(occurrences, units = new Set(Object.entries(occurrences).flatMap(([id, ref]) => isRecord(ref) && ref.unit && ref.unit !== id ? [unitOf(ref, id)] : [])));
  return units;
}
export function bomItemInSource(occId: string, source: BomDocument | null | undefined): BomOccurrenceItem | null {
  const occurrences = bomOccurrences(source);
  if (!occurrences) return null;
  const id = stripOccTrim(occId), ref = id ? occurrences[id] : undefined;
  if (!ref || typeof ref !== 'object') return null;
  const item = bomIdentity({ componentId: ref.item });
  const row = item ? bomTemplates(bomSourceRows(source)).get(item) : undefined;
  const unit = unitOf(ref, id);
  return row ? { item, unit, joined: joinedUnits(occurrences).has(unit), row } : null;
}
export const boughtUnit = (key: string, occId: string | null | undefined, source: BomDocument | null | undefined = bomSource()): string | null =>
  occId && bomOccurrences(source) ? bomItemInSource(occId, source)?.unit ?? null : key;
export const bomLists = (occId: string, source: BomDocument | null | undefined = bomSource()): boolean => {
  const known = bomOccurrences(source);
  return !known || Object.hasOwn(known, stripOccTrim(occId));
};
export function bomItemForOccurrence(occId: string): BomOccurrenceItem | null { return bomItemInSource(occId, bomSource()); }
export const boughtNameAtSize = ({ item }: BomOccurrenceItem): string => bomRulesOf(bomSource())?.sized?.bought ? itemDisplayName('', listOf(currentBuild()).bought.get(item) ?? '') : '';

export const manifestParts = (manifest: ManifestDocument | null | undefined = MODEL_STATE.MANIFEST): ManifestPart[] =>
  Object.values(manifest && typeof manifest === 'object' ? manifest : {})
    .flatMap(entry => Array.isArray(entry?.parts) ? entry.parts : []).filter(part => part && typeof part === 'object');

function normalizeExternalLinks(links: ExternalLinkInput[] | null | undefined): ExternalLink[] {
  const seen = new Set<string>();
  return (Array.isArray(links) ? links : []).map(l => ({ title: String(l?.title || l?.label || 'Source').trim() || 'Source', url: String(l?.url || '').trim() }))
    .filter(l => !!l.url && !seen.has(l.url) && (seen.add(l.url), true));
}
function orderingFileLinks(item: BomItem | null | undefined, source: PartNamesDocument | null = partNamesDocument()): ExternalLinkInput[] {
  if (!item || item.kit) return [];
  if (item.orderingFiles) return item.orderingFiles;
  const linksOf = (names: readonly string[]) => names.flatMap(n => {
    const o = partOrdering(n, source);
    return o?.file ? [{ title: o.fileLabel || 'File', url: o.file }] : [];
  });
  const selected = linksOf(item.cadNames || []);
  return selected.length ? selected : linksOf([String(item.name || '')]);
}
export const bomItemLinks = (item: BomItem | null | undefined) => normalizeExternalLinks([
  ...(item?.url ? [{ title: item.fileLabel || 'File', url: item.url }] : []),
  ...(Array.isArray(item?.external_links) ? item.external_links : []),
  ...orderingFileLinks(item)
]);
export function isDownloadableFileUrl(value: unknown) {
  const text = String(value || '').trim();
  if (!text) return false;
  try {
    const url = new URL(text, 'https://builder.invalid/');
    const host = url.hostname.toLowerCase();
    const path = decodeURIComponent(url.pathname);
    return host === 'raw.githubusercontent.com' || (host === 'github.com' && /\/(?:blob|raw|releases\/download)\//i.test(path))
      || /\.(?:3mf|csv|dxf|dwg|f3d|gcode|iges|igs|json|pdf|step|stp|stl|txt|zip)$/i.test(path);
  } catch (_) { return false; }
}
function enrichBomRow(row: BomItem, geometryMeta: GeometryMetadata = {}): BomItem {
  const meta = geometryMeta && typeof geometryMeta === 'object' ? geometryMeta[row.geomId || row.componentId || ''] || {} : {};
  const externalLinks = normalizeExternalLinks([...(Array.isArray(row?.external_links) ? row.external_links : []), ...(Array.isArray(meta.links) ? meta.links : [])]);
  return { ...row, ...(!row.description && meta.description ? { description: String(meta.description) } : {}), ...(!row.note && meta.note ? { note: String(meta.note) } : {}), ...(externalLinks.length ? { external_links: externalLinks } : {}) };
}

const occurrenceNameCache = new WeakMap<object, Map<string, string>>();
function occurrenceNames(manifest: ManifestDocument | null | undefined): Map<string, string> {
  if (!manifest || typeof manifest !== 'object') return new Map();
  let names = occurrenceNameCache.get(manifest);
  if (!names) {
    names = new Map();
    for (const part of manifestParts(manifest)) {
      const id = String(part.occId || '').trim();
      const comp = String(part.comp || '').replace(/:\d+$/, '').trim();
      if (id && comp) names.set(id, comp);
    }
    occurrenceNameCache.set(manifest, names);
  }
  return names;
}

export function bomRowsForOccurrences(source: BomDocument | null | undefined, manifest: ManifestDocument | null | undefined, occurrenceIds: Iterable<string> | null | undefined, geometryMeta: GeometryMetadata = {}, material = ''): BomOccurrenceResult {
  const fail = (reason: string, matchedOccurrences = 0): BomOccurrenceResult => ({ applied: false, reason, matchedOccurrences, rows: [] });
  const selected = new Set([...(occurrenceIds || [])].map(stripOccTrim).filter(Boolean));
  if (!selected.size) return fail('decision-tree-occurrences-missing');
  const sourceRows = bomSourceRows(source);
  if (!sourceRows.length) return fail('bom-source-empty');
  if (!sourceRows.some(row => row && (row.componentId || row.geomId))) return fail('bom-native-identity-missing');
  const counts = new Map<string, number>();
  const cadNames = new Map<string, Set<string>>();
  const occurrences = bomOccurrences(source);
  let matchedOccurrences = 0;
  if (occurrences) {
    const units = new Map<string, Set<string>>(), names = occurrenceNames(manifest);
    for (const id of selected) {
      const ref = occurrences[id];
      if (!ref || typeof ref !== 'object') continue;
      const key = bomIdentity({ componentId: ref.item });
      if (!key) continue;
      matchedOccurrences++;
      addToSetMap(units, key, unitOf(ref, id));
      const name = names.get(id);
      if (name) addToSetMap(cadNames, key, name);
    }
    units.forEach((set, key) => counts.set(key, set.size));
  } else {
    for (const part of manifestParts(manifest)) {
      if (!selected.has(String(part.occId || '').trim())) continue;
      matchedOccurrences++;
      const key = bomIdentity(part);
      if (key) addCount(counts, key, 1);
    }
  }
  if (!matchedOccurrences) return fail('manifest-occurrence-mismatch');
  const templates = bomTemplates(sourceRows);
  const configured = [...counts.entries()].flatMap(([key, quantity]) => {
    const row = templates.get(key);
    if (!row) return [];
    const category = bomCategoryFor(row, material);
    const named = [...(cadNames.get(key) || [])].sort();
    const others = named.some(name => partNameKey(name) !== partNameKey(String(row.name || ''))) ? { cadNames: named } : {};
    return [{ ...enrichBomRow(row, geometryMeta), quantity, ...(category ? { category } : {}), ...others }];
  });
  return configured.length ? { applied: true, matchedOccurrences, rows: configured } : fail('bom-identity-mismatch', matchedOccurrences);
}

const BOM_ISSUE_MESSAGES: Record<string, string> = {
  'decision-tree-occurrences-missing': 'The selected decision-tree rows do not contain imported part occurrences.',
  'bom-source-empty': 'The imported project has no generated BOM source.',
  'bom-native-identity-missing': 'The generated BOM is missing stable component or geometry IDs.',
  'manifest-occurrence-mismatch': 'The selected decision-tree occurrences do not match the imported assembly manifest.',
  'bom-identity-mismatch': 'The selected manifest parts do not match the generated BOM identities.'
};
export const bomNativeIssue = () => ST._bomNativeIssue || null;

type SizeTerm = (value: (axis: string) => number) => number;
const SIZE_TOKEN = /\s*(\d+(?:\.\d*)?|\.\d+|[A-Za-z_]\w*|[-+*/()])\s*/y;
const SIZE_OPS: Readonly<Record<string, (a: number, b: number) => number>> = { '+': (a, b) => a + b, '-': (a, b) => a - b, '*': (a, b) => a * b, '/': (a, b) => a / b };
export function sizeExpression(text: string, axes: readonly string[]): SizeTerm | string {
  const tokens: string[] = [];
  for (let at = 0; at < text.length || !tokens.length;) {
    SIZE_TOKEN.lastIndex = at;
    const found = SIZE_TOKEN.exec(text);
    if (!found) return `cannot read "${text.slice(at)}"`;
    tokens.push(found[1] as string);
    at = SIZE_TOKEN.lastIndex;
  }
  const code: (number | string)[] = [];
  let k = 0, depth = 0;
  const atom = (): void => {
    const token = tokens[k++];
    if (++depth > 100) throw new Error('nests brackets or signs more than 100 deep');
    if (token === '(') {
      chain(product, '+-');
      if (tokens[k++] !== ')') throw new Error('misses a closing bracket');
    } else if (token === '-') {
      atom();
      code.push('neg');
    } else if (token !== undefined && /^[\d.]/.test(token)) code.push(Number(token));
    else if (token !== undefined && axes.includes(token)) code.push('@' + token);
    else throw new Error(token === undefined ? 'ends early' : `names ${token}, which is not a size axis (${axes.join(', ')})`);
    depth--;
  };
  const product = (): void => chain(atom, '*/');
  const chain = (next: () => void, ops: string): void => {
    next();
    while (tokens[k] !== undefined && ops.includes(tokens[k] as string)) {
      const op = tokens[k++] as string;
      next();
      code.push(op);
    }
  };
  try {
    chain(product, '+-');
    if (k !== tokens.length) return `cannot read "${tokens.slice(k).join(' ')}"`;
  } catch (error) {
    return (error as Error).message;
  }
  return value => {
    const stack: number[] = [];
    for (const step of code) {
      if (typeof step === 'number') stack.push(step);
      else if (step === 'neg') stack.push(-(stack.pop() as number));
      else if (step.startsWith('@')) stack.push(value(step.slice(1)));
      else {
        const b = stack.pop() as number, a = stack.pop() as number;
        stack.push((SIZE_OPS[step] as (a: number, b: number) => number)(a, b));
      }
    }
    return stack[0] as number;
  };
}
export function sizeLawMm(law: BomSizeLaw, at: Record<string, number>, size: Readonly<Record<string, unknown>> | null | undefined): number {
  const valueOf = (dim: string) => {
    const value = size?.[dim];
    return typeof value === 'number' && Number.isFinite(value) ? value : at[dim];
  };
  if (typeof law.mm === 'string') {
    const term = sizeExpression(law.mm, Object.keys(at));
    return typeof term === 'string' ? NaN : term(dim => valueOf(dim) as number);
  }
  let mm = law.mm;
  for (const [dim, per] of Object.entries(law.per || {})) {
    const value = valueOf(dim);
    if (typeof value === 'number' && typeof at[dim] === 'number') mm += per * (value - at[dim]);
  }
  return mm;
}
interface SizedLinks { prints: Map<string, string>; supplies: Map<string, string>; bought: Map<string, string> }
interface PrintGroup { line: BomItem; ids: string[] }
function printedStraights(prints: BomPrints, at: Record<string, number>, size: Readonly<Record<string, unknown>> | null | undefined, view: BomOccurrenceView): Map<string, PrintGroup[]> {
  const groups = new Map<string, Map<string, { type: string; mm: number; ids: string[] }>>();
  for (const raw of view.ids) {
    const id = stripOcc(raw);
    const law = prints.occurrences[id];
    const item = view.itemOf(id);
    if (!law || !item || !prints.types[law.type]) continue;
    const mm = round3(sizeLawMm(law, at, size)), key = law.type + '|' + String(mm);
    let byItem = groups.get(item);
    if (!byItem) {
      byItem = new Map();
      groups.set(item, byItem);
    }
    let group = byItem.get(key);
    if (!group) byItem.set(key, group = { type: law.type, mm, ids: [] });
    group.ids.push(id);
  }
  const out = new Map<string, PrintGroup[]>();
  groups.forEach((byItem, item) => out.set(item, [...byItem.values()].sort((a, b) => a.mm - b.mm).map(({ type, mm, ids }) => {
    const kind = prints.types[type] as BomReleasedPrintType;
    const text = String(mm);
    const released = kind.released.find(e => Math.abs(e.mm - mm) < 0.01);
    const line: BomItem = { name: `${kind.label} ${text} mm`, quantity: ids.length, preview: ids.map(occurrenceRegistryKey), fileLabel: 'STL', fileFolder: kind.folder };
    return { ids, line: released ? { ...line, url: prints.root + released.file, description: `Printed to ${text} mm: ${released.file.split('/').pop()}.` } : { ...line, note: `No released STL matches ${text} mm.` } };
  })));
  return out;
}

export function packageFileLeaf(url: string): string {
  try {
    const leaf = decodeURIComponent(new URL(String(url || ''), 'https://builder.invalid/').pathname.split('/').pop() || 'file');
    return leaf.replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_') || 'file';
  } catch (_) { return 'file'; }
}
function withPrintCount(row: BomItem, line: BomItem, split = false): BomItem {
  const count = Number(row.quantity), suffix = '_x' + count;
  if (!Number.isInteger(count) || count < 1 || !row.name?.toLowerCase().endsWith(suffix)
      || !line.url || !packageFileLeaf(line.url).toLowerCase().endsWith(suffix + '.stl')) return line;
  const print = { ...line, [selectedSize]: { stl: line.url, tick: line.description } };
  if (split) delete print.description;
  return print;
}

const validCut = (mm: number) => mm >= 1 && mm <= 1e6;
export const NO_CUT_SIZE = 'Its size rule gives no cut length from 1 to 1,000,000 mm for this build.';
export function sizedBomRows(rows: BomItem[], sized: BomSizedRules | null | undefined, size: Readonly<Record<string, unknown>> | null | undefined, view?: BomOccurrenceView, links?: SizedLinks, answer: (name: string) => SupplyAnswer = () => ({})): { rows: BomItem[]; lengths: Map<string, number> } {
  const lengths = new Map<string, number>();
  if (!sized) return { rows, lengths };
  const out: BomItem[] = [], rowOf = new Map<string, string>();
  for (const row of rows) if (row.componentId) for (const id of [row.componentId, ...(row.mergedFrom || [])]) if (id) rowOf.set(id, row.componentId);
  const itemOf = (id: string) => {
    const item = view?.itemOf(id);
    return item ? rowOf.get(item) || item : undefined;
  };
  const straights = sized.prints && view ? printedStraights(sized.prints, sized.at, size, { ids: [...view.ids], itemOf }) : null;
  for (const row of rows) {
    const name = String(row.name || '');
    let item = row;
    const count = sized.counts?.[name];
    if (count) {
      const each = answer(count), qty = each.unavailable ? undefined : each.quantity;
      if (qty !== undefined && Number.isFinite(qty) && qty > 0) {
        item = { ...item, quantity: round3(qty), ...(each.description ? { description: each.description } : {}) };
      } else {
        const { quantity: _q, ...rest } = item;
        out.push({ ...rest, note: each.unavailable || SUPPLY_QUANTITY_UNAVAILABLE });
        continue;
      }
    }
    const made = straights?.get(String(item.componentId || ''));
    if (made) {
      out.push(...made.map(({ line, ids }) => {
        const { mergedFrom: _m, cadNames: _c, ...rest } = item;
        const own = `${String(item.componentId || '')}@${String(line.name || line.url || '')}`;
        if (links) for (const id of ids) links.prints.set(id, bomIdentity({ componentId: own }));
        return withPrintCount(item, { ...rest, ...line, componentId: own, geomId: own }, made.length > 1);
      }));
      continue;
    }
    const file = sized.prints?.files[name];
    if (sized.prints && file) {
      const url = sized.prints.root + file;
      out.push(withPrintCount(item, { ...item, url, fileLabel: 'STL' }));
      continue;
    }
    const bought = sized.bought?.[name];
    if (bought) {
      const mm = sizeLawMm(bought, sized.at, size), refMm = sizeLawMm(bought, sized.at, sized.at);
      if (!validCut(mm)) {
        out.push({ ...item, note: NO_CUT_SIZE });
        continue;
      }
      const length = String(round3(mm));
      const { cadNames: _c, ...rest } = item;
      const changed = !validCut(refMm) || Math.abs(mm - refMm) >= 0.01;
      rest.name = bought.name.replace(/\{mm\}/g, length);
      if (changed) {
        delete rest.mergedFrom;
        if (item.componentId) rest.componentId = rest.geomId = `${item.componentId}@${length}`;
      }
      const described = bought.descriptionFrom ? answer(bought.descriptionFrom).description : undefined;
      if (described) rest.description = described;
      links?.supplies.set(bomIdentity(item), bomIdentity(rest));
      for (const componentId of [bomIdentity(item), ...(item.mergedFrom ?? [])]) links?.bought.set(bomIdentity({ componentId }), rest.name);
      out.push(rest);
      continue;
    }
    const strip = sized.lengths?.[name];
    if (strip) {
      links?.supplies.set(bomIdentity(item), bomIdentity({ name: strip.supply }));
      addCount(lengths, strip.supply, (Number(item.quantity) || 0) * sizeLawMm(strip, sized.at, size));
      continue;
    }
    const sheet = sized.sheets?.[name];
    if (sheet) {
      const [a = NaN, b = NaN] = sheet.cut.map(law => sizeLawMm(law, sized.at, size));
      if (!validCut(a) || !validCut(b)) out.push({ ...item, note: NO_CUT_SIZE });
      else {
        const description = `${sheet.thicknessMm} mm sheet, cut to ${round3(a)} × ${round3(b)} mm (width × height)`;
        const tick = `${sheet.thicknessMm} mm sheet, cut to ${Math.round(Math.max(a, b))} × ${Math.round(Math.min(a, b))} mm`;
        const cut = sheet.outline ? { cutOutline: { widthMm: a, heightMm: b, cornerRadiusMm: sheet.outline.cornerRadiusMm, holeDiaMm: 0, holes: [] } } : {};
        out.push({ ...item, ...cut, description, [selectedSize]: { tick } });
      }
      continue;
    }
    const cut = sized.cuts?.[name], mm = cut ? sizeLawMm(cut, sized.at, size) : NaN;
    if (cut) {
      out.push(validCut(mm) ? { ...item, description: `Cut to ${String(round3(mm))} mm` } : { ...item, note: NO_CUT_SIZE });
      continue;
    }
    out.push(item);
  }
  return { rows: out, lengths };
}

function sizedSupply(name: string, measured: ReadonlyMap<string, number>, sized: BomSizedRules | null): SupplyAnswer {
  const mm = measured.get(name) || 0;
  if (!(mm > 0)) return {};
  const step = sized?.supplies?.[name]?.roundUpM || 0.1;
  return { quantity: round3(Math.ceil(mm / 1000 / step - 1e-9) * step) };
}

export function supplyRows(source: BomDocument | null | undefined, leftOut: ReadonlySet<string> = new Set(), measured: ReadonlyMap<string, number> = new Map(), sets = 1, answer: (name: string) => SupplyAnswer = () => ({})): BomItem[] {
  const rules = bomRulesOf(source);
  const supplies = rules?.supplies;
  const sized = rules?.sized || null;
  if (!Array.isArray(supplies)) return [];
  return supplies.filter(s => s?.name && s.category && !leftOut.has('supply|' + s.name)).map(supply => {
    const from = supply.quantity === undefined ? supply.quantityFrom : undefined, measuredLength = from === 'sizedLength';
    const each = supply.quantity !== undefined ? { quantity: supply.quantity } : measuredLength ? sizedSupply(String(supply.name), measured, sized) : from ? answer(from) : {};
    const quantity = round3((each.quantity ?? 0) * (measuredLength ? 1 : sets));
    const row: BomItem = { category: String(supply.category), name: String(supply.name), ...(each.description ? { description: each.description } : {}), ...(each.preview ? { preview: each.preview } : {}) };
    if (quantity > 0) {
      row.quantity = quantity;
      if (supply.unit) row.unit = String(supply.unit);
      return row;
    }
    row.note = [each.unavailable, supply.note ? String(supply.note) : ''].filter(Boolean).join(' ') || SUPPLY_QUANTITY_UNAVAILABLE;
    return row;
  });
}

export const listedProjects = (build: Build): BuildProject[] => { const { refused } = standsOf(build); return build.projects.filter(({ id }) => !refused.has(id)); };
function memberOf(build: Build, project: BuildProject): BomMember {
  const { id, role, partNames, config } = project, stand = alignmentOf(build, id);
  const sets = stand && !standsOf(build).refused.has(stand.partner.id) && stand.align.points?.filter(point => matches(point.when, build.choices)).length;
  return {
    project: role === 'guide' ? '' : id, partNames, source: project.bom, manifest: project.manifest, occurrences: chosenParts(build, project),
    geometryMeta: project.partDetails.geometryMeta ?? {}, material: partNames?.supplyAxis ? config[partNames.supplyAxis] ?? '' : '', leftOut: leftOut(build, project), size: build.size, sets: sets || 1, supply: name => supplyQuantity(name, { build, project }), optional: build.projects.length > 1,
  };
}
export const openBomMember = (build: Build = currentBuild()): BomMember => memberOf(build, guideOf(build));
export function partnerBomMember(id: string): { member: BomMember; build: Build; project: BuildProject } | null {
  const build = currentBuild(), project = build.projects.find(own => own.id === id && own.role !== 'guide');
  return project ? { member: memberOf(build, project), build, project } : null;
}

const sizedLinks = (): SizedLinks => ({ prints: new Map(), supplies: new Map(), bought: new Map() });
export function memberBomRows(member: BomMember, links?: SizedLinks): BomItem[] {
  const nothingListed = member.optional && ![...member.occurrences].length;
  const configured: BomOccurrenceResult = nothingListed ? { applied: true, matchedOccurrences: 0, rows: [] } : bomRowsForOccurrences(member.source, member.manifest, member.occurrences, member.geometryMeta, member.material);
  if (!member.project) ST._bomNativeIssue = configured.applied ? null : { code: configured.reason, message: BOM_ISSUE_MESSAGES[configured.reason || ''] || 'The configured BOM could not be generated from imported project data.' };
  if (!configured.applied) return [];
  const occurrenceMap = bomOccurrences(member.source);
  const view: BomOccurrenceView = { ids: member.occurrences, itemOf: id => occurrenceMap?.[id]?.item };
  const sized = sizedBomRows(configured.rows, bomRulesOf(member.source)?.sized, member.size, view, links, member.supply);
  const sets = member.sets ?? 1;
  const lengths = new Map([...sized.lengths].map(([name, mm]) => [name, mm * sets]));
  const counted = sets === 1 ? sized.rows : sized.rows.map(row => row.quantity == null ? row : { ...row, quantity: row.quantity * sets });
  const rows = [...counted, ...supplyRows(member.source, member.leftOut, lengths, sets, member.supply)];
  return member.project ? rows.map(row => ({ ...row, project: member.project, orderingFiles: orderingFileLinks(row, member.partNames ?? null) })) : rows;
}
export const bomRowNames = (row: BomItem | null | undefined): PartNamesDocument | null => row?.project ? partnerOf(row.project)?.partNames ?? null : partNamesDocument();
export const bomOrdering = (row: BomItem): PartOrdering | null => row.kit || row.donor ? null : partOrdering(String(row.name || ''), bomRowNames(row));
export const hasShopLinks = (categories: ReadonlyArray<readonly [string, readonly BomItem[]]>): boolean => categories.some(([, rows]) => rows.some(row => !!bomOrdering(row)?.url || !!row.kit?.items.some(item => !!bomOrdering(item)?.url)));

const buildParts = (): BuildPart[] | null => selectorBuildParts(String(PROJECT_STATE.projKey || ''), CONFIGURATION_STATE.treeCfg || {});
interface BuildList { of: readonly unknown[]; rows: BomItem[]; bought: ReadonlyMap<string, string>; issue: typeof ST._bomNativeIssue; files?: GeneratedPackageFile[] }
const listed = new WeakMap<Build, BuildList>();
function listOf(build: Build): BuildList {
  const of = [standsOf(build), MODEL_STATE.arrivals, ...build.projects.map(({ registry }) => registry?.size)], known = listed.get(build);
  if (known?.of.every((value, i) => value === of[i])) {
    ST._bomNativeIssue = known.issue;
    return known;
  }
  const parts = buildParts(), links = sizedLinks(), rows = listedProjects(build).flatMap(project => {
    const { id, ds, role, partNames } = project, section = parts?.find(p => p.project === id)?.label;
    const generated = generatorBomLines({ build, project }).map(line => {
      const row: BomItem = { name:line.name, quantity:line.quantity, category:line.category || 'self-sourced', componentId:line.componentId };
      return role === 'guide' ? row : { ...row, project:id, orderingFiles:orderingFileLinks(row, partNames) };
    });
    const own = ds?.generated && !ds.derived?.bom ? [] : memberBomRows(memberOf(build, project), role === 'guide' ? links : undefined);
    return [...own,...generated].map(row => section ? {...row,section} : row);
  });
  const list: BuildList = { of, rows, bought: links.bought, issue: ST._bomNativeIssue };
  listed.set(build, list);
  return list;
}
export const currentBomRows = (build: Build = currentBuild()): BomItem[] => listOf(build).rows;

export function generatedPackageFiles(): GeneratedPackageFile[] {
  const list = listOf(currentBuild());
  return list.files ??= packageFilesOf(currentBuild(), list.rows);
}
function packageFilesOf(build: Build, rows: readonly BomItem[]): GeneratedPackageFile[] {
  const parts = buildParts();
  const generated = listedProjects(build).flatMap(project => generatorCutFiles({ build, project }).map(file => ({
    folder:(parts?.find(p => p.project === project.id)?.label || project.ds.label || project.id) + '/DXFs', name:file.name, text:file.text
  })));
  const sheets = rows.flatMap(row => row.cutOutline ? [{ folder: packageFolder({ ...row, fileFolder: 'DXFs' }), name: String(row.name) + '.dxf', text: plateDxf(row.cutOutline) }] : []);
  const taken = new Set<string>();
  return [...generated, ...sheets].map(file => {
    const stem = file.name.slice(0, -4).replace(/[\\/:*?"<>|\p{Cc}]+/gu, '-').replace(/^[\s.]+|[\s.]+$/g, '') || 'sheet';
    const base = (/^(?:con|conin\$|conout\$|prn|aux|nul|(?:com|lpt)[1-9\u00b9\u00b2\u00b3])[ \t]*(?:\.|$)/i.test(stem) ? '_' : '') + stem;
    let name = base + '.dxf';
    for (let n = 2; taken.has((file.folder + '/' + name).toLowerCase()); n++) name = `${base} (${String(n)}).dxf`;
    taken.add((file.folder + '/' + name).toLowerCase());
    return { ...file, name };
  });
}

export function aggregateBom(rows: BomItem[] = currentBomRows(), order: string[] = bomCategoryOrder()) {
  const categories = new Map<string, Map<string, BomItem>>();
  const walk = (items: BomItem[] = []) => {
    for (const item of items || []) {
      if (item?.category && item.name) {
        let byName = categories.get(item.category);
        if (!byName) {
          byName = new Map();
          categories.set(item.category, byName);
        }
        const key = (item.section ? item.section + '|' : '') + (item.project ? item.project + '|' : '') + String(item.componentId || item.geomId || item.name);
        const existing = byName.get(key);
        if (existing && (existing.quantity != null || item.quantity != null)) existing.quantity = (existing.quantity || 0) + (item.quantity || 0);
        else if (!existing) byName.set(key, { ...item });
      }
      if (Array.isArray(item?.items)) walk(item.items);
    }
  };
  walk(rows);
  const ordered: Array<[string, BomItem[]]> = [], seen = new Set<string>();
  const push = (category: string) => {
    const items = categories.get(category);
    if (!items || seen.has(category)) return;
    seen.add(category);
    ordered.push([category, [...items.values()].sort((a, b) => String(a.name).localeCompare(String(b.name)))]);
  };
  order.forEach(push);
  [...categories.keys()].forEach(push);
  return ordered;
}

function categoryBesideKits(item: BomItem, material: string, source: BomDocument | null): string {
  const resolved = bomCategoryFor(item, material);
  if (resolved && resolved !== 'kit') return resolved;
  const any = item.categories && typeof item.categories === 'object' ? item.categories[ANY_BUILD] : undefined;
  if (any && any !== 'kit') return any;
  const fallback = bomRulesOf(source)?.categories?.default;
  return typeof fallback === 'string' && fallback ? fallback : 'self-sourced';
}
const matchesBomConfig = (when: Record<string, string[]> | undefined, config: Record<string, unknown>): boolean =>
  Object.entries(when || {}).every(([axis, codes]) => Array.isArray(codes) && codes.map(String).includes(String(config[axis] ?? '')));

const selectedDonors = new Map<string, string>();
interface BomNaming { project: string; table: PartNamesDocument | null; source: BomDocument | null; cfg: Record<string, unknown> | null | undefined }
const guideNaming = (cfg: Record<string, unknown> | null | undefined = CONFIGURATION_STATE.treeCfg): BomNaming => ({ project: '', table: partNamesDocument(), source: bomSource(), cfg });
const namingOf = ({ id, role, partNames, bom, config }: BuildProject): BomNaming => ({ project: role === 'guide' ? '' : id, table: partNames, source: bom, cfg: config });
const donorNaming = (): BomNaming => listedProjects(currentBuild()).map(namingOf).find(n => n.table?.donors?.length) ?? guideNaming();
const donorGroup = (table: PartNamesDocument | null) => table?.donors?.[0]?.id;
const donorOptions = ({ table, cfg }: BomNaming) => (table?.donors || []).filter(d => matchesBomConfig(d.when, cfg || {}));
const donorChoice = (table: PartNamesDocument | null) => {
  const group = donorGroup(table);
  return group ? selectedDonors.get(group) || '' : '';
};
export const bomDonorOptions = (cfg?: Record<string, unknown> | null) => donorOptions(cfg === undefined ? donorNaming() : { ...donorNaming(), cfg });
export const bomDonorId = () => donorChoice(donorNaming().table);
export function setBomDonor(id: string) {
  const group = donorGroup(donorNaming().table);
  if (group) selectedDonors.set(group, id);
}

export function bomWithKits(categories: Array<[string, BomItem[]]>, cfg: Record<string, unknown> | null | undefined = CONFIGURATION_STATE.treeCfg, naming: BomNaming = guideNaming(cfg), donorId = donorChoice(naming.table)): Array<[string, BomItem[]]> {
  const { table, source, project } = naming;
  const kits = table?.kits || [];
  const config = cfg || {};
  const supply = table?.supplyAxis ? String(config[table.supplyAxis] ?? '') : '';
  const platform = table?.platformAxis ? String(config[table.platformAxis] ?? '') : '';
  const applies = kits.filter(kit => (!kit.material || kit.material === supply) && matchesBomConfig(kit.when, config));
  const donor = donorOptions({ ...naming, cfg: config }).find(o => o.id === donorId);
  if (!applies.length && !donor) return categories;
  const stock = new Map(donor?.parts.filter(p => matchesBomConfig(p.when, config)).map(p => [p.name, p.quantity]));
  const countable = (item: BomItem) => !item.unit, need = new Map<string, number>();
  for (const [, items] of categories) for (const item of items) if (countable(item)) addCount(need, String(item.name || ''), Number(item.quantity) || 0);
  const byPlatform = <T>(map: Record<string, T> | undefined) => (platform ? map?.[platform] : undefined) || map?.['*'];
  const counted = applies.map(kit => {
    const contents = byPlatform(kit.contents) || {}, driver = kit.countBy ? new RegExp(kit.countBy) : null;
    let count = 1;
    for (const [name, perKit] of Object.entries(contents)) if (driver?.test(name) && need.get(name)) count = Math.max(count, Math.ceil((need.get(name) || 0) / perKit));
    return { kit, contents, count, members: [] as BomItem[] };
  });
  const drawOrder = [...counted.filter(e => e.kit.when), ...counted.filter(e => !e.kit.when)];
  const rows: BomItem[] = [];
  for (const [category, items] of categories) for (const item of items) {
    if (item.kit) continue;
    const name = String(item.name || '');
    let remaining = countable(item) ? Number(item.quantity) || 0 : 0;
    if (countable(item)) for (const entry of drawOrder) {
      const perKit = entry.contents[name];
      if (!perKit || remaining <= 0) continue;
      const held = entry.members.find(m => m.name === name);
      const take = Math.min(remaining, perKit * entry.count - (held ? Number(held.quantity) || 0 : 0));
      if (take <= 0) continue;
      if (held) held.quantity = (Number(held.quantity) || 0) + take;
      else entry.members.push({ ...item, category: 'kit', quantity: take, perKit });
      remaining -= take;
    }
    if (!countable(item) || item.quantity == null) {
      rows.push({ ...item, category });
      continue;
    }
    const available = stock.get(name) || 0, reused = Math.min(remaining, available);
    if (reused > 0 && donor && (item.project || '') === project && category !== REUSED_CATEGORY) {
      rows.push({ ...item, category: REUSED_CATEGORY, quantity: reused, donor: donor.label });
      stock.set(name, available - reused);
      remaining -= reused;
    }
    if (remaining > 0) rows.push({ ...item, quantity: remaining, category: category === 'kit' || bomCategoryFor(item, supply) === 'kit' ? categoryBesideKits(item, supply, source) : category });
  }
  const lines = counted.filter(e => e.members.length).map(e => ({ category: 'kit', name: byPlatform(e.kit.name) || e.kit.id, quantity: e.count, ...(project ? { project } : {}), ...(e.members[0]?.section ? { section: e.members[0].section } : {}), kit: { id: e.kit.id, items: e.members.sort((a, b) => String(a.name).localeCompare(String(b.name))) } }));
  const order = [...new Set([...categories.map(([c]) => c), ...bomCategoryOrder(source), ...(donor ? [REUSED_CATEGORY] : [])])];
  const out = aggregateBom(rows, order);
  if (!lines.length) return out;
  const kitIndex = out.findIndex(([c]) => c === 'kit');
  if (kitIndex >= 0) out[kitIndex] = ['kit', [...lines, ...at(out, kitIndex)[1]]];
  else {
    const place = order.indexOf('kit');
    const before = out.findIndex(([c]) => order.indexOf(c) > place);
    out.splice(before < 0 ? out.length : before, 0, ['kit', lines]);
  }
  return out;
}

export function inKitSubassembly(rel: readonly string[] | null | undefined, pattern: string | RegExp | null | undefined = partNamesDocument()?.kitSubassembly): boolean {
  if (!pattern) return false;
  const match = pattern instanceof RegExp ? pattern : new RegExp(pattern);
  return (rel || []).slice(0, -1).some(name => match.test(String(name || '')));
}

interface UnitSources { categories: Map<string, Map<string, number>>; details: Map<string, BomItem | null> }
let unitSourcesMemo: { open: typeof GUIDE_STATE.OPEN; key: string; build: Build; result: UnitSources } | null = null;
export function bomUnitSources(cfg: Record<string, unknown> | null | undefined = CONFIGURATION_STATE.treeCfg, installOrder: readonly string[] = []): UnitSources {
  const { OPEN: open } = GUIDE_STATE, build = currentBuild(), key = bomDonorId() + '|' + JSON.stringify(cfg || {}) + '|' + installOrder.join(',');
  if (unitSourcesMemo?.build === build && unitSourcesMemo.open === open && unitSourcesMemo.key === key) return unitSourcesMemo.result;
  const member = openBomMember(build);
  const { source, manifest } = member;
  const table = partNamesDocument();
  const map = new Map<string, Map<string, number>>(), details = new Map<string, BomItem | null>();
  const occurrences = bomOccurrences(source);
  const links = sizedLinks();
  const plain = aggregateBom(memberBomRows(member, links));
  if (occurrences && (links.prints.size || links.supplies.size)) {
    const rows = new Map(plain.flatMap(([, items]) => items.map(row => [bomIdentity(row), row] as const)));
    for (const raw of member.occurrences) {
      const id = stripOccTrim(raw), ref = occurrences[id];
      if (!ref) continue;
      const item = links.prints.get(id) ?? links.supplies.get(bomIdentity({ componentId: ref.item }));
      if (item) details.set(unitOf(ref, id), rows.get(item) ?? null);
    }
  }
  const split = bomWithKits(plain, cfg);
  if (occurrences && split !== plain) {
    const supplied = new Map<string, number>();
    const reused = new Map<string, number>();
    const remainder = new Map<string, string>();
    for (const [category, items] of split) for (const item of items) {
      if (item.kit) item.kit.items.forEach(part => addCount(supplied, String(part.name), Number(part.quantity) || 0));
      else if (item.donor) addCount(reused, String(item.name), Number(item.quantity) || 0);
      else remainder.set(String(item.name), category);
    }
    const templates = bomTemplates(bomSourceRows(source));
    const inBuild = new Set([...(member.occurrences || [])].map(stripOccTrim));
    const guideOrder = [...new Set([...installOrder.map(stripOccTrim).filter(id => inBuild.has(id)), ...inBuild])];
    const relById = new Map(manifestParts(manifest).map(p => [String(p.occId || ''), p.rel || []]));
    const kitSub = table?.kitSubassembly ? new RegExp(table.kitSubassembly) : null;
    const ordered = kitSub ? [...guideOrder.filter(id => inKitSubassembly(relById.get(id), kitSub)), ...guideOrder.filter(id => !inKitSubassembly(relById.get(id), kitSub))] : guideOrder;
    for (const id of ordered) {
      const ref = occurrences[id];
      if (!ref || typeof ref !== 'object') continue;
      const unit = unitOf(ref, id);
      const row = details.get(unit) ?? templates.get(bomIdentity({ componentId: ref.item }));
      if (!row || map.has(unit)) continue;
      const name = String(row.name || '');
      let remaining = open?.quantity(occurrenceRegistryKey(id)) ?? 1;
      if (!remaining) continue;
      const counts = new Map<string, number>();
      for (const [stock, category] of [[supplied, 'kit'], [reused, REUSED_CATEGORY]] as const) {
        const take = Math.min(remaining, stock.get(name) ?? 0);
        if (!take) continue;
        addCount(stock, name, -take);
        counts.set(category, take);
        remaining -= take;
      }
      if (remaining) addCount(counts, remainder.get(name) || String(bomCategoryFor(row, member.material) || ''), remaining);
      map.set(unit, counts);
    }
  }
  const result = { categories: map, details };
  unitSourcesMemo = { open, key, build, result };
  return result;
}

export function bomSections(rows: BomItem[] = currentBomRows(), donorId?: string): BomSection[] {
  const labels = [...new Set(rows.map(row => row.section || ''))];
  if (!labels.length) labels.push('');
  const parts = buildParts(), { projects } = currentBuild();
  const group = donorId === undefined ? undefined : donorGroup(donorNaming().table);
  return labels.map(label => {
    const owner = label ? projects.find(({ id }) => parts?.some(part => part.project === id && part.label === label)) : undefined, naming = owner ? namingOf(owner) : guideNaming();
    const donor = group && group === donorGroup(naming.table) ? donorId : undefined;
    return { label, categories: bomWithKits(aggregateBom(rows.filter(row => (row.section || '') === label), bomCategoryOrder(naming.source)), naming.cfg, naming, donor) };
  });
}

const PLAIN_CATEGORY = 'Parts';
const isBought = (category: string): boolean => category === PLAIN_CATEGORY || category === 'self-sourced' || category === 'kit' || category === REUSED_CATEGORY;
interface BomEntry { row: BomItem; category: string; owner: string; label: string; from: string; name: string; made: string; offer: string; says: string; told: number }
function bomEntry(row: BomItem, category: string, label: string, owner: string, from = ''): BomEntry {
  const names = bomRowNames(row), ordering = bomOrdering(row), name = itemDisplayName(category, String(row.name || ''), names).toLowerCase();
  const { url = '', option = '', shop = '', spec = '' } = ordering ?? {};
  return {
    row, category, owner, label, from, name,
    made: JSON.stringify([isBought(category) ? '' : category, row.unit || '', row.description || '', row.note || '', row.cutOutline || '', bomItemLinks(row).map(link => link.url).sort()]),
    offer: url ? JSON.stringify([url, option || name]) : '', says: partDescription(String(row.name || ''), names) || spec, told: Number(!!shop) + Number(!!spec),
  };
}
function sameItems(entries: readonly BomEntry[]): BomEntry[][] {
  const groups = new Map<string, BomEntry[]>(), offered = new Map<string, Set<string>>();
  const put = (key: string, entry: BomEntry) => { groups.set(key, [...groups.get(key) ?? [], entry]); };
  for (const entry of entries) if (entry.offer) {
    const key = entry.made + '|' + entry.offer;
    put(key, entry);
    addToSetMap(offered, entry.made + '|' + entry.name, key);
  }
  for (const entry of entries) if (!entry.offer) {
    const named = entry.made + '|' + entry.name, keys = [...offered.get(named) ?? []].filter(key => !entry.says || groups.get(key)?.some(({ says }) => says === entry.says)), [only = ''] = keys;
    put(keys.length === 1 ? only : named + '|' + entry.says, entry);
  }
  const place = new Map(entries.map((entry, i) => [entry, i])), at = (entry: BomEntry) => place.get(entry) ?? 0;
  return [...groups.values()].flatMap(group => {
    group.sort((a, b) => at(a) - at(b));
    const names = [...new Set(group.map(({ name }) => name))], apart = group.some(one => group.some(other => other.owner === one.owner && other.name !== one.name));
    return apart ? names.map(name => group.filter(entry => entry.name === name)) : [group];
  });
}
function sharedOrder(orders: readonly string[][]): string[] {
  const out: string[] = [];
  for (const order of orders) order.forEach((category, i) => {
    if (out.includes(category)) return;
    const next = order.slice(i + 1).map(later => out.indexOf(later)).find(place => place >= 0);
    out.splice(next ?? out.length, 0, category);
  });
  return out;
}
export function combinedBom(sections: readonly BomSection[]): Array<[string, BomItem[]]> {
  const { projects } = currentBuild(), parts = buildParts(), tabs = matrixTabs(MATRIX_STATE.MAT).map(({ id }) => id);
  const owned = sections.map(section => ({ ...section, owner: parts?.find(part => part.label === section.label)?.project ?? '' })).sort((a, b) => tabs.indexOf(a.owner) - tabs.indexOf(b.owner));
  const rules = owned.flatMap(({ owner }) => bomRulesOf(projects.find(({ id }) => id === owner)?.bom)?.categories ?? []), usual = rules.map(rule => rule.default).find(Boolean) ?? PLAIN_CATEGORY;
  const place = (category: string) => category === PLAIN_CATEGORY ? usual : category;
  const listed: BomEntry[] = [], held: BomEntry[] = [], categories = new Map<string, BomItem[]>();
  const add = (category: string, row: BomItem) => { categories.set(category, [...categories.get(category) ?? [], row]); };
  for (const { owner, label, categories: own } of owned) for (const [category, rows] of own) for (const row of rows) {
    if (!row.kit) { listed.push(bomEntry(row, category, label, owner, row.donor || '')); continue; }
    const items = row.kit.items.map(item => ({ ...item }));
    held.push(...items.map(item => bomEntry(item, 'kit', label, owner, String(row.name || ''))));
    add('kit', { ...row, kit: { ...row.kit, items }, uses: [{ project: owner, label, quantity: row.quantity, from: '' }] });
  }
  for (const group of sameItems([...listed, ...held])) {
    const uses: BomUse[] = [];
    for (const { owner, label, from, row } of [...group.filter(entry => !entry.from), ...group.filter(entry => entry.from)]) {
      const same = uses.find(use => use.project === owner && use.from === from);
      if (same && row.quantity != null) same.quantity = round3((same.quantity ?? 0) + row.quantity);
      if (!same) uses.push({ project: owner, label, quantity: row.quantity, from, ...(from && !row.donor ? { inKit: true } : {}) });
    }
    const rows = new Map<string, BomEntry[]>();
    for (const entry of group) {
      if (held.includes(entry)) entry.row.uses = uses;
      else rows.set(entry.row.donor || '', [...rows.get(entry.row.donor || '') ?? [], entry]);
    }
    for (const entries of rows.values()) {
      const named = (name: string) => entries.filter(entry => entry.name === name).length, offered = entries.filter(entry => entry.offer), top = offered.length ? offered : entries;
      const best = top.reduce((most, entry) => (named(entry.name) - named(most.name) || entry.told - most.told) > 0 ? entry : most), counted = entries.flatMap(({ row }) => row.quantity ?? []);
      const { quantity: _q, section: _s, ...row } = best.row;
      add(place(entries.find(({ category }) => category !== PLAIN_CATEGORY)?.category ?? PLAIN_CATEGORY), { ...row, ...(counted.length ? { quantity: round3(counted.reduce((sum, n) => sum + n, 0)) } : {}), uses, sources: entries.map(entry => entry.row) });
    }
  }
  const order = sharedOrder([...rules.flatMap(rule => rule.order?.length ? [rule.order.map(String)] : []), BOM_CAT_ORDER, [REUSED_CATEGORY]]);
  const shown = (row: BomItem) => itemDisplayName('', String(row.name || ''), bomRowNames(row));
  return [...new Set([...order, ...categories.keys()])].flatMap(category => {
    const rows = categories.get(category);
    return rows ? [[category, rows.sort((a, b) => Number(!!b.kit) - Number(!!a.kit) || shown(a).localeCompare(shown(b), undefined, { numeric: true }))] as [string, BomItem[]]] : [];
  });
}
export function bomUsesText(row: BomItem, kit = ''): string {
  const own = (row.uses ?? []).filter(({ from }) => from === (kit || row.donor || ''));
  return own.length < 2 ? own[0]?.label ?? '' : own.map(({ label, quantity }) => (quantity == null ? '' : quantity + (row.unit ? ' ' + row.unit : 'x') + ' ') + label).join(', ');
}
export function configuredBom(...given: Parameters<typeof bomSections>): Array<[string, BomItem[]]> {
  const sections = bomSections(...given);
  return sections.some(({ label }) => label) ? combinedBom(sections) : sections.flatMap(section => section.categories);
}

export function allFileParts() {
  const seen = new Set<string>(), files: Array<BomItem & { url: string; fileLabel: string }> = [];
  const build = currentBuild(), order = [...new Set(build.projects.flatMap(({ bom }) => bomCategoryOrder(bom)))];
  for (const [category, items] of aggregateBom(currentBomRows(build), order)) for (const raw of items) {
    const item = { category, ...raw };
    for (const link of bomItemLinks(item)) {
      if (seen.has(link.url) || (link.url !== item.url && !isDownloadableFileUrl(link.url))) continue;
      seen.add(link.url);
      files.push({ ...item, url: link.url, fileLabel: link.title });
    }
  }
  return files;
}

export function linkedBomIdentities(): Set<string> {
  const out = new Set<string>();
  if (!bomSourceRows(bomSource()).length) return out;
  aggregateBom().forEach(([, items]) => items.forEach(item => {
    if (item.project || !bomItemLinks(item).length) return;
    const identity = bomIdentity(item);
    if (identity) out.add(identity);
  }));
  return out;
}

export const bundledDisplayName = (name: string, source?: PartNamesDocument | null) => bundledPartName(name, source) || prettyBomName(name);
export const itemDisplayName = (_category: string, name: string, source?: PartNamesDocument | null) => tablePartName(name, source) || prettyBomName(name);

export function bomShopGroups<T extends BomItem>(items: T[]): Array<[string, T[]]> {
  const shopOf = (item: T): string => String(bomOrdering(item)?.shop || '');
  if (!items.some(shopOf)) return [['', items]];
  const groups = new Map<string, T[]>([['', []], ...[...new Set(items.map(bomRowNames))].flatMap(names => partShops(names)).map(s => [s.id, [] as T[]] as [string, T[]])]);
  for (const item of items) groups.get(shopOf(item))?.push(item);
  const shown = (item: T) => itemDisplayName('', String(item.name || ''), bomRowNames(item));
  return [...groups.entries()].filter(([, list]) => list.length > 0).map(([shop, list]) => [shop, [...list].sort((a, b) => shown(a).localeCompare(shown(b), undefined, { numeric: true }))]);
}

export const bomTickDescription = (row: BomItem): string | undefined => row[selectedSize]?.tick ?? row.description;

export function captureBomCsv() {
  const groups = configuredBom();
  const unquantified = (row: BomItem) => row.quantity == null && !!row.note;
  const everyRow = groups.flatMap(([, items]) => items.flatMap(item => [item, ...(item.kit?.items || [])]));
  const withNote = everyRow.some(unquantified);
  const withUnit = everyRow.some(r => !!r.unit);
  const withOrdering = everyRow.some(r => !!partOrdering(String(r.name || ''), bomRowNames(r)));
  const withOffer = everyRow.some(r => !r.donor && !!partOrdering(String(r.name || ''), bomRowNames(r))?.url);
  const withProject = everyRow.some(r => !!r.uses);
  const withDonor = everyRow.some(r => !!r.donor), withText = everyRow.some(r => !!r.description);
  const header = [...(withProject ? ['Project'] : []), 'Part Name', 'Quantity', 'Category', 'Kit', 'Per Kit', 'Source', ...(withOrdering ? ['Where to buy', ...(withOffer ? ['Seller', 'Offer link', 'Option'] : []), 'Order', 'Specification'] : []), ...(withUnit ? ['Unit'] : []), ...(withNote ? ['Note'] : []), ...(withDonor ? ['Donor'] : []), ...(withText ? ['Description'] : [])];
  const lines: (string | number | undefined | string[])[][] = [header];
  const orderingCells = (row: BomItem) => {
    const names = bomRowNames(row), ordering = row.donor ? null : partOrdering(String(row.name || ''), names);
    const offer = withOffer ? [ordering?.seller || '', ordering?.url || '', ordering?.option || ''] : [];
    return [ordering?.shop ? shopDisplayName(ordering.shop, names) : '', ...offer, orderHint(ordering, row.quantity), ordering?.spec || ''];
  };
  const line = (row: BomItem, category: string, kit: string) => lines.push([
    ...(withProject ? [bomUsesText(row, kit)] : []),
    itemDisplayName(category, String(row.name || ''), bomRowNames(row)), row.quantity, categoryDisplayName(category, bomRowNames(row)), kit, row.perKit ?? '', bomItemLinks(row).map(l => l.url),
    ...(withOrdering ? orderingCells(row) : []),
    ...(withUnit ? [row.unit ?? ''] : []),
    ...(withNote ? [unquantified(row) ? row.note : ''] : []),
    ...(withDonor ? [row.donor ?? ''] : []),
    ...(withText ? [row.description ?? ''] : [])
  ]);
  for (const [category, items] of groups) for (const [, list] of bomShopGroups(items)) for (const item of list) {
    line(item, category, '');
    (item.kit?.items || []).forEach(member => line(member, category, String(item.name || '')));
  }
  return lines;
}

export function bomCsv(lines = captureBomCsv(), source: (url: string) => string = url => url) {
  const quote = (value: unknown) => {
    const raw = String(value == null ? '' : value);
    const text = typeof value === 'string' && (/^[\t\r ]*[=+\-@]|^[\t\r]/.test(raw)) ? '\'' + raw : raw;
    return /[",\n\r]/.test(text) ? '"' + text.replace(/"/g, '""') + '"' : text;
  };
  return lines.map(fields => fields.map(field =>
    quote(Array.isArray(field) ? field.map(source).filter(Boolean).join(' | ') : field)
  ).join(',')).join('\r\n');
}

function fileKindFolder(row: BomItem | null | undefined): string {
  if (row?.fileFolder) return row.fileFolder;
  const category = String(row?.category || ''), type = category + ' ' + String(row?.url || '');
  if (/DXF/i.test(type)) return 'DXFs';
  if (/(STL|3MF)/i.test(type)) return 'STLs';
  if (/(STEP|STP|IGES|IGS|F3D|CAD)/i.test(type)) {
    const made = category && !/(STEP|STP|IGES|IGS|F3D|CAD)/i.test(category) ? categoryDisplayName(category, bomRowNames(row)).trim() : '';
    return made ? 'CAD/' + made.charAt(0).toUpperCase() + made.slice(1) : 'CAD';
  }
  return 'Docs';
}
export const packageFolder = (row: BomItem | null | undefined): string => {
  const f = fileKindFolder(row);
  return row?.section ? row.section + '/' + f : f;
};

export function packagedFileName(row: BomItem, taken: Set<string>): string {
  let leaf = packageFileLeaf(row.url || '');
  const qty = Number(row.quantity), size = row[selectedSize];
  if (size && 'stl' in size && size.stl === row.url) leaf = leaf.replace(/_x[1-9]\d*(?=\.stl$)/i, '');
  const base = Number.isFinite(qty) && qty >= 1 ? Math.round(qty) + 'x_' + leaf : leaf;
  const folder = packageFolder(row);
  let name = base;
  for (let i = 2; taken.has((folder + '/' + name).toLowerCase()); i++) name = base.replace(/(\.[^.]+)?$/, ` (${i})$1`);
  taken.add((folder + '/' + name).toLowerCase());
  return name;
}

const checkRecord = (value: unknown, path: string, fn: (rec: Record<string, unknown>, p: string) => string[]): string[] => {
  const s = requireRecord(value, path);
  return s.length ? s : fn(value as Record<string, unknown>, path);
};
const checkOpt = (rec: Record<string, unknown>, path: string, field: string, fn: (v: unknown, p: string) => string[]): string[] => rec[field] === undefined ? [] : fn(rec[field], childPath(path, field));
const checkRecordItems = (value: unknown, path: string, fn: (rec: Record<string, unknown>, p: string) => string[]): string[] => checkRecordEntries(value, path, (e, p) => checkRecord(e, p, fn));
const checkArrayRecords = (value: unknown, path: string, fn: (rec: Record<string, unknown>, p: string) => string[]): string[] => checkArrayItems(value, path, (i, p) => checkRecord(i, p, fn));
const reqNonEmptyStr = (v: unknown, p: string) => requireString(v, p, { nonEmpty: true });
const reqNonEmptyArr = (v: unknown, p: string) => requireStringArray(v, p, { nonEmpty: true });
const reqNonEmptyMap = (v: unknown, p: string) => requireStringMap(v, p, { nonEmptyValues: true });

export function validateManifestDocument(doc: unknown): string[] {
  if (!isRecord(doc)) return [problemAt('', 'project manifest must be an object of variant key -> variant')];
  const entries = Object.entries(doc);
  if (!entries.length) return [problemAt('', 'project manifest declares no variants, so the project has no geometry to show')];
  return entries.flatMap(([vkey, entry]) => checkRecord(entry, childPath('', vkey), (rec, path) => [
    ...checkOptionalStrings(rec, path, ['variant', 'doc']), ...checkOpt(rec, path, 'objects', requireStringMap),
    ...checkOpt(rec, path, 'parts', (parts, p) => checkArrayRecords(parts, p, (r, pp) => [
      ...checkOptionalStrings(r, pp, ['occId', 'comp', 'componentId', 'geomId', 'name', 'path', 'sec', 'fgroup']),
      ...checkOpt(r, pp, 'rel', requireStringArray), ...checkOpt(r, pp, 'ungrouped', requireBoolean), ...checkOpt(r, pp, 'cfg', requireStringMap),
      ...checkOpt(r, pp, 'm', (v, mp) => requireNumberTuple(v, mp, 16)), ...checkOpt(r, pp, 'c', (v, cp) => requireNumberTuple(v, cp, 3)),
      ...checkOpt(r, pp, 'meshFrame', (mf, fp) => checkRecord(mf, fp, (frame, fPath) => [
        ...requireNumberTuple(frame.matrixMm, childPath(fPath, 'matrixMm'), 16),
        ...(['geometryId', 'geometryHash', 'referenceHash'] as const).flatMap(f => reqNonEmptyStr(frame[f], childPath(fPath, f))),
        ...(r.m === undefined ? [problemAt(fPath, 'a mesh frame needs the occurrence matrix `m` of its own part')] : [])
      ]))
    ]))
  ]));
}

function validateBomRow(row: unknown, path: string, schema2: boolean): string[] {
  return checkRecord(row, path, (rec, p) => [
    ...checkOptionalStrings(rec, p, ['name', 'category', 'componentId', 'geomId', 'description', 'note', 'url', 'fileLabel']),
    ...checkOpt(rec, p, 'quantity', requireFiniteNumber), ...checkOpt(rec, p, 'categories', requireStringMap),
    ...checkOpt(rec, p, 'mergedFrom', reqNonEmptyArr), ...checkOpt(rec, p, 'selectors', requireStringArray),
    ...checkOpt(rec, p, 'kind', (v, kp) => requireEnum(v, kp, BOM_ROW_KINDS)),
    ...(schema2 && !bomIdentity(rec) ? [problemAt(p, 'has no componentId, geomId or name, so no occurrence can be counted under it')] : []),
    ...checkOpt(rec, p, 'external_links', (links, lp) => checkArrayRecords(links, lp, (e, ep) => [...reqNonEmptyStr(e.url, childPath(ep, 'url')), ...checkOptionalStrings(e, ep, ['title', 'label'])])),
    ...checkOpt(rec, p, 'items', (items, ip) => checkArrayItems(items, ip, (item, itemPath) => validateBomRow(item, itemPath, false)))
  ]);
}
const validateSizeLaw = (law: unknown, path: string, axes: readonly string[]): string[] => checkRecord(law, path, (r, p) => {
  if (typeof r.mm !== 'string') return [...requireFiniteNumber(r.mm, childPath(p, 'mm')), ...checkOpt(r, p, 'per', (per, pp) => checkRecordEntries(per, pp, requireFiniteNumber))];
  const term = sizeExpression(r.mm, axes);
  return [...(typeof term === 'string' ? [problemAt(childPath(p, 'mm'), term)] : []), ...checkOpt(r, p, 'per', (_v, pp) => [problemAt(pp, 'goes with a number, not an expression')])];
});
function validateSizedRules(sized: unknown, path: string): string[] {
  return checkRecord(sized, path, (rec, p) => {
    const axes = isRecord(rec.at) ? Object.keys(rec.at) : [];
    return [
      ...checkRecordEntries(rec.at, childPath(p, 'at'), requireFiniteNumber),
      ...checkOpt(rec, p, 'bought', (v, bp) => checkRecordItems(v, bp, (e, ep) => [
        ...validateSizeLaw(e, ep, axes),
        ...(typeof e.name === 'string' && e.name.includes('{mm}') ? [] : [problemAt(childPath(ep, 'name'), 'must be a string containing {mm}')]),
        ...checkOpt(e, ep, 'descriptionFrom', reqNonEmptyStr)
      ])),
      ...checkOpt(rec, p, 'counts', reqNonEmptyMap),
      ...checkOpt(rec, p, 'lengths', (v, lp) => checkRecordItems(v, lp, (e, ep) => [...validateSizeLaw(e, ep, axes), ...reqNonEmptyStr(e.supply, childPath(ep, 'supply'))])),
      ...checkOpt(rec, p, 'sheets', (v, sp) => checkRecordItems(v, sp, (e, ep) => {
        const out = [...requireFiniteNumber(e.thicknessMm, childPath(ep, 'thicknessMm')), ...checkOpt(e, ep, 'outline', (o, op) => isRecord(o) && typeof o.cornerRadiusMm === 'number' && o.cornerRadiusMm >= 0 ? [] : [problemAt(op, 'must give cornerRadiusMm, zero or more')])];
        return !Array.isArray(e.cut) || e.cut.length !== 2 ? [...out, problemAt(childPath(ep, 'cut'), 'must be two size laws')] : [...out, ...e.cut.flatMap((law, i) => validateSizeLaw(law, childPath(childPath(ep, 'cut'), i), axes))];
      })),
      ...checkOpt(rec, p, 'cuts', (v, cp) => checkRecordItems(v, cp, (e, ep) => validateSizeLaw(e, ep, axes))),
      ...checkOpt(rec, p, 'supplies', (v, sp) => checkRecordItems(v, sp, (e, ep) => checkOpt(e, ep, 'roundUpM', (rv, rp) => {
        const errs = requireFiniteNumber(rv, rp);
        return errs.length || Number(rv) > 0 ? errs : [problemAt(rp, 'must be above zero')];
      }))),
      ...checkOpt(rec, p, 'prints', (v, pp) => checkRecord(v, pp, (prints, prPath) => [
        ...requireString(prints.root, childPath(prPath, 'root')), ...checkOpt(prints, prPath, 'files', reqNonEmptyMap),
        ...checkRecordItems(prints.types, childPath(prPath, 'types'), (kind, ep) => [
          ...reqNonEmptyStr(kind.label, childPath(ep, 'label')), ...reqNonEmptyStr(kind.folder, childPath(ep, 'folder')),
          ...checkArrayRecords(kind.released, childPath(ep, 'released'), (r, ip) => [...requireFiniteNumber(r.mm, childPath(ip, 'mm')), ...reqNonEmptyStr(r.file, childPath(ip, 'file'))])
        ]),
        ...checkRecordItems(prints.occurrences, childPath(prPath, 'occurrences'), (r, ep) => [...validateSizeLaw(r, ep, axes), ...reqNonEmptyStr(r.type, childPath(ep, 'type'))])
      ]))
    ];
  });
}
function validateBomRules(rules: unknown, path: string): string[] {
  return checkRecord(rules, path, (rec, p) => [
    ...checkOpt(rec, p, 'version', requireFiniteNumber), ...checkOpt(rec, p, 'ignoreComponents', reqNonEmptyArr),
    ...checkOpt(rec, p, 'purchasedComponents', (v, fp) => {
      const out = reqNonEmptyArr(v, fp);
      if (Array.isArray(v)) v.forEach((name, i) => {
        if (typeof name === 'string' && name.trim().startsWith('_')) out.push(problemAt(childPath(fp, i), 'purchased component names must not start with an underscore'));
      });
      return out;
    }),
    ...checkOpt(rec, p, 'ignoreContainers', reqNonEmptyArr), ...checkOpt(rec, p, 'aliases', reqNonEmptyMap),
    ...checkOpt(rec, p, 'separateParts', (v, fp) => checkArrayRecords(v, fp, (e, ep) => ['container', 'component', 'name'].flatMap(f => reqNonEmptyStr(e[f], childPath(ep, f))))),
    ...checkOpt(rec, p, 'categories', (v, cp) => checkRecord(v, cp, (c, catPath) => [...checkOpt(c, catPath, 'default', reqNonEmptyStr), ...checkOpt(c, catPath, 'order', reqNonEmptyArr), ...checkOpt(c, catPath, 'rules', requireArray)])),
    ...checkOpt(rec, p, 'sized', validateSizedRules),
    ...checkOpt(rec, p, 'supplies', (v, sp) => checkArrayRecords(v, sp, (e, sPath) => [
      ...reqNonEmptyStr(e.name, childPath(sPath, 'name')), ...checkOptionalStrings(e, sPath, ['category', 'unit', 'quantityFrom', 'note']),
      ...(e.when !== undefined ? [problemAt(childPath(sPath, 'when'), 'is gone, a row of the decision matrix names the supply')] : []),
      ...(e.quantity !== undefined && (!Number.isSafeInteger(e.quantity) || Number(e.quantity) <= 0 || e.quantityFrom !== undefined) ? [problemAt(childPath(sPath, 'quantity'), 'must be a positive integer without quantityFrom')] : [])
    ]))
  ]);
}
export function validateBomDocument(doc: unknown): string[] {
  if (!isRecord(doc)) return [problemAt('', 'BOM must be an object')];
  const identities = new Set<string>(), problems = [
    ...checkOpt(doc, '', 'schemaVersion', requireFiniteNumber),
    ...checkArrayItems(doc.data, 'data', (row, p) => {
      if (isRecord(row)) {
        const id = bomIdentity(row);
        if (id) identities.add(id);
      }
      return validateBomRow(row, p, true);
    })
  ];
  if (doc.occurrences !== undefined) {
    let dangling = 0;
    problems.push(...checkRecordItems(doc.occurrences, 'occurrences', (e, refPath) => {
      const out = [...reqNonEmptyStr(e.item, childPath(refPath, 'item')), ...checkOptionalStrings(e, refPath, ['unit'], { nonEmpty: true })];
      if (identities.size && typeof e.item === 'string' && e.item && !identities.has(bomIdentity({ componentId: e.item })) && ++dangling <= 5)
        out.push(problemAt(childPath(refPath, 'item'), 'names a row the BOM does not carry: ' + JSON.stringify(e.item)));
      return out;
    }));
    if (dangling > 5) problems.push(problemAt('occurrences', (dangling - 5) + ' further occurrences name rows the BOM does not carry'));
  }
  problems.push(...checkOpt(doc, '', 'rules', validateBomRules));
  return problems;
}
