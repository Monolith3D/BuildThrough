import { syncFrameLayer } from '../core/frame-scene.js';
import * as THREE from 'three';
import { ST } from '../core/state.js';
import { PLAYER_STATE, setPlayer } from '../core/state-player.js';
import { CURSOR_STATE } from '../core/state-cursor.js';
import { SURFACES_STATE } from '../core/state-surfaces.js';
import { SEQUENCE_STATE } from '../core/state-sequence.js';
import { MODEL_STATE } from '../core/state-model.js';
import { applyConsumerMotionJobs, applyConsumerState, consumerStepTiming } from '../core/consumer-player.js';
import { playbackMagazinePeerKeys } from '../core/playback-units.js';
import { captureRewind, returnToDefaultThen, runTransition, tickCamTween, tickPreviewTransition } from '../core/consumer-fit.js';
import { recordReach } from '../core/store.js';
import { stepHasResolvedFaceHighlights } from '../core/scoped-operations.js';
import { $ } from './app.js';
import { requestBuilderFrame, invalidate } from './app-frame-loop.js';
import { stepStill } from './app-island.js';
import { syncStageTracker } from './app-tracker.js';
import { type HighlightUnit, clearMoveHighlight, updateMoveHighlight } from './app-highlight.js';
import { setProgress, setFrameProgress, previewStepIndexes, displayedStep, chainNext, adjacentPreviewStep, atPreviewEnd, go, continueChain, transitionIntoStep } from './app-stage-nav.js';

export interface ManualMotionJob extends HighlightUnit {
  step: number;
  highlightKeys: string[];
  dir: number;
  t0: number;
  dur: number;
  q?: number;
}

interface StopPlayOptions {
  clearAll?: boolean;
  clearTransitions?: boolean;
}

function playLabel(): string {
  if(PLAYER_STATE.paused) return 'Resume';
  if(PLAYER_STATE.playing||PLAYER_STATE.pvTrans||PLAYER_STATE.camTween) return 'Pause';
  return CURSOR_STATE.t>=0.999 ? 'Replay' : 'Play';
}

export function updatePlayLabel(): void {
  const playLbl=$('playLbl');
  if(playLbl) playLbl.textContent=playLabel();
}

function busy(): boolean {
  return !!(PLAYER_STATE.playing || PLAYER_STATE.pvTrans || PLAYER_STATE.camTween);
}

function expireStaleMotion(): void {
  if(PLAYER_STATE.paused) return;
  if(PLAYER_STATE.camTween) tickCamTween();
  if(PLAYER_STATE.pvTrans) tickPreviewTransition();
  tickManualJobs();
}

export function clearManualJobs(): void {
  setPlayer('manualJobs', []);
}

export function manualJobsActive(): boolean {
  return !!(PLAYER_STATE.manualJobs&&PLAYER_STATE.manualJobs.length);
}

export function tickManualJobs(): boolean {
  if(!manualJobsActive()) return false;
  const now=performance.now(), active: ManualMotionJob[]=[];
  setPlayer('manualJobs', PLAYER_STATE.manualJobs.filter((job: ManualMotionJob)=>{
    if(job.step!==CURSOR_STATE.cur) return false;
    const dur=Math.max(1, job.dur||600), age=now-job.t0;
    if(age>=dur) return false;
    active.push(Object.assign({}, job, {q:job.dir<0 ? 1-age/dur : age/dur}));
    return true;
  }));
  if(!active.length){
    syncStageTracker();
    applyConsumerState(CURSOR_STATE.cur, CURSOR_STATE.t);
    if(!PLAYER_STATE.playing){
      if(CURSOR_STATE.t>=0.999) continueChain(1);
      else if(CURSOR_STATE.t<=0.001) continueChain(-1);
    }
    return false;
  }
  applyConsumerState(CURSOR_STATE.cur, CURSOR_STATE.t);
  applyConsumerMotionJobs(CURSOR_STATE.cur, active);
  return true;
}

