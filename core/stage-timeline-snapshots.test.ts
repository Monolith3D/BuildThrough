import { test } from 'node:test';
import assert from 'node:assert/strict';
import { at, must } from './checked.js';
import {hydrateTimelineRuntime,invalidateStageTimeline,sampleTimelineState,timelineBoundary,timelineRecord,timelineAdmissionTargets} from './stage-timeline.js';

type TimelineSequence=import('./stage-timeline.js').TimelineSequence;
type TimelineSegment=import('./stage-timeline.js').TimelineSegment;
type TimelineTrack=import('./stage-timeline.js').TimelineTrack;
const empty=(): import('./stage-timeline.js').TimelineState=>({visible:[],pose:{},rotation:{},rotationPivot:{}});
const visibility=(reveal: string[]=[],hide: string[]=[])=>({reveal,hide});
const segment=(stepKey: string,tracks: TimelineTrack[]=[],reveal: string[]=[]): TimelineSegment=>({kind:'step',stepKey,durationMs:1000,
  bridgeBefore:{kind:'bridge',durationMs:500,tracks:[],visibility:visibility()},
  tracks,visibility:visibility(reveal),behaviors:{},focusEffective:[]});
const translation=(target: string,from: number[],to: number[],startMs=0): TimelineTrack=>({id:target+'-'+startMs,target,channel:'translation',from,to,startMs,durationMs:500});
test('boundary ownership, materialization, visibility, rotations and mutation isolation',()=>{
const a=segment('a',[
  translation('occ|a',[0,0,10],[0,0,0],500),
  translation('occ|a',[0,0,20],[0,0,10]),
],['occ|a']);
const b=segment('b',[translation('occ|b',[0,0,10],[0,0,0]),
  {id:'turn',target:'occ|b',channel:'rotation',from:[0,0,0,1],to:[0,0,Math.SQRT1_2,Math.SQRT1_2],pivot:[1,2,3],startMs:0,durationMs:500}],['occ|b']);
must(b.bridgeBefore,'the bridge before b').tracks=[translation('occ|b',[0,0,30],[0,0,10])];
const c=segment('c');
c.visibility=visibility(['occ|variant#blue'],['occ|variant#red']);
const later={...empty(),visible:['occ|a'],rotation:{'occ|a':[0,0,Math.SQRT1_2,Math.SQRT1_2]},rotationPivot:{'occ|a':[9,9,9]}};
const sequence: TimelineSequence={timelineVersion:1,groups:[],roleGroup:{},stageOrder:['one','two'],
  steps:[{key:'a',stageId:'one'},{key:'b',stageId:'one'},{key:'c',stageId:'one'},{key:'d',stageId:'two'}],
  stageTimelines:{
    one:{version:1,id:'one',label:'One',initial:{...empty(),visible:['occ|fixed','occ|variant#red'],pose:{'occ|fixed':[1,2,3]}},segments:[a,b,c]},
    two:{version:1,id:'two',label:'Two',initial:later,segments:[segment('d')]},
  }};
const authored=structuredClone(sequence);
hydrateTimelineRuntime(sequence);
const first=must(timelineRecord(sequence,0),'the record of a'), second=must(timelineRecord(sequence,1),'the record of b'), third=must(timelineRecord(sequence,2),'the record of c'), fourth=must(timelineRecord(sequence,3),'the record of d');
assert.deepEqual(first.start.pose['occ|a'],[0,0,20],'source materialization follows track time, not array order');
assert.deepEqual(first.finish.pose['occ|a'],[0,0,0],'the last timed track owns the finish');
assert.equal(first.finish.pose['occ|b'],undefined,'later bridge sources never leak backward');
assert.deepEqual(second.bridgeStart.pose['occ|b'],[0,0,30]);
assert.deepEqual(second.bridgeFinish.pose['occ|b'],[0,0,10]);
assert.equal(second.bridgeFinish.rotation['occ|b'],undefined,'step rotation sources do not leak into the bridge');
assert.deepEqual(second.start.rotation['occ|b'],[0,0,0,1]);
assert.deepEqual(second.finish.rotationPivot['occ|b'],[1,2,3]);
assert.deepEqual(second.finish.pose['occ|b'],[0,0,0]);
assert.ok(second.finish.visible.includes('occ|variant#red'));
assert.ok(!third.finish.visible.includes('occ|variant#red')&&third.finish.visible.includes('occ|variant#blue'));
assert.equal(fourth.start.rotation['occ|a'],undefined,'later stages retain the installed rotation');
assert.deepEqual(sequence.stageTimelines,authored.stageTimelines,'compilation leaves authored stages, vectors and pivots unchanged');
assert.ok(timelineAdmissionTargets(sequence,0).includes('occ|a'));
assert.ok(!timelineAdmissionTargets(sequence,3).includes('occ|a'),'context already introduced in an earlier stage does not create work');

for(const record of [first,second,third,fourth]){
  for(const state of [record.bridgeStart,record.bridgeFinish,record.start,record.finish]){
    assert.ok(Object.isFrozen(state)&&Object.isFrozen(state.visible));
    for(const map of [state.pose,state.rotation,state.rotationPivot]){
      assert.ok(Object.isFrozen(map));
      for(const vector of Object.values(map)) assert.ok(Object.isFrozen(vector));
    }
  }
}
const fixedStart=must(first.start.pose['occ|fixed'],'the fixed start pose');
assert.throws(()=>{fixedStart[0]=42;},TypeError);
assert.throws(()=>{first.start.pose['new']=[0,0,0];},TypeError);
assert.throws(()=>{first.start.visible.push('new');},TypeError);
assert.throws(()=>{(first as {start:unknown}).start=empty();},TypeError,'a caller cannot replace a compiled boundary');
const frozenBefore=JSON.stringify([first,second,third,fourth]);
const neighborBefore=structuredClone(at(sequence.steps,1).start);
const boundary=timelineBoundary(sequence,0,'start'), sample=sampleTimelineState(sequence,1,250);
assert.deepEqual(sample.pose['occ|b'],[0,0,5]);
assert.ok(Math.abs(at(must(sample.rotation['occ|b'],'the sampled b rotation'),2)-Math.sin(Math.PI/8))<1e-9);
for(const mutable of [boundary,sample,must(at(sequence.steps,0).start,'the start of a'),must(at(sequence.steps,0).finish,'the finish of a')]){
  must(must(mutable.pose,'the pose')['occ|fixed'],'the fixed pose')[0]=99;
  must(mutable.visible,'the visible list').push('caller-owned');
  must(mutable.rotation,'the rotation map')['caller-owned']=[0,0,0,1];
}
must(sample.rotationPivot['occ|b'],'the sampled b pivot')[0]=99;
must(sample.rotation['occ|b'],'the sampled b rotation')[0]=99;
assert.equal(JSON.stringify([first,second,third,fourth]),frozenBefore,'editing public copies does not corrupt compiled boundaries');
assert.deepEqual(at(sequence.steps,1).start,neighborBefore,'hydrated neighboring steps remain independent');
assert.deepEqual(sequence.stageTimelines,authored.stageTimelines);

// The record is immutable, but its stage and segment remain the author's data.
at(second.segment.tracks,0).to=[0,0,7];
invalidateStageTimeline(sequence);
assert.deepEqual(must(timelineRecord(sequence,1),'the recompiled record of b').finish.pose['occ|b'],[0,0,7]);
assert.deepEqual(second.finish.pose['occ|b'],[0,0,0],'a compiled old snapshot survives later edits and recompilation');
});

