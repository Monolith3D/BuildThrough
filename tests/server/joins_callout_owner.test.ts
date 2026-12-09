import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildModel } from '../../server/joins/resolve.ts';
import { compileGraph } from '../../server/joins/compile.ts';
import {presentationProblems} from '../../server/joins/views.ts';
import { emptyGraph, normalizeJoin, normalizeStepPresentation } from '../../server/joins/model.ts';
import type { Problem } from '../../server/joins/model.ts';
import type { Occurrence, Project, Sample } from '../../server/joins/project.ts';
globalThis.location={search:'',pathname:'/builder.html'} as Location;
const {builderCalloutName}=await import('../../core/callout-name.js');
const {stepSetUnitName}=await import('../../core/playback-units.js');
const {setModel}=await import('../../core/state-model.js');
const {validateStageTimelineSequence}=await import('../../core/stage-timeline.js');
type Track={id:string;target:string;channel:string;startMs:number;durationMs:number;from:number[];to:number[];set?:string;setName?:string;calloutOwner?:string;behaviors?:Record<string,unknown>};
type Segment={stepKey:string;sets?:unknown[];tracks:Track[]};
type Seq={steps:{key:string;stageId:string}[];stageTimelines:Record<string,{segments:Segment[];smartObjects?:unknown[]}>;groups?:unknown[];stageOrder?:string[]};
type CalloutSeq=Parameters<typeof builderCalloutName>[0];

// A carrier (an extrusion with its plate) brought with two screws put in held, mounted whole, then retightened: the held
// screws move in their own sets (their own stand-off), yet the callout names the whole input by its label.
const part=(id:string,name:string,at:number[],size:number[],axis?:number[]):Occurrence=>{
  const half=size.map(v=>v/2);
  return {key:'occ|'+id,occId:id,geomId:'geo_'+id,name,path:[id],scope:[],world:[[1,0,0,at[0]??0],[0,1,0,at[1]??0],[0,0,1,at[2]??0],[0,0,0,1]],
    box:{min:at.map((v,i)=>v-(half[i]??0)),max:at.map((v,i)=>v+(half[i]??0))},local:{min:half.map(v=>-v),max:half},center:at,
    fastener:axis?{axis,head:axis}:null,deflection:null} as unknown as Occurrence;
};
const occ=new Map<string,Occurrence>([part('body','Extrusion',[0,0,0],[40,40,20]),part('cargo','Plate',[0,0,15],[40,40,10]),
  part('screw_a','M3x20 SHCS',[-10,0,-5],[3,3,20],[0,0,-1]),part('screw_b','M3x16 BHCS',[10,0,-5],[3,3,20],[1,0,0]),part('frame','Frame',[0,0,-30],[200,20,20])].map(p=>[p.occId,p]));
setModel('registry',new Map([...occ].map(([id,p])=>['occ|'+id,{comp:p.name,name:p.name,meshes:[]}])) as never);
const sample={key:'mount=E',params:{mount:'E'},family:'mount=E',label:'E',code:'E',evaluation:'mount=E',occIds:new Set(occ.keys()),seatsHash:'E',stored:true,seat:(id:string)=>occ.get(id)} as unknown as Sample;
const project={dataset:'manuals',projectId:'manuals',root:'.',occ,samples:[sample],checkSamples:new Map([['mount=E',sample]]),references:new Map(),space:{axes:[{id:'mount',values:['E']}],dimensions:[],source:'matrix'},connections:[],connectionsOf:new Map(),evaluator:null,factsHash:'one',contentHash:'one',deflectionFile:'',omitted:new Set()} as unknown as Project;
const compile=(label:string):Seq=>{
  const graph=emptyGraph('manuals'),problems:Problem[]=[];
  graph.joins=[
    {id:'carrier',chapter:'Prepare',base:{part:{occ:['body']}},inputs:[{part:{occ:['cargo']},how:{kind:'place',dir:'+z',distance:30}},
      {part:{occ:['screw_a','screw_b']},how:{kind:'place',dir:'-z',distance:40},together:true,held:true}],name:'Carrier'},
    {id:'frame',verb:'reference',parts:[{occ:['frame']}]},
    {id:'mount',chapter:'Mount',base:{result:'frame'},inputs:[{result:'carrier',how:{kind:'place',dir:'+z',distance:40}}]},
    {id:'tighten',verb:'retighten',chapter:'Mount',base:{result:'mount'},parts:[{occ:['screw_a','screw_b']}],distance:2.5},
  ].map(j=>normalizeJoin(j,problems)).filter(j=>!!j);
  graph.presentation={steps:{mount:{labels:{'0':label}}}};
  assert.deepEqual(problems,[]);
  const model=buildModel(project,graph);assert.deepEqual(model.problems.filter(p=>!p.warning),[]);
  const compiled=compileGraph(model,{beatMs:500,headCameras:false});assert.deepEqual(compiled.errors,[]);
  return (compiled.doc as {seq:Seq}).seq;
};
const segmentOf=(seq:Seq,key='js_mount'):Segment=>{const step=seq.steps.find(s=>s.key===key);const found=step?seq.stageTimelines[step.stageId]?.segments.find(s=>s.stepKey===key):undefined;assert.ok(found,key);return found;};
const keys=['body','cargo','screw_a','screw_b'].map(id=>'occ|'+id);

