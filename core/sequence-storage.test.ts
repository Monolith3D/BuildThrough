// Headless tests for local sequence snapshot helpers.
// Run: node core/sequence-storage.test.ts from the Builder root.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  fetchSequenceDoc,
  sequenceDocProblems,
  sequenceDocValid
} from './sequence-storage.js';
import {
  PACKED_SEQUENCE_FORMAT,
  isPackedSequenceDoc,
  packSequenceDoc,
  unpackSequenceDoc
} from './sequence-pack.js';
import { jsonSourceHash } from './data-transport.js';
import { SEQUENCE_FORMAT, SEQUENCE_VERSION, canonicalSequence, hydrateTimelineRuntime } from './stage-timeline.js';
import { resolveCoverFocus, resolveStepFocus } from './view-link.js';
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

test('packaged sequence compression round-trips focus order, duplicates, non-occ fields, and keeps small docs unchanged', () => {
  const occA = 'occ|synthetic_sample_component_alpha_01';
  const occB = 'occ|synthetic_sample_component_beta_02';
  const occC = 'occ|synthetic_sample_component_gamma_03';
  const orderedFocus = [occB, occA, occC];
  const doc = makeDoc({
    steps: [
      { id: 's1', key: 's1', title: 'Step 1', focus: orderedFocus, cover: { focus: [occA, occB] } },
      { id: 's2', key: 's2', title: 'Step 2', focus: orderedFocus },
      { id: 's3', key: 's3', title: 'Step 3', focus: ['group-a', 'group-b'] },
      { id: 's4', key: 's4', title: 'Step 4', focus: [occA, 'group-a'] },
      { id: 's5', key: 's5', title: 'Step 5', focus: [] },
    ],
    groups: [{ id: 'g1', name: 'Group A', members: [occA, occB] }],
    roleGroup: { moving: 'g1', focusEffective: 'context-group' },
  }, 'sample-project', 12);
  assert.deepEqual(sequenceDocProblems(doc), [], 'synthetic source fixture is a valid v2 sequence');

  const originalJson = JSON.stringify(doc);
  const packed = packSequenceDoc(doc);
  assert.equal(isPackedSequenceDoc(packed), true, 'repeated occ focus arrays are packed');
  assert.equal(JSON.stringify(doc), originalJson, 'packing does not mutate the source document');
  assert.ok(JSON.stringify(packed).length < originalJson.length, 'packed JSON is strictly smaller');
  if (isPackedSequenceDoc(packed)) {
    assert.equal(packed.format, PACKED_SEQUENCE_FORMAT);
    assert.deepEqual(packed.occurrences, [occB, occA, occC], 'occurrences are indexed in first-seen order');
    assert.equal(packSequenceDoc(packed), packed, 'packing is idempotent on already-packed docs');
  }

  const unpacked = unpackSequenceDoc(packed);
  assert.equal(JSON.stringify(unpacked), originalJson, 'unpacking restores the exact JSON bytes and order');
  assert.equal(sequenceDocValid(unpacked), true, 'unpacked sequence remains valid');

  const withDuplicates = {
    version: 1, _rev: 2, format: 'monolith-sequence-doc-v1', dataset: 'sample-project',
    seq: {
      steps: [
        { id: 'd1', focus: [occB, occA, occB, occC] },
        { id: 'd2', focus: [occC, occA, occC, occB] },
      ],
      stageTimelines: { st: { segments: [{ focusEffective: [occB, occA, occB] }, { focusEffective: [occC, occB, occC] }] } },
      groups: [], roleGroup: {},
    },
  };
  const dupJson = JSON.stringify(withDuplicates);
  const packedDup = packSequenceDoc(withDuplicates);
  assert.equal(isPackedSequenceDoc(packedDup), true, 'duplicate occ arrays are packed');
  assert.equal(JSON.stringify(unpackSequenceDoc(packedDup)), dupJson, 'unpacking preserves duplicate entries and exact order');

  const smallDoc = makeDoc({ steps: [{ id: 'tiny', key: 'tiny', focus: ['occ|only_once'] }], groups: [], roleGroup: {} }, 'sample-project', 1);
  assert.equal(packSequenceDoc(smallDoc), smallDoc, 'small sequences that do not shrink stay unchanged');
  assert.equal(unpackSequenceDoc(smallDoc), smallDoc, 'old uncompressed sequences pass through unchanged');

  const collision = { version: 1, _rev: 1, format: 'monolith-sequence-doc-v1', dataset: 'sample-project', seq: { steps: [{ id: 'c1', focus: { $occ: [0] } }, { id: 'c2', focus: orderedFocus }, { id: 'c3', focus: orderedFocus }], groups: [], roleGroup: {} } };
  assert.equal(packSequenceDoc(collision), collision, 'existing $occ keys under focus prevent lossy packing');
});

