// The release file comparisons: a path map moves files and folders (the longest entry first), a file on one side only
// and an entry that moves nothing fail, an earlier module's relative specifiers follow the map, and two packaged bundles
// compare by their paths without content addresses, with project data byte-identical and code listed.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { seal as sealData } from '../pipeline/builder_data_assets.ts';
import { seal as sealRuntime } from '../pipeline/builder_runtime_assets.ts';
import { bundleDigests, kindOf, logicalPath } from './compare-bundles.ts';
import { movedText } from './compare-emitted.ts';
import { compareFileSets, mapPath, parsePathMap, report } from './compare-files.ts';
import type { Digests } from './compare-files.ts';

const RUNTIME_ID = 'a'.repeat(64);

test('a path map moves a file by its longest entry and refuses entries that are not plain relative paths', () => {
  const map = parsePathMap({ core: 'lib', 'core/format': 'format' });
  assert.deepEqual(mapPath(map, 'core/format/a.js'), ['format/a.js', 0]);
  assert.deepEqual(mapPath(map, 'core/b.js'), ['lib/b.js', 1]);
  assert.deepEqual(mapPath(map, 'core-extra/b.js'), ['core-extra/b.js', -1]);
  for (const bad of [{ 'core/': 'lib' }, { '../core': 'lib' }, { core: 'C:\\lib' }, ['core']]) assert.throws(() => parsePathMap(bad));
  assert.throws(() => parsePathMap({ [`_runtime/${RUNTIME_ID}/core`]: 'core', '_runtime/core': 'lib' }, logicalPath), /twice/);
  assert.deepEqual(parsePathMap({ [`_runtime/${RUNTIME_ID}`]: `_runtime/${'c'.repeat(64)}` }, logicalPath), []);
});

test('files compare one to one: changed bytes, a file on one side only, an unused entry and two files on one path', () => {
  const before: Digests = new Map([['a/x.json', '1'], ['a/y.json', '2'], ['b/z.js', '3'], ['c.txt', '4']]);
  const after: Digests = new Map([['moved/x.json', '1'], ['moved/y.json', '2'], ['b/z.js', '5'], ['d.txt', '4']]);
  const result = compareFileSets(before, after, parsePathMap({ a: 'moved', unused: 'nowhere' }));
  assert.equal(result.same, 2);
  assert.deepEqual(result.changed, [['b/z.js', 'b/z.js']]);
  assert.deepEqual(result.gone, [['c.txt', 'c.txt']]);
  assert.deepEqual(result.added, ['d.txt']);
  assert.deepEqual(result.unused, [['unused', 'nowhere']]);
  assert.deepEqual(compareFileSets(before, after, parsePathMap({ 'a/x.json': 'b/z.js', 'b/z.js': 'moved/x.json' })).collisions, []);
  assert.deepEqual(compareFileSets(new Map([['p', '1'], ['q', '1']]), new Map([['r', '1']]), parsePathMap({ p: 'r', q: 'r' })).collisions, [['p', 'q', 'r']]);
  const lines: string[] = [];
  assert.equal(report(compareFileSets(new Map([['b/z.js', '3']]), new Map([['b/z.js', '5']]), []), () => 'Code', new Set(['Data']), line => lines.push(line)), false);
  assert.deepEqual(lines, ['Code differences (1):', '  b/z.js']);
  assert.equal(report(compareFileSets(new Map([['b/z.js', '3']]), new Map([['b/z.js', '5']]), []), () => 'Data', new Set(['Data']), () => {}), true);
});

test('an earlier module\'s relative specifiers point where the map puts it and its targets, and nothing else changes', () => {
  const map = parsePathMap({ 'core/format': 'format' });
  const app = "import { a } from '../core/format/x.js';\nconst icon = new URL('../assets/a.svg', import.meta.url);\nawait import('./b.js');\n";
  assert.equal(movedText(app, 'builder/app.js', map), app.replace('../core/format/x.js', '../format/x.js'));
  const format = "import { at } from '../util.js';\nexport * from './y.js';\nimport './z.js';\nimport three from 'three';\n";
  assert.equal(movedText(format, 'core/format/x.js', map), format.replace('../util.js', '../core/util.js'));
  assert.equal(movedText(app, 'builder/app.js', []), app);
});

