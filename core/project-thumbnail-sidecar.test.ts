// A project card's record: what it proves, and the card's address.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cardRecordProves, thumbnailUrl } from './project-thumbnail-sidecar.js';

const INPUTS='a'.repeat(64), IMAGE='b'.repeat(64);
const RECORD={dataset:'alpha', config:'FL-AWD', inputs:INPUTS, image:IMAGE, capturedAt:'2026-12-03T00:00:00Z'};

test('a record proves a card only for the inputs and the image it names', () => {
  assert.ok(cardRecordProves(RECORD, INPUTS, IMAGE));
  assert.ok(!cardRecordProves(RECORD, 'c'.repeat(64), IMAGE), 'other inputs: the geometry or the settings changed');
  assert.ok(!cardRecordProves(RECORD, INPUTS, 'c'.repeat(64)), 'another image: the picture was replaced');
  assert.ok(!cardRecordProves({rev:9, capturedAt:'2026-09-03T00:00:00Z', dataset:'alpha', config:'FL-AWD'}, INPUTS, IMAGE), 'a record that names no inputs proves nothing');
  assert.ok(!cardRecordProves(null, INPUTS, IMAGE), 'no record proves nothing');
  assert.ok(!cardRecordProves({...RECORD, inputs:'', image:''}, '', ''), 'empty hashes prove nothing');
});

test('the card address is keyed by the settings revision', () => {
  assert.equal(thumbnailUrl('variants/projects/alpha', 12), 'variants/projects/alpha/thumbnail.jpg?v=12');
  assert.equal(thumbnailUrl('variants/projects/alpha/', undefined), 'variants/projects/alpha/thumbnail.jpg?v=0', 'a base with a trailing slash is not doubled');
  const prevDoc=globalThis.document;
  globalThis.document=({
    documentElement:{dataset:{}},
    getElementById:(id:string)=>id==='builder-absent-files'?{textContent:JSON.stringify({version:1,files:['variants/projects/alpha/thumbnail.jpg']})}:null
  }) as unknown as Document;
  try{
    assert.equal(thumbnailUrl('variants/projects/alpha/', 12), '');
  }finally{globalThis.document=prevDoc;}
});
