// The affected-test selection of scripts/check.ts --affected: which tests a change selects and why,
// when it runs every test instead, and how the check and the runner use the selection.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import * as affected from './affected.ts';
import * as check from './check.ts';

const ROOT = path.resolve(import.meta.dirname, '..');

// A small checkout laid out like the repository: a leaf Builder module, a shared core module, a
// geometry module reached by import and through a script a test spawns, a data file a server module
// loads by folder, documentation, an unnamed asset and the Python pipeline.
const FIXTURE: Record<string, string> = {
  'package.json': '{}\n',
  'tsconfig.json': '{}\n',
  'tsconfig.tests.json': '{}\n',
  'scripts/run_js_tests.ts': "const TEST_DIRS = ['core', 'builder', 'scripts', 'tests/server', 'tests/pipeline'];\nconst TEST_SUFFIXES = ['.test.ts'];\nawait import('../server/browser_build.ts');\n",
  'server/browser_build.ts': "import { sleep } from './files.ts';\nexport const build = sleep;\n",
  'server/files.ts': 'export const sleep = 1;\n',
  'NOTES.md': '# Notes\n',
  // A page's import map, and vendored add-ons a test imports through it.
  'app.html': '<script type="importmap">\n{ "imports": { "three": "./three.js", "three/addons/": "./jsm/" } }\n</script>\n',
  'three.js': 'export const REVISION = 1;\n',
  'jsm/loaders/Loader.js': "import { merge } from '../utils/Utils.js';\nexport const load = merge;\n",
  'jsm/utils/Utils.js': "import { REVISION } from 'three';\nexport const merge = REVISION;\n",
  'tests/server/loader.test.ts': "import { load } from 'three/addons/loaders/Loader.js';\nvoid load;\n",
  // A test that scans a list of folders, one of them written as a path.
  'tests/server/scan.test.ts': "for (const folder of ['media', 'assets/brand']) readdirSync(folder);\n",
  'media/clip.webm': 'webm',
  'tests/server/clip.test.ts': "readFileSync('media/clip.webm');\n",
  'docs/notes.md': '# Notes\n',
  // A production module that holds 'docs' as a manifest key and 'notes.ts' as a label, not as files.
  'server/pack.ts': "export const keys = ['docs', 'notes.ts'];\n",
  'tests/server/pack.test.ts': "import { keys } from '../../server/pack.ts';\nvoid keys;\n",
  'server/notes.ts': 'export const notes = 1;\n',
  // A test spawns a root script by its bare name.
  'serve.ts': "import { notes } from './server/notes.ts';\nvoid notes;\n",
  'tests/server/serve.test.ts': "spawnSync(process.execPath, ['serve.ts']);\n",
  // One test reads the page, the other only sets it as the page location, a URL route.
  'page.html': '<link rel="icon" href="/assets/logo.png">\n',
  'tests/server/page.test.ts': "readFileSync(path.join(ROOT, 'page.html'), 'utf8');\n",
  // A server module serves one style sheet from assets/, and a test lists asset folders it scans.
  'assets/site.css': 'body {}\n',
  'server/styles.ts': "export const sheet = path.join(APP_DIR, 'assets', 'site.css');\n",
  'tests/server/styles.test.ts': "import { sheet } from '../../server/styles.ts';\nvoid sheet;\n",
  'tests/server/folders.test.ts': "for (const dir of ['builder', 'fonts']) void dir;\n",
  'fonts/face.woff2': 'font',
  'tests/server/route.test.ts': "globalThis.location = { pathname: '/page.html' };\nconst url = `${base}/page.html?case=${n}`;\n",
  'assets/logo.png': 'png',
  'assets/unused.png': 'png',
  'core/util.ts': '// The geometry lives in server/joins/geometry.ts, named here only in this comment.\nexport const twice = (x: number): number => 2 * x;\n',
  'core/util.test.ts': "import { twice } from './util.js';\nvoid twice;\n",
  'builder/leaf.ts': "import { twice } from '../core/util.js';\nexport const leaf = twice(1);\n",
  'builder/leaf.test.ts': "import { leaf } from './leaf.js';\nvoid leaf;\n",
  'builder/other.ts': 'export const other = 1;\n',
  'builder/other.test.ts': "import { other } from './other.js';\nvoid other;\n",
  'server/joins/geometry.ts': 'export const area = 1;\n',
  'scripts/joins.ts': "import { area } from '../server/joins/geometry.ts';\nconsole.log(area);\n",
  'tests/server/joins_geometry.test.ts': "const geometry = await import('../../server/joins/geometry.ts');\nvoid geometry;\n",
  'tests/server/joins_spawn.test.ts': "import path from 'node:path';\nconst script = path.join(ROOT, 'scripts', 'joins.ts');\nvoid script;\n",
  'server/datasets.ts': "import path from 'node:path';\nexport const read = (name: string, file: string): string => path.join(ROOT, 'variants', name, file);\n",
  'tests/server/datasets.test.ts': "import { read } from '../../server/datasets.ts';\nvoid read;\n",
  'variants/example/parts.json': '{}\n',
  'pipeline/sync.py': 'VALUE = 1\n',
};

