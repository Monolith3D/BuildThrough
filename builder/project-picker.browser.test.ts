// The list of projects in a real browser: picking one or several, the address that carries a selection, a card that leads out of the Builder, and About.
// Two pages of one browser share what is kept, like two tabs do.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import type { BrowserContext, BrowserContextOptions, Frame, Page } from 'playwright';
import { must } from '../core/checked.ts';
import { THEME } from '../core/theme.js';
import { browserTests, moduleDocument } from '../tests/browser_page.support.ts';

const PROJECTS = ['a', 'b', 'c', 'd', 'e'], PAIRS = [['a', 'b'], ['b', 'c'], ['b', 'd'], ['a', 'e']].map(projects => ({ projects, rows: [] }));
// Like the Builder: on a project address its page takes over what was picked, else the list. With ?reorder the page around it keeps the cards in an order of its own.
const BOOT = `
  const [{ DATASETS }, { setSettings }, { readBuilderRoute }, picker] = await Promise.all(['core/datasets.js', 'core/state-settings.js', 'core/builder-route.js', 'builder/project-picker.js'].map(url => import(url)));
  for (const id of ${JSON.stringify(PROJECTS)}) DATASETS[id] = { label: id.toUpperCase(), base: '/cards/' + id };
  setSettings('BUILDER_SETTINGS', { version: 1, _rev: 0, projectAvailability: {}, cfgCameraDir: null, projectsHome: { main: 'https://example.org/#projects' }, phaseSurfaces: { a: { 'builder.project-selector': true }, r: { 'builder.downloads-only': true } }, cardFilms: { a: {}, b: { round: 1 }, d: {}, e: {} } });
  const items = await picker.installProjectPicker(), { project } = readBuilderRoute(location);
  if (project) document.body.dataset.opened = project;
  else {
    picker.renderProjectPicker(items);
    const host = document.getElementById('buildTiles');
    const sort = () => {
      const tiles = [...host.children].filter(el => el.dataset.item), want = [...tiles].sort((x, y) => y.dataset.item.localeCompare(x.dataset.item));
      if (want.some((el, i) => el !== tiles[i])) want.forEach(el => host.appendChild(el));
    };
    if (location.search.includes('reorder')) { sort(); new MutationObserver(sort).observe(host, { childList: true }); }
  }`;
const at = browserTests(base => ({
  '/': moduleDocument('', '', BOOT), '/start': moduleDocument('', '', "import 'builder/main.js';"), '/moved': moduleDocument('', '<script type="application/json" id="builder-plugins">{"version":1,"modules":["./plugins/moved/index.js"]}</script>', "import 'builder/main.js';"), '/variants/_settings/builder.json': JSON.stringify({ version: 1, _rev: 0, projectAvailability: {}, cfgCameraDir: null, projectsHome: { main: 'https://example.org/#projects', dev: 'https://example.org/#projects' }, phaseSurfaces: { a: { 'builder.project-selector': true }, r: { 'builder.downloads-only': true }, f: { 'builder.downloads-only': true } } }), '/repo-target': '<!DOCTYPE html><title>Repo target</title>', '/framed': '<!DOCTYPE html><meta name="viewport" content="width=device-width"><iframe src="/" width="350" height="4000"></iframe>', '/variants/_pairs/index.json': JSON.stringify(PAIRS), '/builder-version.json': JSON.stringify({ version: '2026.12.11', commit: 'abc1234' }),
  '/variants/_downloads/f.json': JSON.stringify({ format: 'builder-download-page-v1', project: 'f', label: 'Files', links: [{ label: 'Repository', href: base + '/repo-target', note: 'Where the files are.' }] }),
  '/variants/_downloads/r.json': JSON.stringify({ format: 'builder-download-page-v1', project: 'r', label: 'External Repo', intro: 'Hosted in its own repository.', links: [{ label: 'Repository', href: base + '/repo-target' }] }),
}));

