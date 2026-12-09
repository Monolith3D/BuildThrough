import { test } from 'node:test';
import assert from 'node:assert/strict';

globalThis.location=({search:'',pathname:'/builder.html'}) as unknown as Location;

const THREE=await import('three');
const {setSequence}=await import('./state-sequence.js');
const {setModel}=await import('./state-model.js');
const {applyPlaybackRuntimeRow}=await import('./playback-runtime.js');

test('a group-owned translation stays global while its child rotates',()=>{
  setSequence('SEQ', {steps:[],groups:[{id:'nut-group',name:'Nut group'}],roleGroup:{part:'nut-group'}});
  setModel('registry', new Map());
  setSequence('seqRev', 1);

  const mesh=new THREE.Mesh(new THREE.BoxGeometry(1,1,1),new THREE.MeshBasicMaterial());
  mesh.userData.seat=new THREE.Vector3(5,0,0);
  const root=new THREE.Group();
  root.add(mesh);

  const half=Math.SQRT1_2;
  const timelineState={
    pose:{'nut-group':[0,0,10]},
    rotation:{part:[0,half,0,half]},
    rotationPivot:{part:[5,0,0]},
  };
  applyPlaybackRuntimeRow({
    mesh,key:'part',cv:0,seat:mesh.userData.seat,
    p0:[0,0,10],p1:[0,0,10],dx:0,dy:0,dz:0,dist:0,
    start:0,duration:500,stagger:0,scheduled:true,rotates:true,screw:false,magazine:null,
  },{tt:0,timelineState,entranceDistance:0,entranceRight:new THREE.Vector3(1,0,0),unison:null});

  assert.ok(mesh.position.distanceTo(new THREE.Vector3(5,0,10))<1e-9,
    'a group-owned project-root Z translation remains global while its child rotates around its centre');
  assert.ok(mesh.quaternion.angleTo(new THREE.Quaternion(0,half,0,half))<1e-9,
    'the authored rotation still applies to the part orientation');
});

test('a scheduled screw spins only during its driven phase, including rewind and a shifted slot',async()=>{
  const {samplePlaybackRuntimeRow}=await import('./playback-runtime.js');
  const row={key:'bolt',cv:0,p0:[0,0,60] as const,p1:[0,0,0] as const,dx:0,dy:0,dz:-60,dist:60,start:300,duration:2000,stagger:0,scheduled:true,screw:true,magazine:null,
    screwPhases:[{startMs:1800,durationMs:500,from:[0,0,54] as const,to:[0,0,0] as const}]};
  assert.equal(samplePlaybackRuntimeRow(row,{tt:1799,timelineState:null}).spinAngle,0);
  assert.ok(samplePlaybackRuntimeRow(row,{tt:2200,timelineState:null}).spinAngle>0);
  assert.equal(samplePlaybackRuntimeRow(row,{tt:1799,timelineState:null}).spinAngle,0);
});

test('the Builder derives scheduled drive windows from native phase tracks',async()=>{
  const {ST}=await import('./state.js'),{SEQUENCE_STATE}=await import('./state-sequence.js'),{MODEL_STATE}=await import('./state-model.js'),{setSurfaces}=await import('./state-surfaces.js'),{setMatrix}=await import('./state-matrix.js'),{setPlayer}=await import('./state-player.js'),{indexOccurrenceSlots}=await import('./instance.js'),{hydrateTimelineRuntime}=await import('./stage-timeline.js'),{applyConsumerState}=await import('./consumer-player.js');
  const key='occ|bolt',mesh=new THREE.Mesh(new THREE.BoxGeometry(1,1,5),new THREE.MeshBasicMaterial());mesh.userData.cellVi=0;mesh.userData.geometryMeshIndex=0;mesh.userData.seat=new THREE.Vector3();
  ST.spreadRoot=new THREE.Group();ST.spreadRoot.add(mesh);ST._ucM4=new THREE.Matrix4();ST._logicalBuildPaths=null;ST.fitPass=true;
  setSurfaces('configOn',false);setSurfaces('introScene',false);setMatrix('MAT',null);setPlayer('unison',null);
  setModel('registry',new Map([[key,{name:'Bolt',vi:0,members:new Set([0]),meshes:[mesh]}]]) as never);setModel('variants',[{vi:0,vkey:'test',label:'test'}] as never);setModel('BUILD',{variants:new Set([0]),keep:new Set([key]),config:{}} as never);setModel('VIEW_BUILD',null);
  const seq={timelineVersion:1,groups:[],roleGroup:{},stageOrder:['chapter'],steps:[{key:'install',id:'install',stageId:'chapter'}],stageTimelines:{chapter:{version:1,id:'chapter',label:'Chapter',initial:{visible:[key],pose:{[key]:[0,0,60]},rotation:{},rotationPivot:{}},segments:[{kind:'step',stepKey:'install',durationMs:1000,bridgeBefore:{kind:'bridge',durationMs:0,visibility:{reveal:[],hide:[]},tracks:[]},tracks:[{id:'feed',target:key,channel:'translation',startMs:0,durationMs:500,from:[0,0,60],to:[0,0,54],xf:'feed'},{id:'drive',target:key,channel:'translation',startMs:500,durationMs:500,from:[0,0,54],to:[0,0,0],xf:'drive',behaviors:{screwIn:true}}],visibility:{reveal:[],hide:[]},behaviors:{},focusEffective:[]}]}}} as unknown as import('./stage-timeline.js').TimelineSequence;
  hydrateTimelineRuntime(seq);setSequence('SEQ',seq as never);setSequence('seqRev',(SEQUENCE_STATE.seqRev||0)+1);assert.ok(MODEL_STATE.registry);indexOccurrenceSlots(MODEL_STATE.registry);
  for(const progress of [.49,.9,.49]){
    const plan=applyConsumerState(0,progress);assert.ok(plan);const row=plan.records[0];assert.ok(row);assert.equal(row.screwPhases?.length,1);assert.equal(row.screwPhases[0]?.startMs,500);
    if(progress===.49)assert.ok(mesh.quaternion.angleTo(new THREE.Quaternion())<1e-9,'feed and rewind have no driver spin');
    else assert.ok(mesh.quaternion.angleTo(new THREE.Quaternion())>1e-3,'the drive leg spins');
  }
});


test('queued driving keeps the existing slow stroke length after its feeder advances',async()=>{
  const {samplePlaybackRuntimeRow}=await import('./playback-runtime.js');
  for(const sign of [-1,1]){
    const row={key:'bolt',cv:0,p0:[0,0,40*sign] as const,p1:[0,0,0] as const,dx:0,dy:0,dz:-40*sign,dist:40,start:500,duration:500,stagger:500,scheduled:false,screw:true,magazine:{groupStart:0,order:1,gap:6,stagedOffset:60.1}};
    const halfway=samplePlaybackRuntimeRow(row,{tt:750,timelineState:null});
    assert.ok(Math.abs(halfway.position[2]-5*sign)<1e-8,'the slow driving phase starts five millimetres from the seat');
    const late=samplePlaybackRuntimeRow(row,{tt:875,timelineState:null});assert.ok(Math.abs(late.position[2]-2.5*sign)<1e-8);assert.ok(Math.abs(late.spinAngle-Math.PI)<1e-8);
    assert.ok(Math.abs(samplePlaybackRuntimeRow(row,{tt:750,timelineState:null}).position[2]-5*sign)<1e-8,'rewind uses the same physical stroke');
  }
});
