import { staticBundleId } from './data-transport.js';
import { loadResponse } from './save-response.js';

export interface SourceRevisions { project: number | null; sequence: number | null }
interface RevisionDocument { sourceRevision?: unknown; _rev?: unknown }

const revision = (v: unknown) => typeof v === 'number' && Number.isInteger(v) && v >= 0 ? v : null;
const completeRevisions = (r: SourceRevisions | null) => r && r.project != null && r.sequence != null ? r : null;

export const builderSourceRevisions = (projectDocument: RevisionDocument | null | undefined, sequenceDocument: RevisionDocument | null | undefined): SourceRevisions =>
  ({ project: revision(projectDocument?.sourceRevision), sequence: revision(sequenceDocument?._rev) });

export const builderSourcesChanged = (baseline: SourceRevisions | null | undefined, next: SourceRevisions | null | undefined) =>
  !!baseline && !!next && (['project', 'sequence'] as const).some(f => baseline[f] != null && next[f] != null && baseline[f] !== next[f]);

async function jsonDocument(response: Response | null | undefined): Promise<RevisionDocument | null> {
  if (!response || !response.ok) return null;
  const payload = loadResponse(await response.json());
  return payload.ok && payload.doc && typeof payload.doc === 'object' ? payload.doc : null;
}

export async function fetchBuilderSourceRevisions(dataset: unknown, fetchImpl: typeof globalThis.fetch = globalThis.fetch) {
  if (typeof fetchImpl !== 'function' || !dataset) return null;
  const encoded = encodeURIComponent(String(dataset));
  try {
    const doc = await jsonDocument(await fetchImpl('/source-revisions?dataset=' + encoded, { cache: 'no-store' })) as SourceRevisions | null;
    const rev = completeRevisions(doc && { project: revision(doc.project), sequence: revision(doc.sequence) });
    if (rev) return rev;
  } catch (_) {}
  try {
    const [pRes, sRes] = await Promise.all([fetchImpl('/load-builder-project?dataset=' + encoded, { cache: 'no-store' }), fetchImpl('/load-sequence?dataset=' + encoded, { cache: 'no-store' })]);
    const [pDoc, sDoc] = await Promise.all([jsonDocument(pRes), jsonDocument(sRes)]);
    return completeRevisions(builderSourceRevisions(pDoc, sDoc));
  } catch (_) { return null; }
}

export function installBuilderFreshnessGuard(options: { window?: Window; document?: Document; dataset?: string; baseline?: SourceRevisions | (() => SourceRevisions); reload?: () => void; fetch?: typeof globalThis.fetch } = {}) {
  const win = options.window || globalThis.window;
  const doc = options.document || globalThis.document;
  const bundleId = staticBundleId(doc);
  const dataset = String(options.dataset || '');
  const rawBaseline = options.baseline;
  const baseline: () => SourceRevisions | undefined = typeof rawBaseline === 'function' ? rawBaseline : () => rawBaseline;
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
        const next = await fetchBuilderSourceRevisions(dataset, fetchImpl);
        changed = !!next && builderSourcesChanged(baseline(), next);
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
