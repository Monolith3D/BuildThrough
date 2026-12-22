import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, test } from 'node:test';
import { builderImport } from '../../server/frames/studio_checkout.ts';
import { numberValueOf as num } from '../../server/json_value.ts';
import { resolvePath } from '../../server/files.ts';
const { dumps, parse } = await builderImport<typeof import('../../server/storage_json.ts')>('server/storage_json.ts');
import { fixture } from './authoring_fixture.support.ts';
import { at, got, nonNull, present } from '../../server/checked.ts';
import * as camera from '../../server/frames/check_camera_frames.ts';
import * as reference from '../../core/reference-frame.ts';

type Json = Record<string, unknown>;
const rec = (value: unknown): Json => value as Json;
const recs = (value: unknown): Json[] => value as Json[];
const arr = (value: unknown): unknown[] => value as unknown[];
const str = (value: unknown): string => (value === null ? 'null' : value === undefined ? 'undefined' : String(value));
const seqOf = (doc: Json): Json => rec(doc.seq);
const stepsOf = (doc: Json): Json[] => recs(seqOf(doc).steps);
const stageOne = (doc: Json): Json => rec(rec(seqOf(doc).stageTimelines).one);
const manifestParts = (manifest: Json): Json[] => recs(rec(manifest.assembly).parts);

const BUILDER_ROOT = camera.BUILDER_REPO;
const REF_TAN_V = camera.REFERENCE_TAN_HALF_V;
const savedHooks = { ...camera.cameraHooks };
afterEach(() => { Object.assign(camera.cameraHooks, savedHooks); });

const n = (value: unknown): number => num(value);
const near = (actual: unknown, expected: number, places = 7, message?: string): void => {
  assert.ok(Math.abs(n(actual) - expected) < 0.5 * 10 ** -places, message ?? `${String(actual)} != ${expected} to ${places} places`);
};

function temporary(prefix: string): string {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  process.once('exit', () => fs.rmSync(directory, { recursive: true, force: true }));
  return directory;
}

function handCamera(distance = 200.0, tanVertical = REF_TAN_V, tanHorizontal = REF_TAN_V * 2.0, zoom = 1.0, orthographic = false): camera.CameraFrame {
  return new camera.CameraFrame({
    target: [0, 0, 0], position: [0.0, 0.0, distance], right: [1.0, 0.0, 0.0], up: [0.0, 1.0, 0.0], outward: [0.0, 0.0, 1.0],
    aspect: tanHorizontal / tanVertical, fovDegrees: camera.FOV_DEGREES, tanVertical, tanHorizontal, distance, zoom, margin: camera.FIT_MARGIN, orthographic,
  });
}

test('the reported rectangle is the reference frame', () => {
  const frame = handCamera().toJson();
  near(frame.frameHeightMm, 2 * 200.0 * REF_TAN_V, 6);
  near(frame.frameWidthMm, n(frame.frameHeightMm) * camera.REFERENCE_FRAME_ASPECT, 6);
  near(frame.viewportWidthMm, 2 * 200.0 * REF_TAN_V * 2.0, 6);
  near(frame.extraWidthMm, n(frame.viewportWidthMm) - n(frame.frameWidthMm), 6);
  assert.equal(n(frame.extraHeightMm), 0.0);
});

test('the frame does not move with the viewport', () => {
  const desktop = handCamera(500.0, REF_TAN_V, REF_TAN_V * camera.DEFAULT_ASPECT).toJson();
  near(desktop.frameHeightMm, 2 * 500.0 * REF_TAN_V, 6);
  near(desktop.frameHeightMm, 315.2988, 3);
  near(desktop.frameWidthMm, 315.2988 * camera.REFERENCE_FRAME_ASPECT, 3);
  const phoneTanV = Math.tan(camera.referenceFovDegrees(9 / 19.5) * 0.5 * Math.PI / 180);
  const phone = handCamera(500.0, phoneTanV, phoneTanV * (9 / 19.5)).toJson();
  near(phone.frameHeightMm, n(desktop.frameHeightMm), 6);
  near(phone.frameWidthMm, n(desktop.frameWidthMm), 6);
  assert.ok(n(phone.viewportWidthMm) + 1e-6 >= n(phone.frameWidthMm));
  assert.ok(n(phone.extraHeightMm) > 0.0);
  near(phone.extraWidthMm, 0.0, 6);
});

// A box straddling the right edge of the 4:3 frame, in the plane of the
// focus target, plus one well inside it.
const REF_HALF_W = 200.0 * camera.REFERENCE_TAN_HALF_H;
const straddler: [number, number, number][] = [[REF_HALF_W - 20, -10, 0], [REF_HALF_W + 20, -10, 0], [REF_HALF_W - 20, 10, 0], [REF_HALF_W + 20, 10, 0]];
const inside: [number, number, number][] = [[-30, -30, 0], [10, -30, 0], [-30, 15, 0], [10, 15, 0]];

test('findings are judged inside the 4:3 frame, the same on every screen shape', () => {
  const phoneTanV = Math.tan(camera.referenceFovDegrees(9 / 19.5) * 0.5 * Math.PI / 180);
  const screens = [
    handCamera(200.0, REF_TAN_V, REF_TAN_V * camera.DEFAULT_ASPECT),
    handCamera(200.0, REF_TAN_V, REF_TAN_V * camera.REFERENCE_FRAME_ASPECT),
    handCamera(200.0, phoneTanV, phoneTanV * (9 / 19.5)),
  ];
  for (const points of [straddler, inside]) {
    const [first, ...others] = screens.map(view => camera.projectedMetrics(camera.projectPoints(points, view)));
    for (const other of others) assert.deepEqual(other, first);
  }
});

test('a part a wide screen shows beyond the 4:3 frame still reads partly out of frame', () => {
  const desktop = handCamera(200.0, REF_TAN_V, REF_TAN_V * camera.DEFAULT_ASPECT);
  const metric = camera.projectedMetrics(camera.projectPoints(straddler, desktop));
  near(metric.inFrameFraction, 0.5, 6);
  near(metric.cornerInFrameFraction, 0.5, 6);
  const whole = camera.projectedMetrics(camera.projectPoints(inside, desktop));
  near(whole.inFrameFraction, 1.0, 6);
});

test('a frame ray passes back through the point it was projected from, in either projection', () => {
  const phoneTanV = Math.tan(camera.referenceFovDegrees(9 / 19.5) * 0.5 * Math.PI / 180);
  const view = handCamera(200.0, phoneTanV, phoneTanV * (9 / 19.5));
  const flat = handCamera(200.0, phoneTanV, phoneTanV * (9 / 19.5), 1.0, true);
  const point: [number, number, number] = [REF_HALF_W * 0.6, -25, -40];
  for (const frame of [view, flat]) {
    const [x, y, depth] = at(camera.projectPoints([point], frame), 0);
    const [origin, direction] = camera.rayForFrame(frame, x, y);
    const t = (point[2] - origin[2]) / direction[2];
    near(origin[0] + t * direction[0], point[0], 6);
    near(origin[1] + t * direction[1], point[1], 6);
    if (frame.orthographic) near(t, depth, 6, 'an orthographic depth is the distance along its ray');
  }
  // Orthographic: a point lands where the plane through the target draws it, whatever its depth, and the camera
  // sees its whole line of sight.
  const [x] = at(camera.projectPoints([point], flat), 0), [xTarget] = at(camera.projectPoints([[point[0], point[1], 0]], flat), 0);
  near(x, xTarget, 9);
  assert.ok(n(at(at(camera.projectPoints([[0, 0, 500]], flat), 0), 2)) > 0, 'a point behind the camera position is in front of the orthographic camera');
});

test('a saved zoom scales the frame inversely', () => {
  const wide = handCamera(200.0).toJson(), close = handCamera(100.0, REF_TAN_V, REF_TAN_V * 2.0, 2.0).toJson();
  near(n(close.frameHeightMm) * 2, n(wide.frameHeightMm), 6);
  near(n(close.frameWidthMm) * 2, n(wide.frameWidthMm), 6);
});

const floorStep = (focus: string[] = ['set|cart_subject']): Json => ({
  stepKey: 'k_s01', stageId: 'stage', stageStep: 1, configIds: [0], title: 'A step', camera: handCamera().toJson(), focusExtentMm: 40.0, focus,
});

test('the frame floor is off until a caller names one, and judges the short side', () => {
  assert.equal(camera.frameFinding(floorStep(), null, new Set()), null);
  const height = 2 * 200.0 * REF_TAN_V, width = height * camera.REFERENCE_FRAME_ASPECT;
  assert.equal(camera.frameFinding(floorStep(), height - 1.0, new Set()), null);
  const finding = nonNull(camera.frameFinding(floorStep(), width + 10.0, new Set()), 'frame finding');
  assert.equal(finding.kind, 'frame-too-tight');
  near(finding.smallestFrameMm, n(camera.round(height, 3)), 3);
  near(finding.frameWidthMm, n(camera.round(width, 3)), 3);
  near(finding.minFrameMm, n(camera.round(width + 10.0, 3)), 3);
  assert.equal(finding.focusExtentMm, 40.0);
  assert.equal(finding.stepKey, 'k_s01');
});

test('the allowlist exempts an occlusion-limited step and the floor only judges a focus', () => {
  const floor = 2 * 200.0 * REF_TAN_V * camera.REFERENCE_FRAME_ASPECT + 10.0;
  assert.equal(camera.frameFinding(floorStep(), floor, new Set(['k_s01'])), null);
  assert.notEqual(camera.frameFinding(floorStep(), floor, new Set(['other_s01'])), null);
  assert.notEqual(camera.frameFinding(floorStep(), floor, new Set()), null);
  assert.equal(camera.frameFinding(floorStep([]), floor, new Set()), null);
  const { focus: _focus, ...withoutFocus } = floorStep();
  assert.equal(camera.frameFinding(withoutFocus, floor, new Set()), null);
  assert.equal(camera.frameScope(floorStep()), 'named');
  assert.equal(camera.frameScope(floorStep([])), 'none');
});

