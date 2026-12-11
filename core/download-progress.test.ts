// Headless tests for the project payload sidecar and the asset download progress it seeds.
// Run: node core/download-progress.test.ts from the Builder root.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fetchProjectPayload, normalizePayload, payloadUrl } from './project-payload.js';
import {
  activeDownloadTracker,
  createDownloadTracker,
  createTrackedGltfLoader,
  expectedBootAssetKeys,
  followDownloads,
  formatByteProgress,
  normalizeAssetKey,
  readResponseBytes,
  setActiveDownloadTracker,
  trackFetchResponse,
  uncompressedContentLength,
} from './download-progress.js';
import { fetchData, readJsonSnapshot } from './data-transport.js';
import { updateAssetDownloadPill, updateLoadingOverlayProgress } from './status-chrome.js';
import { datasetRow } from './state-doubles.support.ts';
import { must } from './checked.js';

const eq=(actual:unknown, expected:unknown, msg:string)=>assert.equal(JSON.stringify(actual), JSON.stringify(expected), msg);

const GLB='variants/projects/alpha/shared.glb';
const MANIFEST='variants/projects/alpha/manifest.json';
const DOC={format:'monolith-project-payload-v1', dataset:'alpha', bytes:64773932, probe:[GLB], assets:[{path:GLB, bytes:64000000}, {path:MANIFEST, bytes:773932}]};

const MB=1024*1024;

function bytesOf(size:number, fill=7):Uint8Array{ return new Uint8Array(size).fill(fill); }

function chunkedResponse(chunks:Uint8Array[], headers:Record<string,string>={}, status=200):Response{
  let index=0;
  const body=new ReadableStream<Uint8Array>({
    pull(controller){
      const next=chunks[index++];
      if(next) controller.enqueue(next); else controller.close();
    },
  });
  return new Response(body, {status, headers});
}

function failingResponse(first:Uint8Array):Response{
  let sent=false;
  const body=new ReadableStream<Uint8Array>({
    pull(controller){
      if(!sent){ sent=true; controller.enqueue(first); return; }
      controller.error(new Error('connection reset'));
    },
  });
  return new Response(body, {status:200});
}

test('sidecar reading', () => {
  eq(payloadUrl('variants/projects/alpha'), 'variants/projects/alpha/payload.json', 'the sidecar sits beside the project');
  eq(payloadUrl('variants/projects/alpha/'), 'variants/projects/alpha/payload.json', 'a trailing slash is not doubled');
  eq(normalizePayload(DOC), {dataset:'alpha', bytes:64773932, probe:[GLB], assets:DOC.assets}, 'a good sidecar normalizes to size, probe and asset rows');
  eq(normalizePayload({...DOC, format:'other'}), null, 'a foreign format is rejected');
  eq(normalizePayload({...DOC, bytes:0}), null, 'a zero size is rejected');
  eq(normalizePayload({...DOC, bytes:'nope'}), null, 'a non-numeric size is rejected');
  eq(normalizePayload(null), null, 'a missing sidecar is a null');
  eq(normalizePayload([DOC]), null, 'an array is not a sidecar');
  eq(must(normalizePayload({...DOC, probe:['a', 7, '']}),'normalized payload').probe, ['a'], 'only usable probe paths survive');
  eq(must(normalizePayload({...DOC, probe:undefined}),'normalized payload').probe, [], 'a sidecar with no probe list reads as empty');
  eq(must(normalizePayload({...DOC, assets:undefined}),'normalized payload').assets, [], 'a sidecar with no asset list reads as empty');
  eq(must(normalizePayload({...DOC, assets:[
    {path:GLB, bytes:10}, {path:'', bytes:10}, {path:7, bytes:10}, {path:'a', bytes:-1}, {path:'b', bytes:1.5}, {path:'c', bytes:'x'}, null, [], {path:'d', bytes:0},
  ]}),'normalized payload').assets, [{path:GLB, bytes:10}, {path:'d', bytes:0}], 'only rows with a path and a whole non-negative size survive');
});

