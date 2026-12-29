import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { serveFolder } from '../../scripts/frames/bundle_page.ts';
import { type Dict, FULL, PACKAGE_TIMEOUT_MS, ROOT, readJson, sharedBundle, temporary } from './package_builder_deploy.support.ts';
import { stageWalkthroughProject } from './theme_walkthrough.support.ts';

function softwareRenderingSkip(): string | false {
  if (process.platform !== 'linux') return 'Non-Linux software-rendering coverage is not set up';
  try { fs.statSync('/usr/share/glvnd/egl_vendor.d/50_mesa.json'); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    return 'Mesa EGL software renderer is not installed (libegl-mesa0)';
  }
  return false;
}

const run = (...args: string[]) => {
  const result = spawnSync(process.execPath, args, { cwd: ROOT, encoding: 'utf8', timeout: PACKAGE_TIMEOUT_MS });
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stdout + result.stderr);
};
const packaged = { timeout: PACKAGE_TIMEOUT_MS, skip: FULL ? false : 'full only: package a path bundle' };
const { bundle } = sharedBundle(out => {
  const directory = path.dirname(out), report = path.join(directory, 'package.json');
  const project = stageWalkthroughProject(directory), file = path.join(project, 'project.json');
  const doc = readJson(file);
  doc.registry = { ...doc.registry as object, repo: 'example/enclosure', repoLicense: 'MIT' };
  fs.writeFileSync(file, JSON.stringify(doc));
  run('pipeline/package_builder_deploy.ts', '--projects', project, '--out', out, '--deploy-flags', '{"projectPaths":true}', '--report', report);
  return Promise.resolve(readJson(report).verification as Dict);
});

test('a path bundle serves its index for a direct step link and reports missing assets', packaged, async () => {
  const { out } = await bundle();
  const manifest = readJson(path.join(out, 'bundle-manifest.json'));
  assert.equal(manifest.artifact, 'monolith-builder-bundle');
  assert.deepEqual(manifest.datasets, ['enclosure']);
  const server = await serveFolder(out);
  try {
    const visit = (route: string) => fetch(server.base + route, { headers: { accept: 'text/html' } });
    const index = await (await visit('index.html')).text();
    const builder = await (await visit('builder.html')).text();
    for (const html of [index, builder]) assert.ok(html.includes('<base href="/" data-project-paths>'));
    const step = await visit('enclosure/FL-250-250-250/frame/2');
    assert.equal(step.status, 200);
    assert.equal(await step.text(), index);
    assert.equal((await visit('missing.js')).status, 404);
  } finally { server.close(); }
});

test('a path bundle reopens the configured assembly step at its own address', { ...packaged, skip: packaged.skip || softwareRenderingSkip() }, temporary(async directory => {
  const { out } = await bundle(), report = path.join(directory, 'journey.json');
  run('scripts/check-builder-journey.ts', '--bundle', out, '--report', report, '--artifacts', path.join(directory, 'artifacts'), '--software');
  const receipt = readJson(report);
  assert.equal(receipt.ok, true);
  assert.equal(receipt.configuration, 'FL-250-250-250');
  assert.deepEqual(receipt.assembly, { firstStep: 'Place side rail', nextStep: 'Place top rail', route: '/enclosure/FL-250-250-250/frame/2' });
}));
