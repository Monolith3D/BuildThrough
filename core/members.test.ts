import { test } from 'node:test';
import assert from 'node:assert/strict';

globalThis.location = ({ search: '', pathname: '/builder.html', hash: '', hostname: 'build.example.org', href: 'https://build.example.org/builder.html' }) as unknown as Location;
globalThis.window = globalThis as unknown as Window & typeof globalThis;

const THREE = await import('three');
const { ST } = await import('./state.js');
const { setMatrix } = await import('./state-matrix.js');
const { setModel } = await import('./state-model.js');
const { setProject } = await import('./state-project.js');
const { setConfiguration, CONFIGURATION_STATE } = await import('./state-configuration.js');
const { playbackSlot, memberSlot, setSlots, slots } = await import('./member-slots.js');
const { combineMatrices } = await import('./pairs.js');
const { loadMemberDataset, registerMembers, setBuildState } = await import('./boot.js');
const { memberProblems, prepareMembers, syncMembers } = await import('./members.js');
const { registerGeneratorPlugin, registerSceneGenerator } = await import('./project-plugins.js');
const { MODEL_STATE } = await import('./state-model.js');
const { setSizeDocuments } = await import('./size-documents.js');
const { DATASETS } = await import('./datasets.js');
const { PROJECTS } = await import('./projects.js');
const { datasetRow } = await import('./state-doubles.support.ts');
const { at, must } = await import('./checked.js');
import type { MatrixDocument } from './matrix-document.js';
import type { MemberSlot } from './member-slots.js';
import type { PairMatrix } from './pairs.js';
import type { SizeRecipe } from './size-recipe.js';

function resetScene(primaryId: string, primaryDs: ReturnType<typeof datasetRow>) {
  ST.spreadRoot = new THREE.Group();
  ST._m4 = new THREE.Matrix4();
  const root = new THREE.Group();
  ST.spreadRoot.add(root);
  setModel('registry', new Map());
  setModel('variants', []);
  setModel('cells', [{ group: root, root }]);
  setModel('MANIFEST', null);
  setModel('BUILD', null);
  setModel('OCCURRENCE_SLOTS', new Map());
  setModel('OCCURRENCE_SLOT_REP', new Map());
  setProject('projKey', primaryId);
  setProject('dsKey', primaryId);
  setProject('DS', primaryDs);
  setSizeDocuments(null);
  return root;
}

function addBoxMesh(slot: MemberSlot, occId: string, path: string, min: [number, number, number], max: [number, number, number]) {
  const sx = max[0] - min[0], sy = max[1] - min[1], sz = max[2] - min[2];
  const cx = (min[0] + max[0]) / 2, cy = (min[1] + max[1]) / 2, cz = (min[2] + max[2]) / 2;
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(sx, sy, sz), new THREE.MeshBasicMaterial());
  mesh.position.set(cx, cy, cz);
  mesh.userData = { partKey: 'occ|' + occId, cellVi: 0, seat: new THREE.Vector3(cx, cy, cz) };
  must(slot.cells[0], 'slot cell').group.add(mesh);
  slot.registry.set('occ|' + occId, { meshes: [mesh], name: occId, comp: occId, occId, path, vi: 0, members: new Set([0]) });
  return mesh;
}

function createSecondarySlot(id: string, ds: ReturnType<typeof datasetRow>, mat: MatrixDocument): MemberSlot {
  const slot = memberSlot(id, ds);
  const group = new THREE.Group();
  ST.spreadRoot.add(group);
  slot.cells[0] = { group, root: group };
  slot.MAT = mat;
  return slot;
}

function worldMatrixOf(obj: import('three').Object3D): import('three').Matrix4 {
  obj.updateWorldMatrix(true, false);
  return obj.matrixWorld.clone();
}

function relativeTransform(from: import('three').Object3D, to: import('three').Object3D): import('three').Matrix4 {
  return worldMatrixOf(from).invert().multiply(worldMatrixOf(to));
}

function assertMatrixNear(actual: import('three').Matrix4, expected: import('three').Matrix4, label: string, tol = 1e-5) {
  for (let i = 0; i < 16; i++) {
    const a = actual.elements[i] ?? NaN, b = expected.elements[i] ?? NaN;
    assert.ok(Math.abs(a - b) <= tol, `${label} element[${String(i)}]: got ${String(a)}, expected ${String(b)}`);
  }
}

const simpleMatrix = (axisId: string, values: string[], occIds: string[] = []): MatrixDocument => ({
  version: 1,
  sections: occIds.length ? [{ id: 'sec', label: 'Sec' }] : [],
  axes: [{ id: axisId, label: axisId, values: values.map((code, i) => ({ code, label: code, ...(i === 0 ? { default: true } : {}) })) }],
  rows: occIds.length ? [{ id: 'r1', name: 'R1', section: 'sec', cells: { [axisId]: { [at(values, 0)]: 'need' } }, occurrences: occIds }] : [],
});

