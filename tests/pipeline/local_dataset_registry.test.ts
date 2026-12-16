// The local dataset registry: core/datasets.local.json, git-ignored, adds projects kept outside the
// repository whose files sit in a folder of their own inside variants/ (variants/private/<dataset>/).
// Every read merges it, a bundle never ships it, and the Builder reads its rows at variants/.
// Projects roots (BUILDER_PROJECTS) take the place of both registries with project folders kept anywhere.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import * as dsreg from '../../pipeline/dataset_registry.ts';
import { forbiddenBundlePathReason } from '../../pipeline/builder_deploy_policy.ts';
import { buildDatasets, validateDatasetRegistry } from '../../core/datasets.js';
import { storePaths } from '../../server/joins/store.ts';
import { partFactsDir } from '../../server/part_facts.ts';
import { LOCAL_REGISTRY_ENV, datasetRow, datasetRows, localRegistryFile, mergeLocalBuilderSettings, projectFolder, registryDocument, requireDatasetRow, safeDatasetFile } from '../../server/dataset_documents.ts';
import {
  PROJECTS_ENV, PROJECT_DOCUMENT, areaFolder, areaFolderRel, bundleGlob, bundlePath, configureProjects, dataArea, dataFolder, declares,
  documentsDir, foldProject, folderName, projectAddress, projectFile, projectFileRel, projectFolders, projectSource, projectsRoots,
  readerRow, settingsWithProjects, shippedAreas, sourceFile, surfaceDerivedKeys, surfaceProjectNames, surfaceRegistryFields, takeProjectsOption,
} from '../../server/project_files.ts';
import { must } from '../../server/checked.ts';

type Dict = Record<string, unknown>;

/** A row of a dataset whose documents folder is `dir` (`variants/` or a folder inside it). */
function row(id: string, dir = 'variants/'): Dict {
  const base = `${dir}projects/${id}/`;
  return { ...dsreg.defaultDatasetRow(id), manifest: base + 'manifest.json', base, lib: base + 'shared.glb', matrix: base + 'decision_matrix.json',
    appearances: base + 'appearances.json', derivedDir: base + 'derived/' };
}

function withRoot(local: Dict | null, action: (root: string, registry: string) => void): void {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'builder-local-registry-'));
  const saved = { ...dsreg.registryConfig };
  try {
    const registry = path.join(root, 'core', 'datasets.registry.json');
    fs.mkdirSync(path.dirname(registry), { recursive: true });
    fs.writeFileSync(registry, JSON.stringify({ schemaVersion: 3, datasets: { tracked: row('tracked') } }));
    if (local !== null) fs.writeFileSync(path.join(root, 'core', dsreg.LOCAL_REGISTRY_NAME), JSON.stringify(local));
    dsreg.registryConfig.BUILDER_ROOT = root;
    dsreg.registryConfig.REGISTRY_PATH = registry;
    action(root, registry);
  } finally {
    Object.assign(dsreg.registryConfig, saved);
    fs.rmSync(root, { recursive: true, force: true });
  }
}

const LOCAL = { schemaVersion: 3, datasets: { kept: row('kept', 'variants/private/kept/') } };

test('every read merges the local registry, and only the tracked one is packaged', () => {
  withRoot(LOCAL, (_root, registry) => {
    assert.deepEqual(Object.keys(dsreg.loadRegistry().datasets), ['tracked', 'kept']);
    assert.deepEqual(Object.keys(dsreg.loadTrackedRegistry().datasets), ['tracked'], 'a bundle never sees a locally listed dataset');
    assert.deepEqual(dsreg.localDatasetIds(registry), ['kept']);
    assert.equal(dsreg.paths('kept').manifest, path.join(dsreg.registryConfig.BUILDER_ROOT, 'variants', 'private', 'kept', 'projects', 'kept', 'manifest.json'));
  });
  withRoot(null, (_root, registry) => {
    assert.deepEqual(Object.keys(dsreg.loadRegistry().datasets), ['tracked'], 'without the file nothing changes');
    assert.deepEqual(dsreg.localDatasetIds(registry), []);
  });
});

