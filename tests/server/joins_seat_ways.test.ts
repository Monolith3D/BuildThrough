// The ways out of a part that touches another one at its seat, through free-directions and the brief of its join, on real solids:
// what the cast lets slide out is confirmed by the movement check. Threads and a long slot have files of their own.
import { scene, skip, type Way } from './joins_seat_ways.support.ts';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { must } from '../../server/checked.ts';
import { freeDirections } from '../../server/joins/reads.ts';

test('a part leaves its seat only where nothing it touches stands in its way', { skip }, async () => {
  const { project, model, names, read } = scene('walls');
  for (const lips of ['0.8', '1.1', '1.5', '2', '3']) {
    const ways = await read(`nut ${lips}`);
    assert.equal(ways['+z']?.clear, false, `under lips of ${lips} mm: ${JSON.stringify(ways['+z'])}`);
    assert.equal(ways['+z'].blockedBy, `nut ${lips} receiver`);
    assert.ok((ways['+z'].freeMm ?? 9) < 1, JSON.stringify(ways['+z']));
    assert.deepEqual([ways['+y']?.clear, ways['+y']?.seatConfirmed], [true, undefined], `along its slot: ${JSON.stringify(ways['+y'])}`);
  }
  const screw = await read('set screw');
  for (const dir of ['+y', '-y', '+z', '-z']) assert.equal(screw[dir]?.clear, false, `a set screw goes ${dir}: ${JSON.stringify(screw[dir])}`);
  assert.equal(screw['+x']?.clear, true, JSON.stringify(screw['+x']));
  for (const name of ['sliding shaft', 'pressed shaft', 'block on a plate', 'thin shims']) {
    const way = (await read(name))['+z'];
    assert.deepEqual([way?.clear, way?.seatConfirmed], [true, undefined], `${name}: ${JSON.stringify(way)}`);
  }
  assert.equal((await read('thin shims'))['-z']?.clear, false);
  // Seen on the bench nothing is displaced: the slot is around the nut, as the cast looks at it.
  const onBench = await freeDirections(project, model, must(model.samples[0], 'the build'), `fit_${names.indexOf('nut on the bench')}`, { bench: true }) as unknown as { directions: Way[] }[];
  assert.equal(onBench.at(-1)?.directions.find(way => way.dir === '+z')?.clear, false, JSON.stringify(onBench.at(-1)));
  const [brief] = await freeDirections(project, model, must(model.samples[0], 'the build'), 'fit_0') as unknown as { directions: Way[] }[];
  assert.deepEqual(brief?.directions, Object.values(await read('nut 0.8')), 'the brief says the same');
});