function withFixture<T>(action: (root: string) => T): T {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'builder-affected-'));
  try {
    for (const [name, text] of Object.entries(FIXTURE)) {
      fs.mkdirSync(path.dirname(path.join(root, name)), { recursive: true });
      fs.writeFileSync(path.join(root, name), text);
    }
    return action(root);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

function selectIn(root: string, changed: string[]): ReturnType<typeof affected.select> {
  const present = Object.keys(FIXTURE).filter(file => fs.existsSync(path.join(root, file)));
  const graph = affected.buildGraph(root, present, changed.filter(file => !present.includes(file)));
  return affected.select(graph, changed, affected.jsTestFiles(root));
}

const selectedFiles = (selection: ReturnType<typeof affected.select>): string[] => selection.javascript.map(item => item.file);

test('a docs-only change selects no test', () => {
  withFixture(root => {
    const selection = selectIn(root, ['NOTES.md', 'docs/notes.md', 'docs/diagram.png', 'LICENSE']);
    assert.equal(selection.full, null);
    assert.deepEqual(selectedFiles(selection), []);
    assert.deepEqual(affected.affectedCounts({ base: 'b', ...selection }), { selected: 0, total: 15 });
  });
});

test('a leaf Builder module selects only the tests that import it', () => {
  withFixture(root => {
    const selection = selectIn(root, ['builder/leaf.ts']);
    assert.equal(selection.full, null);
    assert.deepEqual(selectedFiles(selection), ['builder/leaf.test.ts']);
    assert.equal(selection.javascript[0]?.reason, 'imports builder/leaf.ts (changed)');
  });
});

test('a shared module selects its importers through the modules between, and says how', () => {
  withFixture(root => {
    const selection = selectIn(root, ['core/util.ts']);
    assert.deepEqual(selectedFiles(selection), ['core/util.test.ts', 'builder/leaf.test.ts']);
    assert.equal(selection.javascript[1]?.reason, 'imports builder/leaf.ts, which imports core/util.ts (changed)');
  });
});

test('a geometry module selects the tests that import it or spawn a script that does, not one that names it in a comment', () => {
  withFixture(root => {
    const selection = selectIn(root, ['server/joins/geometry.ts']);
    assert.equal(selection.full, null);
    assert.deepEqual(selectedFiles(selection), ['tests/server/joins_geometry.test.ts', 'tests/server/joins_spawn.test.ts']);
    assert.equal(selection.javascript[1]?.reason, "names 'scripts/joins.ts' for scripts/joins.ts, which imports server/joins/geometry.ts (changed)");
  });
});

test('a chain follows one name at most', () => {
  withFixture(root => {
    // The spawned script now only names the geometry module, as a message could.
    fs.writeFileSync(path.join(root, 'scripts/joins.ts'), "console.log('see server/joins/geometry.ts');\n");
    const selection = selectIn(root, ['server/joins/geometry.ts']);
    assert.deepEqual(selectedFiles(selection), ['tests/server/joins_geometry.test.ts']);
  });
});

test('a bare word names a file only in a test, and Markdown is not reached by its folder', () => {
  withFixture(root => {
    // server/pack.ts holds 'notes.ts' as a label: it does not reach server/notes.ts, but the test that
    // spawns 'serve.ts' does, through the script's import.
    assert.deepEqual(selectIn(root, ['server/notes.ts']).javascript, [{
      file: 'tests/server/serve.test.ts', reason: "names 'serve.ts' for serve.ts, which imports server/notes.ts (changed)",
    }]);
    // 'docs' in server/pack.ts is a key, not the docs folder.
    assert.deepEqual(selectedFiles(selectIn(root, ['docs/notes.md'])), []);
  });
});

test('in a script a string that starts with / is a URL route, but a path after an interpolation is a file', () => {
  withFixture(root => {
    // route.test.ts names '/page.html' as a location, and `${base}/page.html` after an interpolation.
    assert.deepEqual(selectedFiles(selectIn(root, ['page.html'])), ['tests/server/page.test.ts', 'tests/server/route.test.ts']);
    fs.writeFileSync(path.join(root, 'tests/server/route.test.ts'), "globalThis.location = { pathname: '/page.html' };\n");
    assert.deepEqual(selectIn(root, ['page.html']).javascript, [{ file: 'tests/server/page.test.ts', reason: "names 'page.html' for page.html (changed)" }]);
    // In markup a / path is a file, and the page loads it as a module imports: the test that reads the
    // page reaches the icon it links.
    assert.deepEqual(selectedFiles(selectIn(root, ['assets/logo.png'])), ['tests/server/page.test.ts']);
  });
});

test('a bare specifier resolves through the page import map, and its imports carry on', () => {
  withFixture(root => {
    assert.deepEqual(selectIn(root, ['jsm/loaders/Loader.js']).javascript, [{
      file: 'tests/server/loader.test.ts', reason: 'imports jsm/loaders/Loader.js (changed)',
    }]);
    assert.deepEqual(selectedFiles(selectIn(root, ['jsm/utils/Utils.js'])), ['tests/server/loader.test.ts']);
    assert.equal(selectIn(root, ['three.js']).javascript[0]?.reason,
      'imports jsm/loaders/Loader.js, which imports jsm/utils/Utils.js, which imports three.js (changed)');
    assert.deepEqual([...affected.importMaps(root, ['app.html'])], [['three', 'three.js'], ['three/addons/', 'jsm/']]);
  });
});

test('a list that mixes bare folder names with a path names each folder', () => {
  withFixture(root => {
    // scan.test.ts lists 'media' beside 'assets/brand': nothing joins them into one path.
    assert.deepEqual(selectedFiles(selectIn(root, ['media/clip.webm'])), ['tests/server/clip.test.ts', 'tests/server/scan.test.ts']);
    assert.equal(selectIn(root, ['media/clip.webm']).javascript[1]?.reason, "names the folder 'media' of media/clip.webm (changed)");
  });
});

test('a bare word that heads a joined file path is not a folder name, but a list of bare words is', () => {
  withFixture(root => {
    // server/styles.ts joins 'assets' into assets/site.css only, so it reaches that sheet and not the logo.
    assert.deepEqual(selectIn(root, ['assets/site.css']).javascript, [{
      file: 'tests/server/styles.test.ts', reason: "imports server/styles.ts, which names 'assets/site.css' for assets/site.css (changed)",
    }]);
    assert.deepEqual(selectedFiles(selectIn(root, ['assets/logo.png'])), ['tests/server/page.test.ts', 'tests/server/route.test.ts']);
    assert.deepEqual(selectIn(root, ['fonts/face.woff2']).javascript, [{
      file: 'tests/server/folders.test.ts', reason: "names the folder 'fonts' of fonts/face.woff2 (changed)",
    }]);
  });
});

test('a changed test file selects itself', () => {
  withFixture(root => {
    const selection = selectIn(root, ['builder/other.test.ts']);
    assert.deepEqual(selection.javascript, [{ file: 'builder/other.test.ts', reason: 'changed' }]);
  });
});

test('a shared foundation runs every test and says why', () => {
  withFixture(root => {
    for (const [file, why] of [
      ['package.json', 'package.json is a shared foundation (package.json)'],
      ['tsconfig.tests.json', 'tsconfig.tests.json is a shared foundation (tsconfig*.json)'],
      ['scripts/run_js_tests.ts', 'scripts/run_js_tests.ts is a shared foundation (scripts/run_js_tests.ts)'],
      ['server/files.ts', 'server/files.ts is a shared foundation (imported by scripts/run_js_tests.ts)'],
      ['.github/workflows/checks.yml', '.github/workflows/checks.yml is a shared foundation (.github/**)'],
      ['scripts/ci/plan.ts', 'scripts/ci/plan.ts is a shared foundation (scripts/ci/**)'],
      ['requirements-dev.txt', 'requirements-dev.txt is a shared foundation (requirements*.txt)'],
    ]) {
      const selection = selectIn(root, ['builder/leaf.ts', file ?? '']);
      assert.equal(selection.full, why);
      assert.deepEqual(affected.affectedCounts({ base: 'b', ...selection }), { selected: 15, total: 15 });
    }
  });
  assert.deepEqual(affected.FOUNDATION, ['.github/**', 'scripts/ci/**', 'package.json', 'pnpm-lock.yaml', 'tsconfig*.json', 'eslint.config.js',
    'scripts/run_js_tests.ts', 'scripts/check.ts', 'scripts/affected.ts', 'scripts/cache-step-kernel.ts', 'requirements*.txt']);
});

test('globs: ** spans folders, **/ also matches none, * stays in one segment', () => {
  assert.ok(affected.matches('README.md', ['**/*.md']));
  assert.ok(affected.matches('docs/a/b.md', ['**/*.md']));
  assert.ok(affected.matches('.github/actions/setup/action.yml', ['.github/**']));
  assert.ok(affected.matches('tsconfig.node.json', ['tsconfig*.json']));
  assert.ok(!affected.matches('scripts/ci/x/plan.ts', ['scripts/*.ts']));
  assert.ok(!affected.matches('a/tsconfig.json', ['tsconfig*.json']));
});

test('a data file selects the tests whose modules name its folder', () => {
  withFixture(root => {
    const selection = selectIn(root, ['variants/example/parts.json']);
    assert.equal(selection.full, null);
    assert.deepEqual(selection.javascript, [{
      file: 'tests/server/datasets.test.ts',
      reason: "imports server/datasets.ts, which names the folder 'variants' of variants/example/parts.json (changed)",
    }]);
  });
});

test('a non-code file that nothing names runs every test', () => {
  withFixture(root => {
    const selection = selectIn(root, ['assets/unused.png']);
    assert.equal(selection.full, 'nothing names assets/unused.png, so what reads it cannot be found');
  });
});

test('a deleted module still selects the tests that imported it', () => {
  withFixture(root => {
    fs.rmSync(path.join(root, 'builder/other.ts'));
    const selection = selectIn(root, ['builder/other.ts']);
    assert.deepEqual(selectedFiles(selection), ['builder/other.test.ts']);
  });
});

test('a changed Python file that nothing names selects no test', () => {
  withFixture(root => {
    const selection = selectIn(root, ['pipeline/sync.py']);
    assert.equal(selection.full, null);
    assert.deepEqual(selectedFiles(selection), []);
    assert.deepEqual(affected.affectedCounts({ base: 'b', ...selection }), { selected: 0, total: 15 });
  });
});

test('names: strings, runs of string arguments and compiled names, never comments', () => {
  const text = withoutCommentsNames("// see 'core/a.ts'\nconst a = path.join(ROOT, 'core', 'b.json');\n/* 'core/c.ts' */ import('./d.js');\n");
  assert.ok(text.includes('core/b.json'));
  assert.ok(text.includes('./d.js'));
  assert.ok(!text.includes('core/a.ts'));
  assert.ok(!text.includes('core/c.ts'));
  assert.deepEqual(affected.specifiersIn("import a from './a.js';\nexport * from '../b.ts';\nimport type { C } from './c.ts';\nawait import('./d.js');\n"),
    ['./a.js', '../b.ts', './c.ts', './d.js']);
});

function withoutCommentsNames(text: string): string[] {
  return affected.namesIn(affected.withoutComments(text));
}

test('the selection finds the test files from the runner\'s own lists, and refuses a runner without them', () => {
  const runner = fs.readFileSync(path.join(ROOT, 'scripts', 'run_js_tests.ts'), 'utf8');
  const dirs = /^const TEST_DIRS = \[(.*)\];$/m.exec(runner)?.[1]?.split(',').map(item => item.trim().slice(1, -1)) ?? [];
  assert.ok(dirs.includes('tests/server'));
  const files = affected.jsTestFiles(ROOT);
  assert.ok(files.includes('scripts/affected.test.ts'));
  assert.ok(files.every(file => dirs.includes(path.posix.dirname(file)) && file.endsWith('.test.ts')));
  // In a fixture checkout the lists come from that checkout's runner.
  withFixture(root => {
    assert.deepEqual(affected.jsTestFiles(root), [
      'core/util.test.ts', 'builder/leaf.test.ts', 'builder/other.test.ts', 'tests/server/clip.test.ts', 'tests/server/datasets.test.ts',
      'tests/server/folders.test.ts', 'tests/server/joins_geometry.test.ts', 'tests/server/joins_spawn.test.ts', 'tests/server/loader.test.ts',
      'tests/server/pack.test.ts', 'tests/server/page.test.ts', 'tests/server/route.test.ts', 'tests/server/scan.test.ts',
      'tests/server/serve.test.ts', 'tests/server/styles.test.ts',
    ]);
    fs.writeFileSync(path.join(root, 'scripts', 'run_js_tests.ts'), "const TEST_SUFFIXES = ['.test.ts'];\nconst TEST_DIRS = DIRS;\n");
    assert.throws(() => affected.jsTestFiles(root), /scripts\/run_js_tests\.ts does not declare TEST_DIRS as a list of quoted strings/);
  });
});

// ---------------------------------------------------------------- the changed files

function git(root: string, ...args: string[]): string {
  const result = spawnSync('git', ['-C', root, '-c', 'user.name=Builder', '-c', 'user.email=builder@example.invalid', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout.trim();
}

test('the changed files are those since the merge base, committed or not, and untracked', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'builder-affected-git-'));
  try {
    git(root, 'init', '-q', '-b', 'trunk');
    for (const name of ['a.ts', 'b.ts', 'c.ts', 'gone.ts']) fs.writeFileSync(path.join(root, name), name);
    git(root, 'add', '.');
    git(root, 'commit', '-q', '-m', 'base');
    const base = git(root, 'rev-parse', 'HEAD');
    git(root, 'checkout', '-q', '-b', 'work');
    fs.writeFileSync(path.join(root, 'a.ts'), 'committed');
    fs.rmSync(path.join(root, 'gone.ts'));
    git(root, 'commit', '-q', '-am', 'work');
    // The trunk moves on: its own change is not this branch's.
    git(root, 'checkout', '-q', 'trunk');
    fs.writeFileSync(path.join(root, 'c.ts'), 'trunk');
    git(root, 'commit', '-q', '-am', 'trunk');
    git(root, 'checkout', '-q', 'work');
    fs.writeFileSync(path.join(root, 'b.ts'), 'unstaged');
    fs.writeFileSync(path.join(root, 'new.ts'), 'untracked');
    assert.deepEqual(await affected.changedFiles(root, 'trunk'), { base, changed: ['a.ts', 'b.ts', 'gone.ts', 'new.ts'] });
    await assert.rejects(affected.changedFiles(root, 'no-such-ref'), affected.AffectedError);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------- scripts/check.ts --affected

const original = { ...check.hooks };

async function affectedRun(selection: affected.Selection, argv: string[] = []): Promise<{ code: number; commands: string[][]; lists: string[][]; printed: string[]; labels: string[] }> {
  const commands: string[][] = [];
  const lists: string[][] = [];
  const printed: string[] = [];
  const labels: string[] = [];
  Object.assign(check.hooks, {
    print: (text: string) => printed.push(text),
    selectAffected: () => Promise.resolve(selection),
    httpSmoke: () => Promise.resolve(true),
    run: (label: string, command: string[]): check.CheckRow => {
      commands.push(command);
      labels.push(label);
      const at = command.indexOf('--files-from');
      if (at >= 0) lists.push(fs.readFileSync(command[at + 1] ?? '', 'utf8').trim().split('\n'));
      // The lint ratchet reads ESLint's JSON report: a clean one.
      const report = command.indexOf('--output-file');
      if (report >= 0) fs.writeFileSync(command[report + 1] ?? '', '[]');
      return { label, command, ok: true, returnCode: 0, output: '' };
    },
  });
  try {
    const code = await check.main(['--affected', 'origin/main', '--node', 'node', ...argv]);
    return { code, commands, lists, printed, labels };
  } finally {
    Object.assign(check.hooks, original);
  }
}

const SELECTION: affected.Selection = {
  base: 'a'.repeat(40), changed: ['builder/leaf.ts'], full: null,
  javascript: [{ file: 'builder/leaf.test.ts', reason: 'imports builder/leaf.ts (changed)' }],
  jsTotal: 7,
};

test('--affected runs the always-run rows and only the selected test files, whole', async () => {
  const { code, commands, lists, printed, labels } = await affectedRun(SELECTION);
  assert.equal(code, 0);
  assert.ok(['Repository packaging and privacy', 'Strict TypeScript', 'Node-side TypeScript', 'Test fixture TypeScript', 'ESLint'].every(label => labels.includes(label)));
  const javascript = commands.find(command => command.includes('scripts/run_js_tests.ts'));
  assert.deepEqual(javascript?.slice(1, 4), ['scripts/run_js_tests.ts', '--full', '--files-from']);
  assert.deepEqual(lists, [['builder/leaf.test.ts']]);
  assert.deepEqual(commands.find(command => command.includes('scripts/garden.ts'))?.slice(1), ['scripts/garden.ts', 'check', '--base', 'origin/main']);
  assert.ok(printed.includes('  builder/leaf.test.ts: imports builder/leaf.ts (changed)'));
  assert.equal(printed.filter(line => line.trim() === 'affected: 1 of 7 tests').length, 2);
});

test('--affected with no selected JavaScript test runs no runner and passes the row', async () => {
  const { code, commands, printed } = await affectedRun({ ...SELECTION, javascript: [] });
  assert.equal(code, 0);
  assert.ok(!commands.some(command => command.includes('scripts/run_js_tests.ts')));
  assert.ok(printed.some(line => line.includes('none affected')));
});

test('--affected runs the whole suite on a foundation change', async () => {
  const full = await affectedRun({ ...SELECTION, full: 'package.json is a shared foundation (package.json)' });
  const javascript = full.commands.find(command => command.includes('scripts/run_js_tests.ts'));
  assert.deepEqual(javascript?.slice(1), ['scripts/run_js_tests.ts', '--require-step-kernel', '--full']);
  assert.ok(full.printed.includes('every test runs: package.json is a shared foundation (package.json)'));
});

test('--affected requires the kernel only when its test is selected, and refuses --full and an unknown ref', async () => {
  const kernel = await affectedRun({ ...SELECTION, javascript: [{ file: 'core/step-assembly-kernel.test.ts', reason: 'changed' }] });
  assert.ok(kernel.commands.find(command => command.includes('scripts/run_js_tests.ts'))?.includes('--require-step-kernel'));
  const usage = await affectedRun(SELECTION, ['--full']);
  assert.equal(usage.code, 2);
  const lint = await affectedRun(SELECTION, ['--lower-lint-baseline']);
  assert.equal(lint.code, 2);
  assert.deepEqual(lint.commands, []);
  Object.assign(check.hooks, { print: () => {}, selectAffected: () => Promise.reject(new affected.AffectedError('git merge-base failed')) });
  try {
    assert.equal(await check.main(['--affected', 'no-such-ref', '--node', 'node']), 2);
  } finally {
    Object.assign(check.hooks, original);
  }
});

// ---------------------------------------------------------------- run_js_tests.ts --files-from

test('the runner refuses a list that names no test file or one it does not find', () => {
  const holder = fs.mkdtempSync(path.join(os.tmpdir(), 'builder-affected-list-'));
  try {
    const list = path.join(holder, 'list.txt');
    for (const [text, message] of [['core/not-a-test.ts\n', 'Not a test file this runner finds: core/not-a-test.ts'], ['\n', 'The list names no test file']]) {
      fs.writeFileSync(list, text ?? '');
      const result = spawnSync(process.execPath, ['scripts/run_js_tests.ts', '--files-from', list], { cwd: ROOT, encoding: 'utf8' });
      assert.equal(result.status, 2, result.stderr);
      assert.match(result.stderr, new RegExp(message ?? ''));
    }
    // Repeated: while the runner loaded the whole selector, Node on Windows crashed on this early exit
    // (status 0xC0000409) in most runs instead of exiting 2.
    for (let run = 0; run < 4; run++) {
      const missing = spawnSync(process.execPath, ['scripts/run_js_tests.ts', '--files-from'], { cwd: ROOT, encoding: 'utf8' });
      assert.equal(missing.status, 2);
      assert.match(missing.stderr, /Usage: node scripts\/run_js_tests\.ts/);
    }
  } finally {
    fs.rmSync(holder, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------- --affected --json

test('--json prints the selection as one JSON document and runs nothing', async () => {
  const kernel = { file: affected.STEP_KERNEL_TEST, reason: 'changed' };
  const { code, commands, printed } = await affectedRun({ ...SELECTION, javascript: [...SELECTION.javascript, kernel] }, ['--json']);
  assert.equal(code, 0);
  assert.deepEqual(commands, []);
  assert.equal(printed.length, 1);
  assert.deepEqual(JSON.parse(printed[0] ?? ''), {
    format: 'monolith-affected-tests-v1', base: 'a'.repeat(40), changed: ['builder/leaf.ts'], full: null,
    javascript: [...SELECTION.javascript, kernel], requireStepKernel: true, selected: 2, total: 7,
  });
});

test('--json lists every test file when the selection falls back to the whole suite, and needs --affected', async () => {
  const why = 'package.json is a shared foundation (package.json)';
  const { printed } = await affectedRun({ ...SELECTION, full: why }, ['--json']);
  const document = JSON.parse(printed[0] ?? '') as { javascript: affected.SelectedTest[]; requireStepKernel: boolean };
  assert.deepEqual(document.javascript.map(test => test.file), affected.jsTestFiles(ROOT));
  assert.ok(document.javascript.every(test => test.reason === why));
  assert.equal(document.requireStepKernel, affected.jsTestFiles(ROOT).includes(affected.STEP_KERNEL_TEST));
  Object.assign(check.hooks, { print: () => {} });
  try {
    assert.equal(await check.main(['--json', '--node', 'node']), 2);
  } finally {
    Object.assign(check.hooks, original);
  }
});

test('projectFolderChanges reads only supplied project folders and ignores non-bundle files in them', () => {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'builder-affected-projects-'));
  try {
    const builder = path.join(repo, 'builder'), proj = path.join(repo, 'demo', 'Builder');
    fs.mkdirSync(builder, { recursive: true });
    fs.mkdirSync(path.join(proj, 'model'), { recursive: true });
    fs.writeFileSync(path.join(proj, 'project.json'), JSON.stringify({ format: 'builder-project-v1', id: 'demo', registry: { project: 'demo', seq: 'demo' }, settings: {} }));
    fs.writeFileSync(path.join(proj, 'model', 'manifest.json'), '{}');
    fs.writeFileSync(path.join(proj, 'README.md'), 'initial\n');
    git(repo, 'init', '-q', '-b', 'main');
    git(repo, 'config', 'user.email', 'test@example.com');
    git(repo, 'config', 'user.name', 'Test');
    git(repo, 'add', '.');
    git(repo, 'commit', '-q', '-m', 'base');
    const base = git(repo, 'rev-parse', 'HEAD');
    fs.writeFileSync(path.join(proj, 'model', 'manifest.json'), '{"v":2}');
    fs.writeFileSync(path.join(proj, 'README.md'), 'updated\n');
    assert.deepEqual(affected.projectFolderChanges(builder, [base], []), []);
    assert.deepEqual(affected.projectFolderChanges(builder, [base], [proj]), ['variants/projects/demo/manifest.json']);

    const dotDotProj = path.join(repo, '..dotproj', 'Builder');
    fs.mkdirSync(path.join(dotDotProj, 'model'), { recursive: true });
    fs.writeFileSync(path.join(dotDotProj, 'project.json'), JSON.stringify({ format: 'builder-project-v1', id: 'dotproj', registry: { project: 'dotproj', seq: 'dotproj' }, settings: {} }));
    fs.writeFileSync(path.join(dotDotProj, 'model', 'manifest.json'), '{}');
    git(repo, 'add', '.');
    git(repo, 'commit', '-q', '-m', 'add dotdot proj');
    const base2 = git(repo, 'rev-parse', 'HEAD');
    fs.writeFileSync(path.join(dotDotProj, 'project.json'), JSON.stringify({ format: 'builder-project-v1', id: 'dotproj', registry: { project: 'dotproj', seq: 'dotproj' }, settings: { cfgCameraDir: null } }));
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'builder-affected-outside-'));
    try {
      fs.writeFileSync(path.join(outside, 'project.json'), '{}');
      assert.deepEqual(affected.projectFolderChanges(builder, [base2], [dotDotProj, outside]), ['core/datasets.registry.json', 'variants/_settings/builder.json']);
    } finally {
      fs.rmSync(outside, { recursive: true, force: true });
    }
  } finally {
    fs.rmSync(repo, { recursive: true, force: true });
  }
});

test('importMaps ignores invalid or array maps, moduleCandidates picks longest prefix, and selectAffected runs end-to-end', async () => {
  withFixture(root => {
    fs.writeFileSync(path.join(root, 'bad.html'), '<script type="importmap">{not json}</script><script type="importmap">{"imports":["./a.js"]}</script>');
    fs.writeFileSync(path.join(root, 'multi.html'), '<script type="importmap">{"imports":{"pkg/":"./p1/","pkg/sub/":"./p2/"}}</script>');
    const maps = affected.importMaps(root, ['missing.html', 'bad.html', 'multi.html']);
    assert.deepEqual([...maps], [['pkg/', 'p1/'], ['pkg/sub/', 'p2/']]);
    assert.deepEqual(affected.moduleCandidates('pkg/sub/mod.mjs', 'a.ts', maps), ['p2/mod.mts', 'p2/mod.mjs']);
    assert.deepEqual(affected.moduleCandidates('pkg/other.cjs', 'a.ts', maps), ['p1/other.cts', 'p1/other.cjs']);
    assert.deepEqual(affected.moduleCandidates('./plain', 'core/a.ts', maps), ['core/plain.ts', 'core/plain.mts', 'core/plain.js', 'core/plain.mjs', 'core/plain/index.ts', 'core/plain/index.js']);
    assert.deepEqual(affected.moduleCandidates('unmapped-pkg', 'core/a.ts', maps), []);

    const quotedInsideTemplate = affected.namesIn("const cmd = `run 'core/util.ts' \"/route/ignored\"`;\nconst win = 'core\\\\util.ts?v=1#hash';\n");
    assert.ok(quotedInsideTemplate.includes('core/util.ts'));
    assert.ok(!quotedInsideTemplate.includes('/route/ignored'));
    assert.ok(quotedInsideTemplate.includes('core\\\\util.ts?v=1#hash'));

    fs.writeFileSync(path.join(root, 'core/mod.mts'), 'export const v = 1;\n');
    fs.writeFileSync(path.join(root, 'tests/server/mod.test.ts'), "const p = './assets/logo.png'; const m = 'core/mod.mjs';\nvoid p; void m;\n");
    const allFiles = [...Object.keys(FIXTURE), 'core/mod.mts', 'tests/server/mod.test.ts'];
    const graph = affected.buildGraph(root, allFiles);
    const modSel = affected.select(graph, ['core/mod.mts'], affected.jsTestFiles(root));
    assert.ok(modSel.javascript.some(item => item.file === 'tests/server/mod.test.ts'));
    const logoSel = affected.select(graph, ['assets/logo.png'], affected.jsTestFiles(root));
    assert.ok(logoSel.javascript.some(item => item.file === 'tests/server/mod.test.ts'));
  });

  const gitRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'builder-affected-e2e-'));
  try {
    for (const [name, text] of Object.entries(FIXTURE)) {
      fs.mkdirSync(path.dirname(path.join(gitRoot, name)), { recursive: true });
      fs.writeFileSync(path.join(gitRoot, name), text);
    }
    git(gitRoot, 'init', '-q', '-b', 'trunk');
    git(gitRoot, 'add', '.');
    git(gitRoot, 'commit', '-q', '-m', 'init');
    git(gitRoot, 'checkout', '-q', '-b', 'feature');
    fs.writeFileSync(path.join(gitRoot, 'builder/leaf.ts'), "import { twice } from '../core/util.js';\nexport const leaf = twice(2);\n");
    fs.rmSync(path.join(gitRoot, 'builder/other.ts'));
    const selection = await affected.selectAffected(gitRoot, 'trunk', []);
    assert.equal(selection.full, null);
    assert.deepEqual(selection.changed, ['builder/leaf.ts', 'builder/other.ts']);
    assert.deepEqual(selection.javascript.map(item => item.file), ['builder/leaf.test.ts', 'builder/other.test.ts']);
    const lines = affected.selectionLines(selection);
    assert.ok(lines[0]?.includes(selection.base.slice(0, 12)));
    assert.ok(lines.includes('changed: 2 file(s)'));
    assert.ok(lines.includes('  builder/leaf.ts'));
    assert.ok(lines.some(line => line.includes('affected: 2 of 15 tests')));
  } finally {
    fs.rmSync(gitRoot, { recursive: true, force: true });
  }
});
