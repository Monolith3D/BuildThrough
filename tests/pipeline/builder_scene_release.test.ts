import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { BuildGuide } from '../../core/guide.ts';
import { applyToBundleSettings, releaseStages, stageReleased } from '../../pipeline/builder_stage_release.ts';
import * as packager from '../../pipeline/package_builder_deploy.ts';
import type { Guide, GuideCart, GuidePage } from '../../core/guide.ts';
import { guideOf as named } from '../../core/guide.support.ts';
import { projectSceneAssets } from '../../server/scene_assets.ts';
import { PART_STEP_DIR, STANDARD_COMPONENTS_ENV } from '../../server/standard_components.ts';
import { parse } from '../../server/storage_json.ts';

const { playedScenes, projectSceneDescriptors } = packager;

// Two narration scenes and a belt, beside a project with parts of its own. A site ships a scene while a page names its parts.
const identity = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'scene-release-'));
const folder = (project: string): string => path.join(root, 'variants/projects', project);
after(() => fs.rmSync(root, { recursive: true, force: true }));
const write = (file: string, document: unknown): void => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, JSON.stringify(document)); };
const descriptor = (id: string) => ({ kind: 'asset', role: 'narration', label: id, asset: `variants/library/${id}/asset.json`, registration: identity });
const smart = { format: 'monolith-smart-objects-v1', descriptors: { fixture: descriptor('fixture'), draft: descriptor('draft'), belt: { kind: 'belt', label: 'Existing build belt' } }, extra: { keep: true } };
const occurrence = (id: string): string => `occ|occ_narr_${id}_occ_a1`;
write(path.join(root, 'variants/_settings/builder.json'), {});
write(path.join(folder('sample'), 'manifest.json'), { 'sample:1': { parts: ['one', 'two', 'three'].map((id, at) => ({ occId: id, comp: id, name: id, path: 'Root+' + id, m: [1, 0, 0, 20 * at, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1] })) } });
write(path.join(folder('sample'), 'decision_matrix.json'), { axes: [], rows: [] });
write(path.join(folder('sample'), 'smart_objects.json'), smart);
for (const [id, parent, x] of [['fixture', 'Donor', 0], ['draft', 'Aside', 5]] as const) {
  const library = `variants/library/${id}/shared.${crypto.createHash('sha256').update(id).digest('hex')}.glb`;
  fs.mkdirSync(path.join(root, `variants/library/${id}`), { recursive: true });
  fs.writeFileSync(path.join(root, library), id);
  write(path.join(root, `variants/library/${id}/asset.json`), {
    format: 'monolith-scene-asset-v1', id, label: id, source: { file: `${id}.step`, sha256: 'a'.repeat(64) }, library,
    credit: { id: 'source', name: 'Source', source: 'https://example.org/source', licence: 'MIT', licenseUrl: 'https://example.org/license' },
    parts: [{ id: 'occ_a1', geomId: `geo_${id}`, comp: id, name: `Imported ${id}`, path: `${parent}+Imported ${id}`, m: [1, 0, 0, x, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1], bounds: [[-1, -1, -1], [1, 1, 1]] }],
  });
}

/** A guide whose pages, by stage, each bring in the parts they name from the side. */
function guideOf(stages: Record<string, Record<string, string[]>>, fields: Partial<Guide> = {}): Guide {
  const pages = Object.entries(stages).flatMap(([stage, own]) => Object.entries(own).map(([id, shows]) => ({ id, stage, title: 'Step ' + id, ms: 500, shows, moving: shows })));
  const guide = named(pages, { ...fields, stages: Object.keys(stages).map(id => ({ id, label: 'Stage ' + id })) });
  for (const page of guide.pages) page.moves = [{ of: page.moving, start: 0, ms: 500, from: [50, 0, 0], to: [0, 0, 0] }];
  return guide;
}
const read = (of: Guide, build = {}) => new BuildGuide(of, { has: () => true, config: {}, ...build }).pages.map(page => ({ id: page.id, moves: page.moves, shows: page.shows, drawn: page.drawn, end: page.shows.map(part => page.end(part)) }));

