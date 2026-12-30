// Synthetic package, verify, and staging deployment checks (pipeline/deploy_builder.ts). Every staging target is a temporary
// folder with a stand-in .git: nothing here pushes or publishes.
//
// The Python suite served the staging folder over a local HTTP server to show an
// old tab can still fetch retained URLs. A static host serves the staged bytes at
// their paths, so these ports read the same paths from the staged folder.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, test } from 'node:test';
import * as deploy from '../../pipeline/deploy_builder.ts';
import * as packager from '../../pipeline/package_builder_deploy.ts';
import { smallModel } from '../small_model.ts';
import * as dataAssets from '../../pipeline/builder_data_assets.ts';
import * as runtimeAssets from '../../pipeline/builder_runtime_assets.ts';
import { rglobSuffix } from '../../pipeline/builder_bundle_files.ts';
import { resolvePath, samePath } from '../../server/files.ts';
import { at, must } from '../../server/checked.ts';
import { BUILDER_FILES } from '../../server/project_files.ts';

const REGISTRY = BUILDER_FILES.siteRegistry;

type Dict = Record<string, unknown>;
/** What the synthetic verifiers below report. */
type VerifyReport = { ok: boolean; violations: string[] };
const COMMIT = 'a'.repeat(40);
const originalDeployHooks = { ...deploy.deployHooks };
const originalPackagerHooks = { ...packager.packagerHooks };
afterEach(() => {
  Object.assign(deploy.deployHooks, originalDeployHooks);
  Object.assign(packager.packagerHooks, originalPackagerHooks);
});

function temporary(action: (directory: string) => void | Promise<void>): () => Promise<void> {
  return async () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'builder-deploy-'));
    try {
      await action(directory);
    } finally {
      fs.rmSync(directory, { recursive: true, force: true });
    }
  };
}

function sourceState(clean = true): Dict {
  return { schemaVersion: 1, artifact: 'monolith-builder-source', sourceCommit: COMMIT, sourceBranch: 'main', sourceTreeClean: clean, sourceStatusEntries: clean ? 0 : 1 };
}

function checks(ok = true): Dict {
  return { ok, returnCode: ok ? 0 : 1, command: 'synthetic full checks' };
}

class FakePackager implements deploy.PackagerModule {
  readonly violations: string[];
  constructor(violations: string[] = []) {
    this.violations = violations;
  }
  async packageBundle(outDir: string, _datasets: string[] | null, options: packager.BuildOptions): Promise<Dict> {
    fs.rmSync(outDir, { recursive: true, force: true });
    fs.mkdirSync(outDir, { recursive: true });
    fs.writeFileSync(path.join(outDir, 'builder.html'), '<!doctype html><title>Builder</title>\n');
    if (options.sourceProvenance) fs.writeFileSync(path.join(outDir, 'source-provenance.json'), JSON.stringify(options.sourceProvenance) + '\n');
    return { ok: true, violations: [], file_count: 1 };
  }
  async verify(_outDir: string): Promise<Dict> {
    return { ok: !this.violations.length, violations: [...this.violations], file_count: 1 };
  }
}

function stages(report: Dict): string[] {
  return (report.stages as Dict[]).map(row => String(row.stage));
}

async function deployError(run: Promise<unknown>): Promise<deploy.DeployError> {
  try {
    await run;
  } catch (error) {
    if (error instanceof deploy.DeployError) return error;
    throw error;
  }
  throw new Error('the deployment was not stopped');
}

function stagingEntries(directory: string): string[] {
  return fs.readdirSync(directory).filter(name => name.startsWith('.staging.'));
}

test('package, verify and stage', temporary(async root => {
  const out = path.join(root, 'bundle'), staging = path.join(root, 'staging');
  fs.mkdirSync(path.join(staging, '.git'), { recursive: true });
  fs.writeFileSync(path.join(staging, 'old.txt'), 'old');
  const report = await deploy.runDeploy({ out, pushStaging: staging, approveCommit: COMMIT },
    { packagerModule: new FakePackager(), sourceStateProvider: () => sourceState(), checksRunner: () => checks() });
  assert.ok(report.ok);
  assert.deepEqual(stages(report), ['SOURCE', 'PACKAGE', 'VERIFY', 'CHECK', 'STAGE']);
  assert.ok(fs.existsSync(path.join(staging, '.git')));
  assert.ok(fs.existsSync(path.join(staging, 'builder.html')));
  const provenance = JSON.parse(fs.readFileSync(path.join(staging, 'source-provenance.json'), 'utf8')) as { sourceCommit: unknown; sourceTreeClean: unknown };
  assert.ok(provenance.sourceCommit === COMMIT && provenance.sourceTreeClean === true);
  assert.ok(!fs.existsSync(path.join(staging, 'old.txt')));
  assert.ok(fs.existsSync(path.join(out, deploy.REPORT_NAME)));
}));

