// Headless tests for the project payload sidecar, the models it sizes and the download progress.
// Run: node core/download-progress.test.ts from the Builder root.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fetchProjectPayload, normalizePayload, payloadUrl } from './project-payload.js';
import { formatByteProgress } from './download-progress.js';
import { updateAssetDownloadPill, updateLoadingOverlayProgress } from './status-chrome.js';
import { hideLoadOverlayAfterSettled } from './boot.js';
import { ST } from './state.js';
import { createHash } from 'node:crypto';
import { gzipSync } from 'node:zlib';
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

globalThis.location={href:'https://example.test/builder.html', search:'', pathname:'/builder.html'} as unknown as Location;
const kept=new Map<string, Response>();
globalThis.caches={open:async()=>({
  match:async(key:string)=>kept.get(key)?.clone(), put:async(key:string, response:Response)=>{ kept.set(key, response); },
  keys:async()=>[...kept.keys()].map(url=>({url})), delete:async(request:{url:string})=>kept.delete(request.url),
})} as unknown as CacheStorage;
const { followModels, forgetOldModels, modelBytes, modelName }=await import('./model-files.js');
const { DATASETS }=await import('./datasets.js');
const addressed=(stem:string, bytes:Uint8Array)=>`variants/projects/${stem}.${createHash('sha256').update(bytes).digest('hex')}.glb`;
const settled=()=>new Promise(resolve=>setImmediate(resolve));

async function served<T>(files:Record<string, Uint8Array[]>, run:(asked:string[])=>Promise<T>):Promise<T>{
  const savedFetch=globalThis.fetch, asked:string[]=[];
  globalThis.fetch=(async(url:string)=>{ asked.push(url); return files[url]?chunkedResponse(files[url]):new Response(null, {status:404}); }) as unknown as typeof fetch;
  try{ return await run(asked); }finally{ globalThis.fetch=savedFetch; kept.clear(); }
}

for (const denied of ['getter', 'open', 'match', 'body', 'keys', 'delete']) test('model downloads survive blocked cache ' + denied, async () => {
  const descriptor = must(Object.getOwnPropertyDescriptor(globalThis, 'caches'), 'test cache');
  let refused = false;
  const blocked = (): never => {
    refused = true;
    throw new DOMException('Site data blocked', 'SecurityError');
  };
  const failed = async () => blocked();
  const cache = {
    match: denied === 'match' ? failed : async () => denied === 'body' ? { arrayBuffer: failed } : undefined,
    put: async () => {},
    keys: denied === 'keys' ? failed : async () => [{ url: 'https://example.test/obsolete.glb' }],
    delete: denied === 'delete' ? failed : async () => true,
  };
  const bytes = bytesOf(12), path = addressed('alpha/blocked', bytes);
  try {
    Object.defineProperty(globalThis, 'caches', {
      configurable: true, get: denied === 'getter' ? blocked : () => ({ open: denied === 'open' ? blocked : async () => cache }),
    });
    const files = await import(new URL('./model-files.js?blocked=' + denied, import.meta.url).href) as typeof import('./model-files.js');
    await served({ [path]: [bytes] }, async asked => {
      const stop = await files.followModels([path], () => bytes.length, () => {});
      try { assert.deepEqual(new Uint8Array(await files.modelBytes(path)), bytes); } finally { stop(); }
      await files.forgetOldModels();
      assert.ok(refused, 'the browser refused ' + denied);
      assert.deepEqual(asked, [path]);
    });
  } finally { Object.defineProperty(globalThis, 'caches', descriptor); }
});

test('a model is fetched once, unpacked, and kept for the next page', async () => {
  const packed=new Uint8Array(gzipSync(bytesOf(500))), first=addressed('alpha/shared', packed), same=addressed('beta/shared', packed);
  await served({[first]:[packed.slice(0, 9), packed.slice(9)]}, async asked=>{
    const [one, two]=await Promise.all([modelBytes(first), modelBytes(first)]);
    assert.equal(one, two);
    assert.deepEqual(new Uint8Array(one), bytesOf(500));
    await settled();
    assert.deepEqual(new Uint8Array(await modelBytes(same)), bytesOf(500), 'the same content in another project is the same file');
    assert.deepEqual(asked, [first]);
  });
  await served({'variants/projects/alpha/shared.glb':[bytesOf(7)]}, async asked=>{
    assert.deepEqual(new Uint8Array(await modelBytes('variants/projects/alpha/shared.glb')), bytesOf(7), 'an unpackaged model is read as it is');
    await modelBytes('variants/projects/alpha/shared.glb');
    assert.equal(asked.length, 2, 'and never kept, because its name does not say which bytes it has');
  });
});