for(const label of ['Loaded top extrusion','Stepper plate with captive screw','CPAP and electronics assembly'])test(`a carrier with held screws is called by its input label: ${label}`,()=>{
  const seq=compile(label),tracks=segmentOf(seq).tracks.filter(t=>t.channel==='translation');
  const of=(id:string):Track=>{const t=tracks.find(x=>x.target==='occ|'+id);assert.ok(t,id);return t;};
  // The physical motion is untouched: held screws keep their own sets and stand-offs, arriving with the carrier.
  assert.notEqual(of('screw_a').set,of('body').set);assert.notEqual(of('screw_a').set,of('screw_b').set);
  assert.deepEqual(of('body').to,[0,0,0]);assert.deepEqual(of('screw_a').to,[0,0,-2.5]);assert.deepEqual(of('screw_b').to,[2.5,0,0]);
  assert.deepEqual(of('screw_a').from,of('body').from);assert.equal(of('screw_a').behaviors?.['screwIn'],undefined);
  assert.equal(of('screw_a').setName,undefined,'a held set carries no name of its own');
  assert.ok(of('screw_a').calloutOwner&&of('screw_a').calloutOwner===of('body').calloutOwner,'held screws belong to the carrier input');
  const index=seq.steps.findIndex(s=>s.key==='js_mount');
  assert.equal(builderCalloutName(seq as unknown as CalloutSeq,index,keys),label);
  assert.equal(stepSetUnitName(seq as never,index,keys,key=>occ.get(key.slice(4))?.name??''),label);
});

const track=(id:string,target:string,set:string,name:string|undefined,owner?:string):Track=>({id,target,channel:'translation',startMs:0,durationMs:500,from:[0,0,40],to:[0,0,0],set,...(name?{setName:name}:{}),...(owner?{calloutOwner:owner}:{})});
const sequence=(tracks:Track[]):CalloutSeq=>({groups:[],steps:[{key:'s',stageId:'st'}],stageOrder:['st'],stageTimelines:{st:{segments:[{stepKey:'s',sets:[],tracks}]}}}) as unknown as CalloutSeq;

test('a held screw asked about alone keeps its own name, and a held suffix alone implies nothing',()=>{
  const seq=sequence([track('a','occ|body','main','Loaded unit','input_s_0'),track('b','occ|screw_a','main_held',undefined,'input_s_0')]);
  assert.equal(builderCalloutName(seq,0,['occ|screw_a']),'M3x20 SHCS');
  assert.equal(builderCalloutName(seq,0,['occ|body','occ|screw_a']),'Loaded unit');
  assert.equal(builderCalloutName(sequence([track('a','occ|body','main','Loaded unit'),track('b','occ|screw_a','main_held',undefined)]),0,['occ|body','occ|screw_a']),'2 parts');
  assert.equal(builderCalloutName(sequence([track('a','occ|body','legacy','Legacy unit'),track('b','occ|cargo','legacy','Legacy unit')]),0,['occ|body','occ|cargo']),'Legacy unit');
  assert.equal(stepSetUnitName(sequence([]) as never,0,['x','y'],()=>'M3x8 FHCS'),'2x M3x8 FHCS');
});

test('the owner is checked by the sequence validator',()=>{
  const seq=compile('Loaded unit');
  assert.deepEqual(validateStageTimelineSequence(seq as never),[]);
  const bad=structuredClone(seq),first=segmentOf(bad).tracks[0];assert.ok(first);(first as unknown as {calloutOwner:number}).calloutOwner=3;
  assert.ok(validateStageTimelineSequence(bad).some((e:string)=>e.includes('calloutOwner must be non-empty')));
});

