const DOC_PROBLEM_LIMIT = 12;
const typeName = (v: unknown) => v === null ? 'null' : Array.isArray(v) ? 'an array' : 'a ' + typeof v;

export const isRecord = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
export const asRecord = (value: unknown): Record<string, unknown> | null => isRecord(value) ? value : null;
export const childPath = (parent: string, key: string | number): string =>
  typeof key === 'number' ? parent + '[' + key + ']' : /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(key) ? (parent ? parent + '.' + key : key) : parent + '[' + JSON.stringify(key) + ']';
export const problemAt = (path: string, message: string): string => (path || 'document') + ': ' + message;

const isFiniteNumber = (value: unknown): boolean => typeof value === 'number' && Number.isFinite(value);
const isText = (value: unknown, nonEmpty = false): boolean => typeof value === 'string' && (!nonEmpty || value.trim() !== '');
export const requireFiniteNumber = (value: unknown, path: string): string[] =>
  isFiniteNumber(value) ? [] : [problemAt(path, 'must be a finite number, not ' + typeName(value))];
export const requireString = (value: unknown, path: string, { nonEmpty = false }: { nonEmpty?: boolean } = {}): string[] =>
  typeof value !== 'string' ? [problemAt(path, 'must be a string, not ' + typeName(value))] : nonEmpty && !value.trim() ? [problemAt(path, 'must not be empty')] : [];
export const requireBoolean = (value: unknown, path: string): string[] =>
  typeof value === 'boolean' ? [] : [problemAt(path, 'must be true or false, not ' + typeName(value))];
export const requireArray = (value: unknown, path: string): string[] =>
  Array.isArray(value) ? [] : [problemAt(path, 'must be an array, not ' + typeName(value))];
export const requireRecord = (value: unknown, path: string): string[] =>
  isRecord(value) ? [] : [problemAt(path, 'must be an object, not ' + typeName(value))];

export function checkArrayItems(value: unknown, path: string, check: (item: unknown, itemPath: string, index: number) => string[]): string[] {
  const problems = requireArray(value, path);
  return problems.length ? problems : (value as unknown[]).flatMap((item, i) => check(item, childPath(path, i), i));
}

export function checkRecordEntries(value: unknown, path: string, check: (entry: unknown, entryPath: string, key: string) => string[]): string[] {
  const problems = requireRecord(value, path);
  return problems.length ? problems : Object.entries(value as Record<string, unknown>).flatMap(([k, entry]) => check(entry, childPath(path, k), k));
}

export function requireNumberTuple(value: unknown, path: string, length: number, lengthMessage = 'must have ' + length + ' numbers'): string[] {
  const shape = requireArray(value, path);
  if (shape.length) return shape;
  const list = value as unknown[];
  return list.length !== length ? [problemAt(path, lengthMessage + ', not ' + list.length)] : list.every(isFiniteNumber) ? [] : list.flatMap((entry, i) => requireFiniteNumber(entry, childPath(path, i)));
}

export const checkOptionalStrings = (record: Record<string, unknown>, path: string, fields: readonly string[], options?: { nonEmpty?: boolean }): string[] =>
  fields.flatMap(field => record[field] === undefined || isText(record[field], options?.nonEmpty) ? [] : requireString(record[field], childPath(path, field), options));
export const requireStringArray = (value: unknown, path: string, { nonEmpty = false }: { nonEmpty?: boolean } = {}): string[] =>
  Array.isArray(value) && value.every(entry => isText(entry, nonEmpty)) ? [] : checkArrayItems(value, path, (entry, entryPath) => requireString(entry, entryPath, { nonEmpty }));
export const requireStringMap = (value: unknown, path: string, { nonEmptyValues = false }: { nonEmptyValues?: boolean } = {}): string[] =>
  isRecord(value) && Object.values(value).every(entry => isText(entry, nonEmptyValues)) ? [] : checkRecordEntries(value, path, (entry, entryPath) => requireString(entry, entryPath, { nonEmpty: nonEmptyValues }));
export const requireEnum = (value: unknown, path: string, allowed: readonly string[]): string[] =>
  typeof value !== 'string' ? [problemAt(path, 'must be a string, not ' + typeName(value))]
    : allowed.includes(value) ? [] : [problemAt(path, 'must be one of ' + allowed.join(', ') + ', not ' + JSON.stringify(value))];

export function documentRefusal(label: string, file: string, problems: readonly string[]): Error {
  const quoted = problems.slice(0, DOC_PROBLEM_LIMIT);
  const more = problems.length - quoted.length;
  return new Error(label + (file ? ' (' + file + ')' : '') + ' cannot be loaded - ' + (problems.length === 1 ? '1 problem' : problems.length + ' problems') + ': ' + quoted.join('; ') + (more > 0 ? ' (and ' + more + ' more)' : ''));
}
