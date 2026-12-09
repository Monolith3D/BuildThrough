// Headless tests for how the Builder reads a model the packager split to fit the host's per-file
// limit (core/boot.ts loadProjectModel, pipeline/package_builder_deploy.ts addressGeometry).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';

import { must } from './checked.js';

globalThis.location=({search:'?builder=1',pathname:'/builder.html'}) as unknown as Location;
const { loadMeshLibrary, loadProjectModel, projectModelLoader }=await import('./boot.js');

interface Asset { scene:import('three').Object3D }
/** Bytes served by path, as the static host would, with every request recorded. */
function host(files:Record<string,Uint8Array>){
  const requests:string[]=[];
  globalThis.fetch=(async (input:unknown)=>{
    const path=String(input);requests.push(path);
    const bytes=files[path];
    if(!bytes) return {ok:false,status:404,arrayBuffer:async()=>new ArrayBuffer(0),json:async()=>null};
    return {ok:true,status:200,arrayBuffer:async()=>bytes.slice().buffer,json:async()=>JSON.parse(Buffer.from(bytes).toString('utf8')) as unknown};
  }) as unknown as typeof globalThis.fetch;
  return requests;
}
/** Split as the packager does: equal chunks, the last one shorter. */
function split(bytes:Uint8Array,count:number):Uint8Array[]{
  const size=Math.ceil(bytes.length/count);
  return Array.from({length:count},(_,index)=>bytes.subarray(index*size,Math.min(bytes.length,(index+1)*size)));
}
const address=(stem:string,chunk:Uint8Array)=>`${stem}.${createHash('sha256').update(chunk).digest('hex')}.glb`;

test('a split model is fetched chunk by chunk and parsed as the joined bytes', async ()=>{
  const model=new Uint8Array(Array.from({length:1000},(_,index)=>index%251));
  const chunks=split(model,3);
  const stem='variants/projects/sample/preview';
  const names=chunks.map(chunk=>address(stem,chunk));
  const requests=host(Object.fromEntries(names.map((name,index)=>[name,must(chunks[index],'chunk')])));
  let parsed:Uint8Array|null=null,parsedPath='';
  const loaded:string[]=[];
  const loader={
    loadAsync:async (path:string):Promise<Asset>=>{loaded.push(path);return {scene:{} as import('three').Object3D};},
    parseAsync:async (data:ArrayBuffer,path:string):Promise<Asset>=>{parsed=new Uint8Array(data);parsedPath=path;return {scene:{} as import('three').Object3D};}
  };
  const ds={modelChunks:{[stem+'.glb']:names}};
  await loadProjectModel(loader,ds,stem+'.glb');
  assert.deepEqual(requests,names,'every chunk, in order, and never the unsplit path');
  assert.deepEqual(loaded,[],'a split model is not loaded by its own name');
  assert.ok(parsed&&Buffer.from(parsed).equals(Buffer.from(model)),'joined, the chunks are the model byte for byte');
  assert.equal(parsedPath,'variants/projects/sample/','relative resources resolve beside the model');
  // The same path through the loader boot hands to the project's model readers.
  parsed=null;requests.length=0;
  await projectModelLoader(loader,ds).loadAsync('./'+stem+'.glb');
  assert.deepEqual(requests,names);
  assert.ok(parsed&&Buffer.from(parsed).equals(Buffer.from(model)));
  // A model the packager did not split is the one file at its own path, as before.
  requests.length=0;
  await projectModelLoader(loader,ds).loadAsync('variants/projects/sample/hardware.glb');
  await loadProjectModel(loader,{},stem+'.glb');
  assert.deepEqual(loaded,['variants/projects/sample/hardware.glb',stem+'.glb']);
  assert.deepEqual(requests,[]);
  // A missing chunk fails the load and names the chunk.
  host({});
  await assert.rejects(loadProjectModel(loader,ds,stem+'.glb'),{message:`model part ${must(names[0],'first chunk')}: HTTP 404`});
});

test('a mesh library still joins its listed chunks the same way', async ()=>{
  const library=new Uint8Array(Array.from({length:600},(_,index)=>(index*7)%256));
  const chunks=split(library,2);
  const names=chunks.map(chunk=>address('variants/projects/sample/shared',chunk));
  host(Object.fromEntries(names.map((name,index)=>[name,must(chunks[index],'chunk')])));
  let parsed:Uint8Array|null=null;
  const loader={loadAsync:async ():Promise<Asset>=>{throw new Error('a split library is not loaded whole');},
    parseAsync:async (data:ArrayBuffer):Promise<Asset>=>{parsed=new Uint8Array(data);return {scene:{} as import('three').Object3D};}};
  await loadMeshLibrary(loader,{lib:must(names[0],'lib'),libParts:names.slice(1)});
  assert.ok(parsed&&Buffer.from(parsed).equals(Buffer.from(library)));
  host({});
  await assert.rejects(loadMeshLibrary(loader,{lib:must(names[0],'lib'),libParts:names.slice(1)}),{message:`mesh library part ${must(names[0],'lib')}: HTTP 404`});
  await assert.rejects(loadMeshLibrary({loadAsync:loader.loadAsync},{lib:'a.glb',libParts:['b.glb']}),{message:'this loader cannot read a chunked mesh library'});
});
