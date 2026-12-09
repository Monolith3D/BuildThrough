import { test } from 'node:test';
import assert from 'node:assert/strict';
import { must } from './checked.js';

globalThis.location=({search:'',pathname:'/builder.html'}) as unknown as Location;

const { setModel }=await import('./state-model.js');
const { partialBuild }=await import('./state-doubles.support.ts');
const { filterPlaybackCellPlan }=await import('./consumer-player.js');
type CellPlan=NonNullable<ReturnType<typeof filterPlaybackCellPlan>>;
// One participant of a filtered plan, which the test expects to be there.
const planPart=(plan:CellPlan,key:string)=>must(must(plan.parts,'plan parts')[key],'plan part '+key);

const authored={
  span:1200,dur:600,stag:600,delay:0,transformOwned:true,
  parts:{
    deep:{slot:0,start:0,duration:600,stagger:600,spreadGroup:'stack',spread:5,spreadOrder:0,spreadOffset:0,spreadMin:-1,spreadMax:1},
    shallow:{slot:1,start:600,duration:600,stagger:600,spreadGroup:'stack',spread:5,spreadOrder:1,spreadOffset:8,spreadMin:-2,spreadMax:2},
    independent:{slot:0,start:90,duration:400,stagger:0},
  },
};
test('Builder preserves the compiled transform plan', () => {
  setModel('BUILD', null);
  const full=must(filterPlaybackCellPlan(authored,0,600),'filtered cell plan');
  assert.equal(full.stag,600,'Builder preserves the compiled transform stagger');
  assert.equal(planPart(full,'shallow').start,600,'Builder preserves the compiled participant onset');
  assert.equal(planPart(full,'shallow').spreadOffset,8,'Builder preserves geometry-aware magazine staging');
  assert.equal(planPart(full,'independent').start,90,'independent transforms keep their own onset');
  assert.equal(planPart(full,'independent').duration,400,'independent transforms keep their own duration');
  assert.equal(full.span,1200,'the filtered plan span is derived from unchanged part timings');
});

test('Builder filters the compiled plan to retained parts only', () => {
  setModel('registry', new Map([
    ['deep',{members:new Set([0]),meshes:[]}],
    ['shallow',{members:new Set([0]),meshes:[]}],
    ['independent',{members:new Set([0]),meshes:[]}],
  ]));
  setModel('BUILD', partialBuild({keep:new Set(['shallow','independent']),variants:new Set([0])}));
  const narrowed=must(filterPlaybackCellPlan(authored,0,600),'filtered cell plan');
  assert.equal(Object.keys(must(narrowed.parts,'plan parts')).join(','),'shallow,independent','Builder filters the compiled plan to retained parts only');
  assert.equal(planPart(narrowed,'shallow').slot,1,'filtering does not recompact authored participant slots');
  assert.equal(planPart(narrowed,'shallow').start,600,'filtering does not reconstruct motion order');
  assert.equal(planPart(narrowed,'shallow').spreadOffset,8,'filtering does not invent a new spread queue');
});

