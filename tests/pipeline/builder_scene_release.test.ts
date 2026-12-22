import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import * as packager from '../../pipeline/package_builder_deploy.ts';
import { applyToBundleSettings, choiceReport, keepEveryStage, prepareStageRelease, stageChoices, withholdStages } from '../../pipeline/builder_stage_release.ts';
import { sequenceDocProblems } from '../../core/sequence-storage.ts';
import { projectSceneAssets } from '../../server/scene_assets.ts';
import { parse } from '../../server/storage_json.ts';

globalThis.location = ({ search: '', pathname: '/builder.html' }) as Location;
const { playedSceneDescriptors, projectSceneDescriptors } = packager;

// Two narration scenes whose imported part sits under the donor's CAD assembly `Donor` (fixture) and, at another seat,
// under `Aside` (draft), in three projects: `sample` has its physical part under its own assembly `Root`, `coupled` has
// it under `Donor`, `split` has two under `Donor`, and `bare` has two parts with no occurrence id, the second under
// `Donor`. Playback is the real one: the headless Builder boot and its resolvers.
const identity = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'scene-release-'));
const folder = (project: string): string => path.join(root, 'variants/projects', project);
after(() => fs.rmSync(root, { recursive: true, force: true }));
const write = (file: string, document: unknown): void => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, JSON.stringify(document)); };
const descriptor = (id: string) => ({ kind: 'asset', role: 'narration', label: id, asset: `variants/library/${id}/asset.json`, registration: identity });
const smart = { format: 'monolith-smart-objects-v1', descriptors: { fixture: descriptor('fixture'), draft: descriptor('draft'), belt: { kind: 'belt', label: 'Existing build belt' } }, extra: { keep: true } };
const occurrence = (id: string): string => `occ|occ_narr_${id}_occ_a1`;
write(path.join(root, 'variants/_settings/builder.json'), {});
for (const [project, parts] of Object.entries({ sample: ['Root+physical'], coupled: ['Donor+physical'], split: ['Donor+one', 'Donor+two'], bare: ['Root+first', 'Donor+second'] })) {
  write(path.join(folder(project), 'manifest.json'), { [`${project}:1`]: { parts: parts.map((part, at) => ({
    ...(project === 'bare' ? { c: [at + 1, 0, 0] } : { occId: part.split('+')[1] }), comp: part.split('+')[1], name: part, path: part, sourcePath: part, m: [1, 0, 0, 20 + at, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],
  })) } });
  write(path.join(folder(project), 'decision_matrix.json'), { axes: [], rows: [] });
  write(path.join(folder(project), 'smart_objects.json'), smart);
}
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

interface Stage { initial?: { visible?: string[] }; segments?: Record<string, unknown>[]; narrationDuplicates?: Record<string, unknown>[] }
/** A stage-timeline sequence document: one stage per entry, each with the one step `<stage>1` unless it lists its own. */
function sequence(stages: Record<string, Stage>, more: Record<string, unknown> = {}): { seq: Record<string, unknown> } {
  const state = { visible: [], pose: {}, rotation: {}, rotationPivot: {} };
  const timelines = Object.fromEntries(Object.entries(stages).map(([id, stage]) => [id, {
    version: 1, id, label: id, ...stage, initial: { ...state, ...stage.initial },
    segments: stage.segments ?? [{ kind: 'step', stepKey: `${id}1`, durationMs: 500, tracks: [] }],
  }]));
  const steps = Object.entries(timelines).flatMap(([id, stage]) => stage.segments.map(segment => ({ key: String(segment.stepKey), id: String(segment.stepKey), stageId: id, title: 'Step' })));
  return { seq: { timelineVersion: 1, stageOrder: Object.keys(stages), steps, groups: [], roleGroup: {}, carts: [], stageTimelines: timelines, ...more } };
}
const played = (document: unknown, project = 'sample'): Promise<string[]> => playedSceneDescriptors({ root, projectDir: folder(project), project, document });
const context = (sourceTarget: string): Stage => ({
  segments: [{ kind: 'step', stepKey: 'a1', durationMs: 500, tracks: [], bridgeBefore: { durationMs: 100, visibility: { reveal: ['tmpdup|view'] } } }],
  narrationDuplicates: [{ kind: 'context', id: 'view', sourceTarget, createdAtStepKey: 'a1', copies: 1, offset: [0, 0, 5] }],
});

