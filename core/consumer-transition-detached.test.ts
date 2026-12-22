// A CAD mesh a smart object detached from the scene graph (its occurrence is
// replaced by the procedural object) must not enter the Builder's step-to-step
// camera transition: it has no parent, so the transition math has nothing to
// orient against. Reported Endstops crash
// ("Cannot read properties of null (reading 'getWorldQuaternion')").
import { test } from 'node:test';
import assert from 'node:assert/strict';

// Deliberately partial: the flag readers touch only `search` and `pathname`.
globalThis.location=(({search:'',pathname:'/builder.html'} as unknown) as Location);
const THREE=await import('three');
const {ST}=await import('./state.js');
const {setPlayer}=await import('./state-player.js');
const {setCursor}=await import('./state-cursor.js');
const {setSurfaces}=await import('./state-surfaces.js');
const {setAuthored}=await import('./state-authored.js');
const {setMatrix}=await import('./state-matrix.js');
const {setSequence}=await import('./state-sequence.js');
const {setModel}=await import('./state-model.js');
const {hydrateTimelineRuntime,migrateSequenceToStageTimelines}=await import('./stage-timeline.js');
const {applyConsumerState}=await import('./consumer-player.js');
const {captureTransitionParams,renderTransition}=await import('./consumer-fit.js');
const {memberSlot,playbackSlot,setSlots}=await import('./member-slots.js');
const {partnerMesh}=await import('./members.js');
const {setProject}=await import('./state-project.js');
const {MODEL_STATE}=await import('./state-model.js');
const {datasetRow}=await import('./state-doubles.support.ts');
const {must}=await import('./checked.js');

test('a detached smart-object mesh never enters the step transition',()=>{
  const stageRoot=new THREE.Group(), parent=new THREE.Group(), material=new THREE.MeshStandardMaterial(), geometry=new THREE.BoxGeometry(2,2,2);
  stageRoot.add(parent);
  const wheel=new THREE.Mesh(geometry,material); wheel.userData={partKey:'wheel',cellVi:0,seat:new THREE.Vector3()}; parent.add(wheel);
  // The replaced CAD belt: still a registry mesh, still flagged visible, but detached like smart-objects.ts does it.
  const belt=new THREE.Mesh(geometry,material); belt.userData={partKey:'belt',cellVi:0,seat:new THREE.Vector3()}; parent.add(belt); parent.remove(belt); belt.visible=true;
  setModel('registry', new Map([
    ['wheel',{meshes:[wheel],name:'Idler wheel',members:new Set([0]),vi:0}],
    ['belt',{meshes:[belt],name:'CAD belt',members:new Set([0]),vi:0}]
  ]));
  setModel('BUILD', null); setModel('VIEW_BUILD', null); setSequence('seqRev', 1); setModel('variants', [{vi:0,vkey:'v',label:'V'}]); setCursor('previewVariant', 0); setMatrix('MAT', null);
  // The empty authored document, complete: an authored doc with no steps, not a
  // bare `{}` whose absent `steps`/`roleGroup` would take unread branches with it.
  setAuthored('AUTHORED', {v:1,_rev:0,steps:{},groups:{},geometryRoles:{},geometryMeta:{},geometryAppearances:{},roleGroup:{},deletedKeys:{},inserts:[],_insSeq:0});
  setSurfaces('configOn', false); ST.fitPass=false; setPlayer('unison', null); ST.spreadRoot=stageRoot; setModel('cells', [{group:parent,root:parent}]); ST.pivot=new THREE.Group();
  ST.camera=new THREE.PerspectiveCamera(35,16/9,0.1,1000); ST.camera.position.set(0,0,100); ST.cameraP=ST.camera;
  // Deliberately partial, and narrower than the other camera tests on purpose:
  // this beat never calls `controls.update()`, only reads the target.
  ST.controls=(({target:new THREE.Vector3()} as unknown) as typeof ST.controls);
  ST.canvas=(({clientWidth:1920,clientHeight:1080} as unknown) as HTMLCanvasElement); ST._ndCache={key:'',d:0}; setPlayer('animOn', true);
  const seq=migrateSequenceToStageTimelines({groups:[],roleGroup:{},steps:[
    {id:'a',group:'Stage',start:{visible:['wheel','belt'],pose:{wheel:[0,0,0],belt:[0,0,0]}},finish:{visible:['wheel','belt'],pose:{wheel:[0,0,0],belt:[0,0,0]}}},
    {id:'b',group:'Stage',start:{visible:['wheel','belt'],pose:{wheel:[10,0,0],belt:[0,0,0]}},finish:{visible:['wheel','belt'],pose:{wheel:[10,0,0],belt:[0,0,0]}}}
  ]});
  hydrateTimelineRuntime(seq); setSequence('SEQ', seq);
  setCursor('cur', 0); setCursor('t', 1); applyConsumerState(0,1);
  const transition=captureTransitionParams(1);
  assert.ok(transition,'the transition captures');
  assert.equal(transition.fromState.has('wheel'),true,'an attached visible part is a transition row');
  assert.equal(transition.fromState.has('belt'),false,'a detached mesh is not a transition row even though its entry says visible');
  assert.doesNotThrow(()=>{ renderTransition(transition,.5); renderTransition(transition,1); },'rendering the transition never dereferences a missing parent');
});

test('a partner drawn beside the guide never enters the step transition',()=>{
  setProject('DS',datasetRow({id:'guide',project:'guide'})); setProject('projKey','guide');
  const partner=memberSlot('printer',datasetRow({id:'printer',project:'printer'})), group=new THREE.Group(), work=must(MODEL_STATE.cells?.[0],'work').group;
  work.add(group); partner.cells[0]={group,root:group};
  const panel=new THREE.Mesh(new THREE.BoxGeometry(2,2,2),new THREE.MeshStandardMaterial()); panel.userData={partKey:'panel',cellVi:0,seat:new THREE.Vector3()}; group.add(panel);
  MODEL_STATE.registry.set('panel',{meshes:[panel],name:'Panel',members:new Set([0]),vi:0});
  setSlots([playbackSlot(),partner]);
  const pairs=[{projects:['guide','other'],rows:[],align:[],assemble:[{project:'guide',partner:'other'}]}];
  setMatrix('MAT',{version:1,sections:[],axes:[],rows:[],combination:{members:[],pairs,field:(name:string)=>name}} as never);
  try {
    assert.equal(partnerMesh(panel),true);
    const transition=must(captureTransitionParams(1),'transition');
    assert.deepEqual(['wheel','panel'].map(key=>[transition.fromState.has(key),transition.toStartState.has(key)]),[[true,true],[false,false]]);
  } finally { setMatrix('MAT',null); setSlots([playbackSlot()]); }
});
