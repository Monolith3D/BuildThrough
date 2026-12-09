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
