import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { ROOT, launchHeadlessBrowser, runThemeWalkthrough, stageWalkthroughProject } from './theme_walkthrough.support.ts';
import { NEUTRAL_THEME } from '../../core/theme.ts';

const FIXTURE_THEME = path.join(ROOT, 'tests', 'fixtures', 'theme', 'acme');

test('a theme changes nothing but looks across project picker, Configure, stage and step playback', async () => {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'theme-parity-'));
  const projectDir = stageWalkthroughProject(scratch);
  const oneFileTheme = path.join(scratch, 'one-file-theme');
  fs.mkdirSync(oneFileTheme, { recursive: true });
  fs.writeFileSync(path.join(oneFileTheme, 'theme.json'), JSON.stringify({ name: 'My Guides' }));
  const browser = await launchHeadlessBrowser();
  try {
    const [unthemed, fixture, oneFile] = await Promise.all([
      runThemeWalkthrough(browser, projectDir, null),
      runThemeWalkthrough(browser, projectDir, FIXTURE_THEME),
      runThemeWalkthrough(browser, projectDir, oneFileTheme),
    ]);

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
