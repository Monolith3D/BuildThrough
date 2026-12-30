// The controls and the island in a real browser, with the shipped stylesheets and modules.
import assert from 'node:assert/strict';
import path from 'node:path';
import { test } from 'node:test';
import { chromium, type Browser, type Page } from 'playwright';
import { must } from '../core/checked.ts';
import { emittedScript } from '../tests/browser_emit.support.ts'
import { browserTests, moduleDocument, pagesOf, styledDocument } from '../tests/browser_page.support.ts';
import { builderShellHTML } from './shell.ts';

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
const at = browserTests(() => ({ '/size': SIZE_FIELD, '/builder.html': moduleDocument('', ''), '/phone': moduleDocument('config', builderShellHTML()) }));

const pageWith = pagesOf(at);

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

const phone = (run: (page: Page) => Promise<void>) => pageWith(async page => {
  await page.goto(at.base + '/phone');
  const viewport = await page.evaluate(async () => {
    const response = await fetch('/builder/builder.html');
    const doc = new DOMParser().parseFromString(await response.text(), 'text/html');
    const content = doc.querySelector<HTMLMetaElement>('meta[name=viewport]')?.content;
    if (!content) throw new Error('No viewport tag');
    document.querySelector('meta[name=viewport]')?.setAttribute('content', content);
    document.getElementById('loadOverlay')?.remove();
    document.documentElement.classList.add('dev-touch');
    const { installAppHeight } = await import('../core/viewport.js');
    installAppHeight();
    return content;
  });
  assert.doesNotMatch(viewport, /interactive-widget/);
  await run(page);
}, { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });

async function visibleArea(page: Page, height: number, offsetTop: number) {
  await page.evaluate(([h, top]) => {
    const view = window.visualViewport;
    if (!view) throw new Error('No visual viewport');
    const event = view.height === h ? 'scroll' : 'resize';
    Object.defineProperties(view, { height: { value: h, configurable: true }, offsetTop: { value: top, configurable: true } });
    view.dispatchEvent(new Event(event));
  }, [height, offsetTop] as const);
  await frames(page);
}

const bounds = (page: Page, selector: string) => page.locator(selector).evaluate(el => {
  const { top, bottom } = el.getBoundingClientRect();
  return { top, bottom };
});

test('the focused size stays above Done as the keyboard resizes and pans Configure', () => phone(async page => {
  await page.evaluate(async () => {
    const { setMatrix } = await import('../core/state-matrix.js');
    const { setConfiguration } = await import('../core/state-configuration.js');
    const { buildConfigPanel } = await import('../core/config-ui.js');
    const axes = ['Frame', 'Panel', 'Mount'].map(id => ({ id, label: id, values: [{ code: 'A', label: 'A' }, { code: 'B', label: 'B' }] }));
    const dimensions = ['X', 'Y', 'Z'].map(id => ({ id, label: 'Build ' + id, unit: 'mm', min: 150, max: 500, step: 1, default: 250 }));
    setMatrix('MAT', { version: 1, axes, sections: [], rows: [], dimensions });
    setConfiguration('treeCfg', Object.fromEntries(axes.map(({ id }) => [id, 'A'])));
    buildConfigPanel();
  });
  const z = '#cfgSel [data-dim-id="Z"] input';
  await page.locator(z).focus();
  assert.ok((await bounds(page, z)).top > 380);
  for (const [height, top] of [[380, 0], [380, 280], [844, 0]] as const) {
    await visibleArea(page, height, top);
    const list = await bounds(page, '#cfgSel'), input = await bounds(page, z);
    assert.deepEqual(await bounds(page, '.app'), { top, bottom: top + height });
    assert.ok(input.top >= list.top && input.bottom <= list.bottom && input.top >= top && input.bottom <= top + height, JSON.stringify({ list, input }));
    assert.ok(await page.locator(z).evaluate(el => el === document.activeElement));
  }
}));

