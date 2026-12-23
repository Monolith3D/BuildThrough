import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import ts from 'typescript';
import { gitText } from './script_utils.ts';
import { FAULT_ENV, MARK } from './test_census_child.ts';

const FAULTS_PER_CASE = 60, FILES_PER_GAP = 12;
interface Fault { id: string; file: string; line: number; op: string; start: number; end: number; replacement: string; text: string }

type Status = 'pass' | 'fail' | 'skip';
type Coverage = Map<string, Uint8Array>;
interface Run { cases: Map<string, Status>; started: Set<string>; ms: number; timedOut: boolean; coverage: Coverage }
const casePath = new Map<string, string[]>();
const keyOf = (trail: string[]): string => {
  const key = trail.join(' > ');
  casePath.set(key, trail);
  return key;
};

async function runTest(root: string, file: string, { fault, cases, coverage = false, timeoutMs = 600_000 }: { fault?: Fault; cases?: string[]; coverage?: boolean; timeoutMs?: number } = {}): Promise<Run> {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'builder-census-')), inside = pathToFileURL(path.join(import.meta.dirname, 'test_census_child.ts')).href, plan = path.join(scratch, 'fault.json'), covered = path.join(scratch, 'coverage');
  try {
    const source = fault ? fs.readFileSync(path.join(root, fault.file), 'utf8') : '';
    fs.writeFileSync(plan, JSON.stringify(fault ? { url: pathToFileURL(path.join(root, fault.file)).href, source: source.slice(0, fault.start) + fault.replacement + source.slice(fault.end) } : {}));
    const { NODE_TEST_CONTEXT: _context, NODE_V8_COVERAGE: _coverage, ...outer } = process.env;
    const env = { ...outer, TMPDIR: scratch, GIT_OPTIONAL_LOCKS: '0', [FAULT_ENV]: plan, NODE_OPTIONS: `${outer['NODE_OPTIONS'] ?? ''} --import=${inside}`.trim(), ...(coverage ? { NODE_V8_COVERAGE: covered } : {}) };
    const patterns = cases && (cases.length ? cases.map(key => `^${(casePath.get(key) ?? [key]).map(name => name.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')).join(' ')}$`) : ['^census: no case$']);
    const started = performance.now(), out: Buffer[] = [];
    const child = spawn(process.execPath, [`--test-reporter=${inside}`, ...(patterns ?? []).map(pattern => `--test-name-pattern=${pattern}`), file, ...(cases?.length ? ['--full'] : [])], { cwd: root, env, detached: true, stdio: ['ignore', 'pipe', 'ignore'] });
    child.stdout.on('data', (chunk: Buffer) => out.push(chunk));
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      try { process.kill(-(child.pid ?? 0), 'SIGKILL'); } catch {}
    }, timeoutMs);
    await new Promise<void>(resolve => child.on('close', () => { resolve(); }));
    clearTimeout(timer);
    return { ...readCases(Buffer.concat(out).toString('utf8')), ms: performance.now() - started, timedOut, coverage: coverage ? readCoverage(covered, root) : new Map<string, Uint8Array>() };
  } finally { fs.rmSync(scratch, { recursive: true, force: true }); }
}

function readCases(output: string): Pick<Run, 'cases' | 'started'> {
  const trail: string[] = [], started = new Set<string>(), ended: { key: string; parents: string[]; status: Status; suite: boolean }[] = [];
  for (const line of output.split('\n').filter(text => text.startsWith(MARK))) {
    const [what, nesting, name, kind] = JSON.parse(line.slice(MARK.length)) as [string, number, string, string?];
    if (what === 'start') {
      trail.splice(nesting, Infinity, name);
      started.add(keyOf([...trail]));
    } else ended.push({ key: keyOf([...trail.slice(0, nesting), name]), parents: trail.slice(0, nesting).map((_, at) => keyOf(trail.slice(0, at + 1))), status: what as Status, suite: kind === 'suite' });
  }
  const suites = new Set(ended.filter(entry => entry.suite).map(entry => entry.key));
  return { started, cases: new Map(ended.filter(entry => !entry.suite && entry.parents.every(parent => suites.has(parent))).map(entry => [entry.key, entry.status])) };
}

