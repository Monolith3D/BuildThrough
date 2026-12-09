// The garden check on fixture checkouts: the size ratchet on a growing and a shrinking change.
//
// The base fixture has two weeds: `twice`, which nothing names, and scripts/joins_mcp.ts, which no other file names.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

const ROOT = path.resolve(import.meta.dirname, '..');
const SIZES = { engineSourceLines: 2, commentLines: 0, testFiles: 1, mcpInstructionsBytes: 5, mcpToolListJsonBytes: 2, authoringGuideBytes: 2, rootDocumentsBytes: 6, weeds: 2 };
const BASE = {
  'core/m.ts': `export const half = (n: number): number => n / 2;\nexport const twice = (n: number): number => n * 2;\n`,
  'core/m.test.ts': `import assert from 'node:assert/strict';\nimport test from 'node:test';\nimport { half } from './m.ts';\ntest('half', () => { assert.equal(half(8), 4); });\n`,
  'scripts/run_js_tests.ts': `const TEST_DIRS = ['core'];\nconst TEST_SUFFIXES = ['.test.ts'];\n`,
  'scripts/joins_mcp.ts': `import readline from 'node:readline';\nfor await (const line of readline.createInterface({ input: process.stdin })) {\n  const { id, method } = JSON.parse(line);\n  process.stdout.write(JSON.stringify({ id, result: method === 'initialize' ? { instructions: 'Read.' } : { tools: [] } }) + '\\n');\n}\n`,
  ...Object.fromEntries(['docs/AUTHORING.md', 'README.md', 'AGENTS.md', '.github/CONTRIBUTING.md'].map(file => [file, 'x\n'])),
  'scripts/size-baseline.json': JSON.stringify(SIZES),
};

function git(root: string, ...args: string[]): void {
  const result = spawnSync('git', ['-C', root, '-c', 'user.name=Builder', '-c', 'user.email=builder@example.invalid', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
}

/** Run the garden on a checkout whose `base` branch holds BASE and whose HEAD changes it by `change` (null deletes a file). */
function garden(change: Record<string, string | null>, ...args: string[]): { code: number | null; out: string; sizes: unknown } {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'builder-garden-fixture-'));
  const write = (files: Record<string, string | null>): void => {
    for (const [file, text] of Object.entries(files)) {
      if (text === null) { fs.rmSync(path.join(root, file)); continue; }
      fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
      fs.writeFileSync(path.join(root, file), text);
    }
  };
  try {
    write({ 'package.json': '{ "type": "module", "scripts": { "test": "node scripts/run_js_tests.ts" } }\n', ...BASE });
    git(root, 'init', '-q', '-b', 'base');
    git(root, 'add', '.');
    git(root, 'commit', '-q', '-m', 'Base');
    git(root, 'checkout', '-q', '-b', 'change');
    write(change);
    git(root, 'add', '-A');
    git(root, 'commit', '-q', '--allow-empty', '-m', 'Change the code');
    const result = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'garden.ts'), 'check', '--base', 'base', ...args],
      { encoding: 'utf8', env: { ...process.env, GARDEN_ROOT: root } });
    if (!args.includes('--lower')) assert.equal(spawnSync('git', ['-C', root, 'status', '--porcelain'], { encoding: 'utf8' }).stdout, '', 'the garden leaves the checkout as it was');
    return { code: result.status, out: result.stdout + result.stderr, sizes: JSON.parse(fs.readFileSync(path.join(root, 'scripts', 'size-baseline.json'), 'utf8')) };
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

// More than the allowed small growth: 61 engine lines over 2, 4 test files over 1, 65 bytes of AUTHORING.md over 2. The
// lines and the tests add no weed.
const sixtyOne = Array.from({ length: 61 }, (_, i) => `const n${String(i)} = ${String(i)};\n`).join('');
const aTest = `import './m.ts';\n`;
const fourTests = Object.fromEntries([1, 2, 3, 4].map(i => [`core/n${String(i)}.test.ts`, aTest]));