test('a part dialog keeps the focused note inside its scrolling body above the keyboard', () => phone(async page => {
  await page.evaluate(async () => {
    const { dialogShell, dialogFrameHTML } = await import('../core/chrome.js');
    const bodyHTML = '<div class="partdlg-in" style="height:460px"></div><div class="flagline"><div class="flagpanel"><div class="flagwrite"><input class="flagnote"></div></div></div>';
    dialogShell(dialogFrameHTML({ title: 'Bracket', bodyHTML }), 'partdlg');
  });
  await page.locator('.flagnote').focus();
  await visibleArea(page, 380, 200);
  assert.deepEqual(await bounds(page, '.dlgback'), { top: 200, bottom: 580 });
  const dialog = await bounds(page, '.partdlg'), body = await bounds(page, '.dialog-body'), input = await bounds(page, '.flagnote');
  assert.ok(dialog.top >= 212 && dialog.bottom <= 568);
  assert.ok(input.top >= body.top && input.bottom <= body.bottom);
}));

test('a native dialog stays centered in the visible area when the keyboard opens', () => phone(async page => {
  await page.evaluate(() => {
    const dialog = document.createElement('dialog');
    dialog.className = 'm-ui-dialog';
    dialog.innerHTML = '<div style="height:460px"></div><input>';
    document.body.appendChild(dialog);
    dialog.showModal();
  });
  await visibleArea(page, 380, 120);
  const dialog = await bounds(page, '.m-ui-dialog'), input = await bounds(page, '.m-ui-dialog input');
  assert.deepEqual(dialog, { top: 136, bottom: 484 });
  assert.ok(input.top >= dialog.top && input.bottom <= dialog.bottom);
}));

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
  await page.addScriptTag({ content: emittedScript('assets/monolith-ui-primitives.js') });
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

