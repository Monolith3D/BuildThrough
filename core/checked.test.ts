// The checked reads return what is there and throw once the caller's proof breaks.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { at, must } from './checked.js';

test('at returns present elements, including falsy ones', () => {
  assert.equal(at([4, 0, 6], 1), 0);
  assert.equal(at('ab', 1), 'b');
  assert.equal(at(new Float32Array([1.5, 2]), 0), 1.5);
});

test('at throws a RangeError past either end', () => {
  assert.throws(() => at([1, 2], 2), {name: 'RangeError', message: 'index 2 out of range (length 2)'});
  assert.throws(() => at([1, 2], -1), RangeError);
});

test('must passes present values through and throws on null or undefined', () => {
  assert.equal(must(0, 'zero'), 0);
  assert.equal(must('', 'empty'), '');
  assert.throws(() => must(undefined, 'the part'), {name: 'TypeError', message: 'the part is missing'});
  assert.throws(() => must(null, 'the canvas'), {name: 'TypeError', message: 'the canvas is missing'});
});