test('sidecar fetch', async () => {
  eq(await fetchProjectPayload('variants/projects/alpha/', (async()=>({ok:true, json:async()=>DOC})) as unknown as typeof fetch),
    normalizePayload(DOC), 'a served sidecar is read');
  eq(await fetchProjectPayload('variants/projects/alpha/', (async()=>({ok:false, status:404})) as unknown as typeof fetch), null, 'a 404 sidecar is a null');
  eq(await fetchProjectPayload('variants/projects/alpha/', async()=>{ throw new Error('offline'); }), null, 'a failed fetch is a null, never a throw');
  eq(await fetchProjectPayload('', (async()=>({ok:true, json:async()=>DOC})) as unknown as typeof fetch), null, 'no base means no sidecar');
  eq(await fetchProjectPayload('variants/projects/alpha/', null), null, 'without fetch there is no sidecar');
});

test('the download consent question is gone', async () => {
  const payload=await import('./project-payload.js');
  const gallery=await import('../builder/project-gallery.js');
  for(const name of ['payloadPrompt', 'markPayloadAccepted', 'payloadAccepted', 'payloadCached', 'payloadWorthAsking', 'PAYLOAD_DIALOG_MIN_BYTES'])
    assert.ok(!(name in payload), 'the sidecar module no longer offers '+name);
  eq(Object.keys(gallery).sort(), ['admittedProject', 'navigateToProject', 'needsProjectRuntime'],
    'the gallery offers no download confirmation, so Configure and About open straight away');
});

test('byte progress copy', () => {
  eq(formatByteProgress(12.3*MB, 64.8*MB), 'Downloading 3D assets · 12.3 / 64.8 MB', 'megabytes carry one decimal');
  eq(formatByteProgress(0, 64.8*MB), 'Downloading 3D assets · 0.0 / 64.8 MB', 'a started download reads from zero');
  eq(formatByteProgress(70*MB, 64.8*MB), 'Downloading 3D assets · 64.8 / 64.8 MB', 'progress never reads past the total');
  eq(formatByteProgress(-5, 64.8*MB), 'Downloading 3D assets · 0.0 / 64.8 MB', 'progress never reads below zero');
  eq(formatByteProgress(20*1024, 80*1024), 'Downloading 3D assets · 20 / 80 KB', 'a total under 0.1 MB reads in kilobytes');
  eq(formatByteProgress(0, 100), 'Downloading 3D assets · 0 / 1 KB', 'a tiny total never reads as zero kilobytes');
  eq(formatByteProgress(100*1024, 100*1024), 'Downloading 3D assets · 0.1 / 0.1 MB', '0.1 MB is the switch to megabytes');
  eq(formatByteProgress(3.25*MB, null), 'Downloading 3D assets · 3.3 MB', 'an unknown total shows the bytes so far');
  eq(formatByteProgress(300, null), 'Downloading 3D assets · 1 KB', 'a small unknown download shows at least one kilobyte');
  eq(formatByteProgress(0, null), '', 'nothing downloaded and no total reads as nothing');
  eq(formatByteProgress(0, 0), '', 'a zero total reads as nothing');
  eq(formatByteProgress(1*MB, 2*MB, 'Downloading Sample'), 'Downloading Sample · 1.0 / 2.0 MB', 'the label is the caller\'s');
});

test('asset keys', () => {
  const runtime='a'.repeat(64);
  eq(normalizeAssetKey(`./_runtime/${runtime}/${GLB}`), GLB, 'a sealed runtime URL matches its logical path');
  eq(normalizeAssetKey('./'+GLB), GLB, 'a leading ./ is dropped');
  eq(normalizeAssetKey('/'+GLB), GLB, 'a leading / is dropped');
  eq(normalizeAssetKey(MANIFEST+'?v='+runtime+'#x'), MANIFEST, 'query and fragment are dropped');
  eq(normalizeAssetKey('_runtime/short/'+GLB), '_runtime/short/'+GLB, 'only a real runtime id is stripped');
});

