// Static Builder packaging checks for a project-neutral Builder
// (pipeline/package_builder_deploy.ts).
//
// The cases that package real bundles live in package_builder_deploy_*.test.ts, one file per bundle
// they share, so the runner packages them side by side. They take PACKAGE_TIMEOUT_MS and run only under
// `run_js_tests.ts --full`. The settings, surface record and host size gates here run on every test run.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { test } from 'node:test';
import * as packager from '../../pipeline/package_builder_deploy.ts';
import * as dsreg from '../../pipeline/dataset_registry.ts';
import * as deployPolicy from '../../pipeline/builder_deploy_policy.ts';
import * as deployScope from '../../pipeline/builder_deploy_scope.ts';
import * as dataAssets from '../../pipeline/builder_data_assets.ts';
import * as runtimeAssets from '../../pipeline/builder_runtime_assets.ts';
import { rglobSuffix } from '../../pipeline/builder_bundle_files.ts';
import { THREE_SERVED } from '../../pipeline/three_package.ts';
import { resolvePath, samePath } from '../../server/files.ts';
import { at, must } from '../../server/checked.ts';
import {
  asset, datasetRow, type Dict, FULL, lockReleased, readJson, restoreAfterEach, ROOT, surfaceRecord, temporary,
} from './package_builder_deploy.support.ts';

type Closure = { files: string[]; staticProfiles: { metadata: { files: string[]; externalImports: unknown[] } } };
type ReceiptDoc = {
  verification: { ok: boolean; violations: unknown[] }; coverage?: unknown;
  artifact?: { manifestSha256: string; managedFiles: number; managedBytes: number; managedBytesBySuffix: Record<string, number>; version: { bundleId: string } };
};

// Verifier cases that take from seconds to most of a minute each wait for --full too.
const SLOW = { skip: FULL ? false : 'full only: a slow verifier case' };
/** A projects home a site leaves for, so its bundle lists no projects itself. */
const HOME = { main: 'https://home.example/#projects' };
restoreAfterEach();

test('the Builder runtime does not import legacy authoring recovery', () => {
  const closure = packager.runtimeClosure(ROOT, false, THREE_SERVED);
  assert.ok(!['core/authored-read.js', 'core/authored-stats.js'].some(name => (closure.files as string[]).includes(name)));
});

test('a shipped sequence is the playback projection: no step carries its authoring note', () => {
  const step = { key: 's1', title: 'Seat the bearing', internalWorkflow: 'check the shim order first' };
  const document = { version: 1, format: 'monolith-sequence-doc-v1', dataset: 'demo', seq: { steps: [step], groups: [], stageOrder: [], stageTimelines: {} } };
  const shipped = packager.shippedSequence(document, 'demo', 'demo', null, null) as { seq: { steps: Dict[] } };
  assert.deepEqual(shipped.seq.steps, [{ key: 's1', title: 'Seat the bearing' }]);
  assert.equal(step.internalWorkflow, 'check the shim order first', 'the source document is not changed');
});

test('packaging asset owners are declared surfaces', () => {
  const surfaces = new Set(deployScope.projectSurfaces());
  for (const surface of Object.keys(deployScope.SURFACE_PROJECT_FILES)) assert.ok(surfaces.has(surface), surface);
  const flags = deployScope.deployFlagDefaults();
  for (const flag of Object.values(deployScope.surfaceDeployFlag())) assert.ok(flag in flags, flag);
});

test('shared runtime assets follow included projects and all owners', () => {
  const item = 'builder/downloads-entry.js';
  // On a site with a projects home, the project selector's modules are off unless a project turns the selector on.
  const selector = Object.fromEntries((deployScope.SURFACE_RUNTIME_FILES['builder.project-selector'] ?? []).map(name => [name, false]));
  const settings: { projectsHome: Dict; phaseSurfaces: { off: Record<string, boolean>; on: Record<string, boolean> } } = { projectsHome: HOME, phaseSurfaces: { off: { 'builder.downloads-only': false }, on: { 'builder.downloads-only': true } } };
  assert.deepEqual(deployScope.runtimeAssetState(['off'], settings), { ...selector, [item]: false });
  assert.deepEqual(deployScope.runtimeAssetState(['off', 'on'], settings), { ...selector, [item]: true });
  assert.deepEqual(deployScope.runtimeAssetState(['new-project'], settings), { ...selector, [item]: false });
  assert.deepEqual(deployScope.runtimeAssetState([], settings), { ...selector, [item]: false });
  // A shared asset remains necessary when any owning surface needs it.
  deployScope.SURFACE_RUNTIME_FILES['builder.download'] = [item];
  settings.phaseSurfaces.off['builder.download'] = true;
  assert.deepEqual(deployScope.runtimeAssetState(['off'], settings), { ...selector, [item]: true });
  settings.phaseSurfaces.off['builder.download'] = false;
  assert.deepEqual(deployScope.runtimeAssetState(['off'], settings), { ...selector, [item]: false });
});

test('the project selector ships while a shipped project turns it on, or the site has no projects home to leave for', () => {
  const modules = ['builder/project-picker.js'];
  assert.deepEqual(deployScope.SURFACE_RUNTIME_FILES['builder.project-selector'], modules);
  assert.deepEqual(deployScope.surfaceRuntimeModules(), [...modules, 'builder/downloads-entry.js'], 'the only runtime modules a surface owns');
  const shipped = (settings: Dict): string[] => Object.entries(deployScope.runtimeAssetState(['alpha', 'beta'], settings))
    .filter(([name, on]) => on && modules.includes(name)).map(([name]) => name);
  assert.deepEqual(shipped({ projectsHome: HOME }), [], 'off by default');
  assert.deepEqual(shipped({ projectsHome: HOME, phaseSurfaces: { alpha: { 'builder.project-selector': false } } }), [], 'off when switched off');
  // A platform that is not packaged does not ship the selector either.
  assert.deepEqual(shipped({ projectsHome: HOME, phaseSurfaces: { 'fixed-base': { 'builder.project-selector': true } } }), []);
  assert.deepEqual(shipped({ projectsHome: HOME, phaseSurfaces: { alpha: { 'builder.project-selector': true } } }), modules, 'on ships every module');
  for (const settings of [{}, { projectsHome: {} }, { projectsHome: { dev: 'not an address', main: HOME.main } }, { phaseSurfaces: { alpha: { 'builder.project-selector': false } } }])
    assert.deepEqual(shipped(settings), modules, `${JSON.stringify(settings)}: a lane with no projects home lists the projects itself`);
});

test('the Builder reaches the project selector only lazily, so a bundle can leave it out', () => {
  const closure = packager.runtimeClosure(ROOT, false, THREE_SERVED) as Closure;
  for (const name of deployScope.surfaceRuntimeModules()) {
    assert.ok(closure.files.includes(name), `${name} is part of the Builder`);
    assert.ok(!closure.staticProfiles.metadata.files.includes(name), `${name} is not loaded by the page itself`);
  }
});

test('a withheld surface module may be imported lazily, never eagerly', SLOW, temporary(directory => {
  closureFixture(directory);
  fs.writeFileSync(path.join(directory, 'main.js'), 'import "./common.js"; import("./builder/gallery-entry.js"); import("./scene.js"); if (globalThis.on) import("./builder/project-picker.js");');
  assert.throws(() => packager.runtimeClosure(directory), /missing import \.\/builder\/project-picker\.js/, 'an absent module is a broken import');
  const closure = packager.runtimeClosure(directory, false, {}, ['builder/project-picker.js']) as Closure;
  assert.ok(!closure.files.includes('builder/project-picker.js'));
  fs.writeFileSync(path.join(directory, 'builder/project-picker.js'), 'export const selector = 1;');
  assert.ok((packager.runtimeClosure(directory, false, {}, ['builder/project-picker.js']) as Closure).files.includes('builder/project-picker.js'), 'a shipped one is followed');
  fs.rmSync(path.join(directory, 'builder/project-picker.js'));
  fs.writeFileSync(path.join(directory, 'common.js'), 'import "./cycle.js"; import "./builder/project-picker.js";');
  assert.throws(() => packager.runtimeClosure(directory, false, {}, ['builder/project-picker.js']), /static import of withheld surface module/);
}));

test('the runtime asset scope verifier uses the artifact settings', temporary(directory => {
  const root = path.join(directory, 'bundle');
  packager.writeJson(path.join(root, 'core/datasets.registry.json'), { datasets: { example: { seq: 'example', derivedDir: 'variants/projects/example/derived' } } });
  const settingsPath = path.join(root, 'variants/_settings/builder.json');
  packager.writeJson(settingsPath, { projectsHome: HOME, phaseSurfaces: { example: surfaceRecord({ 'builder.downloads-only': false }) } });
  const item = path.join(root, 'builder/downloads-entry.js');
  fs.mkdirSync(path.dirname(item), { recursive: true });
  const unexpected = (): never => { throw new Error('artifact verification must not read live feature settings'); };
  deployScope.scopeHooks.settingsDocument = unexpected;
  deployScope.scopeHooks.deployFlagDefaults = unexpected;
  let violations: string[] = [];
  const report = packager.verifyScope(root, violations);
  assert.deepEqual(violations, []);
  assert.deepEqual(report.runtimeAssets, { 'builder/downloads-entry.js': false, 'builder/project-picker.js': false });
  // A shipped project selector module is withheld data shipped, like the downloads-only module.
  fs.writeFileSync(path.join(root, 'builder/project-picker.js'), 'export {};');
  violations = [];
  packager.verifyScope(root, violations);
  assert.ok(violations.includes('withheld surface runtime asset shipped: builder/project-picker.js'));
  fs.unlinkSync(path.join(root, 'builder/project-picker.js'));
  fs.writeFileSync(item, 'unneeded asset');
  violations = [];
  packager.verifyScope(root, violations);
  assert.ok(violations.includes('withheld surface runtime asset shipped: builder/downloads-entry.js'));
  packager.writeJson(settingsPath, { projectsHome: HOME, phaseSurfaces: { example: surfaceRecord({ 'builder.downloads-only': true }) } });
  violations = [];
  packager.verifyScope(root, violations);
  assert.deepEqual(violations, []);
  fs.unlinkSync(item);
  violations = [];
  packager.verifyScope(root, violations);
  assert.ok(violations.includes('required surface runtime asset missing or unsafe: builder/downloads-entry.js'));
}));

