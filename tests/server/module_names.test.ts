// The names a site plugin or a project test may import (server/module_names.ts).
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import * as THREE from 'three';
import * as state from '../../core/state.ts';
import '../../server/module_names.ts';

test('a file outside the engine shares the modules of the engine under every name', async () => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'module-names-'));
  const load = (text: string): Promise<Record<string, unknown>> => {
    const file = path.join(folder, `${String(fs.readdirSync(folder).length)}.ts`);
    fs.writeFileSync(file, text);
    return import(pathToFileURL(file).href) as Promise<Record<string, unknown>>;
  };
  try {
    fs.writeFileSync(path.join(folder, 'own.ts'), 'export const own: number = 7;\n');
    const plugin = await load("export { ST as core } from 'buildthrough/core/state.js';\nexport { ST as alias } from '@builder/core/state.js';\nexport { Object3D } from 'three';\nexport { own } from './own.js';\n");
    assert.equal(plugin['core'], state.ST);
    assert.equal(plugin['alias'], state.ST);
    assert.equal(plugin['Object3D'], THREE.Object3D);
    assert.equal(plugin['own'], 7);
    fs.writeFileSync(path.join(folder, 'part.cjs'), 'module.exports = 5;\n');
    fs.writeFileSync(path.join(folder, 'whole.cjs'), "module.exports = require('./part.cjs');\n");
    assert.equal(createRequire(import.meta.url)(path.join(folder, 'whole.cjs')), 5, 'a package that uses require is left alone');
    const byPath = await import(new URL('../../core/state.js', import.meta.url).href) as typeof state;
    assert.equal(byPath.ST, state.ST, 'the JavaScript name of an engine module is the same module');
    for (const name of ['buildthrough/core/../server/files.js', 'buildthrough/core/', '@builder/core//state.js']) await assert.rejects(load(`import '${name}';\n`), /invalid core import/, name);
    fs.writeFileSync(path.join(folder, 'tool.ts'), "import { ST } from '@builder/core/state.js';\nconsole.log(typeof ST);\n");
    const runner = path.resolve(import.meta.dirname, '../../scripts/run_js_tests.ts');
    const tool = spawnSync(process.execPath, ['--import', pathToFileURL(runner).href, path.join(folder, 'tool.ts')], { encoding: 'utf8' });
    assert.equal(tool.stdout, 'object\n', `a tool of a project repository gets the names by importing the test runner: ${tool.stderr}`);
  } finally { fs.rmSync(folder, { recursive: true, force: true }); }
});
