// The camera review of a guide: what the 4:3 frame of each page holds, what it cuts off, and what the review prints and writes.
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, mock, test } from 'node:test';
import { DESCRIPTOR_FORMAT } from '../../core/belt-driver/index.ts';
import type { Guide, GuidePage } from '../../core/guide.ts';
import { must } from '../../server/checked.ts';
import { resolvePath } from '../../server/files.ts';
import * as camera from '../../server/frames/check_camera_frames.ts';
import { builderImport } from '../../server/frames/studio_checkout.ts';
import { guideText } from '../../server/guide_file.ts';
import { numberValueOf } from '../../server/json_value.ts';
import { fixture, OCC } from './authoring_fixture.support.ts';
import { box, writeGlb } from './glb.support.ts';

const { dumps } = await builderImport<typeof import('../../server/storage_json.ts')>('server/storage_json.ts');
type Numbers<Names extends string> = Record<Names, number>;
interface Found { kind: string; stepKey: string; boundary: string; stageId: string; stageStep: number; title: string; scope: string; partName: string; configIds: number[]; inFrameFraction: number; cutEdges: string[]; smallestFrameMm: number }
type Seen = Numbers<'distance' | 'aspect' | 'fovDegrees' | 'frameWidthMm' | 'frameHeightMm' | 'viewportHeightMm' | 'extraWidthMm' | 'extraHeightMm'> & { target: number[]; position: number[] };
interface Row extends Pick<Found, 'stepKey' | 'configIds'> { camera: Seen; focusExtentMm: number; focusStates: number; focusBoxMm: Record<string, number>; focusScope: string; frameFloor: { applied: boolean; skipped?: string }; findings: Found[] }
interface Report {
  format: string; findings: Found[]; stages: [{ stageId: string; steps: [Row] }]; cameraContract: Record<string, unknown>; summary: Numbers<'configurationStepCount' | 'configuredCases'> & { findingCounts: Record<string, number>; frameFloorSkipped: Record<string, number> };
  thresholds: { minFrameMm: number; allowTight: string[]; focusCutInFrameFraction: number; legibilityFloor: number | null }; calibration: { available: boolean; stageId: string | null; legibilityFloor: number | null };
}
/** What the command prints. */
interface Verdict extends Pick<Report, 'format' | 'stages'> { verdict: string; full: { path: string; bytes: number } | null; findingCounts: Record<string, number>; legibilityFloor: number | null; legibilityCalibrationAvailable: boolean; examples: [Record<string, unknown>]; moreFindings: number }
interface Case { configIds: [number]; stepKey: string; stageStep: number; frame: number }
interface Data { configs: { kind: string }[]; statistics: Numbers<'verifiedFits' | 'uniqueFits' | 'maxFitError'>; cases: Case[]; frames: [Seen, ...Seen[]]; inventory: { key: string }[]; coverage: [Numbers<'admitted' | 'unadmitted'>]; generatedMembers: unknown; dataSources: unknown }
interface Look { parts: { finish: { occurrence: string }[] }; moverGroups: [{ states: { finish: { occlusion: { meshOcclusionFraction: number; meshConfirmed: boolean } } } }]; subjectGroups: [{ members: string[] }]; allSubjects: { members: string[]; states: Record<'start' | 'finish', { inFrameFraction: number }> } }
/** A report with ordinary numbers in it, and null for one that is none. */
const read = (text: string): unknown => JSON.parse(text.replace(/\bNaN\b|-?\bInfinity\b/g, 'null')), plain = (report: unknown) => read(dumps(report));
const near = (actual: Record<string, unknown>, expected: Record<string, number>, by = 1e-6) => {
  for (const [name, value] of Object.entries(expected)) assert.ok(Math.abs(numberValueOf(actual[name]) - value) < by, `${name}: ${String(numberValueOf(actual[name]))} is not ${String(value)}`);
};
const hooks = { ...camera.cameraHooks }, env = { ...process.env }, made: string[] = [];
const folder = () => { const own = fs.mkdtempSync(path.join(os.tmpdir(), 'camera-review-')); made.push(own); return own; };
afterEach(() => { Object.assign(camera.cameraHooks, hooks); process.env = { ...env }; for (const own of made.splice(0)) fs.rmSync(own, { recursive: true, force: true }); });

