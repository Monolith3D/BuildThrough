// Every size a project is offered in, played from the one guide (joins_sizes.support.ts).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import type { Guide } from '../../core/guide.ts';
import { sizedSpot, syncParametricScene } from '../../core/parametric-scene.js';
import * as THREE from 'three';
import { setDimensionSurfaceGate } from '../../core/dimensions.js';
import { PARAMETRIC_SURFACE, setSizeRecipe } from '../../core/size-documents.js';
import { setConfiguration } from '../../core/state-configuration.js';
import { setMatrix } from '../../core/state-matrix.js';
import { setModel } from '../../core/state-model.js';
import { must } from '../../server/checked.ts';
import { compileNow } from '../../server/joins/build.ts';
import { evaluationsDir } from '../../server/joins/evaluate.ts';
import { emptyGraph, type Graph, normalizeJoin, type Problem } from '../../server/joins/model.ts';
import { BUILDER_ROOT, loadProject, sameSample } from '../../server/joins/project.ts';
import { atSize, readSizeRecipe, sizeRecipeFile } from '../../server/joins/sizes.ts';
import { PROJECTS_ENV, configureProjects } from '../../server/project_files.ts';
import { box, design, graphOf, type Json, type Part, place, root } from './joins_boxes.support.ts';
import './enclosure_fixture.support.ts';
import { readAlike, type Size, sizedGuide, withSizes } from './joins_sizes.support.ts';

const store = root + '-sizes';
after(() => { fs.rmSync(store, { recursive: true, force: true }); });
Object.assign(process.env, { JOINS_STORE_DIR: store, MONOLITH_STUDIO_STATE_ROOT: path.join(store, 'state'), MONOLITH_STUDIO_REVISION_DIR: path.join(store, 'project-revisions'), JOINS_DEFLECTION_FILE: path.join(store, 'part_deflection.json'), JOINS_SEQUENCE_DIR: path.join(store, 'written') });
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
  const [compiled, gate] = [await fixtureHandle({ op: 'compile', dataset: 'enclosure' }), await fixtureHandle({ op: 'gate', dataset: 'enclosure', scope: 'full' })] as unknown as [{ sequence: string }, { admitted: boolean; findings: { byCode: Record<string, number> } }];
  assert.deepEqual([JSON.parse(fs.readFileSync(compiled.sequence, 'utf8')), gate.admitted, gate.findings.byCode['SIZE_CHANGES_STEP']], [written, false, 1], 'a compile stores the same guide, and the gate judges it at every size');
});

const reference = { build_x: 250, build_y: 250, build_z: 250 };
/** Shows the parts of a project in the Builder's scene, at the size the reader has chosen. */
function inScene(project: ReturnType<typeof design>): (size: Size) => void {
  setMatrix('MAT', { axes: [{ id: 'size', values: [{ code: 'one', default: true }] }], rows: [], dimensions: project.space.dimensions.map(d => ({ ...d, surface: PARAMETRIC_SURFACE })) } as never);
  setModel('registry', new Map([...project.occ].map(([id, { box: { min, max }, center, world, name }]) => {
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(...max.map((v, i) => v - (min[i] ?? 0)) as [number, number, number]), new THREE.MeshBasicMaterial());
    mesh.position.set(...center);
    Object.assign(mesh.userData, { seat: mesh.position.clone(), baseQuat: mesh.quaternion.clone() });
    return [`occ|${id}`, { meshes: [mesh], name, occId: id, m: world.flat().map((v, i) => [3, 7, 11].includes(i) ? v / 10 : v) }];
  })) as never);
  setDimensionSurfaceGate({ available: () => true, offered: () => true });
  setConfiguration('treeCfg', { size: 'one' });
  setSizeRecipe(must(readSizeRecipe(project), 'the size recipe'));
  return size => { setConfiguration('cfgSize', { ...size }); syncParametricScene(); };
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
  const project = plate(), sized = await sizedGuide(project, graphOf(joins)), choose = inScene(project), before = sized.at(reference);
  assert.deepEqual(sized.made.errors, []);
  try {
    for (const build_x of [600, 425, 250]) {
      const size = { ...reference, build_x }, wanted = await sized.compiled(size);
      choose(size);
      for (const spot of [undefined, sizedSpot]) assert.ok(readAlike(sized.at(size, undefined, spot), wanted, 2e-3) > 0);
    }
    assert.ok(before.pages.some(page => page.start('occ|plate').turn));
    readAlike(sized.at(reference), before, 0);
  } finally { setSizeRecipe(null); }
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
  const project = rails(), graph = graphOf([{ id: 'prep', chapter: 'Bench', base: { part: { name: 'Rail' } }, inputs: [{ part: { name: 'Insert' }, how: place('+z', 10) }] }]), file = sizeRecipeFile(project), compile = async (): Promise<Guide> => (compileNow(project, graph, {}, { untitled: 'allow', keep: true, sizes: true })).made.guide;
  const first = await compile(), recipe = JSON.parse(fs.readFileSync(file, 'utf8')) as { stretch: { grow: { x: { build_x: number } } } };
  assert.equal(await compile(), first);
  recipe.stretch.grow.x.build_x = 2;
  fs.writeFileSync(file, JSON.stringify(recipe));
  assert.notDeepEqual((await compile()).sizes, first.sizes);
});

