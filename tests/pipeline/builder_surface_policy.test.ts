import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, test } from 'node:test';
import * as scope from '../../pipeline/builder_deploy_scope.ts';
import { PROJECTS_ENV } from '../../server/project_files.ts';

const original = { ...scope.scopeHooks };
afterEach(() => {
  Object.assign(scope.scopeHooks, original);
});

test('packaging keeps strict boolean settings and flag precedence', () => {
  const flags = { guidedSetup: true, deliverables: false };
  const state = scope.surfaceState('fixture', { phaseSurfaces: { fixture: {
    'builder.guide': true, 'builder.configure': 0, 'builder.step-download': true,
    'builder.configure-sizing': 'yes', unknown: true,
  } } }, flags);
  assert.ok(state['builder.guide']);
  assert.ok(state['builder.configure'], 'invalid stored values keep the established default');
  assert.ok(!state['builder.configure-sizing']);
  assert.ok(!state['builder.step-download']);
  assert.ok(!state['builder.download']);
  assert.ok(!('unknown' in state));
});

test('policy evaluations return fresh isolated results and follow updated settings and flags', () => {
  const settings = { phaseSurfaces: { cached: { 'builder.introduction': false } } };
  const flags = { guidedSetup: false, deliverables: true };
  const first = scope.surfaceState('cached', settings, flags);
  first['builder.introduction'] = true;
  assert.ok(!scope.surfaceState('cached', settings, flags)['builder.introduction']);
  settings.phaseSurfaces.cached['builder.introduction'] = true;
  assert.ok(scope.surfaceState('cached', settings, flags)['builder.introduction']);
  flags.deliverables = false;
  assert.ok(!scope.surfaceState('cached', settings, flags)['builder.download']);
});

test('deployFlagDefaults returns fresh defaults matching the runtime policy', () => {
  const defaults = scope.deployFlagDefaults();
  assert.equal(defaults.deliverables, true);
  assert.equal(defaults.guidedSetup, false);
  defaults.deliverables = false;
  assert.equal(scope.deployFlagDefaults().deliverables, true);
  assert.ok(scope.surfaceState('direct-flags', {}, { deliverables: true })['builder.download']);
  assert.ok(!scope.surfaceState('direct-flags', {}, { deliverables: false })['builder.download']);
});

test('artifact assets ignore live flag defaults', () => {
  const settings = { phaseSurfaces: { fixture: { 'builder.downloads-only': true } } };
  assert.ok(scope.runtimeAssetState(['fixture'], settings)['builder/downloads-entry.js']);
  settings.phaseSurfaces.fixture['builder.downloads-only'] = false;
  assert.ok(!scope.runtimeAssetState(['fixture'], settings)['builder/downloads-entry.js']);
});

test('policy refuses requests without a project', () => {
  assert.throws(() => scope.surfaceState('', {}, {}), /requires a project key/);
});