test('a verify failure stops staging', temporary(async root => {
  const out = path.join(root, 'bundle'), staging = path.join(root, 'staging');
  fs.mkdirSync(path.join(staging, '.git'), { recursive: true });
  const error = await deployError(deploy.runDeploy({ out, pushStaging: staging, approveCommit: COMMIT },
    { packagerModule: new FakePackager(['injected violation']), sourceStateProvider: () => sourceState(), checksRunner: () => checks() }));
  assert.equal(error.report.failedStage, 'VERIFY');
  assert.ok(!stages(error.report).includes('STAGE'));
  assert.ok(!fs.existsSync(path.join(staging, 'builder.html')));
}));

test('a dry run does not mutate staging', temporary(async root => {
  const out = path.join(root, 'bundle'), staging = path.join(root, 'staging');
  fs.mkdirSync(out);
  fs.writeFileSync(path.join(out, 'builder.html'), 'builder');
  fs.mkdirSync(path.join(staging, '.git'), { recursive: true });
  fs.writeFileSync(path.join(staging, 'old.txt'), 'old');
  const result = await deploy.copyBundleToStaging(out, staging, { dryRun: true });
  assert.ok(result.dryRun && fs.existsSync(path.join(staging, 'old.txt')));
  assert.ok(!fs.existsSync(path.join(staging, 'builder.html')));
}));

test('release staging requires a clean, exact, approved commit', temporary(async root => {
  const out = path.join(root, 'bundle'), staging = path.join(root, 'staging');
  fs.mkdirSync(path.join(staging, '.git'), { recursive: true });
  for (const [options, provider, expected] of [
    [{ out, pushStaging: staging, approveCommit: COMMIT }, () => sourceState(false), 'SOURCE'],
    [{ out, pushStaging: staging, approveCommit: 'b'.repeat(40) }, () => sourceState(), 'APPROVAL'],
  ] as const) {
    const error = await deployError(deploy.runDeploy(options, { packagerModule: new FakePackager(), sourceStateProvider: provider, checksRunner: () => checks() }));
    assert.equal(error.report.failedStage, expected);
  }
  assert.ok(!fs.existsSync(path.join(staging, 'builder.html')));
}));

test('a dry run needs no approval and a full-check failure stops the copy', temporary(async root => {
  const out = path.join(root, 'bundle'), staging = path.join(root, 'staging');
  fs.mkdirSync(path.join(staging, '.git'), { recursive: true });
  fs.writeFileSync(path.join(staging, 'old.txt'), 'old');
  const report = await deploy.runDeploy({ out, pushStaging: staging, dryRun: true },
    { packagerModule: new FakePackager(), sourceStateProvider: () => sourceState(), checksRunner: () => checks() });
  assert.ok(report.ok && at(report.stages, report.stages.length - 1).status === 'dry-run');
  assert.ok(fs.existsSync(path.join(staging, 'old.txt')));
  const error = await deployError(deploy.runDeploy({ out, pushStaging: staging, approveCommit: COMMIT },
    { packagerModule: new FakePackager(), sourceStateProvider: () => sourceState(), checksRunner: () => checks(false) }));
  assert.equal(error.report.failedStage, 'CHECK');
  assert.ok(fs.existsSync(path.join(staging, 'old.txt')));
}));

test('a source change during checks stops the copy', temporary(async root => {
  const out = path.join(root, 'bundle'), staging = path.join(root, 'staging');
  fs.mkdirSync(path.join(staging, '.git'), { recursive: true });
  const states = [sourceState(), sourceState(false)];
  const error = await deployError(deploy.runDeploy({ out, pushStaging: staging, approveCommit: COMMIT },
    { packagerModule: new FakePackager(), sourceStateProvider: () => must(states.shift(), 'a source state'), checksRunner: () => checks() }));
  assert.equal(error.report.failedStage, 'CHECK');
  assert.ok(error.message.includes('changed during verification'));
  assert.ok(!fs.existsSync(path.join(staging, 'builder.html')));
}));

function stagingFixture(root: string, gitFile = false): [string, string] {
  const out = path.join(root, 'bundle'), staging = path.join(root, 'staging');
  fs.mkdirSync(path.join(out, 'assets'), { recursive: true });
  fs.writeFileSync(path.join(out, 'assets', 'scene.bin'), Buffer.from('new scene\x00'));
  fs.writeFileSync(path.join(out, 'builder.html'), 'new page');
  fs.mkdirSync(path.join(staging, 'old-assets'), { recursive: true });
  fs.writeFileSync(path.join(staging, 'old-assets', 'scene.bin'), Buffer.from('old scene\x00'));
  fs.writeFileSync(path.join(staging, 'builder.html'), 'old page');
  if (gitFile) {
    fs.writeFileSync(path.join(staging, '.git'), 'gitdir: ../repository/.git/worktrees/staging\n');
  } else {
    fs.mkdirSync(path.join(staging, '.git'));
    fs.writeFileSync(path.join(staging, '.git', 'index'), Buffer.from('original index\x00'));
  }
  return [out, staging];
}

