import { AsyncLocalStorage } from 'node:async_hooks';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { CliParser, runCli } from '../server/cli_args.ts';
import { compareCodePoints, isFilled, isObject, jsonEquals, kindOf, numberValueOf, ownValue } from '../server/json_value.ts';
import { roundHalfEven } from '../server/rounding.ts';
import { trimText, WHITESPACE } from '../server/text.ts';
import { errorText, MissingKeyError, NotAnObjectError, WrongTypeError } from '../server/errors.ts';
import { createTempFolder, isInside, normalizeNewlines, readBytes, readText, resolvePath, WINDOWS } from '../server/files.ts';
import { isoformat, runtime } from '../server/runtime.ts';
import { dumps, InvalidJsonError, InvalidUtf8Error, JsonFloat, parse, toFloat, type JsonValue } from '../server/storage_json.ts';
import { AffectedError, affectedCounts, jsTestFiles, selectAffected, selectionDocument, selectionLines, STEP_KERNEL_TEST, type Selection } from './affected.ts';
import { pathStem, which } from './check_repository.ts';
import { loadRegistry } from '../pipeline/dataset_registry.ts';
import { BUILDER_FILES, builderFile, projectFile, projectFolders, projectsRoots, settingsWithProjects } from '../server/project_files.ts';
import { liveProjectFolders } from './site.ts';
import { withSiteProfileEnv } from './site_profile_env.ts';
import { externalTestDirs } from './run_js_tests.ts';
import { withProjects } from './script_utils.ts';
import { checkoutFolder, guarded, lintReportFile, treeOf, writeWhole } from './check_lock.ts';

export const ROOT = path.resolve(import.meta.dirname, '..');
export interface CheckRow {
  label: string;
  command?: string[];
  ok: boolean;
  returnCode?: number;
  durationMs?: number | JsonFloat;
  output?: string;
  scope?: string
}
export interface SourceIdentity {
  commit: string;
  clean: boolean;
  statusSha256: string;
  diffSha256: string;
  untracked: Array<{ path: string; sha256: string }>
}

const RSTRIP = new RegExp(`${WHITESPACE}+$`);
const rstrip = (text: string): string => text.replace(RSTRIP, '');
const returnCodeOf = (status: number | null, signal: NodeJS.Signals | null): number =>
  status !== null ? status : signal ? (WINDOWS ? 1 : -(os.constants.signals[signal] ?? 0)) : -1;
const launchErrorText = (error: Error, exe: string): string => {
  const code = (error as NodeJS.ErrnoException).code;
  return code === 'ENOENT' ? `could not start ${exe}: program not found` : code === 'EACCES' ? `could not start ${exe}: permission denied` : error.message;
};
const durationSince = (started: number): JsonFloat | number => toFloat(roundHalfEven(performance.now() - started, 1));
const sleep = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms));
const sha256 = (data: Buffer): string => crypto.createHash('sha256').update(data).digest('hex');
const readJson = (file: string): JsonValue => parse(readText(file));
const repoPath = (file: string): string => path.relative(ROOT, file).split(path.sep).join('/');

async function withTempDir<T>(prefix: string, body: (dir: string) => Promise<T>): Promise<T> {
  const dir = createTempFolder(os.tmpdir(), prefix);
  try { return await body(dir); } finally { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 }); }
}

const running = new Set<ChildProcess>();
let leader = false, stopping = false, failedFast = false, ending: NodeJS.Signals | null = null;
export function stopRunning(signal: NodeJS.Signals = 'SIGTERM'): void {
  if (!running.size) return;
  if (leader) {
    ending = signal;
    try { process.kill(-process.pid, signal); return; } catch { ending = null; }
  }
  for (const child of running) child.kill(signal);
}
function track(child: ChildProcess): void {
  running.add(child);
  child.once('close', () => running.delete(child));
  child.once('error', () => running.delete(child));
}
export function stopChecks(signal: NodeJS.Signals): void {
  stopping = true;
  stopRunning(signal);
}
async function endRows(signal: NodeJS.Signals): Promise<never> {
  stopChecks(signal);
  for (const deadline = Date.now() + 5000; running.size && Date.now() < deadline;) await sleep(50);
  if (running.size && WINDOWS) spawnSync('taskkill', ['/PID', String(process.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
  else if (running.size && leader) process.kill(-process.pid, 'SIGKILL');
  else for (const child of running) child.kill('SIGKILL');
  process.exit(128 + (os.constants.signals[signal] ?? 0));
}

const block = new AsyncLocalStorage<string[]>();
const print = (text: string): void => {
  const lines = block.getStore();
  if (lines) lines.push(text);
  else hooks.print(text);
};

export async function run(label: string, command: string[], options: { cwd?: string; verdict?: boolean; env?: NodeJS.ProcessEnv } = {}): Promise<CheckRow> {
  print(`\n[${label}]`);
  if (stopping || failedFast) return { label, command, ok: false, scope: skipped() };
  const started = performance.now();
  return withTempDir('builder-check-output-', async holder => {
    const capture = path.join(holder, 'output.txt'), fd = fs.openSync(capture, 'w+');
    let code: number, output: string;
    try {
      const [executable, ...args] = command as [string, ...string[]];
      const child = spawn(executable, args, { cwd: options.cwd ?? ROOT, stdio: ['inherit', fd, fd], windowsHide: true, env: { ...(options.env ?? process.env), PYTHONDONTWRITEBYTECODE: '1' } });
      track(child);
      const ended = await new Promise<Error | [number | null, NodeJS.Signals | null]>(resolve => {
        child.on('error', resolve);
        child.on('close', (s, g) => resolve([s, g]));
      });
      if (ended instanceof Error) {
        code = -1;
        output = launchErrorText(ended, executable);
      }
      else {
        code = returnCodeOf(...ended);
        output = normalizeNewlines(fs.readFileSync(capture).toString('utf8'));
      }
    } finally { fs.closeSync(fd); }
    if (output) print(rstrip(output));
    if (options.verdict ?? true) print(code === 0 ? 'PASS' : `FAIL (${code})`);
    return { label, command, ok: code === 0, returnCode: code, durationMs: durationSince(started), output };
  });
}

class ProcessError extends Error {}

function gitStream(root: string, args: string[], sink: (chunk: Buffer) => void): Promise<void> {
  const command = ['git', '-C', root, ...args];
  return new Promise((resolve, reject) => {
    const child = spawn('git', command.slice(1), { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    child.stdout.on('data', sink);
    child.stderr.resume();
    child.on('error', e => reject(new ProcessError(launchErrorText(e, 'git'))));
    child.on('close', (s, g) => {
      const c = returnCodeOf(s, g);
      if (c === 0) resolve();
      else reject(new ProcessError(`${command.join(' ')} exited with status ${c}`));
    });
  });
}

async function gitBuffer(root: string, args: string[]): Promise<Buffer> {
  const c: Buffer[] = [];
  await gitStream(root, args, chunk => c.push(chunk));
  return Buffer.concat(c);
}
async function gitSha256(root: string, args: string[]): Promise<string> {
  const h = crypto.createHash('sha256');
  await gitStream(root, args, chunk => h.update(chunk));
  return h.digest('hex');
}

export async function sourceIdentity(root: string = ROOT): Promise<SourceIdentity> {
  const status = await gitBuffer(root, ['status', '--porcelain=v1', '-z', '--untracked-files=all']);
  const untracked = (await gitBuffer(root, ['ls-files', '--others', '--exclude-standard', '-z'])).toString('utf8').split('\0').filter(Boolean)
    .map(raw => ({ path: raw, sha256: sha256(readBytes(path.join(root, raw))) }));
  return {
    commit: trimText((await gitBuffer(root, ['rev-parse', 'HEAD'])).toString('utf8')),
    clean: status.length === 0, statusSha256: sha256(status), diffSha256: await gitSha256(root, ['diff', '--binary', 'HEAD', '--']), untracked,
  };
}

export function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const a = probe.address();
      probe.close(() => resolve(typeof a === 'object' && a ? a.port : 0));
    });
  });
}

