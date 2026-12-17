// Project-local dataset asset ownership and the registry's compare-and-swap writer.
//
// The Python cases raced two
// threads through a patched registry_with_dataset. The TypeScript writer is
// synchronous and its module exports cannot be patched, so the same race is
// staged at the one point it can happen: the other writer (a second
// registration, or an import through the shared file transaction) runs right
// after this writer took its read snapshot, through a spy on fs.readFileSync.
// Failed and followed replacements go through registryHooks.replace.
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { mock, test } from 'node:test';
import * as registry from '../../pipeline/dataset_registry.ts';
import * as writer from '../../pipeline/dataset_registry_write.ts';
import { validateDatasetRegistry } from '../../core/datasets.js';
import * as descriptions from '../../pipeline/refresh_project_descriptions.ts';
import { FileSystemError } from '../../server/errors.ts';
import { replaceFile, resolvePath } from '../../server/files.ts';
import { parseBytes } from '../../server/storage_json.ts';
import { applyFiles, captureTargets } from '../../server/studio_file_transaction.ts';
import { at, must } from '../../server/checked.ts';

type Dict = Record<string, unknown>;
const RAW = Buffer.from('{"schemaVersion":3,"datasets":{}}\n', 'utf8');
const realReadFileSync = fs.readFileSync;

const sha256 = (bytes: Uint8Array): string => crypto.createHash('sha256').update(bytes).digest('hex');
const same = (a: unknown, b: string): boolean => typeof a === 'string' && path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();
const listing = (directory: string, suffix: string): string[] => fs.readdirSync(directory).filter(name => name.endsWith(suffix));

function withFixture(action: (directory: string, target: string) => void): void {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'builder-dataset-registry-'));
  try {
    const target = path.join(directory, 'registry.json');
    fs.writeFileSync(target, RAW);
    action(directory, target);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
}

/** Run `intervene` once, right after the first read of `target` returned its bytes. */
function afterFirstRead<T>(target: string, intervene: () => void, action: () => T): T {
  let fired = false;
  const spy = mock.method(fs, 'readFileSync', function (this: unknown, ...args: unknown[]) {
    const value = (realReadFileSync as (...input: unknown[]) => unknown).apply(fs, args);
    if (!fired && same(args[0], target)) {
      fired = true;
      spy.mock.restore();
      intervene();
    }
    return value;
  });
  try {
    return action();
  } finally {
    spy.mock.restore();
    assert.ok(fired, 'the intervening writer never ran');
  }
}

function withReplaceHook<T>(hook: (source: string, target: string) => void, action: () => T): T {
  const saved = writer.registryHooks.replace;
  writer.registryHooks.replace = hook;
  try {
    return action();
  } finally {
    writer.registryHooks.replace = saved;
  }
}

function registerDataset(name: string, row: unknown, options: { path: string; expectedRev?: string | null }): Dict {
  const [current, original] = registry.loadRegistrySnapshot(options.path);
  const currentRev = sha256(original);
  if (options.expectedRev !== undefined && options.expectedRev !== null && options.expectedRev !== currentRev) {
    throw new registry.DatasetRegistryError('stale registry revision');
  }
  const candidate = registry.registryWithDataset(current, name, row, false);
  const saved = writer.saveRegistry(candidate, original, options.path);
  return { dataset: registry.safeDatasetId(name), ...saved };
}

function register(name: string, target: string, expectedRev: string | null = null): Dict | string {
  try {
    return registerDataset(name, registry.defaultDatasetRow(name), { path: target, expectedRev });
  } catch (error) {
    if (error instanceof registry.DatasetRegistryError) return error.message;
    throw error;
  }
}

