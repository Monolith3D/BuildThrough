import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  canonicalSequence, continuedMagazineEntryTargets, hydrateTimelineRuntime, invalidateStageTimeline, migrateSequenceToStageTimelines,
  sampleTimelineState, timelineBoundary, timelineBridgeDuration,
  synchronizeStageFocus, timelineMovingTargets, timelineRecord, timelineStepMovingTargets, validateStageTimelineSequence
} from './stage-timeline.js';
import { at, must } from './checked.js';

type TimelineSequence=import('./stage-timeline.js').TimelineSequence;
type TimelineSegment=import('./stage-timeline.js').TimelineSegment;
type TimelineState=import('./stage-timeline.js').TimelineState;
type TimelineStep=import('./stage-timeline.js').TimelineStep;

// Checked reads for the fixtures below: a missing stage, bridge or boundary
// fails naming what is missing instead of as a TypeError on undefined.
const stageNamed=(sequence: TimelineSequence,stageId: string)=>must(must(sequence.stageTimelines,'the stage timelines')[stageId],'stage '+stageId);
const firstStageId=(sequence: TimelineSequence)=>at(must(sequence.stageOrder,'the stage order'),0);
const firstStage=(sequence: TimelineSequence)=>stageNamed(sequence,firstStageId(sequence));
const firstPattern=(sequence: TimelineSequence)=>at(must(firstStage(sequence).narrationDuplicates,'the narration duplicates'),0);
const bridgeOf=(segment: TimelineSegment)=>must(segment.bridgeBefore,'the bridge before '+segment.stepKey);
const startOf=(step: TimelineStep|undefined)=>must(must(step,'the step').start,'the start boundary');
const finishOf=(step: TimelineStep|undefined)=>must(must(step,'the step').finish,'the finish boundary');
const animOf=(step: TimelineStep|undefined)=>must(must(step,'the step').anim,'the runtime timing');
const poseOf=(state: Partial<TimelineState>)=>must(state.pose,'the boundary pose');
const visibleOf=(state: Partial<TimelineState>)=>must(state.visible,'the boundary visibility');
const rotationOf=(state: Partial<TimelineState>)=>must(state.rotation,'the boundary rotation');

const legacy: TimelineSequence={
  subassembly:'Fixture', unit:'mm', groups:[], roleGroup:{},
  steps:[
    {id:'a',group:'Front',start:{visible:['pin'],pose:{pin:[0,0,20]}},finish:{visible:['pin','bearing'],pose:{pin:[0,0,0]}},anim:{duration:500,delay:0,stagger:100},order:['pin'],staggerIn:['stack']},
    {id:'b',group:'Front',start:{visible:['pin','bearing'],pose:{pin:[0,0,0],bearing:[0,0,12]}},finish:{visible:['pin','bearing'],pose:{pin:[0,0,0],bearing:[0,0,0]}},anim:{duration:600,delay:400}}
  ]
};
let seq: ReturnType<typeof migrateSequenceToStageTimelines>;
let stored: ReturnType<typeof canonicalSequence>;

test('legacy migration',()=>{
  seq=migrateSequenceToStageTimelines(legacy);
  assert.equal(seq.timelineVersion,1);
  assert.equal(Object.keys(must(seq.stageTimelines,'the stage timelines')).length,1);
  assert.equal(at(seq.steps,0).start,undefined,'legacy boundary state is not persisted');
  assert.equal(at(seq.steps,0).motion,undefined,'baked motion is not persisted');
  assert.deepEqual(timelineBoundary(seq,0,'start').pose.pin,[0,0,20]);
  assert.deepEqual(timelineBoundary(seq,0,'finish').pose.pin,[0,0,0]);
  assert.equal(timelineBridgeDuration(seq,0),0,'a stage begins directly on its first step without a pre-roll gap');
  assert.equal(timelineBridgeDuration(seq,1),500,'legacy inter-step delays are raised to the native 500 ms minimum');
  assert.deepEqual(timelineMovingTargets(seq,0).sort(),['bearing','pin']);
  assert.deepEqual(sampleTimelineState(seq,0,250).pose.pin,[0,0,10]);
  assert.deepEqual(validateStageTimelineSequence(seq),[]);
  const second=must(timelineRecord(seq,1),'the record of step 1');
  assert.deepEqual([second.stageId,second.stageIndex,second.stage.segments.length],[must(seq.stageOrder,'the stage order')[0],1,2],'step numbering is local to its owner stage');
});

