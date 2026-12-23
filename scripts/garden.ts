import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import ts from 'typescript';
import { DATA_DIR } from '../server/project_files.ts';
import { jsTestFiles } from './affected.ts';
import { TRUNK, TRUNK_REF, gitText, runText } from './script_utils.ts';

const ROOT = path.resolve(process.env['GARDEN_ROOT'] ?? path.join(import.meta.dirname, '..'));
export const SIZE_BASELINE = 'scripts/size-baseline.json';
const GROWTH_LIMIT = 100;
const OLD_BRANCH_SECONDS = 14 * 86400;
const FOLDERS = '^(core|builder|server|pipeline|scripts)\\/.+\\.';
const CODE = new RegExp(`${FOLDERS}(ts|mjs|js|py|css)$`), SCRIPT = new RegExp(`${FOLDERS}(ts|mjs|js)$`);
const TEST_CODE = /(^|\/)tests\/|\.(test|support)\.[cm]?[jt]s$|\.d\.[cm]?ts$/, TEST_SOURCE = /(?<!\.d)\.[cm]?[jt]s$/;
const TEXT = /\.(ts|mjs|js|json|md|html|yml|css|py)$/;
const ROOT_DOCUMENTS = ['README.md', 'AGENTS.md', '.github/CONTRIBUTING.md'];
const ALLOWED_GROWTH: Record<string, number> = { commentLines: 0, testFiles: 3, weeds: 0 };

const names = (root: string, ...args: string[]): string[] => gitText([...args, '-z'], { cwd: root }).split('\0').filter(Boolean);
const checkoutFiles = (root: string): string[] => names(root, 'ls-files', '--cached', '--others', '--exclude-standard').filter(file => fs.existsSync(path.join(root, file)));

export const sizeAllowance = (key: string, baseline: number): number => ALLOWED_GROWTH[key] ?? (key.endsWith('Bytes') ? Math.max(64, Math.floor(baseline / 100)) : 0);

function commentLines(file: string, text: string): number {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true), seen = new Map<number, number>();
  const visit = (node: ts.Node): void => {
    for (const { pos, end } of [...ts.getLeadingCommentRanges(text, node.pos) ?? [], ...ts.getTrailingCommentRanges(text, node.end) ?? []]) seen.set(pos, text.slice(pos, end).split('\n').length);
    for (const child of node.getChildren(source)) visit(child);
  };
  visit(source);
  return [...seen.values()].reduce((sum, lines) => sum + lines, 0);
}

export function measureSize(root = ROOT): Record<string, number> {
  const read = (file: string): string => fs.readFileSync(path.join(root, file), 'utf8'), bytes = (text: string): number => Buffer.byteLength(text);
  const requests = ['initialize', 'tools/list'].map((method, id) => JSON.stringify({ jsonrpc: '2.0', id, method, params: {} }) + '\n').join('');
  const [init, list] = runText(process.execPath, ['scripts/joins_mcp.ts'], { cwd: root, input: requests, timeout: 60000, label: 'scripts/joins_mcp.ts' })
    .trim().split('\n').map(line => (JSON.parse(line) as { result: Record<string, unknown> }).result);
  return {
    commentLines: checkoutFiles(root).filter(file => SCRIPT.test(file) && !TEST_CODE.test(file)).reduce((sum, file) => sum + commentLines(file, read(file)), 0),
    testFiles: jsTestFiles(root).length,
    mcpInstructionsBytes: bytes(String(init?.['instructions'])),
    mcpToolListJsonBytes: bytes(JSON.stringify(list?.['tools'])),
    authoringGuideBytes: bytes(read('docs/AUTHORING.md')),
    rootDocumentsBytes: ROOT_DOCUMENTS.reduce((sum, file) => sum + bytes(read(file)), 0),
    weeds: weeds(root, 0, false).length,
  };
}

