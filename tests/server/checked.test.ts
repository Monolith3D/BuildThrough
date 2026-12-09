// The Node checked reads return what is there and throw once the caller's proof breaks.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { at, f32At, f64At, got, i32At, must, nonNull, numAt, present, u16At, u32At, u8At } from '../../server/checked.ts';

test('at returns present elements, including falsy ones', () => {
  assert.equal(at([4, 0, 6], 1), 0);
  assert.equal(at('ab', 1), 'b');
  assert.equal(at([null, 1], 0), null);
});

test('at throws a RangeError past either end', () => {
  assert.throws(() => at([1, 2], 2), { name: 'RangeError', message: 'index 2 out of range (length 2)' });
  assert.throws(() => at([1, 2], -1), RangeError);
});

test('must passes present values through and throws on null or undefined', () => {
  assert.equal(must(0, 'zero'), 0);
  assert.equal(must('', 'empty'), '');
  assert.throws(() => must(undefined, 'the part'), { name: 'TypeError', message: 'the part is missing' });
  assert.throws(() => must(null, 'the mesh'), { name: 'TypeError', message: 'the mesh is missing' });
});

test('got reads a present key and throws on a missing one', () => {
  const map = new Map([['a', 0]]);
  assert.equal(got(map, 'a'), 0);
  assert.throws(() => got(map, 'b'), { name: 'RangeError', message: 'key b is missing from the map' });
});

test('the numeric readers read their own list kind and throw out of range', () => {
  assert.equal(numAt([1, 0], 1), 0);
  assert.equal(f64At(new Float64Array([0.25]), 0), 0.25);
  assert.equal(f32At(new Float32Array([1.5]), 0), 1.5);
  assert.equal(i32At(new Int32Array([-3]), 0), -3);
  assert.equal(u32At(new Uint32Array([7]), 0), 7);
  assert.equal(u16At(new Uint16Array([9]), 0), 9);
  assert.equal(u8At(Buffer.from([255]), 0), 255);
  for (const read of [() => numAt([], 0), () => f64At(new Float64Array(1), 1), () => f32At(new Float32Array(0), 0),
    () => i32At(new Int32Array(2), 5), () => u32At(new Uint32Array(0), 0), () => u16At(new Uint16Array(0), 0),
    () => u8At(new Uint8Array(3), 3)]) {
    assert.throws(read, RangeError);
  }
});

test('present and nonNull retain their distinct absent-value contracts', () => {
  assert.equal(present(null), null);
  assert.equal(present(false), false);
  assert.equal(present(0), 0);
  assert.doesNotThrow(() => { nonNull(undefined); });
  assert.equal(nonNull(''), '');
  assert.equal(nonNull(false), false);
  assert.throws(() => present(undefined, 'frame'), { message: 'Internal error: frame is missing.' });
  assert.throws(() => nonNull(null, 'frame'), { message: 'Internal error: frame is null.' });
  assert.throws(() => present(undefined), { message: 'Internal error: value is missing.' });
  assert.throws(() => nonNull(null), { message: 'Internal error: value is null.' });
});
