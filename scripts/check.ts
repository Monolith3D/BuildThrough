import { AsyncLocalStorage } from 'node:async_hooks';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net, { type AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { loadRegistry, loadTrackedRegistry } from '../pipeline/dataset_registry.ts';
import { CliParser, runCli } from '../server/cli_args.ts';
import { WrongTypeError, errorText } from '../server/errors.ts';
import { createTempFolder, normalizeNewlines, which, WINDOWS } from '../server/files.ts';
import { compareCodePoints, filledText, isObject } from '../server/json_value.ts';
import { BUILDER_FILES, builderFile, projectsRoots, settingsWithProjects, sourceFile } from '../server/project_files.ts';
import { AffectedError, STEP_KERNEL_TEST, affectedCounts, jsTestFiles, selectAffected, selectionDocument, selectionLines, type Selection } from './affected.ts';
import { externalTestDirs } from './run_js_tests.ts';
import { withProjects } from './script_utils.ts';
import { liveProjectFolders } from './site.ts';

export const ROOT = path.resolve(import.meta.dirname, '..');
export interface CheckRow { label: string; command?: string[]; ok: boolean; returnCode?: number; output?: string }

const repoPath = (file: string): string => path.relative(ROOT, file).split(path.sep).join('/');
const block = new AsyncLocalStorage<string[]>();
const print = (text: string): void => {
  const lines = block.getStore();
  if (lines) lines.push(text); else hooks.print(text);
};
async function withTempDir<T>(prefix: string, body: (dir: string) => Promise<T>): Promise<T> {
  const dir = createTempFolder(os.tmpdir(), prefix);
  try { return await body(dir); } finally { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 }); }
}

export async function run(label: string, command: string[], options: { cwd?: string; verdict?: boolean; env?: NodeJS.ProcessEnv } = {}): Promise<CheckRow> {
  print(`\n[${label}]`);
  const [executable, ...args] = command as [string, ...string[]];
  const { returnCode, output } = await withTempDir('builder-check-output-', async holder => {
    const file = path.join(holder, 'output.txt'), fd = fs.openSync(file, 'w');
    try {
      const child = spawn(executable, args, { cwd: options.cwd ?? ROOT, stdio: ['inherit', fd, fd], windowsHide: true, env: { ...(options.env ?? process.env), PYTHONDONTWRITEBYTECODE: '1' } });
      return await new Promise<{ returnCode: number; output: string }>(resolve => {
        child.once('error', error => { resolve({ returnCode: -1, output: `could not start ${executable}: ${error.message}` }); });
        child.once('exit', (status, signal) => { resolve({ returnCode: status ?? (signal && !WINDOWS ? -(os.constants.signals[signal] ?? 1) : 1), output: normalizeNewlines(fs.readFileSync(file, 'utf8')) }); });
      });
    } finally { fs.closeSync(fd); }
  });
  if (output) print(output.trimEnd());
  if (options.verdict ?? true) print(returnCode === 0 ? 'PASS' : `FAIL (${returnCode})`);
  return { label, command, ok: returnCode === 0, returnCode, output };
}

export async function httpSmoke(node: string, site?: string | null): Promise<boolean> {
  print('\n[HTTP boot smoke]');
  const beside = liveProjectFolders(site);
  const port = await new Promise<number>((resolve, reject) => {
    const probe = net.createServer().once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address() as AddressInfo;
      probe.close(() => { resolve(port); });
    });
  });
  return withTempDir('builder-check-smoke-', async holder => {
    const child = spawn(node, ['scripts/serve.ts', '--port', String(port), '--readonly', ...beside.flatMap(folder => ['--projects', folder])], {
      cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, env: { ...process.env, MONOLITH_STUDIO_REVISION_DIR: path.join(holder, 'project-revisions') },
    });
    let log = '';
    const ended = new Promise<string>(resolve => child.once('exit', code => { resolve(`the server ended with ${String(code)}`); }).once('error', error => { resolve(error.message); }));
    const ready = new Promise<string>(resolve => {
      for (const stream of [child.stdout, child.stderr]) stream.on('data', (chunk: Buffer) => { if ((log += chunk.toString('utf8')).includes('  open    http')) resolve(''); });
      AbortSignal.timeout(60_000).addEventListener('abort', () => { resolve('the server did not start in 60 s'); });
    });
    try {
      const failure = await Promise.race([ready, ended]);
      if (failure) throw new Error(`${failure}\n${log}`);
      const read = async (address: string): Promise<string> => {
        const response = await fetch(`http://127.0.0.1:${port}/${address}`, { signal: AbortSignal.timeout(5000) }), body = await response.text();
        if (!response.ok || !body.length) throw new Error(`${address}: HTTP ${response.status}, ${body.length} characters`);
        return body;
      };
      for (const address of ['builder.html', 'assets/monolith-ui-contracts.css', 'assets/monolith-ui-primitives.css', 'assets/monolith-ui-primitives.js']) await read(address);
      const named = (registry: unknown): string => isObject(registry) && isObject(registry['datasets']) ? Object.keys(registry['datasets']).sort(compareCodePoints).join(', ') : 'none listed';
      const served = named(JSON.parse(await read(BUILDER_FILES.siteRegistry)));
      if (served !== named(withProjects(beside.length ? beside : null, () => loadRegistry(builderFile(ROOT, 'registry'))))) throw new Error(`unexpected projects served: ${served}`);
      print(`datasets: ${served}\nPASS`);
      return true;
    } catch (error) {
      print(`FAIL: ${errorText(error)}`);
      return false;
    } finally {
      child.kill();
      const force = setTimeout(() => child.kill('SIGKILL'), 5000);
      await ended;
      clearTimeout(force);
      for (const stream of [child.stdout, child.stderr]) stream.destroy();
    }
  });
}

