import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { availableParallelism, cpus, tmpdir } from 'node:os';
import { delimiter, dirname, join, relative, resolve, sep } from 'node:path';
import { run } from 'node:test';
import type { TestEvent } from 'node:test/reporters';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = resolve(import.meta.dirname, '..');
const ALIAS = '@builder/';
const CORE_ALIAS = 'buildthrough/core/';
const ROOT_URL = pathToFileURL(ROOT + sep).href;
registerHooks({
  resolve(specifier, context, next) {
    if (specifier.startsWith(ALIAS)) return next(new URL(specifier.slice(ALIAS.length), ROOT_URL).href, context);
    if (specifier.startsWith(CORE_ALIAS)) {
      const sub = specifier.slice(CORE_ALIAS.length);
      if (!sub || sub.includes('\\') || sub.split('/').some(part => !part || part === '.' || part === '..')) throw new Error(`invalid core import: ${specifier}`);
      return next(new URL('core/' + sub, ROOT_URL).href, context);
    }
    if (specifier.startsWith('.') && specifier.endsWith('.js') && context.parentURL && context.parentURL.startsWith('file:') && !context.parentURL.startsWith(ROOT_URL)) {
      const candidateJs = fileURLToPath(new URL(specifier, context.parentURL.replace(/[?#].*$/, '')));
      if (!existsSync(candidateJs)) {
        const candidateTs = candidateJs.slice(0, -3) + '.ts';
        if (existsSync(candidateTs) && !lstatSync(candidateTs).isSymbolicLink()) return { url: pathToFileURL(candidateTs).href, shortCircuit: true };
      }
    }
    try { return next(specifier, context); }
    catch (error) {
      if (!/^(?:\.|\/|file:|node:)/.test(specifier) && context.parentURL && !context.parentURL.startsWith(ROOT_URL)) return next(specifier, { ...context, parentURL: ROOT_URL });
      throw error;
    }
  },
});

const TEST_DIRS = ['core', 'builder', 'scripts', 'tests/server', 'tests/pipeline'];
const TEST_SUFFIXES = ['.test.ts'];
const RELEASED_ENV = 'BUILDER_RELEASED_PROJECTS';
const PLUGINS_ENV = 'BUILDER_PLUGINS';
const STANDARD_COMPONENTS_ENV = 'BUILDER_STANDARD_COMPONENTS';
const PROJECT_DOCUMENT = 'project.json';
const FLAGS = ['--require-step-kernel', '--full'];
const FILE_LIMIT_SECONDS = 60;
const IDLE_FLOOR = 0.4;
const FULL_ONLY_REASON = 'full only';
const KERNEL = 'core/step-assembly-kernel.test.ts';
const LONGER: Record<string, { seconds: number; why: string }> = {
  'tests/server/joins_lean_history.test.ts': { seconds: 120, why: 'one case writes 80 revisions of a 45 MB graph, each synced to disk' },
  'tests/server/joins_install_preview_gate.test.ts': { seconds: 120, why: 'one case compiles and gates the enclosure after each of its writes' },
  'tests/server/studio_import_promotion_geometry.test.ts': { seconds: 120, why: 'every case runs a real fixture import and promotion end to end' },
  'tests/pipeline/builder_progress_switch.test.ts': { seconds: 120, why: 'three walks through the served Builder, each building guide progress first' },
};
const ALONE: Record<string, string> = {
  'tests/pipeline/builder_journey.test.ts': 'it holds a real browser to waits of a few seconds',
  'tests/pipeline/theme_parity.test.ts': 'it runs three Playwright theme walkthroughs in a real browser',
  'tests/server/joins_preflight.test.ts': 'it times a worker process against a budget in milliseconds',
};
const TIMES = join(ROOT, 'node_modules', '.cache', 'run_js_tests.json');
const OUTSIDE_INPUT = /: (?:needs the released project data of |no standard components catalogue: )/;

export interface ExternalOptions {
  projects?: readonly string[] | undefined;
  tests?: readonly string[] | undefined;
  site?: string | null | undefined
}

export function parseExternalArgs(argv: readonly string[]): { projects: string[]; tests: string[]; plugins: string[]; site: string | null; rest: string[] } {
  const projects: string[] = [];
  const tests: string[] = [];
  const plugins: string[] = [];
  const rest: string[] = [];
  let site: string | null = null;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i] as string;
    const take = (flag: string): string | null => arg === flag && i + 1 < argv.length ? argv[++i] as string : arg.startsWith(`${flag}=`) ? arg.slice(flag.length + 1) : null;
    const project = take('--projects');
    const testDir = project === null ? take('--tests') : null;
    const pluginDir = project === null && testDir === null ? take('--plugins') : null;
    const siteArg = project === null && testDir === null && pluginDir === null ? take('--site') : null;
    if (project !== null) projects.push(project);
    else if (testDir !== null) tests.push(testDir);
    else if (pluginDir !== null) plugins.push(pluginDir);
    else if (siteArg !== null) site = siteArg;
    else rest.push(arg);
  }
  return { projects, tests, plugins, site, rest };
}

const isDir = (folder: string): boolean => {
  try {
    return statSync(folder).isDirectory();
  } catch {
    return false;
  }
};
const uniqueResolved = (folders: Iterable<string>): string[] => [...new Set([...folders].map(f => resolve(f)))];
const expandProjectFolders = (roots: readonly string[]): string[] => uniqueResolved(roots.flatMap(root =>
  !isDir(root) ? [] : existsSync(join(root, PROJECT_DOCUMENT)) ? [root] : readdirSync(root).sort().map(n => join(root, n)).filter(c => existsSync(join(c, PROJECT_DOCUMENT)))));

function siteProjectFolders(file: string): string[] {
  const abs = resolve(file);
  if (!existsSync(abs) || !statSync(abs).isFile()) return [];
  const doc: unknown = JSON.parse(readFileSync(abs, 'utf8'));
  const listed = typeof doc === 'object' && doc !== null && !Array.isArray(doc) && Array.isArray((doc as Record<string, unknown>)['projects']) ? (doc as Record<string, unknown>)['projects'] as unknown[] : [];
  return listed.flatMap(e => typeof e === 'object' && e !== null && !Array.isArray(e) && typeof (e as Record<string, unknown>)['path'] === 'string'
    ? [resolve(dirname(abs), (e as Record<string, unknown>)['path'] as string)] : []).filter(f => existsSync(join(f, PROJECT_DOCUMENT)));
}

function sitePluginFolders(file: string): string[] {
  const abs = resolve(file);
  if (!existsSync(abs) || !statSync(abs).isFile()) return [];
  const doc: unknown = JSON.parse(readFileSync(abs, 'utf8'));
  const listed = typeof doc === 'object' && doc !== null && !Array.isArray(doc) && Array.isArray((doc as Record<string, unknown>)['plugins']) ? (doc as Record<string, unknown>)['plugins'] as unknown[] : [];
  return listed.flatMap(e => typeof e === 'string' && e.trim() ? [resolve(dirname(abs), e)] : []);
}

function siteStandardComponentsDir(file: string): string | null {
  const abs = resolve(file);
  if (!existsSync(abs) || !statSync(abs).isFile()) return null;
  const doc: unknown = JSON.parse(readFileSync(abs, 'utf8'));
  const raw = typeof doc === 'object' && doc !== null && !Array.isArray(doc) ? (doc as Record<string, unknown>)['standardComponents'] : null;
  return typeof raw === 'string' && raw.trim() ? resolve(dirname(abs), raw) : null;
}

export function externalTestDirs(options: ExternalOptions = {}): { projects: string[]; dirs: string[] } {
  const raw = options.projects?.length ? options.projects.map(e => resolve(e)) : options.site ? siteProjectFolders(options.site)
    : (process.env[RELEASED_ENV] ?? '').split(delimiter).filter(Boolean).map(e => resolve(ROOT, e));
  const projects = expandProjectFolders(raw);
  const dirs = projects.map(f => join(f, 'checks', 'tests')).filter(isDir);
  for (const folder of options.tests ?? []) {
    const abs = resolve(folder);
    if (!isDir(abs)) throw new Error('Not a test folder: ' + folder);
    dirs.push(abs);
  }
  return { projects, dirs: uniqueResolved(dirs) };
}

export const externalTestFiles = (dirs: readonly string[], suffixes: readonly string[] = TEST_SUFFIXES): string[] =>
  dirs.flatMap(dir => isDir(dir) ? readdirSync(dir).filter(x => suffixes.some(s => x.endsWith(s))).sort().map(n => join(dir, n)) : []);

const relativeName = (file: string): string => relative(ROOT, file).replace(/\\/g, '/');
const clocks = (): [idle: number, all: number] => cpus().reduce<[number, number]>(([idle, all], { times }) => [idle + times.idle, all + times.user + times.nice + times.sys + times.idle + times.irq], [0, 0]);
const idleSince = (before: [idle: number, all: number]): number => {
  const [idle, all] = clocks();
  return all > before[1] ? (idle - before[0]) / (all - before[1]) : 1;
};
async function idleCores(): Promise<number> {
  const b = clocks();
  await new Promise(r => setTimeout(r, 500));
  return Math.round(cpus().length * idleSince(b));
}

interface FileResult {
  tests: number;
  passed: number;
  failed: number;
  skipped: number;
  skips: string[];
  fullOnly: number;
  seconds: number | null;
  idle: number;
  processFailed: boolean
}
interface DirLimits { longer?: Record<string, { seconds: number; why: string }>; alone?: Record<string, string> }

const lastTimes = (): Record<string, number> => {
  try {
    const r: unknown = JSON.parse(readFileSync(TIMES, 'utf8'));
    return typeof r === 'object' && r !== null ? r as Record<string, number> : {};
  } catch {
    return {};
  }
};
function failureText(error: Error): string {
  const cause = (error as Error & { cause?: unknown }).cause;
  return (cause instanceof Error ? cause.stack ?? cause.message : cause === undefined ? error.stack ?? error.message : String(cause)).split('\n').map(l => '    ' + l).join('\n');
}

async function main(): Promise<void> {
  const parsed = parseExternalArgs(process.argv.slice(2)), argv = parsed.rest;
  const listAt = argv.indexOf('--files-from');
  const listFile = listAt >= 0 ? argv[listAt + 1] : undefined;
  const opt = (prefix: string): string | undefined => argv.filter(a => a.startsWith(prefix)).at(-1);
  const jobsArg = opt('--jobs=');
  const limitArg = opt('--file-limit=');
  const floorArg = opt('--idle-floor=');
  const fileLimit = limitArg === undefined ? FILE_LIMIT_SECONDS : Number(limitArg.slice('--file-limit='.length));
  const idleFloor = floorArg === undefined ? IDLE_FLOOR : Number(floorArg.slice('--idle-floor='.length));
  const cores = availableParallelism();
  const jobs = jobsArg === undefined ? Math.max(Math.min(4, cores), Math.min(cores, await idleCores())) : Number(jobsArg.slice('--jobs='.length));
  const flags = argv.filter((a, i) => a !== jobsArg && a !== limitArg && a !== floorArg && (listAt < 0 || (i !== listAt && i !== listAt + 1)));
  const requireKernel = flags.includes('--require-step-kernel');
  const full = flags.includes('--full');
  if (flags.some(a => !FLAGS.includes(a)) || (listAt >= 0 && !listFile) || !Number.isInteger(jobs) || jobs < 1 || !(fileLimit > 0) || !(idleFloor >= 0 && idleFloor <= 1)) {
    console.error('Usage: node scripts/run_js_tests.ts [--require-step-kernel] [--full] [--jobs=N] [--files-from LIST] [--file-limit=SECONDS] [--idle-floor=SHARE] [--projects DIR]... [--tests DIR]... [--site PROFILE]');
    process.exit(2);
  }
  let external: { projects: string[]; dirs: string[] };
  try {
    external = externalTestDirs(parsed);
  } catch (e) {
    console.error(e instanceof Error ? e.message : String(e));
    process.exit(2);
  }
  if (parsed.projects.length || parsed.site) process.env[RELEASED_ENV] = external.projects.join(delimiter);
  const resolvedPlugins = parsed.plugins.length ? parsed.plugins.map(e => resolve(e)) : parsed.site ? sitePluginFolders(parsed.site) : [];
  if (resolvedPlugins.length && (parsed.plugins.length || !process.env[PLUGINS_ENV])) process.env[PLUGINS_ENV] = uniqueResolved(resolvedPlugins).join(delimiter);
  const siteStandard = parsed.site ? siteStandardComponentsDir(parsed.site) : null;
  if (siteStandard && !process.env[STANDARD_COMPONENTS_ENV]) process.env[STANDARD_COMPONENTS_ENV] = siteStandard;

  const longer: Record<string, { seconds: number; why: string }> = { ...LONGER };
  const aloneMap: Record<string, string> = { ...ALONE };
  for (const dir of external.dirs) {
    const cfgPath = join(dir, 'runner.json');
    if (!existsSync(cfgPath)) continue;
    const cfg = JSON.parse(readFileSync(cfgPath, 'utf8')) as DirLimits;
    for (const [n, e] of Object.entries(cfg.longer ?? {})) longer[relativeName(join(dir, n))] = e;
    for (const [n, why] of Object.entries(cfg.alone ?? {})) aloneMap[relativeName(join(dir, n))] = why;
  }

  let files = externalTestFiles([...TEST_DIRS.map(d => join(ROOT, d)), ...external.dirs], TEST_SUFFIXES);
  if (listFile !== undefined) {
    const listed = readFileSync(listFile, 'utf8').split(/\r?\n/).map(l => l.trim()).filter(Boolean);
    const found = new Set(files.map(relativeName));
    const unknown = listed.filter(n => !found.has(n));
    if (unknown.length || !listed.length) {
      console.error(unknown.length ? 'Not a test file this runner finds: ' + unknown.join(', ') : 'The list names no test file: ' + listFile);
      process.exit(2);
    }
    files = files.filter(f => listed.includes(relativeName(f)));
  }
  if (requireKernel && !files.some(f => relativeName(f) === KERNEL)) {
    console.error('FAILED core/step-assembly-kernel.test (required test missing)');
    process.exit(1);
  }

  if (existsSync(join(ROOT, 'tsconfig.json'))) {
    let report: import('../server/browser_build.ts').BuildReport;
    try { report = (await import('../server/browser_build.ts')).refresh(ROOT); }
    catch (e) {
      console.error('FAILED browser build: ' + (e instanceof Error ? e.message : String(e)));
      process.exit(1);
    }
    const broken = Object.entries(report.failed);
    for (const [src, diag] of broken) console.error('FAILED browser build: ' + src + ' does not compile\n' + diag);
    if (broken.length) {
      console.error('JS tests not run: ' + broken.length + ' browser module(s) do not compile');
      process.exit(1);
    }
    console.log('Browser build: ' + report.sources + ' modules, ' + report.emitted + ' compiled, ' + report.written.length + ' files written');
  }

  const results = new Map<string, FileResult>(files.map(f => [relativeName(f), { tests: 0, passed: 0, failed: 0, skipped: 0, skips: [], fullOnly: 0, seconds: null, idle: 1, processFailed: false }]));
  const times = lastTimes();
  const seconds = (f: string): number => {
    const k = times[relativeName(f)];
    return typeof k === 'number' ? k : Infinity;
  };
  const alone = jobs === 1 ? [] : files.filter(f => Object.hasOwn(aloneMap, relativeName(f)));
  const ordered = jobs === 1 ? files : [...files.filter(f => !alone.includes(f)).map((file, index) => ({ file, index })).sort((a, b) => (seconds(b.file) - seconds(a.file)) || a.index - b.index).map(e => e.file), ...alone];
  const testName = (n: string): string => /[\\/]/.test(n) && n.endsWith('.test.ts') ? relativeName(n) : n;

  delete process.env['NODE_TEST_CONTEXT'];
  const runMarks = mkdtempSync(join(tmpdir(), 'builder-test-revisions-'));
  const runShared = mkdtempSync(join(tmpdir(), 'builder-test-shared-'));
  process.env['MONOLITH_STUDIO_REVISION_DIR'] = runMarks;
  process.env['STUDIO_TEST_SHARED_DIR'] = runShared;
  process.once('exit', () => {
    for (const f of [runMarks, runShared]) try {
      rmSync(f, { recursive: true, force: true });
    } catch {}
  });

  const blocks = ordered.map(f => ({ rel: relativeName(f), waiting: [] as Array<[NodeJS.WriteStream, string]>, ended: false }));
  let printing = 0, headed = -1;
  function print(index: number, stream: NodeJS.WriteStream, text: string): void {
    blocks[index]?.waiting.push([stream, text]);
    for (let blk = blocks[printing]; blk !== undefined; blk = blocks[++printing]) {
      if (headed < printing) {
        headed = printing;
        console.log('\n# ' + blk.rel);
      }
      for (const [to, written] of blk.waiting.splice(0)) to.write(written);
      if (!blk.ended) break;
    }
  }

  function report(event: TestEvent, index: number, result: FileResult): void {
    if (event.type === 'test:stdout') print(index, process.stdout, event.data.message);
    else if (event.type === 'test:stderr') print(index, process.stderr, event.data.message);
    else if (event.type === 'test:diagnostic' && event.data.file) print(index, process.stdout, '  ' + event.data.message + '\n');
    else if (event.type === 'test:summary' && event.data.file === undefined && !event.data.success) result.processFailed = true;
    else if ((event.type === 'test:pass' || event.type === 'test:fail') && event.data.details.type !== 'suite') {
      result.tests++;
      if (event.type === 'test:fail') {
        result.failed++;
        print(index, process.stderr, '  not ok ' + testName(event.data.name) + '\n' + failureText(event.data.details.error) + '\n');
      }
      else if (event.data.skip !== undefined && event.data.skip !== false) {
        const reason = typeof event.data.skip === 'string' ? event.data.skip : 'skipped';
        result.skipped++;
        result.skips.push(event.data.name + ': ' + reason);
        if (reason.startsWith(FULL_ONLY_REASON)) result.fullOnly++;
        print(index, process.stdout, '  skip ' + event.data.name + ': ' + reason + '\n');
      } else result.passed++;
    }
  }

  const began = performance.now();
  const testArgv = [...(requireKernel ? ['--require-step-kernel'] : []), ...(full ? ['--full'] : [])];
  const execArgv = ['--import', pathToFileURL(import.meta.filename).href];
  const limitOf = (rel: string): number => longer[rel]?.seconds ?? fileLimit;
  const beside = ordered.length - alone.length;
  process.setMaxListeners(process.getMaxListeners() + jobs);
  let next = 0;
  async function runFiles(until: number): Promise<void> {
    for (let i = next++; i < until; i = next++) {
      const file = ordered[i] as string;
      const blk = blocks[i] as typeof blocks[number];
      const result = results.get(blk.rel) as FileResult;
      if (i >= beside) print(i, process.stdout, '  runs alone: ' + (aloneMap[blk.rel] ?? '') + '\n');
      const started = performance.now();
      const clocksBefore = clocks();
      const timeout = Math.max(limitOf(blk.rel) * 3, 180) * 1000;
      for await (const event of run({ files: [file], cwd: ROOT, concurrency: 1, isolation: 'process', execArgv, argv: testArgv, timeout }) as AsyncIterable<TestEvent>) report(event, i, result);
      result.seconds = Math.round((performance.now() - started) / 100) / 10;
      result.idle = idleSince(clocksBefore);
      blk.ended = true;
      print(i, process.stdout, '');
    }
  }
  await Promise.all(Array.from({ length: Math.min(jobs, beside) }, () => runFiles(beside)));
  next = beside;
  await runFiles(ordered.length);

  const failedFiles = new Set<string>(), partialSkips: string[] = [];
  let skipped = 0;
  let tests = 0;
  let testsPassed = 0;
  let testsFailed = 0;
  let testsSkipped = 0;
  let fullOnly = 0;
  for (const [rel, r] of results) {
    tests += r.tests;
    testsPassed += r.passed;
    testsFailed += r.failed;
    testsSkipped += r.skipped;
    fullOnly += r.fullOnly;
    const kernelUnproven = requireKernel && rel === KERNEL && (r.passed === 0 || r.skips.some(s => !OUTSIDE_INPUT.test(s)));
    if (r.failed > 0 || r.tests === 0 || r.processFailed || kernelUnproven) {
      failedFiles.add(rel);
      console.error('FAILED ' + rel + ' (' + (r.failed > 0 ? r.failed + ' failed' : r.tests === 0 ? 'no test result' : r.processFailed ? 'its run failed' : 'skipped, the kernel is required') + ')');
    } else if (r.passed === 0) {
      skipped++;
      console.log('SKIPPED ' + rel);
      for (const s of r.skips) console.log('  ' + s);
    }
    else if (r.skipped > 0) for (const s of r.skips) partialSkips.push(rel + ' > ' + s);
  }
  if (partialSkips.length) {
    console.log('Skipped tests in passing files:');
    for (const s of partialSkips) console.log('  ' + s);
  }

  const timed = [...results].flatMap(([rel, r]) => r.seconds === null ? [] : [{ rel, seconds: r.seconds, idle: r.idle }]).sort((a, b) => b.seconds - a.seconds);
  const percent = (share: number): string => Math.round(share * 100) + '%';
  if (timed.length > 1) {
    console.log('\n' + files.length + ' files, ' + Math.min(jobs, files.length) + ' at a time' + (alone.length ? ', then ' + alone.length + ' alone' : '') + ': ' + Math.round((performance.now() - began) / 1000) + ' s. Slowest (s, processors idle while it ran):');
    for (const { rel, seconds: took, idle } of timed.slice(0, 10)) console.log('  ' + took.toFixed(1).padStart(7) + '  ' + percent(idle).padStart(4) + '  ' + rel);
  }
  for (const { rel, seconds: took, idle } of timed.filter(e => e.seconds > limitOf(e.rel))) {
    const was = typeof times[rel] === 'number' ? ', ' + times[rel] + ' s in the run before' : '';
    const own = longer[rel];
    const limit = own ? 'its own ' + own.seconds + ' s limit (' + own.why + ')' : 'the ' + fileLimit + ' s limit for a test file';
    if (idle >= idleFloor) {
      failedFiles.add(rel);
      console.error('FAILED ' + rel + ' (took ' + took + ' s, over ' + limit + ', with ' + percent(idle) + ' of the processors idle' + was + ')');
    }
    else console.log('OVER THE LIMIT, not judged: ' + rel + ' took ' + took + ' s, over ' + limit + ', with ' + percent(idle) + ' of the processors idle, under the ' + percent(idleFloor) + ' a judged time needs' + was);
  }
  if (existsSync(dirname(dirname(TIMES)))) {
    try {
      mkdirSync(dirname(TIMES), { recursive: true });
      const tmp = TIMES + '.' + process.pid;
      writeFileSync(tmp, JSON.stringify({ ...lastTimes(), ...Object.fromEntries(timed.map(e => [e.rel, e.seconds])) }, null, 1) + '\n');
      renameSync(tmp, TIMES);
    } catch {}
  }

  console.log('\nJS tests: ' + files.length + ' files, ' + tests + ' tests: ' + testsPassed + ' passed, ' + testsFailed + ' failed, ' + testsSkipped + ' skipped');
  if (failedFiles.size) {
    console.error('JS tests failed: ' + failedFiles.size + ' of ' + files.length);
    process.exit(1);
  }
  if (fullOnly) console.log('FULL ONLY, not run: ' + fullOnly + ' case(s) left to node scripts/run_js_tests.ts --full');
  console.log('JS tests passed: ' + (files.length - skipped) + ' files' + (skipped ? ', skipped: ' + skipped : '') + (fullOnly ? ', full-only cases not run: ' + fullOnly : ''));
}

if (import.meta.filename === resolve(process.argv[1] ?? '')) await main();
