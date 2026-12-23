import fs from 'node:fs';
import path from 'node:path';
import { address, identity as dataIdentity } from '../pipeline/builder_data_assets.ts';
import { posixRelative, sha256File, walk } from '../pipeline/builder_bundle_files.ts';
import { identity as runtimeIdentity, prefix } from '../pipeline/builder_runtime_assets.ts';
import { CliParser, runCli } from '../server/cli_args.ts';
import { DATA_DIR } from '../server/project_files.ts';

type Digests = ReadonlyMap<string, string>;
const STAMPS = new Set(['builder-version.json', 'bundle-manifest.json']);
const CODE = /\.(?:html|[cm]?js|css)$/;

export function bundleDigests(root: string): Digests {
  if (!fs.statSync(root, { throwIfNoEntry: false })?.isDirectory()) throw new Error(`${root} is not a bundle folder`);
  const runtime = runtimeIdentity(root), data = dataIdentity(root);
  const sealed = new Map(Object.entries(data?.files ?? {}).map(([logical, digest]) => [address(logical, digest), logical]));
  const files = new Map<string, string>();
  for (const { directory, files: names } of walk(root)) {
    for (const name of names) {
      const file = path.join(directory, name);
      if (!fs.lstatSync(file).isFile()) throw new Error(`${file} is not a regular file`);
      const physical = posixRelative(file, root);
      const logical = runtime && physical.startsWith(prefix(runtime)) ? '_runtime/' + physical.slice(prefix(runtime).length) : sealed.get(physical) ?? physical;
      if (files.has(logical)) throw new Error(`Two files of ${root} are ${logical}`);
      files.set(logical, sha256File(file));
    }
  }
  if (!files.size) throw new Error(`${root} holds no files`);
  return files;
}

export const kindOf = (file: string): string =>
  STAMPS.has(path.posix.basename(file)) ? 'Commit stamp' : file.replace(/^_runtime\//, '').startsWith(DATA_DIR) ? 'Data' : CODE.test(file) ? 'Code' : 'Asset';

export function compareBundles(before: Digests, after: Digests): { lines: string[]; failed: boolean; same: number } {
  const changed = new Map<string, string[]>(), gone = [...before.keys()].filter(file => !after.has(file)).sort(), added = [...after.keys()].filter(file => !before.has(file)).sort();
  for (const file of [...before.keys()].sort()) if (after.has(file) && after.get(file) !== before.get(file)) changed.set(kindOf(file), [...changed.get(kindOf(file)) ?? [], file]);
  const lines = [...gone.map(file => `Only before: ${file}`), ...added.map(file => `Only after: ${file}`)];
  for (const [kind, files] of [...changed].sort(([a], [b]) => a < b ? -1 : 1)) lines.push(`${kind} differences (${files.length})${kind === 'Data' ? ', must be identical' : ''}:`, ...files.map(file => `  ${file}`));
  return { lines, failed: gone.length + added.length > 0 || changed.has('Data'), same: before.size - gone.length - [...changed.values()].flat().length };
}

export function main(argv: string[]): number {
  const args = new CliParser('compare-bundles.ts', 'Compare two packaged Builder bundles: data byte-identical, code and assets listed.').positional('before').positional('after').parse(argv);
  const [before, after] = [args.before, args.after].map(folder => bundleDigests(path.resolve(String(folder)))) as [Digests, Digests];
  const { lines, failed, same } = compareBundles(before, after), data = [...before.keys()].filter(file => kindOf(file) === 'Data').length;
  console.log([...lines, `${before.size} files before, ${after.size} after, ${same} identical. ${failed ? 'Bundles DIFFER' : data ? `Data identical (${data} files)` : 'No project data in the bundles'}`].join('\n'));
  return failed ? 1 : 0;
}

runCli(import.meta.url, main);
