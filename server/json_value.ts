import { JsonFloat, compareCodePoints, floatRepr, objectKeys } from './storage_json.ts';
import { InputError, WrongTypeError } from './errors.ts';
export { compareCodePoints };

export type JsonRecord = Record<string, unknown>;

export function isObject(value: unknown): value is JsonRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value) && !(value instanceof JsonFloat)
    && !(value instanceof Set) && !(value instanceof Map);
}

export function ownValue(record: JsonRecord, key: string, fallback: unknown = null): unknown {
  return Object.hasOwn(record, key) ? record[key] : fallback;
}

export function membersOf(value: unknown): unknown[] {
  if (Array.isArray(value)) return value;
  if (isObject(value)) return objectKeys(value);
  if (typeof value === 'string') return [...value];
  if (value instanceof Set) return [...value as Set<unknown>];
  throw new WrongTypeError(`expected an array, object or string, got ${kindOf(value)}`);
}

export function numberValueOf(value: unknown): number {
  if (typeof value === 'number') return value;
  if (value instanceof JsonFloat) return value.value;
  if (typeof value === 'boolean') return value ? 1 : 0;
  throw new WrongTypeError(`expected a number, got ${kindOf(value)}`);
}

export function kindOf(value: unknown): string {
  if (value === null || value === undefined) return 'null';
  if (typeof value === 'boolean') return 'boolean';
  if (typeof value === 'number') return Number.isInteger(value) ? 'integer' : 'number';
  if (value instanceof JsonFloat) return 'number';
  if (typeof value === 'string') return 'string';
  if (Array.isArray(value)) return 'array';
  if (value instanceof Set) return 'set';
  if (value instanceof Uint8Array) return 'bytes';
  return 'object';
}

export function isFilled(value: unknown): boolean {
  if (value === null || value === undefined || value === false) return false;
  if (value === true) return true;
  if (typeof value === 'number') return value !== 0;
  if (value instanceof JsonFloat) return value.value !== 0;
  if (typeof value === 'string') return value.length > 0;
  if (Array.isArray(value)) return value.length > 0;
  if (value instanceof Set || value instanceof Map) return value.size > 0;
  if (typeof value === 'object') return objectKeys(value).length > 0;
  return Boolean(value);
}

export function jsonEquals(a: unknown, b: unknown): boolean {
  if (a === b) return typeof a !== 'number' || !Number.isNaN(a);
  const aNum = isNumeric(a), bNum = isNumeric(b);
  if (aNum || bNum) return aNum && bNum && numberValueOf(a) === numberValueOf(b);
  if (a === null || a === undefined || b === null || b === undefined) return (a ?? null) === (b ?? null);
  if (typeof a === 'string' || typeof b === 'string') return false;
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) if (!jsonEquals(a[i], b[i])) return false;
    return true;
  }
  if (a instanceof Set || b instanceof Set) {
    if (!(a instanceof Set) || !(b instanceof Set) || a.size !== b.size) return false;
    for (const item of a) if (!b.has(item)) return false;
    return true;
  }
  if (typeof a === 'object' && typeof b === 'object') {
    const aKeys = Object.keys(a), bKeys = Object.keys(b);
    if (aKeys.length !== bKeys.length) return false;
    for (const key of aKeys) {
      if (!Object.prototype.hasOwnProperty.call(b, key)) return false;
      if (!jsonEquals((a as JsonRecord)[key], (b as JsonRecord)[key])) return false;
    }
    return true;
  }
  return false;
}

function isNumeric(value: unknown): value is number | boolean | JsonFloat {
  return typeof value === 'number' || typeof value === 'boolean' || value instanceof JsonFloat;
}

export function compareJson(a: unknown, b: unknown): number {
  return jsonLess(a, b) ? -1 : jsonLess(b, a) ? 1 : 0;
}

function jsonLess(a: unknown, b: unknown): boolean {
  if (isNumeric(a) && isNumeric(b)) return numberValueOf(a) < numberValueOf(b);
  if (typeof a === 'string' && typeof b === 'string') return compareCodePoints(a, b) < 0;
  if (Array.isArray(a) && Array.isArray(b)) {
    for (let i = 0, n = Math.min(a.length, b.length); i < n; i++) if (!jsonEquals(a[i], b[i])) return jsonLess(a[i], b[i]);
    return a.length < b.length;
  }
  throw new WrongTypeError(`cannot order ${kindOf(a)} against ${kindOf(b)}`);
}

export function show(value: unknown): string {
  if (value === null || value === undefined) return 'null';
  if (typeof value === 'boolean' || typeof value === 'number') return String(value);
  if (value instanceof JsonFloat) return String(value.value);
  if (typeof value === 'string') return JSON.stringify(value);
  if (value instanceof Tuple) return show(value.items);
  if (Array.isArray(value)) return `[${value.map(show).join(', ')}]`;
  if (value instanceof Set) return `[${[...value].map(show).join(', ')}]`;
  if (typeof value === 'object') {
    return `{${objectKeys(value).map(key => `${JSON.stringify(key)}: ${show((value as JsonRecord)[key])}`).join(', ')}}`;
  }
  return String(value);
}

export function storedText(value: unknown): string {
  if (typeof value === 'string') return value;
  return literalText(value);
}

export function filledText(value: unknown, fallback = ''): string {
  return isFilled(value) ? storedText(value) : fallback;
}