test('the selector index and part covers ship only for the platforms a bundle offers', temporary(directory => {
  const source = path.join(directory, 'source'), out = path.join(directory, 'bundle');
  const before = packager.packagerConfig.ROOT;
  packager.packagerConfig.ROOT = source;
  try {
    const parts = [{ id: 'motion', label: 'Motion', note: '', fields: ['with_motion'], requires: [] }, { id: 'frame', label: 'Frame', note: '', fields: ['with_frame'], requires: [] }];
    packager.writeJson(path.join(source, packager.SELECTOR_INDEX), { format: 'monolith-bases-v1', bases: {
      'fixed-base': { label: 'Fixed base', printer: 'A', mods: [{ project: 'fixed-base', label: 'Fixed base', role: 'frame', requires: [], chapters: [] }], parts },
      'flying-base': { label: 'Flying base', printer: 'B', mods: [{ project: 'flying-base', label: 'Flying base', role: 'frame', requires: [], chapters: [] }], parts },
    } });
    for (const name of ['fixed-base-motion.jpg', 'fixed-base-frame.jpg', 'flying-base-motion.jpg']) {
      fs.mkdirSync(path.join(source, packager.SELECTOR_COVERS), { recursive: true });
      fs.writeFileSync(path.join(source, packager.SELECTOR_COVERS, name), name);
    }
    const on = { phaseSurfaces: { 'fixed-base': { 'builder.project-selector': true }, 'flying-base': { 'builder.project-selector': false }, alpha: {} } };
    // Off for every shipped project: nothing of the selector is read or written.
    assert.deepEqual(packager.copySelectorData(out, ['alpha'], on), []);
    assert.equal(fs.existsSync(path.join(out, 'variants/_printers')), false);
    // On for the fixed base only: its record and its covers ship, the flying base's do not.
    const written = packager.copySelectorData(out, ['alpha', 'fixed-base', 'flying-base'], on);
    assert.deepEqual(written, [packager.SELECTOR_INDEX, 'variants/_printers/parts/fixed-base-motion.jpg', 'variants/_printers/parts/fixed-base-frame.jpg']);
    assert.deepEqual(Object.keys((readJson(path.join(out, packager.SELECTOR_INDEX)) as { bases: Dict }).bases), ['fixed-base']);
    assert.ok(!fs.existsSync(path.join(out, 'variants/_printers/parts/flying-base-motion.jpg')));
    // A platform whose project does not ship is not offered, an offered platform needs its record, and every project
    // its record opens must ship.
    fs.rmSync(out, { recursive: true });
    const both = { phaseSurfaces: { 'fixed-base': { 'builder.project-selector': true }, 'flying-base': { 'builder.project-selector': true } } };
    assert.ok(packager.copySelectorData(out, ['fixed-base'], both).every(item => !item.includes('flying-base')));
    assert.throws(() => packager.copySelectorData(out, ['fixed-base', 'x-base'], { phaseSurfaces: { 'x-base': { 'builder.project-selector': true } } }), /has no record of it/);
    const index = readJson(path.join(source, packager.SELECTOR_INDEX)) as { bases: Record<string, { mods: Dict[] }> };
    must(index.bases['fixed-base'], 'fixed-base').mods.push({ project: 'fixed-addon' });
    packager.writeJson(path.join(source, packager.SELECTOR_INDEX), index);
    assert.throws(() => packager.copySelectorData(out, ['fixed-base'], on), /fixed-base offers fixed-addon, which this bundle does not ship/);
    fs.unlinkSync(path.join(source, packager.SELECTOR_INDEX));
    assert.throws(() => packager.copySelectorData(out, ['fixed-base'], on), /bases\.local\.json is missing/);
  } finally {
    packager.packagerConfig.ROOT = before;
  }
}));

test('the scope verifier refuses selector data for a platform the bundle does not offer', temporary(directory => {
  const root = path.join(directory, 'bundle');
  const row = (id: string) => ({ seq: id, derivedDir: `variants/projects/${id}/derived` });
  packager.writeJson(path.join(root, 'core/datasets.registry.json'), { datasets: { alpha: row('alpha'), 'fixed-base': row('fixed-base') } });
  const settingsPath = path.join(root, 'variants/_settings/builder.json');
  const settings = (selector: boolean) => ({ phaseSurfaces: { alpha: surfaceRecord({}), 'fixed-base': surfaceRecord({ 'builder.project-selector': selector }) } });
  const index = path.join(root, 'variants/_printers/bases.local.' + 'a'.repeat(64) + '.json');
  const cover = path.join(root, 'variants/_printers/parts/fixed-base-frame.jpg');
  packager.writeJson(index, { format: 'monolith-bases-v1', bases: { 'fixed-base': {} } });
  fs.mkdirSync(path.dirname(cover), { recursive: true });
  fs.writeFileSync(cover, 'jpg');
  const check = (): { violations: string[]; report: Dict } => { const violations: string[] = []; const report = packager.verifyScope(root, violations); return { violations: violations.filter(item => item.includes('_printers')), report }; };
  // A packaged bundle seals the covers with its runtime: the rule reads them there as well.
  const sealed = path.join(root, '_runtime', 'c'.repeat(64), 'variants/_printers/parts/fixed-base-motion.jpg');
  fs.mkdirSync(path.dirname(sealed), { recursive: true });
  fs.writeFileSync(sealed, 'jpg');
  packager.writeJson(settingsPath, settings(true));
  assert.deepEqual(check().violations, []);
  assert.deepEqual(check().report.selectorPlatforms, ['fixed-base']);
  // The Live settings: the selector is off, so its data is withheld data shipped.
  packager.writeJson(settingsPath, settings(false));
  assert.deepEqual(check().violations.sort(), [`withheld surface data shipped: ${path.relative(root, cover)}`, `withheld surface data shipped: ${path.relative(root, index)}`,
    `withheld surface data shipped: variants/_printers/parts/fixed-base-motion.jpg (sealed in _runtime/${'c'.repeat(64)})`].sort());
  fs.rmSync(path.join(root, '_runtime'), { recursive: true });
  // On, but the index names a platform the bundle does not offer, a cover of another platform, and a stray file.
  packager.writeJson(settingsPath, settings(true));
  packager.writeJson(index, { format: 'monolith-bases-v1', bases: { 'fixed-base': {}, 'flying-base': {} } });
  fs.writeFileSync(path.join(root, 'variants/_printers/parts/flying-base-frame.jpg'), 'jpg');
  fs.writeFileSync(path.join(root, 'variants/_printers/printers.json'), '{}');
  assert.deepEqual(check().violations.sort(), [
    `selector index names platforms this bundle does not offer (flying-base): ${path.relative(root, index)}`,
    'unexpected selector data shipped: variants/_printers/printers.json',
    'withheld surface data shipped: variants/_printers/parts/flying-base-frame.jpg',
  ].sort());
}));

test('the verifier rejects shared UI asset drift', SLOW, temporary(directory => {
  const out = path.join(directory, 'bundle');
  fs.mkdirSync(out);
  packager.copySharedUiAssets(out);
  let violations: string[] = [];
  const report = packager.verifySharedUiAssets(out, violations);
  assert.deepEqual(violations, []);
  assert.equal(report.count, 3);
  for (const [destination, source] of Object.entries(packager.SHARED_UI_ASSETS)) assert.deepEqual(fs.readFileSync(asset(path.join(out, destination))), packager.withoutSourceMapLink(fs.readFileSync(source)));
  fs.appendFileSync(path.join(out, 'assets', 'monolith-ui-primitives.js'), '\n// drift\n');
  violations = [];
  packager.verifySharedUiAssets(out, violations);
  assert.ok(violations.some(item => item.includes('shared UI asset differs from source')));
}));

test('the Builder licence and NOTICE ship at the root beside a sealed runtime, and verification refuses a missing or changed one', temporary(async directory => {
  const root = path.join(directory, 'bundle');
  fs.mkdirSync(root);
  for (const name of ['builder.html', 'index.html']) fs.writeFileSync(path.join(root, name), '<!doctype html><html><head></head><body></body></html>\n');
  packager.copyNotices(root);
  packager.copy(path.join(ROOT, packager.GEOMETRY_LICENSE_NOTICE), root);
  const runtime = runtimeAssets.seal(root);
  assert.deepEqual(Object.keys(runtime.files), [packager.GEOMETRY_LICENSE_NOTICE], 'the licence and NOTICE stay at the root, outside the content-addressed runtime');
  assert.match(fs.readFileSync(path.join(root, 'LICENSE.txt'), 'utf8'), /^MIT License\n\nCopyright \(c\) .+\n\nPermission is hereby granted[\s\S]+included in all\ncopies or substantial portions of the Software\./);
  const privacy: string[] = [];
  packager.verifyTextPrivacy(root, privacy);
  assert.deepEqual(privacy, [], 'the shipped notices pass the bundle text policy');
  const noticeViolations = (): Promise<string[]> => runtimeAssets.withLogicalView(root, view => {
    const found: string[] = [];
    packager.verifyNotices(view, found);
    return found;
  });
  assert.deepEqual(await noticeViolations(), []);
  fs.rmSync(path.join(root, 'LICENSE.txt'));
  fs.appendFileSync(path.join(root, 'NOTICE.txt'), 'changed\n');
  assert.deepEqual(await noticeViolations(), ['notice missing: LICENSE.txt', 'notice differs from source: NOTICE.txt']);
}));

test('the output cannot contain the source', () => {
  for (const unsafe of [path.dirname(ROOT), path.join(ROOT, 'dist')]) {
    assert.throws(() => packager.ensureSafeOutDir(unsafe), (error: unknown) => error instanceof Error && error.name === 'OperationError', unsafe);
  }
});

test('a shared surface file ships when either owner is on', () => {
  const state: Record<string, boolean> = {};
  for (const surface of deployScope.projectSurfaces()) state[surface] = false;
  assert.ok(deployScope.withheldSurfaceProjectFiles(state).includes('sizing.json'));
  for (const owner of ['builder.configure-sizing', 'builder.step-download']) {
    const on = { ...state, [owner]: true };
    assert.ok(deployScope.surfaceProjectFiles(on).includes('sizing.json'));
    assert.ok(!deployScope.withheldSurfaceProjectFiles(on).includes('sizing.json'));
  }
});

// ---------------------------------------------------------------- publication

function entries(directory: string): string[] {
  return fs.readdirSync(directory).sort();
}

async function verifiedCandidate(candidate: string): Promise<Dict> {
  fs.mkdirSync(candidate);
  fs.writeFileSync(path.join(candidate, 'builder.html'), 'new verified bundle');
  return { ok: true, violations: [] };
}

test('a build failure preserves the previous output', temporary(async directory => {
  const out = path.join(directory, 'bundle');
  fs.mkdirSync(out);
  fs.writeFileSync(path.join(out, 'previous.txt'), 'verified previous');
  packager.packagerHooks.buildBundle = async candidate => {
    fs.mkdirSync(candidate);
    fs.writeFileSync(path.join(candidate, 'partial.txt'), 'incomplete');
    assert.equal(fs.readFileSync(path.join(out, 'previous.txt'), 'utf8'), 'verified previous');
    throw new Error('injected build failure');
  };
  await assert.rejects(packager.packageBundle(out), /injected build/);
  assert.equal(fs.readFileSync(path.join(out, 'previous.txt'), 'utf8'), 'verified previous');
  assert.deepEqual(entries(directory), ['bundle']);
}));

test('a verification failure never replaces the output', temporary(async directory => {
  const out = path.join(directory, 'bundle');
  packager.packagerHooks.buildBundle = async candidate => {
    fs.mkdirSync(candidate);
    fs.writeFileSync(path.join(candidate, 'builder.html'), 'invalid');
    return { ok: false, violations: ['invalid bundle'] };
  };
  assert.ok(!(await packager.packageBundle(out)).ok);
  assert.ok(!fs.existsSync(out));
  fs.mkdirSync(out);
  fs.writeFileSync(path.join(out, 'previous.txt'), 'previous');
  assert.deepEqual((await packager.packageBundle(out)).violations, ['invalid bundle']);
  assert.equal(fs.readFileSync(path.join(out, 'previous.txt'), 'utf8'), 'previous');
  assert.deepEqual(entries(directory), ['bundle']);
}));

