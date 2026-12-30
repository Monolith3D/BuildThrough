import { test } from 'node:test';
import assert from 'node:assert/strict';

globalThis.location = ({ search: '', pathname: '/builder.html', hash: '' }) as unknown as Location;
globalThis.window = globalThis as unknown as Window & typeof globalThis;

const THREE = await import('three');
const { ST } = await import('./state.ts');
const { setModel, MODEL_STATE } = await import('./state-model.ts');
const { setMatrix } = await import('./state-matrix.ts');
const { setProject } = await import('./state-project.ts');
const { CONFIGURATION_STATE, setConfiguration } = await import('./state-configuration.ts');
const { chosenParts, combinedMatrix, currentBuild, drawnParts, ownerOf, partnerOf, setPartners, stageBuild } = await import('./build-projects.ts');
const { loadPartners } = await import('./boot.ts');
const { setPairs } = await import('./project-selector.ts');
const { loadSceneAssetLibrary } = await import('./scene-asset-runtime.ts');
const { DATASETS } = await import('./datasets.ts');
const { guideOf } = await import('./guide.support.ts');
const { setGuide } = await import('./state-guide.ts');
const { datasetRow, loadedProject } = await import('./state-doubles.support.ts');
const { must } = await import('./checked.ts');
import type { MatrixDocument } from './matrix-document.ts';
import type { PairMatrix } from './pairs.ts';

const tree = (axis: string, codes: string[], occurrences: string[] = [], more: Partial<MatrixDocument> = {}): MatrixDocument => ({
  version: 1, sections: [{ id: 'all', label: 'All' }], axes: [{ id: axis, label: axis, values: codes.map(code => ({ code, label: code })) }],
  rows: [{ id: 'parts', name: 'Parts', section: 'all', cells: {}, occurrences }], ...more,
});
const width = { id: 'width', label: 'Width', min: 100, max: 400, step: 50, default: 200 };
function openProject(id: string, matrix: MatrixDocument | null = null): void {
  setProject('projKey', id);
  setProject('DS', datasetRow({ id }));
  setModel('registry', new Map());
  setModel('cells', []);
  setMatrix('MAT', matrix);
  setPartners([]);
  setPairs([]);
}

test('a build lists its projects by name, each with its own choices, and one project is a build too', () => {
  const lamp = tree('colour', ['R', 'G'], ['bulb']), base = tree('colour', ['B', 'W'], ['plate', 'foot']);
  openProject('lamp', lamp);
  setConfiguration('treeCfg', { colour: 'G' });
  assert.deepEqual(currentBuild().projects.map(({ id, role, config }) => [id, role, config]), [['lamp', 'guide', { colour: 'G' }]]);
  setPairs([{ projects: ['base', 'lamp'], rows: [{ target: { project: 'base', occurrences: ['foot'] }, cells: { 'lamp.colour': { R: 'need' } } }] }]);
  setPartners([loadedProject('base', { matrix: base })]);
  setMatrix('MAT', combinedMatrix(lamp));
  setConfiguration('treeCfg', { colour: 'G', 'base.colour': 'W' });
  const build = currentBuild();
  assert.deepEqual(build.projects.map(({ id, config }) => [id, config]), [['base', { colour: 'W' }], ['lamp', { colour: 'G' }]]);
  assert.deepEqual(build.projects.map(project => chosenParts(build, project)), [['plate'], ['bulb']], 'a part the other project replaces is not chosen');
  assert.deepEqual(currentBuild({ colour: 'R', 'base.colour': 'W' }).choices, { 'base.colour': 'W', 'lamp.colour': 'R' });
});

