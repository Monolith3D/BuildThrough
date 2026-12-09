import * as THREE from 'three';
import { ST } from './state.js';
import { PLAYER_STATE, setPlayer } from './state-player.js';
import { CURSOR_STATE } from './state-cursor.js';
import { SURFACES_STATE } from './state-surfaces.js';
import { MATRIX_STATE } from './state-matrix.js';
import { SEQUENCE_STATE } from './state-sequence.js';
import { MODEL_STATE } from './state-model.js';
import { narrationDuplicateRegistryRevision } from './narration-duplicates.js';
import { at, must } from './checked.js';
import { slots } from './dataset-slots.js';
import type { DatasetSlot } from './dataset-slots.js';
import type { BuilderRegistryEntry } from './state.js';
import { applyCanonicalConfigureState } from './configure-state.js';
import { restoreConfigureBaseline } from './configure-sizing.js';
import { effZoom, effectiveViewAt, explicitFitAspect, fitAspect, fitCover, homeIso, orthographicAt, rectFit, revolvedSamples, useCam } from './camera-fit.js';
import type { FitToOptions } from './camera-fit.js';
import { applyReferenceFov } from './reference-frame.js';
import { applyViewComposition, matchOrthographic, refreshViewComposition } from './viewport-safe.js';
import { positionCells } from './cell-layout.js';
import { CONFIGURE_FRAMES_THE_TURN, FIT_M, FLIPY, HOME_FIT_COVER, ISO, STATIC_FACE_FIT_M } from './constants.js';
import type { CapturedVariantPart } from './config-resolve.js';
import { groupsOf, invalidate } from './instance.js';
import { cellMeshes, srcPts } from './meshlib.js';
import type { FitSource } from './meshlib.js';
import { applyVariantOrient } from './orient-apply.js';
import { applyConsumerState } from './consumer-player.js';
import { markSceneForeign } from './scene-epoch.js';
import { activeBuild, affectingSteps, meshInBuild, nextAffecting, playbackVariant, stepAffectsVariant } from './sequence.js';
import { stepHasResolvedFaceHighlights } from './scoped-operations.js';
import { clamp, ease, inVar, meshOpacity, normVi } from './util.js';
import { resolvedFocusSet } from './view-link.js';
import { MIN_INTER_STEP_BRIDGE_MS, continuedMagazineEntryTargets, timelineBridgeDuration } from './stage-timeline.js';

type FitFilter=(entry:BuilderRegistryEntry,key:string)=>boolean;
type CapturedVariantState=Map<string,CapturedVariantPart>;
interface FitSamplesResult { pts:number[];box:THREE.Box3 }
interface CameraPose { pos:THREE.Vector3;target:THREE.Vector3 }
type DefaultFrame=CameraPose;
interface PreviewFrameCacheEntry extends DefaultFrame {
  step:number;vi:number;seq:typeof SEQUENCE_STATE.SEQ;registry:typeof MODEL_STATE.registry;matrix:typeof MATRIX_STATE.MAT;build:ReturnType<typeof activeBuild>;
  seqRev:number;registryRevision:number;aspect:number;fov:number;cover:boolean;
}
interface AuthoredFitOptions { restore?:boolean }
interface RunFitCacheEntry extends FitSamplesResult {
  seq:typeof SEQUENCE_STATE.SEQ;registry:typeof MODEL_STATE.registry;registryRevision:number;matrix:typeof MATRIX_STATE.MAT;build:ReturnType<typeof activeBuild>;seqRev:number;frame:THREE.Matrix4|null;
  members:string;memberBuilds:ReadonlyArray<unknown>;
}

function memberIds(){ return slots().map(slot=>slot.id).join('+'); }
function memberBuilds():unknown[]{ return slots().map(slot=>slot.BUILD); }
function sameMemberBuilds(was:ReadonlyArray<unknown>){
  const now=memberBuilds();
  return was.length===now.length&&now.every((build,index)=>build===was[index]);
}
interface CameraRelativeAnchor { x:number;y:number;depth:number }
interface TransitionRow {
  key:string;meshes:THREE.Mesh[];from:CapturedVariantPart|undefined;to:CapturedVariantPart|undefined;
}
interface UnionFrameMeasurement {
  pose:CameraPose;distFrom:number;distTo:number;distUnion:number;ratio:number;
}
export interface ConsumerPreviewTransition {
  vi:number;fromStep:number;toStep:number;dur:number;camFrom:CameraPose;camTo:CameraPose;
  qFrom:THREE.Quaternion;qTo:THREE.Quaternion;fromState:CapturedVariantState;toStartState:CapturedVariantState;
  slideD:number;crossSlide:boolean;pivotW:THREE.Vector3;Rw:THREE.Quaternion;
  cellBasePosition:THREE.Vector3;sharedCenterFrom:THREE.Vector3|null;sharedCenterTo:THREE.Vector3|null;
  pivotFramingDiffers:boolean;pivotSettle?:number|undefined;
  union?:UnionFrameMeasurement|null;unionActive?:boolean;
  inPlaceEntry?:ReadonlySet<string>;
  _consumerRows?:TransitionRow[];_consumerRowsRegistry?:typeof MODEL_STATE.registry;_consumerRowsRegistryRevision?:number;
  _consumerRowsFrom?:CapturedVariantState;_consumerRowsTo?:CapturedVariantState;
  _consumerRowsFromSize?:number;_consumerRowsToSize?:number;
}
interface ActiveConsumerPreviewTransition extends ConsumerPreviewTransition {
  t0:number;mode:'fwd'|'back';commit:()=>void;
}
interface HoldPreviewTransition {
  t0:number;dur:number;mode:'hold';commit:()=>void;fromStep?:number;toStep?:number;
}
export type PreviewTransition=ActiveConsumerPreviewTransition|HoldPreviewTransition;
export interface CameraTween {
  fromP:THREE.Vector3;toP:THREE.Vector3;fromT:THREE.Vector3;toT:THREE.Vector3;
  t0:number;dur:number;then:()=>void;
}
const previewFrameCache=new Map<string,PreviewFrameCacheEntry>();
const RUN_FIT_CACHE_LIMIT=6;
const runFitCache=new Map<string,RunFitCacheEntry>();

