// The frame a geometry read fits from the parts it has loaded (server/joins/reads.ts placementsFrame), and
// whether a part's source geometry sits on its Builder seat under it (seatOffset). Shaped on the cold-read
// case: a cold read loads one anchor and the part asked, and the anchor (a screw) is a part the Builder keeps
// in a frame of its own (its axis along its own x), so its placement matrix implies a frame no other part
// sits in. That frame used to win the tie and refuse every left and right motor plate 1069 to 1402 off its seat.
//
// Run from the repository root: node tests/server/joins_reads_frame.test.ts
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { placementsFrame, seatOffset } from '../../server/joins/reads.ts';
import type { Mat } from '../../server/numeric.ts';
import type { Vec3 } from '../../server/joins/vec.ts';

type Part = { placed: number[]; box: number[]; seat: { world: Mat; box: { min: Vec3; max: Vec3 } } };
const flat = (m: Mat): number[] => m.flat();
const moved = (x: number, y: number, z: number): Mat => [[1, 0, 0, x], [0, 1, 0, y], [0, 0, 1, z], [0, 0, 0, 1]];
const box = (b: number[]) => ({ min: [b[0], b[1], b[2]] as Vec3, max: [b[3], b[4], b[5]] as Vec3 });
const shifted = (b: { min: Vec3; max: Vec3 }, t: Vec3) => ({ min: b.min.map((v, i) => v + (t[i] ?? 0)) as Vec3, max: b.max.map((v, i) => v + (t[i] ?? 0)) as Vec3 });

// A screw 40 long along its source z, at (100, 0, 50). The Builder keeps it with its axis along its own x: the
// same solid at the same place, another placement matrix.
const screwBox = [96, -4, 50, 104, 4, 90];
const SCREW: Part = { placed: flat(moved(100, 0, 50)), box: screwBox, seat: { world: [[0, 0, -1, 100], [0, 1, 0, 0], [1, 0, 0, 50], [0, 0, 0, 1]], box: box(screwBox) } };
// A motor plate whose source placement is its seat.
const plateBox = [-205, 139, 8.5, -91.5, 203, 18.5];
const PLATE: Part = { placed: flat(moved(-91.5, 125.5, 0)), box: plateBox, seat: { world: moved(-91.5, 125.5, 0), box: box(plateBox) } };
// A part of a station captured at another corner: its source puts it 390 mm from its seat.
const CORNER: Part = { placed: flat(moved(0, 0, 0)), box: [0, 0, 0, 10, 10, 10], seat: { world: moved(-390, 0, 0), box: box([-390, 0, 0, -380, 10, 10]) } };

function fit(parts: [string, Part][]) {
  const map = new Map(parts);
  return placementsFrame(new Map(parts.map(([id, p]) => [id, p.placed])), new Map(parts.map(([id, p]) => [id, p.box])), id => map.get(id)?.seat);
}
const isIdentity = (m: Mat): boolean => m.every((row, i) => row.every((v, j) => Math.abs(v - (i === j ? 1 : 0)) < 1e-12));

test('a part kept in a frame of its own sits on its seat where its source geometry fills its seat box', () => {
  const I = moved(0, 0, 0);
  assert.equal(seatOffset(I, SCREW.placed, SCREW.box, SCREW.seat), null);
  assert.equal(seatOffset(I, PLATE.placed, PLATE.box, PLATE.seat), null);
  assert.equal(seatOffset(I, CORNER.placed, CORNER.box, CORNER.seat), 390, 'a part elsewhere is off by how far its geometry is');
  assert.ok((seatOffset(I, SCREW.placed, undefined, SCREW.seat) ?? 0) >= 0.5, 'without a box only the placement matrix can witness it');
});

test('a cold read anchored on such a part fits the frame the seats are written in, in either order', () => {
  for (const parts of [[['screw', SCREW], ['plate', PLATE]], [['plate', PLATE], ['screw', SCREW]]] as [string, Part][][]) {
    const got = fit(parts);
    assert.ok(got && isIdentity(got.frame), JSON.stringify(got));
    assert.equal(got.agree, 2);
    assert.equal(seatOffset(got.frame, PLATE.placed, PLATE.box, PLATE.seat), null, 'the plate reads');
  }
  // What the matrices alone implied: the screw's frame, which puts the plate more than a metre off its seat.
  const screwFrame = fit([['screw', { ...SCREW, box: [] }]])?.frame as Mat;
  assert.ok((seatOffset(screwFrame, PLATE.placed, undefined, PLATE.seat) ?? 0) > 1000);
});

test('a part truly elsewhere is still refused, and never moves the frame on a tie', () => {
  for (const parts of [[['screw', SCREW], ['corner', CORNER]], [['corner', CORNER], ['screw', SCREW]]] as [string, Part][][]) {
    const got = fit(parts);
    assert.ok(got && isIdentity(got.frame));
    assert.equal(seatOffset(got.frame, CORNER.placed, CORNER.box, CORNER.seat), 390);
  }
});

test('a design whose seats are offset from its source keeps the frame its parts agree on', () => {
  const T: Vec3 = [10, -20, 30];
  const offset = (p: Part): Part => ({ ...p, seat: { world: p.seat.world.map((row, i) => row.map((v, j) => j === 3 && i < 3 ? v + (T[i] ?? 0) : v)), box: shifted(p.seat.box, T) } });
  const got = fit([['screw', offset(SCREW)], ['plate', offset(PLATE)], ['corner', offset(CORNER)]]);
  assert.ok(got);
  assert.deepEqual([0, 1, 2].map(i => got.frame[i]?.[3]), T);
  assert.equal(got.agree, 2, 'the plate by its placement, the screw by its box');
  assert.equal(fit([]), null);
});
