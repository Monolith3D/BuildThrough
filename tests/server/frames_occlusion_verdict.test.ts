import assert from 'node:assert/strict';
import {test} from 'node:test';
import {CameraAnalyzer, CameraFrame, FOV_DEGREES, FIT_MARGIN, REFERENCE_FRAME_ASPECT, REFERENCE_TAN_HALF_H, REFERENCE_TAN_HALF_V, OCC_PREFIX, classifyMetric, rayForFrame} from '../../server/frames/check_camera_frames.ts';
import { numberValueOf as num } from '../../server/json_value.ts';
import type {Triangle} from '../../server/frames/check_camera_frames.ts';

const view = new CameraFrame({target: [0, 0, 0], position: [0, 0, 200], right: [1, 0, 0], up: [0, 1, 0], outward: [0, 0, 1], aspect: REFERENCE_FRAME_ASPECT, fovDegrees: FOV_DEGREES, tanVertical: REFERENCE_TAN_HALF_V, tanHorizontal: REFERENCE_TAN_HALF_H, distance: 200, zoom: 1, margin: FIT_MARGIN});
type Rect = [number, number, number, number];
type Point = [number, number, number];
const point = (x: number, y: number, z: number): Point => {
  const [eye, direction] = rayForFrame(view, x, y), t = (z - eye[2]) / direction[2];
  return [eye[0] + t * direction[0], eye[1] + t * direction[1], z];
};
const quad = ([x0, y0, x1, y1]: Rect, z = 0): Triangle[] => {
  const a = point(x0, y0, z), b = point(x1, y0, z), c = point(x1, y1, z), d = point(x0, y1, z);
  return [[a, b, c], [a, c, d]];
};
const frame = (): Triangle[] => [[0, 0, 1, .05], [0, .95, 1, 1], [0, .05, .05, .95], [.95, .05, 1, .95]].flatMap(r => quad(r as Rect, 10));

function scene(blocked: boolean, missing = false, solid = false, duplicate = false) {
  const analyzer = Object.create(CameraAnalyzer.prototype) as CameraAnalyzer;
  const rectangles = new Map<string, Rect>(solid ? [['a', [.1, .1, .9, .9]]] : [['a', [.1, .1, .14, .14]], ['b', [.86, .86, .9, .9]]]);
  if (duplicate) {
    rectangles.set('b', [.1, .1, .14, .14]);
    rectangles.set('c', [.86, .86, .9, .9]);
  }
  const members = new Set(rectangles.keys()), reads = new Map<string, number>();
  const meshes = new Map([...rectangles].map(([id, rect]) => [id, missing ? [] : quad(rect)]));
  meshes.set('wall', blocked ? quad([0, 0, 1, 1], 10) : frame());
  let boundsReads = 0;
  const offRay = Array.from({length: 4}, () => quad([1.1, 1.1, 1.2, 1.2], 10)).flat();
  for (const p of new Set(offRay.flat())) for (const a of [0, 1, 2] as const) { const value = p[a]; Object.defineProperty(p, a, {get() { boundsReads++; return value; }}); }
  meshes.set('off-ray', offRay);
  analyzer.parts = new Map([...meshes.keys()].map(id => [id, {}]));
  Object.assign(analyzer, {boundsCache: new Map(), displayTriangles: (id: string): Triangle[] => { reads.set(id, (reads.get(id) ?? 0) + 1); return meshes.get(id) ?? []; }});
  const records = [...rectangles].map(([id, rect]) => ({occurrence: OCC_PREFIX + id, clippedScreenBox: rect, depth: 200}));
  records.push({occurrence: OCC_PREFIX + 'wall', clippedScreenBox: [0, 0, 1, 1], depth: 190}, {occurrence: OCC_PREFIX + 'off-ray', clippedScreenBox: [0, 0, 1, 1], depth: 190});
  const measure = () => analyzer.occlusion(members, {clippedScreenBox: [.1, .1, .9, .9], depth: 200}, records, [], view);
  return {result: measure(), reads, boundsReads: () => { measure(); return boundsReads; }, coordinates: offRay.length * 9};
}

test('a sparse unit the first grid misses is read by a finer grid', () => {
  const {result} = scene(false);
  assert.equal(result.occlusionTested, true);
  assert.equal(result.meshConfirmed, false);
  assert.equal(num(result.meshOcclusionFraction), 0);
});

test('the same sparse unit behind a real wall is confirmed occluded', () => {
  const {result} = scene(true);
  assert.equal(result.occlusionTested, true);
  assert.equal(result.meshConfirmed, true);
  assert.equal(num(result.meshOcclusionFraction), 1);
});

