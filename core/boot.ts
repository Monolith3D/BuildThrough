import { bundleLacksData, fetchData, readJsonSnapshot, runtimeResourceURL } from './data-transport.js';
import { readResponseBytes } from './download-progress.js';
import { loadPartNames } from './part-names.js';
import { PANELS_STATE, setPanels } from './state-panels.js';
import { CURSOR_STATE, setCursor } from './state-cursor.js';
import { SEQUENCE_STATE } from './state-sequence.js';
import { MODEL_STATE, setModel } from './state-model.js';
import { PROJECT_STATE, projectLease } from './state-project.js';
import './edge-fade.js';
import { APPEARANCE_DOCUMENT_LABEL, appearanceMap, applyMaterials, loadLook, setupLight, validateAppearanceDocument, type AppearanceDocument } from './appearance.js';
import { documentRefusal } from './doc-check.js';
import { loadBuilderCopy } from './builder-copy.js';
import { addCell } from './instance.js';
import { syncParametricScene } from './parametric-scene.js';
import { buildShared } from './loader.js';
import { MEMBERS_FILE, generatedMembersFor, loadMemberSections, overlayGeneratedMembers, parseMemberSpecs, setGeneratedMembers } from './generated-members.js';
import type { SectionProfile } from './frame-geometry.js';
import { anchorSlot, contributorSlot, setSlots, type DatasetSlot } from './dataset-slots.js';
import { sourceProjectOf, type DatasetRow } from './datasets.js';
import { collectMaterials, joinOrCollectMaterials, leaveMaterialBuckets } from './materials.js';
import { setSmartObjectMaterialHooks } from './smart-objects.js';
import { buildMeshLib, centerCells, type MeshLibrary } from './meshlib.js';
import { sani, sani3 } from './util.js';
import type * as THREE from 'three';
import { refreshBuildKeep, type BuildSpec } from './build-resolve.js';
import { syncFaceAppearances, type FaceGroupCatalog } from './face-highlights.js';
import { MANIFEST_DOCUMENT_LABEL, validateManifestDocument, type ManifestDocument, type ManifestPart } from './bom.js';
import { loadSceneAssetLibrary, syncSceneAssetSeats } from './scene-asset-runtime.js';

setSmartObjectMaterialHooks({join:joinOrCollectMaterials,leave:leaveMaterialBuckets});

interface FrameRuntime { syncFrameScene:()=>({created:number;removed:number;hardwareAdded:number;hardwareRemoved:number}|null);syncFrameLayer:(camera:THREE.Camera|null|undefined)=>void;frameSceneBoxKey:()=>string;disposeFrameScene:()=>void }
interface PrinterGantryRuntime { syncPrinterGantry:()=>boolean }
let frameScene:FrameRuntime|null=null, printerGantry:PrinterGantryRuntime|null=null, syncContributorsHook:(()=>void)|null=null;
export const registerFrameScene=(runtime:FrameRuntime)=>{ frameScene=runtime; };
export const registerPrinterGantry=(runtime:PrinterGantryRuntime)=>{ printerGantry=runtime; };
export const registerContributors=(sync:(()=>void)|null)=>{ syncContributorsHook=sync; };
export const syncLoadedFrameLayer=(camera:THREE.Camera|null|undefined)=>frameScene?.syncFrameLayer(camera);
export const loadedFrameSceneBoxKey=()=>frameScene?frameScene.frameSceneBoxKey():'';
const hasBeltDescriptor=(doc:unknown)=>objectDoc(doc)&&objectDoc(doc.descriptors)&&Object.values(doc.descriptors).some(entry=>objectDoc(entry)&&entry.kind==='belt');

interface VariantManifest { parts?:ManifestPart[] }
interface BootAsset { scene:THREE.Object3D }
interface BootLoader { loadAsync:(path:string)=>Promise<BootAsset>;parseAsync?:(data:ArrayBuffer,path:string)=>Promise<BootAsset> }

