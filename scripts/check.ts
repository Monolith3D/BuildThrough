import { AsyncLocalStorage } from 'node:async_hooks';
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { CliParser, runCli } from '../server/cli_args.ts';
import { compareCodePoints, isFilled, isObject, jsonEquals, kindOf } from '../server/json_value.ts';
import { roundHalfEven } from '../server/rounding.ts';
import { trimText, WHITESPACE } from '../server/text.ts';
import { MissingKeyError, NotAnObjectError, WrongTypeError } from '../server/errors.ts';
import { createTempFolder, isInside, normalizeNewlines, readBytes, readText, resolvePath, WINDOWS } from '../server/files.ts';
import { isoformat, runtime } from '../server/runtime.ts';
import { dumps, InvalidJsonError, InvalidUtf8Error, JsonFloat, parse, toFloat, type JsonValue } from '../server/storage_json.ts';
import { AffectedError, affectedCounts, jsTestFiles, selectAffected, selectionDocument, selectionLines, STEP_KERNEL_TEST, type Selection } from './affected.ts';
import { pathStem, which } from './check_repository.ts';
import { loadRegistry, loadTrackedRegistry } from '../pipeline/dataset_registry.ts';
import { builderFile, configureProjects, projectsRoots, settingsWithProjects, sourceFile } from '../server/project_files.ts';
import { liveProjectFolders } from './site.ts';
import { externalTestDirs } from './run_js_tests.ts';

export const ROOT = path.resolve(import.meta.dirname, '..');

export interface CheckRow {
  label: string;
  command?: string[];
  ok: boolean;
  returnCode?: number;
  durationMs?: number | JsonFloat;
  output?: string;
  scope?: string;
}

export interface SourceIdentity {
  commit: string;
  clean: boolean;
  statusSha256: string;
  diffSha256: string;
  untracked: Array<{ path: string; sha256: string }>;
}

const RSTRIP = new RegExp(`${WHITESPACE}+$`);

function rstrip(text: string): string {
  return text.replace(RSTRIP, '');
}

function returnCodeOf(status: number | null, signal: NodeJS.Signals | null): number {
  if (status !== null) return status;
  if (signal) return WINDOWS ? 1 : -(os.constants.signals[signal] ?? 0);
  return -1;
}

function launchErrorText(error: Error, executable: string): string {
  const code = (error as NodeJS.ErrnoException).code;
  if (code === 'ENOENT') return `could not start ${executable}: program not found`;
  if (code === 'EACCES') return `could not start ${executable}: permission denied`;
  return error.message;
}

function durationSince(started: number): JsonFloat | number {
  return toFloat(roundHalfEven(performance.now() - started, 1));
}

const block = new AsyncLocalStorage<string[]>();

function print(text: string): void {
  const lines = block.getStore();
  if (lines) lines.push(text);
  else hooks.print(text);
}

export async function run(label: string, command: string[], options: { cwd?: string; verdict?: boolean; env?: NodeJS.ProcessEnv } = {}): Promise<CheckRow> {
  print(`\n[${label}]`);
  const started = performance.now();
  const holder = fs.mkdtempSync(path.join(os.tmpdir(), 'builder-check-output-'));
  const capture = path.join(holder, 'output.txt');
  let code: number;
  let output: string;
  const fd = fs.openSync(capture, 'w+');
  try {
    const [executable, ...args] = command as [string, ...string[]];
    const child = spawn(executable, args, {
      cwd: options.cwd ?? ROOT, stdio: ['inherit', fd, fd], windowsHide: true,
      env: { ...(options.env ?? process.env), PYTHONDONTWRITEBYTECODE: '1' },
    });
    const ended = await new Promise<Error | [number | null, NodeJS.Signals | null]>(resolve => {
      child.on('error', resolve);
      child.on('close', (status, signal) => { resolve([status, signal]); });
    });
    if (ended instanceof Error) {
      code = -1;
      output = launchErrorText(ended, executable);
    } else {
      code = returnCodeOf(...ended);
      output = normalizeNewlines(fs.readFileSync(capture).toString('utf8'));
    }
  } finally {
    fs.closeSync(fd);
    fs.rmSync(holder, { recursive: true, force: true, maxRetries: 5 });
  }
  if (output) print(rstrip(output));
  if (options.verdict ?? true) print(code === 0 ? 'PASS' : `FAIL (${code})`);
  return { label, command, ok: code === 0, returnCode: code, durationMs: durationSince(started), output };
}

class ProcessError extends Error {}

function gitCommand(root: string, args: string[]): string[] {
  return ['git', '-C', root, ...args];
}