test('a scene is played while a page names its parts, and a stage left out takes its scene along', () => {
  const guide = guideOf({ a: { fixture: ['occ|one'] }, b: { b1: ['occ|two', occurrence('fixture')] } });
  const played = (of: typeof guide): string[] => [...playedScenes(root, folder('sample'), of)];
  assert.deepEqual(played(guide), ['fixture'], 'a page named like a scene plays nothing');
  assert.deepEqual(played(releaseStages(guide, id => id === 'a').guide), []);
});

test('a stage left out leaves no trace, and the others read as before', () => {
  const carts: GuideCart[] = [{ id: 'unit', name: 'Unit', unit: true, at: [[0, 1, null], [3, 10, null]] }];
  const guide = guideOf({ a: { a1: ['occ|one'] }, b: { b1: ['occ|two'], b2: [occurrence('draft')] }, c: { c1: ['occ|three'] } }, { carts });
  guide.atoms = [[guide.lists.push([0, 1]) - 1, 'Bolt'], [10, 'Cover']];
  const settings = { stageReleases: { sample: { b: true } } }, released = releaseStages(guide, id => stageReleased(settings, 'sample', id));
  assert.deepEqual([released.stages, released.reach], [['a', 'c'], ['occ|one', 'occ|three']]);
  const text = JSON.stringify(released.guide);
  for (const gone of ['"a1"', '"c1"', 'Stage a', 'occ|one', 'occ|three', '"unit"', 'Cover']) assert.ok(!text.includes(gone), gone);
  assert.deepEqual(released.guide.atoms.map(([of, name]) => [name, released.guide.lists[of]?.map(at => released.guide.parts[at])]), [['Bolt', ['occ|two']]]);
  assert.deepEqual(read(released.guide), read(guide).slice(1, 3));
  assert.deepEqual(releaseStages(guide, () => true), { guide, stages: [], reach: [] });
  assert.deepEqual(applyToBundleSettings({ ...settings, keep: 1 }, { sample: released.reach, other: [] }), { keep: 1, unreleasedParts: { sample: ['occ|one', 'occ|three'] } });
});

test('an assembly fitted in a stage left out keeps every one it goes into', () => {
  const guide = guideOf({ a: { a1: ['occ|one'] }, b: { b1: ['occ|one'] }, c: { c1: ['occ|one'] } }), of = guide.pages[0]?.shows as number;
  guide.carts = [{ id: 'unit', name: 'Unit', unit: true, at: [[0, of, null], [1, of, 'left'], [1, of, 'right']] }, { id: 'left', at: [[1, of, null]] }, { id: 'right', at: [[1, of, null]] }];
  const released = releaseStages(guide, id => id === 'c');
  assert.deepEqual(released.guide.carts[0]?.at.map(([page, , inside]) => [page, inside]), [[0, 'left'], [0, 'right']]);
});

