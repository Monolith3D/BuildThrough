import * as THREE from 'three';
import { ST } from './state.js';
import { ORIENT_STATE, setOrient } from './state-orient.js';
import { CURSOR_STATE, setCursor } from './state-cursor.js';
import { PROJECT_STATE, projectLease } from './state-project.js';
import { staticBundleId } from './data-transport.js';
import { SURFACES_STATE } from './state-surfaces.js';
import { SEQUENCE_STATE } from './state-sequence.js';
import { MODEL_STATE } from './state-model.js';
import { at, must } from './checked.js';
import { fitSamples, fitTo } from './consumer-fit.js';
import { renderProjectThumbnail } from './project-thumbnail-capture.js';
import { routeConfigCode } from './builder-route.js';
import { applyLight } from './appearance.js';
import { buildLabel, currentBuildId } from './config-resolve.js';
import { fitAll, fitStagePreview } from './consumer-fit.js';
import { invalidate, resetCells } from './instance.js';
import { applyConsumerState } from './consumer-player.js';
import { activeBuild, stepAffectsVariant } from './sequence.js';
import { chainCameraIndex } from './step-chain.js';
import { groupName } from './store.js';
import { applyReferenceFov } from './reference-frame.js';
import { paintRenderOverThumbnailBackdrop } from './thumb-backdrop.js';
import { createThumbCaptureTarget } from './thumb-target.js';
import type { ThumbCaptureTarget } from './thumb-target.js';

interface ThumbnailJob { g:string;end:number;thumbnail:number }
interface ThumbnailSession {
  W:number;H:number;target:ThumbCaptureTarget;old:THREE.WebGLRenderTarget|null;
  cv:HTMLCanvasElement;ctx:CanvasRenderingContext2D;fgCtx:CanvasRenderingContext2D;
  isP:boolean;a0:number|null;fov0:number|null;view0:{enabled:boolean;fullWidth:number;fullHeight:number;offsetX:number;offsetY:number;width:number;height:number}|null;fitAspect0:number|undefined;sCur:number;sT:number;
  oldPv:number|null;oldZoom:number;clearColor:THREE.Color;clearAlpha:number;vi:number;
}
export interface ThumbnailCache {
  key:string|null;thumbs:Record<string,string>;running?:boolean;complete?:boolean;error?:string;
  onUpdate?:((thumbs:Record<string,string>)=>void)|null;
}

function cacheKey(){
  const build=[currentBuildId() || routeConfigCode(), buildLabel()].filter(Boolean).join('~') || 'build';
  return build+'|seq:'+(SEQUENCE_STATE.seqRev||0)+'|steps:'+(SEQUENCE_STATE.SEQ?SEQUENCE_STATE.SEQ.steps.length:0);
}

const STORED_PREFIX='monolith-stage-covers|';
function storedKey(key:string):string|null{ const bundle=staticBundleId(); return bundle ? STORED_PREFIX+bundle+'|'+(PROJECT_STATE.projKey||'')+'|'+key : null; }
function readStoredCovers(key:string):Record<string,string>|null{
  try{
    const stored=storedKey(key); if(!stored) return null;
    const text=sessionStorage.getItem(stored); if(!text) return null;
    const value:unknown=JSON.parse(text);
    return value&&typeof value==='object' ? value as Record<string,string> : null;
  }catch(_){ return null; }
}
function storeCovers(key:string,thumbs:Record<string,string>):void{
  try{
    const stored=storedKey(key); if(!stored) return;
    for(let i=sessionStorage.length-1;i>=0;i--){ const k=sessionStorage.key(i); if(k&&k.startsWith(STORED_PREFIX)&&k!==stored) sessionStorage.removeItem(k); }
    sessionStorage.setItem(stored, JSON.stringify(thumbs));
  }catch(_){}
}

function targetVariant(){
  if(typeof CURSOR_STATE.previewVariant!=='undefined'&&CURSOR_STATE.previewVariant!=null) return CURSOR_STATE.previewVariant;
  if(MODEL_STATE.BUILD&&MODEL_STATE.BUILD.variants&&MODEL_STATE.BUILD.variants.size) return at([...MODEL_STATE.BUILD.variants],0);
  return 0;
}

function stageJobs(vi:number){
  const jobs:ThumbnailJob[]=[];
  const sequence=SEQUENCE_STATE.SEQ;
  if(!sequence) return jobs;
  let i=0;
  while(i<sequence.steps.length){
    const g=groupName(at(sequence.steps,i));
    const applicable:number[]=[];
    let j=i;
    while(j<sequence.steps.length&&groupName(at(sequence.steps,j))===g){
      if(stepAffectsVariant(at(sequence.steps,j),vi)) applicable.push(j);
      j++;
    }
    if(applicable.length){
      const thumbnail=applicable.find(index=>at(sequence.steps,index).isStageThumbnail);
      jobs.push({g,end:at(applicable,applicable.length-1),thumbnail:thumbnail==null?-1:thumbnail});
    }
    i=j;
  }
  return jobs;
}

