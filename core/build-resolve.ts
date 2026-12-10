import { showErrorBanner } from './status-chrome.js';
import { CONFIGURATION_STATE, setConfiguration } from './state-configuration.js';
import { MATRIX_STATE, setMatrix } from './state-matrix.js';
import { SEQUENCE_STATE, setSequence } from './state-sequence.js';
import { MODEL_STATE, setModel } from './state-model.js';
import { takeSelectorIncludes, takeSelectorSize } from './project-selector.js';
import { applySizeKeys, dimensionValues, matrixDimensions } from './dimensions.js';
import { PROJECT_STATE, projectLease } from './state-project.js';
import { fetchData, readJsonSnapshot, copyJsonSourceHash } from './data-transport.js';
import { routeConfigCode } from './builder-route.js';
import { resolveBuildConfig, unstoredSizeKey } from './build-lanes.js';
import { applyCfgCode, cfgCodeHonoured, defCfg, normalizeCfg } from './config-resolve.js';
import { BUILDER_DEPLOY } from './constants.js';
import { loadForm } from './form.js';
import { isPhaseSurfaceEnabled } from './phase-surfaces.js';
import { ensureSizingDocument } from './configure-sizing.js';
import { loadSizeDocuments } from './size-documents.js';
import { reconcileMatrixWithManifest } from './matrix-seed.js';
import { matrixExclusion, selectedMatrixRows, selectedOccurrenceIds } from './matrix-selection.js';
import { smartObjectBuildExclusions } from './smart-object-membership.js';
import { sceneAssetExclusions } from './scene-asset-runtime.js';
import { occurrenceRegistryKey } from './util.js';
import { MATRIX_DOCUMENT_LABEL, validateMatrixDocument } from './matrix-document.js';
import { documentRefusal } from './doc-check.js';
import { sequenceCarries, setCartMatrixSource } from './carts.js';
import { hydrateTimelineRuntime } from './stage-timeline.js';
import type { BuildConfig } from './build-lanes.js';
import type { MatrixConfig,MatrixRow } from './matrix-selection.js';

export interface VariantIndexRow { vi:number;vkey:string;cfg?:Record<string,string> }
interface RuntimeVariant { vi:number;vkey?:string }
export type { MatrixDocument } from './matrix-document.js';
import type { MatrixDocument } from './matrix-document.js';
export interface BuildSpec {
  config:BuildConfig;variants:Set<number>;vars:Set<number>;vkeys:string[];rows:string[];keep?:Set<string>;
  exclude?:Set<string>;census?:{selected:number;excluded:number;decidedSections:number;losingBoundRows:number};
  test?:(key:string)=>boolean;drop?:RegExp[];
}

export { rowSelected, selectedMatrixRows, selectedOccurrenceIds } from './matrix-selection.js';

async function matrixManifest(){
  if(MODEL_STATE.MANIFEST&&typeof MODEL_STATE.MANIFEST==='object') return MODEL_STATE.MANIFEST;
  const path=(PROJECT_STATE.DS&&PROJECT_STATE.DS.manifest)||PROJECT_STATE._manPath;
  if(!path) throw new Error('The imported assembly structure is unavailable.');
  const project=projectLease();
  const response=await fetchData(path);
  if(!response.ok) throw new Error('Manifest HTTP '+response.status);
  const manifest=await readJsonSnapshot(response) as typeof MODEL_STATE.MANIFEST;
  if(!project.current()) throw new Error('Manifest load superseded: the project changed');
  setModel('MANIFEST', manifest);
  return MODEL_STATE.MANIFEST;
}

let matrixInFlight:Promise<MatrixDocument>|null=null;

export function loadMatrix():Promise<MatrixDocument>{
  if(matrixInFlight) return matrixInFlight;
  const request=loadMatrixDocument();
  matrixInFlight=request;
  const release=()=>{ if(matrixInFlight===request) matrixInFlight=null; };
  request.then(release,release);
  return request;
}

async function loadMatrixDocument():Promise<MatrixDocument>{
  const path=PROJECT_STATE.DS&&PROJECT_STATE.DS.matrix;
  if(!path) throw new Error('This project has no local decision-tree path.');
  const project=projectLease();
  let document:MatrixDocument;
  const response=await fetchData(path);
  if(response.ok){
    const fetched:unknown=await readJsonSnapshot(response);
    const problems=validateMatrixDocument(fetched);
    if(problems.length) throw documentRefusal(MATRIX_DOCUMENT_LABEL,path,problems);
    document=fetched as MatrixDocument;
  }
  else if(response.status===404) throw new Error('Decision tree is missing. Ask the guide\'s author to restore its imported structure.');
  else throw new Error('Decision tree HTTP '+response.status);
  if(!project.current()) throw new Error('Decision tree load superseded: the project changed');

  const reconciliation=reconcileMatrixWithManifest(document,await matrixManifest());
  if(reconciliation.changed){
    throw new Error('Decision tree is out of date with the imported assembly. Ask the guide\'s author to reconcile it.');
  }
  copyJsonSourceHash(document,reconciliation.document);
  document=reconciliation.document;
  setMatrix('MAT', document);
  refreshCarriedSequence();
  setConfiguration('treeCfg', defCfg());
  normalizeCfg();
  const picked=takeSelectorIncludes(PROJECT_STATE.projKey||'');
  if(picked){ setConfiguration('treeCfg', {...CONFIGURATION_STATE.treeCfg, ...picked}); normalizeCfg(); }
  const carried=takeSelectorSize(PROJECT_STATE.projKey||'');
  if(carried&&matrixDimensions(MATRIX_STATE.MAT).length){
    setConfiguration('cfgSize', dimensionValues(MATRIX_STATE.MAT, carried));
    if(applySizeKeys(MATRIX_STATE.MAT, CONFIGURATION_STATE.treeCfg, CONFIGURATION_STATE.cfgSize)) normalizeCfg();
  }
  try{
    const code=routeConfigCode();
    if(code&&!applyCfgCode(code)&&BUILDER_DEPLOY) showErrorBanner('This link\'s build code is not one this Builder knows, so the default build is shown.', {prefix:'', dismiss:'OK', tone:'info'});
    else if(code&&BUILDER_DEPLOY&&!cfgCodeHonoured(code)) showErrorBanner('This link names a combination this project does not offer, so the nearest build is shown.', {prefix:'', dismiss:'OK', tone:'info'});
  }catch(_){}
  if(!BUILDER_DEPLOY || isPhaseSurfaceEnabled('builder.guide', PROJECT_STATE.projKey||'')) await loadForm().catch(()=>null);
  await ensureSizingDocument();
  await loadSizeDocuments();
  return document;
}

