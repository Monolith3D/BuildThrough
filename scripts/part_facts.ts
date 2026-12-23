import path from 'node:path';
import { parseArgs } from 'node:util';
import { loadGeometryCatalog } from '../server/studio_geometry_meshes.ts';
import { libraryFasteners, namesToSay, partFactsDir, partFactsLines, shortName, writePartFacts, type SaidKind } from '../server/part_facts.ts';
import { projectFolder } from '../server/dataset_documents.ts';
import { storedText } from '../server/json_value.ts';
import { globMatch } from '../server/joins/model.ts';
import { folderName, takeProjectsOption } from '../server/project_files.ts';
import { withProjectsEnv } from './script_utils.ts';

const USAGE = 'usage: node scripts/part_facts.ts [--projects <folder>] <project> [--fastener <part>] [--press-in <part>] [--neither <part>]\nEach option takes a part name, * stands for any text, and it can be given more than once. A full name goes before a short one, a name before a *.\n';
const KINDS: SaidKind[] = ['fastener', 'press-in', 'neither'];
interface Statement { name: string; kind: SaidKind }

function answersFor(statements: readonly Statement[], components: readonly string[], everyComponent: readonly string[]): Statement[] {
  const same = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase(), isFull = (name: string): boolean => everyComponent.some(component => same(name, component));
  const tiers = [
    statements.filter(({ name }) => components.some(component => same(name, component))),
    statements.filter(({ name }) => !isFull(name) && components.some(component => same(name, shortName(component)))),
    statements.filter(({ name }) => !isFull(name) && /[*?]/.test(name) && components.some(component => globMatch(name, component) || globMatch(name, shortName(component)))),
  ];
  return tiers.find(tier => tier.length) ?? [];
}

export function main(argv: readonly string[], write: (text: string) => void = text => {
  process.stdout.write(text);
}, root = path.resolve(import.meta.dirname, '..')): number {
  return withProjectsEnv(() => {
    let dataset: string, said: Statement[];
    try {
      const option = { type: 'string', multiple: true } as const;
      const { values, positionals } = parseArgs({ args: takeProjectsOption(argv), options: { fastener: option, 'press-in': option, neither: option }, allowPositionals: true });
      if (positionals.length !== 1) throw new Error();
      [dataset] = positionals as [string];
      said = KINDS.flatMap(kind => (values[kind] ?? []).map(name => ({ name, kind })));
    } catch {
      process.stderr.write(USAGE);
      return 2;
    }
    const model = projectFolder(root, dataset), factsDir = partFactsDir(root, dataset), manifestFile = path.join(model, 'manifest.json');
    const catalog = loadGeometryCatalog(manifestFile, path.join(model, 'shared.glb'), path.join(model, 'derived', 'bbox_index.json'));
    const components = [...new Set(catalog.parts.map(part => storedText(part.comp)))];
    const refuse = (text: string): number => {
      process.stderr.write(text + '\n');
      return 1;
    };
    const unknown = said.filter(statement => !components.some(component => answersFor([statement], [component], components).length));
    if (unknown.length) return refuse(`no part of ${dataset} is named ${unknown.map(({ name }) => JSON.stringify(name)).join(', ')}. Its parts: ${[...new Set([...namesToSay(catalog.parts).values()].flat())].sort().join(', ')}`);
    const contradicted = new Set<string>();
    const say = (names: readonly string[]): SaidKind | null => {
      const answers = answersFor(said, names, components);
      if (new Set(answers.map(({ kind }) => kind)).size > 1) contradicted.add(names.join(', '));
      return answers[0]?.kind ?? null;
    };
    const shapes = new Map<string, string[]>();
    for (const part of catalog.parts) shapes.set(storedText(part.geomId), [...shapes.get(storedText(part.geomId)) ?? [], storedText(part.comp)]);
    for (const names of shapes.values()) say([...new Set(names)]);
    if (contradicted.size) return refuse(`these options contradict each other for ${[...contradicted].sort().join(' and ')}. Name the part in full in one of them.`);
    const facts = writePartFacts(catalog, { dataset, factsDir, known: { manifestFile, factsDir }, libraryFasteners: libraryFasteners(path.join(model, folderName('importMeta'))), say });
    write(partFactsLines(dataset, facts).join('\n') + '\n');
    return 0;
  });
}

if (import.meta.main) process.exitCode = main(process.argv.slice(2));
