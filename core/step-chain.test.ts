// Step chains: the head/follower model the Builder folds into one displayed
// step (core/step-chain.ts).
// Run from the repo root: node core/step-chain.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { ChainStep } from './step-chain.js';
import { at } from './checked.js';

const {
  stepContinues, chainHeadIndex, chainMemberIndexes,
  displayedStepIndexes, displayedIndexOf, chainSuccessorIndex, chainPredecessorIndex, chainLastMemberIndex, chainCameraIndex,
  stepChainErrors, stepChainAdmissionErrors
}=await import('./step-chain.js');

const S='stage_a', T='stage_b';
// s0 plain | s1 head + s2,s3 followers (three-leg chain) | s4 head + s5 follower
// | s6 plain, first step of a second stage
const steps=[
  {key:'s0', stageId:S},
  {key:'s1', stageId:S},
  {key:'s2', stageId:S, continues:true},
  {key:'s3', stageId:S, continues:true},
  {key:'s4', stageId:S},
  {key:'s5', stageId:S, continues:true},
  {key:'s6', stageId:T}
];
const all=()=>true;

// ── the opt-in ───────────────────────────────────────────────────────────────
test('the opt-in', () => {
  assert.equal(stepContinues(steps[2]),true,'a follower declares itself');
  assert.equal(stepContinues(steps[1]),false,'a head does not');
  assert.equal(stepContinues({continues:'true'}),false,'only the boolean true counts');
  assert.equal(stepContinues({continues:1}),false,'a truthy value is not the opt-in');
  assert.equal(stepContinues(null),false,'a missing step is not a follower');
});

// ── membership ───────────────────────────────────────────────────────────────
test('membership', () => {
  assert.equal(chainHeadIndex(steps,0),0,'a plain step is its own chain');
  assert.equal(chainHeadIndex(steps,3),1,'the last follower resolves to the head');
  assert.equal(chainHeadIndex(steps,1),1,'a head resolves to itself');
  assert.equal(chainHeadIndex(steps,5),4,'the second chain resolves to its own head');
  assert.deepEqual(chainMemberIndexes(steps,1),[1,2,3],'head first, in document order');
  assert.deepEqual(chainMemberIndexes(steps,3),[1,2,3],'any member names the whole chain');
  assert.deepEqual(chainMemberIndexes(steps,0),[0],'a plain step is the one-member chain');
  assert.deepEqual(chainMemberIndexes(steps,4),[4,5]);

  // A chain cannot cross a stage boundary: a `continues` whose predecessor is in
  // another stage is not linked, so the runtime degrades to plain steps.
  const crossing=[{key:'a',stageId:S},{key:'b',stageId:T,continues:true}];
  assert.equal(chainHeadIndex(crossing,1),1,'a cross-stage link is not a chain at runtime');
  assert.deepEqual(chainMemberIndexes(crossing,0),[0]);
});

// ── displayed steps ──────────────────────────────────────────────────────────
test('displayed steps', () => {
  const admittedAll=[0,1,2,3,4,5,6];
  assert.deepEqual(displayedStepIndexes(steps,admittedAll),[0,1,4,6],'one entry per chain');
  assert.deepEqual(displayedStepIndexes(steps,[0,6]),[0,6],'plain steps are unchanged');
  // A build that drops a middle follower still shows one step.
  assert.deepEqual(displayedStepIndexes(steps,[1,3]),[1],'a skipped middle follower stays folded');
  // A build that drops the HEAD cannot lose the step: the follower displays itself.
  assert.deepEqual(displayedStepIndexes(steps,[2,3]),[2],'an orphaned follower keeps a displayed entry');
  assert.deepEqual(displayedStepIndexes(steps,[]),[]);

  const shown=new Set([0,1,4,6]);
  assert.equal(displayedIndexOf(steps,3,i=>shown.has(i)),1,'a follower is shown by its head');
  assert.equal(displayedIndexOf(steps,4,i=>shown.has(i)),4,'a head shows itself');
  assert.equal(displayedIndexOf(steps,3,i=>i===3),3,'with no admitted head above it, it shows itself');
});

