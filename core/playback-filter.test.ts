import { test } from 'node:test';
import assert from 'node:assert/strict';
import { must } from './checked.js';

globalThis.location=({search:'',pathname:'/studio.html'}) as unknown as Location;

const {setSequence,nextSeqRev}=await import('./state-sequence.js');
const {MODEL_STATE,setModel}=await import('./state-model.js');
const {stepAffectsBuildVariants}=await import('./sequence.js');

const stepA={id:'a',start:{visible:['part-a'],pose:{'part-a':[0,0,10]}},finish:{visible:['part-a'],pose:{}}};
const stepB={id:'b',start:{visible:['part-b'],pose:{'part-b':[0,0,10]}},finish:{visible:['part-b'],pose:{}}};
const staticB={id:'static-b',isStageThumbnail:true,start:{visible:['part-b'],pose:{}},finish:{visible:['part-b'],pose:{}}};
test('View As keeps only the selected configuration',()=>{
  setModel('registry', new Map([
    ['part-a',{members:new Set([0]),meshes:[]}],
    ['part-b',{members:new Set([1]),meshes:[]}],
  ]));
  setModel('variants', [{vi:0,vkey:'a',label:'a'},{vi:1,vkey:'b',label:'b'}]);
  setSequence('SEQ', {steps:[stepA,stepB,staticB],groups:[],roleGroup:{}});
  setSequence('seqRev', 1);
  setModel('BUILD', null);
  // The View As build just set, read back from the model.
  const viewAs=()=>must(MODEL_STATE.VIEW_BUILD,'the View As build');
  setModel('VIEW_BUILD', {config:{drive:'a'},variants:new Set([0]),vars:new Set([0]),vkeys:['a'],rows:['a'],keep:new Set(['part-a'])});

  assert.equal(stepAffectsBuildVariants(stepA,viewAs().variants),true,'View As retains steps for the selected configuration');
  assert.equal(stepAffectsBuildVariants(stepB,viewAs().variants),false,'View As removes motion from other configurations');
  assert.equal(stepAffectsBuildVariants(staticB,viewAs().variants),false,'View As removes static review geometry from other configurations');

  setModel('VIEW_BUILD', {config:{drive:'b'},variants:new Set([1]),vars:new Set([1]),vkeys:['b'],rows:['b'],keep:new Set(['part-b'])});
  assert.equal(stepAffectsBuildVariants(stepA,viewAs().variants),false,'switching configuration removes the previous configuration');
  assert.equal(stepAffectsBuildVariants(stepB,viewAs().variants),true,'switching configuration retains its motion step');
  // staticB is stepB's stage cover and shows the same part standing still. Being
  // the cover is a presentation role and never admits a step, so it stays out even where its geometry is in the build.
  assert.equal(stepAffectsBuildVariants(staticB,viewAs().variants),false,'a configured static stage review is filtered out on its own lack of movement, not kept alive by being the cover');
});

test('View As uses the same occurrence-based build filtering as Configure',()=>{
  const occurrenceBuild={config:{drive:'a'},variants:new Set<number>(),vars:new Set<number>(),vkeys:['a'],rows:['a'],keep:new Set(['part-a'])};
  const configuredVariants=MODEL_STATE.variants.map(variant=>must(variant,'variant').vi);
  setModel('VIEW_BUILD', occurrenceBuild);
  const viewAsResults=[stepAffectsBuildVariants(stepA,configuredVariants),stepAffectsBuildVariants(stepB,configuredVariants),stepAffectsBuildVariants(staticB,configuredVariants)];
  setModel('VIEW_BUILD', null);
  setModel('BUILD', {...occurrenceBuild,variants:new Set<number>(),vars:new Set<number>(),keep:new Set(occurrenceBuild.keep)});
  nextSeqRev();
  const configureResults=[stepAffectsBuildVariants(stepA,configuredVariants),stepAffectsBuildVariants(stepB,configuredVariants),stepAffectsBuildVariants(staticB,configuredVariants)];
  assert.deepEqual(viewAsResults,configureResults,'View As uses the same occurrence-based build filtering as Configure');
  assert.deepEqual(viewAsResults,[true,false,false],'occurrence-based builds retain applicable steps without requiring legacy numeric variants');
});

test('normal Builder review remains a multi-configuration superset',()=>{
  setModel('BUILD', null);
  setModel('VIEW_BUILD', null);
  assert.equal(stepAffectsBuildVariants(stepA,MODEL_STATE.variants.map(variant=>must(variant,'variant').vi)),true,'normal Builder review keeps the first authored configuration');
  assert.equal(stepAffectsBuildVariants(stepB,MODEL_STATE.variants.map(variant=>must(variant,'variant').vi)),true,'normal Builder review remains a multi-configuration superset');
});
