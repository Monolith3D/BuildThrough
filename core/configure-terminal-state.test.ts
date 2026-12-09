// Configure poses smart objects at their TERMINAL state - the most-assembled
// state the configuration reaches - not at whatever state the last authored step
// happens to park them in.
//
// The XY belts made the difference visible: the closing "Adjust the belt tension"
// chain tensions fully (tension_final) and then backs the tensioner off again
// (tension_17_5, the pre-tension pose whose coil reserve is still unconsumed), so
// reading the last authored entry showed Configure a coiled belt next to a
// tensioner body Configure had already returned to its static seat. The belt
// belongs in its last fully tensioned position, not in that intermediate, still
// coiled state.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { at, must } from './checked.js';
import type { SmartObjectRecord, TimelineSequence } from './stage-timeline.js';

// Deliberately partial: the flag readers touch only `search` and `pathname`.
globalThis.location=(({search:'',pathname:'/builder.html'} as unknown) as Location);

const THREE=await import('three');
const {setCursor}=await import('./state-cursor.js');
const {SEQUENCE_STATE,setSequence,nextSeqRev}=await import('./state-sequence.js');
const {MODEL_STATE,setModel}=await import('./state-model.js');
const {migrateSequenceToStageTimelines,smartStepStateId}=await import('./stage-timeline.js');
const {applySmartObjectsConfigureState,registerSmartObjectDriver,resolveSmartObjectWindow,smartObjectConfigureState,syncSmartObjectRegistry}=await import('./smart-objects.js');
const {configureSceneFromSequence}=await import('./configure-document.js');
const {currentAssemblySource}=await import('./assembly-source.js');
const {groupsOf}=await import('./instance.js');
const {groupById}=await import('./util.js');

// The fixture's one stage and its one smart-object record, which the fixture always writes.
const firstStageId=(seq:TimelineSequence)=>at(must(seq.stageOrder,'the stage order'),0);
const firstStage=(seq:TimelineSequence)=>must(must(seq.stageTimelines,'the stage timelines')[firstStageId(seq)],'the first stage');
const firstRecord=(seq:TimelineSequence)=>at(must(firstStage(seq).smartObjects,'the smart objects'),0);
function lastAuthoredState(seq:TimelineSequence,stageId:string,record:SmartObjectRecord){
  const segments=seq.stageTimelines?.[stageId]?.segments||[];
  for(let index=segments.length-1;index>=0;index--){
    const state=smartStepStateId(record.stepStates?.[at(segments,index).stepKey]);
    if(state) return state;
  }
  return record.initialState;
}

// A stage that threads, tensions, and then deliberately backs off again - the
// shape of the real belt stage's closing chain.
function fixture(){
  const seq=migrateSequenceToStageTimelines({
    subassembly:'Fixture', unit:'mm', groups:[], roleGroup:{},
    steps:[
      {id:'a',group:'Front',start:{visible:['pin'],pose:{pin:[0,0,20]}},finish:{visible:['pin'],pose:{pin:[0,0,0]}},anim:{duration:500}},
      {id:'b',group:'Front',start:{visible:['pin'],pose:{}},finish:{visible:['pin','belt|z_belt'],pose:{}},anim:{duration:500}},
      {id:'c',group:'Front',start:{visible:['pin','belt|z_belt'],pose:{}},finish:{visible:['pin','belt|z_belt'],pose:{}},anim:{duration:500}},
      {id:'e',group:'Front',start:{visible:['pin','belt|z_belt'],pose:{}},finish:{visible:['pin','belt|z_belt'],pose:{}},anim:{duration:500}}
    ]
  });
  firstStage(seq).smartObjects=[{
    id:'z_belt', kind:'belt', descriptor:'gantry/z-belt-v1', initialState:'staged',
    stepStates:{b:'threaded',c:'tensioned',e:'threaded'}
  }];
  return seq;
}

function scene(stateOrder:string[]|null){
  const seq=fixture();
  setSequence('SEQ', seq);
  setSequence('seqRev', (SEQUENCE_STATE.seqRev||0)+1);
  setModel('registry', new Map());
  setCursor('previewVariant', null);
  setModel('BUILD', null); setModel('VIEW_BUILD', null);
  const staticParent=new THREE.Group(), staticMesh=new THREE.Mesh(new THREE.BufferGeometry(),new THREE.MeshBasicMaterial());
  staticParent.add(staticMesh);
  MODEL_STATE.registry.set('occ|occ_static_belt',{meshes:[staticMesh]});
  const cellA=new THREE.Group(), cellB=new THREE.Group();
  setModel('cells', [{group:cellA,root:cellA},{group:cellB,root:cellB}]);
  const applied:[string,string,number][]=[];
  registerSmartObjectDriver('belt',{
    create({parent}){
      const mesh=new THREE.Mesh(new THREE.BufferGeometry(),new THREE.MeshBasicMaterial());
      parent.add(mesh);
      const instance: import('./smart-objects.js').SmartObjectInstance={meshes:[mesh],replacesOccurrenceIds:['occ_static_belt'],apply(a,b,t){applied.push([a,b,t]);}};
      if(stateOrder) instance.stateOrder=()=>stateOrder;
      return instance;
    }
  });
  const synced=syncSmartObjectRegistry(seq);
  assert.equal(synced.errors.length,0,'the fixture driver synchronises cleanly');
  applied.length=0;
  return {seq,applied};
}

