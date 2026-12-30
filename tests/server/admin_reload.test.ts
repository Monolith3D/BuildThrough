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
import { at, must } from '../../server/checked.ts';
import { appModuleFiles, appModuleUrl, appHostHooks, host, loadApp, reloadApp } from '../../server/app_host.ts';

const ROOT = path.resolve(import.meta.dirname, '..', '..');
const savedImport = appHostHooks.importApp;

afterEach(() => { appHostHooks.importApp = savedImport; });

after(() => {
  void host.app?.close();
  host.app = null;
});

test('an edited module answers with the new code after a reload', async () => {
  // The app tag only follows Builder files, so the probe lives in the checkout for the length of this test.
  const folder = fs.mkdtempSync(path.join(ROOT, 'server', '.reload-probe-'));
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

test('server reloads keep one browser state and one Three.js instance', async () => {
  const folder = fs.mkdtempSync(path.join(ROOT, 'server', '.reload-core-'))
  try {
    const file = path.join(folder, 'entry.ts')
    fs.writeFileSync(file, "export { ST } from '../../core/state.ts'\nexport { Object3D } from 'three'\n")
    const first = await import(appModuleUrl(file, 'a')) as Pick<typeof import('../../core/state.ts'), 'ST'> & Pick<typeof import('three'), 'Object3D'>
    const second = await import(appModuleUrl(file, 'b')) as typeof first
    assert.notEqual(first, second)
    assert.equal(first.ST, (await import('../../core/state.ts')).ST)
    assert.equal(first.ST, second.ST)
    assert.equal(first.Object3D, second.Object3D)
    assert.equal(first.Object3D, (await import('three')).Object3D)
  } finally { fs.rmSync(folder, { recursive: true, force: true }) }
})

test('a reload swaps the app, carries its state and says serve.ts did not reload', async () => {
  const first = await loadApp();
  const report = await reloadApp();
  assert.ok(report.ok, JSON.stringify(report));
  assert.notEqual(host.app, first);
  assert.ok(report.reloaded.includes('server/studio_app.ts'));
  assert.ok(report.reloaded.includes('server/guide_file.ts'));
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

test('repeated reloads forget previous app graph records so filesOf does not grow', async () => {
  await loadApp();
  const report1 = await reloadApp();
  assert.ok(report1.ok);
  const previous = String(host.app?.memoryReport().appCopy)
  assert.ok(appModuleFiles(previous).length)
  const report2 = await reloadApp();
  assert.ok(report2.ok);
  assert.deepEqual(appModuleFiles(previous), [])
  assert.ok(report2.reloaded.every(name => name.startsWith('server/') || name.startsWith('pipeline/')))
})