test('content length is trusted only for uncompressed bodies', () => {
  const headers=(entries:Record<string,string>)=>({headers:new Headers(entries)});
  eq(uncompressedContentLength(headers({'content-length':'2048'})), 2048, 'a plain body length is its size');
  eq(uncompressedContentLength(headers({'content-length':'2048', 'content-encoding':'identity'})), 2048, 'identity encoding is plain');
  eq(uncompressedContentLength(headers({'content-length':'2048', 'content-encoding':' BR '})), null, 'a brotli length counts wire bytes, not the bytes read');
  eq(uncompressedContentLength(headers({'content-length':'2048', 'content-encoding':'gzip'})), null, 'a gzip length counts wire bytes too');
  eq(uncompressedContentLength(headers({})), null, 'no length is unknown');
  eq(uncompressedContentLength(headers({'content-length':'0'})), null, 'a zero length is unknown');
  eq(uncompressedContentLength(headers({'content-length':'nope'})), null, 'a broken length is unknown');
  eq(uncompressedContentLength({} as Response), null, 'a response without headers is unknown');
});

test('expected boot assets', () => {
  const ds=datasetRow({
    base:'variants/projects/alpha/', seq:'alpha', instanced:true, lib:GLB, libParts:['variants/projects/alpha/shared.part1.bin'],
    manifest:MANIFEST, appearances:'variants/projects/alpha/appearances.json', materialBindings:'variants/projects/alpha/material_bindings.json',
    faceGroups:'variants/projects/alpha/face_groups.json', smartObjects:'variants/projects/alpha/smart_objects.json',
    matrix:'variants/projects/alpha/decision_matrix.json', sceneLibraries:['variants/projects/alpha/scene.glb'],
    modelChunks:{'variants/projects/alpha/big.glb':['variants/projects/alpha/big.0.bin', 'variants/projects/alpha/big.1.bin']},
  });
  const keys=expectedBootAssetKeys(ds, 'builder', true);
  for(const key of [GLB, 'variants/projects/alpha/shared.part1.bin', MANIFEST, 'variants/projects/alpha/appearances.json',
    'variants/projects/alpha/material_bindings.json', 'variants/projects/alpha/face_groups.json', 'variants/projects/alpha/smart_objects.json',
    'variants/_builder_project/alpha.json', 'variants/_builder_copy/alpha.json', 'variants/_look/alpha.json', 'variants/_sequence/alpha.json',
    'variants/projects/alpha/decision_matrix.json', 'variants/projects/alpha/scene.glb', 'variants/projects/alpha/big.0.bin', 'variants/projects/alpha/big.1.bin'])
    assert.ok(keys.has(key), 'boot waits for '+key);
  for(const key of ['variants/projects/alpha/thumbnail.jpg', 'variants/projects/alpha/derived/bom.json', 'variants/projects/alpha/derived/provenance.json',
    'variants/_forms/alpha.json', 'variants/_configure/alpha.json'])
    assert.ok(!keys.has(key), 'boot never waits for '+key);
  assert.ok(!expectedBootAssetKeys(ds, 'about', true).has('variants/projects/alpha/decision_matrix.json'), 'About does not load the decision tree');
  assert.ok(!expectedBootAssetKeys(ds, 'builder', false).has('variants/_sequence/alpha.json'), 'a local page reads its guide from the server');
  const { instanced: _instanced, ...flat }=ds;
  assert.ok(!expectedBootAssetKeys(datasetRow(flat), 'builder', true).has(GLB), 'a non-instanced project boots without the mesh library');
});

