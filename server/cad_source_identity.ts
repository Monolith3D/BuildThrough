import fs from 'node:fs';
import path from 'node:path';
export interface CadSourceIdentity {station:string;row:string;path:string;stepPath?:string;corner?:string;version?:number;sha256?:string}
export const NATIVE_LIBRARY_INDEX='native-library-sources.json';

export interface NativeCadLibrarySource {
  qualified:true;lineage:string;version:number;componentId:string;
  station:string;row:string;sha256:string;
  bodies:{bodyIndex:number;bodyToken:string;fingerprint:string}[];
}

const record=(value:unknown):Record<string,unknown>|null=>
  value!==null&&typeof value==='object'&&!Array.isArray(value)?value as Record<string,unknown>:null;

const bodyKey=(body:Record<string,unknown>,captured:boolean):string=>JSON.stringify(captured
  ? [body.bodyIndex,body.bodyToken,body.fingerprint]:[body.token,body.geomFingerprint]);
const ownerKey=(source:Record<string,unknown>):string=>JSON.stringify([source.lineage,source.libraryVersion,source.componentId]);

export function hasConfiguredCadSources(identity:unknown):boolean {
  const sources=record(identity)?.sources;
  return Array.isArray(sources)&&sources.some(value=>record(value)?.importer==='fusion_sync/configured-v1');
}

export function nativeCadLibraryIndexPath(identity:unknown,sourceRoot:string):string|null {
  return hasConfiguredCadSources(identity)?path.join(sourceRoot,NATIVE_LIBRARY_INDEX):null;
}

export function readNativeCadLibrarySources(file:string|null):NativeCadLibrarySource[] {
  if(file===null||!fs.existsSync(file))return [];
  try {
    const index=record(JSON.parse(fs.readFileSync(file,'utf8')));
    if(index?.schema!=='studio-native-cad-library-sources-v1'||!Array.isArray(index.sources))return [];
    return index.sources.filter((value):value is NativeCadLibrarySource=>{
      const source=record(value);
      return source?.qualified===true&&typeof source.lineage==='string'&&typeof source.componentId==='string'&&
        Number.isSafeInteger(source.version)&&Number(source.version)>0&&typeof source.station==='string'&&/^native_[A-Za-z0-9_-]+$/.test(source.station)&&
        typeof source.row==='string'&&source.row.length>0&&typeof source.sha256==='string'&&/^[a-f0-9]{64}$/.test(source.sha256)&&
        Array.isArray(source.bodies)&&source.bodies.length>0&&source.bodies.every(value=>{
          const body=record(value);return body!==null&&Number.isSafeInteger(body.bodyIndex)&&Number(body.bodyIndex)>=0&&
            typeof body.bodyToken==='string'&&body.bodyToken.length>0&&typeof body.fingerprint==='string'&&/^[a-f0-9]{64}$/.test(body.fingerprint);
        });
    });
  } catch {return [];}
}

