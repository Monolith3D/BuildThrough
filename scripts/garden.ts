import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { registerHooks } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import type { TestEvent } from 'node:test/reporters';
import { fileURLToPath, pathToFileURL } from 'node:url';
import v8 from 'node:v8';
import { TRUNK, TRUNK_REF } from './trunk.ts';
import { DATA_DIR } from '../server/project_files.ts';

const SERVE_ENV = 'GARDEN_SERVE';
const served = process.env[SERVE_ENV];
if (served !== undefined) {
  const table = JSON.parse(fs.readFileSync(served, 'utf8')) as Record<string, string>;
  const format = (url: string): string => url.endsWith('.ts') ? 'module-typescript' : 'module';
  registerHooks({
    resolve(specifier, context, next) {
      if (/^(\.|\/|file:)/.test(specifier)) {
        const url = new URL(specifier, context.parentURL ?? pathToFileURL(process.cwd() + '/').href).href;
        if (url in table && !fs.existsSync(fileURLToPath(url))) return { url, format: format(url), shortCircuit: true };
      }
      return next(specifier, context);
    },
    load(url, context, next) {
      const file = table[url];
      return file === undefined ? next(url, context) : { format: format(url), source: fs.readFileSync(file, 'utf8'), shortCircuit: true };
    },
  });
  if (process.env['NODE_V8_COVERAGE']) {
    for (const signal of ['SIGTERM', 'SIGINT'] as const) {
      process.once(signal, () => {
        v8.takeCoverage();
        if (process.listenerCount(signal) === 0) process.kill(process.pid, signal);
      });
    }
  }
}

const MARK = '\u0001garden ';

export default async function* reporter(source: AsyncIterable<TestEvent>): AsyncGenerator<string> {
  for await (const event of source) {
    if (event.type === 'test:start') yield `\n${MARK}${JSON.stringify(['start', event.data.nesting, event.data.name])}\n`;
    if (event.type === 'test:pass' || event.type === 'test:fail') {
      const skipped = event.type === 'test:pass' && ((event.data.skip ?? false) !== false || (event.data.todo ?? false) !== false);
      const status = event.type === 'test:fail' ? 'fail' : skipped ? 'skip' : 'pass';
      yield `\n${MARK}${JSON.stringify([status, event.data.nesting, event.data.name, event.data.details.type ?? 'test'])}\n`;
    }
  }
}

const ROOT = path.resolve(process.env['GARDEN_ROOT'] ?? path.join(import.meta.dirname, '..'));
const CAP = 60;
const GAP_FILES = 12;
const NOT_MUTATED = /(^|\/)tests\/|\.test\.ts$|\.support\.ts$|^retired\/|^node_modules\//;
const MUTATED = /\.(ts|js|mjs)$/;

const sha = (text: string): string => createHash('sha1').update(text).digest('hex');
const posixRel = (file: string, root: string): string => path.relative(root, file).split(path.sep).join('/');
const escapeRegExp = (text: string): string => text.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');

function git(args: string[], cwd = ROOT): string {
  const result = spawnSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 2 ** 28 });
  if (result.status !== 0) throw new Error(`git ${args.join(' ')}: ${result.stderr.trim()}`);
  return result.stdout;
}

function sandbox(): string {
  const top = fs.mkdtempSync(path.join(os.tmpdir(), 'builder-garden-'));
  const box = path.join(top, git(['rev-parse', '--show-prefix']).trim());
  const keep = (source: string): boolean => {
    const name = path.basename(source);
    return !(path.dirname(source) === ROOT && (name === 'node_modules' || name === '.git')) && !(name.startsWith('.') && !['.github', '.githooks', '.gitattributes', '.gitignore'].includes(name));
  };
  fs.cpSync(ROOT, box, { recursive: true, filter: keep });
  fs.symlinkSync(path.join(ROOT, 'node_modules'), path.join(box, 'node_modules'), 'dir');
  fs.writeFileSync(path.join(top, '.git'), 'gitdir: ' + git(['rev-parse', '--absolute-git-dir']).trim() + '\n');
  return box;
}

type Status = 'pass' | 'fail' | 'skip';
interface Run { cases: Map<string, Status>; started: Set<string>; duplicates: string[]; ms: number; timedOut: boolean; coverage: Coverage | null }
interface RunOptions { serve?: Record<string, string> | undefined; names?: string[] | undefined; coverage?: boolean; timeoutMs?: number }

const pathOf = new Map<string, string[]>();
const keyOf = (names: string[]): string => {
  const key = names.join(' > ');
  pathOf.set(key, names);
  return key;
};
const pattern = (key: string): string => `^${(pathOf.get(key) ?? [key]).map(escapeRegExp).join(' ')}$`;
const NO_CASE = '^garden: no case$';