async function urlRead(url: string, timeoutMs: number): Promise<Buffer> {
  let response: Response;
  try { response = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) }); }
  catch (error) {
    if (error instanceof Error && error.name === 'TimeoutError') throw new Error('timed out');
    const cause = error instanceof Error && error.cause instanceof Error ? error.cause : error;
    if (WINDOWS && (cause as NodeJS.ErrnoException).code === 'ECONNREFUSED') throw new Error('connection refused');
    throw new Error(errorText(cause));
  }
  if (!response.ok) throw new Error(`HTTP Error ${response.status}: ${response.statusText}`);
  return Buffer.from(await response.arrayBuffer());
}

export async function httpSmoke(node: string, site?: string | null): Promise<boolean> {
  print('\n[HTTP boot smoke]');
  const port = await freePort();
  if (stopping || failedFast) return false;
  const beside = liveProjectFolders(site);
  return withTempDir('builder-check-smoke-', async holder => {
    const logFile = path.join(holder, 'server.log');
    const logFd = fs.openSync(logFile, 'w+');
    let returncode = null as number | null;
    const child = spawn(node, ['scripts/serve.ts', '--host', '127.0.0.1', '--port', String(port), '--readonly', '--lan-readonly-port', '0', ...beside.flatMap(f => ['--projects', f])], {
      cwd: ROOT, stdio: ['inherit', logFd, logFd], windowsHide: true, env: { ...process.env, MONOLITH_STUDIO_REVISION_DIR: path.join(holder, 'project-revisions') },
    });
    track(child);
    const exited = new Promise<void>(resolve => {
      child.on('exit', (s, g) => {
        returncode = returnCodeOf(s, g);
        resolve();
      });
      child.on('error', () => {
        returncode ??= 1;
        resolve();
      });
    });
    const waitExit = (ms: number): Promise<boolean> => Promise.race([exited.then(() => true), sleep(ms).then(() => false)]);
    try {
      const base = `http://127.0.0.1:${port}`, deadline = performance.now() + 20_000;
      let registry: JsonValue | undefined;
      let loaded = false;
      let lastError = 'server did not become ready';
      while (performance.now() < deadline) {
        if (returncode !== null) {
          lastError = `server exited with ${returncode}`;
          break;
        }
        let body: Buffer;
        try {
          body = await urlRead(base + '/' + BUILDER_FILES.siteRegistry, 2000);
        } catch (e) {
          lastError = errorText(e);
          await sleep(200);
          continue;
        }
        try {
          registry = parse(new TextDecoder('utf-8', { fatal: true }).decode(body));
          loaded = true;
          break;
        }
        catch (e) {
          if (!(e instanceof InvalidJsonError)) throw e;
          lastError = e.message;
          await sleep(200);
        }
      }
      if (!loaded || registry === null || registry === undefined) {
        print(`FAIL: ${lastError}`);
        return false;
      }
      for (const target of ['/builder.html', '/assets/monolith-ui-contracts.css', '/assets/monolith-ui-primitives.css', '/assets/monolith-ui-primitives.js']) {
        if (!(await urlRead(base + target, 5000)).length) throw new Error(`empty HTTP response: ${target}`);
      }
      const datasets = isObject(registry) ? registry['datasets'] : null;
      const expected = withProjects(beside.length ? beside : null, () => Object.keys(loadRegistry().datasets).sort(compareCodePoints));
      const actual = isObject(datasets) ? Object.keys(datasets).sort(compareCodePoints) : null;
      if (!actual || actual.join('\0') !== expected.join('\0')) throw new Error('unexpected runtime dataset registry');
      print('datasets: ' + actual.join(', '));
      print('PASS');
      return true;
    } catch (error) {
      print(`FAIL: ${errorText(error)}`);
      return false;
    }
    finally {
      if (returncode === null) {
        child.kill();
        if (!(await waitExit(5000))) {
          child.kill('SIGKILL');
          await waitExit(5000);
        }
      }
      fs.closeSync(logFd);
      if (returncode === null || ![0, 1, -15, -1073741510].includes(returncode)) {
        const output = trimText(normalizeNewlines(fs.readFileSync(logFile).toString('utf8')));
        if (output) print(output);
      }
    }
  });
}

