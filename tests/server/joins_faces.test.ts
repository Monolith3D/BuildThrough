// The `faces` read (server/joins/faces.ts): a part's round holes and the face groups that make up their walls, the ids
// a prepare's operations name, read from the Builder's own meshes, with the screws on each hole's axis and the fit that
// follows (tap, drill to clearance, clearance). Synthetic meshes first, then the shipped datasets' own files: the face
// groups a shipped prepare names are found from the read alone, and a part of another dataset reads the same way.
//
// Run from the repository root: node tests/server/joins_faces.test.ts
import './enclosure_fixture.support.ts';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { holeFit, holesOf, revolvedOf, screwInHole } from '../../server/joins/faces.ts';
import type { FaceGroup, PartMesh } from '../../server/joins/faces.ts';
import type { Vec3 } from '../../server/joins/vec.ts';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'joins-faces-'));
process.env['JOINS_STORE_DIR'] = path.join(root, 'store');
process.env['MONOLITH_STUDIO_STATE_ROOT'] = path.join(root, 'state');
process.env['MONOLITH_STUDIO_REVISION_DIR'] = path.join(root, 'project-revisions');
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
type Json = Record<string, unknown>;

/** A mesh built triangle by triangle, each group a run of its triangles. */
class Builder {
  vertices: number[] = [];
  faces: number[] = [];
  groups: [string, FaceGroup][] = [];
  tri(a: Vec3, b: Vec3, c: Vec3): void {
    const n = this.vertices.length / 3;
    this.vertices.push(...a, ...b, ...c);
    this.faces.push(n, n + 1, n + 2);
  }
  group(id: string, draw: () => void): void {
    const first = this.faces.length / 3;
    draw();
    this.groups.push([id, { geometry: 'g', mesh: 0, ranges: [[first, this.faces.length / 3 - first]] }]);
  }
  /** A cylinder's wall about +z through (x, y), from angle a0 to a1 (degrees), its normals toward the axis or away. */
  wall(x: number, y: number, r: number, z0: number, z1: number, a0: number, a1: number, inward: boolean, segments = 12): void {
    const p = (deg: number, z: number): Vec3 => [x + r * Math.cos(deg * Math.PI / 180), y + r * Math.sin(deg * Math.PI / 180), z];
    for (let k = 0; k < segments; k++) {
      const s = a0 + (a1 - a0) * k / segments, e = a0 + (a1 - a0) * (k + 1) / segments;
      if (inward) { this.tri(p(s, z0), p(e, z1), p(e, z0)); this.tri(p(s, z0), p(s, z1), p(e, z1)); }
      else { this.tri(p(s, z0), p(e, z0), p(e, z1)); this.tri(p(s, z0), p(e, z1), p(s, z1)); }
    }
  }
  mesh(): PartMesh { return { mesh: 0, vertices: new Float64Array(this.vertices), faces: new Int32Array(this.faces) }; }
}

test('round bore walls are holes with the face groups that make them up, through or blind, and nothing else is', () => {
  const b = new Builder();
  // A through hole whose wall the CAD split in two halves (two groups), a blind hole with its bottom, a shaft, a plane.
  b.group('fg_half_a', () => b.wall(0, 0, 1.35, 0, 6, 0, 180, true));
  b.group('fg_half_b', () => b.wall(0, 0, 1.35, 0, 6, 180, 360, true));
  b.group('fg_blind', () => b.wall(10, 0, 1.35, 2, 6, 0, 360, true, 24));
  b.group('fg_bottom', () => { for (let k = 0; k < 24; k++) { const a = k * 15 * Math.PI / 180, e = (k + 1) * 15 * Math.PI / 180; b.tri([10, 0, 2], [10 + 1.35 * Math.cos(a), 1.35 * Math.sin(a), 2], [10 + 1.35 * Math.cos(e), 1.35 * Math.sin(e), 2]); } });
  b.group('fg_shaft', () => b.wall(-10, 0, 2, 0, 6, 0, 360, false));
  b.group('fg_plane', () => { b.tri([20, 20, 6], [30, 20, 6], [30, 30, 6]); b.tri([20, 20, 6], [30, 30, 6], [20, 30, 6]); });
  b.group('fg_slot_end', () => b.wall(-20, 0, 1.5, 0, 6, 0, 180, true));
  const holes = holesOf([b.mesh()], b.groups);
  assert.deepEqual(holes.map(h => h.groups), [['fg_half_a', 'fg_half_b'], ['fg_blind']], 'the split wall is one hole, the shaft, the plane and the half bore are none');
  const [through, blind] = holes;
  assert.ok(through && blind);
  assert.ok(Math.abs(through.diameter - 2.7) < 0.03, `diameter ${through.diameter}`);
  assert.ok(Math.abs(through.length - 6) < 1e-6 && Math.abs(blind.length - 4) < 1e-6);
  assert.deepEqual(through.axis, [0, 0, 1]);
  assert.deepEqual(through.ends.map(e => e.state), ['open', 'open']);
  assert.deepEqual(blind.ends.map(e => e.state), ['closed', 'open'], 'closed at its bottom (z 2), open at the top');
  assert.ok(Math.abs(blind.from[0] - 10) < 0.01 && Math.abs(blind.from[2] - 2) < 1e-6);
});

