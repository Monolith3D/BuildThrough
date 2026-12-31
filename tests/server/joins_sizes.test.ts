// Every size a project is offered in, played from the one guide (joins_sizes.support.ts).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import type { MatrixDimension } from '../../core/build-lanes.ts';
import type { Guide } from '../../core/guide.ts';
import { combinedMatrix, currentBuild, guideOf, setPartners } from '../../core/build-projects.js';
import { recipeSizer } from '../../core/recipe-sizer.js';
import * as sizing from '../../core/sizing.js';
import { forgetOpenGuide, openGuideOfBuild } from '../../core/open-guide.js';
import { setPairs } from '../../core/project-selector.js';
import { setProject } from '../../core/state-project.js';
import { GUIDE_STATE, setGuide } from '../../core/state-guide.js';
import { loadedProject } from '../../core/state-doubles.support.ts';
import { openBuild } from '../../server/joins/camera_check.ts';
import * as THREE from 'three';
import { setConfiguration } from '../../core/state-configuration.js';
import { setMatrix } from '../../core/state-matrix.js';
import { setModel } from '../../core/state-model.js';
import { must } from '../../server/checked.ts';
import { compileNow } from '../../server/joins/build.ts';
import { checkGraph } from '../../server/joins/check.ts';
import { compileGraph } from '../../server/joins/compile.ts';
import { emptyGraph, type Graph, normalizeJoin, type Problem, type SizedDistance } from '../../server/joins/model.ts';
import { loadProject, registryRow, sizeRanges, type Sample, sameSample, sizeRecipeFile } from '../../server/joins/project.ts';
import { arrivalProblems } from '../../server/joins/played_arrivals.ts';
import { buildModel } from '../../server/joins/resolve.ts';
import { atSize, everyBuild, readSizeRecipe, Sizes } from '../../server/joins/sizes.ts';
import { PROJECTS_ENV, configureProjects } from '../../server/project_files.ts';
import { blocking, box, design, graphOf, type Json, modelOf, type Part, place, root } from './joins_boxes.support.ts';
import './enclosure_fixture.support.ts';
import { readAlike, type Size, sizedGuide, withSizes } from './joins_sizes.support.ts';

const store = root + '-sizes';
after(() => { fs.rmSync(store, { recursive: true, force: true }); });
Object.assign(process.env, { JOINS_STORE_DIR: store, MONOLITH_STUDIO_STATE_ROOT: path.join(store, 'state'), MONOLITH_STUDIO_REVISION_DIR: path.join(store, 'project-revisions'), JOINS_SEQUENCE_DIR: path.join(store, 'written') });
const { fixtureHandle } = await import('./joins_fixture.ts');
const enclosure = await loadProject('enclosure');
const enclosed = (joins: Json[]): Graph => { const graph = emptyGraph('enclosure'), problems: Problem[] = []; graph.joins = joins.map(join => must(normalizeJoin(join, problems), 'join')); assert.deepEqual(problems, []); return graph; };

// Corners prepared on the bench, one taught and the others its copies, fitted to a rear panel that goes onto the frame.
const rear = (chaptered: boolean): Json[] => ([
  ['Fit', { id: 'frame', verb: 'reference', parts: [{ name: 'HFSB5-2020-*', in: '*_Frame' }] }],
  ['Prepare', { id: 'prep_rear', base: { part: { name: '[a]_gusset_x12', in: '*_Back' } }, inputs: [{ part: { name: 'M3_Threaded_Insert', in: ['*Gusset_Unit*', '*_Back'] }, how: place('axis', 20), together: true }] }],
  ['Assemble', { id: 'rear', base: { part: { name: '*_back_sheet' } }, inputs: [{ result: 'prep_rear', how: place('-y', 100) }] }],
  ['Fit', { id: 'fit_rear', base: { result: 'frame' }, inputs: [{ result: 'rear', how: place('+y', 100) }] }],
] as [string, Json][]).map(([chapter, join]) => ({ ...join, ...(chaptered ? { chapter } : {}) }));

for (const chaptered of [true, false]) test(`the enclosure ${chaptered ? 'in chapters' : 'without chapters'} reads at any size as the compiler makes it there`, async () => {
  const sized = await sizedGuide(enclosure, enclosed(rear(chaptered)));
  assert.deepEqual(sized.made.errors, []);
  const builds = sized.model.samples.map(sm => sm.sample).filter((sample, i, all) => all.findIndex(own => own.family === sample.family) === i);
  assert.equal(builds.length, 2);
  for (const { label } of builds) for (const [size, tolerance] of [[{ build_x: 600, build_y: 400, build_z: 300 }, 2e-3], [{ build_x: 332, build_y: 332, build_z: 332 }, 0.5]] as [Size, number][]) assert.ok(readAlike(sized.at(size, label), await sized.compiled(size, label), tolerance) > 10);
});

test('a single build with no choices compiles and checks every offered size', () => {
  const project = withSizes(design([box('post', 'Post', 0, 0), box('cap', 'Cap', 0, 20)], [{ params: {}, parts: ['post', 'cap'] }]), {
    axis: 'build', families: { ALL: { tree: 'T', size: { height: 100 } } },
    stretch: { box: { ALL: { min: [-10, -10, 0], max: [10, 10, 100] } }, hold: { x: 'mid', y: 'mid', z: 'min' }, grow: { z: { height: 1 } } },
    parts: { ALL: { cap: { x: 'mid', y: 'mid', z: 'max' } } },
  }, { height: [100, 200] });
  const sample = must(project.samples[0], 'the only build');
  sample.params = {};
  assert.deepEqual(everyBuild(project).map(sample => sample.params), [{}, { height: 100 }, { height: 200 }]);
  const sizes = must(Sizes.of(modelOf(project, [{ id: 'fit', base: { part: 'post' }, inputs: [{ part: 'cap', how: place('+z', 40) }] }])), 'sizes');
  assert.deepEqual(sizes.grid, { height: [100, 200] });
  assert.deepEqual(sizes.of(sample)?.at.map(model => model.samples[0]?.sample.seat('cap')?.center[2]), [20, 120]);
});