test('temporary tools at fixed places need no shift at any size', async () => {
  for (const occ of [['insert0'], ['insert0', 'insert1']]) {
    const sized = await sizedGuide(rails(), graphOf([{ id: 'guide', verb: 'tool', base: { part: { occ: ['rail0'] } }, inputs: [{ part: { occ }, how: place('-z', 40) }] }, { id: 'push', base: { result: 'guide' }, inputs: [{ part: { occ }, how: place('+z', 25) }] }]));
    assert.deepEqual([sized.made.errors, sized.made.guide.copies.map(copy => copy.by)], [[], occ.map(() => undefined)]);
    for (const size of everySize) readAlike(sized.at(size), await sized.compiled(size), 1e-3);
  }
});

test('a build at another size, and one its tree names, leave out what the decision matrix leaves out', async () => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'sized-build-')), known = process.env[PROJECTS_ENV], dataset = 'sized-build', evaluated = evaluationsDir(BUILDER_ROOT, dataset);
  const write = (file: string, text: string): void => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); }, own = (file: string, doc: unknown): void => { write(path.join(folder, file), JSON.stringify(doc)); };
  const axes = [{ id: 'mode', values: [{ code: 'A' }, { code: 'B' }] }], dimensions = [{ id: 'len', min: 100, max: 200, step: 100, default: 100 }];
  try {
    own('project.json', { format: 'builder-project-v1', id: dataset, registry: { project: dataset, projectLabel: 'Sized', label: 'Sized', seq: dataset, instanced: true }, settings: {} });
    own('model/manifest.json', { all: { parts: ['A', 'B'].map(mode => ({ occId: 'part_' + mode, name: 'Part', comp: 'Part', geomId: 'geo', path: `Tree_${mode}:1+Part:1`, m: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1] })) } });
    own('model/derived/bbox_index.json', { geometries: { geo: { bounds: [[0, 0, 0], [10, 10, 10]] } } });
    own('model/decision_matrix.json', { version: 1, sections: [{ id: 's', label: 'S' }], axes, dimensions, rows: ['A', 'B'].map(mode => ({ id: mode, section: 's', kind: 'part', occurrences: ['part_' + mode], ...(mode === 'A' && { smartObjects: ['belt|loop'] }), cells: { mode: { [mode]: 'need' } } })) });
    own('guide/joins/configuration.json', { space: { axes: [{ id: 'mode', values: ['A', 'B'] }], dimensions }, samples: ['A', 'B'].map(mode => ({ params: { mode, len: 100 }, ...(mode === 'A' ? { evaluation: { mode } } : { tree: 'Tree_B' }) })), evaluator: { script: 'size.py', rootEnv: 'NO_MODEL', step: 'x.step', measure: 'x.json' } });
    for (const mode of ['A', 'B']) for (const len of [100, 200]) {
      const at = path.join(evaluated, `${mode}-${len}`);
      write(path.join(at, 'params.json'), JSON.stringify({ params: { mode, len }, step: 'x.step', measure: 'x.json' }));
      write(path.join(at, 'x.step'), '');
      write(path.join(at, 'x.json'), JSON.stringify({ bodies: [{ name: 'p_1_Part', bbox: { min: [0, 0, 0], max: [len / 10, 10, 10] } }] }));
    }
    configureProjects([folder]);
    const { samples } = await loadProject(dataset);
    assert.deepEqual(samples.map(({ key, stored, without }) => [key, stored, [...without ?? []]]), [['len=100,mode=A', true, []], ['len=100,mode=B', true, ['belt|loop']], ['len=200,mode=A', false, []], ['len=200,mode=B', false, ['belt|loop']]]);
  } finally {
    if (known === undefined) Reflect.deleteProperty(process.env, PROJECTS_ENV); else process.env[PROJECTS_ENV] = known;
    for (const dir of [folder, evaluated]) fs.rmSync(dir, { recursive: true, force: true });
  }
});