function readCoverage(folder: string, root: string): Coverage {
  const covered: Coverage = new Map();
  for (const name of fs.existsSync(folder) ? fs.readdirSync(folder) : []) {
    const { result } = JSON.parse(fs.readFileSync(path.join(folder, name), 'utf8')) as { result: { url: string; functions: { ranges: { startOffset: number; endOffset: number; count: number }[] }[] }[] };
    for (const { url, functions } of result.filter(script => script.url.startsWith('file:'))) {
      const file = path.relative(root, fileURLToPath(url)).split(path.sep).join('/');
      if (!/^(core|builder|server|pipeline|scripts|assets)\/.*\.ts$/.test(file) || /\.(test|support)\.ts$|^scripts\/test_census_child/.test(file)) continue;
      const ranges = functions.flatMap(entry => entry.ranges).sort((a, b) => (b.endOffset - b.startOffset) - (a.endOffset - a.startOffset));
      const ran = new Uint8Array(Math.max(0, ...ranges.map(range => range.endOffset))), before = covered.get(file) ?? new Uint8Array();
      for (const { startOffset, endOffset, count } of ranges) ran.fill(count > 0 ? 1 : 0, startOffset, endOffset);
      const [long, short] = ran.length > before.length ? [ran, before] : [before, ran];
      covered.set(file, long.map((flag, at) => flag | (short[at] ?? 0)));
    }
  }
  return covered;
}

const SWAP: Record<string, string> = {
  '===': '!==', '!==': '===', '==': '!=', '!=': '==', '<': '>=', '<=': '>', '>': '<=', '>=': '<', '&&': '||', '||': '&&', '??': '&&', '+': '-', '-': '+', '*': '/', '/': '*',
};
const sha = (text: string): string => createHash('sha1').update(text).digest('hex');
const faultCache = new Map<string, Fault[]>();
function faultsOf(root: string, file: string): Fault[] {
  const known = faultCache.get(file);
  if (known) return known;
  const text = fs.readFileSync(path.join(root, file), 'utf8'), source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true), counts = new Map<string, number>(), faults: Fault[] = [];
  const add = (op: string, start: number, end: number, replacement: string): void => {
    const { line } = source.getLineAndCharacterOfPosition(start), shown = (text.split('\n')[line] ?? '').trim(), key = `${file}|${op}|${sha(shown).slice(0, 12)}`, nth = counts.get(key) ?? 0;
    counts.set(key, nth + 1);
    faults.push({ id: `${key}|${nth}`, file, line: line + 1, op, start, end, replacement, text: shown.slice(0, 160) });
  };
  const spelled = (side: ts.Expression): boolean => ts.isStringLiteralLike(side) || ts.isTemplateExpression(side);
  const visit = (node: ts.Node): void => {
    if (ts.isTypeNode(node) || ts.isImportDeclaration(node) || ts.isExportDeclaration(node) || ts.isInterfaceDeclaration(node) || ts.isTypeAliasDeclaration(node)) return;
    if (ts.isBinaryExpression(node)) {
      const sign = node.operatorToken.getText(source), swap = SWAP[sign];
      if (swap && !(sign === '+' && (spelled(node.left) || spelled(node.right)))) add(`${sign} -> ${swap}`, node.operatorToken.getStart(source), node.operatorToken.getEnd(), swap);
    } else if (node.kind === ts.SyntaxKind.TrueKeyword || node.kind === ts.SyntaxKind.FalseKeyword) {
      const flip = node.kind === ts.SyntaxKind.TrueKeyword ? 'false' : 'true';
      add(`${node.getText(source)} -> ${flip}`, node.getStart(source), node.getEnd(), flip);
    } else if (ts.isPrefixUnaryExpression(node) && node.operator === ts.SyntaxKind.ExclamationToken) add('!x -> x', node.getStart(source), node.operand.getStart(source), '');
    else if (ts.isReturnStatement(node) && node.expression) add('return x -> return undefined', node.expression.getStart(source), node.expression.getEnd(), 'undefined');
    else if (ts.isFunctionLike(node) && 'body' in node && node.body && ts.isBlock(node.body) && node.body.statements.length) add('body -> {}', node.body.getStart(source) + 1, node.body.getEnd() - 1, '');
    ts.forEachChild(node, visit);
  };
  visit(source);
  faultCache.set(file, faults);
  return faults;
}
const ran = (coverage: Coverage, fault: Fault): boolean => coverage.get(fault.file)?.[fault.start] === 1;
const faultsRun = (root: string, coverage: Coverage, whileLoading: Coverage = new Map()): Fault[] => [...coverage.keys()].sort().flatMap(file => faultsOf(root, file)).filter(fault => ran(coverage, fault))
  .map(fault => ({ fault, order: `${ran(whileLoading, fault) ? 1 : 0}${sha(fault.id)}` })).sort((a, b) => a.order < b.order ? -1 : 1).map(({ fault }) => fault);

