// The Share dialog in a real browser: the address it shows, the QR code it draws and the link it copies are one
// address, even when the page address moves on while the dialog is open (playback, browser Back).
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import type { Browser } from 'playwright';
import { openPages, pageHtml } from '../tests/pages.support.ts';

const html = pageHtml(['core/tokens.css', 'core/chrome.css'], '<button id="opener">Share</button>');
let browser: Browser;
let base: string;
let close: () => Promise<void>;
before(async () => { ({ browser, base, close } = await openPages(() => ({ '/builder.html': html }))); });
after(() => close());

test('the shown link, the QR code and Copy link name the address the dialog opened with', async () => {
  const context = await browser.newContext();
  try {
    const page = await context.newPage();
    await page.goto(base + '/builder.html#project/CODE/front-idlers/1');
    const result = await page.evaluate(async () => {
      const chromePath = '/core/chrome.js';
      const chrome = await import(chromePath) as typeof import('./chrome.ts');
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
