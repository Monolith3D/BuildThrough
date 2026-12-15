import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { at } from '../core/checked.js';
import { builderAppSource } from './app-source.support.ts';
import { readerSurfacesSource } from './reader-source.support.ts';

const source=readerSurfacesSource+'\n'+readFileSync(new URL('./project-gallery.ts',import.meta.url),'utf8');
const app=builderAppSource;
const shell=readFileSync(new URL('./shell.ts',import.meta.url),'utf8');
const styles=readFileSync(new URL('../core/studio.css',import.meta.url),'utf8');
const questionnaire=readFileSync(new URL('../core/questionnaire.ts',import.meta.url),'utf8');
const primitives=readFileSync(new URL('../core/primitives.ts',import.meta.url),'utf8');
const stageTracker=readFileSync(new URL('../core/stage-tracker.ts',import.meta.url),'utf8');

test('island blocks, top to bottom', () => {
  // ── ISLAND BLOCKS, top to bottom (superseding the original spec's order): the stage name · the step
  // counter and its progress rail · the flashing part callout · the description · the list of what this
  // stage has produced · controls. The callout moved ABOVE the description with the tracker: the stage
  // name on top, right below it the step count and the step progress, and below that the flashing part
  // names.
  // FOUR PANELS, in order: the cluster strip, the HEAD, the scrolling body, the foot. The head was briefly
  // the body's first module, scrolling with it on mobile and desktop alike; it is a sibling above the body
  // again now that the compact tile bought back the room it was scrolled away for, so the stage header
  // needs no custom scroll behaviour on any platform. Inside the body the legend
  // leads and the drawer is the LAST block rather than an overlay over it.
  assert.match(shell,/\$\{ASSEMBLE_CORNER_HTML\}\s*\$\{ASSEMBLE_HEAD_HTML\}\s*<div class="pvInstalls[^"]*" id="pvInstalls"><\/div>\s*<div class="pvDesc[^"]*" id="pvDesc"><\/div>\s*<div class="island-body" id="pvBody">[\s\S]*?id="pvTracker"[\s\S]*?id="pvNext"[\s\S]*?id="pvDrawer"[\s\S]*?<div class="island-foot">\s*<span class="playrail" id="playrail"/,'the island keeps the title, description and callouts above the scrolling body, with the drawer last and transport below');
  assert.match(styles,/#pvIsland \.playrail\{ display:block; position:relative; grid-column:1\/-1; grid-row:1; height:var\(--island-rail-h\);/,"the rail is the foot's first grid row, full width above the split bar");   // the values: builder/ui-primitives.computed.test.ts
  // THE HEAD IS A KICKER OVER THE STEP TITLE: the stage name, stage number and step name as separate lines
  // wasted vertical space, especially on mobile, and gave the stage name and the step name the wrong
  // hierarchy. The stage name is a smaller, all-capitals title at the top, the way the configurator labels
  // its entries and options. So line one is the stage number, a middle dot and the stage name in ONE run of text wearing
  // the configurator field label's own class, with the step counter at the far end of that same line; line
  // two is the step title. The tile caption, its 38px rail and its 30px figure are the stage TILE's grammar
  // again - the island stopped borrowing them.
  assert.match(primitives,/export function tileCaptionHTML\(o:\s*\{\s*ix\?:\s*string\s*\|\s*number;\s*name\?:\s*string;\s*chip\?:\s*string\s*\|\s*number\s*\}\)\s*\{\s*return `<div class="nm">`\s*\+\s*\(o\.ix\s*!=\s*null\s*\?\s*`<span class="ix">\$\{o\.ix\}<\/span>`\s*:\s*''\)\s*\+\s*`<span class="gname">\$\{o\.name\s*\|\|\s*''\}<\/span>`/,'the tile caption (index · name · chip) is one builder');
  assert.match(primitives,/\+\s*`<div class="body">\$\{tileCaptionHTML\(o\)\}<div class="meta">/,'the picker tiles are built from that caption builder');
  // One text builder, shared with the touch island's compact next-stage line, which copies the stage number
  // and stage name from the header, so neither drifts.
  // REWRITTEN: the head takes the two values apart into two slots, so a spacious island can set the number
  // as a 30px figure with the name beside it. It is still one run on a phone - the stylesheet supplies the
  // middle dot - and it is still not the tile caption block, which is what this pin has always been for.
  assert.match(app,/function stageKickerParts\(number: number, group: string\): \[string, string\] \{[\s\S]*?return \[number\s*>\s*0\s*\?\s*String\(number\)\s*:\s*'',\s*name\];\s*\}/,'the kicker is the stage number and the stage name from one builder - not the tile caption block');
  assert.match(app,/const \[figureText,\s*nameText\]\s*=\s*SURFACES_STATE\.builderPreview\s*\?\s*stageKickerParts\(number,\s*group\)\s*:\s*\['',\s*''\];/,'and the head writes both slots through that builder');
  assert.doesNotMatch(app,/tileCaptionHTML/,'the island head does not build a tile caption any more');
  assert.match(app,/number\s*=\s*SURFACES_STATE\.builderPreview\s*\?\s*readerSurfaces\.currentStageNumber\(\)\s*:\s*0;/,'the kicker number is the picker\'s own stage number');
  assert.match(source,/function currentStageNumber\(\): number \{\s*if\s*\(!SURFACES_STATE\.builderPreview\)\s*return 0;\s*return stageRuns\(\)\.findIndex\(run\s*=>\s*run\.g\s*===\s*PLAYER_STATE\.builderPlayGroup\)\s*\+\s*1;/,'the stage number is the 1-based run index the tiles print');
  assert.doesNotMatch(styles,/#pvIsland \.pvStage \.nm/,'no tile-caption rule reaches into the island head any more');
  // ONE HEAD, TWO FILLINGS: below the cluster strip sits either the Configure title panel or the step and
  // stage counter. Both surfaces take .cfgttl's box - one declaration for both, so the 15px/700 title token
  // cannot fork - and Assemble changes only its FILLING and its padding: 12/12 instead of Configure's
  // 17/14, two lines instead of two tiers on a rail, and no fixed height, so a wrapping step title grows
  // the head instead of being squeezed inside a 91px box that left 32px empty under two short lines.
  // REWRITTEN: this pinned the padding INSIDE the shared rule, which was the exact shape that let one
  // number be written twice - stated for both, then overridden by Assemble. The shared rule now carries
  // only what both modes share, and each mode states its own arrangement and inset once.
  assert.match(styles,/:is\(#cfgBar,#pvIsland\) \.cfgttl\{ flex:0 0 auto; border-bottom:[^;]+;[^}]*font-size:[^;]+;[^}]*font-weight:[^;]+;/,'ONE .cfgttl box for both island forms - the box, the hairline and the title token stated once');   // the values: builder/ui-primitives.computed.test.ts
  assert.doesNotMatch(styles,/:is\(#cfgBar,#pvIsland\) \.cfgttl\{[^}]*padding:/,'and the shared job states no inset, so neither mode has to override one');
  // Both heads come out of ONE builder now, and a mode declares only its filling - Assemble omits the
  // lead, Configure omits the kicker and the counter. core/island-head.test.ts pins what it emits.
  // REWRITTEN: these three read builder/shell.ts, because that is where the builder was. It moved to
  // core/island-head.ts. Same source lines, read from their new home. builder/shell.ts re-exports the
  // names, and that re-export is pinned below.
  const islandHead=readFileSync(new URL('../core/island-head.ts',import.meta.url),'utf8');
  // REWRITTEN: the builder gained a FIGURE slot ahead of the kicker. The stage number and the stage name
  // are the two values one text builder in builder/app.ts already produced joined; they go into two slots
  // so a spacious head can set the number as a figure. No new content, and no slot one form cannot have.
  assert.match(islandHead,/export function islandHeadHTML\(o:\{id\?:string; figure\?:IslandHeadSlot; kicker\?:IslandHeadSlot; counter\?:IslandHeadSlot; title:IslandHeadSlot; lead\?:IslandHeadSlot\}\):string\{/,'there is ONE head builder');
  assert.match(islandHead,/export const ASSEMBLE_HEAD_HTML=islandHeadHTML\(\{id:'pvHead', figure:\{id:'pvStageNo'\}, kicker:\{id:'pvStage'\}, counter:\{id:'pvStep'\}, title:\{id:'pvTitle'\}\}\);/,"the Assemble head IS the shared head, with no lead");
  // REWRITTEN: the Configure title and its lead are gone; Configure's
  // head is the empty title slot its page tabs fill.
  assert.match(islandHead,/export const CONFIGURE_HEAD_HTML=islandHeadHTML\(\{ title:\{\} \}\);/,'Configure has the same title slot, empty, and no lead');
  assert.match(shell,/export \{ islandHeadHTML, ASSEMBLE_HEAD_HTML, CONFIGURE_HEAD_HTML \} from '\.\.\/core\/island-head\.js';/,'and the Builder shell takes all three from that one module');
  assert.match(readFileSync(new URL('../core/config-ui.ts',import.meta.url),'utf8'),/const slot\s*=\s*head\.querySelector\('\.pvTitle'\);[\s\S]{0,160}slot\.textContent\s*=\s*'';/,'the form writes into the head own title slot, and empties it on a tree without pages');
  // REWRITTEN: line one is THREE columns - the stage figure, the stage name, the step counter - and the
  // first two close up (column-gap:0, the counter carrying its own 12px) so the compact head still reads
  // as the one run it always did. The 12/12 box and the two rows are unchanged.
  assert.match(styles,/#pvIsland \.cfgttl\{ display:grid; grid-template-columns:auto minmax\(0,1fr\) auto;/,"the head is TWO LINES: the kicker row (figure | name | counter) and the step title under it");   // its 12/12 box and its gaps: builder/ui-primitives.computed.test.ts
  assert.doesNotMatch(styles,/--island-head-h/,'the head has no fixed height token any more - it is as tall as its two lines');
  assert.match(islandHead,/islandHeadSlotHTML\('pvStage csl', o\.kicker\)/,"the stage kicker wears the configurator field label own class");   // REWRITTEN: read from core/island-head.ts, where the builder now lives
  assert.match(styles,/:is\(\.cfg-selector, \.pvnext\) \.csl\{ font-size:/,'the configurator field label is one declaration, the same as the configurator entries and options');   // the values: builder/ui-primitives.computed.test.ts
  assert.match(islandHead,/islandHeadSlotHTML\('pvStageNo csl', o\.figure\)/,'the stage figure wears the same field-label class as the name, so the compact head reads one token');
  assert.match(styles,/#pvIsland \.cfgttl \.pvStageNo\{ grid-column:1; grid-row:1; line-height:[^;]+; \}/,'the figure leads the kicker line and takes only its placement from the island');
  assert.match(styles,/#pvIsland \.cfgttl \.pvStageNo:not\(:empty\)::after\{ content:'\\00a0·\\00a0'; \}/,'and the middle dot between the two values is a rule, so the compact head is one run and the spacious head can drop it');
  assert.match(styles,/#pvIsland \.cfgttl \.pvStage\{ grid-column:2; grid-row:1; min-width:0; line-height:[^;]+; \}/,'the kicker takes only its placement from the island; its type is .csl');
  assert.match(styles,/#pvIsland \.cfgttl \.pvStep\{ grid-column:3; grid-row:1;[^}]*text-align:right;/,"the counter sits at the far end of the kicker's own line");   // the values: builder/ui-primitives.computed.test.ts
  assert.match(styles,/#pvIsland \.cfgttl \.pvTitle\{ grid-column:1\/-1; grid-row:2;[^}]*font-size:[^;]+; font-weight:inherit;/,'the step title is the second line, full width and free to wrap, at the head weight it inherits');   // the values: builder/ui-primitives.computed.test.ts
  // REWRITTEN: the spacious head is gone. Every device shows the same head: the kicker and the counter on one line and
  // the 17px title under them, with no figure column.
  assert.doesNotMatch(styles,/html\[data-device="(desktop|tablet)"\] #pvIsland \.cfgttl/,'no device sets the stage number apart as a figure any more');
  assert.match(app,/if\s*\(step\s*&&\s*s\)\s*step\.textContent\s*=\s*n\[0\]\s*\+\s*' \/ '\s*\+\s*n\[1\];/,'the counter reads "4 / 11" - no "Step" heading for a line that no longer follows it');
  assert.doesNotMatch(shell,/class="pvStep t-kicker" id="pvStep"/,'the head counter is not an accent kicker any more');
  assert.doesNotMatch(shell,/pvStage t-kicker/,'the head kicker is the configurator label token, not the accent .t-kicker');
  // THE CALLOUT IS A LEGEND NOW: the purple name is not prose, it is the label of the part flashing in the
  // viewport, the one thing on this panel that points off it. The sentence stem fought that twice, and the source had to hide the words between parts
  // (:not(.named) .pvInstalls-lbl{ visibility:hidden }) - a line whose first three words blink out is a line
  // doing the wrong job. So: an accent dot with a soft ring, the name beside it, the count quiet at the far
  // end in the tracker's own idiom. Nothing to read, nothing to hide.
  assert.doesNotMatch(shell,/<span class="pvInstalls-lbl">|This step installs<\/span>/,'no sentence stem survives in the markup - and nothing has to be hidden between parts');
  assert.doesNotMatch(styles,/\.pvInstalls:not\(\.named\) \.pvInstalls-lbl\{/,'the rule that blinked the words out is gone with them');
  // REWRITTEN: the legend is every part the step installs, one marker · name · quantity row each, written
  // once per step; only the highlight dot moves, onto the row of the part highlighted now.
  assert.match(shell,/<div class="pvInstalls[^"]*" id="pvInstalls"><\/div>\s*<div class="pvDesc[^"]*" id="pvDesc"><\/div>\s*<div class="island-body" id="pvBody">/,'the fixed legend and description precede the scrolling body, filled per step');
  assert.match(app,/const rows\s*=\s*renderInstalls\(installs,\s*PLAYER_STATE\.hlUnits\);\s*installs\.classList\.toggle\('on',\s*SURFACES_STATE\.builderPreview\s*&&\s*rows\s*>\s*0\);/,'the legend lists the step\'s parts, and is absent for a step that installs nothing');
  // PARTS A STEP INTRODUCES WITHOUT MOVING THEM come first, as rows the marker never visits.
  assert.match(app,/trackerIntroducedRows\(CURSOR_STATE\.cur\)\.forEach\(row\s*=>\s*\{[\s\S]{0,200}el\.classList\.add\('pvInstalls-intro'\);/,'the introduced parts lead the legend, unmarked');
  assert.match(app,/onTrackerBomArrived\(\(\)\s*=>\s*\{\s*if\s*\(SURFACES_STATE\.builderPreview\)\s*paintInstalls\(\);\s*\}\);/,'and the legend repaints when the BOM their rows need lands');
  // ROWS IN PLAY ORDER, identical hardware played back to back as one counted row, and the marker still placed by the unit, never by its name.
  assert.match(app,/el\.dataset\.unit\s*=\s*row\.units\.join\(' '\);/,'a row is keyed by the places in the step of every unit it holds');
  assert.doesNotMatch(app,/function installsRows\(/,'nothing merges two units that share a name');
  assert.match(app,/const on\s*=\s*index\s*>=\s*0\s*&&\s*\(row\.dataset\.unit\s*\|\|\s*''\)\.split\(' '\)\.includes\(String\(index\)\);\s*row\.classList\.toggle\('named',\s*on\);/,'only the row of the unit flashing now is marked');
  assert.match(app,/installs\.style\.setProperty\('--pv-pulse',\s*index\s*>=\s*0\s*\?\s*pulse\.toFixed\(3\)\s*:\s*'0'\);/,'the RING inherits the pulse the callout already owns');
  assert.match(app,/markInstalls\(barName\s*\?\s*installsIndex\(barUnit\)\s*:\s*-1,\s*barIv\);/,'the marker follows the highlighted unit, and the text does not breathe');
  assert.match(app,/function legendParts\(label: string\): \{\s*count: string;\s*name: string\s*\} \{\s*const m\s*=\s*\/\^\(\\d\+x\)\\s\+\(\.\+\)\$\/\.exec\(label\s*\|\|\s*''\);/,"the count is cut off the front of the callout's own count-first label, the cut the tracker already makes");
  assert.match(styles,/#pvIsland \.pvInstalls\{ display:none; flex:0 0 auto; flex-direction:column; \}\s*#pvIsland \.pvInstalls\.on\{ display:flex; \}/,'the legend is a column of rows');
  assert.match(styles,/#pvIsland \.pvInstalls-row\{ display:grid; grid-template-columns:auto var\(--pvtrack-count-w,[^)]*\) minmax\(0,1fr\);/,'each row is the marker in front of the list row it becomes - its count column and its name cell');   // the values: builder/ui-primitives.computed.test.ts
  assert.match(styles,/#pvIsland \.pvInstalls-dot::after\{ content:''; position:absolute;[^}]*opacity:var\(--pv-pulse,0\); \}/,'a soft ring around it, and the RING is what breathes - it reads the callout\'s own pulse');   // the values: builder/ui-primitives.computed.test.ts
  assert.match(styles,/#pvIsland \.pvInstalls-row:not\(\.named\) \.pvInstalls-dot\{ visibility:hidden; \}/,'an unmarked row keeps the dot column, so the names never shift when the marker moves');
  assert.doesNotMatch(styles,/\.pvInstalls-n\{/,'the count is the list\'s own purple count cell now, not a quiet one of its own');
  // REWRITTEN: this required the editor caption's own `.pvPart` rule to still be there. It is not - it
  // styled a node neither shell has (the editor's caption is pvStep / pvTitle / pvDesc; the island's
  // callout is the legend's name cell), measured at 0 matches on the live editor DOM with every state
  // class forced on. The invariant that matters is the same one read from the other side.
  assert.doesNotMatch(styles,/#pvCap \.pvPart\{/,"and no rule outside the legend styles a callout name any more");
  // EVERY MODULE A PANEL: dividers everywhere, and the same modules can appear in any order - the step
  // description, the lists, the item list and the thumbnails. ONE rule states the 16 / 14 / hairline rhythm for the whole body, and a divider is drawn
  // only where a VISIBLE module precedes, so the first block never doubles the head's own hairline.
  // REWRITTEN with the IslandRhythm module: this pinned the rule with the body's block ORDER spelled into
  // it - callout plus description, then callout-or-description tilde tracker, then each drawer by name -
  // which is the exact shape that made inserting a block an edit on both sides of the rule. It now pins
  // the same rendered rhythm keyed to a marker class and the markup order instead, and pins that no block
  // is named in it. core/island-rhythm.test.ts pins the equivalence case by case.
  assert.match(styles,/#pvIsland \.island-body > \.island-mod\.on ~ \.island-mod\.on,\s*#pvIsland \.island-body > \.island-mod > \.island-kicker\{ margin-top:[^;]+; padding-top:[^;]+; border-top:[^;]+; \}/,'one rhythm for every module of the body, stated once and naming none of them');   // the values: builder/ui-primitives.computed.test.ts
  assert.match(styles,/#pvIsland \.pvDesc:not\(\.on\)\{ display:none; \}/,'a step without a description leaves no module, so no divider is drawn for one');
  // THE FOOT IS A FULL-BLEED SPLIT BAR: standard buttons at the bottom, split for the assembly view, with
  // the progress bar right above them, built on
  // .cfgdone's box: edge to edge, no radius, no padding frame, 15px padding around a 15px/600 label giving
  // 50px segments, hairline dividers BETWEEN them so it reads as one control with three parts.
  //
  // REWRITTEN with the IslandFoot module: this used to pin the segment box as its OWN full declaration and
  // the Configure commit button as another one 170 lines away, which is exactly the drift the pin was meant
  // to catch and could not - two rules agreeing only because someone copied the numbers. The invariant it
  // pins now is the one that matters: there is ONE rule carrying the box and BOTH modes are named on it.
  assert.match(shell,/<div class="island-foot">\s*<span class="playrail" id="playrail" aria-hidden="true"><\/span>\s*<button class="b navbtn" id="prev"[\s\S]*?id="pvMore"[\s\S]*?<button class="b navbtn" id="next"/,"Previous, the overflow segment and Next are the bar's three parts, under the rail");
  assert.match(styles,/#pvIsland \.island-foot\{ flex:0 0 auto; display:grid; grid-template-columns:1fr auto 1fr;/,'the bar is one grid: Previous, the overflow segment and Next');   // full-bleed, its hairline: builder/ui-primitives.computed.test.ts
  assert.match(styles,/#cfgBar \.cfgdone, \.timeline-view-as-panel \.cfgdone,\s*#pvIsland \.island-foot > \.b\{ padding:[^;]+; border:[^;]+; border-radius:[^;]+; font-size:[^;]+; font-weight:[^;]+; cursor:pointer; \}/,'the box is one rule and both modes are on it');   // the values: builder/ui-primitives.computed.test.ts
  assert.doesNotMatch(styles,/#cfgBar \.cfgdone, \.timeline-view-as-panel \.cfgdone\{[^}]*(?:padding|border-radius|font-size|font-weight):(?!var\(--cfgdone-)/,'the commit button restates the box it shares only through its --cfgdone roles');
  assert.match(styles,/#pvIsland \.island-foot > \.b\{ grid-row:2;[^}]*height:var\(--island-seg-h\); min-height:var\(--island-seg-h\);/,'and the Assemble mode states only what a SEGMENT adds: its grid row, its centring and its segment height');   // the values: builder/ui-primitives.computed.test.ts
  assert.doesNotMatch(styles,/--island-btn-h|--island-rail-gap/,'the three 56px buttons and their 8px rail gap are gone with the padded foot they framed');
  // REWRITTEN with the IslandBody collapse. This used to pin overflow-y on the Assemble body's OWN rule,
  // which is precisely the shape that let Configure's scroller drift: the same job, stated twice. The
  // invariant now is that ONE declaration carries the scroll job and names BOTH modes on it.
  const ISLAND_BODY_JOB=/\.cfg-selector,\s+#pvIsland \.island-body\{([^}]*)\}/;
  const bodyJob=styles.match(ISLAND_BODY_JOB);
  assert.ok(bodyJob,'the islands one scroller is one declaration naming Configure and Assemble together');
  for(const decl of ['flex:1 1 auto','min-height:0','overflow-x:hidden','overflow-y:auto','overscroll-behavior:contain'])
    assert.ok(at(bodyJob,1).includes(decl),'the shared scroller carries '+decl);
  // THE RAIL'S ENDS: the rail's box was always centred, its pattern was not - the
  // tiling lays a lit segment then a 2px gap, so the run ended on a gap at the right and started flush at the
  // left, 2px left of centre. background-position:1px 0, AFTER the shorthand or the shorthand resets it.
  // The transport's rail is no longer segmented (one continuous rounded fill): only the tile rails keep the half-gap.
  for(const sel of ['\.btile \.cover \.bar::before','\.btile \.cover \.bar::after','\.btile\.seqlocked \.cover \.bar::before']){
    assert.match(styles,new RegExp(sel+'\\{[^}]*background:repeating-linear-gradient[^}]*background-position:[^;]+;'),'the offset is declared AFTER the shorthand, or the shorthand resets it: '+sel);   // the half-gap offset itself: builder/ui-primitives.computed.test.ts
  }
  // THE OVERFLOW PANEL IS THE LAST BLOCK IN THE BODY: clicking the three dots expands it as another panel,
  // not an overlay, which REVERSES the earlier design where it covered the island content and never
  // pushed it. So position, bottom, max-height
  // and z-index all go, and it picks up the drawer primitive the tracker's next-stage block already rides.
  assert.doesNotMatch(styles,/#pvIsland \.island-drawer\{[^}]*(position:absolute|bottom:var\(--island-foot-h\)|max-height|z-index)/,'no absolute overlay survives: the panel is a block of the body');
  assert.doesNotMatch(styles,/#pvIsland\.moreopen \.island-drawer\{ display:flex; \}/,'the display toggle is gone - the drawer primitive opens it');
  assert.match(styles,/#pvIsland \.island-drawer\{ display:block; flex:0 0 auto; margin-top:auto; \}/,'the panel is a plain block of the scrolling body');
  assert.match(shell,/<div class="island-drawer[^"]*" id="pvDrawer">\s*<div class="island-kicker t-kicker">Playback<\/div>\s*<div class="island-drawer-items">\s*<button class="b" id="playBtn"[\s\S]*?id="playAll"[\s\S]*?id="repeatAll"[\s\S]*?id="animTgl"[\s\S]*?<button class="b tgl" id="substepTgl"/,'the panel ships collapsed, under a Playback kicker, holding Play, Play all, Repeat, Animate and Sub-steps');
});

test('the stage tracker', () => {
  // ── THE STAGE TRACKER ──────────────────────────────────────────────────────────────────────────────
  // Every step keeps listing the items already accumulated in this stage: three or four of the same
  // screw, and more added later, collect into one row. ONE inventory: the rows are folded out of the same per-step key lists the
  // purple callout is named from, through the same count-first grammar.
  assert.match(stageTracker,/import \{ calloutMultiplier \} from '\.\/callout-name\.js';/,'a row is written in the callout\'s own count-first grammar, not a second one');
  assert.doesNotMatch(stageTracker,/registry|ST\./,'the fold is pure: the Builder hands it the keys and the names, it invents no inventory of its own');
  assert.match(app,/const state\s*=\s*stageTrackerState\(prefix,\s*stepKeys,\s*trackerUnitName,\s*landing,\s*stepAssemblies\);/,'the island folds the stage prefix through the shared tracker with the BOM items\' names, the step being read landing unit by unit');
  assert.match(app,/const moving\s*=\s*stepMotionInvolved\(step,\s*CURSOR_STATE\.previewVariant\);\s*return moving\.length\s*\|\|\s*stepHasResolvedFaceHighlights\(step,\s*MODEL_STATE\.BUILD\)\s*\?\s*moving\s*:\s*stepInvolved\(step,\s*CURSOR_STATE\.previewVariant\);/,'a step\'s tracked keys are the callout\'s own movers/revealed sets');
  assert.match(app,/function trackerCarried\(keys: readonly string\[\]\): string\[\] \{\s*const riders\s*=\s*smartObjectTargets\(SEQUENCE_STATE\.SEQ\);\s*return keys\.filter\(key\s*=>\s*!riders\.has\(key\)\s*&&\s*!isNarrationDuplicateTarget\(key\)\);/,'riders - the procedural belts and narration duplicates - are never listed as parts to pick up');
  assert.match(app,/units\s*=\s*playbackSubstepUnits\(index,\s*cache\.variant,\s*keys\)\.map\(unit\s*=>\s*\(\{\s*keys:\s*trackerCarried\(unit\.keys\),\s*win:\s*\[unit\.win\[0\],\s*unit\.win\[1\]\] as \[number,\s*number\]\s*\}\)\);/,'a step lands in the playback plan\'s own substep units, each with its window');
  assert.match(app,/out\s*=\s*trackerUnitOrder\(units\)\.filter\(unit\s*=>\s*unit\.keys\.length\s*>\s*0\);/,'units land in the order they finish');
  // NOTHING OF THE STEP BEING READ IS LISTED until the reader presses Next: the list is the fold over the steps BEFORE this one, and the step just left falls
  // in on the forward arrival. It is still re-derived wherever the progress settles.
  assert.match(app,/setCursor\('t',\s*clamp\(v,\s*0,\s*1\)\);\s*syncStageTracker\(\);/,'the list is re-derived wherever the progress settles');
  assert.match(app,/if\s*\(!active\.length\)\s*\{\s*syncStageTracker\(\);/,'a manual unit lands when it comes to rest, not when its end progress was committed');
  assert.doesNotMatch(app,/syncTransportEnd\(\);\s*syncStageTracker\(\);\s*rebuildUnits\(\);/,'arrival does not fold against the stale progress of the step being left');
  assert.match(app,/function trackerLanding\(\): TrackerLanding \{\s*return \{\s*units:\s*\[\],\s*landed:\s*0\s*\};\s*\}/,'the step being read lands nothing, at any progress');
  assert.match(app,/while\s*\(member\s*!=\s*null\s*&&\s*member\s*!==\s*CURSOR_STATE\.cur\)\s*\{\s*out\.push\(member\);\s*member\s*=\s*chainNext\(member\);\s*\}\s*out\.push\(CURSOR_STATE\.cur\);/,'a chain\'s earlier members have landed, the one playing is landing, the followers ahead have landed nothing');
  assert.match(app,/const sameStep\s*=\s*trackerStageShown\s*===\s*stage\s*&&\s*trackerStepShown\s*===\s*step;/,'the list resets when the stage changes - it is what THIS stage produced');
  assert.match(app,/const advanced\s*=\s*trackerStageShown\s*===\s*stage\s*&&\s*!sameStep\s*&&\s*prefix\.length\s*>=\s*2\s*&&\s*prefix\[prefix\.length\s*-\s*2\]\s*===\s*left;/,'a forward arrival is the step just left standing right before this one in the prefix');
  // REWRITTEN when the fall was replaced: a forward arrival is painted in place with its rows
  // marked, and only the glide of the rows already listed is animation. A jump, a rewind or a static frame
  // paints plainly, and the last arrival's tint does not follow the reader there.
  assert.match(app,/const arrived\s*=\s*arrival\s*&&\s*trackerRowsEqual\(arrival\.before,\s*trackerRowsShown\)\s*&&\s*trackerRowsEqual\(arrival\.rows,\s*state\.rows\)\s*\?\s*arrival\.deltas\.map\(delta\s*=>\s*delta\.name\)\s*:\s*\[\];/,'the rows a forward arrival lands are the ones marked');
  assert.match(app,/const glide\s*=\s*arrived\.length\s*>\s*0\s*&&\s*PLAYER_STATE\.animOn\s*&&\s*!trackerReducedMotion\(\);/,'only an arrival under animation glides');
  assert.match(app,/const tint\s*=\s*trackerTintAfter\(trackerArrived,\s*arrived,\s*sameStep,\s*performance\.now\(\),\s*TRACKER_ARRIVED_MS\);/,'which rows stay marked is the model\'s answer (core/stage-tracker.test.ts pins it): a jump, a rewind or a stage change drops the tint');
  assert.match(app,/if\s*\(unchanged\)\s*\{\s*if\s*\(dropped\)\s*trackerClearLanded\(list\);\s*return;\s*\}/,'an arrival that settles nothing leaves the list alone, but a jump to the same rows still takes the tint off');
  assert.match(app,/const unchanged\s*=\s*!trackerRepaint\s*&&\s*trackerRowsEqual\(state\.rows,\s*trackerRowsShown\);/,'the BOM arriving paints again even when the rows read the same');
  assert.match(styles,/#pvIsland \.pvtrack\{ display:none; flex:0 0 auto; --island-rule:0 solid transparent; --island-rule-pad:0px; \}/,'the list keeps its full height and scrolls with the body, keeps the one body rhythm\'s gap, and draws its hairline after its label instead of above it');
  // REWRITTEN: this pinned the shipped variant by its letter. With A deleted, B was a switch with one
  // position - a promise of a second layout that does not exist - so the letter went and the grid is the
  // tracker row's own layout now. The DECISION is unchanged and still recorded, in the comment above the
  // rule, where it carries its reason.
  assert.match(styles,/#pvIsland \.pvtrack-row\{ grid-template-columns:var\(--pvtrack-count-w\) minmax\(0,1fr\); \}/,'the count itself is the bullet: one marker per row, stated on the row');
  // REWRITTEN with the PartsTracker module: this pinned the A variant - a complete alternate row layout
  // with an accent-dot marker - as though it shipped. Nothing has ever emitted it: builder/shell.ts ships
  // pvtrack-b and builder/app.ts writes .pvtrack-row, .pvtrack-n and .pvtrack-nm. It is gone, and the pin
  // now says so, so a reader does not go looking for the variant switch that would turn it on.
  assert.doesNotMatch(styles,/pvtrack-a/,'the alternate row layout nothing emitted is gone');
  assert.match(shell,/<div class="pvtrack island-mod" id="pvTracker"[^>]*><div class="island-kicker t-kicker pvtrack-kicker" id="pvTrackKicker">Installed so far<\/div><ol class="pvtrack-list" id="pvTrackList" role="list">/,'the list keeps its list semantics with list-style removed, wears no variant class, and is named by its label');
  assert.match(app,/const count\s*=\s*document\.createElement\('span'\);\s*count\.className\s*=\s*'pvtrack-n';/,'the count is its own node, so it can be typeset apart from the name');
  assert.match(app,/list\.replaceChildren\(\.\.\.rows\.map\(row\s*=>\s*trackerRowEl\(row\)\)\);/,'every row is built by the one row builder');
  // THE LIST SETTLES IN PLACE, which replaced the fall: nothing travels from the "This step installs"
  // line any more. A new type is still the TOP row, so the list grows from the top.
  assert.doesNotMatch(app,/pvtrack-fly|pvtrack-falling|pvtrack-pushed|runTrackerFlight|trackerEnqueue/,'no name falls, no row is pushed and nothing queues');
  assert.match(stageTracker,/if\s*\(at\s*<\s*0\)\s*return \[\{\s*name:\s*delta\.name,\s*count:\s*delta\.added,\s*keys\s*\},\s*\.\.\.rows\];/,'a new type lands on top');
  // LINK ICONS: rows whose part Prepare/Download already link get a placeholder
  // icon by the name - eligibility is the BOM's own (bomItemLinks through linkedBomIdentities), no registry
  // of its own, no href, no handler.
  const bom=readFileSync(new URL('../core/bom.ts',import.meta.url),'utf8');
  assert.match(bom,/export function linkedBomIdentities\(\):\s*Set<string>\s*\{[\s\S]*?aggregateBom\(\)\.forEach\(\(\[,\s*items\]\)\s*=>\s*items\.forEach\(item\s*=>\s*\{\s*if\s*\(!bomItemLinks\(item\)\.length\)\s*return;\s*const identity\s*=\s*bomIdentity\(item\);/,'a linked identity is a configured BOM row that bomItemLinks gives a link to - the BOM table\'s own links');
  assert.match(app,/const index\s*=\s*trackerBomIndex\(\);\s*return keys\.some\(unit\s*=>\s*\{\s*const hit\s*=\s*index\.byUnit\.get\(unit\);\s*return !!hit\s*&&\s*linked\.has\(hit\.item\);/,'a row is linked when one of its units is a linked BOM row, through the BOM\'s own identity');
  // THE TRACKER FOLLOWS THE BOM: rows are BOM items only. Each moving key resolves
  // through the derived BOM's occurrence map (core/bom.ts bomItemForOccurrence) to its item and its UNIT;
  // an ignored body (extrusion, rail, carriage, belt, a stepper's own bodies) drops out of the rows while
  // the "This step installs" line keeps naming it; a multi-body item is one unit, counted once.
  assert.match(bom,/export function bomItemForOccurrence\(occId:\s*string\):\s*BomOccurrenceItem\s*\|\s*null\s*\{/,'core/bom.ts answers which item and unit an occurrence is');
  assert.match(app,/function trackerStepKeys\(index: number,\s*inSight:\s*\(key: string\)\s*=>\s*boolean\s*=\s*\(\)\s*=>\s*true,\s*units\?:\s*ReadonlyMap<string,\s*string>\): string\[\] \{\s*return trackerFoldKeys\(index,\s*\[\.\.\.trackerStepIntroduced\(index\),\s*\.\.\.trackerStepUnits\(index\)\.flatMap\(unit\s*=>\s*unit\.keys\),\s*\.\.\.trackerStepCopies\(index\)\]\.filter\(inSight\),\s*units\);/,'a step\'s tracker keys are its units\' keys, each resolved to its BOM unit (or, already assembled, to its cart), and the real parts the copies it reveals stand for');
  // THE STEP JUST LEFT LANDS WHOLE, on the forward arrival, resolved through the same fold keys as every earlier step.
  assert.match(app,/stageTrackerState\(prefix\.slice\(0,\s*-1\),\s*stepKeys,\s*trackerUnitName,\s*\{\s*units:\s*\[stepKeys\(left\)\],\s*landed:\s*1\s*\},\s*stepAssemblies\)/,'the landing keys are resolved the same way, so the fold lands items and sub-assemblies - and the step lands all at once');
  assert.match(app,/key\s*=>\s*\{\s*const hit\s*=\s*trackerBomUnit\(key\);\s*return hit\s*\?\s*hit\.unit\s*:\s*null;\s*\}/,'an item key is its BOM unit; a key without an item drops out');
  assert.match(stageTracker,/if\s*\(!id\s*\|\|\s*seen\.has\(id\)\)\s*return;\s*seen\.add\(id\);\s*out\.push\(id\);/,'a unit lists each item or cart once');
  assert.match(app,/stageTrackerState\(prefix,\s*stepKeys,\s*trackerUnitName,\s*landing,\s*stepAssemblies\)/,'rows are named from their BOM row, never from a registry part');
  assert.match(app,/name:\s*manualNameForComp\(cad\)\s*\|\|\s*cad/,'the BOM row\'s name goes through the manuals\' vocabulary');
  assert.doesNotMatch(app,/stageTrackerState\([^)]*manualPartName/,'the per-occurrence part name no longer feeds the fold');
  assert.match(app,/setSurfaces\('builderPreview', true\);[\s\S]{0,260}trackerEnsureBom\(\);/,'entering Assemble asks for the lazy BOM without waiting for it');
  assert.match(app,/function trackerBomArrived\(\): void \{\s*trackerBomCache\s*=\s*null;\s*trackerLinkCache\s*=\s*null;\s*trackerLandedShown\s*=\s*-1;\s*trackerRepaint\s*=\s*true;/,'the list repaints from the items when the BOM lands, inside the same stage and step, so an arrival\'s tint resumes');
  assert.match(app,/if\s*\(want\s*&&\s*!has\)\s*name\.appendChild\(trackerLinkEl\(\)\);/,'the glyph sits right after the name');
  assert.doesNotMatch(app,/pvtrack-link[\s\S]{0,400}(href|addEventListener\('click')/,'the glyph navigates nowhere and takes no click');
  // A SINGLE PART PRINTS "1x" in the tracker alone; the viewport
  // callouts keep the manuals' no-count-for-one through calloutMultiplier untouched.
  assert.match(stageTracker,/export const TRACKER_SINGLE_COUNT\s*=\s*'1x';/,'the tracker\'s single-part marker is stated once');
  assert.match(stageTracker,/return \{\s*count:\s*cut\s*\|\|\s*TRACKER_SINGLE_COUNT,\s*name\s*\};/,'a row without a count prints 1x, in the tracker only');
  const calloutName=readFileSync(new URL('../core/callout-name.ts',import.meta.url),'utf8');
  assert.match(calloutName,/return count\s*>\s*1\s*\?\s*count\s*\+\s*'x '\s*\+\s*name\s*:\s*name;/,'the callout grammar is untouched: no count for one');
  assert.match(stageTracker,/const label\s*=\s*calloutMultiplier\(name,\s*count\);\s*const cut\s*=\s*label\.slice\(0,\s*Math\.max\(0,\s*label\.length\s*-\s*name\.length\)\)\.trim\(\);/,'the two cells are cut out of the one label, not spelled a second time');
  // THE ARRIVAL IS MARKED, NOT MOVED: the rows a step lands wear a tint that fades, which outlives a repaint by
  // resuming where it was, and the rows already listed glide from where they were to where the arrivals put them.
  assert.match(styles,/#pvIsland \.pvtrack-row\.pvtrack-landed\{ animation:pvtrack-landed 1\.6s cubic-bezier\(\.2,\.7,\.2,1\) both; animation-duration:1\.6s !important; \}/,'a landed row wears the fading tint');   // the values: builder/ui-primitives.computed.test.ts
  assert.match(styles,/@keyframes pvtrack-landed\{ from\{ background-color:rgba\(var\(--accent-rgb\),\.2\); box-shadow:0 0 0 4px rgba\(var\(--accent-rgb\),\.2\); \}/,'the tint is the accent, reaching 4px past the row without moving anything');
  assert.match(app,/if\s*\(tint\s*&&\s*tint\.names\.includes\(name\)\)\s*\{\s*el\.classList\.add\('pvtrack-landed'\);\s*el\.style\.animationDelay\s*=\s*-\(now\s*-\s*tint\.at\)\s*\+\s*'ms';\s*\}/,'a repainted row resumes the fade where it was');
  assert.match(app,/el\.style\.transform\s*=\s*'translate\('\s*\+\s*dx\s*\+\s*'px,'\s*\+\s*dy\s*\+\s*'px\)';/,'a listed row starts where it was');
  assert.match(app,/for\s*\(const el of moved\)\s*\{\s*el\.classList\.add\('pvtrack-glide'\);\s*el\.style\.removeProperty\('transform'\);\s*\}/,'and glides to its new place');
  assert.match(app,/const TRACKER_GLIDE_MS\s*=\s*180;/,'the glide is short');
  assert.match(app,/const TRACKER_ARRIVED_MS\s*=\s*1600;/,'the tint is gone before the next step is read');
  // The list is Assemble's. Configure, the static pages and the editor never see it: it exists only in
  // the Builder shell's island, and the editor's own preview caption has no such block.
  assert.doesNotMatch(styles,/\.builder-page-top\{ min-height:0;/,'mobile Builder headers cannot return to content-driven height');
  // The BETA mark is not a pseudo-element on the title any more, and there is no rule that adds or
  // removes it: it is part of the one baked lockup, so every Builder surface carries it by being
  // the same object rather than by a rule remembering to.
  assert.doesNotMatch(styles,/content:'BETA'/,'no rule paints the chip - the artwork carries it');
  // The lead was the one genuinely duplicated page-head rule (same colour, 3px vs 6px margin). It now has
  // ONE definition carrying the shipped 6px; --muted IS rgba(255,255,255,.58).
  assert.match(styles,/#buildHd \.lead, #delivHd \.lead, #guideHd \.lead, \.builder-page-intro \.lead\{/,'Guided Setup shares the concept phase lead: one definition for every phase head');   // the values: builder/ui-primitives.computed.test.ts
  assert.match(questionnaire,/opts\.setCrumbs\('guideHd',\s*\[\s*\{\s*label:\s*'Projects',\s*onClick:\s*opts\.gotoProjects\s*\},\s*\{\s*label:\s*\(opts\.projectLabel && opts\.projectLabel\(\)\) \|\| 'Project',\s*onClick:\s*opts\.goBuilder\s*\},\s*\{\s*label:\s*'Guided setup'\s*\}\s*\]\)/,'Guided Setup preserves its Projects, dynamic project, and Guided setup crumb data');
  // DOWNLOAD & PREPARE IS THREE DEEP, SO ITS TRAIL IS THREE CRUMBS. It used to copy Assemble's two, which
  // named the project without linking it - so the only way out of this page was all the way back to the
  // picker, and the project the reader was standing in was the one place the trail could not take them
  // The project crumb NAVIGATES rather than stepping back: a crumb is a place,
  // while histBack - what the Stages button does - lands wherever the reader came from, which on this page
  // is as often Configure as the stage tiles. Same shape Guided setup has above, for the same reason, and
  // the third crumb repeating the page eyebrow is exactly why .ccur is the quiet one.
  assert.match(source,/setCrumbs\('delivHd',\s*\[\s*\{\s*label:\s*'All projects',\s*onClick:\s*gotoProjects,\s*to:\s*'projects'\s*\},\s*\{\s*label:\s*projectLabel\(\),\s*onClick:\s*\(\)\s*=>\s*\{\s*exitDeliverables\(\);\s*histPush\('builder'\);\s*\},\s*to:\s*'builder'\s*\},\s*\{\s*label:\s*'Download'\s*\}\s*\]\);/,'all projects, the project itself, and the page the reader is standing on');
  // Assemble stays two: it IS the project page, so a third crumb would only name itself. A base's mod names its
  // base first, linked to the base's page (core/project-selector.ts projectCrumbs, while the selector is on); the mod itself is not linked.
  assert.match(source,/setCrumbs\('buildHd',\s*\[\{\s*label:\s*'All projects',\s*onClick:\s*gotoProjects,\s*to:\s*'projects'\s*\},\s*\.\.\.projectCrumbs\(PROJECT_STATE\.projKey,\s*projectLabel\(\)\)\]\);/,'and the project page has nothing to link itself to');
  // THE PAGE OWNS ONE JOURNEY STEP AGAIN. It used to claim Download AND Prepare - and prefer Prepare - so
  // one page, visited once before any stage, stood in for the checks that precede each of them. The eyebrow
  // is the phase now rather than a literal naming two, and it comes from builder.download alone; both the
  // enter path and the load-settled path have to agree, or the kicker changes under the reader when the
  // deliverables finish loading.
  assert.match(source,/const activePhase\s*=\s*projectSurfacePhase\('builder\.download'\);/,'the page reads its phase from the one surface it is');
  assert.match(source,/setPageIntro\('delivHd',\s*activePhase\s*\|\|\s*'Download',\s*deliverableIntro\);/,'and the eyebrow is that phase, not a literal naming two');
  assert.match(source,/const phase\s*=\s*projectSurfacePhase\('builder\.download'\);[\s\S]{0,140}?setPageIntro\('delivHd',\s*phase\s*\|\|\s*'Download',\s*deliverableIntro\);/,'the load-settled path says the same thing, so the eyebrow does not change under the reader');
  assert.doesNotMatch(source,/builder\.prepare/,'and nothing on this surface claims the Prepare phase any more');
  assert.match(styles,/\.guidetile \.body::before\{ background-image:url\("data:image\/svg\+xml,[^}]*rx='1\.5'[^}]*rx='2'/,'Guided setup uses discrete rounded SVG bars instead of gradient smears');
  assert.match(styles,/\.cfgtile \.body::before\{ background-image:url\("data:image\/svg\+xml,[^}]*x='11' y='0' width='6' height='9' rx='2'/,'Configure uses the concept slider-bar SVG geometry');
  assert.match(styles,/\.delivtile \.body::before\{ background-image:url\("data:image\/svg\+xml,[^}]*stroke-linejoin='round'/,'Download uses a crisp rounded SVG arrow geometry');
  assert.match(styles,/\.stagetile\.ready::before\{[^}]*mask-composite:exclude;/,'the actionable tile carries the gradient rim');
  assert.doesNotMatch(styles,/#projTiles|#projPanel|\.projtile|body\.projects/,'no project selection page is styled: the home page lists the projects');
  // NO SECOND LIST OF THE SAME LINKS: every linked file is on its own BOM row, and the package card closes with the
  // lines that say what the last package could not carry
  assert.doesNotMatch(shell,/id="filesSec"|id="filesList"/,'there is no Files card');
  assert.match(shell,/<span class="dlprog" id="dlProg" role="status" aria-live="polite"><\/span>\s*<\/div><\/div>\s*<div id="filesFailures"><\/div>/,'the failure lines follow the package drawer');
  assert.doesNotMatch(styles,/rgba\(255,255,255,\.38\)/,'nothing re-spells the old --low value as a literal: the token raise has to reach every dimmed label');
  assert.doesNotMatch(styles,/rgba\(255,255,255,\.016\)/,'the third secondary-band value folds into --code');
  assert.match(styles,/body\.builder #buildTiles :is\(\.guidetile,\.cfgtile,\.delivtile\) \.cover\{ display:none !important; \}/,'Builder setup entries are the compact row in EVERY state, configured or not');
  assert.doesNotMatch(styles,/\.preconfig/,'there is no separate onboarding card treatment: an unconfigured project shows the same compact entries');
  // THE ENTRY TILES SHARE A ROW, AND THAT ROW DIVIDES ITSELF. They are utility rows, not stage covers, so
  // as plain children of the stage grid a PAIR of them held two of its three tracks with a hole beside
  // them. The wrapper spans every column and runs its own auto-fit track list -
  // one entry spans the row, two split it half and half, three are thirds - and spanning 1/-1 is what
  // now starts the stage tiles on a line of their own, the job an adjacent-sibling rule used to do.
  // Descendant selectors above, not the child combinator, because the tiles moved a level down.
  assert.match(styles,/\.buildentry\{ display:contents; \}/,'outside the deployed Builder the row is not a layout box at all, so the authoring grid is unchanged');
  assert.match(styles,/body\.builder #buildTiles > \.buildentry\{ grid-column:1\/-1; display:grid; grid-template-columns:minmax\(0,1fr\);/,'the entry row spans the grid and stacks its entries one per row');
  assert.match(styles,/@container buildtiles \(min-width:1052px\)\{ body\.builder #buildTiles > \.buildentry:has\(> :nth-child\(3\)\)\{ grid-template-columns:repeat\(3,minmax\(0,1fr\)\); \} \}/,'three entries share a row only where each keeps its single line');   // the values: builder/ui-primitives.computed.test.ts
  assert.doesNotMatch(styles,/#buildTiles[^\n]*\+ :is\(\.stagetile,\.soontile\)\{ grid-column-start:1; \}/,'no hand-placed column start survives the spanning row');
  assert.match(source,/const entry\s*=\s*document\.createElement\('div'\);\s*entry\.className\s*=\s*'buildentry';/,'the Builder builds that row');
  assert.match(source,/if\s*\(entry\.children\.length\)\s*\{[\s\S]{0,140}?host\.appendChild\(entry\);/,'and puts it on the page only when it holds something - ahead of the stage tiles appended after it');
  assert.match(app,/setConfiguration\('cfgSize', null\);/,'builder dimensions start absent until project or guide data supplies them');
  assert.doesNotMatch(app,/cfgSize=\{xRail:350,yRail:350\}/,'builder must not inject gantry dimensions into every project');
  assert.match(app,/if\s*\(launchManualUnit\(u,\s*1\)\)\s*return;\s*setProgress\(1\);\s*if\s*\(continueChain\(\)\)\s*return;\s*const nx\s*=\s*adjacentPreviewStep\(1\);/,'Builder advances from any completed final sub-step, including static face highlights, without an invisible completion-only arrow press');
  assert.match(app,/if\s*\(u\)\s*\{\s*setProgress\(Math\.min\(1,\s*u\.win\[1\]\s*\/\s*sp\)\);\s*return;\s*\}\s*setProgress\(1\);\s*if\s*\(continueChain\(\)\)\s*return;\s*const nx\s*=\s*adjacentPreviewStep\(1\);/,'Builder instant mode advances any completed final sub-step, including zero-motion face highlights, in one press');
  // A step chain is ONE displayed step: every forward road out of a member first
  // asks whether the chain continues, so the reader never presses Next inside it.
  assert.match(app,/function continueChain\(dir\s*=\s*1,\s*speed\s*=\s*1\): boolean \{[\s\S]*?const forward\s*=\s*dir\s*>\s*0,\s*next\s*=\s*forward\s*\?\s*chainNext\(CURSOR_STATE\.cur\)\s*:\s*chainPrev\(CURSOR_STATE\.cur\);\s*if\s*\(next\s*==\s*null\)\s*return false;/,'the Builder carries a chain on from the member that just rested, in either direction');
  assert.match(app,/if\s*\(continueChain\(PLAYER_STATE\.playDir\s*>\s*0\s*\?\s*1\s*:\s*-1\)\)\s*\{\s*if\s*\(PLAYER_STATE\.playDir\s*<\s*0\s*&&\s*backAfterRewind\)\s*beginRewind\(\);\s*return;\s*\}\s*const nx\s*=\s*PLAYER_STATE\.playDir\s*>\s*0\s*\?\s*adjacentPreviewStep\(1\)\s*:\s*null;/,'Play walks a chain member to member, forwards and backwards, before it considers the next displayed step - a Previous rewind staying synchronous');
  // Rewind is the mirror of Next: the whole chain runs backwards as one unit,
  // so Previous asks the chain before it leaves it.
  assert.match(app,/if\s*\(manualJobsActive\(\)\)\s*return;\s*if\s*\(continueChain\(-1\)\)\s*return;\s*const prev\s*=\s*adjacentPreviewStep\(-1\);/,'Previous rewinds the rest of the chain before stepping out of it');
  assert.match(app,/if\s*\(!PLAYER_STATE\.playing\)\s*\{\s*if\s*\(CURSOR_STATE\.t\s*>=\s*0\.999\)\s*continueChain\(1\);\s*else if\s*\(CURSOR_STATE\.t\s*<=\s*0\.001\)\s*continueChain\(-1\);\s*\}/,'a finished manual unit hands the chain on in whichever direction it was running');
  // Animation off: the members read as sub-steps - one press, one member, in both
  // directions - and the displayed step never changes.
  assert.match(app,/if\s*\(!PLAYER_STATE\.animOn\)\s*\{\s*go\(next,\s*forward\s*\?\s*1\s*:\s*0,\s*\{\s*fit:\s*keyed\s*\}\);\s*return true;\s*\}/,'with animation off a chain advances exactly one member per press');
  assert.match(app,/stepHasResolvedFaceHighlights\(step,\s*MODEL_STATE\.BUILD\)\)\s*\{\s*setProgress\(0\);\s*const prev\s*=\s*adjacentPreviewStep\(-1\);/,'Builder can rewind from the completed last zero-motion face-highlight step');
  // auto-FIT, not auto-fill. A track nothing lands in used to stand there holding width: the unconfigured
  // Configure page is ONE tile, and it sat in a third of the page with two empty thirds beside it
  // Collapsing the empty tracks spans one tile across the row and splits two
  // half and half; three fill every track, so a stage grid is untouched. The minimum is the same either
  // way - min(340px,100%) is what keeps a phone at one column with no horizontal overflow.
  assert.match(styles,/#buildTiles\{[^}]*grid-template-columns:repeat\(auto-fit,minmax\(min\([^,]+,100%\),1fr\)\);/,'tile rows collapse the tracks nothing lands in, and keep the mobile-safe one-column minimum without horizontal overflow');   // the values: builder/ui-primitives.computed.test.ts
  assert.doesNotMatch(source,/promoted project manifest/,'builder-facing BOM copy must not expose pipeline terminology');
  assert.match(source,/No linked files for this build\./,'files section has an explicit empty state');
  assert.match(source,/stepAffectsVariant\(at\(sequence\.steps,\s*j\),\s*vi\)/,'static face-highlight steps remain playable Builder stages and obey build-option gates');
  assert.match(source,/const steps\s*=\s*displayedStepIndexes\(sequence\.steps,\s*members\);/,'a stage run counts step chains, so the reader is shown one step per chain');
  assert.match(app,/filter\(i\s*=>\s*stepAffectsBuildVariants\(at\(sequence\.steps,\s*i\),\s*\[vi\]\)\)/,'Builder stage playback retains applicable static stage-review steps through the shared configured-build filter');
  assert.match(source,/hasConfig\s*&&\s*\(!CONFIGURATION_STATE\.configured\s*\|\|\s*!hasResolvedBuild\(\)\)/,'stage tiles wait for the configured build instead of rendering the merged project superset');
  assert.match(source,/getThumbs\(\(\)\s*=>\s*\{\s*if\s*\(SURFACES_STATE\.builderOn\s*&&\s*!SURFACES_STATE\.builderPreview\s*&&\s*!SURFACES_STATE\.configOn\)\s*buildBuildTiles\(\);\s*\}\)/,'stage tiles refresh after incremental covers finish without blocking the initial surface');
  assert.doesNotMatch(app,/ST\._thumbCache\.key=null;/,'unchanged configurations retain their rendered stage-cover cache');
  assert.match(app,/if\s*\(SURFACES_STATE\.configOn\)\s*\{\s*applyConsumerState\(CURSOR_STATE\.cur,\s*CURSOR_STATE\.t\);\s*return;/,'configuration changes avoid Builder navigation and camera work until the configured surface requests its fit');
  assert.match(source,/runs\.push\(\{\s*id:\s*String\(s\.stageId\s*\|\|\s*g\),\s*g,/,'Builder routes stage previews by the stable authored stage id');
  assert.match(source,/runs\.find\(run\s*=>\s*run\.id\s*===\s*token\)/,'refresh resolves a stage id before accepting legacy numeric stage links');
  assert.match(source,/histPush\('preview',\s*\{\s*stage:\s*run\.id\s*\}\)/,'stage tiles write the stable stage id into the preview route');
  // END OF A STAGE: the island pops the NEXT stage's own picker tile inside itself, with the choice to go
  // on or stay. It is a BLOCK of the island, built by the picker's own tile
  // builder - not a second tile implementation, not a bar sprouting controls, and not a second page: the
  // stage picker stays exactly where it is.
  assert.match(source,/function nextStageTile\(\): \{\s*tile:\s*HTMLElement;\s*name:\s*string;\s*number:\s*number\s*\} \| null \{/,'the island can ask for the next stage as a tile, with the number the picker gave it');
  // The picker's journey marks the FURTHEST phase with progress: any progress in an assembly stage marks Assemble,
  // even while some of the Prepare stages are not done yet.
  assert.match(source,/if\s*\(built\.isDone\s*\|\|\s*\(node\s*&&\s*typeof node\.r\s*===\s*'number'\s*&&\s*node\.r\s*>=\s*0\)\)\s*progressPhase\s*=\s*stagePhase\(g\);/,'a stage with any progress carries its phase forward');
  assert.match(source,/activePhase\s*=\s*allDone\s*\?\s*\(projectSurfacePhase\('builder\.verify'\)\s*\|\|\s*projectSurfacePhase\('builder\.stage-tiles'\)\)\s*:\s*\(progressPhase\s*\|\|\s*firstOpenPhase\s*\|\|\s*projectSurfacePhase\('builder\.stage-tiles'\)\);/,'the furthest phase with progress wins over the first open phase');
  // A deep-link reload never visited the picker, so the thumbnail cache is empty and the next-stage tile came
  // up blank. The island captures the ONE missing cover synchronously, restoring the
  // reader's camera pose; the picker's incremental capture is still never started from the island.
  assert.match(source,/if\s*\(!thumbs\[run\.g\]\)\s*\{\s*const th\s*=\s*getStageThumb\(run\.g\);\s*if\s*\(th\)\s*thumbs\[run\.g\]\s*=\s*th;\s*\}/,'the island fills the one missing cover itself');
  assert.doesNotMatch(source.slice(source.indexOf('function nextStageTile('),source.indexOf('function buildBuildTiles(')),/getThumbs\(/,'the incremental picker capture is not started from the island');
  assert.match(app,/getStageThumb:\s*ensureConsumerStageThumb,/,'the Builder wires the single-stage capture');
  const consumerThumbs=readFileSync(new URL('../core/consumer-thumbs.ts',import.meta.url),'utf8');
  assert.match(consumerThumbs,/export function ensureConsumerStageThumb\(g:\s*string\):\s*string\s*\{/,'the single-stage capture exists');
  assert.match(consumerThumbs,/const session\s*=\s*beginCapture\(\);\s*try\s*\{\s*const job\s*=\s*stageJobs\(session\.vi\)\.find\(item\s*=>\s*item\.g\s*===\s*g\);\s*if\s*\(job\)\s*cache\.thumbs\[g\]\s*=\s*captureJob\(session,\s*job\);/,'begin, capture, end run inside one task');
  assert.match(consumerThumbs,/camera\.position\.copy\(pos\);\s*camera\.quaternion\.copy\(quat\);\s*camera\.up\.copy\(up\);/,'the camera pose the reader had is put back, not re-fitted');
  assert.match(consumerThumbs,/if\s*\(cache\.running\)\s*return '';/,'a running picker capture is never nested');
  assert.match(source,/const built\s*=\s*stageTileEl\(run,\s*\{\s*thumbs,\s*progress:\s*pr,\s*index:\s*gi,\s*reachable\s*\}\);/,'the picker page builds its tiles through the same builder');
  // END OF A STAGE, the block is a DRAWER: the thumbnail flies in with the same drawer animation the
  // configurator uses to hide and reveal more thumbs. It opens and closes through the Configure form's own primitive (core/primitives.ts
  // setDrawerOpen, the one setRowOpen drives the conditional option rows with) at that form's 340 ms.
  // No display toggle, no second animation; the island's box does not change because the drawer opens
  // inside .island-body's scroller like the block always did.
  assert.match(shell,/<div class="pvnext island-mod pvcollapsed" id="pvNext"><\/div>/,'the block ships collapsed - the drawer\'s resting state, not display:none - and in the rhythm');
  assert.doesNotMatch(styles,/\.pvnext\{ display:none/,'nothing hides the block with display');
  assert.doesNotMatch(styles,/\.pvnext\.on\{/,'the .on display toggle is gone');
  // Block layout, not a flex column: the primitive measures scrollHeight at height 0, and a flex column shrinks
  // the overflow-hidden tile to nothing there (its automatic minimum is 0) - the drawer then opened to the
  // kicker's 62px and snapped to the tile. Block children keep their natural height under a 0-height parent.
  assert.match(styles,/#pvIsland :is\(\.pvnext,\.island-drawer\)\{ display:block; flex:0 0 auto; transition:[^}]+; \}/,'the next-stage drawer and the playback panel spell a transition, on block layout');
  assert.doesNotMatch(styles,/:is\(\.pvnext,\.island-drawer\)\{[^}]*flex-direction/,'the drawer is not a flex column - a flex column measures the tile as nothing at height 0');
  assert.match(styles,/\.cfg-selector \.cs\{[^}]*?transition:[^}]+; \}/,'and the Configure option row spells one');
  // That they are the SAME transition (height, margin-bottom, opacity, same curves and durations) is pinned as
  // computed style on both, in builder/ui-primitives.computed.test.ts (THE DRAWERS).
  assert.match(styles,/#pvIsland :is\(\.pvnext,\.island-drawer\)\.pvnoanim\{ transition:none; \}/,'the instant frames suppress the transition the way .cs.cnoanim does');
  assert.match(app,/import \{ setDrawerOpen \} from '\.\.\/core\/primitives\.js';/,'the Builder imports the shared drawer primitive rather than writing one');
  const configUi=readFileSync(new URL('../core/config-ui.ts',import.meta.url),'utf8');
  assert.match(configUi,/function setRowOpen\(cell:\s*HTMLElement,\s*open:\s*boolean,\s*animate:\s*boolean,\s*marginBottom:\s*string\)\s*\{[\s\S]*?setDrawerOpen\(cell,\s*open,\s*\{\s*animate,\s*collapsedClass:\s*'ccollapsed',\s*noanimClass:\s*'cnoanim',\s*marginBottom,\s*duration:\s*340\s*\}\);/,'the Configure rows drive setDrawerOpen at 340 ms - the primitive and timing the block reuses');
  assert.match(app,/const STAGE_END_DRAWER_MS\s*=\s*340;/,'the drawer runs at the Configure form\'s 340 ms');
  assert.match(app,/function setStageEndDrawer\(host: HTMLElement, open: boolean, animate: boolean\): void \{\s*setDrawerOpen\(host,\s*open,\s*\{\s*animate,\s*collapsedClass:\s*'pvcollapsed',\s*noanimClass:\s*'pvnoanim',\s*duration:\s*STAGE_END_DRAWER_MS\s*\}\);\s*\}/,'one call site opens and closes the block through the primitive');
  assert.match(app,/host\.replaceChildren\(kicker, next\.tile\);\s*setStageEndDrawer\(host, true, stageEndDrawerAnimate\(\)\);/,'the block is filled and then opened as a drawer');
  assert.match(app,/setStageEndDrawer\(host, false, animate\);/,'a step back or leaving the stage closes it through the same primitive in reverse');
  assert.match(app,/function stageEndDrawerAnimate\(\): boolean \{\s*return !!PLAYER_STATE\.animOn && !stageEndReducedMotion\(\);\s*\}/,'the Animate toggle off and the OS reduced-motion preference paint the block outright');
  const stageEndBlock=app.slice(app.indexOf('const STAGE_END_DRAWER_MS'),app.indexOf('function syncTransportEnd('));
  assert.ok(stageEndBlock.includes('function clearStageEndBlock(')&&stageEndBlock.includes('function syncStageEndBlock('),'the stage-end block slice holds both the open and the close');
  assert.doesNotMatch(stageEndBlock,/classList\.(add|remove|toggle)\('on'/,'no display toggle remains on the block (the tracker\'s own .on is not this block)');
  assert.doesNotMatch(stageEndBlock,/@keyframes|\.animate\(|requestAnimationFrame|style\.(height|opacity|transition)/,'nothing in the stage-end block animates on its own - the primitive does all of it');
  assert.doesNotMatch(shell,/stageCompleteActions|replayStage/,'no end-of-stage buttons are hand-rolled into the shell');
  assert.match(app,/e\.key\s*===\s*'ArrowRight'\)\s*\{\s*e\.preventDefault\(\);\s*runBuilderShortcut\('builder\.step\.next',\s*'next'\);\s*\}/,'the forward shortcut only ever steps, it never crosses into another stage');
  assert.match(app,/e\.key\.toLowerCase\(\)\s*===\s*'a'\)\s*\{\s*runBuilderShortcut\('builder\.play\.all-toggle',\s*'playAll'\);\s*\}/,'the play-all shortcut always toggles play-all');
  assert.match(app,/if\s*\(ended\s*&&\s*PLAYER_STATE\.playAll\s*&&\s*PLAYER_STATE\.repeatAll\)[\s\S]*transitionIntoStep\(first,\s*\(\)\s*=>\s*beginPlay\(1\),\s*true\)/,'Repeat loops the configured stage without crossing into the next stage');
  assert.doesNotMatch(styles,/stage-complete/,'no stage-complete styling remains');
  assert.match(styles,/:is\(\.play,#pvIsland\) button:not\(\.danger\):active, :is\(\.play,#pvIsland\) button:not\(\.danger\)\.shortcut-pressed\{/,'mouse and keyboard presses share one restrained playback-control state, in the island as in the editor bar');
  assert.doesNotMatch(app,/schedulePreviewExitPulse|pulsePreviewExit/,'Builder no longer substitutes a delayed Exit pulse for stage completion controls');
  assert.match(source,/if\s*\(CONFIGURATION_STATE\.configured\)\s*return null;\s*restoreGuideProgress\(\);/,'an established build does not advertise stale partial guide answers');
  assert.match(source,/if\s*\(CONFIGURATION_STATE\.configured\)\s*resetGuideProgress\(\);\s*enterSurface\('guide'/,'reopening guided setup for an established build starts from the first question');
});

test('the sheet says only what a file can do', () => {
  // ── THE SHEET SAYS ONLY WHAT A FILE CAN DO ──────────────────────────────────────────────────────
  // The clone inherits the surface's copy word for word, which is the point - but a list that "updates
  // automatically" cannot update itself in a folder, and the retry panels are a live control with nothing
  // to retry (the 404 and its Retry button had leaked into the static build sheet).
  // THE ANTI-DRIFT MECHANISM IS THIS PIN: every rewording names the exact live sentence, and the sentence
  // has to still exist on the surface. Change the copy there and this fails until the sheet's version is
  // changed with it - which is the whole reason the map holds both halves instead of only the replacement.
  const REWORDED=[...source.matchAll(/^\s*\['([^']+)',\n?\s*'[^']+'\]/gm)].map(m=>at(m,1));
  assert.ok(REWORDED.length>=2, 'the sheet rewords the sentences that stop being true in a folder');
  for(const live of REWORDED){
    assert.ok(shell.includes(live)||source.includes('\''+live+'\''),
      'the surface still says "'+live.slice(0,48)+'..." - if it changed, the sheet\'s version has to change too');
  }
  assert.match(source,/root\.querySelectorAll\('\.action-details'\)\.forEach\(panel\s*=>\s*panel\.remove\(\)\);/,'and the retry panel never travels');
  assert.match(source,/markMissingFileRows\(root, failedUrls\);/,'what does travel is which files are missing from the folders beside the sheet');
});

test('the supplied belt row opens onto the belt in the coil it is bought in', async () => {
  // A belt is bought by the metre and has no CAD body, so its row is shown by the project's procedural XY belt in its
  // 'start' state: the leading end out and the rest of the same fixed length resting in a coil.
  const details=readFileSync(new URL('./bom-details.ts',import.meta.url),'utf8');
  const preview=readFileSync(new URL('./bom-preview.ts',import.meta.url),'utf8');
  const belt=readFileSync(new URL('../core/belt-driver/xy_belt_model.ts',import.meta.url),'utf8');
  assert.match(details,/rule\.quantityFrom\s*===\s*'beltLength'/,'the row is the supply rule that measures belt length');
  assert.match(details,/if\s*\(beltRows\.has\(String\(row\.name\s*\|\|\s*''\)\)\)\s*\{\s*const key\s*=\s*beltPreviewKey\(\);\s*return key\s*\?\s*\[key\]\s*:\s*\[\];\s*\}/,'and is named by the smart object that can show itself');
  assert.match(belt,/this\.api\.poseFor\(selection\.family,\s*selection\.variantKey,\s*'start',\s*'start',\s*0\)/,'the belt shows its start state');
  assert.match(preview,/disposeOwned\(s\.materials,\s*s\.geometries,\s*s\.instanced\);/,'and the drawer disposes the coil it was handed');
  assert.match(preview,/instanced\.forEach\(mesh\s*=>\s*\{\s*mesh\.dispose\(\);\s*\}\);/,'its instanced teeth included, whose instance buffer only the mesh releases');
});
