// The ways out of a part in its thread, on real solids: a thread lets go only along its axis, and only on its open side.
import { scene, skip } from './joins_seat_ways.support.ts';
import assert from 'node:assert/strict';
import { test } from 'node:test';

test('a part leaves its thread only on the open side', { skip }, async () => {
  const { names, read } = scene('threads');
  const threaded = await read('threaded screw');
  for (const dir of ['+x', '-x', '+y', '-y']) assert.equal(threaded[dir]?.clear, false, `a screw goes ${dir} through its tapped collar: ${JSON.stringify(threaded[dir])}`);
  assert.deepEqual([threaded['+z']?.clear, threaded['+z']?.seatConfirmed], [true, undefined], `back out of its thread: ${JSON.stringify(threaded['+z'])}`);
  // Without a head either side may be open, and behind the thread the check cannot tell a floor from an open end.
  for (const name of ['threaded screw', 'blind screw']) {
    const way = (await read(name))['-z'];
    assert.ok(way?.clear === false || way?.seatConfirmed === false, `${name}, on through its thread: ${JSON.stringify(way)}`);
  }
  for (const name of ['headed screw', 'held screw']) {
    const ways = await read(name);
    assert.deepEqual([ways['+z']?.clear, ways['+z']?.seatConfirmed], [true, undefined], `${name}, towards its head: ${JSON.stringify(ways['+z'])}`);
    assert.equal(ways['-z']?.clear, false, `${name}, head first through the sheet: ${JSON.stringify(ways['-z'])}`);
  }
  // Parts that move together are judged each by its own thread, not by the first of them.
  const opposed = names.indexOf('opposed screws'), pair = { part: undefined, parts: [`other_${opposed}`, `mover_${opposed}`] };
  const [down, up, together] = [await read('opposed screws'), await read('opposed screws', { part: `other_${opposed}` }), await read('opposed screws', pair)];
  assert.deepEqual([down['-z']?.clear, down['-z']?.seatConfirmed, down['+z']?.clear], [true, undefined, false], JSON.stringify(down));
  assert.deepEqual([up['+z']?.clear, up['+z']?.seatConfirmed, up['-z']?.clear], [true, undefined, false], JSON.stringify(up));
  assert.deepEqual([together['+z']?.clear, together['-z']?.clear], [false, false], JSON.stringify(together));
  const nut = await read('nut on its bolt');
  assert.deepEqual([nut['-z']?.clear, nut['-z']?.seatConfirmed, nut['+z']?.clear === false || nut['+z']?.seatConfirmed === false], [true, false, true], JSON.stringify(nut));
});