test('a build without its optional rest compiles at every offered size as it does at its own', () => {
  const parts = [box('base', 'Base', 0, 0, [60, 60, 10]), box('lid', 'Lid', 0, 10, [60, 60, 10]), box('cap', 'Cap', 0, 20)], kinds = { adapter: ['base', 'lid', 'cap'], direct: ['lid', 'cap'] };
  const each = <T>(of: (ids: string[]) => T): Record<string, T> => Object.fromEntries(Object.entries(kinds).map(([kind, ids]) => [kind, of(ids)]));
  const project = withSizes(design(parts, Object.entries(kinds).map(([mount, ids]) => ({ params: { mount }, parts: ids }))), {
    axis: 'mount', families: each(() => ({ tree: 'T', size: { height: 100 } })),
    stretch: { box: each(() => ({ min: [-30, -30, -5], max: [30, 30, 95] })), hold: { x: 'mid', y: 'mid', z: 'min' }, grow: { z: { height: 1 } } },
    parts: each(ids => Object.fromEntries(ids.map(id => [id, { x: 'mid', y: 'mid', z: 'min' }]))),
  } as never, { height: [100, 200] });
  const lid: Json = { id: 'lid', base: { part: 'lid' }, inputs: [{ part: 'cap', how: place('+z', 40) }] }, install = (input: Json): Json => ({ id: 'install', base: { result: 'rest' }, inputs: [{ ...input, how: place('+z', 100) }] });
  const errors = (joins: Json[]): string[] => { const model = modelOf(project, joins); return compileGraph(model, Sizes.of(model)).errors.map(p => `${p.code} ${p.join}`); };
  for (const rest of [[{ id: 'rest', verb: 'given' }], []]) assert.deepEqual(errors([...rest, lid, install({ result: 'lid' })]), []);
  assert.ok(blocking(modelOf(project, [{ id: 'rest', verb: 'given' }, lid])).includes('REST_EMPTY rest'), 'a rest nothing is installed on anywhere is still named');
});

test('a build made again at its own size is that build, and at another size another', async () => {
  const recipe = must(readSizeRecipe(enclosure), 'the size recipe');
  for (const own of enclosure.checkSamples.values()) {
    const dims = Object.keys(must(recipe.families[String(own.params[recipe.axis])], own.label).size), again = atSize(enclosure, recipe, own, Object.fromEntries(dims.map(dim => [dim, Number(own.params[dim])]))), other = atSize(enclosure, recipe, own, { build_x: 600, build_y: 400, build_z: 300 });
    assert.deepEqual([again !== own, sameSample(again, own), sameSample(other, own)], [true, true, false]);
  }
});

// Cross rails that are all alike at the stored sizes. At 250x300x250 two of them are longer.
const crossRails: Json[] = [{ id: 'horizontal', chapter: 'Prepare', base: { part: { name: '*mm_cross_rail_x8' } }, inputs: [{ part: { name: 'latch_pin_x60', in: '*Cross_Rail_Unit*' }, how: place('part:+z', 20) }] }, { id: 'install_horizontal', chapter: 'Assemble', base: { result: 'rest' }, inputs: [{ result: 'horizontal', how: place('+y', 100) }] }];

test('a size at which equal units differ, so that each kind needs its own step, is named', async () => {
  const sized = await sizedGuide(enclosure, enclosed(crossRails)), size = { build_x: 250, build_y: 300, build_z: 250 };
  assert.deepEqual([sized.at(size), await sized.compiled(size)].map(guide => guide.pages.filter(page => page.id.startsWith('js_horizontal')).length), [2, 3]);
  assert.ok(sized.made.errors.some(p => p.code === 'SIZE_CHANGES_STEP' && p.join === 'horizontal'), 'nothing is said about it');
});

test('copies keep their distance at every size, also when each build has parts of its own', async () => {
  const kinds = ['A', 'B'], each = <T>(of: (kind: string) => T): Record<string, T> => Object.fromEntries(kinds.map(kind => [kind, of(kind)]));
  const parts = kinds.flatMap(kind => [0, 1].flatMap((n): Part[] => [{ id: `rail${kind}${n}`, name: 'Rail', at: [0, n * 200, 0], size: [100, 20, 10] }, { id: `pin${kind}${n}`, name: 'Pin', at: [0, n * 200, 8], size: [4, 4, 4] }]));
  const project = withSizes(design(parts, kinds.map(kind => ({ params: { kind }, parts: parts.map(({ id }) => id).filter(id => id.includes(kind)) }))), {
    axis: 'kind', families: each(() => ({ tree: 'T', size: { build_x: 250 } })), stretch: { box: each(() => ({ min: [-50, -10, -5], max: [50, 210, 10] })), hold: { x: 'mid', y: 'mid', z: 'min' }, grow: { x: { build_x: 1 } } },
    parts: each(kind => Object.fromEntries([0, 1].flatMap(n => [[`rail${kind}${n}`, { x: ['min', 'max'], y: 'min', z: 'min' }], [`pin${kind}${n}`, { x: 'mid', y: 'min', z: 'min' }]])) as Json),
  } as never, { build_x: [250, 600] });
  const sized = await sizedGuide(project, graphOf([{ id: 'fit', chapter: 'Bench', base: { part: { name: 'Rail' } }, inputs: [{ part: { name: 'Pin' }, how: place('+z', 15) }] }], { fit: { title: 'Fit the pin', copies: 'Fit the other pin' } })), size = { build_x: 600 };
  assert.deepEqual([sized.made.guide.copies.length, sized.made.guide.copies.every(copy => copy.by?.length)], [1, true]);
  for (const label of kinds) assert.ok(readAlike(sized.at(size, label), await sized.compiled(size, label), 1e-3) > 4);
});

