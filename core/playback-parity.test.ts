import { test } from 'node:test';
import assert from 'node:assert/strict';
import { at, must } from './checked.js';

globalThis.location=({search:'',pathname:'/studio.html'}) as unknown as Location;

const THREE=await import('three');
const {ST}=await import('./state.js');
const {setPlayer}=await import('./state-player.js');
const {setCursor}=await import('./state-cursor.js');
const {setSurfaces}=await import('./state-surfaces.js');
const {setAuthored}=await import('./state-authored.js');
const {setMatrix}=await import('./state-matrix.js');
const {SEQUENCE_STATE,setSequence}=await import('./state-sequence.js');
// The loaded sequence, read where the test expects it present (the owner types it nullable).
const loadedSeq=()=>must(SEQUENCE_STATE.SEQ,'the loaded sequence');
const {MODEL_STATE,setModel}=await import('./state-model.js');
const { partialBuild }=await import('./state-doubles.support.ts');
const {indexOccurrenceSlots}=await import('./instance.js');
const {hydrateTimelineRuntime,timelineRecord}=await import('./stage-timeline.js');
const {applyConsumerState,consumerStepTiming}=await import('./consumer-player.js');
const {playbackSubstepUnits}=await import('./playback-units.js');

// The playback environment every case below shares: the state, camera and surface switches the Builder
// player reads. Each case installs its own registry, scene and sequence.
setModel('VIEW_BUILD', null);
setMatrix('MAT', null);
setSequence('seqRev', 1);
// The state type declares the cache as always present, but playback creates it on first use, so it is cleared through Reflect.
Reflect.set(ST,'_aoCache',undefined);
ST._logicalBuildPaths=null;
ST._ucM4=new THREE.Matrix4();
setAuthored('AUTHORED', {} as import('./state-authored.js').AuthoredFields['AUTHORED']);
setSurfaces('configOn', false);
ST.fitPass=false;
setPlayer('unison', null);
ST.camera=new THREE.PerspectiveCamera(35,16/9,0.1,1000);
ST.camera.position.set(0,0,100);
// Camera stand-ins: the step camera reads the orbit target and the canvas size only.
ST.controls={target:new THREE.Vector3()} as unknown as typeof ST.controls;
ST.canvas={clientWidth:1920,clientHeight:1080} as unknown as typeof ST.canvas;

