// How far a screw is in, and how far round, at every moment.
// Run: node --test core/motion-progress.test.ts

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { screwProgress, screwTimeSplit, screwTurn, type ScrewThread } from './motion-progress.ts';

const TURN = 2 * Math.PI;
const near = (actual: number, expected: number, message: string): void => assert.ok(Math.abs(actual - expected) < 1e-9, `${message}: expected ${expected}, got ${actual}`);
const at = (time: number, far: number, thread?: ScrewThread, ms?: number) => { const progress = screwProgress(time, far, thread); return { progress, angle: screwTurn(progress, far, thread, ms).angle }; };

test('a screw without a known thread turns once over its last 5 mm', () => {
  near(at(1, 20).angle, 0, 'it lands straight');
  for (const time of [0, screwTimeSplit(20) ?? 1]) near(at(time, 20).angle, -TURN, 'nothing turns before the last 5 mm');
});

test('a known thread turns at its own pitch, only from where the threads meet to the seat', () => {
  const thread = { pitchMm: 0.8, travelMm: 10 }, far = 30, turns = 13, meets = screwTimeSplit(far, thread) ?? 0;
  near(at(1, far, thread).angle, 0, 'it lands straight');
  for (const time of [0, meets]) near(at(time, far, thread).angle, -turns * TURN, '10 mm of 0.8 pitch are 13 whole turns, and the approach does not turn');
  near((1 - at(meets, far, thread).progress) * far, turns * 0.8, 'turning starts less than one pitch before the threads meet');
  for (const time of [meets + 0.1, 0.5, 0.9]) { const { progress, angle } = at(time, far, thread); near(-angle / TURN, (1 - progress) * far / 0.8, 'one turn moves the screw by one pitch'); }
});

test('on the screen a hex head never turns so fast that it seems to go backwards at 60 pictures a second', () => {
  for (const ms of [100, 180, 250, 320, 400, 500]) for (const pitchMm of [0.4, 0.5, 0.8, 1, 8]) for (const travelMm of [0.3, 3, 10, 28]) for (const far of [2, 12, 30, 80]) {
    const thread = { pitchMm, travelMm }, says = `${travelMm} mm at ${pitchMm} from ${far} mm in ${ms} ms`, turns = -at(0, far, thread, ms).angle / TURN;
    let most = 0;
    for (let t = 0; t < ms; t += 1000 / 60) most = Math.max(most, at(Math.min(1, (t + 1000 / 60) / ms), far, thread, ms).angle - at(t / ms, far, thread, ms).angle);
    assert.ok(most > 0 && most * 360 / TURN <= 25 + 1e-6, `${says} turns ${most * 360 / TURN} degrees in a picture`);
    near(at(1, far, thread, ms).angle, 0, `${says} lands straight`);
    assert.ok(turns <= -at(0, far, thread).angle / TURN + 1e-9 && (turns < 1 || Math.abs(turns - Math.round(turns)) < 1e-9), `${says} makes ${turns} turns: whole ones, a part of one only when no whole one fits, and never more than the thread has`);
  }
});

test('a screw takes the same share of its time to its thread whether that turns once or fifty times', () => {
  for (const travelMm of [3, 10, 28]) for (const far of [30, 80]) {
    const [once, often] = [{ pitchMm: travelMm, travelMm }, { pitchMm: travelMm / 50, travelMm }].map(thread => screwTimeSplit(far, thread) ?? 0);
    near(often ?? 0, once ?? 1, `${travelMm} mm of thread from ${far} mm`);
    assert.ok((once ?? 1) <= 0.5, 'at least half of the time is left for the thread');
  }
});