function receiptField(value: unknown, key: string, fallback: unknown = null): unknown {
  if (!isObject(value)) throw new NotAnObjectError(`expected an object, got ${kindOf(value)}`);
  return ownValue(value, key, fallback);
}
function requiredReceiptField(value: unknown, key: string): unknown {
  if (!isObject(value)) throw new WrongTypeError(`expected an object with "${key}", got ${kindOf(value)}`);
  if (!Object.hasOwn(value, key)) throw new MissingKeyError(key);
  return value[key];
}
function receiptItems(value: unknown): unknown[] {
  if (Array.isArray(value)) return value as unknown[];
  if (isObject(value)) return Object.keys(value);
  if (typeof value === 'string') return [...value];
  throw new WrongTypeError(`expected an array, object or string, got ${kindOf(value)}`);
}
function scalarName(value: unknown): unknown {
  if (Array.isArray(value) || isObject(value)) throw new WrongTypeError(`an ${kindOf(value)} cannot be used as a key`);
  return value;
}
const caughtReceiptError = (error: unknown, classes: Array<abstract new (...args: never[]) => Error>): error is Error =>
  error instanceof Error && ('errno' in error || classes.includes(error.constructor as abstract new (...args: never[]) => Error));

export function quickGateDataset(): string | null {
  const size = (id: string): number => {
    const f = projectFile(ROOT, id, 'meshLibrary');
    return fs.existsSync(f) ? fs.statSync(f).size : Number.POSITIVE_INFINITY;
  };
  return projectFolders().filter(({ settings }) => settings['projectAvailability'] !== false).map(({ id }) => id).sort(compareCodePoints).sort((a, b) => size(a) - size(b))[0] ?? null;
}
export const NO_PROJECT = 'not run: the checkout ships no project (name project folders in BUILDER_PROJECTS)';

export function quickGateSettings(live: JsonValue, project: string): JsonValue {
  const rec = (v: unknown): Record<string, JsonValue> => isObject(v) ? v as Record<string, JsonValue> : {};
  const doc = { ...rec(live) };
  doc.projectAvailability = { ...rec(doc.projectAvailability), [project]: true };
  return doc;
}

export const MESA_EGL_VENDOR = '/usr/share/glvnd/egl_vendor.d/50_mesa.json';
export const journeyRendererArgs = (platform: string = process.platform, mesa: boolean = fs.existsSync(MESA_EGL_VENDOR)): string[] =>
  platform === 'linux' && mesa ? ['--software'] : [];

export const LINT_BASELINE = path.join(ROOT, 'scripts', 'eslint-baseline.json');
export const LINT_BASELINE_FORMAT = 'monolith-eslint-baseline-v1';
export const LINT_HEAP_MB = 5120;
export type LintCounts = Record<string, Record<string, number>>;
export interface LintBaseline { format: string; files: LintCounts }
export const lintHeapArgs = (nodeOptions: string = process.env['NODE_OPTIONS'] ?? ''): string[] =>
  /--max[-_]old[-_]space[-_]size\b/.test(nodeOptions) ? [] : [`--max-old-space-size=${String(LINT_HEAP_MB)}`];
export const lintThreads = (cores: number = os.availableParallelism(), bytes: number = process.constrainedMemory() || os.totalmem()): number =>
  Math.max(1, Math.min(4, cores, Math.floor(bytes / (5 * 2 ** 30))));

const eslintCommand = (node: string, reportFile: string, external = false): string[] => [
  node, ...lintHeapArgs(), external ? path.join(ROOT, 'node_modules/eslint/bin/eslint.js') : 'node_modules/eslint/bin/eslint.js',
  ...(external ? ['--config', path.join(ROOT, 'eslint.config.js')] : []), '.', '--concurrency', String(lintThreads()), '--format', 'json', '--output-file', reportFile,
];

function writeExternalLintTsconfig(holder: string, dirs: readonly string[]): string {
  const file = path.join(holder, 'tsconfig.tests.ext.json');
  fs.writeFileSync(file, JSON.stringify({
    extends: path.join(ROOT, 'tsconfig.tests.json'),
    include: dirs.flatMap(dir => [path.join(dir, '**/*.test.ts'), path.join(dir, '**/*.support.ts')]),
  }));
  return file;
}

function readLintReport(file: string): unknown[] {
  const parsed: unknown = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (!Array.isArray(parsed)) throw new WrongTypeError('the ESLint report is not a list of files');
  return parsed as unknown[];
}
const isLintReportError = (error: unknown): error is Error => error instanceof SyntaxError || caughtReceiptError(error, [WrongTypeError]);

async function runExternalLint(node: string, extraDirs: readonly string[]): Promise<{ ok: boolean; reports: unknown[]; output: string }> {
  if (!extraDirs.length) return { ok: true, reports: [], output: '' };
  return withTempDir('builder-lint-ext-', async holder => {
    const reports: unknown[] = [];
    const outputs: string[] = [];
    const env = { ...process.env, BUILDER_TEST_TSCONFIG: writeExternalLintTsconfig(holder, extraDirs) };
    for (let i = 0; i < extraDirs.length; i++) {
      const dir = extraDirs[i] as string;
      const reportFile = path.join(holder, `eslint-${String(i)}.json`);
      const row = await hooks.run(`ESLint (${repoPath(dir)})`, eslintCommand(node, reportFile, true), { cwd: dir, verdict: false, env });
      if (row.output) outputs.push(row.output);
      if (row.returnCode !== 0 && row.returnCode !== 1) return { ok: false, reports, output: outputs.join('\n') };
      reports.push(...readLintReport(reportFile));
    }
    return { ok: true, reports, output: outputs.join('\n') };
  });
}

