// The deployed Builder bundle carries a project's files as the Builder reads
// them: its runtime closure, its card, compact JSON and rebound provenance.
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import * as dsreg from '../../pipeline/dataset_registry.ts';
import * as packager from '../../pipeline/package_builder_deploy.ts';
import * as refreshDerivedData from '../../pipeline/refresh_derived_data.ts';
import { rglob } from '../../pipeline/builder_bundle_files.ts';
import { THREE_SERVED } from '../../pipeline/three_package.ts';
import { LIBRARY_PART_NAMES_ENV, STANDARD_COMPONENTS_ENV } from '../../pipeline/standard_components.ts';
import { LIBRARY_PART_NAMES } from '../../core/dataset-schema.ts';
import { got, must } from '../../server/checked.ts';
import { resolvePath } from '../../server/files.ts';

const HERE = packager.packagerConfig.ROOT;
const DATASET = 'alpha';
const BASE = `variants/projects/${DATASET}/`;

// The shipped documents, with the fields the tests read typed.
interface Provenance { sources: { geometry: { path: string } } }
interface Payload { bytes: unknown; assets: unknown }

function writeJson(target: string, value: unknown): void {
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, JSON.stringify(value, null, 2) + '\n');
}

function temporary(action: (directory: string) => void | Promise<void>): () => Promise<void> {
  return async () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'builder-project-files-'));
    try {
      await action(directory);
    } finally {
      fs.rmSync(directory, { recursive: true, force: true });
    }
  };
}

/** Rebind the packager's and the registry's Builder root, as the Python tests patched ROOT. */
async function withRoot<T>(root: string, action: () => T | Promise<T>): Promise<T> {
  const packagerRoot = packager.packagerConfig.ROOT, registryRoot = dsreg.registryConfig.BUILDER_ROOT;
  packager.packagerConfig.ROOT = root;
  dsreg.registryConfig.BUILDER_ROOT = root;
  try {
    return await action();
  } finally {
    packager.packagerConfig.ROOT = packagerRoot;
    dsreg.registryConfig.BUILDER_ROOT = registryRoot;
  }
}

test('the runtime closure retains lazy, worker and classic dependencies', temporary(async root => {
  const files: Record<string, string> = {
    'builder.html': '<script type="importmap">{"imports":{"three":"./vendor/three/three.module.js","three/addons/":"./vendor/three/addons/"}}</script>'
      + '<script src="/assets/classic.js" defer></script><script type="module" src="./builder/main.js"></script><script type="module">import "./inline.js";</script>',
    'assets/classic.js': 'globalThis.ready = true;',
    'inline.js': 'export const inline = true;',
    'builder/main.js': `// import './fake.js';
                    const prose = "import './not-code.js'";
                    export { value } from './reexport.js';
                    import('./lazy.js');
                    new Worker(new URL('./worker.js', import.meta.url), {type:'module'});
                    import 'three'; import 'three/addons/helper.js';`,
    'builder/reexport.js': 'export const value = 1;',
    'builder/lazy.js': 'import "./reexport.js";',
    'builder/worker.js': 'import "./worker-only.js";',
    'builder/worker-only.js': 'import "./worker.js";',
    'vendor/three/three.module.js': '',
    'vendor/three/addons/helper.js': '',
    'core/editor-only.js': 'export const editor = true;',
    'core/studio.css': 'body { color: white }',
    'assets/license.txt': 'third party license',
  };
  for (const [name, text] of Object.entries(files)) {
    const target = path.join(root, name);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, text);
  }
  const closure = packager.runtimeClosure(root);
  const expected = new Set(Object.keys(files).filter(name => name.endsWith('.js') && name !== 'core/editor-only.js'));
  assert.deepEqual(new Set(closure.files as string[]), expected);
  const violations: string[] = [];
  packager.verifyClosure(root, violations);
  assert.deepEqual(violations, ['unreachable runtime module: core/editor-only.js']);
  const out = path.join(root, 'out');
  await withRoot(root, () => {
    for (const directory of ['core', 'assets']) packager.copyRuntimeTree(path.join(root, directory), out, directory, null, null, expected);
  });
  assert.ok(!fs.existsSync(path.join(out, 'core/editor-only.js')));
  for (const name of ['core/studio.css', 'assets/license.txt', 'assets/classic.js']) {
    assert.deepEqual(fs.readFileSync(path.join(out, name)), fs.readFileSync(path.join(root, name)));
  }
}));

