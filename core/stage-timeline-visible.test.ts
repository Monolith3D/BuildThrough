// THE VISIBLE LISTS ALONE (core/stage-timeline.ts timelineVisible, foldStageVisibility). A reader timeline answers a step's
// visible list from a visibility-only fold of its stage, so the stage picker's part counts and the progress fingerprint
// never fold the guide's poses. The answer is the full fold's list, key for key and in order.
// Run from the repo root:  node core/stage-timeline-visible.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { must } from './checked.js';
import { hydrateTimelineRuntime, setTimelinePivotResolver, timelineAdmissionTargets, timelineVisible } from './stage-timeline.js';

type TimelineSequence=import('./stage-timeline.js').TimelineSequence;
type TimelineSegment=import('./stage-timeline.js').TimelineSegment;
type TimelineTrack=import('./stage-timeline.js').TimelineTrack;
const empty=(): import('./stage-timeline.js').TimelineState=>({visible:[],pose:{},rotation:{},rotationPivot:{}});
const segment=(stepKey: string,reveal: string[]=[],hide: string[]=[],bridgeReveal: string[]=[],bridgeHide: string[]=[]): TimelineSegment=>({kind:'step',stepKey,durationMs:1000,
  bridgeBefore:{kind:'bridge',durationMs:500,tracks:[],visibility:{reveal:bridgeReveal,hide:bridgeHide}},
  tracks:[],visibility:{reveal,hide},behaviors:{},focusEffective:[]});
// a rotation whose pivot the scene resolves: the full fold asks the resolver, a visibility-only fold never does
const turn=(target: string): TimelineTrack=>({id:'turn-'+target,target,channel:'rotation',from:[0,0,0,1],to:[0,0,Math.SQRT1_2,Math.SQRT1_2],pivot:[1,2,3],pivotFrame:{} as never,startMs:0,durationMs:500});

function guide(): TimelineSequence{
  const a=segment('a',['occ|a','grp'],[],['occ|bridge']);
  a.tracks=[turn('occ|a')];
  const b=segment('b',[],['occ|bridge'],[],['occ|fixed']);
  const c=segment('c',['occ|variant#blue'],['occ|variant#red']);
  return {timelineVersion:1,groups:[{id:'grp',members:['occ|g1','occ|g2']}] as never,roleGroup:{},stageOrder:['one','two'],
    steps:[{key:'a',stageId:'one'},{key:'b',stageId:'one'},{key:'c',stageId:'one'},{key:'d',stageId:'two'},{key:'e',stageId:'two'}],
    stageTimelines:{
      one:{version:1,id:'one',label:'One',initial:{...empty(),visible:['occ|fixed','occ|variant#red']},segments:[a,b,c]},
      two:{version:1,id:'two',label:'Two',initial:{...empty(),visible:['occ|a']},segments:[segment('d',['occ|late']),segment('e',[],['occ|a'])]},
    }};
}

test('a reader step\'s visible lists equal the full fold, without folding a pose', ()=>{
  let resolved=0;
  setTimelinePivotResolver(()=>{ resolved++; return null; });
  try{
    const fast=hydrateTimelineRuntime(guide(),{mode:'reader'});
    const lists=fast.steps.map(step=>[[...timelineVisible(fast,step,'start')],[...timelineVisible(fast,step,'finish')]]);
    assert.equal(resolved,0,'the visible lists alone never fold a rotation');
    const full=hydrateTimelineRuntime(guide(),{mode:'reader'});
    assert.deepEqual(lists,full.steps.map(step=>[[...must(must(step.start,'start').visible,'the start list')],[...must(must(step.finish,'finish').visible,'the finish list')]]));
    assert.ok(resolved>0,'the full fold does');
    assert.deepEqual(lists[0],[['occ|fixed','occ|variant#red','occ|bridge'],['occ|fixed','occ|variant#red','occ|bridge','occ|a','occ|g1','occ|g2']],'a bridge reveals before its step, and a group reveals its members');
    assert.deepEqual(lists[1]?.[0],['occ|variant#red','occ|bridge','occ|a','occ|g1','occ|g2'],'a bridge hide lands at the step start');
    assert.deepEqual(lists[3]?.[0],['occ|a'],'each stage starts from its own initial list');
  }finally{ setTimelinePivotResolver(null); }
});

test('the first-appearance census reads the visibility fold, and an authoring step answers from its own boundary', ()=>{
  const reader=hydrateTimelineRuntime(guide(),{mode:'reader'}), authoring=hydrateTimelineRuntime(guide(),{mode:'authoring'});
  for(let i=0;i<reader.steps.length;i++){
    assert.deepEqual([...timelineAdmissionTargets(reader,i)],[...timelineAdmissionTargets(authoring,i)]);
    assert.deepEqual([...timelineVisible(authoring,authoring.steps[i],'finish')],[...timelineVisible(reader,reader.steps[i],'finish')]);
  }
  const edited=must(authoring.steps[0],'step a');
  must(edited.finish,'its finish').visible=['caller-owned'];
  assert.deepEqual(timelineVisible(authoring,edited,'finish'),['caller-owned'],'an editable boundary is read as it stands');
  assert.deepEqual(timelineVisible(null,null,'start'),[]);
});