test('configured magazines load a row-specific clamp before its screw through the real Builder player',()=>{
  const rows=[['occ|z_clamp_a','occ|a_screw_a'],['occ|a_clamp_b','occ|z_screw_b']] as const;
  const scene=new THREE.Group();
  const entries=rows.flatMap((row,vi)=>row.map((key,i):[string,import('./state.js').BuilderRegistryEntry]=>{
    const mesh=new THREE.Mesh(new THREE.BoxGeometry(4,4,4),new THREE.MeshBasicMaterial());
    mesh.userData.seat=new THREE.Vector3(); mesh.userData.cellVi=vi; scene.add(mesh);
    return [key,{geomId:i?'screw':'clamp',c:[0,0,0],name:i?'Screw':'Clamp',meshes:[mesh],members:new Set([vi]),vi}];
  }));
  setModel('registry',new Map(entries));
  setModel('variants',[{vi:0,vkey:'A',label:'A'},{vi:1,vkey:'B',label:'B'}]);
  setModel('VIEW_BUILD',null);
  setMatrix('MAT',null);
  ST.spreadRoot=scene; ST._logicalBuildPaths=null;
  const tracks=rows.flatMap((row,vi)=>row.map((target,i)=>({id:`load_${vi}_${i}`,target,channel:'translation' as const,set:`magazine_${vi}`,xf:`load_${vi}`,startMs:0,durationMs:500,from:[0,0,20],to:[0,0,0],behaviors:{magazine:true,manualOrder:true,staggerMs:500,spreadMm:0,participantOrder:[...row],...(i?{screwIn:true}:{})}})));
  setSequence('SEQ',hydrateTimelineRuntime({
    timelineVersion:1,groups:[],roleGroup:{},steps:[{key:'load',stageId:'stage',title:'Load the clamp and screw'}],stageOrder:['stage'],
    stageTimelines:{stage:{
      id:'stage',label:'Load',version:1,initial:{visible:[],pose:{},rotation:{},rotationPivot:{}},
      segments:[{kind:'step',stepKey:'load',durationMs:500,
        bridgeBefore:{kind:'bridge',durationMs:0,tracks:[],visibility:{reveal:entries.map(([key])=>key),hide:[]}},
        tracks,visibility:{reveal:[],hide:[]},behaviors:{},focusEffective:[]}],
    }},
  }));
  indexOccurrenceSlots(MODEL_STATE.registry);
  assert.equal(MODEL_STATE.OCCURRENCE_SLOT_REP.get(rows[0][0]),rows[1][0],'the clamp representative belongs to the other row');
  assert.equal(MODEL_STATE.OCCURRENCE_SLOT_REP.get(rows[1][1]),rows[0][1],'the screw representative belongs to the other row');
  for(const [vi,row] of rows.entries()) {
    setCursor('previewVariant',vi);
    setModel('BUILD',partialBuild({variants:new Set([vi]),keep:new Set(row)}));
    setSequence('seqRev',SEQUENCE_STATE.seqRev+1);
    const parts=must(consumerStepTiming(0).cellPlan(vi)?.parts,`row ${vi} parts`);
    assert.equal(consumerStepTiming(0).span,1000,'two complete 500 ms slots in one operation');
    const record=must(timelineRecord(loadedSeq(),0),'the magazine record');
    assert.ok(row.every(key=>record.bridgeFinish.visible.includes(key)),'both selected members arrive before motion');
    assert.ok(parts[row[0]]&&parts[row[1]],`row ${vi} has both magazine members: ${JSON.stringify(parts)}`);
    assert.equal(parts[row[0]]!.start,0);
    assert.equal(parts[row[1]]!.start,500);
    const z=(key:string)=>MODEL_STATE.registry.get(key)!.meshes[0]!.position.z;
    applyConsumerState(0,.25);
    assert.ok(row.every(key=>MODEL_STATE.registry.get(key)!.meshes[0]!.visible),'waiting hardware stays visible');
    assert.ok(z(row[0])>0&&z(row[0])<20,'the clamp is moving during the first beat');
    assert.equal(z(row[1]),20,'the screw waits while the clamp loads');
    applyConsumerState(0,.75);
    assert.equal(z(row[0]),0,'the clamp is seated before the screw moves');
    assert.ok(z(row[1])>0&&z(row[1])<20,'the screw moves during the second beat');
    // Replay, reverse scrubbing and a direct animation-off landing keep the held hardware visible.
    for(const progress of [1,.5,0,.25,.5,.75,1]) {
      applyConsumerState(0,progress);
      assert.ok(row.every(key=>MODEL_STATE.registry.get(key)!.meshes[0]!.visible));
    }
  }
});

