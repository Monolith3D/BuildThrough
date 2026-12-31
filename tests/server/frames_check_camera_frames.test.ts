// The one check of the cameras of a guide (server/frames/check_camera_frames.ts), on a small project of three blocks:
// it looks at the pictures the player shows, one page after the other, and a page it cannot judge hides no other.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { BoxGeometry, Mesh, Vector3 } from 'three';
import type { Guide, GuidePage, Vec } from '../../core/guide.ts';
import { registerSmartObjectDriver } from '../../core/smart-objects.js';
import { nonNull, present } from '../../server/checked.ts';
import { cameraSummary, checkCameras, main, selectPages, type CameraReport } from '../../server/frames/check_camera_frames.ts';
import { bootHeadlessBuilder } from '../../server/frames/headless_builder.ts';
import { cameraRig, type CameraRig } from '../../server/frames/camera_path.ts';
import { guideText } from '../../server/guide_file.ts';
import { configureProjects } from '../../server/project_files.ts';
import { sha256 } from '../../server/joins/util.ts';
import { fixture } from './authoring_fixture.support.ts';
import { box, writeGlb } from './glb.support.ts';

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'camera-check-'));
process.env['JOINS_STORE_DIR'] = path.join(scratch, 'STORE_DIR');
after(() => { fs.rmSync(scratch, { recursive: true, force: true }); });

/** Three 10 mm blocks. */
const blocks = writeGlb(['carrier', 'late', 'loose'].map(name => [name, box([10, 10, 10])]));

const BORROWED = 'occ_0123456789abcdefabcd', AS_MADE = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
type Fixture = ReturnType<typeof fixture>;
let made = 0;
/** Writes the project with `change` made to it, as this process's only project folder, and returns its guide. */
function project(change: (own: Fixture) => void = () => {}, seats: Record<string, Vec> = { late: [-2, -2, 20] }, borrowed?: Buffer): Guide {
  const own = fixture(), folder = path.join(scratch, String(++made));
  for (const part of (own.manifest['assembly'] as { parts: { occId: string }[] }).parts) {
    const [x, y, z] = seats[part.occId] ?? [0, 0, 0];
    Object.assign(part, { geomId: part.occId, m: [1, 0, 0, x / 10, 0, 1, 0, y / 10, 0, 0, 1, z / 10, 0, 0, 0, 1] });
  }
  own.matrix['sections'] = [{ id: 'parts', label: 'Parts' }];
  own.matrix['rows'] = ['carrier', 'late', 'loose'].map(id => ({ id, name: id, section: 'parts', sourceType: 'cad-subassembly', sourcePath: `Assembly+${id}`, occurrences: [id], cells: { kind: { A: 'need', B: id === 'late' ? 'out' : 'need' } } }));
  change(own);
  for (const dir of ['model', 'guide']) fs.mkdirSync(path.join(folder, dir), { recursive: true });
  const write = (file: string, text: string | Buffer): void => { fs.writeFileSync(path.join(folder, file), text); };
  write('project.json', JSON.stringify({ format: 'builder-project-v1', id: 'blocks', registry: { label: 'Blocks' }, settings: {} }));
  write('model/manifest.json', JSON.stringify(own.manifest));
  write('model/decision_matrix.json', JSON.stringify(own.matrix));
  write('model/shared.glb', blocks);
  write('guide/sequence.json', guideText(own.guide));
  if (borrowed) {
    const digest = sha256(borrowed);
    fs.mkdirSync(path.join(folder, 'assets/tool'), { recursive: true });
    write(`assets/tool/shared.${digest}.glb`, borrowed);
    write('assets/tool/asset.json', JSON.stringify({ format: 'monolith-scene-asset-v1', id: 'tool', label: 'Tool', source: { file: 'tool.step', sha256: digest }, library: `variants/library/tool/shared.${digest}.glb`, credit: { id: 'source', name: 'Source', source: 'https://example.org/source', licence: 'MIT', licenseUrl: 'https://example.org/license' }, parts: [{ id: BORROWED, geomId: 'geo_0123456789abcdef', comp: 'tool', name: 'Tool', path: 'Tool+Body', m: AS_MADE, bounds: [[-50, -5, -5], [50, 5, 5]] }] }));
    write('model/smart_objects.json', JSON.stringify({ format: 'monolith-smart-objects-v1', descriptors: { own: { kind: 'asset', role: 'narration', asset: 'variants/library/tool/asset.json', label: 'Tool', registration: AS_MADE } } }));
  }
  configureProjects([folder]);
  return own.guide;
}
const page = ({ guide }: Fixture, id: string): GuidePage => present(guide.pages.find(own => own.id === id), id);
const issues = ({ verdict }: CameraReport, step?: string): string[] => [...verdict.examples, ...verdict.lint].filter(issue => !step || issue.step === step).map(({ kind, step: at, part }) => [kind, at, part].filter(Boolean).join(' ')).sort();
const measured = ({ steps }: CameraReport): string[] => steps.filter(({ played }) => played.length).map(({ key }) => key);
async function rigged<T>(guide: Guide, look: (rig: CameraRig) => T): Promise<T> {
  const rig = await cameraRig(process.cwd(), 'blocks', guide);
  try { return look(rig); } finally { rig.close(); }
}

