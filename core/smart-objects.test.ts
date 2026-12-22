// Smart-object groundwork: durable schema validation, inherited state
// windows, shared runtime easing, and registry synthesis through a driver.
import { test } from 'node:test';
import fs from 'node:fs';
import assert from 'node:assert/strict';
import { at, must } from './checked.js';

// Deliberately partial: the flag readers touch only `search` and `pathname`.
globalThis.location=(({search:'',pathname:'/builder.html'} as unknown) as Location);

const THREE=await import('three');
const {setCursor}=await import('./state-cursor.js');
const {MATRIX_STATE,setMatrix}=await import('./state-matrix.js');
const {setSequence}=await import('./state-sequence.js');
const {MODEL_STATE,setModel}=await import('./state-model.js');
const {migrateSequenceToStageTimelines,smartStepStateTiming,timelineMovingTargets,timelineStepContextSmartTargets,timelineStepMovingTargets,validateStageTimelineSequence}=await import('./stage-timeline.js');
const {applySmartObjectDrivenRotations,applySmartObjectRuntimeRow,applySmartObjectsConfigureState,registerSmartObjectDriver,resolveSmartObjectWindow,syncSmartObjectRegistry}=await import('./smart-objects.js');

type TimelineSequence=import('./stage-timeline.js').TimelineSequence;
// A fixture's stage id and stage by position, and the one smart-object record its first stage carries.
const stageIdAt=(seq:TimelineSequence,index:number)=>at(must(seq.stageOrder,'stage order'),index);
const stageAt=(seq:TimelineSequence,index:number)=>must(must(seq.stageTimelines,'stage timelines')[stageIdAt(seq,index)],'stage '+index);
const recordOf=(seq:TimelineSequence)=>at(must(stageAt(seq,0).smartObjects,'smart objects'),0);

function fixture(){
  const seq=migrateSequenceToStageTimelines({
    subassembly:'Fixture', unit:'mm', groups:[], roleGroup:{},
    steps:[
      {id:'a',group:'Front',start:{visible:['pin'],pose:{pin:[0,0,20]}},finish:{visible:['pin'],pose:{pin:[0,0,0]}},anim:{duration:500}},
      {id:'b',group:'Front',start:{visible:['pin'],pose:{}},finish:{visible:['pin','belt|z_belt'],pose:{}},anim:{duration:500}},
      {id:'c',group:'Front',start:{visible:['pin','belt|z_belt'],pose:{}},finish:{visible:['pin','belt|z_belt'],pose:{}},anim:{duration:500}},
      {id:'d',group:'Rear',start:{visible:['pin','belt|z_belt'],pose:{}},finish:{visible:['pin','belt|z_belt'],pose:{}},anim:{duration:500}}
    ]
  });
  const frontStage=stageAt(seq,0);
  frontStage.smartObjects=[{
    id:'z_belt', kind:'belt', descriptor:'example/z-belt-v1', initialState:'staged',
    stepStates:{b:'threaded',c:'tensioned'}
  }];
  return seq;
}

// ── durable schema validation ──
test('durable schema validation',()=>{
const seq=fixture();
assert.deepEqual(validateStageTimelineSequence(seq),[],'a well-formed smartObjects record validates');

const unknownField=fixture();
// Deliberately malformed - the check below is that the validator rejects it, so
// the record is widened rather than given a field the type does not have.
((recordOf(unknownField) as unknown) as Record<string,unknown>).extra=1;
assert.ok(validateStageTimelineSequence(unknownField).some(e=>e.includes('unsupported fields extra')),'unknown record fields are rejected');

const reservedKind=fixture();
recordOf(reservedKind).kind='occ';
assert.ok(validateStageTimelineSequence(reservedKind).some(e=>e.includes('reserved target grammar occ|')),'reserved kinds cannot shadow existing target grammars');

const foreignStep=fixture();
recordOf(foreignStep).stepStates={d:'threaded'};
assert.ok(validateStageTimelineSequence(foreignStep).some(e=>e.includes('must identify a step in the same stage')),'stepStates cannot reference another stage');

const duplicateTarget=fixture();
stageAt(duplicateTarget,1).smartObjects=[{id:'z_belt',kind:'belt',descriptor:'example/z-belt-v1',initialState:'staged',stepStates:{}}];
assert.ok(validateStageTimelineSequence(duplicateTarget).some(e=>e.includes('must be unique across the sequence')),'targets are unique across the sequence');

const emptyState=fixture();
recordOf(emptyState).stepStates={b:''};
assert.ok(validateStageTimelineSequence(emptyState).some(e=>e.includes('non-empty state id')),'empty state ids are rejected');
});