test('a choice that activates competing replacements names all three projects', () => {
  const lamp = tree('colour', ['R', 'G'], ['bulb']);
  openProject('lamp', lamp);
  const replace = (id: string): PairMatrix => ({ projects: [id, 'lamp'], rows: [{
    target: { project: 'lamp', occurrences: ['bulb'] }, cells: { pair: { both: 'out' } }, replaces: true, when: { 'lamp.colour': ['R'] },
  }] });
  setPairs([replace('base'), replace('cap')]);
  setPartners(['base', 'cap'].map(id => loadedProject(id, { matrix: tree(id, ['K']) })));
  const labels = { base: 'Stand', cap: 'Cover', lamp: 'Light' };
  for (const [id, label] of Object.entries(labels)) DATASETS[id] = datasetRow({ id, label });
  try {
    setMatrix('MAT', combinedMatrix(lamp));
    assert.doesNotThrow(() => currentBuild({ colour: 'G' }));
    assert.throws(() => currentBuild({ colour: 'R' }), { message: 'Stand and Cover both replace the same part in Light.' });
  } finally {
    for (const id of Object.keys(labels)) delete DATASETS[id];
  }
});

test('the parts a choice draws are known before anything is loaded, with those the guide brings or borrows', () => {
  const need = (axis: string, code: string) => ({ [axis]: { [code]: 'need' as const } }), row = (id: string, occurrences: string[], cells = {}) => ({ id, name: id, section: 'all', cells, occurrences }), parts = (...ids: string[]) => ({ all: { parts: ids.map(id => ({ occId: id, path: 'Base:1+' + id })) } });
  const lamp = tree('colour', ['R', 'G'], [], { rows: [row('red', ['bulb_r'], need('colour', 'R')), row('green', ['bulb_g'], need('colour', 'G')), row('both', ['stem'])] }), base = tree('kind', ['K'], ['plate', 'foot', 'old']);
  openProject('lamp', lamp);
  setPairs([{ projects: ['base', 'lamp'], rows: [{ target: { project: 'base', occurrences: ['old', 'plate'] }, cells: { pair: { both: 'out' } } }] }]);
  setPartners([loadedProject('base', { matrix: base, manifest: parts('plate', 'foot', 'old') })]);
  setModel('MANIFEST', parts('bulb_r', 'bulb_g', 'stem', 'loose'));
  setGuide('GUIDE', guideOf([{ id: 'stand', stage: 'Lamp', shows: ['occ|stem', 'occ|occ_narr_wrench_grip'] }, { id: 'bulb', stage: 'Lamp', shows: ['occ|bulb_g', 'occ|occ_narr_jig_pin'], moving: ['occ|bulb_g'] }], { cells: { 'occ|occ_narr_wrench_grip': need('colour', 'G') } }));
  setMatrix('MAT', combinedMatrix(lamp));
  const assets = [{ id: 'wrench', asset: { library: 'tools.glb', parts: [{ id: 'grip' }, { id: 'jaw' }] } }, { id: 'jig', asset: { library: '', project: 'fixtures', parts: [{ id: 'pin' }] } }] as unknown as Parameters<typeof drawnParts>[1];
  const drawn = (colour: string) => Object.fromEntries([...drawnParts({ colour, 'base.kind': 'K' }, assets)].map(([from, ids]) => [from, [...ids]]));
  assert.deepEqual(drawn('R'), { base: ['foot'], lamp: ['bulb_r', 'stem', 'loose'] }, 'the tool and the jig are for the green bulb');
  assert.deepEqual(drawn('G'), { base: ['foot'], lamp: ['bulb_g', 'stem', 'loose'], 'tools.glb': ['grip'], fixtures: ['pin'] });
  setMatrix('MAT', combinedMatrix({ ...lamp, rows: [...lamp.rows ?? [], { id: 'opt_green', name: 'Green', section: 'all', kind: 'option', optAxis: 'colour', optCode: 'G', guide: false, cells: {} }] }));
  assert.deepEqual(drawn('G'), { base: ['foot'], lamp: ['bulb_g', 'stem', 'loose'] }, 'a build without a guide draws no tool of its pages');
  setMatrix('MAT', combinedMatrix(lamp));
  const red = currentBuild({ colour: 'R', 'base.kind': 'K' });
  assert.deepEqual(red.projects.map(project => chosenParts(red, project)), [['foot'], ['bulb_r', 'stem']], 'and so are the parts it lists');
  assert.equal(MODEL_STATE.registry.size, 0);
  setGuide('GUIDE', null);
  setModel('MANIFEST', null);
});