test('surface helpers: project shipping, unrecorded surfaces, shared project files, dataset scoping, and scope reports', () => {
  const surfaces = scope.projectSurfaces();
  assert.ok(surfaces.includes('builder.guide') && surfaces.includes('builder.download'));
  assert.ok(Array.isArray(scope.surfaceDefaultOff()));
  assert.equal(typeof scope.surfaceDeployFlag(), 'object');
  assert.deepEqual(scope.surfaceRuntimeModules().sort(), ['builder/card-film.js', 'builder/downloads-entry.js', 'builder/project-picker.js', 'core/card-films.js']);

  // Settings parsing filters non-booleans and defaults missing projects to shipped.
  const settings = {
    projectAvailability: { alpha: true, beta: false, broken: 'yes' },
    phaseSurfaces: { alpha: { 'builder.guide': true, bad: 1 }, invalid: 'nope' },
  };
  assert.deepEqual(scope.projectAvailability(settings), { alpha: true, beta: false });
  assert.deepEqual(scope.projectAvailability({ projectAvailability: 'bad' }), {});
  assert.deepEqual(scope.phaseSurfaces(settings), { alpha: { 'builder.guide': true } });
  assert.deepEqual(scope.phaseSurfaces({ phaseSurfaces: null }), {});
  assert.equal(scope.projectShipped('alpha', settings), true);
  assert.equal(scope.projectShipped('beta', settings), false);
  assert.equal(scope.projectShipped('unlisted', settings), true);

  // unrecordedSurfaces detects missing or non-boolean entries; enabled throws on missing keys.
  const allOn: scope.SurfaceState = Object.fromEntries(surfaces.map(s => [s, true]));
  assert.deepEqual(scope.unrecordedSurfaces(allOn), []);
  const partial: scope.SurfaceState = { ...allOn };
  delete partial['builder.guide'];
  assert.deepEqual(scope.unrecordedSurfaces(partial), ['builder.guide']);
  assert.deepEqual(scope.unrecordedSurfaces({ ...allOn, 'builder.download': 'yes' as unknown as boolean }), ['builder.download']);
  assert.throws(() => scope.withheldSurfaces(partial), /surface state does not record builder\.guide/);

  // Shared project file (sizing.json) stays shipped when one owning surface is on and another is off.
  const sizingSplit: scope.SurfaceState = {
    ...allOn,
    'builder.configure-sizing': true,
    'builder.step-download': false,
    'builder.parametric-scene': false,
    'builder.introduction': false,
    'builder.primer': false,
  };
  assert.ok(scope.surfaceProjectFiles(sizingSplit).includes('sizing.json'));
  assert.ok(!scope.withheldSurfaceProjectFiles(sizingSplit).includes('sizing.json'));
  assert.ok(scope.withheldSurfaceProjectFiles(sizingSplit).includes('step_seats.json'));
  assert.ok(scope.withheldSurfaceProjectFiles(sizingSplit).includes('introduction.json'));
  assert.ok(scope.withheldSurfaceProjectFiles(sizingSplit).includes('primer.json'));
  assert.ok(scope.surfaceProjectFiles(allOn).includes('primer.json'));
  assert.equal(scope.needsProfiles(sizingSplit), true);
  assert.equal(scope.needsProfiles({ ...sizingSplit, 'builder.configure-sizing': false }), false);

  // scopeDatasetRow strips withheld registry fields and flips withheld derived flags without mutating input.
  const row = {
    project: 'alpha',
    form: 'variants/_forms/alpha.json',
    derived: { bom: true, provenance: true },
  };
  const offState: scope.SurfaceState = { ...allOn, 'builder.guide': false, 'builder.download': false };
  const scoped = scope.scopeDatasetRow(row, offState);
  assert.equal('form' in scoped, false);
  assert.deepEqual(scoped['derived'], { bom: true, provenance: false });
  assert.equal(row.form, 'variants/_forms/alpha.json');
  assert.deepEqual(row.derived, { bom: true, provenance: true });
  const keepAll = scope.scopeDatasetRow({ project: 'alpha', form: 'f.json' }, allOn);
  assert.equal(keepAll['form'], 'f.json');
  assert.equal('derived' in keepAll, false);

  // bundlePhaseSurfaces and scopeReport summarize shipped vs unshipped datasets.
  const flags = { guidedSetup: false, deliverables: false };
  const bundled = scope.bundlePhaseSurfaces(['alpha'], settings, flags);
  assert.equal(bundled['alpha']?.['builder.download'], false);
  scope.scopeHooks.deployFlagDefaults = () => flags;
  const report = scope.scopeReport({
    schemaVersion: 3,
    datasets: {
      ds_alpha: { project: 'alpha' },
      beta: {},
    },
  }, settings);
  const projects = report['projects'] as Array<{ dataset: string; project: string; shipped: boolean; withheldSurfaces: string[] }>;
  assert.equal(projects.length, 2);
  assert.equal(projects[0]?.shipped, true);
  assert.equal(projects[1]?.project, 'beta');
  assert.equal(projects[1]?.shipped, false);
  assert.deepEqual(projects[1]?.withheldSurfaces, surfaces);
});

test('settings reading tolerates a missing settings file but surfaces malformed project folders', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'builder-scope-settings-')), before = process.env[PROJECTS_ENV];
  try {
    const settings = path.join(dir, 'settings.json'), projects = path.join(dir, 'projects', 'broken');
    fs.writeFileSync(settings, JSON.stringify({ projectAvailability: {} }));
    fs.mkdirSync(projects, { recursive: true });
    fs.writeFileSync(path.join(projects, 'project.json'), JSON.stringify({ format: 'not-a-project' }));
    process.env[PROJECTS_ENV] = path.join(dir, 'projects');
    assert.deepEqual(scope.settingsDocument(path.join(dir, 'missing.json')), {}, 'an unreadable settings file reads as empty');
    assert.throws(() => scope.settingsDocument(settings), /project\.json: format must be/, 'a malformed project folder is an error, not empty settings');
  } finally {
    if (before === undefined) delete process.env[PROJECTS_ENV]; else process.env[PROJECTS_ENV] = before;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
