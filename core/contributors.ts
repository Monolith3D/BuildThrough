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
import { anchorSlot, setSlots, slots } from './dataset-slots.js';
import { axisIncludeField, configCode, matrixAxes, matrixTabs, resolveBuildConfig, unstoredSizeKey } from './build-lanes.js';
import { applySizeKeys, dimensionCode, effectiveDimension, effectiveDimensionValues, unstoredSizeText } from './dimensions.js';
import { formatBuilderHash } from './builder-route.js';
import { matrixExclusion, selectedOccurrenceIds } from './matrix-selection-domain.js';
import { mountAnchor, validateMatrixDocument } from './matrix-document.js';
import { reconcileMatrixWithManifest } from './matrix-seed.js';
import { frameInputFromConfig } from './frame-config.js';
import { buildFrameModel } from './frame-model.js';
import { framePlacements, placementsBox } from './frame-placement.js';
import { FRAME_GENERATOR, FRAME_LAYER, placementGroup } from './frame-build.js';
import { sizedDatumBounds, type DatumBounds } from './configure-sizing.js';
import { occurrenceRegistryKey } from './util.js';
import { cellMeshes } from './meshlib.js';
import { fetchSequenceDoc } from './sequence-storage.js';
import { configureGroupHides } from './configure-hidden.js';
import type { ConfigureHideSequence } from './configure-hidden.js';
import type { BuildPart, PartPin } from './project-selector.js';
import type { BuildConfig, BuildMatrix } from './build-lanes.js';
import type { MatrixDocument, MatrixMount, SeatPlace } from './matrix-document.js';
import { loadOptionalCompositionRules, recomputeBuildComposition, resolveOwnerComposition, setCompositionMemberProvider } from './build-resolve.js';
import type { BuildSpec } from './build-resolve.js';
import { extractMatrixCompositionRules, projectCompositionRules, validateCompositionRulesDocument } from './composition.js';
import type { CompositionMemberInput, CompositionPlacement, CompositionRulesDocument, CompositionSequenceLike, ResolvedPhysicalBuild, ResolvedSeat } from './composition.js';
import type { BomSource } from './bom.js';
import { readPartNames, type PartNamesDocument } from './part-names.js';
import type { DatasetSlot } from './dataset-slots.js';
import { readSizeDocumentsFor } from './size-documents.js';
import type { SizeDocuments } from './size-documents.js';
import { sizeContributorScene } from './parametric-scene.js';
import type { SizedScene } from './size-recipe.js';

const FIT_TOLERANCE_MM=0.01;

