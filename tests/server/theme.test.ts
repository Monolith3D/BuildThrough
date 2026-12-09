import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { NEUTRAL_THEME, parseTheme } from '../../core/theme.ts';
import { titleHTML } from '../../core/primitives.js';
import { NEUTRAL_HEAD, SITE_HOME_ENV, loadTheme, pageTheme, themeLeaks, themePage, themeSettings } from '../../server/theme.ts';

const ROOT = path.resolve(import.meta.dirname, '../..');
const FIXTURE_THEME = path.join(ROOT, 'tests', 'fixtures', 'theme', 'acme');
const ACME = loadTheme(ROOT, FIXTURE_THEME);

test('a theme is the neutral one with the fields it sets, and a field it cannot read is refused', () => {
  assert.equal(NEUTRAL_THEME.name, 'BuildThrough');
  assert.deepEqual(parseTheme({}), NEUTRAL_THEME);
  assert.equal(parseTheme({ name: 'Acme Guides' }).prefix, '', 'a field left out stays neutral');
  assert.throws(() => parseTheme({ colour: 'red' }), /colour/, 'an unknown field is refused, not ignored');
  assert.throws(() => parseTheme({ name: 3 }), /name/);
  assert.throws(() => parseTheme({ lockups: { Builder: 1 } }), /lockups/);
  assert.throws(() => parseTheme({ copy: { 'builder.tile.prepare': 'note' } }), /copy/);
  assert.throws(() => parseTheme({ publicOrigin: 'not an address' }));
  assert.throws(() => loadTheme(ROOT, 'nonexistent'), /no theme/);
});

test('a theme loads identically by name in themes/ or by folder path anywhere on disk', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'theme-root-'));
  try {
    fs.cpSync(FIXTURE_THEME, path.join(root, 'themes', 'acme'), { recursive: true });
    const byName = loadTheme(root, 'acme');
    assert.equal(byName.name, ACME.name);
    assert.deepEqual(byName.theme, ACME.theme);
    assert.deepEqual(byName.home, ACME.home);
    assert.equal(byName.head, ACME.head);
    assert.deepEqual([...byName.files.keys()], [...ACME.files.keys()]);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('the smallest theme is one file holding only theme.json with a name', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'one-file-theme-'));
  try {
    fs.writeFileSync(path.join(dir, 'theme.json'), JSON.stringify({ name: 'My Guides' }));
    const loaded = loadTheme(ROOT, dir);
    assert.equal(loaded.theme.name, 'My Guides');
    assert.equal(loaded.theme.wordmark, '');
    assert.deepEqual(loaded.theme.lockups, {});
    assert.equal(loaded.home, null);
    assert.equal(loaded.files.size, 0);
    assert.equal(loaded.head, '<title>My Guides</title>\n<link rel="icon" href="favicon.svg" type="image/svg+xml">\n');
    assert.equal(titleHTML(undefined, 't-title', loaded.theme), '<span class="t-title"><span class="lockup">My Guides</span></span>');
    const html = '<!DOCTYPE html>\n<html lang="en">\n<head>\n' + NEUTRAL_HEAD + '</head>\n<body></body>\n</html>\n';
    const worn = themePage(html, loaded);
    assert.deepEqual(pageTheme(worn), loaded.theme);
    assert.throws(() => themePage(worn, loaded), /neutral head/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a theme folder holding script or module code is refused', () => {
  for (const rel of ['plugin.js', 'files/assets/brand/hook.mjs', 'helper.ts']) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'theme-code-'));
    try {
      fs.writeFileSync(path.join(dir, 'theme.json'), JSON.stringify({ name: 'Bad Theme' }));
      const target = path.join(dir, rel);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, 'export const x = 1;\n');
      assert.throws(() => loadTheme(ROOT, dir), /a theme is values and images/, rel);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

test('the title defaults to BuildThrough without a theme, and comes from the theme when one is set', () => {
  assert.equal(titleHTML(undefined, 't-title', NEUTRAL_THEME), '<span class="t-title"><span class="lockup">BuildThrough</span></span>');
  assert.equal(titleHTML(undefined, 't-title', ACME.theme),
    '<span class="t-title lockup-baked"><span class="lockup" data-lockup="builder">ACME Builder</span></span>');
  assert.equal(titleHTML('Guide', 't-title', ACME.theme), '<span class="t-title"><span class="lockup">ACME</span> Guide</span>',
    'a label with no art keeps the wordmark beside it');
  assert.equal(titleHTML(undefined, 't-title', parseTheme({ name: 'North Guide', wordmark: 'NORTH' })),
    '<span class="t-title"><span class="lockup">NORTH</span> Guide</span>');
});

test('a page wears the theme: its head in place of the neutral one, and its words in the page', () => {
  const html = '<!DOCTYPE html>\n<html lang="en">\n<head>\n' + NEUTRAL_HEAD + '</head>\n<body></body>\n</html>\n';
  assert.deepEqual(pageTheme(html), NEUTRAL_THEME);
  const worn = themePage(html, ACME);
  assert.ok(!worn.includes(NEUTRAL_HEAD) && worn.includes(ACME.head));
  assert.deepEqual(pageTheme(worn), ACME.theme);
  assert.throws(() => themePage(worn, ACME), /neutral head/, 'a page wears one theme');
  for (const [, href] of ACME.head.matchAll(/href="([^"]+)"/g)) assert.ok(ACME.files.has(String(href)), `the theme ships ${String(href)}`);
});

