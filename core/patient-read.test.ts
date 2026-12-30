// Trying a read again: what may pass is asked for again for a while, what will not is told at once, and a package waits only once.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { answered, isAbsent, patience, patientReader } from './patient-read.ts';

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

test('a read that hangs is given up after half a minute and asked for again, one that keeps arriving goes on', () => onOwnClock(async waited => {
  const { limit } = patience, limits: { ms: number; run: () => void; off: boolean }[] = [], signals: AbortSignal[] = [];
  patience.limit = (ms, run) => { const own = { ms, run, off: false }; limits.push(own); return () => { own.off = true; }; };
  try {
    const answer = patientReader()(({ signal, moving }) => { moving(); return signals.push(signal) > 1 ? Promise.resolve('there') : new Promise<string>(() => undefined); });
    assert.deepEqual(limits.map(({ ms, off }) => [ms, off]), [[30_000, true], [30_000, false]], 'what arrives starts the half minute again');
    limits[1]?.run();
    assert.equal(await answer, 'there');
    assert.deepEqual([signals.map(({ aborted }) => aborted), waited, limits.every(({ off }) => off)], [[true, false], [500], true]);
  } finally { patience.limit = limit; }
}));

test('a file that does not exist, a document nobody can read and a cancelled read are not asked for again', () => onOwnClock(async waited => {
  for (const error of [failed({ status: 404 }), failed({ status: 403 }), failed({}, 'SyntaxError'), failed({}, 'AbortError')]) {
    const one = reads([error]);
    await assert.rejects(patientReader()(one.read), { message: 'failed' });
    assert.equal(one.count(), 1);
  }
  assert.deepEqual(waited, []);
}));

test('a web page instead of a file is a file that is not there, as on a site that answers every address', () => {
  const give = (status: number, type: string) => () => answered(new Response('x', { status, headers: { 'Content-Type': type } }), 'a.json'), told = (ask: () => unknown) => { try { ask(); return null; } catch (error) { return [(error as Error).message, isAbsent(error)]; } };
  assert.deepEqual([give(200, 'application/json'), give(200, 'text/html; charset=utf-8'), give(404, 'text/plain'), give(403, 'text/html'), give(503, 'text/plain')].map(told), [null, ['a.json HTTP 404', true], ['a.json HTTP 404', true], ['a.json HTTP 403', false], ['a.json HTTP 503', false]]);
});

test('without a connection a package waits once, and then says of every file that it is not there', () => onOwnClock(async waited => {
  const read = patientReader(), gone = reads([failed({ status: 404 })]), tries: number[] = [];
  await assert.rejects(read(gone.read));
  for (let i = 0; i < 4; i++) { const one = reads([failed()], true); await assert.rejects(read(one.read)); tries.push(one.count()); }
  assert.deepEqual([tries, waited.reduce((sum, ms) => sum + ms, 0)], [[5, 3, 1, 1], 12_000]);
}));
