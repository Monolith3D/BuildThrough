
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
const { playbackSlot, memberSlot, setSlots, slots }=await import('./member-slots.js');
const { buildShared }=await import('./loader.js');
const { loadMemberDataset }=await import('./boot.js');
const { compositionBomRows, compositionCategoryOrder, memberBomRows }=await import('./bom.js');
const { at, must }=await import('./checked.js');

test('two projects loaded at once, and the single project that must not notice', async () => {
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
  Reflect.set(PROJECT_STATE,'SLOTS',undefined);

  const anchor=playbackSlot();
  assert.equal(anchor.registry,MODEL_STATE.registry,'the anchor aliases the one registry, it does not copy it');
  setModel('MANIFEST', {v:{parts:[]}});
  assert.equal(anchor.MANIFEST,MODEL_STATE.MANIFEST,'a field reassigned after registration is still seen');
  anchor.MAT=partial<import('./build-resolve.js').MatrixDocument>({rows:[]});
  assert.equal(MATRIX_STATE.MAT,anchor.MAT,'a write through the slot is a write to ST');
  setModel('MANIFEST', null);
  setMatrix('MAT', null);

  assert.equal(slots().length,1);
  assert.equal(at(slots(),0).registry,MODEL_STATE.registry);
  setSlots([playbackSlot()]);
  assert.equal(must(PROJECT_STATE.SLOTS,'the registered slots').length,1);

  const manifest={_main:{parts:[
    {occId:'x_rail', comp:'x_rail', name:'X rail'},
    {occId:'m5x12', comp:'m5x12', name:'M5x12'}
  ]}};
  const library=new Map<string,import('./meshlib.js').MeshLibraryEntry[]>();

  buildShared(Object.entries(manifest),library);
  assert.deepEqual([...MODEL_STATE.registry.keys()],['occ|x_rail','occ|m5x12']);
  assert.equal(MODEL_STATE.nVar,1,'the anchor writes ST.nVar, not a stray lower-case twin');
  assert.equal(must<import('./build-resolve.js').VariantIndexRow[]>(MODEL_STATE.VARIANT_INDEX,'the variant index').length,1,'the anchor writes ST.VARIANT_INDEX');
  const initialKeys=[...MODEL_STATE.registry.keys()];
  const ownerEntry=MODEL_STATE.registry.get('occ|x_rail');

  const stand=memberSlot('stand',datasetRow({id:'stand'}));
  buildShared(Object.entries({_main:{parts:[{occId:'x_rail', comp:'frame_rail', name:'Frame rail'}]}}),library,stand);
  assert.deepEqual([...stand.registry.keys()],['occ|x_rail']);
  assert.deepEqual([...MODEL_STATE.registry.keys()],initialKeys,'the registries stay separate');
  assert.equal(MODEL_STATE.registry.get('occ|x_rail'),ownerEntry,'and replaced nothing in it');
  assert.notEqual(must(stand.registry.get('occ|x_rail'),'the stand x_rail entry').name,must(MODEL_STATE.registry.get('occ|x_rail'),'the owner x_rail entry').name);
  assert.equal(stand.OCCURRENCE_SLOTS instanceof Map,true,'each project indexes its own occurrence slots');
  assert.equal(stand.nVar,1);
  assert.equal(must(stand.VARIANT_INDEX,'the stand variant index').length,1);

  setSlots([playbackSlot(),stand]);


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
  const sheets=await loadMemberDataset(loader,'sheets',datasetRow({
    id:'sheets', project:'sheets', instanced:true,
    manifest:'p/manifest.json', base:'p/', lib:'p/shared.glb',
    appearances:'p/appearances.json', materialBindings:'p/material_bindings.json',
    faceGroups:'p/face_groups.json', smartObjects:'p/smart_objects.json'
  }));
  assert.deepEqual([...sheets.registry.keys()],['occ|panel_left']);
  assert.deepEqual(sheets.APPR,{panel_left:'Aluminum'});
  assert.deepEqual(sheets.MATERIAL_BINDINGS,{Aluminum:'aluminum'});
  assert.equal(sheets.MANIFEST,documents['p/manifest.json']);
  assert.deepEqual(MODEL_STATE.APPR,{},'the finish stays local');
  assert.deepEqual(MODEL_STATE.MATERIAL_BINDINGS,{});
  assert.equal(MODEL_STATE.MANIFEST,null);
  assert.deepEqual([...MODEL_STATE.registry.keys()],initialKeys);

  setSlots([playbackSlot(),stand,sheets]);
  assert.equal(slots().length,3);
  assert.deepEqual(slots().map(slot=>slot.id),['alpha','stand','sheets']);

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

  assert.deepEqual(compositionCategoryOrder([
    {...ownerMember, source:{schemaVersion:2,data:[],rules:{categories:{order:['Motion','Parts']}}}},
    {...standMember, source:{schemaVersion:2,data:[],rules:{categories:{order:['Parts','Extrusion']}}}}
  ]),['Motion','Parts','Extrusion']);
});