setCartMatrixSource(()=>MATRIX_STATE.MAT);

export function refreshCarriedSequence(){
  const sequence=SEQUENCE_STATE.SEQ;
  if(!sequence||!sequenceCarries(sequence)) return false;
  hydrateTimelineRuntime(sequence);
  setSequence('seqRev', (SEQUENCE_STATE.seqRev||0)+1);
  return true;
}

function rowKeys(row:MatrixRow){
  const keys=new Set<string>();
  [row&&row.source,row&&row.vkey,row&&row.name,row&&row.id].forEach(value=>{
    if(value==null) return;
    const raw=String(value);
    const stripped=raw.replace(/:\d+$/,'');
    keys.add(raw); keys.add(stripped); keys.add(raw.toLowerCase()); keys.add(stripped.toLowerCase());
  });
  return keys;
}

function variantsForRows(rows:MatrixRow[]){
  const wanted=new Set<string>();
  rows.forEach(row=>rowKeys(row).forEach(key=>wanted.add(key)));
  const variants=new Set<number>();
  (MODEL_STATE.variants||[]).forEach((variant:RuntimeVariant|null)=>{
    if(!variant) return;
    const raw=String(variant.vkey||'');
    const stripped=raw.replace(/:\d+$/,'');
    if(wanted.has(raw)||wanted.has(stripped)||wanted.has(raw.toLowerCase())||wanted.has(stripped.toLowerCase())) variants.add(variant.vi);
  });
  return variants;
}

function keepKeysFor(resolved:BuildConfig,rows:MatrixRow[]){
  const keep=new Set<string>();
  selectedOccurrenceIds(resolved).forEach(occurrence=>keep.add(occurrenceRegistryKey(occurrence)));
  const legacyVariants=variantsForRows(rows.filter(row=>!Array.isArray(row.occurrences)||!row.occurrences.length));
  if(legacyVariants.size&&MODEL_STATE.registry){
    MODEL_STATE.registry.forEach((entry,key)=>{
      if(entry.narrationOnly) return;
      const members=entry&&entry.members;
      if(members&&[...members].some(variant=>legacyVariants.has(variant))) keep.add(key);
    });
  }
  return keep;
}

export function refreshBuildKeep(spec:BuildSpec|null|undefined):boolean{
  if(!spec||!MATRIX_STATE.MAT) return false;
  const keep=keepKeysFor(spec.config,selectedMatrixRows(spec.config));
  if(!keep.size) return false;
  const before=spec.keep;
  if(before&&before.size===keep.size&&[...keep].every(key=>before.has(key))) return false;
  spec.keep=keep;
  if(spec.census) spec.census.selected=keep.size;
  return true;
}

export function buildSpecFromMatrix(config:MatrixConfig):BuildSpec|null{
  if(!MATRIX_STATE.MAT) return null;
  const resolved=resolveBuildConfig(MATRIX_STATE.MAT,config);
  const rows=selectedMatrixRows(resolved);
  const variants=variantsForRows(rows);
  const keep=keepKeysFor(resolved,rows);
  if(!variants.size&&!keep.size&&!unstoredSizeKey(MATRIX_STATE.MAT,resolved)) return null;
  const spec:BuildSpec={
    config:resolved,
    variants,
    vars:new Set(variants),
    vkeys:rows.map(row=>row.source||row.vkey||row.sourcePath||row.name||row.id).filter((value):value is string=>typeof value==='string'&&!!value),
    rows:rows.map(row=>row.id||row.name).filter((value):value is string=>typeof value==='string'&&!!value)
  };
  if(keep.size) spec.keep=keep;
  const exclusion=matrixExclusion(resolved);
  const exclude=new Set<string>();
  exclusion.excludedOccurrenceIds.forEach(id=>{ const key=occurrenceRegistryKey(id); if(!keep.has(key)) exclude.add(key); });
  smartObjectBuildExclusions(resolved).forEach(key=>exclude.add(key));
  if(resolved['with_gantry']==='N') for(const key of MODEL_STATE.registry?.keys?.()||[]) if(!key.startsWith('frame|')) exclude.add(key);
  sceneAssetExclusions(resolved).forEach(key=>exclude.add(key));
  if(exclude.size) spec.exclude=exclude;
  spec.census={selected:keep.size,excluded:exclude.size,decidedSections:exclusion.decidedSections.size,losingBoundRows:exclusion.losingBoundRows};
  return spec;
}