test('a shown group holds what playback says it holds: an occurrence it is the roleGroup home of', async () => {
  const document = sequence({ a: { initial: { visible: ['assembly'] } } }, { groups: [{ id: 'assembly' }], roleGroup: { [occurrence('fixture')]: 'assembly' } });
  assert.deepEqual(await played(document), ['fixture']);
});

test('a shown group holds what its descendants through parent hold, and an unrelated group holds nothing shown', async () => {
  const groups = [{ id: 'assembly' }, { id: 'leaf', parent: 'assembly', members: [occurrence('fixture')] }, { id: 'aside', members: [occurrence('draft')] }];
  assert.deepEqual(await played(sequence({ a: { initial: { visible: ['assembly'] } } }, { groups })), ['fixture']);
});

test('a narration copy of a group plays the scene occurrence the group is the home of', async () => {
  assert.deepEqual(await played(sequence({ a: context('assembly') }, { groups: [{ id: 'assembly' }], roleGroup: { [occurrence('draft')]: 'assembly' } })), ['draft']);
});

test('a scene under the CAD assembly of the project parts is carried: a group takes it in by its source path', async () => {
  // Nothing in the sequence names the scene: the physical part is the group's only listed member, and the imported
  // part joins the group at load because it sits under the same CAD assembly (core/instance.ts inferredPathGroup).
  const document = sequence({ a: context('assembly') }, { groups: [{ id: 'assembly', members: ['occ|physical'] }], roleGroup: { 'occ|physical': 'assembly' } });
  assert.equal(JSON.stringify(document).includes('occ_narr_'), false, 'no reading of the sequence text finds the scene');
  assert.deepEqual(await played(document, 'coupled'), ['fixture']);
  assert.deepEqual(await played(document), [], 'the same guide over a project whose parts sit under another assembly');
  // Two homes with no common parent: with every build's parts loaded at once the scene joins neither group, and a
  // build that loads only the first part puts it in the copied one. What a build would decide is not asked: it ships.
  const split = sequence({ a: context('first') }, { groups: [{ id: 'first' }, { id: 'second' }], roleGroup: { 'occ|one': 'first', 'occ|two': 'second' } });
  assert.deepEqual(await played(split, 'split'), ['fixture']);
});

test('a step key that equals a descriptor id plays nothing, and a scene only a withheld stage shows is not played', async () => {
  const document = sequence({
    a: { segments: [{ kind: 'step', stepKey: 'fixture', durationMs: 500, tracks: [] }] },
    b: { initial: { visible: [occurrence('fixture')] } },
  });
  assert.deepEqual(await played(document), ['fixture'], 'the whole guide plays it in stage b');
  assert.deepEqual(await played(withholdStages(document, ['b']).document), []);
});

test('a scene shown only while a step plays, revealed and hidden again by it, is played', async () => {
  const segments = [{ kind: 'step', stepKey: 'a1', durationMs: 500, tracks: [], visibility: { reveal: [occurrence('draft')], hide: [occurrence('draft')] } }];
  assert.deepEqual(await played(sequence({ a: { segments } })), ['draft']);
});

