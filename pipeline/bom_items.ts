#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { InputError, NotAnObjectError, WrongTypeError, errorText } from '../server/errors.ts';
import { readText } from '../server/files.ts';
import { compareCodePoints, filledText, isFilled, isObject, kindOf, ownValue, storedText } from '../server/json_value.ts';
import { rulePattern } from '../server/rule_pattern.ts';
import { foldCase, trimText } from '../server/text.ts';
import { objectKeys, parse, setKey } from '../server/storage_json.ts';
import { got } from '../server/checked.ts';

type Dict = Record<string, unknown>;

export const RULES_FILE = 'bom_rules.json';
export const RULES_VERSION = 2;
export const IGNORE_PREFIX = '_';
export const ASSEMBLY_ID_PREFIX = 'asm:';
export const CATEGORY = 'Parts';
export const KIND_PART = 'part';
export const KIND_ASSEMBLY = 'assembly';
export const ANY_BUILD = '*';

const EXPORT_SUFFIX = /__[^\n]*(?=\n?$)/g;
const INSTANCE_SUFFIX = /:\p{Nd}+(?=\n?$)/gu;
const SLUG_JUNK = /[^a-z0-9]+/g;

export class BomRulesError extends InputError {}

function nonEmptyStrings(value: unknown): value is string[] {
  return Array.isArray(value) && value.every(item => typeof item === 'string' && trimText(item) !== '');
}

function compileCheck(pattern: string, what: string): void {
  try {
    rulePattern(pattern);
  } catch (error) {
    throw new BomRulesError(`category rule ${what} is not a regex: ${errorText(error)}`);
  }
}

export class CategoryRule {
  readonly category: string;
  readonly names: ReadonlySet<string>;
  readonly namePattern: string;
  readonly material: string;
  readonly note: string;
  readonly refines: string;
  readonly appearance: string;
  readonly exceptNames: ReadonlySet<string>;

  constructor(fields: { category: string; names?: ReadonlySet<string>; namePattern?: string; material?: string; note?: string; refines?: string; appearance?: string; exceptNames?: ReadonlySet<string> }) {
    this.category = fields.category;
    this.names = fields.names ?? new Set();
    this.namePattern = fields.namePattern ?? '';
    this.material = fields.material ?? '';
    this.note = fields.note ?? '';
    this.refines = fields.refines ?? '';
    this.appearance = fields.appearance ?? '';
    this.exceptNames = fields.exceptNames ?? new Set();
  }

  withNames(names: ReadonlySet<string>): CategoryRule {
    return new CategoryRule({ category: this.category, names, namePattern: this.namePattern, material: this.material, note: this.note, refines: this.refines, appearance: this.appearance, exceptNames: this.exceptNames });
  }

  matches(name: string): boolean {
    if (this.exceptNames.has(name)) return false;
    if (this.names.size && this.names.has(name)) return true;
    return Boolean(this.namePattern) && rulePattern(this.namePattern).test(name);
  }

  echo(): Dict {
    const document: Dict = { cat: this.category };
    if (this.names.size) document.names = [...this.names].sort(compareCodePoints);
    if (this.namePattern) document.namePattern = this.namePattern;
    if (this.material) document.material = this.material;
    if (this.refines) document.refines = this.refines;
    if (this.appearance) document.appearance = this.appearance;
    if (this.exceptNames.size) document.exceptNames = [...this.exceptNames].sort(compareCodePoints);
    return document;
  }
}

export class CategoryRules {
  readonly default: string;
  readonly order: readonly string[];
  readonly rules: readonly CategoryRule[];

  constructor(fields: { default?: string; order?: readonly string[]; rules?: readonly CategoryRule[] } = {}) {
    this.default = fields.default ?? '';
    this.order = fields.order ?? [];
    this.rules = fields.rules ?? [];
  }

  get materials(): string[] {
    return [...new Set(this.rules.filter(rule => rule.material).map(rule => rule.material))].sort(compareCodePoints);
  }

