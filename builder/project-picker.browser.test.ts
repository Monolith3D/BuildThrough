// The project picker in a real browser: the shipped picker module on a page of its own, with a synthetic printer
// part list served beside it. Two pages of one browser context share local storage like two tabs of one browser.
// Run after the browser build: node --test builder/project-picker.browser.test.ts
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';

const root = path.resolve(import.meta.dirname, '..');
const part = (id: string, label: string, requires: string[] = [], project = '') =>
  ({ id, label, note: '', fields: ['with_' + id], requires, ...(project ? { project } : {}) });
// Frame stands on its own, Doors need it, Feet and Tensioner open their own projects when picked alone and need the
// Frame or the Gantry in a combination.
const PARTS = [part('gantry', 'Gantry'), part('frame', 'Frame'), part('doors', 'Doors', ['frame']),
  part('feet', 'Feet', ['frame'], 'feet'), part('tensioner', 'Tensioner', ['gantry'], 'tensioner')];
const BASES = { format: 'monolith-bases-v1', bases: { 'base-a': { label: 'Base A', printer: 'Printer A', parts: PARTS } } };
const sheets = ['assets/monolith-ui-contracts.css', 'assets/monolith-ui-primitives.css', 'core/tokens.css', 'core/types.css',
  'core/chrome.css', 'core/studio.css'];
// The page boots like the Builder: the project list from the address, then the picker or, on a project address, the
// project's Configure entry, which takes the selection the picker handed over.
const BOOT = `
  const { PROJECTS } = await import('/core/projects.js');
  const { setSettings } = await import('/core/state-settings.js');
  const { readBuilderRoute } = await import('/core/builder-route.js');
  const selector = await import('/core/project-selector.js');
  const picker = await import('/builder/project-picker.js');
  PROJECTS.feet = { label: 'Feet', sets: [] };
  PROJECTS.tensioner = { label: 'Tensioner', sets: [] };
  setSettings('BUILDER_SETTINGS', { version: 1, _rev: 0, projectAvailability: {}, cfgCameraDir: null,
    phaseSurfaces: { 'base-a': { 'builder.project-selector': true } } });
  const items = await picker.installProjectPicker();
  const project = readBuilderRoute(location).project;
  if (project) {
    window.opened = { includes: selector.takeSelectorIncludes(project), size: selector.takeSelectorSize(project), address: location.href };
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
const html = '<!DOCTYPE html><html><head><script type="importmap">'
  + JSON.stringify({ imports: { three: '/node_modules/three/build/three.module.js', 'three/addons/': '/node_modules/three/examples/jsm/' } })
  + '</script>' + sheets.map(file => `<link rel="stylesheet" href="/${file}">`).join('')
  + '</head><body class="m-ui-root"><script type="module">' + BOOT + '</script></body></html>';
const server = http.createServer((request, response) => {
  const url = new URL(request.url ?? '/', 'http://localhost');
  if (url.pathname === '/') {
    response.setHeader('Content-Type', 'text/html');
    response.end(html);
    return;
  }
  if (url.pathname === '/variants/_registry/datasets.json') {
    response.setHeader('Content-Type', 'application/json');
    response.end(fs.readFileSync(path.join(root, 'core', 'datasets.registry.json')));
    return;
  }
  if (url.pathname === '/variants/_printers/bases.local.json') {
    response.setHeader('Content-Type', 'application/json');
    response.end(JSON.stringify(BASES));
    return;
  }
  const file = path.resolve(root, '.' + decodeURIComponent(url.pathname));
  if (!file.startsWith(root + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) { response.writeHead(404); response.end(); return; }
  response.setHeader('Content-Type', file.endsWith('.css') ? 'text/css' : file.endsWith('.json') ? 'application/json' : 'text/javascript');
  response.end(fs.readFileSync(file));
});
let browser: Browser;
const pageErrors: string[] = [];
let base: string;
before(async () => {
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert(address && typeof address !== 'string');
  base = `http://127.0.0.1:${String(address.port)}`;
  browser = await chromium.launch({ headless: true });
});
after(async () => {
  await browser?.close();
  await new Promise<void>(resolve => server.close(() => resolve()));
});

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
  try { await page.locator('#buildTiles [data-item="frame"]').waitFor({ state: 'visible' }); }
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
async function opened(page: Page): Promise<{ includes: Record<string, string> | null; address: string }> {
  await page.locator('body[data-opened="1"]').waitFor({ state: 'attached' });
  return page.evaluate(() => (window as unknown as { opened: { includes: Record<string, string> | null; address: string } }).opened);
}
const includesOf = (...ids: string[]) => Object.fromEntries(PARTS.map(p => ['with_' + p.id, ids.includes(p.id) ? 'Y' : 'N']));