test('loadMemberDataset creates a hidden cell for empty generated members and prepareMembers loads their scene generators', async () => {
  const primaryDs = datasetRow({ id: 'lead', project: 'lead', matrix: 'p/lead/decision_matrix.json' });
  resetScene('lead', primaryDs);
  const loader = { loadAsync: async () => ({ scene: new THREE.Group() }) };
  const genDs = { ...datasetRow({ id: 'gen', project: 'gen', generated: 'frame', stepAdapter: 'synth-step', base: 'p/gen/', matrix: 'p/gen/decision_matrix.json', seq: 'gen', derivedPaths: {} }), empty: true };
  const plainEmpty = { ...datasetRow({ id: 'blank', project: 'blank' }), empty: true };

  const genSlot = await loadMemberDataset(loader, 'gen', genDs);
  assert.equal(genSlot.cells.length, 1, 'empty generated secondary member gets a scene cell');
  const genGroup = must(genSlot.cells[0], 'generated slot cell').group;
  assert.equal(genGroup.parent, ST.spreadRoot, 'generated cell attaches to spreadRoot');
  assert.equal(genGroup.visible, false, 'generated cell starts hidden');

  const blankSlot = await loadMemberDataset(loader, 'blank', plainEmpty);
  assert.equal(blankSlot.cells.length, 0, 'non-generated empty dataset creates no cell');

  const loadedGen: string[] = [];
  registerSceneGenerator({
    id: 'frame',
    phase: 'before-contributors',
    applies: ds => ds?.generated === 'frame',
    async load({ ds }) { loadedGen.push(String(ds?.project || '')); },
    sync: () => ({ registryChanged: false }),
    dispose() {},
  });

  const savedFetch = globalThis.fetch;
  const savedLocation = globalThis.location;
  const savedDatasets = { lead: DATASETS.lead, gen: DATASETS.gen };
  const savedProjects = { lead: PROJECTS.lead, gen: PROJECTS.gen };
  DATASETS.lead = primaryDs;
  DATASETS.gen = genDs;
  PROJECTS.lead = { label: 'Lead', sets: ['lead'] };
  PROJECTS.gen = { label: 'Gen', sets: ['gen'] };
  globalThis.location = ({ search: '', pathname: '/builder.html', hash: '#lead+gen', hostname: 'build.example.org', href: 'https://build.example.org/builder.html#lead+gen' }) as unknown as Location;
  globalThis.fetch = (async (url: string | URL) => {
    const text = String(url);
    if (text.includes('builder-project') || text.includes('_builder_project')) return { ok: true, status: 200, json: async () => ({ version: 1, sourceRevision: 0, geometryRoles: {}, geometryMeta: { part: { note: 'kept' } }, geometryAppearances: { part: { slots: { 'n:steel': 'n:brass' } } }, phases: {} }) };
    if (text.endsWith('decision_matrix.json')) return { ok: true, status: 200, json: async () => simpleMatrix('mode', ['A']) };
    if (text.includes('/sequence') || text.endsWith('.json')) return { ok: false, status: 404, json: async () => ({}) };
    return { ok: false, status: 404, json: async () => ({}) };
  }) as unknown as typeof fetch;
  try {
    setSlots([playbackSlot()]);
    await prepareMembers((id, ds) => loadMemberDataset(loader, id, ds), () => loader);
    assert.deepEqual(loadedGen, ['gen'], 'scene generator loads for secondary generated member');
    assert.deepEqual(must(slots().find(slot => slot.id === 'gen'), 'gen slot').geometryMeta, { part: { note: 'kept' } }, 'a partner brings its own part links and notes');
    assert.deepEqual(must(slots().find(slot => slot.id === 'gen'), 'gen slot').geometryAppearances, { part: { slots: { 'n:steel': 'n:brass' } } }, 'and its own finishes');
  } finally {
    globalThis.fetch = savedFetch;
    globalThis.location = savedLocation;
    if (savedDatasets.lead) DATASETS.lead = savedDatasets.lead; else delete DATASETS.lead;
    if (savedDatasets.gen) DATASETS.gen = savedDatasets.gen; else delete DATASETS.gen;
    if (savedProjects.lead) PROJECTS.lead = savedProjects.lead; else delete PROJECTS.lead;
    if (savedProjects.gen) PROJECTS.gen = savedProjects.gen; else delete PROJECTS.gen;
  }
});