function runFitFrame(frame:THREE.Object3D|null|undefined){ if(!frame) return null; frame.updateWorldMatrix(true,false); return frame.matrixWorld.clone(); }
function carrySamples(hit:RunFitCacheEntry,frame:THREE.Object3D|null|undefined):FitSamplesResult{
  const now=runFitFrame(frame);
  if(!now||!hit.frame||now.equals(hit.frame)) return {pts:hit.pts,box:hit.box};
  const delta=now.clone().multiply(hit.frame.clone().invert()), pts=hit.pts.slice(), v=new THREE.Vector3();
  for(let i=0;i+2<pts.length;i+=3){ v.set(at(pts,i),at(pts,i+1),at(pts,i+2)).applyMatrix4(delta); pts[i]=v.x; pts[i+1]=v.y; pts[i+2]=v.z; }
  const box=new THREE.Box3(); if(pts.length) box.setFromArray(pts);
  hit.pts=pts; hit.box=box; hit.frame=now;
  return {pts,box};
}
export function forgetFits():void{
  runFitCache.clear();
  previewFrameCache.clear();
  ST._ndCache={key:null,d:1};
}
export function cachedRunFitSamples(key:string,compute:()=>FitSamplesResult,frame?:THREE.Object3D|null):FitSamplesResult{
  const hit=runFitCache.get(key);
  if(hit){
    if(hit.seq===SEQUENCE_STATE.SEQ&&hit.registry===MODEL_STATE.registry&&hit.registryRevision===narrationDuplicateRegistryRevision()&&hit.matrix===MATRIX_STATE.MAT&&hit.build===activeBuild()&&hit.seqRev===(SEQUENCE_STATE.seqRev||0)&&hit.members===memberIds()&&sameMemberBuilds(hit.memberBuilds)){
      runFitCache.delete(key); runFitCache.set(key,hit);
      return carrySamples(hit,frame);
    }
    runFitCache.delete(key);
  }
  const result=compute();
  runFitCache.set(key,{pts:result.pts,box:result.box,seq:SEQUENCE_STATE.SEQ,registry:MODEL_STATE.registry,registryRevision:narrationDuplicateRegistryRevision(),matrix:MATRIX_STATE.MAT,build:activeBuild(),seqRev:SEQUENCE_STATE.seqRev||0,frame:runFitFrame(frame),members:memberIds(),memberBuilds:memberBuilds()});
  while(runFitCache.size>RUN_FIT_CACHE_LIMIT){ const oldest=runFitCache.keys().next().value; if(oldest==null) break; runFitCache.delete(oldest); }
  return result;
}

function appendFitSamples(target:FitSamplesResult,part:FitSamplesResult){
  for(let i=0;i<part.pts.length;i++) target.pts.push(at(part.pts,i));
  if(!part.box.isEmpty()) target.box.union(part.box);
  return target;
}

function consumerTransitionMeshes(entry:BuilderRegistryEntry,key:string,vi:number){
  return cellMeshes(entry,vi).filter(mesh=>!!mesh.parent&&meshInBuild(key,mesh));
}

function captureConsumerTransitionState(vi:number,visibleOnly=false):CapturedVariantState{
  const state:CapturedVariantState=new Map();
  MODEL_STATE.registry.forEach((entry,key)=>{
    if(!inVar(entry,vi)) return;
    const meshes=consumerTransitionMeshes(entry,key,vi), vis=meshes.some(mesh=>mesh.visible);
    if(!meshes.length||(visibleOnly&&!vis)) return;
    state.set(key,{vis,pos:meshes.map(mesh=>mesh.position.clone())});
  });
  return state;
}

export function layout(){
  positionCells();
  if(typeof invalidate==='function') invalidate();
}

export function fitAll(options:FitToOptions={}){
  fitTo(fitSamples(), homeIso(), 1, {cover:HOME_FIT_COVER, normalized:false, revolve:CONFIGURE_FRAMES_THE_TURN&&!!SURFACES_STATE.configOn, ...options});
}

function slotMeshInBuild(slot:DatasetSlot,key:string,mesh:THREE.Mesh):boolean{
  const build=slot.BUILD;
  if(!build) return true;
  if(build.exclude) return !build.exclude.has(key);
  if(build.keep) return build.keep.has(key);
  const cell=mesh.userData?mesh.userData.cellVi:null;
  if(cell!=null&&build.variants&&build.variants.size) return build.variants.has(cell);
  return true;
}

function frames(mesh:THREE.Mesh):boolean{
  return mesh.visible&&!!mesh.geometry&&!mesh.userData.noFrame&&(!ST.camera||mesh.layers.test(ST.camera.layers));
}

function forEachVisibleMesh(callback:(entry:BuilderRegistryEntry,key:string,mesh:THREE.Mesh)=>void){
  const vi=playbackVariant();
  slots().forEach(slot=>{
    const owner=slot.role==='owner';
    const at=owner?vi:slotVariant(slot);
    slot.registry.forEach((entry,key)=>{
      const meshes=at==null?entry.meshes:cellMeshes(entry,at);
      meshes.forEach(mesh=>{ if(frames(mesh)&&(owner?meshInBuild(key,mesh):slotMeshInBuild(slot,key,mesh))) callback(entry,key,mesh); });
    });
  });
}

function slotVariant(slot:DatasetSlot):number|null{
  const selected=slot.BUILD&&slot.BUILD.variants&&[...slot.BUILD.variants].find(Number.isInteger);
  if(selected!=null) return selected;
  const first=slot.variants.find(variant=>variant&&Number.isInteger(variant.vi));
  return first?first.vi:null;
}

const _cFc=new THREE.Vector3();

function pushCorners(pts:number[], bb:THREE.Box3, mw:THREE.Matrix4){
  for(let ci=0;ci<8;ci++){
    _cFc.set(ci&1?bb.max.x:bb.min.x, ci&2?bb.max.y:bb.min.y, ci&4?bb.max.z:bb.min.z).applyMatrix4(mw);
    pts.push(_cFc.x,_cFc.y,_cFc.z);
  }
}

export function fitSamples(filterFn?:FitFilter,options:{asIs?:boolean}={}):FitSamplesResult{
  const pts:number[]=[], box=new THREE.Box3(), tb=new THREE.Box3();
  const ready = !options.asIs && SEQUENCE_STATE.SEQ && SEQUENCE_STATE.SEQ.steps && SEQUENCE_STATE.SEQ.steps[CURSOR_STATE.cur];
  ST.fitPass=true;
  (ready?(SURFACES_STATE.configOn?[CURSOR_STATE.t]:[0,1]):[null]).forEach(tt=>{
    if(tt!=null) applyConsumerState(CURSOR_STATE.cur,tt);
    ST.spreadRoot.updateWorldMatrix(true,true);
    forEachVisibleMesh((e,k,m)=>{
      if(filterFn && !filterFn(e,k)) return;
      if(!m.geometry.boundingBox) m.geometry.computeBoundingBox();
      const bb=must(m.geometry.boundingBox,'mesh bounding box');
      tb.copy(bb).applyMatrix4(m.matrixWorld);
      box.union(tb);
      pushCorners(pts,bb,m.matrixWorld);
    });
  });
  ST.fitPass=false;
  if(ready&&!SURFACES_STATE.configOn){ applyConsumerState(CURSOR_STATE.cur, CURSOR_STATE.t); ST.spreadRoot.updateMatrixWorld(true); }
  return {pts, box};
}

export function authoredFitSamples(stepIdx:number, filterFn?:FitFilter, options:AuthoredFitOptions={}):FitSamplesResult{
  const pts:number[]=[], box=new THREE.Box3(), tb=new THREE.Box3();
  const ready=SEQUENCE_STATE.SEQ&&SEQUENCE_STATE.SEQ.steps&&SEQUENCE_STATE.SEQ.steps[stepIdx];
  if(!ready) return {pts,box};
  const restoreFitPass=ST.fitPass;
  ST.fitPass=true;
  try{
    [0,1].forEach(t=>{
      applyConsumerState(stepIdx,t);
      ST.spreadRoot.updateMatrixWorld(true);
      forEachVisibleMesh((e,k,m)=>{
        if(filterFn&& !filterFn(e,k)) return;
        if(!m.geometry.boundingBox) m.geometry.computeBoundingBox();
        const bb=must(m.geometry.boundingBox,'mesh bounding box');
        tb.copy(bb).applyMatrix4(m.matrixWorld);
        box.union(tb);
        pushCorners(pts,bb,m.matrixWorld);
      });
    });
  } finally {
    ST.fitPass=restoreFitPass;
    if(options.restore!==false){
      applyConsumerState(CURSOR_STATE.cur,CURSOR_STATE.t);
      ST.spreadRoot.updateMatrixWorld(true);
    }
  }
  return {pts,box};
}

