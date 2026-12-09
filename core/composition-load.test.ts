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