test('points alignment preserves exact relative world-space transform whether partner or aligned member is primary', () => {
  const chassisMat: MatrixDocument = {
    ...simpleMatrix('tier', ['S'], ['c1']),
    dimensions: [{ id: 'width', label: 'Width', min: 100, max: 400, step: 50, default: 200 }],
  };
  const footMat = simpleMatrix('mount', ['M'], ['f1']);
  const pair: PairMatrix = {
    projects: ['chassis', 'foot'],
    rows: [],
    align: [{
      project: 'foot',
      origins: [{ at: [0, 0, 20] }],
      points: [
        { at: [{ size: 'width', times: -0.5, plus: -10 }, -40, -5], rotate: [0, 0, 90] },
        { at: [{ size: 'width', times: 0.5, plus: 10 }, 40, -5], rotate: [0, 0, -90] },
      ],
    }],
  };
  const chassisDs = datasetRow({ id: 'chassis', project: 'chassis' });
  const footDs = datasetRow({ id: 'foot', project: 'foot' });
  const applyRootPose = (root: import('three').Object3D) => {
    root.position.set(15, -25, 40);
    root.quaternion.setFromEuler(new THREE.Euler(0.2, -0.35, 0.5));
  };

  // Orientation 1: partner (chassis) is primary, aligned (foot) is secondary.
  const root1 = resetScene('chassis', chassisDs);
  applyRootPose(root1);
  const chassisPrimary = playbackSlot();
  addBoxMesh(chassisPrimary, 'c1', 'Chassis+C1', [-100, -50, 0], [100, 50, 10]);
  const footSecondary = createSecondarySlot('foot', footDs, footMat);
  addBoxMesh(footSecondary, 'f1', 'Foot+F1', [-5, -5, 0], [5, 5, 20]);
  setSlots([chassisPrimary, footSecondary]);
  const combined1 = combineMatrices([{ id: 'chassis', label: 'Chassis', matrix: chassisMat }, { id: 'foot', label: 'Foot', matrix: footMat }], [pair], 'chassis');
  setMatrix('MAT', combined1);
  setConfiguration('treeCfg', { tier: 'S', mount: 'M' });
  setConfiguration('cfgSize', { width: 300 });
  syncMembers();
  assert.deepEqual(memberProblems(), []);
  assert.equal(footSecondary.copies?.length, 2, 'two corner copies placed');
  const copy0 = must(footSecondary.copies?.[0], 'first copy group');
  const relPartnerPrimary = relativeTransform(root1, copy0);

  // Orientation 2: aligned (foot) is primary, partner (chassis) is secondary.
  const root2 = resetScene('foot', footDs);
  applyRootPose(root2);
  const footPrimary = playbackSlot();
  const footMesh2 = addBoxMesh(footPrimary, 'f1', 'Foot+F1', [-5, -5, 0], [5, 5, 20]);
  const chassisSecondary = createSecondarySlot('chassis', chassisDs, chassisMat);
  addBoxMesh(chassisSecondary, 'c1', 'Chassis+C1', [-100, -50, 0], [100, 50, 10]);
  setSlots([footPrimary, chassisSecondary]);
  const combined2 = combineMatrices([{ id: 'chassis', label: 'Chassis', matrix: chassisMat }, { id: 'foot', label: 'Foot', matrix: footMat }], [pair], 'foot');
  setMatrix('MAT', combined2);
  setConfiguration('treeCfg', { mount: 'M', tier: 'S' });
  setConfiguration('cfgSize', { width: 300 });
  syncMembers();
  assert.deepEqual(memberProblems(), []);
  const chassisGroup2 = must(chassisSecondary.cells[0], 'chassis cell').group;
  assert.equal(chassisGroup2.visible, true);
  assert.deepEqual(root2.position.toArray(), [15, -25, 40], 'aligned primary stays at root');
  assert.equal(footPrimary.copies?.length, 1, 'aligned primary clones remaining repeated point copies');
  const relAlignedPrimary = relativeTransform(chassisGroup2, root2);
  assertMatrixNear(relAlignedPrimary, relPartnerPrimary, 'points alignment invariance (pose 0)');
  const copy1Partner = must(footSecondary.copies?.[1], 'second copy group (partner primary)');
  const copy1Aligned = must(footPrimary.copies?.[0], 'extra copy group (aligned primary)');
  assertMatrixNear(relativeTransform(chassisGroup2, copy1Aligned), relativeTransform(root1, copy1Partner), 'points alignment invariance (pose 1)');
  assert.equal(footMesh2.visible, true);
});

