import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { BuildGuide } from '../../core/guide.ts';
import { applyToBundleSettings, releaseReport, releaseStages, stageReleased } from '../../pipeline/builder_stage_release.ts';
import * as packager from '../../pipeline/package_builder_deploy.ts';
import { publishGuide } from '../../server/publish_guide.ts';
import { projectSceneAssets } from '../../server/scene_assets.ts';
import type { TimelineSequence } from '../../server/sequence/stage-timeline.ts';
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

interface Step { key: string; brings?: string[]; set?: string }
/** A compiled document: per stage the steps, and what each brings in from the side. */
function sequence(stages: Record<string, Step[]>, carts: unknown[] = []): TimelineSequence {
  const all = Object.entries(stages);
  return {
    timelineVersion: 1, stageOrder: all.map(([id]) => id), steps: all.flatMap(([stageId, steps]) => steps.map(({ key }) => ({ key, id: key, stageId, title: 'Step ' + key }))), groups: [], roleGroup: {}, carts,
    stageTimelines: Object.fromEntries(all.map(([id, steps]) => [id, {
      version: 1, id, label: 'Stage ' + id, initial: { visible: [], pose: {}, rotation: {}, rotationPivot: {} },
      segments: steps.map(({ key, brings = [], set }) => ({
        kind: 'step', stepKey: key, durationMs: 500, visibility: { reveal: brings, hide: [] }, focusEffective: [], behaviors: {}, bridgeBefore: { kind: 'bridge', durationMs: 0, visibility: { reveal: [], hide: [] }, tracks: [] },
        ...(set ? { sets: [{ id: set, name: set, members: brings }] } : {}), tracks: brings.map((target, n) => ({ id: `${key}_${n}`, target, channel: 'translation', startMs: 0, durationMs: 500, from: [50, 0, 0], to: [0, 0, 0], ...(set ? { set } : {}) })),
      })),
    }])),
  } as unknown as TimelineSequence;
}
const guideOf = (stages: Record<string, Step[]>, carts?: unknown[]) => publishGuide({ sequence: sequence(stages, carts) });

test('a scene is played while a page names its parts, and a stage left out takes its scene along', () => {
  const guide = guideOf({ a: [{ key: 'fixture', brings: ['occ|one'] }], b: [{ key: 'b1', brings: ['occ|two', occurrence('fixture')] }] });
  const played = (of: typeof guide): string[] => [...playedScenes(root, folder('sample'), of)];
  assert.deepEqual(played(guide), ['fixture'], 'a page named like a scene plays nothing');
  assert.deepEqual(played(releaseStages(guide, id => id === 'a').guide), []);
});

test('a stage left out leaves no trace, takes along the stages that take up its unit, and the others read as before', () => {
  const carts = [{ id: 'unit', label: 'Unit', unit: true, history: [{ step: 'a1', add: ['occ|one'] }, { step: 'c1', add: ['occ|three'] }] }];
  const guide = guideOf({ a: [{ key: 'a1', brings: ['occ|one'], set: 'unit' }], b: [{ key: 'b1', brings: ['occ|two'] }, { key: 'b2', brings: [occurrence('draft')] }], c: [{ key: 'c1', brings: ['occ|three'], set: 'unit' }] }, carts);
  const settings = { stageReleases: { sample: { b: true, c: true } } }, released = releaseStages(guide, id => stageReleased(settings, 'sample', id));
  assert.deepEqual([released.stages, Object.keys(released.heldBack), released.reach], [['a', 'c'], ['c'], ['occ|one', 'occ|three']]);
  assert.deepEqual(releaseReport('sample', released), ['sample: a not released', 'sample: c held back because it uses cart Unit, which Stage a (a) changes first']);
  const text = JSON.stringify(released.guide);
  for (const gone of ['"a1"', '"c1"', 'Stage a', 'occ|three']) assert.ok(!text.includes(gone), gone);
  const read = (of: typeof guide) => new BuildGuide(of, { has: () => true, config: {} }).pages.filter(page => page.stage.id === 'b').map(page => ({ id: page.id, moves: page.moves, shows: page.shows, end: page.shows.map(part => page.end(part)) }));
  assert.deepEqual(read(released.guide), read(guide));
  assert.deepEqual(releaseStages(guide, () => true), { guide, stages: [], heldBack: {}, reach: [] });
  assert.deepEqual(applyToBundleSettings({ ...settings, keep: 1 }, { sample: released.reach, other: [] }), { keep: 1, unreleasedParts: { sample: ['occ|one', 'occ|three'] } });
});

