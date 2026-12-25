// A project is a folder with its project.json, model, guide and assets, kept anywhere (BUILDER_PROJECTS names it). The
// Builder reads each of its files at one address under variants/, and the server and the packager find it there.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, test } from 'node:test';
import * as dsreg from '../../pipeline/dataset_registry.ts';
import { buildDatasets } from '../../core/datasets.js';
import { must } from '../../server/checked.ts';
import { projectFolder, requireDatasetRow } from '../../server/dataset_documents.ts';
import { storePaths } from '../../server/joins/store.ts';
import { partFactsDir } from '../../server/part_facts.ts';
import {
  PROJECT_DOCUMENT, areaFolder, areaFolderRel, bundleGlob, configureProjects, dataArea, dataFolder, declares, folderName, projectAddress, projectFile, projectFileRel, projectFolders, projectSource,
  projectsRoots, settingsWithProjects, shippedAreas, sourceFile, surfaceDerivedKeys, surfaceProjectNames, surfaceRegistryFields, takeProjectsOption,
} from '../../server/project_files.ts';
import { projectRow, writeProject } from '../project_folder.support.ts';

type Dict = Record<string, unknown>;
const FILES = Object.fromEntries(['model/manifest.json', 'model/shared.glb', 'model/decision_matrix.json', 'model/derived/bom.json', 'guide/sequence.json', 'guide/joins/facts.json', 'assets/brace/asset.json'].map(file => [file, {}]));
const roots = projectsRoots(), store = process.env['JOINS_STORE_DIR'];
delete process.env['JOINS_STORE_DIR'];
afterEach(() => { configureProjects(roots); });
process.once('exit', () => { if (store !== undefined) process.env['JOINS_STORE_DIR'] = store; });

/** A projects root that holds the project folder `kept`. */
function withProjects(action: (folder: string, projects: string) => void): void {
  const projects = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'builder-projects-')));
  try {
    const folder = writeProject(path.join(projects, 'kept'), 'kept', FILES, {}, { phaseSurfaces: { 'builder.step-download': true } });
    configureProjects([projects]);
    action(folder, projects);
  } finally { fs.rmSync(projects, { recursive: true, force: true }); }
}

test('each file of a project is read at the address the Builder asks for', () => withProjects(folder => {
  const root = '/checkout', { datasets } = dsreg.loadRegistry(), kept = must(datasets['kept'], 'the kept row');
  assert.equal(JSON.stringify(datasets), JSON.stringify({ kept: { label: 'kept', ...Object.fromEntries(['manifest', 'base', 'lib', 'matrix', 'appearances', 'derivedDir'].map(field => [field, projectRow('kept')[field]])), derived: { bom: true, provenance: true } } }),
    'the decision tree is there, no form is');
  assert.equal(dsreg.paths('kept').manifest, path.join(folder, 'model', 'manifest.json'));
  assert.equal(dsreg.paths('kept').derivedFile('bom'), path.join(folder, 'model', 'derived', 'bom.json'));
  assert.equal(projectFile(root, 'kept', 'sequence'), path.join(folder, 'guide', 'sequence.json'));
  assert.equal(storePaths('kept', root).graph, path.join(folder, 'guide', 'joins', 'graph.json'));
  assert.equal(partFactsDir(root, 'kept'), path.join(folder, 'guide', 'joins'));
  assert.equal(projectFolder(root, 'kept'), path.join(folder, 'model'));
  const read = must(buildDatasets(dsreg.loadRegistry())['kept'], 'the kept row');
  for (const [kind, asked] of [['manifest', read.manifest], ['meshLibrary', read.lib], ['appearances', read.appearances], ['decisionTree', read.matrix], ['materialBindings', read.materialBindings], ['faceGroups', read.faceGroups],
    ['smartObjects', read.smartObjects], ['bom', read.derivedPaths.bom], ['provenance', read.derivedPaths.provenance], ['sequence', 'variants/_sequence/kept.json']] as const) assert.equal(projectFileRel('kept', kind), asked, kind);
  assert.equal(projectSource('variants/library/other/asset.json'), null, 'an asset the project does not hold is the Builder\'s');
  assert.equal(sourceFile(root, 'variants/_look/_global.json'), path.join(root, 'variants', '_look', '_global.json'));
  for (const address of ['variants/projects/kept/shared.glb', 'variants/projects/kept/derived/bom.json', 'variants/_sequence/kept.json', 'variants/_look/kept.json', 'variants/_joins/kept/facts.json', 'variants/library/brace/asset.json']) {
    assert.equal(projectAddress(must(projectSource(address), address)), address, address);
  }
  assert.equal(projectAddress(path.join(root, 'core', 'datasets.ts')), null);
  for (const file of [PROJECT_DOCUMENT, '..notes']) assert.throws(() => projectAddress(path.join(folder, file)), /no bundle address names it/);
  assert.equal(JSON.stringify(settingsWithProjects({ version: 1, phaseSurfaces: { other: { 'builder.download': false } }, cfgCameraDir: null })),
    JSON.stringify({ version: 1, phaseSurfaces: { kept: { 'builder.step-download': true } }, cfgCameraDir: null }), 'its own entries in place of every project\'s, where the map was');
  assert.equal(requireDatasetRow('kept')['label'], kept.label);
  assert.throws(() => requireDatasetRow('missing'), /no project folder is missing \(known: kept\)/);
  for (const address of ['variants/library/../project.json', 'variants/library/brace/../../project.json', 'variants/library/./brace/asset.json']) assert.equal(projectSource(address), null, address);
  fs.writeFileSync(path.join(folder, 'guide', 'form.json'), '{}');
  assert.equal(requireDatasetRow('kept')['form'], 'variants/_forms/kept.json');
}));

