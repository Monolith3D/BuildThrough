import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { InputError } from '../server/errors.ts';
import { WINDOWS, isFile, isInside, isSymlink, resolvePath, sha256File } from '../server/files.ts';
import { compareCodePoints, isObject, jsonEquals } from '../server/json_value.ts';
import { dumps, objectKeys, parseBytes } from '../server/storage_json.ts';
import { at, must } from '../server/checked.ts';

export const SHA256_RE = /^[a-f0-9]{64}$/;
export const HTML_PAGES = ['builder.html', 'index.html'] as const;

const entries = (dir: string): fs.Dirent[] => {
  try {
    return fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
};

export function rglob(root: string): string[] {
  const out: string[] = [], stack = [root];
  for (let dir = stack.pop(); dir !== undefined; dir = stack.pop()) {
    for (const entry of entries(dir)) {
      const full = path.join(dir, entry.name);
      out.push(full);
      if (entry.isDirectory()) stack.push(full);
    }
  }
  return out;
}

export const rglobSuffix = (root: string, suffix: string): string[] =>
  rglob(root).filter(item => {
    const n = path.basename(item);
    return WINDOWS ? n.toLowerCase().endsWith(suffix.toLowerCase()) : n.endsWith(suffix);
  });

function comparePaths(a: string, b: string): number {
  const split = (v: string): string[] => (WINDOWS ? v.replace(/\//g, '\\').toLowerCase() : v).split(WINDOWS ? '\\' : '/');
  const left = split(a), right = split(b);
  for (let i = 0; i < Math.min(left.length, right.length); i++) {
    const o = compareCodePoints(at(left, i), at(right, i));
    if (o) return o;
  }
  return left.length - right.length;
}

export const sortedPaths = (paths: Iterable<string>): string[] => [...paths].sort(comparePaths);
export const posixRelative = (target: string, root: string): string => path.relative(root, target).split(path.sep).join('/');
export const sha256Bytes = (data: Uint8Array): string => crypto.createHash('sha256').update(data).digest('hex');
export { isSymlink as isLink, sha256File };

export function* walk(root: string): Generator<{ directory: string; directories: string[]; files: string[] }> {
  const pending = [root];
  for (let directory = pending.shift(); directory !== undefined; directory = pending.shift()) {
    const directories: string[] = [], files: string[] = [];
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) (entry.isDirectory() ? directories : files).push(entry.name);
    const step = { directory, directories, files };
    yield step;
    pending.unshift(...step.directories.map(name => path.join(directory, name)));
  }
}

export const realInside = (target: string, root: string): boolean => isInside(resolvePath(target), resolvePath(root));
export const readLatin1 = (target: string): string => fs.readFileSync(target).toString('latin1');
export const writeLatin1 = (target: string, text: string): void => {
  fs.writeFileSync(target, Buffer.from(text, 'latin1'));
};
export const scriptMatches = (text: string, pattern: RegExp, label: string): string[] => [...text.matchAll(pattern)].map(m => must(m[1], label));

export function injectHeadTag(content: string, tag: string, errorMessage: string): string {
  if (content.split('</head>').length - 1 !== 1) throw new InputError(errorMessage);
  return content.replace('</head>', () => tag + '</head>');
}

export const isUnsafeLogicalPath = (value: unknown): boolean =>
  typeof value !== 'string' || /[\\?#%:]/.test(value) || value.split('/').some(p => !p || p === '.' || p === '..');

export function readRetentionReceipt(root: string, historyFile: string, listKey: string, invalidMessage: string): unknown[] {
  const target = path.join(root, historyFile);
  if (!fs.existsSync(target)) return [];
  const doc = parseBytes(fs.readFileSync(target));
  if (!isObject(doc) || objectKeys(doc).length !== 2 || !('schemaVersion' in doc) || !(listKey in doc)
    || !jsonEquals(doc.schemaVersion, 1) || !Array.isArray(doc[listKey]) || !(doc[listKey] as unknown[]).length) throw new InputError(invalidMessage);
  return doc[listKey];
}

export function copyVerifiedRetained(previous: string, current: string, relative: string, expectedSha256: string, messages: { linked?: string; escape?: string; changed: string }): void {
  const source = path.join(previous, relative);
  const target = path.join(current, relative);
  if (messages.linked && (isSymlink(source) || !realInside(source, previous))) throw new InputError(messages.linked);
  if (messages.escape && (!realInside(source, previous) || !realInside(target, current))) throw new InputError(messages.escape);
  const content = fs.readFileSync(source);
  if (sha256Bytes(content) !== expectedSha256) throw new InputError(messages.changed);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, content);
}

const VIEW_MUTATED = new Set([...HTML_PAGES, 'builder-version.json', '_headers', 'bundle-manifest.json']);

function makeViewDir(root: string, tempPrefix: string, sameMount: boolean): string {
  if (sameMount) {
    try {
      return fs.mkdtempSync(path.join(path.dirname(root), '.' + tempPrefix));
    } catch {
      return fs.mkdtempSync(path.join(os.tmpdir(), tempPrefix));
    }
  }
  return fs.mkdtempSync(path.join(os.tmpdir(), tempPrefix));
}

function linkOrCopy(source: string, target: string): void {
  try {
    fs.linkSync(source, target);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'EXDEV' || code === 'EPERM' || code === 'EACCES' || code === 'EMLINK' || code === 'ENOTSUP' || code === 'ENOSYS') {
      fs.copyFileSync(source, target);
    } else throw error;
  }
}

export async function withLogicalBundleView<T>(
  root: string, tempPrefix: string,
  options: {
    skipTopDirs?: readonly string[]; skipTopFiles?: readonly string[];
    mapFile?: (relative: string) => string | null;
    afterCopy?: (view: string, place: (source: string, target: string) => void) => void;
    readonly?: boolean;
  },
  action: (view: string) => T | Promise<T>,
): Promise<T> {
  const skipDirs = new Set(['.git', ...(options.skipTopDirs ?? [])]);
  const skipFiles = new Set(['.git', ...(options.skipTopFiles ?? [])]);
  const readonly = Boolean(options.readonly);
  const view = makeViewDir(root, tempPrefix, readonly);
  const place = (source: string, target: string, mapped?: string): void => {
    fs.mkdirSync(path.dirname(target), { recursive: true });
    if (readonly && !(mapped !== undefined && VIEW_MUTATED.has(mapped))) linkOrCopy(source, target);
    else fs.copyFileSync(source, target);
  };
  try {
    for (const step of walk(root)) {
      if (step.directory === root) {
        step.directories.splice(0, step.directories.length, ...step.directories.filter(n => !skipDirs.has(n)));
        step.files = step.files.filter(n => !skipFiles.has(n));
      }
      for (const name of [...step.directories, ...step.files]) {
        const target = path.join(step.directory, name);
        if (isSymlink(target) || !realInside(target, root)) throw new InputError('linked artifact entry');
      }
      for (const name of step.files) {
        const source = path.join(step.directory, name);
        const mapped = options.mapFile ? options.mapFile(posixRelative(source, root)) : posixRelative(source, root);
        if (mapped === null) continue;
        place(source, path.join(view, mapped), mapped);
      }
    }
    options.afterCopy?.(view, (source, target) => { place(source, target, posixRelative(target, view)); });
    return await action(view);
  } finally { fs.rmSync(view, { recursive: true, force: true }); }
}

export interface SealedAssetSpec<TId, TRow> {
  historyFile: string;
  receiptKey: string;
  pattern: RegExp;
  label: string;
  duplicateIdMsg?: string;
  missingIdMsg: string;
  pageDiffMsg: (name: string) => string;
  diffMsg: string;
  mismatchPrefix: string;
  tempPrefix: string;
  copyMessages: { linked?: string; escape?: string; changed: string };
  receiptEncoding: 'ascii' | 'utf8';
  sortReceiptKeys?: boolean;
  parseIdentity: (raw: unknown) => TId | null;
  expectedFiles: (root: string, id: TId) => Map<string, string>;
  actualFiles: (root: string) => Set<string>;
  checkPage?: (content: string, id: TId) => void;
  extraValidate?: (root: string, id: TId) => void;
  planRows: (current: string, now: TId, previous: string, before: TId, sourceBundle: string) => TRow[];
  rowFiles: (row: TRow) => [string, string][];
  logicalViewOptions: (root: string, id: TId) => Parameters<typeof withLogicalBundleView>[2];
  sealFiles: (root: string) => { candidates: string[]; linkMsg: string; filter?: (logical: string) => boolean; build: (files: Record<string, string>) => TId; place: (root: string, id: TId, files: Record<string, string>) => void };
}

export function createSealedAssetStore<TId, TRow>(spec: SealedAssetSpec<TId, TRow>) {
  const identity = (root: string): TId | null => {
    const page = path.join(root, 'builder.html');
    if (!isFile(page)) return null;
    const matches = scriptMatches(readLatin1(page), spec.pattern, spec.label);
    if (!matches.length) return null;
    if (matches.length !== 1) {
      if (spec.duplicateIdMsg) throw new InputError(spec.duplicateIdMsg);
      return null;
    }
    return spec.parseIdentity(parseBytes(Buffer.from(at(matches, 0), 'latin1')));
  };
  const paths = (root: string): string[] => {
    const id = identity(root);
    return id === null ? [] : [...spec.expectedFiles(root, id).keys()].sort(compareCodePoints);
  };
  const validate = (root: string): TId => {
    const id = identity(root);
    if (id === null) throw new InputError(spec.missingIdMsg);
    for (const name of HTML_PAGES) {
      const content = readLatin1(path.join(root, name));
      const matches = scriptMatches(content, spec.pattern, spec.label);
      if (matches.length !== 1 || !jsonEquals(parseBytes(Buffer.from(at(matches, 0), 'latin1')), id)) throw new InputError(spec.pageDiffMsg(name));
      spec.checkPage?.(content, id);
    }
    const expected = spec.expectedFiles(root, id), actual = spec.actualFiles(root);
    if (actual.size !== expected.size || [...actual].some(item => !expected.has(item))) throw new InputError(spec.diffMsg);
    for (const [relative, digest] of expected) {
      const target = path.join(root, relative);
      if (isSymlink(target) || !realInside(target, root) || sha256Bytes(fs.readFileSync(target)) !== digest) throw new InputError(`${spec.mismatchPrefix}: ${relative}`);
    }
    spec.extraValidate?.(root, id);
    return id;
  };
  const seal = (root: string): TId => {
    if (identity(root) !== null) return validate(root);
    const plan = spec.sealFiles(root), files: Record<string, string> = {};
    for (const target of sortedPaths(plan.candidates)) {
      const logical = posixRelative(target, root);
      if (plan.filter && (!isFile(target) || !plan.filter(logical))) continue;
      if (isSymlink(target) || !realInside(target, root)) throw new InputError(plan.linkMsg);
      files[logical] = sha256Bytes(fs.readFileSync(target));
    }
    const id = plan.build(files);
    plan.place(root, id, files);
    return id;
  };
  const retentionPlan = (current: string, previous: string, sourceBundle: string): TRow[] => {
    const now = identity(current), before = identity(previous);
    if (now === null || before === null) return [];
    validate(previous);
    return spec.planRows(current, now, previous, before, sourceBundle);
  };
  const retain = (current: string, previous: string, rows: TRow[]): void => {
    if (!rows.length) return;
    for (const row of rows) for (const [relative, digest] of spec.rowFiles(row)) copyVerifiedRetained(previous, current, relative, digest, spec.copyMessages);
    const body = dumps({ schemaVersion: 1, [spec.receiptKey]: rows }, { sortKeys: Boolean(spec.sortReceiptKeys), separators: [',', ':'], ensureAscii: spec.receiptEncoding === 'ascii' }) + '\n';
    fs.writeFileSync(path.join(current, spec.historyFile), body, spec.receiptEncoding);
    validate(current);
  };
  const withLogicalView = async <T>(root: string, action: (view: string) => T | Promise<T>, viewOptions?: { readonly?: boolean }): Promise<T> =>
    withLogicalBundleView(root, spec.tempPrefix, { ...spec.logicalViewOptions(root, validate(root)), ...(viewOptions?.readonly ? { readonly: true } : {}) }, action);
  return { identity, paths, validate, seal, retentionPlan, retain, withLogicalView };
}