async function runTest(box: string, file: string, options: RunOptions = {}): Promise<Run> {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'builder-garden-run-'));
  const env: NodeJS.ProcessEnv = { ...process.env, TMPDIR: scratch, GIT_OPTIONAL_LOCKS: '0' };
  delete env['NODE_TEST_CONTEXT'];
  delete env[SERVE_ENV];
  delete env['NODE_V8_COVERAGE'];
  const self = pathToFileURL(import.meta.filename).href;
  if ((options.serve && Object.keys(options.serve).length) || options.coverage) {
    const table = path.join(scratch, 'serve.json');
    fs.writeFileSync(table, JSON.stringify(options.serve ?? {}));
    env[SERVE_ENV] = table;
    env['NODE_OPTIONS'] = `${env['NODE_OPTIONS'] ?? ''} --import=${self}`.trim();
  }
  const coverageDir = path.join(scratch, 'coverage');
  if (options.coverage) env['NODE_V8_COVERAGE'] = coverageDir;
  const names = options.names;
  const patterns = names === undefined ? [] : names.length ? names.map(pattern) : [NO_CASE];
  const args = [`--test-reporter=${self}`, ...patterns.map(p => `--test-name-pattern=${p}`), file, ...(names?.length ? ['--full'] : [])];
  const started = performance.now();
  const child = spawn(process.execPath, args, { cwd: box, env, detached: true, stdio: ['ignore', 'pipe', 'ignore'] });
  const out: Buffer[] = [];
  child.stdout.on('data', (chunk: Buffer) => out.push(chunk));
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    try { process.kill(-(child.pid ?? 0), 'SIGKILL'); } catch { /* already gone */ }
  }, options.timeoutMs ?? 600_000);
  await new Promise<void>(resolve => child.on('close', () => { resolve(); }));
  clearTimeout(timer);
  const ms = performance.now() - started;
  const stack: string[] = [];
  const startedKeys = new Set<string>();
  const ended: Array<{ key: string; parents: string[]; status: Status; kind: string }> = [];
  for (const line of Buffer.concat(out).toString('utf8').split('\n')) {
    if (!line.startsWith(MARK)) continue;
    const [what, nesting, name, kind] = JSON.parse(line.slice(MARK.length)) as [string, number, string, string?];
    if (what === 'start') {
      stack.length = nesting;
      stack.push(name);
      startedKeys.add(keyOf(stack));
      continue;
    }
    const names = [...stack.slice(0, nesting), name];
    ended.push({ key: keyOf(names), parents: names.slice(0, -1).map((_, i) => keyOf(names.slice(0, i + 1))), status: what as Status, kind: kind ?? 'test' });
  }
  const suites = new Set(ended.filter(e => e.kind === 'suite').map(e => e.key));
  const cases = new Map<string, Status>();
  const duplicates: string[] = [];
  for (const entry of ended) {
    if (entry.kind === 'suite' || !entry.parents.every(parent => suites.has(parent))) continue;
    if (cases.has(entry.key)) duplicates.push(entry.key);
    cases.set(entry.key, entry.status);
  }
  const coverage = options.coverage && fs.existsSync(coverageDir) ? readCoverage(coverageDir, box) : null;
  fs.rmSync(scratch, { recursive: true, force: true });
  return { cases, started: startedKeys, duplicates, ms, timedOut, coverage };
}

type Coverage = Map<string, Uint8Array>;
const EMPTY: Coverage = new Map();

function readCoverage(dir: string, box: string): Coverage {
  const covered: Coverage = new Map();
  for (const name of fs.readdirSync(dir)) {
    const document = JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8')) as { result: Array<{ url: string; functions: Array<{ ranges: Array<{ startOffset: number; endOffset: number; count: number }> }> }> };
    for (const script of document.result) {
      if (!script.url.startsWith('file:')) continue;
      const rel = posixRel(fileURLToPath(script.url), box);
      if (rel.startsWith('..') || NOT_MUTATED.test(rel) || !MUTATED.test(rel)) continue;
      const ranges = script.functions.flatMap(fn => fn.ranges).sort((a, b) => (b.endOffset - b.startOffset) - (a.endOffset - a.startOffset));
      const flags = new Uint8Array(ranges.reduce((most, range) => Math.max(most, range.endOffset), 0));
      for (const range of ranges) flags.fill(range.count > 0 ? 1 : 0, range.startOffset, range.endOffset);
      const before = covered.get(rel);
      if (!before) { covered.set(rel, flags); continue; }
      const merged = new Uint8Array(Math.max(before.length, flags.length));
      for (let i = 0; i < merged.length; i++) merged[i] = (before[i] ?? 0) | (flags[i] ?? 0);
      covered.set(rel, merged);
    }
  }
  return covered;
}