test('a skipped step records the reason it was not judged', () => {
  const floor = 2 * 200.0 * REF_TAN_V * camera.REFERENCE_FRAME_ASPECT + 10.0;
  assert.equal(camera.frameFloorScope(floorStep(), null, new Set()), null);
  const judged = nonNull(camera.frameFloorScope(floorStep(), floor, new Set()), 'frame floor scope');
  assert.deepEqual([judged.focusScope, judged.applied], ['named', true]);
  assert.ok(!('skipped' in judged));
  const blanket = nonNull(camera.frameFloorScope(floorStep([]), floor, new Set()), 'frame floor scope');
  assert.deepEqual([blanket.focusScope, blanket.applied, blanket.skipped], ['none', false, 'unfocused']);
  assert.match(present(blanket.why, 'frame floor skip reason'), /everything visible/);
  const exempt = nonNull(camera.frameFloorScope(floorStep(), floor, new Set(['k_s01'])), 'frame floor scope');
  assert.deepEqual([exempt.focusScope, exempt.applied, exempt.skipped], ['named', false, 'allowlisted']);
});

test('the CLI parses the floor and a comma-separated allowlist', () => {
  let args = camera.parseArgs([]);
  assert.equal(args.min_frame_mm, null);
  assert.deepEqual(args.allow_tight, []);
  args = camera.parseArgs(['--min-frame-mm', '250', '--allow-tight', 'a_s01,b_s02', '--allow-tight', 'c_s03']);
  assert.equal(args.min_frame_mm, 250.0);
  assert.deepEqual((args.allow_tight as string[]).flatMap(item => item.split(',').map(key => key.trim())), ['a_s01', 'b_s02', 'c_s03']);
});

/** Three 10 mm blocks, `thickness` mm along their own Z (a plate below 10). */
function cubeGlb(thickness = 10): Buffer {
  const vertices = ([[-5, -5, 5], [5, -5, 5], [5, 5, 5], [-5, 5, 5], [-5, -5, -5], [5, -5, -5], [5, 5, -5], [-5, 5, -5]] as const).map(([x, y, z]) => [x, y, z * thickness / 10]);
  const indices = [0, 1, 2, 0, 2, 3, 5, 4, 7, 5, 7, 6, 4, 0, 3, 4, 3, 7, 1, 5, 6, 1, 6, 2, 3, 2, 6, 3, 6, 7, 4, 5, 1, 4, 1, 0];
  const positions = Buffer.alloc(24 * 4);
  vertices.flat().forEach((value, index) => positions.writeFloatLE(value, index * 4));
  const indexBytes = Buffer.alloc(36 * 2);
  indices.forEach((value, index) => indexBytes.writeUInt16LE(value, index * 2));
  const binary = Buffer.concat([positions, indexBytes]);
  const doc = {
    asset: { version: '2.0' }, scene: 0, scenes: [{ nodes: [0, 1, 2] }],
    nodes: ['carrier', 'late', 'loose'].map((name, mesh) => ({ mesh, name })),
    meshes: [0, 1, 2].map(() => ({ primitives: [{ attributes: { POSITION: 0 }, indices: 1 }] })),
    buffers: [{ byteLength: binary.length }],
    bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: positions.length }, { buffer: 0, byteOffset: positions.length, byteLength: 72 }],
    accessors: [
      { bufferView: 0, componentType: 5126, count: 8, type: 'VEC3', min: [-5, -5, -thickness / 2], max: [5, 5, thickness / 2] },
      { bufferView: 1, componentType: 5123, count: 36, type: 'SCALAR' },
    ],
  };
  let json = Buffer.from(JSON.stringify(doc));
  json = Buffer.concat([json, Buffer.alloc((4 - (json.length % 4)) % 4, 0x20)]);
  const header = Buffer.alloc(12);
  header.writeUInt32LE(0x46546c67, 0); header.writeUInt32LE(2, 4); header.writeUInt32LE(28 + json.length + binary.length, 8);
  const chunk = (length: number, type: number): Buffer => { const out = Buffer.alloc(8); out.writeUInt32LE(length, 0); out.writeUInt32LE(type, 4); return out; };
  return Buffer.concat([header, chunk(json.length, 0x4e4f534a), json, chunk(binary.length, 0x004e4942), binary]);
}

interface Configured { root: string; doc: Json; matrix: Json; manifest: Json }

function configured(): Configured {
  const root = temporary('camera-config-test-');
  const [doc, matrix, manifest] = fixture();
  for (const part of manifestParts(manifest)) {
    const [x, y, z] = part.occId === 'late' ? [-2, -2, 2.82842712474619] : [0, 0, 0];
    part.m = [1, 0, 0, x, 0, 1, 0, y, 0, 0, 1, z, 0, 0, 0, 1];
  }
  (rec(stageOne(doc).initial).visible as string[]).push('occ|late');
  recs(matrix.axes).push({ id: 'unrelated', values: [{ code: 'X' }, { code: 'Y' }] });
  return { root, doc, matrix, manifest };
}

function analyzerOf(state: Configured, config: Record<string, string> | null = null, extra: camera.AnalyzerOptions = {}, glb: Buffer = cubeGlb()): camera.CameraAnalyzer {
  for (const [name, document] of [['seq', state.doc], ['matrix', state.matrix], ['manifest', state.manifest]] as const) {
    fs.writeFileSync(path.join(state.root, name + '.json'), JSON.stringify(document), 'utf8');
  }
  fs.writeFileSync(path.join(state.root, 'shared.glb'), glb);
  return new camera.CameraAnalyzer(path.join(state.root, 'seq.json'), path.join(state.root, 'manifest.json'), path.join(state.root, 'shared.glb'), null,
    path.join(state.root, 'matrix.json'), { smartObjectsPath: path.join(state.root, 'absent.json'), config, verifyNativeFit: true, ...extra });
}

const configOf = (analyzer: camera.CameraAnalyzer, row: Json): Json => at(analyzer.data.configs as Json[], n((row.configIds as unknown[])[0]));

const { gizmoView } = await builderImport<typeof import('../../core/gizmo-views.ts')>('core/gizmo-views.ts');
/** describeCase of the fixture's first step seen from a gizmo view, at a zoom, on a declared ground, with other blocks. */
function described(view: string, options: { ground?: string; zoom?: number; glb?: Buffer } = {}): camera.DescribedCase {
  const state = configured();
  at(stepsOf(state.doc), 0).views = { 0: { r: gizmoView(view), f: 0, z: options.zoom ?? 1, ...(options.ground ? { ground: { face: options.ground } } : {}) } };
  const analyzer = analyzerOf(state, { kind: 'A', unrelated: 'X' }, {}, options.glb);
  analyzer.prepare([['one', 0]]);
  return analyzer.describeCase(0);
}

test('describeCase reports the configured cube camera in CAD root and detects tip-down', () => {
  const capture = (view: string, ground?: string): camera.DescribedCase => described(view, ground ? { ground } : {});
  const upright = capture('FRONT+RIGHT+TOP'), down = capture('BOTTOM tip-down');
  assert.equal(upright.productUpright, true);
  assert.equal(down.productUpright, false);
  assert.notDeepEqual(upright.upDirection, down.upDirection);
  assert.notDeepEqual(upright.camera.directionTargetToCamera, down.camera.directionTargetToCamera);

  for (const row of [upright, down]) {
    const dir = arr(row.camera.directionTargetToCamera);
    near(row.upDirection.reduce((sum: number, v, i) => sum + n(v) * n(dir[i]), 0), 0, 5);
  }

  assert.equal(capture('FRONT+RIGHT+TOP', 'BOTTOM').productUpright, true);
  assert.equal(capture('FRONT+RIGHT+TOP', 'TOP').productUpright, false);
  assert.equal(capture('BOTTOM tip-down', 'TOP').productUpright, true);
  // Each moving unit's row carries how much of it the frame holds beside its occlusion, as its group measured it.
  for (const name of ['start', 'finish'] as const) {
    const units = upright.states[name].occlusion;
    assert.ok(units.length > 0);
    for (const unit of units) assert.ok(n(unit.inFrameFraction) > 0 && n(unit.inFrameFraction) <= 1, `${name} ${str(unit.name)} in frame ${str(unit.inFrameFraction)}`);
  }
});