export function lintCounts(report: unknown, root: string = ROOT): LintCounts {
  if (!Array.isArray(report)) throw new WrongTypeError('the ESLint report is not a list of files');
  const counts: LintCounts = {};
  for (const file of report as unknown[]) {
    if (!isObject(file) || typeof file['filePath'] !== 'string' || !Array.isArray(file['messages'])) throw new WrongTypeError('the ESLint report has a file without a path or messages');
    const rel = path.relative(root, file['filePath']).split(path.sep).join('/');
    for (const msg of file['messages'] as unknown[]) {
      if (!isObject(msg) || msg['severity'] !== 2) continue;
      const rule = typeof msg['ruleId'] === 'string' ? msg['ruleId'] : 'fatal';
      const rules = counts[rel] ??= {};
      rules[rule] = (rules[rule] ?? 0) + 1;
    }
  }
  return counts;
}

export function readLintBaseline(file: string = LINT_BASELINE): LintBaseline | null {
  if (!fs.existsSync(file)) return null;
  const doc: unknown = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (!isObject(doc) || doc['format'] !== LINT_BASELINE_FORMAT || !isObject(doc['files'])) throw new WrongTypeError(`${file} is not a ${LINT_BASELINE_FORMAT} document`);
  const files: LintCounts = {};
  for (const [name, rules] of Object.entries(doc['files'])) {
    if (!isObject(rules)) throw new WrongTypeError(`${file}: ${name} does not list rule counts`);
    const kept: Record<string, number> = {};
    for (const [rule, count] of Object.entries(rules)) {
      if (typeof count !== 'number' || !Number.isInteger(count) || count < 1) throw new WrongTypeError(`${file}: ${name} ${rule} is not a positive count`);
      kept[rule] = count;
    }
    files[name] = kept;
  }
  return { format: LINT_BASELINE_FORMAT, files };
}

function forEachLintCount(counts: LintCounts, visit: (name: string, rule: string, count: number) => void): void {
  for (const name of Object.keys(counts).sort(compareCodePoints)) for (const rule of Object.keys(counts[name] ?? {}).sort(compareCodePoints)) visit(name, rule, counts[name]?.[rule] ?? 0);
}

export function lintBaselineText(files: LintCounts): string {
  const sorted: LintCounts = {};
  forEachLintCount(files, (n, r, c) => { (sorted[n] ??= {})[r] = c; });
  return JSON.stringify({ format: LINT_BASELINE_FORMAT, files: sorted }, null, 2) + '\n';
}

export function lintRegressions(counts: LintCounts, baseline: LintCounts): string[] {
  const out: string[] = [];
  forEachLintCount(counts, (n, r, now) => {
    const allowed = baseline[n]?.[r] ?? 0;
    if (now > allowed) out.push(`${n} ${r}: ${allowed} -> ${now}`);
  });
  return out;
}

export function loweredLintBaseline(counts: LintCounts, baseline: LintCounts): LintCounts {
  const out: LintCounts = {};
  forEachLintCount(baseline, (n, r, allowed) => {
    const kept = Math.min(allowed, counts[n]?.[r] ?? 0);
    if (kept > 0) (out[n] ??= {})[r] = kept;
  });
  return out;
}

export const lintTotal = (counts: LintCounts): number => Object.values(counts).reduce((sum, r) => sum + Object.values(r).reduce((a, b) => a + b, 0), 0);

type LintCollection =
  | { ok: true; row: CheckRow; counts: LintCounts; extraOutput: string }
  | { ok: false; row: CheckRow; extraOutput: string; reason: 'base' | 'external' | 'report'; message?: string };

const REUSED_LINT = 'reused the ESLint report of these exact files';

async function collectLintCounts(node: string, reportFile: string, extraDirs: readonly string[], cache: string | null = null): Promise<LintCollection> {
  fs.rmSync(reportFile, { force: true });
  const reused = cache !== null && fs.existsSync(cache);
  if (reused) {
    fs.copyFileSync(cache, reportFile);
    print(`\n[ESLint]\n${REUSED_LINT}`);
  }
  const row = reused ? { label: 'ESLint', ok: true, returnCode: 0, durationMs: 0, output: REUSED_LINT } : await hooks.run('ESLint', eslintCommand(node, reportFile), { verdict: false });
  if (row.returnCode !== 0 && row.returnCode !== 1) return { ok: false, row, extraOutput: '', reason: 'base' };
  let extraOutput = '';
  try {
    const baseReport = readLintReport(reportFile);
    if (cache !== null && !reused) writeWhole(cache, readText(reportFile));
    const extra = await runExternalLint(node, extraDirs);
    extraOutput = extra.output;
    if (!extra.ok) return { ok: false, row, extraOutput, reason: 'external' };
    return { ok: true, row, counts: lintCounts([...baseReport, ...extra.reports]), extraOutput };
  } catch (error) {
    if (!isLintReportError(error)) throw error;
    return { ok: false, row, extraOutput, reason: 'report', message: error.message };
  }
}

export async function lintCheck(node: string, reportFile: string, baselineFile: string = LINT_BASELINE, extraDirs: readonly string[] = [], cache: string | null = null): Promise<CheckRow> {
  const collected = await collectLintCounts(node, reportFile, extraDirs, cache);
  if (!collected.ok && collected.reason !== 'report') {
    print(collected.reason === 'base' ? `FAIL (${String(collected.row.returnCode)}): ESLint did not run to the end` : 'FAIL: ESLint did not run to the end on external tests');
    return { ...collected.row, ok: false, ...(collected.extraOutput ? { output: [collected.row.output ?? '', collected.extraOutput].filter(Boolean).join('\n') } : {}) };
  }
  let verdict: string[], ok = false;
  if (!collected.ok) verdict = [`ESLint report unavailable: ${collected.message ?? ''}`];
  else {
    try {
      const baseline = readLintBaseline(baselineFile);
      const allowedCounts = baseline?.files ?? {};
      const regressions = lintRegressions(collected.counts, allowedCounts);
      const total = lintTotal(collected.counts);
      const allowed = lintTotal(allowedCounts);
      ok = regressions.length === 0;
      verdict = ok
        ? [`ESLint: ${total} error(s), none above the baseline of ${allowed} (${repoPath(baselineFile)}${baseline ? '' : ', no baseline file'})`]
        : [`ESLint: ${regressions.length} count(s) above the baseline (${repoPath(baselineFile)}):`, ...regressions.map(line => '  ' + line)];
      if (ok && total < allowed) verdict.push(`The baseline can come down by ${allowed - total}: node scripts/check.ts --lower-lint-baseline`);
    } catch (error) {
      if (!isLintReportError(error)) throw error;
      verdict = [`ESLint report unavailable: ${error.message}`];
    }
  }
  for (const line of verdict) print(line);
  print(ok ? 'PASS' : 'FAIL (lint)');
  return { ...collected.row, ok, output: [collected.row.output ?? '', collected.extraOutput, ...verdict].filter(Boolean).join('\n') };
}

