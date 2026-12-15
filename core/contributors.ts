import * as THREE from 'three';
import { CONFIGURATION_STATE } from './state-configuration.js';
import { MATRIX_STATE } from './state-matrix.js';
import { MODEL_STATE } from './state-model.js';
import { PROJECT_STATE, projectLease } from './state-project.js';
import { SURFACES_STATE } from './state-surfaces.js';
import { DATASETS } from './datasets.js';
import type { DatasetRow } from './datasets.js';
import { fetchData } from './data-transport.js';
import { selectorBuildParts } from './project-selector.js';
import { setSlots, slots } from './dataset-slots.js';
import { configCode, matrixAxes, matrixTabs, resolveBuildConfig, unstoredSizeKey } from './build-lanes.js';
import { applySizeKeys, dimensionCode, effectiveDimension, effectiveDimensionValues, unstoredSizeText } from './dimensions.js';
import { formatBuilderHash } from './builder-route.js';
import { matrixExclusion, selectedOccurrenceIds } from './matrix-selection-domain.js';
import { mountAnchor, validateMatrixDocument } from './matrix-document.js';
import { reconcileMatrixWithManifest } from './matrix-seed.js';
import { frameInputFromConfig } from './frame-config.js';
import { buildFrameModel } from './frame-model.js';
import { framePlacements, placementsBox } from './frame-placement.js';
import { FRAME_GENERATOR, FRAME_LAYER, placementGroup } from './frame-build.js';
import { occurrenceRegistryKey } from './util.js';
import { cellMeshes } from './meshlib.js';
import { fetchSequenceDoc } from './sequence-storage.js';
import { configureGroupHides } from './configure-hidden.js';
import type { ConfigureHideSequence } from './configure-hidden.js';
import type { BuildPart, PartPin } from './project-selector.js';
import type { BuildConfig } from './build-lanes.js';
import type { MatrixDocument, MatrixMount, SeatPlace } from './matrix-document.js';
import type { BuildSpec } from './build-resolve.js';
import type { BomSource } from './bom.js';
import type { DatasetSlot } from './dataset-slots.js';
import { readSizeDocumentsFor } from './size-documents.js';
import type { SizeDocuments } from './size-documents.js';
import { sizeContributorScene } from './parametric-scene.js';

const FIT_TOLERANCE_MM=0.01;

export interface Contributor {
  slot:DatasetSlot;matrix:MatrixDocument;bom:BomSource|null;config:BuildConfig;
  hides:(key:string)=>boolean;
  context:{fields:string[];keys:Set<string>}[];
  problem:string;problemAt:string;
  hasGuide:boolean;
  sizes?:SizeDocuments|null;
  mounted?:{signature:string;groups:THREE.Group[]};
}

export interface ContributorHooks<Loader=unknown> {
  loader:Loader;
  loadDataset:(loader:Loader,id:string,ds:DatasetRow)=>Promise<DatasetSlot>;
  ready:()=>void;
}

const loaded=new Map<string,Contributor>();
const loading=new Set<string>();
const failed=new Map<string,string>();
let hooks:ContributorHooks<never>|null=null;
export function setContributorHooks<Loader>(next:ContributorHooks<Loader>|null):void{ hooks=next as ContributorHooks<never>|null; }
const arrivals=new Set<()=>void>();
export function onContributorArrived(listener:()=>void):()=>void{ arrivals.add(listener); return ()=>arrivals.delete(listener); }

let livePages:string[]|null=null;
export function setLiveConfigPages(ids:string[]):void{
  const changed=JSON.stringify(ids)!==JSON.stringify(livePages);
  livePages=ids;
  if(changed) syncContributors();
}

function ownerSize():Record<string,number>{
  return effectiveDimensionValues(MATRIX_STATE.MAT,CONFIGURATION_STATE.cfgSize,CONFIGURATION_STATE.treeCfg);
}

function contributorParts():{part:BuildPart;included:boolean}[]{
  const config=CONFIGURATION_STATE.treeCfg||{};
  return (selectorBuildParts(String(PROJECT_STATE.projKey||''),config)||[]).filter(part=>part.project)
    .map(part=>({part,included:part.fields.every(field=>config[field]!=='N')}));
}

