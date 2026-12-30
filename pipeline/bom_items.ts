import { libraryKey } from '../core/library-parts.ts'
import fs from 'node:fs';
import path from 'node:path';
import { NotAnObjectError, WrongTypeError } from '../server/errors.ts';
import { readText } from '../server/files.ts';
import { compareCodePoints, filledText, isFilled, isObject, kindOf, storedText } from '../server/json_value.ts';
import { ANY_BUILD, BomRules, CategoryRules, isIgnoredName, type SeparatePart } from '../server/bom_rules.ts';
import { foldCase, trimText } from '../server/text.ts';
import { parse, setKey } from '../server/storage_json.ts';
import { got } from '../server/checked.ts';

type Dict = Record<string, unknown>;
export const RULES_FILE = 'bom_rules.json';
export { ANY_BUILD, BomRules, BomRulesError, CategoryRules, RULES_VERSION } from '../server/bom_rules.ts';
export const CATEGORY = 'Parts';
const ASSEMBLY_ID_PREFIX = 'asm:';
const KIND_PART = 'part';
const KIND_ASSEMBLY = 'assembly';
const EXPORT_SUFFIX = /__[^\n]*(?=\n?$)/g;
const INSTANCE_SUFFIX = /:\p{Nd}+(?=\n?$)/gu;
const SLUG_JUNK = /[^a-z0-9]+/g;
const slugify = (text: string): string => text.toLowerCase().replace(SLUG_JUNK, '-').replace(/^-+|-+$/g, '');

export const rulesPathFor = (manifestPath: string): string => path.join(path.dirname(manifestPath), RULES_FILE);

export function loadRules(manifestPath: string): BomRules {
  const rulesPath = rulesPathFor(manifestPath);
  if (!fs.existsSync(rulesPath)) return new BomRules();
  let rules = BomRules.fromDocument(parse(readText(rulesPath)));
  const appearancesPath = path.join(path.dirname(manifestPath), 'appearances.json');
  if (rules.categories.rules.some(r => r.appearance) && fs.existsSync(appearancesPath)) {
    const appearances = parse(readText(appearancesPath));
    if (isObject(appearances)) rules = rules.withCategories(rules.categories.resolveAppearances(appearances));
  }
  return rules;
}

export const rulesFromBomDocument = (doc: unknown): BomRules => (isObject(doc) && isObject(doc.rules) ? BomRules.fromDocument(doc.rules) : new BomRules());
const baseComponentName = (comp: unknown): string => trimText(filledText(comp).replace(EXPORT_SUFFIX, ''));
export const instanceBaseName = (name: unknown): string => trimText(filledText(name).replace(INSTANCE_SUFFIX, ''));
const assemblyIdentity = (containerName: string): string => ASSEMBLY_ID_PREFIX + (slugify(containerName) || 'assembly');
export const displayName = (cadName: string, rules: BomRules): string => {
  const base = baseComponentName(cadName);
  return rules.alias(base) || rules.alias(trimText(cadName)) || base;
};
const partRel = (part: Dict): string[] => Array.isArray(part.rel) && part.rel.length ? part.rel.map(storedText) : (filledText(part.path) ? filledText(part.path).split('+') : []);

export function partIsIgnored(part: Dict, rules: BomRules): boolean {
  const comp = filledText(part.comp), base = baseComponentName(comp);
  return isIgnoredName(comp) || isIgnoredName(base) || [comp, base, instanceBaseName(part.name)].some(c => Boolean(c) && rules.ignoreComponents.has(c));
}

export const inIgnoredContainer = (part: Dict, rules: BomRules): boolean =>
  rules.ignoreContainers.size > 0 && partRel(part).slice(0, -1).some(s => rules.ignoreContainers.has(instanceBaseName(s)));

function separatePartOf(part: Dict, rules: BomRules): SeparatePart | undefined {
  if (!rules.separateParts.length) return undefined;
  const component = baseComponentName(part.comp) || instanceBaseName(part.name);
  for (const container of partRel(part).slice(0, -1).map(instanceBaseName).reverse()) {
    const found = rules.separateParts.find(e => e.container === container && e.component === component);
    if (found) return found;
  }
  return undefined;
}

