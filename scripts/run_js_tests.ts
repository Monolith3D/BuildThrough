import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { availableParallelism, cpus, tmpdir } from 'node:os';
import { delimiter, dirname, join, relative, resolve } from 'node:path';
import { run } from 'node:test';
import type { TestEvent } from 'node:test/reporters';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import '../server/module_names.ts';

const ROOT = resolve(import.meta.dirname, '..');
const TEST_DIRS = ['core', 'builder', 'scripts', 'tests/server', 'tests/pipeline'];
const TEST_SUFFIXES = ['.test.ts'];
const USAGE = 'Usage: node scripts/run_js_tests.ts [--require-step-kernel] [--full] [--jobs=N] [--files-from LIST] [--file-limit=SECONDS] [--idle-floor=SHARE] [--projects DIR]... [--tests DIR]... [--site PROFILE] [TEST FILE]...';
const RELEASED_ENV = 'BUILDER_RELEASED_PROJECTS', PLUGINS_ENV = 'BUILDER_PLUGINS', STANDARD_COMPONENTS_ENV = 'BUILDER_STANDARD_COMPONENTS';
const KERNEL = 'core/step-assembly-kernel.test.ts';
const OUTSIDE_INPUT = /: (?:needs the released project data of |no standard components catalogue: )/;
const TIMES = join(ROOT, 'node_modules', '.cache', 'run_js_tests.json');
interface Limits { longer?: Record<string, { seconds: number; why: string }>; alone?: Record<string, string> }
const LONGER: NonNullable<Limits['longer']> = {
  'tests/server/joins_lean_history.test.ts': { seconds: 120, why: 'one case writes 80 revisions of a 45 MB graph, each synced to disk' },
  'tests/server/studio_import_promotion_geometry.test.ts': { seconds: 120, why: 'every case runs a real fixture import and promotion end to end' },
  'tests/pipeline/builder_progress_switch.test.ts': { seconds: 120, why: 'three walks through the served Builder, each building guide progress first' },
};
const ALONE: NonNullable<Limits['alone']> = {
  'tests/pipeline/builder_journey.test.ts': 'it holds a real browser to waits of a few seconds',
  'tests/pipeline/theme_parity.test.ts': 'it runs three Playwright theme walkthroughs in a real browser',
  'tests/server/joins_preflight.test.ts': 'it times a worker process against a budget in milliseconds',
};

export const EXTERNAL_OPTIONS = {
  projects: { type: 'string', multiple: true }, tests: { type: 'string', multiple: true }, plugins: { type: 'string', multiple: true }, site: { type: 'string' },
} as const;
export interface ExternalOptions { projects?: readonly string[] | undefined; tests?: readonly string[] | undefined; site?: string | null | undefined }

const isDir = (folder: string): boolean => statSync(folder, { throwIfNoEntry: false })?.isDirectory() ?? false;
const isProject = (folder: string): boolean => existsSync(join(folder, 'project.json'));
const uniqueResolved = (folders: readonly string[]): string[] => [...new Set(folders.map(folder => resolve(folder)))];
const relativeName = (file: string): string => relative(ROOT, file).replace(/\\/g, '/');

function siteFolders(profile: string | null | undefined): { projects: string[]; plugins: string[]; standardComponents: string | null } {
  if (!profile || !existsSync(profile)) return { projects: [], plugins: [], standardComponents: null };
  const doc = JSON.parse(readFileSync(profile, 'utf8')) as { projects?: { path?: string }[]; plugins?: string[]; standardComponents?: string };
  const beside = (folder: string): string => resolve(dirname(profile), folder);
  return {
    projects: (doc.projects ?? []).flatMap(({ path }) => path ? [beside(path)] : []).filter(isProject),
    plugins: (doc.plugins ?? []).map(beside), standardComponents: doc.standardComponents ? beside(doc.standardComponents) : null,
  };
}