function launchManualUnit(unit: HighlightUnit | undefined, dir: number): boolean {
  if(!unit) return false;
  const sp=PLAYER_STATE.annoSpan||1, T=consumerStepTiming(CURSOR_STATE.cur);
  const keys=playbackMagazinePeerKeys(CURSOR_STATE.cur,CURSOR_STATE.previewVariant,unit.keys);
  PLAYER_STATE.manualJobs.push({
    step:CURSOR_STATE.cur,
    keys,
    highlightKeys:[...unit.keys],
    win:[unit.win[0],unit.win[1]],
    name:unit.name,
    dir:dir<0?-1:1,
    t0:performance.now(),
    dur:Math.max(1, T.dur||((unit.win[1]-unit.win[0])||600))
  });
  setProgress((dir<0 ? unit.win[0] : unit.win[1])/sp, {render:false});
  tickManualJobs();
  updateMoveHighlight();
  if(ST.renderer&&ST.scene&&ST.camera){ syncFrameLayer(ST.camera); ST.renderer.render(ST.scene, ST.camera); }
  requestBuilderFrame();
  return true;
}

interface RewindPose { mesh: THREE.Object3D; p0: THREE.Vector3; q0: THREE.Quaternion; p1: THREE.Vector3; q1: THREE.Quaternion }
let rewindPoses: RewindPose[]=[];
let rewindStart=0, rewindDuration=1;

export function rewinding(): boolean { return rewindPoses.length>0; }

function beginRewind(): void {
  if(!SURFACES_STATE.builderPreview) return;
  const span=PLAYER_STATE.annoSpan||consumerStepTiming(CURSOR_STATE.cur).span||1, tt=CURSOR_STATE.t*span, t=CURSOR_STATE.t;
  const longest=Math.max(0,...PLAYER_STATE.hlUnits.filter((unit: HighlightUnit)=>unit.win[0]<tt-1).map((unit: HighlightUnit)=>Math.min(tt,unit.win[1])-unit.win[0]));
  const back=Math.max(1,longest>0?longest/2:tt/2);
  beginPlay(-1, Math.max(1e-6,tt)/back);
  rewindDuration=back;
  if(!PLAYER_STATE.animOn||tt<=1) return;
  const meshes: THREE.Object3D[]=[], seen=new Set<THREE.Object3D>();
  PLAYER_STATE.hlUnits.forEach((unit: HighlightUnit)=>unit.keys.forEach((key: string)=>{
    const entry=MODEL_STATE.registry.get(key);
    (entry&&entry.meshes||[]).forEach((mesh: THREE.Object3D)=>{ if(!seen.has(mesh)){ seen.add(mesh); meshes.push(mesh); } });
  }));
  if(!meshes.length) return;
  const poses: RewindPose[]=meshes.map(mesh=>({mesh, p0:mesh.position.clone(), q0:mesh.quaternion.clone(), p1:new THREE.Vector3(), q1:new THREE.Quaternion()}));
  applyConsumerState(CURSOR_STATE.cur, 0);
  poses.forEach(pose=>{ pose.p1.copy(pose.mesh.position); pose.q1.copy(pose.mesh.quaternion); });
  applyConsumerState(CURSOR_STATE.cur, t);
  rewindPoses=poses.filter(pose=>pose.p0.distanceToSquared(pose.p1)>1e-10||pose.q0.angleTo(pose.q1)>1e-6);
  rewindStart=performance.now();
  drawRewind();
}

function drawRewind(): void {
  if(!rewindPoses.length) return;
  const s=Math.max(0,Math.min(1,(performance.now()-rewindStart)/rewindDuration));
  const e=0.5-0.5*Math.cos(Math.PI*s);
  rewindPoses.forEach(pose=>{
    pose.mesh.position.lerpVectors(pose.p0,pose.p1,e);
    pose.mesh.quaternion.slerpQuaternions(pose.q0,pose.q1,e);
  });
}