test('the frame data states each moving unit\'s share of the frame, how a flat one faces the view and the view\'s angle to its travel', async () => {
  const { compactReview, frameVerdict, verdictInput } = await import('../../server/joins/frame_verdict.ts');
  // The carrier is a 10 x 10 x 1 mm plate that arrives along its own normal (CAD Z).
  type Ends = Record<'start' | 'finish', number>;
  interface Facts { unit: string; share: Ends; facing: Ends & { part: string }; alongDeg: number }
  const movers = (view: string, zoom = 1): Facts => {
    const review = described(view, { zoom, glb: cubeGlb(1) }), step = at(frameVerdict([verdictInput(review)]).steps as { verdict: string; movers: Facts[] }[], 0);
    assert.equal(step.verdict, 'pass', 'facts fail nothing');
    assert.deepEqual(compactReview(review)['movers'], step.movers, 'the frame op\'s reviews state the same facts');
    return at(step.movers, 0);
  };
  // From above it faces the view whole and comes straight at it. From the front it is edge-on and crosses the view.
  const top = movers('TOP'), front = movers('FRONT'), corner = movers('FRONT+RIGHT+TOP'), wide = movers('FRONT+RIGHT+TOP', 0.5);
  assert.equal(top.unit, 'carrier');
  assert.equal(top.facing.part, 'carrier');
  for (const boundary of ['start', 'finish'] as const) {
    assert.ok(top.facing[boundary] > 85 && front.facing[boundary] < 5, `${boundary}: face-on ${top.facing[boundary]}, edge-on ${front.facing[boundary]}`);
    near(corner.facing[boundary], Math.asin(1 / Math.sqrt(3)) * 180 / Math.PI, 0, `corner ${boundary} ${corner.facing[boundary]}`);
    // Half the zoom shows the plate at half the size: a quarter of the frame it filled.
    near(wide.share[boundary] / corner.share[boundary], 0.25, 1, `${boundary} share ${wide.share[boundary]} against ${corner.share[boundary]}`);
  }
  assert.ok(top.alongDeg < 5 && front.alongDeg > 85, `along ${top.alongDeg}, across ${front.alongDeg}`);
  near(corner.alongDeg, Math.acos(1 / Math.sqrt(3)) * 180 / Math.PI, 0);
  // Coming at the camera, it fills more of the frame where it starts, nearer the eye, than where it ends.
  assert.ok(top.share.start > top.share.finish && top.share.finish > 0, `share ${top.share.start} then ${top.share.finish}`);
});

test('a shared fit matches the native fit and unrelated configurations reuse cases', () => {
  const state = configured();
  const analyzer = analyzerOf(state);
  analyzer.prepare([['one', 0]]);
  const data = analyzer.data, stats = rec(data.statistics), cases = recs(data.cases);
  assert.equal(arr(data.configs).length, 4);
  assert.equal(stats.verifiedFits, 4);
  assert.ok(n(stats.maxFitError) < 1e-9);
  assert.equal(stats.uniqueFits, 1);
  assert.equal(cases.length, 2);
  assert.deepEqual(cases.map(item => arr(item.configIds).length).sort(), [2, 2]);
  const rows = cases.map((_item, index) => analyzer.analyzeCase(index));
  const byKind = new Map(rows.map(row => [str(configOf(analyzer, row).kind), row]));
  const rowA = got(byKind, 'A'), rowB = got(byKind, 'B');
  assert.ok(!recs(rec(rowB.parts).finish).some(part => part.occurrence === 'occ|late'));
  assert.ok(recs(rec(rowA.parts).finish).some(part => part.occurrence === 'occ|late'));
  assert.ok(n(rec(rec(rec(at(recs(rowA.moverGroups), 0).states).finish).occlusion).meshOcclusionFraction) > 0);
  assert.equal(rec(rec(rec(at(recs(rowB.moverGroups), 0).states).finish).occlusion).meshConfirmed, false);
});

test('filtering before the fit changes the center for a blanket focus', () => {
  const state = configured();
  at(stepsOf(state.doc), 0).focus = [];
  const analyzer = analyzerOf(state);
  analyzer.prepare([['one', 0]]);
  const frameList = recs(analyzer.data.frames);
  const frames = new Map(recs(analyzer.data.cases).map(item => [str(configOf(analyzer, item).kind), at(frameList, n(item.frame))]));
  assert.notDeepEqual(got(frames, 'A').target, got(frames, 'B').target);
  assert.ok(n(rec(analyzer.data.statistics).maxFitError) < 1e-9);
});

test('the zoom is native and the input data is unchanged', () => {
  const state = configured();
  const first = analyzerOf(state, { kind: 'A' });
  first.prepare([['one', 0]]);
  const before = at(recs(first.data.frames), 0);
  rec(rec(at(stepsOf(state.doc), 0).views)[0]).z = 2;
  const second = analyzerOf(state, { kind: 'A' });
  const snapshot = fs.readFileSync(path.join(state.root, 'seq.json'));
  second.prepare([['one', 0]]);
  const after = at(recs(second.data.frames), 0);
  assert.deepEqual(parse(dumps(before.target)), parse(dumps(after.target)));
  const distance = (frame: Json): number => {
    const pos = arr(frame.position), tgt = arr(frame.target);
    return Math.hypot(...[0, 1, 2].map(i => n(pos[i]) - n(tgt[i])));
  };
  near(distance(before) / 2, distance(after));
  assert.deepEqual(fs.readFileSync(path.join(state.root, 'seq.json')), snapshot);
});

test('an invalid configuration and missing geometry are errors', () => {
  const state = configured();
  assert.throws(() => analyzerOf(state, { kind: 'typo' }).prepare([['one', 0]]), error => error instanceof Error && error.constructor.name === 'InputError');
  at(manifestParts(state.manifest), 0).comp = 'missing-geometry';
  assert.throws(() => analyzerOf(state).prepare([['one', 0]]), error => error instanceof Error && error.constructor.name === 'OperationError');
});

test('missing context geometry cannot silently clear occlusion', () => {
  const state = configured();
  at(manifestParts(state.manifest), 1).comp = 'missing-context';
  assert.throws(() => analyzerOf(state, { kind: 'A' }).prepare([['one', 0]]), /visible geometry is missing/);
});

test('the inventory keeps an excluded occurrence and the report filters it', () => {
  const state = configured();
  const analyzer = analyzerOf(state, { kind: 'B' });
  const report = camera.analyze(analyzer, [['one', 0]]);
  assert.ok(recs(analyzer.data.inventory).some(row => row.key === 'occ|late'));
  assert.equal(report.summary.configurationStepCount, 2);
  assert.equal(report.summary.configuredCases, 1);
  assert.equal(report.format, 'monolith-studio-camera-frame-v2');
});

test('frame millimetres and the focus extent come from the native fit', () => {
  const state = configured();
  const report = camera.analyze(analyzerOf(state, { kind: 'A' }), [['one', 0]]);
  const step = firstStep(report), cam = rec(step.camera);
  near(cam.frameHeightMm, 2 * n(cam.distance) * camera.REFERENCE_TAN_HALF_V, 6);
  near(cam.frameWidthMm, n(cam.frameHeightMm) * camera.REFERENCE_FRAME_ASPECT, 6);
  near(cam.viewportHeightMm, 2 * n(cam.distance) * Math.tan(n(cam.fovDegrees) * 0.5 * Math.PI / 180), 6);
  near(cam.viewportWidthMm, n(cam.viewportHeightMm) * n(cam.aspect), 6);

  assert.equal(n(step.focusExtentMm), 15.0);
  assert.equal(step.focusStates, 2);
  assert.deepEqual(Object.values(rec(step.focusBoxMm)).map(n).sort((a, b) => a - b), [10.0, 10.0, 15.0]);
  assert.ok(!('minFrameMm' in report.thresholds));
  assert.deepEqual(report.findings.filter(item => item.kind === 'frame-too-tight'), []);
});

test('the frame floor flags the step and the allowlist clears it', () => {
  const state = configured();
  const analyzer = analyzerOf(state, { kind: 'A' });
  const base = camera.analyze(analyzer, [['one', 0]]);
  const step = firstStep(base), stepKey = str(step.stepKey), floor = n(rec(step.camera).frameHeightMm) * 2;
  const flagged = camera.analyze(analyzer, [['one', 0]], { minFrameMm: floor });
  const found = flagged.findings.filter(item => item.kind === 'frame-too-tight');
  assert.equal(found.length, 1);
  assert.equal(at(found, 0).stepKey, stepKey);
  assert.equal(n(at(found, 0).smallestFrameMm), n(camera.round(n(rec(step.camera).frameHeightMm), 3)));
  assert.equal(n(flagged.thresholds.minFrameMm), floor);
  assert.equal(flagged.summary.findingCounts['frame-too-tight'], 1);
  const cleared = camera.analyze(analyzer, [['one', 0]], { minFrameMm: floor, allowTight: [stepKey] });
  assert.deepEqual(cleared.findings.filter(item => item.kind === 'frame-too-tight'), []);
  assert.deepEqual(cleared.thresholds.allowTight, [stepKey]);
  assert.equal(rec(firstStep(flagged).frameFloor).applied, true);
  assert.equal(firstStep(flagged).focusScope, 'named');
  assert.deepEqual(flagged.summary.frameFloorSkipped, {});
  assert.equal(rec(firstStep(cleared).frameFloor).skipped, 'allowlisted');
  assert.deepEqual(cleared.summary.frameFloorSkipped, { allowlisted: 1 });
  assert.equal(dumps(camera.analyze(analyzer, [['one', 0]]).findings), dumps(base.findings));
  assert.ok(!('frameFloor' in firstStep(camera.analyze(analyzer, [['one', 0]]))));
});

test('the frame floor skips an unfocused step and records the reason', () => {
  const state = configured();
  at(stepsOf(state.doc), 0).focus = [];
  const analyzer = analyzerOf(state, { kind: 'A' });
  const base = camera.analyze(analyzer, [['one', 0]]);
  const step = firstStep(base);
  assert.equal(step.focusScope, 'none');
  const run = camera.analyze(analyzer, [['one', 0]], { minFrameMm: n(rec(step.camera).frameWidthMm) * 2 });
  assert.deepEqual(run.findings.filter(item => item.kind === 'frame-too-tight'), []);
  const row = firstStep(run), rowFloor = rec(row.frameFloor);
  assert.deepEqual([rowFloor.applied, rowFloor.skipped], [false, 'unfocused']);
  assert.equal(rowFloor.focusScope, 'none');
  assert.deepEqual(run.summary.frameFloorSkipped, { unfocused: 1 });
  assert.match(camera.humanSummary(run), /skipped 1 unfocused/);
});

const focusCuts = (report: Json): Json[] => (report.findings as Json[]).filter(item => item.kind === 'focus-cut-off');
const firstStep = (report: Json): Json => at(at(report.stages as Json[], 0).steps as Json[], 0);

