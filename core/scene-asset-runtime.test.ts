// Tools and parts of other projects that a guide only shows. They are drawn like any part and belong to no build.
// Run: node --test core/scene-asset-runtime.test.ts

import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { model, open } from './model.support.ts';

const { manualPartName } = await import('./callout-name.js');
const { must } = await import('./checked.js');
const { applyCanonicalConfigureState } = await import('./configure-state.js');
const { buildHas } = await import('./in-build.js');
const { buildShared } = await import('./loader.js');
const { centerCells } = await import('./meshlib.js');
const { showPage } = await import('./page-player.js');
const { registerScenePlacement } = await import('./project-plugins.js');
const { loadSceneAssetLibrary, sceneAssetCredits, syncSceneAssetSeats } = await import('./scene-asset-runtime.js');
const { partsInEveryVariant } = await import('./matrix-selection-domain.js');
const { ST } = await import('./state.js');
const { MODEL_STATE, setModel } = await import('./state-model.js');
type Library = Parameters<typeof loadSceneAssetLibrary>[3];

const I = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1], shifted = (x: number) => I.map((v, i) => i === 3 ? x : v);
const library = (...names: string[]) => { const scene = new THREE.Group(); for (const name of names) { const mesh = new THREE.Mesh(new THREE.BoxGeometry(2, 2, 2), new THREE.MeshStandardMaterial()); mesh.name = name; scene.add(mesh); } return scene; };
registerScenePlacement({ kind: 'half-wider', matrix: (_, { width }) => shifted((Number(width ?? 250) - 250) / 2) });
const TOOL = {
  format: 'monolith-scene-asset-v1', id: 'tool', label: 'Tool', source: { file: 'tool.step', sha256: 'a'.repeat(64) }, library: 'variants/library/tool/shared.' + 'a'.repeat(64) + '.glb',
  credit: { id: 'maker', name: 'Maker', source: 'https://example.org/tool', licence: 'MIT', licenseUrl: 'https://example.org/licence' },
  parts: [{ id: 'occ_0123456789abcdefabcd', geomId: 'geo_0123456789abcdef', comp: 'tool', name: 'Pulley', path: 'Tool+Pulley', m: I, bounds: [[-1, -1, -1], [1, 1, 1]] }],
};
const placed = (id: string, more = {}) => ({ kind: 'asset', role: 'narration', asset: `variants/library/${id}/asset.json`, label: id, registration: I, ...more });
/** A model with one part of its own and the tool, as they load. */
async function withTool() {
  model({});
  const lib: Library = new Map(), doc = { descriptors: { tool: placed('tool', { placement: { kind: 'half-wider' } }) } };
  const [part] = await loadSceneAssetLibrary(doc, () => Promise.resolve(TOOL), () => Promise.resolve({ scene: library('tool') }), lib);
  setModel('smartObjectDescriptors', doc);
  setModel('cells', []);
  ST._m4 = new THREE.Matrix4();
  buildShared([{ occId: 'own', comp: 'tool', m: shifted(1) }, must(part, 'the tool')], lib);
  const key = 'occ|' + must(part, 'the tool').occId, [mesh] = must(MODEL_STATE.registry.get(key), key).meshes;
  return { key, mesh: must(mesh, key), own: must(MODEL_STATE.registry.get('occ|own')?.meshes[0], 'own') };
}

test('a tool is drawn on the pages that show it, never in Configure, and moves the middle of the model nowhere', async () => {
  const { key, mesh, own } = await withTool();
  assert.deepEqual([mesh.visible, own.visible], [false, true], 'it loads unseen');
  open([{ id: 'one', shows: ['occ|own', key] }]);
  showPage(0, 0);
  assert.deepEqual([mesh.visible, own.visible], [true, true]);
  applyCanonicalConfigureState();
  assert.deepEqual([mesh.visible, own.visible], [false, true]);
  mesh.position.set(1000, 0, -500);
  centerCells();
  assert.deepEqual(MODEL_STATE.cells[0]?.root.position.toArray(), [-10, 0, 0]);
});

test('a build that lists its own parts keeps the tool, unless it is left out by name', async () => {
  const { key } = await withTool();
  assert.deepEqual([{ keep: new Set(['occ|own']) }, { keep: new Set(['occ|own']), exclude: new Set([key]) }].map(build => buildHas(build, key)), [true, false]);
});

