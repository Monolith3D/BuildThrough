import { PLAYER_STATE } from './state-player.js';
import { AUTHORED_STATE } from './state-authored.js';
import { MATRIX_STATE } from './state-matrix.js';
import { SEQUENCE_STATE } from './state-sequence.js';
import { MODEL_STATE } from './state-model.js';
import { PROJECT_STATE } from './state-project.js';
import { at, must } from './checked.js';
import { BUNDLE_VERSION, PROGRESS_STORAGE, PROG_KEY, PROG_V, isBuilderDeploy } from './progress-constants.js';
import { routeConfigCode } from './builder-route.js';
import { isPhaseName } from './primitives.js';
import { timelineVisible } from './stage-timeline.js';
import { consumerPreviewVariant, stepAffectsVariant } from './sequence.js';
import { cfgCode } from './util.js';
import { singleBuildMatrix } from './build-lanes.js';
import type { TimelineStep,TimelineSequence } from './stage-timeline.js';
import type { BuildSpec } from './build-resolve.js';
import type { BuilderRegistryEntry } from './state.js';

interface ProgressGroupNode { n:number|null;r:number;fp?:string|undefined }
interface ProgressBuild { tot:number|null;ts:number;groups:Record<string,ProgressGroupNode> }
interface ProgressStore { v:number;builds:Record<string,ProgressBuild> }
interface LiveGroup { n:number;fp:string }
interface LiveEntry { s:TimelineStep;i:number }
interface LiveTopology { seq:TimelineSequence|null;registry:Map<string,BuilderRegistryEntry>|null;build:BuildSpec|null;key:string;entries:LiveEntry[];groups:Record<string,LiveGroup> }

function cfgCodeForProgress(){ try{ return cfgCode() || ''; }catch(_){ return ''; } }
function buildKey(){ try{ return (singleBuildMatrix(MATRIX_STATE.MAT) ? '' : cfgCodeForProgress() || routeConfigCode()) || (typeof PROJECT_STATE.dsKey!=='undefined'&&PROJECT_STATE.dsKey) || 'build'; }catch(_){ return 'build'; } }

function configurableProject(){ try{ return !!(MATRIX_STATE.MAT&&Array.isArray(MATRIX_STATE.MAT.axes)&&MATRIX_STATE.MAT.axes.length); }catch(_){ return false; } }
function progressKeyReady(){ return !configurableProject() || !!cfgCodeForProgress(); }

function resetAllProgress(){ try{ writeStore(s=>{ s.builds={}; }); }catch(_){} }

const frozenVisSig=new WeakMap<readonly unknown[],string>();
function visSig(v:unknown){
  if(!Array.isArray(v)||!v.length) return '';
  const frozen=Object.isFrozen(v), known=frozen?frozenVisSig.get(v):undefined;
  if(known!==undefined) return known;
  const sig=[...new Set(v.map(x=>String(x)))].sort().join(',');
  if(frozen) frozenVisSig.set(v,sig);
  return sig;
}
function stepVisSig(s:TimelineStep|null|undefined){ const seq=SEQUENCE_STATE.SEQ; return 's:'+visSig(timelineVisible(seq,s,'start'))+'|f:'+visSig(timelineVisible(seq,s,'finish')); }
function hashSig(raw:unknown){ let h=2166136261; const text=String(raw||''); for(let i=0;i<text.length;i++) h=Math.imul(h^text.charCodeAt(i),16777619); return (h>>>0).toString(36); }
function groupFp(parts:string[]|null|undefined){ return parts&&parts.length ? (parts.length+':'+hashSig(parts.join('~'))) : '0:0'; }