const runs = (coverage: Coverage | null, m: Mutant): boolean => coverage?.get(m.file)?.[m.start] === 1;

export interface Mutant { id: string; file: string; line: number; op: string; start: number; end: number; replacement: string; text: string }

const SWAP: Record<string, string> = {
  '===': '!==', '!==': '===', '==': '!=', '!=': '==', '<': '>=', '<=': '>', '>': '<=', '>=': '<',
  '&&': '||', '||': '&&', '??': '&&', '+': '-', '-': '+', '*': '/', '/': '*',
};

type TS = typeof import('typescript');
let tsModule: TS | null = null;
async function typescript(): Promise<TS> {
  tsModule ??= (await import('typescript')).default;
  return tsModule;
}

const mutantCache = new Map<string, Mutant[]>();

function mutantsOf(ts: TS, box: string, rel: string): Mutant[] {
  const cached = mutantCache.get(rel);
  if (cached) return cached;
  const source = fs.readFileSync(path.join(box, rel), 'utf8');
  const file = ts.createSourceFile(rel, source, ts.ScriptTarget.Latest, true, rel.endsWith('.ts') ? ts.ScriptKind.TS : ts.ScriptKind.JS);
  const found: Array<Omit<Mutant, 'id' | 'line' | 'text'>> = [];
  const add = (op: string, start: number, end: number, replacement: string): void => { found.push({ file: rel, op, start, end, replacement }); };
  const visit = (node: import('typescript').Node): void => {
    if (ts.isTypeNode(node) || ts.isImportDeclaration(node) || ts.isExportDeclaration(node) || ts.isInterfaceDeclaration(node) || ts.isTypeAliasDeclaration(node)) return;
    if (ts.isBinaryExpression(node)) {
      const token = node.operatorToken.getText(file);
      const swap = SWAP[token];
      const stringy = (side: import('typescript').Expression): boolean => ts.isStringLiteralLike(side) || ts.isTemplateExpression(side);
      if (swap && !(token === '+' && (stringy(node.left) || stringy(node.right)))) add(`${token} -> ${swap}`, node.operatorToken.getStart(file), node.operatorToken.getEnd(), swap);
    } else if (node.kind === ts.SyntaxKind.TrueKeyword || node.kind === ts.SyntaxKind.FalseKeyword) {
      const flipped = node.kind === ts.SyntaxKind.TrueKeyword ? 'false' : 'true';
      add(`${node.getText(file)} -> ${flipped}`, node.getStart(file), node.getEnd(), flipped);
    } else if (ts.isPrefixUnaryExpression(node) && node.operator === ts.SyntaxKind.ExclamationToken) {
      add('!x -> x', node.getStart(file), node.operand.getStart(file), '');
    } else if (ts.isReturnStatement(node) && node.expression) {
      add('return x -> return undefined', node.expression.getStart(file), node.expression.getEnd(), 'undefined');
    } else if ((ts.isFunctionDeclaration(node) || ts.isMethodDeclaration(node) || ts.isFunctionExpression(node) || ts.isArrowFunction(node)) && node.body && ts.isBlock(node.body) && node.body.statements.length) {
      add('body -> {}', node.body.getStart(file) + 1, node.body.getEnd() - 1, '');
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  const occurrences = new Map<string, number>();
  const lines = source.split('\n');
  const mutants = found.map(mutant => {
    const { line } = file.getLineAndCharacterOfPosition(mutant.start);
    const text = (lines[line] ?? '').trim();
    const key = `${rel}|${mutant.op}|${sha(text).slice(0, 12)}`;
    const n = occurrences.get(key) ?? 0;
    occurrences.set(key, n + 1);
    return { ...mutant, id: `${key}|${String(n)}`, line: line + 1, text: text.slice(0, 160) };
  });
  mutantCache.set(rel, mutants);
  return mutants;
}

function executed(ts: TS, box: string, coverage: Coverage | null, load: Coverage | null): Mutant[] {
  const out: Array<{ m: Mutant; key: string; loading: boolean }> = [];
  for (const rel of [...(coverage ?? EMPTY).keys()].sort()) {
    if (!fs.existsSync(path.join(box, rel))) continue;
    for (const m of mutantsOf(ts, box, rel)) if (runs(coverage, m)) out.push({ m, key: sha(m.id), loading: runs(load, m) });
  }
  out.sort((a, b) => Number(a.loading) - Number(b.loading) || (a.key < b.key ? -1 : 1));
  return out.map(entry => entry.m);
}

function serveMutant(box: string, scratch: string, mutant: Mutant): Record<string, string> {
  const target = path.join(scratch, sha(mutant.id) + path.extname(mutant.file));
  if (!fs.existsSync(target)) {
    const source = fs.readFileSync(path.join(box, mutant.file), 'utf8');
    fs.writeFileSync(target, source.slice(0, mutant.start) + mutant.replacement + source.slice(mutant.end));
  }
  return { [pathToFileURL(path.join(box, mutant.file)).href]: target };
}

async function parallel<T>(jobs: number, tasks: Array<() => Promise<T>>): Promise<T[]> {
  const results: T[] = new Array<T>(tasks.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(jobs, tasks.length) }, async () => {
    for (let i = next++; i < tasks.length; i = next++) results[i] = await (tasks[i] as () => Promise<T>)();
  }));
  return results;
}

