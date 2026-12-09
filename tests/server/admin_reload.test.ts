// POST /admin/reload re-imports the app module graph without dropping 8785.
//
// With one writable Builder server, every server-side edit would otherwise need
// a restart. The route swaps the
// code in place instead. The reload is proved the only way that means anything:
// import a module graph, change a file on disk, import again under a new app
// tag, and call it again.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, afterEach, test } from 'node:test';
import { appModuleFiles, appModuleUrl } from '../../server/builder_contexts.ts';
import { at, must } from '../../server/checked.ts';
import { appHostHooks, host, loadApp, reloadApp } from '../../server/app_host.ts';

const ROOT = path.resolve(import.meta.dirname, '..', '..');
const savedImport = appHostHooks.importApp;

afterEach(() => { appHostHooks.importApp = savedImport; });

after(() => {
  void host.app?.close();
  host.app = null;
});

test('an edited module answers with the new code after a reload', async () => {
  // The app tag only follows Builder files, so the probe lives in the checkout for the length of this test.
  const folder = fs.mkdtempSync(path.join(ROOT, '.reload-probe-'));
  try {
    const entry = path.join(folder, 'probe.ts');
    const dependency = path.join(folder, 'answer.ts');
    fs.writeFileSync(entry, "export { answer } from './answer.ts';\n");
    fs.writeFileSync(dependency, "export const answer = (): string => 'before';\n");
    const first = await import(appModuleUrl(entry, 'probe-1')) as { answer: () => string };
    assert.equal(first.answer(), 'before');
    fs.writeFileSync(dependency, "export const answer = (): string => 'after';\n");
    // Without a new tag the imported copy keeps answering "before": the state a
    // running 8785 is in after a server edit.
    assert.equal(first.answer(), 'before');
    const second = await import(appModuleUrl(entry, 'probe-2')) as { answer: () => string };
    assert.equal(second.answer(), 'after');
    assert.deepEqual(appModuleFiles('probe-2').map(file => path.basename(file)), ['answer.ts', 'probe.ts']);
  } finally {
    fs.rmSync(folder, { recursive: true, force: true });
  }
});

test('a reload swaps the app, carries its state and says serve.ts did not reload', async () => {
  const first = await loadApp();
  const report = await reloadApp();
  assert.ok(report.ok, JSON.stringify(report));
  assert.notEqual(host.app, first);
  assert.ok(report.reloaded.includes('server/studio_app.ts'));
  assert.ok(report.reloaded.includes('server/studio_configure.ts'));
  assert.ok(!report.reloaded.includes('serve.ts'));
  assert.deepEqual(report.failed, []);
  assert.ok(report.dataRootRebound);
  const script = report.serveScript;
  assert.equal(path.basename(String(script.path)), 'serve.ts');
  assert.equal(script.reloaded, false);
  assert.match(report.note, /serve\.ts itself is this running process and was NOT reloaded/);
  assert.match(report.note, /needs a real restart \(a new server process\)/);
  assert.equal(report.serveRestartRequired, false);
  assert.equal(script.mtimeAtStart, first.appState.serveScriptMtimeAtStart);
});

test('a serve.ts written since process start asks for a restart', async () => {
  if (host.app === null) await loadApp();
  must(host.app, 'the loaded app').appState.serveScriptMtimeAtStart -= 3600;
  const report = await reloadApp();
  assert.equal(report.serveRestartRequired, true);
  assert.equal(report.serveScript.changed, true);
  must(host.app, 'the loaded app').appState.serveScriptMtimeAtStart += 3600;
});

test('an app copy that fails to import is a failure, not a crash', async () => {
  if (host.app === null) await loadApp();
  const live = host.app;
  appHostHooks.importApp = () => Promise.reject(new Error('half-written edit'));
  const report = await reloadApp();
  assert.equal(report.ok, false);
  assert.deepEqual(report.reloaded, []);
  assert.equal(report.failed.length, 1);
  assert.match(String(at(report.failed, 0).error), /half-written edit/);
  // A failed reload must not then re-plant the data root over a half-loaded process.
  assert.equal(report.dataRootRebound, false);
  assert.equal(host.app, live);
});

test('repeated reloads forget previous app graph records so loadedByTag does not grow', async () => {
  await loadApp();
  const report1 = await reloadApp();
  assert.ok(report1.ok);
  const report2 = await reloadApp();
  assert.ok(report2.ok);
  const appGraphs = [...(globalThis.__builderShared?.loadedByTag.keys() ?? [])]
    .filter(key => /^app\.\d+$/.test(key));
  assert.equal(appGraphs.length, 1, `expected 1 active app graph after reloads, found ${JSON.stringify(appGraphs)}`);
});
