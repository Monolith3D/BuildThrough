import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { CliParser, runCli } from '../server/cli_args.ts';
import { BUILDER_FILES, PRIVATE_DIR } from '../server/project_files.ts';
import { ROOT, atBase, compilable, firstJsonDifference, readPins, run, scratchStore, sha256 } from './pinned_guides.ts';
import { TRUNK_REF } from './script_utils.ts';

type Json = Record<string, unknown>;
const VOLATILE = new Set(['ms', 'timings', 'sequence', 'folder']), TIMES = new Set(['ms', 'timings']);
const GROUPS = ['compile', 'reads', 'keys'] as const;
const canonical = (value: unknown, store: string): string => JSON.stringify(value, (key, v: unknown) => VOLATILE.has(key) ? undefined : v).split(store).join('<store>');
const written = (file: string): string => JSON.stringify(JSON.parse(fs.readFileSync(file, 'utf8')), (key, v: unknown) => TIMES.has(key) ? undefined : v);

async function probe(root: string, dataset: string, store: string, group: string): Promise<Record<string, string>> {
  process.env['JOINS_STORE_DIR'] = store;
  process.env['MONOLITH_STUDIO_REVISION_DIR'] = path.join(path.dirname(store), 'revisions');
  process.env['MONOLITH_STUDIO_STATE_ROOT'] = path.join(path.dirname(store), 'state');
  const load = async <T>(file: string): Promise<T> => await import(pathToFileURL(path.join(root, file)).href) as T;
  const { handle } = await load<{ handle: (r: Json) => Promise<Json> }>('server/joins/api.ts');
  const out: Record<string, string> = {};
  const ask = async (item: string, request: Json): Promise<Json> => {
    const answer = await handle({ dataset, ...request });
    out[item] = canonical(answer, store);
    return answer;
  };
  if (group === 'compile') {
    await ask('compile', { op: 'compile', report: 'full' });
    for (const file of ['sequence.json', 'compile-report.json']) out[file] = written(path.join(store, dataset, file));
    return out;
  }
  if (group === 'reads') {
    const graph = await ask('graph', { op: 'graph' });
    for (const op of ['report', 'walk', 'inventory', 'configuration']) await ask(op, { op });
    await ask('invariants', { op: 'invariants', full: true });
    const gate = await handle({ dataset, op: 'gate', full: true });
    const full = gate['full'] as Json | undefined;
    out['gate'] = canonical({ ...gate, full: typeof full?.['path'] === 'string' ? JSON.parse(fs.readFileSync(full['path'], 'utf8')) as unknown : full }, store);
    await ask('motions', { op: 'motions', ids: (((graph['graph'] as Json | undefined)?.['joins'] ?? []) as Json[]).map(j => String(j['id'])) });
    return out;
  }
  const [{ loadProject }, { readGraph }, { buildModel }, geometry, { knownCatalog }] = await Promise.all([
    load<{ loadProject: (d: string) => Promise<Json> }>('server/joins/project.ts'),
    load<{ readGraph: (d: string) => Json }>('server/joins/store.ts'),
    load<{ buildModel: (p: Json, g: Json) => Json }>('server/joins/resolve.ts'),
    load<{ familyCheck: (p: Json, m: Json, f: string) => Json | null; geometrySample: (sm: Json) => Json; testing: { guidedPieces: (sm: Json, join: string) => Json[]; pieceKey: (p: Json, sm: Json, c: Json, piece: Json) => Json | null } }>('server/joins/geometry.ts'),
    load<{ knownCatalog: (p: Json, s: Json) => Json | null }>('server/joins/solidcraft.ts'),
  ]);
  const project = await loadProject(dataset);
  const model = buildModel(project, readGraph(dataset));
  const keys: unknown[] = [];
  for (const family of [...new Set((model['samples'] as Json[]).map(m => String((m['sample'] as Json)['family'])))]) {
    const sm = geometry.familyCheck(project, model, family);
    const catalog = sm && knownCatalog(project, geometry.geometrySample(sm));
    if (!sm || !catalog) {
      keys.push([family, 'no catalog']);
      continue;
    }
    for (const join of model['walk'] as string[]) for (const piece of geometry.testing.guidedPieces(sm, join)) {
      const k = geometry.testing.pieceKey(project, sm, catalog, piece);
      keys.push([family, join, k && [k['key'], k['ordered'], k['bare'], k['order']]]);
    }
  }
  out['sweep keys'] = JSON.stringify(keys);
  return out;
}