function killedCases(baseline: Map<string, Status>, run: Run, names: string[]): string[] {
  return names.filter(name => baseline.get(name) === 'pass'
    && (run.cases.get(name) === 'fail' || (run.timedOut && run.started.has(name) && run.cases.get(name) !== 'pass')));
}

const timeoutFor = (ms: number): number => Math.max(20_000, ms * 4);

async function casesOf(ts: TS, box: string, file: string, names: string[], jobs: number, timeoutMs: number, serve?: Record<string, string>): Promise<{ alone: Map<string, Status>; mutants: Map<string, Mutant[]> }> {
  const load = await runTest(box, file, { serve, names: [], coverage: true, timeoutMs });
  const alone = await parallel(jobs, names.map(name => () => runTest(box, file, { serve, names: [name], coverage: true, timeoutMs })));
  return {
    alone: new Map(names.map((name, i) => [name, alone[i]?.cases.get(name) ?? 'fail'])),
    mutants: new Map(names.map((name, i) => [name, executed(ts, box, alone[i]?.coverage ?? null, load.coverage)])),
  };
}

interface Judged { name: string; status: Status; kill: Mutant | null; pool: number }

async function judge(ts: TS, box: string, scratch: string, file: string, names: string[], jobs: number, timeoutMs: number): Promise<Judged[]> {
  const { alone, mutants } = await casesOf(ts, box, file, names, jobs, timeoutMs);
  const pools = new Map([...mutants].map(([name, list]) => [name, list.slice(0, CAP)]));
  const open = new Set(names.filter(name => alone.get(name) === 'pass'));
  const kills = new Map<string, Mutant>();
  const tried = new Set<string>();
  for (let round = 0; open.size && [...open].some(name => (pools.get(name)?.length ?? 0) > round); round++) {
    const batch = new Map<string, Mutant>();
    for (const name of open) {
      const m = pools.get(name)?.[round];
      if (m && !tried.has(m.id)) batch.set(m.id, m);
    }
    const list = [...batch.values()].sort((a, b) => a.id.localeCompare(b.id));
    const targets = [...open];
    const results = await parallel(jobs, list.map(m => () => runTest(box, file, { serve: serveMutant(box, scratch, m), names: targets, timeoutMs })));
    list.forEach((m, i) => {
      tried.add(m.id);
      for (const name of killedCases(alone, results[i] as Run, targets)) if (!kills.has(name)) kills.set(name, m);
    });
    for (const name of kills.keys()) open.delete(name);
  }
  return names.map(name => ({ name, status: alone.get(name) ?? 'fail', kill: kills.get(name) ?? null, pool: pools.get(name)?.length ?? 0 }));
}

export const SIZE_BASELINE = 'scripts/size-baseline.json';
const ALLOWED_LINES: Record<string, number> = { commentLines: 0, testFiles: 3, weeds: 0 };
const GROWTH_LIMIT = 100;

export function sizeAllowance(key: string, baseline: number): number {
  if (key in ALLOWED_LINES) return ALLOWED_LINES[key] ?? 0;
  return key.endsWith('Bytes') ? Math.max(64, Math.floor(baseline / 100)) : 0;
}
const CODE = /^(core|builder|server|pipeline|scripts)\/.+\.(ts|mjs|js|py|css)$/;
const COMMENT_SOURCE = /^(core|builder|server|pipeline|scripts)\/.+\.(ts|mjs|js)$/;
const TEST_CODE = /(^|\/)tests\/|\.(test|support)\.[cm]?[jt]s$|\.d\.[cm]?ts$/;
const TEST_SOURCE = /(?<!\.d)\.[cm]?[jt]s$/;
const ROOT_DOCUMENTS = ['README.md', 'AGENTS.md', '.github/CONTRIBUTING.md'];