test('the runtime closure refuses missing or undeclared dependencies', temporary(root => {
  fs.writeFileSync(path.join(root, 'builder.html'), '<script type="module" src="./main.js"></script>');
  for (const [code, error] of [
    ['import "./missing.js";', 'ENOENT'],
    ['import "unmapped-package";', 'unsupported bare import'],
    ['import(choice);', 'undeclared computed import'],
    ['new Worker(workerUrl);', 'undeclared worker'],
    ['import "../outside.js";', 'escapes bundle'],
    ['export const = 1;', 'invalid JavaScript'],
  ] as const) {
    fs.writeFileSync(path.join(root, 'main.js'), code);
    assert.throws(() => packager.runtimeClosure(root), (thrown: unknown) => thrown instanceof Error && thrown.name === 'OperationError' && thrown.message.includes(error), code);
  }
}));

test('the real runtime closure keeps downloads', () => {
  const closure = packager.runtimeClosure(HERE, false, THREE_SERVED);
  const files = new Set(closure.files as string[]);
  for (const name of ['core/step-assembly/worker.js', 'core/step-assembly/assembler.js', 'assets/vendor/jszip-3.10.1.min.js',
    'assets/vendor/qrcode-1.5.4.mjs', 'builder/introduction-surface.js', 'assets/monolith-ui-primitives.js', 'assets/package/checklist.js']) {
    assert.ok(files.has(name), name);
  }
  assert.deepEqual(
    [...(closure.computedImports as { file: string; expression: string }[])].sort((a, b) => a.file.localeCompare(b.file)),
    [
      { file: 'core/datasets.js', expression: 'NODE_REGISTRY' },
      { file: 'core/project-plugins.js', expression: 'moduleUrl' },
      { file: 'core/step-assembly/kernel.js', expression: 'options.moduleUrl' },
      { file: 'vendor/three/addons/libs/meshopt_decoder.module.js', expression: 'new Worker(url)' },
    ],
  );
});

