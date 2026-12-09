// Static transport identity describes managed bytes, not just the Git HEAD.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import * as packager from '../../pipeline/package_builder_deploy.ts';

function temporary(action: (directory: string) => void): () => void {
  return () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'builder-static-transport-'));
    try {
      action(directory);
    } finally {
      fs.rmSync(directory, { recursive: true, force: true });
    }
  };
}

function artifact(root: string): string {
  fs.mkdirSync(root);
  for (const entry of ['builder.html', 'index.html']) fs.writeFileSync(path.join(root, entry), '<!doctype html><html lang="en"><body>Builder</body></html>');
  fs.writeFileSync(path.join(root, 'builder-version.json'), '{"version":"2026.09.26","commit":"same-head"}\n');
  fs.writeFileSync(path.join(root, 'runtime.js'), 'export const a=1;\n');
  return root;
}

function verifyIdentity(root: string): string[] {
  const violations: string[] = [];
  packager.verifyStaticBundle(root, violations);
  return violations;
}

function replaceIn(target: string, search: string, replacement: string): void {
  fs.writeFileSync(target, fs.readFileSync(target, 'latin1').split(search).join(replacement), 'latin1');
}

test('static identity is deterministic and includes dirty bytes', temporary(directory => {
  const one = artifact(path.join(directory, 'one')), two = artifact(path.join(directory, 'two'));
  const expected = packager.stampStaticBundle(one);
  assert.equal(packager.stampStaticBundle(two), expected);
  assert.equal(packager.stampStaticBundle(one), expected);
  assert.equal(expected.length, 64);
  assert.deepEqual(verifyIdentity(one), []);
  assert.equal((JSON.parse(fs.readFileSync(path.join(one, 'builder-version.json'), 'utf8')) as Record<string, unknown>).bundleId, expected);
  assert.deepEqual(fs.readFileSync(path.join(one, 'builder.html')), fs.readFileSync(path.join(one, 'index.html')));
  fs.writeFileSync(path.join(two, 'runtime.js'), 'export const a=2;\n');
  assert.ok(verifyIdentity(two).length);
  assert.notEqual(packager.stampStaticBundle(two), expected);
  assert.deepEqual(verifyIdentity(two), []);
}));

test('post-deploy reports do not change content identity', temporary(directory => {
  const root = artifact(path.join(directory, 'bundle'));
  const expected = packager.stampStaticBundle(root);
  for (const name of ['bundle-manifest.json', 'deploy-report.json']) {
    for (const value of ['{}', '{"new":"report"}']) {
      fs.writeFileSync(path.join(root, name), value);
      assert.equal(packager.bundleIdentity(root), expected);
      assert.deepEqual(verifyIdentity(root), []);
    }
  }
}));

test('identity verification detects missing or forged markers', temporary(directory => {
  const root = artifact(path.join(directory, 'bundle'));
  const expected = packager.stampStaticBundle(root);
  for (const name of ['builder.html', 'index.html', 'builder-version.json']) {
    const target = path.join(root, name);
    const original = fs.readFileSync(target);
    replaceIn(target, expected, 'b'.repeat(64));
    assert.ok(verifyIdentity(root).some(message => message.includes(name)), name);
    fs.writeFileSync(target, original);
  }
  for (const name of ['builder.html', 'index.html']) {
    const target = path.join(root, name);
    const original = fs.readFileSync(target);
    replaceIn(target, ` data-builder-bundle="${expected}"`, '');
    assert.ok(verifyIdentity(root).some(message => message.includes(name)), name);
    fs.writeFileSync(target, original);
  }
  assert.deepEqual(verifyIdentity(root), []);
}));

test('html and data changes both change identity', temporary(directory => {
  const root = artifact(path.join(directory, 'bundle'));
  const original = packager.stampStaticBundle(root);
  for (const name of ['builder.html', 'index.html']) replaceIn(path.join(root, name), 'Builder', 'New Builder');
  assert.notEqual(packager.stampStaticBundle(root), original);
  assert.deepEqual(verifyIdentity(root), []);
  fs.writeFileSync(path.join(root, 'sequence.json'), '{"_rev":42}');
  assert.ok(verifyIdentity(root).length);
}));
