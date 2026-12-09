import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as deployPolicy from './builder_deploy_policy.ts';
import { isLink, posixRelative, realInside, rglob, sha256Bytes, sortedPaths, walk } from './builder_bundle_files.ts';
import { InputError } from '../server/errors.ts';
import { compareCodePoints, isObject, jsonEquals } from '../server/json_value.ts';
import { codePointLength } from '../server/text.ts';
import { dumps, objectKeys, parseBytes } from '../server/storage_json.ts';
import { at, must } from '../server/checked.ts';
import { THREE_URL_PREFIX } from './three_package.ts';
import { DATA_DIR, PROJECTS_DIR } from '../server/project_files.ts';

export const DIRECTORY = '_runtime';
export const HISTORY = 'retained-runtime.json';
export const IDENTITY = /<script type="application\/json" id="builder-runtime-identity">([\s\S]*?)<\/script>/g;
export const ATTRIBUTE = / data-builder-runtime="[^"]*"/g;
const HASH = /^[a-f0-9]{64}$/;
const ADDRESSED_GLB = /\.[a-f0-9]{64}\.glb$/;
const RUNTIME_SUFFIXES = new Set(['.js', '.mjs', '.css', '.json', '.svg', '.png', '.jpg', '.jpeg', '.webp', '.woff', '.woff2', '.hdr', '.txt', '.glb']);

export interface RuntimeIdentity { version: number; id: string; files: Record<string, string> }
export interface RetainedRuntime { identity: RuntimeIdentity; sourceBundle: string }

