import assert from 'node:assert/strict';
import { test } from 'node:test';
import { must } from '../../server/checked.ts';
import { cameraInside, frameCopies, playbackCorners } from '../../server/joins/camera_check.ts';
import { builderCamera, boxCorners } from '../../server/joins/framing.ts';
import type { GraphModel } from '../../server/joins/resolve.ts';
import type { Box, Vec3 } from '../../server/joins/vec.ts';
import type { TimelineSequence, TimelineState } from '../../server/sequence/stage-timeline.ts';

const cube: Box = { min: [-5, -5, -5], max: [5, 5, 5] };
const camera = builderCamera(boxCorners(cube), [0, 0, 0, 1], 0.2)!.camera;

test('the removed operation is refused with the build hint and no alias',async()=>{
  const {handle}=await import('../../server/joins/api.ts');
  const old=await handle({op:'publish'});
  assert.equal(old.ok,false);
  assert.match(JSON.stringify(old),/RENAMED_OP.*build/);
  const ops=await handle({op:'ops'}) as unknown as {ops:{write:string[]}};
  assert.ok(ops.ops.write.includes('build'));
  assert.ok(!ops.ops.write.includes('publish'));
});
function fixture(blocker: Vec3, subject: Box = cube) {
  const boxes = new Map<string, Box>([['cube', subject], ['blocker', { min: blocker.map(v => v - 2) as Vec3, max: blocker.map(v => v + 2) as Vec3 }]]);
  const sample = { label: 'one sample', occIds: new Set(boxes.keys()), seat: (id: string) => ({ box: boxes.get(id)!, world: [[1, 0, 0, 0], [0, 1, 0, 0], [0, 0, 1, 0], [0, 0, 0, 1]] }) };
  const model = { project: { checkSamples: new Map([['one', sample]]), occ: new Map() }, samples: [{ sample }] } as unknown as GraphModel;
  const state: TimelineState = { visible: ['occ|cube', 'occ|blocker'], pose: {}, rotation: {}, rotationPivot: {} };
  const doc = { seq: { steps: [{ key: 'fit', stageId: 'stage', focus: ['occ|cube'], views: { 0: { r: [0, 0, 0, 1], z: 0.2 } } }], groups: [], roleGroup: {}, stageOrder: ['stage'], stageTimelines: { stage: { id: 'stage', version: 1, initial: state, segments: [{ kind: 'step', stepKey: 'fit', durationMs: 500, tracks: [], visibility: { reveal: [], hide: [] } }] } } } };
  return { doc, model, state, segment: doc.seq.stageTimelines.stage.segments[0]! };
}

test('R3: a blocker rotated 180 degrees about its pivot contains the camera', () => {
  const f = fixture([-camera[0], -camera[1], camera[2]]);
  f.state.rotation['occ|blocker'] = [0, 0, 1, 0];
  f.state.rotationPivot['occ|blocker'] = [0, 0, 0];
  assert.ok(cameraInside(f.doc, f.model).some(hit => hit.part === 'occ|blocker'));
});

test('R3: the start and middle of the beat are checked even when the finish is clear', () => {
  // The camera stands where one fit to the focus over the whole motion puts it (the cube does not move here), and a
  // blocker passes through that spot at the start or the middle, gone by the finish.
  for (const [from, to, moment] of [[[0, 0, 0], [1000, 0, 0], 0], [[1000, 0, 0], [-1000, 0, 0], 250]] as [Vec3, Vec3, number][]) {
    const f = fixture(camera);
    f.state.pose['occ|blocker'] = from;
    (f.segment.tracks as unknown[]).push({ id: 'move', target: 'occ|blocker', channel: 'translation', startMs: 0, durationMs: 500, from, to });
    const hits = cameraInside(f.doc, f.model);
    assert.ok(hits.some(hit => hit.moment === moment && hit.part === 'occ|blocker'), JSON.stringify(hits));
    assert.ok(!hits.some(hit => hit.moment === 500));
  }
});

test('the camera is fitted once to the focus over the whole motion, as the Builder plays it', () => {
  // The cube arrives from 1000 mm away: the Builder frames its whole travel, so the camera stands well back. A blocker
  // where a fit to the seated cube alone would put the camera is not where the camera is.
  const f = fixture(camera);
  f.state.pose['occ|cube'] = [1000, 0, 0];
  (f.segment.tracks as unknown[]).push({ id: 'arrive', target: 'occ|cube', channel: 'translation', startMs: 0, durationMs: 500, from: [1000, 0, 0], to: [0, 0, 0] });
  assert.deepEqual(cameraInside(f.doc, f.model), []);
});