export function quickGateDataset(registryPath = builderFile(ROOT, 'registry')): string | null {
  const roots = projectsRoots().length > 0, builderRoot = path.dirname(path.dirname(registryPath));
  const { datasets } = roots ? loadRegistry(registryPath) : loadTrackedRegistry(registryPath);
  const file = builderFile(builderRoot, 'settings'), read = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) as unknown : null;
  const settings = roots && isObject(read) ? settingsWithProjects(read) : read;
  const offered = isObject(settings) && isObject(settings['projectAvailability']) ? settings['projectAvailability'] : {};
  const size = (id: string): number => {
    const library = datasets[id]?.lib;
    return typeof library === 'string' && fs.statSync(sourceFile(builderRoot, library), { throwIfNoEntry: false })?.size || Number.POSITIVE_INFINITY;
  };
  return Object.keys(datasets).filter(id => offered[filledText(datasets[id]?.project)] !== false).sort(compareCodePoints).sort((a, b) => size(a) - size(b))[0] ?? null;
}
export function quickGateSettings(live: unknown, project: string): Record<string, unknown> {
  const doc = isObject(live) ? live : {};
  return { ...doc, projectAvailability: { ...(isObject(doc['projectAvailability']) ? doc['projectAvailability'] : {}), [project]: true } };
}

export const MESA_EGL_VENDOR = '/usr/share/glvnd/egl_vendor.d/50_mesa.json';
export const journeyRendererArgs = (platform: string = process.platform, mesa: boolean = fs.existsSync(MESA_EGL_VENDOR)): string[] =>
  platform === 'linux' && mesa ? ['--software'] : [];

export const LINT_BASELINE = path.join(ROOT, 'scripts', 'eslint-baseline.json');
export const LINT_BASELINE_FORMAT = 'monolith-eslint-baseline-v1';
export const LINT_HEAP_MB = 5120;
export type LintCounts = Record<string, Record<string, number>>;
export const lintHeapArgs = (nodeOptions: string = process.env['NODE_OPTIONS'] ?? ''): string[] =>
  /--max[-_]old[-_]space[-_]size\b/.test(nodeOptions) ? [] : [`--max-old-space-size=${String(LINT_HEAP_MB)}`];
export const lintThreads = (cores: number = os.availableParallelism(), bytes: number = process.constrainedMemory() || os.totalmem()): number =>
  Math.max(1, Math.min(4, cores, Math.floor(bytes / (5 * 2 ** 30))));

export function lintCounts(report: unknown, root: string = ROOT): LintCounts {
  if (!Array.isArray(report)) throw new WrongTypeError('the ESLint report is not a list of files');
  const counts: LintCounts = {};
  for (const { filePath, messages } of report as { filePath: string; messages: { severity: number; ruleId?: string | null }[] }[]) {
    for (const { ruleId } of messages.filter(message => message.severity === 2)) {
      const rules = counts[path.relative(root, filePath).split(path.sep).join('/')] ??= {};
      rules[ruleId ?? 'fatal'] = (rules[ruleId ?? 'fatal'] ?? 0) + 1;
    }
  }
  return counts;
}
const eachCount = (counts: LintCounts): [file: string, rule: string, count: number][] => Object.keys(counts).sort(compareCodePoints)
  .flatMap(file => Object.entries(counts[file] ?? {}).sort(([a], [b]) => compareCodePoints(a, b)).map(([rule, count]): [string, string, number] => [file, rule, count]));
