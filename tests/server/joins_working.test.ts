import './enclosure_fixture.support.ts';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { STACK_SPREAD_MM, emptyGraph, normalizeJoin } from '../../server/joins/model.ts';
import type { Graph, Problem } from '../../server/joins/model.ts';
import { loadProject } from '../../server/joins/project.ts';
import { buildModel } from '../../server/joins/resolve.ts';
import { compileGraph } from '../../server/joins/compile.ts';
import { testing } from '../../server/joins/geometry.ts';
import { invertRigid, transformDir, transformPoint } from '../../server/joins/vec.ts';
import { IDENTITY, applyWorkingFrameTracks, rotationAt, sameRotation, sameTransform, transformedBox, turnMatrix } from '../../server/joins/working.ts';
import { sampleTimelineState, validateStageTimelineSequence, type TimelineSequence } from '../../core/stage-timeline.js';
import type { Vec3 } from '../../server/joins/vec.ts';
import { checkPhases } from '../../server/joins/operations.ts';
import { must } from '../../server/checked.ts';
import { magazineQueuePlan } from '../../core/magazine-motion.js';

const root=fs.mkdtempSync(path.join(os.tmpdir(),'joins-working-'));
process.env['MONOLITH_STUDIO_STATE_ROOT']=root;
process.env['JOINS_STORE_DIR']=path.join(root,'store');
// The project revision high-water marks of this test, never the machine's (store.ts revisionMarkDir).
process.env['MONOLITH_STUDIO_REVISION_DIR'] = path.join(root, 'project-revisions');
process.env['JOINS_RAM_FLOOR_GB']='3.5';
process.env['JOINS_LANES']='2';
test.after(()=>fs.rmSync(root,{recursive:true,force:true}));
const project=await loadProject('enclosure');
const sample=[...project.checkSamples.values()][0]!;
const sheet=[...sample.occIds].find(p=>project.occ.get(p)?.name.endsWith('_back_sheet'))!;
const seat=sample.seat(sheet)!;
const point=transformPoint(invertRigid(seat.world),seat.center);
const pivot={part:{occ:[sheet]},point};
function graph(joins:unknown[]):Graph {
  const problems:Problem[]=[];
  const g=emptyGraph('enclosure');
  g.joins=joins.map(j=>normalizeJoin(j,problems)!);
  assert.deepEqual(problems,[]);
  return g;
}
function fixture(extra:unknown[]=[]):Graph {
  return graph([
    {id:'sheet',verb:'given',parts:[{occ:[sheet]}],chapter:'Bench',workingFrame:{axis:'+x',pivot,angle:90}},
    ...extra,
    {id:'fixture',verb:'reference',parts:[{occ:[[...sample.occIds].find(p=>project.occ.get(p)?.name.startsWith('HFSB5-2020-'))!]}],chapter:'Fit'},
    {id:'install',chapter:'Fit',base:{result:'fixture'},inputs:[{result:extra.length?'turn':'sheet',how:{kind:'place',dir:'+y',distance:50}}]},
  ]);
}

test('equal working orientations accept independently pivoted prepared units and retain rigid-unit checks',()=>{
  const part=[...sample.occIds].find(p=>project.occ.get(p)?.name==='[a]_gusset_x12'&&project.occ.get(p)!.path.some(n=>n.includes('_Back')))!;
  const partSeat=sample.seat(part)!;
  const partPivot={part:{occ:[part]},point:transformPoint(invertRigid(partSeat.world),partSeat.center)};
  const g=graph([
    {id:'prepared',verb:'given',parts:[{occ:[part]}],chapter:'Prepare'},
    {id:'turn',verb:'actuate',base:{result:'prepared'},motion:{kind:'turn',axis:'+x',pivot:partPivot,angle:90},chapter:'Prepare'},
    {id:'sheet',verb:'given',parts:[{occ:[sheet]}],chapter:'Bench',workingFrame:{axis:'+x',pivot,angle:90}},
    {id:'fit',base:{result:'sheet'},inputs:[{result:'turn',how:{kind:'place',dir:'+y',distance:30}}],chapter:'Bench'},
    {id:'raise',verb:'actuate',base:{result:'fit'},motion:{kind:'turn',axis:'+x',pivot,angle:-90},chapter:'Bench'},
  ]);
  const m=buildModel(project,g,[sample]),sm=m.samples[0]!;
  assert.deepEqual(sm.problems,[]);
  const receiver=sm.rotationsBefore!.get('fit')!.get(sheet),incoming=sm.rotationsBefore!.get('fit')!.get(part);
  assert.ok(sameRotation(receiver,incoming));
  assert.equal(sameTransform(receiver,incoming),false,'different physical pivots produce different rigid transforms');
  assert.ok(sameTransform(sm.rotationsAfter!.get('fit')!.get(sheet),sm.rotationsAfter!.get('fit')!.get(part)),'the seat placement puts both parts in the receiver frame');
  assert.ok(sameRotation(sm.rotationsAfter!.get('raise')!.get(part),undefined));
  const compiled=compileGraph(m);
  assert.deepEqual(compiled.errors,[]);
  g.joins[1]!.motion={kind:'turn',axis:'+x',pivot:partPivot,angle:-90};
  assert.ok(buildModel(project,g,[sample]).samples[0]!.problems.some(p=>p.code==='WORKING_FRAME_MISMATCH'),'a genuinely different orientation is still refused');
  // A unit is rigid: an actuate turning part of it alone is not a join any more.
  const problems:Problem[]=[];
  normalizeJoin({id:'part_turn',verb:'actuate',base:{result:'body'},moves:{occ:[part]},motion:{kind:'turn',axis:'+x',pivot:partPivot,angle:90}},problems);
  assert.ok(problems.some(p=>p.code==='BAD_SHAPE'&&p.message.includes('whole base unit')),'moving part of a unit alone is refused');
});

test('rotation comparison tolerates numerical noise without accepting a different orientation',()=>{
  const frame=(at:Vec3,angle=Math.PI/2)=>({matrix:turnMatrix([1,0,0],at,angle),pivot:at,part:sheet,local:at});
  const a=frame([0,0,0]),b=frame([100,-20,50],Math.PI/2+1e-8);
  assert.ok(sameRotation(a,b));
  assert.equal(sameTransform(a,b),false);
  assert.equal(sameRotation(a,frame([100,-20,50],Math.PI/2+1e-3)),false);
  assert.ok(sameRotation(frame([100,-20,50],0),undefined));
});

test('working frame refuses a rotation without a physical pivot',()=>{
  const problems:Problem[]=[];
  normalizeJoin({id:'sheet',verb:'given',parts:['*_back_sheet'],workingFrame:{axis:'+x',angle:90}},problems);
  assert.ok(problems.some(p=>p.code==='BAD_SHAPE'&&p.message.includes('physical pivot')));
  const longer:Problem[]=[];
  normalizeJoin({id:'sheet',verb:'given',parts:[{occ:[sheet]}],workingFrame:{axis:'+x',pivot,angle:270}},longer);
  assert.ok(longer.some(p=>p.code==='BAD_SHAPE'&&p.message.includes('180')),'an authored long turn cannot be replaced by the shorter quaternion arc');
});

