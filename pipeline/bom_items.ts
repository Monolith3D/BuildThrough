import fs from 'node:fs';
import path from 'node:path';
import { InputError, NotAnObjectError, WrongTypeError, errorText } from '../server/errors.ts';
import { readText } from '../server/files.ts';
import { compareCodePoints, filledText, isFilled, isObject, kindOf, ownValue, storedText } from '../server/json_value.ts';
import { rulePattern } from '../server/rule_pattern.ts';
import { foldCase, trimText } from '../server/text.ts';
import { objectKeys, parse, plain, setKey } from '../server/storage_json.ts';
import { got } from '../server/checked.ts';

type Dict = Record<string, unknown>;
export const RULES_FILE = 'bom_rules.json';
export const RULES_VERSION = 2;
export const CATEGORY = 'Parts';
export const ANY_BUILD = '*';
const IGNORE_PREFIX = '_';
const ASSEMBLY_ID_PREFIX = 'asm:';
const KIND_PART = 'part';
const KIND_ASSEMBLY = 'assembly';
const EXPORT_SUFFIX = /__[^\n]*(?=\n?$)/g;
const INSTANCE_SUFFIX = /:\p{Nd}+(?=\n?$)/gu;
const SLUG_JUNK = /[^a-z0-9]+/g;

export class BomRulesError extends InputError {}

const nonEmptyStrings = (v: unknown): v is string[] => Array.isArray(v) && v.every(i => typeof i === 'string' && trimText(i) !== '');
const sorted = (values: Iterable<string>): string[] => [...values].sort(compareCodePoints);
const trimmedSet = (values: readonly string[]): Set<string> => new Set(values.map(trimText));
const slugify = (text: string): string => text.toLowerCase().replace(SLUG_JUNK, '-').replace(/^-+|-+$/g, '');
const compileCheck = (pattern: string, what: string): void => {
  try {
    rulePattern(pattern);
  } catch (e) {
    throw new BomRulesError(`category rule ${what} is not a regex: ${errorText(e)}`);
  }
};
const reqStr = (rec: Dict, key: string, msg: string, required = false): string => {
  const v = ownValue(rec, key, '');
  if (typeof v !== 'string' || (required && !trimText(v))) throw new BomRulesError(msg);
  return v;
};
const reqList = (rec: Dict, key: string, msg: string): string[] => {
  const v = ownValue(rec, key, []);
  if (!nonEmptyStrings(v)) throw new BomRulesError(msg);
  return v;
};
const reqNamed = (rec: Dict, key: string): Set<string> => {
  const v = ownValue(rec, key, []);
  if (!Array.isArray(v) || !v.every(i => typeof i === 'string' && trimText(i) && !isIgnoredName(trimText(i)))) {
    throw new BomRulesError(`${key} must be a list of non-empty, non-underscore names`);
  }
  return trimmedSet(v as string[]);
};

class CategoryRule {
  readonly category: string; readonly names: ReadonlySet<string>; readonly namePattern: string; readonly material: string;
  readonly note: string; readonly refines: string; readonly appearance: string; readonly exceptNames: ReadonlySet<string>;
  constructor(f: { category: string; names?: ReadonlySet<string>; namePattern?: string; material?: string; note?: string; refines?: string; appearance?: string; exceptNames?: ReadonlySet<string> }) {
    this.category = f.category;
    this.names = f.names ?? new Set();
    this.namePattern = f.namePattern ?? '';
    this.material = f.material ?? '';
    this.note = f.note ?? '';
    this.refines = f.refines ?? '';
    this.appearance = f.appearance ?? '';
    this.exceptNames = f.exceptNames ?? new Set();
  }
  withNames(names: ReadonlySet<string>): CategoryRule {
    return new CategoryRule({ category: this.category, names, namePattern: this.namePattern, material: this.material, note: this.note, refines: this.refines, appearance: this.appearance, exceptNames: this.exceptNames });
  }
  matches(name: string): boolean {
    return !this.exceptNames.has(name) && (this.names.has(name) || (Boolean(this.namePattern) && rulePattern(this.namePattern).test(name)));
  }
  echo(): Dict {
    const doc: Dict = { cat: this.category };
    if (this.names.size) doc.names = sorted(this.names);
    for (const [k, v] of [['namePattern', this.namePattern], ['material', this.material], ['refines', this.refines], ['appearance', this.appearance]] as const) if (v) doc[k] = v;
    if (this.exceptNames.size) doc.exceptNames = sorted(this.exceptNames);
    return doc;
  }
}

