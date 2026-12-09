// THE STANDS-FOR LINT: a narration duplicate teaches a twin the
// document installs later under no step of its own, so unless the pattern carries `standsFor` the
// Builder's stage tracker lists that twin's parts one by one instead of folding them under its cart.
// This is a WARNING with candidates, never a save refusal - an unannotated duplicate is readable,
// only wordier - so the check lives beside the doc rules rather than inside them. Its findings are
// sentences addressed to an author, and a public bundle ships string literals whole, so the Builder
// bundle refuses the module by name (pipeline/builder_deploy_policy.ts AUTHOR_ONLY_CORE_MODULES).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { narrationDuplicateSourceOccurrences, narrationDuplicateStandsForFindings } from './stands-for-lint.js';
import { at, must } from './checked.js';

// One stage that builds the RIGHT tensioner (two parts, in a cart) and then reveals a copy of it,
// and a later stage that installs the LEFT one - the twin the copy taught, in its own cart.
type TimelineSegment=import('./stage-timeline.js').TimelineSegment;
const step=(key: string,stageId: string)=>({key,id:key,stageId,group:stageId});
const segment=(stepKey: string,extra: Partial<TimelineSegment>={}): TimelineSegment=>({
  kind:'step',stepKey,durationMs:500,visibility:{reveal:[],hide:[]},tracks:[],behaviors:{},focusEffective:[],
  bridgeBefore:{kind:'bridge',durationMs:500,visibility:{reveal:[],hide:[]},tracks:[]},...extra,
});
const emptyState=(): import('./stage-timeline.js').TimelineState=>({visible:[],pose:{},rotation:{},rotationPivot:{}});
type FixtureSequence=NonNullable<Parameters<typeof narrationDuplicateStandsForFindings>[0]>;
// The stage_t narration duplicate of the fixture, read where a test expects it to be present.
const stageTDuplicate=(seq: FixtureSequence)=>at(must(must(must(seq.stageTimelines,'stage timelines').stage_t,'stage_t').narrationDuplicates,'narration duplicates'),0);

function fixture(): FixtureSequence{
  return {
    subassembly:'Fixture',unit:'mm',timelineVersion:1,
    steps:[step('t_s01','stage_t'),step('t_s02','stage_t'),step('x_s01','stage_x')],
    groups:[
      {id:'grp_right_body',name:'Tensioner body',members:['occ|right_body']},
      {id:'grp_right_screw',name:'Tensioner screw',members:['occ|right_screw']},
      {id:'grp_left_body',name:'Tensioner body',members:['occ|left_body']},
      {id:'grp_left_screw',name:'Tensioner screw',members:['occ|left_screw']},
    ],
    roleGroup:{},
    carts:[
      {id:'cart_right',label:'Right tensioner',history:[{step:'t_s01',add:['grp_right_body','grp_right_screw']}]},
      {id:'cart_left',label:'Left tensioner',history:[{step:'x_s01',add:['grp_left_body','grp_left_screw']}]},
    ],
    stageOrder:['stage_t','stage_x'],
    stageTimelines:{
      stage_t:{
        version:1,id:'stage_t',label:'Tensioners',initial:emptyState(),
        narrationDuplicates:[{id:'duplicate_1',sourceTarget:'set|cart_right',createdAtStepKey:'t_s02',copies:1,offset:[0,0,-50]}],
        segments:[
          segment('t_s01',{sets:[{id:'cart_right'}],visibility:{reveal:['set|cart_right'],hide:[]}}),
          segment('t_s02',{sets:[{id:'cart_right'}],bridgeBefore:{kind:'bridge',durationMs:500,visibility:{reveal:['tmpdup|duplicate_1'],hide:[]},tracks:[]}}),
        ],
      },
      stage_x:{
        version:1,id:'stage_x',label:'XY joints',initial:emptyState(),
        segments:[segment('x_s01',{sets:[{id:'cart_left'}],visibility:{reveal:['set|cart_left'],hide:[]}})],
      },
    },
  };
}

// The sources are read out of the document alone: a stable cart resolves to its atoms AT THE
// CREATION STEP, and each atom to its occurrences.
test('an unannotated duplicate is reported with its later same-size carts',()=>{
  const seq=fixture();
  assert.deepEqual(
    narrationDuplicateSourceOccurrences(seq,'stage_t',stageTDuplicate(seq)),
    ['occ|right_body','occ|right_screw'],
    'a set| source resolves to the cart occurrences the copy is rendered from');

  const findings=narrationDuplicateStandsForFindings(seq);
  assert.equal(findings.length,1,'a duplicate with no standsFor is reported once');
  assert.equal(at(findings,0).code,'duplicate-stands-for-missing');
  assert.equal(at(findings,0).stepKey,'t_s02','the finding names the creation step, not the stage');
  assert.equal(at(findings,0).sourceCount,2);
  assert.deepEqual(at(findings,0).candidates.map(entry=>entry.cartId),['cart_left'],
    'the candidates are the later carts of the same size - the source own cart is not one of them');
  assert.deepEqual(at(at(findings,0).candidates,0).occurrences,['occ|left_body','occ|left_screw'],
    'and they carry the occurrences to vet against the manifest');
  assert.match(at(findings,0).message,/Left tensioner/,'the message names the candidate so an author can act on it without a second lookup');
});

// Annotated: nothing to warn about.
test('an annotated duplicate is silent',()=>{
  const annotated=fixture();
  stageTDuplicate(annotated).standsFor=['occ|left_body','occ|left_screw'];
  assert.deepEqual(narrationDuplicateStandsForFindings(annotated),[],'a pattern that already names its twin is silent');
});

// A ONE-PART hologram is an aid (the temporary guide pushed out again), never a sub-assembly twin:
// it has no cart row to fold into, so it is never reported.
test('a one-part hologram is never reported',()=>{
  const guide=fixture();
  stageTDuplicate(guide).sourceTarget='occ|right_body';
  assert.deepEqual(narrationDuplicateStandsForFindings(guide),[],'a single-part duplicate wants no stands-for list');
});

// A cart of the wrong size is not a twin.
test('a cart of the wrong size is not a twin',()=>{
  const mismatched=fixture();
  at(at(must(mismatched.carts,'carts'),1).history,0).add=['grp_left_body'];
  assert.deepEqual(at(narrationDuplicateStandsForFindings(mismatched),0).candidates,[],
    'with no later cart of that size the finding still stands, with nothing to offer');
  assert.match(at(narrationDuplicateStandsForFindings(mismatched),0).message,/no later cart of that size/);
});

test('no sequence, no findings',()=>{
  assert.deepEqual(narrationDuplicateStandsForFindings(null),[],'no sequence, no findings');
});