test('transform-owned migration',()=>{
  const transformOwnedMigration=migrateSequenceToStageTimelines({
    groups:[{id:'idler-stack',spread:12}],roleGroup:{bearing:'idler-stack'},
    steps:[{id:'idler',group:'Idlers',start:{visible:['bearing'],pose:{'idler-stack':[0,0,30]}},finish:{visible:['bearing'],pose:{}},anim:{duration:600,stagger:140},staggerIn:['idler-stack']}],
  });
  const migratedSegment=at(firstStage(transformOwnedMigration).segments,0), migratedBehavior=must(at(migratedSegment.tracks,0).behaviors,'the migrated track behaviors');
  assert.deepEqual(migratedSegment.behaviors,{},'canonical migration retires step-owned motion behavior');
  assert.equal(migratedBehavior.staggerMs,140,'legacy stagger interval migrates onto the transform');
  assert.equal(migratedBehavior.spreadMm,12,'legacy group spread migrates onto the transform');
});

test('runtime hydration and canonical serialization',()=>{
  hydrateTimelineRuntime(seq);
  assert.deepEqual(poseOf(startOf(seq.steps[1])).bearing,[0,0,12]);
  assert.equal(animOf(seq.steps[1]).duration,600);
  assert.equal(animOf(seq.steps[0]).delay,0,'runtime hydration exposes no delay before a stage first step');
  assert.equal(animOf(seq.steps[1]).delay,500,'runtime hydration exposes the same native bridge timing to legacy playback readers');
  at(seq.steps,0).when={options:{size:'legacy-shadow-gate'}};
  stored=canonicalSequence(seq);
  assert.equal(at(stored.steps,1).start,undefined,'runtime hydration is stripped during serialization');
  assert.equal(at(stored.steps,1).anim,undefined,'runtime timing cache is stripped during serialization');
  assert.equal(at(stored.steps,0).when,undefined,'canonical persistence removes legacy step-level configuration gates');
});

test('bridge repair',()=>{
  const repairedBridgeSequence=structuredClone(stored), repairedBridgeStage=firstStage(repairedBridgeSequence);
  bridgeOf(at(repairedBridgeStage.segments,0)).durationMs=900;
  bridgeOf(at(repairedBridgeStage.segments,1)).durationMs=350;
  const repairedBridges=canonicalSequence(repairedBridgeSequence), repairedStage=firstStage(repairedBridges);
  assert.equal(timelineBridgeDuration(repairedBridges,0),0,'legacy first-bridge metadata never creates a playable pre-roll');
  assert.equal(bridgeOf(at(repairedStage.segments,0)).durationMs,900,'lossless migration preserves legacy first-bridge state metadata');
  assert.equal(bridgeOf(at(repairedStage.segments,1)).durationMs,500,'canonical loading repairs a short persisted inter-step gap');
  bridgeOf(at(repairedStage.segments,1)).durationMs=900;
  assert.equal(bridgeOf(at(stageNamed(canonicalSequence(repairedBridges),firstStageId(repairedBridges)).segments,1)).durationMs,900,'authored inter-step gaps above the minimum remain intact');
});