export class CategoryRules {
  readonly default: string; readonly order: readonly string[]; readonly rules: readonly CategoryRule[];
  constructor(f: { default?: string; order?: readonly string[]; rules?: readonly CategoryRule[] } = {}) {
    this.default = f.default ?? '';
    this.order = f.order ?? [];
    this.rules = f.rules ?? [];
  }
  get materials(): string[] { return sorted(new Set(this.rules.filter(r => r.material).map(r => r.material))); }
  categoryFor(name: string, material = ''): string {
    let found = this.default;
    for (const r of this.rules) if (!r.refines && (!r.material || r.material === material) && r.matches(name)) {
      found = r.category;
      break;
    }
    for (const r of this.rules) if (r.refines === found && (!r.material || r.material === material) && r.matches(name)) found = r.category;
    return found;
  }
  resolveAppearances(appearances: Dict): CategoryRules {
    const paths = ['', ...this.materials];
    return new CategoryRules({
      default: this.default, order: this.order,
      rules: this.rules.map(rule => {
        if (!rule.appearance) return rule;
        const test = rulePattern(rule.appearance, true), names = new Set(rule.names);
        for (const name of objectKeys(appearances)) {
          const app = appearances[name];
          if (typeof app === 'string' && test.test(app) && paths.some(m => this.categoryFor(name, m) === rule.refines) && !rule.exceptNames.has(name)) names.add(name);
        }
        return rule.withNames(names);
      }),
    });
  }
  categoriesFor(name: string): Dict {
    const fallback = this.categoryFor(name), out: Dict = { [ANY_BUILD]: fallback };
    for (const m of this.materials) {
      const r = this.categoryFor(name, m);
      if (r !== fallback) setKey(out, m, r);
    }
    return out;
  }
  isEmpty(): boolean { return !this.rules.length && !this.default; }
  static fromDocument(document: unknown): CategoryRules {
    if (document === null || document === undefined) return new CategoryRules();
    if (!isObject(document)) throw new BomRulesError('categories must be an object');
    const fallback = trimText(reqStr(document, 'default', 'categories.default must be a non-empty string', true));
    const order = reqList(document, 'order', 'categories.order must be a list of non-empty strings');
    const rawRules = ownValue(document, 'rules', []);
    if (!Array.isArray(rawRules)) throw new BomRulesError('categories.rules must be a list');
    const rules = rawRules.map(entry => {
      if (!isObject(entry)) throw new BomRulesError('each category rule must be an object');
      const category = trimText(reqStr(entry, 'cat', 'each category rule needs a non-empty cat', true));
      const names = reqList(entry, 'names', 'category rule names must be a list of non-empty strings');
      const namePattern = reqStr(entry, 'namePattern', 'category rule namePattern must be a string');
      if (namePattern) compileCheck(namePattern, 'namePattern');
      const refines = trimText(reqStr(entry, 'refines', 'category rule refines must be a string'));
      const appearance = reqStr(entry, 'appearance', 'category rule appearance must be a string');
      if (appearance) {
        if (!refines) throw new BomRulesError('an appearance test only narrows another rule: it needs refines');
        compileCheck(appearance, 'appearance');
      }
      if (!names.length && !namePattern && !appearance) throw new BomRulesError('a category rule needs names or a namePattern');
      return new CategoryRule({
        category, names: trimmedSet(names), namePattern, refines, appearance,
        material: trimText(reqStr(entry, 'material', 'category rule material must be a string')),
        note: trimText(reqStr(entry, 'note', 'category rule note must be a string')),
        exceptNames: trimmedSet(reqList(entry, 'exceptNames', 'category rule exceptNames must be a list of non-empty strings')),
      });
    });
    const given = new Set([fallback, ...rules.filter(r => !r.refines).map(r => r.category)]);
    const unknown = new Set(rules.filter(r => r.refines && !given.has(r.refines)).map(r => r.refines));
    if (unknown.size) throw new BomRulesError(`a refinement narrows a category no rule gives: ${sorted(unknown).join(', ')}`);
    const ordered = new Set(order);
    const unordered = order.length ? [...new Set([fallback, ...rules.map(r => r.category)])].filter(n => !ordered.has(n)) : [];
    if (unordered.length) throw new BomRulesError(`categories.order is missing: ${sorted(unordered).join(', ')}`);
    return new CategoryRules({ default: fallback, order: [...order], rules });
  }
  echo(): Dict { return { default: this.default, order: [...this.order], rules: this.rules.map(r => r.echo()) }; }
}