const ORIGINAL_INDEX = Buffer.from('original index\x00');

for (const gitFile of [false, true]) {
  test(`staging has the exact candidate bytes and preserves Git (git file ${gitFile})`, temporary(async root => {
    const [out, staging] = stagingFixture(root, gitFile);
    const gitPath = gitFile ? path.join(staging, '.git') : path.join(staging, '.git', 'index');
    const gitBytes = fs.readFileSync(gitPath);
    const result = await deploy.copyBundleToStaging(out, staging, { dryRun: false });
    assert.ok(result.candidateVerified && result.stagingVerified);
    assert.deepEqual(deploy.stagingInventory(staging, true), deploy.stagingInventory(out));
    assert.deepEqual(fs.readFileSync(gitPath), gitBytes);
    assert.deepEqual(stagingEntries(root), []);
  }));
}

for (const failure of ['copy', 'candidate-bytes', 'source-change', 'staging-change']) {
  test(`a preparation failure preserves the previous site (${failure})`, temporary(async root => {
    const [out, staging] = stagingFixture(root);
    const before = deploy.stagingInventory(staging, true);
    const copyTree = originalDeployHooks.copyTree;
    deploy.deployHooks.copyTree = (source, target) => {
      if (failure === 'copy') {
        fs.mkdirSync(target);
        fs.writeFileSync(path.join(target, 'partial'), 'partial');
        throw new Error('injected copy failure');
      }
      copyTree(source, target);
      if (samePath(resolvePath(source), resolvePath(out))) {
        const changedBy: Record<string, string> = { 'candidate-bytes': target, 'source-change': out, 'staging-change': staging };
        const changed = must(changedBy[failure], 'the folder changed under ' + failure);
        fs.writeFileSync(path.join(changed, 'concurrent.txt'), 'preserve this change');
      }
    };
    await assert.rejects(deploy.copyBundleToStaging(out, staging, { dryRun: false }));
    const after = deploy.stagingInventory(staging, true);
    for (const [item, digest] of Object.entries(before)) assert.equal(after[item], digest, item);
    assert.equal(Object.keys(after).length, Object.keys(before).length + (failure === 'staging-change' ? 1 : 0));
    assert.deepEqual(fs.readFileSync(path.join(staging, '.git', 'index')), ORIGINAL_INDEX);
    assert.deepEqual(stagingEntries(root), []);
  }));
}

for (const failure of ['git-move', 'publish', 'readback']) {
  test(`a publication failure restores the old site and Git (${failure})`, temporary(async root => {
    const [out, staging] = stagingFixture(root);
    const before = deploy.stagingInventory(staging, true);
    deploy.deployHooks.rename = (source, target) => {
      if ((failure === 'git-move' && path.basename(source) === '.git' && path.basename(path.dirname(source)) === 'previous')
          || (failure === 'publish' && path.basename(source) === 'candidate' && samePath(target, resolvePath(staging)))) {
        throw new Error('injected publication failure');
      }
      fs.renameSync(source, target);
      if (failure === 'readback' && path.basename(source) === 'candidate' && samePath(target, resolvePath(staging))) {
        fs.writeFileSync(path.join(staging, 'builder.html'), 'injected corrupt copy');
      }
    };
    await assert.rejects(deploy.copyBundleToStaging(out, staging, { dryRun: false }));
    assert.deepEqual(deploy.stagingInventory(staging, true), before);
    assert.deepEqual(fs.readFileSync(path.join(staging, '.git', 'index')), ORIGINAL_INDEX);
    assert.deepEqual(stagingEntries(root), []);
  }));
}

test('a failed restore keeps the recovery trees and blocks another writer', temporary(async root => {
  const [out, staging] = stagingFixture(root);
  deploy.deployHooks.rename = (source, target) => {
    if (samePath(target, resolvePath(staging))) throw new Error('injected destination failure');
    fs.renameSync(source, target);
  };
  await assert.rejects(deploy.copyBundleToStaging(out, staging, { dryRun: false }), /staging restore failed/);
  const workspaces = fs.readdirSync(root).filter(name => name.startsWith('.staging.stage-'));
  assert.equal(workspaces.length, 1);
  const workspace = path.join(root, at(workspaces, 0));
  assert.equal(fs.readFileSync(path.join(workspace, 'previous', 'builder.html'), 'utf8'), 'old page');
  assert.deepEqual(fs.readFileSync(path.join(workspace, 'previous', '.git', 'index')), ORIGINAL_INDEX);
  assert.equal(fs.readFileSync(path.join(workspace, 'candidate', 'builder.html'), 'utf8'), 'new page');
  assert.ok(fs.statSync(path.join(root, '.staging.deploy.lock')).isFile());
  await assert.rejects(deploy.copyBundleToStaging(out, staging, { dryRun: false }), /locked/);
}));