const { REFERENCE_TAN_HALF_V: TAN, REFERENCE_FRAME_ASPECT: SHAPE, DEFAULT_ASPECT: DESKTOP } = camera, PHONE = 9 / 19.5;
/** A camera on the Z axis that looks at the origin, on a screen of this shape. */
function screen(aspect = 2, { distance = 200, zoom = 1, orthographic = false } = {}): camera.CameraFrame {
  const tan = Math.tan(camera.referenceFovDegrees(aspect) * Math.PI / 360);
  return new camera.CameraFrame({ target: [0, 0, 0], position: [0, 0, distance], right: [1, 0, 0], up: [0, 1, 0], outward: [0, 0, 1], aspect, fovDegrees: camera.FOV_DEGREES, tanVertical: tan, tanHorizontal: tan * aspect, distance, zoom, margin: camera.FIT_MARGIN, orthographic });
}
const HEIGHT = 2 * 200 * TAN, WIDTH = HEIGHT * SHAPE;

test('the frame is 4:3 at 35 degrees on every screen, and what a screen shows beyond it is extra', () => {
  near(camera, { REFERENCE_FRAME_ASPECT: 4 / 3, FOV_DEGREES: 35, REFERENCE_TAN_HALF_H: TAN * SHAPE });
  for (const wide of [4 / 3, 1.6, 16 / 9, 8]) near({ wide: camera.referenceFovDegrees(wide) }, { wide: 35 });
  near({ phone: camera.referenceFovDegrees(PHONE), narrow: camera.referenceFovDegrees(0.3) }, { phone: 84.658472, narrow: 2 * Math.atan(TAN * (4 / 3) / 0.3) * 180 / Math.PI });
  near(screen(2).toJson(), { frameHeightMm: HEIGHT, frameWidthMm: WIDTH, viewportWidthMm: HEIGHT * 2, extraWidthMm: HEIGHT * 2 - WIDTH, extraHeightMm: 0 });
  assert.deepEqual([false, true].map(orthographic => screen(2, { orthographic }).toJson().projection), ['perspective', 'orthographic']);
  near(screen(DESKTOP, { distance: 500 }).toJson(), { frameHeightMm: 315.2988, frameWidthMm: 420.3984 }, 1e-3);
  near(screen(PHONE).toJson(), { frameHeightMm: HEIGHT, frameWidthMm: WIDTH, viewportWidthMm: WIDTH, viewportHeightMm: WIDTH / PHONE, extraHeightMm: WIDTH / PHONE - HEIGHT, extraWidthMm: 0 });
  near(screen(2, { distance: 100, zoom: 2 }).toJson(), { frameHeightMm: HEIGHT / 2, frameWidthMm: WIDTH / 2 });
});
test('a part is judged by the frame, not by the screen', () => {
  const edge = WIDTH / 2, plate = (x0: number, x1: number, y: number): [number, number, number][] => [[x0, -y, 0], [x1, -y, 0], [x0, y, 0], [x1, y, 0]];
  for (const [points, share] of [[plate(edge - 20, edge + 20, 10), 0.5], [plate(-30, 10, 15), 1]] as const) for (const aspect of [DESKTOP, SHAPE, PHONE])
    near(camera.projectedMetrics(camera.projectPoints(points, screen(aspect))), { inFrameFraction: share, cornerInFrameFraction: share });
  assert.deepEqual([[0.2, 0.5, 0.8, 0.5], [0.2, 1.5, 0.8, 1.5], [0.5, 0, 1.5, 1], [1.5, 0, 2, 1], [1.5, 1.5, 2, 2]].map(rect => camera.inFrameShare(rect as never)), [1, 0, 0.5, 0, 0], 'a line in the frame is in it whole');
});
test('a ray goes back through the point it came from, with depth and without', () => {
  const point: [number, number, number] = [WIDTH * 0.3, -25, -40], flat = screen(PHONE, { orthographic: true }), on = (view: camera.CameraFrame, of: typeof point) => camera.projectPoints([of], view)[0] as number[];
  for (const view of [screen(PHONE), flat]) {
    const [x = 0, y = 0, depth = 0] = on(view, point), [origin, direction] = camera.rayForFrame(view, x, y), t = (point[2] - origin[2]) / direction[2];
    near({ x: origin[0] + t * direction[0], y: origin[1] + t * direction[1], depth: view.orthographic ? t : depth }, { x: point[0], y: point[1], depth });
  }
  near({ x: on(flat, point)[0] }, { x: Number(on(flat, [point[0], point[1], 0])[0]) });
  assert.ok(Number(on(flat, [0, 0, 500])[2]) > 0, 'without depth nothing is behind the camera');
});
test('a frame can have a smallest size, which only judges a page with a focus', () => {
  const page = { stepKey: 's1', stageId: 'one', stageStep: 1, configIds: [0], title: 'A page', camera: screen().toJson(), focusExtentMm: 40, focus: ['occ|a'] }, blanket = { ...page, focus: [] }, floor = WIDTH + 10, none = new Set<string>();
  assert.deepEqual([[page, null, none], [page, HEIGHT - 1, none], [page, HEIGHT, none], [page, floor, new Set(['s1'])], [blanket, floor, none], [{ ...page, focus: undefined }, floor, none]].map(asked => camera.frameFinding(...asked as Parameters<typeof camera.frameFinding>)), Array(6).fill(null));
  const { frameHeightMm, frameWidthMm, smallestFrameMm, minFrameMm, ...rest } = plain(camera.frameFinding(page, floor, new Set(['s2']))) as Record<string, unknown>;
  near({ frameHeightMm, frameWidthMm, smallestFrameMm, minFrameMm }, { frameHeightMm: HEIGHT, frameWidthMm: WIDTH, smallestFrameMm: HEIGHT, minFrameMm: floor }, 1e-3);
  assert.deepEqual(rest, { kind: 'frame-too-tight', scope: 'step frame', stageId: 'one', stageStep: 1, stepKey: 's1', title: 'A page', configIds: [0], focusExtentMm: 40, zoom: 1 });
  const scope = (...asked: Parameters<typeof camera.frameFloorScope>) => { const says = camera.frameFloorScope(...asked); return says && [says.focusScope, says.applied, says.skipped, /everything visible/.test(says.why ?? '')]; };
  assert.deepEqual([scope(page, null, none), scope(page, floor, none), scope(blanket, floor, none), scope(page, floor, new Set(['s1']))], [null, ['named', true, undefined, false], ['none', false, 'unfocused', true], ['named', false, 'allowlisted', false]]);
});
test('a cut is judged by the part, not by the box around it', () => {
  const page = { stepKey: 'corner', stageId: 'one', stageStep: 1, configIds: [0], title: 'Fit the corner', camera: { zoom: 1.25 }, focus: ['occ|corner'] };
  const corner: camera.FocusPart = { occurrence: 'occ|corner', name: 'corner', inFrameFraction: 1, boxInFrameFraction: 0.95, screenBox: [0.1, 0.2, 0.9, 0.6], measuredOn: 'mesh vertices' };
  assert.deepEqual(camera.focusCutFindings(page, { start: [corner], finish: [corner] }), []);
  assert.deepEqual(camera.focusCutFindings(page, { start: [{ ...corner, name: 'rail', inFrameFraction: 0.961, screenBox: [0.17, 0.24, 1.03, 0.95] }], finish: [] }).map(({ boundary, partName, cutEdges, level, zoom }) => [boundary, partName, cutEdges, level, zoom]), [['start', 'rail', ['right'], 'partly', 1.25]]);
});
test('a shape is written W:H or as one number', () => {
  near(Object.fromEntries(['16:9', '9:19.5', ' 1600:900 ', '1.5', camera.parseArgs([]).aspect].map((text, i) => [i, camera.parseAspect(text)])), { 0: 16 / 9, 1: PHONE, 2: 16 / 9, 3: 1.5, 4: DESKTOP });
  for (const [bad, says] of [['16:0', /W:H/], ['0:9', /W:H/], ['wide', /W:H/], ['16:9:1', /W:H/], ['-2', /between/], ['12', /between/]] as const) assert.throws(() => camera.parseAspect(bad), (error: Error) => error instanceof camera.ArgumentTypeError && says.test(error.message), bad);
  const flags = ({ aspect, min_frame_mm, allow_tight }: Record<string, unknown>) => [aspect, min_frame_mm, allow_tight];
  assert.deepEqual([flags(camera.parseArgs([])), flags(camera.parseArgs(['--aspect', '9:19.5', '--min-frame-mm', '250', '--allow-tight', 'a,b', '--allow-tight', 'c']))], [[camera.DEFAULT_ASPECT_LABEL, null, []], ['9:19.5', 250, ['a,b', 'c']]]);
});

