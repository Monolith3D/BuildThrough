import { runtimeResourceURL } from './data-transport.js';
import { fetchData } from './data-transport.js';

const PROJECT_PAYLOAD_NAME='payload.json';
const PROJECT_PAYLOAD_FORMAT='monolith-project-payload-v1';

export const PAYLOAD_DIALOG_MIN_BYTES=8*1024*1024;

const SESSION_KEY='monolith_builder_payload_ok';

interface ProjectPayload { dataset:string;bytes:number;probe:string[] }

export function payloadUrl(base:string):string{
  const root=String(base||'').replace(/\/?$/, '/');
  return root+PROJECT_PAYLOAD_NAME;
}

export function normalizePayload(value:unknown):ProjectPayload|null{
  if(!value||typeof value!=='object'||Array.isArray(value)) return null;
  const doc=value as Record<string,unknown>;
  if(doc.format!==PROJECT_PAYLOAD_FORMAT) return null;
  const bytes=Number(doc.bytes);
  if(!Number.isFinite(bytes)||bytes<=0) return null;
  const probe=Array.isArray(doc.probe)
    ? doc.probe.filter((entry):entry is string=>typeof entry==='string'&&!!entry)
    : [];
  return {dataset:typeof doc.dataset==='string'?doc.dataset:'', bytes:Math.floor(bytes), probe};
}

export function payloadWorthAsking(payload:ProjectPayload|null, minBytes:number=PAYLOAD_DIALOG_MIN_BYTES):boolean{
  return !!payload&&payload.bytes>=minBytes;
}

export async function fetchProjectPayload(
  base:string,
  fetchImpl:typeof fetch|null=typeof fetch==='function'?fetch:null,
):Promise<ProjectPayload|null>{
  if(!base||!fetchImpl) return null;
  try{
    const response=await fetchData(payloadUrl(base), fetchImpl);
    if(!response||!response.ok) return null;
    return normalizePayload(await response.json());
  }catch(_error){
    return null;
  }
}

export async function payloadCached(
  probe:readonly string[],
  fetchImpl:typeof fetch|null=typeof fetch==='function'?fetch:null,
):Promise<boolean>{
  if(!fetchImpl||!Array.isArray(probe)||!probe.length) return false;
  for(const path of probe as readonly string[]){
    try{
      const response=await fetchImpl(runtimeResourceURL(path), {cache:'only-if-cached', mode:'same-origin'});
      if(!response||!response.ok) return false;
    }catch(_error){
      return false;
    }
  }
  return true;
}

type SessionStore = Pick<Storage, 'getItem'|'setItem'>;

function sessionStore(store?:SessionStore|null):SessionStore|null{
  if(store!==undefined) return store;
  try{ return typeof sessionStorage!=='undefined'?sessionStorage:null; }catch(_error){ return null; }
}

function acceptedSet(store:SessionStore|null):Set<string>{
  if(!store) return new Set();
  try{
    const raw=store.getItem(SESSION_KEY);
    const parsed=raw?JSON.parse(raw):null;
    return new Set(Array.isArray(parsed)?parsed.filter(entry=>typeof entry==='string'):[]);
  }catch(_error){
    return new Set();
  }
}

export function payloadAccepted(dataset:string, store?:SessionStore|null):boolean{
  if(!dataset) return false;
  return acceptedSet(sessionStore(store)).has(dataset);
}

export function markPayloadAccepted(dataset:string, store?:SessionStore|null):void{
  if(!dataset) return;
  const resolved=sessionStore(store);
  if(!resolved) return;
  const accepted=acceptedSet(resolved);
  if(accepted.has(dataset)) return;
  accepted.add(dataset);
  try{ resolved.setItem(SESSION_KEY, JSON.stringify([...accepted])); }catch(_error){}
}

interface PayloadPromptDeps {
  base:string;dataset:string;
  fetchImpl?:typeof fetch|null;
  store?:SessionStore|null;
  minBytes?:number;
}

export async function payloadPrompt(deps:PayloadPromptDeps):Promise<ProjectPayload|null>{
  const {base, dataset}=deps;
  if(dataset&&payloadAccepted(dataset, deps.store)) return null;
  const payload=await fetchProjectPayload(base, deps.fetchImpl);
  if(!payload||!payloadWorthAsking(payload, deps.minBytes)) return null;
  if(await payloadCached(payload.probe, deps.fetchImpl)) return null;
  return payload;
}