test('provenance checks the source before rebinding to the shipped bytes', temporary(async directory => {
  const root = path.join(directory, 'source'), out = path.join(directory, 'bundle');
  const project = path.join(root, BASE);
  const row = { project: DATASET, seq: DATASET, base: BASE, manifest: BASE + 'manifest.json', lib: BASE + 'shared.glb',
    appearances: BASE + 'appearances.json', derivedDir: BASE + 'derived/', derived: { bom: true, provenance: true } };
  const registry = { datasets: { [DATASET]: row } } as unknown as dsreg.Registry;
  await withRoot(root, async () => {
    const paths = dsreg.paths(DATASET, registry);
    const manifest = { main: { parts: ['one', 'two'].map(id => ({ occId: id, geomId: id, name: id, comp: id, path: 'Root+' + id })) } };
    writeJson(paths.manifest, manifest);
    writeJson(path.join(project, 'face_groups.json'), { groups: [] });
    writeJson(paths.derivedFile('bom'), refreshDerivedData.bomDocument(manifest));
    fs.writeFileSync(paths.glb, 'original geometry');
    const artifacts = new Map(['bom', 'provenance'].map(name => [name, paths.derivedFile(name)]));
    const originalProvenance = refreshDerivedData.provenanceDocument(DATASET, { manifestPath: paths.manifest, glbPath: paths.glb, artifacts });
    writeJson(got(artifacts, 'provenance'), originalProvenance);
    const originals = new Map(rglob(project).filter(item => fs.statSync(item).isFile()).map(item => [resolvePath(item), fs.readFileSync(item)]));
    const sourceHashes = packager.validateSourceProvenance(registry);
    for (const item of originals.keys()) packager.copy(item, out, null, sourceHashes.get(item) ?? null);
    const shipped = new Map([...artifacts].map(([name, item]) => [name, path.join(out, packager.rel(item))]));
    const shippedManifest = path.join(out, packager.rel(paths.manifest)), shippedGlb = path.join(out, packager.rel(paths.glb));
    fs.writeFileSync(shippedGlb, 'quantized geometry');
    assert.ok(refreshDerivedData.validateGenerated(DATASET, { manifestPath: shippedManifest, glbPath: shippedGlb, artifacts: shipped, validateContent: new Set() }).length);
    packager.rebuildDerivedProvenance(out, registry);
    assert.deepEqual(refreshDerivedData.validateGenerated(DATASET, { manifestPath: shippedManifest, glbPath: shippedGlb, artifacts: shipped, validateContent: new Set() }), []);
    const shippedProvenance = JSON.parse(fs.readFileSync(got(shipped, 'provenance'), 'utf8')) as Provenance;
    // refresh_derived_data.ts names a path outside its own Builder root by its
    // full path (the Python test could rebind that root), so compare the tail.
    assert.ok(String(shippedProvenance.sources.geometry.path).endsWith(BASE + 'shared.glb'), shippedProvenance.sources.geometry.path);
    for (const [item, original] of originals) assert.deepEqual(fs.readFileSync(item), original);
    const faceGroups = resolvePath(path.join(project, 'face_groups.json'));
    fs.unlinkSync(faceGroups);
    assert.throws(() => packager.validateSourceProvenance(registry), /invalid source provenance.*presence mismatch/);
    fs.writeFileSync(faceGroups, got(originals, faceGroups));
    // A replacement between validation and copying must fail even if it is
    // valid JSON or otherwise valid geometry.
    for (const [item, replacement] of [[paths.manifest, '{}\n'], [paths.glb, 'new geometry']] as const) {
      fs.writeFileSync(item, replacement);
      assert.throws(() => packager.copy(item, out, null, sourceHashes.get(item) ?? null), /source changed after provenance validation/);
      if (item.endsWith('.json')) assert.throws(() => packager.copyDataJson(item, out, sourceHashes.get(item) ?? null), /source changed after provenance validation/);
      fs.writeFileSync(item, got(originals, item));
    }
    // The rules of the parts list changed, and the list was not made again.
    const rules = path.join(project, 'bom_rules.json');
    writeJson(rules, { version: 1, ignoreComponents: ['two'], aliases: {} });
    const listOnly = { datasets: { [DATASET]: { ...row, derived: { bom: true, provenance: false } } } } as unknown as dsreg.Registry;
    for (const asked of [registry, listOnly]) assert.throws(() => packager.validateSourceProvenance(asked), /invalid source provenance.*BOM does not match manifest/, 'also when the site ships no provenance');
    fs.unlinkSync(rules);
    packager.validateSourceProvenance(registry);
    const pinned = packager.validateSourceProvenance(listOnly).get(paths.derivedFile('bom'));
    assert.equal(pinned, refreshDerivedData.sha256(paths.derivedFile('bom')), 'the list that was checked is the one that ships');
    fs.writeFileSync(got(artifacts, 'bom'), '{}\n');
    assert.throws(() => packager.validateSourceProvenance(registry), /invalid source provenance.*hash missing for bom/);
  });
}));

test('generated and copied JSON are compact without changing sources', temporary(async directory => {
  const value = { label: 'Műhely / 中文', text: 'line one\nline two', values: [null, true, -1.25, { part: 'a b' }] };
  const root = path.join(directory, 'source');
  const source = path.join(root, 'data.json');
  writeJson(source, value);
  const original = fs.readFileSync(source);
  const out = path.join(directory, 'bundle');
  await withRoot(root, () => {
    packager.copy(source, out);
    packager.writeJson(path.join(out, 'generated.json'), value);
  });
  assert.deepEqual(fs.readFileSync(source), original);
  for (const name of ['data.json', 'generated.json']) {
    const encoded = fs.readFileSync(path.join(out, name));
    assert.deepEqual(JSON.parse(encoded.toString('utf8')), value);
    assert.ok(encoded.length < original.length);
    assert.equal(encoded.toString('latin1').split('\n').length - 1, 1);
    assert.ok(!encoded.includes(0x0d));
  }
}));