test('a page that carries on an aim it does not show is checked with the view the player shows, and so are all others', async () => {
  const guide = project(own => { delete page(own, 's2').keyed; page(own, 's2').moving = page(own, 's1').moving; page(own, 's2').moves = [{ of: 0, start: 0, ms: 500, from: [0, 0, 1], to: [0, 0, 0] }]; });
  const report = await checkCameras('blocks', { config: { kind: 'B' } });
  assert.deepEqual(measured(report), ['s1', 's2', 's3', 's4']);
  await rigged(guide, rig => {
    const [first, second] = [0, 1].map(at => nonNull(rig.stop('B', at), 'a view'));
    assert.deepEqual([second?.focus, second?.target, second?.distance], [first?.focus, first?.target, first?.distance], 'it looks at what the page before it looked at');
  });
});

test('a part borrowed from another project is in the picture as the reader sees it, and can hide or be cut like any other', async () => {
  const shows = (own: Fixture): void => { const at = own.guide.parts.push(`occ|occ_narr_own_${BORROWED}`) - 1, list = own.guide.lists.push([0, 1, at]) - 1; Object.assign(page(own, 's1'), { shows: list, opens: list }); delete page(own, 's1').focus; };
  const near = await rigged(project(), rig => nonNull(rig.stop('A', 0), 'a view')), far = await rigged(project(shows, undefined, writeGlb([['tool', box([100, 10, 10])]])), rig => ({ stop: nonNull(rig.stop('A', 0), 'a view'), box: rig.placements('A', 0, 1).get(`occ|occ_narr_own_${BORROWED}`)?.box }));
  assert.deepEqual(far.box, [[-50, -5, -5], [50, 5, 5]]);
  assert.ok(far.stop.focus.includes(`occ|occ_narr_own_${BORROWED}`) && far.stop.distance > near.distance * 2, `${far.stop.distance} against ${near.distance}`);
});

test('a part without a shape is a finding of its pages, and all pages are still checked', async () => {
  project(own => { (own.manifest['assembly'] as { parts: { comp: string }[] }).parts.forEach((part, i) => { if (i === 1) part.comp = 'nowhere'; }); });
  const report = await checkCameras('blocks', { config: { kind: 'A' } });
  assert.deepEqual(measured(report), ['s1', 's3', 's4']);
  for (const step of ['s1', 's3', 's4']) assert.ok(issues(report, step).includes(`part-without-shape ${step} nowhere`) || issues(report, step).includes(`part-without-shape ${step} late`), issues(report, step).join());
  assert.equal(report.verdict.verdict, 'fail');
});

test('a page that looks only at a part without a shape says so, and has no picture to judge', async () => {
  project(own => { (own.manifest['assembly'] as { parts: { comp: string }[] }).parts.forEach((part, i) => { if (i === 1) part.comp = 'nowhere'; }); page(own, 's3').focus = 1; page(own, 's3').keyed = true; });
  const report = await checkCameras('blocks', { config: { kind: 'A' } }), [unmeasured] = report.verdict.examples.filter(({ kind, step }) => kind === 'unmeasured' && step === 's3');
  assert.match(unmeasured?.why ?? '', /nothing it looks at has a shape: /);
  assert.ok(measured(report).includes('s4'));
});

