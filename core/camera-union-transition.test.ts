// The union transition: when the focus moves from one corner to another, the
// camera zooms out to include both focus sets during the transition from one
// focus set to a completely different one, which keeps spatial awareness across
// these drastic focus changes.
//
// What is proved here: the trigger is a number read off the two fit frames and
// leaves ordinary re-frames alone; the pull-back profile is exactly zero at both
// ends and exactly the union frame in the middle; the arc moves the CAMERA and
// nothing else - the model's world path through the beat is identical with the
// arc on and off; and a record without the arc renders exactly as it did before.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Object3D, Vector3 } from 'three';
import { must } from './checked.js';

// Deliberately partial: the flag readers touch only `search` and `pathname`, so
// each of this file's location stubs is cast rather than completed.
globalThis.location=(({search:'?builder=1',pathname:'/builder.html'} as unknown) as Location);
// The two runtime switches core/consumer-fit.ts reads off globalThis, typed the way it reads them.
const switches=globalThis as {MONOLITH_CAMERA_UNION_ON?:unknown; MONOLITH_CAMERA_UNION_OFF?:unknown};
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
const {
  CAMERA_UNION_GROWTH, CAMERA_UNION_TRANSITION, cameraUnionTransitionOn, captureTransitionParams,
  focusFitSamples, motionFramingOf, renderTransition, unionBlendWeight, unionTransitionTriggers
}=await import('./consumer-fit.js');
const {ISO}=await import('./constants.js');

// ── the trigger, on its own ───────────────────────────────────────────────────
test('the trigger, on its own',()=>{
assert.equal(unionTransitionTriggers(1000,1000,1000),false,'two identical frames are never a drastic change');
assert.equal(unionTransitionTriggers(1000,1000,1000*CAMERA_UNION_GROWTH-1e-6),false,'a union just under the growth factor is an ordinary re-frame');
assert.equal(unionTransitionTriggers(1000,1000,1000*CAMERA_UNION_GROWTH),true,'a union at the growth factor earns the arc');
assert.equal(unionTransitionTriggers(1000,1050,1080),false,'a small re-frame inside one corner leaves the union barely bigger than the wider frame');
assert.equal(unionTransitionTriggers(400,900,2600),true,'two frames of different size far apart earn the arc');
assert.equal(unionTransitionTriggers(900,400,2600),true,'the trigger does not care which end is the wider frame');
assert.equal(unionTransitionTriggers(0,0,4000),false,'a degenerate pair of frames never triggers');
assert.equal(unionTransitionTriggers(1000,1000,0),false,'an unmeasurable union never triggers');
assert.equal(unionTransitionTriggers(1000,1000,NaN),false,'a non-finite union never triggers');
});

// ── the pull-back profile ─────────────────────────────────────────────────────
test('the pull-back profile',()=>{
assert.equal(unionBlendWeight(0),0,'the beat starts on the fitted from-frame, untouched');
assert.equal(unionBlendWeight(1),Math.sin(Math.PI)**2,'the beat ends on the fitted to-frame, untouched');
assert.ok(unionBlendWeight(1)<1e-30,'the end weight is zero to every practical precision');
assert.equal(unionBlendWeight(0.5),1,'the middle of the beat IS the union frame');
assert.ok(Math.abs(unionBlendWeight(0.25)-unionBlendWeight(0.75))<1e-12,'the pull-back and the close-in are symmetric');
assert.equal(unionBlendWeight(-3),0,'progress below the beat is clamped');
assert.equal(unionBlendWeight(4),Math.sin(Math.PI)**2,'progress past the beat is clamped');
for(let i=1;i<=10;i++){
  const previous=unionBlendWeight((i-1)/20), now=unionBlendWeight(i/20);
  assert.ok(now>previous,'the pull-back grows monotonically into the middle of the beat');
}
// Zero slope at both ends: no velocity step when the arc starts or finishes.
assert.ok(unionBlendWeight(1e-4)<1e-6,'the arc opens without a velocity step');
assert.ok(unionBlendWeight(1-1e-4)<1e-6,'the arc closes without a velocity step');
});

