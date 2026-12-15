// THE HEAD ABOVE THE SCROLLER, AND THE NEXT-STAGE TILE AS A ROW WHERE THE ISLAND IS A BOTTOM BAR.
//
// Six design requirements, in order; the later ones supersede the earlier, and where one is dead it is
// kept here because the shape it left behind is only readable against it:
//
//  1. The stage and step module scrolls with the list on mobile, as one module with the list rather
//     than a separate module behind its own separators.                                   (dead - see 5)
//  2. On mobile the next-stage thumbnail is vertically compact: no progress bar, and a compact line
//     under the thumbnail carrying the stage number and name copied from the header.      (dead - see 6)
//  3. The desktop follows the mobile behaviour, with the same divider.                    (dead - see 5)
//  4. No compact tile on desktop.                                                         (dead - see 6)
//  5. The stage and step header never scrolls away, on any platform, including at the end of a stage.
//  6. The next-stage tile is a rearrangement of the larger, vertically spacious tile with the same play
//     button: what sat under the thumbnail sits next to it instead, which is simpler to maintain.
//  7. At the end of a stage the head and the list give the island to the next stage: the island shows the
//     "Next stage" kicker above the tile, on the foot, on every form. The row form is a phone's and a short
//     sidebar's, with a 137px cover, and the rail stays on the cover's foot.     (amends 5 and 6)
//  8. The end of a stage never removes information from the island, on any platform: the step name, the
//     stage name, the callouts, the description and the installed list stay. At worst the body scrolls to
//     bring the next-stage tile into view.                                        (supersedes 7's close-up)
//
// So: the head is a SIBLING ABOVE the one scroller, on every form, with nothing holding it there (5);
// and the next-stage block is the stage picker's own tile, whole, laid out as a column in a sidebar and
// as a row in a bottom bar (6). Requirements 2 and 4 built a compact tile that was its own object - it
// dropped six parts and added one - and 6 replaced the idea rather than the numbers.
//
// Since requirement 6 no form drops any part of the tile. This file keeps what it always kept - that the requirement text is in the source, and that
// the SCROLL machinery is the shape that text asks for.
// The Builder module cannot boot outside a browser (three, a canvas, a GLTF loader), so the live numbers
// are measured headless; this is the source pin.
// Run from the repo root:  node builder/island-endscroll-source.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { at, must } from '../core/checked.js';
import { builderAppSource } from './app-source.support.ts';
import { readerSurfacesSource } from './reader-source.support.ts';

const app=builderAppSource;
const readerSurfaces=readerSurfacesSource;
const styles=readFileSync(new URL('../core/studio.css', import.meta.url), 'utf8');

