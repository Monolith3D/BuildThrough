// Step admission: a step plays
// in a configuration when a part it moves, or a part it introduces, exists
// there. Which parts exist is the decision matrix's call through the
// occurrences; the printer-context hide/reveal around bench work never admits a
// step by itself, so a stack block whose parts the configuration does not
// select stays silent instead of blinking the context.
//
// A part is introduced once, by the first step in the whole guide that shows it:
// a later stage pulling the machine back into view is showing
// context the reader already has, not doing work. And a static occurrence a
// live smart object stands in for is off the scene, so it can never be the part
// a step introduces, however the authored reveal lists name it.
//
// Being a stage's cover is a presentation role - which frame represents the
// stage in the tile grid - and never a reason to admit a step. A
// cover with no applicable movement, highlight or introduction is locked out
// like any other step; the tile then takes its image from the stage's first
// admitted step, and a stage with no admitted step has no tile at all.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { at, must } from './checked.js';
import type { TimelineSegment, TimelineStep } from './stage-timeline.js';
import type { StepAdmissionInput } from './step-admission.js';
import type { BuildConfig } from './build-lanes.js';

// Deliberately partial: the flag readers touch only `search` and `pathname`.
globalThis.location=(({search:'',pathname:'/builder.html'} as unknown) as Location);

const { canonicalSequence, hydrateTimelineRuntime, timelineAdmissionTargets, timelineMovingTargets, timelineStepMovingTargets }=await import('./stage-timeline.js');
const { stepAffectsVariant, stepAdmissionAffectsVariant }=await import('./sequence.js');
const { stepAdmissionInput }=await import('./step-admission.js');
const {SEQUENCE_STATE,setSequence,nextSeqRev}=await import('./state-sequence.js');
// The loaded sequence, read where the test expects it present (the owner types it nullable).
const loadedSeq=()=>must(SEQUENCE_STATE.SEQ,'the loaded sequence');
const { MODEL_STATE, setModel }=await import('./state-model.js');

const check=(ok: unknown,label: string)=>assert.ok(ok,label);

const bridge=(reveal: string[],hide: string[]): NonNullable<TimelineSegment['bridgeBefore']>=>({kind:'bridge',durationMs:500,visibility:{reveal,hide},tracks:[]});
const seg=(stepKey: string,extra: Partial<TimelineSegment>): TimelineSegment=>({kind:'step',stepKey,durationMs:500,visibility:{reveal:[],hide:[]},tracks:[],behaviors:{},focusEffective:[],...extra});

