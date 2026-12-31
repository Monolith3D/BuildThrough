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
import { gunzipSync, gzipSync } from 'node:zlib';
import { pathToFileURL } from 'node:url';
import { test } from 'node:test';
import * as packager from '../../pipeline/package_builder_deploy.ts';
import { smallModel } from '../small_model.ts';
import * as dsreg from '../../pipeline/dataset_registry.ts';
import * as deployPolicy from '../../pipeline/builder_deploy_policy.ts';
import * as deployScope from '../../pipeline/builder_deploy_scope.ts';
import * as dataAssets from '../../pipeline/builder_data_assets.ts';
import * as runtimeAssets from '../../pipeline/builder_runtime_assets.ts';
import { computeRuntimeClosure } from '../../pipeline/builder_runtime_closure.ts';
import { rglobSuffix } from '../../pipeline/builder_bundle_files.ts';
import { glbBytes, readGlbBytes } from '../../pipeline/quantize_glb.ts';
import { THREE_SERVED } from '../../pipeline/three_package.ts';
import { resolvePath, samePath } from '../../server/files.ts';
import { BUILDER_FILES, PROJECTS_ENV, builderFile, configureProjects } from '../../server/project_files.ts';
import { at, must } from '../../server/checked.ts';
import { writeProject } from '../project_folder.support.ts';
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
  const closure = packager.runtimeClosure(ROOT, false, THREE_SERVED) as Closure;
  assert.ok(!['core/authored-read.js', 'core/authored-stats.js'].some(name => closure.files.includes(name)));
  assert.ok(closure.files.includes('core/guide.js') && !closure.staticProfiles.metadata.files.includes('core/guide.js'), 'the front page opens without the guide reader');
});

test('packaging asset owners are declared surfaces', () => {
  const surfaces = new Set(deployScope.projectSurfaces());
  for (const surface of Object.keys(deployScope.SURFACE_PROJECT_FILES)) assert.ok(surfaces.has(surface), surface);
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
  const modules = ['builder/project-picker.js', 'builder/card-film.js', 'core/card-films.js'];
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
  fs.writeFileSync(path.join(directory, 'main.js'), 'import "./common.js"; import("./scene.js"); if (globalThis.on) import("./builder/project-picker.js");');
  assert.throws(() => packager.runtimeClosure(directory), /missing import \.\/builder\/project-picker\.js/, 'an absent module is a broken import');
  const closure = packager.runtimeClosure(directory, false, {}, ['builder/project-picker.js']) as Closure;
  assert.ok(!closure.files.includes('builder/project-picker.js'));
  fs.mkdirSync(path.join(directory, 'builder'));
  fs.writeFileSync(path.join(directory, 'builder/project-picker.js'), 'export const selector = 1;');
  assert.ok((packager.runtimeClosure(directory, false, {}, ['builder/project-picker.js']) as Closure).files.includes('builder/project-picker.js'), 'a shipped one is followed');
  fs.rmSync(path.join(directory, 'builder/project-picker.js'));
  fs.writeFileSync(path.join(directory, 'common.js'), 'import "./cycle.js"; import "./builder/project-picker.js";');
  assert.throws(() => packager.runtimeClosure(directory, false, {}, ['builder/project-picker.js']), /static import of withheld surface module/);
}));

