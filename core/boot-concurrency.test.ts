import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { test } from 'node:test';
import ts from 'typescript';
import { must } from './checked.js';

// The two entry points the evaluated boot script hands back (core/boot.ts), typed by what this test
// passes them: a stand-in loader, stand-in hooks and a stand-in dataset row.
interface BootUnderTest {
  loadDataset(loader:unknown,hooks:unknown):Promise<void>;
  loadMemberDataset(loader:unknown,id:string,ds:unknown):Promise<{MANIFEST?:unknown}>;
}

// Exercise the shipped boot orchestration with controlled resource completion.
// Rendering and document validation have their own real-module tests. Here the
// boundary is which resources may overlap and when consumers may see them.
const source=readFileSync(new URL('./boot.js',import.meta.url),'utf8');
const parsed=ts.createSourceFile('boot.js',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.JS);
const executable=parsed.statements.filter(node=>!ts.isImportDeclaration(node))
  .map(node=>node.getText(parsed).replace(/^export\s+/,'').replace(/\bimport\(/g,'__import(')).join('\n')
  +'\n;({loadDataset,loadMemberDataset})';
function deferred(){let resolve:((value?:unknown)=>void)|undefined,reject:((reason?:unknown)=>void)|undefined;const promise=new Promise((yes,no)=>{resolve=yes;reject=no;});return {promise,resolve:must(resolve,'resolve'),reject:must(reject,'reject')};}
const flush=()=>new Promise(resolve=>setImmediate(resolve));
function fixture({instanced=true,sceneAssets=false,generated='frame',smartDescriptors={}}:{instanced?:boolean;sceneAssets?:boolean;generated?:string;smartDescriptors?:Record<string,unknown>}={}){
  const events:string[]=[],imports:string[]=[],docs=deferred(),mesh=deferred(),narration=deferred(),sections=deferred(),hardware=deferred(),gantry=deferred();
  const ds={base:'p/',manifest:'manifest',lib:'p/shared.glb',instanced,project:'fixture',appearances:'appearance',materialBindings:'bindings',faceGroups:'faces',smartObjects:'smart',...(generated?{generated}:{})};
  const manifest={one:{parts:[]},two:{parts:[]}};
  const values:Record<string,unknown>={manifest,appearance:{part:'steel'},bindings:{bindings:{steel:'metal'}},faces:{format:'monolith-face-groups-v1',groups:{}},smart:{format:'monolith-smart-objects-v1',descriptors:smartDescriptors}};
  // The shared state the boot script sees inside its own context: whatever it writes, the test reads.
  const ST: Record<string,unknown>={DS:ds,_manPath:'manifest',registry:new Map(),variants:[],SLOTS:[],spreadSaved:false};
  const scene={traverse(){}};
  const note=(name:string)=>(..._args:unknown[])=>{events.push(name);};
  const registeredScenes=new Map<string,{id:string;phase:string;applies:(d:Record<string,unknown>)=>boolean;load:()=>Promise<void>;sync:()=>{registryChanged:boolean};dispose:()=>void}>();
  const modules:Record<string,unknown>={
    './belt-driver/index.js':{loadBeltDescriptorData:()=>{events.push('belts');return Promise.resolve();}},
  };
  const ensureBrowserPlugins=async(need?:string)=>{
    if(need) imports.push('plugin:'+need);
    if(need==='generator:frame'){
      registeredScenes.set('frame',{
        id:'frame',phase:'before-contributors',applies:d=>d?.generated==='frame',
        load:async()=>{events.push('sections');events.push('hardware');await Promise.all([sections.promise,hardware.promise]);},
        sync:()=>({registryChanged:false}),dispose:()=>{}
      });
      registeredScenes.set('printer-gantry',{
        id:'printer-gantry',phase:'after-contributors',applies:d=>d?.generated==='frame',
        load:async()=>{events.push('gantry');await gantry.promise;},
        sync:()=>({registryChanged:false}),dispose:()=>{}
      });
    }
  };
  const dependencies={
    THREE:{Group:class{visible=true;}},
    ST,PANELS_STATE:ST,setPanels:(key:string,value:unknown)=>(ST[key]=value),PROJECT_STATE:ST,setProject:(key:string,value:unknown)=>(ST[key]=value),MODEL_STATE:ST,setModel:(key:string,value:unknown)=>(ST[key]=value),
    MATRIX_STATE:ST,CONFIGURATION_STATE:ST,setConfiguration:(key:string,value:unknown)=>(ST[key]=value),memberConfig:()=>({}),
    projectLease:()=>{ const ds=ST.DS; return {current:()=>ds===ST.DS}; },window:{},console,Promise,Error,
    __import:async(specifier:string)=>{imports.push(specifier);return modules[specifier];},
    loadSitePlugins:async()=>false,ensureBrowserPlugins,
    registerSceneGenerator:(g:{id:string;phase:string;applies:(d:Record<string,unknown>)=>boolean;load:()=>Promise<void>;sync:()=>{registryChanged:boolean};dispose:()=>void})=>{registeredScenes.set(g.id,g);},
    sceneGenerators:(phase?:string)=>[...registeredScenes.values()].filter(g=>!phase||g.phase===phase),
    stepAdapterFor:()=>null,
    setSmartObjectMaterialHooks(){},joinOrCollectMaterials(){},leaveMaterialBuckets(){},
    playbackSlot:()=>({role:'owner'}),memberSlot:(id:string,ds:unknown)=>({id,ds,cells:[]}),setSlots:(slots:unknown)=>{ST.SLOTS=slots;},slots:()=>ST.SLOTS||[],
    runtimeResourceURL:(path:string)=>'immutable/'+path,bundleLacksData:()=>false,
    readResponseBytes:async(response:Response)=>new Uint8Array(await response.arrayBuffer()),
    async fetchData(path:string){events.push('fetch:'+path);await docs.promise;return {ok:true,json:async()=>values[path]};},
    readJsonSnapshot:(response:{json():unknown})=>response.json(),MANIFEST_DOCUMENT_LABEL:'manifest',APPEARANCE_DOCUMENT_LABEL:'appearance',
    validateManifestDocument:()=>[],validateAppearanceDocument:()=>[],appearanceMap:(value:unknown)=>value,
    documentRefusal:(_label:string,_path:string,problems:string[])=>new Error(problems.join(',')),
    buildMeshLib:()=>{events.push('mesh-library');return new Map();},
    MEMBERS_FILE:'members.json',generatedMembersFor:()=>[],parseMemberSpecs:()=>[],setGeneratedMembers:()=>{},sourceProjectOf:(row:{project?:string}|null)=>row?.project,buildShared:(entries:unknown)=>{events.push('build');ST.builtEntries=entries;},addCell:note('cell'),sani:(value:string)=>value,sani3:(value:string)=>value,
    loadSceneAssetLibrary:()=>sceneAssets?(events.push('narration'),narration.promise):Promise.resolve([]),
    loadPartNames:note('names'),loadBuilderCopy:note('copy'),centerCells:note('center'),
    syncFaceAppearances:note('faces'),collectMaterials:note('collect'),loadLook:note('look'),
    applyMaterials:note('materials'),setupLight:note('light')
  };
  const boot=runInNewContext(executable,dependencies) as BootUnderTest;
  const loader={loadAsync:(path:string)=>{events.push('asset:'+path);return mesh.promise;}};
  const hooks={loadUI:note('ui'),loadEmptySequence:note('empty'),loadProjectData:note('project'),
    layout:note('layout'),fitAll:note('fit'),loadSequence:note('sequence')};
  const settle=()=>{docs.resolve();mesh.resolve({scene});narration.resolve([]);sections.resolve();hardware.resolve();gantry.resolve();};
  return {boot,loader,hooks,ST,ds,events,imports,docs,mesh,narration,sections,hardware,gantry,scene,manifest,settle};
}

for(const first of ['documents','mesh']) test('independent project reads overlap, '+first+' finishes first',async()=>{
  const f=fixture(),pending=f.boot.loadDataset(f.loader,f.hooks);
  try{
    assert.ok(f.events.includes('asset:immutable/p/shared.glb'),'mesh request must start before JSON completes');
    assert.equal(f.events.filter(event=>event.startsWith('fetch:')).length,5);
    if(first==='documents') f.docs.resolve(); else f.mesh.resolve({scene:f.scene});
    await flush();
    assert.ok(!f.events.includes('build'),'neither input alone can build the scene');
    assert.equal(f.ST.MANIFEST,undefined,'no partial application before the resource group completes');
  }finally{f.settle();await pending;}
  assert.equal(f.ST.MANIFEST,f.manifest);
  assert.equal(f.events.filter(event=>event.startsWith('asset:')).length,1);
  assert.deepEqual(f.events.filter(event=>!event.startsWith('fetch:')&&!event.startsWith('asset:')),
    ['mesh-library','build','sections','hardware','gantry','ui','names','project','copy','center','faces','collect','look','materials','layout','fit','light','sequence']);
});

test('generated assets overlap but all settle before UI and sequence consumers',async()=>{
  const f=fixture(),pending=f.boot.loadDataset(f.loader,f.hooks);
  try{
    f.docs.resolve();f.mesh.resolve({scene:f.scene});await flush();
    for(const event of ['sections','hardware','gantry']) assert.ok(f.events.includes(event),event+' starts without waiting for another asset');
    f.hardware.resolve();f.gantry.resolve();await flush();
    assert.ok(!f.events.includes('ui'));
    assert.ok(!f.events.includes('sequence'));
  }finally{f.settle();await pending;}
  assert.equal(f.events.at(-1),'sequence');
});

test('scene assets settle before shared scene construction and downstream consumers',async()=>{
  const f=fixture({sceneAssets:true}),pending=f.boot.loadDataset(f.loader,f.hooks),part={occId:'source',narrationOnly:true};
  try{
    f.docs.resolve();f.mesh.resolve({scene:f.scene});await flush();
    assert.ok(f.events.includes('narration'));
    assert.ok(!f.events.includes('build')&&!f.events.includes('ui'));
    f.narration.resolve([part]);await flush();
    assert.deepEqual(JSON.parse(JSON.stringify(f.ST.builtEntries)),[['one',{parts:[part]}],['two',{parts:[part]}]]);
    assert.deepEqual(f.manifest,{one:{parts:[]},two:{parts:[]}},'source views do not mutate the physical manifest');
  }finally{f.settle();await pending;}
  assert.equal(f.events.at(-1),'sequence');
});

for(const failed of ['documents','mesh','narration','sections','gantry'] as const) test(failed+' failure prevents downstream boot',async()=>{
  const f=fixture({sceneAssets:failed==='narration'});
  const error=new Error('failed '+failed),pending=f.boot.loadDataset(f.loader,f.hooks);
  const rejected=assert.rejects(pending,problem=>String((problem as Error).message).includes(error.message));
  if(failed==='documents') f.docs.reject(error);
  else if(failed==='mesh') f.mesh.reject(error);
  else{f.docs.resolve();f.mesh.resolve({scene:f.scene});await flush();f[failed].reject(error);}
  f.settle();await rejected;await flush();
  assert.ok(!f.events.includes('ui'));
  assert.ok(!f.events.includes('sequence'));
  if(failed==='documents'||failed==='mesh'||failed==='narration') assert.ok(!f.events.includes('build'));
});

test('non-instanced projects discover variant paths from the manifest',async()=>{
  const f=fixture({instanced:false}),pending=f.boot.loadDataset(f.loader,f.hooks);
  assert.ok(!f.events.some(event=>event.startsWith('asset:')));
  f.docs.resolve();await flush();
  assert.deepEqual(f.events.filter(event=>event.startsWith('asset:')),['asset:immutable/p/one.glb','asset:immutable/p/two.glb']);
  f.settle();await pending;
  assert.equal(f.events.filter(event=>event==='cell').length,2);
  assert.equal(f.events.at(-1),'sequence');
});

test('contributor reads overlap without publishing into the anchor',async()=>{
  const f=fixture(),pending=f.boot.loadMemberDataset(f.loader,'second',f.ds);
  try{assert.ok(f.events.includes('asset:immutable/p/shared.glb'));}
  finally{f.settle();}
  const slot=await pending;
  assert.equal(slot.MANIFEST,f.manifest);
  assert.equal(f.ST.MANIFEST,undefined);
  assert.ok(!f.events.includes('sequence'));
  assert.ok(!f.events.includes('ui'));
});

test('empty projects request no resources',async()=>{
  const f=fixture();f.ST.DS={empty:true};
  await f.boot.loadDataset(f.loader,f.hooks);
  assert.deepEqual(f.events,['ui','empty','layout']);
});

test('plain projects load neither the frame generator nor the belt driver; belt descriptors load only the belt driver',async()=>{
  const plain=fixture({generated:''});
  plain.settle();
  await plain.boot.loadDataset(plain.loader,plain.hooks);
  assert.deepEqual(plain.imports,[]);
  const belted=fixture({generated:'',smartDescriptors:{'demo/belt':{kind:'belt',model:'path-belt'}}});
  belted.settle();
  await belted.boot.loadDataset(belted.loader,belted.hooks);
  assert.deepEqual(belted.imports,['./belt-driver/index.js']);
  assert.ok(belted.events.includes('belts'));
  const legacyBelted=fixture({generated:'',smartDescriptors:{'demo/xy':{kind:'belt',model:'xy-belt'},'demo/z':{kind:'belt',model:'z-belt'}}});
  legacyBelted.settle();
  await legacyBelted.boot.loadDataset(legacyBelted.loader,legacyBelted.hooks);
  assert.deepEqual(legacyBelted.imports,['./belt-driver/index.js','plugin:belt:xy-belt','plugin:belt:z-belt']);
});

// A project loaded in place while this one waits (core/state-project.ts projectLease): the stale load
// writes nothing and stops, at every wait of the boot chain.
for(const stage of ['documents','assets','narration','variants'] as const) test('a project replaced during the '+stage+' wait stops the load',async()=>{
  const f=fixture({instanced:stage!=='variants',sceneAssets:stage==='narration'}),pending=f.boot.loadDataset(f.loader,f.hooks);
  const outcome=pending.then(()=>null,(error: unknown)=>error);
  const replace=()=>{ f.ST.DS={...f.ds,project:'other'}; };
  if(stage==='documents') replace();
  f.docs.resolve();await flush();
  if(stage==='variants') replace();
  f.mesh.resolve({scene:f.scene});await flush();
  if(stage==='assets') replace();
  if(stage==='narration'){replace();f.narration.resolve([]);}
  f.sections.resolve();f.hardware.resolve();f.gantry.resolve();
  assert.match(String(await outcome),/Project load superseded/);
  const after=f.events.filter(event=>!event.startsWith('fetch:')&&!event.startsWith('asset:'));
  if(stage==='documents'){
    assert.equal(f.ST.MANIFEST,undefined,'no document of the stale load is installed');
    assert.deepEqual(after,[],'nothing is built for the stale load');
  }
  if(stage==='variants') assert.ok(!after.includes('cell'),'no variant of the stale load is added to the scene');
  if(stage==='narration') assert.ok(!after.includes('build'),'no shared scene of the stale load is built');
  assert.ok(!after.includes('ui')&&!after.includes('collect')&&!after.includes('sequence'),'no consumer runs for the stale load');
});
