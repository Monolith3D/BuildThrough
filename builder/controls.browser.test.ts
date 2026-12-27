// The controls and the island in a real browser, with the shipped stylesheets and modules.
import assert from 'node:assert/strict';
import path from 'node:path';
import { test } from 'node:test';
import type { Browser, Page } from 'playwright';
import { must } from '../core/checked.ts';
import { browserTests, moduleDocument, styledDocument } from '../tests/browser_page.support.ts';
import { builderShellHTML } from './shell.js';

const SIZE_FIELD = moduleDocument('config', '<div class="cfg-selector" id="cfgSel"></div><button id="done">Done</button>', `
  const { setMatrix } = await import('core/state-matrix.js');
  const { CONFIGURATION_STATE, setConfiguration } = await import('core/state-configuration.js');
  const ui = await import('core/config-ui.js');
  setMatrix('MAT', { version: 1, axes: [], sections: [], rows: [],
    dimensions: [{ id: 'bx', label: 'Build X', unit: 'mm', min: 150, max: 500, step: 1, default: 250 }] });
  setConfiguration('treeCfg', {});
  setConfiguration('cfgSize', { bx: 325 });
  const render = () => ui.buildConfigPanel({ target: 'cfgSel', rerender: render, preview: () => {}, syncUrl: () => {} });
  render();
  window.size = () => CONFIGURATION_STATE.cfgSize.bx;
  window.holdForUnreadSize = ui.holdForUnreadSize;
  document.body.dataset.ready = '1';`);
const at = browserTests(() => ({ '/size': SIZE_FIELD, '/builder.html': moduleDocument('', '') }));

async function pageWith(run: (page: Page) => Promise<void>, options: Parameters<Browser['newPage']>[0] = {}): Promise<void> {
  const page = await at.browser.newPage(options), errors: string[] = [];
  page.setDefaultTimeout(10_000);
  page.on('pageerror', error => { errors.push(String(error)); });
  try { await run(page); } finally { await page.close(); }
  assert.deepEqual(errors, [], 'no browser errors');
}

// Typing a size into Configure, the way a person does: select the number, type, then Tab, Enter or a click on Done.
const field = (page: Page) => page.locator('#cfgSel .stepin');
const note = (page: Page) => page.locator('#cfgSel .csnote');
const size = (page: Page) => page.evaluate(() => (window as unknown as { size: () => number }).size());
const sizeField = (run: (page: Page) => Promise<void>) => pageWith(async page => {
  await page.goto(at.base + '/size');
  await page.locator('body[data-ready="1"]').waitFor({ state: 'attached' });
  await run(page);
});
async function type(page: Page, text: string, leave: 'Tab' | 'Enter' | 'Done' = 'Tab'): Promise<unknown[]> {
  await field(page).click();
  await field(page).press('ControlOrMeta+A');
  if (text) await page.keyboard.type(text); else await page.keyboard.press('Backspace');
  if (leave === 'Done') await page.locator('#done').click();
  else await page.keyboard.press(leave);
  return state(page);
}
/** The size in effect, what the field shows, and the note under it. */
const state = async (page: Page) => [await size(page), await field(page).inputValue(), await note(page).isVisible() ? await note(page).innerText() : ''];

test('a size typed with its unit or a decimal comma is the size that was meant, and an empty field keeps the one in effect', () => sizeField(async page => {
  assert.deepEqual(await type(page, '', 'Done'), [325, '325', '']);
  assert.deepEqual(await type(page, '300 mm', 'Done'), [300, '300', '']);
  assert.deepEqual(await type(page, '301mm'), [301, '301', '']);
  assert.deepEqual(await type(page, '275,5', 'Enter'), [276, '276', ''], 'rounds like 275.5');
}));

test('a size that cannot be read is refused with a plain message, the size in effect stays, and Done waits once', () => sizeField(async page => {
  const hold = () => page.evaluate(() => (window as unknown as { holdForUnreadSize: () => boolean }).holdForUnreadSize());
  const refused = [325, '325', 'Type a number of mm, for example 325.'];
  assert.deepEqual(await type(page, '30 cm', 'Done'), refused);
  assert.equal(await hold(), true, 'Done waits so the message is seen');
  assert.equal(await page.evaluate(() => document.activeElement?.classList.contains('stepin')), true, 'and points at the field');
  assert.deepEqual(await state(page), refused, 'the message stays');
  assert.equal(await hold(), false, 'a second Done goes on with the size in effect');
  assert.deepEqual(await type(page, '310', 'Enter'), [310, '310', '']);
  assert.equal(await hold(), false);
}));