test('a scene a step moves through its group, or switches on for one build, is played', async () => {
  const move = { id: 'move', target: 'assembly', channel: 'translation', startMs: 0, durationMs: 500, from: [1, 0, 0], to: [0, 0, 0] };
  const moved = sequence({ a: { segments: [{ kind: 'step', stepKey: 'a1', durationMs: 500, tracks: [move] }] } }, { groups: [{ id: 'assembly' }], roleGroup: { [occurrence('fixture')]: 'assembly' } });
  assert.deepEqual(await played(moved), ['fixture']);
  const cell = sequence({ a: {} });
  Object.assign((cell.seq.steps as Record<string, unknown>[])[0] ?? {}, { bCell: { [`${occurrence('draft')}#build:type=FL`]: true, [`${occurrence('fixture')}#build:type=FL`]: false } });
  assert.deepEqual(await played(cell), ['draft']);
});

test('a real copy carries the scene a part with no occurrence id couples, and the bundle check fails once it is left out', () => {
  // The Builder keys a part with no occurrence id by its component, centre and rotation (core/loader.ts), so the two
  // parts of `bare` are two occurrences and the second one's group takes the imported part in by its source path.
  const bundle = fs.mkdtempSync(path.join(os.tmpdir(), 'scene-bundle-'));
  const config = packager.packagerConfig.ROOT, datasetPaths = packager.packagerHooks.datasetPaths;
  const second = 'occ|second@20,0,0@100,0,0,0,100,0', base = folder('bare');
  try {
    packager.packagerConfig.ROOT = root;
    const files = { root: base, manifest: path.join(base, 'manifest.json'), glb: path.join(base, 'shared.glb'), appearances: path.join(base, 'appearances.json'), matrix: path.join(base, 'decision_matrix.json'), form: null, derived: {} };
    packager.packagerHooks.datasetPaths = () => files as unknown as ReturnType<typeof datasetPaths>;
    fs.writeFileSync(files.glb, 'model');
    write(files.appearances, {});
    write(path.join(root, 'variants/_sequence/bare.json'), sequence({ a: context('assembly') }, { groups: [{ id: 'assembly', members: [second] }], roleGroup: { [second]: 'assembly' } }));
    const registry = { datasets: { bare: { seq: 'bare' } } };
    packager.copyProjectData(bundle, registry, { settings: {}, flags: {}, bundleSettings: {}, stageRelease: keepEveryStage() });
    write(path.join(bundle, 'variants/_registry/datasets.json'), registry);
    const bundled = path.join(bundle, 'variants/projects/bare/smart_objects.json');
    const check = (): string[] => { const violations: string[] = []; packager.verifyPlayedScenes(bundle, violations); return violations; };
    assert.deepEqual(Object.keys((JSON.parse(fs.readFileSync(bundled, 'utf8')) as typeof smart).descriptors).sort(), ['belt', 'fixture'], 'the played scene is carried, the unplayed one is left out');
    assert.ok(fs.existsSync(path.join(bundle, 'variants/library/fixture/asset.json')) && !fs.existsSync(path.join(bundle, 'variants/library/draft')));
    assert.deepEqual(check(), []);
    write(bundled, projectSceneDescriptors(smart, new Set()));
    assert.deepEqual(check(), ['bare: the bundled sequence plays narration scenes the bundle does not carry: fixture']);
    write(path.join(bundle, 'variants/_sequence/bare.json'), sequence({ a: {} }));
    assert.deepEqual(check(), ['bare: the bundled sequence plays narration scenes the bundle does not carry: fixture'], 'the second part still couples the scene');
    packager.packagerHooks.datasetPaths = () => ({ root: folder('sample') }) as ReturnType<typeof datasetPaths>;
    assert.deepEqual(check(), [], 'over a project that does not couple it, nothing played and nothing owed');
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

const seg = (stepKey: string) => ({
  kind: 'step', stepKey, durationMs: 500, tracks: [],
  visibility: { reveal: [], hide: [] }, focusEffective: [], behaviors: {},
  bridgeBefore: { kind: 'bridge', durationMs: 0, visibility: { reveal: [], hide: [] }, tracks: [] },
});

test('withholding stages prunes seq.authority.stages so partial and full stage withholding remain valid', async () => {
  const base = sequence({ a: { segments: [seg('a1')] }, b: { segments: [seg('b1')] } }, {
    authority: { version: 1, authoring: 'sequence', joinGraphRev: 7, stages: { a: { joinGraphRev: 7 }, b: { joinGraphRev: 7 } } },
  });
  const doc = { version: 2, _rev: 7, format: 'monolith-sequence-doc-v2', dataset: 'sample', seq: base.seq };
  const partial = withholdStages(doc, ['b']).document as { seq: { stageOrder: string[]; authority: { stages: Record<string, unknown> } } };
  assert.deepEqual(sequenceDocProblems(partial), [], 'partial withholding stays valid');
  assert.deepEqual(Object.keys(partial.seq.authority.stages), ['a'], 'authority.stages drops only withheld stages');
  const full = withholdStages(doc, ['a', 'b']).document as { seq: { stageOrder: string[]; authority: { stages: Record<string, unknown> } } };
  assert.deepEqual(sequenceDocProblems(full), [], 'withholding every stage stays valid');
  assert.deepEqual(full.seq.authority.stages, {}, 'authority.stages clears when every stage is withheld');
  const release = await prepareStageRelease([{
    project: 'sample', seq: 'sample', sequenceText: JSON.stringify(doc),
    matrixText: JSON.stringify({ axes: [], rows: [] }),
    manifestText: fs.readFileSync(path.join(folder('sample'), 'manifest.json'), 'utf8'),
  }], { stageReleases: {} });
  assert.deepEqual(release.withheld.get('sample'), ['a', 'b'], 'prepareStageRelease accepts full withholding on an authoritative sequence');
});

test('a stage released by choice ships with its rule, and a rule that names nothing real is refused', async () => {
  const doc = { version: 2, _rev: 1, format: 'monolith-sequence-doc-v2', dataset: 'sample', seq: sequence({ a: { segments: [seg('a1')] }, b: { segments: [seg('b1')] }, c: { segments: [seg('c1')] } }).seq };
  const source = {
    project: 'sample', seq: 'sample', sequenceText: JSON.stringify(doc),
    matrixText: JSON.stringify({ axes: [{ id: 'finish', values: [{ code: 'raw' }, { code: 'oiled' }, { code: 'painted' }] }], rows: [] }),
    manifestText: fs.readFileSync(path.join(folder('sample'), 'manifest.json'), 'utf8'),
  };
  const settings = (stages: Record<string, unknown>) => ({ withheldSurfacePaths: { sample: { 'builder.stage-preview': { finish: ['raw', 'oiled'] } } }, stageReleases: { sample: stages } });
  const release = await prepareStageRelease([source], settings({ a: true, b: { finish: ['oiled'] } }));
  assert.deepEqual(release.withheld.get('sample'), ['c'], 'a stage released for nobody still stays out of the bundle');
  assert.deepEqual(applyToBundleSettings({ stageReleases: { sample: { a: true } } }, release).stageReleases, { sample: { b: { finish: ['oiled'] } } }, 'the reader gets the rule and nothing else');
  assert.deepEqual(choiceReport(release), ['sample: b also opens where the guide is withheld, for finish oiled']);
  assert.equal('stageReleases' in applyToBundleSettings({ stageReleases: { sample: { a: true } } }, await prepareStageRelease([source], settings({ a: true, b: true, c: true }))), false, 'plain switches leave the bundle settings as they were');
  for (const [stages, reason] of [
    [{ z: { finish: ['oiled'] } }, /stageReleases\.sample\.z: the guide has no such stage/], [{ b: { colour: ['oiled'] } }, /no option field colour/],
    [{ b: { finish: ['waxed'] } }, /finish has no value waxed/], [{ b: { finish: ['painted'] } }, /not withheld for finish painted.*Use true/],
    [{ b: { finish: [] } }, /must be true, false or option fields/], [{ b: ['oiled'] }, /must be true, false or option fields/],
  ] as const) assert.throws(() => stageChoices([source], settings(stages)), reason);
});
