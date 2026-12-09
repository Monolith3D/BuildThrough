// A clean Builder root for tests that run a whole import.
//
// The room rebinds the import and registry roots to an empty Builder with an
// empty registry, and a green import runs every stage on the TypeScript
// pipeline, the STEP intake as its own Node process on the OpenCascade kernel.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as dsreg from '../../pipeline/dataset_registry.ts';
import { resolvePath } from '../../server/files.ts';
import * as builderImport from '../../server/studio_import.ts';

export { kernelSkip, writeBoxStep } from '../pipeline/step_kernel.support.ts';

type Dict = Record<string, unknown>;

/** The status of a finished import, with the fields the tests read typed. */
export interface ImportJob extends Dict { job_id: string; work_dir: string; state: string; gates_green: boolean; stages: Dict[]; output_hashes: unknown }

export const GREEN_STAGES = ['intake', 'identity', 'build', 'placement', 'geometry', 'manifest', 'conformance'];

export class CleanRoom {
  readonly root: string;
  private readonly savedImport = { ...builderImport.importConfig };
  private readonly savedRegistry = { ...dsreg.registryConfig };

  constructor(prefix: string) {
    this.root = resolvePath(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
    fs.mkdirSync(path.join(this.root, 'core'), { recursive: true });
    fs.mkdirSync(path.join(this.root, 'pipeline', '_intake'), { recursive: true });
    fs.mkdirSync(path.join(this.root, 'variants'), { recursive: true });
    const registryPath = path.join(this.root, 'core', 'datasets.registry.json');
    fs.writeFileSync(registryPath, '{\n  "schemaVersion": 3,\n  "datasets": {}\n}\n', 'utf8');
    Object.assign(builderImport.importConfig, {
      BUILDER_DIR: this.root,
      INTAKE_ROOT: path.join(this.root, 'pipeline', '_intake'),
      VARIANTS_DIR: path.join(this.root, 'variants'),
      TRANSACTION_ROOT: path.join(this.root, 'variants', '.transactions'),
      TRANSACTION_INDEX: path.join(this.root, 'variants', '.transactions', 'index.json'),
    });
    dsreg.registryConfig.BUILDER_ROOT = this.root;
    dsreg.registryConfig.REGISTRY_PATH = registryPath;
    builderImport.resetForTests();
  }

  /** Put the roots back and remove the room. */
  async close(): Promise<void> {
    await Promise.allSettled([...builderImport.runningJobs.values()]);
    Object.assign(builderImport.importConfig, this.savedImport);
    Object.assign(dsreg.registryConfig, this.savedRegistry);
    builderImport.resetForTests();
    fs.rmSync(this.root, { recursive: true, force: true });
  }
}

/** Start an import, wait for it and require every gate green. */
export async function runGreenImport(dataset: string): Promise<ImportJob> {
  const started = builderImport.runImport(dataset, { deflection: 0.1 });
  await builderImport.runningJobs.get(started.job_id as string);
  const job = builderImport.importStatus(started.job_id as string) as ImportJob;
  assert.equal(job.state, 'done', JSON.stringify(job, null, 2));
  assert.equal(job.gates_green, true);
  assert.deepEqual(job.stages.map(row => row.stage), GREEN_STAGES);
  return job;
}
