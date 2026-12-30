// A whole import of products whose names reduce to one runtime key, and the import CLI's report when a gate fails.
//
// The runtime library is keyed by source_fidelity.componentKey of each component name, and the placement gate
// refuses two components on one key. A CAD export that wrote non-ASCII names as question marks gives several
// products the same key, or none. Every import here runs in a clean Builder root (import_clean_room.support.ts).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';
import * as fidelity from '../../pipeline/source_fidelity.ts';
import { engineStamp } from '../../scripts/bt/stamp.ts';
import { main } from '../../scripts/import_project.ts';
import { resolvePath } from '../../server/files.ts';
import { emptyGraph } from '../../server/joins/model.ts';
import { PROJECTS_ENV, PROJECT_DOCUMENT, PROJECT_FORMAT, STANDARD_COMPONENTS_ENV, configureProjects, projectFolders, projectsRegistry } from '../../server/project_files.ts';
import { parse } from '../../server/storage_json.ts';
import * as builderImport from '../../pipeline/studio_import.ts';
import { storePlan } from './stored_plan.support.ts';
import { STATE_ROOT_ENV } from '../../server/studio_local_state.ts';
import { CleanRoom, kernelSkip, runGreenImport, writeBoxStep } from './import_clean_room.support.ts';
import { writeAssemblyStep } from '../pipeline/step_kernel.support.ts';

const skip = kernelSkip();

type Dict = Record<string, unknown>;
const DATASET = 'generic-fixture';

let room: CleanRoom;
beforeEach(() => { room = new CleanRoom('builder-component-keys-'); });
afterEach(async () => { await room.close(); });

const readJson = (target: string): unknown => parse(fs.readFileSync(target, 'utf8'));

test('products named in question marks import green, each under its own key and its own name', { skip }, async () => {
  const intake = path.join(builderImport.importConfig.INTAKE_ROOT, DATASET);
  fs.mkdirSync(intake);
  await writeAssemblyStep(path.join(intake, 'source.step'), 'Blower', [
    { key: 'ball', id: '2026-07-29-11-02-12-826_5', name: '?????:1', size: [3, 3, 3] },
    { key: 'race', id: '2026-07-29-11-02-12-826_2', name: '?????? ???????????:1', size: [8, 8, 4] },
    { key: 'shield', id: '2026-07-29-11-02-12-826_3', name: '???????? ??????:1', size: [8, 8, 1] },
    { key: 'empty', id: 'part-0001', name: '???', size: [10, 10, 10] },
  ], [
    { product: 'ball', name: '?????:1:1', at: [0, 0, 0] }, { product: 'ball', name: '?????:1:2', at: [10, 0, 0] },
    { product: 'race', name: '?????? ???????????:1:1', at: [30, 0, 0] }, { product: 'shield', name: '???????? ??????:1:1', at: [50, 0, 0] },
    { product: 'empty', name: '???:1', at: [70, 0, 0] },
  ]);
  // The export's occurrence sidecar lists its occurrences below the document root, one of them a container.
  const sidecarRows = ['?????:1:1', '?????:1:2', '?????? ???????????:1:1', '???????? ??????:1:1', '???:1'].map(name => ({ path: name, component: name.replace(/:\d+$/, '') }));
  fs.writeFileSync(path.join(intake, 'source.occurrences.json'), JSON.stringify({ schema: 1, occurrences: [...sidecarRows, { path: 'Elsewhere:1', component: 'Elsewhere' }] }));
  const job = await runGreenImport(DATASET, room.folder(DATASET));
  assert.ok(Object.keys(job.input_hashes as Dict).includes('occurrences'), 'the sidecar is a pinned input');
  const fusionPaths = readJson(path.join(builderImport.storedPath(job.work_dir), 'fusion_paths.json')) as Record<string, Dict>;
  assert.deepEqual(Object.values(fusionPaths).map(row => row.path).sort(), sidecarRows.map(row => row.path).sort());
  const manifest = readJson(path.join(builderImport.storedPath(job.work_dir), 'manifest.json')) as Record<string, { parts: Dict[] }>;
  const parts = Object.values(manifest).flatMap(entry => entry.parts);
  assert.equal(parts.length, 5);
  const keys = new Set(parts.map(part => fidelity.componentKey(part.comp)));
  assert.deepEqual([...keys].sort(), ['1_2026_07_29_11_02_12_826_2', '1_2026_07_29_11_02_12_826_3', '1_2026_07_29_11_02_12_826_5', 'part_0001']);
  // The name a part shows is its occurrence's, as the export wrote it.
  assert.deepEqual(parts.map(part => part.name).sort(), ['???', '?????:1', '?????:1', '?????? ???????????:1', '???????? ??????:1']);
});

