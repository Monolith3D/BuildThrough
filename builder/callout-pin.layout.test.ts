import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
import { chromium } from 'playwright';
import { builderShellHTML } from './shell.js';

const root = new URL('../', import.meta.url);
const sheets = ['assets/monolith-ui-contracts.css', 'assets/monolith-ui-primitives.css', 'core/tokens.css',
  'core/types.css', 'core/showroom.css', 'core/chrome.css', 'core/studio.css', 'core/edge-fade.css'];
// Run the actual landing-reveal functions without booting the WebGL application.
const source = ts.createSourceFile('app-island.ts', readFileSync(new URL('./app-island.ts', import.meta.url), 'utf8'), ts.ScriptTarget.Latest, true);
const names = new Set(['islandBodyEl', 'islandRevealTop', 'islandScrollTo', 'revealIslandSpan', 'revealTrackerRows']);
const functions = source.statements.filter(node => ts.isFunctionDeclaration(node) && node.name && names.has(node.name.text));
assert.equal(functions.length, names.size);
const reveal = ts.transpileModule(functions.map(node => node.getText(source).replace(/^export /, '')).join('\n'),
  { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None } }).outputText;

test('title, long description and active callouts stay visible while installed parts follow beat landings', async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1600, height: 1000 } });
    await page.setContent('<!doctype html><html class="dev-pointer" data-island-placement="sidebar" data-device="desktop"><head>'
      + sheets.map(file => '<style>' + readFileSync(new URL(file, root), 'utf8') + '</style>').join('')
      + '</head><body class="m-ui-root preview">' + builderShellHTML() + '</body></html>');
    await page.evaluate(() => {
      const element = (id: string) => {
        const found = document.getElementById(id);
        if (!found) throw new Error(`Missing fixture element ${id}`);
        return found;
      };
      const panel = element('pvIsland');
      panel.style.cssText = 'display:flex;position:fixed;top:80px;right:16px;left:auto;bottom:auto;width:380px;height:800px;max-height:800px';
      element('pvTitle').textContent = 'Install the next assembly';
      const description = element('pvDesc');
      description.classList.add('on');
      description.textContent = 'Hold the left door open at 90 degrees. Lower it onto the two PTFE pins at hinges C and D, then swing it closed.\n\n'
        + 'Keep supporting the door while aligning both hinges. Check that both pins are seated before releasing the door. '
        + 'Move slowly through the full turn and check clearance around the frame, seals and door handle before continuing.';
      const active = element('pvInstalls');
      active.classList.add('on');
      active.innerHTML = ['Assembly', 'Fasteners'].map((name, index) => '<div class="pvInstalls-row" data-unit="' + index
        + '"><span class="pvInstalls-dot"></span><span class="pvtrack-n">1x</span><span class="pvtrack-nm pvPart">' + name + '</span></div>').join('');
      element('pvTracker').classList.add('on');
      element('pvTrackList').innerHTML = Array.from({ length: 80 }, (_, index) =>
        '<li class="pvtrack-row" data-part="Part ' + index + '"><span class="pvtrack-n">1x</span><span class="pvtrack-nm">Installed part ' + index + '</span></li>').join('');
    });
    await page.addScriptTag({ content: 'var islandScrollToken=0; const $=id=>document.getElementById(id); const trackerListEl=()=>$("pvTrackList");\n' + reveal });
    const boxes = () => page.evaluate(() => {
      const island = document.getElementById('pvIsland');
      if (!island) throw new Error('Missing fixture island');
      const panel = island.getBoundingClientRect();
      return [...document.querySelectorAll('#pvTitle, #pvDesc, #pvInstalls .pvInstalls-row')].map(el => {
        const box = el.getBoundingClientRect();
        return { top: box.top, bottom: box.bottom, visible: box.height > 0 && box.top >= panel.top && box.bottom <= panel.bottom };
      });
    });
    const before = await boxes();
    assert.equal(before.length, 4, 'the title, full description and both active rows are measured');
    assert(before.every(box => box.visible), 'the title, long description and every active row start inside the panel');
    for (const duration of [0, 200]) {
      // A later beat lands on a distant installed row, as both instant and animated playback do.
      await page.evaluate(duration => {
        document.querySelectorAll('#pvInstalls .pvInstalls-row').forEach((row, index) => row.classList.toggle('named', index === 1));
        (window as unknown as { revealTrackerRows(names: string[], duration: number): void }).revealTrackerRows(['Part 79'], duration);
      }, duration);
      // The landing has ended when the list has scrolled and stays where it is from one look to the next. A fixed
      // sleep of the beat's length ran out before the scroll on a busy machine.
      await page.waitForFunction(() => {
        const body = document.getElementById('pvBody'), seen = body?.dataset['seenScroll'];
        if (body) body.dataset['seenScroll'] = String(body.scrollTop);
        return body !== null && body.scrollTop > 0 && seen === String(body.scrollTop);
      }, undefined, { polling: 100 });
      assert(await page.locator('#pvBody').evaluate(el => el.scrollTop > 0), 'the long installed list actually scrolls');
      assert.deepEqual(await boxes(), before, 'a beat landing cannot move or clip the title, full description or active callouts');
      await page.locator('#pvBody').evaluate(el => { el.scrollTop = 0; delete (el as HTMLElement).dataset['seenScroll']; });
    }
    await page.locator('#pvBody').evaluate(el => { el.scrollTop = el.scrollHeight; });
    assert.deepEqual(await boxes(), before, 'manual installed-list scrolling also leaves the full instruction and active rows visible');
  } finally {
    await browser.close();
  }
});