test('a model with other bytes than its name says is refused and not kept', async () => {
  const path=addressed('alpha/shared', bytesOf(20));
  await served({[path]:[bytesOf(20, 1)]}, async()=>{
    await assert.rejects(modelBytes(path), /could not be verified/);
    await settled();
    assert.equal(kept.size, 0);
  });
  await served({}, async()=>{ await assert.rejects(modelBytes(path), /HTTP 404/); });
});

test('the total is fixed before the first byte and leaves out what is here', async () => {
  const here=addressed('alpha/here', bytesOf(400)), a=addressed('alpha/a', bytesOf(100, 1)), b=addressed('alpha/b', bytesOf(50, 2)), later=addressed('alpha/later', bytesOf(900, 3));
  const sizes=new Map([[modelName(a), 100], [modelName(b), 50], [modelName(here), 400]]);
  await served({[here]:[bytesOf(400)], [a]:[bytesOf(60, 1), bytesOf(40, 1)], [b]:[bytesOf(50, 2)], [later]:[bytesOf(900, 3)]}, async()=>{
    await modelBytes(here);
    await settled();
    const seen:{loaded:number;total:number|null}[]=[], stop=await followModels([here, a, b, a], name=>sizes.get(name), progress=>seen.push(progress));
    eq(seen, [{loaded:0, total:150}], 'the goal stands before anything is asked for');
    await Promise.all([modelBytes(here), modelBytes(a), modelBytes(b), modelBytes(later)]);
    stop();
    assert.ok(seen.every(({total})=>total===150), 'what is found later does not move the goal');
    eq(seen.map(({loaded})=>loaded), seen.map(({loaded})=>loaded).sort((x, y)=>x-y), 'the bar never moves back');
    eq(seen.at(-1), {loaded:150, total:150}, 'and it ends at the goal');
    const unknown:unknown[]=[];
    kept.clear();
    const follow=async(paths:string[])=>{ (await followModels(paths, name=>sizes.get(name), progress=>unknown.push(progress.total)))(); };
    await follow([a, later]);
    eq(unknown, [], 'a file whose bytes came before is not promised again, even when the browser keeps nothing');
    await follow([a, addressed('alpha/new', bytesOf(900, 4))]);
    eq(unknown, [null], 'without a size there is no total to promise');
  });
});

test('two projects whose models share a plain file name each get their own', async () => {
  const one='projects/one/shared.glb', two='projects/two/shared.glb';
  await served({[one]:[bytesOf(3, 1)], [two]:[bytesOf(5, 2)]}, async()=>{
    assert.deepEqual((await Promise.all([one, two].map(modelBytes))).map(bytes=>bytes.byteLength), [3, 5]);
  });
});

test('models no project names any more are given back', async () => {
  const lib=addressed('alpha/shared', bytesOf(3)), part=addressed('alpha/part', bytesOf(4)), jig=addressed('alpha/jig', bytesOf(5)), old=addressed('alpha/old', bytesOf(6));
  await served(Object.fromEntries([lib, part, jig, old].map((path, i)=>[path, [bytesOf(3+i)]])), async()=>{
    for(const path of [lib, part, jig, old]) await modelBytes(path);
    await settled();
    DATASETS.alpha={lib, libParts:[part], modelChunks:{jig:[jig]}} as unknown as typeof DATASETS[string];
    try{ await forgetOldModels(); }finally{ delete DATASETS.alpha; }
    assert.deepEqual([...kept.keys()].map(modelName).sort(), [lib, part, jig].map(modelName).sort());
  });
});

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
  eq(Object.keys(gallery).sort(), ['admittedProject'],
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

test('the free area is measured once more before the loading cover leaves', async () => {
  const savedDocument=globalThis.document, savedFrame=globalThis.requestAnimationFrame;
  globalThis.requestAnimationFrame=run=>{ setImmediate(() => run(0)); return 0; };
  const doc=fakeDocument(), overlay=fakeNode('div');
  overlay.id='loadOverlay';doc.body.appendChild(overlay);
  globalThis.document=doc as unknown as Document;
  try{
    ST._resizeDirty=false;
    const left=hideLoadOverlayAfterSettled();
    eq([ST._resizeDirty, overlay.classList.contains('done')], [true, false], 'the bars shown at the end of the start count while the cover is up');
    await left;
    eq(overlay.classList.contains('done'), true, 'then the cover leaves');
  }finally{
    globalThis.document=savedDocument;
    globalThis.requestAnimationFrame=savedFrame;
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