test('camera inheritance',()=>{
  const cameraInheritance=migrateSequenceToStageTimelines({subassembly:'Camera',unit:'mm',groups:[],roleGroup:{},steps:[
    {id:'cam-a',group:'Camera stage',focus:['frame'],start:{visible:[],pose:{}},finish:{visible:[],pose:{}}},
    {id:'cam-b',group:'Camera stage',start:{visible:[],pose:{}},finish:{visible:[],pose:{}}},
    {id:'cam-c',group:'Camera stage',focus:[],start:{visible:[],pose:{}},finish:{visible:[],pose:{}}}
  ]});
  const cameraSegments=firstStage(cameraInheritance).segments;
  assert.deepEqual(cameraSegments.map(segment=>segment.focusEffective),[['frame'],['frame'],[]],'timeline centering metadata follows stage-local camera inheritance and explicit clears');
  at(cameraSegments,1).focusEffective=[];
  synchronizeStageFocus(cameraInheritance);
  assert.deepEqual(at(cameraSegments,1).focusEffective,['frame'],'canonical synchronization repairs stale inherited centering metadata');
  assert.deepEqual(validateStageTimelineSequence(cameraInheritance),[],'inherited centering metadata remains valid for typed authoring writes');
});

test('stage-owned ordering',()=>{
  const stageOwned=migrateSequenceToStageTimelines({groups:[],roleGroup:{},steps:[
    {id:'a1',group:'Stage A',start:{visible:[],pose:{}},finish:{visible:[],pose:{}}},
    {id:'a2',group:'Stage A',start:{visible:[],pose:{}},finish:{visible:[],pose:{}}},
    {id:'b1',group:'Stage B',start:{visible:[],pose:{}},finish:{visible:[],pose:{}}}
  ]});
  assert.deepEqual(validateStageTimelineSequence(stageOwned),[],'complete stage timelines in stage order are canonical');
  const scrambled=structuredClone(stageOwned), moved=at(scrambled.steps.splice(2,1),0); scrambled.steps.splice(1,0,moved);
  assert.ok(validateStageTimelineSequence(scrambled).some(error=>error.includes('must exactly follow stageOrder')),'interleaved global steps are rejected as an invalid shadow ordering');
});

