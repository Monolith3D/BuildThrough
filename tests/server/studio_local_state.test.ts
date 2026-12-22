// Local Builder state stays outside the publishable repository.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { registryConfig } from '../../pipeline/dataset_registry.ts';
import { configureRegistryBackupRoot, registryBackupPath } from '../../pipeline/dataset_registry_write.ts';
import { resolvePath } from '../../server/files.ts';
import { STATE_ROOT_ENV, defaultStateRoot, stateLayout } from '../../server/studio_local_state.ts';

function withEnv<T>(value: string, action: () => T): T {
  const previous = process.env[STATE_ROOT_ENV];
  process.env[STATE_ROOT_ENV] = value;
  try {
    return action();
  } finally {
    if (previous === undefined) delete process.env[STATE_ROOT_ENV];
    else process.env[STATE_ROOT_ENV] = previous;
  }
}

function temporary(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'builder-local-state-'));
}

test('the configured state root wins, and unset it is the user application data folder', () => {
  const workspace = temporary();
  try {
    const app = path.join(workspace, 'repos', 'Monolith_Builder');
    fs.mkdirSync(app, { recursive: true });
    const configured = path.join(workspace, 'state');
    assert.equal(withEnv(configured, () => defaultStateRoot(app)), resolvePath(configured));
    const previous = process.env.LOCALAPPDATA;
    process.env.LOCALAPPDATA = path.join(workspace, 'appdata');
    try {
      const root = withEnv('', () => defaultStateRoot(app));
      assert.equal(root, resolvePath(path.join(workspace, 'appdata', 'Monolith', 'Studio', 'Monolith_Builder')));
      assert.ok(!root.startsWith(resolvePath(app)));
      assert.equal(stateLayout(app, root).history, path.join(root, 'history'));
    } finally {
      if (previous === undefined) delete process.env.LOCALAPPDATA;
      else process.env.LOCALAPPDATA = previous;
    }
  } finally {
    fs.rmSync(workspace, { recursive: true, force: true });
  }
});

test('an explicit state root inside the repository is rejected', () => {
  const folder = temporary();
  try {
    const app = path.join(folder, 'Studio');
    fs.mkdirSync(app);
    assert.throws(() => withEnv(path.join(app, 'runtime'), () => defaultStateRoot(app)), /outside the application repository/);
  } finally {
    fs.rmSync(folder, { recursive: true, force: true });
  }
});

test('registry backups go outside the repository', () => {
  const folder = temporary();
  const savedRegistry = { ...registryConfig };
  try {
    const app = path.join(folder, 'Studio');
    const state = path.join(folder, 'private', 'Studio');
    configureRegistryBackupRoot(path.join(state, 'registry-backups'));
    assert.equal(path.dirname(registryBackupPath(path.join(app, 'core', 'datasets.registry.json'))), resolvePath(path.join(state, 'registry-backups')));
  } finally {
    Object.assign(registryConfig, savedRegistry);
    fs.rmSync(folder, { recursive: true, force: true });
  }
});

test('tilde expansion, nested checkout naming, default fallback, and layout guards hold across forms', () => {
  const folder = temporary();
  const savedLocalAppData = process.env.LOCALAPPDATA;
  try {
    const repo = path.join(folder, 'OuterRepo');
    const nestedApp = path.join(repo, 'builder');
    fs.mkdirSync(path.join(repo, '.git'), { recursive: true });
    fs.mkdirSync(nestedApp, { recursive: true });
    const standalone = path.join(folder, 'StandaloneRepo');
    fs.mkdirSync(path.join(standalone, '.git'), { recursive: true });

    delete process.env.LOCALAPPDATA;
    assert.equal(withEnv('', () => defaultStateRoot(nestedApp)), resolvePath(path.join(os.homedir(), '.local', 'state', 'Monolith', 'Studio', 'OuterRepo')));
    assert.equal(withEnv('', () => defaultStateRoot(standalone)), resolvePath(path.join(os.homedir(), '.local', 'state', 'Monolith', 'Studio', 'StandaloneRepo')));

    assert.equal(withEnv('  ~  ', () => defaultStateRoot(standalone)), resolvePath(os.homedir()));
    assert.equal(withEnv('~/custom-state', () => defaultStateRoot(standalone)), resolvePath(path.join(os.homedir(), 'custom-state')));
    assert.equal(withEnv('~\\win-state', () => defaultStateRoot(standalone)), resolvePath(path.join(os.homedir(), 'win-state')));
    process.env.LOCALAPPDATA = '  ~/appdata-root  ';
    assert.equal(withEnv('', () => defaultStateRoot(standalone)), resolvePath(path.join(os.homedir(), 'appdata-root', 'Monolith', 'Studio', 'StandaloneRepo')));

    const external = path.join(folder, 'external-state');
    const layout = stateLayout(standalone, external);
    assert.deepEqual(layout, {
      root: resolvePath(external),
      intake: path.join(resolvePath(external), 'intake'),
      transactions: path.join(resolvePath(external), 'transactions'),
      guides: path.join(resolvePath(external), 'guides'),
      history: path.join(resolvePath(external), 'history'),
      registryBackups: path.join(resolvePath(external), 'registry-backups'),
    });
    assert.equal(stateLayout(standalone, '~/layout-tilde').root, resolvePath(path.join(os.homedir(), 'layout-tilde')));
    assert.equal(stateLayout(standalone, '   ').root, withEnv('', () => defaultStateRoot(standalone)));
    assert.throws(() => stateLayout(standalone, standalone), /outside the application repository/);
    assert.throws(() => stateLayout(standalone, path.join(standalone, 'sub')), /outside the application repository/);
    assert.throws(() => withEnv(standalone, () => defaultStateRoot(standalone)), /outside the application repository/);
  } finally {
    if (savedLocalAppData === undefined) delete process.env.LOCALAPPDATA;
    else process.env.LOCALAPPDATA = savedLocalAppData;
    fs.rmSync(folder, { recursive: true, force: true });
  }
});
