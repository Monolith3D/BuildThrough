// Headless tests for progress switching in core/store.js.
// Run: node core/store.test.ts from the Builder root.

import { test } from 'node:test';
import assert from 'node:assert/strict';

// Deliberately partial: the flag readers touch only `search` and `pathname`,
// and the progress store only getItem/setItem/removeItem/clear.
globalThis.location = (({ search:'?builder=1', pathname:'/builder.html' } as unknown) as Location);
const _m: Map<string, string> = new Map();
globalThis.localStorage = (({
  _m,
  getItem(k: string){ return _m.has(k) ? _m.get(k) : null; },
  setItem(k: string,v: string){ _m.set(k, String(v)); },
  removeItem(k: string){ _m.delete(k); },
  clear(){ _m.clear(); }
} as unknown) as Storage);

const { PLAYER_STATE, setPlayer } = await import('./state-player.js');
const { setConfiguration } = await import('./state-configuration.js');
const { setMatrix } = await import('./state-matrix.js');
const { SEQUENCE_STATE, setSequence } = await import('./state-sequence.js');
// The loaded sequence, read where the test expects it present (the owner types it nullable).
const loadedSeq=()=>must(SEQUENCE_STATE.SEQ,'the loaded sequence');
const { MODEL_STATE, setModel } = await import('./state-model.js');
const { PROG_KEY, BUNDLE_VERSION } = await import('./progress-constants.js');
const {
  liveGroups,
  progForBuild,
  progressSwitchImpact,
  progressForCode,
  readStore,
  recordReach,
  resumeFrom,
  switchProgressToCurrentBuild
} = await import('./store.js');
const { must } = await import('./checked.js');
const { setProject } = await import('./state-project.js');
const { cfgCode } = await import('./util.js');
// One stage of test steps: its group, how many steps, and the key prefix (the group when absent).
type StepSpec=[group: string, n: number, prefix?: string];

const eq=(actual: unknown, expected: unknown, msg: string)=>assert.equal(JSON.stringify(actual), JSON.stringify(expected), msg);

function testSteps(specs: StepSpec[]): import('./stage-timeline.js').TimelineStep[]{
  return specs.flatMap(([group, n, prefix])=>Array.from({length:n}, (_,i)=>{
    const base=String(prefix||group).replace(/\s+/g,'_').toLowerCase();
    return {
      group,
      id:`${base}_${i}`,
      start:{visible:i ? [`${base}:${i-1}`] : [`${base}:base`]},
      finish:{visible:[`${base}:${i}`]}
    };
  }));
}

function setCurrentBuild(code: string, specs: StepSpec[], store: unknown){
  setMatrix('MAT', {version:1,sections:[],axes:[{id:'family',values:[]},{id:'mode',values:[]}],rows:[]});
  setConfiguration('cfgSize', null);
  const [family, mode]=code.split('-');
  setConfiguration('treeCfg', {family:must(family,'the family code'), mode:must(mode,'the mode code')});
  setSequence('SEQ', {steps:testSteps(specs),groups:[],roleGroup:{}});
  localStorage.clear();
  if(store) localStorage.setItem(PROG_KEY, JSON.stringify(store));
}

function fpFor(specs: StepSpec[], group: string){
  const oldSeq=SEQUENCE_STATE.SEQ;
  setSequence('SEQ', {steps:testSteps(specs),groups:[],roleGroup:{}});
  const fp=liveGroups()[group]&&must(liveGroups()[group],'the live group '+group).fp;
  setSequence('SEQ', oldSeq);
  return fp;
}

function counts(groups: ReturnType<typeof liveGroups>){
  const out: Record<string,{n:unknown}>={};
  Object.keys(groups).forEach(g=>{ out[g]={n:must(groups[g],'group '+g).n}; });
  return out;
}

test('switching clears the build being left, and nothing crosses',()=>{
  setCurrentBuild('alpha-fast', [['Frame',2,'frame'], ['Z joint',5,'z']], null);
  const live=liveGroups();
  localStorage.setItem(PROG_KEY, JSON.stringify({
    v:2,
    builds:{
      'beta-slow':{tot:9, ts:10, groups:{
        Frame:{n:4, r:2, fp:must(live['Frame'],'the live Frame group').fp},
        'Z joint':{n:5, r:1, fp:must(live['Z joint'],'the live Z joint group').fp},
        Removed:{n:2, r:1, fp:'removed'}
      }}
    }
  }));

  eq(counts(liveGroups()), {Frame:{n:2}, 'Z joint':{n:5}}, 'live groups from current sequence');
  eq(progressSwitchImpact(), {
    keys:['beta-slow'],
    total:3,
    groups:['Frame','Z joint','Removed']
  }, 'switch impact names every stage the build being left still holds');

  // One progress record for one configuration, and "Switch and clear" deletes
  // the old configuration's progress and starts the selected build. Nothing crosses - not even a
  // stage whose steps are identical in both configurations.
  switchProgressToCurrentBuild();
  eq(readStore().builds, {}, 'switch leaves no build behind, not even a visibility-compatible one');
  eq(progForBuild().groups, {}, 'the build just picked starts with no stage done');
  eq(progressSwitchImpact(), {keys:[], total:0, groups:[]}, 'nothing is left for the dialog to ask about again');
});