function gitStream(root: string, args: string[], sink: (chunk: Buffer) => void): Promise<void> {
  const command = gitCommand(root, args);
  return new Promise((resolve, reject) => {
    const child = spawn('git', command.slice(1), { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    child.stdout.on('data', (chunk: Buffer) => sink(chunk));
    child.stderr.resume();
    child.on('error', error => reject(new ProcessError(launchErrorText(error, 'git'))));
    child.on('close', (status, signal) => {
      const code = returnCodeOf(status, signal);
      if (code === 0) resolve();
      else reject(new ProcessError(`${command.join(' ')} exited with status ${code}`));
    });
  });
}

async function gitBuffer(root: string, args: string[]): Promise<Buffer> {
  const chunks: Buffer[] = [];
  await gitStream(root, args, chunk => chunks.push(chunk));
  return Buffer.concat(chunks);
}

async function gitSha256(root: string, args: string[]): Promise<string> {
  const hash = crypto.createHash('sha256');
  await gitStream(root, args, chunk => hash.update(chunk));
  return hash.digest('hex');
}

export async function sourceIdentity(root: string = ROOT): Promise<SourceIdentity> {
  const status = await gitBuffer(root, ['status', '--porcelain=v1', '-z', '--untracked-files=all']);
  const untracked: Array<{ path: string; sha256: string }> = [];
  for (const raw of (await gitBuffer(root, ['ls-files', '--others', '--exclude-standard', '-z'])).toString('utf8').split('\0')) {
    if (!raw) continue;
    const data = readBytes(path.join(root, raw));
    untracked.push({ path: raw, sha256: crypto.createHash('sha256').update(data).digest('hex') });
  }
  return {
    commit: trimText((await gitBuffer(root, ['rev-parse', 'HEAD'])).toString('utf8')),
    clean: status.length === 0,
    statusSha256: crypto.createHash('sha256').update(status).digest('hex'),
    diffSha256: await gitSha256(root, ['diff', '--binary', 'HEAD', '--']),
    untracked,
  };
}

export function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const address = probe.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      probe.close(() => resolve(port));
    });
  });
}

class UrlError extends Error {}

function urlRead(url: string, timeoutMs: number, redirects = 0): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const request = http.get(url, { agent: false, timeout: timeoutMs }, response => {
      const status = response.statusCode ?? 0;
      const location = response.headers.location;
      if ([301, 302, 303, 307, 308].includes(status) && location && redirects < 10) {
        response.resume();
        urlRead(new URL(location, url).toString(), timeoutMs, redirects + 1).then(resolve, reject);
        return;
      }
      const chunks: Buffer[] = [];
      response.on('data', (chunk: Buffer) => chunks.push(chunk));
      response.on('end', () => {
        if (status < 200 || status >= 300) reject(new UrlError(`HTTP Error ${status}: ${response.statusMessage ?? ''}`));
        else resolve(Buffer.concat(chunks));
      });
      response.on('error', error => reject(new UrlError(error.message)));
    });
    request.on('timeout', () => request.destroy(new UrlError('timed out')));
    request.on('error', error => {
      if (error instanceof UrlError) reject(error);
      else if ((error as NodeJS.ErrnoException).code === 'ECONNREFUSED' && WINDOWS) {
        reject(new UrlError('connection refused'));
      } else reject(new UrlError(error.message));
    });
  });
}

const sleep = (milliseconds: number): Promise<void> => new Promise(resolve => setTimeout(resolve, milliseconds));

export async function httpSmoke(node: string, site?: string | null): Promise<boolean> {
  print('\n[HTTP boot smoke]');
  const port = await freePort();
  const holder = fs.mkdtempSync(path.join(os.tmpdir(), 'builder-check-smoke-'));
  const logFile = path.join(holder, 'server.log');
  const logFd = fs.openSync(logFile, 'w+');
  let returncode = null as number | null;
  const beside = liveProjectFolders(site);
  const child = spawn(node, ['scripts/serve.ts', '--host', '127.0.0.1', '--port', String(port), '--readonly', '--lan-readonly-port', '0', ...beside.flatMap(folder => ['--projects', folder])], {
    cwd: ROOT, stdio: ['inherit', logFd, logFd], windowsHide: true, env: { ...process.env, MONOLITH_STUDIO_REVISION_DIR: path.join(holder, 'project-revisions') },
  });
  const exited = new Promise<void>(resolve => {
    child.on('exit', (status, signal) => {
      returncode = returnCodeOf(status, signal);
      resolve();
    });
    child.on('error', () => {
      returncode = returncode ?? 1;
      resolve();
    });
  });
  const waitExit = (milliseconds: number): Promise<boolean> =>
    Promise.race([exited.then(() => true), sleep(milliseconds).then(() => false)]);
  try {
    const base = `http://127.0.0.1:${port}`;
    let registry: JsonValue | undefined;
    let loaded = false;
    let lastError = 'server did not become ready';
    const deadline = performance.now() + 20_000;
    while (performance.now() < deadline) {
      if (returncode !== null) {
        lastError = `server exited with ${returncode}`;
        break;
      }
      let body: Buffer;
      try {
        body = await urlRead(base + '/core/datasets.registry.json', 2000);
      } catch (error) {
        lastError = error instanceof Error ? error.message : String(error);
        await sleep(200);
        continue;
      }
      try {
        registry = parse(new TextDecoder('utf-8', { fatal: true }).decode(body));
        loaded = true;
        break;
      } catch (error) {
        if (!(error instanceof InvalidJsonError)) throw error;
        lastError = error.message;
        await sleep(200);
      }
    }
    if (!loaded || registry === null || registry === undefined) {
      print(`FAIL: ${lastError}`);
      return false;
    }
    const paths = [
      '/builder.html',
      '/assets/monolith-ui-contracts.css',
      '/assets/monolith-ui-primitives.css',
      '/assets/monolith-ui-primitives.js',
    ];
    for (const target of paths) {
      const payload = await urlRead(base + target, 5000);
      if (!payload.length) throw new Error(`empty HTTP response: ${target}`);
    }
    const datasets = isObject(registry) ? registry['datasets'] : null;
    const named = projectsRoots();
    if (beside.length) configureProjects(beside);
    let expected: string[];
    try {
      expected = Object.keys(loadRegistry(builderFile(ROOT, 'registry')).datasets).sort(compareCodePoints);
    } finally {
      if (beside.length) configureProjects(named);
    }
    if (!isObject(datasets) || Object.keys(datasets).sort(compareCodePoints).join('\0') !== expected.join('\0')) {
      throw new Error('unexpected runtime dataset registry');
    }
    print('datasets: ' + Object.keys(datasets).sort(compareCodePoints).join(', '));
    print('PASS');
    return true;
  } catch (error) {
    print(`FAIL: ${error instanceof Error ? error.message : String(error)}`);
    return false;
  } finally {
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
    fs.rmSync(holder, { recursive: true, force: true, maxRetries: 5 });
  }
}

