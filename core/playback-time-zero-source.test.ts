import { test } from 'node:test';
import assert from 'node:assert/strict';
import { must } from './checked.js';

globalThis.location=({search:'',pathname:'/builder.html'}) as unknown as Location;

const THREE=await import('three');
const {ST}=await import('./state.js');
const {MODEL_STATE,setModel}=await import('./state-model.js');
const {SEQUENCE_STATE,setSequence}=await import('./state-sequence.js');
const {setSurfaces}=await import('./state-surfaces.js');
const {setMatrix}=await import('./state-matrix.js');
const {setPlayer}=await import('./state-player.js');
const {indexOccurrenceSlots}=await import('./instance.js');
const {hydrateTimelineRuntime}=await import('./stage-timeline.js');
const {applyConsumerState}=await import('./consumer-player.js');
type TimelineSequence=import('./stage-timeline.js').TimelineSequence;

// A beam (two meshes) and its cargo, prepared in place, then installed whole by translations that start with their step
// and carry no rotation: the Builder moves every mesh from the approach, as the timeline samples it.
const keys=['occ|beam','occ|cargo'];
const state=(y: number)=>({visible:keys,pose:Object.fromEntries(keys.map(k=>[k,[0,y,0]])),rotation:{},rotationPivot:{}});
const move=(key: string,from: number,to: number)=>({id:key,target:key,channel:'translation',startMs:0,durationMs:500,from:[0,from,0],to:[0,to,0]});
const segment=(key: string,tracks: unknown[])=>({kind:'step',stepKey:key,durationMs:500,bridgeBefore:{kind:'bridge',durationMs:500,visibility:{reveal:keys,hide:[]},tracks:[]},tracks,visibility:{reveal:[],hide:[]},behaviors:{}});
const sequence=(mode: 'reader'|'authoring'): TimelineSequence=>{
  const seq={timelineVersion:1,groups:[],roleGroup:{},stageOrder:['chapter'],steps:[{key:'prep',id:'prep',stageId:'chapter'},{key:'install',id:'install',stageId:'chapter'}],
    stageTimelines:{chapter:{version:1,id:'chapter',label:'Chapter',initial:state(-20),segments:[segment('prep',keys.map(k=>move(k,-20,0))),segment('install',keys.map(k=>move(k,-160,0)))]}}} as unknown as TimelineSequence;
  hydrateTimelineRuntime(seq,{mode});
  return seq;
};
const boot=(seq: TimelineSequence): void=>{
  ST.spreadRoot=new THREE.Group();ST._ucM4=new THREE.Matrix4();ST._logicalBuildPaths=null;ST.fitPass=true;
  setSurfaces('configOn',false);setSurfaces('introScene',false);setMatrix('MAT',null);setPlayer('unison',null);
  const registry=new Map(keys.map((key,index)=>[key,{name:key,vi:0,members:new Set([0]),meshes:Array.from({length:index===0?2:1},(_,i)=>{
    const mesh=new THREE.Mesh(new THREE.BoxGeometry(1,1,1),new THREE.MeshBasicMaterial());
    mesh.userData['cellVi']=0;mesh.userData['geometryMeshIndex']=i;mesh.userData['seat']=new THREE.Vector3(index*10+i,2,3);
    ST.spreadRoot?.add(mesh);return mesh;
  })}]));
  setModel('registry',registry as never);setModel('variants',[{vi:0,vkey:'test',label:'test'}] as never);setModel('BUILD',{variants:new Set([0]),keep:new Set(keys),config:{}} as never);setModel('VIEW_BUILD',null);
  setSequence('SEQ',seq as never);setSequence('seqRev',(SEQUENCE_STATE.seqRev||0)+1);indexOccurrenceSlots(must(MODEL_STATE.registry,'registry'));
};

test('the Builder moves a unit prepared in place from its approach, forward, back and on the same cached step',()=>{
  for(const mode of ['reader','authoring'] as const){
    boot(sequence(mode));
    for(const [progress,y] of [[0,-160],[.5,-80],[1,0],[.5,-80],[0,-160],[1,0]] as const){
      const plan=must(applyConsumerState(1,progress),'the render plan');
      assert.equal(plan.records.length,3,mode);
      assert.equal(plan.dynamicRecords.length,3,`${mode}: every mesh of the unit moves`);
      for(const record of plan.records){
        assert.equal(record.scheduled,false);assert.equal(record.rotates,false);
        assert.deepEqual(record.mesh.position.clone().sub(must(record.seat,'seat')).toArray(),[0,y,0],`${mode} at ${progress}`);
      }
    }
  }
});

test('a part that starts its stage turned is drawn turned, with no track and no frame of its own',()=>{
  const seq=sequence('authoring'), chapter=must(seq.stageTimelines?.['chapter'],'the chapter');
  const quarter=[0,0,Math.SQRT1_2,Math.SQRT1_2], pivot=[10,2,3];
  chapter.initial.rotation['occ|cargo']=quarter;
  chapter.initial.rotationPivot['occ|cargo']=pivot;
  for(const segment of chapter.segments)segment.tracks=segment.tracks.filter(t=>t.target==='occ|beam');
  chapter.initial.pose['occ|cargo']=[0,5,0];
  hydrateTimelineRuntime(seq,{mode:'authoring'});
  boot(seq);
  for(const step of [0,1,0])for(const progress of [0,.5,1]){
    const plan=must(applyConsumerState(step,progress),'the render plan'), cargo=must(plan.records.find(r=>r.key==='occ|cargo'),'the cargo');
    assert.equal(plan.dynamicRecords.some(r=>r.key==='occ|cargo'),false);
    cargo.mesh.quaternion.toArray().forEach((v,i)=>{assert.ok(Math.abs(v-(quarter[i]??0))<1e-9);});
    cargo.mesh.position.toArray().forEach((v,i)=>{assert.ok(Math.abs(v-([10,7,3][i]??0))<1e-9);});
  }
});
