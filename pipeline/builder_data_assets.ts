import fs from 'node:fs';
import path from 'node:path';
import {
  HTML_PAGES, SHA256_RE, createSealedAssetStore, injectHeadTag, isUnsafeLogicalPath, posixRelative, readLatin1,
  readRetentionReceipt, rglob, writeLatin1,
} from './builder_bundle_files.ts';
import { InputError } from '../server/errors.ts';
import { isFile } from '../server/files.ts';
import { compareCodePoints, isObject, jsonEquals } from '../server/json_value.ts';
import { dumps, objectKeys, parseBytes } from '../server/storage_json.ts';
import { must } from '../server/checked.ts';
import { BUILDER_FILES, DATA_DIR, dataFolder } from '../server/project_files.ts';

const SITE_REGISTRY = BUILDER_FILES.siteRegistry;

export const IDENTITY = /<script type="application\/json" id="builder-data-identity">([\s\S]*?)<\/script>/g;
export const HISTORY = 'retained-data.json';

export interface DataIdentity { version: number; files: Record<string, string> }
export interface RetainedData {
  logical: string;
  path: string;
  sha256: string;
  sourceBundle: string
}

const DATA_SUFFIXES = new Set(['.json', '.jpg', '.jpeg', '.png', '.webp', '.svg', '.hdr', '.txt', '.woff', '.woff2', '.mp4', '.webm']);
const suffixOf = (logical: string): string => /\.[^./]+$/.exec(logical)?.[0] ?? '';

export const isDataPath = (value: string): boolean => !isUnsafeLogicalPath(value) && value.startsWith(DATA_DIR) && DATA_SUFFIXES.has(suffixOf(value).toLowerCase());

export function logicalPath(value: unknown): string {
  if (typeof value !== 'string' || !isDataPath(value)) throw new InputError(`unsafe Builder data path: ${String(value)}`);
  return value;
}

export function address(logical: string, digest: unknown): string {
  logicalPath(logical);
  if (typeof digest !== 'string' || !SHA256_RE.test(digest)) throw new InputError('invalid Builder data hash');
  const suffix = suffixOf(logical);
  return `${logical.slice(0, -suffix.length)}.${digest}${suffix}`;
}

export function resource(root: string, logical: string): string {
  const value = identity(root);
  return path.join(root, value && Object.hasOwn(value.files, logical) ? address(logical, value.files[logical]) : logical);
}

export function stamp(root: string, value: DataIdentity): void {
  const tag = '<script type="application/json" id="builder-data-identity">' + dumps(value, { separators: [',', ':'], ensureAscii: true }).replace(/</g, '\\u003c') + '</script>';
  for (const name of HTML_PAGES) {
    const page = path.join(root, name);
    writeLatin1(page, injectHeadTag(readLatin1(page).replace(IDENTITY, ''), tag, `${name} lacks a unique head`));
  }
}

function registryScope(file: string): { projects: string[]; models: string[] } | null {
  try {
    const doc = parseBytes(fs.readFileSync(file));
    if (!isObject(doc) || !isObject(doc.datasets)) return null;
    const models: string[] = [];
    for (const row of Object.values(doc.datasets)) if (isObject(row) && isObject(row.modelChunks)) models.push(...objectKeys(row.modelChunks).map(name => name.replace(/\.[0-9a-f]{64}(?=\.[^./]+$)/, '')));
    return { projects: objectKeys(doc.datasets), models };
  } catch { return null; }
}
function inScope(root: string, files: Record<string, string>, logical: string, retainedFile: string): boolean {
  if (logical !== SITE_REGISTRY) return true;
  const now = Object.hasOwn(files, logical) ? registryScope(path.join(root, address(logical, files[logical]))) : null;
  const before = registryScope(retainedFile);
  return !!now && !!before && before.projects.every(id => now.projects.includes(id)) && before.models.every(model => now.models.includes(model));
}

