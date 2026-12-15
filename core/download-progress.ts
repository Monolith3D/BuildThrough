import type { DatasetRow } from './datasets.js';
import type { ProjectPayloadAsset } from './project-payload.js';

const KB = 1024;
const MB = 1024 * 1024;
const MB_THRESHOLD = 1024 * 100;

export interface DownloadProgressSnapshot {
  loaded: number;
  total: number | null;
  fraction: number | null;
  active: boolean;
  started: number
}
interface TransferHandle { advance: (deltaBytes: number) => void; finish: () => void; fail: () => void }
interface Entry {
  key: string;
  loaded: number;
  total: number | null;
  active: boolean;
  done: boolean;
  seeded: boolean
}
export interface DownloadTracker {
  seed: (assets: readonly ProjectPayloadAsset[], expectedKeys?: ReadonlySet<string>) => void;
  begin: (path: string, headerTotal: number | null) => TransferHandle;
  pruneSeeded: () => void;
  snapshot: () => DownloadProgressSnapshot;
  subscribe: (listener: (snapshot: DownloadProgressSnapshot) => void) => () => void;
}

export function formatByteProgress(loaded: number, total: number | null, label = 'Downloading 3D assets'): string {
  if (total !== null && total > 0) {
    const shown = Math.max(0, Math.min(loaded, total));
    return total >= MB_THRESHOLD ? `${label} · ${(shown / MB).toFixed(1)} / ${(total / MB).toFixed(1)} MB` : `${label} · ${Math.round(shown / KB)} / ${Math.max(1, Math.round(total / KB))} KB`;
  }
  if (total === null && loaded > 0) return loaded >= MB_THRESHOLD ? `${label} · ${(loaded / MB).toFixed(1)} MB` : `${label} · ${Math.max(1, Math.round(loaded / KB))} KB`;
  return '';
}

