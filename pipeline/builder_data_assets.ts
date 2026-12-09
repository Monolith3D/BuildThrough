import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { isLink, posixRelative, realInside, rglobSuffix, sha256Bytes, sortedPaths, walk } from './builder_bundle_files.ts';
import { InputError } from '../server/errors.ts';
import { compareCodePoints, isObject, jsonEquals } from '../server/json_value.ts';
import { dumps, objectKeys, parseBytes } from '../server/storage_json.ts';
import { at, must } from '../server/checked.ts';
import { isFile } from '../server/files.ts';
import { DATA_DIR, dataFolder } from '../server/project_files.ts';

export const IDENTITY = /<script type="application\/json" id="builder-data-identity">([\s\S]*?)<\/script>/g;
export const HISTORY = 'retained-data.json';
const HASH = /^[a-f0-9]{64}$/;

export interface DataIdentity { version: number; files: Record<string, string> }
export interface RetainedData { logical: string; path: string; sha256: string; sourceBundle: string }

export function logicalPath(value: unknown): string {
  if (typeof value !== 'string' || !value.startsWith(DATA_DIR) || !value.endsWith('.json')
      || value.split('/').some(part => part === '' || part === '.' || part === '..')
      || /[\\?#%:]/.test(value)) {
    throw new InputError(`unsafe Builder data path: ${String(value)}`);
  }
  return value;
}

export function address(logical: string, digest: unknown): string {
  logicalPath(logical);
  if (typeof digest !== 'string' || !HASH.test(digest)) throw new InputError('invalid Builder data hash');
  return logical.slice(0, -5) + '.' + digest + '.json';
}

function latin1(target: string): string {
  return fs.readFileSync(target).toString('latin1');
}

function identityMatches(text: string): string[] {
  return [...text.matchAll(IDENTITY)].map(match => must(match[1], 'Builder data identity text'));
}

export function identity(root: string): DataIdentity | null {
  const page = path.join(root, 'builder.html');
  if (!isFile(page)) return null;
  const matches = identityMatches(latin1(page));
  if (matches.length !== 1) return null;
  const value = parseBytes(Buffer.from(at(matches, 0), 'latin1'));
  if (!isObject(value) || !jsonEquals(value.version ?? null, 2)) return null;
  if (objectKeys(value).length !== 2 || !('version' in value) || !('files' in value) || !isObject(value.files)) {
    throw new InputError('invalid Builder data identity');
  }
  for (const logical of objectKeys(value.files)) address(logical, value.files[logical]);
  return value as unknown as DataIdentity;
}

export function stamp(root: string, value: DataIdentity): void {
  const encoded = dumps(value, { separators: [',', ':'], ensureAscii: true }).replace(/</g, '\\u003c');
  const tag = '<script type="application/json" id="builder-data-identity">' + encoded + '</script>';
  for (const name of ['builder.html', 'index.html']) {
    const page = path.join(root, name);
    const content = latin1(page).replace(IDENTITY, '');
    if (content.split('</head>').length - 1 !== 1) throw new InputError(`${name} lacks a unique head`);
    fs.writeFileSync(page, Buffer.from(content.replace('</head>', () => tag + '</head>'), 'latin1'));
  }
}

export function seal(root: string): Record<string, string> {
  if (identity(root) !== null) return validate(root).files;
  const files: Record<string, string> = {};
  for (const target of sortedPaths(rglobSuffix(dataFolder(root), '.json'))) {
    if (isLink(target) || !realInside(target, root)) throw new InputError('linked Builder data source');
    const logical = posixRelative(target, root);
    const digest = sha256Bytes(fs.readFileSync(target));
    const destination = path.join(root, address(logical, digest));
    if (fs.existsSync(destination)) throw new InputError(`Builder data destination exists: ${path.basename(destination)}`);
    fs.renameSync(target, destination);
    files[logical] = digest;
  }
  stamp(root, { version: 2, files });
  return files;
}

export function retained(root: string, files: Record<string, string>): RetainedData[] {
  const receipt = path.join(root, HISTORY);
  if (!fs.existsSync(receipt)) return [];
  const value = parseBytes(fs.readFileSync(receipt));
  if (!isObject(value) || objectKeys(value).length !== 2 || !('schemaVersion' in value) || !('documents' in value)
      || !jsonEquals(value.schemaVersion, 1) || !Array.isArray(value.documents) || !value.documents.length) {
    throw new InputError('invalid retained data receipt');
  }
  const seen = new Set(objectKeys(files).map(logical => address(logical, files[logical])));
  for (const row of value.documents) {
    if (!isObject(row) || objectKeys(row).length !== 4 || !['logical', 'path', 'sha256', 'sourceBundle'].every(key => key in row)) {
      throw new InputError('invalid retained data entry');
    }
    if (typeof row.logical !== 'string' || !Object.prototype.hasOwnProperty.call(files, row.logical)
        || row.path !== address(row.logical, row.sha256)
        || seen.has(row.path) || typeof row.sourceBundle !== 'string' || !HASH.test(row.sourceBundle)) {
      throw new InputError('retained data is duplicate or outside current document scope');
    }
    seen.add(row.path);
  }
  return value.documents as unknown as RetainedData[];
}

export function paths(root: string): string[] {
  const value = identity(root);
  if (value === null) return [];
  return [
    ...objectKeys(value.files).map(logical => address(logical, value.files[logical])),
    ...retained(root, value.files).map(row => row.path),
  ].sort(compareCodePoints);
}

export function validate(root: string): DataIdentity {
  const value = identity(root);
  if (value === null) throw new InputError('immutable Builder data identity missing');
  for (const name of ['builder.html', 'index.html']) {
    const matches = identityMatches(latin1(path.join(root, name)));
    if (matches.length !== 1 || !jsonEquals(parseBytes(Buffer.from(at(matches, 0), 'latin1')), value)) {
      throw new InputError(`${name} data identity differs`);
    }
  }
  const rows = new Map<string, string>();
  for (const logical of objectKeys(value.files)) rows.set(address(logical, value.files[logical]), must(value.files[logical], `hash of ${logical}`));
  for (const row of retained(root, value.files)) rows.set(row.path, row.sha256);
  const actual = new Set(rglobSuffix(dataFolder(root), '.json').map(item => posixRelative(item, root)));
  if (actual.size !== rows.size || [...actual].some(item => !rows.has(item))) {
    throw new InputError('packaged JSON differs from page identity and retention receipt');
  }
  for (const [relative, digest] of rows) {
    const target = path.join(root, relative);
    if (isLink(target) || !realInside(target, root) || sha256Bytes(fs.readFileSync(target)) !== digest) {
      throw new InputError(`Builder data content address mismatch: ${relative}`);
    }
  }
  return value;
}

export function retentionPlan(current: string, previous: string, sourceBundle: string): RetainedData[] {
  const now = identity(current), before = identity(previous);
  if (now === null || before === null) return [];
  validate(previous);
  const history = retained(previous, before.files);
  const active = objectKeys(before.files).map(logical => ({
    logical, path: address(logical, before.files[logical]), sha256: must(before.files[logical], `hash of ${logical}`), sourceBundle,
  }));
  const currentPaths = new Set(objectKeys(now.files).map(logical => address(logical, now.files[logical])));
  return [...active, ...history]
    .filter(row => Object.prototype.hasOwnProperty.call(now.files, row.logical) && !currentPaths.has(row.path))
    .sort((a, b) => compareCodePoints(a.path, b.path));
}

export function retain(current: string, previous: string, rows: RetainedData[]): void {
  if (!rows.length) return;
  for (const row of rows) {
    const relative = address(row.logical, row.sha256);
    if (relative !== row.path) throw new InputError('invalid retained data path');
    const source = path.join(previous, relative), target = path.join(current, relative);
    if (!realInside(source, previous) || !realInside(target, current)) throw new InputError('retained data escapes artifact roots');
    const content = fs.readFileSync(source);
    if (sha256Bytes(content) !== row.sha256) throw new InputError('retained data changed during copy');
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, content);
  }
  fs.writeFileSync(path.join(current, HISTORY), dumps({ schemaVersion: 1, documents: rows }, { separators: [',', ':'] }) + '\n', 'utf8');
  validate(current);
}

