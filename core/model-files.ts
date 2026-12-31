import type { Object3D } from 'three';
import { at } from './checked.js';
import { DATASETS } from './datasets.js';
import { runtimeResourceURL, sha256Hex } from './data-transport.js';

export interface ModelAsset { scene: Object3D }
export interface ModelLoader { loadAsync: (path: string) => Promise<ModelAsset> }

const ADDRESSED = /\.([a-f0-9]{64})\.glb$/, STORE = 'builder-models';
export const modelName = (path: string): string => ADDRESSED.test(path) ? path.slice(path.lastIndexOf('/') + 1) : path;
const address = (name: string): string => new URL(STORE + '/' + name, globalThis.document?.baseURI || location.href).href;
let opened: Promise<Cache | undefined> | undefined;
const store = () => opened ??= Promise.resolve().then(() => globalThis.caches?.open(STORE)).catch(() => undefined);
async function kept(name: string): Promise<Response | undefined> {
  if (!ADDRESSED.test(name)) return;
  try { return await (await store())?.match(address(name)); } catch { return undefined; }
}

const coming = new Map<string, Promise<ArrayBuffer>>(), received = new Map<string, number>(), taken = new Set<string>(), followers = new Set<() => void>();

async function fetched(path: string, name: string): Promise<ArrayBuffer> {
  received.set(name, 0);
  taken.delete(name);
  const response = await fetch(runtimeResourceURL(path)), chunks: Uint8Array<ArrayBuffer>[] = [], digest = ADDRESSED.exec(name)?.[1];
  if (!response.ok) throw new Error('Model ' + path + ': HTTP ' + String(response.status));
  let size = 0;
  for (const reader = response.body?.getReader(); reader;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    received.set(name, size += value.byteLength);
    followers.forEach(follow => { follow(); });
  }
  const bytes = await new Blob(chunks).arrayBuffer(), hash = digest ? await sha256Hex(bytes) : null;
  if (hash && hash !== digest) throw new Error('Model ' + path + ' could not be verified. Reload the page.');
  taken.add(name);
  if (hash) void store().then(cache => cache?.put(address(name), new Response(bytes))).catch(() => {});
  return bytes;
}
const unpack = (bytes: ArrayBuffer): Promise<ArrayBuffer> => {
  const head = new Uint8Array(bytes, 0, 2);
  return head[0] === 0x1f && head[1] === 0x8b ? new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer() : Promise.resolve(bytes);
};

export function modelBytes(path: string): Promise<ArrayBuffer> {
  const name = modelName(path), started = coming.get(name);
  if (started) return started;
  const job = kept(name).then(async response => {
    const bytes = await response?.arrayBuffer().catch(() => undefined);
    return unpack(bytes ?? await fetched(path, name));
  });
  coming.set(name, job);
  const done = (): void => { coming.delete(name); };
  job.then(done, done);
  return job;
}

export interface Download { loaded: number; total: number | null }
export async function followModels(paths: readonly string[], sizeOf: (name: string) => number | undefined, show: (progress: Download) => void): Promise<() => void> {
  const names = [...new Set(paths.map(modelName))], here = await Promise.all(names.map(kept)), missing = names.filter((name, i) => !here[i] && !taken.has(name));
  if (!missing.length) return () => {};
  const sizes = missing.map(sizeOf), total = sizes.every(size => size !== undefined) ? sizes.reduce((sum, size) => sum + size, 0) : null;
  missing.forEach(name => { if (!coming.has(name)) received.delete(name); });
  const follow = (): void => { show({ loaded: missing.reduce((sum, name) => sum + (received.get(name) ?? 0), 0), total }); };
  followers.add(follow);
  follow();
  return () => { followers.delete(follow); };
}

export async function forgetOldModels(): Promise<void> {
  const cache = await store();
  if (!cache) return;
  const named = new Set(Object.values(DATASETS).flatMap(ds => [ds.lib, ...ds.libParts ?? [], ...Object.values(ds.modelChunks ?? {}).flat()]).map(path => modelName(path ?? '')));
  try {
    for (const request of await cache.keys()) if (!named.has(modelName(at(request.url.split('?'), 0)))) await cache.delete(request);
  } catch {}
}
