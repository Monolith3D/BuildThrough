// Headless tests for guided-form durable load status.
// Run: node core/form-load.test.ts from the Builder root.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BUILDER_DOCS_STATE, setBuilderDocs } from './state-builder-docs.js';
import { setMatrix } from './state-matrix.js';
import type { MATRIX_STATE } from './state-matrix.js';
import { setProject } from './state-project.js';
import { datasetRow } from './state-doubles.support.ts';
import { activeForm, formDefaultTreeRoute, loadForm } from './form.js';
import { at, must } from './checked.js';

const eq=(actual: unknown, expected: unknown, msg: string)=>assert.equal(JSON.stringify(actual), JSON.stringify(expected), msg);

test('the active form does not fall back to the matrix questionnaire',()=>{
  setProject('DS', datasetRow({seq:'sample-project', form:'variants/_forms/sample-project.json'}));

  setBuilderDocs('FORM', null);
  setMatrix('MAT', {questionnaire:{version:1, questions:[{id:'legacy'}], route:{tree:{drive:'A'}}}} as unknown as typeof MATRIX_STATE.MAT);   // the legacy questionnaire form
  eq(activeForm(), null, 'active form does not fall back to matrix questionnaire');
  eq(formDefaultTreeRoute(), {}, 'form default route ignores legacy matrix questionnaire');
  setMatrix('MAT', null);
});

test('the API form doc loads with a clean status',async()=>{
  globalThis.fetch = (async (url: string) => {
    if(String(url).startsWith('/load-form')) return {ok:true, json:async()=>({ok:true, doc:{version:1, _rev:3, title:'Live', questions:[{id:'q'}]}})};
    throw new Error('unexpected '+url);
  }) as unknown as typeof globalThis.fetch;
  await loadForm();
  eq(must(BUILDER_DOCS_STATE.FORM,'the loaded form').title, 'Live', 'API form doc loads');
  eq(BUILDER_DOCS_STATE._formLoadStatus, {reason:'loaded', detail:'', source:'api', loaded:true, blocksSave:false}, 'API form load records clean status');
});

test('missing durable form from API does not probe static fallback',async()=>{
  const urls:string[]=[];
  globalThis.fetch = (async (url: string) => {
    urls.push(String(url));
    if(String(url).startsWith('/load-form')) return {ok:true, json:async()=>({ok:true, doc:null})};
    throw new Error('unexpected '+url);
  }) as unknown as typeof globalThis.fetch;
  await loadForm();
  eq(urls, ['/load-form?dataset=sample-project'], 'absent API form does not fetch static fallback');
  eq(BUILDER_DOCS_STATE._formLoadStatus.reason, 'missing-durable', 'absent API form records missing-durable');
  eq(BUILDER_DOCS_STATE._formLoadStatus.blocksSave, false, 'absent API form does not block saves');
});

test('the static form fallback loads when the API fails',async()=>{
  globalThis.fetch = (async (url: string) => {
    if(String(url).startsWith('/load-form')) return {ok:false, status:503, json:async()=>({})};
    if(String(url)==='variants/_forms/sample-project.json') return {ok:true, json:async()=>({version:1, _rev:4, title:'Static', questions:[{id:'s'}]})};
    throw new Error('unexpected '+url);
  }) as unknown as typeof globalThis.fetch;
  await loadForm();
  eq(must(BUILDER_DOCS_STATE.FORM,'the loaded form').title, 'Static', 'static form fallback loads when API fails');
  eq(BUILDER_DOCS_STATE._formLoadStatus.reason, 'static-fallback', 'static form fallback records warning status');
  eq(BUILDER_DOCS_STATE._formLoadStatus.blocksSave, false, 'static form fallback does not block saves');
});

test('a failed form load installs a skeleton and blocks saves',async()=>{
  globalThis.fetch = (async (url: string) => {
    if(String(url).startsWith('/load-form')) throw new Error('offline');
    if(String(url)==='variants/_forms/sample-project.json') return {ok:false, status:404, json:async()=>({})};
    throw new Error('unexpected '+url);
  }) as unknown as typeof globalThis.fetch;
  await loadForm();
  eq(must(BUILDER_DOCS_STATE.FORM,'the skeleton form').questions, [], 'failed form load installs skeleton');
  eq(BUILDER_DOCS_STATE._formLoadStatus.reason, 'load-error', 'failed form load records error status');
  eq(BUILDER_DOCS_STATE._formLoadStatus.blocksSave, true, 'failed form load blocks saves');
});

test('an invalid form doc blocks saves',async()=>{
  globalThis.fetch = (async (url: string) => {
    if(String(url).startsWith('/load-form')) return {ok:true, json:async()=>({ok:true, doc:{version:1, records:{}}})};
    throw new Error('unexpected '+url);
  }) as unknown as typeof globalThis.fetch;
  await loadForm();
  eq(BUILDER_DOCS_STATE._formLoadStatus.reason, 'invalid-doc', 'invalid form doc records invalid status');
  eq(BUILDER_DOCS_STATE._formLoadStatus.blocksSave, true, 'invalid form doc blocks saves');
});

// A newer load owns the same project too, and stale errors cannot trigger a
// fallback against whichever project's path happens to be current afterward.
test('the latest form load wins',async()=>{
  for(const sameProject of [false,true]){
    const requests: {url:string;resolve:(value: unknown)=>void}[]=[];
    globalThis.fetch=((url: string)=>new Promise(resolve=>requests.push({url,resolve}))) as unknown as typeof globalThis.fetch;
    setProject('DS', datasetRow({seq:'first',form:'first.json'}));
    const old=loadForm();
    if(!sameProject) setProject('DS', datasetRow({seq:'second',form:'second.json'}));
    const current=loadForm();
    at(requests,1).resolve({ok:true,json:async()=>({ok:true,doc:{version:1,_rev:20,title:'Current',questions:[]}})});
    await current;
    at(requests,0).resolve({ok:true,json:async()=>({ok:true,doc:{version:1,_rev:1,title:'Old',questions:[]}})});
    await old;
    eq(must(BUILDER_DOCS_STATE.FORM,'the loaded form').title,'Current','latest form load wins, same project: '+sameProject);
  }
});