test('a size outside the range is brought inside it and says so', () => sizeField(async page => {
  assert.deepEqual(await type(page, '900'), [500, '500', 'Build X goes from 150 to 500 mm.']);
  await page.locator('#cfgSel .stepdn').click();
  assert.deepEqual(await state(page), [499, '499', ''], 'the note leaves with the next change');
}));

// The row of tabs: what fits, the arrows and the fade, one press or tap, the wheel and the keyboard.
const asset = (name: string) => path.resolve(import.meta.dirname, '../assets', name);
const TAB_NAMES = ['Frame', 'Long project name', 'Another long project', 'Panels', 'Belt tensioner', 'Doors'];
const frames = (page: Page) => page.evaluate(() => new Promise<void>(done => { requestAnimationFrame(() => { requestAnimationFrame(() => { done(); }); }); }));
const tabPage = (width: number, run: (page: Page) => Promise<void>, options: Parameters<Browser['newPage']>[0] = {}, tabNames = TAB_NAMES) => pageWith(async page => {
  for (const sheet of ['monolith-ui-contracts.css', 'monolith-ui-primitives.css']) await page.addStyleTag({ path: asset(sheet) });
  await page.addScriptTag({ path: asset('monolith-ui-primitives.js') });
  await page.evaluate(([names, rowWidth]) => {
    const tabs = names.map((name, index) => `<button type="button" class="m-ui-tab" role="tab" aria-controls="panel" aria-selected="${String(!index)}">${name}</button>`).join('');
    document.body.innerHTML = `<div style="width:${String(rowWidth)}px"><div class="m-ui-tabs" role="tablist" data-m-ui-tabs data-m-ui-row>${tabs}</div></div><div id="panel">Panel</div>`;
    const { MonolithUI } = window as unknown as { MonolithUI: { enhance: (root: ParentNode) => void } };
    MonolithUI.enhance(document);
    MonolithUI.enhance(document);
  }, [tabNames, width] as const);
  await frames(page);
  await run(page);
}, { viewport: { width: 800, height: 600 }, ...options });

const tabState = async (page: Page) => must(await page.evaluate(() => {
  const row = document.querySelector<HTMLElement>('.m-ui-tabs'), tab = row?.querySelector('[aria-selected="true"]');
  if (!row || !tab) return null;
  return {
    chosen: row.querySelectorAll('[aria-selected="true"]').length === 1 ? tab.textContent : 'not one tab',
    stops: [...row.children].filter(item => item instanceof HTMLElement && item.tabIndex === 0).map(item => item.textContent).join(),
    more: row.dataset.mUiMore ?? '', left: row.scrollLeft,
    arrows: [...document.querySelectorAll<HTMLElement>('.m-ui-tabrow__arrow')].filter(arrow => arrow.offsetWidth).map(arrow => arrow.dataset.direction).join(),
    panel: document.getElementById('panel')?.hidden === false,
  };
}), 'the tab row');
const wholeInView = (page: Page, name: string) => page.waitForFunction(wanted => {
  const row = document.querySelector('.m-ui-tabs')?.getBoundingClientRect(), tab = document.querySelector('.m-ui-tab[aria-selected="true"]');
  const box = tab?.getBoundingClientRect();
  return row && box && tab?.textContent === wanted && box.left >= row.left && box.right <= row.right;
}, name);

test('tabs that fit stand still, and a longer row gets a fade and an arrow where there is more', async () => {
  await tabPage(780, async wide => {
    const fits = await tabState(wide);
    assert.deepEqual([fits.more, fits.arrows, fits.panel], ['', '', true]);
  });
  await tabPage(340, async narrow => {
    const first = await tabState(narrow);
    assert.deepEqual([first.more, first.arrows, first.chosen], ['end', 'forward', 'Frame']);
    await narrow.locator('[data-direction="forward"]').click();
    await narrow.waitForFunction(() => document.querySelector<HTMLElement>('.m-ui-tabs')?.dataset.mUiMore === 'both');
    assert.equal((await tabState(narrow)).arrows, 'back,forward');
    assert.equal((await tabState(narrow)).chosen, 'Frame', 'turning the row chooses nothing');
    await narrow.locator('.m-ui-tabs').hover();
    await narrow.mouse.wheel(0, 2000);
    await narrow.waitForFunction(() => document.querySelector<HTMLElement>('.m-ui-tabs')?.dataset.mUiMore === 'start');
  });
});

test('one slow press on a tab cut off at the edge chooses it and brings it whole into view', () => tabPage(300, async page => {
  const box = await page.locator('.m-ui-tab').nth(2).boundingBox(), row = await page.locator('.m-ui-tabs').boundingBox();
  assert(box && row && box.x + box.width > row.x + row.width, 'the third tab starts cut off');
  await page.mouse.move(box.x + 8, box.y + 18);
  await page.mouse.down();
  await frames(page);
  assert.equal((await tabState(page)).left, 0, 'the row stays still under a held press');
  await page.mouse.up();
  await wholeInView(page, 'Another long project');
  assert.equal((await tabState(page)).panel, true);
}));