test('a tab chosen while the row is still sliding stays whole in view', async t => {
  const slideTabs = ['Frame', 'Long project name', 'Another long project', 'Panels', 'Belt tensioner', 'Doors', 'Brackets', 'Mounts'];
  const settledOn = async (page: Page, name = '') => {
    await page.evaluate(() => { delete document.querySelector<HTMLElement & { _last?: [number, number] }>('.m-ui-tabs')?._last; });
    await page.waitForFunction(wanted => {
      const row = document.querySelector<HTMLElement & { _last?: [number, number] }>('.m-ui-tabs'), tab = row?.querySelector<HTMLElement>('[aria-selected="true"]');
      if (!row || !tab || (wanted && tab.textContent !== wanted)) return false;
      const seen = row._last, now = row.scrollLeft, same = seen && seen[0] === now ? seen[1] + 1 : 0;
      row._last = [now, same];
      return same >= 5;
    }, name);
  };
  const checkWholeOn = async (page: Page, name: string) => {
    await settledOn(page, name);
    const box = await page.evaluate(() => {
      const row = document.querySelector('.m-ui-tabs')?.getBoundingClientRect(), tab = document.querySelector('.m-ui-tab[aria-selected="true"]');
      const rect = tab?.getBoundingClientRect();
      return row && rect ? { name: tab?.textContent, left: Math.round(rect.left - row.left), right: Math.round(rect.right - row.left), width: Math.round(row.width) } : null;
    });
    assert(box && box.name === name && box.left >= 0 && box.right <= box.width, `${name} ended cut off: ${JSON.stringify(box)}`);
  };

  await tabPage(340, async page => {
    const reset = async (width = 340) => {
      await page.evaluate(w => {
        const row = document.querySelector<HTMLElement>('.m-ui-tabs'), host = row?.parentElement?.parentElement;
        if (host) host.style.width = `${String(w)}px`;
        row?.scrollTo({ left: 0, behavior: 'instant' });
        const first = row?.querySelector<HTMLElement>('.m-ui-tab');
        if (first) (window as unknown as { MonolithUI: { select: (tab: HTMLElement) => void } }).MonolithUI.select(first);
      }, width);
      await frames(page);
      await settledOn(page, 'Frame');
    };
    const startLongSlide = () => page.evaluate(() => {
      const first = document.querySelector<HTMLElement>('.m-ui-tab');
      first?.focus();
      first?.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true, cancelable: true }));
    });

    await t.test('clicking, selecting or resizing mid-slide keeps the chosen tab whole in view', async () => {
      for (const [index, name, widen] of [[1, 'Long project name', 0], [0, 'Frame', 0], [1, 'Long project name', 345]] as const) {
        await reset();
        await page.evaluate(async ([target, width]) => {
          const host = document.querySelector<HTMLElement>('.m-ui-tabrow')?.parentElement;
          document.querySelector<HTMLElement>('[data-direction="forward"]')?.click();
          if (width && host) host.style.width = `${String(width)}px`;
          await new Promise<void>(done => { requestAnimationFrame(() => { requestAnimationFrame(() => { done(); }); }); });
          document.querySelectorAll<HTMLElement>('.m-ui-tab')[target]?.click();
        }, [index, widen] as const);
        await checkWholeOn(page, name);
      }
      await reset();
      await page.evaluate(async () => {
        document.querySelector<HTMLElement>('[data-direction="forward"]')?.click();
        await new Promise<void>(done => { requestAnimationFrame(() => { requestAnimationFrame(() => { done(); }); }); });
        (window as unknown as { MonolithUI: { select: (tab: HTMLElement) => void } }).MonolithUI.select(document.querySelectorAll<HTMLElement>('.m-ui-tab')[1] as HTMLElement);
      });
      await checkWholeOn(page, 'Long project name');
    });

    await t.test('rapid arrow clicks advance from where the running slide is going', async () => {
      await reset();
      await page.locator('[data-direction="forward"]').click();
      await settledOn(page);
      const singleStep = Math.round((await tabState(page)).left);
      await reset();
      await page.evaluate(async () => {
        const arrow = document.querySelector<HTMLElement>('[data-direction="forward"]');
        arrow?.click();
        await new Promise<void>(done => { requestAnimationFrame(() => { done(); }); });
        arrow?.click();
      });
      await settledOn(page);
      const doubleStep = Math.round((await tabState(page)).left);
      assert(doubleStep > singleStep + 100, `expected two arrow clicks (${String(doubleStep)}) to advance well past one (${String(singleStep)})`);
    });

    await t.test('real wheel and pointer input interrupt a running slide, and a clipped tab still reveals', async () => {
      await reset();
      const rowBox = must(await page.locator('.m-ui-tabs').boundingBox(), 'tab row box');
      await page.mouse.move(rowBox.x + 160, rowBox.y + rowBox.height / 2);
      await startLongSlide();
      await page.mouse.wheel(30, 0);
      await settledOn(page);
      const afterHoriz = (await tabState(page)).left;
      assert(afterHoriz > 0 && afterHoriz < 350, `horizontal wheel stopped slide at ${String(afterHoriz)}`);

      await reset();
      await page.mouse.move(rowBox.x + 160, rowBox.y + rowBox.height / 2);
      await startLongSlide();
      await page.mouse.wheel(0, 90);
      await settledOn(page);
      const afterVert = (await tabState(page)).left;
      assert(afterVert > 50 && afterVert < 350, `vertical wheel stopped slide at ${String(afterVert)}`);
      const clipped = await page.evaluate(() => {
        const row = document.querySelector('.m-ui-tabs')?.getBoundingClientRect();
        if (!row) return null;
        for (const tab of document.querySelectorAll<HTMLElement>('.m-ui-tab')) {
          const rect = tab.getBoundingClientRect(), left = Math.max(row.left + 44, rect.left), right = Math.min(row.right - 44, rect.right);
          if ((rect.left < row.left - 2 || rect.right > row.right + 2) && right - left > 8) {
            return { name: tab.textContent ?? '', x: (left + right) / 2, y: rect.top + rect.height / 2 };
          }
        }
        return null;
      });
      assert(clipped, `expected a clipped visible tab at scrollLeft ${String(afterVert)}`);
      await page.mouse.click(clipped.x, clipped.y);
      await checkWholeOn(page, clipped.name);

      await reset();
      await page.mouse.move(rowBox.x + 160, rowBox.y + rowBox.height / 2);
      await startLongSlide();
      await page.mouse.down();
      const atDown = (await tabState(page)).left;
      await settledOn(page);
      await page.mouse.move(4, 4);
      await page.mouse.up();
      await frames(page);
      assert.equal((await tabState(page)).left, atDown, 'pointerdown stops a running slide immediately');
      assert(atDown < 350, `pointerdown stopped slide before the end (${String(atDown)})`);
    });

    await t.test('a replaced or interrupted slide writes no more frames, including after returning from background', async () => {
      await reset();
      const result = await page.evaluate(async () => {
        const row = document.querySelector<HTMLElement>('.m-ui-tabs') as HTMLElement;
        const forward = document.querySelector<HTMLElement>('[data-direction="forward"]') as HTMLElement;
        const tab1 = document.querySelectorAll<HTMLElement>('.m-ui-tab')[1] as HTMLElement;
        const ui = (window as unknown as { MonolithUI: { select: (tab: HTMLElement) => void } }).MonolithUI;
        const nativeScrollTo = row.scrollTo.bind(row), nativeRaf = window.requestAnimationFrame.bind(window), nativeCancel = window.cancelAnimationFrame.bind(window);
        let writes = 0, paused = false, nextId = 1;
        const queued = new Map<number, FrameRequestCallback>();
        row.scrollTo = ((...args: Parameters<HTMLElement['scrollTo']>) => { writes++; nativeScrollTo(...args); }) as HTMLElement['scrollTo'];
        window.requestAnimationFrame = (cb: FrameRequestCallback) => {
          if (!paused) return nativeRaf(cb);
          const id = nextId++;
          queued.set(id, cb);
          return id;
        };
        window.cancelAnimationFrame = (id: number) => { if (queued.has(id)) queued.delete(id); else nativeCancel(id); };
        try {
          forward.click();
          await new Promise<void>(done => { nativeRaf(() => { done(); }); });
          const started = writes > 0;
          ui.select(tab1);
          const afterSelect = writes;
          for (let i = 0; i < 6; i++) await new Promise<void>(done => { nativeRaf(() => { done(); }); });
          const foregroundExtra = writes - afterSelect;

          nativeScrollTo({ left: 0, behavior: 'instant' });
          paused = true;
          forward.click();
          const firstQueued = [...queued.entries()];
          forward.click();
          const firstCancelled = firstQueued.every(([id]) => !queued.has(id));
          const beforeStale = writes;
          for (const [, cb] of firstQueued) cb(performance.now() + 500);
          const staleReplaceExtra = writes - beforeStale;
          ui.select(tab1);
          const afterBgSelect = writes, leftoverAfterSelect = queued.size;
          for (const cb of [...queued.values()]) cb(performance.now() + 500);
          const bgSelectExtra = writes - afterBgSelect;

          nativeScrollTo({ left: 0, behavior: 'instant' });
          forward.click();
          const interruptedQueued = [...queued.values()];
          row.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
          const beforeReturn = writes;
          paused = false;
          for (const cb of interruptedQueued) cb(performance.now() + 500);
          for (let i = 0; i < 6; i++) await new Promise<void>(done => { nativeRaf(() => { done(); }); });
          return { started, foregroundExtra, firstCancelled, staleReplaceExtra, leftoverAfterSelect, bgSelectExtra, bgInterruptExtra: writes - beforeReturn };
        } finally {
          paused = false;
          row.scrollTo = nativeScrollTo;
          window.requestAnimationFrame = nativeRaf;
          window.cancelAnimationFrame = nativeCancel;
        }
      });
      assert.deepEqual(result, { started: true, foregroundExtra: 0, firstCancelled: true, staleReplaceExtra: 0, leftoverAfterSelect: 0, bgSelectExtra: 0, bgInterruptExtra: 0 });
      await page.evaluate(async () => {
        document.querySelector<HTMLElement>('[data-direction="forward"]')?.click();
        await new Promise<void>(done => { requestAnimationFrame(() => { done(); }); });
        document.querySelector<HTMLElement>('.m-ui-tabs')?.remove();
      });
      await frames(page);
    });
  }, {}, slideTabs);

  await t.test('a touch drag that started before a slide still interrupts it', () => tabPage(340, async page => {
    const rowBox = must(await page.locator('.m-ui-tabs').boundingBox(), 'tab row box');
    const cdp = await page.context().newCDPSession(page);
    const y = rowBox.y + rowBox.height / 2;
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: rowBox.x + 250, y, id: 1 }] });
    await page.locator('.m-ui-tab').first().focus();
    await page.keyboard.press('End');
    for (let x = 230; x >= 110; x -= 24) {
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: rowBox.x + x, y, id: 1 }] });
      await page.evaluate(() => new Promise<void>(done => { requestAnimationFrame(() => { done(); }); }));
    }
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await settledOn(page);
    assert((await tabState(page)).left < 400, 'touch drag starting before a slide stops it');
  }, { hasTouch: true }, slideTabs));

  await t.test('widening at fractional scale factors during a Home slide keeps the first tab whole in view', async () => {
    for (const [scale, fromWidth, toWidth] of [[2, 340, 340.25], [1.25, 342, 343]] as const) {
      const scaled = await chromium.launch({ headless: true, args: [`--force-device-scale-factor=${String(scale)}`] });
      const errors: string[] = [];
      try {
        const page = await scaled.newPage({ viewport: { width: 800, height: 600 }, deviceScaleFactor: scale });
        page.setDefaultTimeout(10_000);
        page.on('pageerror', error => { errors.push(String(error)); });
        for (const sheet of ['monolith-ui-contracts.css', 'monolith-ui-primitives.css']) await page.addStyleTag({ path: asset(sheet) });
        await page.addScriptTag({ content: emittedScript('assets/monolith-ui-primitives.js') });
        await page.evaluate(([names, w]) => {
          const tabs = names.map((name, index) => `<button type="button" class="m-ui-tab" role="tab" aria-controls="panel" aria-selected="${String(!index)}">${name}</button>`).join('');
          document.body.innerHTML = `<div style="width:${String(w)}px"><div class="m-ui-tabs" role="tablist" data-m-ui-tabs data-m-ui-row>${tabs}</div></div><div id="panel">Panel</div>`;
          (window as unknown as { MonolithUI: { enhance: (root: ParentNode) => void } }).MonolithUI.enhance(document);
        }, [slideTabs, fromWidth] as const);
        await frames(page);
        await page.locator('.m-ui-tab').first().focus();
        await page.keyboard.press('End');
        await settledOn(page, 'Mounts');
        await page.evaluate(w => {
          document.addEventListener('keydown', () => {
            const row = document.querySelector<HTMLElement>('.m-ui-tabs'), host = row?.parentElement?.parentElement;
            if (host) host.style.width = `${String(w)}px`;
            row?.getBoundingClientRect();
          }, { once: true });
        }, toWidth);
        await page.keyboard.press('Home');
        await checkWholeOn(page, 'Frame');
        assert.equal(await page.evaluate(() => document.querySelector<HTMLElement>('.m-ui-tabs')?.scrollLeft ?? -1), 0, `scale ${String(scale)} reaches 0`);
        await page.close();
      } finally {
        await scaled.close();
      }
      assert.deepEqual(errors, [], `no browser errors at scale ${String(scale)}`);
    }
  });
});

test('a finger gets no arrows, and one tap chooses', () => tabPage(300, async page => {
  assert.deepEqual([(await tabState(page)).more, (await tabState(page)).arrows], ['end', '']);
  await page.locator('.m-ui-tab').nth(1).tap();
  assert.equal((await tabState(page)).chosen, 'Long project name');
}, { hasTouch: true, isMobile: true }));

test('the shown link, the QR code and Copy link name the address the dialog opened with', () => pageWith(async page => {
  await page.goto(at.base + '/builder.html#project/CODE/front-idlers/1');
  const shown = await page.evaluate(async () => {
    const chromePath = 'core/chrome.js';
    const chrome = await import(chromePath) as typeof import('../core/chrome.ts');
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
