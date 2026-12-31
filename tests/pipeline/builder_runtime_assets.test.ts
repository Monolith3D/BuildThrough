// Immutable runtime trees (pipeline/builder_runtime_assets.ts).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import * as runtime from '../../pipeline/builder_runtime_assets.ts';
import { geometryCacheHeaders } from '../../pipeline/package_builder_deploy.ts';
import { rglobSuffix } from '../../pipeline/builder_bundle_files.ts';
import { InputError } from '../../server/errors.ts';

function temporary(action: (directory: string) => void | Promise<void>): () => Promise<void> {
  return async () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'builder-runtime-test-'));
    try {
      await action(directory);
    } finally {
      fs.rmSync(directory, { recursive: true, force: true });
    }
  };
}

function fixture(root: string, revision = 1, project = 'sample'): [string, runtime.RuntimeIdentity] {
  fs.mkdirSync(root);
  const page = `<html><head><link href="core/site.css"><script src="/assets/classic.js"></script></head>
<body><script type="importmap">{"imports":{"three":"./vendor/three/three.module.js","three/addons/":"./vendor/three/addons/"}}</script>
<script type="module" src="./builder/main.js"></script></body></html>`;
  for (const name of ['builder.html', 'index.html']) fs.writeFileSync(path.join(root, name), page);
  const files: Record<string, Buffer | string> = {
    'builder/main.js': "export const lazy=()=>import('./lazy.js');",
    'builder/lazy.js': `export default ${revision};`,
    'core/client.js': "new Worker(new URL('./worker.js',import.meta.url),{type:'module'});",
    'core/worker.js': "import './value.js';",
    'core/value.js': 'export default 1;',
    'core/site.css': "body{background:url('../assets/picture.svg')}",
    'core/datasets.registry.json': JSON.stringify({ datasets: { [project]: {} } }),
    'assets/picture.svg': '<svg/>', 'assets/classic.js': 'void 0;',
    'vendor/three/three.module.js': 'export default 1;', 'vendor/three/addons/example.js': 'export default 2;',
    'builder-version.json': '{"version":"2026.09.28"}',
    [`variants/projects/${project}/thumbnail.png`]: Buffer.from([revision]),
    [`variants/projects/${project}/part_names.${'a'.repeat(64)}.json`]: '{}',
    [`variants/projects/${project}/shared.${'b'.repeat(64)}.glb`]: 'large geometry',
  };
  for (const [relative, content] of Object.entries(files)) {
    const target = path.join(root, relative);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, content);
  }
  return [root, runtime.seal(root)];
}

test('a sealed tree keeps the relative runtime graph and shared large assets', temporary(async directory => {
  const [root, value] = fixture(path.join(directory, 'bundle'));
  assert.deepEqual(runtime.validate(root), value);
  const base = runtime.prefix(value);
  assert.equal(fs.readFileSync(path.join(root, base, 'builder/main.js'), 'utf8'), "export const lazy=()=>import('./lazy.js');");
  assert.ok(fs.readFileSync(path.join(root, base, 'core/client.js'), 'utf8').startsWith("new Worker(new URL('./worker.js'"));
  assert.ok(fs.readFileSync(path.join(root, base, 'core/site.css'), 'utf8').endsWith("url('../assets/picture.svg')}"));
  assert.ok(!fs.existsSync(path.join(root, 'builder/main.js')));
  assert.equal(rglobSuffix(root, '.glb').length, 1);
  assert.ok(!Object.keys(value.files).some(item => item.endsWith('.glb')));
  assert.ok(!Object.keys(value.files).some(item => item.startsWith('variants/')), 'site files never enter the engine folder');
  assert.ok(fs.existsSync(path.join(root, 'variants/projects/sample/thumbnail.png')), 'a site picture is left for the data identity');
  assert.deepEqual(runtime.seal(root), value);
  await runtime.withLogicalView(root, view => {
    assert.deepEqual(fs.readFileSync(path.join(view, 'builder/main.js')), fs.readFileSync(path.join(root, base, 'builder/main.js')));
    assert.equal(runtime.identity(view), null);
    assert.ok(fs.readFileSync(path.join(view, 'builder.html'), 'utf8').includes('"./vendor/three/three.module.js"'));
    assert.ok(!fs.existsSync(path.join(view, runtime.DIRECTORY)));
    fs.writeFileSync(path.join(view, 'core/site.css'), 'modified');
  });
  assert.deepEqual(runtime.validate(root), value);
  await runtime.withLogicalView(root, view => {
    assert.equal(runtime.identity(view), null);
    assert.equal(fs.statSync(path.join(view, 'assets/picture.svg')).ino, fs.statSync(path.join(root, base, 'assets/picture.svg')).ino, 'immutable asset is hardlinked');
    assert.notEqual(fs.statSync(path.join(view, 'builder.html')).ino, fs.statSync(path.join(root, 'builder.html')).ino, 'rewritten page is copied');
    fs.writeFileSync(path.join(view, 'builder.html'), 'rewritten html');
  }, { readonly: true });
  assert.deepEqual(runtime.validate(root), value, 'readonly hardlinked view keeps sealed runtime and pages intact');
}));

