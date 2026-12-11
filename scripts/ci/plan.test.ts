// What the CI plan runs for a change (scripts/ci/plan.ts). The checks job runs this file:
// node --test 'scripts/ci/*.test.ts'
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { affectedSelection, changedFiles, globExpression, main, outputs, plan, summary, WINDOWS_ONLY } from './plan.ts';
import * as affected from '../affected.ts';

// No test file is Windows-only today, so these cases hold one fixture file in the list.
WINDOWS_ONLY['builder/ui-primitives.computed.test.ts'] = 'a fixture reason';

/** A throwaway checkout with these test files and their contents. */
function fixture(files: Record<string, string>): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ci-plan-'));
  for (const [file, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    fs.writeFileSync(path.join(root, file), text);
  }
  return root;
}

const TESTS = {
  // The selector finds the test files by the runner's own lists.
  'scripts/run_js_tests.ts': "const TEST_DIRS = ['core', 'builder', 'scripts', 'tests/server', 'tests/pipeline'];\nconst TEST_SUFFIXES = ['.test.ts'];\n",
  'core/a.test.ts': "import x from './a.ts';",
  'builder/b.test.ts': "import { chromium } from 'playwright';",
  'builder/ui-primitives.computed.test.ts': '// system font pixel sizes',
  'tests/server/joins.test.ts': 'const cli = process.env.SOLIDCRAFT_CLI;',
  'tests/server/lan_companion.test.ts': "import { companion } from '../../server/lan.ts';",
  'tests/pipeline/package.test.ts': "const SLOW = { skip: FULL ? false : 'full only: a slow case' };",
  // Mentions a full-only skip only inside a fixture string: no full-only cases of its own.
  'tests/pipeline/runner.test.ts': "write(\"test('x', { skip: full ? false : 'full only: y' }, () => {});\");",
};
const ALL = Object.keys(TESTS).filter(file => file.endsWith('.test.ts'));
const LINUX = ALL.filter(file => file !== 'builder/ui-primitives.computed.test.ts');
const ROOT = fixture(TESTS);

type Affected = ReturnType<typeof affectedSelection>;
// The selector's answer when the change reaches no test.
const NOTHING: Affected = { full: null, javascript: [] };
const pr = (changed: string[], affected: Affected = NOTHING) =>
  plan({ event: 'pull_request', base: 'b' }, ROOT, { changedFiles: () => changed, affectedSelection: () => affected });
const out = (result: ReturnType<typeof plan>): Record<string, string> =>
  Object.fromEntries(outputs(result, ROOT).map(line => [line.slice(0, line.indexOf('=')), line.slice(line.indexOf('=') + 1)]));

test('globs: ** spans folders, * stays in one, **/ also matches the root', () => {
  assert.ok(globExpression('server/**').test('server/joins/api.ts'));
  assert.ok(globExpression('**/*.md').test('README.md'));
  assert.ok(globExpression('**/*.md').test('docs/a/b.md'));
  assert.ok(globExpression('scripts/*.ts').test('scripts/x.ts'));
  assert.ok(!globExpression('scripts/*.ts').test('scripts/ci/x.ts'));
  assert.ok(globExpression('tsconfig*.json').test('tsconfig.node.json'));
  assert.ok(!globExpression('tsconfig*.json').test('a/tsconfig.json'));
});

test('nightly and manual runs check everything, the native and Windows-only tests on Windows', () => {
  for (const event of ['schedule', 'workflow_dispatch']) {
    const result = out(plan({ event, base: null }, ROOT, { changedFiles: () => [], affectedSelection: () => NOTHING }));
    assert.equal(result['mode'], 'full');
    assert.equal(result['tests'], LINUX.join(' '));
    assert.equal(result['windows_files'], 'builder/ui-primitives.computed.test.ts tests/server/joins.test.ts');
    assert.equal(result['packaging'], 'true');
    // The file with full-only cases, not the one that only names them in a fixture.
    assert.equal(result['full_files'], 'tests/pipeline/package.test.ts');
    assert.equal(result['garden'], 'false');
  }
});

