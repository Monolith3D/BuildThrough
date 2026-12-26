// Trying a read again: what may pass is asked for again for a while, what will not is told at once, and a package waits only once.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { patience, patientReader } from './patient-read.js';

const failed = (more: object = {}, name = 'TypeError') => Object.assign(new Error('failed'), { name }, more);
/** Runs `work` on a clock of its own, where only waiting takes time. */
async function onOwnClock(work: (waited: number[]) => Promise<void>): Promise<void> {
  const { wait } = patience, now = performance.now.bind(performance), waited: number[] = [];
  let clock = 0;
  performance.now = () => clock;
  patience.wait = ms => { waited.push(ms); clock += ms; return Promise.resolve(); };
  try { await work(waited); } finally { patience.wait = wait; performance.now = now; }
}
/** A read that fails with these errors, one after the other, and then answers. The last one stays when `forever`. */
const reads = (errors: Error[], forever = false) => { let n = 0; return { read: () => { const error = errors[forever ? Math.min(n, errors.length - 1) : n]; n++; return error ? Promise.reject(error) : Promise.resolve('there'); }, count: () => n }; };

test('a connection that comes back within ten seconds loses nothing', () => onOwnClock(async waited => {
  const one = reads([failed(), failed({ status: 503 }), failed({ status: 429 }), failed({ status: 408 })]);
  assert.equal(await patientReader()(one.read), 'there');
  assert.deepEqual([one.count(), waited], [5, [500, 1500, 3000, 5000]]);
}));

test('a file that does not exist, a document nobody can read and a cancelled read are not asked for again', () => onOwnClock(async waited => {
  for (const error of [failed({ status: 404 }), failed({ status: 403 }), failed({}, 'SyntaxError'), failed({}, 'AbortError')]) {
    const one = reads([error]);
    await assert.rejects(patientReader()(one.read), { message: 'failed' });
    assert.equal(one.count(), 1);
  }
  assert.deepEqual(waited, []);
}));

test('without a connection a package waits once, and then says of every file that it is not there', () => onOwnClock(async waited => {
  const read = patientReader(), gone = reads([failed({ status: 404 })]), tries: number[] = [];
  await assert.rejects(read(gone.read));
  for (let i = 0; i < 4; i++) { const one = reads([failed()], true); await assert.rejects(read(one.read)); tries.push(one.count()); }
  assert.deepEqual([tries, waited.reduce((sum, ms) => sum + ms, 0)], [[5, 3, 1, 1], 12_000]);
}));