test('same-build legacy progress heals to the current visibility fingerprint',()=>{
  setCurrentBuild('alpha-fast', [['Frame',3,'frame']], {
    v:2,
    builds:{
      'ALPHA-FAST':{tot:3, ts:10, groups:{
        Frame:{n:null, r:-1}
      }}
    }
  });
  const live=liveGroups();
  eq(progForBuild().groups, {
    Frame:{n:3, r:2, fp:must(live['Frame'],'the live Frame group').fp}
  }, 'same-build legacy progress heals to the current visibility fingerprint');
});

test('cross-build legacy progress without a fingerprint is cleared on switch',()=>{
  setCurrentBuild('alpha-fast', [['Frame',3,'frame']], {
    v:2,
    builds:{
      'beta-slow':{tot:3, ts:10, groups:{
        Frame:{n:null, r:-1}
      }}
    }
  });
  eq(progressSwitchImpact(), {
    keys:['beta-slow'],
    total:1,
    groups:['Frame']
  }, 'cross-build legacy progress without a fingerprint still counts as progress to lose');
  switchProgressToCurrentBuild();
  eq(readStore().builds, {}, 'cross-build legacy progress without a fingerprint is cleared on switch');
});

test('a stage with changed visible subassemblies still counts as progress to lose',()=>{
  const printedFp=fpFor([['Frame',2,'printed']], 'Frame');
  setCurrentBuild('alpha-fast', [['Frame',2,'matte']], {
    v:2,
    builds:{
      'beta-slow':{tot:2, ts:10, groups:{
        Frame:{n:2, r:1, fp:printedFp}
      }}
    }
  });
  eq(progressSwitchImpact(), {
    keys:['beta-slow'],
    total:1,
    groups:['Frame']
  }, 'same stage name with changed visible subassemblies still counts as progress to lose');
  switchProgressToCurrentBuild();
  eq(readStore().builds, {}, 'same stage name with changed visible subassemblies is cleared on switch');
});

// A build the reader is still on keeps its progress: only leaving the configuration ends it. The
// current key is never part of the impact, so nothing asks and nothing is cleared behind their back.
test('the build being played is never counted as progress to lose',()=>{
  setCurrentBuild('alpha-fast', [['Frame',3,'frame']], {
    v:2,
    builds:{
      'ALPHA-FAST':{tot:3, ts:10, groups:{
        Frame:{n:3, r:1}
      }}
    }
  });
  eq(progressSwitchImpact(), {keys:[], total:0, groups:[]}, 'the build being played is never counted as progress to lose');
});

test('progress uses affecting-step positions',()=>{
  setCurrentBuild('alpha-fast', [['Assembly',8,'assembly']], null);
  setPlayer('builderPlayGroup', 'Assembly');
  setPlayer('builderPlayStart', 0);
  setPlayer('builderPlayEnd', 7);
  setPlayer('builderPlaySteps', [0,1,2,5]);
  recordReach(2);
  const node=must(must(readStore().builds['ALPHA-FAST'],'the ALPHA-FAST record').groups['Assembly'],'the Assembly node');
  eq({n:node.n,r:node.r}, {n:4,r:2}, 'progress uses affecting-step positions instead of raw sequence indices');
  eq(resumeFrom('Assembly',0,7,PLAYER_STATE.builderPlaySteps), 5, 'resume advances to the next affecting step');
  setPlayer('builderPlayGroup', null);
  setPlayer('builderPlayStart', null);
  setPlayer('builderPlayEnd', null);
  setPlayer('builderPlaySteps', []);
});

