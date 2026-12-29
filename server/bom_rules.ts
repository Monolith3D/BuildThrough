import { InputError, errorText } from './errors.ts';
import { compareCodePoints, filledText, isObject, ownValue } from './json_value.ts';
import { rulePattern } from './rule_pattern.ts';
import { trimText } from './text.ts';
import { objectKeys, plain, setKey } from './storage_json.ts';

type Dict = Record<string, unknown>;
export const RULES_VERSION = 2;
export const ANY_BUILD = '*';
const IGNORE_PREFIX = '_';
export const isIgnoredName = (cadName: unknown): boolean => filledText(cadName).startsWith(IGNORE_PREFIX);

export class BomRulesError extends InputError {}

const nonEmptyStrings = (v: unknown): v is string[] => Array.isArray(v) && v.every(i => typeof i === 'string' && trimText(i) !== '');
const sorted = (values: Iterable<string>): string[] => [...values].sort(compareCodePoints);
const trimmedSet = (values: readonly string[]): Set<string> => new Set(values.map(trimText));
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
  readonly name: string; readonly category: string;
  readonly unit: string; readonly quantity: number | undefined; readonly quantityFrom: string; readonly note: string;
  constructor(f: { name: string; category: string; unit?: string; quantity?: number | undefined; quantityFrom?: string; note?: string }) {
    this.name = f.name;
    this.category = f.category;
    this.unit = f.unit ?? '';
    this.quantity = f.quantity;
    this.quantityFrom = f.quantityFrom ?? '';
    this.note = f.note ?? '';
  }
  static fromDocument(document: unknown): SupplyItem {
    if (!isObject(document)) throw new BomRulesError('each supplies entry must be an object');
    const text = (k: string, req = false): string => trimText(reqStr(document, k, `supplies.${k} must be a ${req ? 'non-empty ' : ''}string`, req));
    if (document.when !== undefined) throw new BomRulesError("supplies.when is gone: name the supply as supply|<name> in the smartObjects of a decision matrix row");
    const quantity = document.quantity, quantityFrom = text('quantityFrom');
    if (quantity !== undefined && (typeof quantity !== 'number' || !Number.isSafeInteger(quantity) || quantity <= 0 || quantityFrom)) {
      throw new BomRulesError('supplies.quantity must be a positive integer without quantityFrom');
    }
    return new SupplyItem({ name: text('name', true), category: text('category', true), unit: text('unit'), quantity, quantityFrom, note: text('note') });
  }
  echo(): Dict {
    const doc: Dict = { name: this.name, category: this.category };
    for (const [k, v] of [['unit', this.unit], ['quantityFrom', this.quantityFrom], ['note', this.note]] as const) if (v) doc[k] = v;
    if (this.quantity !== undefined) doc.quantity = this.quantity;
    return doc;
  }
}

export interface SeparatePart { readonly container: string; readonly component: string; readonly name: string }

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
