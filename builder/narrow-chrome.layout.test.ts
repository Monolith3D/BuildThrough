import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { chromium, type Page } from 'playwright';
import { builderShellHTML } from './shell.ts';

const root = new URL('../', import.meta.url);
const sheets = ['assets/monolith-ui-contracts.css', 'assets/monolith-ui-primitives.css', 'core/tokens.css',
  'core/types.css', 'core/showroom.css', 'core/chrome.css', 'core/studio.css', 'core/edge-fade.css'];
const page = (body: string) => '<!doctype html><html class="dev-pointer" data-device="desktop" data-corner-slot="header"><head>'
  + sheets.map(file => '<style>' + readFileSync(new URL(file, root), 'utf8') + '</style>').join('')
  + '</head><body class="m-ui-root ' + body + '">' + builderShellHTML() + '</body></html>';
const box = (p: Page, selector: string) => p.locator(selector).first().evaluate(el => { const r = el.getBoundingClientRect(); return { left: r.left, right: r.right, width: r.width }; });

test('on a narrow window the assembly toolbar stays clear of the Builder name', async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    for (const width of [320, 360, 390, 430, 1024]) {
      const p = await browser.newPage({ viewport: { width, height: 720 } });
      await p.setContent(page('preview'));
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
      await p.close();
    }
  } finally { await browser.close(); }
});

test('the Download card wraps the note beside NOTICE.txt instead of cutting it off', async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    for (const width of [320, 360, 390, 1024]) {
      const p = await browser.newPage({ viewport: { width, height: 720 } });
      await p.setContent(page('deliv'));
      await p.evaluate(() => {
        const list = document.getElementById('pkgList');
        if (!list) throw new Error('no package list');
        list.innerHTML = '<div class="pkgrow">NOTICE.txt<span>where the files come from, and their licences</span></div>';
        list.style.maxWidth = '280px';
      });
      const list = await box(p, '#pkgList'), note = await box(p, '#pkgList .pkgrow span');
      assert.ok(note.right <= list.right + 0.5, `${width} px: the note ends at ${note.right} px, the card at ${list.right} px`);
      await p.close();
    }
  } finally { await browser.close(); }
});