test('a static Configure boot waits for the assembled preview, not the guide', () => {
  const ds=datasetRow({base:'variants/projects/alpha/', seq:'alpha', manifest:MANIFEST});
  const config=expectedBootAssetKeys(ds, 'config', true, 'alpha_ds');
  assert.ok(config.has('variants/_configure/alpha_ds.json'), 'Configure waits for its assembled preview');
  assert.ok(!config.has('variants/_sequence/alpha.json'), 'Configure never loads the guide');
  assert.ok(expectedBootAssetKeys(ds, 'config', true).has('variants/_configure/alpha.json'), 'the preview key falls back to the guide name');
  const builder=expectedBootAssetKeys(ds, 'builder', true, 'alpha_ds');
  assert.ok(builder.has('variants/_sequence/alpha.json'), 'the guide view waits for the guide');
  assert.ok(![...builder].some(key=>key.startsWith('variants/_configure/')), 'the guide view never loads the assembled preview');
});

test('a payload seeds the bar before bytes arrive, without backwards jumps', () => {
  const tracker=createDownloadTracker();
  const seen:number[]=[];
  tracker.subscribe(snap=>{ if(snap.fraction!==null) seen.push(snap.fraction); });
  tracker.seed(DOC.assets, new Set([GLB, MANIFEST]));
  let snap=tracker.snapshot();
  eq([snap.loaded, snap.total, snap.fraction, snap.started, snap.active], [0, 64773932, 0, 0, false], 'the full total is known before anything starts');
  const glb=tracker.begin('./_runtime/'+'b'.repeat(64)+'/'+GLB, null);
  glb.advance(32000000);
  snap=tracker.snapshot();
  eq([snap.total, snap.started, snap.active], [64773932, 1, true], 'a compressed transfer still has its payload size');
  const manifest=tracker.begin(MANIFEST+'?v=1', 5);
  manifest.advance(773932);
  manifest.finish();
  glb.advance(32000000);
  glb.finish();
  snap=tracker.snapshot();
  eq([snap.loaded, snap.total, snap.fraction, snap.active], [64773932, 64773932, 1, false], 'every expected byte arrived');
  assert.ok(seen.every((value, index)=>index===0||value>=must(seen[index-1], 'previous')), 'the bar never moves backwards');
});

test('a fetch that starts before the payload resolves keeps its bytes', () => {
  const tracker=createDownloadTracker();
  const glb=tracker.begin(GLB, null);
  glb.advance(1000);
  eq(tracker.snapshot().total, null, 'an unknown compressed size is indeterminate');
  eq(tracker.snapshot().loaded, 1000, 'but its bytes are counted');
  tracker.seed(DOC.assets, new Set([GLB, MANIFEST]));
  const snap=tracker.snapshot();
  eq([snap.loaded, snap.total], [1000, 64773932], 'the late payload upgrades the running transfer and adds the pending one');
  glb.advance(64000000-1000);
  glb.finish();
  tracker.pruneSeeded();
  eq(tracker.snapshot().fraction, 1, 'a file never fetched is pruned and the bar completes');
});

test('a live uncompressed Content-Length outranks a stale payload size', () => {
  const stale=[{path:MANIFEST, bytes:100}];
  const before=createDownloadTracker();
  before.seed(stale, new Set([MANIFEST]));
  before.begin(MANIFEST, 1000).advance(100);
  eq([before.snapshot().total, before.snapshot().fraction], [1000, 0.1], 'a stale payload seen first does not shrink the header total');
  const after=createDownloadTracker();
  const live=after.begin(MANIFEST, 1000);
  after.seed(stale, new Set([MANIFEST]));
  live.advance(100);
  eq([after.snapshot().total, after.snapshot().fraction], [1000, 0.1], 'a stale payload seen later does not overwrite the header total');
});

test('a late payload sizes a running compressed transfer even outside the expected keys', () => {
  const tracker=createDownloadTracker();
  const glb=tracker.begin(GLB, null);
  glb.advance(1000);
  tracker.seed(DOC.assets, new Set([MANIFEST]));
  const snap=tracker.snapshot();
  eq([snap.loaded, snap.total], [1000, 64773932], 'the running transfer takes its payload size and keeps its bytes');
});