test('a project without its shapes is refused, not passed', async () => {
  project();
  fs.rmSync(path.join(scratch, String(made), 'model/shared.glb'));
  await assert.rejects(checkCameras('blocks'), /no shapes to look at/);
});

test('a build is checked once, at the size its shapes are drawn at, also when its parts have a size to choose', async () => {
  project(own => {
    (own.matrix['axes'] as object[]).push({ id: 'size', label: 'Size', fromDimensions: ['width'], values: [{ code: '100' }, { code: '200' }, { code: '300' }] });
    own.matrix['dimensions'] = [{ id: 'width', label: 'Width', unit: 'mm', min: 100, max: 300, step: 100, default: 200 }];
  });
  const report = await checkCameras('blocks');
  assert.deepEqual([report.builds, present(report.steps[0], 'the first page').configs], [2, ['A', 'B']]);
  assert.equal((await checkCameras('blocks', { config: { kind: 'A', size: '200' } })).builds, 1);
  await assert.rejects(checkCameras('blocks', { config: { size: '300' } }), /no build has these options/);
  fs.writeFileSync(path.join(scratch, String(made), 'model/size_recipe.json'), JSON.stringify({ axis: 'kind', families: { B: { size: { width: 300 } } } }));
  const builder = bootHeadlessBuilder('blocks', { root: process.cwd() });
  assert.deepEqual(builder.configs.map(config => [builder.codeOf(config), config['size']]), [['A', '200'], ['B', '300']], 'a project names the size a family is drawn at');
  assert.equal((await checkCameras('blocks', { config: { size: '300' } })).builds, 1);
});

test('a single headless build starts at the size drawn for ALL', () => {
  project(own => {
    own.matrix['axes'] = [{ id: 'size', fromDimensions: ['width'], values: [{ code: '100' }, { code: '200' }] }];
    own.matrix['dimensions'] = [{ id: 'width', label: 'Width', unit: 'mm', min: 100, max: 200, step: 100, default: 100 }];
    for (const row of own.matrix['rows'] as object[]) Object.assign(row, { cells: {} });
  });
  fs.writeFileSync(path.join(scratch, String(made), 'model/size_recipe.json'), JSON.stringify({ axis: 'build', families: { ALL: { size: { width: 200 } } } }));
  assert.deepEqual(bootHeadlessBuilder('blocks').configs, [{ size: '200' }]);
  fs.rmSync(path.join(scratch, String(made), 'model/size_recipe.json'));
  fs.writeFileSync(path.join(scratch, String(made), 'model/custom_recipe.json'), JSON.stringify({ format: 'monolith-size-recipe-v1', axis: 'build', families: { ALL: { size: { width: 200 } } } }));
  fs.writeFileSync(path.join(scratch, String(made), 'project.json'), JSON.stringify({ format: 'builder-project-v1', id: 'blocks', registry: { label: 'Blocks', sizes: 'custom_recipe.json' }, settings: {} }));
  assert.deepEqual(bootHeadlessBuilder('blocks').configs, [{ size: '200' }], 'the headless builder finds a custom-named size recipe through sizeRecipeFile');
  fs.writeFileSync(path.join(scratch, String(made), 'model/custom_other.json'), JSON.stringify({ schema: 1 }));
  fs.writeFileSync(path.join(scratch, String(made), 'project.json'), JSON.stringify({ format: 'builder-project-v1', id: 'blocks', registry: { label: 'Blocks', sizes: 'custom_other.json' }, settings: {} }));
  assert.deepEqual(bootHeadlessBuilder('blocks').configs, [{ size: '100' }], 'a custom sizing file in another format falls back to the matrix default');
});