export function cadSourceOccurrences(identity:unknown,libraries:readonly NativeCadLibrarySource[]=[]):Record<string,CadSourceIdentity>{
  const document=record(identity),result=new Map<string,CadSourceIdentity>();
  for(const [id,value] of Object.entries(record(document?.occurrences)??{})){
    const source=record(value);
    if(source&&typeof source.station==='string'&&source.station&&typeof source.row==='string'&&source.row&&typeof source.path==='string'&&source.path){
      result.set(id,{station:source.station,row:source.row,path:source.path,...(typeof source.stepPath==='string'?{stepPath:source.stepPath}:{}),...(typeof source.corner==='string'?{corner:source.corner}:{})});
    }
  }
  const capture=record(record(document?.printerIdentity)?.capture);
  for(const [id,keys] of Object.entries(capture??{})){
    if(result.has(id)||!Array.isArray(keys)||typeof keys[0]!=='string')continue;
    const [station,row,corner,...parts]=keys[0].split('|'),sourcePath=parts.join('|');
    if(!station||!row||corner===undefined||!sourcePath)continue;
    result.set(id,{station,row,path:sourcePath,corner});
  }
  if(!libraries.length||!hasConfiguredCadSources(identity))return Object.fromEntries(result);
  const sources=(document?.sources as unknown[]).map(record).filter((row):row is Record<string,unknown>=>row!==null&&row.importer==='fusion_sync/configured-v1');
  const rowNames=new Map<string,Set<string>>();
  for(const source of sources)if(typeof source.station==='string'&&typeof source.row==='string'){
    const rows=rowNames.get(source.station)??new Set<string>();rows.add(source.row);rowNames.set(source.station,rows);
  }
  const captures=new Map<string,Map<string,Record<string,unknown>[]>>();
  for(const source of sources){
    if(typeof source.station!=='string'||!Array.isArray(source.parts))continue;
    const grouped=new Map<string,Record<string,unknown>[]>();
    for(const value of source.parts){const body=record(record(value)?.source);if(!body||typeof body.path!=='string')continue;
      const runtimePath=(rowNames.get(source.station)?.size??0)>1?source.station+'+'+body.path:body.path;
      const bodies=grouped.get(runtimePath)??[];bodies.push(body);grouped.set(runtimePath,bodies);
    }
    for(const [runtimePath,bodies] of grouped){
      const candidates=captures.get(runtimePath)??new Map<string,Record<string,unknown>[]>();
      const unique=[...new Map(bodies.map(body=>[bodyKey(body,true),body])).values()];
      candidates.set(JSON.stringify(unique.map(body=>[ownerKey(body),bodyKey(body,true)]).sort()),unique);captures.set(runtimePath,candidates);
    }
  }
  const available=new Map<string,NativeCadLibrarySource>(),ambiguous=new Set<string>();
  for(const source of libraries){
    if(source.qualified!==true||!Number.isSafeInteger(source.version)||source.version<=0||!source.lineage||!source.componentId||
       !/^native_[A-Za-z0-9_-]+$/.test(source.station)||!source.row||!/^[a-f0-9]{64}$/.test(source.sha256)||!Array.isArray(source.bodies)||!source.bodies.length)continue;
    const key=JSON.stringify([source.lineage,source.version,source.componentId]);
    if(ambiguous.has(key))continue;
    if(available.has(key)&&JSON.stringify(available.get(key))!==JSON.stringify(source)){available.delete(key);ambiguous.add(key);continue;}
    available.set(key,source);
  }
  const components=record(document?.components)??{};
  for(const [id,value] of Object.entries(record(document?.occurrences)??{})){
    if(result.has(id))continue;
    const occurrence=record(value);if(!occurrence||typeof occurrence.path!=='string'||typeof occurrence.componentId!=='string')continue;
    const candidates=captures.get(occurrence.path);if(candidates?.size!==1)continue;
    const bodies=[...candidates.values()][0],first=bodies?.[0];if(!first||!bodies||bodies.some(body=>ownerKey(body)!==ownerKey(first)))continue;
    const component=record(components[occurrence.componentId]);if(!Array.isArray(component?.bodies))continue;
    const renderBodies=component.bodies.map(record);if(!renderBodies.every(body=>body!==null))continue;
    if(JSON.stringify(renderBodies.map(body=>bodyKey(body,false)).sort())!==JSON.stringify(bodies.map(body=>JSON.stringify([body.bodyToken,body.fingerprint])).sort()))continue;
    const library=available.get(ownerKey(first));if(!library)continue;
    const expected=bodies.map(body=>bodyKey(body,true)).sort(),actual=library.bodies.map(body=>bodyKey(body as unknown as Record<string,unknown>,true)).sort();
    if(JSON.stringify(expected)!==JSON.stringify(actual))continue;
    result.set(id,{station:library.station,row:library.row,path:'qualified-native-component',version:library.version,sha256:library.sha256});
  }
  return Object.fromEntries(result);
}