export function includedContributors():{part:BuildPart;contributor:Contributor}[]{
  return contributorParts().flatMap(({part,included})=>{
    const contributor=included?loaded.get(String(part.project)):undefined;
    return contributor?[{part,contributor}]:[];
  });
}

const globRe=(glob:string)=>new RegExp('^'+glob.split('*').map(text=>text.replace(/[.+?^${}()|[\]\\]/g,'\\$&')).join('.*')+'$');

function hideSlot(slot:DatasetSlot):void{
  slot.registry.forEach(entry=>entry.meshes.forEach(mesh=>{ mesh.visible=false; mesh.layers.set(FRAME_LAYER); }));
}
function detachSlot(slot:DatasetSlot|null):void{
  if(!slot) return;
  hideSlot(slot);
  slot.cells.forEach(cell=>{ cell.group.parent?.remove(cell.group); });
}

async function load(part:BuildPart):Promise<void>{
  const id=String(part.project), ds=DATASETS[id];
  if(!hooks||!ds||loading.has(id)||failed.has(id)) return;
  const lease=projectLease();
  loading.add(id);
  let slot:DatasetSlot|null=null;
  let ready=false;
  try{
    if(!ds.matrix) throw new Error('no decision tree');
    slot=await hooks.loadDataset(hooks.loader,id,ds);
    hideSlot(slot);
    if(!lease.current()){ detachSlot(slot); return; }
    const [matrixResponse,bom]=await Promise.all([
      fetchData(ds.matrix),
      ds.derivedPaths.bom?fetchData(ds.derivedPaths.bom).then(response=>response.ok?response.json() as Promise<BomSource>:null):Promise.resolve(null)
    ]);
    if(!matrixResponse.ok) throw new Error('decision tree HTTP '+matrixResponse.status);
    const matrixDoc:unknown=await matrixResponse.json();
    const { doc }=await fetchSequenceDoc(ds.seq||id,{surface:'builder'});
    if(!lease.current()){ detachSlot(slot); return; }
    const seq=(doc as {seq?:ConfigureHideSequence&{steps?:unknown[]}}|null)?.seq;
    const hasGuide=!!(seq&&Array.isArray(seq.steps)&&seq.steps.length);
    const hides=configureGroupHides(seq?{groups:seq.groups||[],roleGroup:seq.roleGroup||{}}:null);
    const problems=validateMatrixDocument(matrixDoc);
    if(problems.length) throw new Error('its decision tree is refused: '+problems.slice(0,3).join(', '));
    const matrix=reconcileMatrixWithManifest(matrixDoc as MatrixDocument,slot.MANIFEST).document;
    slot.MAT=matrix;
    const context=Object.entries(part.context||{}).map(([fields,containers])=>{
      const patterns=containers.map(globRe), keys=new Set<string>();
      slot?.registry.forEach((entry,key)=>{ if(String(entry.path||'').split('+').some(segment=>patterns.some(re=>re.test(segment.replace(/:\d+$/,''))))) keys.add(key); });
      return {fields:fields.split(','),keys};
    });
    const sizes=await readSizeDocumentsFor(matrix,String(ds.base||''));
    if(!lease.current()){ detachSlot(slot); return; }
    failed.delete(id);
    loaded.set(id,{slot,matrix,bom,config:{},hides,context,problem:'',problemAt:'',hasGuide,sizes});
    setSlots([...slots().filter(other=>other.id!==id),slot]);
    ready=true;
  }catch(error){
    detachSlot(slot);
    const message=error instanceof Error?error.message:String(error||'failed to load');
    if(lease.current()){
      failed.set(id,message);
      hooks.ready();
    }
    console.error('[contributor]',id,error);
  }finally{ loading.delete(id); }
  if(ready){
    hooks.ready();
    arrivals.forEach(listener=>listener());
  }
}

const contributorDimensions=(matrix:MatrixDocument)=>Array.isArray(matrix.dimensions)?matrix.dimensions:[];

const partPin=(part:BuildPart)=>followPin(part.pin||{},CONFIGURATION_STATE.treeCfg||{},ownerChoices(part));

