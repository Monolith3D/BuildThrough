// THE ISLAND HAS ONE HEAD, AND ONE BUILDER MAKES IT.
//
// The island is one component in two modes, so the title block at the top - the box, the hairline every
// module below answers to, the title token - is ONE primitive. Both modes already spelled `.cfgttl` and
// both already took its box, so on paper it was one. In the code it was two: Assemble built a grid of
// three divs in builder/shell.ts, Configure built a span of two spans forty lines further down and
// filled it from core/config-ui.ts. Two builders for one primitive, and the fork had already started -
// Configure's title lived in a `.cfgttl-t` that NO stylesheet has ever mentioned, a class invented for
// one write in one file to do the job the head's own `.pvTitle` already does.
//
// So the four things pinned here are the four this pass could get wrong:
//   1. one builder emits both heads, and the two differ only by SLOTS THEY OMIT (never by wording,
//      never by a slot the other cannot have);
//   2. the title slot has ONE name, and the form writes into it;
//   3. the shared rule states only what both modes share - no inset for one mode to override;
//   4. the head reads the same on every device: no device class, no width query, no placement gate
//      reaches it. It had none before this pass and it must be able to gain none by accident.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

// Imported from core/, where the head is built. builder/shell.ts re-exports the same three names.
const { ASSEMBLE_HEAD_HTML, CONFIGURE_HEAD_HTML, islandHeadHTML } = await import('./island-head.js');
const { at } = await import('./checked.js');
const css = readFileSync(new URL('./studio.css', import.meta.url), 'utf8');

test('one builder emits both heads, and both wear the same box', () => {
  // Byte-for-byte what shipped. REWRITTEN: Assemble gained a FIGURE slot, `.pvStageNo`, ahead of the
  // kicker. It carries no new content - the stage number and the stage name are the two values one text
  // builder in builder/app.ts already produced joined, and they are now written into two slots so a
  // spacious head can set the number as a figure. The compact head joins them again with a stylesheet
  // rule, so nothing was reworded and no form has a slot the other cannot have.
  assert.equal(ASSEMBLE_HEAD_HTML,
    '<div class="cfgttl island-head" id="pvHead">'
    + '<div class="pvStageNo csl" id="pvStageNo"></div>'
    + '<div class="pvStage csl" id="pvStage"></div>'
    + '<div class="pvStep" id="pvStep"></div>'
    + '<div class="pvTitle" id="pvTitle"></div>'
    + '</div>');
  // REWRITTEN: Configure's title and lead sentence are gone. Its head is the
  // empty title slot the page tabs fill, and nothing else.
  assert.equal(CONFIGURE_HEAD_HTML,
    '<div class="cfgttl island-head">'
    + '<div class="pvTitle"></div>'
    + '</div>');
});

test('the two heads differ by omission and by nothing else', () => {
  // The plan's rule for every module: a variant may DROP a slot, never add one and never reword one. So
  // the whole difference between the two heads is readable as the lines that are missing, and this is
  // what says so - Assemble has no lead, Configure has only the title slot, and there is no fifth
  // slot anywhere that only one of them can have.
  const slots = (html: string) => (html.match(/class="([^"]+)"/g) || []).map(m => m.slice(7, -1));
  const assemble = slots(ASSEMBLE_HEAD_HTML), configure = slots(CONFIGURE_HEAD_HTML);
  assert.deepEqual(assemble, ['cfgttl island-head', 'pvStageNo csl', 'pvStage csl', 'pvStep', 'pvTitle']);
  assert.deepEqual(configure, ['cfgttl island-head', 'pvTitle']);
  // Every slot either mode uses is a slot the builder offers to both.
  const both = new Set([...assemble, ...configure]);
  for (const cls of both) {
    if (cls === 'cfgttl island-head') continue;
    const offered = islandHeadHTML({ figure: {}, kicker: {}, counter: {}, title: {}, lead: {} });
    assert.ok(offered.includes('class="' + cls + '"'), 'the builder offers ' + cls + ' to either mode');
  }
  // And the ORDER is the builder's, not the caller's: a mode cannot rearrange the head by omitting.
  // REWRITTEN for the figure slot, which leads the head because it leads the line it belongs to.
  const full = islandHeadHTML({ figure: {}, kicker: {}, counter: {}, title: {}, lead: {} });
  assert.equal(full,
    '<div class="cfgttl island-head">'
    + '<div class="pvStageNo csl"></div><div class="pvStage csl"></div><div class="pvStep"></div><div class="pvTitle"></div><div class="lead"></div>'
    + '</div>');
  assert.equal(islandHeadHTML({ title: {} }), '<div class="cfgttl island-head"><div class="pvTitle"></div></div>',
    'an omitted slot emits nothing at all - not an empty element standing in for it');
});