// A unit prepared in place earlier in its stage, then installed by a translation that starts with its step: the step
// starts from the translation's source, the preparation's finish is untouched.
const prepared=(delayed=false): TimelineSequence=>{
  const keys=['occ|beam','occ|cargo'],state=(y: number)=>({visible:keys,pose:Object.fromEntries(keys.map(k=>[k,[0,y,0]])),rotation:{},rotationPivot:{}});
  const seq={timelineVersion:1,groups:[],roleGroup:{},stageOrder:['chapter'],steps:[{key:'prep',id:'prep',stageId:'chapter'},{key:'install',id:'install',stageId:'chapter'}],
    stageTimelines:{chapter:{version:1,id:'chapter',label:'Chapter',initial:state(-20),segments:[segment('prep',keys.map(k=>translation(k,[0,-20,0],[0,0,0])),keys),
      segment('install',keys.map(k=>({...translation(k,[0,-160,0],[0,0,0],delayed?100:0),durationMs:delayed?400:500})))]}}} as unknown as TimelineSequence;
  return seq;
};
test('a translation starting with its step starts from its own source, over a pose the stage left the target in',()=>{
  for(const mode of ['reader','authoring'] as const){
    const seq=prepared();hydrateTimelineRuntime(seq,{mode});
    const before=must(timelineRecord(seq,0),'prep').finish,start=must(timelineRecord(seq,1),'install').start;
    assert.deepEqual(start.pose['occ|beam'],[0,-160,0],mode);
    assert.deepEqual(before.pose['occ|beam'],[0,0,0],'the preparation still finishes seated');
    assert.ok(Object.isFrozen(before.pose));assert.notEqual(start.pose,before.pose);
    assert.deepEqual(sampleTimelineState(seq,1,0).pose['occ|beam'],start.pose['occ|beam'],'the boundary agrees with the sampler');
    assert.deepEqual(at(seq.stageTimelines?.['chapter']?.initial?.pose?.['occ|beam'] ?? [],1),-20,'the stage initial state is unchanged');
  }
  // A translation starting later leaves the inherited pose until it starts.
  const later=prepared(true);hydrateTimelineRuntime(later,{mode:'reader'});
  assert.deepEqual(must(timelineRecord(later,1),'install').start.pose['occ|beam'],[0,0,0]);
  assert.deepEqual(sampleTimelineState(later,1,99).pose['occ|beam'],[0,0,0]);
  assert.deepEqual(sampleTimelineState(later,1,100).pose['occ|beam'],[0,-160,0]);
  // A target with no pose yet still takes its first source, and a later clip never replaces the time-zero one.
  for(const future of [true,false]){
    const seq=prepared(),chapter=must(seq.stageTimelines?.['chapter'],'chapter');
    at(chapter.segments,0).tracks=[];delete chapter.initial?.pose?.['occ|beam'];
    at(chapter.segments,1).tracks=future?[{...translation('occ|beam',[0,-80,0],[0,0,0],100),durationMs:400}]:[{...translation('occ|beam',[0,-80,0],[0,0,0],250),durationMs:250},{...translation('occ|beam',[0,-160,0],[0,-80,0],0),durationMs:250}];
    hydrateTimelineRuntime(seq,{mode:'reader'});
    assert.deepEqual(must(timelineRecord(seq,1),'install').start.pose['occ|beam'],[0,future?-80:-160,0]);
  }
});