interface OccurrenceItem {
  readonly occId: string;
  readonly item: string;
  readonly unit: string;
  readonly kind: string
}
export interface BomRow {
  identity: string;
  name: string;
  kind: string;
  componentId: string;
  geomId: string;
  units: Set<string>;
  mergedFrom: string[]
}

function assemblyContainers(parts: Iterable<Dict>, rules: BomRules): Set<string> {
  const leavesOk = new Map<string, boolean>();
  const hasSub = new Set<string>();
  const seen = new Set<string>();
  for (const part of parts) {
    const rel = partRel(part);
    for (let depth = 0; depth < rel.length - 1; depth++) {
      const container = instanceBaseName(rel[depth]);
      seen.add(container);
      if (depth === rel.length - 2) { if (!partIsIgnored(part, rules)) leavesOk.set(container, false); }
      else hasSub.add(container);
    }
  }
  return new Set([...seen].filter(name => name && !isIgnoredName(name) && !hasSub.has(name) && ((leavesOk.get(name) ?? true) || rules.assemblyComponents.has(name))));
}

const mostFrequent = (counts: Map<string, number>, key: (l: string) => string): string | undefined =>
  [...counts].sort((a, b) => (b[1] - a[1]) || compareCodePoints(key(a[0]), key(b[0])) || compareCodePoints(a[0], b[0]))[0]?.[0];

const countInto = (table: Map<string, Map<string, number>>, identity: string, label: string): void => {
  let counts = table.get(identity);
  if (!counts) table.set(identity, counts = new Map<string, number>());
  counts.set(label, (counts.get(label) ?? 0) + 1);
};

function classifyParts(input: Iterable<unknown>, rules: BomRules = new BomRules()): [BomRow[], Map<string, OccurrenceItem>] {
  const parts = [...input].filter(isObject);
  const assemblies = assemblyContainers(parts, rules);
  const rows = new Map<string, BomRow>();
  const labels = new Map<string, Map<string, number>>();
  const geoms = new Map<string, Map<string, number>>();
  const occurrences = new Map<string, OccurrenceItem>();
  parts.forEach((part, index) => {
    if (inIgnoredContainer(part, rules)) return;
    const occId = trimText(filledText(part.occId)), rel = partRel(part);
    let identity: string;
    let unit: string;
    let kind: string;
    let label: string;
    let geomId: string;
    const purchasedDepth = rel.findIndex((seg, d) => d < rel.length - 1 && rules.purchasedComponents.has(instanceBaseName(seg)));
    const assemblyParent = purchasedDepth >= 0 ? instanceBaseName(rel[purchasedDepth]) : partIsIgnored(part, rules) && rel.length >= 2 ? instanceBaseName(rel[rel.length - 2]) : '';
    if (purchasedDepth >= 0 || partIsIgnored(part, rules)) {
      if (purchasedDepth < 0 && (!assemblyParent || !assemblies.has(assemblyParent))) return;
      identity = assemblyIdentity(assemblyParent);
      unit = (purchasedDepth >= 0 ? rel.slice(0, purchasedDepth + 1) : rel.slice(0, -1)).join('+');
      kind = KIND_ASSEMBLY;
      label = displayName(assemblyParent, rules);
      geomId = '';
    } else {
      geomId = filledText(part.geomId);
      const comp = filledText(part.comp);
      const libraryId = trimText(filledText(part.libraryId))
      identity = libraryId ? libraryKey(libraryId)
        : isFilled(part.componentId) ? storedText(part.componentId) : (geomId || baseComponentName(comp) || instanceBaseName(part.name))
      unit = rel.length ? rel.join('+') : (occId || `part:${index}`);
      kind = KIND_PART;
      label = displayName(comp || instanceBaseName(part.name), rules);
      const separate = separatePartOf(part, rules);
      if (separate) {
        identity += '@' + slugify(separate.container);
        label = separate.name;
      }
    }
    let row = rows.get(identity);
    if (!row) rows.set(identity, row = { identity, name: label, kind, componentId: identity, geomId, units: new Set(), mergedFrom: [] });
    row.units.add(unit);
    countInto(labels, identity, label);
    if (geomId) countInto(geoms, identity, geomId);
    if (occId) occurrences.set(occId, { occId, item: identity, unit, kind });
  });
  for (const [identity, row] of rows) {
    const best = mostFrequent(labels.get(identity) ?? new Map<string, number>(), foldCase);
    if (best !== undefined) row.name = best;
    const geomBest = mostFrequent(geoms.get(identity) ?? new Map<string, number>(), l => l);
    if (geomBest !== undefined) row.geomId = geomBest;
  }
  const byName = new Map<string, BomRow[]>();
  for (const row of rows.values()) {
    if (row.identity.startsWith('part:')) continue
    const key = row.kind + '\0' + foldCase(row.name), g = byName.get(key);
    if (g) g.push(row); else byName.set(key, [row]);
  }
  for (const group of byName.values()) {
    if (group.length < 2) continue;
    group.sort((a, b) => (b.units.size - a.units.size) || compareCodePoints(a.identity, b.identity));
    const [survivor, ...folded] = group as [BomRow, ...BomRow[]];
    for (const row of folded) {
      for (const u of row.units) survivor.units.add(u);
      survivor.mergedFrom.push(row.identity);
      if (!survivor.geomId && row.geomId) survivor.geomId = row.geomId;
      rows.delete(row.identity);
    }
    survivor.mergedFrom.sort(compareCodePoints);
    const foldedIds = new Set(survivor.mergedFrom);
    for (const [occId, entry] of occurrences) if (foldedIds.has(entry.item)) occurrences.set(occId, { ...entry, item: survivor.identity });
  }
  return [[...rows.values()].sort((a, b) => compareCodePoints(foldCase(a.name), foldCase(b.name)) || compareCodePoints(a.componentId, b.componentId)), occurrences];
}