export function beginPlay(dir=1, speed=1): void {
  if(!SURFACES_STATE.builderPreview) return;
  clearManualJobs();
  rewindPoses=[];
  setPlayer('playGate', null);
  setPlayer('playing', true);
  setPlayer('paused', false);
  setPlayer('playDir', dir<0?-1:1);
  setPlayer('playSpan', (PLAYER_STATE.animOn?consumerStepTiming(CURSOR_STATE.cur).span:1)/(speed||1));
  setPlayer('playStart', performance.now()-(PLAYER_STATE.playDir>0?CURSOR_STATE.t:(1-CURSOR_STATE.t))*PLAYER_STATE.playSpan);
  updatePlayLabel();
  invalidate();
}

function pauseAll(): void {
  if(PLAYER_STATE.paused || !(PLAYER_STATE.playing||PLAYER_STATE.pvTrans||PLAYER_STATE.camTween)) return;
  setPlayer('paused', true);
  setPlayer('pausedAt', performance.now());
  updatePlayLabel();
}

function resumeAll(): void {
  if(!PLAYER_STATE.paused) return;
  const dt=performance.now()-PLAYER_STATE.pausedAt;
  setPlayer('paused', false);
  setPlayer('playStart', PLAYER_STATE.playStart + dt);
  if(PLAYER_STATE.pvTrans&&PLAYER_STATE.pvTrans.t0!=null) PLAYER_STATE.pvTrans.t0+=dt;
  if(PLAYER_STATE.camTween&&PLAYER_STATE.camTween.t0!=null) PLAYER_STATE.camTween.t0+=dt;
  updatePlayLabel();
}

export function stopPlay(opts: StopPlayOptions = {}): void {
  backAfterRewind=false;
  rewindPoses=[];
  setPlayer('playing', false);
  clearManualJobs();
  if(opts.clearAll!==false) setPlayer('playAll', false);
  setPlayer('paused', false);
  setPlayer('replayPhase', 0);
  setPlayer('playGate', null);
  setPlayer('replayEndGate', null);
  if(opts.clearTransitions!==false){
    setPlayer('pvTrans', null);
    setPlayer('camTween', null);
  }
  updatePlayLabel();
  syncPlayAll();
}

export function syncPlayAll(): void {
  const b=$('playAll'); if(b) b.classList.toggle('on', PLAYER_STATE.playAll);
}