function normalizedDist(vi:number){
  const key=vi+'|'+SEQUENCE_STATE.seqRev+'|'+narrationDuplicateRegistryRevision()+'|'+fitAspect().toFixed(4)+'|'+((ST.cameraP&&ST.cameraP.fov)||35);
  if(ST._ndCache.key===key) return ST._ndCache.d;
  const cell=MODEL_STATE.cells[vi]&&MODEL_STATE.cells[vi].group;
  if(!cell) return 1;
  const qLive=cell.quaternion.clone();
  let dmax=1;
  affectingSteps(vi).forEach(i=>{
    cell.quaternion.copy(cellQuatAt(i, vi));
    const pts=focusFitSamples(i,vi).pts;
    if(pts.length){
      const R=rectFit(pts, ISO, FIT_M);
      if(R.dist>dmax) dmax=R.dist;
    }
  });
  cell.quaternion.copy(qLive);
  applyConsumerState(CURSOR_STATE.cur, CURSOR_STATE.t);
  ST.spreadRoot.updateMatrixWorld(true);
  ST._ndCache={key, d:dmax};
  return dmax;
}

export function fitTo(src:FitSource, dir:THREE.Vector3, margin?:number, options:FitToOptions={}){
  const raw=srcPts(src);
  if(!raw.length) return;
  const pts=options.revolve?revolvedSamples(raw):raw;
  const m=margin||FIT_M, cover=fitCover(options);
  const nv=options.normalized===false?null:normVi();
  const R=rectFit(pts, dir, m, cover);
  const dist=nv!=null? Math.max(R.dist, normalizedDist(nv))/effZoom(CURSOR_STATE.cur, nv) : R.dist;
  ST.camera.up.set(0,1,0); ST.controls.target.copy(R.target);
  ST.camera.position.copy(R.target).addScaledVector(R.f, dist);
  ST.controls.update();
}

export function motionFramingOf(src:FitSource,dir:THREE.Vector3,margin?:number,zStep=CURSOR_STATE.cur,zVi=normVi()){
  const pts=srcPts(src);
  if(!pts.length){ const o=new THREE.Vector3(); return {target:o,pos:dir.clone(),R:null,zoom:1}; }
  const m=margin||FIT_M, R=rectFit(pts,dir,m);
  const zoom=zVi==null?1:effZoom(zStep,zVi), dist=(zVi!=null&&orthographicAt(zStep,zVi)?R.flat:R.dist)/zoom;
  return {target:R.target,pos:R.target.clone().addScaledVector(R.f,dist),R,zoom};
}

type StepFraming = ReturnType<typeof motionFramingOf>;
function stepFitMargin(stepIdx:number){
  const step=SEQUENCE_STATE.SEQ&&SEQUENCE_STATE.SEQ.steps[stepIdx];
  return step&&stepHasResolvedFaceHighlights(step,activeBuild()) ? STATIC_FACE_FIT_M : undefined;
}
export function stepFraming(stepIdx:number, vi:number, margin?:number):StepFraming{
  return motionFramingOf(focusFitSamples(stepIdx,vi),ISO,margin??stepFitMargin(stepIdx),stepIdx,vi);
}

function rememberPreviewDefaultFrame(step:number,vi:number|null,frame:DefaultFrame|null|undefined){
  if(!Number.isInteger(step)||vi==null||!frame||!frame.pos||!frame.target) return;
  const cover=!!ST.coverRender;
  const entry:PreviewFrameCacheEntry={
    step,vi,seq:SEQUENCE_STATE.SEQ,registry:MODEL_STATE.registry,registryRevision:narrationDuplicateRegistryRevision(),matrix:MATRIX_STATE.MAT,build:activeBuild(),seqRev:SEQUENCE_STATE.seqRev||0,
    aspect:fitAspect(),fov:(ST.cameraP&&ST.cameraP.fov)||35,cover,
    pos:frame.pos.clone(),target:frame.target.clone()
  };
  const key=step+'|'+vi+(cover?'|cover':''); previewFrameCache.delete(key); previewFrameCache.set(key,entry);
  while(previewFrameCache.size>256){ const oldest=previewFrameCache.keys().next().value; if(oldest==null) break; previewFrameCache.delete(oldest); }
  if(!cover) ST._previewDefaultFrame={
    step,vi,seq:SEQUENCE_STATE.SEQ,build:activeBuild(),seqRev:SEQUENCE_STATE.seqRev||0,registryRevision:narrationDuplicateRegistryRevision(),
    aspect:fitAspect(),fov:(ST.cameraP&&ST.cameraP.fov)||35,
    pos:frame.pos.clone(),target:frame.target.clone()
  };
}

function previewDefaultFrame(step:number,vi:number|null):DefaultFrame|null{
  if(vi==null) return null;
  const cover=!!ST.coverRender, key=step+'|'+vi+(cover?'|cover':'');
  const frame=previewFrameCache.get(key)||(cover?null:ST._previewDefaultFrame);
  if(!frame||frame.step!==step||frame.vi!==vi||frame.seq!==SEQUENCE_STATE.SEQ||frame.registryRevision!==narrationDuplicateRegistryRevision()||('registry' in frame&&frame.registry!==MODEL_STATE.registry)||('matrix' in frame&&frame.matrix!==MATRIX_STATE.MAT)||frame.build!==activeBuild()||frame.seqRev!==(SEQUENCE_STATE.seqRev||0)){ previewFrameCache.delete(key); return null; }
  if(Math.abs(frame.aspect-fitAspect())>1e-6||frame.fov!==((ST.cameraP&&ST.cameraP.fov)||35)) return null;
  if(previewFrameCache.has(key)){ previewFrameCache.delete(key); previewFrameCache.set(key,frame as PreviewFrameCacheEntry); }
  return {pos:frame.pos.clone(),target:frame.target.clone()};
}

function composeFitFrame(){
  const captureAspect=explicitFitAspect();
  const camera=ST.camera;
  if(captureAspect!=null){
    ST.cameraP.clearViewOffset();
    ST.cameraP.aspect=captureAspect;
    applyReferenceFov(ST.cameraP, captureAspect);
    ST.cameraP.updateProjectionMatrix();
    return;
  }
  if(camera&&camera.clearViewOffset) camera.clearViewOffset();
  refreshViewComposition();
  applyViewComposition(camera);
}

