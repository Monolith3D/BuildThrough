// The rows of scripts/check.ts, the order they run in, the receipt it writes and the lint ratchet.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import * as check from '../../scripts/check.ts';
import { configureProjects, projectsRoots } from '../../server/project_files.ts';

const BUILDER = path.resolve(import.meta.dirname, '..', '..');

function browserReceipt(options: { ok?: boolean; manifest?: string } = {}): Record<string, unknown> {
  return {
    format: 'monolith-builder-journey-v1', ok: options.ok ?? true, manifestSha256: options.manifest ?? 'b'.repeat(64),
    routes: ['project', 'Configure', 'Download', 'assembly', 'direct assembly link', 'Printed BOM', 'Sheet metal BOM']
      .map(name => ({ name, durationMs: 10 })),
    download: { sha256: 'c'.repeat(64) },
  };
}

function withTemp<T>(prefix: string, action: (root: string) => Promise<T>): Promise<T> {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  return action(root).finally(() => fs.rmSync(root, { recursive: true, force: true }));
}

const original = { ...check.hooks };

async function withHooks<T>(overrides: Partial<typeof check.hooks>, action: () => Promise<T>): Promise<T> {
  Object.assign(check.hooks, { print: () => {} }, overrides);
  try {
    return await action();
  } finally {
    Object.assign(check.hooks, original);
  }
}

function argument(command: string[], flag: string): string {
  return command[command.indexOf(flag) + 1] ?? '';
}