test('an existing staging lock is not stolen', temporary(async root => {
  const [out, staging] = stagingFixture(root);
  const lock = path.join(root, '.staging.deploy.lock');
  fs.writeFileSync(lock, 'another publisher');
  await assert.rejects(deploy.copyBundleToStaging(out, staging, { dryRun: false }), /locked/);
  assert.equal(fs.readFileSync(lock, 'utf8'), 'another publisher');
  assert.equal(fs.readFileSync(path.join(staging, 'builder.html'), 'utf8'), 'old page');
}));

test('a verified bundle change during checks refuses staging', temporary(async root => {
  const [out, staging] = stagingFixture(root);
  const error = await deployError(deploy.runDeploy({ out, pushStaging: staging, approveCommit: COMMIT }, {
    packagerModule: new FakePackager(), sourceStateProvider: () => sourceState(),
    checksRunner: () => {
      fs.writeFileSync(path.join(out, 'builder.html'), 'changed after verification');
      return checks();
    },
  }));
  assert.equal(error.report.failedStage, 'STAGE');
  assert.ok(error.message.includes('verified bundle changed'));
  assert.equal(fs.readFileSync(path.join(staging, 'builder.html'), 'utf8'), 'old page');
}));

test('a bundle cannot replace the staging Git', temporary(async root => {
  const [out, staging] = stagingFixture(root);
  fs.writeFileSync(path.join(out, '.git'), 'untrusted repository');
  await assert.rejects(deploy.copyBundleToStaging(out, staging, { dryRun: false }), /Git metadata forbidden/);
  assert.deepEqual(fs.readFileSync(path.join(staging, '.git', 'index')), ORIGINAL_INDEX);
}));

test('a bundle change during verification refuses staging', temporary(async root => {
  const [out, staging] = stagingFixture(root);
  class ChangedPackager extends FakePackager {
    override async verify(outDir: string): Promise<Dict> {
      fs.writeFileSync(path.join(outDir, 'builder.html'), 'changed during verification');
      return super.verify(outDir);
    }
  }
  const error = await deployError(deploy.runDeploy({ out, pushStaging: staging, approveCommit: COMMIT },
    { packagerModule: new ChangedPackager(), sourceStateProvider: () => sourceState(), checksRunner: () => checks() }));
  assert.ok(error.message.includes('verified bundle changed'));
  assert.equal(fs.readFileSync(path.join(staging, 'builder.html'), 'utf8'), 'old page');
}));

test('an interrupted file copy never removes the old site', temporary(async root => {
  const [out, staging] = stagingFixture(root);
  const before = deploy.stagingInventory(staging, true);
  let copied = 0;
  deploy.deployHooks.copyFile = (source, target) => {
    copied += 1;
    if (copied === 2) throw new Error('injected second file failure');
    originalDeployHooks.copyFile(source, target);
  };
  await assert.rejects(deploy.copyBundleToStaging(out, staging, { dryRun: false }));
  assert.ok(copied >= 2);
  assert.deepEqual(deploy.stagingInventory(staging, true), before);
  assert.deepEqual(fs.readFileSync(path.join(staging, '.git', 'index')), ORIGINAL_INDEX);
}));

class Interrupt extends Error {}

for (const moved of [false, true]) {
  test(`an interrupt at the initial rename preserves the old site (moved ${moved})`, temporary(async root => {
    const [out, staging] = stagingFixture(root);
    const before = deploy.stagingInventory(staging, true);
    deploy.deployHooks.rename = (source, target) => {
      if (samePath(resolvePath(source), resolvePath(staging)) && path.basename(target) === 'previous') {
        if (moved) fs.renameSync(source, target);
        throw new Interrupt('injected interrupt at backup boundary');
      }
      fs.renameSync(source, target);
    };
    await assert.rejects(deploy.copyBundleToStaging(out, staging, { dryRun: false }), Interrupt);
    assert.deepEqual(deploy.stagingInventory(staging, true), before);
    assert.deepEqual(fs.readFileSync(path.join(staging, '.git', 'index')), ORIGINAL_INDEX);
    assert.deepEqual(stagingEntries(root), []);
  }));
}

