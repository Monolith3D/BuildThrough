// A frame context whose sections arrive after a step was framed announces it, and the surface that owns the framing
// measures again: the Builder forgets its fits (core/consumer-fit.ts forgetFits), so a fit warmed while the sections
// were loading is not reused for the drawn context. The run-fit cache is warmed with the native measurement before the
// responses are released, then compared with a fresh measurement.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { must } from './checked.js';
import { profileResponse, record, until, vertices } from './frame-context-driver.support.ts';

const THREE=await import('three');
const { ST }=await import('./state.js');
const { setConfiguration }=await import('./state-configuration.js');
const { setModel }=await import('./state-model.js');
const { setSequence }=await import('./state-sequence.js');
const { smartObjectDriver }=await import('./smart-objects.js');
const { cachedRunFitSamples, fitSamples, forgetFits }=await import('./consumer-fit.js');
// Looked up, not destructured: a driver without the announcement fails below on the stale fit, not on a missing name.
const driverModule:{setFrameContextHooks?:(hooks:{ready?:(()=>void)|null})=>void}=await import('./frame-context-driver.js');

test('geometry that arrives after a fit is announced, and the next fit measures the drawn context', async () => {
  setConfiguration('treeCfg', {type:'FL'});
  const held:(()=>void)[]=[];
  globalThis.fetch=((url:string)=>new Promise<Response>(resolve=>held.push(()=>resolve(profileResponse(url))))) as unknown as typeof globalThis.fetch;
  let announced=0;
  // The Builder's own wiring (builder/app.ts): forget the fits, then its build seam frames again.
  driverModule.setFrameContextHooks?.({ready:()=>{ announced++; forgetFits(); }});

  const cell=new THREE.Group(), spread=new THREE.Group(); spread.add(cell);
  ST.spreadRoot=spread;
  const instance=must(must(smartObjectDriver('frame-context'),'the driver').create({record,stageId:'stage',vi:0,parent:cell}),'the instance');
  const mesh=must(instance.meshes[0],'its mesh');
  cell.add(mesh);
  setModel('registry', new Map([['frame-context|corner',{meshes:[mesh],members:new Set([0]),vi:0,name:'Printer frame'}]]) as never);
  setModel('cells', [{group:cell,root:cell}] as never);
  setSequence('SEQ', {steps:[],groups:[],roleGroup:{}}); setSequence('seqRev', 1);
  const measure=()=>fitSamples(undefined,{asIs:true});
  const fit=()=>cachedRunFitSamples('consumer|0|0',measure,cell);

  const warmed=fit();
  assert.equal(vertices(mesh.geometry),0,'the step was framed while its context was still loading');
  assert.ok(warmed.box.isEmpty(),'that fit holds nothing of the context');
  await until(()=>held.length>=7,'the section requests');
  for(const release of held) release();
  await until(()=>vertices(mesh.geometry)>0,'the context to draw');
  const after=fit(), fresh=measure();
  assert.ok(!fresh.box.isEmpty(),'a fresh measurement holds the drawn context');
  assert.deepEqual([after.box.min.toArray(),after.box.max.toArray()],[fresh.box.min.toArray(),fresh.box.max.toArray()],'the next fit is the fresh measurement, not the one warmed before the context was drawn');
  assert.equal(announced,1,'the late geometry is announced once');
});