test('success replaces the output only after verification', temporary(async directory => {
  const out = path.join(directory, 'bundle');
  fs.mkdirSync(out);
  fs.writeFileSync(path.join(out, 'old.txt'), 'old');
  packager.packagerHooks.buildBundle = async candidate => {
    assert.equal(fs.readFileSync(path.join(out, 'old.txt'), 'utf8'), 'old');
    const result = await verifiedCandidate(candidate);
    assert.ok(!fs.existsSync(path.join(out, 'builder.html')));
    return result;
  };
  assert.ok((await packager.packageBundle(out)).ok);
  assert.equal(fs.readFileSync(path.join(out, 'builder.html'), 'utf8'), 'new verified bundle');
  assert.ok(!fs.existsSync(path.join(out, 'old.txt')));
  assert.deepEqual(entries(directory), ['bundle']);
}));

test('a rename failure restores the previous output', temporary(async directory => {
  const out = path.join(directory, 'bundle');
  fs.mkdirSync(out);
  fs.writeFileSync(path.join(out, 'old.txt'), 'old');
  packager.packagerHooks.buildBundle = verifiedCandidate;
  packager.packagerHooks.replace = (source, destination) => {
    if (path.basename(source) === 'candidate') throw new Error('injected rename failure');
    fs.renameSync(source, destination);
  };
  await assert.rejects(packager.packageBundle(out), /injected rename/);
  assert.equal(fs.readFileSync(path.join(out, 'old.txt'), 'utf8'), 'old');
  assert.deepEqual(entries(directory), ['bundle']);
}));

test('a failed recovery retains the previous bytes', temporary(async directory => {
  const out = path.join(directory, 'bundle');
  fs.mkdirSync(out);
  fs.writeFileSync(path.join(out, 'old.txt'), 'old');
  packager.packagerHooks.buildBundle = verifiedCandidate;
  packager.packagerHooks.replace = (source, destination) => {
    if (samePath(resolvePath(destination), resolvePath(out))) throw new Error('injected destination refusal');
    fs.renameSync(source, destination);
  };
  let message = '';
  await assert.rejects(packager.packageBundle(out), (error: unknown) => {
    message = error instanceof Error ? error.message : String(error);
    return /previous bundle retained at/.test(message);
  });
  const previous = entries(directory).filter(name => name.startsWith('.bundle.build-')).map(name => path.join(directory, name, 'previous')).filter(item => fs.existsSync(item));
  assert.equal(previous.length, 1);
  assert.ok(message.includes(path.basename(path.dirname(at(previous, 0)))));
  assert.equal(fs.readFileSync(path.join(at(previous, 0), 'old.txt'), 'utf8'), 'old');
  assert.ok(!fs.existsSync(out));
}));

test('changes to every output record are refused', temporary(async directory => {
  const out = path.join(directory, 'bundle');
  fs.mkdirSync(out);
  for (const name of ['bundle-manifest.json', 'deploy-report.json', 'ordinary.txt']) {
    fs.writeFileSync(path.join(out, name), 'before');
    packager.packagerHooks.buildBundle = async candidate => {
      const result = await verifiedCandidate(candidate);
      fs.writeFileSync(path.join(out, name), 'newer writer');
      return result;
    };
    await assert.rejects(packager.packageBundle(out), /output changed while packaging/);
    assert.equal(fs.readFileSync(path.join(out, name), 'utf8'), 'newer writer');
  }
  assert.deepEqual(entries(directory), ['bundle']);
}));

test('concurrent candidates have one winner', temporary(async directory => {
  const out = path.join(directory, 'bundle');
  fs.mkdirSync(out);
  fs.writeFileSync(path.join(out, 'old.txt'), 'old');
  let arrived = 0;
  let release: () => void = () => {};
  const bothPrepared = new Promise<void>(resolve => { release = resolve; });
  packager.packagerHooks.buildBundle = async candidate => {
    const result = await verifiedCandidate(candidate);
    arrived += 1;
    if (arrived === 2) release();
    await bothPrepared;
    return result;
  };
  const outcomes = await Promise.all([0, 1].map(async () => {
    try {
      return Boolean((await packager.packageBundle(out)).ok);
    } catch (error) {
      assert.ok(String((error as Error).message).includes('output changed while packaging'));
      return false;
    }
  }));
  assert.deepEqual(outcomes.sort(), [false, true]);
  assert.equal(fs.readFileSync(path.join(out, 'builder.html'), 'utf8'), 'new verified bundle');
  assert.deepEqual(entries(directory), ['bundle']);
}));

test('an output link is refused', temporary(async directory => {
  const target = path.join(directory, 'protected');
  fs.mkdirSync(target);
  fs.writeFileSync(path.join(target, 'keep.txt'), 'keep');
  const link = path.join(directory, 'bundle');
  fs.symlinkSync(target, link, 'junction');
  try {
    packager.packagerHooks.buildBundle = verifiedCandidate;
    await assert.rejects(packager.packageBundle(link), /must not be a link/);
    assert.equal(fs.readFileSync(path.join(target, 'keep.txt'), 'utf8'), 'keep');
  } finally {
    fs.unlinkSync(link);
  }
}));

test('separate processes keep one complete winner', temporary(async directory => {
  const out = path.join(directory, 'bundle');
  fs.mkdirSync(out);
  fs.writeFileSync(path.join(out, 'old.txt'), 'old');
  const signals = path.join(directory, 'signals');
  fs.mkdirSync(signals);
  const script = path.join(directory, 'race.ts');
  fs.writeFileSync(script, `
import fs from 'node:fs';
import path from 'node:path';
import * as packager from ${JSON.stringify(pathToFileURL(path.join(ROOT, 'pipeline', 'package_builder_deploy.ts')).href)};
const [out, signals, label] = process.argv.slice(2) as [string, string, string];
packager.packagerHooks.buildBundle = async (candidate: string) => {
  fs.mkdirSync(candidate);
  fs.writeFileSync(path.join(candidate, 'builder.html'), label);
  fs.writeFileSync(path.join(signals, 'ready-' + label), '');
  const deadline = Date.now() + 15000;
  while (fs.readdirSync(signals).filter(name => name.startsWith('ready-')).length !== 2) {
    if (Date.now() > deadline) throw new Error('preparation rendezvous timed out');
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  return { ok: true };
};
let result: Record<string, unknown>;
try {
  result = await packager.packageBundle(out);
} catch (error) {
  if (!String((error as Error).message).includes('output changed while packaging')) throw error;
  result = { ok: false, stale: true };
}
fs.writeFileSync(path.join(signals, 'result-' + label), JSON.stringify(result));
`);
  const run = (label: string): Promise<{ code: number | null; stderr: string }> => new Promise(resolve => {
    const child = spawn(process.execPath, ['--no-warnings', script, out, signals, label], { stdio: ['ignore', 'ignore', 'pipe'], timeout: 60000 });
    let stderr = '';
    child.stderr.on('data', chunk => { stderr += String(chunk); });
    child.on('close', code => { resolve({ code, stderr }); });
  });
  const jobs = await Promise.all(['one', 'two'].map(run));
  for (const job of jobs) assert.equal(job.code, 0, job.stderr);
  const outcomes = Object.fromEntries(['one', 'two'].map(label => [label, readJson(path.join(signals, 'result-' + label))]));
  assert.deepEqual(Object.values(outcomes).map(row => Boolean(row.ok)).sort(), [false, true]);
  const winner = must(Object.keys(outcomes).find(label => must(outcomes[label], 'the outcome of ' + label).ok), 'the winning process');
  assert.equal(fs.readFileSync(path.join(out, 'builder.html'), 'utf8'), winner);
  assert.ok(!fs.existsSync(path.join(out, 'old.txt')));
  assert.deepEqual(entries(directory).filter(name => name.startsWith('.bundle.build-')), []);
}));

test('publication protects the checkout and a newly created output', temporary(async directory => {
  const out = path.join(directory, 'bundle');
  packager.packagerHooks.buildBundle = async candidate => {
    const result = await verifiedCandidate(candidate);
    fs.mkdirSync(out);
    fs.writeFileSync(path.join(out, 'newer.txt'), 'other writer');
    return result;
  };
  await assert.rejects(packager.packageBundle(out), /output changed while packaging/);
  assert.equal(fs.readFileSync(path.join(out, 'newer.txt'), 'utf8'), 'other writer');
  fs.writeFileSync(path.join(out, '.git'), 'gitdir: preserved-worktree');
  packager.packagerHooks.buildBundle = verifiedCandidate;
  await assert.rejects(packager.packageBundle(out), /must not contain a Git checkout/);
  assert.equal(fs.readFileSync(path.join(out, '.git'), 'utf8'), 'gitdir: preserved-worktree');
  assert.deepEqual(entries(directory), ['bundle']);
}));

// ---------------------------------------------------------------- addressed geometry and data

test('geometry addresses reuse only identical bytes and never duplicate', temporary(directory => {
  const urls: string[] = [];
  for (const [label, mesh] of [['one', 'mesh one'], ['unrelated-release', 'mesh one'], ['geometry-update', 'mesh two']] as const) {
    const root = path.join(directory, label);
    const lib = 'variants/projects/sample/shared.glb';
    const source = path.join(root, lib);
    fs.mkdirSync(path.dirname(source), { recursive: true });
    fs.writeFileSync(source, mesh);
    // Two rows referencing one library still ship one file.
    const current = { datasets: { sample: { lib }, alias: { lib } } } as unknown as dsreg.Registry;
    const renamed = packager.addressGeometry(root, current);
    assert.ok(renamed.size === 1 && !fs.existsSync(source));
    const url = datasetRow(current, 'sample').lib;
    assert.equal(datasetRow(current, 'alias').lib, url);
    assert.equal(fs.readFileSync(path.join(root, url), 'utf8'), mesh);
    assert.equal(rglobSuffix(root, '.glb').length, 1);
    const issues: string[] = [];
    assert.deepEqual(packager.verifyGeometryCache(root, issues).libraries, [url]);
    assert.deepEqual(issues, []);
    urls.push(url);
  }
  assert.ok(urls[0] === urls[1] && urls[1] !== urls[2]);
}));

test('the geometry cache verifier refuses wrong bytes or broad cache rules', temporary(directory => {
  const root = path.join(directory, 'bundle');
  const source = path.join(root, 'variants/projects/sample/shared.glb');
  fs.mkdirSync(path.dirname(source), { recursive: true });
  fs.writeFileSync(source, 'mesh');
  const registry = { datasets: { sample: { lib: 'variants/projects/sample/shared.glb' } } } as unknown as dsreg.Registry;
  packager.addressGeometry(root, registry);
  const library = path.join(root, datasetRow(registry, 'sample').lib);
  const original = fs.readFileSync(library);
  fs.writeFileSync(library, 'different mesh');
  let issues: string[] = [];
  packager.verifyGeometryCache(root, issues);
  assert.ok(issues.some(issue => issue.includes('content address mismatch')));
  fs.writeFileSync(library, original);
  fs.writeFileSync(path.join(root, '_headers'), '/*\n  Cache-Control: public, max-age=31536000, immutable\n');
  issues = [];
  packager.verifyGeometryCache(root, issues);
  assert.ok(issues.some(issue => issue.includes('cache rules differ')));
}));

