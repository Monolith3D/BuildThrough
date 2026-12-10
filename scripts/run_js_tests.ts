import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { availableParallelism, cpus, tmpdir } from 'node:os';
import { delimiter, dirname, join, relative, resolve, sep } from 'node:path';
import { run } from 'node:test';
import type { TestEvent } from 'node:test/reporters';
import { pathToFileURL } from 'node:url';

const ROOT = resolve(import.meta.dirname, '..');
const ALIAS = '@builder/';
const ROOT_URL = pathToFileURL(ROOT + sep).href;
registerHooks({
  resolve(specifier, context, next) {
    if (specifier.startsWith(ALIAS)) return next(new URL(specifier.slice(ALIAS.length), ROOT_URL).href, context);
    try {
      return next(specifier, context);
    } catch (error) {
      if (!/^(?:\.|\/|file:|node:)/.test(specifier) && context.parentURL && !context.parentURL.startsWith(ROOT_URL)) {
        return next(specifier, { ...context, parentURL: ROOT_URL });
      }
      throw error;
    }
  },
});

const TEST_DIRS = ['core', 'builder', 'scripts', 'tests/server', 'tests/pipeline'];
const TEST_SUFFIXES = ['.test.ts'];
const RELEASED_ENV = 'BUILDER_RELEASED_PROJECTS';
const PROJECT_DOCUMENT = 'project.json';
const FLAGS = ['--require-step-kernel', '--full'];
const FILE_LIMIT_SECONDS = 60;
const LONGER: Record<string, { seconds: number; why: string }> = {
  'tests/server/joins_lean_history.test.ts': { seconds: 120, why: 'one case writes 80 revisions of a 45 MB graph, each synced to disk' },
  'tests/server/joins_install_preview_gate.test.ts': { seconds: 120, why: 'one case compiles and gates the enclosure after each of its writes' },
  'tests/server/studio_import_promotion_geometry.test.ts': { seconds: 120, why: 'every case runs a real fixture import and promotion end to end' },
};
const IDLE_FLOOR = 0.4;
const FULL_ONLY_REASON = 'full only';
const KERNEL = 'core/step-assembly-kernel.test.ts';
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
  site?: string | null | undefined;
}

export function parseExternalArgs(argv: readonly string[]): { projects: string[]; tests: string[]; site: string | null; rest: string[] } {
  const projects: string[] = [];
  const tests: string[] = [];
  let site: string | null = null;
  const rest: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i] as string;
    if (arg === '--projects' && i + 1 < argv.length) projects.push(argv[++i] as string);
    else if (arg.startsWith('--projects=')) projects.push(arg.slice('--projects='.length));
    else if (arg === '--tests' && i + 1 < argv.length) tests.push(argv[++i] as string);
    else if (arg.startsWith('--tests=')) tests.push(arg.slice('--tests='.length));
    else if (arg === '--site' && i + 1 < argv.length) site = argv[++i] as string;
    else if (arg.startsWith('--site=')) site = arg.slice('--site='.length);
    else rest.push(arg);
  }
  return { projects, tests, site, rest };
}

function isDir(folder: string): boolean {
  try {
    return statSync(folder).isDirectory();
  } catch {
    return false;
  }
}

function expandProjectFolders(roots: readonly string[]): string[] {
  const found: string[] = [];
  const seen = new Set<string>();
  const add = (folder: string): void => {
    const abs = resolve(folder);
    if (!seen.has(abs)) {
      seen.add(abs);
      found.push(abs);
    }
  };
  for (const root of roots) {
    if (!isDir(root)) continue;
    if (existsSync(join(root, PROJECT_DOCUMENT))) {
      add(root);
    } else {
      for (const name of readdirSync(root).sort()) {
        const child = join(root, name);
        if (existsSync(join(child, PROJECT_DOCUMENT))) add(child);
      }
    }
  }
  return found;
}

