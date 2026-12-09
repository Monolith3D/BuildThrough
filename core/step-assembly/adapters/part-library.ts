import type { MatrixConfig } from '../../matrix-selection.js';
import type { MATRIX_STATE } from '../../state-matrix.js';
import { effectiveMatrixMm } from '../../placement.js';
import { treeName } from '../assembler.js';
import type { AssemblyInput, Matrix16, StepSource } from '../assembler.js';
import { configureHidden, settledBuild } from '../adapter.js';
import type { ConfigureHidden, ConfigureSequence, HiddenPart, ManifestPart, MissingSource, ResolvedStepBuild, StepAdapter, StepManifest } from '../adapter.js';

export const CAD_SOURCES_FILE='cad_sources.json';
export const PART_STEP_FOLDER='files/STEP-parts/';

export interface CadSources {
  files:Readonly<Record<string,{name:string;sha256?:string}>>;
  occurrences:Readonly<Record<string,{file:string;path?:string;part?:boolean}>>;
}

export function cadSourcesDocument(value:unknown):CadSources{
  const doc=value as Partial<CadSources>|null;
  if(!doc||typeof doc!=='object'||!doc.files||typeof doc.files!=='object'||!doc.occurrences||typeof doc.occurrences!=='object') throw new Error('The part file list of this project could not be read.');
  return doc as CadSources;
}

export function partStepLink(fileName:string):string{
  return PART_STEP_FOLDER+encodeURIComponent(fileName);
}

export function assemblyPaths(parts:readonly ManifestPart[]):Map<string,string[]>{
  const instances=new Map<string,Set<string>>();
  const parentKey=(rel:readonly string[],i:number)=>rel.slice(0,i).join('\u0000');
  parts.forEach(part=>{
    const rel=part.rel||[];
    for(let i=0;i<rel.length-1;i++){
      const key=parentKey(rel,i)+'\u0001'+treeName(String(rel[i]));
      const seen=instances.get(key);
      if(seen) seen.add(String(rel[i]));else instances.set(key,new Set([String(rel[i])]));
    }
  });
  const out=new Map<string,string[]>();
  parts.forEach(part=>{
    const rel=part.rel||[];
    out.set(part.occId,rel.slice(0,-1).map((segment,i)=>{
      const name=treeName(String(segment));
      if((instances.get(parentKey(rel,i)+'\u0001'+name)?.size||0)<2) return name;
      const number=/:(\d+)$/.exec(String(segment))?.[1];
      return number?name+' '+number:name;
    }));
  });
  return out;
}

export interface PartLibraryOptions {
  config:Record<string,unknown>;
  build?:ResolvedStepBuild|null;
  hidden?:ConfigureHidden|undefined;
  matrix?:typeof MATRIX_STATE.MAT|undefined;
  parts:readonly ManifestPart[];
  sequence:ConfigureSequence|null;
  sources:CadSources;
  sourceUrl:(url:string)=>string|null;
  nameOf?:(comp:string,occId?:string)=>string;
  name:string;
}

export function bomExcludedOccurrences(sequence:ConfigureSequence|null):Set<string>{
  const out=new Set<string>();
  (sequence?.groups||[]).forEach(group=>{
    if(!(group as {bomExclude?:boolean}).bomExclude) return;
    (group.members||[]).forEach(member=>out.add(String(member).replace(/^occ\|/,'')));
  });
  return out;
}

export function partLibraryStepManifest(o:PartLibraryOptions):StepManifest{
  const build=settledBuild(o.config,o.build);
  const config=build.config as MatrixConfig;
  const name=o.nameOf||((comp:string)=>comp);
  const {outOfBuild}=o.hidden||configureHidden(config,o.sequence,o.parts.map(part=>part.occId),o.matrix);
  const hidden=bomExcludedOccurrences(o.sequence);
  const paths=assemblyPaths(o.parts);

  const uncarried=new Map<string,number>(), hiddenCounts=new Map<string,number>();
  const count=(counts:Map<string,number>,what:string)=>counts.set(what,(counts.get(what)||0)+1);
  const placed:{part:ManifestPart;url:string;fileName:string;group:string[];what:string}[]=[];
  o.parts.forEach(part=>{
    if(outOfBuild.has(part.occId)) return;
    const what=name(part.comp,part.occId);
    if(hidden.has(part.occId)){ count(hiddenCounts,what);return; }
    const fileKey=o.sources.occurrences[part.occId]?.file;
    const fileName=fileKey?o.sources.files[fileKey]?.name:undefined;
    const url=fileName?o.sourceUrl(partStepLink(fileName)):null;
    if(!fileName||!url||!part.m){ count(uncarried,what);return; }
    placed.push({part,url,fileName,group:paths.get(part.occId)||[],what});
  });
  const filesNamed=new Map<string,Set<string>>();
  const nameKey=(entry:{group:string[];what:string})=>entry.group.join('\u0000')+'\u0001'+entry.what;
  placed.forEach(entry=>{ const files=filesNamed.get(nameKey(entry));if(files) files.add(entry.fileName);else filesNamed.set(nameKey(entry),new Set([entry.fileName])); });

  const sources=new Map<string,StepSource&{seats:Matrix16[]}>();
  placed.forEach(entry=>{
    const {part,url,fileName,group}=entry;
    const shared=(filesNamed.get(nameKey(entry))?.size||0)>1;
    const what=shared?treeName(String((part.rel||[])[(part.rel||[]).length-1]||part.comp))||entry.what:entry.what;
    const id=url+'\u0000'+group.join('\u0000')+'\u0000'+what;
    let source=sources.get(id);
    if(!source){
      source={url,id,folder:group[0]||'',label:fileName.replace(/\.(?:step|stp)$/i,''),group,partName:what,seats:[]};
      sources.set(id,source);
    }
    source.seats.push(effectiveMatrixMm({m:part.m}));
  });
  const missing:MissingSource[]=[...uncarried].map(([what,n])=>({what,count:n,reason:'no part file carries it'}));
  const hiddenParts:HiddenPart[]=[...hiddenCounts].map(([what,n])=>({what,count:n}));
  const input:AssemblyInput={name:o.name,sources:[...sources.values()],parts:[],extrusions:[],rails:[],belts:[]};
  return {input,config,missing,hidden:hiddenParts,size:null};
}

export const partLibraryAdapter:StepAdapter={
  id:'part-library',
  sourcesFromTree:false,
  size(){ return null; },
  async manifest(context){
    const sources=cadSourcesDocument(await context.fetchJson(context.base+CAD_SOURCES_FILE));
    return partLibraryStepManifest({config:context.config,build:context.build,hidden:context.hidden,matrix:context.matrix,parts:context.parts,sequence:context.sequence,
      sources,sourceUrl:context.sourceUrl,nameOf:context.nameOf,name:context.label});
  }
};
