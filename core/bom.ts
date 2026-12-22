import { ST } from './state.js';
import { CONFIGURATION_STATE } from './state-configuration.js';
import { BUILDER_DOCS_STATE } from './state-builder-docs.js';
import { AUTHORED_STATE } from './state-authored.js';
import { MATRIX_STATE } from './state-matrix.js';
import { SEQUENCE_STATE } from './state-sequence.js';
import { MODEL_STATE } from './state-model.js';
import { PROJECT_STATE } from './state-project.js';
import { at } from './checked.js';
import { THEME } from './theme.js';
import { configChoiceRows, currentBuildId } from './config-summary.js';
import { selectedOccurrenceIds } from './matrix-selection.js';
import { buildConfigLabel, type BuildConfig } from './build-lanes.js';
import { checkArrayItems, checkOptionalStrings, checkRecordEntries, childPath, isRecord, problemAt, requireArray, requireBoolean, requireEnum, requireFiniteNumber, requireNumberTuple, requireRecord, requireString, requireStringArray, requireStringMap } from './doc-check.js';
import { selectorBuildParts, type BuildPart } from './project-selector.js';
import { isGuideSlot, slotOf, slots, type MemberSlot } from './member-slots.js';
import { memberView } from './pairs.js';
import { occurrenceRegistryKey } from './util.js';
import { effectiveDimensionValues, matrixDimensions } from './dimensions.js';
import { generatorBomLines, generatorCutFiles } from './project-plugins.js';
import { plateDxf, type PlateOutline } from './profile-sweep.js';
import { categoryDisplayName, orderHint, partNameKey, partNamesDocument, partOrdering, partShops, shopDisplayName, tablePartName, type PartNamesDocument } from './part-names.js';

const BOM_CAT_ORDER = ['Parts', 'Hardware', 'Motion', 'Files'];
const ANY_BUILD = '*';
const REUSED_CATEGORY = 'reused';
export const BOM_ROW_KINDS: readonly BomRowKind[] = ['part', 'assembly'];
export const SUPPLY_QUANTITY_UNAVAILABLE = 'Quantity unavailable for this build.';
export const MANIFEST_DOCUMENT_LABEL = 'Project manifest', BOM_DOCUMENT_LABEL = 'Bill of materials';

