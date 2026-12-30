// The browser runtime is compiled, not committed (server/browser_build.ts).
// The dev server serves each compiled module as tsc emits it, compiles a
// changed .ts on the next request, keeps a broken file's last output, and the
// packager builds strictly.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { threePackageFile } from '../../pipeline/three_package.ts';
import * as browserBuild from '../../server/browser_build.ts';
import { must } from '../../server/checked.ts';
import { APP_DIR } from '../../server/studio_app.ts';
import { serveApp } from './http.support.ts';

const typescript = createRequire(path.join(APP_DIR, 'package.json'))('typescript') as ReturnType<typeof browserBuild.browserBuildHooks.loadTypeScript>;
const savedLoad = browserBuild.browserBuildHooks.loadTypeScript;
let project = '';

// The Builder's own compiler options, over a two-module project in a temp folder.
function writeProject(root: string, include = ['src/**/*.ts']): void {
  const config = JSON.parse(fs.readFileSync(path.join(APP_DIR, 'tsconfig.json'), 'utf8')) as { compilerOptions: Record<string, unknown> };
  // The Builder's path aliases point into its own types folder.
  const options = Object.fromEntries(Object.entries(config.compilerOptions).filter(([name]) => name !== 'paths'));
  fs.writeFileSync(path.join(root, 'tsconfig.json'), JSON.stringify({ compilerOptions: options, include, exclude: ['**/*.test.ts'] }));
  fs.mkdirSync(path.join(root, 'src'));
  fs.writeFileSync(path.join(root, 'src', 'a.ts'), "import { twice } from './b.ts';\nexport const four: number = twice(2);\n");
  fs.writeFileSync(path.join(root, 'src', 'b.ts'), 'export function twice(value: number): number {\n  return value * 2;\n}\n');
  fs.writeFileSync(path.join(root, 'src', 'b.test.ts'), 'export {};\n');
}

function read(file: string): string {
  return must(browserBuild.browserOutput(project, file), file)
}

// A later write must carry a later mtime even on a coarse clock.
function touchLater(file: string, text: string): void {
  const target = path.join(project, file);
  const before = fs.statSync(target).mtimeMs;
  fs.writeFileSync(target, text);
  const later = new Date(Math.max(Date.now(), before + 2000));
  fs.utimesSync(target, later, later);
}

before(() => {
  browserBuild.browserBuildHooks.loadTypeScript = () => typescript;
  project = fs.mkdtempSync(path.join(os.tmpdir(), 'builder-browser-build-'));
  writeProject(project);
});

after(() => {
  browserBuild.browserBuildHooks.loadTypeScript = savedLoad;
  browserBuild.forget(project);
  fs.rmSync(project, { recursive: true, force: true });
});

test('only a program source has compiled output', () => {
  assert.equal(browserBuild.outputSource(project, 'src/a.js'), path.join(project, 'src', 'a.ts'));
  assert.equal(browserBuild.outputSource(project, 'src/a.js.map'), path.join(project, 'src', 'a.ts'));
  assert.equal(browserBuild.outputSource(project, 'src/b.test.js'), null, 'tests are excluded from the program');
  assert.equal(browserBuild.outputSource(project, 'src/c.js'), null, 'no source');
  assert.equal(browserBuild.outputSource(project, 'src/a.css'), null);
  assert.equal(browserBuild.outputSource(project, '../outside.js'), null);
  assert.equal(browserBuild.ensureOutput(project, 'src/c.js'), null);
});

test('a requested module matches the package emit without writing to the source directory', () => {
  assert.deepEqual(browserBuild.ensureOutput(project, 'src/a.js'), { source: path.join(project, 'src', 'a.ts'), error: null });
  const whole = browserBuild.emitProgram(project);
  assert.equal(whole.size, 4, 'a and b, each a .js and a .js.map');
  assert.equal(read('src/a.js'), whole.get(path.join(project, 'src', 'a.js')));
  assert.equal(read('src/a.js.map'), whole.get(path.join(project, 'src', 'a.js.map')));
  assert.ok(!fs.existsSync(path.join(project, 'src', 'b.js')), 'nothing is compiled that nobody asked for');
  assert.equal(browserBuild.ensureOutput(project, 'src/a.js.map')?.error, null)
  assert.ok(!fs.existsSync(path.join(project, 'src/a.js')))
  assert.ok(!fs.existsSync(path.join(project, 'src/a.js.map')))
  assert.match(read('src/a.js'), /from '.\/b.js'/)
})