export function fitStagePreview(vi:number|null){
  if(vi==null || !SEQUENCE_STATE.SEQ || !SEQUENCE_STATE.SEQ.steps || !SEQUENCE_STATE.SEQ.steps[CURSOR_STATE.cur]) return false;
  useCam(orthographicAt(CURSOR_STATE.cur,vi) ? ST.cameraO : ST.cameraP);
  composeFitFrame();
  applyVariantOrient(vi);
  const cached=previewDefaultFrame(CURSOR_STATE.cur,vi);
  const framing=cached ?? stepFraming(CURSOR_STATE.cur,vi);
  if(cached||('R' in framing&&framing.R)){ ST.camera.up.set(0,1,0); ST.controls.target.copy(framing.target); ST.camera.position.copy(framing.pos); ST.controls.update(); }
  if(ST.camera instanceof THREE.OrthographicCamera) matchOrthographic(ST.camera);
  if(cached){ invalidate(); return true; }
  rememberPreviewDefaultFrame(CURSOR_STATE.cur,vi,{pos:ST.camera.position,target:ST.controls.target});
  return true;
}

export function cellQuatAt(stepIdx:number, vi:number){
  const q=effectiveViewAt(stepIdx, vi);
  let oR, fl;
  if(q && !Array.isArray(q) && Array.isArray(q.r)){ oR=new THREE.Quaternion().fromArray(q.r); fl=!!q.f; }
  else if(Array.isArray(q)&&q.length===4){ oR=new THREE.Quaternion().fromArray(q); fl=false; }
  else { oR=new THREE.Quaternion(); fl=false; }
  const pq=ST.pivot.quaternion, cq=pq.clone().invert().multiply(oR).multiply(pq);
  if(fl) cq.multiply(FLIPY);
  return cq;
}

export function inFocus(k:string, si?:number){
  const fx=resolvedFocusSet(SEQUENCE_STATE.SEQ,si==null?CURSOR_STATE.cur:si,SEQUENCE_STATE.seqRev,!!ST.coverRender);
  if(!fx.size) return true;
  if(fx.has(k)) return true;
  const groups=groupsOf(k);
  for(const group of groups) if(fx.has(group)) return true;
  return false;
}

function framingDiffersAt(fromStep:number, toStep:number, camFrom:CameraPose, camTo:CameraPose){
  return focusDiffersAt(fromStep,toStep)||cameraPosesDiffer(camFrom,camTo);
}
function cameraPosesDiffer(a:CameraPose, b:CameraPose){
  const tolerance=Math.max(1, 0.005*a.pos.distanceTo(a.target));
  return a.pos.distanceTo(b.pos)>tolerance || a.target.distanceTo(b.target)>tolerance;
}

function focusDiffersAt(fromStep:number, toStep:number){
  if(!Number.isInteger(fromStep)||!Number.isInteger(toStep)||fromStep===toStep) return false;
  const cover=!!ST.coverRender;
  const from=resolvedFocusSet(SEQUENCE_STATE.SEQ,fromStep,SEQUENCE_STATE.seqRev,cover), to=resolvedFocusSet(SEQUENCE_STATE.SEQ,toStep,SEQUENCE_STATE.seqRev,cover);
  if(from.size!==to.size) return true;
  let differs=false;
  from.forEach(key=>{ if(!to.has(key)) differs=true; });
  return differs;
}

export function focusFitSamples(stepIdx:number, vi:number):FitSamplesResult{
  const cover=!!ST.coverRender;
  const key='consumer|'+stepIdx+'|'+vi+(cover?'|cover':'');
  try{
    return cachedRunFitSamples(key,()=>authoredFitSamples(stepIdx,(e,k)=>inVar(e,vi)&&inFocus(k,stepIdx),{restore:false}),MODEL_STATE.cells[vi]&&MODEL_STATE.cells[vi].group);
  } finally {
    applyConsumerState(CURSOR_STATE.cur,CURSOR_STATE.t);
    ST.spreadRoot.updateMatrixWorld(true);
  }
}

function orientDelta(cell:THREE.Object3D, qFrom:THREE.Quaternion, qTo:THREE.Quaternion){
  const pwq=cell.parent ? cell.parent.getWorldQuaternion(new THREE.Quaternion()) : new THREE.Quaternion();
  const Rw=pwq.clone().multiply(qFrom).multiply(qTo.clone().invert()).multiply(pwq.clone().invert());
  if(Rw.w<0){ Rw.x*=-1; Rw.y*=-1; Rw.z*=-1; Rw.w*=-1; }
  return { pivotW:cell.getWorldPosition(new THREE.Vector3()), Rw };
}

const PIVOT_TRACKS_CELL_FRAME=false;
export function pivotTracksCellFrame(){
  try{ if((globalThis as {MONOLITH_PIVOT_WORLD_AXIS?:unknown}).MONOLITH_PIVOT_WORLD_AXIS) return false; }catch(_){}
  return PIVOT_TRACKS_CELL_FRAME;
}
const _cellFrame=new THREE.Matrix4(), _cellMesh=new THREE.Matrix4();
function pivotBoxSpace(cell:THREE.Object3D|null|undefined){
  if(!pivotTracksCellFrame()||!cell) return null;
  return _cellFrame.copy(cell.matrixWorld).invert();
}
function unionPivotMesh(box:THREE.Box3, scratch:THREE.Box3, mesh:THREE.Mesh, toCell:THREE.Matrix4|null){
  if(!mesh.geometry.boundingBox) mesh.geometry.computeBoundingBox();
  const bounds=mesh.geometry.boundingBox; if(!bounds) return;
  scratch.copy(bounds).applyMatrix4(toCell?_cellMesh.multiplyMatrices(toCell,mesh.matrixWorld):mesh.matrixWorld);
  box.union(scratch);
}
function pivotBoxCenter(box:THREE.Box3, cell:THREE.Object3D|null|undefined, toCell:THREE.Matrix4|null){
  if(box.isEmpty()) return null;
  const center=box.getCenter(new THREE.Vector3());
  return toCell&&cell?center.applyMatrix4(cell.matrixWorld):center;
}

function sharedTransitionBoundsCenter(vi:number, fromState:CapturedVariantState, toStartState:CapturedVariantState, pivotStep:number){
  const box=new THREE.Box3(), meshBox=new THREE.Box3();
  const cell=MODEL_STATE.cells[vi]&&MODEL_STATE.cells[vi].group, toCell=pivotBoxSpace(cell);
  const keys=new Set([...fromState.keys(),...toStartState.keys()]);
  keys.forEach(key=>{
    const from=fromState.get(key), to=toStartState.get(key);
    if(!(from&&from.vis&&to&&to.vis)) return;
    if(!inFocus(key,pivotStep)) return;
    const entry=MODEL_STATE.registry.get(key); if(!entry) return;
    cellMeshes(entry,vi).forEach(mesh=>{
      if(!mesh.geometry||mesh.userData.noFrame) return;
      unionPivotMesh(box,meshBox,mesh,toCell);
    });
  });
  return pivotBoxCenter(box,cell,toCell);
}