test('a drawn thing is still in the picture when its build is opened again', async () => {
  registerSmartObjectDriver('test-flag', { create: () => ({ meshes: [new Mesh(new BoxGeometry(4, 4, 4))], apply() {} }) });
  const guide = project(own => {
    own.guide.drawn.push({ key: 'flag|one', id: 'one', kind: 'test-flag', descriptor: 'one', initialState: 'still' });
    const at = own.guide.parts.push('flag|one') - 1, list = own.guide.lists.push([0, 1, at]) - 1;
    Object.assign(page(own, 's1'), { shows: list, opens: list });
  });
  await rigged(guide, rig => assert.deepEqual(['A', 'B', 'A', 'B'].map(code => rig.placements(code, 0, 1).has('flag|one')), [true, true, true, true]));
});

/** A spot between the carrier and the eye of the first page, `share` of the way out. */
const between = async (share: number): Promise<Vec> => rigged(project(), rig => { const { eye, target } = nonNull(rig.stop('A', 0), 'a view'); return eye.map((v, i) => (target[i] ?? 0) + (v - (target[i] ?? 0)) * share) as Vec; });

test('what the reader cannot see of the moving part is named with what hides it, and only in the builds that have it', async () => {
  project(undefined, { late: await between(0.5) });
  const report = await checkCameras('blocks', { stage: 'First stage', step: '1' });
  const [hidden] = report.verdict.examples.filter(({ kind }) => kind === 'mover-hidden-finish');
  assert.deepEqual([hidden?.part, hidden?.by, hidden?.configs], ['carrier', ['late'], ['A']]);
  assert.deepEqual([report.steps.length, report.builds], [1, 2]);
});

test('a camera inside a part, a part cut by the frame, a part far beside the middle and a floor each have their finding', async () => {
  const guide = project(own => { const view = present(page(own, 's1').view, 'its view'); view.z = 0.05; }, { late: [0, 0, 200] }), eye = await rigged(guide, rig => nonNull(rig.stop('A', 0), 'a view').eye);
  project(own => { present(page(own, 's1').view, 'its view').z = 0.05; }, { late: eye });
  assert.ok(issues(await checkCameras('blocks', { config: { kind: 'A' } }), 's1').includes('camera-inside s1 late'));
  project(own => { present(page(own, 's1').view, 'its view').z = 4; });
  assert.ok(issues(await checkCameras('blocks'), 's1').some(text => text.startsWith('mover-cut s1')));
  project(own => { page(own, 's4').focus = 2; }, { late: [200, 0, 0] });
  const aside = await checkCameras('blocks', { config: { kind: 'A' }, minMoverShare: 0.5, minFrameMm: 1000, allowTight: ['s1'] });
  assert.ok(issues(aside, 's4').includes('mover-off-centre s4 carrier'), issues(aside, 's4').join());
  assert.deepEqual([issues(aside).filter(text => text.startsWith('frame-too-tight')), issues(aside).filter(text => text.startsWith('mover-too-small'))], [['frame-too-tight s2', 'frame-too-tight s3', 'frame-too-tight s4'], ['mover-too-small s1', 'mover-too-small s2', 'mover-too-small s3', 'mover-too-small s4']]);
  const far = (own: Fixture): void => { for (const { view } of own.guide.pages) if (view) view.z = 0.1; };
  project(far);
  const small = await checkCameras('blocks', { config: { kind: 'A' }, moverStage: 'one' }), least = nonNull(small.minMoverShare, 'the smallest share');
  assert.ok(least > 0 && least < 0.005, String(least));
  assert.deepEqual([issues(small).filter(text => text.startsWith('mover-too-small')), issues(await checkCameras('blocks', { config: { kind: 'A' }, minMoverShare: least * 1.05 })).filter(text => text.startsWith('mover-too-small')).length > 0], [[], true], 'a floor far below one percent still tells sizes apart');
  assert.ok(cameraSummary(aside).includes('pages with a problem: s1, s2, s3, s4'), 'a page that only misses a floor is named too');
});

