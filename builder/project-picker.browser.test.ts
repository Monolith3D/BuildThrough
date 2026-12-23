// The project picker in a real browser: the shipped picker module on a page of its own, with a synthetic printer
// part list served beside it. Two pages of one browser context share local storage like two tabs of one browser.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { after, before, test } from 'node:test';
import type { Browser, BrowserContext, Frame, Page } from 'playwright';
import { openPages, pageHtml } from '../tests/pages.support.ts';

const PARTS = ['a','b','c','d','e'].map(id => ({id,label:id.toUpperCase()}));
const PAIRS = [['a','b'],['b','c'],['b','d'],['a','e']].map(projects => ({projects,rows:[]}));
const sheets = ['assets/monolith-ui-contracts.css', 'assets/monolith-ui-primitives.css', 'core/tokens.css', 'core/types.css',
  'core/chrome.css', 'core/studio.css'];
// The page boots like the Builder: the project list from the address, then the picker or, on a project address, the
// project's Configure entry, which takes the selection the picker handed over.
const BOOT = `
  const { PROJECTS } = await import('/core/projects.js');
  const { setSettings } = await import('/core/state-settings.js');
  const { readBuilderRoute } = await import('/core/builder-route.js');
  const picker = await import('/builder/project-picker.js');
  const { DATASETS } = await import('/core/datasets.js');
  for (const item of ${JSON.stringify(PARTS)}) {
    PROJECTS[item.id] = {label:item.label,sets:[item.id]};
    DATASETS[item.id] = {base:'/cards/' + item.id};
  }
  setSettings('BUILDER_SETTINGS', { version: 1, _rev: 0, projectAvailability: {}, cfgCameraDir: null,
    phaseSurfaces: { 'a': { 'builder.project-selector': true }, 'r': { 'builder.downloads-only': true } },
    cardFilms: { a: {}, b: { round: 1 }, e: {} } });
  const items = await picker.installProjectPicker();
  const project = readBuilderRoute(location).project;
  if (project) {
    window.opened = { includes: project, address: location.href };
    document.body.dataset.opened = '1';
  } else {
    if (new URLSearchParams(location.search).has('reorder')) {
      // A page that embeds the picker and shows its cards in an order of its own, as a members home page does.
      const sort = host => {
        const tiles = [...host.children].filter(el => el.dataset.item);
        const want = [...tiles].sort((x, y) => y.dataset.item.localeCompare(x.dataset.item));
        if (want.some((el, i) => el !== tiles[i])) want.forEach(el => host.appendChild(el));
      };
      const watch = () => {
        const host = document.getElementById('buildTiles');
        if (!host || !host.querySelector('[data-item]')) return setTimeout(watch, 20);
        sort(host);
        new MutationObserver(() => sort(host)).observe(host, { childList: true });
        document.body.dataset.sorted = '1';
      };
      watch();
    }
    picker.renderProjectPicker(items);
  }`;
let browser: Browser;
const pageErrors: string[] = [];
let base: string;
let close: () => Promise<void>;
before(async () => { ({ browser, base, close } = await openPages((at, asked) => ({
  '/': pageHtml(sheets, `<script type="module">${BOOT}</script>`).replace('<head>', '<head><meta name="viewport" content="width=device-width">'),
  '/framed': '<!DOCTYPE html><meta name="viewport" content="width=device-width"><iframe src="/" width="350" height="4000"></iframe>',
  ...(asked.startsWith('/cards/') ? { [asked]: '<svg xmlns="http://www.w3.org/2000/svg" width="64" height="48"/>' } : {}),
  ...(asked.startsWith('/variants/_films/') && !asked.endsWith('/e.mp4') ? { [asked]: fs.readFileSync(new URL('../tests/fixtures/card-film.mp4', import.meta.url)) } : {}),
  '/variants/_downloads/r.json': JSON.stringify({
    format: 'builder-download-page-v1', project: 'r', label: 'External Repo',
    intro: 'Hosted in its own repository.', links: [{ label: 'Repository', href: `${at}/repo-target` }],
  }),
  '/repo-target': '<!DOCTYPE html><title>Repo target</title><h1>Repo target</h1>',
  '/variants/_pairs/index.json': JSON.stringify(PAIRS),
}))); });
after(() => close());

