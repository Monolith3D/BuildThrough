import type { BomItem } from './bom.js';
import { effectiveDimensionValues, matrixDimensions } from './dimensions.js';
import type { BuildMatrix } from './build-lanes.js';
import { childPath, isRecord, problemAt, requireArray, requireFiniteNumber, requireRecord, requireString, requireStringArray } from './doc-check.js';

export const PUBLISHED_FILES_FORMAT='monolith-published-files-v1';
export const PUBLISHED_FILES_NAME='published.json';
export const PUBLISHED_FILE_LABEL='File on GitHub';

export interface PublishedRow { category:string;name:string;quantity?:number;unit?:string;note?:string;description?:string;file?:string }
export interface PublishedBuild { when:Record<string,string>;bom:string;sha256:string;rows:PublishedRow[];files:string[] }
export interface PublishedFilesDocument {
  format:string;about?:string;
  repository:string;
  commit?:string;
  everyBuild:string[];
  builds:PublishedBuild[];
}

const REPOSITORY=/^https:\/\/github\.com\/[^/]+\/[^/]+\/blob\/[^/]+\/$/;

function validPath(value:unknown):boolean{
  return typeof value==='string'&&!!value&&!value.startsWith('/')&&!value.includes('\\')&&value.split('/').every(segment=>!!segment&&segment!=='.'&&segment!=='..');
}

export function validatePublishedFiles(doc:unknown):string[]{
  if(!isRecord(doc)) return [problemAt('','published files must be an object')];
  const problems:string[]=[];
  if(doc.format!==PUBLISHED_FILES_FORMAT) problems.push(problemAt('format','must be '+JSON.stringify(PUBLISHED_FILES_FORMAT)));
  if(typeof doc.repository!=='string'||!REPOSITORY.test(doc.repository)) problems.push(problemAt('repository','must be a GitHub file address ending in /blob/<branch>/'));
  problems.push(...requireStringArray(doc.everyBuild,'everyBuild'));
  if(Array.isArray(doc.everyBuild)) doc.everyBuild.forEach((file,index)=>{ if(!validPath(file)) problems.push(problemAt(childPath('everyBuild',index),'must be a repository path')); });
  const shape=requireArray(doc.builds,'builds');
  problems.push(...shape);
  if(shape.length) return problems;
  const seen=new Set<string>();
  (doc.builds as unknown[]).forEach((build,index)=>{
    const at=childPath('builds',index);
    const record=requireRecord(build,at);
    if(record.length){ problems.push(...record); return; }
    const entry=build as Record<string,unknown>;
    const when=entry.when;
    if(!isRecord(when)||!Object.keys(when).length||Object.values(when).some(value=>typeof value!=='string'||!value)) problems.push(problemAt(childPath(at,'when'),'must name every value of the build as text'));
    else{
      const key=whenKey(when as Record<string,string>);
      if(seen.has(key)) problems.push(problemAt(childPath(at,'when'),'names a build an earlier entry already names'));
      seen.add(key);
    }
    if(!validPath(entry.bom)) problems.push(problemAt(childPath(at,'bom'),'must be a repository path'));
    problems.push(...requireString(entry.sha256,childPath(at,'sha256'),{nonEmpty:true}));
    problems.push(...requireStringArray(entry.files,childPath(at,'files'),{nonEmpty:true}));
    const files=new Set(Array.isArray(entry.files)?entry.files.filter(validPath) as string[]:[]);
    if(Array.isArray(entry.files)&&files.size!==entry.files.length) problems.push(problemAt(childPath(at,'files'),'must be distinct repository paths'));
    if(typeof entry.bom==='string'&&!files.has(entry.bom)) problems.push(problemAt(childPath(at,'files'),'must carry the build\'s BOM'));
    const rows=requireArray(entry.rows,childPath(at,'rows'));
    problems.push(...rows);
    if(rows.length) return;
    (entry.rows as unknown[]).forEach((row,rowIndex)=>{
      const rowAt=childPath(childPath(at,'rows'),rowIndex);
      if(!isRecord(row)){ problems.push(problemAt(rowAt,'must be an object')); return; }
      problems.push(...requireString(row.category,childPath(rowAt,'category'),{nonEmpty:true}));
      problems.push(...requireString(row.name,childPath(rowAt,'name'),{nonEmpty:true}));
      if(row.quantity!==undefined) problems.push(...requireFiniteNumber(row.quantity,childPath(rowAt,'quantity')));
      for(const field of ['unit','note','description'] as const) if(row[field]!==undefined) problems.push(...requireString(row[field],childPath(rowAt,field)));
      if(row.quantity===undefined&&!row.note) problems.push(problemAt(rowAt,'has neither a quantity nor a note'));
      if(row.file!==undefined&&!(typeof row.file==='string'&&files.has(row.file))) problems.push(problemAt(childPath(rowAt,'file'),'must be one of the build\'s files'));
    });
  });
  return problems;
}

