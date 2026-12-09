import { test } from 'node:test';
import assert from 'node:assert/strict';
import { must } from './checked.js';

globalThis.location=({search:'?builder=1',pathname:'/builder.html'}) as unknown as Location;

const THREE=await import('three');
const { ST }=await import('./state.js');
const { setCursor }=await import('./state-cursor.js');
const { setConfiguration }=await import('./state-configuration.js');
const { setSurfaces }=await import('./state-surfaces.js');
const {SEQUENCE_STATE,setSequence,nextSeqRev}=await import('./state-sequence.js');
const { MODEL_STATE, setModel }=await import('./state-model.js');
const { setProject }=await import('./state-project.js');
const { partialBuild, registryEntries }=await import('./state-doubles.support.ts');
const { applyCanonicalConfigureState }=await import('./configure-state.js');
const { syncFaceAppearances, syncFaceHighlights }=await import('./face-highlights.js');
const { applyConsumerMotionJobs, applyConsumerState }=await import('./consumer-player.js');
const { renderTransition }=await import('./consumer-fit.js');

function material(){
  return {userData:{baseOpacity:0.75},transparent:true,opacity:0.2,depthWrite:false};
}

// Mesh stand-ins: Configure writes only the fields below.
function mesh(cellVi: number,seat: [number,number,number]): import('three').Mesh{
  const baseQuat=new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1,0,0),0.2);
  return {
    visible:true,
    userData:{cellVi,seat:new THREE.Vector3(...seat),spun:true,baseQuat},
    position:new THREE.Vector3(90,80,70),
    quaternion:new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0,1,0),1),
    material:material()
  } as unknown as import('three').Mesh;
}

// An authored rotation track latches `timelineRotated`, not the screw-spin `spun`
// (core/playback-runtime.ts, applyTimelineRotation): the rear extrusion is shifted aside by one
// and left turned. Configure reads the rest state, never a per-channel latch, so this mesh must
// come back to `baseQuat` exactly like a screwed one.
function timelineRotatedMesh(cellVi: number,seat: [number,number,number]){
  const m=mesh(cellVi,seat);
  m.userData.spun=false;
  m.userData.timelineRotated=true;
  return m;
}

const selected=mesh(1,[1,2,3]);
const turned=timelineRotatedMesh(1,[16,17,18]);
const excluded=mesh(1,[4,5,6]);
const nestedExcluded=mesh(1,[10,11,12]);
const unselected=mesh(0,[7,8,9]);
const narrationDuplicate=mesh(1,[13,14,15]);
const cell=new THREE.Group();
cell.quaternion.setFromAxisAngle(new THREE.Vector3(0,0,1),0.7);

test('Configure restores the canonical assembled state',()=>{
  setModel('cells', [{group:cell}] as unknown as typeof MODEL_STATE.cells);   // no root: Configure reads the group only
  setModel('registry', new Map(registryEntries([
    ['selected',{members:new Set([0,1]),meshes:[selected]}],
    ['turned',{members:new Set([0,1]),meshes:[turned]}],
    ['excluded',{members:new Set([1]),meshes:[excluded]}],
    ['nestedExcluded',{members:new Set([1]),meshes:[nestedExcluded]}],
    ['unselected',{members:new Set([0]),meshes:[unselected]}],
    ['tmpdup|narration',{members:new Set([1]),meshes:[narrationDuplicate],narrationOnly:true,narrationStageId:'assembly-stage'}]
  ])));
  setSequence('SEQ', {
    groups:[
      {id:'focusEffective',cfgExclude:true},
      {id:'supplementary-child',parent:'focusEffective'}
    ],
    // A null home is the authored document's "no group" (core/state-authored.ts roleGroup), which the
    // hydrated sequence type does not declare. Configure reads it as no home, so the stand-in keeps it.
    roleGroup:{selected:null,turned:null,excluded:'focusEffective',nestedExcluded:'supplementary-child',unselected:null} as Record<string,string|null> as Record<string,string>,
    steps:[]
  });
  setModel('BUILD', partialBuild({variants:new Set([1])}));
  setCursor('previewVariant', null);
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
  assert.equal(nestedExcluded.visible,false,'Configure inherits cfgExclude through nested groups');
  assert.deepEqual(nestedExcluded.position.toArray(),[10,11,12],'nested supplementary geometry is canonical before it can be shown later');
  assert.equal(unselected.visible,false,'Configure hides geometry outside the selected build');
  assert.equal(narrationDuplicate.visible,false,'Configure never exposes stage-local narration duplicates');
  assert.deepEqual(cell.quaternion.toArray(),new THREE.Quaternion().toArray(),'Configure removes step-authored cell orientation');
  assert.ok(ST.needsRender>=2,'Configure requests a render after restoring canonical state');
});