// ---------------------------------------------------------------- retained geometry, data and runtime

/** The files of a small model: its index and its triangles. */
const MODEL_FILES = 2;
function geometryArtifact(root: string, mesh: string, project = 'sample', document: string | null = null): string {
  fs.mkdirSync(root, { recursive: true });
  for (const name of ['builder.html', 'index.html']) fs.writeFileSync(path.join(root, name), '<html><head></head><body>Builder</body></html>');
  packager.writeJson(path.join(root, 'builder-version.json'), { version: '2026.09.27', commit: 'same-head' });
  const relative = `variants/projects/${project}/shared.glb`;
  fs.mkdirSync(path.dirname(path.join(root, relative)), { recursive: true });
  fs.writeFileSync(path.join(root, relative), smallModel([mesh]));
  const registry = { datasets: { [project]: { lib: relative } } } as unknown as Parameters<typeof packager.addressGeometry>[1];
  packager.addressGeometry(root, registry);
  if (document !== null) {
    const target = path.join(root, `variants/_sequence/${project}.json`);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, document);
  }
  packager.stampDataIdentity(root);
  packager.stampStaticBundle(root);
  packager.writeJson(path.join(root, packager.MANIFEST_NAME), {
    schemaVersion: 2, artifact: 'monolith-builder-bundle', datasets: [project], files: packager.manifest(root),
  });
  const lib = must(registry.datasets[project], 'the ' + project + ' dataset').lib;
  if (typeof lib !== 'string') throw new TypeError('the ' + project + ' mesh library is not a path');
  return lib;
}

/** Synthetic mesh bytes have no CAD payload: all identity and cache gates, not the semantic ones. */
async function verifyGeometryArtifact(root: string): Promise<VerifyReport> {
  const issues: string[] = [];
  packager.verifyManifest(root, issues);
  packager.verifyStaticBundle(root, issues);
  packager.verifyDataIdentity(root, issues);
  packager.verifyGeometryCache(root, issues);
  return { ok: !issues.length, violations: issues };
}

test('an old tab can fetch an unvisited mesh after two releases', temporary(async root => {
  const staging = path.join(root, 'staging');
  const oldUrl = geometryArtifact(staging, 'old mesh');
  fs.mkdirSync(path.join(staging, '.git'));
  fs.writeFileSync(path.join(staging, '.git/index'), 'git state');
  deploy.deployHooks.verifyBundle = verifyGeometryArtifact;
  // The old tab has only read the registry.
  const heldBytes = fs.readFileSync(path.join(staging, oldUrl));
  const heldUrl = (JSON.parse(fs.readFileSync(dataAssets.resource(staging, 'variants/_registry/datasets.json'), 'utf8')) as { datasets: { sample: { lib: string } } }).datasets.sample.lib;
  assert.equal(heldUrl, oldUrl);
  let out = '';
  for (const number of [1, 2]) {
    out = path.join(root, `release-${number}`);
    geometryArtifact(out, `new mesh ${number}`);
    const before = deploy.stagingInventory(out);
    const dry = await deploy.copyBundleToStaging(out, staging, { dryRun: true });
    const result = await deploy.copyBundleToStaging(out, staging, { dryRun: false });
    assert.equal(result.retainedGeometry.length, number * MODEL_FILES);
    assert.deepEqual(dry.retainedGeometry, result.retainedGeometry);
    assert.deepEqual(deploy.stagingInventory(out), before);
    assert.ok((await verifyGeometryArtifact(staging)).ok);
  }
  assert.deepEqual(fs.readFileSync(path.join(staging, heldUrl)), heldBytes);
  assert.equal(rglobSuffix(staging, '.glb').length, 3 * MODEL_FILES);
  assert.equal(fs.readFileSync(path.join(staging, '.git/index'), 'utf8'), 'git state');
  // Re-staging the same release neither duplicates nor drops history.
  const repeat = await deploy.copyBundleToStaging(out, staging, { dryRun: false });
  assert.equal(repeat.retainedGeometry.length, 2 * MODEL_FILES);
  assert.equal(rglobSuffix(staging, '.glb').length, 3 * MODEL_FILES);
  // An explicit withdrawal drops that project's current and old geometry.
  const withdrawn = path.join(root, 'withdrawn');
  geometryArtifact(withdrawn, 'other project', 'other');
  await deploy.copyBundleToStaging(withdrawn, staging, { dryRun: false });
  assert.ok(!fs.existsSync(path.join(staging, oldUrl)));
  assert.ok(!fs.existsSync(path.join(staging, packager.RETAINED_GEOMETRY_NAME)));
}));

