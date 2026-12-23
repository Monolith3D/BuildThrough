// Where the frame tools find the Builder checkout, and where the joins adapter
// writes frames. The checkout is the one holding the script, in a main checkout
// or a Git worktree alike. MONOLITH_STUDIO_ROOT and --builder-root override it
// where each tool reads them. Frames go to STUDIO_RENDER_DIR, or to a folder in
// the system temporary directory.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { after, test } from 'node:test';
import { gitExecutable } from '../../scripts/check_repository.ts';
import { BUILDER_ROOT, commandLineBuilderRoot, builderImport, useBuilderEnv } from '../../server/frames/studio_checkout.ts';
import { BUILDER_ROOT as JOINS_ROOT } from '../../server/joins/project.ts';
import { renderRoot } from '../../server/joins/render.ts';

const repo = path.resolve(import.meta.dirname, '../..');
const scratch = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'frames-checkout-paths-')));
/** Links into the repository, removed before the scratch folder so its removal never follows one. */
const links: string[] = [];
after(() => {
  for (const link of links) fs.rmSync(link, { force: true });
  fs.rmSync(scratch, { recursive: true, force: true });
});

/** Runs body with the named variables set (undefined removes one), then restores them. */
async function withEnv(values: Record<string, string | undefined>, body: () => unknown): Promise<void> {
  const saved = Object.fromEntries(Object.keys(values).map(name => [name, process.env[name]]));
  const apply = (from: Record<string, string | undefined>) => {
    for (const [name, value] of Object.entries(from)) if (value === undefined) delete process.env[name]; else process.env[name] = value;
  };
  apply(values);
  try { await body(); } finally { apply(saved); }
}

test('the checkout is the folder holding server/frames, the same one the joins server uses', async () => {
  assert.equal(BUILDER_ROOT, repo);
  assert.equal(JOINS_ROOT, repo);
  // The checkout's top level, or the folder of a larger repository that holds the Builder.
  const top = spawnSync(gitExecutable(), ['rev-parse', '--show-toplevel'], { cwd: import.meta.dirname, encoding: 'utf8' });
  const prefix = spawnSync(gitExecutable(), ['rev-parse', '--show-prefix'], { cwd: repo, encoding: 'utf8' });
  if (top.status === 0) assert.equal(fs.realpathSync.native(path.join(top.stdout.trim(), prefix.stdout.trim())), fs.realpathSync.native(repo), 'this run, main checkout or worktree');
  await withEnv({ MONOLITH_STUDIO_ROOT: undefined }, () => assert.equal(commandLineBuilderRoot([]), repo));
});

test('MONOLITH_STUDIO_ROOT replaces the checkout, and an empty value counts as unset', async () => {
  const other = path.join(scratch, 'other-checkout');
  await withEnv({ MONOLITH_STUDIO_ROOT: other }, () => assert.equal(commandLineBuilderRoot([]), other));
  await withEnv({ MONOLITH_STUDIO_ROOT: '' }, () => assert.equal(commandLineBuilderRoot([]), BUILDER_ROOT));
  const cwd = process.cwd();
  try {
    process.chdir(scratch);
    await withEnv({ MONOLITH_STUDIO_ROOT: 'relative-checkout' }, () => assert.equal(commandLineBuilderRoot([]), path.join(scratch, 'relative-checkout')));
  } finally { process.chdir(cwd); }
});

test('--builder-root and --builder on the command line win over MONOLITH_STUDIO_ROOT', async () => {
  const flagged = path.join(scratch, 'flagged');
  const second = path.join(scratch, 'second');
  const environment = path.join(scratch, 'environment');
  await withEnv({ MONOLITH_STUDIO_ROOT: environment }, () => {
    for (const argv of [['--builder-root', flagged], ['--builder', flagged], [`--builder-root=${flagged}`], [`--builder=${flagged}`], ['--dataset', 'x', '--builder-root', flagged]]) {
      assert.equal(commandLineBuilderRoot(argv), flagged, argv.join(' '));
    }
    assert.equal(commandLineBuilderRoot(['--builder', second, '--builder-root', flagged]), flagged, '--builder-root is read first');
    for (const argv of [['--builder-root'], ['--builder-root='], ['--builder='], ['--builder-roots', flagged]]) {
      assert.equal(commandLineBuilderRoot(argv), environment, `${argv.join(' ')} has no value and falls through`);
    }
  });
});

