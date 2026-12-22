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

test('a part placed at a wider partner turns about its own pivot, not the one at the standard width',()=>{
  const mesh=new THREE.Mesh(new THREE.BoxGeometry(1,1,1),new THREE.MeshBasicMaterial()),half=Math.SQRT1_2;
  mesh.userData.seat=new THREE.Vector3(5,0,0);mesh.userData.placedSeat=new THREE.Vector3(30,0,0);
  new THREE.Group().add(mesh);
  applyPlaybackRuntimeRow({mesh,key:'part',cv:0,seat:mesh.userData.placedSeat,p0:[0,0,0],p1:[0,0,0],dx:0,dy:0,dz:0,dist:0,start:0,duration:500,stagger:0,scheduled:true,rotates:true,screw:false,magazine:null},
    {tt:0,timelineState:{pose:{},rotation:{part:[0,half,0,half]},rotationPivot:{part:[5,0,0]}},entranceDistance:0,entranceRight:new THREE.Vector3(1,0,0),unison:null});
  assert.ok(mesh.position.distanceTo(new THREE.Vector3(30,0,0))<1e-9);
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


test('known threads take the time their turns need, one screw after the other, and a unit goes round its thread',async()=>{
  const {ST}=await import('./state.js'),{SEQUENCE_STATE}=await import('./state-sequence.js'),{MODEL_STATE}=await import('./state-model.js'),{setSurfaces}=await import('./state-surfaces.js'),{setMatrix}=await import('./state-matrix.js'),{setPlayer}=await import('./state-player.js'),{indexOccurrenceSlots}=await import('./instance.js'),{hydrateTimelineRuntime}=await import('./stage-timeline.js'),{applyConsumerState}=await import('./consumer-player.js'),{compilePlaybackStep}=await import('./playback-plan.js');
  const parts=Object.fromEntries((['bolt_a','bolt_b','shaft','clip'] as const).map(name=>{const mesh=new THREE.Mesh(new THREE.BoxGeometry(1,1,5),new THREE.MeshBasicMaterial());Object.assign(mesh.userData,{cellVi:0,geometryMeshIndex:0,seat:new THREE.Vector3(name==='clip'?10:0,0,0)});return ['occ|'+name,mesh];}));
  const keys=Object.keys(parts);
  ST.spreadRoot=new THREE.Group();ST.spreadRoot.add(...Object.values(parts));ST._ucM4=new THREE.Matrix4();ST._logicalBuildPaths=null;ST.fitPass=true;
  setSurfaces('configOn',false);setSurfaces('introScene',false);setMatrix('MAT',null);setPlayer('unison',null);
  setModel('registry',new Map(keys.map(key=>[key,{name:key,vi:0,members:new Set([0]),meshes:[parts[key]]}])) as never);setModel('variants',[{vi:0,vkey:'test',label:'test'}] as never);setModel('BUILD',{variants:new Set([0]),keep:new Set(keys),config:{}} as never);setModel('VIEW_BUILD',null);
  const thread={pitchMm:0.8,travelMm:4},line=(name:string,more:object)=>({id:name,target:'occ|'+name,channel:'translation',startMs:0,durationMs:500,from:[0,0,20],to:[0,0,0],...more});
  const bolts=['bolt_a','bolt_b'].map(name=>line(name,{xf:'bolts',slot:0,behaviors:{magazine:true,spreadMm:6,staggerMs:500,screwIn:true,thread}}));
  const unit=['shaft','clip'].map(name=>line(name,{slot:0,pivot:[0,0,0],pivotFrame:{target:'occ|shaft',point:[0,0,0]},behaviors:{screwIn:true,thread}}));
  const deep=['bolt_a','bolt_b'].map(name=>line(name,{from:[0,0,4],xf:'deep',slot:0,behaviors:{magazine:true,spreadMm:6,staggerMs:500,screwIn:true,thread:{pitchMm:0.8,travelMm:40}}}));
  const segment=(stepKey:string,tracks:object[])=>({kind:'step',stepKey,durationMs:500,bridgeBefore:{kind:'bridge',durationMs:0,visibility:{reveal:[],hide:[]},tracks:[]},tracks,visibility:{reveal:[],hide:[]},behaviors:{},focusEffective:[]});
  const seq={timelineVersion:1,groups:[],roleGroup:{},stageOrder:['chapter'],steps:['bolts','unit','deep'].map(key=>({key,id:key,stageId:'chapter'})),stageTimelines:{chapter:{version:1,id:'chapter',label:'Chapter',initial:{visible:keys,pose:Object.fromEntries(keys.map(key=>[key,[0,0,20]])),rotation:{},rotationPivot:{}},segments:[segment('bolts',bolts),segment('unit',unit),segment('deep',deep)]}}} as unknown as import('./stage-timeline.js').TimelineSequence;
  hydrateTimelineRuntime(seq);setSequence('SEQ',seq as never);setSequence('seqRev',(SEQUENCE_STATE.seqRev||0)+1);assert.ok(MODEL_STATE.registry);indexOccurrenceSlots(MODEL_STATE.registry);
  const [first,second]=['occ|bolt_a','occ|bolt_b'].map(key=>compilePlaybackStep(0).motion.cells['0']?.parts[key]);
  assert.ok(first&&second);
  assert.equal(first.duration,1500,'5 turns at 250 ms and the approach');
  assert.equal(second.start,1500,'the next screw waits for the one before');
  assert.equal(compilePlaybackStep(0).motion.cells['0']?.span,3000);
  assert.equal(compilePlaybackStep(1).motion.cells['0']?.span,1500);
  assert.deepEqual(['occ|bolt_a','occ|bolt_b'].map(key=>compilePlaybackStep(2).motion.cells['0']?.parts[key]?.duration),[1250,2750],'a screw that waits 5 mm behind another in the same thread gets the time for those turns too');
  const shaft=parts['occ|shaft'],clip=parts['occ|clip'];
  assert.ok(shaft&&clip);
  applyConsumerState(1,1-125/1500);
  const about=new THREE.Vector3(0,0,1).applyQuaternion(shaft.quaternion);
  assert.ok(Math.abs(about.z-1)<1e-9&&Math.abs(shaft.position.x)<1e-6&&Math.abs(shaft.position.z-0.4)<1e-6,'the shaft is half a pitch from its seat, on its own axis');
  assert.ok(Math.abs(clip.position.x+10)<1e-6&&Math.abs(clip.position.z-0.4)<1e-6,'the clip beside it is half a turn round the shaft');
  assert.ok(clip.quaternion.angleTo(shaft.quaternion)<1e-6,'and turned with it');
  applyConsumerState(1,1);
  assert.ok(clip.position.distanceTo(new THREE.Vector3(10,0,0))<1e-6&&clip.quaternion.angleTo(new THREE.Quaternion())<1e-6,'it lands in its place');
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

test('stagger slot helpers detect placement changes, extents, offsets, and part windows',async()=>{
  const {trackChangesPlacement,rotationChangesPlacement,partMotionExtent,unionExtent,staggerSlotOffsets,slotPartEnd,slotPartWindow}=await import('./stagger-slots.js');
  const staticRot={channel:'rotation',target:'p',startMs:0,durationMs:500,from:[0,0,0,1],to:[0,0,0,1],pivot:[0,0,0],pivotFrame:'world'};
  assert.equal(trackChangesPlacement(staticRot,[staticRot]),false);
  assert.equal(trackChangesPlacement({...staticRot,to:[0,1,0,0]},[staticRot]),true);
  const withSameMid={...staticRot,mid:[0,0,0,1]};
  assert.equal(trackChangesPlacement(withSameMid,[withSameMid]),false);
  assert.equal(trackChangesPlacement({...staticRot,mid:[0,1,0,0]},[staticRot]),true);
  assert.equal(trackChangesPlacement({...staticRot,startMs:10},[staticRot]),true);
  assert.equal(trackChangesPlacement({...staticRot,startMs:-5},[staticRot]),false);
  assert.equal(trackChangesPlacement(staticRot,[staticRot,{...staticRot}]),false);
  assert.equal(trackChangesPlacement(staticRot,[staticRot,{...staticRot,target:'other',pivot:[9,0,0]}]),false);
  assert.equal(trackChangesPlacement(staticRot,[staticRot,{...staticRot,channel:'translation',pivot:[9,0,0]}]),false);
  for(const patch of [{from:[1,0,0,0]},{to:[1,0,0,0]},{mid:[1,0,0,0]},{pivot:[1,0,0]},{pivotFrame:'local'}]){
    assert.equal(trackChangesPlacement(staticRot,[staticRot,{...staticRot,...patch}]),true);
  }
  assert.equal(rotationChangesPlacement([{channel:'translation',target:'p',startMs:0,durationMs:400,from:[0,0,0],to:[1,0,0]},staticRot]),false);
  assert.equal(rotationChangesPlacement([staticRot,{...staticRot,startMs:50}]),true);

  const movingTracks=[
    {channel:'translation',target:'p',startMs:-10,durationMs:0,from:[0,0,0],to:[1,0,0]},
    {channel:'translation',target:'p',startMs:200,durationMs:700,from:[1,0,0],to:[2,0,0]},
    staticRot,
  ];
  assert.deepEqual(partMotionExtent(movingTracks,100,400),{lo:0,hi:900});
  assert.deepEqual(partMotionExtent([staticRot],100,400),{lo:100,hi:500});
  assert.deepEqual(unionExtent(undefined,{lo:10,hi:50}),{lo:10,hi:50});
  assert.deepEqual(unionExtent({lo:20,hi:40},{lo:10,hi:50}),{lo:10,hi:50});

  assert.deepEqual(staggerSlotOffsets(new Map(),3,100,400,200),[0,200,400]);
  assert.deepEqual(staggerSlotOffsets(new Map([[0,{lo:0,hi:900}]]),3,100,400,0),[0,0,0]);
  assert.deepEqual(staggerSlotOffsets(new Map([[0,{lo:100,hi:800}],[2,{lo:50,hi:500}]]),4,100,400,200),[0,700,1150,1550]);
  assert.deepEqual(staggerSlotOffsets(new Map([[1,{lo:100,hi:500}]]),0,100,400,200),[]);

  assert.equal(slotPartEnd({start:50,duration:200,end:180},0,100),250);
  assert.equal(slotPartEnd({start:50,duration:200,end:400},0,100),400);
  assert.equal(slotPartEnd({start:Number.NaN,duration:Number.POSITIVE_INFINITY,end:'bad'},20,80),100);
  assert.deepEqual(slotPartWindow({start:50,duration:200,begin:10,end:400},0,100),[10,400]);
  assert.deepEqual(slotPartWindow({start:50,duration:200,begin:90,end:100},0,100),[50,250]);
});

test('playback planning keeps xf bundle timing for every member and handles legacy fallback, screws, smart objects, and entrance',async()=>{
  const {ST}=await import('./state.js'),{SEQUENCE_STATE}=await import('./state-sequence.js'),{setMatrix}=await import('./state-matrix.js'),{setSurfaces}=await import('./state-surfaces.js'),{setPlayer}=await import('./state-player.js'),{setCursor}=await import('./state-cursor.js'),{indexOccurrenceSlots}=await import('./instance.js'),{hydrateTimelineRuntime}=await import('./stage-timeline.js'),{compilePlaybackStep,playbackTimelineTracks,playbackTransformBundles}=await import('./playback-plan.js');
  setSequence('SEQ',null);
  assert.throws(()=>compilePlaybackStep(0),/active sequence/);

  const mkMesh=(vi:number,z:number)=>{
    const m=new THREE.Mesh(new THREE.BoxGeometry(2,2,2),new THREE.MeshBasicMaterial());
    m.userData.cellVi=vi; m.userData.geometryMeshIndex=vi; m.userData.seat=new THREE.Vector3(0,0,z);
    return m;
  };
  const a=mkMesh(0,0), b=mkMesh(0,10), c=mkMesh(0,20);
  ST.spreadRoot=new THREE.Group(); [a,b,c].forEach(m=>ST.spreadRoot.add(m));
  ST._ucM4=new THREE.Matrix4(); ST._logicalBuildPaths=null; ST.fitPass=true; Reflect.set(ST,'_aoCache',undefined);
  setSurfaces('configOn',false); setSurfaces('introScene',false); setMatrix('MAT',null); setPlayer('unison',null); setCursor('previewVariant',null);
  const reg=new Map([
    ['occ|a',{name:'A',vi:0,members:new Set([0]),meshes:[a]}],
    ['occ|b',{name:'B',vi:0,members:new Set([0]),meshes:[b]}],
    ['occ|c',{name:'C',vi:0,members:new Set([0]),meshes:[c]}],
  ]);
  setModel('registry',reg as never);
  setModel('variants',[{vi:0,vkey:'c0',label:'c0'}] as never);
  setModel('BUILD',{variants:new Set([0]),keep:new Set(['occ|a','occ|b','occ|c']),config:{mode:'base'}} as never);
  setModel('VIEW_BUILD',null);
  indexOccurrenceSlots(reg);

  const behaviors={magazine:true,staggerMs:500,spreadMm:12,screwIn:true};
  const seq={
    timelineVersion:1,
    groups:[{id:'grp',name:'Group',spread:10}],
    roleGroup:{'occ|a':'grp','occ|b':'grp'},
    stageOrder:['s'],
    steps:[
      {key:'intro',id:'intro',stageId:'s'},
      {key:'st',id:'st',stageId:'s'},
    ],
    stageTimelines:{
      s:{
        version:1,id:'s',label:'S',
        initial:{visible:['occ|a','occ|b','occ|c'],pose:{'occ|a':[0,0,-40],'occ|b':[0,0,-40]},rotation:{},rotationPivot:{}},
        smartObjects:[{id:'belt',stageId:'s',kind:'belt',stepStates:{st:{startMs:100,durationMs:1400}}}],
        segments:[
          {kind:'step',stepKey:'intro',durationMs:300,bridgeBefore:{kind:'bridge',durationMs:0,visibility:{reveal:[],hide:[]},tracks:[]},tracks:[],visibility:{reveal:[],hide:[]},behaviors:{},focusEffective:[]},
          {kind:'step',stepKey:'st',durationMs:500,bridgeBefore:{kind:'bridge',durationMs:0,visibility:{reveal:[],hide:[]},tracks:[]},
            tracks:[
              {id:'ta',target:'occ|a',channel:'translation',startMs:100,durationMs:500,from:[0,0,-40],to:[0,0,0],xf:'xf_mag',behaviors},
              {id:'tb',target:'occ|b',channel:'translation',startMs:100,durationMs:500,from:[0,0,-40],to:[0,0,0],xf:'xf_mag',behaviors},
              {id:'tb_ext',target:'occ|b',channel:'rotation',startMs:0,durationMs:900,from:[0,0,0,1],to:[0,1,0,0]},
              {id:'tc',target:'occ|c',channel:'translation',startMs:50,durationMs:0,from:[0,0,0],to:[0,0,0],behaviors:{staggerMs:120}},
            ],visibility:{reveal:[],hide:[]},behaviors:{},focusEffective:[]},
        ],
      },
    },
  } as unknown as import('./stage-timeline.js').TimelineSequence;
  hydrateTimelineRuntime(seq);
  setSequence('SEQ',seq as never);
  setSequence('seqRev',(SEQUENCE_STATE.seqRev||0)+1);

  assert.deepEqual(playbackTimelineTracks(null,'occ|a',0),[]);
  assert.throws(()=>compilePlaybackStep(99),/does not exist/);

  const introCompiled=compilePlaybackStep(0);
  assert.equal(introCompiled.motion.cells['0']?.entrance,true);
  assert.strictEqual(compilePlaybackStep(0),introCompiled);

  const compiled=compilePlaybackStep(1);
  const cell=compiled.motion.cells['0'];
  assert.ok(cell);
  assert.equal(cell.entrance,false);
  assert.equal(cell.transformOwned,true);
  assert.equal(cell.parts['occ|a']?.spreadGroup,'xf|xf_mag');
  assert.equal(cell.parts['occ|b']?.spreadGroup,'xf|xf_mag');
  assert.equal(cell.parts['occ|a']?.stagger,cell.parts['occ|b']?.stagger);
  assert.equal(cell.parts['occ|a']?.screw,true);
  assert.equal(cell.parts['occ|b']?.screw,true);
  assert.ok((cell.parts['occ|b']?.end??0)>0);
  assert.equal(cell.parts['occ|b']?.begin,0);
  assert.equal(cell.parts['occ|a']?.offset,800);
  assert.equal(cell.parts['belt|belt']?.start,100);
  assert.equal(cell.parts['belt|belt']?.duration,1400);
  assert.ok(cell.span>=1500);
  assert.deepEqual(cell.parts['occ|c'],{slot:0,start:50,duration:1,stagger:120});

  const legacyStep={key:'legacy',id:'legacy',stageId:'s',anim:{duration:400,stagger:150},staggerIn:['g2','g1'],start:{visible:['occ|a'],pose:{'occ|a':[0,0,-10]}},finish:{visible:['occ|a'],pose:{'occ|a':[0,0,0]}}};
  setSequence('SEQ',{steps:[legacyStep],groups:[{id:'g1',name:'G1',spread:8},{id:'g2',name:'G2',spread:0}],roleGroup:{'occ|a':'g1'}});
  setSequence('seqRev',(SEQUENCE_STATE.seqRev||0)+1);
  const legacyBundles=playbackTransformBundles(legacyStep);
  assert.deepEqual(legacyBundles.map(item=>({t:item.target,d:item.durationMs,s:item.behaviors.staggerMs,m:item.behaviors.magazine,sp:item.behaviors.spreadMm})),[
    {t:'g1',d:400,s:150,m:true,sp:8},
    {t:'g2',d:400,s:150,m:false,sp:0},
  ]);
  const legacyCompiled=compilePlaybackStep(0);
  assert.equal(legacyCompiled.motion.cells['0']?.parts['occ|a']?.stagger,400);
  assert.equal(legacyCompiled.motion.cells['0']?.parts['occ|a']?.spreadGroup,'g1');

  setMatrix('MAT',{version:1,axes:[{id:'mode',label:'Mode',values:[{code:'base',label:'Base',default:true}]}],sections:[],rows:[]});
  setModel('BUILD',null); setModel('VIEW_BUILD',null); setCursor('previewVariant',null);
  ST._logicalBuildPaths=new Map([[0,[{spec:{exclude:new Set(['occ|c'])}},{spec:{keep:new Set(['occ|a','occ|b'])}}]]]) as never;
  const setSeq={
    timelineVersion:1,groups:[],roleGroup:{},stageOrder:['s'],steps:[{key:'s1',id:'s1',stageId:'s'}],
    stageTimelines:{s:{version:1,id:'s',label:'S',initial:{visible:['occ|a','occ|b','occ|c'],pose:{'occ|a':[0,0,-30],'occ|b':[0,0,-30],'occ|c':[0,0,-30]},rotation:{},rotationPivot:{}},
      segments:[{kind:'step',stepKey:'s1',durationMs:400,bridgeBefore:{kind:'bridge',durationMs:0,visibility:{reveal:[],hide:[]},tracks:[]},
        tracks:[
          {id:'sa',target:'occ|a',channel:'translation',startMs:0,durationMs:400,from:[0,0,-30],to:[0,0,0],set:'s_left',xf:'xf_pair',behaviors:{staggerMs:200}},
          {id:'sb',target:'occ|b',channel:'translation',startMs:0,durationMs:400,from:[0,0,-30],to:[0,0,0],set:'s_right',xf:'xf_pair',behaviors:{staggerMs:200}},
          {id:'sc',target:'occ|c',channel:'translation',startMs:0,durationMs:400,from:[0,0,-30],to:[0,0,0],set:'s_only',behaviors:{magazine:true,staggerMs:300,spreadMm:10}},
        ],visibility:{reveal:[],hide:[]},behaviors:{},focusEffective:[]}]}},
  } as unknown as import('./stage-timeline.js').TimelineSequence;
  hydrateTimelineRuntime(setSeq);
  setSequence('SEQ',setSeq as never);
  setSequence('seqRev',(SEQUENCE_STATE.seqRev||0)+1);
  const multiCompiled=compilePlaybackStep(0);
  assert.equal(multiCompiled.slots.get(0)?.get('occ|a'),0);
  assert.equal(multiCompiled.slots.get(0)?.get('occ|b'),1);
  ST._logicalBuildPaths=null;
  setModel('BUILD',{variants:new Set([0]),keep:new Set(['occ|a','occ|b','occ|c']),config:{mode:'base'}} as never);
  const scopedSeq={
    timelineVersion:1,groups:[],roleGroup:{},stageOrder:['s'],steps:[{key:'s2',id:'s2',stageId:'s'}],
    stageTimelines:{s:{version:1,id:'s',label:'S',initial:{visible:['occ|c'],pose:{'occ|c':[0,0,-30]},rotation:{},rotationPivot:{}},
      segments:[{kind:'step',stepKey:'s2',durationMs:400,bridgeBefore:{kind:'bridge',durationMs:0,visibility:{reveal:[],hide:[]},tracks:[]},
        tracks:[
          {id:'sc2',target:'occ|c#build:base',channel:'translation',startMs:0,durationMs:400,from:[0,0,-30],to:[0,0,0],set:'s_only',behaviors:{magazine:true,staggerMs:300,spreadMm:10,screwIn:true}},
        ],visibility:{reveal:[],hide:[]},behaviors:{},focusEffective:[]}]}},
  } as unknown as import('./stage-timeline.js').TimelineSequence;
  hydrateTimelineRuntime(scopedSeq);
  setSequence('SEQ',scopedSeq as never);
  setSequence('seqRev',(SEQUENCE_STATE.seqRev||0)+1);
  const scopedCompiled=compilePlaybackStep(0);
  assert.equal(scopedCompiled.motion.cells['0']?.parts['occ|c']?.spreadGroup,'set|s_only');
  assert.equal(scopedCompiled.motion.cells['0']?.parts['occ|c']?.screw,true);

  const mixedSeq={
    timelineVersion:1,groups:[],roleGroup:{},stageOrder:['s'],steps:[{key:'s3',id:'s3',stageId:'s'}],
    stageTimelines:{s:{version:1,id:'s',label:'S',initial:{visible:['occ|a','occ|b'],pose:{'occ|a':[0,0,-30],'occ|b':[0,0,-30]},rotation:{'occ|a':[0,0,0,1]},rotationPivot:{}},
      segments:[{kind:'step',stepKey:'s3',durationMs:600,bridgeBefore:{kind:'bridge',durationMs:0,visibility:{reveal:[],hide:[]},tracks:[]},
        tracks:[
          {id:'ma',target:'occ|a',channel:'translation',startMs:100,durationMs:200,from:[0,0,-30],to:[0,0,0]},
          {id:'mb',target:'occ|b',channel:'translation',startMs:50,durationMs:200,from:[0,0,-30],to:[0,0,0],xf:'xf_mix'},
          {id:'ra',target:'occ|a',channel:'rotation',startMs:50,durationMs:200,from:[0,0,0,1],to:[0,1,0,0],xf:'xf_mix'},
        ],visibility:{reveal:[],hide:[]},behaviors:{},focusEffective:[]}]}},
  } as unknown as import('./stage-timeline.js').TimelineSequence;
  hydrateTimelineRuntime(mixedSeq);
  setSequence('SEQ',mixedSeq as never);
  setSequence('seqRev',(SEQUENCE_STATE.seqRev||0)+1);
  const mixedCompiled=compilePlaybackStep(0);
  assert.equal(mixedCompiled.motion.cells['0']?.parts['occ|a']?.start,100,'separate rotation in a shared xf bundle never steals another part translation start');
  assert.equal(mixedCompiled.motion.cells['0']?.parts['occ|b']?.start,50);
  setMatrix('MAT',null);
});

test('playback runtime helpers cover slot offsets, timeline cache, unison magazine, overlapping screw phases, entrance, and rewind cleanup',async()=>{
  const {playbackSlotOffset,playbackFrameState,playbackTimelineFrame,playbackUsesTimelineTranslation,playbackEntranceOffset,playbackPartMotionBox,playbackAutoOrder,samplePlaybackRuntimeRow,applyPlaybackRuntimeRow}=await import('./playback-runtime.js');

  assert.equal(playbackSlotOffset(null),0);
  assert.equal(playbackSlotOffset({slot:3,stagger:120}),360);
  assert.equal(playbackSlotOffset({slot:3,stagger:120,offset:250}),250);
  assert.equal(playbackSlotOffset({offset:-10}),0);
  assert.equal(playbackSlotOffset({offset:Number.NaN}),0);

  const {setMatrix}=await import('./state-matrix.js');
  setMatrix('MAT',{version:1,axes:[{id:'mode',label:'Mode',values:[{code:'base',label:'Base',default:true}]}],sections:[],rows:[]});
  setModel('BUILD',{variants:new Set([0]),keep:new Set(['p']),config:{mode:'base'}} as never);
  const frameState=playbackFrameState({pose:{'p#build:base':[1,2,3]},rotation:{'p#build:base':[0,0,0,1]}});
  assert.equal(frameState.poses('p'),'build:base');
  assert.equal(frameState.rotations('p'),'build:base');
  setMatrix('MAT',null);

  let calls=0;
  const sampler=playbackTimelineFrame(300,500,t=>{ calls+=1; return t*2; });
  assert.equal(sampler(100),400);
  assert.equal(sampler(100),400);
  assert.equal(sampler(900),0);
  assert.equal(sampler(-400),1000);
  assert.equal(calls,3);

  assert.equal(playbackUsesTimelineTranslation([],500),false);
  assert.equal(playbackUsesTimelineTranslation([{id:'t1',target:'p',channel:'translation',startMs:0,durationMs:500,from:[0,0,0],to:[1,0,0]}],500),false);
  assert.equal(playbackUsesTimelineTranslation([{id:'t2',target:'p',channel:'translation',startMs:0,durationMs:500,from:[0,0,0],to:[1,0,0],behaviors:{progress:'linear'}}],500),true);
  assert.equal(playbackUsesTimelineTranslation([{id:'t3',target:'p',channel:'translation',startMs:10,durationMs:500,from:[0,0,0],to:[1,0,0]}],500),true);
  assert.equal(playbackUsesTimelineTranslation([{id:'t4',target:'p',channel:'translation',startMs:0,durationMs:250,from:[0,0,0],to:[1,0,0]}],500),true);
  assert.equal(playbackUsesTimelineTranslation([
    {id:'t5',target:'p',channel:'translation',startMs:0,durationMs:500,from:[0,0,0],to:[1,0,0]},
    {id:'t6',target:'p',channel:'translation',startMs:0,durationMs:500,from:[1,0,0],to:[2,0,0]},
  ],500),true);
  assert.equal(playbackUsesTimelineTranslation([
    {id:'t7',target:'p',channel:'translation',startMs:0,durationMs:500,from:[0,0,0],to:[1,0,0]},
    {id:'t8',target:'p',channel:'rotation',startMs:0,durationMs:500,from:[0,0,0,1],to:[0,1,0,0]},
  ],500),true);

  const parent=new THREE.Group();
  parent.quaternion.setFromAxisAngle(new THREE.Vector3(0,1,0),Math.PI/2);
  parent.updateMatrixWorld(true);
  const offset=playbackEntranceOffset(new THREE.Vector3(),parent,20,new THREE.Vector3(1,0,0),0.25);
  assert.ok(offset.distanceTo(new THREE.Vector3(0,0,15))<1e-9);

  const boxMesh=new THREE.Mesh(new THREE.BoxGeometry(2,4,6),new THREE.MeshBasicMaterial());
  boxMesh.userData.cellVi=0; boxMesh.userData.seat=new THREE.Vector3(10,20,30);
  parent.position.set(100,0,0); parent.add(boxMesh); parent.updateMatrixWorld(true);
  setModel('registry',new Map([['p',{name:'P',vi:0,members:new Set([0]),meshes:[boxMesh]}]]) as never);
  setModel('BUILD',null); setModel('VIEW_BUILD',null);
  assert.equal(playbackPartMotionBox('missing',undefined,0),null);
  assert.equal(playbackPartMotionBox('p',undefined,1),null);
  const motionBox=playbackPartMotionBox('p',{pose:{p:[1,2,3]}},0);
  assert.ok(motionBox);
  assert.deepEqual(motionBox.min.toArray(),[10,20,30]);
  assert.deepEqual(motionBox.max.toArray(),[12,24,36]);

  const single=playbackAutoOrder({id:'s',start:{},finish:{}} as never,['only'],new Set(['only']));
  assert.deepEqual(single,['only']);

  const magRow={key:'bolt',cv:0,p0:[4,8,40] as const,p1:[1,2,0] as const,dx:-3,dy:-6,dz:-40,dist:Math.hypot(3,6,40),start:0,duration:500,stagger:500,scheduled:false,screw:true,magazine:{groupStart:0,order:1,gap:6,stagedOffset:60}};
  const unisonMid=samplePlaybackRuntimeRow(magRow,{tt:100,timelineState:null,unison:0.5});
  assert.equal(unisonMid.progress,0.5);
  assert.equal(unisonMid.spinAngle,0);
  const magDist=Math.hypot(3,6,40), factor=60/magDist;
  const expectedStaged=[4+3*factor,8+6*factor,40+40*factor] as const;
  assert.ok(Math.abs(unisonMid.position[0]-(expectedStaged[0]+(1-expectedStaged[0])*0.5))<1e-9);
  assert.ok(Math.abs(unisonMid.position[1]-(expectedStaged[1]+(2-expectedStaged[1])*0.5))<1e-9);
  assert.ok(Math.abs(unisonMid.position[2]-(expectedStaged[2]+(0-expectedStaged[2])*0.5))<1e-9);

  const overlapScrewMesh=new THREE.Mesh(new THREE.BoxGeometry(2,2,4),new THREE.MeshBasicMaterial());
  overlapScrewMesh.userData.seat=new THREE.Vector3(0,0,0);
  const overlapHolder=new THREE.Group(); overlapHolder.add(overlapScrewMesh); overlapHolder.updateMatrixWorld(true);
  const overlapRow={mesh:overlapScrewMesh,key:'bolt',cv:0,seat:{x:0,y:0,z:0},p0:[0,0,2] as const,p1:[0,0,0] as const,dx:0,dy:0,dz:-2,dist:2,start:0,duration:1000,stagger:0,scheduled:false,rotates:true,screw:true,magazine:null,
    screwPhases:[
      {startMs:0,durationMs:1000,from:[0,0,2] as const,to:[0,0,0] as const},
      {startMs:200,durationMs:1000,from:[0,0,0] as const,to:[50,0,0] as const},
    ]};
  applyPlaybackRuntimeRow(overlapRow,{tt:210,timelineState:null});
  assert.ok(Math.abs(overlapScrewMesh.quaternion.z)>0.1&&Math.abs(overlapScrewMesh.quaternion.x)<1e-6,'an overlapping zero-spin phase never overwrites the active screw axis');
  const negDurRow={...overlapRow,screwPhases:[{startMs:0,durationMs:-50,from:[0,0,10] as const,to:[0,0,0] as const}]};
  const negDurRes=samplePlaybackRuntimeRow(negDurRow,{tt:20,timelineState:null});
  assert.ok(Number.isFinite(negDurRes.spinAngle)&&negDurRes.spinAngle>0,'a non-positive screw phase duration clamps safely to a finite spin');

  const screwMesh=new THREE.Mesh(new THREE.BoxGeometry(2,2,4),new THREE.MeshBasicMaterial());
  screwMesh.userData.seat=new THREE.Vector3(1,2,3);
  screwMesh.userData.spinOffset=new THREE.Vector3(2,0,0);
  const holder=new THREE.Group(); holder.add(screwMesh); holder.updateMatrixWorld(true);
  const fullRow={mesh:screwMesh,key:'bolt',cv:0,seat:{x:1,y:2,z:3},p0:[0,0,20] as const,p1:[0,0,0] as const,dx:0,dy:0,dz:-20,dist:20,start:0,duration:400,stagger:0,scheduled:false,rotates:true,screw:true,magazine:null};
  applyPlaybackRuntimeRow(fullRow,{tt:350,timelineState:null});
  assert.equal(screwMesh.userData.spun,true);
  assert.ok(screwMesh.quaternion.angleTo(new THREE.Quaternion())>1e-3);
  applyPlaybackRuntimeRow(fullRow,{tt:0,timelineState:null,entranceDistance:10,entranceRight:new THREE.Vector3(1,0,0)});
  assert.equal(screwMesh.userData.spun,false);
  assert.ok(screwMesh.quaternion.angleTo(new THREE.Quaternion())<1e-9);
  assert.ok(screwMesh.position.distanceTo(new THREE.Vector3(11,2,23))<1e-9);

  setSequence('SEQ',{steps:[],groups:[],roleGroup:{}});
  const rotRow={...fullRow,screw:false};
  const half=Math.SQRT1_2;
  applyPlaybackRuntimeRow(rotRow,{tt:0,timelineState:{rotation:{bolt:[0,half,0,half]},rotationPivot:{bolt:[1,2,3]}}});
  assert.equal(screwMesh.userData.timelineRotated,true);
  applyPlaybackRuntimeRow(rotRow,{tt:0,timelineState:null});
  assert.equal(screwMesh.userData.timelineRotated,false);
  assert.ok(screwMesh.quaternion.angleTo(new THREE.Quaternion())<1e-9);
});