test('the local registry only adds: a dataset both list keeps its tracked row, another schema is refused', () => {
  withRoot({ schemaVersion: 3, datasets: { tracked: row('tracked', 'variants/private/tracked/'), kept: row('kept', 'variants/private/kept/') } }, (_root, registry) => {
    const said: string[] = [], write = process.stderr.write.bind(process.stderr);
    process.stderr.write = (chunk: string | Uint8Array) => { said.push(String(chunk)); return true; };
    try {
      assert.deepEqual(Object.keys(dsreg.loadRegistry().datasets), ['tracked', 'kept']);
      assert.equal(dsreg.paths('tracked').manifest, path.join(dsreg.registryConfig.BUILDER_ROOT, 'variants', 'projects', 'tracked', 'manifest.json'), 'the tracked row is used');
      assert.deepEqual(dsreg.localDatasetIds(registry), ['kept']);
    } finally { process.stderr.write = write; }
    assert.ok(said.some(line => line.includes('skipped tracked, which the tracked registry already lists')), said.join(''));
  });
  withRoot({ schemaVersion: 2, datasets: {} }, () => assert.throws(() => dsreg.loadRegistry(), /schemaVersion 3/));
});

test('a row keeps its project folder at projects/<project>/ of a documents folder inside variants/', () => {
  withRoot(null, () => {
    assert.doesNotThrow(() => dsreg.normalizeDatasetRow('kept', row('kept', 'variants/private/kept/')));
    assert.throws(() => dsreg.normalizeDatasetRow('kept', { ...row('kept', 'variants/private/kept/'), base: 'variants/private/kept/' }), /base must be variants\/projects\/kept\//);
    assert.throws(() => dsreg.normalizeDatasetRow('kept', row('kept', 'elsewhere/')), /base must be variants\/projects\/kept\//);
    assert.throws(() => dsreg.normalizeDatasetRow('kept', row('kept', '../outside/')), /invalid path field/);
    const stray = { ...row('kept', 'variants/private/kept/'), lib: 'variants/projects/kept/shared.glb' };
    assert.throws(() => dsreg.normalizeDatasetRow('kept', stray), /mesh library must be project-local under variants\/private\/kept\/projects\/kept\//);
  });
});

test('a test names its fixture registry for this checkout alone, its documents folder inside tests/fixtures/', () => {
  const own = path.resolve(import.meta.dirname, '..', '..', 'core', 'datasets.registry.json');
  const other = path.join(os.tmpdir(), 'another-root', 'core', 'datasets.registry.json');
  const saved = process.env[LOCAL_REGISTRY_ENV];
  try {
    delete process.env[LOCAL_REGISTRY_ENV];
    assert.equal(localRegistryFile(own), path.join(path.dirname(own), dsreg.LOCAL_REGISTRY_NAME), 'by default the file beside the registry');
    process.env[LOCAL_REGISTRY_ENV] = '/fixtures/datasets.json';
    assert.equal(localRegistryFile(own), '/fixtures/datasets.json', 'this checkout reads the named file');
    assert.equal(localRegistryFile(other), path.join(path.dirname(other), dsreg.LOCAL_REGISTRY_NAME), 'another root keeps its own');
  } finally {
    if (saved === undefined) delete process.env[LOCAL_REGISTRY_ENV]; else process.env[LOCAL_REGISTRY_ENV] = saved;
  }
  assert.equal(documentsDir({ base: 'tests/fixtures/sample/projects/sample/' }), 'tests/fixtures/sample/');
  assert.equal(documentsDir({ base: 'elsewhere/projects/sample/' }), 'variants/', 'any other folder is not a documents folder');
});

test('a dataset reads its documents from its own folder, the join store and part facts included', () => {
  withRoot(LOCAL, root => {
    assert.equal(dsreg.datasetDocument(root, 'kept', 'sequence'), path.join(root, 'variants', 'private', 'kept', '_sequence', 'kept.json'));
    assert.equal(dsreg.datasetDocument(root, 'tracked', 'sequence'), path.join(root, 'variants', '_sequence', 'tracked.json'));
    assert.equal(dsreg.datasetDocument(root, 'unlisted', 'joins'), path.join(root, 'variants', '_joins', 'unlisted'), 'an unregistered dataset keeps the tracked layout');
    assert.equal(partFactsDir(root, 'kept'), path.join(root, 'variants', 'private', 'kept', '_joins', 'kept'));
    assert.equal(dsreg.projectFolder(root, 'kept'), path.join(root, 'variants', 'private', 'kept', 'projects', 'kept'), 'face groups, CAD sources and manifests are read here');
    assert.equal(dsreg.projectFolder(root, 'tracked'), path.join(root, 'variants', 'projects', 'tracked'));
    assert.equal(dsreg.projectFolder(root, 'unlisted'), path.join(root, 'variants', 'projects', 'unlisted'));
    const saved = process.env['JOINS_STORE_DIR'];
    delete process.env['JOINS_STORE_DIR'];
    try {
      assert.equal(storePaths('kept', root).graph, path.join(root, 'variants', 'private', 'kept', '_joins', 'kept', 'graph.json'));
      assert.equal(storePaths('tracked', root).graph, path.join(root, 'variants', '_joins', 'tracked', 'graph.json'));
    } finally {
      if (saved !== undefined) process.env['JOINS_STORE_DIR'] = saved;
    }
  });
});

test('the Builder reads a locally listed dataset at variants/, and every such path maps back to its folder', () => {
  withRoot(LOCAL, () => {
    const merged = dsreg.readRegistryDocument();
    const builder = dsreg.builderRegistry(merged);
    assert.deepEqual((builder.datasets as Dict).kept, row('kept'), 'every path is written as the Builder asks for it');
    assert.deepEqual((builder.datasets as Dict).tracked, row('tracked'));
    assert.equal(validateDatasetRegistry(builder), true, 'the Builder\'s own registry check accepts it');
    // The project file table names each file the Builder derives from the row by that same address, and where it is.
    const kept = (merged.datasets as Dict).kept as Dict, read = must(buildDatasets(builder)['kept'], 'the kept row');
    for (const [kind, asked] of [['manifest', read.manifest], ['meshLibrary', read.lib], ['appearances', read.appearances], ['decisionTree', read.matrix],
      ['materialBindings', read.materialBindings], ['faceGroups', read.faceGroups], ['smartObjects', read.smartObjects],
      ['bom', read.derivedPaths.bom], ['provenance', read.derivedPaths.provenance], ['sequence', 'variants/_sequence/kept.json']] as const) {
      assert.equal(bundlePath('kept', kept, kind), asked, kind);
      assert.equal(dsreg.documentPath(must(asked, kind), merged), projectFileRel('kept', kept, kind), kind);
    }
    for (const [asked, file] of [
      ['variants/projects/kept/shared.glb', 'variants/private/kept/projects/kept/shared.glb'],
      ['variants/_sequence/kept.json', 'variants/private/kept/_sequence/kept.json'],
      ['variants/_joins/kept/facts.json', 'variants/private/kept/_joins/kept/facts.json'],
      ['variants/_look/kept.json', 'variants/private/kept/_look/kept.json'],
      ['variants/projects/tracked/shared.glb', 'variants/projects/tracked/shared.glb'],
      ['variants/_look/_global.json', 'variants/_look/_global.json'],
      ['variants/private/kept/projects/kept/shared.glb', 'variants/private/kept/projects/kept/shared.glb'],
      ['core/datasets.registry.json', 'core/datasets.registry.json'],
    ]) assert.equal(dsreg.documentPath(asked as string, merged), file, asked);
  });
});

test('the private folder may link to storage outside the Builder root, nothing else may', () => {
  const storage = fs.mkdtempSync(path.join(os.tmpdir(), 'builder-private-storage-'));
  try {
    withRoot(LOCAL, root => {
      fs.mkdirSync(path.join(root, 'variants'), { recursive: true });
      fs.symlinkSync(storage, path.join(root, 'variants', 'private'));
      assert.equal(dsreg.paths('kept').glb, path.join(root, 'variants', 'private', 'kept', 'projects', 'kept', 'shared.glb'), 'its paths are named inside the root');
      assert.equal(dsreg.relToBuilder(dsreg.paths('kept').manifest), 'variants/private/kept/projects/kept/manifest.json');
      fs.mkdirSync(path.join(root, 'variants', 'projects'), { recursive: true });
      fs.symlinkSync(storage, path.join(root, 'variants', 'projects', 'linked'));
      assert.throws(() => dsreg.normalizeDatasetRow('linked', row('linked')), /escapes Builder root/, 'a link elsewhere in the tree still may not leave it');
    });
  } finally {
    fs.rmSync(storage, { recursive: true, force: true });
  }
});

test('a bundle never carries the local registry or the private folder', () => {
  assert.ok(forbiddenBundlePathReason('core/' + dsreg.LOCAL_REGISTRY_NAME), 'the runtime copy of core/ leaves the local registry out');
  assert.ok(forbiddenBundlePathReason('variants/private/kept/projects/kept/shared.glb'));
  assert.equal(forbiddenBundlePathReason('core/datasets.registry.json'), null);
  assert.equal(forbiddenBundlePathReason('variants/projects/tracked/shared.glb'), null);
});

/** A projects root holding one project folder `kept`, with the files a project folder has, named for one test. */
function withProjects(action: (folder: string, root: string, projects: string) => void): void {
  withRoot(null, root => {
    const projects = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'builder-projects-')));
    const folder = path.join(projects, 'kept'), saved = process.env[PROJECTS_ENV], savedStore = process.env['JOINS_STORE_DIR'];
    try {
      for (const file of ['model/manifest.json', 'model/shared.glb', 'model/decision_matrix.json', 'model/derived/bom.json', 'guide/sequence.json', 'guide/joins/facts.json', 'assets/brace/asset.json']) {
        fs.mkdirSync(path.dirname(path.join(folder, file)), { recursive: true });
        fs.writeFileSync(path.join(folder, file), '{}');
      }
      fs.writeFileSync(path.join(folder, PROJECT_DOCUMENT), JSON.stringify(foldProject('kept', row('kept'), { phaseSurfaces: { kept: { 'builder.step-download': true }, tracked: {} } })));
      delete process.env['JOINS_STORE_DIR'];
      configureProjects([projects]);
      action(folder, root, projects);
    } finally {
      if (saved === undefined) delete process.env[PROJECTS_ENV]; else process.env[PROJECTS_ENV] = saved;
      if (savedStore !== undefined) process.env['JOINS_STORE_DIR'] = savedStore;
      fs.rmSync(projects, { recursive: true, force: true });
    }
  });
}

