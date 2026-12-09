import { BUILDER_DOCS_STATE, setBuilderDocs } from './state-builder-docs.js';
import { beginAuthoredLoad, setAuthored, type AuthoredDocument } from './state-authored.js';
import { PROJECT_STATE, projectLease } from './state-project.js';
import { staticBundleId, fetchData } from './data-transport.js';
import { loadResponse } from './save-response.js';
import type { PhaseDocument } from './phase-surfaces.js';

const PROJECT_FIELDS=['geometryRoles','geometryMeta','geometryAppearances','phases'];

export interface BuilderProjectDocument {
  version:1;
  dataset?:string;
  sourceRevision:number;
  geometryRoles:AuthoredDocument['geometryRoles'];
  geometryMeta:NonNullable<AuthoredDocument['geometryMeta']>;
  geometryAppearances:NonNullable<AuthoredDocument['geometryAppearances']>;
  phases:PhaseDocument;
}

function errorText(error:unknown):string {
  return error instanceof Error ? error.message : String(error || '');
}

export function builderProjectDocValid(document:unknown):document is BuilderProjectDocument{
  if(!document||typeof document!=='object'||Array.isArray(document)) return false;
  const record=document as Record<string,unknown>;
  if(record.version!==1) return false;
  const allowed=new Set(['version','dataset','sourceRevision',...PROJECT_FIELDS]);
  if(Object.keys(record).some(field=>!allowed.has(field))) return false;
  if(!Number.isInteger(record.sourceRevision)||typeof record.sourceRevision!=='number'||record.sourceRevision<0) return false;
  return PROJECT_FIELDS.every(field=>record[field]&&typeof record[field]==='object'&&!Array.isArray(record[field]));
}

function builderAuthoredState(document:BuilderProjectDocument):AuthoredDocument{
  return {
    v:1,_rev:0,steps:{},groups:{},roleGroup:{},deletedKeys:{},inserts:[],_insSeq:0,
    geometryRoles:{...document.geometryRoles},
    geometryMeta:{...document.geometryMeta},
    geometryAppearances:{...document.geometryAppearances},
    phases:{...document.phases}
  };
}

export async function loadBuilderProject(){
  const dataset=PROJECT_STATE.DS&&PROJECT_STATE.DS.seq||'';
  if(!dataset) throw new Error('Builder project dataset is missing');
  const project=projectLease(), load=beginAuthoredLoad();
  let document:unknown=null;
  let failure='';
  let staticFallback=false;
  if(!staticBundleId()) try{
    const response=await fetch('/load-builder-project?dataset='+encodeURIComponent(dataset), {cache:'no-store'});
    if(response.ok){
      const payload=loadResponse(await response.json());
      if(payload.ok) document=payload.doc;
      else failure=payload.error||'load-builder-project returned not ok';
    } else failure='load-builder-project HTTP '+response.status;
  }catch(error){ failure=errorText(error)||'Builder project metadata failed to load'; }
  if(!builderProjectDocValid(document)){
    try{
      const response=await fetchData('variants/_builder_project/'+encodeURIComponent(dataset)+'.json');
      if(response.ok){
        const staticDocument=await response.json();
        if(builderProjectDocValid(staticDocument)){
          document=staticDocument;
          failure='';
          staticFallback=true;
        }
      }
    }catch(error){ if(!failure) failure=errorText(error); }
  }
  if(!builderProjectDocValid(document)){
    throw new Error('Builder project metadata unavailable: '+(failure||'document is missing or invalid'));
  }
  if(!project.current()||!load.current()) return document;
  if(staticFallback) setBuilderDocs('_builderProjectStaticFallback', true);
  setBuilderDocs('BUILDER_PROJECT', document);
  setAuthored('AUTHORED', builderAuthoredState(document));
  if(typeof globalThis.document!=='undefined') globalThis.document.documentElement.dataset.builderProject=BUILDER_DOCS_STATE._builderProjectStaticFallback?'static':'api';
  return document;
}
