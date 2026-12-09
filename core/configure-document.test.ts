import { test } from 'node:test';
import assert from 'node:assert/strict';
import {configureSceneDocValid,configureSceneFromSequence} from './configure-document.js';
import {hydrateTimelineRuntime,migrateSequenceToStageTimelines} from './stage-timeline.js';
import {at,must} from './checked.js';
import type {ConfigureSceneDocument} from './configure-document.js';

// A mutator breaks a fresh candidate on purpose, writing values and keys the document type
// forbids, so it sees every field as open JSON.
type Breakable<T>=T extends readonly (infer U)[] ? Breakable<U>[] : T extends object ? {-readonly [K in keyof T]:Breakable<T[K]>}&{[key:string]:unknown} : unknown;

test('Configure document projection, detachment and malformed documents', () => {
  const identity={dataset:'fixture',revision:4,sourceHashes:{sequence:'1'.repeat(64),matrix:'2'.repeat(64),manifest:'3'.repeat(64)}};
  const seq=migrateSequenceToStageTimelines({groups:[{id:'atom',name:'Part',members:['occ|p'],cfgExclude:true}],roleGroup:{},steps:[
    {id:'a',group:'Stage',start:{visible:[],pose:{}},finish:{visible:['occ|p'],pose:{}},anim:{duration:500}},
    {id:'b',group:'Stage',start:{visible:['occ|p'],pose:{}},finish:{visible:['occ|p'],pose:{}},anim:{duration:500}}
  ]});
  const stage=must(must(seq.stageTimelines,'the stage timelines')[at(must(seq.stageOrder,'the stage order'),0)],'the first stage');
  stage.smartObjects=[{id:'belt',kind:'belt',descriptor:'fixture/belt',initialState:'loose',stepStates:{b:{state:'tight',durationMs:500}}},
    // An inspection context is never the assembled product: the Configure scene leaves it out (core/frame-context.ts).
    {id:'corner',kind:'frame-context',descriptor:'frame',initialState:'context',stepStates:{},context:{region:{at:'rear',from:[0,0,0],to:[1,1,1]},inputs:[]}}];
  hydrateTimelineRuntime(seq,{mode:'reader'});
  const before=JSON.stringify(seq),doc=configureSceneFromSequence(seq,identity);
  assert.equal(JSON.stringify(seq),before,'projection never mutates the sequence');
  assert.ok(configureSceneDocValid(doc));
  assert.equal(doc._rev,4);
  assert.equal(doc.stepCount,2);
  assert.deepEqual(doc.sourceHashes,identity.sourceHashes);
  assert.deepEqual(at(doc.objects,0).stepOrder,['b']);
  assert.deepEqual(doc.objects.map(row=>row.record.kind),['belt'],'no inspection context in the assembled scene');
  assert.deepEqual(Object.keys(doc.admission),['b']);
  assert.ok(must(doc.admission.b,'the b admission').motionTargets.includes('belt|belt'));
  assert.equal('steps' in doc,false,'a Configure scene cannot masquerade as a guide');
  assert.equal('stageTimelines' in doc,false);
  assert.equal('seq' in doc,false,'a Configure scene cannot masquerade as an editable sequence document');
  must(at(doc.groups,0).members,'the atom members').push('occ|extra');
  Object.assign(must(at(doc.objects,0).record.stepStates.b,'the b belt state'),{state:'changed'});
  doc.sourceHashes.sequence='4'.repeat(64);
  assert.equal(JSON.stringify(seq),before,'retained arrays and records are detached from authored data');
  assert.equal(identity.sourceHashes.sequence,'1'.repeat(64));

  const invalid:((d:Breakable<ConfigureSceneDocument>)=>unknown)[]=[
   d=>d.version=2,
   d=>d.seq={},
   d=>d.dataset='',
   d=>d._rev=-1,
   d=>d.stepCount=0,
   d=>d.sourceHashes.matrix='stale',
   d=>delete d.sourceHashes.manifest,
   d=>d.groups.push(at(d.groups,0)),
   d=>at(d.groups,0).members=[null],
   d=>at(d.groups,0).cfgExclude='yes',
   d=>d.roleGroup.atom=7,
   d=>d.objects.push(at(d.objects,0)),
   d=>at(d.objects,0).record.kind='',
   d=>at(d.objects,0).record.represents=[],
   d=>Object.assign(at(d.objects,0).record,{represents:[7]}),
   d=>at(d.objects,0).record.stepStates.b={state:'tight',startMs:-1},
   d=>at(d.objects,0).stepOrder=[],
   d=>at(d.objects,0).stepOrder=['b','b'],
   d=>delete d.admission.b,
   d=>d.admission.extra=must(d.admission.b,'the b admission'),
   d=>must(d.admission.b,'the b admission').motionTargets=[null],
   d=>Object.assign(must(d.admission.b,'the b admission'),{scopedOperations:[null]}),
   d=>must(d.admission.b,'the b admission').extra=true,
  ];
  for(const mutate of invalid){
   // The one place the whole document is handed over as open JSON.
   const candidate=configureSceneFromSequence(seq,identity);mutate(candidate as Breakable<ConfigureSceneDocument>);

   assert.equal(configureSceneDocValid(candidate),false,mutate.toString());
  }
  // A smart object's represents list travels with its record into the scene.
  const standIn=configureSceneFromSequence(seq,identity);
  at(standIn.objects,0).record.represents=['occ|p'];
  assert.ok(configureSceneDocValid(standIn),'a record carrying represents stays a valid Configure scene');
  const empty=configureSceneFromSequence({steps:[],groups:[],roleGroup:{}},identity);
  assert.ok(configureSceneDocValid(empty),'a project with no authored guide still has an assembled scene');
  assert.deepEqual(empty.objects,[]);
  assert.deepEqual(empty.admission,{});
});
