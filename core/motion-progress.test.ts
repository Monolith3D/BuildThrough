// How far a screw is in, and how far round, at every moment.
// Run: node --test core/motion-progress.test.ts

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { screwProgress, screwTimeSplit, screwTurn, seenTurn, type ScrewThread } from './motion-progress.ts';

const TURN = 2 * Math.PI;
const near = (actual: number, expected: number, message: string): void => assert.ok(Math.abs(actual - expected) < 1e-9, `${message}: expected ${expected}, got ${actual}`);
const at = (time: number, far: number, thread?: ScrewThread) => { const progress = screwProgress(time, far, thread); return { progress, angle: screwTurn(progress, far, thread).angle }; };

test('a screw without a known thread turns once over its last 5 mm', () => {
  near(at(1, 20).angle, TURN, 'it lands on a whole turn');
  near(at(screwTimeSplit(20) ?? 1, 20).angle, 0, 'nothing turns before the last 5 mm');
});

test('a known thread turns at its own pitch, only from where the threads meet to the seat', () => {
  const thread = { pitchMm: 0.8, travelMm: 10 }, far = 30, turns = 13, meets = screwTimeSplit(far, thread) ?? 0;
  near(at(1, far, thread).angle, turns * TURN, '10 mm of 0.8 pitch lands on 13 whole turns');
  near(at(meets, far, thread).angle, 0, 'the approach does not turn');
  near((1 - at(meets, far, thread).progress) * far, turns * 0.8, 'turning starts less than one pitch before the threads meet');
  for (const time of [meets + 0.1, 0.5, 0.9]) { const { progress, angle } = at(time, far, thread); near(angle / TURN + (1 - progress) * far / 0.8, turns, 'one turn moves the screw by one pitch'); }
});

test('on the screen a hex head never turns so fast that it seems to go backwards at 60 pictures a second, and it starts and lands straight', () => {
  for (const ms of [100, 180, 250, 320, 400, 500]) for (const pitchMm of [0.4, 0.5, 0.8, 1, 8]) for (const travelMm of [0.3, 3, 10, 28]) for (const far of [2, 12, 30, 80]) {
    const thread = { pitchMm, travelMm }, says = `${travelMm} mm at ${pitchMm} from ${far} mm in ${ms} ms`, seen = (time: number) => seenTurn(Math.min(1, time / ms), ms, far, thread) / TURN;
    let most = 0;
    for (let t = 0; t < ms; t += 1000 / 60) most = Math.max(most, seen(t + 1000 / 60) - seen(t));
    assert.ok(most * 360 <= 25 + 1e-6, `${says} turns ${most * 360} degrees in a picture`);
    near(seen(0), 0, `${says} starts straight`);
    near(seen(ms), Math.round(seen(ms)), `${says} makes whole turns`);
    assert.ok(seen(ms) <= at(1, far, thread).angle / TURN && seen(ms) >= (ms < 240 ? 0 : 1), `${says} makes ${seen(ms)} turns: one at least when there is time for it, never more than the thread has`);
  }
});

test('with time for it a screw turns only in its thread, and a quick one once on its whole way', () => {
  const thread = { pitchMm: 0.8, travelMm: 10 }, meets = screwTimeSplit(30, thread) ?? 0;
  assert.deepEqual([seenTurn(meets, 500, 30, thread), seenTurn(1, 500, 30, thread) / TURN], [0, 1]);
  assert.deepEqual([0.25, 0.5, 1].map(time => seenTurn(time, 250, 30, thread) / TURN), [0.25, 0.5, 1]);
  assert.equal(seenTurn(1, 100, 30, thread), 0, 'too quick to be seen turning');
});

test('a screw takes the same share of its time to its thread whether that turns once or fifty times', () => {
  for (const travelMm of [3, 10, 28]) for (const far of [30, 80]) {
    const [once, often] = [{ pitchMm: travelMm, travelMm }, { pitchMm: travelMm / 50, travelMm }].map(thread => screwTimeSplit(far, thread) ?? 0);
    near(often ?? 0, once ?? 1, `${travelMm} mm of thread from ${far} mm`);
    assert.ok((once ?? 1) <= 0.5, 'at least half of the time is left for the thread');
  }
});
