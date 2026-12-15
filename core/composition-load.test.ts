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