test('the arrows get past a tab wider than the row, both ways', () => tabPage(300, async page => {
  for (const [direction, end] of [['forward', 'start'], ['back', 'end']] as const) {
    const places = [(await tabState(page)).left];
    while ((await tabState(page)).more !== end) {
      await page.locator(`[data-direction="${direction}"]`).click();
      await frames(page);
      const { left } = await tabState(page), before = must(places.at(-1), 'the last place');
      assert(direction === 'forward' ? left > before : left < before, `${direction} moved from ${String(before)} to ${String(left)}`);
      places.push(left);
    }
    assert(places.length > 3, 'the wide name is shown in steps, not jumped over');
  }
}, { reducedMotion: 'reduce' }, ['Frame', 'A project name that is a good deal longer than the whole row of tabs is wide', 'Doors', 'Panels']));

test('the keyboard walks the tabs from one stop, and the row follows', () => tabPage(300, async page => {
  await page.locator('.m-ui-tab').first().focus();
  for (const [key, name] of [['End', 'Doors'], ['ArrowRight', 'Frame'], ['ArrowLeft', 'Doors'], ['Home', 'Frame']] as const) {
    await page.keyboard.press(key);
    await wholeInView(page, name);
    assert.equal((await tabState(page)).stops, name, key);
  }
}));

test('a finger gets no arrows, and one tap chooses', () => tabPage(300, async page => {
  assert.deepEqual([(await tabState(page)).more, (await tabState(page)).arrows], ['end', '']);
  await page.locator('.m-ui-tab').nth(1).tap();
  assert.equal((await tabState(page)).chosen, 'Long project name');
}, { hasTouch: true, isMobile: true }));

test('the shown link, the QR code and Copy link name the address the dialog opened with', () => pageWith(async page => {
  await page.goto(at.base + '/builder.html#project/CODE/front-idlers/1');
  const shown = await page.evaluate(async () => {
    const chromePath = 'core/chrome.js';
    const chrome = await import(chromePath) as typeof import('../core/chrome.js');
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: (text: string) => { document.body.dataset.copied = text; return Promise.resolve(); } } });
    const shell = chrome.shareDialog({ url: () => location.href });
    const link = (shell.q('.qrlink')?.textContent ?? '').replace(/\s/g, ''), expected = document.createElement('div');
    expected.innerHTML = await chrome.genQrSvg(link);
    document.body.dataset.expected = expected.innerHTML;
    history.replaceState(null, '', '#project/CODE/front-idlers/12');
    (shell.q('.dqr') as HTMLButtonElement).click();
    (shell.q('.dcopy') as HTMLButtonElement).click();
    return link;
  });
  await page.locator('.qrcard svg').waitFor();
  await page.locator('body[data-copied]').waitFor();
  const result = await page.evaluate(() => ({ drawn: document.querySelector('.qrcard')?.innerHTML, expected: document.body.dataset.expected, copied: document.body.dataset.copied }));
  assert.match(shown, /front-idlers\/1$/);
  assert.equal(result.drawn, result.expected, 'the QR code encodes the shown link');
  assert.equal(result.copied, shown, 'Copy link copies the shown link');
}));

const island = (body: string, html: string) => styledDocument('class="dev-pointer" data-device="desktop" ' + html, body, builderShellHTML());
const box = (p: Page, selector: string) => p.locator(selector).first().evaluate(el => { const r = el.getBoundingClientRect(); return { left: r.left, right: r.right, width: r.width }; });

test('on a narrow window the assembly toolbar stays clear of the Builder name', async () => {
  for (const width of [320, 360, 390, 430, 1024]) await pageWith(async p => {
    await p.setContent(island('preview', 'data-corner-slot="header"'));
    await p.evaluate(() => {
      const top = document.getElementById('pvTop'), corner = document.getElementById('pvCorner'), title = top?.querySelector('.ttl');
      if (!top || !corner || !title) throw new Error('no assembly header');
      top.appendChild(corner);
      title.innerHTML = '<span class="lockup" style="display:inline-block;flex:0 0 auto;width:169px;height:12px"></span>';
    });
    const name = await box(p, '#pvTop .ttl'), corner = await box(p, '#pvCorner');
    assert.ok(corner.left >= name.right, `${width} px: the toolbar starts at ${corner.left} px, the name ends at ${name.right} px`);
    if (width >= 360) assert.ok(name.width >= 169, `${width} px: the whole name shows, ${name.width} px`);
    assert.ok(corner.right <= width, `${width} px: the toolbar ends inside the window at ${corner.right} px`);
  }, { viewport: { width, height: 720 } });
});

