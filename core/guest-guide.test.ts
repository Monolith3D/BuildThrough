// A look into the guide of a project beside the open one: it stands as on its own page, and afterwards nothing has moved.
import { test } from 'node:test';
import assert from 'node:assert/strict';

globalThis.location = ({ search: '', pathname: '/builder.html', hash: '' }) as unknown as Location;
globalThis.window = globalThis as unknown as Window & typeof globalThis;

const THREE = await import('three');
const { allPartners, openProject, partnerOf } = await import('./build-projects.js');
const { must } = await import('./checked.js');
const { loadSceneAssetLibrary } = await import('./scene-asset-runtime.js');
const { beamLength, beamSizes, drawnFrom, openBuild, parts, tree } = await import('./build-scene.support.ts');
const { guideOf } = await import('./guide.support.ts');
const { inGuideOf } = await import('./guest-guide.js');
const { openGuideOfBuild } = await import('./open-guide.js');
const { registerScenePlacement } = await import('./project-plugins.js');
const { showPage } = await import('./page-player.js');
const { CURSOR_STATE, setCursor } = await import('./state-cursor.js');
const { GUIDE_STATE, setGuide } = await import('./state-guide.js');
const { MODEL_STATE } = await import('./state-model.js');
import type { Side, World } from './build-scene.support.ts';

const rail: Side = {
  matrix: tree({ kind: ['K'] }, ['beam', 'occ_aa', 'old'], { dimensions: [beamLength] }), sizes: beamSizes, guide: guideOf([{ id: 'beam', stage: 'Rail', shows: ['occ|beam', 'occ|occ_aa'] }]),
  boxes: { beam: [[-50, 100, 0], [50, 120, 20]], occ_aa: [[-5, 130, 0], [5, 140, 5]], old: [[0, 100, 60], [5, 105, 65]] },
};
const slider: Side = { matrix: tree({ opt: ['O'] }, ['left', 'right', 'dummy']), guide: guideOf([{ id: 'left', stage: 'Slider', shows: ['occ|left'] }, { id: 'both', stage: 'Slider', shows: ['occ|left', 'occ|right', 'occ|dummy'] }]), boxes: { left: [[-60, 0, 0], [-40, 20, 20]], right: [[40, 0, 0], [60, 20, 20]], dummy: [[45, 30, 0], [50, 35, 5]] } };
const lamp: Side = { matrix: tree({ glow: ['G'] }, ['bulb']), boxes: { bulb: [[0, 0, 90], [5, 5, 95]] } };
const world: World = { sides: { lamp: { ...lamp, guide: null }, rail, slider }, pairs: [{ projects: ['rail', 'slider'], assemble: [{ project: 'slider', partner: 'rail' }], rows: [{ target: { project: 'slider', occurrences: ['dummy'] }, cells: { pair: { both: 'out' } } }],
  align: [{ project: 'slider', datum: { occurrences: ['beam'], min: [-50, 0, 0], max: [50, 20, 20], span: 'x' } }] }, { projects: ['lamp', 'slider'], rows: [] }] };
function openAt(id: string, page: number): void {
  openBuild(id, world);
  setGuide('GUIDE', world.sides[id]?.guide ?? null);
  openGuideOfBuild();
  setCursor('cur', page);
  setCursor('t', 1);
  showPage(page, 1);
}
const now = () => ({ id: openProject().id, beside: allPartners().map(({ id }) => id), at: [CURSOR_STATE.cur, CURSOR_STATE.t], cells: [openProject(), ...allPartners()].map(({ cell }) => [cell?.parent?.uuid, cell?.visible, cell?.position.toArray(), cell?.quaternion.toArray(), cell?.scale.toArray()]) });

