// Headless tests for variant-aware assembly-description variables.
// Run: node core/description-variables.test.ts from the Builder root.

import { test } from 'node:test';
import assert from 'node:assert/strict';

// Deliberately partial: the flag readers touch only `search` and `pathname`.
globalThis.location=(({search:'',pathname:'/studio.html'} as unknown) as Location);

const { setCursor }=await import('./state-cursor.js');
const { SEQUENCE_STATE, setSequence }=await import('./state-sequence.js');
const { MODEL_STATE, setModel }=await import('./state-model.js');
const { indexOccurrenceSlots }=await import('./instance.js');
const { resolveDescription }=await import('./description-variables.js');
const { must }=await import('./checked.js');

const step: import('./stage-timeline.js').TimelineStep={
  id:'secure-fans',
  start:{visible:[],pose:{}},
  finish:{visible:['s0','s1','s2','s3','s4','s5'],pose:{}}
};

test('group and counted variables resolve per variant',()=>{
  const seq: import('./stage-timeline.js').TimelineSequence={
    groups:[
      {id:'fan_screws',name:'Fan-to-duct screws',parent:null},
      {id:'empty_group',name:'Unused hardware',parent:null}
    ],
    roleGroup:{
      s0:'fan_screws',s1:'fan_screws',s2:'fan_screws',
      s3:'fan_screws',s4:'fan_screws',s5:'fan_screws'
    },
    steps:[step]
  };
  setCursor('cur', 0);
  setModel('BUILD', null);
  setModel('variants', [{vi:0,label:'0'},{vi:1,label:'1'}]);
  setSequence('SEQ', seq);
  setModel('registry', new Map([
    ['s0',{name:'M3x35_BHCS',members:new Set([0]),meshes:[]}],
    ['s1',{name:'M3x35 BHCS',members:new Set([0]),meshes:[]}],
    ['s2',{name:'M3x35 BHCS',members:new Set([0]),meshes:[]}],
    ['s3',{name:'M3x35 BHCS',members:new Set([0]),meshes:[]}],
    ['s4',{name:'M3x8 BHCS',members:new Set([1]),meshes:[]}],
    ['s5',{name:'M3x8 BHCS',members:new Set([1]),meshes:[]}]
  ]));

  assert.equal(
    resolveDescription('Install {{Fan-to-duct screws}}.',0,step),
    'Install M3x35 BHCS.',
    'existing group variable remains backward compatible'
  );
  assert.equal(
    resolveDescription('Install {{counted:moving}}.',0,step),
    'Install 4× M3x35 BHCS.',
    'generic counted moving-parts variable resolves the selected variant quantity and name'
  );
  assert.equal(
    resolveDescription('Install {{counted:moving}}.',1,step),
    'Install 2× M3x8 BHCS.',
    'generic counted moving-parts variable follows the selected variant'
  );
  assert.equal(
    resolveDescription('Install {{counted:Fan-to-duct screws}}.',0,step),
    'Install {{counted:Fan-to-duct screws}}.',
    'project-specific groups are not promoted to counted variable types'
  );
});

test('generic moving-parts variables follow the selected Builder configuration',()=>{
  // A whole BuildSpec: `keep` is the census this case turns on, and the
  // remaining required fields are the empty selection that goes with it.
  setModel('BUILD', {config:{},variants:new Set<number>(),vars:new Set<number>(),vkeys:[],rows:[],keep:new Set(['s0','s1'])});
  assert.equal(
    resolveDescription('Install {{counted:moving}}.',0,step),
    'Install 2\u00d7 M3x35 BHCS.',
    'generic moving-parts variables follow the selected Builder configuration'
  );
  setModel('BUILD', null);
});

test('counted variables count physical slots',()=>{
  const matrix=[1,0,0,0,0,1,0,0,0,0,1,0,0,0,0,1];
  const matrix2=matrix.slice(); matrix2[12]=20;
  const physicalStep={
    id:'install-through-screws',
    start:{visible:[],pose:{}},
    finish:{visible:['fixed-a','flying-a','fixed-b','flying-b'],pose:{}}
  };
  must(SEQUENCE_STATE.SEQ,'the sequence the first test set').steps=[physicalStep];
  setModel('registry', new Map([
    ['fixed-a',{name:'M3x40 BHCS',geomId:'m3x40',m:matrix,members:new Set([0]),meshes:[]}],
    ['flying-a',{name:'M3x40 BHCS',geomId:'m3x40',m:matrix.slice(),members:new Set([0]),meshes:[]}],
    ['fixed-b',{name:'M3x40 BHCS',geomId:'m3x40',m:matrix2,members:new Set([0]),meshes:[]}],
    ['flying-b',{name:'M3x40 BHCS',geomId:'m3x40',m:matrix2.slice(),members:new Set([0]),meshes:[]}],
  ]));
  indexOccurrenceSlots(MODEL_STATE.registry);
  assert.equal(
    resolveDescription('Install {{counted:moving}}.',0,physicalStep),
    'Install 2× M3x40 BHCS.',
    'counted description variables count physical slots rather than overlapping source alternatives'
  );
});
