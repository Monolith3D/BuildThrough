import assert from 'node:assert/strict';
import { test } from 'node:test';
import { formatStep, stepOverlaps } from '../../scripts/frames/played_schedule.ts';
import type { PlayedRow, PlayedStep } from '../../scripts/frames/played_schedule.ts';

const row = (set: string, channel: string, start: number, duration = 500, pool = 'xf|clips', staggered = true): PlayedRow =>
  ({ key: `occ|${set}_${channel}`, set, pool, staggered, channel, start, duration });
const step = (rows: PlayedRow[]): PlayedStep => ({ index: 2, key: 'clips', span: 1000, rows });

test('a part that turns while the one before it still moves is an overlap of its pool', () => {
  const played = step([row('a', 'translation', 0), row('a', 'rotation', 0), row('b', 'translation', 500), row('b', 'rotation', 0)]);
  assert.deepEqual(stepOverlaps(played), [['xf|clips', 'a', 'b', 500]]);
  assert.match(formatStep('3 / 48', played).at(-1) ?? '', /OVERLAP: a and b \(xf\|clips\) move together for 500 ms/);
});

test('parts in their own slots, queue feed, other pools and unstaggered parts are not overlaps', () => {
  const played = step([
    row('a', 'translation', 0), row('a', 'rotation', 0), row('b', 'translation', 500), row('b', 'rotation', 500),
    row('b', 'feed', 0),
    row('c', 'translation', 0, 500, 'xf|other'),
    row('d', 'translation', 0, 1000, 'set|d', false),
  ]);
  assert.deepEqual(stepOverlaps(played), []);
  const lines = formatStep('3 / 48', played);
  assert.equal(lines[0], '3 / 48 [clips] index 2 span 1000 ms');
  assert.ok(lines.includes('  b (staggered): translation 500-1000 ms x1, rotation 500-1000 ms x1, feed 0-500 ms x1'), lines.join('\n'));
  assert.match(lines.at(-1) ?? '', /overlap: none/);
});