function whenKey(when:Record<string,string>):string{
  return JSON.stringify(Object.keys(when).sort().map(key=>[key,when[key]]));
}

export function publishedBuildValues(matrix:BuildMatrix|null|undefined,config:Record<string,unknown>|null|undefined,size:Record<string,number>|null|undefined):Record<string,string>{
  const out:Record<string,string>={};
  Object.entries(config||{}).forEach(([axis,value])=>{ if(value!=null) out[axis]=String(value); });
  if(matrixDimensions(matrix).length) Object.entries(effectiveDimensionValues(matrix,size,config)).forEach(([id,value])=>{ out[id]=String(value); });
  return out;
}

export function publishedBuild(doc:PublishedFilesDocument|null|undefined,config:Record<string,unknown>|null|undefined):PublishedBuild|null{
  if(!doc||!config) return null;
  return doc.builds.find(build=>Object.entries(build.when).every(([axis,value])=>String(config[axis]??'')===value))||null;
}

export function publishedBuildFor(doc:PublishedFilesDocument|null|undefined,matrix:BuildMatrix|null|undefined,config:Record<string,unknown>|null|undefined,size:Record<string,number>|null|undefined):PublishedBuild|null{
  return doc&&config?publishedBuild(doc,publishedBuildValues(matrix,config,size)):null;
}

export function publishedFileUrl(doc:Pick<PublishedFilesDocument,'repository'>,file:string):string{
  return doc.repository+file.split('/').map(segment=>encodeURIComponent(segment)).join('/');
}

export function publishedFolder(file:string):string{
  const cut=file.lastIndexOf('/');
  return cut>0?file.slice(0,cut):'';
}

function fileItem(doc:PublishedFilesDocument,file:string):Pick<BomItem,'url'|'fileLabel'|'folder'|'published'>&{url:string;fileLabel:string}{
  return {url:publishedFileUrl(doc,file),fileLabel:PUBLISHED_FILE_LABEL,folder:publishedFolder(file),published:true};
}

export function publishedBomItems(doc:PublishedFilesDocument,build:PublishedBuild):BomItem[]{
  return build.rows.map(row=>{
    const item:BomItem={category:row.category,name:row.name};
    if(row.quantity!==undefined) item.quantity=row.quantity;
    if(row.unit) item.unit=row.unit;
    if(row.note) item.note=row.note;
    if(row.description) item.description=row.description;
    return row.file?{...item,...fileItem(doc,row.file)}:item;
  });
}

export function publishedPackageFiles(doc:PublishedFilesDocument,build:PublishedBuild):Array<BomItem&{url:string;fileLabel:string}>{
  const lines=new Set(build.rows.map(row=>row.file).filter(Boolean));
  return build.files.filter(file=>!lines.has(file)).map(file=>({category:'Files',name:file.slice(file.lastIndexOf('/')+1),...fileItem(doc,file)}));
}
