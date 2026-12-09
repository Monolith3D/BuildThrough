import type { MatrixConfig } from '../matrix-selection.js';
import { buildSpecFromMatrix } from '../build-resolve.js';
import { MATRIX_STATE } from '../state-matrix.js';
import type { PROJECT_STATE } from '../state-project.js';
import type { SizingDocument } from '../configure-sizing.js';
import { matrixTabs } from '../build-lanes.js';
import { configureHiddenOccurrences, wholeBuildTab } from '../configure-hidden.js';
import { matrixSourceLabel } from '../matrix-seed.js';
import type { ConfigureHidden, ConfigureHideGroup, ConfigureHideSequence } from '../configure-hidden.js';
import type { PlacementPart } from '../placement.js';
import type { AssemblyInput } from './assembler.js';

export interface ManifestPart extends PlacementPart { occId:string;comp:string;path:string;name?:string;rel?:readonly string[];
  c?:readonly number[] }
export type ConfigureGroup=ConfigureHideGroup;
export type ConfigureSequence=ConfigureHideSequence;
export type { ConfigureHidden };

export interface MissingSource { what:string;count?:number;reason:string;
  file?:string;
  kit?:boolean }
export interface HiddenPart { what:string;count:number }
export interface StepManifest {
  input:AssemblyInput;
  config:Record<string,unknown>;
  missing:MissingSource[];
  hidden:HiddenPart[];
  size:{x:number;y:number}|null;
}

export interface ResolvedStepBuild { config:Record<string,unknown>;rows:readonly string[] }

export function resolvedStepBuild(config:Record<string,unknown>):ResolvedStepBuild|null{
  const spec=buildSpecFromMatrix(config as MatrixConfig);
  return spec?{config:spec.config,rows:spec.rows}:null;
}

export function settledBuild(config:Record<string,unknown>,build?:ResolvedStepBuild|null):ResolvedStepBuild{
  const settled=build&&Array.isArray(build.rows)&&build.config?build:resolvedStepBuild(config);
  if(!settled) throw new Error('This build has no decision tree to resolve.');
  return settled;
}

export function configureHidden(config:MatrixConfig,sequence:ConfigureSequence|null,occurrenceIds:Iterable<string>,matrix:typeof MATRIX_STATE.MAT=MATRIX_STATE.MAT):ConfigureHidden{
  return configureHiddenOccurrences(config,sequence,wholeBuildTab(matrixTabs(matrix)),occurrenceIds);
}

export function rowStepLink(row:{files?:readonly {url?:string}[]}):string|null{
  return (row.files||[]).map(file=>String(file?.url||'')).find(url=>/\.(?:step|stp)$/i.test(url))||null;
}

export function repositoryLabel(segment:string):string{
  return matrixSourceLabel(String(segment||'').replace(/^X_(?=[^_])/,'X '));
}

export function subassemblyFileLabel(url:string):string{
  const leaf=decodeURIComponent(url.split('/').pop()||'').replace(/\.(?:step|stp)$/i,'');
  return repositoryLabel(leaf)||leaf;
}

export function subassemblyFolderLabel(url:string):string{
  const path=/\/(?:blob|raw|tree)\/[^/]+\/(.+)$/.exec(url)?.[1]||url;
  const parts=path.split('/');
  return repositoryLabel(parts.length>1?parts[parts.length-2]||'':'')||'Subassemblies';
}

export interface StepAdapterContext {
  project:string;
  base:string;
  label:string;
  config:Record<string,unknown>;
  build:ResolvedStepBuild|null;
  hidden?:ConfigureHidden|undefined;
  parts:readonly ManifestPart[];
  sequence:ConfigureSequence|null;
  smartObjects:unknown;
  matrix?:typeof MATRIX_STATE.MAT|undefined;
  dataset?:typeof PROJECT_STATE.DS|undefined;
  cfgSize?:Readonly<Record<string,number>>|null|undefined;
  ownGantry?:boolean|undefined;
  gantrySize?:Readonly<{x:number;y:number}>|null|undefined;
  sizing?:SizingDocument|null|undefined;
  sourceUrl:(url:string)=>string|null;
  nameOf:(comp:string,occId?:string)=>string;
  fetchJson:(path:string)=>Promise<unknown>;
}
export interface StepAdapter {
  id:string;
  sourcesFromTree?:boolean;
  size():{x:number;y:number}|null;
  manifest(context:StepAdapterContext):Promise<StepManifest>;
}
