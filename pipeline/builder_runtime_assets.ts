import fs from 'node:fs';
import path from 'node:path';
import * as deployPolicy from './builder_deploy_policy.ts';
import {
  HTML_PAGES, SHA256_RE, createSealedAssetStore, injectHeadTag, isUnsafeLogicalPath, posixRelative, readLatin1,
  readRetentionReceipt, rglob, sha256Bytes, writeLatin1,
} from './builder_bundle_files.ts';
import { InputError } from '../server/errors.ts';
import { isFile } from '../server/files.ts';
import { compareCodePoints, isObject, jsonEquals } from '../server/json_value.ts';
import { codePointLength } from '../server/text.ts';
import { dumps, objectKeys, parseBytes } from '../server/storage_json.ts';
import { must } from '../server/checked.ts';
import { THREE_URL_PREFIX } from './three_package.ts';
import { PLUGINS_DIR } from '../server/plugins.ts';
import { BUILDER_FILES, DATA_DIR, PROJECTS_DIR } from '../server/project_files.ts';
import * as builderDataAssets from './builder_data_assets.ts';

const SITE_REGISTRY = BUILDER_FILES.siteRegistry;

const ADDRESSED_GLB = /\.[a-f0-9]{64}\.glb$/;
export const DIRECTORY = '_runtime';
export const HISTORY = 'retained-runtime.json';
export const IDENTITY = /<script type="application\/json" id="builder-runtime-identity">([\s\S]*?)<\/script>/g;
export const ATTRIBUTE = / data-builder-runtime="[^"]*"/g;
const RUNTIME_SUFFIXES = new Set(['.js', '.mjs', '.css', '.json', '.svg', '.png', '.jpg', '.jpeg', '.webp', '.woff', '.woff2', '.hdr', '.txt', '.glb']);

export interface RuntimeIdentity { version: number; id: string; files: Record<string, string> }
export interface RetainedRuntime { identity: RuntimeIdentity; sourceBundle: string }

export function logicalPath(value: unknown): string {
  if (isUnsafeLogicalPath(value)
    || !(['core/', 'builder/', THREE_URL_PREFIX, 'assets/', PLUGINS_DIR].some(p => (value as string).startsWith(p))
      || ['favicon.svg', 'builder-version.json'].includes(value as string)
      || ((value as string).startsWith(DATA_DIR) && !(value as string).endsWith('.json') && !ADDRESSED_GLB.test(value as string)))) {
    throw new InputError(`unsafe runtime asset path: ${String(value)}`);
  }
  const text = value as string;
  if (!RUNTIME_SUFFIXES.has(deployPolicy.pathSuffix(text).toLowerCase()) || deployPolicy.forbiddenBundlePathReason(text)) throw new InputError(`forbidden runtime asset path: ${text}`);
  return text;
}

const encoded = (v: unknown): string => dumps(v, { sortKeys: true, separators: [',', ':'], ensureAscii: true });
const treeId = (files: Record<string, string>): string => sha256Bytes(Buffer.from(encoded(files), 'ascii'));
export const prefix = (value: { id: string }): string => `${DIRECTORY}/${value.id}/`;

function contract(value: unknown): RuntimeIdentity {
  if (!isObject(value) || objectKeys(value).length !== 3 || !['version', 'id', 'files'].every(k => k in value)
    || !jsonEquals(value.version, 1) || !isObject(value.files) || !Object.keys(value.files).length) throw new InputError('invalid runtime identity');
  for (const logical of objectKeys(value.files)) {
    logicalPath(logical);
    const digest = value.files[logical];
    if (typeof digest !== 'string' || !SHA256_RE.test(digest)) throw new InputError('invalid runtime file digest');
  }
  if (value.id !== treeId(value.files as Record<string, string>)) throw new InputError('runtime tree identity differs from its files');
  return value as unknown as RuntimeIdentity;
}

function rewritePage(content: string, value: RuntimeIdentity, restore = false): string {
  const base = './' + prefix(value);
  content = content.replace(IDENTITY, '').replace(ATTRIBUTE, '');
  if (restore) return content.split(base).join('./');
  content = content.replace(/<html\b/, `<html data-builder-runtime="${value.id}"`);
  for (const logical of objectKeys(value.files).sort((a, b) => codePointLength(b) - codePointLength(a))) {
    const bytes = Buffer.from(logical, 'utf8').toString('latin1');
    for (const old of [bytes, './' + bytes, '/' + bytes]) for (const q of ['"', "'"]) content = content.split(q + old + q).join(q + base + bytes + q);
  }
  const addons = THREE_URL_PREFIX + 'addons/';
  return injectHeadTag(content.split('"./' + addons + '"').join('"' + base + addons + '"').split('"./core/"').join('"' + base + 'core/"'),
    '<script type="application/json" id="builder-runtime-identity">' + encoded(value) + '</script>', 'runtime page lacks a unique head');
}

