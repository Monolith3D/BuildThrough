import { test } from 'node:test';
import assert from 'node:assert/strict';
import { occurrenceSlotIndex } from './playback-ordering.js';

test('parts of one geometry at one place are alternatives of each other', () => {
  const parts={a:{geomId:'same',c:[0.0000005,0,0]},b:{geomId:'same',c:[0.000001,0,0]},c:{geomId:'other',c:[0.000001,0,0]},empty:{}};
  const slots=occurrenceSlotIndex(Object.entries(parts));
  assert.equal(slots.representatives.get('b'),'a','same rounding and geometry identity define alternatives');
  assert.equal(slots.representatives.get('c'),'c');
});