test('a missing target mesh still has no occlusion verdict', () => {
  const {result} = scene(false, true);
  assert.equal(result.occlusionTested, false);
  assert.equal(result.meshOcclusionFraction, null);
});

test('a solid unit is measured on the first grid, its triangles read once', () => {
  const {result, reads, boundsReads, coordinates} = scene(false, false, true);
  assert.equal(result.occlusionTested, true);
  assert.equal(result.validRaySamples, 25);
  assert.equal(reads.get('a'), 1);
  assert.ok((reads.get('wall') ?? Infinity) <= 2, 'one bounds pass and one tree cover all rays through the blocker');
  assert.ok(boundsReads() <= 2 * coordinates, 'an off-ray blocker needs only a bounds pass, not a tree');
});

test('overlapping member boxes do not count the same rays twice', () => {
  const {result} = scene(false, false, false, true);
  assert.equal(result.occlusionTested, true);
  assert.equal(result.validRaySamples, scene(false).result.validRaySamples);
});

function thinScene(blocked: boolean, missing = false, clipped = false) {
  const analyzer = Object.create(CameraAnalyzer.prototype) as CameraAnalyzer;
  const ring = [[.1,.1,.9,.104],[.1,.896,.9,.9],[.1,.104,.104,.896],[.896,.104,.9,.896]];
  const meshes = new Map<string, Triangle[]>([
    ['loop', missing ? [] : ring.flatMap(r => quad(r as Rect, clipped ? 201 : 0))],
    ['wall', blocked ? quad([0,0,1,1],10) : frame()],
  ]);
  analyzer.parts = new Map([...meshes.keys()].map(id => [id, {}]));
  Object.assign(analyzer, {boundsCache: new Map(), displayTriangles: (id: string): Triangle[] => meshes.get(id) ?? []});
  return analyzer.occlusion(new Set(['loop']), {clippedScreenBox:[.1,.1,.9,.9],depth:200}, [
    {occurrence:OCC_PREFIX+'loop',clippedScreenBox:[.1,.1,.9,.9],depth:200},
    {occurrence:OCC_PREFIX+'wall',clippedScreenBox:[0,0,1,1],depth:190, name:'wall'},
  ], [], view);
}

test('a connected thin loop the grids miss is read by rays over its triangles', () => {
  const answer = thinScene(false);
  assert.equal(answer.occlusionTested, true);
  assert.equal(answer.meshConfirmed, false);
  assert.equal(num(answer.meshOcclusionFraction), 0);
});

test('a wall in front hides the same thin loop, and the verdict names it', () => {
  const answer = thinScene(true);
  assert.equal(answer.occlusionTested, true);
  assert.equal(answer.meshConfirmed, true);
  assert.equal(num(answer.meshOcclusionFraction), 1);
  assert.deepEqual(answer.hiddenBy, [{occurrence: OCC_PREFIX + 'wall', name: 'wall', rays: num(answer.validRaySamples)}]);
});

test('a missing loop mesh remains unknown', () => {
  const answer = thinScene(false, true);
  assert.equal(answer.occlusionTested, false);
  assert.equal(answer.meshOcclusionFraction, null);
});

test('triangles behind the camera cannot make an unknown subject clear', () => {
  const answer = thinScene(false, false, true);
  assert.equal(answer.occlusionTested, false);
  assert.equal(answer.meshOcclusionFraction, null);
});

test('seated screw heads under a chain: the verdict names each part that hides them, nearest the camera first', () => {
  const analyzer = Object.create(CameraAnalyzer.prototype) as CameraAnalyzer;
  const meshes = new Map<string, Triangle[]>([
    ['screw', quad([.4, .4, .6, .6])], ['chain', quad([.35, .35, .65, .65], 5)], ['cover', quad([.38, .38, .5, .62], 10)], ['plate', quad([0, 0, 1, 1], -5)],
  ]);
  analyzer.parts = new Map([...meshes.keys()].map(id => [id, {}]));
  Object.assign(analyzer, {boundsCache: new Map(), displayTriangles: (id: string): Triangle[] => meshes.get(id) ?? []});
  const row = (id: string, rect: Rect, depth: number) => ({occurrence: OCC_PREFIX + id, name: id, clippedScreenBox: rect, depth});
  const answer = analyzer.occlusion(new Set(['screw']), {clippedScreenBox: [.4, .4, .6, .6], depth: 200}, [
    row('screw', [.4, .4, .6, .6], 200), row('chain', [.35, .35, .65, .65], 195), row('cover', [.38, .38, .5, .62], 190), row('plate', [0, 0, 1, 1], 205),
  ], [], view);
  assert.equal(answer.meshConfirmed, true);
  const by = answer.hiddenBy as {name: string; rays: number}[];
  assert.deepEqual(by.map(b => b.name).sort(), ['chain', 'cover'], 'the plate behind the screw hides nothing');
  assert.ok(by.every(b => b.rays > 0));
  assert.deepEqual(by, [...by].sort((a, b) => b.rays - a.rays || (a.name < b.name ? -1 : 1)), 'the part stopping the most rays first');
  assert.equal(by.reduce((n, b) => n + b.rays, 0), answer.occludedRaySamples);
  // Two blockers over the whole unit: every ray goes to the one nearer the camera, whichever is nominated first.
  for (const order of [['chain', 'cover'], ['cover', 'chain']]) {
    meshes.set('chain', quad([.35, .35, .65, .65], 5)).set('cover', quad([.3, .3, .7, .7], 10)); Object.assign(analyzer, {boundsCache: new Map()});
    const rows = order.map(id => id === 'chain' ? row('chain', [.35, .35, .65, .65], 195) : row('cover', [.3, .3, .7, .7], 190));
    const both = analyzer.occlusion(new Set(['screw']), {clippedScreenBox: [.4, .4, .6, .6], depth: 200}, [row('screw', [.4, .4, .6, .6], 200), ...rows], [], view);
    assert.deepEqual(both.hiddenBy, [{occurrence: OCC_PREFIX + 'cover', name: 'cover', rays: num(both.validRaySamples)}], `nominated ${order.join(', ')}`);
  }
});