test('payload and manifest describe compact final bytes', temporary(async directory => {
  const root = path.join(directory, 'source');
  const project = path.join(root, BASE);
  const out = path.join(directory, 'bundle');
  writeJson(path.join(project, 'manifest.json'), { parts: Array.from({ length: 10 }, (_v, i) => ({ name: 'part ' + i, position: [1, 2, 3] })) });
  const original = fs.readFileSync(path.join(project, 'manifest.json'));
  const row = { project: DATASET, seq: DATASET, base: BASE, manifest: BASE + 'manifest.json', lib: BASE + 'shared.glb',
    appearances: BASE + 'appearances.json', derivedDir: BASE + 'derived/', derived: {} };
  const registry = { datasets: { [DATASET]: row } } as unknown as dsreg.Registry;
  await withRoot(root, () => {
    const paths = dsreg.paths(DATASET, registry);
    packager.copy(paths.manifest, out);
    packager.writePayloadSidecars(out, registry);
    const payload = JSON.parse(fs.readFileSync(path.join(out, BASE, 'payload.json'), 'utf8')) as Payload;
    const final = fs.readFileSync(path.join(out, BASE, 'manifest.json'));
    assert.ok(final.length < original.length);
    assert.equal(payload.bytes, final.length);
    assert.deepEqual(payload.assets, [{ path: BASE + 'manifest.json', bytes: final.length }]);
    const manifestRow = must(packager.manifest(out).find(item => item.path === BASE + 'manifest.json'), 'the manifest row');
    assert.equal(manifestRow.size, final.length);
    assert.equal(manifestRow.sha256, crypto.createHash('sha256').update(final).digest('hex'));
    assert.deepEqual(fs.readFileSync(paths.manifest), original);
  });
}));

/** The fixture DatasetPaths the Python suite patched dsreg.paths to return: no matrix, no form. */
function fixturePaths(project: string, row: Record<string, unknown>): dsreg.DatasetPaths {
  return new dsreg.DatasetPaths({
    id: DATASET, row: row as dsreg.Registry['datasets'][string], root: project,
    manifest: path.join(project, 'manifest.json'), glb: path.join(project, 'shared.glb'),
    matrix: null, form: null, appearances: path.join(project, 'appearances.json'), derivedDir: path.join(project, 'derived'),
  });
}

async function withPaths<T>(fixture: dsreg.DatasetPaths, action: () => T | Promise<T>): Promise<T> {
  const original = packager.packagerHooks.datasetPaths;
  packager.packagerHooks.datasetPaths = () => fixture;
  try {
    return await action();
  } finally {
    packager.packagerHooks.datasetPaths = original;
  }
}

const ROW = { project: DATASET, seq: DATASET, base: BASE, manifest: BASE + 'manifest.json', lib: BASE + 'shared.glb',
  appearances: BASE + 'appearances.json', derivedDir: BASE + 'derived/', derived: { bom: true, provenance: true } };
const REGISTRY = { datasets: { [DATASET]: ROW } } as unknown as dsreg.Registry;
const projectDir = (root: string): string => path.join(root, 'variants', 'projects', DATASET);

/** The fixture project, written once: its geometry is `glb`. */
function writeProject(root: string, glb = 'glb'): void {
  const project = projectDir(root);
  writeJson(path.join(project, 'manifest.json'), { project: DATASET });
  fs.writeFileSync(path.join(project, 'shared.glb'), glb);
  writeJson(path.join(project, 'appearances.json'), { materials: [] });
  writeJson(path.join(project, 'derived', 'bom.json'), { items: [] });
  writeJson(path.join(project, 'derived', 'provenance.json'), { sources: [] });
}

async function run(root: string, sourceHashes: packager.SourceHashes | null = null): Promise<string[]> {
  if (!fs.existsSync(projectDir(root))) writeProject(root);
  return withRoot(root, () => withPaths(fixturePaths(projectDir(root), ROW), () => packager.copyProjectData(path.join(root, 'out'), REGISTRY, { sourceHashes, bundleSettings: {} })));
}

test('face groups cannot appear or disappear after validation', temporary(async root => {
  const faceGroups = path.join(root, BASE, 'face_groups.json');
  const validated = new packager.PathMap<string | null>();
  validated.set(faceGroups, 'validated digest');
  await assert.rejects(run(root, validated), /source changed after provenance validation.*presence/);
  writeJson(faceGroups, { groups: [] });
  const absent = new packager.PathMap<string | null>();
  absent.set(faceGroups, null);
  await assert.rejects(run(root, absent), /source changed after provenance validation.*presence/);
}));

