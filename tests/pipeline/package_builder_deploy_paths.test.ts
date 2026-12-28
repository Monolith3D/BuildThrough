import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { FULL, PACKAGE_TIMEOUT_MS, ROOT, readJson, temporary } from './package_builder_deploy.support.ts';
import { stageWalkthroughProject } from './theme_walkthrough.support.ts';

const packaged = { timeout: PACKAGE_TIMEOUT_MS, skip: FULL ? false : 'full only: package and reopen a build in Chromium' };
test('a path bundle reopens the configured assembly step at its own address', packaged, temporary(directory => {
  const project = stageWalkthroughProject(directory), file = path.join(project, 'project.json');
  const doc = readJson(file);
  doc.registry = { ...doc.registry as object, repo: 'example/enclosure', repoLicense: 'MIT' };
  fs.writeFileSync(file, JSON.stringify(doc));
  const bundle = path.join(directory, 'bundle'), report = path.join(directory, 'journey.json');
  const run = (...args: string[]) => {
    const result = spawnSync(process.execPath, args, { cwd: ROOT, encoding: 'utf8', timeout: PACKAGE_TIMEOUT_MS });
    assert.ifError(result.error);
    assert.equal(result.status, 0, result.stdout + result.stderr);
  };
  run('pipeline/package_builder_deploy.ts', '--projects', project, '--out', bundle, '--deploy-flags', '{"projectPaths":true}');
  run('scripts/check-builder-journey.ts', '--bundle', bundle, '--report', report, '--artifacts', path.join(directory, 'artifacts'),
    ...(process.platform === 'linux' ? ['--software'] : []));
  const receipt = readJson(report);
  assert.equal(receipt.ok, true);
  assert.equal(receipt.configuration, 'FL-250-250-250');
  assert.deepEqual(receipt.assembly, { firstStep: 'Place side rail', nextStep: 'Place top rail', route: '/enclosure/FL-250-250-250/frame/2' });
}));