function phaseOfStep(s:TimelineStep|null|undefined){ return (s&&isPhaseName(s.phase)) ? s.phase : 'Assemble'; }
export function stagePhase(g:string){ if(typeof SEQUENCE_STATE.SEQ==='undefined'||!SEQUENCE_STATE.SEQ||!SEQUENCE_STATE.SEQ.steps) return 'Assemble'; const s=SEQUENCE_STATE.SEQ.steps.find(x=>groupName(x)===g); return phaseOfStep(s); }
let liveTopologyCache:LiveTopology={seq:null,registry:null,build:null,key:'',entries:[],groups:{}};
function liveTopology():LiveTopology{
  if(typeof SEQUENCE_STATE.SEQ==='undefined'||!SEQUENCE_STATE.SEQ||!SEQUENCE_STATE.SEQ.steps) return {seq:null,registry:null,build:null,key:'',entries:[],groups:{}};
  const registry=MODEL_STATE.registry||null, build=MODEL_STATE.BUILD||null;
  const key=[buildKey(),SEQUENCE_STATE.seqRev||0,(SEQUENCE_STATE.SEQDOC&&SEQUENCE_STATE.SEQDOC._rev)||0,(AUTHORED_STATE.AUTHORED&&AUTHORED_STATE.AUTHORED._rev)||0,SEQUENCE_STATE.SEQ.steps.length,registry&&registry.size||0,consumerPreviewVariant()].join('|');
  if(liveTopologyCache.seq===SEQUENCE_STATE.SEQ&&liveTopologyCache.registry===registry&&liveTopologyCache.build===build&&liveTopologyCache.key===key) return liveTopologyCache;
  const filter=!!(isBuilderDeploy()&&build&&registry&&registry.size);
  const vi=consumerPreviewVariant();
  const entries=SEQUENCE_STATE.SEQ.steps.map((s,i)=>({s,i})).filter(({s})=>!filter||stepAffectsVariant(s,vi));
  const working:Record<string,{n:number;signatures:string[]}>={};
  entries.forEach(({s})=>{ const g=groupName(s); if(g==null||g==='') return; const e=working[g]||(working[g]={n:0,signatures:[]}); e.n++; e.signatures.push(stepVisSig(s)); });
  const groups:Record<string,LiveGroup>={};
  Object.entries(working).forEach(([g,w])=>{ groups[g]={n:w.n,fp:groupFp(w.signatures)}; });
  liveTopologyCache={seq:SEQUENCE_STATE.SEQ,registry,build,key,entries,groups};
  return liveTopologyCache;
}
function liveStepEntries(){ return liveTopology().entries; }
function liveStepTotal(){ return liveStepEntries().length; }

function _progEmpty():ProgressStore{ return { v:PROG_V, builds:{} }; }

function _progMigrate(raw:unknown):ProgressStore|{v:number;builds?:Record<string,ProgressBuild>}{
  if(!raw || typeof raw!=='object') return _progEmpty();
  const record=raw as {v?:unknown;builds?:unknown}&Record<string,unknown>;
  if(typeof record.v==='number'){
    if(record.v===PROG_V) return (record.builds&&typeof record.builds==='object')?record as ProgressStore:_progEmpty();
    return record as {v:number;builds?:Record<string,ProgressBuild>};
  }
  const isV1=Object.values(record).some(entry=>{
    if(!entry||typeof entry!=='object') return false;
    return 'done' in entry&&Array.isArray(entry.done);
  });
  if(!isV1) return _progEmpty();
  const out=_progEmpty(); Object.keys(record).forEach(k=>{
    const value=record[k];
    if(!value||typeof value!=='object'||!('done' in value)||!Array.isArray(value.done)) return;
    const b:ProgressBuild={tot:null, ts:0, groups:{}};
    value.done.forEach((g:unknown)=>{ const name=String(g||''); if(name) b.groups[name]={n:null, r:-1}; });
    out.builds[k]=b;
  }); return out;
}

