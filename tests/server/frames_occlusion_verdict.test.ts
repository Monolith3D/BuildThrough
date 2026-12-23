// Whether the parts that matter on a page can be seen, as rays from the camera to their surfaces tell, and what hides them.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as camera from '../../server/frames/check_camera_frames.ts';
import { numberValueOf as num } from '../../server/json_value.ts';

type Point = [number, number, number];
type Rect = [number, number, number, number];
const view = new camera.CameraFrame({ target: [0, 0, 0], position: [0, 0, 200], right: [1, 0, 0], up: [0, 1, 0], outward: [0, 0, 1], aspect: camera.REFERENCE_FRAME_ASPECT, fovDegrees: camera.FOV_DEGREES, tanVertical: camera.REFERENCE_TAN_HALF_V, tanHorizontal: camera.REFERENCE_TAN_HALF_H, distance: 200, zoom: 1, margin: camera.FIT_MARGIN });
/** A flat sheet that fills these parts of the picture, this near to the camera. */
function sheet([x0, y0, x1, y1]: Rect, z = 0): camera.Triangle[] {
  const at = (x: number, y: number): Point => { const [eye, way] = camera.rayForFrame(view, x, y), t = (z - eye[2]) / way[2]; return [eye[0] + t * way[0], eye[1] + t * way[1], z]; };
  const [a, b, c, d] = [at(x0, y0), at(x1, y0), at(x1, y1), at(x0, y1)];
  return [[a, b, c], [a, c, d]];
}
interface Part { mesh: camera.Triangle[]; box: Rect | [Point, Point]; depth?: number }
const flat = (box: Rect, z = 0): Part => ({ mesh: sheet(box, z), box, depth: 200 - z });
function solid(lo: Point, hi: Point, mesh?: camera.Triangle[]): Part {
  const c = camera.bboxCorners([lo, hi]), quads = [[0, 1, 3, 2], [4, 6, 7, 5], [0, 4, 5, 1], [2, 3, 7, 6], [0, 2, 6, 4], [1, 5, 7, 3]].map(side => side.map(i => c[i] as Point));
  return { box: [lo, hi], mesh: mesh ?? quads.flatMap(([a, b, d, e]) => [[a, b, d], [a, d, e]] as camera.Triangle[]) };
}
/** What is said about the parts named in `asks`, and how often each surface was read. The report knows the box of every part, the rays its surface. */
function look(parts: Record<string, Part>, asks: string[], reads: Record<string, number> = {}) {
  const rows = Object.entries(parts).map(([name, { box, depth }]): Record<string, unknown> => {
    const own = { occurrence: camera.OCC_PREFIX + name, name };
    if (box.length === 4) return { ...own, clippedScreenBox: box, screenBox: box, depth };
    const cornersNormalized = camera.projectPoints(camera.bboxCorners(box), view);
    return { ...own, cornersNormalized, ...camera.projectedMetrics(cornersNormalized) };
  });
  const analyzer = Object.create(camera.CameraAnalyzer.prototype) as camera.CameraAnalyzer;
  Object.assign(analyzer, { parts: new Map(Object.keys(parts).map(name => [name, {}])), boundsCache: new Map(), displayTriangles: (name: string) => { reads[name] = (reads[name] ?? 0) + 1; return parts[name]?.mesh ?? []; } });
  const metric = camera.aggregateMetrics(rows.filter(({ name }) => asks.includes(String(name)))), said = analyzer.occlusion(new Set(asks), metric, rows, [], view);
  return { ...said, hidden: said.meshOcclusionFraction === null ? null : num(said.meshOcclusionFraction), cover: said.boxCoverageFraction === null ? null : num(said.boxCoverageFraction), depths: Object.fromEntries(rows.map(({ name, depth }) => [String(name), num(depth)])) as Record<string, number>,
    by: (said.hiddenBy ?? []).map(({ occurrence, name, rays }): [string, number] => { assert.equal(occurrence, camera.OCC_PREFIX + name); return [name, rays]; }),
    kinds: camera.classifyMetric({ ...metric, occlusion: said }, 0).map(([kind]) => kind).filter(kind => kind.startsWith('mover-occlu')) };
}
const brief = ({ occlusionTested, meshConfirmed, hidden, kinds }: Pick<ReturnType<typeof look>, 'occlusionTested' | 'meshConfirmed' | 'hidden' | 'kinds'>) => [occlusionTested, meshConfirmed, hidden, kinds], CLEAR = [true, false, 0, []], HIDDEN = [true, true, 1, ['mover-occluded']];