test('the Download card wraps the note beside NOTICE.txt instead of cutting it off', async () => {
  for (const width of [320, 360, 390, 1024]) await pageWith(async p => {
    await p.setContent(island('deliv', 'data-corner-slot="header"'));
    await p.evaluate(() => {
      const list = document.getElementById('pkgList');
      if (!list) throw new Error('no package list');
      list.innerHTML = '<div class="pkgrow">NOTICE.txt<span>where the files come from, and their licences</span></div>';
      list.style.maxWidth = '280px';
    });
    const list = await box(p, '#pkgList'), note = await box(p, '#pkgList .pkgrow span');
    assert.ok(note.right <= list.right + 0.5, `${width} px: the note ends at ${note.right} px, the card at ${list.right} px`);
  }, { viewport: { width, height: 720 } });
});

for (const reducedMotion of ['no-preference', 'reduce'] as const) test('a row that has just landed is marked by a fading tint (' + reducedMotion + ')', () => pageWith(async page => {
  await page.setContent(island('preview', 'data-island-placement="sidebar"'));
  const seen = await page.evaluate(() => {
    const list = document.getElementById('pvTrackList') as HTMLElement;
    document.getElementById('pvTracker')?.classList.add('on');
    list.innerHTML = '<li class="pvtrack-row pvtrack-landed" data-part="a"><span class="pvtrack-n">1x</span><span class="pvtrack-nm">M3x8 screw</span></li>';
    const row = list.firstElementChild as HTMLElement, animation = row.getAnimations()[0];
    if (animation) { animation.pause(); animation.currentTime = 100; }
    const { animationName: name, animationDuration: lasts, backgroundColor: tint, boxShadow: reach } = getComputedStyle(row);
    return { name, lasts, tint, reach };
  });
  assert.deepEqual([seen.name, seen.lasts], ['pvtrack-landed', '1.6s'], 'it is a colour and not a motion, so reduced motion does not cut it');
  assert.ok(Number(/rgba\([^)]*,\s*([\d.]+)\)/.exec(seen.tint)?.[1] ?? 0) > 0.1, 'early in the fade the tint is seen: ' + seen.tint);
  assert.match(seen.reach, /0px 0px 0px 4px/, 'and it reaches 4px past the row without moving it');
}, { viewport: { width: 1600, height: 1000 }, reducedMotion }));

// The real module of the page, without the rest of the Builder.
const islandPage = (placement: string, tile: number | 'card', run: (page: Page) => Promise<void>, options: Parameters<Browser['newPage']>[0]) => pageWith(async page => {
  const card = tile === 'card' ? `tileEl({ cls: "stagetile ready", coverCls: "stagecover", coverInner: '<span class="stage-thumb"></span><span class="bar"></span>', ix: "2", name: "Panel", chip: "4 steps", facts: "9 parts", pv: "Play" })` : `Object.assign(document.createElement("div"), { style: "height:${String(tile)}px" })`;
  const rest = { app: `import { tileEl } from "../core/primitives.js"; export const $ = id => document.getElementById(id), readerSurfaces = { nextStageTile: () => ({ tile: ${card}, name: "Panel" }) };`, 'app-tracker': 'export const trackerListEl = () => document.getElementById("pvTrackList");', 'app-playback': 'export const manualJobsActive = () => false;' };
  for (const [name, body] of Object.entries(rest)) await page.route(`**/builder/${name}.js`, route => route.fulfill({ contentType: 'text/javascript', body }));
  await page.goto(at.base + '/builder.html');
  await page.setContent(island('preview', `data-island-placement="${placement}"`));
  await run(page);
}, options);

