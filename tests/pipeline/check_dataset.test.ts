// Synthetic checks for the promoted-dataset contract and native identities.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import * as conformance from '../../pipeline/check_dataset_conformance.ts';
import * as native from '../../pipeline/check_dataset_native.ts';
import * as dsreg from '../../pipeline/dataset_registry.ts';
import * as derived from '../../pipeline/refresh_derived_data.ts';
import { at } from '../../server/checked.ts';
import { PROJECTS_ENV, PROJECT_DOCUMENT, configureProjects, foldProject } from '../../server/project_files.ts';

type Dict = Record<string, unknown>;
/** The glTF keys this fixture writes. */
interface GltfDoc {
  asset: { version: string }; scene: number; scenes: [{ nodes: number[] }];
  nodes: { name: string; mesh: number }[]; meshes: Dict[]; accessors: Dict[];
  bufferViews: Dict[]; buffers: { byteLength: number }[];
}
/** The manifest keys the tests delete. */
interface ManifestDoc { assembly: { parts: { occId?: string; geomId?: string }[] } }
/** The generated-member summary a conformance report carries. */
interface GlbSummary { generatedMembers: { geometries: number } }

const IDENTITY = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
/** The engine's synthetic enclosure project, whose model files a project folder borrows. */
const FIXTURE = path.join(import.meta.dirname, '..', 'fixtures', 'enclosure', 'projects', 'enclosure');

/** A GLB with one triangle mesh per name, each on a node of the same name. */
function writeMeshesGlb(target: string, names: string[]): void {
  const document: GltfDoc = { asset: { version: '2.0' }, scene: 0, scenes: [{ nodes: [] }], nodes: [], meshes: [], accessors: [], bufferViews: [], buffers: [] };
  const chunks: Buffer[] = [];
  let length = 0;
  names.forEach(name => {
    const positions = Buffer.alloc(36);
    [0, 0, 0, 10, 0, 0, 0, 20, 30].forEach((value, k) => positions.writeFloatLE(value, k * 4));
    document.bufferViews.push({ buffer: 0, byteOffset: length, byteLength: 36 });
    chunks.push(positions);
    length += 36;
    document.accessors.push({ bufferView: document.bufferViews.length - 1, componentType: 5126, count: 3, type: 'VEC3', min: [0, 0, 0], max: [10, 20, 30] });
    document.meshes.push({ name, primitives: [{ attributes: { POSITION: document.accessors.length - 1 } }] });
    document.nodes.push({ name, mesh: document.meshes.length - 1 });
    document.scenes[0].nodes.push(document.nodes.length - 1);
  });
  const binary = Buffer.concat(chunks);
  document.buffers.push({ byteLength: binary.length });
  let json = Buffer.from(JSON.stringify(document), 'utf8');
  json = Buffer.concat([json, Buffer.alloc((4 - json.length % 4) % 4, 0x20)]);
  const chunk = (kind: number, body: Buffer): Buffer => {
    const head = Buffer.alloc(8);
    head.writeUInt32LE(body.length, 0);
    head.writeUInt32LE(kind, 4);
    return Buffer.concat([head, body]);
  };
  const header = Buffer.alloc(12);
  header.write('glTF', 0, 'latin1');
  header.writeUInt32LE(2, 4);
  header.writeUInt32LE(12 + 8 + json.length + 8 + binary.length, 8);
  fs.writeFileSync(target, Buffer.concat([header, chunk(0x4e4f534a, json), chunk(0x004e4942, binary)]));
}