test('the bundle carries the shared component library names only when the site turns them on', temporary(async root => {
  const out = path.join(root, 'out'), names = path.join(out, ...LIBRARY_PART_NAMES.split('/'));
  const saved = process.env[STANDARD_COMPONENTS_ENV], savedSwitch = process.env[LIBRARY_PART_NAMES_ENV], library = path.join(root, 'library');
  try {
    process.env[STANDARD_COMPONENTS_ENV] = library;
    delete process.env[LIBRARY_PART_NAMES_ENV];
    writeJson(path.join(library, 'catalogue.json'), { parts: { 'part-a': { name: 'Part A', partNumber: 'PA-1' } } });
    assert.ok(!(await run(root)).includes(LIBRARY_PART_NAMES));
    assert.ok(!fs.existsSync(names), 'a library alone adds nothing while the site leaves the switch off');
    process.env[LIBRARY_PART_NAMES_ENV] = '1';
    assert.ok((await run(root)).includes(LIBRARY_PART_NAMES));
    assert.deepEqual(JSON.parse(fs.readFileSync(names, 'utf8')), { version: 1, names: { 'PA-1': 'Part A', 'Part A': 'Part A' } });
    fs.rmSync(out, { recursive: true, force: true });
    fs.rmSync(path.join(library, 'catalogue.json'));
    assert.ok(!(await run(root)).includes(LIBRARY_PART_NAMES), 'switched on without a library catalogue nothing is added');
  } finally {
    if (saved === undefined) delete process.env[STANDARD_COMPONENTS_ENV]; else process.env[STANDARD_COMPONENTS_ENV] = saved;
    if (savedSwitch === undefined) delete process.env[LIBRARY_PART_NAMES_ENV]; else process.env[LIBRARY_PART_NAMES_ENV] = savedSwitch;
  }
}));

// A project's card is the capture its record proves was made from what the bundle ships (pipeline/package_builder_deploy.ts
// placeCards). `jpeg` stands for a capture or a photo: the packager reads only bytes and records.
const jpeg = (body: string): Buffer => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), Buffer.from(body), Buffer.from([0xff, 0xd9])]);
const sha = (bytes: Buffer): string => crypto.createHash('sha256').update(bytes).digest('hex');

// The Builder's own files the packager copies beside the project data, written under `runtime/` and copied into each
// fresh bundle: the card page, the code it runs, a plugin, the version stamp and another project's data.
const PAGE = (head = ''): string => `<!doctype html><html><head>${head}<script>document.documentElement.classList.add('ready')</script></head>`
  + '<body><h1>Builder</h1><script type="importmap">{"imports":{"three":"./vendor/three/three.module.js"}}</script><script type="module" src="./builder/main.js"></script></body></html>';
const PLUGINS = (...modules: string[]): string => `<script type="application/json" id="builder-plugins">${JSON.stringify({ version: 1, modules })}</script>`;
const RUNTIME: Record<string, string> = {
  'builder.html': PAGE(), 'builder/main.js': 'import "../core/scene.js";', 'core/scene.js': 'scene', 'core/camera.js': 'camera',
  'vendor/three/three.module.js': 'three', 'assets/environments/studio.hdr': 'light', 'plugins/glow/index.js': 'glow', 'plugins/edge/index.js': 'edge',
  'builder-version.json': '{"commit":"0000000"}', 'variants/projects/other/notes.txt': 'another project',
};

function writeRuntime(root: string, files: Record<string, string>): void {
  for (const [name, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, 'runtime', name)), { recursive: true });
    fs.writeFileSync(path.join(root, 'runtime', name), text);
  }
}

/** Package the fixture into a fresh bundle and place its card: where it came from, and the bytes the bundle holds. */
async function packagedCard(root: string, store: string | null): Promise<{ placed: packager.CardPlacement; card: Buffer | null }> {
  fs.rmSync(path.join(root, 'out'), { recursive: true, force: true });
  const copied = await run(root);
  assert.ok(!copied.includes(BASE + 'thumbnail.jpg'), 'a picture in the project folder is never copied as it stands');
  if (!fs.existsSync(path.join(root, 'runtime'))) writeRuntime(root, RUNTIME);
  fs.cpSync(path.join(root, 'runtime'), path.join(root, 'out'), { recursive: true });
  const placed = await withRoot(root, () => withPaths(fixturePaths(projectDir(root), ROW), () => packager.placeCards(path.join(root, 'out'), REGISTRY, {}, store)));
  const card = path.join(root, 'out', BASE, 'thumbnail.jpg');
  return { placed: got(new Map(Object.entries(placed)), DATASET), card: fs.existsSync(card) ? fs.readFileSync(card) : null };
}

