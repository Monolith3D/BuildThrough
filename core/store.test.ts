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
const { GUIDE_STATE, setGuide } = await import('./state-guide.js');
const { guideOf, openTestGuide } = await import('./guide.support.ts');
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
const { memberSlot } = await import('./member-slots.js');
const { datasetRow } = await import('./state-doubles.support.ts');
const { setProject } = await import('./state-project.js');
const { cfgCode } = await import('./util.js');
// One stage of test pages: its name, how many pages, and the part prefix (the name when absent).
type StageSpec=[group: string, n: number, prefix?: string];

const eq=(actual: unknown, expected: unknown, msg: string)=>assert.equal(JSON.stringify(actual), JSON.stringify(expected), msg);

const testGuide=(specs: StageSpec[],rev=0)=>guideOf(specs.flatMap(([stage, n, prefix=stage.toLowerCase()])=>Array.from({length:n}, (_,i)=>
  ({stage, id:`${stage}_${i}`, opens:[`${prefix}:${i ? i-1 : 'base'}`], shows:[`${prefix}:${i}`]}))), {rev});

function setCurrentBuild(code: string, specs: StageSpec[], store: unknown){
  setMatrix('MAT', {version:1,sections:[],axes:[{id:'family',values:[]},{id:'mode',values:[]}],rows:[]});
  setConfiguration('cfgSize', null);
  const [family, mode]=code.split('-');
  setConfiguration('treeCfg', {family:must(family,'the family code'), mode:must(mode,'the mode code')});
  openTestGuide(testGuide(specs));
  localStorage.clear();
  if(store) localStorage.setItem(PROG_KEY, JSON.stringify(store));
}

function fpFor(specs: StageSpec[], stage: string){
  const { GUIDE }=GUIDE_STATE;
  openTestGuide(testGuide(specs));
  const { fp }=must(liveGroups()[stage],'the live stage '+stage);
  openTestGuide(GUIDE);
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

test('a stage starts again when its pages or their parts change, and not when another stage does',()=>{
  const now=fpFor([['Frame',2,'a'],['Panel',2,'b']],'Frame');
  eq(fpFor([['Frame',2,'a'],['Panel',3,'c']],'Frame'), now, 'another stage may change');
  assert.notEqual(fpFor([['Frame',3,'a'],['Panel',2,'b']],'Frame'), now, 'a page more');
  assert.notEqual(fpFor([['Frame',2,'d'],['Panel',2,'b']],'Frame'), now, 'other parts on the same pages');
  setCurrentBuild('alpha-fast', [['Frame',2,'d']], {v:2,builds:{'ALPHA-FAST':{tot:2,ts:1,groups:{Frame:{n:2,r:1,fp:now}}}}});
  eq(progForBuild().groups, {}, 'the changed stage starts again');
});

test('progress counts only the pages of the build',()=>{
  openTestGuide(guideOf([{stage:'Core',id:'core_1',shows:['keep']},{stage:'Core',id:'core_2',opens:['keep'],shows:['keep','drop']},{stage:'Other',id:'other_1',shows:['drop']}]), key=>key==='keep');
  eq(counts(liveGroups()), {Core:{n:1}}, 'pages and stages the build does not have are gone');
  assert.equal(liveGroups(), liveGroups(), 'an open guide is read once');
});

test('saved progress belongs to the revision of the guide it was made with',()=>{
  const progress={v:3,stamp:{rev:32,bundle:BUNDLE_VERSION},builds:{'alpha-fast':{tot:2,ts:1,groups:{Frame:{n:2,r:1}}}}};
  setCurrentBuild('alpha-slow',[],progress);
  setGuide('GUIDE', testGuide([],32));
  eq(progressForCode('alpha-fast'),true,'the same guide keeps it');
  eq(progressSwitchImpact().total,1,'switch confirmation retains its progress count');
  setGuide('GUIDE', testGuide([],33));
  eq(progressForCode('alpha-fast'),false,'a newer guide rejects stale progress');
  eq(JSON.parse(must(localStorage.getItem(PROG_KEY),'the saved progress')),progress,'reading progress never rewrites the saved record');
});

test('two projects with no options never read each other\'s progress',()=>{
  setMatrix('MAT', {version:1,sections:[],axes:[],rows:[]});
  setConfiguration('cfgSize', null);
  setConfiguration('treeCfg', {});
  openTestGuide(testGuide([['Assembly',4,'assembly']]));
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

test('every guide of one combined build keeps its own progress, and another configuration clears them all', () => {
  localStorage.clear();
  const matrix = (code: string) => ({ version: 1, sections: [], axes: [{ id: 'size', label: 'Size', values: ['S', code].map(value => ({ code: value, label: value })) }], rows: [] });
  const guides = { desk: testGuide([['Assembly', 4, 'desk']], 3), lamp: testGuide([['Assembly', 6, 'lamp']], 9) };
  setMatrix('MAT', { ...matrix('L'), axes: [], combination: { members: Object.keys(guides).map(id => ({ id, label: id, matrix: matrix('L') })), pairs: [], field: name => name } });
  setProject('SLOTS', Object.entries(guides).map(([id, guide]) => ({ ...memberSlot(id, datasetRow({ id })), guide })));
  setConfiguration('treeCfg', { 'desk.size': 'S', 'lamp.size': 'S' });
  const opened = Object.fromEntries(Object.entries(guides).map(([project, guide]) => {
    openTestGuide(guide);
    return [project, { project, open: GUIDE_STATE.OPEN }];
  })), open = (project: 'desk' | 'lamp') => {
    setProject('projKey', project);
    setProject('dsKey', project);
    openTestGuide(guides[project]);
  };
  for (const [project, reach] of [['desk', 2], ['lamp', 4]] as const) {
    open(project);
    setPlayer('builderPlayGroup', 'Assembly');
    setPlayer('builderPlayStart', 0);
    setPlayer('builderPlayEnd', 5);
    setPlayer('builderPlaySteps', [0, 1, 2, 3, 4, 5]);
    recordReach(reach);
  }
  eq(progForBuild().groups['Assembly']?.r, 4, 'the open guide');
  eq(progForBuild(must(opened['desk'], 'desk')).groups['Assembly']?.r, 2, 'the guide opened before it');
  eq(progressSwitchImpact().total, 0, 'nothing is lost in the same configuration');
  setConfiguration('treeCfg', { 'desk.size': 'L', 'lamp.size': 'S' });
  for (const project of ['desk', 'lamp'] as const) {
    open(project);
    eq(progressSwitchImpact().total, 2, `both guides are named with ${project} open`);
  }
  recordReach(1);
  switchProgressToCurrentBuild();
  for (const [project, reach] of [['desk', undefined], ['lamp', 1]] as const) {
    open(project);
    eq(progressSwitchImpact().total, 0, `${project} has nothing of the other configuration`);
    eq(progForBuild().groups['Assembly']?.r, reach, `${project} keeps what was built in this one`);
  }
  setProject('SLOTS', []);
  setConfiguration('treeCfg', {});
  setProject('projKey', '');
  setProject('dsKey', null);
  openTestGuide(testGuide([]));
  setMatrix('MAT', { version: 1, sections: [], axes: [], rows: [] });
  setPlayer('builderPlayGroup', null);
  setPlayer('builderPlayStart', null);
  setPlayer('builderPlayEnd', null);
  setPlayer('builderPlaySteps', []);
  localStorage.clear();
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