test('the held camera is fitted to the beat\'s first and last instant only, as the Builder fits it', () => {
  // A rod half-turns about its middle: at the middle of the beat it lies across the view, at both ends along it. The
  // Builder fits the ends only, so a blocker where that fit stands holds the camera at every moment checked.
  const rod: Box = { min: [-500, -5, -5], max: [500, 5, 5] };
  const fit = builderCamera(boxCorners(rod), [0, 0, 0, 1], 0.2);
  assert.ok(fit);
  const f = fixture(fit.camera, rod);
  (f.segment.tracks as unknown[]).push({ id: 'turn', target: 'occ|cube', channel: 'rotation', startMs: 0, durationMs: 500, from: [0, 0, 0, 1], to: [0, 1, 0, 0], pivot: [0, 0, 0] });
  const moments = new Set(cameraInside(f.doc, f.model).filter(hit => hit.part === 'occ|blocker').map(hit => hit.moment));
  assert.ok(moments.has(0) && moments.has(500), JSON.stringify([...moments]));
});

test('R3: nested rotations, pivots and root offsets use Builder composition order', () => {
  const h = Math.SQRT1_2;
  const seq = { groups: [{ id: 'child', parent: 'root' }, { id: 'root' }], roleGroup: { 'occ|part': 'child' } } as unknown as TimelineSequence;
  const state: TimelineState = { visible: [], pose: { 'occ|part': [1, 2, 3], child: [5, 0, 0], root: [0, 6, 0] }, rotation: { root: [0, 0, h, h], child: [h, 0, 0, h] }, rotationPivot: { root: [1, 0, 0], child: [0, 1, 0] } };
  const [p] = playbackCorners(seq, state, 'occ|part', [[11, 2, 3]], [10, 0, 0]);
  assert.ok(p!.every((v, i) => Math.abs(v - [10, 10, 13][i]!) < 1e-9));
});

test('R3: the view flip flag changes where the camera stands', () => {
  const f = fixture([-camera[0], camera[1], -camera[2]]);
  const view = f.doc.seq.steps[0]!.views[0] as { r: number[]; z: number; f?: number };
  assert.equal(cameraInside(f.doc, f.model).length, 0);
  view.f = 1;
  assert.ok(cameraInside(f.doc, f.model).length > 0);
  const wrongFlip = fixture([-camera[0], -camera[1], camera[2]]);
  (wrongFlip.doc.seq.steps[0] as { views: { 0: { r: number[]; z: number; f?: number } } }).views[0].f = 1;
  assert.equal(cameraInside(wrongFlip.doc, wrongFlip.model).length, 0);
});

test('a continuing beat writes no camera of its own, and a copies step after a close-up frames its units at zoom 1', () => {
  // The cube arrives from 300 mm (the head), then seats its last 20 mm (a continuing beat), then a copies step, then a
  // step of its own with no view.
  const f = fixture([1e6, 1e6, 1e6]);
  const seq = f.doc.seq as unknown as { steps: Record<string, unknown>[] };
  seq.steps = [
    { key: 'approach', stageId: 'stage', focus: ['occ|cube'], views: { 0: { r: [0, 0, 0, 1], z: 0.5 } } },
    { key: 'seat', stageId: 'stage', continues: true },
    { key: 'copies', stageId: 'stage' },
    { key: 'next', stageId: 'stage', focus: ['occ|cube'] },
  ];
  const zoom = (key: string): number | undefined => (seq.steps.find(s => s['key'] === key)?.['views'] as Record<string, { z: number }> | undefined)?.['0']?.z;
  assert.equal(frameCopies(f.doc, new Set(['copies'])), 1);
  // The Builder keeps the head's frame through a follower that writes no camera (builder/app-stage-nav.ts continueChain).
  assert.equal(seq.steps[1]?.['views'], undefined, 'the continuing beat carries the head\'s camera on');
  assert.equal(zoom('copies'), 1, 'the copies step fits the units it lays out, never the zoom before it');
  assert.equal(zoom('next'), 0.5, 'the step after keeps the view it had');
  // A copies step that continues the step before it plays in that chain's frame: no camera is written for it.
  for (const s of seq.steps) delete s['views'];
  must(seq.steps[0], 'the approach')['views'] = { 0: { r: [0, 0, 0, 1], z: 0.5 } };
  must(seq.steps[2], 'the copies step')['continues'] = true;
  assert.equal(frameCopies(f.doc, new Set(['copies'])), 0);
  assert.deepEqual([seq.steps[2]?.['views'], seq.steps[3]?.['views']], [undefined, undefined]);
});

