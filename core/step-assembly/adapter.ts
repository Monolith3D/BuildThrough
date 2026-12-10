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
import { multiply, treeName } from './assembler.js';
import type { AssemblyInput, Matrix16, StepSource } from './assembler.js';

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

export const RECIPE_LINK=/\/CAD\/Recipes\/.+\.json$/i;

export interface CadRecipeInstance {
  part:string;
  name:string;
  group?:string;
  m:readonly number[];
  c?:readonly number[];
}
export interface CadRecipe {
  format?:string;
  recipe:string;
  station?:string;
  variant?:string;
  channel?:string;
  status?:string;
  version?:string;
  notes?:string;
  resolvedFromVersions?:readonly string[];
  parts?:Readonly<Record<string,number>>;
  files:Readonly<Record<string,string>>;
  instances:readonly CadRecipeInstance[];
}
export interface RecipePartSwap {
  matchRecipes?:string|readonly string[];
  replacePart:string;
  withPart:string;
  file?:string;
  transform?:readonly number[];
  renameInstance?:boolean;
  status?:string;
}
export interface RecipeOverride {
  removeParts?:readonly string[];
  replaceInstances?:readonly CadRecipeInstance[];
  addInstances?:readonly CadRecipeInstance[];
  files?:Readonly<Record<string,string>>;
  status?:string;
  notes?:string;
}
export interface RecipeVersionOverlay {
  format?:string;
  version?:string;
  channel?:string;
  extends?:string|null;
  description?:string;
  partSwaps?:readonly RecipePartSwap[];
  recipeOverrides?:Readonly<Record<string,RecipeOverride>>;
}

export function rowStepLink(row:{files?:readonly {url?:string}[]}):string|null{
  return (row.files||[]).map(file=>String(file?.url||'')).find(url=>/\.(?:step|stp)$/i.test(url)||RECIPE_LINK.test(url))||null;
}

export function repositoryLabel(segment:string):string{
  return matrixSourceLabel(String(segment||'').replace(/^X_(?=[^_])/,'X '));
}

export function subassemblyFileLabel(url:string):string{
  const leaf=decodeURIComponent(url.split('/').pop()||'').replace(/\.(?:step|stp|json)$/i,'');
  return repositoryLabel(leaf)||leaf;
}

export function subassemblyFolderLabel(url:string):string{
  const path=/\/(?:blob|raw|tree)\/[^/]+\/(.+)$/.exec(url)?.[1]||url;
  const parts=path.split('/');
  const raw=parts.length>1?parts[parts.length-2]||'':'';
  const seg=RECIPE_LINK.test(url)&&/^Recipes$/i.test(raw)&&parts.length>2?parts[parts.length-3]||'':raw;
  return repositoryLabel(seg)||'Subassemblies';
}

export function recipePartLink(recipeLink:string,file:string):string{
  const encoded=file.replace(/^\/+/,'').split('/').map(encodeURIComponent).join('/');
  if(/\/CAD\/Recipes\/.+$/i.test(recipeLink)) return recipeLink.replace(/\/CAD\/Recipes\/.+$/i,'/'+encoded);
  if(/^CAD\/Recipes\/.+$/i.test(recipeLink)) return encoded;
  return recipeLink.replace(/(\/(?:blob|raw)\/[^/]+\/).*$/,'$1'+encoded);
}

function cleanMatrix16(m:readonly number[]):number[]{
  return m.map((raw,idx)=>{
    const v=Number(raw);
    if(Math.abs(v)<1e-11) return 0;
    if(idx===3||idx===7||idx===11) return Math.round(v*1e7)/1e7;
    if(idx>=12) return idx===15?1:0;
    return Math.round(v*1e10)/1e10;
  });
}

function globMatch(text:string,pattern:string):boolean{
  let re='^';
  for(let i=0;i<pattern.length;i++){
    const ch=pattern.charAt(i);
    if(ch==='*'){ re+='.*';continue; }
    if(ch==='?'){ re+='.';continue; }
    if(ch==='['){
      let j=i+1;
      if(j<pattern.length&&pattern.charAt(j)==='!') j++;
      if(j<pattern.length&&pattern.charAt(j)===']') j++;
      while(j<pattern.length&&pattern.charAt(j)!==']') j++;
      if(j<pattern.length){
        let body=pattern.slice(i+1,j).replace(/\\/g,'\\\\');
        if(body.startsWith('!')) body='^'+body.slice(1);
        else if(body.startsWith('^')) body='\\'+body;
        re+='['+body+']';
        i=j;
        continue;
      }
    }
    re+=ch.replace(/[.+^$(){}|[\]\\]/g,'\\$&');
  }
  return new RegExp(re+'$','s').test(text);
}

function cloneInstance(inst:CadRecipeInstance):{part:string;name:string;group?:string;m:number[];c?:number[]}{
  return {
    part:inst.part,
    name:inst.name,
    ...(inst.group!==undefined?{group:inst.group}:{}),
    m:[...inst.m],
    ...(inst.c!==undefined?{c:[...inst.c]}:{})
  };
}