test('the guide of a project beside shows what its own page shows, and the open guide is given back as it was', () => {
  openAt('rail', 0);
  const own = drawnFrom('beam');
  openAt('slider', 1);
  const before = now(), screen = drawnFrom('left'), { OPEN } = GUIDE_STATE, { BUILD } = MODEL_STATE;
  assert.deepEqual(inGuideOf('rail', () => { showPage(0, 1); return [GUIDE_STATE.OPEN?.pages.map(({ id }) => id), drawnFrom('beam')]; }), [['beam'], own]);
  assert.deepEqual(now(), before);
  assert.ok(GUIDE_STATE.OPEN === OPEN && MODEL_STATE.BUILD === BUILD, 'the very same guide and build');
  showPage(1, 1);
  assert.deepEqual(drawnFrom('left'), screen, 'and the page is drawn as before');
  assert.throws(() => inGuideOf('rail', () => { throw new Error('no picture'); }), /no picture/);
  assert.deepEqual(now(), before, 'also after a picture that failed');
});

test('there is no look into a project without a guide, nor into one that is not beside', () => {
  openAt('slider', 0);
  const seen = parts().length;
  assert.deepEqual([inGuideOf('lamp', () => 1), inGuideOf('unknown', () => 1), parts().length], [undefined, undefined, seen]);
});

test('what the guide beside has borrowed from the open project it draws itself, so that one leaves it out', async () => {
  const I = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1], block = Object.assign(new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial()), { name: 'block' }), scene = new THREE.Group().add(block);
  const borrowed = { descriptors: { unit: { kind: 'asset', role: 'narration', asset: 'variants/library/unit/asset.json', label: 'Unit', registration: I } } }, made = [{ occId: 'occ_aa', comp: 'block', name: 'Block', geomId: 'geo_block', m: I }];
  await loadSceneAssetLibrary(borrowed, () => Promise.resolve({ format: 'monolith-scene-asset-v1', id: 'unit', label: 'Unit', project: 'rail', occurrences: ['occ_aa'] }), () => Promise.reject(new Error('it has no library of its own')), new Map(), () => Promise.resolve({ manifest: { _main: { parts: made } }, scene }));
  const beside = () => inGuideOf('slider', () => { showPage(1, 1); return parts().map(mesh => String(mesh.userData.partKey)).sort(); });
  openAt('rail', 0);
  assert.deepEqual(beside(), ['occ|beam', 'occ|bulb', 'occ|left', 'occ|occ_aa', 'occ|old', 'occ|right']);
  must(partnerOf('slider'), 'slider').smartObjects = borrowed;
  assert.deepEqual(beside(), ['occ|beam', 'occ|bulb', 'occ|left', 'occ|old', 'occ|right']);
  showPage(0, 1);
  assert.ok(parts().some(mesh => mesh.userData.partKey === 'occ|occ_aa'), 'its own page has it');
});

test('what the guide beside has borrowed stands where its own choices place it', async () => {
  const I = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1], block = Object.assign(new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial()), { name: 'block' });
  registerScenePlacement({ kind: 'by-option', matrix: (_, { opt }) => I.map((n, i) => i === 3 && opt === 'O' ? 5 : n) });
  const borrowed = { descriptors: { unit: { kind: 'asset', role: 'narration', asset: 'variants/library/unit/asset.json', label: 'Unit', registration: I, placement: { kind: 'by-option' } } } }, made = [{ occId: 'occ_aa', comp: 'block', name: 'Block', geomId: 'geo_block', m: I }];
  const [part] = await loadSceneAssetLibrary(borrowed, () => Promise.resolve({ format: 'monolith-scene-asset-v1', id: 'unit', label: 'Unit', project: 'rail', occurrences: ['occ_aa'] }), () => Promise.reject(new Error('it has no library of its own')), new Map(), () => Promise.resolve({ manifest: { _main: { parts: made } }, scene: new THREE.Group().add(block) }));
  openAt('rail', 0);
  const slider = must(partnerOf('slider'), 'slider'), tool = new THREE.Mesh();
  tool.userData.seat = new THREE.Vector3();
  slider.smartObjects = borrowed;
  slider.registry.set('occ|' + must(part, 'the borrowed part').occId, { meshes: [tool], name: 'Block' });
  assert.deepEqual(inGuideOf('slider', () => [tool.userData.seat?.x, tool.position.x]), [5, 5]);
});
