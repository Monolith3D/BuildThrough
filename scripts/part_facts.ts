import path from 'node:path';
import { parseArgs } from 'node:util';
import { loadGeometryCatalog } from '../server/studio_geometry_meshes.ts';
import { libraryFasteners, partFactsDir, namesToSay, partFactsLines, partNames, writePartFacts, type SaidKind } from '../server/part_facts.ts';
import { projectFolder } from '../server/dataset_documents.ts';
import { storedText } from '../server/json_value.ts';
import { globMatch } from '../server/joins/model.ts';
import { folderName, takeProjectsOption } from '../server/project_files.ts';
import { withProjectsEnv } from './script_utils.ts';

const USAGE = 'usage: node scripts/part_facts.ts [--projects <folder>] <project> [--fastener <part>] [--press-in <part>] [--neither <part>]\nEach option takes a part name, * stands for any text, and it can be given more than once.\n';
const KINDS: SaidKind[] = ['fastener', 'press-in', 'neither'];

export function main(argv: readonly string[], write: (text: string) => void = text => {
  process.stdout.write(text);
}, root = path.resolve(import.meta.dirname, '..')): number {
  return withProjectsEnv(() => {
    let dataset: string, said: { pattern: string; kind: SaidKind }[];
    try {
      const option = { type: 'string', multiple: true } as const;
      const { values, positionals } = parseArgs({ args: takeProjectsOption(argv), options: { fastener: option, 'press-in': option, neither: option }, allowPositionals: true });
      if (positionals.length !== 1) throw new Error();
      [dataset] = positionals as [string];
      said = KINDS.flatMap(kind => (values[kind] ?? []).map(pattern => ({ pattern, kind })));
    } catch {
      process.stderr.write(USAGE);
      return 2;
    }
    const model = projectFolder(root, dataset), factsDir = partFactsDir(root, dataset), manifestFile = path.join(model, 'manifest.json');
    const catalog = loadGeometryCatalog(manifestFile, path.join(model, 'shared.glb'), path.join(model, 'derived', 'bbox_index.json'));
    const names = [...new Set(catalog.parts.flatMap(part => partNames(storedText(part.comp))))];
    const missing = said.filter(({ pattern }) => !names.some(name => globMatch(pattern, name)));
    if (missing.length) {
      process.stderr.write(`no part of ${dataset} is named ${missing.map(({ pattern }) => JSON.stringify(pattern)).join(', ')}. Its parts: ${[...new Set([...namesToSay(catalog.parts).values()].flat())].sort().join(', ')}\n`);
      return 1;
    }
    const facts = writePartFacts(catalog, {
      dataset, factsDir, known: { manifestFile, factsDir }, libraryFasteners: libraryFasteners(path.join(model, folderName('importMeta'))),
      say: component => partNames(component).flatMap(name => said.find(({ pattern }) => globMatch(pattern, name)) ?? [])[0]?.kind ?? null,
    });
    write(partFactsLines(dataset, facts).join('\n') + '\n');
    return 0;
  });
}

if (import.meta.main) process.exitCode = main(process.argv.slice(2));
