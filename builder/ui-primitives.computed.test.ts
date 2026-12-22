// THE VISUAL SPEC, AS COMPUTED STYLE.
//
// Every pin in this file used to be a regular expression over the text of a stylesheet: a pixel, a
// colour, a radius or a font read straight out of core/studio.css (or chrome.css, types.css,
// tokens.css, showroom.css, edge-fade.css). A pin like that fails on any edit to the text, including
// one that renders identically, and passes on an edit that changes what the reader sees through a
// rule the regular expression never looked at. So a restyle was either reverted or half-applied.
//
// Here the same intents are stated against what the browser actually resolves. One headless Chromium
// loads the REAL stylesheets in builder.html's order, mounts the
// REAL neutral Builder shell (builder/shell.ts builderShellHTML) or the smallest markup that reproduces the
// ancestry a selector needs, and reads getComputedStyle. Each row keeps the message of the assert it
// replaced, and the comment above a group keeps the reason that assert carried.
//
// THE TABLE IS THE SPEC. A deliberate design change is an edit to a row's expected value, in the same
// change as the stylesheet. A row that fails without one is a regression, whatever the CSS text says.
//
// The structural invariants - no rule naming a pair of header ids, the cluster never absolutely
// positioned, the drawer not a flex column, which rule names which selector - stay in the source tests
// they always lived in, because they name no visual value.
// Run from the repo root:  node builder/ui-primitives.computed.test.ts
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { chromium } from 'playwright';
import type { Browser, BrowserContext, CDPSession, Page } from 'playwright';
import { builderShellHTML } from './shell.js';
import { NEUTRAL_THEME } from '../core/theme.js';
import { CLOSE_MARK_HTML, journeyHTML, tileCaptionHTML } from '../core/primitives.js';
import { solveIslandFrame } from '../core/island-frame.js';
import type { DeviceCategory } from '../core/island-frame.js';

// ── the documents ───────────────────────────────────────────────────────────────────────────────
// builder.html's <link> order.
const BUILDER_SHEETS = ['assets/monolith-ui-contracts.css', 'assets/monolith-ui-primitives.css', 'core/tokens.css',
  'core/types.css', 'core/showroom.css', 'core/chrome.css', 'core/studio.css', 'core/edge-fade.css'];
const ROOT = new URL('../', import.meta.url);
const documentHTML = (sheets: readonly string[]): string => '<!doctype html><html lang="en" class="dev-pointer"><head><meta charset="utf-8">'
  + sheets.map(path => '<style>' + readFileSync(new URL(path, ROOT), 'utf8') + '</style>').join('')
  + '</head><body class="m-ui-root"></body></html>';

// ── the expected values, as getComputedStyle spells them ────────────────────────────────────────
// core/tokens.css resolved. The token rows below pin the tokens themselves; these are what an element
// painted with one of them reports.
const C = {
  line: 'rgba(255, 255, 255, 0.08)', lineStrong: 'rgba(255, 255, 255, 0.16)', txt: 'rgba(255, 255, 255, 0.87)', muted: 'rgba(255, 255, 255, 0.58)',
  low: 'rgba(255, 255, 255, 0.46)', accent: 'rgb(250, 250, 250)', link: 'rgb(250, 250, 250)',
  primary: 'rgb(217, 217, 217)', primaryHi: 'rgb(235, 235, 235)', onPrimary: 'rgb(21, 21, 21)', wash: 'rgba(250, 250, 250, 0.16)',
  code: 'rgb(28, 28, 28)', panel: 'rgb(27, 27, 27)', panel2: 'rgb(32, 32, 32)', bad: 'rgb(239, 83, 80)',
  badPress: 'rgba(239, 83, 80, 0.16)', white: 'rgb(255, 255, 255)', clear: 'rgba(0, 0, 0, 0)', canvas: 'rgb(21, 21, 21)',
} as const;
// The Builder's quiet ink: a field label over a tray and an unchosen pill in it (core/tokens.css --field-label-ink, --tray-ink).
const QUIET = 'rgba(255, 255, 255, 0.62)';
// The Builder's --mono reads the one UI family (core/tokens.css, body.builderdeploy); tabular figures keep the fixed width.
const UI_FAMILY = 'Inter, system-ui, "Segoe UI", "Helvetica Neue", Arial, sans-serif';
const BUILDER_MONO = UI_FAMILY;
// A hairline, as the four longhands of one side report it.
const hairline = (side: 'top' | 'right' | 'bottom' | 'left', color: string = C.line): Record<string, string> =>
  ({ ['border-' + side + '-width']: '1px', ['border-' + side + '-style']: 'solid', ['border-' + side + '-color']: color });
const noBorder = { 'border-top-width': '0px', 'border-right-width': '0px', 'border-bottom-width': '0px', 'border-left-width': '0px' };
// N equal tracks: the auto-fit grids are pinned by how many columns they make, not by the width they
// happen to divide, so a scrollbar or a padding elsewhere does not move these rows. A track auto-fit
// collapses because nothing lands in it reports as 0px after the used ones.
const equalTracks = (n: number): RegExp => new RegExp('^([\\d.]+px)' + '( \\1)'.repeat(n - 1) + '( 0px)*$');

// ── fixtures: the real shell, and the markup the app fills into it ──────────────────────────────
const SHELL = builderShellHTML(NEUTRAL_THEME);
interface TileOptions { cls?: string; coverCls?: string; coverStyle?: string; coverInner?: string; ix?: string | number; name?: string; chip?: string | number; meta?: string; facts?: string | null; pv?: string; attrs?: string }
// core/primitives.ts tileEl, as a string: it builds with document.createElement, so it cannot run here.
// The caption is the real tileCaptionHTML.
function tileHTML(o: TileOptions): string {
  return '<div class="btile' + (o.cls ? ' ' + o.cls : '') + '"' + (o.attrs ? ' ' + o.attrs : '') + '>'
    + '<div class="cover' + (o.coverCls ? ' ' + o.coverCls : '') + '"' + (o.coverStyle ? ' style="' + o.coverStyle + '"' : '') + '>' + (o.coverInner || '') + '</div>'
    + '<div class="body">' + tileCaptionHTML(o) + '<div class="meta">' + (o.meta || '') + '</div>'
    + (o.facts != null ? '<div class="facts">' + o.facts + '</div>' : '') + '<div class="pv">' + (o.pv || '') + '</div></div></div>';
}
const RAIL = '<span class="stage-thumb"></span><span class="bar"></span>';
const stageTile = (state: string, ix = 1): string => tileHTML({ cls: 'stagetile' + (state ? ' ' + state : ''), coverCls: 'stagecover',
  coverStyle: '--stage-progress:50%;--stage-segment:25.0000%', coverInner: RAIL, ix, name: 'Frame', chip: '4 step', meta: 'Square the frame', facts: '', pv: 'Play', attrs: 'tabindex="0"' });
const entryTile = (cls: string): string => tileHTML({ cls, coverCls: 'cfgcover', name: 'Configure', meta: 'Pick your build', pv: 'Edit' });
const STAGE_TILES = stageTile('done', 1) + stageTile('inprogress', 2) + stageTile('ready', 3) + stageTile('seqlocked', 4) + stageTile('', 5);
const BUILD_TILES = '<div class="buildentry">' + entryTile('cfgtile') + entryTile('delivtile') + '</div>' + STAGE_TILES;
const CRUMBS = '<a class="clink" data-ci="0">Projects</a><span class="csep">&gt;</span><a class="clink" data-ci="1">Example</a><span class="csep">&gt;</span><span class="ccur">Guided setup</span>';
const stripVars = (cells: number, width: number, vars: string): string => strip(cells, width).replace('<div class="build-choice-strip">', '<div class="build-choice-strip" style="' + vars + '">');
const strip = (cells: number, width: number): string => '<div style="width:' + width + 'px"><div class="build-choice-strip">'
  + Array.from({ length: cells }, (_, i) => '<span class="build-choice-cell" data-axis="a' + i + '"><b>Axis ' + i + '</b><span>Value</span></span>').join('')
  + '</div></div>';
// builder/reader-stages.ts partSection, as a string: the part's button, then its body of choices and tiles. The head and
// strip are what core/primitives.ts partSectionEl builds, which the part-section test at the end of this file checks.
const PART_HEAD_AND_STRIP = '<button type="button" class="build-part-head" aria-expanded="true" aria-controls="build-part-1"><span class="build-part-name">Frame</span></button>'
  + '<div class="build-part-body" id="build-part-1"><div class="build-choice-strip" role="group" aria-label="Frame options"><span class="build-choice-cell" data-axis="a"><b>Axis</b><span>Value</span></span></div>';
const PART_SECTION = PART_HEAD_AND_STRIP + stageTile('ready', 1) + '<p class="build-part-note">No assembly guide yet.</p></div>';
// builder/app-highlight.ts installsRowEl and builder/app-tracker.ts trackerRowEl, as strings.
const LEGEND = '<div class="pvInstalls-row named" data-unit="0"><span class="pvInstalls-dot" aria-hidden="true"></span><span class="pvtrack-n">2x</span><span class="pvtrack-nm pvPart">M3x8 screw</span></div>'
  + '<div class="pvInstalls-row" data-unit="1"><span class="pvInstalls-dot" aria-hidden="true"></span><span class="pvtrack-n">1x</span><span class="pvtrack-nm pvPart">Belt clamp</span></div>';
const LEGEND_CART = '<div class="pvInstalls-row pvtrack-cart named" data-unit="0"><span class="pvInstalls-dot" aria-hidden="true"></span><span class="pvtrack-n">1x</span><span class="pvtrack-nm pvPart" role="button" tabindex="0">Idler stack</span></div>';
const TRACK = '<li class="pvtrack-row" data-part="a"><span class="pvtrack-n">4x</span><span class="pvtrack-nm">M3x8 screw<span class="pvtrack-link"></span><span class="pvtrack-cat">Kit</span></span></li>'
  + '<li class="pvtrack-row" data-part="b"><span class="pvtrack-n">1x</span><span class="pvtrack-nm">Belt clamp</span></li>'
  + '<li class="pvtrack-row pvtrack-landed" data-part="c"><span class="pvtrack-n">1x</span><span class="pvtrack-nm">Idler</span></li>'
  + '<li class="pvtrack-row pvtrack-glide" data-part="d"><span class="pvtrack-n">1x</span><span class="pvtrack-nm">Pulley</span></li>';
// builder/reader-deliverables.ts buildBomTable and builder/bom-details.ts bomDrawerHtml, as strings: a category with a
// shut part, an open part and its drawer, a plain part, and a printed part carrying its file links.
const BOM_G = '<details class="bomcat" open><summary><span class="bcname">Hardware</span><span class="bccount">22 distinct items - 184 parts</span></summary><table class="bom"><tbody>'
  + '<tr class="bomrow" id="bomShut"><td class="qty">2x</td><td><button type="button" class="bomtoggle" aria-expanded="false">GT2 20T pulley</button></td><td class="filescell"></td></tr>'
  + '<tr class="bomrow is-open" id="bomOpen"><td class="qty">12x</td><td><button type="button" class="bomtoggle" aria-expanded="true">M3x8 BHCS</button></td><td class="filescell"></td></tr>'
  + '<tr class="bomdrawer" id="bomDrawer"><td colspan="3"><div class="bomdrawer-in" role="region"><div class="bomdrawer-id"><div class="bomdrawer-preview"><canvas class="bomdrawer-canvas"></canvas></div>'
  + '<div class="bomdrawer-text"><p class="bomdrawer-desc delivnote">M3 x 8 mm button head screw</p></div></div><div class="bomdrawer-src"><section class="bomdrawer-sec"><h4 class="t-section--sm">Buy this part</h4><ul class="bomdrawer-links"><li id="bomLink"><a href="#z">Example Shop</a><span class="bomdrawer-meta">US · 100 pcs</span></li></ul></section></div></div></td></tr>'
  + '<tr id="bomPlain"><td class="qty">24x</td><td>M3 T-nut</td><td class="filescell"></td></tr>'
  + '<tr id="bomFiles"><td class="qty">1x</td><td>Belt clamp</td><td class="filescell"><a href="#x">STL</a> <a href="#y">STEP</a></td></tr>'
  + '</tbody></table>'
  + '<details class="bomshop" open id="bomShop"><summary><span class="bomshop-name">Linear motion</span><span class="bccount">2 distinct items · 6 parts</span></summary>'
  + '<table class="bom"><tbody><tr><td class="qty">4x</td><td>Linear carriage</td><td class="filescell"></td></tr><tr><td class="qty">2x</td><td>Linear rail</td><td class="filescell"></td></tr></tbody></table></details>'
  + '<details class="bomshop" id="bomShopShut"><summary><span class="bomshop-name">Fasteners</span><span class="bccount">1 distinct item · 8 parts</span></summary>'
  + '<table class="bom"><tbody><tr><td class="qty">8x</td><td>M5 T-nut</td><td class="filescell"></td></tr></tbody></table></details></details>';
// assets/package/checklist.js, as the packaged sheet runs it: a tick cell leads each BOM row, the label around the
// hidden native box and the chrome mark that draws it. The second row is ticked.
const TICK_CELL = (checked: boolean): string => '<td class="bomtick"><label class="chrome-tick"><input type="checkbox" class="chrome-choice-native"'
  + (checked ? ' checked' : '') + '><span class="chrome-choice-mark" aria-hidden="true"></span></label></td>';
const BOM_TICKS = '<details class="bomcat" open><summary><span class="bcname">Hardware</span><span class="bccount">2 distinct items - 12 parts</span></summary><table class="bom"><tbody>'
  + '<tr class="bomrow" id="tickRow">' + TICK_CELL(false) + '<td class="qty">8x</td><td><span class="bomname">Printed NP spacer</span></td><td class="filescell"><a href="#x">STL</a></td></tr>'
  + '<tr class="bomrow" id="tickDone">' + TICK_CELL(true) + '<td class="qty">4x</td><td><span class="bomname">M5x8 BHCS</span></td><td class="filescell"></td></tr>'
  + '</tbody></table></details>';
// builder/about-surface.ts licenceGroupsHTML and versionRowsHTML, as strings.
const ABOUT_LICENCES = '<details class="bomcat" open><summary><span class="bcname">Builder</span><span class="bccount">2 projects</span></summary><table class="bom"><tbody>'
  + '<tr id="licRow"><td class="qty">GPL-3.0</td><td>Example Builder <span class="about-ver">1.4</span><div class="delivnote">The code</div></td><td class="filescell"><a href="#x">Source</a></td></tr>'
  + '<tr id="licRow2"><td class="qty">MIT</td><td>three.js<div class="delivnote">The renderer</div></td><td class="filescell"><a href="#y">Licence text</a></td></tr>'
  + '</tbody></table></details>';
const ABOUT_VERSIONS = '<div class="pkgrow" id="verRow">Builder<span>1.4.2</span></div><div class="pkgrow">Example assembly sequence<span>Revision 12</span></div>';
// builder/reader-deliverables.ts fileRowHtml, as a string: one linked file of the Files card.
const BOM_CAT = '<section class="delivsec"><details class="bomcat" open><summary><span class="bcname">Kit</span><span class="bccount">12</span></summary><table class="bom"><tbody><tr class="pkgmissing"><td>Frame</td><td class="filescell"><a href="#x">STEP</a></td></tr></tbody></table></details></section>';
// The Configure form's own markup (core/config-ui.ts): a field label, a row, and the fused well a
// stepper and a choice field share.
const CFG_FORM = '<div class="cfg-selector"><div class="cs"><div class="csl">Material</div>'
  + '<div class="seg fused"><span class="segthumb"></span><button class="stab on">Machined</button><button class="stab">Printed</button></div>'
  + '<div class="seg fused stepper"><button class="stab" id="stepDown">-</button><input class="stepin" value="300"><button class="stab" id="stepUp" disabled>+</button></div>'
  + '</div></div>';

// ── the table ───────────────────────────────────────────────────────────────────────────────────
// Resolve a design value in the target's own font and layout context, rather than pinning a
// system font's pixel metrics. The original computed value is captured before applying this reference.
interface CSSReference { css: string }
type Expect = Record<string, string | RegExp | CSSReference>;
interface Row {
  desc: string;                      // the replaced assert's message
  also?: readonly string[];          // the messages of the asserts this row folds in, kept verbatim
  viewport?: readonly [number, number];
  html?: string;                     // <html> class: the device mode the pre-paint block sets
  attrs?: Record<string, string>;    // <html> attributes the frame solver publishes
  vars?: Record<string, string>;     // custom properties on <html>, as the app publishes them
  body?: string;                     // <body> class
  fixture?: string;                  // body markup; the real Builder shell unless stated
  fill?: readonly (readonly [string, string])[];   // [host, html] appended, as the app renders into the shell
  mark?: readonly (readonly [string, string])[];   // [selector, class] added, as the app toggles state
  device?: Device;                   // a device row: its viewport, input class and screen, and the real frame sync
  insets?: Partial<Record<'top' | 'right' | 'bottom' | 'left', number>>;   // the safe-area insets the device reports, as env() reads them
  target: string;
  pseudo?: '::before' | '::after';
  state?: readonly ('hover' | 'focus' | 'focus-visible' | 'active')[];
  expect: Expect;
}
const BUILDER = 'm-ui-root builderdeploy booted';
const ASSEMBLE = BUILDER + ' preview';
const CONFIGURE = BUILDER + ' config';
const STAGES = BUILDER + ' builder';
const SIDEBAR = { 'data-island-placement': 'sidebar', 'data-corner-slot': 'island', 'data-device': 'desktop' };
const BOTTOMBAR = { 'data-island-placement': 'bottombar', 'data-corner-slot': 'header', 'data-device': 'desktop' };
// A phone keeps the COMPACT head (the spacious one, figure apart, is desktop and tablet only).
const PHONE = { 'data-island-placement': 'bottombar', 'data-corner-slot': 'header', 'data-device': 'mobile' };
const EDITOR = 'm-ui-root';
const STAGE_FILL = [['#buildTiles', BUILD_TILES], ['#buildTop .journey', journeyHTML('Assemble')]] as const;
// The shell with the next-stage block open, the way the drawer leaves it (core/primitives.ts setDrawerOpen).
const SHELL_NEXT_OPEN = SHELL.replace('<div class="pvnext island-mod pvcollapsed" id="pvNext"></div>', '<div class="pvnext island-mod" id="pvNext"></div>');
if (SHELL_NEXT_OPEN === SHELL) throw new Error('the Builder shell no longer ships the next-stage block collapsed under this markup');