for (const changedMesh of [false, true]) {
  test(`an old tab's first JSON read survives two releases without duplicate aliases (changed mesh ${changedMesh})`, temporary(async root => {
    const staging = path.join(root, 'staging');
    geometryArtifact(staging, 'same mesh', 'sample', '{"release":0}');
    fs.mkdirSync(path.join(staging, '.git'));
    deploy.deployHooks.verifyBundle = verifyGeometryArtifact;
    const page = fs.readFileSync(path.join(staging, 'builder.html'), 'latin1');
    const held = JSON.parse(at(must(new RegExp(dataAssets.IDENTITY.source).exec(page), 'the page data identity'), 1)) as dataAssets.DataIdentity;
    const logical = 'variants/_sequence/sample.json';
    const oldUrl = dataAssets.address(logical, held.files[logical]);
    let current = '';
    for (const number of [1, 2]) {
      current = path.join(root, String(number));
      geometryArtifact(current, changedMesh ? `mesh ${number}` : 'same mesh', 'sample', JSON.stringify({ release: number }));
      const expected = deploy.stagingInventory(current);
      const dry = await deploy.copyBundleToStaging(current, staging, { dryRun: true });
      const result = await deploy.copyBundleToStaging(current, staging, { dryRun: false });
      // The project list names the mesh, so a changed mesh also keeps each earlier list for the tabs that read it.
      assert.equal(result.retainedData.filter(row => row.logical === logical).length, number);
      assert.equal(result.retainedData.filter(row => row.logical === REGISTRY).length, changedMesh ? number : 0);
      assert.equal(result.retainedGeometry.length, changedMesh ? number * MODEL_FILES : 0);
      assert.deepEqual(result.retainedData, dry.retainedData);
      assert.deepEqual(deploy.stagingInventory(current), expected);
      assert.ok((await verifyGeometryArtifact(staging)).ok);
    }
    assert.equal(fs.readFileSync(path.join(staging, oldUrl), 'utf8'), '{"release":0}');
    assert.ok(!fs.existsSync(path.join(staging, logical)));
    assert.equal(fs.readdirSync(path.join(staging, 'variants/_sequence')).filter(name => name.endsWith('.json')).length, 3);
    const repeat = await deploy.copyBundleToStaging(current, staging, { dryRun: false });
    assert.equal(repeat.retainedData.length, changedMesh ? 4 : 2);
    const withdrawn = path.join(root, 'withdrawn');
    geometryArtifact(withdrawn, 'different project', 'other', '{}');
    await deploy.copyBundleToStaging(withdrawn, staging, { dryRun: false });
    assert.ok(!fs.existsSync(path.join(staging, oldUrl)));
    assert.ok(!fs.existsSync(path.join(staging, dataAssets.HISTORY)));
  }));
}

test('retained data still passes the public privacy checks', temporary(async root => {
  const old = path.join(root, 'old'), current = path.join(root, 'current');
  geometryArtifact(old, 'mesh', 'sample', '{"source":"/home/private/model"}');
  geometryArtifact(current, 'mesh', 'sample', '{"value":1}');
  packager.retainData(current, old, packager.dataRetentionPlan(current, old));
  assert.ok((await verifyGeometryArtifact(current)).ok, 'historical bytes and identities are intact');
  // The current semantic validator is independent of historical data privacy.
  packager.packagerHooks.verifyLogicalBundle = async () => ({ ok: true, violations: [], gateReports: {} });
  const result = await packager.verify(current);
  assert.ok(!result.ok);
  assert.ok((result.violations as string[]).some((issue: string) => issue.includes('local-path')), JSON.stringify(result));
}));

for (const failure of ['data-copy', 'verify', 'readback']) {
  test(`a data retention failure preserves the previous site (${failure})`, temporary(async root => {
    const staging = path.join(root, 'staging'), current = path.join(root, 'current');
    geometryArtifact(staging, 'same mesh', 'sample', '{"release":0}');
    geometryArtifact(current, 'same mesh', 'sample', '{"release":1}');
    fs.mkdirSync(path.join(staging, '.git'));
    const before = deploy.stagingInventory(staging, true);
    deploy.deployHooks.verifyBundle = verifyGeometryArtifact;
    if (failure === 'data-copy') deploy.deployHooks.retainData = () => { throw new Error('copy failed'); };
    else if (failure === 'verify') deploy.deployHooks.verifyBundle = async () => ({ ok: false, violations: ['injected'] });
    else {
      deploy.deployHooks.rename = (source, target) => {
        fs.renameSync(source, target);
        if (path.basename(source) === 'candidate' && samePath(target, resolvePath(staging))) fs.writeFileSync(path.join(staging, dataAssets.HISTORY), 'corrupt');
      };
    }
    await assert.rejects(deploy.copyBundleToStaging(current, staging, { dryRun: false }));
    assert.deepEqual(deploy.stagingInventory(staging, true), before);
    assert.deepEqual(stagingEntries(root), []);
  }));
}

