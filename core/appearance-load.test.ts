// Headless tests for look/material durability loading.
// Run: node core/appearance-load.test.ts from the Builder root.

import { test } from 'node:test';
import assert from 'node:assert/strict';

globalThis.location = ({search:'', pathname:'/studio.html'}) as unknown as Location;

const { ST } = await import('./state.js');
const { LOOK_STATE, setLook } = await import('./state.js');
const { MODEL_STATE, setModel } = await import('./state-model.js');
const { PROJECT_STATE, setProject } = await import('./state-project.js');
const { SETTINGS_STATE, setSettings } = await import('./state-settings.js');
const { datasetRow }=await import('./state-doubles.support.ts');
const { loadLook } = await import('./appearance.js');
const { DEFAULT_LIGHT_SETTINGS } = await import('./environment.js');
const { at, must } = await import('./checked.js');

const eq=(actual: unknown, expected: unknown, msg: string)=>assert.equal(JSON.stringify(actual), JSON.stringify(expected), msg);

const ls=new Map<string,string>();
globalThis.localStorage = ({
  getItem(key: string){ return ls.has(key) ? ls.get(key) : null; },
  setItem(key: string, value: string){ ls.set(key, String(value)); },
  removeItem(key: string){ ls.delete(key); },
  clear(){ ls.clear(); }
}) as unknown as Storage;

function resetLookState(){
  setProject('DS', datasetRow({seq:'overlay'}));
  ST.renderer={toneMappingExposure:1} as unknown as typeof ST.renderer;
  ST.envIntensity=1;
  ST.L={warmth:55, harsh:1.1, az:0, el:0, shadow:0.3, blur:4} as unknown as typeof ST.L;   // the legacy warmth/harsh light form
  setModel('matBuckets', [{sig:'bucket_a', def:{color:[1,1,1], metal:0, rough:1, opacity:1}, cur:{color:[1,1,1], metal:0, rough:1, opacity:1}}] as unknown as typeof MODEL_STATE.matBuckets);
}

function currentLookDoc(exposure: number,env: number,color: number[]){
  return {
    version:2,_rev:1,exposure,env,
    mats:{bucket_a:{color,metal:0.4,rough:0.5,opacity:1}},
    light:{...DEFAULT_LIGHT_SETTINGS},
    lightV:10,matV:7
  };
}

test('a project without a look of its own keeps the standard one, and no file is asked for it',async()=>{
  resetLookState();
  const urls:string[]=[];
  globalThis.fetch = (async (url: string) => { urls.push(String(url)); return {ok:true, json:async()=>({ok:true, doc:null})}; }) as unknown as typeof globalThis.fetch;
  await loadLook();
  eq(urls.includes('variants/_look/overlay.json'), false, 'an answer without a look is an answer');
  eq([ST.renderer.toneMappingExposure, ST.envIntensity, at(MODEL_STATE.matBuckets,0).cur.color], [1, 1, [1,1,1]], 'nothing changes');
});

test('invalid durable look doc',async()=>{
  resetLookState();
  localStorage.clear();
  globalThis.fetch = (async () => ({ok:true, json:async()=>({ok:true, doc:{version:2, exposure:'bad'}})})) as unknown as typeof globalThis.fetch;
  await loadLook();
  eq(ST.renderer.toneMappingExposure, 1, 'invalid durable look doc does not apply exposure');
});

test('legacy durable look doc',async()=>{
  resetLookState();
  globalThis.fetch = (async () => ({ok:true, json:async()=>({ok:true, doc:{
    version:2,
    _rev:9,
    exposure:1.75,
    env:2.25,
    mats:{bucket_a:{color:[0.1,0.2,0.3], metal:0.4, rough:0.5, opacity:0.6}},
    light:{warmth:35},
    lightV:4,
    matV:6
  }})})) as unknown as typeof globalThis.fetch;
  await loadLook();
  eq(ST.renderer.toneMappingExposure, 1, 'legacy durable look migrates to the current exposure profile');
  eq(ST.envIntensity, 1, 'legacy durable look migrates to the current environment profile');
  eq(at(MODEL_STATE.matBuckets,0).cur, {color:[0.1,0.2,0.3], metal:0.4, rough:0.5, opacity:0.6}, 'durable look doc applies materials');
});

test('global material references',async()=>{
  resetLookState();
  localStorage.clear();
  const referenceFetches: string[]=[];
  globalThis.fetch = (async (url: string) => {
    referenceFetches.push(String(url));
    const globalRef=String(url).includes('dataset=_global');
    return {ok:true, json:async()=>({ok:true, doc:{
      version:2,
      _rev:globalRef?4:11,
      exposure:globalRef?7:1.4,
      env:globalRef?7:1.6,
      mats:{bucket_a:globalRef
        ? {color:[0.7,0.6,0.5], metal:0.9, rough:0.22, opacity:0.95}
        : {color:[0.2,0.25,0.3], metal:0.3, rough:0.44, opacity:0.8}},
      light:globalRef?{warmth:99}:{warmth:42},
      lightV:4,
      matV:7
    }})};
  }) as unknown as typeof globalThis.fetch;
  await loadLook();
  eq(referenceFetches, ['/load-look?dataset=overlay', '/load-look?dataset=_global'], 'unlocked look loads project values then global material references');
  eq(at(MODEL_STATE.matBuckets,0).def, {color:[0.7,0.6,0.5], metal:0.9, rough:0.22, opacity:0.95}, 'global material values become the reset baseline');
  eq(at(MODEL_STATE.matBuckets,0).cur, {color:[0.7,0.6,0.5], metal:0.9, rough:0.22, opacity:0.95}, 'project look cannot shadow a Builder material reference');
  eq(ST.renderer.toneMappingExposure, 1, 'legacy project exposure migrates without taking values from global references');
  eq(ST.L.cameraTemperature, DEFAULT_LIGHT_SETTINGS.cameraTemperature, 'legacy project lighting migrates to one camera temperature');
  eq(ST.L.ambientTint, DEFAULT_LIGHT_SETTINGS.ambientTint, 'legacy project lighting migrates to the background-matched environment tint');
  eq('warmth' in ST.L||'cameraWarmth' in ST.L||'keyWarmth' in ST.L||'fillWarmth' in ST.L||'rimWarmth' in ST.L||'harsh' in ST.L, false, 'legacy camera-light fields are removed after migration');
});

