import { staticBundleId } from './data-transport.js';
import { loadResponse } from './save-response.js';

export interface SourceRevisions { project:number|null;sequence:number|null }
interface RevisionDocument { sourceRevision?:unknown;_rev?:unknown }
interface FreshnessOptions {
  window?:Window;document?:Document;dataset?:string;baseline?:SourceRevisions|(()=>SourceRevisions);
  reload?:()=>void;fetch?:typeof globalThis.fetch;
}

function revision(value:unknown){
  return typeof value==='number'&&Number.isInteger(value)&&value>=0 ? value : null;
}

export function builderSourceRevisions(projectDocument:RevisionDocument|null|undefined,sequenceDocument:RevisionDocument|null|undefined):SourceRevisions{
  return {
    project:revision(projectDocument&&projectDocument.sourceRevision),
    sequence:revision(sequenceDocument&&sequenceDocument._rev)
  };
}

export function builderSourcesChanged(baseline:SourceRevisions|null|undefined,next:SourceRevisions|null|undefined){
  if(!baseline||!next) return false;
  return (['project','sequence'] as const).some(field=>baseline[field]!=null&&next[field]!=null&&baseline[field]!==next[field]);
}

async function jsonDocument(response:Response|null|undefined):Promise<RevisionDocument|null>{
  if(!response||!response.ok) return null;
  const payload=loadResponse(await response.json());
  return payload.ok&&payload.doc&&typeof payload.doc==='object' ? payload.doc : null;
}

function completeRevisions(revisions:SourceRevisions|null){
  return revisions&&revisions.project!=null&&revisions.sequence!=null ? revisions : null;
}

export async function fetchBuilderSourceRevisions(dataset:unknown,fetchImpl:typeof globalThis.fetch=globalThis.fetch){
  if(typeof fetchImpl!=='function'||!dataset) return null;
  const encoded=encodeURIComponent(String(dataset));
  try{
    const response=await fetchImpl('/source-revisions?dataset='+encoded,{cache:'no-store'});
    const document=await jsonDocument(response) as SourceRevisions|null;
    const revisions=completeRevisions(document&&{project:revision(document.project),sequence:revision(document.sequence)});
    if(revisions) return revisions;
  }catch(_){
  }
  try{
    const [projectResponse,sequenceResponse]=await Promise.all([
      fetchImpl('/load-builder-project?dataset='+encoded,{cache:'no-store'}),
      fetchImpl('/load-sequence?dataset='+encoded,{cache:'no-store'})
    ]);
    const [projectDocument,sequenceDocument]=await Promise.all([
      jsonDocument(projectResponse),
      jsonDocument(sequenceResponse)
    ]);
    return completeRevisions(builderSourceRevisions(projectDocument,sequenceDocument));
  }catch(_){
    return null;
  }
}

export function installBuilderFreshnessGuard(options:FreshnessOptions={}){
  const win=options.window||globalThis.window;
  const document=options.document||globalThis.document;
  const bundleId=staticBundleId(document);
  const dataset=String(options.dataset||'');
  const baselineOption=options.baseline;
  const baseline:()=>SourceRevisions|undefined=typeof baselineOption==='function' ? baselineOption : ()=>baselineOption;
  const reload=typeof options.reload==='function' ? options.reload : ()=>win.location.reload();
  let checking=false,reloading=false;
  const check=async()=>{
    if(checking||reloading||(!dataset&&!bundleId)||(document&&document.visibilityState==='hidden')) return false;
    checking=true;
    try{
      const fetchImpl=options.fetch||globalThis.fetch;
      let changed=false;
      if(bundleId){
        try{
          const response=await fetchImpl('builder-version.json',{cache:'no-store'});
          const next=response.ok ? await response.json() : null;
          const nextId=next&&typeof next==='object'&&'bundleId' in next ? next.bundleId : undefined;
          changed=typeof nextId==='string'&&/^[a-f0-9]{64}$/.test(nextId)&&nextId!==bundleId;
        }catch(_){}
      } else {
        const next=await fetchBuilderSourceRevisions(dataset,fetchImpl);
        changed=!!next&&builderSourcesChanged(baseline(),next);
      }
      if(changed){
        reloading=true;
        reload();
        return true;
      }
      return false;
    }finally{
      checking=false;
    }
  };
  const onVisibility=()=>{ if(!document||document.visibilityState==='visible') void check(); };
  const onFocus=()=>{ void check(); };
  if(win&&win.addEventListener) win.addEventListener('focus',onFocus);
  if(document&&document.addEventListener) document.addEventListener('visibilitychange',onVisibility);
  return {
    check,
    dispose(){
      if(win&&win.removeEventListener) win.removeEventListener('focus',onFocus);
      if(document&&document.removeEventListener) document.removeEventListener('visibilitychange',onVisibility);
    }
  };
}
