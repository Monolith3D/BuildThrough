import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { builderPage, bundleLacksData, staticBundleId, dataResourceURL, runtimeResourceURL, fetchData } from './data-transport.js';
import { isLocalReview, localPathsShown } from './deploy-flags.js';
import { at, must } from './checked.js';

test('static transport, cache identity, byte integrity and sealed runtime URLs', async () => {
  // Static transport and live authoring separation.
  const id='a'.repeat(64);
  const document={documentElement:{dataset:{} as Record<string,string>}};
  globalThis.document=(document) as unknown as Document;
  globalThis.location=({hostname:'localhost',pathname:'/',search:'?allpaths=1'}) as unknown as Location;
  assert.equal(staticBundleId(),null);
  assert.equal(builderPage(),false);
  assert.equal(isLocalReview(),true);
  const calls: [string,RequestInit][]=[];
  const fetchImpl=async (url: string,options: RequestInit)=>{calls.push([url,options]);return {ok:true};};
  await fetchData('variants/file.json',(fetchImpl) as unknown as typeof fetch);
  assert.deepEqual(calls.pop(),['variants/file.json',{cache:'no-store'}]);
  document.documentElement.dataset.builderBundle='invalid';
  assert.equal(staticBundleId(),null);
  document.documentElement.dataset.builderBundle=id;
  for(const pathname of ['/','/index.html','/builder.html']){
    location.pathname=pathname;
    assert.equal(builderPage(),true);
  }
  location.pathname='/';
  assert.equal(isLocalReview(),false);
  assert.equal(localPathsShown(),false,'static output on localhost obeys deployed availability');
  assert.equal(dataResourceURL('variants/file.json?q=1#ref'),`variants/file.json?q=1&v=${id}#ref`);
  await fetchData('variants/file.json',(fetchImpl) as unknown as typeof fetch);
  assert.deepEqual(calls.pop(),[`variants/file.json?v=${id}`,{cache:'default'}]);

  // Actual loaders must choose direct data reads, preserve validation, and keep
  // shipped settings authoritative even at / with browser migration data.
  globalThis.localStorage=({getItem:()=>JSON.stringify({version:1,projectAvailability:{phantom:true},cfgCamDir:[1,2,3]}),setItem(){}}) as unknown as Storage;
  const { ST }=await import('./state.js');
  const { LOOK_STATE }=await import('./state.js');
  const { BUILDER_DOCS_STATE, setBuilderDocs }=await import('./state-builder-docs.js');
  const { setModel }=await import('./state-model.js');
  const { setProject }=await import('./state-project.js');
  const { SETTINGS_STATE }=await import('./state-settings.js');
  const { datasetRow }=await import('./state-doubles.support.ts');
  const { loadBuilderSettings }=await import('./builder-settings.js');
  const { loadBuilderProject }=await import('./builder-project.js');
  const { loadBuilderCopy }=await import('./builder-copy.js');
  const { loadForm }=await import('./form.js');
  const { fetchSequenceDoc, sequenceDocValid }=await import('./sequence-storage.js');
  const { fetchProjectPayload }=await import('./project-payload.js');
  const { isPhaseSurfaceAvailable }=await import('./phase-surfaces.js');
  setProject('DS', datasetRow({seq:'sample',project:'sample'}));
  const project={version:1,sourceRevision:5,geometryRoles:{},geometryMeta:{},geometryAppearances:{},phases:{}};
  const sequence={version:1,_rev:2,seq:{steps:[]}};
  const documents: Record<string,unknown>={
    'variants/_settings/builder.json':{version:1,_rev:4,projectAvailability:{sample:true},phaseSurfaces:{sample:{'builder.introduction':false}}},
    'variants/_builder_project/sample.json':project,
    'variants/_builder_copy/sample.json':{version:1,_rev:3,records:{title:{title:'Sample'}}},
    'variants/_sequence/sample.json':sequence,
    'variants/_forms/sample.json':{version:1,_rev:1,questions:[]},
  };
  globalThis.fetch=(async (url: string,options: RequestInit)=>{
    calls.push([url,options]);
    assert.equal(options.cache,'default');
    assert.ok(url.endsWith('?v='+id),url);
    const doc=documents[at(url.split('?'),0)];
    assert.ok(doc,'unexpected API or file request: '+url);
    return {ok:true,json:async()=>doc};
  }) as unknown as typeof globalThis.fetch;
  await loadBuilderSettings();
  assert.deepEqual(SETTINGS_STATE.BUILDER_SETTINGS.projectAvailability,{sample:true});
  assert.equal(SETTINGS_STATE.BUILDER_SETTINGS.cfgCameraDir,null);
  assert.equal(isPhaseSurfaceAvailable('builder.introduction','sample'),false);
  await loadBuilderProject();
  assert.equal(BUILDER_DOCS_STATE.BUILDER_PROJECT,project);
  await loadBuilderCopy();
  assert.equal(BUILDER_DOCS_STATE._builderCopyLoadStatus.reason,'loaded-static');
  assert.equal(BUILDER_DOCS_STATE._builderCopyLoadStatus.blocksSave,false);
  await loadForm();
  assert.equal(BUILDER_DOCS_STATE._formLoadStatus.reason,'loaded-static');
  assert.equal(BUILDER_DOCS_STATE._formLoadStatus.blocksSave,false);
  const loaded=await fetchSequenceDoc('sample',{surface:'builder'});
  assert.equal(loaded.doc,sequence);
  assert.equal(loaded.staticFallback,true);
  assert.equal(loaded.failure,'');
  assert.equal(sequenceDocValid(loaded.doc),true);
  assert.equal(calls.length,5);

  // Cancelling a local guide read must not start its static fallback.
  delete document.documentElement.dataset.builderBundle;
  let abortedCalls=0;
  const aborted=new AbortController();aborted.abort();
  const priorFetch=globalThis.fetch;
  globalThis.fetch=(async(_url: string,{signal}: {signal: AbortSignal})=>{abortedCalls++;signal.throwIfAborted();}) as unknown as typeof globalThis.fetch;
  assert.ok((await fetchSequenceDoc('sample',{surface:'builder',signal:aborted.signal})).failure);
  assert.equal(abortedCalls,1);
  globalThis.fetch=priorFetch;
  document.documentElement.dataset.builderBundle=id;
  documents['variants/_builder_project/sample.json']={...project,sourceRevision:-1};
  await assert.rejects(loadBuilderProject(),/missing or invalid/);
  documents['variants/_builder_copy/sample.json']={invalid:true};
  await loadBuilderCopy();
  assert.equal(BUILDER_DOCS_STATE._builderCopyLoadStatus.blocksSave,true);
  globalThis.fetch=(async()=>({ok:false,status:404})) as unknown as typeof globalThis.fetch;
  assert.match((await fetchSequenceDoc('sample')).failure,/404/);

  await fetchProjectPayload('variants/projects/sample/',(async (url: string,options: RequestInit)=>{
    assert.equal(url,`variants/projects/sample/payload.json?v=${id}`);
    assert.equal(options.cache,'default');
    return {ok:false};
  }) as unknown as typeof fetch);

  const { loadLook }=await import('./appearance.js');
  const { DEFAULT_LIGHT_SETTINGS }=await import('./environment.js');
  const { BUILDER_DEPLOY }=await import('./constants.js');
  assert.equal(BUILDER_DEPLOY,true,'root static entry uses consumer matrix and recovery behavior');
  ST.renderer={toneMappingExposure:1} as unknown as typeof ST.renderer;
  ST.L={...DEFAULT_LIGHT_SETTINGS} as typeof ST.L;
  setModel('matBuckets', []);
  globalThis.localStorage=({getItem:()=>null,setItem(){}}) as unknown as Storage;
  const look={version:2,_rev:1,exposure:1,env:1,mats:{},light:{...DEFAULT_LIGHT_SETTINGS},lightV:10,matV:7};
  const lookCalls: string[]=[];
  globalThis.fetch=(async(url: string,options: RequestInit)=>{
    lookCalls.push(url);
    assert.equal(options.cache,'default');
    assert.ok(url.startsWith('variants/_look/'));
    return {ok:true,json:async()=>look};
  }) as unknown as typeof globalThis.fetch;
  await loadLook({requireMaterialReferences:true});
  assert.deepEqual(lookCalls,[`variants/_look/sample.json?v=${id}`,`variants/_look/_global.json?v=${id}`]);
  assert.equal(LOOK_STATE._lookLoadStatus.reason,'loaded');
  assert.equal(SETTINGS_STATE.MATERIAL_REFERENCE_DOC,look);

  // Each static JSON URL follows its bytes, not unrelated release changes.
  const jsonBytes=JSON.stringify(sequence),hash=createHash('sha256').update(jsonBytes).digest('hex');
  const sri='sha256-'+createHash('sha256').update(jsonBytes).digest('base64');
  const file='variants/_sequence/sample.json';
  function mappedDocument(files: unknown,version=1){
    return {documentElement:{dataset:{builderBundle:id}},getElementById(key: string){
      assert.equal(key,'builder-data-identity');return {textContent:JSON.stringify({version,files})};
    }};
  }
  globalThis.document=(mappedDocument({[file]:hash})) as unknown as Document;
  assert.equal(dataResourceURL(file),file+'?v='+hash);
  assert.equal(dataResourceURL('./'+file+'?q=1#step'),'./'+file+'?q=1&v='+hash+'#step');
  globalThis.document.documentElement.dataset.builderBundle='b'.repeat(64);
  assert.equal(dataResourceURL(file),file+'?v='+hash,'unrelated release keeps the cache key');
  assert.equal(dataResourceURL('variants/unmapped.json'),'variants/unmapped.json?v='+'b'.repeat(64));
  assert.equal(dataResourceURL('toString'),'toString?v='+'b'.repeat(64),'only own manifest keys are identities');
  globalThis.fetch=(async(url: string,options: RequestInit)=>{
    assert.equal(url,file+'?v='+hash);assert.deepEqual(options,{cache:'default',integrity:sri});
    return {ok:true,json:async()=>sequence};
  }) as unknown as typeof globalThis.fetch;
  assert.equal((await fetchSequenceDoc('sample')).doc,sequence,'real sequence loader uses byte verification');
  await assert.rejects(fetchData(file,async()=>{throw new TypeError('integrity mismatch');}),/Reload the current release/);
  const abort=new DOMException('cancelled','AbortError');
  await assert.rejects(fetchData(file,async()=>{throw abort;}),error=>error===abort);
  globalThis.document=(mappedDocument({[file]:'c'.repeat(64)})) as unknown as Document;
  assert.equal(dataResourceURL(file),file+'?v='+'c'.repeat(64),'changed document changes its key');
  for(const [files,version] of [[{[file]:'bad'},1],[[],1],[{[file]:hash},3],[{'other/file.json':hash},1]] as [unknown,number][]){
    globalThis.document=(mappedDocument(files,version)) as unknown as Document;
    assert.throws(()=>dataResourceURL(file),/Invalid Builder data identity/);
  }
  globalThis.document=(mappedDocument({[file]:hash})) as unknown as Document;delete globalThis.document.documentElement.dataset.builderBundle;
  await fetchData(file,(async(url: string,options: RequestInit)=>{
    assert.equal(url,file);assert.deepEqual(options,{cache:'no-store'});return {ok:true};
  }) as unknown as typeof fetch);
  globalThis.document=(document) as unknown as Document;

  // BOM retry and part-name loaders preserve shared byte integrity.
  const bomPath='variants/projects/sample/derived/bom.json',namesPath='variants/projects/sample/part_names.json';
  globalThis.document=(Object.assign(mappedDocument({[bomPath]:hash,[namesPath]:hash}),{
    body:{classList:{contains:()=>false}},querySelector:()=>null,querySelectorAll:()=>[],addEventListener(){}
  })) as unknown as Document;
  const {createReaderSurfaces}=await import('../builder/reader-surfaces.js');
  const {loadPartNames,partNamesDocument}=await import('./part-names.js');
  const reader=createReaderSurfaces({$:()=>null,enterSurface(){},exitSurface(){},historyEnabled:false});
  setProject('DS', datasetRow({seq:'sample',derivedPaths:{bom:bomPath}}));setBuilderDocs('_deliv', null);setBuilderDocs('_delivFailures', {});
  const requests: {url:string;options:RequestInit}[]=[];const names={version:1,names:{Part:'Readable part'}};
  globalThis.fetch=(async(url: string,options: RequestInit)=>{
    requests.push({url,options});assert.equal(options.integrity,sri);
    return {ok:true,status:200,json:async()=>url.startsWith(namesPath)?names:[{name:'Part',quantity:1}]};
  }) as unknown as typeof globalThis.fetch;
  await reader.loadDeliverables();await reader.loadDeliverables({force:true,kind:'bom'});
  assert.equal(requests.length,2);
  assert.equal(at(requests,0).url,bomPath+'?v='+hash);assert.equal(at(requests,1).url,at(requests,0).url);
  assert.equal(at(requests,0).options.cache,'default');assert.equal(at(requests,1).options.cache,'no-store');
  assert.ok(requests.every(request=>request.options.signal instanceof AbortSignal));
  await loadPartNames('variants/projects/sample/');
  assert.equal(must(requests.at(-1),'the last request').url,namesPath+'?v='+hash);assert.equal(must(requests.at(-1),'the last request').options.cache,'default');
  assert.deepEqual(partNamesDocument(),names);

  // Physical content addresses survive unrelated releases and do not use mutable aliases.
  globalThis.document=(mappedDocument({[file]:hash},2)) as unknown as Document;
  const addressed=file.slice(0,-5)+'.'+hash+'.json';
  assert.equal(dataResourceURL(file),addressed);
  assert.equal(dataResourceURL('./'+file+'?q=1#step'),'./'+addressed+'?q=1#step');
  globalThis.document.documentElement.dataset.builderBundle='d'.repeat(64);
  assert.equal(dataResourceURL(file),addressed);
  await fetchData(file,(async(url: string,options: RequestInit)=>{assert.equal(url,addressed);assert.equal(options.integrity,sri);assert.equal(options.cache,'default');return {ok:true};}) as unknown as typeof fetch);
  for(const path of ['variants/../secret.json','variants/a%2fb.json','variants/a\\b.json']){
    globalThis.document=(mappedDocument({[path]:hash},2)) as unknown as Document;
    assert.throws(()=>dataResourceURL(path),/Invalid Builder data identity/);
  }

  // A page keeps its runtime resources even when the mutable release signal moves.
  const runtimeId='d'.repeat(64), runtimeFiles={'assets/environment.hdr':hash,'assets/package/checklist.js':hash,'builder-version.json':hash,'variants/projects/sample/thumbnail.jpg':hash,'variants/_printers/parts/alpha-base-frame.jpg':hash};
  globalThis.document=({documentElement:{dataset:{builderBundle:id,builderRuntime:runtimeId}},getElementById(key: string){
    return {textContent:JSON.stringify(key==='builder-runtime-identity'?{version:1,id:runtimeId,files:runtimeFiles}:{version:2,files:{[file]:hash}})};
  }}) as unknown as Document;
  for(const path of Object.keys(runtimeFiles)){
    assert.equal(runtimeResourceURL(path),'./_runtime/'+runtimeId+'/'+path);
    assert.equal(runtimeResourceURL('./'+path+'?v=old#fragment'),'./_runtime/'+runtimeId+'/'+path+'?v=old#fragment');
  }
  assert.equal(runtimeResourceURL('https://example.com/assets/environment.hdr'),'https://example.com/assets/environment.hdr');
  assert.equal(runtimeResourceURL('//example.com/assets/environment.hdr'),'//example.com/assets/environment.hdr');
  assert.equal(runtimeResourceURL('variants/projects/sample/shared.'+hash+'.glb'),'variants/projects/sample/shared.'+hash+'.glb');
  assert.equal(dataResourceURL(file),file.slice(0,-5)+'.'+hash+'.json');
  const {fetchBuilderVersion,licenceRowHTML}=await import('../builder/about-surface.js');
  await fetchBuilderVersion((async (url: string)=>{
    assert.equal(url,'./_runtime/'+runtimeId+'/builder-version.json');return {ok:true,json:async()=>({version:'held release'})};
  }) as unknown as typeof fetch);
  assert.match(licenceRowHTML({name:'Sample',licence:'MIT',what:'',source:'',text:'assets/package/checklist.js'}),new RegExp('_runtime/'+runtimeId));
  const {thumbnailUrl}=await import('./project-thumbnail-sidecar.js');
  assert.ok(thumbnailUrl('variants/projects/sample/',7).startsWith('./_runtime/'+runtimeId+'/variants/projects/sample/thumbnail.jpg?'));
  // The project picker's part covers are sealed with the runtime too, so a packaged picker asks for them there.
  const {partCoverUrl}=await import('../builder/project-picker.js');
  assert.equal(partCoverUrl('alpha-base','frame'),'./_runtime/'+runtimeId+'/variants/_printers/parts/alpha-base-frame.jpg');
  // Site pictures sealed with the site's data are asked for under their content address, beside the runtime's files.
  const picture='variants/projects/other/thumbnail.jpg', cover='variants/_printers/parts/alpha-base-doors.jpg', other='b'.repeat(64);
  globalThis.document=({documentElement:{dataset:{builderBundle:id,builderRuntime:runtimeId}},getElementById(key: string){
    return {textContent:JSON.stringify(key==='builder-runtime-identity'?{version:1,id:runtimeId,files:runtimeFiles}:{version:2,files:{[file]:hash,[picture]:other,[cover]:other}})};
  }}) as unknown as Document;
  assert.equal(runtimeResourceURL(picture),'variants/projects/other/thumbnail.'+other+'.jpg');
  assert.ok(thumbnailUrl('variants/projects/other/',7).startsWith('variants/projects/other/thumbnail.'+other+'.jpg?v=7'));
  assert.equal(partCoverUrl('alpha-base','doors'),'variants/_printers/parts/alpha-base-doors.'+other+'.jpg');
  assert.equal(bundleLacksData(picture),false,'a sealed picture is present');
  assert.equal(bundleLacksData('variants/projects/gone/thumbnail.jpg'),true,'a picture neither identity lists is absent');
  assert.equal(runtimeResourceURL('variants/projects/sample/thumbnail.jpg'),'./_runtime/'+runtimeId+'/variants/projects/sample/thumbnail.jpg','a runtime file keeps its folder');
  assert.equal(runtimeResourceURL(file),file.slice(0,-5)+'.'+hash+'.json','a document resolves to the same address fetchData asks for');
  globalThis.document.documentElement.dataset.builderBundle='e'.repeat(64);
  assert.equal(runtimeResourceURL('assets/environment.hdr'),'./_runtime/'+runtimeId+'/assets/environment.hdr');
  delete globalThis.document.documentElement.dataset.builderBundle;
  assert.equal(runtimeResourceURL('assets/environment.hdr'),'assets/environment.hdr','local authoring stays unversioned');
  globalThis.document=({documentElement:{dataset:{builderBundle:id,builderRuntime:runtimeId}},getElementById:()=>({textContent:'{"version":1,"id":"wrong","files":{}}'})}) as unknown as Document;
  assert.throws(()=>runtimeResourceURL('assets/environment.hdr'),/Invalid Builder runtime identity/);
  globalThis.document=(document) as unknown as Document;
});