export async function lowerLintBaseline(node: string, baselineFile: string = LINT_BASELINE, extraDirs: readonly string[] = [], cache: string | null = null): Promise<number> {
  return withTempDir('builder-lint-', async holder => {
    const collected = await collectLintCounts(node, path.join(holder, 'eslint.json'), extraDirs, cache);
    if (!collected.ok) {
      print(collected.reason === 'base' ? `ESLint did not run to the end (exit ${String(collected.row.returnCode)}).`
        : collected.reason === 'external' ? 'ESLint did not run to the end on external tests.' : `${collected.message ?? 'ESLint report unavailable'}.`);
      return 1;
    }
    const baseline = readLintBaseline(baselineFile);
    if (!baseline) {
      print(`No lint baseline at ${repoPath(baselineFile)}.`);
      return 1;
    }
    const regressions = lintRegressions(collected.counts, baseline.files);
    for (const line of regressions) print(`above the baseline: ${line}`);
    if (regressions.length) return 1;
    const files = loweredLintBaseline(collected.counts, baseline.files);
    fs.writeFileSync(baselineFile, lintBaselineText(files), 'utf8');
    print(`Lint baseline: ${lintTotal(baseline.files)} -> ${lintTotal(files)} error(s)`);
    return 0;
  });
}

function verifyPackageReceipt(file: string, evidenceErrors: string[]): JsonValue | null {
  let doc: JsonValue | null = null;
  try {
    doc = readJson(file);
    if (!isFilled(receiptField(receiptField(doc, 'verification', {}), 'ok'))) evidenceErrors.push('Package receipt does not prove a verified artifact');
    else {
      const sha = receiptField(receiptField(doc, 'artifact', {}), 'manifestSha256', '');
      if (typeof sha !== 'string') throw new WrongTypeError(`expected a string, got ${kindOf(sha)}`);
      if (!/^[0-9a-f]{64}$/.test(sha)) evidenceErrors.push('Package receipt does not prove a verified artifact');
    }
  } catch (error) {
    if (!caughtReceiptError(error, [InvalidJsonError, InvalidUtf8Error, NotAnObjectError, WrongTypeError])) throw error;
    evidenceErrors.push(`Package receipt unavailable: ${error.message}`);
  }
  return doc;
}

function verifyJourneyReceipt(file: string, artifact: JsonValue | null, evidenceErrors: string[]): JsonValue | null {
  let doc: JsonValue | null = null;
  try {
    doc = readJson(file);
    const items = receiptItems(receiptField(doc, 'routes', []));
    const names = items.map(row => scalarName(requiredReceiptField(row, 'name')));
    const routesOk = ['project', 'Configure', 'Download', 'assembly', 'direct assembly link'].every(n => names.includes(n))
      && items.every(row => {
        const d = receiptField(row, 'durationMs');
        return (typeof d === 'number' || typeof d === 'boolean' || d instanceof JsonFloat) && numberValueOf(d) >= 0;
      });
    const proven = isFilled(receiptField(doc, 'ok')) && receiptField(doc, 'format') === 'monolith-builder-journey-v1'
      && jsonEquals(receiptField(doc, 'manifestSha256'), receiptField(receiptField(isFilled(artifact) ? artifact : {}, 'artifact', {}), 'manifestSha256'))
      && routesOk && isFilled(receiptField(receiptField(doc, 'download', {}), 'sha256'));
    if (!proven) evidenceErrors.push('Browser receipt does not prove the packaged release journey');
  } catch (error) {
    if (!caughtReceiptError(error, [InvalidJsonError, InvalidUtf8Error, NotAnObjectError, WrongTypeError, MissingKeyError])) throw error;
    evidenceErrors.push(`Browser receipt unavailable: ${error.message}`);
  }
  return doc;
}

export const hooks = {
  run: run as (...args: Parameters<typeof run>) => CheckRow | Promise<CheckRow>,
  httpSmoke, sourceIdentity, selectAffected,
  print(text: string): void { process.stdout.write(text + '\n'); },
};

export interface Checkout { dir: string; tree: string }

function checkArguments(argv: string[]) {
  const parser = new CliParser('check.ts', 'Run portable Builder repository checks.')
    .option('--quick', { action: 'store_true', help: 'run the portable core checks' })
    .option('--full', { action: 'store_true', help: 'run everything: every test, the enabled release package and its browser journey' })
    .option('--affected', { help: 'run only the tests the changes since the merge base with this ref affect (scripts/affected.ts)' })
    .option('--json', { action: 'store_true', help: 'with --affected, print the selection as JSON and run nothing' })
    .option('--projects', { action: 'append', help: 'project folder or root (repeatable)' })
    .option('--tests', { action: 'append', help: 'external test folder (repeatable)' })
    .option('--site', { help: 'site profile naming local project folders' })
    .option('--node', { help: 'path to the Node.js executable' })
    .option('--report', { help: 'write a check receipt outside the source checkout' })
    .option('--lower-lint-baseline', { action: 'store_true', help: 'lower scripts/eslint-baseline.json to a fresh ESLint run, and nothing else' })
    .option('--fail-fast', { action: 'store_true', help: 'stop at the first failing row' });
  const args = parser.parse(argv);
  const lowerLint = Boolean(args['lower_lint_baseline']), full = Boolean(args['full']);
  const affected = typeof args['affected'] === 'string' ? args['affected'] : null;
  const report = typeof args['report'] === 'string' ? args['report'] : null;
  const bad = ([
    [Boolean(args['quick'] && full), '--full cannot be combined with --quick'],
    [lowerLint && Boolean(args['quick'] || full || affected !== null || report !== null), '--lower-lint-baseline runs alone'],
    [affected !== null && Boolean(args['quick'] || full), '--affected cannot be combined with --quick or --full'],
    [Boolean(args['json']) && affected === null, '--json needs --affected'],
    [report !== null && isInside(resolvePath(report), resolvePath(ROOT)), '--report must be outside the source checkout'],
  ] as Array<[boolean, string]>).find(([cond]) => cond);
  return { parser, args, lowerLint, full, affected, report, problem: bad?.[1] ?? null };
}

