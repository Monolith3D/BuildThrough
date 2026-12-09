import { DATASETS } from './datasets.js';
import { at, must } from './checked.js';
import type { DatasetRow } from './datasets.js';

export const MEMBER_JOIN='+';
export const NAMESPACE_JOIN='::';
export const MEMBER_LIMIT=4;

const PROJECT_RE=/^[a-z0-9][a-z0-9_-]*$/;

export function parseMemberIds(segment:string):string[]|null{
  const raw=String(segment||'').trim();
  if(!raw) return null;
  const ids=raw.split(MEMBER_JOIN);
  if(!ids.length||ids.length>MEMBER_LIMIT) return null;
  const seen=new Set<string>();
  for(const id of ids){
    if(!PROJECT_RE.test(id)||seen.has(id)) return null;
    seen.add(id);
  }
  return ids;
}

export function formatMemberIds(ids:readonly string[]):string{ return ids.join(MEMBER_JOIN); }

export function parseMemberCodes(segment:string,expected:number):string[]|null{
  const raw=String(segment||'').trim();
  if(!raw||!Number.isInteger(expected)||expected<1) return null;
  const codes=raw.split(MEMBER_JOIN);
  if(codes.length!==expected) return null;
  return codes.every(code=>!!code)?codes:null;
}

export function formatMemberCodes(codes:readonly string[]):string{ return codes.join(MEMBER_JOIN); }

export function isComposedSegment(segment:string):boolean{ return String(segment||'').includes(MEMBER_JOIN); }

export function qualifyId(project:string,id:string,owner:string):string{
  return !project||project===owner ? id : project+NAMESPACE_JOIN+id;
}

export function splitQualifiedId(id:string,owner=''):{project:string;id:string}{
  const raw=String(id||'');
  const at=raw.indexOf(NAMESPACE_JOIN);
  if(at<=0) return {project:owner,id:raw};
  return {project:raw.slice(0,at),id:raw.slice(at+NAMESPACE_JOIN.length)};
}

interface CompositionMember {
  id:string;
  ds:DatasetRow;
  role:'owner'|'contributor';
  provides:string[];
  mounts:string[];
}

interface Composition { id:string;owner:string;members:CompositionMember[] }
interface CompositionRefusal { refusal:string;member:string }
export type CompositionResult = {composition:Composition;refusal?:undefined} | (CompositionRefusal&{composition?:undefined});

interface CompositionAvailability {
  available?:(id:string)=>boolean;
  reason?:(id:string)=>string;
}

function capabilities(row:DatasetRow|undefined,field:'provides'|'mounts'):string[]{
  const list=row&&row.compose&&row.compose[field];
  return Array.isArray(list)?list:[];
}

export function resolveComposition(
  ids:readonly string[],
  datasets:Record<string,DatasetRow>=DATASETS,
  availability:CompositionAvailability={}
):CompositionResult{
  if(!ids.length) return {refusal:'names no project',member:''};
  if(ids.length>MEMBER_LIMIT) return {refusal:`names more than ${MEMBER_LIMIT} projects`,member:''};
  const seen=new Set<string>();
  for(const id of ids){
    if(seen.has(id)) return {refusal:'is named twice',member:id};
    seen.add(id);
    if(!datasets[id]) return {refusal:'is not a project in this build',member:id};
    if(availability.available&&!availability.available(id))
      return {refusal:availability.reason?availability.reason(id):'is not available',member:id};
  }
  const row=(id:string)=>must(datasets[id],'dataset '+id);
  if(ids.length===1){
    const only=at(ids,0);
    return {composition:{id:only,owner:only,members:[{id:only,ds:row(only),role:'owner',provides:[],mounts:[]}]}};
  }
  for(const id of ids) if(!row(id).compose) return {refusal:'cannot be composed with other projects',member:id};
  const providers=new Map<string,string[]>();
  ids.forEach(id=>capabilities(row(id),'provides').forEach(name=>{
    providers.set(name,[...(providers.get(name)||[]),id]);
  }));
  for(const id of ids){
    for(const name of capabilities(row(id),'mounts')){
      const offering=(providers.get(name)||[]).filter(other=>other!==id);
      if(!offering.length) return {refusal:`needs ${name}, which nothing in this selection provides`,member:id};
      if(offering.length>1) return {refusal:`needs ${name}, which both ${offering.join(' and ')} provide`,member:id};
    }
  }
  const members:CompositionMember[]=ids.map((id,index)=>({
    id,
    ds:row(id),
    role:index===0?'owner':'contributor',
    provides:capabilities(row(id),'provides'),
    mounts:capabilities(row(id),'mounts')
  }));
  return {composition:{id:formatMemberIds(ids),owner:at(ids,0),members}};
}

export function compositionFallback(ids:readonly string[],availability:CompositionAvailability={}):string{
  const owner=ids[0]||'';
  if(!owner) return '';
  if(availability.available&&!availability.available(owner)) return '';
  return owner;
}