for (const failure of ['old-bytes', 'unmanifested', 'retained-copy', 'verify', 'readback']) {
  test(`a retention failure keeps the previous site (${failure})`, temporary(async root => {
    const staging = path.join(root, 'staging'), out = path.join(root, 'out');
    const oldUrl = geometryArtifact(staging, 'old mesh');
    geometryArtifact(out, 'new mesh');
    fs.mkdirSync(path.join(staging, '.git'));
    if (failure === 'old-bytes') fs.writeFileSync(path.join(staging, oldUrl), 'corrupt');
    if (failure === 'unmanifested') fs.writeFileSync(path.join(staging, 'private.txt'), 'not released');
    const before = deploy.stagingInventory(staging, true);
    deploy.deployHooks.verifyBundle = verifyGeometryArtifact;
    if (failure === 'retained-copy') deploy.deployHooks.retainGeometry = () => { throw new Error('copy failed'); };
    if (failure === 'verify') deploy.deployHooks.verifyBundle = async () => ({ ok: false, violations: ['injected failure'] });
    if (failure === 'readback') {
      deploy.deployHooks.rename = (source, target) => {
        fs.renameSync(source, target);
        if (path.basename(source) === 'candidate' && samePath(target, resolvePath(staging))) fs.writeFileSync(path.join(staging, oldUrl), 'corrupt publication');
      };
    }
    await assert.rejects(deploy.copyBundleToStaging(out, staging, { dryRun: false }));
    assert.deepEqual(deploy.stagingInventory(staging, true), before);
    assert.deepEqual(stagingEntries(root), []);
  }));
}

function runtimeArtifact(root: string, revision: number): runtimeAssets.RuntimeIdentity {
  geometryArtifact(root, 'shared large mesh', 'sample', JSON.stringify({ release: revision }));
  const files: Record<string, string> = {
    'builder/main.js': "export const lazy=()=>import('./lazy.js');",
    'builder/lazy.js': `export default ${revision};`,
    'core/worker.js': `postMessage(${revision});`,
    'core/site.css': `body{--release:${revision}}`,
  };
  for (const [relative, content] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, relative)), { recursive: true });
    fs.writeFileSync(path.join(root, relative), content);
  }
  const value = runtimeAssets.seal(root);
  packager.refreshAssetHeaders(root);
  packager.stampStaticBundle(root);
  const document = JSON.parse(fs.readFileSync(path.join(root, packager.MANIFEST_NAME), 'utf8')) as Dict;
  document.files = packager.manifest(root);
  packager.writeJson(path.join(root, packager.MANIFEST_NAME), document);
  return value;
}

async function verifyRuntimeArtifact(root: string): Promise<VerifyReport> {
  const report = await verifyGeometryArtifact(root);
  try {
    runtimeAssets.validate(root);
  } catch (error) {
    report.violations.push(String((error as Error).message));
  }
  report.ok = !report.violations.length;
  return report;
}

test('an old page first lazy runtime reads survive two staged releases', temporary(async root => {
  const staging = path.join(root, 'staging');
  const old = runtimeArtifact(staging, 0);
  fs.mkdirSync(path.join(staging, '.git'));
  deploy.deployHooks.verifyBundle = verifyRuntimeArtifact;
  const page = fs.readFileSync(path.join(staging, 'builder.html'), 'latin1');
  const held = JSON.parse(at(must(new RegExp(runtimeAssets.IDENTITY.source).exec(page), 'the page runtime identity'), 1)) as runtimeAssets.RuntimeIdentity;
  assert.deepEqual(held, old);
  let out = '';
  for (const number of [1, 2]) {
    out = path.join(root, String(number));
    runtimeArtifact(out, number);
    const before = deploy.stagingInventory(out);
    const dry = await deploy.copyBundleToStaging(out, staging, { dryRun: true });
    const result = await deploy.copyBundleToStaging(out, staging, { dryRun: false });
    assert.deepEqual(result.retainedRuntime, dry.retainedRuntime);
    assert.equal(result.retainedRuntime.length, number);
    assert.deepEqual(deploy.stagingInventory(out), before);
    assert.ok((await verifyRuntimeArtifact(staging)).ok);
  }
  for (const [logical, expected] of [['builder/lazy.js', 'export default 0;'], ['core/worker.js', 'postMessage(0);'], ['core/site.css', 'body{--release:0}']]) {
    assert.equal(fs.readFileSync(path.join(staging, runtimeAssets.prefix(held) + logical), 'utf8'), expected);
  }
  assert.equal(rglobSuffix(staging, '.glb').length, MODEL_FILES, 'runtime history must not duplicate shared geometry');
  assert.equal(fs.readFileSync(path.join(staging, '_headers'), 'utf8').split('\n').filter(line => line.startsWith('/')).length, 6, 'geometry, the sequence, the project list and one for each runtime');
  const repeat = await deploy.copyBundleToStaging(out, staging, { dryRun: false });
  assert.equal(repeat.retainedRuntime.length, 2);
}));