export function tickPlay(): void {
  if(!PLAYER_STATE.playing||PLAYER_STATE.paused) return;
  const q=(performance.now()-PLAYER_STATE.playStart)/PLAYER_STATE.playSpan;
  if(PLAYER_STATE.playGate!=null && (PLAYER_STATE.playDir>0 ? q>=PLAYER_STATE.playGate : (1-q)<=PLAYER_STATE.playGate)){
    const g=PLAYER_STATE.playGate;
    setPlayer('playGate', null);
    setFrameProgress(g);
    if(PLAYER_STATE.replayPhase===1){
      setPlayer('replayPhase', 2);
      beginPlay(PLAYER_STATE.replayHome>0?1:-1, 1);
      if(PLAYER_STATE.replayEndGate!=null && PLAYER_STATE.replayEndGate<0.999) setPlayer('playGate', PLAYER_STATE.replayEndGate);
      setPlayer('replayEndGate', null);
      return;
    }
    if(PLAYER_STATE.replayPhase===2) setPlayer('replayPhase', 0);
    setPlayer('playing', false);
    updatePlayLabel();
    return;
  }
  if(q>=1){
    setFrameProgress(PLAYER_STATE.playDir>0?1:0);
    recordReach(displayedStep(CURSOR_STATE.cur));
    if(PLAYER_STATE.replayPhase===1 && PLAYER_STATE.playDir<0 && continueChain(-1, 2)){ beginRewind(); return; }
    if(PLAYER_STATE.replayPhase===1){
      setPlayer('replayPhase', 2);
      beginPlay(PLAYER_STATE.replayHome>0?1:-1, 1);
      if(PLAYER_STATE.replayEndGate!=null && PLAYER_STATE.replayEndGate<0.999) setPlayer('playGate', PLAYER_STATE.replayEndGate);
      setPlayer('replayEndGate', null);
      return;
    }
    if(PLAYER_STATE.replayPhase===2 && PLAYER_STATE.playDir>0 && continueChain(1)) return;
    if(PLAYER_STATE.replayPhase===2){
      setPlayer('replayPhase', 0);
      if(!PLAYER_STATE.playAll){
        setPlayer('playing', false);
        updatePlayLabel();
        return;
      }
    }
    if(continueChain(PLAYER_STATE.playDir>0?1:-1)){ if(PLAYER_STATE.playDir<0&&backAfterRewind) beginRewind(); return; }
    const nx=PLAYER_STATE.playDir>0 ? adjacentPreviewStep(1) : null;
    if(PLAYER_STATE.playDir>0 && PLAYER_STATE.playAll && nx!=null){
      returnToDefaultThen(()=>transitionIntoStep(nx, ()=>beginPlay(1)));
      return;
    }
    if(PLAYER_STATE.playDir<0 && backAfterRewind){
      stopPlay();
      const prev=adjacentPreviewStep(-1);
      if(prev!=null) rewindIntoStep(prev);
      return;
    }
    const ended=PLAYER_STATE.playDir>0 && atPreviewEnd();
    if(ended&&PLAYER_STATE.playAll&&PLAYER_STATE.repeatAll){
      const first=previewStepIndexes()[0];
      if(first!=null){
        returnToDefaultThen(()=>transitionIntoStep(first,()=>beginPlay(1),true));
        return;
      }
    }
    stopPlay();
  } else {
    setFrameProgress(PLAYER_STATE.playDir>0?q:1-q);
    drawRewind();
  }
}

function replayCurrentStep(): boolean {
  if(!SURFACES_STATE.builderPreview || busy() || !PLAYER_STATE.animOn) return false;
  const head=displayedStep(CURSOR_STATE.cur);
  if(head!==CURSOR_STATE.cur||chainNext(CURSOR_STATE.cur)!=null){
    setPlayer('playAll', false); syncPlayAll();
    setPlayer('replayHome', 1);
    setPlayer('replayPhase', 1);
    setPlayer('replayEndGate', null);
    setPlayer('playGate', null);
    beginRewind();
    return true;
  }
  if(!PLAYER_STATE.substepsOn){
    if(CURSOR_STATE.t<0.999) return false;
    setPlayer('playAll', false); syncPlayAll();
    setPlayer('replayHome', 1);
    setPlayer('replayPhase', 1);
    setPlayer('replayEndGate', null);
    setPlayer('playGate', null);
    beginRewind();
    return true;
  }
  const sp=PLAYER_STATE.annoSpan||1, tt=CURSOR_STATE.t*sp;
  let unit=null;
  if(CURSOR_STATE.t>=0.999) unit=PLAYER_STATE.hlUnits[PLAYER_STATE.hlUnits.length-1];
  else unit=[...PLAYER_STATE.hlUnits].reverse().find((candidate: HighlightUnit)=>Math.abs(candidate.win[1]-tt)<=1)
    || PLAYER_STATE.hlUnits.find((candidate: HighlightUnit)=>tt>candidate.win[0]+1 && tt<candidate.win[1]-1);
  if(!unit) return false;
  setPlayer('playAll', false);
  syncPlayAll();
  setPlayer('replayHome', 1);
  setPlayer('replayPhase', 1);
  setPlayer('replayEndGate', Math.min(1, unit.win[1]/sp));
  beginPlay(-1, 2);
  if(unit.win[0]>1) setPlayer('playGate', Math.max(0, unit.win[0]/sp));
  return true;
}

let backAfterRewind=false;

function rewindIntoStep(prev: number): void {
  clearMoveHighlight();
  if(!PLAYER_STATE.animOn){ go(prev,1); return; }
  const P=captureRewind(prev);
  if(P) runTransition(P, 'back', ()=>{ go(prev,1,{fit:false,render:false,highlight:false}); });
  else go(prev,1);
}