test('building a project writes one guide that carries its sizes', async () => {
  let rev = 0;
  const write = async (op: Json): Promise<void> => { const answer = await fixtureHandle({ dataset: 'enclosure', expectedRev: rev, ...op } as never) as Json; assert.equal(answer['ok'], true, JSON.stringify(answer['problems'])); rev = answer['rev'] as number; };
  for (const join of crossRails) await write({ op: 'add', join });
  await write({ op: 'build' });
  const written = JSON.parse(fs.readFileSync(path.join(store, 'written', 'enclosure.json'), 'utf8')) as Guide;
  assert.deepEqual([written.rev, Object.keys(written.sizes?.grid ?? {})], [rev, ['build_x', 'build_y', 'build_z']]);
  const gate = await fixtureHandle({ op: 'gate', dataset: 'enclosure' }) as unknown as { admitted: boolean; findings: { byCode: Record<string, number> } };
  assert.deepEqual([gate.admitted, gate.findings.byCode['SIZE_CHANGES_STEP']], [false, 1], 'the gate judges the guide at every size');
});

// A plate and a motor whose lead screw grows with the build, twice, and a top plate that moves up with it.
const tall = { size: 'build_z', plus: 160, least: 410 }, from = (part: string, how: Json = {}): Json => ({ part: { occ: [part] }, how: { kind: 'place', dir: '-z', distance: tall, ...how } });
const onPlate = (...inputs: Json[]): Json => ({ id: 'install', chapter: 'Fit', base: { part: 'plate' }, inputs });
const intoFrame = (joined: Json, more: Json = {}): Json[] => [{ ...joined, id: 'unit', chapter: 'Prepare', ...more }, { id: 'install', chapter: 'Fit', base: { part: 'frame' }, inputs: [{ result: 'unit', how: place('-z', 80) }] }];
const clip = { part: 'clip', how: place('+z', 30) }, upsideDown = { unit: { camera: { view: 'BOTTOM' } }, install: { camera: { view: 'BOTTOM' } } };
for (const [name, joins, steps] of [
  ['a loose part', [onPlate(from('motor'), clip)]],
  ['a slide', [onPlate(from('motor', { kind: 'slide' }), clip)]],
  ['a vector', [onPlate(from('motor', { dir: [1, 0, -2] }))]],
  ['a supplied assembly', [onPlate({ part: { occ: ['motor'], supplied: [{ name: 'Lead' }] }, how: { kind: 'place', dir: '-z', distance: tall } })]],
  ['two parts taught together', [onPlate(from('motor'), clip)], { install: { teaching: { batches: [[0, 1]] } } }],
  ['copies', [{ ...onPlate(), base: { part: { name: 'Plate' } }, inputs: [{ ...from('motor'), part: { name: 'Motor' } }] }]],
  ['copies made on the bench', intoFrame({ base: { part: { name: 'Plate' } }, inputs: [{ ...from('motor'), part: { name: 'Motor' } }] })],
  ['a base that lies turned on the bench', intoFrame(onPlate(from('motor')), { rests: { face: 'TOP', reason: 'the plate lies on its top' } }), upsideDown],
  ['a part whose own place moves with the size', [{ ...onPlate(from('hook')), base: { part: 'top' } }]],
  ['a step with a second sized part', [onPlate(from('motor')), { id: 'next', chapter: 'Fit', base: { result: 'install' }, inputs: [from('lead', { distance: { size: 'build_z', times: 2, plus: 10 } }), clip] }]],
] as [string, Json[], Json?][]) test(`a distance that follows a size reads between two steps of the grid as made there: ${name}`, async () => {
  const parts = [box('plate', 'Plate', 0, 0, [60, 60, 10]), box('motor', 'Motor', 0, -30), box('lead', 'Lead', 0, -50, [8, 8, 30]), box('plate2', 'Plate', 200, 0, [60, 60, 10]), box('motor2', 'Motor', 200, -30), box('top', 'Top', 0, 500, [60, 60, 10]), box('hook', 'Hook', 0, 480), box('clip', 'Clip', 20, 10), box('frame', 'Frame', 0, 60, [200, 20, 20])];
  const project = withSizes(design(parts, [{ params: {}, parts: parts.map(({ id }) => id) }]), {
    axis: 'build', families: { ALL: { tree: 'T', size: { build_z: 250 } } },
    stretch: { box: { ALL: { min: [-30, -30, -40], max: [30, 30, 220] } }, hold: { x: 'mid', y: 'mid', z: 'min' }, grow: { z: { build_z: 1 } } },
    parts: { ALL: { lead: { x: 'mid', y: 'mid', z: ['min', 'max'] } } },
  }, { build_z: [150, 600] });
  must(project.space.dimensions[0], 'the height').step = 50;
  must(project.samples[0], 'the build').sizes = sizeRanges(project.space.dimensions, { build_z: 250 }, {});
  const sized = await sizedGuide(project, graphOf(joins, steps)), plain = await sizedGuide(project, graphOf(JSON.parse(JSON.stringify(joins).replaceAll(JSON.stringify(tall), '410')) as Json[], steps));
  assert.deepEqual(sized.made.errors, []);
  for (const build_z of [150, 225, 249, 250, 263, 437, 575, 600]) assert.ok(readAlike(sized.at({ build_z }), await sized.compiled({ build_z }), 1e-3) > 4, `${build_z} mm`);
  assert.throws(() => readAlike(sized.at({ build_z: 437 }), plain.at({ build_z: 437 }), 1e-3), 'a distance that is a number starts elsewhere');
  const wrong = ({ made: { guide, pages } }: typeof sized) => arrivalProblems(guide, project, everyBuild(project), new Map([...pages].map(([page, { join }]) => [page, join])));
  assert.deepEqual(wrong(sized), wrong(plain), 'the arrival check plays the longer way too');
});

