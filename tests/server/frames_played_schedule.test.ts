import assert from 'node:assert/strict';
import { test } from 'node:test';
import { formatStep } from '../../scripts/frames/played_schedule.ts';

test('a played step is told set by set, each channel with its time', () => {
  const row = (set: string, channel: string, start: number) => ({ key: `occ|${set}`, set, channel, start, duration: 500 });
  assert.deepEqual(formatStep('3 / 48', { index: 2, key: 'clips', span: 1000, rows: [row('a', 'translation', 0), row('a', 'translation', 0), row('b', 'feed', 0), row('b', 'rotation', 500)] }),
    ['3 / 48 [clips] index 2 span 1000 ms', '  a: translation 0-500 ms x2', '  b: feed 0-500 ms x1, rotation 500-1000 ms x1']);
});
