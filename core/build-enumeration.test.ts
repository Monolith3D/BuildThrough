import { test } from 'node:test';
import assert from 'node:assert/strict';
import {matrixBuildConfigs,canonicalBuildConfig,buildConfigAllowed} from './build-lanes.js';
import type {BuildConfig,BuildMatrix} from './build-lanes.js';
import type {MatrixRow} from './matrix-selection-domain.js';
import { at } from './checked.js';

// Frozen enumeration procedure: compare complete objects and first-witness
// order, not just counts. Canonicalization remains the shared domain owner.
function previous(matrix:BuildMatrix|null){
  const axes=matrix&&Array.isArray(matrix.axes)?matrix.axes:[];
  if(!axes.length)return [];
  let configs:BuildConfig[]=[{}];
  axes.forEach(axis=>{
    const next:BuildConfig[]=[];
    configs.forEach(config=>(axis.values||[]).forEach(value=>next.push({...config,[axis.id]:value.code})));
    configs=next;
  });
  const unique=new Map<string,BuildConfig>();
  configs.forEach(config=>{
    const canonical=canonicalBuildConfig(matrix,config);
    if(!buildConfigAllowed(matrix,canonical))return;
    const key=axes.map(axis=>String(canonical[axis.id]||'')).join('|');
    if(!unique.has(key))unique.set(key,canonical);
  });
  return [...unique.values()];
}
const axis=(id:string)=>({id,values:[{code:'0'},{code:'1'}]});
const compare=(matrix:BuildMatrix|null)=>{
  const snapshot=structuredClone(matrix);
  assert.deepEqual(matrixBuildConfigs(matrix),previous(matrix));
  assert.deepEqual(matrix,snapshot,'enumeration does not mutate its matrix');
};

test('edge-case matrices enumerate as before', () => {
  for(const fixture of [null,{}, {axes:[]},{axes:[{id:'empty',values:[]},axis('b')]},
    {axes:[axis('a'),axis('a'),axis('b')]},
    {axes:[{id:'a',values:[{code:'x|y'},{code:'x'}]},axis('b')]},
    {axes:[axis('a'),axis('b')],rows:{}} as unknown as BuildMatrix,   // malformed on purpose: rows is not a list
    {axes:[{id:'a',values:[{code:''},{code:'1'},{code:'1'}]},axis('b')]},
    {axes:[axis('__proto__'),axis('b')]},
    {axes:[axis('1'),axis('x')],rows:[{kind:'option',optAxis:1,optCode:1,cells:{x:{'1':'out'}}}]} as unknown as BuildMatrix]) compare(fixture);   // the last is malformed on purpose: numeric option ids
});

// Rule groups interleave in the public axis order. Some raw choices become
// inactive placeholders; others are invalid. Joining group arrays directly
// would reorder the first witnesses and therefore cart-bitset indexes.
test('rule groups interleave in the public axis order', () => {
  compare({axes:['a','b','c','d'].map(axis),rows:[
    {kind:'option',optAxis:'a',optCode:'1',cells:{c:{'0':'out','1':'out'}}},
    {kind:'option',optAxis:'b',optCode:'0',cells:{d:{'0':'out'}}},
    {kind:'option',optAxis:'c',optCode:'0',cells:{a:{'1':'out'}}},
  ]});
});

test('random rule systems enumerate as before', () => {
  let seed=1234567;
  const random=(n:number)=>{seed=(Math.imul(seed,1664525)+1013904223)>>>0;return seed%n;};
  for(let trial=0;trial<250;trial++){
    const axes=Array.from({length:2+random(5)},(_,i)=>axis('a'+i)),rows:MatrixRow[]=[];
    for(const source of axes) for(const value of source.values){
      const cells:Record<string,Record<string,string>>={};
      for(const target of axes){
        // Alternate disconnected, cyclic and one-way rule systems.
        if(trial%3===0&&Number(source.id.slice(1))%2!==Number(target.id.slice(1))%2)continue;
        const marks:Record<string,string>={};
        for(const candidate of target.values)if(random(6)===0)marks[candidate.code]='out';
        if(Object.keys(marks).length)cells[target.id]=marks;
      }
      rows.push({kind:'option',optAxis:source.id,optCode:value.code,cells});
    }
    if(trial%7===0) rows.push({...at(rows,0),cells:{}}); // Last option row wins.
    compare({axes,rows});
  }
});

// 4^16 raw combinations, but only 2^16 distinct valid canonical builds.
// Each independent source rules out both target values. Keep a real sizeable
// result while proving temporary work does not expand the raw product.
test('a large product: only the distinct valid canonical builds', () => {
  const axes:ReturnType<typeof axis>[]=[],rows:MatrixRow[]=[];
  for(let i=0;i<16;i++){
    axes.push(axis('s'+i),axis('t'+i));
    for(const code of ['0','1'])rows.push({kind:'option',optAxis:'s'+i,optCode:code,cells:{['t'+i]:{'0':'out','1':'out'}}});
  }
  const many=matrixBuildConfigs({axes,rows});
  assert.deepEqual(matrixBuildConfigs({axes:[...axes,{id:'empty-last',values:[]}],rows}),[],
    'an empty final axis does not traverse the preceding product');
  assert.equal(many.length,65536);
  for(let i=0;i<many.length;i++)for(let j=0;j<16;j++){
    assert.equal(at(many,i)['s'+j],String((i>>>(15-j))&1));
    assert.equal(at(many,i)['t'+j],'0');
  }
  at(many,0).s0='edited';
  assert.equal(at(many,1).s0,'0','returned configurations remain independent');
});