test('a projects root takes the place of the checkout\'s datasets, each file at the address the Builder asks for', () => {
  withProjects((folder, root) => {
    assert.deepEqual(Object.keys(dsreg.loadRegistry().datasets), ['kept'], 'the tracked dataset is not read');
    const kept = must(dsreg.loadTrackedRegistry().datasets['kept'], 'the kept row');
    assert.equal(JSON.stringify(kept), JSON.stringify(row('kept')), 'the row it folds back to, in the same order: the decision tree is there, no form is');
    assert.equal(dsreg.paths('kept').manifest, path.join(folder, 'model', 'manifest.json'));
    assert.equal(dsreg.paths('kept').derivedFile('bom'), path.join(folder, 'model', 'derived', 'bom.json'));
    assert.equal(dsreg.datasetDocument(root, 'kept', 'sequence'), path.join(folder, 'guide', 'sequence.json'));
    assert.equal(storePaths('kept', root).graph, path.join(folder, 'guide', 'joins', 'graph.json'));
    assert.equal(partFactsDir(root, 'kept'), path.join(folder, 'guide', 'joins'));
    assert.equal(projectFolder(root, 'kept'), path.join(folder, 'model'));
    assert.equal(projectSource('variants/library/other/asset.json'), null, 'an asset the project does not hold is the Builder\'s');
    assert.equal(sourceFile(root, 'variants/_look/_global.json'), path.join(root, 'variants', '_look', '_global.json'));
    for (const address of ['variants/projects/kept/shared.glb', 'variants/projects/kept/derived/bom.json', 'variants/_sequence/kept.json', 'variants/_look/kept.json',
      'variants/_joins/kept/facts.json', 'variants/library/brace/asset.json']) {
      assert.equal(projectAddress(must(projectSource(address), address)), address, address);
    }
    assert.equal(projectAddress(path.join(root, 'core', 'datasets.registry.json')), null);
    assert.throws(() => projectAddress(path.join(folder, PROJECT_DOCUMENT)), /no bundle address names it/);
    assert.equal(JSON.stringify(settingsWithProjects({ version: 1, phaseSurfaces: { tracked: { 'builder.verify': false } }, cfgCameraDir: null })),
      JSON.stringify({ version: 1, phaseSurfaces: { kept: { 'builder.step-download': true } }, cfgCameraDir: null }), 'its own entries in place of every project\'s, where the map was');
  });
});

