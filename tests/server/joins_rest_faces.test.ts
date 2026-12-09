// The rest-faces read (server/joins/reads.ts, the worker's rest handler in scripts/joins_reads.py): which faces a part lies on
// stably, in the gizmo faces rests.face takes and the CAD directions the support check reads them in (server/joins/ground.ts).
// The fixtures need the OCCT Python (JOINS_OCCT_PYTHON or STUDIO_NATIVE_OCCT_PYTHON); the face frame and the ranking run anywhere.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { test } from 'node:test';
import { REST_FACES } from '../../server/joins/model.ts';
import { planeAt, restOutward } from '../../server/joins/ground.ts';
import { testingReads } from '../../server/joins/reads.ts';
import type { RestFace } from '../../server/joins/reads.ts';
import type { GizmoFace } from '../../core/gizmo-views.ts';

const python = process.env['STUDIO_NATIVE_OCCT_PYTHON'] ?? process.env['JOINS_OCCT_PYTHON'];
const needsPython = { skip: python ? false : 'needs the OCCT Python (STUDIO_NATIVE_OCCT_PYTHON or JOINS_OCCT_PYTHON), not configured here' };

interface Raw { contact: 'area' | 'line' | 'point'; area: number; margin: number; height: number; lengthMm: number; nearArea: number; settledArea?: number; contacts: number; points: number }
interface Answer { ok: boolean; faces: Raw[]; centre: number[]; method: string; volume: number }

type Fixture = 'plate' | 'plateWithBlock' | 'ell' | 'lying' | 'standing' | 'quarter' | 'cap' | 'inclined' | 'supports' | 'tangent';
let cached: Record<Fixture, Answer> | null = null;
function fixtures(): Record<Fixture, Answer> {
  if (cached) return cached;
  const dirs = REST_FACES.map(face => restOutward(face));
  const r = spawnSync(python ?? 'python3', ['-I', '-B', path.join(import.meta.dirname, 'joins_rest_faces_check.py'), JSON.stringify(dirs)], { encoding: 'utf8', timeout: 120000, windowsHide: true });
  assert.equal(r.status, 0, r.stderr);
  cached = JSON.parse(r.stdout) as Record<Fixture, Answer>;
  return cached;
}
const ranked = (a: Answer): RestFace[] => testingReads.rankRestFaces(REST_FACES.map((face, k) => { const raw = a.faces[k] as Raw; return { face, ...raw, settled: raw.settledArea ?? raw.area }; }));
const byFace = (rows: RestFace[]): Map<GizmoFace, RestFace> => new Map(rows.map(r => [r.face, r]));

test('the face directions are the support check\'s own: display Y-up gizmo faces as CAD Z-up directions toward the bench', () => {
  const expected: Record<GizmoFace, [number, number, number]> = { BOTTOM: [0, 0, -1], TOP: [0, 0, 1], FRONT: [0, -1, 0], BACK: [0, 1, 0], LEFT: [-1, 0, 0], RIGHT: [1, 0, 0] };
  for (const face of REST_FACES) {
    assert.deepEqual(restOutward(face).map(v => v + 0), expected[face], face);
    assert.deepEqual(planeAt(face, { min: [0, 0, 0], max: [1, 1, 1] }).outward, restOutward(face), face);
  }
});

const area = { contact: 'area' as const, lengthMm: 0, nearArea: 0, settled: 0, contacts: 4 };
test('a line or a point never holds a part, even with the centre right over it', () => {
  const [line, point] = testingReads.rankRestFaces([
    { ...area, contact: 'line', face: 'BOTTOM', area: 0, margin: 0, height: 5, lengthMm: 50, nearArea: 140 },
    { ...area, contact: 'point', face: 'TOP', area: 0, margin: 0, height: 5 },
  ]);
  assert.deepEqual([line?.stable, line?.tipDeg, line?.footprintMm2], [false, 0, 0]);
  assert.equal(line?.nearFootprintMm2, 140, 'the settling band is reported, not used as support');
  assert.match(line?.reading ?? '', /^rocks on BOTTOM: it touches along a 50 mm line and rolls, centre over it/);
  assert.deepEqual([point?.stable, point?.tipDeg], [false, 0]);
  assert.match(point?.reading ?? '', /^rocks on TOP: it touches at a point/);
});

