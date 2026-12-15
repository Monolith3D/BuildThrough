import fs from 'node:fs';
import path from 'node:path';
import { address, identity as dataIdentity } from '../pipeline/builder_data_assets.ts';
import { posixRelative, sha256File, walk } from '../pipeline/builder_bundle_files.ts';
import { identity as runtimeIdentity, prefix } from '../pipeline/builder_runtime_assets.ts';
import { CliParser, runCli } from '../server/cli_args.ts';
import { compareFileSets, readPathMap, report, type Digests } from './compare-files.ts';
import { DATA_DIR } from '../server/project_files.ts';

const RUNTIME = /(^|\/)_runtime\/[0-9a-f]{64}(?=\/|$)/;
const DATA_ADDRESS = /^(variants\/.+)\.[0-9a-f]{64}(\.json)$/;
const STAMPS = new Set(['builder-version.json', 'bundle-manifest.json']);
const CODE = /\.(?:html|[cm]?js|css)$/;

export const logicalPath = (file: string): string => file.replace(RUNTIME, '$1_runtime').replace(DATA_ADDRESS, '$1$2');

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

export function main(argv: string[]): number {
  const args = new CliParser('compare-bundles.ts', 'Compare two packaged Builder bundles: data byte-identical, code and assets listed.')
    .positional('before').positional('after').option('--map', { help: 'a JSON object of moved paths, old to new (files or folders)' }).parse(argv);
  const before = bundleDigests(path.resolve(String(args.before)));
  const after = bundleDigests(path.resolve(String(args.after)));
  const result = compareFileSets(before, after, readPathMap(args.map as string | null, logicalPath));
  const failed = report(result, (from, to) => kindOf(from) === 'Data' || kindOf(to) === 'Data' ? 'Data' : kindOf(to), new Set(['Data']));
  const data = [...before.keys()].filter(f => kindOf(f) === 'Data').length;
  console.log(`${before.size} files before, ${after.size} after, ${result.same} identical. ${failed ? 'Bundles DIFFER' : data ? `Data identical (${data} files)` : 'No project data in the bundles'}`);
  return failed ? 1 : 0;
}

runCli(import.meta.url, main);