test('a tool that goes by the size of the model moves with it, and keeps its place on the page', async () => {
  const { mesh } = await withTool();
  mesh.position.x += 4;
  const spots = [350, 250].map(width => { syncSceneAssetSeats({ width }); return [mesh.userData.seat?.x, mesh.position.x]; });
  assert.deepEqual(spots, [[50, 54], [0, 4]]);
});

test('a tool has its own name and credits who made it', async () => {
  const { key } = await withTool();
  assert.equal(manualPartName(key), 'Pulley');
  assert.deepEqual(sceneAssetCredits().map(({ id }) => id), ['maker']);
});

test('parts of another project are borrowed: that project loads once and its parts are named apart', async () => {
  const part = (occId: string, comp: string) => ({ occId, comp, name: comp + ':1', path: 'Unit:1+' + comp + ':1', geomId: 'geo_' + comp, m: shifted(2) }), asked: string[] = [], lib: Library = new Map();
  const manifest = { unit: { parts: [part('occ_aa', 'block'), part('occ_bb', 'pin'), part('occ_cc', 'unused'), { ...part('occ_dd', 'block'), meshFrame: I }] } };
  const borrow = (assets: Record<string, object>, into: Library = new Map(), from: Parameters<typeof loadSceneAssetLibrary>[4] = project => { asked.push(project); return Promise.resolve({ manifest, scene: library('block', 'pin', 'unused') }); }) =>
    loadSceneAssetLibrary({ descriptors: Object.fromEntries(Object.keys(assets).map(id => [id, placed(id, { registration: shifted(10) })])) }, url => Promise.resolve(assets[url.split('/')[2] ?? '']), () => Promise.reject(new Error('it has no library of its own')), into, from);
  const some = (id: string, ...occurrences: string[]) => ({ format: 'monolith-scene-asset-v1', id, label: 'Unit', project: 'machine', occurrences });
  const parts = await borrow({ left: some('left', 'occ_aa', 'occ_bb'), right: some('right', 'occ_aa') }, lib);
  assert.deepEqual(parts.map(({ occId, comp, name, m }) => [occId, comp, name, m[3]]), [['occ_narr_left_occ_aa', 'machine__block', 'block:1', 3], ['occ_narr_left_occ_bb', 'machine__pin', 'pin:1', 3], ['occ_narr_right_occ_aa', 'machine__block', 'block:1', 3]]);
  assert.deepEqual([[...lib.keys()].sort(), asked], [['machine_block', 'machine_pin'], ['machine']], 'only what is borrowed joins the model');
  const refused: [object, RegExp][] = [[some('left', 'occ_ee'), /machine has no part occ_ee/], [some('left', 'occ_dd'), /is resized by machine/], [some('left', 'occ_aa', 'occ_aa'), /each once/], [{ ...some('left', 'occ_aa'), library: 'x' }, /has only an id/]];
  for (const [left, why] of refused) await assert.rejects(borrow({ left }), why);
  await assert.rejects(loadSceneAssetLibrary({ descriptors: { left: placed('left') } }, () => Promise.resolve(some('left', 'occ_aa')), () => Promise.reject(new Error('none')), new Map()), /cannot load parts of machine/);
});

test('borrowed parts bring the parts that take their place in the other variants', () => {
  const model: Record<string, [string, number]> = { post: ['post', 0], bolt: ['bolt', 10], far_post: ['post', 60], far_bolt: ['bolt', 70], tall_post: ['post', 6], tall_bolt: ['bolt', 16], tall_extra: ['bolt', 40], clip: ['post', 0], foot: ['post', 0] };
  const row = (section: string, codes: string[], ...occurrences: string[]) => ({ id: occurrences.join(), name: '', section, cells: { height: Object.fromEntries(codes.map(code => [code, 'need' as const])) }, occurrences });
  const axes = [{ id: 'height', label: 'Height', values: [{ code: 'S', label: 'S' }, { code: 'T', label: 'T' }] }], rows = [row('tower', ['S'], 'post', 'bolt'), row('tower', ['T'], 'far_post', 'far_bolt', 'tall_post', 'tall_bolt', 'tall_extra'), row('tower', ['S', 'T'], 'clip'), row('base', ['T'], 'foot')];
  const all = partsInEveryVariant(['post', 'bolt'], { axes, rows }, id => { const [geomId, x] = must(model[id], id); return { geomId, m: shifted(x) }; });
  assert.deepEqual([...all], ['post', 'bolt', 'tall_post', 'tall_bolt'], 'and leave the same parts further away, parts of both variants and other sections');
});
