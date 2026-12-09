const CAD_SECTION='cad-section';
const CAD_SUBASSEMBLY='cad-subassembly';

import type { MatrixRow } from './matrix-selection.js';
import type { ManifestDocument, ManifestPart } from './bom.js';
import type { MatrixDocument, MatrixSection } from './matrix-document.js';
interface SeedMatrixRow extends MatrixRow {
  id:string;section?:string;sourceType?:string;supersededBySourcePath?:string;
  occurrences?:string[];
}
export type SeedMatrixDocument = MatrixDocument;
interface ImportedStructureOptions { sectionSources?:Set<string>|null;semantics?:MatrixSeedSemantics }
export interface MatrixSeedSemantics {
  entries(value:ManifestDocument):ReadonlyArray<readonly [string,ManifestDocument[string]]>;
  clone<T>(value:T):T;
  segment(value:unknown):string;
  label(value:unknown):string;
  text(value:unknown):string;
  sectionKey(value:string|MatrixSection|null|undefined):string;
  key(first:unknown,second?:unknown):string;
  hasId(value:unknown):boolean;
  version(value:number):number;
  cells(value:unknown):boolean;
  equal(a:unknown,b:unknown):boolean;
  compare(a:unknown,b:unknown):number;
  occurrences(value:string[]):string[];
  path(part:ManifestPart):string[];
  merge<T extends object,U extends object>(previous:T,imported:U):T&U;
}

function cloneJson<T>(value:T):T{ return JSON.parse(JSON.stringify(value)) as T; }

function sectionId(section:string|MatrixSection|null|undefined){
  return typeof section==='string' ? section : String(section&&section.id||'');
}

