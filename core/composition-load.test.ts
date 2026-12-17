// Two projects loaded at once, and the single project that must not notice.
//
// The engine change this pins: where the runtime held ONE dataset it now holds a list
// (core/dataset-slots.ts), each member with its own registry, so two projects' occurrences cannot
// collide - and a list of one is the state the application always had, by aliasing rather than by
// copying.

import { test } from 'node:test';
import assert from 'node:assert/strict';

globalThis.location=({search:'',pathname:'/builder.html',hash:''}) as unknown as Location;
globalThis.window=(globalThis) as unknown as Window & typeof globalThis;

const THREE=await import('three');
const { ST }=await import('./state.js');
const { MATRIX_STATE, setMatrix }=await import('./state-matrix.js');
const { MODEL_STATE, setModel }=await import('./state-model.js');
const { PROJECT_STATE, setProject }=await import('./state-project.js');
const { datasetRow, partial }=await import('./state-doubles.support.ts');
const { anchorSlot, contributorSlot, resolveSlotKey, setSlots, single, slotEntry, slotRegistries, slots }=await import('./dataset-slots.js');
const { buildShared }=await import('./loader.js');
const { loadContributorDataset, registerAnchorSlot }=await import('./boot.js');
const { compositionBomRows, compositionCategoryOrder, memberBomRows }=await import('./bom.js');
const { at, must }=await import('./checked.js');

test('two projects loaded at once, and the single project that must not notice', async () => {
  // ── a bare state, as boot leaves it ──────────────────────────────────────────
  setModel('registry', new Map());
  setModel('variants', []);
  setModel('cells', []);
  ST.spreadRoot=new THREE.Group();
  ST._m4=new THREE.Matrix4();
  setModel('OCCURRENCE_SLOTS', new Map());
  setModel('OCCURRENCE_SLOT_REP', new Map());
  setModel('MANIFEST', null);
  setMatrix('MAT', null);
  setModel('BUILD', null);
  setModel('VARIANT_INDEX', null);
  setModel('nVar', 0);
  setModel('APPR', {});
  setModel('MATERIAL_BINDINGS', {});
  setProject('dsKey', 'alpha');
  setProject('DS', datasetRow({id:'alpha'}));
  // Cleared to undefined, as boot leaves it. The optional state field does not take an explicit undefined.
  Reflect.set(PROJECT_STATE,'SLOTS',undefined);

  // ── the anchor is a LIVE VIEW, not a snapshot ────────────────────────────────
  // Half of these are reassigned during boot, after the slot is registered; a copy would have frozen the
  // project at the moment it started loading.
  const anchor=anchorSlot();
  assert.equal(anchor.registry,MODEL_STATE.registry,'the anchor aliases the one registry, it does not copy it');
  assert.equal(anchor.role,'owner');
  setModel('MANIFEST', {v:{parts:[]}});
  assert.equal(anchor.MANIFEST,MODEL_STATE.MANIFEST,'a field reassigned after registration is still seen');
  anchor.MAT=partial<import('./build-resolve.js').MatrixDocument>({rows:[]});
  assert.equal(MATRIX_STATE.MAT,anchor.MAT,'a write through the slot is a write to ST');
  setModel('MANIFEST', null);
  setMatrix('MAT', null);

  // With nothing registered, the list is the anchor alone - so no caller has to test for composition.
  assert.equal(slots().length,1);
  assert.equal(at(slots(),0).registry,MODEL_STATE.registry);
  assert.deepEqual(slotRegistries(),[MODEL_STATE.registry]);
  assert.equal(single(),true);
  registerAnchorSlot();
  assert.equal(must(PROJECT_STATE.SLOTS,'the registered slots').length,1);
  assert.equal(single(),true,'one registered project is still the normal case');

  // ── the two projects share an occurrence id on purpose ───────────────────────
  const manifest={_main:{parts:[
    {occId:'x_rail', comp:'x_rail', name:'X rail'},
    {occId:'m5x12', comp:'m5x12', name:'M5x12'}
  ]}};
  const library=new Map<string,import('./meshlib.js').MeshLibraryEntry[]>();

  buildShared(Object.entries(manifest),library);
  assert.deepEqual([...MODEL_STATE.registry.keys()],['occ|x_rail','occ|m5x12']);
  assert.equal(MODEL_STATE.nVar,1,'the anchor writes ST.nVar, not a stray lower-case twin');
  assert.equal(must<import('./build-resolve.js').VariantIndexRow[]>(MODEL_STATE.VARIANT_INDEX,'the variant index').length,1,'the anchor writes ST.VARIANT_INDEX');
  const ownerKeys=[...MODEL_STATE.registry.keys()];
  const ownerEntry=MODEL_STATE.registry.get('occ|x_rail');

  // A CONTRIBUTOR'S PARTS LAND IN ITS OWN REGISTRY. Both projects hold occ|x_rail and neither can see
  // the other's - which is the whole reason a slot exists rather than one shared map with longer keys.
  const stand=contributorSlot('stand',datasetRow({id:'stand'}));
  buildShared(Object.entries({_main:{parts:[{occId:'x_rail', comp:'frame_rail', name:'Frame rail'}]}}),library,stand);
  assert.deepEqual([...stand.registry.keys()],['occ|x_rail']);
  assert.deepEqual([...MODEL_STATE.registry.keys()],ownerKeys,'the contributor added nothing to the owner');
  assert.equal(MODEL_STATE.registry.get('occ|x_rail'),ownerEntry,'and replaced nothing in it');
  assert.notEqual(must(stand.registry.get('occ|x_rail'),'the stand x_rail entry').name,must(MODEL_STATE.registry.get('occ|x_rail'),'the owner x_rail entry').name);
  assert.equal(stand.OCCURRENCE_SLOTS instanceof Map,true,'a contributor indexes its own occurrence slots');
  assert.equal(stand.nVar,1);
  assert.equal(must(stand.VARIANT_INDEX,'the stand variant index').length,1);

  setSlots([anchorSlot(),stand]);
  assert.equal(single(),false);
  assert.deepEqual(slotRegistries(),[MODEL_STATE.registry,stand.registry]);

  // A bare key is the owner's, because the owner's authored documents hold bare keys. A stamped key
  // names its slot outright.
  assert.equal(must(resolveSlotKey('occ|x_rail'),'the bare key').slot.role,'owner');
  assert.equal(must(resolveSlotKey('stand::occ|x_rail'),'the stamped key').slot,stand);
  assert.equal(must(resolveSlotKey('stand::occ|x_rail'),'the stamped key').key,'occ|x_rail');
  assert.equal(must(slotEntry('occ|x_rail'),'the owner entry').name,'X rail');
  assert.equal(must(slotEntry('stand::occ|x_rail'),'the stand entry').name,'Frame rail');
  // A key naming a project that is not loaded is a stale address, not a key with a typo.
  assert.equal(resolveSlotKey('sheets::occ|x_rail'),null);
  assert.equal(slotEntry('sheets::occ|x_rail'),undefined);

  // ── a second dataset loaded through boot ─────────────────────────────────────
  const documents: Record<string,unknown>={
    'p/manifest.json':{_main:{parts:[{occId:'panel_left', comp:'panel_left', name:'Left panel'}]}},
    'p/appearances.json':{panel_left:'Aluminum'},
    'p/material_bindings.json':{bindings:{Aluminum:'aluminum'}}
  };
  globalThis.fetch=(async (path: string)=>{
    const doc=documents[String(path)];
    return doc ? {ok:true,status:200,json:async()=>doc} : {ok:false,status:404,json:async()=>({})};
  }) as unknown as typeof globalThis.fetch;
  const loader={loadAsync:async()=>({scene:new THREE.Group()})};
  const sheets=await loadContributorDataset(loader,'sheets',datasetRow({
    id:'sheets', project:'sheets', instanced:true,
    manifest:'p/manifest.json', base:'p/', lib:'p/shared.glb',
    appearances:'p/appearances.json', materialBindings:'p/material_bindings.json',
    faceGroups:'p/face_groups.json', smartObjects:'p/smart_objects.json'
  }));
  assert.equal(sheets.role,'contributor');
  assert.deepEqual([...sheets.registry.keys()],['occ|panel_left']);
  assert.deepEqual(sheets.APPR,{panel_left:'Aluminum'});
  assert.deepEqual(sheets.MATERIAL_BINDINGS,{Aluminum:'aluminum'});
  assert.equal(sheets.MANIFEST,documents['p/manifest.json']);
  // The manual, the look and the sequence belong to the project that owns them; a contributor writing
  // into them is exactly the collision the slots exist to prevent.
  assert.deepEqual(MODEL_STATE.APPR,{},'the contributor did not paint the owner');
  assert.deepEqual(MODEL_STATE.MATERIAL_BINDINGS,{});
  assert.equal(MODEL_STATE.MANIFEST,null);
  assert.deepEqual([...MODEL_STATE.registry.keys()],ownerKeys);

  setSlots([anchorSlot(),stand,sheets]);
  assert.equal(slots().length,3);
  assert.deepEqual(slots().map(slot=>slot.id),['alpha','stand','sheets']);

  // ── the BOM over the union ───────────────────────────────────────────────────
  // Both members ship the SAME component id for different parts. They must not be summed into one row.
  const bomSource=(rows: {componentId:string;name:string;category:string}[])=>({schema:2,data:rows,occurrences:Object.fromEntries(rows.map(row=>[row.componentId,{item:row.componentId,unit:row.componentId}]))});
  const ownerMember={
    project:'', source:bomSource([{componentId:'rail',name:'X rail',category:'Motion'}]),
    manifest:null, occurrences:['rail'], geometryMeta:{}, material:'', cfg:null
  };
  const standMember={
    project:'stand', source:bomSource([{componentId:'rail',name:'Frame rail',category:'Parts'}]),
    manifest:null, occurrences:['rail'], geometryMeta:{}, material:'', cfg:null
  };
  const ownerRows=memberBomRows(ownerMember);
  assert.equal(ownerRows.length,1);
  assert.equal(at(ownerRows,0).project,undefined,'the owner\'s rows carry no stamp, so a single project is unchanged');
  assert.deepEqual(compositionBomRows([ownerMember]),ownerRows,'a list of one is that one member\'s rows');

  const union=compositionBomRows([ownerMember,standMember]);
  assert.equal(union.length,2);
  assert.equal(at(union,0).project,undefined);
  assert.equal(at(union,1).project,'stand');
  assert.equal(at(union,0).name,'X rail');
  assert.equal(at(union,1).name,'Frame rail');

  // The owner's category order first, then the categories a contributor adds, in member order - so a
  // reader's BOM does not reshuffle because a frame joined the build.
  assert.deepEqual(compositionCategoryOrder([
    {...ownerMember, source:{schemaVersion:2,data:[],rules:{categories:{order:['Motion','Parts']}}}},
    {...standMember, source:{schemaVersion:2,data:[],rules:{categories:{order:['Parts','Extrusion']}}}}
  ]),['Motion','Parts','Extrusion']);
});