// ── a stepStates entry reports the smart object as a moving target ──
test('a stepStates entry reports the smart object as a moving target',()=>{
const reporting=fixture();
const stepIdxOf=(key:string)=>reporting.steps.findIndex(s=>s.key===key);
assert.ok(!timelineMovingTargets(reporting,stepIdxOf('a')).includes('belt|z_belt'),'no entry, no reported motion');
assert.ok(timelineMovingTargets(reporting,stepIdxOf('b')).includes('belt|z_belt'),'an authored end state reports motion (Builder journey sees the step)');
assert.ok(timelineMovingTargets(reporting,stepIdxOf('c')).includes('belt|z_belt'),'each state step reports motion');
assert.ok(!timelineMovingTargets(reporting,stepIdxOf('d')).includes('belt|z_belt'),'foreign-stage steps report nothing');
assert.ok(timelineStepMovingTargets(reporting,stepIdxOf('b')).includes('belt|z_belt'),'the step-level report makes the object a mover (slots, units, callouts)');
assert.ok(!timelineStepMovingTargets(reporting,stepIdxOf('a')).includes('belt|z_belt'),'a step without an entry has no smart mover');
});

// ── an inspection's unchanged smart object: the Builder's subject, a frame review's context ──
test('an inspection that leaves a smart object in its state still plays it, and a frame review reads it as context',()=>{
const seq=fixture();
const stepIdxOf=(key:string)=>seq.steps.findIndex(s=>s.key===key);
const inspect=(key:string)=>{ const step=seq.steps[stepIdxOf(key)]; assert.ok(step); step.inspection=true; };
// c sets the state b left it in, timed or bare.
recordOf(seq).stepStates={b:'threaded',c:{state:'threaded',durationMs:300}};
assert.ok(timelineStepMovingTargets(seq,stepIdxOf('c')).includes('belt|z_belt'),'an ordinary step reports it');
assert.deepEqual(timelineStepContextSmartTargets(seq,stepIdxOf('c')),[],'and is no inspection');
inspect('c');
assert.ok(timelineStepMovingTargets(seq,stepIdxOf('c')).includes('belt|z_belt'),'the Builder still plays, admits and frames it as the step\'s subject');
assert.deepEqual(timelineStepContextSmartTargets(seq,stepIdxOf('c')),['belt|z_belt'],'a frame review reads it as context');
// From its initial state, unchanged: context too. Changed: no context, it moves.
recordOf(seq).stepStates={c:'staged'};
assert.deepEqual(timelineStepContextSmartTargets(seq,stepIdxOf('c')),['belt|z_belt']);
recordOf(seq).stepStates={c:'threaded'};
assert.deepEqual(timelineStepContextSmartTargets(seq,stepIdxOf('c')),[],'an inspection that changes the state moves it');
});

// ── a belt inspection keeps its unchanged belts as its subject ──
test('a belt inspection step keeps both unchanged belts as the step it plays',()=>{
const doc=JSON.parse(fs.readFileSync(new URL('./belt-inspection.fixture.json',import.meta.url),'utf8')) as {seq:TimelineSequence};
const seq=doc.seq;
assert.deepEqual(validateStageTimelineSequence(seq).filter(e=>e.includes('smartObjects')),[],'the inspection step is a valid smart record');
// Its only movers are the two belts it leaves in tension_final: without them the guide's first step involves
// nothing it moves and falls back to its first visible parts (the empty scene with "1x 3 parts").
assert.deepEqual(timelineStepMovingTargets(seq,0).filter(t=>t.startsWith('belt|')).sort(),['belt|belt_lower','belt|belt_upper']);
assert.deepEqual(timelineStepContextSmartTargets(seq,0).sort(),['belt|belt_lower','belt|belt_upper'],'and a frame review reads them as context');
});