const ROWS: Row[] = [
  // ── TOKENS (core/tokens.css :root) ─────────────────────────────────────────────────────────────
  { desc: 'stage and project thumbnails use the light showroom surface (bg2 one step deeper at the floor end only)',
    target: ':root', expect: { '--thumb-bg0': '#f2f2f2', '--thumb-bg1': '#e6e6e6', '--thumb-bg2': '#d2d2d2' } },
  // A colour channel shadows a role so a tint can say rgba(var(--accent-rgb),.16). A restyle that moves the
  // role and forgets its channel would leave every tint on the old hue, so each pair is pinned equal.
  { desc: 'the accent channel is the accent', fixture: '<i id="ch" style="color:rgb(var(--accent-rgb));background-color:var(--accent)"></i>',
    target: '#ch', expect: { color: C.accent, 'background-color': C.accent } },
  { desc: 'the primary channel is the primary', fixture: '<i id="ch" style="color:rgb(var(--primary-rgb));background-color:var(--primary)"></i>',
    target: '#ch', expect: { color: C.primary, 'background-color': C.primary } },
  { desc: 'the lighter primary channel is the lighter primary', fixture: '<i id="ch" style="color:rgb(var(--primary-hi-rgb));background-color:var(--primary-hi)"></i>',
    target: '#ch', expect: { color: C.primaryHi, 'background-color': C.primaryHi } },
  { desc: 'the panel channel is the panel', fixture: '<i id="ch" style="color:rgb(var(--panel-rgb));background-color:var(--panel)"></i>',
    target: '#ch', expect: { color: C.panel, 'background-color': C.panel } },
  { desc: 'the touch floor is the one control size', body: BUILDER, target: 'body', expect: { '--touch-target': '36px' } },

  { desc: 'the canvas channel is the canvas', fixture: '<i id="ch" style="color:rgb(var(--bg-rgb));background-color:var(--bg)"></i>',
    target: '#ch', expect: { color: C.canvas, 'background-color': C.canvas } },

  // ── THE HEADER: one module, two variants (builderPageTopHTML) ──────────────────────────────────
  // The box is one rule on `.builder-page-top`, which every Builder header wears because every one of
  // them comes out of builderPageTopHTML, so playback cannot be left out of it. Playback used to be a
  // hand-rolled 20px display:block at left:18px/top:16px against everyone else's 54px grid at
  // padding:14px 22px, a 4px/1px jump on entry. The y padding is derived, (54 - the control) / 2, and the
  // control is the 44px cluster tray on every device, so the content box holds the tallest control and
  // nothing centred in the band drops. No header has a rule under it.
  { desc: 'playback shares the one fixed header box with every other Builder surface',
    also: ['the header box - grid, height, insets, gap - is one rule on the class every Builder header wears'],
    body: ASSEMBLE, attrs: SIDEBAR, target: '#pvTop',
    expect: { '--builder-header-pad-x': '22px', height: '54px', 'min-height': '54px', 'box-sizing': 'border-box',
      'padding-top': '5px', 'padding-bottom': '5px', 'padding-left': '22px', 'padding-right': '34px', 'align-items': 'center',
      'column-gap': '12px', 'border-bottom-width': '0px' } },
  { desc: 'every Builder surface uses one fixed header box, including Guided Setup',
    body: STAGES, fill: STAGE_FILL, target: '#buildTop', vars: { '--sb-gutter': '0px' },
    expect: { height: '54px', 'padding-top': '5px', 'padding-left': '22px', 'padding-right': '22px', 'column-gap': '12px', 'border-bottom-width': '0px' } },
  { desc: 'touch keeps the same header box: its tallest control is the same 44px tray, so nothing is re-pointed',
    html: 'dev-touch', body: ASSEMBLE, attrs: SIDEBAR, target: '#pvTop',
    expect: { 'padding-top': '5px', 'padding-bottom': '5px', height: '54px' } },
  { desc: 'the two insets a Builder page uses are 22px and, under its own width rule, 16px',
    viewport: [700, 800], body: STAGES, fill: STAGE_FILL, target: '#buildTop',
    expect: { '--builder-header-pad-x': '16px', 'padding-left': '16px' } },
  { desc: 'the page pad narrows at 980px, for the page header and the page content together',
    viewport: [979, 800], body: STAGES, fill: STAGE_FILL, target: '#buildTop', expect: { 'padding-left': '16px' } },
  { desc: 'the page pad narrows at 980px, for the page header and the page content together (the content)',
    viewport: [979, 800], body: STAGES, fill: STAGE_FILL, target: '#buildTiles', expect: { 'padding-left': '16px', 'padding-right': '16px' } },
  { desc: 'and a page 980px wide keeps the 22px pad',
    viewport: [980, 800], body: STAGES, fill: STAGE_FILL, target: '#buildTop', expect: { 'padding-left': '22px' } },
  // THE PAGE HEADER SPANS THE SCREEN: not the page content's column. The lockup stands on the page pad from the left
  // edge and the controls on the floating header's right inset (the 16px dock inset and the 18px island pad on a
  // pointer) from the right edge. The header's own pad is the page pad on both sides, the scrollbar gutter handed back
  // on the right (out of the pad, and past it as a negative margin), so its grid stays symmetric about the screen's
  // centre, and the controls take the rest of the inset as their margin: the journey tests at the foot of this file
  // measure the centre the journey keeps.
  { desc: 'a page header spans the screen: no column margins, the lockup on the page pad from the left edge',
    viewport: [1440, 900], body: STAGES, fill: STAGE_FILL, target: '#buildTop', expect: { 'margin-left': '0px', 'margin-right': '0px', 'padding-left': '22px' } },
  { desc: 'a page header hands the scrollbar gutter back out of its right pad, so its grid stays centred on the screen',
    viewport: [1440, 900], body: STAGES, fill: STAGE_FILL, target: '#buildTop', vars: { '--sb-gutter': '10px' }, expect: { 'padding-right': '12px' } },
  { desc: 'a page header\'s controls stand on the floating header\'s right inset: 34px from the right edge, 12px inside the pad',
    viewport: [1440, 900], body: STAGES, fill: STAGE_FILL, target: '#buildTop > .island-corner', vars: { '--sb-gutter': '0px' }, expect: { 'margin-right': '12px' } },
  { desc: 'and a scrollbar gutter does not move them: the right pad pays it, not the controls\' margin',
    viewport: [1440, 900], body: STAGES, fill: STAGE_FILL, target: '#buildTop > .island-corner', vars: { '--sb-gutter': '10px' }, expect: { 'margin-right': '12px' } },
  { desc: 'a scrollbar wider than the page pad is handed back past the pad, as a negative right margin',
    viewport: [1440, 900], body: STAGES, fill: STAGE_FILL, target: '#buildTop', vars: { '--sb-gutter': '30px' }, expect: { 'padding-right': '0px', 'margin-right': '-8px' } },
  { desc: 'and does not move the controls, which it does not reach: they stay on the 34px inset',
    viewport: [1440, 900], body: STAGES, fill: STAGE_FILL, target: '#buildTop > .island-corner', vars: { '--sb-gutter': '30px' }, expect: { 'margin-right': '12px' } },
  { desc: 'a scrollbar wider than the controls\' 34px inset moves them to its edge, never under it',
    viewport: [1440, 900], body: STAGES, fill: STAGE_FILL, target: '#buildTop > .island-corner', vars: { '--sb-gutter': '40px' }, expect: { 'margin-right': '18px' } },
  { desc: 'a page header has no fill and no rule of its own: it is painted with the page ground',
    body: STAGES, fill: STAGE_FILL, target: '#buildTop',
    expect: { 'background-color': C.canvas, 'border-bottom-width': '0px' } },
  // REWRITTEN (in reader-surfaces-source): this rule used to name five of the six ids and #pvTop was the
  // one left out, so the two floating headers disagreed with each other about their content box. Stated
  // against the variant there is nobody to leave out - a header is transparent exactly when it is a .floatbar.
  { desc: 'the floating header does NOT reserve a gutter: its scrollbar is fully transparent, so reserving one only narrowed the header content box',
    also: ['VARIANT 1, transparent: it loses its fill and its rule when it floats over the 3D scene'],
    body: ASSEMBLE, attrs: SIDEBAR, target: '#pvTop',
    expect: { 'overflow-x': 'hidden', 'overflow-y': 'auto', 'scrollbar-gutter': 'auto', 'scrollbar-width': 'thin',
      'background-color': C.clear, 'border-bottom-color': C.clear } },
  // REWRITTEN: the #pvTop arm was left over from the hand-rolled playback header. Playback is a
  // .builder-page-top like every other surface now, and the editor's own #pvTop held a lockup written
  // straight into it rather than a .t-title, so the arm matched nothing.
  { desc: 'every Builder title lockup explicitly centers the title and BETA badge in the concept flex row',
    body: ASSEMBLE, attrs: SIDEBAR, target: '#pvTop .t-title', expect: { display: 'flex', 'align-items': 'center', 'column-gap': '8px' } },
  { desc: 'every Builder journey is anchored to the true screen center with the shared gap',
    body: STAGES, fill: STAGE_FILL, target: '#buildTop .journey', expect: { position: 'static', 'column-gap': '7px' } },
  { desc: 'the journey connectors are 8px at every width',
    viewport: [1440, 900], body: STAGES, fill: STAGE_FILL, target: '#buildTop .journey .jsep', expect: { width: '8px' } },
  // THE JOURNEY IS ON THE PAGES ONLY, whole or absent: every step keeps its label wherever it shows.
  { desc: 'a page journey keeps every label down to the narrowest page that shows it',
    viewport: [980, 800], body: STAGES, fill: STAGE_FILL, target: '#buildTop .journey .jstep:not(.active) .jlbl', expect: { display: 'block' } },
  { desc: 'a page narrower than 980px keeps its journey compact, the current step named and the others numbered',
    viewport: [979, 800], body: STAGES, fill: STAGE_FILL, target: '#buildTop .journey .jstep:not(.active) .jlbl', expect: { display: 'none' } },
  { desc: 'and in its place at the centre',
    viewport: [979, 800], body: STAGES, fill: STAGE_FILL, target: '#buildTop .journey', expect: { display: 'flex' } },
  { desc: 'a page narrower than 780px, where even the compact journey would meet the lockup, hides it rather than moving it',
    viewport: [779, 800], body: STAGES, fill: STAGE_FILL, target: '#buildTop .journey', expect: { display: 'none' } },
  { desc: 'the floating header over the scene carries the journey too, offset by half its inset difference onto the screen centre',
    viewport: [1600, 900], body: CONFIGURE, attrs: SIDEBAR, fill: [['#cfgTop .journey', journeyHTML('Configure')]], target: '#cfgTop .journey',
    expect: { display: 'flex', position: 'relative', left: '6px' } },
  { desc: 'beside a pointer sidebar it goes compact below 1312px, the current step named and the others numbered, rather than run into the island',
    viewport: [1311, 900], body: CONFIGURE, attrs: SIDEBAR, fill: [['#cfgTop .journey', journeyHTML('Configure')]], target: '#cfgTop .journey .jstep:not(.active) .jlbl', expect: { display: 'none' } },
  { desc: 'and keeps the current step named',
    viewport: [1311, 900], body: CONFIGURE, attrs: SIDEBAR, fill: [['#cfgTop .journey', journeyHTML('Configure')]], target: '#cfgTop .journey .jstep.active .jlbl', expect: { display: 'block' } },
  // THE FLOATING HEADER'S INSETS: the scene inset on the left (the page pad on a pointer, 16px on touch) and the island's
  // content edge on the right - the inset it docks at (16px on a pointer, none on touch) plus its own pad (18px beside a
  // sidebar, 16px over a bottom bar) - so a cluster parked in it ends where the island's rows end. The cluster changes neither.
  { desc: 'over a pointer bottom bar the floating header ends on the bar\'s content edge, its 16px inset and its 16px pad',
    body: ASSEMBLE, attrs: BOTTOMBAR, target: '#pvTop', expect: { 'padding-right': '32px', 'padding-left': '22px' } },
  { desc: 'the cluster changes no inset: a touch header carrying it over a bottom bar keeps the 16px scene inset and the bar\'s 16px pad',
    html: 'dev-touch', body: ASSEMBLE, attrs: { ...BOTTOMBAR, 'data-device': 'tablet' }, fill: [['#pvTop', '<div class="island-corner"></div>']], target: '#pvTop',
    expect: { 'padding-right': '16px', 'padding-left': '16px' } },
  { desc: 'a touch sidebar header ends on the island pad, 18px, with the cluster in the island',
    html: 'dev-touch', body: ASSEMBLE, attrs: { ...SIDEBAR, 'data-device': 'tablet' }, target: '#pvTop', expect: { 'padding-right': '18px', 'padding-left': '16px' } },
  { desc: 'no floating header floors its third zone with an empty grid item any more',
    html: 'dev-touch', body: ASSEMBLE, attrs: { ...SIDEBAR, 'data-device': 'tablet' }, target: '#pvTop', pseudo: '::after', expect: { content: 'none' } },
  { desc: 'a touch sidebar with the cluster in the header keeps the same insets: the tray stands over the island\'s corner on the island pad',
    html: 'dev-touch', body: ASSEMBLE, attrs: { ...SIDEBAR, 'data-device': 'tablet', 'data-corner-slot': 'header' }, fill: [['#pvTop', '<div class="island-corner"></div>']], target: '#pvTop',
    expect: { 'padding-right': '18px', 'padding-left': '16px' } },
  { desc: 'and the island makes the room instead: its content starts 60px down the screen, under the header band',
    html: 'dev-touch', body: ASSEMBLE, attrs: { ...SIDEBAR, 'data-device': 'tablet', 'data-corner-slot': 'header' }, target: '#pvIsland', expect: { 'padding-top': '60px' } },
  { desc: 'a pointer sidebar too short for the strip clears the same band from its own 16px inset',
    body: ASSEMBLE, attrs: { ...SIDEBAR, 'data-corner-slot': 'header' }, target: '#pvIsland', expect: { 'padding-top': '44px', top: '16px' } },
  { desc: 'a bottom bar is below the band and clears nothing: it starts its content 10px under its own top edge',
    html: 'dev-touch', body: ASSEMBLE, attrs: { ...PHONE }, target: '#pvIsland', expect: { 'padding-top': '10px' } },
  { desc: 'the legacy Builder preview retains its offset without leaking it into the shared Builder primitive',
    body: EDITOR + ' preview', fixture: '<div class="stage" style="position:relative;width:1000px;height:600px"><div id="pvTop" class="bartop floatbar"><span class="journey"></span></div></div>',
    target: '#pvTop .journey', expect: { position: 'absolute', left: '302px' } },
  // The three facts that make a tile's isolation load-bearing (core/stage-tile-cover.test.ts): the cover
  // is not a stacking context of its own, its rail (3) outranks the sticky header (2), and the header is the
  // thing a scrolled tile passes under.
  { desc: 'a tile is its own stacking context, so nothing in it can paint over the page header: the sticky header is at 2',
    body: STAGES, fill: STAGE_FILL, target: '#buildTop', expect: { position: 'sticky', 'z-index': '2' } },

  // ── PAGE HEADS: kicker, crumbs, lead (builderPageIntroHTML) ────────────────────────────────────
  { desc: 'Guided Setup shares the static Builder phase-head top rhythm',
    body: BUILDER + ' guide', target: '#guideHd', expect: { 'padding-top': '18px' } },
  { desc: 'all static Builder phase kickers, including Guided Setup, use the concept kicker typography',
    body: BUILDER + ' guide', target: '#guideHd .k',
    expect: { 'font-weight': '600', 'font-size': '11px', 'line-height': '11px', 'font-family': BUILDER_MONO, 'text-transform': 'uppercase', 'letter-spacing': '1.54px' } },
  { desc: 'Guided Setup shares the concept breadcrumb row spacing',
    body: BUILDER + ' guide', fill: [['#guideHd .crumbs', CRUMBS]], target: '#guideHd .crumbs', expect: { 'column-gap': '9px', 'margin-bottom': '11px' } },
  // The crumb LOOK moved down into chrome.css so base and builder stopped holding opposite ideas of which
  // crumb is loudest; the builder block keeps the row geometry only.
  { desc: 'Assemble, Guided Setup, and Download share the concept breadcrumb geometry',
    also: ['the breadcrumb LINK is the loud one, single-sourced for base and builder'],
    body: BUILDER + ' guide', fill: [['#guideHd .crumbs', CRUMBS]], target: '#guideHd .crumbs .clink',
    expect: { height: '36px', color: C.txt, 'font-size': '13px', 'font-weight': '500' } },
  { desc: 'the current crumb is the quiet one, since the page eyebrow already names it',
    body: BUILDER + ' guide', fill: [['#guideHd .crumbs', CRUMBS]], target: '#guideHd .crumbs .ccur', expect: { color: C.muted, 'font-size': '13px' } },
  // ONE definition carrying the shipped 6px; --muted IS rgba(255,255,255,.58).
  { desc: 'Guided Setup shares the concept phase-lead spacing, color, and type',
    body: BUILDER + ' guide', target: '#guideHd .lead', expect: { color: C.muted, 'font-size': '13px', 'margin-top': '6px' } },

  // ── TILES: the stage and project tile (tileEl) ─────────────────────────────────────────────────
  // ONE vignette, in the background stack: two at different centres cancel into a flat wash. The plate
  // has a top light, so the vignette reads as falloff rather than a dark frame.
  { desc: 'stage and project cover fallbacks use the same light thumbnail tokens',
    also: ['light covers carry one showroom-geometry vignette in the background stack',
      'the plate has a top light, so the vignette reads as falloff rather than a dark frame'],
    body: STAGES, fill: STAGE_FILL, target: '#buildTiles .stagetile.done .cover',
    expect: { 'background-image': 'linear-gradient(0deg, rgba(39, 39, 39, 0.34) 0%, rgba(39, 39, 39, 0.12) 10%, rgba(39, 39, 39, 0) 26%), radial-gradient(60% 42% at 50% 66%, rgba(147, 147, 147, 0.16) 0%, rgba(122, 122, 122, 0.05) 50%, rgba(122, 122, 122, 0) 100%), radial-gradient(74% 62% at 50% 58%, rgba(39, 39, 39, 0) 34%, rgba(39, 39, 39, 0.13) 66%, rgba(39, 39, 39, 0.42) 100%), radial-gradient(78% 46% at 50% 2%, rgba(255, 255, 255, 0.72) 0%, rgba(255, 255, 255, 0) 72%), linear-gradient(rgb(242, 242, 242) 0%, rgb(230, 230, 230) 56%, rgb(210, 210, 210) 100%)' } },
  { desc: 'the builder keeps the plate weave on, at half the authoring opacity',
    body: STAGES, fill: STAGE_FILL, target: '#buildTiles .stagetile.done .cover', pseudo: '::before', expect: { opacity: '0.1' } },
  { desc: 'no hairline under any tile cover: the light plate showed through it as a white seam between the rail and the title block',
    body: STAGES, fill: STAGE_FILL, target: '#buildTiles .stagetile.done .cover', expect: { 'border-bottom-width': '0px' } },
  { desc: 'the progress value is declared on the cover and the rail reads it from there',
    body: STAGES, fixture: '<div style="width:320px">' + tileHTML({ cls: 'stagetile', coverCls: 'stagecover', coverInner: RAIL, name: 'Frame' }) + '</div>',
    target: '.stagetile .cover', expect: { '--stage-progress': '0%' } },
  // The rail casts no light up the cover - the emission bled into the thumbnail.
  { desc: 'stage progress spans the cover and remains proportional to watched steps',
    also: ['the rail carries a tight dark contact shadow up into the plate, not a hairline',
      'a tile is its own stacking context, so nothing in it can paint over the page header: its rail is at 3'],
    body: STAGES, fixture: '<div style="width:320px">' + stageTile('done') + '</div>', target: '.stagetile .cover .bar',
    expect: { width: '318px', 'z-index': '3', 'box-shadow': 'rgba(0, 0, 0, 0.55) 0px 1px 0px 0px inset, rgba(0, 0, 0, 0.55) 0px -1px 3px 0px' } },
  { desc: 'stage thumbnails keep their fit, layer, and transition',
    body: STAGES, fill: STAGE_FILL, target: '#buildTiles .stagetile.done .stage-thumb',
    expect: { 'z-index': '1', 'object-fit': 'cover', 'transition-property': 'transform, filter', 'transition-duration': '0.5s, 0.18s',
      'transition-timing-function': 'cubic-bezier(0.2, 0.7, 0.2, 1), ease' } },
  { desc: 'stage actions use the concept\'s centered 44px footer',
    body: STAGES, fill: STAGE_FILL, target: '#buildTiles .stagetile.done .pv', expect: { height: '44px', 'min-height': '44px' } },
  { desc: 'the 38px rail and the 30px figure belong to the stage TILE alone now',
    body: STAGES, fill: STAGE_FILL, target: '#buildTiles .stagetile:not(.done):not(.inprogress):not(.seqlocked):not(.ready) .nm .ix',
    expect: { width: '38px', 'margin-top': '-1px', color: 'rgba(255, 255, 255, 0.8)', 'font-weight': '500', 'font-size': '30px', 'line-height': '30px',
      'font-family': BUILDER_MONO, 'letter-spacing': 'normal' } },
  { desc: 'the tile name typography stays on the tiles',
    body: STAGES, fill: STAGE_FILL, target: '#buildTiles .stagetile.done .nm .gname',
    expect: { color: C.txt, 'font-size': '15px', 'font-weight': '600', 'line-height': '19.5px', 'text-wrap-style': 'pretty' } },
  { desc: 'stage metadata keeps its rhythm and wrapping',
    body: STAGES, fill: STAGE_FILL, target: '#buildTiles .stagetile.done .meta',
    expect: { 'margin-top': '7px', 'font-size': '12px', 'line-height': '16.8px', 'white-space-collapse': 'collapse', 'text-wrap-mode': 'wrap' } },
  { desc: 'stage tile bodies keep their rhythm',
    body: STAGES, fill: STAGE_FILL, target: '#buildTiles .stagetile.done .body',
    expect: { 'min-height': '155px', 'padding-top': '13px', 'padding-right': '15px', 'padding-bottom': '0px', 'padding-left': '15px', display: 'grid', 'column-gap': '15px' } },
  { desc: 'locked stage actions sit on the token rather than a literal that opts out of it',
    body: STAGES, fill: STAGE_FILL, target: '#buildTiles .stagetile.seqlocked .pv', expect: { 'background-color': C.code, color: C.low } },
  { desc: 'stage hover keeps the concept chrome and only lifts the tile, by an offset rather than a transform',
    body: STAGES, fill: STAGE_FILL, target: '#buildTiles .stagetile.done', state: ['hover'], expect: { top: '-2px', transform: 'none' } },
  { desc: 'the stage thumbnail stops inside the rail and zooms from its top line, so it never meets the cover\'s bottom edge',
    body: STAGES, fill: STAGE_FILL, target: '#buildTiles .stagetile.done .stage-thumb',
    expect: { 'clip-path': 'inset(0px 0px 5px)', 'transform-origin': '198px 291px' } },
  { desc: 'actionable stage tiles keep their rest chrome, with the accent-tinted second layer',
    body: STAGES, fill: STAGE_FILL, target: '#buildTiles .stagetile.done',
    expect: { 'border-top-color': 'rgba(255, 255, 255, 0.12)', 'box-shadow': 'rgba(0, 0, 0, 0) 0px 0px 0px 0px, rgba(0, 0, 0, 0.34) 0px 2px 10px 0px, rgba(217, 217, 217, 0.24) 0px 8px 22px -10px' } },
  { desc: 'the rim replaces the lighter border on the one actionable tile',
    body: STAGES, fill: STAGE_FILL, target: '#buildTiles .stagetile.ready', expect: { 'border-top-color': C.line } },
  { desc: 'the keyboard ring is appended to the composed shadow, never overridden by the tint',
    body: STAGES, fill: STAGE_FILL, target: '#buildTiles .stagetile.ready', state: ['focus', 'focus-visible'],
    expect: { 'box-shadow': /^rgb\(250, 250, 250\) 0px 0px 0px 2px, / } },
  // The editor's .btile keeps its own rhythm: the Builder's tiles take theirs from the rules above.
  { desc: 'tile bodies share one vertical rhythm',
    body: EDITOR, fixture: '<div style="width:320px">' + tileHTML({ name: 'Frame', pv: 'Open' }) + '</div>', target: '.btile .body', expect: { 'min-height': '116px' } },
  { desc: 'tile actions share one explicit height',
    body: EDITOR, fixture: '<div style="width:320px">' + tileHTML({ name: 'Frame', pv: 'Open' }) + '</div>', target: '.btile .pv',
    expect: { 'flex-basis': '36px', 'min-height': '36px' } },
  { desc: 'the Builder\'s stage grid is three columns on a wide page, with a 16px gap',
    body: STAGES, fill: STAGE_FILL, target: '#buildTiles', expect: { 'grid-template-columns': equalTracks(3), 'column-gap': '16px', 'row-gap': '16px' } },
  { desc: 'and two stages keep the third column rather than stretching across the page',
    body: STAGES, fill: [['#buildTiles', stageTile('done', 1) + stageTile('ready', 2)]], target: '#buildTiles',
    expect: { 'grid-template-columns': /^([\d.]+px) \1 \1$/ } },
  { desc: 'Resume says how far: the counter sits 10px after the word, in the pale accent\'s figures',
    body: STAGES, fill: [['#buildTiles', stageTile('inprogress', 1).replace('>Play<', '>Resume <span class="pvcount">4 / 11</span><')]],
    target: '#buildTiles .stagetile.inprogress .pvcount', expect: { display: 'block', 'font-size': '11px', 'font-weight': '400', 'font-variant-numeric': 'tabular-nums', color: 'rgba(255, 255, 255, 0.8)' } },
  { desc: 'the resume foot lays the word and the counter out in one centred row',
    body: STAGES, fill: [['#buildTiles', stageTile('inprogress', 1).replace('>Play<', '>Resume <span class="pvcount">4 / 11</span><')]],
    target: '#buildTiles .stagetile.inprogress .pv', expect: { display: 'flex', 'column-gap': '10px', 'justify-content': 'center', 'align-items': 'center' } },
  { desc: 'tile rows keep the mobile-safe one-column minimum without horizontal overflow',
    viewport: [375, 800], body: STAGES, fill: STAGE_FILL, target: '#buildTiles', expect: { 'grid-template-columns': /^[\d.]+px$/ } },
  { desc: 'the entry row spans the grid and divides itself between the entries it holds',
    body: STAGES, fill: STAGE_FILL, target: '#buildTiles > .buildentry', expect: { 'grid-template-columns': equalTracks(2), 'column-gap': '16px' } },
  { desc: 'setup cards use a literal icon column and concept text spacing',
    body: STAGES, fill: STAGE_FILL, target: '#buildTiles .cfgtile .body',
    expect: { 'grid-template-columns': /^20px [\d.]+px [\d.]+px$/, 'column-gap': '15px', 'row-gap': '4px', 'padding-right': '16px' } },
  { desc: 'the lit foot keeps the hairline above it, flush and framed on top only',
    body: STAGES, fill: STAGE_FILL, target: '#buildTiles .stagetile.ready .pv',
    expect: { ...hairline('top'), 'border-left-width': '0px', 'border-bottom-width': '0px', 'background-image': 'linear-gradient(rgb(224, 224, 224), rgb(208, 208, 208))', color: C.onPrimary } },

  // ── A COMBINED BUILD'S PART SECTIONS (builder/reader-stages.ts buildBuildTiles) ──────────────────
  // Each part's name is a full-width button that opens and closes its own choices strip and stage tiles.
  { desc: 'a part heading is a quiet full-width button in the stage grid',
    body: STAGES, fill: [['#buildTiles', PART_SECTION]], target: '#buildTiles > .build-part-head',
    expect: { 'grid-column-start': '1', 'grid-column-end': '-1', display: 'flex', 'min-height': '42px', 'background-color': C.clear, ...noBorder, cursor: 'pointer' } },
  { desc: 'its chevron points down while the part is open',
    body: STAGES, fill: [['#buildTiles', PART_SECTION]], target: '#buildTiles > .build-part-head', pseudo: '::before',
    expect: { width: '16px', height: '16px', 'background-color': C.accent, transform: 'matrix(0, 1, -1, 0, 0, 0)' } },
  { desc: 'and its choices, tiles and note stay items of the stage grid, the strip across every column',
    body: STAGES, fill: [['#buildTiles', PART_SECTION]], target: '#buildTiles .build-part-body > .build-choice-strip',
    expect: { 'grid-column-start': '1', 'grid-column-end': '-1', 'margin-top': '0px' } },
  { desc: 'a closed part hides its choices, tiles and note',
    body: STAGES, fill: [['#buildTiles', PART_SECTION.replace('aria-expanded="true"', 'aria-expanded="false"').replace('class="build-part-body"', 'class="build-part-body" hidden')]],
    target: '#buildTiles .build-part-body', expect: { display: 'none' } },

  // ── THE BUILD-CHOICE STRIP (renderBuildChoiceStrip) ─────────────────────────────────────────────
  // THE STRIP SHOWS EVERY CHOICE, EACH LABEL ON ONE LINE: core/primitives.ts stripLayout picks the columns (unit-tested in
  // core/strip-layout.test.ts) and writes them as --strip-cols, --strip-track and --strip-last-span, which the CSS honours.
  { desc: 'one row of content-sized columns where every choice fits',
    body: STAGES, fixture: stripVars(9, 1236, '--strip-cols:9;--strip-track:auto'), target: '.build-choice-strip', expect: { 'grid-template-columns': /^([\d.]+px ){8}[\d.]+px$/ } },
  { desc: 'equal columns in balanced rows where they do not',
    body: STAGES, fixture: stripVars(9, 788, '--strip-cols:3;--strip-track:minmax(0,1fr)'), target: '.build-choice-strip', expect: { 'grid-template-columns': equalTracks(3) } },
  { desc: 'and the last cell closes its row',
    body: STAGES, fixture: stripVars(9, 358, '--strip-cols:2;--strip-track:minmax(0,1fr);--strip-last-span:2'), target: '.build-choice-cell:last-child', expect: { 'grid-column-start': 'span 2' } },
  { desc: 'a label never breaks across two lines',
    body: STAGES, fixture: stripVars(9, 788, '--strip-cols:3;--strip-track:minmax(0,1fr)'), target: '.build-choice-cell b', expect: { 'white-space': 'nowrap', 'text-overflow': 'ellipsis' } },
  { desc: 'cells are ruled by shadows the panel clips, so any row count reads as one ruled grid',
    body: STAGES, fixture: stripVars(9, 788, '--strip-cols:3;--strip-track:minmax(0,1fr)'), target: '.build-choice-cell', expect: { 'box-shadow': /-1px 0px 0px 0px.*0px -1px 0px 0px/ } },
  { desc: 'configuration facts are a recessed read-only panel: fill, hairline, 16px, no hover',
    body: STAGES, fixture: strip(8, 1236), target: '.build-choice-strip',
    expect: { 'overflow-x': 'hidden', ...hairline('top'), ...hairline('left'), 'border-top-left-radius': '16px', 'border-bottom-right-radius': '16px',
      'background-color': C.code, 'box-shadow': 'rgba(255, 255, 255, 0.04) 0px 1px 0px 0px inset' } },
  { desc: 'configuration facts retain the concept\'s transparent label and value hierarchy',
    body: STAGES, fixture: strip(8, 1236), target: '.build-choice-cell', expect: { 'flex-direction': 'column', 'align-items': 'flex-start', 'background-color': C.clear } },
  { desc: 'configuration labels retain the concept\'s compact technical labeling',
    body: STAGES, fixture: strip(8, 1236), target: '.build-choice-cell b', expect: { 'font-family': BUILDER_MONO } },

  // ── THE ISLAND: one component, two forms ──────────────────────────────────────────────────────
  { desc: 'the sidebar still starts from the width the Configure sidebar uses',
    also: ['the island and the Configure sidebar state the same width', 'both island widths are stated as literals'],
    body: CONFIGURE, attrs: SIDEBAR, target: '#cfgBar', expect: { '--island-max-w': '380px', '--cfg-island-w': '380px', width: '380px' } },
  // THE TRANSPORT'S HEIGHTS are the tokens a more compact transport would edit: a segment is the one 36px control in the
  // transport's tray, the rail is 6px and 12px over the tray.
  { desc: 'a transport segment is the one 36px control size, in a 44px tray',
    also: ['the rail is 6px, 12px over the tray', 'the strip is 58px, the tray standing on its floor'],
    body: ASSEMBLE, attrs: SIDEBAR, target: '#pvIsland', expect: { '--island-seg-h': '36px', '--island-rail-h': '6px', '--island-foot-gap': '12px', '--island-cluster-h': '58px' } },
  // The device axis answers only how the island meets the edges: a touch device goes edge to edge and
  // its foot clears the gesture bar (a regression once disregarded it on mobile).
  ...(['mobile', 'tablet'] as const).map((device): Row => ({
    desc: 'a touch island is edge to edge with no inset, and its foot clears the gesture bar inside the bar\'s 22px floor (' + device + ')',
    html: 'dev-touch', body: ASSEMBLE, attrs: { ...BOTTOMBAR, 'data-device': device }, target: '#pvIsland',
    expect: { '--island-inset': '0px', 'box-sizing': 'border-box', left: '0px', right: '0px', bottom: '0px', 'padding-bottom': '22px' } })),
  { desc: 'the options island keeps one 16px inset on its top, right and bottom edges',
    body: EDITOR + ' config', fixture: '<div class="stage" style="position:relative;width:1280px;height:800px"><div id="cfgBar"></div></div>', target: '#cfgBar',
    expect: { display: 'flex', top: '16px', right: '16px', bottom: '16px', '--cfg-island-w': '380px' } },

  // ── THE ISLAND CORNER: the cluster (islandCornerHTML) ──────────────────────────────────────────
  // THE CLUSTER IS ONE TRAY: 36px pills 3px inside a hairline pill, standing in the island's top right corner on the
  // island pad. It stands on the floor of the 58px strip, 14px under the island's top edge, with no rule of its own
  // under it (the hairline below is the tray's own edge).
  { desc: 'the island slot holds one tray in its top right corner, on the island pad, standing on the floor of the 58px strip',
    body: ASSEMBLE, attrs: SIDEBAR, target: '#pvCorner',
    expect: { 'align-self': 'flex-end', height: '44px', 'margin-top': '14px', 'margin-bottom': '0px', 'margin-right': '18px', 'padding-left': '3px', 'padding-right': '3px',
      'border-top-left-radius': '999px', 'background-color': 'rgba(27, 27, 27, 0.72)', ...hairline('bottom', 'rgba(255, 255, 255, 0.1)') } },
  { desc: 'the cluster is a plain flex row now - it is never absolutely positioned inside the island',
    body: ASSEMBLE, attrs: SIDEBAR, target: '#pvCorner', expect: { display: 'flex', position: 'static', 'column-gap': '2px' } },
  { desc: 'the viewport pair is its own group, so a divider can follow it',
    body: ASSEMBLE, attrs: SIDEBAR, target: '#pvCorner .island-corner-pair', expect: { display: 'flex', 'column-gap': '2px' } },
  { desc: 'a 20px hairline divides the viewport pair from the odd one out',
    body: ASSEMBLE, attrs: SIDEBAR, target: '#pvCorner .island-corner-pair', pseudo: '::after',
    expect: { width: '1px', height: '20px', 'margin-left': '3px', 'margin-right': '3px', 'background-color': 'rgba(255, 255, 255, 0.14)' } },
  // ONE .cfgqr rule sizes and colours every corner button, in both islands and the editor's lone QR.
  ...([['#pvReset', ASSEMBLE], ['#vcReset', CONFIGURE]] as const).map(([target, body]): Row => ({
    desc: 'one .cfgqr rule sizes and colours every corner button (' + target + ')',
    body, attrs: SIDEBAR, target,
    expect: { width: '36px', height: '36px', 'font-size': '16px', 'line-height': '16px', 'background-color': C.clear,
      ...hairline('top', C.clear), ...hairline('left', C.clear), 'border-top-left-radius': '999px', 'border-bottom-right-radius': '999px', color: 'rgba(255, 255, 255, 0.72)' } })),
  { desc: 'one hover treatment for every corner button',
    body: ASSEMBLE, attrs: SIDEBAR, target: '#pvReset', state: ['hover'],
    expect: { color: C.accent, 'border-top-color': C.clear, 'background-color': 'rgba(250, 250, 250, 0.2)' } },
  { desc: 'the corner buttons keep the pointer size on touch',
    also: ['and the pointer glyph'],
    html: 'dev-touch', body: ASSEMBLE, attrs: SIDEBAR, target: '#pvReset', expect: { width: '36px', height: '36px', 'font-size': '16px' } },
  { desc: 'the corner buttons keep the pointer size on touch (the mark is the pointer mark)',
    html: 'dev-touch', body: ASSEMBLE, attrs: SIDEBAR, target: '#pvReset svg', expect: { width: '17px', height: '17px' } },
  { desc: 'the Back button widens from the 36px pill to fit its word and its Esc keycap, the keycap 6px from the pill\'s end',
    body: ASSEMBLE, attrs: SIDEBAR, target: '#pvExitTop', expect: { 'padding-left': '12px', 'padding-right': '6px', 'column-gap': '8px', height: '36px' } },
  { desc: 'on touch Back is a bare X, a 36px square like the two beside it',
    html: 'dev-touch', body: ASSEMBLE, attrs: SIDEBAR, target: '#pvExitTop', expect: { width: '36px', height: '36px', 'padding-left': '0px', 'padding-right': '0px' } },
  { desc: 'on touch Back carries no keycap',
    html: 'dev-touch', body: ASSEMBLE, attrs: SIDEBAR, target: '#pvExitTop .kbd', expect: { display: 'none' } },
  { desc: 'on a pointer Back carries the Esc keycap, as a pill',
    body: ASSEMBLE, attrs: SIDEBAR, target: '#pvExitTop .kbd', expect: { display: /^(inline|inline-flex|inline-block|flex)$/, 'border-top-left-radius': '999px' } },
  // END OF A STAGE: the back button is the lit pill, through the cluster's .on roles (the same state hover and the
  // pressed auto-rotate use), which the stage end sets to the lit fill. Nothing respells a colour, nothing is red.
  { desc: 'the back button wears the cluster\'s wash at the end of a stage, so the next stage\'s Play is the one lit action',
    body: ASSEMBLE + ' stage-end', attrs: SIDEBAR, target: '#pvExitTop',
    expect: { color: C.accent, 'background-image': 'none', 'background-color': 'rgba(250, 250, 250, 0.2)', 'box-shadow': 'none' } },
  { desc: 'and its Esc keycap is the plain hairline cap',
    body: ASSEMBLE + ' stage-end', attrs: SIDEBAR, target: '#pvExitTop .kbd', expect: { color: 'rgba(255, 255, 255, 0.55)', 'border-top-color': 'rgba(255, 255, 255, 0.16)', 'background-color': C.clear } },
  { desc: 'a keyboard focus ring still shows on the lit back button',
    body: ASSEMBLE + ' stage-end', attrs: SIDEBAR, target: '#pvExitTop', state: ['focus-visible'], expect: { 'outline-style': 'solid', 'outline-width': '2px' } },   // the one outline ring (core/studio.css THE FOCUS RING)
  { desc: 'the island cluster shows the pressed auto-rotate state with the same tonal wash, at a specificity that beats the rest colours',
    body: CONFIGURE, attrs: SIDEBAR, mark: [['#vcSpin', 'on']], target: '#vcSpin', expect: { color: C.accent, 'border-top-color': C.clear, 'background-color': 'rgba(250, 250, 250, 0.2)' } },
  { desc: 'the viewport-chrome cluster keeps its 14px corner inset',
    body: EDITOR, fixture: '<div class="stage" style="position:relative;width:1280px;height:800px"><div id="viewCtl"><button id="vcSpin"><svg></svg></button></div></div>',
    target: '#viewCtl', expect: { position: 'absolute', top: '14px', right: '14px' } },
  { desc: 'the editor floating button draws the mark at the size the island draws it',
    body: EDITOR, fixture: '<div class="stage" style="position:relative;width:1280px;height:800px"><div id="viewCtl"><button id="vcSpin"><svg></svg></button></div></div>',
    target: '#viewCtl button svg', expect: { width: '17px', height: '17px' } },
  { desc: 'the floating-chrome fill is spelled once, in the editor\'s icon-button rule',
    body: EDITOR, fixture: '<div class="stage" style="position:relative;width:1280px;height:800px"><div id="viewCtl"><button id="vcSpin"><svg></svg></button></div></div>',
    target: '#viewCtl button', expect: { 'background-color': 'rgba(27, 27, 27, 0.62)' } },
  { desc: 'the editor\'s play-bar Exit keeps only its own hover red',
    body: EDITOR + ' preview', fixture: '<div class="play"><button class="b danger" id="pvExit">Exit</button></div>', target: '#pvExit', state: ['hover'],
    expect: { color: C.bad, 'border-top-color': C.bad } },

  // ── THE ISLAND HEAD: one head, two fillings (islandHeadHTML) ───────────────────────────────────
  // Both surfaces take .cfgttl's box - one declaration, so the 15px/700 title token cannot fork - and
  // each mode states only its own arrangement and inset, once. Assemble's head has no rule under it: its hairline
  // role is none, while Configure's page tabs keep theirs.
  { desc: 'the head is TWO LINES, 6px apart, 12px over the body: the kicker row (number | name | counter) and the step title under it',
    also: ['ONE .cfgttl box for both island forms - the box and the 16px/700 title token stated once', 'and Assemble states its own, once'],
    html: 'dev-touch', body: ASSEMBLE, attrs: PHONE, target: '#pvHead',
    expect: { 'border-bottom-width': '0px', 'font-size': '15px', 'font-weight': '700', 'column-gap': '0px', 'row-gap': '6px', 'align-items': 'baseline',
      'align-content': 'start', 'padding-top': '4px', 'padding-bottom': '12px', 'padding-left': '16px', 'padding-right': '16px' } },
  { desc: 'under the cluster strip the head starts 14px down, on every device the same head',
    body: ASSEMBLE, attrs: SIDEBAR, target: '#pvHead', expect: { 'padding-top': '14px', 'padding-bottom': '12px', 'grid-template-columns': /^[\d.]+px [\d.]+px [\d.]+px$/, 'row-gap': '6px', 'border-bottom-width': '0px' } },
  // The tabs take the option list's place under the strip, so the head starts where the list would: 14px under the strip
  // and the list's own 4px.
  { desc: 'Configure states its own arrangement and its own inset, once - no bottom inset, the tabs carry it',
    also: ['ONE .cfgttl box for both island forms - the box, the hairline and the 16px/700 title token stated once', 'Configure states its arrangement and its inset, once'],
    body: CONFIGURE, attrs: SIDEBAR, mark: [['#cfgBar .cfgttl', 'hastabs']], target: '#cfgBar .cfgttl',
    expect: { ...hairline('bottom'), 'font-size': '15px', 'font-weight': '700', display: 'flex', 'flex-direction': 'column', 'row-gap': '0px',
      'padding-top': '18px', 'padding-right': '18px', 'padding-bottom': '0px', 'padding-left': '18px' } },
  // The head's stage name is a kicker: the accent page eyebrow. The configurator's field label stays quiet (next row).
  { desc: 'the head kicker is the accent page kicker, the eyebrow every Builder page and the home page wear',
    html: 'dev-touch', body: ASSEMBLE, attrs: PHONE, target: '#pvStage',
    expect: { 'font-size': '11px', 'font-weight': '600', 'text-transform': 'uppercase', 'letter-spacing': '1.54px', color: C.accent, 'text-align': 'left', 'line-height': '14.85px' } },
  { desc: 'the configurator field label and the head kicker are ONE declaration (the field label half)',
    body: CONFIGURE, attrs: SIDEBAR, fill: [['#cfgSel', CFG_FORM]], target: '#cfgSel .csl',
    expect: { 'font-size': '11px', 'font-weight': '400', 'text-transform': 'uppercase', 'letter-spacing': '0.33px', color: QUIET, 'text-align': 'left' } },
  { desc: 'the figure leads the kicker line and takes only its placement from the island',
    html: 'dev-touch', body: ASSEMBLE, attrs: PHONE, target: '#pvStageNo', expect: { 'line-height': '14.85px', 'font-size': '11px' } },
  { desc: 'the counter sits at the far end of the kicker\'s own line, plain 12px text in the body font with tabular figures, in the kicker\'s quiet ink',
    html: 'dev-touch', body: ASSEMBLE, attrs: PHONE, target: '#pvStep',
    expect: { 'font-weight': '400', 'font-size': '12px', 'line-height': '12px', 'font-family': BUILDER_MONO, 'font-variant-numeric': 'lining-nums tabular-nums', 'text-align': 'right', color: QUIET } },
  { desc: 'the step title is the second line, full width and free to wrap, at the 18px title size on a 1.3 line',
    html: 'dev-touch', body: ASSEMBLE, attrs: PHONE, target: '#pvTitle',
    expect: { 'margin-top': '0px', 'margin-bottom': '0px', 'font-size': '18px', 'font-weight': '700', 'line-height': '23.4px', 'grid-column-start': '1', 'grid-column-end': '-1' } },
  { desc: 'and the desktop head is the same head: no figure column, the title from the island pad',
    body: ASSEMBLE, attrs: SIDEBAR, target: '#pvTitle', expect: { 'font-size': '18px', 'grid-column-start': '1' } },
  { desc: 'the stage number is the head of the kicker\'s run on every device, never a figure',
    body: ASSEMBLE, attrs: SIDEBAR, target: '#pvStageNo', expect: { 'font-size': '11px', color: C.accent } },

  // ── THE LEGEND: the parts this step installs (builder/app-highlight.ts installsRowEl) ──────────
  // An accent dot with a soft ring, the name beside it, the count in the tracker's own idiom. Nothing to
  // read, nothing to hide (only the dot moves).
  { desc: 'each row is the marker in front of the list row it becomes - its count column and its name cell - at one height',
    body: ASSEMBLE, attrs: SIDEBAR, fill: [['#pvInstalls', LEGEND]], mark: [['#pvInstalls', 'on']], target: '#pvInstalls .pvInstalls-row',
    expect: { display: 'grid', 'grid-template-columns': /^[\d.]+px 26px [\d.]+px$/, 'column-gap': '9px', 'line-height': '22px', 'min-height': '22px' } },
  { desc: 'a filled accent dot, lifted onto the name\'s x-height midline by the tracker\'s own dot trick',
    body: ASSEMBLE, attrs: SIDEBAR, fill: [['#pvInstalls', LEGEND]], mark: [['#pvInstalls', 'on']], target: '#pvInstalls .pvInstalls-dot',
    expect: { 'border-top-left-radius': '50%', 'background-color': C.accent, 'align-self': 'start' } },
  { desc: 'a soft ring around it, and the RING is what breathes - it reads the callout\'s own pulse',
    body: ASSEMBLE, attrs: SIDEBAR, fill: [['#pvInstalls', LEGEND]], mark: [['#pvInstalls', 'on']], target: '#pvInstalls .pvInstalls-dot', pseudo: '::after',
    expect: { position: 'absolute', top: '-4px', left: '-4px', 'border-top-left-radius': '50%', ...hairline('top', C.accent), opacity: '0' } },
  // A sub-assembly's name is a 36px target drawn OUTSIDE layout: padding with negative margins grew the baseline-aligned
  // row to 36px and left the marker 7px above its name.
  { desc: 'a cart row keeps the legend\'s 22px line, so the marker stays on its name',
    body: ASSEMBLE, attrs: SIDEBAR, fill: [['#pvInstalls', LEGEND_CART]], mark: [['#pvInstalls', 'on']], target: '#pvInstalls .pvtrack-cart',
    expect: { height: '22px' } },
  { desc: 'and its target is the 36px pseudo-element around the name, not the name\'s own box',
    body: ASSEMBLE, attrs: SIDEBAR, fill: [['#pvInstalls', LEGEND_CART]], mark: [['#pvInstalls', 'on']], target: '#pvInstalls .pvtrack-cart .pvtrack-nm', pseudo: '::after',
    expect: { position: 'absolute', top: '-7px', bottom: '-7px' } },
  // The name cell states its own type, in the legend's own block.
  { desc: 'the list row\'s name, bold',
    also: ['the name cell states its own type'],
    body: ASSEMBLE, attrs: SIDEBAR, fill: [['#pvInstalls', LEGEND]], mark: [['#pvInstalls', 'on']], target: '#pvInstalls .pvInstalls-row:not(.named) .pvPart',
    expect: { 'margin-left': '0px', 'margin-top': '0px', color: C.txt, 'font-weight': '600', 'font-size': '14px' } },
  { desc: 'and the marked row alone wears the accent',
    also: ['and only the marked row wears the accent'],
    body: ASSEMBLE, attrs: SIDEBAR, fill: [['#pvInstalls', LEGEND]], mark: [['#pvInstalls', 'on']], target: '#pvInstalls .pvInstalls-row.named .pvPart',
    expect: { color: C.accent } },

  // ── THE BODY: one scroller, one rhythm (IslandBody, IslandRhythm) ──────────────────────────────
  // ONE rule states the rhythm for the whole body: blocks 14px apart, a divider only where a VISIBLE module precedes,
  // and the hairline (with 14px under it) is a list's or a kicker's. Prose follows prose without one.
  { desc: 'one rhythm for every module of the body, stated once and naming none of them: the description follows the callout 14px down, with no rule',
    also: ['and the 14px gap stated once for the whole body'],
    body: ASSEMBLE, attrs: SIDEBAR, fill: [['#pvInstalls', LEGEND], ['#pvDesc', 'Square the frame first.']], mark: [['#pvInstalls', 'on'], ['#pvDesc', 'on']],
    target: '#pvDesc', expect: { 'margin-top': '14px', 'padding-top': '0px', 'border-top-width': '0px' } },
  // The parts list's label IS its rule: the hairline runs on after "Installed so far", as a page's kicker draws it, so
  // the label costs no line of its own and a short landscape phone keeps its rows above the fade.
  { desc: 'the parts list sits 14px down, its label its rule',
    body: ASSEMBLE, attrs: SIDEBAR, fill: [['#pvDesc', 'Square the frame first.'], ['#pvTrackList', TRACK]], mark: [['#pvDesc', 'on'], ['#pvTracker', 'on']],
    target: '#pvTracker', expect: { 'margin-top': '14px', 'padding-top': '0px', 'border-top-width': '0px' } },
  { desc: 'and the hairline runs on after the label',
    body: ASSEMBLE, attrs: SIDEBAR, fill: [['#pvDesc', 'Square the frame first.'], ['#pvTrackList', TRACK]], mark: [['#pvDesc', 'on'], ['#pvTracker', 'on']],
    target: '#pvTrackKicker', pseudo: '::after', expect: { height: '1px', 'background-color': C.line } },
  { desc: 'one rhythm for every module of the body, stated once and naming none of them (the block kicker arm): the playback panel opens under its rule, 16px down to its label',
    body: ASSEMBLE, attrs: SIDEBAR, target: '#pvDrawer > .island-kicker', expect: { 'margin-top': '14px', 'padding-top': '16px', ...hairline('top') } },
  // Both heads sit ABOVE their scroller. Assemble's head keeps 12px under itself and the foot 14px over itself, so the
  // body pays only the island pad; Configure keeps the 7px right the editor gutter needs.
  { desc: 'the body pays only the island pad: the head\'s 12px and the foot\'s 14px are the room above and under it',
    also: ['Assemble states its inset and nothing else'],
    body: ASSEMBLE, attrs: SIDEBAR, target: '#pvBody', expect: { 'padding-top': '0px', 'padding-bottom': '0px', 'padding-left': '18px', 'padding-right': '18px' } },
  { desc: 'every row of a bottom bar starts on its 16px pad',
    body: ASSEMBLE, attrs: BOTTOMBAR, target: '#pvBody', expect: { 'padding-left': '16px', 'padding-right': '16px' } },
  { desc: 'and Configure keeps the inset it always paid, for the same reason',
    also: ['Configure states its inset and nothing else'],
    body: EDITOR + ' config', fixture: '<div class="stage" style="position:relative;width:1280px;height:800px"><div id="cfgBar">' + CFG_FORM + '</div></div>',
    target: '.cfg-selector', expect: { 'padding-top': '17px', 'padding-right': '7px', 'padding-bottom': '17px', 'padding-left': '17px' } },
  { desc: 'and the option list starts on the island pad, the inset that paid for the removed gutter',
    body: CONFIGURE, attrs: SIDEBAR, fill: [['#cfgSel', CFG_FORM]], target: '#cfgBar .cfg-selector', expect: { 'padding-left': '18px', 'padding-right': '18px' } },
  { desc: 'and on a bottom bar, the bar\'s 16px pad',
    body: CONFIGURE, attrs: BOTTOMBAR, fill: [['#cfgSel', CFG_FORM]], target: '#cfgBar .cfg-selector', expect: { 'padding-left': '16px', 'padding-right': '16px' } },
  // THE FADE reaches every mount of the option list, inside an island and outside it.
  { desc: 'every option list gets the fade variables, not only the one inside an island',
    body: EDITOR + ' config', fixture: '<div id="cfgBar">' + CFG_FORM + '</div>', target: '.cfg-selector', expect: { '--ef-size': '28px', '--ef-top': '0px', '--ef-bottom': '0px' } },
  { desc: 'every option list gets the fade variables (the island body)',
    body: ASSEMBLE, attrs: SIDEBAR, target: '#pvBody', expect: { '--ef-size': '28px', '--ef-top': '0px', '--ef-bottom': '0px' } },
  { desc: 'the finger-sized row is stated once, on the hand axis',
    html: 'dev-touch', body: CONFIGURE, attrs: SIDEBAR, fill: [['#cfgSel', CFG_FORM]], target: '#cfgSel .seg.fused:not(.stepper) .stab', expect: { 'min-height': '36px' } },
  { desc: 'and a tab reaches the same 44px with its own padding, at every width and in every hand',
    body: CONFIGURE, attrs: SIDEBAR, fill: [['#cfgSel', '<div class="cfgtabs"><button class="cfgtab">Frame</button></div>']], target: '.cfgtabs .cfgtab',
    expect: { 'padding-top': '12px', 'padding-bottom': '12px', 'padding-left': '0px', 'padding-right': '0px' } },
  { desc: 'and the tabs are one row that scrolls sideways under the island fade, never wrapping',
    body: CONFIGURE, attrs: BOTTOMBAR, fill: [['#cfgSel', '<div class="cfgtabs"><button class="cfgtab">Frame</button></div>']], target: '.cfgtabs',
    expect: { 'flex-wrap': 'nowrap', 'overflow-x': 'auto', '--ef-size': '28px', '--ef-left': '0px', '--ef-right': '0px' } },

  // ── THE NOTE (StepNote) ─────────────────────────────────────────────────────────────────────────
  { desc: 'the box, the type and the kept line breaks, in the module own rule',
    body: ASSEMBLE, attrs: SIDEBAR, fill: [['#pvDesc', 'Square the frame first.']], mark: [['#pvDesc', 'on']], target: '#pvDesc',
    expect: { color: 'rgba(255, 255, 255, 0.66)', 'font-size': '13px', 'line-height': '20.8px', 'white-space-collapse': 'preserve', 'text-wrap-mode': 'wrap' } },
  { desc: 'the editor keeps its own caption description',
    body: EDITOR + ' preview', fixture: '<div id="pvCap"><div class="pvDesc">Square the frame first.</div></div>', target: '#pvCap .pvDesc',
    expect: { color: C.muted, 'font-size': '13.5px' } },

  // ── THE FOOT: one primitive, two modes (IslandFoot) ────────────────────────────────────────────
  // The transport is the reference's 4a: on the island pad, 14px under the body and on the island's floor, a 6px rounded
  // rail and 12px under it a 44px tray holding Previous | more | Next as 36px pills, Next lit. No rule over it and no
  // dividers between the pills. The box is still one rule for the commit and the segments, through roles.
  { desc: 'the foot is on the island pad, 14px under the body and on the island\'s floor, with no rule over it',
    also: ['the foot is the 6px rail, 12px, and the 44px tray: 62px inside its padding'],
    body: ASSEMBLE, attrs: SIDEBAR, target: '#pvIsland .island-foot',
    expect: { 'column-gap': '2px', 'row-gap': '12px', 'padding-top': '14px', 'padding-left': '18px', 'padding-right': '18px', 'padding-bottom': '2px', 'border-top-width': '0px', height: '78px' } },
  { desc: 'the transport tray is drawn behind the foot\'s second row: the tray\'s fill and hairline, a pill',
    body: ASSEMBLE, attrs: SIDEBAR, target: '#pvIsland .island-foot', pseudo: '::before',
    expect: { 'grid-row-start': '2', 'grid-column-start': '1', 'grid-column-end': '-1', 'background-color': 'rgba(27, 27, 27, 0.72)', ...hairline('top', 'rgba(255, 255, 255, 0.1)'), 'border-top-left-radius': '999px' } },
  { desc: 'the box is one rule and both modes are on it: a 14px/600 label in a 36px pill with no border, set 4px into the tray',
    also: ['and the Assemble mode states only what a SEGMENT adds: its grid row, its centring and its height', 'a segment is the transport\'s control height',
      'the shared box carries its padding, border, radius, size and weight through roles'],
    body: ASSEMBLE, attrs: SIDEBAR, target: '#prev',
    expect: { 'padding-top': '0px', 'padding-left': '12px', 'padding-right': '12px', 'padding-bottom': '0px', ...noBorder, 'border-top-left-radius': '999px',
      'font-size': '14px', 'font-weight': '600', cursor: 'pointer', height: '36px', 'min-height': '36px', 'line-height': '20px', 'margin-top': '4px', 'margin-left': '4px',
      'column-gap': '8px', 'background-color': C.clear, color: 'rgba(255, 255, 255, 0.72)' } },
  { desc: 'Next is the one lit segment',
    body: ASSEMBLE, attrs: SIDEBAR, target: '#next',
    expect: { 'background-image': 'linear-gradient(rgb(224, 224, 224), rgb(208, 208, 208))', 'box-shadow': 'rgba(255, 255, 255, 0.18) 0px 1px 0px 0px inset', color: C.onPrimary, 'margin-right': '4px' } },
  { desc: 'and its keycap is in the lit ink on the lit fill',
    body: ASSEMBLE, attrs: SIDEBAR, target: '#next .kbd', expect: { color: C.onPrimary, 'border-top-color': 'rgba(21, 21, 21, 0.35)', 'background-color': C.clear } },
  { desc: 'a spent Next goes quiet: no fill, the label at .3, and its keycap keeps its own ink',
    body: ASSEMBLE, attrs: SIDEBAR, fixture: SHELL.replace('<button class="b navbtn" id="next"', '<button class="b navbtn" id="next" disabled'), target: '#next:disabled',
    expect: { 'background-image': 'none', 'box-shadow': 'none', color: 'rgba(255, 255, 255, 0.3)', opacity: '1' } },
  { desc: 'the Configure commit is a standalone 42px pill, set in from the island\'s edges',
    also: ['and lit rather than printed'],
    body: CONFIGURE, attrs: SIDEBAR, target: '#cfgDone',
    expect: { height: '42px', 'padding-left': '15px', 'padding-right': '15px', 'padding-bottom': '0px', 'margin-top': '14px', 'margin-left': '18px', 'margin-right': '18px', 'margin-bottom': '2px',
      ...noBorder, 'border-top-left-radius': '999px', 'background-image': 'linear-gradient(rgb(224, 224, 224), rgb(208, 208, 208))', 'box-shadow': 'rgba(255, 255, 255, 0.18) 0px 1px 0px 0px inset',
      'font-size': '14px', 'font-weight': '600', cursor: 'pointer', display: 'flex', 'column-gap': '10px', 'justify-content': 'center' } },
  { desc: 'a keyboard focus ring still shows on the lit commit',
    body: CONFIGURE, attrs: SIDEBAR, target: '#cfgDone', state: ['focus-visible'], expect: { ...({ 'outline-style': 'solid', 'outline-width': '2px' }), 'outline-color': 'rgb(255, 255, 255)' } },   // pale on the lit fill
  { desc: 'no dividers between the pills of a tray',
    also: ['the divider is a role, and the tray sets it to none'],
    body: ASSEMBLE, attrs: SIDEBAR, target: '#pvMore', expect: { 'border-left-width': '0px', width: '36px', height: '36px', 'font-size': '18px' } },
  { desc: 'the rail is the foot\'s first grid row, the foot\'s content width, 6px and rounded on the tray\'s fill with a hairline ring',
    body: ASSEMBLE, attrs: SIDEBAR, target: '#playrail',
    expect: { display: 'block', height: '6px', width: '344px', 'margin-top': '0px', 'margin-left': '0px', 'border-top-left-radius': '999px', 'background-color': 'rgba(27, 27, 27, 0.72)',
      'box-shadow': 'rgba(255, 255, 255, 0.08) 0px 0px 0px 1px inset' } },
  { desc: 'the overflow segment reads chosen while its panel is open: the tray\'s wash',
    body: ASSEMBLE, attrs: SIDEBAR, mark: [['#pvIsland', 'moreopen']], target: '#pvMore', expect: { color: 'rgb(255, 255, 255)', 'background-color': 'rgba(250, 250, 250, 0.2)' } },
  { desc: 'a bottom bar takes the 2x2 grid; a sidebar keeps the single column and reads as a list',
    also: ['a wide short bottom bar takes the 2x2 grid'],
    body: ASSEMBLE, attrs: BOTTOMBAR, target: '#pvDrawer .island-drawer-items', expect: { display: 'grid', 'column-gap': '8px', 'row-gap': '8px' } },
  // THE PLAYBACK PANEL: a 42px tray pill per item, the label on the left and its keycap at the far end on a pointer,
  // the item that is on in the tray's wash. One column on a sidebar, two equal ones on a bottom bar (below).
  { desc: 'the panel\'s items are tray pills: the tray\'s fill and hairline, the one 36px control, the label on the left and the keycap at the far end',
    body: ASSEMBLE, attrs: SIDEBAR, target: '#playBtn',
    expect: { 'background-color': 'rgba(27, 27, 27, 0.72)', ...hairline('top', 'rgba(255, 255, 255, 0.1)'), 'border-top-left-radius': '999px', height: '36px',
      'padding-left': '16px', 'padding-right': '6px', 'justify-content': 'space-between', 'font-size': '13px', color: C.txt } },
  { desc: 'a toggle that is off reads in the text ink, like the rest',
    body: ASSEMBLE, attrs: SIDEBAR, target: '#repeatAll', expect: { color: C.txt, 'background-color': 'rgba(27, 27, 27, 0.72)' } },
  { desc: 'the item that is on is the tray\'s wash, never a fill',
    body: ASSEMBLE, attrs: SIDEBAR, target: '#animTgl.on',
    expect: { 'background-color': 'rgba(250, 250, 250, 0.2)', color: 'rgb(255, 255, 255)', 'font-weight': '600', 'border-top-color': C.clear } },
  { desc: 'the editor\'s play bar keeps its own toggle wash',
    body: EDITOR + ' preview', fixture: '<div class="play"><button class="b tgl on" id="udmTgl">Repeat</button><button class="b tgl" id="udmOff">Animate</button></div>', target: '#udmTgl',
    expect: { 'background-color': C.wash, color: C.link, 'border-top-color': 'rgba(250, 250, 250, 0.4)' } },
  { desc: 'and its toggle that is off stays muted',
    body: EDITOR + ' preview', fixture: '<div class="play"><button class="b tgl on" id="udmTgl">Repeat</button><button class="b tgl" id="udmOff">Animate</button></div>', target: '#udmOff',
    expect: { color: C.muted } },
  { desc: 'destructive controls press in the red family instead of the accent wash',
    body: ASSEMBLE, attrs: SIDEBAR, fill: [['#pvDrawer .island-drawer-items', '<button class="b danger shortcut-pressed" id="dangerProbe">Reset</button>']], target: '#dangerProbe',
    expect: { 'background-color': C.badPress } },
  // The transport's arrows are the buttons' own glyphs, not hotkey hints: the spec's mobile frames draw
  // bare arrows on Previous and Next, so touch keeps them and only strips the keycap.
  { desc: 'on touch the arrows stay as bare glyphs',
    // display:inline is blockified to block by the button's own grid: what is pinned is that it is shown.
    html: 'dev-touch', body: ASSEMBLE, attrs: SIDEBAR, target: '#prev .kbd.navglyph',
    expect: { display: 'block', 'min-width': '0px', 'padding-left': '0px', 'padding-right': '0px', 'margin-left': '0px', 'background-color': C.clear, 'background-image': 'none',
      ...noBorder, 'border-top-left-radius': '0px', 'box-shadow': 'none', 'font-size': '14px', 'font-weight': '600' } },
  { desc: 'on a pointer the arrows are keycaps, the back arrow ahead of Previous and the forward one after Next',
    body: ASSEMBLE, attrs: SIDEBAR, target: '#prev', expect: { 'flex-direction': 'row-reverse' } },

  // ── THE DRAWERS: the next-stage block and the playback panel (setDrawerOpen) ───────────────────
  // Both open through the Configure form's own primitive, at its 340 ms, with its exact transition.
  { desc: 'the collapsed resting state is the .cs.ccollapsed recipe, shared by BOTH opening blocks',
    body: ASSEMBLE, attrs: SIDEBAR, target: '#pvNext', expect: { height: '0px', 'margin-bottom': '0px', opacity: '0', 'overflow-y': 'hidden' } },
  { desc: 'the collapsed resting state is the .cs.ccollapsed recipe, shared by BOTH opening blocks (the playback panel)',
    body: ASSEMBLE, attrs: SIDEBAR, target: '#pvDrawer', expect: { height: '0px', 'margin-bottom': '0px', opacity: '0', 'overflow-y': 'hidden' } },
  ...([['#pvNext', ASSEMBLE, undefined], ['#cfgSel .cs', CONFIGURE, [['#cfgSel', CFG_FORM]] as const]] as const).map(([target, body, fill]): Row => ({
    desc: 'the next-stage drawer runs the Configure option rows\' exact transition (height, margin-bottom, opacity, same curves and durations): ' + target,
    also: ['both the next-stage drawer and the Configure option row spell a transition'],
    body, attrs: SIDEBAR, ...(fill ? { fill } : {}), target,
    expect: { 'transition-property': 'height, margin-bottom, opacity', 'transition-duration': '0.3s, 0.3s, 0.26s',
      'transition-timing-function': 'cubic-bezier(0.4, 0, 0.2, 1), cubic-bezier(0.4, 0, 0.2, 1), ease' } })),
  // ON A PHONE AND BESIDE A SHORT SIDEBAR THE SAME TILE IS LAID OUT AS A ROW: what sat under the thumbnail in the
  // column form sits next to it instead, beside a 137px cover (103px tall at the tile's own 4:3).
  { desc: 'on a phone the cover is a 137px track, 103px tall',
    also: ['the tile is a row: cover on the left, the very same caption beside it', 'the tile is a row: cover on the left, the same caption beside it',
      'and the cover reads its ratio width -> height, or the row height comes back through it as the width', 'the cover takes width from its track and height from its ratio'],
    html: 'dev-touch', body: ASSEMBLE, attrs: PHONE, fill: [['#pvNext', stageTile('ready', 6)]], target: '#pvNext .btile .cover',
    expect: { width: '137px', height: /^102\.7\d*px$/, 'min-width': '0px', 'align-self': 'start', 'border-bottom-width': '0px' } },
  { desc: 'and beside a sidebar too short for the cluster strip',
    body: ASSEMBLE, attrs: { ...SIDEBAR, 'data-corner-slot': 'header' }, fill: [['#pvNext', stageTile('ready', 6)]], target: '#pvNext .btile .cover', expect: { width: '137px' } },
  { desc: 'a tall sidebar and a tablet\'s bottom bar keep the column tile',
    html: 'dev-touch', body: ASSEMBLE, attrs: { ...BOTTOMBAR, 'data-device': 'tablet' }, fill: [['#pvNext', stageTile('ready', 6)]], target: '#pvNext .btile', expect: { display: 'flex' } },
  // THE COMPACT ROW, as the reference draws it: the 26px numeral, the 15px/600 name over an 11px tabular line of the
  // step count and the parts count, no description and no Play foot, and the row the cover's own height.
  { desc: 'the compact row is the cover\'s height: the numeral, the name and one steps-and-parts line beside it',
    html: 'dev-touch', body: ASSEMBLE, attrs: PHONE, fill: [['#pvNext', stageTile('ready', 6)]], target: '#pvNext .btile', expect: { height: /^104\.7\d*px$/, 'border-top-left-radius': '16px' } },
  { desc: 'the numeral is 26px',
    html: 'dev-touch', body: ASSEMBLE, attrs: PHONE, fill: [['#pvNext', stageTile('ready', 6)]], target: '#pvNext .btile .nm .ix', expect: { 'font-size': '26px', 'font-weight': '500', 'margin-right': '12px' } },
  { desc: 'the name is 15px/600, the section size',
    html: 'dev-touch', body: ASSEMBLE, attrs: PHONE, fill: [['#pvNext', stageTile('ready', 6)]], target: '#pvNext .btile .nm .gname', expect: { 'font-size': '15px', 'font-weight': '600' } },
  { desc: 'the step count leaves the cover for the 11px tabular line under the name',
    html: 'dev-touch', body: ASSEMBLE, attrs: PHONE, fill: [['#pvNext', stageTile('ready', 6)]], target: '#pvNext .btile .chip',
    expect: { position: 'static', 'font-size': '11px', 'font-weight': '400', 'font-variant-numeric': 'tabular-nums', 'text-transform': 'none', 'background-color': C.clear, 'border-top-width': '0px', color: C.low } },
  { desc: 'and the parts count follows it after a middle dot',
    html: 'dev-touch', body: ASSEMBLE, attrs: PHONE, fill: [['#pvNext', stageTile('ready', 6)]], target: '#pvNext .btile .facts', pseudo: '::before', expect: { content: '"\u00a0\u00b7\u00a0"' } },
  ...(['.meta', '.pv'] as const).map((part): Row => ({
    desc: 'the compact row drops ' + (part === '.meta' ? 'the description' : 'the Play foot'),
    html: 'dev-touch', body: ASSEMBLE, attrs: PHONE, fill: [['#pvNext', stageTile('ready', 6)]], target: '#pvNext .btile ' + part, expect: { display: 'none' } })),
  // a locked next stage's line opens with Locked in the tile's own words (builder/reader-stages.ts)
  { desc: 'a locked next stage adds no Locked of its own in CSS',
    html: 'dev-touch', body: ASSEMBLE, attrs: PHONE, fill: [['#pvNext', stageTile('seqlocked', 6)]], target: '#pvNext .btile.seqlocked .chip', pseudo: '::before',
    expect: { content: 'none' } },
  { desc: 'and its cover keeps the picker\'s locked grey',
    html: 'dev-touch', body: ASSEMBLE, attrs: PHONE, fill: [['#pvNext', stageTile('seqlocked', 6)]], target: '#pvNext .btile.seqlocked .cover', expect: { filter: 'grayscale(0.4) brightness(0.84)' } },
  { desc: 'and a tall sidebar keeps the description and the Play foot',
    body: ASSEMBLE, attrs: SIDEBAR, fill: [['#pvNext', stageTile('ready', 6)]], target: '#pvNext .btile .pv', expect: { display: 'grid' } },
  { desc: 'and the rail stays on the cover\'s foot in a row, as the picker tile has it',
    html: 'dev-touch', body: ASSEMBLE, attrs: PHONE, fill: [['#pvNext', stageTile('ready', 6)]], target: '#pvNext .btile .cover .bar',
    expect: { bottom: '0px', 'box-shadow': 'rgba(0, 0, 0, 0.55) 0px 1px 0px 0px inset, rgba(0, 0, 0, 0.55) 0px -1px 3px 0px' } },
  // AT THE END OF A STAGE nothing leaves the island: the head and the list keep their place and the block sits on the
  // foot, on every placement, or is scrolled to where the body has no room for it.
  // The short sidebar is a landscape phone's: the bottom bar is disqualified there and the cluster goes to the header.
  ...([['sidebar', 'dev-pointer', SIDEBAR], ['short sidebar', 'dev-touch', { ...SIDEBAR, 'data-device': 'mobile', 'data-corner-slot': 'header' }], ['bottombar', 'dev-touch', PHONE]] as const).flatMap(([placement, html, attrs]): Row[] => {
    return [
      { desc: 'at the end of a stage the head stays (' + placement + ')',
        html, body: ASSEMBLE, attrs, mark: [['#pvIsland', 'nextopen']], target: '#pvHead', expect: { height: /^[1-9][\d.]*px$/, opacity: '1' } },
      { desc: 'and so does the parts list (' + placement + ')',
        html, body: ASSEMBLE, attrs, fill: [['#pvTrackList', TRACK]], mark: [['#pvIsland', 'nextopen'], ['#pvTracker', 'on'], ['#pvDesc', 'on']], target: '#pvTracker',
        expect: { height: /^[1-9][\d.]*px$/, opacity: '1' } },
      { desc: 'rule and all, the hairline after its label (' + placement + ')',
        html, body: ASSEMBLE, attrs, fill: [['#pvTrackList', TRACK]], mark: [['#pvIsland', 'nextopen'], ['#pvTracker', 'on'], ['#pvDesc', 'on']], target: '#pvTrackKicker', pseudo: '::after',
        expect: { height: '1px' } },
      { desc: 'and so do the active callouts (' + placement + ')',
        html, body: ASSEMBLE, attrs, fill: [['#pvInstalls', LEGEND]], mark: [['#pvIsland', 'nextopen'], ['#pvInstalls', 'on']], target: '#pvInstalls',
        expect: { height: /^[1-9][\d.]*px$/, opacity: '1' } },
      { desc: 'and so does the step description (' + placement + ')',
        html, body: ASSEMBLE, attrs, fill: [['#pvDesc', 'Square the frame first.']], mark: [['#pvIsland', 'nextopen'], ['#pvDesc', 'on']], target: '#pvDesc',
        expect: { height: /^[1-9][\d.]*px$/, opacity: '1' } },
    ];
  }),
  ...(['sidebar', 'bottombar'] as const).map((placement): Row => ({
    desc: 'the open block sits on the foot (' + placement + ')',
    // the bottom bar is a phone's, where the row tile is short enough to leave room above it
    html: placement === 'sidebar' ? 'dev-pointer' : 'dev-touch', body: ASSEMBLE, attrs: placement === 'sidebar' ? SIDEBAR : PHONE, fixture: SHELL_NEXT_OPEN, fill: [['#pvNext', '<div class="island-kicker t-kicker">Next stage</div>' + stageTile('ready', 6)]],
    mark: [['#pvIsland', 'nextopen']], target: '#pvNext', expect: { 'margin-top': /^[1-9][\d.]*px$/ } })),
  { desc: 'the "Next stage" kicker is the accent page kicker, with no rule over it, 10px over the tile',
    body: ASSEMBLE, attrs: SIDEBAR, fill: [['#pvNext', '<div class="island-kicker t-kicker">Next stage</div>' + stageTile('ready', 6)]], target: '#pvNext > .island-kicker',
    expect: { 'font-size': '11px', 'font-weight': '600', 'text-transform': 'uppercase', 'letter-spacing': '1.54px', color: C.accent, 'margin-top': '0px', 'padding-top': '0px', 'border-top-width': '0px' } },
  { desc: 'and the tile is 10px under it',
    body: ASSEMBLE, attrs: SIDEBAR, fill: [['#pvNext', '<div class="island-kicker t-kicker">Next stage</div>' + stageTile('ready', 6)]], target: '#pvNext .btile', expect: { 'margin-top': '10px' } },

  // ── THE PARTS TRACKER (builder/app-tracker.ts trackerRowEl) ────────────────────────────────────
  // A ROW IS A BULLETED LINE OF TWO CELLS: a bulleted list, with the part counts (2x, 5x and so on)
  // in a different font, not bold. The name keeps the callout's 16px; the count is the marker -
  // accent, the app's one mono face, normal weight, right-aligned tabular figures in a FIXED column,
  // because separate <li> grids cannot share a track.
  // REWRITTEN: the WEIGHT changed, 600 to 400. The row used to carry the callout weight as well as the
  // callout size, so the callout line and the list were both 16/600 and five rows of white bold beat the
  // one purple line above them. The row is regular now and the callout name is the only 600 left in the
  // reading column; the size, the colour and the grid are exactly as they were.
  { desc: 'a row is a two-cell line at the regular weight, and the row carries one fixed line-height for its mixed metrics',
    also: ['the count itself is the bullet: one marker per row, stated on the row', 'and the count-as-bullet grid is the row own layout'],
    body: ASSEMBLE, attrs: SIDEBAR, fill: [['#pvTrackList', TRACK]], mark: [['#pvTracker', 'on']], target: '#pvTrackList .pvtrack-row:not(.pvtrack-landed)',
    expect: { display: 'grid', 'align-items': 'baseline', 'column-gap': '9px', color: C.txt, 'font-weight': '400', 'font-size': '13px', 'line-height': '22px',
      'grid-template-columns': /^26px [\d.]+px$/ } },
  { desc: 'the count is the different, non-bold, accent-coloured face with uniform-width figures aligned from the ones column, on a line box tight enough that a row does not change height when it gains a count',
    also: ['and the count carries the accent'],
    body: ASSEMBLE, attrs: SIDEBAR, fill: [['#pvTrackList', TRACK]], mark: [['#pvTracker', 'on']], target: '#pvTrackList .pvtrack-row .pvtrack-n',
    expect: { color: C.accent, 'font-weight': '400', 'font-size': '14px', 'line-height': '14px', 'font-family': BUILDER_MONO, 'font-variant-numeric': 'lining-nums tabular-nums', 'text-align': 'right' } },
  { desc: 'the multiplier column is one fixed width declared on the list, so the counts line up across rows',
    body: ASSEMBLE, attrs: SIDEBAR, target: '#pvTrackList', expect: { '--pvtrack-count-w': '26px' } },
  { desc: 'the glyph is a small muted mark beside the name',
    body: ASSEMBLE, attrs: SIDEBAR, fill: [['#pvTrackList', TRACK]], mark: [['#pvTracker', 'on']], target: '#pvTrackList .pvtrack-link',
    expect: { display: 'inline-block', width: '12px', height: '12px', 'margin-left': '6px', 'vertical-align': '-1px', color: C.muted } },
  { desc: 'a row a step just landed wears the accent tint that fades out, reaching 4px past the row',
    body: ASSEMBLE, attrs: SIDEBAR, fill: [['#pvTrackList', TRACK]], mark: [['#pvTracker', 'on']], target: '#pvTrackList .pvtrack-landed',
    expect: { 'animation-name': 'pvtrack-landed', 'animation-duration': '1.6s', 'animation-fill-mode': 'both', 'border-top-left-radius': '8px', position: 'static', transform: 'none' } },
  { desc: 'a listed row glides to its new place over 180ms',
    body: ASSEMBLE, attrs: SIDEBAR, fill: [['#pvTrackList', TRACK]], mark: [['#pvTracker', 'on']], target: '#pvTrackList .pvtrack-glide',
    expect: { 'transition-property': 'transform', 'transition-duration': '0.18s', 'transition-timing-function': 'cubic-bezier(0.2, 0.7, 0.2, 1)' } },
  { desc: 'a row at rest carries no transition, so a repaint never animates',
    body: ASSEMBLE, attrs: SIDEBAR, fill: [['#pvTrackList', TRACK]], mark: [['#pvTracker', 'on']], target: '#pvTrackList .pvtrack-row:not(.pvtrack-glide)',
    expect: { 'transition-duration': '0s' } },
  { desc: 'the parts list is one column even where the frame finds room for two',
    body: ASSEMBLE, attrs: { ...BOTTOMBAR, 'data-island-columns': 'two' }, fill: [['#pvTrackList', TRACK]], mark: [['#pvTracker', 'on']],
    target: '#pvTrackList', expect: { display: 'block', 'grid-template-columns': 'none' } },
  // ONE CATEGORY LABEL, WORN BY BOTH SURFACES in exactly the same way: the home page's hairline
  // pill tag, never a filled chip, which would compete with the count beside it.
  { desc: 'and it is the hairline pill tag, never a filled chip, which would compete with the count beside it',
    body: ASSEMBLE, attrs: SIDEBAR, fill: [['#pvTrackList', TRACK]], mark: [['#pvTracker', 'on']], target: '#pvTrackList .pvtrack-cat',
    expect: { 'border-top-width': '1px', 'border-top-style': 'solid', 'border-top-color': C.lineStrong, 'border-top-left-radius': '999px', color: C.muted, 'font-size': '11px', 'font-weight': '400', 'text-transform': 'none', 'background-color': C.clear } },
  // WHERE A PART COMES FROM IS ALWAYS SHOWN: a one-category BOM keeps its category head, and a
  // tracker whose rows share one origin keeps every row's tag.
  { desc: 'a one-category BOM still names its category',
    body: BUILDER + ' deliv', fill: [['#bomTable', '<details class="bomcat" open><summary><span class="bcname">Parts</span><span class="bccount">7</span></summary><table class="bom"><tbody></tbody></table></details>']],
    target: '#bomTable .bomcat > summary', expect: { display: 'grid' } },
  { desc: 'and a tracker whose rows share one origin still tags every row',
    body: ASSEMBLE, attrs: SIDEBAR, fill: [['#pvTrackList', TRACK]], target: '#pvTrackList .pvtrack-cat', expect: { display: 'inline-block' } },
  { desc: 'and it is the hairline pill tag, never a filled chip (the BOM group header)',
    body: BUILDER + ' deliv', fill: [['#bomTable', BOM_CAT]], target: '#bomTable .bomcat .bcname',
    expect: { 'border-top-width': '1px', 'border-top-style': 'solid', 'border-top-color': C.lineStrong, 'border-top-left-radius': '999px', color: C.muted, 'font-size': '11px', 'font-weight': '400', 'text-transform': 'none', 'background-color': C.clear } },

  // ── DOWNLOAD: two columns, and the zip is its own card ─────────────────────────────────────────
  // 816 + 404 + the 16 gap IS the 1236 the column already was, so nothing outside this page moves.
  { desc: 'the content column becomes two, and still adds up to what it was',
    viewport: [1400, 900], body: BUILDER + ' deliv', target: '#delivBody', expect: { display: 'grid', 'grid-template-columns': '816px 404px', 'column-gap': '16px', 'align-items': 'start' } },
  // The action is the primitive the Configure island ends on: the 42px lit pill, set in from the card's edges.
  { desc: 'the action is the 42px standalone pill Done is, set in from the card',
    body: BUILDER + ' deliv', target: '#dlPkg', expect: { 'border-top-width': '0px', 'border-left-width': '0px', 'border-bottom-width': '0px', 'border-top-left-radius': '999px', height: '42px', 'margin-left': '15px', 'margin-right': '15px' } },
  { desc: 'the anchor becomes a row of two things rather than an svg dropped on a text baseline',
    body: BUILDER + ' deliv', fill: [['#bomTable', '<table class="bom"><tbody><tr><td><a href="#x">Source<svg width="12" height="12"></svg></a></td></tr></tbody></table>']],
    target: '#bomTable table.bom a', expect: { display: 'inline-flex', 'align-items': 'center', 'column-gap': '6px' } },
  // THE TICK COLUMN (the packaged sheet): the box leads the row in a column as wide as the chevron's, and the name,
  // its links and the count keep their places beside it. The box is the choice row's own mark, not a native widget.
  { desc: 'a ticked row is four columns: the tick, the name, the count, the chevron',
    body: BUILDER + ' deliv', fill: [['#bomTable', BOM_TICKS]], target: '#tickRow',
    expect: { display: 'grid', 'grid-template-columns': /^16px [\d.]+px [\d.]+px 16px$/, 'column-gap': '12px', 'padding-left': '15px' } },
  { desc: 'the tick leads, on the name\'s first line',
    body: BUILDER + ' deliv', fill: [['#bomTable', BOM_TICKS]], target: '#tickRow td.bomtick', expect: { 'grid-column-start': '1', 'grid-row-start': '1', height: '20px' } },
  { desc: 'the name sits beside it',
    body: BUILDER + ' deliv', fill: [['#bomTable', BOM_TICKS]], target: '#tickRow td:nth-child(3)', expect: { 'grid-column-start': '2', 'grid-row-start': '1' } },
  { desc: 'its links wrap under the name, not under the tick',
    body: BUILDER + ' deliv', fill: [['#bomTable', BOM_TICKS]], target: '#tickRow td.filescell', expect: { 'grid-column-start': '2', 'grid-row-start': '2' } },
  { desc: 'and the count keeps its column beside the chevron',
    body: BUILDER + ' deliv', fill: [['#bomTable', BOM_TICKS]], target: '#tickRow td.qty', expect: { 'grid-column-start': '3', color: C.accent } },
  { desc: 'the box is the choice mark: 13px, the mark edge on the pressed fill',
    body: BUILDER + ' deliv', fill: [['#bomTable', BOM_TICKS]], target: '#tickRow .chrome-choice-mark',
    expect: { width: '13px', height: '13px', 'border-top-color': 'rgba(255, 255, 255, 0.34)', 'background-color': 'rgb(24, 24, 24)', 'border-top-left-radius': '3px' } },
  { desc: 'inside a 36px target a finger can hit',
    body: BUILDER + ' deliv', fill: [['#bomTable', BOM_TICKS]], target: '#tickRow .chrome-tick', expect: { width: '36px', height: '36px', cursor: 'pointer' } },
  { desc: 'the native box stays in the page for the keyboard and the screen reader, hidden as a choice row hides its radio',
    body: BUILDER + ' deliv', fill: [['#bomTable', BOM_TICKS]], target: '#tickRow .chrome-choice-native', expect: { position: 'absolute', opacity: '0', width: '1px' } },
  { desc: 'ticked, it fills in the primary with the chosen ring',
    body: BUILDER + ' deliv', fill: [['#bomTable', BOM_TICKS]], target: '#tickDone .chrome-choice-mark',
    expect: { 'background-color': C.primary, 'border-top-color': C.accent, 'box-shadow': 'rgba(217, 217, 217, 0.16) 0px 0px 0px 3px' } },
  { desc: 'and draws its check in the lit ink',
    body: BUILDER + ' deliv', fill: [['#bomTable', BOM_TICKS]], target: '#tickDone .chrome-choice-mark', pseudo: '::after', expect: { position: 'absolute', 'background-color': C.onPrimary } },
  { desc: 'a chosen choice row keeps the same mark',
    body: BUILDER + ' deliv', fill: [['#bomTable', '<button type="button" class="chrome-choice on marked" id="choiceOn"><span class="chrome-choice-mark"></span></button>']],
    target: '#choiceOn .chrome-choice-mark', expect: { width: '13px', 'background-color': C.primary, 'border-top-color': C.accent, 'box-shadow': 'rgba(217, 217, 217, 0.16) 0px 0px 0px 3px' } },
  // THE PACKAGED SHEET IS A DOCUMENT: the shell lets go of the viewport so the page scrolls and prints whole, the
  // choices wrap rather than clip, and the lockup fits a phone.
  { desc: 'on the sheet the page scrolls, not the panel',
    html: 'dev-pointer pkgsheet', body: BUILDER + ' deliv', target: '#delivPanel', expect: { position: 'static', 'overflow-y': 'visible' } },
  { desc: 'and the document is as tall as what it holds',
    html: 'dev-pointer pkgsheet', body: BUILDER + ' deliv', target: 'body', expect: { 'overflow-y': 'visible' } },
  { desc: 'the sheet\'s choices wrap, every value whole',
    html: 'dev-pointer pkgsheet', body: BUILDER + ' deliv', fill: [['#delivPanel', '<div class="build-choice-strip" id="sheetStrip" style="--strip-cols: 9"><span class="build-choice-cell" id="sheetCell"><b>Size</b><span>250 x 250 mm</span></span></div>']],
    target: '#sheetStrip', expect: { display: 'flex', 'flex-wrap': 'wrap' } },
  { desc: 'a row whose file did not download reads muted',
    body: BUILDER + ' deliv', fill: [['#bomTable', BOM_CAT]], target: '#bomTable tr.pkgmissing td.filescell a', expect: { color: C.muted } },
  // THE BILL OF MATERIALS HAS ONE LEFT EDGE (layout G): every row is name, count, chevron on the card's inner pad,
  // ruled above, the count in the accent at the row's own size, no arrow between the count and the name.
  { desc: 'a parts row is three columns on the card\'s inner pad: name, count, a 16px chevron column',
    body: BUILDER + ' deliv', fill: [['#bomTable', BOM_G]], target: '#bomShut',
    expect: { display: 'grid', 'grid-template-columns': /^[\d.]+px [\d.]+px 16px$/, 'column-gap': '12px', 'padding-left': '15px', 'padding-right': '15px', 'padding-top': '10px', 'padding-bottom': '10px' } },
  { desc: 'the name starts the row and the count follows it, in the accent at the row\'s own size',
    body: BUILDER + ' deliv', fill: [['#bomTable', BOM_G]], target: '#bomShut td.qty',
    expect: { 'grid-column-start': '2', color: C.accent, 'font-size': '13px', 'line-height': '20px', 'font-variant-numeric': 'tabular-nums', 'font-family': BUILDER_MONO } },
  { desc: 'the name cell is the first column',
    body: BUILDER + ' deliv', fill: [['#bomTable', BOM_G]], target: '#bomShut td:nth-child(2)', expect: { 'grid-column-start': '1', 'padding-left': '0px' } },
  { desc: 'no arrow sits between the count and the name: the chevron is the row\'s far end, turned down while shut',
    body: BUILDER + ' deliv', fill: [['#bomTable', BOM_G]], target: '#bomShut .bomtoggle', pseudo: '::before',
    expect: { position: 'absolute', right: '15px', width: '16px', height: '16px', 'background-color': C.accent, transform: 'matrix(0, 1, -1, 0, 0, -8)' } },
  { desc: 'and turned up while open',
    body: BUILDER + ' deliv', fill: [['#bomTable', BOM_G]], target: '#bomOpen .bomtoggle', pseudo: '::before', expect: { transform: 'matrix(0, -1, 1, 0, 0, -8)' } },
  { desc: 'the part row opens from anywhere on it, so it says so with its cursor',
    body: BUILDER + ' deliv', fill: [['#bomTable', BOM_G]], target: '#bomShut', expect: { cursor: 'pointer' } },
  { desc: 'rows are ruled above, not their cells below',
    body: BUILDER + ' deliv', fill: [['#bomTable', BOM_G]], target: '#bomPlain', expect: hairline('top') },
  { desc: 'and a cell carries no rule of its own',
    body: BUILDER + ' deliv', fill: [['#bomTable', BOM_G]], target: '#bomPlain td.qty', expect: { 'border-bottom-width': '0px' } },
  { desc: 'an open row and its drawer share one faint accent wash, the name at 600',
    body: BUILDER + ' deliv', fill: [['#bomTable', BOM_G]], target: '#bomOpen .bomtoggle', expect: { 'font-weight': '600' } },
  { desc: 'the open row is washed',
    body: BUILDER + ' deliv', fill: [['#bomTable', BOM_G]], target: '#bomOpen', expect: { 'background-color': 'rgba(250, 250, 250, 0.06)' } },
  { desc: 'the drawer is washed and opens inside the same rule',
    body: BUILDER + ' deliv', fill: [['#bomTable', BOM_G]], target: '#bomDrawer', expect: { 'background-color': 'rgba(250, 250, 250, 0.06)', 'border-top-width': '0px', 'padding-left': '15px', 'padding-bottom': '16px' } },
  { desc: 'on a wide card the part turns at the left in a 240px framed well at the covers\' 4:3, under the name',
    viewport: [1400, 900], body: BUILDER + ' deliv', fill: [['#bomTable', BOM_G]], target: '#bomDrawer .bomdrawer-preview',
    expect: { width: '240px', height: '180px', 'grid-column-start': '1', 'border-top-left-radius': '12px', 'border-top-width': '1px' } },
  { desc: 'the words run beside the well',
    viewport: [1400, 900], body: BUILDER + ' deliv', fill: [['#bomTable', BOM_G]], target: '#bomDrawer .bomdrawer-in', expect: { 'grid-template-columns': /^240px [\d.]+px$/, 'column-gap': '20px' } },
  { desc: 'on a phone the well keeps its place beside the words, at its 140px floor',
    viewport: [390, 844], body: BUILDER + ' deliv', fill: [['#bomTable', BOM_G]], target: '#bomDrawer .bomdrawer-preview',
    expect: { 'grid-column-start': '1', 'grid-row-start': '1', width: '140px', height: '105px' } },
  { desc: 'a part\'s file links wrap under its name, on the same edge',
    body: BUILDER + ' deliv', fill: [['#bomTable', BOM_G]], target: '#bomFiles td.filescell', expect: { 'grid-column-start': '1', 'grid-row-start': '2', 'text-align': 'left' } },
  { desc: 'a category head is the same three columns: tag, count, chevron',
    body: BUILDER + ' deliv', fill: [['#bomTable', BOM_G]], target: '#bomTable .bomcat > summary',
    expect: { display: 'grid', 'grid-template-columns': /^[\d.]+px [\d.]+px 16px$/, 'line-height': '20px', 'padding-left': '15px' } },
  { desc: 'its chevron is at the far end, turned up while the category is open',
    body: BUILDER + ' deliv', fill: [['#bomTable', BOM_G]], target: '#bomTable .bomcat > summary', pseudo: '::before',
    expect: { 'grid-column-start': '3', 'font-size': '10px', transform: 'matrix(0, -1, 1, 0, 0, 0)' } },
  { desc: 'its count is 12px in the low ink',
    body: BUILDER + ' deliv', fill: [['#bomTable', BOM_G]], target: '#bomTable .bomcat .bccount', expect: { 'font-size': '12px', 'font-weight': '400', color: C.low } },
  { desc: 'a BOM subgroup is ruled above and wears no wash',
    body: BUILDER + ' deliv', fill: [['#bomTable', BOM_G]], target: '#bomShop', expect: { ...hairline('top'), 'background-color': C.clear } },
  { desc: 'its head is the category head grid on the card inner pad, with no wash',
    body: BUILDER + ' deliv', fill: [['#bomTable', BOM_G]], target: '#bomShop > summary',
    expect: { display: 'grid', 'grid-template-columns': /^[\d.]+px [\d.]+px 16px$/, 'padding-top': '10px', 'padding-bottom': '10px', 'padding-left': '15px', 'padding-right': '15px', 'background-color': C.clear } },
  { desc: 'its name leads in the accent ink, 11px uppercase on a 16px line',
    body: BUILDER + ' deliv', fill: [['#bomTable', BOM_G]], target: '#bomShop .bomshop-name',
    expect: { 'grid-column-start': '1', color: C.accent, 'font-size': '11px', 'font-weight': '600', 'text-transform': 'uppercase', 'line-height': '16px' } },
  { desc: 'its chevron sits in the third column, turned up while the subgroup is open',
    body: BUILDER + ' deliv', fill: [['#bomTable', BOM_G]], target: '#bomShop > summary', pseudo: '::before',
    expect: { 'grid-column-start': '3', transform: 'matrix(0, -1, 1, 0, 0, 0)' } },
  { desc: 'and turned down while it is shut',
    body: BUILDER + ' deliv', fill: [['#bomTable', BOM_G]], target: '#bomShopShut > summary', pseudo: '::before',
    expect: { 'grid-column-start': '3', transform: 'matrix(0, 1, -1, 0, 0, 0)' } },
  { desc: 'on a phone a BOM subgroup head keeps the card inner pad and no wash, in two columns',
    viewport: [390, 844], body: BUILDER + ' deliv', fill: [['#bomTable', BOM_G]], target: '#bomShop > summary',
    expect: { 'grid-template-columns': /^[\d.]+px 16px$/, 'padding-top': '10px', 'padding-bottom': '10px', 'padding-left': '15px', 'padding-right': '15px', 'background-color': C.clear } },
  { desc: 'its count stacks under the name on the same left edge',
    viewport: [390, 844], body: BUILDER + ' deliv', fill: [['#bomTable', BOM_G]], target: '#bomShop > summary > .bccount',
    expect: { 'grid-column-start': '1', 'grid-row-start': '2', 'justify-self': 'start' } },
  { desc: 'and its chevron keeps the second column',
    viewport: [390, 844], body: BUILDER + ' deliv', fill: [['#bomTable', BOM_G]], target: '#bomShop > summary', pseudo: '::before',
    expect: { 'grid-column-start': '2' } },
  { desc: 'licence rows are ruled above',
    body: BUILDER + ' about', fill: [['#aboutLicences', ABOUT_LICENCES]], target: '#licRow2', expect: hairline('top') },
  { desc: 'version rows are ruled above, the number in the accent at 11px',
    body: BUILDER + ' about', fill: [['#aboutVersions', ABOUT_VERSIONS]], target: '#verRow', expect: { ...hairline('top'), 'padding-left': '15px', 'font-size': '13px' } },
  { desc: 'the editor\'s touch rows keep their 14px',
    html: 'dev-touch', body: EDITOR, fixture: '<section class="delivsec" style="width:900px">' + BOM_G + '</section>', target: '#bomPlain td.qty', expect: { 'font-size': '14px' } },
  // AN OPEN ROW'S DRAWER READS AT THE ROW'S OWN SIZE: 13/18 on a pointer (14/20 on touch, the device rows), its link notes at 12px.
  { desc: 'the drawer\'s description reads at the row\'s own size and line',
    body: BUILDER + ' deliv', fill: [['#bomTable', BOM_G]], target: '#bomDrawer .bomdrawer-desc', expect: { 'font-size': '13px', 'line-height': '20px', color: C.muted } },
  { desc: 'and so do its links, their notes at 12px',
    body: BUILDER + ' deliv', fill: [['#bomTable', BOM_G]], target: '#bomLink', expect: { 'font-size': '13px', 'line-height': '20px' } },
  { desc: 'a link note is 12px in the low ink',
    body: BUILDER + ' deliv', fill: [['#bomTable', BOM_G]], target: '#bomLink .bomdrawer-meta', expect: { 'font-size': '12px', color: C.low } },
  { desc: 'the bill of materials counts in the regular weight',
    body: BUILDER + ' deliv', target: '#bomCount', expect: { 'font-weight': '400', 'font-size': '12px', color: C.low } },
  { desc: 'the other cards count at 500',
    body: BUILDER + ' deliv', target: '#pkgCount', expect: { 'font-weight': '500' } },
  { desc: 'the card count ends where the category counts end',
    body: BUILDER + ' deliv', fill: [['#bomTable', BOM_G]], target: '#bomSec > .delivhead h3', expect: { 'padding-right': '28px' } },
  { desc: 'About\'s source and licence links stay on their rows: only the Download BOM moves its links into drawers',
    body: BUILDER + ' about', fill: [['#aboutLicences', ABOUT_LICENCES]], target: '#licRow td.filescell', expect: { display: 'flex' } },
  { desc: 'and About\'s licences, the same category rows, end their count on the same column',
    body: BUILDER + ' about', fill: [['#aboutLicences', ABOUT_LICENCES]], target: '#licSec > .delivhead h3', expect: { 'padding-right': '28px' } },
  { desc: 'a card without category rows ends its count on its own edge',
    body: BUILDER + ' deliv', target: '#pkgSec > .delivhead h3', expect: { 'padding-right': '0px' } },
  // THE EDITOR KEEPS ITS TABLE: count first, cells ruled below.
  // THE PACKAGE CARD ENDS IN A FLUSH LIT FOOT.
  { desc: 'the package action is 42px, lit, its label in the lit ink at 14px/600',
    body: BUILDER + ' deliv', target: '#dlPkg', expect: { height: '42px', 'background-image': 'linear-gradient(rgb(224, 224, 224), rgb(208, 208, 208))',
      'box-shadow': 'rgba(255, 255, 255, 0.18) 0px 1px 0px 0px inset', color: C.onPrimary, 'font-size': '14px', 'font-weight': '600' } },

  // ── THE ISLANDS HAVE NO CARD, the Introduction's prose island included ──────────────────────────
  ...([['#introCol', BUILDER + ' intro'], ['#pvIsland', ASSEMBLE], ['#cfgBar', CONFIGURE]] as const).map(([target, body]): Row => ({
    desc: 'what the island omits is the card: no fill, no hairline, no radius, no shadow (' + target + ')',
    body, attrs: SIDEBAR, target,
    expect: { 'background-color': C.clear, ...noBorder, 'border-top-left-radius': '0px', 'box-shadow': 'none' } })),
  { desc: 'the page is transparent over the scene',
    body: BUILDER + ' intro', attrs: SIDEBAR, target: '#introPanel', expect: { 'background-color': C.clear } },

  // ── THE CONFIGURE FORM: the stepper is in the fused-well family (core/config-ui.ts) ────────────
  // The buttons read as the same family as a picked option because they are painted with the SAME two
  // values the sliding pill and the tab on it are painted with.
  { desc: 'and the box has no frame of its own inside it',
    body: CONFIGURE, attrs: SIDEBAR, fill: [['#cfgSel', CFG_FORM]], target: '#cfgSel .stepin', expect: { 'background-color': C.clear, ...noBorder } },
  { desc: 'each button is a quiet pill on the tray, the ink an unchosen pill takes, never a filled primary',
    body: CONFIGURE, attrs: SIDEBAR, fill: [['#cfgSel', CFG_FORM]], target: '#stepDown', expect: { 'background-color': C.clear, color: 'rgba(255, 255, 255, 0.62)' } },
  { desc: 'the chosen option is the tray\'s wash, never a fill',
    body: CONFIGURE, attrs: SIDEBAR, fill: [['#cfgSel', CFG_FORM]], target: '#cfgSel .segthumb', expect: { 'background-color': 'rgba(250, 250, 250, 0.2)', 'margin-top': '3px', bottom: '3px' } },
  { desc: 'under the pale accent ink',
    body: CONFIGURE, attrs: SIDEBAR, fill: [['#cfgSel', CFG_FORM]], target: '#cfgSel .seg.fused:not(.stepper) .stab.on', expect: { color: 'rgb(255, 255, 255)' } },
  // the 2px sits between showing pills only: a collapsed pill keeps no gap, so a lone pill is centred in its well
  { desc: 'the tray holds its options 3px in, on a hairline pill',
    body: CONFIGURE, attrs: SIDEBAR, fill: [['#cfgSel', CFG_FORM]], target: '#cfgSel .seg.fused:not(.stepper)',
    expect: { 'padding-top': '3px', 'padding-left': '3px', 'column-gap': '0px', 'border-top-left-radius': '999px', 'background-color': 'rgba(27, 27, 27, 0.72)', ...hairline('top', 'rgba(255, 255, 255, 0.1)') } },
  { desc: 'and its showing pills sit 2px apart',
    body: CONFIGURE, attrs: SIDEBAR, fill: [['#cfgSel', CFG_FORM]], target: '#cfgSel .seg.fused:not(.stepper) .stab:not(.bcollapsed) ~ .stab:not(.bcollapsed)',
    expect: { 'margin-left': '2px' } },
  { desc: 'hover lifts it with a faint white face',
    body: CONFIGURE, attrs: SIDEBAR, fill: [['#cfgSel', CFG_FORM]], target: '#stepDown', state: ['hover'], expect: { 'background-color': 'rgba(255, 255, 255, 0.06)' } },
  { desc: 'a button that cannot move fades its ink, so it cannot read as pressable',
    body: CONFIGURE, attrs: SIDEBAR, fill: [['#cfgSel', CFG_FORM]], target: '#stepUp', expect: { 'background-color': C.clear, color: 'rgba(255, 255, 255, 0.22)' } },

  { desc: 'the neutral lockup paints in --primary-hi at 700 with .11em tracking',
    body: EDITOR, fixture: '<div style="font-size:20px"><span class="lockup">BuildThrough</span></div>', target: '.lockup',
    expect: { color: C.primaryHi, 'font-weight': '700', 'letter-spacing': '2.2px' } },

  // ── THE SHOWROOM (core/showroom.css): the light is aimed at the visible scene ──────────────────
  // The spot and the pool are centred on the visible viewport, not on the whole stage.
  // The scene rectangle here is x 100, y 50, 800 x 400 inside the stage: the spot centres at 500 x 282
  // (.58 down), the pool at 382 (.83), the spot is 496 x 208 (.62 x .52), the pool 464 x 60 (.58 x .15),
  // the glow 544 x 232 (.68 x .58), and the floor shelf spans the scene from y 50, 400 tall.
  { desc: 'the Builder adapter derives every showroom anchor from the scene rectangle',
    also: ['the spot centres on the scene, horizontally'],
    body: EDITOR, vars: { '--scene-x': '100px', '--scene-y': '50px', '--scene-w': '800px', '--scene-h': '400px' },
    fixture: '<div class="stage" style="width:1000px;height:600px;flex:none"><div class="weave"></div><div class="weaveGlow"></div></div>', target: '.stage',
    expect: { 'background-image': 'linear-gradient(0deg, rgba(0, 0, 0, 0.65) 0%, rgba(0, 0, 0, 0.22) 9%, rgba(0, 0, 0, 0) 24%), radial-gradient(464px 60px at 500px 382px, rgba(147, 147, 147, 0.15) 0%, rgba(122, 122, 122, 0.07) 52%, rgba(122, 122, 122, 0) 100%), radial-gradient(at 500px 282px, rgba(0, 0, 0, 0) 30%, rgba(0, 0, 0, 0.45) 68%, rgba(0, 0, 0, 0.82) 100%), radial-gradient(496px 208px at 500px 282px, rgba(147, 147, 147, 0.19) 0%, rgba(122, 122, 122, 0.094) 38%, rgba(122, 122, 122, 0) 72%), linear-gradient(rgb(15, 15, 15) 0%, rgb(9, 9, 9) 54%, rgb(5, 5, 5) 100%)',
      'background-position': '0px 50px, 0% 0%, 0% 0%, 0% 0%, 0% 0%', 'background-size': '100% 400px, auto, auto, auto, auto' } },
  { desc: 'the purple weave is masked by the same moved spotlight',
    body: EDITOR, vars: { '--scene-x': '100px', '--scene-y': '50px', '--scene-w': '800px', '--scene-h': '400px' },
    fixture: '<div class="stage" style="width:1000px;height:600px;flex:none"><div class="weave"></div><div class="weaveGlow"></div></div>', target: '.stage .weaveGlow',
    expect: { 'mask-image': 'radial-gradient(544px 232px at 500px 282px, rgb(0, 0, 0) 0%, rgba(0, 0, 0, 0.72) 46%, rgba(0, 0, 0, 0) 88%)' } },
  // .monolith-showroom sets none of the geometry vars, so every fallback IS what it paints.
  { desc: 'the shared primitive still paints the accepted stage-relative showroom',
    also: ['the base plate and the layer order are unchanged'],
    body: EDITOR, fixture: '<div class="monolith-showroom" style="width:1000px;height:600px"><div class="monolith-showroom__glow"></div></div>', target: '.monolith-showroom',
    expect: { 'background-image': 'linear-gradient(0deg, rgba(0, 0, 0, 0.65) 0%, rgba(0, 0, 0, 0.22) 9%, rgba(0, 0, 0, 0) 24%), radial-gradient(58% 15% at 50% 83%, rgba(147, 147, 147, 0.15) 0%, rgba(122, 122, 122, 0.07) 52%, rgba(122, 122, 122, 0) 100%), radial-gradient(at 50% 58%, rgba(0, 0, 0, 0) 30%, rgba(0, 0, 0, 0.45) 68%, rgba(0, 0, 0, 0.82) 100%), radial-gradient(62% 52% at 50% 58%, rgba(147, 147, 147, 0.19) 0%, rgba(122, 122, 122, 0.094) 38%, rgba(122, 122, 122, 0) 72%), linear-gradient(rgb(15, 15, 15) 0%, rgb(9, 9, 9) 54%, rgb(5, 5, 5) 100%)',
      'background-position': '0px 0px, 0% 0%, 0% 0%, 0% 0%, 0% 0%', 'background-size': '100% 100%, auto, auto, auto, auto' } },
  { desc: 'the purple weave is masked by the same moved spotlight (the shared primitive)',
    body: EDITOR, fixture: '<div class="monolith-showroom" style="width:1000px;height:600px"><div class="monolith-showroom__glow"></div></div>', target: '.monolith-showroom__glow',
    expect: { 'mask-image': 'radial-gradient(68% 58% at 50% 58%, rgb(0, 0, 0) 0%, rgba(0, 0, 0, 0.72) 46%, rgba(0, 0, 0, 0) 88%)' } },

  // ── DIALOGS: room for what they hold ────────────────────────────────────────────────────────────
  { desc: 'the filled-primary type is single-sourced in types.css',
    body: EDITOR, fixture: '<button class="is-primary">Save</button>', target: '.is-primary',
    expect: { 'background-color': C.primary, 'border-top-color': C.primaryHi, color: C.onPrimary } },

  // .delivsec joined the shell when Download became cards instead of bare sections. These
  // surfaces share ONE frame, so the list grows as surfaces join it.
  // (A .bomcat INSIDE a card is a row group, not a second card, so the standalone category is the one pinned.)
  ...(['.btile', '.delivsec'] as const).map((sel): Row => ({
    desc: 'the Builder configurator uses the same neutral Builder panel token: ' + sel,
    body: BUILDER + ' deliv', fill: sel === '.btile' ? [['#buildTiles', stageTile('done')]] : [],
    target: sel === '.delivsec' ? '#bomSec' : '#buildTiles .btile',
    expect: { 'background-color': C.panel } })),
  // The Builder's Configure island has no card (THE INTRODUCTION island, below, and the island rows); the editor's own
  // options panel keeps the shell.
  { desc: 'the editor\'s options panel keeps the same neutral Builder panel token: #cfgBar',
    body: EDITOR + ' config', fixture: '<div class="stage" style="position:relative;width:1280px;height:800px"><div id="cfgBar"></div></div>', target: '#cfgBar',
    expect: { 'background-color': C.panel } },
  { desc: 'the Builder configurator uses the same neutral Builder panel token: .bomcat',
    body: EDITOR, fixture: '<details class="bomcat" open><summary><span class="bcname">Kit</span></summary></details>', target: '.bomcat', expect: { 'background-color': C.panel } },
  // A touch device still gets finger-size targets on the controls that are there.
];