test('no list names a part of a stage left out, and a copy keeps the parts it is made of and stands for', () => {
  const guide = guideOf({ a: { a1: ['occ|one', 'tmpdup|pair'] }, b: { b1: ['occ|hidden'] }, c: { c1: ['occ|one', 'occ|three'], c2: ['occ|three'] } }), list = (...keys: string[]): number => guide.lists.push(keys.map(key => guide.parts.indexOf(key))) - 1;
  guide.parts.push('occ|stood', 'occ|source');
  const [a1, , c1, c2] = guide.pages as [GuidePage, GuidePage, GuidePage, GuidePage], unit = list('occ|one', 'occ|hidden'), hidden = list('occ|hidden');
  guide.copies = [{ id: 'pair', of: list('occ|source'), standsFor: list('occ|stood'), page: 0, copies: 1, offset: [0, 0, 0] }];
  guide.atoms = [[unit, 'Bolt'], [hidden, 'Cover']];
  guide.carts = [{ id: 'unit', at: [[0, a1.shows, null], [1, unit, null]] }, { id: 'secret', at: [[1, hidden, null], [3, list('occ|hidden', 'occ|three'), null]] }, { id: 'inner', at: [[1, hidden, 'unit']] }];
  Object.assign(c1, { focus: unit, cover: { focus: hidden }, sets: [{ id: 'set', of: unit }], marks: [{ of: unit, faces: ['occ|one', 'occ|hidden'].map(target => ({ target })) }] });
  Object.assign(c2, { acts: list('occ|one') });
  const released = releaseStages(guide, id => id !== 'b').guide, whole = new BuildGuide(released, { has: () => true, config: {} });
  assert.ok(!JSON.stringify(released).includes('occ|hidden'));
  assert.deepEqual(whole.pages.map(page => [page.id, page.about]), [['a1', ['occ|one', 'tmpdup|pair']], ['c1', ['occ|one', 'occ|three']], ['c2', ['occ|one']]]);
  assert.deepEqual(whole.pages.map(page => whole.carts(page).map(({ id, parts }) => [id, parts])), [[['unit', ['occ|one', 'tmpdup|pair']]], [['unit', ['occ|one']]], [['unit', ['occ|one']], ['secret', ['occ|three']]]]);
  assert.deepEqual([whole.pages[1]?.marks, [...whole.pages[1]?.focus() ?? []]], [[{ id: '', parts: ['occ|one'], faces: [{ target: 'occ|one' }] }], ['occ|one']]);
  assert.deepEqual([released.atoms.map(([, name]) => name), released.copies.map(copy => [whole.parts(copy.of), whole.parts(copy.standsFor as number)])], [['Bolt'], [[['occ|source'], ['occ|stood']]]]);
});

/** The guide without the pages of stage `b`, and a list of the parts named. */
const without = (guide: Guide): Guide => releaseStages(guide, id => id !== 'b').guide;
const listing = (guide: Guide) => (...keys: string[]): number => guide.lists.push(keys.map(key => { const at = guide.parts.findIndex(part => (typeof part === 'string' ? part : part[0]) === key); return at < 0 ? guide.parts.push(key) - 1 : at; })) - 1;

test('a stage is not left out while a released page may play only with its parts, and the page and the stage are named', () => {
  for (const fields of [{ acts: ['occ|hidden'] }, { acts: ['occ|base', 'occ|hidden'] }, { acts: [], work: ['occ|hidden'] }, { acts: ['tmpdup|away'] }, { moving: ['occ|hidden'] }]) {
    const guide = guideOf({ a: { a1: ['occ|base'] }, b: { b1: ['occ|other'], b2: ['occ|hidden', 'tmpdup|away'] } }), list = listing(guide);
    Object.assign(guide.pages[0] as GuidePage, Object.fromEntries(Object.entries(fields).map(([name, keys]) => [name, list(...keys)])));
    assert.throws(() => without(guide), /the stage "Stage b" cannot be left out: in some builds the page "Step a1" \(a1\) of a released stage may play only with its parts/, JSON.stringify(fields));
    assert.equal(releaseStages(guide, id => id === 'b').guide.pages.length, 2, 'the other stage can');
  }
});

