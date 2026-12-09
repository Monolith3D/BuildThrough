// The packager's on-demand TypeScript install spawns npm or pnpm. On Windows those
// are .cmd shims that run through the shell, which splits an unquoted path at
// its spaces, so the executable is quoted into one command line.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { installSpawn } from '../../pipeline/package_builder_deploy.ts';

const NPM = 'C:\\Program Files\\nodejs\\npm.CMD';
const ARGS = ['install', '--no-save', '--no-audit', '--no-fund', '--ignore-scripts', 'typescript@5.9.3'];

test('on Windows the executable is quoted into one shell command line with no argument list', () => {
  assert.deepEqual(installSpawn([NPM, ...ARGS], true), {
    file: '"C:\\Program Files\\nodejs\\npm.CMD" install --no-save --no-audit --no-fund --ignore-scripts typescript@5.9.3',
    args: [],
    shell: true,
  });
});

test('elsewhere the executable runs directly with its arguments', () => {
  assert.deepEqual(installSpawn(['/usr/bin/npm', ...ARGS], false), { file: '/usr/bin/npm', args: ARGS, shell: false });
});

test('an empty command is refused', () => {
  assert.throws(() => installSpawn([], true), /needs an executable/);
});
