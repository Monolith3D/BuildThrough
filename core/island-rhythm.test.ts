// A RHYTHM MUST NOT BE TOLD THE ORDER IT IS A RHYTHM OF.
//
// The hairline between the island body's blocks was one rule with four selectors, and two of them spelled
// the body's block ORDER out as a chain of sibling combinators: callout PLUS description, then
// callout-or-description TILDE tracker, then each drawer by name. So the order lived in two places - the
// markup, and the rule - and inserting a block between the description and the tracker meant editing the
// rule on BOTH sides of itself, once as a possible predecessor and once as a target. Forget either half
// and a divider goes missing, or doubles, in exactly the states nobody drives.
//
// It now keys on a marker class and takes the order from the markup: `.island-mod` says a block is in the
// rhythm, `.on` says it is showing. That only works because all three content blocks say "I am showing"
// the SAME way - the callout and the tracker already did, and the description said it with `:empty`, a
// second idiom for the same fact that the rule then had to know about by name.
//
// So the three things pinned here:
//   1. the new rule draws a divider in exactly the states the old four selectors did - enumerated, not
//      argued;
//   2. the rule names no block and no order;
//   3. `.pvStep` means ONE thing again. It used to mean three: the head's step counter, the playback
//      drawer's "Playback" kicker and the next-stage "Next stage" kicker. The two kickers wore it purely
//      so the old rhythm rule could find them by name, and only the first was ever restyled - by id.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { builderAppSource } from '../builder/app-source.support.ts';

const { builderShellHTML } = await import('../builder/shell.ts');
const { at } = await import('./checked.ts');
const css = readFileSync(new URL('./studio.css', import.meta.url), 'utf8');
const app = builderAppSource;
const shell = readFileSync(new URL('../builder/shell.ts', import.meta.url), 'utf8');

test('the rule names no block and no order', () => {
  const RHYTHM = /#pvIsland \.island-body > \.island-mod\.on ~ \.island-mod\.on,\s*#pvIsland \.island-body > \.island-mod > \.island-kicker\{([^}]*)\}/;
  const rhythm = css.match(RHYTHM);
  assert.ok(rhythm, 'one rule, two arms');
  // The 16 / 14 / hairline themselves are pinned as computed style on both arms in
  // builder/ui-primitives.computed.test.ts (THE BODY); what is pinned here is that this one rule states them.
  assert.match(at(rhythm,1).trim(), /^margin-top:[^;]+; padding-top:[^;]+; border-top:[^;]+;$/,
    'and the margin, inset and hairline stated once for the whole body');
  // The regression: a block name back in the rhythm is the order creeping back in.
  for (const named of ['pvInstalls', 'pvDesc', 'pvtrack', 'pvnext', 'island-drawer']) {
    assert.ok(!rhythm[0].includes(named), 'the rhythm does not name ' + named);
  }
  assert.doesNotMatch(rhythm[0], /\+/, 'and no adjacent-sibling combinator pins two blocks next to each other');
});

test('every block of the body wears the marker, and the head - now outside it - deliberately does not', () => {
  // The head left the body (the stage header is not a scroller on any platform), so it is a
  // SIBLING ABOVE the scroller. What it was never in, and still is
  // not, is the rhythm: its own border-bottom is the hairline above the first block, and a second
  // hairline from the rhythm rule would double it.
  const head = /<div id="pvIsland"[^>]*>([\s\S]*?)<div class="island-body" id="pvBody">/.exec(builderShellHTML());
  assert.ok(head, 'the island opens with the cluster and the head, above the body');
  assert.match(at(head,1), /id="pvHead"/, 'the head ships above the scroller');
  assert.match(at(head,1), /id="pvInstalls"/, 'active callouts also ship above the installed-list scroller');
  assert.match(at(head,1), /id="pvDesc"/, 'the full step description also ships above the installed-list scroller');
  assert.doesNotMatch(at(head,1), /id="pvHead"[^>]*island-mod|island-mod[^>]*id="pvHead"/,
    'the head is not in the rhythm - its own border-bottom is the hairline above the first block');

  const body = /<div class="island-body" id="pvBody">([\s\S]*?)<div class="island-foot">/.exec(builderShellHTML());
  assert.ok(body, 'the body is in the shipped shell');
  const ids = [...at(body,1).matchAll(/<div class="([^"]*)"(?: id="([^"]+)")?/g)]
    .filter(m => /\bisland-mod\b|\bisland-head\b/.test(at(m,1)))
    .map(m => [m[2] || '', at(m,1).split(' ')] as [string, string[]]);
  assert.deepEqual(ids.map(([id]) => id), ['pvTracker', 'pvNext', 'pvDrawer'],
    'the scrolling body in order: installed tracker, next stage, playback');
  for (const [id, classes] of ids) {
    assert.ok(classes.includes('island-mod'), id + ' is in the rhythm');
  }
});

