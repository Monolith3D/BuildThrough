// A way out along a slot of 500 mm, on real solids. A shorter slot does not show a check that takes the whole way for its start.
import { scene, skip } from './joins_seat_ways.support.ts';
import assert from 'node:assert/strict';
import { test } from 'node:test';

test('a part leaves along a long open slot', { skip }, async () => {
  const long = await scene('long').read('nut in a long slot');
  assert.deepEqual([long['+y']?.clear, long['+y']?.seatConfirmed, long['+z']?.clear], [true, undefined, false], JSON.stringify(long));
});