export const normalizeAssetKey = (path: string): string => String(path || '').replace(/[?#].*$/, '').replace(/^(\.\/|\/)+/, '').replace(/^_runtime\/[a-f0-9]{64}\//, '');

export function uncompressedContentLength(response: Pick<Response, 'headers'>): number | null {
  const encoding = response.headers?.get?.('content-encoding')?.trim().toLowerCase() || '';
  if (encoding && encoding !== 'identity') return null;
  const length = Number(response.headers?.get?.('content-length'));
  return Number.isInteger(length) && length > 0 ? length : null;
}

export function expectedBootAssetKeys(ds: DatasetRow, routeView: string, staticBundle: boolean, dsKey = ''): Set<string> {
  const paths: (string | undefined)[] = [ds.manifest, ds.appearances, ds.materialBindings, ds.faceGroups, ds.smartObjects, ...(ds.sceneLibraries || []), ...Object.values(ds.modelChunks || {}).flat()];
  if (ds.instanced) paths.push(ds.lib, ...(ds.libParts || []));
  if (ds.seq) paths.push(`variants/_builder_project/${ds.seq}.json`, `variants/_builder_copy/${ds.seq}.json`, `variants/_look/${ds.seq}.json`);
  if (staticBundle) {
    const configureKey = dsKey || ds.seq;
    if (routeView === 'config') { if (configureKey) paths.push(`variants/_configure/${configureKey}.json`); }
    else if (ds.seq) paths.push(`variants/_sequence/${ds.seq}.json`);
  }
  if (ds.matrix && routeView !== 'about') paths.push(ds.matrix);
  return new Set(paths.filter((p): p is string => !!p).map(normalizeAssetKey));
}

export function createDownloadTracker(): DownloadTracker {
  const knownSizes = new Map<string, number>();
  const entries = new Map<string, Entry>();
  const listeners = new Set<(s: DownloadProgressSnapshot) => void>();
  let serial = 0;
  const snapshot = (): DownloadProgressSnapshot => {
    let loaded = 0;
    let total = 0;
    let active = false;
    let started = 0;
    let unknown = false;
    for (const e of entries.values()) {
      loaded += e.loaded;
      total += e.total ?? e.loaded;
      if (e.active) {
        active = true;
        if (e.total === null) unknown = true;
      }
      if (!e.seeded) started++;
    }
    return unknown ? { loaded, total: null, fraction: null, active, started } : { loaded, total, fraction: total > 0 ? Math.min(1, loaded / total) : null, active, started };
  };
  const emit = () => {
    if (!listeners.size) return;
    const cur = snapshot();
    listeners.forEach(fn => fn(cur));
  };
  return {
    seed(assets, expectedKeys) {
      for (const a of assets) {
        const key = normalizeAssetKey(a.path);
        knownSizes.set(key, a.bytes);
        const existing = [...entries.values()].filter(e => e.key === key);
        if (a.bytes > 0) existing.filter(e => e.active && e.total === null).forEach(e => {
          e.total = Math.max(e.loaded, a.bytes);
        });
        if ((!expectedKeys || expectedKeys.has(key)) && a.bytes > 0 && !existing.length) entries.set(key, { key, loaded: 0, total: a.bytes, active: false, done: false, seeded: true });
      }
      emit();
    },
    begin(path, headerTotal) {
      const key = normalizeAssetKey(path);
      const resolvedTotal = headerTotal ?? knownSizes.get(key) ?? null;
      let entry = entries.get(key);
      if (entry?.seeded && !entry.active && !entry.done) {
        entry.seeded = false;
        entry.active = true;
        entry.total = resolvedTotal ?? entry.total;
      }
      else {
        entry = { key, loaded: 0, total: resolvedTotal, active: true, done: false, seeded: false };
        entries.set(key + '#' + String(++serial), entry);
      }
      const owned = entry;
      emit();
      const settle = () => {
        if (owned.done) return;
        owned.active = false;
        owned.done = true;
        owned.total = owned.loaded;
        emit();
      };
      return {
        advance(deltaBytes) {
          if (owned.done || !(deltaBytes > 0)) return;
          owned.loaded += deltaBytes;
          if (owned.total !== null && owned.loaded > owned.total) owned.total = owned.loaded;
          emit();
        },
        finish: settle, fail: settle,
      };
    },
    pruneSeeded() {
      for (const [id, e] of entries) if (e.seeded && !e.active && !e.done) entries.delete(id);
      emit();
    },
    snapshot,
    subscribe(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
  };
}

export function followDownloads(tracker: DownloadTracker, render: (snapshot: DownloadProgressSnapshot) => void): () => void {
  const req = typeof requestAnimationFrame === 'function' ? requestAnimationFrame : (fn: () => void) => Number(setTimeout(fn, 50));
  const cancel = typeof requestAnimationFrame === 'function' ? cancelAnimationFrame : (id: number) => { clearTimeout(id); };
  let pending: number | null = null;
  const unsub = tracker.subscribe(() => {
    if (pending === null) pending = req(() => {
      pending = null;
      render(tracker.snapshot());
    });
  });
  return () => {
    unsub();
    if (pending !== null) {
      cancel(pending);
      pending = null;
    }
  };
}

let activeTracker: DownloadTracker | null = null;
export const setActiveDownloadTracker = (tracker: DownloadTracker | null): void => { activeTracker = tracker; };
export const activeDownloadTracker = (): DownloadTracker | null => activeTracker;

export function trackFetchResponse(path: string, response: Response, tracker: DownloadTracker | null = activeTracker): Response {
  const key = normalizeAssetKey(path);
  if (!tracker || !response.ok || !response.body || typeof response.body.getReader !== 'function' || typeof ReadableStream !== 'function' || key === 'payload.json' || key.endsWith('/payload.json')) return response;
  const handle = tracker.begin(path, uncompressedContentLength(response));
  const reader = response.body.getReader();
  return new Response(new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const { done, value } = await reader.read();
        if (done) {
          handle.finish();
          controller.close();
          return;
        }
        handle.advance(value.byteLength);
        controller.enqueue(value);
      } catch (error) {
        handle.fail();
        controller.error(error);
      }
    },
    cancel(reason) {
      handle.fail();
      return reader.cancel(reason);
    },
  }), { status: response.status, statusText: response.statusText, headers: response.headers });
}

export async function readResponseBytes(response: Response, path: string, tracker: DownloadTracker | null = activeTracker): Promise<Uint8Array> {
  if (!tracker || !response.body || typeof response.body.getReader !== 'function') return new Uint8Array(await response.arrayBuffer());
  const handle = tracker.begin(path, uncompressedContentLength(response));
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (; ;) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      size += value.byteLength;
      handle.advance(value.byteLength);
    }
  } catch (error) {
    handle.fail();
    throw error;
  }
  handle.finish();
  const joined = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    joined.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return joined;
}

interface GltfLikeLoader<Asset> {
  loadAsync: (url: string) => Promise<Asset>;
  parseAsync: (data: ArrayBuffer, path: string) => Promise<Asset>
}
export function createTrackedGltfLoader<Asset>(gltfLoader: GltfLikeLoader<Asset>, fetchImpl?: typeof fetch): GltfLikeLoader<Asset> {
  return {
    async loadAsync(url) {
      if (!activeTracker) return gltfLoader.loadAsync(url);
      const response = await (fetchImpl || globalThis.fetch)(url);
      if (!response.ok) throw new Error('Model ' + url + ': HTTP ' + response.status);
      const bytes = await readResponseBytes(response, url);
      return gltfLoader.parseAsync(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer, url.replace(/[^/]*$/, ''));
    },
    parseAsync: (data, path) => gltfLoader.parseAsync(data, path),
  };
}