function beginCapture(){
  const W=800, H=450, target=createThumbCaptureTarget(ST.renderer,W,H), old=ST.renderer.getRenderTarget();
  const cv=document.createElement('canvas'); cv.width=W; cv.height=H; const ctx=cv.getContext('2d');
  const fg=document.createElement('canvas'); fg.width=W; fg.height=H; const fgCtx=fg.getContext('2d');
  const perspectiveCamera=ST.cameraP instanceof THREE.PerspectiveCamera?ST.cameraP:null;
  const isP=!!perspectiveCamera, a0=perspectiveCamera?perspectiveCamera.aspect:null, fov0=perspectiveCamera?perspectiveCamera.fov:null;
  const view0=perspectiveCamera?.view?Object.assign({},perspectiveCamera.view):null, fitAspect0=ST.fitAspect;
  const sCur=CURSOR_STATE.cur, sT=CURSOR_STATE.t, oldPv=CURSOR_STATE.previewVariant, oldZoom=ORIENT_STATE.orientZ;
  const clearColor=new THREE.Color(); ST.renderer.getClearColor(clearColor); const clearAlpha=ST.renderer.getClearAlpha();
  const vi=targetVariant();
  ST.fitAspect=W/H;
  if(perspectiveCamera){
    perspectiveCamera.clearViewOffset();
    perspectiveCamera.aspect=W/H;
    applyReferenceFov(perspectiveCamera, W/H);
    perspectiveCamera.updateProjectionMatrix();
  }
  ST.renderer.setClearColor(0x000000,0);
  setCursor('previewVariant', vi);
  applyLight();
  return {W,H,target,old,cv,ctx:must(ctx,'thumbnail 2d context'),fgCtx:must(fgCtx,'thumbnail foreground 2d context'),isP,a0,fov0,view0,fitAspect0,sCur,sT,oldPv,oldZoom,clearColor,clearAlpha,vi};
}

function captureJob(session:ThumbnailSession,job:ThumbnailJob){
  const index=job.thumbnail>=0?job.thumbnail:job.end;
  const cover=job.thumbnail>=0, previousCover=!!ST.coverRender;
  const steps=SEQUENCE_STATE.SEQ?.steps??[];
  setCursor('cur', cover ? index : chainCameraIndex(steps,index,i=>!!steps[i]&&stepAffectsVariant(must(steps[i],'chain member'),session.vi)));
  ST.coverRender=cover;
  try{
    fitStagePreview(session.vi);
    setCursor('cur', index);
    applyConsumerState(index,1);
    applyLight();
    paintRenderOverThumbnailBackdrop(session.ctx,session.fgCtx,session.target.capture(ST.scene,ST.camera),session.W,session.H);
    return session.cv.toDataURL('image/jpeg',0.82);
  } finally {
    ST.coverRender=previousCover;
    resetCells();
    applyLight();
  }
}

function endCapture(session:ThumbnailSession,restoreStep=session.sCur,restorePreview:number|null=session.oldPv){
  ST.fitAspect=session.fitAspect0;
  setCursor('previewVariant', restorePreview);
  setOrient('orientZ', session.oldZoom);
  setCursor('cur', Math.max(0,Math.min((SEQUENCE_STATE.SEQ?.steps.length||1)-1,restoreStep)));
  if(session.isP&&session.a0!=null){
    const camera=ST.cameraP;
    camera.aspect=session.a0;
    if(session.fov0!=null) camera.fov=session.fov0;
    if(session.view0&&session.view0.enabled) camera.setViewOffset(session.view0.fullWidth,session.view0.fullHeight,session.view0.offsetX,session.view0.offsetY,session.view0.width,session.view0.height);
    else camera.clearViewOffset();
    camera.updateProjectionMatrix();
  }
  ST.renderer.setRenderTarget(session.old);
  ST.renderer.setClearColor(session.clearColor,session.clearAlpha);
  session.target.dispose();
  resetCells();
  applyConsumerState(CURSOR_STATE.cur,CURSOR_STATE.t===session.sT?session.sT:CURSOR_STATE.t);
  if(SURFACES_STATE.builderPreview&&CURSOR_STATE.previewVariant!=null) fitStagePreview(CURSOR_STATE.previewVariant);
  else if(!SURFACES_STATE.introScene) fitAll();
  applyLight();
  invalidate();
}