export async function withLogicalView<T>(root: string, action: (view: string) => T | Promise<T>): Promise<T> {
  const value = validate(root);
  const inverse = new Map(objectKeys(value.files).map(logical => [address(logical, value.files[logical]), logical]));
  const history = new Set(retained(root, value.files).map(row => row.path));
  const view = fs.mkdtempSync(path.join(os.tmpdir(), 'builder-data-verify-'));
  try {
    for (const step of walk(root)) {
      if (step.directory === root) {
        step.directories.splice(0, step.directories.length, ...step.directories.filter(name => name !== '.git'));
        step.files = step.files.filter(name => name !== '.git');
      }
      for (const name of [...step.directories, ...step.files]) {
        const target = path.join(step.directory, name);
        if (isLink(target) || !realInside(target, root)) throw new InputError('linked artifact entry');
      }
      for (const name of step.files) {
        const source = path.join(step.directory, name);
        const relative = posixRelative(source, root);
        if (relative === HISTORY || history.has(relative)) continue;
        const target = path.join(view, inverse.get(relative) ?? relative);
        fs.mkdirSync(path.dirname(target), { recursive: true });
        fs.copyFileSync(source, target);
      }
    }
    stamp(view, { version: 1, files: value.files });
    return await action(view);
  } finally {
    fs.rmSync(view, { recursive: true, force: true });
  }
}