test('narration duplicates',()=>{
  // Two copies of the pin, made at the first step: the stored pattern, and its reveal on that step's bridge.
  const narration=structuredClone(stored), narrationStage=firstStage(narration), narrationTarget='tmpdup|duplicate_1';
  narrationStage.narrationDuplicates=[{id:'duplicate_1',sourceTarget:'pin',createdAtStepKey:at(narrationStage.segments,0).stepKey,copies:2,offset:[24,0,0]}];
  bridgeOf(at(narrationStage.segments,0)).visibility.reveal.push(narrationTarget);
  assert.ok(timelineMovingTargets(narration,0).includes(narrationTarget),'configured-step applicability includes targets introduced by the inter-step bridge');
  assert.equal(timelineStepMovingTargets(narration,0).includes(narrationTarget),false,'a bridge-only duplicate is not compiled as a second in-step motion unit');
  at(narrationStage.segments,0).tracks=[{id:'insert-temporary-guide',target:narrationTarget,channel:'translation',startMs:0,durationMs:500,from:[0,0,40],to:[0,0,0]}];
  assert.equal(timelineStepMovingTargets(narration,0).includes(narrationTarget),true,'an authored duplicate transform remains an in-step motion unit');
  invalidateStageTimeline(narration); hydrateTimelineRuntime(narration);
  assert.deepEqual(poseOf(startOf(narration.steps[0]))[narrationTarget],[0,0,40],'a target introduced mid-stage starts from its first authored source pose');
  assert.deepEqual(poseOf(finishOf(narration.steps[0]))[narrationTarget],[0,0,0],'the introduced target reaches its authored destination');
  assert.deepEqual(sampleTimelineState(narration,0,250).pose[narrationTarget],[0,0,20],'the introduced target interpolates instead of teleporting to its destination');
  bridgeOf(at(narrationStage.segments,1)).visibility.hide.push(narrationTarget);
  invalidateStageTimeline(narration); hydrateTimelineRuntime(narration);
  assert.equal(visibleOf(finishOf(narration.steps[0])).includes(narrationTarget),true,'the temporary duplicate exists inside its owner stage after creation');
  assert.equal(visibleOf(startOf(narration.steps[1])).includes(narrationTarget),false,'a later bridge hide removes the temporary duplicate');
  assert.deepEqual(validateStageTimelineSequence(narration),[],'a create-once and remove-once narration lifecycle is valid');
  assert.deepEqual(stageNamed(canonicalSequence(narration),firstStageId(narration)).narrationDuplicates,narrationStage.narrationDuplicates,'canonical persistence retains stage-local narration definitions');
  const narrationRevealAgain=structuredClone(narration);
  at(firstStage(narrationRevealAgain).segments,1).visibility.reveal.push(narrationTarget);
  assert.ok(validateStageTimelineSequence(narrationRevealAgain).some(error=>error.includes('revealed exactly once')),'a removed narration duplicate cannot be revealed again');
  const narrationCrossStage=structuredClone(narration);
  must(narrationCrossStage.stageOrder,'the stage order').push('other-stage');
  const foreignStage: import('./stage-timeline.js').TimelineStage={version:1,id:'other-stage',label:'Other',initial:{visible:[],pose:{},rotation:{},rotationPivot:{}},segments:[{kind:'step',stepKey:must(at(narrationCrossStage.steps,0).key,'the first step key'),durationMs:500,visibility:{reveal:[],hide:[]},tracks:[{id:'foreign-duplicate-track',target:narrationTarget,channel:'translation',startMs:0,durationMs:500,from:[0,0,0],to:[0,0,0]}],behaviors:{},focusEffective:[],bridgeBefore:{kind:'bridge',durationMs:0,visibility:{reveal:[],hide:[]},tracks:[]}}]};
  must(narrationCrossStage.stageTimelines,'the stage timelines')['other-stage']=foreignStage;
  assert.ok(validateStageTimelineSequence(narrationCrossStage).some(error=>error.includes('target must not appear in stage.initial')||error.includes('owned by stage')),'narration targets cannot leak into another stage');
  // THE STANDS-FOR LIST: the real occurrences the copy teaches.
  const standsForOk=structuredClone(narration);
  firstPattern(standsForOk).standsFor=['occ|left_body','occ|left_screw'];
  assert.deepEqual(validateStageTimelineSequence(standsForOk),[],'a hologram may name the real occurrences it stands for');
  assert.deepEqual(at(must(stageNamed(canonicalSequence(standsForOk),firstStageId(standsForOk)).narrationDuplicates,'the narration duplicates'),0).standsFor,['occ|left_body','occ|left_screw'],'canonical persistence keeps the stands-for list');
  const standsForToken=structuredClone(standsForOk);
  firstPattern(standsForToken).standsFor=['set|cart_left'];
  assert.ok(validateStageTimelineSequence(standsForToken).some(error=>error.includes('accepts occ| occurrence ids only')),'a set, a cart, an atom or another copy is not a part the reader can have assembled');
  const standsForTwice=structuredClone(standsForOk);
  firstPattern(standsForTwice).standsFor=['occ|left_body','occ|left_body'];
  assert.ok(validateStageTimelineSequence(standsForTwice).some(error=>error.includes('twice')),'an occurrence stands for itself once');
  const standsForSource=structuredClone(standsForOk);
  firstPattern(standsForSource).standsFor=['pin'];
  assert.ok(validateStageTimelineSequence(standsForSource).some(error=>error.includes('must not repeat the source')),'a hologram never stands for the very part it is rendered from');
  const standsForOwnStage=structuredClone(standsForOk);
  at(firstStage(standsForOwnStage).segments,1).visibility.reveal.push('occ|left_body');
  assert.ok(validateStageTimelineSequence(standsForOwnStage).some(error=>error.includes('a step of this stage already moves')),'a part the stage itself handles is on the list through its own step, never through a copy');
});