test('a fully framed focus part is not cut off', () => {
  const state = configured();
  const analyzer = analyzerOf(state, { kind: 'A' });
  analyzer.prepare([['one', 0]]);
  const geometries = analyzer.data.geometries as Record<string, unknown>[], indices = geometries.map(g => g.indices);
  for (const g of geometries) Object.defineProperty(g, 'indices', { configurable: true, get() { throw new Error('box projection must not expand triangle indices'); } });
  assert.ok(Object.values(analyzer.focusMetrics(0)).every(row => n(row.screenAreaFraction) > 0));
  const parts = analyzer.focusParts(0);
  geometries.forEach((g, i) => Object.defineProperty(g, 'indices', { configurable: true, writable: true, value: indices[i] }));
  const report = camera.analyze(analyzer, [['one', 0]]);
  assert.deepEqual(focusCuts(report), []);
  assert.ok(parts.start.length > 0 && parts.finish.length > 0);
  for (const part of [...parts.start, ...parts.finish]) {
    assert.equal(part.measuredOn, 'mesh vertices');
    assert.ok(n(part.inFrameFraction) >= camera.FOCUS_CUT_FRACTION, `${part.name} reads ${n(part.inFrameFraction)}`);
  }
  const thresholds = report.thresholds as Json;
  near(thresholds.focusCutInFrameFraction, camera.FOCUS_CUT_FRACTION);
});

test('a focus part the zoom pushes past the frame edge is cut off at both poses', () => {
  const state = configured();
  const first = at((state.doc.seq as Json).steps as Json[], 0);
  present((first.views as Record<number, Json | undefined>)[0], 'saved view').z = 4;
  const analyzer = analyzerOf(state, { kind: 'A' });
  const report = camera.analyze(analyzer, [['one', 0]]);
  const found = focusCuts(report);
  const step = firstStep(report);
  assert.ok(found.length > 0);
  assert.deepEqual([...new Set(found.map(item => String(item.boundary)))].sort(), ['finish', 'start']);
  for (const item of found) {
    assert.deepEqual([item.stageId, item.stageStep, item.stepKey, item.title, item.scope], [step.stageId, step.stageStep, step.stepKey, step.title, 'focus part']);
    assert.deepEqual(item.configIds, step.configIds);
    assert.ok(n(item.inFrameFraction) < camera.FOCUS_CUT_FRACTION);
    assert.ok((item.cutEdges as string[]).length > 0);
    assert.equal(typeof item.partName, 'string');
    assert.ok((step.findings as Json[]).includes(item));
  }
  const summary = report.summary as Json;
  assert.equal((summary.findingCounts as Record<string, number>)['focus-cut-off'], found.length);
  assert.match(camera.humanSummary(report), /focus-cut-off 1:s1 (start|finish) \S+ inFrameFraction=0\.\d+/);
});

test('an unfocused step has no focus part to cut off', () => {
  const state = configured();
  const first = at((state.doc.seq as Json).steps as Json[], 0);
  first.focus = [];
  present((first.views as Record<number, Json | undefined>)[0], 'saved view').z = 4;
  const report = camera.analyze(analyzerOf(state, { kind: 'A' }), [['one', 0]]);
  assert.equal(firstStep(report).focusScope, 'none');
  assert.deepEqual(focusCuts(report), []);
});

test('the cut is judged on the mesh, not the box an L-shaped part projects', () => {
  const step = { stepKey: 'corner', stageId: 'stage', stageStep: 1, configIds: [0], title: 'Fit the corner', camera: { zoom: 1.25 }, focus: ['occ|corner'] };
  const corner: camera.FocusPart = { occurrence: 'occ|corner', name: 'corner', inFrameFraction: 1.0, boxInFrameFraction: 0.95, screenBox: [0.1, 0.2, 0.9, 0.6], measuredOn: 'mesh vertices' };
  assert.deepEqual(camera.focusCutFindings(step, { start: [corner], finish: [corner] }), []);
  const rail: camera.FocusPart = { ...corner, occurrence: 'occ|rail', name: 'rail', inFrameFraction: 0.961, screenBox: [0.17, 0.24, 1.03, 0.95] };
  const found = camera.focusCutFindings(step, { start: [rail], finish: [] });
  assert.equal(found.length, 1);
  const only = at(found, 0);
  assert.deepEqual([only.boundary, only.partName, only.cutEdges, only.level, only.zoom], ['start', 'rail', ['right'], 'partly', 1.25]);
});

test('a box collapsed to a line inside the frame reads fully in frame', () => {
  assert.equal(camera.inFrameShare([0.2, 0.5, 0.8, 0.5]), 1.0);
  assert.equal(camera.inFrameShare([0.2, 1.5, 0.8, 1.5]), 0.0);
  near(camera.inFrameShare([0.5, 0.0, 1.5, 1.0]), 0.5);
});

test('a stationary inspection is compared with its mirror on the focus parts it shows', () => {
  // Align and lock a pulley: nothing moves, so the movers carry no centre.
  const still = { members: [], states: { start: camera.aggregateMetrics([]), finish: camera.aggregateMetrics([]) } };
  const shown = (x: number) => ({ center: [x, 0.45], screenAreaFraction: 0.2, inFrameFraction: 1.0 });
  const side = (x: number) => ({ movers: still, focus: { start: shown(x), finish: shown(x) } });
  const mirrored = camera.mirrorPairDivergence(side(0.4), side(0.6), 'start');
  assert.equal(mirrored.compared, 'focus parts');
  assert.ok(n(mirrored.maxResidual) <= camera.MIRROR_DIVERGENCE_TOLERANCE, `a mirrored view reads ${n(mirrored.maxResidual)}`);
  const other = camera.mirrorPairDivergence(side(0.4), side(0.4 + 0.1), 'finish');
  assert.ok(n(other.maxResidual) > camera.MIRROR_DIVERGENCE_TOLERANCE, 'a view that is not the mirror still diverges');
  const moving = { members: ['occ|pulley'], states: { start: shown(0.6), finish: shown(0.6) } };
  const against = camera.mirrorPairDivergence(side(0.4), { movers: moving, focus: { start: shown(0.6), finish: shown(0.6) } }, 'start');
  assert.equal(against.compared, 'movers');
  assert.equal(n(against.maxResidual), 1.0, 'a step that moves something is not the mirror of one that moves nothing');
});

test('unadmitted builds are counted without inventing a shot', () => {
  const state = configured();
  const rows = recs(state.matrix.rows);
  at(rows, 0).cells = { kind: { B: 'out' } };
  at(rows, 0).occurrences = ['carrier'];
  rows.push({ id: 'neutral', section: 'neutral', occurrences: ['loose'], cells: {} });
  const analyzer = analyzerOf(state);
  analyzer.prepare([['one', 0]]);
  const cov = at(recs(analyzer.data.coverage), 0);
  assert.equal(cov.admitted, 2);
  assert.equal(cov.unadmitted, 2);
});

test('each configuration numbers a step as its Builder does, past a step it folds', () => {
  const state = configured();
  // s2 moves the late part, which only kind A has: kind B folds s2, so its s3 is its step 2.
  const stage = present(((state.doc.seq as Json).stageTimelines as Record<string, Json | undefined>)['one'], 'stage one');
  at(stage.segments as Json[], 1).tracks = [{ id: 'seat', target: 'occ|late', set: 'cart', channel: 'translation', startMs: 0, durationMs: 500, from: [0, 0, 1], to: [0, 0, 0] }];
  at((state.doc.seq as Json).steps as Json[], 1).focus = ['occ|late'];
  // s3 lifts the carrier, which every build has, and frames it.
  const lift = at(stage.segments as Json[], 2);
  lift.tracks = [{ id: 'lift', target: 'occ|carrier', set: 'cart', channel: 'translation', startMs: 0, durationMs: 500, from: [0, 0, 0], to: [0, 0, 1] }];
  ((lift.bridgeBefore as Json).visibility as Json).hide = [];
  at((state.doc.seq as Json).steps as Json[], 2).focus = ['occ|carrier'];
  const analyzer = analyzerOf(state, { unrelated: 'X' });
  analyzer.prepare([['one', 0], ['one', 1], ['one', 2]]);
  const numbered = (analyzer.data.cases as Json[]).flatMap(item => (item.configIds as number[]).map((id): [string, string, number] => [String(at(analyzer.data.configs as Json[], id).kind), String(item.stepKey), n(item.stageStep)]))
    .sort((a, b) => String(a).localeCompare(String(b)));
  assert.deepEqual(numbered, [['A', 's1', 1], ['A', 's2', 2], ['A', 's3', 3], ['B', 's1', 1], ['B', 's3', 2]]);
  // The findings carry that number.
  (analyzer.data.cases as Json[]).forEach((item, id) => assert.equal(analyzer.analyzeCase(id, false).stageStep, item.stageStep));
});

test('a configured carry is prepared before the native focus', () => {
  const state = configured();
  const builds = rec(rec(JSON.parse(fs.readFileSync(path.join(BUILDER_ROOT, 'tests', 'fixtures', 'cart-carry.json'), 'utf8'))).builds);
  state.doc = rec(builds.sequence); state.matrix = rec(builds.matrix); state.manifest = rec(builds.manifest);
  for (const assembly of Object.values(state.manifest).map(rec)) {
    recs(assembly.parts).forEach((part, index) => Object.assign(part, { comp: 'carrier', name: part.occId, path: (part.rel as string[]).join('+'), m: [1, 0, 0, index * 20, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1] }));
  }
  at(stepsOf(state.doc), 2).focus = ['set|c_side'];
  const analyzer = analyzerOf(state, { type: 'FL' });
  analyzer.prepare([['side', 0]]);
  const item = present(recs(analyzer.data.cases).find(row => row.stepKey === 's3'), 'case s3');
  const fit = at(recs(analyzer.data.frames), n(item.frame)).fitStates as number[];
  const statesList = recs(analyzer.data.states);
  assert.deepEqual(new Set(fit.map(sid => at(statesList, sid).occurrence)), new Set(['occ|b1', 'occ|b5']));
  assert.ok(n(rec(analyzer.data.statistics).maxFitError) < 1e-9);
});

