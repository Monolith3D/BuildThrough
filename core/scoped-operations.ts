import { stepMatchesConfig } from './build-lanes.js';
import type { BuildConfig } from './build-lanes.js';

interface ScopedWhen { configs?:BuildConfig[];options?:Record<string,string|string[]> }
export interface ScopedOperation {
  id?:string;target?:unknown;targets?:unknown[];when?:ScopedWhen;faceHighlights?:unknown[];
}
interface ScopedStep { scopedOperations?:ScopedOperation[];faceHighlights?:unknown[];when?:ScopedWhen }
interface ScopedBuild { config?:BuildConfig }

function cleanConfig(config:unknown):BuildConfig|null{
  if(!config||typeof config!=='object'||Array.isArray(config)) return null;
  const out:BuildConfig={};
  Object.entries(config).forEach(([axis,code])=>{
    const a=String(axis||'').trim(), c=String(code||'').trim();
    if(a&&c) out[a]=c;
  });
  return Object.keys(out).length?out:null;
}

export function scopedOperations(step:ScopedStep|null|undefined):ScopedOperation[]{
  const operations=step?.scopedOperations;
  return (Array.isArray(operations)?operations:[])
    .filter(operation=>operation&&typeof operation==='object');
}

export function operationTargets(operation:ScopedOperation|null|undefined){
  const raw:unknown[]=Array.isArray(operation?.targets)
    ? operation.targets : operation?.target ? [operation.target] : [];
  return [...new Set(raw.map(value=>String(value||'').trim()).filter(Boolean))];
}

function operationConfigs(operation:ScopedOperation|null|undefined):BuildConfig[]{
  const configs=operation&&operation.when&&operation.when.configs;
  return (Array.isArray(configs)?configs:[]).map(cleanConfig).filter((config):config is BuildConfig=>config!==null);
}

export function operationMatchesConfig(operation:ScopedOperation,config:BuildConfig|null|undefined){
  if(!config||typeof config!=='object') return true;
  const exact=operationConfigs(operation);
  if(exact.length){
    return exact.some(candidate=>Object.entries(candidate).every(([axis,code])=>config[axis]===code));
  }
  return stepMatchesConfig(operation,config);
}

export function activeScopedOperations(step:ScopedStep|null|undefined,build:ScopedBuild|BuildConfig|null=null,operationId=''){
  const operations=scopedOperations(step);
  if(operationId) return operations.filter(operation=>operation.id===operationId);
  const config=build&&'config' in build&&build.config ? build.config : build as BuildConfig|null;
  if(!config||typeof config!=='object') return operations;
  return operations.filter(operation=>operationMatchesConfig(operation,config));
}

export function resolvedOperationFaceHighlights(step:ScopedStep|null|undefined,build:ScopedBuild|BuildConfig|null=null,operationId=''){
  const highlights=step?.faceHighlights;
  const base:unknown[]=Array.isArray(highlights)?highlights:[];
  const nested=activeScopedOperations(step,build,operationId)
    .flatMap(operation=>Array.isArray(operation.faceHighlights)?operation.faceHighlights:[]);
  return [...base,...nested];
}

export function stepHasResolvedFaceHighlights(step:ScopedStep|null|undefined,build:ScopedBuild|BuildConfig|null=null,operationId=''){
  return resolvedOperationFaceHighlights(step,build,operationId).length>0;
}