test('a unit ships when a released stage makes it or shows the whole of it, and one it goes into is only told to be there', () => {
  const guide = guideOf({ a: { a1: ['occ|one', 'occ|two'], a2: ['occ|six'] }, b: { b1: ['occ|hidden'], b2: ['occ|five'] }, c: { c1: ['occ|one', 'occ|two', 'occ|five'] } }), list = listing(guide), inner = list('occ|one', 'occ|two'), nothing = list('occ|hidden');
  guide.carts = [{ id: 'inner', name: 'Inner', unit: true, at: [[0, inner, null], [2, inner, 'larger'], [3, nothing, null]] }, { id: 'larger', name: 'Larger', unit: true, at: [[2, list('occ|one', 'occ|two', 'occ|hidden'), null]] }, { id: 'later', name: 'Later', unit: true, at: [[3, list('occ|five'), null]] }, { id: 'gone', name: 'Gone', unit: true, at: [[2, nothing, 'larger']] }, { id: 'ended', name: 'Ended', unit: true, at: [[0, inner, null], [1, list(), null]] }];
  const released = without(guide), open = new BuildGuide(released, { has: () => true, config: {} });
  assert.doesNotMatch(JSON.stringify(released), /[Ll]arger|[Gg]one|hidden/);
  assert.deepEqual(open.pages.map(page => open.carts(page).map(({ name, unit, parts, inside }) => [name, unit, parts.length, inside])), [[['Inner', true, 2, null], ['Ended', true, 2, null]], [['Inner', true, 2, null]], [['Inner', true, 2, 'unit 1'], ['Later', true, 1, null], ['unit 1', false, 2, null]]]);
  assert.deepEqual(released.carts.map(({ id, at }) => [id, at.map(([, of]) => released.lists[of]?.length === 0)]), [['inner', [false, false]], ['later', [false]], ['ended', [false, true]], ['unit 1', [false]]], 'an entry the guide wrote empty ends its unit, one that lost its parts does not');
});

test('what a released page says of a part of a stage left out goes, with the name it gave it', () => {
  const guide = guideOf({ a: { a1: ['occ|one', 'tmpdup|pair'] }, b: { b1: ['occ|hidden'] } }), list = listing(guide), own = list('occ|one'), hidden = list('occ|hidden'), at = guide.parts.indexOf('occ|hidden'), about = { at: [1, 2, 3] as [number, number, number], on: at, point: [4, 5, 6] as [number, number, number] }, turn = [0, 0, 1, 0] as [number, number, number, number];
  Object.assign(guide.pages[0] as GuidePage, {
    focus: list('occ|one', 'occ|seat', 'occ|off'), lay: [{ of: hidden, at: [9, 9, 9] }, { of: own, turn, about }], moves: [{ of: hidden, start: 0, ms: 1, from: [1, 1, 1], to: [0, 0, 0], cart: 'secret', name: 'Secret' }, { of: own, start: 0, ms: 1, turn: [turn, turn], about }],
    sets: [{ id: 'secret', of: hidden, name: 'Secret' }, { id: 'open', of: own }], marks: [{ id: 'secret', of: hidden }], drawn: [[at, 'secret', 'secret']],
  });
  guide.copies = [{ id: 'pair', of: own, page: 0, copies: 1, offset: [0, 0, 0], lay: [{ of: hidden }, { of: own, turn, about }], destinations: [{ source: 'occ|one', target: 'occ|seat' }, { source: 'occ|hidden', target: 'occ|off' }] }];
  guide.drawn = [{ key: 'occ|one', id: 'one', kind: 'belt', descriptor: 'belt', initialState: 'loose', represents: ['occ|one', 'occ|hidden'] }];
  const released = without(guide), page = new BuildGuide(released, { has: () => true, config: {}, spot: () => [7, 7, 7] }).pages[0];
  assert.doesNotMatch(JSON.stringify(released), /[Ss]ecret|hidden|occ\|off/);
  assert.deepEqual(released.lists[released.pages[0]?.focus ?? -1]?.map(own => released.parts[own]), ['occ|one'], 'the seat of a copy is no part of the page');
  assert.deepEqual([page?.moves.map(move => move.about), page?.start('occ|one').about, page?.sets.map(({ id }) => id), page?.marks, page?.drawn], [[[1, 2, 3]], [1, 2, 3], ['open'], [], []]);
  assert.deepEqual([released.copies[0]?.destinations, released.drawn[0]?.represents], [[{ source: 'occ|one', target: 'occ|seat' }], ['occ|one']]);
});