test('a baked fixture does not request generated sections', () => {
  const analyzer = analyzerOf(configured());
  analyzer.prepare([['one', 0]]);
  assert.equal(analyzer.data.generatedMembers, null);
  assert.deepEqual(analyzer.data.dataSources, []);
  assert.equal(analyzer.provenance.project, null);
});

function recordExtraSource(state: Configured, mutateDuringRun = false): string {
  const source = path.join(state.root, 'section.profile.json');
  fs.writeFileSync(source, '{"version":1}', 'utf8');
  const expected = crypto.createHash('sha256').update(fs.readFileSync(source)).digest('hex');
  camera.cameraHooks.runBackend = (command, options) => {
    const result = savedHooks.runBackend(command, options);
    const output = (JSON.parse(options.input) as Json).output as string;
    if (fs.existsSync(output)) {
      const data = JSON.parse(fs.readFileSync(output, 'utf8')) as Json;
      const sources = Array.isArray(data.dataSources) ? recs(data.dataSources) : (data.dataSources = [] as Json[]);
      sources.push({ path: resolvePath(source), sha256: expected });
      fs.writeFileSync(output, JSON.stringify(data), 'utf8');
      if (mutateDuringRun) fs.writeFileSync(source, '{"version":2}', 'utf8');
    }
    return result;
  };
  return resolvePath(source);
}

test('a profile changed during capture cannot get a valid receipt', () => {
  const state = configured();
  const analyzer = analyzerOf(state);
  recordExtraSource(state, true);
  assert.throws(() => analyzer.prepare([['one', 0]]), /Source changed during camera review/);
  assert.equal(analyzer.dataset, null);
});

test('reusing a prepared scene checks the profile provenance', () => {
  const state = configured();
  const analyzer = analyzerOf(state);
  const source = recordExtraSource(state);
  analyzer.prepare([['one', 0]]);
  assert.ok(source in analyzer.provenance.sources);
  fs.writeFileSync(source, '{"version":2}', 'utf8');
  assert.throws(() => analyzer.prepare([['one', 0]]), /Source changed after camera preparation/);
});

test('W:H and a bare ratio both parse, and the default is the desktop viewport', () => {
  near(camera.parseAspect('16:9'), 16 / 9);
  near(camera.parseAspect('9:19.5'), 9 / 19.5);
  near(camera.parseAspect(' 1600:900 '), 16 / 9);
  near(camera.parseAspect('1.5'), 1.5);
  assert.equal(camera.parseArgs([]).aspect, camera.DEFAULT_ASPECT_LABEL);
  near(camera.parseAspect(camera.parseArgs([]).aspect), camera.DEFAULT_ASPECT);
  assert.equal(camera.parseArgs(['--aspect', '9:19.5']).aspect, '9:19.5');
});

test('the reference frame is 4:3 at 35 degrees and the FOV only widens below 4:3', () => {
  near(camera.REFERENCE_FRAME_ASPECT, 4 / 3);
  near(camera.FOV_DEGREES, 35.0);
  near(camera.REFERENCE_TAN_HALF_H, camera.REFERENCE_TAN_HALF_V * camera.REFERENCE_FRAME_ASPECT);
  for (const wide of [4 / 3, 1.6, 16 / 9, 2.4, 8.0]) near(camera.referenceFovDegrees(wide), camera.FOV_DEGREES, 9);
  for (const narrow of [1.0, 0.75, 390 / 844, 9 / 19.5, 0.3]) {
    near(camera.referenceFovDegrees(narrow), 2 * Math.atan(camera.REFERENCE_TAN_HALF_V * (4 / 3) / narrow) * 180 / Math.PI, 9);
  }
  near(camera.referenceFovDegrees(9 / 19.5), 84.658472, 5);
});

test('the frame review measures against the Builder reference frame in core/reference-frame.ts', () => {
  assert.equal(camera.REFERENCE_FRAME_ASPECT, reference.REFERENCE_FRAME_ASPECT);
  assert.equal(camera.FOV_DEGREES, reference.REFERENCE_FOV_DEGREES);
  near(camera.REFERENCE_TAN_HALF_V, reference.REFERENCE_TAN_HALF_V, 12);
  near(camera.REFERENCE_TAN_HALF_H, reference.REFERENCE_TAN_HALF_H, 12);
  for (const aspect of [0.3, 9 / 19.5, 390 / 844, 0.75, 1.0, 4 / 3, 1.6, 16 / 9, 2.4, 8.0]) {
    near(camera.referenceFovDegrees(aspect), reference.referenceFovDegrees(aspect), 9, `field of view at aspect ${aspect}`);
  }
});

test('nonsense and out-of-range shapes are refused', () => {
  for (const bad of ['16:0', '0:9', 'wide', '16:9:1', '-2', '12']) assert.throws(() => camera.parseAspect(bad), camera.ArgumentTypeError, bad);
});

function referenceState(): Configured {
  const state = configured();
  const [doc, matrix, manifest] = fixture();
  Object.assign(state, { doc, matrix, manifest });

  for (const part of manifestParts(manifest)) {
    const [x, y] = ({ carrier: [-141.42, 141.42], late: [141.42, -141.42] } as Record<string, number[]>)[str(part.occId)] ?? [0.0, 0.0];
    part.m = [1, 0, 0, x, 0, 1, 0, y, 0, 0, 1, 0, 0, 0, 0, 1];
  }
  (rec(stageOne(doc).initial).visible as string[]).push('occ|late');
  at(stepsOf(doc), 0).focus = [];
  return state;
}

function referenceReport(state: Configured, label: string): camera.CameraReport {
  const report = camera.analyze(analyzerOf(state, { kind: 'A' }, { aspect: camera.parseAspect(label), aspectLabel: label, builderRoot: BUILDER_ROOT }), [['one', 0]]);
  assert.equal(report.cameraContract.aspectLabel, label);
  return report;
}

test('a wide focus box is framed identically on a phone and a desktop', () => {
  const state = referenceState();
  const desktop = firstStep(referenceReport(state, '16:9')), phone = firstStep(referenceReport(state, '9:19.5'));
  const desktopCam = rec(desktop.camera), phoneCam = rec(phone.camera);
  near(phoneCam.distance, n(desktopCam.distance), 6, 'the camera distance no longer moves with the viewport');
  near(phoneCam.frameWidthMm, n(desktopCam.frameWidthMm), 6);
  near(phoneCam.frameHeightMm, n(desktopCam.frameHeightMm), 6);
  near(arr(desktopCam.target)[0], n(arr(phoneCam.target)[0]), 6);
  near(desktopCam.frameWidthMm, n(desktopCam.frameHeightMm) * camera.REFERENCE_FRAME_ASPECT, 6);
  for (const cam of [desktopCam, phoneCam]) {
    assert.ok(n(cam.viewportWidthMm) + 1e-6 >= n(cam.frameWidthMm));
    assert.ok(n(cam.viewportHeightMm) + 1e-6 >= n(cam.frameHeightMm));
  }
  assert.ok(n(desktopCam.extraWidthMm) > 0.0);
  near(desktopCam.extraHeightMm, 0.0, 6);
  assert.ok(n(phoneCam.extraHeightMm) > 0.0);
  near(phoneCam.extraWidthMm, 0.0, 6);
});

test('the retired distance lock changes nothing, and the contract and summary name the reference frame', () => {
  const state = referenceState();
  const report = referenceReport(state, '9:19.5');
  const before = firstStep(report);
  assert.ok(!('distanceLocked' in before));
  rec(rec(at(stepsOf(state.doc), 0).views)[0]).lockDistance = true;
  const after = firstStep(referenceReport(state, '9:19.5'));
  near(rec(after.camera).distance, n(rec(before.camera).distance), 9);
  const contract = report.cameraContract;
  near(contract.referenceFrameAspect, 4 / 3, 6);
  near(contract.referenceFovDegrees, 35.0);
  near(contract.viewportFovDegrees, 84.658472, 5);
  assert.ok(!('distanceLock' in contract));
  const text = camera.humanSummary(report);
  assert.ok(text.includes('viewport 9:19.5'));
  assert.ok(text.includes('reference frame 4:3 at 35 deg'));
  assert.ok(!text.includes('distance-locked'));
  assert.match(text, /frame 1:s1 distance=\d+\.\d+mm frame=\d+\.\d+x\d+\.\d+mm/);
});

function bareAnalyzer(): camera.CameraAnalyzer {
  const analyzer = Object.create(camera.CameraAnalyzer.prototype) as camera.CameraAnalyzer;
  Object.assign(analyzer, {parts: new Map([['a', {}], ['b', {}]]), boundsCache: new Map()});
  return analyzer;
}

test('an unprojectable group reports untested', () => {
  const result = bareAnalyzer().occlusion(new Set(), {}, [], [], null);
  assert.equal(result.meshOcclusionFraction, null);
  assert.equal(result.occlusionTested, false);
  assert.equal(result.boxTested, false);
  assert.equal(result.boxCoverageFraction, null);
});