function countCommentLines(ts: TS, file: string, text: string): number {
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, file.endsWith('.ts') ? ts.ScriptKind.TS : ts.ScriptKind.JS);
  const seen = new Map<number, number>();
  const collect = (ranges: readonly import('typescript').CommentRange[] | undefined): void => {
    if (!ranges) return;
    for (const r of ranges) {
      if (r.pos === 0 && text.startsWith('#!')) continue;
      if (!seen.has(r.pos)) seen.set(r.pos, r.end);
    }
  };
  const visit = (node: import('typescript').Node): void => {
    collect(ts.getLeadingCommentRanges(text, node.pos));
    collect(ts.getTrailingCommentRanges(text, node.end));
    for (const child of node.getChildren(sf)) visit(child);
  };
  visit(sf);
  let total = 0;
  for (const [start, end] of seen) total += text.slice(start, end).split('\n').length;
  return total;
}

export async function measureSize(root = ROOT): Promise<Record<string, number>> {
  const ts = await typescript();
  const tracked = git(['ls-files', '-z', '--cached', '--others', '--exclude-standard'], root).split('\0')
    .filter(file => !TEST_CODE.test(file) && fs.existsSync(path.join(root, file)));
  const commentFiles = tracked.filter(file => COMMENT_SOURCE.test(file));
  const requests = ['initialize', 'tools/list'].map((method, i) => JSON.stringify({ jsonrpc: '2.0', id: i + 1, method, params: {} })).join('\n') + '\n';
  const mcp = spawnSync(process.execPath, ['scripts/joins_mcp.ts'], { cwd: root, input: requests, encoding: 'utf8', timeout: 60000, maxBuffer: 2 ** 28 });
  if (mcp.status !== 0) throw new Error(`scripts/joins_mcp.ts: ${mcp.stderr.trim()}`);
  const [init, list] = mcp.stdout.trim().split('\n').map(line => (JSON.parse(line) as { result: Record<string, unknown> }).result);
  const read = (file: string): string => fs.readFileSync(path.join(root, file), 'utf8');
  const bytes = (text: string): number => Buffer.byteLength(text);
  return {
    commentLines: commentFiles.reduce((sum, file) => sum + countCommentLines(ts, file, read(file)), 0),
    testFiles: (await import('./affected.ts')).jsTestFiles(root).length,
    mcpInstructionsBytes: bytes(String(init?.['instructions'])),
    mcpToolListJsonBytes: bytes(JSON.stringify(list?.['tools'])),
    authoringGuideBytes: bytes(read('docs/AUTHORING.md')),
    rootDocumentsBytes: ROOT_DOCUMENTS.reduce((sum, file) => sum + bytes(read(file)), 0),
    weeds: weeds(root, 0, false).length,
  };
}

const SOURCE = /^(core|builder|server|pipeline|scripts)\/.+\.(ts|mjs)$/;
const TEXT = /\.(ts|mjs|js|json|md|html|yml|css|py)$/;
const DAY = 86400;