test('S4: native three and seven member batches load one directed leg, the queue staged and fed on its checked path in the Builder',async()=>{
  const THREE=await import('three');
  const {emptyGraph,normalizeJoin}=await import('../server/joins/model.ts');
  const {buildModel}=await import('../server/joins/resolve.ts');
  const {compileGraph}=await import('../server/joins/compile.ts');
  const {IDENTITY}=await import('../server/joins/working.ts');
  const {hydrateTimelineRuntime,timelineRecord}=await import('./stage-timeline.js');
  const {setSequence}=await import('./state-sequence.js');
  const {setCursor}=await import('./state-cursor.js');
  const {setMatrix}=await import('./state-matrix.js');
  const {setAuthored}=await import('./state-authored.js');
  const {setSurfaces}=await import('./state-surfaces.js');
  const {setPlayer}=await import('./state-player.js');
  const {MODEL_STATE}=await import('./state-model.js');
  const {ST}=await import('./state.js');
  const {indexOccurrenceSlots}=await import('./instance.js');
  const {consumerStepTiming,applyConsumerState,applyConsumerMotionJobs}=await import('./consumer-player.js');
  for(const count of [3,7]) for(const batched of [false,true]) {
    const ids=['pin',...Array.from({length:count},(_,n)=>'member'+n),...(batched?['cover']:[])];
    // The pin runs through the members it carries: a stack's pieces sit on its carrier, within its length.
    const top=(id:string,n:number)=>id==='pin'?count*4+1:n*4+1;
    const occ=new Map(ids.map((id,n)=>[id,{occId:id,key:'occ|'+id,geomId:id,name:id,path:[id],scope:[],world:IDENTITY,
      box:{min:[-1,-1,n*4-1],max:[1,1,top(id,n)]},center:[0,0,(n*4-1+top(id,n))/2],fastener:null,deflection:null}]));
    const sample={key:'queue',params:{},family:'queue',label:'Queue',code:'queue',evaluation:'fixture',occIds:new Set(ids),seatsHash:'queue',seat:(id:string)=>occ.get(id),stored:true};
    const project={dataset:'queue',projectId:'Queue',root:'',occ,space:{axes:[],dimensions:[],source:'declared'},samples:[sample],checkSamples:new Map([[sample.family,sample]]),evaluator:null,deflectionFile:'',factsHash:'',connections:[],connectionsOf:new Map(),contentHash:'queue',references:new Map(),omitted:new Set()};
    const graph=emptyGraph('queue'),problems:import('../server/joins/model.ts').Problem[]=[];
    graph.joins=[normalizeJoin({id:'load',base:{part:{occ:['pin']}},inputs:[
      {carrier:{occ:['pin']},stack:ids.filter(id=>id.startsWith('member')).map(id=>({occ:[id]})),how:{kind:'stack',dir:'+z',distance:26,spread:12}},
      ...(batched?[{part:{occ:['cover']},how:{kind:'place',dir:'+z',distance:26}}]:[]),
    ]},problems)!];
    // Teaching order is presentation, beside the join.
    // Batched with an ordinary input, the stack is taught without magazines: one ordered train of slots.
    if(batched) graph.presentation={steps:{load:{teaching:{batches:[[0,1]],magazine:false}}}};
    assert.deepEqual(problems,[]);
    const model=buildModel(project as unknown as import('../server/joins/project.ts').Project,graph),compiled=compileGraph(model);
    assert.deepEqual(model.samples[0]!.problems,[]);assert.deepEqual(compiled.errors,[]);
    const scene=new THREE.Group();
    setModel('registry',new Map(ids.map((id,n)=>{
      const mesh=new THREE.Mesh(new THREE.BoxGeometry(2,2,2),new THREE.MeshBasicMaterial());
      mesh.userData.seat=new THREE.Vector3(0,0,n*4);mesh.userData.cellVi=0;scene.add(mesh);
      return ['occ|'+id,{geomId:id,meshes:[mesh],members:new Set([0]),vi:0}];
    })));
    setModel('variants',[{vi:0,vkey:'queue',label:'Queue'}]);setModel('VIEW_BUILD',null);
    setModel('BUILD',partialBuild({variants:new Set([0]),keep:new Set(ids.map(id=>'occ|'+id))}));
    setCursor('previewVariant',0);setMatrix('MAT',null);setSequence('seqRev',count*10+Number(batched));
    setAuthored('AUTHORED',{} as import('./state-authored.js').AuthoredFields['AUTHORED']);
    setSurfaces('configOn',false);setPlayer('unison',null);
    ST.spreadRoot=scene;ST._logicalBuildPaths=null;Reflect.set(ST,'_aoCache',undefined);ST.fitPass=false;
    ST._ucM4=new THREE.Matrix4();ST.camera=new THREE.PerspectiveCamera(35,16/9,.1,1000);ST.camera.position.set(0,0,100);
    ST.controls={target:new THREE.Vector3()} as unknown as typeof ST.controls;
    ST.canvas={clientWidth:1920,clientHeight:1080} as unknown as typeof ST.canvas;
    const seq=hydrateTimelineRuntime(compiled.doc['seq'] as import('./stage-timeline.js').TimelineSequence);
    setSequence('SEQ',seq);indexOccurrenceSlots(MODEL_STATE.registry);
    const ops=model.samples[0]!.operations.get('load')!,span=ops.length*500;
    assert.equal(consumerStepTiming(0).span,span);
    const record=must(timelineRecord(seq,0),'native queue record');
    assert.ok(ops.every(op=>record.bridgeFinish.visible.includes('occ|'+op.movers[0])));
    const frames=[0,...ops.flatMap((_op,n)=>[n*500+250,(n+1)*500]),0,span,span/2,0];
    for(const elapsed of frames) {
      applyConsumerState(0,elapsed/span);
      const builder=ops.map(op=>MODEL_STATE.registry.get('occ|'+op.movers[0])!.meshes[0]!.position.toArray());
      ops.forEach((op,n)=>{
        // The Builder stages the queue by its spread and feeds it forward as each piece goes in: every piece starts
        // where the checks staged it, stays on the checked line from there to its seat, and is home after its window.
        const centre=occ.get(op.movers[0]??'')?.center??[0,0,0],offset=(builder[n]??[]).map((v,k)=>v-(centre[k]??0));
        const from=op.start.offset,to=op.end.offset,line=to.map((v,k)=>v-(from[k]??0)),length=Math.hypot(...line);
        const t=offset.reduce((sum,v,k)=>sum+(v-(from[k]??0))*(line[k]??0),0)/(length*length);
        const off=Math.hypot(...offset.map((v,k)=>v-((from[k]??0)+(line[k]??0)*t)));
        const detail=JSON.stringify({count,batched,elapsed,n,builder:builder[n],from,to});
        assert.ok(off<1e-5&&t>-1e-6&&t<1+1e-6,'on the checked path: '+detail);
        if(elapsed===0) assert.ok(Math.abs(t)<1e-6,'starts where the checks staged it: '+detail);
        if(elapsed>=(n+1)*500) assert.ok(Math.abs(t-1)<1e-6,'home after its window: '+detail);
        if(elapsed<=n*500) assert.ok(t<1e-6||n>0,'not ahead of its window: '+detail);
        assert.equal(MODEL_STATE.registry.get('occ|'+op.movers[0])!.meshes[0]!.visible,true);
      });
    }
    // Held manual substeps rewind the selected slot without moving later queued peers.
    applyConsumerState(0,0);
    applyConsumerMotionJobs(0,[{step:0,win:[0,500],q:.5,keys:['occ|member0']}]);
    for(const op of ops.slice(1)) {
      const mesh=MODEL_STATE.registry.get('occ|'+op.movers[0])!.meshes[0]!;
      assert.ok(Math.abs(mesh.position.z-occ.get(op.movers[0]!)!.center[2]!-op.start.offset[2])<1e-5);
    }
  }
});