// ── state windows: end authored per step, start inherited ──
test('state windows: end authored per step, start inherited',()=>{
const windows=fixture();
const owner={stageId:stageIdAt(windows,0),record:recordOf(windows)};
const front=stageIdAt(windows,0), rear=stageIdAt(windows,1);
assert.deepEqual(resolveSmartObjectWindow(windows,front,'a',owner),{start:'staged',end:'staged'},'a step before any entry holds the initial state');
assert.deepEqual(resolveSmartObjectWindow(windows,front,'b',owner),{start:'staged',end:'threaded'},'the first entry animates from the initial state');
assert.deepEqual(resolveSmartObjectWindow(windows,front,'c',owner),{start:'threaded',end:'tensioned'},'the next entry inherits its start from the previous end');
assert.deepEqual(resolveSmartObjectWindow(windows,rear,'d',owner),{start:'tensioned',end:'tensioned'},'later stages hold the final state');
assert.deepEqual(resolveSmartObjectWindow(windows,null,null,owner),{start:'staged',end:'staged'},'no timeline record resolves to the initial state');
});

// ── runtime row: same clock and easing as rigid playback ──
test('runtime row: same clock and easing as rigid playback',()=>{
const applied:[string,string,number][]=[];
const fakeInstance={meshes:[],apply:(a:string,b:string,p:number)=>applied.push([a,b,p])};
const row={instance:fakeInstance,startState:'staged',endState:'threaded',start:0,duration:1000};
applySmartObjectRuntimeRow(row,0);
applySmartObjectRuntimeRow(row,500);
applySmartObjectRuntimeRow(row,1000);
applySmartObjectRuntimeRow(row,2000);
assert.deepEqual(applied.map(call=>call[2]),[0,0.5,1,1],'progress clamps to [0,1] with smoothstep midpoint 0.5');
assert.deepEqual(at(applied,0).slice(0,2),['staged','threaded'],'the driver receives the authored window');
const eased:number[]=[];
applySmartObjectRuntimeRow({...row,instance:{meshes:[],apply:(_a:string,_b:string,p:number)=>eased.push(p)}},250);
assert.ok(Math.abs(at(eased,0)-0.15625)<1e-9,'quarter time eases to smoothstep(0.25)');
});

// ── the row owns its meshes' seat: an inter-step bridge that leaves a smart
// object hidden mid-slide must not park it there for the rest of the replay ──
test('the row owns its meshes seat',()=>{
  const seated=new THREE.Mesh(new THREE.BufferGeometry(),new THREE.MeshBasicMaterial());
  seated.userData.seat=new THREE.Vector3(1,2,3);
  seated.position.set(1,2+1526,3);   // one bridge slide width off its seat
  const unseated=new THREE.Mesh(new THREE.BufferGeometry(),new THREE.MeshBasicMaterial());
  unseated.position.set(4,5,6);
  applySmartObjectRuntimeRow({instance:{meshes:[seated,unseated],apply:()=>{}},startState:'staged',endState:'threaded',start:0,duration:1000},1000);
  assert.deepEqual(seated.position.toArray(),[1,2,3],'a displaced smart-object mesh returns to its seat');
  assert.deepEqual(unseated.position.toArray(),[4,5,6],'a mesh without a registered seat is left alone');
});

