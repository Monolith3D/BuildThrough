// The sets and versioned maps the resolver keeps its parts in (server/joins/part_set.ts, server/joins/timeline.ts).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BitBuilder, PartSet, PartTable, sharingParts } from '../../server/joins/part_set.ts';
import { Snapshot, Timeline } from '../../server/joins/timeline.ts';

test('Timeline, Snapshot, PartSet and BitBuilder preserve versioned history, immutability and bitset ops', () => {
  const tl = new Timeline<number>();
  assert.equal(tl.version, 0); assert.equal(tl.size, 0); assert.equal(tl.get('a'), undefined); assert.equal(tl.has('a'), false);
  const v0 = tl.view(); assert.equal(v0.size, 0); assert.equal(v0.get('a'), undefined);
  tl.set('a', 1); tl.set('a', 1); assert.equal(tl.version, 1); assert.equal(tl.size, 1);
  const v1 = tl.view(); assert.equal(tl.view(), v1);
  tl.set('b', 2); tl.set('a', 3); tl.set('a', 4); tl.set('a', 5);
  const v5 = tl.view(); assert.equal(v5.get('a'), 5); assert.equal(tl.valueAt('a', 3), 3); assert.equal(tl.valueAt('a', 0), undefined);
  assert.equal(tl.delete('missing'), false); assert.equal(tl.delete('a'), true); assert.equal(tl.delete('a'), false);
  const vDel = tl.view(); assert.equal(vDel.has('a'), false); assert.deepEqual([...vDel.keys()], ['b']);
  tl.set('a', 9); assert.deepEqual([...tl.view().entries()], [['b', 2], ['a', 9]]);
  assert.deepEqual([...v5.keys()], ['a', 'b']); assert.deepEqual([...v5.values()], [5, 2]);
  const seen: [string, number][] = []; v5.forEach((val, key) => seen.push([key, val])); assert.deepEqual(seen, [['a', 5], ['b', 2]]);
  assert.throws(() => (v5 as Map<string, number>).set('c', 1), /read only/);
  assert.throws(() => (v5 as Map<string, number>).delete('a'), /read only/);
  assert.throws(() => (v5 as Map<string, number>).clear(), /read only/);
  const lazySnap = new Snapshot<number>(k => k === 'x' ? 7 : undefined, () => ['x']);
  assert.equal(lazySnap.size, 1); assert.equal(lazySnap.has('x'), true);
  const fnSnap = new Snapshot<number>(k => k === 'x' ? 7 : undefined, () => ['x'], () => 1);
  assert.equal(fnSnap.size, 1);
  tl.clear(); assert.equal(tl.size, 0); assert.deepEqual([...tl], []);

  const table = new PartTable(Array.from({ length: 70 }, (_, i) => `p${i}`));
  sharingParts(() => {
    const s1 = PartSet.of(['p1', 'p35', 'p66']), s2 = PartSet.of(['p35', 'p66', 'p67']);
    const b = new BitBuilder(s1, table).add('p2').delete('p1');
    assert.deepEqual([...b.freeze()], ['p2', 'p35', 'p66']);
    assert.deepEqual([...s1.without(s2)], ['p1']);
    assert.deepEqual([...s1.union(s2)], ['p1', 'p35', 'p66', 'p67']);
    const b4 = new BitBuilder(undefined, table).addIntersect4(s1, s2, s1, s2);
    assert.deepEqual([...b4.freeze()], ['p35', 'p66']);
    b4.deleteSpan(PartSet.of(['p35'])).addWhere(s1, p => p === 'p1');
    assert.deepEqual([...b4.freeze()], ['p1', 'p66']);
    const rem: string[] = [], add: string[] = [];
    s1.forEachDiff(s2, p => rem.push(p), p => add.push(p));
    assert.deepEqual(rem, ['p1']); assert.deepEqual(add, ['p67']);
  }, table);
});
