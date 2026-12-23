import { bundleLacksData, fetchData, readJsonSnapshot, setJsonSourceHash, staticBundleId } from './data-transport.js';
import { loadResponse } from './save-response.js';

export const errorMessage = (error: unknown, fallback = 'unknown error'): string => error instanceof Error ? error.message : String(error || fallback);

interface FetchApiOrStaticOptions {
  apiUrl: string | null;
  staticPath: string | null;
  apiLabel: string;
  staticLabel?: string;
  apiFallbackError?: string;
  errorFallback?: string;
  captureIdentity?: boolean | undefined;
  checkBundle?: boolean;
  requireStaticOnHttp?: boolean;
  acceptApi?: (doc: unknown) => boolean;
  acceptStatic?: (doc: unknown) => boolean;
  clearFailureOnStatic?: boolean;
  owns?: () => boolean;
}

export async function fetchApiOrStaticDoc(options: FetchApiOrStaticOptions): Promise<{ doc: unknown; failure: string; source: '' | 'api' | 'static'; stale: boolean }> {
  const fallback = options.errorFallback ?? 'unknown error';
  let doc: unknown = null;
  let failure = '';
  let source: '' | 'api' | 'static' = '';
  if (options.apiUrl && !staticBundleId()) {
    try {
      const r = await fetch(options.apiUrl, { cache: 'no-store' });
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
      failure = errorMessage(e, fallback) || (options.apiFallbackError ?? '');
    }
  }
  if (options.owns && !options.owns()) return { doc: null, failure, source: '', stale: true };
  const staticPath = options.staticPath;
  const needsStatic = options.acceptApi ? !options.acceptApi(doc) : !doc && (Boolean(failure) || Boolean(staticBundleId()));
  if (needsStatic && staticPath && (!options.checkBundle || !bundleLacksData(staticPath))) {
    try {
      const r = await fetchData(staticPath);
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

export async function loadBuilderDoc<T>(options: Pick<FetchApiOrStaticOptions, 'apiUrl' | 'staticPath' | 'apiLabel' | 'staticLabel'> & {
  owns: () => boolean; valid: (doc: unknown) => doc is T; empty: () => T; current: () => T; install: (doc: T) => void;
}): Promise<T> {
  const { doc, failure, stale } = await fetchApiOrStaticDoc({ ...options, checkBundle: true, requireStaticOnHttp: true, clearFailureOnStatic: true });
  if (stale) return options.current();
  const valid = options.valid(doc);
  if (failure || (doc && !valid)) console.warn('[builder] ' + options.staticLabel + ': ' + (failure || 'the document has an invalid shape'));
  options.install(valid ? doc : options.empty());
  return options.current();
}