  categoryFor(name: string, material = ''): string {
    let found = this.default;
    for (const rule of this.rules) {
      if (rule.refines || (rule.material && rule.material !== material)) continue;
      if (rule.matches(name)) {
        found = rule.category;
        break;
      }
    }
    for (const rule of this.rules) {
      if (!rule.refines || rule.refines !== found) continue;
      if (rule.material && rule.material !== material) continue;
      if (rule.matches(name)) found = rule.category;
    }
    return found;
  }

  resolveAppearances(appearances: Dict): CategoryRules {
    const paths = ['', ...this.materials];
    const resolved = this.rules.map(rule => {
      if (!rule.appearance) return rule;
      const test = rulePattern(rule.appearance, true);
      const names = new Set(rule.names);
      for (const name of objectKeys(appearances)) {
        const appearance = appearances[name];
        if (typeof appearance === 'string' && test.test(appearance)
          && paths.some(material => this.categoryFor(name, material) === rule.refines)
          && !rule.exceptNames.has(name)) names.add(name);
      }
      return rule.withNames(names);
    });
    return new CategoryRules({ default: this.default, order: this.order, rules: resolved });
  }

  categoriesFor(name: string): Dict {
    const fallback = this.categoryFor(name);
    const out: Dict = { [ANY_BUILD]: fallback };
    for (const material of this.materials) {
      const resolved = this.categoryFor(name, material);
      if (resolved !== fallback) setKey(out, material, resolved);
    }
    return out;
  }

  isEmpty(): boolean {
    return !this.rules.length && !this.default;
  }

  static fromDocument(document: unknown): CategoryRules {
    if (document === null || document === undefined) return new CategoryRules();
    if (!isObject(document)) throw new BomRulesError('categories must be an object');
    const fallback = ownValue(document, 'default', '');
    if (typeof fallback !== 'string' || !trimText(fallback)) throw new BomRulesError('categories.default must be a non-empty string');
    const order = ownValue(document, 'order', []);
    if (!nonEmptyStrings(order)) throw new BomRulesError('categories.order must be a list of non-empty strings');
    const rawRules = ownValue(document, 'rules', []);
    if (!Array.isArray(rawRules)) throw new BomRulesError('categories.rules must be a list');
    const rules: CategoryRule[] = [];
    for (const entry of rawRules) {
      if (!isObject(entry)) throw new BomRulesError('each category rule must be an object');
      const category = ownValue(entry, 'cat', '');
      if (typeof category !== 'string' || !trimText(category)) throw new BomRulesError('each category rule needs a non-empty cat');
      const names = ownValue(entry, 'names', []);
      if (!nonEmptyStrings(names)) throw new BomRulesError('category rule names must be a list of non-empty strings');
      const pattern = ownValue(entry, 'namePattern', '');
      if (typeof pattern !== 'string') throw new BomRulesError('category rule namePattern must be a string');
      if (pattern) compileCheck(pattern, 'namePattern');
      const refines = ownValue(entry, 'refines', '');
      if (typeof refines !== 'string') throw new BomRulesError('category rule refines must be a string');
      const appearance = ownValue(entry, 'appearance', '');
      if (typeof appearance !== 'string') throw new BomRulesError('category rule appearance must be a string');
      if (appearance) {
        if (!trimText(refines)) throw new BomRulesError('an appearance test only narrows another rule: it needs refines');
        compileCheck(appearance, 'appearance');
      }
      if (!names.length && !pattern && !appearance) throw new BomRulesError('a category rule needs names or a namePattern');
      const material = ownValue(entry, 'material', '');
      if (typeof material !== 'string') throw new BomRulesError('category rule material must be a string');
      const note = ownValue(entry, 'note', '');
      if (typeof note !== 'string') throw new BomRulesError('category rule note must be a string');
      const exceptNames = ownValue(entry, 'exceptNames', []);
      if (!nonEmptyStrings(exceptNames)) throw new BomRulesError('category rule exceptNames must be a list of non-empty strings');
      rules.push(new CategoryRule({
        category: trimText(category),
        names: new Set(names.map(name => trimText(name))),
        namePattern: pattern,
        material: trimText(material),
        note: trimText(note),
        refines: trimText(refines),
        appearance,
        exceptNames: new Set(exceptNames.map(name => trimText(name))),
      }));
    }
    const given = new Set(rules.filter(rule => !rule.refines).map(rule => rule.category));
    given.add(trimText(fallback));
    const unknown = new Set(rules.filter(rule => rule.refines && !given.has(rule.refines)).map(rule => rule.refines));
    if (unknown.size) throw new BomRulesError(`a refinement narrows a category no rule gives: ${[...unknown].sort(compareCodePoints).join(', ')}`);
    const known = new Set(rules.map(rule => rule.category));
    known.add(trimText(fallback));
    const ordered = new Set(order);
    const unordered = order.length ? [...known].filter(name => !ordered.has(name)) : [];
    if (unordered.length) throw new BomRulesError(`categories.order is missing: ${[...unordered].sort(compareCodePoints).join(', ')}`);
    return new CategoryRules({ default: trimText(fallback), order: [...order], rules });
  }

