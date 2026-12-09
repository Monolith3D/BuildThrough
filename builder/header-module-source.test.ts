// THE PAGE HEADER IS ONE MODULE. This file is the gate that keeps it one.
//
// The same header primitives and header module are used everywhere, regardless of the surface, because
// the header is always there. The only difference is that on viewport surfaces it loses its background
// and can gain some buttons. Nothing else.
//
// The stylesheet used to answer that with an id list. Twenty-four rules named SOME of
// #pvTop / #cfgTop / #projTop / #buildTop / #delivTop / #guideTop, and each one was a standing claim
// that the surfaces it named were a set that could differ from the rest. The claim was wrong twice
// inside one hour, both times about the wordmark's x:
//   - the two island headers took a 5px left inset while the other builder pages sat at 16px, so the
//     brand jumped 11px as the reader crossed from the stage picker into a step;
//   - "fixing" that by naming 16px on the same pair made them disagree by 6px at every width where the
//     pages use 22.
// Both were the same mistake - a rule naming a subset and stating a number the page already owns - and
// a pin written about the pair could not see either, because the pair agreed with each other.
//
// So the line this file draws is not "do not repeat yourself". It is: A HEADER ID MAY BE NAMED ONLY TO
// SAY WHETHER THAT HEADER IS ON SCREEN. Which view owns which header is a real per-surface fact and
// display/visibility rules may keep saying it. Everything about the header's JOB - the grid, the
// height, the insets, the zones, the type - is one rule on `.builder-page-top`, and the only two
// permitted differences are declared as variants of it: `.floatbar` (transparent, over the 3D scene)
// and `:has(> .island-corner)` (carries the corner cluster). If a third difference is ever real, it
// becomes a third declared variant - never an id list.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { at } from '../core/checked.js';

const builder = readFileSync(new URL('../core/studio.css', import.meta.url), 'utf8');
const types = readFileSync(new URL('../core/types.css', import.meta.url), 'utf8');
const chrome = readFileSync(new URL('../core/chrome.css', import.meta.url), 'utf8');
const tokens = readFileSync(new URL('../core/tokens.css', import.meta.url), 'utf8');

const HEADER_IDS = ['#pvTop', '#cfgTop', '#buildTop', '#delivTop', '#guideTop'];
// The only properties a rule may set while naming a header id. Whether a surface is on screen is a real
// per-surface fact; how it is laid out is not.
const VISIBILITY_ONLY = new Set(['display', 'visibility']);

const stripComments = (css: string) => css.replace(/\/\*[\s\S]*?\*\//g, ' ');

/** Every innermost `selector{ declarations }` block, media queries included: the outer @media cannot
    match because its body still holds a brace, so the scan falls through to the rules inside it. */
function rules(css: string) {
  const out: { selector: string; body: string }[] = [];
  const re = /([^{}]+)\{([^{}]*)\}/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(stripComments(css)))) out.push({ selector: at(m, 1).trim(), body: at(m, 2).trim() });
  return out;
}

const properties = (body: string) => body.split(';')
  .map(d => at(d.split(':'), 0).trim().toLowerCase())
  .filter(Boolean);

test('a header id is named only for display or visibility', () => {
for (const [name, css] of [['core/studio.css', builder], ['core/types.css', types],
                           ['core/chrome.css', chrome], ['core/tokens.css', tokens]] as const) {
  for (const rule of rules(css)) {
    if (!HEADER_IDS.some(id => rule.selector.includes(id))) continue;
    const offending = properties(rule.body).filter(p => !VISIBILITY_ONLY.has(p));
    assert.equal(offending.length, 0,
      name + ' names a header id to set ' + offending.join(', ') + ' in `' + rule.selector
      + '` - a header id may be named only for display or visibility. Spacing, size, type and layout '
      + 'belong to the one .builder-page-top module, and a real difference is a declared variant '
      + '(.floatbar, or :has(> .island-corner)), never a list of the surfaces that happen to have it.');
  }
}
});

