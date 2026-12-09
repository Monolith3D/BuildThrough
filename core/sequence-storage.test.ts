// Headless tests for local sequence snapshot helpers.
// Run: node core/sequence-storage.test.ts from the Builder root.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  fetchSequenceDoc,
  sequenceDocProblems,
  sequenceDocValid
} from './sequence-storage.js';
import { SEQUENCE_FORMAT, SEQUENCE_VERSION, canonicalSequence } from './stage-timeline.js';
import type { TimelineSequence } from './stage-timeline.js';
import { at, must } from './checked.js';
import type { SequenceDocument } from './sequence-storage.js';

function eq(actual: unknown, expected: unknown, msg: string){
  assert.equal(JSON.stringify(actual), JSON.stringify(expected), msg);
}

function makeDoc(seq: Partial<TimelineSequence>, dataset: string, rev = 0): SequenceDocument {
  return { version: SEQUENCE_VERSION, _rev: rev, format: SEQUENCE_FORMAT, dataset, seq: canonicalSequence(seq) };
}

test('a durable sequence doc is validated before load', () => {
  const legacyDoc: SequenceDocument={version:1, _rev:4, format:'monolith-sequence-doc-v1', dataset:'sample-project', seq:{steps:[{id:'a'}], groups:[], roleGroup:{}}};
  eq(sequenceDocValid(legacyDoc), true, 'valid durable sequence doc is recognized');
  const doc=makeDoc({steps:[{id:'b'}], groups:[], roleGroup:{}}, 'sample-project', 8);
  eq(sequenceDocValid(doc), true, 'valid v2 durable sequence doc is recognized');
  const malformed=JSON.parse(JSON.stringify(doc)) as SequenceDocument;
  const stage=must(must(malformed.seq.stageTimelines,'the stage timelines')[at(must(malformed.seq.stageOrder,'the stage order'),0)],'the first stage');
  // @ts-expect-error Deliberately corrupt the typed copy: an order that is not a list.
  at(stage.segments,0).behaviors.order='part-b';
  eq(sequenceDocValid(malformed), false, 'malformed v2 timeline behavior is rejected before load');
  const badRevision=JSON.parse(JSON.stringify(doc)) as SequenceDocument; badRevision._rev=-1;
  eq(sequenceDocValid(badRevision), false, 'invalid durable revision is rejected before load');
  // This gate never inspects view contents, so a document carrying the retired
  // lockDistance flag still LOADS: an older snapshot on a builder's machine can
  // never lock them out of the Builder.
  const legacyLock=JSON.parse(JSON.stringify(doc)) as SequenceDocument;
  // @ts-expect-error The retired lockDistance field is the point: the load gate must still accept it.
  at(legacyLock.seq.steps,0).views={'0':{r:[0,0,0,1],f:0,z:1,lockDistance:true}};
  eq(sequenceDocValid(legacyLock), true, 'a step view carrying the retired lockDistance still loads in the Builder');
});

test('durable sequence load tries the edit API first', async () => {
  const calls: string[]=[];
  // Deliberately partial: the loader reads only `ok` and `json()`.
  globalThis.fetch=(((async (url: string)=>{
    calls.push(String(url));
    return {ok:true, json:async()=>({ok:true, doc:{version:1, _rev:2, format:'monolith-sequence-doc-v1', dataset:'sample-project', seq:{steps:[{id:'api'}], groups:[], roleGroup:{}}}})};
  }) as unknown) as typeof globalThis.fetch);
  const r=await fetchSequenceDoc('sample-project');
  eq(calls, ['/load-sequence?dataset=sample-project'], 'durable sequence load tries edit API first');
  eq(at((r.doc as SequenceDocument).seq.steps,0).id, 'api', 'durable sequence load returns API doc');
  eq(r.staticFallback, false, 'API load is not marked static fallback');
  calls.length=0;
  await fetchSequenceDoc('sample-project', {surface:'builder'});
  eq(calls, ['/load-sequence?dataset=sample-project&surface=builder'], 'the Builder asks for the playback projection');
  calls.length=0;
  await fetchSequenceDoc('sample-project', {});
  eq(calls, ['/load-sequence?dataset=sample-project'], 'the editor keeps asking for the whole authoring record');
});