function progressStorage():Storage|null{ try{ if(PROGRESS_STORAGE==='session'&&typeof sessionStorage!=='undefined') return sessionStorage; return typeof localStorage!=='undefined'?localStorage:null; }catch(_){ return null; } }
function progressStamp(){ return {rev:Number((SEQUENCE_STATE.SEQDOC||SEQUENCE_STATE.CONFIGURE_SCENE)?._rev||0)||0, bundle:BUNDLE_VERSION}; }
function stampMatches(raw:unknown){ const stamp=(raw&&typeof raw==='object'&&(raw as {stamp?:unknown}).stamp) as {rev?:unknown;bundle?:unknown}|undefined; if(!stamp||typeof stamp!=='object') return true; const now=progressStamp(); return Number(stamp.rev)===now.rev&&String(stamp.bundle)===now.bundle; }
function _storedV(){ try{ const r=JSON.parse(progressStorage()?.getItem(PROG_KEY)||'null'); return (r&&typeof r==='object'&&'v' in r&&typeof r.v==='number')?r.v:0; }catch(_){ return 0; } }

export function readStore():ProgressStore{ let raw:unknown=null; try{ raw=JSON.parse(progressStorage()?.getItem(PROG_KEY)||'null'); }catch(_){ return _progEmpty(); } if(!stampMatches(raw)) return _progEmpty(); const m=_progMigrate(raw); if(!m||typeof m!=='object'||!m.builds) return _progEmpty();
  if(typeof m.v==='number'&&m.v>PROG_V) return _progEmpty(); return m as ProgressStore; }

function writeStore(mut:(store:ProgressStore)=>void){ try{ if(_storedV()>PROG_V) return;
    const s=readStore(); mut(s); s.v=PROG_V; (s as ProgressStore&{stamp?:unknown}).stamp=progressStamp(); const k=buildKey(); if(s.builds[k]) s.builds[k].ts=Date.now();
    Object.keys(s.builds).forEach(x=>{ if(x!==k) delete s.builds[x]; });
    const area=progressStorage(); if(!area) return;
    try{ area.setItem(PROG_KEY, JSON.stringify(s)); }
    catch{ const ks=Object.keys(s.builds).filter(x=>x!==k).sort((a,b)=>(must(s.builds[a],'build '+a).ts||0)-(must(s.builds[b],'build '+b).ts||0)); while(ks.length){ const oldest=ks.shift(); if(oldest) delete s.builds[oldest]; try{ area.setItem(PROG_KEY, JSON.stringify(s)); break; }catch(_){} } }
  }catch(_){} }

export function liveGroups(){ return liveTopology().groups; }

function healedNode(node:ProgressGroupNode|null|undefined, live:LiveGroup|null|undefined):ProgressGroupNode|null{
  if(!live) return null;
  if(node && typeof node==='object' && node.fp && node.fp!==live.fp) return null;
  if(!node || typeof node!=='object') return {n:live.n, r:0, fp:live.fp};
  if(node.n==null) return {n:live.n, r:live.n-1, fp:live.fp};
  let r=Math.floor(Number(node.r));
  if(!isFinite(r)) r=0;
  return {n:live.n, r:Math.max(0,Math.min(r, live.n-1)), fp:live.fp};
}

function _progReconcile(b:ProgressBuild|null|undefined, lg:Record<string,LiveGroup>){ const liveTot=liveStepTotal(), out:ProgressBuild={tot:liveTot, ts:(b&&b.ts)||0, groups:{}};
  if(!b||typeof b!=='object') return out; const stored=(b.groups&&typeof b.groups==='object')?b.groups:{}, names=Object.keys(stored); if(!names.length) return out;
  if(b.tot!=null && liveTot!=null && b.tot!==liveTot){ const overlap=names.filter(g=>lg[g]).length/names.length; if(overlap<0.5) return out; }
  names.forEach(g=>{ const node=healedNode(stored[g], lg[g]); if(node) out.groups[g]=node; });
  return out; }

export function progForBuild(){ if(!progressKeyReady()) return _progReconcile(null, liveGroups()); return _progReconcile(readStore().builds[buildKey()]||null, liveGroups()); }

