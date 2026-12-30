import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { test } from 'node:test';
import ts from 'typescript';
import { must } from './checked.js';

// The entry point the evaluated boot script hands back (core/boot.ts), typed by what this test
// passes it: a stand-in loader and stand-in hooks.
interface BootUnderTest { loadDataset(loader:unknown,hooks:unknown):Promise<void> }

// Exercise the shipped boot orchestration with controlled resource completion.
// Rendering and document validation have their own real-module tests. Here the
// boundary is which resources may overlap and when consumers may see them.
const source=readFileSync(new URL('./boot.js',import.meta.url),'utf8');
const parsed=ts.createSourceFile('boot.js',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.JS);
const executable=parsed.statements.filter(node=>!ts.isImportDeclaration(node))
  .map(node=>node.getText(parsed).replace(/^export\s+/,'').replace(/\bimport\(/g,'__import(')).join('\n')
  +'\n;({loadDataset})';
function deferred(){let resolve:((value?:unknown)=>void)|undefined,reject:((reason?:unknown)=>void)|undefined;const promise=new Promise((yes,no)=>{resolve=yes;reject=no;});return {promise,resolve:must(resolve,'resolve'),reject:must(reject,'reject')};}
const flush=()=>new Promise(resolve=>setImmediate(resolve));
function fixture({sceneAssets=false,generated='frame',smartDescriptors={},members=false}:{members?:boolean;sceneAssets?:boolean;generated?:string;smartDescriptors?:Record<string,unknown>}={}){
  const events:string[]=[],imports:string[]=[],docs=deferred(),mesh=deferred(),narration=deferred(),sections=deferred(),hardware=deferred(),gantry=deferred();
  const ds={base:'p/',manifest:'manifest',lib:'p/shared.glb',id:'fixture',materialBindings:'bindings',faceGroups:'faces',smartObjects:'smart',...(generated?{generated}:{})};
  const manifest={one:{parts:[]}};
  const values:Record<string,unknown>={manifest,bindings:{bindings:{steel:'metal'}},faces:{format:'monolith-face-groups-v1',groups:{}},smart:{format:'monolith-smart-objects-v1',descriptors:smartDescriptors}};
  // The shared state the boot script sees inside its own context: whatever it writes, the test reads.
  const ST: Record<string,unknown>={DS:ds,_manPath:'manifest',registry:new Map()};
  const scene={traverse(){}};
  const note=(name:string)=>(..._args:unknown[])=>{events.push(name);};
  const registeredScenes=new Map<string,{id:string;phase:string;applies:(d:Record<string,unknown>)=>boolean;load:()=>Promise<void>;sync:()=>{registryChanged:boolean};dispose:()=>void}>();
  const modules:Record<string,unknown>={
    './belt-driver/index.js':{loadBeltDescriptorData:()=>{events.push('belts');return Promise.resolve();}},
  };
  const loadSitePlugins=async()=>{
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
  };
  const dependencies={
    THREE:{Group:class{visible=true;}},
    ST,PROJECT_STATE:ST,setProject:(key:string,value:unknown)=>(ST[key]=value),MODEL_STATE:ST,setModel:(key:string,value:unknown)=>(ST[key]=value),
    projectLease:()=>{ const ds=ST.DS; return {current:()=>ds===ST.DS}; },window:{},console,Promise,Error,
    __import:async(specifier:string)=>{imports.push(specifier);return modules[specifier];},
    loadSitePlugins,
    registerSceneGenerator:(g:{id:string;phase:string;applies:(d:Record<string,unknown>)=>boolean;load:()=>Promise<void>;sync:()=>{registryChanged:boolean};dispose:()=>void})=>{registeredScenes.set(g.id,g);},
    sceneGenerators:(phase?:string)=>[...registeredScenes.values()].filter(g=>!phase||g.phase===phase),
    stepAdapterFor:()=>null,
    bundleLacksData:()=>false,
    async fetchData(path:string){events.push('fetch:'+path);await docs.promise;return {ok:true,json:async()=>values[path]};},
    MANIFEST_DOCUMENT_LABEL:'manifest',
    manifestParts:(value:Record<string,{parts:unknown[]}>)=>Object.values(value).flatMap(model=>model.parts),validateManifestDocument:()=>[],partDetailsProblems:()=>[],
    documentRefusal:(_label:string,_path:string,problems:string[])=>new Error(problems.join(',')),
    fetchProjectPayload:async()=>null,knowSizes(){},loadMeshes:async(_id:string,names:string[])=>{events.push('meshes:'+names.join(','));},meshOfPart:()=>'',missingShapes:()=>[],takeArrivals:()=>true,
    openModel:async(loader:{loadAsync:(path:string)=>unknown},_id:string,[index]:[string],parts:unknown)=>(await Promise.all([loader.loadAsync(index),parts]))[0],
    loadShapes:async(_files:unknown,_show:unknown,_others:unknown,beside:()=>Promise<unknown>)=>{events.push('shapes');await beside();},
    sizeShapes:new Map(),SIZE_SHAPES_FILE:'size_shapes.glb',
    readBuilderRoute:()=>({}),configurableMatrix:()=>false,MATRIX_STATE:ST,DATASETS:{},
    buildMeshLib:()=>{events.push('mesh-library');return new Map(members ? [['screw', 'mesh']] : []);},
    MEMBERS_FILE:'members.json',generatedMembersFor:()=>members?[{fasteners:[{library:'screw'}]}]:[],
    clearMemberDrawingSources:note('clear-sources'),
    loadMemberSections:()=>Promise.reject(new Error('section failed')),
    overlayGeneratedMembers:(library:Map<string, string>,_specs:unknown,profiles:object)=>{
      ST.sources={screw:library.get('screw'),profiles};return {missing:['rail'],replaced:[],fastenersMissing:[]};
    },parseMemberSpecs:()=>[],setGeneratedMembers:()=>{},buildShared:(parts:unknown)=>{events.push('build');ST.builtParts=parts;},
    loadSceneAssetLibrary:()=>sceneAssets?(events.push('narration'),narration.promise):Promise.resolve([]),
    loadPartNames:note('names'),loadBuilderCopy:note('copy'),centerCells:note('center'),
    openProject:()=>({registry:new Map()}),allPartners:()=>[],refreshTransparentEdges(){},invalidate(){},syncFaceAppearances:note('faces'),loadLook:note('look'),
    applyMaterials:note('materials'),setupLight:note('light')
  };
  const boot=runInNewContext(executable,dependencies) as BootUnderTest;
  const loader={loadAsync:(path:string)=>{events.push('asset:'+path);return mesh.promise;}};
  const hooks={loadProjectData:note('project'),loadGuide:note('guide')};
  const settle=()=>{docs.resolve();mesh.resolve({scene});narration.resolve([]);sections.resolve();hardware.resolve();gantry.resolve();};
  return {boot,loader,hooks,ST,ds,events,imports,docs,mesh,narration,sections,hardware,gantry,scene,manifest,settle};
}

for(const first of ['documents','mesh']) test('independent project reads overlap, '+first+' finishes first',async()=>{
  const f=fixture(),pending=f.boot.loadDataset(f.loader,f.hooks);
  try{
    assert.ok(f.events.includes('asset:p/shared.glb'),'mesh request must start before JSON completes');
    assert.equal(f.events.filter(event=>event.startsWith('fetch:')).length,4);
    if(first==='documents') f.docs.resolve(); else f.mesh.resolve({scene:f.scene});
    await flush();
    assert.ok(!f.events.includes('build'),'neither input alone can build the scene');
    assert.equal(f.ST.MANIFEST,undefined,'no partial application before the resource group completes');
  }finally{f.settle();await pending;}
  assert.equal(f.ST.MANIFEST,f.manifest);
  assert.equal(f.events.filter(event=>event.startsWith('asset:')).length,1);
  assert.deepEqual(f.events.filter(event=>!event.startsWith('fetch:')&&!event.startsWith('asset:')),
    ['mesh-library','build','names','project','copy','center','look','materials','light','guide','shapes','sections','hardware','gantry','faces']);
});

test('the shapes of a size are opened once the guide has told the sizes, and before the build asks for its files',async()=>{
  const sizer={shapes:(doc:string[])=>new Set(doc)};
  const f=fixture(),told=(doc:string[],own:object=sizer)=>()=>{f.events.push('guide');f.ST.SIZES={sizer:own,doc};};
  f.settle();
  await f.boot.loadDataset(f.loader,{...f.hooks,loadGuide:told(['long'])});
  assert.deepEqual(f.events.slice(f.events.indexOf('guide'),f.events.indexOf('shapes')+1),['guide','asset:p/size_shapes.glb','mesh-library','shapes']);
  for(const [label,own,doc] of [['an empty shape list',sizer,[]],['a sizer without stored shapes',{},['long']]] as const){
    const plain=fixture();
    plain.settle();
    await plain.boot.loadDataset(plain.loader,{...plain.hooks,loadGuide:()=>{plain.ST.SIZES={sizer:own,doc};}});
    assert.ok(!plain.events.includes('asset:p/size_shapes.glb'),label+' opens no shapes file');
  }
});

test('generated assets overlap and come with the shapes of the build, and all settle before the picture is made',async()=>{
  const f=fixture(),pending=f.boot.loadDataset(f.loader,f.hooks);
  try{
    f.docs.resolve();f.mesh.resolve({scene:f.scene});await flush();
    for(const event of ['sections','hardware','gantry']) assert.ok(f.events.includes(event),event+' starts without waiting for another asset');
    f.hardware.resolve();f.gantry.resolve();await flush();
    assert.ok(!f.events.includes('faces'));
  }finally{f.settle();await pending;}
  assert.equal(f.events.at(-1),'faces');
});

test('scene assets settle before shared scene construction and downstream consumers',async()=>{
  const f=fixture({sceneAssets:true}),pending=f.boot.loadDataset(f.loader,f.hooks),part={occId:'source',narrationOnly:true};
  try{
    f.docs.resolve();f.mesh.resolve({scene:f.scene});await flush();
    assert.ok(f.events.includes('narration'));
    assert.ok(!f.events.includes('build')&&!f.events.includes('names'));
    f.narration.resolve([part]);await flush();
    assert.deepEqual(JSON.parse(JSON.stringify(f.ST.builtParts)),[part]);
    assert.deepEqual(f.manifest,{one:{parts:[]}},'source views do not mutate the physical manifest');
  }finally{f.settle();await pending;}
  assert.equal(f.events.at(-1),'faces');
});

for(const failed of ['documents','mesh','narration','sections','gantry'] as const) test(failed+' failure prevents downstream boot',async()=>{
  const f=fixture({sceneAssets:failed==='narration'});
  const error=new Error('failed '+failed),pending=f.boot.loadDataset(f.loader,f.hooks);
  const rejected=assert.rejects(pending,problem=>String((problem as Error).message).includes(error.message));
  if(failed==='documents') f.docs.reject(error);
  else if(failed==='mesh') f.mesh.reject(error);
  else{f.docs.resolve();f.mesh.resolve({scene:f.scene});await flush();f[failed].reject(error);}
  f.settle();await rejected;await flush();
  assert.ok(!f.events.includes('faces'));
  if(failed!=='sections'&&failed!=='gantry') for(const event of ['build','names','guide']) assert.ok(!f.events.includes(event));
});

test('empty projects request no resources',async()=>{
  const f=fixture();f.ST.DS={empty:true};
  await f.boot.loadDataset(f.loader,f.hooks);
  assert.deepEqual(f.events,[]);
});

test('a project loads the belt driver only for a belt of its own',async()=>{
  const plain=fixture({generated:''});
  plain.settle();
  await plain.boot.loadDataset(plain.loader,plain.hooks);
  assert.deepEqual(plain.imports,[]);
  const belted=fixture({generated:'',smartDescriptors:{'demo/belt':{kind:'belt',model:'path-belt'}}});
  belted.settle();
  await belted.boot.loadDataset(belted.loader,belted.hooks);
  assert.deepEqual(belted.imports,['./belt-driver/index.js']);
  assert.ok(belted.events.includes('belts'));
});

// A project loaded in place while this one waits (core/state-project.ts projectLease): the stale load
// writes nothing and stops, at every wait of the boot chain.
for(const stage of ['documents','assets','narration'] as const) test('a project replaced during the '+stage+' wait stops the load',async()=>{
  const f=fixture({sceneAssets:stage==='narration'}),pending=f.boot.loadDataset(f.loader,f.hooks);
  const outcome=pending.then(()=>null,(error: unknown)=>error);
  const replace=()=>{ f.ST.DS={...f.ds,project:'other'}; };
  if(stage==='documents') replace();
  f.docs.resolve();await flush();
  f.mesh.resolve({scene:f.scene});await flush();
  if(stage==='assets'){assert.ok(f.events.includes('shapes'));replace();}
  if(stage==='narration'){replace();f.narration.resolve([]);}
  f.sections.resolve();f.hardware.resolve();f.gantry.resolve();
  assert.match(String(await outcome),/Project load superseded/);
  const after=f.events.filter(event=>!event.startsWith('fetch:')&&!event.startsWith('asset:'));
  if(stage==='documents'){
    assert.equal(f.ST.MANIFEST,undefined,'no document of the stale load is installed');
    assert.deepEqual(after,[],'nothing is built for the stale load');
  }
  if(stage==='narration') assert.ok(!after.includes('build'),'no shared scene of the stale load is built');
  if(stage!=='assets') assert.ok(!after.includes('names')&&!after.includes('guide'),'no consumer runs for the stale load');
  assert.ok(!after.includes('faces'),'no picture is made for the stale load');
});

test('a failed section still leaves the fastener library for the STEP retry', async () => {
  const f = fixture({ members: true });
  f.settle();
  await f.boot.loadDataset(f.loader, f.hooks);
  assert.ok(f.events.includes('clear-sources'));
  assert.ok(f.events.includes('meshes:screw'));
  assert.deepEqual(JSON.parse(JSON.stringify(f.ST.sources)), { screw: 'mesh', profiles: {} });
});
