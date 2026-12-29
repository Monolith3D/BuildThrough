// The synthetic enclosure project (tests/fixtures/enclosure, written by its build.ts while the
// tests run) as this test process's project. Import it before anything that reads a project.
import { ensureNodePluginsLoaded } from '../../server/plugin_runtime.ts';
import { configureProjects, projectsRoots } from '../../server/project_files.ts';
import { ENCLOSURE_DIR } from '../fixtures/enclosure/folder.support.ts';

await ensureNodePluginsLoaded();

export const FIXTURE_DATASET = 'enclosure';
export const FIXTURE_DIR = ENCLOSURE_DIR;
configureProjects([...projectsRoots(), FIXTURE_DIR]);
