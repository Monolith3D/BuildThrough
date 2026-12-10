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

function withAppData<T>(appData: string, action: () => T): T {
  const previous = process.env.LOCALAPPDATA;
  process.env.LOCALAPPDATA = appData;
  try {
    return withEnv('', action);
  } finally {
    if (previous === undefined) delete process.env.LOCALAPPDATA;
    else process.env.LOCALAPPDATA = previous;
  }
}

function temporary(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'builder-local-state-'));
}

const SYMLINK_TYPE = process.platform === 'win32' ? 'junction' : 'dir';

test('the configured state root wins, and unset it is the user application data folder', () => {
  const workspace = temporary();
  try {
    const app = path.join(workspace, 'repos', 'Monolith_Builder');
    fs.mkdirSync(app, { recursive: true });
    const configured = path.join(workspace, 'state');
    assert.equal(withEnv(configured, () => defaultStateRoot(app)), resolvePath(configured));
    const appData = path.join(workspace, 'appdata');
    const root = withAppData(appData, () => defaultStateRoot(app));
    assert.equal(path.dirname(root), resolvePath(path.join(appData, 'Monolith', 'Studio')));
    assert.match(path.basename(root), /^Monolith_Builder-[0-9a-f]{12}$/);
    assert.ok(!root.startsWith(resolvePath(app)));
    assert.equal(stateLayout(app, root).history, path.join(root, 'history'));
  } finally {
    fs.rmSync(workspace, { recursive: true, force: true });
  }
});

test('two checkouts with the same folder name at different roots get distinct state roots', () => {
  const workspace = temporary();
  try {
    const appA = path.join(workspace, 'owner-a', 'app');
    const appB = path.join(workspace, 'owner-b', 'app');
    fs.mkdirSync(appA, { recursive: true });
    fs.mkdirSync(appB, { recursive: true });
    const appData = path.join(workspace, 'appdata');

    const [rootA, rootB, layoutA, layoutB] = withAppData(appData, () => [
      defaultStateRoot(appA),
      defaultStateRoot(appB),
      stateLayout(appA),
      stateLayout(appB),
    ]);
    assert.notEqual(rootA, rootB);
    assert.equal(path.dirname(rootA), resolvePath(path.join(appData, 'Monolith', 'Studio')));
    assert.equal(path.dirname(rootB), resolvePath(path.join(appData, 'Monolith', 'Studio')));
    assert.match(path.basename(rootA), /^app-[0-9a-f]{12}$/);
    assert.match(path.basename(rootB), /^app-[0-9a-f]{12}$/);
    assert.notEqual(layoutA.intake, layoutB.intake);
    assert.notEqual(layoutA.transactions, layoutB.transactions);
    assert.notEqual(layoutA.history, layoutB.history);
    assert.notEqual(layoutA.registryBackups, layoutB.registryBackups);

    const shared = path.join(workspace, 'shared-state');
    assert.equal(withEnv(shared, () => defaultStateRoot(appA)), resolvePath(shared));
    assert.equal(withEnv(shared, () => defaultStateRoot(appB)), resolvePath(shared));

    const nestedA = path.join(workspace, 'nested-a', 'repo', 'builder');
    const nestedB = path.join(workspace, 'nested-b', 'repo', 'builder');
    fs.mkdirSync(path.join(workspace, 'nested-a', 'repo', '.git'), { recursive: true });
    fs.mkdirSync(path.join(workspace, 'nested-b', 'repo', '.git'), { recursive: true });
    fs.mkdirSync(nestedA, { recursive: true });
    fs.mkdirSync(nestedB, { recursive: true });
    const [nestedRootA, nestedRootB] = withAppData(appData, () => [defaultStateRoot(nestedA), defaultStateRoot(nestedB)]);
    assert.notEqual(nestedRootA, nestedRootB);
    assert.match(path.basename(nestedRootA), /^repo-[0-9a-f]{12}$/);
    assert.match(path.basename(nestedRootB), /^repo-[0-9a-f]{12}$/);
  } finally {
    fs.rmSync(workspace, { recursive: true, force: true });
  }
});

