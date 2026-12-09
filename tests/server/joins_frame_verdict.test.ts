// Single-use check output (server/check_output.ts) and the frame op's verdict (server/joins/frame_verdict.ts): a check
// answers in kilobytes, and its full per-part output is written only on request, only under the ephemeral root, never
// in a graph store or the workspace, and never past its cap.
//
// Run from the repository root: node --test tests/server/joins_frame_verdict.test.ts
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { FullOutputCapExceeded, FullOutputError, ephemeralRoot, fullOutputCap, fullOutputPath, refusedFullOutput, writeCappedJson, writeCappedOutput } from '../../server/check_output.ts';
import { compactReview, frameVerdict, verdictInput } from '../../server/joins/frame_verdict.ts';

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'check-output-'));
const ephemeral = path.join(scratch, 'ephemeral');
fs.mkdirSync(ephemeral);
const env = { MONOLITH_EPHEMERAL_DIR: ephemeral } as NodeJS.ProcessEnv;
test.after(() => fs.rmSync(scratch, { recursive: true, force: true }));
type Json = Record<string, unknown>;

test('the ephemeral root is MONOLITH_EPHEMERAL_DIR, else builder-check-output in the system temp folder', () => {
  assert.equal(ephemeralRoot(env), ephemeral);
  assert.equal(ephemeralRoot({}), path.resolve(path.join(os.tmpdir(), 'builder-check-output')));
  const file = fullOutputPath(null, 'camera frames', 'review.json', env);
  assert.equal(path.dirname(path.dirname(file)), ephemeral);
  assert.match(path.basename(path.dirname(file)), /^camera-frames-\d{8}T\d{6}Z-\d+-[0-9a-f]{6}$/);
});

test('a full output is refused outside the ephemeral root, in a store, in the workspace, and as a second format', () => {
  assert.match(String(refusedFullOutput(path.join(scratch, 'elsewhere.json'), env)), /outside the ephemeral root/);
  const store = path.join(ephemeral, 'store');
  fs.mkdirSync(path.join(store, '.state'), { recursive: true });
  fs.writeFileSync(path.join(store, '.state', 'example.history.jsonl'), '');
  assert.match(String(refusedFullOutput(path.join(store, 'example', 'x.json'), { ...env, JOINS_STORE_DIR: store })), /join store JOINS_STORE_DIR/);
  assert.match(String(refusedFullOutput(path.join(store, 'deep', 'x.json'), env)), /inside the join graph store/);
  // The workspace MONOLITH_ROOT names, and its projects folder, are refused even inside the ephemeral root. Without the
  // variable no folder is taken for the workspace.
  const workspace = path.join(ephemeral, 'workspace');
  assert.match(String(refusedFullOutput(path.join(workspace, 'projects', 'example', 'graph', 'x.json'), { ...env, MONOLITH_ROOT: workspace })), /project folders/);
  assert.match(String(refusedFullOutput(path.join(workspace, 'scratch', 'x.json'), { ...env, MONOLITH_ROOT: workspace })), /inside the workspace/);
  assert.equal(refusedFullOutput(path.join(workspace, 'scratch', 'x.json'), env), null);
  assert.match(String(refusedFullOutput(path.join(ephemeral, 'run', 'x.finite-json'), env)), /second format/);
  assert.match(String(refusedFullOutput(path.join(ephemeral, 'run', 'x.compact.json'), env)), /second format/);
  const repository = path.join(ephemeral, 'checkout');
  assert.match(String(refusedFullOutput(path.join(repository, 'x.json'), env, [repository])), /repository keeps no check output/);
  assert.equal(refusedFullOutput(path.join(ephemeral, 'run', 'x.json'), env), null);
  assert.throws(() => fullOutputPath(path.join(store, 'x.json'), 'tool', 'x.json', env), FullOutputError);
  // A symlink into the store does not hide it.
  fs.symlinkSync(store, path.join(ephemeral, 'alias'));
  assert.match(String(refusedFullOutput(path.join(ephemeral, 'alias', 'x.json'), env)), /join graph store/);
});