const reference = { build_x: 250, build_y: 250, build_z: 250 };
/** Where a point of a part is in the Builder's scene, at the size the reader has chosen. */
function inScene(project: ReturnType<typeof design>): (size: Size) => ReturnType<typeof sizing.spotAtSize> {
  setMatrix('MAT', { axes: [{ id: 'size', values: [{ code: 'one', default: true }] }], rows: [], dimensions: project.space.dimensions } as never);
  setModel('registry', new Map([...project.occ].map(([id, { box: { min, max }, world, name }]) => {
    const shape = new THREE.BoxGeometry(...max.map((v, i) => v - (min[i] ?? 0)) as [number, number, number]);
    return [`occ|${id}`, { meshes: [], shapes: [shape], name, occId: id, m: world.flat().map((v, i) => [3, 7, 11].includes(i) ? v / 10 : v) }];
  })) as never);
  setConfiguration('treeCfg', { size: 'one' });
  setMatrix('SIZES', { sizer: recipeSizer, doc: must(readSizeRecipe(project), 'the size recipe') });
  return size => { setConfiguration('cfgSize', { ...size }); const build = currentBuild(), own = guideOf(build); return sizing.spotAtSize(own, sizing.atSize(build, own, 'pages')); };
}

// A plate that stretches along x, held turned about a point a quarter of the way along it.
const plate = (): ReturnType<typeof design> => withSizes(design([{ id: 'plate', name: 'plate', at: [125, 100, 21], size: [250, 100, 2] }, { id: 'post', name: 'post', at: [-195, -195, 215], size: [20, 20, 430] }, { id: 'rail', name: 'rail', at: [0, -195, 10], size: [370, 20, 20] }]), {
  axis: 'size', families: { one: { tree: 'T', size: reference } }, stretch: { box: { one: { min: [-205, -205, 0], max: [185, -185, 430] } }, hold: { x: 'mid', y: 'mid', z: 'min' }, grow: { x: { build_x: 1 }, z: { build_z: 1 } } },
  parts: { one: { plate: { x: ['min', 'max'], y: 'mid', z: 'min' }, post: { x: 'min', y: 'min', z: ['min', 'max'] }, rail: { x: ['min', 'max'], y: 'min', z: 'min' } } } } as never, { build_x: [250, 600] });
const turned = { axis: '+y', angle: 90, pivot: { part: { occ: ['plate'] }, at: [0.25, 0.5, 0] } };

for (const [name, joins] of [
  ['held in its working frame', [{ id: 'sheet', verb: 'given', parts: ['plate'], chapter: 'Bench', workingFrame: turned }, { id: 'move', verb: 'actuate', base: { result: 'sheet' }, motion: { kind: 'translate', dir: '+y', distance: 10 }, returns: true, chapter: 'Bench' }]],
  ['turned in line on its way in', [{ id: 'align', chapter: 'Fit', base: { part: 'rail' }, inputs: [{ part: 'plate', how: place('+z', 1000, { align: turned }) }] }]],
] as [string, Json[]][]) test(`a plate ${name} turns about the same point of itself at every size, in the scene too`, async () => {
  const project = plate(), sized = await sizedGuide(project, graphOf(joins)), spotAt = inScene(project), before = sized.at(reference);
  assert.deepEqual(sized.made.errors, []);
  for (const build_x of [600, 425, 250]) {
    const size = { ...reference, build_x }, wanted = await sized.compiled(size);
    for (const spot of [undefined, spotAt(size)]) assert.ok(readAlike(sized.at(size, undefined, spot), wanted, 2e-3) > 0);
  }
  assert.ok(before.pages.some(page => page.start('occ|plate').turn));
  readAlike(sized.at(reference), before, 0);
});

// Four rails that stretch along x and y, each with an insert, the first taught and the others its copies.
const railParts = Array.from({ length: 4 }, (_, i): Part[] => [{ id: `rail${i}`, name: 'Rail', at: [i * 1000, 0, 0], size: [100, 40, 10] }, { id: `insert${i}`, name: 'Insert', at: [i * 1000, 0, 6], size: [4, 4, 2] }]).flat();
const rails = (): ReturnType<typeof design> => withSizes(design([...railParts, box('frame', 'Frame', 0, 0, [100, 40, 10]), { id: 'frame_back', name: 'Frame', at: [0, 400, 0], size: [100, 40, 10] }]), {
  axis: 'size', families: { one: { tree: 'T', size: reference } }, stretch: { box: { one: { min: [-50, -20, -5], max: [50, 420, 5] } }, hold: { x: 'mid', y: 'mid', z: 'min' }, grow: { x: { build_x: 1 }, y: { build_y: 1 } } },
  parts: { one: { ...Object.fromEntries(railParts.map(({ id }) => [id, id.startsWith('rail') ? { x: ['min', 'max'], y: ['min', 'max'], z: 'min' } : { x: 'mid', y: 'mid', z: 'min' }])), frame: { x: ['min', 'max'], y: 'min', z: 'min' }, frame_back: { x: ['min', 'max'], y: 'max', z: 'min' } } } } as never, { build_x: [250, 600], build_y: [250, 600] });
const everySize = [reference, { ...reference, build_x: 600 }, { ...reference, build_y: 600 }, { ...reference, build_x: 600, build_y: 600 }, { ...reference, build_x: 425, build_y: 425 }];

for (const chaptered of [true, false]) test(`the copies of a unit that grows stand further apart at each size, ${chaptered ? 'in chapters' : 'without chapters'}`, async () => {
  const sized = await sizedGuide(rails(), graphOf([{ id: 'prep', base: { part: { name: 'Rail' } }, inputs: [{ part: { name: 'Insert' }, how: place('+z', 10) }], ...(chaptered ? { chapter: 'Prepare' } : {}) }, { id: 'install', base: { part: { occ: ['frame'] } }, inputs: [{ result: 'prep', how: place('-y', 30) }], ...(chaptered ? { chapter: 'Assemble' } : {}) }]));
  assert.deepEqual(sized.made.errors, []);
  const copy = must(sized.made.guide.copies[0], 'the copies'), shifts = everySize.map(size => sized.at(size).copyShift(copy).map(shift => shift ? Math.hypot(...shift) : 0));
  assert.ok((copy.columns ?? 0) > 0);
  assert.deepEqual(shifts.map(own => own.map(Math.round)), [[0, 0], [0, 350], [350, 0], [350, 350], [175, 175]], 'the rows lie along the rails, the columns across them');
  for (const size of everySize) readAlike(sized.at(size), await sized.compiled(size), 1e-3);
});