const countsOf = (rows: Iterable<[file: string, rule: string, count: number]>): LintCounts => {
  const counts: LintCounts = {};
  for (const [file, rule, count] of rows) if (count > 0) (counts[file] ??= {})[rule] = count;
  return counts;
};
export const lintTotal = (counts: LintCounts): number => eachCount(counts).reduce((sum, [, , count]) => sum + count, 0);
export const lintBaselineText = (files: LintCounts): string => JSON.stringify({ format: LINT_BASELINE_FORMAT, files: countsOf(eachCount(files)) }, null, 2) + '\n';
export const lintRegressions = (counts: LintCounts, baseline: LintCounts): string[] =>
  eachCount(counts).filter(([file, rule, now]) => now > (baseline[file]?.[rule] ?? 0)).map(([file, rule, now]) => `${file} ${rule}: ${baseline[file]?.[rule] ?? 0} -> ${now}`);
export const loweredLintBaseline = (counts: LintCounts, baseline: LintCounts): LintCounts =>
  countsOf(eachCount(baseline).map(([file, rule, allowed]) => [file, rule, Math.min(allowed, counts[file]?.[rule] ?? 0)]));
export function readLintBaseline(file: string = LINT_BASELINE): LintCounts {
  if (!fs.existsSync(file)) return {};
  const doc = JSON.parse(fs.readFileSync(file, 'utf8')) as { format?: unknown; files?: LintCounts };
  if (doc.format !== LINT_BASELINE_FORMAT || !isObject(doc.files)) throw new WrongTypeError(`${file} is not a ${LINT_BASELINE_FORMAT} document`);
  for (const [name, rule, count] of eachCount(doc.files)) if (!Number.isInteger(count) || count < 1) throw new WrongTypeError(`${file}: ${name} ${rule} is not a positive count`);
  return doc.files;
}

const lintAll = (node: string, externalDirs: readonly string[]): Promise<LintCounts> => withTempDir('builder-lint-', async holder => {
  const report = async (label: string, options: { cwd?: string; env?: NodeJS.ProcessEnv } = {}): Promise<unknown[]> => {
    const file = path.join(holder, 'eslint.json'), eslint = 'node_modules/eslint/bin/eslint.js';
    fs.rmSync(file, { force: true });
    const { returnCode } = await hooks.run(label, [
      node, ...lintHeapArgs(), ...(options.cwd ? [path.join(ROOT, eslint), '--config', path.join(ROOT, 'eslint.config.js')] : [eslint]),
      '.', '--concurrency', String(lintThreads()), '--format', 'json', '--output-file', file,
    ], { ...options, verdict: false });
    if (returnCode !== 0 && returnCode !== 1) throw new Error(`ESLint did not run to the end (exit ${String(returnCode)})`);
    return [JSON.parse(fs.readFileSync(file, 'utf8'))].flat() as unknown[];
  };
  const reports = await report('ESLint'), config = path.join(holder, 'tsconfig.tests.ext.json');
  fs.writeFileSync(config, JSON.stringify({ extends: path.join(ROOT, 'tsconfig.tests.json'), include: externalDirs.flatMap(dir => [path.join(dir, '**/*.test.ts'), path.join(dir, '**/*.support.ts')]) }));
  for (const cwd of externalDirs) reports.push(...await report(`ESLint (${repoPath(cwd)})`, { cwd, env: { ...process.env, BUILDER_TEST_TSCONFIG: config } }));
  return lintCounts(reports);
});

export async function lintCheck(node: string, baselineFile: string = LINT_BASELINE, externalDirs: readonly string[] = [], lower = false): Promise<CheckRow> {
  const lines: string[] = [];
  let ok = false;
  try {
    const counts = await lintAll(node, externalDirs), baseline = readLintBaseline(baselineFile), above = lintRegressions(counts, baseline);
    const now = lintTotal(counts), allowed = lintTotal(baseline);
    ok = above.length === 0;
    if (!ok) lines.push(`ESLint: ${above.length} count(s) above the baseline (${repoPath(baselineFile)}):`, ...above.map(line => `above the baseline: ${line}`));
    else if (lower) {
      fs.writeFileSync(baselineFile, lintBaselineText(loweredLintBaseline(counts, baseline)), 'utf8');
      lines.push(`Lint baseline: ${allowed} -> ${now} error(s)`);
    } else lines.push(`ESLint: ${now} error(s), none above the baseline of ${allowed}${now < allowed ? '. It can come down: node scripts/check.ts --lower-lint-baseline' : ''}`);
  } catch (error) { lines.push(errorText(error)); }
  lines.push(ok ? 'PASS' : 'FAIL (lint)');
  print(lines.join('\n'));
  return { label: 'ESLint', ok, output: lines.join('\n') };
}