function writeFixture(root: string, component = 'sample_part', geometryName = 'sample_part'): conformance.DatasetPaths {
  fs.mkdirSync(root, { recursive: true });
  writeMeshesGlb(path.join(root, 'shared.glb'), [geometryName]);
  const manifest = { assembly: { parts: [{
    occId: 'occ_sample', geomId: 'geom_sample', componentId: 'component_sample',
    sourcePath: 'root/sample:1', path: 'root/sample:1', comp: component, m: IDENTITY, c: [0, 0, 0],
  }] } };
  fs.writeFileSync(path.join(root, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
  return { label: 'sample-project', root, manifest: path.join(root, 'manifest.json'), glb: path.join(root, 'shared.glb') };
}

function withTemp(prefix: string, action: (root: string) => void): void {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  try {
    action(root);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

test('a conforming fixture passes', () => withTemp('builder-conformance-', root => {
  const report = conformance.checkDataset(writeFixture(root));
  assert.equal(report.ok, true, JSON.stringify(report));
  assert.equal(report.parts, 1);
  assert.equal(report.components, 1);
}));

test('missing identity and geometry fail', () => withTemp('builder-conformance-', root => {
  const paths = writeFixture(root, 'missing_part');
  const document = JSON.parse(fs.readFileSync(paths.manifest, 'utf8')) as ManifestDoc;
  delete at(document.assembly.parts, 0).occId;
  fs.writeFileSync(paths.manifest, JSON.stringify(document));
  const codes = new Set((conformance.checkDataset(paths).issues as Dict[]).map(issue => issue.code));
  assert.ok(codes.has('occurrence-id'));
  assert.ok(codes.has('component-geometry-missing'));
}));

test('component names use the Builder sanitizer', () => withTemp('builder-conformance-', root => {
  const report = conformance.checkDataset(writeFixture(root, 'heater duct - 100W', 'heater_duct_100W'));
  assert.equal(report.ok, true, JSON.stringify(report));
}));

test('generated members resolve through their cache', () => withTemp('builder-conformance-', root => {
  // A generated member has no mesh in the project GLB. Its geometry is the
  // derived member cache, found under derived/ or named explicitly.
  const paths = writeFixture(root, '_EX-2020-370', 'unrelated_part');
  assert.equal(conformance.checkDataset(paths).ok, false);
  fs.mkdirSync(path.join(root, 'derived'));
  writeMeshesGlb(path.join(root, 'derived', conformance.MEMBER_CACHE_NAME), ['EX_2020_370--0']);
  const report = conformance.checkDataset(paths);
  assert.equal(report.ok, true, JSON.stringify(report));
  assert.equal((report.glb_summary as GlbSummary).generatedMembers.geometries, 1);
  const elsewhere = path.join(root, 'elsewhere.glb');
  fs.renameSync(path.join(root, 'derived', conformance.MEMBER_CACHE_NAME), elsewhere);
  assert.equal(conformance.checkDataset(paths).ok, false);
  assert.equal(conformance.checkDataset({ ...paths, members: elsewhere }).ok, true);
}));

function withSyntheticDataset(root: string, action: (registry: dsreg.Registry, paths: dsreg.DatasetPaths) => void): void {
  const saved = { ...dsreg.registryConfig };
  try {
    dsreg.registryConfig.BUILDER_ROOT = root;
    dsreg.registryConfig.REGISTRY_PATH = path.join(root, 'core', 'datasets.registry.json');
    const row = dsreg.defaultDatasetRow('sample-project');
    const registry = { schemaVersion: 3, datasets: { 'sample-project': row } } as unknown as dsreg.Registry;
    fs.mkdirSync(path.dirname(dsreg.registryConfig.REGISTRY_PATH), { recursive: true });
    fs.writeFileSync(dsreg.registryConfig.REGISTRY_PATH, JSON.stringify(registry, null, 2) + '\n');
    const paths = dsreg.paths('sample-project', registry);
    fs.mkdirSync(paths.root, { recursive: true });
    const manifest = { assembly: { parts: [{
      occId: 'occ_sample', geomId: 'geom_sample', componentId: 'component_sample',
      sourcePath: 'root/sample:1', path: 'root/sample:1', comp: 'sample_part', m: IDENTITY, c: [0, 0, 0],
    }] } };
    fs.writeFileSync(paths.manifest, JSON.stringify(manifest, null, 2) + '\n');
    fs.writeFileSync(paths.glb, 'synthetic geometry');
    fs.writeFileSync(paths.appearances, '{}\n');
    const generated = derived.generateDatasetArtifacts('sample-project', {
      row, manifestPath: paths.manifest, glbPath: paths.glb, outputDir: paths.derivedDir,
    });
    assert.deepEqual(new Set(generated.keys()), new Set(['bom', 'provenance']));
    action(registry, paths);
  } finally {
    Object.assign(dsreg.registryConfig, saved);
  }
}

test('native identities pass, and a missing identity fails', () => withTemp('builder-native-', root => {
  withSyntheticDataset(root, (registry, paths) => {
    const report = native.checkAll();
    assert.equal(report.ok, true, JSON.stringify(report));
    const document = JSON.parse(fs.readFileSync(paths.manifest, 'utf8')) as ManifestDoc;
    delete at(document.assembly.parts, 0).geomId;
    fs.writeFileSync(paths.manifest, JSON.stringify(document));
    assert.ok(native.validateDataset('sample-project', registry).some(issue => issue.code === 'manifest_identity'));
  });
}));

test('a project folder outside the checkout reports its missing files instead of failing', () => withTemp('builder-native-external-', root => {
  const saved = { ...dsreg.registryConfig }, savedProjects = process.env[PROJECTS_ENV];
  try {
    dsreg.registryConfig.BUILDER_ROOT = path.join(root, 'checkout');
    const folder = path.join(root, 'projects', 'sample-project');
    fs.mkdirSync(path.join(folder, 'model'), { recursive: true });
    fs.writeFileSync(path.join(folder, PROJECT_DOCUMENT), JSON.stringify(foldProject('sample-project', dsreg.defaultDatasetRow('sample-project'), {})));
    configureProjects([path.join(root, 'projects')]);
    const issues = (): Dict[] => native.checkAll().issues as Dict[], codes = (): unknown[] => issues().map(row => row.code);
    assert.deepEqual(codes(), ['missing_input', 'missing_input', 'missing_input']);
    assert.equal(issues()[0]?.path, path.join(fs.realpathSync(folder), 'model', 'manifest.json').split(path.sep).join('/'), 'the report names the file it misses');
    for (const name of ['manifest.json', 'shared.glb', 'appearances.json']) fs.copyFileSync(path.join(FIXTURE, name), path.join(folder, 'model', name));
    assert.deepEqual(codes().filter(code => code === 'missing_derived'), ['missing_derived', 'missing_derived']);
  } finally {
    Object.assign(dsreg.registryConfig, saved);
    if (savedProjects === undefined) delete process.env[PROJECTS_ENV]; else process.env[PROJECTS_ENV] = savedProjects;
  }
}));

test('an empty registry is valid', () => withTemp('builder-native-empty-', root => {
  const saved = dsreg.registryConfig.REGISTRY_PATH;
  try {
    dsreg.registryConfig.REGISTRY_PATH = path.join(root, 'datasets.registry.json');
    fs.writeFileSync(dsreg.registryConfig.REGISTRY_PATH, '{"schemaVersion":3,"datasets":{}}\n');
    assert.deepEqual(native.checkAll(), { ok: true, datasets: [], issues: [] });
  } finally {
    dsreg.registryConfig.REGISTRY_PATH = saved;
  }
}));

test('Configure option descriptions must match decision_matrix options and follow text hygiene', () => withTemp('builder-option-copy-', root => {
  withSyntheticDataset(root, (registry, paths) => {
    const matrixPath = path.join(paths.root, 'decision_matrix.json');
    const copyPath = path.join(root, 'variants', '_builder_copy', 'sample-project.json');
    const writeCopy = (records: Record<string, unknown>) => {
      fs.mkdirSync(path.dirname(copyPath), { recursive: true });
      fs.writeFileSync(copyPath, JSON.stringify({ version: 1, _rev: 1, records }, null, 2) + '\n');
    };
    fs.writeFileSync(matrixPath, JSON.stringify({
      axes: [
        { id: 'with_part', values: [{ code: 'Y' }, { code: 'N' }] },
        { id: 'mode', values: [{ code: 'A' }, { code: 'B' }] },
      ],
      rows: [],
    }));
    assert.deepEqual(native.validateDataset('sample-project', registry).map(row => row.code), ['missing_option_copy']);

    writeCopy({
      'builder.page.configure': { intro: 'Preserved non-option copy.' },
      'config.option.mode.A': { body: 'First option.' },
      'config.option.mode.B': { body: '' },
    });
    assert.deepEqual(native.validateDataset('sample-project', registry), [], 'explicit empty body and ignored with_* axis pass');

    writeCopy({
      'config.option.mode.A': { body: `First ${String.fromCodePoint(0x2013)} option.` },
      'config.option.mode.B': { body: 'Second; option.' },
      'config.option.mode.OLD': { body: 'Removed option.' },
    });
    assert.deepEqual(
      native.validateDataset('sample-project', registry).map(row => row.code).sort(),
      ['option_copy_hygiene', 'option_copy_hygiene', 'stale_option_copy'],
    );

    writeCopy({
      'config.option.mode.A': { body: `First ${String.fromCodePoint(0x2014)} option.` },
      'config.option.mode.B': { note: 'no body field' },
    });
    assert.deepEqual(
      native.validateDataset('sample-project', registry).map(row => row.code).sort(),
      ['missing_option_copy', 'option_copy_hygiene'],
    );

    fs.writeFileSync(copyPath, '{"version":1}\n');
    assert.deepEqual(native.validateDataset('sample-project', registry).map(row => row.code), ['invalid_option_copy']);
    fs.writeFileSync(copyPath, '{not json\n');
    assert.deepEqual(native.validateDataset('sample-project', registry).map(row => row.code), ['invalid_option_copy']);
  });
}));

test('size-keyed choices need no Configure description, and an ordinary axis named size still does', () => withTemp('builder-option-copy-size-', root => {
  withSyntheticDataset(root, (registry, paths) => {
    const matrixPath = path.join(paths.root, 'decision_matrix.json');
    const copyPath = path.join(root, 'variants', '_builder_copy', 'sample-project.json');
    const writeMatrix = (size: Dict) => fs.writeFileSync(matrixPath, JSON.stringify({ axes: [{ id: 'mode', values: [{ code: 'A' }] }, size], rows: [] }));
    const writeCopy = (records: Record<string, unknown>) => {
      fs.mkdirSync(path.dirname(copyPath), { recursive: true });
      fs.writeFileSync(copyPath, JSON.stringify({ version: 1, _rev: 1, records }, null, 2) + '\n');
    };
    const codes = () => native.validateDataset('sample-project', registry).map(row => `${String(row.code)} ${String(row.key)}`).sort();
    const sizes = [{ code: '250X250' }, { code: '300X300' }];

    writeMatrix({ id: 'size', fromDimensions: ['span_x', 'span_y'], values: sizes });
    writeCopy({ 'config.option.mode.A': { body: 'Approved text.' } });
    assert.deepEqual(codes(), [], 'Configure sets a size-keyed axis from the size fields and lists none of its choices');
    writeCopy({ 'config.option.mode.A': { body: 'Approved text.' }, 'config.option.size.250X250': { body: 'Never shown.' } });
    assert.deepEqual(codes(), ['stale_option_copy config.option.size.250X250'], 'a description for a choice Configure never lists is stale');

    writeMatrix({ id: 'size', values: sizes });
    assert.deepEqual(codes(), ['missing_option_copy config.option.size.300X300'], 'an ordinary axis named size is a Configure choice');
    writeMatrix({ id: 'size', fromDimensions: [], values: sizes });
    assert.deepEqual(codes(), ['missing_option_copy config.option.size.300X300'], 'an empty fromDimensions keys nothing');
  });
}));