export function bomItemsDocument(parts: Iterable<unknown>, rules: BomRules = new BomRules()): Dict {
  const [rows, occurrences] = classifyParts(parts, rules), occurrenceDoc: Dict = {};
  for (const occId of [...occurrences.keys()].sort(compareCodePoints)) {
    const e = got(occurrences, occId);
    setKey(occurrenceDoc, occId, e.kind === KIND_ASSEMBLY ? { item: e.item, unit: e.unit } : { item: e.item });
  }
  return {
    schemaVersion: 2,
    data: rows.map(row => ({
      name: row.name, category: CATEGORY, quantity: row.units.size, componentId: row.componentId, geomId: row.geomId, kind: row.kind,
      ...(!rules.categories.isEmpty() ? { categories: rules.categories.categoriesFor(row.name) } : {}),
      ...(row.mergedFrom.length ? { mergedFrom: [...row.mergedFrom] } : {}),
    })),
    occurrences: occurrenceDoc,
    rules: rules.echo(),
  };
}

export function uncategorisedRows(document: unknown): string[] {
  if (!isObject(document)) return [];
  let categoriesDoc: unknown = null;
  if (isFilled(document.rules)) {
    if (!isObject(document.rules)) throw new NotAnObjectError(`expected an object, got ${kindOf(document.rules)}`);
    categoriesDoc = document.rules.categories;
  }
  if (CategoryRules.fromDocument(categoriesDoc).isEmpty()) return [];
  const data = document.data, rows = Array.isArray(data) ? data : data instanceof Set ? [...data] : [];
  if (!Array.isArray(data) && !(data instanceof Set) && isFilled(data) && !isObject(data) && typeof data !== 'string') {
    throw new WrongTypeError(`expected an array, object or string, got ${kindOf(data)}`);
  }
  return rows.filter(r => isObject(r) && (!isObject(r.categories) || !isFilled(r.categories[ANY_BUILD]))).map(r => filledText((r as Dict).name));
}