function ownerChoices(part:BuildPart):BuildConfig{
  const config=CONFIGURATION_STATE.treeCfg||{};
  const tab=matrixTabs(MATRIX_STATE.MAT).find(item=>item.include&&part.fields.includes(item.include));
  return Object.fromEntries(tab?matrixAxes(MATRIX_STATE.MAT).filter(axis=>axis.tab===tab.id&&!part.fields.includes(axis.id)&&config[axis.id]!=null).map(axis=>[axis.id,String(config[axis.id])]):[]);
}

export function followPin(pin:Readonly<PartPin>,build:Readonly<BuildConfig>,choices:Readonly<BuildConfig>):Record<string,string|string[]>{
  return Object.fromEntries(Object.entries(pin).flatMap(([field,value]):[string,string|string[]][]=>{
    if(typeof value==='string'||Array.isArray(value)) return [[field,value]];
    const listed=value.map[String(build[value.from])], allowed=Array.isArray(listed)?listed:[], chosen=choices[field];
    return allowed.length?[[field,chosen!=null&&allowed.includes(chosen)?chosen:allowed]]:[];
  }));
}

export function contributorConfig(matrix:MatrixDocument,pin:Readonly<Record<string,string|string[]>>,size:Record<string,number>|null|undefined,choices:Readonly<BuildConfig>={}):BuildConfig{
  const config:BuildConfig={};
  for(const axis of matrix.axes||[]){ const fallback=axis.values.find(value=>value.default)||axis.values[0]; if(fallback) config[axis.id]=fallback.code; }
  for(const axis of matrix.axes||[]){ const chosen=choices[axis.id]; if(chosen!=null&&axis.values.some(value=>value.code===chosen)) config[axis.id]=chosen; }
  for(const [axis,value] of Object.entries(pin)){ const allowed=Array.isArray(value)?value:[value], chosen=choices[axis]; if(allowed[0]!=null) config[axis]=chosen!=null&&allowed.includes(chosen)?chosen:allowed[0]; }
  applySizeKeys(matrix,config,size,contributorDimensions(matrix));
  let out=resolveBuildConfig(matrix,config);
  for(let pass=0;pass<Object.keys(pin).length;pass++){
    let repaired=false;
    for(const [axis,value] of Object.entries(pin)){ const allowed=Array.isArray(value)?value:[value]; if(out[axis]!=null&&allowed.length&&!allowed.includes(String(out[axis]))) for(const code of allowed){ const next=resolveBuildConfig(matrix,{...out,[axis]:code},axis,true); if(allowed.includes(String(next[axis]))){ out=next; repaired=true; break; } } }
    if(!repaired) break;
  }
  return out;
}

function modelFrameBox(){
  const input=frameInputFromConfig(MATRIX_STATE.MAT,CONFIGURATION_STATE.treeCfg||{},CONFIGURATION_STATE.cfgSize);
  return placementsBox(framePlacements(buildFrameModel(input)).filter(item=>placementGroup(item)==='printer-frame'));
}

function hiddenContextKeys(contributor:Contributor):Set<string>{
  const config=CONFIGURATION_STATE.treeCfg||{};
  return new Set(contributor.context.filter(item=>item.fields.every(field=>config[field]==='Y')).flatMap(item=>[...item.keys]));
}

function drawnKeys(contributor:Contributor,spec:BuildSpec):Set<string>{
  const keys=new Set<string>(), hidden=hiddenContextKeys(contributor);
  contributor.slot.registry.forEach((_,key)=>{ if(!spec.exclude?.has(key)&&!hidden.has(key)&&!contributor.hides(key)) keys.add(key); });
  return keys;
}

