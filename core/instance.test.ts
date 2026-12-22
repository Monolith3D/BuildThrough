import { test } from 'node:test';
import assert from 'node:assert/strict';

const { claimOccurrenceSlot, indexOccurrenceSlots, occurrenceSlotRepresentative, uniqueOccurrenceSlots } = await import('./instance.js');
const { setModel } = await import('./state-model.js');
const { registryEntries } = await import('./state-doubles.support.ts');

const identity = [1,0,0,0,0,1,0,0,0,0,1,0,0,0,0,1], shifted = [1,0,0,12,0,1,0,0,0,0,1,0,0,0,0,1];

test('parts with one geometry in one place share a slot, and one of them is drawn', () => {
  const registry = new Map(registryEntries([['occ|a', { geomId: 'shared', m: identity }], ['occ|b', { geomId: 'shared', m: [...identity] }], ['occ|c', { geomId: 'shared', m: shifted }]]));
  indexOccurrenceSlots(registry);
  setModel('registry', registry);
  assert.equal(occurrenceSlotRepresentative('occ|b'), 'occ|a');
  assert.equal(occurrenceSlotRepresentative('occ|c'), 'occ|c');
  const owners = new Map<string, string>();
  assert.deepEqual(['occ|a', 'occ|a', 'occ|b', 'occ|c'].map(key => claimOccurrenceSlot(owners, key)), [true, true, false, true]);
  assert.deepEqual(uniqueOccurrenceSlots(['occ|b', 'occ|a', 'occ|c']), ['occ|b', 'occ|c'], 'the first one asked for counts');
});
