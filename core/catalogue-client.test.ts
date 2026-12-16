import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createCatalogueClient } from './catalogue-client.js';
const snapshot = { schema: 1, revision: 'one', publishedAt: '2026-10-11T00:00:00Z', records: [], bindings: [] };
test('catalogue client revalidates independently and retains last-good on 304, corrupt updates and offline', async () => {
  const responses = [new Response(JSON.stringify(snapshot), { headers: { ETag: '"one"' } }), new Response(null, { status: 304 }), new Response('{"private":true}'), new Response(null, { status: 503 })];
  const fetcher: typeof fetch = async (_url, init) => {
    if (responses.length < 4) assert.equal((init?.headers as Record<string, string>)['If-None-Match'], '"one"');
    assert.equal(init?.cache, 'no-cache');
    const response = responses.shift();
    assert.ok(response);
    return response;
  };
  const client = createCatalogueClient(fetcher);
  for (let i = 0; i < 4; i++) assert.equal((await client())?.revision, 'one');
});
test('valid persisted cache works offline; corrupt cache never blocks BOM', async () => {
  const offline: typeof fetch = async () => { throw new Error('offline'); };
  assert.equal((await createCatalogueClient(offline, { getItem: () => JSON.stringify(snapshot), setItem: () => {} })())?.revision, 'one');
  assert.equal(await createCatalogueClient(offline, { getItem: () => '{', setItem: () => {} })(), null);
});

test('a cached binding for a former name still finds the component offline', async () => {
  const { installProjectLinks } = await import('./project-links.js');
  const { catalogueDetail } = await import('./catalogue.js');
  installProjectLinks([{ project: 'a1', slug: 'desk', previousSlugs: ['sample'] }]);
  try {
    const doc = { ...snapshot, records: [{ id: 'item', kind: 'part', name: 'Bolt', offers: [], githubSources: [], resources: [], images: [] }],
      bindings: [{ projectId: 'sample', componentId: 'native', catalogueId: 'item' }] };
    const client = createCatalogueClient(async () => { throw new Error('offline'); }, { getItem: () => JSON.stringify(doc), setItem() {} });
    assert.equal(catalogueDetail(await client(), 'a1', { componentId: 'native' })?.id, 'item');
  } finally { installProjectLinks([]); }
});
