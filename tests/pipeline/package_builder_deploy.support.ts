// Shared set-up for the packager tests (tests/pipeline/package_builder_deploy*.test.ts).
//
// The cases that package a real bundle are split across files by what they package, so the runner
// packages them side by side. Each of those files declares its own full-only option: scripts/ci/plan.ts
// finds the files the packaging step runs with --full by that declaration.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, afterEach } from 'node:test';
import * as packager from '../../pipeline/package_builder_deploy.ts';
import * as dsreg from '../../pipeline/dataset_registry.ts';
import * as deployScope from '../../pipeline/builder_deploy_scope.ts';
import * as dataAssets from '../../pipeline/builder_data_assets.ts';
import * as runtimeAssets from '../../pipeline/builder_runtime_assets.ts';
import { must } from '../../server/checked.ts';

export type Dict = Record<string, unknown>;
// The shapes the tests read from the registry, the shipped JSON and the packager's reports. Type
// aliases, not interfaces, so they stay assignable to the packager's Dict parameters.
/** The parts of a registry row the tests read. The synthetic registries carry only `lib`. */
export type DatasetRow = { seq: string; lib: string; base: string; derivedDir: string; generated?: string; form?: string };
type BundledRow = { seq: string; lib: string; derivedDir: string; form?: unknown; derived?: unknown };
export type BundledRegistry = { datasets: Record<string, BundledRow> };
export type SettingsDoc = {
  phaseSurfaces: Record<string, Record<string, unknown>>; unlistedSurfaces?: Record<string, Record<string, unknown>>;
  projectAvailability?: Record<string, unknown>; projectPresentation?: Record<string, unknown>;
};
type GateReports = {
  registeredData: { datasets: number }; bundleManifest: { datasets: string[] }; loadingBudgets: { ok: boolean };
  sharedUiAssets: { count: number }; dataIdentity: { documents: number };
  sourceProvenance: { present: boolean; valid: boolean; sourceCommit: string };
};

export const ROOT = packager.packagerConfig.ROOT;
export const FULL = process.argv.includes('--full');
/** A case that packages a real bundle may take this long on a busy machine. */
export const PACKAGE_TIMEOUT_MS = 30 * 60 * 1000;

/** A registry row the caller knows is there (its id came from the same registry). */
export function datasetRow(registry: dsreg.Registry, id: string): DatasetRow {
  return must(registry.datasets[id], 'dataset ' + id) as DatasetRow;
}
export const gates = (result: Dict): GateReports => result.gateReports as GateReports;
export const violationsOf = (report: Dict): string[] => report.violations as string[];
export const projectSurfaces = (settings: SettingsDoc, project: string): Record<string, unknown> => must(settings.phaseSurfaces[project], `the ${project} phase surfaces`);

/** The packager's hooks, budgets and runtime file owners as loaded, put back after every case of the file. */
export const originalHooks = { ...packager.packagerHooks };
export function restoreAfterEach(): void {
  const scopeHooks = { ...deployScope.scopeHooks };
  const budgets = { ...packager.LOADING_BUDGETS };
  const runtimeFiles = { ...deployScope.SURFACE_RUNTIME_FILES };
  afterEach(() => {
    Object.assign(packager.packagerHooks, originalHooks);
    Object.assign(deployScope.scopeHooks, scopeHooks);
    Object.assign(packager.LOADING_BUDGETS, budgets);
    for (const key of Object.keys(deployScope.SURFACE_RUNTIME_FILES)) delete deployScope.SURFACE_RUNTIME_FILES[key];
    Object.assign(deployScope.SURFACE_RUNTIME_FILES, runtimeFiles);
  });
}

export function temporary(action: (directory: string) => void | Promise<void>): () => Promise<void> {
  return async () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'builder-package-'));
    try {
      await action(directory);
    } finally {
      fs.rmSync(directory, { recursive: true, force: true });
    }
  };
}

// The folder run_js_tests.ts gives the test files of one run for what they share, absent when a file runs by itself.
const RUN_SHARED = process.env['STUDIO_TEST_SHARED_DIR'];

/**
 * One bundle `build` packages the first time a case asks for it, for the cases that only read it: a case that changes it
 * works on `copy()`. Named by `key`, the bundle is also the one every other test file of the same runner run reads under
 * that key (runShared): the key names the input, so two files that package the same input name it the same way. Its
 * folder goes when the file's cases end, or when the run ends for a bundle of the run.
 */
export function sharedBundle(build: (out: string) => Promise<Dict>, key?: string): { bundle: () => Promise<{ out: string; result: Dict }>; copy: (to: string) => Promise<string> } {
  let built: Promise<{ out: string; result: Dict }> | undefined;
  let directory: string | undefined;
  after(() => { if (directory !== undefined) fs.rmSync(directory, { recursive: true, force: true }); });
  const bundle = (): Promise<{ out: string; result: Dict }> => built ??= key !== undefined && RUN_SHARED ? runShared(RUN_SHARED, key, build) : (async () => {
    directory = fs.mkdtempSync(path.join(os.tmpdir(), 'builder-package-shared-'));
    const out = path.join(directory, 'bundle');
    const result = await build(out);
    assert.ok(result.ok, JSON.stringify(result.violations));
    return { out, result };
  })();
  const copy = async (to: string): Promise<string> => {
    fs.cpSync((await bundle()).out, to, { recursive: true });
    return to;
  };
  return { bundle, copy };
}

/**
 * The bundle `key` of this run: packaged by the first test file to ask, which holds the key's lock meanwhile, and read
 * by every later one. A file that finds the lock held waits for the result, and takes the lock over when the process
 * that held it has ended without one (a packaging that failed its own case, or a stopped file).
 */