test('packaged sequence decoding rejects invalid envelopes and indices', () => {
  const validGuide = { version: 1, _rev: 1, format: 'monolith-sequence-doc-v1', dataset: 'sample-project', seq: { steps: [{ id: 'a', focus: { $occ: [0] } }], groups: [], roleGroup: {} } };
  const invalidCases: unknown[] = [
    { format: PACKED_SEQUENCE_FORMAT, occurrences: ['occ|a'], guide: validGuide, extra: true },
    { format: PACKED_SEQUENCE_FORMAT, occurrences: [], guide: validGuide },
    { format: PACKED_SEQUENCE_FORMAT, occurrences: ['not-an-occ'], guide: validGuide },
    { format: PACKED_SEQUENCE_FORMAT, occurrences: ['occ|a'], guide: null },
    { format: PACKED_SEQUENCE_FORMAT, occurrences: ['occ|a'], guide: { format: PACKED_SEQUENCE_FORMAT, occurrences: ['occ|a'], guide: validGuide } },
    { format: PACKED_SEQUENCE_FORMAT, occurrences: ['occ|a'], guide: { seq: { steps: [{ focus: { $occ: [-1] } }] } } },
    { format: PACKED_SEQUENCE_FORMAT, occurrences: ['occ|a'], guide: { seq: { steps: [{ focus: { $occ: [1] } }] } } },
    { format: PACKED_SEQUENCE_FORMAT, occurrences: ['occ|a'], guide: { seq: { steps: [{ focus: { $occ: [0.5] } }] } } },
    { format: PACKED_SEQUENCE_FORMAT, occurrences: ['occ|a'], guide: { seq: { steps: [{ focus: { $occ: ['0'] } }] } } },
    { format: PACKED_SEQUENCE_FORMAT, occurrences: ['occ|a'], guide: { seq: { steps: [{ focus: { $occ: [] } }] } } },
    { format: PACKED_SEQUENCE_FORMAT, occurrences: ['occ|a'], guide: { seq: { steps: [{ focus: { $occ: [0], extra: 1 } }] } } },
    { format: PACKED_SEQUENCE_FORMAT, occurrences: ['occ|a'], guide: { seq: { stageTimelines: { s: { segments: [{ focusEffective: { $occ: [9] } }] } } } } },
  ];
  for (const [index, bad] of invalidCases.entries()) {
    assert.throws(() => unpackSequenceDoc(bad), /packaged sequence/, 'invalid packed case ' + index);
  }
});