test('aligned primary renders all 4 repeated corner copies, hides off-path parts, and stays idempotent', () => {
  const chassisMat: MatrixDocument = {
    ...simpleMatrix('tier', ['S'], ['c1']),
    dimensions: [{ id: 'width', label: 'Width', min: 100, max: 400, step: 50, default: 200 }],
  };
  const footMat: MatrixDocument = {
    version: 1,
    sections: [{ id: 'sec', label: 'Sec' }],
    axes: [{ id: 'mount', label: 'Mount', values: [{ code: 'M', label: 'M', default: true }, { code: 'X', label: 'X' }] }],
    rows: [
      { id: 'r1', name: 'R1', section: 'sec', cells: { mount: { M: 'need' } }, occurrences: ['f_keep', 'f_demo'] },
      { id: 'r2', name: 'R2', section: 'sec', cells: { mount: { X: 'need' } }, occurrences: ['f_excl'] },
    ],
  };
  const pair: PairMatrix = {
    projects: ['chassis', 'foot'],
    rows: [],
    align: [{
      project: 'foot',
      paths: ['Mount:1'],
      origins: [{ at: [0, 0, 30.6] }],
      points: [
        { at: [-180, -180, -100], rotate: [0, 0, 90] },
        { at: [180, -180, -100], rotate: [0, 0, 180] },
        { at: [-180, 180, -100], rotate: [0, 0, 0] },
        { at: [180, 180, -100], rotate: [0, 0, -90] },
      ],
    }],
  };
  const chassisDs = datasetRow({ id: 'chassis', project: 'chassis' });
  const footDs = datasetRow({ id: 'foot', project: 'foot' });

  const root1 = resetScene('chassis', chassisDs);
  const chassisPrimary = playbackSlot();
  addBoxMesh(chassisPrimary, 'c1', 'Chassis+C1', [-180, -180, -100], [180, 180, 100]);
  const footSecondary = createSecondarySlot('foot', footDs, footMat);
  addBoxMesh(footSecondary, 'f_keep', 'Mount:1+Pad:1', [-5, -5, 0], [5, 5, 30.6]);
  addBoxMesh(footSecondary, 'f_demo', 'Demo:1+Rail:1', [-50, -5, 0], [50, 5, 10]);
  addBoxMesh(footSecondary, 'f_excl', 'Mount:1+Other:1', [-5, -5, 0], [5, 5, 20]);
  setSlots([chassisPrimary, footSecondary]);
  setMatrix('MAT', combineMatrices([{ id: 'chassis', label: 'Chassis', matrix: chassisMat }, { id: 'foot', label: 'Foot', matrix: footMat }], [pair], 'chassis'));
  setConfiguration('treeCfg', { tier: 'S', mount: 'M' });
  setConfiguration('cfgSize', { width: 200 });
  syncMembers();
  assert.deepEqual(memberProblems(), []);
  assert.equal(footSecondary.copies?.length, 4, 'partner primary renders 4 corner copies');
  const expectedRel = (footSecondary.copies ?? []).map(group => relativeTransform(root1, group));

  const root2 = resetScene('foot', footDs);
  const footPrimary = playbackSlot();
  const keepMesh = addBoxMesh(footPrimary, 'f_keep', 'Mount:1+Pad:1', [-5, -5, 0], [5, 5, 30.6]);
  const demoMesh = addBoxMesh(footPrimary, 'f_demo', 'Demo:1+Rail:1', [-50, -5, 0], [50, 5, 10]);
  const exclMesh = addBoxMesh(footPrimary, 'f_excl', 'Mount:1+Other:1', [-5, -5, 0], [5, 5, 20]);
  const chassisSecondary = createSecondarySlot('chassis', chassisDs, chassisMat);
  addBoxMesh(chassisSecondary, 'c1', 'Chassis+C1', [-180, -180, -100], [180, 180, 100]);
  setSlots([footPrimary, chassisSecondary]);
  setMatrix('MAT', combineMatrices([{ id: 'chassis', label: 'Chassis', matrix: chassisMat }, { id: 'foot', label: 'Foot', matrix: footMat }], [pair], 'foot'));
  setConfiguration('treeCfg', { mount: 'M', tier: 'S' });
  setConfiguration('cfgSize', { width: 200 });
  syncMembers();
  syncMembers();
  assert.deepEqual(memberProblems(), []);
  assert.equal(keepMesh.visible, true, 'on-path primary foot stays visible');
  assert.equal(demoMesh.visible, false, 'off-path primary demo mesh is hidden');
  assert.equal(footPrimary.copies?.length, 3, 'aligned primary creates 3 additional corner copies for 4 total feet');
  const chassisGroup = must(chassisSecondary.cells[0], 'chassis cell').group;
  assertMatrixNear(relativeTransform(chassisGroup, root2), at(expectedRel, 0), '4-corner aligned primary pose 0');
  for (let i = 1; i < 4; i++) {
    const copyGroup: import('three').Object3D = must(footPrimary.copies?.[i - 1], `aligned primary copy ${String(i)}`);
    assert.equal(copyGroup.children.length, 1, `copy ${String(i)} clones only the kept on-path mesh`);
    assert.notEqual(copyGroup.children[0]?.userData.partKey, exclMesh.userData.partKey, 'excluded primary mesh is not cloned');
    assertMatrixNear(relativeTransform(chassisGroup, copyGroup), at(expectedRel, i), `4-corner aligned primary pose ${String(i)}`);
  }
});