test('back_sheet rests flat on its sheet, and an authored turn is required before installation',()=>{
  const m=buildModel(project,fixture(),[sample]),sm=m.samples[0]!;
  assert.ok(sm.problems.some(p=>p.code==='WORKING_FRAME_MISMATCH'));
  const f=sm.frames.get('sheet#0')!;
  assert.ok(f.rotation);
  const flat=transformedBox(seat.box,f.rotation.matrix);
  assert.ok(flat.max[2]-flat.min[2]<5,'the sheet thickness is vertical');
  // Turned flat about its pivot where it is built: where its installation begins, its way in turned with it.
  assert.deepEqual(f.offset.map(v=>Math.round(v*1e6)/1e6+0),[0,0,50]);
  const turned=buildModel(project,fixture([{id:'turn',verb:'actuate',base:{result:'sheet'},motion:{kind:'turn',axis:'+x',pivot,angle:-90},chapter:'Bench'}]),[sample]);
  assert.deepEqual(turned.samples[0]!.problems,[]);
  const op=turned.samples[0]!.operations.get('turn')![0]!;
  assert.equal(op.phases.length,1);
  assert.equal(op.returns,false);
  assert.ok(sameRotation(turned.samples[0]!.rotationsAfter!.get('turn')!.get(sheet),undefined),'the authored turn leaves the sheet upright');
  // Turned upright by its own work, it finishes that work exactly where its installation begins: +Y 50 from its seat.
  const install=must(must(turned.samples[0],'sample').operations.get('install')?.[0],'the installation');
  assert.deepEqual(install.start.offset.map(v=>Math.round(v*1e6)/1e6+0),[0,50,0]);
  assert.deepEqual(op.end.offset.map(v=>Math.round(v*1e6)/1e6+0),[0,50,0],'the turn ends where the installation starts');
});

test('a sheet that lies turned starts its stage turned, and only the turn back is a rotation track',()=>{
  const g=fixture([{id:'shift',verb:'actuate',base:{result:'sheet'},motion:{kind:'translate',dir:'+x',distance:10},returns:true,chapter:'Bench'},
    {id:'turn',verb:'actuate',base:{result:'shift'},motion:{kind:'turn',axis:'+x',pivot,angle:-90},chapter:'Bench'}]);
  const m=buildModel(project,g,[sample]);
  assert.deepEqual(m.samples[0]!.problems,[]);
  const c=compileGraph(m);
  assert.deepEqual(c.errors,[]);
  const target='occ|'+sheet,to4=(v:unknown)=>(v as number[]).map(x=>Math.round(x*1e4)/1e4+0);
  const stage=must(Object.values((c.doc['seq'] as TimelineSequence).stageTimelines??{}).find(s=>s.segments.some(x=>x.stepKey.startsWith('js_shift'))),'the stage');
  assert.deepEqual(to4(stage.initial.rotation[target]),[0.7071,0,0,0.7071]);
  assert.deepEqual(to4(stage.initial.rotationPivot[target]),to4(transformPoint(seat.world,point)));
  const tracksOf=(join:string)=>stage.segments.filter(s=>s.stepKey.startsWith('js_'+join)).map(s=>s.tracks.map(t=>[t.channel,to4(t.from),to4(t.to)]));
  const at=to4(stage.initial.pose[target]),out=[at[0]!+10,at[1],at[2]];
  assert.deepEqual(tracksOf('shift'),[[['translation',at,out]],[['translation',out,at]]],'it is moved from where it starts, and back');
  assert.deepEqual(tracksOf('turn'),[[['rotation',[0.7071,0,0,0.7071],[0,0,0,1]]]]);
});

test('proof places held movers and receivers in the same physical frame',()=>{
  const m=buildModel(project,fixture([{id:'turn',verb:'actuate',base:{result:'sheet'},motion:{kind:'turn',axis:'+x',pivot,angle:-90},chapter:'Bench'}]),[sample]);
  const sm=m.samples[0]!,op=sm.operations.get('turn')![0]!;
  const catalog={key:'test',solids:new Map([[sheet,[{hash:'sheet',world:seat.world,box:seat.box}]]]),missing:new Map()};
  const spec=testing.specOf(project, catalog as any,op);
  assert.deepEqual(spec.box(sheet),transformedBox(seat.box,op.rotations!.get(sheet)!.matrix));
  const mover=testing.mover({rotation:[[1,0,0],[0,1,0],[0,0,1]],translation:[0,0,0]} as any,op.hinge,op.rotations);
  const pose=mover.sourcePoses(new Map([[sheet,{offset:[0,0,0] as Vec3,angle:0}]]))[sheet]!;
  assert.ok(Math.abs(pose[5]!)<1e-6);
  assert.ok(Math.abs(pose[6]!+1)<1e-6);
});
test('a later authored turn stays anchored to its own physical pivot part',()=>{
  const base={matrix:turnMatrix([1,0,0],[0,0,0],Math.PI/2),pivot:[0,0,0] as Vec3,part:'sheet',local:[0,0,0] as Vec3};
  const op:any={movers:['body'],rotations:new Map([['body',base]]),hinge:{axis:[0,1,0],origin:[10,0,0],angle:45,part:'bracket',local:[0,0,0]},phases:[{from:{offset:[0,0,0],angle:0},to:{offset:[0,0,0],angle:Math.PI/4}}]};
  const result=rotationAt(op,'body',op.phases[0].to)!;
  assert.equal(result.part,'bracket');
  const sm:any={rotationsBefore:new Map([['turn',new Map([['body',base]])]]),sample:{seat:()=>({world:[[1,0,0,10],[0,1,0,0],[0,0,1,0],[0,0,0,1]]})},posesBefore:new Map()};
  const tracks: Parameters<typeof applyWorkingFrameTracks>[0] = [];
  applyWorkingFrameTracks(tracks,sm,'turn',[{kind:'turn',moves:[{kind:'turn',ops:[op],phase:0,input:0}]}] as never,0,new Set(['body']),'turn',500,{shown:()=>true,at:()=>[0,0,0],turned:new Map([['body',base]]),done:new Map()});
  const pivotFrame = (tracks[0] as Record<string, unknown> | undefined)?.['pivotFrame'] as { target?: string; point?: number[] } | undefined;
  assert.equal(pivotFrame?.target,'occ|bracket');
  assert.deepEqual(pivotFrame?.point,[0,0,0]);
});