export function matrixSourceSegment(value:unknown){
  return String(value||'').trim().replace(/(?::\d+|#\d+)$/,'').trim();
}

export function matrixSourceLabel(value:unknown){
  return matrixSourceSegment(value)
    .replace(/^_?(?:[ivxlcdm]+|\d+)_+/i,'')
    .replace(/[_-]+/g,' ')
    .replace(/\s+/g,' ')
    .trim();
}

export function stableMatrixId(prefix:string, value:unknown){
  let hash=0x811c9dc5;
  const text=String(value||'');
  for(let i=0;i<text.length;i++){
    hash^=text.charCodeAt(i);
    hash=Math.imul(hash,0x01000193);
  }
  return `${prefix}_${(hash>>>0).toString(16).padStart(8,'0')}`;
}

function sourceCompare(a:unknown,b:unknown){
  const left=matrixSourceLabel(a).toLowerCase(), right=matrixSourceLabel(b).toLowerCase();
  return left<right?-1:left>right?1:(String(a)<String(b)?-1:String(a)>String(b)?1:0);
}

function partPath(part:ManifestPart){
  const sourceRel=part.rel;
  const rel=Array.isArray(sourceRel) ? sourceRel.map(matrixSourceSegment).filter(Boolean) : [];
  if(rel.length) return rel;
  const source=String(part&&(part.sourcePath||part.path)||'');
  const segments=source.split('+').map(matrixSourceSegment).filter(Boolean);
  return segments.length>1 ? segments.slice(1) : segments;
}

const NATIVE:MatrixSeedSemantics={
  entries:Object.entries,clone:cloneJson,segment:matrixSourceSegment,label:matrixSourceLabel,text:value=>String(value||''),sectionKey:sectionId,
  key:(first,second)=>String(first||second||''),hasId:value=>!!value,
  version:value=>Number.isFinite(+value)?+value:1,cells:value=>!!value&&typeof value==='object',
  equal:(a,b)=>a===b||(Number.isNaN(a)&&Number.isNaN(b)),compare:sourceCompare,
  occurrences:value=>value.slice().sort(),path:partPath,merge:(previous,imported)=>({...previous,...imported})
};

export function importedMatrixStructure(manifest:ManifestDocument|null|undefined,{sectionSources=null,semantics=NATIVE}:ImportedStructureOptions={}){
  const sections=new Map<string,MatrixSection>();
  const rows=new Map<string,SeedMatrixRow>();
  const known=sectionSources instanceof Set ? sectionSources : null;
  semantics.entries(manifest&&typeof manifest==='object'?manifest:{}).forEach(([entryKey,entry])=>{
    const parts=entry&&Array.isArray(entry.parts)?entry.parts:[];
    parts.forEach(part=>{
      let path=semantics.path(part);
      if(known){
        const sectionIndex=path.findIndex(segment=>known.has(segment));
        if(sectionIndex<0) return;
        path=path.slice(sectionIndex);
      }
      const fallback=semantics.segment(entry&&(entry.variant||entry.doc)||entryKey);
      const sectionSource=path[0]||fallback;
      const subassemblySource=path[1]||sectionSource;
      if(!sectionSource||!subassemblySource) return;
      const sourcePath=sectionSource+'+'+subassemblySource;
      const sid=stableMatrixId('sec',sectionSource);
      const rid=stableMatrixId('sub',sourcePath);
      if(!sections.has(sid)) sections.set(sid,{
        id:sid,
        label:semantics.label(sectionSource)||sectionSource,
        sourceType:CAD_SECTION,
        sourcePath:sectionSource
      });
      if(!rows.has(rid)) rows.set(rid,{
        id:rid,
        name:semantics.label(subassemblySource)||subassemblySource,
        section:sid,
        kind:'subassembly',
        sourceType:CAD_SUBASSEMBLY,
        sourcePath,
        occurrences:[],
        cells:{}
      });
      const occurrence=semantics.text(part&&part.occId).trim();
      const row=rows.get(rid);
      if(occurrence&&row&&row.occurrences&&!row.occurrences.includes(occurrence)) row.occurrences.push(occurrence);
    });
  });
  const sectionList=[...sections.values()].sort((a,b)=>semantics.compare(a.sourcePath,b.sourcePath));
  const sectionOrder=new Map(sectionList.map((section,index)=>[section.id,index]));
  const rowList=[...rows.values()]
    .map(row=>({...row,occurrences:semantics.occurrences(row.occurrences||[])}))
    .sort((a,b)=>((sectionOrder.get(a.section||'')||0)-(sectionOrder.get(b.section||'')||0))||semantics.compare(a.sourcePath,b.sourcePath));
  return {sections:sectionList,rows:rowList};
}

export function seedMatrixFromManifest(manifest:ManifestDocument|null|undefined,semantics:MatrixSeedSemantics=NATIVE):SeedMatrixDocument{
  const imported=importedMatrixStructure(manifest,{semantics});
  return {version:1,axes:[],sections:imported.sections,rows:imported.rows};
}

export function reconcileMatrixWithManifest(document:SeedMatrixDocument|null|undefined, manifest:ManifestDocument|null|undefined,semantics:MatrixSeedSemantics=NATIVE){
  const original=document&&typeof document==='object' ? document : {version:1,axes:[],sections:[],rows:[]};
  const next=semantics.clone(original);
  next.version=semantics.version(next.version);
  next.axes=Array.isArray(next.axes)?next.axes:[];
  next.sections=Array.isArray(next.sections)?next.sections:[];
  next.rows=Array.isArray(next.rows)?next.rows:[];

  const knownSectionSources=new Set(next.sections
    .filter(section=>section&&typeof section==='object'&&section.sourceType===CAD_SECTION)
    .map(section=>semantics.segment(section.sourcePath))
    .filter(Boolean));
  next.rows.forEach(row=>{
    const source=semantics.text(row&&row.supersededBySourcePath).split('+',1)[0];
    const section=semantics.segment(source);
    if(section) knownSectionSources.add(section);
  });
  const imported=importedMatrixStructure(manifest,{sectionSources:knownSectionSources.size?knownSectionSources:null,semantics});
  const existingImportedSections=new Map<string|undefined,MatrixSection>();
  const existingImportedRows=new Map<string|undefined,MatrixRow>();
  next.sections.forEach(section=>{
    if(section&&typeof section==='object'&&section.sourceType===CAD_SECTION){
      existingImportedSections.set(semantics.key(section.sourcePath,section.id),section);
      existingImportedSections.set(semantics.text(section.id),section);
    }
  });
  next.rows.forEach(row=>{
    if(row&&row.sourceType===CAD_SUBASSEMBLY){
      existingImportedRows.set(semantics.key(row.sourcePath,row.id),row);
      existingImportedRows.set(semantics.text(row.id),row);
    }
  });

  let createdSections=0, createdRows=0;
  const sectionIdMap=new Map<string|undefined,string>();
  const mergedSections=imported.sections.map(section=>{
    const old=existingImportedSections.get(section.sourcePath)||existingImportedSections.get(section.id);
    if(!old) createdSections++;
    const merged=semantics.merge(old||{},section);
    if(old&&semantics.hasId(old.id)) merged.id=old.id;
    sectionIdMap.set(section.id,merged.id);
    return merged;
  });
  const claimed=new Set<MatrixRow>();
  const take=(prior:MatrixRow|undefined)=>prior&&!claimed.has(prior)?(claimed.add(prior),prior):undefined;
  const olds=imported.rows.map(row=>take(existingImportedRows.get(row.sourcePath)));
  imported.rows.forEach((row,i)=>{
    const key=row.occurrences?.length?JSON.stringify(row.occurrences):'';
    if(key) olds[i]??=take(next.rows.find(prior=>prior&&prior.sourceType===CAD_SUBASSEMBLY&&!claimed.has(prior)&&JSON.stringify(semantics.occurrences(prior.occurrences||[]))===key));
  });
  const namesItsPath=(prior:MatrixRow|undefined)=>!prior||!prior.occurrences?.length||semantics.equal(prior.id,stableMatrixId('sub',prior.sourcePath));
  imported.rows.forEach((row,i)=>{ const prior=existingImportedRows.get(row.id); if(namesItsPath(prior)) olds[i]??=take(prior); });
  const used=new Set(olds.map(prior=>prior&&semantics.text(prior.id)).filter(Boolean));
  const freeId=(row:MatrixRow)=>{ let id=semantics.text(row.id), n=1; while(used.has(semantics.text(id))) id=stableMatrixId('sub',row.sourcePath+'#'+(++n)); used.add(semantics.text(id)); return id; };
  const mergedRows=imported.rows.map((row,i)=>{
    const old=olds[i];
    if(!old) createdRows++;
    const merged=semantics.merge(old||{},row);
    merged.section=(sectionIdMap.get(row.section)||row.section) as string;
    merged.cells=semantics.clone(old&&old.cells&&semantics.cells(old.cells)?old.cells:{});
    if(old&&old.id!==undefined&&semantics.hasId(old.id)) merged.id=old.id;
    else merged.id=freeId(row);
    return merged;
  });

  const importedSectionIds=new Set(mergedSections.map(section=>section.id));
  const importedRowIds=mergedRows.map(row=>row.id);
  const importedSourcePaths=mergedRows.map(row=>row.sourcePath);
  const manualSections=next.sections.filter(section=>{
    if(section&&typeof section==='object'&&section.sourceType===CAD_SECTION) return false;
    return !importedSectionIds.has(semantics.sectionKey(section));
  });
  const manualRows=next.rows.filter(row=>{
    if(!row||row.sourceType===CAD_SUBASSEMBLY) return false;
    return !importedRowIds.some(id=>semantics.equal(id,row.id))&&!importedSourcePaths.some(source=>semantics.equal(source,row.supersededBySourcePath));
  });
  next.sections=manualSections.concat(mergedSections);
  next.rows=manualRows.concat(mergedRows);

  return {
    document:next,
    changed:JSON.stringify(next)!==JSON.stringify(original),
    createdSections,
    createdRows,
    importedSections:mergedSections.length,
    importedRows:mergedRows.length
  };
}

export const MATRIX_SOURCE_TYPES={section:CAD_SECTION,subassembly:CAD_SUBASSEMBLY};