// Printer context c1/c2 is visible from the stage start. The idler bearing b1
// exists only in variant 1; the duplicate d1 exists everywhere.
const doc: import('./stage-timeline.js').TimelineSequence={
  timelineVersion:1,
  stageOrder:['st','st2'],
  steps:[{key:'s1',stageId:'st'},{key:'s2',stageId:'st'},{key:'s3',stageId:'st'},{key:'s4',stageId:'st2'},{key:'s5',stageId:'st2'}],
  groups:[
    {id:'grp_ctx',name:'Printer context',members:['occ|c1','occ|c2']},
    {id:'grp_bear',name:'Idler bearings',members:['occ|b1']},
    {id:'grp_dup',name:'Second assembly',members:['occ|d1']},
    {id:'grp_belt',name:'Modeled belt',members:['occ|r1']}
  ],
  roleGroup:{},
  stageTimelines:{st:{version:1,id:'st',label:'Stage',initial:{visible:['occ|c1','occ|c2'],pose:{},rotation:{},rotationPivot:{}},segments:[
    // bench prep: hide the printer context, stage the bearings
    seg('s1',{
      sets:[{id:'tset_s1_bearings',name:'Idler bearings',members:['grp_bear']},{id:'tset_s1_ctx',name:'Printer context',members:['grp_ctx']}],
      tracks:[{id:'t1',target:'occ|b1',channel:'translation',startMs:0,durationMs:500,from:[0,0,10],to:[0,0,0],set:'tset_s1_bearings',setName:'Idler bearings'}],
      bridgeBefore:bridge(['set|tset_s1_bearings'],['set|tset_s1_ctx'])
    }),
    // install: the printer context comes back, the bearings seat
    seg('s2',{
      sets:[{id:'tset_s2_ctx',name:'Printer context',members:['grp_ctx']}],
      tracks:[{id:'t2',target:'occ|b1',channel:'translation',startMs:0,durationMs:500,from:[0,0,5],to:[0,0,0],set:'tset_s2_ctx',setName:'Printer context'}],
      bridgeBefore:bridge(['set|tset_s2_ctx'],[])
    }),
    // a reveal-only step that introduces its own parts (the "build the second ..." duplicates)
    seg('s3',{
      sets:[{id:'tset_s3_dup',name:'Second assembly',members:['grp_dup']}],
      bridgeBefore:bridge(['set|tset_s3_dup'],[])
    })
  ]},
  // A second stage on the same machine: it opens with the printer context
  // back, shows the duplicate d1 again (introduced in stage one), and reveals
  // the modeled belt r1 that a live smart belt replaces.
  st2:{version:1,id:'st2',label:'Later stage',initial:{visible:['occ|c1','occ|c2'],pose:{},rotation:{},rotationPivot:{}},segments:[
    seg('s4',{
      sets:[{id:'tset_s4_dup',name:'Second assembly',members:['grp_dup']}],
      bridgeBefore:bridge(['set|tset_s4_dup'],[])
    }),
    seg('s5',{
      sets:[{id:'tset_s5_belt',name:'Modeled belt',members:['grp_belt']}],
      bridgeBefore:bridge(['set|tset_s5_belt'],[])
    })
  ]}}
};
let s1: TimelineStep, s2: TimelineStep, s3: TimelineStep, s4: TimelineStep, s5: TimelineStep;

test('a step plays where a part it moves or introduces exists', () => {
  setSequence('SEQ', hydrateTimelineRuntime(canonicalSequence(doc))); setSequence('seqRev', 1); setModel('BUILD', null); setModel('VIEW_BUILD', null);
  setModel('registry', new Map([
    ['occ|c1',{meshes:[],members:new Set([0,1])}],['occ|c2',{meshes:[],members:new Set([0,1])}],
    ['occ|b1',{meshes:[],members:new Set([1])}],['occ|d1',{meshes:[],members:new Set([0,1])}],
    // r1 exists in every variant, but a live smart belt has taken its place: the
    // mark is what core/smart-objects.ts writes when it detaches the meshes.
    ['occ|r1',{meshes:[],members:new Set([0,1]),replacedBySmartObject:true}]
  ]));
  const steps=must(SEQUENCE_STATE.SEQ,'the hydrated sequence').steps;
  s1=at(steps,0); s2=at(steps,1); s3=at(steps,2); s4=at(steps,3); s5=at(steps,4);

  check(timelineMovingTargets(loadedSeq(),s1).includes('occ|c1'),'the moving-target collector still reports the context toggle (used for playback, not admission)');
  check(!timelineAdmissionTargets(loadedSeq(),s1).includes('occ|c1')&&timelineAdmissionTargets(loadedSeq(),s1).includes('occ|b1'),'admission targets are the parts the step moves or introduces, never the re-shown context');
  check(stepAffectsVariant(s1,0)===false,'a bench-prep step whose parts the configuration lacks does not play on the strength of hiding the context');
  check(stepAffectsVariant(s1,1)===true,'the same step plays where its parts exist');
  check(stepAffectsVariant(s2,0)===false,'an install step whose parts the configuration lacks does not play on the strength of re-showing the context');
  check(stepAffectsVariant(s2,1)===true,'the install step plays where its parts exist');
  check(stepAffectsVariant(s3,0)===true,'a reveal-only step that introduces its own parts still plays');
  check(stepAffectsVariant(s4,0)===false,'a later stage that shows a part the guide already introduced is showing context, not doing work');
  // Negative control: the same step admits as soon as the smart object is gone,
  // so the exclusion is the mark and not the shape of the step.
  must(MODEL_STATE.registry.get('occ|r1'),'the occ|r1 registry entry').replacedBySmartObject=false;
  const s5WithoutTheReplacement=stepAffectsVariant(s5,0);
  must(MODEL_STATE.registry.get('occ|r1'),'the occ|r1 registry entry').replacedBySmartObject=true;
  check(stepAffectsVariant(s5,0)===false&&s5WithoutTheReplacement===true,'a static a live smart object replaces never introduces a step, and the same step plays once the replacement is gone');
});