function sharedTransitionBoundsCentersFromRows(rows:TransitionRow[],fromStep:number,toStep:number,split:boolean,cell:THREE.Object3D|null=null){
  const fromBox=new THREE.Box3(), toBox=new THREE.Box3(), meshBox=new THREE.Box3(), toCell=pivotBoxSpace(cell);
  rows.forEach(row=>{
    if(!(row.from&&row.from.vis&&row.to&&row.to.vis)) return;
    const inFrom=inFocus(row.key,fromStep), inTo=split?inFocus(row.key,toStep):inFrom;
    if(!inFrom&&!inTo) return;
    row.meshes.forEach(mesh=>{
      if(!mesh.geometry||mesh.userData.noFrame) return;
      if(!mesh.geometry.boundingBox) mesh.geometry.computeBoundingBox();
      const bounds=mesh.geometry.boundingBox; if(!bounds) return;
      meshBox.copy(bounds).applyMatrix4(toCell?_cellMesh.multiplyMatrices(toCell,mesh.matrixWorld):mesh.matrixWorld);
      if(inFrom) fromBox.union(meshBox);
      if(inTo) toBox.union(meshBox);
    });
  });
  return {from:pivotBoxCenter(fromBox,cell,toCell),to:split?pivotBoxCenter(toBox,cell,toCell):null};
}

function captureSharedOrientationCenters(cell:THREE.Object3D, vi:number, qFrom:THREE.Quaternion, qTo:THREE.Quaternion, fromState:CapturedVariantState, toStartState:CapturedVariantState, fromPivotStep:number, toPivotStep:number){
  const basePosition=cell.position.clone(), baseQuaternion=cell.quaternion.clone(), saved:{mesh:THREE.Mesh;position:THREE.Vector3;visible:boolean}[]=[];
  const keys=new Set([...fromState.keys(),...toStartState.keys()]);
  keys.forEach(key=>{
    const from=fromState.get(key), to=toStartState.get(key);
    if(!(from&&from.vis&&to&&to.vis)) return;
    const entry=MODEL_STATE.registry.get(key); if(!entry) return;
    cellMeshes(entry,vi).forEach((mesh,index)=>{
      saved.push({mesh,position:mesh.position.clone(),visible:mesh.visible});
      if(from.pos[index]) mesh.position.copy(from.pos[index]);
      mesh.visible=true;
    });
  });
  cell.position.copy(basePosition);
  cell.quaternion.copy(qFrom);
  ST.spreadRoot.updateMatrixWorld(true);
  const fromCenter=sharedTransitionBoundsCenter(vi,fromState,toStartState,fromPivotStep);
  keys.forEach(key=>{
    const from=fromState.get(key), to=toStartState.get(key);
    if(!(from&&from.vis&&to&&to.vis)) return;
    const entry=MODEL_STATE.registry.get(key); if(!entry) return;
    cellMeshes(entry,vi).forEach((mesh,index)=>{
      if(to.pos[index]) mesh.position.copy(to.pos[index]);
    });
  });
  cell.quaternion.copy(qTo);
  ST.spreadRoot.updateMatrixWorld(true);
  let toCenter=sharedTransitionBoundsCenter(vi,fromState,toStartState,toPivotStep);
  if(!toCenter&&toPivotStep!==fromPivotStep) toCenter=sharedTransitionBoundsCenter(vi,fromState,toStartState,fromPivotStep);
  saved.forEach(item=>{ item.mesh.position.copy(item.position); item.mesh.visible=item.visible; });
  cell.position.copy(basePosition);
  cell.quaternion.copy(baseQuaternion);
  ST.spreadRoot.updateMatrixWorld(true);
  return {basePosition,fromCenter,toCenter};
}

function pinSharedTransitionCenter(T:ConsumerPreviewTransition, cell:THREE.Object3D, desiredCenter:THREE.Vector3){
  if(!T.sharedCenterFrom||!T.sharedCenterTo||!T.cellBasePosition) return;
  cell.updateMatrixWorld(true);
  const split=!!T.pivotFramingDiffers;
  const live=sharedTransitionBoundsCentersFromRows(consumerTransitionRows(T),T.fromStep,T.toStep,split,cell);
  const actual=split
    ? (live.from&&live.to ? live.from.lerp(live.to,clamp(T.pivotSettle||0,0,1)) : (live.from||live.to))
    : live.from;
  if(!actual) return;
  const parent=cell.parent;
  const shift=parent
    ? parent.worldToLocal(desiredCenter.clone()).sub(parent.worldToLocal(actual.clone()))
    : desiredCenter.clone().sub(actual);
  cell.position.add(shift);
  cell.updateMatrixWorld(true);
}

function cameraRelativeCenter(center:THREE.Vector3|null, pose:CameraPose):CameraRelativeAnchor|null{
  if(!center||!pose||!pose.pos||!pose.target) return null;
  const forward=pose.target.clone().sub(pose.pos);
  if(forward.lengthSq()<1e-12) return null;
  forward.normalize();
  let right=forward.clone().cross(new THREE.Vector3(0,1,0));
  if(right.lengthSq()<1e-12) right=forward.clone().cross(new THREE.Vector3(0,0,1));
  if(right.lengthSq()<1e-12) return null;
  right.normalize();
  const up=right.clone().cross(forward).normalize();
  const delta=center.clone().sub(pose.pos), depth=delta.dot(forward);
  if(Math.abs(depth)<1e-9) return null;
  return {x:delta.dot(right)/depth,y:delta.dot(up)/depth,depth};
}

function centerFromCameraRelative(anchor:CameraRelativeAnchor, pose:CameraPose){
  const forward=pose.target.clone().sub(pose.pos).normalize();
  let right=forward.clone().cross(new THREE.Vector3(0,1,0));
  if(right.lengthSq()<1e-12) right=forward.clone().cross(new THREE.Vector3(0,0,1));
  right.normalize();
  const up=right.clone().cross(forward).normalize();
  return pose.pos.clone()
    .addScaledVector(forward,anchor.depth)
    .addScaledVector(right,anchor.x*anchor.depth)
    .addScaledVector(up,anchor.y*anchor.depth);
}

const PIVOT_COINCIDENT_WORLD_HOLD=true;
const PIVOT_COINCIDENT_MM=1;
function pivotHoldsCoincidentCenters(){
  try{ if((globalThis as {MONOLITH_PIVOT_DESCRIBE_COINCIDENT?:unknown}).MONOLITH_PIVOT_DESCRIBE_COINCIDENT) return false; }catch(_){}
  return PIVOT_COINCIDENT_WORLD_HOLD;
}
function sharedTransitionDesiredCenter(T:ConsumerPreviewTransition, settleProgress:number, pose:CameraPose){
  const fromCenter=must(T.sharedCenterFrom,'shared center from'), toCenter=must(T.sharedCenterTo,'shared center to');
  if(pivotHoldsCoincidentCenters()&&fromCenter.distanceTo(toCenter)<=PIVOT_COINCIDENT_MM) return fromCenter.clone();
  const from=cameraRelativeCenter(fromCenter,T.camFrom);
  const to=cameraRelativeCenter(toCenter,T.camTo);
  if(!from||!to) return fromCenter.clone().lerp(toCenter,settleProgress);
  const anchor={
    x:THREE.MathUtils.lerp(from.x,to.x,settleProgress),
    y:THREE.MathUtils.lerp(from.y,to.y,settleProgress),
    depth:THREE.MathUtils.lerp(from.depth,to.depth,settleProgress)
  };
  return centerFromCameraRelative(anchor,pose);
}