test('Configure drops step face highlights and keeps face appearances',()=>{
  // A tapping/preparation step paints faces red. Configure is the assembled
  // product: those step highlights must not ride in with the part, while the
  // permanent face APPEARANCE of the same part must survive (tapped mounts
  // are the observed case).
  const tapGeometry=new THREE.BufferGeometry();
  tapGeometry.setAttribute('position',new THREE.Float32BufferAttribute([
    0,0,0, 1,0,0, 1,1,0,
    0,0,0, 1,1,0, 0,1,0
  ],3));
  const prepared=new THREE.Mesh(tapGeometry,new THREE.MeshStandardMaterial());
  prepared.userData.cellVi=1;
  prepared.userData.geometryMeshIndex=0;
  prepared.userData.seat=new THREE.Vector3(5,6,7);
  prepared.position.set(60,60,60);
  MODEL_STATE.registry.set('prepared',{members:new Set([1]),meshes:[prepared],geomId:'geo_tap'});
  setModel('FACE_GROUPS', {format:'monolith-face-groups-v1',groups:{
    fg_geo_tap_0:{geometry:'geo_tap',mesh:0,faces:[0],appearance:'n:mirror'}
  }});
  setSurfaces('configOn', false);
  const tappingStep={faceHighlights:[{target:'prepared',geometry:'geo_tap',faces:[1],color:'#ff2d20'}]};
  assert.equal(syncFaceHighlights(tappingStep,1,MODEL_STATE.registry).length,1,'the preparation step paints its tapping face');
  assert.equal(syncFaceAppearances(MODEL_STATE.registry,SEQUENCE_STATE.SEQ).length,1,'the part also carries a permanent face appearance');
  const overlaysOf=(kind:string)=>prepared.children.filter(child=>child.userData&&child.userData[kind]);
  assert.equal(overlaysOf('faceHighlightOverlay').length,1,'the step highlight overlay is attached before Configure');
  assert.equal(overlaysOf('faceAppearanceOverlay').length,1,'the appearance overlay is attached before Configure');

  applyCanonicalConfigureState();

  assert.equal(overlaysOf('faceHighlightOverlay').length,0,'Configure never inherits a preparation step face highlight');
  assert.equal(must(prepared.userData.faceHighlightOverlays,'the highlight overlay list').length,0,'the leaked highlight overlay is disposed, not merely detached');
  assert.equal(overlaysOf('faceAppearanceOverlay').length,1,'Configure keeps permanent face appearances');
  assert.equal(syncFaceHighlights(tappingStep,1,MODEL_STATE.registry).length,1,'leaving Configure restores the current step highlights');
  MODEL_STATE.registry.delete('prepared');
  // The state type has no empty catalog value, and the cleanup has always put null back.
  Reflect.set(MODEL_STATE,'FACE_GROUPS',null);
});

test('every playback path preserves canonical Configure state',()=>{
  for(const apply of [
    ()=>applyConsumerState(99,0.5),
    ()=>applyConsumerMotionJobs(99,[{keys:['selected']}] as Parameters<typeof applyConsumerMotionJobs>[1]),
    ()=>renderTransition({} as Parameters<typeof renderTransition>[0],0.5)
  ]){
    selected.position.set(20,30,40);
    turned.quaternion.setFromAxisAngle(new THREE.Vector3(0,1,0),1);
    turned.userData.timelineRotated=true;
    cell.quaternion.setFromAxisAngle(new THREE.Vector3(0,1,0),0.5);
    setSurfaces('configOn', true);
    assert.doesNotThrow(apply,'Configure guard does not evaluate missing step or transition data');
    assert.deepEqual(selected.position.toArray(),[1,2,3],'every playback path preserves canonical Configure geometry');
    assert.deepEqual(turned.quaternion.toArray(),must(turned.userData.baseQuat,'the turned base rotation').toArray(),'every playback path resolves the assembled rest orientation of a step-rotated part');
    assert.deepEqual(cell.quaternion.toArray(),new THREE.Quaternion().toArray(),'every playback path preserves canonical Configure orientation');
  }
});

test('tab exclusions',()=>{
  // Tab exclusions use the same inherited supplementary-group law. They do not
  // replace permanent exclusions or touch the selected build.
  setProject('projKey', 'tab-test');
  must(SEQUENCE_STATE.SEQ,'the sequence').groups.push({id:'tab-parent',cfgExcludeTabs:['motion']},{id:'tab-child',parent:'tab-parent'});
  must(MODEL_STATE.registry.get('selected'),'the selected registry entry').generatedGroup='tab-child';
  setSequence('seqRev', (SEQUENCE_STATE.seqRev||0)+1);
  const buildBefore=MODEL_STATE.BUILD;
  setConfiguration('cfgPreviewTab', {'tab-test':'motion'});
  applyCanonicalConfigureState();
  assert.equal(selected.visible,false,'generated parts inherit their group tab exclusion');
  assert.equal(excluded.visible,false,'global exclusions still apply');
  setConfiguration('cfgPreviewTab', {'tab-test':'doors'});
  applyCanonicalConfigureState();
  assert.equal(selected.visible,true,'the later tab restores the part');
  assert.equal(excluded.visible,false,'a later tab never overrides a global exclusion');
  assert.equal(MODEL_STATE.BUILD,buildBefore,'tab visibility never edits the build');
  must(SEQUENCE_STATE.SEQ,'the sequence').roleGroup.selected='focusEffective';
nextSeqRev();
  applyCanonicalConfigureState();
  assert.equal(selected.visible,false,'authored membership overrides a generated default');
});
