import { BUILDER_DOCS_STATE, beginBuilderCopyLoad, setBuilderDocs } from './state-builder-docs.js';
import { PROJECT_STATE } from './state-project.js';
import { bundleLacksData, fetchData, staticBundleId } from './data-transport.js';
import { THEME } from './theme.js';

type BuilderCopyField='title'|'intro'|'body'|'note';
export interface BuilderCopyRecord { title?:string;intro?:string;body?:string;note?:string;items?:unknown }
export interface BuilderCopyDocument { version:number;_rev:number;records:Record<string,BuilderCopyRecord> }
export interface BuilderCopyLoadStatus { reason:string;detail:string;source:string;loaded:boolean;blocksSave:boolean }

function builderCopySkeleton():BuilderCopyDocument{
  return {version:1, _rev:0, records:{}};
}

function copyDoc(doc:unknown):BuilderCopyDocument{
  return copyDocValid(doc)
    ? doc
    : builderCopySkeleton();
}

function copyDocValid(doc:unknown):doc is BuilderCopyDocument{
  if(!doc||typeof doc!=='object') return false;
  const candidate=doc as Partial<BuilderCopyDocument>;
  return !!(candidate.records&&typeof candidate.records==='object');
}

function loadMessage(error:unknown){
  return error instanceof Error?error.message:String(error||'unknown error');
}

function setBuilderCopyLoadStatus(status:BuilderCopyLoadStatus|null|undefined){
  setBuilderDocs('_builderCopyLoadStatus', status||{reason:'loaded', detail:'', source:'api', loaded:true, blocksSave:false});
}

function blockedStatus(reason:string, detail:string, source='skeleton'):BuilderCopyLoadStatus{
  return {reason, detail:detail||'', source, loaded:false, blocksSave:true};
}

export async function loadBuilderCopy(){
  const load=beginBuilderCopyLoad(),dataset=PROJECT_STATE.DS;
  const prior=JSON.stringify(BUILDER_DOCS_STATE.BUILDER_COPY);
  let doc:unknown=null;
  let failure='';
  let source='';
  const ds=PROJECT_STATE.DS && PROJECT_STATE.DS.seq ? PROJECT_STATE.DS.seq : '';
  const owns=()=>load.current()&&dataset===PROJECT_STATE.DS&&ds===String(PROJECT_STATE.DS?.seq||'')&&prior===JSON.stringify(BUILDER_DOCS_STATE.BUILDER_COPY);
  if(!staticBundleId()) try{
    const r=await fetch('/load-builder-copy?dataset='+encodeURIComponent(ds), {cache:'no-store'});
    if(r.ok){
      const j:unknown=await r.json();
      if(j&&typeof j==='object'&&'ok' in j&&j.ok&&'doc' in j){ doc=j.doc; source='api'; }
      else failure=String(j&&typeof j==='object'&&'error' in j&&j.error||'load-builder-copy returned not ok');
    } else {
      failure='load-builder-copy HTTP '+r.status;
    }
  }catch(e){ if(owns()) setBuilderDocs('builderCopyLoadError', e); failure=loadMessage(e); }
  if(!owns()) return BUILDER_DOCS_STATE.BUILDER_COPY;
  const staticPath=ds?'variants/_builder_copy/'+encodeURIComponent(ds)+'.json':'';
  if(!doc && staticPath && (failure||staticBundleId()) && !bundleLacksData(staticPath)){
    try{
      const r=await fetchData(staticPath);
      if(r.ok){ doc=await r.json(); source='static'; }
      else if(!failure&&staticBundleId()) failure='builder copy file HTTP '+r.status;
    }catch(e){ if(!failure) failure=loadMessage(e); }
  }
  if(!owns()) return BUILDER_DOCS_STATE.BUILDER_COPY;
  if(doc && !copyDocValid(doc)){
    setBuilderDocs('BUILDER_COPY', builderCopySkeleton());
    setBuilderCopyLoadStatus(blockedStatus('invalid-doc', 'builder copy data had an invalid shape', source||'unknown'));
    return BUILDER_DOCS_STATE.BUILDER_COPY;
  }
  setBuilderDocs('BUILDER_COPY', copyDoc(doc));
  if(doc && source==='api') setBuilderCopyLoadStatus({reason:'loaded', detail:'', source:'api', loaded:true, blocksSave:false});
  else if(doc && source==='static') setBuilderCopyLoadStatus({reason:failure?'static-fallback':'loaded-static', detail:failure, source:'static', loaded:true, blocksSave:false});
  else if(failure) setBuilderCopyLoadStatus(blockedStatus('load-error', failure));
  else setBuilderCopyLoadStatus({reason:'missing-durable', detail:'', source:'skeleton', loaded:false, blocksSave:false});
  return BUILDER_DOCS_STATE.BUILDER_COPY;
}

function builderCopyRecord(id:string):BuilderCopyRecord|null{
  const records=BUILDER_DOCS_STATE.BUILDER_COPY && BUILDER_DOCS_STATE.BUILDER_COPY.records;
  const rec=records && records[id];
  return rec && typeof rec === 'object' ? rec : null;
}

export function copyText(id:string, field:BuilderCopyField, fallback=''){
  const rec=builderCopyRecord(id);
  const v=rec && rec[field];
  return typeof v === 'string' && v.trim() ? v : THEME.copy[id]?.[field] || fallback;
}

export function configOptionCopyId(axisId:string, valueCode:string){
  return 'config.option.'+String(axisId)+'.'+String(valueCode);
}
