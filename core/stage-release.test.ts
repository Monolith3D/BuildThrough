// The per-stage release switch (core/stage-release.ts): only a stage switched on ships, every
// stage that existed when the switch arrived is on, Builder writes a new stage as off, a local
// Builder shows every stage, and a deployed build sees its released stages then one
// "coming soon" tile when anything was left out.
// Run: node core/stage-release.test.ts from the Builder root.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { must } from './checked.js';
import type { MatrixDocument } from './matrix-document.js';

globalThis.location=({hostname:'build.example.org',search:'',pathname:'/builder'}) as unknown as Location;
const store: Record<string,string>={};
globalThis.localStorage=({
  getItem:(key: string)=>store[key]??null,
  setItem:(key: string,value: string)=>{store[key]=String(value);},
  removeItem:(key: string)=>{delete store[key];}
}) as unknown as Storage;
globalThis.fetch=(async ()=>({ok:false, status:404, json:async()=>({ok:false})})) as unknown as typeof globalThis.fetch;

const { setSettings }=await import('./state-settings.js');
const { MODEL_STATE, setModel }=await import('./state-model.js');
const { guideOfPartner }=await import('./open-guide.js');
const { loadedProject, partial, partialBuild, registryEntries }=await import('./state-doubles.support.ts');
const { guideOf, openTestGuide }=await import('./guide.support.ts');
const { normalizeBuilderSettingsDoc }=await import('./builder-settings.js');
const { currentStageReleaseView, isStageReleased, partnerStageReleaseView, stageReleaseView, unreleasedParts }=await import('./stage-release.js');

test('the release switch reads real entries only', ()=>{
  const reloaded=normalizeBuilderSettingsDoc({version:1,_rev:1,projectAvailability:{},phaseSurfaces:{},cfgCameraDir:null,
    stageReleases:{alpha:{a:true,b:'no'},'bad key':{c:true},other:[]}});
  assert.deepEqual(reloaded.stageReleases, {alpha:{a:true}}, 'a reload keeps real entries only');
  assert.equal(isStageReleased('alpha','a', reloaded), true, 'switched on, it ships');
  assert.equal(isStageReleased('beta','a', reloaded), false, 'one project at a time');
});

test('the pure rule: released stages stay, unreleased ones are hidden behind one coming soon', ()=>{
  const settings={stageReleases:{alpha:{on:true,also:true}},
    unreleasedParts:{alpha:['occ|dropped'], other:'junk'}};
  assert.deepEqual(unreleasedParts(settings,'other'), [], 'a malformed list asks nothing');
  const view=(stages: string[], parts: string[]=[])=>stageReleaseView(settings,'alpha',stages,part=>typeof part==='string'&&parts.includes(part));
  // A local page reading as a visitor holds the new stage itself.
  assert.deepEqual(view(['on','also']), {hidden:new Set(), comingSoon:false}, 'a build that never reaches the new stage misses nothing');
  assert.deepEqual(view(['on','new','also']), {hidden:new Set(['new']), comingSoon:true}, 'one that does ends on coming soon');
  // A deployment holds only released stages and asks for the parts of the others.
  assert.deepEqual(view([]), {hidden:new Set(), comingSoon:false});
  assert.deepEqual(view([],['occ|dropped']), {hidden:new Set(), comingSoon:true}, 'released stages play, then coming soon');
});

test('a site knows from the parts of the open build that more is to come', ()=>{
  setSettings('BUILDER_SETTINGS', normalizeBuilderSettingsDoc({version:1,_rev:1,projectAvailability:{},phaseSurfaces:{},cfgCameraDir:null, unreleasedParts:{alpha:['occ|b']}}));
  setModel('registry', new Map(registryEntries([['occ|a',{meshes:[]}],['occ|b',{meshes:[]}]])));
  const guide=guideOf([{stage:'Frame',id:'f1',shows:['occ|a']},{stage:'Panel',id:'p1',shows:['occ|b']}]);
  for(const [keep,more] of [['occ|a',false],['occ|b',true]] as const){
    setModel('BUILD', partialBuild({out:new Set(['occ|a','occ|b'].filter(key=>key!==keep))}));
    openTestGuide(guide, key=>key===keep);
    assert.equal(currentStageReleaseView('alpha').comingSoon, more);
  }
  setModel('BUILD', null);
});

test('a drawn thing of a stage to come counts in the builds whose matrix has it', ()=>{
  setSettings('BUILDER_SETTINGS', normalizeBuilderSettingsDoc({version:1,_rev:1,projectAvailability:{},phaseSurfaces:{},cfgCameraDir:null, unreleasedParts:{alpha:['belt|wide'], beta:['belt|wide']}}));
  setModel('registry', new Map(registryEntries([['occ|a',{meshes:[]}]])));
  const guide=guideOf([{stage:'Frame',id:'f1',shows:['occ|a']}]);
  for(const [out,more] of [[[],true],[['belt|wide'],false]] as const){
    setModel('BUILD', partialBuild({out:new Set(out)}));
    openTestGuide(guide);
    assert.equal(currentStageReleaseView('alpha').comingSoon, more);
    const row={id:'belt',name:'Belt',section:'S',kind:'part',cells:out.length?{size:{B:'need'}}:{},smartObjects:['belt|wide']}, project=loadedProject('beta',{guide,registry:MODEL_STATE.registry,matrix:partial<MatrixDocument>({axes:[{id:'size',values:[{code:'A'},{code:'B'}]}],rows:[row]})}), member={...project,role:'view' as const,config:{size:'A'},view:{size:'A'}};
    const partner=must(guideOfPartner({projects:[member],pairs:[],choices:{},size:{},hidden:new Map()},member),'the guide of the partner');
    assert.equal(partnerStageReleaseView('beta',partner).comingSoon, more, 'and the guide of a partner reads its own matrix');
  }
  setModel('BUILD', null);
});

test('a local Builder shows every stage', ()=>{
  const saved=globalThis.location;
  try{
    setSettings('BUILDER_SETTINGS', normalizeBuilderSettingsDoc({version:1,_rev:1,projectAvailability:{},phaseSurfaces:{},cfgCameraDir:null, stageReleases:{alpha:{}}, unreleasedParts:{alpha:['occ|b']}}));
    for(const hostname of ['localhost','127.0.0.1','192.168.1.68']){
      globalThis.location=({hostname,search:'',pathname:'/builder.html'}) as unknown as Location;
      const view=currentStageReleaseView('alpha');
      assert.equal(view.hidden.size+Number(view.comingSoon), 0, hostname+': nothing is left out');
    }
  }finally{ globalThis.location=saved; }
});
