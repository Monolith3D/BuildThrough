import { test } from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readJsonSnapshot,jsonSourceHash,copyJsonSourceHash,setJsonSourceHash} from './data-transport.js';
import {fetchConfigureScene} from './configure-storage.js';
import {at,must} from './checked.js';

globalThis.document=({documentElement:{dataset:{}}}) as unknown as Document;
const hash=(text:string)=>createHash('sha256').update(text).digest('hex');
const manifestText='{ "parts": [] }\n',matrixText='{ "rows": [] }\n';
const scene={format:'monolith-configure-scene-v1',version:1,dataset:'sample',_rev:3,
  sourceHashes:{sequence:hash('guide'),matrix:hash(matrixText),manifest:hash(manifestText)},
  stepCount:0,groups:[],roleGroup:{},objects:[],admission:{}};
// The byte snapshots, read by the first test and reused by the later ones.
let manifest:unknown,matrix:unknown;

test('byte identity, local and static transport, strict refusal and fallback',async()=>{
  manifest=await readJsonSnapshot(new Response(manifestText));matrix=await readJsonSnapshot(new Response(matrixText));
  assert.equal(await jsonSourceHash(manifest),hash(manifestText));
  assert.notEqual(await jsonSourceHash(manifest),hash(JSON.stringify(manifest)),'identity binds original bytes');
  const clone=structuredClone(matrix);
  assert.equal(await jsonSourceHash(clone),null);
  copyJsonSourceHash(matrix as object,clone as object);
  assert.equal(await jsonSourceHash(clone),hash(matrixText));
  const calls:{url:RequestInfo|URL;init:RequestInit|undefined}[]=[];
  globalThis.fetch=async(url,init)=>{calls.push({url,init});return Response.json({ok:true,doc:scene});};
  assert.deepEqual(await fetchConfigureScene('sample',manifest,clone),scene);
  assert.equal(calls.length,1,'dependency identity uses already-fetched documents');
  assert.equal(at(calls,0).url,'/load-configure?dataset=sample');
  assert.equal(must(at(calls,0).init,'the first fetch options').cache,'no-store');
  assert.equal(await fetchConfigureScene('sample',{},matrix),null,'unknown source identity keeps full-guide boot');
  assert.equal(calls.length,1);

  const id='c'.repeat(64);document.documentElement.dataset.builderBundle=id;
  globalThis.fetch=async(url,init)=>{calls.push({url,init});return Response.json(scene);};
  assert.deepEqual(await fetchConfigureScene('sample',manifest,matrix),scene);
  assert.equal(must(calls.at(-1),'the last fetch').url,'variants/_configure/sample.json?v='+id);
  assert.equal(must(must(calls.at(-1),'the last fetch').init,'the last fetch options').cache,'default');
  for(const replacement of [{...scene,dataset:'other'},{...scene,steps:[]},
    {...scene,sourceHashes:{...scene.sourceHashes,matrix:hash('{}')}}]){
    globalThis.fetch=async()=>Response.json(replacement);
    await assert.rejects(fetchConfigureScene('sample',manifest,matrix),/invalid|changed/);
  }
  globalThis.fetch=async()=>new Response('',{status:404});
  assert.equal(await fetchConfigureScene('sample',manifest,matrix),null,'old bundles use the guide');
  globalThis.fetch=async()=>Response.json({...scene,sourceHashes:{...scene.sourceHashes,matrix:hash('null')}});
  assert.ok(await fetchConfigureScene('sample',manifest,null));
});

test('local guide projection identifies the canonical source',async()=>{
  // Local guide projection identifies the canonical source even though it strips
  // authoring-only fields. Invalid identity never becomes a trusted digest.
  const projected={_rev:3};setJsonSourceHash(projected,'invalid');
  assert.equal(await jsonSourceHash(projected),null);
  setJsonSourceHash(projected,scene.sourceHashes.sequence);
  assert.equal(await jsonSourceHash(projected),scene.sourceHashes.sequence);
});

test('a timed-out optional preview falls back to the guide',{timeout:5000},async t=>{
  manifest??=await readJsonSnapshot(new Response(manifestText));matrix??=await readJsonSnapshot(new Response(matrixText));
  t.mock.timers.enable({apis:['setTimeout']});
  const turn=():Promise<void>=>new Promise(resolve=>setImmediate(resolve));
  let announceRequest=():void=>{};
  const requested=new Promise<void>(resolve=>{announceRequest=resolve;});
  globalThis.fetch=(async(_url:unknown,{signal}:{signal:AbortSignal})=>new Promise((_resolve,reject)=>{
    signal.addEventListener('abort',()=>reject(new DOMException('Aborted','AbortError')));announceRequest();})) as unknown as typeof globalThis.fetch;
  let scene:unknown='waiting';
  const fetched=fetchConfigureScene('sample',manifest,matrix).then(value=>{scene=value;});
  await requested; t.mock.timers.tick(29999); await turn();
  assert.equal(scene,'waiting','inside the 30 s limit the preview is still waited for');
  t.mock.timers.tick(1);
  await fetched;
  assert.equal(scene,null,'timed-out optional preview falls back to the guide');
});
