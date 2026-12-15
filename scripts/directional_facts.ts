import path from 'node:path';
import { partFactsDir, writeProjectPartFacts } from '../server/part_facts.ts';
import { projectFolder } from '../server/dataset_documents.ts';
import { takeProjectsOption } from '../server/project_files.ts';
import { withProjectsEnv } from './script_utils.ts';

export function main(argv: readonly string[], write: (text: string) => void = text => {
  process.stdout.write(text);
}, root = path.resolve(import.meta.dirname, '..')): number {
  return withProjectsEnv(() => {
    const rest = takeProjectsOption(argv);
    const datasets = rest.filter(a => !a.startsWith('--'));
    if (!datasets.length || datasets.length !== rest.length) {
      process.stderr.write('usage: node scripts/directional_facts.ts [--projects <folder>] <dataset> [<dataset> ...]\n');
      return 2;
    }
    for (const dataset of datasets) {
      const w = writeProjectPartFacts({ dataset, modelDir: projectFolder(root, dataset), factsDir: partFactsDir(root, dataset) });
      write(`${dataset}: ${w.fasteners} fastener geometries, ${w.directional} directional geometries, ${w.directionalWithTrailing} with a trailing end\n`);
    }
    return 0;
  });
}

if (import.meta.main) process.exitCode = main(process.argv.slice(2));