test('the stage cover carries no admission of its own', () => {
  // ── the stage cover carries no admission of its own ──────────────────────────
  // s4 re-shows the machine the guide already introduced and does no work in any
  // configuration, so making it its stage's cover must not bring it back.
  s4.isStageThumbnail=true;
  check(stepAffectsVariant(s4,0)===false,'a stage cover with no applicable movement, highlight or introduction is locked out like any other step');
  check(stepAffectsVariant(s4,1)===false,'the same cover stays locked out in every configuration where it does nothing');
  s4.isStageThumbnail=false;
  // Negative control on the same flag: covers that do work still play, so the
  // lockout is the missing work and never the flag.
  s3.isStageThumbnail=true;
  check(stepAffectsVariant(s3,0)===true,'a stage cover that introduces its own parts still plays');
  s3.isStageThumbnail=false;
  s1.isStageThumbnail=true;
  check(stepAffectsVariant(s1,1)===true,'a stage cover that moves a part the configuration has still plays');
  check(stepAffectsVariant(s1,0)===false,'and the same cover is locked out where that part does not exist');
  s1.isStageThumbnail=false;
});

test('a projection carries admission inputs, not configuration verdicts', () => {
  // A projection carries admission inputs, not a second set of configuration
  // verdicts. The real registry still decides whether a target is present.
  const inputs=must(SEQUENCE_STATE.SEQ,'the hydrated sequence').steps.map(step=>JSON.parse(JSON.stringify(stepAdmissionInput(must(SEQUENCE_STATE.SEQ,'the hydrated sequence'),step))) as StepAdmissionInput);
  check(stepAdmissionInput(must(SEQUENCE_STATE.SEQ,'the hydrated sequence'),{...s1}).motionTargets.length===0,'a detached step copy retains the motion collector identity boundary');
  for(const [index,step] of must(SEQUENCE_STATE.SEQ,'the hydrated sequence').steps.entries()){
    for(const vi of [0,1]) check(stepAdmissionAffectsVariant(at(inputs,index),vi)===stepAffectsVariant(step,vi),'serialized admission preserves step '+index+' in cell '+vi);
  }
  const originalSequence=must(SEQUENCE_STATE.SEQ,'the hydrated sequence');
  setSequence('SEQ', new Proxy(originalSequence,{get(target,key){
    if(key==='groups'||key==='roleGroup') return target[key];
    throw new Error('serialized admission read guide field '+String(key));
  }}));
  nextSeqRev();
  check(stepAdmissionAffectsVariant(at(inputs,0),0)===false&&stepAdmissionAffectsVariant(at(inputs,0),1)===true,'serialized admission evaluates without a timeline or step list');
  check(stepAdmissionAffectsVariant(at(inputs,4),0)===false,'serialized introductions still exclude replaced statics');
  must(MODEL_STATE.registry.get('occ|r1'),'the occ|r1 registry entry').replacedBySmartObject=false;
  check(stepAdmissionAffectsVariant(at(inputs,4),0)===true,'replacement changes remain live after compilation');
  must(MODEL_STATE.registry.get('occ|r1'),'the occ|r1 registry entry').replacedBySmartObject=true;

  const blank=()=>({motionTargets:[],workTargets:[],introductionTargets:[],firstVisible:[],faceHighlights:[],scopedOperations:[]});
  const scoped={...blank(),scopedOperations:[{targets:['grp_bear'],when:{configs:[{drive:'A'}]}}]};
  const admissionBuild=(config: BuildConfig,exclude: string[]=[]): import('./build-resolve.js').BuildSpec=>{
    const variants=new Set(config.drive==='A'?[1]:config.drive==='2'?[0]:[0,1]);
    return {config,variants,vars:variants,vkeys:[],rows:[],exclude:new Set(exclude)};
  };
  setModel('BUILD', admissionBuild({drive:'2'}));
  check(!stepAdmissionAffectsVariant(scoped,1),'a compact scoped operation still rejects another build');
  const held={...scoped,workTargets:['occ|c1'],introductionTargets:['occ|c1'],firstVisible:['occ|c1']};
  check(!stepAdmissionAffectsVariant(held,0),'a constant carrier pose cannot admit inactive scoped work');
  check(!stepAdmissionAffectsVariant({...held,workTargets:[]},0),'common first-visible context cannot admit inactive scoped work');
  check(stepAdmissionAffectsVariant({...held,motionTargets:['occ|c1']},0),'actual selected motion still admits alongside an inactive scoped operation');
  setModel('BUILD', admissionBuild({drive:'A'}));
  check(stepAdmissionAffectsVariant(scoped,1),'a compact scoped operation still expands its selected group');
  setModel('BUILD', admissionBuild({drive:'A'},['occ|b1']));
  check(!stepAdmissionAffectsVariant(scoped,1),'a selected operation cannot admit a matrix-excluded occurrence');
  check(!stepAdmissionAffectsVariant({...scoped,workTargets:['occ|c1'],firstVisible:['occ|c1']},1),'a held common carrier cannot substitute for an excluded operation target');
  setModel('BUILD', null);
  // A push driving the bearing home as it puts a common object in a state (c1 stands for a belt it tensions): the bearing
  // admits it, so it plays only where the bearing is. A step that only sets a state is admitted by what it sets.
  const tensions={...blank(),motionTargets:['occ|b1','occ|c1'],workTargets:['occ|b1','occ|c1']};
  check(stepAdmissionAffectsVariant(tensions,0),'a common moved part admits the step everywhere');
  check(!stepAdmissionAffectsVariant({...tensions,stateTargets:['occ|c1']},0),'a state set beside moved parts admits nothing where those parts are absent');
  check(stepAdmissionAffectsVariant({...tensions,stateTargets:['occ|c1']},1),'and the step plays where they are');
  check(stepAdmissionAffectsVariant({...blank(),motionTargets:['occ|c1'],workTargets:['occ|c1'],stateTargets:['occ|c1']},0),'a step that only sets a state is admitted by what it sets');
  const highlights={...blank(),faceHighlights:[{target:'occ|b1',geometry:'bearing',faces:[0]}]};
  must(MODEL_STATE.registry.get('occ|b1'),'the occ|b1 registry entry').geomId='other';
  check(!stepAdmissionAffectsVariant(highlights,1),'compact highlights retain geometry identity checks');
  must(MODEL_STATE.registry.get('occ|b1'),'the occ|b1 registry entry').geomId='bearing';
  check(stepAdmissionAffectsVariant(highlights,1)&&!stepAdmissionAffectsVariant(highlights,0),'compact highlights retain imported-cell membership');
  check(stepAdmissionAffectsVariant({...blank(),firstVisible:['occ|c1']},0),'the first-step visible-state fallback remains');
  setModel('BUILD', admissionBuild({},['occ|c1']));
  check(!stepAdmissionAffectsVariant({...blank(),firstVisible:['occ|c1']},0),'the first-step fallback respects build exclusion');
  setModel('BUILD', null);
  // Read order matters: explicit work must never request document boundaries.
  const lazy={...blank(),motionTargets:['occ|b1'],workTargets:['occ|b1'],
    get introductionTargets(): string[]{throw new Error('unnecessary introductions');},
    get firstVisible(): string[]{throw new Error('unnecessary first boundary');}};
  check(stepAdmissionAffectsVariant(lazy,1),'moving participants avoid both lazy boundary lists');
  // A stand-in that inherits the lazy getters and overrides one of them.
  const noFirst=Object.create(lazy,{firstVisible:{value:[]}}) as StepAdmissionInput;
  check(!stepAdmissionAffectsVariant(noFirst,0),'missing explicit work does not fall back to introductions');
  setSequence('SEQ', originalSequence);nextSeqRev();
});


