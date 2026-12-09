import { cellsSelected } from './matrix-selection-domain.js';
import { ST } from './state.js';
import { CURSOR_STATE } from './state-cursor.js';
import { MATRIX_STATE } from './state-matrix.js';
import { SEQUENCE_STATE } from './state-sequence.js';
import { MODEL_STATE } from './state-model.js';
import { PROJECT_STATE } from './state-project.js';
import { at } from './checked.js';
import { authoredParts, descendantParts, effPose, movingParts, namesOnlyState, partsFromMotionTargets } from './instance.js';
import { sequenceUsesStageTimelines } from './stage-timeline.js';
import { stepAdmissionInput } from './step-admission.js';
import type { StepAdmissionInput } from './step-admission.js';
import { buildOverrides, filterBuildScopedTargets, inVar } from './util.js';
import { faceHighlightTargetKeys } from './face-highlights.js';
import { activeScopedOperations, operationMatchesConfig, operationTargets } from './scoped-operations.js';
import { matrixBuildConfigs } from './build-lanes.js';
import type { BuildConfig } from './build-lanes.js';
import { buildSpecFromMatrix } from './build-resolve.js';
import { BUILDER_DEPLOY } from './constants.js';
import type { TimelineStep, TimelineSequence } from './stage-timeline.js';
import type * as THREE from 'three';

interface ActiveBuild {
  test?:(key:string)=>boolean;keep?:Set<string>;exclude?:Set<string>;drop?:RegExp[];vars?:Set<number>;variants?:Set<number>;config?:BuildConfig;
}
export interface LogicalBuildPath {
  config:ReturnType<typeof matrixBuildConfigs>[number];
  spec:NonNullable<ReturnType<typeof buildSpecFromMatrix>>;
}
interface InvolvedCache { sequence:TimelineSequence|null;registry:typeof MODEL_STATE.registry;build:ActiveBuild|null;seqRev:number;value:string[] }
const involvedCache=new WeakMap<TimelineStep,Map<string,InvolvedCache>>();

export function activeBuild(){ return MODEL_STATE.VIEW_BUILD||MODEL_STATE.BUILD||null; }

export function playbackVariant():number|null{
  if(CURSOR_STATE.previewVariant!=null) return CURSOR_STATE.previewVariant;
  const build=MODEL_STATE.VIEW_BUILD||MODEL_STATE.BUILD;
  if(!build) return null;
  const selected=build.variants&&[...build.variants].find(Number.isInteger);
  if(selected!=null) return selected;
  const fallback=MODEL_STATE.variants&&MODEL_STATE.variants.find(variant=>variant&&Number.isInteger(variant.vi));
  return fallback?.vi??null;
}

export function logicalBuildPaths(vi:number):LogicalBuildPath[]|null{
  if(activeBuild()||!MATRIX_STATE.MAT) return null;
  if(BUILDER_DEPLOY) return null;
  if(PROJECT_STATE.DS?.generated==='frame') return null;
  let cache=ST._logicalBuildPaths;
  if(!cache||Array.isArray(cache)||cache.matrix!==MATRIX_STATE.MAT||cache.registry!==MODEL_STATE.registry){
    const candidates=matrixBuildConfigs(MATRIX_STATE.MAT).map(config=>({config,spec:buildSpecFromMatrix(config)}));
    const paths:LogicalBuildPath[]=candidates.filter((path):path is LogicalBuildPath=>!!path.spec?.keep);
    cache={matrix:MATRIX_STATE.MAT,registry:MODEL_STATE.registry,paths};
    ST._logicalBuildPaths=cache;
  }
  const paths=cache.paths.filter(path=>{
    const variants=path.spec&&path.spec.variants;
    return !variants||!variants.size||variants.has(vi);
  });
  return paths.length?paths:null;
}

function sceneViewSelected(key:string,build:ActiveBuild|BuildConfig):boolean{
  const cells=MODEL_STATE.registry.get(key)?.buildCells;
  return !cells||cellsSelected(cells,(build as ActiveBuild).config??build as BuildConfig);
}