// The module itself, and its two variants. If these three go missing the loop above passes vacuously.
test('the module itself and its two variants', () => {
// The box's numbers (54 band, the 44px tray, 22 / 16 inset, 12 gap, no rule under it) are computed style now:
// builder/ui-primitives.computed.test.ts (THE HEADER). What is pinned here is that ONE rule on the class
// carries every one of them, with the y padding derived from the control and both insets read from tokens.
assert.match(builder, /\.builder-page-top\{ --builder-header-ctl:[^;]+; --builder-header-pad-x:var\(--builder-page-pad-x\); --builder-header-pad-end:var\(--builder-header-pad-x\); --builder-header-pad-y:calc\(\([^;]*var\(--builder-header-ctl\)\) \/ 2\); height:[^;]+; min-height:[^;]+; box-sizing:border-box; padding:var\(--builder-header-pad-y\) calc\(var\(--builder-header-pad-end\) \+ env\(safe-area-inset-right, 0px\)\) var\(--builder-header-pad-y\) calc\(var\(--builder-header-pad-x\) \+ env\(safe-area-inset-left, 0px\)\); grid-template-columns:minmax\(max-content,1fr\) auto minmax\(max-content,1fr\); align-items:center; gap:[^;]+; border-bottom:[^;]+; \}/,
  'the header box - grid, height, insets, gap - is one rule on the class every Builder header wears, and a page header takes the page pad');
// THE CONTENT BOX HOLDS THE TALLEST CONTROL, or the grid row grows past the 54px band and everything
// centred in it drops by half the overflow. Measured before the y padding was derived: a 32px cluster
// in a 25px box put the wordmark at 22.67 on a step against 19.17 on the stage picker of the same
// 1100x560 window; on touch a 44px button in a 43px box made the same jump 0.5px. The tallest control is
// the cluster tray, and it is one size on every device, so the control is the tray's own sum and touch
// has nothing to re-point.
assert.match(builder, /\.builder-page-top\{ --builder-header-ctl:calc\(var\(--ctl-icon\) \+ 2 \* var\(--tray-pad\) \+ 2px\);/,
  'the control the band is derived from is the cluster tray: a pill, the tray padding on both sides and its hairline');
assert.doesNotMatch(builder, /\.dev-touch \.builder-page-top\{[^}]*--builder-header-ctl/,
  'touch does not re-point the control: one control size on every device');
assert.doesNotMatch(builder, /\.dev-touch \.builder-page-top\{[^}]*padding/,
  'no hand-written touch padding: 5px each side left the 44px button a pixel short of its own box');
// One padding declaration for the whole module. Both regressions were a second one, stating a number
// the first already owned, so a rule that wants a different inset re-points the token instead.
{
  const headerRules = rules(builder).filter(r => /\.builder-page-top(?:[.:[][^\s>+~]*)*\s*$/.test(r.selector));
  assert.ok(headerRules.length >= 4, 'the header element itself is styled by several rules');
  for (const rule of headerRules) {
    for (const decl of rule.body.split(';')) {
      const parts = decl.split(':');
      const prop = at(parts, 0), value = parts[1] ?? '';
      if (!/^\s*padding(-top|-bottom)?\s*$/.test(prop)) continue;   // padding-right is the cluster variant's, and it is a single side
      assert.match(value, /var\(--builder-header-pad-y\)/,
        'a header rule restates its y padding as a literal in `' + rule.selector + '` - it is (54px'
        + ' - the control) / 2 and the module already states it, so re-point --builder-header-ctl instead');
    }
  }
}
assert.match(builder, /\.builder-page-top\.floatbar\{[^}]*background:[^;]+;[^}]*border-bottom-color:[^;]+;/,
  'VARIANT 1, transparent: it states its own fill and its own rule when it floats over the 3D scene');   // that both are transparent: builder/ui-primitives.computed.test.ts
assert.match(builder, /\.floatbar\{[^}]*pointer-events:none;/,
  'the transparent variant passes clicks through to the scene');
assert.match(builder, /\.floatbar \.ttl, \.floatbar \.acts\{ pointer-events:auto; \}/,
  'and its interactive children take their own clicks back, with the variant rather than somewhere else');
assert.match(builder, /html\[data-corner-slot="header"\] \.builder-page-top > \.island-corner\{ grid-column:3; justify-self:end; margin-block:[^;]+; pointer-events:auto; \}/,
  'VARIANT 2, carries the cluster: it lands in the third zone and takes its own clicks back');
assert.doesNotMatch(builder, /\.builder-page-top(?:\.floatbar)?:has\(> \.island-corner\)\{[^}]*padding/,
  'the cluster changes no inset: the tray ends on the same right inset whether or not the header carries it');
assert.match(builder, /\.builder-page-top\.floatbar\{ --builder-header-pad-end:calc\(var\(--island-dock-inset\) \+ var\(--island-pad\)\); \}/,
  'VARIANT 1 states its own right inset, the content edge of the island below it, so a cluster in it ends where the rows of the island end');   // 18 beside a touch sidebar, 16 over a touch bottom bar, 34 and 32 on a pointer: builder/ui-primitives.computed.test.ts
});

// The left inset is the page's, and no header rule may name one. Both regressions were a number written
// here that the page already owned, so the gate is on the number, not on the surfaces.
test('the left inset is the page\'s', () => {
for (const rule of rules(builder)) {
  if (!/\.builder-page-top/.test(rule.selector)) continue;
  if (/:has\(> \.island-corner\)|\.floatbar/.test(rule.selector)) continue;   // the variants may state their own side
  const decls = rule.body.split(';').map(d => d.trim()).filter(Boolean);
  for (const decl of decls) {
    const prop = at(decl.split(':'), 0);
    assert.ok(!/^padding-left$/i.test(prop.trim()),
      'a header rule states a left inset in `' + rule.selector + '` - the page owns the x inset (22px, '
      + '16px under its own width rule) and every builder page must start its wordmark at the same x');
  }
}
});