test('two builds that show the same page share its picture, and a part more makes another one', async () => {
  const guide = project(own => { (own.matrix['axes'] as unknown[]).push({ id: 'colour', values: [{ code: 'X', default: true }, { code: 'Y' }] }); });
  await rigged(guide, rig => {
    const pictures = Object.fromEntries(rig.codes().map(code => [code, rig.picture(code, 0)]));
    assert.deepEqual(Object.keys(pictures), ['A-X', 'A-Y', 'B-X', 'B-Y']);
    assert.equal(pictures['A-X'], pictures['A-Y']);
    assert.notEqual(pictures['A-X'], pictures['B-X']);
    assert.equal(rig.stop('A-X', 0), rig.stop('A-Y', 0));
  });
});

/** Parts of the fixture that only one kind of build has: the same carrier, listed again with the kind it is for. */
const perKind = (own: Fixture, part = 'occ|carrier'): Record<'A' | 'B', number> => {
  const list = (kind: string): number => own.guide.lists.push([own.guide.parts.push([part, { kind: { [kind]: 'need' } }]) - 1]) - 1;
  return { A: list('A'), B: list('B') };
};
const comesFrom = (z: number, to: number, of: number): Pick<GuidePage, 'lay' | 'moves'> => ({ lay: [{ of, at: [0, 0, z] }], moves: [{ of, start: 0, ms: 500, from: [0, 0, z], to: [0, 0, to] }] });

const placedByKind = (own: Fixture): void => {
  const { A, B } = perKind(own), [first, second] = [comesFrom(5, 0, A), comesFrom(40, 35, B)];
  Object.assign(page(own, 's1'), { lay: [...first.lay ?? [], ...second.lay ?? []], moves: [...first.moves ?? [], ...second.moves ?? []] });
};

test('builds that put the same part on another place do not share a motion', async () => {
  const motions = await rigged(project(placedByKind), rig => ['A', 'B'].map(code => rig.motionKey(code, 0)));
  assert.notEqual(motions[0], motions[1]);
});

test('builds that put the same part on another place do not share a camera', async () => {
  const guide = project(placedByKind), [low, high] = await rigged(guide, rig => [nonNull(rig.stop('A', 0), 'a view'), nonNull(rig.stop('B', 0), 'a view')] as const), alone = await rigged(guide, rig => nonNull(rig.stop('B', 0), 'a view'));
  assert.deepEqual([high.target, high.eye], [alone.target, alone.eye], 'the second build has the camera it has when it is opened alone');
  assert.equal(Math.round((high.target[2] - low.target[2]) * 10) / 10, 35);
});

test('a part turned by a belt on the page a camera falls back to stands as made on its own page', async () => {
  registerSmartObjectDriver('test-crank', { create: () => ({ meshes: [new Mesh(new BoxGeometry(4, 4, 4))], apply() {}, drivenRotations: () => [{ key: 'occ|late', axis: new Vector3(0, 0, 1), angle: 0.5 }] }) });
  const guide = project(own => {
    own.guide.drawn.push({ key: 'crank|one', id: 'one', kind: 'test-crank', descriptor: 'one', initialState: 'still' });
    const crank = own.guide.lists.push([0, 1, own.guide.parts.push('crank|one') - 1]) - 1;
    Object.assign(page(own, 's1'), { shows: crank, opens: crank });
    Object.assign(page(own, 's3'), { focus: own.guide.lists.push([]) - 1, keyed: true });
    Object.assign(page(own, 's2'), { focus: own.guide.lists.length - 1, keyed: true });
  });
  const late = (rig: CameraRig): number[] | undefined => rig.placements('A', 2, 0).get('occ|late')?.meshes[0]?.matrix;
  const made = await rigged(guide, late), after = await rigged(guide, rig => { rig.stop('A', 2); return late(rig); });
  assert.deepEqual(after, made);
});

test('the picture of a stage is judged by the view the stage shows', async () => {
  const guide = project(own => { Object.assign(page(own, 's1'), { tile: true, cover: { view: { r: [0, 0, 0, 1], z: 6 }, focus: 0 } }); });
  await rigged(guide, rig => assert.deepEqual(rig.covers('A').map(({ stage, key, stop }) => [stage, key, stop().view?.z]), [['one', 's1', 6], ['two', 's4', 1]]));
});