test('the size ratchet fails growth beyond its allowance, passes one raised in the same commit, and lowers on request', () => {
  assert.equal(garden({}).code, 0);
  const grown = garden({ 'core/m.ts': BASE['core/m.ts'] + sixtyOne, ...fourTests, 'docs/AUTHORING.md': 'x'.repeat(66) + '\n' });
  assert.equal(grown.code, 1, grown.out);
  assert.match(grown.out, /engineSourceLines: 63 of 2, above\ncommentLines: 0 of 0\ntestFiles: 5 of 1, above\n.*authoringGuideBytes: 67 of 2, above\n.*FAIL/s);
  assert.doesNotMatch(grown.out, /^allowed small growth/m);
  assert.equal(garden({ 'core/m.ts': BASE['core/m.ts'] + sixtyOne, 'docs/AUTHORING.md': 'more\n' }, '--lower').code, 1, 'it lowers nothing while a number is beyond its allowance');
  const raised = garden({ 'core/m.ts': BASE['core/m.ts'] + sixtyOne, 'scripts/size-baseline.json': JSON.stringify({ ...SIZES, engineSourceLines: 63 }) });
  assert.equal(raised.code, 0, raised.out);
  assert.match(raised.out, /This change raises engineSourceLines: 2 -> 63/);
  const shrunk = garden({ 'core/m.ts': `export const half = (n: number): number => n / 2;\n`, 'README.md': '' });
  assert.equal(shrunk.code, 0, shrunk.out);
  assert.match(shrunk.out, /can come down: node scripts\/garden.ts check --lower/);
  assert.deepEqual(garden({ 'core/m.ts': `export const half = (n: number): number => n / 2;\n`, 'README.md': '' }, '--lower').sizes, { ...SIZES, engineSourceLines: 1, rootDocumentsBytes: 4, weeds: 1 });
});

test('the size ratchet allows small growth without a raise, prints it, and never raises a number when it lowers', async () => {
  const { sizeAllowance } = await import('./garden.ts');
  assert.deepEqual([['engineSourceLines', 95316], ['testFiles', 507], ['mcpToolListJsonBytes', 81431], ['mcpInstructionsBytes', 2558], ['somethingNew', 1000]]
    .map(([key, baseline]) => sizeAllowance(String(key), Number(baseline))), [60, 3, 814, 64, 0], '60 lines, 3 test files, 1% of a byte measure but at least 64');
  // 60 engine lines, 3 test files and 64 bytes over the committed numbers: each at its limit.
  const change = { 'core/m.ts': BASE['core/m.ts'] + sixtyOne.split('\n').slice(1).join('\n'), 'core/n1.test.ts': aTest, 'core/n2.test.ts': aTest, 'core/n3.test.ts': aTest, 'docs/AUTHORING.md': 'x'.repeat(65) + '\n' };
  const allowed = garden(change);
  assert.equal(allowed.code, 0, allowed.out);
  assert.match(allowed.out, /^allowed small growth: engineSourceLines \+60 \(limit 60\)$/m);
  assert.match(allowed.out, /^allowed small growth: testFiles \+3 \(limit 3\)$/m);
  assert.match(allowed.out, /^allowed small growth: authoringGuideBytes \+64 \(limit 64\)$/m);
  assert.doesNotMatch(allowed.out, /above|FAIL/);
  const lowered = garden({ ...change, 'README.md': '' }, '--lower');
  assert.equal(lowered.code, 0, lowered.out);
  assert.deepEqual(lowered.sizes, { ...SIZES, rootDocumentsBytes: 4 }, 'grown numbers keep their committed value, shrunk ones come down');
});