export function inBuildFor(key:string,build:ActiveBuild|BuildConfig|null|undefined):boolean{
  if(!build) return true;
  if(!sceneViewSelected(key,build))return false;
  const narrationSources=MODEL_STATE.registry.get(key)?.narrationSourceKeys;
  if(narrationSources?.length) return narrationSources.some(source=>source!==key&&inBuildFor(source,build));
  const active=build as ActiveBuild;
  if(active.exclude) return !active.exclude.has(key);
  if(active.test) return !!active.test(key);
  if(active.keep) return !!MODEL_STATE.registry.get(key)?.narrationOnly||active.keep.has(key);
  if(active.drop) return !active.drop.some(re=>re.test(key));
  if(active.vars){
    const e=MODEL_STATE.registry.get(key), cv=e&&e.cfgVars;
    if(!cv) return true;
    for(const vi of cv){ if(active.vars.has(vi)) return true; }
    return false;
  }
  if(active.variants){
    const e=MODEL_STATE.registry.get(key), mv=e&&e.members;
    if(!mv) return true;
    for(const vi of mv){ if(active.variants.has(vi)) return true; }
    return false;
  }
  const e=MODEL_STATE.registry.get(key), c=e&&e.cfg;
  if(!c) return true;
  const config=build as BuildConfig;
  for(const d in config){ if(c[d]!=null && c[d]!==config[d]) return false; }
  return true;
}

export function inBuild(key:string){ return inBuildFor(key,activeBuild()); }

export function meshInBuild(key:string, mesh:THREE.Object3D|null|undefined){
  const build=activeBuild();
  if(!build) return true;
  if(!sceneViewSelected(key,build))return false;
  const narrationSource=mesh&&mesh.userData ? String(mesh.userData.narrationSourceKey||'') : '';
  if(narrationSource){
    const cellVi=(mesh&&mesh.userData?mesh.userData.cellVi:null) as number|null|undefined;
    const configuredVi=playbackVariant();
    if(configuredVi!=null){
      if(cellVi!=null&&cellVi!==configuredVi) return false;
      if(cellVi==null){
        const sourceEntry=MODEL_STATE.registry.get(narrationSource), members=sourceEntry?.members;
        if(members&&!members.has(configuredVi)) return false;
        if(!members&&sourceEntry?.vi!=null&&sourceEntry.vi!==configuredVi) return false;
      }
    }
    return variantInBuild(narrationSource,cellVi);
  }
  const cv=(mesh&&mesh.userData ? mesh.userData.cellVi : null) as number|null|undefined;
  if(cv!=null) return variantInBuild(key, cv);
  return inBuild(key);
}

export function variantInBuild(key:string, vi:number|null|undefined):boolean{
  const build=activeBuild();
  if(!build) return true;
  if(!sceneViewSelected(key,build))return false;
  const narrationSources=MODEL_STATE.registry.get(key)?.narrationSourceKeys;
  if(narrationSources?.length) return narrationSources.some(source=>source!==key&&variantInBuild(source,vi));
  if(build.exclude) return inBuild(key);
  if(build.test||build.keep||build.drop){
    if(!inBuild(key)) return false;
    if(build.keep&&build.variants&&build.variants.size&&vi!=null) return build.variants.has(vi);
    return true;
  }
  if(build.variants && vi!=null) return build.variants.has(vi);
  return inBuild(key);
}

export function applyBuildVisibility(){
  if(!MODEL_STATE.registry) return;
  MODEL_STATE.registry.forEach((e,k:string)=>{
    if(!e||!e.meshes) return;
    e.meshes.forEach(m=>{ m.visible=!e.narrationOnly&&meshInBuild(k,m); });
  });
}

export function stepAppliesToBuild(_step:TimelineStep){
  return guideCoversBuild(SEQUENCE_STATE.SEQ,activeBuild());
}

function guideCoversBuild(sequence:Pick<TimelineSequence,'covers'>|null|undefined,build:ActiveBuild|null){
  const covers=sequence?.covers;
  if(!Array.isArray(covers)||!covers.length) return true;
  return operationMatchesConfig({when:{configs:covers}},build?.config);
}

export function nextAffecting(vi:number, dir:number){
  const sequence=SEQUENCE_STATE.SEQ;
  if(!sequence) return null;
  for(let i=CURSOR_STATE.cur+dir; i>=0 && i<sequence.steps.length; i+=dir){
    if(stepAffectsVariant(at(sequence.steps,i), vi)) return i;
  }
  return null;
}

export function affectingSteps(vi:number){
  const a:number[]=[];
  const sequence=SEQUENCE_STATE.SEQ;
  if(!sequence) return a;
  for(let i=0;i<sequence.steps.length;i++){
    if(stepAffectsVariant(at(sequence.steps,i), vi)) a.push(i);
  }
  return a;
}

