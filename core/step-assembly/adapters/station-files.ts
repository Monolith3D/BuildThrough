import { MATRIX_STATE } from '../../state-matrix.js';
import type { MatrixConfig } from '../../matrix-selection.js';
import type { MatrixRow } from '../../matrix-selection-domain.js';
import { IDENTITY } from '../assembler.js';
import type { AssemblyInput, StepSource } from '../assembler.js';
import { configureHidden, rowStepLink, settledBuild, subassemblyFileLabel, subassemblyFolderLabel } from '../adapter.js';
import type { ConfigureHidden, ConfigureSequence, HiddenPart, ManifestPart, MissingSource, ResolvedStepBuild, StepAdapter, StepManifest } from '../adapter.js';

export interface StationFilesOptions {
  config:Record<string,unknown>;
  build?:ResolvedStepBuild|null;
  hidden?:ConfigureHidden|undefined;
  matrix?:typeof MATRIX_STATE.MAT|undefined;
  parts:readonly ManifestPart[];
  sequence:ConfigureSequence|null;
  sourceUrl:(url:string)=>string|null;
  nameOf?:(comp:string,occId?:string)=>string;
  name:string;
}

const rowKey=(row:MatrixRow)=>String(row.id||row.name);

export function stationFilesStepManifest(o:StationFilesOptions):StepManifest{
  const build=settledBuild(o.config,o.build);
  const config=build.config as MatrixConfig;
  const matrix=o.matrix!==undefined?o.matrix:MATRIX_STATE.MAT;
  const winners=new Set(build.rows.map(String));
  const rows=(matrix?.rows||[]).filter(row=>row.kind!=='option'&&winners.has(rowKey(row)));

  const sources:StepSource[]=[];
  const placedSections=new Set<string>();
  rows.forEach(row=>{
    const link=rowStepLink(row);
    const url=link?o.sourceUrl(link):null;
    if(!link||!url) return;
    placedSections.add(String(row.section||''));
    if(sources.some(known=>known.url===url)) return;
    sources.push({url,folder:subassemblyFolderLabel(link),label:subassemblyFileLabel(link),seats:[[...IDENTITY]],seatAt:[...IDENTITY]});
  });

  const rowOf=new Map<string,MatrixRow>();
  rows.forEach(row=>(row.occurrences||[]).forEach(occId=>{ if(!rowOf.has(occId)) rowOf.set(occId,row); }));
  const {hidden,outOfBuild}=o.hidden||configureHidden(config,o.sequence,o.parts.map(part=>part.occId),matrix);
  const name=o.nameOf||((comp:string)=>comp);
  const uncarried=new Map<string,number>(), hiddenCounts=new Map<string,number>();
  o.parts.forEach(part=>{
    if(outOfBuild.has(part.occId)) return;
    const row=rowOf.get(part.occId);
    if(row&&placedSections.has(String(row.section||''))) return;
    const what=row?String(row.name||row.id):name(part.comp,part.occId);
    const counts=hidden.has(part.occId)?hiddenCounts:uncarried;
    counts.set(what,(counts.get(what)||0)+1);
  });
  const missing:MissingSource[]=[...uncarried].map(([what,count])=>({what,count,reason:'no published file carries it'}));
  const hiddenParts:HiddenPart[]=[...hiddenCounts].map(([what,count])=>({what,count}));

  const input:AssemblyInput={name:o.name,sources,parts:[],extrusions:[],rails:[],belts:[]};
  return {input,config,missing,hidden:hiddenParts,size:null};
}

export const stationFilesAdapter:StepAdapter={
  id:'station-files',
  size(){ return null; },
  manifest(context){
    return Promise.resolve().then(()=>stationFilesStepManifest({config:context.config,build:context.build,hidden:context.hidden,matrix:context.matrix,parts:context.parts,
      sequence:context.sequence,sourceUrl:context.sourceUrl,nameOf:context.nameOf,name:context.label}));
  }
};
