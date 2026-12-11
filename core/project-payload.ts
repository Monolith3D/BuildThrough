import { bundleLacksData, fetchData } from './data-transport.js';

const PROJECT_PAYLOAD_NAME='payload.json';
const PROJECT_PAYLOAD_FORMAT='monolith-project-payload-v1';

export interface ProjectPayloadAsset { path:string;bytes:number }
export interface ProjectPayload { dataset:string;bytes:number;probe:string[];assets:ProjectPayloadAsset[] }

export function payloadUrl(base:string):string{
  const root=String(base||'').replace(/\/?$/, '/');
  return root+PROJECT_PAYLOAD_NAME;
}

function payloadAsset(value:unknown):ProjectPayloadAsset|null{
  if(!value||typeof value!=='object'||Array.isArray(value)) return null;
  const row=value as Record<string,unknown>;
  const bytes=Number(row.bytes);
  if(typeof row.path!=='string'||!row.path||!Number.isInteger(bytes)||bytes<0) return null;
  return {path:row.path, bytes};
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
  const assets=Array.isArray(doc.assets)
    ? doc.assets.map(payloadAsset).filter((entry):entry is ProjectPayloadAsset=>!!entry)
    : [];
  return {dataset:typeof doc.dataset==='string'?doc.dataset:'', bytes:Math.floor(bytes), probe, assets};
}

export async function fetchProjectPayload(
  base:string,
  fetchImpl:typeof fetch|null=typeof fetch==='function'?fetch:null,
):Promise<ProjectPayload|null>{
  if(!base||!fetchImpl) return null;
  try{
    if(bundleLacksData(payloadUrl(base))) return null;
    const response=await fetchData(payloadUrl(base), fetchImpl);
    if(!response||!response.ok) return null;
    return normalizePayload(await response.json());
  }catch(_error){
    return null;
  }
}