test('bands of one wall join into one hole whatever order their ids come in, and a screw ending in it taps the whole of it', () => {
  // One 2.7 x 6 mm bore in three bands along its axis, the middle band's id last: [0, 2], [4, 6], [2, 4].
  const b = new Builder();
  b.group('fg_a', () => b.wall(0, 0, 1.35, 0, 2, 0, 360, true, 24));
  b.group('fg_b', () => b.wall(0, 0, 1.35, 4, 6, 0, 360, true, 24));
  b.group('fg_c', () => b.wall(0, 0, 1.35, 2, 4, 0, 360, true, 24));
  const holes = holesOf([b.mesh()], b.groups);
  assert.equal(holes.length, 1, `one hole, not ${holes.length}`);
  const [hole] = holes;
  assert.ok(hole);
  assert.deepEqual(hole.groups, ['fg_a', 'fg_b', 'fg_c']);
  assert.ok(Math.abs(hole.length - 6) < 1e-6, `depth ${hole.length}`);
  // A screw from below whose tip ends at z 5 ends inside the one hole: with no connection fact it threads into it.
  const ring = (r: number, z: number): number[] => Array.from({ length: 16 }, (_, k) => [r * Math.cos(k * Math.PI / 8), r * Math.sin(k * Math.PI / 8), z]).flat();
  const body = revolvedOf(new Float64Array([...ring(1.5, -8), ...ring(1.5, 0), ...ring(2.75, 0), ...ring(2.75, 1.65)]), [0, 0, 1], [0, 0, 1]);
  assert.ok(body);
  const flipped = [[1, 0, 0, 0], [0, -1, 0, 0], [0, 0, -1, -3], [0, 0, 0, 1]];   // head down below z 0, tip up at z 5
  const inHole = screwInHole(hole, body, flipped);
  assert.ok(inHole);
  assert.ok(Math.abs((inHole.tipBeyondMm ?? NaN) + 1) < 1e-9, `tip ${inHole.tipBeyondMm}`);
  assert.equal(holeFit(hole.diameter, inHole.shaftDiameter, (inHole.tipBeyondMm ?? 1) <= 0), 'tap');
});

test('a wall split into narrow sectors round its axis is one hole: the pieces join before the whole wall is tested', () => {
  for (const sectors of [2, 3, 6, 12]) {
    const b = new Builder();
    for (let k = 0; k < sectors; k++) b.group(`fg_${String(k).padStart(2, '0')}`, () => b.wall(0, 0, 1.35, 0, 6, k * 360 / sectors, (k + 1) * 360 / sectors, true, Math.max(2, 24 / sectors)));
    const holes = holesOf([b.mesh()], b.groups);
    assert.equal(holes.length, 1, `${sectors} sectors make one hole, not ${holes.length}`);
    assert.equal(holes[0]?.groups.length, sectors);
    assert.ok(Math.abs((holes[0]?.diameter ?? 0) - 2.7) < 0.03 && (holes[0]?.coverageDeg ?? 0) >= 300);
  }
});

test('bands of different diameters stay separate holes, so a stepped bore keeps the fit of each step', () => {
  // Two adjacent 2 mm bands of 2.92 and 3.00 mm: an M3 screw threads into the smaller and passes the larger freely.
  const b = new Builder();
  b.group('fg_small', () => b.wall(0, 0, 1.46, 0, 2, 0, 360, true, 24));
  b.group('fg_large', () => b.wall(0, 0, 1.5, 2, 4, 0, 360, true, 24));
  const holes = holesOf([b.mesh()], b.groups).sort((x, y) => x.diameter - y.diameter);
  assert.deepEqual(holes.map(h => [h.groups, Math.round(h.diameter * 100) / 100]), [[['fg_small'], 2.92], [['fg_large'], 3]]);
  assert.deepEqual(holes.map(h => holeFit(h.diameter, 3, true)), ['tap', 'clearance']);
});