test('pvStep means one thing again', () => {
  // Three semantics on one class, and only one of them was ever restyled: the head's counter, by id. The
  // two kickers wore .pvStep so the old rhythm rule could find them by name - a class doing a selector's
  // job. They are .island-kicker now, which is what they are.
  assert.doesNotMatch(shell, /class="pvStep t-kicker"/, 'the playback kicker is not a step counter');
  assert.doesNotMatch(app, /'pvStep t-kicker'/, 'and neither is the next-stage kicker');
  assert.match(shell, /<div class="island-kicker t-kicker">Playback<\/div>/, 'the playback kicker is a block kicker');
  assert.match(app, /kicker\.className\s*=\s*'island-kicker t-kicker';/, 'and so is the next-stage one');
  // In the shipped shell .pvStep survives on exactly one node - the head's counter.
  assert.equal((builderShellHTML().match(/class="[^"]*\bpvStep\b[^"]*"/g) || []).length, 1,
    'one pvStep in the Builder shell, and it is the head counter');
  assert.match(builderShellHTML(), /<div class="pvStep" id="pvStep"><\/div>/, 'the head counter');
  // The rule that existed only to give the two kickers a box goes with them. It stated display:block and
  // flex:0 0 auto for every .pvStep in the island; the counter that is left is a GRID item of the head,
  // where a div is blockified anyway and a flex shorthand does nothing at all.
  assert.doesNotMatch(css, /#pvIsland \.pvStep\{ display:block; flex:0 0 auto; \}/,
    'and the rule that only ever served the kickers is gone with them');
});

test('the island narrates a step from its description alone', () => {
  // One description block, and no parts list or step summary beside it: those were retired narrations.
  const island = /<div id="pvIsland"[^>]*>([\s\S]*?)<div class="island-foot">/.exec(builderShellHTML());
  assert.ok(island, 'the Assemble island is in the shipped shell');
  assert.equal((at(island, 1).match(/id="pvDesc"/g) || []).length, 1, 'the step description is the narration');
  assert.doesNotMatch(at(island, 1), /pvParts|builder-step-summary/, 'no parts or summary narration beside it');
});

test('nothing about the rhythm is a device or a placement question', () => {
  // It never was, and the marker class makes it cheap to make it one by accident - a `.dev-touch
  // .island-mod` would be a one-line way to give a phone a different rhythm, which is exactly the drift
  // the two axes exist to prevent. The divider is a question about what is on screen above a block.
  const RHYTHM_SELECTORS = /^\s*([^{@\n][^{\n]*\.(?:island-mod|island-kicker)\b[^{\n]*)\{/gm;
  const gated: string[] = [];
  for (const m of css.matchAll(RHYTHM_SELECTORS)) {
    if (/dev-touch|dev-pointer|data-island-placement|data-device/.test(at(m,1))) gated.push(at(m,1).trim());
  }
  assert.deepEqual(gated, [], 'no device class, category or placement gate reaches the rhythm');
  for (const block of css.match(/@media[^{]*\{[\s\S]*?\n  \}/g) || []) {
    assert.doesNotMatch(block, /\.(?:island-mod|island-kicker)\b/, 'and no width query does either');
  }
});
