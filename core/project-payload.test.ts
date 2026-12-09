// Headless tests for the project download-payload sidecar and its cache probe.
// Run: node core/project-payload.test.ts from the Builder root.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  PAYLOAD_DIALOG_MIN_BYTES,
  fetchProjectPayload,
  markPayloadAccepted,
  normalizePayload,
  payloadAccepted,
  payloadCached,
  payloadPrompt,
  payloadUrl,
  payloadWorthAsking,
} from './project-payload.js';
import { must } from './checked.js';

const eq=(actual:unknown, expected:unknown, msg:string)=>assert.equal(JSON.stringify(actual), JSON.stringify(expected), msg);
const ok:(value:unknown, msg:string)=>asserts value=(value, msg)=>assert.ok(value, msg);

const GLB='variants/projects/alpha/shared.glb';
const DOC={format:'monolith-project-payload-v1', dataset:'alpha', bytes:64773932, probe:[GLB], assets:[]};

function store(){
  const map=new Map<string,string>();
  return {getItem:(k:string)=>map.has(k)?must(map.get(k),'stored '+k):null, setItem:(k:string,v:unknown)=>{ map.set(k,String(v)); }, _map:map};
}
function brokenStore(){
  return {getItem:()=>{ throw new Error('blocked'); }, setItem:()=>{ throw new Error('blocked'); }};
}

test('sidecar reading', () => {
  // --- sidecar reading ---------------------------------------------------------
  eq(payloadUrl('variants/projects/alpha'), 'variants/projects/alpha/payload.json', 'the sidecar sits beside the project');
  eq(payloadUrl('variants/projects/alpha/'), 'variants/projects/alpha/payload.json', 'a trailing slash is not doubled');
  eq(normalizePayload(DOC), {dataset:'alpha', bytes:64773932, probe:[GLB]}, 'a good sidecar normalizes to size + probe');
  eq(normalizePayload({...DOC, format:'other'}), null, 'a foreign format is rejected');
  eq(normalizePayload({...DOC, bytes:0}), null, 'a zero size is rejected');
  eq(normalizePayload({...DOC, bytes:'nope'}), null, 'a non-numeric size is rejected');
  eq(normalizePayload(null), null, 'a missing sidecar is a null');
  eq(normalizePayload([DOC]), null, 'an array is not a sidecar');
  eq(must(normalizePayload({...DOC, probe:['a', 7, '']}),'normalized payload').probe, ['a'], 'only usable probe paths survive');
  eq(must(normalizePayload({...DOC, probe:undefined}),'normalized payload').probe, [], 'a sidecar with no probe list reads as empty');
});

test('threshold', () => {
  // --- threshold ---------------------------------------------------------------
  ok(payloadWorthAsking(normalizePayload(DOC)), 'a 62 MB project is worth asking about');
  eq(payloadWorthAsking(normalizePayload({...DOC, bytes:1024*1024})), false, 'a 1 MB project is not');
  eq(payloadWorthAsking(null), false, 'no sidecar means no question');
  ok(PAYLOAD_DIALOG_MIN_BYTES>0, 'the threshold is a real number');
});

test('session acceptance', () => {
  // --- session acceptance ------------------------------------------------------
  const s=store();
  eq(payloadAccepted('alpha', s), false, 'nothing is accepted at the start of a session');
  markPayloadAccepted('alpha', s);
  ok(payloadAccepted('alpha', s), 'a yes is remembered for the session');
  eq(payloadAccepted('beta', s), false, 'a yes covers only the project it was given for');
  markPayloadAccepted('alpha', s);
  eq(JSON.parse(must(s._map.get('monolith_builder_payload_ok'),'accepted projects')), ['alpha'], 'accepting twice does not duplicate');
  eq(payloadAccepted('', s), false, 'an empty dataset is never accepted');
  const broken=brokenStore();
  eq(payloadAccepted('alpha', broken), false, 'a storage that throws reads as not accepted');
  markPayloadAccepted('alpha', broken);   // must not throw
  eq(payloadAccepted('alpha', null), false, 'no storage at all reads as not accepted');
});