test('a staggered part turns and moves in its own slot: the next part waits still until it is seated',()=>{
  // Two clips of one train, each its own set with a turn and a move of the same 500 ms beat (the joins compiler's
  // coupled turn, as a guide fits a corner's clips). The second clip's slot starts when the first clip is seated.
  const clips=['occ|clip_a','occ|clip_b'] as const;
  const scene=new THREE.Group();
  const entries=clips.map((key,i):[string,import('./state.js').BuilderRegistryEntry]=>{
    const mesh=new THREE.Mesh(new THREE.BoxGeometry(4,4,4),new THREE.MeshBasicMaterial());
    mesh.userData.seat=new THREE.Vector3(i*30,0,0); mesh.userData.cellVi=0; scene.add(mesh);
    return [key,{geomId:'clip',c:[i*30,0,0],name:'Clip',meshes:[mesh],members:new Set([0]),vi:0}];
  });
  setModel('registry',new Map(entries));
  setModel('variants',[{vi:0,vkey:'A',label:'A'}]);
  setModel('VIEW_BUILD',null);
  setMatrix('MAT',null);
  ST.spreadRoot=scene; ST._logicalBuildPaths=null;
  const tilted=[0,-0.21644,0,0.976296];
  const tracks=clips.flatMap((target,i)=>[
    {id:`r_${i}`,target,channel:'rotation' as const,set:`mv_${i}`,xf:'xf_clips',startMs:0,durationMs:500,from:tilted,to:[0,0,0,1],pivot:[i*30-1,0,2],behaviors:{staggerMs:500}},
    {id:`t_${i}`,target,channel:'translation' as const,set:`mv_${i}`,xf:'xf_clips',startMs:0,durationMs:500,from:[18,0,0],to:[0,0,0],behaviors:{staggerMs:500}},
  ]);
  setSequence('SEQ',hydrateTimelineRuntime({
    timelineVersion:1,groups:[],roleGroup:{},steps:[{key:'clips',stageId:'stage',title:'Fit the clips'}],stageOrder:['stage'],
    stageTimelines:{stage:{
      id:'stage',label:'Clips',version:1,initial:{visible:[],pose:{},rotation:{},rotationPivot:{}},
      segments:[{kind:'step',stepKey:'clips',durationMs:500,
        bridgeBefore:{kind:'bridge',durationMs:500,tracks:[],visibility:{reveal:[...clips],hide:[]}},
        tracks,visibility:{reveal:[],hide:[]},behaviors:{},focusEffective:[]}],
    }},
  }));
  indexOccurrenceSlots(MODEL_STATE.registry);
  setCursor('previewVariant',0);
  setModel('BUILD',partialBuild({variants:new Set([0]),keep:new Set(clips)}));
  setSequence('seqRev',SEQUENCE_STATE.seqRev+1);
  const parts=must(consumerStepTiming(0).cellPlan(0)?.parts,'the clip parts');
  assert.equal(consumerStepTiming(0).span,1000,'two clips, one 500 ms slot each');
  assert.deepEqual(clips.map(key=>[must(parts[key],key).slot,must(parts[key],key).start]),[[0,0],[1,500]],'one slot per clip');
  const pose=(key:string)=>{ const mesh=must(must(MODEL_STATE.registry.get(key),key).meshes[0],'mesh'); return [...mesh.position.toArray(),...mesh.quaternion.toArray()]; };
  const same=(a:number[],b:number[])=>a.every((value,i)=>Math.abs(value-at(b,i))<1e-9);
  applyConsumerState(0,0);
  const waiting=pose(clips[1]), startA=pose(clips[0]);
  applyConsumerState(0,1);
  const seatedA=pose(clips[0]), seatedB=pose(clips[1]);
  for(const progress of [0.1,0.25,0.4,0.5]){
    applyConsumerState(0,progress);
    assert.ok(progress===0.5?same(pose(clips[0]),seatedA):!same(pose(clips[0]),startA)&&!same(pose(clips[0]),seatedA),`the first clip turns and moves at ${progress*1000} ms`);
    assert.ok(same(pose(clips[1]),waiting),`the second clip waits still, turned at its start, at ${progress*1000} ms`);
  }
  for(const progress of [0.6,0.75,0.9]){
    applyConsumerState(0,progress);
    assert.ok(same(pose(clips[0]),seatedA),`the first clip stays seated at ${progress*1000} ms`);
    const quaternion=pose(clips[1]).slice(3);
    assert.ok(!same(quaternion,waiting.slice(3))&&!same(quaternion,seatedB.slice(3)),`the second clip turns in its own slot at ${progress*1000} ms`);
  }
});

/** Two parts of one staggered train, each with `legs` (tracks of its own set), on a 1000 ms segment, configured. */
function staggeredLegs(name:string,legs:(target:string,i:number)=>Record<string,unknown>[]){
  const parts=[`occ|${name}_a`,`occ|${name}_b`] as const;
  const scene=new THREE.Group();
  const entries=parts.map((key,i):[string,import('./state.js').BuilderRegistryEntry]=>{
    const mesh=new THREE.Mesh(new THREE.BoxGeometry(4,4,4),new THREE.MeshBasicMaterial());
    mesh.userData.seat=new THREE.Vector3(i*30,0,0); mesh.userData.cellVi=0; scene.add(mesh);
    return [key,{geomId:name,c:[i*30,0,0],name,meshes:[mesh],members:new Set([0]),vi:0}];
  });
  setModel('registry',new Map(entries));
  setModel('variants',[{vi:0,vkey:'A',label:'A'}]);
  setModel('VIEW_BUILD',null);
  setMatrix('MAT',null);
  ST.spreadRoot=scene; ST._logicalBuildPaths=null;
  const tracks=parts.flatMap((target,i)=>legs(target,i).map(track=>({...track,target,set:`mv_${i}`,xf:`xf_${name}`,behaviors:{staggerMs:500}})));
  setSequence('SEQ',hydrateTimelineRuntime({
    timelineVersion:1,groups:[],roleGroup:{},steps:[{key:name,stageId:'stage',title:'Fit the parts'}],stageOrder:['stage'],
    stageTimelines:{stage:{
      id:'stage',label:'Legs',version:1,initial:{visible:[],pose:{},rotation:{},rotationPivot:{}},
      segments:[{kind:'step',stepKey:name,durationMs:1000,
        bridgeBefore:{kind:'bridge',durationMs:500,tracks:[],visibility:{reveal:[...parts],hide:[]}},
        tracks,visibility:{reveal:[],hide:[]},behaviors:{},focusEffective:[]}],
    }},
  } as unknown as Parameters<typeof hydrateTimelineRuntime>[0]));
  indexOccurrenceSlots(MODEL_STATE.registry);
  setCursor('previewVariant',0);
  setModel('BUILD',partialBuild({variants:new Set([0]),keep:new Set(parts)}));
  setSequence('seqRev',SEQUENCE_STATE.seqRev+1);
  return parts;
}