test('a phone and a short sidebar lay the same tile out as a row', () => {
  // ── 4. A PHONE AND A SHORT SIDEBAR LAY THE SAME TILE OUT AS A ROW ───────────────────────────────
  // Requirement 6: the tile is a rearrangement of the larger, vertically spacious one with the same play
  // button, and what sat under the thumbnail sits next to it instead, which is simpler to maintain.
  // REWRITTEN for requirement 7: the row is the shape for an island with no height to spare - every phone, and a
  // sidebar too short for the cluster strip - and its cover is a 137px track. A tablet's bottom bar shows the column.
  //
  // That replaced a compact tile that was its own object: it dropped the rail, the figure, the name, the
  // meta, the parts count and the play line, and put a bespoke "<number> · <name>" line copied from the
  // head in their place. The play line is why a LOCKED next stage read as unlocked wherever that tile
  // showed, so nothing is dropped from this one.
  assert.match(styles, /html\[data-device="mobile"\] #pvIsland \.pvnext \.btile,\s*html\[data-island-placement="sidebar"\]\[data-corner-slot="header"\] #pvIsland \.pvnext \.btile\{ --pvnext-cover:var\(--pvnext-cover-w\); display:grid; grid-template-columns:var\(--pvnext-cover\) 1fr; align-items:stretch; \}/,
    'the tile is a row: cover on the left, the very same caption beside it');
  assert.match(styles, /html\[data-island-placement="sidebar"\]\[data-corner-slot="header"\] #pvIsland \.pvnext \.btile \.cover\{ min-width:0; align-self:start;/,
    'and the cover reads its ratio width -> height, or the row height comes back through it as the width');   // its dropped hairline: builder/ui-primitives.computed.test.ts
  assert.match(styles, /html\[data-island-placement="sidebar"\]\[data-corner-slot="header"\] #pvIsland \.pvnext \.btile > \.body\{ min-width:0; \}/,
    "the caption is a grid item now, so it needs its automatic minimum stood down or a long name widens the track");
  // THE COMPACT CAPTION, as the reference draws it: the 26px numeral beside the name over one "<steps> steps · <parts>
  // parts" line - the step chip leaves the cover for that line - and no description or Play foot. The rail stays on the
  // cover's foot, the picker tile's own place for it.
  assert.match(styles, /\.pvnext \.btile \.chip\{ position:static; grid-column:2; grid-row:2;/, 'the step count joins the line under the name');
  assert.match(styles, /\.pvnext \.btile \.facts::before\{ content:'\\00a0\\00b7\\00a0'; \}/, 'and the parts count follows it after a middle dot');
  assert.doesNotMatch(styles, /\.pvnext \.btile \.cover \.bar\{ top:0;/, 'and the rail is not moved to the cover\'s top edge');
  // THE ROW IS STATED FOR A PHONE AND FOR A SHORT SIDEBAR: three layout rules naming each and the island, and the
  // compact caption's rules under one :is() naming both.
  const rowRules = styles.split('\n').filter(line => /(data-device="mobile"|data-corner-slot="header")[^\n]*\.pvnext/.test(line));
  assert.equal(rowRules.length, 6 + 8, 'three layout rules, each named for a phone and a short sidebar, and eight compact-caption rules (Locked is the tile\'s own text now)');
  const hiding = rowRules.filter(line => /display:none/.test(line));
  assert.equal(hiding.length, 1, 'one rule hides anything: the description and the Play foot');
  // The tile states no box of its own; the cover's own 4:3 and the 137px track are the only shape in it.
  const rowRule = must(/html\[data-island-placement="sidebar"\]\[data-corner-slot="header"\][^\n]*\.pvnext \.btile\{([^}]*)\}/.exec(styles), 'the row tile rule');
  assert.doesNotMatch(at(rowRule, 1), /aspect-ratio|max-height/, 'the tile takes the width it is given and states no ratio');
  assert.match(styles, /\.stagetile \.cover\{ aspect-ratio:4\/3; \}/,
    'the 4:3 is the picker tile\'s own and is not restated for this form');
  // The head keeps the SPLITTER - the number apart from the name, so a spacious island can set the number
  // as a figure - and is now its only reader; the joined "number · name" builder went with the line.
  assert.match(app, /function stageKickerParts\(number: number, group: string\): \[string, string\] \{[\s\S]*?return \[number\s*>\s*0\s*\?\s*String\(number\)\s*:\s*'',\s*name\];\s*\}/,
    'one builder for the two values: the number as a figure, and the name');
  assert.doesNotMatch(app, /stageKickerText/, 'and the joined run is gone with its only caller');
  assert.match(app, /const \[figureText,\s*nameText\]\s*=\s*SURFACES_STATE\.builderPreview\s*\?\s*stageKickerParts\(number,\s*group\)\s*:\s*\['',\s*''\];/, 'the head kicker runs through it');
  assert.equal((app.match(/stageKickerParts\(/g) || []).length, 2, 'declared once, read by the head, nowhere else');
  // The .csl the line wore is two declarations now: the head's stage name is the accent page kicker, and the
  // configurator's field label stays the quiet one.
  assert.match(styles, /\.island-mod > \.island-kicker, #pvIsland \.cfgttl \.csl\{ font:600 /,
    'the head kicker is the accent page kicker');   // its type: builder/ui-primitives.computed.test.ts
  assert.match(styles, /:is\(\.cfg-selector, \.pvnext\) \.csl\{ font-size:/, 'the field label is its own quiet declaration');
  // The number is the PICKER's number, handed over with the tile rather than re-derived beside it.
  assert.match(readerSurfaces, /function nextStageTile\(\): \{\s*tile:\s*HTMLElement;\s*name:\s*string;\s*number:\s*number\s*\} \| null \{/, 'the tile arrives with the number the picker gave it');
  assert.match(readerSurfaces, /return built \? \{\s*tile:\s*built\.tile,\s*name:\s*run\.g,\s*number:\s*at\s*\+\s*2\s*\} : null;/, 'and it is the same at+2 the tile was built with');
});