export function logicalPath(value: unknown): string {
  if (typeof value !== 'string' || /[\\?#%:]/.test(value)
      || value.split('/').some(part => part === '' || part === '.' || part === '..')
      || !(['core/', 'builder/', THREE_URL_PREFIX, 'assets/'].some(prefix => value.startsWith(prefix))
        || ['favicon.svg', 'builder-version.json'].includes(value)
        || (value.startsWith(DATA_DIR) && !value.endsWith('.json') && !ADDRESSED_GLB.test(value)))) {
    throw new InputError(`unsafe runtime asset path: ${String(value)}`);
  }
  if (!RUNTIME_SUFFIXES.has(deployPolicy.pathSuffix(value).toLowerCase()) || deployPolicy.forbiddenBundlePathReason(value)) {
    throw new InputError(`forbidden runtime asset path: ${value}`);
  }
  return value;
}

function encoded(value: unknown): string {
  return dumps(value, { sortKeys: true, separators: [',', ':'], ensureAscii: true });
}

function treeId(files: Record<string, string>): string {
  return sha256Bytes(Buffer.from(encoded(files), 'ascii'));
}

export function prefix(value: { id: string }): string {
  return DIRECTORY + '/' + value.id + '/';
}

function contract(value: unknown): RuntimeIdentity {
  if (!isObject(value) || objectKeys(value).length !== 3 || !['version', 'id', 'files'].every(key => key in value)
      || !jsonEquals(value.version, 1) || !isObject(value.files) || !Object.keys(value.files).length) {
    throw new InputError('invalid runtime identity');
  }
  for (const logical of objectKeys(value.files)) {
    logicalPath(logical);
    const digest = value.files[logical];
    if (typeof digest !== 'string' || !HASH.test(digest)) throw new InputError('invalid runtime file digest');
  }
  if (value.id !== treeId(value.files as Record<string, string>)) throw new InputError('runtime tree identity differs from its files');
  return value as unknown as RuntimeIdentity;
}

function latin1(target: string): string {
  return fs.readFileSync(target).toString('latin1');
}

function identityMatches(text: string): string[] {
  return [...text.matchAll(IDENTITY)].map(match => must(match[1], 'Builder runtime identity text'));
}

export function identity(root: string): RuntimeIdentity | null {
  const page = path.join(root, 'builder.html');
  if (!isRegularFile(page)) return null;
  const matches = identityMatches(latin1(page));
  if (!matches.length) return null;
  if (matches.length !== 1) throw new InputError('duplicate runtime identity');
  return contract(parseBytes(Buffer.from(at(matches, 0), 'latin1')));
}

function isRegularFile(target: string): boolean {
  try {
    return fs.statSync(target).isFile();
  } catch {
    return false;
  }
}

export function resource(root: string, logical: string): string {
  const value = identity(root);
  return path.join(root, value && Object.prototype.hasOwnProperty.call(value.files, logical) ? prefix(value) + logical : logical);
}

function replaceAll(text: string, search: string, replacement: string): string {
  return search ? text.split(search).join(replacement) : text;
}

function rewritePage(content: string, value: RuntimeIdentity, restore = false): string {
  const base = './' + prefix(value);
  content = content.replace(IDENTITY, '').replace(ATTRIBUTE, '');
  if (restore) return replaceAll(content, base, './');
  content = content.replace(/<html\b/, `<html data-builder-runtime="${value.id}"`);
  const logicals = objectKeys(value.files).sort((a, b) => codePointLength(b) - codePointLength(a));
  for (const logical of logicals) {
    const bytes = Buffer.from(logical, 'utf8').toString('latin1');
    for (const old of [bytes, './' + bytes, '/' + bytes]) {
      for (const quote of ['"', "'"]) content = replaceAll(content, quote + old + quote, quote + base + bytes + quote);
    }
  }
  const addons = THREE_URL_PREFIX + 'addons/';
  content = replaceAll(content, '"./' + addons + '"', '"' + base + addons + '"');
  if (content.split('</head>').length - 1 !== 1) throw new InputError('runtime page lacks a unique head');
  const tag = '<script type="application/json" id="builder-runtime-identity">' + encoded(value) + '</script>';
  return content.replace('</head>', () => tag + '</head>');
}

function writeLatin1(target: string, text: string): void {
  fs.writeFileSync(target, Buffer.from(text, 'latin1'));
}

export function seal(root: string): RuntimeIdentity {
  if (identity(root) !== null) return validate(root);
  const files: Record<string, string> = {};
  for (const target of sortedPaths(rglob(root))) {
    if (!isRegularFile(target)) continue;
    const logical = posixRelative(target, root);
    try {
      logicalPath(logical);
    } catch (error) {
      if (error instanceof InputError) continue;
      throw error;
    }
    if (isLink(target) || !realInside(target, root)) throw new InputError('linked runtime asset');
    files[logical] = sha256Bytes(fs.readFileSync(target));
  }
  const value = contract({ version: 1, id: treeId(files), files });
  for (const logical of objectKeys(files)) {
    const source = path.join(root, logical);
    const target = path.join(root, prefix(value), logical);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    if (fs.existsSync(target)) throw new InputError('runtime destination already exists');
    if (logical === 'builder-version.json') fs.copyFileSync(source, target);
    else fs.renameSync(source, target);
  }
  for (const name of ['builder.html', 'index.html']) {
    const page = path.join(root, name);
    writeLatin1(page, rewritePage(latin1(page), value));
  }
  return value;
}

export function retained(root: string): RetainedRuntime[] {
  const target = path.join(root, HISTORY);
  if (!fs.existsSync(target)) return [];
  const document = parseBytes(fs.readFileSync(target));
  if (!isObject(document) || objectKeys(document).length !== 2 || !('schemaVersion' in document) || !('runtimes' in document)
      || !jsonEquals(document.schemaVersion, 1) || !Array.isArray(document.runtimes) || !document.runtimes.length) {
    throw new InputError('invalid runtime retention receipt');
  }
  const active = identity(root);
  const seen = new Set(active ? [active.id] : []);
  for (const row of document.runtimes) {
    if (!isObject(row) || objectKeys(row).length !== 2 || !('identity' in row) || !('sourceBundle' in row)
        || typeof row.sourceBundle !== 'string' || !HASH.test(row.sourceBundle)) {
      throw new InputError('invalid retained runtime provenance');
    }
    const value = contract(row.identity);
    if (seen.has(value.id)) throw new InputError('duplicate runtime retention');
    seen.add(value.id);
  }
  return document.runtimes as unknown as RetainedRuntime[];
}

function inScope(root: string, active: RuntimeIdentity, oldRoot: string, old: RuntimeIdentity): boolean {
  const registry = 'core/datasets.registry.json';
  const chunkedModels = new Set<string>();
  if (registry in active.files && registry in old.files) {
    const now = (parseBytes(fs.readFileSync(path.join(root, prefix(active), registry))) as { datasets: Record<string, unknown> }).datasets;
    const before = (parseBytes(fs.readFileSync(path.join(oldRoot, prefix(old), registry))) as { datasets: Record<string, unknown> }).datasets;
    if (!Object.keys(before).every(key => Object.prototype.hasOwnProperty.call(now, key))) return false;
    for (const row of Object.values(now)) {
      if (!isObject(row) || !isObject(row.modelChunks)) continue;
      for (const [logical, chunks] of Object.entries(row.modelChunks)) {
        if (logical.startsWith(PROJECTS_DIR) && logical.endsWith('.glb')
            && Array.isArray(chunks) && chunks.length > 0 && chunks.every((chunk: unknown) => typeof chunk === 'string')) {
          chunkedModels.add(logical);
        }
      }
    }
    for (const row of Object.values(before)) {
      if (!isObject(row) || !isObject(row.modelChunks)) continue;
      if (!Object.keys(row.modelChunks).every(logical => logical in active.files || chunkedModels.has(logical))) return false;
    }
  }
  const scoped = (item: string): boolean => item.startsWith(DATA_DIR);
  return Object.keys(old.files).filter(scoped).every(item => item in active.files || chunkedModels.has(item));
}

export function paths(root: string): string[] {
  const value = identity(root);
  if (value === null) return [];
  const out: string[] = [];
  for (const item of [value, ...retained(root).map(row => row.identity)]) {
    for (const logical of objectKeys(item.files)) out.push(prefix(item) + logical);
  }
  return out.sort(compareCodePoints);
}

export function validate(root: string): RuntimeIdentity {
  const value = identity(root);
  if (value === null) throw new InputError('runtime identity missing');
  for (const name of ['builder.html', 'index.html']) {
    const content = latin1(path.join(root, name));
    const matches = identityMatches(content);
    if (matches.length !== 1 || !jsonEquals(parseBytes(Buffer.from(at(matches, 0), 'latin1')), value)) {
      throw new InputError('page runtime identities differ');
    }
    if (rewritePage(rewritePage(content, value, true), value) !== content) {
      throw new InputError('page resources do not use the sealed runtime');
    }
  }
  const trees = [value, ...retained(root).map(row => row.identity)];
  const expected = new Map<string, string>();
  for (const item of trees) for (const logical of objectKeys(item.files)) expected.set(prefix(item) + logical, must(item.files[logical], `hash of ${logical}`));
  const actual = new Set(rglob(path.join(root, DIRECTORY)).filter(isRegularFile).map(target => posixRelative(target, root)));
  if (actual.size !== expected.size || [...actual].some(item => !expected.has(item))) {
    throw new InputError('runtime files differ from the active and retained identities');
  }
  for (const [relative, digest] of expected) {
    const target = path.join(root, relative);
    if (isLink(target) || !realInside(target, root) || sha256Bytes(fs.readFileSync(target)) !== digest) {
      throw new InputError(`runtime content address mismatch: ${relative}`);
    }
  }
  for (const logical of objectKeys(value.files)) {
    if (logical !== 'builder-version.json' && fs.existsSync(path.join(root, logical))) {
      throw new InputError(`mutable runtime alias shipped: ${logical}`);
    }
  }
  for (const old of trees.slice(1)) {
    if (!inScope(root, value, root, old)) throw new InputError('retained runtime outside current release scope');
  }
  return value;
}

export function retentionPlan(current: string, previous: string, sourceBundle: string): RetainedRuntime[] {
  const now = identity(current), before = identity(previous);
  if (now === null || before === null) return [];
  validate(previous);
  const rows: RetainedRuntime[] = [{ identity: before, sourceBundle }, ...retained(previous)];
  return rows
    .filter(row => row.identity.id !== now.id && inScope(current, now, previous, row.identity))
    .sort((a, b) => compareCodePoints(a.identity.id, b.identity.id));
}

export function retain(current: string, previous: string, rows: RetainedRuntime[]): void {
  if (!rows.length) return;
  for (const row of rows) {
    const value = contract(row.identity);
    for (const logical of objectKeys(value.files)) {
      const relative = prefix(value) + logical;
      const source = path.join(previous, relative), target = path.join(current, relative);
      if (isLink(source) || !realInside(source, previous)) throw new InputError('linked retained runtime');
      const content = fs.readFileSync(source);
      if (sha256Bytes(content) !== value.files[logical]) throw new InputError('retained runtime changed during copy');
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, content);
    }
  }
  fs.writeFileSync(path.join(current, HISTORY), encoded({ schemaVersion: 1, runtimes: rows }) + '\n', 'ascii');
  validate(current);
}

