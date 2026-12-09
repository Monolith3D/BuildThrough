import { parseCatalogue, type CatalogueSnapshot } from './catalogue.js';

export function createCatalogueClient(fetcher: typeof fetch = fetch, storage?: Pick<Storage, 'getItem' | 'setItem'>): () => Promise<CatalogueSnapshot | null> {
  let lastGood: CatalogueSnapshot | null = null;
  let pending: Promise<CatalogueSnapshot | null> | null = null;
  let etag = '';
  try {
    const saved = storage?.getItem('monolith.catalogue.v1');
    if (saved) lastGood = parseCatalogue(JSON.parse(saved));
  } catch {}
  return () => {
    if (pending) return pending;
    pending = (async () => {
      try {
        const response = await fetcher('/catalogue.json', {
          cache: 'no-cache', signal: AbortSignal.timeout(8000),
          headers: etag ? { 'If-None-Match': etag } : {},
        });
        if (response.status === 304) return lastGood;
        if (!response.ok) return lastGood;
        const next = parseCatalogue(await response.json());
        lastGood = next;
        etag = response.headers.get('ETag') ?? '';
        try { storage?.setItem('monolith.catalogue.v1', JSON.stringify(next)); } catch {}
      } catch {}
      return lastGood;
    })().finally(() => { pending = null; });
    return pending;
  };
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