test('concurrent registrations preserve the winner', () => {
  assert.equal(registry.registryConfig.REGISTRY_BACKUP_ROOT, null);
  // Both callers start from the same exact revision. This also covers callers
  // without an explicit revision: the read snapshot is the compare-and-swap.
  for (const explicit of [false, true]) {
    withFixture((directory, target) => {
      const expectedRev = explicit ? sha256(RAW) : null;
      let second: Dict | string = '';
      const first = afterFirstRead(target, () => { second = register('second', target, expectedRev); }, () => register('first', target, expectedRev));
      const results = [first, second];
      const winners = results.filter((item): item is Dict => typeof item === 'object');
      assert.equal(winners.length, 1, JSON.stringify(results));
      assert.ok(results.includes('stale registry revision'), JSON.stringify(results));
      const winner = at(winners, 0);
      assert.deepEqual(Object.keys(registry.loadRegistry(target).datasets), [winner.dataset]);
      assert.equal(winner.newRegistryRev, registry.registryRev(target));
      assert.deepEqual(fs.readFileSync(winner.backup as string), RAW);
      assert.equal(listing(directory, '.bak').length, 1);
      assert.deepEqual(listing(directory, '.tmp'), []);
    });
  }
});

test('an import invalidates a prepared registration', () => {
  withFixture((directory, target) => {
    const source = path.join(directory, 'import.json');
    const imported = registry.registryWithDataset(parseBytes(RAW) as registry.Registry, 'imported', registry.defaultDatasetRow('imported'));
    fs.writeFileSync(source, registry.jsonBytes(imported));
    const expected = captureTargets([target]);
    afterFirstRead(target, () => {
      applyFiles([[source, target]], path.join(directory, 'transaction'), { expectedTargets: expected });
    }, () => {
      assert.throws(
        () => registerDataset('registration', registry.defaultDatasetRow('registration'), { path: target }),
        (error: unknown) => error instanceof registry.DatasetRegistryError && error.message.includes('stale registry revision'),
        'registration overwrote an intervening import',
      );
    });
    assert.deepEqual(fs.readFileSync(target), fs.readFileSync(source));
    assert.deepEqual(listing(directory, '.bak'), []);
  });
});

test('a failed replacement preserves the store and the backup history', () => {
  withFixture((directory, target) => {
    withReplaceHook(() => { throw new FileSystemError('replace failed'); }, () => {
      assert.throws(
        () => registerDataset('first', registry.defaultDatasetRow('first'), { path: target }),
        (error: unknown) => error instanceof FileSystemError && String((error as Error).message).includes('replace failed'),
        'replacement should fail',
      );
    });
    assert.deepEqual(fs.readFileSync(target), RAW);
    assert.deepEqual(listing(directory, '.tmp'), []);
    assert.deepEqual(listing(directory, '.bak'), []);
    fs.chmodSync(target, 0o640);
    const first = registerDataset('first', registry.defaultDatasetRow('first'), { path: target });
    const intermediate = fs.readFileSync(target);
    const second = registerDataset('second', registry.defaultDatasetRow('second'), { path: target });
    if (process.platform !== 'win32') assert.equal(fs.statSync(target).mode & 0o777, 0o640, 'a replacement keeps the registry permissions');
    assert.notEqual(first.backup, second.backup);
    assert.deepEqual(fs.readFileSync(first.backup as string), RAW);
    assert.deepEqual(fs.readFileSync(second.backup as string), intermediate);
  });
});

test('receipts bind to the accepted bytes and to the read snapshot', () => {
  withFixture((_directory, target) => {
    const accepted: Buffer[] = [];
    const result = withReplaceHook((source, destination) => {
      const document = registry.loadRegistry(source);
      replaceFile(source, destination);
      accepted.push(fs.readFileSync(destination));
      // Another writer lands immediately after this one.
      const later = registry.registryWithDataset(document, 'later', registry.defaultDatasetRow('later'));
      fs.writeFileSync(destination, registry.jsonBytes(later));
    }, () => registerDataset('first', registry.defaultDatasetRow('first'), { path: target }));
    assert.equal(accepted.length, 1);
    assert.equal(result.newRegistryRev, sha256(at(accepted, 0)));
    assert.notEqual(result.newRegistryRev, registry.registryRev(target));
  });
});