test('ranking: the largest settled footprint first, alike footprints by stability, then the lower centre, each with a reading', () => {
  const rows = testingReads.rankRestFaces([
    { ...area, face: 'LEFT', area: 240, settled: 240, margin: 2, height: 50 },
    { ...area, face: 'TOP', area: 500, settled: 520, margin: 10, height: 8 },
    { ...area, face: 'BOTTOM', area: 500, settled: 500, margin: 10, height: 6 },
    { ...area, face: 'RIGHT', area: 80, settled: 80, margin: -15.5, height: 30.5 },
    { ...area, contact: 'line', face: 'FRONT', area: 0, settled: 300, margin: -0.5, height: 5, lengthMm: 50 },
    { ...area, face: 'BACK', area: 1840, settled: 1840, margin: 0.5, height: 20 },
  ]);
  const edge = testingReads.rankRestFaces([{ ...area, face: 'LEFT', area: 417, margin: 4.2, height: 22.75 }])[0];
  assert.equal(edge?.stable, true);
  assert.match(edge?.reading ?? '', /^rests on LEFT but tips at 10\.5°/, 'stable on an edge, but not lying flat');
  // A phone with a camera bump lies on its back: the largest settled footprint leads, stable or not. TOP and BOTTOM
  // settle alike (within a tenth): the lower centre leads. The bar on its side settles on more than the small faces.
  assert.deepEqual(rows.map(r => r.face), ['BACK', 'BOTTOM', 'TOP', 'FRONT', 'LEFT', 'RIGHT']);
  assert.equal(rows[1]?.reading, 'lies flat on BOTTOM: settled footprint 500 mm² (contact 500 mm²), centre 6 mm up');
  assert.match(rows[0]?.reading ?? '', /^stands on BACK but tips at 1\.4°.*, settles on 1840 mm²$/);
  assert.match(rows[5]?.reading ?? '', /^falls off RIGHT: centre 16 mm outside its 80 mm² footprint/);
  assert.match(rows[3]?.reading ?? '', /^rocks on FRONT: it touches along a 50 mm line and rolls.*, settles on 300 mm²$/);
  assert.equal(rows[3]?.tipDeg, 0);
  assert.equal(rows[0]?.settledFootprintMm2, 1840);
  assert.deepEqual(rows.map(r => r.stable), [false, true, true, false, false, false]);
  assert.deepEqual(testingReads.suggestRest(rows), { face: 'BOTTOM', source: 'largest-stable-footprint' }, 'falls back to first stable face when largest settled face is unstable');
  assert.deepEqual(testingReads.suggestRest(rows, { face: 'TOP', stable: true, printed: true }), { face: 'TOP', source: 'print-build-plate' }, 'printed part uses stable print build-plate face when largest footprint is unstable');
  assert.deepEqual(testingReads.suggestRest(rows, { face: 'TOP', stable: true, printed: false }), { face: 'BOTTOM', source: 'largest-stable-footprint' }, 'non-printed part never gets print-build-plate suggestion');
  assert.deepEqual(testingReads.suggestRest([{ face: 'BOTTOM', stable: true }, { face: 'TOP', stable: true }], { face: 'TOP', stable: true, printed: true }), { face: 'BOTTOM', source: 'largest-footprint' });
  assert.deepEqual(testingReads.suggestRest([{ face: 'BOTTOM', stable: false }, { face: 'TOP', stable: false }]), { hand: true, source: 'no-stable-face' });
});