test('the import CLI reports what the built candidate changes when a later gate fails', { skip }, async () => {
  const state = path.join(room.root, 'state');
  const intake = path.join(state, 'intake', DATASET);
  fs.mkdirSync(intake, { recursive: true });
  await writeBoxStep(path.join(intake, 'source.step'));
  const saved = { env: process.env[STATE_ROOT_ENV], projects: process.env[PROJECTS_ENV], fidelity: builderImport.importPipeline.sourceFidelity };
  let output = '';
  process.env[STATE_ROOT_ENV] = state;
  delete process.env[PROJECTS_ENV];
  builderImport.importPipeline.sourceFidelity = { ...saved.fidelity, validatePackage: () => { throw new Error('placement refused for this test'); } };
  let code: number;
  try {
    code = await main([DATASET, '--project-dir', room.folder(DATASET), '--json'], text => { output += text; });
  } finally {
    builderImport.importPipeline.sourceFidelity = saved.fidelity;
    if (saved.env === undefined) delete process.env[STATE_ROOT_ENV];
    else process.env[STATE_ROOT_ENV] = saved.env;
    if (saved.projects === undefined) delete process.env[PROJECTS_ENV];
    else process.env[PROJECTS_ENV] = saved.projects;
  }
  assert.equal(code, 1);
  const report = JSON.parse(output) as { job: Dict & { stages: Dict[] }; changes: Dict | null; renames: unknown; promoted: unknown };
  assert.equal(report.job.state, 'failed');
  assert.deepEqual(report.job.stages.map(stage => [stage.stage, stage.ok]), [['intake', true], ['identity', true], ['build', true], ['placement', false]]);
  assert.ok(report.changes, 'the change field is reported for a failed import');
  assert.equal(report.changes.kept, 0);
  assert.equal((report.changes.added as unknown[]).length, 1);
  assert.deepEqual(report.changes.removed, []);
  assert.deepEqual(report.renames, { containerRenames: [], ambiguousContainerRenames: [], renameCandidates: [], confirmedRenames: [], unappliedConfirmations: [], releasedOccurrences: [], unappliedReleases: [] });
  assert.equal(report.promoted, null);
});