/** A bundle sealed by the packager's own content addressing, with `change` applied to its files first. */
function bundle(change: (files: Record<string, string>) => void = () => {}): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'compare-bundles-'));
  const files: Record<string, string> = {
    'builder.html': '<html><head><script type="module" src="./core/app.js"></script></head></html>',
    'index.html': '<html><head></head></html>',
    'builder-version.json': '{"commit":"one"}',
    'core/app.js': 'export const answer = 42;\n',
    'assets/logo.svg': '<svg/>',
    'variants/projects/demo/thumbnail.jpg': 'jpeg',
    'variants/_settings/builder.json': '{"guides":true}',
    'variants/_sequence/demo.json': '{"steps":[]}',
  };
  change(files);
  for (const [file, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    fs.writeFileSync(path.join(root, file), text);
  }
  sealData(root);
  sealRuntime(root);
  return root;
}

function compared(before: string, after: string, map: Record<string, string> = {}): { failed: boolean; lines: string[] } {
  const lines: string[] = [], result = compareFileSets(bundleDigests(before), bundleDigests(after), parsePathMap(map, logicalPath));
  const failed = report(result, (from, to) => kindOf(from) === 'Data' || kindOf(to) === 'Data' ? 'Data' : kindOf(to), new Set(['Data']), line => lines.push(line));
  return { failed, lines };
}

test('two bundles compare without content addresses: code is listed, data must be byte-identical, moves need the map', t => {
  const roots: string[] = [];
  t.after(() => { for (const root of roots) fs.rmSync(root, { recursive: true, force: true }); });
  const made = (change?: (files: Record<string, string>) => void): string => { const root = bundle(change); roots.push(root); return root; };
  const base = made();
  assert.ok([...bundleDigests(base).keys()].includes('_runtime/core/app.js'));
  assert.ok([...bundleDigests(base).keys()].includes('variants/_settings/builder.json'));
  assert.deepEqual(compared(base, made()), { failed: false, lines: [] });

  const code = compared(base, made(files => { files['core/app.js'] = 'export const answer = 43;\n'; files['builder-version.json'] = '{"commit":"two"}'; }));
  assert.equal(code.failed, false);
  assert.deepEqual(code.lines, ['Code differences (3):', '  _runtime/core/app.js', '  builder.html', '  index.html',
    'Commit stamp differences (2):', '  _runtime/builder-version.json', '  builder-version.json']);

  const settings = compared(base, made(files => { files['variants/_settings/builder.json'] = '{"guides":false}'; }));
  assert.equal(settings.failed, true);
  assert.ok(settings.lines.includes('  variants/_settings/builder.json'));
  assert.equal(compared(base, made(files => { files['variants/projects/demo/thumbnail.jpg'] = 'png'; })).failed, true);

  const moved = made(files => { files['variants/_sequence/guide.json'] = files['variants/_sequence/demo.json'] ?? ''; delete files['variants/_sequence/demo.json']; });
  assert.deepEqual(compared(base, moved).lines.slice(0, 2), ['Only before: variants/_sequence/demo.json', 'Only after: variants/_sequence/guide.json']);
  const physical = [...fs.readdirSync(path.join(base, 'variants', '_sequence'))].map(name => `variants/_sequence/${name}`)[0] ?? '';
  // The page names its data files, so a move changes the page and nothing else.
  assert.deepEqual(compared(base, moved, { [physical]: 'variants/_sequence/guide.json' }), { failed: false, lines: ['Code differences (2):', '  builder.html', '  index.html'] });
  assert.equal(compared(base, moved, { 'variants/_sequence/demo.json': 'variants/_sequence/other.json' }).failed, true);
});