// ── THE DEVICES: the six the design team targets ────────────────────────────────────────────────
// `w` and `h` are the viewport, and the device reports the same panel, so the category the solver reads
// off `screen` is the one named here. `html` is the input class builder.html's pre-paint block gives it:
// a touch device has no fine pointer, so it never gets dev-pointer. Nothing here says where the island
// goes. The device page loads core/island-frame.js and core/island-corner.js and runs their real sync, so
// the placement and the island size follow the solver, and a change to the solver moves these rows.
type DeviceName = 'desktop' | 'laptop' | 'tablet-land' | 'tablet-port' | 'phone-land' | 'phone-port';
interface Device { name: DeviceName; w: number; h: number; html: 'dev-pointer' | 'dev-touch'; category: DeviceCategory }
const DEVICES: readonly Device[] = [
  { name: 'desktop', w: 1440, h: 900, html: 'dev-pointer', category: 'desktop' },
  { name: 'laptop', w: 1280, h: 800, html: 'dev-pointer', category: 'desktop' },
  { name: 'tablet-land', w: 1194, h: 834, html: 'dev-touch', category: 'tablet' },
  { name: 'tablet-port', w: 834, h: 1194, html: 'dev-touch', category: 'tablet' },
  { name: 'phone-land', w: 844, h: 390, html: 'dev-touch', category: 'mobile' },
  { name: 'phone-port', w: 390, h: 844, html: 'dev-touch', category: 'mobile' },
];
function deviceNamed(name: DeviceName): Device {
  const found = DEVICES.find(device => device.name === name);
  if (!found) throw new Error('no device named ' + name);
  return found;
}

