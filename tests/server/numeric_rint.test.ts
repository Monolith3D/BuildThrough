// numpy.rint and numpy.round keep the sign of a zero result.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { npRound, rint } from '../../server/numeric.ts';

test('rint rounds half to even', () => {
  const cases: [number, number][] = [[0.5, 0], [1.5, 2], [2.5, 2], [-1.5, -2], [-2.5, -2], [2.4, 2], [2.6, 3], [-2.6, -3]];
  for (const [value, expected] of cases) assert.equal(rint(value), expected, String(value));
});

test('a negative value that rounds to zero stays -0.0 as in numpy', () => {
  for (const value of [-0.4, -0.5, -0.1, -0, -1e-9]) assert.ok(Object.is(rint(value), -0), String(value));
  for (const value of [0.4, 0.5, 0, 1e-9]) assert.ok(Object.is(rint(value), 0), String(value));
  assert.ok(Object.is(npRound(-0.00001, 3), -0));
  assert.ok(Object.is(npRound(0.00001, 3), 0));
  assert.equal(npRound(-0.00006, 4), -0.0001);
  assert.equal(npRound(-1.23456, 3), -1.235);
});