// ── whole-object entrance: a smart object flies in exactly like a rigid part.
// Flexible geometry is the driver's business inside the instance frame; moving
// the object as a whole is an ordinary rigid transform, so the two must agree
// frame for frame and both must land on the seat. ──
test('whole-object entrance: a smart object flies in exactly like a rigid part',async()=>{
  const {applyPlaybackRuntimeRow}=await import('./playback-runtime.js');
  const parent=new THREE.Group();
  parent.quaternion.setFromAxisAngle(new THREE.Vector3(0,1,0),Math.PI/2);
  parent.updateMatrixWorld(true);
  const right=new THREE.Vector3(1,0,0), distance=900, seat={x:1,y:2,z:3};
  const smartMesh=new THREE.Mesh(new THREE.BufferGeometry(),new THREE.MeshBasicMaterial());
  smartMesh.userData.seat=new THREE.Vector3(seat.x,seat.y,seat.z);
  parent.add(smartMesh);
  const rigidMesh=new THREE.Mesh(new THREE.BufferGeometry(),new THREE.MeshBasicMaterial());
  parent.add(rigidMesh);
  const smartRow={instance:{meshes:[smartMesh],apply:()=>{}},startState:'staged',endState:'threaded',start:0,duration:1000};
  const rigidRow: import('./playback-runtime.js').PlaybackRuntimeRow={mesh:rigidMesh,key:'pin',cv:0,seat,p0:[0,0,0],p1:[0,0,0],dx:0,dy:0,dz:0,dist:0,
    start:0,duration:1000,stagger:0,scheduled:false,rotates:false,screw:false,magazine:null};
  const round=(mesh:import('three').Mesh)=>mesh.position.toArray().map(n=>+n.toFixed(9));
  [0,250,500,750,1000].forEach(tt=>{
    applySmartObjectRuntimeRow(smartRow,tt,{entranceDistance:distance,entranceRight:right});
    applyPlaybackRuntimeRow(rigidRow,{tt,timelineState:null,entranceDistance:distance,entranceRight:right,unison:null});
    assert.deepEqual(round(smartMesh),round(rigidMesh),'the smart entrance matches the rigid entrance at '+tt+'ms');
  });
  assert.deepEqual(smartMesh.position.toArray(),[1,2,3],'the entrance decays to exactly the seat, so replay stays seated');
  applySmartObjectRuntimeRow(smartRow,0,{entranceDistance:distance,entranceRight:right});
  assert.deepEqual(round(smartMesh),[1,2,903],'the offset is screen-right expressed in the mesh parent frame, not world axes');
  applySmartObjectRuntimeRow(smartRow,0);
  assert.deepEqual(smartMesh.position.toArray(),[1,2,3],'no entrance frame keeps the plain seat assertion');
  const orphan=new THREE.Mesh(new THREE.BufferGeometry(),new THREE.MeshBasicMaterial());
  orphan.userData.seat=new THREE.Vector3(7,8,9);
  orphan.position.set(0,0,0);
  applySmartObjectRuntimeRow({...smartRow,instance:{meshes:[orphan],apply:()=>{}}},0,{entranceDistance:distance,entranceRight:right});
  assert.deepEqual(orphan.position.toArray(),[7,8,9],'a parentless smart mesh has no frame to offset in and stays seated');
});