test('the owner of a drawn thing answers for the build as it is now, a project beside a fixed one for its own', () => {
  const parts = (...ids: string[]) => ({ all: { parts: ids.map(occId => ({ occId })) } }), entry = (id: string): [string, never] => ['occ|' + id, { meshes: [], occId: id } as never];
  const lamp = tree('colour', ['R', 'G'], [], { dimensions: [width], rows: [{ id: 'red', name: 'red', section: 'all', cells: { colour: { R: 'need' } }, occurrences: ['bulb'] }, { id: 'all', name: 'all', section: 'all', cells: {}, occurrences: ['stem', 'stand'] }] });
  openProject('lamp', lamp);
  setModel('registry', new Map([entry('bulb'), entry('stem'), entry('stand')]));
  setModel('MANIFEST', parts('bulb', 'stem', 'stand'));
  setPairs([{ projects: ['base', 'lamp'], rows: [{ target: { project: 'lamp', occurrences: ['stand'] }, cells: { pair: { both: 'out' } } }] }]);
  setPartners([loadedProject('base', { matrix: tree('kind', ['K']), fixed: { config: { kind: 'K' }, size: { width: 300 } }, registry: new Map([entry('plate')]) })]);
  const says = (colour: string, size: number, id = 'lamp') => { setConfiguration('treeCfg', { colour }); setConfiguration('cfgSize', { width: size }); const { build, project, parts: own } = ownerOf(id); return [project.config, build.size.width, own.map(([key]) => key.slice(4)).join(' ')]; };
  assert.deepEqual([says('R', 150), says('R', 200), says('G', 200)], [[{ colour: 'R' }, 150, 'bulb stem stand'], [{ colour: 'R' }, 200, 'bulb stem stand'], [{ colour: 'G' }, 200, 'stem stand']]);
  assert.deepEqual(says('G', 200, 'base'), [{ kind: 'K' }, 300, 'plate']);
  assert.equal(ownerOf('lamp'), ownerOf('lamp'), 'and works it out once');
  const build = currentBuild();
  assert.equal(currentBuild(), build, 'the same state is the same build');
  setConfiguration('cfgSize', { width: 250 });
  assert.notEqual(currentBuild(), build);
  setPartners([]);
  setPairs([]);
  setModel('MANIFEST', null);
  setModel('registry', new Map());
});

test('a partner with a fixed build stands on the stage only, at its own size', () => {
  openProject('lamp', tree('colour', ['R']));
  setConfiguration('treeCfg', { colour: 'R' });
  setConfiguration('cfgSize', { width: 150 });
  setPartners([loadedProject('base', { matrix: tree('kind', ['K'], [], { dimensions: [width] }), fixed: { config: { kind: 'K' }, size: { width: 300 } } })]);
  assert.deepEqual([currentBuild().projects.map(({ id }) => id), currentBuild().size.width], [['lamp'], 150]);
  assert.deepEqual([stageBuild().projects.map(({ id, config }) => [id, config]), stageBuild().size.width], [[['base', { kind: 'K' }], ['lamp', { colour: 'R' }]], 300]);
  assert.equal(combinedMatrix(tree('colour', ['R'])).combination, undefined, 'and Configure does not learn of it');
  const parts = (...ids: string[]) => ({ all: { parts: ids.map(occId => ({ occId })) } }), out = (project: string, occurrence: string) => ({ target: { project, occurrences: [occurrence] }, cells: { pair: { both: 'out' as const } } });
  setPairs([{ projects: ['base', 'lamp'], rows: [out('lamp', 'stand'), out('base', 'old')] }]);
  setPartners([loadedProject('base', { matrix: tree('kind', ['K']), manifest: parts('plate', 'old'), fixed: { config: { kind: 'K' }, size: {} } })]);
  setModel('MANIFEST', parts('bulb', 'stand'));
  assert.deepEqual([...drawnParts({ colour: 'R' })], [['lamp', new Set(['bulb', 'stand'])], ['base', new Set(['plate'])]], 'both the parts of Configure and those of the pages are drawn');
  assert.deepEqual([...drawnParts({ colour: 'R' }, [], false).keys()], ['lamp'], 'and Configure alone does not ask for the surroundings');
  setModel('MANIFEST', null);
});