test('a belt left out holds back the stage that still shows it, and more to come is asked only of the builds that have it', () => {
  const compiled = sequence({ a: [{ key: 'a1', brings: ['occ|one'] }], b: [{ key: 'b1', brings: ['occ|two'] }], c: [{ key: 'c1', brings: ['occ|three'] }] });
  const stage = compiled.stageTimelines?.a, later = compiled.stageTimelines?.b;
  assert.ok(stage && later);
  stage.smartObjects = [{ id: 'x', kind: 'belt', descriptor: 'belt', initialState: 'loose', buildCells: { drive: { all: 'need' } }, stepStates: { a1: 'tight' } }];
  Object.assign(stage.segments[0] ?? {}, { tracks: [], visibility: { reveal: ['belt|x'], hide: [] } });
  later.initial.visible = ['belt|x'];
  const released = releaseStages(publishGuide({ sequence: compiled }), id => id !== 'a');
  assert.deepEqual([released.stages, released.heldBack], [['a', 'b'], { b: 'it shows what Stage a (a) draws first' }]);
  assert.deepEqual(released.reach, [['belt|x', { drive: { all: 'need' } }], 'occ|two']);
});

test('a size moves what waits from the start of a stage, what a page leaves standing and the copies of it', () => {
  const compiled = sequence({ a: [{ key: 'a1', brings: ['occ|one'] }, { key: 'a2', brings: ['occ|two'] }, { key: 'a3', brings: ['occ|three'] }], b: [{ key: 'b1', brings: ['occ|two'] }] });
  const stage = compiled.stageTimelines?.a;
  assert.ok(stage);
  stage.initial = { ...stage.initial, visible: ['occ|two'], pose: { 'occ|two': [0, 9, 0] } };
  const [first, second, third] = stage.segments;
  assert.ok(first && second && third);
  first.tracks[0] = { ...first.tracks[0], to: [5, 0, 0] } as typeof first.tracks[0];
  third.tracks.push({ id: 'home', target: 'occ|two', channel: 'translation', startMs: 0, durationMs: 500, from: [0, 0, 0], to: [0, 0, 0] });
  stage.narrationDuplicates = [{ id: 'more', sourceTarget: 'occ|one', createdAtStepKey: 'a2', copies: 1, offset: [0, 0, 9] }];
  const table = { dims: [], values: [0] }, family = { size: {}, grid: {}, moves: Array.from({ length: 4 }, () => [table, table, table]), poses: { a: { 'occ|two': 0 } }, pivots: {}, tracks: { a1_0: { to: 1 }, a2_0: { from: 2 }, home: { to: 3 } }, offGridMm: 0 };
  const guide = publishGuide({ sequence: { ...compiled, authority: { version: 1, authoring: 'sequence', joinGraphRev: 7 } }, playback: { format: '', dataset: '', graphRev: 7, families: { wide: family } } as unknown as NonNullable<Parameters<typeof publishGuide>[0]['playback']> });
  const open = new BuildGuide(guide, { has: () => true, config: {}, shift: by => [100 * ((by.wide ?? -1) + 1), 0, 0] });
  const starts = (id: string, part: string): number | undefined => open.find(id)?.start(part).at[0];
  const seated = publishGuide({ sequence: { ...sequence({ a: [{ key: 'a1', brings: ['occ|one'] }, { key: 'a2', brings: ['occ|two'] }] }), authority: { version: 1, authoring: 'sequence', joinGraphRev: 7 } }, playback: { format: '', dataset: '', graphRev: 7, families: { wide: { ...family, poses: {}, tracks: { a1_0: { to: 1 } } } } } as unknown as NonNullable<Parameters<typeof publishGuide>[0]['playback']> });
  assert.equal(new BuildGuide(seated, { has: () => true, config: {}, shift: () => [200, 0, 0] }).find('a2')?.start('occ|one').at[0], 200, 'a part at its seat moves with the size too');
  assert.equal(starts('a1', 'occ|two'), 100, 'it waits where the stage starts it');
  assert.deepEqual([open.find('a1')?.end('occ|one').at[0], starts('a2', 'occ|one'), starts('a3', 'occ|one')], [205, 205, 205], 'it stays where it was left');
  assert.equal(starts('a2', 'occ|two'), 350, 'it starts where its move does');
  assert.equal(open.lays(guide.copies[0]?.lay)('occ|one').at[0], 205, 'a copy lies as its part did then');
  assert.equal(starts('b1', 'occ|two'), 50, 'the next stage starts from its own places');
});

