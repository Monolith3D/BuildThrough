import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { sha256Bytes } from '../pipeline/builder_bundle_files.ts';
import { emitProgram, forget } from '../server/browser_build.ts';
import { CliParser, runCli } from '../server/cli_args.ts';
import { compareFileSets, mapPath, readPathMap, report } from './compare-files.ts';
import type { Digests, PathMap } from './compare-files.ts';
import { ROOT, atBase, run } from './pinned_guides.ts';

const RELATIVE = /(\bfrom\s*|\bimport\s*\(\s*|\bimport\s+|\bnew URL\(\s*)(['"])(\.\.?\/[^'"\n]*)\2/g;

export function movedText(text: string, file: string, map: PathMap): string {
  const [to] = mapPath(map, file), from = path.posix.dirname(file);
  return text.replace(RELATIVE, (whole, lead: string, quote: string, specifier: string) => {
    const target = path.posix.join(from, specifier), [moved] = mapPath(map, target);
    if (to === file && moved === target) return whole;
    const relative = path.posix.relative(path.posix.dirname(to), moved) + (specifier.endsWith('/') ? '/' : '');
    return lead + quote + (relative.startsWith('.') ? relative : './' + relative) + quote;
  });
}

function emittedFiles(root: string): Map<string, string> {
  try {
    const files = new Map<string, string>();
    for (const [file, text] of emitProgram(root)) if (/\.[cm]?js$/.test(file)) files.set(path.relative(root, file).split(path.sep).join('/'), text);
    if (!files.size) throw new Error(`The browser program at ${root} emits no JavaScript`);
    return new Map([...files].sort(([a], [b]) => a < b ? -1 : 1));
  } finally {
    forget(root);
  }
}

const digests = (files: ReadonlyMap<string, string>, text: (file: string, content: string) => string = (_, content) => content): Digests =>
  new Map([...files].map(([file, content]) => [file, sha256Bytes(Buffer.from(text(file, content), 'utf8'))]));

function checkoutRoot(input: string): string | null {
  if (!fs.statSync(input, { throwIfNoEntry: false })?.isDirectory()) return null;
  const root = path.resolve(input), nested = path.join(root, 'builder');
  return fs.existsSync(path.join(root, 'tsconfig.json')) || !fs.existsSync(path.join(nested, 'tsconfig.json')) ? root : nested;
}

function emittedAt(input: string): Map<string, string> {
  const root = checkoutRoot(input);
  if (root) return emittedFiles(root);
  const commit = run(['git', '-C', ROOT, 'rev-parse', '--verify', '--end-of-options', `${input}^{commit}`]).trim();
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'compare-emitted-'));
  const skip = process.env['GIT_LFS_SKIP_SMUDGE'];
  process.env['GIT_LFS_SKIP_SMUDGE'] = '1';
  try {
    return atBase(commit, scratch, emittedFiles);
  } finally {
    if (skip === undefined) delete process.env['GIT_LFS_SKIP_SMUDGE']; else process.env['GIT_LFS_SKIP_SMUDGE'] = skip;
    fs.rmSync(scratch, { recursive: true, force: true });
  }
}

export function main(argv: string[]): number {
  const parser = new CliParser('compare-emitted.ts', 'List the emitted browser JavaScript files whose bytes differ between two commits or checkouts.');
  parser.positional('before', { help: 'a commit or a checkout folder' });
  parser.positional('after', { help: 'a commit or a checkout folder' });
  parser.option('--map', { help: 'a JSON object of moved paths, old to new (files or folders)' });
  parser.option('--out', { help: 'a folder for emitted-before.json and emitted-after.json, each file\'s digest' });
  const args = parser.parse(argv);
  const map = readPathMap(args.map as string | null, file => file.replace(/\.ts$/, '.js'));
  const before = emittedAt(String(args.before)), after = emittedAt(String(args.after));
  if (args.out) {
    fs.mkdirSync(String(args.out), { recursive: true });
    for (const [side, files] of [['before', before], ['after', after]] as const) {
      fs.writeFileSync(path.join(String(args.out), `emitted-${side}.json`), JSON.stringify(Object.fromEntries(digests(files)), null, 1) + '\n');
    }
  }
  const result = compareFileSets(digests(before, (file, text) => movedText(text, file, map)), digests(after), map);
  const failed = report(result, () => 'JavaScript', new Set(['JavaScript']));
  console.log(`${before.size} emitted files before, ${after.size} after, ${result.same} identical${map.length ? ' under the map' : ''}. ${failed ? 'Emitted JavaScript DIFFERS' : 'Emitted JavaScript identical'}`);
  return failed ? 1 : 0;
}

runCli(import.meta.url, main);