const documents: Record<string, unknown> = {
  'p/base/manifest.json': { _main: { parts: [{ occId: 'occ_aa', comp: 'plate', name: 'Plate' }] } }, 'p/base/bindings.json': { bindings: { Steel: 'steel' } }, 'p/base/details.json': { geometryMeta: { plate: { note: 'kept' } } },
  'p/base/matrix.json': tree('kind', ['K'], ['occ_aa'], { dimensions: [width] }), 'p/gen/matrix.json': tree('mode', ['A']),
};
async function load(address: string, pairs: PairMatrix[], broken = ''): Promise<void> {
  const saved = { fetch: globalThis.fetch, location: globalThis.location }, rows = {
    lamp: datasetRow({ id: 'lamp' }),
    base: datasetRow({ id: 'base', base: 'p/base/', lib: 'p/base/shared.glb', manifest: 'p/base/manifest.json', materialBindings: 'p/base/bindings.json', smartObjects: 'p/base/smart.json', partDetails: 'p/base/details.json', matrix: 'p/base/matrix.json', derivedPaths: {} }),
    gen: { ...datasetRow({ id: 'gen', generated: 'frame', base: 'p/gen/', matrix: 'p/gen/matrix.json', derivedPaths: {} }), empty: true },
  };
  for (const [id, row] of Object.entries(rows)) DATASETS[id] = row;
  openProject('lamp');
  ST.spreadRoot = new THREE.Group();
  ST._m4 = new THREE.Matrix4();
  setPairs(pairs);
  globalThis.location = { search: '', pathname: '/builder.html', hash: address } as unknown as Location;
  globalThis.fetch = ((url: string | URL) => {
    const path = String(url), doc = path === broken ? undefined : documents[path];
    return Promise.resolve({ ok: !!doc, status: doc ? 200 : 404, json: () => Promise.resolve(doc ?? {}) });
  }) as unknown as typeof fetch;
  const tool = (name: string) => new THREE.Group().add(Object.assign(new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial()), { name }));
  try { await loadPartners({ loadAsync: path => Promise.resolve({ scene: path.includes('library/') ? tool(path.split('/').at(-2) ?? '') : new THREE.Group() }) }); }
  finally {
    Object.assign(globalThis, saved);
    for (const id of Object.keys(rows)) delete DATASETS[id];
  }
}

test('the projects of an address load beside the open one, each with its own parts and documents', async () => {
  await load('#base+gen+lamp', [{ projects: ['base', 'lamp'], rows: [], assemble: [{ project: 'lamp', partner: 'base' }] }]);
  const base = must(partnerOf('base'), 'base'), gen = must(partnerOf('gen'), 'gen');
  assert.deepEqual([[...base.registry.keys()], base.materialBindings, base.partDetails], [['occ|occ_aa'], { Steel: 'steel' }, { geometryMeta: { plate: { note: 'kept' } } }]);
  assert.equal(MODEL_STATE.registry.size, 0, 'the open project keeps its own parts');
  assert.deepEqual([base.role, gen.role], ['context', 'out'], 'a pair names what a guide needs beside it, and no other project has a part in its pages');
  assert.deepEqual([base.cell?.visible, gen.cell?.visible], [false, false]);
});

test('what the guide borrows it draws itself, so every project of the build that has the part leaves it out', async () => {
  const I = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1], scene = new THREE.Group(), block = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial());
  block.name = 'block';
  scene.add(block);
  const borrowed = { descriptors: { unit: { kind: 'asset', role: 'narration', asset: 'variants/library/unit/asset.json', label: 'Unit', registration: I } } };
  const unit = { format: 'monolith-scene-asset-v1', id: 'unit', label: 'Unit', project: 'twin', occurrences: ['occ_aa'] }, parts = [{ occId: 'occ_aa', comp: 'block', name: 'Block', geomId: 'geo_block', m: I }];
  await loadSceneAssetLibrary(borrowed, () => Promise.resolve(unit), () => Promise.reject(new Error('it has no library of its own')), new Map(), () => Promise.resolve({ manifest: { _main: { parts } }, scene }));
  setModel('smartObjectDescriptors', borrowed);
  try { await load('#base+lamp', []); } finally { setModel('smartObjectDescriptors', null); }
  const base = must(partnerOf('base'), 'base');
  assert.deepEqual([[...base.registry.keys()], base.drawnByGuide], [['occ|occ_aa'], new Set(['occ_aa'])], 'also when it was borrowed from another project with the same model');
});