test('a staggered held turn whose pivot changes later in the step moves its part only in its own slot',()=>{
  const tilted=[0.258819,0,0,0.965926];
  const parts=staggeredLegs('pivot',(_target,i)=>[
    {id:`t_${i}`,channel:'translation',startMs:0,durationMs:500,from:[0,0,20],to:[0,0,0]},
    {id:`h_${i}`,channel:'rotation',startMs:0,durationMs:500,from:tilted,to:tilted,pivot:[i*30,0,0]},
    {id:`p_${i}`,channel:'rotation',startMs:500,durationMs:500,from:tilted,to:tilted,pivot:[i*30,0,10]},
  ]);
  const plan=must(consumerStepTiming(0).cellPlan(0)?.parts,'the part plans');
  assert.deepEqual(parts.map(key=>must(plan[key],key).start),[0,1000],'the pivot change is the first part\'s motion: the second slot waits for it');
  assert.equal(consumerStepTiming(0).span,2000);
  const position=(key:string)=>must(must(MODEL_STATE.registry.get(key),key).meshes[0],'mesh').position.toArray();
  applyConsumerState(0,0);
  const waiting=position(parts[1]);
  applyConsumerState(0,0.3);
  assert.deepEqual(position(parts[1]),waiting,'the first part\'s pivot change at 500 ms does not move the second part');
  applyConsumerState(0,1);
  const end=position(parts[1]);
  applyConsumerState(0,0.78);
  assert.deepEqual(position(parts[1]),end,'from 500 ms into its slot the second part holds its turn about its second pivot');
  applyConsumerState(0,0.745);
  const before=position(parts[1]);
  assert.ok(Math.hypot(...before.map((value,i)=>value-at(end,i)))>1,'just before that it is still about its first pivot');
  setCursor('previewVariant',null);
});

test('a staggered part of several legs holds its slot until its last leg ends, and the step lasts every slot',()=>{
  // Each part is lowered (0-500 ms), then turned in (500-1000 ms): two legs of one 1000 ms segment, staggered 500 ms.
  // The second part's slot starts when the first is seated, and the step ends when the second is seated too.
  const parts=['occ|leg_a','occ|leg_b'] as const;
  const scene=new THREE.Group();
  const entries=parts.map((key,i):[string,import('./state.js').BuilderRegistryEntry]=>{
    const mesh=new THREE.Mesh(new THREE.BoxGeometry(4,4,4),new THREE.MeshBasicMaterial());
    mesh.userData.seat=new THREE.Vector3(i*30,0,0); mesh.userData.cellVi=0; scene.add(mesh);
    return [key,{geomId:'leg',c:[i*30,0,0],name:'Leg',meshes:[mesh],members:new Set([0]),vi:0}];
  });
  setModel('registry',new Map(entries));
  setModel('variants',[{vi:0,vkey:'A',label:'A'}]);
  setModel('VIEW_BUILD',null);
  setMatrix('MAT',null);
  ST.spreadRoot=scene; ST._logicalBuildPaths=null;
  const tilted=[0.258819,0,0,0.965926];
  const tracks=parts.flatMap((target,i)=>[
    {id:`t_${i}`,target,channel:'translation' as const,set:`mv_${i}`,xf:'xf_legs',startMs:0,durationMs:500,from:[0,0,20],to:[0,0,0],behaviors:{staggerMs:500}},
    {id:`r_${i}`,target,channel:'rotation' as const,set:`mv_${i}`,xf:'xf_legs',startMs:500,durationMs:500,from:tilted,to:[0,0,0,1],pivot:[i*30,0,0],behaviors:{staggerMs:500}},
  ]);
  setSequence('SEQ',hydrateTimelineRuntime({
    timelineVersion:1,groups:[],roleGroup:{},steps:[{key:'legs',stageId:'stage',title:'Fit the parts'}],stageOrder:['stage'],
    stageTimelines:{stage:{
      id:'stage',label:'Legs',version:1,initial:{visible:[],pose:{},rotation:{},rotationPivot:{}},
      segments:[{kind:'step',stepKey:'legs',durationMs:1000,
        bridgeBefore:{kind:'bridge',durationMs:500,tracks:[],visibility:{reveal:[...parts],hide:[]}},
        tracks,visibility:{reveal:[],hide:[]},behaviors:{},focusEffective:[]}],
    }},
  }));
  indexOccurrenceSlots(MODEL_STATE.registry);
  setCursor('previewVariant',0);
  setModel('BUILD',partialBuild({variants:new Set([0]),keep:new Set(parts)}));
  setSequence('seqRev',SEQUENCE_STATE.seqRev+1);
  const plan=must(consumerStepTiming(0).cellPlan(0)?.parts,'the part plans');
  assert.deepEqual(parts.map(key=>[must(plan[key],key).slot,must(plan[key],key).start]),[[0,0],[1,1000]],'the second slot starts when the first part is seated');
  assert.equal(consumerStepTiming(0).span,2000,'the step lasts both parts\' whole motion');
  const pose=(key:string)=>{ const mesh=must(must(MODEL_STATE.registry.get(key),key).meshes[0],'mesh'); return [...mesh.position.toArray(),...mesh.quaternion.toArray()]; };
  const same=(a:number[],b:number[])=>a.every((value,i)=>Math.abs(value-at(b,i))<1e-9);
  const seated=(key:string,i:number)=>same(pose(key),[i*30,0,0,0,0,0,1]);
  applyConsumerState(0,0);
  const waiting=pose(parts[1]);
  for(const progress of [0.1,0.3,0.4,0.49]){
    applyConsumerState(0,progress);
    assert.ok(same(pose(parts[1]),waiting),`the second part waits while the first moves and turns, at ${progress*2000} ms`);
  }
  for(const progress of [0.6,0.9]){
    applyConsumerState(0,progress);
    assert.ok(seated(parts[0],0),`the first part stays seated at ${progress*2000} ms`);
    assert.ok(!same(pose(parts[1]),waiting),`the second part plays its slot at ${progress*2000} ms`);
  }
  applyConsumerState(0,1);
  assert.ok(parts.every(seated),'every part is seated, level, at the step\'s end');
  setCursor('previewVariant',null);
});