class SupplyItem {
  readonly name: string; readonly category: string; readonly when: Record<string, string[]>;
  readonly unit: string; readonly quantity: number | undefined; readonly quantityFrom: string; readonly note: string;
  constructor(f: { name: string; category: string; when?: Record<string, string[]>; unit?: string; quantity?: number | undefined; quantityFrom?: string; note?: string }) {
    this.name = f.name;
    this.category = f.category;
    this.when = f.when ?? {};
    this.unit = f.unit ?? '';
    this.quantity = f.quantity;
    this.quantityFrom = f.quantityFrom ?? '';
    this.note = f.note ?? '';
  }
  static fromDocument(document: unknown): SupplyItem {
    if (!isObject(document)) throw new BomRulesError('each supplies entry must be an object');
    const text = (k: string, req = false): string => trimText(reqStr(document, k, `supplies.${k} must be a ${req ? 'non-empty ' : ''}string`, req));
    const rawWhen = ownValue(document, 'when', {});
    if (!isObject(rawWhen)) throw new BomRulesError('supplies.when must be an object of axis -> accepted codes');
    const when: Record<string, string[]> = {};
    for (const axis of objectKeys(rawWhen)) {
      const codes = rawWhen[axis];
      if (!trimText(axis)) throw new BomRulesError('supplies.when keys must be non-empty axis ids');
      if (!nonEmptyStrings(codes) || !codes.length) throw new BomRulesError(`supplies.when['${axis}'] must be a non-empty list of codes`);
      setKey(when, trimText(axis), sorted(codes.map(trimText)));
    }
    const quantity = document.quantity, quantityFrom = text('quantityFrom');
    if (quantity !== undefined && (typeof quantity !== 'number' || !Number.isSafeInteger(quantity) || quantity <= 0 || quantityFrom)) {
      throw new BomRulesError('supplies.quantity must be a positive integer without quantityFrom');
    }
    return new SupplyItem({ name: text('name', true), category: text('category', true), when, unit: text('unit'), quantity, quantityFrom, note: text('note') });
  }
  echo(): Dict {
    const doc: Dict = { name: this.name, category: this.category };
    const axes = objectKeys(this.when);
    if (axes.length) {
      const when: Dict = {};
      for (const a of sorted(axes)) setKey(when, a, [...(this.when[a] ?? [])]);
      doc.when = when;
    }
    for (const [k, v] of [['unit', this.unit], ['quantityFrom', this.quantityFrom], ['note', this.note]] as const) if (v) doc[k] = v;
    if (this.quantity !== undefined) doc.quantity = this.quantity;
    return doc;
  }
}

interface SeparatePart { readonly container: string; readonly component: string; readonly name: string }

export class BomRules {
  readonly ignoreComponents: ReadonlySet<string>; readonly aliases: Readonly<Record<string, string>>; readonly categories: CategoryRules;
  readonly supplies: readonly SupplyItem[]; readonly version: number; readonly assemblyComponents: ReadonlySet<string>;
  readonly purchasedComponents: ReadonlySet<string>; readonly ignoreContainers: ReadonlySet<string>;
  readonly separateParts: readonly SeparatePart[]; readonly sized: Dict | undefined;

  constructor(f: { ignoreComponents?: ReadonlySet<string>; aliases?: Record<string, string>; categories?: CategoryRules; supplies?: readonly SupplyItem[]; version?: number; assemblyComponents?: ReadonlySet<string>; purchasedComponents?: ReadonlySet<string>; ignoreContainers?: ReadonlySet<string>; separateParts?: readonly SeparatePart[]; sized?: Dict | undefined } = {}) {
    this.ignoreComponents = f.ignoreComponents ?? new Set();
    this.aliases = f.aliases ?? {};
    this.categories = f.categories ?? new CategoryRules();
    this.supplies = f.supplies ?? [];
    this.version = f.version ?? RULES_VERSION;
    this.assemblyComponents = f.assemblyComponents ?? new Set();
    this.purchasedComponents = f.purchasedComponents ?? new Set();
    this.ignoreContainers = f.ignoreContainers ?? new Set();
    this.separateParts = f.separateParts ?? [];
    this.sized = f.sized;
  }

  withCategories(categories: CategoryRules): BomRules {
    return new BomRules({ ignoreComponents: this.ignoreComponents, aliases: { ...this.aliases }, categories, supplies: this.supplies, version: this.version, assemblyComponents: this.assemblyComponents, purchasedComponents: this.purchasedComponents, ignoreContainers: this.ignoreContainers, separateParts: this.separateParts, sized: this.sized });
  }
  alias(name: string): string | undefined {
    return Object.hasOwn(this.aliases, name) ? this.aliases[name] : undefined;
  }