async function loadModelFiles(loader:BootLoader,files:readonly string[],kind:string):Promise<BootAsset>{
  if(files.length===1) return loader.loadAsync(runtimeResourceURL(String(files[0])));
  if(!loader.parseAsync) throw new Error('this loader cannot read a chunked '+kind);
  const urls=files.map(path=>runtimeResourceURL(path));
  const chunks=await Promise.all(urls.map(async (url,index)=>{
    const response=await fetch(url);
    if(!response.ok) throw new Error(kind+' part '+url+': HTTP '+response.status);
    return readResponseBytes(response,String(files[index]));
  }));
  const joined=new Uint8Array(chunks.reduce((sum,chunk)=>sum+chunk.length,0));
  let offset=0;
  for(const chunk of chunks){ joined.set(chunk,offset);offset+=chunk.length; }
  return loader.parseAsync(joined.buffer,String(urls[0]).replace(/[^/]*$/,''));
}

export function loadMeshLibrary(loader:BootLoader,ds:{lib:string;libParts?:readonly string[]}):Promise<BootAsset>{
  return loadModelFiles(loader,[ds.lib,...(ds.libParts||[])],'mesh library');
}

export function loadProjectModel(loader:BootLoader,ds:{modelChunks?:Readonly<Record<string,readonly string[]>>},path:string):Promise<BootAsset>{
  const chunks=ds.modelChunks?.[path.replace(/^\.\//,'')];
  return chunks?loadModelFiles(loader,chunks,'model'):loader.loadAsync(runtimeResourceURL(path));
}

export function projectModelLoader(loader:BootLoader,ds:{modelChunks?:Readonly<Record<string,readonly string[]>>}):BootLoader{
  return {loadAsync:path=>loadProjectModel(loader,ds,path)};
}
interface BootHooks {
  loadUI?:()=>void;layout?:()=>void;loadProjectData:()=>void|Promise<void>;fitAll?:()=>void;
  loadEmptySequence:()=>void;
  loadSequence?:()=>void|Promise<void>;requireMaterialReferences?:boolean;
}
interface BootSettleOptions { frames?:number;delay?:number;timeout?:number }
interface OverlaySettleOptions extends BootSettleOptions { fadeMs?:number }
interface MaterialBindingDocument { bindings:Record<string,string> }
type DocumentValidator=(document:unknown)=>string[];

function errorMessage(error:unknown){ return error instanceof Error?error.message:String(error||''); }

function tagVariant(vi:number,vkey:string,info:VariantManifest,root:THREE.Object3D){
  const label=String(vkey||'').replace(/^_/,'').replace(/_/g,' ').trim();
  const keys:string[]=[];
  (info.parts||[]).forEach(part=>{
    const rel=Array.isArray(part.rel)?part.rel:[];
    const leaf=rel[rel.length-1]||part.name||part.occId||'';
    const key=vi+'|'+sani3(part.occId||leaf);
    if(!MODEL_STATE.registry.has(key)) MODEL_STATE.registry.set(key,{meshes:[],name:part.name||leaf,comp:part.comp,occId:part.occId||'',geomId:part.geomId||'',componentId:part.componentId||'',vi,vkey,label});
    keys.push(key);
  });
  root.traverse(object=>{
    if(!('isMesh' in object)||!object.isMesh) return;
    const mesh=object as THREE.Mesh;
    let node:THREE.Object3D|null=mesh,key:string|null=null;
    while(node&&key===null){
      const leaf=((node.name||'').split('/').pop()||'').replace(/--\d+$/,'');
      if(MODEL_STATE.registry.has(vi+'|'+leaf)) key=vi+'|'+leaf;
      else node=node.parent;
    }
    if(key){ const entry=MODEL_STATE.registry.get(key); mesh.userData.partKey=key; mesh.userData.seat=mesh.position.clone(); entry?.meshes.push(mesh); }
  });
  MODEL_STATE.variants[vi]={vi,vkey,label,keys:[...new Set(keys)]};
}

export function setBuildState(spec:BuildSpec|null|undefined){
  setModel('BUILD', spec||null);
  const frame=frameScene?.syncFrameScene()??null;
  syncContributorsHook?.();
  const gantryChanged=printerGantry?.syncPrinterGantry()??false;
  syncParametricScene();
  syncSceneAssetSeats(spec?.config||{});
  if(frame&&(frame.created||frame.removed||frame.hardwareAdded||frame.hardwareRemoved)) refreshBuildKeep(MODEL_STATE.BUILD);
  else if(gantryChanged) refreshBuildKeep(MODEL_STATE.BUILD);
  if(SEQUENCE_STATE.SEQ&&Array.isArray(SEQUENCE_STATE.SEQ.steps)) setCursor('cur', Math.max(0,Math.min(CURSOR_STATE.cur,Math.max(0,SEQUENCE_STATE.SEQ.steps.length-1))));
  return SEQUENCE_STATE.SEQ;
}

function waitForBootUiSettle(opts:BootSettleOptions={}):Promise<void>{
  const requestedFrames=Number(opts.frames),requestedDelay=Number(opts.delay),requestedTimeout=Number(opts.timeout);
  const frames=Math.max(0,Number.isFinite(requestedFrames)?(requestedFrames|0):4);
  const delay=Math.max(0,Number.isFinite(requestedDelay)?requestedDelay:220);
  const timeout=Math.max(delay+80,Number.isFinite(requestedTimeout)?requestedTimeout:1200);
  return new Promise<void>(resolve=>{
    let done=false;
    const finish=()=>{ if(done) return; done=true; clearTimeout(fail); resolve(); };
    const afterFrames=()=>{ if(delay) setTimeout(finish,delay); else finish(); };
    const fail=setTimeout(finish,timeout);
    if(typeof requestAnimationFrame!=='function'){ afterFrames(); return; }
    let left=frames;
    const tick=()=>{ if(left--<=0) afterFrames(); else requestAnimationFrame(tick); };
    requestAnimationFrame(tick);
  });
}

export function hideLoadOverlayNow(){
  const element=typeof document!=='undefined'&&document.getElementById('loadOverlay');
  if(element) element.remove();
}

export async function hideLoadOverlayAfterSettled(opts:OverlaySettleOptions={}){
  await waitForBootUiSettle(opts);
  const element=typeof document!=='undefined'&&document.getElementById('loadOverlay');
  if(!element) return;
  element.classList.add('done');
  const fadeMs=Number(opts.fadeMs);
  setTimeout(()=>{ if(element.parentNode) element.remove(); },Number.isFinite(fadeMs)?fadeMs:200);
}

export async function fetchRequiredJson<T>(path:string,label:string,validate?:DocumentValidator):Promise<T>{
  return fetchProjectJson<T>(path,label,validate,null);
}

export async function fetchOptionalJson<T>(path:string|undefined,label:string,fallback:T,validate?:DocumentValidator):Promise<T>{
  if(!path||bundleLacksData(path)) return fallback;
  return fetchProjectJson<T>(path,label,validate,{fallback});
}

async function fetchProjectJson<T>(path:string,label:string,validate:DocumentValidator|undefined,absent:{fallback:T}|null):Promise<T>{
  if(!path) throw new Error(label+' path is missing');
  let response;
  try{ response=await fetchData(path); }
  catch(error){ throw new Error(label+' could not be fetched: '+errorMessage(error)); }
  if(absent&&response.status===404) return absent.fallback;
  if(!response.ok) throw new Error(label+' HTTP '+response.status);
  let document:unknown;
  try{ document=label===MANIFEST_DOCUMENT_LABEL?await readJsonSnapshot(response):await response.json(); }
  catch(error){ throw new Error(label+' is not valid JSON: '+errorMessage(error)); }
  if(validate){
    const problems=validate(document);
    if(problems.length) throw documentRefusal(label,path,problems);
  }
  return document as T;
}

const objectDoc=(document:unknown):document is Record<string,unknown>=>!!(document&&typeof document==='object'&&!Array.isArray(document));

async function overlayProjectMembers(library:MeshLibrary,project?:string,base?:string):Promise<void>{
  const key=project!==undefined?project:sourceProjectOf(PROJECT_STATE.DS);
  const root=String(base??PROJECT_STATE.DS?.base??'');
  let specs=generatedMembersFor(key);
  if(!specs.length&&root){
    const loaded=parseMemberSpecs(await fetchOptionalJson<unknown>(root+MEMBERS_FILE,'Project members',null));
    if(loaded.length){ setGeneratedMembers(key,loaded); specs=loaded; }
  }
  if(!specs.length) return;
  try{
    const sections=await loadMemberSections(specs,path=>fetchRequiredJson<SectionProfile>(path,'Traced section'));
    const report=overlayGeneratedMembers(library,specs,sections);
    if(report.missing.length) console.error('[members] not drawn, their section did not load:',report.missing.join(', '));
    if(report.replaced.length) console.warn('[members] the library still stores exported meshes for:',report.replaced.join(', '));
    if(report.fastenersMissing.length) console.warn('[members] drawn without their fasteners:',report.fastenersMissing.join(', '));
  }catch(error){
    console.error('[members] generated members could not be drawn',error);
  }
}

function projectDocumentRequests(ds:DatasetRow,manifestPath:string){
  return [
    fetchRequiredJson<ManifestDocument>(manifestPath,MANIFEST_DOCUMENT_LABEL,validateManifestDocument),
    ds.appearances
      ? fetchRequiredJson<AppearanceDocument>(ds.appearances,APPEARANCE_DOCUMENT_LABEL,validateAppearanceDocument)
      : Promise.reject<AppearanceDocument>(new Error(APPEARANCE_DOCUMENT_LABEL+' path is missing')),
    ds.materialBindings
      ? fetchRequiredJson<MaterialBindingDocument>(
        ds.materialBindings,
        'Project material bindings',
        document=>objectDoc(document)&&objectDoc(document.bindings) ? [] : ['bindings: must be an object of source material -> library material']
      )
      : Promise.reject<MaterialBindingDocument>(new Error('Project material bindings path is missing')),
    fetchOptionalJson<FaceGroupCatalog>(
      ds.faceGroups,
      'Project face groups',
      {format:'monolith-face-groups-v1',groups:{}},
      document=>objectDoc(document)&&document.format==='monolith-face-groups-v1'&&objectDoc(document.groups)
        ? [] : ['must be a monolith-face-groups-v1 document with a groups object']
    ),
    fetchOptionalJson<unknown>(
      ds.smartObjects,
      'Project smart objects',
      null,
      document=>objectDoc(document)&&document.format==='monolith-smart-objects-v1'&&objectDoc(document.descriptors)
        ? [] : ['must be a monolith-smart-objects-v1 document with a descriptors object']
    )
  ] as const;
}

export function loadDataset(loader:BootLoader,hooks:BootHooks):Promise<void>{
  registerAnchorSlot();
  if(!PROJECT_STATE.DS||PROJECT_STATE.DS.empty){
    if(hooks.loadUI) hooks.loadUI();
    setModel('APPR', {}); setModel('MATERIAL_BINDINGS', {}); setModel('FACE_GROUPS', {format:'monolith-face-groups-v1',groups:{}});
    setModel('smartObjectDescriptors', null); setModel('MANIFEST', null); setModel('BUILD_VARIANT_MAP', null); setModel('VARIANT_INDEX', []);
    hooks.loadEmptySequence(); if(hooks.layout) hooks.layout();
    return Promise.resolve();
  }
  const project=projectLease();
  const owned=()=>{ if(!project.current()) throw new Error('Project load superseded'); };
  return Promise.all([
    Promise.all(projectDocumentRequests(PROJECT_STATE.DS,PROJECT_STATE._manPath)),
    PROJECT_STATE.DS.instanced?loadMeshLibrary(loader,PROJECT_STATE.DS):null
  ]).then(([[manifest,appearance,materialBindingDoc,faceGroupDoc,smartObjectDoc],asset])=>{
    owned();
    setModel('APPR', appearanceMap(appearance));
    setModel('MATERIAL_BINDINGS', materialBindingDoc&&materialBindingDoc.bindings&&typeof materialBindingDoc.bindings==='object' ? materialBindingDoc.bindings : {});
    setModel('FACE_GROUPS', faceGroupDoc);
    setModel('smartObjectDescriptors', smartObjectDoc);
    setModel('MANIFEST', manifest);
    setModel('BUILD_VARIANT_MAP', null);
    const entries=Object.entries(manifest);
    setModel('nVar', entries.length);
    const built=asset
      ? Promise.resolve().then(async()=>{
        const library=buildMeshLib(asset.scene);
        await overlayProjectMembers(library);
        owned();
    if(hasBeltDescriptor(smartObjectDoc)){
      const belts=await import('./belt-driver/index.js'); owned();
      await belts.loadBeltDescriptorData(smartObjectDoc,String(PROJECT_STATE.DS.base||''),url=>fetchRequiredJson<unknown>(url,'XY belt paths')); owned();
    }
        const narration=await loadSceneAssetLibrary(smartObjectDoc,url=>fetchRequiredJson<unknown>(url,'Scene asset'),url=>loadProjectModel(loader,PROJECT_STATE.DS,url),library);
        owned();
        const sceneEntries=entries.map(([key,variant])=>[key,{...variant,parts:[...(variant.parts||[]),...narration]}] as [string,typeof variant]);
        (window as Window&{__meshLib?:MeshLibrary}).__meshLib=library;
        buildShared(sceneEntries,library);
      })
      : Promise.all(entries.map(([vkey,info],vi)=>loadProjectModel(loader,PROJECT_STATE.DS,PROJECT_STATE.DS.base+sani(vkey)+'.glb')
        .then(asset=>{ if(!project.current()) return; addCell(vi,asset.scene); tagVariant(vi,vkey,info,asset.scene); })
        .catch((error: unknown)=>console.error('variant',vkey,error))));
    return built.then(async()=>{
      owned();
      const models=projectModelLoader(loader,PROJECT_STATE.DS), needFrame=PROJECT_STATE.DS.generated==='frame', needGantry=needFrame&&!PROJECT_STATE.DS.printer?.source;
      if(!needFrame&&frameScene) frameScene.disposeFrameScene();
      if(!needGantry&&printerGantry) printerGantry.syncPrinterGantry();
      const [frameMod,gantryMod]=await Promise.all([needFrame?import('./frame-scene.js'):null,needGantry?import('./printer-gantry.js'):null]);
      owned();
      if(frameMod) frameScene=frameMod;
      if(gantryMod) printerGantry=gantryMod;
      await Promise.all([frameMod?.loadFrameSections(),frameMod?.loadFrameHardware(models),gantryMod?.loadPrinterGantry(models)]);
      owned();
      if(hooks.loadUI) hooks.loadUI();
      await loadPartNames(String(PROJECT_STATE.DS.base||''),PROJECT_STATE.DS.partNames!==false);
      owned();
      await hooks.loadProjectData();
      owned();
      await loadBuilderCopy();
      owned();
      if(PROJECT_STATE.DS.instanced&&!PANELS_STATE.spreadSaved) setPanels('spread', 480);
      centerCells();
      syncFaceAppearances();
      collectMaterials();
      await loadLook({requireMaterialReferences:hooks.requireMaterialReferences!==false});
      owned();
      applyMaterials();
      if(hooks.layout) hooks.layout();
      if(hooks.fitAll) hooks.fitAll();
      setupLight();
      if(hooks.loadSequence) await hooks.loadSequence();
    });
  });
}

export function registerAnchorSlot():DatasetSlot[]{
  if(!Array.isArray(PROJECT_STATE.SLOTS)||!PROJECT_STATE.SLOTS.length) setSlots([anchorSlot()]);
  return PROJECT_STATE.SLOTS as DatasetSlot[];
}

export async function loadContributorDataset(loader:BootLoader,id:string,ds:DatasetRow):Promise<DatasetSlot>{
  const slot=contributorSlot(id,ds);
  if(!ds||ds.empty) return slot;
  const [[manifest,appearance,materialBindingDoc],asset]=await Promise.all([
    Promise.all(projectDocumentRequests(ds,ds.manifest)),
    loadMeshLibrary(loader,ds)
  ]);
  slot.APPR=appearanceMap(appearance);
  slot.MATERIAL_BINDINGS=materialBindingDoc&&materialBindingDoc.bindings&&typeof materialBindingDoc.bindings==='object' ? materialBindingDoc.bindings : {};
  slot.MANIFEST=manifest;
  const entries=Object.entries(manifest);
  const library=buildMeshLib(asset.scene);
  await overlayProjectMembers(library,ds.project,ds.base);
  buildShared(entries,library,slot);
  return slot;
}
