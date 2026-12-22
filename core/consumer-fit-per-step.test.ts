import { test } from 'node:test';
import assert from 'node:assert/strict';
import { at, must } from './checked.js';

globalThis.location=({search:'?builder=1',pathname:'/builder.html'}) as unknown as Location;

const THREE=await import('three');
const { ST }=await import('./state.js');
const { CURSOR_STATE, setCursor }=await import('./state-cursor.js');
const { setSurfaces }=await import('./state-surfaces.js');
const {SEQUENCE_STATE,setSequence,nextSeqRev}=await import('./state-sequence.js');
const { MODEL_STATE, setModel }=await import('./state-model.js');
const { authoredFitSamples, focusFitSamples, inFocus }=await import('./consumer-fit.js');
const { inVar }=await import('./util.js');

const root=new THREE.Group(), cell=new THREE.Group();
root.add(cell);
function part(x:number){
  const mesh=new THREE.Mesh(new THREE.BoxGeometry(10,10,10),new THREE.MeshBasicMaterial());
  mesh.userData.seat=new THREE.Vector3(x,0,0);
  mesh.userData.cellVi=0;
  mesh.position.set(x,0,0);
  cell.add(mesh);
  return mesh;
}
const singleStep=(index:number)=>authoredFitSamples(index,(entry,key)=>inVar(entry,0)&&inFocus(key,index));
const box=(samples:ReturnType<typeof focusFitSamples>)=>samples.box.clone();
const same=(a:import('three').Box3,b:import('three').Box3)=>a.min.distanceTo(b.min)<1e-9&&a.max.distanceTo(b.max)<1e-9;
let meshA:import('three').Mesh, meshB:import('three').Mesh, meshC:import('three').Mesh;

// Step 1 on its own frames only what it reveals, shared by the stage-cover check below.
let ownFirst:import('three').Box3;

test('every step is framed by exactly what it shows',()=>{
  meshA=part(0); meshB=part(200); meshC=part(1000);

  setModel('registry', new Map([
    ['partA',{members:new Set([0]),meshes:[meshA],vi:0}],
    ['partB',{members:new Set([0]),meshes:[meshB],vi:0}],
    ['partC',{members:new Set([0]),meshes:[meshC],vi:0}],
  ]));
  setModel('cells', [{group:cell}] as unknown as typeof MODEL_STATE.cells);   // no root: the fit reads the group only
  ST.spreadRoot=root;
  ST.pivot=new THREE.Group();
  setCursor('previewVariant', 0);
  setCursor('cur', 0);
  setCursor('t', 1);
  setSequence('seqRev', 1);
  ST._ndCache={key:'',d:0};
  setModel('BUILD', null);
  setModel('VIEW_BUILD', null);
  setSurfaces('configOn', false);
  ST.coverRender=false;
  ST.camera=new THREE.PerspectiveCamera(35,16/9,0.1,8000);
  ST.camera.position.set(0,0,100);
  ST.cameraP=ST.camera;
  ST.controls={target:new THREE.Vector3(),update(){}} as unknown as typeof ST.controls;
  ST.canvas={clientWidth:960,clientHeight:540} as unknown as typeof ST.canvas;

  // One stage. Steps 1 and 2 resolve the same (empty) focus - the blanket, so
  // everything visible frames - and apply no camera; under the retired run-wide
  // framing they shared one frame. The strict per-step framing is back:
  // every step is framed by exactly what it shows,
  // whatever its neighbours resolve.
  function step(stageId:string,visible:string[],extra:{focus?:string[]}={}){
    return {
      stageId,
      start:{visible,pose:{}},
      finish:{visible,pose:{}},
      anim:{duration:500,delay:0,stagger:0},
      ...extra
    };
  }
  setSequence('SEQ', {
    groups:[],
    roleGroup:{partA:null,partB:null,partC:null} as unknown as Record<string,string>,   // null on purpose: parts with no home group, a legacy entry the type does not describe
    steps:[
      step('stage_a',['partA']),
      step('stage_a',['partA','partB']),
      step('stage_a',['partA','partB','partC'],{focus:['partB']}),
    ]
  });

  ownFirst=box(singleStep(0));
  assert.ok(Math.abs(ownFirst.max.x-5)<1e-6,'the first step on its own frames only the part it reveals');

  const first=box(focusFitSamples(0,0)), second=box(focusFitSamples(1,0));
  assert.ok(same(first,ownFirst),'the first step is framed by its own samples alone');
  assert.ok(!same(first,second),'the next step gets its own frame even though it resolves the same focus');
  assert.ok(Math.abs(second.max.x-205)<1e-6,'the second step frames exactly the geometry it shows');
});

// "Only what is named": the third step shows
// partA, partB and partC, and its focus names partB alone - so the frame is
// partB alone, not the visible assembly and not the step's newest mover.
test('only what is named',()=>{
  const third=box(focusFitSamples(2,0));
  assert.ok(Math.abs(third.max.x-205)<1e-6&&Math.abs(third.min.x-195)<1e-6,'a step with its own focus frames exactly what the focus names');
});

// The live step is restored after another step is measured.
test('the live step is restored after another step is measured',()=>{
  assert.equal(CURSOR_STATE.cur,0,'sampling a step never moves the live step');
  assert.equal(meshC.visible,false,'the live step visibility is restored after a later step is measured');
});

// A stage cover frames its own step the same way.
test('a stage cover frames its own step the same way',()=>{
  ST.coverRender=true;
  const cover=box(focusFitSamples(0,0));
  ST.coverRender=false;
  assert.ok(same(cover,ownFirst),'a stage cover frames its own step alone');
});

// The frame is cached per step: a repeated fit of the same step reuses the
// samples instead of rescanning the geometry.
test('the frame is cached per step',()=>{
  const registryForEach=MODEL_STATE.registry.forEach.bind(MODEL_STATE.registry);
  let passes=0;
  MODEL_STATE.registry.forEach=(callback:Parameters<typeof registryForEach>[0])=>{ passes++; registryForEach(callback); };
  focusFitSamples(1,0);
  MODEL_STATE.registry.forEach=registryForEach;
  assert.equal(passes,0,'a repeated fit of the same step reuses the cached samples without rescanning geometry');
});

test('a camera that names a part of each build frames the one this build has',()=>{
  const third=at(must(SEQUENCE_STATE.SEQ,'sequence').steps,2);
  third.focus=['partB','partC'];
  for(const [absent,x] of [['partC',200],['partB',1000]] as const){
    setModel('BUILD',{config:{},variants:new Set([0]),vars:new Set([0]),vkeys:[],rows:[],exclude:new Set([absent])});
    nextSeqRev();
    const framed=box(focusFitSamples(2,0));
    assert.ok(Math.abs(framed.min.x-(x-5))<1e-6&&Math.abs(framed.max.x-(x+5))<1e-6,`without ${absent} the frame is the other one`);
  }
  third.focus=['partB'];
  setModel('BUILD',null);
  nextSeqRev();
});

// Editing the sequence invalidates the cached step.
test('editing the sequence invalidates the cached step',()=>{
  must(at(must(SEQUENCE_STATE.SEQ,'sequence').steps,1).start,'step 1 start').visible=['partA','partB','partC'];
  must(at(must(SEQUENCE_STATE.SEQ,'sequence').steps,1).finish,'step 1 finish').visible=['partA','partB','partC'];
  nextSeqRev();
  const rebuilt=box(focusFitSamples(1,0));
  assert.ok(Math.abs(rebuilt.max.x-1005)<1e-6,'a sequence revision rebuilds the step frame from the edited step');
});