/** What the site build's capture writes for a project with no proven card (scripts/frames/project_cards.ts). */
function storeCapture(store: string, inputs: string, image: Buffer): void {
  fs.mkdirSync(path.join(store, DATASET), { recursive: true });
  fs.writeFileSync(path.join(store, DATASET, `${inputs}.jpg`), image);
  writeJson(path.join(store, DATASET, `${inputs}.json`), { dataset: DATASET, config: 'A', inputs, image: sha(image), capturedAt: '2026-12-03T00:00:00Z' });
}

test('a project whose geometry changes gets a new packaged card', temporary(async root => {
  const store = path.join(root, 'cards');
  writeProject(root, 'first geometry');
  const before = await packagedCard(root, store);
  assert.equal(before.placed.from, null, 'nothing captured yet');
  storeCapture(store, before.placed.inputs, jpeg('capture of the first geometry'));
  assert.deepEqual((await packagedCard(root, store)).card, jpeg('capture of the first geometry'));
  writeProject(root, 'moved part');
  const moved = await packagedCard(root, store);
  assert.notEqual(moved.placed.inputs, before.placed.inputs, 'the geometry is part of what the card is drawn from');
  assert.deepEqual([moved.placed.from, moved.card], [null, null], 'the capture of the old geometry is not its card');
  storeCapture(store, moved.placed.inputs, jpeg('capture of the moved part'));
  const after = await packagedCard(root, store);
  assert.deepEqual([after.placed.from, after.card], ['store', jpeg('capture of the moved part')]);
}));

test('an unchanged project keeps its card byte for byte', temporary(async root => {
  const store = path.join(root, 'cards');
  writeProject(root);
  const { placed } = await packagedCard(root, null);
  storeCapture(store, placed.inputs, jpeg('capture'));
  const first = await packagedCard(root, store), second = await packagedCard(root, store);
  assert.deepEqual([second.placed.inputs, second.card], [first.placed.inputs, first.card]);
  // Kept beside the project with its record, the same capture ships with no store at all.
  fs.copyFileSync(path.join(store, DATASET, `${placed.inputs}.jpg`), path.join(projectDir(root), 'thumbnail.jpg'));
  fs.copyFileSync(path.join(store, DATASET, `${placed.inputs}.json`), path.join(projectDir(root), 'thumbnail.json'));
  const own = await packagedCard(root, null);
  assert.deepEqual([own.placed.from, own.card], ['project', first.card]);
}));

test('a supplied photo is never packaged as the card', temporary(async root => {
  writeProject(root);
  const photo = jpeg('phone photo'), picture = path.join(projectDir(root), 'thumbnail.jpg'), record = path.join(projectDir(root), 'thumbnail.json');
  fs.writeFileSync(picture, photo);
  const { placed } = await packagedCard(root, null);
  for (const proof of [null, { rev: 9, capturedAt: '2026-09-03T00:00:00Z', dataset: DATASET, config: 'A' },
    { dataset: DATASET, config: 'A', inputs: placed.inputs, image: sha(jpeg('the capture it replaced')), capturedAt: '2026-12-03T00:00:00Z' }]) {
    if (proof) writeJson(record, proof); else fs.rmSync(record, { force: true });
    const packaged = await packagedCard(root, null);
    assert.deepEqual([packaged.placed.from, packaged.card], [null, null], JSON.stringify(proof));
  }
}));