test('title, long description and active callouts stay in view while the list under them follows what lands', () => islandPage('sidebar', 380, async page => {
  await page.evaluate(() => {
    const fill = (id: string, html: string) => { const el = document.getElementById(id) as HTMLElement; el.classList.add('on'); el.innerHTML = html; }, row = (name: string, cls: string) => `<li class="${cls}" data-part="${name}"><span class="pvtrack-n">1x</span><span class="pvtrack-nm pvPart">${name}</span></li>`;
    (document.getElementById('pvIsland') as HTMLElement).style.cssText = 'display:flex;position:fixed;top:80px;right:16px;left:auto;bottom:auto;width:380px;height:800px;max-height:800px';
    fill('pvTitle', 'Install the next assembly');
    fill('pvDesc', 'Hold the door open and lower it onto the two pins, then swing it closed and check the clearance. '.repeat(5));
    fill('pvInstalls', row('Assembly', 'pvInstalls-row') + row('Fasteners', 'pvInstalls-row'));
    fill('pvTrackList', Array.from({ length: 80 }, (_, index) => row('Part ' + index, 'pvtrack-row')).join(''));
    document.getElementById('pvTracker')?.classList.add('on');
  });
  await page.evaluate(async url => { Object.assign(window, await import(url)); }, at.base + '/' + 'builder/app-island.js');
  const boxes = () => page.evaluate(() => {
    const panel = (document.getElementById('pvIsland') as HTMLElement).getBoundingClientRect();
    return [...document.querySelectorAll('#pvTitle, #pvDesc, #pvInstalls .pvInstalls-row')].map(el => el.getBoundingClientRect()).map(({ top, bottom }) => ({ top, bottom, visible: bottom > top && top >= panel.top && bottom <= panel.bottom }));
  });
  const before = await boxes();
  assert.deepEqual(before.map(({ visible }) => visible), [true, true, true, true]);
  for (const duration of [0, 200]) {
    await page.evaluate(ms => { (window as unknown as { revealTrackerRows(names: string[], duration: number): void }).revealTrackerRows(['Part 79'], ms); }, duration);
    // It has landed when the list has scrolled and is at the same place at the next look.
    await page.waitForFunction(() => {
      const { dataset, scrollTop } = document.getElementById('pvBody') as HTMLElement, seen = dataset['seen'];
      dataset['seen'] = String(scrollTop);
      return scrollTop > 0 && seen === String(scrollTop);
    }, undefined, { polling: 100 });
    assert.deepEqual(await boxes(), before, 'nothing above the list moves or is cut off');
    await page.locator('#pvBody').evaluate(el => { el.scrollTop = 0; });
  }
}, { viewport: { width: 1600, height: 1000 } }));

test('a step with more parts or text than the island has room for scrolls as one: the buttons stay, everything can be reached, and what fits keeps its place', () => islandPage('bottombar', 106, async page => {
  const seen = await page.evaluate(async base => {
    const load = (name: string) => import(base + '/' + name) as Promise<Record<string, (...args: unknown[]) => void>>, [panel, surfaces, guide, cursor] = [await load('builder/app-island.js'), await load('core/state-surfaces.js'), await load('core/state-guide.js'), await load('core/state-cursor.js')];
    const el = (id: string) => document.getElementById(id) as HTMLElement, all = (selector: string) => [...document.querySelectorAll<HTMLElement>(selector)], box = (of: Element) => of.getBoundingClientRect(), shown: string[] = [];
    const settled = async () => { for (let i = 0; i < 3; i++) { await new Promise(requestAnimationFrame); document.getAnimations().forEach(own => { own.finish(); }); } };
    const rows = (count: number, cls: string) => Array.from({ length: count }, (_, i) => `<div class="${cls}">${cls === 'pvInstalls-row' ? '<span class="pvInstalls-dot"></span>' : ''}<span class="pvtrack-n">1x</span><span class="pvtrack-nm pvPart">Part ${String(i)}</span></div>`).join('');
    const fill = (id: string, html: string) => { el(id).innerHTML = html; el(id === 'pvTrackList' ? 'pvTracker' : id).classList.toggle('on', !!html); }, foot = document.querySelector('.island-foot') as Element, room = () => [box(el('pvHead')).bottom, box(foot).top] as const;
    const step = async (t: number, more: boolean) => { cursor.setCursor?.('t', t); panel.syncTransportEnd?.(); panel.setPlayMore?.(more, false); await settled(); };
    surfaces.setSurfaces?.('builderPreview', true);
    guide.setGuide?.('OPEN', { pages: [{ stage: 'Frame', moving: ['a'] }, { stage: 'Panel', moving: ['b'] }] });
    cursor.setCursor?.('cur', 0);
    fill('pvTitle', 'Fit the screws, spacers and mounts');
    for (const [height, parts, lines, listed] of [340, 422, 700].flatMap(height => [1, 5, 12].flatMap(parts => [0, 8].flatMap(lines => [0, 2, 30].map(listed => [height, parts, lines, listed] as const))))) {
      const says = (what: string) => { shown.push(`${String(parts)} parts, ${String(lines)} lines and ${String(listed)} installed in ${String(height)}: ${what}`); }, within = (target: Element) => { const [from, to] = room(), { top, bottom } = box(target); return top >= from - 1 && bottom <= to + 1; };
      const reach = (what: string, target: Element | undefined) => { target?.scrollIntoView({ block: 'nearest' }); if (target && !within(target)) says(what + ' cannot be reached'); if (box(el('next')).bottom > height) says(`Next is out of the island, ${what}`); };
      el('pvIsland').style.cssText = `display:flex;position:fixed;top:0;left:0;right:auto;bottom:auto;width:412px;height:${String(height)}px`;
      fill('pvInstalls', rows(parts, 'pvInstalls-row')); fill('pvDesc', 'Hold the door open and lower it onto the two pins.\n'.repeat(lines).trim()); fill('pvTrackList', rows(listed, 'pvtrack-row'));
      await step(0, false); panel.showStepFromTop?.();
      const [first, last] = [all('.pvInstalls-row')[0], all('.pvInstalls-row').at(-1)] as [HTMLElement, HTMLElement], start = box(first).top, [from, to] = room(), above = box(lines ? el('pvDesc') : last).bottom - from;
      if (Math.abs(start - from) > 1) says('the step does not start at its first part');
      reach('the last part of the step', last); reach('the end of the text', lines ? el('pvDesc').appendChild(document.createElement('i')) : undefined); reach('the last installed part', all('.pvtrack-row').at(-1));
      if (above + Math.min(98, listed && 14 + 30 + listed * 28) <= to - from && box(first).top !== start) says('the step moves although there is room for it');
      await step(0, true); if (box(el('pvDrawer')).height <= to - from && !within(el('pvDrawer'))) says('the open drawer is not whole in sight');
      fill('pvTrackList', rows(listed + 1, 'pvtrack-row')); panel.showStepFromTop?.(); await settled(); if (box(el('pvDrawer')).height <= to - from && !within(el('pvDrawer'))) says('the next step hides the open drawer');
      reach('the drawer', all('#pvDrawer .b').at(-1));
      await step(1, false); if (above + 98 > to - from && to - from > 140 && !within(el('pvNext'))) says('the next stage is not in sight');
      reach('the first part at the end', first);
    }
    return shown;
  }, at.base);
  assert.deepEqual(seen, []);
}, { viewport: { width: 800, height: 900 }, reducedMotion: 'reduce' }));

