// The installed list's arrival tint in a real browser, with the shipped stylesheets: a landed row is marked by
// a colour fading out, and that marker survives the operating system's reduced-motion preference, which cuts
// every other animation to nothing.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { chromium } from 'playwright';
import { builderShellHTML } from './shell.js';

const root = new URL('../', import.meta.url);
const sheets = ['assets/monolith-ui-contracts.css', 'assets/monolith-ui-primitives.css', 'core/tokens.css',
  'core/types.css', 'core/showroom.css', 'core/chrome.css', 'core/studio.css', 'core/edge-fade.css'];
const page = '<!doctype html><html class="dev-pointer" data-island-placement="sidebar" data-device="desktop"><head>'
  + sheets.map(file => '<style>' + readFileSync(new URL(file, root), 'utf8') + '</style>').join('')
  + '</head><body class="m-ui-root preview">' + builderShellHTML() + '</body></html>';

for (const reducedMotion of ['no-preference', 'reduce'] as const) {
  test('a landed row is marked by a fading tint (' + reducedMotion + ')', async () => {
    const browser = await chromium.launch({ headless: true });
    try {
      const tab = await browser.newPage({ viewport: { width: 1600, height: 1000 }, reducedMotion });
      await tab.setContent(page);
      const seen = await tab.evaluate(() => {
        const list = document.getElementById('pvTrackList');
        const host = document.getElementById('pvTracker');
        if (!list || !host) throw new Error('the shell has no installed list');
        host.classList.add('on');
        list.innerHTML = '<li class="pvtrack-row pvtrack-landed" data-part="a"><span class="pvtrack-n">1x</span><span class="pvtrack-nm">M3x8 screw</span></li>';
        const row = list.querySelector('li');
        if (!row) throw new Error('no row');
        const animation = row.getAnimations()[0];
        if (animation) { animation.pause(); animation.currentTime = 100; }   // 100ms into the fade
        const style = getComputedStyle(row);
        return { name: style.animationName, duration: style.animationDuration, background: style.backgroundColor, shadow: style.boxShadow };
      });
      assert.equal(seen.name, 'pvtrack-landed');
      assert.equal(seen.duration, '1.6s', 'the fade keeps its length' + (reducedMotion === 'reduce' ? ', even under reduced motion: it is a colour, not motion' : ''));
      const alpha = Number(/rgba\([^)]*,\s*([\d.]+)\)/.exec(seen.background)?.[1] ?? 0);
      assert.ok(alpha > 0.1, 'early in the fade the row is visibly tinted: ' + seen.background);
      assert.match(seen.shadow, /0px 0px 0px 4px/, 'and the tint reaches 4px past the row without moving it');
    } finally {
      await browser.close();
    }
  });
}