export const CAMERA_UNION_TRANSITION=false;
export const CAMERA_UNION_GROWTH=1.42;
const CAMERA_UNION_FLAT=0.02;
export function cameraUnionTransitionOn(){
  try{ if((globalThis as {MONOLITH_CAMERA_UNION_ON?:unknown}).MONOLITH_CAMERA_UNION_ON) return true; }catch(_){}
  try{ if(/(^|[?&])cameraunion=on(&|$)/i.test(String(location.search||''))) return true; }catch(_){}
  try{ if(typeof localStorage!=='undefined'&&localStorage.getItem('monolith.cameraUnion')==='on') return true; }catch(_){}
  if(!CAMERA_UNION_TRANSITION) return false;
  try{ if((globalThis as {MONOLITH_CAMERA_UNION_OFF?:unknown}).MONOLITH_CAMERA_UNION_OFF) return false; }catch(_){}
  try{ if(/(^|[?&])cameraunion=off(&|$)/i.test(String(location.search||''))) return false; }catch(_){}
  try{ if(typeof localStorage!=='undefined'&&localStorage.getItem('monolith.cameraUnion')==='off') return false; }catch(_){}
  return true;
}

export function unionTransitionTriggers(distFrom:number, distTo:number, distUnion:number){
  const wider=Math.max(distFrom,distTo);
  if(!(wider>0)||!(distUnion>0)) return false;
  return distUnion>=wider*CAMERA_UNION_GROWTH;
}

export function unionBlendWeight(progress:number){
  const s=Math.sin(Math.PI*clamp(progress,0,1));
  return s*s;
}

const UNION_APEX=0.5;

function unionApexCellTransform(T:ConsumerPreviewTransition, cell:THREE.Object3D){
  const camPos=ST.camera.position.clone(), camTarget=ST.controls.target.clone();
  const cellPos=cell.position.clone(), cellQuat=cell.quaternion.clone(), settle=T.pivotSettle;
  try{
    renderTransition(T,UNION_APEX);
    cell.updateMatrixWorld(true);
    return {position:cell.position.clone(),quaternion:cell.quaternion.clone()};
  } finally {
    T.pivotSettle=settle;
    cell.position.copy(cellPos); cell.quaternion.copy(cellQuat);
    ST.camera.position.copy(camPos); ST.controls.target.copy(camTarget);
    ST.camera.up.set(0,1,0); ST.camera.lookAt(ST.controls.target); ST.camera.updateMatrixWorld();
    applyConsumerState(CURSOR_STATE.cur,CURSOR_STATE.t);
    ST.spreadRoot.updateMatrixWorld(true);
  }
}

function unionTransitionFrame(T:ConsumerPreviewTransition, cell:THREE.Object3D):UnionFrameMeasurement|null{
  const vi=T.vi, fromStep=T.fromStep, toStep=T.toStep;
  const distFrom=T.camFrom.pos.distanceTo(T.camFrom.target), distTo=T.camTo.pos.distanceTo(T.camTo.target), wider=Math.max(distFrom,distTo);
  if(!(wider>0)) return null;
  if(T.camFrom.target.distanceTo(T.camTo.target)<=CAMERA_UNION_FLAT*wider&&Math.abs(distFrom-distTo)<=CAMERA_UNION_FLAT*wider) return null;
  const apex=unionApexCellTransform(T,cell);
  const cellPos=cell.position.clone(), cellQuat=cell.quaternion.clone();
  const union:FitSamplesResult={pts:[],box:new THREE.Box3()};
  try{
    cell.position.copy(apex.position); cell.quaternion.copy(apex.quaternion);
    appendFitSamples(union,authoredFitSamples(fromStep,(e,k)=>inVar(e,vi)&&inFocus(k,fromStep),{restore:false}));
    appendFitSamples(union,authoredFitSamples(toStep,(e,k)=>inVar(e,vi)&&inFocus(k,toStep),{restore:false}));
  } finally {
    cell.position.copy(cellPos); cell.quaternion.copy(cellQuat);
    applyConsumerState(CURSOR_STATE.cur,CURSOR_STATE.t);
    ST.spreadRoot.updateMatrixWorld(true);
  }
  if(!union.pts.length) return null;
  const framing=motionFramingOf(union,ISO,undefined,toStep,null);
  const distUnion=framing.pos.distanceTo(framing.target);
  return {pose:{pos:framing.pos,target:framing.target},distFrom,distTo,distUnion,ratio:distUnion/wider};
}

function attachUnionTransition(T:ConsumerPreviewTransition){
  T.union=null; T.unionActive=false;
  if(SURFACES_STATE.configOn||!cameraUnionTransitionOn()||!T.pivotFramingDiffers||T.crossSlide) return T;
  const slot=MODEL_STATE.cells[T.vi], cell=slot&&slot.group;
  if(!cell) return T;
  const saved:{mesh:THREE.Mesh;position:THREE.Vector3;quaternion:THREE.Quaternion;scale:THREE.Vector3;visible:boolean;spun:boolean|undefined}[]=[];
  MODEL_STATE.registry.forEach(entry=>{ cellMeshes(entry,T.vi).forEach(mesh=>{
    saved.push({mesh,position:mesh.position.clone(),quaternion:mesh.quaternion.clone(),scale:mesh.scale.clone(),visible:mesh.visible,spun:mesh.userData.spun});
  }); });
  try{
    T.union=unionTransitionFrame(T,cell);
    T.unionActive=!!T.union&&unionTransitionTriggers(T.union.distFrom,T.union.distTo,T.union.distUnion);
  } finally {
    saved.forEach(item=>{
      item.mesh.position.copy(item.position); item.mesh.quaternion.copy(item.quaternion); item.mesh.scale.copy(item.scale);
      item.mesh.visible=item.visible; item.mesh.userData.spun=item.spun;
    });
    ST.spreadRoot.updateMatrixWorld(true);
  }
  return T;
}

function inPlaceEntryAt(toStep:number, vi:number):ReadonlySet<string>{
  const steps=SEQUENCE_STATE.SEQ?.steps;
  return continuedMagazineEntryTargets(SEQUENCE_STATE.SEQ,toStep,at=>!!steps?.[at]&&stepAffectsVariant(steps[at],vi));
}

