import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BUILDER_DOCS_STATE, setBuilderDocs } from './state-builder-docs.js';
import { setProject } from './state-project.js';
import { datasetRow } from './state-doubles.support.ts';
import { copyText, loadBuilderCopy } from './builder-copy.js';
import { cfgDetail, cfgDetailId } from './config-detail.js';
import { at, must } from './checked.js';

test('copyText reads project copy',()=>{
  setBuilderDocs('BUILDER_COPY', {version:1,_rev:1,records:{}});
  assert.equal(copyText('builder.tile.configure','title','Configure'), 'Configure');
  BUILDER_DOCS_STATE.BUILDER_COPY.records['builder.tile.configure']={title:'Choose options',note:'Review choices'};
  assert.equal(copyText('builder.tile.configure','title','Configure'), 'Choose options');
});

test('config detail',()=>{
  const id=cfgDetailId('finish','matte');
  assert.equal(id, 'config.option.finish.matte');
  let detail=must(cfgDetail('finish','matte',{field:'Finish',option:'Matte'}),'config detail');
  assert.equal(detail.field, 'Finish');
  assert.equal(detail.option, 'Matte');
  assert.equal(detail.body, '');

  BUILDER_DOCS_STATE.BUILDER_COPY.records[id]={
    title:'Surface finish', intro:'Choose the visual finish.',
    body:'This prose comes from the project document.', note:'Labels remain generated.',
    option:'Ignored label'   // a field the record does not carry: the reader must ignore it
  } as import('./builder-copy.js').BuilderCopyRecord;
  detail=must(cfgDetail('finish','matte',{field:'Finish',option:'Matte'}),'config detail');
  assert.equal(detail.field, 'Surface finish');
  assert.equal(detail.intro, 'Choose the visual finish.');
  assert.equal(detail.body, 'This prose comes from the project document.');
  assert.equal(detail.option, 'Matte');
});

test('live copy load',async()=>{
  setProject('DS', datasetRow({seq:'sample-project'}));
  globalThis.fetch=(async (url:string)=>{
    if(String(url).startsWith('/load-builder-copy')){
      return {ok:true,json:async()=>({ok:true,doc:{version:1,_rev:5,records:{hello:{intro:'Live'}}}})};
    }
    throw new Error('unexpected '+url);
  }) as unknown as typeof globalThis.fetch;
  await loadBuilderCopy();
  assert.equal(must(BUILDER_DOCS_STATE.BUILDER_COPY.records.hello,'hello copy record').intro, 'Live');
  assert.deepEqual(BUILDER_DOCS_STATE._builderCopyLoadStatus, {reason:'loaded',detail:'',source:'api',loaded:true,blocksSave:false});
});

test('missing durable copy from API does not probe static fallback',async()=>{
  setProject('DS', datasetRow({seq:'sample-project'}));
  const urls:string[]=[];
  globalThis.fetch=(async (url:string)=>{
    urls.push(String(url));
    if(String(url).startsWith('/load-builder-copy')) return {ok:true,json:async()=>({ok:true,doc:null})};
    throw new Error('unexpected '+url);
  }) as unknown as typeof globalThis.fetch;
  await loadBuilderCopy();
  assert.deepEqual(urls, ['/load-builder-copy?dataset=sample-project']);
  assert.equal(BUILDER_DOCS_STATE._builderCopyLoadStatus.reason, 'missing-durable');
  assert.equal(BUILDER_DOCS_STATE._builderCopyLoadStatus.blocksSave, false);
});

test('static fallback',async()=>{
  globalThis.fetch=(async (url:string)=>{
    if(String(url).startsWith('/load-builder-copy')) return {ok:false,status:503,json:async()=>({})};
    if(String(url)==='variants/_builder_copy/sample-project.json'){
      return {ok:true,json:async()=>({version:1,_rev:6,records:{static:{body:'Static'}}})};
    }
    throw new Error('unexpected '+url);
  }) as unknown as typeof globalThis.fetch;
  await loadBuilderCopy();
  assert.equal(must(BUILDER_DOCS_STATE.BUILDER_COPY.records.static,'static copy record').body, 'Static');
  assert.equal(BUILDER_DOCS_STATE._builderCopyLoadStatus.reason, 'static-fallback');
  assert.equal(BUILDER_DOCS_STATE._builderCopyLoadStatus.blocksSave, false);
});

test('load error blocks save',async()=>{
  globalThis.fetch=(async (url:string)=>{
    if(String(url).startsWith('/load-builder-copy')) throw new Error('offline');
    if(String(url)==='variants/_builder_copy/sample-project.json') return {ok:false,status:404,json:async()=>({})};
    throw new Error('unexpected '+url);
  }) as unknown as typeof globalThis.fetch;
  await loadBuilderCopy();
  assert.deepEqual(BUILDER_DOCS_STATE.BUILDER_COPY.records, {});
  assert.equal(BUILDER_DOCS_STATE._builderCopyLoadStatus.reason, 'load-error');
  assert.equal(BUILDER_DOCS_STATE._builderCopyLoadStatus.blocksSave, true);
});

test('invalid document blocks save',async()=>{
  globalThis.fetch=(async (url:string)=>{
    if(String(url).startsWith('/load-builder-copy')) return {ok:true,json:async()=>({ok:true,doc:{version:1,questions:[]}})};
    throw new Error('unexpected '+url);
  }) as unknown as typeof globalThis.fetch;
  await loadBuilderCopy();
  assert.equal(BUILDER_DOCS_STATE._builderCopyLoadStatus.reason, 'invalid-doc');
  assert.equal(BUILDER_DOCS_STATE._builderCopyLoadStatus.blocksSave, true);
});

test('latest copy load wins',async()=>{
  for(const sameProject of [false,true]){
    const requests:{url:string;resolve:(value:unknown)=>void}[]=[];
    globalThis.fetch=((url:string)=>new Promise(resolve=>requests.push({url,resolve}))) as unknown as typeof globalThis.fetch;
    setProject('DS', datasetRow({seq:'first'}));
    const old=loadBuilderCopy();
    if(!sameProject) setProject('DS', datasetRow({seq:'second'}));
    const current=loadBuilderCopy();
    at(requests,1).resolve({ok:true,json:async()=>({ok:true,doc:{version:1,_rev:20,records:{current:{title:'Current'}}}})});
    await current;
    at(requests,0).resolve({ok:true,json:async()=>({ok:true,doc:{version:1,_rev:1,records:{old:{title:'Old'}}}})});
    await old;
    assert.equal(BUILDER_DOCS_STATE.BUILDER_COPY._rev,20,'latest copy load wins, same project: '+sameProject);
  }
});
