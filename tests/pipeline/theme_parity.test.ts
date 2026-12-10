import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { ROOT, launchHeadlessBrowser, runThemeWalkthrough, stageWalkthroughProject, startPreviewServer } from './theme_walkthrough.support.ts';
import { NEUTRAL_THEME } from '../../core/theme.ts';
import { UNWRITTEN_GUIDE_INTRO } from '../../core/deploy-flags.ts';

const FIXTURE_THEME = path.join(ROOT, 'tests', 'fixtures', 'theme', 'acme');

test('a theme changes nothing but looks across project picker, Configure, stage and step playback', async () => {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'theme-parity-'));
  const projectDir = stageWalkthroughProject(scratch);
  const oneFileTheme = path.join(scratch, 'one-file-theme');
  fs.mkdirSync(oneFileTheme, { recursive: true });
  fs.writeFileSync(path.join(oneFileTheme, 'theme.json'), JSON.stringify({ name: 'My Guides' }));
  const browser = await launchHeadlessBrowser();
  try {
    const unthemed = await runThemeWalkthrough(browser, projectDir, null);
    const fixture = await runThemeWalkthrough(browser, projectDir, FIXTURE_THEME);
    const oneFile = await runThemeWalkthrough(browser, projectDir, oneFileTheme);

    assert.equal(unthemed.topLeftTitle, NEUTRAL_THEME.name);
    assert.equal(fixture.topLeftTitle, 'ACME Builder');
    assert.equal(oneFile.topLeftTitle, 'My Guides');

    const behaviour = ({ topLeftTitle: _, ...rest }: typeof unthemed) => rest;
    assert.deepEqual(behaviour(fixture), behaviour(unthemed), 'fixture theme behaves identically to unthemed');
    assert.deepEqual(behaviour(oneFile), behaviour(unthemed), 'one-file theme behaves identically to unthemed');
    assert.ok(unthemed.configureBefore.visibleParts > 0, 'Configure shows 3D parts');
    assert.notEqual(unthemed.configureBefore.selected['family'], unthemed.configureAfter.selected['family'], 'Configure changed an option');
    assert.notEqual(unthemed.step1.title, unthemed.step2.title, 'stepping once advanced the step');
    assert.ok(unthemed.step2.visibleParts > unthemed.step1.visibleParts, 'stepping once revealed more parts');
  } finally {
    await browser.close();
    fs.rmSync(scratch, { recursive: true, force: true });
  }
});

test('a freshly imported project without a sequence opens into the unwritten-guide state with zero optional-file 404s', async () => {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'fresh-import-'));
  const projectDir = stageWalkthroughProject(scratch);
  fs.rmSync(path.join(projectDir, 'guide', 'sequence.json'), { force: true });
  const server = await startPreviewServer({ projectDir });
  const browser = await launchHeadlessBrowser();
  try {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await context.newPage();
    page.setDefaultTimeout(30_000);
    const pageErrors: string[] = [];
    const httpErrors: string[] = [];
    page.on('pageerror', error => pageErrors.push(String(error)));
    page.on('response', response => {
      const pathname = new URL(response.url()).pathname;
      if (response.status() >= 400 && pathname !== '/favicon.ico' && pathname !== '/catalogue.json') {
        httpErrors.push(`${response.status()} ${response.url()}`);
      }
    });
    await page.goto(`${server.base}/builder.html`);
    await page.locator('body.booted').waitFor({ state: 'attached' });
    await page.locator('#buildTiles .projtile').first().click();
    await page.locator('body.booted').waitFor({ state: 'attached' });
    await page.locator('#buildTiles .cfgtile').waitFor({ state: 'visible' });
    await page.locator('#buildTiles .cfgtile').click();
    await page.locator('#cfgDone').waitFor({ state: 'visible' });
    await page.locator('#cfgDone').click();
    await page.locator('#buildTiles .soontile').waitFor({ state: 'visible' });
    const bootFailed = await page.locator('body.bootfailed').count();
    const intro = (await page.locator('#buildHd').innerText()).trim();
    assert.equal(bootFailed, 0, 'freshly imported project does not hit the fatal boot error');
    assert.ok(intro.includes(UNWRITTEN_GUIDE_INTRO), `expected unwritten guide intro, got: ${intro}`);
    assert.deepEqual(pageErrors, [], 'no uncaught page errors');
    assert.deepEqual(httpErrors, [], 'no failed HTTP responses for optional files');
    await context.close();
  } finally {
    await browser.close();
    await server.close();
    fs.rmSync(scratch, { recursive: true, force: true });
  }
});
