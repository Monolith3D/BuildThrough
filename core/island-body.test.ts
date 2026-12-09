// THE ISLAND HAS ONE BODY, AND ONE THING MAY PAINT OVER ITS EDGES.
//
// The island is one component in two modes, so the block between its head and its foot that scrolls is
// ONE scroller. The code had two: .cfg-selector for Configure and .island-body for Assemble, the same
// job under two class names with their declarations two hundred lines apart. Nothing held them
// together, so they had quietly come apart in two ways that were never decided by anybody:
//
//   1. a permanent bottom fade on Configure only, painted from a width query, underneath the honest
//      scroll-gated fade in core/edge-fade.css - whose own comment argues in as many words against a
//      fade that keeps saying "more" when there is none. Measured in all six situations: whenever
//      either honest class is on, edge-fade outranks the permanent mask, so the permanent one was
//      reachable EXACTLY in the state where it lies - a list with nothing below it;
//   2. overscroll-behavior:contain on the Assemble body and not on Configure, so a flick at the end of
//      the option list chained out to the page while the same flick in the step list did not.
//
// So the three things pinned here are the three things this pass could get wrong:
//   1. the scroll job is stated ONCE and both modes are named on that one rule;
//   2. the fades and the scrollbar have ONE owner, core/edge-fade.css, at every width;
//   3. the width query that used to decide all of it decides nothing about the island any more - the
//      two axes answer what it was answering, and what is left of it is the editor.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { at } from './checked.js';

const css = readFileSync(new URL('./studio.css', import.meta.url), 'utf8');

// The one rule carrying the job, and the two that state only what each filling needs at its edges.
const SHARED = /\.cfg-selector,\s+#pvIsland \.island-body\{([^}]*)\}/;
const CONFIGURE = /\n\s*\.cfg-selector\{([^}]*)\}/;
// The lookbehind steps over the shared rule, whose second arm is this same selector after a comma.
// It has to survive either line ending: on a CRLF checkout the character before \n is \r, not the
// comma, so a lone (?<!,) let the SHARED rule through here and its flex:1 1 auto read as a
// restatement by the Assemble rule - a red test with nothing wrong in the stylesheet.
const ASSEMBLE = /(?<!,\r)(?<!,)\r?\n\s*#pvIsland \.island-body\{([^}]*)\}/;

test('one scroller, both modes named on it', () => {
  const shared = css.match(SHARED);
  assert.ok(shared, 'the option list and the step list share one declaration of the scroll job');
  // These are the declarations that make a box a scroller. Every one of them was typed twice.
  for (const decl of ['flex:1 1 auto', 'min-height:0', 'display:flex', 'flex-direction:column',
                      'align-items:stretch', 'overflow-x:hidden', 'overflow-y:auto',
                      'overscroll-behavior:contain']) {
    assert.ok(at(shared,1).includes(decl), 'the shared scroller carries ' + decl);
  }
});

test('neither mode restates the job, and the only thing stated apart is the inset', () => {
  const configure = css.match(CONFIGURE), assemble = css.match(ASSEMBLE);
  assert.ok(configure && assemble, 'each mode has a rule of its own');
  // A copied declaration is how the two came apart in the first place, so a restatement is the
  // regression this guards.
  for (const decl of ['flex:1 1 auto', 'overflow-y:auto', 'overscroll-behavior', 'display:flex']) {
    assert.ok(!at(configure,1).includes(decl), 'the Configure mode does not restate ' + decl);
    assert.ok(!at(assemble,1).includes(decl), 'the Assemble mode does not restate ' + decl);
  }
  // What each one DOES say is one line: its own inset. Both heads sit ABOVE their scroller now
  // (the stage header is not a scroller on any platform), so
  // both lists pay a top inset - Assemble's 14 is the gap its head used to carry as a margin-bottom while
  // it was the scroller's first module. Configure keeps the 7px right the editor gutter still needs.
  assert.match(at(configure,1).trim(), /^padding:[^;]+;$/, 'Configure states its inset and nothing else');
  assert.match(at(assemble,1).trim(), /^padding:[^;]+;$/, 'Assemble states its inset and nothing else');
  // The two insets themselves: builder/ui-primitives.computed.test.ts (THE BODY).
});

test('the width query decides nothing about the island any more', () => {
  const query = /@media \(max-width:900px\)\{([^]*?)\n  \}/.exec(css);
  assert.ok(query, 'the editor bottom-sheet query is still here');
  const body = at(query,1);
  assert.doesNotMatch(body, /cfg-selector|island-body|\.stab/,
    'it reaches neither of the island scrollers nor the option controls');
  assert.match(body, /#cfgBar:not\(\.island\)\{/,
    'what is left is the editor own #cfgBar, which is not the island');
  // authoring/app.ts composes the editor camera against the same 900, so the two must stay equal.
  assert.match(css, /CFG_SHEET_MAX_W/, 'and the comment still names the number authoring app.ts reads');
});