test('totals from headers, compression and failures', () => {
  const brotli=createDownloadTracker();
  brotli.begin(GLB, uncompressedContentLength({headers:new Headers({'content-length':'100', 'content-encoding':'br'})})).advance(400);
  eq([brotli.snapshot().total, brotli.snapshot().fraction, brotli.snapshot().loaded], [null, null, 400], 'brotli without a payload is indeterminate but counts');

  const known=createDownloadTracker();
  known.seed(DOC.assets);
  const handle=known.begin(GLB, null);
  handle.advance(1000);
  eq(known.snapshot().total, 64000000+773932, 'every payload row seeds the total when no keys are named');
  eq(known.snapshot().fraction, 1000/(64000000+773932), 'brotli with a payload is exact');

  const plain=createDownloadTracker();
  const half=plain.begin(MANIFEST, 2000);
  half.advance(1000);
  eq([plain.snapshot().total, plain.snapshot().fraction], [2000, 0.5], 'a plain Content-Length is a real total');
  half.advance(3000);
  eq([plain.snapshot().total, plain.snapshot().fraction], [4000, 1], 'a body longer than its header grows the total, never past 100%');

  const failing=createDownloadTracker();
  failing.seed(DOC.assets, new Set([GLB, MANIFEST]));
  const broken=failing.begin(MANIFEST, null);
  broken.advance(10);
  broken.fail();
  broken.advance(10);
  const glb=failing.begin(GLB, null);
  glb.advance(64000000);
  glb.finish();
  eq(failing.snapshot().fraction, 1, 'a failed optional file does not hold the bar back');
  eq(failing.snapshot().loaded, 64000010, 'nothing is counted after a transfer settles');

  const absent=createDownloadTracker();
  absent.seed(DOC.assets, new Set([GLB, MANIFEST]));
  absent.begin(GLB, null).finish();
  assert.ok(must(absent.snapshot().fraction, 'fraction')<1, 'a seeded file not yet fetched holds the bar');
  absent.pruneSeeded();
  eq(absent.snapshot().fraction, null, 'an empty transfer leaves nothing to measure');

  const repeat=createDownloadTracker();
  const first=repeat.begin(MANIFEST, 10), second=repeat.begin(MANIFEST, 10);
  first.advance(10); second.advance(10); first.finish(); second.finish();
  eq([repeat.snapshot().loaded, repeat.snapshot().started], [20, 2], 'two reads of one path are two transfers');
});

test('updates are coalesced to one render per frame', () => {
  const frames=new Map<number,()=>void>();
  let last=0;
  const drawFrame=():void=>{ const due=[...frames.values()]; frames.clear(); for(const run of due) run(); };
  const scope=globalThis as {requestAnimationFrame?:unknown;cancelAnimationFrame?:unknown};
  scope.requestAnimationFrame=(run:()=>void):number=>{ frames.set(++last, run); return last; };
  scope.cancelAnimationFrame=(id:number):void=>{ frames.delete(id); };
  try{
    const tracker=createDownloadTracker();
    const renders:number[]=[];
    const stop=followDownloads(tracker, snap=>{ renders.push(snap.loaded); });
    const handle=tracker.begin(GLB, 100);
    handle.advance(10); handle.advance(10); handle.advance(10);
    eq(renders, [], 'nothing renders before the frame');
    drawFrame();
    eq(renders, [30], 'one render carries the latest bytes');
    handle.advance(10);
    stop();
    drawFrame();
    eq(renders, [30], 'a stopped follower renders nothing more');
  }finally{ delete scope.requestAnimationFrame; delete scope.cancelAnimationFrame; }
});

