// Local Builder state stays outside the publishable repository.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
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
      assert.equal(path.dirname(root), resolvePath(path.join(workspace, 'appdata', 'Monolith', 'Studio')));
      assert.match(path.basename(root), /^Monolith_Builder-[a-f0-9]{16}$/);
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

test('a state root inside the repository is rejected before any migration warning', t => {
  const folder = temporary();
  const saved = process.env.LOCALAPPDATA;
  try {
    const app = path.join(folder, 'Studio');
    fs.mkdirSync(path.join(app, 'Monolith', 'Studio', 'Studio'), { recursive: true });
    assert.throws(() => withEnv(path.join(app, 'runtime'), () => defaultStateRoot(app)), /outside the application repository/);
    const warn = t.mock.method(console, 'warn', () => {});
    process.env.LOCALAPPDATA = app;
    assert.throws(() => withEnv('', () => defaultStateRoot(app)), /outside the application repository/);
    assert.equal(warn.mock.calls.length, 0);
  } finally {
    if (saved === undefined) delete process.env.LOCALAPPDATA;
    else process.env.LOCALAPPDATA = saved;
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
    const outer = withEnv('', () => defaultStateRoot(nestedApp)), own = withEnv('', () => defaultStateRoot(standalone));
    assert.equal(outer, withEnv('', () => defaultStateRoot(repo)));
    assert.match(path.basename(outer), /^OuterRepo-[a-f0-9]{16}$/);
    assert.equal(path.dirname(own), resolvePath(path.join(os.homedir(), '.local', 'state', 'Monolith', 'Studio')));
    assert.match(path.basename(own), /^StandaloneRepo-[a-f0-9]{16}$/);

    assert.equal(withEnv('  ~  ', () => defaultStateRoot(standalone)), resolvePath(os.homedir()));
    assert.equal(withEnv('~/custom-state', () => defaultStateRoot(standalone)), resolvePath(path.join(os.homedir(), 'custom-state')));
    assert.equal(withEnv('~\\win-state', () => defaultStateRoot(standalone)), resolvePath(path.join(os.homedir(), 'win-state')));
    process.env.LOCALAPPDATA = '  ~/appdata-root  ';
    assert.equal(withEnv('', () => defaultStateRoot(standalone)), resolvePath(path.join(os.homedir(), 'appdata-root', 'Monolith', 'Studio', path.basename(own))));

    const external = path.join(folder, 'external-state');
    const layout = stateLayout(standalone, external);
    assert.deepEqual(layout, {
      root: resolvePath(external),
      intake: path.join(resolvePath(external), 'intake'),
      transactions: path.join(resolvePath(external), 'transactions'),
      guides: path.join(resolvePath(external), 'guides'),
      history: path.join(resolvePath(external), 'history'),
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

test('same-name checkouts keep separate imports and an alias reopens the same state', t => {
  const folder = temporary(), saved = process.env.LOCALAPPDATA;
  t.after(() => {
    if (saved === undefined) delete process.env.LOCALAPPDATA;
    else process.env.LOCALAPPDATA = saved;
    fs.rmSync(folder, { recursive: true, force: true });
  });
  const a = path.join(folder, 'a', 'app'), b = path.join(folder, 'b', 'app'), alias = path.join(folder, 'alias');
  for (const dir of [a, b]) fs.mkdirSync(dir, { recursive: true });
  fs.symlinkSync(a, alias, 'junction');
  const data = path.join(folder, 'data'), link = path.join(folder, 'data-link');
  const old = path.join(link, 'Monolith', 'Studio', 'app');
  fs.mkdirSync(data);
  fs.symlinkSync(data, link, 'junction');
  const files = ['intake', 'transactions', 'history', 'registry-backups'].map(dir => path.join(old, dir, 'saved'));
  for (const file of files) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, 'original');
  }
  const warn = t.mock.method(console, 'warn', () => {});
  withEnv('', () => {
    process.env.LOCALAPPDATA = path.relative(process.cwd(), link);
    const first = stateLayout(a), second = stateLayout(b);
    assert.notEqual(first.root, second.root);
    process.env.LOCALAPPDATA = data;
    assert.deepEqual(stateLayout(alias), first);
    assert.equal(warn.mock.calls.length, 2);
    const notice = String(warn.mock.calls[0]?.arguments[0]);
    for (const value of [resolvePath(old), first.root, STATE_ROOT_ENV]) assert.ok(notice.includes(value), notice);
    for (const file of files) assert.equal(fs.readFileSync(file, 'utf8'), 'original');
  });
  withEnv(old, () => assert.equal(stateLayout(a).root, stateLayout(b).root));
});