test('builderImport loads from the chosen checkout, and useBuilderEnv sets only MONOLITH_STUDIO_ROOT', async () => {
  const checkout = path.join(scratch, 'import-checkout');
  fs.mkdirSync(path.join(checkout, 'server'), { recursive: true });
  fs.writeFileSync(path.join(checkout, 'server', 'probe.ts'), 'export const from = import.meta.dirname;\n');
  assert.equal((await builderImport<{ from: string }>('server/probe.ts', checkout)).from, path.join(checkout, 'server'));
  await withEnv({ MONOLITH_STUDIO_ROOT: checkout }, async () => {
    assert.equal((await builderImport<{ from: string }>('server/probe.ts')).from, path.join(checkout, 'server'));
  });
  await withEnv({ MONOLITH_STUDIO_ROOT: undefined }, () => {
    const before = { ...process.env };
    useBuilderEnv();
    assert.equal(process.env['MONOLITH_STUDIO_ROOT'], BUILDER_ROOT);
    useBuilderEnv(path.join(checkout, 'server', '..'));
    assert.equal(process.env['MONOLITH_STUDIO_ROOT'], checkout);
    const changed = Object.keys({ ...before, ...process.env }).filter(name => before[name] !== process.env[name]);
    assert.deepEqual(changed, ['MONOLITH_STUDIO_ROOT']);
  });
});

test('frames go to STUDIO_RENDER_DIR, or to monolith-studio/joins-render in the system temporary directory (a folder other tools read, kept)', async () => {
  const fallback = path.join(os.tmpdir(), 'monolith-studio', 'joins-render');
  for (const unset of [undefined, '', '   ']) await withEnv({ STUDIO_RENDER_DIR: unset }, () => assert.equal(renderRoot(), fallback, JSON.stringify(unset)));
  const chosen = path.join(scratch, 'frames-out');
  await withEnv({ STUDIO_RENDER_DIR: chosen }, () => assert.equal(renderRoot(), chosen));
  await withEnv({ STUDIO_RENDER_DIR: `  ${chosen}  ` }, () => assert.equal(renderRoot(), chosen));
  const cwd = process.cwd();
  try {
    process.chdir(scratch);
    await withEnv({ STUDIO_RENDER_DIR: 'relative-out' }, () => assert.equal(renderRoot(), path.join(scratch, 'relative-out')));
  } finally { process.chdir(cwd); }
});

