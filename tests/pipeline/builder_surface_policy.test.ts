// Packaging executes the runtime policy and caches only immutable inputs
// (pipeline/builder_deploy_scope.ts).
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { afterEach, test } from 'node:test';
import * as scope from '../../pipeline/builder_deploy_scope.ts';

const original = { ...scope.scopeHooks };
afterEach(() => {
  Object.assign(scope.scopeHooks, original);
  scope.clearPolicyCache();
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

test('exact requests are reused without sharing mutable results', () => {
  scope.clearPolicyCache();
  let calls = 0;
  const run = original.run;
  scope.scopeHooks.run = (node, payload) => {
    calls += 1;
    return run(node, payload);
  };
  const settings = { phaseSurfaces: { cached: { 'builder.introduction': false } } };
  const flags = { guidedSetup: false, deliverables: true };
  const first = scope.surfaceState('cached', settings, flags);
  first['builder.introduction'] = true;
  assert.ok(!scope.surfaceState('cached', settings, flags)['builder.introduction']);
  assert.equal(calls, 1);
  settings.phaseSurfaces.cached['builder.introduction'] = true;
  assert.ok(scope.surfaceState('cached', settings, flags)['builder.introduction']);
  assert.equal(calls, 2);
  flags.deliverables = false;
  assert.ok(!scope.surfaceState('cached', settings, flags)['builder.download']);
  assert.equal(calls, 3);
});

test('a changed runtime policy cannot reuse a cached answer', () => {
  scope.surfaceState('fixture', {});
  scope.scopeHooks.policyIdentity = () => 'changed,changed';
  assert.throws(() => scope.surfaceState('fixture', {}), /changed; restart packaging/);
});

test('missing Node never substitutes defaults', () => {
  scope.clearPolicyCache();
  scope.scopeHooks.node = () => null;
  assert.throws(() => scope.surfaceState('missing-node', {}, {}), /Node\.js is required/);
});

test('a NODE override runs the same policy', () => {
  scope.clearPolicyCache();
  scope.scopeHooks.node = () => process.execPath;
  assert.ok(scope.surfaceState('node-override', {}, { deliverables: true })['builder.download']);
});

test('a failed policy never substitutes defaults', () => {
  scope.clearPolicyCache();
  scope.scopeHooks.run = () => ({ status: 1, stdout: '', stderr: 'policy failure' });
  assert.throws(() => scope.surfaceState('failed-policy', {}, {}), /policy failure/);
});

test('artifact assets ignore live flag defaults', () => {
  const settings = { phaseSurfaces: { fixture: { 'builder.downloads-only': true } } };
  assert.ok(scope.runtimeAssetState(['fixture'], settings)['builder/downloads-entry.js']);
  settings.phaseSurfaces.fixture['builder.downloads-only'] = false;
  assert.ok(!scope.runtimeAssetState(['fixture'], settings)['builder/downloads-entry.js']);
});

test('the bridge refuses requests without a project', () => {
  const result = spawnSync(process.execPath, [scope.POLICY_FILES[1]], { input: JSON.stringify([{ project: '' }]), encoding: 'utf8' });
  assert.notEqual(result.status, 0);
  assert.ok(result.stderr.includes('Missing project key'));
});

test('a killed or statusless policy child is refused before its output is read or cached', () => {
  scope.clearPolicyCache();
  scope.scopeHooks.run = () => ({ status: null, stdout: '', stderr: 'policy killed' });
  assert.throws(() => scope.surfaceState('killed-policy', {}, {}), /Builder surface policy failed: the Builder surface policy ended without an exit status: policy killed/);
  // A real child that prints a complete answer and is then killed: the answer is never taken.
  const run = original.run;
  scope.scopeHooks.run = (node, payload) => {
    const answer = run(node, payload);
    const killed = spawnSync(node, ['-e', `process.stdout.write(${JSON.stringify(answer.stdout)}); process.stderr.write('policy killed'); process.kill(process.pid, 'SIGKILL')`], { encoding: 'utf8' });
    return { status: killed.status, stdout: killed.stdout, stderr: killed.stderr, signal: killed.signal };
  };
  assert.throws(() => scope.surfaceState('killed-after-answer', {}, {}), /was killed by SIGKILL: policy killed/);
  // Nothing was cached: a sound child answers the same request.
  scope.scopeHooks.run = run;
  assert.ok(typeof scope.surfaceState('killed-after-answer', {}, {}) === 'object');
});

test('surface helpers: project shipping, unrecorded surfaces, shared project files, dataset scoping, and scope reports', () => {
  const surfaces = scope.projectSurfaces();
  assert.ok(surfaces.includes('builder.guide') && surfaces.includes('builder.download'));
  assert.ok(Array.isArray(scope.surfaceDefaultOff()));
  assert.equal(typeof scope.surfaceDeployFlag(), 'object');
  assert.deepEqual(scope.surfaceRuntimeModules().sort(), ['builder/downloads-entry.js', 'builder/project-picker.js']);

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
  };
  assert.ok(scope.surfaceProjectFiles(sizingSplit).includes('sizing.json'));
  assert.ok(!scope.withheldSurfaceProjectFiles(sizingSplit).includes('sizing.json'));
  assert.ok(scope.withheldSurfaceProjectFiles(sizingSplit).includes('step_seats.json'));
  assert.ok(scope.withheldSurfaceProjectFiles(sizingSplit).includes('introduction.json'));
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

  // Invalid policy response schema or length mismatch is refused.
  scope.clearPolicyCache();
  scope.scopeHooks.run = () => ({ status: 0, stdout: JSON.stringify({ schemaVersion: 2, states: [{}] }), stderr: '' });
  assert.throws(() => scope.surfaceState('bad-schema', {}, {}), /Invalid Builder surface policy response/);
  scope.clearPolicyCache();
  scope.scopeHooks.run = () => ({ status: 0, stdout: JSON.stringify({ schemaVersion: 1, states: [] }), stderr: '' });
  assert.throws(() => scope.surfaceState('bad-len', {}, {}), /Invalid Builder surface policy response/);
});
