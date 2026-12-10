// The Builder loads a durable decision tree: it never seeds a missing one or reconciles a stale one.

import { test } from 'node:test';
import assert from 'node:assert/strict';

globalThis.location=({search:'',pathname:'/builder.html'}) as unknown as Location;
globalThis.localStorage=({getItem(){return null;},setItem(){},removeItem(){}}) as unknown as Storage;

const { setConfiguration }=await import('./state-configuration.js');
const { MATRIX_STATE, setMatrix }=await import('./state-matrix.js');
const { MODEL_STATE, setModel }=await import('./state-model.js');
const { PROJECT_STATE, setProject }=await import('./state-project.js');
const { SEQUENCE_STATE, setSequence }=await import('./state-sequence.js');
const { setBuilderDocs }=await import('./state-builder-docs.js');
const { datasetRow }=await import('./state-doubles.support.ts');
const { buildSpecFromMatrix, loadMatrix }=await import('./build-resolve.js');
const { seedMatrixFromManifest }=await import('./matrix-seed.js');
const { must }=await import('./checked.js');

const manifest={
  'sample:1':{parts:[
    {occId:'occ_body',rel:['_I_Core:1','Main_module:1','body:1']}
  ]}
};

function eq(actual:unknown, expected:unknown, msg:string){
  assert.equal(JSON.stringify(actual), JSON.stringify(expected), msg);
}

// A whole decision matrix. `drive` offers both codes because the option row answers with '2':
// validateMatrixDocument refuses an option row naming a code its own field does not offer.
function matrix(): import('./matrix-seed.js').SeedMatrixDocument{
  return {
    version:7,
    axes:[
      {id:'drive', label:'Drive', values:[{code:'A', label:'A', default:true}, {code:'2', label:'2WD'}]}
    ],
    sections:[{id:'main', label:'Main'}],
    rows:[
      {id:'opt_drive_2', kind:'option', optAxis:'drive', optCode:'2', cells:{drive:{A:'out'}}},
      {id:'sub_a', name:'Sub A', cells:{}}
    ]
  };
}

function reset(){
  setProject('DS', datasetRow({seq:'sample',matrix:'variants/projects/sample/decision_matrix.json'}));
  setModel('MANIFEST', manifest);
  setMatrix('MAT', null);
  setModel('VARIANT_INDEX', []);
  setConfiguration('treeCfg', {});
}

test('Builder refuses to synthesize a missing decision tree', async () => {
  reset();
  globalThis.fetch=(async()=>({ok:false,status:404,json:async()=>({})})) as unknown as typeof globalThis.fetch;
  let missing='';
  try{ await loadMatrix(); }catch(error){ missing=String((error as Error|null)?.message||error); }
  if(!missing.includes('Decision tree is missing')) throw new Error('Builder synthesized a missing matrix: '+missing);
});

test('Builder refuses a stale decision tree', async () => {
  reset();
  globalThis.fetch=(async (url:string)=>{
    if(String(url).includes('decision_matrix.json')) return {ok:true,status:200,json:async()=>({version:1,axes:[],sections:[],rows:[]})};
    return {ok:true,status:200,json:async()=>({ok:true,doc:null})};
  }) as unknown as typeof globalThis.fetch;
  let stale='';
  try{ await loadMatrix(); }catch(error){ stale=String((error as Error|null)?.message||error); }
  if(!stale.includes('out of date with the imported assembly')) throw new Error('Builder reconciled a stale matrix in memory: '+stale);
});

test('concurrent loads share one decision tree download', async () => {
  // Two Builder surfaces race the `!ST.MAT` guard on a cold session; the tree is
  // one download, not two.
  reset();
  setModel('MANIFEST', {});
  let matrixFetches=0;
  globalThis.fetch=(async (url:string)=>{
    if(String(url).includes('decision_matrix.json')){
      matrixFetches++;
      await new Promise(done=>setTimeout(done,0));
      return {ok:true,status:200,json:async()=>matrix()};
    }
    return {ok:true,status:200,json:async()=>({ok:true,doc:null})};
  }) as unknown as typeof globalThis.fetch;
  const [routeLoad,tileLoad]=await Promise.all([loadMatrix(),loadMatrix()]);
  if(matrixFetches!==1) throw new Error('concurrent loadMatrix calls fetched the decision tree '+matrixFetches+' times');
  if(routeLoad!==tileLoad) throw new Error('concurrent loadMatrix calls resolved to different documents');
  await loadMatrix();
  if((matrixFetches as number)!==2) throw new Error('a later loadMatrix reused a settled in-flight request');
});

