// Headless tests for required project data loading.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { must } from './checked.js';

globalThis.location=({search:'',pathname:'/builder.html'}) as unknown as Location;
const { fetchRequiredJson, loadDataset }=await import('./boot.js');
const { AUTHORED_STATE, setAuthored }=await import('./state-authored.js');
const { SEQUENCE_STATE, setSequence }=await import('./state-sequence.js');
// The loaded sequence, read where the test expects it present (the owner types it nullable).
const loadedSeq=()=>must(SEQUENCE_STATE.SEQ,'the loaded sequence');
const { setProject }=await import('./state-project.js');
const { datasetRow }=await import('./state-doubles.support.ts');

// fetchRequiredJson now takes a DOCUMENT VALIDATOR - every reason to refuse
// the document, in its own words - rather than a boolean, so a refusal can name
// the file and the field instead of saying "an invalid shape". core/doc-check.ts.
const bindingsValidator=(doc:unknown)=>typeof doc==='object'&&doc!==null&&'bindings' in doc&&doc.bindings ? [] : ['bindings: must be an object of source material -> library material'];

test('required JSON is returned, and a missing or invalid one fails visibly', async ()=>{
  globalThis.fetch=(async()=>({ok:true,json:async()=>({version:1,bindings:{source:'target'}})})) as unknown as typeof globalThis.fetch;
  const valid=await fetchRequiredJson('material_bindings.json','Project material bindings',bindingsValidator);
  assert.ok((valid as {bindings:{source:string}}).bindings.source==='target', 'valid required JSON was not returned');

  globalThis.fetch=(async()=>({ok:false,status:404,json:async()=>({})})) as unknown as typeof globalThis.fetch;
  let missing='';
  try{ await fetchRequiredJson('material_bindings.json','Project material bindings',()=>[]); }
  catch(error){ missing=String((error as Error|null)?.message||error); }
  assert.ok(missing==='Project material bindings HTTP 404', 'missing required JSON did not fail visibly: '+missing);

  globalThis.fetch=(async()=>({ok:true,json:async()=>({version:1})})) as unknown as typeof globalThis.fetch;
  let invalid='';
  try{ await fetchRequiredJson('material_bindings.json','Project material bindings',bindingsValidator); }
  catch(error){ invalid=String((error as Error|null)?.message||error); }
  assert.ok(invalid==='Project material bindings (material_bindings.json) cannot be loaded - 1 problem: bindings: must be an object of source material -> library material',
    'invalid required JSON did not name the file and the field: '+invalid);
});

