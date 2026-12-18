import { at, must } from './checked.js';
import { trackFetchResponse } from './download-progress.js';

const HEX64 = /^[a-f0-9]{64}$/;
const DATA_PATH = /^variants\/.+\.(?:json|jpe?g|png|webp|svg|hdr|txt|woff2?)$/;
interface RuntimeIdentity { version: 1; id: string; files: Record<string, string> }
interface DataIdentity { version: 1 | 2; files: Record<string, string> }

export function staticBundleId(doc: Document | undefined = globalThis.document): string | null {
  const value = doc?.documentElement?.dataset?.builderBundle;
  return typeof value === 'string' && HEX64.test(value) ? value : null;
}

export function builderPage(): boolean {
  if (staticBundleId()) return true;
  try {
    return new URLSearchParams(location.search).get('builder') === '1' || /(^|\/)builder\.html$/i.test(location.pathname);
  } catch (_) {
    return false;
  }
}

const plainBundlePath = (key: string) => !/[\\?#%:]/.test(key) && !key.split('/').some(p => !p || p === '.' || p === '..');
const hashMap = (v: unknown, keyOk: (k: string) => boolean): v is Record<string, string> => !!v && typeof v === 'object' && !Array.isArray(v) && Object.entries(v).every(([k, h]) => keyOk(k) && typeof h === 'string' && HEX64.test(h));
const splitPath = (path: string) => {
  const end = path.search(/[?#]/);
  return end < 0 ? [path, ''] as const : [path.slice(0, end), path.slice(end)] as const;
};
const stripLead = (path: string) => at(path.split(/[?#]/, 1), 0).replace(/^\.\//, '').replace(/^\/(?!\/)/, '');

const runtimeIdentities = new WeakMap<Document, RuntimeIdentity>();
const dataIdentities = new WeakMap<Document, DataIdentity>();
const absentFileLists = new WeakMap<Document, ReadonlySet<string>>();

function runtimeIdentity(): RuntimeIdentity | undefined {
  const doc = globalThis.document, id = doc?.documentElement?.dataset?.builderRuntime;
  if (!staticBundleId() || !id) return undefined;
  let value = runtimeIdentities.get(doc);
  if (!value) {
    const source = doc.getElementById?.('builder-runtime-identity')?.textContent;
    const p: unknown = source ? JSON.parse(source) : null;
    if (!HEX64.test(id) || !p || typeof p !== 'object' || !('version' in p) || p.version !== 1 || !('id' in p) || p.id !== id || !('files' in p) || !hashMap(p.files, plainBundlePath))
      throw new Error('Invalid Builder runtime identity. Reload the current release.');
    runtimeIdentities.set(doc, value = p as RuntimeIdentity);
  }
  return value;
}

const addressedData = (logical: string, digest: string): string => logical.replace(/(\.[^./]+)$/, '.' + digest + '$1');

export function runtimeResourceURL(path: string): string {
  const [base, suffix] = splitPath(path);
  const logical = base.replace(/^\.\//, '').replace(/^\/(?!\/)/, '');
  const value = runtimeIdentity();
  if (value && Object.prototype.hasOwnProperty.call(value.files, logical)) return './_runtime/' + value.id + '/' + logical + suffix;
  const data = dataIdentity();
  if (data?.version === 2 && Object.prototype.hasOwnProperty.call(data.files, logical)) return addressedData(base, must(data.files[logical], 'data hash')) + suffix;
  return path;
}

function dataIdentity(): DataIdentity | undefined {
  if (!staticBundleId()) return undefined;
  const doc = globalThis.document;
  let cached = dataIdentities.get(doc);
  if (!cached) {
    const source = doc.getElementById?.('builder-data-identity')?.textContent;
    if (!source) return undefined;
    const p: unknown = JSON.parse(source);
    if (!p || typeof p !== 'object' || !('version' in p) || (p.version !== 1 && p.version !== 2) || !('files' in p) || !hashMap(p.files, k => DATA_PATH.test(k) && plainBundlePath(k)))
      throw new Error('Invalid Builder data identity. Reload the current release.');
    dataIdentities.set(doc, cached = p as DataIdentity);
  }
  return cached;
}

function dataHash(path: string): string | undefined {
  const hashes = dataIdentity()?.files;
  const key = at(path.split(/[?#]/, 1), 0).replace(/^\.\//, '');
  return hashes && Object.prototype.hasOwnProperty.call(hashes, key) ? hashes[key] : undefined;
}

function absentFiles(): ReadonlySet<string> | undefined {
  if (staticBundleId()) return undefined;
  const doc = globalThis.document;
  if (!doc || typeof doc.getElementById !== 'function') return undefined;
  let cached = absentFileLists.get(doc);
  if (!cached) {
    const source = doc.getElementById('builder-absent-files')?.textContent;
    if (!source) return undefined;
    try {
      const p: unknown = JSON.parse(source);
      if (!p || typeof p !== 'object' || Array.isArray(p) || !('version' in p) || p.version !== 1 || !('files' in p) || !Array.isArray(p.files)) return undefined;
      absentFileLists.set(doc, cached = new Set(p.files.filter((e): e is string => typeof e === 'string' && plainBundlePath(e))));
    } catch (_) { return undefined; }
  }
  return cached;
}

export function bundleLacksData(path: string): boolean {
  const key = stripLead(path);
  if (staticBundleId()) {
    const data = dataIdentity()?.files, runtime = runtimeIdentity()?.files;
    if (key.endsWith('.json')) return data ? !Object.prototype.hasOwnProperty.call(data, key) : false;
    if (!data && !runtime) return false;
    return ![data, runtime].some(files => !!files && Object.prototype.hasOwnProperty.call(files, key));
  }
  return absentFiles()?.has(key) ?? false;
}

export function dataResourceURL(path: string): string {
  const runtime = runtimeResourceURL(path);
  if (runtime !== path) return runtime;
  const digest = dataHash(path);
  const id = digest || staticBundleId();
  if (!id) return path;
  const hashAt = path.indexOf('#');
  const base = hashAt < 0 ? path : path.slice(0, hashAt);
  const fragment = hashAt < 0 ? '' : path.slice(hashAt);
  return base + (base.includes('?') ? '&' : '?') + 'v=' + id + fragment;
}

export function fetchData(path: string, fetchImpl: typeof fetch = globalThis.fetch): Promise<Response> {
  const hash = dataHash(path);
  const integrity = hash ? 'sha256-' + btoa(String.fromCharCode(...must(hash.match(/../g), 'data hash bytes').map(b => parseInt(b, 16)))) : undefined;
  return fetchImpl(dataResourceURL(path), { cache: staticBundleId() ? 'default' : 'no-store', ...(integrity ? { integrity } : {}) })
    .then(r => trackFetchResponse(path, r))
    .catch((error: unknown) => {
      if (hash && (error as Error | null | undefined)?.name !== 'AbortError') throw new Error('Builder data could not be loaded or verified. Reload the current release.');
      throw error;
    });
}

const sourceHashes = new WeakMap<object, Promise<string | null>>();
export async function readJsonSnapshot(response: Response): Promise<unknown> {
  const hash = globalThis.crypto?.subtle && typeof response.clone === 'function'
    ? response.clone().arrayBuffer().then(bytes => crypto.subtle.digest('SHA-256', bytes)).then(bytes => Array.from(new Uint8Array(bytes), b => b.toString(16).padStart(2, '0')).join('')).catch(() => null)
    : Promise.resolve(null);
  const value: unknown = await response.json();
  if (value && typeof value === 'object') sourceHashes.set(value, hash);
  return value;
}
export const jsonSourceHash = (value: unknown): Promise<string | null> => value && typeof value === 'object' ? sourceHashes.get(value) || Promise.resolve(null) : Promise.resolve(null);
export function setJsonSourceHash(value: unknown, hash: unknown): void {
  if (value && typeof value === 'object' && typeof hash === 'string' && HEX64.test(hash)) sourceHashes.set(value, Promise.resolve(hash));
}
export function copyJsonSourceHash(source: object, target: object): void {
  const hash = sourceHashes.get(source);
  if (hash) sourceHashes.set(target, hash);
}
