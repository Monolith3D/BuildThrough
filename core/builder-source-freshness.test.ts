import { test } from 'node:test';
import assert from 'node:assert/strict';
import { must } from './checked.js';
const { fetchGuideRevision, installBuilderFreshnessGuard }=await import('./builder-source-freshness.js');

test('the revision of the guide is asked for without the guide',async()=>{
  const calls:[string,RequestInit][]=[];
  const rev=await fetchGuideRevision('example',(async(url:string,options:RequestInit)=>{ calls.push([url,options]); return {ok:true,json:async()=>({ok:true,doc:{sequence:35}})}; }) as unknown as typeof fetch);
  assert.deepEqual([rev,calls.map(([url,options])=>[url,options.cache])],[35,[['/source-revisions?dataset=example','no-store']]]);
});

test('a host without the route, or an answer without a revision, gives nothing to compare',async()=>{
  for(const response of [{ok:false,status:404,json:async()=>({})},{ok:true,json:async()=>({ok:true,doc:{sequence:null}})}])
    assert.equal(await fetchGuideRevision('example',(async()=>response) as unknown as typeof fetch),null);
});

const listeners:Record<string,()=>void>={};
const fakeWindow={
  addEventListener:(name:string,fn:()=>void)=>{ listeners['window:'+name]=fn; },
  removeEventListener:()=>{},
  location:{reload:()=>{}}
};
const fakeDocument={
  visibilityState:'visible',
  addEventListener:(name:string,fn:()=>void)=>{ listeners['document:'+name]=fn; },
  removeEventListener:()=>{}
};
test('stale Builder source triggers one reload',async()=>{
  let reloads=0, sequence=34;
  const guard=installBuilderFreshnessGuard({
    window:(fakeWindow) as unknown as Window,document:(fakeDocument) as unknown as Document,dataset:'example',baseline:()=>34,
    fetch:(async ()=>({ok:true,json:async()=>({ok:true,doc:{sequence}})})) as unknown as typeof fetch,
    reload:()=>{ reloads++; }
  });
  assert.equal(await guard.check(),false,'the same revision was reported stale');
  sequence=35;
  await guard.check();
  assert.equal(reloads,1,'stale Builder source did not trigger one reload');
  guard.dispose();
});

// A packaged page has no Builder routes. Release checks stay small, uncached,
// single-flight, and tolerate missing/offline records without reload loops.
test('static Builder release freshness',async()=>{
  const bundleId='a'.repeat(64), nextId='b'.repeat(64);
  const staticDocument={...fakeDocument,documentElement:{dataset:{builderBundle:bundleId}}};
  let version: unknown={bundleId}, staticCalls=0, staticReloads=0, pending: Promise<void>|null=null;
  const staticGuard=installBuilderFreshnessGuard({
    window:(fakeWindow) as unknown as Window,document:(staticDocument) as unknown as Document,
    fetch:(async(url:string,options:RequestInit)=>{
      assert.equal(url,'builder-version.json');
      assert.equal(options.cache,'no-store');
      staticCalls++;
      if(pending) await pending;
      if(version instanceof Error) throw version;
      return {ok:true,json:async()=>version};
    }) as unknown as typeof fetch,
    reload:()=>{staticReloads++;}
  });
  assert.equal(await staticGuard.check(),false);
  for(const malformed of [null,{}, {bundleId:'broken'},new Error('offline')]){
    version=malformed;
    assert.equal(await staticGuard.check(),false);
  }
  staticDocument.visibilityState='hidden';
  const beforeHidden=staticCalls;
  assert.equal(await staticGuard.check(),false);
  assert.equal(staticCalls,beforeHidden);
  staticDocument.visibilityState='visible';
  version={bundleId:nextId};
  let resolve: (()=>void)|undefined;
  pending=new Promise<void>(done=>{resolve=done;});
  const first=staticGuard.check();
  const beforeConcurrent=staticCalls;
  assert.equal(await staticGuard.check(),false);
  assert.equal(staticCalls,beforeConcurrent);
  must(resolve,'pending release')();
  assert.equal(await first,true);
  assert.equal(staticReloads,1);
  assert.equal(await staticGuard.check(),false);
  assert.equal(staticReloads,1);
  staticGuard.dispose();
});