test('the shared rule is the job, and neither mode overrides it', () => {
  const SHARED = /:is\(#cfgBar,#pvIsland\) \.cfgttl\{([^}]*)\}/;
  const shared = css.match(SHARED);
  assert.ok(shared, 'one rule states the head job for both modes');
  // The hairline and the 15px/700 title token themselves are pinned as computed style on both heads in
  // builder/ui-primitives.computed.test.ts (THE ISLAND HEAD); what is pinned here is that ONE rule states them.
  for (const decl of ['flex:0 0 auto', 'border-bottom:', 'font-size:', 'font-weight:']) {
    assert.ok(at(shared,1).includes(decl), 'the shared head carries ' + decl);
  }
  // The regression this guards: the shared rule used to state padding:17px 18px 14px AND display:flex,
  // and Assemble then overrode both. One inset written twice is how the foot and the body came apart.
  for (const decl of ['padding:', 'display:']) {
    assert.ok(!at(shared,1).includes(decl), 'the shared job does not state ' + decl + ' for one mode to override');
  }
  assert.match(css, /#cfgBar \.cfgttl\{ display:flex; flex-direction:column; gap:[^;]+; padding:[^;]+; \}/,
    'Configure states its arrangement and its inset, once');   // the inset: builder/ui-primitives.computed.test.ts
  // REWRITTEN: Assemble's line one carries THREE columns now - the stage figure, the stage name and the
  // step counter - so the compact head can close the first two up into one run and the spacious head can
  // set them apart. The inset and the row structure are otherwise what they were.
  assert.match(css, /#pvIsland \.cfgttl\{ display:grid; grid-template-columns:auto minmax\(0,1fr\) auto;[^}]*padding:[^;]+; \}/,
    'and Assemble states its own, once');   // the 12/12 inset: builder/ui-primitives.computed.test.ts
});

test('the head is one head on every device, and can gain no gate', () => {
  // REWRITTEN AGAIN. The head had one device branch, the spacious head on desktop and tablet, where the stage
  // number became a 30px figure in its own column. The reference draws one head everywhere - the kicker and the
  // counter on one line and the 17px title under them - so the branch is gone and the pin is back to ZERO
  // divergence: no category, no hand, no room and no width reaches the head. Its top inset follows the cluster's
  // slot through a role set on the island (--pv-head-top), which names no head rule. Every rule that names the head
  // - by its box or by its module name, which is how every slot rule inside it is written - is gathered,
  // selector lists included. Scoped by the head's own NAMES rather than by slot class on purpose: .pvTitle is also
  // worn by the editor's legacy preview caption (#pvCap), which is not this module and does carry a .dev-touch
  // rule of its own.
  const HEAD_SELECTORS = /^\s*([^{@\n][^{\n]*\.(?:cfgttl|island-head)\b[^{\n]*?)\s*(?:\{|,\s*$)/gm;
  const gated = [];
  for (const m of css.matchAll(HEAD_SELECTORS)) {
    const sel = at(m,1).trim();
    if (/dev-touch|dev-pointer|data-island-placement|data-device|data-corner-slot/.test(sel)) gated.push(sel);
  }
  assert.deepEqual(gated, [], 'no category, input class, placement or slot gate reaches the head');
  // And no width query holds a head rule either. The island stopped being a width question when the two
  // axes landed (core/island-frame.ts); a media block reaching the head would put it back.
  for (const block of css.match(/@media[^{]*\{[\s\S]*?\n  \}/g) || []) {
    assert.doesNotMatch(block, /\.(?:cfgttl|island-head)\b/,
      'no width query decides anything about the head');
  }
});