test('a project document names no file, and a projects root is read whole or refused', () => {
  withProjects((folder, _root, projects) => {
    const document = JSON.parse(fs.readFileSync(path.join(folder, PROJECT_DOCUMENT), 'utf8')) as Dict;
    const refused = (change: Dict, why: RegExp): void => {
      fs.writeFileSync(path.join(folder, PROJECT_DOCUMENT), JSON.stringify({ ...document, ...change }));
      assert.throws(() => projectFolders(), why);
    };
    refused({ registry: { ...(document['registry'] as Dict), lib: 'variants/projects/kept/shared.glb' } }, /registry names files, which the folder holds: lib/);
    refused({ format: 'other' }, /format must be builder-project-v1/);
    refused({ extra: true }, /unknown fields: extra/);
    refused({ settings: { cfgCameraDir: [] } }, /settings may hold only/);
    fs.writeFileSync(path.join(folder, PROJECT_DOCUMENT), JSON.stringify(document));
    fs.cpSync(folder, path.join(projects, 'twin'), { recursive: true });
    assert.throws(() => projectFolders(), /two project folders are dataset kept/);
    fs.rmSync(path.join(projects, 'twin'), { recursive: true });
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'builder-outside-'));
    try {
      fs.rmSync(path.join(folder, 'model', 'shared.glb'));
      fs.writeFileSync(path.join(outside, 'shared.glb'), '');
      fs.symlinkSync(path.join(outside, 'shared.glb'), path.join(folder, 'model', 'shared.glb'));
      assert.throws(() => dsreg.paths('kept'), /registry path leaves its project folder/);
      assert.throws(() => projectFolders([outside]), /holds no project.json/);
    } finally {
      fs.rmSync(outside, { recursive: true, force: true });
    }
    configureProjects([]);
    assert.deepEqual(Object.keys(dsreg.loadRegistry().datasets), ['tracked'], 'without a projects root the checkout\'s own datasets are read');
  });
});

