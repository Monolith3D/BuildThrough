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

test('automatic animation ordering ignores inactive configuration meshes and scopes its cache per configuration',async()=>{
  const {ST}=await import('./state.js'),{SEQUENCE_STATE}=await import('./state-sequence.js'),{setMatrix}=await import('./state-matrix.js'),{setSurfaces}=await import('./state-surfaces.js'),{setPlayer}=await import('./state-player.js'),{setCursor}=await import('./state-cursor.js'),{indexOccurrenceSlots}=await import('./instance.js'),{hydrateTimelineRuntime}=await import('./stage-timeline.js'),{compilePlaybackStep}=await import('./playback-plan.js');
  const makeMesh=(cellVi:number,z:number)=>{
    const m=new THREE.Mesh(new THREE.BoxGeometry(2,2,2),new THREE.MeshBasicMaterial());
    m.userData.cellVi=cellVi; m.userData.geometryMeshIndex=cellVi; m.userData.seat=new THREE.Vector3(0,0,z);
    return m;
  };
  const run=(withCell1:boolean,activeCell:number,opts:{pose0?:[number,number,number];manual?:boolean}={})=>{
    const a0=makeMesh(0,0), b0=makeMesh(0,10), a1=makeMesh(1,20), b1=makeMesh(1,0);
    ST.spreadRoot=new THREE.Group();
    [a0,b0,...(withCell1?[a1,b1]:[])].forEach(m=>ST.spreadRoot.add(m));
    ST._ucM4=new THREE.Matrix4(); ST._logicalBuildPaths=null; ST.fitPass=true; Reflect.set(ST,'_aoCache',undefined);
    setSurfaces('configOn',false); setSurfaces('introScene',false); setMatrix('MAT',null); setPlayer('unison',null); setCursor('previewVariant',activeCell);
    const members=withCell1?new Set([0,1]):new Set([0]);
    setModel('registry',new Map([
      ['occ|a',{name:'A',vi:0,members,meshes:withCell1?[a0,a1]:[a0]}],
      ['occ|b',{name:'B',vi:0,members,meshes:withCell1?[b0,b1]:[b0]}],
    ]) as never);
    setModel('variants',withCell1?[{vi:0,vkey:'c0',label:'c0'},{vi:1,vkey:'c1',label:'c1'}] as never:[{vi:0,vkey:'c0',label:'c0'}] as never);
    setModel('BUILD',{variants:new Set([activeCell]),keep:new Set(['occ|a','occ|b']),config:{cell:String(activeCell)}} as never);
    setModel('VIEW_BUILD',null);
    const behaviors={magazine:true,staggerMs:500,spreadMm:12,...(opts.manual?{manualOrder:true,participantOrder:['occ|a','occ|b']}:{})};
    const initialPose:Record<string,number[]>={'occ|a':[0,0,-40],'occ|b':[0,0,-40],...(opts.pose0?{'occ|a#0':opts.pose0}:{})};
    const seq={timelineVersion:1,groups:[],roleGroup:{},stageOrder:['s'],steps:[{key:'st',id:'st',stageId:'s'}],stageTimelines:{s:{version:1,id:'s',label:'S',initial:{visible:['occ|a','occ|b'],pose:initialPose,rotation:{},rotationPivot:{}},segments:[{kind:'step',stepKey:'st',durationMs:500,bridgeBefore:{kind:'bridge',durationMs:0,visibility:{reveal:[],hide:[]},tracks:[]},tracks:[{id:'ta',target:'occ|a',channel:'translation',startMs:0,durationMs:500,from:[0,0,-40],to:[0,0,0],xf:'xf_mag',behaviors},{id:'tb',target:'occ|b',channel:'translation',startMs:0,durationMs:500,from:[0,0,-40],to:[0,0,0],xf:'xf_mag',behaviors}],visibility:{reveal:[],hide:[]},behaviors:{},focusEffective:[]}]}}} as unknown as import('./stage-timeline.js').TimelineSequence;
    hydrateTimelineRuntime(seq);
    setSequence('SEQ',seq as never);
    indexOccurrenceSlots(new Map([['occ|a',{name:'A',vi:0,members,meshes:withCell1?[a0,a1]:[a0]}],['occ|b',{name:'B',vi:0,members,meshes:withCell1?[b0,b1]:[b0]}]]));
    const compiled=compilePlaybackStep(0);
    return compiled.slots.get(activeCell);
  };
  const seqRev=(SEQUENCE_STATE.seqRev||0)+1;
  setSequence('seqRev',seqRev);
  const c0WithBoth=run(true,0);
  const c0Alone=run(false,0);
  assert.equal(c0WithBoth?.get('occ|b'),0,'cell 0 plays b first even when cell 1 meshes are registered');
  assert.equal(c0WithBoth?.get('occ|a'),1);
  assert.deepEqual([...(c0WithBoth?.entries()??[])],[...(c0Alone?.entries()??[])]);
  run(true,0);
  const switchTo=(cell:number)=>{
    setCursor('previewVariant',cell);
    setModel('BUILD',{variants:new Set([cell]),keep:new Set(['occ|a','occ|b']),config:{cell:String(cell)}} as never);
    return compilePlaybackStep(0).slots.get(cell);
  };
  const c1=switchTo(1);
  assert.equal(c1?.get('occ|a'),0,'cell 1 plays opposite order a first on the same warm registry');
  assert.equal(c1?.get('occ|b'),1);
  const c0Again=switchTo(0);
  assert.equal(c0Again?.get('occ|b'),0,'switching back to cell 0 stays correct with warm caches');
  assert.equal(c0Again?.get('occ|a'),1);
  const c0Shifted=run(true,0,{pose0:[0,0,-15]});
  assert.equal(c0Shifted?.get('occ|a'),0,'configured cell pose participates in automatic ordering');
  const c0Manual=run(true,0,{manual:true});
  assert.equal(c0Manual?.get('occ|a'),0,'explicit manualOrder remains authoritative');
  assert.equal(c0Manual?.get('occ|b'),1);
});

