import { bundleLacksData, fetchData, readJsonSnapshot, setJsonSourceHash, staticBundleId } from './data-transport.js';
import { loadResponse } from './save-response.js';

export const errorMessage = (error: unknown, fallback = 'unknown error'): string => error instanceof Error ? error.message : String(error || fallback);

export interface ManagedDocLoadStatus {
  reason: string;
  detail: string;
  source: string;
  loaded: boolean;
  blocksSave: boolean
}
interface FetchApiOrStaticOptions {
  apiUrl: string | null;
  staticPath: string | null;
  apiLabel: string;
  staticLabel?: string;
  apiFallbackError?: string;
  errorFallback?: string;
  signal?: AbortSignal | undefined;
  captureIdentity?: boolean | undefined;
  checkBundle?: boolean;
  requireStaticOnHttp?: boolean;
  acceptApi?: (doc: unknown) => boolean;
  acceptStatic?: (doc: unknown) => boolean;
  clearFailureOnStatic?: boolean;
  owns?: () => boolean;
  onApiError?: (error: unknown) => void;
}

export async function fetchApiOrStaticDoc(options: FetchApiOrStaticOptions): Promise<{ doc: unknown; failure: string; source: '' | 'api' | 'static'; stale: boolean }> {
  const fallback = options.errorFallback ?? 'unknown error';
  let doc: unknown = null;
  let failure = '';
  let source: '' | 'api' | 'static' = '';
  if (options.apiUrl && !staticBundleId()) {
    try {
      const r = await fetch(options.apiUrl, { cache: 'no-store', ...(options.signal ? { signal: options.signal } : {}) });
      if (r.ok) {
        const j = loadResponse(await r.json());
        if (j.ok) {
          doc = j.doc;
          source = 'api';
          if (options.captureIdentity) setJsonSourceHash(doc, j.sourceHash);
        }
        else failure = j.error || options.apiLabel + ' returned not ok';
      } else failure = options.apiLabel + ' HTTP ' + r.status;
    } catch (e) {
      options.onApiError?.(e);
      failure = errorMessage(e, fallback) || (options.apiFallbackError ?? '');
    }
  }
  if (options.owns && !options.owns()) return { doc: null, failure, source: '', stale: true };
  const staticPath = options.staticPath;
  const needsStatic = options.acceptApi ? !options.acceptApi(doc) : !doc && (Boolean(failure) || Boolean(staticBundleId()));
  if (needsStatic && staticPath && !options.signal?.aborted && (!options.checkBundle || !bundleLacksData(staticPath))) {
    try {
      const fetcher = options.signal ? (path: RequestInfo | URL, init?: RequestInit) => fetch(path, { ...init, signal: options.signal || null }) : globalThis.fetch;
      const r = await fetchData(staticPath, fetcher);
      if (r.ok) {
        const sd = options.captureIdentity ? await readJsonSnapshot(r) : await r.json();
        if (!options.acceptStatic || options.acceptStatic(sd)) {
          doc = sd;
          source = 'static';
          if (options.clearFailureOnStatic) failure = '';
        }
      } else if (options.staticLabel && !failure && (!options.requireStaticOnHttp || staticBundleId())) failure = options.staticLabel + ' HTTP ' + r.status;
    } catch (e) { if (!failure) failure = errorMessage(e, fallback); }
  }
  if (options.owns && !options.owns()) return { doc: null, failure, source: '', stale: true };
  return { doc, failure, source, stale: false };
}

export async function loadManagedBuilderDoc<T>(options: {
  apiUrl: string | null; staticPath: string | null; apiLabel: string; staticLabel: string; invalidDetail: string; owns: () => boolean;
  valid: (doc: unknown) => doc is T; skeleton: () => T; current: () => T; setDoc: (doc: T) => void; setStatus: (status: ManagedDocLoadStatus) => void; onApiError: (error: unknown) => void;
}): Promise<T> {
  const { doc, failure, source, stale } = await fetchApiOrStaticDoc({
    apiUrl: options.apiUrl, staticPath: options.staticPath, apiLabel: options.apiLabel, staticLabel: options.staticLabel,
    checkBundle: true, requireStaticOnHttp: true, owns: options.owns, onApiError: options.onApiError
  });
  if (stale) return options.current();
  const valid = Boolean(doc && options.valid(doc));
  options.setDoc(valid ? doc as T : options.skeleton());
  if (doc && !valid) options.setStatus({ reason: 'invalid-doc', detail: options.invalidDetail, source: source || 'unknown', loaded: false, blocksSave: true });
  else if (valid && source === 'api') options.setStatus({ reason: 'loaded', detail: '', source: 'api', loaded: true, blocksSave: false });
  else if (valid && source === 'static') options.setStatus({ reason: failure ? 'static-fallback' : 'loaded-static', detail: failure, source: 'static', loaded: true, blocksSave: false });
  else if (failure) options.setStatus({ reason: 'load-error', detail: failure, source: 'skeleton', loaded: false, blocksSave: true });
  else options.setStatus({ reason: 'missing-durable', detail: '', source: 'skeleton', loaded: false, blocksSave: false });
  return options.current();
}