test('streamed reads count every byte once', async () => {
  const tracker=createDownloadTracker();
  const bytes=await readResponseBytes(chunkedResponse([bytesOf(3, 1), bytesOf(5, 2)], {'content-length':'8'}), GLB, tracker);
  eq([...bytes], [1, 1, 1, 2, 2, 2, 2, 2], 'the chunks are joined in order');
  const snap=tracker.snapshot();
  eq([snap.loaded, snap.total, snap.fraction, snap.active], [8, 8, 1, false], 'the transfer settles at its exact size');
  eq([...await readResponseBytes(chunkedResponse([bytesOf(2)]), GLB, null)], [7, 7], 'without a tracker the body is read whole');
  const failing=createDownloadTracker();
  await assert.rejects(readResponseBytes(failingResponse(bytesOf(4)), GLB, failing), /connection reset/);
  eq([failing.snapshot().active, failing.snapshot().loaded, failing.snapshot().fraction], [false, 4, 1], 'a broken stream settles without pinning the bar');
});

test('tracked fetches through the data transport', async () => {
  const savedFetch=globalThis.fetch;
  const tracker=createDownloadTracker();
  const json=new TextEncoder().encode(JSON.stringify({parts:[1, 2, 3]}));
  try{
    globalThis.fetch=(async()=>chunkedResponse([json.slice(0, 5), json.slice(5)], {'content-type':'application/json'}));
    eq(await (await fetchData(MANIFEST)).json(), {parts:[1, 2, 3]}, 'with no tracker the transport is untouched');
    eq(tracker.snapshot().started, 0, 'and nothing is counted');
    setActiveDownloadTracker(tracker);
    assert.equal(activeDownloadTracker(), tracker, 'the active tracker is registered');
    const tracked=await fetchData(MANIFEST);
    eq([tracked.status, tracked.headers.get('content-type')], [200, 'application/json'], 'status and headers pass through');
    eq(await readJsonSnapshot(tracked), {parts:[1, 2, 3]}, 'the hashed manifest read still parses');
    const snap=tracker.snapshot();
    eq([snap.loaded, snap.started, snap.active], [json.byteLength, 1, false], 'a cloned body is counted once');
    globalThis.fetch=(async()=>chunkedResponse([json]));
    await (await fetchData('variants/projects/alpha/payload.json')).json();
    eq(tracker.snapshot().started, 1, 'the payload sidecar itself is not counted');
    globalThis.fetch=(async()=>chunkedResponse([json], {}, 404));
    eq((await fetchData(MANIFEST)).status, 404, 'a failed status passes through');
    eq(tracker.snapshot().started, 1, 'and is not counted');
    const plain={ok:true, status:200, json:async()=>({})} as unknown as Response;
    assert.equal(trackFetchResponse(MANIFEST, plain, tracker), plain, 'a response without a stream passes through');
    globalThis.fetch=(async()=>failingResponse(bytesOf(3)));
    await assert.rejects((await fetchData(MANIFEST)).arrayBuffer());
    eq(tracker.snapshot().active, false, 'a broken body settles its transfer');
    globalThis.fetch=(async()=>chunkedResponse([bytesOf(3), bytesOf(3)]));
    await (await fetchData(MANIFEST)).body?.cancel();
    eq(tracker.snapshot().active, false, 'a cancelled body settles its transfer');
  }finally{
    setActiveDownloadTracker(null);
    globalThis.fetch=savedFetch;
  }
});