test('validation failures',()=>{
  const bad=structuredClone(stored);
  const stage=firstStage(bad);
  at(stage.segments,0).tracks.push({...at(at(stage.segments,0).tracks,0),id:'overlap'});
  assert.ok(validateStageTimelineSequence(bad).some(error=>error.includes('overlaps')));

  const malformedBehavior=structuredClone(stored);
  // A bare string where the contract says list[str] is the malformation under
  // test, so it is written past the type on purpose.
  (at(firstStage(malformedBehavior).segments,0).behaviors as Record<string,unknown>).order='pin';
  assert.ok(validateStageTimelineSequence(malformedBehavior).some(error=>error.includes('.behaviors.order must be list[str]')),'malformed behavior arrays cannot reach runtime hydration');
  for(const [behaviors,good] of [[{screwIn:true,thread:{pitchMm:0.5,travelMm:3}},true],[{thread:{pitchMm:0.5,travelMm:3}},false],[{screwIn:true,thread:{pitchMm:0,travelMm:3}},false],[{screwIn:true,thread:{pitchMm:0.5}},false]] as const){
    const threaded=structuredClone(stored);
    at(at(firstStage(threaded).segments,0).tracks,0).behaviors=behaviors as never;
    assert.equal(validateStageTimelineSequence(threaded).some(error=>error.includes('.behaviors.thread is')),!good,JSON.stringify(behaviors));
  }
  const duplicateStep=structuredClone(stored);
  duplicateStep.steps.push({...duplicateStep.steps[0]});
  assert.ok(validateStageTimelineSequence(duplicateStep).some(error=>error.includes('steps keys must be unique')),'durable step keys are unique');
  const duplicateTrack=structuredClone(stored);
  const duplicateStage=firstStage(duplicateTrack);
  at(duplicateStage.segments,1).tracks.push({...at(at(duplicateStage.segments,0).tracks,0)});
  assert.ok(validateStageTimelineSequence(duplicateTrack).some(error=>error.includes('id must be unique across the sequence')),'track ids are globally unique');
  const badQuaternion=structuredClone(stored);
  firstStage(badQuaternion).initial.rotation.pin=[0,0,0,2];
  assert.ok(validateStageTimelineSequence(badQuaternion).some(error=>error.includes('unit quaternion')),'stored rotations must be normalized');
  const redundantVisibility=structuredClone(stored);
  bridgeOf(at(firstStage(redundantVisibility).segments,0)).visibility.reveal=['pin'];
  assert.deepEqual(validateStageTimelineSequence(redundantVisibility),[],'narration-level visibility redundancy is not a structural validity failure');
});

test('multi-clip sampling, source continuity and stage target removal',()=>{
  const multi=structuredClone(stored);
  const multiSegment=at(firstStage(multi).segments,0);
  multiSegment.durationMs=300;
  multiSegment.tracks=[
    {id:'move-one',target:'pin',channel:'translation',startMs:0,durationMs:100,from:[0,0,0],to:[10,0,0]},
    {id:'move-two',target:'pin',channel:'translation',startMs:200,durationMs:100,from:[10,0,0],to:[20,0,0]}
  ];
  invalidateStageTimeline(multi);
  assert.deepEqual(sampleTimelineState(multi,0,0).pose.pin,[0,0,0],'a future clip does not overwrite the current state');
  assert.deepEqual(sampleTimelineState(multi,0,50).pose.pin,[5,0,0],'the active first clip is sampled');
  assert.deepEqual(sampleTimelineState(multi,0,150).pose.pin,[10,0,0],'the completed first clip holds through the gap');
  assert.deepEqual(sampleTimelineState(multi,0,250).pose.pin,[15,0,0],'the second clip begins at its own start');

  // A source-inherited stage as stored: each clip ends where the next one starts, the first starts at the stage's incoming pose.
  const reverse=structuredClone(stored), reverseStage=firstStage(reverse);
  reverseStage.motionModel='source-inherited-v1';
  reverseStage.initial.pose.pin=[0,0,25];
  at(reverseStage.segments,0).tracks=[{id:'early',target:'pin',channel:'translation',startMs:0,durationMs:500,from:[0,0,25],to:[0,0,35]}];
  at(reverseStage.segments,1).tracks=[{id:'seat',target:'pin',channel:'translation',startMs:0,durationMs:600,from:[0,0,35],to:[0,0,0]}];
  assert.deepEqual(validateStageTimelineSequence(reverse),[],'a source-inherited stage with continuous sources validates');
  at(at(reverseStage.segments,0).tracks,0).to=[0,0,99];
  assert.deepEqual(validateStageTimelineSequence(reverse),[],'narration-level source discontinuity is not a structural validity failure');
});

