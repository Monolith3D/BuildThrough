// A frame context whose traced sections failed to load is drawn once they load: the frame scene's loader forgets a
// failed load, and a later instance or build asks again. The same instance at the same build does not ask again on
// every frame.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { must } from './checked.js';
import { profileResponse, record, until, vertices } from './frame-context-driver.support.ts';

const THREE=await import('three');
const { setConfiguration }=await import('./state-configuration.js');
const { smartObjectDriver }=await import('./smart-objects.js');
const { loadFrameSections }=await import('./frame-scene.js');
await import('./frame-context-driver.js');

test('a failed section load is retried by a later instance, and draws the context', async () => {
  setConfiguration('treeCfg', {type:'FL'});
  let fetches=0, failing=true;
  globalThis.fetch=(async (url:string)=>{ fetches++; return failing?({ok:false,status:503,json:async()=>null} as unknown as Response):profileResponse(url); }) as unknown as typeof globalThis.fetch;
  const warn=console.warn; console.warn=()=>undefined;
  try{
    const driver=must(smartObjectDriver('frame-context'),'the frame-context driver');
    const first=must(driver.create({record,stageId:'stage',vi:0,parent:new THREE.Group()}),'the first instance');
    await until(()=>fetches>=7,'the first load');
    await new Promise(resolve=>setTimeout(resolve,20));
    const mesh=must(first.meshes[0],'its mesh');
    assert.equal(vertices(mesh.geometry),0,'nothing is drawn short of its sections');
    const asked=fetches;
    first.apply('context','context',1); first.apply('context','context',1);
    await new Promise(resolve=>setTimeout(resolve,20));
    assert.equal(fetches,asked,'the same instance at the same build does not ask again on every frame');
    await assert.rejects(loadFrameSections(true),/HTTP 503/,'the owner reports the failure');

    failing=false;
    const retried=fetches;
    const second=must(driver.create({record,stageId:'stage',vi:0,parent:new THREE.Group()}),'the recreated instance');
    await until(()=>vertices(must(second.meshes[0],'its mesh').geometry)>0,'the recreated instance to draw');
    assert.ok(fetches>retried,'the recreated instance loads again');
    first.apply('context','context',1);
    assert.ok(vertices(mesh.geometry)>0,'the first instance draws too, once the sections are there');
  }finally{ console.warn=warn; }
});