export interface Contributor {
  slot:DatasetSlot;matrix:MatrixDocument;bom:BomSource|null;config:BuildConfig;
  partNames?:PartNamesDocument|null;
  hides:(key:string)=>boolean;
  context:{fields:string[];keys:Set<string>}[];
  problem:string;problemAt:string;
  hasGuide:boolean;
  sizes?:SizeDocuments|null;
  mounted?:{signature:string;scene?:SizedScene|null;groups:THREE.Group[]};
  rules?:CompositionRulesDocument|null;
  sequence?:CompositionSequenceLike|null;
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
export function setContributorHooks<Loader>(next:ContributorHooks<Loader>|null):void{
  hooks=next as ContributorHooks<never>|null;
  if(next) setCompositionMemberProvider(contributorMemberInputs);
}
const arrivals=new Set<()=>void>();
export function onContributorArrived(listener:()=>void):()=>void{ arrivals.add(listener); return ()=>arrivals.delete(listener); }

let activeOwnerDs:DatasetRow|null=null;
let livePages:string[]|null=null;
export function setLiveConfigPages(ids:string[]):void{
  const changed=JSON.stringify(ids)!==JSON.stringify(livePages);
  livePages=ids;
  if(changed) syncContributors();
}

function ensureCurrentOwner():void{
  const current=PROJECT_STATE.DS||null;
  const activeSlots=Array.isArray(PROJECT_STATE.SLOTS)?PROJECT_STATE.SLOTS:null;
  const slotsReset=loaded.size>0&&(!activeSlots||[...loaded.values()].some(c=>!activeSlots.includes(c.slot)));
  if(current===activeOwnerDs&&!slotsReset) return;
  loaded.forEach(contributor=>detachSlot(contributor.slot));
  loaded.clear();
  loading.clear();
  failed.clear();
  livePages=null;
  activeOwnerDs=current;
  if(activeSlots&&activeSlots.length>1) setSlots([anchorSlot()]);
}

function ownerSize():Record<string,number>{
  return effectiveDimensionValues(MATRIX_STATE.MAT,CONFIGURATION_STATE.cfgSize,CONFIGURATION_STATE.treeCfg);
}

function contributorParts():{part:BuildPart;included:boolean}[]{
  ensureCurrentOwner();
  const config=CONFIGURATION_STATE.treeCfg||{};
  return (selectorBuildParts(String(PROJECT_STATE.projKey||''),config)||[]).filter(part=>part.project)
    .map(part=>({part,included:part.fields.every(field=>config[field]!=='N')}));
}

export function includedContributors():{part:BuildPart;contributor:Contributor}[]{
  ensureCurrentOwner();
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
    const [matrixResponse,bom,partNames]=await Promise.all([
      fetchData(ds.matrix),
      ds.derivedPaths.bom?fetchData(ds.derivedPaths.bom).then(response=>response.ok?response.json() as Promise<BomSource>:null):Promise.resolve(null),
      readPartNames(String(ds.base||''),ds.partNames!==false)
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
    const embedded=extractMatrixCompositionRules(matrixDoc,id);
    if(embedded.problems.length) throw new Error('its composition rules are refused: '+embedded.problems.slice(0,3).join(', '));
    const matrix=reconcileMatrixWithManifest(matrixDoc as MatrixDocument,slot.MANIFEST).document;
    slot.MAT=matrix;
    const context=Object.entries(part.context||{}).map(([fields,containers])=>{
      const patterns=containers.map(globRe), keys=new Set<string>();
      slot?.registry.forEach((entry,key)=>{ if(String(entry.path||'').split('+').some(segment=>patterns.some(re=>re.test(segment.replace(/:\d+$/,''))))) keys.add(key); });
      return {fields:fields.split(','),keys};
    });
    const sizes=await readSizeDocumentsFor(matrix,String(ds.base||''));
    if(!lease.current()){ detachSlot(slot); return; }
    let rules=part.rules??embedded.rules;
    if(!rules&&ds.base){
      rules=await loadOptionalCompositionRules(ds.base,id);
      if(!lease.current()){ detachSlot(slot); return; }
    }
    rules??=projectCompositionRules(id);
    if(rules){
      const ruleProblems=validateCompositionRulesDocument(rules);
      if(ruleProblems.length) throw new Error('its composition rules are refused: '+ruleProblems.slice(0,3).join(', '));
      if(rules.project!==id) throw new Error(`its composition rules are refused: project ${JSON.stringify(rules.project)} does not match ${JSON.stringify(id)}`);
    }
    failed.delete(id);
    loaded.set(id,{slot,matrix,bom,partNames,config:{},hides,context,problem:'',problemAt:'',hasGuide,sizes,rules,sequence:seq||null});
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

const partPin=(part:BuildPart)=>followPin(part.pin||{},CONFIGURATION_STATE.treeCfg||{},ownerChoices(part),MATRIX_STATE.MAT);

function ownerChoices(part:BuildPart):BuildConfig{
  const config=CONFIGURATION_STATE.treeCfg||{};
  const tab=matrixTabs(MATRIX_STATE.MAT).find(item=>item.include&&part.fields.includes(item.include));
  return Object.fromEntries(tab?matrixAxes(MATRIX_STATE.MAT).filter(axis=>axis.tab===tab.id&&!part.fields.includes(axis.id)&&config[axis.id]!=null).map(axis=>[axis.id,String(config[axis.id])]):[]);
}

export function followPin(pin:Readonly<PartPin>,build:Readonly<BuildConfig>,choices:Readonly<BuildConfig>,matrix?:BuildMatrix|null):Record<string,string|string[]>{
  return Object.fromEntries(Object.entries(pin).flatMap(([field,value]):[string,string|string[]][]=>{
    if(typeof value==='string'||Array.isArray(value)) return [[field,value]];
    const include=value.whenExcluded!==undefined?axisIncludeField(matrix,value.from):undefined;
    const listed=include&&String(build[include]??'')==='N'?value.whenExcluded:value.map[String(build[value.from])];
    const allowed=Array.isArray(listed)?listed:[], chosen=choices[field];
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

const contributorRules=(part:BuildPart,contributor:Contributor)=>part.rules??contributor.rules??projectCompositionRules(String(part.project));
const occurrenceOf=(key:string)=>key.replace(/^occ\|/,'');

function contributorMemberInputs():CompositionMemberInput[]{
  ensureCurrentOwner();
  const size=ownerSize();
  return includedContributors().map(({part,contributor})=>{
    const config=contributorConfig(contributor.matrix,partPin(part),size,ownerChoices(part));
    const references=[...hiddenContextKeys(contributor)].map(occurrenceOf);
    contributor.slot.registry.forEach((_,key)=>{ if(contributor.hides(key)) references.push(occurrenceOf(key)); });
    return {
      project:String(part.project),
      role:'contributor' as const,
      section:part.label,
      config,
      size,
      matrix:contributor.matrix,
      manifest:contributor.slot.MANIFEST,
      sequence:contributor.sequence||null,
      referenceOccurrences:references,
      rules:contributorRules(part,contributor),
      ...(contributor.problem&&contributor.problemAt===problemKey(config)?{seat:{valid:false,reason:contributor.problem}}:{})
    };
  });
}

setCompositionMemberProvider(contributorMemberInputs);

function drawnKeys(contributor:Contributor,spec:BuildSpec,resolved?:ResolvedPhysicalBuild|null):Set<string>{
  const keys=new Set<string>(), hidden=hiddenContextKeys(contributor), projection=resolved?.byProject.get(contributor.slot.id);
  contributor.slot.registry.forEach((_,key)=>{
    const drawn=projection?projection.active.has(occurrenceOf(key)):!spec.exclude?.has(key);
    if(drawn&&!hidden.has(key)&&!contributor.hides(key)) keys.add(key);
  });
  return keys;
}

const blockedIn=(resolved:ResolvedPhysicalBuild|null,id:string)=>!!resolved&&resolved.conflicts.some(conflict=>conflict.projects.includes(id));
const resolveBuildComposition=()=>MODEL_STATE.BUILD?recomputeBuildComposition(MODEL_STATE.BUILD):resolveOwnerComposition(CONFIGURATION_STATE.treeCfg||{});

export function syncContributors():void{
  const parts=contributorParts();
  const shown=new Set<string>();
  const ownerCell=MODEL_STATE.cells?.[0]?.group;
  const tabs=matrixTabs(MATRIX_STATE.MAT);
  const activeTab=SURFACES_STATE.configOn?(CONFIGURATION_STATE.cfgPreviewTab?.[String(PROJECT_STATE.projKey||PROJECT_STATE.dsKey||'project')]||''):'';
  const size=ownerSize();
  const active:{id:string;contributor:Contributor;spec:BuildSpec;onPage:boolean;seat:boolean;mount:MatrixMount|undefined;datum:boolean}[]=[];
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
    const datum=!mount&&!!contributorRules(part,contributor)?.seats?.length;
    let seat=true;
    if(mount||datum) contributor.problem='';
    else seat=fallbackSeat(contributor,id,spec,ownerCell,size);
    contributor.problemAt=problemKey(contributor.config);
    active.push({id,contributor,spec,onPage,seat,mount,datum});
    shown.add(id);
  }
  const ownerExcludedBefore=new Set(MODEL_STATE.BUILD?.exclude||[]);
  const applyDeltas=(res:ResolvedPhysicalBuild|null)=>{
    if(MODEL_STATE.registry){
      const ownerModified=res?.byProject.get(res.owner)?.modified;
      MODEL_STATE.registry.forEach((entry,key)=>{
        const delta=ownerModified?.get(occurrenceOf(key))?.delta;
        entry.meshes.forEach(mesh=>applyOwnerMeshDelta(mesh,delta));
      });
    }
    for(const {id,contributor} of active){
      const modified=!blockedIn(res,id)?res?.byProject.get(id)?.modified:undefined;
      contributor.slot.registry.forEach((entry,key)=>{
        const delta=modified?.get(occurrenceOf(key))?.delta;
        entry.meshes.forEach(mesh=>restoreMeshSeat(mesh,delta));
      });
    }
  };
  let resolved=resolveBuildComposition(), again=false;
  applyDeltas(resolved);
  for(const item of active){
    if(item.mount){
      const blocked=blockedIn(resolved,item.id);
      if(blocked) item.seat=false;
      else item.seat=seatMounted(item.contributor,item.id,item.mount,drawnKeys(item.contributor,item.spec,resolved),ownerCell,size,resolved?.byProject.get(item.id)?.modified);
      item.contributor.problemAt=problemKey(item.contributor.config);
      if(!item.seat&&!blocked) again=true;
      continue;
    }
    if(!item.datum) continue;
    const blocked=blockedIn(resolved,item.id), seat=resolved?.byProject.get(item.id)?.seat;
    if(blocked){ item.seat=false; resetCellTransform(item.contributor.slot,ownerCell); }
    else item.seat=seat&&resolved?seatByResolvedDatum(item.contributor,seat,resolved,ownerCell):fallbackSeat(item.contributor,item.id,item.spec,ownerCell,size);
    item.contributor.problemAt=problemKey(item.contributor.config);
    if(!item.seat&&!blocked) again=true;
  }
  if(again){
    resolved=resolveBuildComposition();
    applyDeltas(resolved);
    for(const item of active){
      if(item.mount&&item.seat&&!blockedIn(resolved,item.id))
        item.seat=seatMounted(item.contributor,item.id,item.mount,drawnKeys(item.contributor,item.spec,resolved),ownerCell,size,resolved?.byProject.get(item.id)?.modified);
      else if(item.datum&&item.seat&&!blockedIn(resolved,item.id)){
        const seat=resolved?.byProject.get(item.id)?.seat;
        if(seat&&resolved) item.seat=seatByResolvedDatum(item.contributor,seat,resolved,ownerCell);
      }
    }
  }
  if(MODEL_STATE.registry){
    const excluded=MODEL_STATE.BUILD?.exclude, keep=MODEL_STATE.BUILD?.keep;
    ownerExcludedBefore.forEach(key=>{ if(!excluded?.has(key)&&(!keep||keep.has(key))) MODEL_STATE.registry.get(key)?.meshes.forEach(mesh=>{ mesh.visible=true; }); });
    excluded?.forEach(key=>MODEL_STATE.registry.get(key)?.meshes.forEach(mesh=>{ mesh.visible=false; }));
  }
  for(const {id,contributor,spec,onPage,seat,mount} of active){
    const blocked=blockedIn(resolved,id), keys=drawnKeys(contributor,spec,resolved), modified=resolved?.byProject.get(id)?.modified;
    const placed=seat&&!blocked;
    if(!mount&&!placed) resetCellTransform(contributor.slot,ownerCell);
    contributor.slot.registry.forEach((entry,key)=>{
      const delta=placed?modified?.get(occurrenceOf(key))?.delta:undefined;
      entry.meshes.forEach(mesh=>{
        restoreMeshSeat(mesh,delta);
        mesh.visible=!mount&&onPage&&placed&&keys.has(key);
      });
    });
    contributor.mounted?.groups.forEach(group=>{ group.visible=!!mount&&onPage&&placed; });
  }
  loaded.forEach((contributor,id)=>{
    if(shown.has(id)) return;
    resetCellTransform(contributor.slot,ownerCell);
    contributor.slot.registry.forEach(entry=>entry.meshes.forEach(mesh=>{ restoreMeshSeat(mesh); mesh.visible=false; }));
    contributor.mounted?.groups.forEach(group=>{ group.visible=false; });
  });
}

function fallbackSeat(contributor:Contributor,id:string,spec:BuildSpec,ownerCell:THREE.Object3D|undefined,size:Record<string,number>):boolean{
  return contributor.sizes?seatParametric(contributor,id,ownerCell,size):seatContributor(contributor,spec,ownerCell);
}

function applyOwnerMeshDelta(mesh:THREE.Mesh,delta?:readonly [number,number,number]):void{
  const userData=mesh.userData||(mesh.userData={});
  const prev=userData.compositionDelta;
  if(prev){
    if(Math.abs(mesh.position.x-prev.pos[0])<1e-6&&Math.abs(mesh.position.y-prev.pos[1])<1e-6&&Math.abs(mesh.position.z-prev.pos[2])<1e-6){
      mesh.position.x-=prev.delta[0];
      mesh.position.y-=prev.delta[1];
      mesh.position.z-=prev.delta[2];
    }
    delete userData.compositionDelta;
  }
  if(delta&&(delta[0]||delta[1]||delta[2])){
    mesh.position.x+=delta[0];
    mesh.position.y+=delta[1];
    mesh.position.z+=delta[2];
    userData.compositionDelta={delta:[delta[0],delta[1],delta[2]],pos:[mesh.position.x,mesh.position.y,mesh.position.z]};
  }
}

function restoreMeshSeat(mesh:THREE.Mesh,delta?:readonly [number,number,number]):void{
  const base=mesh.userData?.seat;
  if(!base) return;
  mesh.position.copy(base);
  if(delta) mesh.position.add(new THREE.Vector3(delta[0],delta[1],delta[2]));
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

function sizeRangeProblem(matrix:MatrixDocument,config:BuildConfig,at:Record<string,number>):string{
  const outside=(matrix.dimensions||[]).map(dim=>effectiveDimension(dim,config))
    .filter(dim=>typeof at[dim.id]==='number'&&((at[dim.id] as number)<dim.min||(at[dim.id] as number)>dim.max));
  if(!outside.length) return '';
  const [first]=outside, same=outside.every(dim=>dim.min===first?.min&&dim.max===first.max);
  return same&&first?`it is offered at ${first.min} to ${first.max} mm on ${outside.map(dim=>dim.label||dim.id).join(', ')}`
    :`it is offered at ${outside.map(dim=>`${dim.label||dim.id} ${dim.min} to ${dim.max} mm`).join(', ')}`;
}

function seatMounted(contributor:Contributor,id:string,mount:MatrixMount,keys:Set<string>,ownerCell:THREE.Object3D|undefined,size:Record<string,number>,modified?:ReadonlyMap<string,CompositionPlacement>):boolean{
  const seated=0, cell=contributor.slot.cells[seated]?.group;
  if(!cell||!ownerCell){ contributor.problem='no base to mount on'; return false; }
  cell.position.copy(ownerCell.position);
  cell.quaternion.copy(ownerCell.quaternion);
  cell.scale.copy(ownerCell.scale);
  let scene:SizedScene|null=null;
  if(contributor.sizes){
    const range=sizeRangeProblem(contributor.matrix,contributor.config,size);
    if(range){ contributor.problem=range; return false; }
    scene=sizeContributorScene(id,contributor.slot.registry,contributor.sizes.recipe,contributor.config,size);
    if(!scene){
      contributor.mounted?.groups.forEach(group=>group.removeFromParent());
      delete contributor.mounted;
      contributor.problem='its size recipe cannot place it for this printer';
      return false;
    }
  }
  const placements=seatPlacements(MATRIX_STATE.MAT,mount,CONFIGURATION_STATE.treeCfg||{},size,contributor.config);
  const stack=[...stackKeys(contributor,mount)].filter(key=>keys.has(key));
  const deltas=stack.map(key=>modified?.get(occurrenceOf(key))?.delta??null);
  const signature=JSON.stringify([placements.map(matrix=>matrix.elements),stack,deltas,scene?[scene.family,scene.size]:null]);
  if(contributor.mounted?.signature!==signature||contributor.mounted?.scene!==scene){
    contributor.mounted?.groups.forEach(group=>group.removeFromParent());
    contributor.mounted={signature,scene,groups:placements.map(matrix=>{
      const group=new THREE.Group();
      group.matrixAutoUpdate=false;
      group.matrix.copy(matrix);
      for(const key of stack){
        const entry=contributor.slot.registry.get(key), delta=modified?.get(occurrenceOf(key))?.delta;
        for(const mesh of entry?cellMeshes(entry,seated):[]){ restoreMeshSeat(mesh,delta); const copy=mesh.clone(); copy.visible=true; group.add(copy); }
      }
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

const box=new THREE.Box3(), partBox=new THREE.Box3(), carrierBox=new THREE.Box3(), ownBox=new THREE.Box3();
const rootInverse=new THREE.Matrix4(), meshInRoot=new THREE.Matrix4();

function resetCellTransform(slot:DatasetSlot,ownerCell:THREE.Object3D|undefined):void{
  const cell=slot.cells[0]?.group;
  if(!cell) return;
  if(ownerCell){
    cell.position.copy(ownerCell.position);
    cell.quaternion.copy(ownerCell.quaternion);
    cell.scale.copy(ownerCell.scale);
  }else{
    cell.position.set(0,0,0);
    cell.quaternion.identity();
    cell.scale.set(1,1,1);
  }
}

function meshesBoxIn(root:THREE.Object3D,meshes:readonly THREE.Mesh[],out:THREE.Box3):THREE.Box3{
  out.makeEmpty();
  if(!meshes.length) return out;
  root.updateMatrixWorld(true);
  rootInverse.copy(root.matrixWorld).invert();
  for(const mesh of meshes){
    if(!mesh.geometry.boundingBox) mesh.geometry.computeBoundingBox();
    if(!mesh.geometry.boundingBox||mesh.geometry.boundingBox.isEmpty()) continue;
    if(mesh.parent===root){
      mesh.updateMatrix();
      out.union(partBox.copy(mesh.geometry.boundingBox).applyMatrix4(mesh.matrix));
    }else{
      mesh.updateMatrixWorld(true);
      out.union(partBox.copy(mesh.geometry.boundingBox).applyMatrix4(meshInRoot.multiplyMatrices(rootInverse,mesh.matrixWorld)));
    }
  }
  return out;
}

function carrierDatumBox(seat:ResolvedSeat,resolved:ResolvedPhysicalBuild,ownerCell:THREE.Object3D,out:THREE.Box3):boolean{
  const owner=seat.targetProject===resolved.owner;
  const entry=(owner?MODEL_STATE.registry:loaded.get(seat.targetProject)?.slot.registry)?.get(occurrenceRegistryKey(seat.targetOccurrenceId));
  if(!entry) return false;
  const liveBox=():DatumBounds|null=>{
    meshesBoxIn(ownerCell,entry.meshes||[],out);
    return out.isEmpty()?null:{min:[out.min.x,out.min.y,out.min.z],max:[out.max.x,out.max.y,out.max.z]};
  };
  const bounds=owner?sizedDatumBounds(String(entry.occId||seat.targetOccurrenceId),String(entry.path||entry.sourcePath||''),liveBox):liveBox();
  if(!bounds) return false;
  out.min.fromArray(bounds.min);
  out.max.fromArray(bounds.max);
  return true;
}

function seatByResolvedDatum(contributor:Contributor,seat:ResolvedSeat,resolved:ResolvedPhysicalBuild,ownerCell:THREE.Object3D|undefined):boolean{
  const cell=contributor.slot.cells[0]?.group;
  if(!cell||!ownerCell){ contributor.problem='no host cell to stand on'; return false; }
  const refuse=(problem:string)=>{ contributor.problem=problem; resetCellTransform(contributor.slot,ownerCell); return false; };
  if(!carrierDatumBox(seat,resolved,ownerCell,carrierBox)) return refuse(`the build has no matching seat for ${seat.targetOccurrenceId}`);
  if(seat.referenceBounds){
    ownBox.min.fromArray(seat.referenceBounds.min);
    ownBox.max.fromArray(seat.referenceBounds.max);
  }else if(seat.sourceOccurrenceId) meshesBoxIn(cell,contributor.slot.registry.get(occurrenceRegistryKey(seat.sourceOccurrenceId))?.meshes||[],ownBox);
  else ownBox.makeEmpty();
  if(ownBox.isEmpty()) return refuse(`its seat datum ${seat.ruleId} matched no geometry`);
  const want=carrierBox.getSize(new THREE.Vector3()), size=ownBox.getSize(new THREE.Vector3());
  if(Math.max(Math.abs(size.x-want.x),Math.abs(size.y-want.y),Math.abs(size.z-want.z))>(seat.toleranceMm??FIT_TOLERANCE_MM))
    return refuse(`its seat datum is ${size.toArray().map(v=>v.toFixed(1)).join(' × ')} mm, the build's ${want.toArray().map(v=>v.toFixed(1)).join(' × ')} mm`);
  const shift=carrierBox.getCenter(new THREE.Vector3()).sub(ownBox.getCenter(new THREE.Vector3())).applyQuaternion(ownerCell.quaternion).multiply(ownerCell.scale);
  cell.position.copy(ownerCell.position).add(shift);
  cell.quaternion.copy(ownerCell.quaternion);
  cell.scale.copy(ownerCell.scale);
  contributor.problem='';
  return true;
}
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
  const range=sizeRangeProblem(contributor.matrix,contributor.config,at);
  if(range){ contributor.problem=range; return false; }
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
  const problems=contributorParts().flatMap(({part,included})=>{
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
  const resolved=MODEL_STATE.BUILD?.resolvedBuild;
  for(const text of [...(resolved?.conflicts||[]).map(conflict=>conflict.message),...(resolved?.unsupported||[]).map(notice=>`Unsupported combination (${notice.project}): ${notice.reason}`)])
    if(!problems.includes(text)) problems.push(text);
  return problems;
}

export function contributorGuideHash(part:BuildPart):string{
  const contributor=loaded.get(String(part.project));
  if(!contributor||!contributor.hasGuide) return '';
  const size=ownerSize();
  const tail=dimensionCode(contributor.matrix,size,contributor.config,contributorDimensions(contributor.matrix));
  return formatBuilderHash({project:String(part.project),code:[configCode(contributor.matrix,contributor.config),tail].filter(Boolean).join('-'),view:'builder'});
}

const problemKey=(config:BuildConfig)=>JSON.stringify([config,CONFIGURATION_STATE.treeCfg||{},ownerSize()]);

export function selectedContributorOccurrences(contributor:Contributor):string[]{
  const resolved=MODEL_STATE.BUILD?.resolvedBuild?.byProject.get(contributor.slot.id);
  const hidden=hiddenContextKeys(contributor), mount=contributor.matrix.mount, stack=mount?stackKeys(contributor,mount):null;
  return [...(resolved?resolved.purchasable:selectedOccurrenceIds(contributor.matrix,contributor.config))].filter(id=>{
    const key=occurrenceRegistryKey(id);
    return !hidden.has(key)&&!contributor.hides(key)&&(!stack||stack.has(key));
  });
}

export function resetContributorsForTest():void{
  loaded.forEach(contributor=>detachSlot(contributor.slot));
  loaded.clear();
  loading.clear();
  failed.clear();
  activeOwnerDs=null;
  livePages=null;
  hooks=null;
}
