import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Occurrence, Project, Sample } from '../../server/joins/project.ts';
import { emptyGraph, normalizeJoin } from '../../server/joins/model.ts';
import type { Problem } from '../../server/joins/model.ts';
import { buildModel } from '../../server/joins/resolve.ts';
import { compileGraph } from '../../server/joins/compile.ts';
import { checkPhases, operationSignature, displacedOf, presentOf } from '../../server/joins/operations.ts';
import { physicalIdentity, testing } from '../../server/joins/geometry.ts';
import { IDENTITY } from '../../server/joins/working.ts';
import { add, boxCenter, mul, sub, transformBox } from '../../server/joins/vec.ts';
import type { Vec3 } from '../../server/joins/vec.ts';
import { sampleTimelineRecordState, visitTimelineStages } from '../../server/sequence/stage-timeline.ts';
import type { TimelineRecord } from '../../server/sequence/stage-timeline.ts';
import { must } from '../../server/checked.ts';
type Json=Record<string,any>;
const path=[{from:'start',at:[0,0,40]},{from:'start',at:[20,0,40]},[0,0,60],[0,0,20]];
function fixture(width=20,later=true,via:unknown[]=path) {
  const occ=new Map<string,Occurrence>();
  for(const part of ['body','nut','receiver']) {
    const world=mul(IDENTITY,[[1,0,0,part==='receiver'?0:100],[0,1,0,0],[0,0,1,part==='nut'?12:5],[0,0,0,1]]);
    const local=part==='body'?{min:[-width/2,-5,-5] as Vec3,max:[width/2,5,5] as Vec3}:{min:[-1,-1,-1] as Vec3,max:[1,1,1] as Vec3},box=transformBox(world,local);
    occ.set(part,{occId:part,key:'occ|'+part,geomId:part,name:part,path:[part],scope:[],world,local,box,center:boxCenter(box),fastener:null,deflection:null});
  }
  const sample:Sample={key:'reference',params:{},family:'family',label:'Reference',code:'reference',evaluation:'fixture',occIds:new Set(occ.keys()),seatsHash:'fixture',seat:id=>occ.get(id),stored:true};
  const project:Project={dataset:'fixture',projectId:'Fixture',root:'',occ,space:{axes:[],dimensions:[],source:'declared'},samples:[sample],checkSamples:new Map([[sample.family,sample]]),evaluator:null,deflectionFile:'',factsHash:'',connections:[],connectionsOf:new Map(),contentHash:'start-path',references:new Map(),omitted:new Set()};
  const problems:Problem[]=[],graph=emptyGraph('fixture'),chapter=later?'Fit':'Bench';
  graph.joins=[
    {id:'prepare',chapter:'Bench',base:{part:{occ:['body']}},inputs:[{part:{occ:['nut']},how:{kind:'place',dir:'+z',distance:10}}]},
    {id:'receiver',chapter,verb:'given',parts:[{occ:['receiver']}]},
    {id:'install',chapter,base:{result:'receiver'},inputs:[{result:'prepare',how:{kind:'path',via}}]},
  ].map(j=>normalizeJoin(j,problems)!);
  assert.deepEqual(problems,[]);
  const model=buildModel(project,graph),sm=model.samples[0]!,compiled=compileGraph(model);
  return {sm,compiled,op:sm.operations.get('install')?.[0]};
}
const close=(a:Vec3,b:Vec3)=>assert.ok(Math.hypot(...sub(a,b))<1e-5,JSON.stringify({a,b}));

function queueFixture(count:number, mixed=false, size=250, spread=12) {
  const occurrences=new Map<string,Occurrence>();
  const ids=['pin',...Array.from({length:count},(_,n)=>`member${n}`),...(mixed?['clamp','cover']:[])];
  ids.forEach((id,n)=>{
    // The pin runs through the members it carries: a stack's pieces sit on its carrier, within its length.
    const reach:Vec3=id==='pin'?[1,1,count*4+1]:[1,1,1],seat:Vec3=[size,0,n*4],box={min:sub(seat,[1,1,1]),max:add(seat,reach)},center=boxCenter(box);
    occurrences.set(id,{occId:id,key:'occ|'+id,geomId:id,name:id,path:[id],scope:[],world:IDENTITY,local:box,box,center,fastener:null,deflection:null});
  });
  const sample:Sample={key:'queue',params:{size},family:'queue',label:'Queue',code:'queue',evaluation:'fixture',occIds:new Set(ids),seatsHash:'queue',seat:id=>occurrences.get(id),stored:true};
  const project:Project={dataset:'queue',projectId:'Queue',root:'',occ:occurrences,space:{axes:[],dimensions:[],source:'declared'},samples:[sample],checkSamples:new Map([[sample.family,sample]]),evaluator:null,deflectionFile:'',factsHash:'',connections:[],connectionsOf:new Map(),contentHash:'queue',references:new Map(),omitted:new Set()};
  const graph=emptyGraph('queue'),problems:Problem[]=[];
  const input={carrier:{occ:['pin']},stack:ids.filter(id=>id.startsWith('member')).map(id=>({occ:[id]})),how:{kind:'stack',dir:'+z',distance:26,spread}};
  graph.joins=[
    {id:'load',chapter:'Front idlers',base:{part:{occ:['pin']}},inputs:mixed?[
      {part:{occ:['clamp']},how:{kind:'place',dir:'+z',distance:26}},input,
      {part:{occ:['cover']},how:{kind:'place',dir:'+z',distance:26}},
    ]:[input]},
    {id:'carry',chapter:'Install',verb:'actuate',base:{result:'load'},motion:{kind:'translate',dir:'+x',distance:40}},
  ].map(join=>normalizeJoin(join,problems)!);
  // The batch is presentation: it decides what one beat plays, so the checks follow it.
  if(mixed) graph.presentation={steps:{load:{teaching:{batches:[[0,1,2]],magazine:false}}}};
  assert.deepEqual(problems,[]);
  const model=buildModel(project,graph),sm=model.samples[0]!,compiled=compileGraph(model);
  return {model,sm,compiled,ops:sm.operations.get('load')!};
}

