import { InputError } from './errors.ts';

export class JsonFloat {
  readonly value: number;
  constructor(value: number) { this.value = value; }
}

export type JsonValue = null | boolean | number | string | JsonFloat | JsonValue[] | { [key: string]: JsonValue };
export type JsonObject = { [key: string]: JsonValue };
export interface DumpOptions {
  indent?: number;
  ensureAscii?: boolean;
  sortKeys?: boolean;
  separators?: readonly [string, string]
}

const KEY_ORDER = new WeakMap<object, string[]>();
const INDEX_KEY = /^(?:0|[1-9]\d*)$/;
const isIndexKey = (key: string): boolean => INDEX_KEY.test(key) && Number(key) < 4294967295;

export const isNumber = (value: unknown): value is number | JsonFloat => typeof value === 'number' || value instanceof JsonFloat;
export const isInt = (value: unknown): value is number => typeof value === 'number' && Number.isInteger(value);
export const numberValue = (value: number | JsonFloat): number => value instanceof JsonFloat ? value.value : value;
export const toFloat = (value: number): number | JsonFloat => Number.isInteger(value) ? new JsonFloat(value) : value;

export function objectKeys(object: object): string[] {
  const own = Object.keys(object), recorded = KEY_ORDER.get(object);
  if (!recorded) return own;
  const present = new Set(own);
  const ordered = recorded.filter(k => present.has(k));
  const seen = new Set(ordered);
  for (const key of own) if (!seen.has(key)) ordered.push(key);
  return ordered;
}

export const recordKeyOrder = (object: object, keys: string[]): void => {
  if (keys.some(isIndexKey)) KEY_ORDER.set(object, keys.slice());
};

export function copyObject<T extends object>(object: T): T {
  const keys = objectKeys(object);
  const out: Record<string, unknown> = {};
  const source = object as Record<string, unknown>;
  for (const key of keys) out[key] = source[key];
  recordKeyOrder(out, keys);
  return out as T;
}

export function objectFrom<V>(entries: Iterable<readonly [string, V]>): Record<string, V> {
  const out: Record<string, V> = {}, keys: string[] = [];
  for (const [key, value] of entries) {
    if (!Object.prototype.hasOwnProperty.call(out, key)) keys.push(key);
    out[key] = value;
  }
  recordKeyOrder(out, keys);
  return out;
}

export function setKey(object: Record<string, unknown>, key: string, value: unknown): void {
  const track = !Object.prototype.hasOwnProperty.call(object, key) && (isIndexKey(key) || KEY_ORDER.has(object));
  const keys = track ? [...objectKeys(object), key] : null;
  object[key] = value;
  if (keys) KEY_ORDER.set(object, keys);
}

export function deepCopy<T>(value: T): T {
  if (Array.isArray(value)) return (value as unknown[]).map(deepCopy) as T;
  if (value instanceof JsonFloat) return new JsonFloat(value.value) as T;
  if (value && typeof value === 'object') {
    const keys = objectKeys(value), out: Record<string, unknown> = {};
    for (const key of keys) out[key] = deepCopy((value as Record<string, unknown>)[key]);
    recordKeyOrder(out, keys);
    return out as T;
  }
  return value;
}

export function plain<T>(value: T): T {
  if (Array.isArray(value)) return (value as unknown[]).map(plain) as T;
  if (value instanceof JsonFloat) return value.value as T;
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value)) out[key] = plain((value as Record<string, unknown>)[key]);
    return out as T;
  }
  return value;
}

function codePointIndex(text: string, unitIndex: number): number {
  let count = 0;
  for (let i = 0; i < unitIndex && i < text.length; i++, count++) {
    const code = text.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff && i + 1 < unitIndex) {
      const next = text.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) i++;
    }
  }
  return count;
}

export class InvalidJsonError extends InputError {
  readonly reason: string;
  constructor(reason: string, text: string, position: number) {
    const before = text.slice(0, position);
    const lineno = before.split('\n').length;
    const lastNewline = before.lastIndexOf('\n');
    const charIndex = codePointIndex(text, position);
    const column = lastNewline < 0 ? charIndex + 1 : charIndex - codePointIndex(text, lastNewline);
    super(`invalid JSON at line ${lineno}, column ${column}: ${reason}`);
    this.reason = reason;
  }
}