test('a mesh library past the host limit ships as addressed chunks that join back byte for byte', temporary(directory => {
  const root = path.join(directory, 'bundle');
  const source = path.join(root, 'variants/projects/sample/shared.glb');
  fs.mkdirSync(path.dirname(source), { recursive: true });
  const bytes = crypto.randomBytes(packager.GEOMETRY_CHUNK_BYTES + 1000);
  fs.writeFileSync(source, bytes);
  const registry = { datasets: { sample: { lib: 'variants/projects/sample/shared.glb' } } } as unknown as dsreg.Registry;
  packager.addressGeometry(root, registry);
  const row = datasetRow(registry, 'sample') as unknown as Record<string, unknown>;
  const files = packager.libraryFiles(row);
  assert.equal(files.length, 2, 'two chunks');
  assert.ok(!fs.existsSync(source), 'the unsplit library is not shipped');
  for (const file of files) {
    const chunk = fs.readFileSync(path.join(root, file));
    assert.ok(chunk.length <= packager.GEOMETRY_CHUNK_BYTES, file + ' is within the host limit');
    assert.equal(crypto.createHash('sha256').update(chunk).digest('hex'), /\.([a-f0-9]{64})\.glb$/.exec(file)![1], file + ' is named by its own bytes');
  }
  assert.ok(Buffer.concat(files.map(file => fs.readFileSync(path.join(root, file)))).equals(bytes), 'joined, the chunks are the library');
  assert.ok(packager.withWholeLibrary(root, row, whole => fs.readFileSync(whole).equals(bytes)), 'the verifier reads the whole library');
  const issues: string[] = [];
  packager.verifyGeometryCache(root, issues);
  assert.deepEqual(issues, []);
}));

test('a mesh library within the host limit ships whole, with no chunk list', temporary(directory => {
  const root = path.join(directory, 'bundle');
  const source = path.join(root, 'variants/projects/sample/shared.glb');
  fs.mkdirSync(path.dirname(source), { recursive: true });
  fs.writeFileSync(source, 'mesh');
  const registry = { datasets: { sample: { lib: 'variants/projects/sample/shared.glb', libParts: ['stale'] } } } as unknown as dsreg.Registry;
  packager.addressGeometry(root, registry);
  const row = datasetRow(registry, 'sample') as unknown as Record<string, unknown>;
  assert.equal(packager.libraryFiles(row).length, 1);
  assert.ok(!('libParts' in row));
}));

test('any other model past the host limit ships as addressed chunks listed by the path the Builder asks for', temporary(directory => {
  const root = path.join(directory, 'bundle');
  const base = 'variants/projects/sample/';
  const write = (relative: string, bytes: Buffer): void => {
    fs.mkdirSync(path.dirname(path.join(root, relative)), { recursive: true });
    fs.writeFileSync(path.join(root, relative), bytes);
  };
  const preview = crypto.randomBytes(2 * packager.GEOMETRY_CHUNK_BYTES + 1000);
  const hardware = Buffer.from('small model');
  write(`${base}shared.glb`, Buffer.from('mesh'));
  write(`${base}gantry-preview.glb`, preview);
  write(`${base}hardware.glb`, hardware);
  const registry = { datasets: { sample: { lib: `${base}shared.glb`, base, modelChunks: { stale: [] } } } } as unknown as dsreg.Registry;
  const renamed = packager.addressGeometry(root, registry);
  const row = datasetRow(registry, 'sample') as unknown as Record<string, unknown>;
  // The library is untouched by the models beside it: one addressed file, no chunk list.
  assert.deepEqual(packager.libraryFiles(row), [renamed.get(`${base}shared.glb`)]);
  assert.ok(!('libParts' in row));
  const chunks = must((row.modelChunks as Record<string, string[]>)[`${base}gantry-preview.glb`], 'the preview chunk list');
  assert.deepEqual(Object.keys(row.modelChunks as Dict), [`${base}gantry-preview.glb`], 'only the model past the limit is listed');
  assert.equal(chunks.length, 3);
  assert.equal(renamed.get(`${base}gantry-preview.glb`), chunks[0]);
  assert.ok(!fs.existsSync(path.join(root, base, 'gantry-preview.glb')), 'the unsplit model is not shipped');
  for (const file of chunks) {
    assert.ok(file.startsWith(`${base}gantry-preview.`), file);
    const chunk = fs.readFileSync(path.join(root, file));
    assert.ok(chunk.length <= packager.GEOMETRY_CHUNK_BYTES, file + ' is within the host limit');
    assert.equal(crypto.createHash('sha256').update(chunk).digest('hex'), at(must(/\.([a-f0-9]{64})\.glb$/.exec(file), file + ' is an addressed name'), 1), file + ' is named by its own bytes');
  }
  assert.ok(Buffer.concat(chunks.map(file => fs.readFileSync(path.join(root, file)))).equals(preview), 'joined, the chunks are the model');
  assert.ok(fs.readFileSync(path.join(root, base, 'hardware.glb')).equals(hardware), 'a model within the limit ships whole under its own name');
  assert.deepEqual(packager.geometryFiles(row), [...packager.libraryFiles(row), ...chunks]);
  const headers = fs.readFileSync(path.join(root, '_headers'), 'utf8');
  assert.ok(headers.includes('/variants/projects/:project/gantry-preview.*.glb\n'), 'the chunks are immutable like library chunks');
  assert.ok(!headers.includes('hardware'), 'an unsplit model keeps its ordinary caching');
  let issues: string[] = [];
  assert.deepEqual(packager.verifyGeometryCache(root, issues).libraries, [...packager.geometryFiles(row)].sort());
  assert.deepEqual(issues, []);
  assert.deepEqual(packager.verifyHostFileSizes(root, issues).oversized, []);
  // The verifier holds the chunks to their addresses like a library's.
  const first = path.join(root, must(chunks[0], 'the first chunk'));
  fs.writeFileSync(first, 'different bytes');
  issues = [];
  packager.verifyGeometryCache(root, issues);
  assert.ok(issues.some(issue => issue.includes('model chunk content address mismatch')), issues.join('\n'));
}));

function dataIdentityFixture(root: string): string {
  fs.mkdirSync(root);
  for (const name of ['builder.html', 'index.html']) fs.writeFileSync(path.join(root, name), '<html><head></head><body>Builder</body></html>');
  packager.writeJson(path.join(root, 'builder-version.json'), { version: '2026.09.27', commit: 'same-head' });
  packager.writeJson(path.join(root, 'variants/_sequence/sample.json'), { seq: { steps: [] } });
  packager.writeJson(path.join(root, 'variants/_look/sample.json'), { exposure: 1 });
  return root;
}

test('data identity is per document and does not duplicate payloads', temporary(directory => {
  const root = dataIdentityFixture(path.join(directory, 'bundle'));
  const before = new Map(rglobSuffix(path.join(root, 'variants'), '.json').map(item => [path.relative(root, item).split(path.sep).join('/'), fs.readFileSync(item)]));
  packager.stampDataIdentity(root);
  const original = dataAssets.validate(root);
  const release = packager.stampStaticBundle(root);
  assert.equal(original.version, 2);
  assert.equal(rglobSuffix(path.join(root, 'variants'), '.json').length, before.size);
  for (const [logical, content] of before) {
    assert.ok(!fs.existsSync(path.join(root, logical)));
    assert.deepEqual(fs.readFileSync(asset(path.join(root, logical))), content);
  }
  let issues: string[] = [];
  assert.deepEqual(packager.verifyDataIdentity(root, issues), { documents: 2, immutable: true });
  assert.deepEqual(issues, []);
  packager.stampDataIdentity(root);
  assert.equal(packager.stampStaticBundle(root), release);
  fs.writeFileSync(path.join(root, 'unrelated.css'), 'body{color:white}');
  assert.notEqual(packager.stampStaticBundle(root), release);
  assert.deepEqual(dataAssets.validate(root), original);
  fs.writeFileSync(asset(path.join(root, 'variants/_look/sample.json')), '{"exposure":2}');
  issues = [];
  packager.verifyDataIdentity(root, issues);
  assert.ok(issues.some(issue => issue.includes('content address mismatch')));
}));

test('the data identity verifier rejects missing, duplicate or forged maps', temporary(directory => {
  const root = dataIdentityFixture(path.join(directory, 'bundle'));
  packager.stampDataIdentity(root);
  const page = path.join(root, 'builder.html');
  const original = fs.readFileSync(page, 'latin1');
  const tag = must(new RegExp(packager.DATA_IDENTITY.source).exec(original), 'the data identity tag')[0];
  for (const invalid of [original.replace(tag, ''), original.replace(tag, tag + tag),
    original.replace('"version":2', '"version":3'),
    original.replace('"files":{', '"files":{"variants/fake.json":"bad",')]) {
    fs.writeFileSync(page, invalid, 'latin1');
    const issues: string[] = [];
    packager.verifyDataIdentity(root, issues);
    assert.ok(issues.length, invalid);
  }
  fs.writeFileSync(page, original, 'latin1');
  packager.writeJson(path.join(root, 'variants/new.json'), {});
  const issues: string[] = [];
  packager.verifyDataIdentity(root, issues);
  assert.ok(issues.some(issue => issue.includes('JSON differs')), 'unmapped files cannot evade byte identity coverage');
}));