test('the single dataset resolver reads tracked, local and projects registries and enforces containment', () => {
  withRoot(LOCAL, root => {
    assert.deepEqual(Object.keys(datasetRows(root)), ['tracked', 'kept']);
    assert.deepEqual(Object.keys(datasetRows(root, { includeLocal: false })), ['tracked']);
    assert.equal(datasetRow(root, 'kept')?.['project'], 'kept');
    assert.equal(datasetRow(root, 'kept', { includeLocal: false }), null);
    assert.equal(datasetRow(root, 'toString'), null, 'prototype keys never resolve as datasets');
    assert.equal(requireDatasetRow(root, 'tracked')['project'], 'tracked');
    assert.throws(() => requireDatasetRow(root, 'missing'), /dataset missing is not in core\/datasets\.registry\.json \(known: tracked, kept\)/);
    assert.deepEqual(Object.keys((registryDocument(root, { includeLocal: false })['datasets'] as Dict)), ['tracked']);

    const manifest = path.join(root, 'variants', 'projects', 'tracked', 'manifest.json');
    fs.mkdirSync(path.dirname(manifest), { recursive: true });
    fs.writeFileSync(manifest, '{}');
    assert.equal(safeDatasetFile(root, 'tracked', 'manifest', { declaredOnly: true }), manifest);
    assert.equal(safeDatasetFile(root, 'tracked', 'form', { declaredOnly: true }), null, 'undeclared optional field returns null');

    const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'builder-safe-escape-'));
    try {
      const escaped = path.join(outside, 'secret.json');
      fs.writeFileSync(escaped, '{}');
      const link = path.join(root, 'variants', 'projects', 'tracked', 'decision_matrix.json');
      fs.symlinkSync(escaped, link);
      assert.equal(safeDatasetFile(root, 'tracked', 'decisionTree', { declaredOnly: true }), null, 'symlink leaving Builder root is refused');
    } finally {
      fs.rmSync(outside, { recursive: true, force: true });
    }

    const corrupt = fs.mkdtempSync(path.join(os.tmpdir(), 'builder-corrupt-registry-'));
    try {
      fs.mkdirSync(path.join(corrupt, 'core'), { recursive: true });
      fs.writeFileSync(path.join(corrupt, 'core', 'datasets.registry.json'), 'null');
      assert.deepEqual(registryDocument(corrupt), {});
      assert.deepEqual(datasetRows(corrupt), {});
      assert.throws(() => requireDatasetRow(corrupt, 'demo'), /dataset demo is not in core\/datasets\.registry\.json/);
      fs.writeFileSync(path.join(corrupt, 'core', 'datasets.registry.json'), '{"schemaVersion":3,"datasets":{"__proto__":{"project":"bad"}}}');
      const rows = datasetRows(corrupt);
      assert.equal(Object.getPrototypeOf(rows), Object.prototype);
      assert.equal(Object.prototype.hasOwnProperty.call(rows, '__proto__'), true);
    } finally {
      fs.rmSync(corrupt, { recursive: true, force: true });
    }
  });

  withProjects((folder, root) => {
    assert.deepEqual(Object.keys(datasetRows(root)), ['kept']);
    assert.equal(requireDatasetRow(root, 'kept')['project'], 'kept');
    assert.equal(safeDatasetFile(root, 'kept', 'manifest', { declaredOnly: true }), path.join(folder, 'model', 'manifest.json'));
    assert.equal(safeDatasetFile(root, 'kept', 'decisionTree', { declaredOnly: true }), path.join(folder, 'model', 'decision_matrix.json'));
    assert.equal(safeDatasetFile(root, 'kept', 'form', { declaredOnly: true }), null);

    const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'builder-projects-escape-'));
    try {
      fs.rmSync(path.join(folder, 'model', 'manifest.json'));
      fs.writeFileSync(path.join(outside, 'manifest.json'), '{}');
      fs.symlinkSync(path.join(outside, 'manifest.json'), path.join(folder, 'model', 'manifest.json'));
      assert.equal(safeDatasetFile(root, 'kept', 'manifest', { declaredOnly: true }), null, 'symlink leaving project folder is refused');
    } finally {
      fs.rmSync(outside, { recursive: true, force: true });
    }
  });
});