test('the description refresh preserves a concurrent registration', async () => {
  // GitHub is answered in process: the "fetch" is where a concurrent writer
  // can land between the refresh's read snapshot and its write.
  const savedHooks = { ...descriptions.refreshHooks };
  const savedConfig = { ...descriptions.refreshConfig };
  const license = { content: Buffer.from('MIT License\n', 'utf8').toString('base64') };
  try {
    for (const mode of ['dry-run', 'apply', 'concurrent'] as const) {
      const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'builder-dataset-registry-'));
      try {
        const target = path.join(directory, 'registry.json');
        fs.writeFileSync(target, RAW);
        registerDataset('first', { ...registry.defaultDatasetRow('first'), repo: 'example/project', description: 'Old description' }, { path: target });
        const original = fs.readFileSync(target);
        descriptions.refreshConfig.REGISTRY = target;
        descriptions.refreshConfig.ROOT = directory;
        descriptions.refreshHooks.fetchJson = async (url: string) => {
          if (url.endsWith('/license')) return license;
          if (mode === 'concurrent') registerDataset('second', registry.defaultDatasetRow('second'), { path: target });
          return { description: 'New description' };
        };
        const stderr = mock.method(process.stderr, 'write', () => true);
        let code: number;
        try {
          code = await descriptions.main(mode === 'dry-run' ? [] : ['--apply']);
        } finally {
          stderr.mock.restore();
        }
        const errors = stderr.mock.calls.map(call => String(call.arguments[0])).join('');
        const result = registry.loadRegistry(target).datasets;
        if (mode === 'dry-run') {
          assert.equal(code, 0);
          assert.ok(fs.readFileSync(target).equals(original));
        } else if (mode === 'apply') {
          assert.equal(code, 0);
          assert.equal(must(result.first, 'the first dataset row').description, 'New description');
          assert.equal(must(result.first, 'the first dataset row').repoLicense, 'MIT');
        } else {
          assert.equal(code, 1, 'refresh overwrote the concurrent registration');
          assert.match(errors, /stale registry revision/);
          assert.ok('second' in result);
          assert.equal(must(result.first, 'the first dataset row').description, 'Old description');
        }
      } finally {
        fs.rmSync(directory, { recursive: true, force: true });
      }
    }
  } finally {
    Object.assign(descriptions.refreshHooks, savedHooks);
    Object.assign(descriptions.refreshConfig, savedConfig);
  }
});

test('the mesh library and the decision tree are project-local', () => {
  const row = registry.defaultDatasetRow('sample-project');
  const normalized = registry.normalizeDatasetRow('sample-project', row);
  assert.equal(normalized.lib, 'variants/projects/sample-project/shared.glb');
  assert.equal(normalized.matrix, 'variants/projects/sample-project/decision_matrix.json');

  const crossProject = { ...row, lib: 'variants/projects/another-project/shared.glb' };
  assert.throws(() => registry.normalizeDatasetRow('sample-project', crossProject),
    (error: unknown) => error instanceof registry.DatasetRegistryError && error.message.includes('mesh library must be project-local'),
    'cross-project mesh library was accepted');

  const crossProjectMatrix = { ...row, matrix: 'variants/projects/another-project/decision_matrix.json' };
  assert.throws(() => registry.normalizeDatasetRow('sample-project', crossProjectMatrix),
    (error: unknown) => error instanceof registry.DatasetRegistryError && error.message.includes('decision tree must be project-local'),
    'cross-project decision tree was accepted');
});

test('generated names a known generator', () => {
  // A generated project draws its parts from a rule at run time. The field is
  // a closed list: a value no module answers to would boot an empty project.
  const row = registry.defaultDatasetRow('sample-project');
  assert.ok(!('generated' in registry.normalizeDatasetRow('sample-project', row)));
  assert.equal(registry.normalizeDatasetRow('sample-project', { ...row, generated: 'frame' }).generated, 'frame');
  for (const bad of ['panel', '', true, null, ['frame']]) {
    assert.throws(() => registry.normalizeDatasetRow('sample-project', { ...row, generated: bad }),
      (error: unknown) => error instanceof registry.DatasetRegistryError && error.message.includes('generated must be one of: frame'),
      `generated=${JSON.stringify(bad)} was accepted`);
  }
});


