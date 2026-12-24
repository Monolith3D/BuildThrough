import assert from 'node:assert/strict';
import { test } from 'node:test';
import { linesOf, openAt, openPage } from './opened_guide.support.ts';
import { guideOf } from '../../core/guide.support.ts';
import type { BuildPage, Guide, PageMove } from '../../core/guide.ts';
import { must } from '../../server/checked.ts';
import { buildModel } from '../../server/joins/resolve.ts';
import { compileGraph } from '../../server/joins/compile.ts';
import {presentationProblems} from '../../server/joins/views.ts';
import { emptyGraph, normalizeJoin, normalizeStepPresentation } from '../../server/joins/model.ts';
import type { Problem } from '../../server/joins/model.ts';
import type { Occurrence, Project, Sample } from '../../server/joins/project.ts';
globalThis.location={search:'',pathname:'/builder.html'} as Location;
const {builderCalloutName}=await import('../../core/callout-name.js');
const {setModel}=await import('../../core/state-model.js');
const nameParts=(occ:ReadonlyMap<string,Occurrence>):unknown=>setModel('registry',new Map([...occ].map(([id,p])=>['occ|'+id,{comp:p.name,name:p.name,meshes:[]}])) as never);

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
nameParts(occ);
const sample={key:'mount=E',params:{mount:'E'},family:'mount=E',label:'E',code:'E',evaluation:'mount=E',occIds:new Set(occ.keys()),seatsHash:'E',stored:true,seat:(id:string)=>occ.get(id)} as unknown as Sample;
const project={dataset:'manuals',projectId:'manuals',root:'.',occ,samples:[sample],checkSamples:new Map([['mount=E',sample]]),references:new Map(),space:{axes:[{id:'mount',values:['E']}],dimensions:[],source:'matrix'},connections:[],connectionsOf:new Map(),evaluator:null,factsHash:'one',contentHash:'one',deflectionFile:'',background:new Set()} as unknown as Project;
const compile=(label:string):BuildPage=>{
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
  const {guide,errors}=compileGraph(model);assert.deepEqual(errors,[]);
  return openPage(guide,'js_mount');
};
const keys=['body','cargo','screw_a','screw_b'].map(id=>'occ|'+id);
const moveOf=(page:BuildPage,id:string)=>must(page.movesOf('occ|'+id).find(move=>move.to),id);

for(const label of ['Loaded top extrusion','Stepper plate with captive screw','CPAP and electronics assembly'])test(`a carrier with held screws is called by its input label: ${label}`,()=>{
  const page=compile(label),[body,a,b]=['body','screw_a','screw_b'].map(id=>moveOf(page,id));
  assert.ok(body&&a&&b);
  // Held screws arrive with the carrier and stop at their own stand-offs, in carts of their own.
  assert.equal(new Set([body.cart,a.cart,b.cart]).size,3);
  assert.deepEqual([body.to,a.to,b.to],[[0,0,0],[0,0,-2.5],[2.5,0,0]]);
  assert.deepEqual(a.from,body.from);assert.equal(a.how.screw,undefined);
  assert.equal(a.name,undefined,'a held screw carries no name of its own');
  assert.ok(a.owner&&a.owner===body.owner,'held screws belong to the carrier input');
  assert.equal(builderCalloutName(page,keys),label);
});

type NamedMove=Pick<PageMove,'cart'|'name'|'owner'>&{part:string};
function page(...moves:NamedMove[]):BuildPage {
  const guide=guideOf([{id:'s',stage:'Work',shows:moves.map(({part})=>'occ|'+part)}]);
  must(guide.pages[0],'the page').moves=moves.map(({part,...move})=>({...move,of:guide.lists.push([guide.parts.indexOf('occ|'+part)])-1,start:0,ms:500,from:[0,0,40],to:[0,0,0]}));
  return openPage(guide,'s');
}
test('a held screw asked about alone keeps its own name, and a held cart alone implies nothing',()=>{
  const both=['occ|body','occ|screw_a'],called=(name:string|undefined,owner?:string):string=>builderCalloutName(page({part:'body',cart:'m0',...(name===undefined?{}:{name}),...(owner?{owner}:{})},{part:'screw_a',cart:'m0 held',...(owner?{owner}:{})}),both);
  assert.equal(called('Loaded unit','i0'),'Loaded unit');
  assert.equal(called('Loaded unit'),'2 parts');
  assert.equal(called('','i0'),'2 parts','a held screw follows the empty name of its input: the parts themselves are named');
  assert.equal(builderCalloutName(page({part:'body',cart:'m0',name:'Loaded unit',owner:'i0'},{part:'screw_a',cart:'m0 held',owner:'i0'}),['occ|screw_a']),'M3x20 SHCS');
  assert.equal(builderCalloutName(page({part:'body',cart:'m0',name:'Loaded unit'},{part:'cargo',cart:'m0',name:'Loaded unit'}),['occ|body','occ|cargo']),'Loaded unit');
});