function playLandedStep(): void {
  if(!SURFACES_STATE.builderPreview||!PLAYER_STATE.animOn) return;
  if(stepStill(CURSOR_STATE.cur)){ setProgress(1); return; }
  if(PLAYER_STATE.substepsOn){
    const first=PLAYER_STATE.hlUnits.find((unit: HighlightUnit)=>unit.win[1]>1);
    if(launchManualUnit(first, 1)) return;
  }
  beginPlay(1);
}

function advanceIntoStep(nx: number): void {
  if(PLAYER_STATE.animOn) returnToDefaultThen(()=>transitionIntoStep(nx, playLandedStep));
  else go(nx);
}

function stepPreview(dir: number): void {
  if(!SURFACES_STATE.builderPreview) return;
  if(PLAYER_STATE.paused) stopPlay();
  backAfterRewind=false;
  expireStaleMotion();
  if(busy()) return;
  setPlayer('playAll', false);
  syncPlayAll();
  if(!PLAYER_STATE.substepsOn){
    if(dir>0&&CURSOR_STATE.t<0.999&&stepStill(CURSOR_STATE.cur)) setProgress(1,{render:false});
    if(dir<0&&CURSOR_STATE.t>0.001&&stepStill(CURSOR_STATE.cur)) setProgress(0,{render:false});
    if(dir>0){
      if(CURSOR_STATE.t<0.999){ clearManualJobs(); if(PLAYER_STATE.animOn) beginPlay(1); else setProgress(1); return; }
      if(manualJobsActive()) return;
      if(continueChain()) return;
      const nx=adjacentPreviewStep(1);
      if(nx!=null) advanceIntoStep(nx);
      return;
    }
    if(manualJobsActive()) return;
    if(CURSOR_STATE.t>0.001){
      clearManualJobs();
      if(!PLAYER_STATE.animOn){ setProgress(0); return; }
      backAfterRewind=adjacentPreviewStep(-1)!=null;
      beginRewind();
      return;
    }
    backAfterRewind=PLAYER_STATE.animOn&&adjacentPreviewStep(-1)!=null;
    if(continueChain(-1)){ if(PLAYER_STATE.animOn) beginRewind(); return; }
    backAfterRewind=false;
    const prev=adjacentPreviewStep(-1);
    if(prev!=null) rewindIntoStep(prev);
    return;
  }
  if(dir>0){
    if(CURSOR_STATE.t<0.999&&stepStill(CURSOR_STATE.cur)) setProgress(1,{render:false});
    if(!PLAYER_STATE.animOn){
      if(CURSOR_STATE.t<0.999){
        const sp=PLAYER_STATE.annoSpan||1, tt=CURSOR_STATE.t*sp, u=PLAYER_STATE.hlUnits.find((unit: HighlightUnit)=>unit.win[1]>tt+1);
        if(u){ setProgress(Math.min(1, u.win[1]/sp)); return; }
        setProgress(1);
        if(continueChain()) return;
        const nx=adjacentPreviewStep(1);
        if(nx!=null) go(nx);
        return;
      }
      if(continueChain()) return;
      const nx=adjacentPreviewStep(1);
      if(nx!=null){ go(nx); return; }
      return;
    }
    if(CURSOR_STATE.t<0.999){
      const sp=PLAYER_STATE.annoSpan||1, tt=CURSOR_STATE.t*sp, u=PLAYER_STATE.hlUnits.find((unit: HighlightUnit)=>unit.win[1]>tt+1);
      if(launchManualUnit(u, 1)) return;
      setProgress(1);
      if(continueChain()) return;
      const nx=adjacentPreviewStep(1);
      if(nx!=null) advanceIntoStep(nx);
      return;
    }
    if(manualJobsActive()) return;
    if(continueChain()) return;
    const nx=adjacentPreviewStep(1);
    if(nx!=null) advanceIntoStep(nx);
    return;
  }
  if(CURSOR_STATE.t>0.001&&stepStill(CURSOR_STATE.cur)) setProgress(0,{render:false});
  if(!PLAYER_STATE.animOn){
    if(CURSOR_STATE.t>0.001){
      const sp=PLAYER_STATE.annoSpan||1, tt=CURSOR_STATE.t*sp, u=[...PLAYER_STATE.hlUnits].reverse().find((unit: HighlightUnit)=>unit.win[0]<tt-1);
      if(u){ setProgress(Math.max(0, u.win[0]/sp)); return; }
      const staticStep=SEQUENCE_STATE.SEQ&&SEQUENCE_STATE.SEQ.steps&&SEQUENCE_STATE.SEQ.steps[CURSOR_STATE.cur];
      setProgress(0);
      if(continueChain(-1)) return;
      if(stepHasResolvedFaceHighlights(staticStep,MODEL_STATE.BUILD)){
        const prev=adjacentPreviewStep(-1);
        if(prev!=null){ clearMoveHighlight(); go(prev,1); }
      }
      return;
    }
    if(continueChain(-1)) return;
    const prev=adjacentPreviewStep(-1);
    if(prev!=null){ clearMoveHighlight(); go(prev,1); }
    return;
  }
  if(CURSOR_STATE.t>0.001){
    const sp=PLAYER_STATE.annoSpan||1, tt=CURSOR_STATE.t*sp, u=[...PLAYER_STATE.hlUnits].reverse().find((unit: HighlightUnit)=>unit.win[0]<tt-1);
    if(launchManualUnit(u, -1)) return;
    const step=SEQUENCE_STATE.SEQ&&SEQUENCE_STATE.SEQ.steps&&SEQUENCE_STATE.SEQ.steps[CURSOR_STATE.cur];
    if(stepHasResolvedFaceHighlights(step,MODEL_STATE.BUILD)){
      setProgress(0);
      const prev=adjacentPreviewStep(-1);
      if(prev!=null) rewindIntoStep(prev);
      return;
    }
  }
  if(manualJobsActive()) return;
  if(continueChain(-1)) return;
  const prev=adjacentPreviewStep(-1);
  if(prev!=null) rewindIntoStep(prev);
}

