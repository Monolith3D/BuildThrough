import { test } from 'node:test';
import assert from 'node:assert/strict';
import { must } from './checked.ts';
const {
  builderSourceRevisions,
  builderSourcesChanged,
  fetchBuilderSourceRevisions,
  installBuilderFreshnessGuard
}=await import('./builder-source-freshness.ts');

let baseline: ReturnType<typeof builderSourceRevisions>;
test('source revisions are read and compared',()=>{
  baseline=builderSourceRevisions({sourceRevision:12},{rev:34});
  assert.equal(JSON.stringify(baseline),JSON.stringify({project:12,sequence:34}),'source revisions were not read');
  assert.ok(!builderSourcesChanged(baseline,{project:12,sequence:34}),'equal revisions were reported stale');
  assert.ok(builderSourcesChanged(baseline,{project:13,sequence:34}),'project revision change was missed');
  assert.ok(builderSourcesChanged(baseline,{project:12,sequence:35}),'sequence revision change was missed');
});

// The cheap route answers both numbers, so the documents are never pulled.
test('the cheap route answers both numbers',async()=>{
  const calls:[string,RequestInit][]=[];
  const fetched=await fetchBuilderSourceRevisions('example',(async(url:string,options:RequestInit)=>{
    calls.push([String(url),options]);
    if(String(url).startsWith('/source-revisions')) return {ok:true,json:async()=>({ok:true,doc:{project:13,sequence:35}})};
    throw new Error('the guard fetched '+url+' when /source-revisions had already answered');
  }) as unknown as typeof fetch);
  assert.equal(JSON.stringify(fetched),JSON.stringify({project:13,sequence:35}),'fresh revisions were not fetched');
  assert.equal(calls.length,1,'a freshness check cost '+calls.length+' requests');
  assert.ok(!calls.some(([,options])=>options.cache!=='no-store'),'freshness reads must bypass cache');
});

test('a host without the route, or half an answer, gives nothing to compare',async()=>{
  for(const response of [{ok:false,status:404,json:async()=>({})},{ok:true,json:async()=>({ok:true,doc:{project:13}})}]){
    let calls=0;
    assert.equal(await fetchBuilderSourceRevisions('example',(async()=>{calls++;return response;}) as unknown as typeof fetch),null);
    assert.equal(calls,1);
  }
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
  let reloads=0;
  const guard=installBuilderFreshnessGuard({
    window:(fakeWindow) as unknown as Window,document:(fakeDocument) as unknown as Document,dataset:'example',baseline,
    fetch:(async ()=>({ok:true,json:async()=>({ok:true,doc:{project:13,sequence:34}})})) as unknown as typeof fetch,
    reload:()=>{ reloads++; }
  });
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