/** The findings on the pictures of the second stage, with `late`, which only build A has, as a block of `size` at `seat` and the stage seen at `zoom`. */
async function coversOf(size: Vec, seat: Vec, zoom = 1, change: (own: Fixture) => void = () => {}, borrowed?: Buffer): Promise<CameraReport> {
  project(own => { Object.assign(page(own, 's4'), { tile: true, cover: { view: { r: [0, 0, 0, 1], z: zoom }, focus: 0 } }); change(own); }, { late: seat }, borrowed);
  fs.writeFileSync(path.join(scratch, String(made), 'model/shared.glb'), writeGlb([['carrier', box([60, 60, 60])], ['late', box(size)], ['loose', box([60, 60, 60])]]));
  return checkCameras('blocks', { stage: 'two', coversOnly: true });
}
/** A spot on the line from the carrier (0) to the eye of the picture of the second stage (1). */
const towardsEye = async (share: number): Promise<Vec> => {
  await coversOf([60, 60, 60], [0, 0, 400]);
  const sequence = path.join(scratch, String(made), 'guide/sequence.json');
  return rigged(JSON.parse(fs.readFileSync(sequence, 'utf8')) as Guide, rig => { const { eye, target } = present(rig.covers('A')[1], 'the second cover').stop(); return eye.map((v, i) => (target[i] ?? 0) + (v - (target[i] ?? 0)) * share) as Vec; });
};

test('a stage picture that shows what the stage works on has no finding and no hint, also with the camera in a part that hides nothing', async () => {
  for (const [size, seat] of [[[60, 60, 60], [70, 0, 0]], [[10, 10, 10], await towardsEye(1.1)]] as [Vec, Vec][]) {
    const { verdict, steps } = await coversOf(size, seat);
    assert.deepEqual([verdict.verdict, verdict.examples, verdict.lint, steps.map(({ key, played, configs }) => [key, played.length, configs])], ['pass', [], [], [['s4', 0, ['A', 'B']]]]);
  }
});

test('a stage picture from inside a part, with its part hidden or tiny, is a finding of its stage in the builds that show it so', async () => {
  const inside = await coversOf([220, 220, 220], await towardsEye(1)), hidden = await coversOf([160, 160, 20], await towardsEye(0.45)), small = await coversOf([10, 10, 10], [70, 0, 0], 0.2);
  assert.deepEqual([inside, hidden, small].map(({ verdict }) => verdict.examples.map(({ kind, stage, part, by, configs }) => [kind, stage, part ?? by?.join(), configs.join()])), [[['cover-inside', 'Second stage', 'late', 'A']], [['cover-hidden', 'Second stage', 'late', 'A']], [['cover-too-small', 'Second stage', undefined, 'A,B']]]);
});

const found = ({ verdict }: CameraReport): [string, string | undefined, string][] => verdict.examples.map(({ kind, part, by, configs }) => [kind, part ?? by?.join(), configs.join()]);

test('a stage that prepares parts is judged by those parts, not by the tool its picture also looks at', async () => {
  const report = await coversOf([10, 10, 10], [0, 0, 0], 1, own => {
    const { guide } = own, tool = guide.parts.push(`occ|occ_narr_own_${BORROWED}`) - 1, list = (...parts: number[]): number => guide.lists.push(parts) - 1, all = list(0, tool), s4 = page(own, 's4');
    Object.assign(s4, { shows: all, opens: all, cover: { view: { r: [0, 0, 0, 1], z: 1 } } });
    const last = { ...s4, id: 's5', shows: list(tool), opens: list(tool), moving: list(tool), moves: [], lay: [] };
    delete s4.focus;
    delete last.tile;
    guide.pages.push(last);
  }, writeGlb([['tool', box([100, 100, 100])]]));
  assert.deepEqual(found(report), [['cover-hidden', 'Tool', 'A,B']]);
});

test('a part that stands on another place in another build gives that build its own answer', async () => {
  const seat = await towardsEye(0.45), report = await coversOf([10, 10, 10], [0, 0, 0], 1, own => {
    const { A, B } = perKind(own, 'occ|loose'), s4 = page(own, 's4'), all = own.guide.lists.push([0, own.guide.parts.length - 2, own.guide.parts.length - 1]) - 1;
    for (const shown of [page(own, 's3'), s4]) Object.assign(shown, { shows: all, opens: all });
    Object.assign(s4, { lay: [...s4.lay ?? [], { of: A, at: seat }, { of: B, at: [0, 0, -400] }] });
  });
  assert.deepEqual(found(report), [['cover-hidden', 'loose', 'A']]);
});

