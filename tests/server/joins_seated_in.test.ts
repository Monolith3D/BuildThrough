// seatedIn on a selector: of the parts a name matches, those seated in a bore or pocket of a part it names. A kit can
// supply a plate with bearings already pressed into it while same-name loose bearings sit on a standoff beside it, in
// the same CAD subassembly. Authored in reverse, the plate is a base or an input that names its pressed-in bearings
// with `with` (each kept where it is seated in that plate), and the stack keeps the loose ones. The forward given that
// listed them is refused on write and compile, and its migration advice names `with`. Synthetic meshes first
// (faces.ts seatedWithin), then the shipped Gantry CAD and its Builder meshes.
//
// Run from the repository root (after the browser build): node tests/server/joins_seated_in.test.ts
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { seatedWithin, type PartMesh } from '../../server/joins/faces.ts';
import type { Seat } from '../../server/joins/project.ts';
import { normalizeJoin, type Problem } from '../../server/joins/model.ts';
import type { Vec3 } from '../../server/joins/vec.ts';

/**
 * A closed solid of revolution about +z through the origin: an annulus from r0 to r1 (r0 = 0 a solid cylinder), z0 to
 * z1, its triangles wound with their normals out of the material (the Builder meshes' convention).
 */
function ring(r0: number, r1: number, z0: number, z1: number, segments = 48): PartMesh {
  const vertices: number[] = [], faces: number[] = [];
  const tri = (a: Vec3, b: Vec3, c: Vec3): void => { const n = vertices.length / 3; vertices.push(...a, ...b, ...c); faces.push(n, n + 1, n + 2); };
  const p = (r: number, k: number, z: number): Vec3 => [r * Math.cos(2 * Math.PI * k / segments), r * Math.sin(2 * Math.PI * k / segments), z];
  for (let k = 0; k < segments; k++) {
    // Outer wall facing out, bore wall facing the axis, the caps facing +z and -z.
    tri(p(r1, k, z0), p(r1, k + 1, z0), p(r1, k + 1, z1)); tri(p(r1, k, z0), p(r1, k + 1, z1), p(r1, k, z1));
    if (r0 > 0) { tri(p(r0, k, z0), p(r0, k + 1, z1), p(r0, k + 1, z0)); tri(p(r0, k, z0), p(r0, k, z1), p(r0, k + 1, z1)); }
    tri(p(r0, k, z1), p(r1, k, z1), p(r1, k + 1, z1)); if (r0 > 0) tri(p(r0, k, z1), p(r1, k + 1, z1), p(r0, k + 1, z1));
    tri(p(r0, k, z0), p(r1, k + 1, z0), p(r1, k, z0)); if (r0 > 0) tri(p(r0, k, z0), p(r0, k + 1, z0), p(r1, k + 1, z0));
  }
  return { mesh: 0, vertices: new Float64Array(vertices), faces: new Int32Array(faces) };
}
const IDENTITY = [[1, 0, 0, 0], [0, 1, 0, 0], [0, 0, 1, 0], [0, 0, 0, 1]];
/** A seat at the root frame: a box of the given size centred at `at`. */
function seat(at: Vec3, size: Vec3): Seat {
  const half = size.map(v => v / 2) as Vec3;
  return { world: IDENTITY.map((row, i) => i < 3 ? row.map((v, j) => j === 3 ? at[i] ?? 0 : v) : [...row]), box: { min: at.map((v, i) => v - (half[i] ?? 0)) as Vec3, max: at.map((v, i) => v + (half[i] ?? 0)) as Vec3 }, local: { min: half.map(v => -v) as Vec3, max: half }, center: [...at] as Vec3, fastener: null };
}
/** A plate 10 mm thick about z = 0 with a 13 mm bore, 30 mm across: here a ring standing in for the plate round its bore. */
const plate = { seat: seat([0, 0, 0], [60, 60, 10]), meshes: [ring(6.5, 30, -5, 5)] };
const bearing = (z: number): Seat => seat([0, 0, z], [15, 15, 4]);

test('a bearing in a bore of the plate is seated in it, one against its face or beside it is not', () => {
  assert.equal(seatedWithin(bearing(2), plate.seat, plate.meshes), true, 'pressed into the bore');
  assert.equal(seatedWithin(bearing(-3.5), plate.seat, plate.meshes), true, 'flush with the far face, half in the bore');
  assert.equal(seatedWithin(bearing(7), plate.seat, plate.meshes), false, 'against the plate face, its flange on it');
  assert.equal(seatedWithin(bearing(40), plate.seat, plate.meshes), false, 'nowhere near');
  assert.equal(seatedWithin(seat([40, 0, 0], [15, 15, 4]), plate.seat, plate.meshes), false, 'beside the plate, not in a bore');
  assert.equal(seatedWithin(bearing(2), plate.seat, []), false, 'no mesh decides nothing');
});