async function withContext(run: (context: BrowserContext) => Promise<void>): Promise<void> {
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  try { await run(context); } finally { await context.close(); }
  assert.deepEqual(pageErrors.splice(0), [], 'no browser errors');
}
async function openPicker(context: BrowserContext, query = ''): Promise<Page> {
  const page = await context.newPage();
  page.setDefaultTimeout(10_000);
  page.on('pageerror', error => { pageErrors.push(String(error)); });
  await page.goto(base + '/' + query);
  try { await page.locator('#buildTiles [data-item="b"]').waitFor({ state: 'visible' }); }
  catch (error) { throw new Error('The picker did not show: ' + pageErrors.join('; '), { cause: error }); }
  return page;
}
const tile = (page: Page, id: string) => page.locator(`#buildTiles [data-item="${id}"]`);
async function selectMultiple(page: Page): Promise<void> {
  const cancel = page.locator('#buildTiles .pick-pill', { hasText: 'Cancel' });
  if (await cancel.count()) await cancel.click();
  await page.locator('#buildTiles .pick-pill', { hasText: 'Select multiple' }).click();
}
const selected = (page: Page) => page.locator('#buildTiles .projtile.picked').evaluateAll(els => els.map(el => (el as HTMLElement).dataset.item).sort());
const reasonOf = async (page: Page, id: string) => (await tile(page, id).locator('.facts').innerText()).trim();
async function pick(page: Page, id: string): Promise<boolean> {
  const button = tile(page, id).locator('.pv-open');
  if (await button.isDisabled()) return false;
  await button.click();
  return true;
}
async function opened(page: Page): Promise<{ includes: string; address: string }> {
  await page.locator('body[data-opened="1"]').waitFor({ state: 'attached' });
  return page.evaluate(() => (window as unknown as { opened: { includes: string; address: string } }).opened);
}
const includesOf = (...ids: string[]) => ids.sort().join('+');

test('two tabs that configure their selections at the same time each open their own selection', async () => {
  await withContext(async context => {
    const first = await openPicker(context), second = await openPicker(context);
    const gates = [first, second].map(() => { let open = () => {}; return { wait: new Promise<void>(resolve => { open = resolve; }), open: () => open() }; });
    for (const [index, page] of [first, second].entries()) {
      await page.route(url => url.pathname === '/', async route => { await gates[index]?.wait; await route.continue(); });
    }
    await selectMultiple(first);
    await pick(first, 'b');
    await pick(first, 'c');
    await selectMultiple(second);
    await pick(second, 'b');
    await pick(second, 'd');
    // Each tab leaves for Configure, and the first finishes loading only after the second asked too.
    for (const page of [first, second]) {
      await Promise.all([page.waitForRequest(request => new URL(request.url()).pathname === '/'), page.locator('.pick-go').dispatchEvent('click')]);
    }
    gates[0]?.open();
    const a = await opened(first);
    gates[1]?.open();
    const b = await opened(second);
    assert.deepEqual(a.includes, includesOf('b', 'c'), 'the first tab opens Frame and Doors');
    assert.deepEqual(b.includes, includesOf('b', 'd'), 'the second tab opens Frame and Feet');
    for (const page of [first, second]) assert.ok(!new URL(page.url()).searchParams.has('start'), 'the handover leaves the address once taken');
  });
});

test('a selection gives the same result in any order, and a pick it cannot take is refused with its reason', async () => {
  await withContext(async context => {
    const page = await openPicker(context);
    const ids = PARTS.map(p => p.id), outcome = new Map<string, string>();
    for (const a of ids) for (const b of ids) {
      if (a === b) continue;
      await selectMultiple(page);
      if (!await pick(page, a)) continue;
      const took = await pick(page, b);
      const now = await selected(page);
      assert.deepEqual(now, took ? [a, b].sort() : [a], `${a} then ${b}: the selection holds exactly what was accepted`);
      if (!took) assert.notEqual(await reasonOf(page, b), '', `${a} then ${b}: the refused card says why`);
      const pair = [a, b].sort().join('+'), result = took ? 'accepted' : 'refused';
      const other = outcome.get(pair);
      if (other) assert.equal(result, other, `${pair} is ${other} in one order and ${result} in the other`);
      else outcome.set(pair, result);
    }
    assert.equal(outcome.get('a+d'), 'refused', 'Feet with the Gantry and no Frame is refused');
    assert.equal(outcome.get('b+e'), 'refused', 'the Tensioner with the Frame and no Gantry is refused');
    await selectMultiple(page);
    await pick(page, 'd');
    assert.equal(await pick(page, 'a'), false);
    assert.equal(await reasonOf(page, 'a'), 'D needs B to connect.', 'the refusal names the project and what it needs');
    assert.ok(await pick(page, 'b'));
    assert.ok(await pick(page, 'a'), 'with the Frame in, the Gantry joins');
    await page.locator('.pick-go').click();
    assert.deepEqual((await opened(page)).includes, includesOf('d', 'b', 'a'), 'Configure opens exactly the accepted set');
  });
});