// Two configurations bring a shared screw with different brackets (different inputs, one label): each names its own.
for(const held of [false,true])test(`a shared part two configurations bring with different inputs names alike in both${held?' (held)':''}`,()=>{
  const two=new Map<string,Occurrence>([part('body_a','Plate A',[0,0,0],[40,40,10]),part('body_b','Plate B',[0,0,0],[40,40,10]),part('screw','M3x20 SHCS',[0,0,-5],[3,3,20],[0,0,-1]),part('frame','Frame',[0,0,-30],[200,20,20])].map(p=>[p.occId,p]));
  nameParts(two);
  const samples=['a','b'].map(v=>(({key:'mount='+v,params:{mount:v},family:'mount='+v,label:v,code:v,evaluation:'mount='+v,occIds:new Set(['body_'+v,'screw','frame']),seatsHash:v,stored:true,seat:(id:string)=>two.get(id)})));
  const configured={...project,occ:two,samples,checkSamples:new Map(samples.map(s=>[s.family,s])),space:{axes:[{id:'mount',values:['a','b']}],dimensions:[],source:'matrix'}} as unknown as Project;
  const graph=emptyGraph('manuals'),problems:Problem[]=[];
  graph.joins=[...['a','b'].map(v=>({id:'carrier_'+v,chapter:'Prepare',base:{part:{occ:['body_'+v]}},inputs:[{part:{occ:['screw']},how:{kind:'place',dir:'-z',distance:40},...(held?{held:true}:{})}],name:'Bracket '+v})),
    {id:'frame',verb:'reference',parts:[{occ:['frame']}]},
    {id:'mount',chapter:'Mount',base:{result:'frame'},inputs:['a','b'].map(v=>({result:'carrier_'+v,how:{kind:'place',dir:'+z',distance:40}}))},
    {id:'tighten',verb:'retighten',chapter:'Mount',base:{result:'mount'},parts:[{occ:['screw']}],distance:2.5}].map(j=>normalizeJoin(j,problems)).filter(j=>!!j);
  graph.presentation={steps:{mount:{labels:{'0':'Loaded bracket','1':'Loaded bracket'},teaching:{batches:[[0,1]]}}}};
  assert.deepEqual(problems,[]);
  const model=buildModel(configured,graph),{guide,errors}=compileGraph(model);assert.deepEqual(errors,[]);
  for(const v of ['a','b']) assert.equal(builderCalloutName(must(openAt(guide,model,v).find('js_mount'),v),['occ|body_'+v,'occ|screw']),'Loaded bracket',v);
  nameParts(occ);
});

function mixedTrains(label?:string,scope='concurrent:0'):Guide {
  const graph=emptyGraph('manuals'),problems:Problem[]=[];
  graph.joins=[
    {id:'carrier',chapter:'Prepare',base:{part:{occ:['body']}},inputs:[{part:{occ:['cargo']},how:{kind:'place',dir:'+z',distance:30}}],name:'Carrier'},
    {id:'fit',chapter:'Mount',base:{part:{occ:['frame']}},inputs:[{result:'carrier',how:{kind:'place',dir:'+z',distance:40}},{part:{occ:['screw_a']},how:{kind:'place',dir:'-z',distance:40}},{part:{occ:['screw_b']},how:{kind:'place',dir:'-z',distance:40}}]},
  ].map(raw=>{const j=normalizeJoin(raw,problems);assert.ok(j);return j;});
  graph.presentation={steps:{carrier:{title:'Prepare the carrier'},fit:normalizeStepPresentation({title:'Fit the carrier and fasteners',teaching:{batches:[[0],[1,2]],concurrent:[[0,1]],magazine:false},...(label?{labels:{[scope]:label}}:{})},'fit',problems)}};
  assert.deepEqual(problems,[]);
  const model=buildModel(project,graph);assert.deepEqual(presentationProblems(model.graph),[]);const {guide,errors}=compileGraph(model);assert.deepEqual(errors,[]);
  return guide;
}
test('a neutral aggregate callout names mixed concurrent trains without pooling their motion',()=>{
  const [bare,named]=[mixedTrains(),mixedTrains('Carrier hardware')].map(guide=>openPage(guide,'js_fit'));
  assert.ok(bare&&named);
  assert.deepEqual(named.moves,bare.moves,'a name for them all changes no motion and no timing');
  assert.equal(builderCalloutName(named,keys),'Carrier hardware');
  assert.equal(builderCalloutName(named,['occ|screw_a']),'M3x20 SHCS');
});

test('aggregate labels leave individual part names intact and reject missing teaching scopes',()=>{
  const page=openPage(mixedTrains('Mounting fasteners','batch:1'),'js_fit');
  assert.equal(builderCalloutName(page,['occ|screw_a','occ|screw_b']),'Mounting fasteners');
  assert.equal(builderCalloutName(page,['occ|screw_a']),'M3x20 SHCS');
  for(const scope of ['batch:9','concurrent:1','arbitrary:0'])assert.throws(()=>mixedTrains('Hardware',scope),/BAD_SHAPE/);
});

// A beat of two moves (a post slides in, then the carrier with its held screws): the beat plays its moves one after the
// other, and the held screws ride in the carrier's slot as the checks sweep them, never in slots of their own.
test('held screws of a unit arriving second in a beat play in its slot',()=>{
  const four=new Map<string,Occurrence>([...occ,['post',part('post','Post',[60,0,-10],[10,10,20])]]);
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
  const {guide,errors}=compileGraph(buildModel(withPost,graph));assert.deepEqual(errors,[]);
  const page=openPage(guide,'js_mount'),post=moveOf(page,'post'),body=moveOf(page,'body');
  assert.ok(post.pool&&post.pool===body.pool,'the post and the carrier are one staggered train');
  assert.notEqual(post.cart,body.cart);
  assert.deepEqual([post.slot,body.slot],[undefined,undefined]);
  for(const screw of ['occ|screw_a','occ|screw_b'])for(const move of page.movesOf(screw)){
    assert.notEqual(move.cart,body.cart,'a held screw keeps its own cart');
    assert.equal(move.slot,body.cart,'and plays in its carrier slot');
  }
  assert.equal(linesOf(page,'occ|screw_a').length,1);
});