function siteProjectFolders(file: string): string[] {
  const abs = resolve(file);
  if (!existsSync(abs) || !statSync(abs).isFile()) return [];
  const document: unknown = JSON.parse(readFileSync(abs, 'utf8'));
  const listed = typeof document === 'object' && document !== null && !Array.isArray(document) && Array.isArray((document as Record<string, unknown>)['projects'])
    ? (document as Record<string, unknown>)['projects'] as unknown[] : [];
  return listed.flatMap(entry => typeof entry === 'object' && entry !== null && !Array.isArray(entry) && typeof (entry as Record<string, unknown>)['path'] === 'string'
    ? [resolve(dirname(abs), (entry as Record<string, unknown>)['path'] as string)] : [])
    .filter(folder => existsSync(join(folder, PROJECT_DOCUMENT)));
}

export function externalTestDirs(options: ExternalOptions = {}): { projects: string[]; dirs: string[] } {
  const rawProjects = options.projects?.length
    ? options.projects.map(entry => resolve(entry))
    : options.site
      ? siteProjectFolders(options.site)
      : (process.env[RELEASED_ENV] ?? '').split(delimiter).filter(Boolean).map(entry => resolve(ROOT, entry));
  const projects = expandProjectFolders(rawProjects);
  const dirs: string[] = [];
  const seen = new Set<string>();
  const addDir = (folder: string): void => {
    const abs = resolve(folder);
    if (!seen.has(abs)) {
      seen.add(abs);
      dirs.push(abs);
    }
  };
  for (const folder of projects) {
    const testsDir = join(folder, 'checks', 'tests');
    if (isDir(testsDir)) addDir(testsDir);
  }
  for (const folder of options.tests ?? []) {
    const abs = resolve(folder);
    if (!isDir(abs)) throw new Error('Not a test folder: ' + folder);
    addDir(abs);
  }
  return { projects, dirs };
}

export function externalTestFiles(dirs: readonly string[], suffixes: readonly string[] = TEST_SUFFIXES): string[] {
  const files: string[] = [];
  for (const dir of dirs) {
    if (!isDir(dir)) continue;
    for (const name of readdirSync(dir).filter(x => suffixes.some(suffix => x.endsWith(suffix))).sort()) {
      files.push(join(dir, name));
    }
  }
  return files;
}

const relativeName = (file: string): string => relative(ROOT, file).replace(/\\/g, '/');

function clocks(): [idle: number, all: number] {
  return cpus().reduce<[number, number]>(([idle, all], { times }) => [idle + times.idle, all + times.user + times.nice + times.sys + times.idle + times.irq], [0, 0]);
}
function idleSince(before: [idle: number, all: number]): number {
  const [idle, all] = clocks();
  return all > before[1] ? (idle - before[0]) / (all - before[1]) : 1;
}
async function idleCores(): Promise<number> {
  const before = clocks();
  await new Promise(resolve => setTimeout(resolve, 500));
  return Math.round(cpus().length * idleSince(before));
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
  processFailed: boolean;
}

interface DirLimits {
  longer?: Record<string, { seconds: number; why: string }>;
  alone?: Record<string, string>;
}

function lastTimes(): Record<string, number> {
  try {
    const read: unknown = JSON.parse(readFileSync(TIMES, 'utf8'));
    return typeof read === 'object' && read !== null ? read as Record<string, number> : {};
  } catch {
    return {};
  }
}

function failureText(error: Error): string {
  const cause = (error as Error & { cause?: unknown }).cause;
  const inner = cause instanceof Error ? cause.stack ?? cause.message : cause === undefined ? error.stack ?? error.message : String(cause);
  return inner.split('\n').map(line => '    ' + line).join('\n');
}