for(const count of [3,7]) test(`S4: ${count} queued members have one directed install each, shared proof starts and a rigid carry`,()=>{
  for(const size of [200,250,350]) {
    const {sm,compiled,ops}=queueFixture(count,false,size);
    assert.deepEqual(sm.problems,[]);assert.deepEqual(compiled.errors,[]);
    const records:Json[]=[];visitTimelineStages((compiled.doc as Json).seq,r=>records.push(r));
    const record=records.find(r=>r.segment.stepKey==='js_load')!;
    assert.equal(records.filter(r=>r.segment.stepKey.startsWith('js_load')).length,1);
    const tracks=record.segment.tracks.filter((t:Json)=>t.channel==='translation');
    assert.equal(tracks.length,count);
    for(const [i,op] of ops.entries()) {
      assert.equal(op.phases.length,1);
      assert.deepEqual(op.start.offset.slice(0,2),op.end.offset.slice(0,2),'no transverse scatter');
      if(i) assert.ok(op.start.offset[2]-ops[i-1]!.start.offset[2]+4-2>=12-1e-6,'12 mm clear gap between the actual 2 mm members at 4 mm seat pitch');
      const track=tracks.find((t:Json)=>t.target==='occ|'+op.movers[0]);
      // The track starts unstaged and the Builder stages it by the stack's spread, where the proof places it (op.start).
      close(track.from,must(op.stack?.unstaged,'unstaged start'));close(track.to,op.end.offset);
      assert.equal(track.behaviors.spreadMm,12,'the Builder stages the queue once, by the stack spread');
      assert.ok(record.bridgeFinish.visible.includes(track.target));
      for(const later of ops.slice(i+1)) {
        assert.ok(presentOf(op).includes(later.movers[0]!));
        close(new Map(displacedOf(op)).get(later.movers[0]!)!,sub(later.start.offset,op.frame));
      }
    }
    const carry=records.find(r=>r.segment.stepKey==='js_carry')!;
    assert.ok(carry.segment.tracks.every((t:Json)=>!t.behaviors?.screwIn&&!t.behaviors?.magazine&&!t.behaviors?.staggerMs),'prepared stack travels whole without another loading or screw action');
  }
});

test('S4: mixed batches check every waiting input, including across magazine boundaries',()=>{
  const {sm,compiled,ops}=queueFixture(3,true);
  assert.deepEqual(sm.problems,[]);assert.deepEqual(compiled.errors,[]);
  assert.ok(presentOf(ops[0]!).includes('cover'),'the first clamp sweep meets the whole batch working set');
  assert.ok(presentOf(ops[1]!).includes('cover'),'a stack sweep meets later ordinary inputs');
  close(new Map(displacedOf(ops[0]!)).get('cover')!,sub(ops.at(-1)!.start.offset,ops[0]!.frame));
  const seq=(compiled.doc as Json).seq,segments=Object.values(seq.stageTimelines).flatMap((s:any)=>s.segments) as Json[];
  const load=segments.filter(s=>s.stepKey.startsWith('js_load'));
  assert.equal(load.length,1);
  const tracks=load[0]!.tracks.filter((t:Json)=>t.channel==='translation');
  assert.deepEqual(tracks.map((t:Json)=>t.set),[0,1,2,3,4].map(n=>`mv_js_load_${n}`));
  assert.equal(new Set(tracks.map((t:Json)=>t.xf)).size,1,'one existing transform owns the functional batch');
});

test('S4: queue spacing and batch waiting geometry invalidate the current physical identity',()=>{
  const a=queueFixture(3,false,250,3),b=queueFixture(3,false,250,12),c=queueFixture(3,true,250,12);
  assert.notEqual(physicalIdentity(a.model,a.sm,'load',null),physicalIdentity(b.model,b.sm,'load',null));
  assert.notEqual(physicalIdentity(b.model,b.sm,'load',null),physicalIdentity(c.model,c.sm,'load',null));
});