const skipped = (): string => stopping ? 'not run: the check was stopped' : 'not run: an earlier row failed (--fail-fast)';

export async function main(argv: string[], checkout: Checkout | null = null): Promise<number> {
  try { return await runChecks(argv, checkout); } finally { stopping = failedFast = false; }
}

async function runChecks(argv: string[], checkout: Checkout | null): Promise<number> {
  const { parser, args, lowerLint, full, affected, report, problem } = checkArguments(argv);
  const usageError = (msg: string): number => {
    process.stderr.write(`${parser.usage()}\ncheck.ts: error: ${msg}\n`);
    return 2;
  };
  const failFast = Boolean(args['fail_fast']);
  const lintInput = lintInputs(), lintCache = checkout && lintInput !== null ? lintReportFile(checkout.dir, lintInput, checkout.tree) : null;
  if (problem) return usageError(problem);

  const startedAt = isoformat(runtime().utcNow());
  let sourceBefore: SourceIdentity | null = null;
  try { sourceBefore = report !== null ? await hooks.sourceIdentity() : null; }
  catch (error) {
    if (!(error instanceof ProcessError) && !caughtReceiptError(error, [])) throw error;
    print(`Cannot identify checked source: ${errorText(error)}`);
    return 1;
  }

  const hadProjects = projectsRoots().length > 0;
  const cliProjects = (args['projects'] as string[] | null) ?? [];
  const cliTests = (args['tests'] as string[] | null) ?? [];
  const site = typeof args['site'] === 'string' && args['site'] ? path.resolve(args['site']) : null;
  return withSiteProfileEnv(site, () => withProjects(cliProjects.length ? cliProjects : null, async () => {
    let externalTests: { projects: string[]; dirs: string[] };
    try {
      externalTests = externalTestDirs({ projects: cliProjects.length ? cliProjects : undefined, tests: cliTests, site });
    }
    catch (error) { return usageError(errorText(error)); }
    const externalTestArgs = [...(cliProjects.length || site ? externalTests.projects.flatMap(f => ['--projects', f]) : []), ...cliTests.flatMap(f => ['--tests', f])];
    let selection: Selection | null = null;
    if (affected !== null) {
      try { selection = await hooks.selectAffected(ROOT, affected, site ? liveProjectFolders(site) : undefined); }
      catch (error) {
        if (!(error instanceof AffectedError)) throw error;
        const msg = `Cannot select the affected tests: ${error.message}`;
        if (args['json']) process.stderr.write(msg + '\n'); else print(msg);
        return 2;
      }
      if (args['json']) {
        print(JSON.stringify(selectionDocument(selection, jsTestFiles(ROOT)), null, 2));
        return 0;
      }
      for (const line of selectionLines(selection)) print(line);
    }
    const everyTest = full || (selection !== null && selection.full !== null);
    const node = typeof args['node'] === 'string' && args['node'] ? args['node'] : which('node');
    if (!node) {
      print('Node.js was not found. Supply --node PATH.');
      return 2;
    }
    if (lowerLint) return lowerLintBaseline(node, LINT_BASELINE, externalTests.dirs, lintCache);

    const results: CheckRow[] = [], evidenceErrors: string[] = [];
    let artifact: JsonValue | null = null, browserJourney: JsonValue | null = null;
    await withTempDir('monolith-builder-package-', async temporary => {
      const selected = selection?.full === null ? selection.javascript.map(t => t.file) : null;
      const testList = path.join(temporary, 'affected-tests.txt');
      if (selected?.length) fs.writeFileSync(testList, selected.join('\n') + '\n', 'utf8');
      const javascriptArgs = selected === null ? (everyTest ? ['--require-step-kernel', '--full'] : [])
        : [...(selected.includes(STEP_KERNEL_TEST) ? ['--require-step-kernel'] : []), '--full', '--files-from', testList];
      type Row = [string, string[] | ((dir: string) => CheckRow | Promise<CheckRow>)];
      const beside = liveProjectFolders(site);
      const projectArgs = beside.flatMap(f => ['--projects', f]);
      const checks: Row[] = [
        ['Repository packaging and privacy', [node, 'scripts/check_repository.ts']],
        ['Current dataset integrity', [node, 'pipeline/check_dataset_native.ts', ...projectArgs]],
        ['Dataset conformance', [node, 'pipeline/check_dataset_conformance.ts', '--all', ...projectArgs]],
        ['Strict TypeScript', [node, 'scripts/typecheck.ts']],
        ['Node-side TypeScript', [node, 'scripts/typecheck-node.ts']],
        ['Test fixture TypeScript', [node, 'scripts/typecheck-tests.ts', ...externalTestArgs]],
        ['ESLint', dir => lintCheck(node, path.join(dir, 'eslint.json'), LINT_BASELINE, externalTests.dirs, lintCache)],
      ];
      const BUILD_ROW = 3, runtimeChecks: Row[] = [];
      if (selected?.length !== 0) {
        const jsCommand = [node, 'scripts/run_js_tests.ts', ...javascriptArgs, ...externalTestArgs];
        if (!hadProjects && cliProjects.length) {
          const env = { ...process.env };
          delete env['BUILDER_PROJECTS'];
          runtimeChecks.push(['JavaScript tests', () => hooks.run('JavaScript tests', jsCommand, { env })]);
        } else runtimeChecks.push(['JavaScript tests', jsCommand]);
      }
      runtimeChecks.push(['Garden', [node, 'scripts/garden.ts', 'check', ...(affected !== null ? ['--base', affected] : [])]]);

      type Lane = Promise<[CheckRow, string[]]>;
      const lanes: Lane[] = [];
      const lane = (label: string, after: Promise<unknown> | undefined, step: () => CheckRow | Promise<CheckRow>): Lane => {
        const pending = block.run([], async (): Promise<[CheckRow, string[]]> => {
          await after;
          if (failedFast || stopping) {
            const scope = skipped();
            print(`\n[${label}]\n${scope}`);
            return [{ label, ok: false, scope }, block.getStore() ?? []];
          }
          const row = await step();
          if (failFast && !row.ok && !failedFast) {
            failedFast = true;
            stopRunning();
          }
          return [row, block.getStore() ?? []];
        });
        pending.catch(() => undefined);
        return pending;
      };
      const reported = async (pending: Lane): Promise<CheckRow> => {
        const [row, lines] = await pending;
        for (const line of lines) hooks.print(line);
        results.push(row);
        return row;
      };
      try {
        const listedRow = ([label, listed]: Row): CheckRow | Promise<CheckRow> => typeof listed === 'function' ? listed(temporary) : hooks.run(label, listed);
        for (const [index, row] of checks.entries()) lanes.push(lane(row[0], index === BUILD_ROW ? Promise.all(lanes.slice(0, BUILD_ROW)) : undefined, () => listedRow(row)));
        const built = lanes[BUILD_ROW];
        for (const row of runtimeChecks) lanes.push(lane(row[0], built, () => listedRow(row)));
        const listedRows = lanes.length;

        const out = path.join(temporary, 'builder');
        const packageReport = path.join(temporary, 'package.json');
        const quickSettings = path.join(temporary, 'quick-settings.json');
        const quick = withProjects(beside.length ? beside : null, () => {
          const chosen = quickGateDataset();
          if (!full && chosen !== null) {
            const live = builderFile(ROOT, 'settings');
            const read = fs.existsSync(live) ? readJson(live) : {};
            fs.writeFileSync(quickSettings, dumps(quickGateSettings(isObject(read) ? settingsWithProjects(read) as JsonValue : read, chosen), { indent: 2 }) + '\n', 'utf8');
          }
          return chosen;
        });
        const packageLabel = full ? 'Enabled release package' : 'Static Builder package (small fixture)';
        const packaging = lane(packageLabel, built, () => quick === null ? { label: packageLabel, ok: true, scope: NO_PROJECT } : hooks.run(packageLabel, [
          node, 'pipeline/package_builder_deploy.ts', '--out', out, ...projectArgs,
          ...(full ? [] : ['--dataset', quick, '--settings', quickSettings]), ...(report !== null || full ? ['--report', packageReport] : []),
        ]));
        const journeyReport = path.join(temporary, 'browser.json');
        const browserArtifacts = report !== null ? path.join(path.dirname(report), pathStem(path.basename(report)) + '.browser') : path.join(temporary, 'browser');
        const journey = full && quick !== null ? lane('Generated Builder browser journey', packaging, async () => (await packaging)[0].ok
          ? hooks.run('Generated Builder browser journey', [node, 'scripts/check-builder-journey.ts', ...journeyRendererArgs(), '--bundle', out, '--report', journeyReport, '--artifacts', browserArtifacts])
          : { label: 'Generated Builder browser journey', ok: false, scope: 'not run because package generation failed' }) : null;
        const smoke = lane('Source HTTP smoke', built, async () => {
          const t0 = performance.now();
          return { label: 'Source HTTP smoke', ok: await hooks.httpSmoke(node, site), durationMs: durationSince(t0), scope: 'nonempty source resources and registry, no browser execution' };
        });
        lanes.push(packaging, ...(journey ? [journey] : []), smoke);

        for (const pending of lanes.slice(0, listedRows)) await reported(pending);
        if (selected?.length === 0) {
          print('\n[JavaScript tests]\nnone affected\nPASS');
          results.push({ label: 'JavaScript tests', ok: true, scope: 'no affected JavaScript tests' });
        }
        const packageOk = (await reported(packaging)).ok;
        if ((report !== null || full) && quick !== null) artifact = verifyPackageReceipt(packageReport, evidenceErrors);
        if (journey) {
          await reported(journey);
          if (packageOk) browserJourney = verifyJourneyReceipt(journeyReport, artifact, evidenceErrors);
        }
        await reported(smoke);
      } finally { await Promise.allSettled(lanes); }
    });

    if (report !== null && !stopping) {
      let sourceAfter: SourceIdentity | null = null;
      try {
        sourceAfter = await hooks.sourceIdentity();
        if (!jsonEquals(sourceBefore, sourceAfter)) evidenceErrors.push('Source changed during verification');
      }
      catch (error) {
        if (!(error instanceof ProcessError) && !caughtReceiptError(error, [])) throw error;
        evidenceErrors.push(`Cannot reidentify checked source: ${error.message}`);
      }
      const javascript = results.find(row => row.label === 'JavaScript tests');
      if (!javascript) throw new Error('StopIteration');
      const jsOut = javascript.output ?? '';
      const skipped = jsOut.split('\n').filter(l => l.startsWith('SKIPPED ') && l.length > 8).map(l => l.slice(8));
      const kernel = 'core/step-assembly-kernel.test.ts';
      const receipt = {
        format: 'monolith-studio-checks-v1', startedAt, finishedAt: isoformat(runtime().utcNow()), mode: full ? 'full' : selection ? 'affected' : 'quick',
        ok: results.every(r => r.ok) && !evidenceErrors.length, sourceAtStart: sourceBefore, sourceAtEnd: sourceAfter, sourceStable: jsonEquals(sourceBefore, sourceAfter),
        checks: results, package: artifact, browser: browserJourney, evidenceErrors,
        coverage: {
          browserJourney: !full ? 'not-run' : isFilled(browserJourney) && isFilled(receiptField(browserJourney, 'ok')) && !evidenceErrors.length && results.some(r => r.label === 'Generated Builder browser journey' && r.ok) ? 'passed' : 'not-proven',
          routeReadiness: isFilled(browserJourney) && isFilled(receiptField(browserJourney, 'routes')) ? 'measured' : 'not-run',
          stepKernelExecution: javascript.ok && jsOut.includes(`# ${kernel}`) && !skipped.includes(kernel) ? 'passed' : 'not-proven',
          javascriptSkippedFiles: skipped,
        },
      };
      try {
        fs.mkdirSync(path.dirname(path.resolve(report)), { recursive: true });
        fs.writeFileSync(report, dumps(receipt, { indent: 2, ensureAscii: false }) + '\n', 'utf8');
      }
      catch (error) { evidenceErrors.push(`Cannot write check receipt: ${errorText(error)}`); }
    }
    for (const error of evidenceErrors) print(`FAIL: ${error}`);
    if (selection) {
      const { selected: count, total } = affectedCounts(selection);
      print(`\naffected: ${count} of ${total} tests`);
    }
    const passed = results.filter(r => r.ok).length;
    print(`\nBuilder checks: ${passed}/${results.length} passed`);
    return passed === results.length && !evidenceErrors.length ? 0 : 1;
  }));
}

