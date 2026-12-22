import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as domain from './matrix-selection-domain.js';
import { at } from './checked.js';

test('a cell is selected by its acceptance rules', () => {
  // These are acceptance rules, including incomplete choices, not an alternate
  // implementation used as its own oracle.
  for(const [marks,choice,selected] of [
    [undefined,undefined,true],[{},'unknown',true],
    [{A:'need'},'A',true],[{A:'need'},'B',false],[{A:'need'},undefined,false],
    [{A:'need',B:'need'},'B',true],[{A:'need',B:'out'},'B',false],
    [{A:'out'},'A',false],[{A:'out'},'B',true],[{A:'out'},undefined,true],
    [{A:''},'A',true],[{A:'unrecognized'},'A',true],
    [{'':'need'},'',true],[{'':'need'},undefined,false],
    [{'undefined':'out'},undefined,true],
  ] as [Record<string,string>|undefined,string|undefined,boolean][]) assert.equal(domain.cellSelected(marks,choice),selected,JSON.stringify([marks,choice]));
});

const axes=[{id:'drive'},{id:'mount'}];
const matrix={axes,rows:[
  {id:'winner',section:'mounts',cells:{mount:{A:'need'}},occurrences:[' a ','shared','a','']},
  {id:'loser',section:'mounts',cells:{mount:{B:'need'}},occurrences:['b','shared']},
  {id:'empty-section',section:'motorless',cells:{drive:{'2':'need'}},occurrences:['motorless']},
  {id:'unbound-loser',section:'other',cells:{mount:{B:'need'}}},
  {id:'independent',cells:{},occurrences:['independent']},
  {id:'option',kind:'option',cells:{},occurrences:['option-only']},
]};
const config={drive:'A',mount:'A'};
// The exclusion the pure domain computes, compared with the UI adapter's later.
let excluded: ReturnType<typeof domain.matrixExclusion>;
test('the pure domain selects rows, occurrences and exclusions', () => {
  const before=JSON.stringify({matrix,config});
  assert.deepEqual(domain.selectedMatrixRows(matrix,config).map(row=>row.id),['winner','independent']);
  assert.deepEqual([...domain.selectedOccurrenceIds(matrix,config)],['a','shared','independent']);
  excluded=domain.matrixExclusion(matrix,config);
  assert.deepEqual([...excluded.excludedOccurrenceIds],['b','motorless']);
  assert.deepEqual([...excluded.decidedSections],['mounts','']);
  assert.equal(excluded.winnerRows,2);
  assert.equal(excluded.losingBoundRows,2);
  assert.equal(domain.rowRuledOut(axes,at(matrix.rows,1),config),false,'missing a need is not an explicit out');
  assert.equal(domain.rowRuledOut(axes,{cells:{drive:{A:'out'}}},config),true);
  assert.equal(domain.rowSelected(axes,{cells:{retired:{X:'need'}}},config),true,'row cells outside declared axes do not gate a row');
  assert.equal(domain.cellsSelected({retired:{X:'need'}},config),false,'descriptor cells judge every named axis');
  assert.equal(domain.cellsSelected({count:{'2':'need'}},{count:2}),true,'descriptor values retain string coercion');
  assert.equal(domain.cellsSelected({missing:{'':'need'}},{}),true,'missing descriptor choice keeps its empty-string meaning');
  assert.equal(domain.cellsSelected({kind:Object.assign(Object.create({A:'out'}) as Record<string,string>,{})},{kind:'A'}),false,'descriptor veto lookup preserves inherited marks');
  assert.equal(JSON.stringify({matrix,config}),before,'selection leaves caller inputs unchanged');
  assert.deepEqual(domain.selectedMatrixRows(null,{}),[]);
  assert.deepEqual([...domain.selectedOccurrenceIds(undefined,{})],[]);
  assert.deepEqual(domain.matrixExclusion(null,{}),{excludedOccurrenceIds:new Set(),decidedSections:new Set(),winnerRows:0,losingBoundRows:0});
  assert.deepEqual(domain.selectedMatrixRows({axes:[],rows:[{id:'neutral'}]},{}),[{id:'neutral'}]);
  // Malformed on purpose: the domain must refuse axes that are not an array.
  const malformed={axes:null,rows:[{}]} as unknown as Parameters<typeof domain.selectedMatrixRows>[0];
  assert.throws(()=>domain.selectedMatrixRows(malformed,{}),TypeError,'malformed axes are not silently accepted');
});

test('the UI adapter is a live view over the pure domain', async () => {
  // The UI adapter is a live view; the pure domain and cart model must remain
  // usable with another matrix even if the UI session is unavailable.
  const {setConfiguration}=await import('./state-configuration.js');
  const {MATRIX_STATE,setMatrix}=await import('./state-matrix.js');
  const ui=await import('./matrix-selection.js');
  setMatrix('MAT', matrix as unknown as typeof MATRIX_STATE.MAT);setConfiguration('treeCfg', config);   // no version or sections: selection reads axes and rows
  assert.deepEqual(ui.selectedMatrixRows(),domain.selectedMatrixRows(matrix,config));
  assert.deepEqual(ui.selectedOccurrenceIds(),domain.selectedOccurrenceIds(matrix,config));
  assert.deepEqual(ui.matrixExclusion(),excluded);
  setMatrix('MAT', null);
  assert.equal(ui.rowSelected(at(matrix.rows,0),config),false);
  assert.deepEqual(ui.selectedMatrixRows(),[]);
  Object.defineProperty(MATRIX_STATE,'MAT',{configurable:true,get(){throw new Error('domain accessed UI matrix');}});
  assert.deepEqual(domain.matrixExclusion(matrix,config),excluded);
  Reflect.deleteProperty(MATRIX_STATE,'MAT');
});
