import { test } from 'node:test';
import assert from 'node:assert/strict';
import { must } from './checked.js';

globalThis.location=({search:'?builder=1',pathname:'/builder.html'}) as unknown as Location;

const THREE=await import('three');
const { ST }=await import('./state.js');
const { setConfiguration }=await import('./state-configuration.js');
const { setSurfaces }=await import('./state-surfaces.js');
const { setGuide }=await import('./state-guide.js');
const { MODEL_STATE, setModel }=await import('./state-model.js');
const { setProject }=await import('./state-project.js');
const { listGuide, partialBuild, registryEntries }=await import('./state-doubles.support.ts');
const { applyCanonicalConfigureState }=await import('./configure-state.js');
const { showJobs, showPage }=await import('./page-player.js');

function material(){
  return {userData:{baseOpacity:0.75},transparent:true,opacity:0.2,depthWrite:false};
}

// Mesh stand-ins: Configure writes only the fields below.
function mesh(seat: [number,number,number]): import('three').Mesh{
  const baseQuat=new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1,0,0),0.2);
  return {
    visible:true,
    userData:{seat:new THREE.Vector3(...seat),spun:true,baseQuat},
    position:new THREE.Vector3(90,80,70),
    quaternion:new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0,1,0),1),
    material:material()
  } as unknown as import('three').Mesh;
}

const selected=mesh([1,2,3]),turned=mesh([16,17,18]),excluded=mesh([4,5,6]),unselected=mesh([7,8,9]),copy=mesh([13,14,15]);
Object.assign(turned.userData,{spun:false,timelineRotated:true});
const cell=new THREE.Group();
cell.quaternion.setFromAxisAngle(new THREE.Vector3(0,0,1),0.7);

test('Configure restores the canonical assembled state',()=>{
  setModel('cells', [{group:cell}] as unknown as typeof MODEL_STATE.cells);   // no root: Configure reads the group only
  setModel('registry', new Map(registryEntries([
    ['selected',{meshes:[selected]}],
    ['turned',{meshes:[turned]}],
    ['excluded',{meshes:[excluded]}],
    ['unselected',{meshes:[unselected]}],
    ['tmpdup|more',{meshes:[copy],narrationOnly:true}]
  ])));
  setGuide('GUIDE', listGuide({hidden:[{parts:['excluded']}]}));
  setModel('BUILD', partialBuild({config:{},exclude:new Set(['unselected'])}));
  ST.needsRender=0;

  applyCanonicalConfigureState();

  assert.deepEqual(selected.position.toArray(),[1,2,3],'Configure restores a selected mesh to its imported CAD seat');
  assert.deepEqual(selected.quaternion.toArray(),must(selected.userData.baseQuat,'the selected base rotation').toArray(),'Configure removes temporary screw rotation');
  assert.equal(selected.userData.spun,false,'Configure clears temporary spin state');
  assert.deepEqual(turned.position.toArray(),[16,17,18],'Configure restores a step-rotated mesh to its imported CAD seat');
  assert.deepEqual(turned.quaternion.toArray(),must(turned.userData.baseQuat,'the turned base rotation').toArray(),'Configure removes an authored step rotation, not only a screw spin');
  assert.equal(turned.userData.timelineRotated,false,'Configure clears the authored rotation latch');
  assert.equal(turned.visible,true,'Configure keeps the step-rotated part visible in the assembled view');
  assert.equal(selected.visible,true,'Configure keeps selected build geometry visible');
  assert.equal((selected.material as import('three').Material).opacity,0.75,'Configure restores the material base opacity');
  assert.equal(excluded.visible,false,'Configure hides supplementary geometry');
  assert.deepEqual(excluded.position.toArray(),[4,5,6],'hidden supplementary geometry is canonical before it can be shown later');
  assert.equal(unselected.visible,false,'Configure hides geometry outside the selected build');
  assert.equal(copy.visible,false,'Configure never shows the copies of a guide');
  assert.deepEqual(cell.quaternion.toArray(),new THREE.Quaternion().toArray(),'Configure removes step-authored cell orientation');
  assert.ok(ST.needsRender>=2,'Configure requests a render after restoring canonical state');
});

test('every playback path preserves canonical Configure state',()=>{
  for(const apply of [
    ()=>showPage(99,0.5),
    ()=>showJobs(99,[{keys:['selected']}])
  ]){
    selected.position.set(20,30,40);
    turned.quaternion.setFromAxisAngle(new THREE.Vector3(0,1,0),1);
    turned.userData.timelineRotated=true;
    cell.quaternion.setFromAxisAngle(new THREE.Vector3(0,1,0),0.5);
    setSurfaces('configOn', true);
    assert.doesNotThrow(apply,'Configure asks for no page');
    assert.deepEqual(selected.position.toArray(),[1,2,3],'every playback path preserves canonical Configure geometry');
    assert.deepEqual(turned.quaternion.toArray(),must(turned.userData.baseQuat,'the turned base rotation').toArray(),'every playback path resolves the assembled rest orientation of a step-rotated part');
    assert.deepEqual(cell.quaternion.toArray(),new THREE.Quaternion().toArray(),'every playback path preserves canonical Configure orientation');
  }
});

test('a tab hides its own part groups, and the parts a generator draws for them',()=>{
  setProject('projKey', 'tab-test');
  setGuide('GUIDE', listGuide({hidden:[{parts:['excluded']},{group:'doors',parts:['turned'],tabs:['motion']}]}));
  must(MODEL_STATE.registry.get('selected'),'the selected entry').generatedGroup='doors';
  const build=MODEL_STATE.BUILD;
  const shown=(tab:string)=>{ setConfiguration('cfgPreviewTab', {'tab-test':tab}); applyCanonicalConfigureState(); return [selected,turned,excluded].map(m=>m.visible); };
  assert.deepEqual(shown('motion'),[false,false,false]);
  assert.deepEqual(shown('doors'),[true,true,false],'a later tab brings them back, never what is always hidden');
  assert.equal(MODEL_STATE.BUILD,build,'a tab never changes the build');
});