// ── registry synthesis through a registered driver ──
test('registry synthesis through a registered driver',async()=>{
const syncSeq=fixture();
setSequence('SEQ', syncSeq);
setModel('registry', new Map());
const cellA=new THREE.Group(), cellB=new THREE.Group();
setModel('cells', [{group:cellA,root:cellA},{group:cellB,root:cellB}]);
const noDriver=syncSmartObjectRegistry(syncSeq);
assert.equal(noDriver.objects,0,'a record without a registered driver creates nothing');
assert.ok(noDriver.errors.some(e=>e.includes('no registered belt driver')),'the missing driver is reported');
assert.equal(MODEL_STATE.registry.size,0,'fail closed: no registry entry without a driver');

// a static occurrence the smart object replaces
const staticParent=new THREE.Group(), staticMesh=new THREE.Mesh(new THREE.BufferGeometry(),new THREE.MeshBasicMaterial());
staticParent.add(staticMesh);
MODEL_STATE.registry.set('occ|occ_static_belt',{meshes:[staticMesh]});

let disposed=0;
const driverApplied:[string,string,number][]=[];
registerSmartObjectDriver('belt',{
  create({record,stageId,parent}){
    assert.equal(record.id,'z_belt');
    assert.equal(stageId,must(syncSeq.stageOrder,'stage order')[0]);
    const mesh=new THREE.Mesh(new THREE.BufferGeometry(),new THREE.MeshBasicMaterial());
    parent.add(mesh);
    return {meshes:[mesh],replacesOccurrenceIds:['occ_static_belt'],apply(a,b,t){driverApplied.push([a,b,t]);},dispose(){disposed++;}};
  }
});
const synced=syncSmartObjectRegistry(syncSeq);
assert.deepEqual([synced.objects,synced.instances,synced.errors.length],[1,2,0],'one object, one instance per cell');
const entry=MODEL_STATE.registry.get('belt|z_belt');
assert.ok(entry?.smartObject,'the registry entry carries the smart-object payload');
assert.deepEqual([...must(entry.members,'belt entry members')].sort(),[0,1],'cell membership follows created instances');
assert.equal(entry.meshes.length,2,'each instance mesh is registered');
assert.ok(entry.meshes.every(mesh=>mesh.visible===false&&mesh.userData.partKey==='belt|z_belt'&&mesh.userData.cellVi!=null),'meshes start hidden with registry identity');
assert.equal(staticMesh.parent,null,'the replaced static occurrence is detached from the scene');
assert.equal(must(MODEL_STATE.registry.get('belt|z_belt'),'belt registry entry').narrationSourceKeys,undefined,'build membership is not borrowed from the replaced occurrences');
// Membership is the decision tree's: a row names the descriptor, and one no row names is in every build.
{
  const {drawnTargets,refreshSmartObjectExclusions}=await import('./smart-object-membership.js');
  const {matrixExclusion}=await import('./matrix-selection.js');
  const priorMat=MATRIX_STATE.MAT;
  const out=(config:Record<string,string>)=>drawnTargets(matrixExclusion(config).excludedSmartObjects,syncSeq);
  setMatrix('MAT', {version:1,axes:[{id:'type',values:[{code:'FL'},{code:'FI'}]},{id:'zmat',values:[{code:'P'},{code:'H'}]}],rows:[],sections:[]});
  assert.deepEqual(out({type:'FI',zmat:'P'}),[],'an object no row names is in every build');
  must(MATRIX_STATE.MAT,'matrix').rows=[{id:'belts',smartObjects:['example/z-belt-v1'],cells:{type:{FL:'need'},zmat:{P:'out'}}}];
  assert.deepEqual(out({type:'FL',zmat:'H'}),[],'a configuration its row selects keeps the object');
  assert.deepEqual(out({type:'FI',zmat:'H'}),['belt|z_belt'],'a missing need drops it');
  assert.deepEqual(out({type:'FL',zmat:'P'}),['belt|z_belt'],'an out mark drops it');
  const spec={config:{type:'FI',zmat:'P'},exclude:new Set(['occ|x'])};
  refreshSmartObjectExclusions(spec,syncSeq);
  assert.deepEqual([...spec.exclude].sort(),['belt|z_belt','occ|x'],'a spec made before the sequence loaded learns the answer for the object');
  spec.config={type:'FL',zmat:'H'}; refreshSmartObjectExclusions(spec,syncSeq);
  assert.deepEqual([...spec.exclude],['occ|x'],'and unlearns it for a configuration that selects the object, touching nothing else');
  setMatrix('MAT', priorMat);
}
syncSmartObjectRegistry(syncSeq);
assert.equal(disposed,2,'re-sync disposes prior instances');
assert.equal(MODEL_STATE.registry.size,2,'re-sync replaces rather than accumulates');
assert.equal(staticMesh.parent,null,'the static stays detached while the smart object is live');

// configure state renders the final authored state and shows the meshes
setCursor('previewVariant', null);
driverApplied.length=0;
applySmartObjectsConfigureState(syncSeq);
assert.deepEqual(driverApplied[0],['tensioned','tensioned',1],'configure shows the final authored state');
assert.ok(must(MODEL_STATE.registry.get('belt|z_belt'),'belt registry entry').meshes.every(mesh=>mesh.visible),'configure shows the smart object meshes');

// Configure exclusion follows the replaced statics:
// every replaced static excluded -> the smart object hides; otherwise it shows
applySmartObjectsConfigureState(syncSeq,key=>key==='occ|occ_static_belt');
assert.ok(must(MODEL_STATE.registry.get('belt|z_belt'),'belt registry entry').meshes.every(mesh=>mesh.visible===false),'configure hides a smart object whose replaced statics are all excluded');
applySmartObjectsConfigureState(syncSeq,key=>key==='occ|something_else');
assert.ok(must(MODEL_STATE.registry.get('belt|z_belt'),'belt registry entry').meshes.every(mesh=>mesh.visible),'a smart object with an unexcluded replaced static stays visible');
// ... and its own group membership hides it by the same law as any part's
applySmartObjectsConfigureState(syncSeq,key=>key==='belt|z_belt');
assert.ok(must(MODEL_STATE.registry.get('belt|z_belt'),'belt registry entry').meshes.every(mesh=>mesh.visible===false),'configure hides a smart object whose own key is excluded');

// fail-closed restore: without a driver the statics return to the scene
const emptySeq=fixture();
stageAt(emptySeq,0).smartObjects=[{id:'z_belt',kind:'ghost',descriptor:'example/z-belt-v1',initialState:'staged',stepStates:{}}];
syncSmartObjectRegistry(emptySeq);
assert.equal(staticMesh.parent,staticParent,'a failed-closed sync restores the replaced static occurrence');
});