test('setBuildState routes secondary SceneGeneratorPlugin meshes into the owner slot cell so inverse alignment shifts every generated mesh', async () => {
  registerGeneratorPlugin({
    id: 'frame',
    contributorReferenceBox() {
      return { min: [-150, -150, 0], max: [150, 150, 200] };
    },
  });
  let createdCount = 0;
  let seenFamily = '';
  let sawPrimaryEntry = false;
  let liveMesh: import('three').Mesh | null = null;
  registerSceneGenerator({
    id: 'frame',
    phase: 'before-contributors',
    applies: ds => ds?.generated === 'frame',
    async load() {},
    sync() {
      seenFamily = String(CONFIGURATION_STATE.treeCfg?.family || '');
      sawPrimaryEntry = MODEL_STATE.registry.has('occ|p1');
      const cell = MODEL_STATE.cells?.[0]?.group;
      if (!cell || !MODEL_STATE.registry) return { registryChanged: false };
      if (liveMesh && liveMesh.parent === cell && MODEL_STATE.registry.get('frame|post')?.meshes[0] === liveMesh) {
        return { registryChanged: false };
      }
      liveMesh?.removeFromParent();
      const mesh = new THREE.Mesh(new THREE.BoxGeometry(20, 20, 200), new THREE.MeshBasicMaterial());
      mesh.position.set(0, 0, 100);
      mesh.userData = { partKey: 'frame|post', cellVi: 0, seat: new THREE.Vector3(0, 0, 100) };
      cell.add(mesh);
      MODEL_STATE.registry.set('frame|post', { meshes: [mesh], name: 'Post', comp: 'Post', vi: 0, members: new Set([0]) });
      liveMesh = mesh;
      createdCount++;
      return { registryChanged: true };
    },
    dispose() { liveMesh?.removeFromParent(); liveMesh = null; },
  });
  const chassisMat = simpleMatrix('family', ['FI']);
  const panelsMat = simpleMatrix('family', ['VT'], ['p1']);
  const panelsRecipe: SizeRecipe = {
    format: 'monolith-size-recipe-v1',
    axis: 'family',
    families: { VT: { tree: 'VT', size: {} } },
    stretch: { box: { VT: { min: [-150, -150, -100], max: [150, 150, 100] } }, hold: { x: 'mid', y: 'mid', z: 'min' }, grow: {} },
    parts: { VT: {} },
  };
  const pair: PairMatrix = { projects: ['chassis', 'panels'], rows: [], align: [{ project: 'panels', matchBounds: true }] };
  const chassisDs = { ...datasetRow({ id: 'chassis', project: 'chassis', generated: 'frame' }), empty: true };
  const panelsDs = datasetRow({ id: 'panels', project: 'panels' });

  const root = resetScene('panels', panelsDs);
  const panelsPrimary = playbackSlot();
  addBoxMesh(panelsPrimary, 'p1', 'Panels+P1', [-150, -150, -100], [150, 150, 100]);
  const chassisSecondary = await loadMemberDataset({ loadAsync: async () => ({ scene: new THREE.Group() }) }, 'chassis', chassisDs);
  chassisSecondary.MAT = chassisMat;
  setSlots([panelsPrimary, chassisSecondary]);
  setMatrix('MAT', combineMatrices([{ id: 'chassis', label: 'Chassis', matrix: chassisMat }, { id: 'panels', label: 'Panels', matrix: panelsMat }], [pair], 'panels'));
  setSizeDocuments({ recipe: panelsRecipe, playback: null });
  setConfiguration('treeCfg', { family: 'VT', 'chassis.family': 'FI' });
  setConfiguration('cfgSize', {});
  registerMembers(syncMembers);
  try {
    setBuildState({ config: { family: 'VT', 'chassis.family': 'FI' }, variants: new Set([0]), vars: new Set([0]), vkeys: [], rows: [] });
    setBuildState({ config: { family: 'VT', 'chassis.family': 'FI' }, variants: new Set([0]), vars: new Set([0]), vkeys: [], rows: [] });
    assert.deepEqual(memberProblems(), []);
    assert.equal(seenFamily, 'FI', 'secondary generator reads its own colliding axis code unprefixed');
    assert.equal(sawPrimaryEntry, true, 'secondary generator retains access to primary registry for cross-member finish updates');
    assert.equal(CONFIGURATION_STATE.treeCfg?.family, 'VT', 'primary treeCfg is restored after secondary generator sync');
    assert.equal(createdCount, 1, 'generator stays intact across repeat setBuildState calls');
    const generated = liveMesh as import('three').Mesh | null;
    assert.ok(generated, 'generated frame mesh');
    const chassisGroup = must(chassisSecondary.cells[0], 'chassis cell').group;
    assert.equal(generated.parent, chassisGroup, 'generated mesh attaches to secondary owner cell instead of primary root');
    assert.equal(MODEL_STATE.registry.get('frame|post')?.meshes[0], generated, 'secondary generated mesh stays registered in shared registry');
    assert.equal(generated.visible, true, 'secondary generated mesh stays visible after syncMembers');
    assert.deepEqual(chassisGroup.position.toArray(), [0, 0, -100], 'secondary generated cell shifts by inverse matchBounds (-100 mm Z)');
    const worldPos = new THREE.Vector3();
    generated.updateWorldMatrix(true, false);
    generated.getWorldPosition(worldPos);
    assert.deepEqual(worldPos.toArray(), [0, 0, 0], 'generated mesh world position shifts together with owner cell (100 - 100 = 0, not unshifted 100)');
    assert.equal(root.children.includes(generated), false, 'primary root holds no secondary generated mesh');
  } finally {
    registerMembers(null);
  }
});