test('builder progress omits no-op and excluded-build steps',()=>{
  setSequence('SEQ', {
    roleGroup:{},
    groups:[],
    steps:[
      {group:'Core',id:'core_live',start:{visible:[],pose:{}},finish:{visible:['keep'],pose:{}}},
      {group:'Core',id:'core_noop',start:{visible:['keep'],pose:{}},finish:{visible:['keep'],pose:{}}},
      {group:'Excluded',id:'excluded_live',start:{visible:[],pose:{}},finish:{visible:['drop'],pose:{}}}
    ]
  });
  setModel('registry', new Map([
    ['keep',{meshes:[],members:new Set([0])}],
    ['drop',{meshes:[],members:new Set([1])}]
  ]));
  // A whole BuildSpec: `keep` is the census this case turns on.
  setModel('BUILD', {config:{},variants:new Set<number>(),vars:new Set<number>(),vkeys:[],rows:[],keep:new Set(['keep'])});
  eq(counts(liveGroups()), {Core:{n:1}}, 'builder progress omits no-op and excluded-build steps');
  let registryPasses=0;
  const registryForEach=MODEL_STATE.registry.forEach.bind(MODEL_STATE.registry);
  MODEL_STATE.registry.forEach=callback=>{ registryPasses++; registryForEach(callback); };
  setSequence('SEQ', {...loadedSeq(),steps:loadedSeq().steps.slice()});
  liveGroups();
  const warmedPasses=registryPasses;
  liveGroups();
  eq(registryPasses,warmedPasses,'unchanged Builder progress topology is reused instead of rescanning every occurrence');
  setModel('BUILD', null);
  setModel('registry', new Map());
});

test('compact Configure recognizes saved guide progress',()=>{
  const progress={v:3,stamp:{rev:32,bundle:BUNDLE_VERSION},builds:{'alpha-fast':{tot:2,ts:1,groups:{Frame:{n:2,r:1}}}}};
  setCurrentBuild('alpha-slow',[],progress);
  const sequence=SEQUENCE_STATE.SEQ;
  setSequence('SEQ', null);setSequence('SEQDOC', null);
  setSequence('CONFIGURE_SCENE', {format:'monolith-configure-scene-v1',version:1,dataset:'example',_rev:32,
    sourceHashes:{sequence:'0'.repeat(64),matrix:'1'.repeat(64),manifest:'2'.repeat(64)},
    stepCount:0,groups:[],roleGroup:{},objects:[],admission:{}});
  eq(progressForCode('alpha-fast'),true,'compact Configure recognizes saved guide progress before loading the guide');
  eq(progressSwitchImpact().total,1,'switch confirmation retains its progress count');
  setSequence('CONFIGURE_SCENE', {...must(SEQUENCE_STATE.CONFIGURE_SCENE,'the Configure scene'),_rev:33});
  eq(progressForCode('alpha-fast'),false,'a newer scene still rejects stale progress');
  setSequence('SEQDOC', {version:1,format:'monolith-sequence-v1',_rev:32,seq:must(sequence,'the configured sequence')});
  eq(progressForCode('alpha-fast'),true,'the loaded guide owns progress identity');
  eq(JSON.parse(must(localStorage.getItem(PROG_KEY),'the saved progress')),progress,'reading Configure progress never rewrites the saved record');
  setSequence('CONFIGURE_SCENE', null);setSequence('SEQDOC', null);
});

test('two projects with no options never read each other\'s progress',()=>{
  setMatrix('MAT', {version:1,sections:[],axes:[],rows:[]});
  setConfiguration('cfgSize', null);
  setConfiguration('treeCfg', {});
  setSequence('SEQ', {steps:testSteps([['Assembly',4,'assembly']]),groups:[],roleGroup:{}});
  localStorage.clear();
  eq(cfgCode(), 'ALL', 'both projects spell the same one-build code');
  setPlayer('builderPlayGroup', 'Assembly');
  setPlayer('builderPlayStart', 0);
  setPlayer('builderPlayEnd', 3);
  setPlayer('builderPlaySteps', [0,1,2,3]);
  setProject('dsKey', 'first-single');
  recordReach(2);
  eq(Object.keys(readStore().builds), ['first-single'], 'progress is saved under the project, not under ALL');
  eq(must(progForBuild().groups['Assembly'],'the first project progress').r, 2, 'the project reads its own place back');
  setProject('dsKey', 'second-single');
  eq(progForBuild().groups, {}, 'another project with the same code starts fresh');
  setProject('dsKey', null);
  setPlayer('builderPlayGroup', null);
  setPlayer('builderPlayStart', null);
  setPlayer('builderPlayEnd', null);
  setPlayer('builderPlaySteps', []);
});

test('progress follows a former name while codes and newer records stay intact', async () => {
  const { installProjectLinks } = await import('./project-links.js');
  installProjectLinks([{ project: 'a1', slug: 'desk', previousSlugs: ['table'] }]);
  try {
    const saved = { tot: 1, ts: 1, groups: { base: { n: 1, r: 0 } } };
    const builds = { table: saved, 'A-B': saved };
    localStorage.setItem(PROG_KEY, JSON.stringify({ v: 3, builds }));
    assert.deepEqual(readStore().builds, { a1: saved, 'A-B': saved });
    const newer = { ...saved, ts: 2 };
    localStorage.setItem(PROG_KEY, JSON.stringify({ v: 3, builds: { a1: newer, ...builds } }));
    assert.deepEqual(readStore().builds, { a1: newer, 'A-B': saved });
  } finally { installProjectLinks([]); }
});