type Box = [[number, number, number], [number, number, number]];
const BOX_FACES: [number, number, number, number][] = [[0, 1, 3, 2], [4, 6, 7, 5], [0, 4, 5, 1], [2, 3, 7, 6], [0, 2, 6, 4], [1, 5, 7, 3]];
const boxTriangles = (box: Box): camera.Triangle[] => {
  const c = camera.bboxCorners(box);
  return BOX_FACES.flatMap(([a, b, d, e]) => [[at(c, a), at(c, b), at(c, d)], [at(c, a), at(c, d), at(c, e)]] as camera.Triangle[]);
};

/**
 * Occlusion verdicts in a hand-built scene: each part is its box (what the frames report's part records project) and
 * its mesh (the box itself unless given). `verdict` measures one part as a one-member mover group.
 */
function occlusionScene(parts: Map<string, { box: Box; mesh?: camera.Triangle[] }>, view = handCamera()): { records: Json[]; verdict: (key: string) => [Json, Json] } {
  // Each record is a frames report part record (stateRecords): its occurrence, name, corners and projected metrics.
  const records: Json[] = [...parts].map(([key, part]) => {
    const projected = camera.projectPoints(camera.bboxCorners(part.box), view);
    return { occurrence: camera.OCC_PREFIX + key, name: key, cornersNormalized: projected, ...camera.projectedMetrics(projected) };
  });
  const meshes = new Map([...parts].map(([key, part]) => [key, part.mesh ?? boxTriangles(part.box)]));
  const analyzer = bareAnalyzer();
  analyzer.parts = new Map([...parts.keys()].map(key => [key, {}]));
  Object.assign(analyzer, { displayTriangles: (occ: string): camera.Triangle[] => got(meshes, occ) });
  return {
    records,
    verdict: (key: string): [Json, Json] => {
      const metric = camera.aggregateMetrics(records.filter(row => row.occurrence === camera.OCC_PREFIX + key));
      const occlusion = analyzer.occlusion(new Set([key]), metric, records, [], view);
      return [{ ...metric, occlusion }, occlusion];
    },
  };
}

const occludedKinds = (metric: Json): string[] => camera.classifyMetric(metric, 0.0).map(([kind]) => kind).filter(kind => kind.startsWith('mover-occlu'));

test('a magazine copy inside the part around it is reported hidden, and its clear twin is not', () => {
  // Two copies of one screw, each its own mover group. One sits inside a body
  // whose middle is behind it (a screw rising through a stepper), so the body's
  // median depth is farther than the copy and only its near side hides it.
  const { records, verdict } = occlusionScene(new Map([['body', { box: [[-20, -20, -20], [20, 20, 20]] }], ['hidden', { box: [[-2, -2, 5], [2, 2, 15]] }], ['shown', { box: [[-2, 30, 5], [2, 34, 15]] }]]));
  const depth = (key: string): number => n(at(records.filter(row => row.name === key), 0).depth);
  assert.ok(depth('body') > depth('hidden'), 'the body is farther by median depth');
  const [hidden, hiddenOcclusion] = verdict('hidden'), [shown, shownOcclusion] = verdict('shown');
  assert.equal(hiddenOcclusion.meshConfirmed, true);
  near(hiddenOcclusion.meshOcclusionFraction, 1.0);
  assert.deepEqual(occludedKinds(hidden), ['mover-occluded']);
  assert.equal(shownOcclusion.meshConfirmed, false);
  assert.deepEqual(occludedKinds(shown), []);
});

test('a part over a corner of the unit is measured and named, and its boxes never confirm it occluded', () => {
  // A block in front of one quarter of the part: the boxes are not suspect, the rays still say what hides it and how much.
  const [part, occlusion] = occlusionScene(new Map([['part', { box: [[-2, -2, 0], [2, 2, 2]] }], ['corner', { box: [[0, 0, 50], [3, 3, 52]] }]])).verdict('part');
  assert.equal(occlusion.boxTested, true);
  assert.equal(occlusion.boxSuspect, false);
  assert.equal(occlusion.occlusionTested, true);
  assert.equal(occlusion.meshConfirmed, false);
  const hidden = n(occlusion.meshOcclusionFraction);
  assert.ok(hidden > 0 && hidden < 0.5, `about a quarter hidden (${hidden})`);
  assert.deepEqual(occlusion.hiddenBy, [{ occurrence: camera.OCC_PREFIX + 'corner', name: 'corner', rays: n(occlusion.occludedRaySamples) }]);
  assert.deepEqual(occludedKinds(part), []);
});

test('geometry nearer than the near plane hides nothing', () => {
  // The body's front face is 0.05 mm from the eye, in front of the 0.1 mm near plane the renderer clips at, so the
  // reader looks through it at the part.
  const view = handCamera();
  assert.equal(view.near, camera.NEAR);
  const [part, occlusion] = occlusionScene(new Map([['part', { box: [[-2, -2, 0], [2, 2, 2]] }], ['body', { box: [[-20, -20, -20], [20, 20, 199.95]] }]]), view).verdict('part');
  assert.equal(occlusion.boxSuspect, true);
  assert.equal(occlusion.occlusionTested, true);
  assert.equal(occlusion.occludedRaySamples, 0);
  assert.deepEqual(occludedKinds(part), []);
});

test('a box that covers the part with a mesh the rays pass through is tested and clear', () => {
  // A window frame in front of the part: its box covers the part on screen, its bars do not.
  const bars: Box[] = [[[-20, 15, 50], [20, 20, 52]], [[-20, -20, 50], [20, -15, 52]], [[-20, -15, 50], [-15, 15, 52]], [[15, -15, 50], [20, 15, 52]]];
  const [part, occlusion] = occlusionScene(new Map([['part', { box: [[-2, -2, 0], [2, 2, 2]] }], ['frame', { box: [[-20, -20, 50], [20, 20, 52]], mesh: bars.flatMap(boxTriangles) }]])).verdict('part');
  assert.equal(occlusion.boxSuspect, true);
  assert.equal(occlusion.occlusionTested, true);
  assert.equal(occlusion.occludedRaySamples, 0);
  assert.deepEqual(occludedKinds(part), []);
});

test('a blocker reaching behind the camera still hides the part', () => {
  // A tilted sheet between the eye (z 200) and the part (z 0..2): it rises past the eye plane to z 260 at the top and
  // crosses the line of sight near z 100. Its box corners behind the eye do not project, the ones in front cover the part.
  const sheet = (y: number): number => 100 + (8 / 3) * y;
  const corner = (x: number, y: number): [number, number, number] => [x, y, sheet(y)];
  const mesh: camera.Triangle[] = [[corner(-20, -30), corner(20, -30), corner(20, 60)], [corner(-20, -30), corner(20, 60), corner(-20, 60)]];
  const box: Box = [[-20, -30, sheet(-30)], [20, 60, sheet(60)]];
  assert.ok(camera.projectPoints(camera.bboxCorners(box), handCamera()).some(row => row[2] < 0), 'the sheet reaches behind the eye');
  const [part, occlusion] = occlusionScene(new Map([['part', { box: [[-2, -2, 0], [2, 2, 2]] }], ['sheet', { box, mesh }]])).verdict('part');
  assert.equal(occlusion.meshConfirmed, true);
  assert.deepEqual(occludedKinds(part), ['mover-occluded']);
});

test('an untested suspect is a finding, and tested-and-clear is silent', () => {
  const base = { inFrameFraction: 1.0, screenAreaFraction: 1.0, centerOffset: { norm: 0.0 } };
  const kinds = new Set(camera.classifyMetric({ ...base, occlusion: { boxSuspect: true, occlusionTested: false, meshConfirmed: false, meshOcclusionFraction: null } }, 0.0).map(([kind]) => kind));
  assert.ok(kinds.has('mover-occlusion-untested'));
  assert.ok(!kinds.has('mover-occluded'));
  assert.deepEqual(camera.classifyMetric({ ...base, occlusion: { boxSuspect: true, occlusionTested: true, meshConfirmed: false, meshOcclusionFraction: 0.0, validRaySamples: 25 } }, 0.0), []);
});

test('the decision matrix is never optional for an analyzer', () => {
  assert.throws(() => new camera.CameraAnalyzer('s.json', 'm.json', 'g.glb'), error => error instanceof Error && error.constructor.name === 'InputError');
});

test('read-only frame descriptions retain native occlusion evidence without findings', () => {
  const state=configured(), analyzer=analyzerOf(state,{kind:'A'});
  analyzer.prepare([['one',0]]);
  const id=(analyzer.data.cases as Json[]).findIndex(item=>item.stepKey==='s1');
  assert.ok(id>=0);
  const description=analyzer.describeCase(id);
  assert.equal(description.format,camera.FORMAT);
  assert.ok(!Object.hasOwn(description,'findings'));
  assert.equal(description.upDirection.length,3);
  assert.ok(description.states.start.parts.length>0);
  assert.ok(!Object.hasOwn(at(description.states.start.parts, 0),'cornersNormalized'));
  assert.ok(description.states.start.occlusion.every((unit:Json)=>typeof unit.occlusionTested==='boolean'));
  assert.ok(description.states.start.onScreen>0);
});

