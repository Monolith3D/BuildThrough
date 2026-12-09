// The Assemble sidebar's part dialog (builder/part-dialog.ts): when the catalogue lands, which dialog redraws.
// Run from the repo root:  node builder/part-dialog.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { CatalogueSnapshot } from '../core/catalogue.js';

const { catalogueToPaint }=await import('./part-dialog.js');
const snapshot=(revision:string):CatalogueSnapshot=>({revision} as unknown as CatalogueSnapshot);

test('a dialog redraws with a catalogue it has not painted, whoever stored it first', () => {
  // RS-S1: part A opens and asks, A closes, part B opens while the one shared request is in flight. A's answer stores
  // the catalogue in the session cache, and B, which painted nothing, must still draw it.
  const arrived=snapshot('r1');
  assert.equal(catalogueToPaint(null, arrived), arrived, 'nothing painted yet: draw the arrival');
  assert.equal(catalogueToPaint(snapshot('r0'), arrived), arrived, 'an older catalogue painted: draw the new one');
  assert.equal(catalogueToPaint(snapshot('r1'), arrived), null, 'the same catalogue already painted: nothing to redraw');
  assert.equal(catalogueToPaint(snapshot('r1'), null), null, 'no answer: keep what is shown');
});
