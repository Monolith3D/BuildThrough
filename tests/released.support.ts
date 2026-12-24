// THE RELEASED PROJECTS a test reads: each is one project folder outside the Builder (its project.json, model,
// guide and scene assets), read through the projects roots that BUILDER_RELEASED_PROJECTS names at the same addresses
// under variants/ that a bundle has. A test file whose tests all need them asks `released` once: when the projects are
// there it names them the Builder's projects roots for this test process (server/project_files.ts configureProjects),
// so every read through the Builder's own code finds them, else it gets the reason its tests skip. A file that also
// runs fixture tests asks `releasedMissing` once and takes the projects with `useReleased` in each test that reads
// them, so its fixture registry stays for the others.
//
//   BUILDER_RELEASED_PROJECTS=<project folder 1>:<project folder 2> node scripts/check.ts --full
//   BUILDER_RELEASED_PROJECTS= node run_js_tests.ts --full     (none: every test that needs them skips)
import fs from 'node:fs';
import path from 'node:path';
import { BUILDER_FILES, configureProjects, projectAddress, projectFolders, projectsRegistry, projectsRoots, settingsWithProjects, sourceFile } from '../server/project_files.ts';
import REGISTRY from '../core/datasets.registry.json' with { type: 'json' };
import { RELEASED_ENV, releasedProjectFolders } from '../scripts/site.ts';

export const ROOT = path.resolve(import.meta.dirname, '..');
export { RELEASED_ENV };

const releasedRoots = (): string[] => releasedProjectFolders();

/** False when the released projects' roots hold every dataset named, else why a test that needs them skips. */
export function releasedMissing(...datasets: string[]): string | false {
  let have = new Set<string>();
  try {
    have = new Set(projectFolders(releasedRoots()).map(project => project.id));
  } catch {
    // A root that is not there, or holds no project folder, holds none of them.
  }
  const missing = datasets.filter(dataset => !have.has(dataset));
  return missing.length ? `needs the released project data of ${missing.join(' and ')} (name its project folder in ${RELEASED_ENV})` : false;
}

/**
 * As releasedMissing, and when the projects are there they become this process's projects roots, for a file whose tests
 * all read them. Their rows also join the registry the browser core imports (core/datasets.ts), a JSON module every
 * importer shares, as the source server serves them at that address: the Builder modules a test loads after this see them.
 */
export function released(...datasets: string[]): string | false {
  const missing = releasedMissing(...datasets);
  if (!missing) {
    configureProjects(releasedRoots());
    Object.assign((REGISTRY as { datasets: Record<string, unknown> }).datasets, projectsRegistry()['datasets']);
  }
  return missing;
}

/**
 * Name the released projects this process's projects roots until the returned function is called, for one test of a
 * file that also reads fixtures. A fixture project folder the test also reads (`also`) joins them.
 */
export function useReleased(...also: string[]): () => void {
  const before = projectsRoots();
  configureProjects([...releasedRoots(), ...also]);
  return () => { configureProjects(before); };
}

/**
 * The released project from a folder of its own under `into`, where only the builds with these options have a guide: a
 * compile through the API then takes a moment instead of every build.
 */
export function onlyGuidesOf(dataset: string, options: Readonly<Record<string, string>>, into: string): void {
  const own = projectFolders().find(({ id }) => id === dataset)?.folder;
  if (!own) return;
  const folder = path.join(into, dataset), link = (dir: string, but: string): void => {
    fs.mkdirSync(path.join(folder, dir), { recursive: true });
    for (const name of fs.readdirSync(path.join(own, dir))) if (name !== but) fs.symlinkSync(path.join(own, dir, name), path.join(folder, dir, name));
  };
  link('', 'model');
  link('model', 'decision_matrix.json');
  const matrix = JSON.parse(fs.readFileSync(path.join(own, 'model/decision_matrix.json'), 'utf8')) as { rows: { optAxis?: string; optCode?: string; guide?: false }[] };
  for (const row of matrix.rows) if (row.optAxis && options[row.optAxis] && options[row.optAxis] !== row.optCode) row.guide = false;
  fs.writeFileSync(path.join(folder, 'model/decision_matrix.json'), JSON.stringify(matrix));
  configureProjects([folder]);
}

/**
 * What a test file reads at its top in place of a released project's document that is not here: every property and
 * every call give the same stand-in, iterating it gives nothing and it reads as an empty string, so the file's
 * setup runs while each test that needs the document skips with the reason `released` gave.
 */
export const ABSENT: never = new Proxy(() => undefined, {
  get: (_target, key) => key === Symbol.iterator ? function* none() { /* nothing */ } : key === Symbol.toPrimitive ? () => '' : key === 'length' ? 0 : ABSENT,
  apply: () => ABSENT,
  ownKeys: () => [],
}) as never;

/** Where a released project's file is on disk, by its address under variants/ (variants/projects/example/manifest.json). */
export function releasedFile(address: string): string {
  return sourceFile(ROOT, address);
}

/**
 * The text the source server answers at a Builder address (core/datasets.registry.json, variants/...): while projects
 * roots are named, the registry of their project folders, the Builder settings with their entries and their files
 * where their folders keep them. Otherwise, and for every other address, the checkout's own file.
 */
export function servedText(address: string): string {
  if (path.isAbsolute(address)) return fs.readFileSync(address, 'utf8');
  const rel = (address.split(/[?#]/)[0] ?? '').replace(/^\.?\//, '');
  if (projectsRoots().length && rel === BUILDER_FILES.registry) return JSON.stringify(projectsRegistry());
  if (projectsRoots().length && rel === BUILDER_FILES.settings) {
    const file = path.join(ROOT, rel);
    return JSON.stringify(settingsWithProjects(fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, unknown> : {}));
  }
  return fs.readFileSync(sourceFile(ROOT, rel), 'utf8');
}

/**
 * What a Builder folder address lists (variants/projects/, variants/_sequence/, variants/library/): the checkout's own
 * folder, and while projects roots are named, each name their project folders keep at that address, sorted.
 */
export function releasedNames(folder: string): string[] {
  const rel = folder.replace(/\/?$/, '/'), own = path.join(ROOT, rel);
  const names = new Set(fs.existsSync(own) ? fs.readdirSync(own) : []);
  for (const project of projectsRoots().length ? projectFolders() : []) {
    for (const inside of fs.readdirSync(project.folder, { recursive: true, encoding: 'utf8' })) {
      const file = path.join(project.folder, inside);
      if (!fs.statSync(file).isFile() || !/^(?:model|guide|assets)[\\/]/.test(inside)) continue;
      const address = projectAddress(file);
      if (address?.startsWith(rel)) names.add(address.slice(rel.length).split('/')[0] ?? '');
    }
  }
  return [...names].filter(Boolean).sort();
}