export function stepMotionInvolved(step:TimelineStep, vi:number|null):string[]{
  if(!stepAppliesToBuild(step)) return [];
  if(sequenceUsesStageTimelines(SEQUENCE_STATE.SEQ)){
    return movingParts(step).filter(key=>{
      const entry=MODEL_STATE.registry.get(key);
      return entry&&inVar(entry,vi)&&variantInBuild(key,vi)&&inBuild(key);
    });
  }
  const start=step&&step.start||{visible:[],pose:{}};
  const finish=step&&step.finish||{visible:[],pose:{}};
  const v0=new Set(start.visible||[]), v1=new Set(finish.visible||[]), out:string[]=[], poses0=buildOverrides(start.pose), poses1=buildOverrides(finish.pose);
  MODEL_STATE.registry.forEach((e,k)=>{
    if(!inVar(e,vi)||!variantInBuild(k,vi)) return;
    const a=v0.has(k), b=v1.has(k);
    if(!a&&!b) return;
    if(a!==b || JSON.stringify(effPose(start,k,vi,poses0))!==JSON.stringify(effPose(finish,k,vi,poses1))) out.push(k);
  });
  if(step.autoIns && step.order && step.order.length){
    const seen=new Set(out);
    step.order.forEach(k=>{
      if(!seen.has(k) && MODEL_STATE.registry.has(k) && inVar(MODEL_STATE.registry.get(k),vi) && variantInBuild(k,vi) && v1.has(k)){
        out.push(k);
        seen.add(k);
      }
    });
  }
  return out.filter(inBuild);
}

function additionalStepInvolvement(step:Pick<TimelineStep,'faceHighlights'|'scopedOperations'>,vi:number|null,out:string[],firstVisible:()=>string[]):string[]{
  const build=activeBuild();
  const seen=new Set(out);
  faceHighlightTargetKeys(step,vi,MODEL_STATE.registry,build).forEach(k=>{
    if(!seen.has(k)&&variantInBuild(k,vi)&&inBuild(k)){ out.push(k); seen.add(k); }
  });
  activeScopedOperations(step,build).forEach(operation=>{
    operationTargets(operation).forEach(k=>{
      const members=MODEL_STATE.registry.has(k)?[k]:descendantParts(at(String(k||'').split('#'),0));
      members.forEach(member=>{
        const entry=MODEL_STATE.registry.get(member);
        if(entry&&!seen.has(member)&&inVar(entry,vi)&&variantInBuild(member,vi)&&inBuild(member)){ out.push(member); seen.add(member); }
      });
    });
  });
  if(!out.length&&!step.scopedOperations?.length){
    const visible=firstVisible();
    if(visible.length){
      const v1=new Set(visible);
      MODEL_STATE.registry.forEach((e,k)=>{ if(inVar(e,vi)&&variantInBuild(k,vi)&&v1.has(k)) out.push(k); });
    }
  }
  return out.filter(inBuild);
}

function declaredStateBeside(input:Pick<StepAdmissionInput,'stateTargets'|'motionTargets'|'workTargets'|'introductionTargets'|'faceHighlights'|'scopedOperations'|'inspectionTargets'>):Set<string>{
  const declared=new Set(authoredParts(input.stateTargets||[]));
  if(!declared.size) return declared;
  const others=[...input.motionTargets,...input.workTargets,...input.introductionTargets].some(key=>!namesOnlyState(declared,key))
    ||input.faceHighlights.length>0||input.scopedOperations.length>0||input.inspectionTargets!==undefined;
  return others?declared:new Set();
}
const leftOut=(state:ReadonlySet<string>,key:string):boolean=>namesOnlyState(state,key);

function admissionInvolved(input:StepAdmissionInput,vi:number|null):string[]{
  const state=declaredStateBeside(input);
  if(input.inspectionTargets!==undefined) return partsFromMotionTargets(filterBuildScopedTargets(input.inspectionTargets)).filter(key=>{
    const entry=MODEL_STATE.registry.get(key);
    return entry&&!replacedBySmartObject(key)&&inVar(entry,vi)&&variantInBuild(key,vi)&&inBuild(key);
  });
  const out=partsFromMotionTargets(input.motionTargets).filter(key=>{
    const entry=MODEL_STATE.registry.get(key);
    return entry&&!leftOut(state,key)&&inVar(entry,vi)&&variantInBuild(key,vi)&&inBuild(key);
  });
  return additionalStepInvolvement(input,vi,out,()=>input.firstVisible.filter(key=>!leftOut(state,key)));
}