function receiptField(value: unknown, key: string, fallback: unknown = null): unknown {
  if (kindOf(value) !== 'object') throw new NotAnObjectError(`expected an object, got ${kindOf(value)}`);
  const object = value as Record<string, unknown>;
  return Object.hasOwn(object, key) ? object[key] : fallback;
}

function requiredReceiptField(value: unknown, key: string): unknown {
  const kind = kindOf(value);
  if (kind === 'object') {
    const object = value as Record<string, unknown>;
    if (!Object.hasOwn(object, key)) throw new MissingKeyError(key);
    return object[key];
  }
  throw new WrongTypeError(`expected an object with "${key}", got ${kind}`);
}

function receiptItems(value: unknown): unknown[] {
  const kind = kindOf(value);
  if (kind === 'array') return value as unknown[];
  if (kind === 'object') return Object.keys(value as object);
  if (kind === 'string') return [...(value as string)];
  throw new WrongTypeError(`expected an array, object or string, got ${kind}`);
}

function scalarName(value: unknown): unknown {
  const kind = kindOf(value);
  if (kind === 'array' || kind === 'object') throw new WrongTypeError(`an ${kind} cannot be used as a key`);
  return value;
}

function isNumberLike(value: unknown): value is number | boolean | JsonFloat {
  return typeof value === 'number' || typeof value === 'boolean' || value instanceof JsonFloat;
}

function numeric(value: number | boolean | JsonFloat): number {
  return value instanceof JsonFloat ? value.value : Number(value);
}

function readJson(file: string): JsonValue {
  return parse(readText(file));
}

function caughtReceiptError(error: unknown, classes: Array<abstract new (...args: never[]) => Error>): error is Error {
  if (!(error instanceof Error)) return false;
  if ('errno' in error) return true;
  return classes.includes(error.constructor as abstract new (...args: never[]) => Error);
}

export function quickGateDataset(registryPath = builderFile(ROOT, 'registry')): string | null {
  const roots = projectsRoots().length > 0, builderRoot = path.dirname(path.dirname(registryPath));
  const registry = roots ? loadRegistry(registryPath) : loadTrackedRegistry(registryPath);
  const settingsFile = builderFile(builderRoot, 'settings');
  const read = fs.existsSync(settingsFile) ? readJson(settingsFile) : null;
  const settings = roots && isObject(read) ? settingsWithProjects(read) as JsonValue : read;
  const availability = settings !== null && typeof settings === 'object' && !Array.isArray(settings) ? (settings as Record<string, JsonValue>)['projectAvailability'] : null;
  const ships = (datasetId: string): boolean => {
    const project = registry.datasets[datasetId]?.project;
    const value = availability !== null && typeof availability === 'object' && !Array.isArray(availability) && typeof project === 'string'
      ? (availability as Record<string, JsonValue>)[project] : undefined;
    return value !== false;
  };
  const size = (datasetId: string): number => {
    const lib = registry.datasets[datasetId]?.lib;
    const library = sourceFile(builderRoot, typeof lib === 'string' ? lib : '');
    return fs.existsSync(library) ? fs.statSync(library).size : Number.POSITIVE_INFINITY;
  };
  const [smallest] = Object.keys(registry.datasets).filter(ships).sort(compareCodePoints).sort((a, b) => size(a) - size(b));
  return smallest ?? null;
}
export const NO_PROJECT = 'not run: the checkout ships no project (name project folders in BUILDER_PROJECTS)';

export function quickGateSettings(live: JsonValue, project: string): JsonValue {
  const object = (value: JsonValue | undefined): Record<string, JsonValue> =>
    value !== null && value !== undefined && typeof value === 'object' && !Array.isArray(value) && !(value instanceof JsonFloat)
      ? value : {};
  const document = { ...object(live) };
  document.projectAvailability = { ...object(document.projectAvailability), [project]: true };
  return document;
}

export const MESA_EGL_VENDOR = '/usr/share/glvnd/egl_vendor.d/50_mesa.json';
export const journeyRendererArgs = (platform: string = process.platform, mesa: boolean = fs.existsSync(MESA_EGL_VENDOR)): string[] =>
  platform === 'linux' && mesa ? ['--software'] : [];

export const LINT_BASELINE = path.join(ROOT, 'scripts', 'eslint-baseline.json');
export const LINT_BASELINE_FORMAT = 'monolith-eslint-baseline-v1';
export type LintCounts = Record<string, Record<string, number>>;
export interface LintBaseline { format: string; files: LintCounts }

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

