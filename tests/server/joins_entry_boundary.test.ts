import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {test} from 'node:test';
import {box,writeGlb} from './glb.support.ts';
import type {Mesh} from './glb.support.ts';
import {emptyGraph,normalizeJoin} from '../../server/joins/model.ts';
import type {Problem} from '../../server/joins/model.ts';
import type {Occurrence,Project,Sample} from '../../server/joins/project.ts';
import {buildModel} from '../../server/joins/resolve.ts';
import {compileGraph} from '../../server/joins/compile.ts';
import {checkMotion,gateContext} from '../../server/joins/gate.ts';

function receiver(open:boolean):Mesh{
  const outline=open?[[-4,-4],[4,-4],[4,4],[2,4],[2,-2],[-2,-2],[-2,4],[-4,4]]:[[-4,-4],[4,-4],[4,4],[-4,4],[-2,-2],[2,-2],[2,2],[-2,2]],vertices= [-2,2].flatMap(z=>outline.map(([x,y])=>[x??0,y??0,z])),faces:number[][]=[];
  const quad=(a:number,b:number,c:number,d:number)=>faces.push([a,b,c],[a,c,d]);
  if(open){for(let i=0;i<8;i++){const j=(i+1)%8;quad(i,j,j+8,i+8);}for(const [a,b,c,d] of [[0,1,4,5],[0,5,6,7],[1,2,3,4]]){quad(a??0,d??0,c??0,b??0);quad((a??0)+8,(b??0)+8,(c??0)+8,(d??0)+8);}}
  else for(let i=0;i<4;i++){const j=(i+1)%4;quad(i,j,j+8,i+8);quad(i+4,i+12,j+12,j+4);quad(i,i+4,j+4,j);quad(i+8,j+8,j+12,i+12);}
  return{vertices,faces};
}
function fixture(open:boolean,meshPresent=true,invalid=false,internal=false){
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'joins-entry-boundary-')),occ=new Map<string,Occurrence>();
  for(const id of ['receiver','insert']){const half=id==='receiver'?(internal?[.5,.5,2]:[4,4,2]):[1.5,1.5,1];occ.set(id,{key:'occ|'+id,occId:id,geomId:id,name:id,path:[id],scope:[],world:[[1,0,0,0],[0,1,0,0],[0,0,1,0],[0,0,0,1]],box:{min:[-(half[0]??0),-(half[1]??0),-(half[2]??0)],max:[half[0]??0,half[1]??0,half[2]??0]},center:[0,0,0],fastener:null,deflection:null,...(id==='insert'?{directional:{axis:[0,0,1] as [number,number,number],trailing:[0,0,1] as [number,number,number],leadingRadius:1}}:{})});}
  fs.mkdirSync(path.join(root,'core'));fs.writeFileSync(path.join(root,'core/datasets.registry.json'),JSON.stringify({datasets:{fixture:{manifest:'manifest.json',lib:'library.glb'}}}));fs.writeFileSync(path.join(root,'face_groups.json'),'{}');
  fs.writeFileSync(path.join(root,'manifest.json'),JSON.stringify({parts:[...occ.values()].map(p=>({occId:p.occId,geomId:p.geomId,comp:p.geomId,obj:'components/'+p.geomId+'.obj'}))}));
  if(meshPresent){const mesh=receiver(open);if(internal)for(const p of mesh.vertices){p[0]=(p[0]??0)/8;p[1]=(p[1]??0)/8;}if(invalid)mesh.faces.splice(0,2);fs.writeFileSync(path.join(root,'library.glb'),writeGlb([['receiver',mesh],['insert',box([3,3,2])]]));}
  const sample:Sample={key:'one',params:{},family:'one',label:'one',code:'one',evaluation:'one',occIds:new Set(occ.keys()),seatsHash:'one',stored:true,seat:id=>occ.get(id)};
  const project={dataset:'fixture',projectId:'fixture',root,occ,samples:[sample],checkSamples:new Map([['one',sample]]),space:{axes:[],dimensions:[]},references:new Map(),connections:[],connectionsOf:new Map(),omitted:new Set(),contentHash:'one',factsHash:'one',evaluator:null} as unknown as Project;
  const graph=emptyGraph('fixture'),shape:Problem[]=[],join=normalizeJoin({id:'fit',base:{part:{occ:['receiver']}},inputs:[{part:{occ:['insert']},how:{kind:'place',dir:'-z',distance:20}}]},shape);assert.ok(join);assert.deepEqual(shape,[]);graph.joins=[join];graph.presentation={steps:{fit:{title:'Fit the directional part'}}};
  const model=buildModel(project,graph),compiled=compileGraph(model),warnings=model.samples.flatMap(s=>s.problems),findings=checkMotion(gateContext(compiled.doc,graph,{model}));return{root,warnings,findings};
}
test('an open ear gap does not invent a receiving bore from its bounding box',()=>{const f=fixture(true);try{assert.ok(!f.warnings.some(p=>p.code==='ARRIVAL_FROM_LEADING_SIDE'));assert.ok(f.warnings.some(p=>p.code==='ENTRY_THROUGH_OPEN_GAP'));}finally{fs.rmSync(f.root,{recursive:true,force:true});}});
test('a closed bore retains the directional arrival warning',()=>{const f=fixture(false);try{assert.ok(f.warnings.some(p=>p.code==='ARRIVAL_FROM_LEADING_SIDE'));assert.ok(f.findings.some(p=>p.code==='ARRIVAL_FROM_LEADING_SIDE'&&p.severity!=='unproven'));}finally{fs.rmSync(f.root,{recursive:true,force:true});}});
test('missing receiver geometry leaves direction unproven rather than proving a bore',()=>{const f=fixture(false,false);try{assert.ok(f.warnings.some(p=>p.code==='ENTRY_SIDE_UNPROVEN'));assert.ok(f.findings.some(p=>p.code==='ARRIVAL_FROM_LEADING_SIDE'&&p.severity==='unproven'));}finally{fs.rmSync(f.root,{recursive:true,force:true});}});

test('an incomplete receiver boundary cannot prove an open gap',()=>{const f=fixture(false,true,true);try{assert.ok(f.warnings.some(p=>p.code==='ENTRY_SIDE_UNPROVEN'));assert.ok(!f.warnings.some(p=>p.code==='ENTRY_THROUGH_OPEN_GAP'));}finally{fs.rmSync(f.root,{recursive:true,force:true});}});

test('a smaller annular member inside the arriving body does not invent a receiving bore',()=>{const f=fixture(false,true,false,true);try{assert.ok(f.warnings.some(p=>p.code==='ENTRY_SIDE_UNPROVEN'));assert.ok(!f.findings.some(p=>p.code==='ARRIVAL_FROM_LEADING_SIDE'&&p.severity!=='unproven'));}finally{fs.rmSync(f.root,{recursive:true,force:true});}});
