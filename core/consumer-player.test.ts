import { test } from 'node:test';
import assert from 'node:assert/strict';
import { must } from './checked.js';
globalThis.location=({search:'?builder=1',pathname:'/builder.html'}) as unknown as Location;
const {setCursor}=await import('./state-cursor.js');
const {SEQUENCE_STATE,setSequence,nextSeqRev}=await import('./state-sequence.js');
// The loaded sequence, read where the test expects it present (the owner types it nullable).
const loadedSeq=()=>must(SEQUENCE_STATE.SEQ,'the loaded sequence');
const {setModel}=await import('./state-model.js');
const {consumerStepTiming}=await import('./consumer-player.js');
test('bounded consumer step timing', ()=>{
setSequence('SEQ', {groups:[],roleGroup:{},steps:Array.from({length:12},(_,i)=>({
  id:'step-'+i,start:{visible:[],pose:{}},finish:{visible:[],pose:{}},
  anim:{duration:500+i},motion:{v:1,cells:{0:{span:500+i,dur:500+i,parts:{}}}}
}))});
setModel('registry', new Map()); setModel('BUILD', null); setModel('VIEW_BUILD', null); setCursor('previewVariant', 0);
setSequence('seqRev', 1);
const first=consumerStepTiming(0);
assert.equal(consumerStepTiming(0),first,'successive frames reuse their timing');
for(let i=1;i<8;i++) consumerStepTiming(i);
assert.equal(consumerStepTiming(0),first,'recently touched timing remains resident');
consumerStepTiming(8);
assert.equal(consumerStepTiming(0),first,'LRU hit protects active playback');
for(let i=1;i<12;i++) consumerStepTiming(i);
const revisited=consumerStepTiming(0);
assert.notEqual(revisited,first,'traversing the guide releases old timing snapshots');
assert.equal(revisited.dur,first.dur,'revisited timing is equivalent');
assert.deepEqual(revisited.S0,first.S0,'revisited start state is equivalent');
nextSeqRev();
assert.notEqual(consumerStepTiming(0),revisited,'sequence refresh still invalidates timing');
const before=consumerStepTiming(0);
loadedSeq().steps[0]={...loadedSeq().steps[0],id:'replacement'};
assert.notEqual(consumerStepTiming(0),before,'same index cannot reuse another step');
});