interface World { root: string; guide: Guide; matrix: { axes: object[]; rows: object[] }; manifest: { assembly: { parts: { occId: string; comp: string; m: number[] }[] } } }
type Seats = Record<string, [number, number, number]>;
/** The small guide of the authoring tests with a box for each part. The late part sits in front of the carrier. */
function world(seats: Seats = { late: [-2, -2, 2.82842712474619] }): World {
  const made = { root: folder(), ...fixture() } as World;
  for (const part of made.manifest.assembly.parts) { const [x, y, z] = seats[part.occId] ?? [0, 0, 0]; part.m = [1, 0, 0, x, 0, 1, 0, y, 0, 0, 1, z, 0, 0, 0, 1]; }
  made.matrix.axes.push({ id: 'unrelated', values: [{ code: 'X' }, { code: 'Y' }] });
  return made;
}
const pageOf = (of: World, id = 's1'): GuidePage => must(of.guide.pages.find(page => page.id === id), id);
const A = { kind: 'A' }, ONE: [string, number][] = [['one', 0]];
const file = (of: World, name: string) => path.join(of.root, name);
function analyzer(of: World, config: Record<string, string> | null = null, more: camera.AnalyzerOptions = {}): camera.CameraAnalyzer {
  for (const [name, text] of [['seq', guideText(of.guide)], ['matrix', JSON.stringify(of.matrix)], ['manifest', JSON.stringify(of.manifest)]] as const) fs.writeFileSync(file(of, name + '.json'), text);
  fs.writeFileSync(file(of, 'shared.glb'), writeGlb(['carrier', 'late', 'loose'].map(name => [name, box([10, 10, 10])])));
  return new camera.CameraAnalyzer(file(of, 'seq.json'), file(of, 'manifest.json'), file(of, 'shared.glb'), null, file(of, 'matrix.json'), { smartObjectsPath: file(of, 'absent.json'), config, verifyNativeFit: true, ...more });
}
/** The analyzer with these pages prepared, and its data in ordinary numbers. */
function prepared(of: World, config: Record<string, string> | null = null, pages = ONE) { const made = analyzer(of, config); made.prepare(pages); const data = plain(made.data) as Data; return { made, data, kind: ({ configIds: [first] }: Case) => String(data.configs[first]?.kind) }; }
/** The report of the first page, and the page in it. */
function review(from: World | camera.CameraAnalyzer, options: Parameters<typeof camera.analyze>[2] = {}) {
  const raw = camera.analyze(from instanceof camera.CameraAnalyzer ? from : analyzer(from, A), ONE, options), report = plain(raw) as Report;
  return { report, says: camera.humanSummary(raw), page: report.stages[0].steps[0], found: (kind: string) => report.findings.filter(item => item.kind === kind) };
}
/** Refused as something the caller got wrong, or as something that went wrong. */
const refuses = (run: () => unknown, kind: 'InputError' | 'OperationError', says = /./) => { assert.throws(run, (error: Error) => error.constructor.name === kind && says.test(error.message)); };