test('a pull request never runs on Windows, and documentation the selector reaches nothing from runs no test', () => {
  const docs = out(pr(['README.md', 'docs/system-map.md']));
  assert.deepEqual([docs['tests'], docs['packaging'], docs['windows_files'], docs['browser'], docs['garden']], ['', 'false', '', 'false', 'true']);
  const queued = (changed: string[]) => out(plan({ event: 'merge_group', base: 'b' }, ROOT, { changedFiles: () => changed, affectedSelection: () => NOTHING }));
  assert.deepEqual(queued(['README.md']), docs, 'the merge queue plans a change as its pull request did');
  assert.deepEqual(queued(['server/joins/solidcraft.ts']), out(pr(['server/joins/solidcraft.ts'])));
  const code = out(pr(['server/joins/solidcraft.ts']));
  assert.equal(code['windows_files'], '');
});

test('a change the selector cannot follow runs every Linux test', () => {
  const why = 'nothing names builder/island.png, so what reads it cannot be found';
  const result = out(pr(['builder/island.png'], { full: why, javascript: [] }));
  assert.equal(result['tests'], LINUX.join(' '));
  assert.equal(result['browser'], 'true');
  // As a foundation change does, it also runs packaging.
  assert.deepEqual([result['packaging'], result['full_files']], ['true', 'tests/pipeline/package.test.ts']);
});

test('a change to how the checks run checks everything', () => {
  for (const file of ['.github/workflows/checks.yml', 'scripts/ci/plan.ts', 'pnpm-lock.yaml', 'scripts/cache-step-kernel.ts', 'scripts/ci/requirements.txt']) {
    const result = out(pr([file]));
    assert.equal(result['tests'], LINUX.join(' '), file);
    assert.equal(result['packaging'], 'true', file);
  }
});

test('what is packaged, and a test with full-only cases, run packaging with --full', () => {
  for (const file of ['pipeline/package_builder_deploy.ts', 'variants/projects/sample/shared.glb', 'core/datasets.registry.json',
    'scripts/builder-runtime-closure.ts', 'tests/pipeline/package.test.ts']) {
    const result = out(pr([file]));
    assert.equal(result['packaging'], 'true', file);
    assert.equal(result['full_files'], 'tests/pipeline/package.test.ts', file);
  }
  assert.equal(out(pr(['tests/pipeline/runner.test.ts']))['packaging'], 'false');
  // The release package needs a project to bundle: the registry lists one, or the step has nothing to make.
  const listed = fixture({ ...TESTS, 'core/datasets.registry.json': JSON.stringify({ schemaVersion: 3, datasets: { demo: {} } }) });
  const empty = fixture({ ...TESTS, 'core/datasets.registry.json': JSON.stringify({ schemaVersion: 3, datasets: {} }) });
  try {
    const reaching = pr(['pipeline/package_builder_deploy.ts']);
    assert.ok(outputs(reaching, listed).includes('release=true'));
    assert.ok(outputs(reaching, empty).includes('release=false'));
    assert.ok(outputs(pr(['README.md']), listed).includes('release=false'), 'a run that packages nothing makes no release package');
  } finally { for (const root of [listed, empty]) fs.rmSync(root, { recursive: true, force: true }); }
  assert.equal(out(pr(['core/a.ts']))['full_files'], '');
});

test('with the selector, its selection narrows the tests', () => {
  const narrow = pr(['core/x.ts'], { full: null, javascript: [{ file: 'core/a.test.ts', reason: 'imports it' }] });
  assert.equal(narrow.selector, 'scripts/check.ts --affected');
  assert.deepEqual([out(narrow)['tests'], out(narrow)['browser']], ['core/a.test.ts', 'false']);
  const none = pr(['core/unused.ts']);
  assert.equal(out(none)['tests'], '');
  // A selected test with full-only cases runs packaging, since the test step skips those cases.
  const packaged = pr(['core/x.ts'], { full: null, javascript: [{ file: 'tests/pipeline/package.test.ts', reason: 'imports it' }] });
  assert.equal(packaged.packaging, 'tests/pipeline/package.test.ts has full-only cases');
  // A selected Windows-only test stays off the Linux run.
  const windows = pr(['builder/ui.ts'], { full: null, javascript: [{ file: 'builder/ui-primitives.computed.test.ts', reason: 'imports it' }] });
  assert.equal(out(windows)['tests'], '');
  const companion = pr(['server/lan.ts'], { full: null, javascript: [{ file: 'tests/server/lan_companion.test.ts', reason: 'imports it' }] });
  assert.equal(out(companion)['tests'], 'tests/server/lan_companion.test.ts');
  const every = pr(['core/x.ts'], { full: 'a shared foundation changed', javascript: [] });
  assert.equal(out(every)['tests'], LINUX.join(' '));
});

