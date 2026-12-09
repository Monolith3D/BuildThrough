// THE FOOT IS ONE PRIMITIVE, AND ITS TWO AXES ARE KEYED SEPARATELY.
//
// The island is one component in two modes. Its foot is the bar at the bottom of that component:
// Configure commits with a single button, Assemble splits the same bar into Previous | ... | Next. The
// stylesheet used to CLAIM the two were the same primitive - the comment said so in as many words - while
// they were in fact two independent sets of declarations 170 lines apart that happened to be typed with
// the same numbers. Nothing held them together, so nothing would have caught them drifting apart.
//
// The three things pinned here are the three things that pass could get wrong:
//   1. the box is stated ONCE and both modes are named on that one rule;
//   2. the drawer column count is keyed to the PLACEMENT (room), not to a device class (hand);
//   3. the keycap rules stay on the CATEGORY axis, because a keyboard chip is a question about the hand.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { at, must } from './checked.js';

const css = readFileSync(new URL('./studio.css', import.meta.url), 'utf8');

// The one rule carrying the box, and the two that state only what each mode adds to it.
const SHARED = /#cfgBar \.cfgdone, \.timeline-view-as-panel \.cfgdone,\s*#pvIsland \.island-foot > \.b\{([^}]*)\}/;
const CONFIGURE = /#cfgBar \.cfgdone, \.timeline-view-as-panel \.cfgdone\{([^}]*)\}/;
const ASSEMBLE = /#pvIsland \.island-foot > \.b\{ grid-row:2;([^}]*)\}/;

test('one box, both modes named on it', () => {
  const shared = css.match(SHARED);
  assert.ok(shared, 'the commit button and the transport segments share one declaration of the box');
  // These are the declarations the old comment claimed were shared and were in fact copied. Their values -
  // 15px around a 15px/600 label, no border, no radius - are pinned as computed style on both modes in
  // builder/ui-primitives.computed.test.ts (THE FOOT); what is pinned here is that ONE rule states them.
  for (const decl of ['padding:', 'border:', 'border-radius:', 'font-size:', 'font-weight:']) {
    assert.ok(at(shared,1).includes(decl), 'the shared box carries ' + decl);
  }
});

test('neither mode restates what the shared box already says', () => {
  const configure = css.match(CONFIGURE), assemble = css.match(ASSEMBLE);
  assert.ok(configure, 'the Configure commit states its own differences');
  assert.ok(assemble, 'the Assemble segment states its own differences');
  // A copied number is how the two came apart in the first place, so a restatement is the regression. Any
  // value counts: a mode restating the property at all is the copy, whatever number it writes.
  // The one exception is deliberate: the Builder's Done is a standalone pill while the transport stays a bar, so the
  // commit states its shape, but only through its --cfgdone roles (core/tokens.css), whose defaults are the shared box.
  for (const decl of ['padding:', 'border-radius:', 'font-size:', 'font-weight:']) {
    const said = at(configure,1).match(new RegExp(decl + '([^;]+);'));
    assert.ok(!said || /^var\(--cfgdone-[a-z-]+\)$/.test(at(said,1)), 'the Configure mode restates ' + decl + ' only through a --cfgdone role');
    assert.ok(!at(assemble,1).includes(decl), 'the Assemble mode does not restate ' + decl);
  }
});

test('what each mode adds is only what actually differs', () => {
  const configure = at(must(css.match(CONFIGURE),'the Configure rule'),1), assemble = at(must(css.match(ASSEMBLE),'the Assemble rule'),1);
  // Configure is one button stretched down the island flex column, with the primary edge above it.
  assert.match(configure, /align-self:stretch/, 'the commit button stretches across the island');
  assert.match(configure, /border-top:/, 'and carries the primary edge above it');   // its colour and weight: builder/ui-primitives.computed.test.ts
  // Assemble is three of the same box on the foot second grid row, at the 50px segment height.
  assert.match(assemble, /height:var\(--island-seg-h\); min-height:var\(--island-seg-h\)/, 'a segment is the 50px transport height');
  assert.match(css, /#pvIsland \.island-foot > \.b \+ \.b\{ border-left:[^;]+; \}/,
    'and dividers BETWEEN the segments make the bar read as one control with three parts');   // the hairline: builder/ui-primitives.computed.test.ts
  // The face is the one real difference between the two boxes today and it is stated, not unified: the
  // CTA inherits the app face, a button.b segment takes the UA button face. Unifying it would change how
  // one of them looks, which is a design decision rather than a side effect of collapsing two rules.
  assert.match(configure, /font-family:inherit; line-height:inherit/, 'the commit button takes the app face and the app leading');
});