test('tracked model loading', async () => {
  const calls:string[]=[];
  const gltf={
    loadAsync:async(url:string)=>{ calls.push('load '+url); return {scene:url}; },
    parseAsync:async(data:ArrayBuffer, path:string)=>{ calls.push('parse '+data.byteLength+' '+path); return {scene:path}; },
  };
  const url='./_runtime/'+'c'.repeat(64)+'/'+GLB;
  const fetchImpl=(async(requested:string)=>{ calls.push('fetch '+requested); return chunkedResponse([bytesOf(6), bytesOf(4)]); }) as unknown as typeof fetch;
  const loader=createTrackedGltfLoader(gltf, fetchImpl);
  eq(await loader.loadAsync(url), {scene:url}, 'without a tracker the model loader is used as is');
  eq(calls.splice(0), ['load '+url], 'and nothing is fetched beside it');
  const tracker=createDownloadTracker();
  setActiveDownloadTracker(tracker);
  try{
    eq(await loader.loadAsync(url), {scene:'./_runtime/'+'c'.repeat(64)+'/variants/projects/alpha/'}, 'a tracked model parses beside its own folder');
    eq(calls.splice(0), ['fetch '+url, 'parse 10 ./_runtime/'+'c'.repeat(64)+'/variants/projects/alpha/'], 'the streamed bytes are parsed once');
    eq([tracker.snapshot().loaded, tracker.snapshot().fraction], [10, 1], 'the model bytes are counted');
    const missing=createTrackedGltfLoader(gltf, (async()=>new Response(null, {status:404})));
    await assert.rejects(missing.loadAsync(GLB), /Model variants\/projects\/alpha\/shared\.glb: HTTP 404/, 'an HTTP failure names the model');
    await loader.parseAsync(new ArrayBuffer(2), 'p/');
    eq(calls.splice(0), ['parse 2 p/'], 'parsing passes straight through');
  }finally{
    setActiveDownloadTracker(null);
  }
});

interface FakeNode {
  id:string;className:string;textContent:string;parent:FakeNode|null;children:FakeNode[];tag:string;
  style:Record<string,string>;attrs:Map<string,string>;
  classList:{add(name:string):void;remove(name:string):void;contains(name:string):boolean};
  setAttribute(name:string, value:string):void;getAttribute(name:string):string|null;removeAttribute(name:string):void;
  appendChild(child:FakeNode):FakeNode;append(...children:FakeNode[]):void;remove():void;querySelector(selector:string):FakeNode|null;
}

function fakeNode(tag:string):FakeNode{
  const classes=():string[]=>node.className.split(/\s+/).filter(Boolean);
  const node:FakeNode={
    id:'', className:'', textContent:'', parent:null, children:[], tag, style:{}, attrs:new Map(),
    classList:{
      add:name=>{ if(!classes().includes(name)) node.className=[...classes(), name].join(' '); },
      remove:name=>{ node.className=classes().filter(entry=>entry!==name).join(' '); },
      contains:name=>classes().includes(name),
    },
    setAttribute:(name, value)=>{ node.attrs.set(name, String(value)); },
    getAttribute:name=>node.attrs.get(name)??null,
    removeAttribute:name=>{ node.attrs.delete(name); },
    appendChild:child=>{ child.parent=node; node.children.push(child); return child; },
    append:(...children)=>{ children.forEach(child=>node.appendChild(child)); },
    remove:()=>{ if(node.parent) node.parent.children=node.parent.children.filter(child=>child!==node); node.parent=null; },
    querySelector:selector=>{
      const match=(candidate:FakeNode)=>selector.startsWith('.')?candidate.classList.contains(selector.slice(1)):candidate.tag===selector;
      const walk=(from:FakeNode):FakeNode|null=>{
        for(const child of from.children){ if(match(child)) return child; const found=walk(child); if(found) return found; }
        return null;
      };
      return walk(node);
    },
  };
  return node;
}

function fakeDocument(){
  const body=fakeNode('body');
  const find=(from:FakeNode, id:string):FakeNode|null=>{
    for(const child of from.children){ if(child.id===id) return child; const found=find(child, id); if(found) return found; }
    return null;
  };
  return {body, getElementById:(id:string)=>find(body, id), createElement:(tag:string)=>fakeNode(tag)};
}

