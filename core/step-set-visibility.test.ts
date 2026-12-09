// Bridge and step form one unit: reveal/hide lists may reference the step's
// own groups as 'set|<id>' entries. These lock the expansion, the same-step
// scoping rule and the collectors for step groups.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeVisibilityExpander, segmentSetMembers, timelineStepMovingTargets, timelineMovingTargets, timelineTrackBehavior, validateStageTimelineSequence } from './stage-timeline.js';
import type { TimelineSegment, TimelineSequence } from './stage-timeline.js';
import { at, must } from './checked.js';

const seg=(stepKey:string,extra:Partial<TimelineSegment>={}): TimelineSegment=>({
  kind:'step',stepKey,durationMs:500,
  bridgeBefore:{kind:'bridge',durationMs:500,visibility:{reveal:[],hide:[]},tracks:[]},
  visibility:{reveal:[],hide:[]},tracks:[],behaviors:{},focusEffective:[],...extra
});
const doc=(): TimelineSequence=>({
  timelineVersion:1,
  stageOrder:['st'],
  steps:[{key:'s1',stageId:'st'},{key:'s2',stageId:'st'}],
  groups:[],roleGroup:{},
  stageTimelines:{st:{version:1,id:'st',label:'Stage',initial:{visible:[],pose:{},rotation:{},rotationPivot:{}},segments:[
    seg('s1',{
      sets:[{id:'gA',name:'Bearing pair',members:['occ|a','occ|b']}],
      tracks:[{id:'t1',target:'occ|c',channel:'translation',startMs:0,durationMs:500,from:[0,0,1],to:[0,0,0],set:'gB',setName:'Mover'}],
      bridgeBefore:{kind:'bridge',durationMs:500,visibility:{reveal:['set|gA','set|gB','occ|d'],hide:[]},tracks:[]}
    }),
    seg('s2')
  ]}}
});
// segment i of the one stage 'st' every doc() builds
const segOf=(d:TimelineSequence,i:number): TimelineSegment=>at(must(must(d.stageTimelines,'stageTimelines').st,'stage st').segments,i);

// declarative and track-carried groups both expand
test('step groups: expansion, collectors and same-step scoping', () => {
  const d1=doc();
  const expand=makeVisibilityExpander(d1);
  assert.deepEqual(expand('set|gA').sort(),['occ|a','occ|b'],'declarative group reference expands to its members');
  assert.deepEqual(expand('set|gB'),['occ|c'],'track-carried group reference expands to its mover');
  assert.deepEqual(expand('set|missing'),[],'unknown group reference expands to nothing');
  assert.deepEqual(expand('occ|d'),['occ|d'],'occurrence keys pass through');

  const members=segmentSetMembers(segOf(d1,0));
  assert.deepEqual([...members.keys()].sort(),['gA','gB'],'segment groups combine declarative sets and track sets');

  // collectors resolve references to member occurrences, never raw set keys
  const step0=timelineStepMovingTargets(d1,0);
  const moving=timelineMovingTargets(d1,0);
  assert.ok(!moving.some(key=>key.startsWith('set|')),'collectors never emit raw set keys');
  assert.ok(['occ|a','occ|b','occ|c','occ|d'].every(key=>moving.includes(key)),'collectors include expanded group members');
  assert.ok(Array.isArray(step0),'step collector stays list-shaped');

  // a set reference must name a group declared on its own step
  const cross=doc();
  must(segOf(cross,1).bridgeBefore,'s2 bridge').visibility.reveal=['set|gA'];
  const crossErrors=validateStageTimelineSequence(cross);
  assert.ok(crossErrors.some(error=>/not declared on this step/.test(error)),'cross-step group references are rejected: '+JSON.stringify(crossErrors).slice(0,300));
  const localErrors=validateStageTimelineSequence(d1);
  assert.ok(!localErrors.some(error=>/not declared on this step/.test(error)),'same-step group references validate: '+JSON.stringify(localErrors).slice(0,300));

});

// one linked transform means one behavior: conflicting values are rejected
test('one linked transform means one behavior', () => {
  const xfDoc=doc();
  const s1=segOf(xfDoc,0);
  s1.tracks=[
    {id:'x1',target:'occ|a',channel:'translation',startMs:0,durationMs:500,from:[0,0,1],to:[0,0,0],set:'gA',setName:'Bearing pair',xf:'xf1',behaviors:{staggerMs:500}},
    {id:'x2',target:'occ|b',channel:'translation',startMs:0,durationMs:500,from:[0,0,1],to:[0,0,0],set:'gB',setName:'Mover',xf:'xf1',behaviors:{staggerMs:250}},
  ];
  must(s1.bridgeBefore,'s1 bridge').visibility.reveal=[];
  const xfErrors=validateStageTimelineSequence(xfDoc);
  assert.ok(xfErrors.some(error=>/one transform means one behavior/.test(error)),'conflicting behaviors inside a linked transform are rejected: '+JSON.stringify(xfErrors).slice(0,300));
  must(at(s1.tracks,1).behaviors,'x2 behaviors').staggerMs=500;
  const xfOk=validateStageTimelineSequence(xfDoc);
  assert.ok(!xfOk.some(error=>/one transform means one behavior/.test(error)),'agreeing linked behaviors validate: '+JSON.stringify(xfOk).slice(0,300));
});

// A magazine transform is one queue: its tracks may still disagree on screwIn,
// so a clamp and its screw can share it. Outside a magazine the refusal stands.
test('a magazine linked transform mixes screwIn per track', () => {
  const shared={magazine:true,staggerMs:500,spreadMm:10,manualOrder:true,participantOrder:['occ|a','occ|b']};
  const mixed=(clampSpin:boolean,screwSpin:boolean,behaviors:(spin:boolean)=>Record<string,unknown>)=>{
    const d=doc(), s=segOf(d,0);
    s.tracks=[
      {id:'clamp',target:'occ|a',channel:'translation',startMs:0,durationMs:500,from:[0,0,1],to:[0,0,0],set:'gA',setName:'Clamp',xf:'pair',behaviors:behaviors(clampSpin)},
      {id:'screw',target:'occ|b',channel:'translation',startMs:0,durationMs:500,from:[0,0,1],to:[0,0,0],set:'gB',setName:'Screw',xf:'pair',behaviors:behaviors(screwSpin)},
    ];
    must(s.bridgeBefore,'s1 bridge').visibility.reveal=[];
    return {d,errors:validateStageTimelineSequence(d)};
  };
  const magazine=mixed(false,true,spin=>({...shared,screwIn:spin}));
  assert.ok(!magazine.errors.some(error=>/one transform means one behavior/.test(error)),'a mixed magazine validates: '+JSON.stringify(magazine.errors).slice(0,300));
  assert.equal(timelineTrackBehavior(magazine.d,0,['occ|a']).screwIn,false,'the clamp target keeps its own screwIn');
  assert.equal(timelineTrackBehavior(magazine.d,0,['occ|b']).screwIn,true,'the screw target keeps its own screwIn');
  assert.equal(timelineTrackBehavior(magazine.d,0,['occ|b']).staggerMs,500,'the shared queue timing reaches each target');
  const plain=mixed(false,true,spin=>({staggerMs:500,screwIn:spin}));
  assert.ok(plain.errors.some(error=>/linked transform pair has conflicting screwIn values across its tracks; one transform means one behavior/.test(error)),'a non-magazine transform still refuses mixed screwIn');
  const spread=mixed(false,true,spin=>({spreadMm:4,screwIn:spin}));
  assert.ok(!spread.errors.some(error=>/one transform means one behavior/.test(error)),'spreadMm is a magazine too');
});
