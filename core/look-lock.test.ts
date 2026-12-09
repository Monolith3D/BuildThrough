// Headless tests for global look lock behavior.
// Run: node core/look-lock.test.ts from the Builder root.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { at, must } from './checked.js';

globalThis.location = ({search:'', pathname:'/studio.html'}) as unknown as Location;

const { ST } = await import('./state.js');
const { LOOK_STATE } = await import('./state-look.js');
const { MODEL_STATE, setModel } = await import('./state-model.js');
const { setProject } = await import('./state-project.js');
const { LSLOOK_GLOBAL } = await import('./constants.js');
const { loadLook, setLookLocked } = await import('./appearance.js');
const { setLookLockControlState } = await import('./chrome.js');

const eq=(actual: unknown, expected: unknown, msg: string)=>assert.equal(JSON.stringify(actual), JSON.stringify(expected), msg);

const ls=new Map<string,string>();
globalThis.localStorage = ({
  getItem(key: string){ return ls.has(key) ? ls.get(key) : null; },
  setItem(key: string, value: string){ ls.set(key, String(value)); },
  removeItem(key: string){ ls.delete(key); },
  clear(){ ls.clear(); }
}) as unknown as Storage;

function lookDoc(exposure: number, env: number, color: number[]){
  return {
    version:2,
    _rev:1,
    exposure,
    env,
    mats:{bucket_a:{color, metal:0.4, rough:0.5, opacity:0.6}},
    light:{cameraTemperature:5100, cameraStrength:1.1, ambientR:0.4, ambientG:0.2, ambientB:0.8, ambientTint:0.18},
    lightV:10,
    matV:7
  };
}

function resetLookState(){
  // Partial doubles: the look code reads only these fields.
  setProject('DS', {seq:'overlay'} as unknown as import('./datasets.js').DatasetRow);
  ST.renderer={toneMappingExposure:1} as unknown as typeof ST.renderer;
  ST.envIntensity=1;
  ST.L={cameraTemperature:6300, cameraStrength:1.1, ambientR:0.4, ambientG:0.2, ambientB:0.8, ambientTint:0.18, az:0, el:0, shadow:0.3, blur:4};
  setModel('matBuckets', [{sig:'bucket_a', def:{color:[1,1,1], metal:0, rough:1, opacity:1}, cur:{color:[1,1,1], metal:0, rough:1, opacity:1}}] as unknown as typeof MODEL_STATE.matBuckets);
  // The state type declares these flags as always present, so the delete goes through Reflect.
  Reflect.deleteProperty(LOOK_STATE, '_lookStaticFallback');
  Reflect.deleteProperty(LOOK_STATE, '_lookGlobalStorageFallback');
}

test('locked mode applies the global look',async()=>{
  resetLookState();
  localStorage.clear();
  setLookLocked(true);
  localStorage.setItem(LSLOOK_GLOBAL, JSON.stringify(lookDoc(1.91, 2.91, [0.9,0.1,0.2])));
  const lockedFetches: string[]=[];
  globalThis.fetch = (async (url: string) => {
    lockedFetches.push(String(url));
    if(String(url).includes('dataset=overlay')) return {ok:true, json:async()=>({ok:true, doc:lookDoc(1.11, 2.11, [0.1,0.1,0.1])})};
    return {ok:true, json:async()=>({ok:true, doc:null})};
  }) as unknown as typeof globalThis.fetch;
  await loadLook();
  eq(lockedFetches[0], '/load-look?dataset=_global', 'locked mode asks for global durable look');
  eq(lockedFetches.some(u=>u.includes('dataset=overlay')), false, 'locked mode ignores dataset look endpoint');
  eq(ST.renderer.toneMappingExposure, 1.91, 'locked mode applies global look fallback');
  eq(at(MODEL_STATE.matBuckets, 0).cur.color, [0.9,0.1,0.2], 'locked mode applies global material fallback');
  eq(LOOK_STATE.lookLocked, true, 'locked state is exposed on shared state');
});

test('unlocked mode keeps the dataset durable path',async()=>{
  resetLookState();
  localStorage.clear();
  setLookLocked(false);
  const unlockedFetches: string[]=[];
  globalThis.fetch = (async (url: string) => {
    unlockedFetches.push(String(url));
    return {ok:true, json:async()=>({ok:true, doc:lookDoc(1.33, 2.33, [0.3,0.3,0.3])})};
  }) as unknown as typeof globalThis.fetch;
  await loadLook();
  eq(unlockedFetches[0], '/load-look?dataset=overlay', 'unlocked mode keeps dataset durable path');
  eq(ST.renderer.toneMappingExposure, 1.33, 'unlocked mode applies dataset look');
  eq(LOOK_STATE.lookLocked, false, 'unlocked state is exposed on shared state');
});

class FakeNode{
  dataset: Record<string,string>; attrs: Record<string,string>; controls: FakeNode[]; note: FakeNode|null;
  firstChild: FakeNode|null; disabled: boolean; hidden: boolean; textContent: string; className: string;
  constructor(){
    this.dataset={};
    this.attrs={};
    this.controls=[];
    this.note=null;
    this.firstChild=null;
    this.disabled=false;
    this.hidden=false;
    this.textContent='';
    this.className='';
  }
  querySelector(sel: string){ return sel==='[data-look-lock-note]' ? this.note : null; }
  querySelectorAll(){ return this.controls; }
  insertBefore(node: FakeNode){ this.note=node; this.firstChild=node; }
  setAttribute(k: string,v: string){ this.attrs[k]=String(v); }
  removeAttribute(k: string){ delete this.attrs[k]; }
}
test('the look lock control state labels, disables and notes',()=>{
  globalThis.document = ({createElement(){ return new FakeNode(); }}) as unknown as Document;
  const root=new FakeNode();
  root.controls=[new FakeNode(), new FakeNode()];
  setLookLockControlState((root) as unknown as HTMLElement, true);
  eq(root.dataset.lookLocked, '1', 'locked UI root is labelled');
  eq(root.controls.map(c=>c.disabled), [true,true], 'locked UI disables controls');
  eq(must(root.note, 'the lock note').textContent.includes('Look locked'), true, 'locked UI has human-readable note');
  eq(must(root.note, 'the lock note').textContent.includes('monolith_studio'), false, 'locked UI note does not expose storage IDs');
  setLookLockControlState((root) as unknown as HTMLElement, false);
  eq(root.dataset.lookLocked, '0', 'unlocked UI root is labelled');
  eq(root.controls.map(c=>c.disabled), [false,false], 'unlocked UI enables controls');
  eq(must(root.note, 'the lock note').hidden, true, 'unlocked UI hides the lock note');
});
