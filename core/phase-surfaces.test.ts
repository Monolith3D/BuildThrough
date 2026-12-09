import { test } from 'node:test';
import assert from 'node:assert/strict';

globalThis.location=({search:'',pathname:'/builder.html'}) as unknown as Location;
const store: Record<string,string>={};
globalThis.localStorage=({
  getItem:(key: string)=>store[key]??null,
  setItem:(key: string,value: string)=>{store[key]=String(value);},
  removeItem:(key: string)=>{delete store[key];}
}) as unknown as Storage;

const { AUTHORED_STATE, setAuthored }=await import('./state-authored.js');
const { SETTINGS_STATE, setSettings }=await import('./state-settings.js');
const {
  isPhaseSurfaceEnabled,
  isPhaseSurfaceUnlisted,
  phaseNarration,
  phaseSurfaceAvailability,
  phaseSurfaceDefaultEnabled,
  projectJourney,
  projectPhasePlan,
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

test('project surface phases, narration and the phase plan',()=>{
  setAuthored('AUTHORED', {} as typeof AUTHORED_STATE.AUTHORED);   // a fresh document: phases appear only once written
  const available=phaseSurfaceAvailability({configure:true,download:true,stages:true,guide:false,prepare:false,verify:false});
  assert.deepEqual([...available], ['builder.configure','builder.download','builder.stage-tiles','builder.stage-preview']);
  assert.equal(projectSurfacePhase('builder.configure'), 'Configure');
  assert.equal(Object.hasOwn(AUTHORED_STATE.AUTHORED,'phases'), false);
  setAuthored('AUTHORED', {phases:{surfaces:{'builder.configure':'Plan','builder.download':null},narration:{Assemble:{intro:'Install the selected heater.'}}}} as unknown as typeof AUTHORED_STATE.AUTHORED);
  assert.equal(projectSurfacePhase('builder.configure'), 'Plan');
  assert.equal(projectSurfacePhase('builder.download'), '');
  assert.deepEqual(phaseNarration('Assemble'), {intro:'Install the selected heater.'});

  // Stage runs carrying only the fields the phase plan reads.
  const runs=[{g:'Heater assembly',phase:''},{g:'Final mounting',phase:'Assemble'}] as import('./phase-surfaces.js').PhaseRun[];
  const plan=projectPhasePlan({surfaceIds:available,runs});
  assert.deepEqual(plan.active, ['Plan','Configure','Download','Prepare','Assemble','Verify']);
  assert.deepEqual(plan.used, ['Plan','Assemble']);
  assert.equal(plan.unassignedSurfaces.length, 1);
  assert.equal(plan.unassignedRuns.length, 1);
  assert.deepEqual(projectJourney({surfaceIds:available,runs}), ['Plan','Configure','Download','Prepare','Assemble','Verify']);
});

// URL-ONLY: an unlisted surface ships and opens from its address, and a deployed Builder offers it
// nowhere. The settings key is unlistedSurfaces: { <project>: { <surface id>: true } }.
test('URL-only: an unlisted surface opens from its address only',()=>{
  const before=SETTINGS_STATE.BUILDER_SETTINGS, savedLocation=globalThis.location;
  setSettings('BUILDER_SETTINGS', {version:1,_rev:0,projectAvailability:{},phaseSurfaces:{},cfgCameraDir:null});
  assert.equal(isPhaseSurfaceUnlisted('builder.introduction','alpha'), false, 'no map, nothing unlisted');
  SETTINGS_STATE.BUILDER_SETTINGS.unlistedSurfaces={alpha:{'builder.introduction':true,'builder.guide':'yes'}};
  assert.equal(isPhaseSurfaceUnlisted('builder.introduction','alpha'), true, 'a deployed host withholds it');
  assert.equal(isPhaseSurfaceUnlisted('builder.guide','alpha'), false, 'only a boolean true unlists');
  assert.equal(isPhaseSurfaceUnlisted('builder.introduction','beta'), false, 'one project at a time');
  assert.equal(isPhaseSurfaceEnabled('builder.introduction','alpha'), true, 'unlisted is not switched off: the address still opens it');
  SETTINGS_STATE.BUILDER_SETTINGS.unlistedSurfaces={alpha:['builder.introduction']};
  assert.equal(isPhaseSurfaceUnlisted('builder.introduction','alpha'), false, 'a malformed map unlists nothing');
  SETTINGS_STATE.BUILDER_SETTINGS.unlistedSurfaces={alpha:{'builder.introduction':true}};
  globalThis.location=({hostname:'builder.example.org',search:'',pathname:'/builder'}) as unknown as Location;
  assert.equal(isPhaseSurfaceUnlisted('builder.introduction','alpha'), true, 'the public site withholds it');
  globalThis.location=({hostname:'localhost',search:'',pathname:'/builder.html'}) as unknown as Location;
  assert.equal(isPhaseSurfaceUnlisted('builder.introduction','alpha'), false, 'the workspace shows every surface');
  globalThis.location=savedLocation; setSettings('BUILDER_SETTINGS', before);
});
