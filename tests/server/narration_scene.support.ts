import fs from 'node:fs';
import path from 'node:path';
import { emptyGraph,normalizeJoin } from '../../server/joins/model.ts';
import type { Graph,Problem } from '../../server/joins/model.ts';
import type { Occurrence,Project,Sample } from '../../server/joins/project.ts';
import type { Vec3 } from '../../server/joins/vec.ts';
export function sceneFixture(root:string):{project:Project;graph:(joins:Record<string,unknown>[])=>Graph}{
  const box=(id:string,name:string,x:number,z=0):Occurrence=>({key:'occ|'+id,occId:id,geomId:'geo_'+name,name,path:[id],scope:[],world:[[1,0,0,x],[0,1,0,0],[0,0,1,z],[0,0,0,1]],box:{min:[x,0,z],max:[x+10,10,z+10]},local:{min:[0,0,0],max:[10,10,10]},center:[x+5,5,z+5],fastener:null,deflection:null});
  const occ=new Map(['block','pin','ring','pad1','pad2','washer1','washer2','donor'].map((id,i)=>[id,box(id,id.replace(/\d+$/,''),id.startsWith('pad')?100+(Number(id.slice(-1))-1)*50:id.startsWith('washer')?100+(Number(id.slice(-1))-1)*50:i*20,id.startsWith('washer')?10:0)]));
  const donor=occ.get('donor');if(!donor)throw Error('missing fixture donor');
  donor.narration={descriptor:'donor',source:{file:'source.step',sha256:'0'.repeat(64)},path:'source',transform:[1,0,0,0,0,1,0,0,0,0,1,0,0,0,0,1]};
  const sample:Sample={key:'one',params:{size:'one'},family:'one',label:'one',code:'one',evaluation:'one',occIds:new Set([...occ.keys()].filter(id=>id!=='donor')),narration:new Map([['donor',donor]]),seatsHash:'one',stored:true,seat:id=>occ.get(id)};
  const project:Project={dataset:'narration-test',projectId:'narration-test',root,occ,samples:[sample],checkSamples:new Map([['one',sample]]),space:{axes:[{id:'size',values:['one']}],dimensions:[],source:'declared'},references:new Map(),connections:[],connectionsOf:new Map(),evaluator:null,factsHash:'one',contentHash:'one',deflectionFile:'',background:new Set()};
  fs.mkdirSync(path.join(root,'core'),{recursive:true});fs.mkdirSync(path.join(root,'variants/projects/narration-test'),{recursive:true});
  fs.writeFileSync(path.join(root,'core/datasets.registry.json'),JSON.stringify({datasets:{'narration-test':{manifest:'variants/projects/narration-test/manifest.json',smartObjects:'variants/projects/narration-test/smart_objects.json'}}}));
  fs.writeFileSync(path.join(root,'variants/projects/narration-test/smart_objects.json'),JSON.stringify({format:'monolith-smart-objects-v1',descriptors:{belt:{kind:'belt',states:{loose:{},wrapped:{},tight:{}}}}}));
  return {project,graph:joins=>{
    const graph=emptyGraph(project.dataset),problems:Problem[]=[];
    graph.joins=joins.map(j=>{const join=normalizeJoin(j,problems);if(!join)throw Error(JSON.stringify(problems));return join;});
    if(problems.length)throw Error(JSON.stringify(problems));
    graph.presentation.steps=Object.fromEntries(graph.joins.map(j=>[j.id,{title:j.id,copies:'Repeat '+j.id}]));return graph;
  }};
}
export const sceneGuideJoins:Record<string,unknown>[]=[
  {id:'belt',verb:'smart',descriptor:'belt',initial:'loose',chapter:'Wrap'},
  {id:'wrap',verb:'state',sets:{belt:'wrapped'},chapter:'Wrap'},
  {id:'inspect_pin',verb:'inspect',parts:[{occ:['pin']}],chapter:'Check'},
  {id:'guide',verb:'tool',chapter:'Build',base:{part:{occ:['block']}},inputs:[{part:{occ:['pin']},how:{kind:'place',dir:[0,0,-1] as Vec3,distance:40}}]},
  {id:'ring',base:{result:'guide'},inputs:[{part:{occ:['ring']},how:{kind:'place',dir:[0,0,1],distance:10}}]},
  {id:'push',base:{result:'ring'},inputs:[{part:{occ:['pin']},how:{kind:'place',dir:[0,0,1],distance:25}}]},
  {id:'pads',chapter:'Pads',base:{part:{name:'pad'}},inputs:[{part:{name:'washer'},how:{kind:'place',dir:[0,0,1],distance:20}}]},
  {id:'tighten',verb:'state',sets:{belt:'tight'},chapter:'Finish'},
];