for (const failure of ['copy', 'verify', 'readback']) {
  test(`a runtime retention failure restores the previous site (${failure})`, temporary(async root => {
    const staging = path.join(root, 'staging'), current = path.join(root, 'current');
    runtimeArtifact(staging, 0);
    runtimeArtifact(current, 1);
    fs.mkdirSync(path.join(staging, '.git'));
    const before = deploy.stagingInventory(staging, true);
    deploy.deployHooks.verifyBundle = verifyRuntimeArtifact;
    if (failure === 'copy') deploy.deployHooks.retainRuntime = () => { throw new Error('runtime copy failed'); };
    else if (failure === 'verify') deploy.deployHooks.verifyBundle = async () => ({ ok: false, violations: ['injected'] });
    else {
      deploy.deployHooks.rename = (source, target) => {
        fs.renameSync(source, target);
        if (path.basename(source) === 'candidate' && samePath(target, resolvePath(staging))) fs.writeFileSync(path.join(staging, runtimeAssets.HISTORY), 'corrupt');
      };
    }
    await assert.rejects(deploy.copyBundleToStaging(current, staging, { dryRun: false }));
    assert.deepEqual(deploy.stagingInventory(staging, true), before);
    assert.deepEqual(stagingEntries(root), []);
  }));
}

test('a release sealed with one rule for every runtime still supplies retained files', temporary(async root => {
  const old = path.join(root, 'old'), current = path.join(root, 'current');
  const before = runtimeArtifact(old, 1);
  fs.mkdirSync(path.join(old, '.git'));
  const headers = path.join(old, '_headers'), text = fs.readFileSync(headers, 'utf8');
  assert.ok(text.includes(`/_runtime/${before.id}/*\n`) && !text.includes('/_runtime/*\n'));
  fs.writeFileSync(headers, text.replace(`/_runtime/${before.id}/*`, '/_runtime/*'));
  packager.stampStaticBundle(old);
  const document = JSON.parse(fs.readFileSync(path.join(old, packager.MANIFEST_NAME), 'utf8')) as Dict;
  document.files = packager.manifest(old);
  packager.writeJson(path.join(old, packager.MANIFEST_NAME), document);
  const now = runtimeArtifact(current, 2);
  deploy.deployHooks.verifyBundle = verifyRuntimeArtifact;
  const result = await deploy.copyBundleToStaging(current, old, { dryRun: false });
  assert.deepEqual(result.retainedRuntime.map(row => row.identity.id), [before.id]);
  const released = fs.readFileSync(headers, 'utf8');
  for (const id of [before.id, now.id]) assert.ok(released.includes(`/_runtime/${id}/*\n`));
  assert.ok(!released.includes('/_runtime/*\n'));
  assert.ok((await verifyRuntimeArtifact(old)).ok);
}));

test('the first sealed release accepts the predecessor exact cache rules', temporary(async root => {
  const old = path.join(root, 'old'), current = path.join(root, 'current');
  geometryArtifact(old, 'old mesh', 'sample', '{"value":0}');
  fs.mkdirSync(path.join(old, '.git'));
  const paths = [...rglobSuffix(old, '.glb').map(file => path.relative(old, file).split(path.sep).join('/')), ...dataAssets.paths(old)].sort();
  fs.writeFileSync(path.join(old, '_headers'), paths.map(item => `/${item}\n  Cache-Control: public, max-age=31536000, immutable\n\n`).join(''));
  packager.stampStaticBundle(old);
  const document = JSON.parse(fs.readFileSync(path.join(old, packager.MANIFEST_NAME), 'utf8')) as Dict;
  document.files = packager.manifest(old);
  packager.writeJson(path.join(old, packager.MANIFEST_NAME), document);
  runtimeArtifact(current, 1);
  deploy.deployHooks.verifyBundle = verifyRuntimeArtifact;
  const result = await deploy.copyBundleToStaging(current, old, { dryRun: false });
  assert.equal(result.retainedGeometry.length, MODEL_FILES);
  assert.equal(result.retainedData.length, 2, 'the earlier sequence and the earlier project list naming the old mesh');
  assert.deepEqual(result.retainedRuntime, [], 'unversioned code cannot be assigned an old-page URL retroactively');
  assert.ok((await verifyRuntimeArtifact(old)).ok);
}));