test('a write past its cap is stopped and leaves nothing; one under it is renamed into place', () => {
  const file = path.join(ephemeral, 'capped', 'big.json');
  assert.throws(() => writeCappedOutput(file, 1024, write => { for (let i = 0; i < 100; i++) write('x'.repeat(100)); }), FullOutputCapExceeded);
  assert.deepEqual(fs.readdirSync(path.dirname(file)), []);
  assert.equal(writeCappedJson(file, 1024, { a: 1 }), 8);
  assert.equal(fs.readFileSync(file, 'utf8'), '{"a":1}\n');
  assert.deepEqual(fs.readdirSync(path.dirname(file)), ['big.json']);
  assert.equal(fullOutputCap(null, {}), 200 * 1024 * 1024);
  assert.equal(fullOutputCap(null, { MONOLITH_FULL_OUTPUT_CAP_MB: '50' }), 50 * 1024 * 1024);
  assert.equal(fullOutputCap(1, {}), 1024 * 1024);
  assert.throws(() => fullOutputCap(-1, {}), FullOutputError);
});

/** The framed-subject state of a step that reveals no copies. */
const noSubjects = { parts: [], onScreen: 0, cutByFrameEdge: 0, occlusion: [], occludedUnits: [], occlusionUntested: 0, focusPartsOnScreen: false, focusVisible: false, nearestShownPart: null };

/**
 * A describeCase review of a big join: 900 parts on screen at each boundary, one focus part cut, one unit occluded by a
 * chain, and one a cover hides in part while the frame edge cuts it. Those two state their share of the frame and the
 * view's angle to their travel, the second, a flat one, how it faces the view.
 */
function review(step: string, sample: string): Json {
  const parts = Array.from({ length: 900 }, (_v, k) => ({ occurrence: `occ|p${k}`, name: `part ${k}`, screenBox: [0, 0, 0.1, 0.1], clippedScreenBox: [0, 0, 0.1, 0.1],
    inFrameFraction: k === 0 ? 0.4 : 1, depth: k, depthRank: k, focus: k < 3 }));
  const occlusion = Array.from({ length: 40 }, (_v, k) => ({ id: `u${k}`, name: `unit ${k}`, members: parts.slice(0, 50).map(p => p.occurrence), meshConfirmed: k === 0, occlusionTested: true,
    ...(k === 0 ? { validRaySamples: 25, meshOcclusionFraction: 0.96, hiddenBy: [{ occurrence: 'occ|chain', name: 'chain', rays: 24 }] } : {}),
    ...(k === 1 ? { validRaySamples: 25, meshOcclusionFraction: 0.4, hiddenBy: [{ occurrence: 'occ|cover', name: 'cover', rays: 10 }], inFrameFraction: 0.7, facing: { part: 'plate', degrees: 4 } } : {}),
    ...(k < 2 ? { frameShare: 0.02, alongDeg: 12.5 } : {}) }));
  const state = { parts, onScreen: 900, cutByFrameEdge: 5, occlusion, occludedUnits: occlusion.filter(u => u.meshConfirmed), occlusionUntested: 0,
    focusPartsOnScreen: true, focusVisible: true, nearestShownPart: { occurrence: 'occ|p0', name: 'part 0', depthMm: 12 } };
  return { family: 'F', sample, code: 'C', stageId: 'stage', stageStep: 1, stepKey: step, localIndex: 0, title: 'Fit', viewName: 'Front', explicitView: false,
    camera: { distance: 300, zoom: 1, frameWidthMm: 200, frameHeightMm: 150, directionTargetToCamera: [0, -1, 0] }, productUpright: true, declaredGround: null,
    partsMoving: parts.slice(0, 30).map(p => p.occurrence), states: { start: state, finish: { ...state, occludedUnits: [], cutByFrameEdge: 0, parts: parts.map(p => ({ ...p, inFrameFraction: 1 })) } },
    framedSubjects: { members: [], groups: [], states: { start: noSubjects, finish: noSubjects } } };
}

