// Clean-room rehearsal for the empty registry and the first synthetic import.
//
// Covered here: an atomic install that restores its first target when a later
// replacement fails, a clean room whose empty registry lists its intake and
// passes the dataset-native check, and the whole import contract on a STEP
// box: a green import and its promotion, a re-import that keeps the occurrence
// ids and the authored appearances, the changed-output and stale-registry
// refusals, and the two rollbacks back to an empty registry. The import cases
// need the cached STEP kernel and are skipped without it
// (node scripts/cache-step-kernel.ts).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import * as conformance from '../../pipeline/check_dataset_conformance.ts';
import * as native from '../../pipeline/check_dataset_native.ts';
import * as dsreg from '../../pipeline/dataset_registry.ts';
import { kernelFixture } from '../../scripts/cache-step-kernel.ts';
import { FileSystemError } from '../../server/errors.ts';
import { resolvePath } from '../../server/files.ts';
import { dumps, parse } from '../../server/storage_json.ts';
import * as fileTransaction from '../../server/studio_file_transaction.ts';
import * as builderImport from '../../server/studio_import.ts';
import { CleanRoom, runGreenImport, writeBoxStep } from '../server/import_clean_room.support.ts';
import { must } from '../../server/checked.ts';

type Dict = Record<string, unknown>;
interface ManifestDoc { [assembly: string]: { parts: { occId: string }[] } }
interface ImportFileRow { target: string; source: string }

const KERNEL_MISSING = kernelFixture().missing.length > 0;