// ── THE DEVICE MATRIX: each primitive at each target device ─────────────────────────────────────
// A row runs at a device, not a viewport. It sets the viewport the device has, the input class it has and the
// screen the solver reads, then runs the real frame and corner sync before it measures. So the width-keyed
// @media rules and the device-keyed rules both apply, as they do in the app. An @ prop reads a root attribute
// the solver publishes, because the solver's answer is not a computed style.
// `across` writes one row per device. `base` is what the devices share, and `over` holds only the values a
// device differs on, each with its reason beside it, so a difference reads as a decision and not a copy.
function across(desc: string, target: string, base: Expect, over: Partial<Record<DeviceName, Expect>>,
  shape: Partial<Row>, devices: readonly DeviceName[] = DEVICES.map(device => device.name)): Row[] {
  return devices.map((name): Row => ({ ...shape, desc: desc + ' (' + name + ')', target, device: deviceNamed(name), expect: { ...base, ...over[name] } }));
}
const CHOICE_CELLS = (cells: number): string => Array.from({ length: cells }, (_, i) =>
  '<span class="build-choice-cell" data-axis="a' + i + '"><b>Axis ' + i + '</b><span>Value</span></span>').join('');
// The shell hides the Builder's choice strip until a build has choices. This shows it the way the app does.
const SHELL_CHOICES = SHELL.replace('id="buildChoiceStrip" class="build-choice-strip" aria-label="Current build choices" hidden>',
  'id="buildChoiceStrip" class="build-choice-strip" aria-label="Current build choices">');
