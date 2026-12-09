import { PLAYER_STATE } from '../core/state-player.js';
import { CURSOR_STATE } from '../core/state-cursor.js';
import { SURFACES_STATE } from '../core/state-surfaces.js';
import { SEQUENCE_STATE } from '../core/state-sequence.js';
import { setDrawerOpen } from '../core/primitives.js';
import { stepMotionInvolved } from '../core/sequence.js';
import { sequenceSmartObjects } from '../core/stage-timeline.js';
import { $, readerSurfaces } from './app.js';
import { trackerListEl } from './app-tracker.js';
import { manualJobsActive } from './app-playback.js';
import { chainNext, chainPrev, atPreviewEnd, atPreviewStart } from './app-stage-nav.js';

let _transportEndApplied: boolean|null=null;
let _transportStartApplied: boolean|null=null;
let _stageEndApplied: boolean|null=null;
let _stageEndPending: boolean|null=null;
export function stepStill(index: number): boolean {
  const sequence=SEQUENCE_STATE.SEQ, step=sequence&&sequence.steps&&sequence.steps[index];
  if(!step||!SURFACES_STATE.builderPreview||CURSOR_STATE.previewVariant==null) return false;
  try{
    if(stepMotionInvolved(step,CURSOR_STATE.previewVariant).length) return false;
  }catch(_){ return false; }
  const stageId=String(step.stageId||step.group||'');
  for(const owner of sequenceSmartObjects(sequence)){
    if(owner.stageId!==stageId) continue;
    const states=owner.record.stepStates;
    if(states&&step.key&&Object.prototype.hasOwnProperty.call(states,String(step.key))) return false;
  }
  return true;
}
function nextExhausted(): boolean {
  return atPreviewEnd() && (CURSOR_STATE.t>=0.999||stepStill(CURSOR_STATE.cur)) && !manualJobsActive() && chainNext(CURSOR_STATE.cur)==null;
}
function prevExhausted(): boolean {
  return atPreviewStart() && (CURSOR_STATE.t<=0.001||stepStill(CURSOR_STATE.cur)) && !manualJobsActive() && chainPrev(CURSOR_STATE.cur)==null;
}
function syncTransportButton(id: string, spent: boolean, applied: boolean|null): boolean|null {
  if(spent===applied) return applied;
  const btn=$(id);
  if(btn instanceof HTMLButtonElement){
    btn.disabled=spent;
    if(spent) btn.classList.remove('shortcut-pressed');
  }
  return spent;
}
function syncStageEndCue(spent: boolean): void {
  document.body.classList.toggle('stage-end', spent);
}
const STAGE_END_DRAWER_MS=340;
export function stageEndReducedMotion(): boolean {
  try{ return !!(window.matchMedia&&window.matchMedia('(prefers-reduced-motion: reduce)').matches); }catch(_){ return false; }
}
function stageEndDrawerAnimate(): boolean { return !!PLAYER_STATE.animOn && !stageEndReducedMotion(); }
function setStageEndDrawer(host: HTMLElement, open: boolean, animate: boolean): void {
  setDrawerOpen(host, open, {animate, collapsedClass:'pvcollapsed', noanimClass:'pvnoanim', duration:STAGE_END_DRAWER_MS});
}
let stageEndShown='';
let stageEndClearToken=0;
export function clearStageEndBlock(): void {
  const host=$('pvNext');
  stageEndShown='';
  if(!host) return;
  const animate=stageEndDrawerAnimate();
  setStageEndDrawer(host, false, animate);
  stopStageEndReveal();
  const restoring=closeIslandStageEnd(animate);
  const token=++stageEndClearToken;
  const done=()=>{
    if(stageEndClearToken!==token||stageEndShown) return;
    host.replaceChildren();
    if(restoring) finishIslandStageEnd();
  };
  if(animate) setTimeout(done, STAGE_END_DRAWER_MS+60); else done();
}
function syncStageEndBlock(end: boolean): void {
  const host=$('pvNext');
  if(!host) return;
  if(!end||!SURFACES_STATE.builderPreview){ if(stageEndShown) clearStageEndBlock(); return; }
  const next=readerSurfaces.nextStageTile();
  if(!next){ if(stageEndShown) clearStageEndBlock(); return; }
  if(stageEndShown===next.name) return;
  const kicker=document.createElement('div');
  kicker.className='island-kicker t-kicker';
  kicker.textContent='Next stage';
  host.replaceChildren(kicker, next.tile);
  setStageEndDrawer(host, true, stageEndDrawerAnimate());
  stageEndShown=next.name;
  openIslandStageEnd();
  revealDrawerBlock(host, stageEndDrawerAnimate());
}
function settleStageEnd(): void {
  const pending=_stageEndPending;
  _stageEndPending=null;
  if(pending==null) return;
  const end=nextExhausted();
  if(end!==pending||end===_stageEndApplied) return;
  _stageEndApplied=end;
  syncStageEndCue(end);
  syncStageEndBlock(end);
}
export function syncTransportEnd(): void {
  const end=nextExhausted();
  if(end!==_stageEndApplied&&_stageEndPending!==end){
    _stageEndPending=end;
    if(typeof requestAnimationFrame==='function') requestAnimationFrame(settleStageEnd); else settleStageEnd();
  }
  _transportEndApplied=syncTransportButton('next', end, _transportEndApplied);
  _transportStartApplied=syncTransportButton('prev', prevExhausted(), _transportStartApplied);
}