export function playToggle(){
  if(!SURFACES_STATE.builderPreview) return;
  expireStaleMotion();
  if(PLAYER_STATE.playAll&&(PLAYER_STATE.playing||PLAYER_STATE.pvTrans||PLAYER_STATE.camTween)){ PLAYER_STATE.paused?resumeAll():pauseAll(); return; }
  if(PLAYER_STATE.pvTrans||PLAYER_STATE.camTween){ stopPlay(); return; }
  if(PLAYER_STATE.playing){ stopPlay(); return; }
  setPlayer('playAll', false); syncPlayAll();
  if(CURSOR_STATE.t>0.001 && replayCurrentStep()) return;
  beginPlay(1);
}
export function playAllToggle(){
  if(!SURFACES_STATE.builderPreview) return;
  if(PLAYER_STATE.playAll){ stopPlay(); return; }
  if(PLAYER_STATE.pvTrans||PLAYER_STATE.camTween){ stopPlay(); return; }
  if(PLAYER_STATE.playing){
    setPlayer('playAll', true);
    setPlayer('replayPhase', 0);
    setPlayer('playGate', null);
    setPlayer('replayEndGate', null);
    syncPlayAll();
    if(PLAYER_STATE.playDir<0) beginPlay(1);
    updatePlayLabel();
    return;
  }
  setPlayer('playAll', true); syncPlayAll();
  if(CURSOR_STATE.t>=0.999){
    setPlayer('replayHome', 1);
    setPlayer('replayPhase', 1);
    setPlayer('replayEndGate', null);
    setPlayer('playGate', null);
    beginRewind();
    return;
  }
  beginPlay(1);
}
export function previewPrev(){ stepPreview(-1); }
export function previewNext(){ stepPreview(1); }