// OPTIONAL MEANS ABSENT. A face-group or smart-object file that is missing (no path, or HTTP 404) is
// the fallback. One that is present but malformed, or that fails for any other reason, is refused with
// its own text, exactly as a required document is, instead of reading as "no faces" or "no belts".
test('optional JSON falls back only when it is absent', async ()=>{
  const { fetchOptionalJson }=await import('./boot.js');
  const fallback={format:'monolith-face-groups-v1',groups:{}};
  const faceValidator=(doc:unknown)=>typeof doc==='object'&&doc!==null&&'groups' in doc ? [] : ['must be a monolith-face-groups-v1 document with a groups object'];
  const refusal=async(run:()=>Promise<unknown>)=>{
    try{ await run(); }
    catch(error){ return String((error as Error|null)?.message||error); }
    return '';
  };

  let requested=0;
  globalThis.fetch=(async()=>{ requested++; return {ok:true,json:async()=>({groups:{a:{}}})}; }) as unknown as typeof globalThis.fetch;
  assert.equal(await fetchOptionalJson(undefined,'Project face groups',fallback,faceValidator),fallback,'no path is absent');
  assert.equal(requested,0,'and asks for nothing');

  // A packaged Builder that does not list the file has none: its host would answer with the page and a 200.
  const previousDocument=globalThis.document;
  globalThis.document=({
    documentElement:{dataset:{builderBundle:'c'.repeat(64)}},
    getElementById:(id:string)=>id==='builder-data-identity'?{textContent:JSON.stringify({version:2,files:{}})}:null
  }) as unknown as Document;
  try{
    assert.equal(await fetchOptionalJson('variants/projects/x/face_groups.json','Project face groups',fallback,faceValidator),fallback,'a file the bundle does not carry is absent');
    assert.equal(requested,0,'and is never fetched');
  }finally{ globalThis.document=previousDocument; }

  globalThis.fetch=(async()=>({ok:false,status:404,json:async()=>({})})) as unknown as typeof globalThis.fetch;
  assert.equal(await fetchOptionalJson('face_groups.json','Project face groups',fallback,faceValidator),fallback,'a 404 is absent');

  globalThis.fetch=(async()=>({ok:true,json:async()=>({groups:{a:{}}})})) as unknown as typeof globalThis.fetch;
  assert.deepEqual(await fetchOptionalJson('face_groups.json','Project face groups',fallback,faceValidator),{groups:{a:{}}},'a valid document is returned');

  globalThis.fetch=(async()=>({ok:true,json:async()=>({format:'something-else'})})) as unknown as typeof globalThis.fetch;
  assert.equal(await refusal(()=>fetchOptionalJson('face_groups.json','Project face groups',fallback,faceValidator)),
    'Project face groups (face_groups.json) cannot be loaded - 1 problem: must be a monolith-face-groups-v1 document with a groups object',
    'a present but invalid document fails with its refusal text');

  globalThis.fetch=(async()=>({ok:true,json:async()=>{ throw new SyntaxError('Unexpected token'); }})) as unknown as typeof globalThis.fetch;
  assert.equal(await refusal(()=>fetchOptionalJson('smart_objects.json','Project smart objects',null)),
    'Project smart objects is not valid JSON: Unexpected token','a present but unreadable document fails');

  globalThis.fetch=(async()=>({ok:false,status:500,json:async()=>({})})) as unknown as typeof globalThis.fetch;
  assert.equal(await refusal(()=>fetchOptionalJson('smart_objects.json','Project smart objects',null)),
    'Project smart objects HTTP 500','a server failure is not absence');

  globalThis.fetch=(async()=>{ throw new TypeError('Failed to fetch'); });
  assert.equal(await refusal(()=>fetchOptionalJson('smart_objects.json','Project smart objects',null)),
    'Project smart objects could not be fetched: Failed to fetch','a network failure is not absence');
});

// Empty projects belong to the caller. Shared boot must not apply a previous
// project's overlay or silently enter Builder recovery on a Builder page.
test('empty projects belong to the caller', async ()=>{
  const { defaultSEQ }=await import('./sequence-storage.js');
  setProject('DS', datasetRow({empty:true}));
  setSequence('SEQ', defaultSEQ());
  setAuthored('AUTHORED', {v:1,_rev:0,steps:{},groups:{},geometryRoles:{},roleGroup:{},deletedKeys:{},
    inserts:[{id:'ins_previous',payload:{title:'Previous project'}}],_insSeq:1});
  const previous=JSON.stringify(AUTHORED_STATE.AUTHORED);
  const calls:string[]=[];
  await loadDataset({loadAsync:async()=>{throw new Error('empty project must not load meshes');}}, {
    loadUI:()=>calls.push('ui'),
    loadEmptySequence:()=>{calls.push('empty');setSequence('SEQ', defaultSEQ());loadedSeq().subassembly='Caller-owned empty';},
    loadProjectData:()=>{throw new Error('empty project must not fetch project data');},
    loadSequence:()=>{throw new Error('empty project must not fetch a sequence');},
    layout:()=>calls.push('layout')
  });
  assert.deepEqual(calls,['ui','empty','layout']);
  assert.equal(loadedSeq().subassembly,'Caller-owned empty');
  assert.equal(loadedSeq().steps.length,0);
  assert.equal(JSON.stringify(AUTHORED_STATE.AUTHORED),previous);
});
