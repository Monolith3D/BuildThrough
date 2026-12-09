// Focus and theme regressions against the real browser modules and stylesheet cascade.
// Run after the browser build: node --test tests/browser/chrome.test.ts
// Kept out of the Node quick suite, which does not require an installed browser.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { chromium, type Browser, type Page } from 'playwright';

const root = path.resolve(import.meta.dirname, '../..');
const sheets = ['assets/monolith-ui-contracts.css', 'assets/monolith-ui-primitives.css',
  'core/tokens.css', 'core/types.css', 'core/chrome.css'];
const html = '<!DOCTYPE html><html><head><script type="importmap">'
  + JSON.stringify({ imports: { three: '/node_modules/three/build/three.module.js', 'three/addons/': '/node_modules/three/examples/jsm/' } })
  + '</script>' + sheets.map(file => `<link rel="stylesheet" href="/${file}">`).join('')
  + '</head><body class="m-ui-root"><button id="opener">Open</button>'
  + '<button id="shared" class="m-ui-button m-ui-button--primary">Shared</button>'
  + '<button id="local" class="dbtn dok">Builder</button></body></html>';
const server = http.createServer((request, response) => {
  const url = new URL(request.url ?? '/', 'http://localhost');
  if (url.pathname === '/') {
    response.setHeader('Content-Type', 'text/html');
    response.end(html);
    return;
  }
  const file = path.resolve(root, '.' + decodeURIComponent(url.pathname));
  if (!file.startsWith(root + path.sep)) { response.writeHead(403); response.end(); return; }
  try {
    response.setHeader('Content-Type', file.endsWith('.css') ? 'text/css' : file.endsWith('.json') ? 'application/json' : 'text/javascript');
    response.end(fs.readFileSync(file));
  } catch { response.writeHead(404); response.end(); }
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

async function focused(page: Page): Promise<string> {
  return page.evaluate(() => document.activeElement?.id ?? '');
}

async function settledDialog(page: Page): Promise<void> {
  // show() focuses synchronously, on the next frame and after 40 ms. Wait for
  // both browser queues before sending keys, including on a busy test host.
  await page.evaluate(() => Promise.all([
    new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))),
    new Promise<void>(resolve => setTimeout(resolve, 60)),
  ]));
}

test('dialog tab order contains panel, heading and boundary focus, then restores the opener', async () => {
  const page = await browser.newPage();
  try {
    await page.goto(base);
    await page.locator('#opener').focus();
    await page.evaluate(async () => {
      const chromePath = '/core/chrome.js', controlPath = '/core/app-control.js';
      const chrome = await import(chromePath) as typeof import('../../core/chrome.js');
      const control = await import(controlPath) as typeof import('../../core/app-control.js');
      document.addEventListener('keydown', control.handleModeKey);
      const shell = chrome.dialogShell(
        '<h2 id="heading" tabindex="-1">Keyboard test</h2><button id="first">First</button>'
        + '<button tabindex="-1">Not tabbable</button><fieldset disabled><button>Disabled</button></fieldset>'
        + '<div inert><button>Inert</button></div><button style="visibility:hidden">Hidden</button>'
        + '<button id="last">Last</button>');
      shell.show();
      shell.q('#first')?.addEventListener('click', () => {
        const child = chrome.dialogShell('<button id="child">Child</button>');
        child.show();
      });
    });
    await settledDialog(page);
    assert.equal(await page.locator('[role=dialog]').evaluate(el => el === document.activeElement), true);
    await page.keyboard.press('Shift+Tab');
    assert.equal(await focused(page), 'last');
    await page.keyboard.press('Tab');
    assert.equal(await focused(page), 'first');
    await page.keyboard.press('Tab');
    assert.equal(await focused(page), 'last');
    await page.locator('#heading').focus();
    await page.keyboard.press('Tab');
    assert.equal(await focused(page), 'first');
    await page.locator('#heading').focus();
    await page.keyboard.press('Shift+Tab');
    assert.equal(await focused(page), 'last');
    await page.locator('#first').click();
    await settledDialog(page);
    await page.keyboard.press('Shift+Tab');
    assert.equal(await focused(page), 'child');
    await page.keyboard.press('Escape');
    await page.locator('#child').waitFor({ state: 'detached' });
    assert.equal(await focused(page), 'first');
    await page.keyboard.press('Escape');
    await page.locator('[role=dialog]').waitFor({ state: 'detached' });
    assert.equal(await focused(page), 'opener');

    await page.evaluate(async () => {
      const modulePath = '/core/chrome.js';
      const chrome = await import(modulePath) as typeof import('../../core/chrome.js');
      chrome.dialogShell('<h2>Nothing to tab to</h2>').show();
    });
    await settledDialog(page);
    for (const key of ['Tab', 'Shift+Tab']) {
      await page.keyboard.press(key);
      assert.equal(await page.locator('[role=dialog]').evaluate(el => el === document.activeElement), true);
    }
  } finally { await page.close(); }
});

test('shared theme changes reach existing Builder buttons at desktop and phone widths', async () => {
  const page = await browser.newPage();
  try {
    for (const viewport of [{ width: 1600, height: 900 }, { width: 390, height: 844 }]) {
      await page.setViewportSize(viewport);
      await page.goto(base);
      const colors = () => page.evaluate(() => ['shared', 'local'].map(id => {
        const element = document.getElementById(id);
        if (!element) throw new Error('Missing theme fixture ' + id);
        return getComputedStyle(element).backgroundColor;
      }));
      assert.deepEqual(await colors(), ['rgb(116, 80, 182)', 'rgb(116, 80, 182)']);
      await page.evaluate(() => document.documentElement.style.setProperty('--m-ui-color-action', 'rgb(10, 20, 30)'));
      await page.waitForFunction(() => ['shared', 'local'].every(id => {
        const element = document.getElementById(id);
        return element && getComputedStyle(element).backgroundColor === 'rgb(10, 20, 30)';
      }));
      assert.deepEqual(await colors(), ['rgb(10, 20, 30)', 'rgb(10, 20, 30)']);
    }
  } finally { await page.close(); }
});
