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
import { configureProjects, projectsRoots } from '../../server/project_files.ts';
import { ENCLOSURE_DIR } from '../fixtures/enclosure/folder.support.ts';
import { writeProject } from '../project_folder.support.ts';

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
/** The model files of the synthetic enclosure project, which a project folder borrows. */
const FIXTURE = path.join(ENCLOSURE_DIR, 'model');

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

function withProject(folder: string, files: Dict, action: () => void): void {
  const saved = projectsRoots();
  try {
    configureProjects([writeProject(folder, 'sample-project', files)]);
    action();
  } finally {
    configureProjects(saved);
  }
}
function withSyntheticDataset(root: string, action: (registry: dsreg.Registry, paths: dsreg.DatasetPaths) => void): void {
  const manifest = { assembly: { parts: [{
    occId: 'occ_sample', geomId: 'geom_sample', componentId: 'component_sample',
    sourcePath: 'root/sample:1', path: 'root/sample:1', comp: 'sample_part', m: IDENTITY, c: [0, 0, 0],
  }] } };
  withProject(root, { 'model/manifest.json': manifest, 'model/shared.glb': 'synthetic geometry', 'model/appearances.json': {}, 'model/decision_matrix.json': { axes: [], rows: [] } }, () => {
    const registry = dsreg.loadRegistry(), paths = dsreg.paths('sample-project', registry);
    const generated = derived.generateDatasetArtifacts('sample-project', { row: paths.row, manifestPath: paths.manifest, glbPath: paths.glb, outputDir: paths.derivedDir });
    assert.deepEqual(new Set(generated.keys()), new Set(['bom', 'provenance']));
    action(registry, paths);
  });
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
  const folder = path.join(root, 'sample-project');
  withProject(folder, {}, () => {
    const issues = (): Dict[] => native.checkAll().issues as Dict[], codes = (): unknown[] => issues().map(row => row.code);
    assert.deepEqual(codes(), ['missing_input', 'missing_input', 'missing_input']);
    assert.equal(issues()[0]?.path, path.join(fs.realpathSync(folder), 'model', 'manifest.json').split(path.sep).join('/'), 'the report names the file it misses');
    fs.mkdirSync(path.join(folder, 'model'));
    for (const name of ['manifest.json', 'shared.glb', 'appearances.json']) fs.copyFileSync(path.join(FIXTURE, name), path.join(folder, 'model', name));
    assert.deepEqual(codes().filter(code => code === 'missing_derived'), ['missing_derived', 'missing_derived']);
  });
}));

test('no project at all is valid', () => {
  const saved = projectsRoots();
  configureProjects([]);
  try { assert.deepEqual(native.checkAll(), { ok: true, datasets: [], issues: [] }); }
  finally { configureProjects(saved); }
});

test('Configure option descriptions must match decision_matrix options and follow text hygiene', () => withTemp('builder-option-copy-', root => {
  withSyntheticDataset(root, (registry, paths) => {
    const matrixPath = path.join(paths.root, 'decision_matrix.json');
    const copyPath = path.join(root, 'guide', 'copy.json');
    const writeCopy = (records: Record<string, unknown>) => {
      fs.mkdirSync(path.dirname(copyPath), { recursive: true });
      fs.writeFileSync(copyPath, JSON.stringify({ version: 1, _rev: 1, records }, null, 2) + '\n');
    };
    fs.writeFileSync(matrixPath, JSON.stringify({
      axes: [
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
    assert.deepEqual(native.validateDataset('sample-project', registry), [], 'an empty body written on purpose passes');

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
    const copyPath = path.join(root, 'guide', 'copy.json');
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