test('a project document says its id and its name once and names no file, and a projects root is read whole or refused', () => withProjects((folder, projects) => {
  const file = path.join(folder, PROJECT_DOCUMENT), document = JSON.parse(fs.readFileSync(file, 'utf8')) as { registry: Dict };
  for (const [change, why] of [
    [{ registry: { ...document.registry, lib: 'variants/projects/kept/shared.glb' } }, /registry names files, which the folder holds: lib/], [{ registry: 'nope' }, /registry must be an object/],
    [{ format: 'other' }, /format must be builder-project-v1/], [{ extra: true }, /unknown fields: extra/], [{ settings: { cfgCameraDir: [] } }, /settings may hold only/], [{ id: 'BAD ID' }, /id must be a dataset id/],
  ] as [Dict, RegExp][]) {
    fs.writeFileSync(file, JSON.stringify({ ...document, ...change }));
    assert.throws(() => projectFolders(), why);
  }
  fs.writeFileSync(file, JSON.stringify(document));
  const before = JSON.stringify(dsreg.loadRegistry());
  fs.writeFileSync(file, JSON.stringify({ ...document, registry: { project: 'other', projectLabel: 'Other', ...document.registry, seq: 'other', instanced: true } }));
  assert.equal(JSON.stringify(dsreg.loadRegistry()), before, 'a kept copy from the time when a file said its id and name more than once opens, and only id and label count');
  fs.writeFileSync(file, JSON.stringify(document));
  fs.cpSync(folder, path.join(projects, 'twin'), { recursive: true });
  assert.throws(() => projectFolders(), /two project folders are dataset kept/);
  writeProject(path.join(projects, 'twin'), 'alpha', {}, {}, { phaseSurfaces: { 'builder.guide': true } });
  assert.deepEqual(Object.keys(settingsWithProjects({ phaseSurfaces: {} })['phaseSurfaces'] as Dict), ['alpha', 'kept'], 'the settings list the projects in the order of their ids');
  const outside = path.join(projects, 'outside');
  fs.mkdirSync(outside);
  fs.renameSync(path.join(folder, 'model', 'shared.glb'), path.join(outside, 'shared.glb'));
  fs.symlinkSync(path.join(outside, 'shared.glb'), path.join(folder, 'model', 'shared.glb'));
  assert.throws(() => dsreg.paths('kept'), /registry path leaves its project folder/);
  assert.throws(() => projectFolders([outside]), /holds no project.json/);
  configureProjects([]);
  assert.deepEqual(dsreg.datasetIds(), [], 'without a projects root there is no project');
}));

test('the table of the project files names its areas, folders and surfaces, and --projects names the roots', () => {
  assert.equal(dataArea('variants/projects/demo/manifest.json'), 'projects');
  assert.throws(() => dataArea('core/datasets.ts'), /is not in variants\//);
  assert.equal(dataFolder('/tmp/b'), path.join('/tmp/b', 'variants'));
  assert.equal(folderName('manifest'), 'manifest.json');
  assert.throws(() => folderName('sequence'), /is an area document/);
  assert.equal(areaFolderRel('sequence'), 'variants/_sequence/');
  assert.throws(() => areaFolderRel('manifest'), /is not an area document/);
  assert.equal(areaFolder('/tmp/b', 'sequence'), path.join('/tmp/b', 'variants', '_sequence'));
  assert.deepEqual([declares({ derived: { bom: true, provenance: false } }, 'bom'), declares({ derived: { bom: false } }, 'bom'), declares({}, 'thumbnail')], [true, false, false]);
  assert.deepEqual(surfaceRegistryFields()['builder.guide'], ['form']);
  assert.deepEqual(surfaceDerivedKeys()['builder.download'], ['provenance']);
  assert.ok((surfaceProjectNames()['builder.step-download'] ?? []).includes('step_seats.json'));
  assert.equal(bundleGlob('bom'), 'variants/projects/*/derived/bom.json');
  assert.deepEqual(shippedAreas(), ['_sequence', '_look', '_builder_copy']);
  assert.deepEqual(takeProjectsOption(['--flag', '--projects', '/tmp/p1', 'arg', '--projects', '/tmp/p2', '--projects']), ['--flag', 'arg', '--projects']);
  assert.deepEqual(projectsRoots(), [path.resolve('/tmp/p1'), path.resolve('/tmp/p2')]);
});