export interface ExternalLink { title: string; url: string; label?: string }
export interface ExternalLinkInput { title?: string; url?: string; label?: string }
export type BomRowKind = 'part' | 'assembly';
export interface BomItem {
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
}
export interface ManifestPart extends BomItem {
  occId?: string;
  rel?: string[];
  comp?: string;
  path?: string;
  sourcePath?: string;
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
  note?: string;
  when?: Record<string, string[]>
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
export type BomSource = BomItem[] | BomDocument;
export interface BomOccurrenceItem { item: string; unit: string; row: BomItem }
export interface BomMember {
  project: string;
  partNames?: PartNamesDocument | null;
  source: BomSource | null;
  manifest: ManifestDocument | null;
  occurrences: Iterable<string>;
  geometryMeta: GeometryMetadata;
  material: string;
  cfg: Record<string, unknown> | null;
  sets?: number
}
export interface GeneratedPackageFile { folder: string; name: string; text: string }
export interface BomSection { label: string; categories: Array<[string, BomItem[]]> }
export type ExactBeltLength = number | { unavailable: string } | null;
type GeometryMetadata = Record<string, { description?: string; note?: string; links?: ExternalLinkInput[] }>;
interface BomOccurrenceResult {
  applied: boolean;
  reason?: string;
  matchedOccurrences: number;
  rows: BomItem[]
}
type SupplyQuantity = { quantity: number } | { unavailable: string };

const stripOcc = (v: unknown) => String(v || '').replace(/^occ\|/, '');
const stripOccTrim = (v: unknown) => stripOcc(v).trim();
const round3 = (n: number) => Math.round(n * 1000) / 1000;
const bomRulesOf = (source: BomSource | null | undefined): BomDocumentRules | null => !source || Array.isArray(source) ? null : source.rules || null;
const addCount = (map: Map<string, number>, key: string, delta: number) => { map.set(key, (map.get(key) || 0) + delta); };
const addToSetMap = (map: Map<string, Set<string>>, key: string, value: string) => {
  let set = map.get(key);
  if (!set) map.set(key, set = new Set());
  set.add(value);
};
const bomSource = (): BomSource | null => {
  const doc = BUILDER_DOCS_STATE._deliv?.bom;
  return Array.isArray(doc) || (doc && typeof doc === 'object') ? doc : null;
};
const bomOccurrences = (source: BomSource | null | undefined): Record<string, BomOccurrenceRef> | null => {
  const occ = !source || Array.isArray(source) ? null : source.occurrences;
  return occ && typeof occ === 'object' && !Array.isArray(occ) ? occ : null;
};

export function prettyBomName(value: unknown) {
  const text = String(value || '').replace(/^_+/, '').replace(/_/g, ' ').trim();
  return text ? text.charAt(0).toUpperCase() + text.slice(1) : '';
}
export const bomSourceRows = (source: BomSource | null | undefined): BomItem[] => Array.isArray(source) ? source : (Array.isArray(source?.data) ? source.data : []);
export function bomCategoryFor(item: BomItem | null | undefined, material: string): string | undefined {
  const categories = item?.categories;
  if (!categories || typeof categories !== 'object') return item?.category || undefined;
  const key = String(material || '').trim();
  return (key && categories[key]) || categories[ANY_BUILD] || item.category || undefined;
}
export function bomCategoryOrder(source: BomSource | null | undefined = bomSource()): string[] {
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

export function bomItemInSource(occId: string, source: BomSource | null | undefined): BomOccurrenceItem | null {
  const occurrences = bomOccurrences(source);
  if (!occurrences) return null;
  const id = stripOccTrim(occId), ref = id ? occurrences[id] : undefined;
  if (!ref || typeof ref !== 'object') return null;
  const item = bomIdentity({ componentId: ref.item });
  const row = item ? bomTemplates(bomSourceRows(source)).get(item) : undefined;
  return row ? { item, unit: String(ref.unit || id), row } : null;
}
export const bomLists = (occId: string, source: BomSource | null | undefined = bomSource()): boolean => {
  const known = bomOccurrences(source);
  return !known || Object.hasOwn(known, stripOccTrim(occId));
};
export function bomItemForOccurrence(occId: string): BomOccurrenceItem | null { return bomItemInSource(occId, bomSource()); }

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

export function bomRowsForOccurrences(source: BomSource | null | undefined, manifest: ManifestDocument | null | undefined, occurrenceIds: Iterable<string> | null | undefined, geometryMeta: GeometryMetadata = {}, material = ''): BomOccurrenceResult {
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
      addToSetMap(units, key, String(ref.unit || id));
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
export function bomExcludedMembers(sequence: { groups?: readonly { bomExclude?: boolean; members?: readonly unknown[] }[] } | null | undefined = SEQUENCE_STATE.SEQ): Set<string> {
  const out = new Set<string>();
  for (const group of sequence?.groups || []) if (group?.bomExclude) for (const member of group.members || []) out.add(stripOcc(member));
  return out;
}
export function totalBeltLength(xRail: number, yRail: number) {
  const x = Number(xRail) || 0, y = Number(yRail) || 0;
  return x > 0 && y > 0 ? Math.ceil((4 * (x + y) + 600) / 1000) : 0;
}

let exactBeltLength: (() => ExactBeltLength) | null = null;
export function setExactBeltLength(provider: (() => ExactBeltLength) | null) { exactBeltLength = provider; }
const SUPPLY_QUANTITIES: Record<string, () => SupplyQuantity> = {
  beltLength: () => {
    const exact = exactBeltLength ? exactBeltLength() : null;
    if (typeof exact === 'number' && exact > 0) return { quantity: exact };
    if (exact !== null && typeof exact === 'object') return { unavailable: exact.unavailable || SUPPLY_QUANTITY_UNAVAILABLE };
    const rule = totalBeltLength(Number(CONFIGURATION_STATE.cfgSize?.xRail) || 0, Number(CONFIGURATION_STATE.cfgSize?.yRail) || 0);
    return rule > 0 ? { quantity: rule } : { unavailable: '' };
  }
};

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
function printedStraights(prints: BomPrints, at: Record<string, number>, size: Readonly<Record<string, unknown>> | null | undefined, view: BomOccurrenceView): Map<string, BomItem[]> {
  const groups = new Map<string, Map<string, { type: string; mm: number; count: number }>>();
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
    if (!group) byItem.set(key, group = { type: law.type, mm, count: 0 });
    group.count++;
  }
  const out = new Map<string, BomItem[]>();
  groups.forEach((byItem, item) => out.set(item, [...byItem.values()].sort((a, b) => a.mm - b.mm).map(({ type, mm, count }) => {
    const kind = prints.types[type] as BomReleasedPrintType;
    const text = String(mm);
    const released = kind.released.find(e => Math.abs(e.mm - mm) < 0.01);
    const line: BomItem = { name: `${kind.label} ${text} mm`, quantity: count, fileLabel: 'STL', fileFolder: kind.folder };
    return released ? { ...line, url: prints.root + released.file, description: `Printed to ${text} mm: ${released.file.split('/').pop()}.` } : { ...line, note: `No released STL matches ${text} mm.` };
  })));
  return out;
}

const validCut = (mm: number) => mm >= 1 && mm <= 1e6;
export const NO_CUT_SIZE = 'Its size rule gives no cut length from 1 to 1,000,000 mm for this build.';
export function sizedBomRows(rows: BomItem[], sized: BomSizedRules | null | undefined, size: Readonly<Record<string, unknown>> | null | undefined, view?: BomOccurrenceView): { rows: BomItem[]; lengths: Map<string, number> } {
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
    const made = straights?.get(String(row.componentId || ''));
    if (made) {
      out.push(...made.map(line => {
        const { mergedFrom: _m, cadNames: _c, ...rest } = row;
        const own = `${String(row.componentId || '')}@${String(line.name || line.url || '')}`;
        return { ...rest, ...line, componentId: own, geomId: own };
      }));
      continue;
    }
    const file = sized.prints?.files[name];
    if (sized.prints && file) {
      out.push({ ...row, url: sized.prints.root + file, fileLabel: 'STL' });
      continue;
    }
    const strip = sized.lengths?.[name];
    if (strip) {
      addCount(lengths, strip.supply, (Number(row.quantity) || 0) * sizeLawMm(strip, sized.at, size));
      continue;
    }
    const sheet = sized.sheets?.[name];
    if (sheet) {
      const [a = NaN, b = NaN] = sheet.cut.map(law => sizeLawMm(law, sized.at, size));
      if (!validCut(a) || !validCut(b)) out.push({ ...row, note: NO_CUT_SIZE });
      else out.push({ ...row, ...(sheet.outline ? { cutOutline: { widthMm: a, heightMm: b, cornerRadiusMm: sheet.outline.cornerRadiusMm, holeDiaMm: 0, holes: [] } } : {}), description: `${sheet.thicknessMm} mm sheet, cut to ${Math.round(Math.max(a, b))} × ${Math.round(Math.min(a, b))} mm` });
      continue;
    }
    const cut = sized.cuts?.[name], mm = cut ? sizeLawMm(cut, sized.at, size) : NaN;
    if (cut) {
      out.push(validCut(mm) ? { ...row, description: `Cut to ${String(round3(mm))} mm` } : { ...row, note: NO_CUT_SIZE });
      continue;
    }
    out.push(row);
  }
  return { rows: out, lengths };
}

function sizedSupply(name: string, measured: ReadonlyMap<string, number>, sized: BomSizedRules | null): SupplyQuantity {
  const mm = measured.get(name) || 0;
  if (!(mm > 0)) return { unavailable: '' };
  const step = sized?.supplies?.[name]?.roundUpM || 0.1;
  return { quantity: round3(Math.ceil(mm / 1000 / step - 1e-9) * step) };
}

export function supplyRows(source: BomSource | null | undefined = bomSource(), cfg: Record<string, unknown> | null | undefined = CONFIGURATION_STATE.treeCfg, measured: ReadonlyMap<string, number> = new Map(), sets = 1): BomItem[] {
  const rules = bomRulesOf(source);
  const supplies = rules?.supplies;
  const sized = rules?.sized || null;
  if (!Array.isArray(supplies)) return [];
  const config = cfg || {};
  return supplies.filter(s => s?.name && s.category && matchesBomConfig(s.when, config)).map(supply => {
    const measuredLength = supply.quantity === undefined && supply.quantityFrom === 'sizedLength';
    const compute = measuredLength ? () => sizedSupply(String(supply.name), measured, sized) : supply.quantityFrom ? SUPPLY_QUANTITIES[supply.quantityFrom] : undefined;
    const each: SupplyQuantity = supply.quantity !== undefined ? { quantity: supply.quantity } : compute ? compute() : { unavailable: '' };
    const answer = sets === 1 || measuredLength || !('quantity' in each) ? each : { quantity: round3(each.quantity * sets) };
    const row: BomItem = { category: String(supply.category), name: String(supply.name) };
    if ('quantity' in answer && answer.quantity > 0) {
      row.quantity = answer.quantity;
      if (supply.unit) row.unit = String(supply.unit);
      return row;
    }
    row.note = ['unavailable' in answer ? answer.unavailable : '', supply.note ? String(supply.note) : ''].filter(Boolean).join(' ') || SUPPLY_QUANTITY_UNAVAILABLE;
    return row;
  });
}

export function playbackBomMember(): BomMember {
  const excluded = bomExcludedMembers(), supplyAxis = partNamesDocument()?.supplyAxis;
  const purchasable = selectedOccurrenceIds(CONFIGURATION_STATE.treeCfg);
  return {
    project: '', source: bomSource(), manifest: MODEL_STATE.MANIFEST,
    occurrences: [...(purchasable || selectedOccurrenceIds(CONFIGURATION_STATE.treeCfg) || [])].filter(id => !excluded.has(stripOcc(id)) && !MODEL_STATE.BUILD?.exclude?.has('occ|' + id)),
    geometryMeta: AUTHORED_STATE.AUTHORED?.geometryMeta || {},
    material: supplyAxis ? String(CONFIGURATION_STATE.treeCfg?.[supplyAxis] ?? '') : '',
    cfg: CONFIGURATION_STATE.treeCfg
  };
}

export function memberBomRows(member: BomMember): BomItem[] {
  const nothingListed = slots().length > 1 && ![...member.occurrences].length;
  const configured: BomOccurrenceResult = nothingListed ? { applied: true, matchedOccurrences: 0, rows: [] } : bomRowsForOccurrences(member.source, member.manifest, member.occurrences, member.geometryMeta, member.material);
  if (!member.project) ST._bomNativeIssue = configured.applied ? null : { code: configured.reason, message: BOM_ISSUE_MESSAGES[configured.reason || ''] || 'The configured BOM could not be generated from imported project data.' };
  if (!configured.applied) return [];
  const occurrenceMap = bomOccurrences(member.source);
  const view: BomOccurrenceView = { ids: member.occurrences, itemOf: id => occurrenceMap?.[id]?.item };
  const activeSize = matrixDimensions(MATRIX_STATE.MAT).length ? effectiveDimensionValues(MATRIX_STATE.MAT, CONFIGURATION_STATE.cfgSize, CONFIGURATION_STATE.treeCfg) : CONFIGURATION_STATE.cfgSize;
  const sized = sizedBomRows(configured.rows, bomRulesOf(member.source)?.sized, activeSize, view);
  const sets = member.sets ?? 1;
  const lengths = new Map([...sized.lengths].map(([name, mm]) => [name, mm * sets]));
  const counted = sets === 1 ? sized.rows : sized.rows.map(row => row.quantity == null ? row : { ...row, quantity: row.quantity * sets });
  const rows = [...counted, ...supplyRows(member.source, member.cfg, lengths, sets)];
  return member.project ? rows.map(row => ({ ...row, project: member.project, orderingFiles: orderingFileLinks(row, member.partNames ?? null) })) : rows;
}

function slotBomMember(slot: MemberSlot): BomMember {
  if (isGuideSlot(slot)) {
    const member = playbackBomMember(), { paths, sets = 1 } = slot;
    const occurrences = paths ? [...member.occurrences].filter(id => String(slot.registry.get(occurrenceRegistryKey(id))?.path || '').split('+').some(s => paths.includes(s))) : member.occurrences;
    return { ...member, occurrences, sets };
  }
  const cfg = slot.config ?? {}, partNames = slot.partNames ?? null;
  return {
    project: slot.id, partNames, source: slot.bom ?? null, manifest: slot.MANIFEST, occurrences: slot.inBuild ?? [], geometryMeta: slot.geometryMeta ?? {},
    material: partNames?.supplyAxis ? cfg[partNames.supplyAxis] ?? '' : '', cfg, sets: slot.sets ?? 1
  };
}
export const bomRowNames = (row: BomItem | null | undefined): PartNamesDocument | null => row?.project ? slotOf(row.project)?.partNames ?? null : partNamesDocument();

const slotProject = (slot: MemberSlot) => isGuideSlot(slot) ? String(PROJECT_STATE.projKey) : slot.id;
function buildSlots(): MemberSlot[] {
  const order = (MATRIX_STATE.MAT?.combination?.members ?? []).map(m => m.id);
  return [...slots()].sort((a, b) => order.indexOf(slotProject(a)) - order.indexOf(slotProject(b)));
}
const buildParts = (): BuildPart[] | null => selectorBuildParts(String(PROJECT_STATE.projKey || ''), CONFIGURATION_STATE.treeCfg || {});
function generatorContext(slot: MemberSlot) {
  const matrix = MATRIX_STATE.MAT, c = matrix?.combination, config = CONFIGURATION_STATE.treeCfg || {};
  const member = c?.members.find(m => m.id === slotProject(slot));
  return { dataset: slot.ds, matrix, config: c && member ? memberView(c, member, config) : config, cfgSize: CONFIGURATION_STATE.cfgSize };
}

export function currentBomRows(): BomItem[] {
  const parts = buildParts();
  return buildSlots().flatMap(slot => {
    const section = parts?.find(p => p.project === slotProject(slot))?.label;
    const generated = generatorBomLines(generatorContext(slot)).map(line => {
      const row: BomItem = { name:line.name, quantity:line.quantity, category:line.category || 'self-sourced', componentId:line.componentId };
      return isGuideSlot(slot) ? row : { ...row, project:slot.id, orderingFiles:orderingFileLinks(row, slot.partNames ?? null) };
    });
    const rows = slot.ds?.generated && !slot.ds.derived?.bom ? [] : memberBomRows(slotBomMember(slot));
    return [...rows,...generated].map(row => section ? {...row,section} : row);
  });
}

export function generatedPackageFiles(): GeneratedPackageFile[] {
  const parts = buildParts();
  const generated = buildSlots().flatMap(slot => generatorCutFiles(generatorContext(slot)).map(file => ({
    folder:(parts?.find(p => p.project === slotProject(slot))?.label || slot.ds.label || slot.id) + '/DXFs', name:file.name, text:file.text
  })));
  const sheets = currentBomRows().flatMap(row => row.cutOutline ? [{ folder: packageFolder({ ...row, fileFolder: 'DXFs' }), name: String(row.name) + '.dxf', text: plateDxf(row.cutOutline) }] : []);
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
export const compositionBomRows = (members: BomMember[]): BomItem[] => members.flatMap(memberBomRows);
export function compositionCategoryOrder(members: BomMember[]): string[] {
  const order = [...new Set(members.flatMap(m => bomCategoryOrder(m.source)))];
  return order.length ? order : BOM_CAT_ORDER;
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

function categoryBesideKits(item: BomItem, material: string, source: BomSource | null): string {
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
interface BomNaming { project: string; table: PartNamesDocument | null; source: BomSource | null; cfg: Record<string, unknown> | null | undefined }
const guideNaming = (cfg: Record<string, unknown> | null | undefined = CONFIGURATION_STATE.treeCfg): BomNaming => ({ project: '', table: partNamesDocument(), source: bomSource(), cfg });
const slotNaming = (slot: MemberSlot): BomNaming => isGuideSlot(slot) ? guideNaming() : { project: slot.id, table: slot.partNames ?? null, source: slot.bom ?? null, cfg: slot.config };
const donorNaming = (): BomNaming => buildSlots().map(slotNaming).find(n => n.table?.donors?.length) ?? guideNaming();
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

export function bomWithKits(categories: Array<[string, BomItem[]]>, cfg: Record<string, unknown> | null | undefined = CONFIGURATION_STATE.treeCfg, naming: BomNaming = guideNaming(cfg)): Array<[string, BomItem[]]> {
  const { table, source, project } = naming;
  const kits = table?.kits || [];
  const config = cfg || {};
  const supply = table?.supplyAxis ? String(config[table.supplyAxis] ?? '') : '';
  const platform = table?.platformAxis ? String(config[table.platformAxis] ?? '') : '';
  const applies = kits.filter(kit => (!kit.material || kit.material === supply) && matchesBomConfig(kit.when, config));
  const donor = donorOptions({ ...naming, cfg: config }).find(o => o.id === donorChoice(table));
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

let unitCategoryMemo: { key: string; source: unknown; manifest: unknown; table: unknown; map: Map<string, string> } | null = null;
export function bomUnitCategories(cfg: Record<string, unknown> | null | undefined = CONFIGURATION_STATE.treeCfg, installOrder: readonly string[] = []): Map<string, string> {
  const member = playbackBomMember();
  const { source, manifest } = member;
  const table = partNamesDocument();
  const key = bomDonorId() + '|' + JSON.stringify(cfg || {}) + '|' + installOrder.join(',');
  if (unitCategoryMemo && unitCategoryMemo.key === key && unitCategoryMemo.source === source && unitCategoryMemo.manifest === manifest && unitCategoryMemo.table === table) return unitCategoryMemo.map;
  const map = new Map<string, string>();
  const occurrences = bomOccurrences(source);
  const plain = aggregateBom(memberBomRows(member));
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
    const used = new Map<string, number>();
    const inBuild = new Set([...(member.occurrences || [])].map(stripOccTrim));
    const guideOrder = [...new Set([...installOrder.map(stripOccTrim).filter(id => inBuild.has(id)), ...inBuild])];
    const relById = new Map(manifestParts(manifest).map(p => [String(p.occId || ''), p.rel || []]));
    const kitSub = table?.kitSubassembly ? new RegExp(table.kitSubassembly) : null;
    const ordered = kitSub ? [...guideOrder.filter(id => inKitSubassembly(relById.get(id), kitSub)), ...guideOrder.filter(id => !inKitSubassembly(relById.get(id), kitSub))] : guideOrder;
    for (const id of ordered) {
      const ref = occurrences[id];
      if (!ref || typeof ref !== 'object') continue;
      const row = templates.get(bomIdentity({ componentId: ref.item }));
      const unit = String(ref.unit || id);
      if (!row || map.has(unit)) continue;
      const name = String(row.name || '');
      const nth = (used.get(name) || 0) + 1;
      const fromKit = supplied.get(name) || 0;
      used.set(name, nth);
      let category: string;
      if (nth <= fromKit) category = 'kit';
      else if (nth <= fromKit + (reused.get(name) || 0)) category = REUSED_CATEGORY;
      else category = remainder.get(name) || String(bomCategoryFor(row, member.material) || '');
      map.set(unit, category);
    }
  }
  unitCategoryMemo = { key, source, manifest, table, map };
  return map;
}

export function bomSections(rows: BomItem[] = currentBomRows()): BomSection[] {
  const labels = [...new Set(rows.map(row => row.section || ''))];
  if (!labels.length) labels.push('');
  const parts = buildParts(), owners = new Map(slots().map(slot => [parts?.find(part => part.project === slotProject(slot))?.label || '', slot]));
  return labels.map(label => {
    const owner = label ? owners.get(label) : undefined, naming = owner ? slotNaming(owner) : guideNaming();
    return { label, categories: bomWithKits(aggregateBom(rows.filter(row => (row.section || '') === label), bomCategoryOrder(naming.source)), naming.cfg, naming) };
  });
}
export const configuredBom = (): Array<[string, BomItem[]]> => bomSections().flatMap(section => section.categories);

export function allFileParts() {
  const seen = new Set<string>(), files: Array<BomItem & { url: string; fileLabel: string }> = [];
  const order = [...new Set(buildSlots().flatMap(slot => bomCategoryOrder(slotNaming(slot).source)))];
  for (const [category, items] of aggregateBom(currentBomRows(), order)) for (const raw of items) {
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
    if (!bomItemLinks(item).length) return;
    const identity = bomIdentity(item);
    if (identity) out.add(identity);
  }));
  return out;
}

export const itemDisplayName = (_category: string, name: string, source?: PartNamesDocument | null) => tablePartName(name, source) || prettyBomName(name);

export function bomShopGroups<T extends BomItem>(items: T[]): Array<[string, T[]]> {
  const names = bomRowNames(items[0]), shopOf = (item: T): string => item.kit || item.donor ? '' : String(partOrdering(String(item.name || ''), bomRowNames(item))?.shop || '');
  if (!items.some(shopOf)) return [['', items]];
  const groups = new Map<string, T[]>([['', []], ...partShops(names).map(s => [s.id, [] as T[]] as [string, T[]])]);
  for (const item of items) groups.get(shopOf(item))?.push(item);
  const shown = (item: T) => itemDisplayName('', String(item.name || ''), bomRowNames(item));
  return [...groups.entries()].filter(([, list]) => list.length > 0).map(([shop, list]) => [shop, [...list].sort((a, b) => shown(a).localeCompare(shown(b), undefined, { numeric: true }))]);
}

export function bomCsv() {
  const quote = (value: unknown) => {
    const raw = String(value == null ? '' : value);
    const text = typeof value === 'string' && (/^[\t\r ]*[=+\-@]|^[\t\r]/.test(raw)) ? '\'' + raw : raw;
    return /[",\n\r]/.test(text) ? '"' + text.replace(/"/g, '""') + '"' : text;
  };
  const groups = configuredBom();
  const unquantified = (row: BomItem) => row.quantity == null && !!row.note;
  const everyRow = groups.flatMap(([, items]) => items.flatMap(item => [item, ...(item.kit?.items || [])]));
  const withNote = everyRow.some(unquantified);
  const withUnit = everyRow.some(r => !!r.unit);
  const withOrdering = everyRow.some(r => !!partOrdering(String(r.name || ''), bomRowNames(r)));
  const withOffer = everyRow.some(r => !r.donor && !!partOrdering(String(r.name || ''), bomRowNames(r))?.url);
  const withProject = everyRow.some(r => !!r.section);
  const withDonor = everyRow.some(r => !!r.donor);
  const header = [...(withProject ? ['Project'] : []), 'Part Name', 'Quantity', 'Category', 'Kit', 'Per Kit', 'Source', ...(withOrdering ? ['Where to buy', ...(withOffer ? ['Seller', 'Offer link', 'Option'] : []), 'Order', 'Specification'] : []), ...(withUnit ? ['Unit'] : []), ...(withNote ? ['Note'] : []), ...(withDonor ? ['Donor'] : [])];
  const lines = [header.map(quote).join(',')];
  const orderingCells = (row: BomItem) => {
    const names = bomRowNames(row), ordering = row.donor ? null : partOrdering(String(row.name || ''), names);
    const offer = withOffer ? [ordering?.seller || '', ordering?.url || '', ordering?.option || ''] : [];
    return [ordering?.shop ? shopDisplayName(ordering.shop, names) : '', ...offer, orderHint(ordering, row.quantity), ordering?.spec || ''];
  };
  const line = (row: BomItem, category: string, kit: string) => lines.push([
    ...(withProject ? [row.section || ''] : []),
    itemDisplayName(category, String(row.name || ''), bomRowNames(row)), row.quantity, categoryDisplayName(category, bomRowNames(row)), kit, row.perKit ?? '', bomItemLinks(row).map(l => l.url).join(' | '),
    ...(withOrdering ? orderingCells(row) : []),
    ...(withUnit ? [row.unit ?? ''] : []),
    ...(withNote ? [unquantified(row) ? row.note : ''] : []),
    ...(withDonor ? [row.donor ?? ''] : [])
  ].map(quote).join(','));
  for (const [category, items] of groups) for (const [, list] of bomShopGroups(items)) for (const item of list) {
    line(item, category, '');
    (item.kit?.items || []).forEach(member => line(member, category, String(item.name || '')));
  }
  return lines.join('\r\n');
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

export function configTxt() {
  const cfg = CONFIGURATION_STATE.treeCfg || {};
  return THEME.name + ' build: ' + (buildConfigLabel(MATRIX_STATE.MAT, cfg) || currentBuildId() || 'Unconfigured') + '\n\n'
    + configChoiceRows(MATRIX_STATE.MAT, cfg).map(row => row.label + ': ' + row.value + '\n').join('');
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
      ...checkOptionalStrings(r, pp, ['occId', 'comp', 'componentId', 'geomId', 'name', 'path', 'sourcePath', 'sec', 'fgroup']),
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
      ...(e.quantity !== undefined && (!Number.isSafeInteger(e.quantity) || Number(e.quantity) <= 0 || e.quantityFrom !== undefined) ? [problemAt(childPath(sPath, 'quantity'), 'must be a positive integer without quantityFrom')] : []),
      ...checkOpt(e, sPath, 'when', (wv, wp) => checkRecordEntries(wv, wp, reqNonEmptyArr))
    ]))
  ]);
}
export function validateBomDocument(doc: unknown): string[] {
  if (Array.isArray(doc)) return checkArrayItems(doc, '', (row, p) => validateBomRow(row, p, false));
  if (!isRecord(doc)) return [problemAt('', 'BOM must be an object or an array of rows')];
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
