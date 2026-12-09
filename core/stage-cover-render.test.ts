// Stage cover render seam. A stage cover keeps
// the chosen step's visibility but carries its OWN camera and its OWN centering
// exclusions. ST.coverRender is the single switch that makes the shared
// resolvers read those values, so this test drives the switch directly and
// checks both sides of it at the same step index.
import { test } from 'node:test';
import assert from 'node:assert/strict';

globalThis.location=({search:'',pathname:'/studio.html'}) as unknown as Location;
const THREE=await import('three');
const { ST }=await import('./state.js');
const { setOrient }=await import('./state-orient.js');
const { setCursor }=await import('./state-cursor.js');
const { setSurfaces }=await import('./state-surfaces.js');
const { setSequence }=await import('./state-sequence.js');
const { setModel }=await import('./state-model.js');
const { effectiveViewAt, savedZoom }=await import('./camera-fit.js');
const { inFocus }=await import('./consumer-fit.js');

const stepView={r:[0,0,0,1],f:0,z:1};
const coverView={r:[0,0,0,1],f:0,z:2.25};

test('playback resolution is untouched by the presence of a cover',()=>{
  const root=new THREE.Group();
  function meshAt(x: number){
    const mesh=new THREE.Mesh(new THREE.BoxGeometry(2,2,2),new THREE.MeshBasicMaterial());
    mesh.position.x=x; root.add(mesh); return mesh;
  }
  setModel('registry', new Map([
    ['occ|step_only',{members:new Set(),meshes:[meshAt(-20)]}],
    ['occ|cover_only',{members:new Set(),meshes:[meshAt(20)]}],
  ]));
  ST.spreadRoot=root;
  setCursor('previewVariant', null); setModel('VIEW_BUILD', null); setModel('BUILD', null); setSurfaces('configOn', false);
  setCursor('cur', 0); setCursor('t', 1); setSequence('seqRev', 1); setOrient('orienting', null); ST.coverRender=false;

  setSequence('SEQ', {
    groups:[],roleGroup:{},
    steps:[
      {key:'stage-demo_s01',id:'demo',stageId:'stage-demo',isStageThumbnail:true,
        views:{0:stepView},focus:['occ|step_only'],
        cover:{views:{0:coverView},focus:['occ|cover_only']}},
      {key:'stage-demo_s02',id:'plain',stageId:'stage-demo',isStageThumbnail:true},
    ],
    stageTimelines:{'stage-demo':{segments:[
      {stepKey:'stage-demo_s01',sets:[],tracks:[],bridgeBefore:{tracks:[]}},
      {stepKey:'stage-demo_s02',sets:[],tracks:[],bridgeBefore:{tracks:[]}},
    ]}},
  } as unknown as import('./state-sequence.js').SequenceFields['SEQ']);

  // Playback resolution is untouched by the presence of a cover.
  assert.deepEqual(effectiveViewAt(0,0),stepView,'without the flag the step resolves its own playback camera');
  assert.equal(savedZoom(0,0),1,'playback zoom comes from the step view');
  assert.equal(inFocus('occ|step_only',0),true,'playback framing uses the step focus');
  assert.equal(inFocus('occ|cover_only',0),false,'playback framing ignores the cover focus');
});

test('with the flag the cover resolves its own camera and focus',()=>{
  ST.coverRender=true;
  assert.deepEqual(effectiveViewAt(0,0),coverView,'with the flag the cover resolves its own camera');
  assert.equal(savedZoom(0,0),2.25,'the cover carries its own zoom');
  assert.equal(inFocus('occ|cover_only',0),true,'cover framing uses the cover focus');
  assert.equal(inFocus('occ|step_only',0),false,'cover framing drops the step focus it replaced');
});

test('a cover with no own values follows its step',()=>{
  // A cover with no own values follows the step it is tied to, and never the
  // neighbouring step's cover.
  assert.deepEqual(effectiveViewAt(1,0),stepView,'a cover with no own view follows its step, which inherits inside the stage');
  assert.equal(inFocus('occ|step_only',1),true,'a cover with no own list follows the step framing');
  assert.equal(inFocus('occ|cover_only',1),false,'a cover never picks up the previous step cover focus');
  ST.coverRender=false;
});