function literalText(value: unknown): string {
  if (value === null || value === undefined) return 'None';
  if (value === true) return 'True';
  if (value === false) return 'False';
  if (typeof value === 'number') return Number.isInteger(value) ? integerText(value) : floatText(value);
  if (value instanceof JsonFloat) return floatText(value.value);
  if (typeof value === 'string') return quotedText(value);
  if (value instanceof Tuple) {
    const items = value.items.map(literalText);
    return items.length === 1 ? `(${items[0]},)` : `(${items.join(', ')})`;
  }
  if (Array.isArray(value)) return `[${value.map(literalText).join(', ')}]`;
  if (value instanceof Set) return value.size ? `{${[...value].map(literalText).join(', ')}}` : 'set()';
  if (typeof value === 'object') {
    return `{${objectKeys(value).map(key => `${quotedText(key)}: ${literalText((value as JsonRecord)[key])}`).join(', ')}}`;
  }
  return String(value);
}

const NON_PRINTABLE = /[\p{Cc}\p{Cf}\p{Cs}\p{Co}\p{Cn}\p{Zl}\p{Zp}\p{Zs}]/u;

function quotedText(text: string): string {
  const quote = text.includes("'") && !text.includes('"') ? '"' : "'";
  let out = quote;
  for (const char of text) {
    const code = char.codePointAt(0) ?? 0;
    if (char === quote || char === '\\') out += '\\' + char;
    else if (char === '\n') out += '\\n';
    else if (char === '\r') out += '\\r';
    else if (char === '\t') out += '\\t';
    else if (code < 0x20 || code === 0x7f) out += '\\x' + code.toString(16).padStart(2, '0');
    else if (code < 0x7f) out += char;
    else if (char !== ' ' && NON_PRINTABLE.test(char)) {
      if (code <= 0xff) out += '\\x' + code.toString(16).padStart(2, '0');
      else if (code <= 0xffff) out += '\\u' + code.toString(16).padStart(4, '0');
      else out += '\\U' + code.toString(16).padStart(8, '0');
    } else out += char;
  }
  return out + quote;
}

export function floatText(value: number): string {
  if (Number.isNaN(value)) return 'nan';
  if (value === Infinity) return 'inf';
  if (value === -Infinity) return '-inf';
  return floatRepr(value);
}

function integerText(value: number): string {
  if (Object.is(value, -0)) return '0';
  return Math.abs(value) >= 1e21 ? BigInt(value).toString() : String(value);
}

export class Tuple {
  readonly items: unknown[];
  constructor(items: unknown[]) {
    this.items = items;
  }
}

export function integerFrom(value: unknown): number {
  if (typeof value === 'boolean') return value ? 1 : 0;
  if (typeof value === 'number' || value instanceof JsonFloat) {
    const n = numberValueOf(value);
    if (!Number.isFinite(n)) throw new InputError(`${String(n)} is not an integer`);
    return Math.trunc(n) || 0;
  }
  if (typeof value === 'string') {
    const text = value.trim().replace(/_/g, '');
    if (/^[+-]?\d+$/.test(text)) return Number(text) || 0;
    throw new InputError(`not an integer: ${show(value)}`);
  }
  throw new WrongTypeError(`expected an integer, got ${kindOf(value)}`);
}

export function numberFrom(value: unknown): number {
  if (typeof value === 'boolean') return value ? 1 : 0;
  if (typeof value === 'number' || value instanceof JsonFloat) return numberValueOf(value);
  if (typeof value === 'string') {
    const text = value.trim().replace(/_/g, '').toLowerCase();
    if (/^[+-]?(\d+\.?\d*(e[+-]?\d+)?|\.\d+(e[+-]?\d+)?)$/.test(text)) return Number(text);
    if (/^[+-]?(inf|infinity)$/.test(text)) return text.startsWith('-') ? -Infinity : Infinity;
    if (/^[+-]?nan$/.test(text)) return NaN;
    throw new InputError(`not a number: ${show(value)}`);
  }
  throw new WrongTypeError(`expected a number, got ${kindOf(value)}`);
}

export const OBJECTS_FIELD = 'objects';
export function componentObjects(manifest: unknown): Map<string, string> {
  const objects = new Map<string, string>();
  for (const entry of isObject(manifest) ? objectKeys(manifest).map(key => manifest[key]) : []) {
    const listed = isObject(entry) ? entry[OBJECTS_FIELD] : null;
    if (isObject(listed)) for (const comp of objectKeys(listed)) if (!objects.has(comp)) objects.set(comp, storedText(listed[comp]));
  }
  return objects;
}

export interface ManifestPartsOptions {
  onInvalidRoot?: (empty: boolean) => void;
  onInvalidEntry?: (entryId: string) => void;
  onInvalidPart?: (entryId: string, index: number) => void;
  onPart?: (part: JsonRecord, entryId: string, index: number) => void;
}

export function manifestParts(manifest: unknown, options: ManifestPartsOptions = {}): JsonRecord[] {
  if (!isObject(manifest)) {
    options.onInvalidRoot?.(false);
    return [];
  }
  const keys = objectKeys(manifest);
  if (!keys.length) {
    options.onInvalidRoot?.(true);
    return [];
  }
  const out: JsonRecord[] = [];
  for (const entryId of keys) {
    const entry = manifest[entryId];
    const parts = isObject(entry) && Object.hasOwn(entry, 'parts') ? entry.parts : null;
    if (!Array.isArray(parts)) {
      options.onInvalidEntry?.(entryId);
      continue;
    }
    for (let index = 0; index < parts.length; index += 1) {
      const part: unknown = parts[index];
      if (!isObject(part)) {
        options.onInvalidPart?.(entryId, index);
        continue;
      }
      options.onPart?.(part, entryId, index);
      out.push(part);
    }
  }
  return out;
}
