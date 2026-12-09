// A smart object takes the ordinary kickoff entrance through the real Builder
// player: the cell's synthetic fly-in must reach a procedural belt's instance
// mesh exactly as it reaches a rigid occurrence, and both must land on their
// seats so the replay fix (a smart mesh always returns to its registered seat)
// still holds at the end of the entrance.
import { test } from 'node:test';
import assert from 'node:assert/strict';

globalThis.location=({search:'?builder=1',pathname:'/builder.html'}) as unknown as Location;

const THREE=await import('three');
const { ST }=await import('./state.js');
const { setPlayer }=await import('./state-player.js');
const { setCursor }=await import('./state-cursor.js');
const { setSurfaces }=await import('./state-surfaces.js');
const { AUTHORED_STATE }=await import('./state-authored.js');
const { setMatrix }=await import('./state-matrix.js');
const {setSequence,nextSeqRev}=await import('./state-sequence.js');
const { setModel }=await import('./state-model.js');
const { registryEntries }=await import('./state-doubles.support.ts');
const { applyConsumerState }=await import('./consumer-player.js');

test('smart-object entrance parity', ()=>{
const cell=new THREE.Group();
cell.quaternion.setFromAxisAngle(new THREE.Vector3(0,1,0),Math.PI/2);   // a turned cell: the offset is a parent-frame direction, not a world axis
cell.updateMatrixWorld(true);

function seatedMesh(seat:[number,number,number]){
  const mesh=new THREE.Mesh(new THREE.BufferGeometry(),new THREE.MeshBasicMaterial());
  mesh.userData={cellVi:0,seat:new THREE.Vector3(seat[0],seat[1],seat[2])};
  mesh.position.set(seat[0],seat[1],seat[2]);
  cell.add(mesh);
  return mesh;
}

const partMesh=seatedMesh([1,2,3]), beltMesh=seatedMesh([4,5,6]);
const applied:number[]=[];
const beltEntry={
  members:new Set([0]), meshes:[beltMesh], name:'XY belt',
  smartObject:{
    stageId:'stage-belt',
    record:{id:'xy',kind:'belt',descriptor:'d',initialState:'start',stepStates:{}},
    instances:new Map([[0,{meshes:[beltMesh],apply:(_a:string,_b:string,p:number)=>applied.push(p)}]])
  }
};

const step={
  id:'kickoff',
  start:{visible:['part','belt|xy'],pose:{}},
  finish:{visible:['part','belt|xy'],pose:{}},
  anim:{duration:500,stagger:0},
  motion:{v:1,cells:{0:{span:500,dur:500,stag:0,delay:0,entrance:true,parts:{}}}}
};

setModel('registry', new Map(registryEntries([['part',{members:new Set([0]),meshes:[partMesh]}],['belt|xy',beltEntry]])));
setSequence('SEQ', {steps:[step],groups:[],roleGroup:{}});
// No authored overlay at all, a state ST's type does not describe, so it is set outside the type.
setModel('BUILD', null); setModel('VIEW_BUILD', null); Reflect.set(AUTHORED_STATE,'AUTHORED',null); setMatrix('MAT', null);
setCursor('previewVariant', 0); setSurfaces('configOn', false); ST.fitPass=false; setSequence('seqRev', 1);
setModel('OCCURRENCE_SLOTS', new Map()); setModel('OCCURRENCE_SLOT_REP', new Map());
setPlayer('unison', null);
ST.camera=new THREE.PerspectiveCamera(35,1.6,1,10000);
ST.camera.position.set(0,0,1000);
ST.camera.updateMatrixWorld(true);
ST.controls={target:new THREE.Vector3(0,0,0)} as unknown as typeof ST.controls;
ST.canvas={clientWidth:1600,clientHeight:1000} as unknown as typeof ST.canvas;

const offsetOf=(mesh:import('three').Mesh,seat:[number,number,number])=>[mesh.position.x-seat[0],mesh.position.y-seat[1],mesh.position.z-seat[2]].map(n=>+n.toFixed(6));

applyConsumerState(0,0);
const partOffset=offsetOf(partMesh,[1,2,3]), beltOffset=offsetOf(beltMesh,[4,5,6]);
assert.ok(Math.hypot(...partOffset)>1,'the rigid occurrence starts the step off-screen (entrance active)');
assert.deepEqual(beltOffset,partOffset,'the smart object takes the identical entrance offset at the start of the step');
assert.deepEqual(applied[applied.length-1],0,'the driver still poses the geometry at the step start state');

applyConsumerState(0,0.5);
assert.deepEqual(offsetOf(beltMesh,[4,5,6]),offsetOf(partMesh,[1,2,3]),'the smart object decays in step with the rigid occurrence');

applyConsumerState(0,1);
assert.deepEqual(partMesh.position.toArray(),[1,2,3],'the rigid occurrence lands on its seat');
assert.deepEqual(beltMesh.position.toArray(),[4,5,6],'the smart object lands on its registered seat: no residual entrance offset for the replay to inherit');

// A non-entrance step leaves the smart mesh strictly seated (the 59fd1ce rule).
beltMesh.position.set(4,5+1526,6);
step.motion.cells[0].entrance=false;
nextSeqRev();
applyConsumerState(0,0.25);
assert.deepEqual(beltMesh.position.toArray(),[4,5,6],'without an entrance a displaced smart mesh is still snapped back to its seat');
});