  echo(): Dict {
    return { default: this.default, order: [...this.order], rules: this.rules.map(rule => rule.echo()) };
  }
}

export class SupplyItem {
  readonly name: string;
  readonly category: string;
  readonly when: Record<string, string[]>;
  readonly unit: string;
  readonly quantity: number | undefined;
  readonly quantityFrom: string;
  readonly note: string;

  constructor(fields: { name: string; category: string; when?: Record<string, string[]>; unit?: string; quantity?: number | undefined; quantityFrom?: string; note?: string }) {
    this.name = fields.name;
    this.category = fields.category;
    this.when = fields.when ?? {};
    this.unit = fields.unit ?? '';
    this.quantity = fields.quantity;
    this.quantityFrom = fields.quantityFrom ?? '';
    this.note = fields.note ?? '';
  }

  static fromDocument(document: unknown): SupplyItem {
    if (!isObject(document)) throw new BomRulesError('each supplies entry must be an object');
    const record = document;
    const text = (key: string, required = false): string => {
      const value = ownValue(record, key, '');
      if (typeof value !== 'string' || (required && !trimText(value))) {
        throw new BomRulesError(required ? 'supplies.' + key + ' must be a non-empty string' : 'supplies.' + key + ' must be a string');
      }
      return trimText(value);
    };
    const rawWhen = ownValue(record, 'when', {});
    if (!isObject(rawWhen)) throw new BomRulesError('supplies.when must be an object of axis -> accepted codes');
    const when: Record<string, string[]> = {};
    for (const axis of objectKeys(rawWhen)) {
      const codes = rawWhen[axis];
      if (!trimText(axis)) throw new BomRulesError('supplies.when keys must be non-empty axis ids');
      if (!nonEmptyStrings(codes) || !codes.length) throw new BomRulesError("supplies.when['" + axis + "'] must be a non-empty list of codes");
      setKey(when, trimText(axis), codes.map(code => trimText(code)).sort(compareCodePoints));
    }
    const quantity = record.quantity;
    const quantityFrom = text('quantityFrom');
    if (quantity !== undefined && (typeof quantity !== 'number' || !Number.isSafeInteger(quantity) || quantity <= 0 || quantityFrom)) {
      throw new BomRulesError('supplies.quantity must be a positive integer without quantityFrom');
    }
    return new SupplyItem({
      name: text('name', true),
      category: text('category', true),
      when,
      unit: text('unit'),
      quantity,
      quantityFrom,
      note: text('note'),
    });
  }