test('the card of the next stage is whole in sight in every size: the tall one where it fits beside the step, a row where it does not', async () => {
  for (const [placement, width, heights] of [['bottombar', 412, [380, 422, 520]], ['bottombar', 800, [420, 512]], ['sidebar', 380, [560, 700, 900, 1100]]] as const) await islandPage(placement, 'card', async page => {
    const seen = await page.evaluate(async ([base, width, heights]) => {
      const load = (name: string) => import(base + '/' + name) as Promise<Record<string, (...args: unknown[]) => void>>, [panel, surfaces, guide, cursor] = [await load('builder/app-island.js'), await load('core/state-surfaces.js'), await load('core/state-guide.js'), await load('core/state-cursor.js')];
      const el = (id: string) => document.getElementById(id) as HTMLElement, box = (id: string) => el(id).getBoundingClientRect(), shown: string[] = [], tall = new Set<boolean>();
      const settled = async () => { for (let i = 0; i < 4; i++) { await new Promise(requestAnimationFrame); document.getAnimations().forEach(own => { own.finish(); }); } };
      const rows = (count: number, cls: string) => Array.from({ length: count }, (_, i) => `<div class="${cls}"><span class="pvtrack-n">1x</span><span class="pvtrack-nm">Part ${String(i)}</span></div>`).join('');
      surfaces.setSurfaces?.('builderPreview', true);
      guide.setGuide?.('OPEN', { pages: [{ stage: 'Frame', moving: ['a'] }, { stage: 'Panel', moving: ['b'] }] });
      cursor.setCursor?.('cur', 0);
      for (const [height, lines, listed] of heights.flatMap(height => [1, 4, 9].flatMap(lines => [0, 20].map(listed => [height, lines, listed] as const)))) {
        el('pvIsland').style.cssText = `display:flex;position:fixed;top:0;left:0;right:auto;bottom:auto;width:${String(width)}px;height:${String(height)}px`;
        el('pvDesc').textContent = 'Hold the door open.\n'.repeat(lines).trim(); el('pvDesc').classList.add('on');
        el('pvTrackList').innerHTML = rows(listed, 'pvtrack-row'); el('pvTracker').classList.toggle('on', listed > 0);
        cursor.setCursor?.('t', 0); panel.syncTransportEnd?.(); panel.showStepFromTop?.(); await settled();
        cursor.setCursor?.('t', 1); panel.syncTransportEnd?.(); await settled(); await settled();
        const from = box('pvHead').bottom, to = (document.querySelector('.island-foot') as Element).getBoundingClientRect().top, card = box('pvNext'), text = box('pvDesc'), at = `${String(lines)} lines and ${String(listed)} parts in ${String(height)}`;
        tall.add(card.height > 200);
        if (card.height <= to - from && (card.top < from - 1 || card.bottom > to + 1)) shown.push(`${at}: the card is cut`);
        if (card.height + text.height <= to - from && Math.abs(text.top - from) > 1) shown.push(`${at}: the text of the step leaves although both fit`);
        if (card.height > 200 && card.height + text.height > to - from + 1) shown.push(`${at}: the tall card where it does not fit beside the step`);
      }
      return [shown, [...tall].sort()] as const;
    }, [at.base, width, heights] as const);
    assert.deepEqual(seen, [[], placement === 'sidebar' ? [false, true] : [false]], `${placement} ${String(width)}`);
  }, { viewport: { width: 1000, height: 1200 }, reducedMotion: 'reduce' });
});

