import { partFactProblems } from '../server/check_part_facts.ts'
import path from 'node:path';
import { parseArgs } from 'node:util';
import { loadGeometryCatalog } from '../server/studio_geometry_meshes.ts';
import { libraryFasteners, namesToSay, partFactsDir, partFactsLines, shortName, writePartFacts, type SaidKind } from '../server/part_facts.ts';
import { projectFolder } from '../server/dataset_documents.ts';
import { storedText } from '../server/json_value.ts';
import { globMatch } from '../server/joins/model.ts';
import { folderName, takeProjectsOption } from '../server/project_files.ts';
import { withProjectsEnv } from './script_utils.ts';

const USAGE = `usage: node scripts/part_facts.ts [--projects <folder>] <project> --check
       node scripts/part_facts.ts [--projects <folder>] <project> [--fastener <part>] [--press-in <part>] [--neither <part>]
       node scripts/part_facts.ts --help
Each declaration takes a part name and can be repeated. A * stands for any text. A full name goes before a short one, a name before a *.
`
const SCHEMA = `Check the project against its CAD

After importing STEP or editing project data, run
node scripts/part_facts.ts --projects <folder> <project> --check.
The check reads the current manifest without opening meshes or writing files.
It prints field paths and exits with status 1 on a mismatch.
Run it separately from any part declarations.

- Intake writes guide/joins/facts.json in format monolith-assembly-facts-v1 for the project dataset. It preserves project-owned connections and seats.
- parts.fasteners has format monolith-fastener-facts-v1. Its geometries keys are manifest geometry IDs. A measured entry needs a three-number unit axis, a parallel or opposite unit head direction (null for headless parts) and an optional finite score. An old null entry declares nothing. A declared part whose axis could not be measured needs attention.
- connections has format monolith-connections-v1 and the same dataset. Each entry in its connections array needs an ID, kind, status and at least two members with a role and manifest occurrence ID. A fastener member must have a measured axis. An occurrence may have the occ| prefix.
- The project owns model/step_seats.json and any embedded parts.seats. Both use schema 1 with positive toleranceMm and a seats map keyed by decision row ID. Each entry gives the file, a proper rigid 4 by 4 row-major matrix in mm and positive integer matched, fileParts and rowParts counts. This checks the placement format and row identity. It cannot prove a physical fit.
- The project owns model/sizing.json (schema 1). Give a positive baselineMm and two rule maps, containers by name and parts by manifest occurrence ID. Each rule names a station or supplies a member with family, role and positive lengthMm. Optional corner, position (pos) and variant are strings and hole is an integer. The project plugin checks its own extensions. Projects using model/size_recipe.json key each family's parts by manifest occurrence ID.
`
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
    if (argv.includes('--help')) {
      write(USAGE + '\n' + SCHEMA)
      return 0
    }
    let dataset: string, said: Statement[], check: boolean
    try {
      const option = { type: 'string', multiple: true } as const;
      const { values, positionals } = parseArgs({ args: takeProjectsOption(argv), options: { check: { type: 'boolean' }, fastener: option, 'press-in': option, neither: option }, allowPositionals: true })
      if (positionals.length !== 1) throw new Error();
      [dataset] = positionals as [string];
      said = KINDS.flatMap(kind => (values[kind] ?? []).map(name => ({ name, kind })));
      check = !!values.check
      if (check && said.length) throw new Error()
    } catch {
      process.stderr.write(USAGE);
      return 2;
    }
    if (check) {
      const problems = partFactProblems(root, dataset)
      write(problems.length ? problems.join('\n') + '\n' : 'Part facts match the CAD intake.\n')
      return problems.length ? 1 : 0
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