  echo(): Dict {
    const document: Dict = { name: this.name, category: this.category };
    const axes = objectKeys(this.when);
    if (axes.length) {
      const when: Dict = {};
      for (const axis of [...axes].sort(compareCodePoints)) setKey(when, axis, [...(this.when[axis] ?? [])]);
      document.when = when;
    }
    for (const [key, value] of [['unit', this.unit], ['quantityFrom', this.quantityFrom], ['note', this.note]] as const) {
      if (value) document[key] = value;
    }
    if (this.quantity !== undefined) document.quantity = this.quantity;
    return document;
  }
}

export interface SeparatePart { readonly container: string; readonly component: string; readonly name: string }

function sizedRules(value: unknown): Dict | null {
  if (value === null || value === undefined) return null;
  if (!isObject(value) || !isObject(value['at'])) throw new BomRulesError('sized must be an object with an at size');
  return value;
}

export class BomRules {
  readonly ignoreComponents: ReadonlySet<string>;
  readonly aliases: Readonly<Record<string, string>>;
  readonly categories: CategoryRules;
  readonly supplies: readonly SupplyItem[];
  readonly version: number;
  readonly assemblyComponents: ReadonlySet<string>;
  readonly purchasedComponents: ReadonlySet<string>;
  readonly ignoreContainers: ReadonlySet<string>;
  readonly sized: Dict | null;
  readonly separateParts: readonly SeparatePart[];

  constructor(fields: { ignoreComponents?: ReadonlySet<string>; aliases?: Record<string, string>; categories?: CategoryRules; supplies?: readonly SupplyItem[]; version?: number; assemblyComponents?: ReadonlySet<string>; purchasedComponents?: ReadonlySet<string>; ignoreContainers?: ReadonlySet<string>; separateParts?: readonly SeparatePart[]; sized?: Dict | null } = {}) {
    this.ignoreComponents = fields.ignoreComponents ?? new Set();
    this.aliases = fields.aliases ?? {};
    this.categories = fields.categories ?? new CategoryRules();
    this.supplies = fields.supplies ?? [];
    this.version = fields.version ?? RULES_VERSION;
    this.assemblyComponents = fields.assemblyComponents ?? new Set();
    this.purchasedComponents = fields.purchasedComponents ?? new Set();
    this.ignoreContainers = fields.ignoreContainers ?? new Set();
    this.sized = fields.sized ?? null;
    this.separateParts = fields.separateParts ?? [];
  }

  withCategories(categories: CategoryRules): BomRules {
    return new BomRules({ ignoreComponents: this.ignoreComponents, aliases: { ...this.aliases }, categories, supplies: this.supplies, version: this.version, assemblyComponents: this.assemblyComponents, purchasedComponents: this.purchasedComponents, ignoreContainers: this.ignoreContainers, separateParts: this.separateParts, sized: this.sized });
  }

  alias(name: string): string | undefined {
    return Object.prototype.hasOwnProperty.call(this.aliases, name) ? this.aliases[name] : undefined;
  }