const NUMBER_RE = /(-?(?:0|[1-9]\d*))(\.\d+)?([eE][-+]?\d+)?/y;
const WHITESPACE = /[ \t\n\r]*/y;
const STRING_CHUNK = /([^"\\\x00-\x1f]*)(["\\\x00-\x1f])/y;
const ESCAPES: Record<string, string> = { '"': '"', '\\': '\\', '/': '/', b: '\b', f: '\f', n: '\n', r: '\r', t: '\t' };
const STRICT_UTF8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
const ESCAPE_MAP: Record<string, string> = { '"': '\\"', '\\': '\\\\', '\n': '\\n', '\r': '\\r', '\t': '\\t', '\b': '\\b', '\f': '\\f' };
const hex4 = (code: number): string => '\\u' + code.toString(16).padStart(4, '0');

export function parse(text: string): JsonValue {
  let index = 0;
  const skip = (): void => {
    WHITESPACE.lastIndex = index;
    WHITESPACE.exec(text);
    index = WHITESPACE.lastIndex;
  };
  const parseString = (start: number): string => {
    const chunks: string[] = [];
    let end = start;
    for (; ;) {
      STRING_CHUNK.lastIndex = end;
      const match = STRING_CHUNK.exec(text);
      if (!match) throw new InvalidJsonError('unterminated string', text, start - 1);
      end = STRING_CHUNK.lastIndex;
      if (match[1]) chunks.push(match[1]);
      const term = match[2] ?? '';
      if (term === '"') break;
      if (term !== '\\') throw new InvalidJsonError('control character inside a string', text, end - 1);
      if (end >= text.length) throw new InvalidJsonError('unterminated string', text, start - 1);
      const esc = text[end] ?? '';
      if (esc !== 'u') {
        const decoded = ESCAPES[esc];
        if (decoded === undefined) throw new InvalidJsonError('invalid escape', text, end - 1);
        chunks.push(decoded);
        end += 1;
        continue;
      }
      const readHex = (at: number): number => {
        const hex = text.slice(at + 1, at + 5);
        if (hex.length === 4 && /^[0-9a-fA-F]{4}$/.test(hex)) return parseInt(hex, 16);
        throw new InvalidJsonError('invalid \\u escape', text, at);
      };
      let uni = readHex(end);
      end += 5;
      if (uni >= 0xd800 && uni <= 0xdbff && text.slice(end, end + 2) === '\\u') {
        const second = readHex(end + 1);
        if (second >= 0xdc00 && second <= 0xdfff) {
          uni = 0x10000 + (((uni - 0xd800) << 10) | (second - 0xdc00));
          end += 6;
        }
      }
      chunks.push(String.fromCodePoint(uni));
    }
    index = end;
    return chunks.join('');
  };
  const parseValue = (): JsonValue => {
    const char = text[index];
    if (char === '"') return parseString(index + 1);
    if (char === '{') return parseObject();
    if (char === '[') return parseArray();
    if (char === 'n' && text.startsWith('null', index)) {
      index += 4;
      return null;
    }
    if (char === 't' && text.startsWith('true', index)) {
      index += 4;
      return true;
    }
    if (char === 'f' && text.startsWith('false', index)) {
      index += 5;
      return false;
    }
    NUMBER_RE.lastIndex = index;
    const match = NUMBER_RE.exec(text);
    if (match && match.index === index) {
      const [, integer = '', fraction, exponent] = match;
      index = NUMBER_RE.lastIndex;
      if (fraction !== undefined || exponent !== undefined) {
        const value = Number(integer + (fraction ?? '') + (exponent ?? ''));
        return Number.isInteger(value) ? new JsonFloat(value) : value;
      }
      const value = Number(integer);
      return Object.is(value, -0) ? 0 : value;
    }
    if (char === 'N' && text.startsWith('NaN', index)) {
      index += 3;
      return Number.NaN;
    }
    if (char === 'I' && text.startsWith('Infinity', index)) {
      index += 8;
      return new JsonFloat(Number.POSITIVE_INFINITY);
    }
    if (char === '-' && text.startsWith('-Infinity', index)) {
      index += 9;
      return new JsonFloat(Number.NEGATIVE_INFINITY);
    }
    throw new InvalidJsonError('expected a value', text, index);
  };
  const parseObject = (): JsonObject => {
    index += 1;
    skip();
    const out: JsonObject = {}, keys: string[] = [];
    if (text[index] === '}') {
      index += 1;
      return out;
    }
    for (; ;) {
      if (text[index] !== '"') throw new InvalidJsonError('expected a property name in double quotes', text, index);
      const key = parseString(index + 1);
      skip();
      if (text[index] !== ':') throw new InvalidJsonError("expected ':'", text, index);
      index += 1;
      skip();
      const value = parseValue();
      if (!Object.prototype.hasOwnProperty.call(out, key)) keys.push(key);
      if (key === '__proto__') Object.defineProperty(out, key, { value, enumerable: true, writable: true, configurable: true });
      else out[key] = value;
      skip();
      const next = text[index++];
      if (next === '}') break;
      if (next !== ',') throw new InvalidJsonError("expected ','", text, index - 1);
      const comma = index - 1;
      skip();
      if (text[index] === '}') throw new InvalidJsonError('trailing comma before }', text, comma);
      if (text[index] !== '"') throw new InvalidJsonError('expected a property name in double quotes', text, index);
    }
    recordKeyOrder(out, keys);
    return out;
  };
  const parseArray = (): JsonValue[] => {
    index += 1;
    skip();
    const out: JsonValue[] = [];
    if (text[index] === ']') {
      index += 1;
      return out;
    }
    for (; ;) {
      out.push(parseValue());
      skip();
      const next = text[index++];
      if (next === ']') break;
      if (next !== ',') throw new InvalidJsonError("expected ','", text, index - 1);
      const comma = index - 1;
      skip();
      if (text[index] === ']') throw new InvalidJsonError('trailing comma before ]', text, comma);
    }
    return out;
  };
  skip();
  const value = parseValue();
  skip();
  if (index !== text.length) throw new InvalidJsonError('extra data after the value', text, index);
  return value;
}

