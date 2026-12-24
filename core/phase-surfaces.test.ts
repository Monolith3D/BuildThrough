import { test } from 'node:test';
import assert from 'node:assert/strict';

globalThis.location=({search:'',pathname:'/builder.html'}) as unknown as Location;
const store: Record<string,string>={};
globalThis.localStorage=({
  getItem:(key: string)=>store[key]??null,
  setItem:(key: string,value: string)=>{store[key]=String(value);},
  removeItem:(key: string)=>{delete store[key];}
}) as unknown as Storage;

const { setSettings }=await import('./state-settings.js');
const {
  isPhaseSurfaceEnabled,
  phaseSurfaceAvailability,
  phaseSurfaceDefaultEnabled,
  projectSurfacePhase
}=await import('./phase-surfaces.js');

test('phase surface defaults and switches',()=>{
  assert.equal(phaseSurfaceDefaultEnabled('builder.guide','sample-project'), true);
  assert.equal(phaseSurfaceDefaultEnabled('builder.guide',''), false);
  assert.equal(phaseSurfaceDefaultEnabled('builder.prepare','sample-project'), true);
  assert.equal(phaseSurfaceDefaultEnabled('missing','sample-project'), false);

  setSettings('BUILDER_SETTINGS', {version:1,_rev:0,projectAvailability:{},phaseSurfaces:{'sample-project':{'builder.guide':false}},cfgCameraDir:null});
  assert.equal(isPhaseSurfaceEnabled('builder.guide','sample-project'), false);
  assert.equal(store.monolith_builder_phase_surface_availability_v1, undefined);
});

test('project surface phases',()=>{
  const available=phaseSurfaceAvailability({configure:true,download:true,stages:true,guide:false,prepare:false,verify:false});
  assert.deepEqual([...available], ['builder.configure','builder.download','builder.stage-tiles','builder.stage-preview']);
  assert.equal(projectSurfacePhase('builder.configure'), 'Configure');
  assert.equal(projectSurfacePhase('builder.nothing'), '');
});