// Two configurations bring a shared screw with different brackets (different inputs, one label). The one screw track the
// configurations share has no single owner: it reads as it did without owners, and both configurations name the bracket.
for(const held of [false,true])test(`a shared part two configurations bring with different inputs names alike in both${held?' (held)':''}`,()=>{
  const two=new Map<string,Occurrence>([part('body_a','Plate A',[0,0,0],[40,40,10]),part('body_b','Plate B',[0,0,0],[40,40,10]),part('screw','M3x20 SHCS',[0,0,-5],[3,3,20],[0,0,-1]),part('frame','Frame',[0,0,-30],[200,20,20])].map(p=>[p.occId,p]));
  setModel('registry',new Map([...two].map(([id,p])=>['occ|'+id,{comp:p.name,name:p.name,meshes:[]}])) as never);
  const samples=['a','b'].map(v=>(({key:'mount='+v,params:{mount:v},family:'mount='+v,label:v,code:v,evaluation:'mount='+v,occIds:new Set(['body_'+v,'screw','frame']),seatsHash:v,stored:true,seat:(id:string)=>two.get(id)})));
  const configured={...project,occ:two,samples,checkSamples:new Map(samples.map(s=>[s.family,s])),space:{axes:[{id:'mount',values:['a','b']}],dimensions:[],source:'matrix'}} as unknown as Project;
  const graph=emptyGraph('manuals'),problems:Problem[]=[];
  graph.joins=[...['a','b'].map(v=>({id:'carrier_'+v,chapter:'Prepare',base:{part:{occ:['body_'+v]}},inputs:[{part:{occ:['screw']},how:{kind:'place',dir:'-z',distance:40},...(held?{held:true}:{})}],name:'Bracket '+v})),
    {id:'frame',verb:'reference',parts:[{occ:['frame']}]},
    {id:'mount',chapter:'Mount',base:{result:'frame'},inputs:['a','b'].map(v=>({result:'carrier_'+v,how:{kind:'place',dir:'+z',distance:40}}))},
    {id:'tighten',verb:'retighten',chapter:'Mount',base:{result:'mount'},parts:[{occ:['screw']}],distance:2.5}].map(j=>normalizeJoin(j,problems)).filter(j=>!!j);
  graph.presentation={steps:{mount:{labels:{'0':'Loaded bracket','1':'Loaded bracket'},teaching:{batches:[[0,1]]}}}};
  assert.deepEqual(problems,[]);
  const compiled=compileGraph(buildModel(configured,graph),{beatMs:500,headCameras:false});assert.deepEqual(compiled.errors,[]);
  const seq=(compiled.doc as {seq:Seq}).seq,index=seq.steps.findIndex(s=>s.key==='js_mount');
  const names=['a','b'].map(v=>builderCalloutName(seq as unknown as CalloutSeq,index,['occ|body_'+v,'occ|screw']));
  if(!held) assert.deepEqual(names,['Loaded bracket','Loaded bracket']);
  else assert.equal(names[0],names[1],'neither configuration is named by the other\'s input');
  setModel('registry',new Map([...occ].map(([id,p])=>['occ|'+id,{comp:p.name,name:p.name,meshes:[]}])) as never);
});

function mixedTrains(label?:string,scope='concurrent:0') {
  const graph=emptyGraph('manuals'),problems:Problem[]=[];
  graph.joins=[
    {id:'carrier',chapter:'Prepare',base:{part:{occ:['body']}},inputs:[{part:{occ:['cargo']},how:{kind:'place',dir:'+z',distance:30}}],name:'Carrier'},
    {id:'fit',chapter:'Mount',base:{part:{occ:['frame']}},inputs:[{result:'carrier',how:{kind:'place',dir:'+z',distance:40}},{part:{occ:['screw_a']},how:{kind:'place',dir:'-z',distance:40}},{part:{occ:['screw_b']},how:{kind:'place',dir:'-z',distance:40}}]},
  ].map(raw=>{const j=normalizeJoin(raw,problems);assert.ok(j);return j;});
  graph.presentation={steps:{carrier:{title:'Prepare the carrier'},fit:normalizeStepPresentation({title:'Fit the carrier and fasteners',teaching:{batches:[[0],[1,2]],concurrent:[[0,1]],magazine:false},...(label?{labels:{[scope]:label}}:{})},'fit',problems)}};
  assert.deepEqual(problems,[]);
  const model=buildModel(project,graph);assert.deepEqual(presentationProblems(model.graph),[]);const out=compileGraph(model);assert.deepEqual(out.errors,[]);
  return (out.doc as {seq:Seq}).seq;
}
test('a neutral aggregate callout names mixed concurrent trains without pooling their motion',()=>{
  const bare=mixedTrains(),named=mixedTrains('Carrier hardware'),a=segmentOf(bare,'js_fit'),b=segmentOf(named,'js_fit');
  assert.deepEqual(b.tracks,a.tracks,'semantic collection labels never change physical tracks or timing');
  const index=named.steps.findIndex(s=>s.key==='js_fit');
  assert.equal(builderCalloutName(named as unknown as CalloutSeq,index,keys),'Carrier hardware');
  assert.equal(builderCalloutName(named as unknown as CalloutSeq,index,['occ|screw_a']),'M3x20 SHCS');
  assert.deepEqual(validateStageTimelineSequence(named as never),[]);
});

