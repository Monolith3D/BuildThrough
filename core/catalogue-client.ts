import { projectId } from './project-links.ts';
import { parseCatalogue, type CatalogueSnapshot } from './catalogue.ts';

const STORAGE_KEY = 'monolith.catalogue.v1';

function readCatalogue(value: unknown): CatalogueSnapshot {
  const snapshot = parseCatalogue(value);
  for (const binding of snapshot.bindings) binding.projectId = projectId(binding.projectId);
  return snapshot;
}

export function createCatalogueClient(fetcher: typeof fetch = fetch, storage?: Pick<Storage, 'getItem' | 'setItem'>): () => Promise<CatalogueSnapshot | null> {
  let lastGood: CatalogueSnapshot | null = null;
  let pending: Promise<CatalogueSnapshot | null> | null = null;
  let etag = '';
  try {
    const saved = storage?.getItem(STORAGE_KEY);
    if (saved) lastGood = readCatalogue(JSON.parse(saved));
  } catch {}
  return () => pending ??= (async () => {
    try {
      const response = await fetcher('/catalogue.json', { cache: 'no-cache', signal: AbortSignal.timeout(8000), headers: etag ? { 'If-None-Match': etag } : {} });
      if (response.status !== 304 && response.ok) {
        lastGood = readCatalogue(await response.json());
        etag = response.headers.get('ETag') ?? '';
        try { storage?.setItem(STORAGE_KEY, JSON.stringify(lastGood)); } catch {}
      }
    } catch {}
    return lastGood;
  })().finally(() => { pending = null; });
}

let client: (() => Promise<CatalogueSnapshot | null>) | undefined;
export function loadCatalogue(): Promise<CatalogueSnapshot | null> {
  if (!client) {
    let storage: Storage | undefined;
    try { storage = globalThis.localStorage; } catch {}
    client = createCatalogueClient(fetch, storage);
  }
  return client();
}
