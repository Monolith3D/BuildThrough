// THE CHOICE STRIP'S LAYOUT (core/primitives.ts stripLayout): every choice the build made is shown, each label on one
// line. One row of content-sized columns wherever the natural widths fit, otherwise equal columns at least as wide as
// the widest cell, in the fewest balanced rows.
// Run from the repo root:  node core/strip-layout.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { stripLayout } from './primitives.js';

const nine = [92, 68, 76, 52, 88, 96, 84, 84, 150];   // nine choice cells' content at the label size (one-row cells add 28, wrapped cells 24)

test('every choice on one row where their natural widths fit', () => {
  assert.deepEqual(stripLayout(nine, 1236), { cols: 9, track: 'auto' });
  assert.deepEqual(stripLayout(nine, 1142), { cols: 9, track: 'auto' }, 'exactly their sum');
});

test('otherwise equal columns as wide as the widest cell, in balanced rows', () => {
  assert.deepEqual(stripLayout(nine, 788), { cols: 3, track: 'equal' }, 'four would fit at 178px, but nine over four rows is 3 3 3, never 4 4 1');
  assert.deepEqual(stripLayout(nine, 358), { cols: 2, track: 'equal' });
  assert.deepEqual(stripLayout(nine, 1000), { cols: 5, track: 'equal' }, 'five fit at 178px: five over four');
});

test('a narrow box still holds one column, and an empty strip asks for one', () => {
  assert.deepEqual(stripLayout(nine, 120), { cols: 1, track: 'equal' });
  assert.deepEqual(stripLayout([], 1236), { cols: 1, track: 'equal' });
});

test('the rows count with the wrapped padding, so a tablet takes two rows, not three', () => {
  // a 788px tablet strip whose widest label is 132px: wrapped cells are 156px, five fit (five over four). Counted with
  // the one-row 28px they were 160px, four fit, and nine fell to three rows of three
  const tablet = [92, 68, 76, 52, 88, 96, 84, 84, 132];
  assert.deepEqual(stripLayout(tablet, 788), { cols: 5, track: 'equal' });
  assert.deepEqual(stripLayout(tablet, 788, 28, 28), { cols: 3, track: 'equal' }, 'the old count, for the record');
});

test('a short build divides the row between the choices it has', () => {
  assert.deepEqual(stripLayout([82, 102], 1236), { cols: 2, track: 'auto' });
});