if (SHELL_CHOICES === SHELL) throw new Error('the Builder shell no longer hides the choice strip under this markup');
const SHELL_DELIV_CHOICES = SHELL.replace('id="delivChoiceStrip" class="build-choice-strip" aria-label="Current build choices" hidden>',
  'id="delivChoiceStrip" class="build-choice-strip" aria-label="Current build choices">');
if (SHELL_DELIV_CHOICES === SHELL) throw new Error('the Builder shell no longer hides the Download strip under this markup');
// core/chrome.ts shareDialog through dialogFrameHTML, as a string: the head, the body with the link row (and the QR card
// once it is shown), and the foot with Show QR code at the start and Copy link, the primary, at the end. The head's close
// is the only way out, so there is no Done.
const SHARE_DIALOG = (qr: boolean): string => '<div class="dlgback show"><div class="dlg qrdlg" role="dialog" id="udmShare">'
  + '<header class="dialog-head"><div class="dialog-heading"><h2 class="dtitle">Share this build</h2></div><button type="button" class="dialog-close" data-dialog-close aria-label="Close">' + CLOSE_MARK_HTML + '</button></header>'
  + '<div class="dialog-body" role="document"><div class="dmsg">This link opens this exact build: continue the assembly, change the options or download the BOM.</div><div class="qrlink">https://builder.invalid/b/example</div>'
  + '<div class="qrcard' + (qr ? '' : ' qrhidden') + '"></div></div>'
  + '<footer class="dialog-foot"><div class="dacts"><div class="dacts-start">' + (qr ? '' : '<button type="button" class="dbtn dneutral dqr" id="udmQr">Show QR code</button>') + '</div>'
  + '<div class="dacts-end"><button type="button" class="dbtn dok dcopy" id="udmCopy">Copy link</button></div></div></footer></div></div>';