test('reader hydration',async()=>{
  {
    const {timelineRecord,timelineAdmissionTargets}=await import('./stage-timeline.js');
    const source=migrateSequenceToStageTimelines({groups:[],roleGroup:{},steps:Array.from({length:8},(_,i)=>({
      id:'bounded-'+i,group:'Stage '+Math.floor(i/2),
      start:{visible:['occ|part'],pose:{'occ|part':[0,0,10]}},
      finish:{visible:['occ|part'],pose:{'occ|part':[0,0,0]}},anim:{duration:500}
    }))});
    const turned=[0,Math.SQRT1_2,0,Math.SQRT1_2];
    for(const stage of Object.values(must(source.stageTimelines,'the stage timelines'))){
      stage.initial.rotation={'occ|part':turned};
      stage.initial.rotationPivot={'occ|part':[0,0,0]};
    }
    at(firstStage(source).segments,0).tracks.push({
      id:'install-rotation',target:'occ|part',channel:'rotation',startMs:0,durationMs:500,from:turned,to:[0,0,0,1]
    });
    const authoring=structuredClone(source),reader=structuredClone(source);
    hydrateTimelineRuntime(authoring);
    let entryReads=0;
    for(const stage of Object.values(must(reader.stageTimelines,'the stage timelines'))){
      const initial=stage.initial;
      Object.defineProperty(stage,'initial',{enumerable:true,configurable:true,get(){entryReads++;return initial;}});
    }
    hydrateTimelineRuntime(reader,{mode:'reader'});
    assert.equal(entryReads,0,'reader hydration does not fold any stage boundary');
    const metadata=must(timelineRecord(reader,7),'the record of step 7');
    assert.equal(metadata.segment.stepKey,at(reader.steps,7).key);
    assert.equal(entryReads,0,'structural lookup of a later step does not prepare earlier stages');
    const {timelineWorkTargets}=await import('./stage-timeline.js');
    assert.ok(timelineWorkTargets(reader,7).includes('occ|part'));
    assert.equal(entryReads,0,'work target lookup does not require first-appearance or boundary history');
    assert.deepEqual(rotationOf(startOf(reader.steps[0]))['occ|part'],turned,'installing stage retains its starting rotation');
    assert.equal(rotationOf(startOf(reader.steps[2]))['occ|part'],undefined,'later stage retains installed rotation history');
    const first=startOf(reader.steps[0]);
    assert.equal(at(reader.steps,0).start,first,'resident boundary is shared');
    assert.ok(Object.isFrozen(poseOf(first)['occ|part']),'reader vectors are immutable');
    const firstVector=must(poseOf(first)['occ|part'],'the reader part pose');
    assert.throws(()=>{firstVector[0]=99;},TypeError,'reader cannot mutate shared scenes');
    for(const index of [0,1,4,5,6,7,2,3,0,7]){
      for(const edge of ['start','finish','bridge-start','bridge-finish'])
        assert.deepEqual(timelineBoundary(reader,index,edge),timelineBoundary(authoring,index,edge),'boundary after arbitrary stage navigation');
      for(const time of [0,125,250,375,500])
        assert.deepEqual(sampleTimelineState(reader,index,time),sampleTimelineState(authoring,index,time),'sample after stage eviction');
      assert.deepEqual(timelineAdmissionTargets(reader,index),timelineAdmissionTargets(authoring,index),'admission retains whole-guide history');
    }
    assert.notEqual(at(reader.steps,0).start,first,'a boundary is rematerialized after leaving more than two stages');
    assert.deepEqual(at(reader.steps,0).start,first,'evicted boundary has identical contents');
    assert.deepEqual(canonicalSequence(reader),canonicalSequence(authoring),'reader serialization preserves canonical authoring data');
    assert.equal(must(Object.getOwnPropertyDescriptor(at(reader.steps,0),'start'),'the start descriptor').enumerable,false,'serialization does not materialize runtime boundaries');
    const step=at(reader.steps,0),old=step.finish;
    const segment=must(timelineRecord(reader,step),'the record of the first step').segment;
    at(segment.tracks,0).to=[0,0,17];
    invalidateStageTimeline(reader);
    assert.notEqual(step.finish,old,'dependency invalidation refreshes existing getters');
    assert.deepEqual(poseOf(finishOf(step))['occ|part'],[0,0,17],'invalidated getter uses new authored motion');
    hydrateTimelineRuntime(reader);
    assert.ok(Object.isFrozen(step.finish),'refresh preserves reader mode');
    reader.steps.reverse(); invalidateStageTimeline(reader);
    assert.deepEqual(poseOf(finishOf(step))['occ|part'],[0,0,17],'getter follows step identity after reordering');
    hydrateTimelineRuntime(reader,{mode:'authoring'});
    must(poseOf(finishOf(step))['occ|part'],'the authoring part pose')[0]=99;
    assert.notEqual(must(timelineBoundary(reader,step).pose['occ|part'],'the boundary part pose')[0],99,'explicit authoring mode restores detached editable boundaries');
  }
});