test('two tabs that configure their selections at the same time each open their own selection', async () => {
  await withContext(async context => {
    const first = await openPicker(context), second = await openPicker(context);
    const gates = [first, second].map(() => { let open = () => {}; return { wait: new Promise<void>(resolve => { open = resolve; }), open: () => open() }; });
    for (const [index, page] of [first, second].entries()) {
      await page.route(url => url.pathname === '/', async route => { await gates[index]?.wait; await route.continue(); });
    }
    await selectMultiple(first);
    await pick(first, 'frame');
    await pick(first, 'doors');
    await selectMultiple(second);
    await pick(second, 'frame');
    await pick(second, 'feet');
    // Each tab leaves for Configure, and the first finishes loading only after the second asked too.
    for (const page of [first, second]) {
      await Promise.all([page.waitForRequest(request => new URL(request.url()).pathname === '/'), page.locator('.pick-go').dispatchEvent('click')]);
    }
    gates[0]?.open();
    const a = await opened(first);
    gates[1]?.open();
    const b = await opened(second);
    assert.deepEqual(a.includes, includesOf('frame', 'doors'), 'the first tab opens Frame and Doors');
    assert.deepEqual(b.includes, includesOf('frame', 'feet'), 'the second tab opens Frame and Feet');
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
    assert.equal(outcome.get('feet+gantry'), 'refused', 'Feet with the Gantry and no Frame is refused');
    assert.equal(outcome.get('frame+tensioner'), 'refused', 'the Tensioner with the Frame and no Gantry is refused');
    await selectMultiple(page);
    await pick(page, 'feet');
    assert.equal(await pick(page, 'gantry'), false);
    assert.equal(await reasonOf(page, 'gantry'), 'Feet needs the Frame', 'the refusal names the project and what it needs');
    assert.ok(await pick(page, 'frame'));
    assert.ok(await pick(page, 'gantry'), 'with the Frame in, the Gantry joins');
    await page.locator('.pick-go').click();
    assert.deepEqual((await opened(page)).includes, includesOf('feet', 'frame', 'gantry'), 'Configure opens exactly the accepted set');
  });
});

test('a selection in the address that cannot open keeps every pick and says what is missing', async () => {
  await withContext(async context => {
    const page = await openPicker(context, '?pick=feet,gantry');
    assert.deepEqual(await selected(page), ['feet', 'gantry'], 'no pick is dropped');
    assert.match(await page.locator('#buildTiles .pick-count').innerText(), /Feet needs the Frame/);
    assert.ok(await page.locator('.pick-go').isDisabled(), 'Configure waits until the selection can open');
    assert.ok(await pick(page, 'frame'), 'adding what is missing is offered');
    assert.ok(!(await page.locator('.pick-go').isDisabled()));
    await pick(page, 'frame');
    assert.deepEqual(await selected(page), ['feet', 'gantry']);
    assert.ok(await page.locator('.pick-go').isDisabled(), 'taking the Frame out again leaves Feet in, with its reason');
  });
});

test('a selection in the address comes back on the picker, ready for one more project', async () => {
  await withContext(async context => {
    const page = await openPicker(context, '?pick=frame,doors');
    assert.deepEqual(await selected(page), ['doors', 'frame']);
    assert.ok(await pick(page, 'feet'));
    assert.deepEqual(await selected(page), ['doors', 'feet', 'frame']);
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
      await tile(page, 'frame').locator('.pv-open').focus();
      await page.keyboard.press('Space');
      assert.deepEqual(await selected(page), ['frame']);
      assert.equal(await page.evaluate(() => (document.activeElement?.closest('[data-item]') as HTMLElement | null)?.dataset.item), 'frame', query + ': focus stays on the card just selected');
      await page.keyboard.press('Tab');
      const next = await page.evaluate(() => (document.activeElement?.closest('[data-item]') as HTMLElement | null)?.dataset.item);
      const order = await page.locator('#buildTiles [data-item]').evaluateAll(els => els.map(el => (el as HTMLElement).dataset.item));
      assert.equal(order.indexOf(next ?? '') , order.indexOf('frame') + 1, query + ': Tab moves on to the next card');
      await page.close();
    }
  });
});