test('a selection in the address that cannot open keeps every pick and says what is missing', async () => {
  await withContext(async context => {
    const page = await openPicker(context, '?pick=d,a');
    assert.deepEqual(await selected(page), ['a', 'd'], 'no pick is dropped');
    assert.match(await page.locator('#buildTiles .pick-count').innerText(), /needs B/);
    assert.ok(await page.locator('.pick-go').isDisabled(), 'Configure waits until the selection can open');
    assert.ok(await pick(page, 'b'), 'adding what is missing is offered');
    assert.ok(!(await page.locator('.pick-go').isDisabled()));
    assert.equal(await pick(page,'b'),false);
    assert.deepEqual(await selected(page), ['a','b','d']);
  });
});

test('a selection in the address comes back on the picker, ready for one more project', async () => {
  await withContext(async context => {
    const page = await openPicker(context, '?pick=b,c');
    assert.deepEqual(await selected(page), ['b', 'c']);
    assert.ok(await pick(page, 'd'));
    assert.deepEqual(await selected(page), ['b','c','d']);
  });
});

test('keyboard selection keeps focus, also on a page that shows the cards in its own order', async () => {
  await withContext(async context => {
    for (const query of ['', '?reorder=1']) {
      const page = await openPicker(context, query);
      if (query) await page.locator('body[data-sorted="1"]').waitFor({ state: 'attached' });
      await page.locator('#buildTiles .pick-pill', { hasText: 'Select multiple' }).focus();
      await page.keyboard.press('Enter');
      assert.equal(await page.evaluate(() => document.activeElement?.textContent), 'Cancel', query + ': Enter on Select multiple leaves focus on its place in the bar');
      await tile(page, 'b').locator('.pv-open').focus();
      await page.keyboard.press('Space');
      assert.deepEqual(await selected(page), ['b']);
      assert.equal(await page.evaluate(() => (document.activeElement?.closest('[data-item]') as HTMLElement | null)?.dataset.item), 'b', query + ': focus stays on the card just selected');
      await page.keyboard.press('Tab');
      const next = await page.evaluate(() => (document.activeElement?.closest('[data-item]') as HTMLElement | null)?.dataset.item);
      const order = await page.locator('#buildTiles [data-item]').evaluateAll(els => els.map(el => (el as HTMLElement).dataset.item));
      assert.equal(order.indexOf(next ?? '') , order.indexOf('b') + 1, query + ': Tab moves on to the next card');
      await page.close();
    }
  });
});

test('a repository-only card uses the same card chrome and layout, opens its link on card click, and locks in Select multiple', async () => {
  await withContext(async context => {
    for (const width of [1280, 390]) {
      const page = await openPicker(context);
      await page.setViewportSize({ width, height: 900 });
      const measure = (id: string) => tile(page, id).evaluate(el => {
        const cover = el.querySelector('.cover')?.getBoundingClientRect();
        const body = el.querySelector('.body')?.getBoundingClientRect();
        const style = getComputedStyle(el);
        return {
          classes: [...el.classList].sort(), cursor: style.cursor, display: style.display,
          rim: getComputedStyle(el, '::before').content, coverAboveBody: Boolean(cover && body && cover.bottom <= body.top + 1),
        };
      });
      const [repo, normal] = await Promise.all([measure('r'), measure('b')]);
      assert.deepEqual(repo.classes, normal.classes, `width ${width}: same card classes with no linkonly`);
      assert.equal(repo.cursor, normal.cursor, `width ${width}: same pointer cursor`);
      assert.equal(repo.display, normal.display, `width ${width}: same card layout`);
      assert.equal(repo.rim, normal.rim, `width ${width}: same gradient rim`);
      assert.equal(repo.coverAboveBody, true, `width ${width}: cover stays stacked above body on mobile too`);
      await page.close();
    }
    const page = await openPicker(context);
    const [popup] = await Promise.all([context.waitForEvent('page'), tile(page, 'r').locator('.nm').click()]);
    await popup.waitForLoadState('domcontentloaded');
    assert.equal(popup.url(), `${base}/repo-target`, 'clicking anywhere on the card opens its primary link');
    await popup.close();
    await selectMultiple(page);
    assert.ok(await tile(page, 'r').evaluate(el => el.classList.contains('locked')), 'Select multiple locks repository-only cards');
    assert.equal(await reasonOf(page, 'r'), 'Opens outside the Builder.');
    assert.equal(await tile(page, 'r').locator('.pv-open').innerText(), 'Locked');
    assert.ok(await tile(page, 'r').locator('.pv-open').isDisabled());
    assert.deepEqual(await selected(page), []);
    await page.close();
    const pickedFromUrl = await openPicker(context, '?pick=r');
    assert.deepEqual(await selected(pickedFromUrl), [], 'a link-only card in ?pick is not added to the selection');
    await pickedFromUrl.close();
  });
});