test('builds that look the same share one reading, and it is the camera the Builder uses', () => {
  const { made, data, kind } = prepared(world()), { statistics } = data;
  assert.deepEqual([data.configs.length, statistics.verifiedFits, statistics.uniqueFits, statistics.maxFitError < 1e-9, data.cases.map(item => item.configIds.length)], [4, 4, 1, true, [2, 2]]);
  const rows = Object.fromEntries(data.cases.map((item, i) => [kind(item), plain(made.analyzeCase(i))])) as Record<'A' | 'B', Look>;
  const late = (row: Look) => row.parts.finish.some(part => part.occurrence === OCC.late), hidden = (row: Look) => row.moverGroups[0].states.finish.occlusion;
  assert.deepEqual([late(rows.A), late(rows.B), hidden(rows.A).meshOcclusionFraction > 0, hidden(rows.B).meshConfirmed], [true, false, true, false]);
  assert.deepEqual([data.generatedMembers, data.dataSources, made.provenance.project], [null, [], null]);
});
test('without a focus the frame is around what the build shows, and a saved zoom only comes nearer', () => {
  const blanket = world();
  delete pageOf(blanket).focus;
  const { data, kind } = prepared(blanket), targets = Object.fromEntries(data.cases.map(item => [kind(item), data.frames[item.frame]?.target]));
  assert.notDeepEqual(targets.A, targets.B);
  assert.ok(data.statistics.maxFitError < 1e-9);
  const own = world(), away = ({ position, target }: Seen) => Math.hypot(...position.map((v, i) => v - Number(target[i]))), before = prepared(own, A).data.frames[0];
  must(pageOf(own).view, 'its view').z = 2;
  const { data: { frames: [after] } } = prepared(own, A);
  assert.deepEqual([after.target, fs.readFileSync(file(own, 'seq.json'), 'utf8')], [before.target, guideText(own.guide)]);
  near({ away: away(after) }, { away: away(before) / 2 });
});
test('a page has the number its reader sees, also after a page the build leaves out', () => {
  const { made, data, kind } = prepared(world(), { unrelated: 'X' }, [['one', 0], ['one', 1], ['one', 2]]);
  assert.deepEqual(data.cases.map(item => kind(item) + item.stepKey + String(item.stageStep)).sort(), ['As11', 'As22', 'As33', 'Bs11', 'Bs32']);
  data.cases.forEach((item, i) => { assert.equal(made.analyzeCase(i, false).stageStep, item.stageStep); });
});
test('a report has the parts of all builds, and counts the builds a page is not in', () => {
  const only = analyzer(world(), { kind: 'B' }), { report } = review(only);
  assert.ok((plain(only.data) as Data).inventory.some(row => row.key === OCC.late));
  assert.equal(camera.FORMAT, 'monolith-studio-camera-frame-v2', 'the name other tools read');
  assert.deepEqual([report.format, report.summary.configurationStepCount, report.summary.configuredCases], [camera.FORMAT, 2, 1]);
  const some = world(), [base] = some.matrix.rows;
  Object.assign(must(base, 'the first row'), { cells: { kind: { B: 'out' } }, occurrences: ['carrier'] });
  some.matrix.rows.push({ id: 'neutral', section: 'neutral', occurrences: ['loose'], cells: {} });
  const { data: { coverage: [{ admitted, unadmitted }] } } = prepared(some);
  assert.deepEqual([admitted, unadmitted], [2, 2]);
});
test('a wrong option, a missing part and a missing matrix are refused', () => {
  refuses(() => prepared(world(), { kind: 'typo' }), 'InputError');
  refuses(() => new camera.CameraAnalyzer('s.json', 'm.json', 'g.glb'), 'InputError');
  for (const [part, says] of [[0, /./], [1, /visible geometry is missing/]] as const) { const own = world(); must(own.manifest.assembly.parts[part], 'the part').comp = 'missing'; refuses(() => prepared(own, A), 'OperationError', says); }
});
test('the report has the size of the frame and of the focus, and names a frame below the smallest size', () => {
  const own = analyzer(world(), A), { page, report, found } = review(own), { camera: seen } = page;
  near(seen, { frameHeightMm: 2 * seen.distance * TAN, frameWidthMm: seen.frameHeightMm * SHAPE, viewportHeightMm: 2 * seen.distance * Math.tan(seen.fovDegrees * Math.PI / 360), viewportWidthMm: seen.viewportHeightMm * seen.aspect });
  assert.deepEqual([page.focusExtentMm, page.focusStates, Object.values(page.focusBoxMm).sort(), 'minFrameMm' in report.thresholds, found('frame-too-tight'), 'frameFloor' in page], [15, 2, [10, 10, 15], false, [], false]);
  const minFrameMm = seen.frameHeightMm * 2, tight = review(own, { minFrameMm }), allowed = review(own, { minFrameMm, allowTight: ['s1'] }), kind = 'frame-too-tight';
  assert.deepEqual([tight.found(kind).map(({ stepKey, smallestFrameMm }) => [stepKey, smallestFrameMm]), tight.report.thresholds.minFrameMm, tight.report.summary.findingCounts[kind], tight.report.summary.frameFloorSkipped, tight.page.frameFloor.applied, tight.page.focusScope],
    [[['s1', Number(camera.round(seen.frameHeightMm, 3))]], minFrameMm, 1, {}, true, 'named']);
  assert.deepEqual([allowed.found(kind), allowed.report.thresholds.allowTight, allowed.report.summary.frameFloorSkipped, allowed.page.frameFloor.skipped], [[], ['s1'], { allowlisted: 1 }, 'allowlisted']);
  const again = review(own);
  assert.deepEqual([again.report.findings, 'frameFloor' in again.page], [report.findings, false], 'and one review leaves nothing for the next');
  const blanket = world();
  delete pageOf(blanket).focus;
  const free = review(blanket, { minFrameMm: 1e6 });
  assert.deepEqual([free.found(kind), free.page.focusScope, free.page.frameFloor.applied, free.page.frameFloor.skipped, free.report.summary.frameFloorSkipped, /skipped 1 unfocused/.test(free.says)], [[], 'none', false, 'unfocused', { unfocused: 1 }, true]);
});
test('a focus part the frame cuts is named at both ends of its move', () => {
  const whole = analyzer(world(), A), { found, report } = review(whole), geometries = whole.data.geometries as { indices: unknown }[], indices = geometries.map(own => own.indices);
  for (const own of geometries) Object.defineProperty(own, 'indices', { configurable: true, get() { throw new Error('the corners are enough'); } });
  const parts = whole.focusParts(0);
  geometries.forEach((own, i) => Object.defineProperty(own, 'indices', { configurable: true, writable: true, value: indices[i] }));
  assert.deepEqual([found('focus-cut-off'), report.thresholds.focusCutInFrameFraction, camera.FOCUS_CUT_FRACTION], [[], 0.98, 0.98]);
  assert.deepEqual([parts.start, parts.finish].map(own => own.map(part => [part.occurrence, part.measuredOn, numberValueOf(part.inFrameFraction) >= 0.98])), [[[OCC.carrier, 'mesh vertices', true]], [[OCC.carrier, 'mesh vertices', true]]]);
  const near = world();
  must(pageOf(near).view, 'its view').z = 4;
  const cut = review(near), all = cut.found('focus-cut-off');
  assert.deepEqual(all.map(item => [item.boundary, item.stageId, item.stageStep, item.stepKey, item.title, item.scope, item.partName, item.configIds, item.inFrameFraction < 0.98, item.cutEdges.length > 0]).sort(), ['finish', 'start'].map(at => [at, 'one', 1, 's1', 'Prepare carrier', 'focus part', 'carrier', cut.page.configIds, true, true]));
  assert.deepEqual([cut.page.findings.filter(item => item.kind === 'focus-cut-off'), cut.report.summary.findingCounts['focus-cut-off']], [all, 2]);
  assert.match(cut.says, /focus-cut-off 1:s1 (start|finish) \S+ inFrameFraction=0\.\d+/);
  delete pageOf(near).focus;
  assert.deepEqual(review(near).found('focus-cut-off'), []);
});
test('a wide page has the same frame on a phone and on a desktop', () => {
  const own = world({ carrier: [-141.42, 141.42, 0], late: [141.42, -141.42, 0] });
  delete pageOf(own).focus;
  const on = (label: string) => review(analyzer(own, A, { aspect: camera.parseAspect(label), aspectLabel: label, builderRoot: camera.BUILDER_REPO })), desktop = on('16:9'), phone = on('9:19.5');
  const { distance, frameWidthMm, frameHeightMm, target } = desktop.page.camera, { cameraContract: contract } = phone.report;
  near(phone.page.camera, { distance, frameWidthMm, frameHeightMm, extraWidthMm: 0 });
  target.forEach((v, i) => { near({ v: phone.page.camera.target[i] }, { v }); });
  near(desktop.page.camera, { frameWidthMm: frameHeightMm * SHAPE, extraHeightMm: 0 });
  assert.deepEqual([desktop.page.camera.extraWidthMm > 0, phone.page.camera.extraHeightMm > 0, desktop.report.cameraContract.aspectLabel, contract.aspectLabel], [true, true, '16:9', '9:19.5']);
  near(contract, { referenceFrameAspect: 4 / 3, referenceFovDegrees: 35, viewportFovDegrees: 84.658472 });
  assert.match(phone.says, /viewport 9:19\.5[^]*reference frame 4:3 at 35 deg|reference frame 4:3 at 35 deg[^]*viewport 9:19\.5/);
  assert.match(phone.says, /frame 1:s1 distance=\d+\.\d+mm frame=\d+\.\d+x\d+\.\d+mm/);
});
test('a copy that is shown is looked at, though nothing moves', () => {
  const own = world(), copy = 'tmpdup|second', { guide } = own, page = pageOf(own, 's2'), part = guide.parts.push(copy) - 1, list = (...parts: number[]) => guide.lists.push(parts) - 1;
  const only = list(part), none = list(), shown = list(guide.parts.indexOf(OCC.carrier), part);
  delete page.moves; delete page.lay;
  Object.assign(page, { shows: shown, opens: shown, moving: none, work: only, focus: only });
  const look = (offset: [number, number, number]) => {
    guide.copies = [{ id: 'second', of: 0, page: 1, copies: 1, offset }];
    const { made, data } = prepared(own, A, [['one', 1]]);
    return plain(made.analyzeCase(data.cases.findIndex(item => item.stepKey === 's2'))) as Look;
  }, { moverGroups, allSubjects, subjectGroups } = look([24, 0, 0]);
  assert.deepEqual([moverGroups, allSubjects.members, subjectGroups[0].members, allSubjects.states.start.inFrameFraction, allSubjects.states.finish.inFrameFraction], [[], [copy], [copy], 1, 1]);
  page.focus = 0;
  assert.equal(look([1000, 0, 0]).allSubjects.states.start.inFrameFraction, 0);
});
test('a file that changes while it is read, or after, is noticed', () => {
  for (const during of [true, false]) {
    const own = analyzer(world()), source = resolvePath(path.join(folder(), 'section.json'));
    fs.writeFileSync(source, '1');
    camera.cameraHooks.runBackend = (command, options) => {
      const result = hooks.runBackend(command, options), { output } = JSON.parse(options.input) as { output: string };
      if (fs.existsSync(output)) {
        const data = JSON.parse(fs.readFileSync(output, 'utf8')) as { dataSources?: object[] };
        data.dataSources = [...data.dataSources ?? [], { path: source, sha256: crypto.createHash('sha256').update('1').digest('hex') }];
        fs.writeFileSync(output, JSON.stringify(data));
        if (during) fs.writeFileSync(source, '2');
      }
      return result;
    };
    if (during) { assert.throws(() => { own.prepare(ONE); }, /Source changed during camera review/); assert.equal(own.dataset, null); continue; }
    own.prepare(ONE);
    assert.ok(source in own.provenance.sources);
    fs.writeFileSync(source, '2');
    assert.throws(() => { own.prepare(ONE); }, /Source changed after camera preparation/);
  }
});
test('a plugin gives its belt before the belts are read', () => {
  const own = world(), smartObjectsPath = file(own, 'smart.json'), plugin = file(own, 'plugin');
  fs.mkdirSync(path.join(plugin, 'node'), { recursive: true });
  fs.writeFileSync(path.join(plugin, 'plugin.json'), JSON.stringify({ format: 'builder-plugin-v1', id: 'belt-probe', node: { entry: 'node/index.mjs' } }));
  fs.writeFileSync(path.join(plugin, 'node', 'index.mjs'), `import { registerBeltModel } from 'buildthrough/core/belt-driver/index.js';
    let loaded = false;
    export const register = () => registerBeltModel('probe-belt', { loadData: async () => { loaded = true; }, create() { if (!loaded) throw new Error('its data was never loaded'); return { meshes: [], apply() {} }; } });`);
  fs.writeFileSync(smartObjectsPath, JSON.stringify({ format: DESCRIPTOR_FORMAT, descriptors: { probe: { kind: 'belt', model: 'probe-belt' } } }));
  own.guide.drawn.push({ key: 'belt|probe', id: 'probe', kind: 'belt', descriptor: 'probe', initialState: 'start' });
  process.env['BUILDER_PLUGINS'] = plugin;
  analyzer(own, { ...A, unrelated: 'X' }, { smartObjectsPath }).prepare(ONE);
});