export function weeds(root = ROOT, now = Date.now() / 1000, branches = true): string[] {
  const text = new Map(names(root, 'ls-files').filter(file => TEXT.test(file) && !file.startsWith(DATA_DIR) && fs.existsSync(path.join(root, file))).map(file => [file, fs.readFileSync(path.join(root, file), 'utf8')]));
  const wordsOf = (body: string): Set<string> => new Set(body.match(/[A-Za-z_$][\w$]*/g)), modulesOf = (body: string): Set<string> => new Set([...body.matchAll(/([\w.-]+)\.(?:ts|js|mjs)\b/g)].map(([, name]) => name ?? ''));
  const filesPer = (read: (body: string) => Set<string>): Map<string, number> => {
    const counts = new Map<string, number>();
    for (const body of text.values()) for (const key of read(body)) counts.set(key, (counts.get(key) ?? 0) + 1);
    return counts;
  };
  const wordFiles = filesPer(wordsOf), moduleFiles = filesPer(modulesOf), found: string[] = [];
  for (const [file, body] of text) {
    if (file.endsWith('.test.ts')) {
      const paths = [...body.matchAll(/['"`]([^'"`\s$]+)['"`]/g)].flatMap(([, name = '']) => [path.posix.join(path.posix.dirname(file), name), path.posix.normalize(name)]);
      const there = (name: string): boolean => name !== '.' && !name.startsWith('..') && !/\.test\.[jt]s$/.test(name) && [name, name.replace(/\.js$/, '.ts')].some(candidate => fs.existsSync(path.join(root, candidate)));
      if (!paths.some(there)) found.push(`test ${file}: names no path there is besides tests`);
    }
    if (!SCRIPT.test(file) || file.endsWith('.js') || TEST_CODE.test(file)) continue;
    const stem = path.posix.basename(file).replace(/\.(ts|mjs)$/, '');
    if ((moduleFiles.get(stem) ?? 0) === (modulesOf(body).has(stem) ? 1 : 0)) {
      found.push(`file ${file}: no other file names it`);
      continue;
    }
    for (const [, name = ''] of body.matchAll(/^export (?:declare )?(?:async )?(?:function\*?|const|let|class|abstract class|interface|type|enum) ([\w$]+)/gm)) {
      if (wordFiles.get(name) === 1 && body.split(/[^\w$]+/).filter(word => word === name).length === 1) found.push(`export ${file} ${name}: nothing names it`);
    }
  }
  for (const line of branches ? gitText(['for-each-ref', '--format=%(refname:short) %(committerdate:unix)', 'refs/remotes/origin'], { cwd: root }).trim().split('\n') : []) {
    const [ref = '', date] = line.split(' ');
    if (!date || ['origin', 'origin/HEAD', TRUNK_REF].includes(ref) || now - Number(date) < OLD_BRANCH_SECONDS) continue;
    const ahead = Number(gitText(['rev-list', '--count', `${TRUNK_REF}..${ref}`], { cwd: root }));
    if (ahead > 0) found.push(`branch ${ref}: ${ahead} commit(s) not on ${TRUNK}, last ${new Date(Number(date) * 1000).toISOString().slice(0, 10)}`);
  }
  return found.sort();
}

interface CodeSize { folders: Record<string, number>; total: number; tests: number }
function codeSize(files: readonly string[], read: (file: string) => string): CodeSize {
  const size: CodeSize = { folders: {}, total: 0, tests: 0 };
  for (const file of files) {
    const test = TEST_CODE.test(file);
    if (!(test ? TEST_SOURCE : CODE).test(file)) continue;
    const text = read(file), lines = text.split('\n').length - (text.endsWith('\n') ? 1 : 0), folder = file.split('/')[0] ?? '';
    if (test) size.tests += lines;
    else {
      size.total += lines;
      size.folders[folder] = (size.folders[folder] ?? 0) + lines;
    }
  }
  return size;
}

function growthAllowed(base: string): boolean {
  const fork = spawnSync('git', ['merge-base', base, 'HEAD'], { cwd: ROOT, encoding: 'utf8' }).stdout.trim() || base;
  const changed = new Set(names(ROOT, 'diff', '--name-only', '--relative', '--no-renames', fork)), then = names(ROOT, 'ls-tree', '-r', '--name-only', fork), now = checkoutFiles(ROOT);
  const here = (file: string): string => fs.readFileSync(path.join(ROOT, file), 'utf8');
  const from = codeSize(then, file => changed.has(file) ? gitText(['show', `${fork}:./${file}`], { cwd: ROOT }) : here(file)), to = codeSize(now, here);
  const signed = (count: number): string => `${count > 0 ? '+' : ''}${count}`, added = to.total - from.total;
  const folders = [...new Set([...Object.keys(from.folders), ...Object.keys(to.folders)])].sort().map(folder => `${folder} ${signed((to.folders[folder] ?? 0) - (from.folders[folder] ?? 0))}`);
  console.log(`code lines: ${to.total}, ${signed(added)} against ${base} (${folders.join(', ')})\ntest lines: ${to.tests}, ${signed(to.tests - from.tests)} against ${base}`);
  if (added <= GROWTH_LIMIT) return true;
  const title = process.env['GARDEN_PR_TITLE'] ?? '';
  const feature = title ? /^feat(\([^)]*\))?!?:/.test(title) : gitText(['rev-parse', '--abbrev-ref', 'HEAD'], { cwd: ROOT }).startsWith('feat/');
  if (feature || process.env['GARDEN_GROWTH_APPROVED'] === 'true') {
    console.log(`more than ${GROWTH_LIMIT} added code lines: allowed ${feature ? 'for a feature' : 'by the growth-approved label'}`);
    return true;
  }
  console.log(`FAIL: ${added} added code lines in a change that is not a feature. A fix, refactor or docs change may add ${GROWTH_LIMIT}. Make it smaller, move the new capability into its own feat pull request, or ask a maintainer for the growth-approved label.`);
  return false;
}

function check(base: string | undefined, lower: boolean): number {
  const file = path.join(ROOT, SIZE_BASELINE), committed = JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, number>, now = Object.entries(measureSize());
  const shown = base ? spawnSync('git', ['show', `${base}:./${SIZE_BASELINE}`], { cwd: ROOT, encoding: 'utf8' }) : null;
  const before = shown?.status === 0 ? JSON.parse(shown.stdout) as Record<string, number> : committed;
  const rows = now.map(([key, value]) => {
    const was = committed[key], limit = was === undefined ? 0 : sizeAllowance(key, was);
    return { key, value, was, limit, above: was === undefined || value > was + limit };
  });
  for (const { key, value, was, above } of rows) console.log(`${key}: ${value} of ${was ?? 'none'}${above ? ', above' : ''}`);
  for (const { key, value, was = value, limit, above } of rows) if (value > was && !above) console.log(`allowed small growth: ${key} +${value - was} (limit ${limit})`);
  for (const [key, value] of Object.entries(committed)) if (value > (before[key] ?? value)) console.log(`This change raises ${key}: ${before[key] ?? 0} -> ${value}`);
  const above = rows.some(row => row.above), grows = !base || growthAllowed(base);
  if (above) console.log(`FAIL: above ${SIZE_BASELINE} by more than its allowance. Make it smaller, or raise the number in the same commit.`);
  if (above || !grows) return 1;
  if (lower) {
    fs.writeFileSync(file, JSON.stringify(Object.fromEntries(rows.map(({ key, value, was = value }) => [key, Math.min(value, was)])), null, 2) + '\n');
    console.log(`Lowered ${SIZE_BASELINE} to what is measured.`);
  } else if (rows.some(({ value, was = value }) => value < was)) console.log('Some numbers can come down: node scripts/garden.ts check --lower');
  return 0;
}

if (import.meta.main) {
  const { positionals: [command], values } = parseArgs({ allowPositionals: true, options: { base: { type: 'string' }, lower: { type: 'boolean', default: false }, out: { type: 'string' }, jobs: { type: 'string' }, files: { type: 'string' }, sample: { type: 'string', default: '2000' } } });
  if (command === 'check') process.exitCode = check(values.base || undefined, values.lower);
  else if (command === 'weeds') console.log([...weeds(), `Weeds: ${weeds().length}`].join('\n'));
  else if (command === 'census' && values.out) await (await import('./test_census.ts')).census(ROOT, path.resolve(values.out), values.files?.split(',') ?? jsTestFiles(ROOT), Number(values.jobs ?? Math.min(6, os.availableParallelism())), Number(values.sample));
  else {
    process.stderr.write('Usage: node scripts/garden.ts check [--base <ref>] [--lower]\n       node scripts/garden.ts weeds\n       node scripts/garden.ts census --out <dir> [--jobs N] [--files a,b] [--sample N]\n');
    process.exitCode = 2;
  }
}