test('a build spec over an imported tree selects exact occurrence rows', () => {
  const imported={
    'project:1':{parts:[
      {occId:'heater_body', rel:['_I_100W_Heaters:1','100W_heater:1','body:1']},
      {occId:'heater_hardware', rel:['_I_100W_Heaters:1','100W_mount_hardware:1','bolt:1']}
    ]}
  };
  // The tree the page holds, read at call time.
  const loadedMatrix=()=>must(MATRIX_STATE.MAT,'loaded decision tree');
  try{
    setMatrix('MAT', seedMatrixFromManifest(imported));
    const heaterRow=must(loadedMatrix().rows.find(row=>row.name==='100W heater'),'100W heater row');
    const hardwareRow=must(loadedMatrix().rows.find(row=>row.name==='100W mount hardware'),'100W mount hardware row');
    heaterRow.cells={fit:{heater:'need'}};
    hardwareRow.cells={fit:{heater:'out'}};
    heaterRow.source='project:1';
    hardwareRow.source='project:1';
    setModel('variants', [{vi:0,vkey:'project:1',label:'project:1'}]);
    setModel('registry', new Map([
      ['occ|heater_body',{meshes:[],members:new Set([0])}],
      ['occ|heater_hardware',{meshes:[],members:new Set([0])}],
    ]));
    loadedMatrix().axes=[{id:'fit', values:[{code:'heater', default:true},{code:'hardware'}]}];
    const spec=must(buildSpecFromMatrix({fit:'heater'}),'build spec');
    eq([...must(spec.keep,'keep census')], ['occ|heater_body'], 'exact occurrence rows do not expand back to every part in their shared imported variant');
    eq(spec.config, {fit:'heater'}, 'matrix build spec preserves native option identity for step applicability');

    loadedMatrix().axes=[
      {id:'shape', values:[{code:'round', default:true},{code:'square'}]},
      {id:'joint', values:[{code:'fixed', default:true},{code:'hinged'}]}
    ];
    loadedMatrix().rows=[
      {id:'opt_shape_square', kind:'option', optAxis:'shape', optCode:'square', cells:{joint:{fixed:'out',hinged:'out'}}},
      {id:'fixed_package', name:'Fixed package', occurrences:['heater_body'], cells:{joint:{fixed:'need',hinged:'out'}}},
      {id:'hinged_package', name:'Hinged package', occurrences:['heater_hardware'], cells:{joint:{fixed:'out',hinged:'need'}}}
    ];
    const inactiveSpec=must(buildSpecFromMatrix({shape:'square',joint:'hinged'}),'build spec');
    eq(inactiveSpec.config, {shape:'square',joint:'fixed'}, 'inactive option fields canonicalize to their declared default before row selection');
    eq(inactiveSpec.rows, ['fixed_package'], 'canonical inactive defaults select exactly one established matrix row');
    eq([...must(inactiveSpec.keep,'keep census')], ['occ|heater_body'], 'inactive fields retain deterministic occurrence resolution');
  } finally {
    setMatrix('MAT', null);
    setModel('registry', new Map());
    setModel('variants', []);
  }
});

test('a manifest fetched for a project the page no longer holds is not installed', async () => {
  const originalFetch=globalThis.fetch;
  const first=datasetRow({matrix:'variants/projects/matrix-test/decision_matrix.json',manifest:'variants/projects/matrix-test/manifest.json',seq:'matrix-test'});
  const second=datasetRow({id:'other',matrix:'variants/projects/other/decision_matrix.json',manifest:'variants/projects/other/manifest.json',seq:'other'});
  // Deliberately partial: the loader reads only `ok`, `status` and `json()`. The manifest answer
  // arrives after another project was loaded in place.
  globalThis.fetch=(((async (url:string)=>{
    if(String(url).endsWith('decision_matrix.json')) return {ok:true, status:200, json:async()=>matrix()};
    setProject('DS', second);
    return {ok:true, status:200, json:async()=>({'project:1':{parts:[{occId:'a', rel:['A:1','a:1']}]}})};
  }) as unknown) as typeof globalThis.fetch);
  try{
    setProject('DS', first);
    setModel('MANIFEST', null);
    setMatrix('MAT', null);
    await assert.rejects(loadMatrix(), /Manifest load superseded/);
    eq(MODEL_STATE.MANIFEST, null, 'the stale manifest is not installed over the loaded project');
    eq(MATRIX_STATE.MAT, null, 'no tree is installed with it');
  } finally {
    globalThis.fetch=originalFetch;
    Reflect.set(PROJECT_STATE,'DS',null);
    setModel('MANIFEST', null);
    setMatrix('MAT', null);
  }
});

