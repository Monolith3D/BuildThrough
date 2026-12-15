import { parseCatalogue, type CatalogueSnapshot } from './catalogue.js';

const STORAGE_KEY = 'monolith.catalogue.v1';

export function createCatalogueClient(fetcher: typeof fetch = fetch, storage?: Pick<Storage, 'getItem' | 'setItem'>): () => Promise<CatalogueSnapshot | null> {
  let lastGood: CatalogueSnapshot | null = null;
  let pending: Promise<CatalogueSnapshot | null> | null = null;
  let etag = '';
  try {
    const saved = storage?.getItem(STORAGE_KEY);
    if (saved) lastGood = parseCatalogue(JSON.parse(saved));
  } catch {}
  return () => pending ??= (async () => {
    try {
      const response = await fetcher('/catalogue.json', { cache: 'no-cache', signal: AbortSignal.timeout(8000), headers: etag ? { 'If-None-Match': etag } : {} });
      if (response.status !== 304 && response.ok) {
        lastGood = parseCatalogue(await response.json());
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