export const hooks = {
  run: run as (...args: Parameters<typeof run>) => CheckRow | Promise<CheckRow>,
  httpSmoke, selectAffected,
  print(text: string): void { process.stdout.write(text + '\n'); },
};

type Step = () => CheckRow | Promise<CheckRow>;
async function runBeside(steps: readonly Step[]): Promise<CheckRow[]> {
  const pending = steps.map(step => block.run([], async (): Promise<[CheckRow, string[]]> => {
    const lines = block.getStore() ?? [];
    try { return [await step(), lines]; } catch (error) {
      print(`FAIL: ${errorText(error)}`);
      return [{ label: /^\n\[(.*)\]/.exec(lines[0] ?? '')?.[1] ?? 'a check', ok: false }, lines];
    }
  })), rows: CheckRow[] = [];
  for (const row of pending) {
    const [result, lines] = await row;
    for (const line of lines) hooks.print(line);
    rows.push(result);
  }
  return rows;
}

function packageSteps(node: string, full: boolean, site: string | null, temporary: string): Step {
  const beside = liveProjectFolders(site), out = path.join(temporary, 'builder'), settingsFile = path.join(temporary, 'quick-settings.json');
  const label = full ? 'Enabled release package' : 'Static Builder package (small fixture)';
  const chosen = withProjects(beside.length ? beside : null, () => {
    const dataset = quickGateDataset(), live = builderFile(ROOT, 'settings');
    if (dataset !== null && !full) {
      const read: unknown = fs.existsSync(live) ? JSON.parse(fs.readFileSync(live, 'utf8')) : {};
      fs.writeFileSync(settingsFile, JSON.stringify(quickGateSettings(isObject(read) ? settingsWithProjects(read) : read, dataset), null, 2), 'utf8');
    }
    return dataset;
  });
  return async () => {
    if (chosen === null) {
      print(`\n[${label}]\nnot run: the checkout ships no project (name project folders in BUILDER_PROJECTS)`);
      return { label, ok: true };
    }
    const receipt = (name: string): string => path.join(temporary, `${name}.json`), journey = 'Generated Builder browser journey';
    const packaged = await hooks.run(label, [node, 'pipeline/package_builder_deploy.ts', '--out', out, ...(full ? ['--report', receipt('package')] : []), ...beside.flatMap(folder => ['--projects', folder]), ...(full ? [] : ['--dataset', chosen, '--settings', settingsFile])]);
    if (!full || !packaged.ok) return packaged;
    const travelled = await hooks.run(journey, [node, 'scripts/check-builder-journey.ts', ...journeyRendererArgs(), '--bundle', out, '--report', receipt('browser'), '--artifacts', path.join(temporary, 'browser')]);
    if (!travelled.ok) return travelled;
    const made = JSON.parse(fs.readFileSync(receipt('package'), 'utf8')) as { verification?: { ok?: boolean }; artifact?: { manifestSha256?: string } };
    const seen = JSON.parse(fs.readFileSync(receipt('browser'), 'utf8')) as { ok?: boolean; manifestSha256?: string }, sha = made.artifact?.manifestSha256;
    if (made.verification?.ok !== true || seen.ok !== true || !sha || seen.manifestSha256 !== sha) throw new Error('the browser journey does not prove the package that was made');
    return travelled;
  };
}

