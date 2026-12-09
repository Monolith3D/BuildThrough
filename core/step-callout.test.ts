// THE CALLOUT HAS ONE HOME, AND ZERO DEVICE DIVERGENCE - WHICH IS THE POINT.
//
// The legend is the dot, the flashing part name and the count: one 22px row that points off the panel at
// the part moving in the viewport. It reads identically on a mouse and on a finger, in a sidebar and in a
// bottom bar, and it always has. That is worth pinning precisely BECAUSE nothing is wrong: a module with
// no divergence is one `.dev-touch` line away from having some, and the three-buttons-dead-on-a-phone bug
// is what a rule written about a slot from far away costs.
//
// So four things:
//   1. the name node has ONE home. It used to be picked by device out of two, and one of the two does not
//      exist in the Builder's shell at all;
//   2. the callout's look is declared in the callout's own block, not half here and half in the editor's;
//   3. no device class, category, placement gate or width query reaches it;
//   4. the shared fly-in animation is shared on purpose - one behaviour, one set of keyframes - and that
//      is the only rule outside the block that names it.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { at, must } from './checked.js';
import { builderAppSource } from '../builder/app-source.support.ts';

const css = readFileSync(new URL('./studio.css', import.meta.url), 'utf8');
const app = builderAppSource;

test('the callout declares its own look, in one block', () => {
  // Every rule that reaches the legend, and where it sits. The name cell used to take its accent, its 600
  // and its 16px from the editor's caption rule three hundred lines below while overriding that same
  // rule's display and margin from up here, so half the callout's look lived in someone else's block.
  const RULES = /^\s*(#pvIsland \.pvInstalls[^{\n]*)\{/gm;
  const lines: number[] = [];
  for (const m of css.matchAll(RULES)) lines.push(css.slice(0, m.index).split('\n').length);
  assert.ok(lines.length >= 6, 'the legend box, the on state, the dot, the ring, the dim and the name cell');
  assert.ok(at(lines, lines.length - 1) - at(lines, 0) < 20, 'and they sit together, in one readable run of the file');
  // The type and the accent themselves are pinned as computed style: builder/ui-primitives.computed.test.ts.
  assert.match(css, /#pvIsland \.pvInstalls \.pvPart\{ margin:[^;]+; color:[^;]+; font-weight:[^;]+; font-size:[^;]+; \}/,
    'the name cell states its own type');
  assert.match(css, /#pvIsland \.pvInstalls-row\.named \.pvPart\{ color:[^;]+; \}/,
    'and only the marked row wears the accent');
  assert.doesNotMatch(css, /:is\(#pvCap,#pvIsland\) \.pvPart\{/,
    'and the editor caption rule does not reach into the island any more');
  // REWRITTEN: this used to require the editor caption's own `.pvPart` rule to survive, as proof the
  // island had stopped borrowing it. The rule is gone entirely now, because there is no `.pvPart` inside
  // #pvCap to style. So the invariant is stronger and simpler: NOTHING outside the legend block styles a
  // callout name.
  assert.doesNotMatch(css, /#pvCap \.pvPart\{/, 'no rule styles a caption callout that does not exist');
});

test('the fly-in is shared on purpose, and it is the only shared thing', () => {
  // ONE behaviour under one set of keyframes: the name flies out left and the next flies in from the
  // right, in the editor's caption and in the island's legend alike. Splitting it would restate four
  // animation shorthands to say the same thing, which is duplication wearing the word module.
  // flyCallout waits on animationend, so a form without the animation never finishes its flyout and the
  // name never changes again - that is why #pvIsland was put in this family in the first place.
  for (const cls of ['flyin', 'flyout', 'flyinR', 'flyoutR']) {
    // REWRITTEN: the family named three callouts and one of them was never there - `#pvCap .pvPart`
    // reaches nothing in either shell. Two remain, and they are the two that exist: the editor's bar
    // callout and the island's legend name cell.
    assert.match(css, new RegExp(':is\\(#pvPart,#pvIsland \\.pvPart\\)\\.' + cls + '\\{ animation:'),
      'the ' + cls + ' animation is one declaration for every callout that exists');
  }
  // Nothing ELSE outside the block reaches the island's callout.
  const outside: string[] = [];
  for (const m of css.matchAll(/^\s*([^{@\n][^{\n]*#pvIsland[^{\n]*\.pvPart[^{\n]*)\{/gm)) {
    const sel = must(m[1], 'the matched selector').trim();
    if (sel.includes('.pvInstalls') || /\.(?:flyin|flyout|flyinR|flyoutR)\b/.test(sel)) continue;
    if (/:is\(\.pvTitle,\.pvDesc,\.pvPart\)/.test(sel)) continue;   // the body's flex-item rule, handled with StepNote
    outside.push(sel);
  }
  assert.deepEqual(outside, [], 'no other rule anywhere states anything about the island callout');
});

test('the callout reads the same on every device, and cannot quietly stop', () => {
  const CALLOUT = /^\s*([^{@\n][^{\n]*\.pvInstalls[^{\n]*)\{/gm;
  const gated: string[] = [];
  for (const m of css.matchAll(CALLOUT)) {
    const sel = must(m[1], 'the matched selector');
    if (/dev-touch|dev-pointer|data-island-placement|data-device/.test(sel)) gated.push(sel.trim());
  }
  assert.deepEqual(gated, [], 'no device class, category or placement gate reaches the legend');
  for (const block of css.match(/@media[^{]*\{[\s\S]*?\n  \}/g) || []) {
    assert.doesNotMatch(block, /\.pvInstalls/, 'and no width query reaches it either');
  }
  // The JS half of the same absence: the callout is driven from the highlight pass, and that pass asks
  // nothing about the hardware. This is the line the removed branch used to be.
  const pass = /function updateMoveHighlight\(\): void \{[\s\S]*?\n\}/.exec(app);
  assert.ok(pass, 'the highlight pass is here');
  assert.doesNotMatch(pass[0], /dev-touch|dev-pointer|matchMedia|innerWidth|data-island-placement/,
    'and it reads no device, no width and no placement');
});