test('a site links home only to the addresses of its theme, where the settings file kept them', () => {
  const settings = { version: 1, _rev: 3, projectsHome: { main: 'https://old.example/#projects' }, projectAvailability: {} };
  const worn = themeSettings(settings, ACME);
  assert.deepEqual(Object.keys(worn), ['version', '_rev', 'projectsHome', 'projectAvailability']);
  assert.deepEqual(worn['projectsHome'], ACME.home);
  assert.deepEqual(themeSettings(settings, null), { version: 1, _rev: 3, projectAvailability: {} }, 'a neutral site links to no home');
});

test('a lane address that is not public comes from the site\'s own configuration, not from the theme', () => {
  const own = (JSON.parse(fs.readFileSync(path.join(FIXTURE_THEME, 'theme.json'), 'utf8')) as { home: Record<string, string> }).home;
  assert.deepEqual(Object.keys(own), ['main'], 'the theme carries only the public address');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'site-home-'));
  const saved = process.env[SITE_HOME_ENV];
  try {
    const file = path.join(dir, 'home.json');
    fs.writeFileSync(file, JSON.stringify({ acme: { dev: 'https://preview.example/#projects' }, other: { dev: 'https://other.example/' } }));
    process.env[SITE_HOME_ENV] = file;
    const home = loadTheme(ROOT, FIXTURE_THEME).home;
    assert.deepEqual(home, { dev: 'https://preview.example/#projects', main: own['main'] }, 'its lanes join the theme\'s own');
    assert.deepEqual(Object.keys(home ?? {}), ['dev', 'main'], 'in lane name order, so the settings bytes do not depend on which file named a lane');
    fs.writeFileSync(file, JSON.stringify({ acme: { dev: 'not an address' } }));
    assert.throws(() => loadTheme(ROOT, FIXTURE_THEME), /home is a map of lanes to addresses/);
    process.env[SITE_HOME_ENV] = path.join(dir, 'missing.json');
    assert.throws(() => loadTheme(ROOT, FIXTURE_THEME), /cannot be read/, 'a configured file that is missing is refused');
  } finally {
    if (saved === undefined) delete process.env[SITE_HOME_ENV];
    else process.env[SITE_HOME_ENV] = saved;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a site packaged without a theme carries none of its files, words or addresses, and ordinary Builder text is never a leak', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'theme-leaks-'));
  const oneFileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'theme-one-file-'));
  const write = (file: string, bytes: string | Buffer): void => {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.writeFileSync(path.join(dir, file), bytes);
  };
  try {
    fs.writeFileSync(path.join(oneFileDir, 'theme.json'), JSON.stringify({ name: 'My Guides' }));
    const oneFile = loadTheme(ROOT, oneFileDir);
    write('core/app.js', 'const key = "acme_builder_settings_v1", flags = globalThis.ACME_DEPLOY_FLAGS, title = "Builder", tool = "BuildThrough", sub = "Guides";');
    write('core/frame.js', 'const note = "Acme Example baked CAD";');
    write('variants/_settings/builder.json', '{"projectsHome":{"main":"https://acme.example/#projects"}}');
    write('NOTICE.txt', 'Copyright (c) 2026 Acme contributors\n');
    assert.deepEqual(themeLeaks(dir, ACME, ['Acme Example']), [], 'ordinary Builder text, identifiers, a project\'s name, project data and notices are not leaks');
    assert.deepEqual(themeLeaks(dir, oneFile, []), [], 'an individual word of a theme name is not a leak');
    write('core/shell.js', '<span class="lockup">ACME</span>');
    write('core/link.js', 'const origin = "https://build.acme.example";');
    write('core/onefile.js', 'const heading = "My Guides";');
    write('assets/brand/mark.svg', fs.readFileSync(String(ACME.files.get('assets/brand/acme-icon.svg'))));
    assert.deepEqual(themeLeaks(dir, ACME, ['Acme Example']), [
      'assets/brand/mark.svg: a file of theme acme',
      'core/link.js: "build.acme.example" of theme acme',
      'core/shell.js: "ACME" of theme acme',
    ]);
    assert.deepEqual(themeLeaks(dir, oneFile, []), [
      `core/onefile.js: "My Guides" of theme ${oneFile.name}`,
    ]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(oneFileDir, { recursive: true, force: true });
  }
});

test('the old --brand option is refused with a plain error naming --theme', () => {
  for (const args of [
    ['scripts/serve.ts', '--brand', 'acme'],
    ['pipeline/package_builder_deploy.ts', '--out', '/tmp/unused', '--brand', 'acme'],
    ['pipeline/deploy_builder.ts', '--out', '/tmp/unused', '--brand', 'acme'],
    ['scripts/pinned_guides.ts', 'check', '--brand', 'acme'],
  ]) {
    const result = spawnSync(process.execPath, args, { cwd: ROOT, encoding: 'utf8' });
    assert.equal(result.status, 2, args.join(' '));
    assert.match(result.stderr, /--brand was renamed to --theme/, args.join(' '));
  }
});