async function parallel<T, R>(jobs: number, items: readonly T[], work: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = [], queue = items.entries();
  await Promise.all(Array.from({ length: Math.min(jobs, items.length) }, async () => { for (const [at, item] of queue) results[at] = await work(item); }));
  return results;
}
const caught = (alone: ReadonlyMap<string, Status>, run: Run, cases: string[]): string[] =>
  cases.filter(name => alone.get(name) === 'pass' && (run.cases.get(name) === 'fail' || run.timedOut && run.started.has(name) && run.cases.get(name) !== 'pass'));

async function judge(root: string, file: string, cases: string[], timeoutMs: number): Promise<{ name: string; status: Status; kill: string | null; pool: number }[]> {
  const loading = (await runTest(root, file, { cases: [], coverage: true, timeoutMs })).coverage, alone = new Map<string, Status>(), pools = new Map<string, Fault[]>(), kills = new Map<string, string>(), tried = new Set<string>();
  for (const name of cases) {
    const run = await runTest(root, file, { cases: [name], coverage: true, timeoutMs });
    alone.set(name, run.cases.get(name) ?? 'fail');
    pools.set(name, faultsRun(root, run.coverage, loading).slice(0, FAULTS_PER_CASE));
  }
  for (let round = 0; round < FAULTS_PER_CASE; round++) {
    const open = cases.filter(name => alone.get(name) === 'pass' && !kills.has(name)), batch = new Map(open.flatMap(name => pools.get(name)?.[round] ?? []).map(fault => [fault.id, fault]));
    for (const fault of [...batch.values()].filter(({ id }) => !tried.has(id)).sort((a, b) => a.id.localeCompare(b.id))) {
      tried.add(fault.id);
      for (const name of caught(alone, await runTest(root, file, { fault, cases: open, timeoutMs }), open)) if (!kills.has(name)) kills.set(name, fault.id);
    }
  }
  return cases.map(name => ({ name, status: alone.get(name) ?? 'fail', kill: kills.get(name) ?? null, pool: pools.get(name)?.length ?? 0 }));
}

function copyOf(root: string): { top: string; root: string } {
  const top = fs.mkdtempSync(path.join(os.tmpdir(), 'builder-census-copy-')), git = (...args: string[]): string => gitText(args, { cwd: root }).trim(), copy = path.join(top, git('rev-parse', '--show-prefix'));
  for (const file of git('ls-files', '-z', '--cached', '--others', '--exclude-standard').split('\0').filter(name => name && fs.existsSync(path.join(root, name)))) {
    fs.mkdirSync(path.dirname(path.join(copy, file)), { recursive: true });
    fs.copyFileSync(path.join(root, file), path.join(copy, file));
  }
  fs.symlinkSync(path.join(root, 'node_modules'), path.join(copy, 'node_modules'), 'junction');
  fs.writeFileSync(path.join(top, '.git'), `gitdir: ${git('rev-parse', '--absolute-git-dir')}\n`);
  return { top, root: fs.realpathSync(copy) };
}