export function captureTransitionParams(toStep:number):ConsumerPreviewTransition|null{
  const vi=playbackVariant();
  if(vi==null) return null;
  const cell=MODEL_STATE.cells[vi]&&MODEL_STATE.cells[vi].group, sequence=SEQUENCE_STATE.SEQ;
  if(!cell||!sequence) return null;
  ST.camera.updateMatrixWorld();
  const camFrom={pos:ST.camera.position.clone(), target:ST.controls.target.clone()}, qFrom=cell.quaternion.clone();
  const fromState=captureConsumerTransitionState(vi,true);
  const qTo=cellQuatAt(toStep, vi), delta=orientDelta(cell, qFrom, qTo);
  cell.quaternion.copy(qTo);
  const authored=focusFitSamples(toStep,vi);
  const camTo=stepFraming(toStep,vi), R=Math.max(authored.box.getSize(new THREE.Vector3()).length()/2,1);
  applyConsumerState(toStep, 0);
  ST.spreadRoot.updateMatrixWorld(true);
  const toStartState=captureConsumerTransitionState(vi,true);
  cell.quaternion.copy(qFrom);
  applyConsumerState(CURSOR_STATE.cur, CURSOR_STATE.t);
  ST.spreadRoot.updateMatrixWorld(true);
  const sharedCenters=captureSharedOrientationCenters(cell,vi,qFrom,qTo,fromState,toStartState,CURSOR_STATE.cur,toStep);
  let overlap=false;
  fromState.forEach((f,k)=>{ if(f.vis){ const s=toStartState.get(k); if(s&&s.vis) overlap=true; } });
  const dur=Math.max(1,timelineBridgeDuration(sequence,toStep)), canvas=must(ST.canvas,'canvas');
  const slideD=R*3*Math.max(2.5, canvas.clientWidth/Math.max(1,canvas.clientHeight));
  const inPlaceEntry=inPlaceEntryAt(toStep,vi);
  return attachUnionTransition({ vi, fromStep:CURSOR_STATE.cur, toStep, dur, camFrom, camTo, qFrom, qTo, fromState, toStartState, slideD, inPlaceEntry, crossSlide:!overlap, pivotW:delta.pivotW, Rw:delta.Rw, cellBasePosition:sharedCenters.basePosition, sharedCenterFrom:sharedCenters.fromCenter, sharedCenterTo:sharedCenters.toCenter, pivotFramingDiffers:framingDiffersAt(CURSOR_STATE.cur,toStep,camFrom,camTo) });
}

export function captureRewind(previousStep?:number|null):ConsumerPreviewTransition|null{
  const vi=playbackVariant();
  if(vi==null) return null;
  const prev=previousStep==null?nextAffecting(vi,-1):previousStep, cell=MODEL_STATE.cells[vi]&&MODEL_STATE.cells[vi].group, sequence=SEQUENCE_STATE.SEQ;
  if(prev==null||!cell||!sequence) return null;
  ST.camera.updateMatrixWorld();
  const camTo={pos:ST.camera.position.clone(), target:ST.controls.target.clone()}, qTo=cell.quaternion.clone();
  const toStartState=captureConsumerTransitionState(vi,true);
  const qFrom=cellQuatAt(prev, vi), delta=orientDelta(cell, qFrom, qTo);
  cell.quaternion.copy(qFrom);
  const authored=focusFitSamples(prev,vi);
  const camFrom=stepFraming(prev,vi), R=Math.max(authored.box.getSize(new THREE.Vector3()).length()/2,1);
  applyConsumerState(prev, 1);
  ST.spreadRoot.updateMatrixWorld(true);
  const fromState=captureConsumerTransitionState(vi,true);
  cell.quaternion.copy(qTo);
  applyConsumerState(CURSOR_STATE.cur, CURSOR_STATE.t);
  ST.spreadRoot.updateMatrixWorld(true);
  const sharedCenters=captureSharedOrientationCenters(cell,vi,qFrom,qTo,fromState,toStartState,prev,CURSOR_STATE.cur);
  let overlap=false;
  fromState.forEach((f,k)=>{ if(f.vis){ const s=toStartState.get(k); if(s&&s.vis) overlap=true; } });
  const dur=Math.max(1,timelineBridgeDuration(sequence,CURSOR_STATE.cur));
  const canvas=must(ST.canvas,'canvas'), slideD=R*3*Math.max(2.5, canvas.clientWidth/Math.max(1,canvas.clientHeight));
  const inPlaceEntry=inPlaceEntryAt(CURSOR_STATE.cur,vi);
  return attachUnionTransition({ vi, fromStep:prev, toStep:CURSOR_STATE.cur, dur, camFrom, camTo, qFrom, qTo, fromState, toStartState, slideD, inPlaceEntry, crossSlide:!overlap, pivotW:delta.pivotW, Rw:delta.Rw, cellBasePosition:sharedCenters.basePosition, sharedCenterFrom:sharedCenters.fromCenter, sharedCenterTo:sharedCenters.toCenter, pivotFramingDiffers:framingDiffersAt(prev,CURSOR_STATE.cur,camFrom,camTo) });
}

export function runTransition(P:ConsumerPreviewTransition|null, mode:'fwd'|'back'|'hold', commit:()=>void){
  if(!P){ if(commit) commit(); return; }
  setPlayer('pvTrans', Object.assign({}, P, {t0:performance.now(), mode, commit}));
  setPlayer('playing', false);
  ST.hooks?.requestFrame?.();
}

export function returnToDefaultThen(then:()=>void){
  const vi=playbackVariant(), sequence=SEQUENCE_STATE.SEQ;
  if(vi==null || !PLAYER_STATE.animOn || !sequence){ then(); return; }
  let def=previewDefaultFrame(CURSOR_STATE.cur,vi);
  if(!def){
    const framing=stepFraming(CURSOR_STATE.cur,vi);
    if(!framing.R){ then(); return; }
    def=framing;
    rememberPreviewDefaultFrame(CURSOR_STATE.cur,vi,def);
  }
  const curP=ST.camera.position.clone(), curT=ST.controls.target.clone();
  if(curP.distanceTo(def.pos)<2 && curT.distanceTo(def.target)<2){ then(); return; }
  setPlayer('camTween', { fromP:curP, toP:def.pos.clone(), fromT:curT, toT:def.target.clone(), t0:performance.now(), dur:300, then });
  setPlayer('playing', false);
  ST.hooks?.requestFrame?.();
}

export function tickCamTween(){
  const T=PLAYER_STATE.camTween;
  if(!T) return;
  const k=ease(Math.min(1,(performance.now()-T.t0)/T.dur));
  ST.camera.position.lerpVectors(T.fromP, T.toP, k);
  ST.controls.target.lerpVectors(T.fromT, T.toT, k);
  ST.camera.lookAt(ST.controls.target);
  if(k>=1){ const then=T.then; setPlayer('camTween', null); then(); }
}

export function startPreviewTransition(toStep:number, then:()=>void, wrap:boolean){
  const vi=playbackVariant(), sequence=SEQUENCE_STATE.SEQ;
  if(vi==null||!sequence){ then(); return; }
  let delay=timelineBridgeDuration(sequence,toStep);
  if(wrap&&delay<=0) delay=MIN_INTER_STEP_BRIDGE_MS;
  if(wrap) delay*=3;
  if(delay<=0){ then(); return; }
  if(!PLAYER_STATE.animOn){ setPlayer('pvTrans', { t0:performance.now(), dur:delay, mode:'hold', commit:then }); setPlayer('playing', false); ST.hooks?.requestFrame?.(); return; }
  const P=captureTransitionParams(toStep);
  if(!P){ then(); return; }
  if(wrap) P.crossSlide=true;
  P.dur=Math.max(P.dur,delay);
  runTransition(P, 'fwd', then);
}

export function tickPreviewTransition(){
  const T=PLAYER_STATE.pvTrans;
  if(!T||T.mode==='builder-fwd') return;
  const p=(performance.now()-T.t0)/T.dur;
  let fp, done=false;
  if(T.mode==='hold'){ if(p>=1){ const c=T.commit; setPlayer('pvTrans', null); c(); } return; }
  if(T.mode==='back'){ fp=1-Math.min(1,p); if(p>=1) done=true; }
  else { fp=Math.min(1,p); if(p>=1) done=true; }
  renderTransition(T, fp);
  if(done){ const c=T.commit; setPlayer('pvTrans', null); c(); }
}