test('a staggered part turned before it is moved replays and reverses its sub-step from its first leg',()=>{
  // Each part turns (0-500 ms), then goes in (500-1000 ms). A sub-step is a part's whole motion: it starts at its turn,
  // not at its move, so stepping into it, replaying it or scrubbing back to it shows the part still turned at its start.
  const tilted=[0.258819,0,0,0.965926];
  const parts=staggeredLegs('turnfirst',(_target,i)=>[
    {id:`r_${i}`,channel:'rotation',startMs:0,durationMs:500,from:tilted,to:[0,0,0,1],pivot:[i*30,0,0]},
    {id:`t_${i}`,channel:'translation',startMs:500,durationMs:500,from:[0,0,20],to:[0,0,0]},
  ]);
  const plan=must(consumerStepTiming(0).cellPlan(0)?.parts,'the part plans');
  assert.deepEqual(parts.map(key=>[must(plan[key],key).start,must(plan[key],key).begin??null]),[[500,0],[1500,1000]],'each part\'s first leg is its turn');
  assert.equal(consumerStepTiming(0).span,2000);
  assert.deepEqual(playbackSubstepUnits(0,0,parts).map(unit=>[unit.keys,unit.win]),[[[parts[0]],[0,1000]],[[parts[1]],[1000,2000]]],'each sub-step runs from its part\'s turn to its seat');
  const pose=(key:string)=>{ const mesh=must(must(MODEL_STATE.registry.get(key),key).meshes[0],'mesh'); return [...mesh.position.toArray(),...mesh.quaternion.toArray()]; };
  const same=(a:number[],b:number[])=>a.every((value,i)=>Math.abs(value-at(b,i))<1e-9);
  applyConsumerState(0,0);
  const startA=pose(parts[0]), startB=pose(parts[1]);
  applyConsumerState(0,0.1);
  assert.ok(!same(pose(parts[0]),startA),'the first sub-step starts with its part turning');
  // Forward into the second sub-step: at its start the second part is still turned, then it turns.
  applyConsumerState(0,0.5);
  assert.ok(same(pose(parts[1]),startB),'stepping into the second sub-step shows its part still turned');
  applyConsumerState(0,0.6);
  assert.ok(!same(pose(parts[1]),startB),'the second sub-step starts with its part turning');
  // Reverse from the end back to the second sub-step's start: the second part returns to its turned start pose,
  // the first stays seated.
  applyConsumerState(0,1);
  const seatedA=pose(parts[0]);
  for(const progress of [0.9,0.7,0.5]) applyConsumerState(0,progress);
  assert.ok(same(pose(parts[1]),startB),'reversing to the second sub-step\'s start shows its part turned again');
  assert.ok(same(pose(parts[0]),seatedA),'and the first part still seated');
  applyConsumerState(0,0);
  assert.ok(same(pose(parts[0]),startA)&&same(pose(parts[1]),startB),'reversing to the step\'s start shows both turned again');
  setCursor('previewVariant',null);
});
