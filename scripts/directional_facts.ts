import path from 'node:path';
import { DIRECTIONAL_FACTS_FORMAT, buildDirectionalFacts, partFactsDir, writeProjectPartFacts } from '../server/part_facts.ts';
import { projectFolder } from '../server/dataset_documents.ts';
import { PROJECTS_ENV, takeProjectsOption } from '../server/project_files.ts';

export { DIRECTIONAL_FACTS_FORMAT };

export function directionalFacts(root: string, dataset: string): Record<string, unknown> {
  return buildDirectionalFacts(projectFolder(root, dataset));
}

export function main(argv: readonly string[], write: (text: string) => void = text => { process.stdout.write(text); }, root = path.resolve(import.meta.dirname, '..')): number {
  const usage = 'usage: node scripts/directional_facts.ts [--projects <folder>] <dataset> [<dataset> ...]\n';
  const savedProjectsEnv = process.env[PROJECTS_ENV];
  try {
    const rest = takeProjectsOption(argv);
    const datasets = rest.filter(arg => !arg.startsWith('--'));
    if (!datasets.length || datasets.length !== rest.length) {
      process.stderr.write(usage);
      return 2;
    }
    for (const dataset of datasets) {
      const written = writeProjectPartFacts({
        dataset,
        modelDir: projectFolder(root, dataset),
        factsDir: partFactsDir(root, dataset),
      });
      write(`${dataset}: ${written.fasteners} fastener geometries, ${written.directional} directional geometries, ${written.directionalWithTrailing} with a trailing end\n`);
    }
    return 0;
  } finally {
    if (savedProjectsEnv === undefined) delete process.env[PROJECTS_ENV];
    else process.env[PROJECTS_ENV] = savedProjectsEnv;
  }
}

if (import.meta.main) {
  process.exitCode = main(process.argv.slice(2));
}
