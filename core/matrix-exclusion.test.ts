// Decision-tree exclusion semantics: every bound occurrence is decided by the
// matrix; losing-row bindings are excluded, winner-shared bindings survive,
// unbound occurrences stay neutral, and a zero-winner section excludes its
// bindings (authored-empty, e.g. motorless mounts under AWD).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { at, must } from './checked.ts';
// The Builder modules import 'three' by its bare name: Node resolves it to the Builder's own copy.

// Deliberately partial: the module-load path touches only these.
globalThis.window=((globalThis as unknown) as Window & typeof globalThis);
globalThis.location=(({search:'',pathname:'/builder.html',origin:'http://localhost'} as unknown) as Location);

const {setConfiguration}=await import('./state-configuration.ts');
const {MATRIX_STATE,setMatrix}=await import('./state-matrix.ts');
const {setModel}=await import('./state-model.ts');
const {rowSelected}=await import('./matrix-selection.ts');
const {partsLeftOut}=await import('./matrix-selection-domain.ts');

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

assert.equal(rowSelected(at(must(MATRIX_STATE.MAT,'the loaded matrix').rows,0),cfg),true,'FT row wins for frontpr=Y');
assert.equal(rowSelected(at(must(MATRIX_STATE.MAT,'the loaded matrix').rows,1),cfg),false,'NP row loses for frontpr=Y');
assert.equal(rowSelected(at(must(MATRIX_STATE.MAT,'the loaded matrix').rows,2),cfg),false,'motorless loses for drive=A');

assert.deepEqual([...partsLeftOut(MATRIX_STATE.MAT,cfg)],['np_a','np_b','ml_a'],'only parts no chosen row names');
});

// Resolve the real runtime dependencies through the same domain loader used
// by the authoring interpreter. Missing dependencies are test failures.
test('the build spec carries the exclusion',async()=>{
  const {buildSpecFromMatrix}=await import('./build-resolve.ts');
  const spec=buildSpecFromMatrix(cfg);
  assert.ok(spec,'spec resolves');
  assert.deepEqual([...spec.out],['occ|np_a','occ|np_b','occ|ml_a']);
  const {buildHas}=await import('./in-build.ts');
  assert.equal(buildHas(spec,'occ|np_a'),false,'excluded key is out of build');
  assert.equal(buildHas(spec,'occ|ft_a'),true,'winner key is in build');
  assert.equal(buildHas(spec,'occ|neutral_unbound'),true,'a part no row names stays');
});