test('repeat copies are framed subjects while bridge-only copies remain outside physical motion', async () => {
  const state=configured(), target='tmpdup|second';
  const seq=seqOf(state.doc), stage=stageOne(state.doc);
  stage.narrationDuplicates=[{id:'second',sourceTarget:'occ|carrier',createdAtStepKey:'s2',copies:1,offset:[24,0,0]}];
  (rec(rec(at(recs(stage.segments),1).bridgeBefore).visibility).reveal as string[]).push(target);
  at(stepsOf(state.doc),1).focus=[target];
  const {timelineStepMovingTargets}=await builderImport<typeof import('../../server/sequence/stage-timeline.ts')>('server/sequence/stage-timeline.ts');
  assert.equal(timelineStepMovingTargets(seq as unknown as Parameters<typeof timelineStepMovingTargets>[0],1).includes(target),false,'a reveal does not invent physical motion');
  const analyzer=analyzerOf(state,{kind:'A'});
  analyzer.prepare([['one',1]]);
  const id=(analyzer.data.cases as Json[]).findIndex(item=>item.stepKey==='s2');
  assert.ok(id>=0);
  const description=analyzer.describeCase(id);
  assert.deepEqual(description.partsMoving,[]);
  assert.deepEqual(description.moverGroups,[]);
  assert.deepEqual(description.framedSubjects.members,[target]);
  assert.deepEqual(at(description.framedSubjects.groups,0).members,[target]);
  for(const moment of ['start','finish'] as const) {
    const view=description.framedSubjects.states[moment];
    assert.ok(view.screenBox);
    assert.equal(n(view.inFrameFraction),1);
    assert.equal(n(view.onScreen),1);
    assert.equal(n(view.cutByFrameEdge),0);
    assert.equal(at(view.parts,0).occurrence,target);
    assert.equal(at(view.parts,0).focus,true);
    assert.equal(view.focusPartsOnScreen,true);
    assert.equal(typeof at(view.occlusion,0).occlusionTested,'boolean');
  }
  at(recs(stage.narrationDuplicates),0).offset=[1000,0,0];
  at(stepsOf(state.doc),1).focus=['occ|carrier'];
  const outside=analyzerOf(state,{kind:'A'});
  outside.prepare([['one',1]]);
  const outsideId=(outside.data.cases as Json[]).findIndex(item=>item.stepKey==='s2');
  const outsideView=outside.describeCase(outsideId).framedSubjects.states.start;
  assert.equal(n(outsideView.inFrameFraction),0,'revealed subjects outside the authored frame are measured');
  assert.equal(n(outsideView.onScreen),0);
  assert.equal(at(outsideView.parts,0).focus,false);
  assert.equal(outsideView.focusPartsOnScreen,false);
});

// ------------------------------------------------------------------ verdicts by default, full output only on request

/** The configured fixture's files and the CLI flags that name them all, with the ephemeral root of this test. */
function cliFixture(): { root: string; ephemeral: string; flags: string[] } {
  const state = configured();
  analyzerOf(state, { kind: 'A' });
  const ephemeral = temporary('camera-ephemeral-');
  process.env['MONOLITH_EPHEMERAL_DIR'] = ephemeral;
  const flags = ['--builder-root', BUILDER_ROOT, '--sequence', path.join(state.root, 'seq.json'), '--manifest', path.join(state.root, 'manifest.json'),
    '--glb', path.join(state.root, 'shared.glb'), '--decision', path.join(state.root, 'matrix.json'), '--smart-objects', path.join(state.root, 'absent.json'), '--config', 'kind=A'];
  return { root: state.root, ephemeral, flags };
}

async function runMain(argv: string[]): Promise<{ code: number; stdout: string; stderr: string }> {
  const out = process.stdout.write.bind(process.stdout), err = process.stderr.write.bind(process.stderr);
  let stdout = '', stderr = '';
  process.stdout.write = (chunk: unknown): boolean => { stdout += String(chunk); return true; };
  process.stderr.write = (chunk: unknown): boolean => { stderr += String(chunk); return true; };
  try { return { code: await camera.main(argv), stdout, stderr }; }
  finally { process.stdout.write = out; process.stderr.write = err; }
}

const filesUnder = (dir: string): string[] => fs.readdirSync(dir, { recursive: true, withFileTypes: true }).filter(entry => entry.isFile()).map(entry => path.join(entry.parentPath, entry.name)).sort();

test('--format json prints the verdict, kilobytes with nothing per part, and writes no file', async () => {
  const { root, ephemeral, flags } = cliFixture();
  const before = filesUnder(root);
  const run = await runMain([...flags, '--stage', 'one', '--format', 'json']);
  assert.equal(run.code, 0, run.stderr);
  const verdict = JSON.parse(run.stdout) as Json;
  assert.equal(verdict.format, camera.VERDICT_FORMAT);
  assert.ok(Buffer.byteLength(run.stdout) < 8 * 1024, `${Buffer.byteLength(run.stdout)} bytes`);
  assert.ok(!/"parts"|"states"|"geometries"|"screenBox"/.test(run.stdout), 'no per-part record in the verdict');
  assert.ok(['pass', 'fail'].includes(String(verdict.verdict)));
  assert.equal((verdict.stages as Json[])[0]?.stageId, 'one');
  assert.equal(verdict.full, null);
  assert.deepEqual(filesUnder(root), before, 'nothing written beside the inputs');
  assert.deepEqual(filesUnder(ephemeral), [], 'nothing written to the ephemeral root without --full');
});

test('the verdict of a large review stays in kilobytes', () => {
  const finding = (i: number): Json => ({ kind: i % 3 ? 'mover-occluded' : 'mover-out-of-frame', configIds: Array.from({ length: 168 }, (_v, k) => k), stageId: `stage_${i % 12}`,
    stageStep: i % 40, stepKey: `step_${i % 400}`, moverGroup: `g${i}`, moverName: `mover ${i}`, boundary: i % 2 ? 'start' : 'finish', inFrameFraction: 0.5,
    occlusion: { meshConfirmed: true, rays: Array.from({ length: 50 }, (_v, k) => [k, k, k]) } });
  const findings = Array.from({ length: 20000 }, (_v, i) => finding(i));
  const parts = Array.from({ length: 900 }, (_v, k) => ({ occurrence: `occ|p${k}`, screenBox: [0, 0, 1, 1], inFrameFraction: 1 }));
  const stages = Array.from({ length: 12 }, (_v, s) => ({ stageId: `stage_${s}`, stageLabel: `Stage ${s}`, findingCounts: { 'mover-occluded': 1000 },
    steps: Array.from({ length: 34 }, (_w, k) => ({ stageStep: k + 1, stepKey: `step_${s * 34 + k}`, configIds: [1, 2, 3], parts: { start: parts, finish: parts },
      findings: findings.filter(f => f.stepKey === `step_${s * 34 + k}`), camera: { distance: 100, frameWidthMm: 10, frameHeightMm: 8, zoom: 1 } })) }));
  const result: Json = { configurations: Array.from({ length: 168 }, (_v, k) => ({ id: k })), source: { dataset: 'big', sequenceRevision: 9 }, findings, stages,
    thresholds: {}, calibration: { legibilityFloor: 0.001 }, reuse: { fitRequests: 1, uniqueFits: 1 }, validationResiduals: [],
    cameraContract: { referenceFovDegrees: 35, aspectLabel: '16:9', aspect: 1.77, viewportFovDegrees: 35, fitMargin: 1.1 },
    summary: { stages: 12, steps: 408, configuredCases: 408, configurationStepCount: 1224, findings: findings.length, findingCounts: { 'mover-occluded': 13333, 'mover-out-of-frame': 6667 } } };
  const fullBytes = Buffer.byteLength(JSON.stringify(result));
  const verdict = dumps(camera.cameraVerdict(result)), text = camera.humanSummary(result);
  assert.ok(fullBytes > 100 * 1024 * 1024 / 8, `the fixture is large (${fullBytes} bytes)`);
  assert.ok(Buffer.byteLength(verdict) < 160 * 1024, `verdict ${Buffer.byteLength(verdict)} bytes`);
  assert.ok(Buffer.byteLength(text) < 16 * 1024, `summary ${Buffer.byteLength(text)} bytes`);
  const parsed = JSON.parse(verdict) as Json;
  const examples = parsed.examples as Json[];
  assert.equal(examples.length, 20);
  assert.equal(parsed.moreFindings, 19980);
  assert.equal(parsed.verdict, 'fail');
  const first = examples[0] ?? {};
  assert.ok(!('configIds' in first) && first.configIdsCount === 168, 'an example counts its builds');
  assert.match(text, /more findings not listed/);
});

test('--full writes the complete result once, only under the ephemeral root', async () => {
  const { root, ephemeral, flags } = cliFixture();
  const before = filesUnder(root);
  const run = await runMain([...flags, '--stage', 'one', '--format', 'json', '--full']);
  assert.equal(run.code, 0, run.stderr);
  const verdict = JSON.parse(run.stdout) as Json;
  const written = filesUnder(ephemeral);
  assert.equal(written.length, 1, 'one file, one format');
  const full = verdict.full as Json;
  assert.equal(full.path, written[0]);
  assert.ok(!/finite-json|compact|-frames\.json$/.test(String(written[0])));
  assert.equal((parse(fs.readFileSync(String(written[0]), 'utf8')) as Json).format, camera.FORMAT);
  assert.equal(full.bytes, fs.statSync(String(written[0])).size);
  assert.deepEqual(filesUnder(root), before, 'nothing written beside the inputs');
  const outside = await runMain([...flags, '--stage', 'one', '--json-out', path.join(root, 'review.json')]);
  assert.equal(outside.code, 2);
  assert.match(outside.stderr, /outside the ephemeral root/);
  assert.ok(!fs.existsSync(path.join(root, 'review.json')));
});

test('a full result past its cap is stopped and removed', async () => {
  const { ephemeral, flags } = cliFixture();
  const run = await runMain([...flags, '--stage', 'one', '--full', '--full-cap-mb', '0.001']);
  assert.equal(run.code, 2);
  assert.match(run.stderr, /passed its \d+ MB cap.*stopped and removed/);
  assert.deepEqual(filesUnder(ephemeral), [], 'no partial file is left');
});