export function weeds(root = ROOT, now = Date.now() / 1000, branches = true): string[] {
  const tracked = git(['ls-files', '-z'], root).split('\0').filter(file => TEXT.test(file) && !file.startsWith(DATA_DIR) && fs.existsSync(path.join(root, file)));
  const text = new Map(tracked.map(file => [file, fs.readFileSync(path.join(root, file), 'utf8')]));
  const words = (body: string): Set<string> => new Set(body.match(/[A-Za-z_$][\w$]*/g));
  const modules = (body: string): Set<string> => new Set([...body.matchAll(/([\w.-]+)\.(?:ts|js|mjs)\b/g)].map(([, name]) => name ?? ''));
  const index = (read: (body: string) => Set<string>): Map<string, number> => {
    const counts = new Map<string, number>();
    for (const body of text.values()) for (const key of read(body)) counts.set(key, (counts.get(key) ?? 0) + 1);
    return counts;
  };
  const [wordFiles, moduleFiles] = [index(words), index(modules)];
  const out: string[] = [];
  for (const [file, body] of text) {
    if (!SOURCE.test(file) || TEST_CODE.test(file) || file.endsWith('.d.ts')) continue;
    const stem = path.posix.basename(file).replace(/\.(ts|mjs)$/, '');
    if ((moduleFiles.get(stem) ?? 0) === (modules(body).has(stem) ? 1 : 0)) { out.push(`file ${file}: no other file names it`); continue; }
    for (const [, name = ''] of body.matchAll(/^export (?:declare )?(?:async )?(?:function\*?|const|let|class|abstract class|interface|type|enum) ([\w$]+)/gm)) {
      const own = body.match(new RegExp(`(?<![\\w$])${escapeRegExp(name)}(?![\\w$])`, 'g'))?.length ?? 0;
      if (own === 1 && wordFiles.get(name) === 1) out.push(`export ${file} ${name}: nothing names it`);
    }
  }
  for (const [file, body] of text) {
    if (!/\.test\.ts$/.test(file)) continue;
    const paths = [...body.matchAll(/['"`]([^'"`\s$]+)['"`]/g)].flatMap(([, name = '']) => [path.posix.join(path.posix.dirname(file), name), path.posix.normalize(name)]);
    const there = (name: string): boolean => name !== '.' && !name.startsWith('..') && !/\.test\.[jt]s$/.test(name)
      && [name, name.replace(/\.js$/, '.ts')].some(candidate => fs.existsSync(path.join(root, candidate)));
    if (!paths.some(there)) out.push(`test ${file}: names no path there is besides tests`);
  }
  for (const line of branches ? git(['for-each-ref', '--format=%(refname:short) %(committerdate:unix)', 'refs/remotes/origin'], root).split('\n') : []) {
    const [ref, date] = line.split(' ');
    if (!ref || !date || ['origin', 'origin/HEAD', TRUNK_REF].includes(ref) || now - Number(date) < 14 * DAY) continue;
    const ahead = Number(git(['rev-list', '--count', `${TRUNK_REF}..${ref}`], root).trim());
    if (ahead > 0) out.push(`branch ${ref}: ${String(ahead)} commit(s) not on ${TRUNK}, last ${new Date(Number(date) * 1000).toISOString().slice(0, 10)}`);
  }
  return out.sort();
}

interface Toolkit {
  ts: TS;
  affected: typeof import('./affected.ts');
  box: string;
  scratch: string;
  jobs: number;
}

async function toolkit(jobs: number): Promise<Toolkit> {
  const kit = {
    ts: await typescript(),
    affected: await import('./affected.ts'),
    box: sandbox(),
    scratch: fs.mkdtempSync(path.join(os.tmpdir(), 'builder-garden-mutants-')),
    jobs,
  };
  for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, () => { finish(kit); process.exit(130); });
  if (fs.existsSync(path.join(kit.box, 'tsconfig.json'))) {
    const { refresh } = await import('../server/browser_build.ts');
    const broken = Object.keys(refresh(kit.box).failed);
    if (broken.length) {
      finish(kit);
      throw new Error('the browser modules do not compile: ' + broken.join(', '));
    }
  }
  return kit;
}

function finish(kit: Toolkit): void {
  let top = kit.box;
  while (!path.basename(top).startsWith('builder-garden-') && path.dirname(top) !== top) top = path.dirname(top);
  fs.rmSync(top, { recursive: true, force: true });
  fs.rmSync(kit.scratch, { recursive: true, force: true });
}

interface CodeSize { folders: Record<string, number>; tests: number }

const counted = (file: string): boolean => TEST_CODE.test(file) ? TEST_SOURCE.test(file) : CODE.test(file);

function codeSize(files: Array<[string, string]>): CodeSize {
  const size: CodeSize = { folders: {}, tests: 0 };
  for (const [file, text] of files) {
    const lines = text.split('\n').length - (text.endsWith('\n') ? 1 : 0);
    const folder = file.slice(0, file.indexOf('/'));
    if (TEST_CODE.test(file)) size.tests += lines;
    else size.folders[folder] = (size.folders[folder] ?? 0) + lines;
  }
  return size;
}

function checkoutCode(): Array<[string, string]> {
  return git(['ls-files', '-z', '--cached', '--others', '--exclude-standard']).split('\0')
    .filter(file => counted(file) && fs.existsSync(path.join(ROOT, file)))
    .map(file => [file, fs.readFileSync(path.join(ROOT, file), 'utf8')]);
}

function commitCode(rev: string): Array<[string, string]> {
  const files = git(['ls-tree', '-r', '-z', '--name-only', rev]).split('\0').filter(counted);
  const batch = spawnSync('git', ['cat-file', '--batch'], { cwd: ROOT, input: files.map(file => `${rev}:./${file}\n`).join(''), maxBuffer: 2 ** 28 });
  if (batch.status !== 0) throw new Error(`git cat-file --batch: ${batch.stderr.toString().trim()}`);
  let at = 0;
  return files.map(file => {
    const header = batch.stdout.indexOf(10, at);
    const bytes = Number(batch.stdout.subarray(at, header).toString().split(' ')[2]);
    at = header + bytes + 2;
    return [file, batch.stdout.subarray(header + 1, header + 1 + bytes).toString('utf8')];
  });
}

function growthAllowed(base: string): boolean {
  const fork = spawnSync('git', ['merge-base', base, 'HEAD'], { cwd: ROOT, encoding: 'utf8' });
  const from = codeSize(commitCode(fork.status === 0 ? fork.stdout.trim() : base)), to = codeSize(checkoutCode());
  const signed = (n: number): string => `${n > 0 ? '+' : ''}${String(n)}`;
  const total = (size: CodeSize): number => Object.values(size.folders).reduce((sum, n) => sum + n, 0);
  const folders = [...new Set([...Object.keys(from.folders), ...Object.keys(to.folders)])].sort();
  const added = total(to) - total(from);
  console.log(`code lines: ${String(total(to))}, ${signed(added)} against ${base} (${folders.map(folder => `${folder} ${signed((to.folders[folder] ?? 0) - (from.folders[folder] ?? 0))}`).join(', ')})`);
  console.log(`test lines: ${String(to.tests)}, ${signed(to.tests - from.tests)} against ${base}`);
  if (added <= GROWTH_LIMIT) return true;
  const title = process.env['GARDEN_PR_TITLE'] ?? '';
  const feature = title ? /^feat(\([^)]*\))?!?:/.test(title) : git(['rev-parse', '--abbrev-ref', 'HEAD']).startsWith('feat/');
  const approved = process.env['GARDEN_GROWTH_APPROVED'] === 'true';
  if (feature || approved) {
    console.log(`more than ${String(GROWTH_LIMIT)} added code lines: allowed ${feature ? 'for a feature' : 'by the growth-approved label'}`);
    return true;
  }
  console.log(`FAIL: ${String(added)} added code lines in a change that is not a feature. A fix, refactor or docs change may add ${String(GROWTH_LIMIT)}. Make it smaller, move the new capability into its own feat pull request, or ask a maintainer for the growth-approved label.`);
  return false;
}

async function check(base: string | undefined, lower: boolean): Promise<number> {
  const file = path.join(ROOT, SIZE_BASELINE);
  const committed = JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, number>;
  const now = Object.entries(await measureSize());
  const limit = (key: string): number => key in committed ? (committed[key] ?? 0) + sizeAllowance(key, committed[key] ?? 0) : -1;
  const above = now.filter(([key, value]) => !(value <= limit(key))).map(([key]) => key);
  for (const [key, value] of now) console.log(`${key}: ${String(value)} of ${String(committed[key] ?? 'none')}${above.includes(key) ? ', above' : ''}`);
  for (const [key, value] of now) {
    const grown = value - (committed[key] ?? value);
    if (grown > 0 && !above.includes(key)) console.log(`allowed small growth: ${key} +${String(grown)} (limit ${String(sizeAllowance(key, committed[key] ?? 0))})`);
  }
  const shown = base ? spawnSync('git', ['show', `${base}:./${SIZE_BASELINE}`], { cwd: ROOT, encoding: 'utf8' }) : null;
  const before = shown?.status === 0 ? JSON.parse(shown.stdout) as Record<string, number> : {};
  for (const [key, value] of Object.entries(committed)) if (key in before && value > (before[key] ?? 0)) console.log(`This change raises ${key}: ${String(before[key])} -> ${String(value)}`);
  const grows = base ? growthAllowed(base) : true;
  if (above.length) console.log(`FAIL: above ${SIZE_BASELINE} by more than its allowance. Make it smaller, or raise the number in the same commit.`);
  if (above.length || !grows) return 1;
  if (lower) {
    fs.writeFileSync(file, JSON.stringify(Object.fromEntries(now.map(([key, value]) => [key, Math.min(value, committed[key] ?? value)])), null, 2) + '\n');
    console.log(`Lowered ${SIZE_BASELINE} to what is measured.`);
  } else if (now.some(([key, value]) => value < (committed[key] ?? 0))) {
    console.log('Some numbers can come down: node scripts/garden.ts check --lower');
  }
  return 0;
}

async function census(out: string, jobs: number, only: string[] | null, sample: number): Promise<number> {
  const kit = await toolkit(jobs);
  const { ts, box, scratch } = kit;
  const files = (only ?? kit.affected.jsTestFiles(ROOT)).filter(file => fs.existsSync(path.join(ROOT, file)));
  fs.mkdirSync(out, { recursive: true });
  const started = Date.now();
  const log = (text: string): void => { console.log(`[${((Date.now() - started) / 60000).toFixed(1)} min] ${text}`); };
  try {
    const covering = new Map<string, Set<string>>();
    const mutantById = new Map<string, Mutant>();
    const plain = new Map<string, Run>();
    await parallel(jobs, files.map(file => async () => {
      const run = await runTest(box, file, { coverage: true });
      plain.set(file, { ...run, coverage: null });
      for (const m of executed(ts, box, run.coverage, null)) {
        mutantById.set(m.id, m);
        const set = covering.get(m.id) ?? new Set<string>();
        set.add(file);
        covering.set(m.id, set);
      }
    }));
    const serial = [...plain.values()].reduce((sum, run) => sum + run.ms, 0);
    log(`coverage: ${String(files.length)} files, ${String(mutantById.size)} covered mutants, the suite ${(serial / 60000).toFixed(1)} min serial`);
    const cases: Array<{ file: string; name: string; status: Status; kill: string | null; pool: number }> = [];
    let done = 0;
    await parallel(jobs, files.map(file => async () => {
      const run = plain.get(file) as Run;
      const passing = [...run.cases].filter(([, status]) => status === 'pass').map(([name]) => name);
      const judged = passing.length ? await judge(ts, box, scratch, file, passing, 1, timeoutFor(run.ms)) : [];
      for (const [name, status] of run.cases) {
        const result = judged.find(j => j.name === name);
        cases.push({ file, name, status: result?.status ?? status, kill: result?.kill?.id ?? null, pool: result?.pool ?? 0 });
      }
      if (++done % 20 === 0) log(`judged ${String(done)} of ${String(files.length)} files`);
    }));
    const byName = (a: { file: string; name: string }, b: { file: string; name: string }): number => a.file.localeCompare(b.file) || a.name.localeCompare(b.name);
    fs.writeFileSync(path.join(out, 'cases.partial.json'), JSON.stringify(cases.sort(byName), null, 1) + '\n');
    log(`judged: ${String(cases.length)} cases, ${String(cases.filter(c => c.status === 'pass' && c.kill === null).length)} kill nothing`);
    const ids = [...mutantById.keys()].map(id => ({ id, key: sha(id) })).sort((a, b) => a.key < b.key ? -1 : 1).slice(0, sample).map(entry => entry.id);
    const sampled = await parallel(jobs, ids.map(id => async () => {
      const mutant = mutantById.get(id) as Mutant;
      const by = [...(covering.get(id) ?? [])].sort((a, b) => (plain.get(a)?.ms ?? 0) - (plain.get(b)?.ms ?? 0) || a.localeCompare(b));
      let killer: string | null = null;
      let tried = 0;
      for (const file of by.slice(0, GAP_FILES)) {
        tried++;
        const run = plain.get(file) as Run;
        const broken = await runTest(box, file, { serve: serveMutant(box, scratch, mutant), timeoutMs: timeoutFor(run.ms) });
        if (killedCases(run.cases, broken, [...run.cases.keys()]).length) { killer = file; break; }
      }
      return { mutant, killer, tried, covering: by.length };
    }));
    const weeds = cases.filter(c => c.status === 'pass' && c.kill === null);
    const gaps = sampled.filter(entry => entry.killer === null);
    const document = {
      format: 'monolith-garden-census-v1',
      source: git(['rev-parse', 'HEAD']).trim(),
      settings: { cap: CAP, gapFiles: GAP_FILES, sample, jobs },
      minutes: Math.round((Date.now() - started) / 600) / 100,
      summary: {
        files: files.length,
        cases: cases.length,
        judged: cases.filter(c => c.status === 'pass').length,
        notJudged: cases.filter(c => c.status !== 'pass').length,
        weeds: weeds.length,
        coveredMutants: mutantById.size,
        sampledMutants: ids.length,
        gaps: gaps.length,
      },
      weeds: weeds.map(({ file, name, pool }) => ({ file, name, pool })).sort(byName),
      gaps: gaps.map(g => ({ ...g.mutant, tried: g.tried, covering: g.covering })).sort((a, b) => a.id.localeCompare(b.id)),
      cases: cases.sort(byName),
      sample: sampled.map(g => ({ id: g.mutant.id, killer: g.killer, tried: g.tried, covering: g.covering })).sort((a, b) => a.id.localeCompare(b.id)),
    };
    fs.writeFileSync(path.join(out, 'census.json'), JSON.stringify(document, null, 1) + '\n');
    log(JSON.stringify(document.summary));
    return 0;
  } finally {
    finish(kit);
  }
}

async function main(argv: string[]): Promise<number> {
  const value = (flag: string): string | undefined => { const at = argv.indexOf(flag); return at >= 0 ? argv[at + 1] : undefined; };
  const jobs = Number(value('--jobs') ?? Math.min(6, os.availableParallelism()));
  if (argv[0] === 'weeds') {
    const found = weeds();
    console.log([...found, `Weeds: ${String(found.length)}`].join('\n'));
    return 0;
  }
  if (argv[0] === 'check') return check(value('--base') || undefined, argv.includes('--lower'));
  if (argv[0] === 'census' && value('--out')) return census(path.resolve(value('--out') as string), jobs, value('--files')?.split(',') ?? null, Number(value('--sample') ?? 2000));
  process.stderr.write('Usage: node scripts/garden.ts check [--base <ref>] [--lower]\n       node scripts/garden.ts weeds\n       node scripts/garden.ts census --out <dir> [--jobs N] [--files a,b] [--sample N]\n');
  return 2;
}

if (import.meta.filename === path.resolve(process.argv[1] ?? '')) process.exitCode = await main(process.argv.slice(2));