test('matchBounds alignment preserves exact relative offset with colliding axis names and stretched size', async () => {
  registerGeneratorPlugin({
    id: 'frame',
    contributorReferenceBox(ctx) {
      const w = Number(ctx.cfgSize?.width ?? 200);
      const h = Number(ctx.cfgSize?.height ?? 200);
      const offsetY = ctx.config.family === 'B' ? 30 : 10;
      return { min: [-w / 2, offsetY, 0], max: [w / 2, offsetY + 100, h] };
    },
  });
  const chassisMat: MatrixDocument = {
    ...simpleMatrix('family', ['A', 'B']),
    dimensions: [
      { id: 'width', label: 'Width', min: 100, max: 400, step: 50, default: 200 },
      { id: 'height', label: 'Height', min: 100, max: 400, step: 50, default: 200 },
    ],
  };
  const shellMat: MatrixDocument = {
    ...simpleMatrix('family', ['X', 'Y'], ['s1']),
    dimensions: [
      { id: 'width', label: 'Width', min: 100, max: 400, step: 50, default: 200 },
      { id: 'height', label: 'Height', min: 100, max: 400, step: 50, default: 200 },
    ],
  };
  const recipe: SizeRecipe = {
    format: 'monolith-size-recipe-v1',
    axis: 'family',
    families: {
      X: { tree: 'X', size: { width: 200, height: 200 } },
      Y: { tree: 'Y', size: { width: 200, height: 200 } },
    },
    stretch: {
      box: { X: { min: [-100, -50, -25], max: [100, 50, 175] }, Y: { min: [-100, -50, -25], max: [100, 50, 175] } },
      hold: { x: 'mid', y: 'min', z: 'min' },
      grow: { x: { width: 1 }, z: { height: 1 } },
    },
    parts: { X: { s1: { x: ['min', 'max'], y: 'min', z: ['min', 'max'] } }, Y: { s1: { x: ['min', 'max'], y: 'min', z: ['min', 'max'] } } },
  };
  const pair: PairMatrix = {
    projects: ['chassis', 'shell'],
    rows: [],
    align: [{ project: 'shell', matchBounds: true }],
  };
  const chassisDs = { ...datasetRow({ id: 'chassis', project: 'chassis', generated: 'frame' }), empty: true };
  const shellDs = datasetRow({ id: 'shell', project: 'shell' });

  // Orientation 1: generated chassis is primary, shell is secondary.
  const root1 = resetScene('chassis', chassisDs);
  const chassisPrimary = playbackSlot();
  const shellSecondary = createSecondarySlot('shell', shellDs, shellMat);
  shellSecondary.sizes = { recipe, playback: null };
  addBoxMesh(shellSecondary, 's1', 'Shell+S1', [-100, -50, -25], [100, 50, 175]);
  setSlots([chassisPrimary, shellSecondary]);
  const combined1 = combineMatrices([{ id: 'chassis', label: 'Chassis', matrix: chassisMat }, { id: 'shell', label: 'Shell', matrix: shellMat }], [pair], 'chassis');
  setMatrix('MAT', combined1);
  setConfiguration('treeCfg', { family: 'B', 'shell.family': 'Y' });
  setConfiguration('cfgSize', { width: 300, height: 260 });
  syncMembers();
  assert.deepEqual(memberProblems(), []);
  const relPartnerPrimary = relativeTransform(root1, must(shellSecondary.cells[0], 'shell cell').group);
  // Expected shift: chassis min (-150, 30, 0) - shell stretched min (-150, -50, -25) = (0, 80, 25).
  assert.deepEqual(relPartnerPrimary.elements.slice(12, 15).map(v => Math.round(v * 1e4) / 1e4), [0, 80, 25]);

  // Orientation 2: shell is primary, empty generated chassis loaded via loadMemberDataset is secondary.
  const root2 = resetScene('shell', shellDs);
  const shellPrimary = playbackSlot();
  addBoxMesh(shellPrimary, 's1', 'Shell+S1', [-150, -50, -25], [150, 50, 235]);
  const chassisSecondary = await loadMemberDataset({ loadAsync: async () => ({ scene: new THREE.Group() }) }, 'chassis', chassisDs);
  chassisSecondary.MAT = chassisMat;
  setSlots([shellPrimary, chassisSecondary]);
  const combined2 = combineMatrices([{ id: 'chassis', label: 'Chassis', matrix: chassisMat }, { id: 'shell', label: 'Shell', matrix: shellMat }], [pair], 'shell');
  setMatrix('MAT', combined2);
  setSizeDocuments({ recipe, playback: null });
  setConfiguration('treeCfg', { family: 'Y', 'chassis.family': 'B' });
  setConfiguration('cfgSize', { width: 300, height: 260 });
  syncMembers();
  assert.deepEqual(memberProblems(), []);
  const chassisGroup = must(chassisSecondary.cells[0], 'generated chassis cell').group;
  assert.equal(chassisGroup.visible, true);
  assert.deepEqual(root2.position.toArray(), [0, 0, 0], 'shell primary stays at root');
  const relAlignedPrimary = relativeTransform(chassisGroup, root2);
  assertMatrixNear(relAlignedPrimary, relPartnerPrimary, 'matchBounds alignment invariance');
});