// A packaged Builder's host answers a path it does not carry with the page itself and a 200, so an
// optional document missing from the bundle's own data list is ABSENT, and is never fetched and parsed
// as a malformed one. Without a list nothing is known, and the request decides.
test('a bundle knows which data files it does not carry', () => {
  const previous=globalThis.document;
  const identity={version:2,files:{'variants/projects/alpha/face_groups.json':'b'.repeat(64)}};
  const page=(withList:boolean)=>({
    documentElement:{dataset:{builderBundle:'c'.repeat(64)} as Record<string,string>},
    getElementById:(id:string)=>withList&&id==='builder-data-identity'?{textContent:JSON.stringify(identity)}:null
  });
  try{
    globalThis.document=(page(true)) as unknown as Document;
    assert.equal(bundleLacksData('variants/projects/alpha/face_groups.json'),false,'a carried file is fetched');
    assert.equal(bundleLacksData('./variants/projects/alpha/face_groups.json?x=1'),false,'whatever form its path arrives in');
    assert.equal(bundleLacksData('variants/projects/beta/smart_objects.json'),true,'a file the bundle does not list is absent');
    globalThis.document=(page(false)) as unknown as Document;
    assert.equal(bundleLacksData('variants/projects/beta/smart_objects.json'),false,'a bundle without a list knows nothing');
    globalThis.document=({documentElement:{dataset:{}}}) as unknown as Document;
    assert.equal(bundleLacksData('variants/projects/beta/smart_objects.json'),false,'nor does a local page');

    globalThis.document=({
      documentElement:{dataset:{}},
      getElementById:(id:string)=>id==='builder-absent-files'
        ? {textContent:JSON.stringify({version:1,files:['variants/projects/beta/part_names.json','variants/projects/beta/thumbnail.jpg']})}
        : null
    }) as unknown as Document;
    assert.equal(bundleLacksData('variants/projects/beta/part_names.json'),true,'a dev page skips optional files the server marked absent');
    assert.equal(bundleLacksData('./variants/projects/beta/thumbnail.jpg?v=0'),true,'including non-JSON optional assets with query strings');
    assert.equal(bundleLacksData('variants/projects/beta/smart_objects.json'),false,'files not marked absent are still fetched');

    const runtimeId='f'.repeat(64);
    const runtimeDoc={version:1,id:runtimeId,files:{'variants/projects/alpha/thumbnail.jpg':'a'.repeat(64)}};
    globalThis.document=({
      documentElement:{dataset:{builderBundle:'c'.repeat(64),builderRuntime:runtimeId}},
      getElementById:(id:string)=>id==='builder-runtime-identity'
        ? {textContent:JSON.stringify(runtimeDoc)}
        : id==='builder-absent-files'
          ? {textContent:JSON.stringify({version:1,files:['variants/projects/alpha/thumbnail.jpg']})}
          : null
    }) as unknown as Document;
    assert.equal(bundleLacksData('variants/projects/alpha/thumbnail.jpg'),false,'a static bundle trusts its runtime identity over dev absent lists');
    assert.equal(bundleLacksData('variants/projects/beta/thumbnail.jpg'),true,'a non-JSON asset missing from the static runtime identity is absent');
  }finally{
    globalThis.document=previous;
  }
});