test('the frame verdict names the problems of a join in kilobytes, without its parts', () => {
  const reviews = [review('js_fit', 'small'), review('js_fit', 'large'), review('js_fit_s02', 'small')];
  const full = JSON.stringify(reviews), verdict = JSON.stringify({ verdict: frameVerdict(reviews), reviews: reviews.map(compactReview) });
  assert.ok(Buffer.byteLength(full) > 512 * 1024, `the reviews are large (${Buffer.byteLength(full)} bytes)`);
  assert.ok(Buffer.byteLength(verdict) < 12 * 1024, `verdict ${Buffer.byteLength(verdict)} bytes`);
  assert.ok(!/screenBox|"members"|occ\|p1\d/.test(verdict), 'nothing per part');
  const v = frameVerdict(reviews);
  assert.equal(v['verdict'], 'fail');
  assert.deepEqual(v['problemCounts'], { 'focus-cut-by-frame-edge': 3, 'mover-occluded': 3, 'parts-cut-by-frame-edge': 3 });
  assert.equal((v['steps'] as Json[]).length, 3);
  assert.ok((v['examples'] as Json[]).every(e => e['kind'] !== 'parts-cut-by-frame-edge'), 'examples show what fails first');
  assert.deepEqual((v['examples'] as Json[]).find(e => e['kind'] === 'mover-occluded')?.['hiddenBy'], [{ part: 'chain', share: 0.96 }], 'an occluded unit names what hides it and how much');
  // A unit hidden in part, or cut by the frame edge, fails nothing, and the data still says what hides it and how much.
  const obstructed = [{ unit: 'unit 0', hidden: 0.96, hiddenBy: [{ part: 'chain', share: 0.96 }] }, { unit: 'unit 1', hidden: 0.4, hiddenBy: [{ part: 'cover', share: 0.4 }], inFrame: 0.7 }];
  assert.deepEqual((v['steps'] as Json[])[0]?.['obstructed'], ['start', 'finish'].flatMap(boundary => obstructed.map(fact => ({ boundary, ...fact }))));
  // Each moving unit's share of the frame and angles, where measured, whether or not it fails.
  const movers = [{ unit: 'unit 0', share: { start: 0.02, finish: 0.02 }, alongDeg: 12.5 }, { unit: 'unit 1', share: { start: 0.02, finish: 0.02 }, facing: { part: 'plate', start: 4, finish: 4 }, alongDeg: 12.5 }];
  assert.deepEqual((v['steps'] as Json[])[0]?.['movers'], movers);
  const compact = compactReview(review('js_fit', 'small')), start = compact['start'] as Json;
  assert.equal(start['onScreen'], 900);
  assert.deepEqual(start['occludedUnits'], ['unit 0']);
  assert.deepEqual(start['obstructed'], obstructed);
  assert.deepEqual(compact['movers'], movers);
  assert.equal(compact['partsMoving'], 30);
});

test('a clear frame passes, and context parts cut by the frame edge are counted, never failed', () => {
  const clear = review('js_fit', 'small'), states = clear['states'] as Record<string, Json>;
  for (const state of [states['start'], states['finish']] as Json[]) {
    state['parts'] = (state['parts'] as Json[]).map(p => ({ ...p, inFrameFraction: p['focus'] ? 1 : p['inFrameFraction'] }));
    state['occludedUnits'] = [];
  }
  const v = frameVerdict([clear]);
  assert.equal(v['verdict'], 'pass');
  assert.deepEqual(v['problemCounts'], { 'parts-cut-by-frame-edge': 1 });
});

test('a copy the step reveals fails the frame when it is hidden, occluded or off screen, though the movers are clear', () => {
  const clear = review('js_copies', 'small'), states = clear['states'] as Record<string, Json>;
  for (const state of [states['start'], states['finish']] as Json[]) {
    state['parts'] = (state['parts'] as Json[]).map(p => ({ ...p, inFrameFraction: 1 }));
    state['occludedUnits'] = [];
    state['cutByFrameEdge'] = 0;
  }
  assert.equal(frameVerdict([clear])['verdict'], 'pass');
  const copy = { occurrence: 'tmpdup|nuts', name: 'Nut copies', inFrameFraction: 1, focus: true };
  const hidden = { ...noSubjects, parts: [copy], onScreen: 1, focusPartsOnScreen: true, focusVisible: false, occludedUnits: [{ id: 'tmpdup|nuts', name: 'Nut copies', meshConfirmed: true }] };
  clear['framedSubjects'] = { members: ['tmpdup|nuts'], groups: [], states: { start: hidden, finish: hidden } };
  const v = frameVerdict([clear]);
  assert.equal(v['verdict'], 'fail');
  assert.deepEqual(v['problemCounts'], { 'subject-focus-hidden': 2, 'subject-occluded': 2 });
  const outside = { ...noSubjects, parts: [{ ...copy, inFrameFraction: 0 }], focusPartsOnScreen: false };
  clear['framedSubjects'] = { members: ['tmpdup|nuts'], groups: [], states: { start: noSubjects, finish: outside } };
  assert.deepEqual(frameVerdict([clear])['problemCounts'], { 'subject-off-screen': 1 });
  assert.equal(frameVerdict([clear])['verdict'], 'fail');
});

