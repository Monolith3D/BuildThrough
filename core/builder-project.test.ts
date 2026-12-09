// Builder reads only the public project projection, never the authoring overlay.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { must } from './checked.js';

globalThis.location=({search:'',pathname:'/builder.html'}) as unknown as Location;
const { BUILDER_DOCS_STATE }=await import('./state-builder-docs.js');
const { AUTHORED_STATE }=await import('./state-authored.js');
const { setProject }=await import('./state-project.js');
const { datasetRow }=await import('./state-doubles.support.ts');
const { builderProjectDocValid, loadBuilderProject }=await import('./builder-project.js');

const projected={
  version:1,dataset:'sample',sourceRevision:17,
  geometryRoles:{geo_a:{screw:true}},
  geometryMeta:{geo_a:{description:'Fastener'}},
  geometryAppearances:{},
  phases:{narration:{Assemble:{intro:'Build it.'}}}
};
test('the Builder projection validator', () => {
  if(!builderProjectDocValid(projected)) throw new Error('valid Builder projection was rejected');
  if(builderProjectDocValid({...projected,sourceRevision:-1})) throw new Error('negative source revision was accepted');
  if(builderProjectDocValid({...projected,steps:{private:{}}})) throw new Error('projection validator accepted private fields');
});

test('Builder reads only the public project projection', async () => {
  setProject('DS', datasetRow({seq:'sample'}));
  const calls:string[]=[];
  globalThis.fetch=(async (url:string)=>{
    calls.push(String(url));
    if(String(url).startsWith('/load-builder-project')) return {ok:false,status:404,json:async()=>({})};
    return {ok:true,status:200,json:async()=>projected};
  }) as unknown as typeof globalThis.fetch;
  await loadBuilderProject();
  if(calls.length!==2||!BUILDER_DOCS_STATE._builderProjectStaticFallback) throw new Error('static Builder projection fallback was not used');
  if(must(AUTHORED_STATE.AUTHORED.geometryRoles.geo_a,'geo_a geometry roles').screw!==true) throw new Error('public geometry roles were not loaded');
  for(const field of ('steps groups inserts deletedKeys'.split(' ') as Array<'steps'|'groups'|'inserts'|'deletedKeys'>)){
    if(field==='inserts' ? AUTHORED_STATE.AUTHORED[field].length : Object.keys(AUTHORED_STATE.AUTHORED[field]).length){
      throw new Error('private authoring field was populated: '+field);
    }
  }
});

// The projection load owns the Builder's authored state (core/state-authored.ts beginAuthoredLoad): a
// projection answered for a project replaced meanwhile, or after a newer projection load began, is not installed.
test('a projection fetched for a project the page no longer holds is not installed', async () => {
  setProject('DS', datasetRow({seq:'sample'}));
  const before=AUTHORED_STATE.AUTHORED, project=BUILDER_DOCS_STATE.BUILDER_PROJECT;
  globalThis.fetch=(async ()=>{
    setProject('DS', datasetRow({seq:'other'}));
    return {ok:true,status:200,json:async()=>({ok:true,doc:{...projected,sourceRevision:99}})};
  }) as unknown as typeof globalThis.fetch;
  assert.equal((await loadBuilderProject()).sourceRevision, 99, 'the stale load answers with what it fetched');
  assert.equal(AUTHORED_STATE.AUTHORED, before, 'the stale projection is not installed as the authored document');
  assert.equal(BUILDER_DOCS_STATE.BUILDER_PROJECT, project, 'nor as the Builder project document');
});

test('an older projection load answered last installs nothing', async () => {
  setProject('DS', datasetRow({seq:'sample'}));
  let release: (()=>void)|undefined, calls=0;
  globalThis.fetch=(async ()=>{
    const call=++calls;
    if(call===1) await new Promise<void>(resolve=>{ release=resolve; });
    return {ok:true,status:200,json:async()=>({ok:true,doc:{...projected,sourceRevision:call}})};
  }) as unknown as typeof globalThis.fetch;
  const older=loadBuilderProject();
  while(!release) await new Promise(resolve=>setImmediate(resolve));
  await loadBuilderProject();
  const installed=AUTHORED_STATE.AUTHORED, project=BUILDER_DOCS_STATE.BUILDER_PROJECT;
  assert.equal(project.sourceRevision, 2, 'the newer projection is installed');
  release();
  assert.equal((await older).sourceRevision, 1, 'the older load answers with what it fetched');
  assert.equal(AUTHORED_STATE.AUTHORED, installed, 'without installing it as the authored document');
  assert.equal(BUILDER_DOCS_STATE.BUILDER_PROJECT, project, 'or as the Builder project document');
});

export {};