async function tabs(run: (open: (query?: string) => Promise<Page>, context: BrowserContext) => Promise<void>, options: BrowserContextOptions = { viewport: { width: 1280, height: 900 } }): Promise<void> {
  const context = await at.browser.newContext(options), errors: string[] = [];
  await context.route('**/cards/**', route => route.fulfill({ contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="64" height="48"/>' }));
  await context.route('**/variants/_films/*', route => {
    const [, id = '', kind] = /(\w+)\.(webm|mp4)$/.exec(route.request().url()) ?? [];
    return id === 'e' ? route.fulfill({ status: 404 }) : route.fulfill({ body: kind === 'mp4' ? FILM : id === 'd' ? 'no film' : FULL_COLOUR });
  });
  context.setDefaultTimeout(10_000);
  context.on('weberror', error => { errors.push(String(error.error())); });
  try {
    await run(async (query = '') => {
      const page = await context.newPage();
      await page.goto(at.base + '/' + query);
      await tile(page, 'b').waitFor();
      return page;
    }, context);
  } finally { await context.close(); }
  assert.deepEqual(errors, []);
}
const film = (kind: string) => readFileSync(new URL('../tests/fixtures/card-film.' + kind, import.meta.url)), FILM = film('mp4'), FULL_COLOUR = film('webm');
const tile = (page: Page | Frame, id: string) => page.locator(`#buildTiles [data-item="${id}"]`), button = (page: Page, id: string) => tile(page, id).locator('.pv-open'), pill = (page: Page, says: string) => page.locator('#buildTiles .pick-pill', { hasText: says });
const picked = (page: Page | Frame) => page.locator('#buildTiles .projtile.picked').evaluateAll(els => els.map(el => (el as HTMLElement).dataset.item).sort().join(''));
const why = async (page: Page, id: string) => (await tile(page, id).locator('.facts').innerText()).trim();
async function pick(page: Page, ...ids: string[]): Promise<boolean> {
  for (const id of ids) { if (await button(page, id).isDisabled()) return false; await button(page, id).click(); }
  return true;
}
async function several(page: Page): Promise<void> {
  if (await pill(page, 'Cancel').count()) await pill(page, 'Cancel').click();
  await pill(page, 'Select multiple').click();
}
/** A gate that is opened later. */
function held() { let open = (): void => undefined; const opened = new Promise<void>(resolve => { open = resolve; }); return { opened, open: () => { open(); } }; }
const opened = async (page: Page) => { await page.locator('body[data-opened]').waitFor(); return page.evaluate(() => document.body.dataset.opened); };

test('two tabs that open what they picked at the same time each get their own', () => tabs(async open => {
  const both = [await open(), await open()] as const, gates = both.map(() => held());
  for (const [i, page] of both.entries()) {
    await page.route(url => url.pathname === '/', async route => { await gates[i]?.opened; await route.continue(); });
    await several(page);
    await pick(page, 'b', ['c', 'd'][i] ?? '');
  }
  for (const page of both) await Promise.all([page.waitForRequest(request => new URL(request.url()).pathname === '/'), page.locator('.pick-go').dispatchEvent('click')]);
  for (const [i, page] of both.entries()) {
    gates[i]?.open();
    assert.equal(await opened(page), ['b+c', 'b+d'][i]);
    assert.ok(!new URL(page.url()).searchParams.has('start'), 'what was handed over leaves the address');
  }
}));
test('a selection is the same in any order, and what cannot join says why', () => tabs(async open => {
  const page = await open();
  for (const [first, second, joins] of [['b', 'c', true], ['c', 'b', true], ['a', 'd', false], ['d', 'a', false], ['b', 'e', false], ['e', 'b', false]] as const) {
    await several(page);
    await pick(page, first);
    assert.deepEqual([await pick(page, second), await picked(page), await why(page, second) !== ''], [joins, joins ? [first, second].sort().join('') : first, !joins], first + second);
  }
  await several(page);
  assert.deepEqual([await pick(page, 'd', 'a'), await why(page, 'a')], [false, 'A needs B to connect.']);
  assert.ok(await pick(page, 'b', 'a'));
  await page.locator('.pick-go').click();
  assert.equal(await opened(page), 'a+b+d');
}));
test('the card picked last opens the whole selection, so nobody has to scroll back for it', () => tabs(async open => {
  const page = await open(), here = (id: string) => tile(page, id).getByText('Configure together');
  await several(page);
  await pick(page, 'b');
  assert.equal(await here('b').count(), 0, 'one project alone is not configured together');
  await pick(page, 'c');
  assert.deepEqual([await here('b').count(), await here('c').count(), await here('d').count()], [1, 1, 0]);
  await here('c').click();
  assert.equal(await opened(page), 'b+c');
  const bridge = await open();
  await several(bridge);
  assert.ok(await pick(bridge, 'd', 'b', 'a'));
  assert.ok(await button(bridge, 'b').isDisabled(), 'the others need it, so it stays picked');
  await tile(bridge, 'b').getByText('Configure together').click();
  assert.equal(await opened(bridge), 'a+b+d', 'and it opens them as well');
}));
test('a selection in the address keeps every pick, says what is missing, and takes one more', () => tabs(async open => {
  const page = await open('?pick=d,a'), go = page.locator('.pick-go');
  assert.deepEqual([await picked(page), /needs B/.test(await page.locator('#buildTiles .pick-count').innerText()), await go.isDisabled()], ['ad', true, true]);
  assert.deepEqual([await pick(page, 'b'), await go.isDisabled(), await pick(page, 'b'), await picked(page)], [true, false, false, 'abd']);
  const ready = await open('?pick=b,c');
  assert.deepEqual([await picked(ready), await pick(ready, 'd'), await picked(ready)], ['bc', true, 'bcd']);
}));
test('picking by key keeps its place, also where the page around it orders the cards', () => tabs(async open => {
  for (const query of ['', '?reorder=1']) {
    const page = await open(query), on = () => page.evaluate(() => { const el = document.activeElement; return (el?.closest('[data-item]') as HTMLElement | null)?.dataset.item ?? el?.textContent; });
    await pill(page, 'Select multiple').focus();
    await page.keyboard.press('Enter');
    assert.equal(await on(), 'Cancel');
    await button(page, 'b').focus();
    await page.keyboard.press('Space');
    assert.deepEqual([await picked(page), await on()], ['b', 'b']);
    await page.keyboard.press('Tab');
    const order = await page.locator('#buildTiles [data-item]').evaluateAll(els => els.map(el => (el as HTMLElement).dataset.item));
    assert.equal(await on(), order[order.indexOf('b') + 1], query);
  }
}));
test('a card that leads out of the Builder looks like the others, opens its page, and cannot be picked', () => tabs(async (open, context) => {
  const page = await open(), looks = (id: string) => tile(page, id).evaluate(el => {
    const [cover, body] = ['.cover', '.body'].map(part => el.querySelector(part)?.getBoundingClientRect()), { cursor, display } = getComputedStyle(el);
    return { classes: [...el.classList].sort(), cursor, display, rim: getComputedStyle(el, '::before').content, stacked: !!cover && !!body && cover.bottom <= body.top + 1 };
  });
  for (const width of [390, 1280]) {
    await page.setViewportSize({ width, height: 900 });
    const [out, own] = [await looks('r'), await looks('b')];
    assert.deepEqual(out, own);
    assert.ok(out.stacked);
  }
  const [popup] = await Promise.all([context.waitForEvent('page'), tile(page, 'r').locator('.nm').click()]);
  await popup.waitForLoadState('domcontentloaded');
  assert.equal(popup.url(), at.base + '/repo-target');
  await several(page);
  assert.deepEqual([await tile(page, 'r').evaluate(el => el.classList.contains('locked')), await why(page, 'r'), await button(page, 'r').innerText(), await pick(page, 'r'), await picked(page)], [true, 'Opens outside the Builder.', 'Locked', false, '']);
  assert.equal(await picked(await open('?pick=r')), '');
  await page.route('**/variants/_downloads/r.json', async route => { const answer = await route.fetch(); await route.fulfill({ json: { ...await answer.json() as object, files: [{ name: 'Plates', path: 'variants/_downloads/r/plates.zip', bytes: 9, sha256: 'a'.repeat(64) }] } }); });
  await page.reload();
  await tile(page, 'r').waitFor();
  await several(page);
  await pick(page, 'b');
  assert.equal(await why(page, 'r'), 'External Repo cannot connect to this selection.', 'a page of files goes by its name as well');
}));
test('a page of files only leads back to the list it was opened from, not to another site', () => tabs(async (_open, context) => {
  const page = await context.newPage();
  await page.goto(at.base + '/start?lang=en#f');
  assert.equal(await page.locator('a', { hasText: 'All projects' }).first().getAttribute('href'), at.base + '/start?lang=en');
}));
test('All projects returns from a direct project or guide path with only the combined selection', () => tabs(async (open, context) => {
  const page = await context.newPage(), link = page.getByRole('link', { name: 'All projects' });
  const doc = moduleDocument('', `<base data-project-paths href="/"><script id="builder-brand" type="application/json">{"publicOrigin":"${at.base}"}</script><div class="crumbs"></div>`, BOOT + `
    const { projectsHomeAddress, leaveForProjects } = await import('core/projects-home.js');
    const { installProjectLinks } = await import('core/project-links.js');
    installProjectLinks([{ project: 'b', previousSlugs: ['former'] }]);
    const { setCrumbs } = await import('core/primitives.js');
    setCrumbs(document.body, [{ label: 'All projects', href: projectsHomeAddress(), onClick: leaveForProjects }]);`);
  await page.route('https://example.org/**', route => route.fulfill({ contentType: 'text/html', body: '<div id="projects"></div>' }));
  for (const [path, query] of [['/b', ''], ['/c+former/C-D+A-B/former/rails/2', '?pick=b%2Cc']] as const) {
    const direct = at.base + path + '?pick=old&lang=en', home = 'https://example.org/' + query + '#projects';
    await page.route(direct, route => route.fulfill({ contentType: 'text/html', body: doc }));
    await page.goto(direct);
    assert.equal(await link.getAttribute('href'), home);
    await link.click();
    await page.waitForURL(home);
    await page.reload();
    assert.equal(page.url(), home);
    assert.equal(await picked(await open(new URL(page.url()).search)), query ? 'bc' : '');
    await page.goBack();
    assert.equal(page.url(), direct);
    assert.equal(await link.getAttribute('href'), home);
  }
  const direct = page.url();
  await page.route(url => url.pathname === '/builder', route => route.fulfill({ contentType: 'text/html', body: moduleDocument('', '', BOOT) }));
  await page.goto(at.base + '/framed');
  const frame = must(page.frames()[1], 'embedded picker');
  await frame.goto(direct);
  await frame.getByRole('link', { name: 'All projects' }).click();
  await tile(frame, 'b').waitFor();
  assert.equal(await picked(frame), 'bc');
  assert.equal(frame.url(), at.base + '/builder?lang=en&pick=b%2Cc');
}));
test('a project opens again in the build its last one became, and Configure opens its choices', () => tabs(async (open, context) => {
  await context.route('**/plugins/moved/index.js', route => route.fulfill({ contentType: 'text/javascript', body: "export const resolveSavedRoute = ({ project, code }) => code === 'A-B' ? { project, code: 'A-C' } : null;" }));
  const page = await context.newPage(), start = async (address: string) => { await page.goto(at.base + address); await page.locator('a', { hasText: 'All projects' }).first().waitFor(); return new URL(page.url()).hash; };
  assert.deepEqual([await start('/start#f/A-B/top/2'), await start('/moved#f')], ['#f/A-B/top/2', '#f/A-C/top/2']);
  assert.equal(await start('/start?at=page%3AdelivHd#f'), '#f', 'a link to a flagged place is not traded for the last place');
  await Promise.all([page.waitForRequest('**/plugins/moved/index.js'), page.goto(at.base + '/moved?c=A-B')]);
  const list = await open();
  await several(list);
  await pick(list, 'b');
  await pill(list, 'Configure').click();
  assert.deepEqual([await opened(list), new URL(list.url()).hash], ['b', '#b/configure']);
}));

test('the list of projects names the way through one, without a check no guide has', () => tabs(async open => {
  assert.deepEqual(await (await open()).locator('#buildTop .journey .jlbl').allTextContents(), ['Plan', 'Configure', 'Source', 'Prepare', 'Assemble']);
}));
test('About opens over the list and goes back to it', () => tabs(async open => {
  const page = await open(), now = async () => [await page.title(), await page.locator('#aboutPanel').isVisible(), await tile(page, 'b').isVisible()];
  for (const back of [() => page.keyboard.press('Escape'), () => page.locator('#aboutHd .clink').click()]) {
    await page.locator('#aboutOpen').click();
    await page.locator('#aboutVersions', { hasText: '2026.12.11' }).waitFor();
    assert.deepEqual([await now(), (await page.locator('#aboutHd .lead').textContent())?.includes('revision'), await page.locator('#aboutVersions').textContent(), await page.locator('#aboutLicences .bcname').allTextContents()], [['About | ' + THEME.name, true, false], false, 'Builder2026.12.11 · abc1234', ['Code', 'Assets']], 'without a project it speaks of no revision and no geometry');
    await back();
    assert.deepEqual([await now(), await page.evaluate(() => document.activeElement?.id)], [[THEME.name, false, true], 'aboutOpen']);
  }
}));

/** Waits until the films of these cards, and no others, are seen. */
const plays = (page: Page | Frame, ...expected: string[]) => page.waitForFunction(ids => {
  const films = [...document.querySelectorAll('.project-film')];
  return films.length === ids.length && films.every(film => film.classList.contains('is-shown') && ids.includes(film.closest<HTMLElement>('[data-item]')?.dataset.item ?? ''));
}, expected);
test('a card plays its film while it is pointed at, runs home when let go, and loads nothing before', () => tabs(async open => {
  const page = await open(), films: string[] = [], film = page.locator('.project-film');
  page.on('request', request => { if (request.url().includes('_films')) films.push(new URL(request.url()).pathname); });
  for (const id of ['a', 'b']) {
    await tile(page, id).hover();
    await plays(page, id);
    await page.waitForFunction(() => (document.querySelector<HTMLVideoElement>('.project-film')?.currentTime ?? 0) > .25);
    const before = await film.evaluate((own: HTMLVideoElement) => own.currentTime);
    await page.mouse.move(1, 1);
    const after = await film.evaluate((own: HTMLVideoElement) => ({ time: own.currentTime, rate: own.playbackRate }));
    assert.ok(after.rate > 1 && Math.abs(after.time - (2 - before)) < .3, `${id}: letting go at ${String(before)} turns to the same picture on the way home, not ${String(after.time)}`);
    await plays(page);
  }
  assert.deepEqual(films, ['/variants/_films/a.webm', '/variants/_films/b.webm'], 'each film loads once, when its card is pointed at');
  for (const id of ['a', 'b']) { await tile(page, id).hover(); await plays(page, id); }
  await page.mouse.move(1, 1);
  await tile(page, 'c').hover();
  await plays(page);
  await Promise.all([page.waitForResponse(response => response.url().endsWith('/e.mp4')), tile(page, 'e').hover()]);
  await plays(page);
  await tile(page, 'd').hover();
  await plays(page, 'd');
  assert.deepEqual(films.slice(-2), ['/variants/_films/d.webm', '/variants/_films/d.mp4'], 'a browser that cannot play the first format takes the other');
}));
test('a film follows the keyboard, and stays away with reduced motion', () => tabs(async open => {
  const page = await open();
  await button(page, 'a').focus();
  for (const key of ['Shift+Tab', 'Tab']) await page.keyboard.press(key);
  await plays(page, 'a');
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await plays(page);
  await page.clock.install();
  await tile(page, 'b').hover();
  await page.clock.runFor(1000);
  assert.equal(await page.locator('.project-film').count(), 0);
}));
test('on a phone the card in the middle plays, also when the list is inside another page', () => tabs(async open => {
  const page = await open(), middle = (on: Page | Frame) => tile(on, 'b').locator('.cover').evaluate(cover => { cover.scrollIntoView({ block: 'center' }); });
  await middle(page);
  await plays(page, 'b');
  await page.goto(at.base + '/framed');
  const frame = must(page.frames()[1], 'the page inside');
  await tile(frame, 'b').locator('.cover').waitFor();
  assert.equal(await frame.locator('.project-film').count(), 0);
  await middle(frame);
  await plays(frame, 'b');
}, { viewport: { width: 390, height: 500 }, hasTouch: true, isMobile: true }));
