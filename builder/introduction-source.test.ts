// THE PROJECT INTRODUCTION: the contracts the surface keeps, pinned against the sources.
//
// The page is a Plan surface BEFORE Guided setup for a project that has not been configured. What
// it must never do: sit in front of a deep link (a code in the address is a build, and a build never
// sees the page), hide the scene it sits over, scroll (its pages are switched, never scrolled),
// count as a configured project (it shows a presentation build through VIEW_BUILD, never BUILD), or
// leave a part where it flew it. Run from the repo root:
//   node builder/introduction-source.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PHASE_SURFACES } from '../core/phase-surface-policy.js';
import { at } from '../core/checked.js';

// ── where the page sits in the journey ──────────────────────────────────────────────────────
test('where the page sits in the journey', () => {
  const intro=PHASE_SURFACES.findIndex(surface=>surface.id==='builder.introduction'), guide=PHASE_SURFACES.findIndex(surface=>surface.id==='builder.guide');
  assert.ok(intro>=0&&guide>=0&&intro<guide, 'Introduction is a Plan surface listed before Guided setup');
  assert.equal(at(PHASE_SURFACES,intro).phase,'Plan');
  assert.equal(at(PHASE_SURFACES,intro).capability,'introduction');
  assert.equal(at(PHASE_SURFACES,intro).projectScoped,true);
});


// ── phase-surface availability honours the capability ───────────────────────────────────────
globalThis.location=({search:'',pathname:'/builder.html'}) as unknown as Location;
const store:Record<string,string>={};
globalThis.localStorage=({getItem:(k:string)=>store[k]??null,setItem:(k:string,v:unknown)=>{store[k]=String(v);},removeItem:(k:string)=>{delete store[k];}}) as unknown as Storage;
const { setAuthored }=await import('../core/state-authored.js');
const { partial }=await import('../core/state-doubles.support.ts');
const { phaseSurfaceAvailability, projectSurfacePhase, phaseSurfaceDefaultEnabled }=await import('../core/phase-surfaces.js');

test('phase-surface availability honours the capability', () => {
  setAuthored('AUTHORED', partial<import('../core/state-authored.js').AuthoredDocument>({}));
  assert.deepEqual([...phaseSurfaceAvailability({introduction:true, guide:true, configure:true})], ['builder.introduction','builder.guide','builder.configure']);
  assert.deepEqual([...phaseSurfaceAvailability({introduction:false, guide:true})], ['builder.guide']);
  assert.equal(projectSurfacePhase('builder.introduction'), 'Plan');
  assert.equal(phaseSurfaceDefaultEnabled('builder.introduction','example'), true);
  assert.equal(phaseSurfaceDefaultEnabled('builder.introduction',''), false);
});
