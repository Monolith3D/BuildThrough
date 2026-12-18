// The Share dialog in a real browser: the address it shows, the QR code it draws and the link it copies are one
// address, even when the page address moves on while the dialog is open (playback, browser Back).
// Run after the browser build: node --test core/share-dialog.browser.test.ts
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { chromium, type Browser } from 'playwright';

const root = path.resolve(import.meta.dirname, '..');
const html = '<!DOCTYPE html><html><head><script type="importmap">'
  + JSON.stringify({ imports: { three: '/node_modules/three/build/three.module.js', 'three/addons/': '/node_modules/three/examples/jsm/' } })
  + '</script>' + ['core/tokens.css', 'core/chrome.css'].map(file => `<link rel="stylesheet" href="/${file}">`).join('') + '</head><body class="m-ui-root"><button id="opener">Share</button></body></html>';
const server = http.createServer((request, response) => {
  const url = new URL(request.url ?? '/', 'http://localhost');
  if (url.pathname === '/builder.html') {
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

test('the shown link, the QR code and Copy link name the address the dialog opened with', async () => {
  const context = await browser.newContext();
  try {
    const page = await context.newPage();
    await page.goto(base + '/builder.html#project/CODE/front-idlers/1');
    const result = await page.evaluate(async () => {
      const chromePath = '/core/chrome.js';
      const chrome = await import(chromePath) as typeof import('./chrome.js');
      let copied = '';
      Object.defineProperty(navigator, 'clipboard', { value: { writeText: async (text: string) => { copied = text; } } });
      const shell = chrome.shareDialog({ url: () => location.href });
      const shown = (shell.q('.qrlink')?.textContent ?? '').replace(/\s/g, '');
      history.replaceState(null, '', '#project/CODE/front-idlers/12');
      (shell.q('.dqr') as HTMLButtonElement).click();
      (shell.q('.dcopy') as HTMLButtonElement).click();
      const card = shell.q('.qrcard') as HTMLElement;
      for (let i = 0; i < 200 && !card.querySelector('svg'); i++) await new Promise(resolve => requestAnimationFrame(resolve));
      for (let i = 0; i < 200 && !copied; i++) await new Promise(resolve => requestAnimationFrame(resolve));
      const expected = document.createElement('div');
      expected.innerHTML = await chrome.genQrSvg(shown);
      return { shown, drawn: card.innerHTML, expected: expected.innerHTML, copied };
    });
    assert.match(result.shown, /front-idlers\/1$/);
    assert.equal(result.drawn, result.expected, 'the QR code encodes the shown link');
    assert.equal(result.copied, result.shown, 'Copy link copies the shown link');
  } finally { await context.close(); }
});