test('a compile kept for the next build is made again once the sizes of the project have changed', async () => {
  const project = rails(), graph = graphOf([{ id: 'prep', chapter: 'Bench', base: { part: { name: 'Rail' } }, inputs: [{ part: { name: 'Insert' }, how: place('+z', 10) }] }]), file = must(sizeRecipeFile(registryRow('boxes'), root), 'the size recipe'), compile = async (): Promise<Guide> => (compileNow(project, graph, {}, { untitled: 'allow', keep: true, sizes: true })).made.guide;
  const first = await compile(), recipe = JSON.parse(fs.readFileSync(file, 'utf8')) as { stretch: { grow: { x: { build_x: number } } } };
  assert.equal(await compile(), first);
  recipe.stretch.grow.x.build_x = 2;
  fs.writeFileSync(file, JSON.stringify(recipe));
  assert.notDeepEqual((await compile()).sizes, first.sizes);
});

test('pieces that go in together are judged at every size the project is offered in', async () => {
  const project = withSizes(design([box('floor', 'floor', 0, -20, [800, 200, 20]), box('plate', 'plate', 0, 0, [250, 100, 10]), box('block', 'block', 200, 10)]), {
    axis: 'size', families: { one: { tree: 'T', size: { build_x: 250 } } }, stretch: { box: { one: { min: [-125, -50, -5], max: [125, 50, 5] } }, hold: { x: 'mid', y: 'mid', z: 'min' }, grow: { x: { build_x: 1 } } }, parts: { one: { plate: { x: ['min', 'max'], y: 'mid', z: 'min' } } } } as never, { build_x: [250, 600] });
  const { made } = await sizedGuide(project, graphOf([{ id: 'load', chapter: 'Bench', base: { part: { occ: ['floor'] } }, inputs: [{ part: { occ: ['plate'] }, how: place('+z', 40) }, { part: { occ: ['block'] }, how: place('+z', 40) }] }], { load: { teaching: { batches: [[0], [1]], concurrent: [[0, 1]] } } })), wrong = (builds: typeof project.samples) => arrivalProblems(made.guide, project, builds, new Map()).map(({ code, sample }) => [code, sample]);
  assert.deepEqual([wrong(project.samples), wrong(everyBuild(project))], [[], [['GOES_IN_TOGETHER', 'one at 600']]], 'side by side at the size of the CAD, one over the other at 600');
});

test('temporary tools at fixed places need no shift at any size', async () => {
  for (const occ of [['insert0'], ['insert0', 'insert1']]) {
    const sized = await sizedGuide(rails(), graphOf([{ id: 'guide', verb: 'tool', base: { part: { occ: ['rail0'] } }, inputs: [{ part: { occ }, how: place('-z', 40) }] }, { id: 'push', base: { result: 'guide' }, inputs: [{ part: { occ }, how: place('+z', 25) }] }]));
    assert.deepEqual([sized.made.errors, sized.made.guide.copies.map(copy => copy.by)], [[], occ.map(() => undefined)]);
    for (const size of everySize) readAlike(sized.at(size), await sized.compiled(size), 1e-3);
  }
});

test('each option is one build at the size its CAD is drawn at, without what the decision matrix leaves out', async () => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'sized-build-')), known = process.env[PROJECTS_ENV], dataset = 'sized-build';
  const write = (file: string, text: string): void => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); }, own = (file: string, doc: unknown): void => { write(path.join(folder, file), JSON.stringify(doc)); };
  const axes = [{ id: 'mode', values: [{ code: 'A' }, { code: 'B' }] }], dimensions = [{ id: 'len', min: 100, max: 200, step: 100, default: 100 }];
  const project = (sizes?: string): void => { own('project.json', { format: 'builder-project-v1', id: dataset, registry: { label: 'Sized', sizes }, settings: {} }); configureProjects([folder]); };
  try {
    own('model/manifest.json', { all: { parts: ['A', 'B'].map(mode => ({ occId: 'part_' + mode, name: 'Part', comp: 'Part', geomId: 'geo', path: `Tree_${mode}:1+Part:1`, m: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1] })) } });
    own('model/derived/bbox_index.json', { geometries: { geo: { bounds: [[0, 0, 0], [10, 10, 10]] } } });
    own('model/decision_matrix.json', { version: 1, sections: [{ id: 's', label: 'S' }], axes, dimensions, rows: ['A', 'B'].map(mode => ({ id: mode, section: 's', kind: 'part', occurrences: ['part_' + mode], ...(mode === 'A' && { smartObjects: ['belt|loop'] }), cells: { mode: { [mode]: 'need' } } })) });
    own('model/size_recipe.json', { axis: 'mode', families: { A: { size: { len: 100 } }, B: { size: { len: 200 } } } });
    const drawn = async (): Promise<unknown[]> => (await loadProject(dataset)).samples.map(({ key, without }) => [key, [...without ?? []]]);
    const ranges = async (): Promise<number[][]> => (await loadProject(dataset)).samples.map(({ sizes = {} }) => Object.values(sizes).flatMap(({ written, lowest, highest }) => [written, lowest, highest]));
    project('size_recipe.json');
    assert.deepEqual([await drawn(), await ranges()], [[['len=100,mode=A', []], ['len=200,mode=B', ['belt|loop']]], [[100, 100, 200], [200, 100, 200]]]);
    project();
    assert.deepEqual(await drawn(), [['len=100,mode=A', []], ['len=100,mode=B', ['belt|loop']]], 'a recipe the project does not name has no say');
    assert.deepEqual(await ranges(), [[], []], 'and then no distance can follow a size');
    project('size_recipe.json');
    own('model/decision_matrix.json', { version: 1, axes: [], dimensions, sections: [], rows: [] });
    own('model/size_recipe.json', { axis: 'build', families: { ALL: { size: { len: 200 } } } });
    assert.deepEqual(await drawn(), [['len=200', []]], 'without a choice the sole ALL family still overrides the matrix default');
    own('model/custom_recipe.json', { format: 'monolith-size-recipe-v1', axis: 'build', families: { ALL: { size: { len: 200 } } } });
    project('custom_recipe.json');
    assert.equal(sizeRecipeFile(registryRow(dataset), folder), path.join(folder, 'model/custom_recipe.json'), 'a project sizing file in the size-recipe format still feeds guide sizing');
    own('model/custom_other.json', { schema: 1 });
    project('custom_other.json');
    assert.equal(sizeRecipeFile(registryRow(dataset), folder), null, 'a sizing file in another format is not read as a size recipe');
    write(path.join(folder, 'model/custom_broken.json'), '{not json');
    project('custom_broken.json');
    assert.throws(() => sizeRecipeFile(registryRow(dataset), folder), SyntaxError, 'a custom sizing file with broken JSON fails loudly');
    project('size_recipe.json');
    fs.rmSync(path.join(folder, 'model/size_recipe.json'));
    await assert.rejects(drawn(), /size_recipe\.json is missing, and the project names it for its sizes/);
  } finally {
    if (known === undefined) Reflect.deleteProperty(process.env, PROJECTS_ENV); else process.env[PROJECTS_ENV] = known;
    fs.rmSync(folder, { recursive: true, force: true });
  }
});