function consumerTransitionRows(T:ConsumerPreviewTransition):TransitionRow[]{
  if(T._consumerRows
    && T._consumerRowsRegistry===MODEL_STATE.registry
    && T._consumerRowsRegistryRevision===narrationDuplicateRegistryRevision()
    && T._consumerRowsFrom===T.fromState
    && T._consumerRowsTo===T.toStartState
    && T._consumerRowsFromSize===T.fromState.size
    && T._consumerRowsToSize===T.toStartState.size) return T._consumerRows;
  const keys=new Set([...T.fromState.keys(),...T.toStartState.keys()]), rows:TransitionRow[]=[];
  keys.forEach(key=>{
    const from=T.fromState.get(key), to=T.toStartState.get(key);
    if(!(from&&from.vis)&&!(to&&to.vis)) return;
    const entry=MODEL_STATE.registry.get(key);
    if(!entry||!inVar(entry,T.vi)) return;
    const meshes=consumerTransitionMeshes(entry,key,T.vi);
    if(meshes.length) rows.push({key,meshes,from,to});
  });
  T._consumerRowsRegistry=MODEL_STATE.registry;
  T._consumerRowsRegistryRevision=narrationDuplicateRegistryRevision();
  T._consumerRowsFrom=T.fromState;
  T._consumerRowsTo=T.toStartState;
  T._consumerRowsFromSize=T.fromState.size;
  T._consumerRowsToSize=T.toStartState.size;
  T._consumerRows=rows;
  return rows;
}

const _unionBasePos=new THREE.Vector3(), _unionBaseTarget=new THREE.Vector3();
const _unionBasePose:CameraPose={pos:_unionBasePos,target:_unionBaseTarget};
const _consumerTransitionRight=new THREE.Vector3();
const _consumerTransitionLocalRight=new THREE.Vector3();
const _consumerTransitionParentQ=new THREE.Quaternion();

export function renderTransition(T:ConsumerPreviewTransition, fp:number){
  if(SURFACES_STATE.configOn){ applyCanonicalConfigureState(); return; }
  const flatFrom=orthographicAt(T.fromStep,T.vi), flatTo=orthographicAt(T.toStep,T.vi);
  useCam((fp>=1 ? flatTo : fp<=0 ? flatFrom : flatFrom&&flatTo) ? ST.cameraO : ST.cameraP);
  markSceneForeign();
  restoreConfigureBaseline();
  const cw=must(MODEL_STATE.cells[T.vi],'cell '+T.vi).group, th=1/3;
  const inA=fp<th, inC=fp>=2*th;
  const aProg=ease(clamp(fp*3,0,1)), turnProg=ease(clamp(fp*3-1,0,1)), cProg=ease(clamp(fp*3-2,0,1));
  const cp=ease(clamp(fp,0,1));
  const oneProgressLaw=!T.crossSlide&&!!T.pivotFramingDiffers&&!!T.sharedCenterFrom&&!!T.sharedCenterTo;
  ST.camera.position.lerpVectors(T.camFrom.pos, T.camTo.pos, cp);
  ST.controls.target.lerpVectors(T.camFrom.target, T.camTo.target, cp);
  _unionBasePos.copy(ST.camera.position); _unionBaseTarget.copy(ST.controls.target);
  const unionPose=(!T.crossSlide&&T.unionActive&&T.union)?T.union.pose:null;
  if(unionPose){
    const w=unionBlendWeight(cp);
    if(w>1e-9){ ST.camera.position.lerp(unionPose.pos,w); ST.controls.target.lerp(unionPose.target,w); }
  }
  ST.camera.up.set(0,1,0);
  if(T.cellBasePosition) cw.position.copy(T.cellBasePosition);
  if(T.crossSlide) cw.quaternion.copy(inA ? T.qFrom : T.qTo);
  else cw.quaternion.slerpQuaternions(T.qFrom, T.qTo, oneProgressLaw?cp*cp:turnProg);
  ST.camera.lookAt(ST.controls.target);
  if(ST.camera instanceof THREE.OrthographicCamera) matchOrthographic(ST.camera);
  ST.camera.updateMatrixWorld();
  const ce=ST.camera.matrixWorld.elements;
  _consumerTransitionRight.set(ce[0],ce[1],ce[2]).normalize();
  const rightIn=(m:THREE.Mesh)=>m.parent
    ? _consumerTransitionLocalRight.copy(_consumerTransitionRight).applyQuaternion(m.parent.getWorldQuaternion(_consumerTransitionParentQ).invert())
    : _consumerTransitionLocalRight.copy(_consumerTransitionRight);
  consumerTransitionRows(T).forEach(row=>{
    const ms=row.meshes, f=row.from, s=row.to, fv=f&&f.vis, sv=s&&s.vis;
    if(T.crossSlide){
      if(inA){
        if(fv) ms.forEach((m,i)=>{ m.visible=true; m.position.copy(at(f.pos,i)).addScaledVector(rightIn(m), -T.slideD*aProg); meshOpacity(m,1); });
        else ms.forEach(m=>m.visible=false);
      } else if(inC){
        if(sv) ms.forEach((m,i)=>{ m.visible=true; m.position.copy(at(s.pos,i)).addScaledVector(rightIn(m), T.slideD*(1-cProg)); meshOpacity(m,1); });
        else ms.forEach(m=>m.visible=false);
      } else ms.forEach(m=>m.visible=false);
    } else {
      if(!sv){
        if(fv&&inA) ms.forEach((m,i)=>{ m.visible=true; m.position.copy(at(f.pos,i)).addScaledVector(rightIn(m), -T.slideD*aProg); meshOpacity(m,1); });
        else ms.forEach(m=>m.visible=false);
        return;
      }
      if(!fv){
        if(T.inPlaceEntry?.has(row.key)) ms.forEach((m,i)=>{ m.visible=inC; m.position.copy(at(s.pos,i)); meshOpacity(m,inC?cProg:1); });
        else if(!inC) ms.forEach(m=>m.visible=false);
        else ms.forEach((m,i)=>{ m.visible=true; m.position.copy(at(s.pos,i).clone().addScaledVector(rightIn(m), T.slideD*(1-cProg))); meshOpacity(m,1); });
      } else {
        ms.forEach((m,i)=>{ m.visible=true; m.position.copy(at(f.pos,i).clone().lerp(at(s.pos,i), inC?cProg:0)); meshOpacity(m,1); });
      }
    }
  });
  if(!T.crossSlide&&T.sharedCenterFrom&&T.sharedCenterTo){
    const settle=oneProgressLaw?cp:(inC?cProg:0);
    T.pivotSettle=settle;
    const desiredCenter=sharedTransitionDesiredCenter(T,settle,_unionBasePose);
    pinSharedTransitionCenter(T,cw,desiredCenter);
  }
  if(fp>=1) rememberPreviewDefaultFrame(T.toStep,T.vi,T.camTo);
}
