// THE TRACKER IS ONE LIST, IT READS THE SAME EVERYWHERE, AND IT NO LONGER CARRIES A SECOND ONE.
//
// The list of what this stage has produced so far grows a row at a time and never changes shape between
// a mouse and a finger or between a sidebar and a bottom bar. Zero divergence, and pinned here for the
// same reason as the callout and the note: an absence nothing checks is not a decision, and this is the
// tallest module in the body - the obvious place to reach for a device gate the first time a phone looks
// crowded.
//
// Three things:
//   1. the A variant is gone. It was a COMPLETE alternate row layout - its own grid track and a ::before
//      accent-dot marker - that no markup and no JS has ever emitted;
//   2. everything about the list is declared in the list's own block, including the fall;
//   3. no device class, category, placement gate or width query reaches any of it.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { builderAppSource } from '../builder/app-source.support.ts';

const { at } = await import('./checked.js');
const css = readFileSync(new URL('./studio.css', import.meta.url), 'utf8');
const app = builderAppSource;
const tracker = readFileSync(new URL('./stage-tracker.ts', import.meta.url), 'utf8');

test('everything about the list is declared in the list block', () => {
  const RULES = /^\s*(#pvIsland \.pvtrack[^{\n]*)\{/gm;
  const lines: number[] = [];
  for (const m of css.matchAll(RULES)) lines.push(css.slice(0, m.index).split('\n').length);
  assert.ok(lines.length >= 10, 'the box, the on state, the list, the row, the two cells, the glyph, the fall');
  // What this pin is for is that the list's rules are ONE RUN rather than scattered through four hundred
  // lines, and the count is the real guard on that: 16 rules inside 50 lines is a run however much prose
  // sits between them. Measuring lines makes every explanation cost budget, so the headroom is stated
  // against the rule count rather than shaved off the comments.
  assert.ok(at(lines, lines.length - 1) - at(lines, 0) < 76, 'and they are one run of the file, not scattered through it');
  assert.ok(lines.length >= 16, 'every rule the list has is inside that run, so the span means something');
  // The stale pointer that came with the module: the block used to say it took its treatment from the
  // callout's rule. The colour scheme was later reversed: the
  // NAME is the neutral text token and only the COUNT accent, and a row has worn .pvtrack-nm rather than
  // .pvPart ever since. Nothing in the list borrows from the callout now.
  const block = /THE PARTS TRACKER[\s\S]*?END OF A STAGE/.exec(css);
  assert.ok(block, 'the block runs from its heading to the next one');
  const selectors = [...block[0].matchAll(/^\s*([^{@\n/][^{\n]*)\{/gm)].map(m => at(m, 1).trim());
  assert.ok(selectors.length >= 10, 'the block is rules, not just prose');
  for (const sel of selectors) {
    assert.ok(!sel.includes('.pvPart'), 'the list does not borrow the callout name cell rule: ' + sel);
  }
  assert.match(css, /#pvIsland \.pvtrack-nm\{ min-width:0; \}/, 'the name cell is the list own');
  assert.match(css, /#pvIsland \.pvtrack-n\{ color:/, 'and the count states its own colour, in the list block');   // that it is the accent: builder/ui-primitives.computed.test.ts
});

test('the list reads the same on every device, and cannot quietly stop', () => {
  const LIST = /^\s*([^{@\n][^{\n]*\.pvtrack[^{\n]*)\{/gm;
  const gated: string[] = [];
  for (const m of css.matchAll(LIST)) {
    if (/dev-touch|dev-pointer|data-island-placement|data-device/.test(at(m, 1))) gated.push(at(m, 1).trim());
  }
  assert.deepEqual(gated, [], 'no device class, category or placement gate reaches the list');
  for (const block of css.match(/@media[^{]*\{[\s\S]*?\n  \}/g) || []) {
    assert.doesNotMatch(block, /\.pvtrack/, 'and no width query reaches it either');
  }
  // The JS half. The glide is measured geometry - where each row was and where it is now - and none of it
  // is a device question. A row that moved differently on a phone would be the drift.
  const paint = /function paintTracker\([\s\S]*?\n\}/.exec(app);
  assert.ok(paint, 'the paint is here');
  assert.doesNotMatch(paint[0], /dev-touch|dev-pointer|matchMedia|innerWidth|data-island-placement/,
    'and it reads no device, no width and no placement');
  assert.doesNotMatch(tracker, /dev-touch|dev-pointer|matchMedia|innerWidth/,
    'nor does the model that decides what the rows are');
});