for (const [firstSplit, withdraw] of [[true, false], [false, false], [true, true]] as const) test(withdraw
  ? 'withdrawing a chunked model drops its old runtime even when the dataset and library remain'
  : firstSplit
  ? 'a split model that fits as one file again keeps its old chunks for the retained registry that names them'
  : 'a whole model that grows into chunks keeps its prior runtime and whole geometry', temporary(async directory => {
  const base = 'variants/projects/sample/';
  const preview = `${base}gantry-preview.glb`;
  const hash = (bytes: string): string => crypto.createHash('sha256').update(bytes).digest('hex');
  const oldChunks = ['old first', 'old second'].map(bytes => ({ file: `${base}gantry-preview.${hash(bytes)}.glb`, bytes }));
  // Two sealed releases exercise both directions of the whole/chunk transition.
  const release = (name: string, split: boolean, withdraw = false): string => {
    const root = path.join(directory, name);
    const write = (relative: string, bytes: string): void => {
      fs.mkdirSync(path.dirname(path.join(root, relative)), { recursive: true });
      fs.writeFileSync(path.join(root, relative), bytes);
    };
    for (const page of ['builder.html', 'index.html']) write(page, '<html><head></head><body>Builder</body></html>');
    write('builder-version.json', JSON.stringify({ version: '2026.10.22', commit: 'same-head' }));
    const lib = `${base}shared.${hash('mesh')}.glb`;
    write(lib, 'mesh');
    if (!withdraw) {
      if (split) for (const chunk of oldChunks) write(chunk.file, chunk.bytes);
      else write(preview, 'new small model');
    }
    const row = { lib, base, ...(split && !withdraw ? { modelChunks: { [preview]: oldChunks.map(chunk => chunk.file) } } : {}) };
    write('core/datasets.registry.json', JSON.stringify({ datasets: { sample: row } }));
    write('_headers', packager.geometryCacheHeaders(packager.geometryFiles(row)));
    packager.stampDataIdentity(root);
    runtimeAssets.seal(root);
    packager.refreshAssetHeaders(root);
    packager.stampStaticBundle(root);
    packager.writeJson(path.join(root, packager.MANIFEST_NAME), { schemaVersion: 2, artifact: 'monolith-builder-bundle', datasets: ['sample'], files: packager.manifest(root) });
    return root;
  };
  const previous = release('previous', firstSplit), next = release('next', !firstSplit, withdraw);
  if (withdraw) {
    const geometry = await packager.geometryRetentionPlan(next, previous);
    const runtime = packager.runtimeRetentionPlan(next, previous);
    assert.deepEqual(geometry, [], 'withdrawn chunks are outside geometry retention scope');
    assert.deepEqual(runtime, [], 'the registry naming withdrawn chunks must not survive');
    packager.retainGeometry(next, previous, geometry);
    packager.retainRuntime(next, previous, runtime);
    for (const chunk of oldChunks) assert.ok(!fs.existsSync(path.join(next, chunk.file)));
    assert.deepEqual(runtimeAssets.retained(next), []);
    const issues: string[] = [];
    packager.verifyGeometryCache(next, issues);
    assert.deepEqual(issues, []);
    return;
  }
  const whole = firstSplit ? next : previous;
  assert.ok(must(runtimeAssets.identity(whole), 'the whole model runtime identity').files[preview], 'the whole preview ships in the runtime tree under its own name');
  const geometry = await packager.geometryRetentionPlan(next, previous);
  const retainedChunks = firstSplit ? oldChunks.map(chunk => chunk.file).sort() : [];
  assert.deepEqual(geometry.map(row => row.path).sort(), retainedChunks, 'only prior addressed chunks need geometry retention');
  const runtime = packager.runtimeRetentionPlan(next, previous);
  assert.equal(runtime.length, 1, 'the previous runtime, and the registry naming those chunks, is retained');
  packager.retainGeometry(next, previous, geometry);
  packager.retainRuntime(next, previous, runtime);
  const priorRuntime = must(runtime[0], 'the retained runtime').identity;
  const retainedRegistry = readJson(path.join(next, runtimeAssets.prefix(priorRuntime), 'core/datasets.registry.json')) as { datasets: { sample: { modelChunks?: Record<string, string[]> } } };
  if (firstSplit) {
    for (const file of must(retainedRegistry.datasets.sample.modelChunks?.[preview], 'the retained chunk list')) {
      const chunk = must(oldChunks.find(item => item.file === file), file);
      assert.equal(fs.readFileSync(path.join(next, file), 'utf8'), chunk.bytes, file + ' is still served');
    }
  } else {
    assert.equal(retainedRegistry.datasets.sample.modelChunks, undefined, 'the old registry still requests a whole model');
    assert.equal(fs.readFileSync(path.join(next, runtimeAssets.prefix(priorRuntime), preview), 'utf8'), 'new small model', 'the old page can load its exact whole geometry');
    assert.equal(Buffer.concat(oldChunks.map(chunk => fs.readFileSync(path.join(next, chunk.file)))).toString(), 'old firstold second', 'the active chunked geometry is reachable too');
    const withdrawn = release('withdrawn', false, true);
    assert.deepEqual(packager.runtimeRetentionPlan(withdrawn, previous), [], 'removing the model without a chunk replacement still withdraws its old runtime');
  }
  const issues: string[] = [];
  assert.deepEqual(packager.verifyGeometryCache(next, issues).retainedLibraries.slice().sort(), retainedChunks);
  assert.deepEqual(issues, []);
}));

test('retained geometry cannot escape scope or hide changed bytes', temporary(directory => {
  const root = dataIdentityFixture(path.join(directory, 'bundle'));
  const mesh = path.join(root, 'variants/projects/sample/shared.glb');
  fs.mkdirSync(path.dirname(mesh), { recursive: true });
  fs.writeFileSync(mesh, 'current');
  const registry = { datasets: { sample: { lib: 'variants/projects/sample/shared.glb' } } } as unknown as dsreg.Registry;
  packager.addressGeometry(root, registry);
  const active = datasetRow(registry, 'sample').lib;
  const digest = crypto.createHash('sha256').update('old').digest('hex');
  const relative = `variants/projects/sample/shared.${digest}.glb`;
  fs.writeFileSync(path.join(root, relative), 'old');
  const row = { path: relative, sha256: digest, sourceBundle: 'a'.repeat(64) };
  const receipt = path.join(root, packager.RETAINED_GEOMETRY_NAME);
  fs.writeFileSync(path.join(root, '_headers'), packager.geometryCacheHeaders([active, relative]));
  packager.writeJson(receipt, { schemaVersion: 1, libraries: [row] });
  let issues: string[] = [];
  packager.verifyGeometryCache(root, issues);
  assert.deepEqual(issues, []);
  for (const bad of [{ ...row, path: relative.replace('sample/', 'withheld/') }, { ...row, path: relative.replace('shared.', 'private.') },
    { ...row, path: '../' + relative }, { ...row, path: active }, { ...row, sha256: 'b'.repeat(64) }, { ...row, sourceBundle: 'unknown' },
    { ...row, path: null }, { ...row, extra: 'not allowed' }]) {
    packager.writeJson(receipt, { schemaVersion: 1, libraries: [bad] });
    issues = [];
    packager.verifyGeometryCache(root, issues);
    assert.ok(issues.length, JSON.stringify(bad));
  }
  packager.writeJson(receipt, { schemaVersion: 1, libraries: [row] });
  fs.writeFileSync(path.join(root, relative), 'changed');
  issues = [];
  packager.verifyGeometryCache(root, issues);
  assert.ok(issues.some(issue => issue.includes('retained mesh content address mismatch')));
  fs.writeFileSync(path.join(root, relative), 'old');
  fs.unlinkSync(receipt);
  fs.writeFileSync(path.join(root, '_headers'), packager.geometryCacheHeaders([active]));
  issues = [];
  packager.verifyGeometryCache(root, issues);
  assert.ok(issues.some(issue => issue.includes('retention receipt')), 'old geometry cannot be unaccounted residue');
}));

test('staging Git metadata never changes the artifact manifest', temporary(directory => {
  const root = dataIdentityFixture(path.join(directory, 'bundle'));
  const before = packager.manifest(root);
  fs.mkdirSync(path.join(root, '.git'));
  fs.writeFileSync(path.join(root, '.git/index'), 'private Git metadata');
  assert.deepEqual(packager.manifest(root), before);
  fs.rmSync(path.join(root, '.git'), { recursive: true });
  fs.writeFileSync(path.join(root, '.git'), 'gitdir: ../private/worktree');
  assert.deepEqual(packager.manifest(root), before);
}));

// ---------------------------------------------------------------- receipts

function receiptFixture(root: string): string {
  fs.mkdirSync(root);
  fs.writeFileSync(path.join(root, 'builder-version.json'), JSON.stringify({ version: '2026.09.28', commit: 'abc1234', bundleId: 'fixture' }));
  fs.writeFileSync(path.join(root, 'mesh.glb'), 'geometry');
  fs.writeFileSync(path.join(root, packager.MANIFEST_NAME), JSON.stringify({ files: packager.manifest(root), datasets: ['fixture'] }));
  return root;
}

test('the receipt describes physical bytes without claiming browser or STEP coverage', temporary(async directory => {
  const root = receiptFixture(path.join(directory, 'bundle'));
  const report = path.join(directory, 'receipt.json');
  const before = packager.manifest(root);
  const result = { ok: true, violations: [], gateReports: { sourceProvenance: { present: false } } };
  packager.packagerHooks.verify = async () => result;
  assert.equal(await packager.main(['--verify-only', root, '--report', report]), 0);
  const doc = readJson(report) as ReceiptDoc;
  assert.deepEqual(doc.verification, result);
  const artifact = must(doc.artifact, 'the receipt artifact');
  assert.equal(artifact.manifestSha256, crypto.createHash('sha256').update(fs.readFileSync(path.join(root, packager.MANIFEST_NAME))).digest('hex'));
  assert.equal(artifact.managedFiles, before.length);
  assert.equal(artifact.managedBytes, before.reduce((sum, row) => sum + row.size, 0));
  assert.equal(artifact.managedBytesBySuffix['.glb'], 'geometry'.length);
  assert.equal(artifact.version.bundleId, 'fixture');
  assert.deepEqual(doc.coverage, { packageVerification: 'passed', browserJourney: 'not-run', stepKernelExecution: 'not-run' });
  assert.deepEqual(packager.manifest(root), before);
}));

test('the receipt cannot modify the bundle or hide a failure', temporary(async directory => {
  const root = receiptFixture(path.join(directory, 'bundle'));
  const before = packager.manifest(root);
  // A usage error exits with status 2: main returns it here.
  assert.equal(await packager.main(['--verify-only', root, '--report', path.join(root, 'builder-version.json')]), 2);
  assert.deepEqual(packager.manifest(root), before);
  packager.packagerHooks.verify = async () => ({ ok: false, violations: ['missing runtime'] });
  const report = path.join(directory, 'failure.json');
  assert.equal(await packager.main(['--verify-only', root, '--report', report]), 1);
  const doc = readJson(report) as ReceiptDoc;
  assert.deepEqual(doc.verification.violations, ['missing runtime']);
  assert.ok(!('artifact' in doc) && !('coverage' in doc));
}));

test('the receipt refuses changed bytes and an unwritable report', temporary(async directory => {
  const root = receiptFixture(path.join(directory, 'bundle'));
  const report = path.join(directory, 'receipt.json');
  packager.packagerHooks.verify = async () => ({ ok: true, violations: [] });
  fs.writeFileSync(path.join(root, 'mesh.glb'), 'changed after verification');
  assert.equal(await packager.main(['--verify-only', root, '--report', report]), 1);
  const doc = readJson(report) as ReceiptDoc;
  assert.ok(!doc.verification.ok && !('artifact' in doc));
  assert.ok(String(doc.verification.violations[0]).includes('bundle changed'));
  packager.packagerHooks.verify = async () => ({ ok: false, violations: ['bad bundle'] });
  assert.equal(await packager.main(['--verify-only', root, '--report', directory]), 1);
}));

// ---------------------------------------------------------------- loading profiles and budgets

function closureFixture(root: string, eagerScene = false): Closure {
  const sources: Record<string, string> = {
    'builder.html': '<script type="importmap">{ "imports": { "three": "./vendor/three/three.module.js" } }</script>'
      + '<script type="module" src="./main.js"></script><script type="module">import "./inline.js";</script>',
    'main.js': 'import "./common.js"; import("./builder/gallery-entry.js"); import("./scene.js");',
    'builder/gallery-entry.js': 'export * from "../common.js";' + (eagerScene ? 'import "../scene.js";' : ''),
    'common.js': 'import "./cycle.js";', 'cycle.js': 'export * from "./common.js";',
    'inline.js': '', 'scene.js': 'import "three"; new Worker(new URL("./worker.js", import.meta.url));',
    'worker.js': 'import "./worker-dependency.js";', 'worker-dependency.js': '', 'vendor/three/three.module.js': '',
  };
  for (const [relative, source] of Object.entries(sources)) {
    const target = path.join(root, relative);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, source);
  }
  return packager.runtimeClosure(root) as Closure;
}