async function withEnv<T>(updates: Record<string, string | undefined>, action: () => Promise<T> | T): Promise<T> {
  const saved = new Map<string, string | undefined>();
  for (const [key, value] of Object.entries(updates)) {
    saved.set(key, process.env[key]);
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  try {
    return await action();
  } finally {
    for (const [key, value] of saved) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

test('first-time --promote into a new external project folder writes project.json and model files, and nothing in the checkout', { skip }, async () => {
  const state = path.join(room.root, 'state');
  const intake = path.join(state, 'intake', DATASET);
  fs.mkdirSync(intake, { recursive: true });
  await writeBoxStep(path.join(intake, 'source.step'));
  const externalRoot = resolvePath(fs.mkdtempSync(path.join(os.tmpdir(), 'builder-ext-new-')));
  const projectDir = path.join(externalRoot, 'demo', 'Builder');
  let output = '';
  try {
    const code = await withEnv({ [STATE_ROOT_ENV]: state, [PROJECTS_ENV]: undefined }, () =>
      main([DATASET, '--project-dir', projectDir, '--promote', '--json'], text => { output += text; }));
    assert.equal(code, 0, output);
    const report = JSON.parse(output) as { job: Dict; changes: Dict; promoted: Dict | null };
    assert.equal(report.job.gates_green, true);
    assert.ok(report.promoted && typeof report.promoted.record_id === 'string');
    assert.equal(report.changes.kept, 0);
    assert.equal((report.changes.added as unknown[]).length, 1);

    assert.equal(fs.existsSync(path.join(room.root, 'variants', 'projects')), false);

    const projectDoc = readJson(path.join(projectDir, PROJECT_DOCUMENT)) as { format: string; id: string; registry: Dict; settings: Dict };
    assert.equal(projectDoc.format, PROJECT_FORMAT);
    assert.equal(projectDoc.id, DATASET);
    assert.deepEqual(projectDoc.registry, { label: 'Generic Fixture', derived: { bom: true, provenance: true } });
    assert.deepEqual(projectDoc.settings, {});
    for (const rel of ['model/manifest.json', 'model/shared.glb', 'model/decision_matrix.json', 'model/appearances.json', 'model/cad_sources.json', 'model/derived/bom.json', 'model/derived/provenance.json', 'model/derived/bbox_index.json', 'guide/joins/facts.json', 'guide/joins/directional.json']) {
      assert.ok(fs.existsSync(path.join(projectDir, rel)), `missing ${rel}`);
    }
    assert.ok(fs.statSync(path.join(projectDir, 'guide')).isDirectory());

    const provenance = readJson(path.join(projectDir, 'model', 'derived', 'provenance.json')) as { sources: { manifest: { path: string }; geometry: { path: string } } };
    assert.equal(provenance.sources.manifest.path, `variants/projects/${DATASET}/manifest.json`);
    assert.equal(provenance.sources.geometry.path, `variants/projects/${DATASET}/shared.glb`);

    const loaded = projectFolders([projectDir]);
    assert.equal(loaded.length, 1);
    assert.equal(loaded[0]?.id, DATASET);
    await withEnv({ [PROJECTS_ENV]: undefined }, () => {
      configureProjects([projectDir]);
      const reg = projectsRegistry() as { datasets: Record<string, Dict> };
      assert.deepEqual(Object.keys(reg.datasets), [DATASET]);
      assert.equal(reg.datasets[DATASET]?.manifest, `variants/projects/${DATASET}/manifest.json`);
      assert.equal(reg.datasets[DATASET]?.matrix, `variants/projects/${DATASET}/decision_matrix.json`);
    });
  } finally {
    fs.rmSync(externalRoot, { recursive: true, force: true });
  }
});

test('re-import --promote into an existing external project folder preserves settings, registry fields and guide files', { skip }, async () => {
  const state = path.join(room.root, 'state');
  const intake = path.join(state, 'intake', DATASET);
  fs.mkdirSync(intake, { recursive: true });
  await writeBoxStep(path.join(intake, 'source.step'));
  const externalRoot = resolvePath(fs.mkdtempSync(path.join(os.tmpdir(), 'builder-ext-reimport-')));
  const projectDir = path.join(externalRoot, 'demo', 'Builder');
  try {
    const firstCode = await withEnv({ [STATE_ROOT_ENV]: state, [PROJECTS_ENV]: undefined }, () =>
      main([DATASET, '--project-dir', projectDir, '--promote', '--json'], () => undefined));
    assert.equal(firstCode, 0);

    const projectDocPath = path.join(projectDir, PROJECT_DOCUMENT);
    const projectDoc = readJson(projectDocPath) as { format: string; id: string; registry: Dict; settings: Dict };
    projectDoc.registry.label = 'Custom External Label';
    projectDoc.registry.repo = 'ExampleOrg/Example_Project';
    projectDoc.registry.description = 'External fixture description.';
    projectDoc.settings = {
      projectAvailability: true,
      phaseSurfaces: { 'builder.step-download': true },
    };
    fs.writeFileSync(projectDocPath, JSON.stringify(projectDoc, null, 2) + '\n', 'utf8');
    const lookPath = path.join(projectDir, 'guide', 'look.json');
    const lookText = '{"version":2,"_rev":5}\n';
    fs.writeFileSync(lookPath, lookText, 'utf8');
    const factsPath = path.join(projectDir, 'guide', 'joins', 'facts.json');
    const priorFacts = readJson(factsPath) as { connections: { connections: unknown[] } };
    priorFacts.connections.connections.push({ id: 'keep_conn', kind: 'fastens', status: 'verified', members: [] });
    fs.writeFileSync(factsPath, JSON.stringify(priorFacts, null, 2) + '\n', 'utf8');

    const beforeManifest = readJson(path.join(projectDir, 'model', 'manifest.json')) as Record<string, { parts: { occId: string }[] }>;
    const beforeOccIds = Object.values(beforeManifest).flatMap(entry => entry.parts.map(part => part.occId));
    assert.equal((readJson(path.join(projectDir, 'model', 'decision_matrix.json')) as Dict)._rev, 1);

    let output = '';
    const secondCode = await withEnv({ [STATE_ROOT_ENV]: state, [PROJECTS_ENV]: undefined }, () =>
      main([DATASET, '--projects', projectDir, '--promote', '--json'], text => { output += text; }));
    assert.equal(secondCode, 0, output);
    const report = JSON.parse(output) as { changes: Dict; promoted: Dict | null };
    assert.ok(report.promoted);
    assert.equal(report.changes.kept, 1);
    assert.deepEqual(report.changes.added, []);
    assert.deepEqual(report.changes.removed, []);

    const afterDoc = readJson(projectDocPath) as { registry: Dict; settings: Dict };
    assert.equal(afterDoc.registry.label, 'Custom External Label');
    assert.equal(afterDoc.registry.repo, 'ExampleOrg/Example_Project');
    assert.equal(afterDoc.registry.description, 'External fixture description.');
    assert.deepEqual(afterDoc.settings, {
      projectAvailability: true,
      phaseSurfaces: { 'builder.step-download': true },
    });
    assert.equal(fs.readFileSync(lookPath, 'utf8'), lookText);
    const afterFacts = readJson(factsPath) as { connections: { connections: Array<{ id: string }> } };
    assert.equal(afterFacts.connections.connections[0]?.id, 'keep_conn');
    assert.equal((readJson(path.join(projectDir, 'model', 'decision_matrix.json')) as Dict)._rev, 2);
    const afterManifest = readJson(path.join(projectDir, 'model', 'manifest.json')) as Record<string, { parts: { occId: string }[] }>;
    assert.deepEqual(Object.values(afterManifest).flatMap(entry => entry.parts.map(part => part.occId)), beforeOccIds);
    assert.equal(fs.existsSync(path.join(room.root, 'variants', 'projects')), false);
  } finally {
    fs.rmSync(externalRoot, { recursive: true, force: true });
  }
});

test('--step imports a file from where it lies, and --promote installs that result until something it was made from changes', { skip }, async () => {
  const state = path.join(room.root, 'state'), outside = resolvePath(fs.mkdtempSync(path.join(os.tmpdir(), 'builder-step-'))), projectDir = path.join(outside, 'demo', 'Builder');
  const downloads = path.join(outside, 'downloads'), step = path.join(downloads, 'Lid.step'), library = path.join(outside, 'library');
  for (const dir of [downloads, library]) fs.mkdirSync(dir);
  fs.writeFileSync(path.join(library, 'catalogue.json'), '{"parts":{}}');
  await writeBoxStep(step);
  fs.writeFileSync(path.join(downloads, 'other.obj'), 'not of this export');
  const run = async (...more: string[]): Promise<{ job: Dict; reused: boolean; promoted: Dict | null }> => {
    builderImport.resetForTests();
    let output = '';
    const code = await withEnv({ [STATE_ROOT_ENV]: state, [PROJECTS_ENV]: undefined, [STANDARD_COMPONENTS_ENV]: library }, () => main([DATASET, '--project-dir', projectDir, '--step', step, ...more, '--json'], text => { output += text; }));
    assert.equal(code, 0, output);
    return JSON.parse(output) as { job: Dict; reused: boolean; promoted: Dict | null };
  };
  try {
    const looked = await run();
    assert.equal(looked.reused, false);
    assert.deepEqual(Object.keys(looked.job.input_hashes as Dict), ['step'], 'a file beside the named one is not read');
    assert.deepEqual(fs.readdirSync(path.join(state, 'intake', DATASET)), ['.out'], 'the file is not copied');
    const current = async (): Promise<string | null> => withEnv({ [STANDARD_COMPONENTS_ENV]: library }, () => builderImport.currentImport(DATASET, { projectDir, step, engine: engineStamp() })), id = String(looked.job.job_id);
    assert.equal(await current(), id);
    fs.utimesSync(step, 1, 1);
    assert.equal(await current(), id, 'the same bytes with another time are the same file');
    fs.writeFileSync(path.join(library, 'catalogue.json'), '{"parts":{"nut":{}}}');
    assert.equal(await current(), null, 'the standard components changed');
    fs.writeFileSync(path.join(library, 'catalogue.json'), '{"parts":{}}');
    fs.mkdirSync(path.join(projectDir, 'model'), { recursive: true });
    fs.writeFileSync(path.join(projectDir, 'model', 'manifest.json'), '{}');
    assert.equal(await current(), null, 'the project changed');
    assert.throws(() => builderImport.promote(DATASET, id, { unchanged: true }), /the project changed after this import read it/);
    fs.rmSync(projectDir, { recursive: true });
    const stored = builderImport.importInternals.jobs.get(id) as Dict, { live_hashes: live } = stored;
    const meta = path.join(builderImport.storedPath(String(looked.job.work_dir)), 'export_meta.json'), written = fs.readFileSync(meta);
    fs.writeFileSync(meta, 'not json');
    assert.equal(await current(), null, 'a result that no longer reads is not used');
    fs.writeFileSync(meta, written);
    delete stored['live_hashes'];
    assert.equal(await current(), null, 'an import from before the project was recorded is not used');
    stored['live_hashes'] = live;
    const installed = await run('--promote');
    assert.deepEqual([installed.reused, installed.job.job_id], [true, looked.job.job_id]);
    assert.ok(installed.promoted);
    assert.ok(fs.existsSync(path.join(projectDir, PROJECT_DOCUMENT)));
    // The project's own model decides which parts keep their ids, so an import from before it is not used again.
    const over = await run('--promote');
    assert.deepEqual([over.reused, over.job.job_id === looked.job.job_id], [false, false]);
    const again = await run();
    const saved = { ...builderImport.importPipeline }, manifest = path.join(projectDir, 'model', 'manifest.json'), before = fs.readFileSync(manifest);
    builderImport.importPipeline.checkDataset = paths => { fs.appendFileSync(manifest, '\n'); return saved.checkDataset(paths); };
    try {
      const { job_id: during } = builderImport.runImport(DATASET, { projectDir, step });
      await builderImport.runningJobs.get(String(during));
      assert.match(String(builderImport.importStatus(String(during)).error), /the project changed during the import/);
    } finally { Object.assign(builderImport.importPipeline, saved); fs.writeFileSync(manifest, before); }
    fs.appendFileSync(step, '\n');
    const changed = await run('--promote');
    assert.deepEqual([changed.reused, changed.job.job_id === again.job.job_id], [false, false]);
    const last = await run();
    fs.appendFileSync(path.join(builderImport.storedPath(String(last.job.work_dir)), 'identities.json'), '\n');
    assert.equal((await run('--promote')).reused, false, 'a result that was edited is not used');
  } finally {
    fs.rmSync(outside, { recursive: true, force: true });
  }
});

test('--step names one STEP file, and a refused one leaves nothing behind', async () => {
  const state = path.join(room.root, 'refused'), step = path.join(room.root, 'one.step');
  fs.writeFileSync(step, 'ISO-10303-21;');
  fs.writeFileSync(path.join(room.root, '.step'), 'ISO-10303-21;');
  for (const words of [['--step'], ['--step', ''], ['--step', step, '--step', step], ['--step', '--json'], ['--step', path.join(room.root, 'gone.step')], ['--step', path.join(room.root, '.step')], ['--step', room.root]]) {
    assert.equal(await withEnv({ [STATE_ROOT_ENV]: state }, () => main([DATASET, '--project-dir', path.join(room.root, 'new'), ...words], () => undefined)), 2, words.join(' '));
  }
  assert.equal(await withEnv({ [STATE_ROOT_ENV]: state }, () => main(['../out', '--project-dir', path.join(room.root, 'new'), '--step', step], () => undefined)).catch(() => 1), 1);
  assert.equal(fs.existsSync(state) || fs.existsSync(path.join(room.root, 'new')), false);
});

test('an import whose guide draws a part of another project opens the guide with that project', { skip }, async () => {
  const state = path.join(room.root, 'state'), other = 'other-fixture';
  const externalRoot = resolvePath(fs.mkdtempSync(path.join(os.tmpdir(), 'builder-ext-partner-')));
  const [projectDir, otherDir] = ['demo', 'other'].map(name => path.join(externalRoot, name, 'Builder')) as [string, string];
  const run = async (dataset: string, dir: string, ...more: string[]): Promise<Dict> => {
    let output = '';
    const code = await withEnv({ [STATE_ROOT_ENV]: state, [PROJECTS_ENV]: undefined }, () => main([dataset, '--project-dir', dir, ...more, '--json'], text => { output += text; }));
    assert.equal(code, 0, output);
    return JSON.parse(output) as Dict;
  };
  try {
    for (const [dataset, dir] of [[DATASET, projectDir], [other, otherDir]] as const) {
      fs.mkdirSync(path.join(state, 'intake', dataset), { recursive: true });
      await writeBoxStep(path.join(state, 'intake', dataset, 'source.step'));
      await run(dataset, dir, '--promote');
    }
    const drawn = Object.values(readJson(path.join(otherDir, 'model/manifest.json')) as Record<string, { parts: { occId: string }[] }>).flatMap(entry => entry.parts.map(part => part.occId));
    const asset = 'variants/library/unit/asset.json', still = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
    fs.mkdirSync(path.join(projectDir, 'assets/unit'), { recursive: true });
    fs.writeFileSync(path.join(projectDir, 'assets/unit/asset.json'), JSON.stringify({ format: 'monolith-scene-asset-v1', id: 'unit', label: 'Unit', project: other, occurrences: drawn }));
    fs.writeFileSync(path.join(projectDir, 'model/smart_objects.json'), JSON.stringify({ format: 'monolith-smart-objects-v1', descriptors: { unit: { kind: 'asset', role: 'narration', asset, label: 'Unit', registration: still } } }));
    storePlan(path.join(projectDir, 'guide/joins/graph.json'), emptyGraph(DATASET));
    assert.deepEqual((await run(DATASET, projectDir, '--projects', otherDir)).joins, []);
    // The project's own folder among the given ones is no second project.
    assert.deepEqual((await run(DATASET, projectDir, '--projects', otherDir, '--projects', projectDir)).joins, []);
  } finally {
    fs.rmSync(externalRoot, { recursive: true, force: true });
  }
});

test('external project rollback restores prior state on failure and refuses path traversal outside the external folder', { skip }, async () => {
  const intake = path.join(builderImport.importConfig.INTAKE_ROOT, DATASET);
  fs.mkdirSync(intake, { recursive: true });
  await writeBoxStep(path.join(intake, 'source.step'));
  const externalRoot = resolvePath(fs.mkdtempSync(path.join(os.tmpdir(), 'builder-ext-rollback-')));
  const projectDir = path.join(externalRoot, 'demo', 'Builder');
  const outsideFile = path.join(externalRoot, 'outside.txt');
  fs.writeFileSync(outsideFile, 'keep-outside', 'utf8');
  try {
    const matrixPath = path.join(projectDir, 'model', 'decision_matrix.json');
    const projectDocPath = path.join(projectDir, PROJECT_DOCUMENT);
    const factsPath = path.join(projectDir, 'guide', 'joins', 'facts.json');
    const directionalPath = path.join(projectDir, 'guide', 'joins', 'directional.json');

    const firstRecord = builderImport.promote(DATASET, (await runGreenImport(DATASET, projectDir)).job_id);
    assert.equal(fs.existsSync(projectDocPath), true);
    assert.equal(fs.existsSync(factsPath), true);
    assert.equal(fs.existsSync(directionalPath), true);
    assert.equal((readJson(matrixPath) as Dict)._rev, 1);
    builderImport.rollback(String(firstRecord.record_id));
    assert.equal(fs.existsSync(projectDocPath), false);
    assert.equal(fs.existsSync(matrixPath), false);
    assert.equal(fs.existsSync(factsPath), false);
    assert.equal(fs.existsSync(directionalPath), false);

    builderImport.promote(DATASET, (await runGreenImport(DATASET, projectDir)).job_id);
    assert.equal((readJson(matrixPath) as Dict)._rev, 1);

    const projectDoc = readJson(projectDocPath) as { settings: Dict };
    projectDoc.settings = { projectAvailability: true };
    fs.writeFileSync(projectDocPath, JSON.stringify(projectDoc, null, 2) + '\n', 'utf8');
    const authoredFacts = fs.readFileSync(factsPath, 'utf8').replace('"connections": []', '"connections": [{"id": "c_roll", "depth": 38.0}]');
    fs.writeFileSync(factsPath, authoredFacts, 'utf8');
    const savedBeforeFail = {
      projectDoc: fs.readFileSync(projectDocPath, 'utf8'),
      matrix: fs.readFileSync(matrixPath, 'utf8'),
      facts: fs.readFileSync(factsPath, 'utf8'),
    };

    const failJob = await runGreenImport(DATASET, projectDir);
    const savedPipeline = { ...builderImport.importPipeline };
    builderImport.importPipeline.checkDataset = () => ({ ok: false, issues: [{ message: 'forced post-promote failure' }] });
    try {
      assert.throws(
        () => builderImport.promote(DATASET, failJob.job_id),
        (error: unknown) => error instanceof builderImport.ImportRefusedError && /forced post-promote failure/.test(error.message),
      );
    } finally {
      Object.assign(builderImport.importPipeline, savedPipeline);
    }
    assert.equal(fs.readFileSync(projectDocPath, 'utf8'), savedBeforeFail.projectDoc);
    assert.equal(fs.readFileSync(matrixPath, 'utf8'), savedBeforeFail.matrix);
    assert.equal(fs.readFileSync(factsPath, 'utf8'), savedBeforeFail.facts);

    const secondJob = await runGreenImport(DATASET, projectDir);
    const secondRecord = builderImport.promote(DATASET, secondJob.job_id);
    assert.equal((readJson(matrixPath) as Dict)._rev, 2);
    assert.ok(fs.readFileSync(factsPath, 'utf8').includes('"depth": 38.0'), 're-promote preserves authored float formatting in facts.json');

    const indexPath = builderImport.importConfig.TRANSACTION_INDEX;
    const savedIndex = fs.readFileSync(indexPath, 'utf8');
    for (const badTarget of ['../outside.txt', path.join(projectDir, '..', 'outside.txt'), outsideFile, 'core/datasets.ts']) {
      const records = JSON.parse(savedIndex) as Dict[];
      const tampered = records.find(row => row.record_id === secondRecord.record_id) as { files: Dict[] };
      tampered.files[0] = { ...tampered.files[0], target: badTarget };
      fs.writeFileSync(indexPath, JSON.stringify(records, null, 2) + '\n', 'utf8');
      assert.throws(
        () => builderImport.rollback(String(secondRecord.record_id)),
        (error: unknown) => error instanceof builderImport.ImportRefusedError && /escapes project folder/.test(error.message),
      );
      assert.equal(fs.readFileSync(outsideFile, 'utf8'), 'keep-outside');
    }
    fs.writeFileSync(indexPath, savedIndex, 'utf8');

    builderImport.rollback(String(secondRecord.record_id));
    assert.equal((readJson(matrixPath) as Dict)._rev, 3);
    assert.deepEqual((readJson(projectDocPath) as { settings: Dict }).settings, { projectAvailability: true });
  } finally {
    fs.rmSync(externalRoot, { recursive: true, force: true });
  }
});

test('import CLI refuses missing --projects matches, flag values after --project-dir, and extra positional arguments', async () => {
  const externalRoot = resolvePath(fs.mkdtempSync(path.join(os.tmpdir(), 'builder-ext-cli-')));
  const otherDir = path.join(externalRoot, 'other', 'Builder');
  fs.mkdirSync(path.join(otherDir, 'model'), { recursive: true });
  fs.writeFileSync(path.join(otherDir, PROJECT_DOCUMENT), JSON.stringify({
    format: PROJECT_FORMAT,
    id: 'other-project',
    registry: { label: 'Other', derived: { bom: true, provenance: true } },
    settings: {},
  }, null, 2) + '\n', 'utf8');
  try {
    assert.equal(await withEnv({ [PROJECTS_ENV]: undefined }, () => main([DATASET, '--projects', otherDir, '--promote'])), 2);
    assert.equal(await withEnv({ [PROJECTS_ENV]: otherDir }, () => main([DATASET, '--promote'])), 2);
    assert.equal(await withEnv({ [PROJECTS_ENV]: undefined }, () => main([DATASET, '--project-dir', '--promote'])), 2);
    assert.equal(await withEnv({ [PROJECTS_ENV]: undefined }, () => main([DATASET, '--project-dir=--promote'])), 2);
    assert.equal(await withEnv({ [PROJECTS_ENV]: undefined }, () => main([DATASET, 'extra-arg'])), 2);
  } finally {
    fs.rmSync(externalRoot, { recursive: true, force: true });
  }
});
