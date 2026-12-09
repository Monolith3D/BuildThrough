// The shared set-up (.github/actions/setup/action.yml) skips the install when node_modules is
// restored, so the restored copy must match both package.json and the lockfile. The checks job
// runs this file: node --test 'scripts/ci/*.test.ts'
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';

const action = fs.readFileSync(new URL('../../.github/actions/setup/action.yml', import.meta.url), 'utf8');

test('the node_modules cache key covers package.json and the lockfile', () => {
  const key = action.match(/^\s+key: (node-modules-.*)$/m)?.[1];
  assert.ok(key, 'node_modules cache key not found');
  const hashed = key.match(/hashFiles\(([^)]*)\)/)?.[1] ?? '';
  for (const file of ['package.json', 'pnpm-lock.yaml']) assert.ok(hashed.includes(`'${file}'`), `${file} is not in the key: ${key}`);
});

test('only a cache hit skips the frozen install', () => {
  const install = action.match(/- if: (.*)\n\s+shell: bash\n\s+run: pnpm install --frozen-lockfile$/m);
  assert.ok(install, 'frozen install step not found');
  assert.equal(install[1], "steps.modules.outputs.cache-hit != 'true'");
});