  static fromDocument(document: unknown): BomRules {
    if (document === null || document === undefined) return new BomRules();
    if (!isObject(document)) throw new BomRulesError('bom rules must be an object');
    const version = ownValue(document, 'version', RULES_VERSION);
    if (typeof version !== 'number' || !Number.isInteger(version) || version < 1) throw new BomRulesError('bom rules version must be a positive integer');
    const ignore = reqList(document, 'ignoreComponents', 'ignoreComponents must be a list of non-empty strings');
    const assemblyComponents = reqNamed(document, 'assemblyComponents');
    const purchasedComponents = reqNamed(document, 'purchasedComponents');
    const containers = reqList(document, 'ignoreContainers', 'ignoreContainers must be a list of non-empty strings');
    const aliases = ownValue(document, 'aliases', {});
    if (!isObject(aliases) || !objectKeys(aliases).every(k => {
      const v = aliases[k];
      return trimText(k) && typeof v === 'string' && trimText(v);
    })) {
      throw new BomRulesError('aliases must map non-empty strings to non-empty strings');
    }
    const rawSupplies = ownValue(document, 'supplies', []);
    if (!Array.isArray(rawSupplies)) throw new BomRulesError('supplies must be a list');
    const supplies = rawSupplies.map(e => SupplyItem.fromDocument(e));
    if (new Set(supplies.map(i => i.name)).size !== supplies.length) throw new BomRulesError('two supplies entries carry the same name');
    const aliasMap: Record<string, string> = {};
    for (const k of objectKeys(aliases)) setKey(aliasMap, trimText(k), trimText(aliases[k] as string));
    const rawSeparate = ownValue(document, 'separateParts', []);
    if (!Array.isArray(rawSeparate)) throw new BomRulesError('separateParts must be a list');
    const separateParts: SeparatePart[] = rawSeparate.map(entry => {
      const f = (k: string): string => trimText(reqStr(isObject(entry) ? entry : {}, k, 'each separateParts entry needs a non-empty ' + k, true));
      return { container: f('container'), component: f('component'), name: f('name') };
    });
    if (new Set(separateParts.map(e => e.container + '\0' + e.component)).size !== separateParts.length) {
      throw new BomRulesError('two separateParts entries name the same component in the same container');
    }
    const rawSized = document.sized;
    if (rawSized !== undefined && !isObject(rawSized)) throw new BomRulesError('sized must be an object');
    return new BomRules({
      ignoreComponents: trimmedSet(ignore), aliases: aliasMap, categories: CategoryRules.fromDocument(document.categories),
      supplies, version, assemblyComponents, purchasedComponents, ignoreContainers: trimmedSet(containers),
      separateParts, sized: rawSized ? plain(rawSized) : undefined,
    });
  }

  echo(): Dict {
    const aliases: Dict = {};
    for (const k of sorted(objectKeys(this.aliases))) setKey(aliases, k, this.aliases[k]);
    const doc: Dict = { version: this.version, ignoreComponents: sorted(this.ignoreComponents), aliases };
    if (!this.categories.isEmpty()) doc.categories = this.categories.echo();
    if (this.supplies.length) doc.supplies = this.supplies.map(i => i.echo());
    for (const [k, set] of [['assemblyComponents', this.assemblyComponents], ['purchasedComponents', this.purchasedComponents], ['ignoreContainers', this.ignoreContainers]] as const) {
      if (set.size) doc[k] = sorted(set);
    }
    if (this.separateParts.length) {
      doc.separateParts = [...this.separateParts]
        .sort((a, b) => compareCodePoints(a.container, b.container) || compareCodePoints(a.component, b.component))
        .map(({ container, component, name }) => ({ container, component, name }));
    }
    if (this.sized) doc.sized = structuredClone(this.sized);
    return doc;
  }

  isEmpty(): boolean {
    return !this.ignoreComponents.size && !objectKeys(this.aliases).length && this.categories.isEmpty() && !this.supplies.length
      && !this.assemblyComponents.size && !this.purchasedComponents.size && !this.ignoreContainers.size && !this.separateParts.length && !this.sized;
  }
}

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
const isIgnoredName = (cadName: unknown): boolean => filledText(cadName).startsWith(IGNORE_PREFIX);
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
      identity = isFilled(part.componentId) ? storedText(part.componentId) : (geomId || baseComponentName(comp) || instanceBaseName(part.name));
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
  for (const occId of sorted(occurrences.keys())) {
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