test('two build paths in one cell keep their own automatic order for a shared group unit',async()=>{
  const {ST}=await import('./state.js'),{playbackAutoOrder}=await import('./playback-runtime.js');
  const mesh=(z:number)=>{const m=new THREE.Mesh(new THREE.BoxGeometry(2,2,2),new THREE.MeshBasicMaterial());m.userData.cellVi=0;m.userData.seat=new THREE.Vector3(0,0,z);return m;};
  const a=mesh(0),b=mesh(20),c=mesh(10);
  ST.spreadRoot=new THREE.Group();[a,b,c].forEach(m=>ST.spreadRoot.add(m));
  const members=new Set([0]);
  setModel('registry',new Map([['occ|a',{name:'A',vi:0,members,meshes:[a]}],['occ|b',{name:'B',vi:0,members,meshes:[b]}],['occ|c',{name:'C',vi:0,members,meshes:[c]}]]) as never);
  setModel('BUILD',null);setModel('VIEW_BUILD',null);
  setSequence('SEQ',{steps:[],groups:[{id:'g',name:'G'}],roleGroup:{'occ|a':'g','occ|b':'g'}});
  const pose={'occ|a':[0,0,-40],'occ|b':[0,0,-40],'occ|c':[0,0,-40]};
  const step={id:'st',start:{pose},finish:{pose:{}}} as unknown as import('./playback-runtime.js').PlaybackOrderingStep;
  const near=new Set(['occ|a','occ|c']),far=new Set(['occ|b','occ|c']);
  const order=(movers:Set<string>)=>playbackAutoOrder(step,['g','occ|c'],movers,true,0);
  const fresh=(movers:Set<string>)=>{Reflect.set(ST,'_aoCache',undefined);return order(movers);};
  const nearOrder=fresh(near),farOrder=fresh(far);
  assert.notDeepEqual(nearOrder,farOrder,'the group sits on opposite sides of the single part in the two paths');
  Reflect.set(ST,'_aoCache',undefined);
  assert.deepEqual(order(near),nearOrder);
  assert.deepEqual(order(far),farOrder,'the second path is not handed the first path order');
  assert.deepEqual(order(near),nearOrder,'the first path still reads its own order from the warm cache');
});
