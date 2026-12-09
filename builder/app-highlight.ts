import * as THREE from 'three';
import { PLAYER_STATE, setPlayer } from '../core/state-player.js';
import { CURSOR_STATE } from '../core/state-cursor.js';
import { SURFACES_STATE } from '../core/state-surfaces.js';
import { SEQUENCE_STATE } from '../core/state-sequence.js';
import { MODEL_STATE } from '../core/state-model.js';
import { at } from '../core/checked.js';
import { consumerStepTiming } from '../core/consumer-player.js';
import { heldHighlightUnit, playbackSubstepUnits } from '../core/playback-units.js';
import { builderCalloutName, manualPartName } from '../core/callout-name.js';
import { narrationCalloutRows } from '../core/narration-duplicates.js';
import { selEmissive, setPartHighlight } from '../core/appearance.js';
import { meshInBuild, stepInvolved, stepMotionInvolved } from '../core/sequence.js';
import { stepHasResolvedFaceHighlights } from '../core/scoped-operations.js';
import { $ } from './app.js';
import { invalidate } from './app-frame-loop.js';
import { onTrackerBomArrived, trackerAttachContents, trackerCartOwners, trackerForgetDecorated, trackerIntroducedRows, trackerIsAssembly, trackerKeysContents, trackerRowDecorate, trackerStepUnits } from './app-tracker.js';
import { TRACKER_SINGLE_COUNT, trackerLegendCopies, trackerLegendRows, trackerParts } from '../core/stage-tracker.js';
import { type ManualMotionJob, manualJobsActive, rewinding } from './app-playback.js';
import { displayedStep, chainNext, adjacentPreviewStep } from './app-stage-nav.js';

export interface HighlightUnit {
  keys: string[];
  win: [number, number];
  name: string;
}

function previewStepKeys(): string[] {
  const step=SEQUENCE_STATE.SEQ&&SEQUENCE_STATE.SEQ.steps&&SEQUENCE_STATE.SEQ.steps[CURSOR_STATE.cur];
  if(!step||CURSOR_STATE.previewVariant==null) return [];
  try{
    const moving=stepMotionInvolved(step,CURSOR_STATE.previewVariant);
    return moving.length||stepHasResolvedFaceHighlights(step,MODEL_STATE.BUILD) ? moving : stepInvolved(step,CURSOR_STATE.previewVariant);
  }catch(_){ return []; }
}

function unitName(keys: string[]): string {
  const head=displayedStep(CURSOR_STATE.cur);
  return builderCalloutName(SEQUENCE_STATE.SEQ,head,keys,CURSOR_STATE.cur);
}

let _hlHold: HighlightUnit|null=null;

function nextPlaybackStep(): number | null {
  const inside=chainNext(CURSOR_STATE.cur);
  return inside!=null ? inside : adjacentPreviewStep(1);
}

function highlightHold(): HighlightUnit | null {
  if(!SURFACES_STATE.builderPreview||CURSOR_STATE.previewVariant==null||!PLAYER_STATE.hlUnits.length) return null;
  const next=nextPlaybackStep();
  if(next==null) return null;
  const here=trackerCartOwners(CURSOR_STATE.cur), there=trackerCartOwners(next);
  const nextUnits=trackerStepUnits(next);
  const held=heldHighlightUnit(PLAYER_STATE.hlUnits,key=>here.get(key)||null,nextUnits,key=>there.get(key)||null);
  if(!held) return null;
  const ownedBy=(owners: Map<string,string>, cart: string, keys: readonly string[])=>new Set(keys.filter(key=>(owners.get(key)||owners.get(String(key).split('#')[0]||''))===cart));
  const cart=held.keys.map(key=>here.get(key)).find(Boolean);
  if(!cart) return null;
  const lit=ownedBy(here,cart,held.keys);
  const same=nextUnits.some(unit=>{ const moved=ownedBy(there,cart,unit.keys); return moved.size===lit.size&&[...lit].every(key=>moved.has(key)); });
  return same?held:null;
}

export function rebuildUnits(): void {
  setPlayer('hlUnits', []);
  const keys=previewStepKeys();
  if(keys.length){
    const T=consumerStepTiming(CURSOR_STATE.cur), variant=CURSOR_STATE.previewVariant;
    setPlayer('annoSpan', T.span);
    setPlayer('hlUnits', playbackSubstepUnits(CURSOR_STATE.cur,variant,keys).map(({keys:unitKeys,win}):HighlightUnit=>({keys:unitKeys,win,name:unitName(unitKeys)})));
  }
  _hlHold=highlightHold();
  paintInstalls();
}

