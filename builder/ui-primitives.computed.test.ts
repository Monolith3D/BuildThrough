// What the browser makes of the stylesheets: the real sheets on the real Builder shell, or on the smallest markup a selector needs, read with
// getComputedStyle. The tables are the look. A change of the look changes a row here, in the same change as the stylesheet.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { chromium } from 'playwright';
import { emittedScript } from '../tests/browser_emit.support.ts'
import type { Browser, BrowserContext, CDPSession, Page } from 'playwright';
import { builderShellHTML } from './shell.ts';
import { NEUTRAL_THEME } from '../core/theme.ts';
import { CLOSE_MARK_HTML, ENTRY_MARKS_HTML, journeyHTML, tileCaptionHTML } from '../core/primitives.ts';
import { solveIslandFrame } from '../core/island-frame.ts';
import type { DeviceCategory } from '../core/island-frame.ts';

// The sheets in the order builder.html links them.
const BUILDER_SHEETS = ['assets/monolith-ui-contracts.css', 'assets/monolith-ui-primitives.css', 'core/tokens.css',
  'core/types.css', 'core/showroom.css', 'core/chrome.css', 'core/studio.css', 'core/edge-fade.css'];
const ROOT = new URL('../', import.meta.url);
const documentHTML = (sheets: readonly string[]): string => '<!doctype html><html lang="en" class="dev-pointer"><head><meta charset="utf-8">'
  + sheets.map(path => '<style>' + readFileSync(new URL(path, ROOT), 'utf8') + '</style>').join('')
  + '</head><body class="m-ui-root"></body></html>';

// The tokens of core/tokens.css, as getComputedStyle spells them.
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
// N equal tracks: the auto-fit grids are pinned by how many columns they make, not by the width they happen to divide, so a scrollbar or a padding elsewhere does not move these rows.
const equalTracks = (n: number): RegExp => new RegExp('^([\\d.]+px)' + '( \\1)'.repeat(n - 1) + '( 0px)*$');

// ── fixtures: the real shell, and the markup the app fills into it ──────────────────────────────
const SHELL = builderShellHTML(NEUTRAL_THEME);
interface TileOptions { cls?: string; coverCls?: string; coverStyle?: string; coverInner?: string; ix?: string | number; name?: string; chip?: string | number; meta?: string; facts?: string | null; pv?: string; attrs?: string; mark?: string }
// core/primitives.ts tileEl, as a string: it builds with document.createElement, so it cannot run here.
function tileHTML(o: TileOptions): string {
  return '<div class="btile' + (o.cls ? ' ' + o.cls : '') + '"' + (o.attrs ? ' ' + o.attrs : '') + '>'
    + '<div class="cover' + (o.coverCls ? ' ' + o.coverCls : '') + '"' + (o.coverStyle ? ' style="' + o.coverStyle + '"' : '') + '>' + (o.coverInner || '') + '</div>'
    + '<div class="body">' + (o.mark ? '<span class="entrymark">' + o.mark + '</span>' : '') + tileCaptionHTML(o) + '<div class="meta">' + (o.meta || '') + '</div>'
    + (o.facts != null ? '<div class="facts">' + o.facts + '</div>' : '') + '<div class="pv">' + (o.pv || '') + '</div></div></div>';
}
const RAIL = '<span class="stage-thumb"></span><span class="bar"></span>';
const stageTile = (state: string, ix = 1): string => tileHTML({ cls: 'stagetile' + (state ? ' ' + state : ''), coverCls: 'stagecover',
  coverStyle: '--stage-progress:50%;--stage-segment:25.0000%', coverInner: RAIL, ix, name: 'Frame', chip: '4 step', facts: '4 parts', pv: 'Play', attrs: 'tabindex="0"' });
const entryTile = (cls: string, mark = ''): string => tileHTML({ cls, coverCls: 'cfgcover', name: 'Configure', meta: 'Pick your build', pv: 'Edit', mark });
const STAGE_TILES = stageTile('done', 1) + stageTile('inprogress', 2) + stageTile('ready', 3) + stageTile('seqlocked', 4) + stageTile('', 5);
const BUILD_TILES = '<div class="buildentry">' + entryTile('cfgtile', ENTRY_MARKS_HTML.configure) + entryTile('delivtile', ENTRY_MARKS_HTML.parts) + '</div>' + STAGE_TILES;
const CRUMBS = '<a class="clink" data-ci="0">Projects</a><span class="csep">&gt;</span><a class="clink" data-ci="1">Example</a><span class="csep">&gt;</span><span class="ccur">Guided setup</span>';
const stripVars = (cells: number, width: number, vars: string): string => strip(cells, width).replace('<div class="build-choice-strip">', '<div class="build-choice-strip" style="' + vars + '">');
const strip = (cells: number, width: number): string => '<div style="width:' + width + 'px"><div class="build-choice-strip">'
  + Array.from({ length: cells }, (_, i) => '<span class="build-choice-cell" data-axis="a' + i + '"><b>Axis ' + i + '</b><span>Value</span></span>').join('')
  + '</div></div>';
// builder/reader-stages.ts partSection, as a string: the part's button, then its body of choices and tiles.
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
// builder/reader-deliverables.ts buildBomTable and builder/bom-details.ts bomDrawerHtml, as strings: a category with a shut part, an open part and its drawer, a plain part, and a printed part carrying its file links.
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
// assets/package/checklist.js, as the packaged sheet runs it: a tick cell leads each BOM row, the label around the hidden native box and the chrome mark that draws it.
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
// The Configure form's own markup (core/config-ui.ts): a field label, a row, and the fused well a stepper and a choice field share.
const CFG_FORM = '<div class="cfg-selector"><div class="cs"><div class="csl">Material</div>'
  + '<div class="seg fused"><span class="segthumb"></span><button class="stab on">Machined</button><button class="stab">Printed</button></div>'
  + '<div class="seg fused stepper"><button class="stab" id="stepDown">-</button><input class="stepin" value="300"><button class="stab" id="stepUp" disabled>+</button></div>'
  + '</div></div>';