test('stationary scoped preparation filters full hydrated playback', () => {
  const previous=SEQUENCE_STATE.SEQ;
  const registry=MODEL_STATE.registry, previousBuild=MODEL_STATE.BUILD, viewBuild=MODEL_STATE.VIEW_BUILD;
  const source=structuredClone(doc);
  at(must(must(source.stageTimelines,'timelines').st,'the source stage').segments,0).tracks=[{id:'hold',target:'occ|c1',channel:'rotation',startMs:0,durationMs:500,from:[0,0,Math.SQRT1_2,Math.SQRT1_2],to:[0,0,Math.SQRT1_2,Math.SQRT1_2]}];
  at(source.steps,0).scopedOperations=[{targets:['grp_bear'],when:{configs:[{drive:'A'}]}}];
  const variants=new Set([0,1]);
  const build=(drive: string): import('./build-resolve.js').BuildSpec=>({config:{drive},variants,vars:variants,vkeys:[],rows:[],exclude:new Set()});
  try {
    setModel('registry',new Map([
      ['occ|c1',{meshes:[],members:new Set([0,1])}],['occ|c2',{meshes:[],members:new Set([0,1])}],
      ['occ|b1',{meshes:[],members:new Set([1])}]
    ]));
    setModel('VIEW_BUILD',null);
    setSequence('SEQ',hydrateTimelineRuntime(canonicalSequence(source))); nextSeqRev();
    const first=at(loadedSeq().steps,0);
    setModel('BUILD',build('2'));
    check(!stepAffectsVariant(first,0),'a held carrier and its initial context cannot admit the inactive full step');
    setModel('BUILD',build('A'));
    check(stepAffectsVariant(first,1),'the same held full step admits its active selected work');
  } finally {
    setSequence('SEQ',previous); nextSeqRev();
    setModel('registry',registry); setModel('BUILD',previousBuild); setModel('VIEW_BUILD',viewBuild);
  }
});