export const LINT_HEAP_MB = 5120;
export const lintHeapArgs = (nodeOptions: string = process.env['NODE_OPTIONS'] ?? ''): string[] =>
  /--max[-_]old[-_]space[-_]size\b/.test(nodeOptions) ? [] : [`--max-old-space-size=${String(LINT_HEAP_MB)}`];

export const lintThreads = (cores: number = os.availableParallelism(), bytes: number = process.constrainedMemory() || os.totalmem()): number =>
  Math.max(1, Math.min(4, cores, Math.floor(bytes / (5 * 2 ** 30))));

const lintCommand = (node: string, reportFile: string): string[] =>
  [node, ...lintHeapArgs(), 'node_modules/eslint/bin/eslint.js', '.', '--concurrency', String(lintThreads()), '--format', 'json', '--output-file', reportFile];

const externalLintCommand = (node: string, reportFile: string): string[] =>
  [node, ...lintHeapArgs(), path.join(ROOT, 'node_modules/eslint/bin/eslint.js'), '--config', path.join(ROOT, 'eslint.config.js'), '.', '--concurrency', String(lintThreads()), '--format', 'json', '--output-file', reportFile];

function writeExternalLintTsconfig(holder: string, dirs: readonly string[]): string {
  const file = path.join(holder, 'tsconfig.tests.ext.json');
  fs.writeFileSync(file, JSON.stringify({
    extends: path.join(ROOT, 'tsconfig.tests.json'),
    compilerOptions: {
      typeRoots: [path.join(ROOT, 'node_modules/@types')],
      paths: {
        '@builder/*': [path.join(ROOT, '*')],
        '*': [path.join(ROOT, 'node_modules/@types/*'), path.join(ROOT, 'node_modules/*')],
      },
    },
    include: dirs.flatMap(dir => [path.join(dir, '**/*.test.ts'), path.join(dir, '**/*.support.ts')]),
  }));
  return file;
}

async function runExternalLint(node: string, extraDirs: readonly string[]): Promise<{ ok: boolean; reports: unknown[]; output: string }> {
  if (!extraDirs.length) return { ok: true, reports: [], output: '' };
  const holder = createTempFolder(os.tmpdir(), 'builder-lint-ext-');
  const reports: unknown[] = [];
  const outputs: string[] = [];
  try {
    const tsconfig = writeExternalLintTsconfig(holder, extraDirs);
    const env = { ...process.env, BUILDER_TEST_TSCONFIG: tsconfig };
    for (let i = 0; i < extraDirs.length; i++) {
      const dir = extraDirs[i] as string;
      const reportFile = path.join(holder, `eslint-${String(i)}.json`);
      const row = await hooks.run(`ESLint (${repoPath(dir)})`, externalLintCommand(node, reportFile), { cwd: dir, verdict: false, env });
      if (row.output) outputs.push(row.output);
      if (row.returnCode !== 0 && row.returnCode !== 1) return { ok: false, reports, output: outputs.join('\n') };
      const parsed: unknown = JSON.parse(fs.readFileSync(reportFile, 'utf8'));
      if (!Array.isArray(parsed)) throw new WrongTypeError('the ESLint report is not a list of files');
      reports.push(...(parsed as unknown[]));
    }
    return { ok: true, reports, output: outputs.join('\n') };
  } finally {
    fs.rmSync(holder, { recursive: true, force: true, maxRetries: 5 });
  }
}

const repoPath = (file: string): string => path.relative(ROOT, file).split(path.sep).join('/');

export function lintCounts(report: unknown, root: string = ROOT): LintCounts {
  if (!Array.isArray(report)) throw new WrongTypeError('the ESLint report is not a list of files');
  const counts: LintCounts = {};
  for (const file of report as unknown[]) {
    if (!isRecord(file) || typeof file['filePath'] !== 'string' || !Array.isArray(file['messages'])) {
      throw new WrongTypeError('the ESLint report has a file without a path or messages');
    }
    const relative = path.relative(root, file['filePath']).split(path.sep).join('/');
    for (const message of file['messages'] as unknown[]) {
      if (!isRecord(message) || message['severity'] !== 2) continue;
      const rule = typeof message['ruleId'] === 'string' ? message['ruleId'] : 'fatal';
      const rules = counts[relative] ??= {};
      rules[rule] = (rules[rule] ?? 0) + 1;
    }
  }
  return counts;
}

export function readLintBaseline(file: string = LINT_BASELINE): LintBaseline | null {
  if (!fs.existsSync(file)) return null;
  const document: unknown = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (!isRecord(document) || document['format'] !== LINT_BASELINE_FORMAT || !isRecord(document['files'])) {
    throw new WrongTypeError(`${file} is not a ${LINT_BASELINE_FORMAT} document`);
  }
  const files: LintCounts = {};
  for (const [name, rules] of Object.entries(document['files'])) {
    if (!isRecord(rules)) throw new WrongTypeError(`${file}: ${name} does not list rule counts`);
    const kept: Record<string, number> = {};
    for (const [rule, count] of Object.entries(rules)) {
      if (typeof count !== 'number' || !Number.isInteger(count) || count < 1) throw new WrongTypeError(`${file}: ${name} ${rule} is not a positive count`);
      kept[rule] = count;
    }
    files[name] = kept;
  }
  return { format: LINT_BASELINE_FORMAT, files };
}

