// A clean Builder root for tests that run a whole import.
//
// The room rebinds the import roots to an empty Builder with no project, and a
// green import into a project folder of the room runs every stage on the TypeScript
// pipeline, the STEP intake as its own Node process on the OpenCascade kernel.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as dsreg from '../../pipeline/dataset_registry.ts';
import { resolvePath } from '../../server/files.ts';
import { PROJECT_DOCUMENT, configureProjects, projectsRoots } from '../../server/project_files.ts';
import * as builderImport from '../../pipeline/studio_import.ts';

export { kernelSkip, writeBoxStep } from '../pipeline/step_kernel.support.ts';

type Dict = Record<string, unknown>;

/** The status of a finished import, with the fields the tests read typed. */
export interface ImportJob extends Dict { job_id: string; work_dir: string; state: string; gates_green: boolean; stages: Dict[]; output_hashes: unknown }

export const GREEN_STAGES = ['intake', 'identity', 'build', 'placement', 'geometry', 'manifest', 'conformance'];

export class CleanRoom {
  readonly root: string;
  private readonly savedImport = { ...builderImport.importConfig };
  private readonly savedProjects = projectsRoots();

  constructor(prefix: string) {
    this.root = resolvePath(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
    fs.mkdirSync(path.join(this.root, 'pipeline', '_intake'), { recursive: true });
    fs.mkdirSync(path.join(this.root, 'variants'), { recursive: true });
    Object.assign(builderImport.importConfig, {
      BUILDER_DIR: this.root,
      INTAKE_ROOT: path.join(this.root, 'pipeline', '_intake'),
      VARIANTS_DIR: path.join(this.root, 'variants'),
      TRANSACTION_ROOT: path.join(this.root, 'variants', '.transactions'),
      TRANSACTION_INDEX: path.join(this.root, 'variants', '.transactions', 'index.json'),
    });
    configureProjects([]);
    builderImport.resetForTests();
  }

  folder(dataset: string): string { return path.join(this.root, 'projects', dataset); }
  /** The projects of the room as the Builder lists them: a promotion writes one, its rollback takes it away. */
  datasets(...datasets: string[]): string[] {
    configureProjects(datasets.map(dataset => this.folder(dataset)).filter(folder => fs.existsSync(path.join(folder, PROJECT_DOCUMENT))));
    return dsreg.datasetIds();
  }
  paths(dataset: string): dsreg.DatasetPaths { this.datasets(dataset); return dsreg.paths(dataset); }

  /** Put the roots back and remove the room. */
  async close(): Promise<void> {
    await Promise.allSettled([...builderImport.runningJobs.values()]);
    Object.assign(builderImport.importConfig, this.savedImport);
    configureProjects(this.savedProjects);
    builderImport.resetForTests();
    fs.rmSync(this.root, { recursive: true, force: true });
  }
}

/** Start an import, wait for it and require every gate green. */
export async function runGreenImport(dataset: string, projectDir: string): Promise<ImportJob> {
  const started = builderImport.runImport(dataset, { projectDir, deflection: 0.1 });
  await builderImport.runningJobs.get(started.job_id as string);
  const job = builderImport.importStatus(started.job_id as string) as ImportJob;
  assert.equal(job.state, 'done', JSON.stringify(job, null, 2));
  assert.equal(job.gates_green, true);
  assert.deepEqual(job.stages.map(row => row.stage), GREEN_STAGES);
  return job;
}
