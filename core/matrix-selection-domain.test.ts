import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as domain from './matrix-selection-domain.js';
import { at, must } from './checked.js';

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
  {id:'winner',section:'mounts',cells:{mount:{A:'need'}},occurrences:[' a ','shared','a',''],smartObjects:['belt-a','belt-shared']},
  {id:'loser',section:'mounts',cells:{mount:{B:'need'}},occurrences:['b','shared'],smartObjects:['belt-b','belt-shared']},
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
  assert.deepEqual([...excluded.excludedSmartObjects],['belt-b'],'a drawn part follows its rows as an occurrence does');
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
  assert.deepEqual(domain.matrixExclusion(null,{}),{excludedOccurrenceIds:new Set(),excludedSmartObjects:new Set(),decidedSections:new Set(),winnerRows:0,losingBoundRows:0});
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
  const {cartBuildModelFromMatrix}=await import('./carts.js');
  const model=must(cartBuildModelFromMatrix({axes:[{id:'x',values:[{code:'A'},{code:'B'}]}],rows:[
    {cells:{x:{A:'need'}},occurrences:['only-a']},
    {cells:{x:{A:'out'}},occurrences:['only-b']},
    {cells:{x:{A:'need'}},occurrences:['shared']},
    {cells:{x:{B:'need'}},occurrences:['shared']},
  ]}),'cart build model');
  assert.equal(model.count,2);
  assert.deepEqual([...model.occurrence('only-a')],[1]);
  assert.deepEqual([...model.occurrence('only-b')],[2]);
  assert.deepEqual([...model.occurrence('shared')],[3],'shared winners are unioned');
  assert.deepEqual([...model.occurrence('unbound')],[3],'unbound occurrences stay neutral in all builds');
  Reflect.deleteProperty(MATRIX_STATE,'MAT');
});

test('the cart build model leaves out fields no part depends on', async () => {
  const {cartBuildModelFromMatrix}=await import('./carts.js');
  const axes=[{id:'x',values:[{code:'A'},{code:'B'}]},{id:'y',values:[{code:'P'},{code:'Q'},{code:'R'}]},{id:'z',values:[{code:'Y'},{code:'N'}]}];
  const parts=[{cells:{x:{A:'need'}},occurrences:['only-a']},{cells:{x:{B:'need'}},occurrences:['only-b']}];
  // y and z decide no part and no rule ties them to x: two builds, not twelve.
  const freeTree={axes,rows:[...parts,{kind:'option',optAxis:'z',optCode:'N',cells:{y:{R:'out'}}}]};
  assert.equal(must(cartBuildModelFromMatrix(freeTree),'whole model').count,10,'without the scopes nothing is left out');
  const free=must(cartBuildModelFromMatrix(freeTree,[]),'free model');
  assert.equal(free.count,2);
  assert.deepEqual([...free.occurrence('only-a')],[1]);
  assert.deepEqual([...must(free.scope,'scope')('build:A|P|Y')],[1],'a left-out position names a code some build takes');
  assert.deepEqual([...must(free.scope,'scope')('build:A|S|Y')],[0],'a code no build takes matches none');
  // A field a scope of the sequence names stays in, with the fields tied to it.
  assert.equal(must(cartBuildModelFromMatrix(freeTree,['build:|P']),'scoped model').count,10);
  assert.equal(must(cartBuildModelFromMatrix({axes,rows:parts},['build:||N']),'z only').count,4);
  // A rule that ties y to x keeps y, and z with it.
  const tied=must(cartBuildModelFromMatrix({axes,rows:[...parts,{kind:'option',optAxis:'y',optCode:'P',cells:{x:{B:'out'}}},{kind:'option',optAxis:'z',optCode:'N',cells:{y:{R:'out'}}}]},[]),'tied model');
  assert.equal(tied.count,8);
  const combined=must(cartBuildModelFromMatrix({
    axes:[{id:'with_part_a',tab:'part-a',values:[{code:'Y'},{code:'N'}]},...axes.map(axis=>({...axis,tab:axis.id==='x'?'part-a':'part-b'}))],
    tabs:[{id:'part-a',label:'Part A',include:'with_part_a',guide:true},{id:'part-b',label:'Part B'}],
    rows:[...parts,{kind:'option',optAxis:'z',optCode:'Y',when:{with_part_a:['Y']},cells:{x:{B:'out'}}}],
  },['build:B']),'combined guide model');
  assert.equal(combined.count,2);
  assert.deepEqual([...must(combined.scope,'scope')('build:B')],[2],'the cart scope still addresses the guide field');
  // The tab the tree marks as the guide tab decides, whatever its inclusion field is called.
  const renamed=must(cartBuildModelFromMatrix({
    axes:[{id:'with_other',tab:'part-a',values:[{code:'Y'},{code:'N'}]},...axes.map(axis=>({...axis,tab:axis.id==='x'?'part-a':'part-b'}))],
    tabs:[{id:'part-a',label:'Part A',include:'with_other',guide:true},{id:'part-b',label:'Part B'}],
    rows:[...parts,{kind:'option',optAxis:'z',optCode:'Y',when:{with_other:['Y']},cells:{x:{B:'out'}}}],
  },['build:B']),'renamed guide model');
  assert.equal(renamed.count,combined.count);
  assert.deepEqual([...must(renamed.scope,'scope')('build:B')],[...must(combined.scope,'scope')('build:B')]);
  // Without a guide tab every tab's choices count, as for a single tab without an inclusion field.
  const unmarked=must(cartBuildModelFromMatrix({axes:axes.map(axis=>({...axis,tab:'part-a'})),tabs:[{id:'part-a',label:'Part A'}],rows:parts},[]),'unmarked model');
  assert.equal(unmarked.count,must(cartBuildModelFromMatrix({axes,rows:parts},[]),'plain model').count);
});