test('a unit a nearer part covers in part is measured and named, and fails nothing', async () => {
  const {frameVerdict} = await import('../../server/joins/frame_verdict.ts');
  const analyzer = Object.create(CameraAnalyzer.prototype) as CameraAnalyzer;
  const meshes = new Map<string, Triangle[]>([['unit', quad([.1, .1, .9, .9])], ['panel', quad([.1, .1, .5, .9], 10)]]);
  analyzer.parts = new Map([...meshes.keys()].map(id => [id, {}]));
  Object.assign(analyzer, {boundsCache: new Map(), displayTriangles: (id: string): Triangle[] => meshes.get(id) ?? []});
  const measure = (cover: Rect) => {
    meshes.set('panel', quad(cover, 10)); Object.assign(analyzer, {boundsCache: new Map()});
    return analyzer.occlusion(new Set(['unit']), {clippedScreenBox: [.1, .1, .9, .9], depth: 200}, [
      {occurrence: OCC_PREFIX + 'unit', name: 'unit', clippedScreenBox: [.1, .1, .9, .9], depth: 200}, {occurrence: OCC_PREFIX + 'panel', name: 'panel', clippedScreenBox: cover, depth: 190},
    ], [], view);
  };
  const half = measure([.1, .1, .5, .9]);
  assert.equal(num(half.boxCoverageFraction), .5);
  assert.equal(half.occlusionTested, true);
  assert.equal(half.meshConfirmed, false);
  const hidden = num(half.meshOcclusionFraction);
  assert.ok(hidden > .4 && hidden < .7, `half the unit is hidden (${hidden})`);
  assert.deepEqual(half.hiddenBy, [{occurrence: OCC_PREFIX + 'panel', name: 'panel', rays: num(half.occludedRaySamples)}]);
  // Through the verdict: the step passes as before, and says what hides the unit and how much.
  const state = {parts: [], occlusion: [{id: 'u', name: 'unit', inFrameFraction: 1, ...half}], occludedUnits: [], occlusionUntested: 0, cutByFrameEdge: 0};
  const verdict = frameVerdict([{stepKey: 'js_fit', stageStep: 1, sample: 's', states: {start: state, finish: state}}]);
  assert.equal(verdict['verdict'], 'pass');
  const share = Math.round(num(half.occludedRaySamples) / num(half.validRaySamples) * 1e3) / 1e3;
  assert.deepEqual((verdict['steps'] as Record<string, unknown>[])[0]?.['obstructed'], ['start', 'finish'].map(boundary => ({boundary, unit: 'unit', hidden, hiddenBy: [{part: 'panel', share}]})));
  // Confirmed high ray occlusion (>= MESH_OCCLUSION_CONFIRM over sufficient samples) is never discarded
  // merely because projected AABB box coverage was slightly below 98%.
  const most = measure([.1, .1, .86, .9]);
  assert.ok(num(most.boxCoverageFraction) < .98);
  assert.equal(num(most.meshOcclusionFraction), 1);
  assert.equal(most.meshConfirmed, true);
  const findings = classifyMetric({ inFrameFraction: 1, screenAreaFraction: 0.2, centerOffset: { norm: 0 }, occlusion: most }, null);
  assert.ok(findings.some(([kind]) => kind === 'mover-occluded'), 'confirmed high ray occlusion emits mover-occluded');
});
