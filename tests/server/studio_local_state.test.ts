// Local Builder state stays outside the publishable repository.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { resolvePath } from '../../server/files.ts';
import { STATE_ROOT_ENV, defaultStateRoot, stateLayout } from '../../server/studio_local_state.ts';

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'builder-state-home-'));
process.env['HOME'] = home;
process.env['USERPROFILE'] = home;
delete process.env['XDG_STATE_HOME'];
delete process.env.LOCALAPPDATA;
test.after(() => fs.rmSync(home, { recursive: true, force: true }));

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
    assert.equal(path.dirname(own), resolvePath(path.join(os.homedir(), '.local', 'state', 'buildthrough')));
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

test('only an absolute XDG state home moves the default, and an explicit checkout folder still wins', t => {
  const app = path.join(home, 'checkout'), xdg = path.join(home, 'state');
  t.after(() => { delete process.env['XDG_STATE_HOME']; });
  const fallback = withEnv('', () => defaultStateRoot(app));
  process.env['XDG_STATE_HOME'] = 'relative';
  assert.equal(withEnv('', () => defaultStateRoot(app)), fallback);
  process.env['XDG_STATE_HOME'] = xdg;
  assert.equal(withEnv('', () => defaultStateRoot(app)), resolvePath(path.join(xdg, 'buildthrough', path.basename(fallback))));
  assert.equal(withEnv('~/custom', () => defaultStateRoot(app)), resolvePath(path.join(home, 'custom')));
  process.env['XDG_STATE_HOME'] = app;
  assert.throws(() => withEnv('', () => defaultStateRoot(app)), /outside the application repository/);
});

test('an upgrade never splits a checkout history or its shared revisions and accepts a link to the moved folder', t => {
  const app = path.join(home, 'upgrade'), state = path.join(home, '.local', 'state');
  const old = path.join(state, 'Monolith', 'Studio');
  t.after(() => {
    delete process.env['XDG_STATE_HOME'];
    fs.rmSync(state, { recursive: true, force: true });
  });
  withEnv('', () => {
    const target = defaultStateRoot(app), prior = path.join(old, path.basename(target));
    fs.mkdirSync(prior, { recursive: true });
    fs.writeFileSync(path.join(prior, 'saved'), 'original');
    assert.throws(() => defaultStateRoot(app), /Earlier Builder state remains/);
    const xdg = path.join(home, 'custom-state');
    process.env['XDG_STATE_HOME'] = xdg;
    assert.throws(() => defaultStateRoot(app), /Earlier Builder state remains/);
    assert.equal(fs.existsSync(xdg), false);
    delete process.env['XDG_STATE_HOME'];
    assert.equal(withEnv(prior, () => defaultStateRoot(app)), resolvePath(prior));
    fs.mkdirSync(path.join(old, 'project-revisions'));
    assert.throws(() => defaultStateRoot(path.join(home, 'another')), /Earlier Builder state remains/);
    assert.equal(fs.existsSync(path.dirname(target)), false);
    fs.renameSync(old, path.dirname(target));
    fs.symlinkSync(path.dirname(target), old, 'junction');
    assert.equal(defaultStateRoot(app), target);
    assert.equal(fs.readFileSync(path.join(target, 'saved'), 'utf8'), 'original');
    process.env['XDG_STATE_HOME'] = xdg;
    assert.equal(defaultStateRoot(app), resolvePath(path.join(xdg, 'buildthrough', path.basename(target))));
  });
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