test('a turned part has a rotation track only on the page that turns it, and starts turned where it is first shown',()=>{
  const base={matrix:turnMatrix([1,0,0],[0,0,0],Math.PI/2),pivot:[0,0,0] as Vec3,part:'sheet',local:[0,0,0] as Vec3};
  const page=(before:unknown,shown:boolean)=>{
    const tracks: Parameters<typeof applyWorkingFrameTracks>[0] = [];
    const sm={rotationsBefore:new Map([['next',new Map(before?[['body',before]]:[])]]),sample:{seat:()=>({world:IDENTITY})},posesBefore:new Map()};
    const turns=applyWorkingFrameTracks(tracks,sm as never,'next',[],0,new Set(['body']),'next',500,{shown:()=>shown,at:()=>[0,0,0],turned:new Map(shown?[['body',base]]:[]),done:new Map()});
    return {tracks:tracks.map(t=>[t.channel,(t.from as number[]).map(v=>Math.round(v*1e4)/1e4),t.to]),start:turns.get('body')?.start?.turn,after:turns.get('body')?.turn};
  };
  assert.deepEqual(page(base,true),{tracks:[],start:undefined,after:undefined},'it stays as it stood');
  assert.deepEqual(page(base,false),{tracks:[],start:base,after:base},'it is shown turned');
  assert.deepEqual(page(null,true),{tracks:[['rotation',[0,0,0,1],[0,0,0,1]]],start:undefined,after:undefined},'taken away turned, it is back upright');
});

