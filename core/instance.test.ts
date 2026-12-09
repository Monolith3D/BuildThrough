// Headless tests for native occurrence hierarchy helpers.

import { test } from 'node:test';
import assert from 'node:assert/strict';

globalThis.location = ({ search:'', pathname:'/studio.html' }) as unknown as Location;

const { ancestorsOf, claimOccurrenceSlot, descendantParts, effPose, functionalParticipantKey, indexOccurrenceSlots, movingParts, occurrenceSlotMembers, occurrenceSlotRepresentative, occurrenceSlotSignature, uniqueOccurrenceSlots } = await import('./instance.js');
const { setMatrix } = await import('./state-matrix.js');
const {SEQUENCE_STATE,setSequence,nextSeqRev}=await import('./state-sequence.js');
// The loaded sequence, read where the test expects it present (the owner types it nullable).
const loadedSeq=()=>must(SEQUENCE_STATE.SEQ,'the loaded sequence');
const { setModel } = await import('./state-model.js');
const { partial, partialBuild, registryEntries }=await import('./state-doubles.support.ts');
type BuilderRegistryEntry=import('./state.js').BuilderRegistryEntry;
const { hydrateTimelineRuntime, invalidateStageTimeline, migrateSequenceToStageTimelines } = await import('./stage-timeline.js');
const { at, must } = await import('./checked.js');
const { visIn } = await import('./util.js');

const identity=[1,0,0,0,0,1,0,0,0,0,1,0,0,0,0,1];
const shifted=identity.slice(); shifted[3]=12;
const registry=new Map(registryEntries([
  ['occ|a',{geomId:'geo_shared',m:identity,sourcePath:'Assembly:1+Option_alpha:1+Part:1'}],
  ['occ|b',{geomId:'geo_shared',m:identity.slice(),sourcePath:'Assembly:1+Option_beta:1+Part:2'}],
  ['occ|c',{geomId:'geo_shared',m:shifted,sourcePath:'Assembly:1+Option_gamma:1+Part:3'}]
]));
test('physical occurrence slots', () => {
  indexOccurrenceSlots(registry);
  setModel('registry', registry);
  assert.equal(occurrenceSlotSignature(registry.get('occ|a')),occurrenceSlotSignature(registry.get('occ|b')),'same geometry and world transform share a physical slot signature');
  assert.equal(JSON.stringify(occurrenceSlotMembers('occ|a')),JSON.stringify(['occ|a','occ|b']),'colocated source occurrences become alternatives of one physical slot');
  assert.equal(JSON.stringify(occurrenceSlotMembers('occ|c')),JSON.stringify(['occ|c']),'a different world transform remains a separate occurrence');
  assert.equal(occurrenceSlotRepresentative('occ|b'),'occ|a','physical-slot alternatives resolve to one stable representative');
  setSequence('SEQ', {steps:[],groups:[{id:'frame',name:'Frame',parent:null},{id:'rail',name:'Rail',parent:'frame'}],roleGroup:{'occ|a':'rail'}});
  assert.equal(JSON.stringify(ancestorsOf('occ|b')),JSON.stringify(['rail','frame']),'group ancestry follows the grouped representative of a physical occurrence slot');
  assert.equal(functionalParticipantKey('frame','occ|a'),'rail','a transform addresses the highest functional child group beneath its target');
  assert.equal(functionalParticipantKey('rail','occ|a'),'occ|a','a direct child occurrence remains independently addressable');
  setModel('registry', new Map(registryEntries([
    ['occ|grouped-a',{geomId:'geo_a',m:identity,sourcePath:'Assembly:1+Shared branch:1+Part A:1'}],
    ['occ|grouped-b',{geomId:'geo_b',m:identity,sourcePath:'Assembly:1+Shared branch:1+Part B:1'}],
    ['occ|loose',{geomId:'geo_c',m:shifted,sourcePath:'Assembly:1+Shared branch:1+Loose hardware:1'}],
  ])));
  setSequence('SEQ', {steps:[],groups:[{id:'frame',name:'Frame',parent:null},{id:'rail',name:'Rail',parent:'frame'},{id:'bracket',name:'Bracket',parent:'frame'}],roleGroup:{'occ|grouped-a':'rail','occ|grouped-b':'bracket'}});
  setSequence('seqRev', 1);
  assert.equal(JSON.stringify(ancestorsOf('occ|loose')),JSON.stringify(['frame']),'ungrouped imported siblings inherit only their deepest common authored assembly ancestor');
  setModel('registry', registry);
  setSequence('SEQ', {steps:[],groups:[{id:'frame',name:'Frame',parent:null},{id:'rail',name:'Rail',parent:'frame'}],roleGroup:{'occ|a':'rail'}});
  setSequence('seqRev', 2);
  const owners=new Map<string,string>();
  assert.equal(claimOccurrenceSlot(owners,'occ|a',0),true,'the first eligible source occurrence claims the physical render slot');
  assert.equal(claimOccurrenceSlot(owners,'occ|a',0),true,'every mesh belonging to the render owner remains visible');
  assert.equal(claimOccurrenceSlot(owners,'occ|b',0),false,'another source alternative cannot render the same physical slot twice');
  assert.equal(claimOccurrenceSlot(owners,'occ|b',1),true,'the same physical occurrence can render independently in another variant cell');
  assert.equal(JSON.stringify(uniqueOccurrenceSlots(['occ|b','occ|a','occ|c'])),JSON.stringify(['occ|b','occ|c']),'physical quantity helpers keep one source key per slot in input order');
});

