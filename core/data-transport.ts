import { at, must } from './checked.js';
import { trackFetchResponse } from './download-progress.js';

export function staticBundleId(doc:Document|undefined=globalThis.document):string|null{
  const value=doc?.documentElement?.dataset?.builderBundle;
  return typeof value==='string'&&/^[a-f0-9]{64}$/.test(value)?value:null;
}

export function builderPage():boolean{
  if(staticBundleId()) return true;
  try{
    return new URLSearchParams(location.search).get('builder')==='1'||/(^|\/)builder\.html$/i.test(location.pathname);
  }catch(_){ return false; }
}

interface RuntimeIdentity { version:1;id:string;files:Record<string,string> }
interface DataIdentity { version:1|2;files:Record<string,string> }

function plainBundlePath(key:string):boolean{
  return !/[\\?#%:]/.test(key)&&!key.split('/').some(part=>!part||part==='.'||part==='..');
}

function hashMap(value:unknown,keyOk:(key:string)=>boolean):value is Record<string,string>{
  return !!value&&typeof value==='object'&&!Array.isArray(value)
    &&Object.entries(value).every(([key,hash])=>keyOk(key)&&typeof hash==='string'&&/^[a-f0-9]{64}$/.test(hash));
}

function isRuntimeIdentity(value:unknown,id:string):value is RuntimeIdentity{
  return !!value&&typeof value==='object'&&'version' in value&&value.version===1&&'id' in value&&value.id===id
    &&'files' in value&&hashMap(value.files,plainBundlePath);
}

function isDataIdentity(value:unknown):value is DataIdentity{
  return !!value&&typeof value==='object'&&'version' in value&&(value.version===1||value.version===2)
    &&'files' in value&&hashMap(value.files,key=>/^variants\/.+\.json$/.test(key)&&plainBundlePath(key));
}

const runtimeIdentities=new WeakMap<Document,RuntimeIdentity>();
function runtimeIdentity():RuntimeIdentity|undefined{
  const doc=globalThis.document, id=doc?.documentElement?.dataset?.builderRuntime;
  if(!staticBundleId()||!id) return undefined;
  let value=runtimeIdentities.get(doc);
  if(!value){
    const source=doc.getElementById?.('builder-runtime-identity')?.textContent;
    const parsed=source?JSON.parse(source):null;
    if(!/^[a-f0-9]{64}$/.test(id)||!isRuntimeIdentity(parsed,id))
      throw new Error('Invalid Builder runtime identity. Reload the current release.');
    value=parsed;runtimeIdentities.set(doc,value);
  }
  return value;
}

export function runtimeResourceURL(path:string):string{
  const value=runtimeIdentity();
  if(!value) return path;
  const end=path.search(/[?#]/), base=end<0?path:path.slice(0,end), suffix=end<0?'':path.slice(end);
  const logical=base.replace(/^\.\//,'').replace(/^\/(?!\/)/,'');
  return Object.prototype.hasOwnProperty.call(value.files,logical)?'./_runtime/'+value.id+'/'+logical+suffix:path;
}

const dataIdentities=new WeakMap<Document,DataIdentity>();
function dataIdentity():DataIdentity|undefined{
  if(!staticBundleId()) return undefined;
  const doc=globalThis.document;
  let cached=dataIdentities.get(doc);
  if(!cached){
    const source=doc.getElementById?.('builder-data-identity')?.textContent;
    if(!source) return undefined;
    const identity=JSON.parse(source);
    if(!isDataIdentity(identity)) throw new Error('Invalid Builder data identity. Reload the current release.');
    cached=identity;
    dataIdentities.set(doc,cached);
  }
  return cached;
}
function dataHash(path:string):string|undefined{
  const hashes=dataIdentity()?.files;
  if(!hashes) return undefined;
  const key=at(path.split(/[?#]/,1),0).replace(/^\.\//,'');
  return Object.prototype.hasOwnProperty.call(hashes,key)?hashes[key]:undefined;
}

const absentFileLists=new WeakMap<Document,ReadonlySet<string>>();
function absentFiles():ReadonlySet<string>|undefined{
  if(staticBundleId()) return undefined;
  const doc=globalThis.document;
  if(!doc||typeof doc.getElementById!=='function') return undefined;
  let cached=absentFileLists.get(doc);
  if(!cached){
    const source=doc.getElementById('builder-absent-files')?.textContent;
    if(!source) return undefined;
    try{
      const parsed:unknown=JSON.parse(source);
      if(!parsed||typeof parsed!=='object'||Array.isArray(parsed)||!('version' in parsed)||parsed.version!==1||!('files' in parsed)||!Array.isArray(parsed.files)) return undefined;
      cached=new Set(parsed.files.filter((entry):entry is string=>typeof entry==='string'&&plainBundlePath(entry)));
      absentFileLists.set(doc,cached);
    }catch(_){ return undefined; }
  }
  return cached;
}

export function bundleLacksData(path:string):boolean{
  const key=at(path.split(/[?#]/,1),0).replace(/^\.\//,'').replace(/^\/(?!\/)/,'');
  if(staticBundleId()){
    if(key.endsWith('.json')){
      const hashes=dataIdentity()?.files;
      return hashes ? !Object.prototype.hasOwnProperty.call(hashes,key) : false;
    }
    const runtime=runtimeIdentity()?.files;
    return runtime ? !Object.prototype.hasOwnProperty.call(runtime,key) : false;
  }
  const absent=absentFiles();
  return absent ? absent.has(key) : false;
}

export function dataResourceURL(path:string):string{
  const runtime=runtimeResourceURL(path);
  if(runtime!==path) return runtime;
  const digest=dataHash(path);
  if(digest&&dataIdentity()?.version===2){
    const end=path.search(/[?#]/), base=end<0?path:path.slice(0,end), suffix=end<0?'':path.slice(end);
    return base.slice(0,-5)+'.'+digest+'.json'+suffix;
  }
  const id=digest||staticBundleId();
  if(!id) return path;
  const hashAt=path.indexOf('#'), base=hashAt<0?path:path.slice(0,hashAt), fragment=hashAt<0?'':path.slice(hashAt);
  return base+(base.includes('?')?'&':'?')+'v='+id+fragment;
}

export function fetchData(path:string,fetchImpl:typeof fetch=globalThis.fetch):Promise<Response>{
  const hash=dataHash(path);
  const integrity=hash?'sha256-'+btoa(String.fromCharCode(...must(hash.match(/../g),'data hash bytes').map(byte=>parseInt(byte,16)))):undefined;
  return fetchImpl(dataResourceURL(path),{cache:staticBundleId()?'default':'no-store',...(integrity?{integrity}:{})})
    .then(response=>trackFetchResponse(path,response))
    .catch((error: unknown)=>{
      if(hash&&(error as Error|null|undefined)?.name!=='AbortError') throw new Error('Builder data could not be loaded or verified. Reload the current release.');
      throw error;
    });
}

const sourceHashes=new WeakMap<object,Promise<string|null>>();
export async function readJsonSnapshot(response:Response):Promise<unknown>{
  const hash=globalThis.crypto?.subtle&&typeof response.clone==='function'
    ? response.clone().arrayBuffer().then(bytes=>crypto.subtle.digest('SHA-256',bytes))
      .then(bytes=>Array.from(new Uint8Array(bytes),b=>b.toString(16).padStart(2,'0')).join('')).catch(()=>null)
    : Promise.resolve(null);
  const value:unknown=await response.json();
  if(value&&typeof value==='object') sourceHashes.set(value,hash);
  return value;
}

export function jsonSourceHash(value:unknown):Promise<string|null>{
  return value&&typeof value==='object' ? sourceHashes.get(value)||Promise.resolve(null) : Promise.resolve(null);
}

export function setJsonSourceHash(value:unknown,hash:unknown):void{
  if(value&&typeof value==='object'&&typeof hash==='string'&&/^[a-f0-9]{64}$/.test(hash))
    sourceHashes.set(value,Promise.resolve(hash));
}

export function copyJsonSourceHash(source:object,target:object):void{
  const hash=sourceHashes.get(source);
  if(hash) sourceHashes.set(target,hash);
}