  static fromDocument(document: unknown): BomRules {
    if (document === null || document === undefined) return new BomRules();
    if (!isObject(document)) throw new BomRulesError('bom rules must be an object');
    const version = ownValue(document, 'version', RULES_VERSION);
    if (typeof version !== 'number' || !Number.isInteger(version) || version < 1) throw new BomRulesError('bom rules version must be a positive integer');
    const ignore = ownValue(document, 'ignoreComponents', []);
    if (!nonEmptyStrings(ignore)) throw new BomRulesError('ignoreComponents must be a list of non-empty strings');
    const assemblies = ownValue(document, 'assemblyComponents', []);
    if (!Array.isArray(assemblies) || !assemblies.every(item => typeof item === 'string' && trimText(item) && !isIgnoredName(trimText(item)))) {
      throw new BomRulesError('assemblyComponents must be a list of non-empty, non-underscore names');
    }
    const aliases = ownValue(document, 'aliases', {});
    const purchased = ownValue(document, 'purchasedComponents', []);
    if (!Array.isArray(purchased) || !purchased.every(item => typeof item === 'string' && trimText(item) && !isIgnoredName(trimText(item)))) {
      throw new BomRulesError('purchasedComponents must be a list of non-empty, non-underscore names');
    }
    const containers = ownValue(document, 'ignoreContainers', []);
    if (!nonEmptyStrings(containers)) throw new BomRulesError('ignoreContainers must be a list of non-empty strings');
    if (!isObject(aliases) || !objectKeys(aliases).every(key => { const value = aliases[key]; return trimText(key) && typeof value === 'string' && trimText(value); })) {
      throw new BomRulesError('aliases must map non-empty strings to non-empty strings');
    }
    const rawSupplies = ownValue(document, 'supplies', []);
    if (!Array.isArray(rawSupplies)) throw new BomRulesError('supplies must be a list');
    const supplies = rawSupplies.map(entry => SupplyItem.fromDocument(entry));
    const names = supplies.map(item => item.name);
    if (new Set(names).size !== names.length) throw new BomRulesError('two supplies entries carry the same name');
    const aliasMap: Record<string, string> = {};
    for (const key of objectKeys(aliases)) setKey(aliasMap, trimText(key), trimText(aliases[key] as string));
    const rawSeparate = ownValue(document, 'separateParts', []);
    if (!Array.isArray(rawSeparate)) throw new BomRulesError('separateParts must be a list');
    const separateParts: SeparatePart[] = rawSeparate.map(entry => {
      const field = (key: string): string => {
        const value = isObject(entry) ? ownValue(entry, key, '') : '';
        if (typeof value !== 'string' || !trimText(value)) throw new BomRulesError('each separateParts entry needs a non-empty ' + key);
        return trimText(value);
      };
      return { container: field('container'), component: field('component'), name: field('name') };
    });
    const separateKeys = separateParts.map(entry => entry.container + '\u{0}' + entry.component);
    if (new Set(separateKeys).size !== separateKeys.length) throw new BomRulesError('two separateParts entries name the same component in the same container');
    return new BomRules({
      ignoreComponents: new Set(ignore.map(name => trimText(name))),
      aliases: aliasMap,
      categories: CategoryRules.fromDocument(document.categories),
      supplies,
      version,
      assemblyComponents: new Set((assemblies as string[]).map(name => trimText(name))),
      purchasedComponents: new Set((purchased as string[]).map(name => trimText(name))),
      ignoreContainers: new Set(containers.map(name => trimText(name))),
      separateParts,
      sized: sizedRules(ownValue(document, 'sized', null)),
    });
  }

  echo(): Dict {
    const aliases: Dict = {};
    for (const key of objectKeys(this.aliases).sort(compareCodePoints)) setKey(aliases, key, this.aliases[key]);
    const document: Dict = { version: this.version, ignoreComponents: [...this.ignoreComponents].sort(compareCodePoints), aliases };
    if (!this.categories.isEmpty()) document.categories = this.categories.echo();
    if (this.supplies.length) document.supplies = this.supplies.map(item => item.echo());
    if (this.assemblyComponents.size) document.assemblyComponents = [...this.assemblyComponents].sort(compareCodePoints);
    if (this.purchasedComponents.size) document.purchasedComponents = [...this.purchasedComponents].sort(compareCodePoints);
    if (this.ignoreContainers.size) document.ignoreContainers = [...this.ignoreContainers].sort(compareCodePoints);
    if (this.sized) document.sized = this.sized;
    if (this.separateParts.length) {
      document.separateParts = [...this.separateParts]
        .sort((a, b) => compareCodePoints(a.container, b.container) || compareCodePoints(a.component, b.component))
        .map(entry => ({ container: entry.container, component: entry.component, name: entry.name }));
    }
    return document;
  }

  isEmpty(): boolean {
    return !this.ignoreComponents.size && !objectKeys(this.aliases).length
      && this.categories.isEmpty() && !this.supplies.length && !this.assemblyComponents.size && !this.purchasedComponents.size && !this.ignoreContainers.size
      && !this.separateParts.length && !this.sized;
  }
}

