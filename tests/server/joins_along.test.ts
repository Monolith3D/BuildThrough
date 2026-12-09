// along on a selector: of the parts a name matches, those whose longest extent runs along a world axis in each
// configuration. Same-name rails of one assembly, some spanning X and some spanning Y, are told apart by it where
// name and containment cannot.
//
// Run from the repository root: node tests/server/joins_along.test.ts
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { normalizeSelector, type Problem } from '../../server/joins/model.ts';
import type { Seat } from '../../server/joins/project.ts';
import { longestAxis } from '../../server/joins/resolve.ts';
import type { Vec3 } from '../../server/joins/vec.ts';

const box = (size: Vec3): Seat => ({ world: [[1, 0, 0, 0], [0, 1, 0, 0], [0, 0, 1, 0], [0, 0, 0, 1]], box: { min: [0, 0, 0], max: size }, center: size.map(v => v / 2) as Vec3, fastener: null });

test('along reads the axis of the longest extent, and none where two are as long', () => {
  assert.equal(longestAxis(box([370, 20, 20])), 'x');
  assert.equal(longestAxis(box([20, 370, 20])), 'y');
  assert.equal(longestAxis(box([20, 20, 370])), 'z');
  assert.equal(longestAxis(box([200, 200, 10])), null, 'as long along x as along y');
  assert.equal(longestAxis(undefined), null);
});

test('along is a name selector field: x, y or z, a seatedIn holder\'s too, refused on positions and occurrence ids', () => {
  const ok: Problem[] = [];
  assert.deepEqual(normalizeSelector({ name: 'Rail', in: 'Top', along: 'x' }, 'base.part', ok, 'j'), { name: 'Rail', in: ['Top'], along: 'x' });
  // Clips seated in the rails spanning Y, not in the same-name ones spanning X.
  assert.deepEqual(normalizeSelector({ name: 'Clip', seatedIn: { name: 'Rail', along: 'y' } }, 'inputs[0].part', ok, 'j'), { name: 'Clip', seatedIn: { name: 'Rail', along: 'y' } });
  assert.deepEqual(ok, []);
  for (const bad of [{ name: 'Rail', along: 'X' }, { name: 'Rail', along: '+x' }, { name: 'Rail', along: 1 }, { occ: ['occ_1'], along: 'x' }, { name: 'Nut', seatedIn: { name: 'Rail', along: 'X' } }]) {
    const refused: Problem[] = [];
    normalizeSelector(bad, 'base.part', refused, 'j');
    assert.ok(refused.some(p => p.code === 'BAD_SHAPE' && (p.message.includes('along') || p.message.includes('seatedIn names the part'))), JSON.stringify(bad) + ' ' + JSON.stringify(refused));
  }
});