test('project_files helpers: area/folder guards, declares, surface maps, traversal rejection, takeProjectsOption, and sorting', () => {
  assert.equal(dataArea('variants/projects/demo/manifest.json'), 'projects');
  assert.throws(() => dataArea('core/datasets.registry.json'), /is not in variants\//);
  assert.equal(dataFolder('/tmp/b'), path.join('/tmp/b', 'variants'));
  assert.equal(folderName('manifest'), 'manifest.json');
  assert.throws(() => folderName('sequence'), /is an area document/);
  assert.equal(areaFolderRel('sequence'), 'variants/_sequence/');
  assert.throws(() => areaFolderRel('manifest'), /is not an area document/);
  assert.equal(areaFolder('/tmp/b', 'sequence'), path.join('/tmp/b', 'variants', '_sequence'));
  assert.equal(projectFile('/tmp/b', 'demo', row('demo'), 'manifest'), path.join('/tmp/b', 'variants', 'projects', 'demo', 'manifest.json'));

  assert.equal(declares({ derived: { bom: true, provenance: false } }, 'bom'), true);
  assert.equal(declares({ derived: { bom: false } }, 'bom'), false);
  assert.equal(declares({}, 'thumbnail'), false);
  assert.deepEqual(surfaceRegistryFields()['builder.guide'], ['form']);
  assert.deepEqual(surfaceDerivedKeys()['builder.download'], ['provenance']);
  assert.ok((surfaceProjectNames()['builder.step-download'] ?? []).includes('step_seats.json'));
  assert.equal(bundleGlob('bom'), 'variants/projects/*/derived/bom.json');
  assert.ok(shippedAreas('seq').includes('_sequence') && shippedAreas('seq').includes('_look'));
  assert.deepEqual(shippedAreas('dataset'), ['_configure']);

  const savedEnv = process.env[PROJECTS_ENV];
  try {
    configureProjects([]);
    const rest = takeProjectsOption(['--flag', '--projects', '/tmp/p1', 'arg', '--projects', '/tmp/p2', '--projects']);
    assert.deepEqual(rest, ['--flag', 'arg', '--projects']);
    assert.deepEqual(projectsRoots(), [path.resolve('/tmp/p1'), path.resolve('/tmp/p2')]);
    configureProjects([]);
  } finally {
    if (savedEnv === undefined) delete process.env[PROJECTS_ENV];
    else process.env[PROJECTS_ENV] = savedEnv;
  }

  withProjects((folder, _root, projects) => {
    // Path traversal through variants/library/ cannot escape project/assets/.
    assert.equal(projectSource('variants/library/../project.json'), null, 'dot-dot asset segment never escapes assets/');
    assert.equal(projectSource('variants/library/brace/../../project.json'), null, 'nested dot-dot traversal never escapes assets/');
    assert.equal(projectSource('variants/library/./brace/asset.json'), null, 'dot segment is not treated as an asset');

    // A file starting with two dots inside project.folder is still recognized as inside the folder.
    assert.throws(() => projectAddress(path.join(folder, '..notes')), /no bundle address names it/);

    // guide/form.json populates row.form in readerRow.
    fs.writeFileSync(path.join(folder, 'guide', 'form.json'), '{}');
    const keptFolder = must(projectFolders()[0], 'kept project');
    assert.equal(readerRow(keptFolder)['form'], 'variants/_forms/kept.json');

    // Multiple external projects sort deterministically in settingsWithProjects.
    const second = path.join(projects, 'alpha');
    fs.cpSync(folder, second, { recursive: true });
    const doc = JSON.parse(fs.readFileSync(path.join(second, PROJECT_DOCUMENT), 'utf8')) as Dict;
    fs.writeFileSync(path.join(second, PROJECT_DOCUMENT), JSON.stringify({
      ...doc, id: 'alpha', registry: { ...(doc['registry'] as Dict), project: 'alpha', seq: 'alpha' },
      settings: { phaseSurfaces: { 'builder.guide': true } },
    }));
    const merged = settingsWithProjects({ phaseSurfaces: {} })['phaseSurfaces'] as Dict;
    assert.deepEqual(Object.keys(merged), ['alpha', 'kept']);

    // Invalid dataset id and non-object registry in project.json are refused.
    fs.writeFileSync(path.join(second, PROJECT_DOCUMENT), JSON.stringify({ ...doc, id: 'BAD ID' }));
    assert.throws(() => projectFolders(), /id must be a dataset id/);
    fs.writeFileSync(path.join(second, PROJECT_DOCUMENT), JSON.stringify({ ...doc, id: 'alpha', registry: 'nope' }));
    assert.throws(() => projectFolders(), /registry must be an object/);
  });
});

test('local Builder settings add projects and never change a tracked one', () => {
  const merged = mergeLocalBuilderSettings(
    { version: 1, phaseSurfaces: { alpha: { a: true } }, projectsHome: { main: 'x' } },
    { phaseSurfaces: { alpha: { a: false }, 'local-motion': { a: true } }, projectsHome: { main: 'y' } });
  assert.deepEqual(merged['phaseSurfaces'], { alpha: { a: true }, 'local-motion': { a: true } });
  assert.deepEqual(merged['projectsHome'], { main: 'x' }, 'only the per-project maps are merged');
});