test('a changed source is compiled on the next request', () => {
  touchLater('src/b.ts', 'export function twice(value: number): number {\n  return value + value;\n}\n');
  assert.equal(browserBuild.ensureOutput(project, 'src/b.js')?.error, null);
  assert.match(read('src/b.js'), /return value \+ value;/);
  assert.equal(read('src/b.js'), browserBuild.emitProgram(project).get(path.join(project, 'src', 'b.js')));
});

test('a source with an error keeps its last output and reports the diagnostics', () => {
  const good = read('src/a.js');
  touchLater('src/a.ts', "import { twice } from './b.ts';\nexport const four: string = twice(2);\n");
  const state = browserBuild.ensureOutput(project, 'src/a.js');
  assert.match(state?.error ?? '', /TS2322/);
  assert.equal(read('src/a.js'), good, 'noEmitOnError: nothing is written');
  const report = browserBuild.refresh(project);
  assert.deepEqual(Object.keys(report.failed), ['src/a.ts']);
  assert.throws(() => browserBuild.emitProgram(project), /TS2322/, 'the packager build is strict');
  touchLater('src/a.ts', "import { twice } from './b.ts';\nexport const four: number = twice(2) + 0;\n");
  assert.equal(browserBuild.ensureOutput(project, 'src/a.js')?.error, null);
  assert.match(read('src/a.js'), /twice\(2\) \+ 0/);
});