export function progressForCode(code:unknown){ try{ const key=String(code||''); if(!key) return false; const b=readStore().builds[key]; return !!(b&&b.groups&&Object.keys(b.groups).length); }catch(_){ return false; } }

export function recordReach(curIdx:number){ if(!isBuilderDeploy()||!progressKeyReady()) return; if(!PLAYER_STATE.builderPlayGroup||PLAYER_STATE.builderPlayStart==null||PLAYER_STATE.builderPlayEnd==null) return;
  const start=PLAYER_STATE.builderPlayStart,end=PLAYER_STATE.builderPlayEnd;
  const playSteps=Array.isArray(PLAYER_STATE.builderPlaySteps)&&PLAYER_STATE.builderPlaySteps.length ? PLAYER_STATE.builderPlaySteps : Array.from({length:end-start+1},(_,i)=>start+i);
  const rel=playSteps.indexOf(curIdx); if(rel<0) return; const n=playSteps.length, k=buildKey(), g=PLAYER_STATE.builderPlayGroup, tot=liveStepTotal(), live=liveGroups()[g];
  writeStore(s=>{ const b=s.builds[k]||(s.builds[k]={tot:tot, ts:0, groups:{}}); b.tot=tot; const e=b.groups[g]||(b.groups[g]={n:n, r:-1}); e.n=n; e.fp=live&&live.fp; e.r=Math.max(e.r==null?-1:e.r, rel); }); }

export function resumeFrom(g:string, start:number, end:number, stepIndexes:number[]|null=null){ const steps=Array.isArray(stepIndexes)&&stepIndexes.length ? stepIndexes : Array.from({length:end-start+1},(_,i)=>start+i), e=progForBuild().groups[g], n=steps.length;
  if(!e||e.r==null||e.r<=0) return steps[0]; if(e.r>=n-1) return steps[0]; return steps[Math.min(n-1,e.r+1)]; }

export function persistReconcile(){ if(!isBuilderDeploy()||!progressKeyReady()) return; const k=buildKey(); if(!readStore().builds[k]) return;
  const pr=progForBuild(); writeStore(s=>{ if(!s.builds[k]) return; if(Object.keys(pr.groups).length) s.builds[k]={tot:pr.tot, ts:s.builds[k].ts||0, groups:pr.groups};
    else delete s.builds[k]; }); }

export function otherBuildsProgress(){ try{ const k=buildKey(), s=readStore(); return Object.keys(s.builds).filter(x=>x!==k && s.builds[x] && s.builds[x].groups && Object.keys(s.builds[x].groups).length); }catch(_){ return []; } }

function progressGroups(b:ProgressBuild|null|undefined):Record<string,ProgressGroupNode>{ return (b&&b.groups&&typeof b.groups==='object') ? b.groups : {}; }

export function progressSwitchImpact(){
  try{
    const k=buildKey(), s=readStore();
    const out={keys:[] as string[], total:0, groups:[] as string[]};
    Object.keys(s.builds).forEach(x=>{
      if(x===k) return;
      const names=Object.keys(progressGroups(s.builds[x]));
      if(!names.length) return;
      out.keys.push(x);
      names.forEach(g=>{ out.total++; out.groups.push(g); });
    });
    return out;
  }catch(_){ return {keys:[], total:0, groups:[]}; }
}

export function switchProgressToCurrentBuild(){ resetAllProgress(); }

function autoGroup(s:TimelineStep|null|undefined){ const id=(s&&s.id)||''; let m:RegExpMatchArray|null;
  if(m=id.match(/^pdf_(.+)_\d+$/) || (m=id.match(/^(.+)_g\d+$/))) return at(m,1).replace(/_/g,' ').replace(/\b\w/g,c=>c.toUpperCase());
  return 'Steps'; }

export function groupName(s:TimelineStep|null|undefined){ return (s&&s.group!=null&&s.group!=='') ? s.group : autoGroup(s); }
