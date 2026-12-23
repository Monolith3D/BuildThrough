// The shared tab row in a real browser: what fits, the arrows and the fade, one press or tap, the wheel and the keyboard.
import assert from 'node:assert/strict';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { must } from './checked.ts';
import { moduleText } from '../tests/pages.support.ts';
import { chromium, type Browser, type Page } from 'playwright';

const asset = (name: string) => path.resolve(import.meta.dirname, '../assets', name);
let browser: Browser;
before(async () => { browser = await chromium.launch({ headless: true }); });
after(async () => { await browser?.close(); });

const TAB_NAMES = ['Frame', 'Long project name', 'Another long project', 'Panels', 'Belt tensioner', 'Doors'];
const frames = (page: Page) => page.evaluate(() => new Promise<void>(done => { requestAnimationFrame(() => { requestAnimationFrame(() => { done(); }); }); }));
async function tabPage(width: number, options: Parameters<Browser['newPage']>[0] = {}, tabNames = TAB_NAMES): Promise<Page> {
  const page = await browser.newPage({ viewport: { width: 800, height: 600 }, ...options });
  for (const sheet of ['monolith-ui-contracts.css', 'monolith-ui-primitives.css']) await page.addStyleTag({ path: asset(sheet) });
  await page.addScriptTag({ content: moduleText('assets/monolith-ui-primitives.js') });
  await page.evaluate(([names, rowWidth]) => {
    const tabs = names.map((name, index) => `<button type="button" class="m-ui-tab" role="tab" aria-controls="panel" aria-selected="${String(!index)}">${name}</button>`).join('');
    document.body.innerHTML = `<div style="width:${String(rowWidth)}px"><div class="m-ui-tabs" role="tablist" data-m-ui-tabs data-m-ui-row>${tabs}</div></div><div id="panel">Panel</div>`;
    const { MonolithUI } = window as unknown as { MonolithUI: { enhance: (root: ParentNode) => void } };
    MonolithUI.enhance(document);
    MonolithUI.enhance(document);
  }, [tabNames, width] as const);
  await frames(page);
  return page;
}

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
  const wide = await tabPage(780), narrow = await tabPage(340);
  try {
    const fits = await tabState(wide), first = await tabState(narrow);
    assert.deepEqual([fits.more, fits.arrows, fits.panel], ['', '', true]);
    assert.deepEqual([first.more, first.arrows, first.chosen], ['end', 'forward', 'Frame']);
    await narrow.locator('[data-direction="forward"]').click();
    await narrow.waitForFunction(() => document.querySelector<HTMLElement>('.m-ui-tabs')?.dataset.mUiMore === 'both');
    assert.equal((await tabState(narrow)).arrows, 'back,forward');
    assert.equal((await tabState(narrow)).chosen, 'Frame', 'turning the row chooses nothing');
    await narrow.locator('.m-ui-tabs').hover();
    await narrow.mouse.wheel(0, 2000);
    await narrow.waitForFunction(() => document.querySelector<HTMLElement>('.m-ui-tabs')?.dataset.mUiMore === 'start');
  } finally { await wide.close(); await narrow.close(); }
});

test('one slow press on a tab cut off at the edge chooses it and brings it whole into view', async () => {
  const page = await tabPage(300);
  try {
    const box = await page.locator('.m-ui-tab').nth(2).boundingBox(), row = await page.locator('.m-ui-tabs').boundingBox();
    assert(box && row && box.x + box.width > row.x + row.width, 'the third tab starts cut off');
    await page.mouse.move(box.x + 8, box.y + 18);
    await page.mouse.down();
    await frames(page);
    assert.equal((await tabState(page)).left, 0, 'the row stays still under a held press');
    await page.mouse.up();
    await wholeInView(page, 'Another long project');
    assert.equal((await tabState(page)).panel, true);
  } finally { await page.close(); }
});

test('the arrows get past a tab wider than the row, both ways', async () => {
  const page = await tabPage(300, { reducedMotion: 'reduce' }, ['Frame', 'A project name that is a good deal longer than the whole row of tabs is wide', 'Doors', 'Panels']);
  try {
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
  } finally { await page.close(); }
});

test('the keyboard walks the tabs from one stop, and the row follows', async () => {
  const page = await tabPage(300);
  try {
    await page.locator('.m-ui-tab').first().focus();
    for (const [key, name] of [['End', 'Doors'], ['ArrowRight', 'Frame'], ['ArrowLeft', 'Doors'], ['Home', 'Frame']] as const) {
      await page.keyboard.press(key);
      await wholeInView(page, name);
      assert.equal((await tabState(page)).stops, name, key);
    }
  } finally { await page.close(); }
});

test('a finger gets no arrows, and one tap chooses', async () => {
  const page = await tabPage(300, { hasTouch: true, isMobile: true });
  try {
    assert.deepEqual([(await tabState(page)).more, (await tabState(page)).arrows], ['end', '']);
    await page.locator('.m-ui-tab').nth(1).tap();
    assert.equal((await tabState(page)).chosen, 'Long project name');
  } finally { await page.close(); }
});
