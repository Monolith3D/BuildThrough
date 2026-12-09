// Repository cleanup removes caches but never valuable runtime sources.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import * as cleanup from '../../scripts/clean_repository_transients.ts';

test('cleanup lists and removes caches and legacy hooks only', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'builder-transient-clean-'));
  try {
    const hooks = path.join(root, '.githooks');
    fs.mkdirSync(hooks);
    fs.writeFileSync(path.join(hooks, 'pre-commit'), '#!/bin/sh\n');
    fs.writeFileSync(path.join(hooks, 'post-commit'), 'generated\n');
    const cache = path.join(root, 'server', '__pycache__');
    fs.mkdirSync(cache, { recursive: true });
    fs.writeFileSync(path.join(cache, 'module.pyc'), 'cache');
    const intake = path.join(root, 'pipeline', '_intake', 'sample');
    fs.mkdirSync(intake, { recursive: true });
    fs.writeFileSync(path.join(intake, 'source.step'), 'valuable\n');
    const backup = path.join(root, 'variants', 'sample.json.bak');
    fs.mkdirSync(path.dirname(backup), { recursive: true });
    fs.writeFileSync(backup, 'valuable\n');

    const listed = cleanup.clean(root, { apply: false });
    assert.ok(listed.includes('.githooks/post-commit'));
    assert.ok(listed.includes('server/__pycache__'));
    cleanup.clean(root, { apply: true });
    assert.ok(!fs.existsSync(cache));
    assert.ok(!fs.existsSync(path.join(hooks, 'post-commit')));
    assert.ok(fs.statSync(path.join(intake, 'source.step')).isFile());
    assert.ok(fs.statSync(backup).isFile());
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('cleanup leaves nested checkouts alone and refuses an unmarked folder', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'builder-transient-nested-'));
  try {
    assert.throws(() => cleanup.clean(root, { apply: false }), /without the Builder repository marker/);
    fs.mkdirSync(path.join(root, '.githooks'));
    fs.writeFileSync(path.join(root, '.githooks', 'pre-commit'), '#!/bin/sh\n');
    fs.mkdirSync(path.join(root, 'worktree', '__pycache__'), { recursive: true });
    fs.writeFileSync(path.join(root, 'worktree', '.git'), 'gitdir: elsewhere\n');
    fs.mkdirSync(path.join(root, 'tools', 'deep', '__pycache__'), { recursive: true });
    fs.writeFileSync(path.join(root, 'tools', 'deep', '__pycache__', 'x.pyc'), 'cache');
    fs.writeFileSync(path.join(root, 'tools', 'loose.PYO'), 'cache');
    assert.deepEqual(cleanup.transientPaths(root), ['tools/deep/__pycache__/x.pyc', 'tools/deep/__pycache__', 'tools/loose.PYO']);
    assert.deepEqual(cleanup.clean(root, { apply: true }), ['tools/deep/__pycache__', 'tools/deep/__pycache__/x.pyc', 'tools/loose.PYO']);
    assert.ok(fs.existsSync(path.join(root, 'worktree', '__pycache__')));
    assert.ok(!fs.existsSync(path.join(root, 'tools', 'deep', '__pycache__')));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