test('contributors report HTTP load failures without infinite retry, seat frameless mods, and gate guide hashes on written steps', { timeout: 5000 }, async () => {
  const { CONFIGURATION_STATE, setConfiguration } = await import('./state-configuration.js');
  const { MATRIX_STATE, setMatrix } = await import('./state-matrix.js');
  const { installProjectSelectorHooks } = await import('./project-selector.js');
  const { DATASETS } = await import('./datasets.js');
  const { currentBomRows } = await import('./bom.js');
  const { setDimensionSurfaceGate } = await import('./dimensions.js');
  const { registerGeneratorPlugin } = await import('./project-plugins.js');
  registerGeneratorPlugin({
    id: 'frame',
    contributorReferenceBox: ({ cfgSize }) => {
      const w = Number(cfgSize?.build_x ?? 300) + 110;
      const d = Number(cfgSize?.build_y ?? 300) + 110;
      const h = Number(cfgSize?.build_z ?? 300) + 130;
      return { min: [-w / 2, -d / 2, 0], max: [w / 2, d / 2, h] };
    },
  });
  const { contributorConfig, contributorGuideHash, followPin, contributorProblems, includedContributors, resetContributorsForTest, seatPlacements, selectedContributorOccurrences, setContributorHooks, syncContributors } = await import('./contributors.js');

  const priorFetch = globalThis.fetch;
  const priorDs = PROJECT_STATE.DS;
  const priorProj = PROJECT_STATE.projKey;
  const priorMat = MATRIX_STATE.MAT;
  const priorCfg = { ...CONFIGURATION_STATE.treeCfg };
  const priorSize = CONFIGURATION_STATE.cfgSize ? { ...CONFIGURATION_STATE.cfgSize } : null;
  const priorCells = MODEL_STATE.cells;
  const priorMod = DATASETS['mod-a'];
  const ownerGroup = new THREE.Group();
  const spreadParent = new THREE.Group();
  const modGroup = new THREE.Group();
  const modMesh = new THREE.Mesh(new THREE.BoxGeometry(10, 10, 10));
  const frameCtxMesh = new THREE.Mesh(new THREE.BoxGeometry(410, 410, 430));
  let announceReady = (): void => {};
  const syncUntilReady = () => { const ready = new Promise<void>(resolve => { announceReady = resolve; }); syncContributors(); return ready; };

  try {
    resetContributorsForTest();
    setProject('projKey', 'owner-base');
    setProject('DS', datasetRow({ id: 'owner-base', project: 'owner-base', generated: 'frame' }));
    setModel('cells', [{ group: ownerGroup, vi: 0, vkey: 'owner:1' } as never]);
    setMatrix('MAT', {
      version: 1,
      axes: [
        { id: 'family', values: [{ code: 'FL', default: true }] },
        { id: 'vertical', values: [{ code: '20', default: true }] },
        { id: 'horizontal', values: [{ code: '20', default: true }] },
        { id: 'with_frame', values: [{ code: 'Y', default: true }, { code: 'N' }] },
        { id: 'with_mod', values: [{ code: 'Y', default: true }, { code: 'N' }] },
      ],
      dimensions: [
        { id: 'build_x', min: 250, max: 350, step: 50, default: 300 },
        { id: 'build_y', min: 250, max: 350, step: 50, default: 300 },
        { id: 'build_z', min: 250, max: 350, step: 50, default: 300 },
      ],
      sections: [],
      rows: [],
    });
    setConfiguration('treeCfg', { family: 'FL', vertical: '20', horizontal: '20', with_frame: 'Y', with_mod: 'Y' });
    setConfiguration('cfgSize', { build_x: 300, build_y: 300, build_z: 300 });
    const modPart: import('./project-selector.js').BuildPart = { label: 'Side Mod', fields: ['with_mod'], guide: false, project: 'mod-a', pin: { family: 'P1' } };
    installProjectSelectorHooks({
      projectsAddress: () => '', leaveForProjects: () => {}, crumbs: (_p, l) => [{ label: l }],
      takeIncludes: () => null, buildChoice: () => null,
      buildParts: () => [{ label: 'Frame', fields: ['with_frame'], guide: false }, modPart],
    });
    DATASETS['mod-a'] = datasetRow({
      id: 'mod-a', project: 'mod-a', seq: 'mod-a', base: 'm/', matrix: 'm/decision_matrix.json',
      derivedPaths: { bom: 'm/derived/bom.json', preflight: '' },
    });

    let loadCalls = 0;
    let matrixStatus = 500;
    let seqSteps: unknown[] = [];
    const modMatrix = {
      version: 1,
      axes: [
        { id: 'family', values: [{ code: 'P1', default: true }] },
        { id: 'size', fromDimensions: ['build_x', 'build_y', 'build_z'], values: [{ code: '300X300X300', default: true }] },
      ],
      dimensions: [
        { id: 'build_x', min: 250, max: 350, step: 50, default: 300 },
        { id: 'build_y', min: 250, max: 350, step: 50, default: 300 },
        { id: 'build_z', min: 250, max: 350, step: 50, default: 300 },
      ],
      sections: [],
      rows: [{ id: 'r1', name: 'Mod panel', occurrences: ['occ_m1', 'occ_ctx'], cells: { family: { P1: 'need' }, size: { '300X300X300': 'need' } } }],
    };
    const modBom = {
      schemaVersion: 2,
      data: [
        { name: 'Mod clip', componentId: 'c1', category: 'self-sourced' },
        { name: 'Context extrusion', componentId: 'c_ctx', category: 'self-sourced' },
      ],
      occurrences: { occ_m1: { item: 'c1' }, occ_ctx: { item: 'c_ctx' } },
    };
    globalThis.fetch = (async (url: string) => {
      if (String(url).includes('decision_matrix.json')) return { ok: matrixStatus === 200, status: matrixStatus, json: async () => modMatrix };
      if (String(url).includes('bom.json')) return { ok: true, status: 200, json: async () => modBom };
      if (String(url).includes('_sequence') || String(url).includes('seq')) return { ok: true, status: 200, json: async () => ({ ok: true, doc: { seq: { steps: seqSteps, groups: [], roleGroup: {} } } }) };
      return { ok: false, status: 404, json: async () => ({}) };
    }) as unknown as typeof globalThis.fetch;

    const makeSlot = () => {
      modMesh.visible = true;
      frameCtxMesh.visible = true;
      spreadParent.add(modGroup);
      return {
        id: 'mod-a', role: 'contributor' as const, ds: DATASETS['mod-a'],
        MANIFEST: { 'm:1': { parts: [
          { occId: 'occ_m1', rel: ['Mod:1', 'clip:1'], comp: 'clip', name: 'Mod clip' },
          { occId: 'occ_ctx', rel: ['Mod:1', 'Mod_Frame:1', 'bar:1'], comp: 'bar', name: 'Context extrusion' },
        ] } },
        MAT: null, BUILD: null, APPR: {}, MATERIAL_BINDINGS: {}, FACE_GROUPS: null,
        registry: new Map([
          ['occ|occ_m1', { meshes: [modMesh], name: 'Mod clip', occId: 'occ_m1', path: 'Mod:1+clip:1' }],
          ['occ|occ_ctx', { meshes: [frameCtxMesh], name: 'Context extrusion', occId: 'occ_ctx', path: 'Mod:1+Mod_Frame:1+bar:1' }],
        ]),
        variants: [], cells: [{ group: modGroup, vi: 0, vkey: 'm:1' }],
      };
    };

    setContributorHooks({
      loader: {},
      loadDataset: async () => { loadCalls++; return makeSlot() as never; },
      ready: () => announceReady(),
    });

    await syncUntilReady();
    assert.equal(loadCalls, 1);
    assert.equal(modMesh.visible, false, 'failed contributor hides meshes instead of leaving them visible at origin');
    assert.equal(modGroup.parent, null, 'failed contributor detaches its cells from the scene parent');
    assert.ok(contributorProblems().some(msg => msg.includes('could not load: decision tree HTTP 500')), 'surfaces HTTP failure');
    syncContributors();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(loadCalls, 1, 'failed contributor does not retry infinitely');

    resetContributorsForTest();
    matrixStatus = 200;
    seqSteps = [];
    setContributorHooks({
      loader: {},
      loadDataset: async () => { loadCalls++; return makeSlot() as never; },
      ready: () => announceReady(),
    });
    await syncUntilReady();
    syncContributors();
    assert.equal(includedContributors().length, 1);
    assert.deepEqual(contributorProblems(), []);
    assert.equal(modMesh.visible, true, 'frameless contributor seats onto the frame and becomes visible');
    assert.equal(contributorGuideHash(modPart), '', 'unwritten contributor guide produces no guide tile hash');
    assert.ok(currentBomRows().some(row => row.name === 'Mod clip' && row.section === 'Side Mod'), 'merges contributor BOM under its section');
    assert.deepEqual(contributorConfig(modMatrix as never, { family: 'P1' }, { build_x: 300, build_y: 300, build_z: 300 }), { family: 'P1', size: '300X300X300' });
    const followed = { style: 'S1', grip: { from: 'reach', map: { S: ['A', 'B'], L: ['B'] } } };
    assert.deepEqual(followPin(followed, { reach: 'S' }, { grip: 'A' }), { style: 'S1', grip: 'A' }, 'the build\'s own choice of a mapped field stands where the map allows it');
    assert.deepEqual(followPin(followed, { reach: 'L' }, { grip: 'A' }), { style: 'S1', grip: ['B'] }, 'a choice the build field rules out takes the mapped values');
    assert.deepEqual(followPin({ style: 'S1', grip: { from: 'reach', map: { S: 'AB' as never } } }, { reach: 'S' }, { grip: 'A' }), { style: 'S1' }, 'a map entry that is not a list maps to nothing, never to a letter inside it');

    resetContributorsForTest();
    modPart.context = { with_frame: ['*_Frame'] };
    seqSteps = [{ title: 'Step 1' }];
    setContributorHooks({
      loader: {},
      loadDataset: async () => makeSlot() as never,
      ready: () => announceReady(),
    });
    await syncUntilReady();
    syncContributors();
    const loadedMod = includedContributors()[0]?.contributor;
    assert.ok(loadedMod);
    assert.deepEqual(selectedContributorOccurrences(loadedMod), ['occ_m1'], 'context-hidden frame parts are excluded from contributor BOM occurrences');
    assert.ok(!currentBomRows().some(row => row.name === 'Context extrusion'), 'context-matched frame extrusions are not duplicated in the BOM');
    assert.match(contributorGuideHash(modPart), /^#mod-a\/P1-300-300-300$/, 'written contributor guide links directly to its platform and size');

    setDimensionSurfaceGate({ available: () => false, offered: () => false });
    const gatedMatrix = {
      ...modMatrix,
      dimensions: modMatrix.dimensions.map(dim => ({ ...dim, surface: 'builder.parametric-scene' })),
    };
    assert.deepEqual(
      contributorConfig(gatedMatrix, { family: 'P1' }, { build_x: 300, build_y: 300, build_z: 300 }),
      { family: 'P1', size: '300X300X300' },
      'contributor size keys resolve from contributor dimensions even when the host lacks that surface',
    );
    loadedMod.matrix = gatedMatrix;
    loadedMod.context = [];
    syncContributors();
    assert.deepEqual(contributorProblems(), [], 'host surface gate does not produce undefined size warnings for contributors');
    assert.match(contributorGuideHash(modPart), /^#mod-a\/P1-300-300-300$/, 'contributor guide hash keeps dimensions when the host lacks that surface');

    const grip = { id: 'grip', values: [{ code: 'A', default: true }, { code: 'B' }] };
    loadedMod.matrix = { ...gatedMatrix, axes: [...gatedMatrix.axes, grip] };
    setMatrix('MAT', { ...must(MATRIX_STATE.MAT, 'owner tree'), tabs: [{ id: 'mod', label: 'Side Mod', include: 'with_mod' }], axes: [...must(MATRIX_STATE.MAT, 'owner tree').axes, { ...grip, tab: 'mod' }] });
    setConfiguration('treeCfg', { ...CONFIGURATION_STATE.treeCfg, grip: 'B' });
    syncContributors();
    assert.equal(loadedMod.config.grip, 'B', 'the add-on is drawn and counted with the answer the build asked on its tab');

    const half = (axis: string, times: number) => ({ size: axis, times });
    const seats = [
      { id: 'seat-a', at: [half('build_x', -0.5), half('build_y', -0.5), 0] },
      { id: 'seat-b', at: [half('build_x', 0.5), half('build_y', -0.5), 0], rotate: [0, 0, 90], when: { vertical: ['20'] } },
    ];
    const owner = must(MATRIX_STATE.MAT, 'owner tree');
    setMatrix('MAT', { ...owner, seats, axes: owner.axes.map(axis => axis.id === 'vertical' ? { ...axis, values: [...axis.values, { code: '44' }] } : axis) } as never);
    loadedMod.matrix = { ...loadedMod.matrix, mount: { seats: ['seat-a', 'seat-b', 'seat-c'], stack: ['clip:1'], at: [5, 0, 0] } } as never;
    const clipRows = () => currentBomRows().filter(row => row.name === 'Mod clip').map(row => row.quantity);
    const otherVariant = new THREE.Mesh(new THREE.BoxGeometry(20, 20, 20));
    otherVariant.userData.cellVi = 1;
    modMesh.userData.cellVi = 0;
    must(loadedMod.slot.registry.get('occ|occ_m1'), 'the clip entry').meshes.push(otherVariant);
    syncContributors();
    const groups = must(loadedMod.mounted, 'the mounted stacks').groups;
    assert.deepEqual(groups.map(group => group.children.map(child => 'geometry' in child && child.geometry === modMesh.geometry)), [[true], [true]],
      'an occurrence drawn in two variants is copied once per seat, from the variant on show');
    assert.deepEqual(groups.map(group => group.matrix.elements.slice(12, 15).map(Math.round)), [[-155, -150, 0], [150, -155, 0]], 'one stack per offered seat, its own origin on the seat, turned as the seat is');
    assert.deepEqual(groups.map(group => group.children.length), [1, 1], 'only the stack is copied, the context stays behind');
    assert.equal(modMesh.visible, false, 'the add-on\'s own copy is not drawn beside its stacks');
    assert.deepEqual(clipRows(), [2], 'the BOM counts one set per seat');
    assert.ok(!currentBomRows().some(row => row.name === 'Context extrusion'), 'parts outside the stack are not counted');
    setConfiguration('treeCfg', { ...CONFIGURATION_STATE.treeCfg, vertical: '44' });
    syncContributors();
    assert.equal(must(loadedMod.mounted, 'the mounted stacks').groups.length, 1, 'a seat the base no longer offers loses its stack');
    assert.deepEqual(clipRows(), [1]);
    loadedMod.matrix = { ...loadedMod.matrix, mount: { seats: ['seat-c'], stack: ['clip:1'] } };
    syncContributors();
    assert.deepEqual(contributorProblems(), ['Side Mod is not drawn: no seat it mounts at is offered with these choices.']);
    assert.deepEqual(clipRows(), [], 'an add-on with no seat is not counted');
    const placed = seatPlacements({ seats } as never, { seats: ['seat-b'], stack: ['x'] }, { vertical: '20' }, { build_x: 400, build_y: 200 });
    assert.deepEqual(placed.map(matrix => matrix.elements.slice(12, 15).map(Math.round)), [[200, -100, 0]], 'a seat follows the base\'s size');

    const condMatrix = {
      version: 1,
      axes: [
        { id: 'grip', values: [{ code: 'A', default: true }, { code: 'B' }] },
        { id: 'cover', values: [{ code: 'S', default: true }, { code: 'X' }] },
        { id: 'mode', values: [{ code: 'C', default: true }, { code: 'D' }] },
      ],
      rows: [
        { id: 'opt_cover_X', kind: 'option', optAxis: 'cover', optCode: 'X', when: { mode: ['D'] }, cells: { grip: { B: 'out' } } },
      ],
    };
    const repaired = contributorConfig(condMatrix as never, { grip: 'B' }, null, { cover: 'X', mode: 'D' });
    assert.deepEqual([repaired.grip, repaired.cover, repaired.mode], ['B', 'S', 'D'], 'a conditional local rule moves off its conflicting option instead of pushing the contributor off its pin');
  } finally {
    setDimensionSurfaceGate(null);
    resetContributorsForTest();
    installProjectSelectorHooks(null);
    globalThis.fetch = priorFetch;
    setProject('DS', priorDs as never);
    setProject('projKey', priorProj);
    setMatrix('MAT', priorMat);
    setConfiguration('treeCfg', priorCfg);
    setConfiguration('cfgSize', priorSize);
    setModel('cells', priorCells);
    if (priorMod) DATASETS['mod-a'] = priorMod; else delete DATASETS['mod-a'];
  }
});

test('a mount anchor that follows the add-on\'s own options seats each stack height flush, and the checker refuses an uncovered choice', async () => {
  const { seatPlacements } = await import('./contributors.js');
  const { validateMatrixDocument } = await import('./matrix-document.js');
  const seats = [{ id: 'seat-a', at: [100, 50, 30] }];
  const anchors = [{ when: { height: ['T'] }, at: [0, 0, 20] }, { at: [0, 0, 10] }];
  const mount = { seats: ['seat-a'], stack: ['x'], anchors };
  const landed = (height: string, z: number) => must(seatPlacements({ seats } as never, mount as never, {}, {}, { height })[0], height)
    .elements.slice(12, 15).map((value, index) => Math.round(value + (index === 2 ? z : 0)));
  assert.deepEqual(landed('T', 20), [100, 50, 30], 'the tall stack\'s anchor lands on the seat');
  assert.deepEqual(landed('S', 10), [100, 50, 30], 'the short stack\'s anchor lands on the seat, the fallback anchor matching');
  assert.deepEqual(seatPlacements({ seats } as never, { seats: ['seat-a'], stack: ['x'], at: [0, 0, 10] } as never, {}, {}).length, 1, 'a single anchor still places the stack');

  const doc = (mounted: unknown, rows: unknown[] = []) => ({ version: 1, sections: [], rows, mount: mounted, axes: [
    { id: 'height', values: [{ code: 'T', default: true }, { code: 'S' }] }, { id: 'lid', values: [{ code: 'N', default: true }, { code: 'Y' }] }] });
  assert.deepEqual(validateMatrixDocument(doc(mount)), []);
  assert.deepEqual(validateMatrixDocument(doc({ seats: ['seat-a'], stack: ['x'], at: [0, 0, 10] })), [], 'a single unconditional anchor stays valid');
  assert.deepEqual(validateMatrixDocument(doc({ ...mount, anchors: [anchors[0]] })), ['mount.anchors: no anchor matches height S']);
  const byLid = [{ when: { height: ['T'] }, at: [0, 0, 20] }, { when: { height: ['S'], lid: ['N'] }, at: [0, 0, 10] }];
  assert.deepEqual(validateMatrixDocument(doc({ ...mount, anchors: byLid })), ['mount.anchors: no anchor matches height S, lid Y']);
  const lidNeedsTall = [{ id: 'opt_lid_Y', kind: 'option', optAxis: 'lid', optCode: 'Y', cells: { height: { S: 'out' } } }];
  assert.deepEqual(validateMatrixDocument(doc({ ...mount, anchors: byLid }, lidNeedsTall)), [], 'a choice the tree\'s rules rule out needs no anchor');
  assert.deepEqual(validateMatrixDocument(doc({ ...mount, at: [0, 0, 1] })), ['mount.anchors: replaces at and rotate: give one or the other']);
  assert.deepEqual(validateMatrixDocument(doc({ ...mount, anchors: [{ when: { depth: ['D'] } }] })), ['mount.anchors[0].when.depth: names a field the tree does not have']);
});

test('anchor coverage follows the rules of every field, and a malformed tree gets diagnostics instead of a throw', async () => {
  const { validateMatrixDocument } = await import('./matrix-document.js');
  const mount = { seats: ['seat-a'], stack: ['x'], anchors: [{ when: { a: ['A'] }, at: [0, 0, 10] }] };
  const axes = [{ id: 'a', values: [{ code: 'A', default: true }, { code: 'B' }] }, { id: 'b', values: [{ code: 'X', default: true }] }];
  const rows = [{ id: 'opt_b_X', kind: 'option', optAxis: 'b', optCode: 'X', cells: { a: { B: 'out' } } }];
  assert.deepEqual(validateMatrixDocument({ version: 1, sections: [], axes, rows, mount }), [], 'a B no choice can reach needs no anchor');
  assert.deepEqual(validateMatrixDocument({ version: 1, sections: [], axes, rows: [], mount }), ['mount.anchors: no anchor matches a B'], 'a reachable B still does');
  for (const malformed of [undefined, {}, [null]]) {
    const problems = validateMatrixDocument({ version: 1, sections: [], rows: [], axes: malformed, mount: { seats: ['seat-a'], stack: ['x'], anchors: [{}] } });
    assert.ok(problems.length, `axes ${JSON.stringify(malformed)} is reported, not thrown`);
  }
});

test('single upstream resolution feeds buildSpecFromMatrix, owner BOM, CSV, downloads and round-trips to standalone', async () => {
  const { buildSpecFromMatrix, setCompositionMemberProvider } = await import('./build-resolve.js');
  const { clearProjectCompositionRules, setProjectCompositionRules } = await import('./composition.js');
  const { setConfiguration } = await import('./state-configuration.js');
  const { setBuilderDocs } = await import('./state-builder-docs.js');
  const { allFileParts, bomCsv, bomSections, currentBomRows, ownerBomMember } = await import('./bom.js');
  const { installProjectSelectorHooks } = await import('./project-selector.js');

  const priorProj = PROJECT_STATE.projKey;
  const priorMat = MATRIX_STATE.MAT;
  const priorBuild = MODEL_STATE.BUILD;
  const priorManifest = MODEL_STATE.MANIFEST;
  try {
    clearProjectCompositionRules();
    installProjectSelectorHooks(null);
    setProject('projKey', 'host-proj');
    const hostMat = partial<import('./build-resolve.js').MatrixDocument>({
      version: 1,
      axes: [{ id: 'kind', values: [{ code: 'A', default: true }] }],
      sections: [{ id: 'hw' }],
      rows: [{ id: 'r1', section: 'hw', cells: {}, occurrences: ['occ_keep', 'occ_reuse', 'occ_stock'] }],
    });
    const hostBom = {
      schemaVersion: 2,
      data: [
        { name: 'Keep Bracket', category: 'Parts', componentId: 'cmp_keep', url: 'https://example.invalid/keep.stl' },
        { name: 'Stock Part', category: 'Parts', componentId: 'cmp_rep', url: 'https://example.invalid/stock.stl' },
        { name: 'Carrier Part', category: 'Parts', componentId: 'cmp_reuse', url: 'https://example.invalid/carrier-part.stl' },
      ],
      occurrences: {
        occ_keep: { item: 'cmp_keep' },
        occ_stock: { item: 'cmp_rep' },
        occ_reuse: { item: 'cmp_reuse' },
      },
    };
    setMatrix('MAT', hostMat);
    setModel('MANIFEST', { v: { parts: [
      { occId: 'occ_keep', comp: 'Keep Bracket', componentId: 'cmp_keep' },
      { occId: 'occ_stock', comp: 'Stock Part', componentId: 'cmp_rep' },
      { occId: 'occ_reuse', comp: 'Carrier Part', componentId: 'cmp_reuse' },
    ] } });
    setConfiguration('treeCfg', { kind: 'A' });
    setBuilderDocs('_deliv', { bom: hostBom });

    setCompositionMemberProvider(null);
    const standaloneSpec = must(buildSpecFromMatrix({ kind: 'A' }), 'standalone spec');
    setModel('BUILD', standaloneSpec);
    const standaloneCsv = bomCsv();
    const standaloneFiles = allFileParts().map(f => f.url).sort();
    assert.deepEqual([...ownerBomMember().occurrences].sort(), ['occ_keep', 'occ_reuse', 'occ_stock']);
    assert.equal(standaloneFiles.length, 3);

    setProjectCompositionRules('mod-b', {
      schemaVersion: 1,
      project: 'mod-b',
      interactions: [
        { id: 'replace-stock', sourceProject: 'mod-b', action: 'replace', target: { project: 'host-proj', occurrenceId: 'occ_stock' }, replacementOccurrences: ['occ_swap'] },
        { id: 'reuse-carrier', sourceProject: 'mod-b', action: 'reuse', target: { project: 'host-proj', occurrenceId: 'occ_reuse' }, sourceOccurrences: ['occ_ctx_carrier'] },
      ],
    });
    setCompositionMemberProvider(() => [{
      project: 'mod-b',
      role: 'contributor',
      section: 'Mod B',
      config: {},
      occurrences: ['occ_swap', 'occ_ctx_carrier'],
      rules: {
        schemaVersion: 1,
        project: 'mod-b',
        interactions: [
          { id: 'replace-stock', sourceProject: 'mod-b', action: 'replace', target: { project: 'host-proj', occurrenceId: 'occ_stock' }, replacementOccurrences: ['occ_swap'] },
          { id: 'reuse-carrier', sourceProject: 'mod-b', action: 'reuse', target: { project: 'host-proj', occurrenceId: 'occ_reuse' }, sourceOccurrences: ['occ_ctx_carrier'] },
        ],
      },
    }]);

    const combinedSpec = must(buildSpecFromMatrix({ kind: 'A' }), 'combined spec');
    setModel('BUILD', combinedSpec);
    assert.equal(combinedSpec.resolvedBuild?.ok, true);
    assert.ok(combinedSpec.exclude?.has('occ|occ_stock'), 'replaced owner occurrence excluded from model BuildSpec');
    assert.deepEqual([...ownerBomMember().occurrences].sort(), ['occ_keep', 'occ_reuse'], 'BOM consumes exact same upstream resolved occurrences');
    assert.equal(currentBomRows().some(r => r.name === 'Stock Part'), false);
    assert.equal(bomSections()[0]?.categories.flatMap(([, items]) => items).some(r => r.name === 'Stock Part'), false);
    assert.equal(allFileParts().some(f => f.url.endsWith('stock.stl')), false, 'replaced part file dropped from downloads');

    setCompositionMemberProvider(null);
    clearProjectCompositionRules();
    const restoredSpec = must(buildSpecFromMatrix({ kind: 'A' }), 'restored spec');
    setModel('BUILD', restoredSpec);
    assert.equal(bomCsv(), standaloneCsv, 'standalone CSV restored identically after removal');
    assert.deepEqual(allFileParts().map(f => f.url).sort(), standaloneFiles, 'standalone files restored identically after removal');
  } finally {
    setCompositionMemberProvider(null);
    clearProjectCompositionRules();
    setProject('projKey', priorProj);
    setMatrix('MAT', priorMat);
    setModel('BUILD', priorBuild);
    setModel('MANIFEST', priorManifest);
  }
});

test('packaged native rules load through production matrix and sidecar paths across derived owner, standalone restoration, project switching, and refusals', async () => {
  const { buildSpecFromMatrix, loadMatrix } = await import('./build-resolve.js');
  const { reconcileMatrixWithManifest } = await import('./matrix-seed.js');
  const { registerContributors, setBuildState } = await import('./boot.js');
  const { applyCanonicalConfigureState } = await import('./configure-state.js');
  const { contributorProblems, includedContributors, resetContributorsForTest, setContributorHooks, syncContributors } = await import('./contributors.js');
  const { installProjectSelectorHooks } = await import('./project-selector.js');
  const { DATASETS } = await import('./datasets.js');
  const { setConfiguration, CONFIGURATION_STATE } = await import('./state-configuration.js');
  const { setBuilderDocs } = await import('./state-builder-docs.js');
  const { allFileParts, bomCsv, currentBomRows } = await import('./bom.js');

  const priorFetch = globalThis.fetch;
  const priorDs = PROJECT_STATE.DS;
  const priorProj = PROJECT_STATE.projKey;
  const priorDsKey = PROJECT_STATE.dsKey;
  const priorMat = MATRIX_STATE.MAT;
  const priorBuild = MODEL_STATE.BUILD;
  const priorManifest = MODEL_STATE.MANIFEST;
  const priorCfg = { ...CONFIGURATION_STATE.treeCfg };
  const priorSize = CONFIGURATION_STATE.cfgSize ? { ...CONFIGURATION_STATE.cfgSize } : null;
  const priorCells = MODEL_STATE.cells;
  const priorRegistry = MODEL_STATE.registry;
  const priorAddon = DATASETS['addon-pkg'];
  const priorBad = DATASETS['addon-bad'];
  const priorSidecar = DATASETS['addon-sidecar'];

  const ownerGroup = new THREE.Group();
  const stockMesh = new THREE.Mesh(new THREE.BoxGeometry(10, 10, 10));
  stockMesh.userData.seat = new THREE.Vector3(0, 0, 0);
  const keepMesh = new THREE.Mesh(new THREE.BoxGeometry(10, 10, 10));
  keepMesh.userData.seat = new THREE.Vector3(5, 0, 0);

  const slideMesh = new THREE.Mesh(new THREE.BoxGeometry(5, 5, 5));
  slideMesh.position.set(10, 20, 0);
  slideMesh.userData.seat = new THREE.Vector3(10, 20, 0);
  const swapMesh = new THREE.Mesh(new THREE.BoxGeometry(5, 5, 5));
  swapMesh.userData.seat = new THREE.Vector3(0, 0, 0);
  const addonGroup = new THREE.Group();
  const spreadParent = new THREE.Group();

  let announceReady = (): void => {};
  const waitReady = () => new Promise<void>(resolve => { announceReady = resolve; });

  const ownerManifest = {
    'v:1': {
      parts: [
        { occId: 'occ_keep', rel: ['Core:1', 'Core:1', 'Keep:1'], comp: 'Keep', componentId: 'cmp_keep', name: 'Keep Part' },
        { occId: 'occ_stock', rel: ['Core:1', 'Core:1', 'Stock:1'], comp: 'Stock', componentId: 'cmp_stock', name: 'Stock Part' },
      ],
    },
  };
  const ownerMatrix = reconcileMatrixWithManifest({
    version: 1,
    axes: [
      { id: 'with_host', values: [{ code: 'Y', default: true }, { code: 'N' }] },
      { id: 'kind', values: [{ code: 'A', default: true }, { code: '2' }] },
      { id: 'family', values: [{ code: 'FI', default: true }] },
      { id: 'vertical', values: [{ code: '20', default: true }] },
      { id: 'horizontal', values: [{ code: '20', default: true }] },
      { id: 'with_frame', values: [{ code: 'Y', default: true }, { code: 'N' }] },
      { id: 'with_addon', values: [{ code: 'N', default: true }, { code: 'Y' }] },
      { id: 'with_bad', values: [{ code: 'N', default: true }, { code: 'Y' }] },
      { id: 'with_sidecar', values: [{ code: 'N', default: true }, { code: 'Y' }] },
    ],
    dimensions: [
      { id: 'build_x', min: 250, max: 350, step: 50, default: 300 },
      { id: 'build_y', min: 250, max: 350, step: 50, default: 300 },
      { id: 'build_z', min: 250, max: 350, step: 50, default: 300 },
    ],
    sections: [],
    rows: [],
  }, ownerManifest).document;
  const ownerBom = {
    schemaVersion: 2,
    data: [
      { name: 'Keep Part', category: 'Parts', componentId: 'cmp_keep', url: 'https://example.invalid/keep.stl' },
      { name: 'Stock Part', category: 'Parts', componentId: 'cmp_stock', url: 'https://example.invalid/stock.stl' },
    ],
    occurrences: { occ_keep: { item: 'cmp_keep' }, occ_stock: { item: 'cmp_stock' } },
  };
  const addonRules = {
    schemaVersion: 1,
    project: 'addon-pkg',
    requires: [{ project: 'host-source', config: { kind: ['A'] }, dimensions: { build_x: { equals: 300 }, build_y: { equals: 300 } }, reason: 'Requires 300 mm kind A host.' }],
    interactions: [
      { id: 'replace-stock', sourceProject: 'addon-pkg', action: 'replace', target: { project: 'host-source', occurrenceId: 'occ_stock' }, replacementOccurrences: ['occ_swap'] },
      { id: 'shift-slide', sourceProject: 'addon-pkg', action: 'modify', target: { project: 'addon-pkg', occurrenceId: 'occ_slide' }, placement: { delta: [12.5, 0, 0] } },
    ],
  };
  const addonMatrix = {
    version: 1,
    axes: [{ id: 'mode', values: [{ code: 'W', default: true }] }],
    sections: [],
    rows: [{ id: 'r_addon', name: 'Addon', cells: {}, occurrences: ['occ_swap', 'occ_slide'] }],
    composition: addonRules,
  };
  const addonBom = {
    schemaVersion: 2,
    data: [
      { name: 'Swap Unit', category: 'Parts', componentId: 'cmp_swap', url: 'https://example.invalid/swap.stl' },
      { name: 'Slide Block', category: 'Hardware', componentId: 'cmp_slide' },
    ],
    occurrences: { occ_swap: { item: 'cmp_swap' }, occ_slide: { item: 'cmp_slide' } },
  };
  const sidecarRules = {
    schemaVersion: 1,
    project: 'addon-sidecar',
    interactions: [{ id: 'sidecar-replace', sourceProject: 'addon-sidecar', action: 'replace', target: { project: 'host-source', occurrenceId: 'occ_stock' }, replacementOccurrences: ['occ_side'] }],
  };

  try {
    resetContributorsForTest();
    registerContributors(syncContributors);
    const baseDs = datasetRow({
      id: 'derived-base', project: 'derived-base', seq: 'derived-base', base: 'variants/projects/derived-base/',
      matrix: 'variants/projects/derived-base/decision_matrix.json', generated: 'frame',
      printer: { id: 'derived-base', label: 'Derived Base', role: 'frame', source: 'host-source' },
      derivedPaths: { bom: 'variants/projects/derived-base/derived/bom.json' },
    });
    const standaloneDs = datasetRow({
      id: 'host-source', project: 'host-source', seq: 'host-source', base: 'variants/projects/host-source/',
      matrix: 'variants/projects/host-source/decision_matrix.json',
      derivedPaths: { bom: 'variants/projects/host-source/derived/bom.json' },
    });
    DATASETS['addon-pkg'] = datasetRow({
      id: 'addon-pkg', project: 'addon-pkg', seq: 'addon-pkg', base: 'variants/projects/addon-pkg/',
      matrix: 'variants/projects/addon-pkg/decision_matrix.json',
      derivedPaths: { bom: 'variants/projects/addon-pkg/derived/bom.json' },
    });
    DATASETS['addon-bad'] = datasetRow({
      id: 'addon-bad', project: 'addon-bad', seq: 'addon-bad', base: 'variants/projects/addon-bad/',
      matrix: 'variants/projects/addon-bad/decision_matrix.json',
      derivedPaths: { bom: 'variants/projects/addon-bad/derived/bom.json' },
    });
    DATASETS['addon-sidecar'] = datasetRow({
      id: 'addon-sidecar', project: 'addon-sidecar', seq: 'addon-sidecar', base: 'variants/projects/addon-sidecar/',
      matrix: 'variants/projects/addon-sidecar/decision_matrix.json',
      derivedPaths: { bom: 'variants/projects/addon-sidecar/derived/bom.json' },
    });

    const files: Record<string, { status: number; body: unknown }> = {
      'variants/projects/derived-base/decision_matrix.json': { status: 200, body: ownerMatrix },
      'variants/projects/addon-pkg/decision_matrix.json': { status: 200, body: addonMatrix },
      'variants/projects/addon-pkg/derived/bom.json': { status: 200, body: addonBom },
      'variants/projects/addon-bad/decision_matrix.json': { status: 200, body: { ...addonMatrix, composition: { ...addonRules, project: 'wrong-id' } } },
      'variants/projects/addon-sidecar/decision_matrix.json': { status: 200, body: { version: 1, axes: [], sections: [], rows: [{ id: 'rs', name: 'Side', cells: {}, occurrences: ['occ_side'] }] } },
      'variants/projects/addon-sidecar/composition.json': { status: 200, body: sidecarRules },
      'variants/projects/addon-sidecar/derived/bom.json': { status: 200, body: { schemaVersion: 2, data: [{ name: 'Side Unit', category: 'Parts', componentId: 'cmp_side' }], occurrences: { occ_side: { item: 'cmp_side' } } } },
    };
    globalThis.fetch = (async (url: string) => {
      const key = String(url).split('?')[0] || '';
      if (key.includes('_sequence') || key.includes('/load-sequence')) return { ok: true, status: 200, json: async () => ({ ok: true, doc: { seq: { steps: [], groups: [], roleGroup: {} } } }) };
      const hit = files[key];
      if (!hit) return { ok: false, status: 404, json: async () => ({}) };
      return { ok: hit.status === 200, status: hit.status, json: async () => hit.body };
    }) as unknown as typeof globalThis.fetch;

    setProject('projKey', 'derived-base');
    setProject('dsKey', 'derived-base');
    setProject('DS', baseDs);
    setModel('MANIFEST', ownerManifest);
    setModel('cells', [{ group: ownerGroup, vi: 0, vkey: 'v:1' } as never]);
    setModel('registry', new Map([
      ['occ|occ_keep', { meshes: [keepMesh], name: 'Keep Part', occId: 'occ_keep', vi: 0, members: new Set([0]) } as never],
      ['occ|occ_stock', { meshes: [stockMesh], name: 'Stock Part', occId: 'occ_stock', vi: 0, members: new Set([0]) } as never],
    ]));
    setBuilderDocs('_deliv', { bom: ownerBom });
    setConfiguration('cfgSize', { build_x: 300, build_y: 300, build_z: 300 });

    installProjectSelectorHooks({
      projectsAddress: () => '', leaveForProjects: () => {}, crumbs: (_p, l) => [{ label: l }],
      takeIncludes: () => null, buildChoice: () => null,
      buildParts: (project, cfg) => project === 'derived-base' ? [
        ...(cfg['with_host'] !== 'N' ? [{ label: 'Host Guide', fields: ['with_host'], guide: true }] : []),
        { label: 'Frame', fields: ['with_frame'], guide: false },
        ...(cfg['with_addon'] !== 'N' ? [{ label: 'Native Addon', fields: ['with_addon'], guide: false, project: 'addon-pkg', pin: {} }] : []),
        ...(cfg['with_bad'] !== 'N' ? [{ label: 'Bad Addon', fields: ['with_bad'], guide: false, project: 'addon-bad', pin: {} }] : []),
        ...(cfg['with_sidecar'] !== 'N' ? [{ label: 'Sidecar Addon', fields: ['with_sidecar'], guide: false, project: 'addon-sidecar', pin: {} }] : []),
      ] : null,
    });

    setContributorHooks({
      loader: {},
      loadDataset: async (_loader, id) => {
        spreadParent.add(addonGroup);
        if (id === 'addon-sidecar') {
          return {
            id, role: 'contributor' as const, ds: must(DATASETS[id], 'sidecar dataset'),
            MANIFEST: { 's:1': { parts: [{ occId: 'occ_side', comp: 'Side', name: 'Side Unit' }] } },
            MAT: null, BUILD: null, APPR: {}, MATERIAL_BINDINGS: {}, FACE_GROUPS: null,
            registry: new Map([['occ|occ_side', { meshes: [new THREE.Mesh(new THREE.BoxGeometry(2, 2, 2))], name: 'Side Unit', occId: 'occ_side' }]]),
            variants: [], cells: [{ group: new THREE.Group(), vi: 0, vkey: 's:1' }],
          } as never;
        }
        return {
          id, role: 'contributor' as const, ds: must(DATASETS[id], 'addon dataset'),
          MANIFEST: { 'a:1': { parts: [{ occId: 'occ_swap', comp: 'Swap', name: 'Swap Unit' }, { occId: 'occ_slide', comp: 'Slide', name: 'Slide Block' }] } },
          MAT: null, BUILD: null, APPR: {}, MATERIAL_BINDINGS: {}, FACE_GROUPS: null,
          registry: new Map([
            ['occ|occ_swap', { meshes: [swapMesh], name: 'Swap Unit', occId: 'occ_swap' }],
            ['occ|occ_slide', { meshes: [slideMesh], name: 'Slide Block', occId: 'occ_slide' }],
          ]),
          variants: [], cells: [{ group: addonGroup, vi: 0, vkey: 'a:1' }],
        } as never;
      },
      ready: () => announceReady(),
    });

    await loadMatrix();
    const standaloneSpec = must(buildSpecFromMatrix(CONFIGURATION_STATE.treeCfg), 'standalone base spec');
    setBuildState(standaloneSpec);
    applyCanonicalConfigureState();
    const standaloneCsv = bomCsv();
    const standaloneFiles = allFileParts().map(f => f.url).sort();
    assert.equal(stockMesh.visible, true, 'standalone owner shows stock part');
    assert.ok(currentBomRows().some(r => r.name === 'Stock Part'));

    setConfiguration('treeCfg', { ...CONFIGURATION_STATE.treeCfg, with_addon: 'Y' });
    const ready = waitReady();
    const composedSpec = must(buildSpecFromMatrix(CONFIGURATION_STATE.treeCfg), 'composed spec');
    setBuildState(composedSpec);
    await ready;
    setBuildState(MODEL_STATE.BUILD);
    applyCanonicalConfigureState();

    assert.equal(MODEL_STATE.BUILD?.resolvedBuild?.ok, true, 'native matrix.composition resolved through derived owner sourceProject');
    assert.equal(MODEL_STATE.BUILD?.resolvedBuild?.owner, 'derived-base');
    assert.deepEqual(contributorProblems(), []);
    assert.equal(stockMesh.visible, false, 'the replaced owner mesh is hidden in Configure');
    assert.equal(swapMesh.visible, true);
    assert.equal(slideMesh.position.x, 22.5, 'modified contributor mesh shifted by +12.5 mm');
    assert.equal(currentBomRows().some(r => r.name === 'Stock Part'), false, 'replaced stock part dropped from BOM');
    assert.ok(currentBomRows().some(r => r.name === 'Swap Unit' && r.section === 'Native Addon'));
    assert.equal(allFileParts().some(f => f.url.endsWith('stock.stl')), false, 'replaced stock STL dropped from downloads');
    assert.ok(allFileParts().some(f => f.url.endsWith('swap.stl')), 'replacement STL added to downloads');

    setConfiguration('cfgSize', { build_x: 250, build_y: 250, build_z: 250 });
    setBuildState(buildSpecFromMatrix(CONFIGURATION_STATE.treeCfg));
    applyCanonicalConfigureState();
    assert.equal(MODEL_STATE.BUILD?.resolvedBuild?.ok, false, 'unsupported 250 mm size refused');
    assert.ok(contributorProblems().some(p => p.includes('Requires 300 mm kind A host')));
    assert.equal(swapMesh.visible, false, 'refused contributor is hidden');
    assert.equal(stockMesh.visible, true, 'refused contributor does not hide owner stock part');
    assert.ok(currentBomRows().some(r => r.name === 'Stock Part'), 'refused contributor does not strip owner BOM');

    setConfiguration('cfgSize', { build_x: 300, build_y: 300, build_z: 300 });
    setConfiguration('treeCfg', { ...CONFIGURATION_STATE.treeCfg, with_addon: 'N' });
    setBuildState(buildSpecFromMatrix(CONFIGURATION_STATE.treeCfg));
    applyCanonicalConfigureState();
    assert.equal(bomCsv(), standaloneCsv, 'standalone CSV restored identically when contributor toggled off');
    assert.deepEqual(allFileParts().map(f => f.url).sort(), standaloneFiles, 'standalone downloads restored identically');
    assert.equal(slideMesh.position.x, 10, 'contributor mesh restored to base seat when toggled off');
    assert.equal(swapMesh.visible, false);

    setConfiguration('treeCfg', { ...CONFIGURATION_STATE.treeCfg, with_bad: 'Y' });
    const badReady = waitReady();
    syncContributors();
    await badReady;
    assert.ok(contributorProblems().some(p => p.includes('composition rules are refused')), 'mismatched rules.project refused cleanly');

    setConfiguration('treeCfg', { ...CONFIGURATION_STATE.treeCfg, with_bad: 'N', with_sidecar: 'Y' });
    const sideReady = waitReady();
    syncContributors();
    await sideReady;
    setBuildState(MODEL_STATE.BUILD);
    assert.equal(MODEL_STATE.BUILD?.resolvedBuild?.ok, true, 'sidecar composition.json loaded natively');
    assert.equal(currentBomRows().some(r => r.name === 'Stock Part'), false);

    setProject('projKey', 'host-source');
    setProject('dsKey', 'host-source');
    setProject('DS', standaloneDs);
    syncContributors();
    assert.equal(includedContributors().length, 0, 'project switch clears loaded contributors');
    assert.deepEqual(contributorProblems(), [], 'project switch clears prior contributor errors');

    files['variants/projects/host-source/decision_matrix.json'] = { status: 200, body: { ...ownerMatrix, composition: { schemaVersion: 99, project: 'host-source' } } };
    await assert.rejects(loadMatrix(), /unsupported schemaVersion/, 'owner loadMatrix refuses invalid embedded composition rules');
  } finally {
    registerContributors(null);
    resetContributorsForTest();
    installProjectSelectorHooks(null);
    globalThis.fetch = priorFetch;
    setProject('DS', priorDs as never);
    setProject('projKey', priorProj);
    setProject('dsKey', priorDsKey);
    setMatrix('MAT', priorMat);
    setModel('BUILD', priorBuild);
    setModel('MANIFEST', priorManifest);
    setConfiguration('treeCfg', priorCfg);
    setConfiguration('cfgSize', priorSize);
    setModel('cells', priorCells);
    setModel('registry', priorRegistry);
    if (priorAddon) DATASETS['addon-pkg'] = priorAddon; else delete DATASETS['addon-pkg'];
    if (priorBad) DATASETS['addon-bad'] = priorBad; else delete DATASETS['addon-bad'];
    if (priorSidecar) DATASETS['addon-sidecar'] = priorSidecar; else delete DATASETS['addon-sidecar'];
  }
});

test('resolved datum seating shifts the contributor cell once, keeps local modify shifts, restores on toggles, and refuses an unsupported fit', async () => {
  const { buildSpecFromMatrix } = await import('./build-resolve.js');
  const { registerContributors, setBuildState } = await import('./boot.js');
  const { applyCanonicalConfigureState } = await import('./configure-state.js');
  const { contributorProblems, resetContributorsForTest, setContributorHooks, syncContributors } = await import('./contributors.js');
  const { installProjectSelectorHooks } = await import('./project-selector.js');
  const { DATASETS } = await import('./datasets.js');
  const { setConfiguration, CONFIGURATION_STATE } = await import('./state-configuration.js');

  const priorFetch = globalThis.fetch;
  const priorDs = PROJECT_STATE.DS;
  const priorProj = PROJECT_STATE.projKey;
  const priorDsKey = PROJECT_STATE.dsKey;
  const priorMat = MATRIX_STATE.MAT;
  const priorBuild = MODEL_STATE.BUILD;
  const priorManifest = MODEL_STATE.MANIFEST;
  const priorCfg = { ...CONFIGURATION_STATE.treeCfg };
  const priorSize = CONFIGURATION_STATE.cfgSize ? { ...CONFIGURATION_STATE.cfgSize } : null;
  const priorCells = MODEL_STATE.cells;
  const priorRegistry = MODEL_STATE.registry;
  const priorSeatAddon = DATASETS['seat-addon'];

  const ownerGroup = new THREE.Group();
  ownerGroup.position.set(12, -8, 5);
  const beamNear = new THREE.Mesh(new THREE.BoxGeometry(280, 20, 20));
  beamNear.position.set(0, 220, 0);
  beamNear.userData.seat = beamNear.position.clone();
  const beamFar = new THREE.Mesh(new THREE.BoxGeometry(280, 20, 20));
  beamFar.position.set(0, 226, 0);
  beamFar.userData.seat = beamFar.position.clone();
  const beamShort = new THREE.Mesh(new THREE.BoxGeometry(230, 20, 20));
  beamShort.position.set(0, 195, 0);
  beamShort.userData.seat = beamShort.position.clone();
  const stockMesh = new THREE.Mesh(new THREE.BoxGeometry(10, 10, 10));
  stockMesh.userData.seat = new THREE.Vector3(0, 0, 0);
  ownerGroup.add(beamNear, beamFar, beamShort, stockMesh);

  const addonGroup = new THREE.Group();
  const spreadParent = new THREE.Group();
  spreadParent.add(ownerGroup, addonGroup);
  const bodyMesh = new THREE.Mesh(new THREE.BoxGeometry(20, 10, 10));
  bodyMesh.position.set(56.5, 210, 0);
  bodyMesh.userData.seat = bodyMesh.position.clone();
  const slideRight = new THREE.Mesh(new THREE.BoxGeometry(8, 8, 8));
  slideRight.position.set(83, 203.1, -6.5);
  slideRight.userData.seat = slideRight.position.clone();
  const slideLeft = new THREE.Mesh(new THREE.BoxGeometry(8, 8, 8));
  slideLeft.position.set(-83, 203.1, 6.5);
  slideLeft.userData.seat = slideLeft.position.clone();
  addonGroup.add(bodyMesh, slideRight, slideLeft);

  let announceReady = (): void => {};
  const waitReady = () => new Promise<void>(resolve => { announceReady = resolve; });

  const ownerManifest = {
    'v:1': {
      parts: [
        { occId: 'occ_beam_near', comp: 'BeamNear', path: 'Base:1+BeamNear:1', m: [1,0,0,0, 0,1,0,22, 0,0,1,0, 0,0,0,1] },
        { occId: 'occ_beam_far', comp: 'BeamFar', path: 'Base:1+BeamFar:1', m: [1,0,0,0, 0,1,0,22.6, 0,0,1,0, 0,0,0,1] },
        { occId: 'occ_beam_short', comp: 'BeamShort', path: 'Base:1+BeamShort:1', m: [1,0,0,0, 0,1,0,19.5, 0,0,1,0, 0,0,0,1] },
        { occId: 'occ_stock', comp: 'Stock', path: 'Rear:1+Stock:1', m: [1,0,0,0, 0,1,0,0, 0,0,1,0, 0,0,0,1] },
      ],
    },
  };
  const ownerMatrix = {
    version: 1,
    axes: [
      { id: 'layout', values: [{ code: 'NEAR', default: true }, { code: 'FAR' }, { code: 'SHORT' }] },
      { id: 'with_addon', values: [{ code: 'N', default: true }, { code: 'Y' }] },
    ],
    sections: [],
    rows: [
      { id: 'r_near', name: 'Near beam', cells: { layout: { NEAR: 'need' } }, occurrences: ['occ_beam_near', 'occ_stock'] },
      { id: 'r_far', name: 'Far beam', cells: { layout: { FAR: 'need' } }, occurrences: ['occ_beam_far', 'occ_stock'] },
      { id: 'r_short', name: 'Short beam', cells: { layout: { SHORT: 'need' } }, occurrences: ['occ_beam_short', 'occ_stock'] },
    ],
  };
  const addonRules = {
    schemaVersion: 1,
    project: 'seat-addon',
    seats: [{
      id: 'seat-on-beam',
      match: 'active',
      targets: [
        { project: 'host-source', occurrenceId: 'occ_beam_near' },
        { project: 'host-source', occurrenceId: 'occ_beam_far' },
        { project: 'host-source', occurrenceId: 'occ_beam_short' },
      ],
      referenceBounds: { min: [-140, 209.999, -10.001], max: [140, 230.001, 10.001] },
      toleranceMm: 0.05,
    }],
    interactions: [
      { id: 'rep-stock', sourceProject: 'seat-addon', action: 'replace', target: { project: 'host-source', occurrenceId: 'occ_stock' }, replacementOccurrences: ['occ_body'] },
      { id: 'shift-r', sourceProject: 'seat-addon', action: 'modify', target: { project: 'seat-addon', occurrenceId: 'occ_slide_r' }, placement: { delta: [12.5, 0, 0] } },
      { id: 'shift-l', sourceProject: 'seat-addon', action: 'modify', target: { project: 'seat-addon', occurrenceId: 'occ_slide_l' }, placement: { delta: [-12.5, 0, 0] } },
    ],
  };
  const addonMatrix = {
    version: 1,
    axes: [{ id: 'mode', values: [{ code: 'A', default: true }] }],
    sections: [],
    rows: [{ id: 'r_addon', name: 'Addon', cells: {}, occurrences: ['occ_body', 'occ_slide_r', 'occ_slide_l'] }],
    composition: addonRules,
  };
  const addonManifest = {
    'a:1': {
      parts: [
        { occId: 'occ_body', comp: 'Body', path: 'Addon:1+Body:1', m: [1,0,0,5.65, 0,1,0,21, 0,0,1,0, 0,0,0,1] },
        { occId: 'occ_slide_r', comp: 'SlideR', path: 'Addon:1+SlideR:1', m: [1,0,0,8.3, 0,1,0,20.31, 0,0,1,-0.65, 0,0,0,1] },
        { occId: 'occ_slide_l', comp: 'SlideL', path: 'Addon:1+SlideL:1', m: [1,0,0,-8.3, 0,1,0,20.31, 0,0,1,0.65, 0,0,0,1] },
      ],
    },
  };

  try {
    resetContributorsForTest();
    registerContributors(syncContributors);
    const hostDs = datasetRow({
      id: 'host-base', project: 'host-base', seq: 'host-base', base: 'variants/projects/host-base/',
      matrix: 'variants/projects/host-base/decision_matrix.json',
      printer: { id: 'host-base', label: 'Host Base', role: 'frame', source: 'host-source' },
      derivedPaths: { bom: '' },
    });
    DATASETS['seat-addon'] = datasetRow({
      id: 'seat-addon', project: 'seat-addon', seq: 'seat-addon', base: 'variants/projects/seat-addon/',
      matrix: 'variants/projects/seat-addon/decision_matrix.json', derivedPaths: { bom: '' },
    });
    globalThis.fetch = (async (url: string) => {
      if (String(url).includes('decision_matrix.json')) return { ok: true, status: 200, json: async () => addonMatrix };
      if (String(url).includes('_sequence') || String(url).includes('/load-sequence')) return { ok: true, status: 200, json: async () => ({ ok: true, doc: { seq: { steps: [], groups: [], roleGroup: {} } } }) };
      return { ok: false, status: 404, json: async () => ({}) };
    }) as unknown as typeof globalThis.fetch;

    setProject('projKey', 'host-base');
    setProject('dsKey', 'host-base');
    setProject('DS', hostDs);
    setMatrix('MAT', ownerMatrix as never);
    setModel('MANIFEST', ownerManifest as never);
    setModel('cells', [{ group: ownerGroup, vi: 0, vkey: 'v:1' } as never]);
    setModel('registry', new Map([
      ['occ|occ_beam_near', { meshes: [beamNear], name: 'BeamNear', occId: 'occ_beam_near', vi: 0, members: new Set([0]) } as never],
      ['occ|occ_beam_far', { meshes: [beamFar], name: 'BeamFar', occId: 'occ_beam_far', vi: 0, members: new Set([0]) } as never],
      ['occ|occ_beam_short', { meshes: [beamShort], name: 'BeamShort', occId: 'occ_beam_short', vi: 0, members: new Set([0]) } as never],
      ['occ|occ_stock', { meshes: [stockMesh], name: 'Stock', occId: 'occ_stock', vi: 0, members: new Set([0]) } as never],
    ]));

    installProjectSelectorHooks({
      projectsAddress: () => '', leaveForProjects: () => {}, crumbs: (_p, l) => [{ label: l }],
      takeIncludes: () => null, buildChoice: () => null,
      buildParts: () => [
        { label: 'Host', fields: [], guide: true },
        { label: 'Seat Addon', fields: ['with_addon'], guide: false, project: 'seat-addon', pin: {} },
      ],
    });
    setContributorHooks({
      loader: {},
      loadDataset: async (_loader, id) => ({
        id, role: 'contributor' as const, ds: must(DATASETS[id], 'seat addon dataset'),
        MANIFEST: addonManifest, MAT: null, BUILD: null, APPR: {}, MATERIAL_BINDINGS: {}, FACE_GROUPS: null,
        registry: new Map([
          ['occ|occ_body', { meshes: [bodyMesh], name: 'Body', occId: 'occ_body' }],
          ['occ|occ_slide_r', { meshes: [slideRight], name: 'SlideR', occId: 'occ_slide_r' }],
          ['occ|occ_slide_l', { meshes: [slideLeft], name: 'SlideL', occId: 'occ_slide_l' }],
        ]),
        variants: [], cells: [{ group: addonGroup, vi: 0, vkey: 'a:1' }],
      } as never),
      ready: () => announceReady(),
    });

    setConfiguration('treeCfg', { layout: 'NEAR', with_addon: 'Y' });
    const ready = waitReady();
    setBuildState(buildSpecFromMatrix(CONFIGURATION_STATE.treeCfg));
    await ready;
    setBuildState(MODEL_STATE.BUILD);
    applyCanonicalConfigureState();

    assert.equal(MODEL_STATE.BUILD?.resolvedBuild?.ok, true);
    assert.deepEqual(contributorProblems(), []);
    assert.deepEqual(addonGroup.position.clone().sub(ownerGroup.position).toArray().map(v => +v.toFixed(4)), [0, 0, 0]);
    assert.equal(slideRight.position.x, 95.5);
    assert.equal(slideLeft.position.x, -95.5);

    setConfiguration('treeCfg', { layout: 'FAR', with_addon: 'Y' });
    setBuildState(buildSpecFromMatrix(CONFIGURATION_STATE.treeCfg));
    applyCanonicalConfigureState();
    assert.equal(MODEL_STATE.BUILD?.resolvedBuild?.ok, true);
    assert.deepEqual(contributorProblems(), []);
    assert.deepEqual(addonGroup.position.clone().sub(ownerGroup.position).toArray().map(v => +v.toFixed(4)), [0, 6, 0]);
    assert.equal(bodyMesh.position.y, 210, 'the local body position is unchanged and the 6 mm shift lives once on the cell');
    assert.equal(slideRight.position.x, 95.5);
    assert.equal(slideRight.position.y, 203.1);
    assert.equal(slideLeft.position.x, -95.5);
    assert.equal(slideLeft.position.y, 203.1);

    setConfiguration('treeCfg', { layout: 'SHORT', with_addon: 'Y' });
    setBuildState(buildSpecFromMatrix(CONFIGURATION_STATE.treeCfg));
    applyCanonicalConfigureState();
    assert.equal(MODEL_STATE.BUILD?.resolvedBuild?.ok, false, 'a mismatched 230 mm carrier datum fails the fit check');
    assert.ok(MODEL_STATE.BUILD?.resolvedBuild?.conflicts.some(c => c.code === 'placement-conflict'));
    assert.ok(contributorProblems().some(msg => msg.includes('280.0') && msg.includes('230.0')));
    assert.equal(bodyMesh.visible, false);
    assert.equal(stockMesh.visible, true, 'refused fit preserves owner occurrence');
    assert.deepEqual(addonGroup.position.clone().sub(ownerGroup.position).toArray(), [0, 0, 0]);

    setConfiguration('treeCfg', { layout: 'NEAR', with_addon: 'Y' });
    setBuildState(buildSpecFromMatrix(CONFIGURATION_STATE.treeCfg));
    applyCanonicalConfigureState();
    assert.equal(MODEL_STATE.BUILD?.resolvedBuild?.ok, true, 'toggling back to the near layout restores the seated build');
    assert.equal(bodyMesh.visible, true);
    assert.deepEqual(addonGroup.position.clone().sub(ownerGroup.position).toArray().map(v => +v.toFixed(4)), [0, 0, 0]);

    setConfiguration('treeCfg', { layout: 'FAR', with_addon: 'N' });
    setBuildState(buildSpecFromMatrix(CONFIGURATION_STATE.treeCfg));
    applyCanonicalConfigureState();
    assert.equal(bodyMesh.visible, false);
    assert.equal(slideRight.position.x, 83, 'toggling the contributor off restores the slide base seat');
    assert.deepEqual(addonGroup.position.clone().sub(ownerGroup.position).toArray(), [0, 0, 0], 'toggling contributor off resets cell transform');
  } finally {
    registerContributors(null);
    resetContributorsForTest();
    installProjectSelectorHooks(null);
    globalThis.fetch = priorFetch;
    setProject('DS', priorDs as never);
    setProject('projKey', priorProj);
    setProject('dsKey', priorDsKey);
    setMatrix('MAT', priorMat);
    setModel('BUILD', priorBuild);
    setModel('MANIFEST', priorManifest);
    setConfiguration('treeCfg', priorCfg);
    setConfiguration('cfgSize', priorSize);
    setModel('cells', priorCells);
    setModel('registry', priorRegistry);
    if (priorSeatAddon) DATASETS['seat-addon'] = priorSeatAddon; else delete DATASETS['seat-addon'];
  }
});
test('an add-on tab answer drives its composition member, its resolved occurrences and its BOM rows', async () => {
  const { buildSpecFromMatrix } = await import('./build-resolve.js');
  const { registerContributors, setBuildState } = await import('./boot.js');
  const { applyCanonicalConfigureState } = await import('./configure-state.js');
  const { contributorProblems, resetContributorsForTest, setContributorHooks, syncContributors } = await import('./contributors.js');
  const { installProjectSelectorHooks } = await import('./project-selector.js');
  const { DATASETS } = await import('./datasets.js');
  const { setConfiguration, CONFIGURATION_STATE } = await import('./state-configuration.js');
  const { setBuilderDocs } = await import('./state-builder-docs.js');
  const { currentBomRows } = await import('./bom.js');

  const priorFetch = globalThis.fetch;
  const priorDs = PROJECT_STATE.DS;
  const priorProj = PROJECT_STATE.projKey;
  const priorDsKey = PROJECT_STATE.dsKey;
  const priorMat = MATRIX_STATE.MAT;
  const priorBuild = MODEL_STATE.BUILD;
  const priorManifest = MODEL_STATE.MANIFEST;
  const priorCfg = { ...CONFIGURATION_STATE.treeCfg };
  const priorCells = MODEL_STATE.cells;
  const priorRegistry = MODEL_STATE.registry;
  const priorStyleAddon = DATASETS['style-addon'];

  const ownerGroup = new THREE.Group();
  const beamMesh = new THREE.Mesh(new THREE.BoxGeometry(100, 10, 10));
  beamMesh.userData.seat = beamMesh.position.clone();
  const stockMesh = new THREE.Mesh(new THREE.BoxGeometry(10, 10, 10));
  stockMesh.position.set(0, 20, 0);
  stockMesh.userData.seat = stockMesh.position.clone();
  ownerGroup.add(beamMesh, stockMesh);
  const addonGroup = new THREE.Group();
  const plainMesh = new THREE.Mesh(new THREE.BoxGeometry(4, 4, 4));
  plainMesh.userData.seat = plainMesh.position.clone();
  const handleMesh = new THREE.Mesh(new THREE.BoxGeometry(4, 4, 4));
  handleMesh.userData.seat = handleMesh.position.clone();
  addonGroup.add(plainMesh, handleMesh);
  new THREE.Group().add(ownerGroup, addonGroup);

  let announceReady = (): void => {};
  const waitReady = () => new Promise<void>(resolve => { announceReady = resolve; });

  const addonMatrix = {
    version: 1,
    axes: [{ id: 'addon_style', values: [{ code: 'P', default: true }, { code: 'H' }] }],
    sections: [],
    rows: [
      { id: 'r_plain', name: 'Plain', cells: { addon_style: { P: 'need' } }, occurrences: ['occ_plain'] },
      { id: 'r_handle', name: 'Handle', cells: { addon_style: { H: 'need' } }, occurrences: ['occ_handle'] },
    ],
    composition: {
      schemaVersion: 1,
      project: 'style-addon',
      seats: [{ id: 'seat-on-beam', target: { project: 'tab-base', occurrenceId: 'occ_beam' }, referenceBounds: { min: [-50, -5, -5], max: [50, 5, 5] } }],
      interactions: [
        { id: 'swap-plain', sourceProject: 'style-addon', action: 'replace', sourceWhen: { addon_style: ['P'] }, target: { project: 'tab-base', occurrenceId: 'occ_stock' }, replacementOccurrences: ['occ_plain'] },
        { id: 'swap-handle', sourceProject: 'style-addon', action: 'replace', sourceWhen: { addon_style: ['H'] }, target: { project: 'tab-base', occurrenceId: 'occ_stock' }, replacementOccurrences: ['occ_handle'] },
      ],
    },
  };
  const addonBom = {
    schemaVersion: 2,
    data: [
      { name: 'Plain Part', category: 'Parts', componentId: 'cmp_plain' },
      { name: 'Handle Part', category: 'Parts', componentId: 'cmp_handle' },
    ],
    occurrences: { occ_plain: { item: 'cmp_plain' }, occ_handle: { item: 'cmp_handle' } },
  };

  try {
    resetContributorsForTest();
    registerContributors(syncContributors);
    DATASETS['style-addon'] = datasetRow({
      id: 'style-addon', project: 'style-addon', seq: 'style-addon', base: 'variants/projects/style-addon/',
      matrix: 'variants/projects/style-addon/decision_matrix.json', derivedPaths: { bom: 'variants/projects/style-addon/derived/bom.json' },
    });
    globalThis.fetch = (async (url: string) => {
      const key = String(url);
      if (key.includes('decision_matrix.json')) return { ok: true, status: 200, json: async () => addonMatrix };
      if (key.includes('derived/bom.json')) return { ok: true, status: 200, json: async () => addonBom };
      if (key.includes('_sequence') || key.includes('/load-sequence')) return { ok: true, status: 200, json: async () => ({ ok: true, doc: { seq: { steps: [], groups: [], roleGroup: {} } } }) };
      return { ok: false, status: 404, json: async () => ({}) };
    }) as unknown as typeof globalThis.fetch;

    setProject('projKey', 'tab-base');
    setProject('dsKey', 'tab-base');
    setProject('DS', datasetRow({ id: 'tab-base', project: 'tab-base', seq: 'tab-base', derivedPaths: { bom: '' } }));
    setMatrix('MAT', {
      version: 1,
      tabs: [{ id: 'addon', label: 'Style Addon', include: 'with_addon' }],
      axes: [
        { id: 'with_addon', tab: 'addon', values: [{ code: 'N', default: true }, { code: 'Y' }] },
        { id: 'addon_style', tab: 'addon', values: [{ code: 'P', default: true }, { code: 'H' }] },
      ],
      sections: [],
      rows: [{ id: 'r_base', name: 'Base', cells: {}, occurrences: ['occ_beam', 'occ_stock'] }],
    });
    setModel('MANIFEST', { 'v:1': { parts: [
      { occId: 'occ_beam', comp: 'Beam', name: 'Beam', componentId: 'cmp_beam' },
      { occId: 'occ_stock', comp: 'Stock', name: 'Stock Part', componentId: 'cmp_stock' },
    ] } });
    setBuilderDocs('_deliv', { bom: { schemaVersion: 2, data: [
      { name: 'Beam', category: 'Parts', componentId: 'cmp_beam' },
      { name: 'Stock Part', category: 'Parts', componentId: 'cmp_stock' },
    ], occurrences: { occ_beam: { item: 'cmp_beam' }, occ_stock: { item: 'cmp_stock' } } } });
    setModel('cells', [{ group: ownerGroup, vi: 0, vkey: 'v:1' } as never]);
    setModel('registry', new Map([
      ['occ|occ_beam', { meshes: [beamMesh], name: 'Beam', occId: 'occ_beam', vi: 0, members: new Set([0]) } as never],
      ['occ|occ_stock', { meshes: [stockMesh], name: 'Stock Part', occId: 'occ_stock', vi: 0, members: new Set([0]) } as never],
    ]));
    installProjectSelectorHooks({
      projectsAddress: () => '', leaveForProjects: () => {}, crumbs: (_p, l) => [{ label: l }],
      takeIncludes: () => null, buildChoice: () => null,
      buildParts: () => [
        { label: 'Base', fields: [], guide: true },
        { label: 'Style Addon', fields: ['with_addon'], guide: false, project: 'style-addon', pin: {} },
      ],
    });
    setContributorHooks({
      loader: {},
      loadDataset: async (_loader, id) => ({
        id, role: 'contributor' as const, ds: must(DATASETS[id], 'style addon dataset'),
        MANIFEST: {},
        MAT: null, BUILD: null, APPR: {}, MATERIAL_BINDINGS: {}, FACE_GROUPS: null,
        registry: new Map([
          ['occ|occ_plain', { meshes: [plainMesh], name: 'Plain Part', occId: 'occ_plain' }],
          ['occ|occ_handle', { meshes: [handleMesh], name: 'Handle Part', occId: 'occ_handle' }],
        ]),
        variants: [], cells: [{ group: addonGroup, vi: 0, vkey: 'a:1' }],
      } as never),
      ready: () => announceReady(),
    });

    const pick = (answer: string) => {
      setConfiguration('treeCfg', { with_addon: 'Y', addon_style: answer });
      setBuildState(buildSpecFromMatrix(CONFIGURATION_STATE.treeCfg));
      applyCanonicalConfigureState();
    };
    setConfiguration('treeCfg', { with_addon: 'Y', addon_style: 'H' });
    const ready = waitReady();
    setBuildState(buildSpecFromMatrix(CONFIGURATION_STATE.treeCfg));
    await ready;
    pick('H');

    const resolved = must(MODEL_STATE.BUILD?.resolvedBuild, 'the resolved build');
    assert.equal(resolved.ok, true);
    assert.deepEqual(contributorProblems(), []);
    assert.deepEqual([...must(resolved.byProject.get('style-addon'), 'the add-on projection').purchasable], ['occ_handle'], 'the tab answer reaches the add-on member');
    assert.deepEqual(currentBomRows().map(row => [row.name, row.section]), [['Beam', 'Base'], ['Handle Part', 'Style Addon']]);
    assert.equal(stockMesh.visible, false, 'the replaced base part is hidden in Configure');
    assert.equal(handleMesh.visible, true);
    assert.equal(plainMesh.visible, false);

    pick('P');
    assert.deepEqual([...must(MODEL_STATE.BUILD?.resolvedBuild?.byProject.get('style-addon'), 'the add-on projection').purchasable], ['occ_plain']);
    assert.deepEqual(currentBomRows().map(row => row.name), ['Beam', 'Plain Part']);
    assert.equal(plainMesh.visible, true);
    assert.equal(handleMesh.visible, false);

    setConfiguration('treeCfg', { with_addon: 'N', addon_style: 'P' });
    setBuildState(buildSpecFromMatrix(CONFIGURATION_STATE.treeCfg));
    applyCanonicalConfigureState();
    assert.deepEqual(currentBomRows().map(row => row.name), ['Beam', 'Stock Part'], 'leaving the add-on out restores the base BOM');
    assert.equal(stockMesh.visible, true, 'and shows the base part again');
  } finally {
    registerContributors(null);
    resetContributorsForTest();
    installProjectSelectorHooks(null);
    globalThis.fetch = priorFetch;
    setProject('DS', priorDs as never);
    setProject('projKey', priorProj);
    setProject('dsKey', priorDsKey);
    setMatrix('MAT', priorMat);
    setModel('BUILD', priorBuild);
    setModel('MANIFEST', priorManifest);
    setConfiguration('treeCfg', priorCfg);
    setModel('cells', priorCells);
    setModel('registry', priorRegistry);
    if (priorStyleAddon) DATASETS['style-addon'] = priorStyleAddon; else delete DATASETS['style-addon'];
  }
});

test('composition fixes: owner modify delta, mount stack removal, project switch cache reset, and x-beam datum bounds', async () => {
  const { CONFIGURATION_STATE, setConfiguration } = await import('./state-configuration.js');
  const { SURFACES_STATE, setSurfaces } = await import('./state-surfaces.js');
  const { DATASETS } = await import('./datasets.js');
  const { installProjectSelectorHooks } = await import('./project-selector.js');
  const { includedContributors, resetContributorsForTest, setContributorHooks, syncContributors } = await import('./contributors.js');
  const { registerContributors, setBuildState } = await import('./boot.js');
  const { buildSpecFromMatrix } = await import('./build-resolve.js');
  const { applyCanonicalConfigureState } = await import('./configure-state.js');
  const { registerSizingEngine, setSizingDocument, sizedDatumBounds } = await import('./configure-sizing.js');
  const { setDimensionSurfaceGate } = await import('./dimensions.js');
  registerSizingEngine({
    plan: () => ({ write: () => '', undo: () => {}, errors: [] }),
    beltLengths: () => ({ drive: '2wd', widthMm: 6, perBeltMm: 1000, belts: 2, totalMm: 2000, purchaseM: 2 }),
    datumBounds: (doc, occId, _path, size, _config, baseBox) => {
      const rule = doc.parts[occId];
      if (!rule?.member || rule.member.role !== 'x-beam') return null;
      const base = baseBox();
      if (!base) return null;
      const halfDelta = (size.x - doc.baselineMm) / 2;
      return { min: [base.min[0] - halfDelta, base.min[1], base.min[2]], max: [base.max[0] + halfDelta, base.max[1], base.max[2]] };
    },
  });

  const priorFetch = globalThis.fetch;
  const priorDs = PROJECT_STATE.DS;
  const priorProj = PROJECT_STATE.projKey;
  const priorDsKey = PROJECT_STATE.dsKey;
  const priorMat = MATRIX_STATE.MAT;
  const priorBuild = MODEL_STATE.BUILD;
  const priorManifest = MODEL_STATE.MANIFEST;
  const priorCfg = CONFIGURATION_STATE.treeCfg;
  const priorSize = CONFIGURATION_STATE.cfgSize;
  const priorCells = MODEL_STATE.cells;
  const priorRegistry = MODEL_STATE.registry;
  const priorConfigOn = SURFACES_STATE.configOn;
  const priorMountAddon = DATASETS['mount-mod'];

  const ownerMat = {
    version: 1, sections: [],
    axes: [{ id: 'with_mod', values: [{ code: 'N', default: true }, { code: 'Y' }] }],
    seats: [
      { id: 'seat-a', at: [10, 0, 0] as [number, number, number] },
      { id: 'seat-b', at: [20, 0, 0] as [number, number, number] },
    ],
    dimensions: [
      { id: 'build_x', min: 200, max: 400, step: 50, default: 250, surface: 'builder.configure-sizing' },
      { id: 'build_y', min: 200, max: 400, step: 50, default: 250, surface: 'builder.configure-sizing' },
    ],
    rows: [
      { id: 'r_base', kind: 'part', occurrences: ['occ_shift'], cells: {} },
    ],
  };
  const addonMat = {
    version: 1, sections: [],
    axes: [{ id: 'kind', values: [{ code: 'A', default: true }] }],
    mount: { seats: ['seat-a', 'seat-b'], stack: ['Clip*'], at: [0, 0, 0] },
    rows: [{ id: 'r_clip', kind: 'part', occurrences: ['occ_clip', 'occ_pad'], cells: { kind: { A: 'need' } } }],
    composition: {
      schemaVersion: 1,
      project: 'mount-mod',
      interactions: [
        { id: 'shift-owner', sourceProject: 'mount-mod', action: 'modify', target: { project: 'owner-a', occurrenceId: 'occ_shift' }, placement: { delta: [3, 0, 0] } },
        { id: 'drop-clip', sourceProject: 'mount-mod', action: 'remove', target: { project: 'mount-mod', occurrenceId: 'occ_clip' } },
        { id: 'shift-pad', sourceProject: 'mount-mod', action: 'modify', target: { project: 'mount-mod', occurrenceId: 'occ_pad' }, placement: { delta: [3, 0, 0] } },
      ],
    },
  };

  DATASETS['mount-mod'] = datasetRow({ id: 'mount-mod', base: 'mount-mod/', matrix: 'mount-mod/decision_matrix.json', derivedPaths: {}, partNames: false });
  globalThis.fetch = ((input: string | URL) => {
    const url = String(input);
    if (url.endsWith('mount-mod/decision_matrix.json')) return Promise.resolve(new Response(JSON.stringify(addonMat), { status: 200 }));
    return Promise.resolve(new Response('', { status: 404 }));
  }) as typeof fetch;

  const shiftMesh = new THREE.Mesh(new THREE.BoxGeometry(2, 2, 2));
  shiftMesh.position.set(5, 0, 0);
  shiftMesh.userData = { seat: new THREE.Vector3(5, 0, 0), cellVi: 0 };
  const ownerGroup = new THREE.Group();
  ownerGroup.add(shiftMesh);

  const clipMesh = new THREE.Mesh(new THREE.BoxGeometry(2, 2, 2));
  clipMesh.name = 'RemovedClip';
  clipMesh.userData = { seat: new THREE.Vector3(0, 0, 0), cellVi: 0 };
  const padMesh = new THREE.Mesh(new THREE.BoxGeometry(2, 2, 2));
  padMesh.name = 'KeptPad';
  padMesh.userData = { seat: new THREE.Vector3(0, 0, 0), cellVi: 0 };
  const addonGroup = new THREE.Group();
  addonGroup.add(clipMesh, padMesh);

  let loadCount = 0;
  let readyDone: (() => void) | null = null;
  const waitReady = () => new Promise<void>(resolve => { readyDone = resolve; });

  try {
    resetContributorsForTest();
    registerContributors(syncContributors);
    const dsA = datasetRow({ id: 'owner-a', base: 'owner-a/' });
    const dsB = datasetRow({ id: 'owner-b', base: 'owner-b/' });
    setProject('DS', dsA);
    setProject('projKey', 'owner-a');
    setProject('dsKey', 'owner-a');
    setMatrix('MAT', ownerMat as never);
    setModel('MANIFEST', { 'v:1': { parts: [{ occId: 'occ_shift', comp: 'Shift', name: 'Shift' }] } });
    setModel('cells', [{ group: ownerGroup, vi: 0, vkey: 'v:1' } as never]);
    setModel('registry', new Map([['occ|occ_shift', { meshes: [shiftMesh], name: 'Shift', occId: 'occ_shift', vi: 0, members: new Set([0]) } as never]]));
    setSlots([anchorSlot()]);

    installProjectSelectorHooks({
      projectsAddress: () => '', leaveForProjects: () => {}, crumbs: (_p, l) => [{ label: l }],
      takeIncludes: () => null, buildChoice: () => null,
      buildParts: () => [
        { label: 'Owner', fields: [], guide: true },
        { label: 'Mount Mod', fields: ['with_mod'], guide: false, project: 'mount-mod', pin: {} },
      ],
    });
    setContributorHooks({
      loader: {},
      loadDataset: async (_loader, id) => {
        loadCount += 1;
        const slot = contributorSlot(id, must(DATASETS[id], 'mount-mod dataset'));
        slot.MANIFEST = {};
        slot.registry = new Map([
          ['occ|occ_clip', { meshes: [clipMesh], name: 'Clip', occId: 'occ_clip', path: 'Clip:1' } as never],
          ['occ|occ_pad', { meshes: [padMesh], name: 'ClipPad', occId: 'occ_pad', path: 'ClipPad:1' } as never],
        ]);
        slot.cells = [{ group: addonGroup, vi: 0, vkey: 'a:1' } as never];
        setSlots([...slots(), slot]);
        return slot;
      },
      ready: () => { readyDone?.(); readyDone = null; },
    });

    setConfiguration('treeCfg', { with_mod: 'Y' });
    const firstReady = waitReady();
    setBuildState(buildSpecFromMatrix(CONFIGURATION_STATE.treeCfg));
    await firstReady;
    applyCanonicalConfigureState();

    const mounted = includedContributors()[0]?.contributor;
    assert.ok(mounted, 'mount add-on loaded');
    assert.equal(mounted.mounted?.groups.length, 2, 'two seat groups built');
    assert.deepEqual(mounted.mounted?.groups.map(group => group.children.map(child => child.name)), [['KeptPad'], ['KeptPad']],
      'removed mounted occurrence is absent from every seat stack');
    assert.deepEqual(mounted.mounted?.groups.map(group => group.children[0]?.position.x), [3, 3],
      'mounted copies apply composition placement modifications');
    assert.equal(shiftMesh.position.x, 8, 'owner placement modify delta moves the owner mesh in Configure');
    applyCanonicalConfigureState();
    assert.equal(shiftMesh.position.x, 8, 'repeated canonical Configure calls do not drift the owner mesh');
    assert.deepEqual(mounted.mounted?.groups.map(group => group.children[0]?.position.x), [3, 3],
      'mounted copies keep their modified position across repeated canonical Configure calls');

    setConfiguration('treeCfg', { with_mod: 'N' });
    setBuildState(buildSpecFromMatrix(CONFIGURATION_STATE.treeCfg));
    applyCanonicalConfigureState();
    assert.equal(shiftMesh.position.x, 5, 'leaving the add-on out restores the owner mesh position');

    setConfiguration('treeCfg', { with_mod: 'Y' });
    setProject('DS', dsB);
    setSlots([anchorSlot()]);
    setProject('DS', dsA);
    setSlots([anchorSlot()]);
    assert.equal(includedContributors().length, 0, 'switching projects clears stale contributors absent from slots()');
    const reloadReady = waitReady();
    syncContributors();
    await reloadReady;
    assert.equal(loadCount, 2, 'returning to project A reloads and registers the contributor slot again');
    assert.ok(slots().some(slot => slot.id === 'mount-mod'), 'reloaded contributor is registered in slots()');

    setDimensionSurfaceGate({ available: () => true, offered: () => true });
    setSurfaces('configOn', false);
    setConfiguration('cfgSize', { build_x: 350, build_y: 250 });
    setSizingDocument({
      schema: 1, baselineMm: 250, containers: {},
      parts: { occ_xbeam: { member: { family: '*', role: 'x-beam', lengthMm: 330 } } },
      belts: {
        awd: { nodes: [], topology: { tangents: [], arcsByNode: {} } },
        '2wd': { nodes: [], topology: { tangents: [], arcsByNode: {} } },
      },
    }, 'owner-a/');
    const xBeamBox = sizedDatumBounds('occ_xbeam', '', () => ({ min: [-165, 13.5, -10], max: [165, 33.5, 10] }));
    assert.deepEqual(xBeamBox, { min: [-215, 13.5, -10], max: [215, 33.5, 10] },
      'x-beam datum bounds follow the selected build_x outside Configure');

    setDimensionSurfaceGate(null);
    setSizingDocument(null);
    resetContributorsForTest();
    const datumGroup = new THREE.Group();
    const datumPart = new THREE.Mesh(new THREE.BoxGeometry(2, 2, 2));
    datumPart.position.set(5, 0, 0);
    datumPart.userData = { seat: new THREE.Vector3(5, 0, 0), cellVi: 0 };
    datumGroup.add(datumPart);
    const datumMat = {
      version: 1, sections: [],
      axes: [{ id: 'kind', values: [{ code: 'A', default: true }] }],
      rows: [{ id: 'r_d', kind: 'part', occurrences: ['occ_d'], cells: { kind: { A: 'need' } } }],
      composition: {
        schemaVersion: 1,
        project: 'mount-mod',
        seats: [{ id: 'seat-shifted', target: { project: 'owner-a', occurrenceId: 'occ_shift' }, sourceOccurrence: 'occ_d', toleranceMm: 0.05 }],
        interactions: [
          { id: 'shift-target', sourceProject: 'mount-mod', action: 'modify', target: { project: 'owner-a', occurrenceId: 'occ_shift' }, placement: { delta: [3, 0, 0] } },
          { id: 'shift-source', sourceProject: 'mount-mod', action: 'modify', target: { project: 'mount-mod', occurrenceId: 'occ_d' }, placement: { delta: [3, 0, 0] } },
        ],
      },
    };
    globalThis.fetch = ((input: string | URL) => {
      if (String(input).endsWith('mount-mod/decision_matrix.json')) return Promise.resolve(new Response(JSON.stringify(datumMat), { status: 200 }));
      return Promise.resolve(new Response('', { status: 404 }));
    }) as typeof fetch;
    setContributorHooks({
      loader: {},
      loadDataset: async (_loader, id) => {
        const slot = contributorSlot(id, must(DATASETS[id], 'mount-mod dataset'));
        slot.MANIFEST = {};
        slot.registry = new Map([['occ|occ_d', { meshes: [datumPart], name: 'DatumPart', occId: 'occ_d', path: 'DatumPart:1' } as never]]);
        slot.cells = [{ group: datumGroup, vi: 0, vkey: 'a:1' } as never];
        setSlots([...slots(), slot]);
        return slot;
      },
      ready: () => { readyDone?.(); readyDone = null; },
    });
    setSlots([anchorSlot()]);
    setConfiguration('treeCfg', { with_mod: 'Y' });
    const datumReady = waitReady();
    setBuildState(buildSpecFromMatrix(CONFIGURATION_STATE.treeCfg));
    await datumReady;
    applyCanonicalConfigureState();
    assert.equal(shiftMesh.position.x, 8, 'owner beam stands at its modified position on the first canonical pass');
    assert.equal(datumGroup.position.x + datumPart.position.x, 8, 'source datum modification is applied before datum seating on the first pass');
    applyCanonicalConfigureState();
    assert.equal(datumGroup.position.x + datumPart.position.x, 8, 'repeated canonical pass stays aligned');
  } finally {
    registerSizingEngine(null);
    setDimensionSurfaceGate(null);
    setSizingDocument(null);
    registerContributors(null);
    resetContributorsForTest();
    installProjectSelectorHooks(null);
    globalThis.fetch = priorFetch;
    setSurfaces('configOn', priorConfigOn);
    setProject('DS', priorDs as never);
    setProject('projKey', priorProj);
    setProject('dsKey', priorDsKey);
    setMatrix('MAT', priorMat);
    setModel('BUILD', priorBuild);
    setModel('MANIFEST', priorManifest);
    setConfiguration('treeCfg', priorCfg);
    setConfiguration('cfgSize', priorSize);
    setModel('cells', priorCells);
    setModel('registry', priorRegistry);
    if (priorMountAddon) DATASETS['mount-mod'] = priorMountAddon; else delete DATASETS['mount-mod'];
  }
});

test('per-end datum seats shift each end across lengths, keep Configure-hidden parts in BOM and Download, and draw on every tab', async () => {
  const { setProject, PROJECT_STATE } = await import('./state-project.js');
  const { setMatrix, MATRIX_STATE } = await import('./state-matrix.js');
  const { setModel, MODEL_STATE } = await import('./state-model.js');
  const { setSurfaces, SURFACES_STATE } = await import('./state-surfaces.js');
  const { setConfiguration, CONFIGURATION_STATE } = await import('./state-configuration.js');
  const { BUILDER_DOCS_STATE, setBuilderDocs } = await import('./state-builder-docs.js');
  const { anchorSlot, contributorSlot, setSlots, slots } = await import('./dataset-slots.js');
  const { buildSpecFromMatrix } = await import('./build-resolve.js');
  const { registerContributors, setBuildState } = await import('./boot.js');
  const { applyCanonicalConfigureState } = await import('./configure-state.js');
  const { contributorProblems, includedContributors, resetContributorsForTest, selectedContributorOccurrences, setContributorHooks, syncContributors } = await import('./contributors.js');
  const { installProjectSelectorHooks } = await import('./project-selector.js');
  const { DATASETS } = await import('./datasets.js');
  const { allFileParts, currentBomRows } = await import('./bom.js');

  const priorFetch = globalThis.fetch;
  const priorDs = PROJECT_STATE.DS;
  const priorProj = PROJECT_STATE.projKey;
  const priorDsKey = PROJECT_STATE.dsKey;
  const priorMat = MATRIX_STATE.MAT;
  const priorBuild = MODEL_STATE.BUILD;
  const priorManifest = MODEL_STATE.MANIFEST;
  const priorCfg = CONFIGURATION_STATE.treeCfg;
  const priorSize = CONFIGURATION_STATE.cfgSize;
  const priorPreviewTab = CONFIGURATION_STATE.cfgPreviewTab;
  const priorConfigOn = SURFACES_STATE.configOn;
  const priorDeliv = BUILDER_DOCS_STATE._deliv;
  const priorCells = MODEL_STATE.cells;
  const priorRegistry = MODEL_STATE.registry;
  const priorSpanAddon = DATASETS['span-addon'];

  const ownerMat = {
    version: 1,
    tabs: [
      { id: 'base', label: 'Base' },
      { id: 'addon', label: 'Span Addon', include: 'with_span' },
    ],
    axes: [
      { id: 'with_span', tab: 'addon', values: [{ code: 'N', default: true }, { code: 'Y' }] },
      { id: 'addon_mode', tab: 'addon', values: [{ code: 'E', default: true }, { code: 'R' }, { code: 'G' }, { code: 'S' }, { code: 'C' }, { code: 'U' }] },
    ],
    sections: [],
    rows: [
      { id: 'r_rail', kind: 'part', occurrences: ['occ_rail'], cells: {} },
      { id: 'r_stock', kind: 'part', occurrences: ['occ_stock'], cells: {} },
    ],
  };

  const addonMat = {
    version: 1,
    sections: [],
    axes: [{ id: 'addon_mode', values: [{ code: 'E', default: true }, { code: 'R' }, { code: 'G' }, { code: 'S' }, { code: 'C' }, { code: 'U' }] }],
    rows: [
      { id: 'r_left', kind: 'part', occurrences: ['occ_left'], cells: {} },
      { id: 'r_right', kind: 'part', occurrences: ['occ_right'], cells: {} },
      { id: 'r_pad', kind: 'part', occurrences: ['occ_pad'], cells: {} },
      { id: 'r_bom_out', kind: 'part', occurrences: ['occ_bom_out'], cells: {} },
      { id: 'r_mid', kind: 'part', occurrences: ['occ_mid'], cells: { addon_mode: { E: 'out', R: 'out', G: 'need', S: 'need', C: 'need', U: 'need' } } },
    ],
    composition: {
      schemaVersion: 1,
      project: 'span-addon',
      seats: [
        {
          id: 'seat-ends',
          sourceWhen: { addon_mode: ['E', 'S'] },
          target: { project: 'rail-host', occurrenceId: 'occ_rail' },
          referenceBounds: { min: [-120, -10, -10], max: [120, 10, 10] },
          toleranceMm: 0.05,
          span: { axis: 'x', minLengthMm: 180, maxLengthMm: 320 },
        },
        {
          id: 'seat-rigid',
          sourceWhen: { addon_mode: ['R'] },
          target: { project: 'rail-host', occurrenceId: 'occ_rail' },
          referenceBounds: { min: [-120, -10, -10], max: [120, 10, 10] },
          toleranceMm: 0.05,
        },
        {
          id: 'seat-groups',
          sourceWhen: { addon_mode: ['G'] },
          target: { project: 'rail-host', occurrenceId: 'occ_rail' },
          referenceBounds: { min: [-120, -10, -10], max: [120, 10, 10] },
          toleranceMm: 0.05,
          span: {
            axis: 'x',
            groups: [
              { anchor: 'min', match: ['EndMin_*'] },
              { anchor: 'center', occurrences: ['occ_mid'] },
              { anchor: 'max', occurrences: ['occ_right'] },
            ],
          },
        },
        {
          id: 'seat-conflict',
          sourceWhen: { addon_mode: ['C'] },
          target: { project: 'rail-host', occurrenceId: 'occ_rail' },
          referenceBounds: { min: [-120, -10, -10], max: [120, 10, 10] },
          span: {
            axis: 'x',
            groups: [
              { anchor: 'min', match: ['EndMin_*', 'Mid_*'] },
              { anchor: 'max', occurrences: ['occ_mid', 'occ_right'] },
            ],
          },
        },
        {
          id: 'seat-unassigned',
          sourceWhen: { addon_mode: ['U'] },
          target: { project: 'rail-host', occurrenceId: 'occ_rail' },
          referenceBounds: { min: [-120, -10, -10], max: [120, 10, 10] },
          span: {
            axis: 'x',
            groups: [
              { anchor: 'min', match: ['EndMin_*'] },
              { anchor: 'max', occurrences: ['occ_right'] },
            ],
          },
        },
      ],
      interactions: [
        { id: 'replace-stock', sourceProject: 'span-addon', action: 'replace', target: { project: 'rail-host', occurrenceId: 'occ_stock' }, replacementOccurrences: ['occ_left'] },
        { id: 'mod-right', sourceProject: 'span-addon', sourceWhen: { addon_mode: ['G'] }, action: 'modify', target: { project: 'span-addon', occurrenceId: 'occ_right' }, placement: { delta: [3, 0, 0] } },
      ],
    },
  };

  const addonBom = {
    schemaVersion: 2,
    data: [
      { name: 'End Cap Left', category: 'FDM printed', componentId: 'cmp_left', geomId: 'geo_left' },
      { name: 'End Cap Right', category: 'FDM printed', componentId: 'cmp_right', geomId: 'geo_right' },
      { name: 'View Hidden Pad', category: 'FDM printed', componentId: 'cmp_pad', geomId: 'geo_pad' },
      { name: 'Excluded Context Pin', category: 'self-sourced', componentId: 'cmp_pin', geomId: 'geo_pin' },
      { name: 'Center Clip', category: 'FDM printed', componentId: 'cmp_mid', geomId: 'geo_mid' },
    ],
    occurrences: {
      occ_left: { item: 'cmp_left' },
      occ_right: { item: 'cmp_right' },
      occ_pad: { item: 'cmp_pad' },
      occ_bom_out: { item: 'cmp_pin' },
      occ_mid: { item: 'cmp_mid' },
    },
  };
  const addonPartNames = {
    version: 1,
    names: {
      'End Cap Left': 'End Cap Left',
      'End Cap Right': 'End Cap Right',
      'View Hidden Pad': 'View Hidden Pad',
      'Center Clip': 'Center Clip',
    },
    ordering: {
      'End Cap Left': { file: 'https://example.invalid/files/left_cap.stl', fileLabel: 'STL' },
      'View Hidden Pad': { file: 'https://example.invalid/files/hidden_pad.stl', fileLabel: 'STL' },
      'Excluded Context Pin': { file: 'https://example.invalid/files/excluded_pin.stl', fileLabel: 'STL' },
    },
  };
  const addonSeq = {
    seq: {
      steps: [],
      groups: [
        { id: 'grp_view_only', members: ['occ|occ_pad'], cfgExclude: true },
        { id: 'grp_bom_out', members: ['occ|occ_bom_out'], cfgExclude: true, bomExclude: true },
      ],
      roleGroup: {},
    },
  };

  const ownerBom = {
    schemaVersion: 2,
    data: [
      { name: 'Datum Rail', category: 'self-sourced', componentId: 'cmp_rail', geomId: 'geo_rail' },
      { name: 'Stock Stop', category: 'FDM printed', componentId: 'cmp_stock', geomId: 'geo_stock' },
    ],
    occurrences: {
      occ_rail: { item: 'cmp_rail' },
      occ_stock: { item: 'cmp_stock' },
    },
  };

  const makeBoxMesh = (w: number, h: number, d: number, x: number, y: number, z: number) => {
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(w, h, d));
    mesh.position.set(x, y, z);
    mesh.userData = { seat: new THREE.Vector3(x, y, z), cellVi: 0 };
    return mesh;
  };

  const ownerGroup = new THREE.Group();
  let railMesh = makeBoxMesh(240, 20, 20, 0, 50, -20);
  const stockMesh = makeBoxMesh(10, 10, 10, 0, 0, 0);
  ownerGroup.add(railMesh, stockMesh);

  const setRailDims = (lengthX: number, sizeY = 20, sizeZ = 20, centerX = 0) => {
    ownerGroup.remove(railMesh);
    railMesh = makeBoxMesh(lengthX, sizeY, sizeZ, centerX, 50, -20);
    ownerGroup.add(railMesh);
    MODEL_STATE.registry.set('occ|occ_rail', { meshes: [railMesh], name: 'Datum Rail', occId: 'occ_rail', vi: 0, members: new Set([0]) });
  };

  const addonGroup = new THREE.Group();
  const leftMesh = makeBoxMesh(20, 10, 10, -100, 0, 0);
  const rightMesh = makeBoxMesh(20, 10, 10, 100, 0, 0);
  const padMesh = makeBoxMesh(40, 10, 10, 0, 0, 0);
  const bomOutMesh = makeBoxMesh(6, 6, 6, 0, 0, 0);
  const midMesh = makeBoxMesh(30, 10, 10, 0, 0, 0);
  addonGroup.add(leftMesh, rightMesh, padMesh, bomOutMesh, midMesh);

  DATASETS['span-addon'] = datasetRow({
    id: 'span-addon',
    project: 'span-addon',
    seq: 'span-addon',
    base: 'variants/projects/span-addon/',
    matrix: 'variants/projects/span-addon/decision_matrix.json',
    derivedPaths: { bom: 'variants/projects/span-addon/derived/bom.json' },
    partNames: true,
  });

  globalThis.fetch = ((input: string | URL) => {
    const url = String(input);
    if (url.endsWith('span-addon/decision_matrix.json')) return Promise.resolve(new Response(JSON.stringify(addonMat), { status: 200 }));
    if (url.endsWith('span-addon/derived/bom.json')) return Promise.resolve(new Response(JSON.stringify(addonBom), { status: 200 }));
    if (url.endsWith('span-addon/part_names.json')) return Promise.resolve(new Response(JSON.stringify(addonPartNames), { status: 200 }));
    if (url.includes('/load-sequence?dataset=span-addon') || url.endsWith('_sequence/span-addon.json')) return Promise.resolve(new Response(JSON.stringify(addonSeq), { status: 200 }));
    return Promise.resolve(new Response('', { status: 404 }));
  }) as typeof fetch;

  let readyDone: (() => void) | null = null;
  const waitReady = () => new Promise<void>(resolve => { readyDone = resolve; });

  try {
    resetContributorsForTest();
    registerContributors(syncContributors);
    const ownerDs = datasetRow({ id: 'rail-host', project: 'rail-host', seq: 'rail-host', base: 'variants/projects/rail-host/', derivedPaths: { bom: '' } });
    setProject('DS', ownerDs);
    setProject('projKey', 'rail-host');
    setProject('dsKey', 'rail-host');
    setMatrix('MAT', ownerMat as never);
    setBuilderDocs('_deliv', { bom: ownerBom });
    setModel('MANIFEST', {
      'v:1': {
        parts: [
          { occId: 'occ_rail', comp: 'Rail', name: 'Datum Rail', componentId: 'cmp_rail', geomId: 'geo_rail' },
          { occId: 'occ_stock', comp: 'Stock', name: 'Stock Stop', componentId: 'cmp_stock', geomId: 'geo_stock' },
        ],
      },
    });
    setModel('cells', [{ group: ownerGroup, vi: 0, vkey: 'v:1' } as never]);
    setModel('registry', new Map([
      ['occ|occ_rail', { meshes: [railMesh], name: 'Datum Rail', occId: 'occ_rail', vi: 0, members: new Set([0]) } as never],
      ['occ|occ_stock', { meshes: [stockMesh], name: 'Stock Stop', occId: 'occ_stock', vi: 0, members: new Set([0]) } as never],
    ]));
    setSlots([anchorSlot()]);

    installProjectSelectorHooks({
      projectsAddress: () => '', leaveForProjects: () => {}, crumbs: (_p, l) => [{ label: l }],
      takeIncludes: () => null, buildChoice: () => null,
      buildParts: () => [
        { label: 'Rail Host', fields: [], guide: true },
        { label: 'Span Addon', fields: ['with_span'], guide: false, project: 'span-addon', pin: {} },
      ],
    });
    setContributorHooks({
      loader: {},
      loadDataset: async (_loader, id) => {
        const slot = contributorSlot(id, must(DATASETS[id], 'span-addon dataset'));
        slot.MANIFEST = {};
        slot.registry = new Map([
          ['occ|occ_left', { meshes: [leftMesh], name: 'End Cap Left', occId: 'occ_left', path: 'EndMin_Left:1' } as never],
          ['occ|occ_right', { meshes: [rightMesh], name: 'End Cap Right', occId: 'occ_right', path: 'EndMax_Right:1' } as never],
          ['occ|occ_pad', { meshes: [padMesh], name: 'View Hidden Pad', occId: 'occ_pad', path: 'Pad:1' } as never],
          ['occ|occ_bom_out', { meshes: [bomOutMesh], name: 'Excluded Context Pin', occId: 'occ_bom_out', path: 'Pin:1' } as never],
          ['occ|occ_mid', { meshes: [midMesh], name: 'Center Clip', occId: 'occ_mid', path: 'Mid_Clip:1' } as never],
        ]);
        slot.cells = [{ group: addonGroup, vi: 0, vkey: 'a:1' } as never];
        setSlots([...slots(), slot]);
        return slot;
      },
      ready: () => { readyDone?.(); readyDone = null; },
    });

    setSurfaces('configOn', true);
    setConfiguration('cfgPreviewTab', { 'rail-host': 'base' });
    setConfiguration('treeCfg', { with_span: 'Y', addon_mode: 'E' });
    const firstReady = waitReady();
    setBuildState(buildSpecFromMatrix(CONFIGURATION_STATE.treeCfg));
    await firstReady;
    applyCanonicalConfigureState();

    assert.deepEqual(contributorProblems(), [], 'per-end seat succeeds at authored length');
    assert.equal(leftMesh.visible, true, 'included add-on draws on the earlier base tab');
    assert.equal(rightMesh.visible, true, 'right end draws on the earlier base tab');
    assert.equal(padMesh.visible, false, 'cfgExclude-only part remains hidden in Configure view');
    assert.equal(bomOutMesh.visible, false, 'bomExclude part remains hidden in Configure view');
    assert.equal(stockMesh.visible, false, 'replaced stock part is hidden');

    const loadedAddon = must(includedContributors()[0]?.contributor, 'loaded span addon');
    assert.deepEqual(selectedContributorOccurrences(loadedAddon).sort(), ['occ_left', 'occ_pad', 'occ_right'],
      'combined BOM keeps Configure-hidden parts and excludes bomExclude parts');
    assert.ok(currentBomRows().some(row => row.name === 'View Hidden Pad' && row.section === 'Span Addon'),
      'Configure-hidden part appears in combined BOM');
    assert.equal(currentBomRows().some(row => row.name === 'Excluded Context Pin'), false,
      'bomExclude part stays out of combined BOM');
    const urls = allFileParts().map(file => file.url);
    assert.ok(urls.includes('https://example.invalid/files/hidden_pad.stl'), 'Configure-hidden part STL stays in Download');
    assert.ok(urls.includes('https://example.invalid/files/left_cap.stl'), 'visible contributor STL stays in Download');
    assert.equal(urls.includes('https://example.invalid/files/excluded_pin.stl'), false, 'bomExclude STL stays out of Download');

    setConfiguration('cfgPreviewTab', { 'rail-host': 'addon' });
    applyCanonicalConfigureState();
    assert.equal(leftMesh.visible, true, 'included add-on draws on its own tab');
    setConfiguration('cfgPreviewTab', { 'rail-host': 'base' });
    applyCanonicalConfigureState();
    assert.equal(leftMesh.visible, true, 'switching back to the base tab keeps the add-on visible');

    setRailDims(200);
    applyCanonicalConfigureState();
    assert.deepEqual(contributorProblems(), [], 'shorter rail length succeeds with per-end seat');
    assert.equal(addonGroup.position.x + leftMesh.position.x, -80, 'min-end part follows shorter min end (+20 mm)');
    assert.equal(addonGroup.position.x + rightMesh.position.x, 80, 'max-end part follows shorter max end (-20 mm)');
    assert.equal(addonGroup.position.y, 50, 'cross-section Y translation tracks carrier datum');
    assert.equal(addonGroup.position.z, -20, 'cross-section Z translation tracks carrier datum');

    setRailDims(300, 20, 20, 15);
    applyCanonicalConfigureState();
    assert.deepEqual(contributorProblems(), [], 'longer off-center rail succeeds with per-end seat');
    assert.equal(addonGroup.position.x + leftMesh.position.x, -115, 'min-end part stays 20 mm from carrier min (-135)');
    assert.equal(addonGroup.position.x + rightMesh.position.x, 145, 'max-end part stays 20 mm from carrier max (+165)');

    applyCanonicalConfigureState();
    assert.equal(addonGroup.position.x + leftMesh.position.x, -115, 'repeated sync does not accumulate min-end shifts');
    assert.equal(addonGroup.position.x + rightMesh.position.x, 145, 'repeated sync does not accumulate max-end shifts');

    setRailDims(200, 25, 20);
    applyCanonicalConfigureState();
    assert.deepEqual(contributorProblems(), ['Span Addon is not drawn: its seat datum is 240.0 × 20.0 × 20.0 mm, the build\'s 200.0 × 25.0 × 20.0 mm.'],
      'cross-section mismatch still refuses even with span and prints the not-drawn notice once');
    assert.equal(leftMesh.visible, false);
    assert.equal(stockMesh.visible, true, 'refused seat restores replaced stock part');

    setRailDims(160);
    applyCanonicalConfigureState();
    assert.ok(contributorProblems().some(msg => msg.includes('minimum 180.0 mm')), 'length below minLengthMm refuses');
    assert.equal(stockMesh.visible, true);

    setRailDims(340);
    applyCanonicalConfigureState();
    assert.ok(contributorProblems().some(msg => msg.includes('maximum 320.0 mm')), 'length above maxLengthMm refuses');
    assert.equal(stockMesh.visible, true);

    setRailDims(200);
    setConfiguration('treeCfg', { with_span: 'Y', addon_mode: 'R' });
    setBuildState(buildSpecFromMatrix(CONFIGURATION_STATE.treeCfg));
    applyCanonicalConfigureState();
    assert.ok(contributorProblems().some(msg => msg.includes('seat datum is')), 'rigid seat rule without span keeps strict length check');
    assert.equal(leftMesh.visible, false);
    assert.equal(stockMesh.visible, true);

    setRailDims(240);
    applyCanonicalConfigureState();
    assert.deepEqual(contributorProblems(), [], 'rigid seat rule succeeds at authored length');
    assert.equal(leftMesh.visible, true);

    setRailDims(200);
    setConfiguration('treeCfg', { with_span: 'Y', addon_mode: 'S' });
    setBuildState(buildSpecFromMatrix(CONFIGURATION_STATE.treeCfg));
    applyCanonicalConfigureState();
    assert.ok(contributorProblems().some(msg => msg.includes('crosses the seat midpoint')), 'auto-split refuses a drawn part that spans the midpoint when length changes');
    assert.equal(leftMesh.visible, false);
    assert.equal(stockMesh.visible, true);

    setConfiguration('treeCfg', { with_span: 'Y', addon_mode: 'G' });
    setBuildState(buildSpecFromMatrix(CONFIGURATION_STATE.treeCfg));
    applyCanonicalConfigureState();
    assert.deepEqual(contributorProblems(), [], 'explicit span groups assign min, center, and max anchors');
    assert.equal(addonGroup.position.x + leftMesh.position.x, -80, 'min group moves +20 mm on 200 mm rail');
    assert.equal(addonGroup.position.x + midMesh.position.x, 0, 'center group stays centered on 200 mm rail');
    assert.equal(addonGroup.position.x + rightMesh.position.x, 83, 'max group combines -20 mm span shift with +3 mm modify delta');

    setConfiguration('treeCfg', { with_span: 'Y', addon_mode: 'C' });
    setBuildState(buildSpecFromMatrix(CONFIGURATION_STATE.treeCfg));
    applyCanonicalConfigureState();
    assert.ok(contributorProblems().some(msg => msg.includes('conflicting seat anchors')), 'conflicting anchor groups refuse cleanly');
    assert.equal(stockMesh.visible, true);

    setConfiguration('treeCfg', { with_span: 'Y', addon_mode: 'U' });
    setBuildState(buildSpecFromMatrix(CONFIGURATION_STATE.treeCfg));
    applyCanonicalConfigureState();
    assert.ok(contributorProblems().some(msg => msg.includes('not assigned to a seat group')), 'unassigned drawn part refuses cleanly when groups are declared');
    assert.equal(stockMesh.visible, true);

    setConfiguration('treeCfg', { with_span: 'N', addon_mode: 'G' });
    setBuildState(buildSpecFromMatrix(CONFIGURATION_STATE.treeCfg));
    applyCanonicalConfigureState();
    assert.equal(leftMesh.visible, false, 'excluded add-on hides on every tab');
    assert.equal(leftMesh.position.x, -100, 'excluded add-on restores mesh seat');
    assert.equal(rightMesh.position.x, 100, 'excluded add-on restores modified mesh seat');
    assert.equal(stockMesh.visible, true, 'excluded add-on restores stock part');
  } finally {
    registerContributors(null);
    resetContributorsForTest();
    installProjectSelectorHooks(null);
    globalThis.fetch = priorFetch;
    setSurfaces('configOn', priorConfigOn);
    setBuilderDocs('_deliv', priorDeliv);
    setProject('DS', priorDs as never);
    setProject('projKey', priorProj);
    setProject('dsKey', priorDsKey);
    setMatrix('MAT', priorMat);
    setModel('BUILD', priorBuild);
    setModel('MANIFEST', priorManifest);
    setConfiguration('treeCfg', priorCfg);
    setConfiguration('cfgSize', priorSize);
    setConfiguration('cfgPreviewTab', priorPreviewTab);
    setModel('cells', priorCells);
    setModel('registry', priorRegistry);
    if (priorSpanAddon) DATASETS['span-addon'] = priorSpanAddon; else delete DATASETS['span-addon'];
  }
});

test('a mounted project draws every copy with its own material bindings, beside a host that keeps its own', async () => {
  const { CONFIGURATION_STATE, setConfiguration } = await import('./state-configuration.js');
  const { DATASETS } = await import('./datasets.js');
  const { SETTINGS_STATE, setSettings } = await import('./state-settings.js');
  const { setAuthored, AUTHORED_STATE } = await import('./state-authored.js');
  const { installProjectSelectorHooks } = await import('./project-selector.js');
  const { includedContributors, resetContributorsForTest, setContributorHooks, syncContributors } = await import('./contributors.js');
  const { registerContributors, setBuildState } = await import('./boot.js');
  const { buildSpecFromMatrix } = await import('./build-resolve.js');
  const { collectMaterials } = await import('./materials.js');
  const { reapplyLookMaterials } = await import('./appearance.js');
  type StandardMat = import('three').MeshStandardMaterial;
  const prior = { fetch: globalThis.fetch, pivot: ST.pivot, spread: ST.spreadRoot, scene: ST.scene, m4: ST._m4, ds: PROJECT_STATE.DS, projKey: PROJECT_STATE.projKey, dsKey: PROJECT_STATE.dsKey,
    mat: MATRIX_STATE.MAT, cfg: CONFIGURATION_STATE.treeCfg, cells: MODEL_STATE.cells, registry: MODEL_STATE.registry, bindings: MODEL_STATE.MATERIAL_BINDINGS, buckets: MODEL_STATE.matBuckets,
    ref: SETTINGS_STATE.MATERIAL_REFERENCE_DOC, authored: AUTHORED_STATE.AUTHORED, addon: DATASETS['addon-a'] };
  const box = () => new THREE.BoxGeometry(1, 1, 1);
  const standard = (name: string, rgb: [number, number, number]) => new THREE.MeshStandardMaterial({ name, color: new THREE.Color(...rgb), metalness: 1, roughness: 0.4 });
  const documents: Record<string, unknown> = {
    'addon-a/decision_matrix.json': { version: 1, sections: [], axes: [{ id: 'kind', values: [{ code: 'A', default: true }] }],
      mount: { seats: ['seat-a', 'seat-b'], stack: ['Part-a*', 'Part-b*', 'Part-c*'], at: [0, 0, 0] },
      rows: [{ id: 'r_all', kind: 'part', occurrences: ['occ_a', 'occ_b', 'occ_c'], cells: { kind: { A: 'need' } } }] },
    'addon-a/manifest.json': { 'v:1': { parts: ['a', 'b', 'c'].map(x => ({ occId: 'occ_' + x, comp: 'part_' + x, name: 'Part-' + x, path: 'Part-' + x + ':1', m: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1] })) } },
    'addon-a/appearances.json': {},
    'addon-a/material_bindings.json': { bindings: { 'n:source-a': 'n:finish-a', 'n:shared-name': 'n:finish-b' } },
  };
  globalThis.fetch = ((input: string | URL) => {
    const doc = documents[String(input)];
    return Promise.resolve(doc ? new Response(JSON.stringify(doc), { status: 200 }) : new Response('', { status: 404 }));
  }) as typeof fetch;
  try {
    ST.scene = new THREE.Scene();
    ST.pivot = new THREE.Group();
    ST.spreadRoot = new THREE.Group();
    ST.pivot.add(ST.spreadRoot);
    ST.scene.add(ST.pivot);
    ST._m4 = new THREE.Matrix4();
    ST.envIntensity = 1;
    resetContributorsForTest();
    registerContributors(syncContributors);
    const ownerDs = datasetRow({ id: 'host', base: 'host/' });
    setProject('DS', ownerDs);
    setProject('projKey', 'host');
    setProject('dsKey', 'host');
    setMatrix('MAT', { version: 1, sections: [], axes: [{ id: 'with_addon', values: [{ code: 'N', default: true }, { code: 'Y' }] }],
      seats: [{ id: 'seat-a', at: [10, 0, 0] }, { id: 'seat-b', at: [20, 0, 0] }], rows: [{ id: 'r_base', kind: 'part', occurrences: ['occ_host'], cells: {} }] } as never);
    const ownerMat = standard('Shared Name', [0.5, 0.5, 0.5]);
    const ownerMesh = new THREE.Mesh(box(), ownerMat);
    ownerMesh.userData = { partKey: 'occ|occ_a', seat: new THREE.Vector3(), cellVi: 0 };
    const ownerCell = new THREE.Group();
    ownerCell.add(ownerMesh);
    ST.spreadRoot.add(ownerCell);
    setModel('cells', [{ group: ownerCell, vi: 0, vkey: 'v:1' } as never]);
    setModel('registry', new Map([['occ|occ_a', { meshes: [ownerMesh], name: 'Host part', occId: 'occ_a', geomId: 'host-geometry', vi: 0, members: new Set([0]) } as never]]));
    setModel('MATERIAL_BINDINGS', { 'n:shared-name': 'n:finish-host' });
    setModel('matBuckets', []);
    setAuthored('AUTHORED', partial<import('./state-authored.js').AuthoredDocument>({ geometryAppearances: { 'host-geometry': { slots: { 'n:source-a': 'n:finish-host' } } } }));
    setSettings('MATERIAL_REFERENCE_DOC', { version: 2, matV: 7, mats: {
      'n:finish-host': { color: [0.01, 0.01, 0.01], metal: 1, rough: 0.6, opacity: 1 },
      'n:finish-a': { color: [0.04, 0.04, 0.04], metal: 0, rough: 0.78, opacity: 1 },
      'n:finish-b': { color: [0.5, 0.5, 0.5], metal: 1, rough: 0.7, opacity: 1 },
    } });
    setSlots([anchorSlot()]);
    collectMaterials();
    reapplyLookMaterials();
    assert.equal(ownerMat.roughness, 0.6, 'the host draws its own binding');

    DATASETS['addon-a'] = datasetRow({ id: 'addon-a', project: 'addon-a', base: 'addon-a/', matrix: 'addon-a/decision_matrix.json', derivedPaths: {}, partNames: false, instanced: true,
      manifest: 'addon-a/manifest.json', lib: 'addon-a/shared.glb', appearances: 'addon-a/appearances.json', materialBindings: 'addon-a/material_bindings.json',
      faceGroups: 'addon-a/face_groups.json', smartObjects: 'addon-a/smart_objects.json' });
    const library = new THREE.Group();
    for (const [name, material] of [['part_a', standard('Source A', [0.3, 0.3, 0.3])], ['part_b', standard('Shared Name', [0.4, 0.4, 0.4])], ['part_c', standard('Source C', [0.2, 0.2, 0.2])]] as const) {
      const mesh = new THREE.Mesh(box(), material);
      mesh.name = name;
      library.add(mesh);
    }
    installProjectSelectorHooks({
      projectsAddress: () => '', leaveForProjects: () => {}, crumbs: (_p, l) => [{ label: l }], takeIncludes: () => null, buildChoice: () => null,
      buildParts: () => [{ label: 'Host', fields: [], guide: true }, { label: 'Add-on', fields: ['with_addon'], guide: false, project: 'addon-a', pin: {} }],
    });
    let readyDone: (() => void) | null = null;
    setContributorHooks({ loader: { loadAsync: async () => ({ scene: library }) }, loadDataset: loadContributorDataset, ready: () => { readyDone?.(); readyDone = null; } });
    setConfiguration('treeCfg', { with_addon: 'Y' });
    const ready = new Promise<void>(resolve => { readyDone = resolve; });
    setBuildState(buildSpecFromMatrix(CONFIGURATION_STATE.treeCfg));
    await ready;
    syncContributors();

    const addon = must(includedContributors()[0]?.contributor, 'the add-on loaded');
    const own = (key: string) => must(addon.slot.registry.get(key)?.meshes[0], key).material as StandardMat;
    const copies = (addon.mounted?.groups || []).flatMap(group => group.children) as import('three').Mesh[];
    assert.equal(copies.length, 6, 'three parts mounted at two seats');
    const check = (when: string) => {
      assert.equal(own('occ|occ_a').roughness, 0.78, `${when}: the add-on's own binding, not the host's authored finish for the same part key`);
      assert.equal(own('occ|occ_b').roughness, 0.7, `${when}: the add-on's binding wins over the host's binding of the same source name`);
      assert.equal(own('occ|occ_c').roughness, 0.4, `${when}: an unbound add-on source keeps its own finish`);
      for (const copy of copies) assert.ok(MODEL_STATE.matBuckets.some(b => b.mats.includes(copy.material as StandardMat)), `${when}: every mounted copy is drawn by a material bucket`);
      assert.equal(ownerMat.roughness, 0.6, `${when}: the host keeps its own binding`);
      assert.ok(MODEL_STATE.matBuckets.find(b => b.sig === 'n:finish-a')?.mats.includes(own('occ|occ_a')), `${when}: the add-on joins the shared bucket of its finish`);
    };
    check('on arrival');
    collectMaterials();
    reapplyLookMaterials();
    check('after a full rebuild');
  } finally {
    resetContributorsForTest();
    setContributorHooks(null);
    globalThis.fetch = prior.fetch;
    Object.assign(ST, { pivot: prior.pivot, spreadRoot: prior.spread, scene: prior.scene, _m4: prior.m4 });
    setProject('DS', prior.ds as never);
    setProject('projKey', prior.projKey as never);
    setProject('dsKey', prior.dsKey as never);
    setMatrix('MAT', prior.mat);
    setConfiguration('treeCfg', prior.cfg);
    setModel('cells', prior.cells);
    setModel('registry', prior.registry);
    setModel('MATERIAL_BINDINGS', prior.bindings);
    setModel('matBuckets', prior.buckets);
    setSettings('MATERIAL_REFERENCE_DOC', prior.ref);
    setAuthored('AUTHORED', prior.authored);
    setSlots([anchorSlot()]);
    if (prior.addon) DATASETS['addon-a'] = prior.addon; else delete DATASETS['addon-a'];
  }
});