// ── a driver that publishes its assembly rail ──
test('a driver that publishes its assembly rail',()=>{
  const {seq,applied}=scene(['staged','threaded','tensioned']);
  const stageId=firstStageId(seq), record=firstRecord(seq);
  assert.equal(lastAuthoredState(seq,stageId,record),'threaded','the LAST authored state is the backed-off one');
  applySmartObjectsConfigureState(seq);
  assert.ok(applied.length,'configure poses every instance');
  applied.forEach(row=>assert.deepEqual(row,['tensioned','tensioned',1],'configure poses the most-assembled state the configuration reaches'));

  // playback is untouched: the closing step still walks back down the rail
  const owner={stageId,record};
  assert.deepEqual(resolveSmartObjectWindow(seq,stageId,'c',owner),{start:'threaded',end:'tensioned'},'the tensioning step still plays up to the terminal state');
  assert.deepEqual(resolveSmartObjectWindow(seq,stageId,'e',owner),{start:'tensioned',end:'threaded'},'the closing step still plays back down - Configure does not change step playback');
});

// ── a driver with no rail keeps the previous behaviour ──
test('a driver with no rail keeps the previous behaviour',()=>{
  const {seq,applied}=scene(null);
  applySmartObjectsConfigureState(seq);
  assert.ok(applied.length,'configure poses every instance');
  applied.forEach(row=>assert.deepEqual(row,['threaded','threaded',1],'without a published rail the last authored state still stands'));
});

// ── the rail only ever promotes a state the document authored ──
// (a fresh document per case: the resolver memoises per record, which is sound
// because every instance of a record comes from the same driver)
test('the rail only ever promotes a state the document authored',()=>{
  const stageOf=(seq:TimelineSequence):[string,SmartObjectRecord]=>[firstStageId(seq),firstRecord(seq)];
  const [s1,r1]=stageOf(scene(null).seq);
  assert.equal(smartObjectConfigureState(SEQUENCE_STATE.SEQ,s1,r1,{meshes:[],apply(){},stateOrder:()=>['staged','threaded','tensioned']},null),'tensioned','the ranked terminal state wins');
  const [s2,r2]=stageOf(scene(null).seq);
  assert.equal(smartObjectConfigureState(SEQUENCE_STATE.SEQ,s2,r2,{meshes:[],apply(){},stateOrder:()=>['nothing','related']},null),'threaded','a rail that names none of the authored states leaves the doc order in charge');
  const [s3,r3]=stageOf(scene(null).seq);
  assert.equal(smartObjectConfigureState(SEQUENCE_STATE.SEQ,s3,r3,null,null),'threaded','no instance, no rank: the doc order stands');
  // an object the configuration drops entirely resolves through the doc rather
  // than through a state it never reaches
  const [s4,r4]=stageOf(scene(null).seq);
  // A whole BuildSpec: `exclude` is the drop this case turns on. The object's
  // own key is excluded, the way the decision tree drops a smart object whose
  // descriptor cells the configuration does not select.
  setModel('BUILD', {config:{},variants:new Set<number>(),vars:new Set<number>(),vkeys:[],rows:[],exclude:new Set(['belt|z_belt'])});
  setSequence('seqRev', (SEQUENCE_STATE.seqRev||0)+1);
  assert.equal(smartObjectConfigureState(SEQUENCE_STATE.SEQ,s4,r4,{meshes:[],apply(){},stateOrder:()=>['staged','threaded','tensioned']},0),'threaded','a configuration that reaches no state falls back to the authored final');
  setModel('BUILD', null);
});

// The actual registry and driver lifecycle also accepts a Configure document.
// No dummy timeline or steps array is installed while the guide is absent.
test('the registry and driver lifecycle also accepts a Configure document',()=>{
  const {seq,applied}=scene(['staged','threaded','tensioned']);
  seq.groups.push({id:'belt-atom',name:'Belt',members:['belt|z_belt']});
  const doc=configureSceneFromSequence(seq,{dataset:'fixture',revision:1,sourceHashes:{sequence:'1'.repeat(64),matrix:'2'.repeat(64),manifest:'3'.repeat(64)}});
  setSequence('SEQ', null);setSequence('CONFIGURE_SCENE', doc);nextSeqRev();
  const synced=syncSmartObjectRegistry();
  assert.equal(synced.instances,2);
  assert.deepEqual(synced.errors,[]);
  assert.equal(currentAssemblySource(),doc);
  assert.deepEqual(groupsOf('belt|z_belt'),['belt-atom']);
  assert.equal(must(groupById('belt-atom'),'the belt-atom group').name,'Belt');
  applied.length=0;
  applySmartObjectsConfigureState();
  assert.equal(applied.length,2);
  applied.forEach(row=>assert.deepEqual(row,['tensioned','tensioned',1]));
  assert.equal(SEQUENCE_STATE.SEQ,null,'posing the assembled scene does not create or fetch a guide');
  setSequence('SEQ', seq);nextSeqRev();
  assert.equal(currentAssemblySource(),seq,'the loaded full guide resumes source ownership');
  assert.deepEqual(resolveSmartObjectWindow(seq,firstStageId(seq),'e',{stageId:firstStageId(seq),record:firstRecord(seq)}),{start:'tensioned',end:'threaded'});

  syncSmartObjectRegistry();
  setSequence('CONFIGURE_SCENE', null);
});
