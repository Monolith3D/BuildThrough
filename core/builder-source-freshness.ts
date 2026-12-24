import { staticBundleId } from './data-transport.js';
import { loadResponse } from './save-response.js';

const revision = (v: unknown) => typeof v === 'number' && Number.isInteger(v) && v >= 0 ? v : null;

export async function fetchGuideRevision(dataset: unknown, fetchImpl: typeof globalThis.fetch = globalThis.fetch): Promise<number | null> {
  if (typeof fetchImpl !== 'function' || !dataset) return null;
  try {
    const response = await fetchImpl('/source-revisions?dataset=' + encodeURIComponent(String(dataset)), { cache: 'no-store' }), payload = response.ok ? loadResponse(await response.json()) : null;
    return payload?.ok ? revision((payload.doc as { sequence?: unknown } | null)?.sequence) : null;
  } catch (_) { return null; }
}

export function installBuilderFreshnessGuard(options: { window?: Window; document?: Document; dataset?: string; baseline?: () => number | undefined; reload?: () => void; fetch?: typeof globalThis.fetch } = {}) {
  const win = options.window || globalThis.window;
  const doc = options.document || globalThis.document;
  const bundleId = staticBundleId(doc);
  const dataset = String(options.dataset || '');
  const reload = typeof options.reload === 'function' ? options.reload : () => win.location.reload();
  let checking = false, reloading = false;
  const check = async () => {
    if (checking || reloading || (!dataset && !bundleId) || doc?.visibilityState === 'hidden') return false;
    checking = true;
    try {
      const fetchImpl = options.fetch || globalThis.fetch;
      let changed = false;
      if (bundleId) {
        try {
          const res = await fetchImpl('builder-version.json', { cache: 'no-store' });
          const next = res.ok ? await res.json() : null;
          const nextId = next && typeof next === 'object' && 'bundleId' in next ? next.bundleId : undefined;
          changed = typeof nextId === 'string' && /^[a-f0-9]{64}$/.test(nextId) && nextId !== bundleId;
        } catch (_) {}
      } else {
        const next = await fetchGuideRevision(dataset, fetchImpl), shown = options.baseline?.();
        changed = next !== null && shown !== undefined && next !== shown;
      }
      if (changed) {
        reloading = true;
        reload();
        return true;
      }
      return false;
    } finally { checking = false; }
  };
  const onVisibility = () => {
    if (!doc || doc.visibilityState === 'visible') void check();
  };
  const onFocus = () => {
    void check();
  };
  win?.addEventListener?.('focus', onFocus);
  doc?.addEventListener?.('visibilitychange', onVisibility);
  return {
    check, dispose() {
      win?.removeEventListener?.('focus', onFocus);
      doc?.removeEventListener?.('visibilitychange', onVisibility);
    }
  };
}