function readSide(script: string, checkout: string, name: string, anchor: { dataset: string; store: string }, dir: string, side: string, catalogs: string | null): Record<string, string> {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), `parity-${name}-${side}-`));
  try {
    const store = scratchStore(anchor, scratch);
    const out: Record<string, string> = {};
    const state = path.join(scratch, 'state');
    fs.mkdirSync(state);
    if (catalogs) fs.cpSync(catalogs, path.join(state, 'joins', 'catalog'), { recursive: true });
    for (const group of GROUPS) {
      const file = path.join(dir, `${name}.${side}.${group}.json`);
      run([process.execPath, script, 'probe', '--root', checkout, '--dataset', anchor.dataset, '--store', store, '--group', group, '--out', file], { cwd: checkout });
      Object.assign(out, JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, string>);
    }
    return out;
  } finally { fs.rmSync(scratch, { recursive: true, force: true }); }
}

export async function main(argv: string[]): Promise<number> {
  const args = new CliParser('engine_parity.ts', 'Compare what real stores compile and answer at a base and here.')
    .positional('command', { choices: ['compare', 'probe'], optional: true })
    .option('--stores', { help: 'a private stores file in the pins format (its anchors)' })
    .option('--only', { help: 'one store of the file' })
    .option('--base', { default: TRUNK_REF, help: 'the ref compared with this checkout' })
    .option('--out', { default: path.join(process.env['MONOLITH_EPHEMERAL_DIR'] ?? os.tmpdir(), 'engine-parity'), help: 'where each side\'s items are kept' })
    .option('--root', { help: 'probe: the checkout whose engine reads' }).option('--dataset', { help: 'probe: the dataset' })
    .option('--store', { help: 'probe: the scratch store' }).option('--group', { help: `probe: ${GROUPS.join(', ')}` })
    .option('--catalogs', { help: 'a folder of geometry catalogs (a state root\'s joins/catalog) both sides read' })
    .parse(argv);
  if (args.command === 'probe') {
    fs.writeFileSync(String(args.out), JSON.stringify(await probe(String(args.root), String(args.dataset), String(args.store), String(args.group))));
    process.exit(0);
  }
  if (!args.stores) {
    console.log('no stores file given (pass --stores <file>)');
    return 2;
  }
  const stores = readPins(path.resolve(String(args.stores)));
  if (!stores) {
    console.log(`no stores file at ${String(args.stores)}`);
    return 2;
  }
  const dir = String(args.out);
  const only = args.only as string | null;
  const script = path.join(ROOT, 'scripts', 'engine_parity.ts');
  const catalogs = args.catalogs ? path.resolve(String(args.catalogs)) : null;
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'parity-base-'));
  fs.mkdirSync(dir, { recursive: true });
  let differs = false;
  try {
    atBase(String(args.base), scratch, checkout => {
      for (const file of [BUILDER_FILES.localRegistry, PRIVATE_DIR]) if (fs.existsSync(path.join(ROOT, file))) fs.symlinkSync(fs.realpathSync(path.join(ROOT, file)), path.join(checkout, file));
      for (const at of [checkout, ROOT]) run([process.execPath, 'scripts/typecheck.ts'], { cwd: at });
      for (const [name, anchor] of Object.entries(stores.anchors)) {
        if (only && only !== name) continue;
        const why = compilable(anchor);
        if (why) {
          console.log(`${name}: skipped, ${why}`);
          continue;
        }
        const was = readSide(script, checkout, name, anchor, dir, 'base', catalogs);
        const is = readSide(script, ROOT, name, anchor, dir, 'head', catalogs);
        for (const item of [...new Set([...Object.keys(was), ...Object.keys(is)])]) {
          const a = was[item], b = is[item];
          if (a === b) {
            console.log(`${name} ${item}: identical ${sha256(a ?? '').slice(0, 12)}`);
            continue;
          }
          differs = true;
          const parse = (text: string | undefined): unknown => {
            try {
              return JSON.parse(text ?? 'null');
            } catch {
              return text;
            }
          };
          console.log(`${name} ${item}: DIFFERS ${sha256(a ?? '').slice(0, 12)} -> ${sha256(b ?? '').slice(0, 12)}\n  ${firstJsonDifference(parse(a), parse(b)) ?? 'the same value in another byte order'}`);
        }
      }
    });
  } finally { fs.rmSync(scratch, { recursive: true, force: true }); }
  console.log(differs ? 'parity: DIFFERS' : 'parity: identical');
  return differs ? 1 : 0;
}

runCli(import.meta.url, main);
