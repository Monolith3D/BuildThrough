import assert from 'node:assert/strict';
import { test } from 'node:test';
import { emptyGraph, normalizeJoin } from '../../server/joins/model.ts';
import type { Problem } from '../../server/joins/model.ts';
import type { Occurrence, Project, Sample } from '../../server/joins/project.ts';
import { buildModel } from '../../server/joins/resolve.ts';
import { compileGraph } from '../../server/joins/compile.ts';

function fixture() {
  const names = ['frame', ...Array.from({ length: 24 }, (_, i) => 'part' + i)];
  const occ = new Map<string, Occurrence>(names.map((id, i) => [id, { key: 'occ|' + id, occId: id, geomId: id, name: id, path: [id], scope: [], world: [[1,0,0,i*12],[0,1,0,0],[0,0,1,0],[0,0,0,1]], center: [i*12,0,0], box: {min:[i*12-2,-2,-2],max:[i*12+2,2,2]}, local:{min:[-2,-2,-2],max:[2,2,2]}, fastener:null, deflection:null }]));
  const sample: Sample = { key:'one',params:{},family:'one',label:'one',code:'one',evaluation:'one',occIds:new Set(names),seatsHash:'one',stored:true,seat:id=>occ.get(id) };
  const project = {dataset:'snapshot-test',projectId:'snapshot-test',root:process.cwd(),occ,samples:[sample],checkSamples:new Map([['one',sample]]),space:{axes:[],dimensions:[]},references:new Map(),connections:[],connectionsOf:new Map(),background:new Set(),contentHash:'one',factsHash:'one',evaluator:null} as unknown as Project;
  const graph = emptyGraph(project.dataset), problems: Problem[] = [];
  const rows: unknown[] = names.slice(1).map((id,i)=>({id:'fit'+i,chapter:'Install',base:{result:i?'fit'+(i-1):'rest'},inputs:[{part:{occ:[id]},how:{kind:'place',dir:'+z',distance:10}}]}));
  rows.push({id:'raise',verb:'actuate',chapter:'Install',base:{result:'fit23'},parts:[{occ:names}],motion:{kind:'translate',dir:'+z',distance:3}});
  rows.push({id:'return',verb:'actuate',chapter:'Install',base:{result:'raise'},parts:[{occ:names}],motion:{kind:'translate',dir:'-z',distance:3}});
  graph.joins=rows.map(raw=>normalizeJoin(raw,problems)).filter(j=>!!j);
  graph.presentation.steps=Object.fromEntries(graph.joins.map(j=>[j.id,{title:j.id==='raise'?'Raise the complete unit':j.id==='return'?'Return the complete unit':'Fit component '+j.id.slice(3)}]));
  const model=buildModel(project,graph),sm=model.samples[0];assert.ok(sm);
  assert.deepEqual([...problems,...model.problems,...sm.problems].filter(p=>!p.warning),[]);
  return {model,sm};
}

test('unchanged pose checkpoints retain one immutable table instead of duplicate entry sets',()=>{
  const {model,sm}=fixture(),snapshots=model.walk.flatMap(id=>[sm.posesBefore.get(id),sm.posesAfter.get(id)].filter(s=>!!s));
  const entries=snapshots.reduce((n,s)=>n+s.size,0),unique=[...new Set(snapshots)].reduce((n,s)=>n+s.size,0);
  assert.ok(entries>500,'the control has a growing assembled unit');
  assert.ok(unique<=entries*.6,`unchanged checkpoints retained ${unique} entries for ${entries} logical entries`);
});

test('later movements and returns preserve every earlier pose and compiled physical endpoint',()=>{
  const {model,sm}=fixture();
  for(let i=0;i<24;i++){
    assert.deepEqual(sm.posesAfter.get('fit'+i)?.get('part'+i),[0,0,0]);
    const op=sm.operations.get('fit'+i)?.find(o=>o.movers.includes('part'+i));assert.ok(op);
    assert.deepEqual(op.start.offset,[0,0,10]);assert.deepEqual(op.end.offset,[0,0,0]);
  }
  assert.deepEqual(sm.posesAfter.get('fit23')?.get('part0'),[0,0,0]);
  assert.deepEqual(sm.posesBefore.get('raise')?.get('part0'),[0,0,0]);
  assert.deepEqual(sm.posesAfter.get('raise')?.get('part0'),[0,0,3]);
  assert.deepEqual(sm.posesBefore.get('return')?.get('part0'),[0,0,3]);
  assert.deepEqual(sm.posesAfter.get('return')?.get('part0'),[0,0,0]);
  assert.notEqual(sm.posesAfter.get('raise'),sm.posesAfter.get('return'));
  const compiled=compileGraph(model);assert.deepEqual(compiled.errors,[]);
});