export function lintBaselineText(files: LintCounts): string {
  const sorted: LintCounts = {};
  for (const name of Object.keys(files).sort(compareCodePoints)) {
    const rules = files[name] ?? {};
    const kept: Record<string, number> = {};
    for (const rule of Object.keys(rules).sort(compareCodePoints)) kept[rule] = rules[rule] ?? 0;
    sorted[name] = kept;
  }
  return JSON.stringify({ format: LINT_BASELINE_FORMAT, files: sorted }, null, 2) + '\n';
}

export function lintRegressions(counts: LintCounts, baseline: LintCounts): string[] {
  const out: string[] = [];
  for (const name of Object.keys(counts).sort(compareCodePoints)) {
    const rules = counts[name] ?? {};
    for (const rule of Object.keys(rules).sort(compareCodePoints)) {
      const now = rules[rule] ?? 0, allowed = baseline[name]?.[rule] ?? 0;
      if (now > allowed) out.push(`${name} ${rule}: ${allowed} -> ${now}`);
    }
  }
  return out;
}

export function loweredLintBaseline(counts: LintCounts, baseline: LintCounts): LintCounts {
  const out: LintCounts = {};
  for (const name of Object.keys(baseline).sort(compareCodePoints)) {
    const rules = baseline[name] ?? {};
    for (const rule of Object.keys(rules).sort(compareCodePoints)) {
      const kept = Math.min(rules[rule] ?? 0, counts[name]?.[rule] ?? 0);
      if (kept > 0) (out[name] ??= {})[rule] = kept;
    }
  }
  return out;
}

export const lintTotal = (counts: LintCounts): number =>
  Object.values(counts).reduce((sum, rules) => sum + Object.values(rules).reduce((a, b) => a + b, 0), 0);

export async function lintCheck(node: string, reportFile: string, baselineFile: string = LINT_BASELINE, extraDirs: readonly string[] = []): Promise<CheckRow> {
  fs.rmSync(reportFile, { force: true });
  const row = await hooks.run('ESLint', lintCommand(node, reportFile), { verdict: false });
  if (row.returnCode !== 0 && row.returnCode !== 1) {
    print(`FAIL (${String(row.returnCode)}): ESLint did not run to the end`);
    return { ...row, ok: false };
  }
  let verdict: string[];
  let ok: boolean;
  let extraOutput = '';
  try {
    const baseReport: unknown = JSON.parse(fs.readFileSync(reportFile, 'utf8'));
    if (!Array.isArray(baseReport)) throw new WrongTypeError('the ESLint report is not a list of files');
    const extra = await runExternalLint(node, extraDirs);
    extraOutput = extra.output;
    if (!extra.ok) {
      print('FAIL: ESLint did not run to the end on external tests');
      return { ...row, ok: false, output: [row.output ?? '', extraOutput].filter(Boolean).join('\n') };
    }
    const counts = lintCounts([...(baseReport as unknown[]), ...extra.reports]);
    const baseline = readLintBaseline(baselineFile);
    const allowedCounts = baseline?.files ?? {};
    const regressions = lintRegressions(counts, allowedCounts);
    const total = lintTotal(counts), allowed = lintTotal(allowedCounts);
    ok = regressions.length === 0;
    verdict = ok
      ? [`ESLint: ${total} error(s), none above the baseline of ${allowed} (${repoPath(baselineFile)}${baseline ? '' : ', no baseline file'})`]
      : [`ESLint: ${regressions.length} count(s) above the baseline (${repoPath(baselineFile)}):`, ...regressions.map(line => '  ' + line)];
    if (ok && total < allowed) verdict.push(`The baseline can come down by ${allowed - total}: node scripts/check.ts --lower-lint-baseline`);
  } catch (error) {
    if (!(error instanceof SyntaxError) && !caughtReceiptError(error, [WrongTypeError])) throw error;
    ok = false;
    verdict = [`ESLint report unavailable: ${error.message}`];
  }
  for (const line of verdict) print(line);
  print(ok ? 'PASS' : 'FAIL (lint)');
  return { ...row, ok, output: [row.output ?? '', extraOutput, ...verdict].filter(Boolean).join('\n') };
}

export async function lowerLintBaseline(node: string, baselineFile: string = LINT_BASELINE, extraDirs: readonly string[] = []): Promise<number> {
  const holder = createTempFolder(os.tmpdir(), 'builder-lint-');
  try {
    const reportFile = path.join(holder, 'eslint.json');
    const row = await hooks.run('ESLint', lintCommand(node, reportFile), { verdict: false });
    if (row.returnCode !== 0 && row.returnCode !== 1) {
      print(`ESLint did not run to the end (exit ${String(row.returnCode)}).`);
      return 1;
    }
    const baseline = readLintBaseline(baselineFile);
    if (!baseline) {
      print(`No lint baseline at ${repoPath(baselineFile)}.`);
      return 1;
    }
    const baseReport: unknown = JSON.parse(fs.readFileSync(reportFile, 'utf8'));
    if (!Array.isArray(baseReport)) {
      print('ESLint report is not a list of files.');
      return 1;
    }
    const extra = await runExternalLint(node, extraDirs);
    if (!extra.ok) {
      print('ESLint did not run to the end on external tests.');
      return 1;
    }
    const counts = lintCounts([...(baseReport as unknown[]), ...extra.reports]);
    const regressions = lintRegressions(counts, baseline.files);
    for (const line of regressions) print(`above the baseline: ${line}`);
    if (regressions.length) return 1;
    const files = loweredLintBaseline(counts, baseline.files);
    fs.writeFileSync(baselineFile, lintBaselineText(files), 'utf8');
    print(`Lint baseline: ${lintTotal(baseline.files)} -> ${lintTotal(files)} error(s)`);
    return 0;
  } finally {
    fs.rmSync(holder, { recursive: true, force: true, maxRetries: 5 });
  }
}