test('a warm server discovers an imported source before its first direct request', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'builder-new-import-'))
  try {
    writeProject(root)
    assert.equal(browserBuild.ensureOutput(root, 'src/a.js')?.error, null)
    fs.writeFileSync(path.join(root, 'src/c.ts'), "export { twice } from './b.ts'\n")
    fs.writeFileSync(path.join(root, 'src/a.ts'), "export { twice } from './c.ts'\n")
    assert.equal(browserBuild.ensureOutput(root, 'src/a.js')?.error, null)
    assert.equal(browserBuild.ensureOutput(root, 'src/c.js')?.error, null)
    assert.match(browserBuild.browserOutput(root, 'src/c.js') ?? '', /from '.\/b.js'/)
    assert.deepEqual(browserBuild.refresh(root).failed, {})
    assert.equal(browserBuild.emitProgram(root).get(path.join(root, 'src/c.js')), browserBuild.browserOutput(root, 'src/c.js'))
  } finally {
    browserBuild.forget(root)
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('a source added later joins the program, and refresh builds what is out of date', () => {
  fs.writeFileSync(path.join(project, 'src', 'c.ts'), 'export const c = 3;\n');
  const report = browserBuild.refresh(project);
  assert.deepEqual(report.failed, {});
  assert.equal(report.emitted, 1)
  assert.equal(browserBuild.refresh(project).emitted, 0)
  assert.equal(report.sources, 3)
})

test('deleting a source drops both outputs and ignores stale siblings', () => {
  const script = path.join(project, 'src/c.js')
  fs.writeFileSync(script, 'stale')
  const modified = fs.statSync(script, { bigint: true }).mtimeNs
  fs.rmSync(path.join(project, 'src/c.ts'))
  assert.equal(browserBuild.ensureOutput(project, 'src/c.js'), null)
  assert.equal(browserBuild.browserOutput(project, 'src/c.js'), undefined)
  assert.equal(browserBuild.browserOutput(project, 'src/c.js.map'), undefined)
  assert.equal(fs.statSync(script, { bigint: true }).mtimeNs, modified)
})

test('the dev server serves a browser module and its map exactly as tsc emits them', async () => {
  browserBuild.forget(APP_DIR)
  const served = await serveApp()
  try {
    const first = 'assets/monolith-ui-primitives.js'
    const cold = await served.request('GET', '/' + first)
    assert.equal(cold.status, 200, first)
    const emitted = browserBuild.emitProgram(APP_DIR)
    assert.equal(cold.body.toString('utf8'), emitted.get(path.join(APP_DIR, first)))
    for (const rel of ['core/state.js', 'core/state.js.map', 'assets/monolith-ui-primitives.js', 'builder/app.js']) {
      const reply = await served.request('GET', '/' + rel);
      assert.equal(reply.status, 200, rel);
      const expected = emitted.get(path.join(APP_DIR, ...rel.split('/')));
      assert.ok(expected !== undefined, `${rel} is compiled output`);
      assert.equal(reply.body.toString('utf8'), expected, `${rel} is tsc's emit`);
      assert.equal(reply.headers['content-length'], String(Buffer.byteLength(expected)), rel);
    }
    const script = await served.request('GET', '/core/state.js');
    assert.match(String(script.headers['content-type']), /javascript/);
    const vendored = await served.request('GET', '/vendor/three/three.module.js');
    assert.equal(vendored.status, 200);
    assert.ok(vendored.body.equals(fs.readFileSync(must(threePackageFile('vendor/three/three.module.js'), 'three'))), 'Three.js is served from the installed package');
    assert.equal((await served.request('GET', '/vendor/three/package.json')).status, 404, 'only the named package files are served');
  } finally {
    await served.close();
  }
});

test('a dependency edit rechecks an unchanged consumer and recovery does not rewrite it', () => {
  const before = read('src/a.js');
  touchLater('src/b.ts', "export function twice(value: number): string { return String(value * 2); }\n");
  const broken = browserBuild.refresh(project);
  assert.match(broken.failed['src/a.ts'] ?? '', /TS2322/);
  assert.match(browserBuild.ensureOutput(project, 'src/a.js')?.error ?? '', /TS2322/);
  assert.equal(read('src/a.js'), before);
  assert.throws(() => browserBuild.emitProgram(project), /TS2322/);
  touchLater('src/b.ts', 'export function twice(value: number): number { return value * 2; }\n');
  assert.deepEqual(browserBuild.refresh(project).failed, {});
  assert.equal(browserBuild.ensureOutput(project, 'src/a.js')?.error, null);
  assert.equal(read('src/a.js'), before)
  assert.equal(browserBuild.refresh(project).emitted, 0, 'warm requests do not emit again');
});

test('declaration changes invalidate diagnostics even when no emitted source changes', () => {
  const declaration = path.join(project, 'src', 'ambient.d.ts');
  fs.writeFileSync(declaration, 'declare const supplied: number;\n');
  fs.writeFileSync(path.join(project, 'src', 'uses-ambient.ts'), 'export const count: number = supplied;\n');
  assert.deepEqual(browserBuild.refresh(project).failed, {});
  touchLater('src/ambient.d.ts', 'declare const supplied: string;\n');
  assert.match(browserBuild.ensureOutput(project, 'src/uses-ambient.js')?.error ?? '', /TS2322/);
  assert.match(browserBuild.refresh(project).failed['src/uses-ambient.ts'] ?? '', /TS2322/);
  browserBuild.forget(project);
  assert.match(browserBuild.refresh(project).failed['src/uses-ambient.ts'] ?? '', /TS2322/, 'restarting cannot hide a dependency error');
  touchLater('src/ambient.d.ts', 'declare const supplied: number;\n');
  assert.deepEqual(browserBuild.refresh(project).failed, {});
});

test('a POST returns a recoverable error when Builder compilation is unavailable', async () => {
  const served = await serveApp();
  browserBuild.forget(APP_DIR);
  browserBuild.browserBuildHooks.loadTypeScript = () => { throw new Error('fixture compiler unavailable'); };
  try {
    const post = await served.request('POST', '/admin/reload', { body: {} });
    assert.equal(post.status, 503);
    assert.equal(post.json.error, 'builder-code-unavailable');
    assert.match(String(post.json.detail), /compiler unavailable/i);
  } finally {
    browserBuild.browserBuildHooks.loadTypeScript = () => typescript;
    browserBuild.forget(APP_DIR);
    await served.close();
  }
});

test('warm ensureOutput reuses watched validation without re-statting every file and invalidates on edits', { timeout: 10000 }, async t => {
  assert.equal(browserBuild.ensureOutput(project, 'src/a.js')?.error, null);
  const fsMut = fs as unknown as { statSync: typeof fs.statSync };
  const originalStatSync = fsMut.statSync;
  let statCalls = 0;
  fsMut.statSync = ((...args: Parameters<typeof fs.statSync>) => {
    statCalls += 1;
    return originalStatSync(...args);
  }) as typeof fs.statSync;
  try {
    for (let i = 0; i < 20; i++) assert.equal(browserBuild.ensureOutput(project, 'src/a.js')?.error, null);
  } finally {
    fsMut.statSync = originalStatSync;
  }
  // Each warm call checks tsconfig, source and project declarations, never the full checked set.
  assert.ok(statCalls / 20 <= 8, `expected <= 8 stats per warm call, got ${statCalls / 20}`);

  // Editing an imported dependency invalidates via fs.watch (or TTL) and reports the new diagnostic.
  const before = read('src/a.js');
  touchLater('src/b.ts', 'export function twice(value: number): string { return String(value * 2); }\n');
  const noticed = (): boolean => /TS2322/.test(browserBuild.ensureOutput(project, 'src/a.js')?.error ?? '');
  while (!noticed() && !t.signal.aborted) await new Promise(resolve => setImmediate(resolve));
  assert.ok(noticed(), 'the edit is noticed and its diagnostic reported');
  assert.equal(read('src/a.js'), before);
  touchLater('src/b.ts', 'export function twice(value: number): number { return value * 2; }\n');
  assert.deepEqual(browserBuild.refresh(project).failed, {});
  assert.equal(browserBuild.ensureOutput(project, 'src/a.js')?.error, null);
});

test('external .d.ts and .d.mts declaration changes invalidate diagnostics on refresh and non-warm ensureOutput', () => {
  const pkgDir = path.join(project, 'node_modules', 'ext-dep');
  const mtsPkgDir = path.join(project, 'node_modules', 'ext-mts');
  const dtsRel = 'node_modules/ext-dep/index.d.ts';
  const dmtsRel = 'node_modules/ext-mts/index.d.mts';
  const consumerTs = path.join(project, 'src', 'uses-ext.ts');
  const savedTtl = browserBuild.browserBuildHooks.validateTtlMs;
  fs.mkdirSync(pkgDir, { recursive: true });
  fs.mkdirSync(mtsPkgDir, { recursive: true });
  fs.writeFileSync(path.join(pkgDir, 'package.json'), JSON.stringify({ name: 'ext-dep', types: 'index.d.ts' }));
  fs.writeFileSync(path.join(project, dtsRel), 'export declare const extVal: number;\n');
  fs.writeFileSync(path.join(mtsPkgDir, 'package.json'), JSON.stringify({ name: 'ext-mts', types: 'index.d.mts' }));
  fs.writeFileSync(path.join(project, dmtsRel), 'export declare const mtsVal: number;\n');
  fs.writeFileSync(consumerTs, "import { extVal } from 'ext-dep';\nimport { mtsVal } from 'ext-mts';\nexport const count: number = extVal + mtsVal;\n");
  try {
    assert.deepEqual(browserBuild.refresh(project).failed, {});
    assert.equal(browserBuild.ensureOutput(project, 'src/uses-ext.js')?.error, null);

    // Editing an external .d.ts under node_modules invalidates diagnostics on refresh().
    touchLater(dtsRel, 'export declare const extVal: string;\n');
    assert.match(browserBuild.refresh(project).failed['src/uses-ext.ts'] ?? '', /TS2322/);

    // Recovering via refresh() clears the diagnostic.
    touchLater(dtsRel, 'export declare const extVal: number;\n');
    assert.deepEqual(browserBuild.refresh(project).failed, {});
    assert.equal(browserBuild.ensureOutput(project, 'src/uses-ext.js')?.error, null);

    // Editing an external .d.mts under node_modules invalidates diagnostics on refresh() and non-warm ensureOutput().
    touchLater(dmtsRel, 'export declare const mtsVal: boolean;\n');
    assert.match(browserBuild.refresh(project).failed['src/uses-ext.ts'] ?? '', /TS2365/);
    touchLater(dmtsRel, 'export declare const mtsVal: number;\n');
    assert.deepEqual(browserBuild.refresh(project).failed, {});

    // Non-warm ensureOutput() (TTL disabled) also detects external .d.ts and .d.mts edits.
    browserBuild.browserBuildHooks.validateTtlMs = 0;
    touchLater(dtsRel, 'export declare const extVal: string;\n');
    assert.match(browserBuild.ensureOutput(project, 'src/uses-ext.js')?.error ?? '', /TS2322/);
    touchLater(dtsRel, 'export declare const extVal: number;\n');
    assert.equal(browserBuild.ensureOutput(project, 'src/uses-ext.js')?.error, null);
    touchLater(dmtsRel, 'export declare const mtsVal: boolean;\n');
    assert.match(browserBuild.ensureOutput(project, 'src/uses-ext.js')?.error ?? '', /TS2365/);
  } finally {
    browserBuild.browserBuildHooks.validateTtlMs = savedTtl;
    fs.rmSync(consumerTs, { force: true });
    fs.rmSync(path.join(project, 'src', 'uses-ext.js'), { force: true });
    fs.rmSync(path.join(project, 'src', 'uses-ext.js.map'), { force: true });
    fs.rmSync(path.join(project, 'node_modules'), { recursive: true, force: true });
    browserBuild.forget(project);
  }
});
