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
const { comesPreassembled, currentStageReleaseView, isStageReleased, partnerStageReleaseView, stageReleaseView, unreleasedParts }=await import('./stage-release.js');
const { setMatrix } = await import('./state-matrix.js');
const { setConfiguration } = await import('./state-configuration.js');
const { setProject } = await import('./state-project.js');
const { GUIDE_STATE } = await import('./state-guide.js');
const { currentBuildId } = await import('./config-resolve.js');
const { storeCovers, storedCoversOf } = await import('./consumer-thumbs.js');

test('a stage comes pre-assembled only in the builds its project names', ()=>{
  const settings={projectPresentation:{alpha:{preassembledStages:{a:{material:{M:'need'}},b:'yes'}}}};
  assert.equal(comesPreassembled('alpha','a',{material:'M',belt:'9'},settings), true);
  assert.equal(comesPreassembled('alpha','a',{material:'P',belt:'9'},settings), false, 'another choice of the same project');
  assert.equal(comesPreassembled('alpha','b',{material:'M'},settings), false, 'not a condition');
  assert.equal(comesPreassembled('alpha','c',{material:'M'},settings), false);
  for (const material of [null, ['M'], { M: true }]) assert.equal(comesPreassembled('alpha','a',{material:'M'},{projectPresentation:{alpha:{preassembledStages:{a:{material}}}}}), false, 'a choice marked another way: ' + JSON.stringify(material));
  assert.equal(comesPreassembled('beta','a',{material:'M'},settings), false, 'one project at a time');
});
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

/** Browser storage that refuses to hold more than `room` characters. */
class SmallStorage {
  [key: string]: unknown;
  constructor(room: number) { Object.defineProperty(this, 'room', { value: room }); }
  getItem(key: string) { return Object.hasOwn(this, key) ? this[key] as string : null; }
  removeItem(key: string) { delete this[key]; }
  setItem(key: string, value: string) {
    const others = Object.keys(this).filter(name => name !== key).reduce((sum, name) => sum + (this[name] as string).length, 0);
    if (others + value.length > (this['room'] as number)) throw new Error('QuotaExceededError');
    this[key] = value;
  }
}
const sizes = ['S', 'SX'], matrix = { version: 1, sections: [], axes: [{ id: 'size', label: 'Size', values: sizes.map(code => ({ code, label: code })) }], rows: [] };
const guide = guideOf([{ stage: 'Base', id: 'base', opens: [], shows: ['a'] }], { rev: 4 });
const open = (project: string, lamp: string) => {
  setMatrix('MAT', { ...matrix, axes: [], combination: { members: ['desk', 'lamp'].map(id => ({ id, label: id, matrix })), field: name => name } });
  setConfiguration('treeCfg', { 'desk.size': 'S', 'lamp.size': lamp });
  setProject('projKey', project);
  openTestGuide(guide);
};
const keep = (picture: string, size = '') => { storeCovers(`${currentBuildId()}~Label|guide:4|size:${size}|pages:1`, { Base: picture }); };
const covers = (project: string) => storedCoversOf(project, must(GUIDE_STATE.OPEN, 'guide'))['Base'];

test('the stage covers of every guide in a build are kept, and never shown in another build', () => {
  Object.assign(globalThis, { sessionStorage: new SmallStorage(1000), document: { documentElement: { dataset: { builderBundle: 'a'.repeat(64) } } } });
  open('desk', 'S');
  keep('first');
  keep('desk', '300');
  open('lamp', 'S');
  keep('lamp');
  assert.deepEqual([covers('desk'), covers('lamp')], ['desk', 'lamp'], 'the last covers of each guide');
  open('desk', 'SX');
  assert.deepEqual([covers('desk'), covers('lamp')], [undefined, undefined], 'a build with a longer code');
  keep('other');
  open('lamp', 'S');
  assert.deepEqual([covers('desk'), covers('lamp')], [undefined, undefined], 'a build whose code starts the same');
});

test('when the browser has no more room, the covers of the open guide replace the others', () => {
  Object.assign(globalThis, { sessionStorage: new SmallStorage(40), document: { documentElement: { dataset: { builderBundle: 'a'.repeat(64) } } } });
  open('desk', 'S');
  keep('d'.repeat(15));
  open('lamp', 'S');
  keep('l'.repeat(15));
  assert.deepEqual([covers('desk'), covers('lamp')], [undefined, 'l'.repeat(15)]);
});