test('a real copy carries the scene its pages play, and the bundle check fails once it is left out', async () => {
  const bundle = fs.mkdtempSync(path.join(os.tmpdir(), 'scene-bundle-')), base = folder('sample');
  const config = packager.packagerConfig.ROOT, datasetPaths = packager.packagerHooks.datasetPaths;
  try {
    packager.packagerConfig.ROOT = root;
    const files = { root: base, manifest: path.join(base, 'manifest.json'), glb: path.join(base, 'shared.glb'), appearances: path.join(base, 'appearances.json'), matrix: path.join(base, 'decision_matrix.json'), form: null, derived: {} };
    packager.packagerHooks.datasetPaths = () => files as unknown as ReturnType<typeof datasetPaths>;
    fs.writeFileSync(files.glb, 'model');
    write(files.appearances, {});
    const seq = sequence({ a: [{ key: 'a1', brings: ['occ|one', occurrence('fixture')] }] });
    write(path.join(root, 'variants/_sequence/sample.json'), { version: 2, _rev: 7, format: 'monolith-sequence-doc-v2', dataset: 'sample', seq });
    const registry = { datasets: { sample: { seq: 'sample' } } };
    await packager.copyProjectData(bundle, registry, { settings: {}, flags: {}, bundleSettings: {}, everyStage: true });
    write(path.join(bundle, 'variants/_registry/datasets.json'), registry);
    const bundled = path.join(bundle, 'variants/projects/sample/smart_objects.json'), shipped = path.join(bundle, 'variants/_sequence/sample.json');
    const check = (): string[] => { const violations: string[] = []; packager.verifyPlayedScenes(bundle, violations); return violations; };
    assert.deepEqual(JSON.parse(fs.readFileSync(shipped, 'utf8')), JSON.parse(JSON.stringify(publishGuide({ sequence: seq, rev: 7, dataset: 'sample' }))), 'a site ships the published guide');
    assert.deepEqual(Object.keys((JSON.parse(fs.readFileSync(bundled, 'utf8')) as typeof smart).descriptors).sort(), ['belt', 'fixture'], 'the played scene is carried, the unplayed one is left out');
    assert.ok(fs.existsSync(path.join(bundle, 'variants/library/fixture/asset.json')) && !fs.existsSync(path.join(bundle, 'variants/library/draft')));
    assert.deepEqual(check(), []);
    write(bundled, projectSceneDescriptors(smart, new Set()));
    assert.deepEqual(check(), ['sample: the bundled sequence plays narration scenes the bundle does not carry: fixture']);
    write(shipped, guideOf({ a: [{ key: 'a1', brings: ['occ|one'] }] }));
    assert.deepEqual(check(), [], 'nothing played and nothing owed');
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