test('the loading cover counts bytes', () => {
  const savedDocument=globalThis.document;
  const doc=fakeDocument();
  globalThis.document=doc as unknown as Document;
  try{
    updateLoadingOverlayProgress({text:'ignored', fraction:0.5});
    const overlay=fakeNode('div'), text=fakeNode('div'), track=fakeNode('div'), bar=fakeNode('span');
    overlay.id='loadOverlay';text.className='lo-txt';track.className='lo-bar';
    track.appendChild(bar);overlay.append(track, text);doc.body.appendChild(overlay);
    updateLoadingOverlayProgress({text:'Downloading 3D assets · 12.3 / 64.8 MB', fraction:0.19});
    eq(text.textContent, 'Downloading 3D assets · 12.3 / 64.8 MB', 'the cover names the bytes so far');
    eq(text.getAttribute('aria-live'), 'polite', 'the text is announced politely');
    eq([track.getAttribute('role'), track.getAttribute('aria-label'), track.getAttribute('aria-valuemin'), track.getAttribute('aria-valuemax'), track.getAttribute('aria-valuenow'), track.getAttribute('aria-valuetext')],
      ['progressbar', 'Asset download', '0', '100', '19', 'Downloading 3D assets · 12.3 / 64.8 MB'], 'the bar is a labelled progress bar');
    eq([bar.classList.contains('counted'), bar.style.width], [true, '19%'], 'a known total fills the bar');
    updateLoadingOverlayProgress({text:'x', fraction:0.001, label:'Model download'});
    eq([bar.style.width, track.getAttribute('aria-valuenow'), track.getAttribute('aria-label')], ['0%', '0', 'Model download'], 'a rounded zero shows an empty bar');
    updateLoadingOverlayProgress({text:'x', fraction:0.01});
    eq(bar.style.width, '2%', 'a started bar is always visible');
    updateLoadingOverlayProgress({text:'x', fraction:3});
    eq(bar.style.width, '100%', 'the bar never overflows');
    updateLoadingOverlayProgress({text:'Downloading 3D assets · 3.3 MB', fraction:null});
    eq([bar.classList.contains('counted'), bar.style.width, track.getAttribute('aria-valuenow')], [false, '', null], 'an unknown total slides');
  }finally{
    globalThis.document=savedDocument;
  }
});

test('the download pill', () => {
  const savedDocument=globalThis.document;
  const doc=fakeDocument();
  globalThis.document=doc as unknown as Document;
  try{
    updateAssetDownloadPill(null);
    eq(doc.body.children.length, 0, 'clearing an absent pill is harmless');
    updateAssetDownloadPill({text:'Downloading Sample · 1.0 / 2.0 MB', fraction:0.5});
    const pill=must(doc.getElementById('assetDownloadStatus'), 'pill');
    eq([pill.className, pill.getAttribute('role'), pill.getAttribute('aria-live')], ['asset-dl-status', 'status', 'polite'], 'the pill is a polite status');
    const text=must(pill.querySelector('.lo-txt'), 'text'), track=must(pill.querySelector('.lo-bar'), 'track'), bar=must(track.querySelector('span'), 'bar');
    eq(text.textContent, 'Downloading Sample · 1.0 / 2.0 MB', 'the pill names the bytes');
    eq([track.getAttribute('role'), track.getAttribute('aria-valuenow'), bar.classList.contains('counted'), bar.style.width], ['progressbar', '50', true, '50%'], 'the pill bar is counted');
    updateAssetDownloadPill({text:'Downloading 3D assets · 3.0 MB', fraction:null});
    eq(doc.body.children.length, 1, 'one pill is reused');
    eq([text.textContent, bar.classList.contains('counted'), track.getAttribute('aria-valuenow')], ['Downloading 3D assets · 3.0 MB', false, null], 'an unknown total slides');
    updateAssetDownloadPill(null);
    eq(doc.getElementById('assetDownloadStatus'), null, 'the pill leaves when the downloads finish');
  }finally{
    globalThis.document=savedDocument;
  }
});