const CHECKOUT_DIR_ENV = 'BUILDTHROUGH_CHECK_DIR', CHECKOUT_TREE_ENV = 'BUILDTHROUGH_CHECK_TREE', WORDING_ONLY = new Set(['GARDEN_PR_TITLE', 'GARDEN_GROWTH_APPROVED']);
const settingsEnv = (): Array<[string, string]> =>
  Object.entries(process.env).flatMap(([name, value]): Array<[string, string]> => /^(?:BUILDER|MONOLITH|GARDEN|STUDIO|JOINS|SOLIDCRAFT)_|^STEP_ASSEMBLER_WORK$/.test(name) && value ? [[name, value]] : []).sort(([a], [b]) => compareCodePoints(a, b));
function lintInputs(): string | null {
  const names = process.env['BUILDER_PROJECT_NAMES']?.trim();
  try {
    const tsconfig = process.env['BUILDER_TEST_TSCONFIG']?.trim(), contents = (file: string | undefined): string => file ? sha256(readBytes(path.resolve(ROOT, file))) : '';
    return JSON.stringify({ node: process.version, tsconfig: contents(tsconfig), tsconfigDir: tsconfig ? path.dirname(path.resolve(ROOT, tsconfig)) : '', names: contents(names) });
  } catch { return null; }
}