export async function main(argv: string[]): Promise<number> {
  const parser = new CliParser('check.ts', 'Run portable Builder repository checks.')
    .option('--quick', { action: 'store_true', help: 'run the portable core checks (the default)' })
    .option('--full', { action: 'store_true', help: 'run everything: every test, the enabled release package and its browser journey' })
    .option('--affected', { help: 'run only the tests the changes since the merge base with this ref affect (scripts/affected.ts)' })
    .option('--json', { action: 'store_true', help: 'with --affected, print the selection as JSON and run nothing' })
    .option('--projects', { action: 'append', help: 'project folder or root (repeatable)' })
    .option('--tests', { action: 'append', help: 'external test folder (repeatable)' })
    .option('--site', { help: 'site profile naming local project folders' })
    .option('--node', { help: 'path to the Node.js executable' })
    .option('--lower-lint-baseline', { action: 'store_true', help: 'lower scripts/eslint-baseline.json to a fresh ESLint run, and nothing else' });
  const args = parser.parse(argv);
  const text = (name: string): string | null => typeof args[name] === 'string' && args[name] ? args[name] : null, list = (name: string): string[] => (args[name] as string[] | null) ?? [];
  const full = Boolean(args['full']), affected = typeof args['affected'] === 'string' ? args['affected'] : null, lower = Boolean(args['lower_lint_baseline']), site = text('site') && path.resolve(String(text('site')));
  const usageError = (message: string): number => {
    process.stderr.write(`${parser.usage()}\ncheck.ts: error: ${message}\n`);
    return 2;
  };
  if ([args['quick'], full, affected !== null, lower].filter(Boolean).length > 1) return usageError('--quick, --full, --affected and --lower-lint-baseline run alone');
  if (args['json'] && affected === null) return usageError('--json needs --affected');
  const node = text('node') ?? which('node');
  if (!node) return usageError('Node.js was not found. Supply --node PATH.');

  const hadProjects = projectsRoots().length > 0, projects = list('projects'), tests = list('tests');
  return withProjects(projects.length ? projects : null, async () => {
    let external: ReturnType<typeof externalTestDirs>, selection: Selection | null = null;
    try {
      external = externalTestDirs({ projects: projects.length ? projects : undefined, tests, site });
      if (affected !== null) selection = await hooks.selectAffected(ROOT, affected, site ? liveProjectFolders(site) : undefined);
    } catch (error) { return usageError(error instanceof AffectedError ? `Cannot select the affected tests: ${error.message}` : errorText(error)); }
    if (args['json'] && selection) {
      print(JSON.stringify(selectionDocument(selection, jsTestFiles(ROOT)), null, 2));
      return 0;
    }
    if (lower) return (await lintCheck(node, LINT_BASELINE, external.dirs, true)).ok ? 0 : 1;
    if (selection) for (const line of selectionLines(selection)) print(line);

    const externalArgs = [...(projects.length || site ? external.projects.flatMap(folder => ['--projects', folder]) : []), ...tests.flatMap(folder => ['--tests', folder])];
    const beside = liveProjectFolders(site).flatMap(folder => ['--projects', folder]);
    const rows = await withTempDir('monolith-builder-package-', temporary => {
      const row = (label: string, command: string[], env?: NodeJS.ProcessEnv): Step => () => hooks.run(label, [node, ...command], env ? { env } : {});
      const selected = selection?.full === null ? selection.javascript.map(test => test.file) : null, testList = path.join(temporary, 'affected-tests.txt');
      if (selected) fs.writeFileSync(testList, selected.join('\n') + '\n', 'utf8');
      const kernel = selected ? selected.includes(STEP_KERNEL_TEST) : full || selection !== null;
      const testArgs = [...(kernel ? ['--require-step-kernel'] : []), ...(full || selection ? ['--full'] : []), ...(selected ? ['--files-from', testList] : []), ...externalArgs];
      const { BUILDER_PROJECTS: _named, ...unnamed } = process.env;
      return runBeside([
        row('Repository packaging and privacy', ['scripts/check_repository.ts']),
        row('Current dataset integrity', ['pipeline/check_dataset_native.ts', ...beside]),
        row('Dataset conformance', ['pipeline/check_dataset_conformance.ts', '--all', ...beside]),
        row('Strict TypeScript', ['scripts/typecheck.ts']),
        row('Node-side TypeScript', ['scripts/typecheck-node.ts']),
        row('Test fixture TypeScript', ['scripts/typecheck-tests.ts', ...externalArgs]),
        () => lintCheck(node, LINT_BASELINE, external.dirs),
        selected?.length === 0 ? () => {
          print('\n[JavaScript tests]\nnone affected\nPASS');
          return { label: 'JavaScript tests', ok: true };
        } : row('JavaScript tests', ['scripts/run_js_tests.ts', ...testArgs], !hadProjects && projects.length ? unnamed : undefined),
        row('Garden', ['scripts/garden.ts', 'check', ...(affected !== null ? ['--base', affected] : [])]),
        packageSteps(node, full, site, temporary),
        async () => ({ label: 'Source HTTP smoke', ok: await hooks.httpSmoke(node, site) }),
      ]);
    });
    if (selection) print(`\naffected: ${affectedCounts(selection).selected} of ${affectedCounts(selection).total} tests`);
    const failed = rows.filter(result => !result.ok).map(result => result.label);
    print(`\nBuilder checks: ${rows.length - failed.length}/${rows.length} passed${failed.length ? `. Failed: ${failed.join(', ')}` : ''}`);
    return failed.length ? 1 : 0;
  });
}

runCli(import.meta.url, main);
