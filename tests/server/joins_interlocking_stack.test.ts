import assert from 'node:assert/strict';
import {test} from 'node:test';
import {emptyGraph,normalizeJoin} from '../../server/joins/model.ts';
import type {Problem} from '../../server/joins/model.ts';
import type {Occurrence,Project,Sample} from '../../server/joins/project.ts';
import {buildModel} from '../../server/joins/resolve.ts';
import {compileGraph} from '../../server/joins/compile.ts';

function fixture(overlap=true){
  const occ=new Map<string,Occurrence>(['frame','body','cap'].map((id,i)=>{const z=i*5;return[id,{key:'occ|'+id,occId:id,geomId:id,name:id,path:[id],scope:[],world:[[1,0,0,0],[0,1,0,0],[0,0,1,z],[0,0,0,1]],center:[0,0,z],box:{min:[-4,-4,z-1],max:[4,4,z+1]},local:{min:[-4,-4,-1],max:[4,4,1]},fastener:null,deflection:null}];}));
  const sample:Sample={key:'one',params:{},family:'one',label:'one',code:'one',evaluation:'one',occIds:new Set(occ.keys()),seatsHash:'one',stored:true,seat:id=>occ.get(id)};
  const project={dataset:'bench-test',projectId:'bench-test',root:process.cwd(),occ,samples:[sample],checkSamples:new Map([['one',sample]]),space:{axes:[],dimensions:[]},references:new Map(),connections:[],connectionsOf:new Map(),background:new Set(),contentHash:'one',factsHash:'one',evaluator:null} as unknown as Project;
  const graph=emptyGraph(project.dataset),problems:Problem[]=[];
  const body=occ.get('body'),cap=occ.get('cap'),frame=occ.get('frame');assert.ok(body);assert.ok(cap);assert.ok(frame);
  Object.assign(frame,{box:{min:[-1,-1,-30],max:[1,1,30]},local:{min:[-1,-1,-30],max:[1,1,30]}});
  Object.assign(body,{center:[0,0,10],world:[[1,0,0,0],[0,1,0,0],[0,0,1,10],[0,0,0,1]],box:{min:[-4,-4,overlap?-10:9],max:[4,4,overlap?30:11]}});
  Object.assign(cap,{center:[0,0,0],world:[[1,0,0,0],[0,1,0,0],[0,0,1,0],[0,0,0,1]],box:{min:[-4,-4,-1],max:[4,4,1]}});
  const joins=[{id:'unit',chapter:'Prepare',base:{part:{occ:['frame']}},inputs:[{stack:[{occ:['body']},{occ:['cap']}],axis:{dir:'+z',through:{part:{occ:['frame']},point:[0,0,0]}},how:{kind:'stack',distance:50}}]}];
  graph.joins=joins.map(raw=>normalizeJoin(raw,problems)).filter(j=>!!j);
  graph.presentation={steps:{unit:{title:'Fit the cap'}}};
  const model=buildModel(project,graph),sm=model.samples[0];assert.ok(sm);return{graph,model,sm,problems:[...problems,...model.problems,...sm.problems]};
}

test('overlapping interlocking axial envelopes retain authored order as unproven instead of a false physical refusal',()=>{
  const {problems,sm,model}=fixture();assert.deepEqual(problems.filter(p=>!p.warning),[]);
  assert.ok(problems.some(p=>p.code==='STACK_ORDER_UNPROVEN'&&p.warning));
  assert.deepEqual(sm.nodes.get('unit')?.instances[0]?.arrivals.map(a=>a.occ[0]),['body','cap']);
  assert.deepEqual(compileGraph(model).errors,[]);
});
test('reversed pieces with fully separated axial envelopes still refuse',()=>{
  assert.ok(fixture(false).problems.some(p=>p.code==='STACK_ORDER'&&!p.warning));
});
