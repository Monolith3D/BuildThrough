// The hook installer in a throwaway Git repository: policy hook copied into
// Git's private hooks folder, LFS hooks installed, a configured hooks path and
// legacy repository-side LFS hooks removed.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { gitExecutable } from '../../scripts/check_repository.ts';
import { install } from '../../scripts/install_git_hooks.ts';

const git = gitExecutable();

test('installer writes the policy hook into Git\'s own folder', () => {
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'builder-hook-install-')));
  try {
    assert.equal(spawnSync(git, ['init', '--quiet'], { cwd: root }).status, 0);
    fs.mkdirSync(path.join(root, '.githooks'));
    fs.writeFileSync(path.join(root, '.githooks', 'pre-commit'), '#!/bin/sh\necho policy\n');
    assert.equal(spawnSync(git, ['config', '--local', 'core.hooksPath', '.githooks'], { cwd: root }).status, 0);

    const hooksDir = install(root);
    assert.equal(path.resolve(hooksDir), path.join(root, '.git', 'hooks'));
    assert.equal(fs.readFileSync(path.join(hooksDir, 'pre-commit'), 'utf8'), '#!/bin/sh\necho policy\n');
    assert.ok(fs.existsSync(path.join(root, '.githooks', 'pre-commit')));
    const configured = spawnSync(git, ['config', '--local', '--get', 'core.hooksPath'], { cwd: root, encoding: 'utf8' });
    assert.equal(configured.stdout.trim(), '');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('installer refuses a folder that lacks the hook, and from a folder of a larger repository never replaces another pre-commit hook', () => {
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'builder-hook-refuse-')));
  try {
    assert.equal(spawnSync(git, ['init', '--quiet'], { cwd: root }).status, 0);
    const sub = path.join(root, 'sub');
    fs.mkdirSync(sub);
    assert.throws(() => install(sub), /missing repository hook: \.githooks\/pre-commit/);
    assert.throws(() => install(root), /missing repository hook: \.githooks\/pre-commit/);
    fs.mkdirSync(path.join(sub, '.githooks'));
    fs.writeFileSync(path.join(sub, '.githooks', 'pre-commit'), '#!/bin/sh\necho policy\n');
    const hooksDir = install(sub);
    assert.equal(path.resolve(hooksDir), path.join(root, '.git', 'hooks'));
    assert.equal(fs.readFileSync(path.join(hooksDir, 'pre-commit'), 'utf8'), '#!/bin/sh\necho policy\n');
    fs.writeFileSync(path.join(hooksDir, 'pre-commit'), '#!/bin/sh\necho other\n');
    assert.throws(() => install(sub), /another pre-commit hook is installed/);
    assert.equal(fs.readFileSync(path.join(hooksDir, 'pre-commit'), 'utf8'), '#!/bin/sh\necho other\n');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('installer --chain preserves an existing monorepo pre-commit hook (including exec) and runs both in order', () => {
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'studio-hook-chain-')));
  try {
    assert.equal(spawnSync(git, ['init', '--quiet'], { cwd: root }).status, 0);
    const sub = path.join(root, 'builder');
    fs.mkdirSync(path.join(sub, '.githooks'), { recursive: true });
    const traceFile = path.join(root, 'hook-trace.txt');
    const originalHook = [
      '#!/bin/sh',
      '# Existing monorepo hook that uses exec like graph_source.py',
      `exec sh -c 'echo zero >> ${JSON.stringify(traceFile)}; exit \${ZERO_EXIT:-0}'`,
      '',
    ].join('\n');
    const builderHook = [
      '#!/bin/sh',
      `echo builder >> ${JSON.stringify(traceFile)}`,
      'exit ${BUILDER_EXIT:-0}',
      '',
    ].join('\n');
    fs.writeFileSync(path.join(sub, '.githooks', 'pre-commit'), builderHook);
    const hooksDir = path.join(root, '.git', 'hooks');
    fs.mkdirSync(hooksDir, { recursive: true });
    fs.writeFileSync(path.join(hooksDir, 'pre-commit'), originalHook, { mode: 0o755 });

    const installed = install(sub, { chain: true });
    assert.equal(path.resolve(installed), hooksDir);
    assert.equal(fs.readFileSync(path.join(hooksDir, 'pre-commit.chained'), 'utf8'), originalHook);

    // Re-installing (with or without chain) is idempotent and preserves pre-commit.chained.
    install(sub, { chain: true });
    install(sub);
    assert.equal(fs.readFileSync(path.join(hooksDir, 'pre-commit.chained'), 'utf8'), originalHook);

    // Running pre-commit executes the preserved exec hook first, then Builder's hook.
    const bothPass = spawnSync(path.join(hooksDir, 'pre-commit'), [], { cwd: root, encoding: 'utf8' });
    assert.equal(bothPass.status, 0, bothPass.stderr);
    assert.equal(fs.readFileSync(traceFile, 'utf8'), 'zero\nbuilder\n');

    // Failure in the preserved hook aborts before Builder's hook runs.
    fs.writeFileSync(traceFile, '');
    const zeroFails = spawnSync(path.join(hooksDir, 'pre-commit'), [], { cwd: root, encoding: 'utf8', env: { ...process.env, ZERO_EXIT: '7' } });
    assert.equal(zeroFails.status, 7);
    assert.equal(fs.readFileSync(traceFile, 'utf8'), 'zero\n');

    // Failure in Builder's hook still fails the commit.
    fs.writeFileSync(traceFile, '');
    const builderFails = spawnSync(path.join(hooksDir, 'pre-commit'), [], { cwd: root, encoding: 'utf8', env: { ...process.env, BUILDER_EXIT: '3' } });
    assert.equal(builderFails.status, 3);
    assert.equal(fs.readFileSync(traceFile, 'utf8'), 'zero\nbuilder\n');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('installer --chain resolves an active custom core.hooksPath hook before unsetting config and runs both hooks', () => {
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'studio-hook-custom-path-')));
  try {
    assert.equal(spawnSync(git, ['init', '--quiet'], { cwd: root }).status, 0);
    const sub = path.join(root, 'builder');
    const customHooks = path.join(root, 'custom-hooks');
    fs.mkdirSync(path.join(sub, '.githooks'), { recursive: true });
    fs.mkdirSync(customHooks, { recursive: true });
    const traceFile = path.join(root, 'hook-trace.txt');
    fs.writeFileSync(path.join(customHooks, 'sibling.txt'), 'from-sibling\n');
    const customHook = [
      '#!/bin/sh',
      'sibling=$(cat "$(dirname "$0")/sibling.txt")',
      `echo "custom:$sibling" >> ${JSON.stringify(traceFile)}`,
      'exit ${CUSTOM_EXIT:-0}',
      '',
    ].join('\n');
    const builderHook = [
      '#!/bin/sh',
      `echo builder >> ${JSON.stringify(traceFile)}`,
      'exit ${BUILDER_EXIT:-0}',
      '',
    ].join('\n');
    fs.writeFileSync(path.join(customHooks, 'pre-commit'), customHook, { mode: 0o755 });
    fs.writeFileSync(path.join(sub, '.githooks', 'pre-commit'), builderHook, { mode: 0o755 });
    assert.equal(spawnSync(git, ['config', '--local', 'core.hooksPath', 'custom-hooks'], { cwd: root }).status, 0);

    // Without --chain, nested install refuses AND keeps core.hooksPath intact.
    assert.throws(() => install(sub), /another pre-commit hook is installed/);
    assert.equal(spawnSync(git, ['config', '--local', '--get', 'core.hooksPath'], { cwd: root, encoding: 'utf8' }).stdout.trim(), 'custom-hooks');

    // With --chain, the active custom hook is invoked in place so $(dirname "$0") sibling files still resolve.
    const hooksDir = install(sub, { chain: true });
    assert.equal(path.resolve(hooksDir), path.join(root, '.git', 'hooks'));
    assert.equal(spawnSync(git, ['config', '--local', '--get', 'core.hooksPath'], { cwd: root, encoding: 'utf8' }).stdout.trim(), '');
    assert.ok(!fs.existsSync(path.join(hooksDir, 'pre-commit.chained')), 'custom core.hooksPath hook is kept in place, not copied out of its directory');
    assert.equal(fs.readFileSync(path.join(customHooks, 'pre-commit'), 'utf8'), customHook);

    // Re-installing (with or without --chain) stays idempotent and keeps invoking the custom hook in place.
    install(sub, { chain: true });
    install(sub);

    const bothPass = spawnSync(path.join(hooksDir, 'pre-commit'), [], { cwd: root, encoding: 'utf8' });
    assert.equal(bothPass.status, 0, bothPass.stderr);
    assert.equal(fs.readFileSync(traceFile, 'utf8'), 'custom:from-sibling\nbuilder\n');

    fs.writeFileSync(traceFile, '');
    const customFails = spawnSync(path.join(hooksDir, 'pre-commit'), [], { cwd: root, encoding: 'utf8', env: { ...process.env, CUSTOM_EXIT: '5' } });
    assert.equal(customFails.status, 5);
    assert.equal(fs.readFileSync(traceFile, 'utf8'), 'custom:from-sibling\n');

    fs.writeFileSync(traceFile, '');
    const builderFails = spawnSync(path.join(hooksDir, 'pre-commit'), [], { cwd: root, encoding: 'utf8', env: { ...process.env, BUILDER_EXIT: '4' } });
    assert.equal(builderFails.status, 4);
    assert.equal(fs.readFileSync(traceFile, 'utf8'), 'custom:from-sibling\nbuilder\n');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('installer --chain preserves symlinked custom core.hooksPath path so dirname "$0" stays in the hook directory', () => {
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'studio-hook-symlink-')));
  try {
    assert.equal(spawnSync(git, ['init', '--quiet'], { cwd: root }).status, 0);
    const sub = path.join(root, 'builder');
    const customHooks = path.join(root, 'custom-hooks');
    const targetDir = path.join(root, 'shared-hook-targets');
    fs.mkdirSync(path.join(sub, '.githooks'), { recursive: true });
    fs.mkdirSync(customHooks, { recursive: true });
    fs.mkdirSync(targetDir, { recursive: true });
    const traceFile = path.join(root, 'hook-trace.txt');
    // Sibling file lives in custom-hooks/, NOT in shared-hook-targets/.
    fs.writeFileSync(path.join(customHooks, 'sibling.txt'), 'from-symlink-dir\n');
    const realHookPath = path.join(targetDir, 'real-hook.sh');
    fs.writeFileSync(realHookPath, [
      '#!/bin/sh',
      'sibling=$(cat "$(dirname "$0")/sibling.txt")',
      `echo "symlink:$sibling" >> ${JSON.stringify(traceFile)}`,
      '',
    ].join('\n'), { mode: 0o755 });
    fs.symlinkSync(realHookPath, path.join(customHooks, 'pre-commit'));
    fs.writeFileSync(path.join(sub, '.githooks', 'pre-commit'), [
      '#!/bin/sh',
      `echo builder >> ${JSON.stringify(traceFile)}`,
      '',
    ].join('\n'), { mode: 0o755 });
    assert.equal(spawnSync(git, ['config', '--local', 'core.hooksPath', 'custom-hooks'], { cwd: root }).status, 0);

    // Baseline: passes when invoked through custom-hooks/pre-commit before install.
    const before = spawnSync(path.join(customHooks, 'pre-commit'), [], { cwd: root, encoding: 'utf8' });
    assert.equal(before.status, 0, before.stderr);
    assert.equal(fs.readFileSync(traceFile, 'utf8'), 'symlink:from-symlink-dir\n');

    fs.writeFileSync(traceFile, '');
    const hooksDir = install(sub, { chain: true });
    install(sub);
    const after = spawnSync(path.join(hooksDir, 'pre-commit'), [], { cwd: root, encoding: 'utf8' });
    assert.equal(after.status, 0, after.stderr);
    assert.equal(fs.readFileSync(traceFile, 'utf8'), 'symlink:from-symlink-dir\nbuilder\n');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
