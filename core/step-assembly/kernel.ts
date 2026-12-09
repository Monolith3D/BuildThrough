export const KERNEL_PACKAGE='replicad-opencascadejs';
export const KERNEL_VERSION='1.1.0';
export const KERNEL_BASE='https://cdn.jsdelivr.net/npm/replicad-opencascadejs@1.1.0/dist/';
export const KERNEL_WASM=KERNEL_BASE+'replicad_single.wasm';
export const KERNEL_WASM_BYTES=22980267;

import type { OpenCascade } from './occt-types.js';

export type Oc=OpenCascade;

export interface KernelTimings { fetchMs:number;initMs:number;totalMs:number;fromCache:boolean;wasmBytes:number }
export interface KernelProgress { phase:'kernel';loaded:number;total:number }
export interface KernelOptions {
  moduleUrl?:string;
  wasmBinary?:Uint8Array;
  onProgress?:(progress:KernelProgress)=>void;
}

const KERNEL_CACHE='monolith-step-kernel-v1';

function cacheStorage():CacheStorage|null{
  try{ return typeof caches!=='undefined'?caches:null; }catch(_){ return null; }
}

async function readWithProgress(response:Response,onProgress?:(progress:KernelProgress)=>void):Promise<Uint8Array>{
  if(!response.body||!onProgress) return new Uint8Array(await response.arrayBuffer());
  const reader=response.body.getReader(),chunks:Uint8Array[]=[];
  let loaded=0;
  for(;;){
    const {done,value}=await reader.read();
    if(done) break;
    chunks.push(value);loaded+=value.length;
    onProgress({phase:'kernel',loaded,total:Math.max(loaded,KERNEL_WASM_BYTES)});
  }
  const out=new Uint8Array(loaded);
  let at=0;
  for(const chunk of chunks){ out.set(chunk,at);at+=chunk.length; }
  return out;
}

export async function kernelWasm(onProgress?:(progress:KernelProgress)=>void):Promise<{bytes:Uint8Array;fromCache:boolean}>{
  const store=cacheStorage();
  const cache=store?await store.open(KERNEL_CACHE).catch(()=>null):null;
  const hit=cache?await cache.match(KERNEL_WASM).catch(()=>undefined):undefined;
  if(hit){
    const bytes=new Uint8Array(await hit.arrayBuffer());
    onProgress?.({phase:'kernel',loaded:bytes.length,total:bytes.length});
    return {bytes,fromCache:true};
  }
  const response=await fetch(KERNEL_WASM);
  if(!response.ok) throw new Error('The geometry kernel could not be downloaded (HTTP '+response.status+').');
  const bytes=await readWithProgress(response,onProgress);
  if(cache) await cache.put(KERNEL_WASM,new Response(bytes.slice().buffer,{headers:{'Content-Type':'application/wasm'}})).catch(()=>undefined);
  return {bytes,fromCache:false};
}

type KernelFactory=(options:{locateFile?:(file:string)=>string;print?:(text:string)=>void;printErr?:(text:string)=>void;
  instantiateWasm?:(imports:WebAssembly.Imports,done:(instance:WebAssembly.Instance,module:WebAssembly.Module)=>void)=>object})=>Promise<Oc>;

export interface CompiledKernel { module:WebAssembly.Module;factory:KernelFactory;timings:KernelTimings }

export async function compileKernel(options:KernelOptions={}):Promise<CompiledKernel>{
  const now=()=>performance.now();
  const t0=now();
  let wasm=options.wasmBinary,fromCache=false;
  if(!wasm){ const got=await kernelWasm(options.onProgress);wasm=got.bytes;fromCache=got.fromCache; }
  const t1=now();
  const compile=WebAssembly.compile(wasm.slice().buffer).catch(async (error:unknown)=>{
    if(fromCache){ const store=cacheStorage();const cache=store?await store.open(KERNEL_CACHE).catch(()=>null):null;await cache?.delete(KERNEL_WASM).catch(()=>undefined); }
    throw error;
  });
  const [imported,module]=await Promise.all([
    options.moduleUrl
      ? import(options.moduleUrl)
      : import('https://cdn.jsdelivr.net/npm/replicad-opencascadejs@1.1.0/dist/replicad_single.js'),
    compile
  ]) as [{default:KernelFactory},WebAssembly.Module];
  const t2=now();
  return {module,factory:imported.default,
    timings:{fetchMs:Math.round(t1-t0),initMs:Math.round(t2-t1),totalMs:Math.round(t2-t0),fromCache,wasmBytes:wasm.length}};
}

export async function instantiateKernel(compiled:CompiledKernel):Promise<{oc:Oc;initMs:number}>{
  const t0=performance.now();
  let failInstantiate:(error:unknown)=>void=()=>{};
  const instantiateFailed=new Promise<never>((_resolve,reject)=>{ failInstantiate=reject; });
  const factoryRun=Promise.resolve().then(()=>compiled.factory({locateFile:file=>KERNEL_BASE+file,print:()=>undefined,printErr:()=>undefined,
    instantiateWasm:(imports,done)=>{
      try{
        WebAssembly.instantiate(compiled.module,imports).then(instance=>done(instance,compiled.module),failInstantiate);
      }catch(error){ failInstantiate(error); }
      return {};
    }}));
  factoryRun.catch(()=>undefined);
  const oc=await Promise.race([factoryRun,instantiateFailed]);
  return {oc,initMs:Math.round(performance.now()-t0)};
}

export function kernelHeapBytes(oc:Oc):number{
  const memory=oc?.wasmMemory as WebAssembly.Memory|undefined;
  return memory?memory.buffer.byteLength:0;
}