function checkGroup(argv: string[], checkout: Checkout, started: (group: number) => void): Promise<{ code: number; output: string; cacheable: boolean }> {
  return new Promise(resolve => {
    const output: Buffer[] = [], signals = ['SIGINT', 'SIGTERM', 'SIGHUP'] as const;
    let cacheable = true;
    const forward = (signal: NodeJS.Signals): void => {
      cacheable = false;
      if (!child.pid) return;
      if (WINDOWS) spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
      else try { process.kill(-child.pid, signal); } catch { return; }
    };
    for (const signal of signals) process.on(signal, forward);
    const child = spawn(process.execPath, [...process.execArgv, import.meta.filename, ...argv], {
      stdio: ['ignore', 'pipe', 'pipe'], detached: !WINDOWS, windowsHide: true, env: { ...process.env, [CHECKOUT_DIR_ENV]: checkout.dir, [CHECKOUT_TREE_ENV]: checkout.tree },
    });
    child.stdout.on('data', (chunk: Buffer) => { output.push(chunk); process.stdout.write(chunk); });
    child.stderr.on('data', (chunk: Buffer) => { output.push(chunk); process.stderr.write(chunk); });
    if (child.pid) started(child.pid);
    const done = (code: number): void => {
      for (const signal of signals) process.off(signal, forward);
      resolve({ code, output: normalizeNewlines(Buffer.concat(output).toString('utf8')), cacheable });
    };
    child.on('error', error => {
      cacheable = false;
      output.push(Buffer.from(launchErrorText(error, process.execPath) + '\n'));
      done(1);
    });
    child.on('close', (status, signal) => {
      const code = returnCodeOf(status, signal);
      if (signal) cacheable = false;
      done(code < 0 ? 128 - code : code);
    });
  });
}

export async function guardedMain(argv: string[]): Promise<number> {
  const dir = process.env[CHECKOUT_DIR_ENV], tree = process.env[CHECKOUT_TREE_ENV];
  if (dir && tree) {
    delete process.env[CHECKOUT_DIR_ENV];
    delete process.env[CHECKOUT_TREE_ENV];
    leader = !WINDOWS;
    let stopping = false;
    for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) process.on(signal, () => {
      if (ending === signal) { ending = null; return; }
      if (stopping) return;
      stopping = true;
      void endRows(signal);
    });
    return main(argv, { dir, tree });
  }
  const { args, affected, report, lowerLint, problem } = checkArguments(argv);
  const lockDir = problem || args['json'] ? null : await checkoutFolder(ROOT);
  if (lockDir === null) return main(argv);
  const env = settingsEnv();
  let baseCommit = '';
  if (affected !== null) try { baseCommit = trimText((await gitBuffer(ROOT, ['rev-parse', '--verify', '--quiet', `${affected}^{commit}`])).toString('utf8')); } catch { baseCommit = ''; }
  const outside = [args['projects'], args['tests']].some(list => Array.isArray(list) && list.length > 0) || typeof args['site'] === 'string' || report !== null;
  return guarded({
    dir: lockDir, kind: JSON.stringify({ argv, cwd: process.cwd(), baseCommit, node: process.version, env }),
    external: outside || env.some(([name]) => !WORDING_ONLY.has(name)),
    writes: lowerLint,
    tree: () => treeOf(ROOT, lockDir), print: text => hooks.print(text),
    start: (now, started) => checkGroup(argv, { dir: lockDir, tree: now }, started),
  });
}

runCli(import.meta.url, guardedMain);