test('S4: the ordinary proof sweep refuses real interference with an introduced waiting member',async()=>{
  const {sm,ops}=queueFixture(3,true),op=ops[0]!,waiting='member0';
  assert.ok(presentOf(op).includes(waiting),'the complete batch waiting set reaches the sweep');
  const box=(id:string)=>sm.sample.seat(id)!.box;
  const each=(poses:Map<string,Json>,pairs:[string,string][],depth:boolean)=>new Map(pairs.map(([m,c])=>{
    const a=box(m),b=box(c),ma=poses.get(m)?.offset??[0,0,0],cb=poses.get(c)?.offset??[0,0,0];
    const gaps=[0,1,2].map(k=>Math.max(a.min[k]!+ma[k]-b.max[k]!-cb[k],b.min[k]!+cb[k]-a.max[k]!-ma[k]));
    return [`${m}|${c}`,depth?Math.max(0,Math.min(...gaps.map(x=>-x))):Math.hypot(...gaps.map(x=>Math.max(0,x)))];
  }));
  const probe={measure:async(poses:Map<string,Json>,pairs:[string,string][])=>each(poses,pairs,false),depth:async(poses:Map<string,Json>,pairs:[string,string][])=>each(poses,pairs,true)};
  const spec={movers:op.movers,present:[waiting],displaced:new Map(displacedOf(op)),phases:checkPhases(op),hinge:null,box,turnsInto:new Set<string>(),deflects:()=>false};
  const result=await testing.sweepWith(spec as never,probe as never);
  assert.equal(result.status,'collision',JSON.stringify(result));
});
for(const later of [false,true]) test(`pickup waypoints start at the prepared unit in the ${later?'later':'same'} chapter and the Builder plays those swept legs`,()=>{
  const {sm,compiled,op}=fixture(20,later);assert.ok(op);
  assert.deepEqual(sm.problems,[]);assert.deepEqual(compiled.errors,[]);
  close(op.start.offset,sm.posesBefore.get('install')!.get('body')!);
  close(sub(op.phases[0]!.to.offset,op.start.offset),[0,0,40]);
  close(sub(op.phases[1]!.to.offset,op.start.offset),[20,0,40]);
  close(op.phases[2]!.to.offset,add(op.frame,[0,0,60]));
  close(op.end.offset,op.frame);assert.equal(checkPhases(op).length,5);
  const records:TimelineRecord[]=[];visitTimelineStages((compiled.doc as Json).seq,r=>{if(r.segment.stepKey.startsWith('js_install'))records.push(r);});
  for(const [i,ph] of op.phases.entries()) close(sampleTimelineRecordState(records[i]!,250).pose['occ|body'] as Vec3,ph.from.offset.map((x,k)=>(x+ph.to.offset[k]!)/2) as Vec3);
});
test('pickup offsets start where the unit stands, whatever its size, and signatures keep all authored offsets',()=>{
  // Built at its seat, the prepared unit is picked up there at any size of it: no bench layout moves its pickup.
  const a=fixture(20).op!,b=fixture(80).op!;
  assert.deepEqual(a.start.offset,b.start.offset);assert.equal(operationSignature(a),operationSignature(b));
  assert.notEqual(operationSignature(a),operationSignature(fixture(20,true,[{from:'start',at:[0,0,41]},...path.slice(1)]).op!));
  assert.notEqual(operationSignature(a),operationSignature(fixture(20,true,[...path.slice(0,2),[0,0,61],[0,0,20]]).op!));
});
test('pickup waypoints reject malformed values, late pickup points and zero offsets',()=>{
  for(const via of [[{from:'start',at:[0,0,NaN]}],[{from:'other',at:[0,0,40]}],[[0,0,60],{from:'start',at:[0,0,40]}],[{from:'start',at:[0,0,0]}]]) assert.ok(fixture(20,true,via).sm.problems.some(p=>p.code==='BAD_DIRECTION'||p.code==='ZERO_MOVE'));
});
test('the ordinary sweep detects an obstruction halfway along the authored pickup lift',async()=>{
  const lift=checkPhases(fixture().op!).at(-1)!;
  for(const obstruction of [true,false]) {
    const block=add(lift.to.offset,[obstruction?0:10,0,20]);
    const box=(id:string)=>{const at=id==='block'?block:[0,0,0] as Vec3;return {min:sub(at,[0.5,0.5,0.5]),max:add(at,[0.5,0.5,0.5])};};
    const each=(poses:Map<string,Json>,pairs:[string,string][],f:(d:Vec3)=>number)=>new Map(pairs.map(([m,c])=>[`${m}|${c}`,f(sub(poses.get(m)?.offset??[0,0,0],block))]));
    const probe={measure:async(poses:Map<string,Json>,pairs:[string,string][])=>each(poses,pairs,d=>Math.hypot(...d.map(x=>Math.max(0,Math.abs(x)-1)))),depth:async(poses:Map<string,Json>,pairs:[string,string][])=>each(poses,pairs,d=>Math.max(0,Math.min(...d.map(x=>1-Math.abs(x)))))};
    const spec={movers:['body'],present:['block'],displaced:new Map(),phases:[lift],hinge:null,box,turnsInto:new Set<string>(),deflects:()=>false};
    const result=await testing.sweepWith(spec as never,probe as never);assert.equal(result.status,obstruction?'collision':'clear',JSON.stringify(result));
  }
});