export function rulesPathFor(manifestPath: string): string {
  return path.join(path.dirname(manifestPath), RULES_FILE);
}

export function loadRules(manifestPath: string): BomRules {
  const rulesPath = rulesPathFor(manifestPath);
  if (!fs.existsSync(rulesPath)) return new BomRules();
  let rules = BomRules.fromDocument(parse(readText(rulesPath)));
  const appearancesPath = path.join(path.dirname(manifestPath), 'appearances.json');
  if (rules.categories.rules.some(rule => rule.appearance) && fs.existsSync(appearancesPath)) {
    const appearances = parse(readText(appearancesPath));
    if (isObject(appearances)) rules = rules.withCategories(rules.categories.resolveAppearances(appearances));
  }
  return rules;
}

export function rulesFromBomDocument(document: unknown): BomRules {
  if (isObject(document) && isObject(document.rules)) return BomRules.fromDocument(document.rules);
  return new BomRules();
}

export function baseComponentName(comp: unknown): string {
  return trimText(filledText(comp).replace(EXPORT_SUFFIX, ''));
}

export function instanceBaseName(name: unknown): string {
  return trimText(filledText(name).replace(INSTANCE_SUFFIX, ''));
}

function stripDashes(text: string): string {
  return text.replace(/^-+|-+$/g, '');
}

export function assemblyIdentity(containerName: string): string {
  const slug = stripDashes(containerName.toLowerCase().replace(SLUG_JUNK, '-'));
  return ASSEMBLY_ID_PREFIX + (slug || 'assembly');
}

export function displayName(cadName: string, rules: BomRules): string {
  const base = baseComponentName(cadName);
  return rules.alias(base) || rules.alias(trimText(cadName)) || base;
}

export function isIgnoredName(cadName: unknown): boolean {
  return filledText(cadName).startsWith(IGNORE_PREFIX);
}

export function partIsIgnored(part: Dict, rules: BomRules): boolean {
  const comp = filledText(part.comp);
  const base = baseComponentName(comp);
  if (isIgnoredName(comp) || isIgnoredName(base)) return true;
  const candidates = [comp, base, instanceBaseName(part.name)].filter(Boolean);
  return candidates.some(candidate => rules.ignoreComponents.has(candidate));
}

export function inIgnoredContainer(part: Dict, rules: BomRules): boolean {
  return rules.ignoreContainers.size > 0 && partRel(part).slice(0, -1).some(segment => rules.ignoreContainers.has(instanceBaseName(segment)));
}

export function separatePartOf(part: Dict, rules: BomRules): SeparatePart | undefined {
  if (!rules.separateParts.length) return undefined;
  const component = baseComponentName(part.comp) || instanceBaseName(part.name);
  const containers = partRel(part).slice(0, -1).map(segment => instanceBaseName(segment)).reverse();
  for (const container of containers) {
    const found = rules.separateParts.find(entry => entry.container === container && entry.component === component);
    if (found) return found;
  }
  return undefined;
}

export function partRel(part: Dict): string[] {
  const rel = part.rel;
  if (Array.isArray(rel) && rel.length) return rel.map(segment => storedText(segment));
  const text = filledText(part.path);
  if (text) return text.split('+');
  return [];
}

export interface OccurrenceItem {
  readonly occId: string;
  readonly item: string;
  readonly unit: string;
  readonly kind: string;
}

export interface BomRow {
  identity: string;
  name: string;
  kind: string;
  componentId: string;
  geomId: string;
  units: Set<string>;
  mergedFrom: string[];
}

export function assemblyContainers(parts: Iterable<Dict>, rules: BomRules): Set<string> {
  const leavesOk = new Map<string, boolean>();
  const hasSub = new Set<string>();
  const seen = new Set<string>();
  for (const part of parts) {
    const rel = partRel(part);
    for (let depth = 0; depth < rel.length - 1; depth += 1) {
      const container = instanceBaseName(rel[depth]);
      seen.add(container);
      if (depth === rel.length - 2) {
        if (!partIsIgnored(part, rules)) leavesOk.set(container, false);
      } else {
        hasSub.add(container);
      }
    }
  }
  return new Set([...seen].filter(name => name && !isIgnoredName(name) && !hasSub.has(name)
    && ((leavesOk.get(name) ?? true) || rules.assemblyComponents.has(name))));
}