export function externalTestDirs({ projects, tests = [], site }: ExternalOptions = {}): { projects: string[]; dirs: string[] } {
  const roots = projects?.length ? projects : site ? siteFolders(site).projects : (process.env[RELEASED_ENV] ?? '').split(delimiter).filter(Boolean).map(folder => resolve(ROOT, folder));
  const folders = uniqueResolved(roots.flatMap(root => !isDir(root) ? [] : isProject(root) ? [root] : readdirSync(root).sort().map(name => join(root, name)).filter(isProject)));
  for (const folder of tests) if (!isDir(folder)) throw new Error('Not a test folder: ' + folder);
  return { projects: folders, dirs: uniqueResolved([...folders.map(folder => join(folder, 'checks', 'tests')).filter(isDir), ...tests]) };
}
export const externalTestFiles = (dirs: readonly string[], suffixes: readonly string[] = TEST_SUFFIXES): string[] =>
  dirs.filter(isDir).flatMap(dir => readdirSync(dir).filter(name => suffixes.some(suffix => name.endsWith(suffix))).sort().map(name => join(dir, name)));

function refuse(message: string, code = 2): never {
  console.error(message);
  process.exit(code);
}
const clocks = (): [idle: number, all: number] => cpus().reduce<[number, number]>(([idle, all], { times }) => [idle + times.idle, all + times.user + times.nice + times.sys + times.idle + times.irq], [0, 0]);
const idleSince = ([idle, all]: [number, number]): number => {
  const [idleNow, allNow] = clocks();
  return allNow > all ? (idleNow - idle) / (allNow - all) : 1;
};
async function freeCores(): Promise<number> {
  const before = clocks(), cores = availableParallelism();
  await new Promise(done => setTimeout(done, 500));
  return Math.max(Math.min(4, cores), Math.min(cores, Math.round(cpus().length * idleSince(before))));
}
const lastTimes = (): Record<string, number> => { try { return JSON.parse(readFileSync(TIMES, 'utf8')) as Record<string, number>; } catch { return {}; } };

interface Result { rel: string; tests: number; passed: number; failed: number; skips: string[]; fullOnly: number; broken: boolean; seconds: number; idle: number }
type Say = (text: string, stream?: NodeJS.WriteStream) => void;
async function runFile(file: string, argv: string[], limit: number, say: Say): Promise<Result> {
  const result: Result = { rel: relativeName(file), tests: 0, passed: 0, failed: 0, skips: [], fullOnly: 0, broken: false, seconds: 0, idle: 1 };
  const began = performance.now(), before = clocks();
  const events = run({ files: [file], cwd: ROOT, concurrency: 1, isolation: 'process', execArgv: ['--import', pathToFileURL(join(ROOT, 'server', 'module_names.ts')).href], argv, timeout: Math.max(limit * 3, 180) * 1000 }) as AsyncIterable<TestEvent>;
  for await (const { type, data } of events) {
    if (type === 'test:stdout') say(data.message);
    else if (type === 'test:stderr') say(data.message, process.stderr);
    else if (type === 'test:diagnostic' && data.file) say(`  ${data.message}\n`);
    else if (type === 'test:summary' && data.file === undefined && !data.success) result.broken = true;
    if (type !== 'test:pass' && type !== 'test:fail' || data.details.type === 'suite') continue;
    result.tests++;
    if (type === 'test:fail') {
      const { error } = data.details, cause = error.cause ?? error;
      result.failed++;
      say(`  not ok ${/[\\/]/.test(data.name) && data.name.endsWith('.test.ts') ? relativeName(data.name) : data.name}\n${(cause instanceof Error ? cause.stack ?? cause.message : String(cause)).replace(/^/gm, '    ')}\n`, process.stderr);
    } else if (data.skip !== undefined && data.skip !== false) {
      const reason = typeof data.skip === 'string' ? data.skip : 'skipped';
      result.skips.push(`${data.name}: ${reason}`);
      if (reason.startsWith('full only')) result.fullOnly++;
      say(`  skip ${data.name}: ${reason}\n`);
    } else result.passed++;
  }
  return Object.assign(result, { seconds: Math.round((performance.now() - began) / 100) / 10, idle: idleSince(before) });
}