for (const change of ['bytes', 'missing', 'extra', 'alias', 'page', 'identity', 'marker']) {
  test(`an invalid runtime is refused (${change})`, temporary(directory => {
    const [root, value] = fixture(path.join(directory, 'bundle'));
    const target = runtime.resource(root, 'builder/lazy.js');
    if (change === 'bytes') fs.writeFileSync(target, 'changed');
    else if (change === 'missing') fs.unlinkSync(target);
    else if (change === 'extra') fs.writeFileSync(path.join(path.dirname(target), 'extra.js'), 'changed');
    else if (change === 'alias') fs.writeFileSync(path.join(root, 'builder/lazy.js'), 'changed');
    else {
      const page = path.join(root, 'builder.html');
      let content = fs.readFileSync(page, 'latin1');
      if (change === 'page') content = content.replace('./' + runtime.prefix(value) + 'builder/main.js', './builder/main.js');
      else if (change === 'marker') content = content.replace(runtime.ATTRIBUTE, '');
      else content = content.split(value.id).join('a'.repeat(64));
      fs.writeFileSync(page, content, 'latin1');
    }
    assert.throws(() => runtime.validate(root), (error: unknown) => error instanceof InputError);
  }));
}

test('release history preserves lazy code and drops withdrawn projects', temporary(directory => {
  const [old, first] = fixture(path.join(directory, 'old'));
  const [middle, second] = fixture(path.join(directory, 'middle'), 2);
  runtime.retain(middle, old, runtime.retentionPlan(middle, old, 'a'.repeat(64)));
  const [current, third] = fixture(path.join(directory, 'current'), 3);
  const rows = runtime.retentionPlan(current, middle, 'b'.repeat(64));
  runtime.retain(current, middle, rows);
  assert.equal(rows.length, 2);
  assert.equal(fs.readFileSync(path.join(current, runtime.prefix(first), 'builder/lazy.js'), 'utf8'), 'export default 1;');
  assert.equal(fs.readFileSync(path.join(current, runtime.prefix(second), 'builder/lazy.js'), 'utf8'), 'export default 2;');
  const [repeat, same] = fixture(path.join(directory, 'repeat'), 3);
  assert.deepEqual(same, third);
  assert.equal(runtime.retentionPlan(repeat, current, 'c'.repeat(64)).length, 2);
  const [withdrawn] = fixture(path.join(directory, 'withdrawn'), 4, 'other');
  assert.deepEqual(runtime.retentionPlan(withdrawn, current, 'd'.repeat(64)), []);
}));

test('a retained runtime cannot be forged or modified during copy', temporary(directory => {
  const [old] = fixture(path.join(directory, 'old'));
  const [current] = fixture(path.join(directory, 'current'), 2);
  const rows = runtime.retentionPlan(current, old, 'a'.repeat(64));
  fs.writeFileSync(runtime.resource(old, 'builder/lazy.js'), 'changed after validation');
  assert.throws(() => runtime.retain(current, old, rows), /changed during copy/);
}));

for (const item of ['../x.js', 'assets/../x.js', 'core//x.js', 'core/a%2fb.js', '/core/x.js', 'core/x.js?v=1', 'core/private.py', 'variants/_history/secret.txt']) {
  test(`an unsafe runtime path is refused (${item})`, () => {
    assert.throws(() => runtime.logicalPath(item), (error: unknown) => error instanceof InputError);
  });
}

const hostMatch = (item: string, rule: string): boolean => new RegExp('^' + rule.split(/(:[A-Za-z]\w*|\*)/)
  .map(part => part === '*' ? '.*' : /^:[A-Za-z]\w*$/.test(part) ? '[^/]+' : part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('') + '$').test(item);

test('asset rules require revalidation even on missing runtime, data and geometry paths', () => {
  const paths: string[] = [];
  for (let number = 0; number < 300; number++) paths.push(`_runtime/${'a'.repeat(64)}/core/file-${number}.js`);
  for (let number = 0; number < 300; number++) paths.push(`variants/_sequence/sample.${number.toString(16).padStart(64, '0')}.json`);
  for (let number = 0; number < 300; number++) paths.push(`variants/projects/sample/shared.${number.toString(16).padStart(64, '0')}.glb`);
  for (let number = 0; number < 300; number++) paths.push(`variants/projects/other-${number}/shared.${'b'.repeat(64)}.glb`);
  const headers = geometryCacheHeaders(paths);
  assert.doesNotMatch(headers, /immutable|31536000/i);
  const rules = headers.split('\n').filter(line => line.startsWith('/')).map(line => line.slice(1));
  assert.equal(rules.length, 3, 'every project folder shares one rule per addressed file name');
  const missing = [`_runtime/${'b'.repeat(64)}/builder/main.js`, `_runtime/${'a'.repeat(64)}/missing.js`,
    `variants/_sequence/next.${'c'.repeat(64)}.json`, `variants/projects/next/shared.${'d'.repeat(64)}.glb`];
  for (const item of missing) {
    const matching = rules.filter(rule => hostMatch(item, rule));
    assert.ok(matching.length);
    for (const rule of matching) assert.ok(headers.includes(`/${rule}\n  Cache-Control: no-cache, max-age=0, must-revalidate\n\n`));
  }
  assert.ok(paths.every(item => rules.some(rule => hostMatch(item, rule))));
  for (const item of ['builder.html', 'builder-version.json', 'variants/_sequence/sample.json', 'variants/projects/sample/shared.glb']) {
    assert.ok(!rules.some(rule => hostMatch(item, rule)));
  }
  const many = Array.from({ length: 101 }, (_value, number) => `variants/folder-${number}/file.${'a'.repeat(64)}.json`);
  assert.throws(() => geometryCacheHeaders(many), /100 header rules/);
});