function mostFrequent(counts: Map<string, number>, key: (label: string) => string): string | undefined {
  const entries = [...counts];
  entries.sort((a, b) => (b[1] - a[1]) || compareCodePoints(key(a[0]), key(b[0])) || compareCodePoints(a[0], b[0]));
  return entries[0]?.[0];
}

function countInto(table: Map<string, Map<string, number>>, identity: string, label: string): void {
  let counts = table.get(identity);
  if (!counts) {
    counts = new Map();
    table.set(identity, counts);
  }
  counts.set(label, (counts.get(label) ?? 0) + 1);
}

export function classifyParts(input: Iterable<unknown>, rules: BomRules = new BomRules()): [BomRow[], Map<string, OccurrenceItem>] {
  const parts = [...input].filter(isObject);
  const assemblies = assemblyContainers(parts, rules);
  const rows = new Map<string, BomRow>();
  const labels = new Map<string, Map<string, number>>();
  const geoms = new Map<string, Map<string, number>>();
  const occurrences = new Map<string, OccurrenceItem>();
  parts.forEach((part, index) => {
    const occId = trimText(filledText(part.occId));
    const rel = partRel(part);
    let identity: string, unit: string, kind: string, label: string, geomId: string;
    if (inIgnoredContainer(part, rules)) return;
    const purchasedDepth = rel.findIndex((segment, depth) => depth < rel.length - 1
      && rules.purchasedComponents.has(instanceBaseName(segment)));
    if (purchasedDepth >= 0) {
      const parent = instanceBaseName(rel[purchasedDepth]);
      identity = assemblyIdentity(parent);
      unit = rel.slice(0, purchasedDepth + 1).join('+');
      kind = KIND_ASSEMBLY;
      label = displayName(parent, rules);
      geomId = '';
    } else if (partIsIgnored(part, rules)) {
      const parent = rel.length >= 2 ? instanceBaseName(rel[rel.length - 2]) : '';
      if (!parent || !assemblies.has(parent)) return;
      identity = assemblyIdentity(parent);
      unit = rel.slice(0, -1).join('+');
      kind = KIND_ASSEMBLY;
      label = displayName(parent, rules);
      geomId = '';
    } else {
      geomId = filledText(part.geomId);
      const comp = filledText(part.comp);
      const componentId = part.componentId;
      identity = isFilled(componentId) ? storedText(componentId) : (geomId || baseComponentName(comp) || instanceBaseName(part.name));
      unit = rel.length ? rel.join('+') : (occId || `part:${index}`);
      kind = KIND_PART;
      label = displayName(comp || instanceBaseName(part.name), rules);
      const separate = separatePartOf(part, rules);
      if (separate) {
        identity = identity + '@' + stripDashes(separate.container.toLowerCase().replace(SLUG_JUNK, '-'));
        label = separate.name;
      }
    }
    let row = rows.get(identity);
    if (row === undefined) {
      row = { identity, name: label, kind, componentId: identity, geomId, units: new Set(), mergedFrom: [] };
      rows.set(identity, row);
    }
    row.units.add(unit);
    countInto(labels, identity, label);
    if (geomId) countInto(geoms, identity, geomId);
    if (occId) occurrences.set(occId, { occId, item: identity, unit, kind });
  });
  for (const [identity, row] of rows) {
    const best = mostFrequent(labels.get(identity) ?? new Map<string, number>(), foldCase);
    if (best !== undefined) row.name = best;
    const geomBest = mostFrequent(geoms.get(identity) ?? new Map<string, number>(), label => label);
    if (geomBest !== undefined) row.geomId = geomBest;
  }
  foldSameNameRows(rows, occurrences);
  const ordered = [...rows.values()].sort((a, b) => compareCodePoints(foldCase(a.name), foldCase(b.name)) || compareCodePoints(a.componentId, b.componentId));
  return [ordered, occurrences];
}

