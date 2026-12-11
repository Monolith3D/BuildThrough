import type { DatasetRow } from './datasets.js';
import type { ProjectPayloadAsset } from './project-payload.js';

const KB=1024;
const MB=1024*1024;
const MB_THRESHOLD=1024*100;

export interface DownloadProgressSnapshot { loaded:number;total:number|null;fraction:number|null;active:boolean;started:number }
interface TransferHandle { advance:(deltaBytes:number)=>void;finish:()=>void;fail:()=>void }
interface Entry { key:string;loaded:number;total:number|null;active:boolean;done:boolean;seeded:boolean }
export interface DownloadTracker {
  seed:(assets:readonly ProjectPayloadAsset[],expectedKeys?:ReadonlySet<string>)=>void;
  begin:(path:string,headerTotal:number|null)=>TransferHandle;
  pruneSeeded:()=>void;
  snapshot:()=>DownloadProgressSnapshot;
  subscribe:(listener:(snapshot:DownloadProgressSnapshot)=>void)=>()=>void;
}

export function formatByteProgress(loaded:number,total:number|null,label='Downloading 3D assets'):string{
  if(total!==null&&total>0){
    const shown=Math.max(0,Math.min(loaded,total));
    if(total>=MB_THRESHOLD) return `${label} · ${(shown/MB).toFixed(1)} / ${(total/MB).toFixed(1)} MB`;
    return `${label} · ${Math.round(shown/KB)} / ${Math.max(1,Math.round(total/KB))} KB`;
  }
  if(total===null&&loaded>0){
    if(loaded>=MB_THRESHOLD) return `${label} · ${(loaded/MB).toFixed(1)} MB`;
    return `${label} · ${Math.max(1,Math.round(loaded/KB))} KB`;
  }
  return '';
}