test('while a step with many parts plays, the part being installed stays in sight until the reader scrolls, and is followed again from the next press', () => islandPage('bottombar', 106, async page => {
  await page.evaluate(async base => {
    const panel = Object.assign(window, await import(base + '/builder/app-island.js') as { showStepFromTop: () => void }), installs = document.getElementById('pvInstalls') as HTMLElement;
    (document.getElementById('pvIsland') as HTMLElement).style.cssText = 'display:flex;position:fixed;top:0;left:0;right:auto;bottom:auto;width:412px;height:422px';
    installs.innerHTML = Array.from({ length: 12 }, (_, i) => `<div class="pvInstalls-row"><span class="pvInstalls-dot"></span><span class="pvtrack-n">1x</span><span class="pvtrack-nm pvPart" tabindex="0">Part ${String(i)}</span></div>`).join('');
    installs.classList.add('on');
    document.getElementById('loadOverlay')?.remove();
    panel.showStepFromTop();
  }, at.base);
  const plays = (part: number, press = false) => page.evaluate(([part, press]) => {
    const panel = window as unknown as Record<'showInstruction' | 'followInstructions', (row?: Element) => void>, row = document.querySelectorAll('.pvInstalls-row')[part] as Element, middle = (document.getElementById('pvMiddle') as HTMLElement).getBoundingClientRect();
    if (press) panel.followInstructions();
    panel.showInstruction(row);
    const { top, bottom } = row.getBoundingClientRect();
    return top >= middle.top - 1 && bottom <= middle.bottom + 1;
  }, [part, press] as const);
  assert.deepEqual([await plays(0), await plays(8), await plays(11), await plays(2)], [true, true, true, true]);
  await page.mouse.move(200, 200);
  await page.mouse.wheel(0, -400);
  await page.waitForFunction(() => document.getElementById('pvMiddle')?.scrollTop === 0);
  assert.equal(await plays(11), false, 'the reader is not pulled away');
  assert.equal(await plays(11, true), true);
  await page.locator('.pvPart').first().focus();
  await page.keyboard.press('End');
  await page.waitForFunction(() => { const middle = document.getElementById('pvMiddle'); return middle && middle.scrollTop + middle.clientHeight >= middle.scrollHeight - 1; });
  assert.equal(await plays(0), false, 'nor with the keyboard');
  assert.equal(await plays(0, true), true);
  await page.evaluate(() => { (window as unknown as { setPlayMore: (open: boolean, animate: boolean) => void }).setPlayMore(true, false); });
  assert.deepEqual([await plays(0, true), await page.locator('#pvDrawer .b').last().evaluate(el => el.getBoundingClientRect().bottom <= (document.querySelector('.island-foot') as Element).getBoundingClientRect().top + 1)], [false, true], 'nor from the drawer');
}, { viewport: { width: 800, height: 600 }, reducedMotion: 'reduce' }));