export function syncContributors():void{
  const parts=contributorParts();
  const shown=new Set<string>();
  const ownerCell=MODEL_STATE.cells?.[0]?.group;
  const tabs=matrixTabs(MATRIX_STATE.MAT);
  const activeTab=SURFACES_STATE.configOn?(CONFIGURATION_STATE.cfgPreviewTab?.[String(PROJECT_STATE.projKey||PROJECT_STATE.dsKey||'project')]||''):'';
  const size=ownerSize();
  for(const {part,included} of parts){
    if(!included) continue;
    const id=String(part.project), contributor=loaded.get(id);
    if(!contributor){ void load(part); continue; }
    contributor.config=contributorConfig(contributor.matrix,partPin(part),size,ownerChoices(part));
    const exclude=new Set([...matrixExclusion(contributor.matrix,contributor.config).excludedOccurrenceIds].map(occurrenceRegistryKey));
    const selected=selectedOccurrenceIds(contributor.matrix,contributor.config);
    const spec:BuildSpec={config:contributor.config,variants:new Set([0]),vars:new Set([0]),vkeys:[],rows:[],exclude,keep:new Set([...selected].map(occurrenceRegistryKey))};
    contributor.slot.BUILD=spec;
    const mount=contributor.matrix.mount;
    let page=tabs.findIndex(tab=>tab.include&&part.fields.includes(tab.include));
    const ownPage=tabs[page];
    if(ownPage&&livePages&&livePages.length>1&&!livePages.includes(ownPage.id)){
      const hosts=contributor.context.flatMap(item=>item.fields);
      const hostPage=Math.max(-1,...tabs.map((tab,index)=>tab.include&&hosts.includes(tab.include)&&livePages?.includes(tab.id)?index:-1));
      page=hostPage>=0?hostPage:tabs.findIndex(tab=>livePages?.includes(tab.id));
    }
    const onPage=!activeTab||page<0||tabs.findIndex(tab=>tab.id===activeTab)>=page;
    const keys=drawnKeys(contributor,spec);
    const seat=mount?seatMounted(contributor,mount,keys,ownerCell,size):contributor.sizes?seatParametric(contributor,id,ownerCell,size):seatContributor(contributor,spec,ownerCell);
    contributor.problemAt=problemKey(contributor.config);
    contributor.slot.registry.forEach((entry,key)=>entry.meshes.forEach(mesh=>{ mesh.visible=!mount&&onPage&&seat&&keys.has(key); }));
    contributor.mounted?.groups.forEach(group=>{ group.visible=!!mount&&onPage&&seat; });
    shown.add(id);
  }
  loaded.forEach((contributor,id)=>{
    if(shown.has(id)) return;
    contributor.slot.registry.forEach(entry=>entry.meshes.forEach(mesh=>{ mesh.visible=false; }));
    contributor.mounted?.groups.forEach(group=>{ group.visible=false; });
  });
}

function placeMatrix(place:SeatPlace,size:Readonly<Record<string,number>>):THREE.Matrix4{
  const [x,y,z]=(place.at||[0,0,0]).map(value=>typeof value==='number'?value:(value.plus||0)+(value.times??1)*(size[value.size]??0));
  const turn=new THREE.Euler(...(place.rotate||[0,0,0]).map(degrees=>THREE.MathUtils.degToRad(degrees)) as [number,number,number]);
  return new THREE.Matrix4().compose(new THREE.Vector3(x,y,z),new THREE.Quaternion().setFromEuler(turn),new THREE.Vector3(1,1,1));
}

export function seatPlacements(base:MatrixDocument|null|undefined,mount:MatrixMount,config:Readonly<Record<string,unknown>>,size:Readonly<Record<string,number>>,own:Readonly<Record<string,unknown>>={}):THREE.Matrix4[]{
  const anchor=mountAnchor(mount,own);
  if(!anchor) return [];
  const origin=placeMatrix(anchor,size).invert();
  return mount.seats.flatMap(id=>{
    const seat=(base?.seats||[]).find(item=>item.id===id&&Object.entries(item.when||{}).every(([field,codes])=>codes.includes(String(config[field]??''))));
    return seat?[placeMatrix(seat,size).multiply(origin)]:[];
  });
}

function stackKeys(contributor:Contributor,mount:MatrixMount):Set<string>{
  const patterns=mount.stack.map(globRe), keys=new Set<string>();
  contributor.slot.registry.forEach((entry,key)=>{ if([String(entry.occId||''),...String(entry.path||'').split('+')].some(name=>patterns.some(re=>re.test(name)))) keys.add(key); });
  return keys;
}