test('a mounted add-on with a size recipe stretches to the host size, rebuilds on a size change, and reports a size it is not offered at', async () => {
  const { CONFIGURATION_STATE, setConfiguration } = await import('./state-configuration.js');
  const { installProjectSelectorHooks } = await import('./project-selector.js');
  const { DATASETS } = await import('./datasets.js');
  const { setDimensionSurfaceGate } = await import('./dimensions.js');
  const { contributorProblems, followPin, includedContributors, resetContributorsForTest, setContributorHooks, syncContributors } = await import('./contributors.js');

  const priorFetch = globalThis.fetch;
  const priorDs = PROJECT_STATE.DS, priorProj = PROJECT_STATE.projKey, priorMat = MATRIX_STATE.MAT;
  const priorCfg = CONFIGURATION_STATE.treeCfg, priorSize = CONFIGURATION_STATE.cfgSize, priorCells = MODEL_STATE.cells;
  const priorAddon = DATASETS['sized-addon'];

  const ownerGroup = new THREE.Group();
  const geom = new THREE.BoxGeometry(200, 200, 40);
  geom.translate(0, 0, 20);
  const addonMesh = new THREE.Mesh(geom);
  addonMesh.userData = { seat: new THREE.Vector3(0, 0, 0), cellVi: 0 };
  const makeSlot = () => {
    const slot = contributorSlot('sized-addon', DATASETS['sized-addon'] as never);
    slot.MANIFEST = { _main: { parts: [{ occId: 'occ_a', comp: 'part-a', name: 'Part A' }] } };
    slot.registry = new Map([['occ|occ_a', { meshes: [addonMesh], name: 'Part A', occId: 'occ_a', path: 'Part A:1' } as never]]);
    slot.cells = [{ group: new THREE.Group(), vi: 0, vkey: 'main' } as never];
    return slot;
  };
  const recipe = {
    format: 'monolith-size-recipe-v1',
    axis: 'family',
    families: { F1: { tree: 'F1', size: { size_x: 250, size_y: 250 } } },
    stretch: {
      box: { F1: { min: [-100, -100, 0], max: [100, 100, 40] } },
      hold: { x: 'mid', y: 'mid', z: 'min' },
      grow: { x: { size_x: 1 }, y: { size_y: 1 } },
    },
    parts: { F1: { occ_a: { x: ['min', 'max'], y: ['min', 'max'], z: 'min' } } },
  };
  const addonMatrix = {
    version: 1,
    axes: [{ id: 'family', values: [{ code: 'F1', default: true }, { code: 'F2' }] }],
    dimensions: [
      { id: 'size_x', label: 'Size X', surface: 'builder.parametric-scene', min: 150, max: 600, step: 10, default: 250 },
      { id: 'size_y', label: 'Size Y', surface: 'builder.parametric-scene', min: 150, max: 600, step: 10, default: 250 },
    ],
    mount: { seats: ['seat-a'], stack: ['Part A:1'], at: [0, 0, 0] },
    sections: [{ id: 's1', label: 'Part A' }],
    rows: [{ id: 'r1', kind: 'part', section: 's1', occurrences: ['occ_a'], cells: {} }],
  };
  let pinFamily = 'F1';
  try {
    setDimensionSurfaceGate({ available: () => true, offered: () => true });
    DATASETS['sized-addon'] = datasetRow({ id: 'sized-addon', base: 'sized-addon/', matrix: 'sized-addon/decision_matrix.json', derivedPaths: {}, partNames: false });
    setProject('projKey', 'host');
    setProject('DS', datasetRow({ id: 'host' }));
    setModel('cells', [{ group: ownerGroup, vi: 0, vkey: 'main' } as never]);
    setMatrix('MAT', {
      version: 1,
      tabs: [{ id: 'tab-a', label: 'Tab A', include: 'with_tab_a' }, { id: 'tab-b', label: 'Tab B', include: 'with_tab_b' }, { id: 'addon', label: 'Add-on', include: 'with_addon' }],
      axes: [
        { id: 'with_tab_a', tab: 'tab-a', values: [{ code: 'Y', default: true }, { code: 'N' }] },
        { id: 'with_tab_b', tab: 'tab-b', values: [{ code: 'Y', default: true }, { code: 'N' }] },
        { id: 'style', tab: 'tab-b', values: [{ code: 'E', default: true }, { code: 'F' }] },
        { id: 'with_addon', tab: 'addon', values: [{ code: 'Y', default: true }, { code: 'N' }] },
      ],
      dimensions: [
        { id: 'size_x', min: 150, max: 800, step: 10, default: 250 },
        { id: 'size_y', min: 150, max: 800, step: 10, default: 250 },
        { id: 'size_z', min: 150, max: 800, step: 10, default: 250 },
      ],
      seats: [{ id: 'seat-a', at: [0, 0, { size: 'size_z', times: 1, plus: 60 }] }],
      sections: [],
      rows: [],
    } as never);
    setConfiguration('treeCfg', { with_tab_a: 'Y', with_tab_b: 'Y', style: 'E', with_addon: 'Y' });
    setConfiguration('cfgSize', { size_x: 250, size_y: 250, size_z: 250 });
    installProjectSelectorHooks({
      projectsAddress: () => '', leaveForProjects: () => {}, crumbs: (_p, l) => [{ label: l }],
      takeIncludes: () => null, buildChoice: () => null,
      buildParts: () => [{ label: 'Part A', fields: ['with_addon'], guide: false, project: 'sized-addon', pin: { family: pinFamily } }],
    });
    globalThis.fetch = (async (url: string | URL) => {
      const target = String(url);
      if (target.endsWith('sized-addon/decision_matrix.json')) return new Response(JSON.stringify(addonMatrix), { status: 200 });
      if (target.endsWith('sized-addon/size_recipe.json')) return new Response(JSON.stringify(recipe), { status: 200 });
      return new Response('', { status: 404 });
    }) as typeof fetch;

    let readyResolve: (() => void) | null = null;
    const loadedPromise = new Promise<void>(resolve => { readyResolve = resolve; });
    setContributorHooks({ loader: {}, loadDataset: async () => makeSlot() as never, ready: () => { readyResolve?.(); readyResolve = null; } });
    syncContributors();
    await loadedPromise;
    syncContributors();

    const loaded = must(includedContributors()[0]?.contributor, 'sized mounted add-on');
    const worldBox = () => {
      const group = must(loaded.mounted?.groups[0], 'mounted group');
      group.updateMatrixWorld(true);
      const copy = must(group.children[0] as import('three').Mesh | undefined, 'mounted copy');
      copy.geometry.computeBoundingBox();
      return must(copy.geometry.boundingBox, 'mounted box').clone().applyMatrix4(copy.matrixWorld);
    };
    const roundBox = (b: import('three').Box3) => [b.min.toArray().map(Math.round), b.max.toArray().map(Math.round)];
    assert.deepEqual(contributorProblems(), []);
    assert.deepEqual(roundBox(worldBox()), [[-100, -100, 310], [100, 100, 350]], 'at its reference size the stack sits on its seat unchanged');

    setConfiguration('cfgSize', { size_x: 350, size_y: 300, size_z: 400 });
    syncContributors();
    assert.deepEqual(contributorProblems(), []);
    assert.deepEqual(roundBox(worldBox()), [[-150, -125, 460], [150, 125, 500]], 'a larger host stretches the stack and moves it to the larger seat');

    setMatrix('MAT', { ...must(MATRIX_STATE.MAT, 'host tree'), seats: [{ id: 'seat-a', at: [0, 0, 100] }] } as never);
    setConfiguration('cfgSize', { size_x: 400, size_y: 300, size_z: 400 });
    syncContributors();
    assert.deepEqual(roundBox(worldBox()), [[-175, -125, 100], [175, 125, 140]], 'a size change rebuilds the copies even when the seat itself does not move');

    setConfiguration('cfgSize', { size_x: 250, size_y: 250, size_z: 250 });
    syncContributors();
    assert.deepEqual(roundBox(worldBox()), [[-100, -100, 100], [100, 100, 140]], 'the reference size restores the reference shape');

    setConfiguration('cfgSize', { size_x: 700, size_y: 300, size_z: 250 });
    syncContributors();
    assert.deepEqual(contributorProblems(), ['Part A is not drawn: it is offered at 150 to 600 mm on Size X.']);
    assert.equal(loaded.mounted?.groups.every(group => !group.visible), true, 'a size it is not offered at hides the stack');

    setConfiguration('cfgSize', { size_x: 350, size_y: 300, size_z: 250 });
    pinFamily = 'F2';
    syncContributors();
    assert.equal(contributorProblems().length, 1, 'a family its recipe does not size is reported');
    assert.equal(loaded.mounted, undefined, 'a failed sizing drops the stale copies');

    pinFamily = 'F1';
    syncContributors();
    assert.deepEqual(contributorProblems(), []);
    assert.deepEqual(roundBox(worldBox()), [[-150, -125, 100], [150, 125, 140]], 'a sized family again rebuilds the stretched copies');

    const mapped = { look: { from: 'style', map: { E: ['E'], F: ['F'] }, whenExcluded: ['F'] } };
    assert.deepEqual(followPin(mapped, { with_tab_b: 'Y', style: 'E' }, { look: 'F' }, MATRIX_STATE.MAT), { look: ['E'] });
    assert.deepEqual(followPin(mapped, { with_tab_b: 'Y', style: 'F' }, { look: 'F' }, MATRIX_STATE.MAT), { look: 'F' });
    assert.deepEqual(followPin(mapped, { with_tab_b: 'N', style: 'E' }, { look: 'E' }, MATRIX_STATE.MAT), { look: ['F'] }, 'with its source tab switched off the pin takes its fallback, whatever the hidden field still holds');
    const two = { look: { from: 'style', map: { E: ['E'], F: ['F'] }, whenExcluded: ['F', 'N'] } };
    assert.deepEqual(followPin(two, { with_tab_b: 'N', style: 'E' }, { look: 'N' }, MATRIX_STATE.MAT), { look: 'N' }, 'a choice the fallback allows is kept');
    assert.deepEqual(followPin(two, { with_tab_b: 'N', style: 'E' }, { look: 'E' }, MATRIX_STATE.MAT), { look: ['F', 'N'] }, 'a choice it does not allow falls back to the list');
    assert.deepEqual(followPin({ look: { from: 'style', map: { E: ['E'], F: ['F'] } } }, { with_tab_b: 'N', style: 'E' }, { look: 'F' }, MATRIX_STATE.MAT), { look: ['E'] }, 'without a fallback the pin follows the field as before');
  } finally {
    setDimensionSurfaceGate(null);
    resetContributorsForTest();
    installProjectSelectorHooks(null);
    globalThis.fetch = priorFetch;
    setProject('DS', priorDs as never);
    setProject('projKey', priorProj);
    setMatrix('MAT', priorMat);
    setConfiguration('treeCfg', priorCfg);
    setConfiguration('cfgSize', priorSize);
    setModel('cells', priorCells);
    if (priorAddon) DATASETS['sized-addon'] = priorAddon; else delete DATASETS['sized-addon'];
  }
});