test('camera clearance checks wrapped evaluated samples and excludes another evaluated size', () => {
  const f = fixture(camera);
  const first = must(f.model.samples[0], 'sample'), original = first.sample;
  original.key = 'one=250';
  first.sample = { ...original };
  assert.ok(cameraInside(f.doc, f.model).some(hit => hit.part === 'occ|blocker'), 'the configured camera still receives its blocker check after a sample wrapper');
  first.sample = { ...original, key: 'one=300' };
  assert.deepEqual(cameraInside(f.doc, f.model), [], 'another evaluated size is not the checked configuration');
});

test('configured camera clearance ignores rows another build plays and keeps measuring unlisted rows', () => {
  const f = fixture(camera), excluded = { playbackSteps: ['fit'], playbackSamples: [{ sample: 'another build', steps: ['fit'] }] };
  assert.deepEqual(cameraInside(f.doc, f.model, false, undefined, excluded), []);
  assert.ok(cameraInside(f.doc, f.model, false, undefined, { playbackSteps: ['fit'], playbackSamples: [{ sample: 'one sample', steps: ['fit'] }] }).length);
  assert.ok(cameraInside(f.doc, f.model, false, undefined, { playbackSteps: [], playbackSamples: [] }).length);
});

test('a chain follower without a camera is checked in the frame the reader sees it in, and a cover in the frame of both its ends', () => {
  // The head frames the resting cube closely, and a blocker stands where that camera is. The follower moves the cube
  // 300 mm: fitted afresh it would stand well back and clear, but playback keeps the head's frame through it.
  const f = fixture(camera), seq = f.doc.seq as unknown as { steps: Record<string, unknown>[]; stageTimelines: { stage: { segments: Record<string, unknown>[] } } };
  seq.steps.push({ key: 'seat', stageId: 'stage', continues: true });
  seq.stageTimelines.stage.segments.push({ kind: 'step', stepKey: 'seat', durationMs: 500, visibility: { reveal: [], hide: [] },
    tracks: [{ id: 'slide', target: 'occ|cube', channel: 'translation', startMs: 0, durationMs: 500, from: [0, 0, 0], to: [300, 0, 0] }] });
  const steps = (hits: ReturnType<typeof cameraInside>): string[] => [...new Set(hits.filter(hit => hit.part === 'occ|blocker').map(hit => hit.step))];
  assert.deepEqual(steps(cameraInside(f.doc, f.model)), ['fit', 'seat']);
  // With a camera of its own the follower is fitted to its own travel, and stands clear.
  must(seq.steps[1], 'the follower')['focus'] = ['occ|cube'];
  assert.deepEqual(steps(cameraInside(f.doc, f.model)), ['fit']);
  // A cover is fitted from its step's start and finish, as its tile is: the cube arriving from 1000 mm away puts the
  // tile's camera well back, clear of a blocker that a fit to the finish alone would stand in.
  const g = fixture(camera), step = must((g.doc.seq as unknown as { steps: Record<string, unknown>[] }).steps[0], 'the step');
  step['isStageThumbnail'] = true;
  assert.ok(cameraInside(g.doc, g.model, true).some(hit => hit.part === 'occ|blocker'), 'a resting cover stands in the blocker');
  g.state.pose['occ|cube'] = [1000, 0, 0];
  (g.segment.tracks as unknown[]).push({ id: 'arrive', target: 'occ|cube', channel: 'translation', startMs: 0, durationMs: 500, from: [1000, 0, 0], to: [0, 0, 0] });
  assert.deepEqual(cameraInside(g.doc, g.model, true), []);
});

test('only the cover a stage shows is checked', () => {
  // Two marked covers in one stage: the tile is the first one the configuration admits. The second, which stands in the
  // blocker, is never seen.
  const f = fixture(camera), seq = f.doc.seq as unknown as { steps: Record<string, unknown>[]; stageTimelines: { stage: { segments: Record<string, unknown>[] } } };
  const first = must(seq.steps[0], 'the first step');
  seq.steps.push({ key: 'second', stageId: 'stage', focus: ['occ|cube'], views: { 0: { r: [0, 0, 0, 1], z: 0.2 } }, isStageThumbnail: true });
  seq.stageTimelines.stage.segments.push({ kind: 'step', stepKey: 'second', durationMs: 500, visibility: { reveal: [], hide: [] }, tracks: [] });
  first['isStageThumbnail'] = true;
  first['views'] = { 0: { r: [0, 0, 0, 1], z: 0.05 } };
  assert.deepEqual(cameraInside(f.doc, f.model, true), [], 'the first cover stands well back and is the one shown');
  delete first['isStageThumbnail'];
  assert.ok(cameraInside(f.doc, f.model, true).some(hit => hit.step === 'second'), 'alone, the second cover is the tile');
});
