import './enclosure_fixture.support.ts';
import { openPage } from './opened_guide.support.ts';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { loadProject } from '../../server/joins/project.ts';
import type { Occurrence } from '../../server/joins/project.ts';
import { buildModel } from '../../server/joins/resolve.ts';
import { compileGraph } from '../../server/joins/compile.ts';
import { emptyGraph, normalizeJoin } from '../../server/joins/model.ts';
import type { Problem } from '../../server/joins/model.ts';
import { IDENTITY } from '../../server/joins/working.ts';
import { boxCenter } from '../../server/joins/vec.ts';
import type { Vec3 } from '../../server/joins/vec.ts';
globalThis.location={search:'',pathname:'/builder.html'} as Location;
const {builderCalloutName}=await import('../../core/callout-name.js');
const {setModel}=await import('../../core/state-model.js');
type Json=Record<string,any>;

test('presentation input labels reach every compiled callout row and keep per-row counts',async()=>{
  const source=await loadProject('enclosure'),occ=new Map<string,Occurrence>();
  const labels=['Pivot pin','Flap rail A latch','Flap rail B latch','Tape strip'];
  const definitions=[['base','Receiver'],['pin_a','24mm pivot pin'],['pin_b','24mm pivot pin'],['clip_a','Latch'],['clip_b','Latch'],['strip','Bond tape rail']];
  for(const [index,[id,name]] of definitions.entries()) {
    const box={min:[index*4,0,0] as Vec3,max:[index*4+2,2,2] as Vec3};
    occ.set(id!,{occId:id!,key:'occ|'+id,geomId:name!,name:name!,path:['Fixture',name!],scope:[],world:IDENTITY,box,center:boxCenter(box),fastener:null,deflection:null});
  }
  const reference=[...source.checkSamples.values()][0]!;
  const sample={...reference,occIds:new Set(occ.keys()),seat:(id:string)=>occ.get(id)};
  const project={...source,occ,samples:[sample],checkSamples:new Map([[sample.family,sample]]),connections:[],connectionsOf:new Map(),references:new Map(),omitted:new Set<string>()};
  const graph=emptyGraph('fixture'),problems:Problem[]=[];
  graph.joins=[normalizeJoin({id:'fit',base:{part:{occ:['base']}},chapter:'Fit',inputs:[['pin_a','pin_b'],['clip_a'],['clip_b'],['strip']].map(ids=>({part:{occ:ids},together:true,how:{kind:'place',dir:'+z',distance:10}}))},problems)!];
  // The callout words are presentation: they refer to the join's inputs and are never part of it.
  graph.presentation={steps:{fit:{labels:Object.fromEntries(labels.map((l,i)=>[String(i),l]))}}};
  assert.deepEqual(problems,[]);
  const compiled=compileGraph(buildModel(project,graph),{beatMs:500});
  assert.deepEqual(compiled.errors,[]);
  const seq=(compiled.doc as Json).seq;
  setModel('registry',new Map([...occ].map(([id,o])=>['occ|'+id,{name:o.name,comp:o.name,meshes:[]}])));
  const seen=new Set<string>();
  for(const step of seq.steps) {
    const key=String(step.key),page=openPage(seq,key);
    const segment=seq.stageTimelines[step.stageId].segments.find((s:Json)=>s.stepKey===key);
    for(const set of new Set(segment.tracks.filter((t:Json)=>t.set).map((t:Json)=>t.set))) {
      const tracks=segment.tracks.filter((t:Json)=>t.set===set),keys=[...new Set<string>(tracks.map((t:Json)=>t.target))];
      const label=tracks[0].setName;
      seen.add(label);
      assert.equal(builderCalloutName(page,keys),keys.length>1?keys.length+'x '+label:label);
      for(const key of keys) assert.equal(builderCalloutName(page,[key]),label);
    }
  }
  assert.deepEqual([...seen],labels);
});