test('a flat plate lies on its large faces, never on its thin edges', needsPython, () => {
  const { plate } = fixtures();
  assert.equal(plate.method, 'volume');
  assert.deepEqual(plate.centre, [50, 30, 2]);
  const rows = ranked(plate);
  assert.deepEqual(new Set(rows.slice(0, 2).map(r => r.face)), new Set(['TOP', 'BOTTOM']), JSON.stringify(rows));
  const faces = byFace(rows);
  assert.equal(faces.get('BOTTOM')?.stable, true);
  assert.equal(faces.get('BOTTOM')?.footprintMm2, 6000);
  assert.equal(faces.get('BOTTOM')?.centreHeightMm, 2);
  for (const edge of ['LEFT', 'RIGHT', 'FRONT', 'BACK'] as const) {
    const row = faces.get(edge);
    assert.equal(row?.stable, false, `${edge}: ${row?.reading}`);
    assert.ok((row?.marginMm ?? 0) > 0 && (row?.tipDeg ?? 90) < 5, `${edge} balances inside a thin footprint: ${row?.reading}`);
  }
  assert.equal(faces.get('LEFT')?.footprintMm2, 240);
  assert.equal(faces.get('FRONT')?.footprintMm2, 400);
});

test('hardware seated with the part moves the centre and joins the footprint', needsPython, () => {
  const { plate, plateWithBlock } = fixtures();
  assert.ok((plateWithBlock.centre[0] ?? 0) > (plate.centre[0] ?? 0) && (plateWithBlock.centre[2] ?? 0) > (plate.centre[2] ?? 0), JSON.stringify(plateWithBlock.centre));
  const faces = byFace(ranked(plateWithBlock));
  assert.equal(faces.get('BOTTOM')?.stable, true, 'the plate still lies on its bottom');
  assert.equal(faces.get('TOP')?.footprintMm2, 100, 'put down on its top, it stands on the block alone');
  assert.equal(faces.get('TOP')?.stable, false);
  assert.ok(ranked(plateWithBlock)[0]?.face === 'BOTTOM');
});

test('an L with its mass near the upright: the far end of its foot and the top of its upright are unstable', needsPython, () => {
  const { ell } = fixtures();
  const rows = ranked(ell);
  const faces = byFace(rows);
  // Centre of mass: the foot (3200 mm³ at x 20, z 2) and the upright (4480 mm³ at x 2, z 32).
  near(ell.centre[0] ?? 0, 9.5, 1e-6, 'centre x');
  near(ell.centre[2] ?? 0, 19.5, 1e-6, 'centre z');
  assert.equal(faces.get('BOTTOM')?.stable, true, faces.get('BOTTOM')?.reading);
  assert.equal(faces.get('LEFT')?.stable, true, faces.get('LEFT')?.reading);
  assert.equal(faces.get('RIGHT')?.stable, false);
  assert.ok((faces.get('RIGHT')?.marginMm ?? 0) < 0, `the foot's 4 mm end face has the centre 15.5 mm beside it: ${faces.get('RIGHT')?.reading}`);
  near(faces.get('RIGHT')?.marginMm ?? 0, -15.5, 1e-6, 'RIGHT margin');
  assert.match(faces.get('RIGHT')?.reading ?? '', /^falls off RIGHT/);
  assert.equal(faces.get('TOP')?.stable, false, faces.get('TOP')?.reading);
  assert.ok((faces.get('TOP')?.marginMm ?? 0) < 0);
  // On its side the L's convex outline carries it: the largest stable footprints first, the unstable last.
  assert.deepEqual(new Set(rows.slice(0, 2).map(r => r.face)), new Set(['FRONT', 'BACK']));
  assert.deepEqual(new Set(rows.slice(-2).map(r => r.face)), new Set(['TOP', 'RIGHT']));
});

function near(actual: number, expected: number, tol: number, what: string): void {
  assert.ok(Math.abs(actual - expected) <= tol, `${what}: ${actual}, expected ${expected} within ${tol}`);
}