// ── the transport walk ───────────────────────────────────────────────────────
test('the transport walk', () => {
  assert.equal(chainSuccessorIndex(steps,1,all),2);
  assert.equal(chainSuccessorIndex(steps,2,all),3);
  assert.equal(chainSuccessorIndex(steps,3,all),null,'the last member ends the chain');
  assert.equal(chainSuccessorIndex(steps,0,all),null,'a plain step never continues');
  assert.equal(chainSuccessorIndex(steps,5,all),null);
  // Members a build does not admit are skipped inside the chain.
  const skipsMiddle=(i:number)=>i!==2;
  assert.equal(chainSuccessorIndex(steps,1,skipsMiddle),3,'an unadmitted follower is skipped, not an end');
  assert.equal(chainLastMemberIndex(steps,1,all),3,'a chain rests on its last member');
  assert.equal(chainLastMemberIndex(steps,3,all),3);
  assert.equal(chainLastMemberIndex(steps,1,skipsMiddle),3);
  assert.equal(chainLastMemberIndex(steps,1,i=>i!==3),2,'and on the last one the build admits');
  assert.equal(chainLastMemberIndex(steps,0,all),0,'a plain step rests on itself');

  // Rewind is the exact mirror: Previous walks the
  // members in reverse, last follower first and head last, and stops at the head
  // so the chain comes to rest on the pose before it.
  assert.equal(chainPredecessorIndex(steps,3,all),2);
  assert.equal(chainPredecessorIndex(steps,2,all),1);
  assert.equal(chainPredecessorIndex(steps,1,all),null,'the head ends the rewind');
  assert.equal(chainPredecessorIndex(steps,0,all),null,'a plain step never rewinds into another');
  assert.equal(chainPredecessorIndex(steps,5,all),4);
  assert.equal(chainPredecessorIndex(steps,6,all),null,'a chain does not reach across a stage boundary');
  // Members a build does not admit are skipped going back too.
  assert.equal(chainPredecessorIndex(steps,3,skipsMiddle),1,'an unadmitted follower is skipped, not an end');
  assert.equal(chainPredecessorIndex(steps,3,i=>i!==1&&i!==2),null,'with no admitted member above it the rewind ends');
  // Forward and backward are inverses across the whole chain.
  for(const admits of [all,skipsMiddle]){
    let at=chainHeadIndex(steps,1);
    const forward=[at];
    for(let next=chainSuccessorIndex(steps,at,admits);next!=null;next=chainSuccessorIndex(steps,at=next,admits)) forward.push(next);
    const back=[at];
    for(let prev=chainPredecessorIndex(steps,at,admits);prev!=null;prev=chainPredecessorIndex(steps,at=prev,admits)) back.push(prev);
    assert.deepEqual(back,[...forward].reverse(),'the rewind visits exactly the members the forward walk did, in reverse');
  }
});

// ── the document rules ───────────────────────────────────────────────────────
test('the document rules', () => {
  assert.deepEqual(stepChainErrors(steps),[],'the well-formed document is clean');
  assert.deepEqual(stepChainErrors([{key:'a',stageId:S}]),[],'a document with no chains is clean');

  const errorsOf=(doc:readonly ChainStep[])=>stepChainErrors(doc);
  assert.match(at(errorsOf([{key:'a',stageId:S,continues:true}]),0),
    /has no step to continue/,'the first step of the document cannot continue anything');
  assert.match(at(errorsOf([{key:'a',stageId:S},{key:'b',stageId:T,continues:true}]),0),
    /cannot cross a stage boundary/,'a chain stops at the stage boundary');
  assert.match(at(errorsOf([{key:'a',stageId:S},{key:'b',stageId:S,continues:false}]),0),
    /must be true when present/,'false is not a way to say "plain step"');
  assert.match(at(errorsOf([{key:'a',stageId:S},{key:'b',stageId:S,continues:'yes'}]),0),
    /must be true when present/);
  assert.match(at(errorsOf([{key:'a',stageId:S},{key:'b',stageId:S,continues:true,isStageThumbnail:true}]),0),
    /only its head may be the stage cover/,'a follower is not a displayed step, so it cannot be a cover');
  assert.deepEqual(errorsOf([{key:'a',stageId:S,isStageThumbnail:true},{key:'b',stageId:S,continues:true}]),[],
    'the head of a chain may be the stage cover');
  assert.equal(errorsOf([{key:'a',stageId:S,continues:true}]).length,1,'one error per offending step');
});

// ── the build-dependent rule ─────────────────────────────────────────────────
test('the build-dependent rule', () => {
  assert.deepEqual(stepChainAdmissionErrors(steps,all),[],'every follower has an admitted head');
  assert.deepEqual(stepChainAdmissionErrors(steps,i=>i!==2),[],'skipping a middle follower is legal');
  // One finding per broken chain, not per follower: the first admitted member
  // is the one the reader would be shown without the head that names it, and the
  // members behind it fold under that one exactly as displayedStepIndexes does.
  const orphans=stepChainAdmissionErrors(steps,i=>i===2||i===3);
  assert.deepEqual(orphans.map(item=>item.key),['s2'],'a follower without its head is reported');
  assert.equal(at(orphans,0).headKey,'s1','the report names the head the build refused');
  assert.equal(at(orphans,0).headIndex,1);
  assert.deepEqual(stepChainAdmissionErrors(steps,i=>i===1||i===3),[],'a head two members up still covers');
});

test('a follower without a camera shows the frame of the chain member that last had one', ()=>{
  const all=()=>true;
  // A plain step, then a chain: its head, a follower without a camera, one that names its own aim, and one more without.
  const steps=[{stageId:'s'},{stageId:'s',views:{0:{r:[0,0,0,1]}}},{stageId:'s',continues:true},{stageId:'s',continues:true,focus:[]},{stageId:'s',continues:true}];
  assert.equal(chainCameraIndex(steps,2,all),1,'the follower keeps the frame its head was entered with');
  assert.equal(chainCameraIndex(steps,3,all),3,'a member that names an aim, even an empty one, frames itself');
  assert.equal(chainCameraIndex(steps,4,all),3,'and the follower after it keeps that frame');
  assert.equal(chainCameraIndex(steps,4,i=>i!==3),1,'a member the build does not admit holds no frame');
  assert.equal(chainCameraIndex(steps,1,all),1);
  assert.equal(chainCameraIndex(steps,0,all),0,'a plain step without a camera frames itself: it is fitted when landed on');
  // A head without a camera of its own is still where the chain was entered and fitted.
  assert.equal(chainCameraIndex([{stageId:'s'},{stageId:'s',continues:true}],1,all),0);
});
