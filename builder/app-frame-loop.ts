import { syncFrameLayer } from '../core/frame-scene.js';
import { ST } from '../core/state.js';
import { PLAYER_STATE } from '../core/state-player.js';
import { CURSOR_STATE } from '../core/state-cursor.js';
import { SURFACES_STATE } from '../core/state-surfaces.js';
import { must } from '../core/checked.js';
import { builderPixelRatio } from '../core/scene.js';
import { useCam } from '../core/camera-fit.js';
import { fitAll, fitStagePreview, tickCamTween, tickPreviewTransition } from '../core/consumer-fit.js';
import { applyViewComposition, ensureViewComposition, refreshViewComposition } from '../core/viewport-safe.js';
import { applyLight } from '../core/appearance.js';
import { spaceMouseMotionActive, tickSpaceMouse } from '../core/spacemouse.js';
import { scrimScissor, syncSceneArea } from '../core/viewport.js';
import { syncIslandCorner } from '../core/island-corner.js';
import { syncIslandFrame } from '../core/island-frame.js';
import { bootComplete, introduction, configureShowcase, frameCfg, refitConfigureHome } from './app.js';
import { syncTransportEnd } from './app-island.js';
import { updateMoveHighlight } from './app-highlight.js';
import { manualJobsActive, tickManualJobs, tickPlay } from './app-playback.js';

const BUILDER_IDLE_HEARTBEAT_MS=1000;
let _composeRefitPending=false;

export function requestBuilderFrame(){
  if(!bootComplete||window.__stop) return;
  if(ST._idleFrameTimer){ clearTimeout(ST._idleFrameTimer); ST._idleFrameTimer=0; }
  if(!ST._frameRequest) ST._frameRequest=requestAnimationFrame(frame);
  armFrameWatchdog();
}
function armFrameWatchdog(){
  if(ST._frameWatchdog||window.__stop) return;
  ST._frameWatchdog=window.setTimeout(()=>{
    ST._frameWatchdog=0;
    if(window.__stop) return;
    if(ST._frameRequest&&builderFramesActive()){
      cancelAnimationFrame(ST._frameRequest); ST._frameRequest=0;
      frame();
    }
    if(builderFramesActive()) armFrameWatchdog();
  },250);
}
function scheduleBuilderHeartbeat(){
  if(window.__stop||ST._frameRequest||ST._idleFrameTimer) return;
  ST._idleFrameTimer=window.setTimeout(()=>{ ST._idleFrameTimer=0; requestBuilderFrame(); },BUILDER_IDLE_HEARTBEAT_MS);
}
function builderFramesActive(now=performance.now()){
  const showcase=configureShowcase.status().state;
  return !PLAYER_STATE.paused&&!!(PLAYER_STATE.camTween||PLAYER_STATE.pvTrans||PLAYER_STATE.playing||manualJobsActive()||spaceMouseMotionActive(now)||showcase==='spinning'||showcase==='returning'||introduction.active());
}
export function invalidate(n = 2): void { ST.needsRender=Math.max(Number(ST.needsRender)||0,n||2); requestBuilderFrame(); }

function refitForComposition(){
  if(PLAYER_STATE.playing||PLAYER_STATE.camTween||PLAYER_STATE.pvTrans){ _composeRefitPending=true; ST._resizeDirty=true; return; }
  _composeRefitPending=false;
  try{
    if(SURFACES_STATE.configOn){ frameCfg(); refitConfigureHome(); return; }
    if(SURFACES_STATE.builderPreview) fitStagePreview(CURSOR_STATE.previewVariant);
    else fitAll();
  }catch(_){}
}

function resize(force=false){
  if(!force&&!ST._resizeDirty) return false;
  ST._resizeDirty=false;
  syncIslandFrame();
  syncIslandCorner();
  syncSceneArea();
  const canvas=must(ST.canvas,'Builder canvas');
  const pixelRatio=builderPixelRatio();
  if(Math.abs(ST.renderer.getPixelRatio()-pixelRatio)>1e-6) ST.renderer.setPixelRatio(pixelRatio);
  const w=canvas.clientWidth, h=canvas.clientHeight, pr=ST.renderer.getPixelRatio();
  const resized=w>0 && h>0 && (canvas.width!==Math.round(w*pr)||canvas.height!==Math.round(h*pr));
  if(resized) ST.renderer.setSize(w,h,false);   // updateStyle=false: the CSS block owns the element's box
  const cut=scrimScissor(canvas), wasCut=ST.renderer.getScissorTest();
  if(cut) ST.renderer.setScissor(cut.x, cut.y, cut.w, cut.h);
  ST.renderer.setScissorTest(!!cut);
  if(cut||wasCut) ST.needsRender=Math.max(Number(ST.needsRender)||0,2);
  const recomposed=refreshViewComposition();
  if(!resized&&!recomposed){ if(_composeRefitPending) refitForComposition(); return false; }
  if(ST.camera){
    if(!introduction.active()) applyViewComposition(ST.camera);
    ST.camera.updateProjectionMatrix();
  }
  ST.needsRender=Math.max(Number(ST.needsRender)||0,2);
  if(recomposed) refitForComposition();
  return true;
}

function frame(now=performance.now()){
  ST._frameRequest=0;
  if(window.__stop) return;
  resize();
  if(!SURFACES_STATE.builderPreview) useCam(ST.cameraP);
  syncTransportEnd();
  if(!PLAYER_STATE.paused){
    if(PLAYER_STATE.camTween) tickCamTween();
    else if(PLAYER_STATE.pvTrans) tickPreviewTransition();
    else if(PLAYER_STATE.playing) tickPlay();
    else tickManualJobs();
  }
  const spaceMoved=tickSpaceMouse(now);
  if(spaceMoved) configureShowcase.noteViewportInput(now);
  const showcaseMoved=configureShowcase.tick(now);
  const introMoved=introduction.tick(now);
  const controlsMoved=!PLAYER_STATE.pvTrans&&!PLAYER_STATE.camTween&&ST.controls?!!ST.controls.update():false;
  updateMoveHighlight();
  const p=ST.camera.position, q=ST.camera.quaternion;
  const sig=p.x.toFixed(2)+','+p.y.toFixed(2)+','+p.z.toFixed(2)+','+q.x.toFixed(4)+','+q.y.toFixed(4)+','+q.z.toFixed(4)+','+q.w.toFixed(4)+','+(ST.camera.zoom||1);
  const cameraChanged=sig!==ST._camSig;
  if(cameraChanged) applyLight();
  if(PLAYER_STATE.playing||PLAYER_STATE.pvTrans||PLAYER_STATE.camTween||manualJobsActive()||showcaseMoved||introMoved||cameraChanged||ST.needsRender>0){
    ST._camSig=sig;
    if(ST.needsRender>0) ST.needsRender--;
    ST.renderCount++;
    if(!introduction.active()) ensureViewComposition(ST.camera);
    if(ST.renderer&&ST.scene&&ST.camera){ syncFrameLayer(ST.camera); ST.renderer.render(ST.scene, ST.camera); }
  }
  if(builderFramesActive(now)||controlsMoved||cameraChanged||ST.needsRender>0||PLAYER_STATE._fade.size) requestBuilderFrame();
  else scheduleBuilderHeartbeat();
}