// A motor that goes in from below, further out the taller the build is, in each family at the size its CAD is drawn at.
type Range = Partial<MatrixDimension> & { min: number; max: number; step: number };
const lift = (drawn: Record<string, Size>, ranges: Record<string, Range>): ReturnType<typeof design> => {
  const kinds = Object.keys(drawn), each = <T>(of: T): Record<string, T> => Object.fromEntries(kinds.map(kind => [kind, of]));
  const project = withSizes(design([box('plate', 'Plate', 0, 0, [60, 60, 10]), box('motor', 'Motor', 0, -30)], kinds.map(size => ({ params: { size }, parts: ['plate', 'motor'] }))), {
    axis: 'size', families: Object.fromEntries(kinds.map(kind => [kind, { tree: 'T', size: drawn[kind] as Size }])), stretch: { box: each({ min: [-30, -30, -40], max: [30, 30, 400] }), hold: { x: 'mid', y: 'mid', z: 'min' }, grow: { z: { build_z: 1 } } }, parts: each({}),
  } as never, {});
  const dimensions = Object.entries(ranges).map(([id, range]) => ({ id, ...range, default: range.min }));
  project.space.dimensions = dimensions;
  for (const sample of project.samples) { const size = String(sample.params['size']); sample.sizes = sizeRanges(dimensions, { ...drawn[size] }, { size }); }
  return project;
};
const goesIn = (distance: Json | number, how: Json = {}): Json => ({ id: 'install', chapter: 'Fit', base: { part: 'plate' }, inputs: [{ part: 'motor', how: { kind: 'place', dir: '-z', distance, ...how } }] });
const startOf = (guide: ReturnType<typeof openBuild>): number => Math.round(-must(guide.pages.find(page => page.movesOf('occ|motor').length), 'the page').start('occ|motor').at[2] * 1000) / 1000;
/** Opens a guide as the Builder does once a reader has typed a size, alone or combined with another project. */
function inBuilder(project: ReturnType<typeof design>, guide: Guide, code: string, partner?: Parameters<typeof loadedProject>[1]): (size: Size) => number {
  setModel('registry', new Map([...project.occ].map(([id, { name }]) => ['occ|' + id, { meshes: [], name, occId: id }])) as never);
  const own = { axes: [{ id: 'size', values: project.samples.map(({ params }, i) => ({ code: params['size'], default: i === 0 })) }], rows: [], dimensions: project.space.dimensions } as never;
  setMatrix('SIZES', { sizer: recipeSizer, doc: must(readSizeRecipe(project), 'the size recipe') });
  setModel('BUILD', null);
  setProject('projKey', 'boxes');
  setPairs(partner ? [{ projects: ['boxes', 'other'], rows: [] }] : []);
  setPartners(partner ? [loadedProject('other', partner)] : []);
  const MAT = combinedMatrix(own);
  setMatrix('MAT', MAT);
  setConfiguration('treeCfg', { [must(MAT.axes[0], 'the choice').id]: code });
  setGuide('GUIDE', guide);
  return size => { setConfiguration('cfgSize', { ...size }); forgetOpenGuide(); openGuideOfBuild(); return startOf(must(GUIDE_STATE.OPEN, 'the open guide')); };
}
const height = { min: 150, max: 600, step: 50 };