// ── the runtime switch ────────────────────────────────────────────────────────
test('the runtime switch',()=>{
assert.equal(CAMERA_UNION_TRANSITION,false,"the arc ships OFF (transitions do not show both focus groups by default); the runtime override still exists for a later trial");
assert.equal(cameraUnionTransitionOn(),CAMERA_UNION_TRANSITION,'no override means the shipped default');
switches.MONOLITH_CAMERA_UNION_OFF=true;
assert.equal(cameraUnionTransitionOn(),false,'the globalThis flag reverts the arc without a rebuild');
switches.MONOLITH_CAMERA_UNION_OFF=undefined;
globalThis.location=(({search:'?builder=1&cameraunion=off',pathname:'/builder.html'} as unknown) as Location);
assert.equal(cameraUnionTransitionOn(),false,'the URL query reverts the arc on a phone without a rebuild');
globalThis.location=(({search:'?builder=1&cameraunionoff=1',pathname:'/builder.html'} as unknown) as Location);
assert.equal(cameraUnionTransitionOn(),CAMERA_UNION_TRANSITION,'a near-miss query is not the switch');
globalThis.location=(({search:'?builder=1',pathname:'/builder.html'} as unknown) as Location);
assert.equal(cameraUnionTransitionOn(),CAMERA_UNION_TRANSITION,'the switch is back off');
switches.MONOLITH_CAMERA_UNION_ON=true;
assert.equal(cameraUnionTransitionOn(),true,'the ON override arms the arc for a trial without a rebuild');
globalThis.location=(({search:'?builder=1&cameraunion=on',pathname:'/builder.html'} as unknown) as Location); switches.MONOLITH_CAMERA_UNION_ON=undefined;
assert.equal(cameraUnionTransitionOn(),true,'the URL query arms the arc on a phone');
globalThis.location=(({search:'?builder=1',pathname:'/builder.html'} as unknown) as Location);
// the beat measurements below exercise the arc itself, so arm it for the rest of the file
switches.MONOLITH_CAMERA_UNION_ON=true;
});