// builder/reader-introduction.ts renderIntroductionPage, as strings: the hero, then a deciding page with its selector,
// then the dots. INTRO_FILL shows the hero, INTRO_DECIDING the deciding page.
const INTRO_PAGES = (on: 0 | 1): string => '<section class="intro-slide intro-hero' + (on === 0 ? ' on' : '') + '" data-page="0"><div class="k t-kicker--page">Example Assembly</div>'
  + '<h1 class="intro-title">Build it</h1><div class="intro-body island-body"><p>Lead paragraph</p><p>Second paragraph</p></div></section>'
  + '<section class="intro-slide' + (on === 1 ? ' on' : '') + '" data-page="1"><div class="k t-kicker--page">01 &middot; Platform</div><h2>Flying or Fixed</h2>'
  + '<div class="intro-body island-body"><div class="intro-paths cfg-selector" role="group" data-axis="platform"><span class="cs clast"><span class="csl">Platform</span>'
  + '<span class="seg fused"><span class="segthumb noanim"></span><button type="button" class="stab">Flying</button><button type="button" class="stab on blast">Fixed</button></span></span></div>'
  + '<p>The platform decides the file family.</p></div></section>'
  + '<nav class="intro-nav" id="introNav">' + [0, 1, 2, 3].map(i => '<button type="button" data-page="' + i + '"' + (i === on ? ' class="on"' : '') + '></button>').join('') + '</nav>';
const INTRO_CTA = '<div class="intro-cta on" id="introCta"><button type="button" class="intro-cta-button" id="introStart">Start</button></div>';
const INTRO_FILL = [['#introPages', INTRO_PAGES(0)], ['#introCol', INTRO_CTA]] as const;
const INTRO_DECIDING = [['#introPages', INTRO_PAGES(1)]] as const;
const DESKTOP_AND_PHONE: readonly DeviceName[] = ['desktop', 'phone-port'];

// THE HEADER. One box at every device: the 44px cluster tray is its tallest control on a pointer and on touch alike,
// so the y inset is (54 - 44) / 2 = 5 everywhere and no header has a rule under it.
// A FLOATING header (Configure, Assemble) takes the scene inset on the left - the page pad on a pointer, 16px on every
// touch device - and the island's content edge on the right: 18px beside a touch sidebar, 16px over a touch bottom bar,
// and the 16px dock inset more on a pointer. The cluster, in the island or in the header, changes neither.
// A PAGE header (the stage picker) takes the page pad on both sides - 22px on a page 980px wide or more, 16px under it -
// less the scrollbar gutter on the right (stated as none here), and its controls take the rest of the floating header's
// right inset as their margin. It spans the screen: no column margins on either side.
const HEADER_BOX = { height: '54px', 'padding-top': '5px', 'padding-bottom': '5px', 'border-bottom-width': '0px' };
const HEADER_OVER: Partial<Record<DeviceName, Expect>> = {
  desktop: { 'padding-left': '22px', 'padding-right': '34px' }, laptop: { 'padding-left': '22px', 'padding-right': '34px' },
  'tablet-land': { 'padding-left': '16px', 'padding-right': '18px' }, 'phone-land': { 'padding-left': '16px', 'padding-right': '18px' },
  'tablet-port': { 'padding-left': '16px', 'padding-right': '16px' }, 'phone-port': { 'padding-left': '16px', 'padding-right': '16px' },
};
const PAGE_WIDE = { 'padding-left': '22px', 'margin-left': '0px' }, PAGE_NARROW = { 'padding-left': '16px', 'margin-left': '0px' };
const BUILD_HEADER_OVER: Partial<Record<DeviceName, Expect>> = {
  desktop: { ...PAGE_WIDE, 'padding-right': '22px' }, laptop: { ...PAGE_WIDE, 'padding-right': '22px' },
  'tablet-land': { ...PAGE_WIDE, 'padding-right': '22px' }, 'tablet-port': { ...PAGE_NARROW, 'padding-right': '16px' },
  'phone-land': { ...PAGE_NARROW, 'padding-right': '16px' }, 'phone-port': { ...PAGE_NARROW, 'padding-right': '16px' },
};
// Its controls' margin is what is left of the floating header's right inset (HEADER_OVER's padding-right) past that pad,
// so they end where the floating headers' controls do on every device.
const BUILD_CORNER_OVER: Partial<Record<DeviceName, Expect>> = {
  desktop: { 'margin-right': '12px' }, laptop: { 'margin-right': '12px' }, 'tablet-land': { 'margin-right': '-4px' },
  'tablet-port': { 'margin-right': '0px' }, 'phone-land': { 'margin-right': '2px' }, 'phone-port': { 'margin-right': '0px' },
};

// THE ISLAND, as the solver places it. Touch is edge to edge with no inset. The solver takes the bottom bar at
// tablet-port and phone-port, and the sidebar at the other four.
const ISLANDS: Record<DeviceName, Expect> = {
  desktop: { width: '380px', height: '868px', top: '16px', right: '16px', bottom: '16px', left: '1044px', '--island-size': '380px', '@data-island-placement': 'sidebar' },
  laptop: { width: '380px', height: '768px', top: '16px', right: '16px', bottom: '16px', left: '884px', '--island-size': '380px', '@data-island-placement': 'sidebar' },
  'tablet-land': { width: '430px', height: '834px', top: '0px', right: '0px', bottom: '0px', left: '764px', '--island-size': '430px', '@data-island-placement': 'sidebar' },
  'tablet-port': { width: '834px', height: '512px', top: '682px', right: '0px', bottom: '0px', left: '0px', '--island-size': '512px', '@data-island-placement': 'bottombar' },
  'phone-land': { width: '390px', height: '390px', top: '0px', right: '0px', bottom: '0px', left: '454px', '--island-size': '390px', '@data-island-placement': 'sidebar' },
  'phone-port': { width: '390px', height: '422px', top: '422px', right: '0px', bottom: '0px', left: '0px', '--island-size': '422px', '@data-island-placement': 'bottombar' },
};

// THE CLUSTER. Its slot is the solver's answer (core/island-corner.ts): the 59px strip sits in the island while it is
// cheap there, and the header takes it once the island is short. One 36px pill for a pointer and a finger alike.
const CLUSTER_POINTER = { width: '36px', height: '36px', 'font-size': '16px', 'background-color': C.clear, color: 'rgba(255, 255, 255, 0.72)', 'border-top-left-radius': '999px' };
const CLUSTERS: Record<DeviceName, Expect> = {
  desktop: CLUSTER_POINTER, laptop: CLUSTER_POINTER,
  'tablet-land': CLUSTER_POINTER, 'tablet-port': CLUSTER_POINTER,
  'phone-land': CLUSTER_POINTER, 'phone-port': CLUSTER_POINTER,
};
const CORNER_ISLAND = { height: '44px', 'padding-left': '3px', 'padding-right': '3px', '@data-corner-slot': 'island' };
const CORNER_HEADER = { height: '44px', 'padding-left': '3px', 'padding-right': '3px', '@data-corner-slot': 'header' };
const CORNERS: Record<DeviceName, Expect> = {
  desktop: CORNER_ISLAND, laptop: CORNER_ISLAND, 'tablet-land': CORNER_ISLAND,
  'tablet-port': CORNER_HEADER, 'phone-land': CORNER_HEADER, 'phone-port': CORNER_HEADER,
};
// The editor's floating reset: 34px on a pointer and 44px on a finger, the same mark at 16px and 18px.

// THE BUTTON FAMILIES at the target devices. No button family takes a separate size on touch.
// The rows below are recorded here as they render, not as a target.
const MATRIX_ROWS: Row[] = [
  // THE HEADERS. The Assemble, Guided Setup and Configure headers each carry the one box.
  ...across('the Assemble header keeps its box', '#pvTop', { ...HEADER_BOX, 'background-color': C.clear }, HEADER_OVER, { body: ASSEMBLE }),
  ...across('the Guided Setup and Assemble static header keeps its box', '#buildTop', { ...HEADER_BOX, 'background-color': C.canvas },
    BUILD_HEADER_OVER, { body: STAGES, fill: STAGE_FILL, vars: { '--sb-gutter': '0px' } }),
  ...across('the stage picker\'s About ends on the floating header\'s right inset', '#buildTop > .island-corner', {},
    BUILD_CORNER_OVER, { body: STAGES, fill: STAGE_FILL, vars: { '--sb-gutter': '0px' } }),
  ...across('the Configure header keeps its box', '#cfgTop', { ...HEADER_BOX, 'background-color': C.clear }, HEADER_OVER,
    { body: CONFIGURE, fill: [['#cfgTop .journey', journeyHTML('Configure')]] }),
  // THE CLUSTER. Its strip and its slot, then the reset and share buttons it holds.
  ...across('the island cluster strip and its slot', '#pvCorner', {}, CORNERS, { body: ASSEMBLE }),
  ...across('the Assemble cluster reset button', '#pvReset', {}, CLUSTERS, { body: ASSEMBLE }),
  ...across('the Configure cluster share button', '#cfgQr', {}, CLUSTERS, { body: CONFIGURE }),
  // THE ISLAND and its drawer. The placement is the solver's, and the grid the drawer takes follows from it.
  ...across('the Assemble island', '#pvIsland', {}, ISLANDS, { body: ASSEMBLE }),
  ...across('the Configure island', '#cfgBar', {}, ISLANDS, { body: CONFIGURE }),
  ...across('the playback panel keycap, at the far end of its row on a pointer and absent on touch', '#playBtn .kbd', {}, {
    desktop: { display: 'flex', height: '18px', 'border-top-left-radius': '999px', color: 'rgba(255, 255, 255, 0.55)' }, laptop: { display: 'flex' },
    'tablet-land': { display: 'none' }, 'tablet-port': { display: 'none' }, 'phone-land': { display: 'none' }, 'phone-port': { display: 'none' },
  }, { body: ASSEMBLE }),
  ...across('the parts list is one column on every device', '#pvTrackList', { display: 'block' }, {}, { body: ASSEMBLE, fill: [['#pvTrackList', TRACK]], mark: [['#pvTracker', 'on']] }),
  ...across('the transport drawer grid', '#pvDrawer .island-drawer-items', { display: 'flex', 'grid-template-columns': 'none', 'column-gap': '8px' },
    { 'tablet-port': { display: 'grid', 'grid-template-columns': equalTracks(2), 'column-gap': '8px' },
      'phone-port': { display: 'grid', 'grid-template-columns': equalTracks(2), 'column-gap': '8px' } }, { body: ASSEMBLE }),
  ...across('the transport previous button', '#prev', { height: '36px', 'font-size': '14px', 'font-weight': '600', 'background-color': C.clear,
    color: 'rgba(255, 255, 255, 0.72)', 'border-top-left-radius': '999px' }, {}, { body: ASSEMBLE }),
  // THE FOOT, on the island's floor: 2px inside a pointer island's inset, 16px on a touch sidebar, and on a bottom bar
  // the bar's own 22px floor under it. The tray is 44px everywhere.
  ...across('the island foot', '#pvIsland .island-foot', { 'column-gap': '2px', 'row-gap': '12px', 'padding-top': '14px' }, {
    desktop: { height: '78px', 'padding-bottom': '2px' }, laptop: { height: '78px', 'padding-bottom': '2px' },
    'tablet-land': { height: '92px', 'padding-bottom': '16px' }, 'phone-land': { height: '92px', 'padding-bottom': '16px' },
    'tablet-port': { height: '76px', 'padding-bottom': '0px', 'padding-left': '16px' }, 'phone-port': { height: '76px', 'padding-bottom': '0px', 'padding-left': '16px' },
  }, { body: ASSEMBLE }),
  ...across('the Assemble head starts under the strip, the header\'s clearance or the bar\'s top', '#pvHead', { 'padding-bottom': '12px', 'border-bottom-width': '0px' }, {
    desktop: { 'padding-top': '14px' }, laptop: { 'padding-top': '14px' }, 'tablet-land': { 'padding-top': '14px' },
    'phone-land': { 'padding-top': '4px' }, 'tablet-port': { 'padding-top': '4px' }, 'phone-port': { 'padding-top': '4px' },
  }, { body: ASSEMBLE }),
  // TILES, THE CHOICE STRIP, DIALOGS
  ...across('the stage tile action foot', '#buildTiles .stagetile.done .pv', { height: '44px', 'min-height': '44px', 'font-size': '13px', 'font-weight': '500',
    'background-color': 'rgb(32, 32, 32)', color: 'rgba(255, 255, 255, 0.72)' }, {}, { body: STAGES, fill: STAGE_FILL }),
  ...across('the resume foot is the tray wash, in the pale accent', '#buildTiles .stagetile.inprogress .pv', { height: '44px', 'font-weight': '600',
    'background-color': 'rgba(250, 250, 250, 0.2)', color: 'rgb(255, 255, 255)' }, {}, { body: STAGES, fill: STAGE_FILL }),
  ...across('the step-count chip is an 11px uppercase pill 11px in from the cover\'s top right', '#buildTiles .stagetile.inprogress .chip', { top: '11px', right: '11px',
    'padding-left': '11px', 'padding-right': '11px', 'font-size': '11px', 'text-transform': 'uppercase', 'border-top-left-radius': '999px' }, {}, { body: STAGES, fill: STAGE_FILL }),
  // THE BILL OF MATERIALS: the parts rows read a size up on touch.
  ...across('the drawer description type', '#bomDrawer .bomdrawer-desc', { 'font-size': '13px', 'line-height': '20px' }, {
    'tablet-land': { 'font-size': '14px', 'line-height': '20px' }, 'tablet-port': { 'font-size': '14px', 'line-height': '20px' },
    'phone-land': { 'font-size': '14px', 'line-height': '20px' }, 'phone-port': { 'font-size': '14px', 'line-height': '20px' } },
    { body: BUILDER + ' deliv', fill: [['#bomTable', BOM_G]] }),
  ...across('the parts row type', '#bomShut td.qty', { 'font-size': '13px', 'line-height': '20px' }, {
    'tablet-land': { 'font-size': '14px', 'line-height': '20px' }, 'tablet-port': { 'font-size': '14px', 'line-height': '20px' },
    'phone-land': { 'font-size': '14px', 'line-height': '20px' }, 'phone-port': { 'font-size': '14px', 'line-height': '20px' } },
    { body: BUILDER + ' deliv', fill: [['#bomTable', BOM_G]] }),
  // TWO COLUMNS ARE FOR A POINTER: Download is one column on every touch device, the package first.
  ...across('the Download page columns', '#delivBody', { 'grid-template-columns': /^[\d.]+px$/ }, {
    desktop: { 'grid-template-columns': /^[\d.]+px [\d.]+px$/ }, laptop: { 'grid-template-columns': /^[\d.]+px [\d.]+px$/ } }, { body: BUILDER + ' deliv' }),
  ...across('the package card leads a single column', '#pkgCol', { order: '-1' }, { desktop: { order: '0' }, laptop: { order: '0' } }, { body: BUILDER + ' deliv' }),
  // ABOUT: two cards, Licences and Versions, 16px, their rows ruled above. Two columns on a pointer wider than 980px,
  // one column on touch with the versions first. The licence rows are the parts rows without a disclosure: the
  // licence at the far end in the accent at 11px, 13px rows on every device.
  ...across('the About page columns', '#aboutBody', { 'grid-template-columns': /^[\d.]+px$/, 'padding-top': '18px', 'padding-bottom': '40px' }, {
    desktop: { 'grid-template-columns': '816px 404px' }, laptop: { 'grid-template-columns': /^[\d.]+px [\d.]+px$/ } }, { body: BUILDER + ' about' }),
  ...across('the versions card leads a single column', '#aboutBody .delivcol-side', { order: '-1' }, { desktop: { order: '0' }, laptop: { order: '0' } }, { body: BUILDER + ' about' }),
  ...across('the About cards are 16px rectangles', '#verSec', { 'border-top-left-radius': '16px', 'border-bottom-right-radius': '16px' }, {}, { body: BUILDER + ' about' }),
  ...across('a licence row is name then licence, on the card\'s inner pad', '#licRow', { display: 'grid', 'grid-template-columns': /^[\d.]+px [\d.]+px$/,
    'padding-left': '15px', 'padding-right': '15px', 'padding-top': '10px' }, {}, { body: BUILDER + ' about', fill: [['#aboutLicences', ABOUT_LICENCES], ['#aboutVersions', ABOUT_VERSIONS]] }),
  ...across('the licence is 11px in the accent at the far end', '#licRow td.qty', { 'grid-column-start': '2', 'font-size': '11px', color: C.accent },
    {}, { body: BUILDER + ' about', fill: [['#aboutLicences', ABOUT_LICENCES], ['#aboutVersions', ABOUT_VERSIONS]] }),
  ...across('the licence name is the row size, a size up on touch', '#licRow td:nth-child(2)', { 'font-size': '13px', 'grid-column-start': '1' },
    { 'tablet-land': { 'font-size': '14px' }, 'tablet-port': { 'font-size': '14px' }, 'phone-land': { 'font-size': '14px' }, 'phone-port': { 'font-size': '14px' } }, { body: BUILDER + ' about', fill: [['#aboutLicences', ABOUT_LICENCES], ['#aboutVersions', ABOUT_VERSIONS]] }),
  ...across('a card title is the 15px section size on every device', '#licSec > .delivhead h3', { 'font-size': '15px', 'font-weight': '600' }, {}, { body: BUILDER + ' about' }),
  // THE ENTRY ROW'S ACTION: a standalone 42px pill in a wash, in the row's third column at its own width, the row 16px in
  // from its right edge (12px under 560px), so the words take the rest instead of a fixed reserve.
  ...across('the entry row action pill', '#buildTiles .cfgtile .pv', { height: '42px', 'padding-left': '14px', 'border-top-left-radius': '999px',
    'background-color': 'rgba(250, 250, 250, 0.14)', color: 'rgb(255, 255, 255)', 'font-size': '13px', 'font-weight': '500', 'grid-column-start': '3', position: 'static' },
    {}, { body: STAGES, fill: STAGE_FILL }),
  // THE NEXT STEP IS THE PRIMARY (builder/reader-stages.ts, builder/project-landing.ts): the lead entry's action is the lit
  // pill Configure's Done and Download package wear, through the --entry-act roles, on every device.
  ...across('the lead entry\'s action is the lit primary', '#buildTiles .cfgtile.entry-lead .pv', { 'background-image': /^linear-gradient\(rgb\(224, 224, 224\), rgb\(208, 208, 208\)\)$/,
    color: C.onPrimary, 'box-shadow': /inset/, height: '42px' },
    {}, { body: STAGES, fill: [['#buildTiles', '<div class="buildentry">' + entryTile('cfgtile entry-lead') + entryTile('delivtile') + '</div>']] }),
  ...across('and the other entries keep the wash', '#buildTiles .delivtile .pv', { 'background-image': 'none', 'background-color': 'rgba(250, 250, 250, 0.14)' },
    {}, { body: STAGES, fill: [['#buildTiles', '<div class="buildentry">' + entryTile('cfgtile entry-lead') + entryTile('delivtile') + '</div>']] }),
  // THE CHOICE STRIP IS NEVER HIDDEN: every choice the build made stays on the stage picker on a phone and a short screen too
  ...across('the stage picker keeps its strip on a phone', '#buildChoiceStrip', { display: 'grid' }, {
  }, { body: STAGES, fixture: SHELL_CHOICES, fill: [['#buildChoiceStrip', CHOICE_CELLS(8)]] }, ['phone-land', 'phone-port']),
  // THE BUILDER'S DIALOG IS ONE BOX, CONCENTRIC, the same on every device: 42px pill buttons set in by one 8px inset, and
  // a 30px card (8 + 21 + its 1px edge), so the corners run parallel. The close pill sits on the same inset in the head,
  // so its right edge is the primary button's. No head or foot band.
  ...across('the Builder dialog card', '#udmShare', { width: '460px', 'border-top-left-radius': '30px', 'border-bottom-right-radius': '30px',
    'background-color': 'rgb(27, 27, 27)', 'box-shadow': 'rgba(0, 0, 0, 0.6) 0px 16px 40px -12px' },
    { 'phone-port': { width: '366px', 'max-height': '820px' }, desktop: { 'max-height': '860px' }, laptop: { 'max-height': '760px' },
      'tablet-land': { 'max-height': '794px' }, 'tablet-port': { 'max-height': '1154px' }, 'phone-land': { 'max-height': '350px' } },
    { body: BUILDER, fixture: SHARE_DIALOG(false) }),
  ...across('the Builder dialog head: the title on the left, the close pill on the inset', '#udmShare .dialog-head', { 'padding-top': '11px', 'padding-right': '11px',
    'padding-left': '20px', 'border-bottom-width': '0px', 'background-color': C.clear }, {}, { body: BUILDER, fixture: SHARE_DIALOG(false) }),
  ...across('the Builder dialog title', '#udmShare .dtitle', { 'font-size': '18px', 'font-weight': '700', 'padding-top': '6.3px' }, {}, { body: BUILDER, fixture: SHARE_DIALOG(false) }),
  ...across('the Builder dialog close pill', '#udmShare .dialog-close', { width: '36px', height: '36px', 'border-top-left-radius': '999px',
    'background-color': 'rgba(255, 255, 255, 0.04)', color: 'rgba(255, 255, 255, 0.72)' }, {}, { body: BUILDER, fixture: SHARE_DIALOG(false) }),
  ...across('the Builder dialog close is the drawn mark, 18px in the pill\'s centre', '#udmShare .dialog-close > svg', { display: 'block', width: '18px', height: '18px',
    color: 'rgba(255, 255, 255, 0.72)', stroke: 'rgba(255, 255, 255, 0.72)' }, {}, { body: BUILDER, fixture: SHARE_DIALOG(false) }),
  ...across('the Builder dialog foot: the buttons on the same inset, no band', '#udmShare .dialog-foot', { 'padding-left': '8px', 'padding-right': '8px',
    'padding-bottom': '8px', 'border-top-width': '0px', 'background-color': C.clear }, {}, { body: BUILDER, fixture: SHARE_DIALOG(false) }),
  ...across('the Builder dialog buttons are 42px pills on a pointer and on touch', '#udmQr', { height: '42px', 'border-top-left-radius': '999px', 'padding-left': '16px',
    'font-size': '13px', 'font-weight': '600', 'background-color': 'rgba(255, 255, 255, 0.06)', 'border-top-color': 'rgba(255, 255, 255, 0.1)', color: C.txt },
    {}, { body: BUILDER, fixture: SHARE_DIALOG(false) }),
  ...across('the Builder dialog primary is lit', '#udmCopy', { height: '42px', 'background-image': 'linear-gradient(rgb(224, 224, 224), rgb(208, 208, 208))',
    'box-shadow': 'rgba(255, 255, 255, 0.18) 0px 1px 0px 0px inset', color: C.onPrimary }, {}, { body: BUILDER, fixture: SHARE_DIALOG(false) }),
  ...across('the Builder dialog body and its message', '#udmShare .dmsg', { 'font-size': '14px', color: 'rgba(255, 255, 255, 0.66)' }, {}, { body: BUILDER, fixture: SHARE_DIALOG(false) }),
  ...across('the share link row', '#udmShare .qrlink', { 'margin-top': '14px', 'padding-left': '14px', 'border-top-left-radius': '10px', 'font-size': '12px', 'text-align': 'left' },
    {}, { body: BUILDER, fixture: SHARE_DIALOG(false) }),
  // THE QR SHOWN: the card opens under the link in the same body, and on a short screen the body scrolls inside the
  // card behind a 28px fade, so the dialog never grows past the screen.
  // its side is the screen's height less the dialog's own chrome, 160 to 266px, so a landscape phone shows it whole
  ...across('the shown QR card', '#udmShare .qrcard', { width: '266px', height: '266px', 'margin-top': '16px', 'border-top-left-radius': '10px' }, { 'phone-land': { width: '200px', height: '200px', 'margin-top': '0px' } },
    { body: BUILDER, fixture: SHARE_DIALOG(true) }),
  ...across('the dialog body on a short screen fades out over its last 28px', '#udmShare .dialog-body', { 'mask-image': 'none', 'padding-top': '12px', 'padding-left': '20px' },
    { 'phone-land': { 'mask-image': 'linear-gradient(rgb(0, 0, 0) calc(100% - 28px), rgba(0, 0, 0, 0) 100%)', 'overflow-y': 'auto' } },
    { body: BUILDER, fixture: SHARE_DIALOG(false) }),
  // and a shown QR stands beside the words there, whole, with nothing to fade
  ...across('a shown QR on a short screen stands beside the words, with no fade', '#udmShare .dialog-body', { 'mask-image': 'none', display: 'grid' }, {},
    { body: BUILDER, fixture: SHARE_DIALOG(true) }, ['phone-land']),
  ...across('the shown QR never grows the card past the screen', '#udmShare', { height: '331px' }, {}, { body: BUILDER, fixture: SHARE_DIALOG(true) }, ['phone-land']),
  // THE INTRODUCTION. The hero is a deciding page without the selector: the same kicker, title and paragraphs at the
  // same sizes, top-aligned and never centred. A page starts 8px under the cluster strip, on the island's content edge
  // once the header holds the cluster, and a bottom bar starts its content 10px down and keeps a 22px floor. The type
  // is one size on a pointer, 26px titles beside a tablet's wider island, the phone's 22px on a phone, and the tablet's
  // bottom bar sets its paragraphs at 17px across the bar's whole width (core/studio.css, the intro block).
  ...across('the introduction hero starts at the top of the island like a deciding page', '.intro-slide.intro-hero', { transform: 'none' }, {
    desktop: { top: '8px', bottom: '18px' }, laptop: { top: '8px', bottom: '18px' }, 'tablet-land': { top: '8px', bottom: '18px' },
    'phone-land': { top: '0px', bottom: '18px' }, 'tablet-port': { top: '0px', bottom: '0px' }, 'phone-port': { top: '0px', bottom: '0px' },
  }, { body: BUILDER + ' intro', fill: INTRO_FILL }),
  ...across('the introduction island pays the bottom bar\'s 10px top and 22px floor', '#introCol', { 'padding-top': '0px', 'padding-bottom': '0px' }, {
    'phone-land': { 'padding-top': '60px' },
    'tablet-port': { 'padding-top': '10px', 'padding-bottom': '22px' }, 'phone-port': { 'padding-top': '10px', 'padding-bottom': '22px' },
  }, { body: BUILDER + ' intro', fill: INTRO_FILL }),
  ...across('the introduction page rhythm, kicker to title to body', '.intro-slide.intro-hero', { 'row-gap': '14px' },
    { 'tablet-port': { 'row-gap': '16px' }, 'phone-land': { 'row-gap': '8px' } }, { body: BUILDER + ' intro', fill: INTRO_FILL }),
  ...across('the introduction kicker tracks at .11em, tighter than a page header kicker', '.intro-slide.intro-hero > .k',
    { 'letter-spacing': '1.21px', 'font-size': '11px', 'font-weight': '600', 'text-transform': 'uppercase', color: C.accent }, {}, { body: BUILDER + ' intro', fill: INTRO_FILL }),
  ...across('the introduction hero title', '.intro-title', { 'font-weight': '600', 'padding-top': '0px', 'padding-left': '0px' }, {
    desktop: { 'font-size': '28px', 'line-height': '31.36px' }, laptop: { 'font-size': '28px', 'line-height': '31.36px' },
    'tablet-land': { 'font-size': '26px', 'line-height': '29.12px' }, 'tablet-port': { 'font-size': '28px', 'line-height': '31.36px' },
    'phone-land': { 'font-size': '22px', 'line-height': '24.64px' }, 'phone-port': { 'font-size': '22px', 'line-height': '24.64px' },
  }, { body: BUILDER + ' intro', fill: INTRO_FILL }),
  ...across('a deciding page title is the hero title', '.intro-slide.on h2', { 'font-weight': '600' }, {
    desktop: { 'font-size': '28px' }, laptop: { 'font-size': '28px' }, 'tablet-land': { 'font-size': '26px' },
    'tablet-port': { 'font-size': '28px' }, 'phone-land': { 'font-size': '22px' }, 'phone-port': { 'font-size': '22px' },
  }, { body: BUILDER + ' intro', fill: INTRO_DECIDING }),
  ...across('the introduction paragraph, the hero\'s first one included', '.intro-slide.intro-hero p', { 'font-family': UI_FAMILY, 'font-size': '15px', 'line-height': '24px', color: C.muted, 'max-width': { css: '48ch' } },
    { 'tablet-port': { 'font-size': '17px', 'line-height': '27.2px', 'max-width': 'none' }, 'phone-land': { 'font-size': '13.5px', 'line-height': '21.6px', 'max-width': { css: '48ch' } } },
    { body: BUILDER + ' intro', fill: INTRO_FILL }),
  ...across('the deciding page selector is a tray of 36px pills', '.intro-slide.on .seg.fused .stab.on', { height: '36px', 'font-size': '13px', 'font-weight': '600', color: 'rgb(255, 255, 255)' }, {},
    { body: BUILDER + ' intro', fill: INTRO_DECIDING }),
  ...across('the chosen pill of a deciding page is the tray\'s wash, never a fill', '.intro-slide.on .seg.fused .segthumb', { 'background-color': 'rgba(250, 250, 250, 0.2)' }, {},
    { body: BUILDER + ' intro', fill: INTRO_DECIDING }, DESKTOP_AND_PHONE),
  ...across('the introduction dots are 9px', '#introNav button', { width: '9px', height: '9px', 'border-top-left-radius': '50%' }, {},
    { body: BUILDER + ' intro', fill: INTRO_FILL }, DESKTOP_AND_PHONE),
  ...across('the current dot is 1.25 times the others', '#introNav button.on', { transform: 'matrix(1.25, 0, 0, 1.25, 0, 0)', 'background-color': C.accent }, {},
    { body: BUILDER + ' intro', fill: INTRO_FILL }, DESKTOP_AND_PHONE),
  ...across('the dot rail stands 8px beside a sidebar and at the screen edge over a bottom bar', '#introNav', {}, {
    desktop: { right: '404px', top: '450px' }, laptop: { right: '404px', top: '400px' }, 'tablet-land': { right: '438px', top: '417px' },
    'phone-land': { right: '398px', top: '195px' }, 'tablet-port': { right: '6px', top: '368px' }, 'phone-port': { right: '6px', top: '238px' },
  }, { body: BUILDER + ' intro', fill: INTRO_FILL }),
  ...across('the introduction way-in button', '#introStart', {}, {
    desktop: { width: '138px', height: '138px', 'font-size': '15px' }, laptop: { width: '138px', height: '138px', 'font-size': '15px' },
    'tablet-land': { width: '138px', height: '138px', 'font-size': '15px' }, 'tablet-port': { width: '116px', height: '116px', 'font-size': '14px' },
    'phone-land': { width: '104px', height: '104px', 'font-size': '13px' }, 'phone-port': { width: '116px', height: '116px', 'font-size': '14px' },
  }, { body: BUILDER + ' intro', fill: INTRO_FILL }),
  // CONFIGURE. Its tray stands 2px under a pointer island's top edge and on the strip's floor on touch; the option list
  // starts 14px under the strip and its own 4px, 4px under the header's clearance and at a bottom bar's own top. Done
  // is 14px under the list (12px on a bottom bar) and ends on the island's floor: 2px inside a pointer island's inset,
  // 16px on a touch sidebar, and the bar's own 22px floor on a bottom bar. Its Enter keycap is a hairline pill on a
  // pointer, white on the lit fill, and absent on touch.
  ...across('the Configure tray stands on the strip\'s floor on every device, at Assemble\'s height', '#cfgCorner', {},
    { desktop: { 'margin-top': '14px' }, laptop: { 'margin-top': '14px' }, 'tablet-land': { 'margin-top': '14px' } },
    { body: CONFIGURE }, ['desktop', 'laptop', 'tablet-land']),
  ...across('the Configure option list starts under the strip, the header\'s clearance or the bar\'s top', '#cfgBar .cfg-selector', { 'padding-bottom': '0px' }, {
    desktop: { 'padding-top': '18px' }, laptop: { 'padding-top': '18px' }, 'tablet-land': { 'padding-top': '18px' },
    'phone-land': { 'padding-top': '4px' }, 'tablet-port': { 'padding-top': '0px' }, 'phone-port': { 'padding-top': '0px' },
  }, { body: CONFIGURE, fill: [['#cfgSel', CFG_FORM]] }),
  ...across('the Configure island pays the bottom bar\'s 10px top and 22px floor', '#cfgBar', { 'padding-top': '0px', 'padding-bottom': '0px' }, {
    'phone-land': { 'padding-top': '60px' },
    'tablet-port': { 'padding-top': '10px', 'padding-bottom': '22px' }, 'phone-port': { 'padding-top': '10px', 'padding-bottom': '22px' },
  }, { body: CONFIGURE }),
  ...across('Done ends on the island\'s floor', '#cfgDone', { height: '42px', 'border-top-left-radius': '999px' }, {
    desktop: { 'margin-top': '14px', 'margin-bottom': '2px' }, laptop: { 'margin-top': '14px', 'margin-bottom': '2px' },
    'tablet-land': { 'margin-top': '14px', 'margin-bottom': '16px' }, 'phone-land': { 'margin-top': '14px', 'margin-bottom': '16px' },
    'tablet-port': { 'margin-top': '12px', 'margin-bottom': '0px', 'margin-left': '16px' }, 'phone-port': { 'margin-top': '12px', 'margin-bottom': '0px', 'margin-left': '16px' },
  }, { body: CONFIGURE }),
  ...across('Done carries the Enter keycap on a pointer and none on touch', '#cfgDone .kbd', {}, {
    desktop: { display: 'flex', height: '18px', 'border-top-left-radius': '999px', 'border-bottom-width': '1px', 'border-top-color': 'rgba(21, 21, 21, 0.35)',
      color: C.onPrimary, 'background-color': C.clear, 'font-size': '11px', 'font-weight': '500', 'font-family': BUILDER_MONO, 'font-variant-numeric': 'tabular-nums', 'margin-left': '0px' },
    'tablet-land': { display: 'none' }, 'phone-port': { display: 'none' },
  }, { body: CONFIGURE }, ['desktop', 'tablet-land', 'phone-port']),
  // BUTTON FAMILIES, at the desktop and at the phone in portrait. The phone takes a finger size only on the play bar.
  ...across('the shared b button', '#udmB', { display: 'inline-block', 'font-family': UI_FAMILY, height: { css: 'auto' }, 'box-sizing': 'border-box', 'line-height': 'normal',
    'border-top-width': '1px', 'border-bottom-width': '1px', 'min-height': '0px', 'max-height': 'none', 'padding-top': '4px', 'padding-right': '10px', 'padding-bottom': '4px',
    'padding-left': '10px', 'border-top-left-radius': '999px', 'background-color': 'rgb(32, 32, 32)', color: 'rgba(255, 255, 255, 0.87)', 'font-size': '12px',
    'font-weight': '400' }, {}, { body: BUILDER, fixture: '<button class="b" id="udmB">Apply</button>' }, DESKTOP_AND_PHONE),
];