test('the runtime asset scope verifier uses the artifact settings', temporary(directory => {
  const root = path.join(directory, 'bundle');
  packager.writeJson(path.join(root, BUILDER_FILES.siteRegistry), { datasets: { example: { derivedDir: 'variants/projects/example/derived' } } });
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
  assert.deepEqual(report.runtimeAssets, { 'builder/card-film.js': false, 'builder/downloads-entry.js': false, 'builder/project-picker.js': false, 'core/card-films.js': false });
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

test('packaging includes only pairs with both projects shipped', temporary(directory => {
  const source = path.join(directory,'pairs'), out = path.join(directory,'bundle');
  const pair = {projects:['alpha','beta'],rows:[]};
  packager.writeJson(path.join(source,'alpha+beta.json'),pair);
  packager.writeJson(path.join(source,'alpha+gamma.json'),{...pair,projects:['alpha','gamma']});
  assert.deepEqual(packager.copyPairs(out,['alpha'],undefined,source),[]);
  assert.deepEqual(packager.copyPairs(out,['alpha','beta'],undefined,source),['variants/_pairs/index.json']);
  assert.deepEqual(readJson(path.join(out,'variants/_pairs/index.json')),[pair]);
  const waits = {...pair,rows:[{with:'delta',cells:{'delta.size':{large:'out'}}},{cells:{'beta.size':{large:'out'}}}]};
  packager.writeJson(path.join(source,'alpha+beta.json'),waits);
  packager.copyPairs(out,['alpha','beta'],undefined,source);
  assert.deepEqual(readJson(path.join(out,'variants/_pairs/index.json')),[{...waits,rows:waits.rows.slice(1)}],'a rule about a project that is not shipped stays out');
  packager.copyPairs(out,['alpha','beta','delta'],undefined,source);
  assert.deepEqual(readJson(path.join(out,'variants/_pairs/index.json')),[waits]);
  packager.writeJson(path.join(source,'alpha+beta.json'),{...pair,projects:['alpha','gamma']});
  assert.throws(() => packager.copyPairs(out,['alpha','beta'],undefined,source),/Invalid project pair/);
}));

test('the bundle check refuses a pair rule about a project that is not shipped', temporary(directory => {
  const problems = (third: string) => {
    packager.writeJson(path.join(directory,BUILDER_FILES.siteRegistry),{ datasets: Object.fromEntries(['alpha','beta'].map(id => [id,{ derivedDir: `variants/projects/${id}/derived` }])) });
    packager.writeJson(path.join(directory,BUILDER_FILES.pairIndex),[{projects:['alpha','beta'],rows:[{with:third,cells:{}}]}]);
    const violations: string[] = [];
    packager.verifyScope(directory,violations);
    return violations.filter(text => text.includes('pair data'));
  };
  assert.deepEqual(problems('delta'),['Unexpected project pair data: ' + BUILDER_FILES.pairIndex]);
  assert.deepEqual(problems('alpha'),['Unreadable project pair data: ' + BUILDER_FILES.pairIndex]);
}));

test('packaging refuses a guide context build or assembly its partner no longer has', temporary(directory => {
  const source = path.join(directory,'pairs'), out = path.join(directory,'bundle'), registry = { datasets: { alpha: { project: 'alpha' }, beta: { project: 'beta' } }, projects: {} } as unknown as Parameters<typeof packager.assembliesOf>[0], paths = packager.packagerHooks.datasetPaths;
  const ship = (context: { alone?: string; assembly?: string }) => {
    packager.writeJson(path.join(source,'alpha+beta.json'),{projects:['alpha','beta'],rows:[],assemble:[{project:'beta',partner:'alpha',...context}]});
    return packager.copyPairs(out,['alpha','beta'],(project,code) => project === 'alpha' && code === 'K',source,packager.assembliesOf(registry));
  };
  packager.writeJson(path.join(directory,'alpha.json'),{ 'alpha:1': { parts: [{ occId: 'beam', path: 'base:1+track:1+beam:1' }] } });
  packager.packagerHooks.datasetPaths = ((id: string) => ({ manifest: path.join(directory,id + '.json') })) as unknown as typeof paths;
  try {
    for (const context of [{ alone: 'K' }, { assembly: 'base:1' }, { alone: 'K', assembly: 'base:1+track:1' }]) assert.deepEqual(ship(context),['variants/_pairs/index.json'],JSON.stringify(context));
    assert.throws(() => ship({ alone: 'Z' }),/alpha has no build Z/);
    for (const assembly of ['base:1+track','base:1+track:10','base:1+','track:1']) assert.throws(() => ship({ assembly }),/alpha has no assembly /,assembly);
    fs.unlinkSync(path.join(directory,'alpha.json'));
    assert.throws(() => ship({ assembly: 'base:1' }),/alpha has no assembly base:1/);
  } finally { packager.packagerHooks.datasetPaths = paths; }
}));

test('a guide context names one exact build of its partner', temporary(async directory => {
  const file = path.join(directory,'matrix.json'), registry = { datasets: { alpha: { project: 'alpha' }, bare: { project: 'bare' } }, projects: {} } as unknown as Parameters<typeof packager.buildsOf>[0];
  const paths = packager.packagerHooks.datasetPaths;
  const axis = (id: string, codes: string[], more = {}) => ({ id, label: id, values: codes.map(code => ({ code, label: code })), ...more });
  packager.writeJson(file,{ version: 1, sections: [], rows: [], axes: [axis('kind',['K','S']), axis('ends',[],{ codeFields: ['front','rear'], values: ['NF','FN'].map(code => ({ code, label: code, codeParts: [...code] })) }), axis('span',['100X100','200X200'],{ fromDimensions: ['build_x','build_y'] })],
    dimensions: ['build_x','build_y'].map(id => ({ id, label: id, min: 100, max: 200, step: 50, default: 100 })) });
  packager.packagerHooks.datasetPaths = ((id: string) => ({ matrix: id === 'alpha' ? file : path.join(directory,'absent.json') })) as unknown as typeof paths;
  try {
    const has = await packager.buildsOf(registry);
    assert.equal(has('alpha','K-N-F-100-100'),true);
    for (const code of ['K-N-F','K-N-F-50-50','K-N-F-150-150','K-N-F-100-100-extra','K-N-N-100-100','Z-N-F-100-100']) assert.equal(has('alpha',code),false,code);
    assert.equal(has('bare','K'),false);
    assert.equal(has('unknown','K'),false);
  } finally { packager.packagerHooks.datasetPaths = paths; }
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

test('with no settings file the bundle settings keep each project folder\'s own availability, withheld paths and presentation', temporary(directory => {
  const before = packager.packagerConfig.ROOT, saved = process.env[PROJECTS_ENV];
  packager.packagerConfig.ROOT = path.join(directory, 'checkout');
  try {
    const skeleton = { version: 1, _rev: 0, projectAvailability: {}, phaseSurfaces: {}, cfgCameraDir: null };
    configureProjects([]);
    assert.deepEqual(packager.builderSettings({ schemaVersion: 3, datasets: {} }), skeleton, 'without a project folder the default stays');
    const own: Dict = { projectAvailability: false, projectPresentation: { thumbnailConfig: 'S-1' } };
    const folder = path.join(directory, 'projects', 'sample-project');
    const settings = Object.fromEntries(Object.entries(own).map(([key, value]) => [key, { 'sample-project': value }]));
    writeProject(folder, 'sample-project', {}, {}, own);
    configureProjects([path.join(directory, 'projects')]);
    const registry = dsreg.loadRegistry(), bundled = packager.builderSettings(registry);
    const explicit = packager.builderSettings(registry, deployScope.scopeHooks.settingsDocument());
    for (const key of Object.keys(own)) assert.deepEqual([bundled[key], explicit[key]], [settings[key], settings[key]], key);
    assert.deepEqual([bundled['version'], bundled['cfgCameraDir']], [1, null], 'the default underneath');
  } finally {
    packager.packagerConfig.ROOT = before;
    if (saved === undefined) delete process.env[PROJECTS_ENV]; else process.env[PROJECTS_ENV] = saved;
  }
}));

test('a settings file gives way to each project folder\'s own entries, and is never rewritten', temporary(directory => {
  const before = packager.packagerConfig.ROOT, saved = process.env[PROJECTS_ENV];
  packager.packagerConfig.ROOT = path.join(directory, 'checkout');
  try {
    const folder = path.join(directory, 'projects', 'sample-project'), file = builderFile(packager.packagerConfig.ROOT, 'settings');
    writeProject(folder, 'sample-project', {}, {}, { projectAvailability: false });
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const written = JSON.stringify({ version: 1, _rev: 7, projectAvailability: { 'sample-project': true }, projectPresentation: { 'sample-project': { thumbnailConfig: 'M-2' } }, phaseSurfaces: {}, cfgCameraDir: [0, 0, 1] });
    fs.writeFileSync(file, written);
    configureProjects([path.join(directory, 'projects')]);
    const registry = dsreg.loadRegistry(), merged = packager.builderSettings(registry);
    assert.deepEqual([merged['projectAvailability'], merged['projectPresentation']], [{ 'sample-project': false }, {}], 'the folder owns its project entries');
    assert.deepEqual([merged['_rev'], merged['cfgCameraDir']], [7, [0, 0, 1]], 'the file keeps the rest');
    const given: Dict = { version: 1, projectAvailability: { 'sample-project': true } }, copy = structuredClone(given);
    assert.deepEqual(packager.builderSettings(registry, given)['projectAvailability'], { 'sample-project': true }, 'explicit settings are used as given');
    assert.deepEqual([given, fs.readFileSync(file, 'utf8')], [copy, written], 'neither the explicit settings nor the file change');
  } finally {
    packager.packagerConfig.ROOT = before;
    if (saved === undefined) delete process.env[PROJECTS_ENV]; else process.env[PROJECTS_ENV] = saved;
  }
}));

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
  for (const [label, mesh] of [['one', 'one'], ['unrelated-release', 'one'], ['geometry-update', 'two']] as const) {
    const root = path.join(directory, label);
    const lib = 'variants/projects/sample/shared.glb';
    const source = path.join(root, lib);
    fs.mkdirSync(path.dirname(source), { recursive: true });
    fs.writeFileSync(source, smallModel([mesh]));
    // Two rows referencing one library still ship one file.
    const current = { datasets: { sample: { lib }, alias: { lib } } } as unknown as dsreg.Registry;
    const renamed = packager.addressGeometry(root, current);
    assert.ok(renamed.size === 1 && !fs.existsSync(source));
    const url = datasetRow(current, 'sample').lib;
    const files = packager.libraryFiles(datasetRow(current, 'sample'));
    assert.deepEqual(packager.libraryFiles(datasetRow(current, 'alias') as unknown as Record<string, unknown>), files);
    assert.equal(files.length, 2, 'an index and one file');
    assert.equal(rglobSuffix(root, '.glb').length, 2);
    const issues: string[] = [];
    assert.deepEqual(packager.verifyGeometryCache(root, issues).libraries, [...files].sort());
    assert.deepEqual(issues, []);
    urls.push(url);
  }
  assert.ok(urls[0] === urls[1] && urls[1] !== urls[2]);
}));

test('the geometry cache verifier refuses wrong bytes or broad cache rules', temporary(directory => {
  const root = path.join(directory, 'bundle');
  const source = path.join(root, 'variants/projects/sample/shared.glb');
  fs.mkdirSync(path.dirname(source), { recursive: true });
  fs.writeFileSync(source, smallModel(['part']));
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

test('a model ships as an index and a file for each group of choices, and reads back whole', temporary(directory => {
  const root = path.join(directory, 'bundle'), base = 'variants/projects/sample/', jig = `variants/library/jig/shared.${'0'.repeat(64)}.glb`;
  const write = (relative: string, content: string | Buffer): void => {
    fs.mkdirSync(path.dirname(path.join(root, relative)), { recursive: true });
    fs.writeFileSync(path.join(root, relative), content);
  };
  const library = smallModel(['frame--0', 'motor--0', 'belt--0', 'spare--0']);
  write(`${base}shared.glb`, library);
  write(`${base}hardware.glb`, smallModel(['screw']));
  write(`${base}size_shapes.glb`, smallModel(['long', 'longer']));
  write(jig, smallModel(['jig']));
  write(`${base}manifest.json`, JSON.stringify({ all: { parts: [{ occId: 'a', comp: 'frame' }, { occId: 'b', comp: 'motor' }, { occId: 'c', componentId: 'belt' }] } }));
  write(`${base}decision_matrix.json`, JSON.stringify({ axes: [{ id: 'drive', values: [{ code: 'A' }, { code: '2' }] }], rows: [{ occurrences: ['b', 'c'], cells: { drive: { A: 'need' } } }] }));
  write('variants/projects/hollow/shared.glb', smallModel([]));
  const registry = { datasets: { sample: { lib: `${base}shared.glb`, base, manifest: `${base}manifest.json`, matrix: `${base}decision_matrix.json`, libParts: ['stale'], modelChunks: { stale: [] }, sceneLibraries: [jig] }, hollow: { lib: 'variants/projects/hollow/shared.glb' } } } as unknown as dsreg.Registry;
  const renamed = packager.addressGeometry(root, registry);
  const row = datasetRow(registry, 'sample') as unknown as Record<string, unknown>, chunks = row.modelChunks as Record<string, string[]>;
  const [index, ...files] = packager.libraryFiles(row);
  assert.equal(index, renamed.get(`${base}shared.glb`));
  assert.equal(files.length, 3, 'one file for every build, one for the drive, one for a mesh no part names');
  assert.deepEqual(Object.keys(chunks).sort(), [jig, `${base}hardware.glb`, `${base}size_shapes.glb`].sort(), 'every other model is listed by the path the Builder asks for');
  assert.equal(chunks[`${base}hardware.glb`]?.length, 1, 'a model that is drawn whole is one file');
  assert.equal(chunks[`${base}size_shapes.glb`]?.length, 3, 'a shape for one size is a file of its own');
  assert.equal(chunks[jig]?.length, 2, 'a borrowed model has an index too');
  assert.ok(chunks[jig]?.every(file => file.startsWith('variants/library/jig/shared.')));
  assert.ok(!('sceneLibraries' in row));
  const hollow = datasetRow(registry, 'hollow') as unknown as Record<string, unknown>, shipped = [row, hollow].flatMap(packager.geometryFiles).sort();
  assert.deepEqual(packager.withWholeLibrary(root, hollow, file => readGlbBytes(fs.readFileSync(file), file))[0].meshes, [], 'a model without parts opens too');
  assert.deepEqual(rglobSuffix(root, '.glb').map(file => path.relative(root, file).split(path.sep).join('/')).sort(), shipped, 'nothing else ships');
  for (const file of packager.geometryFiles(row)) assert.equal(crypto.createHash('sha256').update(fs.readFileSync(path.join(root, file))).digest('hex'), at(must(/\.([a-f0-9]{64})\.glb$/.exec(file), file + ' is an addressed name'), 1));
  const [whole] = packager.withWholeLibrary(root, row, file => readGlbBytes(fs.readFileSync(file), file)), [source] = readGlbBytes(library, 'source');
  const triangles = (document: Record<string, unknown>) => (document.meshes as { name: string; primitives: { indices: number }[] }[]).map(mesh => [mesh.name, mesh.primitives.map(({ indices }) => (document.accessors as { count: number }[])[indices]?.count)]).sort();
  assert.deepEqual(triangles(whole), triangles(source), 'the package checks see every triangle');
  const original = path.join(directory, 'original.glb');
  fs.writeFileSync(original, library);
  packager.withWholeLibrary(root, row, file => packager.checkPartAppearances(directory, original, file));
  let issues: string[] = [];
  assert.deepEqual(packager.verifyGeometryCache(root, issues).libraries, shipped);
  assert.deepEqual(issues, []);
  fs.writeFileSync(path.join(root, at(chunks[`${base}hardware.glb`] ?? [], 0)), 'different bytes');
  issues = [];
  packager.verifyGeometryCache(root, issues);
  assert.ok(issues.some(issue => issue.includes('model chunk content address mismatch')), issues.join('\n'));
}));

function dataIdentityFixture(root: string): string {
  fs.mkdirSync(root);
  for (const name of ['builder.html', 'index.html']) fs.writeFileSync(path.join(root, name), '<html><head></head><body>Builder</body></html>');
  packager.writeJson(path.join(root, 'builder-version.json'), { version: '2026.09.27', commit: 'same-head' });
  packager.writeJson(path.join(root, 'variants/_sequence/sample.json'), { pages: [] });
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
  ? 'withdrawing a chunked model drops the earlier project list that names it even when the dataset and library remain'
  : firstSplit
  ? 'a split model that fits as one file again keeps its old chunks for the retained project list that names them'
  : 'a whole model that grows into chunks keeps its prior whole geometry for the retained project list', temporary(async directory => {
  const base = 'variants/projects/sample/';
  const preview = `${base}gantry-preview.glb`;
  const registryPath = BUILDER_FILES.siteRegistry;
  const hash = (bytes: string): string => crypto.createHash('sha256').update(bytes).digest('hex');
  const oldChunks = ['old first', 'old second'].map(bytes => ({ file: `${base}gantry-preview.${hash(bytes)}.glb`, bytes }));
  const wholeFile = `${base}gantry-preview.${hash('new small model')}.glb`;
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
      else write(wholeFile, 'new small model');
    }
    const row = { lib, base, ...(withdraw ? {} : { modelChunks: { [preview]: split ? oldChunks.map(chunk => chunk.file) : [wholeFile] } }) };
    write(registryPath, JSON.stringify({ datasets: { sample: row } }));
    write('_headers', packager.geometryCacheHeaders(packager.geometryFiles(row)));
    packager.stampDataIdentity(root);
    runtimeAssets.seal(root);
    packager.refreshAssetHeaders(root);
    packager.stampStaticBundle(root);
    packager.writeJson(path.join(root, packager.MANIFEST_NAME), { schemaVersion: 2, artifact: 'monolith-builder-bundle', datasets: ['sample'], files: packager.manifest(root) });
    return root;
  };
  const previous = release('previous', firstSplit), next = release('next', !firstSplit, withdraw);
  const keptLists = (rows: { logical: string }[]) => rows.filter(row => row.logical === registryPath);
  if (withdraw) {
    const geometry = await packager.geometryRetentionPlan(next, previous);
    const data = packager.dataRetentionPlan(next, previous);
    assert.deepEqual(geometry, [], 'withdrawn chunks are outside geometry retention scope');
    assert.deepEqual(keptLists(data), [], 'the project list naming withdrawn chunks must not survive');
    packager.retainGeometry(next, previous, geometry);
    packager.retainData(next, previous, data);
    for (const chunk of oldChunks) assert.ok(!fs.existsSync(path.join(next, chunk.file)));
    const issues: string[] = [];
    packager.verifyGeometryCache(next, issues);
    assert.deepEqual(issues, []);
    return;
  }
  const geometry = await packager.geometryRetentionPlan(next, previous);
  const retainedModels = (firstSplit ? oldChunks.map(chunk => chunk.file) : [wholeFile]).sort();
  assert.deepEqual(geometry.map(row => row.path).sort(), retainedModels, 'the prior addressed model files are kept');
  const data = packager.dataRetentionPlan(next, previous);
  assert.equal(keptLists(data).length, 1, 'the previous project list, which names those files, is kept');
  packager.retainGeometry(next, previous, geometry);
  packager.retainData(next, previous, data);
  const kept = must(keptLists(data)[0], 'the kept project list') as dataAssets.RetainedData;
  const retainedRegistry = readJson(path.join(next, kept.path)) as { datasets: { sample: { modelChunks?: Record<string, string[]> } } };
  for (const file of must(retainedRegistry.datasets.sample.modelChunks?.[preview], 'the retained model list')) {
    assert.ok(fs.existsSync(path.join(next, file)), file + ' is still served for the old page');
  }
  if (!firstSplit) assert.equal(Buffer.concat(oldChunks.map(chunk => fs.readFileSync(path.join(next, chunk.file)))).toString(), 'old firstold second', 'the active chunked geometry is reachable too');
  const issues: string[] = [];
  assert.deepEqual(packager.verifyGeometryCache(next, issues).retainedLibraries.slice().sort(), retainedModels);
  assert.deepEqual(issues, []);
}));

test('retained geometry cannot escape scope or hide changed bytes', temporary(directory => {
  const root = dataIdentityFixture(path.join(directory, 'bundle'));
  const mesh = path.join(root, 'variants/projects/sample/shared.glb');
  fs.mkdirSync(path.dirname(mesh), { recursive: true });
  fs.writeFileSync(mesh, smallModel(['current']));
  const registry = { datasets: { sample: { lib: 'variants/projects/sample/shared.glb' } } } as unknown as dsreg.Registry;
  packager.addressGeometry(root, registry);
  const active = packager.libraryFiles(datasetRow(registry, 'sample'));
  const digest = crypto.createHash('sha256').update('old').digest('hex');
  const relative = `variants/projects/sample/shared.${digest}.glb`;
  fs.writeFileSync(path.join(root, relative), 'old');
  const row = { path: relative, sha256: digest, sourceBundle: 'a'.repeat(64) };
  const receipt = path.join(root, packager.RETAINED_GEOMETRY_NAME);
  fs.writeFileSync(path.join(root, '_headers'), packager.geometryCacheHeaders([...active, relative]));
  packager.writeJson(receipt, { schemaVersion: 1, libraries: [row] });
  let issues: string[] = [];
  packager.verifyGeometryCache(root, issues);
  assert.deepEqual(issues, []);
  for (const bad of [{ ...row, path: relative.replace('sample/', 'withheld/') }, { ...row, path: relative.replace('shared.', 'private.') },
    { ...row, path: '../' + relative }, { ...row, path: active[0] }, { ...row, sha256: 'b'.repeat(64) }, { ...row, sourceBundle: 'unknown' },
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
  fs.writeFileSync(path.join(root, '_headers'), packager.geometryCacheHeaders(active));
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
    'main.js': 'export * from "./common.js"; import("./scene.js");' + (eagerScene ? 'import "./scene.js";' : ''),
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
  assert.deepEqual(metadata, { files: ['common.js', 'cycle.js', 'inline.js', 'main.js'], externalImports: [] });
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
  assert.throws(() => computeRuntimeClosure({ root: directory, entries: ['common.js'], importMap: {}, staticProfiles: { metadata: ['scene.js'] } }), /profile entry is not in the runtime closure/);
}));

function loadingFixture(root: string): Dict {
  const closure = closureFixture(root);
  packager.writeJson(path.join(root, BUILDER_FILES.siteRegistry), { datasets: { fixture: { base: 'variants/projects/fixture/' }, second: { base: 'variants/projects/second/' }, plain: { base: 'variants/projects/plain/' } } });
  for (const key of ['fixture', 'second']) packager.writeJson(path.join(root, `variants/projects/${key}/part_details.json`), {});
  fs.mkdirSync(path.join(root, 'core'), { recursive: true });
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
  assert.equal(rows.length, 4);
  assert.equal(rows[0]?.bytes, (rows[0]?.files as string[]).reduce((sum, item) => sum + fs.statSync(path.join(directory, item)).size, 0));
  assert.deepEqual(rows[1]?.files, ['core/lazy.css', 'core/shell.css']);
  assert.deepEqual(rows[2]?.files, ['variants/projects/fixture/part_details.json']);
}));

test('loading budgets refuse an eager renderer and a missing profile', SLOW, temporary(directory => {
  loadingFixture(directory);
  const eager = { ok: true, ...closureFixture(directory, true) };
  let issues: string[] = [];
  assert.ok(!packager.verifyLoadingBudgets(directory, eager, issues).ok);
  assert.ok(issues.some(issue => issue.includes('metadata entry imports scene/guide runtime: vendor/three/three.module.js')));
  for (const broken of [{ ok: false }, { ok: true, staticProfiles: {} }]) {
    issues = [];
    assert.ok(!packager.verifyLoadingBudgets(directory, broken, issues).ok);
    assert.ok(issues.some(issue => issue.includes('loading budgets unavailable')), issues.join('\n'));
  }
}));

test('loading budgets fail one byte over each limit', SLOW, temporary(directory => {
  const closure = loadingFixture(directory);
  const targets: Record<string, string> = {
    metadataModules: 'common.js', stylesheets: 'core/shell.css',
    projectMetadata: 'variants/projects/fixture/part_details.json',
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
  packager.writeJson(path.join(root, BUILDER_FILES.siteRegistry), { datasets: { example: { derivedDir: 'variants/projects/example/derived' } } });
  // Data owned by STEP download. Read as all on, a silent record shipped it unchecked.
  fs.mkdirSync(path.join(root, 'variants/projects/example'), { recursive: true });
  fs.writeFileSync(path.join(root, 'variants/projects/example/step_seats.json'), '{}');
  const settingsPath = path.join(root, 'variants/_settings/builder.json');
  const scan = (): string[] => {
    const violations: string[] = [];
    packager.verifyScope(root, violations);
    return violations;
  };

  let violations = scan();
  assert.ok(violations.some(item => item.startsWith('bundle settings missing or unreadable')), violations.join('\n'));
  assert.ok(violations.some(item => item.startsWith('bundle settings do not record example surfaces')), violations.join('\n'));
  assert.ok(violations.includes('withheld surface data shipped: variants/projects/example/step_seats.json'), violations.join('\n'));

  // The record last night's bundle carried: only the switched-off surfaces.
  packager.writeJson(settingsPath, { phaseSurfaces: { example: { 'builder.introduction': false } } });
  violations = scan();
  const missing = deployScope.projectSurfaces().filter(surface => surface !== 'builder.introduction');
  assert.ok(violations.includes(`bundle settings do not record example surfaces: ${missing.join(', ')}`), violations.join('\n'));

  packager.writeJson(settingsPath, { phaseSurfaces: {} });
  assert.ok(scan().some(item => item.startsWith('bundle settings do not record example surfaces')));

  packager.writeJson(settingsPath, { projectsHome: HOME, phaseSurfaces: { example: surfaceRecord({ 'builder.step-download': true }) } });
  assert.deepEqual(scan(), []);
  packager.writeJson(settingsPath, { projectsHome: HOME, phaseSurfaces: { example: surfaceRecord() } });
  assert.deepEqual(scan(), ['withheld surface data shipped: variants/projects/example/step_seats.json']);
}));

test('a surface state that leaves a surface out is refused, never guessed', () => {
  assert.throws(() => deployScope.surfaceProjectFiles({}), /surface state does not record builder\./);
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

test('a path-enabled site cannot hide a project or a former name behind a site folder', () => {
  for (const name of ['assets', 'builder', 'home', 'core', 'variants', 'plugins', 'files', 'vendor', 'texts', '_runtime', '_gate', '_cad', '_private']) {
    assert.throws(() => packager.checkProjectPaths(['sample', name]), /conflicts with a site path/);
  }
  packager.checkProjectPaths(['sample', 'home-frame', 'assets-stand']);
});

test('packaging refuses a part that lost a source finish even when its material is still listed', temporary(directory => {
  const part = (material: number) => glbBytes({
    asset: { version: '2.0' }, meshes: [{ name: 'Motor', primitives: [{ indices: 0, material: 0 }, { indices: 1, material }] }],
    materials: [{ name: 'Steel' }, { name: 'Copper' }], accessors: [{ count: 15 }, { count: 3 }]
  }, Buffer.alloc(0));
  const source = path.join(directory, 'original.glb'), bundled = path.join(directory, 'shipped.glb');
  fs.writeFileSync(source, part(1));
  fs.writeFileSync(bundled, part(1));
  packager.checkPartAppearances(directory, source, bundled);
  fs.writeFileSync(bundled, part(0));
  assert.throws(() => packager.checkPartAppearances(directory, source, bundled), /Motor.*faces 1-1.*Copper.*Steel/);
}));

test('packaging checks the shipped mesh chunks even without derived files', temporary(root => {
  const lib = 'variants/projects/sample/shared.glb', file = path.join(root, lib), source = path.join(root, 'shared.glb');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const model = smallModel(['Nut', 'Cap']);
  fs.writeFileSync(source, model);
  fs.writeFileSync(file, model);
  const registry = { datasets: { sample: { lib } } } as unknown as dsreg.Registry;
  packager.packagerHooks.datasetPaths = () => new dsreg.DatasetPaths({ id: 'sample', root, glb: source, row: { derived: {} }, manifest: '', matrix: null, form: null, appearances: '', derivedDir: '' });
  packager.addressGeometry(root, registry);
  packager.rebuildDerivedProvenance(root, registry);
  const chunk = path.join(root, at(packager.libraryFiles(datasetRow(registry, 'sample')), 1));
  const [doc, bin] = readGlbBytes(gunzipSync(fs.readFileSync(chunk)), 'Nut');
  const meshes = doc.meshes as { primitives: { material: number }[] }[];
  at(at(meshes, 0).primitives, 0).material = 1;
  fs.writeFileSync(chunk, gzipSync(glbBytes(doc, bin)));
  assert.throws(() => packager.rebuildDerivedProvenance(root, registry), /Nut.*Steel.*Plastic/);
}));

test('verifyTextPrivacy with an explicit filter checks only the named wrapper files while verify catches retained and active leaks', temporary(async directory => {
  const makeSealed = (name: string, lazyJs: string, dataJson: string) => {
    const root = path.join(directory, name);
    fs.mkdirSync(root);
    const page = '<html><head></head><body><script type="module" src="./builder/main.js"></script></body></html>';
    for (const html of ['builder.html', 'index.html']) fs.writeFileSync(path.join(root, html), page);
    const files: Record<string, string> = {
      'builder/main.js': "export const lazy = () => import('./lazy.js');",
      'builder/lazy.js': lazyJs,
      'builder-version.json': JSON.stringify({ version: '2026.12.30', commit: 'a'.repeat(8) }),
      'variants/_registry/datasets.json': JSON.stringify({ schemaVersion: 3, datasets: {} }),
      'variants/_sequence/sample.json': dataJson,
    };
    for (const [rel, content] of Object.entries(files)) {
      const target = path.join(root, rel);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, content);
    }
    dataAssets.seal(root);
    runtimeAssets.seal(root);
    packager.refreshAssetHeaders(root);
    packager.stampStaticBundle(root);
    fs.writeFileSync(path.join(root, 'bundle-manifest.json'), JSON.stringify({ schemaVersion: 2, artifact: 'monolith-builder-bundle', datasets: [], files: packager.manifest(root) }));
    return root;
  };
  const oldLeak = makeSealed('old', "export const x = 'C:/Users/example/retained-runtime.txt';", '{"note":"C:/Users/example/retained-data.txt"}');
  const current = makeSealed('current', "export const x = 'clean';", '{"note":"clean"}');
  runtimeAssets.retain(current, oldLeak, runtimeAssets.retentionPlan(current, oldLeak, 'a'.repeat(64)));
  dataAssets.retain(current, oldLeak, dataAssets.retentionPlan(current, oldLeak, 'a'.repeat(64)));
  packager.refreshAssetHeaders(current);
  packager.stampStaticBundle(current);
  fs.writeFileSync(path.join(current, 'bundle-manifest.json'), JSON.stringify({ schemaVersion: 2, artifact: 'monolith-builder-bundle', datasets: [], files: packager.manifest(current) }));
  const activeLeak = makeSealed('active', "export const x = 'C:/Users/example/active-runtime.txt';", '{"note":"C:/Users/example/active-data.txt"}');

  const stubLogical = packager.packagerHooks.verifyLogicalBundle;
  packager.packagerHooks.verifyLogicalBundle = async view => {
    const violations: string[] = [];
    packager.verifyTextPrivacy(view, violations);
    return { ok: !violations.length, violations, gateReports: {}, file_count: 0 };
  };
  try {
    const retainedReport = await packager.verify(current);
    const retainedViolations = retainedReport.violations as string[];
    assert.ok(retainedViolations.some(v => v.includes('local-path in _runtime/') && v.includes('builder/lazy.js')), retainedViolations.join('\n'));
    assert.ok(retainedViolations.some(v => v.includes('local-path in variants/_sequence/sample.')), retainedViolations.join('\n'));

    const activeReport = await packager.verify(activeLeak);
    const activeViolations = activeReport.violations as string[];
    assert.ok(activeViolations.some(v => v.includes('local-path in builder/lazy.js')), activeViolations.join('\n'));
    assert.ok(activeViolations.some(v => v.includes('local-path in variants/_sequence/sample.json')), activeViolations.join('\n'));
    assert.equal(activeViolations.filter(v => v.includes('local-path')).length, 2, 'active files are privacy-scanned once, not repeated per wrapper');

    const leakedStamp = '{"version":"2026.12.30","commit":"aaaaaaaa","note":"C:/Users/example/sealed-stamp.txt"}';
    const resealed = makeSealed('root-version-leak', "export const x = 'clean';", '{"note":"clean"}');
    const rootStampFile = path.join(resealed, 'builder-version.json');
    const rootStamp = JSON.parse(fs.readFileSync(rootStampFile, 'utf8')) as Record<string, unknown>;
    const dupKeyStamp = `{"note":"C:/Users/example/root-dup.txt","note":"clean","version":${JSON.stringify(rootStamp.version)},"commit":${JSON.stringify(rootStamp.commit)},"bundleId":${JSON.stringify(rootStamp.bundleId)}}`;
    fs.writeFileSync(rootStampFile, dupKeyStamp);
    fs.writeFileSync(path.join(resealed, 'bundle-manifest.json'), JSON.stringify({ schemaVersion: 2, artifact: 'monolith-builder-bundle', datasets: [], files: packager.manifest(resealed) }));
    const snapshotFiles = ['builder.html', 'builder-version.json', '_headers', 'bundle-manifest.json'];
    const beforeRootSnapshot = Object.fromEntries(snapshotFiles.map(name => [name, fs.readFileSync(path.join(resealed, name), 'utf8')]));
    const rootStampReport = await packager.verify(resealed);
    for (const name of snapshotFiles) assert.equal(fs.readFileSync(path.join(resealed, name), 'utf8'), beforeRootSnapshot[name], `verify keeps root ${name} intact`);
    const rootStampViolations = rootStampReport.violations as string[];
    assert.ok(rootStampViolations.some(v => v.includes('local-path in builder-version.json')), rootStampViolations.join('\n'));

    const dataOnlyLeak = path.join(directory, 'data-only-version-leak');
    fs.mkdirSync(dataOnlyLeak);
    const page = '<html><head></head><body><script type="module" src="./builder/main.js"></script></body></html>';
    for (const html of ['builder.html', 'index.html']) fs.writeFileSync(path.join(dataOnlyLeak, html), page);
    for (const [rel, content] of Object.entries({
      'builder/main.js': "export const lazy = () => import('./lazy.js');",
      'builder/lazy.js': "export const x = 'clean';",
      'builder-version.json': JSON.stringify({ version: '2026.12.30', commit: 'a'.repeat(8) }),
      'variants/_registry/datasets.json': JSON.stringify({ schemaVersion: 3, datasets: {} }),
      'variants/_sequence/sample.json': '{"note":"clean"}',
    })) {
      const target = path.join(dataOnlyLeak, rel);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, content);
    }
    dataAssets.seal(dataOnlyLeak);
    packager.refreshAssetHeaders(dataOnlyLeak);
    const dataOnlyBid = packager.stampStaticBundle(dataOnlyLeak);
    fs.writeFileSync(path.join(dataOnlyLeak, 'builder-version.json'), `{"note":"C:/Users/example/data-only-dup.txt","note":"clean","version":"2026.12.30","commit":"aaaaaaaa","bundleId":${JSON.stringify(dataOnlyBid)}}`);
    fs.writeFileSync(path.join(dataOnlyLeak, 'bundle-manifest.json'), JSON.stringify({ schemaVersion: 2, artifact: 'monolith-builder-bundle', datasets: [], files: packager.manifest(dataOnlyLeak) }));
    const dataOnlyReport = await packager.verify(dataOnlyLeak);
    assert.ok((dataOnlyReport.violations as string[]).some(v => v.includes('local-path in builder-version.json')), (dataOnlyReport.violations as string[]).join('\n'));

    const cleanWithSealedLeak = path.join(directory, 'sealed-version-clean-root');
    fs.mkdirSync(cleanWithSealedLeak);
    for (const html of ['builder.html', 'index.html']) fs.writeFileSync(path.join(cleanWithSealedLeak, html), page);
    for (const [rel, content] of Object.entries({
      'builder/main.js': "export const lazy = () => import('./lazy.js');",
      'builder/lazy.js': "export const x = 'clean';",
      'builder-version.json': leakedStamp,
      'variants/_registry/datasets.json': JSON.stringify({ schemaVersion: 3, datasets: {} }),
      'variants/_sequence/sample.json': '{"note":"clean"}',
    })) {
      const target = path.join(cleanWithSealedLeak, rel);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, content);
    }
    dataAssets.seal(cleanWithSealedLeak);
    runtimeAssets.seal(cleanWithSealedLeak);
    fs.writeFileSync(path.join(cleanWithSealedLeak, 'builder-version.json'), JSON.stringify({ version: '2026.12.30', commit: 'a'.repeat(8) }));
    packager.refreshAssetHeaders(cleanWithSealedLeak);
    packager.stampStaticBundle(cleanWithSealedLeak);
    fs.writeFileSync(path.join(cleanWithSealedLeak, 'bundle-manifest.json'), JSON.stringify({ schemaVersion: 2, artifact: 'monolith-builder-bundle', datasets: [], files: packager.manifest(cleanWithSealedLeak) }));
    const sealedStampReport = await packager.verify(cleanWithSealedLeak);
    const sealedStampViolations = sealedStampReport.violations as string[];
    assert.ok(sealedStampViolations.some(v => v.includes('local-path in _runtime/') && v.includes('builder-version.json')), sealedStampViolations.join('\n'));
  } finally {
    packager.packagerHooks.verifyLogicalBundle = stubLogical;
  }
}));
