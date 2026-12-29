// The About page: which code and geometry the Builder uses under which licence, and which Builder this is.
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import { threePackageFile } from '../pipeline/three_package.ts';
import { aboutGroups, builderVersionText, fetchBuilderVersion, LICENCE_GROUPS, licenceCount, licenceGroupsHTML, licenceRowHTML, packageNoticeText, versionRowsHTML, VERSION_UNAVAILABLE } from './about-surface.js';

const file = (path: string) => new URL('../' + path, import.meta.url);

test('every licence is named, leads to its source, and its text ships with the Builder', () => {
  const items = LICENCE_GROUPS.flatMap(group => group.items), text = 'assets/licences/LGPL-2.1.txt';
  assert.deepEqual(items.map(item => [item.name.split(/ \(|,/)[0], item.licence, item.source, item.text]), [
    ['replicad-opencascadejs', 'LGPL-2.1', 'https://github.com/sgenoud/replicad/tree/main/packages/replicad-opencascadejs', text],
    ['Open CASCADE Technology', 'LGPL-2.1', 'https://github.com/Open-Cascade-SAS/OCCT', text],
    ['three.js', 'MIT', 'https://github.com/mrdoob/three.js/tree/r179', 'vendor/three/LICENSE.txt'],
    ['meshoptimizer', 'MIT', 'https://github.com/zeux/meshoptimizer', 'assets/licences/meshoptimizer.txt'],
    ['JSZip', 'MIT', 'https://github.com/Stuk/jszip', 'assets/vendor/jszip-3.10.1.LICENSE.txt'],
    ['node-qrcode', 'MIT', 'https://github.com/soldair/node-qrcode', 'assets/vendor/qrcode-1.5.4.LICENSE.txt'],
    ['Studio Small 08 HDRI', 'CC0 1.0', 'https://polyhaven.com/a/studio_small_08', 'assets/environments/studio_small_08.license.txt'],
  ]);
  assert.deepEqual(items.filter(item => !existsSync(threePackageFile(item.text) ?? file(item.text))), []);
  assert.match(readFileSync(file(text), 'utf8'), /^\s+GNU LESSER GENERAL PUBLIC LICENSE\n\s+Version 2\.1, February 1999/);
  const html = licenceGroupsHTML();
  assert.deepEqual([[...html.matchAll(/<details class="bomcat">.*?bcname">(\w+)<.*?bccount">([^<]+)</g)].map(([, ...named]) => named), html.match(/<td class="qty">/g)?.length], [[['Code', '6 projects'], ['Assets', '1 project']], items.length]);
  assert.ok(html.includes('<td class="qty">CC0 1.0</td>'));
});
test('the geometry of the project, and what is borrowed to explain it, keep their own licence', () => {
  const project = { label: 'Demo', repo: 'org/demo', repoLicense: 'CC BY-NC-SA 4.0' }, credit = { name: 'Donor Frame', licence: 'GPL-3.0', source: 'https://github.com/org/donor', text: 'https://github.com/org/donor/blob/main/LICENSE', what: 'Shown for reference.' };
  const groups = aboutGroups(project, [credit]).slice(LICENCE_GROUPS.length);
  assert.deepEqual(groups.map(({ name, items }) => [name, ...items.map(item => [item.name, item.licence, item.source, item.text])]), [
    ['Project geometry', ['Demo', 'CC BY-NC-SA 4.0', 'https://github.com/org/demo', 'https://github.com/org/demo/blob/main/LICENSE']], ['Narration geometry', ['Donor Frame', 'GPL-3.0', credit.source, credit.text]]]);
  assert.deepEqual([aboutGroups(), licenceCount(groups), aboutGroups({ label: 'Demo' }).at(-1)?.items[0]?.text], [LICENCE_GROUPS, 2, 'assets/project-geometry-license.txt']);
  assert.match(licenceRowHTML(credit), /GPL-3.0<.*Donor Frame<.*Shown for reference.*href="https:\/\/github.com\/org\/donor".*href="https:\/\/github.com\/org\/donor\/blob\/main\/LICENSE"/);
});
test('the version card says which Builder this is, and never takes a failed read for a local one', async () => {
  const stamp = { version: '2026.09.26', commit: '46d9db6' }, facts = { projectLabel: 'Demo', sequenceRevision: 2666, builderVersion: stamp }, row = (name: string, says: string) => `<div class="pkgrow">${name}<span>${says}</span></div>`;
  assert.equal(versionRowsHTML(facts), row('Builder', '2026.09.26 · 46d9db6') + row('Demo assembly sequence', 'Revision 2666'));
  assert.equal(versionRowsHTML({ projectLabel: 'Demo', sequenceRevision: null }), row('Builder', 'Loading…') + row('Demo assembly sequence', 'None'));
  assert.equal(versionRowsHTML({ ...facts, projectLabel: '' }), row('Builder', '2026.09.26 · 46d9db6'), 'no project, no sequence');
  const read = (status: number, doc: unknown = {}) => fetchBuilderVersion(() => Promise.resolve(new Response(JSON.stringify(doc), { status })));
  assert.deepEqual(await Promise.all([read(200, stamp), read(200, { ...stamp, local: true }), read(404), read(503), read(200, { commit: 'x' }), fetchBuilderVersion(() => Promise.reject(new Error('offline')))]),
    [{ ...stamp, local: false }, { ...stamp, local: true }, null, VERSION_UNAVAILABLE, VERSION_UNAVAILABLE, VERSION_UNAVAILABLE]);
  assert.deepEqual([VERSION_UNAVAILABLE, null, { ...stamp, local: true }, { version: '1' }].map(builderVersionText as (of: unknown) => string), ['Unavailable', 'Local build, unstamped', '2026.09.26 · 46d9db6 (local)', '1']);
});
test('a combined build credits every member repository in About and NOTICE.txt, local files included', () => {
  const first = { label: 'Alpha', repo: 'org/alpha', repoLicense: 'CC BY-NC-SA 4.0' };
  const second = { label: 'Beta', repo: 'org/beta', repoLicense: 'CC BY-NC-SA 4.0' };
  const third = { label: 'Gamma', repo: 'org/gamma', repoLicense: 'GPL-3.0' };
  const combined = aboutGroups(first, [], [second, third]).slice(LICENCE_GROUPS.length);
  assert.deepEqual(combined[0]?.items.map(item => [item.name, item.licence, item.source, item.text]), [
    ['Alpha', 'CC BY-NC-SA 4.0', 'https://github.com/org/alpha', 'https://github.com/org/alpha/blob/main/LICENSE'],
    ['Beta', 'CC BY-NC-SA 4.0', 'https://github.com/org/beta', 'https://github.com/org/beta/blob/main/LICENSE'],
    ['Gamma', 'GPL-3.0', 'https://github.com/org/gamma', 'https://github.com/org/gamma/blob/main/LICENSE'],
  ]);
  const notice = packageNoticeText(
    first,
    ['https://github.com/org/alpha/blob/main/STLs/a.stl', '/files/beta/b.stl', 'https://github.com/org/kit/blob/main/STLs/c.stl'],
    [second],
    'Alpha and Beta',
  );
  assert.equal(notice.split('\n')[0], 'Alpha and Beta');
  assert.match(notice, /^org\/alpha\n  Licence: CC BY-NC-SA 4\.0\n  Source: https:\/\/github\.com\/org\/alpha\n  Licence text: https:\/\/github\.com\/org\/alpha\/blob\/main\/LICENSE$/m);
  assert.match(notice, /^org\/beta\n  Licence: CC BY-NC-SA 4\.0\n  Source: https:\/\/github\.com\/org\/beta\n  Licence text: https:\/\/github\.com\/org\/beta\/blob\/main\/LICENSE$/m);
  assert.match(notice, /^org\/kit\n  Source: https:\/\/github\.com\/org\/kit\n  Licence text: https:\/\/github\.com\/org\/kit\/blob\/main\/LICENSE$/m);
  const reversed = packageNoticeText(
    second,
    ['https://github.com/org/alpha/blob/main/STLs/a.stl', '/files/beta/b.stl'],
    [first],
    'Alpha and Beta',
  );
  assert.match(reversed, /^org\/beta\n  Licence: CC BY-NC-SA 4\.0/m);
  assert.match(reversed, /^org\/alpha\n  Licence: CC BY-NC-SA 4\.0/m);
  const sharedRepo = packageNoticeText(
    first,
    ['/files/alpha/a.stl', '/files/delta/d.stl'],
    [{ label: 'Delta', repo: first.repo, repoLicense: first.repoLicense }],
    'Alpha and Delta',
  );
  assert.equal(sharedRepo.match(/^org\/alpha$/gm)?.length, 1, 'projects sharing one repository are listed once');
  assert.match(sharedRepo, /^org\/alpha\n  Licence: CC BY-NC-SA 4\.0\n  Source:/m);
  const sharedOne = { label: 'Alpha', repo: 'org/shared', repoLicense: 'CC BY-NC-SA 4.0' };
  const sharedTwo = { label: 'Delta', repo: 'org/shared', repoLicense: 'CC BY-NC-SA 4.0' };
  const sharedGpl = { label: 'Epsilon', repo: 'org/shared', repoLicense: 'GPL-3.0' };
  const mixedAbout = aboutGroups(sharedOne, [], [sharedGpl]).slice(LICENCE_GROUPS.length);
  assert.deepEqual(mixedAbout[0]?.items.map(item => [item.name, item.licence, item.source]), [
    ['Alpha', 'CC BY-NC-SA 4.0', 'https://github.com/org/shared'],
    ['Epsilon', 'GPL-3.0', 'https://github.com/org/shared'],
  ]);
  const mixedForward = packageNoticeText(sharedOne, ['/files/alpha/a.stl', '/files/epsilon/e.stl'], [sharedGpl], 'Alpha and Epsilon');
  const mixedReverse = packageNoticeText(sharedGpl, ['/files/alpha/a.stl', '/files/epsilon/e.stl'], [sharedOne], 'Alpha and Epsilon');
  assert.equal(mixedReverse, mixedForward, 'same-repository differing licences are identical regardless of open project');
  assert.equal(mixedForward.split('\n')[0], 'Alpha and Epsilon');
  assert.match(mixedForward, /^org\/shared\n  Licence: CC BY-NC-SA 4\.0 \(Alpha\)\n  Licence: GPL-3\.0 \(Epsilon\)\n  Source: https:\/\/github\.com\/org\/shared\n  Licence text: https:\/\/github\.com\/org\/shared\/blob\/main\/LICENSE$/m);
  const mixedThree = packageNoticeText(sharedTwo, [], [sharedOne, sharedGpl], 'Alpha, Delta and Epsilon');
  assert.match(mixedThree, /^org\/shared\n  Licence: CC BY-NC-SA 4\.0 \(Alpha, Delta\)\n  Licence: GPL-3\.0 \(Epsilon\)\n  Source:/m);
  const mixedPartial = packageNoticeText(sharedOne, [], [{ label: 'Zeta', repo: 'org/shared' }], 'Alpha and Zeta');
  assert.match(mixedPartial, /^org\/shared\n  Licence: CC BY-NC-SA 4\.0 \(Alpha\)\n  Source:/m);
});