// ── THE JOURNEY AND THE SCRIM, at the six devices (core/studio.css). The journey is on the page headers only, whole
// or absent: every step labelled on a page 980px wide or more, none below, and never on the floating headers over the
// scene, so no island, cluster slot or surface can move it. The island scrim is measured from the island's real edge
// in pixels: opaque up to 40px short of it, .6 at it, clear 40px past it, right to left beside a sidebar and bottom to top
// under a bottom bar - the reference's own stops on all six.
// A probe is a device at a viewport the six do not reach. Its name is only a label (every probe is named 'desktop',
// which no matrix above reads), because the six are the only names the tables are keyed by.
const probe = (w: number, h: number, category: DeviceCategory): Device =>
  ({ name: 'desktop', w, h, html: category === 'desktop' ? 'dev-pointer' : 'dev-touch', category });
const CONFIGURE_FILL = [['#cfgTop .journey', journeyHTML('Configure')]] as const;
const scrim = (deg: number, edge: number): string => 'linear-gradient(' + deg + 'deg, rgb(21, 21, 21) 0px, rgb(21, 21, 21) ' + (edge - 40)
  + 'px, rgba(21, 21, 21, 0.6) ' + edge + 'px, rgba(21, 21, 21, 0) ' + (edge + 40) + 'px)';
const HEADER_ROWS: Row[] = [
  ...across('the page journey, wherever the page clears it beside the lockup', '#buildTop .journey', { display: 'flex' }, {
    'phone-port': { display: 'none' },
  }, { body: STAGES, fill: STAGE_FILL }),
  ...across('the Configure header carries the journey wherever it clears the island', '#cfgTop .journey', { display: 'none' },
    { desktop: { display: 'flex' }, laptop: { display: 'flex' }, 'tablet-land': { display: 'flex' }, 'tablet-port': { display: 'flex' } }, { body: CONFIGURE, fill: CONFIGURE_FILL }),
  ...across('the island scrim, in pixels from the island edge', '.stage', {}, {
    desktop: { 'background-image': scrim(270, 396) }, laptop: { 'background-image': scrim(270, 396) },
    'tablet-land': { 'background-image': scrim(270, 430) }, 'phone-land': { 'background-image': scrim(270, 390) },
    'tablet-port': { 'background-image': scrim(0, 512) }, 'phone-port': { 'background-image': scrim(0, 422) },
  }, { body: ASSEMBLE, pseudo: '::before' }),
  ...across('the island scrim takes no clicks and sits over the scene, under the island and the header', '.stage',
    { 'pointer-events': 'none', 'z-index': '9', position: 'absolute' }, {}, { body: CONFIGURE, pseudo: '::before' }, DESKTOP_AND_PHONE),
  // THE BOUNDARY of the page journey, either side of 980.
  { desc: 'a pointer page at 980 keeps the journey', target: '#buildTop .journey', device: probe(980, 800, 'desktop'),
    body: STAGES, fill: STAGE_FILL, expect: { display: 'flex' } },
  { desc: 'a pointer page at 979 keeps the compact journey', target: '#buildTop .journey', device: probe(979, 800, 'desktop'),
    body: STAGES, fill: STAGE_FILL, expect: { display: 'flex' } },
  { desc: 'a pointer page at 779 hides the journey', target: '#buildTop .journey', device: probe(779, 800, 'desktop'),
    body: STAGES, fill: STAGE_FILL, expect: { display: 'none' } },
  // THE SAFE AREA, emulated over CDP (the page reads the inset the way env() does). A notched landscape phone keeps the
  // island and the wordmark off the notch, the tray in the header still ends on the island pad, a bottom bar clears both
  // sides, and the scrim measures from the edge the inset moved the island to.
  { desc: 'a sidebar on a notched landscape phone docks clear of the right inset', target: '#cfgBar', device: deviceNamed('phone-land'),
    body: CONFIGURE, insets: { right: 47 }, expect: { right: '47px' } },
  { desc: 'a sidebar on a notched landscape phone carries the right inset into its header, so the tray still ends on the island pad', target: '#cfgTop', device: deviceNamed('phone-land'),
    body: CONFIGURE, insets: { right: 47 }, expect: { 'padding-right': '65px' } },
  { desc: 'a sidebar on a notched landscape phone keeps the wordmark clear of the left inset', target: '#cfgTop', device: deviceNamed('phone-land'),
    body: CONFIGURE, insets: { left: 47 }, expect: { 'padding-left': '63px' } },
  { desc: 'the scrim of a tablet sidebar measures from the edge the right inset moved the island to', target: '.stage', pseudo: '::before', device: deviceNamed('tablet-land'),
    body: CONFIGURE, insets: { right: 47 }, expect: { 'background-image': scrim(270, 477) } },
  { desc: 'a gesture bar taller than a bottom bar floor of 22px replaces the floor rather than adding to it', target: '#pvIsland', device: deviceNamed('phone-port'),
    body: ASSEMBLE, insets: { bottom: 34 }, expect: { 'padding-bottom': '34px' } },
  { desc: 'a bottom bar clears a left and a right inset on both sides', target: '#cfgBar', device: deviceNamed('phone-port'),
    body: CONFIGURE, insets: { left: 47, right: 47 }, expect: { left: '47px', right: '47px' } },
];

// ── the harness ─────────────────────────────────────────────────────────────────────────────────
let browser: Browser | null = null;
let context: BrowserContext | null = null;
const pages = new Map<string, { page: Page; cdp: CDPSession; viewport: readonly [number, number] }>();
const DEFAULT_VIEWPORT = [1280, 800] as const;

before(async () => {
  browser = await chromium.launch({ headless: true });
  context = await browser.newContext({ viewport: { width: DEFAULT_VIEWPORT[0], height: DEFAULT_VIEWPORT[1] }, deviceScaleFactor: 1 });
});
after(async () => {
  pages.clear();
  if (browser) await browser.close();
  browser = null; context = null;
});

// The device page loads the REAL solver modules, which are ES modules, so it needs an origin to import them
// from. The route serves the document and the compiled core/*.js the page imports, and nothing else.
const DEVICE_ORIGIN = 'https://builder.test';
interface FrameModules {
  ISLAND_HEADER_SELECTOR: string;
  syncIslandFrame(): boolean; resetIslandFrame(): void;
  syncIslandCorner(): boolean; resetIslandCorner(): void;
  syncSceneArea(): boolean;
  scrimScissor(canvas: Element | null): { x: number; y: number; w: number; h: number } | null;
  scrimFadeEdge(canvas: DOMRect): { side: 'right' | 'bottom'; at: number } | null;
}
async function devicePage(page: Page): Promise<void> {
  await page.route(DEVICE_ORIGIN + '/**', route => {
    const { pathname } = new URL(route.request().url());
    if (pathname === '/') return route.fulfill({ contentType: 'text/html', body: documentHTML(BUILDER_SHEETS) });
    if (!/^\/core\/[a-z-]+\.js$/.test(pathname)) return route.fulfill({ status: 404, body: '' });
    return route.fulfill({ contentType: 'text/javascript', body: readFileSync(new URL('.' + pathname, ROOT), 'utf8') });
  });
  await page.goto(DEVICE_ORIGIN + '/');
  await page.evaluate(async (urls: readonly string[]) => {
    const [frame, corner, viewport] = await Promise.all(urls.map(url => import(url) as Promise<Record<string, unknown>>));
    (window as unknown as { udm: unknown }).udm = { ...frame, ...corner, ...viewport };
  }, ['/core/island-frame.js', '/core/island-corner.js', '/core/viewport.js']);
}

async function pageFor(kind: 'builder' | 'device') {
  const open = pages.get(kind);
  if (open) return open;
  if (!context) throw new Error('the browser is not running');
  const page = await context.newPage();
  if (kind === 'device') await devicePage(page);
  else await page.setContent(documentHTML(BUILDER_SHEETS));
  const cdp = await context.newCDPSession(page);
  await cdp.send('DOM.enable');
  await cdp.send('CSS.enable');
  const made = { page, cdp, viewport: DEFAULT_VIEWPORT as readonly [number, number] };
  pages.set(kind, made);
  return made;
}

interface Setup { html: string; attrs: Record<string, string>; vars: Record<string, string>; body: string; fixture: string; fill: readonly (readonly [string, string])[]; mark: readonly (readonly [string, string])[]; target: string;
  screen: readonly [number, number] | null; sync: boolean }
async function measure(row: Row): Promise<Record<string, string>> {
  const open = await pageFor(row.device ? 'device' : 'builder');
  const viewport = row.device ? [row.device.w, row.device.h] as const : row.viewport ?? DEFAULT_VIEWPORT;
  if (viewport[0] !== open.viewport[0] || viewport[1] !== open.viewport[1]) {
    await open.page.setViewportSize({ width: viewport[0], height: viewport[1] });
    open.viewport = viewport;
  }
  // The safe area is the device's and it persists on the page, so every measurement sets all four (zero unless the row says otherwise).
  await open.cdp.send('Emulation.setSafeAreaInsetsOverride', { insets: { top: 0, right: 0, bottom: 0, left: 0, ...row.insets } });
  const setup: Setup = { html: row.html ?? row.device?.html ?? 'dev-pointer', attrs: row.attrs ?? {}, vars: row.vars ?? {}, body: row.body ?? BUILDER,
    fixture: row.fixture ?? SHELL, fill: row.fill ?? [], mark: row.mark ?? [], target: row.target,
    screen: row.device ? [row.device.w, row.device.h] : null, sync: row.device !== undefined };
  const problem = await open.page.evaluate((s: Setup) => {
    const root = document.documentElement;
    for (const name of root.getAttributeNames()) if (name !== 'lang') root.removeAttribute(name);
    root.className = s.html;
    for (const [name, value] of Object.entries(s.attrs)) root.setAttribute(name, value);
    // The scrollbar gutter, measured and published the way builder/app.ts does it at boot, unless the row states one.
    if (!('--sb-gutter' in s.vars)) {
      const gutterProbe = document.createElement('div');
      gutterProbe.style.cssText = 'position:absolute;top:-9999px;left:-9999px;width:100px;height:100px;overflow-y:scroll;scrollbar-gutter:stable;scrollbar-width:thin';
      document.body.appendChild(gutterProbe);
      root.style.setProperty('--sb-gutter', Math.max(0, gutterProbe.offsetWidth - gutterProbe.clientWidth) + 'px');
      gutterProbe.remove();
    }
    for (const [name, value] of Object.entries(s.vars)) root.style.setProperty(name, value);
    // The panel a device reports. A touch device's category is read off its short edge, so this is the input to it.
    if (s.screen) for (const [key, value] of [['width', s.screen[0]], ['height', s.screen[1]]] as const) Object.defineProperty(window.screen, key, { value, configurable: true });
    document.body.className = s.body;
    document.body.innerHTML = s.fixture;
    for (const [host, html] of s.fill) {
      const el = document.querySelector(host);
      if (!el) return 'no fill host ' + host;
      el.insertAdjacentHTML('beforeend', html);
    }
    for (const [selector, cls] of s.mark) {
      const el = document.querySelector(selector);
      if (!el) return 'no element to mark ' + selector;
      el.classList.add(cls);
    }
    // The app's own order (builder/app-frame-loop.ts): the frame first, then the corner that hangs off it.
    if (s.sync) {
      const m = (window as unknown as { udm: FrameModules }).udm;
      m.resetIslandFrame(); m.resetIslandCorner();
      m.syncIslandFrame(); m.syncIslandCorner();
    }
    return s.target === ':root' || document.querySelector(s.target) ? '' : 'no element matches ' + s.target;
  }, setup);
  if (problem) throw new Error(problem);
  if (row.state) {
    const { root } = await open.cdp.send('DOM.getDocument', { depth: 0 });
    const { nodeId } = await open.cdp.send('DOM.querySelector', { nodeId: root.nodeId, selector: row.target });
    await open.cdp.send('CSS.forcePseudoState', { nodeId, forcedPseudoClasses: [...row.state] });
  }
  return open.page.evaluate(([target, pseudo, props]: [string, string | null, string[]]) => {
    const el = target === ':root' ? document.documentElement : document.querySelector(target);
    if (!el) return {};
    el.getBoundingClientRect();   // flush the style and layout the setup and the forced state changed
    // A forced :hover starts the element's transition; the spec is the state it lands in.
    for (const animation of document.getAnimations()) { try { animation.finish(); } catch { /* an infinite animation cannot finish */ } }
    const style = getComputedStyle(el, pseudo);
    return Object.fromEntries(props.map(prop => [prop, prop.startsWith('@') ? document.documentElement.getAttribute(prop.slice(1)) ?? '' : style.getPropertyValue(prop).trim()]));
  }, [row.target, row.pseudo ?? null, Object.keys(row.expect)] as [string, string | null, string[]]);
}

async function assertRow(row: Row): Promise<void> {
  const got = await measure(row);
  const references = Object.entries(row.expect).flatMap<[string, string]>(([prop, want]) =>
    typeof want === 'object' && !(want instanceof RegExp) ? [[prop, want.css]] : []);
  let resolved: Record<string, string> = {};
  if (references.length) {
    assert.ok(!row.pseudo, 'CSS references require an element, not a pseudo-element');
    const { page } = await pageFor(row.device ? 'device' : 'builder');
    resolved = await page.evaluate(({ target, references }) => {
      const el = document.querySelector<HTMLElement>(target);
      if (!el) throw new Error('no reference target ' + target);
      const original = el.getAttribute('style');
      const restore = () => original === null ? el.removeAttribute('style') : el.setAttribute('style', original);
      const values: Record<string, string> = {};
      try {
        for (const [prop, css] of references) {
          if (!CSS.supports(prop, css)) throw new Error('invalid CSS reference ' + prop + ':' + css);
          el.style.setProperty(prop, css, 'important');
          values[prop] = getComputedStyle(el).getPropertyValue(prop).trim();
          restore();
        }
      } finally { restore(); }
      return values;
    }, { target: row.target, references });
  }
  const wrong: Record<string, string> = {}, wanted: Record<string, string> = {};
  for (const [prop, want] of Object.entries(row.expect)) {
    const value = got[prop] ?? '';
    const expected = typeof want === 'object' && !(want instanceof RegExp) ? resolved[prop] : want;
    if (expected instanceof RegExp ? !expected.test(value) : value !== expected) {
      wrong[prop] = value;
      wanted[prop] = typeof want === 'object' && !(want instanceof RegExp) ? want.css + ' (' + expected + ')' : String(want);
    }
  }
  assert.deepEqual(wrong, wanted, row.desc + ' (' + row.target + (row.pseudo ?? '') + ')');
}

for (const row of [...ROWS, ...MATRIX_ROWS, ...HEADER_ROWS]) {
  const name = row.desc + (row.also ? ' [also: ' + row.also.join(' | ') + ']' : '');
  test(name, () => assertRow(row));
}