function legacyInvolved(step:TimelineStep,vi:number|null):string[]{
  const start=step.start||{visible:[],pose:{}}, finish=step.finish||{visible:[],pose:{}};
  const v0=new Set(start.visible||[]), v1=new Set(finish.visible||[]);
  const moved=[...new Set([...v0,...v1,...Object.keys(start.pose||{}),...Object.keys(finish.pose||{})])].filter(key=>v0.has(key)!==v1.has(key)||JSON.stringify((start.pose||{})[key]??null)!==JSON.stringify((finish.pose||{})[key]??null));
  const state=declaredStateBeside({stateTargets:step.stateTargets||[],motionTargets:moved,workTargets:[],introductionTargets:[],faceHighlights:step.faceHighlights||[],scopedOperations:step.scopedOperations||[]});
  const first=step===SEQUENCE_STATE.SEQ?.steps[0]?(step.finish?.visible||[]):[];
  return additionalStepInvolvement(step,vi,stepMotionInvolved(step,vi).filter(key=>!leftOut(state,key)),()=>first.filter(key=>!leftOut(state,key)));
}

export function stepInvolved(step:TimelineStep, vi:number|null):string[]{
  if(!stepAppliesToBuild(step)) return [];
  const build=activeBuild();
  const cacheKey=String(vi==null?'all':vi), cachedByVariant=involvedCache.get(step), cached=cachedByVariant&&cachedByVariant.get(cacheKey);
  const seqRev=SEQUENCE_STATE.seqRev||0;
  if(cached
    && cached.sequence===SEQUENCE_STATE.SEQ
    && cached.registry===MODEL_STATE.registry
    && cached.build===build
    && cached.seqRev===seqRev) return cached.value;
  const value=sequenceUsesStageTimelines(SEQUENCE_STATE.SEQ)
    ?admissionInvolved(stepAdmissionInput(SEQUENCE_STATE.SEQ,step),vi)
    :legacyInvolved(step,vi);
  const bucket=cachedByVariant||new Map<string,InvolvedCache>();
  bucket.set(cacheKey,{sequence:SEQUENCE_STATE.SEQ,registry:MODEL_STATE.registry,build,seqRev,value});
  if(!cachedByVariant) involvedCache.set(step,bucket);
  return value;
}

export function consumerPreviewVariant():number{
  if(MODEL_STATE.BUILD&&MODEL_STATE.BUILD.variants&&MODEL_STATE.BUILD.variants.size) return at([...MODEL_STATE.BUILD.variants],0);
  return MODEL_STATE.variants&&MODEL_STATE.variants[0] ? MODEL_STATE.variants[0].vi : 0;
}

function replacedBySmartObject(key:string){ return !!MODEL_STATE.registry.get(key)?.replacedBySmartObject; }

export function stepAffectsVariant(step:TimelineStep, vi:number){
  if(!stepAppliesToBuild(step)) return false;
  if(stepInvolved(step,vi).length>0) return true;
  return sequenceUsesStageTimelines(SEQUENCE_STATE.SEQ)&&admissionFallbackMatches(stepAdmissionInput(SEQUENCE_STATE.SEQ,step),vi);
}

function admissionFallbackMatches(input:StepAdmissionInput,vi:number){
  const state=declaredStateBeside(input);
  if(input.inspectionTargets!==undefined) return false;
  if(input.scopedOperations.length) return false;
  const workTargets=input.workTargets;
  const work=workTargets.filter(key=>!leftOut(state,key));
  const candidates=work.length?work:input.introductionTargets.filter(key=>!leftOut(state,key)&&!replacedBySmartObject(at(String(key).split('#'),0)));
  for(const target of filterBuildScopedTargets(candidates)){
    const root=at(String(target||'').split('#'),0), members=MODEL_STATE.registry.has(root)?[root]:descendantParts(root);
    if(members.some(key=>{ const entry=MODEL_STATE.registry.get(key); return entry&&!leftOut(state,key)&&inVar(entry,vi)&&variantInBuild(key,vi)&&inBuild(key); })) return true;
  }
  return false;
}

export function stepAdmissionAffectsVariant(input:StepAdmissionInput,vi:number){
  return admissionInvolved(input,vi).length>0||admissionFallbackMatches(input,vi);
}

export function stepAffectsBuildVariants(step:TimelineStep, variants:Iterable<number>){
  for(const vi of variants){ if(stepAffectsVariant(step,vi)) return true; }
  return false;
}