// ── timed smart state: the same end state inside its own window (a sub-step) ──
test('timed smart state: the same end state inside its own window',()=>{
  const timed=fixture();
  const record=recordOf(timed);
  record.stepStates={b:{state:'threaded',startMs:0,durationMs:500},c:'tensioned'};
  assert.deepEqual(validateStageTimelineSequence(timed),[],'the timed smart state form validates');
  const owner={stageId:stageIdAt(timed,0),record};
  assert.deepEqual(resolveSmartObjectWindow(timed,stageIdAt(timed,0),'b',owner),{start:'staged',end:'threaded'},'a timed entry resolves to its state id');
  assert.deepEqual(resolveSmartObjectWindow(timed,stageIdAt(timed,0),'c',owner),{start:'threaded',end:'tensioned'},'later steps inherit the timed entry as a plain state');
  assert.deepEqual(smartStepStateTiming(record.stepStates.b),{startMs:0,durationMs:500},'a timed entry reports its window');
  assert.equal(smartStepStateTiming(record.stepStates.c),null,'a bare state entry reports no window');
  assert.equal(smartStepStateTiming(record.stepStates.a),null,'a step without an entry reports no window');
  const badField=fixture(); recordOf(badField).stepStates={b:(({state:'threaded',delayMs:5} as unknown) as import('./stage-timeline.js').SmartStepState)};   // deliberately malformed: the check below is that the validator rejects the unknown field
  assert.ok(validateStageTimelineSequence(badField).some(e=>e.includes('unknown fields')),'a timed entry rejects unknown fields');
  const badDuration=fixture(); recordOf(badDuration).stepStates={b:{state:'threaded',durationMs:0}};
  assert.ok(validateStageTimelineSequence(badDuration).some(e=>e.includes('durationMs must be a positive number')),'a zero window is rejected');
  const noState=fixture(); recordOf(noState).stepStates={b:(({startMs:0,durationMs:500} as unknown) as import('./stage-timeline.js').SmartStepState)};   // deliberately malformed: the check below is that the validator demands a state id
  assert.ok(validateStageTimelineSequence(noState).some(e=>e.includes('.state must be a non-empty state id')),'a timed entry needs its state id');
});

test('a native narration view neither replaces physical CAD nor drives its mechanism',()=>{
 const seq=fixture(),stageId=must(seq.stageOrder?.[0],'stage'),stage=must(seq.stageTimelines?.[stageId],'timeline');
 stage.smartObjects=[{id:'context',kind:'view-test',descriptor:'same-native-source',initialState:'loose',stepStates:{},role:'narration'}];
 const parent=new THREE.Group(),physical=new THREE.Mesh(new THREE.BoxGeometry(1,1,1),new THREE.MeshBasicMaterial());
 physical.userData={partKey:'occ|physical',cellVi:0};parent.add(physical);
 setModel('registry',new Map([['occ|physical',{meshes:[physical]}]]));setModel('cells',[{group:parent,root:parent}]);
 registerSmartObjectDriver('view-test',{create(){return {meshes:[new THREE.Mesh(new THREE.BoxGeometry(1,1,1),new THREE.MeshBasicMaterial())],replacesOccurrenceIds:['physical'],apply(){},drivenRotations:()=>[{key:'occ|physical',vi:0,axis:new THREE.Vector3(0,0,1),angle:1}]};}});
 assert.deepEqual(syncSmartObjectRegistry(seq).errors,[]);
 const entry=must(MODEL_STATE.registry.get('view-test|context'),'view');assert.equal(entry.narrationOnly,true);assert.equal(physical.parent,parent);
 const instance=must(entry.smartObject?.instances.get(0),'instance');
 applySmartObjectDrivenRotations(instance);assert.ok(physical.quaternion.equals(new THREE.Quaternion()),'borrowed context has no physical side effect');
 syncSmartObjectRegistry(null);
});