test('datum alignment preserves exact relative world-space positions at baseline and spanned width', () => {
  const carrierMat = simpleMatrix('ver', ['V'], ['beam']);
  const moduleMat = simpleMatrix('opt', ['O'], ['left_end', 'right_end']);
  const pair: PairMatrix = {
    projects: ['carrier', 'module'],
    rows: [],
    align: [{
      project: 'module',
      datum: { occurrences: ['beam'], min: [-50, 0, 0], max: [50, 20, 20], span: 'x' },
    }],
  };
  const carrierDs = datasetRow({ id: 'carrier', project: 'carrier' });
  const moduleDs = datasetRow({ id: 'module', project: 'module' });

  for (const halfWidth of [50, 80]) {
    const beamMin: [number, number, number] = [-halfWidth + 10, 100, 30];
    const beamMax: [number, number, number] = [halfWidth + 10, 120, 50];

    // Orientation 1: carrier primary, module secondary.
    const root1 = resetScene('carrier', carrierDs);
    const carrierPrimary = playbackSlot();
    addBoxMesh(carrierPrimary, 'beam', 'Carrier+Beam', beamMin, beamMax);
    const moduleSecondary = createSecondarySlot('module', moduleDs, moduleMat);
    const left1 = addBoxMesh(moduleSecondary, 'left_end', 'Mod+Left', [-60, 0, 0], [-40, 20, 20]);
    const right1 = addBoxMesh(moduleSecondary, 'right_end', 'Mod+Right', [40, 0, 0], [60, 20, 20]);
    setSlots([carrierPrimary, moduleSecondary]);
    setMatrix('MAT', combineMatrices([{ id: 'carrier', label: 'Carrier', matrix: carrierMat }, { id: 'module', label: 'Module', matrix: moduleMat }], [pair], 'carrier'));
    setConfiguration('treeCfg', { ver: 'V', opt: 'O' });
    setConfiguration('cfgSize', {});
    syncMembers();
    assert.deepEqual(memberProblems(), []);
    const relLeft1 = relativeTransform(root1, left1);
    const relRight1 = relativeTransform(root1, right1);

    // Orientation 2: module primary, carrier secondary (also call syncMembers twice for idempotency).
    resetScene('module', moduleDs);
    const modulePrimary = playbackSlot();
    const left2 = addBoxMesh(modulePrimary, 'left_end', 'Mod+Left', [-60, 0, 0], [-40, 20, 20]);
    const right2 = addBoxMesh(modulePrimary, 'right_end', 'Mod+Right', [40, 0, 0], [60, 20, 20]);
    const carrierSecondary = createSecondarySlot('carrier', carrierDs, carrierMat);
    addBoxMesh(carrierSecondary, 'beam', 'Carrier+Beam', beamMin, beamMax);
    setSlots([modulePrimary, carrierSecondary]);
    setMatrix('MAT', combineMatrices([{ id: 'carrier', label: 'Carrier', matrix: carrierMat }, { id: 'module', label: 'Module', matrix: moduleMat }], [pair], 'module'));
    setConfiguration('treeCfg', { opt: 'O', ver: 'V' });
    setConfiguration('cfgSize', {});
    syncMembers();
    syncMembers();
    assert.deepEqual(memberProblems(), []);
    const carrierGroup = must(carrierSecondary.cells[0], 'carrier cell').group;
    assert.equal(carrierGroup.visible, true);
    assertMatrixNear(relativeTransform(carrierGroup, left2), relLeft1, `datum left end invariance (halfWidth=${String(halfWidth)})`);
    assertMatrixNear(relativeTransform(carrierGroup, right2), relRight1, `datum right end invariance (halfWidth=${String(halfWidth)})`);
  }
});