test('loading profiles separate static re-exports, cycles, inline and lazy dependencies', SLOW, temporary(directory => {
  const closure = closureFixture(directory);
  const metadata = closure.staticProfiles.metadata;
  assert.deepEqual(metadata, { files: ['builder/gallery-entry.js', 'common.js', 'cycle.js', 'inline.js', 'main.js'], externalImports: [] });
  assert.deepEqual(new Set(closure.files.filter(item => !metadata.files.includes(item))), new Set(['scene.js', 'vendor/three/three.module.js', 'worker.js', 'worker-dependency.js']));
  // Adding a static import exposes the renderer to the budget gate.
  const eager = closureFixture(directory, true);
  assert.ok(eager.staticProfiles.metadata.files.includes('vendor/three/three.module.js'));
  assert.ok(!eager.staticProfiles.metadata.files.includes('worker.js'));
  assert.deepEqual(eager.files, closure.files);
}));

test('loading profiles cannot hide broken lazy imports or invent entrypoints', SLOW, temporary(directory => {
  closureFixture(directory);
  fs.unlinkSync(path.join(directory, 'worker-dependency.js'));
  assert.throws(() => packager.runtimeClosure(directory), /missing import/);
  closureFixture(directory);
  fs.writeFileSync(path.join(directory, 'main.js'), 'import "./common.js";');
  assert.throws(() => packager.runtimeClosure(directory), /profile entry is not in the runtime closure/);
}));

function loadingFixture(root: string): Dict {
  const closure = closureFixture(root);
  packager.writeJson(path.join(root, 'core/datasets.registry.json'), { datasets: { fixture: { seq: 'different-sequence-key' }, second: { seq: 'second' } } });
  for (const key of ['different-sequence-key', 'second']) packager.writeJson(path.join(root, `variants/_builder_project/${key}.json`), {});
  for (const key of ['fixture', 'second']) packager.writeJson(path.join(root, `variants/_configure/${key}.json`), {});
  fs.writeFileSync(path.join(root, 'core/shell.css'), 'body{color:black}');
  return { ok: true, ...closure };
}

test('loading budgets measure each shipped project and all styles', SLOW, temporary(directory => {
  const closure = loadingFixture(directory);
  fs.writeFileSync(path.join(directory, 'core/lazy.css'), 'dialog{color:red}');
  const issues: string[] = [];
  const report = packager.verifyLoadingBudgets(directory, closure, issues);
  assert.ok(report.ok && !issues.length);
  assert.equal(report.basis, 'decoded-artifact-bytes-and-static-imports');
  const rows = report.measurements as Dict[];
  assert.equal(rows.length, 6);
  assert.equal(rows[0]?.bytes, (rows[0]?.files as string[]).reduce((sum, item) => sum + fs.statSync(path.join(directory, item)).size, 0));
  assert.deepEqual(rows[1]?.files, ['core/lazy.css', 'core/shell.css']);
  assert.deepEqual(rows[2]?.files, ['variants/_builder_project/different-sequence-key.json']);
  assert.deepEqual(rows[3]?.files, ['variants/_configure/fixture.json']);
}));

test('loading budgets refuse an eager renderer, a missing profile and missing data', SLOW, temporary(directory => {
  const closure = loadingFixture(directory);
  const eager = { ok: true, ...closureFixture(directory, true) };
  let issues: string[] = [];
  assert.ok(!packager.verifyLoadingBudgets(directory, eager, issues).ok);
  assert.ok(issues.some(issue => issue.includes('metadata entry imports scene/guide runtime: vendor/three/three.module.js')));
  for (const broken of [{ ok: false }, { ok: true, staticProfiles: {} }]) {
    issues = [];
    assert.ok(!packager.verifyLoadingBudgets(directory, broken, issues).ok);
    assert.ok(issues.some(issue => issue.includes('loading budgets unavailable')), issues.join('\n'));
  }
  fs.unlinkSync(path.join(directory, 'variants/_configure/second.json'));
  issues = [];
  assert.ok(!packager.verifyLoadingBudgets(directory, closure, issues).ok);
  assert.ok(issues.some(issue => issue.includes('second.json')), issues.join('\n'));
}));

test('loading budgets fail one byte over each limit', SLOW, temporary(directory => {
  const closure = loadingFixture(directory);
  const targets: Record<string, string> = {
    metadataModules: 'common.js', stylesheets: 'core/shell.css',
    projectMetadata: 'variants/_builder_project/different-sequence-key.json', configureScene: 'variants/_configure/fixture.json',
  };
  for (const [name, relative] of Object.entries(targets)) {
    const target = path.join(directory, relative);
    const before = fs.readFileSync(target);
    const initial = packager.verifyLoadingBudgets(directory, closure, []);
    const row = must((initial.measurements as Dict[]).find(item => item.budget === name), 'the ' + name + ' measurement');
    const atLimit = must(packager.LOADING_BUDGETS[name], 'the ' + name + ' budget') - (row.bytes as number) + before.length;
    fs.writeFileSync(target, ' '.repeat(atLimit));
    assert.ok(packager.verifyLoadingBudgets(directory, closure, []).ok, name);
    fs.writeFileSync(target, ' '.repeat(atLimit + 1));
    const issues: string[] = [];
    assert.ok(!packager.verifyLoadingBudgets(directory, closure, issues).ok, name);
    assert.ok(issues.some(issue => issue.includes(`loading budget ${name}:`)), issues.join('\n'));
    fs.writeFileSync(target, before);
  }
}));

test('loading profiles report static external dependencies', SLOW, temporary(directory => {
  loadingFixture(directory);
  const external = at(deployPolicy.ALLOWED_EXTERNAL_DYNAMIC_IMPORTS, 0);
  fs.writeFileSync(path.join(directory, 'common.js'), `import ${JSON.stringify(external)};`);
  const closure = { ok: true, ...packager.runtimeClosure(directory) };
  const issues: string[] = [];
  assert.ok(!packager.verifyLoadingBudgets(directory, closure, issues).ok);
  assert.ok(issues.some(issue => issue.includes('external static imports')));
}));

// ---------------------------------------------------------------- generated JSON bytes

test('the packager writes compact UTF-8 with one LF', temporary(directory => {
  const target = path.join(directory, 'nested', 'doc.json');
  packager.writeJson(target, { a: 1, b: [2, 3], label: 'Métrique' });
  const raw = fs.readFileSync(target);
  assert.ok(!raw.includes(0x0d), 'the packager wrote carriage returns');
  const text = raw.toString('utf8');
  assert.equal(text, '{"a":1,"b":[2,3],"label":"Métrique"}\n');
  assert.deepEqual(JSON.parse(text), { a: 1, b: [2, 3], label: 'Métrique' });
  assert.equal(raw.length, Buffer.byteLength(text, 'utf8'));
}));

// ---------------------------------------------------------------- surface record and host limit

test('a bundle whose surface record is missing or partial fails verification instead of reading as all on', temporary(directory => {
  const root = path.join(directory, 'bundle');
  packager.writeJson(path.join(root, 'core/datasets.registry.json'), { datasets: { example: { project: 'example', seq: 'example', derivedDir: 'variants/projects/example/derived' } } });
  // Data owned by Build size and STEP download. Read as all on, a silent record shipped it unchecked.
  fs.mkdirSync(path.join(root, 'variants/projects/example'), { recursive: true });
  fs.writeFileSync(path.join(root, 'variants/projects/example/sizing.json'), '{}');
  const settingsPath = path.join(root, 'variants/_settings/builder.json');
  const scan = (): string[] => {
    const violations: string[] = [];
    packager.verifyScope(root, violations);
    return violations;
  };

  let violations = scan();
  assert.ok(violations.some(item => item.startsWith('bundle settings missing or unreadable')), violations.join('\n'));
  assert.ok(violations.some(item => item.startsWith('bundle settings do not record example surfaces')), violations.join('\n'));
  assert.ok(violations.includes('withheld surface data shipped: variants/projects/example/sizing.json'), violations.join('\n'));

  // The record last night's bundle carried: only the switched-off surfaces.
  packager.writeJson(settingsPath, { phaseSurfaces: { example: { 'builder.introduction': false } } });
  violations = scan();
  const missing = deployScope.projectSurfaces().filter(surface => surface !== 'builder.introduction');
  assert.ok(violations.includes(`bundle settings do not record example surfaces: ${missing.join(', ')}`), violations.join('\n'));

  packager.writeJson(settingsPath, { phaseSurfaces: {} });
  assert.ok(scan().some(item => item.startsWith('bundle settings do not record example surfaces')));

  packager.writeJson(settingsPath, { projectsHome: HOME, phaseSurfaces: { example: surfaceRecord({ 'builder.configure-sizing': true }) } });
  assert.deepEqual(scan(), []);
  packager.writeJson(settingsPath, { projectsHome: HOME, phaseSurfaces: { example: surfaceRecord() } });
  assert.deepEqual(scan(), ['withheld surface data shipped: variants/projects/example/sizing.json']);
}));

test('a surface state that leaves a surface out is refused, never guessed', () => {
  assert.throws(() => deployScope.surfaceProjectFiles({}), /surface state does not record builder\./);
  assert.throws(() => deployScope.needsProfiles({ 'builder.configure-sizing': false }), /does not record builder\.step-download/);
  assert.deepEqual(deployScope.unrecordedSurfaces(surfaceRecord()), []);
  assert.deepEqual(deployScope.unrecordedSurfaces({}), deployScope.projectSurfaces());
});

test('any bundled file over the host limit fails verification, not only a mesh library', temporary(async directory => {
  assert.equal(packager.HOST_FILE_LIMIT_BYTES, 25 * 1024 * 1024, 'Cloudflare Pages refuses a file over 25 MiB');
  assert.ok(packager.GEOMETRY_CHUNK_BYTES < packager.HOST_FILE_LIMIT_BYTES, 'mesh chunks keep room under the host limit');
  const root = path.join(directory, 'bundle');
  fs.mkdirSync(path.join(root, 'variants/_sequence'), { recursive: true });
  // Sparse files: their length is what the host measures.
  const atLimit = path.join(root, 'variants/_sequence/at-limit.json');
  fs.closeSync(fs.openSync(atLimit, 'w'));
  fs.truncateSync(atLimit, packager.HOST_FILE_LIMIT_BYTES);
  let violations: string[] = [];
  assert.equal(packager.verifyHostFileSizes(root, violations).largestBytes, packager.HOST_FILE_LIMIT_BYTES);
  assert.deepEqual(violations, [], 'a file at the limit is served');
  const over = path.join(root, 'variants/_sequence/over-limit.json');
  fs.closeSync(fs.openSync(over, 'w'));
  fs.truncateSync(over, packager.HOST_FILE_LIMIT_BYTES + 1);
  violations = [];
  const report = packager.verifyHostFileSizes(root, violations);
  assert.deepEqual(report.oversized, ['variants/_sequence/over-limit.json']);
  assert.deepEqual(violations, [`file exceeds the host's ${packager.HOST_FILE_LIMIT_BYTES} byte limit: variants/_sequence/over-limit.json (${packager.HOST_FILE_LIMIT_BYTES + 1} bytes)`]);
  // The bundle verifier runs the gate, so BUNDLE OK cannot be printed over it.
  const result = await packager.verifyLogicalBundle(root);
  assert.equal(result.ok, false);
  assert.ok((result.violations as string[]).includes(at(violations, 0)), JSON.stringify(result.violations));
}));