async function settle(page: Page | Frame, expected: string[]): Promise<void> {
  await page.waitForFunction(ids => {
    const films = [...document.querySelectorAll('.project-film')];
    return films.length === ids.length && films.every(film => film.classList.contains('is-shown') && ids.includes(film.closest<HTMLElement>('[data-item]')?.dataset.item ?? ''));
  }, expected);
}

test('a card plays its film while it is pointed at, runs home when let go, and loads nothing before', async () => {
  await withContext(async context => {
    const page = await openPicker(context), films: string[] = [];
    page.on('request', request => { if (request.url().includes('_films')) films.push(new URL(request.url()).pathname); });
    for (const id of ['a', 'b']) {
      await tile(page, id).hover();
      await settle(page, [id]);
      await page.waitForFunction(() => (document.querySelector<HTMLVideoElement>('.project-film')?.currentTime ?? 0) > .25);
      const before = await page.locator('.project-film').evaluate((film: HTMLVideoElement) => film.currentTime);
      await page.mouse.move(1, 1);
      const after = await page.locator('.project-film').evaluate((film: HTMLVideoElement) => ({ time: film.currentTime, rate: film.playbackRate }));
      assert.ok(after.rate > 1 && Math.abs(after.time - (2 - before)) < .3, `${id}: letting go at ${before} turns to the same picture on the way home, not ${after.time}`);
      await settle(page, []);
    }
    assert.deepEqual(films, ['/variants/_films/a.mp4', '/variants/_films/b.mp4'], 'each film loads once, when its card is pointed at');
    await tile(page, 'a').hover();
    await settle(page, ['a']);
    await tile(page, 'b').hover();
    await settle(page, ['b']);
    await page.mouse.move(1, 1);
    await tile(page, 'c').hover();
    await settle(page, []);
    await Promise.all([page.waitForResponse(response => response.url().endsWith('/e.mp4')), tile(page, 'e').hover()]);
    await settle(page, []);
  });
});

test('a card film follows the keyboard, the middle of a scrolled phone, and stays away with reduced motion', async () => {
  await withContext(async context => {
    const page = await openPicker(context);
    await tile(page, 'a').locator('.pv-open').focus();
    await page.keyboard.press('Shift+Tab');
    await page.keyboard.press('Tab');
    await settle(page, ['a']);
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await settle(page, []);
    await page.clock.install();
    await tile(page, 'b').hover();
    await page.clock.runFor(1000);
    assert.equal(await page.locator('.project-film').count(), 0, 'nothing plays with reduced motion');
  });
  const phone = await browser.newContext({ viewport: { width: 390, height: 500 }, hasTouch: true, isMobile: true });
  try {
    const page = await openPicker(phone);
    await tile(page, 'b').evaluate(card => { card.querySelector('.cover')?.scrollIntoView({ block: 'center' }); });
    await settle(page, ['b']);
    await page.goto(base + '/framed');
    const frame = page.frames()[1];
    assert.ok(frame);
    const inner = frame.locator('#buildTiles [data-item="b"] .cover');
    await inner.waitFor({ state: 'visible' });
    assert.equal(await frame.locator('.project-film').count(), 0);
    await inner.evaluate(cover => { cover.scrollIntoView({ block: 'center' }); });
    await settle(frame, ['b']);
  } finally { await phone.close(); }
  assert.deepEqual(pageErrors.splice(0), []);
});