test('a unit whose parts differ by build ships when the released pages together show all of them', () => {
  const guide = guideOf({ b: { b1: ['occ|common', 'occ|left', 'occ|right'] }, a: { a1: ['occ|common', 'occ|left', 'occ|frame'], a2: ['occ|common', 'occ|right', 'occ|frame'] } }), list = listing(guide), all = list('occ|common', 'occ|left', 'occ|right');
  guide.carts = [{ id: 'carriage', name: 'Carriage', unit: true, at: [[0, all, null]] }, { id: 'larger', name: 'Larger', unit: true, at: [[0, list('occ|common'), null], [0, list('occ|common', 'occ|hidden'), null]] }];
  const open = new BuildGuide(without(guide), { config: {}, has: key => key !== 'occ|right' });
  assert.deepEqual(open.pages.map(page => open.carts(page).map(({ name, parts }) => [name, parts])), [[['Carriage', ['occ|common', 'occ|left']]], [['Carriage', ['occ|common', 'occ|left']]]]);
});

test('what happens to a unit after the last released page neither keeps it back nor puts it into a larger one', () => {
  const guide = guideOf({ x: { x1: ['occ|one', 'occ|hidden'] }, a: { a1: ['occ|one'] }, b: { b1: ['occ|one', 'occ|hidden'] } }), list = listing(guide), one = list('occ|one'), both = list('occ|one', 'occ|hidden');
  guide.carts = [{ id: 'larger', name: 'Larger', unit: true, at: [[0, both, null]] }, { id: 'inner', name: 'Inner', unit: true, at: [[1, one, null], [2, one, 'larger']] }, { id: 'grown', name: 'Grown', at: [[0, one, null], [2, both, null]] }];
  assert.deepEqual(releaseStages(guide, id => id === 'a').guide.carts.map(({ id, at }) => [id, at.map(([page, , inside]) => [page, inside])]), [['inner', [[0, null]]], ['grown', [[0, null]]]]);
});

test('a part that only a copy stands for keeps no name and no unit of a stage left out', () => {
  const guide = guideOf({ a: { a1: ['occ|one', 'tmpdup|pair'] }, b: { b1: ['occ|stood', 'occ|hidden'] } }), list = listing(guide), stood = list('occ|stood'), all = list('occ|stood', 'occ|hidden');
  guide.copies = [{ id: 'pair', of: list('occ|one'), standsFor: stood, page: 0, copies: 1, offset: [0, 0, 0] }];
  Object.assign(guide, { atoms: [[all, 'Secret'], [list('occ|one', 'occ|stood'), 'Bolt']], carts: [{ id: 'secret', name: 'Secret', unit: true, at: [[0, stood, null], [1, all, null]] }] });
  const released = without(guide), open = new BuildGuide(released, { has: () => true, config: {} });
  assert.doesNotMatch(JSON.stringify(released), /[Ss]ecret|hidden/);
  assert.deepEqual([open.parts(released.copies[0]?.standsFor as number), released.atoms.map(([of, name]) => [name, open.parts(of)])], [['occ|stood'], [['Bolt', ['occ|one', 'occ|stood']]]]);
});

test('a later stage keeps a belt an unreleased one threads, in the state it is in by then, and more to come is asked only of the builds that have it', () => {
  const cells = { drive: { all: 'need' as const } }, guide = guideOf({ a: { a1: ['belt|x'] }, b: { b1: ['occ|two', 'belt|x'] } }, { drawn: [{ key: 'belt|x', id: 'x', kind: 'belt', descriptor: 'belt', initialState: 'loose' }] });
  guide.parts = guide.parts.map(part => part === 'belt|x' ? [part, cells] : part);
  for (const [at, states] of [['loose', 'tight'], ['tight', 'tight']].entries()) Object.assign(guide.pages[at] ?? {}, { drawn: [[0, ...states]] });
  const released = releaseStages(guide, id => id !== 'a'), build = { config: { drive: 'all' } };
  assert.deepEqual([released.stages, released.reach], [['a'], [['belt|x', cells]]]);
  assert.deepEqual(read(released.guide, build)[0]?.drawn, [{ key: 'belt|x', from: 'tight', to: 'tight', start: 0, ms: 0 }]);
  assert.deepEqual(read(released.guide, build), read(guide, build).slice(1));
});