export function parseBytes(data: Uint8Array): JsonValue {
  const text = decodeUtf8(data);
  if (text.startsWith('\ufeff')) throw new InvalidJsonError('the text starts with a UTF-8 byte order mark', text, 0);
  return parse(text);
}

export function decodeUtf8(data: Uint8Array): string {
  try { return STRICT_UTF8.decode(data); } catch { throw new InvalidUtf8Error(data); }
}

export class InvalidUtf8Error extends InputError {
  constructor(data: Uint8Array) {
    let position = 0, reason = 'invalid start byte';
    scan: for (let i = 0; i < data.length;) {
      const byte = data[i] ?? 0;
      const need = byte < 0x80 ? 0 : byte >= 0xc2 && byte <= 0xdf ? 1 : byte >= 0xe0 && byte <= 0xef ? 2 : byte >= 0xf0 && byte <= 0xf4 ? 3 : -1;
      if (need < 0) {
        position = i;
        reason = 'invalid start byte';
        break;
      }
      for (let k = 1; k <= need; k++) {
        const next = data[i + k];
        if (next === undefined) {
          position = i;
          reason = 'unexpected end of data';
          break scan;
        }
        if ((next & 0xc0) !== 0x80) {
          position = i;
          reason = 'invalid continuation byte';
          break scan;
        }
      }
      i += need + 1;
    }
    super(`not valid UTF-8: ${reason} at byte ${position} (0x${(data[position] ?? 0).toString(16).padStart(2, '0')})`);
  }
}

export function floatRepr(value: number): string {
  if (Number.isNaN(value)) return 'NaN';
  if (value === Number.POSITIVE_INFINITY) return 'Infinity';
  if (value === Number.NEGATIVE_INFINITY) return '-Infinity';
  if (value === 0) return Object.is(value, -0) ? '-0.0' : '0.0';
  const [mantissa = '', exponentText = '0'] = value.toExponential().split('e');
  const exponent = Number(exponentText);
  const sign = mantissa.startsWith('-') ? '-' : '';
  const digits = mantissa.replace('-', '').replace('.', '');
  if (exponent >= -4 && exponent < 16) {
    if (exponent < 0) return `${sign}0.${'0'.repeat(-exponent - 1)}${digits}`;
    const integerDigits = exponent + 1;
    return digits.length <= integerDigits ? `${sign}${digits}${'0'.repeat(integerDigits - digits.length)}.0` : `${sign}${digits.slice(0, integerDigits)}.${digits.slice(integerDigits)}`;
  }
  return `${sign}${digits.length > 1 ? `${digits[0]}.${digits.slice(1)}` : digits}e${exponent < 0 ? '-' : '+'}${String(Math.abs(exponent)).padStart(2, '0')}`;
}