function nextTask(){ return new Promise<void>(resolve=>setTimeout(resolve,0)); }

async function captureIncrementally(cache:ThumbnailCache){
  const project=projectLease();
  await nextTask();
  if(ST._thumbCache!==cache) return;
  if(!project.current()){ cache.running=false; return; }
  let session:ThumbnailSession|null=null;
  try{
    session=beginCapture();
    const jobs=stageJobs(session.vi).filter(job=>!cache.thumbs[job.g]);
    for(const job of jobs){
      if(!project.current()||ST._thumbCache!==cache||!SURFACES_STATE.builderOn||SURFACES_STATE.builderPreview||SURFACES_STATE.configOn){ cache.running=false; return; }
      cache.thumbs[job.g]=captureJob(session,job);
      await nextTask();
    }
    cache.complete=true;
    storeCovers(cache.key||'',cache.thumbs);
  }catch(error){
    cache.error=error instanceof Error?error.message:String(error);
    console.warn('thumbs',error);
  }finally{
    if(session){
      const interrupted=!project.current()||SURFACES_STATE.builderPreview||SURFACES_STATE.configOn;
      endCapture(session,interrupted?CURSOR_STATE.cur:session.sCur,interrupted?CURSOR_STATE.previewVariant:session.oldPv);
    }
    if(ST._thumbCache===cache){
      cache.running=false;
      const notify=cache.onUpdate;
      if(cache.complete&&typeof notify==='function') setTimeout(()=>{ if(ST._thumbCache===cache) notify(cache.thumbs); },0);
    }
  }
}

export function ensureConsumerBuildThumbs(onUpdate?:((thumbs:Record<string,string>)=>void)|null):Record<string,string>{
  const key=cacheKey();
  let cache=ST._thumbCache;
  if(cache&&cache.key===key){
    if(typeof onUpdate==='function') cache.onUpdate=onUpdate;
    if(!cache.complete&&!cache.running){ cache.running=true; void captureIncrementally(cache); }
    return cache.thumbs||{};
  }
  const stored=readStoredCovers(key);
  if(stored){
    cache={key,thumbs:stored,running:false,complete:true,error:'',onUpdate:typeof onUpdate==='function'?onUpdate:null};
    ST._thumbCache=cache;
    return cache.thumbs;
  }
  cache={key,thumbs:{},running:true,complete:false,error:'',onUpdate:typeof onUpdate==='function'?onUpdate:null};
  ST._thumbCache=cache;
  void captureIncrementally(cache);
  return cache.thumbs;
}

export function ensureConsumerStageThumb(g:string):string{
  if(!g||!SEQUENCE_STATE.SEQ||!SEQUENCE_STATE.SEQ.steps||!SEQUENCE_STATE.SEQ.steps.length||!ST.renderer||typeof THREE==='undefined') return '';
  const key=cacheKey();
  let cache=ST._thumbCache;
  if(!cache||cache.key!==key){
    cache={key,thumbs:{},running:false,complete:false,error:'',onUpdate:null};
    ST._thumbCache=cache;
  }
  if(cache.thumbs[g]) return cache.thumbs[g];
  if(cache.running) return '';
  const camera=ST.camera, controls=ST.controls;
  const pos=camera.position.clone(), quat=camera.quaternion.clone(), up=camera.up.clone();
  const target=controls&&controls.target?controls.target.clone():null;
  const orientZ=ORIENT_STATE.orientZ;
  const session=beginCapture();
  try{
    const job=stageJobs(session.vi).find(item=>item.g===g);
    if(job) cache.thumbs[g]=captureJob(session,job);
  }catch(error){
    cache.error=error instanceof Error?error.message:String(error);
    console.warn('thumbs',error);
  }finally{
    endCapture(session,session.sCur,session.oldPv);
    setOrient('orientZ', orientZ);
    camera.position.copy(pos); camera.quaternion.copy(quat); camera.up.copy(up);
    if(target&&controls&&controls.target){ controls.target.copy(target); controls.update(); }
    invalidate();
  }
  return cache.thumbs[g]||'';
}

export function captureConfiguredBuildThumb():string{
  try{
    return renderProjectThumbnail({fitSamples:options=>fitSamples(undefined, options), fitTo});
  }catch(error){
    console.warn('build thumb',error);
    return '';
  }finally{
    try{ if(activeBuild()&&SEQUENCE_STATE.SEQ&&SEQUENCE_STATE.SEQ.steps.length) applyConsumerState(CURSOR_STATE.cur,CURSOR_STATE.t); }catch(_){}
    invalidate();
  }
}
