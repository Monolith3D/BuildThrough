// Decision-tree exclusion semantics: every bound occurrence is decided by the
// matrix; losing-row bindings are excluded, winner-shared bindings survive,
// unbound occurrences stay neutral, and a zero-winner section excludes its
// bindings (authored-empty, e.g. motorless mounts under AWD).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { at, must } from './checked.js';
// The Builder modules import 'three' by its bare name: Node resolves it to the Builder's own copy.

// Deliberately partial: the module-load path touches only these.
globalThis.window=((globalThis as unknown) as Window & typeof globalThis);
globalThis.location=(({search:'',pathname:'/builder.html',origin:'http://localhost'} as unknown) as Location);

const {setConfiguration}=await import('./state-configuration.js');
const {MATRIX_STATE,setMatrix}=await import('./state-matrix.js');
const {setModel}=await import('./state-model.js');
const {matrixExclusion,rowSelected}=await import('./matrix-selection.js');

const AXES=[
  {id:'drive',values:[{code:'2'},{code:'A'}]},
  {id:'frontpr',values:[{code:'Y'},{code:'N'}]}
];
const cfg={drive:'A',frontpr:'Y'};

test('row selection and matrix exclusion',()=>{
setMatrix('MAT', {
  version:1,
  sections:[],
  axes:AXES,
  rows:[
    {id:'r_ft',name:'motor mounts FT',section:'sec_m',cells:{frontpr:{Y:'need'}},occurrences:['ft_a','ft_b','shared_x']},
    {id:'r_np',name:'motor mounts NP',section:'sec_m',cells:{frontpr:{N:'need'}},occurrences:['np_a','np_b','shared_x']},
    {id:'r_ml',name:'motorless mounts',section:'sec_ml',cells:{drive:{'2':'need'}},occurrences:['ml_a']},
    {id:'opt',name:'Drive - AWD',section:'OPT',kind:'option',cells:{}}
  ]
});
setModel('registry', new Map());
setConfiguration('treeCfg', {});
setModel('variants', []);
setModel('VARIANT_INDEX', []);

assert.equal(rowSelected(at(must(MATRIX_STATE.MAT,'the loaded matrix').rows,0),cfg),true,'FT row wins for frontpr=Y');
assert.equal(rowSelected(at(must(MATRIX_STATE.MAT,'the loaded matrix').rows,1),cfg),false,'NP row loses for frontpr=Y');
assert.equal(rowSelected(at(must(MATRIX_STATE.MAT,'the loaded matrix').rows,2),cfg),false,'motorless loses for drive=A');

const exclusion=matrixExclusion(cfg);
assert.equal(exclusion.winnerRows,1,'one winner row');
assert.ok(exclusion.excludedOccurrenceIds.has('np_a'),'losing NP binding excluded');
assert.ok(exclusion.excludedOccurrenceIds.has('ml_a'),'zero-winner section binding excluded');
assert.ok(!exclusion.excludedOccurrenceIds.has('shared_x'),'winner-shared binding never excluded');
assert.ok(!exclusion.excludedOccurrenceIds.has('ft_a'),'winner binding never excluded');
});

// Resolve the real runtime dependencies through the same domain loader used
// by the authoring interpreter. Missing dependencies are test failures.
test('the build spec carries the exclusion',async()=>{
  const {buildSpecFromMatrix}=await import('./build-resolve.js');
  const spec=buildSpecFromMatrix(cfg);
  assert.ok(spec,'spec resolves');
  assert.ok(spec.exclude,'spec carries exclude set');
  assert.ok(spec.exclude.has('occ|np_a'),'spec excludes losing binding as occ key');
  assert.ok(!spec.exclude.has('occ|shared_x'),'spec never excludes winner-shared binding');
  assert.equal(must(spec.census,'spec census').selected,3,'census counts winner bindings');
  assert.equal(must(spec.census,'spec census').excluded,3,'census counts excluded bindings');
  const {inBuildFor}=await import('./sequence.js');
  const active={keep:must(spec.keep,'spec keep census'),exclude:spec.exclude};
  assert.equal(inBuildFor('occ|np_a',active),false,'excluded key is out of build');
  assert.equal(inBuildFor('occ|ft_a',active),true,'winner key is in build');
  assert.equal(inBuildFor('occ|neutral_unbound',active),true,'unbound key stays neutral (keep is a census, not a whole-build test)');
});