export async function census(checkout: string, out: string, files: readonly string[], jobs: number, sample: number): Promise<void> {
  const { top, root } = copyOf(checkout), remove = (): void => { fs.rmSync(top, { recursive: true, force: true }); };
  for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, () => {
    remove();
    process.exit(130);
  });
  try { await censusOf(root, out, files, jobs, sample); } finally { remove(); }
}

async function censusOf(root: string, out: string, files: readonly string[], jobs: number, sample: number): Promise<void> {
  const began = Date.now(), log = (text: string): void => { console.log(`[${((Date.now() - began) / 60000).toFixed(1)} min] ${text}`); };
  const faults = new Map<string, Fault>(), covering = new Map<string, string[]>(), whole = new Map<string, Run>();
  const timeoutOf = (file: string): number => Math.max(20_000, (whole.get(file)?.ms ?? 0) * 4), byName = (a: { file: string; name: string }, b: { file: string; name: string }): number => a.file.localeCompare(b.file) || a.name.localeCompare(b.name);
  fs.mkdirSync(out, { recursive: true });
  await parallel(jobs, files, async file => {
    const run = await runTest(root, file, { coverage: true });
    whole.set(file, run);
    for (const fault of faultsRun(root, run.coverage)) {
      faults.set(fault.id, fault);
      covering.set(fault.id, [...covering.get(fault.id) ?? [], file]);
    }
    run.coverage = new Map();
  });
  log(`${files.length} files run ${faults.size} places a fault can be`);
  const cases = (await parallel(jobs, files, async file => {
    const all = [...whole.get(file)?.cases ?? []], judged = await judge(root, file, all.filter(([, status]) => status === 'pass').map(([name]) => name), timeoutOf(file));
    return [...judged, ...all.filter(([, status]) => status !== 'pass').map(([name, status]) => ({ name, status, kill: null, pool: 0 }))].map(entry => ({ file, ...entry }));
  })).flat().sort(byName);
  const idle = cases.filter(entry => entry.status === 'pass' && entry.kill === null);
  log(`${cases.length} cases, ${idle.length} catch nothing`);
  const chosen = [...faults.values()].sort((a, b) => sha(a.id) < sha(b.id) ? -1 : 1).slice(0, sample);
  const sampled = await parallel(jobs, chosen, async fault => {
    const by = (covering.get(fault.id) ?? []).sort((a, b) => (whole.get(a)?.ms ?? 0) - (whole.get(b)?.ms ?? 0) || a.localeCompare(b));
    let killer: string | null = null, tried = 0;
    for (const file of by.slice(0, FILES_PER_GAP)) {
      const { cases: alone } = whole.get(file) as Run;
      tried++;
      if (!caught(alone, await runTest(root, file, { fault, timeoutMs: timeoutOf(file) }), [...alone.keys()]).length) continue;
      killer = file;
      break;
    }
    return { fault, killer, tried, covering: by.length };
  });
  const gaps = sampled.filter(entry => entry.killer === null).map(({ fault, tried, covering }) => ({ ...fault, tried, covering })).sort((a, b) => a.id.localeCompare(b.id));
  const summary = { files: files.length, cases: cases.length, weeds: idle.length, coveredFaults: faults.size, sampledFaults: chosen.length, gaps: gaps.length };
  fs.writeFileSync(path.join(out, 'census.json'), JSON.stringify({
    format: 'monolith-garden-census-v1', source: gitText(['rev-parse', 'HEAD'], { cwd: root }).trim(), minutes: Math.round((Date.now() - began) / 600) / 100, summary,
    weeds: idle.map(({ file, name, pool }) => ({ file, name, pool })), gaps, cases, sample: sampled.map(({ fault, ...rest }) => ({ id: fault.id, ...rest })).sort((a, b) => a.id.localeCompare(b.id)),
  }, null, 1) + '\n');
  log(JSON.stringify(summary));
}
