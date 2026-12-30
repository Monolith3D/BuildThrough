import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { ST } from './state.js';
import { setPlayer } from './state-player.js';
import {
  CONFIG_SHOWCASE_RADIANS_PER_MS,
  CONFIG_SHOWCASE_STORAGE_KEY,
  createConfigureShowcase,
  persistConfigureShowcaseEnabled,
  readConfigureShowcaseEnabled
} from './configure-showcase.js';

function installCamera(){
  ST.camera=new THREE.PerspectiveCamera(35,1,0.1,8000);
  ST.camera.position.set(0,20,100);
  ST.camera.up.set(0,1,0);
  ST.controls={target:new THREE.Vector3(),update(){}} as unknown as typeof ST.controls;
  setPlayer('camTween', null); setPlayer('pvTrans', null);
}
function home(){
  return {position:new THREE.Vector3(0,20,100),target:new THREE.Vector3(),up:new THREE.Vector3(0,1,0)};
}

test('camera advances at one RPM around CAD Z',()=>{
  installCamera();
  const spin=createConfigureShowcase({enabled:true,homeView:home});
  spin.enter(0);
  const before=ST.camera.position.clone();
  assert.equal(spin.tick(100),true);
  assert.ok(Math.abs(ST.camera.position.x-Math.sin(CONFIG_SHOWCASE_RADIANS_PER_MS*100)*before.z)<1e-8,'camera advances at exactly one RPM around CAD Z');
  assert.ok(Math.abs(ST.camera.position.distanceTo(ST.controls.target)-before.distanceTo(ST.controls.target))<1e-8,'turntable orbit preserves framing distance');
});

test('idle showcase suspends and wakes',()=>{
  installCamera();
  const idle=createConfigureShowcase({enabled:true,homeView:home});
  idle.enter(0);
  idle.tick(300_000);
  assert.equal(idle.status().state,'suspended','five minutes without UI input suspends the showcase');
  const suspendedPosition=ST.camera.position.clone();
  idle.tick(301_000);
  assert.deepEqual(ST.camera.position.toArray(),suspendedPosition.toArray(),'suspended showcase leaves the camera still');
  idle.noteActivity(301_000);
  idle.tick(301_100);
  assert.equal(idle.status().state,'spinning','new UI activity wakes the showcase');
  assert.notDeepEqual(ST.camera.position.toArray(),suspendedPosition.toArray());
});

test('manual view quiet period and return',()=>{
  installCamera();
  const manual=createConfigureShowcase({enabled:true,homeView:home});
  manual.enter(0);
  ST.camera.position.set(100,30,0);
  manual.noteViewportInput(1_000);
  const manualPosition=ST.camera.position.clone();
  manual.tick(60_999);
  assert.deepEqual(ST.camera.position.toArray(),manualPosition.toArray(),'manual view remains untouched for the one-minute quiet period');
  manual.tick(61_000);
  assert.equal(manual.status().state,'returning');
  manual.tick(61_900);
  assert.equal(manual.status().state,'spinning');
  assert.ok(ST.camera.position.distanceTo(home().position)<1e-8,'return transition lands on the configured home view');
});

test('configuration rebuilds preserve the showcase orbit',()=>{
  installCamera();
  const preserve=createConfigureShowcase({enabled:true,homeView:home});
  preserve.enter(0);
  ST.camera.position.set(40,25,90);
  ST.controls.target.set(4,2,1);
  const spinningDirection=ST.camera.position.clone().sub(ST.controls.target).normalize();
  const rebuildResult=preserve.preserveSpinningView(()=>{
    ST.camera.position.set(10,30,210);
    ST.controls.target.set(10,0,10);
    return 'rebuilt';
  });
  assert.equal(rebuildResult,'rebuilt','showcase preservation does not alter the configuration rebuild result');
  assert.ok(ST.camera.position.clone().sub(ST.controls.target).normalize().distanceTo(spinningDirection)<1e-8,'configuration rebuilds preserve the active showcase orbit angle');
  assert.deepEqual(ST.controls.target.toArray(),[10,0,10],'configuration rebuilds keep the newly fitted assembly center');
  assert.ok(Math.abs(ST.camera.position.distanceTo(ST.controls.target)-Math.sqrt(30*30+200*200))<1e-8,'configuration rebuilds keep the newly fitted assembly distance');
  preserve.noteViewportInput(1_000);
  preserve.preserveSpinningView(()=>ST.camera.position.set(0,20,100));
  assert.deepEqual(ST.camera.position.toArray(),[0,20,100],'manual camera rules remain authoritative outside the spinning state');
});

test('showcase preference',()=>{
  const store: {value:string|null; getItem(key:string):string|null; setItem(key:string,value:string):void}={value:null,getItem(key){ assert.equal(key,CONFIG_SHOWCASE_STORAGE_KEY); return this.value; },setItem(key,value){ assert.equal(key,CONFIG_SHOWCASE_STORAGE_KEY); this.value=value; }};
  assert.equal(readConfigureShowcaseEnabled(store,()=>({matches:false}) as MediaQueryList),true,'showcase is enabled by default');
  assert.equal(readConfigureShowcaseEnabled(store,()=>({matches:true}) as MediaQueryList),false,'unconfigured reduced-motion preference disables automatic movement');
  assert.equal(persistConfigureShowcaseEnabled(false,store),true);
  assert.equal(readConfigureShowcaseEnabled(store,()=>({matches:false}) as MediaQueryList),false,'explicit user preference persists');
});

test('blocked storage getters leave the showcase usable with the motion preference', () => {
  const keys = ['localStorage', 'sessionStorage'] as const;
  const previous = keys.map(key => Object.getOwnPropertyDescriptor(globalThis, key));
  try {
    for (const key of keys) Object.defineProperty(globalThis, key, {
      configurable: true, get() { throw new DOMException('Site data blocked', 'SecurityError'); },
    });
    assert.equal(readConfigureShowcaseEnabled(), true);
    assert.equal(readConfigureShowcaseEnabled(undefined, () => ({ matches: true }) as MediaQueryList), false);
    assert.equal(persistConfigureShowcaseEnabled(false), false);
  } finally {
    keys.forEach((key, index) => {
      const descriptor = previous[index];
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    });
  }
});
