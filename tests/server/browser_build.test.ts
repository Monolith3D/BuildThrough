// The browser runtime is compiled, not committed (server/browser_build.ts).
// The dev server serves each compiled module as tsc emits it, compiles a
// changed .ts on the next request, keeps a broken file's last output, and the
// packager builds strictly.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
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
  fs.writeFileSync(path.join(root, 'src', 'a.ts'), "import { twice } from './b.js';\nexport const four: number = twice(2);\n");
  fs.writeFileSync(path.join(root, 'src', 'b.ts'), 'export function twice(value: number): number {\n  return value * 2;\n}\n');
  fs.writeFileSync(path.join(root, 'src', 'b.test.ts'), 'export {};\n');
}

function read(file: string): string {
  return fs.readFileSync(path.join(project, file), 'utf8');
}

function mtime(file: string): bigint {
  return fs.statSync(path.join(project, file), { bigint: true }).mtimeNs;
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

test('a requested module is written exactly as the whole-program emit, and only once', () => {
  assert.deepEqual(browserBuild.ensureOutput(project, 'src/a.js'), { source: path.join(project, 'src', 'a.ts'), error: null });
  const whole = browserBuild.emitProgram(project);
  assert.equal(whole.size, 4, 'a and b, each a .js and a .js.map');
  assert.equal(read('src/a.js'), whole.get(path.join(project, 'src', 'a.js')));
  assert.equal(read('src/a.js.map'), whole.get(path.join(project, 'src', 'a.js.map')));
  assert.ok(!fs.existsSync(path.join(project, 'src', 'b.js')), 'nothing is compiled that nobody asked for');
  const written = mtime('src/a.js');
  assert.equal(browserBuild.ensureOutput(project, 'src/a.js.map')?.error, null);
  assert.equal(mtime('src/a.js'), written, 'an unchanged source is not emitted again');
});

test('a changed source is compiled on the next request', () => {
  touchLater('src/b.ts', 'export function twice(value: number): number {\n  return value + value;\n}\n');
  assert.equal(browserBuild.ensureOutput(project, 'src/b.js')?.error, null);
  assert.match(read('src/b.js'), /return value \+ value;/);
  assert.equal(read('src/b.js'), browserBuild.emitProgram(project).get(path.join(project, 'src', 'b.js')));
});

test('a source with an error keeps its last output and reports the diagnostics', () => {
  const good = read('src/a.js');
  touchLater('src/a.ts', "import { twice } from './b.js';\nexport const four: string = twice(2);\n");
  const state = browserBuild.ensureOutput(project, 'src/a.js');
  assert.match(state?.error ?? '', /TS2322/);
  assert.equal(read('src/a.js'), good, 'noEmitOnError: nothing is written');
  const report = browserBuild.refresh(project);
  assert.deepEqual(Object.keys(report.failed), ['src/a.ts']);
  assert.throws(() => browserBuild.buildStrict(project), /TS2322/, 'the packager build is strict');
  touchLater('src/a.ts', "import { twice } from './b.js';\nexport const four: number = twice(2) + 0;\n");
  assert.equal(browserBuild.ensureOutput(project, 'src/a.js')?.error, null);
  assert.match(read('src/a.js'), /twice\(2\) \+ 0/);
});

test('a source added later joins the program, and refresh builds what is out of date', () => {
  fs.writeFileSync(path.join(project, 'src', 'c.ts'), 'export const c = 3;\n');
  const report = browserBuild.refresh(project);
  assert.deepEqual(report.failed, {});
  assert.deepEqual(report.written, ['src/c.js', 'src/c.js.map']);
  assert.equal(browserBuild.refresh(project).emitted, 0, 'an up-to-date tree emits nothing');
  const strict = browserBuild.buildStrict(project);
  assert.deepEqual(strict.written, [], 'the strict build rewrites no unchanged bytes');
  assert.equal(strict.sources, 3);
});

test('a deleted output is rebuilt on the next request and by refresh', () => {
  const before = read('src/c.js');
  fs.rmSync(path.join(project, 'src', 'c.js'));
  assert.equal(browserBuild.ensureOutput(project, 'src/c.js')?.error, null);
  assert.equal(read('src/c.js'), before, 'the unchanged source is emitted again, byte for byte');
  fs.rmSync(path.join(project, 'src', 'c.js.map'));
  assert.deepEqual(browserBuild.refresh(project).written, ['src/c.js.map']);
});

test('the dev server serves a browser module and its map exactly as tsc emits them', async () => {
  const emitted = browserBuild.emitProgram(APP_DIR);
  const served = await serveApp();
  try {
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
  const written = mtime('src/a.js');
  touchLater('src/b.ts', "export function twice(value: number): string { return String(value * 2); }\n");
  const broken = browserBuild.refresh(project);
  assert.match(broken.failed['src/a.ts'] ?? '', /TS2322/);
  assert.match(browserBuild.ensureOutput(project, 'src/a.js')?.error ?? '', /TS2322/);
  assert.equal(read('src/a.js'), before);
  assert.throws(() => browserBuild.buildStrict(project), /TS2322/);
  touchLater('src/b.ts', 'export function twice(value: number): number { return value * 2; }\n');
  assert.deepEqual(browserBuild.refresh(project).failed, {});
  assert.equal(browserBuild.ensureOutput(project, 'src/a.js')?.error, null);
  assert.equal(mtime('src/a.js'), written, 'only diagnostics changed, not emitted bytes');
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

test('a hot reload upgrades previously retained compiler state on first use', () => {
  const retained = globalThis.__builderBrowserBuild?.get(path.resolve(project));
  assert.ok(retained);
  Reflect.deleteProperty(retained, 'checked');
  Reflect.deleteProperty(retained, 'errors');
  assert.equal(browserBuild.ensureOutput(project, 'src/a.js')?.error, null);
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

test('ensureOutput removes orphaned .js and .js.map files whose .ts source was deleted, while keeping hand-written .js', () => {
  const orphanTs = path.join(project, 'src', 'orphan.ts');
  const orphanJs = path.join(project, 'src', 'orphan.js');
  const orphanMap = path.join(project, 'src', 'orphan.js.map');
  const manualJs = path.join(project, 'src', 'manual.js');
  fs.writeFileSync(orphanTs, 'export const gone = 1;\n');
  fs.writeFileSync(manualJs, 'export const kept = 1;\n');
  assert.equal(browserBuild.ensureOutput(project, 'src/orphan.js')?.error, null);
  assert.ok(fs.existsSync(orphanJs) && fs.existsSync(orphanMap));

  // Warm state: deleting .ts and calling ensureOutput removes both outputs and returns null.
  fs.rmSync(orphanTs);
  assert.equal(browserBuild.ensureOutput(project, 'src/orphan.js'), null);
  assert.ok(!fs.existsSync(orphanJs), 'warm ensureOutput removes orphaned .js');
  assert.ok(!fs.existsSync(orphanMap), 'warm ensureOutput removes orphaned .js.map');

  // Cold state (after server restart / forget): orphaned compiled outputs are still detected via their source map and removed.
  fs.writeFileSync(orphanTs, 'export const gone = 2;\n');
  assert.equal(browserBuild.ensureOutput(project, 'src/orphan.js')?.error, null);
  fs.rmSync(orphanTs);
  browserBuild.forget(project);
  assert.equal(browserBuild.ensureOutput(project, 'src/orphan.js'), null);
  assert.ok(!fs.existsSync(orphanJs), 'cold ensureOutput removes orphaned .js');
  assert.ok(!fs.existsSync(orphanMap), 'cold ensureOutput removes orphaned .js.map');

  // A hand-written .js file with no .ts source map is never removed.
  assert.equal(browserBuild.ensureOutput(project, 'src/manual.js'), null);
  assert.ok(fs.existsSync(manualJs), 'hand-written .js without source map is preserved');
  fs.rmSync(manualJs, { force: true });
});

test('cold builds remove unrequested outputs only when both the map and script identify the deleted source', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'builder-orphans-'));
  try {
    writeProject(root, ['assets/kept.ts', 'builder/**/*.ts', 'core/**/*.ts', 'src/**/*.ts']);
    const dir = path.join(root, 'core', 'old'), saved = path.join(root, 'saved');
    for (const folder of [dir, saved, path.join(root, 'builder'), path.join(root, 'assets', 'vendor')]) fs.mkdirSync(folder, { recursive: true });
    fs.symlinkSync(saved, path.join(root, 'builder', 'linked'), 'dir');
    fs.writeFileSync(path.join(root, 'assets', 'kept.ts'), 'export const value = 1;\n');
    for (const name of ['gone', 'live', 'manual', 'broken', 'other']) {
      fs.writeFileSync(path.join(dir, name + '.ts'), 'export const value = 1;\n');
    }
    browserBuild.buildStrict(root);
    for (const name of ['gone', 'manual', 'broken', 'other']) fs.unlinkSync(path.join(dir, name + '.ts'));
    fs.writeFileSync(path.join(dir, 'manual.js'), 'const mine = 1;');
    fs.writeFileSync(path.join(dir, 'broken.js.map'), '{');
    fs.copyFileSync(path.join(dir, 'live.js.map'), path.join(dir, 'other.js.map'));
    const copyGone = (to: string): void => { for (const ext of ['.js', '.js.map']) fs.copyFileSync(path.join(saved, 'gone' + ext), path.join(root, to, 'gone' + ext)); };
    const present = (folder: string, name = 'gone'): boolean[] => ['.js', '.js.map'].map(ext => fs.existsSync(path.join(root, folder, name + ext)));
    for (const ext of ['.js', '.js.map']) fs.renameSync(path.join(dir, 'gone' + ext), path.join(saved, 'gone' + ext));
    // A folder named by a single file is cleaned itself, not the folders below it.
    copyGone('assets/vendor');
    for (const run of [browserBuild.refresh, browserBuild.buildStrict]) {
      browserBuild.forget(root);
      for (const folder of ['assets', 'core/old', 'src']) copyGone(folder);
      assert.deepEqual(run(root).failed, {});
      for (const folder of ['assets', 'core/old', 'src']) assert.deepEqual(present(folder), [false, false], folder);
      for (const folder of ['saved', 'assets/vendor']) assert.deepEqual(present(folder), [true, true], folder);
      for (const kept of ['live', 'manual', 'broken', 'other']) assert.deepEqual(present('core/old', kept), [true, true], kept);
      assert.deepEqual(present('assets', 'kept'), [true, true]);
    }
  } finally {
    browserBuild.forget(root);
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('the typecheck command removes stale outputs only after a build that wrote its files', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'builder-typecheck-'));
  const typecheck = (...args: string[]): number | null => spawnSync(process.execPath, [path.join(APP_DIR, 'scripts', 'typecheck.ts'), ...args], { cwd: root }).status;
  const stale = path.join(root, 'src', 'gone.js');
  try {
    writeProject(root);
    fs.symlinkSync(path.join(APP_DIR, 'node_modules'), path.join(root, 'node_modules'), 'dir');
    fs.writeFileSync(path.join(root, 'src', 'gone.ts'), 'export const value = 1;\n');
    assert.equal(typecheck(), 0);
    fs.unlinkSync(path.join(root, 'src', 'gone.ts'));
    assert.equal(typecheck('--noEmit'), 0);
    assert.ok(fs.existsSync(stale), 'a check that writes nothing removes nothing');
    fs.writeFileSync(path.join(root, 'src', 'bad.ts'), "export const value: number = 'text';\n");
    assert.notEqual(typecheck(), 0);
    assert.ok(fs.existsSync(stale), 'a failed build removes nothing');
    fs.unlinkSync(path.join(root, 'src', 'bad.ts'));
    assert.equal(typecheck(), 0);
    assert.ok(!fs.existsSync(stale) && !fs.existsSync(stale + '.map'));
    assert.ok(fs.existsSync(path.join(root, 'src', 'a.js')));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('warm ensureOutput reuses watched validation without re-statting every file and invalidates on edits', { timeout: 10000 }, async t => {
  assert.equal(browserBuild.ensureOutput(project, 'src/a.js')?.error, null);
  const state = globalThis.__builderBrowserBuild?.get(path.resolve(project));
  assert.ok(state);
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
  // Each warm call checks tsconfig, source, its two outputs, and project declarations, never the full checked set.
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