test('Chromium follows indirect browser imports without widening the selected tests', () => {
  for (const load of ["export { chromium } from 'playwright';", 'export async function launch() { return import("playwright"); }', "const browser = require('playwright');"]) {
    const root = fixture({
      ...TESTS,
      'tests/server/indirect.test.ts': "import { launch } from './helpers/entry.js';",
      'tests/server/helpers/entry.ts': "export * from './browser.ts'; import './cycle.ts';",
      'tests/server/helpers/cycle.ts': "import './entry.ts';",
      'tests/server/helpers/browser.ts': load,
      'tests/server/plain.test.ts': "import './helpers/plain.ts'; // import('playwright') is only a comment",
      'tests/server/helpers/plain.ts': 'export const value = 1;',
    });
    try {
      const selected = { ...pr([]), tests: ['tests/server/indirect.test.ts'], full: [] };
      assert.ok(outputs(selected, root).includes('browser=true'));
      assert.deepEqual(selected.tests, ['tests/server/indirect.test.ts']);
      assert.ok(outputs({ ...selected, tests: ['tests/server/plain.test.ts'] }, root).includes('browser=false'));
      assert.ok(outputs({ ...selected, tests: [], full: selected.tests }, root).includes('browser=true'));
      assert.ok(outputs({ ...selected, tests: [], full: [] }, root).includes('browser=false'));
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
  }
});

test('the summary names each step and why', () => {
  const text = summary(pr(['builder/x.png'], { full: 'nothing names builder/x.png', javascript: [] }));
  assert.match(text, /\| JavaScript tests \| 6 file\(s\) \| selected by every test \|/);
  assert.match(text, /\| Packaging, with --full \| yes \| nothing names builder\/x\.png \|/);
  assert.match(text, /\| Native geometry and Windows-only tests, Windows \| no \| nightly only \|/);
  assert.match(text, /\| Garden: the size ratchet \| yes \| every pull request \|/);
  assert.match(text, /`builder\/ui-primitives\.computed\.test\.ts` runs only on Windows/);
  assert.doesNotMatch(text, /lan_companion.*runs only on Windows/);
});

test('the plan and a local --affected run share one foundation list and test discovery', () => {
  for (const file of ['.github/workflows/checks.yml', 'scripts/ci/plan.ts', 'eslint.config.js', 'scripts/ci/requirements.txt', 'scripts/affected.ts']) {
    assert.ok(affected.matches(file, affected.FOUNDATION), file);
    assert.equal(out(pr([file]))['tests'], LINUX.join(' '), file);
  }
  assert.deepEqual(affected.jsTestFiles(ROOT), ALL);
});

test('inline full-only test skips (including core/build-scope.test.ts) are discovered for full-only runs', () => {
  const inlineRoot = fixture({
    ...TESTS,
    'core/inline-full.test.ts': "test('slow inline',{skip:process.argv.includes('--full')?false:'full only: inline skip'},()=>{});",
  });
  try {
    const scheduled = plan({ event: 'schedule', base: null }, inlineRoot, { changedFiles: () => [], affectedSelection: () => NOTHING });
    assert.ok(scheduled.full.includes('core/inline-full.test.ts'), 'inline skip expression must be discovered');
    assert.ok(scheduled.full.includes('tests/pipeline/package.test.ts'));
    assert.ok(!scheduled.full.includes('tests/pipeline/runner.test.ts'), 'fixture string inside write(...) must not match');
    const selectedPr = plan({ event: 'pull_request', base: 'b' }, inlineRoot, {
      changedFiles: () => ['core/inline-full.test.ts'],
      affectedSelection: () => NOTHING,
    });
    assert.equal(selectedPr.packaging, 'core/inline-full.test.ts has full-only cases');
  } finally {
    fs.rmSync(inlineRoot, { recursive: true, force: true });
  }
  const realFull = plan({ event: 'schedule', base: null });
  assert.ok(realFull.full.includes('tests/pipeline/package_builder_deploy.test.ts'), 'tests/pipeline/package_builder_deploy.test.ts must be included in full-only CI runs');
});

test('changedFiles, summary branches, pull_request without base, and CLI main', () => {
  // pull_request without base falls back to full mode.
  const noBase = plan({ event: 'pull_request', base: null }, ROOT, { changedFiles: () => [], affectedSelection: () => NOTHING });
  assert.equal(noBase.mode, 'full');
  assert.equal(noBase.garden, false);
  assert.match(noBase.reason, /pull_request run checks everything/);

  // summary renders no-tests, no-packaging, nightly windows, and no-changed-files branches.
  const emptyPr = summary(pr(['README.md']));
  assert.match(emptyPr, /<details><summary>1 changed file\(s\)<\/summary>/);
  assert.match(emptyPr, /\| JavaScript tests \| no \| none reached by this change \|/);
  assert.match(emptyPr, /\| Packaging, with --full \| no \| not reached by this change \|/);
  const fullSummary = summary(noBase);
  assert.doesNotMatch(fullSummary, /<details>/);
  assert.match(fullSummary, /\| Native geometry and Windows-only tests, Windows \| 2 file\(s\) \| the nightly run \|/);
  assert.match(fullSummary, /\| Garden: the size ratchet \| no \| pull requests only \|/);

  // changedFiles reads real git diff relative to root and throws on invalid refs.
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'ci-plan-git-'));
  try {
    const git = (...args: string[]): void => {
      const r = spawnSync('git', ['-C', repo, ...args], { encoding: 'utf8', windowsHide: true });
      assert.equal(r.status, 0, `${args.join(' ')}: ${r.stderr}`);
    };
    git('init', '--quiet');
    git('config', 'user.email', 'test@example.invalid');
    git('config', 'user.name', 'Test');
    fs.writeFileSync(path.join(repo, 'a.txt'), 'v1\n');
    git('add', 'a.txt');
    git('commit', '-q', '-m', 'base');
    const baseSha = spawnSync('git', ['-C', repo, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).stdout.trim();
    fs.writeFileSync(path.join(repo, 'b.txt'), 'v2\n');
    git('add', 'b.txt');
    git('commit', '-q', '-m', 'head');
    assert.deepEqual(changedFiles(repo, baseSha), ['b.txt']);
    assert.throws(() => changedFiles(repo, 'nonexistent-ref-xyz'), /git diff .* failed/);
    assert.throws(() => affectedSelection(repo, baseSha), /scripts\/check\.ts --affected failed/);
  } finally {
    fs.rmSync(repo, { recursive: true, force: true });
  }

  // CLI main validates --event and writes outputs and summary to GITHUB_OUTPUT / GITHUB_STEP_SUMMARY or stdout.
  const tmpOut = fs.mkdtempSync(path.join(os.tmpdir(), 'ci-plan-main-'));
  const savedOut = process.env['GITHUB_OUTPUT'], savedSum = process.env['GITHUB_STEP_SUMMARY'];
  const savedStderrWrite = process.stderr.write.bind(process.stderr);
  const savedStdoutWrite = process.stdout.write.bind(process.stdout);
  try {
    let stderrText = '';
    process.stderr.write = (chunk: string) => { stderrText += String(chunk); return true; };
    assert.equal(main([]), 2);
    assert.match(stderrText, /Usage: node scripts\/ci\/plan\.ts/);

    const outFile = path.join(tmpOut, 'out.txt');
    const sumFile = path.join(tmpOut, 'sum.md');
    process.env['GITHUB_OUTPUT'] = outFile;
    process.env['GITHUB_STEP_SUMMARY'] = sumFile;
    assert.equal(main(['--event', 'schedule']), 0);
    assert.match(fs.readFileSync(outFile, 'utf8'), /mode=full/);
    assert.match(fs.readFileSync(sumFile, 'utf8'), /### What this run checks/);

    delete process.env['GITHUB_OUTPUT'];
    delete process.env['GITHUB_STEP_SUMMARY'];
    let stdoutText = '';
    process.stdout.write = (chunk: string) => { stdoutText += String(chunk); return true; };
    assert.equal(main(['--event', 'workflow_dispatch']), 0);
    assert.match(stdoutText, /mode=full/);
    assert.match(stdoutText, /### What this run checks/);
  } finally {
    process.stderr.write = savedStderrWrite;
    process.stdout.write = savedStdoutWrite;
    if (savedOut === undefined) delete process.env['GITHUB_OUTPUT']; else process.env['GITHUB_OUTPUT'] = savedOut;
    if (savedSum === undefined) delete process.env['GITHUB_STEP_SUMMARY']; else process.env['GITHUB_STEP_SUMMARY'] = savedSum;
    fs.rmSync(tmpOut, { recursive: true, force: true });
  }
});