test('3-member combination keeps all three projects rigidly aligned regardless of which aligned member is primary', () => {
  registerGeneratorPlugin({
    id: 'frame',
    contributorReferenceBox() {
      return { min: [-120, -100, 0], max: [120, 100, 200] };
    },
  });
  const chassisMat = simpleMatrix('tier', ['T'], ['c1']);
  const footMat = simpleMatrix('mount', ['M'], ['f1']);
  const shellMat = simpleMatrix('style', ['S'], ['s1']);
  const recipe: SizeRecipe = {
    format: 'monolith-size-recipe-v1',
    axis: 'style',
    families: { S: { tree: 'S', size: { w: 240 } } },
    stretch: {
      box: { S: { min: [-120, -100, -35], max: [120, 100, 165] } },
      hold: { x: 'mid', y: 'mid', z: 'min' },
      grow: { x: { w: 1 } },
    },
    parts: { S: { s1: { x: ['min', 'max'], y: 'mid', z: 'min' } } },
  };
  const pairFoot: PairMatrix = {
    projects: ['chassis', 'foot'],
    rows: [],
    align: [{ project: 'foot', points: [{ at: [-120, -100, -15], rotate: [0, 0, 90] }, { at: [120, 100, -15], rotate: [0, 0, -90] }] }],
  };
  const pairShell: PairMatrix = {
    projects: ['chassis', 'shell'],
    rows: [],
    align: [{ project: 'shell', matchBounds: true }],
  };
  const chassisDs = { ...datasetRow({ id: 'chassis', project: 'chassis', generated: 'frame' }), empty: true };
  const footDs = datasetRow({ id: 'foot', project: 'foot' });
  const shellDs = datasetRow({ id: 'shell', project: 'shell' });

  const runForPrimary = (guide: 'chassis' | 'foot' | 'shell') => {
    const dsMap = { chassis: chassisDs, foot: footDs, shell: shellDs };
    const matMap = { chassis: chassisMat, foot: footMat, shell: shellMat };
    const root = resetScene(guide, dsMap[guide]);
    root.position.set(10, 20, -5);
    root.quaternion.setFromEuler(new THREE.Euler(0, 0.3, 0));
    const slotsMap: Record<'chassis' | 'foot' | 'shell', MemberSlot> = {
      chassis: guide === 'chassis' ? playbackSlot() : createSecondarySlot('chassis', chassisDs, chassisMat),
      foot: guide === 'foot' ? playbackSlot() : createSecondarySlot('foot', footDs, footMat),
      shell: guide === 'shell' ? playbackSlot() : createSecondarySlot('shell', shellDs, shellMat),
    };
    addBoxMesh(slotsMap.foot, 'f1', 'Foot+F1', [-5, -5, 0], [5, 5, 15]);
    addBoxMesh(slotsMap.shell, 's1', 'Shell+S1', [-120, -100, -35], [120, 100, 165]);
    if (guide !== 'shell') slotsMap.shell.sizes = { recipe, playback: null };
    setSlots([slotsMap[guide], ...(['chassis', 'foot', 'shell'] as const).filter(id => id !== guide).map(id => slotsMap[id])]);
    setMatrix('MAT', combineMatrices([
      { id: 'chassis', label: 'Chassis', matrix: matMap.chassis },
      { id: 'foot', label: 'Foot', matrix: matMap.foot },
      { id: 'shell', label: 'Shell', matrix: matMap.shell },
    ], [pairFoot, pairShell], guide));
    if (guide === 'shell') setSizeDocuments({ recipe, playback: null });
    setConfiguration('treeCfg', { tier: 'T', mount: 'M', style: 'S' });
    setConfiguration('cfgSize', {});
    syncMembers();
    assert.deepEqual(memberProblems(), [], `no problems when ${guide} is primary`);
    const objChassis = guide === 'chassis' ? root : must(slotsMap.chassis.cells[0], 'chassis cell').group;
    const objFoot = guide === 'foot' ? root : must(slotsMap.foot.copies?.[0], 'foot copy 0');
    const objShell = guide === 'shell' ? root : must(slotsMap.shell.cells[0], 'shell cell').group;
    return {
      chassisToFoot: relativeTransform(objChassis, objFoot),
      chassisToShell: relativeTransform(objChassis, objShell),
      footToShell: relativeTransform(objFoot, objShell),
    };
  };

  const ref = runForPrimary('chassis');
  for (const guide of ['foot', 'shell'] as const) {
    const res = runForPrimary(guide);
    assertMatrixNear(res.chassisToFoot, ref.chassisToFoot, `3-member chassis->foot (${guide} primary)`);
    assertMatrixNear(res.chassisToShell, ref.chassisToShell, `3-member chassis->shell (${guide} primary)`);
    assertMatrixNear(res.footToShell, ref.footToShell, `3-member foot->shell (${guide} primary)`);
  }
});