export function applyRecipeOverlay(recipe:CadRecipe,overlays:readonly RecipeVersionOverlay[]):CadRecipe{
  const files:Record<string,string>={...recipe.files};
  let instances=recipe.instances.map(cloneInstance);
  let channel=recipe.channel, status=recipe.status, version=recipe.version, notes=recipe.notes;
  const recipeId=recipe.recipe;
  const appliedVersions:string[]=[];
  for(const ver of overlays){
    appliedVersions.push(ver.version||'');
    if(ver.channel) channel=ver.channel;
    if(ver.version) version=ver.version;
    for(const swap of ver.partSwaps||[]){
      if(swap.matchRecipes!==undefined){
        const patterns=typeof swap.matchRecipes==='string'?[swap.matchRecipes]:swap.matchRecipes;
        if(!patterns.some(pat=>globMatch(recipeId,pat))) continue;
      }
      const oldPart=swap.replacePart, newPart=swap.withPart, newFile=swap.file, deltaM=swap.transform;
      let changed=false;
      for(const inst of instances){
        if(inst.part!==oldPart) continue;
        inst.part=newPart;
        if(swap.renameInstance){
          const colon=inst.name.lastIndexOf(':');
          const suffix=colon>=0?inst.name.slice(colon):'';
          inst.name=newPart+suffix;
        }
        if(deltaM!==undefined) inst.m=cleanMatrix16(multiply(inst.m,deltaM));
        changed=true;
      }
      if(changed){
        if(newFile) files[newPart]=newFile;
        if(!instances.some(inst=>inst.part===oldPart)) delete files[oldPart];
        if(swap.status) status=swap.status;
      }
    }
    const override=ver.recipeOverrides?.[recipeId];
    if(override){
      if(override.removeParts?.length){
        const drop=new Set(override.removeParts);
        instances=instances.filter(inst=>!drop.has(inst.part));
        for(const part of drop) delete files[part];
      }
      if(override.replaceInstances!==undefined) instances=override.replaceInstances.map(cloneInstance);
      if(override.addInstances!==undefined) instances.push(...override.addInstances.map(cloneInstance));
      if(override.files) for(const [partKey,relFile] of Object.entries(override.files)) files[partKey]=relFile;
      if(override.status) status=override.status;
      if(override.notes) notes=override.notes;
    }
  }
  const counts=new Map<string,number>();
  for(const inst of instances) counts.set(inst.part,(counts.get(inst.part)||0)+1);
  const parts:Record<string,number>={};
  for(const key of [...counts.keys()].sort()) parts[key]=counts.get(key)??0;
  const nextFiles:Record<string,string>={};
  for(const key of Object.keys(files).sort()){
    const rel=files[key];
    if(counts.has(key)&&rel!==undefined) nextFiles[key]=rel;
  }
  const resolvedFromVersions=appliedVersions.length?appliedVersions.filter(Boolean):recipe.resolvedFromVersions;
  return {
    ...recipe,
    ...(channel!==undefined?{channel}:{}),
    ...(status!==undefined?{status}:{}),
    ...(version!==undefined?{version}:{}),
    ...(notes!==undefined?{notes}:{}),
    ...(resolvedFromVersions!==undefined?{resolvedFromVersions}:{}),
    parts,
    files:nextFiles,
    instances
  };
}

export function isCadRecipe(value:unknown):value is CadRecipe{
  if(!value||typeof value!=='object') return false;
  const doc=value as Record<string,unknown>;
  return typeof doc.recipe==='string'&&Array.isArray(doc.instances)&&!!doc.files&&typeof doc.files==='object'&&!Array.isArray(doc.files);
}

export function recipeSources(
  recipe:CadRecipe,
  link:string,
  sourceUrl:(url:string)=>string|null,
  place:string|undefined,
  seated:(instance:CadRecipeInstance)=>Matrix16[],
  missing:MissingSource[]
):(StepSource&{seats:Matrix16[]})[]{
  const folder=subassemblyFolderLabel(link), label=subassemblyFileLabel(link);
  const out=new Map<string,StepSource&{seats:Matrix16[]}>();
  recipe.instances.forEach(instance=>{
    const seats=seated(instance);
    if(!seats.length) return;
    const file=recipe.files[instance.part];
    const url=file?sourceUrl(recipePartLink(link,file)):null;
    if(!url){ missing.push({what:instance.part,file:label,reason:'its recipe names no part file for it'});return; }
    const sub=instance.group?instance.group.split('/').map(treeName).filter(Boolean):[];
    const group=[folder,label,...(place?[place]:[]),...sub], partName=treeName(instance.name);
    const id=url+'\u0000'+group.join('\u0000')+'\u0000'+partName;
    const known=out.get(id);
    if(known) known.seats.push(...seats);
    else out.set(id,{url,id,folder,label:instance.part,group,partName,seats:[...seats]});
  });
  return [...out.values()];
}

export async function fetchRowRecipes(
  context:Pick<StepAdapterContext,'matrix'|'sourceUrl'|'fetchJson'>,
  build:ResolvedStepBuild,
  overlays:readonly RecipeVersionOverlay[]=[]
):Promise<Map<string,CadRecipe>>{
  const matrix=context.matrix!==undefined?context.matrix:MATRIX_STATE.MAT;
  const winners=new Set(build.rows.map(String));
  const links=new Set((matrix?.rows||[]).filter(row=>row.kind!=='option'&&winners.has(String(row.id||row.name)))
    .map(row=>rowStepLink(row)).filter((link):link is string=>!!link&&RECIPE_LINK.test(link)));
  const recipes=new Map<string,CadRecipe>();
  await Promise.all([...links].map(async link=>{
    const url=context.sourceUrl(link);
    const recipe=url?await context.fetchJson(url).catch(()=>null):null;
    if(isCadRecipe(recipe)) recipes.set(link,overlays.length?applyRecipeOverlay(recipe,overlays):recipe);
  }));
  return recipes;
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
