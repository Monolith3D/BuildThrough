import assert from 'node:assert/strict';
import { test } from 'node:test';
import { emptyGraph, normalizeJoin } from '../../server/joins/model.ts';
import type { Graph, Problem } from '../../server/joins/model.ts';
import type { Occurrence, Project, Sample } from '../../server/joins/project.ts';
import { buildModel } from '../../server/joins/resolve.ts';
import { presentationProblems } from '../../server/joins/views.ts';
import { compileGraph } from '../../server/joins/compile.ts';
import { IDENTITY } from '../../server/joins/working.ts';
import type { Box } from '../../server/joins/vec.ts';

function fixture(verb:'unscrew'|'retighten', separate:boolean, authored:boolean) {
  const bounds:Box={min:[-1,-1,-1],max:[1,1,1]};
  const occ=new Map<string,Occurrence>(['receiver','body','screw1','screw2'].map(id=>[id,{
    key:'occ|'+id,occId:id,geomId:id,name:id,path:[id],scope:[],world:IDENTITY,
    box:bounds,local:bounds,center:[0,0,0],fastener:id.startsWith('screw')?{axis:[0,0,1],head:[0,0,1]}:null,deflection:null,
  }]));
  const sample:Sample={key:'one',params:{},family:'one',label:'one',code:'one',evaluation:'one',occIds:new Set(occ.keys()),seatsHash:'made',stored:true,seat:id=>occ.get(id)};
  const project={dataset:'fastener-teaching',projectId:'fastener-teaching',root:process.cwd(),occ,samples:[sample],checkSamples:new Map([['one',sample]]),references:new Map(),space:{axes:[],dimensions:[]},connections:[],connectionsOf:new Map(),evaluator:null,factsHash:'made',contentHash:'made',deflectionFile:'',omitted:new Set()}as unknown as Project;
  const graph:Graph=emptyGraph(project.dataset),problems:Problem[]=[];
  const target=verb==='unscrew'?'loosen':'tighten';
  graph.joins=[
    {id:'body',base:{result:'rest'},inputs:[{part:{occ:['body']},how:{kind:'place',dir:'+z',distance:20}}]},
    {id:'screws',base:{result:'body'},inputs:[{part:{occ:['screw1','screw2']},how:{kind:'screw',dir:'+z',distance:10}}]},
    {id:'loosen',verb:'unscrew',base:{result:'screws'},parts:[{occ:['screw1','screw2']}],distance:1},
    {id:'tighten',verb:'retighten',base:{result:'loosen'},parts:[{occ:['screw1','screw2']}],distance:1},
  ].map(j=>{const n=normalizeJoin(j,problems);assert.ok(n);return n;});
  const join=graph.joins.find(j=>j.id===target);assert.ok(join);
  if(separate)join.parts=[{occ:['screw1']},{occ:['screw2']}];
  graph.presentation={steps:Object.fromEntries(graph.joins.map(j=>[j.id,{title:j.id}]))};
  assert.ok(graph.presentation.steps);
  if(authored)graph.presentation.steps[target]={title:'Work on the first end',heads:['Work on the second end'],
    teaching:{batches:[[0],[1]]},camera:{view:'LEFT',reason:'Show the first end.',heads:{'1':{view:'RIGHT',reason:'Show the second end.'}}}};
  assert.deepEqual(problems,[]);
  return {project,graph,target};
}

for(const verb of ['unscrew','retighten']as const)test(`explicit ${verb} selector batches retain both existing head owners`,()=>{
  const {project,graph,target}=fixture(verb,true,true);
  assert.deepEqual(presentationProblems(graph),[],'the authoring API must accept the same selector batches the compiler plays');
  const model=buildModel(project,graph);
  assert.deepEqual(model.problems.filter(p=>!p.warning),[]);
  assert.deepEqual(model.samples.flatMap(s=>s.problems).filter(p=>!p.warning),[]);
  const compiled=compileGraph(model,{beatMs:400});
  assert.deepEqual(compiled.errors,[]);
  const slots=compiled.cameraSlots.filter(s=>s.join===target&&!s.follower);
  assert.equal(slots.length,2,'the installed fasteners need their two separately taught work views');
  const seq=compiled.doc['seq']as {steps:{key:string;title:string}[]};
  assert.deepEqual(slots.map(s=>seq.steps.find(st=>st.key===s.key)?.title),['Work on the first end','Work on the second end']);
});

for(const separate of [false,true])test(`untaught retightening keeps one train with ${separate?'two selectors':'one selector'}`,()=>{
  const {project,graph,target}=fixture('retighten',separate,false);
  const compiled=compileGraph(buildModel(project,graph),{beatMs:400});
  assert.deepEqual(compiled.errors,[]);
  assert.equal(compiled.cameraSlots.filter(s=>s.join===target&&!s.follower).length,1);
});