test('a project whose thumbnail is out of date is marked stale and left out until a fresh capture replaces it', temporary(async root => {
  writeProject(root, 'first geometry');
  const { placed } = await packagedCard(root, null), earlier = jpeg('capture of the first geometry');
  fs.writeFileSync(path.join(projectDir(root), 'thumbnail.jpg'), earlier);
  writeJson(path.join(projectDir(root), 'thumbnail.json'), { dataset: DATASET, config: 'A', inputs: placed.inputs, image: sha(earlier), capturedAt: '2026-12-03T00:00:00Z' });
  assert.equal((await packagedCard(root, null)).placed.from, 'project');
  writeProject(root, 'moved part');
  const moved = await packagedCard(root, null);
  assert.deepEqual([moved.placed.from, moved.card], ['stale', null], 'an outdated thumbnail is never copied into the bundle');
  await withRoot(root, () => withPaths(fixturePaths(projectDir(root), ROW), () => packager.writePayloadSidecars(path.join(root, 'out'), REGISTRY)));
  const stalePayload = JSON.parse(fs.readFileSync(path.join(root, 'out', BASE, 'payload.json'), 'utf8')) as { assets: { path: string }[] };
  assert.ok(!stalePayload.assets.some(item => item.path.endsWith('thumbnail.jpg')), 'an outdated thumbnail is absent from payload bytes');
  const store = path.join(root, 'cards'), fresh = jpeg('capture of the moved part');
  storeCapture(store, moved.placed.inputs, fresh);
  const replaced = await packagedCard(root, store);
  assert.deepEqual([replaced.placed, replaced.card], [{ ...moved.placed, from: 'store' }, fresh]);
  await withRoot(root, () => withPaths(fixturePaths(projectDir(root), ROW), () => packager.writePayloadSidecars(path.join(root, 'out'), REGISTRY)));
  const freshPayload = JSON.parse(fs.readFileSync(path.join(root, 'out', BASE, 'payload.json'), 'utf8')) as { assets: { path: string }[] };
  assert.ok(freshPayload.assets.some(item => item.path.endsWith('thumbnail.jpg')), 'a current thumbnail is counted in payload bytes');
}));

test('a card drawn by other Builder code gets a new inputs key, and unrelated edits keep it', temporary(async root => {
  const store = path.join(root, 'cards'), earlier = jpeg('capture by the first scene code');
  writeProject(root);
  const { placed } = await packagedCard(root, null);
  storeCapture(store, placed.inputs, earlier);
  writeRuntime(root, { 'builder-version.json': '{"commit":"1111111"}', 'builder.html': PAGE().replace('<h1>Builder</h1>', '<h1>Builder site</h1>'),
    'variants/projects/other/notes.txt': 'another project, edited' });
  const unrelated = await packagedCard(root, store);
  assert.deepEqual([unrelated.placed.inputs, unrelated.placed.from, unrelated.card], [placed.inputs, 'store', earlier], 'page text, the version stamp and other data change nothing');
  const keys = new Set([placed.inputs]);
  for (const [file, text] of [['core/scene.js', 'scene, new lights'], ['core/camera.js', 'camera, new framing'], ['assets/environments/studio.hdr', 'warmer light'],
    ['builder.html', PAGE().replace('</body>', '<script type="module" src="./core/camera.js"></script></body>')]] as const) {
    writeRuntime(root, { [file]: text });
    const changed = await packagedCard(root, store);
    assert.ok(!keys.has(changed.placed.inputs), `${file} is part of what the card is drawn from, so its capture gets a file name of its own`);
    keys.add(changed.placed.inputs);
    assert.deepEqual([changed.placed.from, changed.card], [null, null]);
    const fresh = jpeg(`capture after ${file} changed`);
    storeCapture(store, changed.placed.inputs, fresh);
    const again = await packagedCard(root, store), repeat = await packagedCard(root, store);
    assert.deepEqual([again.placed.from, again.card, repeat.placed.inputs, repeat.card], ['store', fresh, changed.placed.inputs, fresh], 'the fresh capture holds while nothing changes');
  }
}));

test('a card captured before its inputs named the Builder code is drawn again, from the store or the project folder', temporary(async root => {
  const store = path.join(root, 'cards'), earlier = jpeg('capture keyed by data and settings alone');
  writeProject(root);
  const { placed } = await packagedCard(root, null);
  const old = sha(Buffer.from('an inputs key from before'));
  const record = { dataset: DATASET, config: 'A', inputs: old, image: sha(earlier), capturedAt: '2026-12-03T00:00:00Z' };
  fs.mkdirSync(path.join(store, DATASET), { recursive: true });
  fs.writeFileSync(path.join(store, DATASET, `${old}.jpg`), earlier);
  writeJson(path.join(store, DATASET, `${old}.json`), record);
  fs.writeFileSync(path.join(projectDir(root), 'thumbnail.jpg'), earlier);
  writeJson(path.join(projectDir(root), 'thumbnail.json'), record);
  const packaged = await packagedCard(root, store);
  assert.deepEqual([packaged.placed.inputs, packaged.placed.from, packaged.card], [placed.inputs, 'stale', null]);
  const fresh = jpeg('capture keyed by the code too');
  storeCapture(store, placed.inputs, fresh);
  assert.deepEqual((await packagedCard(root, store)).card, fresh);
  fs.copyFileSync(path.join(store, DATASET, `${placed.inputs}.jpg`), path.join(projectDir(root), 'thumbnail.jpg'));
  fs.copyFileSync(path.join(store, DATASET, `${placed.inputs}.json`), path.join(projectDir(root), 'thumbnail.json'));
  const own = await packagedCard(root, null);
  assert.deepEqual([own.placed.from, own.card], ['project', fresh], 'kept in the project folder, it ships with no store');
}));