test('a bearing threaded on a shaft or a hollow standoff is not seated in it', () => {
  const shaft = { seat: seat([0, 0, 0], [5, 5, 30]), meshes: [ring(0, 2.5, -15, 15)] };
  assert.equal(seatedWithin(bearing(0), shaft.seat, shaft.meshes), false, 'a solid shaft: every ray leaves it');
  const standoff = { seat: seat([0, 0, 0], [5, 5, 30]), meshes: [ring(1.3, 2.5, -15, 15)] };
  assert.equal(seatedWithin(bearing(0), standoff.seat, standoff.meshes), false, 'a tapped standoff: its bore is inside the bearing, not around it');
});

/**
 * An annular sector about +z from angle a0 to a1 (degrees, counter-clockwise), r0 to r1, z0 to z1: a ring with the
 * rest of its way round cut away, its triangles wound with their normals out of the material.
 */
function sector(r0: number, r1: number, z0: number, z1: number, a0: number, a1: number, segments = 48): PartMesh {
  const vertices: number[] = [], faces: number[] = [];
  const tri = (a: Vec3, b: Vec3, c: Vec3, out: Vec3): void => {
    const [ux, uy, uz] = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], [vx, vy, vz] = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
    const facing = (uy * vz - uz * vy) * out[0] + (uz * vx - ux * vz) * out[1] + (ux * vy - uy * vx) * out[2];
    const [p, q] = facing >= 0 ? [b, c] : [c, b];
    const k = vertices.length / 3; vertices.push(...a, ...p, ...q); faces.push(k, k + 1, k + 2);
  };
  const at = (k: number): number => (a0 + (a1 - a0) * k / segments) * Math.PI / 180;
  const p = (r: number, k: number, z: number): Vec3 => [r * Math.cos(at(k)), r * Math.sin(at(k)), z];
  const radial = (k: number): Vec3 => [Math.cos(at(k + 0.5)), Math.sin(at(k + 0.5)), 0];
  for (let k = 0; k < segments; k++) {
    const out = radial(k), into = out.map(v => -v) as Vec3;
    tri(p(r1, k, z0), p(r1, k + 1, z0), p(r1, k + 1, z1), out); tri(p(r1, k, z0), p(r1, k + 1, z1), p(r1, k, z1), out);
    tri(p(r0, k, z0), p(r0, k + 1, z1), p(r0, k + 1, z0), into); tri(p(r0, k, z0), p(r0, k, z1), p(r0, k + 1, z1), into);
    tri(p(r0, k, z1), p(r1, k, z1), p(r1, k + 1, z1), [0, 0, 1]); tri(p(r0, k, z1), p(r1, k + 1, z1), p(r0, k + 1, z1), [0, 0, 1]);
    tri(p(r0, k, z0), p(r1, k + 1, z0), p(r1, k, z0), [0, 0, -1]); tri(p(r0, k, z0), p(r0, k + 1, z0), p(r1, k + 1, z0), [0, 0, -1]);
  }
  // The two cut ends, facing away from the material round them.
  for (const [k, sign] of [[0, -1], [segments, 1]] as const) {
    const out: Vec3 = [-Math.sin(at(k)) * sign, Math.cos(at(k)) * sign, 0];
    tri(p(r0, k, z0), p(r1, k, z0), p(r1, k, z1), out); tri(p(r0, k, z0), p(r1, k, z1), p(r0, k, z1), out);
  }
  return { mesh: 0, vertices: new Float64Array(vertices), faces: new Int32Array(faces) };
}

test('a nut in a pocket open at one side by the way it went in is seated in it, one in a corner or between two faces is not', () => {
  const holder = seat([0, 0, 0], [60, 60, 10]), nut = bearing(0);
  // The pocket's material round 270 degrees of it: a side-entry trap, its 90 degree slot centred on 22.5 degrees.
  assert.equal(seatedWithin(nut, holder, [sector(6.5, 30, -5, 5, 67.5, 337.5)]), true, 'a side-entry trap holds it');
  // Open 130 degrees, more than a third of the way round: not a pocket that holds it.
  assert.equal(seatedWithin(nut, holder, [sector(6.5, 30, -5, 5, 87.5, 317.5)]), false, 'open 130 degrees');
  // Half the way round: a part in a corner or against a curved lip.
  assert.equal(seatedWithin(nut, holder, [sector(6.5, 30, -5, 5, 90, 270)]), false, 'open half the way round');
  // Material on two opposite sides, open between them twice: clamped between two faces, not in a pocket.
  assert.equal(seatedWithin(nut, holder, [sector(6.5, 30, -5, 5, 30, 150), sector(6.5, 30, -5, 5, 210, 330)]), false, 'two openings');
  // Two openings of 20 degrees with a narrow web between them: the coarse ring sees one run, the finer step sees two.
  assert.equal(seatedWithin(nut, holder, [sector(6.5, 30, -5, 5, 10, 35), sector(6.5, 30, -5, 5, 55, 350)]), false, 'two openings with a web between');
  // A trap above the part, the part only against its face.
  assert.equal(seatedWithin(bearing(7), holder, [sector(6.5, 30, -5, 5, 67.5, 337.5)]), false, 'against the face of a trap');
});