test('a round bar on its side touches along a line and rolls: no footprint, never stable', needsPython, () => {
  const { lying } = fixtures();
  const faces = byFace(ranked(lying));
  for (const side of ['TOP', 'BOTTOM', 'FRONT', 'BACK'] as const) {
    const row = faces.get(side);
    assert.equal(row?.contact, 'line', `${side}: ${JSON.stringify(row)}`);
    assert.equal(row?.stable, false);
    assert.equal(row?.footprintMm2, 0);
    assert.equal(row?.tipDeg, 0);
    assert.equal(row?.nearFootprintMm2, 0, 'within the wider band it is still the line: no facets widen it');
    near(row?.contactLengthMm ?? 0, 50, 0.01, `${side} line length`);
    assert.match(row?.reading ?? '', /rolls/);
  }
  // Its round ends are the only faces it stands on.
  assert.deepEqual(new Set(ranked(lying).filter(r => r.stable).map(r => r.face)), new Set(['LEFT', 'RIGHT']));
});

test('a round bar standing on its end holds on a round footprint of about pi r², and still ranks below lying along its length', needsPython, () => {
  const { standing } = fixtures();
  const rows = ranked(standing);
  assert.deepEqual(new Set(rows.slice(-2).map(r => r.face)), new Set(['TOP', 'BOTTOM']), JSON.stringify(rows.map(r => [r.face, r.settledFootprintMm2])));
  const bottom = byFace(rows).get('BOTTOM');
  assert.equal(bottom?.contact, 'area');
  assert.equal(bottom?.stable, true);
  near(bottom?.footprintMm2 ?? 0, Math.PI * 25, 0.5, 'end footprint');
  near(bottom?.marginMm ?? 0, 5, 0.01, 'margin to the rim');
  near(bottom?.centreHeightMm ?? 0, 25, 0.01, 'centre height');
  assert.equal(byFace(rows).get('FRONT')?.contact, 'line');
});

test('a quarter round whose own lowest generator is cut away touches along its real edge only, and is not stable', needsPython, () => {
  const { quarter } = fixtures();
  // The sector from 30 to 120 degrees about z, put down toward -x (LEFT): the round face's lowest generator would be at
  // x = -5, y = 0, which is not on the face. It touches along its edge at 120 degrees (x = -2.5, y = 4.33), the centre of
  // mass (x 0.78, y 2.90) 1.43 mm beside it.
  near(quarter.centre[0] ?? 0, 0.7766, 1e-3, 'centre x');
  near(quarter.centre[1] ?? 0, 2.8982, 1e-3, 'centre y');
  const left = byFace(ranked(quarter)).get('LEFT');
  assert.equal(left?.contact, 'line', JSON.stringify(left));
  assert.equal(left?.stable, false);
  assert.equal(left?.footprintMm2, 0);
  assert.equal(left?.tipDeg, 0);
  near(left?.contactLengthMm ?? 0, 10, 0.01, 'the edge is the length of the quarter round');
  near(left?.marginMm ?? 0, -1.43, 0.01, 'centre beside the edge');
  near(left?.centreHeightMm ?? 0, 3.28, 0.01, 'centre above the plane through the edge (x = -2.5)');
  // Toward +x the generator at 0 degrees is cut away too: it touches along its edge at 30 degrees.
  assert.equal(byFace(ranked(quarter)).get('RIGHT')?.contact, 'line');
  // It lies on its flat ends.
  assert.deepEqual(new Set(ranked(quarter).filter(r => r.stable).map(r => r.face)), new Set(['TOP', 'BOTTOM']));
});

test('a spherical cap whose sphere\'s lowest point is not on it touches at its rim, a point', needsPython, () => {
  const { cap } = fixtures();
  // Above latitude 30 degrees: toward +x the sphere's own lowest point (5, 0, 0) is cut away, the cap touches at its rim
  // (4.33, 0, 2.5), and its centre of mass (z 3.37) is 0.87 mm above that point.
  const right = byFace(ranked(cap)).get('RIGHT');
  assert.equal(right?.contact, 'point', JSON.stringify(right));
  assert.equal(right?.stable, false);
  near(right?.centreHeightMm ?? 0, 4.33, 0.01, 'centre above the plane through the rim');
  near(right?.marginMm ?? 0, -0.87, 0.01, 'centre beside the rim point');
  assert.equal(byFace(ranked(cap)).get('TOP')?.contact, 'point', 'on its crown, where the sphere\'s lowest point is on it');
  const bottom = byFace(ranked(cap)).get('BOTTOM');
  assert.equal(bottom?.stable, true);
  near(bottom?.footprintMm2 ?? 0, Math.PI * 4.3301 ** 2, 0.5, 'its flat base');
});