test('durable sequence load falls back to the static doc', async () => {
  const calls: string[]=[];
  // Deliberately partial: the loader reads only `ok`, `status` and `json()`.
  globalThis.fetch=(((async (url: string)=>{
    calls.push(String(url));
    if(String(url).startsWith('/load-sequence')) return {ok:false, status:503, json:async()=>({})};
    return {ok:true, json:async()=>({version:1, _rev:1, format:'monolith-sequence-doc-v1', dataset:'sample-project', seq:{steps:[{id:'static'}], groups:[], roleGroup:{}}})};
  }) as unknown) as typeof globalThis.fetch);
  const r=await fetchSequenceDoc('sample-project');
  eq(calls, ['/load-sequence?dataset=sample-project', 'variants/_sequence/sample-project.json'], 'durable sequence load falls back to static doc after API failure');
  eq(at((r.doc as SequenceDocument).seq.steps,0).id, 'static', 'static fallback doc is returned');
  eq(r.staticFallback, true, 'static fallback is reported');
  eq(r.failure, '', 'static fallback clears load failure');
});

test('document diagnostics', () => {
  const valid=makeDoc({steps:[],groups:[],roleGroup:{}},'fixture');
  const cases=[
    {doc:null,errors:['sequence doc must be an object']},
    {doc:[],errors:['sequence doc must be an object']},
    {doc:{seq:{steps:{}}},errors:['sequence doc seq must be an object with a steps array']},
    {doc:{version:1,seq:{steps:[{id:'legacy'}]}},errors:[]},
    {doc:valid,errors:[]},
    {doc:{...valid,version:1},errors:['sequence doc version must be 2']},
    {doc:{...valid,format:'old'},errors:['sequence doc format must be monolith-sequence-doc-v2']},
    ...[-1,1.5,'1',null,true].map(_rev=>({doc:{...valid,_rev},errors:['sequence doc _rev must be a non-negative integer']})),
    {doc:{...valid,dataset:42},errors:['sequence doc dataset must be a string']},
    {doc:{...valid,zombie:true,obsolete:true},errors:['sequence doc has unsupported fields obsolete, zombie']},
    {doc:{...valid,version:1,_rev:-1,dataset:42,obsolete:true},errors:[
      'sequence doc version must be 2','sequence doc _rev must be a non-negative integer',
      'sequence doc dataset must be a string','sequence doc has unsupported fields obsolete'
    ]},
  ];
  for(const [index,{doc,errors}] of cases.entries()){
    const before=JSON.stringify(doc);
    eq(sequenceDocProblems(doc),errors,'document diagnostics case '+index);
    eq(sequenceDocValid(doc),errors.length===0,'load verdict case '+index);
    eq(JSON.stringify(doc),before,'validation preserves document case '+index);
  }
  const malformed=makeDoc({steps:[{id:'broken'}],groups:[],roleGroup:{}},'fixture');
  const stageId=at(must(malformed.seq.stageOrder,'the stage order'),0);
  // @ts-expect-error Deliberately corrupt the typed fixture; runtime validation must refuse it.
  malformed.seq.stageTimelines[stageId].segments[0].behaviors.order='not-a-list';
  eq(sequenceDocProblems(malformed),[
    'seq.stageTimelines['+stageId+'].segments[0].behaviors.order must be list[str]'
  ],'timeline diagnostics retain their exact message');
  eq(sequenceDocValid(malformed),false,'timeline diagnostic refuses load');
  const brokenNested={...valid,format:'bad',seq:{...valid.seq,groups:[null]}};
  const nestedProblems=sequenceDocProblems(brokenNested);
  eq(nestedProblems[0],'sequence doc format must be monolith-sequence-doc-v2','root refusal survives malformed nested data');
  eq(nestedProblems.some(problem=>problem.startsWith('sequence doc timeline validation could not complete:')),true,'unfinished validation is a blocking diagnostic');
  eq(sequenceDocValid(brokenNested),false,'malformed nested data cannot turn a root refusal into a throw');
});