async function main(): Promise<void> {
  const parsed = parseExternalArgs(process.argv.slice(2));
  const argv = parsed.rest;
  const listAt = argv.indexOf('--files-from');
  const listFile = listAt >= 0 ? argv[listAt + 1] : undefined;
  const jobsArg = argv.filter(arg => arg.startsWith('--jobs=')).at(-1);
  const limitArg = argv.filter(arg => arg.startsWith('--file-limit=')).at(-1);
  const floorArg = argv.filter(arg => arg.startsWith('--idle-floor=')).at(-1);
  const fileLimit = limitArg === undefined ? FILE_LIMIT_SECONDS : Number(limitArg.slice('--file-limit='.length));
  const idleFloor = floorArg === undefined ? IDLE_FLOOR : Number(floorArg.slice('--idle-floor='.length));
  const cores = availableParallelism();
  const jobs = jobsArg === undefined ? Math.max(Math.min(4, cores), Math.min(cores, await idleCores())) : Number(jobsArg.slice('--jobs='.length));
  const flags = argv.filter((arg, index) => arg !== jobsArg && arg !== limitArg && arg !== floorArg && (listAt < 0 || (index !== listAt && index !== listAt + 1)));
  const requireKernel = flags.includes('--require-step-kernel');
  const full = flags.includes('--full');
  if (flags.some(arg => !FLAGS.includes(arg)) || (listAt >= 0 && !listFile) || !Number.isInteger(jobs) || jobs < 1
    || !(fileLimit > 0) || !(idleFloor >= 0 && idleFloor <= 1)) {
    console.error('Usage: node scripts/run_js_tests.ts [--require-step-kernel] [--full] [--jobs=N] [--files-from LIST] [--file-limit=SECONDS] [--idle-floor=SHARE] [--projects DIR]... [--tests DIR]... [--site PROFILE]');
    process.exit(2);
  }

  let external: { projects: string[]; dirs: string[] };
  try {
    external = externalTestDirs(parsed);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(2);
  }
  if (parsed.projects.length || parsed.site) {
    process.env[RELEASED_ENV] = external.projects.join(delimiter);
  }

  const longer: Record<string, { seconds: number; why: string }> = { ...LONGER };
  const aloneMap: Record<string, string> = { ...ALONE };
  for (const dir of external.dirs) {
    const configPath = join(dir, 'runner.json');
    if (!existsSync(configPath)) continue;
    const config = JSON.parse(readFileSync(configPath, 'utf8')) as DirLimits;
    for (const [name, entry] of Object.entries(config.longer ?? {})) longer[relativeName(join(dir, name))] = entry;
    for (const [name, why] of Object.entries(config.alone ?? {})) aloneMap[relativeName(join(dir, name))] = why;
  }

  function testFiles(): string[] {
    const files: string[] = [];
    for (const dir of TEST_DIRS) {
      const abs = join(ROOT, dir);
      if (!existsSync(abs)) continue;
      for (const name of readdirSync(abs).filter(x => TEST_SUFFIXES.some(suffix => x.endsWith(suffix))).sort()) {
        files.push(join(abs, name));
      }
    }
    files.push(...externalTestFiles(external.dirs, TEST_SUFFIXES));
    if (listFile === undefined) return files;
    const listed = readFileSync(listFile, 'utf8').split(/\r?\n/).map(line => line.trim()).filter(Boolean);
    const found = files.map(relativeName);
    const unknown = listed.filter(name => !found.includes(name));
    if (unknown.length || !listed.length) {
      console.error(unknown.length ? 'Not a test file this runner finds: ' + unknown.join(', ') : 'The list names no test file: ' + listFile);
      process.exit(2);
    }
    return files.filter(file => listed.includes(relativeName(file)));
  }

  const files = testFiles();
  if (requireKernel && !files.some(file => relativeName(file) === KERNEL)) {
    console.error('FAILED core/step-assembly-kernel.test (required test missing)');
    process.exit(1);
  }

  if (existsSync(join(ROOT, 'tsconfig.json'))) {
    const browserBuild = await import('../server/browser_build.ts');
    let report: import('../server/browser_build.ts').BuildReport;
    try {
      report = browserBuild.refresh(ROOT);
    } catch (error) {
      console.error('FAILED browser build: ' + (error instanceof Error ? error.message : String(error)));
      process.exit(1);
    }
    const broken = Object.entries(report.failed);
    for (const [source, diagnostics] of broken) console.error('FAILED browser build: ' + source + ' does not compile\n' + diagnostics);
    if (broken.length) {
      console.error('JS tests not run: ' + broken.length + ' browser module(s) do not compile');
      process.exit(1);
    }
    console.log('Browser build: ' + report.sources + ' modules, ' + report.emitted + ' compiled, ' + report.written.length + ' files written');
  }

  const results = new Map<string, FileResult>(files.map(file => [relativeName(file), { tests: 0, passed: 0, failed: 0, skipped: 0, skips: [], fullOnly: 0, seconds: null, idle: 1, processFailed: false }]));
  const times = lastTimes();
  const seconds = (file: string): number => { const known = times[relativeName(file)]; return typeof known === 'number' ? known : Infinity; };
  const alone = jobs === 1 ? [] : files.filter(file => Object.hasOwn(aloneMap, relativeName(file)));
  const ordered = jobs === 1 ? files : [...files.filter(file => !alone.includes(file)).map((file, index) => ({ file, index }))
    .sort((a, b) => (seconds(b.file) - seconds(a.file)) || a.index - b.index).map(entry => entry.file), ...alone];
  const testName = (name: string): string => /[\\/]/.test(name) && name.endsWith('.test.ts') ? relativeName(name) : name;

  delete process.env['NODE_TEST_CONTEXT'];
  const runMarks = mkdtempSync(join(tmpdir(), 'builder-test-revisions-'));
  process.env['MONOLITH_STUDIO_REVISION_DIR'] = runMarks;
  const runShared = mkdtempSync(join(tmpdir(), 'builder-test-shared-'));
  process.env['STUDIO_TEST_SHARED_DIR'] = runShared;
  process.once('exit', () => { for (const folder of [runMarks, runShared]) try { rmSync(folder, { recursive: true, force: true }); } catch { } });
  const blocks = ordered.map(file => ({ rel: relativeName(file), waiting: [] as Array<[stream: NodeJS.WriteStream, text: string]>, ended: false }));
  let printing = 0;
  let headed = -1;
  function print(index: number, stream: NodeJS.WriteStream, text: string): void {
    blocks[index]?.waiting.push([stream, text]);
    for (let block = blocks[printing]; block !== undefined; block = blocks[++printing]) {
      if (headed < printing) {
        headed = printing;
        console.log('\n# ' + block.rel);
      }
      for (const [to, written] of block.waiting.splice(0)) to.write(written);
      if (!block.ended) break;
    }
  }

  function report(event: TestEvent, index: number, result: FileResult): void {
    switch (event.type) {
      case 'test:stdout':
        print(index, process.stdout, event.data.message);
        break;
      case 'test:stderr':
        print(index, process.stderr, event.data.message);
        break;
      case 'test:diagnostic':
        if (event.data.file) print(index, process.stdout, '  ' + event.data.message + '\n');
        break;
      case 'test:pass': {
        if (event.data.details.type === 'suite') break;
        result.tests++;
        if (event.data.skip !== undefined && event.data.skip !== false) {
          const reason = typeof event.data.skip === 'string' ? event.data.skip : 'skipped';
          result.skipped++;
          result.skips.push(event.data.name + ': ' + reason);
          if (reason.startsWith(FULL_ONLY_REASON)) result.fullOnly++;
          print(index, process.stdout, '  skip ' + event.data.name + ': ' + reason + '\n');
        } else {
          result.passed++;
        }
        break;
      }
      case 'test:fail':
        if (event.data.details.type === 'suite') break;
        result.tests++;
        result.failed++;
        print(index, process.stderr, '  not ok ' + testName(event.data.name) + '\n' + failureText(event.data.details.error) + '\n');
        break;
      case 'test:summary':
        if (event.data.file === undefined && !event.data.success) result.processFailed = true;
        break;
      default:
        break;
    }
  }

  const began = performance.now();
  process.setMaxListeners(process.getMaxListeners() + jobs);
  const testArgv = [...(requireKernel ? ['--require-step-kernel'] : []), ...(full ? ['--full'] : [])];
  const execArgv = ['--import', pathToFileURL(import.meta.filename).href];
  const limitOf = (rel: string): number => longer[rel]?.seconds ?? fileLimit;
  const beside = ordered.length - alone.length;
  let next = 0;
  async function runFiles(until: number): Promise<void> {
    for (let index = next++; index < until; index = next++) {
      const file = ordered[index] as string;
      const block = blocks[index] as typeof blocks[number];
      const result = results.get(block.rel) as FileResult;
      if (index >= beside) print(index, process.stdout, '  runs alone: ' + (aloneMap[block.rel] ?? '') + '\n');
      const started = performance.now(), clocksBefore = clocks();
      const timeout = Math.max(limitOf(block.rel) * 3, 180) * 1000;
      for await (const event of run({ files: [file], cwd: ROOT, concurrency: 1, isolation: 'process', execArgv, argv: testArgv, timeout }) as AsyncIterable<TestEvent>) report(event, index, result);
      result.seconds = Math.round((performance.now() - started) / 100) / 10;
      result.idle = idleSince(clocksBefore);
      block.ended = true;
      print(index, process.stdout, '');
    }
  }
  await Promise.all(Array.from({ length: Math.min(jobs, beside) }, () => runFiles(beside)));
  next = beside;
  await runFiles(ordered.length);

  const failedFiles = new Set<string>();
  let skipped = 0;
  let tests = 0;
  let testsPassed = 0;
  let testsFailed = 0;
  let testsSkipped = 0;
  let fullOnly = 0;
  const partialSkips: string[] = [];
  for (const [rel, result] of results) {
    tests += result.tests;
    testsPassed += result.passed;
    testsFailed += result.failed;
    testsSkipped += result.skipped;
    fullOnly += result.fullOnly;
    const kernelUnproven = requireKernel && rel === KERNEL && (result.passed === 0 || result.skips.some(skip => !OUTSIDE_INPUT.test(skip)));
    if (result.failed > 0 || result.tests === 0 || result.processFailed || kernelUnproven) {
      failedFiles.add(rel);
      const why = result.failed > 0 ? result.failed + ' failed' : result.tests === 0 ? 'no test result' : result.processFailed ? 'its run failed' : 'skipped, the kernel is required';
      console.error('FAILED ' + rel + ' (' + why + ')');
    } else if (result.passed === 0) {
      skipped++;
      console.log('SKIPPED ' + rel);
      for (const skip of result.skips) console.log('  ' + skip);
    } else if (result.skipped > 0) {
      for (const skip of result.skips) partialSkips.push(rel + ' > ' + skip);
    }
  }
  if (partialSkips.length) {
    console.log('Skipped tests in passing files:');
    for (const skip of partialSkips) console.log('  ' + skip);
  }

  const timed = [...results].flatMap(([rel, result]) => result.seconds === null ? [] : [{ rel, seconds: result.seconds, idle: result.idle }]).sort((a, b) => b.seconds - a.seconds);
  const percent = (share: number): string => Math.round(share * 100) + '%';
  if (timed.length > 1) {
    console.log('\n' + files.length + ' files, ' + Math.min(jobs, files.length) + ' at a time' + (alone.length ? ', then ' + alone.length + ' alone' : '') + ': ' + Math.round((performance.now() - began) / 1000) + ' s. Slowest (s, processors idle while it ran):');
    for (const { rel, seconds: took, idle } of timed.slice(0, 10)) console.log('  ' + took.toFixed(1).padStart(7) + '  ' + percent(idle).padStart(4) + '  ' + rel);
  }
  const over = timed.filter(entry => entry.seconds > limitOf(entry.rel));
  for (const { rel, seconds: took, idle } of over) {
    const was = typeof times[rel] === 'number' ? ', ' + times[rel] + ' s in the run before' : '';
    const own = longer[rel], limit = own ? 'its own ' + own.seconds + ' s limit (' + own.why + ')' : 'the ' + fileLimit + ' s limit for a test file';
    if (idle >= idleFloor) {
      failedFiles.add(rel);
      console.error('FAILED ' + rel + ' (took ' + took + ' s, over ' + limit + ', with ' + percent(idle) + ' of the processors idle' + was + ')');
    } else {
      console.log('OVER THE LIMIT, not judged: ' + rel + ' took ' + took + ' s, over ' + limit + ', with ' + percent(idle) + ' of the processors idle, under the ' + percent(idleFloor) + ' a judged time needs' + was);
    }
  }
  if (existsSync(dirname(dirname(TIMES)))) {
    try {
      mkdirSync(dirname(TIMES), { recursive: true });
      const temporary = TIMES + '.' + process.pid;
      writeFileSync(temporary, JSON.stringify({ ...lastTimes(), ...Object.fromEntries(timed.map(entry => [entry.rel, entry.seconds])) }, null, 1) + '\n');
      renameSync(temporary, TIMES);
    } catch { }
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
