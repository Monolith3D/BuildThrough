// Build-scoped runtime corrections for frame-owned occurrences (Y-carriage
// cutover prerequisites): visIn honors authored PROJECTED bCell tokens even
// when playback supplies the exact full-build token, and build-scoped timeline
// targets (`occ#build:...`) count as movers only in the builds they match.
import { test } from 'node:test';
import assert from 'node:assert/strict';

globalThis.location=({search:'',pathname:'/studio.html'}) as unknown as Location;

const { visIn, filterBuildScopedTargets, activeBuildOverrideToken, buildOverrides }=await import('./util.js');
const { effPose, effRotationChain }=await import('./instance.js');
const { buildOverrideToken }=await import('./build-lanes.js');
const { MATRIX_STATE, setMatrix }=await import('./state-matrix.js');
const { setSequence }=await import('./state-sequence.js');
const { setModel }=await import('./state-model.js');
const { partialBuild }=await import('./state-doubles.support.ts');

const check=(ok:unknown,label:string)=>assert.ok(ok,label);
const setBuild=(config:import('./build-lanes.js').BuildConfig|null)=>{ setModel('BUILD', config?partialBuild({config}):null); setModel('VIEW_BUILD', null); };
let exact: ReturnType<typeof activeBuildOverrideToken>;
type VisibilityStep=Parameters<typeof visIn>[0];

test('active exact token derives from the build config',()=>{
  // minimal three-axis matrix (axis machinery is axis-count generic)
  setMatrix('MAT', {axes:[
    {id:'material',values:[{code:'P'},{code:'M'},{code:'S'}]},
    {id:'type',values:[{code:'FL'},{code:'FI'}]},
    {id:'belt',values:[{code:'6'},{code:'9'}]},
  ],rows:[],sections:[]} as unknown as typeof MATRIX_STATE.MAT);   // no version: the scope code reads axes only

  setBuild({material:'P',type:'FL',belt:'9'});
  exact=activeBuildOverrideToken();
  check(exact===buildOverrideToken(MATRIX_STATE.MAT,{material:'P',type:'FL',belt:'9'}),'active exact token derives from the build config');
});

test('1. visIn: exact cell beats projected cell',()=>{
  const both: VisibilityStep={bCell:{['k#'+exact]:0,'k#build:P||9':1}};
  check(visIn(both,new Set(['k']),'k',0)===false,'an exact full-build cell beats a projected cell');
});

test('2. projected cell applies when the exact cell is absent',()=>{
  const projOnly: VisibilityStep={bCell:{'k#build:P||9':0}};
  check(visIn(projOnly,new Set(['k']),'k',0)===false,'a projected cell applies when playback supplies the exact token and no exact cell exists');
});

test('3. nonmatching projected cell does not apply',()=>{
  const wrong: VisibilityStep={bCell:{'k#build:S||9':0}};
  check(visIn(wrong,new Set(['k']),'k',0)===true,'a nonmatching projected token falls through to the visible set');
});

test('4. numeric vCell behavior unchanged',()=>{
  check(visIn({vCell:{'k#3':0}},new Set(['k']),'k',3)===false,'numeric vCell still decides');
  check(visIn({vCell:{'k#3':0}},new Set(['k']),'k',2)===true,'other variants keep the visible-set answer');
});

test('5. mover filtering keeps the most specific scoped target of the active build, and every target without one',()=>{
  const kept=filterBuildScopedTargets(['occ_c#build:P||9','occ_c#build:P|FL|9','occ_other']);
  check(kept.includes('occ_c#build:P|FL|9')&&!kept.includes('occ_c#build:P||9'),'the most-specific matching scoped target is selected');
  check(kept.includes('occ_other'),'unscoped targets pass through');
  setBuild({material:'S',type:'FL',belt:'6'});
  const dropped=filterBuildScopedTargets(['occ_c#build:P||9','occ_plain']);
  check(!dropped.some(t=>t.startsWith('occ_c#'))&&dropped.includes('occ_plain'),'a scoped target for another build stops counting as a mover');
  setBuild({material:'P',type:'FL',belt:'9'});
  check(filterBuildScopedTargets(['occ_c#4']).includes('occ_c#4'),'numeric per-variant targets are preserved');
  setBuild(null);
  check(filterBuildScopedTargets(['occ_c#build:P||9','occ_c#build:M||9']).length===2,'without an active build every scoped target stays a mover (editor superset)');
});

test('large pose maps are not enumerated before the no-build guard',()=>{
  // Count enumeration rather than asserting a machine-dependent timing budget.
  let scans=0;
  setModel('registry', new Map());
  setSequence('SEQ', {groups:[],roleGroup:{},steps:[]});
  const observed=(record:Record<string,number[]>)=>new Proxy(record,{ownKeys(target){ scans++; return Reflect.ownKeys(target); }});
  const poses=observed({'k':[1,2,3],'k#3':[4,5,6],'k#build:P||9':[7,8,9]}), rotations=observed({'k':[0,0,0,1],'k#3':[0,0,1,0],'k#build:P||9':[0,1,0,0]});
  const lookup=()=>[buildOverrides(poses)('k'),scans];
  assert.deepEqual([lookup(),effPose({pose:poses},'k'),effPose({pose:poses},'k',3),effRotationChain({rotation:rotations},'k',3)[0]?.quaternion.z,effRotationChain({rotation:rotations},'k',3)[0]?.target,scans],
    [[null,0],[1,2,3],[4,5,6],1,'k',0],'the editor superset keeps base values and numeric variant overrides and lists no map');
  setModel('VIEW_BUILD', partialBuild({config:{material:'P',type:'FL',belt:'9'}}));
  assert.deepEqual(lookup(),['build:P||9',1],'a view-only configuration resolves projected overrides from one listing');
  setModel('BUILD', partialBuild({}));
  assert.deepEqual(lookup(),[null,1],'a BUILD without config takes precedence over VIEW_BUILD and lists nothing');
  const matrix=MATRIX_STATE.MAT;
  setBuild({material:'P',type:'FL',belt:'9'});
  setMatrix('MAT', null);
  assert.deepEqual(lookup(),[null,1],'without a matrix there is no override and nothing is listed');
  setMatrix('MAT', matrix);
  setBuild(null);
});