// Resolves a design value in the target's own font and layout context, rather than pinning a system font's pixel metrics.
interface CSSReference { css: string }
type Expect = Record<string, string | RegExp | CSSReference>;
interface Row {
  desc: string;                      // the replaced assert's message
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
type Seen = readonly [desc: string, target: string, expect: Expect, more?: Pick<Row, 'pseudo' | 'state'>];
/** What one page shows: the page is said once, then a line for each element. */
const on = (page: Partial<Row>, ...seen: Seen[]): Row[] => seen.map(([desc, target, expect, more]) => ({ ...page, desc, target, expect, ...more }));

const BUILDER = 'm-ui-root builderdeploy booted';
const ASSEMBLE = BUILDER + ' preview';
const CONFIGURE = BUILDER + ' config';
const STAGES = BUILDER + ' builder';
const SIDEBAR = { 'data-island-placement': 'sidebar', 'data-corner-slot': 'island', 'data-device': 'desktop' };
const BOTTOMBAR = { 'data-island-placement': 'bottombar', 'data-corner-slot': 'header', 'data-device': 'desktop' };
const PHONE = { 'data-island-placement': 'bottombar', 'data-corner-slot': 'header', 'data-device': 'mobile' };
const EDITOR = 'm-ui-root';
const STAGE_FILL = [['#buildTiles', BUILD_TILES], ['#buildTop .journey', journeyHTML('Assemble')]] as const;
// The shell with the next-stage block open, the way the drawer leaves it (core/primitives.ts setDrawerOpen).
const SHELL_NEXT_OPEN = SHELL.replace('<div class="pvnext island-mod pvcollapsed" id="pvNext"></div>', '<div class="pvnext island-mod" id="pvNext"></div>');
if (SHELL_NEXT_OPEN === SHELL) throw new Error('the Builder shell no longer ships the next-stage block collapsed under this markup');

const ROWS: Row[] = [
  // TOKENS (core/tokens.css :root)
  ...on({},
    ['stage and project thumbnails use the light showroom surface (bg2 one step deeper at the floor end only)', ':root', { '--thumb-bg0': '#f2f2f2', '--thumb-bg1': '#e6e6e6', '--thumb-bg2': '#d2d2d2' }]),
  ...on({ fixture: '<i id="ch" style="color:rgb(var(--accent-rgb));background-color:var(--accent)"></i>' },
    ['the accent channel is the accent', '#ch', { color: C.accent, 'background-color': C.accent }]),
  ...on({ fixture: '<i id="ch" style="color:rgb(var(--primary-rgb));background-color:var(--primary)"></i>' },
    ['the primary channel is the primary', '#ch', { color: C.primary, 'background-color': C.primary }]),
  ...on({ fixture: '<i id="ch" style="color:rgb(var(--primary-hi-rgb));background-color:var(--primary-hi)"></i>' },
    ['the lighter primary channel is the lighter primary', '#ch', { color: C.primaryHi, 'background-color': C.primaryHi }]),
  ...on({ fixture: '<i id="ch" style="color:rgb(var(--panel-rgb));background-color:var(--panel)"></i>' },
    ['the panel channel is the panel', '#ch', { color: C.panel, 'background-color': C.panel }]),
  ...on({ body: BUILDER },
    ['the touch floor is the one control size', 'body', { '--touch-target': '36px' }]),
  ...on({ fixture: '<i id="ch" style="color:rgb(var(--bg-rgb));background-color:var(--bg)"></i>' },
    ['the canvas channel is the canvas', '#ch', { color: C.canvas, 'background-color': C.canvas }]),
  // THE HEADER: one module, two variants (builderPageTopHTML)
  ...on({ body: ASSEMBLE, attrs: SIDEBAR },
    ['playback shares the one fixed header box with every other Builder surface; the floating header does NOT reserve a gutter: its scrollbar is fully transparent, so reserving one only narrowed the header content box', '#pvTop',
      { '--builder-header-pad-x': '22px', height: '54px', 'min-height': '54px', 'box-sizing': 'border-box', 'padding-top': '5px', 'padding-bottom': '5px', 'padding-left': '22px',
        'padding-right': '34px', 'align-items': 'center', 'column-gap': '12px', 'border-bottom-width': '0px', 'overflow-x': 'hidden', 'overflow-y': 'auto', 'scrollbar-gutter': 'auto',
        'scrollbar-width': 'thin', 'background-color': C.clear, 'border-bottom-color': C.clear }],
    ['every Builder title lockup explicitly centers the title and BETA badge in the concept flex row', '#pvTop .t-title', { display: 'flex', 'align-items': 'center', 'column-gap': '8px' }]),
  ...on({ body: STAGES, fill: STAGE_FILL, vars: { '--sb-gutter': '0px' } },
    ['every Builder surface uses one fixed header box, including Guided Setup', '#buildTop',
      { height: '54px', 'padding-top': '5px', 'padding-left': '22px', 'padding-right': '22px', 'column-gap': '12px', 'border-bottom-width': '0px' }]),
  ...on({ html: 'dev-touch', body: ASSEMBLE, attrs: SIDEBAR },
    ['touch keeps the same header box: its tallest control is the same 44px tray, so nothing is re-pointed', '#pvTop', { 'padding-top': '5px', 'padding-bottom': '5px', height: '54px' }]),
  ...on({ viewport: [700, 800], body: STAGES, fill: STAGE_FILL },
    ['the two insets a Builder page uses are 22px and, under its own width rule, 16px', '#buildTop', { '--builder-header-pad-x': '16px', 'padding-left': '16px' }]),
  ...on({ viewport: [979, 800], body: STAGES, fill: STAGE_FILL },
    ['the page pad narrows at 980px, for the page header and the page content together', '#buildTop', { 'padding-left': '16px' }],
    ['the page pad narrows at 980px, for the page header and the page content together (the content)', '#buildTiles', { 'padding-left': '16px', 'padding-right': '16px' }],
    ['a page narrower than 980px keeps its journey compact, the current step named and the others numbered', '#buildTop .journey .jstep:not(.active) .jlbl', { display: 'none' }],
    ['and in its place at the centre', '#buildTop .journey', { display: 'flex' }]),
  ...on({ viewport: [980, 800], body: STAGES, fill: STAGE_FILL },
    ['and a page 980px wide keeps the 22px pad', '#buildTop', { 'padding-left': '22px' }],
    ['a page journey keeps every label down to the narrowest page that shows it', '#buildTop .journey .jstep:not(.active) .jlbl', { display: 'block' }]),
  ...on({ viewport: [1440, 900], body: STAGES, fill: STAGE_FILL },
    ['a page header spans the screen: no column margins, the lockup on the page pad from the left edge', '#buildTop', { 'margin-left': '0px', 'margin-right': '0px', 'padding-left': '22px' }],
    ['the journey connectors are 8px at every width', '#buildTop .journey .jsep', { width: '8px' }]),
  ...on({ viewport: [1440, 900], body: STAGES, fill: STAGE_FILL, vars: { '--sb-gutter': '10px' } },
    ['a page header hands the scrollbar gutter back out of its right pad, so its grid stays centred on the screen', '#buildTop', { 'padding-right': '12px' }],
    ['and a scrollbar gutter does not move them: the right pad pays it, not the controls\' margin', '#buildTop > .island-corner', { 'margin-right': '12px' }]),
  ...on({ viewport: [1440, 900], body: STAGES, fill: STAGE_FILL, vars: { '--sb-gutter': '0px' } },
    ['a page header\'s controls stand on the floating header\'s right inset: 34px from the right edge, 12px inside the pad', '#buildTop > .island-corner', { 'margin-right': '12px' }]),
  ...on({ viewport: [1440, 900], body: STAGES, fill: STAGE_FILL, vars: { '--sb-gutter': '30px' } },
    ['a scrollbar wider than the page pad is handed back past the pad, as a negative right margin', '#buildTop', { 'padding-right': '0px', 'margin-right': '-8px' }],
    ['and does not move the controls, which it does not reach: they stay on the 34px inset', '#buildTop > .island-corner', { 'margin-right': '12px' }]),
  ...on({ viewport: [1440, 900], body: STAGES, fill: STAGE_FILL, vars: { '--sb-gutter': '40px' } },
    ['a scrollbar wider than the controls\' 34px inset moves them to its edge, never under it', '#buildTop > .island-corner', { 'margin-right': '18px' }]),
  ...on({ body: STAGES, fill: STAGE_FILL },
    ['a page header has no fill and no rule of its own: it is painted with the page ground; a tile is its own stacking context, so nothing in it can paint over the page header: the sticky header is at 2', '#buildTop',
      { 'background-color': C.canvas, 'border-bottom-width': '0px', position: 'sticky', 'z-index': '2' }],
    ['every Builder journey is anchored to the true screen center with the shared gap', '#buildTop .journey', { position: 'static', 'column-gap': '7px' }]),
  ...on({ viewport: [779, 800], body: STAGES, fill: STAGE_FILL },
    ['a page narrower than 780px, where even the compact journey would meet the lockup, hides it rather than moving it', '#buildTop .journey', { display: 'none' }]),
  ...on({ viewport: [1600, 900], body: CONFIGURE, attrs: SIDEBAR, fill: [['#cfgTop .journey', journeyHTML('Configure')]] },
    ['the floating header over the scene carries the journey too, offset by half its inset difference onto the screen centre', '#cfgTop .journey', { display: 'flex', position: 'relative', left: '6px' }]),
  ...on({ viewport: [1311, 900], body: CONFIGURE, attrs: SIDEBAR, fill: [['#cfgTop .journey', journeyHTML('Configure')]] },
    ['beside a pointer sidebar it goes compact below 1312px, the current step named and the others numbered, rather than run into the island', '#cfgTop .journey .jstep:not(.active) .jlbl', { display: 'none' }],
    ['and keeps the current step named', '#cfgTop .journey .jstep.active .jlbl', { display: 'block' }]),
  ...on({ body: ASSEMBLE, attrs: BOTTOMBAR },
    ['over a pointer bottom bar the floating header ends on the bar\'s content edge, its 16px inset and its 16px pad', '#pvTop', { 'padding-right': '32px', 'padding-left': '22px' }]),
  ...on({ html: 'dev-touch', body: ASSEMBLE, attrs: { ...BOTTOMBAR, 'data-device': 'tablet' }, fill: [['#pvTop', '<div class="island-corner"></div>']] },
    ['the cluster changes no inset: a touch header carrying it over a bottom bar keeps the 16px scene inset and the bar\'s 16px pad', '#pvTop', { 'padding-right': '16px', 'padding-left': '16px' }]),
  ...on({ html: 'dev-touch', body: ASSEMBLE, attrs: { ...SIDEBAR, 'data-device': 'tablet' } },
    ['a touch sidebar header ends on the island pad, 18px, with the cluster in the island', '#pvTop', { 'padding-right': '18px', 'padding-left': '16px' }],
    ['no floating header floors its third zone with an empty grid item any more', '#pvTop', { content: 'none' }, { pseudo: '::after' }]),
  ...on({ html: 'dev-touch', body: ASSEMBLE, attrs: { ...SIDEBAR, 'data-device': 'tablet', 'data-corner-slot': 'header' }, fill: [['#pvTop', '<div class="island-corner"></div>']] },
    ['a touch sidebar with the cluster in the header keeps the same insets: the tray stands over the island\'s corner on the island pad', '#pvTop', { 'padding-right': '18px', 'padding-left': '16px' }]),
  ...on({ html: 'dev-touch', body: ASSEMBLE, attrs: { ...SIDEBAR, 'data-device': 'tablet', 'data-corner-slot': 'header' } },
    ['and the island makes the room instead: its content starts 60px down the screen, under the header band', '#pvIsland', { 'padding-top': '60px' }]),
  ...on({ body: ASSEMBLE, attrs: { ...SIDEBAR, 'data-corner-slot': 'header' } },
    ['a pointer sidebar too short for the strip clears the same band from its own 16px inset', '#pvIsland', { 'padding-top': '44px', top: '16px' }]),
  ...on({ html: 'dev-touch', body: ASSEMBLE, attrs: { ...PHONE } },
    ['a bottom bar is below the band and clears nothing: it starts its content 10px under its own top edge', '#pvIsland', { 'padding-top': '10px' }]),
  ...on({ body: EDITOR + ' preview', fixture: '<div class="stage" style="position:relative;width:1000px;height:600px"><div id="pvTop" class="bartop floatbar"><span class="journey"></span></div></div>' },
    ['the legacy Builder preview retains its offset without leaking it into the shared Builder primitive', '#pvTop .journey', { position: 'absolute', left: '302px' }]),
  // PAGE HEADS: kicker, crumbs, lead (builderPageIntroHTML)
  ...on({ body: BUILDER + ' guide' },
    ['Guided Setup shares the static Builder phase-head top rhythm', '#guideHd', { 'padding-top': '18px' }],
    ['all static Builder phase kickers, including Guided Setup, use the concept kicker typography', '#guideHd .k',
      { 'font-weight': '600', 'font-size': '11px', 'line-height': '11px', 'font-family': BUILDER_MONO, 'text-transform': 'uppercase', 'letter-spacing': '1.54px' }],
    ['Guided Setup shares the concept phase-lead spacing, color, and type', '#guideHd .lead', { color: C.muted, 'font-size': '13px', 'margin-top': '6px' }]),
  ...on({ body: BUILDER + ' guide', fill: [['#guideHd .crumbs', CRUMBS]] },
    ['Guided Setup shares the concept breadcrumb row spacing', '#guideHd .crumbs', { 'column-gap': '9px', 'margin-bottom': '11px' }],
    ['Assemble, Guided Setup, and Download share the concept breadcrumb geometry', '#guideHd .crumbs .clink', { height: '36px', color: C.txt, 'font-size': '13px', 'font-weight': '500' }],
    ['the current crumb is the quiet one, since the page eyebrow already names it', '#guideHd .crumbs .ccur', { color: C.muted, 'font-size': '13px' }]),
  // TILES: the stage and project tile (tileEl)
  ...on({ body: STAGES, fill: STAGE_FILL },
    ['stage and project cover fallbacks use the same light thumbnail tokens; no hairline under any tile cover: the light plate showed through it as a white seam between the rail and the title block', '#buildTiles .stagetile.done .cover',
      { 'background-image': 'linear-gradient(0deg, rgba(39, 39, 39, 0.34) 0%, rgba(39, 39, 39, 0.12) 10%, rgba(39, 39, 39, 0) 26%), radial-gradient(60% 42% at 50% 66%, rgba(147, 147, 147, 0.16) 0%, rgba(122, 122, 122, 0.05) 50%, rgba(122, 122, 122, 0) 100%), radial-gradient(74% 62% at 50% 58%, rgba(39, 39, 39, 0) 34%, rgba(39, 39, 39, 0.13) 66%, rgba(39, 39, 39, 0.42) 100%), radial-gradient(78% 46% at 50% 2%, rgba(255, 255, 255, 0.72) 0%, rgba(255, 255, 255, 0) 72%), linear-gradient(rgb(242, 242, 242) 0%, rgb(230, 230, 230) 56%, rgb(210, 210, 210) 100%)',
        'border-bottom-width': '0px' }],
    ['the builder keeps the plate weave on, at half the authoring opacity', '#buildTiles .stagetile.done .cover', { opacity: '0.1' }, { pseudo: '::before' }],
    ['stage thumbnails keep their fit, layer, and transition; the stage thumbnail stops inside the rail and zooms from its top line, so it never meets the cover\'s bottom edge', '#buildTiles .stagetile.done .stage-thumb',
      { 'z-index': '1', 'object-fit': 'cover', 'transition-property': 'transform, filter', 'transition-duration': '0.5s, 0.18s', 'transition-timing-function': 'cubic-bezier(0.2, 0.7, 0.2, 1), ease',
        'clip-path': 'inset(0px 0px 5px)', 'transform-origin': '198px 291px' }],
    ['stage actions use the concept\'s centered 44px footer', '#buildTiles .stagetile.done .pv', { height: '44px', 'min-height': '44px' }],
    ['the 38px rail and the 30px figure belong to the stage TILE alone now', '#buildTiles .stagetile:not(.done):not(.inprogress):not(.seqlocked):not(.ready) .nm .ix',
      { width: '38px', 'margin-top': '-1px', color: 'rgba(255, 255, 255, 0.8)', 'font-weight': '500', 'font-size': '30px', 'line-height': '30px', 'font-family': BUILDER_MONO, 'letter-spacing': 'normal' }],
    ['the tile name typography stays on the tiles', '#buildTiles .stagetile.done .nm .gname', { color: C.txt, 'font-size': '15px', 'font-weight': '600', 'line-height': '19.5px', 'text-wrap-style': 'pretty' }],
    ['a stage card has no empty line for a description', '#buildTiles .stagetile.done .meta', { display: 'none' }],
    ['the part count has the type of the description on a project card', '#buildTiles .stagetile.done .facts', { 'margin-top': '7px', color: C.muted, 'font-family': UI_FAMILY, 'font-size': '13px', 'line-height': '18.85px' }],
    ['and is quiet on a locked stage', '#buildTiles .stagetile.seqlocked .facts', { color: C.low, 'font-size': '13px' }],
    ['stage tile bodies keep their rhythm', '#buildTiles .stagetile.done .body',
      { height: /^115\.3\d*px$/, 'padding-top': '13px', 'padding-right': '15px', 'padding-bottom': '0px', 'padding-left': '15px', display: 'grid', 'column-gap': '15px' }],
    ['locked stage actions sit on the token rather than a literal that opts out of it', '#buildTiles .stagetile.seqlocked .pv', { 'background-color': C.code, color: C.low }],
    ['stage hover keeps the concept chrome and only lifts the tile, by an offset rather than a transform', '#buildTiles .stagetile.done', { top: '-2px', transform: 'none' }, { state: ['hover'] }],
    ['actionable stage tiles keep their rest chrome, with the accent-tinted second layer', '#buildTiles .stagetile.done',
      { 'border-top-color': 'rgba(255, 255, 255, 0.12)', 'box-shadow': 'rgba(0, 0, 0, 0) 0px 0px 0px 0px, rgba(0, 0, 0, 0.34) 0px 2px 10px 0px, rgba(217, 217, 217, 0.24) 0px 8px 22px -10px' }],
    ['the rim replaces the lighter border on the one actionable tile', '#buildTiles .stagetile.ready', { 'border-top-color': C.line }],
    ['the keyboard ring is appended to the composed shadow, never overridden by the tint', '#buildTiles .stagetile.ready', { 'box-shadow': /^rgb\(250, 250, 250\) 0px 0px 0px 2px, / }, { state: ['focus', 'focus-visible'] }],
    ['the Builder\'s stage grid is three columns on a wide page, with a 16px gap', '#buildTiles', { 'grid-template-columns': equalTracks(3), 'column-gap': '16px', 'row-gap': '16px' }],
    ['the entry row spans the grid and divides itself between the entries it holds', '#buildTiles > .buildentry', { 'grid-template-columns': equalTracks(2), 'column-gap': '16px' }],
    ['setup cards use a literal icon column and concept text spacing', '#buildTiles .cfgtile .body', { 'grid-template-columns': /^32px [\d.]+px [\d.]+px$/, 'column-gap': '14px', 'row-gap': '4px', 'padding-right': '16px' }],
    ['the lit foot keeps the hairline above it, flush and framed on top only', '#buildTiles .stagetile.ready .pv',
      { ...hairline('top'), 'border-left-width': '0px', 'border-bottom-width': '0px', 'background-image': 'linear-gradient(rgb(224, 224, 224), rgb(208, 208, 208))', color: C.onPrimary }]),
  ...on({ body: STAGES, fixture: '<div style="width:320px">' + tileHTML({ cls: 'stagetile', coverCls: 'stagecover', coverInner: RAIL, name: 'Frame' }) + '</div>' },
    ['the progress value is declared on the cover and the rail reads it from there', '.stagetile .cover', { '--stage-progress': '0%' }],
    ['a card keeps the line of its part count free until the list is there', '.stagetile .body', { height: /^115\.3\d*px$/ }]),
  ...on({ body: STAGES, fixture: '<div style="width:320px">' + tileHTML({ cls: 'stagetile projtile', coverCls: 'stagecover projectcover', name: 'Frame', meta: 'A frame', facts: 'Opens outside the Builder.', pv: 'Open' }) + '</div>' },
    ['the reason on a project card keeps its size', '.projtile .facts', { 'font-size': '11px', 'line-height': '11px', 'letter-spacing': '0.11px', color: C.low }]),
  ...on({ body: STAGES, fixture: '<div style="width:320px">' + tileHTML({ cls: 'stagetile projtile', coverCls: 'stagecover projectcover', name: 'Frame', facts: '', pv: 'Open' }) + '</div>' },
    ['a project card without a text keeps its height', '.projtile .body', { height: '90.5px' }]),
  ...on({ body: STAGES, fill: [['#buildTiles', stageTile('ready drawing', 1)]] },
    ['the outline of the part count is thinner than the one of the name', '#buildTiles .stagetile .facts', { top: '4px', bottom: '4px', width: /^[\d.]+px$/ }, { pseudo: '::after' }],
    ['and the outlines have the height of the card', '#buildTiles .stagetile .body', { height: /^115\.3\d*px$/ }]),
  ...on({ body: STAGES, fixture: '<div style="width:320px">' + stageTile('done') + '</div>' },
    ['stage progress spans the cover and remains proportional to watched steps', '.stagetile .cover .bar',
      { width: '318px', 'z-index': '3', 'box-shadow': 'rgba(0, 0, 0, 0.55) 0px 1px 0px 0px inset, rgba(0, 0, 0, 0.55) 0px -1px 3px 0px' }]),
  ...on({ body: EDITOR, fixture: '<div style="width:320px">' + tileHTML({ name: 'Frame', pv: 'Open' }) + '</div>' },
    ['tile bodies share one vertical rhythm', '.btile .body', { 'min-height': '116px' }],
    ['tile actions share one explicit height', '.btile .pv', { 'flex-basis': '36px', 'min-height': '36px' }]),
  ...on({ body: STAGES, fill: [['#buildTiles', stageTile('done', 1) + stageTile('ready', 2)]] },
    ['and two stages keep the third column rather than stretching across the page', '#buildTiles', { 'grid-template-columns': /^([\d.]+px) \1 \1$/ }]),
  ...on({ body: STAGES, fill: [['#buildTiles', stageTile('inprogress', 1).replace('>Play<', '>Resume <span class="pvcount">4 / 11</span><')]] },
    ['Resume says how far: the counter sits 10px after the word, in the pale accent\'s figures', '#buildTiles .stagetile.inprogress .pvcount',
      { display: 'block', 'font-size': '11px', 'font-weight': '400', 'font-variant-numeric': 'tabular-nums', color: 'rgba(255, 255, 255, 0.8)' }],
    ['the resume foot lays the word and the counter out in one centred row', '#buildTiles .stagetile.inprogress .pv', { display: 'flex', 'column-gap': '10px', 'justify-content': 'center', 'align-items': 'center' }]),
  ...on({ viewport: [375, 800], body: STAGES, fill: STAGE_FILL },
    ['tile rows keep the mobile-safe one-column minimum without horizontal overflow', '#buildTiles', { 'grid-template-columns': /^[\d.]+px$/ }]),
  // A COMBINED BUILD'S PART SECTIONS (builder/reader-stages.ts buildBuildTiles)
  ...on({ body: STAGES, fill: [['#buildTiles', PART_SECTION]] },
    ['a part heading is a quiet full-width button in the stage grid', '#buildTiles > .build-part-head',
      { 'grid-column-start': '1', 'grid-column-end': '-1', display: 'flex', 'min-height': '42px', 'background-color': C.clear, ...noBorder, cursor: 'pointer' }],
    ['its chevron points down while the part is open', '#buildTiles > .build-part-head', { width: '16px', height: '16px', 'background-color': C.accent, transform: 'matrix(0, 1, -1, 0, 0, 0)' }, { pseudo: '::before' }],
    ['and its choices, tiles and note stay items of the stage grid, the strip across every column', '#buildTiles .build-part-body > .build-choice-strip', { 'grid-column-start': '1', 'grid-column-end': '-1', 'margin-top': '0px' }]),
  ...on({ body: STAGES, fill: [['#buildTiles', PART_SECTION.replace('aria-expanded="true"', 'aria-expanded="false"').replace('class="build-part-body"', 'class="build-part-body" hidden')]] },
    ['a closed part hides its choices, tiles and note', '#buildTiles .build-part-body', { display: 'none' }]),
  // THE BUILD-CHOICE STRIP (renderBuildChoiceStrip)
  ...on({ body: STAGES, fixture: stripVars(9, 1236, '--strip-cols:9;--strip-track:auto') },
    ['one row of content-sized columns where every choice fits', '.build-choice-strip', { 'grid-template-columns': /^([\d.]+px ){8}[\d.]+px$/ }]),
  ...on({ body: STAGES, fixture: stripVars(9, 788, '--strip-cols:3;--strip-track:minmax(0,1fr)') },
    ['equal columns in balanced rows where they do not', '.build-choice-strip', { 'grid-template-columns': equalTracks(3) }],
    ['a label never breaks across two lines', '.build-choice-cell b', { 'white-space': 'nowrap', 'text-overflow': 'ellipsis' }],
    ['cells are ruled by shadows the panel clips, so any row count reads as one ruled grid', '.build-choice-cell', { 'box-shadow': /-1px 0px 0px 0px.*0px -1px 0px 0px/ }]),
  ...on({ body: STAGES, fixture: stripVars(9, 358, '--strip-cols:2;--strip-track:minmax(0,1fr);--strip-last-span:2') },
    ['and the last cell closes its row', '.build-choice-cell:last-child', { 'grid-column-start': 'span 2' }]),
  ...on({ body: STAGES, fixture: strip(8, 1236) },
    ['configuration facts are a recessed read-only panel: fill, hairline, 16px, no hover', '.build-choice-strip',
      { 'overflow-x': 'hidden', ...hairline('top'), ...hairline('left'), 'border-top-left-radius': '16px', 'border-bottom-right-radius': '16px', 'background-color': C.code, 'box-shadow': 'rgba(255, 255, 255, 0.04) 0px 1px 0px 0px inset' }],
    ['configuration facts retain the concept\'s transparent label and value hierarchy', '.build-choice-cell', { 'flex-direction': 'column', 'align-items': 'flex-start', 'background-color': C.clear }],
    ['configuration labels retain the concept\'s compact technical labeling', '.build-choice-cell b', { 'font-family': BUILDER_MONO }]),
  // THE ISLAND: one component, two forms
  ...on({ body: CONFIGURE, attrs: SIDEBAR },
    ['the sidebar still starts from the width the Configure sidebar uses', '#cfgBar', { '--island-max-w': '380px', '--cfg-island-w': '380px', width: '380px' }]),
  ...on({ body: ASSEMBLE, attrs: SIDEBAR },
    ['a transport segment is the one 36px control size, in a 44px tray', '#pvIsland', { '--island-seg-h': '36px', '--island-rail-h': '6px', '--island-foot-gap': '12px', '--island-cluster-h': '58px' }]),
  ...(['mobile', 'tablet'] as const).map((device): Row => ({ desc: 'a touch island is edge to edge with no inset, and its foot clears the gesture bar inside the bar\'s 22px floor (' + device + ')', html: 'dev-touch', body: ASSEMBLE, attrs: { ...BOTTOMBAR, 'data-device': device }, target: '#pvIsland', expect: { '--island-inset': '0px', 'box-sizing': 'border-box', left: '0px', right: '0px', bottom: '0px', 'padding-bottom': '22px' } })),
  ...on({ body: EDITOR + ' config', fixture: '<div class="stage" style="position:relative;width:1280px;height:800px"><div id="cfgBar"></div></div>' },
    ['the options island keeps one 16px inset on its top, right and bottom edges', '#cfgBar', { display: 'flex', top: '16px', right: '16px', bottom: '16px', '--cfg-island-w': '380px' }]),
  // THE ISLAND CORNER: the cluster (islandCornerHTML)
  ...on({ body: ASSEMBLE, attrs: SIDEBAR },
    ['the island slot holds one tray in its top right corner, on the island pad, standing on the floor of the 58px strip', '#pvCorner',
      { 'align-self': 'flex-end', height: '44px', 'margin-top': '14px', 'margin-bottom': '0px', 'margin-right': '18px', 'padding-left': '3px', 'padding-right': '3px', 'border-top-left-radius': '999px',
        'background-color': 'rgba(27, 27, 27, 0.72)', ...hairline('bottom', 'rgba(255, 255, 255, 0.1)') }],
    ['the cluster is a plain flex row now - it is never absolutely positioned inside the island', '#pvCorner', { display: 'flex', position: 'static', 'column-gap': '2px' }],
    ['the viewport pair is its own group, so a divider can follow it', '#pvCorner .island-corner-pair', { display: 'flex', 'column-gap': '2px' }],
    ['a 20px hairline divides the viewport pair from the odd one out', '#pvCorner .island-corner-pair',
      { width: '1px', height: '20px', 'margin-left': '3px', 'margin-right': '3px', 'background-color': 'rgba(255, 255, 255, 0.14)' }, { pseudo: '::after' }],
    ['one hover treatment for every corner button', '#pvReset', { color: C.accent, 'border-top-color': C.clear, 'background-color': 'rgba(250, 250, 250, 0.2)' }, { state: ['hover'] }],
    ['the Back button widens from the 36px pill to fit its word and its Esc keycap, the keycap 6px from the pill\'s end', '#pvExitTop', { 'padding-left': '12px', 'padding-right': '6px', 'column-gap': '8px', height: '36px' }],
    ['on a pointer Back carries the Esc keycap, as a pill', '#pvExitTop .kbd', { display: /^(inline|inline-flex|inline-block|flex)$/, 'border-top-left-radius': '999px' }]),
  ...([['#pvReset', ASSEMBLE], ['#vcReset', CONFIGURE]] as const).map(([target, body]): Row => ({ desc: 'one .cfgqr rule sizes and colours every corner button (' + target + ')', body, attrs: SIDEBAR, target, expect: { width: '36px', height: '36px', 'font-size': '16px', 'line-height': '16px', 'background-color': C.clear, ...hairline('top', C.clear), ...hairline('left', C.clear), 'border-top-left-radius': '999px', 'border-bottom-right-radius': '999px', color: 'rgba(255, 255, 255, 0.72)' } })),
  ...on({ html: 'dev-touch', body: ASSEMBLE, attrs: SIDEBAR },
    ['the corner buttons keep the pointer size on touch', '#pvReset', { width: '36px', height: '36px', 'font-size': '16px' }],
    ['the corner buttons keep the pointer size on touch (the mark is the pointer mark)', '#pvReset svg', { width: '17px', height: '17px' }],
    ['on touch Back is a bare X, a 36px square like the two beside it', '#pvExitTop', { width: '36px', height: '36px', 'padding-left': '0px', 'padding-right': '0px' }],
    ['on touch Back carries no keycap', '#pvExitTop .kbd', { display: 'none' }]),
  ...on({ body: ASSEMBLE + ' stage-end', attrs: SIDEBAR },
    ['the back button wears the cluster\'s wash at the end of a stage, so the next stage\'s Play is the one lit action', '#pvExitTop',
      { color: C.accent, 'background-image': 'none', 'background-color': 'rgba(250, 250, 250, 0.2)', 'box-shadow': 'none' }],
    ['and its Esc keycap is the plain hairline cap', '#pvExitTop .kbd', { color: 'rgba(255, 255, 255, 0.55)', 'border-top-color': 'rgba(255, 255, 255, 0.16)', 'background-color': C.clear }],
    ['a keyboard focus ring still shows on the lit back button', '#pvExitTop', { 'outline-style': 'solid', 'outline-width': '2px' }, { state: ['focus-visible'] }]),
  ...on({ body: CONFIGURE, attrs: SIDEBAR, mark: [['#vcSpin', 'on']] },
    ['the island cluster shows the pressed auto-rotate state with the same tonal wash, at a specificity that beats the rest colours', '#vcSpin',
      { color: C.accent, 'border-top-color': C.clear, 'background-color': 'rgba(250, 250, 250, 0.2)' }]),
  ...on({ body: EDITOR, fixture: '<div class="stage" style="position:relative;width:1280px;height:800px"><div id="viewCtl"><button id="vcSpin"><svg></svg></button></div></div>' },
    ['the viewport-chrome cluster keeps its 14px corner inset', '#viewCtl', { position: 'absolute', top: '14px', right: '14px' }],
    ['the editor floating button draws the mark at the size the island draws it', '#viewCtl button svg', { width: '17px', height: '17px' }],
    ['the floating-chrome fill is spelled once, in the editor\'s icon-button rule', '#viewCtl button', { 'background-color': 'rgba(27, 27, 27, 0.62)' }]),
  ...on({ body: EDITOR + ' preview', fixture: '<div class="play"><button class="b danger" id="pvExit">Exit</button></div>' },
    ['the editor\'s play-bar Exit keeps only its own hover red', '#pvExit', { color: C.bad, 'border-top-color': C.bad }, { state: ['hover'] }]),
  // THE ISLAND HEAD: one head, two fillings (islandHeadHTML)
  ...on({ html: 'dev-touch', body: ASSEMBLE, attrs: PHONE },
    ['the head is TWO LINES, 6px apart, 12px over the body: the kicker row (number | name | counter) and the step title under it', '#pvHead',
      { 'border-bottom-width': '0px', 'font-size': '15px', 'font-weight': '700', 'column-gap': '0px', 'row-gap': '6px', 'align-items': 'baseline', 'align-content': 'start', 'padding-top': '4px',
        'padding-bottom': '12px', 'padding-left': '16px', 'padding-right': '16px' }],
    ['the head kicker is the accent page kicker, the eyebrow every Builder page and the home page wear', '#pvStage',
      { 'font-size': '11px', 'font-weight': '600', 'text-transform': 'uppercase', 'letter-spacing': '1.54px', color: C.accent, 'text-align': 'left', 'line-height': '14.85px' }],
    ['the figure leads the kicker line and takes only its placement from the island', '#pvStageNo', { 'line-height': '14.85px', 'font-size': '11px' }],
    ['the counter sits at the far end of the kicker\'s own line, plain 12px text in the body font with tabular figures, in the kicker\'s quiet ink', '#pvStep',
      { 'font-weight': '400', 'font-size': '12px', 'line-height': '12px', 'font-family': BUILDER_MONO, 'font-variant-numeric': 'lining-nums tabular-nums', 'text-align': 'right', color: QUIET }],
    ['the step title is the second line, full width and free to wrap, at the 18px title size on a 1.3 line', '#pvTitle',
      { 'margin-top': '0px', 'margin-bottom': '0px', 'font-size': '18px', 'font-weight': '700', 'line-height': '23.4px', 'grid-column-start': '1', 'grid-column-end': '-1' }]),
  ...on({ body: ASSEMBLE, attrs: SIDEBAR },
    ['under the cluster strip the head starts 14px down, on every device the same head', '#pvHead',
      { 'padding-top': '14px', 'padding-bottom': '12px', 'grid-template-columns': /^[\d.]+px [\d.]+px [\d.]+px$/, 'row-gap': '6px', 'border-bottom-width': '0px' }],
    ['and the desktop head is the same head: no figure column, the title from the island pad', '#pvTitle', { 'font-size': '18px', 'grid-column-start': '1' }],
    ['the stage number is the head of the kicker\'s run on every device, never a figure', '#pvStageNo', { 'font-size': '11px', color: C.accent }]),
  ...on({ body: CONFIGURE, attrs: SIDEBAR, mark: [['#cfgBar .cfgttl', 'hastabs']] },
    ['Configure states its own arrangement and its own inset, once, with room under the tab row', '#cfgBar .cfgttl',
      { ...hairline('bottom'), 'font-size': '15px', 'font-weight': '700', display: 'flex', 'flex-direction': 'column', 'row-gap': '0px', 'padding-top': '18px', 'padding-right': '18px', 'padding-bottom': '12px', 'padding-left': '18px' }]),
  ...on({ body: CONFIGURE, attrs: SIDEBAR, fill: [['#cfgSel', CFG_FORM]] },
    ['the configurator field label and the head kicker are ONE declaration (the field label half)', '#cfgSel .csl',
      { 'font-size': '11px', 'font-weight': '400', 'text-transform': 'uppercase', 'letter-spacing': '0.33px', color: QUIET, 'text-align': 'left' }]),
  // THE LEGEND: the parts this step installs (builder/app-highlight.ts installsRowEl)
  ...on({ body: ASSEMBLE, attrs: SIDEBAR, fill: [['#pvInstalls', LEGEND]], mark: [['#pvInstalls', 'on']] },
    ['each row is the marker in front of the list row it becomes - its count column and its name cell - at one height', '#pvInstalls .pvInstalls-row',
      { display: 'grid', 'grid-template-columns': /^[\d.]+px 26px [\d.]+px$/, 'column-gap': '9px', 'line-height': '22px', 'min-height': '22px' }],
    ['a filled accent dot, lifted onto the name\'s x-height midline by the tracker\'s own dot trick', '#pvInstalls .pvInstalls-dot', { 'border-top-left-radius': '50%', 'background-color': C.accent, 'align-self': 'start' }],
    ['a soft ring around it, and the RING is what breathes - it reads the callout\'s own pulse', '#pvInstalls .pvInstalls-dot',
      { position: 'absolute', top: '-4px', left: '-4px', 'border-top-left-radius': '50%', ...hairline('top', C.accent), opacity: '0' }, { pseudo: '::after' }],
    ['the list row\'s name, bold', '#pvInstalls .pvInstalls-row:not(.named) .pvPart', { 'margin-left': '0px', 'margin-top': '0px', color: C.txt, 'font-weight': '600', 'font-size': '14px' }],
    ['and the marked row alone wears the accent', '#pvInstalls .pvInstalls-row.named .pvPart', { color: C.accent }]),
  ...on({ body: ASSEMBLE, attrs: SIDEBAR, fill: [['#pvInstalls', LEGEND_CART]], mark: [['#pvInstalls', 'on']] },
    ['a cart row keeps the legend\'s 22px line, so the marker stays on its name', '#pvInstalls .pvtrack-cart', { height: '22px' }],
    ['and its target is the 36px pseudo-element around the name, not the name\'s own box', '#pvInstalls .pvtrack-cart .pvtrack-nm', { position: 'absolute', top: '-7px', bottom: '-7px' }, { pseudo: '::after' }]),
  // THE BODY: one scroller, one rhythm (IslandBody, IslandRhythm)
  ...on({ body: ASSEMBLE, attrs: SIDEBAR, fill: [['#pvInstalls', LEGEND], ['#pvDesc', 'Square the frame first.']], mark: [['#pvInstalls', 'on'], ['#pvDesc', 'on']] },
    ['one rhythm for every module of the body, stated once and naming none of them: the description follows the callout 14px down, with no rule', '#pvDesc',
      { 'margin-top': '14px', 'padding-top': '0px', 'border-top-width': '0px' }]),
  ...on({ body: ASSEMBLE, attrs: SIDEBAR, fill: [['#pvDesc', 'Square the frame first.'], ['#pvTrackList', TRACK]], mark: [['#pvDesc', 'on'], ['#pvTracker', 'on']] },
    ['the parts list sits 14px down, its label its rule', '#pvTracker', { 'margin-top': '14px', 'padding-top': '0px', 'border-top-width': '0px' }],
    ['and the hairline runs on after the label', '#pvTrackKicker', { height: '1px', 'background-color': C.line }, { pseudo: '::after' }]),
  ...on({ body: ASSEMBLE, attrs: SIDEBAR },
    ['one rhythm for every module of the body, stated once and naming none of them (the block kicker arm): the playback panel opens under its rule, 16px down to its label', '#pvDrawer > .island-kicker',
      { 'margin-top': '14px', 'padding-top': '16px', ...hairline('top') }],
    ['the body pays only the island pad: the head\'s 12px and the foot\'s 14px are the room above and under it; every option list gets the fade variables (the island body)', '#pvBody',
      { 'padding-top': '0px', 'padding-bottom': '0px', 'padding-left': '18px', 'padding-right': '18px', '--ef-size': '28px', '--ef-top': '0px', '--ef-bottom': '0px' }]),
  ...on({ body: ASSEMBLE, attrs: BOTTOMBAR },
    ['every row of a bottom bar starts on its 16px pad', '#pvBody', { 'padding-left': '16px', 'padding-right': '16px' }]),
  ...on({ body: EDITOR + ' config', fixture: '<div class="stage" style="position:relative;width:1280px;height:800px"><div id="cfgBar">' + CFG_FORM + '</div></div>' },
    ['and Configure keeps the inset it always paid, for the same reason', '.cfg-selector', { 'padding-top': '17px', 'padding-right': '7px', 'padding-bottom': '17px', 'padding-left': '17px' }]),
  ...on({ body: CONFIGURE, attrs: SIDEBAR, fill: [['#cfgSel', CFG_FORM]] },
    ['and the option list starts on the island pad, the inset that paid for the removed gutter', '#cfgBar .cfg-selector', { 'padding-left': '18px', 'padding-right': '18px' }],
    ['the options scroll inside the island, so none is cut off', '#cfgBar .cfg-selector', { 'flex-grow': '1', 'min-height': '0px', 'overflow-y': 'auto', 'overscroll-behavior': 'contain' }]),
  ...on({ body: CONFIGURE, attrs: BOTTOMBAR, fill: [['#cfgSel', CFG_FORM]] },
    ['and on a bottom bar, the bar\'s 16px pad', '#cfgBar .cfg-selector', { 'padding-left': '16px', 'padding-right': '16px' }]),
  ...on({ body: EDITOR + ' config', fixture: '<div id="cfgBar">' + CFG_FORM + '</div>' },
    ['every option list gets the fade variables, not only the one inside an island', '.cfg-selector', { '--ef-size': '28px', '--ef-top': '0px', '--ef-bottom': '0px' }]),
  ...on({ html: 'dev-touch', body: CONFIGURE, attrs: SIDEBAR, fill: [['#cfgSel', CFG_FORM]] },
    ['the finger-sized row is stated once, on the hand axis', '#cfgSel .seg.fused:not(.stepper) .stab', { 'min-height': '36px' }]),
  ...on({ body: CONFIGURE, attrs: SIDEBAR, fill: [['#cfgSel', '<div class="m-ui-tabs" data-m-ui-row><button class="m-ui-tab">Frame</button></div>']] },
    ['a Configure page is a pill of the shared tab row, one control tall in every hand', '.m-ui-tab', { height: '36px', 'padding-left': '14px', 'padding-right': '14px', 'font-size': '13px', 'border-top-left-radius': '999px' }]),
  ...on({ body: CONFIGURE, attrs: BOTTOMBAR, fill: [['#cfgSel', '<div class="m-ui-tabs" data-m-ui-row><button class="m-ui-tab">Frame</button></div>']] },
    ['and the tabs are one row that scrolls sideways, never wrapping', '.m-ui-tabs', { 'flex-wrap': 'nowrap', 'overflow-x': 'auto', height: '44px' }]),
  // THE NOTE (StepNote)
  ...on({ body: ASSEMBLE, attrs: SIDEBAR, fill: [['#pvDesc', 'Square the frame first.']], mark: [['#pvDesc', 'on']] },
    ['the box, the type and the kept line breaks, in the module own rule', '#pvDesc',
      { color: 'rgba(255, 255, 255, 0.66)', 'font-size': '13px', 'line-height': '20.8px', 'white-space-collapse': 'preserve', 'text-wrap-mode': 'wrap' }]),
  ...on({ body: EDITOR + ' preview', fixture: '<div id="pvCap"><div class="pvDesc">Square the frame first.</div></div>' },
    ['the editor keeps its own caption description', '#pvCap .pvDesc', { color: C.muted, 'font-size': '13.5px' }]),
  // THE FOOT: one primitive, two modes (IslandFoot)
  ...on({ body: ASSEMBLE, attrs: SIDEBAR },
    ['the foot is on the island pad, 14px under the body and on the island\'s floor, with no rule over it', '#pvIsland .island-foot',
      { 'column-gap': '2px', 'row-gap': '12px', 'padding-top': '14px', 'padding-left': '18px', 'padding-right': '18px', 'padding-bottom': '2px', 'border-top-width': '0px', height: '78px' }],
    ['the transport tray is drawn behind the foot\'s second row: the tray\'s fill and hairline, a pill', '#pvIsland .island-foot',
      { 'grid-row-start': '2', 'grid-column-start': '1', 'grid-column-end': '-1', 'background-color': 'rgba(27, 27, 27, 0.72)', ...hairline('top', 'rgba(255, 255, 255, 0.1)'), 'border-top-left-radius': '999px' }, { pseudo: '::before' }],
    ['the box is one rule and both modes are on it: a 14px/600 label in a 36px pill with no border, set 4px into the tray', '#prev',
      { 'padding-top': '0px', 'padding-left': '12px', 'padding-right': '12px', 'padding-bottom': '0px', ...noBorder, 'border-top-left-radius': '999px', 'font-size': '14px', 'font-weight': '600',
        cursor: 'pointer', height: '36px', 'min-height': '36px', 'line-height': '20px', 'margin-top': '4px', 'margin-left': '4px', 'column-gap': '8px', 'background-color': C.clear,
        color: 'rgba(255, 255, 255, 0.72)' }],
    ['Next is the one lit segment', '#next',
      { 'background-image': 'linear-gradient(rgb(224, 224, 224), rgb(208, 208, 208))', 'box-shadow': 'rgba(255, 255, 255, 0.18) 0px 1px 0px 0px inset', color: C.onPrimary, 'margin-right': '4px' }],
    ['and its keycap is in the lit ink on the lit fill', '#next .kbd', { color: C.onPrimary, 'border-top-color': 'rgba(21, 21, 21, 0.35)', 'background-color': C.clear }],
    ['no dividers between the pills of a tray', '#pvMore', { 'border-left-width': '0px', width: '36px', height: '36px', 'font-size': '18px' }],
    ['the rail is the foot\'s first grid row, the foot\'s content width, 6px and rounded on the tray\'s fill with a hairline ring', '#playrail',
      { display: 'block', height: '6px', width: '344px', 'margin-top': '0px', 'margin-left': '0px', 'border-top-left-radius': '999px', 'background-color': 'rgba(27, 27, 27, 0.72)',
        'box-shadow': 'rgba(255, 255, 255, 0.08) 0px 0px 0px 1px inset' }],
    ['the panel\'s items are tray pills: the tray\'s fill and hairline, the one 36px control, the label on the left and the keycap at the far end', '#playBtn',
      { 'background-color': 'rgba(27, 27, 27, 0.72)', ...hairline('top', 'rgba(255, 255, 255, 0.1)'), 'border-top-left-radius': '999px', height: '36px', 'padding-left': '16px', 'padding-right': '6px',
        'justify-content': 'space-between', 'font-size': '13px', color: C.txt }],
    ['a toggle that is off reads in the text ink, like the rest', '#repeatAll', { color: C.txt, 'background-color': 'rgba(27, 27, 27, 0.72)' }],
    ['the item that is on is the tray\'s wash, never a fill', '#animTgl.on', { 'background-color': 'rgba(250, 250, 250, 0.2)', color: 'rgb(255, 255, 255)', 'font-weight': '600', 'border-top-color': C.clear }],
    ['on a pointer the arrows are keycaps, the back arrow ahead of Previous and the forward one after Next', '#prev', { 'flex-direction': 'row-reverse' }]),
  ...on({ body: ASSEMBLE, attrs: SIDEBAR, fixture: SHELL.replace('<button class="b navbtn" id="next"', '<button class="b navbtn" id="next" disabled') },
    ['a spent Next goes quiet: no fill, the label at .3, and its keycap keeps its own ink', '#next:disabled', { 'background-image': 'none', 'box-shadow': 'none', color: 'rgba(255, 255, 255, 0.3)', opacity: '1' }]),
  ...on({ body: CONFIGURE, attrs: SIDEBAR },
    ['the Configure commit is a standalone 42px pill, set in from the island\'s edges', '#cfgDone',
      { height: '42px', 'padding-left': '15px', 'padding-right': '15px', 'padding-bottom': '0px', 'margin-top': '14px', 'margin-left': '18px', 'margin-right': '18px', 'margin-bottom': '2px',
        ...noBorder, 'border-top-left-radius': '999px', 'background-image': 'linear-gradient(rgb(224, 224, 224), rgb(208, 208, 208))', 'box-shadow': 'rgba(255, 255, 255, 0.18) 0px 1px 0px 0px inset',
        'font-size': '14px', 'font-weight': '600', cursor: 'pointer', display: 'flex', 'column-gap': '10px', 'justify-content': 'center' }],
    ['a keyboard focus ring still shows on the lit commit', '#cfgDone', { ...({ 'outline-style': 'solid', 'outline-width': '2px' }), 'outline-color': 'rgb(255, 255, 255)' }, { state: ['focus-visible'] }]),
  ...on({ body: ASSEMBLE, attrs: SIDEBAR, mark: [['#pvIsland', 'moreopen']] },
    ['the overflow segment reads chosen while its panel is open: the tray\'s wash', '#pvMore', { color: 'rgb(255, 255, 255)', 'background-color': 'rgba(250, 250, 250, 0.2)' }]),
  ...on({ body: ASSEMBLE, attrs: BOTTOMBAR },
    ['a bottom bar takes the 2x2 grid; a sidebar keeps the single column and reads as a list', '#pvDrawer .island-drawer-items', { display: 'grid', 'column-gap': '8px', 'row-gap': '8px' }]),
  ...on({ body: EDITOR + ' preview', fixture: '<div class="play"><button class="b tgl on" id="udmTgl">Repeat</button><button class="b tgl" id="udmOff">Animate</button></div>' },
    ['the editor\'s play bar keeps its own toggle wash', '#udmTgl', { 'background-color': C.wash, color: C.link, 'border-top-color': 'rgba(250, 250, 250, 0.4)' }],
    ['and its toggle that is off stays muted', '#udmOff', { color: C.muted }]),
  ...on({ body: ASSEMBLE, attrs: SIDEBAR, fill: [['#pvDrawer .island-drawer-items', '<button class="b danger shortcut-pressed" id="dangerProbe">Reset</button><button class="b shortcut-pressed" id="pressedProbe">Repeat</button><button class="b" id="heldProbe">Animate</button>']] },
    ['a button pressed by its key looks pressed', '#pressedProbe', { 'background-color': C.wash, color: C.link }],
    ['and so does one held with the mouse', '#heldProbe', { 'background-color': C.wash, color: C.link }, { state: ['active'] }],
    ['destructive controls press in the red family instead of the accent wash', '#dangerProbe', { 'background-color': C.badPress }]),
  ...on({ html: 'dev-touch', body: ASSEMBLE, attrs: SIDEBAR },
    ['on touch the arrows stay as bare glyphs', '#prev .kbd.navglyph',
      { display: 'block', 'min-width': '0px', 'padding-left': '0px', 'padding-right': '0px', 'margin-left': '0px', 'background-color': C.clear, 'background-image': 'none', ...noBorder,
        'border-top-left-radius': '0px', 'box-shadow': 'none', 'font-size': '14px', 'font-weight': '600' }]),
  // THE DRAWERS: the next-stage block and the playback panel (setDrawerOpen)
  ...on({ body: ASSEMBLE, attrs: SIDEBAR },
    ['the collapsed resting state is the .cs.ccollapsed recipe, shared by BOTH opening blocks', '#pvNext', { height: '0px', 'margin-bottom': '0px', opacity: '0', 'overflow-y': 'hidden' }],
    ['the collapsed resting state is the .cs.ccollapsed recipe, shared by BOTH opening blocks (the playback panel)', '#pvDrawer', { height: '0px', 'margin-bottom': '0px', opacity: '0', 'overflow-y': 'hidden' }]),
  ...([['#pvNext', ASSEMBLE, undefined], ['#cfgSel .cs', CONFIGURE, [['#cfgSel', CFG_FORM]] as const]] as const).map(([target, body, fill]): Row => ({ desc: 'the next-stage drawer runs the Configure option rows\' exact transition (height, margin-bottom, opacity, same curves and durations): ' + target, body, attrs: SIDEBAR, ...(fill ? { fill } : {}), target, expect: { 'transition-property': 'height, margin-bottom, opacity', 'transition-duration': '0.3s, 0.3s, 0.26s', 'transition-timing-function': 'cubic-bezier(0.4, 0, 0.2, 1), cubic-bezier(0.4, 0, 0.2, 1), ease' } })),
  ...on({ html: 'dev-touch', body: ASSEMBLE, attrs: PHONE, fill: [['#pvNext', stageTile('ready', 6)]], mark: [['#pvIsland', 'nextsmall']] },
    ['where the whole tile does not fit, the cover is a 137px track, 103px tall', '#pvNext .btile .cover', { width: '137px', height: /^102\.7\d*px$/, 'min-width': '0px', 'align-self': 'start', 'border-bottom-width': '0px' }],
    ['the compact row is the cover\'s height: the numeral, the name and one steps-and-parts line beside it', '#pvNext .btile', { height: /^104\.7\d*px$/, 'border-top-left-radius': '16px' }],
    ['the numeral is 26px', '#pvNext .btile .nm .ix', { 'font-size': '26px', 'font-weight': '500', 'margin-right': '12px' }],
    ['the name is 15px/600, the section size', '#pvNext .btile .nm .gname', { 'font-size': '15px', 'font-weight': '600' }],
    ['the step count leaves the cover for the 11px tabular line under the name', '#pvNext .btile .chip',
      { position: 'static', 'font-size': '11px', 'font-weight': '400', 'font-variant-numeric': 'tabular-nums', 'text-transform': 'none', 'background-color': C.clear, 'border-top-width': '0px', color: C.low }],
    ['and the parts count follows it at its size', '#pvNext .btile .facts', { 'font-size': '11px', 'line-height': '11px', color: C.low }],
    ['after a middle dot', '#pvNext .btile .facts', { content: '"\u00a0\u00b7\u00a0"' }, { pseudo: '::before' }],
    ['and the rail stays on the cover\'s foot in a row, as the picker tile has it', '#pvNext .btile .cover .bar', { bottom: '0px', 'box-shadow': 'rgba(0, 0, 0, 0.55) 0px 1px 0px 0px inset, rgba(0, 0, 0, 0.55) 0px -1px 3px 0px' }]),
  ...on({ body: ASSEMBLE, attrs: SIDEBAR, fill: [['#pvNext', stageTile('ready', 6)]], mark: [['#pvIsland', 'nextsmall']] },
    ['in a sidebar as in a bottom bar', '#pvNext .btile .cover', { width: '137px', height: /^102\.7\d*px$/ }]),
  ...on({ html: 'dev-touch', body: ASSEMBLE, attrs: { ...BOTTOMBAR, 'data-device': 'tablet' }, fill: [['#pvNext', stageTile('ready', 6)]] },
    ['where it fits it is the column tile, in every placement', '#pvNext .btile', { display: 'flex' }]),
  ...(['.meta', '.pv'] as const).map((part): Row => ({ desc: 'the compact row drops ' + (part === '.meta' ? 'the description' : 'the Play foot'), html: 'dev-touch', body: ASSEMBLE, attrs: PHONE, fill: [['#pvNext', stageTile('ready', 6)]], mark: [['#pvIsland', 'nextsmall']], target: '#pvNext .btile ' + part, expect: { display: 'none' } })),
  ...on({ html: 'dev-touch', body: ASSEMBLE, attrs: PHONE, fill: [['#pvNext', stageTile('seqlocked', 6)]], mark: [['#pvIsland', 'nextsmall']] },
    ['a locked next stage adds no Locked of its own in CSS', '#pvNext .btile.seqlocked .chip', { content: 'none' }, { pseudo: '::before' }],
    ['and its cover keeps the picker\'s locked grey', '#pvNext .btile.seqlocked .cover', { filter: 'grayscale(0.4) brightness(0.84)' }]),
  ...on({ body: ASSEMBLE, attrs: SIDEBAR, fill: [['#pvNext', stageTile('ready', 6)]] },
    ['and a tall sidebar keeps the description and the Play foot', '#pvNext .btile .pv', { display: 'grid' }]),
  ...([['sidebar', 'dev-pointer', SIDEBAR], ['short sidebar', 'dev-touch', { ...SIDEBAR, 'data-device': 'mobile', 'data-corner-slot': 'header' }], ['bottombar', 'dev-touch', PHONE]] as const).flatMap(([placement, html, attrs]): Row[] => { return [ { desc: 'at the end of a stage the head stays (' + placement + ')', html, body: ASSEMBLE, attrs, mark: [['#pvIsland', 'nextopen']], target: '#pvHead', expect: { height: /^[1-9][\d.]*px$/, opacity: '1' } }, { desc: 'and so does the parts list (' + placement + ')', html, body: ASSEMBLE, attrs, fill: [['#pvTrackList', TRACK]], mark: [['#pvIsland', 'nextopen'], ['#pvTracker', 'on'], ['#pvDesc', 'on']], target: '#pvTracker', expect: { height: /^[1-9][\d.]*px$/, opacity: '1' } }, { desc: 'rule and all, the hairline after its label (' + placement + ')', html, body: ASSEMBLE, attrs, fill: [['#pvTrackList', TRACK]], mark: [['#pvIsland', 'nextopen'], ['#pvTracker', 'on'], ['#pvDesc', 'on']], target: '#pvTrackKicker', pseudo: '::after', expect: { height: '1px' } }, { desc: 'and so do the active callouts (' + placement + ')', html, body: ASSEMBLE, attrs, fill: [['#pvInstalls', LEGEND]], mark: [['#pvIsland', 'nextopen'], ['#pvInstalls', 'on']], target: '#pvInstalls', expect: { height: /^[1-9][\d.]*px$/, opacity: '1' } }, { desc: 'and so does the step description (' + placement + ')', html, body: ASSEMBLE, attrs, fill: [['#pvDesc', 'Square the frame first.']], mark: [['#pvIsland', 'nextopen'], ['#pvDesc', 'on']], target: '#pvDesc', expect: { height: /^[1-9][\d.]*px$/, opacity: '1' } }]; }),
  ...(['sidebar', 'bottombar'] as const).map((placement): Row => ({ desc: 'the open block sits on the foot (' + placement + ')', html: placement === 'sidebar' ? 'dev-pointer' : 'dev-touch', body: ASSEMBLE, attrs: placement === 'sidebar' ? SIDEBAR : PHONE, fixture: SHELL_NEXT_OPEN, fill: [['#pvNext', '<div class="island-kicker t-kicker">Next stage</div>' + stageTile('ready', 6)]], mark: [['#pvIsland', 'nextopen'], ['#pvIsland', 'nextsmall']], target: '#pvNext', expect: { 'margin-top': /^[1-9][\d.]*px$/ } })),
  ...on({ body: ASSEMBLE, attrs: SIDEBAR, fill: [['#pvNext', '<div class="island-kicker t-kicker">Next stage</div>' + stageTile('ready', 6)]] },
    ['the "Next stage" kicker is the accent page kicker, with no rule over it, 10px over the tile', '#pvNext > .island-kicker',
      { 'font-size': '11px', 'font-weight': '600', 'text-transform': 'uppercase', 'letter-spacing': '1.54px', color: C.accent, 'margin-top': '0px', 'padding-top': '0px', 'border-top-width': '0px' }],
    ['and the tile is 10px under it', '#pvNext .btile', { 'margin-top': '10px' }]),
  // THE PARTS TRACKER (builder/app-tracker.ts trackerRowEl)
  ...on({ body: ASSEMBLE, attrs: SIDEBAR, fill: [['#pvTrackList', TRACK]], mark: [['#pvTracker', 'on']] },
    ['a row is a two-cell line at the regular weight, and the row carries one fixed line-height for its mixed metrics', '#pvTrackList .pvtrack-row:not(.pvtrack-landed)',
      { display: 'grid', 'align-items': 'baseline', 'column-gap': '9px', color: C.txt, 'font-weight': '400', 'font-size': '13px', 'line-height': '22px', 'grid-template-columns': /^26px [\d.]+px$/ }],
    ['the count is the different, non-bold, accent-coloured face with uniform-width figures aligned from the ones column, on a line box tight enough that a row does not change height when it gains a count', '#pvTrackList .pvtrack-row .pvtrack-n',
      { color: C.accent, 'font-weight': '400', 'font-size': '14px', 'line-height': '14px', 'font-family': BUILDER_MONO, 'font-variant-numeric': 'lining-nums tabular-nums', 'text-align': 'right' }],
    ['the glyph is a small muted mark beside the name', '#pvTrackList .pvtrack-link', { display: 'inline-block', width: '12px', height: '12px', 'margin-left': '6px', 'vertical-align': '-1px', color: C.muted }],
    ['a row a step just landed wears the accent tint that fades out, reaching 4px past the row', '#pvTrackList .pvtrack-landed',
      { 'animation-name': 'pvtrack-landed', 'animation-duration': '1.6s', 'animation-fill-mode': 'both', 'border-top-left-radius': '8px', position: 'static', transform: 'none' }],
    ['a listed row glides to its new place over 180ms', '#pvTrackList .pvtrack-glide', { 'transition-property': 'transform', 'transition-duration': '0.18s', 'transition-timing-function': 'cubic-bezier(0.2, 0.7, 0.2, 1)' }],
    ['a row at rest carries no transition, so a repaint never animates', '#pvTrackList .pvtrack-row:not(.pvtrack-glide)', { 'transition-duration': '0s' }],
    ['and it is the hairline pill tag, never a filled chip, which would compete with the count beside it', '#pvTrackList .pvtrack-cat',
      { 'border-top-width': '1px', 'border-top-style': 'solid', 'border-top-color': C.lineStrong, 'border-top-left-radius': '999px', color: C.muted, 'font-size': '11px', 'font-weight': '400',
        'text-transform': 'none', 'background-color': C.clear }]),
  ...on({ body: ASSEMBLE, attrs: SIDEBAR },
    ['the multiplier column is one fixed width declared on the list, so the counts line up across rows', '#pvTrackList', { '--pvtrack-count-w': '26px' }]),
  ...on({ body: ASSEMBLE, attrs: { ...BOTTOMBAR, 'data-island-columns': 'two' }, fill: [['#pvTrackList', TRACK]], mark: [['#pvTracker', 'on']] },
    ['the parts list is one column even where the frame finds room for two', '#pvTrackList', { display: 'block', 'grid-template-columns': 'none' }]),
  ...on({ body: BUILDER + ' deliv', fill: [['#bomTable', '<details class="bomcat" open><summary><span class="bcname">Parts</span><span class="bccount">7</span></summary><table class="bom"><tbody></tbody></table></details>']] },
    ['a one-category BOM still names its category', '#bomTable .bomcat > summary', { display: 'grid' }]),
  ...on({ body: ASSEMBLE, attrs: SIDEBAR, fill: [['#pvTrackList', TRACK]] },
    ['and a tracker whose rows share one origin still tags every row', '#pvTrackList .pvtrack-cat', { display: 'inline-block' }]),
  ...on({ body: BUILDER + ' deliv', fill: [['#bomTable', BOM_CAT]] },
    ['and it is the hairline pill tag, never a filled chip (the BOM group header)', '#bomTable .bomcat .bcname',
      { 'border-top-width': '1px', 'border-top-style': 'solid', 'border-top-color': C.lineStrong, 'border-top-left-radius': '999px', color: C.muted, 'font-size': '11px', 'font-weight': '400',
        'text-transform': 'none', 'background-color': C.clear }]),
  // DOWNLOAD: two columns, and the zip is its own card
  ...on({ viewport: [1400, 900], body: BUILDER + ' deliv' },
    ['the content column becomes two, and still adds up to what it was', '#delivBody', { display: 'grid', 'grid-template-columns': '816px 404px', 'column-gap': '16px', 'align-items': 'start' }]),
  ...on({ body: BUILDER + ' deliv' },
    ['the action is the 42px standalone pill Done is, set in from the card; the package action is 42px, lit, its label in the lit ink at 14px/600', '#dlPkg',
      { 'border-top-width': '0px', 'border-left-width': '0px', 'border-bottom-width': '0px', 'border-top-left-radius': '999px', height: '42px', 'margin-left': '15px', 'margin-right': '15px',
        'background-image': 'linear-gradient(rgb(224, 224, 224), rgb(208, 208, 208))', 'box-shadow': 'rgba(255, 255, 255, 0.18) 0px 1px 0px 0px inset', color: C.onPrimary,
        'font-size': '14px', 'font-weight': '600' }],
    ['the bill of materials counts in the regular weight', '#bomCount', { 'font-weight': '400', 'font-size': '12px', color: C.low }],
    ['the other cards count at 500', '#pkgCount', { 'font-weight': '500' }],
    ['a card without category rows ends its count on its own edge', '#pkgSec > .delivhead h3', { 'padding-right': '0px' }]),
  ...on({ body: BUILDER + ' deliv', fill: [['#bomTable', '<table class="bom"><tbody><tr><td><a href="#x">Source<svg width="12" height="12"></svg></a></td></tr></tbody></table>']] },
    ['the anchor becomes a row of two things rather than an svg dropped on a text baseline', '#bomTable table.bom a', { display: 'inline-flex', 'align-items': 'center', 'column-gap': '6px' }]),
  ...on({ body: BUILDER + ' deliv', fill: [['#bomTable', BOM_TICKS]] },
    ['a ticked row is four columns: the tick, the name, the count, the chevron', '#tickRow', { display: 'grid', 'grid-template-columns': /^16px [\d.]+px [\d.]+px 16px$/, 'column-gap': '12px', 'padding-left': '15px' }],
    ['the tick leads, on the name\'s first line', '#tickRow td.bomtick', { 'grid-column-start': '1', 'grid-row-start': '1', height: '20px' }],
    ['the name sits beside it', '#tickRow td:nth-child(3)', { 'grid-column-start': '2', 'grid-row-start': '1' }],
    ['its links wrap under the name, not under the tick', '#tickRow td.filescell', { 'grid-column-start': '2', 'grid-row-start': '2' }],
    ['and the count keeps its column beside the chevron', '#tickRow td.qty', { 'grid-column-start': '3', color: C.accent }],
    ['the box is the choice mark: 13px, the mark edge on the pressed fill', '#tickRow .chrome-choice-mark',
      { width: '13px', height: '13px', 'border-top-color': 'rgba(255, 255, 255, 0.34)', 'background-color': 'rgb(24, 24, 24)', 'border-top-left-radius': '3px' }],
    ['inside a 36px target a finger can hit', '#tickRow .chrome-tick', { width: '36px', height: '36px', cursor: 'pointer' }],
    ['the native box stays in the page for the keyboard and the screen reader, hidden as a choice row hides its radio', '#tickRow .chrome-choice-native', { position: 'absolute', opacity: '0', width: '1px' }],
    ['ticked, it fills in the primary with the chosen ring', '#tickDone .chrome-choice-mark', { 'background-color': C.primary, 'border-top-color': C.accent, 'box-shadow': 'rgba(217, 217, 217, 0.16) 0px 0px 0px 3px' }],
    ['and draws its check in the lit ink', '#tickDone .chrome-choice-mark', { position: 'absolute', 'background-color': C.onPrimary }, { pseudo: '::after' }]),
  ...on({ body: BUILDER + ' deliv', fill: [['#bomTable', '<button type="button" class="chrome-choice on marked" id="choiceOn"><span class="chrome-choice-mark"></span></button>']] },
    ['a chosen choice row keeps the same mark', '#choiceOn .chrome-choice-mark', { width: '13px', 'background-color': C.primary, 'border-top-color': C.accent, 'box-shadow': 'rgba(217, 217, 217, 0.16) 0px 0px 0px 3px' }]),
  ...on({ html: 'dev-pointer pkgsheet', body: BUILDER + ' deliv' },
    ['on the sheet the page scrolls, not the panel', '#delivPanel', { position: 'static', 'overflow-y': 'visible' }],
    ['and the document is as tall as what it holds', 'body', { 'overflow-y': 'visible' }]),
  ...on({ html: 'dev-pointer pkgsheet', body: BUILDER + ' deliv', fill: [['#delivPanel', '<div class="build-choice-strip" id="sheetStrip" style="--strip-cols: 9"><span class="build-choice-cell" id="sheetCell"><b>Size</b><span>250 x 250 mm</span></span></div>']] },
    ['the sheet\'s choices wrap, every value whole', '#sheetStrip', { display: 'flex', 'flex-wrap': 'wrap' }]),
  ...on({ html: 'dev-pointer pkgsheet', viewport: [390, 844], body: BUILDER + ' deliv' },
    ['and stay above the parts list on a phone and on paper', '#delivChoiceStrip', { order: '0' }]),
  ...on({ viewport: [390, 844], body: BUILDER + ' deliv', fill: [['#pkgCol', '<section class="delivsec" id="fileCard"><div class="pkglist" id="fileRows"></div><a class="cfgdone"></a></section>']] },
    ['a card of one file is a column on a phone too', '#fileCard', { display: 'flex', 'flex-direction': 'column' }],
    ['with its button before what the file is', '#fileRows', { order: '1' }]),
  ...on({ body: BUILDER + ' deliv', fill: [['#bomTable', BOM_CAT]] },
    ['a row whose file did not download reads muted', '#bomTable tr.pkgmissing td.filescell a', { color: C.muted }]),
  ...on({ body: BUILDER + ' deliv', fill: [['#bomTable', BOM_G]] },
    ['a parts row is three columns on the card\'s inner pad: name, count, a 16px chevron column; the part row opens from anywhere on it, so it says so with its cursor', '#bomShut',
      { display: 'grid', 'grid-template-columns': /^[\d.]+px [\d.]+px 16px$/, 'column-gap': '12px', 'padding-left': '15px', 'padding-right': '15px', 'padding-top': '10px', 'padding-bottom': '10px', cursor: 'pointer' }],
    ['the name starts the row and the count follows it, in the accent at the row\'s own size', '#bomShut td.qty',
      { 'grid-column-start': '2', color: C.accent, 'font-size': '13px', 'line-height': '20px', 'font-variant-numeric': 'tabular-nums', 'font-family': BUILDER_MONO }],
    ['the name cell is the first column', '#bomShut td:nth-child(2)', { 'grid-column-start': '1', 'padding-left': '0px' }],
    ['no arrow sits between the count and the name: the chevron is the row\'s far end, turned down while shut', '#bomShut .bomtoggle',
      { position: 'absolute', right: '15px', width: '16px', height: '16px', 'background-color': C.accent, transform: 'matrix(0, 1, -1, 0, 0, -8)' }, { pseudo: '::before' }],
    ['and turned up while open', '#bomOpen .bomtoggle', { transform: 'matrix(0, -1, 1, 0, 0, -8)' }, { pseudo: '::before' }],
    ['rows are ruled above, not their cells below', '#bomPlain', hairline('top')],
    ['and a cell carries no rule of its own', '#bomPlain td.qty', { 'border-bottom-width': '0px' }],
    ['an open row and its drawer share one faint accent wash, the name at 600', '#bomOpen .bomtoggle', { 'font-weight': '600' }],
    ['the open row is washed', '#bomOpen', { 'background-color': 'rgba(250, 250, 250, 0.06)' }],
    ['the drawer is washed and opens inside the same rule', '#bomDrawer', { 'background-color': 'rgba(250, 250, 250, 0.06)', 'border-top-width': '0px', 'padding-left': '15px', 'padding-bottom': '16px' }],
    ['a part\'s file links wrap under its name, on the same edge', '#bomFiles td.filescell', { 'grid-column-start': '1', 'grid-row-start': '2', 'text-align': 'left' }],
    ['a category head is the same three columns: tag, count, chevron', '#bomTable .bomcat > summary', { display: 'grid', 'grid-template-columns': /^[\d.]+px [\d.]+px 16px$/, 'line-height': '20px', 'padding-left': '15px' }],
    ['its chevron is at the far end, turned up while the category is open', '#bomTable .bomcat > summary', { 'grid-column-start': '3', 'font-size': '10px', transform: 'matrix(0, -1, 1, 0, 0, 0)' }, { pseudo: '::before' }],
    ['its count is 12px in the low ink', '#bomTable .bomcat .bccount', { 'font-size': '12px', 'font-weight': '400', color: C.low }],
    ['a BOM subgroup is ruled above and wears no wash', '#bomShop', { ...hairline('top'), 'background-color': C.clear }],
    ['its head is the category head grid on the card inner pad, with no wash', '#bomShop > summary',
      { display: 'grid', 'grid-template-columns': /^[\d.]+px [\d.]+px 16px$/, 'padding-top': '10px', 'padding-bottom': '10px', 'padding-left': '15px', 'padding-right': '15px', 'background-color': C.clear }],
    ['its name leads in the accent ink, 11px uppercase on a 16px line', '#bomShop .bomshop-name',
      { 'grid-column-start': '1', color: C.accent, 'font-size': '11px', 'font-weight': '600', 'text-transform': 'uppercase', 'line-height': '16px' }],
    ['its chevron sits in the third column, turned up while the subgroup is open', '#bomShop > summary', { 'grid-column-start': '3', transform: 'matrix(0, -1, 1, 0, 0, 0)' }, { pseudo: '::before' }],
    ['and turned down while it is shut', '#bomShopShut > summary', { 'grid-column-start': '3', transform: 'matrix(0, 1, -1, 0, 0, 0)' }, { pseudo: '::before' }],
    ['the drawer\'s description reads at the row\'s own size and line', '#bomDrawer .bomdrawer-desc', { 'font-size': '13px', 'line-height': '20px', color: C.muted }],
    ['and so do its links, their notes at 12px', '#bomLink', { 'font-size': '13px', 'line-height': '20px' }],
    ['a link note is 12px in the low ink', '#bomLink .bomdrawer-meta', { 'font-size': '12px', color: C.low }],
    ['the card count ends where the category counts end', '#bomSec > .delivhead h3', { 'padding-right': '28px' }]),
  ...on({ viewport: [1400, 900], body: BUILDER + ' deliv', fill: [['#bomTable', BOM_G]] },
    ['on a wide card the part turns at the left in a 240px framed well at the covers\' 4:3, under the name', '#bomDrawer .bomdrawer-preview',
      { width: '240px', height: '180px', 'grid-column-start': '1', 'border-top-left-radius': '12px', 'border-top-width': '1px' }],
    ['the words run beside the well', '#bomDrawer .bomdrawer-in', { 'grid-template-columns': /^240px [\d.]+px$/, 'column-gap': '20px' }]),
  ...on({ viewport: [390, 844], body: BUILDER + ' deliv', fill: [['#bomTable', BOM_G]] },
    ['on a phone the well keeps its place beside the words, at its 140px floor', '#bomDrawer .bomdrawer-preview', { 'grid-column-start': '1', 'grid-row-start': '1', width: '140px', height: '105px' }],
    ['on a phone a BOM subgroup head keeps the card inner pad and no wash, in two columns', '#bomShop > summary',
      { 'grid-template-columns': /^[\d.]+px 16px$/, 'padding-top': '10px', 'padding-bottom': '10px', 'padding-left': '15px', 'padding-right': '15px', 'background-color': C.clear }],
    ['its count stacks under the name on the same left edge', '#bomShop > summary > .bccount', { 'grid-column-start': '1', 'grid-row-start': '2', 'justify-self': 'start' }],
    ['and its chevron keeps the second column', '#bomShop > summary', { 'grid-column-start': '2' }, { pseudo: '::before' }]),
  ...on({ body: BUILDER + ' about', fill: [['#aboutLicences', ABOUT_LICENCES]] },
    ['licence rows are ruled above', '#licRow2', hairline('top')],
    ['About\'s source and licence links stay on their rows: only the Download BOM moves its links into drawers', '#licRow td.filescell', { display: 'flex' }],
    ['and About\'s licences, the same category rows, end their count on the same column', '#licSec > .delivhead h3', { 'padding-right': '28px' }]),
  ...on({ body: BUILDER + ' about', fill: [['#aboutVersions', ABOUT_VERSIONS]] },
    ['version rows are ruled above, the number in the accent at 11px', '#verRow', { ...hairline('top'), 'padding-left': '15px', 'font-size': '13px' }]),
  ...on({ html: 'dev-touch', body: EDITOR, fixture: '<section class="delivsec" style="width:900px">' + BOM_G + '</section>' },
    ['the editor\'s touch rows keep their 14px', '#bomPlain td.qty', { 'font-size': '14px' }]),
  // THE ISLANDS HAVE NO CARD, the Introduction's prose island included
  ...([['#introCol', BUILDER + ' intro'], ['#pvIsland', ASSEMBLE], ['#cfgBar', CONFIGURE]] as const).map(([target, body]): Row => ({ desc: 'what the island omits is the card: no fill, no hairline, no radius, no shadow (' + target + ')', body, attrs: SIDEBAR, target, expect: { 'background-color': C.clear, ...noBorder, 'border-top-left-radius': '0px', 'box-shadow': 'none' } })),
  ...on({ body: BUILDER + ' intro', attrs: SIDEBAR },
    ['the page is transparent over the scene', '#introPanel', { 'background-color': C.clear }]),
  // THE CONFIGURE FORM: the stepper is in the fused-well family (core/config-ui.ts)
  ...on({ body: CONFIGURE, attrs: SIDEBAR, fill: [['#cfgSel', CFG_FORM]] },
    ['and the box has no frame of its own inside it', '#cfgSel .stepin', { 'background-color': C.clear, ...noBorder }],
    ['each button is a quiet pill on the tray, the ink an unchosen pill takes, never a filled primary', '#stepDown', { 'background-color': C.clear, color: 'rgba(255, 255, 255, 0.62)' }],
    ['at the end of its range a button is faint and says it cannot be pressed', '#stepUp', { 'background-color': C.clear, color: 'rgba(255, 255, 255, 0.22)', cursor: 'not-allowed' }],
    ['the chosen option is the tray\'s wash, never a fill', '#cfgSel .segthumb', { 'background-color': 'rgba(250, 250, 250, 0.2)', 'margin-top': '3px', bottom: '3px' }],
    ['under the pale accent ink', '#cfgSel .seg.fused:not(.stepper) .stab.on', { color: 'rgb(255, 255, 255)' }],
    ['the tray holds its options 3px in, on a hairline pill', '#cfgSel .seg.fused:not(.stepper)',
      { 'padding-top': '3px', 'padding-left': '3px', 'column-gap': '0px', 'border-top-left-radius': '999px', 'background-color': 'rgba(27, 27, 27, 0.72)', ...hairline('top', 'rgba(255, 255, 255, 0.1)') }],
    ['and its showing pills sit 2px apart', '#cfgSel .seg.fused:not(.stepper) .stab:not(.bcollapsed) ~ .stab:not(.bcollapsed)', { 'margin-left': '2px' }],
    ['hover lifts it with a faint white face', '#stepDown', { 'background-color': 'rgba(255, 255, 255, 0.06)' }, { state: ['hover'] }],
    ['a button that cannot move fades its ink, so it cannot read as pressable', '#stepUp', { 'background-color': C.clear, color: 'rgba(255, 255, 255, 0.22)' }]),
  ...on({ body: EDITOR, fixture: '<div style="font-size:20px"><span class="lockup">BuildThrough</span></div>' },
    ['the neutral lockup paints in --primary-hi at 700 with .11em tracking', '.lockup', { color: C.primaryHi, 'font-weight': '700', 'letter-spacing': '2.2px' }]),
  // WHERE THINGS STAND: the places in a grid, what scrolls, what may not shrink, and what is hidden until it is needed
  ...on({ body: ASSEMBLE, attrs: SIDEBAR, fill: [['#pvStageNo', '1'], ['#pvInstalls', LEGEND], ['#pvTrackList', TRACK]] },
    ['the floating header lets clicks through to the model, in three columns', '#pvTop', { 'pointer-events': 'none', 'grid-template-columns': /^[\d.]+px [\d.]+px [\d.]+px$/ }],
    ['and what stands in it takes its own', '#pvTop .t-title', { 'pointer-events': 'auto' }],
    ['line one of the head: the number', '#pvStageNo', { 'grid-column-start': '1', 'grid-row-start': '1' }],
    ['a middle dot after it', '#pvStageNo', { content: '"\u00a0·\u00a0"' }, { pseudo: '::after' }],
    ['the name of the stage', '#pvStage', { 'grid-column-start': '2', 'grid-row-start': '1', 'min-width': '0px' }],
    ['and the counter at the far end', '#pvStep', { 'grid-column-start': '3', 'grid-row-start': '1' }],
    ['line two is the title of the step', '#pvTitle', { 'grid-row-start': '2' }],
    ['the body is the one part of the island that scrolls, and it keeps the scroll to itself', '#pvBody', { 'min-height': '0px', 'align-items': 'stretch', 'overflow-x': 'hidden', 'overflow-y': 'auto', 'overscroll-behavior': 'contain' }],
    ['a step without parts has no list of them', '#pvInstalls', { display: 'none', 'flex-shrink': '0' }],
    ['and one without a description leaves no gap', '#pvDesc', { display: 'none' }],
    ['the list keeps its height', '#pvTracker', { 'flex-shrink': '0' }],
    ['the next stage too', '#pvNext', { 'flex-shrink': '0' }],
    ['and the foot', '#pvIsland .island-foot', { 'flex-shrink': '0' }],
    ['the progress rail is the first row of the foot', '#playrail', { position: 'relative', 'grid-row-start': '1' }],
    ['a long name of a part wraps instead of widening the list', '#pvTrackList .pvtrack-nm', { 'min-width': '0px' }],
    ['a row that is not marked keeps the place of the dot', '#pvInstalls .pvInstalls-row:not(.named) .pvInstalls-dot', { visibility: 'hidden' }]),
  ...on({ body: ASSEMBLE, attrs: SIDEBAR, fill: [['#pvInstalls', LEGEND]], mark: [['#pvInstalls', 'on'], ['#pvInstalls .pvPart', 'flyin'], ['#pvNext', 'pvnoanim']] },
    ['the marked row has a ring around its dot', '#pvInstalls .named .pvInstalls-dot', { content: '""', width: '13px' }, { pseudo: '::after' }],
    ['a new name flies in', '#pvInstalls .pvPart', { 'animation-name': 'pvflyin', 'animation-duration': '0.2s' }],
    ['a drawer that is put in place at once does not slide', '#pvNext', { 'transition-property': 'none' }]),
  ...on({ body: ASSEMBLE, attrs: { ...SIDEBAR, 'data-corner-slot': 'header' }, fill: [['#pvTop', '<div class="island-corner"></div>'], ['#pvNext', stageTile('ready', 2)]], mark: [['#pvIsland', 'nextsmall']] },
    ['the cluster in a header stands in its last column and takes its own clicks', '#pvTop > .island-corner', { 'grid-column-start': '3', 'justify-self': 'end', 'pointer-events': 'auto' }],
    ['where the whole tile does not fit the next stage is a row, its text as high as its cover', '#pvNext .btile', { 'align-items': 'stretch' }],
    ['a long name does not widen it', '#pvNext .btile > .body', { 'min-width': '0px' }],
    ['and the number of steps stands under the name', '#pvNext .btile .chip', { 'grid-column-start': '2', 'grid-row-start': '2' }]),
  ...on({ body: BUILDER }, ['the playback panel is the last thing in the island', '#pvDrawer', { 'margin-top': 'auto' }]),
  ...on({ body: CONFIGURE, attrs: SIDEBAR }, ['Done fills the width of the island', '#cfgDone', { 'align-self': 'stretch', 'line-height': '20px' }]),
  ...on({ viewport: [1000, 800], body: STAGES, fill: [['#buildTiles', '<div class="buildentry">' + entryTile('cfgtile', ENTRY_MARKS_HTML.configure) + entryTile('delivtile', ENTRY_MARKS_HTML.parts) + entryTile('guidetile') + '</div>']] },
    ['three entries stand one below the other until each has room', '#buildTiles > .buildentry', { 'grid-template-columns': /^[\d.]+px$/ }]),
  ...on({ body: STAGES, fill: [['#buildTiles', stageTile('ready', 1)]] },
    ['only the edge of the tile to open next is lit', '#buildTiles .stagetile', { content: '""', 'mask-composite': 'exclude, exclude', 'padding-top': '1px' }, { pseudo: '::before' }]),
  ...(['seqlocked', 'done'] as const).map((state): Row => ({ desc: 'and no other is (' + state + ')', body: STAGES, fill: [['#buildTiles', stageTile(state, 1)]], target: '#buildTiles .stagetile', pseudo: '::before', expect: { content: 'none' } })),
  ...on({ body: STAGES, fill: [['#buildTiles', '<div class="buildentry">' + entryTile('cfgtile', ENTRY_MARKS_HTML.configure) + entryTile('delivtile', ENTRY_MARKS_HTML.parts) + entryTile('guidetile') + '</div>']] },
    ['three entries share a row where each keeps its one line', '#buildTiles > .buildentry', { 'grid-template-columns': equalTracks(3) }],
    ['an entry is a compact row without a cover', '#buildTiles .cfgtile .cover', { display: 'none' }],
    ['its mark stands beside both lines', '#buildTiles .cfgtile .entrymark', { display: 'flex', 'grid-column-start': '1', 'grid-row-end': '3', color: 'rgb(255, 255, 255)' }],
    ['and has a soft second colour', '#buildTiles .cfgtile .entrymark .tone', { fill: 'rgba(250, 250, 250, 0.26)' }],
    ['an entry without a mark keeps its bars', '#buildTiles .guidetile .body', { 'background-image': /^url\("data:image\/svg/, width: '20px' }, { pseudo: '::before' }],
    ['in the column it had', '#buildTiles .guidetile .body', { 'grid-template-columns': /^20px /, 'column-gap': '15px' }]),
  ...on({ viewport: [390, 800], body: STAGES, fill: STAGE_FILL }, ['on a phone the entries stand under each other', '#buildTiles > .buildentry', { 'grid-template-columns': /^[\d.]+px$/ }]),
  ...on({ body: BUILDER + ' bootfailed', attrs: SIDEBAR }, ['a start that failed shows no half of a model', '#c', { visibility: 'hidden' }]),
  ...on({ body: EDITOR, fixture: '<div id="buildTiles"><div class="buildentry"></div></div>' }, ['outside the Builder the row of entries is no box of its own', '.buildentry', { display: 'contents' }]),
  // THE SHOWROOM (core/showroom.css): the light is aimed at the visible scene
  ...on({ body: EDITOR, vars: { '--scene-x': '100px', '--scene-y': '50px', '--scene-w': '800px', '--scene-h': '400px' }, fixture: '<div class="stage" style="width:1000px;height:600px;flex:none"><div class="weave"></div><div class="weaveGlow"></div></div>' },
    ['the Builder adapter derives every showroom anchor from the scene rectangle', '.stage',
      { 'background-image': 'linear-gradient(0deg, rgba(0, 0, 0, 0.65) 0%, rgba(0, 0, 0, 0.22) 9%, rgba(0, 0, 0, 0) 24%), radial-gradient(464px 60px at 500px 382px, rgba(147, 147, 147, 0.15) 0%, rgba(122, 122, 122, 0.07) 52%, rgba(122, 122, 122, 0) 100%), radial-gradient(at 500px 282px, rgba(0, 0, 0, 0) 30%, rgba(0, 0, 0, 0.45) 68%, rgba(0, 0, 0, 0.82) 100%), radial-gradient(496px 208px at 500px 282px, rgba(147, 147, 147, 0.19) 0%, rgba(122, 122, 122, 0.094) 38%, rgba(122, 122, 122, 0) 72%), linear-gradient(rgb(15, 15, 15) 0%, rgb(9, 9, 9) 54%, rgb(5, 5, 5) 100%)',
        'background-position': '0px 50px, 0% 0%, 0% 0%, 0% 0%, 0% 0%', 'background-size': '100% 400px, auto, auto, auto, auto' }],
    ['the purple weave is masked by the same moved spotlight', '.stage .weaveGlow', { 'mask-image': 'radial-gradient(544px 232px at 500px 282px, rgb(0, 0, 0) 0%, rgba(0, 0, 0, 0.72) 46%, rgba(0, 0, 0, 0) 88%)' }]),
  ...on({ body: EDITOR, fixture: '<div class="monolith-showroom" style="width:1000px;height:600px"><div class="monolith-showroom__glow"></div></div>' },
    ['the shared primitive still paints the accepted stage-relative showroom', '.monolith-showroom',
      { 'background-image': 'linear-gradient(0deg, rgba(0, 0, 0, 0.65) 0%, rgba(0, 0, 0, 0.22) 9%, rgba(0, 0, 0, 0) 24%), radial-gradient(58% 15% at 50% 83%, rgba(147, 147, 147, 0.15) 0%, rgba(122, 122, 122, 0.07) 52%, rgba(122, 122, 122, 0) 100%), radial-gradient(at 50% 58%, rgba(0, 0, 0, 0) 30%, rgba(0, 0, 0, 0.45) 68%, rgba(0, 0, 0, 0.82) 100%), radial-gradient(62% 52% at 50% 58%, rgba(147, 147, 147, 0.19) 0%, rgba(122, 122, 122, 0.094) 38%, rgba(122, 122, 122, 0) 72%), linear-gradient(rgb(15, 15, 15) 0%, rgb(9, 9, 9) 54%, rgb(5, 5, 5) 100%)',
        'background-position': '0px 0px, 0% 0%, 0% 0%, 0% 0%, 0% 0%', 'background-size': '100% 100%, auto, auto, auto, auto' }],
    ['the purple weave is masked by the same moved spotlight (the shared primitive)', '.monolith-showroom__glow',
      { 'mask-image': 'radial-gradient(68% 58% at 50% 58%, rgb(0, 0, 0) 0%, rgba(0, 0, 0, 0.72) 46%, rgba(0, 0, 0, 0) 88%)' }]),
  // DIALOGS: room for what they hold
  ...on({ body: EDITOR, fixture: '<button class="is-primary">Save</button>' },
    ['the filled-primary type is single-sourced in types.css', '.is-primary', { 'background-color': C.primary, 'border-top-color': C.primaryHi, color: C.onPrimary }]),
  ...(['.btile', '.delivsec'] as const).map((sel): Row => ({ desc: 'the Builder configurator uses the same neutral Builder panel token: ' + sel, body: BUILDER + ' deliv', fill: sel === '.btile' ? [['#buildTiles', stageTile('done')]] : [], target: sel === '.delivsec' ? '#bomSec' : '#buildTiles .btile', expect: { 'background-color': C.panel } })),
  ...on({ body: EDITOR + ' config', fixture: '<div class="stage" style="position:relative;width:1280px;height:800px"><div id="cfgBar"></div></div>' },
    ['the editor\'s options panel keeps the same neutral Builder panel token: #cfgBar', '#cfgBar', { 'background-color': C.panel }]),
  ...on({ body: EDITOR, fixture: '<details class="bomcat" open><summary><span class="bcname">Kit</span></summary></details>' },
    ['the Builder configurator uses the same neutral Builder panel token: .bomcat', '.bomcat', { 'background-color': C.panel }]),
];

// THE DEVICES the design is made for. Where the island goes is the answer of the real solver, never written here.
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

// THE DEVICE MATRIX: a row runs at a device, with its viewport, its input and the answer of the real solver, not at a viewport alone.
/** What differs, by the names of the devices it holds for. */
type Over = Partial<Record<DeviceName | `${DeviceName} ${string}`, Expect>>;
type AcrossRow = readonly [desc: string, target: string, base: Expect, over?: Over, devices?: readonly DeviceName[]];
/** The same elements at each device: one row for each of them. */
const across = (shape: Partial<Row>, ...seen: AcrossRow[]): Row[] => seen.flatMap(([desc, target, base, over = {}, devices = DEVICES.map(({ name }) => name)]) => devices.map((name): Row =>
  ({ ...shape, desc: desc + ' (' + name + ')', target, device: deviceNamed(name), expect: Object.assign({}, base, ...Object.entries(over).filter(([names]) => names.split(' ').includes(name)).map(([, expect]) => expect)) as Expect })));
const CHOICE_CELLS = (cells: number): string => Array.from({ length: cells }, (_, i) =>
  '<span class="build-choice-cell" data-axis="a' + i + '"><b>Axis ' + i + '</b><span>Value</span></span>').join('');
// The shell hides the Builder's choice strip until a build has choices. This shows it the way the app does.
const SHELL_CHOICES = SHELL.replace('id="buildChoiceStrip" class="build-choice-strip" aria-label="Current build choices" hidden>',
  'id="buildChoiceStrip" class="build-choice-strip" aria-label="Current build choices">');
if (SHELL_CHOICES === SHELL) throw new Error('the Builder shell no longer hides the choice strip under this markup');
const SHELL_DELIV_CHOICES = SHELL.replace('id="delivChoiceStrip" class="build-choice-strip" aria-label="Current build choices" hidden>',
  'id="delivChoiceStrip" class="build-choice-strip" aria-label="Current build choices">');
if (SHELL_DELIV_CHOICES === SHELL) throw new Error('the Builder shell no longer hides the Download strip under this markup');
// core/chrome.ts shareDialog through dialogFrameHTML, as a string: the head, the body with the link row (and the QR card once it is shown), and the foot with Show QR code at the start and Copy link, the primary, at the end.
const SHARE_DIALOG = (qr: boolean): string => '<div class="dlgback show"><div class="dlg qrdlg" role="dialog" id="udmShare">'
  + '<header class="dialog-head"><div class="dialog-heading"><h2 class="dtitle">Share this build</h2></div><button type="button" class="dialog-close" data-dialog-close aria-label="Close">' + CLOSE_MARK_HTML + '</button></header>'
  + '<div class="dialog-body" role="document"><div class="dmsg">This link opens this exact build: continue the assembly, change the options or download the BOM.</div><div class="qrlink">https://builder.invalid/b/example</div>'
  + '<div class="qrcard' + (qr ? '' : ' qrhidden') + '"></div></div>'
  + '<footer class="dialog-foot"><div class="dacts"><div class="dacts-start">' + (qr ? '' : '<button type="button" class="dbtn dneutral dqr" id="udmQr">Show QR code</button>') + '</div>'
  + '<div class="dacts-end"><button type="button" class="dbtn dok dcopy" id="udmCopy">Copy link</button></div></div></footer></div></div>';
// builder/reader-introduction.ts renderIntroductionPage, as strings: the hero, then a deciding page with its selector, then the dots.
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

// THE HEADER. A floating one ends on the content edge of the island, a page header on the page pad.
const HEADER_BOX = { height: '54px', 'padding-top': '5px', 'padding-bottom': '5px', 'border-bottom-width': '0px' };
const HEADER_OVER: Over = {
  'desktop laptop': { 'padding-left': '22px', 'padding-right': '34px' },
  'tablet-land phone-land': { 'padding-left': '16px', 'padding-right': '18px' },
  'tablet-port phone-port': { 'padding-left': '16px', 'padding-right': '16px' },
};
const PAGE_WIDE = { 'padding-left': '22px', 'margin-left': '0px' }, PAGE_NARROW = { 'padding-left': '16px', 'margin-left': '0px' };
const BUILD_HEADER_OVER: Over = {
  'desktop laptop tablet-land': { ...PAGE_WIDE, 'padding-right': '22px' },
  'tablet-port phone-land phone-port': { ...PAGE_NARROW, 'padding-right': '16px' },
};
// Its controls' margin is what is left of the floating header's right inset (HEADER_OVER's padding-right) past that pad, so they end where the floating headers' controls do on every device.
const BUILD_CORNER_OVER: Over = {
  'desktop laptop': { 'margin-right': '12px' },
  'tablet-land': { 'margin-right': '-4px' },
  'tablet-port phone-port': { 'margin-right': '0px' },
  'phone-land': { 'margin-right': '2px' },
};

// THE ISLAND, as the solver places it. Touch is edge to edge with no inset.
const ISLANDS: Record<DeviceName, Expect> = {
  desktop: { width: '380px', height: '868px', top: '16px', right: '16px', bottom: '16px', left: '1044px', '--island-size': '380px', '@data-island-placement': 'sidebar' },
  laptop: { width: '380px', height: '768px', top: '16px', right: '16px', bottom: '16px', left: '884px', '--island-size': '380px', '@data-island-placement': 'sidebar' },
  'tablet-land': { width: '430px', height: '834px', top: '0px', right: '0px', bottom: '0px', left: '764px', '--island-size': '430px', '@data-island-placement': 'sidebar' },
  'tablet-port': { width: '834px', height: '512px', top: '682px', right: '0px', bottom: '0px', left: '0px', '--island-size': '512px', '@data-island-placement': 'bottombar' },
  'phone-land': { width: '390px', height: '390px', top: '0px', right: '0px', bottom: '0px', left: '454px', '--island-size': '390px', '@data-island-placement': 'sidebar' },
  'phone-port': { width: '390px', height: '422px', top: '422px', right: '0px', bottom: '0px', left: '0px', '--island-size': '422px', '@data-island-placement': 'bottombar' },
};

// THE CLUSTER. Its slot is the solver's answer (core/island-corner.ts): the 59px strip sits in the island while it is cheap there, and the header takes it once the island is short.
const CLUSTER_POINTER = { width: '36px', height: '36px', 'font-size': '16px', 'background-color': C.clear, color: 'rgba(255, 255, 255, 0.72)', 'border-top-left-radius': '999px' };
const CLUSTERS: Over = {
  'desktop laptop tablet-land tablet-port phone-land phone-port': CLUSTER_POINTER,
};
const CORNER_ISLAND = { height: '44px', 'padding-left': '3px', 'padding-right': '3px', '@data-corner-slot': 'island' };
const CORNER_HEADER = { height: '44px', 'padding-left': '3px', 'padding-right': '3px', '@data-corner-slot': 'header' };
const CORNERS: Over = {
  'desktop laptop tablet-land': CORNER_ISLAND,
  'tablet-port phone-land phone-port': CORNER_HEADER,
};

// THE BUTTON FAMILIES at the target devices. No button family takes a separate size on touch.
const MATRIX_ROWS: Row[] = [
  ...across({ body: ASSEMBLE },
    ['the Assemble header keeps its box', '#pvTop', { ...HEADER_BOX, 'background-color': C.clear }, HEADER_OVER],
    ['the island cluster strip and its slot', '#pvCorner', {}, CORNERS],
    ['the Assemble cluster reset button', '#pvReset', {}, CLUSTERS],
    ['the Assemble island', '#pvIsland', {}, ISLANDS],
    ['the playback panel keycap, at the far end of its row on a pointer and absent on touch', '#playBtn .kbd', {},
      { desktop: { display: 'flex', height: '18px', 'border-top-left-radius': '999px', color: 'rgba(255, 255, 255, 0.55)' }, laptop: { display: 'flex' }, 'tablet-land tablet-port phone-land phone-port': { display: 'none' } }],
    ['the transport drawer grid', '#pvDrawer .island-drawer-items', { display: 'flex', 'grid-template-columns': 'none', 'column-gap': '8px' },
      { 'tablet-port phone-port': { display: 'grid', 'grid-template-columns': equalTracks(2), 'column-gap': '8px' } }],
    ['the transport previous button', '#prev', { height: '36px', 'font-size': '14px', 'font-weight': '600', 'background-color': C.clear, color: 'rgba(255, 255, 255, 0.72)', 'border-top-left-radius': '999px' }],
    ['the island foot', '#pvIsland .island-foot', { 'column-gap': '2px', 'row-gap': '12px', 'padding-top': '14px' },
      { 'desktop laptop': { height: '78px', 'padding-bottom': '2px' }, 'tablet-land phone-land': { height: '92px', 'padding-bottom': '16px' }, 'tablet-port phone-port': { height: '76px', 'padding-bottom': '0px', 'padding-left': '16px' } }],
    ['the Assemble head starts under the strip, the header\'s clearance or the bar\'s top', '#pvHead', { 'padding-bottom': '12px', 'border-bottom-width': '0px' },
      { 'desktop laptop tablet-land': { 'padding-top': '14px' }, 'phone-land tablet-port phone-port': { 'padding-top': '4px' } }]),
  ...(['delivTop', 'guideTop'] as const).flatMap(id => on({ body: BUILDER + (id === 'delivTop' ? ' deliv' : ' guide') }, ['the header has one box on every page', '#' + id, { ...HEADER_BOX, 'padding-left': '22px' }])),
  ...across({ body: STAGES, fill: STAGE_FILL, vars: { '--sb-gutter': '0px' } },
    ['the Guided Setup and Assemble static header keeps its box', '#buildTop', { ...HEADER_BOX, 'background-color': C.canvas }, BUILD_HEADER_OVER],
    ['the stage picker\'s About ends on the floating header\'s right inset', '#buildTop > .island-corner', {}, BUILD_CORNER_OVER]),
  ...across({ body: CONFIGURE, fill: [['#cfgTop .journey', journeyHTML('Configure')]] },
    ['the Configure header keeps its box', '#cfgTop', { ...HEADER_BOX, 'background-color': C.clear }, HEADER_OVER]),
  ...across({ body: CONFIGURE },
    ['the Configure cluster share button', '#cfgQr', {}, CLUSTERS],
    ['the Configure island', '#cfgBar', {}, ISLANDS],
    ['the Configure tray stands on the strip\'s floor on every device, at Assemble\'s height', '#cfgCorner', {}, { 'desktop laptop tablet-land': { 'margin-top': '14px' } }, ['desktop', 'laptop', 'tablet-land']],
    ['the Configure island pays the bottom bar\'s 10px top and 22px floor', '#cfgBar', { 'padding-top': '0px', 'padding-bottom': '0px' },
      { 'phone-land': { 'padding-top': '60px' }, 'tablet-port phone-port': { 'padding-top': '10px', 'padding-bottom': '22px' } }],
    ['Done ends on the island\'s floor', '#cfgDone', { height: '42px', 'border-top-left-radius': '999px' },
      { 'desktop laptop': { 'margin-top': '14px', 'margin-bottom': '2px' }, 'tablet-land phone-land': { 'margin-top': '14px', 'margin-bottom': '16px' }, 'tablet-port phone-port': { 'margin-top': '12px', 'margin-bottom': '0px', 'margin-left': '16px' } }],
    ['Done carries the Enter keycap on a pointer and none on touch', '#cfgDone .kbd', {},
      { desktop: { display: 'flex', height: '18px', 'border-top-left-radius': '999px', 'border-bottom-width': '1px', 'border-top-color': 'rgba(21, 21, 21, 0.35)', color: C.onPrimary, 'background-color': C.clear, 'font-size': '11px', 'font-weight': '500', 'font-family': BUILDER_MONO, 'font-variant-numeric': 'tabular-nums', 'margin-left': '0px' },
        'tablet-land phone-port': { display: 'none' } }, ['desktop', 'tablet-land', 'phone-port']]),
  ...across({ body: ASSEMBLE, fill: [['#pvTrackList', TRACK]], mark: [['#pvTracker', 'on']] },
    ['the parts list is one column on every device', '#pvTrackList', { display: 'block' }]),
  ...across({ body: STAGES, fill: STAGE_FILL },
    ['the stage tile action foot', '#buildTiles .stagetile.done .pv', { height: '44px', 'min-height': '44px', 'font-size': '13px', 'font-weight': '500', 'background-color': 'rgb(32, 32, 32)', color: 'rgba(255, 255, 255, 0.72)' }],
    ['the resume foot is the tray wash, in the pale accent', '#buildTiles .stagetile.inprogress .pv', { height: '44px', 'font-weight': '600', 'background-color': 'rgba(250, 250, 250, 0.2)', color: 'rgb(255, 255, 255)' }],
    ['the step-count chip is an 11px uppercase pill 11px in from the cover\'s top right', '#buildTiles .stagetile.inprogress .chip',
      { top: '11px', right: '11px', 'padding-left': '11px', 'padding-right': '11px', 'font-size': '11px', 'text-transform': 'uppercase', 'border-top-left-radius': '999px' }],
    ['the entry row action pill', '#buildTiles .cfgtile .pv',
      { height: '42px', 'padding-left': '14px', 'border-top-left-radius': '999px', 'background-color': 'rgba(250, 250, 250, 0.14)', color: 'rgb(255, 255, 255)', 'font-size': '13px', 'font-weight': '500',
        'grid-column-start': '3', position: 'static' }]),
  ...across({ body: BUILDER + ' deliv', fill: [['#bomTable', BOM_G]] },
    ['the drawer description type', '#bomDrawer .bomdrawer-desc', { 'font-size': '13px', 'line-height': '20px' }, { 'tablet-land tablet-port phone-land phone-port': { 'font-size': '14px', 'line-height': '20px' } }],
    ['the parts row type', '#bomShut td.qty', { 'font-size': '13px', 'line-height': '20px' }, { 'tablet-land tablet-port phone-land phone-port': { 'font-size': '14px', 'line-height': '20px' } }]),
  ...across({ body: BUILDER + ' deliv' },
    ['the Download page columns', '#delivBody', { 'grid-template-columns': /^[\d.]+px$/ }, { 'desktop laptop': { 'grid-template-columns': /^[\d.]+px [\d.]+px$/ } }],
    ['the package card leads a single column', '#pkgCol', { order: '-1' }, { 'desktop laptop': { order: '0' } }],
    ['in a single column its button stands before its list', '#pkgList', { order: '1' }, { 'desktop laptop': { order: '0' } }],
    ['and the choices of the build end the page', '#delivChoiceStrip', { order: '1' }, { 'desktop laptop': { order: '0' } }]),
  ...across({ body: BUILDER + ' about' },
    ['the About page columns', '#aboutBody', { 'grid-template-columns': /^[\d.]+px$/, 'padding-top': '18px', 'padding-bottom': '40px' },
      { desktop: { 'grid-template-columns': '816px 404px' }, laptop: { 'grid-template-columns': /^[\d.]+px [\d.]+px$/ } }],
    ['the versions card leads a single column', '#aboutBody .delivcol-side', { order: '-1' }, { 'desktop laptop': { order: '0' } }],
    ['the About cards are 16px rectangles', '#verSec', { 'border-top-left-radius': '16px', 'border-bottom-right-radius': '16px' }],
    ['a card title is the 15px section size on every device', '#licSec > .delivhead h3', { 'font-size': '15px', 'font-weight': '600' }]),
  ...across({ body: BUILDER + ' about', fill: [['#aboutLicences', ABOUT_LICENCES], ['#aboutVersions', ABOUT_VERSIONS]] },
    ['a licence row is name then licence, on the card\'s inner pad', '#licRow', { display: 'grid', 'grid-template-columns': /^[\d.]+px [\d.]+px$/, 'padding-left': '15px', 'padding-right': '15px', 'padding-top': '10px' }],
    ['the licence is 11px in the accent at the far end', '#licRow td.qty', { 'grid-column-start': '2', 'font-size': '11px', color: C.accent }],
    ['the licence name is the row size, a size up on touch', '#licRow td:nth-child(2)', { 'font-size': '13px', 'grid-column-start': '1' }, { 'tablet-land tablet-port phone-land phone-port': { 'font-size': '14px' } }]),
  ...across({ body: STAGES, fill: [['#buildTiles', '<div class="buildentry">' + entryTile('cfgtile entry-lead') + entryTile('delivtile', ENTRY_MARKS_HTML.parts) + '</div>']] },
    ['the lead entry\'s action is the lit primary', '#buildTiles .cfgtile.entry-lead .pv',
      { 'background-image': /^linear-gradient\(rgb\(224, 224, 224\), rgb\(208, 208, 208\)\)$/, color: C.onPrimary, 'box-shadow': /inset/, height: '42px' }],
    ['and the other entries keep the wash', '#buildTiles .delivtile .pv', { 'background-image': 'none', 'background-color': 'rgba(250, 250, 250, 0.14)' }]),
  ...across({ body: STAGES, fixture: SHELL_CHOICES, fill: [['#buildChoiceStrip', CHOICE_CELLS(8)]] },
    ['the stage picker keeps its strip on a phone', '#buildChoiceStrip', { display: 'grid' }, {}, ['phone-land', 'phone-port']]),
  ...across({ body: BUILDER, fixture: SHARE_DIALOG(false) },
    ['the Builder dialog card', '#udmShare',
      { width: '460px', 'border-top-left-radius': '30px', 'border-bottom-right-radius': '30px', 'background-color': 'rgb(27, 27, 27)', 'box-shadow': 'rgba(0, 0, 0, 0.6) 0px 16px 40px -12px' },
      { 'phone-port': { width: '366px', 'max-height': '820px' }, desktop: { 'max-height': '860px' }, laptop: { 'max-height': '760px' }, 'tablet-land': { 'max-height': '794px' }, 'tablet-port': { 'max-height': '1154px' },
        'phone-land': { 'max-height': '350px' } }],
    ['the Builder dialog head: the title on the left, the close pill on the inset', '#udmShare .dialog-head',
      { 'padding-top': '11px', 'padding-right': '11px', 'padding-left': '20px', 'border-bottom-width': '0px', 'background-color': C.clear }],
    ['the Builder dialog title', '#udmShare .dtitle', { 'font-size': '18px', 'font-weight': '700', 'padding-top': '6.3px' }],
    ['the Builder dialog close pill', '#udmShare .dialog-close', { width: '36px', height: '36px', 'border-top-left-radius': '999px', 'background-color': 'rgba(255, 255, 255, 0.04)', color: 'rgba(255, 255, 255, 0.72)' }],
    ['the Builder dialog close is the drawn mark, 18px in the pill\'s centre', '#udmShare .dialog-close > svg',
      { display: 'block', width: '18px', height: '18px', color: 'rgba(255, 255, 255, 0.72)', stroke: 'rgba(255, 255, 255, 0.72)' }],
    ['the Builder dialog foot: the buttons on the same inset, no band', '#udmShare .dialog-foot', { 'padding-left': '8px', 'padding-right': '8px', 'padding-bottom': '8px', 'border-top-width': '0px', 'background-color': C.clear }],
    ['the Builder dialog buttons are 42px pills on a pointer and on touch', '#udmQr',
      { height: '42px', 'border-top-left-radius': '999px', 'padding-left': '16px', 'font-size': '13px', 'font-weight': '600', 'background-color': 'rgba(255, 255, 255, 0.06)', 'border-top-color': 'rgba(255, 255, 255, 0.1)',
        color: C.txt }],
    ['the Builder dialog primary is lit', '#udmCopy',
      { height: '42px', 'background-image': 'linear-gradient(rgb(224, 224, 224), rgb(208, 208, 208))', 'box-shadow': 'rgba(255, 255, 255, 0.18) 0px 1px 0px 0px inset', color: C.onPrimary }],
    ['the Builder dialog body and its message', '#udmShare .dmsg', { 'font-size': '14px', color: 'rgba(255, 255, 255, 0.66)' }],
    ['the share link row', '#udmShare .qrlink', { 'margin-top': '14px', 'padding-left': '14px', 'border-top-left-radius': '10px', 'font-size': '12px', 'text-align': 'left' }],
    ['the dialog body on a short screen fades out over its last 28px', '#udmShare .dialog-body', { 'mask-image': 'none', 'padding-top': '12px', 'padding-left': '20px' },
      { 'phone-land': { 'mask-image': 'linear-gradient(rgb(0, 0, 0) calc(100% - 28px), rgba(0, 0, 0, 0) 100%)', 'overflow-y': 'auto' } }]),
  ...across({ body: BUILDER, fixture: SHARE_DIALOG(true) },
    ['the shown QR card', '#udmShare .qrcard', { width: '266px', height: '266px', 'margin-top': '16px', 'border-top-left-radius': '10px' }, { 'phone-land': { width: '200px', height: '200px', 'margin-top': '0px' } }],
    ['a shown QR on a short screen stands beside the words, with no fade', '#udmShare .dialog-body', { 'mask-image': 'none', display: 'grid' }, {}, ['phone-land']],
    ['the shown QR never grows the card past the screen', '#udmShare', { height: '331px' }, {}, ['phone-land']]),
  ...across({ body: BUILDER + ' intro', fill: INTRO_FILL },
    ['the introduction hero starts at the top of the island like a deciding page', '.intro-slide.intro-hero', { transform: 'none' },
      { 'desktop laptop tablet-land': { top: '8px', bottom: '18px' }, 'phone-land': { top: '0px', bottom: '18px' }, 'tablet-port phone-port': { top: '0px', bottom: '0px' } }],
    ['the introduction island pays the bottom bar\'s 10px top and 22px floor', '#introCol', { 'padding-top': '0px', 'padding-bottom': '0px' },
      { 'phone-land': { 'padding-top': '60px' }, 'tablet-port phone-port': { 'padding-top': '10px', 'padding-bottom': '22px' } }],
    ['the introduction page rhythm, kicker to title to body', '.intro-slide.intro-hero', { 'row-gap': '14px' }, { 'tablet-port': { 'row-gap': '16px' }, 'phone-land': { 'row-gap': '8px' } }],
    ['the introduction kicker tracks at .11em, tighter than a page header kicker', '.intro-slide.intro-hero > .k',
      { 'letter-spacing': '1.21px', 'font-size': '11px', 'font-weight': '600', 'text-transform': 'uppercase', color: C.accent }],
    ['the introduction hero title', '.intro-title', { 'font-weight': '600', 'padding-top': '0px', 'padding-left': '0px' },
      { 'desktop laptop tablet-port': { 'font-size': '28px', 'line-height': '31.36px' }, 'tablet-land': { 'font-size': '26px', 'line-height': '29.12px' }, 'phone-land phone-port': { 'font-size': '22px', 'line-height': '24.64px' } }],
    ['the introduction paragraph, the hero\'s first one included', '.intro-slide.intro-hero p', { 'font-family': UI_FAMILY, 'font-size': '15px', 'line-height': '24px', color: C.muted, 'max-width': { css: '48ch' } },
      { 'tablet-port': { 'font-size': '17px', 'line-height': '27.2px', 'max-width': 'none' }, 'phone-land': { 'font-size': '13.5px', 'line-height': '21.6px', 'max-width': { css: '48ch' } } }],
    ['the introduction dots are 9px', '#introNav button', { width: '9px', height: '9px', 'border-top-left-radius': '50%' }, {}, DESKTOP_AND_PHONE],
    ['the current dot is 1.25 times the others', '#introNav button.on', { transform: 'matrix(1.25, 0, 0, 1.25, 0, 0)', 'background-color': C.accent }, {}, DESKTOP_AND_PHONE],
    ['the dot rail stands 8px beside a sidebar and at the screen edge over a bottom bar', '#introNav', {},
      { desktop: { right: '404px', top: '450px' }, laptop: { right: '404px', top: '400px' }, 'tablet-land': { right: '438px', top: '417px' }, 'phone-land': { right: '398px', top: '195px' },
        'tablet-port': { right: '6px', top: '368px' }, 'phone-port': { right: '6px', top: '238px' } }],
    ['the introduction way-in button', '#introStart', {},
      { 'desktop laptop tablet-land': { width: '138px', height: '138px', 'font-size': '15px' }, 'tablet-port phone-port': { width: '116px', height: '116px', 'font-size': '14px' }, 'phone-land': { width: '104px', height: '104px', 'font-size': '13px' } }]),
  ...across({ body: BUILDER + ' intro', fill: INTRO_DECIDING },
    ['a deciding page title is the hero title', '.intro-slide.on h2', { 'font-weight': '600' },
      { 'desktop laptop tablet-port': { 'font-size': '28px' }, 'tablet-land': { 'font-size': '26px' }, 'phone-land phone-port': { 'font-size': '22px' } }],
    ['the deciding page selector is a tray of 36px pills', '.intro-slide.on .seg.fused .stab.on', { height: '36px', 'font-size': '13px', 'font-weight': '600', color: 'rgb(255, 255, 255)' }],
    ['the chosen pill of a deciding page is the tray\'s wash, never a fill', '.intro-slide.on .seg.fused .segthumb', { 'background-color': 'rgba(250, 250, 250, 0.2)' }, {}, DESKTOP_AND_PHONE]),
  ...across({ body: CONFIGURE, fill: [['#cfgSel', CFG_FORM]] },
    ['the Configure option list starts under the strip, the header\'s clearance or the bar\'s top', '#cfgBar .cfg-selector', { 'padding-bottom': '0px' },
      { 'desktop laptop tablet-land': { 'padding-top': '18px' }, 'phone-land': { 'padding-top': '4px' }, 'tablet-port phone-port': { 'padding-top': '0px' } }]),
  ...across({ body: BUILDER, fixture: '<button class="b" id="udmB">Apply</button>' },
    ['the shared b button', '#udmB',
      { display: 'inline-block', 'font-family': UI_FAMILY, height: { css: 'auto' }, 'box-sizing': 'border-box', 'line-height': 'normal', 'border-top-width': '1px', 'border-bottom-width': '1px',
        'min-height': '0px', 'max-height': 'none', 'padding-top': '4px', 'padding-right': '10px', 'padding-bottom': '4px', 'padding-left': '10px', 'border-top-left-radius': '999px', 'background-color': 'rgb(32, 32, 32)',
        color: 'rgba(255, 255, 255, 0.87)', 'font-size': '12px', 'font-weight': '400' },
      {}, DESKTOP_AND_PHONE]),
];

// THE JOURNEY AND THE SCRIM, at the six devices (core/studio.css).
const probe = (w: number, h: number, category: DeviceCategory): Device =>
  ({ name: 'desktop', w, h, html: category === 'desktop' ? 'dev-pointer' : 'dev-touch', category });
const CONFIGURE_FILL = [['#cfgTop .journey', journeyHTML('Configure')]] as const;
const scrim = (deg: number, edge: number): string => 'linear-gradient(' + deg + 'deg, rgb(21, 21, 21) 0px, rgb(21, 21, 21) ' + (edge - 40)
  + 'px, rgba(21, 21, 21, 0.6) ' + edge + 'px, rgba(21, 21, 21, 0) ' + (edge + 40) + 'px)';
const HEADER_ROWS: Row[] = [
  ...across({ body: STAGES, fill: STAGE_FILL },
    ['the page journey, wherever the page clears it beside the lockup', '#buildTop .journey', { display: 'flex' }, { 'phone-port': { display: 'none' } }]),
  ...across({ body: CONFIGURE, fill: CONFIGURE_FILL },
    ['the Configure header carries the journey wherever it clears the island', '#cfgTop .journey', { display: 'none' }, { 'desktop laptop tablet-land tablet-port': { display: 'flex' } }]),
  ...across({ body: ASSEMBLE, pseudo: '::before' },
    ['the island scrim, in pixels from the island edge', '.stage', {},
      { 'desktop laptop': { 'background-image': scrim(270, 396) }, 'tablet-land': { 'background-image': scrim(270, 430) }, 'phone-land': { 'background-image': scrim(270, 390) }, 'tablet-port': { 'background-image': scrim(0, 512) },
        'phone-port': { 'background-image': scrim(0, 422) } }]),
  ...across({ body: CONFIGURE, pseudo: '::before' },
    ['the island scrim takes no clicks and sits over the scene, under the island and the header', '.stage', { 'pointer-events': 'none', 'z-index': '9', position: 'absolute' }, {}, DESKTOP_AND_PHONE]),
  ...on({ device: probe(980, 800, 'desktop'), body: STAGES, fill: STAGE_FILL },
    ['a pointer page at 980 keeps the journey', '#buildTop .journey', { display: 'flex' }]),
  ...on({ device: probe(979, 800, 'desktop'), body: STAGES, fill: STAGE_FILL },
    ['a pointer page at 979 keeps the compact journey', '#buildTop .journey', { display: 'flex' }]),
  ...on({ device: probe(779, 800, 'desktop'), body: STAGES, fill: STAGE_FILL },
    ['a pointer page at 779 hides the journey', '#buildTop .journey', { display: 'none' }]),
  ...on({ device: deviceNamed('phone-land'), body: CONFIGURE, insets: { right: 47 } },
    ['a sidebar on a notched landscape phone docks clear of the right inset', '#cfgBar', { right: '47px' }],
    ['a sidebar on a notched landscape phone carries the right inset into its header, so the tray still ends on the island pad', '#cfgTop', { 'padding-right': '65px' }]),
  ...on({ device: deviceNamed('phone-land'), body: CONFIGURE, insets: { left: 47 } },
    ['a sidebar on a notched landscape phone keeps the wordmark clear of the left inset', '#cfgTop', { 'padding-left': '63px' }]),
  ...on({ device: deviceNamed('tablet-land'), body: CONFIGURE, insets: { right: 47 } },
    ['the scrim of a tablet sidebar measures from the edge the right inset moved the island to', '.stage', { 'background-image': scrim(270, 477) }, { pseudo: '::before' }]),
  ...on({ device: deviceNamed('phone-port'), body: ASSEMBLE, insets: { bottom: 34 } },
    ['a gesture bar taller than a bottom bar floor of 22px replaces the floor rather than adding to it', '#pvIsland', { 'padding-bottom': '34px' }]),
  ...on({ device: deviceNamed('phone-port'), body: CONFIGURE, insets: { left: 47, right: 47 } },
    ['a bottom bar clears a left and a right inset on both sides', '#cfgBar', { left: '47px', right: '47px' }]),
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

// The device page loads the REAL solver modules, which are ES modules, so it needs an origin to import them from.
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
    return route.fulfill({ contentType: 'text/javascript', body: emittedScript(pathname.slice(1)) });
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

type Open = Awaited<ReturnType<typeof pageFor>>;
type Reading = { got: Record<string, string>; resolved: Record<string, string> } | null;
const viewportOf = (row: Row): readonly [number, number] => row.device ? [row.device.w, row.device.h] : row.viewport ?? DEFAULT_VIEWPORT;
const setupOf = (row: Row) => ({ html: row.html ?? row.device?.html ?? 'dev-pointer', attrs: row.attrs ?? {}, vars: row.vars ?? {}, body: row.body ?? BUILDER,
  fixture: row.fixture ?? SHELL, fill: row.fill ?? [], mark: row.mark ?? [], screen: row.device ? viewportOf(row) : null, sync: row.device !== undefined });

/** Builds the page a row describes. */
async function lay(row: Row): Promise<Open> {
  const open = await pageFor(row.device ? 'device' : 'builder'), [width, height] = viewportOf(row);
  if (width !== open.viewport[0] || height !== open.viewport[1]) {
    await open.page.setViewportSize({ width, height });
    open.viewport = [width, height];
  }
  // The safe area is the device's and it persists on the page, so every page sets all four (zero unless the row says otherwise).
  await open.cdp.send('Emulation.setSafeAreaInsetsOverride', { insets: { top: 0, right: 0, bottom: 0, left: 0, ...row.insets } });
  const problem = await open.page.evaluate(s => {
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
    return '';
  }, setupOf(row));
  if (problem) throw new Error(problem);
  return open;
}

/** What the browser resolves for rows of the page that is laid out, or null for a row whose element is missing. */
const read = (open: Open, rows: readonly Row[]): Promise<Reading[]> => open.page.evaluate(asked => {
  const found = asked.map(({ target }) => target === ':root' ? document.documentElement : document.querySelector<HTMLElement>(target));
  document.body.getBoundingClientRect();   // flush the style and layout the setup and the forced state changed
  for (const animation of document.getAnimations()) { try { animation.finish(); } catch { /* an infinite animation cannot finish */ } }
  const got = asked.map(({ pseudo, props }, i) => {
    const el = found[i];
    if (!el) return null;
    const style = getComputedStyle(el, pseudo);
    return Object.fromEntries(props.map(prop => [prop, prop.startsWith('@') ? document.documentElement.getAttribute(prop.slice(1)) ?? '' : style.getPropertyValue(prop).trim()]));
  });
  return asked.map(({ references }, i) => {
    const el = found[i], own = got[i], resolved: Record<string, string> = {};
    if (!el || !own) return null;
    const original = el.getAttribute('style');
    for (const [prop, css] of references) {
      if (!CSS.supports(prop, css)) throw new Error('invalid CSS reference ' + prop + ':' + css);
      el.style.setProperty(prop, css, 'important');
      resolved[prop] = getComputedStyle(el).getPropertyValue(prop).trim();
      if (original === null) el.removeAttribute('style'); else el.setAttribute('style', original);
    }
    return { got: own, resolved };
  });
}, rows.map(row => ({ target: row.target, pseudo: row.pseudo ?? null, props: Object.keys(row.expect),
  references: Object.entries(row.expect).flatMap<[string, string]>(([prop, want]) => typeof want === 'object' && !(want instanceof RegExp) ? [[prop, want.css]] : []) })));

async function readForced(open: Open, row: Row): Promise<Reading> {
  if (!row.state) return (await read(open, [row]))[0] ?? null;
  const { root } = await open.cdp.send('DOM.getDocument', { depth: 0 });
  const { nodeId } = await open.cdp.send('DOM.querySelector', { nodeId: root.nodeId, selector: row.target });
  if (!nodeId) return null;
  await open.cdp.send('CSS.forcePseudoState', { nodeId, forcedPseudoClasses: [...row.state] });
  try { return (await read(open, [row]))[0] ?? null; } finally { await open.cdp.send('CSS.forcePseudoState', { nodeId, forcedPseudoClasses: [] }); }
}

function judge(row: Row, reading: Reading): void {
  assert.ok(reading, 'no element matches ' + row.target);
  const wrong: Record<string, string> = {}, wanted: Record<string, string> = {};
  for (const [prop, want] of Object.entries(row.expect)) {
    const value = reading.got[prop] ?? '', reference = typeof want === 'object' && !(want instanceof RegExp), expected = reference ? reading.resolved[prop] : want;
    if (expected instanceof RegExp ? expected.test(value) : value === expected) continue;
    wrong[prop] = value;
    wanted[prop] = reference ? want.css + ' (' + expected + ')' : String(want);
  }
  assert.deepEqual(wrong, wanted, row.desc + ' (' + row.target + (row.pseudo ?? '') + ')');
}

async function measure(row: Row): Promise<Record<string, string>> {
  const reading = await readForced(await lay(row), row);
  assert.ok(reading, 'no element matches ' + row.target);
  return reading.got;
}

// Rows about one page are read from one page. Building it for each row took most of the run.
const TABLE = [...ROWS, ...MATRIX_ROWS, ...HEADER_ROWS], samePage = new Map<string, Row[]>(), readings = new Map<Row, Reading>();
const pageKey = (row: Row): string => JSON.stringify([setupOf(row), viewportOf(row), row.insets]);
for (const row of TABLE) samePage.set(pageKey(row), [...samePage.get(pageKey(row)) ?? [], row]);
async function tableReading(row: Row): Promise<Reading> {
  if (!readings.has(row)) {
    const rows = samePage.get(pageKey(row)) ?? [], open = await lay(row), still = rows.filter(({ state }) => !state);
    (await read(open, still)).forEach((reading, i) => readings.set(still[i] as Row, reading));
    for (const forced of rows) if (forced.state) readings.set(forced, await readForced(open, forced));
  }
  return readings.get(row) ?? null;
}

for (const row of TABLE) {
  test(row.desc, async () => judge(row, await tableReading(row)));
}

test('the downloaded build sheet leaves scrolling room below the list only on screen', async () => {
  const { page } = await lay({ html: 'dev-pointer pkgsheet', body: BUILDER + ' deliv', desc: 'build sheet', target: '#delivBody', expect: {} });
  const padding = () => page.locator('#delivBody').evaluate(el => getComputedStyle(el).paddingBottom);
  assert.ok(parseFloat(await padding()) > 0);
  try {
    await page.emulateMedia({ media: 'print' });
    assert.equal(await padding(), '0px');
  } finally {
    await page.emulateMedia({ media: null });
  }
});

// THE NEUTRAL HUE (core/tokens.css THE HUE). Without a pack every name the pack restates is a grey, and each tint channel is still its role.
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

// THE SOLVER, TWICE. The device page runs the real module, and this test asks the pure solver the same question in node, the way core/island-frame.test.ts imports it.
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

// THE HEADER, MEASURED. The rows above pin the values. This pins what they cost on the screen.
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

// THE SCISSOR, MEASURED. The scene is drawn behind the island scrim's fade and nowhere behind its opaque part.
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

// THE SHARED 4:3 CROP STAYS CLEAR OF THE SCRIM with a pointer.
test('the clear frame of the shared 4:3 crop stops where the island scrim begins to fade, and is the whole scene on a touch screen', async () => {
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
    if (device.category !== 'desktop') {
      assert.equal(g.edge, null, name + ': the frame is the whole scene');
      continue;
    }
    assert.ok(g.edge, name + ': the frame gives up the fade');
    if (bottom) assert.deepEqual(g.edge, { side: 'bottom', at: g.i.t - g.c.t - g.fade }, name + ': the frame ends 40px above the bar, where its fade begins');
    else assert.deepEqual(g.edge, { side: 'right', at: g.i.l - g.c.l - g.fade }, name + ': the frame ends 40px short of the sidebar, where its fade begins');
    assert.ok(g.edge.at < (bottom ? g.c.h : g.c.w), name + ': the fade lies inside the canvas, so the frame gives it up');
  }
});

// A SCROLLBAR WIDER THAN THE PAGE PAD.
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

// THE SCROLLBAR NEVER COVERS THE ABOUT, by real input. Headless Chromium hides scrollbars by default and still reserves their gutter, so a hit test passes straight through one.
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

// THE JOURNEY, MEASURED. On every page it shows, at every device that shows it, its centre is the screen's centre.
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

// A COMBINED BUILD'S PART SECTION, RUN.
test('a part section is the markup the rows above pin, lays out its strip at once and keeps its state for one build only', async () => {
  await measure({ desc: 'part section', target: '#buildTiles', device: deviceNamed('laptop'), body: STAGES, expect: {} });
  const open = await pageFor('device');
  const cell = '<span class="build-choice-cell" data-axis="a"><b>Axis</b><span>Value</span></span>';
  const seen = await open.page.evaluate(async (html: string) => {
    const modulePath = '/core/primitives.js';
    const primitives = await import(modulePath) as typeof import('../core/primitives.ts');
    const host = document.querySelector<HTMLElement>('#buildTiles');
    if (!host) throw new Error('no stage grid');
    const collapse = primitives.partCollapse();
    let laid = '';
    const draw = (build: string): void => {
      host.replaceChildren();
      collapse.scope(build, 'Frame');
      primitives.partSectionEl(host, 'Frame', collapse, strip => {
        primitives.renderBuildChoiceStripRows(strip, [html], row => row);
        laid = strip.style.getPropertyValue('--strip-cols');
      });
    };
    const opened = () => [...host.querySelectorAll('.build-part-head')].map(head => head.getAttribute('aria-expanded') === 'true' && !(head.nextElementSibling as HTMLElement).hidden);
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
    const nextBuild = state();
    primitives.partSectionEl(host, 'Panel', collapse);
    const two = [opened()];
    for (const at of [1, 0, 0]) {
      host.querySelectorAll<HTMLButtonElement>('.build-part-head')[at]?.click();
      two.push(opened());
    }
    const bodies = [...host.querySelectorAll<HTMLElement>('.build-part-body')].map(body => body.appendChild(Object.assign(document.createElement('div'), { className: 'stagetile' })));
    bodies[1]?.classList.add('drawing');
    const shown = () => bodies[0] && getComputedStyle(bodies[0]).visibility;
    const cards = [];
    for (const at of [0, 1]) {
      host.querySelectorAll<HTMLButtonElement>('.build-part-head')[at]?.click();
      cards.push(shown());
    }
    return { first, closed, redrawn, reopened, nextBuild, two, cards };
  }, cell);
  assert.deepEqual(seen.cards, ['visible', 'hidden'], 'cards wait for the pictures of the open part, not for those of a closed one');
  assert.deepEqual(seen.two, [[true, false], [false, true], [true, false], [false, false]], 'opening one part closes the one that was open');
  assert.equal(seen.first.markup, PART_HEAD_AND_STRIP + '</div>', 'the fixture the rows above measure is the markup partSectionEl builds');
  assert.equal(seen.first.laid, '1', 'the strip is in the page when it is filled, so it is laid out at once, not on a later resize');
  assert.deepEqual(seen.first.state, { expanded: 'true', hidden: false, display: 'contents' }, 'a part starts open');
  assert.deepEqual(seen.closed, { expanded: 'false', hidden: true, display: 'none' }, 'its heading closes it');
  assert.deepEqual(seen.redrawn, { expanded: 'false', hidden: true, display: 'none' }, 'and it stays closed when the same build is drawn again');
  assert.deepEqual(seen.reopened, { expanded: 'true', hidden: false, display: 'contents' }, 'its heading opens it again');
  assert.deepEqual(seen.nextBuild, { expanded: 'true', hidden: false, display: 'contents' }, 'a part closed in one build is open in the next');
});

test('the build picture and QR code print side by side even at a width that stacks them on screen', async () => {
  const fixture = '<div class="pkgshare"><div class="pkgtop surface-card">'
    + '<div class="pkgproj"><h1 class="pkgproj-title">Frame, drive, covers and brackets</h1><div class="cover stagecover"></div></div>'
    + '<div class="pkgway"><div class="qrcard"><svg viewBox="0 0 41 41"></svg></div>'
    + '<a class="qrlink">https://example.test/' + 'a'.repeat(240) + '</a></div></div></div>';
  for (const width of [720, 560]) {
    const { page } = await lay({ html: 'dev-pointer pkgsheet', body: 'm-ui-root deliv', fixture,
      viewport: [width, 960], desc: 'printed cover', target: '.pkgtop', expect: {} });
    const layout = () => page.locator('.pkgtop').evaluate(card => {
      const box = (selector: string) => {
        const el = card.querySelector(selector);
        if (!el) throw new Error('Missing ' + selector);
        return el.getBoundingClientRect();
      };
      const picture = box('.pkgproj'), link = box('.pkgway'), qr = box('.qrcard');
      return { stacked: link.top >= picture.bottom, beside: link.left >= picture.right,
        fits: qr.left >= link.left && qr.right <= link.right && qr.width > 0 && qr.width === qr.height && card.scrollWidth === card.clientWidth };
    });
    assert.ok((await layout()).stacked);
    try {
      await page.emulateMedia({ media: 'print' });
      assert.deepEqual(await layout(), { stacked: false, beside: true, fits: true });
    } finally {
      await page.emulateMedia({ media: null });
    }
  }
});
