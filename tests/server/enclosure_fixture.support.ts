// The synthetic enclosure project (tests/fixtures/enclosure, written by its build.ts) as a locally listed dataset,
// in place of any local registry this checkout has. Import it before anything that reads the registry.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { paths } from '../../pipeline/dataset_registry.ts';
import { stageProject } from '../../scripts/site.ts';
import { LOCAL_REGISTRY_ENV, mergedRegistryDocument } from '../../server/dataset_documents.ts';
import { ensureNodePluginsLoaded } from '../../server/plugin_runtime.ts';

await ensureNodePluginsLoaded();

export const FIXTURE_DATASET = 'enclosure';
export const FIXTURE_DIR = path.resolve(import.meta.dirname, '..', 'fixtures', FIXTURE_DATASET);
/** The fixture's project folder, relative to the Builder root (its registry row's `base`). */
export const FIXTURE_BASE = 'tests/fixtures/enclosure/projects/enclosure/';
process.env[LOCAL_REGISTRY_ENV] = path.join(FIXTURE_DIR, 'datasets.json');

/** This checkout's registry with the fixture's row, as one document: for a test that copies the registry elsewhere. */
export function registryWithFixture(): string {
  return JSON.stringify(mergedRegistryDocument(path.resolve(import.meta.dirname, '..', '..', 'core', 'datasets.registry.json')));
}

let frameTree: string | null = null;
/**
 * The fixture's frame tree (the generator a frame context draws from) written out as a project folder, once per test
 * process: for a test that also names the released projects as its projects roots (tests/released.support.ts
 * useReleased), which take the place of this fixture's registry while they are named.
 */
export function frameTreeFolder(): string {
  if (frameTree === null) {
    const stage = fs.mkdtempSync(path.join(os.tmpdir(), 'frame-tree-project-'));
    process.on('exit', () => fs.rmSync(stage, { recursive: true, force: true }));
    frameTree = stageProject('frame-tree', paths('frame-tree'), {}, stage);
  }
  return frameTree;
}