test('optional part-name presence validates without changing legacy rows',()=>{
 const base=registry.defaultDatasetRow('sample-project');
 assert.equal(registry.normalizeDatasetRow('sample-project',base).partNames,undefined);
 for(const present of [true,false]){
  assert.equal(registry.normalizeDatasetRow('sample-project',{...base,partNames:present}).partNames,present);
 }
 assert.throws(()=>registry.normalizeDatasetRow('sample-project',{...base,partNames:'false'}),/partNames must be boolean/);
});

test('the Builder and the Node tools accept and refuse the same rows', () => {
  // One row schema (core/dataset-schema.ts): every row below is judged the same by the Builder's
  // reader and by the packager's validator, and a refused row is refused by both for the same reason.
  const base = 'variants/projects/sample/';
  const row = { ...registry.defaultDatasetRow('sample'), projectLabel: 'Sample', label: 'Sample', form: 'variants/_forms/sample.json' };
  const judged = (fields: Dict): [boolean, boolean, string] => {
    const document = { schemaVersion: 3, datasets: { sample: { ...row, ...fields } } };
    const verdict = (check: () => unknown): string => { try { check(); return ''; } catch (error) { return (error as Error).message; } };
    const reader = verdict(() => validateDatasetRegistry(structuredClone(document)));
    const packager = verdict(() => registry.validateRegistry(structuredClone(document)));
    return [!reader, !packager, reader || packager];
  };
  const valid: Dict[] = [
    {},
    { repo: 'example/project', repoLicense: 'MIT', description: 'One line.' },
    { generated: 'frame', compose: { provides: ['example.frame-seat@1'], mounts: [] } },
    { compose: { mounts: ['example.frame-seat@1'] } },
    { partNames: false, stepAdapter: 'part-library', geometry: 'part-library' },
    { printer: { id: 'sample-printer', label: 'Sample printer', role: 'mod', source: 'sample' } },
    { libParts: [base + 'shared.b.glb'], modelChunks: { [base + 'preview.glb']: [base + 'preview.a.glb', base + 'preview.b.glb'] } },
    { modelChunks: { [base + 'hardware.glb']: [base + 'hardware.a.glb'] } },
    { sceneLibraries: [`variants/library/sample-asset/shared.${'0'.repeat(64)}.glb`] },
  ];
  for (const fields of valid) assert.deepEqual(judged(fields).slice(0, 2), [true, true], JSON.stringify(fields) + ' ' + judged(fields)[2]);
  const invalid: [Dict, RegExp][] = [
    [{ seats: base + 'seats.json' }, /unknown fields: seats/],
    [{ obsolete: true }, /unknown fields: obsolete/],
    [{ lib: 'variants/projects/other/shared.glb' }, /mesh library must be project-local/],
    [{ matrix: 'variants/projects/other/decision_matrix.json' }, /decision tree must be project-local/],
    [{ libParts: ['variants/projects/other/shared.b.glb'] }, /mesh library parts must be project-local/],
    [{ modelChunks: { [base + 'preview.glb']: [] } }, /a model and its addressed files/],
    [{ sceneLibraries: ['variants/library/sample-asset/shared.glb'] }, /sceneLibraries must name content-addressed/],
    [{ partNames: 'false' }, /partNames must be boolean/],
    [{ instanced: false }, /instanced must be true/],
    [{ generated: 'unknown' }, /generated must be one of: frame/],
    [{ repo: 'no-slash' }, /repo must be owner\/name/],
    [{ repoLicense: 'two\nlines' }, /repoLicense must be one short line/],
    [{ description: 'x'.repeat(201) }, /description longer than 200/],
    [{ compose: { provides: ['example.frame-seat@1'] } }, /compose.provides needs a generator/],
    [{ compose: { partners: ['stand'] } }, /compose has unknown fields/],
    [{ printer: { id: 'sample-printer', label: 'Sample printer', role: 'stand' } }, /printer.role must be one of/],
    [{ derived: { bom: 'yes' } }, /derived.bom must be boolean/],
  ];
  for (const [fields, reason] of invalid) {
    const [reader, packager, message] = judged(fields);
    assert.deepEqual([reader, packager], [false, false], `${JSON.stringify(fields)} was accepted by one side`);
    assert.match(message, reason);
  }
  const twoLabels = { schemaVersion: 3, datasets: { sample: row, second: { ...row, label: 'Second', projectLabel: 'Another' } } };
  assert.throws(() => validateDatasetRegistry(structuredClone(twoLabels)), /projectLabel disagrees within project sample/);
  assert.throws(() => registry.validateRegistry(structuredClone(twoLabels)), /projectLabel disagrees within project sample/);
});

