import { test } from 'node:test';
import assert from 'node:assert/strict';
import { at } from './checked.js';
import { catalogueDetail, parseCatalogue, type CatalogueSnapshot } from './catalogue.js';

function fixture(): CatalogueSnapshot {
  return { schema: 1, revision: 'one', publishedAt: '2026-10-11T00:00:00Z', records: [{ id: 'shared', kind: 'product', name: 'M3 × 8', offers: Array.from({ length: 12 }, (_, index) => ({ label: `Vendor ${index}`, url: `https://example.org/${index}` })), githubSources: [], resources: [] }], bindings: [{ projectId: 'sample', componentId: 'native-id', catalogueId: 'shared' }, { projectId: 'alpha', kitId: 'kit-id', catalogueId: 'shared' }] };
}
test('unlimited suppliers and exact project/native bindings; no name or geometry matching', () => {
  const doc = parseCatalogue(fixture());
  assert.equal(catalogueDetail(doc, 'sample', { componentId: 'native-id' })?.offers.length, 12);
  assert.equal(catalogueDetail(doc, 'alpha', { kit: { id: 'kit-id' } })?.id, 'shared');
  assert.equal(catalogueDetail(doc, 'alpha', { componentId: 'native-id' }), null);
  assert.equal(catalogueDetail(doc, 'sample', { geomId: 'native-id' }), null);
  assert.equal(catalogueDetail(doc, 'sample', { componentId: 'Native-id' }), null);
});
test('public boundary rejects private fields, BOM authority, unsafe links and ambiguous identity', () => {
  for (const field of ['quantity', 'kitContents', 'fusionId', 'privateEvidence']) {
    const doc = fixture();
    Object.assign(at(doc.records, 0), { [field]: 'private' });
    assert.throws(() => parseCatalogue(doc));
  }
  const invalid = fixture();
  at(at(invalid.records, 0).offers, 0).url = 'javascript:alert(1)';
  assert.throws(() => parseCatalogue(invalid));
  const ambiguous = fixture();
  ambiguous.bindings.push(at(ambiguous.bindings, 0));
  assert.throws(() => parseCatalogue(ambiguous));
  const wrongKind = fixture();
  at(wrongKind.records, 0).kind = 'part';
  assert.throws(() => parseCatalogue(wrongKind));
});