test('a graph-compiled continued magazine enters in place; every other entry keeps the slide',()=>{
  const load=(target:string,magazine=true)=>({id:target,target,channel:'translation' as const,startMs:0,durationMs:500,from:[0,0,-12],to:[0,0,0],...(magazine?{behaviors:{magazine:true,spreadMm:12}}:{})});
  // The body (0), a three-hole fastening chain (1-3), an unchained magazine (4) and an unchained copy train (5).
  const tracks=[[load('body',false)],[load('w1'),load('s1')],[load('w2'),load('s2')],[load('w3'),load('s3')],[load('w4'),load('s4')],[load('t1'),load('t2')]];
  const seq=(authority?:TimelineSequence['authority']):TimelineSequence=>({timelineVersion:1,stageOrder:['mount'],groups:[],roleGroup:{},carts:[],...(authority?{authority}:{}),
    steps:tracks.map((_,i)=>({key:'s'+i,stageId:'mount',...(i===2||i===3?{continues:true as const}:{})})),
    stageTimelines:{mount:{version:1,id:'mount',label:'Mount',initial:{visible:[],pose:{},rotation:{},rotationPivot:{}},
      segments:tracks.map((own,i)=>({kind:'step' as const,stepKey:'s'+i,durationMs:500,visibility:{reveal:[],hide:[]},tracks:own,behaviors:{},focusEffective:[]}))}}});
  const all=()=>true, of=(s:TimelineSequence,step:number,admits:(at:number)=>boolean=all)=>[...continuedMagazineEntryTargets(s,step,admits)].sort();
  const native=seq({version:1,authoring:'sequence',joinGraphRev:3127});
  assert.deepEqual(of(native,1),['s1','s2','s3','w1','w2','w3'],'head and members enter in place');
  assert.deepEqual(of(native,1,at=>at!==3),['s1','s2','w1','w2'],'a member this build does not admit brings nothing');
  for(const [step,admits,why] of [[4,all,'unchained magazine'],[5,all,'unchained copy train'],[0,all,'body arrival'],[1,(at:number)=>at<2,'head without admitted members'],[2,all,'follower shown alone']] as const)
    assert.deepEqual(of(native,step,admits),[],why+' keeps the slide');
  assert.deepEqual(of(seq({version:1,authoring:'sequence',migratedFrom:'authored-v1'}),1),[],'a migrated sequence (released r2701) keeps the slide');
  assert.deepEqual(of(seq(),1),[],'no authority keeps the slide');
  assert.deepEqual(of(seq({version:1,authoring:'sequence',stages:{other:{joinGraphRev:3127}}}),1),[],'a retained stage beside native chapters keeps the slide');
  assert.equal(of(seq({version:1,authoring:'sequence',stages:{mount:{joinGraphRev:3127}}}),1).length,6,'a native chapter of a composed guide enters in place');
});