function seatMounted(contributor:Contributor,mount:MatrixMount,keys:Set<string>,ownerCell:THREE.Object3D|undefined,size:Record<string,number>):boolean{
  const seated=0, cell=contributor.slot.cells[seated]?.group;
  if(!cell||!ownerCell){ contributor.problem='no base to mount on'; return false; }
  cell.position.copy(ownerCell.position);
  cell.quaternion.copy(ownerCell.quaternion);
  cell.scale.copy(ownerCell.scale);
  const placements=seatPlacements(MATRIX_STATE.MAT,mount,CONFIGURATION_STATE.treeCfg||{},size,contributor.config);
  const stack=[...stackKeys(contributor,mount)].filter(key=>keys.has(key));
  const signature=JSON.stringify([placements.map(matrix=>matrix.elements),stack]);
  if(contributor.mounted?.signature!==signature){
    contributor.mounted?.groups.forEach(group=>group.removeFromParent());
    contributor.mounted={signature,groups:placements.map(matrix=>{
      const group=new THREE.Group();
      group.matrixAutoUpdate=false;
      group.matrix.copy(matrix);
      for(const key of stack){ const entry=contributor.slot.registry.get(key); for(const mesh of entry?cellMeshes(entry,seated):[]){ const copy=mesh.clone(); copy.visible=true; group.add(copy); } }
      cell.add(group);
      return group;
    })};
  }
  contributor.problem=!mountAnchor(mount,contributor.config)?'no mount anchor matches its choices':!placements.length?'no seat it mounts at is offered with these choices':!stack.length?'its stack matched no parts':'';
  return !contributor.problem;
}

export function contributorSets(contributor:Contributor):number{
  const mount=contributor.matrix.mount;
  return mount?seatPlacements(MATRIX_STATE.MAT,mount,CONFIGURATION_STATE.treeCfg||{},ownerSize(),contributor.config).length:1;
}

const box=new THREE.Box3(), partBox=new THREE.Box3();
function seatContributor(contributor:Contributor,spec:BuildSpec,ownerCell:THREE.Object3D|undefined):boolean{
  const cell=contributor.slot.cells[0]?.group;
  const model=PROJECT_STATE.DS?.generated===FRAME_GENERATOR?modelFrameBox():null;
  if(!cell||!ownerCell||!model){ contributor.problem='no frame model to stand on'; return false; }
  if(!contributor.context.length){
    const shift=new THREE.Vector3((model.min[0]+model.max[0])/2,(model.min[1]+model.max[1])/2,model.min[2])
      .applyQuaternion(ownerCell.quaternion).multiply(ownerCell.scale);
    cell.position.copy(ownerCell.position).add(shift);
    cell.quaternion.copy(ownerCell.quaternion);
    cell.scale.copy(ownerCell.scale);
    contributor.problem='';
    return true;
  }
  box.makeEmpty();
  for(const item of contributor.context) for(const key of item.keys){
    if(spec.exclude?.has(key)) continue;
    for(const mesh of contributor.slot.registry.get(key)?.meshes||[]){
      if(!mesh.geometry.boundingBox) mesh.geometry.computeBoundingBox();
      mesh.updateMatrix();
      if(mesh.geometry.boundingBox) box.union(partBox.copy(mesh.geometry.boundingBox).applyMatrix4(mesh.matrix));
    }
  }
  if(box.isEmpty()){ contributor.problem='its frame context matched no parts'; return false; }
  const size=box.getSize(new THREE.Vector3()), want=new THREE.Vector3(model.max[0]-model.min[0],model.max[1]-model.min[1],model.max[2]-model.min[2]);
  if(Math.max(Math.abs(size.x-want.x),Math.abs(size.y-want.y),Math.abs(size.z-want.z))>FIT_TOLERANCE_MM){
    contributor.problem=`its frame is ${size.toArray().map(v=>v.toFixed(1)).join(' × ')} mm, the build's ${want.toArray().map(v=>v.toFixed(1)).join(' × ')} mm`;
    return false;
  }
  const shift=new THREE.Vector3(model.min[0],model.min[1],model.min[2]).sub(box.min).applyQuaternion(ownerCell.quaternion).multiply(ownerCell.scale);
  cell.position.copy(ownerCell.position).add(shift);
  cell.quaternion.copy(ownerCell.quaternion);
  cell.scale.copy(ownerCell.scale);
  contributor.problem='';
  return true;
}