function options() {
  try {
    const { values, positionals } = parseArgs({ allowPositionals: true, options: {
      ...EXTERNAL_OPTIONS, 'require-step-kernel': { type: 'boolean', default: false }, full: { type: 'boolean', default: false }, jobs: { type: 'string' },
      'files-from': { type: 'string' }, 'file-limit': { type: 'string', default: '60' }, 'idle-floor': { type: 'string', default: '0.4' },
    } });
    const jobs = values.jobs === undefined ? null : Number(values.jobs), fileLimit = Number(values['file-limit']), idleFloor = Number(values['idle-floor']);
    if ((jobs === null || Number.isInteger(jobs) && jobs > 0) && fileLimit > 0 && idleFloor >= 0 && idleFloor <= 1) return { ...values, named: positionals, jobs, fileLimit, idleFloor };
  } catch {}
  return refuse(USAGE);
}

function chosenFiles(dirs: readonly string[], named: readonly string[], list: string | undefined): string[] {
  const files = externalTestFiles([...TEST_DIRS.map(dir => join(ROOT, dir)), ...dirs]);
  if (list === undefined && !named.length) return files;
  const listed = [...named, ...list === undefined ? [] : readFileSync(list, 'utf8').split(/\r?\n/).map(line => line.trim()).filter(Boolean)], found = new Set(files.map(relativeName)), unknown = listed.filter(name => !found.has(name));
  if (unknown.length || !listed.length) refuse(unknown.length ? 'Not a test file this runner finds: ' + unknown.join(', ') : `The list names no test file: ${list ?? ''}`);
  return files.filter(file => listed.includes(relativeName(file)));
}