test('two inclined bars touch at their two rims only: no line rises from the bench into a footprint', needsPython, () => {
  const { inclined } = fixtures();
  // One fused solid: two round bars along (1, 0, 1) from y = -10 and y = 10, joined by a block at their upper ends. On
  // BOTTOM each bar's lowest generator rises away from the bench at 45 degrees: it touches at its rims only, the points
  // (3.54, -10, -3.54) and (3.54, 10, -3.54), 20 mm apart, and the centre of mass (z 20.64) is 24.18 mm above them.
  const bottom = byFace(ranked(inclined)).get('BOTTOM');
  assert.equal(bottom?.contact, 'point', JSON.stringify(bottom));
  assert.equal(bottom?.footprintMm2, 0);
  assert.equal(bottom?.stable, false);
  assert.equal(bottom?.tipDeg, 0);
  near(bottom?.contactLengthMm ?? 0, 20, 0.01, 'the two rim points apart');
  near(bottom?.centreHeightMm ?? 0, 24.18, 0.01, 'centre above the rims');
  assert.match(bottom?.reading ?? '', /^rocks on BOTTOM: it touches at 2 points 20 mm apart/);
  // Put down on FRONT the near bar does lie along its whole lowest generator: a line.
  assert.equal(byFace(ranked(inclined)).get('FRONT')?.contact, 'line');
});

test('three trimmed spherical supports hold on the triangle of their arcs\' ends, where no full circle has its lowest point', needsPython, () => {
  const { supports } = fixtures();
  // Toward +x (RIGHT) each support touches at the corner where its latitude-30 arc ends, (3.75, y + 2.17, z + 2.5): the
  // three corners make a 200 mm² triangle with the centre of mass (y 11.47, z 11.53) 1.18 mm inside its nearest edge and
  // 2.45 mm up, so it tips at 25.7 degrees.
  const right = byFace(ranked(supports)).get('RIGHT');
  assert.equal(right?.contact, 'area', JSON.stringify(right));
  assert.equal(right?.stable, true);
  near(right?.footprintMm2 ?? 0, 200, 0.1, 'triangle of the three corners');
  near(right?.marginMm ?? 0, 1.18, 0.01, 'centre inside the nearest edge');
  near(right?.centreHeightMm ?? 0, 2.45, 0.01, 'centre height');
  near(right?.tipDeg ?? 0, 25.7, 0.1, 'tip angle');
});

test('two spherical sectors touch at their arcs\' tangent points only: no width around a curved edge, not stable', needsPython, () => {
  const { tangent } = fixtures();
  // A 0.5 mm plate on two sectors of a radius 5 mm sphere (latitude 30 to 60, longitude -10 to 10 degrees) at z 0 and 20:
  // toward +x (RIGHT) each touches only at the middle of its latitude-30 arc, (4.33, 0, 2.5) and (4.33, 0, 22.5), the
  // arc curving off the bench to both sides. Two points 20 mm apart, nothing between or beside them.
  const right = byFace(ranked(tangent)).get('RIGHT');
  assert.equal(right?.contact, 'point', JSON.stringify(right));
  assert.equal(right?.footprintMm2, 0);
  assert.equal(right?.stable, false);
  assert.equal(right?.tipDeg, 0);
  near(right?.contactLengthMm ?? 0, 20, 0.01, 'the two tangent points apart');
  assert.match(right?.reading ?? '', /^rocks on RIGHT: it touches at 2 points 20 mm apart/);
});
