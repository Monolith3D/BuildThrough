import { SEQUENCE_FORMAT, SEQUENCE_VERSION, validateStageTimelineSequence } from './stage-timeline.js';
import type { TimelineSequence } from './stage-timeline.js';
import { staticBundleId, fetchData, readJsonSnapshot, setJsonSourceHash } from './data-transport.js';
import { loadResponse } from './save-response.js';

export interface SequenceDocument { version:number;_rev:number;graphRev?:number;format:string;dataset?:string;seq:TimelineSequence }

export function defaultSEQ({authoritative=false}:{authoritative?:boolean}={}):TimelineSequence{
  return { subassembly:'Manual', unit:'mm',
    ...(authoritative?{authority:{version:1 as const,authoring:'sequence' as const}}:{}),
    steps:[],
    groups:[],
    roleGroup:{},
    faceGroups:{format:'monolith-face-groups-v1',groups:{}}
  };
}

export function migrateGroups(s:TimelineSequence){
  if(!Array.isArray(s.groups)) s.groups=[];
  if(!s.roleGroup||typeof s.roleGroup!=='object') s.roleGroup={};
}

const SEQUENCE_ROOT_FIELD_MAP:{[K in keyof Required<SequenceDocument>]:true} = {
  version:true, _rev:true, graphRev:true, format:true, dataset:true, seq:true,
};
const SEQUENCE_ROOT_FIELDS:readonly string[] = Object.keys(SEQUENCE_ROOT_FIELD_MAP);
const SEQUENCE_ROOT_FIELD_SET:ReadonlySet<string> = new Set(SEQUENCE_ROOT_FIELDS);
function errorMessage(e:unknown){ return e instanceof Error?e.message:String(e||'unknown error'); }

export function sequenceDocProblems(doc:unknown):string[]{
  if(!(doc&&typeof doc==='object'&&!Array.isArray(doc))) return ['sequence doc must be an object'];
  const record=doc as Record<string,unknown>;
  if(!(record.seq&&typeof record.seq==='object'&&!Array.isArray(record.seq)&&Array.isArray((record.seq as {steps?:unknown}).steps)))
    return ['sequence doc seq must be an object with a steps array'];
  const isV2=record.version===SEQUENCE_VERSION||record.format===SEQUENCE_FORMAT;
  if(!isV2) return [];
  const problems:string[]=[];
  if(record.version!==SEQUENCE_VERSION) problems.push('sequence doc version must be '+SEQUENCE_VERSION);
  if(record.format!==SEQUENCE_FORMAT) problems.push('sequence doc format must be '+SEQUENCE_FORMAT);
  if(!(Number.isInteger(record._rev)&&typeof record._rev==='number'&&record._rev>=0)) problems.push('sequence doc _rev must be a non-negative integer');
  if('dataset' in record&&typeof record.dataset!=='string') problems.push('sequence doc dataset must be a string');
  if('graphRev' in record&&!(Number.isInteger(record.graphRev)&&typeof record.graphRev==='number'&&record.graphRev>=0)) problems.push('sequence doc graphRev must be a non-negative integer');
  const unknown=Object.keys(record).filter(field=>!SEQUENCE_ROOT_FIELD_SET.has(field)).sort();
  if(unknown.length) problems.push('sequence doc has unsupported fields '+unknown.join(', '));
  try{
    problems.push(...validateStageTimelineSequence(record.seq));
  }catch(error){
    problems.push('sequence doc timeline validation could not complete: '+errorMessage(error));
  }
  return problems;
}

export function sequenceDocValid(doc:unknown):doc is SequenceDocument{
  return sequenceDocProblems(doc).length===0;
}

interface FetchSequenceOptions {
  signal?:AbortSignal;
  captureIdentity?:boolean;
  surface?:'builder';
}

export async function fetchSequenceDoc(dataset:unknown, options:FetchSequenceOptions={}){
  const ds=String(dataset||'');
  const surface=options.surface==='builder'?'&surface=builder':'';
  let doc=null, failure='', staticFallback=false;
  if(!staticBundleId()) try{
    const r=await fetch('/load-sequence?dataset='+encodeURIComponent(ds)+surface, {cache:'no-store',...(options.signal?{signal:options.signal}:{})});
    if(r.ok){
      const j=loadResponse(await r.json());
      if(j.ok){ doc=j.doc; if(options.captureIdentity) setJsonSourceHash(doc,j.sourceHash); }
      else failure=j.error||'load-sequence returned not ok';
    } else {
      failure='load-sequence HTTP '+r.status;
    }
  }catch(e){
    failure=errorMessage(e)||'load-sequence failed';
  }
  if(!doc && !options.signal?.aborted && (failure||staticBundleId()) && ds){
    try{
      const rs=await fetchData('variants/_sequence/'+encodeURIComponent(ds)+'.json',options.signal
        ? (path,init)=>fetch(path,{...init,signal:options.signal||null}) : globalThis.fetch);
      if(rs.ok){
        const sd=options.captureIdentity?await readJsonSnapshot(rs):await rs.json();
        if(sd){ doc=sd; failure=''; staticFallback=true; }
      } else if(!failure) failure='sequence file HTTP '+rs.status;
    }catch(e){ if(!failure) failure=errorMessage(e); }
  }
  return {doc, failure, staticFallback};
}