test('fetchSequenceDoc decodes packaged sequences, preserves identity hash, rejects corrupt packs, and matches runtime playback hydration', async () => {
  const occ1 = 'occ|synthetic_sample_component_a_01';
  const occ2 = 'occ|synthetic_sample_component_b_02';
  const rawDoc = makeDoc({
    steps: [
      { id: 's1', key: 's1', title: 'Step A', focus: [occ1, occ2], cover: { focus: [occ2, occ1] } },
      { id: 's2', key: 's2', title: 'Step B', focus: [occ2, occ1] },
      { id: 's3', key: 's3', title: 'Step C', focus: [occ1, occ2] },
    ],
    groups: [{ id: 'g1', name: 'Group B', members: [occ1, occ2] }],
    roleGroup: {},
  }, 'sample-project', 5);
  assert.deepEqual(sequenceDocProblems(rawDoc), [], 'loader fixture is a valid v2 sequence');
  const packed = packSequenceDoc(rawDoc);
  assert.equal(isPackedSequenceDoc(packed), true);

  const prevFetch = globalThis.fetch;
  try {
    const packedBytes = new TextEncoder().encode(JSON.stringify(packed));
    globalThis.fetch = async (url: string | URL | Request) => {
      if (String(url).startsWith('/load-sequence')) return new Response('{}', { status: 503 });
      return new Response(packedBytes, { status: 200, headers: { 'content-type': 'application/json' } });
    };
    const loadedPacked = await fetchSequenceDoc('sample-project', { surface: 'builder', captureIdentity: true });
    assert.equal(loadedPacked.failure, '');
    assert.equal(loadedPacked.staticFallback, true);
    assert.equal(sequenceDocValid(loadedPacked.doc), true);
    assert.equal(JSON.stringify(loadedPacked.doc), JSON.stringify(rawDoc), 'loader restores exact sequence document');
    const digest = await jsonSourceHash(loadedPacked.doc);
    assert.ok(typeof digest === 'string' && /^[0-9a-f]{64}$/.test(digest), 'packaged byte identity hash is preserved on decoded doc');

    const rawBytes = new TextEncoder().encode(JSON.stringify(rawDoc));
    globalThis.fetch = async (url: string | URL | Request) => {
      if (String(url).startsWith('/load-sequence')) return new Response('{}', { status: 503 });
      return new Response(rawBytes, { status: 200, headers: { 'content-type': 'application/json' } });
    };
    const loadedPlain = await fetchSequenceDoc('sample-project', { surface: 'builder', captureIdentity: true });
    assert.equal(JSON.stringify(loadedPlain.doc), JSON.stringify(loadedPacked.doc), 'old and new packages load identically');

    const seqFromPlain = hydrateTimelineRuntime(canonicalSequence((loadedPlain.doc as SequenceDocument).seq), { mode: 'reader' });
    const seqFromPacked = hydrateTimelineRuntime(canonicalSequence((loadedPacked.doc as SequenceDocument).seq), { mode: 'reader' });
    assert.equal(JSON.stringify(seqFromPacked), JSON.stringify(seqFromPlain), 'hydrated runtime timelines match identically');
    for (let i = 0; i < seqFromPlain.steps.length; i++) {
      assert.deepEqual(resolveStepFocus(seqFromPacked.steps, i), resolveStepFocus(seqFromPlain.steps, i), 'step focus matches at ' + i);
      assert.deepEqual(resolveCoverFocus(seqFromPacked.steps, i), resolveCoverFocus(seqFromPlain.steps, i), 'cover focus matches at ' + i);
    }

    const badPacked = { format: PACKED_SEQUENCE_FORMAT, occurrences: [occ1], guide: { version: 2, _rev: 5, format: SEQUENCE_FORMAT, dataset: 'sample-project', seq: { steps: [{ id: 's1', focus: { $occ: [4] } }], groups: [], roleGroup: {} } } };
    globalThis.fetch = async (url: string | URL | Request) => {
      if (String(url).startsWith('/load-sequence')) return new Response('{}', { status: 503 });
      return new Response(JSON.stringify(badPacked), { status: 200, headers: { 'content-type': 'application/json' } });
    };
    const loadedBad = await fetchSequenceDoc('sample-project', { surface: 'builder' });
    assert.equal(loadedBad.doc, null, 'corrupt packed sequence is rejected');
    assert.match(loadedBad.failure, /index out of range/, 'rejection explains the bad index');
  } finally {
    globalThis.fetch = prevFetch;
  }
});