// The packager and the site builder run in a fresh checkout, before anything is compiled, so no module
// they load may import a `.js` file that only the browser build writes from a `.ts` beside it.
test('the packager and the site builder load no compiled browser module', () => {
  const pending = ['pipeline/package_builder_deploy.ts', 'scripts/site.ts'].map(file => path.join(ROOT, file));
  const seen = new Set<string>();
  const compiled: string[] = [];
  const spec = /^\s*(?:import|export)\s+(?!type\b)(?:[^'";]*?\sfrom\s+)?['"](\.{1,2}\/[^'"]+)['"]/gm;
  while (pending.length) {
    const file = must(pending.pop(), 'a module to read');
    if (seen.has(file)) continue;
    seen.add(file);
    for (const match of fs.readFileSync(file, 'utf8').matchAll(spec)) {
      const target = path.resolve(path.dirname(file), must(match[1], 'an import path'));
      if (target.endsWith('.ts')) pending.push(target);
      else if (target.endsWith('.js') && fs.existsSync(target.slice(0, -3) + '.ts')) compiled.push(`${path.relative(ROOT, file)} -> ${match[1]}`);
    }
  }
  assert.ok(seen.size > 20, `the walk reached ${seen.size} modules`);
  assert.deepEqual(compiled, []);
});

test('shared bundle lock wait falls back to polling when fs.watch throws EMFILE or emits an error', temporary(async directory => {
  const lock = path.join(directory, 'bundle.lock');
  const done = path.join(directory, 'result.json');
  fs.mkdirSync(lock);
  fs.writeFileSync(path.join(lock, 'pid'), String(process.pid));

  const emfile = Object.assign(new Error('too many open files'), { code: 'EMFILE' });
  const waitThrow = lockReleased(lock, done, () => { throw emfile; });
  fs.rmSync(lock, { recursive: true, force: true });
  await waitThrow;

  fs.mkdirSync(lock);
  fs.writeFileSync(path.join(lock, 'pid'), String(process.pid));
  const fake = new EventEmitter() as EventEmitter & { close: () => void };
  let closed = 0;
  fake.close = () => { closed += 1; };
  const waitErr = lockReleased(lock, done, () => fake as unknown as Pick<fs.FSWatcher, 'close' | 'on'>);
  fake.emit('error', emfile);
  assert.equal(closed, 1);
  fs.writeFileSync(done, '{}');
  await waitErr;
  assert.equal(closed, 1);
}));

function binaryStl(triangles = 1): Buffer {
  const bytes = Buffer.alloc(84 + triangles * 50);
  bytes.write('Fixture STL', 0, 'ascii');
  bytes.writeUInt32LE(triangles, 80);
  return bytes;
}

const ASCII_STL = Buffer.from('solid part\nfacet normal 0 0 1\nouter loop\nvertex 0 0 0\nvertex 1 0 0\nvertex 0 1 0\nendloop\nendfacet\nendsolid part\n', 'utf8');

test('copyReviewStls seals valid project STLs before manifest hashing and fails closed on scope, symlink, traversal and invalid file errors', temporary(async directory => {
  const out = path.join(directory, 'bundle');
  const root = path.join(directory, 'review-stls');
  const stls = path.join(root, 'alpha', 'STLs');
  fs.mkdirSync(stls, { recursive: true });
  const binPart = path.join(stls, 'Housing A.stl');
  const asciiPart = path.join(stls, 'Bracket_1.stl');
  fs.writeFileSync(binPart, binaryStl(2));
  fs.writeFileSync(asciiPart, ASCII_STL);

  const copied = packager.copyReviewStls(out, root, new Set(['alpha']));
  assert.deepEqual(copied, ['review-files/alpha/STLs/Bracket_1.stl', 'review-files/alpha/STLs/Housing A.stl']);
  assert.deepEqual(fs.readFileSync(path.join(out, 'review-files/alpha/STLs/Housing A.stl')), fs.readFileSync(binPart));
  assert.deepEqual(fs.readFileSync(path.join(out, 'review-files/alpha/STLs/Bracket_1.stl')), fs.readFileSync(asciiPart));

  for (const name of ['builder.html', 'index.html']) fs.writeFileSync(path.join(out, name), '<!doctype html><html><head></head><body></body></html>\n');
  packager.writeJson(path.join(out, 'builder-version.json'), { version: '2026.12.13', commit: 'abc1234' });
  const beforeSealId = packager.stampStaticBundle(out);
  const rows = packager.manifest(out);
  packager.writeJson(path.join(out, packager.MANIFEST_NAME), { schemaVersion: 2, artifact: 'monolith-builder-bundle', datasets: ['alpha'], files: rows });
  const housingRow = rows.find(row => row.path === 'review-files/alpha/STLs/Housing A.stl');
  assert.ok(housingRow, 'sealed review STL must appear in bundle-manifest.json');
  assert.equal(housingRow.size, binaryStl(2).length);
  assert.equal(housingRow.sha256, crypto.createHash('sha256').update(binaryStl(2)).digest('hex'));
  const violations: string[] = [];
  packager.verifyManifest(out, violations);
  packager.verifyStaticBundle(out, violations);
  assert.deepEqual(violations, []);
  fs.writeFileSync(path.join(out, 'review-files/alpha/STLs/Housing A.stl'), binaryStl(3));
  assert.notEqual(packager.bundleIdentity(out), beforeSealId, 'bundle identity must bind review STL bytes');

  assert.throws(() => packager.copyReviewStls(path.join(directory, 'out-empty-arg'), '', new Set(['alpha'])), /must not be empty/);
  assert.throws(() => packager.copyReviewStls(path.join(directory, 'out-missing'), path.join(directory, 'missing'), new Set(['alpha'])), /does not exist/);
  const emptyRoot = path.join(directory, 'empty-root');
  fs.mkdirSync(emptyRoot);
  assert.throws(() => packager.copyReviewStls(path.join(directory, 'out-empty'), emptyRoot, new Set(['alpha'])), /no project directories/);
  assert.throws(() => packager.copyReviewStls(path.join(directory, 'out-unshipped'), root, new Set(['beta'])), /not from a shipped project/);
  assert.throws(() => packager.copyReviewStls(path.join(directory, 'out-none'), root, new Set()), /not from a shipped project/);

  const symlinkRoot = path.join(directory, 'symlink-root');
  fs.symlinkSync(root, symlinkRoot, 'dir');
  assert.throws(() => packager.copyReviewStls(path.join(directory, 'out-symroot'), symlinkRoot, new Set(['alpha'])), /symlink refused/);

  const symlinkProjRoot = path.join(directory, 'symproj-root');
  fs.mkdirSync(symlinkProjRoot);
  fs.symlinkSync(path.join(root, 'alpha'), path.join(symlinkProjRoot, 'alpha'), 'dir');
  assert.throws(() => packager.copyReviewStls(path.join(directory, 'out-symproj'), symlinkProjRoot, new Set(['alpha'])), /symlink refused/);

  const symlinkStlsRoot = path.join(directory, 'symstls-root');
  fs.mkdirSync(path.join(symlinkStlsRoot, 'alpha'), { recursive: true });
  fs.symlinkSync(stls, path.join(symlinkStlsRoot, 'alpha', 'STLs'), 'dir');
  assert.throws(() => packager.copyReviewStls(path.join(directory, 'out-symstls'), symlinkStlsRoot, new Set(['alpha'])), /STLs directory/);

  const symlinkFileRoot = path.join(directory, 'symfile-root');
  fs.mkdirSync(path.join(symlinkFileRoot, 'alpha', 'STLs'), { recursive: true });
  fs.symlinkSync(binPart, path.join(symlinkFileRoot, 'alpha', 'STLs', 'Linked.stl'), 'file');
  assert.throws(() => packager.copyReviewStls(path.join(directory, 'out-symfile'), symlinkFileRoot, new Set(['alpha'])), /symlink refused/);

  const extraChildRoot = path.join(directory, 'extra-child-root');
  fs.mkdirSync(path.join(extraChildRoot, 'alpha', 'STLs'), { recursive: true });
  fs.writeFileSync(path.join(extraChildRoot, 'alpha', 'STLs', 'Part.stl'), binaryStl(1));
  fs.writeFileSync(path.join(extraChildRoot, 'alpha', 'note.txt'), 'unexpected');
  assert.throws(() => packager.copyReviewStls(path.join(directory, 'out-extra'), extraChildRoot, new Set(['alpha'])), /only in a project STLs directory/);

  const badNameRoot = path.join(directory, 'bad-name-root');
  fs.mkdirSync(path.join(badNameRoot, 'alpha', 'STLs'), { recursive: true });
  fs.writeFileSync(path.join(badNameRoot, 'alpha', 'STLs', 'bad..part.stl'), binaryStl(1));
  assert.throws(() => packager.copyReviewStls(path.join(directory, 'out-badname'), badNameRoot, new Set(['alpha'])), /invalid entry/);

  const badExtRoot = path.join(directory, 'bad-ext-root');
  fs.mkdirSync(path.join(badExtRoot, 'alpha', 'STLs'), { recursive: true });
  fs.writeFileSync(path.join(badExtRoot, 'alpha', 'STLs', 'part.step'), 'ISO-10303-21');
  assert.throws(() => packager.copyReviewStls(path.join(directory, 'out-badext'), badExtRoot, new Set(['alpha'])), /invalid entry/);

  const corruptRoot = path.join(directory, 'corrupt-root');
  fs.mkdirSync(path.join(corruptRoot, 'alpha', 'STLs'), { recursive: true });
  fs.writeFileSync(path.join(corruptRoot, 'alpha', 'STLs', 'corrupt.stl'), 'not actually stl bytes');
  assert.throws(() => packager.copyReviewStls(path.join(directory, 'out-corrupt'), corruptRoot, new Set(['alpha'])), /invalid STL file/);

  const nanBin = binaryStl(1);
  nanBin.writeFloatLE(Number.NaN, 84 + 12);
  const nanBinRoot = path.join(directory, 'nan-bin-root');
  fs.mkdirSync(path.join(nanBinRoot, 'alpha', 'STLs'), { recursive: true });
  fs.writeFileSync(path.join(nanBinRoot, 'alpha', 'STLs', 'nan.stl'), nanBin);
  assert.throws(() => packager.copyReviewStls(path.join(directory, 'out-nanbin'), nanBinRoot, new Set(['alpha'])), /invalid STL file/);

  const incompleteAsciiRoot = path.join(directory, 'incomplete-ascii-root');
  fs.mkdirSync(path.join(incompleteAsciiRoot, 'alpha', 'STLs'), { recursive: true });
  fs.writeFileSync(path.join(incompleteAsciiRoot, 'alpha', 'STLs', 'incomplete.stl'), 'solid part\nfacet normal\nendsolid part\n');
  assert.throws(() => packager.copyReviewStls(path.join(directory, 'out-incascii'), incompleteAsciiRoot, new Set(['alpha'])), /invalid STL file/);

  const twoVertexRoot = path.join(directory, 'two-vertex-root');
  fs.mkdirSync(path.join(twoVertexRoot, 'alpha', 'STLs'), { recursive: true });
  fs.writeFileSync(path.join(twoVertexRoot, 'alpha', 'STLs', 'two.stl'), 'solid part\nfacet normal 0 0 1\nouter loop\nvertex 0 0 0\nvertex 1 0 0\nendloop\nendfacet\nendsolid part\n');
  assert.throws(() => packager.copyReviewStls(path.join(directory, 'out-twovertex'), twoVertexRoot, new Set(['alpha'])), /invalid STL file/);

  const asciiLeakRoot = path.join(directory, 'ascii-leak-root');
  fs.mkdirSync(path.join(asciiLeakRoot, 'alpha', 'STLs'), { recursive: true });
  fs.writeFileSync(path.join(asciiLeakRoot, 'alpha', 'STLs', 'leak.stl'), 'solid /home/example/confidential.step\nfacet normal 0 0 1\nouter loop\nvertex 0 0 0\nvertex 1 0 0\nvertex 0 1 0\nendloop\nendfacet\nendsolid part\n');
  assert.throws(() => packager.copyReviewStls(path.join(directory, 'out-asciileak'), asciiLeakRoot, new Set(['alpha'])), /privacy check/);

  const binLeak = binaryStl(1);
  binLeak.write('/home/example/secret.step', 0, 'utf8');
  const binLeakRoot = path.join(directory, 'bin-leak-root');
  fs.mkdirSync(path.join(binLeakRoot, 'alpha', 'STLs'), { recursive: true });
  fs.writeFileSync(path.join(binLeakRoot, 'alpha', 'STLs', 'binleak.stl'), binLeak);
  assert.throws(() => packager.copyReviewStls(path.join(directory, 'out-binleak'), binLeakRoot, new Set(['alpha'])), /privacy check/);

  const externalStl = path.join(directory, 'external.stl');
  fs.writeFileSync(externalStl, binaryStl(1));
  const raceRoot = path.join(directory, 'race-root');
  const raceStls = path.join(raceRoot, 'alpha', 'STLs');
  fs.mkdirSync(raceStls, { recursive: true });
  const raceFile = path.join(raceStls, 'Swapped.stl');
  fs.writeFileSync(raceFile, binaryStl(1));
  const realReaddir = fs.readdirSync;
  fs.readdirSync = ((target: fs.PathLike, options?: unknown) => {
    const result = (realReaddir as (...args: unknown[]) => unknown)(target, options);
    if (String(target) === packager.ensureSafeOutDir(raceStls)) {
      fs.unlinkSync(raceFile);
      fs.symlinkSync(externalStl, raceFile, 'file');
    }
    return result;
  }) as typeof fs.readdirSync;
  try {
    const raceOut = path.join(directory, 'out-race');
    assert.throws(() => packager.copyReviewStls(raceOut, raceRoot, new Set(['alpha'])), /symlink refused/);
    assert.equal(fs.existsSync(path.join(raceOut, 'review-files/alpha/STLs/Swapped.stl')), false);
  } finally {
    fs.readdirSync = realReaddir;
  }

  const extTree = path.join(directory, 'ext-tree');
  fs.mkdirSync(path.join(extTree, 'alpha', 'STLs'), { recursive: true });
  fs.writeFileSync(path.join(extTree, 'alpha', 'STLs', 'Part.stl'), binaryStl(3));
  const swapRoot = path.join(directory, 'swap-root');
  const swapMoved = path.join(directory, 'swap-root-moved');
  fs.mkdirSync(path.join(swapRoot, 'alpha', 'STLs'), { recursive: true });
  fs.writeFileSync(path.join(swapRoot, 'alpha', 'STLs', 'Part.stl'), binaryStl(1));
  const realOpen = fs.openSync;
  let swapped = false;
  fs.openSync = ((target: fs.PathLike, flags: fs.OpenMode, mode?: fs.Mode) => {
    const fd = realOpen(target, flags, mode);
    if (!swapped && String(target) === path.resolve(swapRoot)) {
      swapped = true;
      fs.renameSync(swapRoot, swapMoved);
      fs.symlinkSync(extTree, swapRoot, 'dir');
    }
    return fd;
  }) as typeof fs.openSync;
  try {
    const swapOut = path.join(directory, 'out-swap-root');
    assert.throws(() => packager.copyReviewStls(swapOut, swapRoot, new Set(['alpha'])), /symlink refused|escapes root/);
    assert.equal(fs.existsSync(path.join(swapOut, 'review-files/alpha/STLs/Part.stl')), false);
  } finally {
    fs.openSync = realOpen;
  }

  const emptyFileRoot = path.join(directory, 'empty-file-root');
  fs.mkdirSync(path.join(emptyFileRoot, 'alpha', 'STLs'), { recursive: true });
  fs.writeFileSync(path.join(emptyFileRoot, 'alpha', 'STLs', 'empty.stl'), Buffer.alloc(0));
  assert.throws(() => packager.copyReviewStls(path.join(directory, 'out-emptyfile'), emptyFileRoot, new Set(['alpha'])), /invalid STL file/);

  assert.equal(await packager.main(['--verify-only', out, '--review-stls', root]), 2, '--review-stls is refused with --verify-only');
}));

test('verifyScope and verifyTextPrivacy enforce review-files project scope, download surface scope, STL validity and STL metadata privacy', temporary(directory => {
  const root = path.join(directory, 'bundle');
  packager.writeJson(path.join(root, 'core/datasets.registry.json'), { datasets: { alpha: { project: 'alpha', seq: 'alpha', derivedDir: 'variants/projects/alpha/derived' } } });
  const settingsPath = path.join(root, 'variants/_settings/builder.json');
  packager.writeJson(settingsPath, { projectsHome: HOME, phaseSurfaces: { alpha: surfaceRecord({ 'builder.download': true }) } });

  const scan = (): string[] => {
    const violations: string[] = [];
    packager.verifyScope(root, violations);
    return violations;
  };
  const scanPrivacy = (): string[] => {
    const violations: string[] = [];
    packager.verifyTextPrivacy(root, violations);
    return violations;
  };
  assert.deepEqual(scan(), [], 'normal bundle without review-files passes unchanged');

  const part = path.join(root, 'review-files/alpha/STLs/Part A.stl');
  fs.mkdirSync(path.dirname(part), { recursive: true });
  fs.writeFileSync(part, binaryStl(1));
  assert.deepEqual(scan(), [], 'valid STL for shipped project with downloads enabled passes');
  assert.deepEqual(scanPrivacy(), [], 'clean binary STL passes verifyTextPrivacy');

  packager.writeJson(settingsPath, { projectsHome: HOME, phaseSurfaces: { alpha: surfaceRecord({ 'builder.download': false }) } });
  assert.ok(scan().includes('withheld surface review files shipped: review-files/alpha'), 'withheld builder.download refuses review-files');

  packager.writeJson(settingsPath, { projectsHome: HOME, phaseSurfaces: { alpha: surfaceRecord({ 'builder.download': true }) } });
  const unshipped = path.join(root, 'review-files/beta/STLs/Other.stl');
  fs.mkdirSync(path.dirname(unshipped), { recursive: true });
  fs.writeFileSync(unshipped, binaryStl(1));
  assert.ok(scan().includes('withheld project review files shipped: review-files/beta'), 'unshipped project review-files refused');
  fs.rmSync(path.join(root, 'review-files/beta'), { recursive: true });

  fs.writeFileSync(part, 'corrupt');
  assert.ok(scan().includes('invalid review STL shipped: review-files/alpha/STLs/Part A.stl'), 'corrupt STL refused by verifyScope');
  const nanStl = binaryStl(1);
  nanStl.writeFloatLE(Number.NaN, 84 + 24);
  fs.writeFileSync(part, nanStl);
  assert.ok(scan().includes('invalid review STL shipped: review-files/alpha/STLs/Part A.stl'), 'NaN binary STL refused by verifyScope');
  fs.writeFileSync(part, 'solid part\nfacet normal\nendsolid part\n');
  assert.ok(scan().includes('invalid review STL shipped: review-files/alpha/STLs/Part A.stl'), 'incomplete ASCII STL refused by verifyScope');
  fs.writeFileSync(part, 'solid /home/example/confidential.step\nfacet normal 0 0 1\nouter loop\nvertex 0 0 0\nvertex 1 0 0\nvertex 0 1 0\nendloop\nendfacet\nendsolid part\n');
  assert.deepEqual(scan(), [], 'structurally valid ASCII STL passes shape check');
  assert.ok(scanPrivacy().some(v => v.includes('local-path') && v.includes('review-files/alpha/STLs/Part A.stl:1')), 'ASCII STL metadata leak caught by verifyTextPrivacy');
  const leakyBin = binaryStl(1);
  leakyBin.write('TODO internal header', 0, 'utf8');
  fs.writeFileSync(part, leakyBin);
  assert.ok(scanPrivacy().some(v => v.includes('work marker') && v.includes('review-files/alpha/STLs/Part A.stl:1')), 'binary STL header leak caught by verifyTextPrivacy');
  fs.writeFileSync(part, Buffer.from('x'.repeat(90) + '\0\n/home/example/secret.step\nTODO\nAKIA1234567890ABCDEF', 'utf8'));
  const malformedPrivacy = scanPrivacy();
  assert.ok(malformedPrivacy.some(v => v.includes('local-path')), 'malformed STL with NUL still reports local paths past byte 80');
  assert.ok(malformedPrivacy.some(v => v.includes('work marker')), 'malformed STL with NUL still reports internal text past byte 80');
  assert.ok(malformedPrivacy.some(v => v.includes('AWS access key')), 'malformed STL with NUL still reports credentials past byte 80');
  fs.writeFileSync(part, binaryStl(1));
  const extVerifyTree = path.join(directory, 'ext-verify-tree');
  fs.mkdirSync(path.join(extVerifyTree, 'alpha', 'STLs'), { recursive: true });
  fs.writeFileSync(path.join(extVerifyTree, 'alpha', 'STLs', 'Part A.stl'), binaryStl(2));
  const reviewRoot = path.join(root, 'review-files');
  const reviewMoved = path.join(directory, 'review-moved');
  const realVerifyOpen = fs.openSync;
  let verifySwapped = false;
  fs.openSync = ((target: fs.PathLike, flags: fs.OpenMode, mode?: fs.Mode) => {
    const fd = realVerifyOpen(target, flags, mode);
    if (!verifySwapped && String(target) === path.resolve(reviewRoot)) {
      verifySwapped = true;
      fs.renameSync(reviewRoot, reviewMoved);
      fs.symlinkSync(extVerifyTree, reviewRoot, 'dir');
    }
    return fd;
  }) as typeof fs.openSync;
  try {
    assert.ok(scan().some(v => v.includes('symlink forbidden: review-files')), 'review-files root swap to external symlink is caught by verifyScope');
  } finally {
    fs.openSync = realVerifyOpen;
    if (verifySwapped) {
      fs.unlinkSync(reviewRoot);
      fs.renameSync(reviewMoved, reviewRoot);
    }
  }
  fs.writeFileSync(path.join(root, 'review-files/alpha/stray.txt'), 'nope');
  assert.ok(scan().includes('invalid review files entry: review-files/alpha/stray.txt'), 'stray file under review-files refused');
}));