class CountingRegistry extends Map<string,BuilderRegistryEntry>{
  keyScans=0;
  override keys(){ this.keyScans++; return super.keys(); }
}
test('the hierarchy index', () => {
  const hierarchyRegistry=new CountingRegistry(registryEntries([
    ['occ|nested-a',{geomId:'geo_a',m:identity,sourcePath:'Assembly:1+Nested A:1'}],
    ['occ|nested-b',{geomId:'geo_b',m:shifted,sourcePath:'Assembly:1+Nested B:1'}],
    ['occ|outside',{geomId:'geo_c',m:identity,sourcePath:'Other:1+Outside:1'}],
  ]));
  setModel('registry', hierarchyRegistry);
  setSequence('SEQ', {steps:[],groups:[{id:'root',name:'Root',parent:null},{id:'nested',name:'Nested',parent:'root'}],roleGroup:{'occ|nested-a':'nested','occ|nested-b':'nested'}});
  setSequence('seqRev', 3);
  assert.equal(JSON.stringify(descendantParts('root')),JSON.stringify(['occ|nested-a','occ|nested-b']),'the hierarchy index resolves nested descendants');
  assert.equal(hierarchyRegistry.keyScans,1,'the first hierarchy lookup indexes the registry once');
  descendantParts('nested'); descendantParts('root');
  assert.equal(hierarchyRegistry.keyScans,1,'repeated group lookups reuse the hierarchy index');
  nextSeqRev();
  descendantParts('root');
  assert.equal(hierarchyRegistry.keyScans,2,'a sequence revision invalidates the hierarchy index');
});

test('logical Builder-build pose and visibility', () => {
  setMatrix('MAT', partial<import('./build-resolve.js').MatrixDocument>({axes:[
    {id:'size',values:[{code:'100'},{code:'500'}]},
    {id:'mount',values:[{code:'panel'},{code:'extrusion'}]},
  ]}));
  setSequence('SEQ', {steps:[],groups:[],roleGroup:{}});
  setModel('BUILD', partialBuild({config:{size:'100',mount:'panel'}}));
  const stage={pose:{
    'occ|a':[1,0,0],
    'occ|a#0':[2,0,0],
    'occ|a#build:100|panel':[3,0,0],
  }};
  assert.equal(JSON.stringify(effPose(stage,'occ|a',0)),JSON.stringify([3,0,0]),'logical Builder-build pose overrides imported config and shared pose');
  const step: Parameters<typeof visIn>[0]={bCell:{'occ|a#build:100|panel':0},vCell:{'occ|a#0':1}};
  assert.equal(visIn(step,new Set(['occ|a']),'occ|a',0),false,'logical Builder-build visibility overrides imported config visibility');
  setModel('BUILD', partialBuild({config:{size:'100',mount:'extrusion'}}));
  const projectedStage={pose:{'occ|a':[1,0,0],'occ|a#build:100|':[4,0,0]}};
  assert.equal(JSON.stringify(effPose(projectedStage,'occ|a',0)),JSON.stringify([4,0,0]),'projected occurrence-path pose applies across configuration axes omitted from its selector');
  const projectedStep: Parameters<typeof visIn>[0]={bCell:{'occ|a#build:100|':0}};
  assert.equal(visIn(projectedStep,new Set(['occ|a']),'occ|a',0),false,'projected occurrence-path visibility applies across omitted configuration axes');
  setModel('BUILD', null);
  assert.equal(JSON.stringify(effPose(stage,'occ|a',0)),JSON.stringify([2,0,0]),'full authoring view keeps the imported config pose fallback');
  assert.equal(visIn(step,new Set(['occ|a']),'occ|a',0),true,'full authoring view keeps the imported config visibility fallback');
});

test('bridge-only duplicates', () => {
  setModel('registry', new Map(registryEntries([
    ['source',{meshes:[{userData:{}}]}],
    ['tmpdup|bridge-only',{meshes:[{userData:{}}],narrationOnly:true,narrationStageId:'duplicate-stage'}]
  ])));
  setSequence('SEQ', migrateSequenceToStageTimelines({groups:[],roleGroup:{},steps:[
    {id:'source',group:'Duplicate stage',start:{visible:['source'],pose:{}},finish:{visible:['source'],pose:{}}},
    {id:'duplicate',group:'Duplicate stage',start:{visible:['source'],pose:{}},finish:{visible:['source'],pose:{}}}
  ]}));
  const duplicateStage=must(must(loadedSeq().stageTimelines,'the stage timelines')[at(must(loadedSeq().stageOrder,'the stage order'),0)],'the duplicate stage'), duplicateStep=at(loadedSeq().steps,1);
  duplicateStage.id='duplicate-stage';
  must(at(duplicateStage.segments,1).bridgeBefore,'the bridge before segment 1').visibility.reveal=['tmpdup|bridge-only'];
  invalidateStageTimeline(SEQUENCE_STATE.SEQ); hydrateTimelineRuntime(loadedSeq());
  assert.equal(JSON.stringify(movingParts(duplicateStep)),JSON.stringify([]),'a bridge-only duplicate is not replayed as a fake in-step motion unit');
  at(duplicateStage.segments,1).tracks=[{id:'move-duplicate',target:'tmpdup|bridge-only',channel:'translation',startMs:0,durationMs:500,from:[0,0,20],to:[0,0,0]}];
  invalidateStageTimeline(SEQUENCE_STATE.SEQ); hydrateTimelineRuntime(loadedSeq());
  assert.equal(JSON.stringify(movingParts(duplicateStep)),JSON.stringify(['tmpdup|bridge-only']),'a duplicate with a real step transform remains an in-step motion unit');
});