const ISLAND_FOLLOW_SETTLE_MS=60;
let islandScrollToken=0;
let islandFollowToken=0;
function islandBodyEl(): HTMLElement | null { return $('pvBody'); }

function islandRevealTop(body: HTMLElement, top: number, height: number): number | null {
  const box=body.clientHeight, at=body.scrollTop, max=Math.max(0,body.scrollHeight-box);
  let want=at;
  if(height>=box||top<at) want=top;
  else if(top+height>at+box) want=top+height-box;
  want=Math.max(0,Math.min(max,want));
  return Math.abs(want-at)<0.5?null:want;
}

function islandScrollTo(body: HTMLElement, top: number, duration: number): void {
  const token=++islandScrollToken, from=body.scrollTop;
  if(!(duration>0)||typeof requestAnimationFrame!=='function'){ body.scrollTop=top; return; }
  const t0=performance.now();
  const tick=()=>{
    if(token!==islandScrollToken) return;
    const q=Math.min(1,(performance.now()-t0)/duration), eased=1-Math.pow(1-q,3);
    body.scrollTop=from+(top-from)*eased;
    if(q<1) requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}

export function revealIslandSpan(host: HTMLElement, top: number, height: number, duration: number): void {
  const body=islandBodyEl();
  if(!body||!host.getClientRects().length) return;
  const base=host.getBoundingClientRect().top-body.getBoundingClientRect().top+body.scrollTop;
  const want=islandRevealTop(body,base+top,height);
  if(want!=null) islandScrollTo(body,want,duration);
}

function revealIslandElement(el: HTMLElement, duration: number): void {
  const body=islandBodyEl();
  if(!body||!el.getClientRects().length) return;
  const rect=el.getBoundingClientRect(), base=rect.top-body.getBoundingClientRect().top+body.scrollTop;
  const want=islandRevealTop(body,base,rect.height);
  if(want!=null) islandScrollTo(body,want,duration);
}

let islandStageEndAt: number|null=null;
function openIslandStageEnd(): boolean {
  const island=$('pvIsland'), body=islandBodyEl();
  if(!island||!body) return false;
  if(island.classList.contains('nextopen')) return true;
  islandStageEndAt=body.scrollTop;
  island.classList.add('nextopen');
  return true;
}
function closeIslandStageEnd(animate: boolean): boolean {
  const island=$('pvIsland'), body=islandBodyEl();
  if(!island||!body||!island.classList.contains('nextopen')) return false;
  islandScrollTo(body, Math.max(0, islandStageEndAt??0), animate?STAGE_END_DRAWER_MS:0);
  return true;
}
function finishIslandStageEnd(): void {
  const island=$('pvIsland');
  if(island) island.classList.remove('nextopen');
  islandStageEndAt=null;
}

export function revealTrackerRows(names: readonly string[], duration: number): void {
  const list=trackerListEl();
  if(!list||!names.length) return;
  const rows=[...list.children].filter((el): el is HTMLElement=>el instanceof HTMLElement&&names.includes(el.dataset.part||''));
  if(!rows.length) return;
  const top=Math.min(...rows.map(el=>el.offsetTop)), bottom=Math.max(...rows.map(el=>el.offsetTop+el.offsetHeight));
  revealIslandSpan(list,top,bottom-top,duration);
}

function revealDrawerBlock(host: HTMLElement, animate: boolean): void {
  islandScrollToken++;
  const reveal=()=>{ revealIslandElement(host,0); };
  if(!animate||typeof requestAnimationFrame!=='function'){ reveal(); return; }
  const token=++islandFollowToken, until=performance.now()+STAGE_END_DRAWER_MS+ISLAND_FOLLOW_SETTLE_MS;
  const tick=()=>{
    if(token!==islandFollowToken) return;
    reveal();
    if(performance.now()<until) requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}

function stopStageEndReveal(): void { islandFollowToken++; }

export function playMoreOpen(): boolean { const island=$('pvIsland'); return !!island && island.classList.contains('moreopen'); }
export function setPlayMore(open: boolean, animate: boolean = true): void {
  const island=$('pvIsland'), btn=$('pvMore'), drawer=$('pvDrawer');
  if(island) island.classList.toggle('moreopen', open);
  if(btn) btn.setAttribute('aria-expanded', open?'true':'false');
  if(!drawer) return;
  const move=animate&&stageEndDrawerAnimate();
  setStageEndDrawer(drawer, open, move);
  if(open) revealDrawerBlock(drawer, move); else stopStageEndReveal();
}
export function togglePlayMore(): void { setPlayMore(!playMoreOpen()); }