test('dataset registry helpers validate ids, labels, derived maps, file kinds, updates, and report paths', () => {
  assert.equal(registry.safeDatasetId(' Demo-One '), 'demo-one');
  for (const bad of ['', '   ', '-lead', 'bad_id', null]) {
    assert.throws(() => registry.safeDatasetId(bad), err => err instanceof registry.DatasetRegistryError && /dataset id must match/.test(err.message));
  }

  const titled = registry.defaultDatasetRow('alpha-two');
  assert.equal(titled.label, 'Alpha Two');
  assert.equal(titled.projectLabel, 'Alpha Two');
  assert.equal(registry.defaultDatasetRow('alpha-two', '   ').label, 'Alpha Two');
  assert.equal(registry.defaultDatasetRow('alpha-two', '  Custom Name  ').label, 'Custom Name');
  assert.equal(registry.jsonBytes({ note: 'hé' }).toString('utf8'), '{\n  "note": "hé"\n}\n');

  assert.throws(() => registry.normalizeDerived(null), /derived must be an object/);
  assert.throws(() => registry.normalizeDerived({ z: true, a: false }), /unknown derived keys: a, z/);
  const derivedMap = registry.normalizeDerived({ bom: true });
  assert.equal(derivedMap.bom, true);
  assert.equal(derivedMap.provenance, false);

  assert.throws(() => registry.normalizeDatasetRow('demo', null), /dataset row must be an object/);
  const minimal = registry.normalizeDatasetRow('demo', { label: '  Demo Label  ', projectLabel: '  Demo Project  ', seq: '  demo  ' });
  assert.equal(minimal.label, 'Demo Label');
  assert.equal(minimal.projectLabel, 'Demo Project');
  assert.equal(minimal.seq, 'demo');
  assert.equal(minimal.instanced, true);
  for (const field of ['projectLabel', 'label', 'seq'] as const) {
    assert.throws(() => registry.normalizeDatasetRow('demo', { ...minimal, [field]: '   ' }), new RegExp(`demo: missing ${field}`));
    assert.throws(() => registry.normalizeDatasetRow('demo', { ...minimal, [field]: 123 }), new RegExp(`demo: missing ${field}`));
  }
  assert.throws(() => registry.normalizeDatasetRow('demo', { ...minimal, form: '../outside.json' }), /demo: invalid path field form/);
  assert.throws(() => registry.normalizeDatasetRow('demo', { ...minimal, form: 99 }), /demo: invalid path field form/);

  assert.throws(() => registry.validateRegistry(null), /registry root must be an object/);
  assert.throws(() => registry.validateRegistry({ schemaVersion: 2, datasets: {} }), /schemaVersion must be 3/);
  assert.throws(() => registry.validateRegistry({ schemaVersion: 3, datasets: [] }), /registry\.datasets must be an object/);
  assert.throws(() => registry.validateRegistry({ schemaVersion: 3, datasets: { Sample: registry.defaultDatasetRow('sample') } }), /dataset key is not normalized: Sample/);

  const baseReg: registry.Registry = { schemaVersion: 3, datasets: { sample: registry.defaultDatasetRow('sample') } };
  assert.equal(registry.validateRegistry(baseReg), true);
  assert.deepEqual(registry.datasetIds(baseReg), ['sample']);
  assert.equal(registry.resolveDatasetId('SAMPLE', baseReg), 'sample');
  assert.throws(() => registry.resolveDatasetId('missing', baseReg), /unknown dataset: missing/);
  assert.throws(() => registry.registryWithDataset(baseReg, 'sample', registry.defaultDatasetRow('sample'), false), /dataset already exists: sample/);
  const updated = registry.registryWithDataset(baseReg, 'sample', { ...registry.defaultDatasetRow('sample'), label: 'Updated' }, true);
  assert.equal(must(updated.datasets.sample, 'updated row').label, 'Updated');

  const p = registry.paths('sample', updated);
  assert.equal(p.derived.bom, true);
  assert.equal(p.derived.provenance, true);
  assert.throws(() => p.derivedFile('ghost'), /sample: unknown derived artifact ghost/);
  assert.equal(registry.datasetFile(p, 'manifest'), p.manifest);
  assert.equal(registry.datasetFile(p, 'meshLibrary'), p.glb);
  assert.equal(registry.datasetFile(p, 'appearances'), p.appearances);
  assert.equal(registry.datasetFile(p, 'decisionTree'), p.matrix);
  assert.equal(registry.datasetFile(p, 'form'), null);
  assert.equal(registry.datasetFile(p, 'bom'), p.derivedFile('bom'));
  assert.equal(registry.datasetFile(p, 'materialBindings'), path.join(p.root, 'material_bindings.json'));
  assert.equal(registry.datasetFile(p, 'sequence'), null);
  const noBomReg: registry.Registry = { schemaVersion: 3, datasets: { sample: { ...registry.defaultDatasetRow('sample'), derived: { bom: false } } } };
  assert.equal(registry.datasetFile(registry.paths('sample', noBomReg), 'bom'), null);

  const missingFile = path.join(os.tmpdir(), `missing-registry-${process.pid}-${Date.now()}.json`);
  assert.equal(registry.registryRev(missingFile), '');
  assert.equal(path.basename(registry.localRegistryPath(missingFile)), registry.LOCAL_REGISTRY_NAME);
  assert.equal(registry.pathForReport(path.join(registry.registryConfig.BUILDER_ROOT, 'core', 'datasets.registry.json')), 'core/datasets.registry.json');
  const outsidePath = path.resolve(os.tmpdir(), 'outside-report-target.json');
  assert.equal(registry.pathForReport(outsidePath), resolvePath(outsidePath).split(path.sep).join('/'));
});

test('link names share one namespace with former names and project ids', () => {
  const row = (id: string) => registry.defaultDatasetRow(id, id);
  const a1 = { ...row('a1'), slug: 'desk', previousSlugs: ['table'] };
  const doc = (other: Dict) => ({ schemaVersion: 3, datasets: { a1, b2: { ...row('b2'), ...other } } });
  for (const validate of [registry.validateRegistry, validateDatasetRegistry]) {
    assert.equal(validate(doc({})), true);
    for (const slug of ['desk', 'table', 'a1']) assert.throws(() => validate(doc({ slug })), /link.*a1.*b2/);
    assert.throws(() => validate(doc({ previousSlugs: ['desk'] })), /link.*a1.*b2/);
    for (const fields of [{ slug: '' }, { slug: 'a+b' }, { previousSlugs: 'desk' }, { previousSlugs: ['a/b'] }])
      assert.throws(() => validate(doc(fields)), /slug/i);
  }
  assert.throws(() => registry.validateRegistry({ schemaVersion: 3, datasets: { a1, other: { ...a1, slug: 'seat' } } }), /disagrees/);
});