test('a decision tree fetched for a project the page no longer holds installs nothing', async () => {
  const originalFetch=globalThis.fetch;
  const first=datasetRow({matrix:'variants/projects/matrix-test/decision_matrix.json',manifest:'variants/projects/matrix-test/manifest.json',seq:'matrix-test'});
  const second=datasetRow({id:'other',matrix:'variants/projects/other/decision_matrix.json',manifest:'variants/projects/other/manifest.json',seq:'other'});
  // Deliberately partial: the loader reads only `ok`, `status` and `json()`. The tree arrives after
  // another project was loaded in place.
  globalThis.fetch=(((async ()=>{
    setProject('DS', second);
    return {ok:true, status:200, json:async()=>matrix()};
  }) as unknown) as typeof globalThis.fetch);
  try{
    setProject('DS', first);
    setModel('MANIFEST', {'project:1':{parts:[]}});
    setMatrix('MAT', null);
    setSequence('SEQ', null);
    setSequence('seqRev', 3);
    await assert.rejects(loadMatrix(), /Decision tree load superseded/);
    eq(MATRIX_STATE.MAT, null, 'the stale tree is not installed over the loaded project');
    eq(SEQUENCE_STATE.seqRev, 3, 'no carried sequence refresh runs for it');
  } finally {
    globalThis.fetch=originalFetch;
    Reflect.set(PROJECT_STATE,'DS',null);
    setModel('MANIFEST', null);
    setMatrix('MAT', null);
    setBuilderDocs('FORM', null);
  }
});

// The Printer choice carries the build's sizes into the other printer's tree (builder/project-picker.ts): the tree
// takes each size it declares, within its own range, opens what it alone has at its default, and drops the rest.
test('a build opened by the Printer choice takes the carried sizes its tree declares, clamped, once', async () => {
  const { installProjectSelectorHooks }=await import('./project-selector.js');
  const { CONFIGURATION_STATE }=await import('./state-configuration.js');
  const sized=(id:string, max=600)=>({id,label:id,unit:'mm',min:150,max,step:50,default:250});
  const carried:Array<Record<string,number>|null>=[{build_x:300,build_y:400,build_z:350,top_hat_extra:50},{build_x:333,build_y:287,build_z:418},null];
  installProjectSelectorHooks({projectsAddress:()=>'',leaveForProjects(){},crumbs:(_project,label)=>[{label}],takeIncludes:()=>null,
    takeSize:project=>project==='sample'?carried.shift()??null:null,buildChoice:()=>null,buildParts:()=>null});
  const originalFetch=globalThis.fetch;
  globalThis.fetch=(async (url:string)=>{
    if(String(url).includes('decision_matrix.json')) return {ok:true,status:200,json:async()=>({...matrix(),dimensions:[sized('build_x'),sized('build_y'),sized('build_z',400)]})};
    return {ok:true,status:200,json:async()=>({ok:true,doc:null})};
  }) as unknown as typeof globalThis.fetch;
  try{
    const load=async()=>{ reset(); setModel('MANIFEST', {}); setProject('projKey','sample'); setConfiguration('cfgSize', null); await loadMatrix(); return CONFIGURATION_STATE.cfgSize; };
    eq(await load(), {build_x:300,build_y:400,build_z:350}, 'the sizes it declares, and the top hat it does not is dropped');
    eq(await load(), {build_x:333,build_y:287,build_z:400}, 'an off-grid size stays as typed, and its own range has the last word');
    eq(await load(), null, 'without a carried size the build opens at its defaults');
  } finally {
    globalThis.fetch=originalFetch;
    installProjectSelectorHooks(null);
    Reflect.set(PROJECT_STATE,'projKey','');
    setConfiguration('cfgSize', null);
    setMatrix('MAT', null);
  }
});