async function runShared(shared: string, key: string, build: (out: string) => Promise<Dict>): Promise<{ out: string; result: Dict }> {
  const folder = path.join(shared, 'bundles', key), out = path.join(folder, 'bundle'), done = path.join(folder, 'result.json'), lock = folder + '.lock';
  fs.mkdirSync(path.dirname(folder), { recursive: true });
  for (;;) {
    if (fs.existsSync(done)) return { out, result: readJson(done) };
    try {
      fs.mkdirSync(lock);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      if (abandoned(lock)) fs.rmSync(lock, { recursive: true, force: true });
      else await lockReleased(lock, done);
      continue;
    }
    try {
      fs.writeFileSync(path.join(lock, 'pid'), String(process.pid));
      fs.rmSync(folder, { recursive: true, force: true });
      fs.mkdirSync(folder);
      const result = await build(out);
      assert.ok(result.ok, JSON.stringify(result.violations));
      fs.writeFileSync(done + '.part', JSON.stringify(result));
      fs.renameSync(done + '.part', done);
      return { out, result };
    } finally {
      fs.rmSync(lock, { recursive: true, force: true });
    }
  }
}

/** The lock is held by no running process: its owner ended, or never wrote its id in the half minute since it took it. */
function abandoned(lock: string): boolean {
  let owner = 0, since = Date.now();
  try {
    since = fs.statSync(lock).mtimeMs;
    owner = Number(fs.readFileSync(path.join(lock, 'pid'), 'utf8'));
  } catch { /* gone, or its id not written yet */ }
  if (!(owner > 0)) return fs.existsSync(lock) && Date.now() - since > 30_000;
  try {
    process.kill(owner, 0);
    return false;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== 'EPERM';
  }
}

/** Until the lock folder is removed or the result appears: the change itself, falling back to polling when fs.watch hits EMFILE/error. */
export async function lockReleased(lock: string, done: string, watchDir: (dir: string, listener: () => void) => Pick<fs.FSWatcher, 'close' | 'on'> = fs.watch): Promise<void> {
  await new Promise<void>(resolve => {
    let settled = false;
    let watcher: Pick<fs.FSWatcher, 'close' | 'on'> | null = null;
    let timer: ReturnType<typeof setInterval> | null = null;
    const closeWatcher = (): void => {
      if (!watcher) return;
      const current = watcher;
      watcher = null;
      try { current.close(); } catch { return; }
    };
    const poll = (): void => { if (!fs.existsSync(lock) || fs.existsSync(done) || abandoned(lock)) finish(); };
    const startTimer = (intervalMs: number): void => {
      if (timer) clearInterval(timer);
      timer = setInterval(poll, intervalMs);
    };
    const finish = (): void => {
      if (settled) return;
      settled = true;
      closeWatcher();
      if (timer) clearInterval(timer);
      timer = null;
      resolve();
    };
    try {
      watcher = watchDir(path.dirname(lock), () => { if (!fs.existsSync(lock) || fs.existsSync(done)) finish(); });
      watcher.on('error', () => {
        closeWatcher();
        if (!settled) startTimer(250);
      });
    } catch {
      watcher = null;
    }
    startTimer(watcher ? 5000 : 250);
    if (!fs.existsSync(lock) || fs.existsSync(done) || abandoned(lock)) finish();
  });
}

/** A logical bundle path resolved through the data and runtime identities to its physical file. */
export function asset(target: string): string {
  let root = path.dirname(target);
  for (;;) {
    if (fs.existsSync(path.join(root, 'builder.html')) && fs.statSync(path.join(root, 'builder.html')).isFile()) {
      const value = dataAssets.identity(root);
      const logical = path.relative(root, target).split(path.sep).join('/');
      if (value && Object.prototype.hasOwnProperty.call(value.files, logical)) return path.join(root, dataAssets.address(logical, value.files[logical]));
      return runtimeAssets.resource(root, logical);
    }
    const parent = path.dirname(root);
    if (parent === root) return target;
    root = parent;
  }
}

export function readJson(target: string): Dict {
  return JSON.parse(fs.readFileSync(target, 'utf8')) as Dict;
}

export function logicalPaths(root: string): Set<string> {
  const value = dataAssets.validate(root);
  const inverse = new Map(Object.entries(value.files).map(([key, digest]) => [dataAssets.address(key, digest), key]));
  const runtime = runtimeAssets.identity(root);
  if (runtime) for (const key of Object.keys(runtime.files)) inverse.set(runtimeAssets.prefix(runtime) + key, key);
  return new Set(packager.manifest(root).map(row => inverse.get(row.path) ?? row.path));
}

export function shippedDatasetIds(registry: dsreg.Registry): string[] {
  const settings = deployScope.settingsDocument();
  return Object.keys(registry.datasets).filter(id => deployScope.projectShipped(packager.projectOf(id, datasetRow(registry, id)), settings));
}

export function withheldDatasetIds(registry: dsreg.Registry): string[] {
  const shipped = new Set(shippedDatasetIds(registry));
  return Object.keys(registry.datasets).filter(id => !shipped.has(id));
}

/** Switch one project off in the live settings for a packaging test. */
export function projectSwitchedOff(project: string): void {
  const settings = copyJson(deployScope.settingsDocument()) as SettingsDoc;
  settings.projectAvailability = { ...(settings.projectAvailability ?? {}), [project]: false };
  deployScope.scopeHooks.settingsDocument = () => settings;
}

export function copyJson<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

/** A complete bundle record for one project: every project surface off, then the overrides. */
export function surfaceRecord(overrides: Record<string, boolean> = {}): Record<string, boolean> {
  return { ...Object.fromEntries(deployScope.projectSurfaces().map(surface => [surface, false])), ...overrides };
}