test('seatedIn is taken by every name selector, a given\'s parts included, and side on a given points to it', () => {
  const problems: Problem[] = [];
  const given = normalizeJoin({ id: 'plate', verb: 'given', parts: [{ name: 'Plate' }, { name: 'Bearing', seatedIn: { name: 'Plate', in: 'Mount' } }] }, problems);
  assert.deepEqual(problems, []);
  assert.deepEqual(given?.parts?.[1], { name: 'Bearing', seatedIn: { name: 'Plate', in: ['Mount'] } });
  const input = normalizeJoin({ id: 'j', base: { result: 'plate' }, inputs: [{ stack: [{ name: 'Bearing', seatedIn: 'Plate' }], carrier: { name: 'Standoff' }, how: { kind: 'stack', dir: '-z', distance: 20 } }] }, problems);
  assert.deepEqual(problems, []);
  assert.deepEqual(input?.inputs?.[0]?.stack?.[0], { name: 'Bearing', seatedIn: { name: 'Plate' } });
  const sided: Problem[] = [];
  normalizeJoin({ id: 'plate', verb: 'given', parts: [{ name: 'Plate' }, { name: 'Bearing', side: 'base:+z' }] }, sided);
  assert.ok(sided.some(p => p.code === 'BAD_SHAPE' && p.message.includes('seatedIn: {name: <that part>')), JSON.stringify(sided));
  for (const bad of [{ occ: ['occ_1'] }, '@spot', { name: 'Plate', seatedIn: 'Base' }, { name: 'Plate', count: 2 }]) {
    const refused: Problem[] = [];
    normalizeJoin({ id: 'plate', verb: 'given', parts: [{ name: 'Bearing', seatedIn: bad }] }, refused);
    assert.ok(refused.some(p => p.code === 'BAD_SHAPE' && p.message.includes('seatedIn')), JSON.stringify(bad) + ' ' + JSON.stringify(refused));
  }
  const onOcc: Problem[] = [];
  normalizeJoin({ id: 'plate', verb: 'given', parts: [{ occ: ['occ_1'], seatedIn: { name: 'Plate' } }] }, onOcc);
  assert.ok(onOcc.some(p => p.message.includes('seatedIn filters a name selector')), JSON.stringify(onOcc));
});

test('with names the parts supplied installed in a base part or an input part, and nowhere else', () => {
  const ok: Problem[] = [];
  const base = normalizeJoin({ id: 'post', base: { part: { name: 'Plate', with: [{ name: 'Bearing', in: 'Mount' }] } }, inputs: [{ part: 'Standoff', how: { kind: 'place', dir: '-z', distance: 20 } }] }, ok);
  const input = normalizeJoin({ id: 'fit', base: { result: 'rest' }, inputs: [{ part: { name: 'Plate', with: ['Bearing'] }, how: { kind: 'place', dir: '+z', distance: 20 } }] }, ok);
  assert.deepEqual(ok, []);
  assert.deepEqual(base?.base, { part: { name: 'Plate', with: [{ name: 'Bearing', in: ['Mount'] }] } });
  assert.deepEqual(input?.inputs?.[0]?.part, { name: 'Plate', with: [{ name: 'Bearing' }] });
  for (const bad of [
    { id: 'g', verb: 'reference', parts: [{ name: 'Plate', with: ['Bearing'] }] },
    { id: 's', base: { result: 'rest' }, inputs: [{ stack: [{ name: 'Bearing', with: ['Shim'] }], carrier: 'Standoff', how: { kind: 'stack', dir: '-z', distance: 20 } }] },
    { id: 'c', base: { result: 'rest' }, inputs: [{ part: { name: 'Plate', with: [{ name: 'Bearing', seatedIn: 'Plate' }] }, how: { kind: 'place', dir: '+z', distance: 20 } }] },
    { id: 'e', base: { result: 'rest' }, inputs: [{ part: { name: 'Plate', with: [] }, how: { kind: 'place', dir: '+z', distance: 20 } }] },
    { id: 'w', base: { result: 'rest' }, inputs: [{ part: { name: 'Screw', with: ['Washer'] }, how: { kind: 'screw', distance: 20 } }] },
    { id: 't', verb: 'tool', base: { result: 'rest' }, inputs: [{ part: { name: 'Plate', with: ['Bearing'] }, how: { kind: 'place', dir: '+z', distance: 20 } }] },
  ]) {
    const refused: Problem[] = [];
    normalizeJoin(bad, refused);
    assert.ok(refused.some(p => p.code === 'BAD_SHAPE' && /with/.test(p.message)), `${bad.id}: ${JSON.stringify(refused)}`);
  }
});
