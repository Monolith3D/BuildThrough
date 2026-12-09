// The per-stage release switch (core/stage-release.ts): only a stage switched on ships, every
// stage that existed when the switch arrived is on, Builder writes a new stage as off, a local
// Builder shows every stage, and a deployed build sees its released stages then one
// "coming soon" tile when anything was left out.
// Run: node core/stage-release.test.ts from the Builder root.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { StepAdmissionInput } from './step-admission.js';
import type { TimelineStep } from './stage-timeline.js';

globalThis.location=({hostname:'build.monolith3d.xyz',search:'',pathname:'/builder'}) as unknown as Location;
const store: Record<string,string>={};
globalThis.localStorage=({
  getItem:(key: string)=>store[key]??null,
  setItem:(key: string,value: string)=>{store[key]=String(value);},
  removeItem:(key: string)=>{delete store[key];}
}) as unknown as Storage;
globalThis.fetch=(async ()=>({ok:false, status:404, json:async()=>({ok:false})})) as unknown as typeof globalThis.fetch;

const { setSettings }=await import('./state-settings.js');
const { normalizeBuilderSettingsDoc }=await import('./builder-settings.js');
const { currentStageReleaseView, isStageReleased, stageReleaseView, unreleasedStageGates }=await import('./stage-release.js');

const input=(target: string): StepAdmissionInput=>({motionTargets:[target],workTargets:[target],introductionTargets:[],firstVisible:[],faceHighlights:[],scopedOperations:[]});
const step=(key: string, stageId: string)=>({key, stageId}) as TimelineStep;

test('the release switch reads real entries only', ()=>{
  const reloaded=normalizeBuilderSettingsDoc({version:1,_rev:1,projectAvailability:{},phaseSurfaces:{},cfgCameraDir:null,
    stageReleases:{alpha:{a:true,b:'no'},'bad key':{c:true},other:[]}});
  assert.deepEqual(reloaded.stageReleases, {alpha:{a:true}}, 'a reload keeps real entries only');
  assert.equal(isStageReleased('alpha','a', reloaded), true, 'switched on, it ships');
  assert.equal(isStageReleased('beta','a', reloaded), false, 'one project at a time');
});

test('the pure rule: released stages stay, unreleased and changed ones are hidden, one coming soon', ()=>{
  const settings={stageReleases:{alpha:{on:true,also:true}},
    unreleasedStageGates:{alpha:{reach:[input('occ|dropped')], hold:{also:[input('occ|changed')]}}, other:'junk'}};
  assert.deepEqual(unreleasedStageGates(settings,'other'), {reach:[], hold:{}}, 'malformed gates ask nothing');
  const steps=[step('s1','on'), step('s2','new'), step('s3','also')];
  const view=(keys: string[], held=steps)=>stageReleaseView(settings,'alpha',{steps:held, admits:s=>keys.includes(String(s.key)), admitsInput:i=>keys.some(key=>i.workTargets.includes(key))});
  // A local page reading as a visitor holds the new stage itself.
  assert.deepEqual([...view(['s1','s3']).hidden], ['new']);
  assert.equal(view(['s1','s3']).comingSoon, false, 'a build that never reaches the new stage misses nothing');
  assert.equal(view(['s1','s2','s3']).comingSoon, true, 'one that does ends on coming soon');
  // A deployment holds only released stages and asks the gates.
  const bundle=[step('s1','on'), step('s3','also')];
  assert.deepEqual(view(['s1'], bundle), {hidden:new Set(), comingSoon:false});
  assert.deepEqual(view(['s1','occ|dropped'], bundle), {hidden:new Set(), comingSoon:true}, 'reach: released stages play, then coming soon');
  assert.deepEqual(view(['s1','s3','occ|changed'], bundle), {hidden:new Set(['also']), comingSoon:true}, 'hold: a stage that would play differently goes under the same tile');
});

test('a local Builder shows every stage', ()=>{
  const saved=globalThis.location;
  try{
    setSettings('BUILDER_SETTINGS', normalizeBuilderSettingsDoc({version:1,_rev:1,projectAvailability:{},phaseSurfaces:{},cfgCameraDir:null, stageReleases:{alpha:{}}, unreleasedStageGates:{alpha:{reach:[input('occ|b')], hold:{x:[input('occ|b')]}}}}));
    for(const hostname of ['localhost','127.0.0.1','192.168.1.68']){
      globalThis.location=({hostname,search:'',pathname:'/builder.html'}) as unknown as Location;
      const view=currentStageReleaseView('alpha');
      assert.equal(view.hidden.size+Number(view.comingSoon), 0, hostname+': nothing is left out');
    }
  }finally{ globalThis.location=saved; }
});