function withDirectory(prefix: string, action: (root: string) => void): void {
  const root = resolvePath(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
  try {
    action(root);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

test('a failed replacement restores the targets already installed', () => {
  withDirectory('builder-clean-room-', root => {
    const write = (name: string, text: string): string => {
      const target = path.join(root, name);
      fs.writeFileSync(target, text, 'utf8');
      return target;
    };
    const sourceA = write('atomic-source-a.txt', 'new-a');
    const sourceB = write('atomic-source-b.txt', 'new-b');
    const targetA = write('atomic-target-a.txt', 'old-a');
    const targetB = path.join(root, 'atomic-target-b.txt');
    const original = fileTransaction.transactionHooks.copyReplace;
    let calls = 0;
    fileTransaction.transactionHooks.copyReplace = (source, target) => {
      calls += 1;
      if (calls === 2) throw new FileSystemError('synthetic replacement failure');
      original(source, target);
    };
    try {
      assert.throws(() => fileTransaction.applyFiles([[sourceA, targetA], [sourceB, targetB]], path.join(root, 'atomic-transaction'), {
        expectedTargets: fileTransaction.captureTargets([targetA, targetB]),
      }), (error: unknown) => error instanceof FileSystemError && error.message === 'synthetic replacement failure');
    } finally {
      fileTransaction.transactionHooks.copyReplace = original;
    }
    assert.equal(fs.readFileSync(targetA, 'utf8'), 'old-a');
    assert.equal(fs.existsSync(targetB), false);
  });
});

test('a clean room lists its intake, has no datasets and passes the dataset-native check', () => {
  withDirectory('builder-clean-room-', root => {
    fs.mkdirSync(path.join(root, 'core'), { recursive: true });
    fs.mkdirSync(path.join(root, 'pipeline', '_intake'), { recursive: true });
    fs.mkdirSync(path.join(root, 'variants'), { recursive: true });
    const registryPath = path.join(root, 'core', 'datasets.registry.json');
    fs.writeFileSync(registryPath, '{\n  "schemaVersion": 3,\n  "datasets": {}\n}\n', 'utf8');
    const savedImport = { ...builderImport.importConfig };
    const savedRegistry = { ...dsreg.registryConfig };
    Object.assign(builderImport.importConfig, {
      BUILDER_DIR: root,
      INTAKE_ROOT: path.join(root, 'pipeline', '_intake'),
      VARIANTS_DIR: path.join(root, 'variants'),
      TRANSACTION_ROOT: path.join(root, 'variants', '.transactions'),
      TRANSACTION_INDEX: path.join(root, 'variants', '.transactions', 'index.json'),
    });
    dsreg.registryConfig.BUILDER_ROOT = root;
    dsreg.registryConfig.REGISTRY_PATH = registryPath;
    builderImport.resetForTests();
    try {
      const intake = path.join(builderImport.importConfig.INTAKE_ROOT, 'sample-project');
      fs.mkdirSync(intake);
      fs.writeFileSync(path.join(intake, 'sample.step'), 'ISO-10303-21;\nEND-ISO-10303-21;\n', 'utf8');
      fs.mkdirSync(path.join(builderImport.importConfig.INTAKE_ROOT, '.hidden'));
      assert.deepEqual(builderImport.listIntake().map(item => item.dataset), ['sample-project']);
      assert.deepEqual(dsreg.datasetIds(), []);
      const report = native.checkAll();
      assert.equal(report.ok, true);
      assert.deepEqual(report.datasets, []);
    } finally {
      Object.assign(builderImport.importConfig, savedImport);
      Object.assign(dsreg.registryConfig, savedRegistry);
      builderImport.resetForTests();
    }
  });
});

function occurrenceIds(target: string): string[] {
  const manifest = parse(fs.readFileSync(target, 'utf8')) as ManifestDoc;
  return Object.values(manifest).flatMap(entry => entry.parts.map(part => part.occId));
}

function readAppearances(target: string): unknown {
  return parse(fs.readFileSync(target, 'utf8'));
}

function refused(action: () => unknown, pattern: RegExp): void {
  assert.throws(action, (error: unknown) => error instanceof builderImport.ImportRefusedError && pattern.test(error.message));
}

test('a synthetic import promotes, re-imports, refuses stale outputs and rolls back to an empty registry',
  { skip: KERNEL_MISSING ? 'no STEP kernel cached (node scripts/cache-step-kernel.ts)' : false }, async t => {
    const room = new CleanRoom('builder-clean-room-');
    try {
      const dataset = 'sample-project';
      const intake = path.join(builderImport.importConfig.INTAKE_ROOT, dataset);
      fs.mkdirSync(intake, { recursive: true });
      await writeBoxStep(path.join(intake, 'sample.step'));
      assert.deepEqual(builderImport.listIntake().map(item => item.dataset), [dataset]);
      assert.deepEqual(dsreg.datasetIds(), []);

      const preservedAppearances = { Box: 'Steel - Satin' };
      let firstRecord: Dict = {};
      let secondRecord: Dict = {};
      let firstIds: string[] = [];

      await t.test('the first green import promotes a conformant project', async () => {
        const firstJob = await runGreenImport(dataset);
        firstRecord = builderImport.promote(dataset, firstJob.job_id);
        const paths = dsreg.paths(dataset);
        firstIds = occurrenceIds(paths.manifest);
        assert.ok(firstIds.length && firstIds.length === new Set(firstIds).size);
        assert.ok(fs.existsSync(paths.glb) && fs.existsSync(paths.appearances));
        fs.writeFileSync(paths.appearances, dumps(preservedAppearances) + '\n', 'utf8');
        assert.equal(native.checkAll().ok, true);
        const report = conformance.checkDataset(conformance.resolveDataset(dataset), conformance.loadProfile());
        assert.equal(report.ok, true, JSON.stringify(report, null, 2));
      });

      await t.test('a re-import keeps the occurrence ids and the authored appearances', async () => {
        const secondJob = await runGreenImport(dataset);
        const secondWork = builderImport.storedPath(secondJob.work_dir);
        assert.deepEqual(occurrenceIds(path.join(secondWork, 'manifest.json')), firstIds);
        const actualHashes = builderImport.importInternals.jobOutputHashes(secondWork);
        assert.deepEqual(parse(dumps(actualHashes)), parse(dumps(secondJob.output_hashes)));
        secondRecord = builderImport.promote(dataset, secondJob.job_id);
        assert.deepEqual(readAppearances(dsreg.paths(dataset).appearances), preservedAppearances);
      });

      await t.test('a gate output changed after verification is not promoted', async () => {
        const changedJob = await runGreenImport(dataset);
        const manifest = path.join(builderImport.storedPath(changedJob.work_dir), 'manifest.json');
        fs.writeFileSync(manifest, fs.readFileSync(manifest, 'utf8') + '\n', 'utf8');
        refused(() => builderImport.promote(dataset, changedJob.job_id), /outputs changed/);
      });

      await t.test('a job started on an older registry revision is not promoted', async () => {
        const staleJob = await runGreenImport(dataset);
        const registryBytes = fs.readFileSync(dsreg.registryConfig.REGISTRY_PATH);
        fs.writeFileSync(dsreg.registryConfig.REGISTRY_PATH, Buffer.concat([registryBytes, Buffer.from(' ')]));
        try {
          refused(() => builderImport.promote(dataset, staleJob.job_id), /registry changed/);
        } finally {
          fs.writeFileSync(dsreg.registryConfig.REGISTRY_PATH, registryBytes);
        }
      });

      await t.test('rollbacks restore the first import, then the empty registry', () => {
        const paths = dsreg.paths(dataset);
        builderImport.rollback(secondRecord.record_id as string);
        assert.deepEqual(occurrenceIds(dsreg.paths(dataset).manifest), firstIds);
        // The appearance authored after the first import is newer than its backup.
        refused(() => builderImport.rollback(firstRecord.record_id as string), /target changed/);
        assert.deepEqual(readAppearances(paths.appearances), preservedAppearances);
        // Explicitly restore this fixture's original appearance so the rollback
        // can undo the initial project creation.
        const appearanceRecord = must((firstRecord.files as ImportFileRow[]).find(item => String(item.target).endsWith('/appearances.json')), 'the appearances file record');
        fs.writeFileSync(paths.appearances, fs.readFileSync(builderImport.storedPath(appearanceRecord.source)));
        builderImport.rollback(firstRecord.record_id as string);
        assert.deepEqual(dsreg.datasetIds(), []);
        const project = path.join(room.root, 'variants', 'projects', dataset);
        // Python's `glob("**/*.*")`: any entry with a dot in its name.
        const left = fs.existsSync(project) ? (fs.readdirSync(project, { recursive: true }) as string[]).filter(name => path.basename(name).includes('.')) : [];
        assert.deepEqual(left, []);
      });
    } finally {
      await room.close();
    }
  });