test('steps a fraction of a millimetre apart are each kept, none lost to a joint fit none of them makes', () => {
  // Three bands of 2.70, 2.78 and 2.86 mm on one axis: three holes.
  const c = new Builder();
  [1.35, 1.39, 1.43].forEach((r, k) => c.group(`fg_${k}`, () => c.wall(0, 0, r, 2 * k, 2 * k + 2, 0, 360, true, 24)));
  assert.deepEqual(holesOf([c.mesh()], c.groups).sort((x, y) => x.diameter - y.diameter).map(h => [h.groups, Math.round(h.diameter * 100) / 100]), [[['fg_0'], 2.7], [['fg_1'], 2.78], [['fg_2'], 2.86]]);
});

test('a screw on a hole\'s axis: its shaft, where its tip ends, and the fit the hole has for it', () => {
  // An M3 screw about +z, head up: a 5.5 mm head 1.65 mm tall over a 3 mm shaft 8 mm long.
  const ring = (r: number, z: number): number[] => Array.from({ length: 16 }, (_, k) => [r * Math.cos(k * Math.PI / 8), r * Math.sin(k * Math.PI / 8), z]).flat();
  const screw = new Float64Array([...ring(1.5, -8), ...ring(1.5, -4), ...ring(1.5, 0), ...ring(2.75, 0), ...ring(2.75, 1.65)]);
  const body = revolvedOf(screw, [0, 0, 1], null);
  assert.ok(body);
  assert.equal(body.head, 'high', 'the wider end is the head');
  assert.ok(Math.abs(body.shaftRadius - 1.5) < 1e-9);
  const hole = { from: [0, 0, 0] as Vec3, to: [0, 0, 6] as Vec3, axis: [0, 0, 1] as Vec3, diameter: 2.7 };
  const seatAt = (z: number, x = 0) => [[1, 0, 0, x], [0, 1, 0, 0], [0, 0, 1, z], [0, 0, 0, 1]];
  // The head on the top face: the shaft comes out 2 mm below the hole. Seated 4 mm higher, its tip ends 2 mm inside it.
  const out = screwInHole(hole, body, seatAt(6));
  assert.ok(out);
  assert.ok(Math.abs((out.tipBeyondMm ?? NaN) - 2) < 1e-9 && Math.abs(out.shaftDiameter - 3) < 1e-9);
  assert.ok(Math.abs((screwInHole(hole, body, seatAt(10))?.tipBeyondMm ?? NaN) + 2) < 1e-9);
  assert.equal(screwInHole(hole, body, seatAt(6, 3)), null, 'a screw beside the hole is not in it');
  assert.equal(screwInHole(hole, body, seatAt(30)), null, 'nor one above it');
  // Smaller than the screw: tapped where it threads in, drilled to clearance where it passes through, undecided unknown.
  assert.equal(holeFit(2.7, 3, true), 'tap');
  assert.equal(holeFit(2.7, 3, false), 'drill to clearance');
  assert.equal(holeFit(2.7, 3, null), null);
  assert.equal(holeFit(3.4, 3, true), 'clearance');
});

const handle = async (req: Json & { op: string }): Promise<Json> => (await import('../../server/joins/api.ts')).handle(req);
interface HoleRow { groups: string[]; fit: string | null; diameter: number; screws: Json[] }
const holesAt = async (dataset: string, config: string, part: string): Promise<HoleRow[]> => {
  const answer = await handle({ op: 'faces', dataset, config, part });
  assert.equal(answer['ok'], true, JSON.stringify(answer).slice(0, 600));
  return (answer['holes'] as { items: HoleRow[] }).items;
};

test('a part of another dataset reads the same way: walls split into several groups are one hole each', async () => {
  // The enclosure fixture's printed corner: an insert pocket and two screw holes, each wall two face groups.
  const { loadProject } = await import('../../server/joins/project.ts');
  const corner = [...(await loadProject('enclosure')).occ.values()].find(o => o.name === '[a]_gusset_x12' && o.path.some(s => s.startsWith('FL_300_Lid')))?.occId;
  assert.ok(corner);
  const holes = await holesAt('enclosure', 'FL 300x300x300', corner);
  assert.equal(holes.length, 3);
  for (const h of holes) assert.ok(h.groups.length > 1 && h.groups.every(g => g.startsWith('fg_')));
  assert.deepEqual(holes.map(h => h.diameter).sort(), [3.4, 3.4, 4.7]);
  assert.equal(holes.filter(h => h.fit === 'drill to clearance').length, 2, 'the screws through it are clearance');
  const refused = await handle({ op: 'faces', dataset: 'enclosure', config: 'FL 300x300x300', part: corner, kind: 'plane' });
  assert.equal(refused['ok'], false);
});