export const hooks = {
  run: run as (...args: Parameters<typeof run>) => CheckRow | Promise<CheckRow>,
  httpSmoke,
  sourceIdentity,
  selectAffected,
  print(text: string): void {
    process.stdout.write(text + '\n');
  },
};

export async function main(argv: string[]): Promise<number> {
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
    .option('--lower-lint-baseline', { action: 'store_true', help: 'lower scripts/eslint-baseline.json to a fresh ESLint run, and nothing else' });
  const args = parser.parse(argv);
  const usageError = (message: string): number => {
    process.stderr.write(`${parser.usage()}\ncheck.ts: error: ${message}\n`);
    return 2;
  };
  if (args['quick'] && args['full']) return usageError('--full cannot be combined with --quick');
  const lowerLint = Boolean(args['lower_lint_baseline']);
  if (lowerLint && (args['quick'] || args['full'] || typeof args['affected'] === 'string' || typeof args['report'] === 'string')) {
    return usageError('--lower-lint-baseline runs alone');
  }
  const affected = typeof args['affected'] === 'string' ? args['affected'] : null;
  if (affected !== null && (args['quick'] || args['full'])) return usageError('--affected cannot be combined with --quick or --full');
  if (args['json'] && affected === null) return usageError('--json needs --affected');
  const full = Boolean(args['full']);
  const report = typeof args['report'] === 'string' ? args['report'] : null;
  if (report !== null && isInside(resolvePath(report), resolvePath(ROOT))) {
    return usageError('--report must be outside the source checkout');
  }
  const startedAt = isoformat(runtime().utcNow());
  let sourceBefore: SourceIdentity | null = null;
  try {
    sourceBefore = report !== null ? await hooks.sourceIdentity() : null;
  } catch (error) {
    if (!(error instanceof ProcessError) && !caughtReceiptError(error, [])) throw error;
    print(`Cannot identify checked source: ${error instanceof Error ? error.message : String(error)}`);
    return 1;
  }

  const previousProjects = projectsRoots();
  const cliProjects = (args['projects'] as string[] | null) ?? [];
  const cliTests = (args['tests'] as string[] | null) ?? [];
  if (cliProjects.length) configureProjects(cliProjects);
  const site = typeof args['site'] === 'string' && args['site'] ? path.resolve(args['site']) : null;
  let externalTests: { projects: string[]; dirs: string[] };
  try {
    externalTests = externalTestDirs({ projects: cliProjects.length ? cliProjects : undefined, tests: cliTests, site });
  } catch (error) {
    configureProjects(previousProjects);
    return usageError(error instanceof Error ? error.message : String(error));
  }
  const externalTestArgs = [
    ...(cliProjects.length || site ? externalTests.projects.flatMap(folder => ['--projects', folder]) : []),
    ...cliTests.flatMap(folder => ['--tests', folder]),
  ];
  try {
  let selection: Selection | null = null;
  if (affected !== null) {
    try {
      selection = await hooks.selectAffected(ROOT, affected, site ? liveProjectFolders(site) : undefined);
    } catch (error) {
      if (!(error instanceof AffectedError)) throw error;
      const message = `Cannot select the affected tests: ${error.message}`;
      if (args['json']) process.stderr.write(message + '\n');
      else print(message);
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
  if (lowerLint) return await lowerLintBaseline(node, LINT_BASELINE, externalTests.dirs);
  const temporary = createTempFolder(os.tmpdir(), 'monolith-builder-package-');
  const selected = selection?.full === null ? selection.javascript.map(test => test.file) : null;
  const testList = path.join(temporary, 'affected-tests.txt');
  if (selected?.length) fs.writeFileSync(testList, selected.join('\n') + '\n', 'utf8');
  const javascriptArgs = selected === null
    ? (everyTest ? ['--require-step-kernel', '--full'] : [])
    : [...(selected.includes(STEP_KERNEL_TEST) ? ['--require-step-kernel'] : []), '--full', '--files-from', testList];
  type Row = [string, string[] | ((temporary: string) => CheckRow | Promise<CheckRow>)];
  const beside = liveProjectFolders(site), projectArgs = beside.flatMap(folder => ['--projects', folder]);
  const checks: Row[] = [
    ['Repository packaging and privacy', [node, 'scripts/check_repository.ts']],
    ['Current dataset integrity', [node, 'pipeline/check_dataset_native.ts', ...projectArgs]],
    ['Dataset conformance', [node, 'pipeline/check_dataset_conformance.ts', '--all', ...projectArgs]],
    ['Strict TypeScript', [node, 'scripts/typecheck.ts']],
    ['Node-side TypeScript', [node, 'scripts/typecheck-node.ts']],
    ['Test fixture TypeScript', [node, 'scripts/typecheck-tests.ts', ...externalTestArgs]],
    ['ESLint', temporary => lintCheck(node, path.join(temporary, 'eslint.json'), LINT_BASELINE, externalTests.dirs)],
  ];
  const BUILD_ROW = 3;
  const runtimeChecks: Row[] = [];
  if (selected?.length !== 0) {
    const jsCommand = [node, 'scripts/run_js_tests.ts', ...javascriptArgs, ...externalTestArgs];
    if (!previousProjects.length && cliProjects.length) {
      const env = { ...process.env };
      delete env['BUILDER_PROJECTS'];
      runtimeChecks.push(['JavaScript tests', () => hooks.run('JavaScript tests', jsCommand, { env })]);
    } else {
      runtimeChecks.push(['JavaScript tests', jsCommand]);
    }
  }
  runtimeChecks.push(['Garden', [node, 'scripts/garden.ts', 'check', ...(affected !== null ? ['--base', affected] : [])]]);

  type Lane = Promise<[CheckRow, string[]]>;
  const lane = (after: Promise<unknown> | undefined, step: () => CheckRow | Promise<CheckRow>): Lane => {
    const pending = block.run([], async (): Promise<[CheckRow, string[]]> => {
      await after;
      return [await step(), block.getStore() ?? []];
    });
    pending.catch(() => undefined);
    return pending;
  };
  const results: CheckRow[] = [];
  const reported = async (pending: Lane): Promise<CheckRow> => {
    const [row, lines] = await pending;
    for (const line of lines) hooks.print(line);
    results.push(row);
    return row;
  };
  const evidenceErrors: string[] = [];
  let artifact: JsonValue | null = null;
  let browserJourney: JsonValue | null = null;
  const lanes: Lane[] = [];
  try {
    const listedRow = ([label, listed]: Row): CheckRow | Promise<CheckRow> => typeof listed === 'function' ? listed(temporary)
      : hooks.run(label, listed);
    for (const [index, row] of checks.entries()) lanes.push(lane(index === BUILD_ROW ? Promise.all(lanes.slice(0, BUILD_ROW)) : undefined, () => listedRow(row)));
    const built = lanes[BUILD_ROW];
    for (const row of runtimeChecks) lanes.push(lane(built, () => listedRow(row)));
    const listedRows = lanes.length;

    const out = path.join(temporary, 'builder');
    const packageReport = path.join(temporary, 'package.json');
    const quickSettings = path.join(temporary, 'quick-settings.json');
    const named = projectsRoots();
    if (beside.length) configureProjects(beside);
    const quick = quickGateDataset();
    if (!full && quick !== null) {
      const live = builderFile(ROOT, 'settings');
      const read = fs.existsSync(live) ? readJson(live) : {};
      const base = isObject(read) ? settingsWithProjects(read) as JsonValue : read;
      fs.writeFileSync(quickSettings, dumps(quickGateSettings(base, quick), { indent: 2 }) + '\n', 'utf8');
    }
    if (beside.length) configureProjects(named);
    const packageLabel = full ? 'Enabled release package' : 'Static Builder package (small fixture)';
    const packaging = lane(built, () => quick === null ? { label: packageLabel, ok: true, scope: NO_PROJECT } : hooks.run(
      packageLabel,
      [node, 'pipeline/package_builder_deploy.ts', '--out', out, ...projectArgs,
        ...(full ? [] : ['--dataset', quick, '--settings', quickSettings]),
        ...(report !== null || full ? ['--report', packageReport] : [])],
    ));
    const journeyReport = path.join(temporary, 'browser.json');
    const browserArtifacts = report !== null
      ? path.join(path.dirname(report), pathStem(path.basename(report)) + '.browser')
      : path.join(temporary, 'browser');
    const journey = full && quick !== null ? lane(packaging, async () => (await packaging)[0].ok
      ? hooks.run('Generated Builder browser journey', [node, 'scripts/check-builder-journey.ts', ...journeyRendererArgs(),
        '--bundle', out, '--report', journeyReport, '--artifacts', browserArtifacts])
      : { label: 'Generated Builder browser journey', ok: false, scope: 'not run because package generation failed' }) : null;
    const smoke = lane(built, async () => {
      const smokeStarted = performance.now();
      const smokeOk = await hooks.httpSmoke(node, site);
      return { label: 'Source HTTP smoke', ok: smokeOk, durationMs: durationSince(smokeStarted),
        scope: 'nonempty source resources and registry, no browser execution' };
    });
    lanes.push(packaging, ...(journey ? [journey] : []), smoke);

    for (const pending of lanes.slice(0, listedRows)) await reported(pending);
    if (selected?.length === 0) {
      print('\n[JavaScript tests]\nnone affected\nPASS');
      results.push({ label: 'JavaScript tests', ok: true, scope: 'no affected JavaScript tests' });
    }
    const packageOk = (await reported(packaging)).ok;
    if ((report !== null || full) && quick !== null) {
      try {
        artifact = readJson(packageReport);
        if (!isFilled(receiptField(receiptField(artifact, 'verification', {}), 'ok'))) {
          evidenceErrors.push('Package receipt does not prove a verified artifact');
        } else {
          const sha = receiptField(receiptField(artifact, 'artifact', {}), 'manifestSha256', '');
          if (typeof sha !== 'string') throw new WrongTypeError(`expected a string, got ${kindOf(sha)}`);
          if (!/^[0-9a-f]{64}$/.test(sha)) evidenceErrors.push('Package receipt does not prove a verified artifact');
        }
      } catch (error) {
        if (!caughtReceiptError(error, [InvalidJsonError, InvalidUtf8Error, NotAnObjectError, WrongTypeError])) throw error;
        evidenceErrors.push(`Package receipt unavailable: ${error.message}`);
      }
    }

    if (journey) {
      await reported(journey);
      if (packageOk) {
        try {
          browserJourney = readJson(journeyReport);
          const required = ['project', 'Configure', 'Download', 'assembly', 'direct assembly link'];
          const journey = browserJourney;
          const unproven = (): boolean => {
            if (!isFilled(receiptField(journey, 'ok'))) return true;
            if (receiptField(journey, 'format') !== 'monolith-builder-journey-v1') return true;
            const packaged = isFilled(artifact) ? artifact : {};
            if (!jsonEquals(receiptField(journey, 'manifestSha256'), receiptField(receiptField(packaged, 'artifact', {}), 'manifestSha256'))) return true;
            const routes = receiptField(journey, 'routes', []);
            const names = receiptItems(routes).map(row => scalarName(requiredReceiptField(row, 'name')));
            if (!required.every(name => names.includes(name))) return true;
            for (const row of receiptItems(routes)) {
              const duration = receiptField(row, 'durationMs');
              if (!isNumberLike(duration)) return true;
              const measured = requiredReceiptField(row, 'durationMs') as number | boolean | JsonFloat;
              if (!(numeric(measured) >= 0)) return true;
            }
            return !isFilled(receiptField(receiptField(journey, 'download', {}), 'sha256'));
          };
          if (unproven()) evidenceErrors.push('Browser receipt does not prove the packaged release journey');
        } catch (error) {
          if (!caughtReceiptError(error, [InvalidJsonError, InvalidUtf8Error, NotAnObjectError, WrongTypeError, MissingKeyError])) throw error;
          evidenceErrors.push(`Browser receipt unavailable: ${error.message}`);
        }
      }
    }
    await reported(smoke);
  } finally {
    await Promise.allSettled(lanes);
    fs.rmSync(temporary, { recursive: true, force: true, maxRetries: 5 });
  }

  if (report !== null) {
    let sourceAfter: SourceIdentity | null = null;
    try {
      sourceAfter = await hooks.sourceIdentity();
      if (!jsonEquals(sourceBefore, sourceAfter)) evidenceErrors.push('Source changed during verification');
    } catch (error) {
      if (!(error instanceof ProcessError) && !caughtReceiptError(error, [])) throw error;
      evidenceErrors.push(`Cannot reidentify checked source: ${(error).message}`);
    }
    const javascript = results.find(row => row.label === 'JavaScript tests');
    if (!javascript) throw new Error('StopIteration');
    const javascriptOutput = javascript.output ?? '';
    const skipped = javascriptOutput.split('\n').filter(line => line.startsWith('SKIPPED ') && line.length > 8).map(line => line.slice(8));
    const kernel = 'core/step-assembly-kernel.test.ts';
    const kernelStatus = javascript.ok && javascriptOutput.includes(`# ${kernel}`) && !skipped.includes(kernel) ? 'passed' : 'not-proven';
    const browserPassed = full
      ? (isFilled(browserJourney) && isFilled(receiptField(browserJourney, 'ok')) && !evidenceErrors.length
        && results.some(row => row.label === 'Generated Builder browser journey' && row.ok) ? 'passed' : 'not-proven')
      : 'not-run';
    const receipt = {
      format: 'monolith-studio-checks-v1',
      startedAt,
      finishedAt: isoformat(runtime().utcNow()),
      mode: full ? 'full' : selection ? 'affected' : 'quick',
      ok: results.every(row => row.ok) && !evidenceErrors.length,
      sourceAtStart: sourceBefore,
      sourceAtEnd: sourceAfter,
      sourceStable: jsonEquals(sourceBefore, sourceAfter),
      checks: results,
      package: artifact,
      browser: browserJourney,
      evidenceErrors,
      coverage: {
        browserJourney: browserPassed,
        routeReadiness: isFilled(browserJourney) && isFilled(receiptField(browserJourney, 'routes')) ? 'measured' : 'not-run',
        stepKernelExecution: kernelStatus,
        javascriptSkippedFiles: skipped,
      },
    };
    try {
      fs.mkdirSync(path.dirname(path.resolve(report)), { recursive: true });
      fs.writeFileSync(report, dumps(receipt, { indent: 2, ensureAscii: false }) + '\n', 'utf8');
    } catch (error) {
      evidenceErrors.push(`Cannot write check receipt: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  for (const error of evidenceErrors) print(`FAIL: ${error}`);

  if (selection) {
    const { selected: count, total } = affectedCounts(selection);
    print(`\naffected: ${count} of ${total} tests`);
  }
  const passed = results.filter(row => row.ok).length;
  const total = results.length;
  print(`\nBuilder checks: ${passed}/${total} passed`);
  return passed === total && !evidenceErrors.length ? 0 : 1;
  } finally {
    configureProjects(previousProjects);
  }
}

runCli(import.meta.url, main);