test('cache probe', async () => {
  // --- cache probe -------------------------------------------------------------
  const cachedFetch=async(url:string, init?:RequestInit)=>{
    if(init&&init.cache==='only-if-cached') return {ok:true, url};
    throw new Error('unexpected network fetch');
  };
  const missFetch=async(_url:RequestInfo|URL, init?:RequestInit)=>{
    if(init&&init.cache==='only-if-cached') throw new TypeError('Failed to fetch');
    throw new Error('unexpected network fetch');
  };
  ok(await payloadCached([GLB], (cachedFetch) as unknown as typeof fetch), 'a cache hit on every probe reads as cached');
  eq(await payloadCached([GLB], missFetch), false, 'a rejected probe reads as not cached');
  eq(await payloadCached([GLB], (async()=>({ok:false, status:504})) as unknown as typeof fetch), false, 'a non-ok probe reads as not cached');
  eq(await payloadCached([], (cachedFetch) as unknown as typeof fetch), false, 'an empty probe list is never assumed cached');
  eq(await payloadCached([GLB], null), false, 'without fetch nothing can be called cached');
  let probeInit:RequestInit|null=null;
  await payloadCached([GLB], (async(_url:string, init:RequestInit)=>{ probeInit=init; return {ok:true}; }) as unknown as typeof fetch);
  eq(probeInit, {cache:'only-if-cached', mode:'same-origin'}, 'the probe never touches the network');
});

test('sidecar fetch', async () => {
  // --- sidecar fetch -----------------------------------------------------------
  eq(await fetchProjectPayload('variants/projects/alpha/', (async()=>({ok:true, json:async()=>DOC})) as unknown as typeof fetch),
    {dataset:'alpha', bytes:64773932, probe:[GLB]}, 'a served sidecar is read');
  eq(await fetchProjectPayload('variants/projects/alpha/', (async()=>({ok:false, status:404})) as unknown as typeof fetch), null, 'a 404 sidecar is a null');
  eq(await fetchProjectPayload('variants/projects/alpha/', async()=>{ throw new Error('offline'); }), null, 'a failed fetch is a null, never a throw');
  eq(await fetchProjectPayload('', (async()=>({ok:true, json:async()=>DOC})) as unknown as typeof fetch), null, 'no base means no sidecar');
});

test('the whole decision', async () => {
  // --- the whole decision ------------------------------------------------------
  const serve=(doc:unknown)=>async(_url:string, init?:RequestInit)=>{
    if(init&&init.cache==='only-if-cached') throw new TypeError('Failed to fetch');
    return {ok:true, json:async()=>doc};
  };
  const warm=(doc:unknown)=>async(_url:string, init?:RequestInit)=>{
    if(init&&init.cache==='only-if-cached') return {ok:true};
    return {ok:true, json:async()=>doc};
  };
  eq(must(await payloadPrompt({base:'p/', dataset:'alpha', fetchImpl:(serve(DOC)) as unknown as typeof fetch, store:store()}),'payload prompt').bytes, 64773932,
    'a cold, large, unaccepted project asks');
  eq(await payloadPrompt({base:'p/', dataset:'alpha', fetchImpl:(warm(DOC)) as unknown as typeof fetch, store:store()}), null,
    'a cached project stays silent');
  eq(await payloadPrompt({base:'p/', dataset:'alpha', fetchImpl:(serve({...DOC, bytes:1024})) as unknown as typeof fetch, store:store()}), null,
    'a small project stays silent');
  eq(await payloadPrompt({base:'p/', dataset:'alpha', fetchImpl:(serve(null)) as unknown as typeof fetch, store:store()}), null,
    'a project with no sidecar stays silent');
  const accepted=store();
  markPayloadAccepted('alpha', accepted);
  eq(await payloadPrompt({base:'p/', dataset:'alpha', fetchImpl:(serve(DOC)) as unknown as typeof fetch, store:accepted}), null,
    'a project already accepted this session is not asked about again');
  eq(await payloadPrompt({base:'p/', dataset:'alpha', fetchImpl:(serve(DOC)) as unknown as typeof fetch, store:store(), minBytes:1e12}), null,
    'a raised threshold silences the question');
});
