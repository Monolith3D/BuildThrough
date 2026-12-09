// A step drawn again after something else staged the scene is drawn in full (core/scene-epoch.ts).
// The reported case: Configure, then Download (whose package capture stages the assembled product),
// then the first step of a stage - which kept the whole machine on screen until a hard reload,
// because the player re-applied only the moving parts of a plan it still held active.
import { test } from 'node:test';
import assert from 'node:assert/strict';

globalThis.location=({search:'?builder=1',pathname:'/builder.html'}) as unknown as Location;

const THREE=await import('three');
const { ST }=await import('./state.js');
const { setCursor }=await import('./state-cursor.js');
const { setSurfaces }=await import('./state-surfaces.js');
const { setAuthored }=await import('./state-authored.js');
const { setMatrix }=await import('./state-matrix.js');
const { setSequence }=await import('./state-sequence.js');
const { setModel }=await import('./state-model.js');
const { partial, partialBuild, registryEntries }=await import('./state-doubles.support.ts');
const { emptyState }=await import('./timeline-fixtures.support.ts');
type BuilderRegistryEntry=import('./state.js').BuilderRegistryEntry;
const { applyConsumerState }=await import('./consumer-player.js');
const { applyCanonicalConfigureState }=await import('./configure-state.js');
const { markSceneForeign, sceneEpoch }=await import('./scene-epoch.js');

class CountingRegistry extends Map<string,BuilderRegistryEntry>{
  scans=0;
  override forEach(callback:(value:BuilderRegistryEntry,key:string,map:Map<string,BuilderRegistryEntry>)=>void,thisArg?:unknown){
    this.scans++;
    super.forEach(callback,thisArg);
  }
}

function standIn(): import('three').Mesh {
  return {
    visible:false,
    userData:{cellVi:0,seat:new THREE.Vector3(),baseQuat:new THREE.Quaternion()},
    position:new THREE.Vector3(),
    quaternion:new THREE.Quaternion(),
    scale:new THREE.Vector3(1,1,1),
    parent:{getWorldQuaternion(target:import('three').Quaternion){ return target.identity(); }},
    material:{userData:{baseOpacity:1},transparent:false,opacity:1,depthWrite:true}
  } as unknown as import('three').Mesh;   // a mesh stand-in: the player writes only these fields
}

// `part` moves in the step. `later` is in the build but not shown until a later step: the assembled
// product shows it, the step must not.
const part=standIn(), later=standIn();
const registry=new CountingRegistry(registryEntries([
  ['part',{members:new Set([0]),meshes:[part],geomId:'part'}],
  ['later',{members:new Set([0]),meshes:[later],geomId:'later'}]
]));
const step: import('./state.js').BuilderSequenceStep={
  id:'move-part',
  start:emptyState({visible:['part'],pose:{part:[10,0,0]}}),
  finish:emptyState({visible:['part'],pose:{part:[0,0,0]}}),
  anim:{duration:500,stagger:0},
  motion:{v:1,cells:{0:{span:500,dur:500,stag:0,delay:0,entrance:false,parts:{part:{slot:0,start:0}}}}}
};

function setUp(){
  setModel('registry', registry);
  setSequence('SEQ', {steps:[step],groups:[],roleGroup:{}});
  setModel('BUILD', partialBuild({variants:new Set([0]),keep:new Set(['part','later']),config:{drive:'2wd'}}));
  setModel('VIEW_BUILD', null);
  setAuthored('AUTHORED', partial<import('./state-authored.js').AuthoredDocument>({}));
  setMatrix('MAT', null);
  setCursor('previewVariant', 0);
  setSurfaces('configOn', false);
  setSurfaces('introScene', false);
  ST.fitPass=false;
  setSequence('seqRev', 1);
  setModel('OCCURRENCE_SLOTS', new Map());
  setModel('OCCURRENCE_SLOT_REP', new Map());
}

test('a step drawn twice with nothing in between re-applies only what moves', () => {
  setUp();
  applyConsumerState(0,0);
  assert.equal(part.visible,true,'the step shows its part');
  assert.equal(later.visible,false,'and hides the part a later step adds');
  const scans=registry.scans;
  later.visible=true;   // a write nothing marked: the shortcut does not look, which is why writers mark
  applyConsumerState(0,0);
  assert.equal(later.visible,true,'the plan was reused without a full draw');
  assert.equal(registry.scans,scans,'and without rebuilding it');
  later.visible=false;
});

test('the assembled product staged in between leaves nothing behind on the same step', () => {
  setUp();
  applyConsumerState(0,0);
  const before=sceneEpoch();
  // What the Download package's capture does (core/project-thumbnail-capture.ts).
  applyCanonicalConfigureState({baseline:true});
  assert.ok(sceneEpoch()>before,'staging the assembled product marks the scene');
  assert.equal(later.visible,true,'the assembled product shows every part');
  assert.equal(part.position.x,0,'at rest');
  const scans=registry.scans;
  applyConsumerState(0,0);
  assert.equal(later.visible,false,'the step is drawn in full: the later part is hidden again');
  assert.equal(part.visible,true,'its own part stays');
  assert.equal(part.position.x,10,'at the step pose');
  assert.equal(registry.scans,scans,'the cached plan is redrawn, not rebuilt');
});

test('any marked write redraws the step in full', () => {
  setUp();
  applyConsumerState(0,0);
  later.visible=true;   // a transition, the introduction or a stage entry
  markSceneForeign();
  applyConsumerState(0,0);
  assert.equal(later.visible,false,'the marked write is cleared');
  later.visible=true;
  applyConsumerState(0,0);
  assert.equal(later.visible,true,'and the mark is spent: the next frame is the shortcut again');
});