test('a released stage moves with the size of the build as it did in the whole guide', () => {
  const still = { dims: [], values: [0] }, wide = { dims: ['width'], values: [0, 100] }, guide = guideOf({ a: { a1: ['occ|one'] }, b: { b1: ['occ|two'] } }, { sizes: { grid: { width: [1, 2] }, shifts: [[still, still, still], [wide, still, still]] as unknown as NonNullable<Guide['sizes']>['shifts'] } });
  guide.pages.forEach((page, at) => { for (const move of page.moves ?? []) move.by = [at, null, null, null]; });
  const released = releaseStages(guide, id => id === 'b').guide, size = { width: 2 };
  assert.equal(released.sizes?.shifts.length, 1);
  assert.deepEqual(read(released, { size }), read(guide, { size }).slice(1));
  assert.deepEqual(read(released, { size })[0]?.moves[0]?.from, [150, 0, 0]);
});

test('a real copy carries the scene its pages play and the sizes the project names, and the bundle check fails once the scene is left out', async () => {
  const bundle = fs.mkdtempSync(path.join(os.tmpdir(), 'scene-bundle-')), base = folder('sample');
  const config = packager.packagerConfig.ROOT, datasetPaths = packager.packagerHooks.datasetPaths;
  try {
    packager.packagerConfig.ROOT = root;
    const files = { root: base, manifest: path.join(base, 'manifest.json'), glb: path.join(base, 'shared.glb'), appearances: path.join(base, 'appearances.json'), matrix: path.join(base, 'decision_matrix.json'), form: null, derived: {} };
    packager.packagerHooks.datasetPaths = () => files as unknown as ReturnType<typeof datasetPaths>;
    fs.writeFileSync(files.glb, 'model');
    write(files.appearances, {});
    const guide = guideOf({ a: { a1: ['occ|one', occurrence('fixture')] } }, { dataset: 'sample', rev: 7 });
    for (const page of guide.pages) page.order = [page.moving];
    write(path.join(root, 'variants/_sequence/sample.json'), { ...guide, pages: guide.pages.map(page => ({ ...page, approved: { said: 'Checked by hand', on: '2026-01-02' } })) });
    const registry = { datasets: { sample: {} } };
    await packager.copyProjectData(bundle, registry, { settings: {}, flags: {}, bundleSettings: {}, everyStage: true });
    write(path.join(bundle, 'variants/_registry/datasets.json'), registry);
    const bundled = path.join(bundle, 'variants/projects/sample/smart_objects.json'), shipped = path.join(bundle, 'variants/_sequence/sample.json');
    const check = (): string[] => { const violations: string[] = []; packager.verifyPlayedScenes(bundle, violations); return violations; };
    assert.deepEqual(JSON.parse(fs.readFileSync(shipped, 'utf8')), guide, 'a site ships the guide, and who approved a page stays with its authors');
    assert.deepEqual(Object.keys((JSON.parse(fs.readFileSync(bundled, 'utf8')) as typeof smart).descriptors).sort(), ['belt', 'fixture'], 'the played scene is carried, the unplayed one is left out');
    assert.ok(fs.existsSync(path.join(bundle, 'variants/library/fixture/asset.json')) && !fs.existsSync(path.join(bundle, 'variants/library/draft')));
    assert.deepEqual(check(), []);
    write(bundled, projectSceneDescriptors(smart, new Set()));
    assert.deepEqual(check(), ['sample: the bundled sequence plays narration scenes the bundle does not carry: fixture']);
    write(shipped, guideOf({ a: { a1: ['occ|one'] } }));
    assert.deepEqual(check(), [], 'nothing played and nothing owed');
    // A project names the file of its sizes: that one ships, a forgotten one stays behind, and a missing one stops the site.
    const sized = { datasets: { sample: { sizes: 'thickness.json' } } }, pack = () => packager.copyProjectData(bundle, sized, { settings: {}, flags: {}, bundleSettings: {}, everyStage: true });
    write(path.join(base, 'thickness.json'), { sheet: 3 });
    write(path.join(base, 'size_recipe.json'), {});
    await pack();
    assert.deepEqual(['thickness.json', 'size_recipe.json'].map(name => fs.existsSync(path.join(bundle, 'variants/projects/sample', name))), [true, false]);
    // Hardware of calculated shapes is in no STEP of the project: its download gets the packs, and no other project brings them.
    const standard = path.join(root, 'standard-components'), named = process.env[STANDARD_COMPONENTS_ENV], index = path.join(bundle, PART_STEP_DIR, 'nuts.json');
    write(path.join(standard, 'catalogue.json'), { parts: {} });
    write(path.join(standard, 'packs/nuts.json'), { toleranceMm: 0.1, parts: {} });
    process.env[STANDARD_COMPONENTS_ENV] = standard;
    try {
      for (const [calculatesShapes, offered] of [[false, true], [true, false], [true, true]] as const) {
        await packager.copyProjectData(bundle, sized, {
          settings: { phaseSurfaces: { sample: { 'builder.step-download': offered } } }, flags: { deliverables: true }, bundleSettings: {}, everyStage: true,
          sizerOf: file => file === 'thickness.json' ? { calculatesShapes, problems: () => [] } : null,
        });
        assert.equal(fs.existsSync(index), calculatesShapes && offered, `calculated ${calculatesShapes}, download ${offered}`);
      }
    } finally {
      if (named === undefined) delete process.env[STANDARD_COMPONENTS_ENV]; else process.env[STANDARD_COMPONENTS_ENV] = named;
    }
    fs.rmSync(path.join(base, 'thickness.json'));
    await assert.rejects(pack, /declared file missing: .*thickness\.json/);
  } finally {
    packager.packagerConfig.ROOT = config;
    packager.packagerHooks.datasetPaths = datasetPaths;
    fs.rmSync(bundle, { recursive: true, force: true });
  }
});