test('at the end of a stage no line of the parts list is cut, in any height and when the height changes: it keeps its heading, or is scrolled away as a whole', () => islandPage('sidebar', 380, async page => {
  const seen = await page.evaluate(async base => {
    const load = (name: string) => import(base + '/' + name) as Promise<Record<string, (...args: unknown[]) => void>>, [panel, surfaces, guide, cursor] = [await load('builder/app-island.js'), await load('core/state-surfaces.js'), await load('core/state-guide.js'), await load('core/state-cursor.js')];
    const el = (id: string) => document.getElementById(id) as HTMLElement, frame = () => new Promise(requestAnimationFrame), box = (of: Element) => of.getBoundingClientRect(), shown: string[] = [];
    surfaces.setSurfaces?.('builderPreview', true);
    guide.setGuide?.('OPEN', { pages: [{ stage: 'Frame', moving: ['a'] }, { stage: 'Panel', moving: ['b'] }] });
    cursor.setCursor?.('cur', 0);
    el('pvTracker').classList.add('on');
    const fill = (rows: number) => { el('pvTrackList').innerHTML = Array.from({ length: rows }, (_, i) => `<li class="pvtrack-row" data-part="${i}"><span class="pvtrack-n">1x</span><span class="pvtrack-nm pvPart">Part ${i}</span></li>`).join(''); };
    for (const [rows, more, height, opens] of [2, 30].flatMap(rows => [false, true].flatMap(more => Array.from({ length: 30 }, (_, i) => [rows, more, 480 + i * 27, i % 2 === 0] as const)))) {
      if (!opens) fill(2);
      el('pvInstalls').classList.toggle('on', height % 2 === 0);
      el('pvIsland').style.cssText = `display:flex;position:fixed;top:0;right:16px;left:auto;bottom:auto;width:380px;height:${height}px;max-height:none`;
      await frame();
      document.getAnimations().forEach(own => { own.finish(); });
      if (opens) fill(rows);
      for (const t of opens ? [0, 1] : [1]) { cursor.setCursor?.('t', t); panel.syncTransportEnd?.(); await frame(); await frame(); }
      panel.setPlayMore?.(more, false);
      if (!opens) fill(rows);
      await frame(); await frame();
      const body = box(el('pvBody')), list = box(el('pvTracker')), next = box(el('pvNext')), lines = [el('pvTrackKicker'), ...el('pvTrackList').children].map(box), top = Math.max(body.top, list.top), away = list.bottom <= body.top + 1;
      if (!more && !away && Math.abs(next.bottom - body.bottom) > 1) shown.push(`${rows} rows at ${height}: the next stage does not sit at the foot`);
      const cut = !away && lines.some(line => line.top < top - 1 && line.bottom > top + 1), drawer = box(el('pvDrawer')), last = more ? drawer : next, whole = last.height > body.height ? Math.abs(last.top - body.top) <= 1 : last.top >= body.top - 1 && last.bottom <= body.bottom + 1;
      shown.push(cut || !whole ? `${rows} rows${more ? ' and the drawer' : ''} at ${height}: ${cut ? 'a line is cut' : 'what comes next is cut'}` : away ? 'away' : lines[0] && lines[0].top >= body.top ? 'there' : `${rows} rows${more ? ' and the drawer' : ''} at ${height}: no heading`);
    }
    panel.setPlayMore?.(true, false); el('pvIsland').style.height = '560px'; await frame(); await frame(); panel.setPlayMore?.(false, false);
    const closed = box(el('pvNext')), held = box(el('pvBody'));
    if (closed.top > held.bottom - 60 || closed.bottom < held.top + 60) shown.push('closing the drawer hides the next stage');
    el('pvBody').scrollTop = 0; await frame(); fill(33); await frame(); await frame();
    if (el('pvBody').scrollTop > 1) shown.push('a list that opens further while it is read is pulled away');
    cursor.setCursor?.('t', 0); panel.syncTransportEnd?.(); await frame(); await frame(); fill(30); el('pvBody').scrollTop = 120;
    cursor.setCursor?.('t', 1); panel.syncTransportEnd?.(); await frame(); await frame(); cursor.setCursor?.('t', 0); panel.syncTransportEnd?.(); await frame(); await frame();
    if (Math.abs(el('pvBody').scrollTop - 120) > 1) shown.push(`the list comes back at ${el('pvBody').scrollTop} and not where it was`);
    const list = el('pvTracker'), tall = async (height: number) => { el('pvIsland').style.height = height + 'px'; await frame(); await frame(); }, goes = async (t: number) => { cursor.setCursor?.('t', t); panel.syncTransportEnd?.(); await frame(); await frame(); };
    for (const between of [800, 480]) {
      await tall(800); await goes(1); list.scrollTop = 300;
      for (const [what, change] of [['a resize', () => tall(840)], ['an opened row', () => { fill(33); return tall(840); }], ['the drawer', async () => { for (const open of [true, false]) { panel.setPlayMore?.(open, false); await frame(); await frame(); } }]] as const) { await change(); if (list.scrollTop !== 300) shown.push(`${what} moves the list to ${list.scrollTop}`); }
      await tall(between); await goes(0); await goes(1); await tall(800);
      if (list.scrollTop !== 0 || box(el('pvTrackKicker')).top < box(list).top) shown.push(`after ${between} the next stage end opens with its list at ${list.scrollTop}`);
      await goes(0);
    }
    return shown;
  }, at.base);
  assert.deepEqual([...new Set(seen)].sort(), ['away', 'there'], seen.join(', '));
}, { viewport: { width: 1600, height: 1100 }, reducedMotion: 'reduce' }));