export async function withLogicalView<T>(root: string, action: (view: string) => T | Promise<T>): Promise<T> {
  const value = validate(root);
  const view = fs.mkdtempSync(path.join(os.tmpdir(), 'builder-runtime-verify-'));
  try {
    for (const step of walk(root)) {
      if (step.directory === root) {
        step.directories.splice(0, step.directories.length, ...step.directories.filter(name => name !== DIRECTORY && name !== '.git'));
        step.files = step.files.filter(name => name !== HISTORY && name !== '.git');
      }
      for (const name of [...step.directories, ...step.files]) {
        const target = path.join(step.directory, name);
        if (isLink(target) || !realInside(target, root)) throw new InputError('linked artifact entry');
      }
      for (const name of step.files) {
        const source = path.join(step.directory, name);
        const target = path.join(view, path.relative(root, source));
        fs.mkdirSync(path.dirname(target), { recursive: true });
        fs.copyFileSync(source, target);
      }
    }
    for (const logical of objectKeys(value.files)) {
      if (logical === 'builder-version.json') continue;
      const target = path.join(view, logical);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.copyFileSync(path.join(root, prefix(value), logical), target);
    }
    for (const name of ['builder.html', 'index.html']) {
      const page = path.join(view, name);
      writeLatin1(page, rewritePage(latin1(page), value, true));
    }
    return await action(view);
  } finally {
    fs.rmSync(view, { recursive: true, force: true });
  }
}
