// THE CLUSTER'S HOME IS A QUESTION ABOUT THE ISLAND, NOT ABOUT THE DEVICE.
// The three icon buttons went in a strip at the top of the island on a pointer and in the page header's
// third zone on touch. That split is really about whether the island has room for the strip, and keying it
// to the device is what let the header slot need a pointer-events rule written far away from the thing
// it governed - the reason the buttons were dead on a phone until somebody reported it.
//
// The rule is the placement and the island's height: a sidebar at least 500px tall keeps the tray in its
// own strip, and a bottom bar or a shorter sidebar hands it to the header. The cells are the six target
// devices: sidebars of 868 (desktop), 768 (laptop), 834 (landscape tablet) and 390 (landscape phone), and
// bottom bars of 512 (portrait tablet) and 422 (portrait phone).
import test from 'node:test';
import assert from 'node:assert/strict';

const { cornerSlot, ISLAND_SLOT_MIN_H } = await import('./island-corner.js');

test('the strip lives in a sidebar at least 500px tall, and nowhere else', () => {
  const cells: [string, number, 'sidebar' | 'bottombar', string][] = [
    ['desktop', 868, 'sidebar', 'island'],
    ['laptop', 768, 'sidebar', 'island'],
    ['tablet landscape', 834, 'sidebar', 'island'],
    ['tablet portrait', 512, 'bottombar', 'header'],
    ['phone landscape', 390, 'sidebar', 'header'],
    ['phone portrait', 422, 'bottombar', 'header'],
    ['a short desktop window', 468, 'sidebar', 'header'],
    ['a desktop window just tall enough', 568, 'sidebar', 'island'],
  ];
  for (const [what, height, placement, slot] of cells) {
    assert.equal(cornerSlot(height, placement, null), slot, what + ' (' + height + 'px ' + placement + ')');
  }
  assert.equal(ISLAND_SLOT_MIN_H, 500, 'the line is the 500px the short-sidebar forms are drawn against');
});

test('a bottom bar never keeps the strip, however tall', () => {
  assert.equal(cornerSlot(2000, 'bottombar', 'island'), 'header', 'the header band above a bottom bar is free');
});

test('a graze either way does not flap the cluster between two parents', () => {
  // Inside the band the answer is whatever it already was. A resize that crosses 500px by a pixel must not
  // reparent the buttons under a finger.
  assert.equal(cornerSlot(ISLAND_SLOT_MIN_H - 1, 'sidebar', 'island'), 'island', 'holding the island slot: keep it');
  assert.equal(cornerSlot(ISLAND_SLOT_MIN_H + 1, 'sidebar', 'header'), 'header', 'holding the header slot: keep it');
  // With nothing held yet the line itself decides.
  assert.equal(cornerSlot(ISLAND_SLOT_MIN_H, 'sidebar', null), 'island', 'exactly 500px, fresh: the island');
  assert.equal(cornerSlot(ISLAND_SLOT_MIN_H - 1, 'sidebar', null), 'header', 'a pixel short, fresh: the header');
  // Outside the band it moves regardless of what it held.
  assert.equal(cornerSlot(2000, 'sidebar', 'header'), 'island', 'far above the line: take the island');
  assert.equal(cornerSlot(200, 'sidebar', 'island'), 'header', 'far below the line: take the header');
  // A frame not solved yet paints a sidebar, so it is read as one.
  assert.equal(cornerSlot(868, null, null), 'island', 'no placement yet: the sidebar the island paints');
  // And with no island measured yet there is nothing to afford: the free slot wins.
  assert.equal(cornerSlot(0, 'sidebar', null), 'header', 'no island box yet');
});
