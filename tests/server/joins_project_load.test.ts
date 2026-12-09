// A project's samples are what they always were, however lazily parts of them are worked out: every seat hash read is
// the hash of the sample's seats in id order, its library seats included.
import './enclosure_fixture.support.ts';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { test } from 'node:test';
import { loadProject } from '../../server/joins/project.ts';

test('every seat hash is the hash of its sample\'s seats', async () => {
  const project = await loadProject('enclosure');
  assert.ok(project.samples.length > 1);
  for (const sample of project.samples.filter(s => s.stored)) {
    const ids = [...sample.occIds, ...(sample.narration?.keys() ?? [])].sort();
    const physical = crypto.createHash('sha256').update([...sample.occIds].sort().map(id => `${id}:${JSON.stringify(project.occ.get(id)?.world)};`).join('')).digest('hex');
    const withLibrary = crypto.createHash('sha256').update(ids.map(id => `${id}:${JSON.stringify(sample.seat(id)?.world)};`).join('')).digest('hex');
    assert.equal(sample.seatsHash, project.sceneAssets?.length ? withLibrary : physical, sample.label);
    assert.equal(Object.keys(sample).includes('seatsHash'), true, 'a field like any other');
    assert.equal((JSON.parse(JSON.stringify(sample)) as { seatsHash?: string }).seatsHash, sample.seatsHash, 'and serialized like one');
  }
});