export function foldSameNameRows(rows: Map<string, BomRow>, occurrences: Map<string, OccurrenceItem>): void {
  const byName = new Map<string, BomRow[]>();
  for (const row of rows.values()) {
    const key = row.kind + '\u{0}' + foldCase(row.name);
    const group = byName.get(key);
    if (group) group.push(row);
    else byName.set(key, [row]);
  }
  for (const group of byName.values()) {
    if (group.length < 2) continue;
    group.sort((a, b) => (b.units.size - a.units.size) || compareCodePoints(a.identity, b.identity));
    const [survivor, ...folded] = group as [BomRow, ...BomRow[]];
    for (const row of folded) {
      for (const unit of row.units) survivor.units.add(unit);
      survivor.mergedFrom.push(row.identity);
      if (!survivor.geomId && row.geomId) survivor.geomId = row.geomId;
      rows.delete(row.identity);
    }
    survivor.mergedFrom.sort(compareCodePoints);
    const foldedIds = new Set(survivor.mergedFrom);
    for (const [occId, entry] of occurrences) {
      if (foldedIds.has(entry.item)) occurrences.set(occId, { occId: entry.occId, item: survivor.identity, unit: entry.unit, kind: entry.kind });
    }
  }
}

export function rowDocument(row: BomRow, rules: BomRules = new BomRules()): Dict {
  const document: Dict = {
    name: row.name,
    category: CATEGORY,
    quantity: row.units.size,
    componentId: row.componentId,
    geomId: row.geomId,
    kind: row.kind,
  };
  const categories = rules.categories;
  if (!categories.isEmpty()) document.categories = categories.categoriesFor(row.name);
  if (row.mergedFrom.length) document.mergedFrom = [...row.mergedFrom];
  return document;
}

export function occurrenceDocument(entry: OccurrenceItem): Dict {
  if (entry.kind === KIND_ASSEMBLY) return { item: entry.item, unit: entry.unit };
  return { item: entry.item };
}

export function bomItemsDocument(parts: Iterable<unknown>, rules: BomRules = new BomRules()): Dict {
  const [rows, occurrences] = classifyParts(parts, rules);
  const occurrenceDoc: Dict = {};
  for (const occId of [...occurrences.keys()].sort(compareCodePoints)) setKey(occurrenceDoc, occId, occurrenceDocument(got(occurrences, occId)));
  return {
    schemaVersion: 2,
    data: rows.map(row => rowDocument(row, rules)),
    occurrences: occurrenceDoc,
    rules: rules.echo(),
  };
}

export function uncategorisedRows(document: unknown): string[] {
  if (!isObject(document)) return [];
  const rulesDoc = document.rules;
  let categoriesDoc: unknown = null;
  if (isFilled(rulesDoc)) {
    if (!isObject(rulesDoc)) throw new NotAnObjectError(`expected an object, got ${kindOf(rulesDoc)}`);
    categoriesDoc = rulesDoc.categories;
  }
  const categories = CategoryRules.fromDocument(categoriesDoc);
  if (categories.isEmpty()) return [];
  const data = document.data;
  let rows: unknown[] = [];
  if (Array.isArray(data)) rows = data;
  else if (data instanceof Set) rows = [...data];
  else if (isFilled(data) && !isObject(data) && typeof data !== 'string') {
    throw new WrongTypeError(`expected an array, object or string, got ${kindOf(data)}`);
  }
  const out: string[] = [];
  for (const row of rows) {
    if (!isObject(row)) continue;
    const resolved = row.categories;
    if (!isObject(resolved) || !isFilled(resolved[ANY_BUILD])) out.push(filledText(row.name));
  }
  return out;
}