test('aggregate labels leave individual part names intact and reject missing teaching scopes',()=>{
  const seq=mixedTrains('Mounting fasteners','batch:1'),index=seq.steps.findIndex(s=>s.key==='js_fit');
  assert.equal(builderCalloutName(seq as unknown as CalloutSeq,index,['occ|screw_a','occ|screw_b']),'Mounting fasteners');
  assert.equal(builderCalloutName(seq as unknown as CalloutSeq,index,['occ|screw_a']),'M3x20 SHCS');
  for(const scope of ['batch:9','concurrent:1','arbitrary:0'])assert.throws(()=>mixedTrains('Hardware',scope),/BAD_SHAPE/);
});

// A beat of two moves (a post slides in, then the carrier with its held screws): the beat plays its moves one after the
// other, and the held screws ride in the carrier's slot (slotSet), as the checks sweep them, never in slots of their own.
test('held screws of a unit arriving second in a beat play in its slot',()=>{
  const four=new Map<string,Occurrence>([...occ,['post',part('post','Post',[60,0,-10],[10,10,20])]]);
  setModel('registry',new Map([...four].map(([id,p])=>['occ|'+id,{comp:p.name,name:p.name,meshes:[]}])) as never);
  const withPost={...project,occ:four,samples:[{...sample,occIds:new Set(four.keys())}],checkSamples:new Map([['mount=E',{...sample,occIds:new Set(four.keys())}]])};
  const graph=emptyGraph('manuals'),problems:Problem[]=[];
  graph.joins=[
    {id:'carrier',chapter:'Prepare',base:{part:{occ:['body']}},inputs:[{part:{occ:['cargo']},how:{kind:'place',dir:'+z',distance:30}},
      {part:{occ:['screw_a','screw_b']},how:{kind:'place',dir:'-z',distance:40},together:true,held:true}],name:'Carrier'},
    {id:'frame',verb:'reference',parts:[{occ:['frame']}]},
    {id:'mount',chapter:'Mount',base:{result:'frame'},inputs:[{part:{occ:['post']},how:{kind:'place',dir:'+y',distance:35}},{result:'carrier',how:{kind:'place',dir:'+z',distance:40}}]},
    {id:'tighten',verb:'retighten',chapter:'Mount',base:{result:'mount'},parts:[{occ:['screw_a','screw_b']}],distance:2.5},
  ].map(j=>normalizeJoin(j,problems)).filter(j=>!!j);
  graph.presentation={steps:{mount:{labels:{'1':'Loaded carrier'},teaching:{batches:[[0,1]]}}}};
  assert.deepEqual(problems,[]);
  const compiled=compileGraph(buildModel(withPost,graph),{beatMs:500,headCameras:false});assert.deepEqual(compiled.errors,[]);
  const seq=(compiled.doc as {seq:Seq}).seq,tracks=segmentOf(seq).tracks.filter(t=>t.channel==='translation') as (Track&{xf?:string;slotSet?:string})[];
  const of=(id:string)=>{const t=tracks.find(x=>x.target==='occ|'+id);assert.ok(t,id);return t;};
  assert.ok(of('post').xf&&of('post').xf===of('body').xf,'the post and the carrier are one staggered train');
  assert.notEqual(of('post').set,of('body').set);
  for(const screw of ['screw_a','screw_b']){
    assert.notEqual(of(screw).set,of('body').set,'a held screw keeps its own set');
    assert.equal(of(screw).slotSet,of('body').set,'and plays in its carrier slot');
  }
  assert.equal(of('body').slotSet,undefined);assert.equal(of('post').slotSet,undefined);
  const all=segmentOf(seq).tracks as (Track&{slotSet?:string})[];
  for(const t of all.filter(x=>x.target==='occ|screw_a'||x.target==='occ|screw_b')) if(t.set) assert.equal(t.slotSet,of('body').set,`${t.id}: every track of a held screw rides in the carrier slot`);
  assert.deepEqual(validateStageTimelineSequence(seq as never),[]);
  const bad=structuredClone(seq),screw=segmentOf(bad).tracks.find(t=>t.target==='occ|screw_a') as unknown as {slotSet:unknown};screw.slotSet='';
  assert.ok(validateStageTimelineSequence(bad).some((e:string)=>e.includes('slotSet must be non-empty')));
  setModel('registry',new Map([...occ].map(([id,p])=>['occ|'+id,{comp:p.name,name:p.name,meshes:[]}])) as never);
});
