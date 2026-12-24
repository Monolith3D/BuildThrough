import './enclosure_fixture.support.ts';
import { openAt } from './opened_guide.support.ts';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { loadProject } from '../../server/joins/project.ts';
import type { Occurrence } from '../../server/joins/project.ts';
import { buildModel } from '../../server/joins/resolve.ts';
import { compileGraph } from '../../server/joins/compile.ts';
import { emptyGraph, normalizeJoin } from '../../server/joins/model.ts';
import type { Problem } from '../../server/joins/model.ts';
import { must } from '../../server/checked.ts';
import { IDENTITY } from '../../server/joins/working.ts';
import { boxCenter } from '../../server/joins/vec.ts';
import type { Vec3 } from '../../server/joins/vec.ts';
globalThis.location={search:'',pathname:'/builder.html'} as Location;
const {builderCalloutName}=await import('../../core/callout-name.js');
const {setModel}=await import('../../core/state-model.js');

test('presentation input labels reach every compiled callout row and keep per-row counts',async()=>{
  const source=await loadProject('enclosure'),occ=new Map<string,Occurrence>();
  const labels=['Pivot pin','Flap rail A latch','Flap rail B latch','Tape strip'];
  Object.entries({base:'Receiver',pin_a:'24mm pivot pin',pin_b:'24mm pivot pin',clip_a:'Latch',clip_b:'Latch',strip:'Bond tape rail'}).forEach(([id,name],index)=>{
    const box={min:[index*4,0,0] as Vec3,max:[index*4+2,2,2] as Vec3};
    occ.set(id,{occId:id,key:'occ|'+id,geomId:name,name,path:['Fixture',name],scope:[],world:IDENTITY,box,center:boxCenter(box),fastener:null,deflection:null});
  });
  const sample={...must([...source.checkSamples.values()][0],'a sample'),occIds:new Set(occ.keys()),seat:(id:string)=>occ.get(id)};
  const project={...source,occ,samples:[sample],checkSamples:new Map([[sample.family,sample]]),connections:[],connectionsOf:new Map(),references:new Map(),background:new Set<string>()};
  const graph=emptyGraph('fixture'),problems:Problem[]=[];
  graph.joins=[must(normalizeJoin({id:'fit',base:{part:{occ:['base']}},chapter:'Fit',inputs:[['pin_a','pin_b'],['clip_a'],['clip_b'],['strip']].map(ids=>({part:{occ:ids},together:true,how:{kind:'place',dir:'+z',distance:10}}))},problems),'fit')];
  // The callout words are presentation: they refer to the join's inputs and are never part of it.
  graph.presentation={steps:{fit:{labels:Object.fromEntries(labels.map((l,i)=>[String(i),l]))}}};
  assert.deepEqual(problems,[]);
  const model=buildModel(project,graph),{guide,errors}=compileGraph(model);
  assert.deepEqual(errors,[]);
  setModel('registry',new Map([...occ].map(([id,o])=>['occ|'+id,{name:o.name,comp:o.name,meshes:[]}])));
  const seen=openAt(guide,model).pages.flatMap(page=>[...new Set(page.moves.map(move=>move.cart))].map(cart=>{
    const moves=page.moves.filter(move=>move.cart===cart),parts=moves.flatMap(move=>move.parts),name=moves[0]?.name??'';
    assert.equal(builderCalloutName(page,parts),parts.length>1?parts.length+'x '+name:name);
    for(const key of parts) assert.equal(builderCalloutName(page,[key]),name);
    return name;
  }));
  assert.deepEqual([...new Set(seen)],labels);
});