test('v9 lighting migration',async()=>{
  resetLookState();
  localStorage.clear();
  globalThis.fetch = (async (url: string) => ({ok:true, json:async()=>({ok:true, doc:String(url).includes('dataset=_global')?null:{
    version:2,
    _rev:12,
    exposure:1,
    env:1,
    mats:{},
    light:{cameraWarmth:25,harsh:4.5,ambientR:0.3,ambientG:0.2,ambientB:0.8,ambientTint:0.4},
    lightV:9,
    matV:7
  }})})) as unknown as typeof globalThis.fetch;
  await loadLook();
  eq(ST.L.cameraTemperature, 4500, 'v9 camera warmth migrates to the exact Kelvin value');
  eq(ST.L.cameraStrength, 4.5, 'v9 camera strength survives migration');
  eq(ST.L.ambientTint, 0.4, 'v9 environment tint survives migration');
  eq('cameraWarmth' in ST.L||'harsh' in ST.L, false, 'v9 field names are removed after migration');
});

test('static Builder material library fallback',async()=>{
  resetLookState();
  localStorage.clear();
  const staticReferenceFetches: string[]=[];
  globalThis.fetch = (async (url: string) => {
    const target=String(url);
    staticReferenceFetches.push(target);
    if(target==='/load-look?dataset=overlay') return {ok:true,json:async()=>({ok:true,doc:currentLookDoc(1,1,[0.2,0.2,0.2])})};
    if(target==='/load-look?dataset=_global') return {ok:true,json:async()=>({ok:true,doc:null})};
    if(target==='variants/_look/_global.json') return {ok:true,json:async()=>currentLookDoc(1,1,[0.65,0.55,0.45])};
    return {ok:false,status:404,json:async()=>({})};
  }) as unknown as typeof globalThis.fetch;
  await loadLook({requireMaterialReferences:true});
  eq(staticReferenceFetches, ['/load-look?dataset=overlay','/load-look?dataset=_global','variants/_look/_global.json'], 'static Builder falls back to its packaged Builder material library');
  eq(at(MODEL_STATE.matBuckets,0).def.color, [0.65,0.55,0.45], 'packaged Builder material values become the static reset baseline');
});

test('required Builder material library fails visibly',async()=>{
  resetLookState();
  localStorage.clear();
  globalThis.fetch = (async (url: string) => String(url)==='/load-look?dataset=overlay'
    ? {ok:true,json:async()=>({ok:true,doc:currentLookDoc(1,1,[0.2,0.2,0.2])})}
    : {ok:false,status:404,json:async()=>({})}) as unknown as typeof globalThis.fetch;
  let requiredReferenceError='';
  try{ await loadLook({requireMaterialReferences:true}); }
  catch(error){ requiredReferenceError=String((error as Error|null)?.message||error); }
  eq(requiredReferenceError.includes('Builder material library unavailable'), true, 'required Builder material library fails visibly when API and static sources are absent');
});

test('an in-flight look load cannot overwrite the current project',async()=>{
  for(const mode of ['project switch','reload','in-place switch']) for(const rejected of [false,true]){
    resetLookState();localStorage.clear();
    let finishOld: ((value: unknown)=>void) | undefined,failOld: ((reason: unknown)=>void) | undefined,first=true;
    const fresh={...currentLookDoc(2,2,[0.3,0.5,0.7]),_rev:90};
    globalThis.fetch=(async()=>{
      if(first){first=false;return new Promise((resolve,reject)=>{finishOld=resolve;failOld=reject;});}
      return {ok:true,json:async()=>({ok:true,doc:structuredClone(fresh)})};
    }) as unknown as typeof globalThis.fetch;
    const old=loadLook();
    if(mode==='project switch') setProject('DS', datasetRow({seq:'another'}));
    if(mode==='in-place switch'){
      // Project identity may change before its next look request starts.
      PROJECT_STATE.DS.seq='another';setLook('LOOKDOC', structuredClone(fresh));setSettings('MATERIAL_REFERENCE_DOC', structuredClone(fresh));
    } else await loadLook();
    const installed=LOOK_STATE.LOOKDOC,reference=SETTINGS_STATE.MATERIAL_REFERENCE_DOC;
    if(rejected) must(failOld,'the older request reject')(new Error('older request failed'));
    else must(finishOld,'the older request resolve')({ok:true,json:async()=>({ok:true,doc:currentLookDoc(1,1,[1,0,0])})});
    await old;
    const label=mode+(rejected?' rejected':' acknowledged');
    eq(LOOK_STATE.LOOKDOC===installed,true,label+' keeps the current project look');
    eq(SETTINGS_STATE.MATERIAL_REFERENCE_DOC===reference,true,label+' keeps current material references');
  }
});