for (const [name, range, distance, typed] of [
  ['is free and longer from the written size on', height, tall, [150, 249, 250, 251, 300, 437, 587, 600]],
  ['stays under a snapped highest size', { min: 150, max: 625, step: 50, snap: true }, { size: 'build_z', times: -1, plus: 625 }, [150, 250, 400, 600]],
  ['is capped by a rule of this choice', { ...height, bounds: [{ when: { size: ['one'] }, max: 500 }] }, { size: 'build_z', times: -1, plus: 550 }, [150, 250, 333, 500]],
] as [string, Range, Json, number[]][]) test(`a start that follows a size ${name}: one start in the Builder, in the checks and made at that size`, async () => {
  const project = lift({ one: { build_z: 250 } }, { build_z: range }), sized = await sizedGuide(project, graphOf([goesIn(distance)])), inPlace = inBuilder(project, sized.made.guide, 'one'), recipe = must(readSizeRecipe(project), 'the size recipe'), sample = must(project.samples[0], 'the build');
  const { times = 1, plus = 0, least = 0 } = distance as unknown as SizedDistance, wanted = (z: number): number => Math.max(least, plus + times * z), checked = (own: Sample): number => startOf(openBuild(sized.made.guide, { sample: own } as never));
  const steps = Array.from({ length: 10 }, (_, n) => 150 + 50 * n);
  assert.deepEqual([sized.made.errors, sized.made.guide.sizes?.grid], [[], { build_z: steps }], 'the grid holds the steps and nothing else');
  for (const build_z of typed) assert.deepEqual([inPlace({ build_z }), checked(atSize(project, recipe, sample, { build_z })), startOf(await sized.compiled({ build_z }))], Array(3).fill(wanted(build_z)), `${build_z} mm`);
  const reached = everyBuild(project).filter(({ params }) => Number(params['build_z']) <= Math.max(...typed));
  assert.deepEqual(reached.map(checked), reached.map(({ params }) => wanted(Number(params['build_z']))), 'every build the arrival check plays');
  assert.deepEqual(new Set(reached.map(({ params }) => params['build_z'])), new Set(steps.filter(z => z <= Math.max(...typed))), 'which are all the points of the grid');
});

test('two sizes at once each keep their own, families drawn at different sizes too', async () => {
  const project = lift({ low: { build_z: 250, build_x: 200 }, high: { build_z: 300, build_x: 200 } }, { build_z: { min: 250, max: 350, step: 50 }, build_x: { min: 100, max: 300, step: 100 } });
  for (const [distance, of] of [[{ size: 'build_x', times: 2 }, (size: Size) => 2 * must(size['build_x'], 'x')], [{ size: 'build_z', plus: 160 }, (size: Size) => must(size['build_z'], 'z') + 160]] as [Json, (size: Size) => number][]) {
    const sized = await sizedGuide(project, graphOf([goesIn(distance)]));
    assert.deepEqual(sized.made.errors, []);
    for (const { params, label } of project.samples) for (const size of [{ build_z: 250, build_x: 200 }, { build_z: 300, build_x: 300 }, { build_z: 333, build_x: 111 }, { build_z: 350, build_x: 100 }])
      assert.deepEqual([inBuilder(project, sized.made.guide, String(params['size']))(size), startOf(await sized.compiled(size, label))], [of(size), of(size)], `${label} at ${JSON.stringify(size)}`);
  }
});

test('a build combined with another project starts as far out as alone', async () => {
  const project = lift({ one: { build_z: 250 } }, { build_z: height }), { made } = await sizedGuide(project, graphOf([goesIn(tall)])), open = inBuilder(project, made.guide, 'one', { matrix: { axes: [], rows: [], dimensions: [{ id: 'build_z', min: 175, max: 700, step: 50, default: 175, snap: true }] } } as never);
  assert.deepEqual([150, 275, 425, 587, 700].map(build_z => open({ build_z })), [410, 435, 585, 735, 735], 'on the steps both have');
});

test('a distance follows only a size of this build, never on a path, and only where the grid holds it exactly', () => {
  const said = (own: ReturnType<typeof design>, distance: Json, how: Json = {}): string[] => { const { problems, samples } = modelOf(own, [goesIn(distance, how)]); return [...problems, ...samples.flatMap(sm => sm.problems)].filter(p => !p.warning).map(({ code, join, message }) => `${code} ${join}: ${message}`); };
  const project = lift({ one: { build_z: 250 } }, { build_z: height });
  assert.deepEqual(said(project, tall), []);
  for (const [range, written, distance, why] of [
    [{ min: 250, max: 300, step: 50 }, 275, { size: 'build_z', plus: 160, least: 435 }, '275, the size the CAD is drawn at,'], [{ min: 150, max: 625, step: 50 }, 250, tall, '625, the highest size,'],
    [height, 250, { ...tall, least: 430 }, '270, where least begins,'], [{ min: 250, max: 300, step: 50 }, 250, { size: 'build_z', times: 0.24, plus: -39, least: 27 }, '275, where least begins,'],
    [{ ...height, bounds: [{ when: { size: ['one'] }, max: 580 }] }, 250, tall, '580, the highest size,'], [{ ...height, bounds: [{ when: { size: ['one'] }, min: 170 }] }, 250, tall, '170, the lowest size,'],
  ] as [Range, number, Json, string][]) assert.deepEqual(said(lift({ one: { build_z: written } }, { build_z: range }), distance), [`SIZED_DISTANCE install: how.distance follows "build_z", which the guide knows from ${range.min} in steps of 50. ${why} is not on a step, so the start would be wrong near it. Put it on a step, or give the distance in mm`]);
  assert.deepEqual(said(project, { ...tall, least: 100 }), [], 'least may begin outside the range');
  const none = (size: string, where: string): string[] => [`SIZED_DISTANCE install: how.distance follows "${size}", which is no size this build is offered in. ${where}`], only = 'It is offered in one size only, so give the distance in mm';
  for (const how of [{}, { kind: 'slide' }]) for (const size of ['build_q', 'constructor', '__proto__', 'size']) assert.deepEqual(said(project, { size }, how), none(size, 'It can follow build_z'));
  const code = design([box('plate', 'Plate', 0, 0, [60, 60, 10]), box('motor', 'Motor', 0, -30)], [{ params: { rail: '300' }, parts: ['plate', 'motor'] }]);
  for (const size of ['rail', 'constructor']) assert.deepEqual(said(code, { size }), none(size, only), 'the code of an option is no size');
  for (const range of [{ min: 250, max: 250, step: 50 }, { ...height, step: 0 }, { ...height, when: { size: ['two'] } }]) assert.deepEqual(said(lift({ one: { build_z: 250 } }, { build_z: range }), tall), none('build_z', only), 'a size that does not vary here');
  const hat = lift({ one: { build_z: 250 } }, { build_z: height, hat: { min: 0, max: 300, step: 50 } });
  for (const sample of hat.samples) sample.params = { ...sample.params, hat: 0 };
  assert.deepEqual(said(hat, { size: 'hat', plus: 100 }), none('hat', 'It can follow build_z'), 'a size the CAD of this family does not follow');
  assert.deepEqual(said(lift({ one: { build_z: 250 }, none: {} }, { build_z: height }), tall), none('build_z', only), 'nor in the family that has no sizes');
  const amount = (distance: Json, text: string): void => { assert.deepEqual(said(project, distance), [`SIZED_DISTANCE install: how.distance comes to ${text}. It must be a positive number of millimetres at every size`]); };
  amount({ size: 'build_z', times: 1e306 }, 'Infinity at build_z 600');
  amount({ size: 'build_z', plus: -150 }, '0 at build_z 150');
  amount({ size: 'build_z', times: -1, plus: 500 }, '-100 at build_z 600');
});

