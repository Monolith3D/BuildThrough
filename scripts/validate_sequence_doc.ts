import fs from 'node:fs';
import path from 'node:path';
import type { Guide } from '../core/guide.ts';
import { errorText } from '../server/errors.ts';
import { guideProblems } from '../server/guide_file.ts';
import { arrivalFaults } from '../server/joins/played_arrivals.ts';
import { loadProject } from '../server/joins/project.ts';
import { everyBuild } from '../server/joins/sizes.ts';
import { ensureNodePluginsLoaded } from '../server/plugin_runtime.ts';
import { takePluginsOption } from '../server/plugins.ts';
import { configureProjects, projectFolders, projectsRoots, takeProjectsOption } from '../server/project_files.ts';

async function playedProblems(source: string, guide: Guide): Promise<string[]> {
  const folder = path.dirname(path.dirname(path.resolve(source)));
  if (!fs.existsSync(path.join(folder, 'project.json'))) throw new Error(`${source} is not the guide of a project folder, so no build could be played. Give - to check the form alone`);
  const own = fs.realpathSync(folder);
  if (!projectsRoots().length) configureProjects([own]);
  const id = projectFolders().find(project => project.folder === own)?.id;
  if (id === undefined) throw new Error(`${own} is not one of the projects this check was given`);
  await ensureNodePluginsLoaded();
  const project = await loadProject(id), builds = everyBuild(project);
  return arrivalFaults(guide, project, builds).map(({ code, page, title, builds: wrong, sample, message, alternatives }) => `${code} on ${page} "${title}" in ${wrong} of ${builds.length} builds, such as ${sample}: ${message}. ${alternatives.join('. ')}`);
}

async function main(args: string[]): Promise<number> {
  const source = takePluginsOption(takeProjectsOption(args)).find(arg => !arg.startsWith('--')), answer = (envelope: unknown): void => { process.stdout.write(JSON.stringify(envelope) + '\n'); };
  if (!source) {
    process.stderr.write('usage: node scripts/validate_sequence_doc.ts [--projects <folder>]... <guide.json|->\n');
    return 2;
  }
  try {
    const doc: unknown = JSON.parse(fs.readFileSync(source === '-' ? 0 : source, 'utf8')), form = guideProblems(doc), problems = form.length || source === '-' ? form : await playedProblems(source, doc as Guide);
    answer({ ok: true, problems });
    return problems.length ? 1 : 0;
  } catch (error) {
    answer({ ok: false, error: errorText(error) || 'the guide could not be read' });
    return 2;
  }
}

process.exitCode = await main(process.argv.slice(2));