// THE NEUTRAL HUE (core/tokens.css THE HUE). The rows above wear the Monolith pack. Without a pack the Builder draws
// in greys: every name the pack restates resolves to a grey, and each tint channel is still its role.
test('without a theme every hue token is a grey, and each channel is its role', async () => {
  if (!context) throw new Error('the browser is not running');
  const page = await context.newPage();
  try {
    await page.setContent(documentHTML(['tests/fixtures/theme/acme/files/assets/brand/theme.css', ...BUILDER_SHEETS]));
    const found = await page.evaluate(() => {
      const themed = document.styleSheets[0];
      if (!themed) return null;
      const themedAccent = getComputedStyle(document.documentElement).getPropertyValue('--accent').trim();
      const names = [...themed.cssRules].filter(rule => rule instanceof CSSStyleRule && rule.selectorText === 'html:root').flatMap(rule => [...(rule as CSSStyleRule).style]);
      themed.disabled = true;
      const probe = document.body.appendChild(document.createElement('i'));
      const paint = (value: string): string => {
        probe.removeAttribute('style');
        if (/gradient\(/.test(value)) { probe.style.backgroundImage = value; return getComputedStyle(probe).backgroundImage; }
        probe.style.color = /^\d+,\d+,\d+$/.test(value) ? 'rgb(' + value + ')' : value;
        return getComputedStyle(probe).color;
      };
      const root = getComputedStyle(document.documentElement);
      const notGrey = names.filter(name => {
        const value = root.getPropertyValue(name).trim();
        const colours = /^[\d.]+,[\d.]+,[\d.]+$/.test(value) ? [['', ...value.split(',')]] : [...paint(value).matchAll(/rgba?\((\d+), (\d+), (\d+)/g)];
        return !colours.length || colours.some(([, r, g, b]) => Number(r) !== Number(g) || Number(g) !== Number(b));
      });
      const pairs: [string, string][] = [['--accent', '--accent-rgb'], ['--primary', '--primary-rgb'], ['--primary-hi', '--primary-hi-rgb']];
      const unpaired = pairs.filter(([role, channel]) => paint(root.getPropertyValue(role).trim()) !== paint(root.getPropertyValue(channel).trim()));
      return { names: names.length, themedAccent, notGrey, unpaired };
    });
    assert.ok(found && found.names > 5, 'the fixture theme restates hue tokens on html:root');
    assert.equal(found.themedAccent, '#52b8a5', 'the fixture theme overrides the accent hue');
    assert.deepEqual(found.notGrey, [], 'every hue token is a grey without a theme');
    assert.deepEqual(found.unpaired, [], 'every channel is its role without a theme');
  } finally { await page.close(); }
});

test('font-relative pins survive alternate fonts and still reject width, height, family and visibility regressions', async () => {
  const rows = MATRIX_ROWS.filter(row => row.target === '.intro-slide.intro-hero p' || row.target === '#udmB');
  const { page } = await pageFor('device');
  const rejectsOnly = (row: Row, prop: string) => assert.rejects(() => assertRow(row), (error: unknown) => {
    if (!(error instanceof assert.AssertionError)) return false;
    const actual: unknown = error.actual;
    return actual !== null && typeof actual === 'object' && Object.keys(actual).length === 1 && Object.hasOwn(actual, prop);
  }, row.desc + ': must reject only ' + prop);
  for (const display of ['none', 'contents']) {
    const hidden = await page.addStyleTag({ content: '#udmB { display:' + display + ' !important }' });
    try {
      for (const row of rows) if (row.target === '#udmB') await rejectsOnly(row, 'display');
    } finally { await hidden.evaluate(el => { el.parentNode?.removeChild(el); }); }
  }
  // The production rows must reject a changed family even when its new metrics satisfy 48ch or auto.
  const changedFamily = await page.addStyleTag({ content: '.intro-slide p, #udmB { font-family:monospace !important }' });
  try {
    for (const row of rows) await rejectsOnly(row, 'font-family');
  } finally { await changedFamily.evaluate(el => { el.parentNode?.removeChild(el); }); }

  for (const family of ['serif', 'monospace']) {
    const widths = new Set<string>();
    // Two adjustments guarantee different metrics even if a machine maps both generic families to one face.
    for (const adjustment of ['0.5', '1']) {
      const override = await page.addStyleTag({ content: '.intro-slide p, #udmB { font-family:' + family
        + ' !important; font-size-adjust:' + adjustment + ' !important }' });
      try {
        for (const original of rows) {
          // This loop deliberately changes the declared family. Keep checking it against that explicit override.
          const row = { ...original, expect: { ...original.expect, 'font-family': family } };
          await assertRow(row);
          const got = await measure(row);
          if (row.target === '.intro-slide.intro-hero p' && row.device?.name === 'desktop') {
            assert.ok(got['max-width']);
            widths.add(got['max-width']);
          }
          const prop = row.target === '#udmB' ? 'height' : 'max-width';
          const css = prop === 'height' ? (parseFloat(got.height ?? '') + 10) + 'px' : '47ch';
          const regression = await page.addStyleTag({ content: row.target + '{' + prop + ':' + css + ' !important}' });
          try { await rejectsOnly(row, prop); }
          finally { await regression.evaluate(el => { el.parentNode?.removeChild(el); }); }
        }
      } finally { await override.evaluate(el => { el.parentNode?.removeChild(el); }); }
    }
    assert.equal(widths.size, 2, family + ': both metric contexts must produce different 48ch widths');
  }
});

// THE SOLVER, TWICE. The device page runs the real module, and this test asks the pure solver the same question
// in node, the way core/island-frame.test.ts imports it. The page measures the header band it subtracts, so node
// is given the same band. The placement, the size and the category must agree, or the table would be pinning a
// solver that is not the one the tests pin.
test('each target device gets the placement, size and category the pure solver gives at its measured header band', async () => {
  for (const device of DEVICES) {
    const solverRow: Row = { desc: 'solver probe', target: '#pvIsland', device, body: ASSEMBLE, expect: {} };
    await measure(solverRow);
    const open = await pageFor('device');
    const band = await open.page.evaluate(() => {
      const selector = (window as unknown as { udm: FrameModules }).udm.ISLAND_HEADER_SELECTOR;
      for (const el of Array.from(document.querySelectorAll<HTMLElement>(selector))) {
        if (getComputedStyle(el).display === 'none') continue;
        const height = el.getBoundingClientRect().height;
        if (height > 1) return height;
      }
      return 0;
    });
    const got = await measure({ ...solverRow, expect: { '@data-island-placement': '', '@data-device': '', '--island-size': '' } });
    const solved = solveIslandFrame(device.w, device.h - band, device.category);
    assert.deepEqual({ placement: got['@data-island-placement'], category: got['@data-device'], size: got['--island-size'] },
      { placement: solved.placement, category: device.category, size: Math.floor(solved.size) + 'px' },
      device.name + ' at ' + device.w + 'x' + device.h + ' with a ' + band + 'px header band');
  }
});


// THE HEADER, MEASURED. The rows above pin the values. This pins what they cost on the screen. At each device, and in
// a desktop window too short for the cluster strip, the floating header's content stays inside its box (nothing is
// scrolled out of sight), and a journey it shows sits on the screen's centre and clear of the island. Where the cluster sits in the header over a sidebar, the tray ends on
// the island's own pad, exactly where the island's rows end under it, and the island's content starts below the band.
test('the Configure header holds its wordmark and cluster inside its box, and a tray over a sidebar ends on the island pad', async () => {
  const cases: Array<[string, Device]> = [
    ...DEVICES.map((device): [string, Device] => [device.name, device]),
    ['pointer 1280x500, a sidebar too short for the strip', probe(1280, 500, 'desktop')],
    ['pointer 980x900', probe(980, 900, 'desktop')], ['pointer 1060x900', probe(1060, 900, 'desktop')], ['pointer 1150x900', probe(1150, 900, 'desktop')],
    ['touch 980x700', probe(980, 700, 'tablet')], ['touch 1060x700', probe(1060, 700, 'tablet')], ['touch 1150x700', probe(1150, 700, 'tablet')],
  ];
  for (const [name, device] of cases) {
    await measure({ desc: name, target: '#cfgTop', device, body: CONFIGURE, fill: CONFIGURE_FILL, expect: {} });
    const open = await pageFor('device');
    const geometry = await open.page.evaluate(() => {
      const box = (el: Element | null): { l: number; r: number; t: number; b: number } | null => {
        if (!el || getComputedStyle(el).display === 'none') return null;
        const r = el.getBoundingClientRect();
        return { l: r.left, r: r.right, t: r.top, b: r.bottom };
      };
      const header = document.querySelector<HTMLElement>('#cfgTop');
      const island = document.querySelector<HTMLElement>('#cfgBar.island');
      if (!header || !island) return null;
      const h = header.getBoundingClientRect(), style = getComputedStyle(island);
      return {
        overflow: header.scrollWidth - header.clientWidth,
        header: { l: h.left, r: h.right, t: h.top, b: h.bottom },
        journey: box(header.querySelector(':scope > .journey')),
        cluster: box(header.querySelector(':scope > .island-corner')),
        island: box(island),
        contentTop: island.getBoundingClientRect().top + parseFloat(style.paddingTop),
        pad: parseFloat(getComputedStyle(document.body).getPropertyValue('--island-pad')),
      };
    });
    assert.ok(geometry, name + ': the Configure header is laid out');
    const g = geometry;
    assert.ok(g.overflow <= 0.5, name + ': header content runs ' + g.overflow + 'px past its box');
    // "Beside" means the island is a sidebar: its top is inside the header band and its left is inside the header's width.
    const beside = !!g.island && g.island.t < g.header.b - 1 && g.island.l > g.header.l + 100;
    if (g.journey) {
      const centre = (g.journey.l + g.journey.r) / 2, screen = (g.header.l + g.header.r) / 2;
      assert.ok(Math.abs(centre - screen) <= 1, name + ': the journey centre is ' + centre + ', off the screen centre ' + screen);
      if (beside && g.island) assert.ok(g.journey.r <= g.island.l - 8, name + ': the journey ends at ' + g.journey.r + ', into the island at ' + g.island.l);
    }
    if (beside && g.island && g.cluster) {
      assert.ok(Math.abs(g.island.r - g.pad - g.cluster.r) <= 0.5, name + ': the tray ends at ' + g.cluster.r + ', off the island pad at ' + (g.island.r - g.pad));
      assert.ok(g.contentTop >= g.header.b - 0.5, name + ': the island content starts at ' + g.contentTop + ', under the header band that ends at ' + g.header.b);
    }
  }
});

// THE SCISSOR, MEASURED. The scene is drawn behind the island scrim's fade and nowhere behind its opaque part. On a
// pointer the canvas keeps the whole stage, so the camera arithmetic that reads it is untouched, and the render is
// scissored to where the scrim turns solid: the island's edge plus --island-scrim-fade. Touch has no scissor: its
// canvas already stops at the island's edge. core/viewport.ts scrimScissor is the real measurement.
test('a pointer scissors its render to where the island scrim turns solid, and touch stops its canvas at the island edge', async () => {
  const cases: Array<[string, Device]> = [...DEVICES.map((device): [string, Device] => [device.name, device]),
    ['pointer 760x1000, a bottom bar', probe(760, 1000, 'desktop')]];
  for (const [name, device] of cases) {
    await measure({ desc: name, target: '#c', device, body: CONFIGURE, expect: {} });
    const open = await pageFor('device');
    const g = await open.page.evaluate(() => {
      const m = (window as unknown as { udm: FrameModules }).udm;
      m.syncSceneArea();
      const canvas = document.querySelector('#c'), island = document.querySelector('#cfgBar.island'), stage = document.querySelector('.stage');
      if (!canvas || !island || !stage) return null;
      const c = canvas.getBoundingClientRect(), i = island.getBoundingClientRect(), s = stage.getBoundingClientRect();
      return { c: { r: c.right, b: c.bottom, w: c.width, h: c.height }, i: { l: i.left, t: i.top, w: i.width, h: i.height }, s: { r: s.right, b: s.bottom, w: s.width, h: s.height },
        cut: m.scrimScissor(canvas), fade: parseFloat(getComputedStyle(document.body).getPropertyValue('--island-scrim-fade')) };
    });
    assert.ok(g, name + ': the stage, the canvas and the Configure island are laid out');
    assert.equal(g.fade, 40, name + ': the scrim fades 40px each side of the island edge');
    const sidebar = g.i.w / g.s.w < g.i.h / g.s.h;
    if (device.category === 'desktop') {
      assert.ok(Math.abs(g.c.r - g.s.r) <= 0.5 && Math.abs(g.c.b - g.s.b) <= 0.5, name + ': the pointer canvas keeps the whole stage');
      const want = sidebar ? { x: 0, y: 0, w: Math.ceil(g.i.l + g.fade), h: g.c.h } : { x: 0, y: g.c.h - Math.ceil(g.i.t + g.fade), w: g.c.w, h: Math.ceil(g.i.t + g.fade) };
      assert.deepEqual(g.cut, want, name + ': the render is cut 40px past the island edge, where the scrim turns solid');
    } else {
      assert.equal(g.cut, null, name + ': touch draws its whole canvas');
      if (sidebar) assert.ok(Math.abs(g.c.r - Math.floor(g.i.l)) <= 0.5, name + ': the touch canvas ends at ' + g.c.r + ', not at the island edge ' + g.i.l);
      else assert.ok(Math.abs(g.c.b - Math.floor(g.i.t)) <= 0.5, name + ': the touch canvas ends at ' + g.c.b + ', not at the bar edge ' + g.i.t);
    }
  }
});

// THE SHARED 4:3 CROP STAYS CLEAR OF THE SCRIM, except above a touch bottom bar. The island scrim's fade darkens the
// scene 40px past the island's edge, so the clear frame the camera composes the 4:3 crop into (core/viewport-safe.ts)
// stops where that fade begins. On a touch screen with a bottom bar the scene is short, and those 40px would cost a
// fifth of the model's size, so there the frame runs to the canvas edge. core/viewport.ts scrimFadeEdge is the real measurement. The side is the one the
// frame solver placed the island on: a phone sheet taller than the scene above it is still a sheet.
test('the clear frame of the shared 4:3 crop stops where the island scrim begins to fade, except above a touch bottom bar', async () => {
  const cases: Array<[string, Device]> = [...DEVICES.map((device): [string, Device] => [device.name, device]),
    ['pointer 760x1000, a bottom bar', probe(760, 1000, 'desktop')], ['pointer 1200x900, a sidebar', probe(1200, 900, 'desktop')],
    ['phone 412x820, a sheet taller than the scene', probe(412, 820, 'mobile')]];
  for (const [name, device] of cases) {
    await measure({ desc: name, target: '#c', device, body: CONFIGURE, expect: {} });
    const open = await pageFor('device');
    const g = await open.page.evaluate(() => {
      const m = (window as unknown as { udm: FrameModules }).udm;
      m.syncSceneArea();
      const canvas = document.querySelector('#c'), island = document.querySelector('#cfgBar.island');
      if (!canvas || !island) return null;
      const c = canvas.getBoundingClientRect(), i = island.getBoundingClientRect();
      return { c: { l: c.left, t: c.top, w: c.width, h: c.height }, i: { l: i.left, t: i.top, w: i.width, h: i.height }, edge: m.scrimFadeEdge(c),
        fade: parseFloat(getComputedStyle(document.body).getPropertyValue('--island-scrim-fade')), placement: document.documentElement.dataset.islandPlacement };
    });
    assert.ok(g, name + ': the Configure island and its scrim are laid out');
    const bottom = g.placement === 'bottombar';
    if (bottom && device.category !== 'desktop') {
      assert.equal(g.edge, null, name + ': the short scene above a touch bar keeps its whole height');
      continue;
    }
    assert.ok(g.edge, name + ': the frame gives up the fade');
    if (bottom) assert.deepEqual(g.edge, { side: 'bottom', at: g.i.t - g.c.t - g.fade }, name + ': the frame ends 40px above the bar, where its fade begins');
    else assert.deepEqual(g.edge, { side: 'right', at: g.i.l - g.c.l - g.fade }, name + ': the frame ends 40px short of the sidebar, where its fade begins');
    assert.ok(g.edge.at < (bottom ? g.c.h : g.c.w), name + ': the fade lies inside the canvas, so the frame gives it up');
  }
});

// A SCROLLBAR WIDER THAN THE PAGE PAD. The gutter is a user or system preference, not a bound "thin" sets, so a real
// 30px scrollbar is laid out and the harness measures it the way builder/app.ts does. The header hands the 8px past its
// 22px pad back as a negative margin, so the journey keeps the screen's centre, and the About keeps its 34px inset,
// which the scrollbar does not reach.
test('a scrollbar wider than the page pad moves neither the page journey nor the About', async () => {
  const open = await pageFor('device');
  await open.page.evaluate(() => {
    const style = document.createElement('style');
    style.id = 'wideScrollbar';
    style.textContent = '* { scrollbar-width:auto !important; scrollbar-color:auto !important; } ::-webkit-scrollbar { width:30px !important; height:30px !important; }';
    document.head.appendChild(style);
  });
  try {
    await measure({ desc: 'wide scrollbar', target: '#buildTop', device: probe(1600, 900, 'desktop'), body: STAGES, fill: [['#buildTop .journey', journeyHTML('Assemble')]], expect: {} });
    const at = await open.page.evaluate(() => {
      const panel = document.querySelector<HTMLElement>('#buildPanel'), journey = document.querySelector('#buildTop > .journey'), corner = document.querySelector('#buildTop > .island-corner');
      if (!panel || !journey || !corner) return null;
      const body = getComputedStyle(document.body), px = (name: string) => parseFloat(body.getPropertyValue(name)), j = journey.getBoundingClientRect();
      const gutter = panel.offsetWidth - panel.clientWidth;
      return { panel: gutter, published: parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--sb-gutter')),
        centre: (j.left + j.right) / 2, screen: window.innerWidth / 2, end: corner.getBoundingClientRect().right,
        inset: window.innerWidth - Math.max(px('--island-dock-inset') + px('--island-pad'), gutter) };
    });
    assert.ok(at, 'the stage picker, its panel, journey and About are laid out');
    assert.equal(at.panel, 30, 'the panel reserves the 30px scrollbar');
    assert.equal(at.published, 30, 'and the harness publishes it as the gutter, as the app does');
    assert.ok(Math.abs(at.centre - at.screen) <= 0.5, 'the journey centre is ' + at.centre + ', the screen centre ' + at.screen);
    assert.ok(Math.abs(at.end - at.inset) <= 0.5, 'the About ends at ' + at.end + ', off the floating header\'s inset ' + at.inset);
  } finally {
    await open.page.evaluate(() => document.getElementById('wideScrollbar')?.remove());
  }
});

// THE SCROLLBAR NEVER COVERS THE ABOUT, by real input. Headless Chromium hides scrollbars by default and still reserves
// their gutter, so a hit test passes straight through one. This page runs in a browser that draws them: a real 40px
// scrollbar on a tablet in landscape, wider than its controls' 18px inset, and a pointer click on the About's centre.
// The About ends at the scrollbar's edge.
test('a scrollbar wider than the controls\' inset never covers them: a real click on the About\'s centre opens it', async () => {
  const drawn = await chromium.launch({ headless: true, ignoreDefaultArgs: ['--hide-scrollbars'] });
  const shared = pages.get('device');
  try {
    const own = await drawn.newContext({ viewport: { width: DEFAULT_VIEWPORT[0], height: DEFAULT_VIEWPORT[1] }, deviceScaleFactor: 1 });
    const page = await own.newPage();
    await devicePage(page);
    await page.addStyleTag({ content: '* { scrollbar-width:auto !important; scrollbar-color:auto !important; } ::-webkit-scrollbar { width:40px !important; height:40px !important; }' });
    pages.set('device', { page, cdp: await own.newCDPSession(page), viewport: DEFAULT_VIEWPORT });
    await measure({ desc: 'tablet-land, 40px scrollbar', target: '#buildTop', device: deviceNamed('tablet-land'), body: STAGES,
      fill: [...STAGE_FILL, ['#buildPanel', '<div style="height:3000px; flex:none"></div>']], expect: {} });
    const at = await page.evaluate(() => {
      document.querySelector('#loadOverlay')?.classList.add('done');
      const panel = document.querySelector<HTMLElement>('#buildPanel'), about = document.querySelector<HTMLElement>('#aboutOpen');
      if (!panel || !about) return null;
      const w = window as unknown as { aboutClicks: number };
      w.aboutClicks = 0;
      about.addEventListener('click', () => { w.aboutClicks += 1; });
      const r = about.getBoundingClientRect(), p = panel.getBoundingClientRect();
      return { panel: panel.offsetWidth - panel.clientWidth, published: parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--sb-gutter')),
        x: (r.left + r.right) / 2, y: (r.top + r.bottom) / 2, right: r.right, client: p.left + panel.clientLeft + panel.clientWidth };
    });
    assert.ok(at, 'the stage picker, its panel and the About are laid out');
    assert.equal(at.panel, 40, 'the panel reserves the 40px scrollbar');
    assert.equal(at.published, 40, 'and the harness publishes it as the gutter, as the app does');
    await page.mouse.click(at.x, at.y);
    assert.equal(await page.evaluate(() => (window as unknown as { aboutClicks: number }).aboutClicks), 1, 'a click on the About\'s centre reaches it');
    assert.ok(at.right <= at.client, 'the About ends at ' + at.right + ', under the scrollbar that starts at ' + at.client);
  } finally {
    if (shared) pages.set('device', shared); else pages.delete('device');
    await drawn.close();
  }
});

// THE JOURNEY, MEASURED. On every page it shows, at every device that shows it, its centre is the screen's centre. It
// is the one position the five steps have, whichever page they are on. The two narrow pointer widths are where the
// lockup's flank reaches its own width and pushes the journey: an offset that assumed equal flanks drifted there.
test('the page journey sits on the screen centre on every page and every device that shows it', async () => {
  const pageCases: Array<[string, string, string]> = [['#buildTop', STAGES, 'Assemble']];
  for (const device of [...DEVICES, probe(1004, 900, 'desktop'), probe(1010, 900, 'desktop')]) {
    for (const [header, body, active] of pageCases) {
      await measure({ desc: device.name, target: header, device, body, fill: [[header + ' .journey', journeyHTML(active)]], expect: {} });
      const open = await pageFor('device');
      const at = await open.page.evaluate((selector: string) => {
        const journey = document.querySelector(selector + ' > .journey');
        if (!journey || getComputedStyle(journey).display === 'none') return null;
        const r = journey.getBoundingClientRect(), corner = document.querySelector(selector + ' > .island-corner');
        const body = getComputedStyle(document.body), px = (name: string) => parseFloat(body.getPropertyValue(name));
        const end = corner && getComputedStyle(corner).display !== 'none' ? corner.getBoundingClientRect().right : null;
        const gutter = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--sb-gutter')) || 0;
        return { centre: (r.left + r.right) / 2, screen: window.innerWidth / 2, end, inset: window.innerWidth - Math.max(px('--island-dock-inset') + px('--island-pad'), gutter) };
      }, header);
      if (!at) continue;
      assert.ok(Math.abs(at.centre - at.screen) <= 0.5, device.name + ' ' + header + ': the journey centre is ' + at.centre + ', the screen centre ' + at.screen);
      // Its controls end on the floating header's right inset, measured with the real scrollbar gutter.
      if (at.end !== null) assert.ok(Math.abs(at.end - at.inset) <= 0.5, device.name + ' ' + header + ': the About ends at ' + at.end + ', off the floating header\'s inset ' + at.inset);
    }
  }
});

// A COMBINED BUILD'S PART SECTION, RUN. The device page builds a section with the real core/primitives.ts partSectionEl
// and fills its strip with the real renderBuildChoiceStripRows, the way builder/reader-stages.ts does. Its markup is
// PART_SECTION's, its strip is laid out the moment it is filled, its heading opens and closes its body, a closed part
// stays closed when the same build is drawn again, and another build starts with every part open.
test('a part section is the markup the rows above pin, lays out its strip at once and keeps its state for one build only', async () => {
  await measure({ desc: 'part section', target: '#buildTiles', device: deviceNamed('laptop'), body: STAGES, expect: {} });
  const open = await pageFor('device');
  const cell = '<span class="build-choice-cell" data-axis="a"><b>Axis</b><span>Value</span></span>';
  const seen = await open.page.evaluate(async (html: string) => {
    const modulePath = '/core/primitives.js';
    const primitives = await import(modulePath) as typeof import('../core/primitives.js');
    const host = document.querySelector<HTMLElement>('#buildTiles');
    if (!host) throw new Error('no stage grid');
    const collapse = primitives.partCollapse();
    let laid = '';
    const draw = (build: string): void => {
      host.replaceChildren();
      collapse.scope(build);
      primitives.partSectionEl(host, 'Frame', collapse, strip => {
        primitives.renderBuildChoiceStripRows(strip, [html], row => row);
        laid = strip.style.getPropertyValue('--strip-cols');
      });
    };
    const part = () => {
      const head = host.querySelector<HTMLButtonElement>('.build-part-head'), body = host.querySelector<HTMLElement>('.build-part-body');
      if (!head || !body) throw new Error('no part section');
      return { head, body };
    };
    const state = () => {
      const { head, body } = part();
      return { expanded: head.getAttribute('aria-expanded'), hidden: body.hidden, display: getComputedStyle(body).display };
    };
    draw('fixed-base|A');
    const copy = host.cloneNode(true) as HTMLElement;
    copy.querySelectorAll('[style]').forEach(el => el.removeAttribute('style'));
    const first = { markup: copy.innerHTML, laid, state: state() };
    part().head.click();
    const closed = state();
    draw('fixed-base|A');
    const redrawn = state();
    part().head.click();
    const reopened = state();
    part().head.click();
    draw('fixed-base|B');
    return { first, closed, redrawn, reopened, nextBuild: state() };
  }, cell);
  assert.equal(seen.first.markup, PART_HEAD_AND_STRIP + '</div>', 'the fixture the rows above measure is the markup partSectionEl builds');
  assert.equal(seen.first.laid, '1', 'the strip is in the page when it is filled, so it is laid out at once, not on a later resize');
  assert.deepEqual(seen.first.state, { expanded: 'true', hidden: false, display: 'contents' }, 'a part starts open');
  assert.deepEqual(seen.closed, { expanded: 'false', hidden: true, display: 'none' }, 'its heading closes it');
  assert.deepEqual(seen.redrawn, { expanded: 'false', hidden: true, display: 'none' }, 'and it stays closed when the same build is drawn again');
  assert.deepEqual(seen.reopened, { expanded: 'true', hidden: false, display: 'contents' }, 'its heading opens it again');
  assert.deepEqual(seen.nextBuild, { expanded: 'true', hidden: false, display: 'contents' }, 'a part closed in one build is open in the next');
});