// The command line tools, run as their own processes from copies of
// server/frames in a throwaway main checkout and a Git worktree of it. Each copy
// reaches the repository's sibling server files through links. The copies have no
// core modules and no sequences, so the path each tool fails on names the code
// root it chose.
const git = gitExecutable();
const main = path.join(scratch, 'main');
const worktree = path.join(scratch, 'worktree');
const elsewhere = path.join(scratch, 'elsewhere');
function gitIn(cwd: string, ...args: string[]): void {
  const result = spawnSync(git, ['-c', 'user.name=Frame test', '-c', 'user.email=frame-test@example.invalid', ...args], { cwd, encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
}
fs.mkdirSync(main);
fs.mkdirSync(elsewhere);
fs.cpSync(path.join(repo, 'server', 'frames'), path.join(main, 'server', 'frames'), { recursive: true });
gitIn(main, 'init', '--quiet');
gitIn(main, 'add', 'server');
gitIn(main, 'commit', '--quiet', '-m', 'frame tools');
gitIn(main, 'worktree', 'add', '--quiet', '-b', 'side', worktree);
for (const checkout of [main, worktree]) {
  // The lens of the viewer is the one file of core/ the frame tools read before they look for a checkout.
  const lens = path.join(checkout, 'core', 'reference-frame.ts');
  fs.mkdirSync(path.dirname(lens));
  links.push(lens);
  fs.symlinkSync(path.join(repo, 'core', 'reference-frame.ts'), lens, 'file');
  for (const entry of fs.readdirSync(path.join(repo, 'server'), { withFileTypes: true })) {
    if (entry.name === 'frames') continue;
    const dst = path.join(checkout, 'server', entry.name);
    links.push(dst);
    fs.symlinkSync(path.join(repo, 'server', entry.name), dst, entry.isDirectory() ? 'junction' : 'file');
  }
}

function node(args: string[], env: Record<string, string | undefined> = {}): { status: number | null; output: string } {
  const base: Record<string, string | undefined> = { ...process.env, MONOLITH_STUDIO_ROOT: undefined, STUDIO_DATA_ROOT: undefined, NODE_TEST_CONTEXT: undefined, ...env };
  const clean = Object.fromEntries(Object.entries(base).filter((entry): entry is [string, string] => entry[1] !== undefined));
  const result = spawnSync(process.execPath, args, { cwd: elsewhere, encoding: 'utf8', env: clean, timeout: 60_000 });
  return { status: result.status, output: result.stdout + result.stderr };
}
const checkoutModule = (checkout: string) => pathToFileURL(path.join(checkout, 'server', 'frames', 'studio_checkout.ts')).href;
function checkoutProbe(checkout: string, env: Record<string, string | undefined> = {}): { root: string; chosen: string; env: string | null } {
  const code = `const m = await import(${JSON.stringify(checkoutModule(checkout))}); process.stdout.write(JSON.stringify({ root: m.BUILDER_ROOT, chosen: m.commandLineBuilderRoot([]), env: process.env.MONOLITH_STUDIO_ROOT ?? null }));`;
  const run = node(['--input-type=module', '-e', code], env);
  assert.equal(run.status, 0, run.output);
  return JSON.parse(run.output) as { root: string; chosen: string; env: string | null };
}
/** check_camera_frames reads MONOLITH_STUDIO_ROOT once, when it loads, into BUILDER_REPO. */
function cameraFramesRepo(checkout: string, env: Record<string, string | undefined> = {}): string {
  const url = pathToFileURL(path.join(checkout, 'server', 'frames', 'check_camera_frames.ts')).href;
  const run = node(['--input-type=module', '-e', `const m = await import(${JSON.stringify(url)}); process.stdout.write(m.BUILDER_REPO);`], env);
  assert.equal(run.status, 0, run.output);
  return run.output;
}

test('each copy of the tools resolves its own checkout, in a main checkout and in a worktree', () => {
  for (const checkout of [main, worktree]) {
    assert.deepEqual(checkoutProbe(checkout), { root: checkout, chosen: checkout, env: null }, 'importing sets nothing');
    assert.equal(cameraFramesRepo(checkout), checkout);
  }
});

test('the tools take MONOLITH_STUDIO_ROOT', () => {
  assert.deepEqual(checkoutProbe(main, { MONOLITH_STUDIO_ROOT: worktree }), { root: main, chosen: worktree, env: worktree });
  assert.equal(cameraFramesRepo(main, { MONOLITH_STUDIO_ROOT: worktree }), worktree);
  assert.equal(cameraFramesRepo(main, { MONOLITH_STUDIO_ROOT: '' }), main, 'empty counts as unset');
});

test('an empty MONOLITH_STUDIO_ROOT counts as unset in every tool', () => {
  assert.equal(checkoutProbe(main, { MONOLITH_STUDIO_ROOT: '' }).chosen, main);
});