const numberText = (value: number): string => Number.isInteger(value) ? (Math.abs(value) >= 1e21 ? BigInt(value).toString() : Object.is(value, -0) ? '0' : String(value)) : floatRepr(value);

export function encodeString(value: string, ensureAscii: boolean): string {
  let out = '"';
  for (let i = 0; i < value.length; i++) {
    const char = value[i] ?? '';
    const code = value.charCodeAt(i);
    const mapped = ESCAPE_MAP[char];
    out += mapped ?? (code < 0x20 || (ensureAscii && code > 0x7e) ? hex4(code) : char);
  }
  return out + '"';
}

export function compareCodePoints(a: string, b: string): number {
  if (a === b) return 0;
  for (let i = 0, n = Math.min(a.length, b.length); i < n; i++) {
    const x = a.charCodeAt(i), y = b.charCodeAt(i);
    if (x === y) continue;
    const xs = x >= 0xd800 && x <= 0xdfff, ys = y >= 0xd800 && y <= 0xdfff;
    return xs !== ys ? (xs ? 1 : -1) : x - y;
  }
  return a.length - b.length;
}

export function dumps(value: unknown, options: DumpOptions = {}): string {
  const chunks: string[] = [];
  dumpChunks(value, options, chunk => { chunks.push(chunk); });
  return chunks.join('');
}

export function dumpChunks(value: unknown, options: DumpOptions, emit: (chunk: string) => void, chunkSize = 1 << 20): void {
  const { indent, ensureAscii = true, sortKeys = false } = options;
  const [itemSeparator, keySeparator] = options.separators ?? (indent === undefined ? [', ', ': '] : [',', ': ']);
  let parts: string[] = [], pending = 0;
  const push = (...texts: string[]): void => {
    for (const text of texts) {
      parts.push(text);
      pending += text.length;
    }
    if (pending >= chunkSize) {
      emit(parts.join(''));
      parts = [];
      pending = 0;
    }
  };
  const write = (item: unknown, level: number): void => {
    if (item === null || item === undefined) {
      push('null');
      return;
    }
    if (typeof item === 'boolean') {
      push(item ? 'true' : 'false');
      return;
    }
    if (typeof item === 'number') {
      push(numberText(item));
      return;
    }
    if (item instanceof JsonFloat) {
      push(floatRepr(item.value));
      return;
    }
    if (typeof item === 'string') {
      push(encodeString(item, ensureAscii));
      return;
    }
    if (typeof item !== 'object') throw new TypeError(`cannot write a ${typeof item} as JSON`);
    const inner = indent === undefined ? '' : '\n' + ' '.repeat(indent * (level + 1));
    if (Array.isArray(item)) {
      if (!item.length) {
        push('[]');
        return;
      }
      push('[');
      item.forEach((child, i) => {
        push(i ? itemSeparator + inner : inner);
        write(child, level + 1);
      });
      if (indent !== undefined) push('\n' + ' '.repeat(indent * level));
      push(']');
      return;
    }
    let keys = objectKeys(item);
    if (sortKeys) keys = keys.slice().sort(compareCodePoints);
    if (!keys.length) {
      push('{}');
      return;
    }
    push('{');
    keys.forEach((key, i) => {
      push(i ? itemSeparator + inner : inner, encodeString(key, ensureAscii), keySeparator);
      write((item as Record<string, unknown>)[key], level + 1);
    });
    if (indent !== undefined) push('\n' + ' '.repeat(indent * level));
    push('}');
  };
  write(value, 0);
  if (parts.length) emit(parts.join(''));
}

export const canonicalText = (value: unknown): string => dumps(value, { sortKeys: true, ensureAscii: false, separators: [',', ':'] });