const OLD_REGISTRY = 'core/datasets.registry.json';
function inScope(root: string, active: RuntimeIdentity, oldRoot: string, old: RuntimeIdentity): boolean {
  const chunked = new Set<string>();
  const datasets = (file: string) => (parseBytes(fs.readFileSync(file)) as { datasets: Record<string, unknown> }).datasets;
  const nowFile = OLD_REGISTRY in active.files ? path.join(root, prefix(active), OLD_REGISTRY) : builderDataAssets.resource(root, SITE_REGISTRY);
  const now = fs.existsSync(nowFile) ? datasets(nowFile) : {};
  for (const row of Object.values(now)) if (isObject(row) && isObject(row.modelChunks)) {
    for (const [logical, chunks] of Object.entries(row.modelChunks)) {
      if (logical.startsWith(PROJECTS_DIR) && logical.endsWith('.glb') && Array.isArray(chunks) && chunks.length > 0 && chunks.every((c: unknown) => typeof c === 'string')) chunked.add(logical);
    }
  }
  const data = builderDataAssets.identity(root)?.files ?? {};
  const served = (logical: string): boolean => logical in active.files || chunked.has(logical) || Object.hasOwn(data, logical);
  if (OLD_REGISTRY in old.files) {
    const before = datasets(path.join(oldRoot, prefix(old), OLD_REGISTRY));
    if (!Object.keys(before).every(k => Object.hasOwn(now, k))) return false;
    for (const row of Object.values(before)) {
      if (isObject(row) && isObject(row.modelChunks) && !Object.keys(row.modelChunks).every(served)) return false;
    }
  }
  return Object.keys(old.files).filter(i => i.startsWith(DATA_DIR)).every(served);
}

export function retained(root: string): RetainedRuntime[] {
  const rows = readRetentionReceipt(root, HISTORY, 'runtimes', 'invalid runtime retention receipt');
  const active = identity(root), seen = new Set(active ? [active.id] : []);
  for (const row of rows) {
    if (!isObject(row) || objectKeys(row).length !== 2 || !('identity' in row) || !('sourceBundle' in row)
      || typeof row.sourceBundle !== 'string' || !SHA256_RE.test(row.sourceBundle)) throw new InputError('invalid retained runtime provenance');
    const value = contract(row.identity);
    if (seen.has(value.id)) throw new InputError('duplicate runtime retention');
    seen.add(value.id);
  }
  return rows as RetainedRuntime[];
}

const store = createSealedAssetStore<RuntimeIdentity, RetainedRuntime>({
  historyFile: HISTORY, receiptKey: 'runtimes', pattern: IDENTITY, label: 'Builder runtime identity text',
  duplicateIdMsg: 'duplicate runtime identity', missingIdMsg: 'runtime identity missing',
  pageDiffMsg: () => 'page runtime identities differ', diffMsg: 'runtime files differ from the active and retained identities',
  mismatchPrefix: 'runtime content address mismatch', tempPrefix: 'builder-runtime-verify-',
  copyMessages: { linked: 'linked retained runtime', changed: 'retained runtime changed during copy' },
  receiptEncoding: 'ascii', sortReceiptKeys: true, parseIdentity: contract,
  expectedFiles: (root, id) => {
    const out = new Map<string, string>();
    for (const item of [id, ...retained(root).map(r => r.identity)]) for (const l of objectKeys(item.files)) out.set(prefix(item) + l, must(item.files[l], `hash of ${l}`));
    return out;
  },
  actualFiles: root => new Set(rglob(path.join(root, DIRECTORY)).filter(isFile).map(t => posixRelative(t, root))),
  checkPage: (content, value) => {
    if (rewritePage(rewritePage(content, value, true), value) !== content) throw new InputError('page resources do not use the sealed runtime');
  },
  extraValidate: (root, value) => {
    for (const l of objectKeys(value.files)) if (l !== 'builder-version.json' && fs.existsSync(path.join(root, l))) throw new InputError(`mutable runtime alias shipped: ${l}`);
    for (const row of retained(root)) if (!inScope(root, value, root, row.identity)) throw new InputError('retained runtime outside current release scope');
  },
  planRows: (current, now, previous, before, sourceBundle) => [{ identity: before, sourceBundle }, ...retained(previous)]
    .filter(r => r.identity.id !== now.id && inScope(current, now, previous, r.identity))
    .sort((a, b) => compareCodePoints(a.identity.id, b.identity.id)),
  rowFiles: row => {
    const v = contract(row.identity);
    return objectKeys(v.files).map(l => [prefix(v) + l, must(v.files[l], `hash of ${l}`)] as [string, string]);
  },
  logicalViewOptions: (root, value) => ({
    skipTopDirs: [DIRECTORY], skipTopFiles: [HISTORY],
    afterCopy: view => {
      for (const l of objectKeys(value.files)) {
        if (l === 'builder-version.json') continue;
        const target = path.join(view, l);
        fs.mkdirSync(path.dirname(target), { recursive: true });
        fs.copyFileSync(path.join(root, prefix(value), l), target);
      }
      for (const name of HTML_PAGES) {
        const page = path.join(view, name);
        writeLatin1(page, rewritePage(readLatin1(page), value, true));
      }
    },
  }),
  sealFiles: root => ({
    candidates: rglob(root), linkMsg: 'linked runtime asset',
    filter: logical => {
      if (logical.startsWith(DATA_DIR)) return false;
      try {
        logicalPath(logical);
        return true;
      } catch (e) {
        if (e instanceof InputError) return false;
        throw e;
      }
    },
    build: files => contract({ version: 1, id: treeId(files), files }),
    place: (dir, value, files) => {
      for (const l of objectKeys(files)) {
        const src = path.join(dir, l), dst = path.join(dir, prefix(value), l);
        fs.mkdirSync(path.dirname(dst), { recursive: true });
        if (fs.existsSync(dst)) throw new InputError('runtime destination already exists');
        if (l === 'builder-version.json') fs.copyFileSync(src, dst); else fs.renameSync(src, dst);
      }
      for (const name of HTML_PAGES) {
        const page = path.join(dir, name);
        writeLatin1(page, rewritePage(readLatin1(page), value));
      }
    },
  }),
});

export const { identity, paths, validate, seal, retentionPlan, retain, withLogicalView } = store;

export function resource(root: string, logical: string): string {
  const value = identity(root);
  return path.join(root, value && Object.hasOwn(value.files, logical) ? prefix(value) + logical : logical);
}
