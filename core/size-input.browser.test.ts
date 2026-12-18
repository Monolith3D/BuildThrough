// Typing a size into Configure, in a real browser: the shipped Configure panel with one size field, typed into and left
// the way a person does (select the number, type, then Tab or Enter).
// Run after the browser build: node --test core/size-input.browser.test.ts
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { chromium, type Browser, type Page } from 'playwright';

const root = path.resolve(import.meta.dirname, '..');
const sheets = ['assets/monolith-ui-contracts.css', 'assets/monolith-ui-primitives.css', 'core/tokens.css', 'core/types.css',
  'core/chrome.css', 'core/studio.css'];
const BOOT = `
  const { setMatrix } = await import('/core/state-matrix.js');
  const { CONFIGURATION_STATE, setConfiguration } = await import('/core/state-configuration.js');
  const ui = await import('/core/config-ui.js');
  setMatrix('MAT', { version: 1, axes: [], sections: [], rows: [],
    dimensions: [{ id: 'bx', label: 'Build X', unit: 'mm', min: 150, max: 500, step: 1, default: 250 }] });
  setConfiguration('treeCfg', {});
  setConfiguration('cfgSize', { bx: 325 });
  const render = () => ui.buildConfigPanel({ target: 'cfgSel', rerender: render, preview: () => {}, syncUrl: () => {} });
  render();
  window.size = () => CONFIGURATION_STATE.cfgSize.bx;
  window.holdForUnreadSize = ui.holdForUnreadSize;
  document.body.dataset.ready = '1';`;
const html = '<!DOCTYPE html><html><head><script type="importmap">'
  + JSON.stringify({ imports: { three: '/node_modules/three/build/three.module.js', 'three/addons/': '/node_modules/three/examples/jsm/' } })
  + '</script>' + sheets.map(file => `<link rel="stylesheet" href="/${file}">`).join('')
  + '</head><body class="m-ui-root config"><div class="cfg-selector" id="cfgSel"></div><button id="done">Done</button>'
  + '<script type="module">' + BOOT + '</script></body></html>';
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
  const file = path.resolve(root, '.' + decodeURIComponent(url.pathname));
  if (!file.startsWith(root + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) { response.writeHead(404); response.end(); return; }
  response.setHeader('Content-Type', file.endsWith('.css') ? 'text/css' : file.endsWith('.json') ? 'application/json' : 'text/javascript');
  response.end(fs.readFileSync(file));
});
let browser: Browser;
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

async function sizePage(): Promise<Page> {
  const page = await browser.newPage();
  page.setDefaultTimeout(10_000);
  const errors: string[] = [];
  page.on('pageerror', error => { errors.push(String(error)); });
  await page.goto(base + '/');
  try { await page.locator('body[data-ready="1"]').waitFor({ state: 'attached' }); }
  catch (error) { throw new Error('Configure did not show: ' + errors.join('; '), { cause: error }); }
  return page;
}
const field = (page: Page) => page.locator('#cfgSel .stepin');
const note = (page: Page) => page.locator('#cfgSel .csnote');
const size = (page: Page) => page.evaluate(() => (window as unknown as { size: () => number }).size());
async function type(page: Page, text: string, leave: 'Tab' | 'Enter' | 'Done' = 'Tab'): Promise<void> {
  await field(page).click();
  await field(page).press('ControlOrMeta+A');
  if (text) await page.keyboard.type(text); else await page.keyboard.press('Backspace');
  if (leave === 'Done') await page.locator('#done').click();
  else await page.keyboard.press(leave);
}

test('a size typed with its unit or a decimal comma is the size that was meant', async () => {
  const page = await sizePage();
  try {
    await type(page, '300 mm', 'Done');
    assert.equal(await size(page), 300, '"300 mm" is 300');
    assert.equal(await field(page).inputValue(), '300');
    await type(page, '301mm');
    assert.equal(await size(page), 301, '"301mm" is 301');
    await type(page, '275,5', 'Enter');
    assert.equal(await size(page), 276, '"275,5" rounds like 275.5');
    assert.equal(await note(page).isVisible(), false, 'a size that is read needs no note');
  } finally { await page.close(); }
});

test('an empty field keeps the size in effect, never the default', async () => {
  const page = await sizePage();
  try {
    await type(page, '', 'Done');
    assert.equal(await size(page), 325);
    assert.equal(await field(page).inputValue(), '325', 'the field shows the size in effect again');
  } finally { await page.close(); }
});

test('a size that cannot be read is refused with a plain message and holds Done', async () => {
  const page = await sizePage();
  try {
    await type(page, '30 cm', 'Done');
    assert.equal(await size(page), 325, 'the size in effect stays');
    assert.equal(await field(page).inputValue(), '30 cm', 'what was typed stays in view to be corrected');
    assert.equal(await field(page).getAttribute('aria-invalid'), 'true');
    assert.equal(await note(page).innerText(), 'Type a number of mm, for example 325.');
    assert.equal(await page.evaluate(() => (window as unknown as { holdForUnreadSize: () => boolean }).holdForUnreadSize()), true, 'Done waits');
    assert.equal(await page.evaluate(() => document.activeElement?.classList.contains('stepin')), true, 'and points at the field');
    await type(page, '310', 'Enter');
    assert.equal(await size(page), 310);
    assert.equal(await field(page).getAttribute('aria-invalid'), null);
    assert.equal(await note(page).isVisible(), false);
    assert.equal(await page.evaluate(() => (window as unknown as { holdForUnreadSize: () => boolean }).holdForUnreadSize()), false, 'Done goes on');
  } finally { await page.close(); }
});

test('a size outside the range is brought inside it and says so', async () => {
  const page = await sizePage();
  try {
    await type(page, '900');
    assert.equal(await size(page), 500);
    assert.equal(await field(page).inputValue(), '500');
    assert.equal(await note(page).innerText(), 'Build X goes from 150 to 500 mm.');
    await page.locator('#cfgSel .stepdn').click();
    assert.equal(await size(page), 499);
    assert.equal(await note(page).isVisible(), false, 'the note leaves with the next change');
  } finally { await page.close(); }
});