export function retained(root: string, files: Record<string, string>): RetainedData[] {
  const rows = readRetentionReceipt(root, HISTORY, 'documents', 'invalid retained data receipt');
  const seen = new Set(objectKeys(files).map(l => address(l, files[l])));
  for (const row of rows) {
    if (!isObject(row) || objectKeys(row).length !== 4 || !['logical', 'path', 'sha256', 'sourceBundle'].every(k => k in row)) throw new InputError('invalid retained data entry');
    if (typeof row.logical !== 'string' || !Object.hasOwn(files, row.logical) || row.path !== address(row.logical, row.sha256)
      || seen.has(row.path) || typeof row.sourceBundle !== 'string' || !SHA256_RE.test(row.sourceBundle)
      || !inScope(root, files, row.logical, path.join(root, row.path))) throw new InputError('retained data is duplicate or outside current document scope');
    seen.add(row.path);
  }
  return rows as RetainedData[];
}

const store = createSealedAssetStore<DataIdentity, RetainedData>({
  historyFile: HISTORY, receiptKey: 'documents', pattern: IDENTITY, label: 'Builder data identity text',
  missingIdMsg: 'immutable Builder data identity missing', pageDiffMsg: name => `${name} data identity differs`,
  diffMsg: 'packaged JSON differs from page identity and retention receipt', mismatchPrefix: 'Builder data content address mismatch',
  tempPrefix: 'builder-data-verify-', copyMessages: { escape: 'retained data escapes artifact roots', changed: 'retained data changed during copy' },
  receiptEncoding: 'utf8',
  parseIdentity: value => {
    if (!isObject(value) || !jsonEquals(value.version ?? null, 2)) return null;
    if (objectKeys(value).length !== 2 || !('version' in value) || !('files' in value) || !isObject(value.files)) throw new InputError('invalid Builder data identity');
    for (const l of objectKeys(value.files)) address(l, value.files[l]);
    return value as unknown as DataIdentity;
  },
  expectedFiles: (root, value) => {
    const rows = new Map<string, string>();
    for (const l of objectKeys(value.files)) rows.set(address(l, value.files[l]), must(value.files[l], `hash of ${l}`));
    for (const row of retained(root, value.files)) rows.set(row.path, row.sha256);
    return rows;
  },
  actualFiles: root => new Set(rglob(dataFolder(root)).filter(i => isFile(i) && DATA_SUFFIXES.has(suffixOf(i).toLowerCase())).map(i => posixRelative(i, root)).filter(isDataPath)),
  planRows: (current, now, previous, before, sourceBundle) => {
    const currentPaths = new Set(objectKeys(now.files).map(l => address(l, now.files[l])));
    const active = objectKeys(before.files).map(logical => ({ logical, path: address(logical, before.files[logical]), sha256: must(before.files[logical], `hash of ${logical}`), sourceBundle }));
    return [...active, ...retained(previous, before.files)]
      .filter(r => Object.hasOwn(now.files, r.logical) && !currentPaths.has(r.path) && inScope(current, now.files, r.logical, path.join(previous, r.path)))
      .sort((a, b) => compareCodePoints(a.path, b.path));
  },
  rowFiles: row => {
    const rel = address(row.logical, row.sha256);
    if (rel !== row.path) throw new InputError('invalid retained data path');
    return [[rel, row.sha256]];
  },
  logicalViewOptions: (root, value) => {
    const inverse = new Map(objectKeys(value.files).map(l => [address(l, value.files[l]), l]));
    const history = new Set(retained(root, value.files).map(r => r.path));
    return {
      mapFile: rel => (rel === HISTORY || history.has(rel) ? null : inverse.get(rel) ?? rel), afterCopy: view => {
        stamp(view, { version: 1, files: value.files });
      }
    };
  },
  sealFiles: root => ({
    candidates: rglob(dataFolder(root)).filter(item => isDataPath(posixRelative(item, root))), linkMsg: 'linked Builder data source',
    build: files => ({ version: 2, files }),
    place: (dir, value, files) => {
      for (const l of objectKeys(files)) {
        const dst = path.join(dir, address(l, files[l]));
        if (fs.existsSync(dst)) throw new InputError(`Builder data destination exists: ${path.basename(dst)}`);
        fs.renameSync(path.join(dir, l), dst);
      }
      stamp(dir, value);
    },
  }),
});

export const { identity, paths, validate, retentionPlan, retain, withLogicalView } = store;
export const seal = (root: string): Record<string, string> => store.seal(root).files;
