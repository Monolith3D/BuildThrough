// The synthetic enclosure project (tests/fixtures/enclosure, written by its build.ts) as a locally listed dataset,
// in place of any local registry this checkout has. Import it before anything that reads the registry.
import path from 'node:path';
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
