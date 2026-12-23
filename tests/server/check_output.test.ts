// Single-use check output (server/check_output.ts): a check
// answers in kilobytes, and its full per-part output is written only on request, only under the ephemeral root, never
// in a graph store or the workspace, and never past its cap.
//
// Run from the repository root: node --test tests/server/check_output.test.ts
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { FullOutputCapExceeded, FullOutputError, ephemeralRoot, fullOutputCap, fullOutputPath, refusedFullOutput, writeCappedJson, writeCappedOutput } from '../../server/check_output.ts';

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'check-output-'));
const ephemeral = path.join(scratch, 'ephemeral');
fs.mkdirSync(ephemeral);
const env = { MONOLITH_EPHEMERAL_DIR: ephemeral } as NodeJS.ProcessEnv;
test.after(() => fs.rmSync(scratch, { recursive: true, force: true }));

test('the ephemeral root is MONOLITH_EPHEMERAL_DIR, else builder-check-output in the system temp folder', () => {
  assert.equal(ephemeralRoot(env), ephemeral);
  assert.equal(ephemeralRoot({}), path.resolve(path.join(os.tmpdir(), 'builder-check-output')));
  const file = fullOutputPath(null, 'camera frames', 'review.json', env);
  assert.equal(path.dirname(path.dirname(file)), ephemeral);
  assert.match(path.basename(path.dirname(file)), /^camera-frames-\d{8}T\d{6}Z-\d+-[0-9a-f]{6}$/);
});

test('a full output is refused outside the ephemeral root, in a store, in the workspace, and as a second format', () => {
  assert.match(String(refusedFullOutput(path.join(scratch, 'elsewhere.json'), env)), /outside the ephemeral root/);
  const store = path.join(ephemeral, 'store');
  fs.mkdirSync(path.join(store, '.state'), { recursive: true });
  fs.writeFileSync(path.join(store, '.state', 'example.history.jsonl'), '');
  assert.match(String(refusedFullOutput(path.join(store, 'example', 'x.json'), { ...env, JOINS_STORE_DIR: store })), /join store JOINS_STORE_DIR/);
  assert.match(String(refusedFullOutput(path.join(store, 'deep', 'x.json'), env)), /inside the join graph store/);
  // The workspace MONOLITH_ROOT names, and its projects folder, are refused even inside the ephemeral root. Without the
  // variable no folder is taken for the workspace.
  const workspace = path.join(ephemeral, 'workspace');
  assert.match(String(refusedFullOutput(path.join(workspace, 'projects', 'example', 'graph', 'x.json'), { ...env, MONOLITH_ROOT: workspace })), /project folders/);
  assert.match(String(refusedFullOutput(path.join(workspace, 'scratch', 'x.json'), { ...env, MONOLITH_ROOT: workspace })), /inside the workspace/);
  assert.equal(refusedFullOutput(path.join(workspace, 'scratch', 'x.json'), env), null);
  assert.match(String(refusedFullOutput(path.join(ephemeral, 'run', 'x.finite-json'), env)), /second format/);
  assert.match(String(refusedFullOutput(path.join(ephemeral, 'run', 'x.compact.json'), env)), /second format/);
  const repository = path.join(ephemeral, 'checkout');
  assert.match(String(refusedFullOutput(path.join(repository, 'x.json'), env, [repository])), /repository keeps no check output/);
  assert.equal(refusedFullOutput(path.join(ephemeral, 'run', 'x.json'), env), null);
  assert.throws(() => fullOutputPath(path.join(store, 'x.json'), 'tool', 'x.json', env), FullOutputError);
  // A symlink into the store does not hide it.
  fs.symlinkSync(store, path.join(ephemeral, 'alias'));
  assert.match(String(refusedFullOutput(path.join(ephemeral, 'alias', 'x.json'), env)), /join graph store/);
});

test('a write past its cap is stopped and leaves nothing; one under it is renamed into place', () => {
  const file = path.join(ephemeral, 'capped', 'big.json');
  assert.throws(() => writeCappedOutput(file, 1024, write => { for (let i = 0; i < 100; i++) write('x'.repeat(100)); }), FullOutputCapExceeded);
  assert.deepEqual(fs.readdirSync(path.dirname(file)), []);
  assert.equal(writeCappedJson(file, 1024, { a: 1 }), 8);
  assert.equal(fs.readFileSync(file, 'utf8'), '{"a":1}\n');
  assert.deepEqual(fs.readdirSync(path.dirname(file)), ['big.json']);
  assert.equal(fullOutputCap(null, {}), 200 * 1024 * 1024);
  assert.equal(fullOutputCap(null, { MONOLITH_FULL_OUTPUT_CAP_MB: '50' }), 50 * 1024 * 1024);
  assert.equal(fullOutputCap(1, {}), 1024 * 1024);
  assert.throws(() => fullOutputCap(-1, {}), FullOutputError);
});

test('the partial file of a full output is created exclusively and never follows a symlink', () => {
  const store = path.join(ephemeral, 'protected-store');
  fs.mkdirSync(store, { recursive: true });
  const protectedFile = path.join(store, 'graph.json');
  fs.writeFileSync(protectedFile, 'the graph');
  const file = path.join(ephemeral, 'linked', 'out.json');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.symlinkSync(protectedFile, `${file}.${process.pid}.partial`);
  assert.throws(() => writeCappedJson(file, 1024, { a: 1 }), FullOutputError);
  assert.equal(fs.readFileSync(protectedFile, 'utf8'), 'the graph', 'the protected file is untouched');
  assert.ok(!fs.existsSync(file));
});