let _installsBomHooked=false;
function paintInstalls(): void {
  if(!_installsBomHooked){ _installsBomHooked=true; onTrackerBomArrived(()=>{ if(SURFACES_STATE.builderPreview) paintInstalls(); }); }
  const installs=$('pvInstalls');
  if(!installs) return;
  const rows=renderInstalls(installs,PLAYER_STATE.hlUnits);
  installs.classList.toggle('on',SURFACES_STATE.builderPreview&&rows>0);
}

function legendParts(label: string): {count: string; name: string} {
  const m=/^(\d+x)\s+(.+)$/.exec(label||'');
  return m ? {count:at(m,1), name:at(m,2)} : {count:'', name:label||''};
}

function installsRowEl(count: string, label: string, keys: readonly string[]): HTMLElement {
  const el=document.createElement('div');
  el.className='pvInstalls-row';
  const dot=document.createElement('span');
  dot.className='pvInstalls-dot';
  dot.setAttribute('aria-hidden','true');
  const countEl=document.createElement('span');
  countEl.className='pvtrack-n';
  countEl.textContent=count||TRACKER_SINGLE_COUNT;
  const name=document.createElement('span');
  name.className='pvtrack-nm pvPart';
  name.append(document.createTextNode(label));
  el.append(dot,countEl,name);
  trackerRowDecorate(el,keys);
  return el;
}

function renderInstalls(host: HTMLElement, units: readonly HighlightUnit[]): number {
  trackerForgetDecorated();
  const rows: HTMLElement[]=[];
  trackerIntroducedRows(CURSOR_STATE.cur).forEach(row=>{
    const parts=trackerParts(row.name,row.count);
    const el=installsRowEl(parts.count,parts.name,row.keys);
    el.classList.add('pvInstalls-intro');
    if(row.assembly) trackerAttachContents(el,()=>trackerKeysContents(row.keys),'intro:'+CURSOR_STATE.cur+':'+row.name);
    rows.push(el);
  });
  const legend=trackerLegendRows(units.map(unit=>{ const parts=legendParts(unit.name); return {name:parts.name,count:parts.count?Number.parseInt(parts.count,10):1,keys:unit.keys,assembly:trackerIsAssembly(unit.keys)}; }));
  trackerLegendCopies(narrationCalloutRows(SEQUENCE_STATE.SEQ,CURSOR_STATE.cur,manualPartName,key=>MODEL_STATE.registry.get(key)?.meshes.some(mesh=>meshInBuild(key,mesh)) ?? false),legend).forEach(row=>{
    const el=installsRowEl(row.count,row.name,row.keys);
    el.classList.add('pvInstalls-intro');
    rows.push(el);
  });
  legend.forEach(row=>{
    const el=installsRowEl(row.count+'x',row.name,row.keys);
    el.dataset.unit=row.units.join(' ');
    if(row.assembly) trackerAttachContents(el,()=>trackerKeysContents(row.keys),'legend:'+CURSOR_STATE.cur+':'+row.units[0]);
    rows.push(el);
  });
  host.replaceChildren(...rows);
  _installsMarked=-1;
  return rows.length;
}

let _installsMarked=-1;

function installsIndex(unit: HighlightUnit | null | undefined): number {
  if(!unit) return -1;
  const units=PLAYER_STATE.hlUnits;
  const own=units.indexOf(unit);
  if(own>=0) return own;
  return units.findIndex(entry=>entry.name===unit.name&&entry.win[0]===unit.win[0]);
}

function markInstalls(index: number, pulse: number): void {
  const installs=$('pvInstalls');
  if(!installs) return;
  installs.style.setProperty('--pv-pulse', index>=0?pulse.toFixed(3):'0');
  if(index===_installsMarked) return;
  _installsMarked=index;
  installs.querySelectorAll<HTMLElement>('.pvInstalls-row').forEach(row=>{
    const on=index>=0&&(row.dataset.unit||'').split(' ').includes(String(index));
    row.classList.toggle('named',on);
    if(on) row.setAttribute('aria-current','true'); else row.removeAttribute('aria-current');
  });
}

