import * as THREE from 'three';
import { CONFIGURATION_STATE } from './state-configuration.js';
import { MATRIX_STATE } from './state-matrix.js';
import { MODEL_STATE } from './state-model.js';
import { PROJECT_STATE, projectLease } from './state-project.js';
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
import { sizedDatumBounds, type DatumBounds } from './configure-sizing.js';
import { OVERLAY_LAYER, generatorReferenceBox } from './project-plugins.js';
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
import type { CompositionMemberInput, CompositionPlacement, CompositionRulesDocument, CompositionSequenceLike, ResolvedPhysicalBuild, ResolvedSeat, SeatAnchor, SeatAxis } from './composition.js';
import type { BomSource } from './bom.js';
import { readPartNames, type PartNamesDocument } from './part-names.js';
import type { DatasetSlot } from './dataset-slots.js';
import { readSizeDocumentsFor } from './size-documents.js';
import type { SizeDocuments } from './size-documents.js';
import { sizeContributorScene } from './parametric-scene.js';
import { joinOrCollectMaterials, leaveMaterialBuckets } from './materials.js';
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
  mounted?:{signature:string;scene:SizedScene|null;groups:THREE.Group[]};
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

function ensureCurrentOwner():void{
  const current=PROJECT_STATE.DS||null;
  const activeSlots=Array.isArray(PROJECT_STATE.SLOTS)?PROJECT_STATE.SLOTS:null;
  const slotsReset=loaded.size>0&&(!activeSlots||[...loaded.values()].some(c=>!activeSlots.includes(c.slot)));
  if(current===activeOwnerDs&&!slotsReset) return;
  loaded.forEach(contributor=>detachSlot(contributor.slot));
  loaded.clear();
  loading.clear();
  failed.clear();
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
  slot.registry.forEach(entry=>entry.meshes.forEach(mesh=>{ mesh.visible=false; mesh.layers.set(OVERLAY_LAYER); }));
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
    joinSlotMaterials(slot);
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

function joinSlotMaterials(slot:DatasetSlot):void{
  if(!Array.isArray(MODEL_STATE.matBuckets)||!MODEL_STATE.matBuckets.length) return;
  const roots=slot.cells.map(cell=>cell.group);
  roots.forEach(leaveMaterialBuckets);
  joinOrCollectMaterials(roots);
}

const contributorDimensions=(matrix:MatrixDocument)=>Array.isArray(matrix.dimensions)?matrix.dimensions:[];

const partPin=(part:BuildPart)=>followPin(part.pin||{},CONFIGURATION_STATE.treeCfg||{},ownerChoices(part),MATRIX_STATE.MAT);

function ownerChoices(part:BuildPart):BuildConfig{
  const config=CONFIGURATION_STATE.treeCfg||{};
  const tab=matrixTabs(MATRIX_STATE.MAT).find(item=>item.include&&part.fields.includes(item.include));
  return Object.fromEntries(tab?matrixAxes(MATRIX_STATE.MAT).filter(axis=>axis.tab===tab.id&&!part.fields.includes(axis.id)&&config[axis.id]!=null).map(axis=>[axis.id,String(config[axis.id])]):[]);
}

export function followPin(pin:Readonly<PartPin>,build:Readonly<BuildConfig>,choices:Readonly<BuildConfig>,matrix?:Pick<BuildMatrix,'axes'|'tabs'>|null):Record<string,string|string[]>{
  return Object.fromEntries(Object.entries(pin).flatMap(([field,value]):[string,string|string[]][]=>{
    if(typeof value==='string'||Array.isArray(value)) return [[field,value]];
    const include=value.whenExcluded?axisIncludeField(matrix,value.from):undefined;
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

const referenceBox=()=>generatorReferenceBox({dataset:PROJECT_STATE.DS,matrix:MATRIX_STATE.MAT,config:CONFIGURATION_STATE.treeCfg||{},cfgSize:CONFIGURATION_STATE.cfgSize});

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

type Vec3Tuple=readonly [number,number,number];
const AXIS_INDEX:Readonly<Record<SeatAxis,0|1|2>>={x:0,y:1,z:2};
function combineDeltas(a?:Vec3Tuple,b?:Vec3Tuple):Vec3Tuple|undefined{
  if(!a) return b;
  if(!b) return a;
  return [a[0]+b[0],a[1]+b[1],a[2]+b[2]];
}

export function syncContributors():void{
  const parts=contributorParts();
  const shown=new Set<string>();
  const ownerCell=MODEL_STATE.cells?.[0]?.group;
  const size=ownerSize();
  const active:{id:string;contributor:Contributor;spec:BuildSpec;seat:boolean;mount:MatrixMount|undefined;datum:boolean;seatShifts?:Map<string,Vec3Tuple>|undefined}[]=[];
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
    const datum=!mount&&!!contributorRules(part,contributor)?.seats?.length;
    let seat=true;
    if(mount||datum) contributor.problem='';
    else seat=fallbackSeat(contributor,id,spec,ownerCell,size);
    contributor.problemAt=problemKey(contributor.config);
    active.push({id,contributor,spec,seat,mount,datum});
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
  const seatOrder=(res:ResolvedPhysicalBuild|null)=>{
    if(!res||active.length<2) return active;
    const byId=new Map(active.map(item=>[item.id,item]));
    const visited=new Set<string>(), out:typeof active=[];
    const visit=(item:(typeof active)[number])=>{
      if(visited.has(item.id)) return;
      visited.add(item.id);
      const target=res.byProject.get(item.id)?.seat?.targetProject;
      if(target&&target!==item.id){
        const dep=byId.get(target);
        if(dep) visit(dep);
      }
      out.push(item);
    };
    active.forEach(visit);
    return out;
  };
  let resolved:ResolvedPhysicalBuild|null=null;
  for(let pass=0;pass<=active.length;pass++){
    resolved=resolveBuildComposition();
    applyDeltas(resolved);
    let failedNew=false;
    for(const item of seatOrder(resolved)){
      if(!item.mount&&!item.datum) continue;
      const blocked=blockedIn(resolved,item.id);
      if(blocked||!item.seat){
        item.seat=false;
        item.seatShifts=undefined;
        if(!item.mount) resetCellTransform(item.contributor.slot,ownerCell);
        continue;
      }
      const keys=drawnKeys(item.contributor,item.spec,resolved);
      const modified=resolved?.byProject.get(item.id)?.modified;
      if(item.mount){
        item.seat=seatMounted(item.contributor,item.id,item.mount,keys,ownerCell,size,modified);
      }else{
        const seat=resolved?.byProject.get(item.id)?.seat;
        if(seat&&resolved){
          const seated=seatByResolvedDatum(item.contributor,seat,resolved,ownerCell,keys,modified);
          item.seat=seated.ok;
          item.seatShifts=seated.shifts;
        }else{
          item.seatShifts=undefined;
          item.seat=fallbackSeat(item.contributor,item.id,item.spec,ownerCell,size);
        }
      }
      item.contributor.problemAt=problemKey(item.contributor.config);
      if(!item.seat) failedNew=true;
    }
    if(!failedNew) break;
  }
  if(MODEL_STATE.registry){
    const excluded=MODEL_STATE.BUILD?.exclude, keep=MODEL_STATE.BUILD?.keep;
    ownerExcludedBefore.forEach(key=>{ if(!excluded?.has(key)&&(!keep||keep.has(key))) MODEL_STATE.registry.get(key)?.meshes.forEach(mesh=>{ mesh.visible=true; }); });
    excluded?.forEach(key=>MODEL_STATE.registry.get(key)?.meshes.forEach(mesh=>{ mesh.visible=false; }));
  }
  for(const {id,contributor,spec,seat,mount,seatShifts} of active){
    const blocked=blockedIn(resolved,id), keys=drawnKeys(contributor,spec,resolved), modified=resolved?.byProject.get(id)?.modified;
    const placed=seat&&!blocked;
    if(!mount&&!placed) resetCellTransform(contributor.slot,ownerCell);
    contributor.slot.registry.forEach((entry,key)=>{
      const delta=placed?combineDeltas(modified?.get(occurrenceOf(key))?.delta,seatShifts?.get(key)):undefined;
      entry.meshes.forEach(mesh=>{
        restoreMeshSeat(mesh,delta);
        mesh.visible=!mount&&placed&&keys.has(key);
      });
    });
    contributor.mounted?.groups.forEach(group=>{ group.visible=!!mount&&placed; });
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

function sizeRangeProblem(contributor:Contributor,at:Record<string,number>):string{
  const outside=(contributor.matrix.dimensions||[]).map(dim=>effectiveDimension(dim,contributor.config))
    .filter(dim=>typeof at[dim.id]==='number'&&((at[dim.id] as number)<dim.min||(at[dim.id] as number)>dim.max));
  const [first]=outside;
  if(!first) return '';
  return outside.every(dim=>dim.min===first.min&&dim.max===first.max)?`it is offered at ${first.min} to ${first.max} mm on ${outside.map(dim=>dim.label||dim.id).join(', ')}`
    :`it is offered at ${outside.map(dim=>`${dim.label||dim.id} ${dim.min} to ${dim.max} mm`).join(', ')}`;
}

const UNSIZED='its size recipe cannot place it for this printer';

function dropMounted(contributor:Contributor):void{
  contributor.mounted?.groups.forEach(group=>group.removeFromParent());
  delete contributor.mounted;
}

function seatMounted(contributor:Contributor,id:string,mount:MatrixMount,keys:Set<string>,ownerCell:THREE.Object3D|undefined,size:Record<string,number>,modified?:ReadonlyMap<string,CompositionPlacement>):boolean{
  const seated=0, cell=contributor.slot.cells[seated]?.group;
  if(!cell||!ownerCell){ contributor.problem='no base to mount on'; return false; }
  cell.position.copy(ownerCell.position);
  cell.quaternion.copy(ownerCell.quaternion);
  cell.scale.copy(ownerCell.scale);
  let scene:SizedScene|null=null;
  if(contributor.sizes){
    contributor.problem=sizeRangeProblem(contributor,size);
    if(contributor.problem) return false;
    scene=sizeContributorScene(id,contributor.slot.registry,contributor.sizes.recipe,contributor.config,size);
    if(!scene){
      dropMounted(contributor);
      contributor.problem=UNSIZED;
      return false;
    }
  }
  const placements=seatPlacements(MATRIX_STATE.MAT,mount,CONFIGURATION_STATE.treeCfg||{},size,contributor.config);
  const stack=[...stackKeys(contributor,mount)].filter(key=>keys.has(key));
  const deltas=stack.map(key=>modified?.get(occurrenceOf(key))?.delta??null);
  const signature=JSON.stringify([placements.map(matrix=>matrix.elements),stack,deltas,scene?[scene.family,scene.size]:null]);
  if(contributor.mounted?.signature!==signature||contributor.mounted.scene!==scene){
    dropMounted(contributor);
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

const box=new THREE.Box3(), partBox=new THREE.Box3(), carrierBox=new THREE.Box3(), ownBox=new THREE.Box3(), occBox=new THREE.Box3();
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

function seatByResolvedDatum(
  contributor:Contributor,
  seat:ResolvedSeat,
  resolved:ResolvedPhysicalBuild,
  ownerCell:THREE.Object3D|undefined,
  keys:ReadonlySet<string>,
  modified?:ReadonlyMap<string,CompositionPlacement>
):{ok:boolean;shifts?:Map<string,Vec3Tuple>|undefined}{
  const cell=contributor.slot.cells[0]?.group;
  if(!cell||!ownerCell){ contributor.problem='no host cell to stand on'; return {ok:false}; }
  const refuse=(problem:string)=>{ contributor.problem=problem; resetCellTransform(contributor.slot,ownerCell); return {ok:false}; };
  if(!carrierDatumBox(seat,resolved,ownerCell,carrierBox)) return refuse(`the build has no matching seat for ${seat.targetOccurrenceId}`);
  if(seat.referenceBounds){
    ownBox.min.fromArray(seat.referenceBounds.min);
    ownBox.max.fromArray(seat.referenceBounds.max);
  }else if(seat.sourceOccurrenceId) meshesBoxIn(cell,contributor.slot.registry.get(occurrenceRegistryKey(seat.sourceOccurrenceId))?.meshes||[],ownBox);
  else ownBox.makeEmpty();
  if(ownBox.isEmpty()) return refuse(`its seat datum ${seat.ruleId} matched no geometry`);
  const tol=seat.toleranceMm??FIT_TOLERANCE_MM;
  const want=carrierBox.getSize(new THREE.Vector3()), size=ownBox.getSize(new THREE.Vector3());
  const span=seat.span;
  const skipAxis=span?AXIS_INDEX[span.axis]:-1;
  if(([0,1,2] as const).some(i=>i!==skipAxis&&Math.abs(size.getComponent(i)-want.getComponent(i))>tol))
    return refuse(`its seat datum is ${size.toArray().map(v=>v.toFixed(1)).join(' × ')} mm, the build's ${want.toArray().map(v=>v.toFixed(1)).join(' × ')} mm`);
  const shifts=new Map<string,Vec3Tuple>();
  if(span){
    const axisIdx=AXIS_INDEX[span.axis];
    const ownSpan=size.getComponent(axisIdx), wantSpan=want.getComponent(axisIdx);
    if(ownSpan<=0||wantSpan<=0)
      return refuse(`its seat datum is ${size.toArray().map(v=>v.toFixed(1)).join(' × ')} mm, the build's ${want.toArray().map(v=>v.toFixed(1)).join(' × ')} mm`);
    if(span.minLengthMm!==undefined&&wantSpan+tol<span.minLengthMm)
      return refuse(`its seat datum length is ${wantSpan.toFixed(1)} mm, minimum ${span.minLengthMm.toFixed(1)} mm`);
    if(span.maxLengthMm!==undefined&&wantSpan-tol>span.maxLengthMm)
      return refuse(`its seat datum length is ${wantSpan.toFixed(1)} mm, maximum ${span.maxLengthMm.toFixed(1)} mm`);
    const halfDelta=(wantSpan-ownSpan)/2;
    const ownMid=(ownBox.min.getComponent(axisIdx)+ownBox.max.getComponent(axisIdx))/2;
    const spanChanged=Math.abs(wantSpan-ownSpan)>tol;
    const groups=span.groups?.map(group=>({
      anchor:group.anchor,
      occs:new Set((group.occurrences||[]).map(occurrenceOf)),
      patterns:(group.match||[]).map(globRe)
    }));
    for(const key of keys){
      const entry=contributor.slot.registry.get(key);
      if(!entry||!entry.meshes.length) continue;
      const occId=occurrenceOf(key);
      let anchor:SeatAnchor;
      if(groups){
        const names=[String(entry.occId||occId),occId,...String(entry.path||'').split('+').filter(Boolean)];
        const matched=new Set<SeatAnchor>();
        for(const group of groups){
          if(group.occs.has(occId)||(entry.occId&&group.occs.has(occurrenceOf(entry.occId)))||names.some(name=>group.patterns.some(re=>re.test(name))))
            matched.add(group.anchor);
        }
        if(matched.size>1) return refuse(`part ${occId} matches conflicting seat anchors in ${seat.ruleId}`);
        if(!matched.size) return refuse(`part ${occId} is not assigned to a seat group in ${seat.ruleId}`);
        anchor=[...matched][0] as SeatAnchor;
      }else{
        const cellOnly=cellMeshes(entry,0);
        meshesBoxIn(cell,cellOnly.length?cellOnly:entry.meshes,occBox);
        if(occBox.isEmpty()) continue;
        const lo=occBox.min.getComponent(axisIdx), hi=occBox.max.getComponent(axisIdx);
        if(hi<=ownMid+tol&&lo<ownMid-tol) anchor='min';
        else if(lo>=ownMid-tol&&hi>ownMid+tol) anchor='max';
        else if(!spanChanged) anchor='center';
        else return refuse(`part ${occId} crosses the seat midpoint on ${span.axis} in ${seat.ruleId}`);
      }
      const move=anchor==='min'?-halfDelta:anchor==='max'?halfDelta:0;
      if(move){
        const vec:[number,number,number]=[0,0,0];
        vec[axisIdx]=move;
        shifts.set(key,vec);
      }
    }
  }
  const shift=carrierBox.getCenter(new THREE.Vector3()).sub(ownBox.getCenter(new THREE.Vector3())).applyQuaternion(ownerCell.quaternion).multiply(ownerCell.scale);
  cell.position.copy(ownerCell.position).add(shift);
  cell.quaternion.copy(ownerCell.quaternion);
  cell.scale.copy(ownerCell.scale);
  shifts.forEach((seatShift,key)=>{
    const delta=combineDeltas(modified?.get(occurrenceOf(key))?.delta,seatShift);
    contributor.slot.registry.get(key)?.meshes.forEach(mesh=>restoreMeshSeat(mesh,delta));
  });
  cell.updateMatrixWorld(true);
  contributor.problem='';
  return shifts.size?{ok:true,shifts}:{ok:true};
}
function seatContributor(contributor:Contributor,spec:BuildSpec,ownerCell:THREE.Object3D|undefined):boolean{
  const cell=contributor.slot.cells[0]?.group;
  const model=referenceBox();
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
  const model=referenceBox();
  const sizes=contributor.sizes;
  if(!cell||!ownerCell||!model||!sizes){ contributor.problem='no frame model to stand on'; return false; }
  contributor.problem=sizeRangeProblem(contributor,at);
  if(contributor.problem) return false;
  const scene=sizeContributorScene(id,contributor.slot.registry,sizes.recipe,contributor.config,at);
  if(!scene){ contributor.problem=UNSIZED; return false; }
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
  const seenSeatReasons=new Set<string>();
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
    if(contributor.problem&&contributor.problemAt===problemKey(config)){
      seenSeatReasons.add(contributor.problem);
      return [`${part.label} is not drawn: ${contributor.problem}.`];
    }
    return [];
  });
  const resolved=MODEL_STATE.BUILD?.resolvedBuild;
  for(const conflict of resolved?.conflicts||[]){
    if(conflict.code==='placement-conflict'&&seenSeatReasons.has(conflict.message)) continue;
    if(!problems.includes(conflict.message)) problems.push(conflict.message);
  }
  for(const notice of resolved?.unsupported||[]){
    const text=`Unsupported combination (${notice.project}): ${notice.reason}`;
    if(!problems.includes(text)) problems.push(text);
  }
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
  const bomExcluded=new Set((contributor.sequence?.groups||[]).flatMap(group=>group?.bomExclude?(group.members||[]).map(occurrenceOf):[]));
  return [...(resolved?resolved.purchasable:selectedOccurrenceIds(contributor.matrix,contributor.config))].filter(id=>{
    const key=occurrenceRegistryKey(id);
    return !hidden.has(key)&&!bomExcluded.has(id)&&(!stack||stack.has(key));
  });
}

export function resetContributorsForTest():void{
  loaded.forEach(contributor=>detachSlot(contributor.slot));
  loaded.clear();
  loading.clear();
  failed.clear();
  activeOwnerDs=null;
  hooks=null;
}