test('rotation track midpoint disambiguates 180-degree turns and validates strictly',()=>{
  const s=Math.SQRT1_2;
  const make=(mid:number[],channel:'rotation'|'translation'='rotation'):TimelineSequence=>({
    timelineVersion:1,stageOrder:['s'],groups:[],roleGroup:{},carts:[],
    steps:[{key:'turn',stageId:'s'}],
    stageTimelines:{s:{version:1,id:'s',label:'S',initial:{visible:['occ|p'],pose:{},rotation:{},rotationPivot:{}},
      segments:[{kind:'step',stepKey:'turn',durationMs:500,bridgeBefore:{kind:'bridge',durationMs:0,visibility:{reveal:[],hide:[]},tracks:[]},visibility:{reveal:[],hide:[]},behaviors:{},focusEffective:[],
        tracks:[channel==='rotation'
          ?{id:'r1',target:'occ|p',channel:'rotation',startMs:0,durationMs:500,from:[s,0,0,s],mid,to:[-s,0,0,s],pivot:[0,0,0]}
          :{id:'t1',target:'occ|p',channel:'translation',startMs:0,durationMs:500,from:[0,0,0],to:[10,0,0],mid}]}]}}
  });
  const plus=make([1,0,0,0]), minus=make([0,0,0,1]);
  assert.deepEqual(validateStageTimelineSequence(plus),[]);
  assert.deepEqual(validateStageTimelineSequence(minus),[]);
  assert.ok(validateStageTimelineSequence(make([2,0,0,0])).some(e=>e.includes('.mid must be a unit quaternion')));
  assert.ok(validateStageTimelineSequence(make([1,0,0,0],'translation')).some(e=>e.includes('.mid is for a rotation')));
  const rotY=(q:readonly number[])=>[2*(at(q,0)*at(q,1)-at(q,3)*at(q,2)),1-2*(at(q,0)*at(q,0)+at(q,2)*at(q,2)),2*(at(q,1)*at(q,2)+at(q,3)*at(q,0))];
  const qPlus25=must(sampleTimelineState(plus,0,125).rotation['occ|p'],'plus quarter');
  const qMinus25=must(sampleTimelineState(minus,0,125).rotation['occ|p'],'minus quarter');
  const qPlus50=must(sampleTimelineState(plus,0,250).rotation['occ|p'],'plus half');
  const qMinus50=must(sampleTimelineState(minus,0,250).rotation['occ|p'],'minus half');
  assert.ok(Math.abs(at(rotY(qPlus25),1)+s)<1e-6 && Math.abs(at(rotY(qPlus25),2)-s)<1e-6);
  assert.ok(Math.abs(at(rotY(qMinus25),1)-s)<1e-6 && Math.abs(at(rotY(qMinus25),2)-s)<1e-6);
  assert.ok(Math.abs(at(rotY(qPlus50),1)+1)<1e-6);
  assert.ok(Math.abs(at(rotY(qMinus50),1)-1)<1e-6);
});
