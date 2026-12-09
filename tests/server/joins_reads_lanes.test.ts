// Geometry reads in lanes: each lane asks its own reads worker, so an array of reads runs side by side,
// and a worker's generation is its own (a design loaded in one worker is never taken as loaded in another).
import './enclosure_fixture.support.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ReadsWorker, inLane, lanesFor, readsInLanes, readsWorker } from '../../server/joins/solidcraft.ts';
import { loadProject } from '../../server/joins/project.ts';

const echo = (): { file: string; args: string[] } => ({ file: process.execPath, args: ['-e', 'process.stdout.write(JSON.stringify({ready:true})+"\\n"); require("readline").createInterface({input:process.stdin}).on("line", () => process.stdout.write(JSON.stringify({ok:true, pid:process.pid})+"\\n"))'] });

test('requests that load one project at once share it: a model built for one is the model of the other', async () => {
  const [a, b] = await Promise.all([loadProject('enclosure'), loadProject('enclosure')]);
  assert.equal(a, b);
  assert.equal(await loadProject('enclosure'), a, 'the loaded project stays cached');
});

test('reads in different lanes ask different workers, each with its own generation', async () => {
  const [main, other] = lanesFor(2);
  assert.ok(main && other);
  const generations = await Promise.all([main, other].map(lane => inLane(lane, () => Promise.resolve(readsInLanes.generation))));
  assert.equal(generations[0], readsWorker.generation, 'the main lane reads on the process worker');
  assert.notEqual(generations[0], generations[1], 'another lane reads on a worker of its own');
});

test('a reads worker keeps its generation when it first starts and takes a new one when started again', async () => {
  const worker = new ReadsWorker(echo);
  try {
    const before = worker.generation;
    const first = await worker.request({ op: 'ping' }, 10000);
    assert.equal(first['ok'], true);
    assert.equal(worker.generation, before, 'the first start loses nothing it had loaded');
    worker.kill();
    const again = await worker.request({ op: 'ping' }, 10000);
    assert.notEqual(again['pid'], first['pid']);
    assert.notEqual(worker.generation, before, 'a worker started again has a new generation');
    assert.notEqual(worker.generation, new ReadsWorker(echo).generation, 'no two workers share a generation');
  } finally {
    worker.kill();
  }
});

test('an array whose geometry engine cannot be loaded still answers each lookup on its own', () => {
  const store = fs.mkdtempSync(path.join(os.tmpdir(), 'joins-lanes-'));
  try {
    const run = spawnSync(process.execPath, ['scripts/joins.ts', '-'], { cwd: path.resolve(import.meta.dirname, '../..'), encoding: 'utf8',
      input: JSON.stringify([{ op: 'facts', dataset: 'enclosure' }, { op: 'facts', dataset: 'enclosure' }]),
      env: { ...process.env, JOINS_STORE_DIR: store, MONOLITH_STUDIO_REVISION_DIR: path.join(store, 'project-revisions'), STUDIO_GEOMETRY_ENGINE: path.join(store, 'missing-engine.js') + '#create' } });
    const answers = JSON.parse(run.stdout) as { op: string; ok: boolean }[];
    assert.deepEqual(answers.map(a => [a.op, a.ok]), [['facts', true], ['facts', true]]);
  } finally {
    fs.rmSync(store, { recursive: true, force: true });
  }
});

// The old child retires only after the replacement has received its request. Its
// exit is acknowledged before the replacement replies, making the overlap exact.
for (const stop of ['kill', 'close'] as const) for (const lateReply of [false, true]) {
  test(`a retired reads worker cannot consume its replacement's request (${stop}, late reply ${lateReply})`, { timeout: 20000 }, async () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'reads-retirement-'));
    let count = 0;
    const worker = new ReadsWorker(() => ({ file: process.execPath, args: ['-e', `
      const fs = require('node:fs'), path = require('node:path');
      const role = process.argv[1], root = process.argv[2], late = process.argv[3] === 'true';
      const released = path.join(root, 'release'), acknowledged = path.join(root, 'ack');
      let retiring = false;
      const retire = () => {
        if (retiring || role !== 'old') return;
        retiring = true;
        const watch = setInterval(() => {
          if (!fs.existsSync(released)) return;
          clearInterval(watch);
          if (late) process.stdout.write(JSON.stringify({ok:true, role:'retired'})+'\\n');
          setTimeout(() => process.exit(0), 5);
        }, 5);
      };
      if (role === 'old') { setInterval(() => {}, 1000); process.on('SIGTERM', retire); }
      const lines = require('node:readline').createInterface({input:process.stdin});
      lines.on('close', retire);
      lines.on('line', line => {
        const request = JSON.parse(line);
        if (request.op !== 'survive') { process.stdout.write(JSON.stringify({ok:true,role})+'\\n'); return; }
        fs.writeFileSync(released, 'replacement request received');
        const watch = setInterval(() => {
          if (!fs.existsSync(acknowledged)) return;
          clearInterval(watch); process.stdout.write(JSON.stringify({ok:true,role})+'\\n');
        }, 5);
      });
      process.stdout.write(JSON.stringify({ready:true})+'\\n');
    `, count++ === 0 ? 'old' : 'replacement', directory, String(lateReply)] }));
    let retired: ChildProcess | null = null;
    try {
      assert.equal((await worker.request({ op: 'ping' }, 10000)).role, 'old');
      // Observe the fixture child's public exit event, without altering worker state.
      retired = (worker as unknown as { proc: ChildProcess }).proc;
      const exited = once(retired, 'exit');
      worker[stop]();
      const reply = worker.request({ op: 'survive' }, 10000).then(value => ({ value }), (error: unknown) => ({ error }));
      await exited;
      fs.writeFileSync(path.join(directory, 'ack'), 'retired child exited');
      const result = await reply;
      assert.ok('value' in result, 'the replacement request was rejected by the retired worker: ' + ('error' in result ? String(result.error) : ''));
      assert.equal(result.value.role, 'replacement', 'a retired reply cannot answer a new worker request');
    } finally {
      worker.kill();
      retired?.kill('SIGKILL');
      fs.rmSync(directory, { recursive: true, force: true });
    }
  });
}
