// THE STEP NOTE READS THE SAME EVERYWHERE, AND ITS THREE DECLARATIONS NOW SIT TOGETHER.
//
// The description is the plainest module in the island: a block of authored text, muted, with the
// author's own line breaks kept. It has zero device divergence and always has - which is worth pinning
// precisely because nothing is wrong with it. A module nobody has had to think about is the easiest place
// for a `.dev-touch` line to land unnoticed.
//
// It also had the module problem in its purest form: three declarations, three places, none of them the
// note's own. `flex:0 0 auto` came from an :is() bundle it shared with the head's title and the callout's
// name cell - two GRID items, for which a flex shorthand does nothing at all, so two thirds of that rule
// was inert and the third was load-bearing. Its type came from the EDITOR's caption rule five hundred
// lines below. Its visibility was the only thing declared where the note lives.
//
// So three things: one rule states the note, nothing outside the module states anything about it, and no
// device, category, placement or width decides any of it.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { must } from './checked.js';

const css = readFileSync(new URL('./studio.css', import.meta.url), 'utf8');

test('nothing outside the module states anything about the note', () => {
  const outside: string[] = [];
  for (const m of css.matchAll(/^\s*([^{@\n][^{\n]*#pvIsland[^{\n]*\.pvDesc[^{\n]*)\{/gm)) {
    const sel = must(m[1], 'the matched selector').trim();
    if (/^#pvIsland \.pvDesc(:not\(\.on\))?$/.test(sel)) continue;
    outside.push(sel);
  }
  assert.deepEqual(outside, [], 'the note is stated by its own two rules and nothing else');
});

test('the note reads the same on every device, and cannot quietly stop', () => {
  const NOTE = /^\s*([^{@\n][^{\n]*#pvIsland[^{\n]*\.pvDesc[^{\n]*)\{/gm;
  const gated: string[] = [];
  for (const m of css.matchAll(NOTE)) {
    const sel = must(m[1], 'the matched selector');
    if (/dev-touch|dev-pointer|data-island-placement|data-device/.test(sel)) gated.push(sel.trim());
  }
  assert.deepEqual(gated, [], 'no device class, category or placement gate reaches the note');
  for (const block of css.match(/@media[^{]*\{[\s\S]*?\n  \}/g) || []) {
    assert.doesNotMatch(block, /#pvIsland[^{\n]*\.pvDesc/, 'and no width query reaches it either');
  }
  // The EDITOR's caption description does carry a touch rule of its own further down the file
  // (:where(.dev-touch) body.preview #pvCap .pvTitle and its neighbours). That is a different surface
  // with a different problem - a caption floating over the scene on a phone - and this is what keeps the
  // two apart now that the island states its own type: the island is out of every #pvCap selector.
  assert.doesNotMatch(css, /dev-touch[^{\n]*#pvCap[^{\n]*#pvIsland/, 'no rule gates both surfaces at once');
});