test('a full result is refused in a join store, even inside the ephemeral root', async () => {
  const { ephemeral, flags } = cliFixture();
  const store = path.join(ephemeral, 'store');
  fs.mkdirSync(path.join(store, '.state'), { recursive: true });
  fs.writeFileSync(path.join(store, '.state', 'example.history.jsonl'), '');
  const saved = process.env['JOINS_STORE_DIR'];
  process.env['JOINS_STORE_DIR'] = store;
  try {
    const run = await runMain([...flags, '--stage', 'one', '--json-out', path.join(store, 'example', '01-frames-observed.json')]);
    assert.equal(run.code, 2);
    assert.match(run.stderr, /join store JOINS_STORE_DIR/);
  } finally { if (saved === undefined) delete process.env['JOINS_STORE_DIR']; else process.env['JOINS_STORE_DIR'] = saved; }
  // A folder that holds a store's state is a store without the variable too.
  const run = await runMain([...flags, '--stage', 'one', '--json-out', path.join(store, 'review.json')]);
  assert.equal(run.code, 2);
  assert.match(run.stderr, /inside the join graph store/);
  assert.deepEqual(filesUnder(ephemeral), [path.join(store, '.state', 'example.history.jsonl')]);
});

test('the backend scene transport lives under the ephemeral root, stops at its cap and is removed', async () => {
  const { ephemeral, flags } = cliFixture();
  const ok = await runMain([...flags, '--stage', 'one', '--format', 'json']);
  assert.equal(ok.code, 0, ok.stderr);
  assert.deepEqual(filesUnder(ephemeral), [], 'the transport is removed once read');
  process.env['MONOLITH_FULL_OUTPUT_CAP_MB'] = '0.001';
  try { await assert.rejects(runMain([...flags, '--stage', 'one', '--format', 'json']), /passed its \d+ MB cap/); }
  finally { delete process.env['MONOLITH_FULL_OUTPUT_CAP_MB']; }
  assert.deepEqual(filesUnder(ephemeral), [], 'nothing is left past the cap');
  assert.ok(fs.readdirSync(ephemeral).every(name => name.startsWith('camera-frames-transport-')) || fs.readdirSync(ephemeral).length === 0);
});

// A box-tier clear is measured clearance, not an untested mesh suspect. The native description feeds joins_camera.
for (const item of [
  {name:'box-cleared groups',value:{boxTested:true,boxSuspect:false,occlusionTested:false,meshConfirmed:false},unknown:false},
  {name:'suspected groups with no mesh verdict',value:{boxTested:true,boxSuspect:true,occlusionTested:false,meshConfirmed:false},unknown:true},
  {name:'unprojectable groups',value:{boxTested:false,boxSuspect:false,occlusionTested:false,meshConfirmed:false},unknown:true},
]) test('frame descriptions distinguish '+item.name,()=>{
 const state=configured(),analyzer=analyzerOf(state,{kind:'A'});
 analyzer.prepare([['one',0]]);
 Object.assign(analyzer,{occlusion:()=>({...item.value,validRaySamples:0,meshOcclusionFraction:null})});
 const id=(analyzer.data.cases as Json[]).findIndex(row=>row.stepKey==='s1');assert.ok(id>=0);
 const description=analyzer.describeCase(id) as {states:Record<'start'|'finish',{occlusion:unknown[];occlusionUntested:number}>};
 for(const boundary of ['start','finish'] as const){
  const view=description.states[boundary];assert.ok(view.occlusion.length>0,'the fixture actually has moving groups');
  assert.equal(view.occlusionUntested,item.unknown?view.occlusion.length:0);
 }
});

test('calibration reports unavailable explicitly instead of hardcoding a project stage or silent zero floor', () => {
  const state = configured();
  const report = camera.analyze(analyzerOf(state, { kind: 'A' }), [['one', 0]]);
  const cal = report.calibration;
  const thresholds = report.thresholds;
  assert.equal(cal['available'], false);
  assert.equal(cal['stageId'], null);
  assert.equal(cal['legibilityFloor'], null);
  assert.equal(thresholds['legibilityFloor'], null);
  const verdict = camera.cameraVerdict(report);
  assert.equal(verdict.legibilityFloor, null);
  assert.equal(verdict.legibilityCalibrationAvailable, false);
  assert.match(camera.humanSummary(report), /legibility floor: unavailable/);
});

test('calibration enforces floor from configured stage metadata, stage hooks, and CLI flags', async () => {
  const seqOf = (state: Configured): Record<string, unknown> => (state.doc as Record<string, unknown>)['seq'] as Record<string, unknown>;
  const hooked = configured();
  const hookedStages = seqOf(hooked)['stageTimelines'] as Record<string, Record<string, unknown>>;
  (hookedStages['one'] as Record<string, unknown>)['legibilityCalibration'] = true;
  const hookedReport = camera.analyze(analyzerOf(hooked, { kind: 'A' }), [['one', 0]]) as Record<string, unknown>;
  const hookedCal = hookedReport['calibration'] as Record<string, unknown>;
  assert.equal(hookedCal['available'], true);
  assert.equal(hookedCal['stageId'], 'one');
  const measuredFloor = n(hookedCal['legibilityFloor']);
  assert.ok(measuredFloor > 0, `expected positive calibrated floor, got ${measuredFloor}`);
  const hookedVerdict = camera.cameraVerdict(hookedReport) as Record<string, unknown>;
  assert.equal(hookedVerdict['legibilityCalibrationAvailable'], true);
  near(hookedVerdict['legibilityFloor'], measuredFloor, 6);

  const meta = configured();
  seqOf(meta)['legibilityStage'] = 'one';
  const metaReport = camera.analyze(analyzerOf(meta, { kind: 'A' }), [['one', 0]]) as Record<string, unknown>;
  assert.equal((metaReport['calibration'] as Record<string, unknown>)['available'], true);
  assert.equal((metaReport['calibration'] as Record<string, unknown>)['stageId'], 'one');

  const legacy = configured();
  const legacySeq = seqOf(legacy);
  const legacyStages = legacySeq['stageTimelines'] as Record<string, Record<string, unknown>>;
  const legacySteps = legacySeq['steps'] as Record<string, unknown>[];
  legacyStages['stage_front-idlers-2wd'] = { ...legacyStages['one'], id: 'stage_front-idlers-2wd' };
  legacySeq['stageOrder'] = ['stage_front-idlers-2wd', 'one', 'two'];
  (legacySteps[0] as Record<string, unknown>)['stageId'] = 'stage_front-idlers-2wd';
  const legacyAnalyzer = analyzerOf(legacy, { kind: 'A' });
  assert.deepEqual(legacyAnalyzer.resolveCalibrationTarget(), { mode: 'stage', floor: null, stageId: 'stage_front-idlers-2wd', source: 'stage-hook' });

  const { flags } = cliFixture();
  const calibrated = await runMain([...flags, '--stage', 'one', '--legibility-stage', 'one', '--format', 'json']);
  assert.equal(calibrated.code, 0, calibrated.stderr);
  const calVerdict = JSON.parse(calibrated.stdout) as Record<string, unknown>;
  assert.equal(calVerdict['legibilityCalibrationAvailable'], true);
  assert.ok(n(calVerdict['legibilityFloor']) > 0);

  const strict = await runMain([...flags, '--stage', 'one', '--legibility-floor', '0.99', '--format', 'json', '--fail-on-findings']);
  assert.equal(strict.code, 1, 'mover below explicit legibility floor must fail');
  const strictVerdict = JSON.parse(strict.stdout) as Record<string, unknown>;
  assert.equal(strictVerdict['legibilityCalibrationAvailable'], true);
  near(strictVerdict['legibilityFloor'], 0.99, 6);
  assert.ok(n((strictVerdict['findingCounts'] as Record<string, unknown>)['mover-below-legibility-floor']) > 0);

  const conflict = await runMain([...flags, '--stage', 'one', '--legibility-floor', '0.01', '--legibility-stage', 'one']);
  assert.equal(conflict.code, 1);
  assert.match(conflict.stderr, /cannot be combined/);
});

test('a declared plugin provides a belt model before the checker loads its descriptor data', async () => {
  const { DESCRIPTOR_FORMAT } = await builderImport<typeof import('../../core/belt-driver/index.ts')>('core/belt-driver/index.js');
  const state = configured();
  const plugin = path.join(state.root, 'plugin');
  fs.mkdirSync(path.join(plugin, 'node'), { recursive: true });
  fs.writeFileSync(path.join(plugin, 'plugin.json'), JSON.stringify({ format: 'builder-plugin-v1', id: 'belt-probe', node: { entry: 'node/index.mjs' } }));
  fs.writeFileSync(path.join(plugin, 'node', 'index.mjs'), [
    "import { registerBeltModel } from 'buildthrough/core/belt-driver/index.js';",
    'let loaded = false;',
    "export const register = () => registerBeltModel('probe-belt', {",
    '  loadData: async () => { loaded = true; },',
    "  create() { if (!loaded) throw new Error('probe data was never loaded'); return { meshes: [], apply() {} }; },",
    '});',
  ].join('\n'));
  const smart = path.join(state.root, 'smart.json');
  fs.writeFileSync(smart, JSON.stringify({ format: DESCRIPTOR_FORMAT, descriptors: { probe: { kind: 'belt', model: 'probe-belt' } } }));
  stageOne(state.doc).smartObjects = [{ id: 'probe', kind: 'belt', descriptor: 'probe', initialState: 'start', stepStates: {} }];
  const saved = process.env['BUILDER_PLUGINS'];
  process.env['BUILDER_PLUGINS'] = plugin;
  try {
    const analyzer = analyzerOf(state, { kind: 'A', unrelated: 'X' }, { smartObjectsPath: smart });
    assert.doesNotThrow(() => analyzer.prepare([['one', 0]]));
  } finally {
    if (saved === undefined) delete process.env['BUILDER_PLUGINS'];
    else process.env['BUILDER_PLUGINS'] = saved;
  }
});