async function withFixtureProject<T>(action: () => Promise<T>): Promise<T> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'builder-check-proj-'));
  const prevRoots = projectsRoots();
  const prevReleased = process.env['BUILDER_RELEASED_PROJECTS'];
  fs.writeFileSync(path.join(dir, 'project.json'), JSON.stringify({ format: 'builder-project-v1', id: 'demo', registry: { label: 'Demo', derived: {} }, settings: {} }));
  process.env['BUILDER_RELEASED_PROJECTS'] = '';
  configureProjects([dir]);
  try {
    return await action();
  } finally {
    configureProjects(prevRoots);
    if (prevReleased === undefined) delete process.env['BUILDER_RELEASED_PROJECTS']; else process.env['BUILDER_RELEASED_PROJECTS'] = prevReleased;
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

async function runMode(mode: string): Promise<[number, string[][]]> {
  const commands: string[][] = [];
  const capture = (label: string, command: string[]): check.CheckRow => {
    commands.push(command);
    if (command.includes('pipeline/package_builder_deploy.ts') && command.includes('--report')) {
      fs.writeFileSync(argument(command, '--report'), JSON.stringify({ verification: { ok: true }, artifact: { manifestSha256: 'b'.repeat(64) } }));
    }
    if (command.includes('scripts/check-builder-journey.ts')) {
      fs.writeFileSync(argument(command, '--report'), JSON.stringify(browserReceipt()));
    }
    // ESLint finds nothing: an empty report, and the exit code a clean run gives.
    if (command.some(arg => arg.endsWith('node_modules/eslint/bin/eslint.js'))) fs.writeFileSync(argument(command, '--output-file'), '[]');
    return { label, command, ok: true, returnCode: 0, output: '' };
  };
  const status = await withFixtureProject(() => withHooks({ run: capture, httpSmoke: async () => true },
    () => check.main([mode, '--node', 'fixture-node'])));
  return [status, commands];
}

test('full gate runs the JavaScript tests once, without a duplicate lifecycle', async () => {
  const [status, commands] = await runMode('--full');
  assert.equal(status, 0);
  assert.ok(!commands.some(command => command.includes('tests/pipeline/clean_platform.test.ts')));
  assert.equal(commands.filter(command => command.includes('scripts/run_js_tests.ts')).length, 1);
  assert.ok(commands.some(command => JSON.stringify(command) === JSON.stringify(['fixture-node', 'scripts/run_js_tests.ts', '--require-step-kernel', '--full'])));
  const packages = commands.filter(command => command.includes('pipeline/package_builder_deploy.ts'));
  assert.equal(packages.length, 1);
  const packaged = packages[0] ?? [];
  assert.ok(!packaged.includes('--dataset'));
  assert.ok(!packaged.includes('--include-disabled'));
  assert.ok(!packaged.includes('--settings'), 'the release package reads the live settings');
  const journeys = commands.filter(command => command.includes('scripts/check-builder-journey.ts'));
  assert.equal(journeys.length, 1);
  assert.equal(argument(journeys[0] ?? [], '--bundle'), argument(packaged, '--out'));
  assert.deepEqual((journeys[0] ?? []).slice(1, 2 + check.journeyRendererArgs().length),
    ['scripts/check-builder-journey.ts', ...check.journeyRendererArgs()]);
});

test('the rows that read the checkout as it stands end before tsc rewrites it, and the rows that load its output start after', async () => {
  const events: string[] = [];
  const timed = async (label: string, command: string[]): Promise<check.CheckRow> => {
    const script = command[1] ?? '';
    events.push('start ' + script);
    if (command.some(arg => arg.endsWith('node_modules/eslint/bin/eslint.js'))) fs.writeFileSync(argument(command, '--output-file'), '[]');
    await new Promise(resolve => setImmediate(resolve));
    events.push('end ' + script);
    return { label, command, ok: true, returnCode: 0, output: '' };
  };
  const smoke = async (): Promise<boolean> => { events.push('start smoke'); return true; };
  assert.equal(await withFixtureProject(() => withHooks({ run: timed, httpSmoke: smoke }, () => check.main(['--quick', '--node', 'fixture-node']))), 0);
  const at = (event: string): number => { assert.ok(events.includes(event), event); return events.indexOf(event); };
  // A generated .js holding what the repository row refuses must be read before tsc replaces it.
  for (const first of ['scripts/check_repository.ts', 'pipeline/check_dataset_native.ts', 'pipeline/check_dataset_conformance.ts']) {
    assert.ok(at('end ' + first) < at('start scripts/typecheck.ts'), first);
  }
  for (const later of ['start scripts/run_js_tests.ts', 'start pipeline/package_builder_deploy.ts', 'start smoke']) assert.ok(at('end scripts/typecheck.ts') < at(later), later);
  assert.ok(at('start scripts/typecheck-node.ts') < at('end scripts/check_repository.ts'), 'a row that only reads the source waits for nothing');
});

test('the journey renders on Mesa llvmpipe wherever Linux has Mesa EGL', () => {
  assert.deepEqual(check.journeyRendererArgs('linux', true), ['--software']);
  assert.deepEqual(check.journeyRendererArgs('linux', false), []);
  assert.deepEqual(check.journeyRendererArgs('win32', true), []);
  assert.deepEqual(check.journeyRendererArgs('darwin', false), []);
});

test('the quick gate settings switch on one project and change nothing else', () => {
  const live = { version: 1, projectAvailability: { alpha: true, beta: false }, phaseSurfaces: { alpha: { 'builder.step-download': true } } };
  const settings = check.quickGateSettings(live, 'beta') as typeof live;
  assert.deepEqual(settings, { ...live, projectAvailability: { alpha: true, beta: true } });
  assert.equal(live.projectAvailability.beta, false, 'the live document is not edited');
  assert.deepEqual(check.quickGateSettings(null, 'x'), { projectAvailability: { x: true } });
});

test('the JS runner compiles the browser modules first, stops on one that does not compile, and reports files run side by side as one at a time', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'builder-js-build-'));
  try {
    for (const directory of ['core', 'scripts', 'server']) fs.mkdirSync(path.join(root, directory));
    fs.copyFileSync(path.join(BUILDER, 'scripts/run_js_tests.ts'), path.join(root, 'scripts/run_js_tests.ts'));
    fs.copyFileSync(path.join(BUILDER, 'scripts/site_profile_env.ts'), path.join(root, 'scripts/site_profile_env.ts'));
    fs.writeFileSync(path.join(root, 'server/browser_build.ts'),
      `export * from ${JSON.stringify(pathToFileURL(path.join(BUILDER, 'server/browser_build.ts')).href)};\n`);
    fs.writeFileSync(path.join(root, 'package.json'), '{"private": true, "type": "module"}\n');
    fs.writeFileSync(path.join(root, 'tsconfig.json'), JSON.stringify({
      compilerOptions: { target: 'ES2022', module: 'ESNext', moduleResolution: 'Bundler', strict: true, noEmitOnError: true, sourceMap: true, verbatimModuleSyntax: true, types: [] },
      include: ['core/**/*.ts'], exclude: ['**/*.test.ts', '**/*.support.ts'],
    }));
    fs.writeFileSync(path.join(root, 'core/answer.ts'), 'export const answer: number = 6 * 7;\n');
    fs.writeFileSync(path.join(root, 'core/answer.test.ts'), "import { test } from 'node:test';\n"
      + "import assert from 'node:assert/strict';\n"
      + "import { answer } from './answer.js';\n"
      + "test('the compiled module is there', () => { assert.equal(answer, 42); });\n");
    // TypeScript comes from the checkout's own devDependency, found through NODE_PATH from the fixture.
    const env = { ...process.env, BUILDER_RELEASED_PROJECTS: '', NODE_PATH: path.join(BUILDER, 'node_modules') };
    const runJs = (...flags: string[]) => spawnSync(process.execPath, ['scripts/run_js_tests.ts', ...flags], { cwd: root, encoding: 'utf8', timeout: 120_000, env });
    const clean = runJs();
    assert.equal(clean.status, 0, clean.stdout + clean.stderr);
    assert.ok(clean.stdout.includes('Browser build: 1 modules, 1 compiled, 2 files written'), clean.stdout);
    assert.ok(fs.existsSync(path.join(root, 'core/answer.js')) && fs.existsSync(path.join(root, 'core/answer.js.map')));
    assert.ok(clean.stdout.includes('JS tests: 1 files, 1 tests: 1 passed, 0 failed, 0 skipped'), clean.stdout);
    fs.writeFileSync(path.join(root, 'core/broken.ts'), "export const wrong: number = 'text';\n");
    const broken = runJs();
    assert.equal(broken.status, 1, broken.stdout + broken.stderr);
    assert.ok(broken.stderr.includes('FAILED browser build: core/broken.ts does not compile'), broken.stderr);
    assert.ok(!broken.stdout.includes('# core/answer.test.ts'), broken.stdout);
    assert.ok(!fs.existsSync(path.join(root, 'core/broken.js')));
    // Side by side, a file that ends first waits its turn: its output stays under its own header and its failure under its own name.
    fs.rmSync(path.join(root, 'core/broken.ts'));
    const write = (name: string, body: string): void => { fs.writeFileSync(path.join(root, 'core', name), "import { test } from 'node:test';\n" + body); };
    write('a-slow.test.ts', "console.log('slow starts');\ntest('slow', async () => { await new Promise(done => setTimeout(done, 1500)); console.log('slow ends'); (await import('node:fs')).writeFileSync('slow.done', ''); });\n");
    write('bad.test.ts', "console.log('bad speaks');\ntest('bad', () => { throw new Error('bad fails'); });\n");
    write('crash.test.ts', "console.log('crash speaks');\nthrow new Error('crash at load');\n");
    // node:test names the module that declares a test: one declared in an imported module still fails the file that ran it.
    write('shared.support.ts', "test('from the support module', () => { throw new Error('support fails'); });\n");
    write('uses.test.ts', "import './shared.support.ts';\ntest('its own', () => {});\n");
    // Its neighbours pass or fail on their own: a file whose only test is imported and fails late, after one that still speaks once its results are in.
    write('late.support.ts', "test('late from the support module', async () => { await new Promise(done => setTimeout(done, 150)); throw new Error('late fails'); });\n");
    write('only.test.ts', "import './late.support.ts';\n");
    write('last-word.test.ts', "process.on('exit', () => { console.log('after its results'); });\ntest('passes', () => {});\n");
    // A file the runner lists to run alone starts once every other file has ended, the slow one included.
    fs.mkdirSync(path.join(root, 'tests/pipeline'), { recursive: true });
    write('../tests/pipeline/builder_journey.test.ts', "import fs from 'node:fs';\nconsole.log('alone after the rest: ' + fs.existsSync('slow.done'));\ntest('alone', () => {});\n");
    const verdicts = (run: { stdout: string; stderr: string }): string[] => (run.stdout + run.stderr).split('\n').filter(line => /^(FAILED|SKIPPED|JS tests)/.test(line)).sort();
    const beside = runJs('--jobs=4');
    assert.equal(beside.status, 1, beside.stdout + beside.stderr);
    assert.deepEqual(verdicts(beside), ['FAILED core/bad.test.ts (1 failed)', 'FAILED core/crash.test.ts (1 failed)', 'FAILED core/only.test.ts (1 failed)', 'FAILED core/uses.test.ts (1 failed)',
      'JS tests failed: 4 of 8', 'JS tests: 8 files, 9 tests: 5 passed, 4 failed, 0 skipped'], beside.stdout + beside.stderr);
    assert.deepEqual(verdicts(runJs('--jobs=1')), verdicts(beside));
    const blocks = beside.stdout.split('\n# ').slice(1);
    assert.deepEqual(blocks.map(block => block.split('\n').filter(line => /^(core\/|tests\/|slow |bad |crash |after |alone |  runs alone)/.test(line))),
      [['core/a-slow.test.ts', 'slow starts', 'slow ends'], ['core/answer.test.ts'], ['core/bad.test.ts', 'bad speaks'], ['core/crash.test.ts', 'crash speaks'],
        ['core/last-word.test.ts', 'after its results'], ['core/only.test.ts'], ['core/uses.test.ts'],
        ['tests/pipeline/builder_journey.test.ts', '  runs alone: it holds a real browser to waits of a few seconds', 'alone after the rest: true']], beside.stdout);
    assert.deepEqual(beside.stderr.split('\n').filter(line => line.startsWith('  not ok ')),
      ['  not ok bad', '  not ok core/crash.test.ts', '  not ok late from the support module', '  not ok from the support module'], 'each failure is printed in the turn of the file that ran it');
    assert.equal(runJs('--jobs=0').status, 2, 'a job count below one is a usage error');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('the JS runner fails a file over its time limit when the processors were idle enough to judge it, and only names it otherwise', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'builder-js-limit-'));
  try {
    // A partial checkout: no browser project, so the runner compiles nothing. One file that takes a second and a half.
    fs.mkdirSync(path.join(root, 'scripts'));
    fs.copyFileSync(path.join(BUILDER, 'scripts/run_js_tests.ts'), path.join(root, 'scripts/run_js_tests.ts'));
    fs.copyFileSync(path.join(BUILDER, 'scripts/site_profile_env.ts'), path.join(root, 'scripts/site_profile_env.ts'));
    fs.writeFileSync(path.join(root, 'package.json'), '{"private": true, "type": "module"}\n');
    fs.mkdirSync(path.join(root, 'core'));
    fs.writeFileSync(path.join(root, 'core/slow.test.ts'), "import { test } from 'node:test';\ntest('slow', async () => { await new Promise(done => setTimeout(done, 1500)); });\n");
    const env = { ...process.env, BUILDER_RELEASED_PROJECTS: '' };
    const runJs = (...flags: string[]) => spawnSync(process.execPath, ['scripts/run_js_tests.ts', '--jobs=1', ...flags], { cwd: root, encoding: 'utf8', timeout: 120_000, env });
    // Judged at any idle share: over the limit is a failed file, named with its time.
    const judged = runJs('--file-limit=1', '--idle-floor=0');
    assert.equal(judged.status, 1, judged.stdout + judged.stderr);
    assert.match(judged.stderr, /^FAILED core\/slow\.test\.ts \(took \d+(\.\d)? s, over the 1 s limit for a test file, with \d+% of the processors idle\)$/m);
    assert.ok(judged.stderr.includes('JS tests failed: 1 of 1'), judged.stderr);
    assert.ok(judged.stdout.includes('JS tests: 1 files, 1 tests: 1 passed, 0 failed, 0 skipped'), judged.stdout);
    // A machine never idle enough to judge: the file is named over the limit and the run passes.
    const busy = runJs('--file-limit=1', '--idle-floor=1');
    assert.equal(busy.status, 0, busy.stdout + busy.stderr);
    assert.match(busy.stdout, /^OVER THE LIMIT, not judged: core\/slow\.test\.ts took \d+(\.\d)? s, over the 1 s limit for a test file, with \d+% of the processors idle, under the 100% a judged time needs$/m);
    // Under the limit, nothing is said.
    const quick = runJs('--file-limit=30');
    assert.equal(quick.status, 0, quick.stdout + quick.stderr);
    assert.ok(!/OVER THE LIMIT|FAILED/.test(quick.stdout + quick.stderr), quick.stdout + quick.stderr);
    for (const bad of ['--file-limit=0', '--file-limit=x', '--idle-floor=2', '--idle-floor=-1']) assert.equal(runJs(bad).status, 2, bad + ' is a usage error');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

interface ReportOptions {
  mode?: string;
  package?: boolean;
  changed?: boolean;
  browserReport?: boolean;
  browserOk?: boolean;
  browserManifest?: string;
  browserExit?: boolean;
  browserPatch?: Record<string, unknown> | null;
}

/** The receipt keys these tests read. */
interface Receipt {
  ok: boolean; sourceStable: boolean;
  sourceAtStart: { commit: string };
  package: { artifact: { manifestSha256: string } };
  browser: { manifestSha256: string };
  coverage: {
    stepKernelExecution: string; browserJourney: string; routeReadiness: string;
    javascriptSkippedFiles: string[];
  };
}

async function reportRun(root: string, options: ReportOptions = {}): Promise<[number, Receipt]> {
  const mode = options.mode ?? '--full';
  const report = path.join(root, 'checks.json');
  const source: check.SourceIdentity = { commit: 'a'.repeat(40), clean: true, statusSha256: '', diffSha256: '', untracked: [] };
  const identities = [source, options.changed ? { ...source, clean: false } : source];
  const capture = (label: string, command: string[]): check.CheckRow => {
    let output = '';
    if (command.includes('scripts/run_js_tests.ts')) {
      output = '# core/step-assembly-kernel.test.ts\n';
      if (mode === '--quick') output += 'SKIPPED core/step-assembly-kernel.test.ts\n';
    }
    if (command.includes('pipeline/package_builder_deploy.ts') && (options.package ?? true)) {
      fs.writeFileSync(argument(command, '--report'), JSON.stringify({ verification: { ok: true }, artifact: { manifestSha256: 'b'.repeat(64) } }));
    }
    if (command.includes('scripts/check-builder-journey.ts') && (options.browserReport ?? true)) {
      const browser = browserReceipt({ ok: options.browserOk ?? true, manifest: options.browserManifest ?? 'b'.repeat(64) });
      Object.assign(browser, options.browserPatch ?? {});
      fs.writeFileSync(argument(command, '--report'), JSON.stringify(browser));
    }
    if (command.some(arg => arg.endsWith('node_modules/eslint/bin/eslint.js'))) fs.writeFileSync(argument(command, '--output-file'), '[]');
    const ok = command.includes('scripts/check-builder-journey.ts') ? options.browserExit ?? true : true;
    return { label, command, output, ok, returnCode: ok ? 0 : 1 };
  };
  const status = await withFixtureProject(() => withHooks({
    run: capture,
    httpSmoke: async () => true,
    sourceIdentity: async () => identities.shift() ?? source,
  }, () => check.main([mode, '--node', 'fixture-node', '--report', report])));
  return [status, JSON.parse(fs.readFileSync(report, 'utf8')) as Receipt];
}

test('the full receipt binds source, artifact and actual coverage', () => withTemp('builder-check-receipt-', async root => {
  const [status, receipt] = await reportRun(root);
  assert.equal(status, 0);
  assert.ok(receipt['ok'] && receipt['sourceStable']);
  assert.equal(receipt['sourceAtStart'].commit, 'a'.repeat(40));
  assert.equal(receipt['package'].artifact.manifestSha256, 'b'.repeat(64));
  const coverage = receipt['coverage'];
  assert.equal(coverage.stepKernelExecution, 'passed');
  assert.equal(coverage.browserJourney, 'passed');
  assert.equal(receipt['browser'].manifestSha256, receipt['package'].artifact.manifestSha256);
  assert.equal(coverage.routeReadiness, 'measured');
}));

test('the quick receipt does not promote skipped capabilities', () => withTemp('builder-check-quick-', async root => {
  const [status, receipt] = await reportRun(root, { mode: '--quick' });
  assert.equal(status, 0);
  assert.equal(receipt['coverage'].stepKernelExecution, 'not-proven');
  assert.deepEqual(receipt['coverage'].javascriptSkippedFiles, ['core/step-assembly-kernel.test.ts']);
}));

test('missing evidence, source drift and test failures fail the receipt', async () => {
  const cases: ReportOptions[] = [
    { package: false }, { changed: true },
    { browserReport: false }, { browserOk: false }, { browserManifest: 'd'.repeat(64) },
    { browserExit: false }, { browserPatch: { routes: [] } }, { browserPatch: { download: {} } },
  ];
  for (const options of cases) {
    await withTemp('builder-check-fail-', async root => {
      const [status, receipt] = await reportRun(root, options);
      assert.equal(status, 1, JSON.stringify(options));
      assert.equal(receipt['ok'], false, JSON.stringify(options));
      if (Object.keys(options).some(key => key.startsWith('browser'))) {
        assert.equal(receipt['coverage'].browserJourney, 'not-proven', JSON.stringify(options));
      }
    });
  }
});

test('source identity distinguishes dirty bytes at the same commit', () => withTemp('builder-check-identity-', async root => {
  const git = (...args: string[]): void => {
    assert.equal(spawnSync('git', ['-C', root, ...args]).status, 0, args.join(' '));
  };
  git('init');
  const source = path.join(root, 'source.txt');
  fs.writeFileSync(source, 'baseline');
  git('add', 'source.txt');
  git('-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-m', 'fixture');
  const clean = await check.sourceIdentity(root);
  assert.ok(clean.clean);
  fs.writeFileSync(source, 'first edit');
  const first = await check.sourceIdentity(root);
  fs.writeFileSync(source, 'second edit');
  const second = await check.sourceIdentity(root);
  assert.equal(first.commit, second.commit);
  assert.equal(first.statusSha256, second.statusSha256);
  assert.notEqual(first.diffSha256, second.diffSha256);
  const extra = path.join(root, 'extra.txt');
  fs.writeFileSync(extra, 'new');
  const untracked = await check.sourceIdentity(root);
  fs.writeFileSync(extra, 'changed');
  assert.notDeepEqual(untracked.untracked, (await check.sourceIdentity(root)).untracked);
}));

test('a command launch failure is preserved as failed evidence', async () => {
  const result = await withHooks({}, async () => check.run('fixture', ['builder-check-missing-runtime-executable']));
  assert.equal(result.ok, false);
  assert.equal(result.returnCode, -1);
  assert.ok((result.output ?? '').length > 0);
});

// ---------------------------------------------------------------- the lint ratchet

/** An ESLint JSON report: one entry per file, each error a severity-2 message under its rule. */
function eslintReport(files: Record<string, string[]>): unknown[] {
  return Object.entries(files).map(([name, rules]) => ({
    filePath: path.join(BUILDER, ...name.split('/')),
    messages: [...rules.map(ruleId => ({ ruleId, severity: 2 })), { ruleId: 'some-warning', severity: 1 }],
  }));
}

/** lintCheck with ESLint replaced by `report` written to its --output-file and the exit code `exit`. */
async function lintRun(root: string, report: unknown, exit: number, baseline: check.LintCounts | null): Promise<check.CheckRow> {
  const baselineFile = path.join(root, 'eslint-baseline.json');
  if (baseline) fs.writeFileSync(baselineFile, check.lintBaselineText(baseline));
  else fs.rmSync(baselineFile, { force: true });
  const capture = (label: string, command: string[]): check.CheckRow => {
    if (report !== undefined) fs.writeFileSync(argument(command, '--output-file'), JSON.stringify(report));
    return { label, command, ok: exit === 0, returnCode: exit, output: '' };
  };
  return withHooks({ run: capture }, async () => check.lintCheck('fixture-node', path.join(root, 'eslint.json'), baselineFile));
}

test('the lint ratchet counts errors per file and rule, relative to the checkout', () => {
  const counts = check.lintCounts(eslintReport({ 'core/a.ts': ['r1', 'r1', 'r2'], 'tests/b.test.ts': [] }));
  assert.deepEqual(counts, { 'core/a.ts': { r1: 2, r2: 1 } }, 'warnings and clean files count nothing');
  assert.deepEqual(check.lintCounts([{ filePath: path.join(BUILDER, 'x.ts'), messages: [{ severity: 2, fatal: true }] }]), { 'x.ts': { fatal: 1 } },
    'a parse failure has no rule and still counts');
  assert.throws(() => check.lintCounts({}), /not a list/);
});

test('the lint ratchet passes at or below the baseline and fails above it or outside it', () => withTemp('builder-check-lint-', async root => {
  const baseline = { 'core/a.ts': { r1: 2, r2: 1 } };
  assert.equal((await lintRun(root, eslintReport({ 'core/a.ts': ['r1', 'r1', 'r2'] }), 1, baseline)).ok, true, 'at the baseline');
  assert.equal((await lintRun(root, eslintReport({ 'core/a.ts': ['r1'] }), 1, baseline)).ok, true, 'below it');
  assert.equal((await lintRun(root, [], 0, baseline)).ok, true, 'a clean run');
  const above = await lintRun(root, eslintReport({ 'core/a.ts': ['r1', 'r1', 'r1', 'r2'] }), 1, baseline);
  assert.equal(above.ok, false, 'one count above its entry');
  assert.match(above.output ?? '', /core\/a\.ts r1: 2 -> 3/);
  assert.equal((await lintRun(root, eslintReport({ 'core/a.ts': ['r3'] }), 1, baseline)).ok, false, 'a rule the file does not list');
  assert.equal((await lintRun(root, eslintReport({ 'core/new.ts': ['r1'] }), 1, baseline)).ok, false, 'a file the baseline does not list');
  assert.equal((await lintRun(root, eslintReport({ 'core/a.ts': ['r1'] }), 1, null)).ok, false, 'no baseline file allows no error');
}));

test('the lint ratchet fails when ESLint cannot run, whatever the baseline allows', () => withTemp('builder-check-lint-broken-', async root => {
  const baseline = { 'core/a.ts': { r1: 5 } };
  assert.equal((await lintRun(root, [], 2, baseline)).ok, false, 'exit 2 is a crash or a broken install');
  assert.equal((await lintRun(root, undefined, 1, baseline)).ok, false, 'no report written');
  assert.equal((await lintRun(root, { not: 'a report' }, 1, baseline)).ok, false, 'a report that is not ESLint JSON');
}));

test('a step that judges its own output prints only its own verdict', async () => {
  const printed: string[] = [];
  const exitOne = [process.execPath, '-e', 'process.exit(1)'];
  await withHooks({ print: (text: string) => { printed.push(text); } }, async () => {
    await check.run('plain', exitOne);
    await check.run('judged', exitOne, { verdict: false });
  });
  assert.deepEqual(printed, ['\n[plain]', 'FAIL (1)', '\n[judged]'], 'ESLint exits 1 for any lint error, so the ratchet, not the exit code, says PASS or FAIL');
});

test('the lint baseline only comes down, and is written sorted', () => withTemp('builder-check-lint-lower-', async root => {
  const baseline = { 'z.ts': { r2: 1, r1: 3 }, 'a.ts': { r1: 1 } };
  assert.deepEqual(check.loweredLintBaseline({ 'z.ts': { r1: 2, r2: 4 }, 'new.ts': { r1: 1 } }, baseline), { 'z.ts': { r1: 2, r2: 1 } },
    'a fallen count comes down, a gone file leaves, and nothing rises or joins');
  const text = check.lintBaselineText(baseline);
  assert.ok(text.indexOf('"a.ts"') < text.indexOf('"z.ts"') && text.indexOf('"r1"') < text.indexOf('"r2"'), 'files and rules sorted');
  assert.ok(text.endsWith('}\n') && !text.endsWith('\n\n'), 'one LF');
  const file = path.join(root, 'baseline.json');
  fs.writeFileSync(file, check.lintBaselineText(baseline));
  const lower = (report: unknown): Promise<number> => withHooks({
    run: (label: string, command: string[]): check.CheckRow => {
      fs.writeFileSync(argument(command, '--output-file'), JSON.stringify(report));
      return { label, command, ok: false, returnCode: 1, output: '' };
    },
  }, async () => check.lowerLintBaseline('fixture-node', file));
  assert.equal(await lower(eslintReport({ 'z.ts': ['r1', 'r1', 'r1', 'r1'] })), 1, 'a count that rose is refused');
  assert.equal(fs.readFileSync(file, 'utf8'), check.lintBaselineText(baseline), 'and the file is left alone');
  assert.equal(await lower(eslintReport({ 'z.ts': ['r1'] })), 0);
  assert.deepEqual(check.readLintBaseline(file)?.files, { 'z.ts': { r1: 1 } });
}));

test('the committed lint baseline is well formed and in its own sorted form', () => {
  const baseline = check.readLintBaseline();
  assert.ok(baseline, 'scripts/eslint-baseline.json exists');
  assert.equal(fs.readFileSync(check.LINT_BASELINE, 'utf8'), check.lintBaselineText(baseline.files));
  for (const name of Object.keys(baseline.files)) assert.ok(fs.existsSync(path.join(BUILDER, name)), name + ' is a file in the checkout');
});

test('the lint ratchet flags an import across scripts/boundaries.json and a string that names a project from BUILDER_PROJECT_NAMES', async () => {
  const { Linter } = await import('eslint');
  const holder = fs.mkdtempSync(path.join(os.tmpdir(), 'eslint-project-names-'));
  const saved = process.env['BUILDER_PROJECT_NAMES'];
  try {
    const listed = { ids: ['alpha-kit'], names: ['Alpha Kit'], terms: ['ZetaCorp'] };
    const termsFile = path.join(holder, 'project-names.json');
    fs.writeFileSync(termsFile, JSON.stringify(listed));
    delete process.env['BUILDER_PROJECT_NAMES'];
    const { default: emptyConfig } = await import(pathToFileURL(path.join(BUILDER, 'eslint.config.js')).href + '?empty=1') as { default: { plugins?: Record<string, object> }[] };
    const emptyGarden = emptyConfig.find(block => block.plugins?.['garden'])?.plugins?.['garden'];
    assert.deepEqual(
      new Linter({ cwd: BUILDER }).verify(`const id = 'alpha-kit';\nconst frame = 'ZetaCorp';`, [{ files: ['**/*.ts'], plugins: { garden: emptyGarden ?? {} }, rules: { 'garden/no-project-names': 'error' } }], path.join(BUILDER, 'server/x.ts')),
      [],
      'empty list when BUILDER_PROJECT_NAMES is unset',
    );
    process.env['BUILDER_PROJECT_NAMES'] = termsFile;
    const { default: config } = await import(pathToFileURL(path.join(BUILDER, 'eslint.config.js')).href + '?named=1') as { default: { plugins?: Record<string, object> }[] };
    const garden = config.find(block => block.plugins?.['garden'])?.plugins?.['garden'];
    const lint = (file: string, code: string): string[] => new Linter({ cwd: BUILDER })
      .verify(code, [{ files: ['**/*.ts'], plugins: { garden: garden ?? {} }, rules: { 'garden/boundaries': 'error', 'garden/no-project-names': 'error', 'garden/no-test-timers': 'error' } }], path.join(BUILDER, file))
      .map(message => `${String(message.line)} ${String(message.ruleId)}`);
    assert.deepEqual(lint('core/x.ts', `import a from '../server/a.ts';\nimport b from './b.js';\nexport { c } from '../builder/c.js';`), ['1 garden/boundaries', '3 garden/boundaries']);
    assert.deepEqual(lint('server/x.ts', `import a from '../pipeline/a.ts';\nawait import('../core/a.support.ts');\nawait import('../serve.ts');`), ['1 garden/boundaries', '2 garden/boundaries', '3 garden/boundaries']);
    assert.deepEqual(lint('pipeline/x.ts', "import a from '../server/a.ts';"), []);
    assert.deepEqual(lint('serve.ts', `import a from './server/a.ts';`), []);
    assert.deepEqual(lint('core/x.test.ts', `import { setTimeout as sleep } from 'node:timers/promises';\nawait new Promise(done => setTimeout(done, 10));\nconst poll = setInterval(look, 5);\nawait page.waitForTimeout(100);\nconst real = globalThis.setTimeout;\nglobalThis['setInterval'](look, 5);\nawait import('node:timers/promises');\nconst { setTimeout: later } = globalThis;\nimport { setInterval as every } from 'node:timers';\nconst { 'setTimeout': quoted } = globalThis;\nimport { setTimeout as local } from 'fake/timers/promises';`),
      [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11].map(line => `${String(line)} garden/no-test-timers`));
    assert.deepEqual(lint('core/x.test.ts', `await new Promise(done => setImmediate(done));\nawait page.waitForFunction(ready);\nconst slowProgram = 'setTimeout(reply, 300)';\ntest('x', { timeout: 500 }, run);\nglobalThis.setTimeout = fake;\nmock.timers.enable({ apis: ['setTimeout'] });\nconst fakes = { setTimeout: fake };\nconst sandbox = { console, setTimeout };`), [],
      'a turn, a condition, a script for another program, the test timeout, a replaced clock and a timer handed to the code under test are not timers the test waits on');
    const [id, name, term] = [String(listed.ids[0]), String(listed.names[0]), String(listed.terms[0])];
    assert.deepEqual(lint('server/x.ts', `if (id === '${id}') read('variants/projects/${id}/m.json', 'the gantry size', 'gantry-y');\nsay(\`For \${id}, the ${name}\`);`),
      ['1 garden/no-project-names', '1 garden/no-project-names', '2 garden/no-project-names']);
    assert.deepEqual(lint('server/x.ts', `// ${term} kit\nconst ${term.toLowerCase()}Kit = 'seldom';\nconst frame = '${term}';`),
      ['1 garden/no-project-names', '2 garden/no-project-names', '3 garden/no-project-names']);

    // Legacy project module quarantine and test-file neutrality checks.
    assert.deepEqual(lint('core/new-neutral.ts', `import a from './frame-model.js';\nexport { b } from './printer-config.js';\nawait import('./gantry-sizing.js');`),
      ['1 garden/boundaries', '2 garden/boundaries', '3 garden/boundaries']);
    assert.deepEqual(lint('core/project-plugins.ts', `import a from './legacy-project-plugin.js';`), ['1 garden/boundaries']);
    assert.deepEqual(lint('core/config-resolve.ts', `import a from './printer-config.js';`), ['1 garden/boundaries']);
    assert.deepEqual(lint('core/frame-scene.ts', `import a from './frame-model.js';`), ['1 garden/boundaries']);
    const join = (a: string, b: string): string => a + b;
    assert.deepEqual(lint('core/new-neutral.test.ts', `const a = '${join('Isolation ', 'Foot')}';\nconst b = '${join('Mesh ', 'Skirts')}';\nconst c = '${join('v2-', 'base')}';`),
      ['1 garden/no-project-names', '2 garden/no-project-names', '3 garden/no-project-names']);
    assert.deepEqual(lint('tests/server/joins_sample.test.ts', `const ok = '${join('HF', 'SB5')}';\nconst bad = '${join('HF', 'SB5')} ${join('Vo', 'ron')}';`),
      ['2 garden/no-project-names']);
    const testBlock = config.find(block => Array.isArray((block as { files?: unknown[] }).files)
      && ((block as { files: unknown[] }).files).includes('**/*.test.ts')
      && !((block as { files: unknown[] }).files).includes('core/**/*.ts')) as { rules?: Record<string, unknown> } | undefined;
    assert.equal(testBlock?.rules?.['garden/no-project-names'], 'error');
  } finally {
    if (saved === undefined) delete process.env['BUILDER_PROJECT_NAMES'];
    else process.env['BUILDER_PROJECT_NAMES'] = saved;
    fs.rmSync(holder, { recursive: true, force: true });
  }
});

test('a lint report of the same files is reused by a check of another kind, so the baseline comes down without linting again', () => withTemp('builder-check-lint-cache-', async root => {
  const file = path.join(root, 'baseline.json'), cache = path.join(root, 'eslint-cache.json'), linted: string[] = [];
  fs.writeFileSync(file, check.lintBaselineText({ 'core/a.ts': { r1: 3 } }));
  const eslint = (label: string, command: string[]): check.CheckRow => {
    linted.push(label);
    fs.writeFileSync(argument(command, '--output-file'), JSON.stringify(eslintReport({ 'core/a.ts': ['r1'] })));
    return { label, command, ok: false, returnCode: 1, output: '' };
  };
  await withHooks({ run: eslint }, async () => {
    assert.equal((await check.lintCheck('fixture-node', path.join(root, 'eslint.json'), file, [], cache)).ok, true);
    assert.deepEqual(linted, ['ESLint'], 'the affected check lints once');
    assert.ok(fs.existsSync(cache), 'and keeps the report of these files');
    assert.equal(await check.lowerLintBaseline('fixture-node', file, [], cache), 0);
  });
  assert.deepEqual(linted, ['ESLint'], 'lowering the baseline reads that report');
  assert.deepEqual(check.readLintBaseline(file)?.files, { 'core/a.ts': { r1: 1 } });
}));

test('--fail-fast stops at the first failing row and runs none of the rest', async () => {
  const commands: string[][] = [];
  const failing = (label: string, command: string[]): check.CheckRow => {
    commands.push(command);
    return { label, command, ok: label !== 'Repository packaging and privacy', returnCode: label === 'Repository packaging and privacy' ? 1 : 0, output: '' };
  };
  const printed: string[] = [];
  const status = await withFixtureProject(() => withHooks({ run: failing, httpSmoke: async () => true, print: (text: string) => { printed.push(text); } },
    () => check.main(['--quick', '--node', 'fixture-node', '--fail-fast'])));
  assert.equal(status, 1);
  assert.ok(!commands.some(command => command.includes('scripts/typecheck.ts')), 'the build after the failure never starts');
  assert.ok(!commands.some(command => command.includes('scripts/run_js_tests.ts')), 'nor the tests that need it');
  assert.ok(printed.some(line => line.includes('not run: an earlier row failed (--fail-fast)')));
});

async function endingSleeper<T>(marker: string, action: () => Promise<T>): Promise<T> {
  try { return await action(); } finally {
    const pid = fs.existsSync(marker) ? Number(fs.readFileSync(marker, 'utf8')) : 0;
    if (pid) try { process.kill(pid, 'SIGKILL'); } catch { /* it has ended */ }
  }
}

test('--fail-fast also stops a row that is still running when another fails', { timeout: 60_000 }, () => withTemp('builder-check-fail-fast-', async root => {
  const marker = path.join(root, 'pid');
  const sleeper = [process.execPath, '-e', `require('node:fs').writeFileSync(${JSON.stringify(marker)}, String(process.pid)); setInterval(() => {}, 1000)`];
  const late: boolean[] = [];
  const rows = async (label: string, command: string[]): Promise<check.CheckRow> => {
    if (label === 'Current dataset integrity') {
      const row = await original.run(label, sleeper);
      late.push((await original.run('Late row', [process.execPath, '-e', ''])).ok, await original.httpSmoke(process.execPath));
      return row;
    }
    if (label === 'Repository packaging and privacy') {
      while (!fs.existsSync(marker) || !fs.readFileSync(marker, 'utf8')) await new Promise(resolve => setImmediate(resolve));
      return { label, command, ok: false, returnCode: 1, output: '' };
    }
    if (command.some(arg => arg.endsWith('node_modules/eslint/bin/eslint.js'))) fs.writeFileSync(argument(command, '--output-file'), '[]');
    return { label, command, ok: true, returnCode: 0, output: '' };
  };
  await endingSleeper(marker, async () => {
    const status = await withFixtureProject(() => withHooks({ run: rows, httpSmoke: async () => true }, () => check.main(['--quick', '--node', 'fixture-node', '--fail-fast'])));
    assert.equal(status, 1);
    const pid = Number(fs.readFileSync(marker, 'utf8'));
    assert.throws(() => process.kill(pid, 0), /ESRCH/, 'the running row was stopped, not waited for');
    assert.deepEqual(late, [false, false], 'and nothing new starts after the failure, not even inside a row');
  });
}));

test('a check that is told to stop ends the row it runs and starts none of the rest', { timeout: 60_000 }, () => withTemp('builder-check-stop-', async root => {
  const marker = path.join(root, 'pid'), report = path.join(root, 'report.json'), started: string[] = [];
  const sleeper = [process.execPath, '-e', `require('node:fs').writeFileSync(${JSON.stringify(marker)}, String(process.pid)); setInterval(() => {}, 1000)`];
  let release = (): void => undefined;
  const judged = new Promise<void>(resolve => { release = resolve; });
  const rows = async (label: string, command: string[]): Promise<check.CheckRow> => {
    started.push(label);
    if (label === 'Current dataset integrity') {
      const row = await original.run(label, sleeper);
      await judged;
      return row;
    }
    return { label, command, ok: true, returnCode: 0, output: '' };
  };
  await endingSleeper(marker, async () => {
    const status = await withFixtureProject(() => withHooks({ run: rows, httpSmoke: async () => true }, async () => {
      const whole = check.main(['--quick', '--node', 'fixture-node', '--report', report]);
      while (!fs.existsSync(marker) || !fs.readFileSync(marker, 'utf8')) await new Promise(resolve => setImmediate(resolve));
      check.stopChecks('SIGTERM');
      try {
        assert.equal(await original.httpSmoke(process.execPath), false, 'the boot smoke starts no server');
        const late = await original.run('Late row', sleeper);
        assert.equal(late.ok, false, 'a row that starts after the stop does not run');
      } finally { release(); }
      return whole;
    }));
    assert.equal(status, 1);
    const pid = Number(fs.readFileSync(marker, 'utf8'));
    assert.throws(() => process.kill(pid, 0), /ESRCH/, 'the running row is gone and the late one never took its place');
    assert.ok(!started.includes('Strict TypeScript'), 'the build that follows never starts');
    assert.ok(!fs.existsSync(report), 'and a stopped check writes no receipt');
    assert.equal((await original.run('Next row', [process.execPath, '-e', ''])).ok, true, 'the stop ends with that check');
  });
}));