test('the size ratchet allows no new weed: one more lead fails, the same one raised in its commit passes', () => {
  const thrice = { 'core/m.ts': BASE['core/m.ts'] + `export const thrice = (n: number): number => n * 3;\n` };
  const grown = garden(thrice);
  assert.equal(grown.code, 1, grown.out);
  assert.match(grown.out, /^weeds: 3 of 2, above$/m);
  assert.match(grown.out, /FAIL: above scripts\/size-baseline.json/);
  const raised = garden({ ...thrice, 'scripts/size-baseline.json': JSON.stringify({ ...SIZES, weeds: 3 }) });
  assert.equal(raised.code, 0, raised.out);
  assert.match(raised.out, /This change raises weeds: 2 -> 3/);
});

test('the size ratchet blocks new comment lines while ignoring URLs, regexes, and template strings', () => {
  const urlAndRegex = {
    'core/m.ts': BASE['core/m.ts'] + `const url = 'https://example.com//not-a-comment';\nconst re = /\\/\\//;\nconst tpl = \`prefix \${url}//still-not-a-comment\`;\nvoid [re, tpl];\n`,
  };
  assert.equal(garden(urlAndRegex).code, 0, 'URLs, regexes, and template strings do not count as comment lines');
  const commented = { 'core/m.ts': BASE['core/m.ts'] + `// noisy narration\n` };
  const grown = garden(commented);
  assert.equal(grown.code, 1, grown.out);
  assert.match(grown.out, /^commentLines: 1 of 0, above$/m);
  assert.match(grown.out, /FAIL: above scripts\/size-baseline.json/);
  const blockComment = { 'core/m.ts': BASE['core/m.ts'] + `function empty(): void { /* hidden */\n}\nvoid empty;\n` };
  const blockGrown = garden(blockComment);
  assert.equal(blockGrown.code, 1, blockGrown.out);
  assert.match(blockGrown.out, /^commentLines: 1 of 0, above$/m);
});

test('the weed list names unnamed files and exports, subjectless tests and old branches with work the trunk lacks', async () => {
  const { weeds } = await import('./garden.ts');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'builder-garden-weeds-'));
  try {
    const files: Record<string, string> = {
      'core/a.ts': `export const used = 1;\nexport const unused = 2;\nexport const inner = 3;\nconsole.log(inner);\n`,
      'core/b.ts': `import { used } from './a.js';\nconsole.log(used);\n`,
      'scripts/lone.ts': `console.log('alone');\n`,
      'core/a.test.ts': `import './a.js';\nimport './b.js';\n`,
      'core/gone.test.ts': `import { x } from './gone.js';\n`,
    };
    for (const [file, text] of Object.entries(files)) {
      fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
      fs.writeFileSync(path.join(root, file), text);
    }
    git(root, 'init', '-q', '-b', 'main');
    git(root, 'add', '.');
    git(root, 'commit', '-q', '-m', 'Base');
    git(root, 'update-ref', 'refs/remotes/origin/main', 'HEAD');
    const old = spawnSync('git', ['-C', root, '-c', 'user.name=Builder', '-c', 'user.email=builder@example.invalid', '-c', 'commit.gpgsign=false', 'commit', '-q', '--allow-empty', '-m', 'Old'],
      { encoding: 'utf8', env: { ...process.env, GIT_COMMITTER_DATE: '2026-01-01T00:00:00Z' } });
    assert.equal(old.status, 0, old.stderr);
    git(root, 'update-ref', 'refs/remotes/origin/feat/old', 'HEAD');
    assert.deepEqual(weeds(root, Date.parse('2026-01-10T00:00:00Z') / 1000), [
      'export core/a.ts unused: nothing names it',
      'file scripts/lone.ts: no other file names it',
      'test core/gone.test.ts: names no path there is besides tests',
    ]);
    assert.deepEqual(weeds(root, Date.parse('2026-02-01T00:00:00Z') / 1000).filter(line => line.startsWith('branch')), ['branch origin/feat/old: 1 commit(s) not on main, last 2026-01-01']);
    assert.deepEqual(weeds(root, Date.parse('2026-02-01T00:00:00Z') / 1000, false).filter(line => line.startsWith('branch')), [], 'the ratchet counts no branch');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
