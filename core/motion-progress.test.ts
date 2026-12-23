// How far a screw is in, and how far round, at every moment.
// Run: node --test core/motion-progress.test.ts

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { screwProgress, screwRunMs, screwTimeSplit, screwTurn, type ScrewThread } from './motion-progress.ts';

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

test('a hex head never turns so fast that it seems to go backwards at 60 pictures a second', () => {
  for (const pitchMm of [0.4, 0.5, 0.8, 1]) for (const travelMm of [0.3, 3, 10, 28]) for (const far of [2, 12, 30, 80]) {
    const thread = { pitchMm, travelMm }, run = screwRunMs(500, far, thread);
    let most = 0;
    for (let t = 0; t < run; t += 1000 / 60) most = Math.max(most, at(Math.min(1, (t + 1000 / 60) / run), far, thread).angle - at(t / run, far, thread).angle);
    assert.ok(most * 360 / TURN <= 24 + 1e-6, `${travelMm} mm at ${pitchMm} from ${far} mm turns ${most * 360 / TURN} degrees in a picture`);
  }
});
