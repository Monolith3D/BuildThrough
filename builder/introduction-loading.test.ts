import { test } from 'node:test';
import assert from 'node:assert/strict';
import {createLazyIntroductionSurface,loadIntroductionDocument,loadProjectIntroduction} from './introduction-loading.js';
import { BUILDER_DOCS_STATE, setBuilderDocs } from '../core/state-builder-docs.js';
import { setProject } from '../core/state-project.js';
import { datasetRow } from '../core/state-doubles.support.ts';

test('Introduction loading: dormant engine, shared preparation, delegation and document behavior', async () => {
  const options: import('./introduction-surface.js').IntroductionSurfaceOptions={panel:()=>null,column:()=>null,pages:()=>[],nav:()=>null,cta:()=>null,choiceButtons:()=>[]};
  const document: import('../core/introduction.js').IntroductionDocument={version:3,groups:{rails:['Rails']},pages:[{title:'Start',body:'Body'},{title:'Rails',body:'Body',reveal:'rails'}]};
  let imports=0,constructions=0,entered=0,exits=0,page=0;
  let active=false;
  const lazy=createLazyIntroductionSurface(options,async()=>{
    imports++;
    return {createIntroductionSurface:actual=>{
      assert.equal(actual,options);constructions++;
      return {
        enter:(doc,start)=>{assert.equal(doc,document);entered++;active=true;page=start?.page??0;return {errors:[]};},
        exit:()=>{active=false;exits++;},active:()=>active,tick:()=>active,page:()=>page,
        goTo:index=>{page=index;},configuration:()=>({drive:'2WD'}),
        state:()=>({page,code:'selected'}),
      };
    }};
  });
  assert.equal(lazy.ready(),false);
  assert.equal(lazy.active(),false);
  assert.equal(lazy.tick(1),false);
  assert.equal(lazy.page(),0);
  assert.deepEqual(lazy.state(),{page:0,code:''});
  assert.deepEqual(lazy.configuration(),{});
  lazy.exit();lazy.goTo(3);
  assert.ok(lazy.enter(document).errors.length);
  assert.equal(imports,0,'idle queries and an unprepared entry never import the scene engine');
  const first=lazy.load(),second=lazy.load();
  assert.equal(first,second,'concurrent navigation shares preparation');
  await first;
  assert.equal(imports,1);assert.equal(constructions,1);assert.equal(lazy.ready(),true);
  assert.equal(entered,0,'loading alone must not enter or change the current scene');
  assert.deepEqual(lazy.enter(document,{page:2}),{errors:[]});
  assert.equal(lazy.active(),true);assert.equal(lazy.tick(2),true);assert.equal(lazy.page(),2);
  lazy.goTo(4);assert.deepEqual(lazy.state(),{page:4,code:'selected'});
  assert.deepEqual(lazy.configuration(),{drive:'2WD'});
  lazy.exit();assert.equal(exits,1);assert.equal(lazy.active(),false);
  await lazy.load();assert.equal(constructions,1);

  let attempts=0;
  const failed=createLazyIntroductionSurface(options,async()=>{
    attempts++;throw Error('module unavailable');
  });
  await assert.rejects(failed.load(),/module unavailable/);
  assert.equal(failed.ready(),false);assert.equal(failed.active(),false);
  await assert.rejects(failed.load(),/module unavailable/);
  assert.equal(attempts,2,'a rejected promise must not pin loader state');

  const originalFetch=globalThis.fetch;
  let fetches=0;
  try{
    globalThis.fetch=async(url,init)=>{
      fetches++;assert.equal(url,'project/introduction.json');assert.equal(init?.cache,'no-store');
      return new Response(JSON.stringify(document));
    };
    assert.equal(await loadIntroductionDocument(''),null);assert.equal(fetches,0);
    const prevDoc=globalThis.document;
    globalThis.document=({
      documentElement:{dataset:{}},
      getElementById:(id:string)=>id==='builder-absent-files'?{textContent:JSON.stringify({version:1,files:['project/introduction.json']})}:null
    }) as unknown as Document;
    try{
      assert.equal(await loadIntroductionDocument('project'),null);
      assert.equal(fetches,0);
    }finally{globalThis.document=prevDoc;}
    assert.deepEqual(await loadIntroductionDocument('project///'),document);
    globalThis.fetch=async()=>new Response('{}');
    assert.equal(await loadIntroductionDocument('project'),null);
    globalThis.fetch=async()=>new Response('',{status:404});
    assert.equal(await loadIntroductionDocument('project'),null);
    globalThis.fetch=async()=>{throw Error('offline');};
    assert.equal(await loadIntroductionDocument('project'),null);
  }finally{globalThis.fetch=originalFetch;}
});

// The introduction load epoch (core/state-builder-docs.ts beginIntroductionLoad): a document answered for a
// project replaced meanwhile, or after a newer introduction load began, is not installed.
const introduction=(title:string): import('../core/introduction.js').IntroductionDocument=>({version:3,groups:{rails:['Rails']},pages:[{title,body:'Body'},{title:'Rails',body:'Body',reveal:'rails'}]});
// The first page title of the installed document, read at call time.
const installedTitle=()=>BUILDER_DOCS_STATE.INTRO?.pages[0]?.title;
test('an introduction fetched for a project the page no longer holds is not installed', async () => {
  const originalFetch=globalThis.fetch;
  try{
    setProject('DS', datasetRow({seq:'first'}));setBuilderDocs('INTRO', null);
    globalThis.fetch=async()=>{ setProject('DS', datasetRow({seq:'second'})); return new Response(JSON.stringify(introduction('Stale'))); };
    await loadProjectIntroduction(true,'project');
    assert.equal(BUILDER_DOCS_STATE.INTRO,null,'the stale document is not installed');
    globalThis.fetch=async()=>new Response(JSON.stringify(introduction('Current')));
    await loadProjectIntroduction(true,'project');
    assert.equal(installedTitle(),'Current','a load for the held project installs its document');
  }finally{globalThis.fetch=originalFetch;}
});
test('an older introduction load answered last installs nothing', async () => {
  const originalFetch=globalThis.fetch;
  try{
    setProject('DS', datasetRow({seq:'first'}));setBuilderDocs('INTRO', null);
    let release: (()=>void)|undefined, calls=0;
    globalThis.fetch=async()=>{
      const call=++calls;
      if(call===1) await new Promise<void>(resolve=>{ release=resolve; });
      return new Response(JSON.stringify(introduction(call===1?'Older':'Newer')));
    };
    const older=loadProjectIntroduction(true,'project');
    while(!release) await new Promise(resolve=>setImmediate(resolve));
    await loadProjectIntroduction(true,'project');
    assert.equal(installedTitle(),'Newer');
    release();await older;
    assert.equal(installedTitle(),'Newer','the older document is not installed over the newer one');
  }finally{globalThis.fetch=originalFetch;}
});