/** Runs the command on the small guide. What it says, and the files beside the inputs and in the folder for what may be thrown away. */
function command() {
  const own = world(), temp = folder();
  analyzer(own, A);
  process.env['MONOLITH_EPHEMERAL_DIR'] = temp;
  const given = ['--builder-root', camera.BUILDER_REPO, '--sequence', file(own, 'seq.json'), '--manifest', file(own, 'manifest.json'), '--glb', file(own, 'shared.glb'), '--decision', file(own, 'matrix.json'), '--smart-objects', file(own, 'absent.json'), '--config', 'kind=A', '--stage', 'one'];
  const under = (at: string) => fs.readdirSync(at, { recursive: true, withFileTypes: true }).filter(entry => entry.isFile()).map(entry => path.join(entry.parentPath, entry.name)).sort(), inputs = under(own.root);
  return { root: own.root, temp, left: (): string[] => { assert.deepEqual(under(own.root), inputs, 'nothing is written beside the inputs'); return under(temp); }, run: async (...flags: string[]) => {
    const said = ['', ''], heard = [process.stdout, process.stderr].map((stream, i) => mock.method(stream, 'write', (text: unknown) => { said[i] += String(text); return true; }));
    try { const code = await camera.main([...given, ...flags]); return { code, out: said[0] ?? '', errors: said[1] ?? '', verdict: (flags.includes('json') && code < 2 ? JSON.parse(said[0] ?? '') : {}) as Verdict }; } finally { for (const { mock: own } of heard) own.restore(); }
  } };
}
test('the command prints a short verdict and writes nothing', async () => {
  const { run, left, temp } = command(), { code, out, verdict } = await run('--format', 'json');
  assert.deepEqual([code, verdict.format, ['pass', 'fail'].includes(verdict.verdict), verdict.stages[0].stageId, verdict.full, out.length < 8192, /"parts"|"states"|"geometries"|"screenBox"/.test(out), left()], [0, camera.VERDICT_FORMAT, true, 'one', null, true, false, []]);
  process.env['MONOLITH_FULL_OUTPUT_CAP_MB'] = '0.001';
  await assert.rejects(run('--format', 'json'), /passed its \d+ MB cap/);
  assert.deepEqual([left(), fs.readdirSync(temp).filter(name => !name.startsWith('camera-frames-transport-'))], [[], []]);
});
test('the full report is one file in the folder for what may be thrown away, and stops at its cap', async () => {
  const { run, left, root } = command(), { code, verdict: { full } } = await run('--format', 'json', '--full'), [only = '', ...others] = left();
  assert.deepEqual([code, others, full?.path, full?.bytes, (read(fs.readFileSync(only, 'utf8')) as Report).format, /finite-json|compact|-frames\.json$/.test(only)], [0, [], only, fs.statSync(only).size, camera.FORMAT, false]);
  fs.rmSync(only);
  const outside = await run('--json-out', path.join(root, 'review.json')), capped = await run('--full', '--full-cap-mb', '0.001');
  assert.deepEqual([outside.code, capped.code, left()], [2, 2, []]);
  assert.match(outside.errors, /outside the ephemeral root/);
  assert.match(capped.errors, /passed its \d+ MB cap.*stopped and removed/);
});
test('the full report never goes into a store of joins', async () => {
  const { run, left, temp } = command(), store = path.join(temp, 'store'), history = path.join(store, '.state', 'example.history.jsonl');
  fs.mkdirSync(path.dirname(history), { recursive: true });
  fs.writeFileSync(history, '');
  process.env['JOINS_STORE_DIR'] = store;
  const named = await run('--json-out', path.join(store, 'example', '01.json'));
  delete process.env['JOINS_STORE_DIR'];
  const found = await run('--json-out', path.join(store, 'review.json'));
  assert.deepEqual([named.code, found.code, left()], [2, 2, [history]]);
  assert.match(named.errors, /join store JOINS_STORE_DIR/);
  assert.match(found.errors, /inside the join graph store/);
});
test('how small a part may look is measured on the stage the project names, or given, and else is not judged', async () => {
  const none = camera.analyze(analyzer(world(), A), ONE), { calibration: { available, stageId, legibilityFloor }, thresholds } = plain(none) as Report, verdict = camera.cameraVerdict(none);
  assert.deepEqual([available, stageId, legibilityFloor, thresholds.legibilityFloor, verdict.legibilityFloor, verdict.legibilityCalibrationAvailable], [false, null, null, null, null, false]);
  assert.match(camera.humanSummary(none), /legibility floor: unavailable/);
  for (const names of [{ legibilityStage: 'one' }, { calibration: { stageId: 'one' } }, { legibilityStage: 'First stage' }]) {
    const own = world();
    Object.assign(own.manifest, names);
    const report = camera.analyze(analyzer(own, A), ONE), { calibration } = plain(report) as Report, said = plain(camera.cameraVerdict(report)) as Verdict;
    assert.deepEqual([calibration.available, calibration.stageId, Number(calibration.legibilityFloor) > 0, said.legibilityCalibrationAvailable], [true, 'one', true, true]);
    assert.equal(said.legibilityFloor, calibration.legibilityFloor);
  }
  const { run } = command(), measured = await run('--legibility-stage', 'one', '--format', 'json'), strict = await run('--legibility-floor', '0.99', '--format', 'json', '--fail-on-findings'), both = await run('--legibility-floor', '0.01', '--legibility-stage', 'one');
  assert.deepEqual([measured.code, measured.verdict.legibilityCalibrationAvailable, Number(measured.verdict.legibilityFloor) > 0], [0, true, true]);
  assert.deepEqual([strict.code, strict.verdict.legibilityCalibrationAvailable, strict.verdict.legibilityFloor, Number(strict.verdict.findingCounts['mover-below-legibility-floor']) > 0], [1, true, 0.99, true]);
  assert.deepEqual([both.code, /cannot be combined/.test(both.errors)], [1, true]);
});
test('the verdict on a large guide stays short', () => {
  const builds = Array.from({ length: 168 }, (_, i) => i), finding = (i: number) => ({ kind: i % 3 ? 'mover-occluded' : 'mover-out-of-frame', configIds: builds, stageId: `stage_${String(i % 12)}`, stageStep: i % 40, stepKey: `step_${String(i % 400)}`, moverGroup: 'g', moverName: 'mover', boundary: i % 2 ? 'start' : 'finish', inFrameFraction: 0.5, occlusion: { meshConfirmed: true, rays: builds } });
  const findings = Array.from({ length: 20000 }, (_, i) => finding(i)), findingCounts = { 'mover-occluded': 13333, 'mover-out-of-frame': 6667 };
  const stages = Array.from({ length: 12 }, (_, s) => ({ stageId: `stage_${String(s)}`, stageLabel: `Stage ${String(s)}`, findingCounts, steps: Array.from({ length: 34 }, (_, k) => ({ stageStep: k + 1, stepKey: `step_${String(s * 34 + k)}`, configIds: [1, 2, 3], parts: { start: builds, finish: builds }, findings: findings.filter(own => own.stepKey === `step_${String(s * 34 + k)}`), camera: { distance: 100, frameWidthMm: 10, frameHeightMm: 8, zoom: 1 } })) }));
  const report = { configurations: builds, source: { dataset: 'big', sequenceRevision: 9 }, findings, stages, thresholds: {}, calibration: { legibilityFloor: 0.001 }, reuse: { fitRequests: 1, uniqueFits: 1 }, validationResiduals: [], cameraContract: { referenceFovDegrees: 35, aspectLabel: '16:9', aspect: 1.77, viewportFovDegrees: 35, fitMargin: 1.1 }, summary: { stages: 12, steps: 408, configuredCases: 408, configurationStepCount: 1224, findings: findings.length, findingCounts } };
  const text = dumps(camera.cameraVerdict(report)), says = camera.humanSummary(report), verdict = JSON.parse(text) as Verdict, [example] = verdict.examples;
  assert.deepEqual([text.length < 160 * 1024, says.length < 16 * 1024, verdict.examples.length, verdict.moreFindings, verdict.verdict, 'configIds' in example, example.configIdsCount, /more findings not listed/.test(says)], [true, true, 20, 19980, 'fail', false, 168, true]);
});