test('the tools of a guide beside load when they are asked for, and again after a failure', async () => {
  const I = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1], sha = 'a'.repeat(64), placed = (id: string) => ({ kind: 'asset', role: 'narration', asset: `variants/library/${id}/asset.json`, label: id, registration: I });
  const asset = (id: string, occ: string) => ({ format: 'monolith-scene-asset-v1', id, label: id, source: { file: 'tool.step', sha256: sha }, library: `variants/library/${id}/shared.${sha}.glb`, credit: { id: 'maker', name: 'Maker', source: 'https://example.org/tool', licence: 'MIT', licenseUrl: 'https://example.org/licence' }, parts: [{ id: occ, geomId: 'geo_' + id, comp: id, name: id, path: id, m: I, bounds: [[-1, -1, -1], [1, 1, 1]] }] });
  documents['p/base/smart.json'] = { format: 'monolith-smart-objects-v1', descriptors: { jig: placed('jig'), wrench: placed('wrench') } };
  try { await load('#base+lamp', []); } finally { delete documents['p/base/smart.json']; }
  const base = must(partnerOf('base'), 'base'), borrow = must(base.borrow, 'borrow'), kept = globalThis.fetch, asked: string[] = [], own = () => [...base.registry.keys()].length;
  let there = false;
  globalThis.fetch = ((url: string | URL) => { const id = String(url).split('/').at(-2) ?? '', ok = there || id === 'jig'; asked.push(id); return Promise.resolve({ ok, status: ok ? 200 : 404, json: () => Promise.resolve(asset(id, id === 'jig' ? 'occ_a1' : 'occ_b2')) }); }) as unknown as typeof fetch;
  try {
    assert.equal(own(), 1);
    await assert.rejects(borrow(), /404/);
    assert.equal(own(), 1, 'half of them is not drawn');
    there = true;
    await borrow();
    assert.deepEqual([own(), base.cell?.children.length, asked], [3, 2, ['jig', 'wrench', 'jig', 'wrench']]);
    await borrow();
    assert.equal(asked.length, 4, 'what is there is not asked for again');
  } finally { globalThis.fetch = kept; }
});

test('a load that fails leaves nothing in the scene, and partners that go take their parts along', async () => {
  const hung = () => ST.spreadRoot.children.length;
  await assert.rejects(load('#base+gen+lamp', [], 'p/gen/matrix.json'), /Decision tree/);
  assert.equal(hung(), 0);
  await load('#base+gen+lamp', []);
  assert.equal(hung(), 2);
  setPartners([]);
  assert.equal(hung(), 0);
});

test('a guide opened alone brings the build its pair names, and plays without it when that does not load', async t => {
  const told = t.mock.method(console, 'error', () => undefined), pair = (alone: string): PairMatrix[] => [{ projects: ['base', 'lamp'], rows: [], assemble: [{ project: 'lamp', partner: 'base', alone }] }];
  await load('#lamp', pair('K-300'));
  assert.deepEqual(must(partnerOf('base'), 'base').fixed, { config: { kind: 'K' }, size: { width: 300 } });
  for (const [code, broken] of [['X-300'], ['K-300', 'p/base/matrix.json']] as const) {
    await load('#lamp', pair(code), broken);
    assert.equal(partnerOf('base'), null);
  }
  assert.equal(told.mock.callCount(), 2, 'and says so once');
  await assert.rejects(load('#base+lamp', pair('K-300'), 'p/base/matrix.json'), /Decision tree/, 'a project the address names has to load');
  assert.equal(CONFIGURATION_STATE.treeCfg.colour, 'R');
});