test('a look keeps only what the verdict reads of each review, and its verdict is the same', () => {
  const copy = { occurrence: 'tmpdup|nuts', name: 'Nut copies', inFrameFraction: 0, focus: true };
  const revealed = review('js_copies', 'large');
  revealed['framedSubjects'] = { members: ['tmpdup|nuts'], groups: [], states: { start: { ...noSubjects, parts: [copy, { ...copy, occurrence: 'tmpdup|bolts', name: 'Bolt copies', inFrameFraction: 0, focus: false }], focusPartsOnScreen: true, focusVisible: false }, finish: noSubjects } };
  const reviews = [review('js_fit', 'small'), review('js_fit_s02', 'large'), { ...review('js_fit', 'upright'), productUpright: false }, revealed];
  assert.deepEqual(frameVerdict(reviews.map(verdictInput)), frameVerdict(reviews));
  assert.ok(Buffer.byteLength(JSON.stringify(reviews.map(verdictInput))) * 50 < Buffer.byteLength(JSON.stringify(reviews)), 'the per-part records are dropped');
});

test('the partial file of a full output is created exclusively and never follows a symlink', () => {
  const store = path.join(ephemeral, 'protected-store');
  fs.mkdirSync(store, { recursive: true });
  const protectedFile = path.join(store, 'graph.json');
  fs.writeFileSync(protectedFile, 'the graph');
  const file = path.join(ephemeral, 'linked', 'out.json');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.symlinkSync(protectedFile, `${file}.${process.pid}.partial`);
  assert.throws(() => writeCappedJson(file, 1024, { a: 1 }), FullOutputError);
  assert.equal(fs.readFileSync(protectedFile, 'utf8'), 'the graph', 'the protected file is untouched');
  assert.ok(!fs.existsSync(file));
});

test('out-of-frame movers, non-upright views, and movers below a legibility floor fail the verdict', () => {
  const cleanReview = (): Json => {
    const base = review('js_clear', 'small'), states = base['states'] as Record<string, Json>;
    for (const state of [states['start'], states['finish']] as Json[]) {
      state['parts'] = (state['parts'] as Json[]).map(p => ({ ...p, inFrameFraction: 1 }));
      state['occludedUnits'] = [];
      state['occlusion'] = [{ id: 'u0', name: 'unit 0', occlusionTested: true, meshConfirmed: false, meshOcclusionFraction: 0, validRaySamples: 25, inFrameFraction: 1, screenAreaFraction: 0.05, frameShare: 0.02 }];
      state['cutByFrameEdge'] = 0;
    }
    return base;
  };
  assert.equal(frameVerdict([cleanReview()])['verdict'], 'pass');

  // Out-of-frame mover fails even when focus parts are on screen and unobstructed.
  const outMover = cleanReview();
  ((outMover['states'] as Record<string, Json>)['start'] as Json)['occlusion'] = [{ id: 'u0', name: 'unit 0', occlusionTested: true, meshConfirmed: false, meshOcclusionFraction: 0, validRaySamples: 25, inFrameFraction: 0.2 }];
  const outVerdict = frameVerdict([outMover]);
  assert.equal(outVerdict['verdict'], 'fail');
  assert.equal((outVerdict['problemCounts'] as Record<string, number>)['mover-out-of-frame'], 1);
  assert.deepEqual(frameVerdict([verdictInput(outMover)]), outVerdict);

  // Non-upright view fails the verdict.
  const flipped = { ...cleanReview(), productUpright: false };
  const flippedVerdict = frameVerdict([flipped]);
  assert.equal(flippedVerdict['verdict'], 'fail');
  assert.equal((flippedVerdict['problemCounts'] as Record<string, number>)['not-upright'], 1);
  assert.deepEqual(frameVerdict([verdictInput(flipped)]), flippedVerdict);

  // Mover below an explicit legibility floor fails the verdict.
  const tiny: Json = { ...cleanReview(), legibilityFloor: 0.01 };
  ((tiny['states'] as Record<string, Json>)['finish'] as Json)['occlusion'] = [{ id: 'u0', name: 'unit 0', occlusionTested: true, meshConfirmed: false, meshOcclusionFraction: 0, validRaySamples: 25, inFrameFraction: 1, screenAreaFraction: 0.002, frameShare: 0.002 }];
  const tinyVerdict = frameVerdict([tiny]);
  assert.equal(tinyVerdict['verdict'], 'fail');
  assert.equal((tinyVerdict['problemCounts'] as Record<string, number>)['mover-below-legibility-floor'], 1);
  assert.deepEqual(frameVerdict([verdictInput(tiny)]), tinyVerdict);
});
