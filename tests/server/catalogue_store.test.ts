import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { CatalogueStore, CatalogueConflict } from '../../server/catalogue_store.ts';
import { serveApp } from './http.support.ts';
test('real routes support read-only GET/HEAD/304 and reject malformed, stale and unauthorized writes', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'catalogue-http-'));
  const saved = process.env.MONOLITH_CATALOGUE_PATH;
  process.env.MONOLITH_CATALOGUE_PATH = path.join(dir, 'public.json');
  t.after(() => {
    if (saved === undefined) delete process.env.MONOLITH_CATALOGUE_PATH;
    else process.env.MONOLITH_CATALOGUE_PATH = saved;
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const doc = { schema: 1, revision: 'one', publishedAt: '2026-10-11', records: [{ id: 'part', kind: 'part', name: 'Part', offers: [], githubSources: [], resources: [] }], bindings: [] };
  const authoring = await serveApp();
  try {
    assert.equal((await authoring.request('POST', '/catalogue-snapshot', { body: doc })).status, 200);
    const first = await authoring.request('GET', '/catalogue.json');
    assert.equal(first.status, 200);
    assert.equal(first.headers['cache-control'], 'public, no-cache');
    assert.equal((await authoring.request('GET', '/catalogue.json', { headers: { 'If-None-Match': String(first.headers.etag) } })).status, 304);
    assert.equal((await authoring.request('HEAD', '/catalogue.json')).body.length, 0);
    assert.equal((await authoring.request('POST', '/catalogue-snapshot', { body: { ...doc, records: [] } })).status, 400);
    assert.equal((await authoring.request('POST', '/catalogue-snapshot', { body: doc, headers: { 'If-Match': 'stale' } })).status, 409);
    assert.equal((await authoring.request('POST', '/catalogue-snapshot', { body: { ...doc, private: 'secret' } })).status, 400);
    assert.equal((await authoring.request('GET', '/catalogue.json')).headers.etag, first.headers.etag);
  } finally { await authoring.close(); }
  const readonly = await serveApp({ readonly: true });
  try {
    assert.equal((await readonly.request('GET', '/catalogue.json')).status, 200);
    assert.equal((await readonly.request('POST', '/catalogue-snapshot', { body: doc })).status, 403);
  } finally { await readonly.close(); }
});
test('atomic publication rejects invalid/stale writes and serves last-good after corruption and restart', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'catalogue-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const filename = path.join(dir, 'catalogue.json');
  const store = new CatalogueStore(filename);
  const one = { schema: 1, revision: 'one', publishedAt: '2026-10-11T00:00:00Z', records: [], bindings: [] };
  const first = store.publish(one, '*');
  fs.writeFileSync(filename, 'corrupt');
  assert.equal(new CatalogueStore(filename).read()?.snapshot.revision, 'one');
  store.publish(one);
  assert.throws(() => store.publish({ ...one, privateEvidence: 'secret' }));
  assert.equal(store.read()?.etag, first.etag);
  assert.throws(() => store.publish(one, 'stale'), CatalogueConflict);
  store.publish({ ...one, revision: 'two' }, first.etag);
  fs.writeFileSync(filename, 'corrupt');
  assert.equal(store.read()?.snapshot.revision, 'two');
  assert.equal(new CatalogueStore(filename).read()?.snapshot.revision, 'one');
  assert.equal(fs.existsSync(filename + '.lock'), false);
});