test('reopening the same checkout directly or through a symlink returns the identical state root', () => {
  const workspace = temporary();
  try {
    const owner = path.join(workspace, 'owner-a');
    const app = path.join(owner, 'app');
    fs.mkdirSync(app, { recursive: true });
    const appLink = path.join(workspace, 'app-link');
    const ownerLink = path.join(workspace, 'owner-link');
    fs.symlinkSync(app, appLink, SYMLINK_TYPE);
    fs.symlinkSync(owner, ownerLink, SYMLINK_TYPE);
    const appData = path.join(workspace, 'appdata');

    withAppData(appData, () => {
      const first = defaultStateRoot(app);
      assert.equal(defaultStateRoot(app), first);
      assert.equal(defaultStateRoot(path.join(app, '.')), first);
      assert.equal(defaultStateRoot(appLink), first);
      assert.equal(defaultStateRoot(path.join(ownerLink, 'app')), first);
    });
  } finally {
    fs.rmSync(workspace, { recursive: true, force: true });
  }
});

test('existing legacy state is preserved for its checkout without colliding across checkouts', () => {
  const workspace = temporary();
  try {
    const appA = path.join(workspace, 'owner-a', 'app');
    const appB = path.join(workspace, 'owner-b', 'app');
    const appC = path.join(workspace, 'owner-c', 'empty-legacy');
    const revisionsApp = path.join(workspace, 'owner-d', 'project-revisions');
    fs.mkdirSync(appA, { recursive: true });
    fs.mkdirSync(appB, { recursive: true });
    fs.mkdirSync(appC, { recursive: true });
    fs.mkdirSync(revisionsApp, { recursive: true });
    const appLinkA = path.join(workspace, 'app-a-link');
    fs.symlinkSync(appA, appLinkA, SYMLINK_TYPE);

    const appData = path.join(workspace, 'appdata');
    const studioDir = path.join(appData, 'Monolith', 'Studio');
    const legacy = path.join(studioDir, 'app');
    fs.mkdirSync(path.join(legacy, 'intake', 'sample'), { recursive: true });
    fs.mkdirSync(path.join(legacy, 'history'), { recursive: true });
    fs.writeFileSync(path.join(legacy, 'intake', 'sample', 'part.step'), 'ISO-10303-21;\n');
    fs.writeFileSync(path.join(legacy, 'history', 'sample.jsonl'), '{"rev":1}\n');

    fs.mkdirSync(path.join(studioDir, 'empty-legacy'), { recursive: true });
    fs.mkdirSync(path.join(studioDir, 'project-revisions'), { recursive: true });
    fs.writeFileSync(path.join(studioDir, 'project-revisions', 'sample.json'), '{"rev":2}\n');

    withAppData(appData, () => {
      const rootA = defaultStateRoot(appA);
      assert.equal(rootA, resolvePath(legacy));
      assert.equal(fs.readFileSync(path.join(stateLayout(appA).intake, 'sample', 'part.step'), 'utf8'), 'ISO-10303-21;\n');
      assert.equal(fs.readFileSync(path.join(stateLayout(appA).history, 'sample.jsonl'), 'utf8'), '{"rev":1}\n');
      assert.equal(defaultStateRoot(appA), rootA);
      assert.equal(defaultStateRoot(appLinkA), rootA);

      const rootB = defaultStateRoot(appB);
      assert.notEqual(rootB, rootA);
      assert.match(path.basename(rootB), /^app-[0-9a-f]{12}$/);
      assert.equal(fs.existsSync(path.join(stateLayout(appB).history, 'sample.jsonl')), false);

      fs.rmSync(appA, { recursive: true, force: true });
      assert.equal(defaultStateRoot(appB), rootB);

      const rootC = defaultStateRoot(appC);
      assert.match(path.basename(rootC), /^empty-legacy-[0-9a-f]{12}$/);

      const revRoot = defaultStateRoot(revisionsApp);
      assert.match(path.basename(revRoot), /^project-revisions-[0-9a-f]{12}$/);

      fs.mkdirSync(rootC, { recursive: true });
      fs.mkdirSync(path.join(studioDir, 'empty-legacy', 'history'), { recursive: true });
      assert.equal(defaultStateRoot(appC), rootC);
    });
  } finally {
    fs.rmSync(workspace, { recursive: true, force: true });
  }
});

test('a corrupt legacy marker prevents claiming the legacy directory', () => {
  const workspace = temporary();
  try {
    const app = path.join(workspace, 'owner-a', 'app');
    fs.mkdirSync(app, { recursive: true });
    const appData = path.join(workspace, 'appdata');
    const legacy = path.join(appData, 'Monolith', 'Studio', 'app');
    fs.mkdirSync(path.join(legacy, 'history'), { recursive: true });
    fs.writeFileSync(path.join(legacy, 'checkout.json'), '{not-json');

    const root = withAppData(appData, () => defaultStateRoot(app));
    assert.notEqual(root, resolvePath(legacy));
    assert.match(path.basename(root), /^app-[0-9a-f]{12}$/);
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
