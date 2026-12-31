// Physical immutable JSON assets (pipeline/builder_data_assets.ts).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import * as assets from '../../pipeline/builder_data_assets.ts';
import { verifyTextPrivacy } from '../../pipeline/package_builder_deploy.ts';
import { rglob, rglobSuffix } from '../../pipeline/builder_bundle_files.ts';
import { InputError } from '../../server/errors.ts';
import { at } from '../../server/checked.ts';

function temporary(action: (directory: string) => void | Promise<void>): () => Promise<void> {
  return async () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'builder-data-test-'));
    try {
      await action(directory);
    } finally {
      fs.rmSync(directory, { recursive: true, force: true });
    }
  };
}

function fixture(root: string, content = '{"value":1}', logical = 'variants/_sequence/sample.json'): [string, string] {
  fs.mkdirSync(root);
  for (const name of ['builder.html', 'index.html']) fs.writeFileSync(path.join(root, name), '<html><head></head><body></body></html>');
  const target = path.join(root, logical);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, content);
  const files = assets.seal(root);
  return [root, assets.address(logical, files[logical])];
}

function snapshot(root: string): Map<string, string> {
  return new Map(rglob(root).filter(item => fs.statSync(item).isFile()).map(item => [path.relative(root, item), fs.readFileSync(item, 'latin1')]));
}

test('current documents ship once and the validation view is isolated', temporary(async directory => {
  const [root, physical] = fixture(path.join(directory, 'bundle'));
  assert.ok(!fs.existsSync(path.join(root, 'variants/_sequence/sample.json')));
  assert.equal(rglobSuffix(root, '.json').length, 1);
  const before = snapshot(root);
  await assets.withLogicalView(root, view => {
    const logical = path.join(view, 'variants/_sequence/sample.json');
    assert.deepEqual(fs.readFileSync(logical), fs.readFileSync(path.join(root, physical)));
    assert.ok(!fs.existsSync(path.join(view, physical)));
    fs.writeFileSync(logical, 'changed by validator');
  });
  assert.deepEqual(snapshot(root), before);
  await assets.withLogicalView(root, view => {
    assert.deepEqual(fs.readFileSync(path.join(view, 'variants/_sequence/sample.json')), fs.readFileSync(path.join(root, physical)));
    assert.ok(!fs.existsSync(path.join(view, physical)));
    fs.writeFileSync(path.join(view, 'builder.html'), 'rewritten html');
  }, { readonly: true });
  assert.deepEqual(snapshot(root), before, 'readonly hardlinked view keeps root pages and files unchanged');
  assert.deepEqual(assets.seal(root), assets.validate(root).files, 'sealing is idempotent');
}));

for (const mutation of ['bytes', 'extra', 'alias', 'missing', 'page-map']) {
  test(`invalid physical data fails closed (${mutation})`, temporary(directory => {
    const [root, physical] = fixture(path.join(directory, 'bundle'));
    if (mutation === 'bytes') fs.writeFileSync(path.join(root, physical), 'tampered');
    else if (mutation === 'missing') fs.unlinkSync(path.join(root, physical));
    else if (mutation === 'extra' || mutation === 'alias') {
      fs.writeFileSync(path.join(root, mutation === 'extra' ? 'variants/extra.json' : 'variants/_sequence/sample.json'), '{}');
    } else {
      const page = path.join(root, 'index.html');
      fs.writeFileSync(page, fs.readFileSync(page, 'latin1').replace('"version":2', '"version":1'), 'latin1');
    }
    assert.throws(() => assets.validate(root), (error: unknown) => error instanceof InputError);
  }));
}

for (const logical of ['../secret.json', 'variants/../secret.json', 'variants//a.json', 'variants/a%2fb.json', 'variants/a\\b.json', 'variants/a.json?q=1']) {
  test(`an invalid path is refused (${logical})`, () => {
    assert.throws(() => assets.address(logical, 'a'.repeat(64)), (error: unknown) => error instanceof InputError);
  });
}

test('multiple releases retain old documents once and a withdrawal drops them', temporary(directory => {
  const [old, oldPath] = fixture(path.join(directory, 'old'));
  const [middle, middlePath] = fixture(path.join(directory, 'middle'), '{"value":2}');
  assets.retain(middle, old, assets.retentionPlan(middle, old, 'a'.repeat(64)));
  const [current, currentPath] = fixture(path.join(directory, 'current'), '{"value":3}');
  const rows = assets.retentionPlan(current, middle, 'b'.repeat(64));
  assert.equal(rows.length, 2);
  assets.retain(current, middle, rows);
  assert.deepEqual(assets.paths(current), [oldPath, middlePath, currentPath].sort());
  assert.equal(fs.readFileSync(path.join(current, oldPath), 'utf8'), '{"value":1}');
  const [repeated, repeatedPath] = fixture(path.join(directory, 'repeat'), '{"value":3}');
  assert.equal(repeatedPath, currentPath);
  assets.retain(repeated, current, assets.retentionPlan(repeated, current, 'c'.repeat(64)));
  assert.equal(assets.paths(repeated).length, 3);
  const [withdrawn] = fixture(path.join(directory, 'withdrawn'), '{"value":1}', 'variants/_sequence/other.json');
  assert.deepEqual(assets.retentionPlan(withdrawn, current, 'd'.repeat(64)), []);
}));