test('descriptors read by the storage parser, whole floats boxed, project the same, and a bundle whose scenes all ship keeps its document', () => {
  const stored = parse(JSON.stringify(smart).replaceAll('[1,0,0,0,', '[1.0,0,0,0,'));
  const projected = projectSceneDescriptors(stored, new Set(['fixture'])) as { descriptors: Record<string, unknown>; extra: unknown };
  assert.deepEqual(Object.keys(projected.descriptors).sort(), ['belt', 'fixture']);
  assert.deepEqual(projected.extra, smart.extra);
  assert.equal(projectSceneDescriptors(stored, new Set(['fixture', 'draft'])), stored, 'nothing unused: the same document, so the bundled file is not rewritten');
});

test('scene files left out are not read or required while the files to copy are collected', () => {
  const bare = fs.mkdtempSync(path.join(os.tmpdir(), 'scene-release-bare-'));
  try {
    fs.writeFileSync(path.join(bare, 'smart_objects.json'), JSON.stringify(smart));
    assert.deepEqual(projectSceneAssets(bare, bare, new Set()), { files: [], partnerFiles: [], references: [] });
    assert.throws(() => projectSceneAssets(bare, bare), /ENOENT/, 'the unfiltered reader still validates its declared inputs');
  } finally { fs.rmSync(bare, { recursive: true, force: true }); }
});
