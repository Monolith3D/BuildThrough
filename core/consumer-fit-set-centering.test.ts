import { test } from 'node:test';
import assert from 'node:assert/strict';
import { at, must } from './checked.js';

// Deliberately partial: the flag readers touch only `search` and `pathname`.
globalThis.location=(({search:'',pathname:'/studio.html'} as unknown) as Location);
const THREE=await import('three');
const { ST }=await import('./state.js');
const { setCursor }=await import('./state-cursor.js');
const { setSurfaces }=await import('./state-surfaces.js');
const {SEQUENCE_STATE,setSequence,nextSeqRev}=await import('./state-sequence.js');
const { setModel }=await import('./state-model.js');
const { fitSamples, inFocus }=await import('./consumer-fit.js');

test('a live fit frames only the members of the named step set', () => {
  const root=new THREE.Group();
  function meshAt(x:number){
    const mesh=new THREE.Mesh(new THREE.BoxGeometry(2,2,2),new THREE.MeshBasicMaterial());
    mesh.position.x=x;
    root.add(mesh);
    return mesh;
  }
  const contextMesh=meshAt(-20), subjectMesh=meshAt(20);
  setModel('registry', new Map([
    ['occ|context',{members:new Set(),meshes:[contextMesh]}],
    ['occ|subject',{members:new Set(),meshes:[subjectMesh]}],
  ]));
  ST.spreadRoot=root;
  setCursor('previewVariant', null);
  setModel('VIEW_BUILD', null);
  setModel('BUILD', null);
  setSurfaces('configOn', false);
  setCursor('cur', 99);
  setCursor('t', 1);
  setSequence('seqRev', 1);
  const seq: import('./stage-timeline.js').TimelineSequence={
    timelineVersion:1,stageOrder:['stage-demo'],
    groups:[],roleGroup:{},
    steps:[{key:'stage-demo_s01',id:'demo',stageId:'stage-demo',focus:['set|subject']}],
    stageTimelines:{
      'stage-demo':{
        version:1,id:'stage-demo',label:'Demo',
        initial:{visible:[],pose:{},rotation:{},rotationPivot:{}},
        segments:[{
          kind:'step',
          stepKey:'stage-demo_s01',
          durationMs:500,
          sets:[{id:'subject',name:'Subject',members:['occ|subject']}],
          visibility:{reveal:[],hide:[]},
          tracks:[],
          behaviors:{},
          focusEffective:[],
          bridgeBefore:{kind:'bridge',durationMs:500,visibility:{reveal:[],hide:[]},tracks:[]},
        }],
      },
    },
  };
  setSequence('SEQ', seq);

  const sampled=fitSamples((_entry,key)=>inFocus(key,0));
  assert.equal(sampled.pts.length,24,'the fit keeps only the one box the focus names');
  assert.ok(sampled.box.min.x>18&&sampled.box.max.x<22,'a live fit pass frames every member expanded from the owning step set token, and nothing else');
});

// An empty focus is the blanket: everything visible frames again, which is the
// only case where an unnamed part reaches the fit.
test('an empty focus is the blanket', () => {
  at(must(SEQUENCE_STATE.SEQ,'sequence').steps,0).focus=[];
  nextSeqRev();
  const blanket=fitSamples((_entry,key)=>inFocus(key,0));
  assert.equal(blanket.pts.length,48,'an empty focus frames everything visible');
  assert.ok(blanket.box.min.x<-18&&blanket.box.max.x>18,'the blanket frame spans the context as well as the subject');
});