for (const mutation of ['logical', 'sourceBundle', 'sha256', 'path', 'duplicate'] as const) {
  test(`a forged retention is refused (${mutation})`, temporary(directory => {
    const [old] = fixture(path.join(directory, 'old'));
    const [current] = fixture(path.join(directory, 'current'), '{"value":2}');
    const rows = assets.retentionPlan(current, old, 'a'.repeat(64));
    assets.retain(current, old, rows);
    if (mutation === 'duplicate') rows.push(at(rows, 0));
    else at(rows, 0)[mutation] = 'other';
    fs.writeFileSync(path.join(current, assets.HISTORY), JSON.stringify({ schemaVersion: 1, documents: rows }));
    assert.throws(() => assets.validate(current), (error: unknown) => error instanceof InputError);
  }));
}

test('a sealed project picture sidecar has no capture-stamp exception left', temporary(directory => {
  // The project picture's revision sidecar no longer ships, so its capture stamp has no exception left.
  const logical = 'variants/projects/sample/thumbnail.json';
  const [root, physical] = fixture(path.join(directory, 'bundle'), '{"capturedAt":"2026-09-05T12:00:00Z"}', logical);
  const issues: string[] = [];
  verifyTextPrivacy(root, issues, new Map([[physical, logical]]));
  assert.equal(issues.length, 1);
  assert.ok(String(issues[0]).includes('2026-09-05'), issues.join(' | '));
}));

test('site pictures are sealed with the documents under their content address, models are left to geometry', temporary(directory => {
  const root = path.join(directory, 'bundle');
  fs.mkdirSync(root);
  for (const name of ['builder.html', 'index.html']) fs.writeFileSync(path.join(root, name), '<html><head></head><body></body></html>');
  const write = (logical: string, content: string) => {
    fs.mkdirSync(path.dirname(path.join(root, logical)), { recursive: true });
    fs.writeFileSync(path.join(root, logical), content);
  };
  write('variants/projects/sample/thumbnail.jpg', 'picture');
  write('variants/_printers/parts/alpha-frame.jpg', 'cover');
  write('variants/projects/sample/hardware.glb', 'model');
  write('variants/_downloads/sample/sample.zip', 'download');
  const files = assets.seal(root);
  assert.deepEqual(Object.keys(files).sort(), ['variants/_printers/parts/alpha-frame.jpg', 'variants/projects/sample/thumbnail.jpg']);
  const picture = assets.address('variants/projects/sample/thumbnail.jpg', files['variants/projects/sample/thumbnail.jpg']);
  assert.match(picture, /^variants\/projects\/sample\/thumbnail\.[a-f0-9]{64}\.jpg$/);
  assert.equal(fs.readFileSync(path.join(root, picture), 'utf8'), 'picture');
  assert.equal(assets.resource(root, 'variants/projects/sample/thumbnail.jpg'), path.join(root, picture));
  assert.ok(fs.existsSync(path.join(root, 'variants/projects/sample/hardware.glb')), 'a model is addressed as geometry by the packager');
  assert.ok(fs.existsSync(path.join(root, 'variants/_downloads/sample/sample.zip')), 'a download keeps its name');
  assert.deepEqual(assets.validate(root).files, files);
}));

test('an earlier project list stays for open tabs only while every project it names is still served', temporary(directory => {
  const list = (...ids: string[]) => JSON.stringify({ schemaVersion: 3, datasets: Object.fromEntries(ids.map(id => [id, {}])) });
  const registry = 'variants/_registry/datasets.json';
  const [first] = fixture(path.join(directory, 'first'), list('alpha'), registry);
  const [grown] = fixture(path.join(directory, 'grown'), list('alpha', 'beta'), registry);
  assert.equal(assets.retentionPlan(grown, first, 'a'.repeat(64)).length, 1, 'a list whose projects are all still served is kept');
  const [shrunk] = fixture(path.join(directory, 'shrunk'), list('beta'), registry);
  assert.deepEqual(assets.retentionPlan(shrunk, grown, 'b'.repeat(64)), [], 'a list naming a withdrawn project is not');
  const models = (...names: string[]) => JSON.stringify({ schemaVersion: 3, datasets: { alpha: { modelChunks: Object.fromEntries(names.map(name => [name, [name]])) } } });
  const jig = (digit: string) => `variants/library/jig/shared.${digit.repeat(64)}.glb`;
  const [before] = fixture(path.join(directory, 'before'), models(jig('1')), registry), [updated] = fixture(path.join(directory, 'updated'), models(jig('2')), registry), [without] = fixture(path.join(directory, 'without'), models('variants/library/lid/shared.glb'), registry);
  assert.equal(assets.retentionPlan(updated, before, 'd'.repeat(64)).length, 1, 'a model with new content is the same model');
  assert.deepEqual(assets.retentionPlan(without, updated, 'e'.repeat(64)), [], 'a list naming a withdrawn model is not');
  const [other] = fixture(path.join(directory, 'other'), '{"value":5}');
  assert.equal(assets.retentionPlan(other, path.join(directory, 'missing'), 'c'.repeat(64)).length, 0);
}));
