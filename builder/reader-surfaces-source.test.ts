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
const primitives=readFileSync(new URL('../core/primitives.ts',import.meta.url),'utf8');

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

test('the styles of the tracker, the stage tiles and the end of a stage', () => {
  // REWRITTEN when the fall was replaced: a forward arrival is painted in place with its rows
  // marked, and only the glide of the rows already listed is animation. A jump, a rewind or a static frame
  // paints plainly, and the last arrival's tint does not follow the reader there.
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
  // THE ARRIVAL IS MARKED, NOT MOVED: the rows a step lands wear a tint that fades, which outlives a repaint by
  // resuming where it was, and the rows already listed glide from where they were to where the arrivals put them.
  assert.match(styles,/#pvIsland \.pvtrack-row\.pvtrack-landed\{ animation:pvtrack-landed 1\.6s cubic-bezier\(\.2,\.7,\.2,1\) both; animation-duration:1\.6s !important; \}/,'a landed row wears the fading tint');   // the values: builder/ui-primitives.computed.test.ts
  assert.match(styles,/@keyframes pvtrack-landed\{ from\{ background-color:rgba\(var\(--accent-rgb\),\.2\); box-shadow:0 0 0 4px rgba\(var\(--accent-rgb\),\.2\); \}/,'the tint is the accent, reaching 4px past the row without moving anything');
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
  // THE PAGE OWNS ONE JOURNEY STEP AGAIN. It used to claim Download AND Prepare - and prefer Prepare - so
  // one page, visited once before any stage, stood in for the checks that precede each of them. The eyebrow
  // is the phase now rather than a literal naming two, and it comes from builder.download alone; both the
  // enter path and the load-settled path have to agree, or the kicker changes under the reader when the
  // deliverables finish loading.
  assert.match(styles,/\.guidetile \.body::before\{ background-image:url\("data:image\/svg\+xml,[^}]*rx='1\.5'[^}]*rx='2'/,'Guided setup uses discrete rounded SVG bars instead of gradient smears');
  assert.match(styles,/\.cfgtile \.body::before\{ background-image:url\("data:image\/svg\+xml,[^}]*x='11' y='0' width='6' height='9' rx='2'/,'Configure uses the concept slider-bar SVG geometry');
  assert.match(styles,/\.delivtile \.body::before\{ background-image:url\("data:image\/svg\+xml,[^}]*stroke-linejoin='round'/,'Download uses a crisp rounded SVG arrow geometry');
  assert.match(styles,/\.stagetile:is\(\.ready,\.projtile:not\(\.locked\)\)::before\{[^}]*mask-composite:exclude;/,'the actionable tile carries the gradient rim');
  assert.doesNotMatch(styles,/\.linkonly\b/,'link-only project cards share the same layout, rim, cursor and hover treatment as every other project card');
  assert.doesNotMatch(styles,/#projTiles|#projPanel|body\.projects/,'no project selection page is styled: the home page lists the projects');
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
  // auto-FIT, not auto-fill. A track nothing lands in used to stand there holding width: the unconfigured
  // Configure page is ONE tile, and it sat in a third of the page with two empty thirds beside it
  // Collapsing the empty tracks spans one tile across the row and splits two
  // half and half; three fill every track, so a stage grid is untouched. The minimum is the same either
  // way - min(340px,100%) is what keeps a phone at one column with no horizontal overflow.
  assert.match(styles,/#buildTiles\{[^}]*grid-template-columns:repeat\(auto-fit,minmax\(min\([^,]+,100%\),1fr\)\);/,'tile rows collapse the tracks nothing lands in, and keep the mobile-safe one-column minimum without horizontal overflow');   // the values: builder/ui-primitives.computed.test.ts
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
  assert.doesNotMatch(shell,/stageCompleteActions|replayStage/,'no end-of-stage buttons are hand-rolled into the shell');
  assert.doesNotMatch(styles,/stage-complete/,'no stage-complete styling remains');
  assert.match(styles,/:is\(\.play,#pvIsland\) button:not\(\.danger\):active, :is\(\.play,#pvIsland\) button:not\(\.danger\)\.shortcut-pressed\{/,'mouse and keyboard presses share one restrained playback-control state, in the island as in the editor bar');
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
  // A belt is bought by the metre and has no CAD body, so its row is shown by the smart object's preview.
  const details=readFileSync(new URL('./bom-details.ts',import.meta.url),'utf8');
  const preview=readFileSync(new URL('./bom-preview.ts',import.meta.url),'utf8');
  assert.match(details,/rule\.quantityFrom\s*===\s*'beltLength'/,'the row is the supply rule that measures belt length');
  assert.match(details,/if\s*\(beltRows\.has\(String\(row\.name\s*\|\|\s*''\)\)\)\s*\{\s*const key\s*=\s*beltPreviewKey\(\);\s*return key\s*\?\s*\[key\]\s*:\s*\[\];\s*\}/,'and is named by the smart object that can show itself');
  assert.match(preview,/disposeOwned\(s\.materials,\s*s\.geometries,\s*s\.instanced\);/,'and the drawer disposes the coil it was handed');
  assert.match(preview,/instanced\.forEach\(mesh\s*=>\s*\{\s*mesh\.dispose\(\);\s*\}\);/,'its instanced teeth included, whose instance buffer only the mesh releases');
});