test('a distance follows a size only for a loose part that goes straight in, along a direction that no size turns', () => {
  const project = lift({ one: { build_z: 250 } }, { build_z: height }), sized = { kind: 'place', dir: '-z', distance: tall }, own = (input: Json, more: Json = {}): Json => ({ id: 'install', chapter: 'Fit', base: { part: 'plate' }, inputs: [{ part: 'motor', how: sized, ...input }], ...more });
  // What the edit of a plan says, and the same of a plan that is already stored.
  const refused = (join: Json): string => {
    const problems: Problem[] = [], graph = emptyGraph('boxes');
    graph.joins = [must(normalizeJoin(join, problems), 'the join')];
    const stored = buildModel(project, graph).problems.filter(({ code }) => code === 'SIZED_DISTANCE');
    assert.deepEqual(stored.map(({ message }) => message), problems.map(({ message }) => message).filter(message => message.includes('follow')));
    return stored.map(({ message }) => message).join();
  };
  assert.equal(refused(own({})), '');
  for (const dir of ['outward', 'inward', 'head', '-head', 'axis', '-axis', 'base:-z', 'part:-z', { var: 'down' }]) assert.equal(refused(own({ how: { ...sized, dir } })), `inputs[0].how.distance follows a size, so its dir must be the same at every size, and ${JSON.stringify(dir)} can turn with it. Write the axis, such as "-z", or a vector [x, y, z]`);
  const kindOf = (kind: string): string => `inputs[0].how.distance cannot follow a size on a ${kind}: only a place or a slide of a join can. Give the distance in mm`;
  assert.equal(refused(own({ how: { ...sized, kind: 'screw' } })), kindOf('screw'));
  assert.match(refused(own({ how: { ...sized, kind: 'path', via: [[0, 0, -40]] } })), /on a path.*Leave out how\.via/);
  assert.match(refused(own({ part: undefined, stack: ['motor'], carrier: 'plate', how: { ...sized, kind: 'stack', spread: 12 } })), /on a stack.*Leave out .*stack/);
  assert.equal(refused(own({}, { verb: 'tool' })), kindOf('tool'));
  const pivot = { part: 'motor', point: [0, 0, 0] }, turn = { axis: '+x', pivot, angle: 20 };
  for (const [left, join] of Object.entries({
    result: own({ part: undefined, result: 'unit' }), held: own({ held: true }), together: own({ together: true }), short: own({ short: 5 }), leave: own({ leave: place('-z', 30) }),
    'how.rock': own({ how: { ...sized, rock: turn } }), 'how.align': own({ how: { ...sized, align: turn } }), 'part.with': own({ part: { name: 'Motor', with: [{ name: 'Lead' }] } }), workingFrame: own({}, { workingFrame: turn }),
  })) assert.equal(refused(join), `inputs[0].how.distance follows a size, which only a loose part that goes straight in can. Leave out ${left}, or give the distance in mm`);
  const elsewhere = (where: string): string => `${where}.distance cannot follow a size: only a loose part that a join puts in can start further out at a larger size. Give the distance in mm`, waits = { id: 'wait', verb: 'given', parts: ['motor'] };
  assert.equal(refused(own({ how: place('-z', 40), leave: sized })), elsewhere('inputs[0].leave'));
  assert.equal(refused({ ...waits, how: sized }), elsewhere('how'));
  assert.equal(refused({ ...waits, how: [{ part: 'motor', how: sized }] }), elsewhere('how[0].how'));
  // A shared direction is replaced by its value before the parts are laid out, so the check reads the joins as they were written.
  const written = (dir: Json | string): Graph => { const graph = graphOf([own({})]); must(must(must(graph.joins[0], 'the join').inputs, 'its inputs')[0], 'the motor').how.dir = dir; graph.vars = { down: { type: 'direction', value: '-z', why: 'The motor goes in from below' } }; return graph; };
  const shared = `SIZED_DISTANCE install: ${refused(own({ how: { ...sized, dir: { var: 'down' } } }))}`, errorsOf = (problems: readonly Problem[]): string[] => problems.filter(({ warning }) => !warning).map(({ code, join, message }) => `${code} ${join}: ${message}`);
  for (const [dir, wanted] of [['-z', []], [{ var: 'down' }, [shared]], ['-z', []]] as [Json | string, string[]][]) {
    assert.deepEqual(errorsOf(checkGraph(project, written(dir)).problems), wanted, `the check of ${JSON.stringify(dir)}`);
    assert.deepEqual(errorsOf(compileNow(project, written(dir), {}, { sizes: true }).checked.errors), wanted, `the guide of ${JSON.stringify(dir)}`);
  }
  const bolted = lift({ one: { build_z: 250 } }, { build_z: height });
  must(bolted.occ.get('motor'), 'the motor').fastener = { axis: [0, 0, -1], head: [0, 0, -1] } as never;
  assert.deepEqual(blocking(modelOf(bolted, [own({})])), ['SIZED_DISTANCE install'], 'a fastener turns on its way in');
});