function aligning(distance:number):Graph {
  const part=[...sample.occIds].find(p=>project.occ.get(p)?.name==='[a]_gusset_x12'&&project.occ.get(p)!.path.some(n=>n.includes('_Back')))!;
  const at=sample.seat(part)!;
  return graph([
    {id:'receiver',verb:'reference',parts:[{occ:[sheet]}]},
    {id:'align',base:{result:'receiver'},inputs:[{part:{occ:[part]},how:{kind:'place',dir:'-y',distance,align:{axis:'+x',pivot:{part:{occ:[part]},point:transformPoint(invertRigid(at.world),at.center)},angle:90}}}]},
  ]);
}
test('alignment refuses a turn which is not clear of its receiver',()=>{
  const bad=buildModel(project,aligning(1),[sample]);
  assert.ok(bad.samples[0]!.problems.some(p=>p.code==='ALIGNMENT_NOT_CLEAR'));
  const good=buildModel(project,aligning(150),[sample]);
  assert.deepEqual(good.samples[0]!.problems,[]);
});
test('alignment is one operation with a clear turn followed by axial entry, shared by proof and playback',()=>{
  const g=aligning(150),m=buildModel(project,g,[sample]),sm=m.samples[0]!,op=sm.operations.get('align')![0]!;
  assert.equal(op.phases.length,2);
  assert.deepEqual(op.phases.map(p=>p.kind),['turn','line']);
  assert.ok(Math.abs(op.phases[0]!.from.angle-Math.PI/2)<1e-9);
  assert.equal(op.phases[0]!.to.angle,0);
  assert.deepEqual(op.phases[0]!.to,op.phases[1]!.from);
  assert.deepEqual(op.phases[0]!.permits,{seat:false,thread:false,deflection:false});
  assert.deepEqual(checkPhases(op).map(p=>p.kind),['line','turn']);
  const c=compileGraph(m),segments=Object.values((c.doc as any).seq.stageTimelines).flatMap((s:any)=>s.segments) as any[];
  assert.deepEqual(c.errors,[]);
  assert.equal(segments.length,2);
  const turn=segments[0].tracks.find((t:any)=>t.channel==='rotation');
  assert.ok(turn&&Math.abs(turn.from[0]-Math.SQRT1_2)<1e-6);
  assert.deepEqual(turn.to,[0,0,0,1]);
  const line=segments[1].tracks.find((t:any)=>t.channel==='translation');
  assert.deepEqual(line.from,op.phases[1]!.from.offset);
  assert.deepEqual(line.to,op.end.offset);
});
function carrierStack(axis=false):{g:Graph;carrier:string;nut:string;clip:string} {
  const members=[...sample.occIds].filter(p=>{const path=project.occ.get(p)!.path;return path.some(n=>n.endsWith('_Lid:1'))&&path.includes('Gusset_Unit_x8:1');});
  const carrier=members.find(p=>project.occ.get(p)!.name==='[a]_gusset_x12')!;
  const nut=members.find(p=>project.occ.get(p)!.name==='M3 nut')!;
  const clip=members.find(p=>project.occ.get(p)!.name==='latch_pin_x60')!;
  assert.ok(carrier&&nut&&clip);
  const at=sample.seat(carrier)!,point=transformPoint(invertRigid(at.world),sample.seat(nut)!.center);
  const carrierPivot={part:{occ:[carrier]},point:transformPoint(invertRigid(at.world),at.center)};
  const g=graph([
    {id:'carrier',verb:'given',parts:[{occ:[carrier]}],chapter:'Prepare',workingFrame:{axis:'+y',pivot:carrierPivot,angle:90}},
    {id:'magazine',base:{result:'carrier'},inputs:[{stack:[{occ:[nut]},{occ:[clip]}],...(axis?{axis:{dir:'-x',through:{part:{occ:[carrier]},point}}}:{carrier:{occ:[carrier]}}),how:{kind:'stack',dir:'base:+z',distance:30}}],chapter:'Prepare'},
  ]);
  return {g,carrier,nut,clip};
}
test('carrier magazines need no terminal screw and preserve each seat while queuing pieces one at a time',()=>{
  const {g,nut,clip}=carrierStack(),m=buildModel(project,g,[sample]),sm=m.samples[0]!;
  assert.deepEqual(sm.problems,[]);
  const ops=sm.operations.get('magazine')!;
  assert.equal(ops.length,2);
  assert.ok(ops.every(op=>op.stack?.checkedQueue&&!op.screw));
  assert.deepEqual(ops[0]!.stack!.order,[nut,clip]);
  // Checked where the Builder stages the queue (core/magazine-motion.ts magazineQueuePlan at the stack's spread): the
  // first piece at the approach start, each next one out along the feed by the queue's offset, side by side or not.
  const queue=must(magazineQueuePlan(ops.map(op=>{const from=must(op.stack?.unstaged,'unstaged');return {travel:op.end.offset.map((v,i)=>v-(from[i]??0)),boxes:op.movers.map(p=>{const b=must(sample.seat(p),p).box;return [b.min.map((v,i)=>v+(from[i]??0)),b.max.map((v,i)=>v+(from[i]??0))] as const;})};}),STACK_SPREAD_MM),'queue');
  ops.forEach((op,n)=>{const from=must(op.stack?.unstaged,'unstaged'),dir=from.map((v,i)=>v-(op.end.offset[i]??0)),l=Math.hypot(...dir),q=queue[n]?.offset??NaN;assert.deepEqual(op.start.offset.map(v=>Math.round(v*1e6)/1e6+0),from.map((v,i)=>Math.round((v+(dir[i]??0)/l*q)*1e6)/1e6+0),'checked where the Builder stages it');});
  assert.ok(ops[0]!.present.includes(clip),'the waiting clip is part of the nut sweep');
  assert.deepEqual(new Map(ops[0]!.displaced).get(clip),ops[1]!.start.offset.map((v,i)=>v-ops[0]!.frame[i]!));
  const c=compileGraph(m),segments=Object.values((c.doc as any).seq.stageTimelines).flatMap((s:any)=>s.segments) as any[];
  assert.deepEqual(c.errors,[]);
  assert.equal(segments.length,1,'the magazine uses the same serial slot beat as a screw stack');
  const tracks=segments[0].tracks.filter((t:any)=>t.channel==='translation');
  assert.equal(tracks.length,2);
  // Turned with the carrier, each piece starts turned and only travels: a rotation of its own would put it back in the first slot.
  const start=must(Object.values((c.doc['seq'] as TimelineSequence).stageTimelines??{})[0],'the stage').initial;
  assert.equal(segments[0].tracks.length,tracks.length);
  assert.deepEqual(Object.keys(start.rotation).filter(k=>k==='occ|'+nut||k==='occ|'+clip).length,2,'each piece starts turned');
  for(const [i,t] of tracks.entries()) {
    assert.equal(t.behaviors.magazine,true);
    assert.equal(t.behaviors.staggerMs,500);
    // As the shipped manuals play a magazine: every piece starts at the stack's approach start and the Builder stages
    // the queue by the stack's spread, where the checks place the waiting pieces (op.start).
    assert.equal(t.behaviors.spreadMm,STACK_SPREAD_MM,'the Builder stages the queue by the stack spread');
    assert.equal(t.behaviors.screwIn,undefined);
    assert.deepEqual(t.behaviors.participantOrder,[nut,clip].map(p=>'occ|'+p));
    assert.deepEqual((t.from as number[]).map(v=>v+0),must(ops[i]?.stack?.unstaged,'unstaged start').map(v=>Math.round(v*1e4)/1e4+0));
  }
  // A physical pin axis is stricter than a carrier's parallel seats.
  const strict=buildModel(project,carrierStack(true).g,[sample]);
  assert.ok(strict.samples[0]!.problems.some(p=>p.code==='STACK_OFF_AXIS'),'the corner nut and clip are not coaxial');
  const one=carrierStack(true);
  one.g.joins[1]!.inputs![0]!.stack=[{occ:[one.nut]}];
  assert.deepEqual(buildModel(project,one.g,[sample]).samples[0]!.problems,[],'a nut on an explicit carrier axis needs no screw');
});
test('a magazine without a sweepable loading direction is refused at resolution',()=>{
  const {g}=carrierStack();
  delete g.joins[1]!.inputs![0]!.how.dir;
  const m=buildModel(project,g,[sample]);
  assert.ok(m.samples[0]!.problems.some(p=>p.code==='STACK_AXIS_UNRESOLVED'&&p.message.includes('how.dir is not given')),'the refusal says which direction is missing');
});
test('an authored pin axis queues bearings and shims, with an optional screw spinning only at the end',()=>{
  const definitions=[
    ['pin','Carrier pin',[-2,-2,0],[2,2,10]],
    ['bearing','Bearing',[-3,-3,1],[3,3,3]],
    ['shim','Shim',[-3,-3,4],[3,3,5]],
    ['screw','M3 screw',[-1,-1,6],[1,1,8]],
  ] as [string,string,Vec3,Vec3][];
  const occurrences=new Map(definitions.map(([id,name,min,max])=>[id,{occId:id,key:'occ|'+id,geomId:id,name,path:['Fixture',name],scope:['fixture'],world:IDENTITY,box:{min,max},center:min.map((v,i)=>(v+max[i]!)/2) as Vec3,fastener:id==='screw'?{axis:[0,0,1] as Vec3,head:[0,0,1] as Vec3}:null,deflection:null}]));
  const sample0={...sample,occIds:new Set(occurrences.keys()),seat:(p:string)=>occurrences.get(p)};
  const project0={...project,occ:occurrences,samples:[sample0],checkSamples:new Map([[sample0.family,sample0]]),connections:[],connectionsOf:new Map()};
  for(const terminal of [false,true]) {
    const g=graph([
      {id:'pin',verb:'given',parts:[{occ:['pin']}]},
      {id:'load',base:{result:'pin'},inputs:[{stack:[{occ:['bearing']},{occ:['shim']}],axis:{dir:'+z',through:{part:{occ:['pin']},point:[0,0,5]}},...(terminal?{screw:{occ:['screw']}}:{}),how:{kind:'stack',distance:12}}]},
    ]);
    const model=buildModel(project0,g,[sample0]),sm=model.samples[0]!;
    assert.deepEqual(sm.problems,[]);
    const ops=sm.operations.get('load')!;
    assert.equal(ops.length,terminal?3:2);
    assert.ok(ops[1]!.start.offset[2]>ops[0]!.start.offset[2],'a coaxial shim is parked clear behind the bearing');
    assert.ok(ops.every((op,i)=>op.screw===(terminal&&i===2)));
    const c=compileGraph(model),tracks=Object.values((c.doc as any).seq.stageTimelines).flatMap((s:any)=>s.segments).flatMap((s:any)=>s.tracks).filter((t:any)=>t.channel==='translation') as any[];
    assert.deepEqual(c.errors,[]);
    assert.ok(tracks.every(t=>t.behaviors.spreadMm===STACK_SPREAD_MM&&t.behaviors.staggerMs===500));
    assert.equal(tracks.filter(t=>t.behaviors.screwIn).length,terminal?1:0);
    for(const op of ops) {
      const t=tracks.find(t=>t.target==='occ|'+op.movers[0]);
      assert.deepEqual(t.from,must(op.stack?.unstaged,'unstaged start'));
      assert.deepEqual(t.to,op.end.offset);
    }
  }
});
test('a stack takes the named pieces that sit on its carrier, in turn along it, and side keeps one end of a shaft',()=>{
  // One corner unit: three bearings of one name on a standoff and a pin, a washer between the standoff's two, springs at
  // both ends of the pin, and a loose bearing on neither.
  const definitions=[
    ['standoff','Standoff',[-2.5,-2.5,0],[2.5,2.5,30]],
    ['pin','Pin',[13.5,-2.5,-5],[18.5,2.5,35]],
    ['b1','Bearing',[-7.5,-7.5,2],[7.5,7.5,6]],
    ['washer','Washer',[-6.5,-6.5,6.5],[6.5,6.5,10.5]],
    ['b3','Bearing',[-7.5,-7.5,11],[7.5,7.5,15]],
    ['p1','Bearing',[8.5,-7.5,0],[23.5,7.5,4]],
    ['p2','Bearing',[8.5,-7.5,26],[23.5,7.5,30]],
    ['s1','Spring',[11,-5,5],[21,5,5.5]],
    ['s2','Spring',[11,-5,24],[21,5,24.5]],
    ['loose','Bearing',[42.5,-7.5,0],[57.5,7.5,4]],
  ] as [string,string,Vec3,Vec3][];
  const occurrences=new Map(definitions.map(([id,name,min,max])=>[id,{occId:id,key:'occ|'+id,geomId:id,name,path:['Fixture','Corner',name],scope:['fixture','corner'],world:IDENTITY,box:{min,max},center:min.map((v,i)=>(v+(max[i]??0))/2) as Vec3,fastener:null,deflection:null}]));
  const sample0={...sample,occIds:new Set(occurrences.keys()),seat:(p:string)=>occurrences.get(p)};
  const project0={...project,occ:occurrences,samples:[sample0],checkSamples:new Map([[sample0.family,sample0]]),connections:[],connectionsOf:new Map()};
  const named=(name:string,extra:Record<string,unknown>={})=>({name,in:'Corner',...extra});
  const build=(joins:unknown[])=>must(buildModel(project0,graph(joins),[sample0]).samples[0],'the fixture sample');
  const sm=build([
    {id:'standoff',base:{part:named('Standoff')},inputs:[{carrier:named('Standoff'),stack:[named('Bearing'),named('Washer'),named('Bearing')],how:{kind:'stack',dir:'+z',distance:30}}]},
    {id:'pin',base:{part:named('Pin')},inputs:[
      {carrier:named('Pin'),stack:[named('Spring',{side:'base:+z'})],how:{kind:'stack',dir:'+z',distance:20}},
      {carrier:named('Pin'),stack:[named('Spring',{side:'base:-z'}),named('Bearing',{side:'base:-z'})],how:{kind:'stack',dir:'-z',distance:20}},
    ]},
  ]);
  assert.deepEqual(sm.problems,[]);
  // Same-name bearings on the pin and the loose one are not the standoff's: the name listed twice takes its two in turn.
  assert.deepEqual(sm.operations.get('standoff')?.map(op=>op.movers[0]),['b1','washer','b3']);
  assert.deepEqual(sm.operations.get('pin')?.map(op=>op.movers[0]),['s2','s1','p1'],'each end of the pin takes its own spring');
  assert.equal(sm.owner.get('p1')?.join,'pin');
  assert.equal(sm.owner.get('p2'),undefined,'a bearing the stack does not reach stays unjoined');
  assert.equal(sm.owner.get('loose'),undefined);
  // An entry whose every match is off its carrier brings nothing: refused.
  const off=build([{id:'standoff',base:{part:named('Standoff')},inputs:[{carrier:named('Standoff'),stack:[{occ:['loose']}],how:{kind:'stack',dir:'+z',distance:30}}]}]);
  assert.ok(off.problems.some(p=>p.code==='STACK_OFF_AXIS'&&p.message.includes('stack[0]')));
  // A stack on its terminal screw alone takes the pieces on that screw: side there is refused, naming the carrier instead.
  const problems:Problem[]=[];
  normalizeJoin({id:'screwed',base:{part:named('Standoff')},inputs:[{stack:[named('Washer',{side:'base:+z'}),named('Bearing')],how: {kind:'stack', distance: 20}}]},problems);
  assert.ok(problems.some(p=>p.message.includes('stack[0].side')&&p.message.includes('carrier')));
});
test('a stack refusal says where its line resolved, how far off each copy is and what it is coaxial with',()=>{
  // A live shaft through a plate bearing, a spacer and two springs on the shaft, and a third spring of the same name on
  // a screw of another stack of the unit: the round 14 rear mount, in fixture form.
  const definitions=[
    ['shaft','Shaft',[-2.5,-2.5,-18],[2.5,2.5,18]],
    ['bearing','Bearing',[-7.5,-7.5,14],[7.5,7.5,18]],
    ['spacer','Spacer',[-4,-4,1],[4,4,14]],
    ['s1','Spring',[-5,-5,0.5],[5,5,1.05]],
    ['s2','Spring',[-5,-5,-14.05],[5,5,-13.5]],
    ['s3','Spring',[45,-5,-17.05],[55,5,-16.5]],
    ['screw','Screw',[47.5,-2.5,-18.5],[52.5,2.5,-6.8]],
  ] as [string,string,Vec3,Vec3][];
  const occurrences=new Map(definitions.map(([id,name,min,max])=>[id,{occId:id,key:'occ|'+id,geomId:id,name,path:['Fixture','Corner',name],scope:['fixture','corner'],world:IDENTITY,box:{min,max},center:min.map((v,i)=>(v+(max[i]??0))/2) as Vec3,fastener:id==='screw'?{axis:[0,0,1] as Vec3,head:[0,0,-1] as Vec3}:null,deflection:null}]));
  const sample0={...sample,occIds:new Set(occurrences.keys()),seat:(p:string)=>occurrences.get(p)};
  const project0={...project,occ:occurrences,samples:[sample0],checkSamples:new Map([[sample0.family,sample0]]),connections:[],connectionsOf:new Map()};
  const named=(name:string)=>({name,in:'Corner'});
  const load=(input:Record<string,unknown>,given=['Shaft','Bearing'])=>must(buildModel(project0,graph([
    {id:'unit',verb:'given',parts:given.map(named)},
    {id:'load',base:{result:'unit'},inputs:[{stack:[named('Spacer'),named('Spring')],how:{kind:'stack',distance:20},...input}]},
  ]),[sample0]).samples[0],'the fixture sample').problems;
  const through=(name:string,at:Vec3)=>({axis:{dir:'+z',through:{part:named(name),at}}});
  // The axis through the bearing's corner (at is a fraction of its bounds): 10.61 mm off the shaft, missing every piece.
  const corner=load(through('Bearing',[0,0,0]));
  const spacer=must(corner.find(p=>p.code==='STACK_OFF_AXIS'&&p.message.startsWith('inputs[0].stack[0]')),'the spacer is refused');
  for(const words of ['authored axis "+z" through Bearing in Corner at [0,0,0]','the line along +z through (-7.5, -7.5, 14)','10.61 mm across it from the centre of Bearing (0, 0, 16)','at is a fraction of the part\'s own bounds','reaching 14..18 along it (the length of Bearing','Spacer at (0, 0, 7.5) is 10.61 mm from the line, which misses it by 3.5 mm (tolerance 1.6 mm), its own axis 0.0 deg from it','coaxial with Shaft (0 mm, which spans -18..18 along +z)']) assert.ok(spacer.message.includes(words),`${words}: ${spacer.message}`);
  assert.ok(spacer.alternatives?.includes('axis.through: {part: {"name":"Bearing","in":["Corner"]}, at: [0.5, 0.5, 0.5]}, the centre of Bearing'));
  assert.ok(spacer.alternatives?.includes('axis: {dir: "+z", through: {part: {"name":"Shaft","in":["Corner"]}, at: [0.5, 0.5, 0.5]}}'),'the shaft is present: no "once it is present"');
  const springs=must(corner.find(p=>p.code==='STACK_OFF_AXIS'&&p.message.startsWith('inputs[0].stack[1]')),'the springs are refused');
  assert.ok(springs.message.startsWith('inputs[0].stack[1]: 3x Spring are not on the stack\'s authored axis'));
  assert.ok(springs.message.includes('Of the 3 Spring, 2 ((0, 0, -13.77), (0, 0, 0.78)) coaxial with Shaft, 1 ((50, 0, -16.77)) coaxial with Screw.'),springs.message);
  assert.ok(springs.alternatives?.every(a=>!a.includes('"Screw"')),'the line most copies share is the one suggested');
  // Through the bearing's centre: the spacer reaches the bearing, the springs lie on the line beyond its width.
  const centre=load(through('Bearing',[0.5,0.5,0.5]));
  assert.ok(!centre.some(p=>p.message.startsWith('inputs[0].stack[0]')),'the spacer sits within the bearing\'s reach');
  const beyond=must(centre.find(p=>p.code==='STACK_OFF_AXIS'),'the springs are refused');
  assert.ok(beyond.message.includes('Spring at (0, 0, 0.78) is 0 mm from the line, which passes through it, its own axis 0.0 deg from it, at 0.5..1.05 along it, 12.95 mm beyond the reach, coaxial with Shaft'),beyond.message);
  // Following the message: the shaft as through part takes the spacer and both springs, and leaves the screw's spring.
  assert.deepEqual(load({...through('Shaft',[0.5,0.5,0.5]),stack:[named('Spring'),named('Spacer')]}).filter(p=>p.code.startsWith('STACK_')),[]);
  // A carrier not yet present: the refusal names what the carrier selector matched and the line the piece is on.
  const absent=must(load({carrier:named('Shaft'),how:{kind:'stack',dir:'+z',distance:20}},['Bearing']).find(p=>p.code==='STACK_CARRIER_UNRESOLVED'),'no carrier present');
  assert.ok(absent.message.includes('the carrier Shaft in Corner names Shaft in this configuration, none of them present when this input plays, and Spacer at (0, 0, 7.5) is coaxial with Shaft (0 mm, which spans -18..18 along +z, and is not present before this input)'),absent.message);
  // A pivot off its part: where it landed, and the part's own bounds and centre.
  const off=load({axis:{dir:'+z',through:{part:named('Bearing'),point:[0,0,30]}}});
  const pivot=must(off.find(p=>p.code==='PIVOT_OFF_PART'),'the pivot is off the bearing');
  assert.ok(pivot.message.includes('point [0,0,30] (mm in its own CAD frame) lands at (0, 0, 30), 12 mm outside it. Its own bounds run (-7.5, -7.5, 14)..(7.5, 7.5, 18), so its centre is at: [0.5, 0.5, 0.5] or point: [0, 0, 16]'),pivot.message);
  assert.ok(pivot.warning&&!off.some(p=>p.code==='STACK_AXIS_UNRESOLVED'),'the line runs through the point as written');
});
test('a stack refusal suggests the coaxial shaft along its own axis, and reports a near miss as a miss',()=>{
  // The round 14 rear mount fixture, built along z or turned to lie along x (z and x swapped).
  const fixture=(horizontal:boolean)=>{
    const turn=(v:Vec3):Vec3=>horizontal?[v[2],v[1],v[0]]:v;
    const definitions=[
      ['shaft','Shaft',[-2.5,-2.5,-18],[2.5,2.5,18]],
      ['bearing','Bearing',[-7.5,-7.5,14],[7.5,7.5,18]],
      ['spacer','Spacer',[-4,-4,1],[4,4,14]],
      ['s1','Spring',[-5,-5,0.5],[5,5,1.05]],
      ['s2','Spring',[-5,-5,-14.05],[5,5,-13.5]],
    ] as [string,string,Vec3,Vec3][];
    const occurrences=new Map(definitions.map(([id,name,a,b])=>{
      const min=turn(a),max=turn(b);
      return [id,{occId:id,key:'occ|'+id,geomId:id,name,path:['Fixture','Corner',name],scope:['fixture','corner'],world:IDENTITY,box:{min,max},center:min.map((v,i)=>(v+(max[i]??0))/2) as Vec3,fastener:null,deflection:null}];
    }));
    const sample0={...sample,occIds:new Set(occurrences.keys()),seat:(p:string)=>occurrences.get(p)};
    const project0={...project,occ:occurrences,samples:[sample0],checkSamples:new Map([[sample0.family,sample0]]),connections:[],connectionsOf:new Map()};
    const named=(name:string)=>({name,in:'Corner'});
    return (axis:unknown,stack=[named('Spacer'),named('Spring')])=>must(buildModel(project0,graph([
      {id:'unit',verb:'given',parts:[named('Shaft'),named('Bearing')]},
      {id:'load',base:{result:'unit'},inputs:[{stack,how:{kind:'stack',distance:20},axis}]},
    ]),[sample0]).samples[0],'the fixture sample');
  };
  const named=(name:string)=>({name,in:'Corner'});
  // A shaft along x, the axis authored along z through the bearing: the suggestion runs along the shaft's own axis.
  const flat=fixture(true);
  const refused=flat({dir:'+z',through:{part:named('Bearing'),at:[0.5,0.5,0.5]}}).problems.filter(p=>p.code==='STACK_OFF_AXIS');
  assert.ok(refused.length&&refused.every(p=>p.message.includes('coaxial with Shaft (0 mm, which spans -18..18 along +x)')),JSON.stringify(refused));
  const suggested=refused.flatMap(p=>p.alternatives??[]).filter(a=>a.includes('"Shaft"'));
  assert.ok(suggested.length&&suggested.every(a=>a.startsWith('axis: {dir: "+x", through: {part: {"name":"Shaft","in":["Corner"]}, at: [0.5, 0.5, 0.5]}}')),JSON.stringify(suggested));
  // Following it takes both springs and the spacer.
  const dir=must(/dir: "([^"]+)"/.exec(suggested[0] as string)?.[1],'the suggested direction');
  const followed=flat({dir,through:{part:named('Shaft'),at:[0.5,0.5,0.5]}},[named('Spring'),named('Spacer')]);
  assert.deepEqual(followed.problems.filter(p=>p.code.startsWith('STACK_')),[]);
  assert.deepEqual(must(followed.nodes.get('load'),'the load join').instances.flatMap(i=>i.arrivals).flatMap(a=>a.occ).sort(),['s1','s2','spacer']);
  // A line 6 mm off the springs' centre misses their 10 mm bounds by 1 mm: within tolerance, but a miss, not a pass.
  const gap=fixture(false)({dir:'+z',through:{part:named('Bearing'),point:[-6,0,16]}}).problems.find(p=>p.code==='STACK_OFF_AXIS'&&p.message.startsWith('inputs[0].stack[1]'));
  assert.ok(gap?.message.includes('Spring at (0, 0, 0.78) is 6 mm from the line, which misses it by 1 mm, within the 1.6 mm tolerance'),gap?.message);
  assert.ok(!gap?.message.includes('passes through'),gap?.message);
});
test('a stack refusal suggests a line that takes the pieces, and never claims absence from a search it cut short',()=>{
  const build=(definitions:[string,string,Vec3,Vec3][],axes:Record<string,Vec3>={})=>{
    const occurrences=new Map(definitions.map(([id,name,min,max])=>[id,{occId:id,key:'occ|'+id,geomId:id,name,path:['Fixture','Corner',name],scope:['fixture','corner'],world:IDENTITY,box:{min,max},center:min.map((v,i)=>(v+(max[i]??0))/2) as Vec3,fastener:axes[id]?{axis:axes[id],head:axes[id]}:null,deflection:null}]));
    const sample0={...sample,occIds:new Set(occurrences.keys()),seat:(p:string)=>occurrences.get(p)};
    const project0={...project,occ:occurrences,samples:[sample0],checkSamples:new Map([[sample0.family,sample0]]),connections:[],connectionsOf:new Map()};
    return (input:Record<string,unknown>,given=['Shaft','Bearing'])=>must(buildModel(project0,graph([
      {id:'unit',verb:'given',parts:given.map(named)},
      {id:'load',base:{result:'unit'},inputs:[{stack:[named('Spring'),named('Spacer')],how:{kind:'stack',distance:20},...input}]},
    ]),[sample0]).samples[0],'the fixture sample');
  };
  const named=(name:string)=>({name,in:'Corner'});
  // A 300 mm shaft along +x with springs near both ends, the axis authored 4 deg off it: kept, that direction would miss
  // the springs by more than the tolerance at their distance, so the suggestion runs along the shaft itself.
  const long=build([
    ['shaft','Shaft',[-150,-2.5,-2.5],[150,2.5,2.5]],
    ['bearing','Bearing',[146,-7.5,-7.5],[150,7.5,7.5]],
    ['spacer','Spacer',[100,-4,-4],[140,4,4]],
    ['s1','Spring',[120,-5,-5],[120.55,5,5]],
    ['s2','Spring',[-120.55,-5,-5],[-120,5,5]],
  ]);
  const tilt:Vec3=[Math.cos(4*Math.PI/180),Math.sin(4*Math.PI/180),0];
  const refused=long({axis:{dir:tilt,through:{part:named('Bearing'),at:[0.5,0.5,0.5]}}}).problems.filter(p=>p.code==='STACK_OFF_AXIS');
  const suggested=must(refused.flatMap(p=>p.alternatives??[]).find(a=>a.includes('"Shaft"')),'an axis through the shaft is suggested');
  const dir=JSON.parse(must(/dir: ("[^"]+"|\[[^\]]+\])/.exec(suggested)?.[1],'the suggested direction')) as unknown;
  assert.equal(dir,'+x',suggested);
  const followed=long({axis:{dir,through:{part:named('Shaft'),at:[0.5,0.5,0.5]}}});
  assert.deepEqual(followed.problems.filter(p=>p.code.startsWith('STACK_')),[],'the suggested line takes the pieces');
  assert.deepEqual(must(followed.nodes.get('load'),'the load join').instances.flatMap(i=>i.arrivals).flatMap(a=>a.occ).sort(),['s1','s2','spacer']);
  // The round 14 fixture crowded with 33 parts around the upper spring, none coaxial: the shaft through the springs is
  // still read first, and a spring alone among them is said to have no coaxial part among those checked, not none at all.
  const corner:[string,string,Vec3,Vec3][]=[
    ['shaft','Shaft',[-2.5,-2.5,-18],[2.5,2.5,18]],
    ['bearing','Bearing',[-7.5,-7.5,14],[7.5,7.5,18]],
    ['spacer','Spacer',[-4,-4,1],[4,4,14]],
    ['s1','Spring',[-5,-5,0.5],[5,5,1.05]],
    ['s2','Spring',[-5,-5,-14.05],[5,5,-13.5]],
    ['s3','Spring',[45,-5,-17.05],[55,5,-16.5]],
    ['screw','Screw',[47.5,-2.5,-18.5],[52.5,2.5,-6.8]],
    // Each box holds the upper spring's centre, as a shaft through it would, but its own centre is off that line.
    ...Array.from({length:33},(_v,k):[string,string,Vec3,Vec3]=>[`d${k}`,'Clip',[-0.5,-0.5,-0.05],[6.5,6.5,1.55]]),
  ];
  const crowded=build(corner,{screw:[0,0,1]});
  const springs=(problems:readonly Problem[])=>must(problems.find(p=>p.code==='STACK_OFF_AXIS'&&p.message.startsWith('inputs[0].stack[0]')),'the springs are refused').message;
  const found=springs(crowded({axis:{dir:'+z',through:{part:named('Bearing'),at:[0,0,0]}}}).problems);
  assert.ok(found.includes('Spring at (0, 0, 0.78) is 10.61 mm from the line, which misses it by 2.5 mm (tolerance 1.6 mm), its own axis 0.0 deg from it, at 0.5..1.05 along it, 12.95 mm beyond the reach, coaxial with Shaft'),found);
  const lone=build([...corner.filter(([id])=>!['shaft','bearing','spacer','s2'].includes(id)),['bearing','Bearing',[30,-7.5,14],[45,7.5,18]]],{screw:[0,0,1]});
  const cut=springs(lone({axis:{dir:'+z',through:{part:named('Bearing'),at:[0,0,0]}}},['Bearing']).problems);
  assert.ok(cut.includes('Spring at (0, 0, 0.78) is 30.92 mm from the line, which misses it by 25 mm (tolerance 1.6 mm), its own axis 0.0 deg from it, at 0.5..1.05 along it, 12.95 mm beyond the reach, and no coaxial part among the nearest 32 checked.'),cut);
  assert.ok(cut.includes('Of the 2 Spring, 1 ((0, 0, 0.78)) no coaxial part among the nearest 32 checked, 1 ((50, 0, -16.77)) coaxial with Screw.'),cut);
  assert.ok(!cut.includes('coaxial with no part')&&!cut.includes('coaxial with nothing near'),cut);
});
test('a working frame of angle 0 puts a standalone unit on the bench as it lies',()=>{
  // A sheet never installed in the guide, worked on where it is: on the bench, unturned.
  const flat=graph([{id:'sheet',verb:'given',parts:[{occ:[sheet]}],chapter:'Bench',workingFrame:{axis:'+x',pivot,angle:0}}]);
  const sm=buildModel(project,flat,[sample]).samples[0];
  assert.ok(sm);
  assert.deepEqual(sm.problems,[]);
  const frame=sm.frames.get('sheet#0');
  assert.equal(frame?.kind,'bench');
  assert.ok(sameRotation(frame?.rotation,undefined),'unturned');
  // Without a working frame the same unit is built in place.
  const placed=buildModel(project,graph([{id:'sheet',verb:'given',parts:[{occ:[sheet]}],chapter:'Bench'}]),[sample]).samples[0];
  assert.equal(placed?.frames.get('sheet#0')?.kind,'seat');
  // A rock or alignment still needs a turn.
  const problems:Problem[]=[];
  normalizeJoin({id:'r',base:{part:{occ:[sheet]}},inputs:[{part:{occ:[sheet]},how:{kind:'place',dir:'+z',rock:{axis:'+x',pivot,angle:0}}}]},problems);
  assert.ok(problems.some(p=>p.code==='BAD_SHAPE'));
});

test('a zero working frame adds no hold track: the plate stays out of the step\'s movers',()=>{
  // A plate with an insert, installed later: a bench unit with or without the zero frame, the same movers either way.
  const part=[...sample.occIds].find(p=>project.occ.get(p)?.name==='[a]_gusset_x12'&&project.occ.get(p)?.path.some(n=>n.includes('_Back')));
  assert.ok(part);
  const movers=(frame:boolean):string[]=>{
    const g=graph([
      {id:'sheet',verb:'given',parts:[{occ:[sheet]}],chapter:'Bench',...(frame?{workingFrame:{axis:'+x',pivot,angle:0}}:{})},
      {id:'fit',base:{result:'sheet'},inputs:[{part:{occ:[part]},how:{kind:'place',dir:'+y',distance:30}}],chapter:'Bench'},
    ]);
    const compiled=compileGraph(buildModel(project,g,[sample]));
    const doc=compiled.doc as unknown as {seq:{stageTimelines:Record<string,{segments:{stepKey:string;tracks:{target:string}[]}[]}>}};
    return [...new Set(Object.values(doc.seq.stageTimelines).flatMap(t=>t.segments).filter(s=>s.stepKey==='js_fit').flatMap(s=>s.tracks.map(t=>t.target)))].sort();
  };
  assert.deepEqual(movers(true),movers(false));
  assert.ok(!movers(true).includes('occ|'+sheet));
});

test('180-degree turns emit a midpoint quaternion so playback follows the swept arc in both directions',()=>{
  const rotateVec=(q:readonly number[],v:Vec3):Vec3=>{
    const [qx=0,qy=0,qz=0,qw=1]=q, [vx,vy,vz]=v;
    const tx=2*(qy*vz-qz*vy), ty=2*(qz*vx-qx*vz), tz=2*(qx*vy-qy*vx);
    return [vx+qw*tx+(qy*tz-qz*ty), vy+qw*ty+(qz*tx-qx*tz), vz+qw*tz+(qx*ty-qy*tx)];
  };
  const probes:Vec3[]=[[1,0,0],[0,1,0],[0,0,1]];
  const checkTurn=(joins:unknown[],joinId:string,partId:string,expectMid:boolean)=>{
    const m=buildModel(project,graph(joins),[sample]), sm=must(m.samples[0],'sample');
    assert.deepEqual(sm.problems,[]);
    const op=must(sm.operations.get(joinId)?.[0],'operation');
    const phase=must(op.phases.find(ph=>ph.kind==='turn'),'turn phase');
    const c=compileGraph(m);
    assert.deepEqual(c.errors,[]);
    const seq=(c.doc as {seq:TimelineSequence}).seq;
    assert.deepEqual(validateStageTimelineSequence(seq),[]);
    const stepKey=`js_${joinId}`;
    const tracks=Object.values(seq.stageTimelines??{}).flatMap(st=>st.segments).find(seg=>seg.stepKey===stepKey)?.tracks??[];
    const rot=tracks.find(t=>t.channel==='rotation'&&t.target==='occ|'+partId);
    assert.ok(rot);
    assert.equal(rot.mid!==undefined,expectMid);
    const stepIndex=seq.steps.findIndex(s=>s.key===stepKey);
    assert.ok(stepIndex>=0);
    const sampled:Vec3[][]=[];
    for(const u of [0,0.25,0.5,0.75,1]){
      const q=must(sampleTimelineState(seq,stepIndex,u*500).rotation['occ|'+partId],'sampled rotation');
      const swept=rotationAt(op,partId,{offset:phase.from.offset,angle:phase.from.angle+(phase.to.angle-phase.from.angle)*u})?.matrix??IDENTITY;
      const vecs=probes.map(v=>rotateVec(q,v));
      sampled.push(vecs);
      probes.forEach((v,i)=>{
        const want=transformDir(swept,v), got=must(vecs[i],'rotated probe');
        assert.ok(Math.hypot(got[0]-want[0],got[1]-want[1],got[2]-want[2])<1e-6);
      });
    }
    return sampled;
  };
  for(const axis of ['+x','+y'] as const){
    const pos=checkTurn([
      {id:'sheet',verb:'given',parts:[{occ:[sheet]}],chapter:'Bench',workingFrame:{axis:'+x',pivot,angle:90}},
      {id:'flip',verb:'actuate',base:{result:'sheet'},motion:{kind:'turn',axis,pivot,angle:180},chapter:'Bench'},
    ],'flip',sheet,true);
    const neg=checkTurn([
      {id:'sheet',verb:'given',parts:[{occ:[sheet]}],chapter:'Bench',workingFrame:{axis:'+x',pivot,angle:90}},
      {id:'flip',verb:'actuate',base:{result:'sheet'},motion:{kind:'turn',axis,pivot,angle:-180},chapter:'Bench'},
    ],'flip',sheet,true);
    const midDelta=probes.reduce((best,_,i)=>{
      const a=must(pos[2]?.[i],'pos mid'), b=must(neg[2]?.[i],'neg mid');
      return Math.max(best,Math.hypot(a[0]-b[0],a[1]-b[1],a[2]-b[2]));
    },0);
    assert.ok(midDelta>1.9,'opposite 180-degree working-frame turns swing across opposite sides');
  }
  const part=must([...sample.occIds].find(p=>project.occ.get(p)?.name==='[a]_gusset_x12'&&project.occ.get(p)?.path.some(n=>n.includes('_Back'))),'gusset');
  const atSeat=must(sample.seat(part),'seat');
  const partPivot={part:{occ:[part]},point:transformPoint(invertRigid(atSeat.world),atSeat.center)};
  const alignPos=checkTurn([
    {id:'receiver',verb:'reference',parts:[{occ:[sheet]}]},
    {id:'align',base:{result:'receiver'},inputs:[{part:{occ:[part]},how:{kind:'place',dir:'-y',distance:150,align:{axis:'+x',pivot:partPivot,angle:180}}}]},
  ],'align',part,true);
  const alignNeg=checkTurn([
    {id:'receiver',verb:'reference',parts:[{occ:[sheet]}]},
    {id:'align',base:{result:'receiver'},inputs:[{part:{occ:[part]},how:{kind:'place',dir:'-y',distance:150,align:{axis:'+x',pivot:partPivot,angle:-180}}}]},
  ],'align',part,true);
  assert.ok(Math.hypot((alignPos[2]?.[1]?.[1]??0)-(alignNeg[2]?.[1]?.[1]??0),(alignPos[2]?.[1]?.[2]??0)-(alignNeg[2]?.[1]?.[2]??0))>1.9);
  checkTurn([
    {id:'sheet',verb:'given',parts:[{occ:[sheet]}],chapter:'Bench',workingFrame:{axis:'+x',pivot,angle:90}},
    {id:'quarter',verb:'actuate',base:{result:'sheet'},motion:{kind:'turn',axis:'+x',pivot,angle:-90},chapter:'Bench'},
  ],'quarter',sheet,false);
});