function forEachPartMaterial(key: string, fn: (material: THREE.MeshStandardMaterial) => void): void {
  const e=MODEL_STATE.registry.get(key);
  if(!e) return;
  e.meshes.forEach((m: THREE.Mesh)=>{
    const mats=Array.isArray(m.material)?m.material:[m.material];
    mats.forEach((material: THREE.Material)=>{ if(material instanceof THREE.MeshStandardMaterial) fn(material); });
  });
}

export function clearMoveHighlight(): void {
  if(PLAYER_STATE._hlPrev) PLAYER_STATE._hlPrev.forEach((key: string)=>forEachPartMaterial(key, material=>setPartHighlight(material, 0)));
  if(PLAYER_STATE._fade) PLAYER_STATE._fade.forEach((_value: number,key: string)=>forEachPartMaterial(key, material=>setPartHighlight(material, 0)));
  setPlayer('_hlPrev', new Set());
  setPlayer('_fade', new Map());
  _hlHold=null;
  markInstalls(-1,0);
}

export function updateMoveHighlight(): void {
  const want=new Map<string, number>();
  let barName='', barIv=0, barUnit: HighlightUnit|null=null;
  const now=performance.now();
  const pulse=0.5+0.5*Math.max(0,Math.sin(now/170));
  const inPv=!!(SURFACES_STATE.builderPreview&&CURSOR_STATE.previewVariant!=null&&!PLAYER_STATE.pvTrans&&!PLAYER_STATE.camTween);
  const holding=!!(SURFACES_STATE.builderPreview&&CURSOR_STATE.previewVariant!=null&&CURSOR_STATE.t>=0.999&&_hlHold&&!manualJobsActive());
  if(inPv && manualJobsActive()){
    const jobs=PLAYER_STATE.manualJobs.filter((job: ManualMotionJob)=>job.step===CURSOR_STATE.cur);
    jobs.forEach((job: ManualMotionJob)=>(job.highlightKeys||job.keys||[]).forEach((key: string)=>want.set(key, pulse)));
    const last=jobs[jobs.length-1];
    if(last){ barName=last.name||''; barUnit=last; barIv=pulse; invalidate(); }
  } else if(inPv && CURSOR_STATE.t<0.999 && PLAYER_STATE.hlUnits&&PLAYER_STATE.hlUnits.length && !rewinding()){
    const tt=CURSOR_STATE.t*(PLAYER_STATE.annoSpan||1);
    const units=PLAYER_STATE.hlUnits;
    let act: HighlightUnit | null=null, nxt: HighlightUnit | null=null;
    for(const unit of units){
      if(tt>=unit.win[0] && tt<unit.win[1] && (!act||unit.win[0]>act.win[0])) act=unit;
      if(unit.win[0]>tt && (!nxt||unit.win[0]<nxt.win[0])) nxt=unit;
    }
    const target=act||nxt;
    if(target){
      target.keys.forEach((key: string)=>want.set(key, pulse));
      barName=target.name;
      barUnit=target;
      barIv=pulse;
      invalidate();
    }
  } else if(holding && _hlHold){
    const held: HighlightUnit=_hlHold;
    held.keys.forEach((key: string)=>want.set(key, pulse));
    barName=held.name;
    barUnit=held;
    barIv=pulse;
    invalidate();
  }
  PLAYER_STATE._hlPrev.forEach((key: string)=>{ if(!want.has(key) && !PLAYER_STATE._fade.has(key)) PLAYER_STATE._fade.set(key, now); });
  PLAYER_STATE._fade.forEach((st: number,key: string)=>{
    if(want.has(key)){ PLAYER_STATE._fade.delete(key); return; }
    const f=1-(now-st)/150;
    if(f<=0){ PLAYER_STATE._fade.delete(key); return; }
    want.set(key, pulse*f);
    invalidate();
  });
  const accent=want.size?selEmissive():null;
  markInstalls(barName?installsIndex(barUnit):-1,barIv);
  if(accent) want.forEach((iv: number,key: string)=>{
    forEachPartMaterial(key, material=>setPartHighlight(material, iv));
  });
  PLAYER_STATE._hlPrev.forEach((key: string)=>{
    if(want.has(key)) return;
    forEachPartMaterial(key, material=>setPartHighlight(material, 0));
  });
  setPlayer('_hlPrev', new Set(want.keys()));
}
