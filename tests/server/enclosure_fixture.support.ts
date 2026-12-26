// The synthetic enclosure project (tests/fixtures/enclosure, written by its build.ts) as this test process's project.
// Import it before anything that reads a project.
import path from 'node:path';
import { ensureNodePluginsLoaded } from '../../server/plugin_runtime.ts';
import { configureProjects, projectsRoots } from '../../server/project_files.ts';

await ensureNodePluginsLoaded();

export const FIXTURE_DATASET = 'enclosure';
export const FIXTURE_DIR = path.resolve(import.meta.dirname, '..', 'fixtures', FIXTURE_DATASET);
configureProjects([...projectsRoots(), FIXTURE_DIR]);
