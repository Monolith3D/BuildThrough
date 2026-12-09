// TWO COLUMNS WHERE THE ROOM IS HORIZONTAL: when the bottom bar has enough width, the configurator and
// the parts list each get two columns. Wherever there is more space horizontally than vertically, the
// modules that allow it switch to double columns.
//
// It is not a width query and it is not the placement axis - it is the SHAPE of the island's own content
// box, and the two come apart in both directions: a phone held in landscape holds the SIDEBAR at a
// square 390x390 and must stay on one column, while a portrait tablet is a 768x512 BOTTOM BAR and has
// the room for two. The boxes below are the six situations measured in a browser, not invented.
import test from 'node:test';
import assert from 'node:assert/strict';

const { islandColumns } = await import('./island-frame.js');

test('the six situations get the columns their room affords', () => {
  const cells: [string, number, number, string][] = [
    // what,                island content box (w x h),  answer
    ['desktop full, sidebar',        380,  868, 'one'],
    ['desktop half-screen, bottom',  668,  420, 'two'],
    ['tablet landscape, sidebar',    430,  768, 'one'],
    ['tablet portrait, bottom',      768,  512, 'two'],
    ['phone landscape, sidebar',     390,  390, 'one'],
    ['phone portrait, bottom',       390,  422, 'one'],
  ];
  for (const [what, w, h, answer] of cells)
    assert.equal(islandColumns(w, h, null), answer,
      what + ' (' + w + 'x' + h + ', aspect ' + (w / h).toFixed(2) + ')');
});

test('a box that is wide but not roomy keeps one good column instead of two cramped ones', () => {
  // A column has to hold a tracker row - a 26px count rail, a 9px gap and a part name on one line - or a
  // Configure row, whose segmented options do not wrap. Both want about 200px, and both pay the island
  // 15px inset on each side with 14px between the columns. So the shape alone is not enough.
  assert.equal(islandColumns(430, 240, null), 'one', 'a wide but narrow strip: two columns would be 190px each');
  assert.equal(islandColumns(444, 240, null), 'two', 'and at 444 each column is the 200px it needs');
});

test('a graze either way does not flap a list between one column and two', () => {
  // Inside a band the answer is whatever it already runs, on BOTH thresholds: a drag past square, and a
  // drag past the roomy edge.
  assert.equal(islandColumns(600, 590, 'two'), 'two', 'just past square, holding two: keep two');
  assert.equal(islandColumns(600, 590, 'one'), 'one', 'just past square, holding one: keep one');
  assert.equal(islandColumns(434, 300, 'two'), 'two', 'grazing the roomy edge, holding two: keep two');
  assert.equal(islandColumns(434, 300, 'one'), 'one', 'and holding one: keep one');
  // Outside the bands it moves regardless of what it held.
  assert.equal(islandColumns(900, 400, 'one'), 'two', 'clearly horizontal and clearly roomy');
  assert.equal(islandColumns(380, 900, 'two'), 'one', 'clearly taller than wide');
  assert.equal(islandColumns(400, 200, 'two'), 'one', 'clearly too narrow to halve');
  // And with no box measured yet there is nothing to shape an answer from.
  assert.equal(islandColumns(0, 0, null), 'one', 'no island box yet');
  assert.equal(islandColumns(0, 0, 'two'), 'two', 'and a held answer is not thrown away by an unmeasurable frame');
});