async function main(): Promise<void> {
  const asked = options(), site = siteFolders(asked.site), kernel = asked['require-step-kernel'];
  let external: ReturnType<typeof externalTestDirs>;
  try { external = externalTestDirs(asked); } catch (error) { refuse(error instanceof Error ? error.message : String(error)); }
  if (asked.projects?.length || asked.site) process.env[RELEASED_ENV] = external.projects.join(delimiter);
  const plugins = asked.plugins ?? (process.env[PLUGINS_ENV] ? [] : site.plugins);
  if (plugins.length) process.env[PLUGINS_ENV] = uniqueResolved(plugins).join(delimiter);
  if (site.standardComponents) process.env[STANDARD_COMPONENTS_ENV] ||= site.standardComponents;

  const longer = { ...LONGER }, alone = { ...ALONE };
  for (const file of external.dirs.map(dir => join(dir, 'runner.json')).filter(file => existsSync(file))) {
    const limits = JSON.parse(readFileSync(file, 'utf8')) as Limits, named = (name: string): string => relativeName(join(dirname(file), name));
    for (const [name, entry] of Object.entries(limits.longer ?? {})) longer[named(name)] = entry;
    for (const [name, why] of Object.entries(limits.alone ?? {})) alone[named(name)] = why;
  }
  const files = chosenFiles(external.dirs, asked.named, asked['files-from']), jobs = asked.jobs ?? await freeCores(), times = lastTimes();
  if (kernel && !files.some(file => relativeName(file) === KERNEL)) refuse('FAILED core/step-assembly-kernel.test (required test missing)', 1);

  const seconds = (file: string): number => times[relativeName(file)] ?? Infinity, last = (file: string): number => jobs > 1 && relativeName(file) in alone ? 1 : 0;
  const ordered = jobs === 1 ? files : [...files].sort((a, b) => last(a) - last(b) || (seconds(a) === seconds(b) ? 0 : seconds(b) - seconds(a)));
  const beside = ordered.filter(file => !last(file)).length, limitOf = (rel: string): number => longer[rel]?.seconds ?? asked.fileLimit;

  delete process.env['NODE_TEST_CONTEXT'];
  for (const [name, prefix] of [['MONOLITH_STUDIO_REVISION_DIR', 'builder-test-revisions-'], ['STUDIO_TEST_SHARED_DIR', 'builder-test-shared-']] as const) {
    const folder = process.env[name] = mkdtempSync(join(tmpdir(), prefix));
    process.once('exit', () => { try { rmSync(folder, { recursive: true, force: true }); } catch {} });
  }
  process.setMaxListeners(process.getMaxListeners() + jobs);
  const began = performance.now(), argv = [...(kernel ? ['--require-step-kernel'] : []), ...(asked.full ? ['--full'] : [])];
  const results: Result[] = [], waiting = ordered.map((): [string, NodeJS.WriteStream][] => []);
  let next = 0, printed = -1;
  const turn = (at: number): void => {
    printed = at;
    const rel = relativeName(ordered[at] ?? '');
    if (at < ordered.length) console.log(`\n# ${rel}${at >= beside ? `\n  runs alone: ${alone[rel] ?? ''}` : ''}`);
    for (const [text, stream] of waiting[at]?.splice(0) ?? []) stream.write(text);
    if (results[at]) turn(at + 1);
  };
  turn(0);
  const work = async (until: number): Promise<void> => {
    for (let at = next++; at < until; at = next++) {
      const file = ordered[at] as string;
      results[at] = await runFile(file, argv, limitOf(relativeName(file)), (text, stream = process.stdout) => { if (at === printed) stream.write(text); else waiting[at]?.push([text, stream]); });
      if (at === printed) turn(at + 1);
    }
  };
  await Promise.all(Array.from({ length: Math.min(jobs, beside) }, () => work(beside)));
  next = beside;
  await work(ordered.length);

  const failed = new Set<string>(), fail = (rel: string, why: string): void => {
    failed.add(rel);
    console.error(`FAILED ${rel} (${why})`);
  };
  for (const { rel, tests, failed: failures, broken, passed, skips } of results) {
    if (failures) fail(rel, failures + ' failed');
    else if (!tests) fail(rel, 'no test result');
    else if (broken) fail(rel, 'its run failed');
    else if (kernel && rel === KERNEL && (!passed || skips.some(skip => !OUTSIDE_INPUT.test(skip)))) fail(rel, 'skipped, the kernel is required');
    else if (skips.length) console.log([passed ? `Skipped tests of ${rel}:` : `SKIPPED ${rel}`, ...skips].join('\n  '));
  }
  const slowest = [...results].sort((a, b) => b.seconds - a.seconds), percent = (share: number): string => Math.round(share * 100) + '%';
  if (results.length > 1) {
    console.log(`\n${files.length} files, ${Math.min(jobs, files.length)} at a time${beside < files.length ? `, then ${files.length - beside} alone` : ''}: ${Math.round((performance.now() - began) / 1000)} s. Slowest (s, processors idle while it ran):`);
    for (const { rel, seconds: took, idle } of slowest.slice(0, 10)) console.log(`  ${took.toFixed(1).padStart(7)}  ${percent(idle).padStart(4)}  ${rel}`);
  }
  for (const { rel, seconds: took, idle } of slowest.filter(result => result.seconds > limitOf(result.rel))) {
    const own = longer[rel], over = `took ${took} s, over ${own ? `its own ${own.seconds} s limit (${own.why})` : `the ${asked.fileLimit} s limit for a test file`}, with ${percent(idle)} of the processors idle`;
    if (idle >= asked.idleFloor) fail(rel, over);
    else console.log(`OVER THE LIMIT, not judged: ${rel} ${over}, under the ${percent(asked.idleFloor)} a judged time needs`);
  }
  if (existsSync(dirname(dirname(TIMES)))) try {
    mkdirSync(dirname(TIMES), { recursive: true });
    writeFileSync(`${TIMES}.${process.pid}`, JSON.stringify({ ...lastTimes(), ...Object.fromEntries(results.map(({ rel, seconds: took }) => [rel, took])) }, null, 1) + '\n');
    renameSync(`${TIMES}.${process.pid}`, TIMES);
  } catch {}

  const total = (count: (result: Result) => number): number => results.reduce((sum, result) => sum + count(result), 0);
  const fullOnly = total(result => result.fullOnly), skipped = results.filter(result => !result.passed && !failed.has(result.rel)).length;
  console.log(`\nJS tests: ${files.length} files, ${total(result => result.tests)} tests: ${total(result => result.passed)} passed, ${total(result => result.failed)} failed, ${total(result => result.skips.length)} skipped`);
  if (failed.size) refuse(`JS tests failed: ${failed.size} of ${files.length}`, 1);
  console.log(`JS tests passed: ${files.length - skipped} files${skipped ? `, skipped: ${skipped}` : ''}${fullOnly ? `. FULL ONLY, not run: ${fullOnly} case(s) left to node scripts/run_js_tests.ts --full` : ''}`);
}

if (import.meta.filename === resolve(process.argv[1] ?? '')) await main();