/** The second stage puts the late part on, and still looks at the carrier. */
const addsLate = (own: Fixture): void => { Object.assign(page(own, 's4'), { moving: 1, moves: [{ of: 1, start: 0, ms: 500, from: [0, 0, 1], to: [0, 0, 0] }], lay: [{ of: 1, at: [0, 0, 1] }] }); };

test('a stage picture from inside a part of the stage itself is a finding', async () => {
  assert.deepEqual(found(await coversOf([220, 220, 220], await towardsEye(1), 1, addsLate)), [['cover-inside', 'late', 'A']]);
});

test('a stage picture beside all parts of the stage is a finding, and one with a part too small for the measure is not', async () => {
  assert.deepEqual(found(await coversOf([60, 60, 60], [2000, 0, 0], 1, addsLate)), [['cover-hidden', '', 'A']]);
  assert.deepEqual(found(await coversOf([0.2, 0.2, 0.2], [40.3, 0.3, 0], 1, addsLate)), []);
});

test('a stage and a step are named by number, id or title, and what is not there is refused', () => {
  const guide = project(), pages = (stage: string | null, step: string | null): string[] => [...selectPages(guide, stage, step)];
  assert.deepEqual([pages(null, null).length, pages('first stage', null), pages('one', '2'), pages('one', 'put aside'), pages('two', 's4')], [4, ['s1', 's2', 's3'], ['s2'], ['s3'], ['s4']]);
  assert.throws(() => pages('three', null), /no stage three: First stage, Second stage/);
  assert.throws(() => pages('one', '9'), /no step 9/);
  assert.throws(() => pages(null, '1'), /--step needs --stage/);
});

test('the command prints what it found, writes every measure on request and says no to what it does not know', async t => {
  project();
  const out: string[] = [], errors: string[] = [];
  t.mock.method(console, 'log', (text: string) => { out.push(text); });
  t.mock.method(process.stderr, 'write', (text: string) => { errors.push(text); return true; });
  assert.equal(await main(['--dataset', 'blocks', '--fail-on-findings']), 1);
  assert.match(present(out[0], 'the summary'), /^blocks revision \d+: 4 pages in 2 builds, fail\nproblems: camera-inside .*\n {2}camera-inside s1 carrier/);
  assert.equal(await main(['--dataset', 'blocks', '--config', 'kind=B', '--format', 'json', '--full']), 0);
  const short = JSON.parse(present(out[1], 'the report')) as { builds: number; steps?: unknown; full: { path: string } }, full = JSON.parse(fs.readFileSync(short.full.path, 'utf8')) as CameraReport;
  fs.rmSync(path.dirname(short.full.path), { recursive: true });
  assert.deepEqual([short.builds, short.steps, full.steps.length], [1, undefined, 3]);
  assert.match(cameraSummary(full), /3 pages in 1 build,/);
  for (const [argv, why] of [[[], /--dataset is required: blocks/], [['--dataset', 'other'], /no project other: blocks/], [['--dataset', 'blocks', '--config', 'size=1'], /no option size: kind/], [['--dataset', 'blocks', '--config', 'kind=C'], /no build has these options/],
    [['--dataset', 'blocks', '--config', 'kind=A', '--config', 'kind=B'], /each option once/], [['--dataset', 'blocks', '--min-frame-mm', '0'], /more than 0/], [['--dataset', 'blocks', '--legibility-floor', '0.1', '--legibility-stage', 'one'], /not both/]] as const) {
    assert.equal(await main([...argv]), 2);
    assert.match(errors.at(-1) ?? '', why);
  }
  t.mock.method(process, 'exit', (code: number) => { throw new Error(`exit ${code}`); });
  await assert.rejects(main(['--dataset', 'blocks', '--allow-tight', '--fail-on-findings']), /exit 2/, 'an option without its value does not take the next option for it');
});