test('an unscoped named constant track retains its shipped base participation',()=>{
  const previous=SEQUENCE_STATE.SEQ;
  const registry=MODEL_STATE.registry, build=MODEL_STATE.BUILD, viewBuild=MODEL_STATE.VIEW_BUILD;
  const source=structuredClone(doc);
  const segment=at(must(must(source.stageTimelines,'timelines').st,'stage').segments,0);
  segment.sets=[{id:'base',name:'Bottom plate',members:['occ|c1']}];
  segment.tracks=[{id:'held_base',target:'occ|c1',channel:'rotation',startMs:0,durationMs:500,from:[0,0,0,1],to:[0,0,0,1],set:'base',setName:'Bottom plate'}];
  try {
    setModel('registry',new Map([['occ|c1',{meshes:[],members:new Set([0])}]]));
    setModel('BUILD',null); setModel('VIEW_BUILD',null);
    setSequence('SEQ',hydrateTimelineRuntime(canonicalSequence(source))); nextSeqRev();
    const first=at(loadedSeq().steps,0);
    check(timelineStepMovingTargets(loadedSeq(),first).includes('occ|c1'),'the named unscoped hold remains a reported participant for highlight and callout consumers');
    check(stepAffectsVariant(first,0),'the same base still admits the unscoped shipped step');
  } finally {
    setSequence('SEQ',previous); nextSeqRev();
    setModel('registry',registry); setModel('BUILD',build); setModel('VIEW_BUILD',viewBuild);
  }
});

test('explicit inspection distinguishes a held pose from actual motion without face operations',()=>{
  const source=structuredClone(doc);
  at(source.steps,0).inspection=true;
  const segment=at(must(must(source.stageTimelines,'timelines').st,'stage').segments,0);
  segment.tracks=[
    {id:'hold',target:'occ|c1',channel:'rotation',startMs:0,durationMs:500,from:[0,0,0,1],to:[0,0,0,1]},
    {id:'move',target:'occ|b1',channel:'translation',startMs:0,durationMs:500,from:[0,0,10],to:[0,0,0]}
  ];
  const sequence=hydrateTimelineRuntime(canonicalSequence(source));
  assert.deepEqual(timelineStepMovingTargets(sequence,0),['occ|b1'],'read-only context holds do not count as movers, actual motion still does');
});