function seatParametric(contributor:Contributor,id:string,ownerCell:THREE.Object3D|undefined,at:Record<string,number>):boolean{
  const cell=contributor.slot.cells[0]?.group;
  const model=PROJECT_STATE.DS?.generated===FRAME_GENERATOR?modelFrameBox():null;
  const sizes=contributor.sizes;
  if(!cell||!ownerCell||!model||!sizes){ contributor.problem='no frame model to stand on'; return false; }
  const outside=(contributor.matrix.dimensions||[]).map(dim=>effectiveDimension(dim,contributor.config))
    .filter(dim=>typeof at[dim.id]==='number'&&((at[dim.id] as number)<dim.min||(at[dim.id] as number)>dim.max));
  if(outside.length){
    const [first]=outside, same=outside.every(dim=>dim.min===first?.min&&dim.max===first.max);
    contributor.problem=same&&first?`it is offered at ${first.min} to ${first.max} mm on ${outside.map(dim=>dim.label||dim.id).join(', ')}`
      :`it is offered at ${outside.map(dim=>`${dim.label||dim.id} ${dim.min} to ${dim.max} mm`).join(', ')}`;
    return false;
  }
  const scene=sizeContributorScene(id,contributor.slot.registry,sizes.recipe,contributor.config,at);
  if(!scene){ contributor.problem='its size recipe cannot place it for this printer'; return false; }
  const size=[0,1,2].map(i=>(scene.bounds.max[i] as number)-(scene.bounds.min[i] as number));
  const want=[model.max[0]-model.min[0],model.max[1]-model.min[1],model.max[2]-model.min[2]];
  if(size.some((v,i)=>Math.abs(v-(want[i] as number))>FIT_TOLERANCE_MM)){
    contributor.problem=`its frame is ${size.map(v=>v.toFixed(1)).join(' × ')} mm, the build's ${want.map(v=>v.toFixed(1)).join(' × ')} mm`;
    return false;
  }
  const shift=new THREE.Vector3(model.min[0]-scene.bounds.min[0],model.min[1]-scene.bounds.min[1],model.min[2]-scene.bounds.min[2])
    .applyQuaternion(ownerCell.quaternion).multiply(ownerCell.scale);
  cell.position.copy(ownerCell.position).add(shift);
  cell.quaternion.copy(ownerCell.quaternion);
  cell.scale.copy(ownerCell.scale);
  contributor.problem='';
  return true;
}

export function contributorProblems():string[]{
  const size=ownerSize();
  return contributorParts().flatMap(({part,included})=>{
    if(!included) return [];
    const id=String(part.project);
    const loadError=failed.get(id);
    if(loadError) return [`${part.label} could not load: ${loadError}.`];
    const contributor=loaded.get(id);
    if(!contributor) return [];
    const config=contributorConfig(contributor.matrix,partPin(part),size,ownerChoices(part));
    const unstored=unstoredSizeKey(contributor.matrix,config);
    if(unstored) return [unstoredSizeText(part.label,String(config[unstored.id]),unstored.values.map(value=>value.code))];
    return contributor.problem&&contributor.problemAt===problemKey(config)?[`${part.label} is not drawn: ${contributor.problem}.`]:[];
  });
}

export function contributorGuideHash(part:BuildPart):string{
  const contributor=loaded.get(String(part.project));
  if(!contributor||!contributor.hasGuide) return '';
  const size=ownerSize();
  const tail=dimensionCode(contributor.matrix,size,contributor.config,contributorDimensions(contributor.matrix));
  return formatBuilderHash({project:String(part.project),code:[configCode(contributor.matrix,contributor.config),tail].filter(Boolean).join('-'),view:'builder'});
}

const problemKey=(config:BuildConfig)=>JSON.stringify(config)+JSON.stringify(CONFIGURATION_STATE.treeCfg||{});

export function selectedContributorOccurrences(contributor:Contributor):string[]{
  const hidden=hiddenContextKeys(contributor), mount=contributor.matrix.mount, stack=mount?stackKeys(contributor,mount):null;
  return [...selectedOccurrenceIds(contributor.matrix,contributor.config)].filter(id=>{
    const key=occurrenceRegistryKey(id);
    return !hidden.has(key)&&!contributor.hides(key)&&(!stack||stack.has(key));
  });
}

export function resetContributorsForTest():void{
  loaded.clear();
  loading.clear();
  failed.clear();
  livePages=null;
  hooks=null;
}