export function normalizeAssetKey(path:string):string{
  return String(path||'').replace(/[?#].*$/,'').replace(/^(\.\/|\/)+/,'').replace(/^_runtime\/[a-f0-9]{64}\//,'');
}

export function uncompressedContentLength(response:Pick<Response,'headers'>):number|null{
  const encoding=response.headers?.get?.('content-encoding')?.trim().toLowerCase()||'';
  if(encoding&&encoding!=='identity') return null;
  const length=Number(response.headers?.get?.('content-length'));
  return Number.isInteger(length)&&length>0?length:null;
}

export function expectedBootAssetKeys(ds:DatasetRow,routeView:string,staticBundle:boolean,dsKey=''):Set<string>{
  const paths:(string|undefined)[]=[ds.manifest,ds.appearances,ds.materialBindings,ds.faceGroups,ds.smartObjects];
  if(ds.instanced) paths.push(ds.lib,...(ds.libParts||[]));
  if(ds.seq){
    paths.push(`variants/_builder_project/${ds.seq}.json`,`variants/_builder_copy/${ds.seq}.json`,`variants/_look/${ds.seq}.json`);
  }
  if(staticBundle){
    const configureKey=dsKey||ds.seq;
    if(routeView==='config'){ if(configureKey) paths.push(`variants/_configure/${configureKey}.json`); }
    else if(ds.seq) paths.push(`variants/_sequence/${ds.seq}.json`);
  }
  if(ds.matrix&&routeView!=='about') paths.push(ds.matrix);
  paths.push(...(ds.sceneLibraries||[]),...Object.values(ds.modelChunks||{}).flat());
  return new Set(paths.filter((path):path is string=>!!path).map(normalizeAssetKey));
}

export function createDownloadTracker():DownloadTracker{
  const knownSizes=new Map<string,number>();
  const entries=new Map<string,Entry>();
  const listeners=new Set<(snapshot:DownloadProgressSnapshot)=>void>();
  let serial=0;
  const snapshot=():DownloadProgressSnapshot=>{
    let loaded=0,total=0,active=false,started=0,unknown=false;
    for(const entry of entries.values()){
      loaded+=entry.loaded;
      total+=entry.total??entry.loaded;
      if(entry.active){ active=true; if(entry.total===null) unknown=true; }
      if(!entry.seeded) started++;
    }
    if(unknown) return {loaded,total:null,fraction:null,active,started};
    return {loaded,total,fraction:total>0?Math.min(1,loaded/total):null,active,started};
  };
  const emit=()=>{ if(!listeners.size) return; const current=snapshot(); listeners.forEach(listener=>listener(current)); };
  return {
    seed(assets,expectedKeys){
      for(const asset of assets){
        const key=normalizeAssetKey(asset.path);
        knownSizes.set(key,asset.bytes);
        const existing=[...entries.values()].filter(entry=>entry.key===key);
        if(asset.bytes>0) existing.filter(entry=>entry.active&&entry.total===null).forEach(entry=>{ entry.total=Math.max(entry.loaded,asset.bytes); });
        if((!expectedKeys||expectedKeys.has(key))&&asset.bytes>0&&!existing.length) entries.set(key,{key,loaded:0,total:asset.bytes,active:false,done:false,seeded:true});
      }
      emit();
    },
    begin(path,headerTotal){
      const key=normalizeAssetKey(path), resolvedTotal=headerTotal??knownSizes.get(key)??null;
      let entry=entries.get(key);
      if(entry&&entry.seeded&&!entry.active&&!entry.done){
        entry.seeded=false;entry.active=true;entry.total=resolvedTotal??entry.total;
      }else{
        entry={key,loaded:0,total:resolvedTotal,active:true,done:false,seeded:false};
        entries.set(key+'#'+String(++serial),entry);
      }
      const owned=entry;
      emit();
      const settle=()=>{
        if(owned.done) return;
        owned.active=false;owned.done=true;owned.total=owned.loaded;
        emit();
      };
      return {
        advance(deltaBytes){
          if(owned.done||!(deltaBytes>0)) return;
          owned.loaded+=deltaBytes;
          if(owned.total!==null&&owned.loaded>owned.total) owned.total=owned.loaded;
          emit();
        },
        finish:settle,
        fail:settle,
      };
    },
    pruneSeeded(){
      for(const [id,entry] of entries) if(entry.seeded&&!entry.active&&!entry.done) entries.delete(id);
      emit();
    },
    snapshot,
    subscribe(listener){ listeners.add(listener); return ()=>{ listeners.delete(listener); }; },
  };
}

export function followDownloads(tracker:DownloadTracker,render:(snapshot:DownloadProgressSnapshot)=>void):()=>void{
  const frame=typeof requestAnimationFrame==='function'
    ? {request:(run:()=>void)=>requestAnimationFrame(run),cancel:(id:number)=>{ cancelAnimationFrame(id); }}
    : {request:(run:()=>void)=>Number(setTimeout(run,50)),cancel:(id:number)=>{ clearTimeout(id); }};
  let pending:number|null=null;
  const unsubscribe=tracker.subscribe(()=>{
    if(pending!==null) return;
    pending=frame.request(()=>{ pending=null; render(tracker.snapshot()); });
  });
  return ()=>{
    unsubscribe();
    if(pending!==null){ frame.cancel(pending); pending=null; }
  };
}

let activeTracker:DownloadTracker|null=null;
export function setActiveDownloadTracker(tracker:DownloadTracker|null):void{ activeTracker=tracker; }
export function activeDownloadTracker():DownloadTracker|null{ return activeTracker; }

function isPayloadSidecar(path:string):boolean{
  const key=normalizeAssetKey(path);
  return key==='payload.json'||key.endsWith('/payload.json');
}

export function trackFetchResponse(path:string,response:Response,tracker:DownloadTracker|null=activeDownloadTracker()):Response{
  if(!tracker||!response.ok||!response.body||typeof response.body.getReader!=='function'||typeof ReadableStream!=='function') return response;
  if(isPayloadSidecar(path)) return response;
  const handle=tracker.begin(path,uncompressedContentLength(response));
  const reader=response.body.getReader();
  const stream=new ReadableStream<Uint8Array>({
    async pull(controller){
      try{
        const {done,value}=await reader.read();
        if(done){ handle.finish(); controller.close(); return; }
        handle.advance(value.byteLength);
        controller.enqueue(value);
      }catch(error){
        handle.fail();
        controller.error(error);
      }
    },
    cancel(reason){
      handle.fail();
      return reader.cancel(reason);
    },
  });
  return new Response(stream,{status:response.status,statusText:response.statusText,headers:response.headers});
}

export async function readResponseBytes(response:Response,path:string,tracker:DownloadTracker|null=activeDownloadTracker()):Promise<Uint8Array>{
  if(!tracker||!response.body||typeof response.body.getReader!=='function') return new Uint8Array(await response.arrayBuffer());
  const handle=tracker.begin(path,uncompressedContentLength(response));
  const reader=response.body.getReader();
  const chunks:Uint8Array[]=[];
  let size=0;
  try{
    for(;;){
      const {done,value}=await reader.read();
      if(done) break;
      chunks.push(value);size+=value.byteLength;
      handle.advance(value.byteLength);
    }
  }catch(error){
    handle.fail();
    throw error;
  }
  handle.finish();
  const joined=new Uint8Array(size);
  let offset=0;
  for(const chunk of chunks){ joined.set(chunk,offset);offset+=chunk.byteLength; }
  return joined;
}

interface GltfLikeLoader<Asset> { loadAsync:(url:string)=>Promise<Asset>;parseAsync:(data:ArrayBuffer,path:string)=>Promise<Asset> }

export function createTrackedGltfLoader<Asset>(gltfLoader:GltfLikeLoader<Asset>,fetchImpl?:typeof fetch):GltfLikeLoader<Asset>{
  return {
    async loadAsync(url){
      if(!activeDownloadTracker()) return gltfLoader.loadAsync(url);
      const response=await (fetchImpl||globalThis.fetch)(url);
      if(!response.ok) throw new Error('Model '+url+': HTTP '+response.status);
      const bytes=await readResponseBytes(response,url);
      return gltfLoader.parseAsync(bytes.buffer.slice(bytes.byteOffset,bytes.byteOffset+bytes.byteLength) as ArrayBuffer,url.replace(/[^/]*$/,''));
    },
    parseAsync:(data,path)=>gltfLoader.parseAsync(data,path),
  };
}