const WALL = flat([0, 0, 1, 1], 10), WINDOW: Part = { ...WALL, mesh: ([[0, 0, 1, 0.05], [0, 0.95, 1, 1], [0, 0.05, 0.05, 0.95], [0.95, 0.05, 1, 0.95]] as Rect[]).flatMap(bar => sheet(bar, 10)) };
const CORNERS = { a: flat([0.1, 0.1, 0.14, 0.14]), b: flat([0.86, 0.86, 0.9, 0.9]) }, ring = (z: number): Part => ({ box: [0.1, 0.1, 0.9, 0.9], depth: 200, mesh: ([[0.1, 0.1, 0.9, 0.104], [0.1, 0.896, 0.9, 0.9], [0.1, 0.104, 0.104, 0.896], [0.896, 0.104, 0.9, 0.896]] as Rect[]).flatMap(side => sheet(side, z)) });

test('small parts far apart, and a thin ring, are found by finer rays: clear behind a window, hidden behind a wall', () => {
  for (const [parts, asks] of [[CORNERS, ['a', 'b']], [{ ring: ring(0) }, ['ring']]] as const) {
    const open = look({ ...parts, wall: WINDOW }, [...asks]), shut = look({ ...parts, wall: WALL }, [...asks]);
    assert.deepEqual([brief(open), brief(shut), shut.by], [CLEAR, HIDDEN, [['wall', shut.validRaySamples]]]);
  }
  const twice = look({ ...CORNERS, b: CORNERS.a, c: CORNERS.b, wall: WINDOW }, ['a', 'b', 'c']);
  assert.deepEqual([brief(twice), twice.validRaySamples], [CLEAR, look({ ...CORNERS, wall: WINDOW }, ['a', 'b']).validRaySamples], 'parts in one place do not count twice');
});
test('without a surface, or behind the camera, nothing is said', () => {
  for (const parts of [{ ring: { ...ring(0), mesh: [] }, wall: WINDOW }, { ring: ring(201), wall: WINDOW }] as Record<string, Part>[]) assert.deepEqual(brief(look(parts, ['ring'])), [false, false, null, ['mover-occlusion-untested']]);
  const { boxTested, occlusionTested, hidden, cover } = look({}, []);
  assert.deepEqual([boxTested, occlusionTested, hidden, cover], [false, false, null, null]);
});
test('a plain part is read once, and what no ray passes is only measured', () => {
  const reads: Record<string, number> = {}, far = Array.from({ length: 4 }, () => sheet([1.1, 1.1, 1.2, 1.2], 10)).flat(), touched = { count: 0 };
  for (const point of new Set(far.flat())) for (const axis of [0, 1, 2] as const) { const value = point[axis]; Object.defineProperty(point, axis, { get() { touched.count++; return value; } }); }
  const { validRaySamples, occlusionTested } = look({ part: flat([0.1, 0.1, 0.9, 0.9]), wall: WINDOW, far: { ...WALL, mesh: far } }, ['part'], reads);
  assert.deepEqual([occlusionTested, validRaySamples, reads.part, Number(reads.wall) <= 2, touched.count <= far.length * 9], [true, 25, 1, true, true]);
});
test('what hides a part is named, the one that stops most rays first, and of two in a row the nearer one', () => {
  const screw = flat([0.4, 0.4, 0.6, 0.6]), parts = { screw, chain: flat([0.35, 0.35, 0.65, 0.65], 5), cover: flat([0.38, 0.38, 0.5, 0.62], 10), plate: flat([0, 0, 1, 1], -5) };
  const both = look(parts, ['screw']), rays = both.by.map(([, count]) => count);
  assert.deepEqual([brief(both), both.by.map(([name]) => name).sort(), [...rays].sort((a, b) => b - a), rays.reduce((sum, count) => sum + count, 0)], [HIDDEN, ['chain', 'cover'], rays, both.occludedRaySamples], 'the plate behind it hides nothing');
  const cover = flat([0.3, 0.3, 0.7, 0.7], 10);
  for (const order of [{ screw, chain: parts.chain, cover }, { screw, cover, chain: parts.chain }]) { const one = look(order, ['screw']); assert.deepEqual(one.by, [['cover', one.validRaySamples]]); }
});
test('a part covered in part is measured, and hidden once nearly all rays are stopped, whatever its box says', () => {
  const behind = (cover: Rect) => look({ unit: flat([0.1, 0.1, 0.9, 0.9]), panel: flat(cover, 10) }, ['unit']), half = behind([0.1, 0.1, 0.5, 0.9]), most = behind([0.1, 0.1, 0.86, 0.9]);
  assert.deepEqual([half.cover, half.meshConfirmed, Number(half.hidden) > 0.4 && Number(half.hidden) < 0.7, half.by, half.kinds], [0.5, false, true, [['panel', half.occludedRaySamples]], []]);
  assert.deepEqual([Number(most.cover) < 0.98, brief(most)], [true, HIDDEN]);
  const corner = look({ part: solid([-2, -2, 0], [2, 2, 2]), corner: solid([0, 0, 50], [3, 3, 52]) }, ['part']);
  assert.deepEqual([corner.boxTested, corner.boxSuspect, corner.occlusionTested, corner.meshConfirmed, Number(corner.hidden) > 0 && Number(corner.hidden) < 0.5, corner.by, corner.kinds], [true, false, true, false, true, [['corner', corner.occludedRaySamples]], []]);
});
test('a copy inside the part around it is hidden, and its twin beside it is not', () => {
  const parts = { body: solid([-20, -20, -20], [20, 20, 20]), inside: solid([-2, -2, 5], [2, 2, 15]), beside: solid([-2, 30, 5], [2, 34, 15]) }, inside = look(parts, ['inside']);
  assert.ok(Number(inside.depths.body) > Number(inside.depths.inside), 'though the body is farther by its middle');
  assert.deepEqual([brief(inside), look(parts, ['beside']).kinds, look(parts, ['beside']).meshConfirmed], [HIDDEN, [], false]);
});
test('a box before a part is only a suspicion: the rays pass an opening, and what is too near to be drawn', () => {
  const part = solid([-2, -2, 0], [2, 2, 2]), bars = ([[[-20, 15, 50], [20, 20, 52]], [[-20, -20, 50], [20, -15, 52]], [[-20, -15, 50], [-15, 15, 52]], [[15, -15, 50], [20, 15, 52]]] as [Point, Point][]).flatMap(([lo, hi]) => solid(lo, hi).mesh);
  assert.equal(view.near, camera.NEAR);
  for (const before of [solid([-20, -20, 50], [20, 20, 52], bars), solid([-20, -20, -20], [20, 20, 199.95])]) { const { boxSuspect, occlusionTested, occludedRaySamples, kinds } = look({ part, before }, ['part']); assert.deepEqual([boxSuspect, occlusionTested, occludedRaySamples, kinds], [true, true, 0, []]); }
});
test('a part that reaches behind the camera still hides what is behind it', () => {
  const at = (x: number, y: number): Point => [x, y, 100 + (8 / 3) * y], sloped = solid([-20, -30, 20], [20, 60, 260], [[at(-20, -30), at(20, -30), at(20, 60)], [at(-20, -30), at(20, 60), at(-20, 60)]]);
  assert.ok(camera.projectPoints(camera.bboxCorners(sloped.box as [Point, Point]), view).some(([, , depth]) => depth < 0));
  const { meshConfirmed, kinds } = look({ part: solid([-2, -2, 0], [2, 2, 2]), sloped }, ['part']);
  assert.deepEqual([meshConfirmed, kinds], [true, ['mover-occluded']]);
});
test('a part in the middle that can be seen is no finding, one beside the frame or its middle is', () => {
  const seen = { boxSuspect: true, occlusionTested: true, meshConfirmed: false, meshOcclusionFraction: 0, validRaySamples: 25 }, kinds = (inFrameFraction: number, norm: number) => camera.classifyMetric({ inFrameFraction, screenAreaFraction: 1, centerOffset: { norm }, occlusion: seen }, 0).map(([kind]) => kind);
  assert.deepEqual([kinds(1, 0), kinds(0, 0), kinds(1, 1)], [[], ['mover-out-of-frame'], ['mover-center-far-off-frame']]);
});