// The measured beat, the camera-only check and the ordinary re-frame share one staged scene,
// so they run as one block in file order.
test('a corner-to-corner beat arcs the camera only, and an ordinary re-frame is left alone',()=>{
// ── a corner-to-corner beat, measured ─────────────────────────────────────────
// Two framed subjects 1000 mm apart with a piece of shared context between them:
// exactly the shape of an "Installing the mounts" corner hand-off.
const stageRoot=new THREE.Group(), cell=new THREE.Group();
stageRoot.add(cell);
const material=new THREE.MeshStandardMaterial();
const part=(x:number)=>{
  const mesh=new THREE.Mesh(new THREE.BoxGeometry(60,60,60),material);
  mesh.userData={cellVi:0,seat:new THREE.Vector3()};
  mesh.position.set(x,0,0);
  cell.add(mesh);
  return mesh;
};
const left=part(-500), right=part(500), middle=part(0);
setModel('registry', new Map([
  ['left',{meshes:[left],name:'Left mount',members:new Set([0]),vi:0}],
  ['right',{meshes:[right],name:'Right mount',members:new Set([0]),vi:0}],
  ['middle',{meshes:[middle],name:'Crossmember',members:new Set([0]),vi:0}]
]));
setModel('BUILD', null); setModel('VIEW_BUILD', null); setSequence('seqRev', 1); setModel('variants', [{vi:0,vkey:'v',label:'V'}]); setCursor('previewVariant', 0); setMatrix('MAT', null);
// The empty authored document, complete: an authored doc with no steps, not a
// bare `{}` whose absent `steps`/`roleGroup` would take unread branches with it.
setAuthored('AUTHORED', {v:1,_rev:0,steps:{},groups:{},geometryRoles:{},geometryMeta:{},geometryAppearances:{},roleGroup:{},deletedKeys:{},inserts:[],_insSeq:0});
setSurfaces('configOn', false); ST.fitPass=false; setPlayer('unison', null); ST.coverRender=false; ST.spreadRoot=stageRoot;
setModel('cells', [{group:cell,root:cell}]); ST.pivot=new THREE.Group();
ST.camera=new THREE.PerspectiveCamera(35,16/9,0.1,20000); ST.camera.position.set(0,0,3000); ST.cameraP=ST.camera;
// Two more deliberately partial stubs: the fit path reads `controls.target`, calls
// `controls.update()`, and reads only the canvas client box.
ST.controls=(({target:new THREE.Vector3(),update(){}} as unknown) as typeof ST.controls);
ST.canvas=(({clientWidth:1920,clientHeight:1080} as unknown) as HTMLCanvasElement);
ST._ndCache={key:'',d:0}; setPlayer('animOn', true);

const visible=['left','right','middle'], seated={left:[-500,0,0],right:[500,0,0],middle:[0,0,0]};
const sequence=migrateSequenceToStageTimelines({groups:[],roleGroup:{},steps:[
  {id:'left-mount',group:'Installing the mounts',focus:['left'],start:{visible,pose:seated},finish:{visible,pose:seated}},
  {id:'right-mount',group:'Installing the mounts',focus:['right'],start:{visible,pose:seated},finish:{visible,pose:seated}},
  {id:'left-mount-detail',group:'Installing the mounts',focus:['left'],start:{visible,pose:seated},finish:{visible,pose:seated}}
]});
hydrateTimelineRuntime(sequence); setSequence('SEQ', sequence);
setCursor('cur', 0); setCursor('t', 1); applyConsumerState(0,1); stageRoot.updateMatrixWorld(true);
function fitStep0(){
  const framing=motionFramingOf(focusFitSamples(0,0),ISO,undefined,0,0);
  ST.camera.up.set(0,1,0); ST.controls.target.copy(framing.target); ST.camera.position.copy(framing.pos); ST.controls.update();
}
fitStep0();

// The measurement stages the scene three times over; the transition that follows
// measures the picture, not the measurement.
const sceneBefore=[left,right,middle].map(m=>({mesh:m,position:m.position.clone(),visible:m.visible}));
const transition=captureTransitionParams(1);
sceneBefore.forEach(({mesh,position,visible})=>{
  assert.ok(mesh.position.distanceTo(position)<1e-12,'measuring the union hands every part back at the pose it found it in');
  assert.equal(mesh.visible,visible,'measuring the union hands every part back with the visibility it found it with');
});
assert.ok(transition,'the corner-to-corner beat captures');
assert.ok(transition.union,'the beat measures its union frame');
assert.equal(transition.unionActive,true,'two opposite corners are a drastic framing change');
assert.ok(transition.union.ratio>=CAMERA_UNION_GROWTH,
  `the union frame sits past the growth factor (ratio ${transition.union.ratio.toFixed(2)})`);
assert.ok(transition.union.distUnion>transition.union.distFrom&&transition.union.distUnion>transition.union.distTo,
  'the union frame is further out than either end of the beat');

const worldBox=(object:Object3D)=>new THREE.Box3().setFromObject(object);
const insideFrame=(object:Object3D)=>{
  ST.camera.updateMatrixWorld();
  const forward=ST.controls.target.clone().sub(ST.camera.position).normalize();
  let rightAxis=forward.clone().cross(new THREE.Vector3(0,1,0));
  if(rightAxis.lengthSq()<1e-12) rightAxis=forward.clone().cross(new THREE.Vector3(0,0,1));
  rightAxis.normalize();
  const up=rightAxis.clone().cross(forward).normalize();
  const lens=(ST.camera as import('three').PerspectiveCamera);
  const tanV=Math.tan(THREE.MathUtils.degToRad(lens.fov*0.5)), tanH=tanV*lens.aspect;
  const box=worldBox(object);
  let worst=0;
  for(let corner=0;corner<8;corner++){
    const point=new THREE.Vector3(corner&1?box.max.x:box.min.x,corner&2?box.max.y:box.min.y,corner&4?box.max.z:box.min.z);
    const delta=point.sub(ST.camera.position), depth=delta.dot(forward);
    if(depth<1e-6) return Infinity;
    worst=Math.max(worst,Math.abs(delta.dot(rightAxis)/depth)/tanH,Math.abs(delta.dot(up)/depth)/tanV);
  }
  return worst;
};

const frames=[0,0.25,0.5,0.75,1];
const arcCamera=new Map<number,{pos:Vector3; target:Vector3}>(), arcModel=new Map<number,{left:Vector3; right:Vector3; cell:Vector3}>();
const arcAt=(fp:number)=>must(arcCamera.get(fp), `the arc camera at fp ${fp}`);
frames.forEach(fp=>{
  renderTransition(transition,fp);
  stageRoot.updateMatrixWorld(true);
  arcCamera.set(fp,{pos:ST.camera.position.clone(),target:ST.controls.target.clone()});
  arcModel.set(fp,{left:worldBox(left).getCenter(new THREE.Vector3()),right:worldBox(right).getCenter(new THREE.Vector3()),cell:cell.position.clone()});
});

assert.ok(arcAt(0).pos.distanceTo(transition.camFrom.pos)<1e-9&&arcAt(0).target.distanceTo(transition.camFrom.target)<1e-9,
  'the arc starts exactly on the fitted from-frame');
assert.ok(arcAt(1).pos.distanceTo(transition.camTo.pos)<1e-9&&arcAt(1).target.distanceTo(transition.camTo.target)<1e-9,
  'the arc lands exactly on the fitted to-frame');
assert.ok(arcAt(0.5).pos.distanceTo(transition.union.pose.pos)<1e-6,
  'the middle of the beat is exactly the measured union frame');
const apexDistance=arcAt(0.5).pos.distanceTo(arcAt(0.5).target);
assert.ok(apexDistance>Math.max(transition.union.distFrom,transition.union.distTo),
  'the camera is further out in the middle than at either end');

renderTransition(transition,0.5);
stageRoot.updateMatrixWorld(true);
assert.ok(insideFrame(left)<=1,'the departing focus set is inside the frame at the apex');
assert.ok(insideFrame(right)<=1,'the arriving focus set is inside the frame at the apex');

// ── the arc moves the camera and NOTHING else ─────────────────────────────────
// The pin describes where the model belongs from the frame the beat would have
// had without the pull-back; describing it from the pulled-back camera would
// carry the model backwards with it and cancel the zoom-out exactly.
const straight={...transition,unionActive:false};
frames.forEach(fp=>{
  renderTransition(straight,fp);
  stageRoot.updateMatrixWorld(true);
  const model=must(arcModel.get(fp), `the arc model at fp ${fp}`);
  assert.ok(worldBox(left).getCenter(new THREE.Vector3()).distanceTo(model.left)<1e-9,
    `the departing subject holds its world path at fp ${fp} whether or not the camera pulls back`);
  assert.ok(worldBox(right).getCenter(new THREE.Vector3()).distanceTo(model.right)<1e-9,
    `the arriving subject holds its world path at fp ${fp} whether or not the camera pulls back`);
  assert.ok(cell.position.distanceTo(model.cell)<1e-9,
    `the cell holds its position at fp ${fp} whether or not the camera pulls back`);
});
assert.ok(ST.camera.position.distanceTo(arcAt(1).pos)<1e-9,'both profiles land on the same endpoint');
renderTransition(straight,0.5);
const straightApex=ST.camera.position.clone(), straightTarget=ST.controls.target.clone();
assert.ok(straightApex.distanceTo(arcAt(0.5).pos)>1,'with the arc off the camera runs straight from A to B');
assert.ok(straightApex.distanceTo(straightTarget)<apexDistance,'the straight hand-off never pulls back');

// A record that never measured a union renders exactly like the straight one.
const untouched={...transition}; delete untouched.union; delete untouched.unionActive;
renderTransition(untouched,0.5);
assert.ok(ST.camera.position.distanceTo(straightApex)<1e-12&&ST.controls.target.distanceTo(straightTarget)<1e-12,
  'a transition captured without the arc is bit-identical to the straight hand-off');

// A wipe (no shared visible parts) never arcs: there is no spatial thread to keep.
const wipe={...transition,crossSlide:true};
renderTransition(wipe,0.5);
assert.ok(ST.camera.position.distanceTo(straightApex)<1e-12,'a cross-slide wipe keeps the straight camera');

// ── an ordinary re-frame is left alone ────────────────────────────────────────
// The same subject at both ends, so the union is that subject: no growth, no arc.
setCursor('cur', 0); setCursor('t', 1); applyConsumerState(0,1); stageRoot.updateMatrixWorld(true);
fitStep0();
const sameCorner=captureTransitionParams(2);
assert.ok(sameCorner,'the same-corner beat captures');
assert.ok(!sameCorner.unionActive,'a beat that re-frames the same corner never arcs');
});