test('the browser plugins a card page loads, their bytes and their order are part of its inputs', temporary(async root => {
  const store = path.join(root, 'cards'), plain = jpeg('capture with no plugin'), glowing = jpeg('capture with glow');
  writeProject(root);
  const none = (await packagedCard(root, null)).placed.inputs;
  storeCapture(store, none, plain);
  writeRuntime(root, { 'builder.html': PAGE(PLUGINS('./plugins/glow/index.js')) });
  const glow = (await packagedCard(root, store)).placed;
  storeCapture(store, glow.inputs, glowing);
  writeRuntime(root, { 'plugins/glow/index.js': 'glow, brighter' });
  const brighter = (await packagedCard(root, store)).placed;
  writeRuntime(root, { 'plugins/glow/index.js': 'glow', 'builder.html': PAGE(PLUGINS('./plugins/glow/index.js', './plugins/edge/index.js')) });
  const both = (await packagedCard(root, store)).placed.inputs;
  writeRuntime(root, { 'builder.html': PAGE(PLUGINS('./plugins/edge/index.js', './plugins/glow/index.js')) });
  const swapped = (await packagedCard(root, store)).placed.inputs;
  assert.equal(new Set([none, glow.inputs, brighter.inputs, both, swapped]).size, 5, 'activating a plugin, changing its module, adding another or reordering them');
  assert.deepEqual([glow.from, brighter.from], [null, null]);
  writeRuntime(root, { 'builder.html': PAGE() });
  const off = await packagedCard(root, store);
  assert.deepEqual([off.placed.inputs, off.placed.from, off.card], [none, 'store', plain], 'with the plugins off again, the capture without them holds');
  writeRuntime(root, { 'builder.html': PAGE(PLUGINS('./plugins/glow/index.js')) });
  assert.deepEqual((await packagedCard(root, store)).card, glowing, 'and the capture with glow holds when it is back');
}));

test('the packaged global look is the one the authoring server serves, with or without a site material list', temporary(async root => {
  const { MATERIALS_ENV } = await import('../../server/project_files.ts');
  const { siteGlobalLook } = await import('../../server/global_look.ts');
  const look = path.join(root, 'variants', '_look', '_global.json'), shipped = path.join(root, 'out', 'variants', '_look', '_global.json');
  writeJson(look, { version: 2, _rev: 1, exposure: 1, env: 1, light: {}, lightV: 10, matV: 7, mats: { 'n:kept': { color: [1, 1, 1], metal: 0, rough: 0.5 } }, materialNames: {} });
  const saved = process.env[MATERIALS_ENV];
  try {
    delete process.env[MATERIALS_ENV];
    await run(root);
    const plain = JSON.parse(fs.readFileSync(shipped, 'utf8')) as unknown;
    assert.deepEqual(plain, JSON.parse(fs.readFileSync(look, 'utf8')), 'without a list the look file ships as it is');
    const list = path.join(root, 'shared', 'materials.json');
    writeJson(list, { materials: { 'finish-a': { name: 'Finish A', finish: { color: [0.1, 0.2, 0.3], metal: 0, rough: 0.8, opacity: 1 } } } });
    process.env[MATERIALS_ENV] = list;
    await run(root);
    const listed = JSON.parse(fs.readFileSync(shipped, 'utf8')) as { mats: Record<string, unknown> };
    assert.deepEqual(listed, JSON.parse(JSON.stringify(siteGlobalLook(root, () => ({})))));
    assert.deepEqual(listed.mats['n:finish-a'], { color: [0.1, 0.2, 0.3], metal: 0, rough: 0.8, opacity: 1 });
  } finally {
    if (saved === undefined) delete process.env[MATERIALS_ENV]; else process.env[MATERIALS_ENV] = saved;
  }
}));
