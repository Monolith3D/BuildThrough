import { PLAYER_STATE } from '../core/state-player.js';
import { CURSOR_STATE } from '../core/state-cursor.js';
import { CONFIGURATION_STATE } from '../core/state-configuration.js';
import { SURFACES_STATE } from '../core/state-surfaces.js';
import { BUILDER_DOCS_STATE } from '../core/state-builder-docs.js';
import { SEQUENCE_STATE } from '../core/state-sequence.js';
import { MODEL_STATE } from '../core/state-model.js';
import { at } from '../core/checked.js';
import { consumerStepTiming } from '../core/consumer-player.js';
import { playbackSubstepUnits } from '../core/playback-units.js';
import { manualNameForComp } from '../core/callout-name.js';
import { isTrackerCartKey, stageTrackerState, trackerAssembledBefore, trackerInSightKeys, trackerAppearingUnits, trackerIntroductions, trackerRowsSame, trackerOutermostOwners, trackerCartId, trackerCartKey, trackerParts, trackerRowParts, trackerSplitKeys, trackerTintAfter, trackerUnitOrder } from '../core/stage-tracker.js';
import type { TrackerAssembly, TrackerLanding, TrackerTint, TrackerRow, TrackerRowParts, TrackerUnitBefore } from '../core/stage-tracker.js';
import { bomCategoryFor, bomCategoryOrder, bomItemForOccurrence, bomUnitCategories, linkedBomIdentities } from '../core/bom.js';
import { categoryDisplayName } from '../core/part-names.js';
import { inBuild, stepInvolved, stepMotionInvolved } from '../core/sequence.js';
import { stepHasResolvedFaceHighlights } from '../core/scoped-operations.js';
import { groupMemberIndex, isNarrationDuplicateTarget, makeVisibilityExpander, narrationDuplicatePattern, segmentSetMembers, smartObjectTargets, timelineBoundary, timelineMovingTargets, timelineRecord } from '../core/stage-timeline.js';
import { narrationStepStandsFor } from '../core/narration-duplicates.js';
import { cartAtomsAt, cartIndex, cartParentAt, isStableSetEntry } from '../core/carts.js';
import { $, readerSurfaces } from './app.js';
import { openPartDialog } from './part-dialog.js';
import { revealTrackerRows } from './app-island.js';
import { previewStepIndexes, displayedStep, chainNext } from './app-stage-nav.js';

const TRACKER_GLIDE_MS=180;
const TRACKER_ARRIVED_MS=1600;

interface TrackerUnit { keys: string[]; win: [number, number] }
interface TrackerKeyCache {
  sequence: unknown; seqRev: number; variant: number; build: unknown;
  units: Map<number,TrackerUnit[]>;
  assembled: Map<string,Set<string>>;
  owners: Map<number,Map<string,string>>;
  setNames: Map<string,string>;
  introduced: Map<number,string[]>|null;
  assemblies: Map<number,TrackerAssembly[]>;
  cartParts: Map<string,Set<string>>;
  unitOwners: Map<number,Map<string,string>>;
}
let trackerKeyCache: TrackerKeyCache | null=null;

function trackerCache(): TrackerKeyCache | null {
  const sequence=SEQUENCE_STATE.SEQ;
  if(!sequence||CURSOR_STATE.previewVariant==null) return null;
  const seqRev=SEQUENCE_STATE.seqRev||0, variant=CURSOR_STATE.previewVariant, build=MODEL_STATE.BUILD;
  let cache=trackerKeyCache;
  if(!cache||cache.sequence!==sequence||cache.seqRev!==seqRev||cache.variant!==variant||cache.build!==build){
    cache={sequence,seqRev,variant,build,units:new Map(),assembled:new Map(),owners:new Map(),setNames:new Map(),introduced:null,assemblies:new Map(),cartParts:new Map(),unitOwners:new Map()};
    trackerKeyCache=cache;
  }
  return cache;
}

function trackerStepRawKeys(index: number): string[] {
  const sequence=SEQUENCE_STATE.SEQ, step=sequence&&sequence.steps&&sequence.steps[index];
  if(!step||CURSOR_STATE.previewVariant==null) return [];
  try{
    const moving=stepMotionInvolved(step,CURSOR_STATE.previewVariant);
    if(step.inspection===true) return moving;
    return moving.length||stepHasResolvedFaceHighlights(step,MODEL_STATE.BUILD) ? moving : stepInvolved(step,CURSOR_STATE.previewVariant);
  }catch(_){ return []; }
}

function trackerCarried(keys: readonly string[]): string[] {
  const riders=smartObjectTargets(SEQUENCE_STATE.SEQ);
  return keys.filter(key=>!riders.has(key)&&!isNarrationDuplicateTarget(key));
}

function trackerLivePart(key: string): boolean {
  const entry=MODEL_STATE.registry.get(key);
  if(!entry||entry.narrationOnly||isNarrationDuplicateTarget(key)) return false;
  try{ return inBuild(key); }catch(_){ return false; }
}

function trackerIntroducedIndex(cache: TrackerKeyCache): Map<number,string[]> {
  if(cache.introduced) return cache.introduced;
  const introduced=new Map<number,string[]>(), sequence=SEQUENCE_STATE.SEQ;
  cache.introduced=introduced;
  if(!sequence) return introduced;
  let steps: number[]=[];
  try{ steps=readerSurfaces.buildMembers(); }catch(_){ steps=[]; }
  const boundaries=steps.map(index=>{
    let record: ReturnType<typeof timelineRecord>=null;
    try{ record=timelineRecord(sequence,index); }catch(_){ record=null; }
    const movers=trackerStepRawKeys(index), step=sequence.steps[index];
    return {index,movers,...(step?{step}:{}),
      ...(record?{opening:record.bridgeStart}:{}),boundaries:record?[record.bridgeFinish,record.finish]:[]};
  });
  trackerIntroductions(boundaries,trackerLivePart,smartObjectTargets(sequence)).forEach((keys,index)=>introduced.set(index,keys));
  return introduced;
}

export function trackerStepIntroduced(index: number): string[] {
  const cache=trackerCache();
  if(!cache) return [];
  return trackerIntroducedIndex(cache).get(index)||[];
}

export interface TrackerIntroducedRow { name: string; count: number; keys: string[]; assembly?: boolean }
export function trackerIntroducedRows(index: number): TrackerIntroducedRow[] {
  const introduced=trackerStepIntroduced(index);
  if(!introduced.length) return [];
  if(!BUILDER_DOCS_STATE._deliv){ trackerEnsureBom(); return []; }
  const rows: TrackerIntroducedRow[]=[], units=new Set<string>();
  const whole=trackerAppearingUnits(introduced,trackerUnitsBefore(index));
  whole.units.forEach(unit=>{
    const name=trackerStepCartName(index,unit.id)||trackerCartLabel(unit.id);
    let row=rows.find(entry=>entry.name===name&&entry.assembly);
    if(!row){ row={name,count:0,keys:[],assembly:true}; rows.push(row); }
    row.keys.push(...unit.keys);
    row.count++;
  });
  whole.rest.forEach(key=>{
    const hit=trackerBomUnit(key);
    if(!hit) return;
    const name=trackerUnitName(hit.unit);
    if(!name) return;
    let row=rows.find(entry=>entry.name===name&&!entry.assembly);
    if(!row){ row={name,count:0,keys:[]}; rows.push(row); }
    row.keys.push(key);
    if(!units.has(hit.unit)){ units.add(hit.unit); row.count++; }
  });
  return rows;
}

function trackerStepCartName(index: number, cartId: string): string {
  const sequence=SEQUENCE_STATE.SEQ;
  let record: ReturnType<typeof timelineRecord>=null;
  try{ record=sequence?timelineRecord(sequence,index):null; }catch(_){ record=null; }
  const entry=(record&&record.segment.sets||[]).find(set=>isStableSetEntry(set)&&String(set.id||'')===cartId);
  return entry&&entry.name?String(entry.name):'';
}

function trackerUnitsBefore(index: number): TrackerUnitBefore[] {
  const sequence=SEQUENCE_STATE.SEQ, previous=sequence&&index>0?sequence.steps[index-1]:null;
  if(!sequence||!previous) return [];
  const stepKey=String(previous.key||previous.id||''), members=groupMemberIndex(sequence);
  return [...cartIndex(sequence).values()].filter(cart=>cart.unit).map(cart=>({id:cart.id,
    keys:[...new Set(cartAtomsAt(sequence,cart.id,stepKey).flatMap(atom=>members.get(atom)||[atom]))].filter(trackerLivePart)}));
}

function trackerStepUnits(index: number): TrackerUnit[] {
  const cache=trackerCache();
  if(!cache) return [];
  const cached=cache.units.get(index);
  if(cached) return cached;
  const keys=trackerStepRawKeys(index);
  let out: TrackerUnit[]=[];
  if(keys.length){
    let units: TrackerUnit[]=[];
    try{ units=playbackSubstepUnits(index,cache.variant,keys).map(unit=>({keys:trackerCarried(unit.keys),win:[unit.win[0],unit.win[1]] as [number,number]})); }catch(_){ units=[]; }
    if(!units.length){
      let span=1;
      try{ span=consumerStepTiming(index).span; }catch(_){ span=1; }
      units=[{keys:trackerCarried(keys),win:[0,span]}];
    }
    out=trackerUnitOrder(units).filter(unit=>unit.keys.length>0);
  }
  cache.units.set(index,out);
  return out;
}

function trackerStepStandsFor(index: number): string[] {
  const sequence=SEQUENCE_STATE.SEQ, out: string[]=[];
  if(!sequence) return out;
  let targets: string[]=trackerStepRawKeys(index);
  try{ targets=[...targets,...timelineMovingTargets(sequence,index)]; }catch(_){}
  targets.forEach(key=>{
    if(!isNarrationDuplicateTarget(key)) return;
    const entry=MODEL_STATE.registry.get(key);
    (entry&&entry.narrationSourceKeys||[]).forEach(source=>{ if(source&&source!==key&&!out.includes(source)) out.push(source); });
    let pattern: ReturnType<typeof narrationDuplicatePattern>=null;
    try{ pattern=narrationDuplicatePattern(sequence,key); }catch(_){ pattern=null; }
    (pattern&&pattern.pattern.standsFor||[]).forEach(real=>{ if(real&&real!==key&&!out.includes(real)) out.push(real); });
  });
  return out;
}

const TRACKER_NOTHING_ASSEMBLED: ReadonlySet<string>=new Set();

function trackerAssembled(): ReadonlySet<string> {
  const cache=trackerCache();
  if(!cache||!SURFACES_STATE.builderPreview) return TRACKER_NOTHING_ASSEMBLED;
  const stage=String(PLAYER_STATE.builderPlayGroup||'');
  let assembled=cache.assembled.get(stage);
  if(!assembled){
    let steps: number[]=[];
    try{ steps=readerSurfaces.stageMembersBefore(stage); }catch(_){ steps=[]; }
    assembled=trackerAssembledBefore(steps,index=>[...trackerStepIntroduced(index),...trackerCarried(trackerStepRawKeys(index))],trackerStepStandsFor);
    cache.assembled.set(stage,assembled);
  }
  return assembled;
}

function trackerCartOwners(index: number): Map<string,string> {
  const cache=trackerCache();
  const known=cache&&cache.owners.get(index);
  if(known) return known;
  const owners=new Map<string,string>();
  const sequence=SEQUENCE_STATE.SEQ;
  let record: ReturnType<typeof timelineRecord>=null;
  try{ record=sequence?timelineRecord(sequence,index):null; }catch(_){ record=null; }
  const segment=record?record.segment:null;
  if(segment&&sequence){
    const members=segmentSetMembers(segment,sequence);
    (segment.sets||[]).forEach(set=>{
      if(!isStableSetEntry(set)) return;
      const id=String(set.id||'');
      if(!id) return;
      if(cache&&set.name&&!cache.setNames.has(id)) cache.setNames.set(id,String(set.name));
      (members.get(id)||[]).forEach(key=>{ if(!owners.has(key)) owners.set(key,id); });
    });
  }
  if(cache) cache.owners.set(index,owners);
  return owners;
}

function trackerCartLabel(id: string): string {
  const cart=cartIndex(SEQUENCE_STATE.SEQ).get(id);
  const label=cart&&cart.label?String(cart.label):'';
  if(label) return label;
  const cache=trackerCache();
  return (cache&&cache.setNames.get(id))||id;
}

function trackerFoldKeys(index: number, keys: readonly string[], units?: ReadonlyMap<string,string>): string[] {
  const assembled=trackerAssembled(), owners=trackerCartOwners(index), cache=trackerCache(), items=new Map<string,Set<string>>();
  keys.forEach(key=>{ const owner=owners.get(key), hit=owner?trackerBomUnit(key):null; if(owner&&hit) items.set(owner,(items.get(owner)??new Set<string>()).add(hit.item)); });
  const cartOf=(key: string): string|null=>{ const owner=assembled.has(key)?owners.get(key):undefined; return units?.get(key) ?? (owner&&(items.get(owner)?.size??0)>1?owner:null); };
  const folded=new Set(keys.filter(key=>!!cartOf(key)));
  if(cache) keys.forEach(key=>{
    const owner=cartOf(key);
    const hit=owner?trackerBomUnit(key):null;
    if(!owner||!hit) return;
    const token=trackerCartKey(owner);
    let parts=cache.cartParts.get(token);
    if(!parts){ parts=new Set(); cache.cartParts.set(token,parts); }
    parts.add(hit.unit);
  });
  return trackerSplitKeys(keys,folded,cartOf,key=>{ const hit=trackerBomUnit(key); return hit?hit.unit:null; });
}

function trackerUnitOwners(index: number): ReadonlyMap<string,string> {
  const cache=trackerCache(), sequence=SEQUENCE_STATE.SEQ;
  const known=cache&&cache.unitOwners.get(index);
  if(known) return known;
  const step=sequence&&sequence.steps[index];
  const units=[...cartIndex(sequence).values()].filter(cart=>cart.unit);
  let owners=new Map<string,string>();
  if(step&&units.length){
    const members=groupMemberIndex(sequence);
    owners=trackerOutermostOwners(units.map(cart=>({id:cart.id,keys:cartAtomsAt(sequence,cart.id,String(step.key||'')).flatMap(atom=>members.get(atom)||[atom]),parent:cartParentAt(sequence,cart.id,String(step.key||''))})));
  }
  if(cache) cache.unitOwners.set(index,owners);
  return owners;
}

export function trackerIsAssembly(keys: readonly string[]): boolean {
  const items=new Set<string>();
  trackerCarried(keys).forEach(key=>{ const hit=trackerBomUnit(key); if(hit) items.add(hit.item); });
  return items.size>1;
}

function trackerStepAssemblies(index: number): TrackerAssembly[] {
  const cache=trackerCache();
  if(!cache) return [];
  const known=cache.assemblies.get(index);
  if(known) return known;
  const out: TrackerAssembly[]=[], owners=trackerCartOwners(index);
  trackerStepUnits(index).forEach(unit=>{
    if(!trackerIsAssembly(unit.keys)) return;
    const carts=new Set<string>();
    unit.keys.forEach(key=>{ if(trackerBomUnit(key)) carts.add(owners.get(key)||''); });
    if(carts.size!==1||carts.has('')) return;
    const key=trackerCartKey(at([...carts],0));
    if(out.some(entry=>entry.key===key)) return;
    out.push({key,members:trackerFoldKeys(index,unit.keys)});
  });
  if(BUILDER_DOCS_STATE._deliv) cache.assemblies.set(index,out);
  return out;
}

export interface TrackerContentRow { name: string; count: number; units: string[] }

function trackerContentRows(units: Iterable<string>): TrackerContentRow[] {
  const rows: TrackerContentRow[]=[];
  for(const unit of units){
    const name=trackerUnitName(unit);
    if(!name) continue;
    let row=rows.find(entry=>entry.name===name);
    if(!row){ row={name,count:0,units:[]}; rows.push(row); }
    if(!row.units.includes(unit)){ row.units.push(unit); row.count++; }
  }
  return rows;
}

function trackerRowContents(row: TrackerRow): TrackerContentRow[] {
  const cache=trackerCache(), units: string[]=[], visited=new Set<string>();
  const walk=(token: string): void=>{
    if(visited.has(token)) return;
    visited.add(token);
    if(!isTrackerCartKey(token)){ if(!units.includes(token)) units.push(token); return; }
    const took=trackerContentsShown.get(token);
    if(took) took.forEach(walk);
    else (cache&&cache.cartParts.get(token)||[]).forEach(walk);
  };
  (row.keys||[]).forEach(walk);
  return trackerContentRows(units);
}

export function trackerKeysContents(keys: readonly string[]): TrackerContentRow[] {
  const units: string[]=[];
  trackerCarried(keys).forEach(key=>{ const hit=trackerBomUnit(key); if(hit&&!units.includes(hit.unit)) units.push(hit.unit); });
  return trackerContentRows(units);
}

const trackerOpen=new Set<string>();

function trackerContentsEl(rows: readonly TrackerContentRow[]): HTMLElement {
  const list=document.createElement('ul');
  list.className='pvtrack-sub';
  list.setAttribute('role','list');
  rows.forEach(row=>{
    const li=document.createElement('li');
    li.className='pvtrack-subrow';
    const count=document.createElement('span');
    count.className='pvtrack-n';
    count.textContent=trackerParts(row.name,row.count).count;
    const name=document.createElement('span');
    name.className='pvtrack-nm';
    name.append(document.createTextNode(row.name));
    li.append(count,name);
    trackerRowMark(li,row.units);
    trackerRowOrigin(li,row.units);
    list.appendChild(li);
  });
  return list;
}

export function trackerAttachContents(el: HTMLElement, contents: ()=>TrackerContentRow[], id: string): void {
  const open=trackerOpen.has(id);
  el.classList.add('pvtrack-cart');
  el.dataset.openId=id;
  const name=el.querySelector('.pvtrack-nm');
  if(name instanceof HTMLElement){
    name.setAttribute('role','button');
    name.tabIndex=0;
    name.setAttribute('aria-expanded',open?'true':'false');
    if(!name.querySelector('.pvtrack-chev')){
      const chev=document.createElement('span');
      chev.className='pvtrack-chev';
      chev.setAttribute('aria-hidden','true');
      name.appendChild(chev);
    }
  }
  trackerContentsSync(el,contents);
  const toggle=(event: Event): void=>{
    event.preventDefault();
    if(trackerOpen.has(id)) trackerOpen.delete(id); else trackerOpen.add(id);
    trackerContentsSync(el,contents);
  };
  el.onclick=toggle;
  if(name instanceof HTMLElement) name.onkeydown=(event: KeyboardEvent)=>{ if(event.key==='Enter'||event.key===' ') toggle(event); };
}

function trackerContentsSync(el: HTMLElement, contents: ()=>TrackerContentRow[]): void {
  const id=el.dataset.openId||'', open=trackerOpen.has(id);
  el.classList.toggle('open',open);
  const name=el.querySelector('.pvtrack-nm');
  if(name) name.setAttribute('aria-expanded',open?'true':'false');
  const old=el.querySelector(':scope > .pvtrack-sub');
  if(old) old.remove();
  if(open) el.appendChild(trackerContentsEl(contents()));
}

function trackerForgetOpen(): void { trackerOpen.clear(); }

function trackerStepKeys(index: number, inSight: (key: string)=>boolean=()=>true, units?: ReadonlyMap<string,string>): string[] {
  return trackerFoldKeys(index,[...trackerStepIntroduced(index),...trackerStepUnits(index).flatMap(unit=>unit.keys),...trackerStepCopies(index)].filter(inSight),units);
}

function trackerStepCopies(index: number): string[] {
  return narrationStepStandsFor(SEQUENCE_STATE.SEQ,index,trackerLivePart);
}

function trackerStagePrefix(): number[] {
  const sequence=SEQUENCE_STATE.SEQ;
  if(!sequence||!SURFACES_STATE.builderPreview) return [];
  const shown=previewStepIndexes(), head=displayedStep(CURSOR_STATE.cur), at=shown.indexOf(head);
  if(at<0) return [];
  const out: number[]=[];
  shown.slice(0,at).forEach(earlier=>{
    let member: number|null=earlier;
    while(member!=null){ out.push(member); member=chainNext(member); }
  });
  let member: number|null=head;
  while(member!=null&&member!==CURSOR_STATE.cur){ out.push(member); member=chainNext(member); }
  out.push(CURSOR_STATE.cur);
  return out;
}

function trackerLanding(): TrackerLanding {
  return {units:[],landed:0};
}

function trackerInSight(index: number): (key: string)=>boolean {
  const sequence=SEQUENCE_STATE.SEQ;
  if(!sequence) return ()=>true;
  const expand=makeVisibilityExpander(sequence);
  const shown=trackerInSightKeys([...timelineBoundary(sequence,index,'start').visible||[],...timelineBoundary(sequence,index,'finish').visible||[]],
    target=>expand(target),target=>isNarrationDuplicateTarget(target)?narrationDuplicatePattern(sequence,target)?.pattern.standsFor||[]:null);
  return key=>shown.has(key);
}

function trackerReducedMotion(): boolean {
  try{ return !!(window.matchMedia&&window.matchMedia('(prefers-reduced-motion: reduce)').matches); }catch(_){ return false; }
}

interface TrackerBomUnit { unit: string; item: string; name: string; category: string }
interface TrackerBomCache { deliv: unknown; registry: unknown; build: string; byKey: Map<string,TrackerBomUnit|null>; byUnit: Map<string,TrackerBomUnit> }
let trackerBomCache: TrackerBomCache | null=null;
let trackerBomPending=false;

function trackerBomIndex(): TrackerBomCache {
  const deliv=BUILDER_DOCS_STATE._deliv||null, registry=MODEL_STATE.registry, build=JSON.stringify(CONFIGURATION_STATE.treeCfg||{});
  let cache=trackerBomCache;
  if(!cache||cache.deliv!==deliv||cache.registry!==registry||cache.build!==build){
    cache={deliv,registry,build,byKey:new Map(),byUnit:new Map()};
    trackerBomCache=cache;
  }
  return cache;
}

let trackerOrderCache: {seq: unknown; variant: unknown; build: string; order: string[]} | null=null;
function trackerInstallOrder(): string[] {
  const build=JSON.stringify(CONFIGURATION_STATE.treeCfg||{});
  if(trackerOrderCache&&trackerOrderCache.seq===SEQUENCE_STATE.SEQ&&trackerOrderCache.variant===CURSOR_STATE.previewVariant&&trackerOrderCache.build===build) return trackerOrderCache.order;
  const order: string[]=[], seen=new Set<string>();
  let steps: number[]=[];
  try{ steps=readerSurfaces.buildMembers(); }catch(_){ steps=[]; }
  steps.forEach(index=>[...trackerStepIntroduced(index),...trackerStepRawKeys(index)].forEach(key=>{
    const entry=MODEL_STATE.registry.get(key);
    const occId=entry&&entry.occId?String(entry.occId):'';
    if(occId&&!seen.has(occId)){ seen.add(occId); order.push(occId); }
  }));
  trackerOrderCache={seq:SEQUENCE_STATE.SEQ,variant:CURSOR_STATE.previewVariant,build,order};
  return order;
}

function trackerBomUnit(key: string): TrackerBomUnit | null {
  const cache=trackerBomIndex();
  const known=cache.byKey.get(key);
  if(known!==undefined) return known;
  let out: TrackerBomUnit | null=null;
  const entry=MODEL_STATE.registry.get(key);
  const occId=entry&&entry.occId?String(entry.occId):'';
  if(occId){
    let hit: ReturnType<typeof bomItemForOccurrence>=null;
    try{ hit=bomItemForOccurrence(occId); }catch(_){ hit=null; }
    const material=String((CONFIGURATION_STATE.treeCfg&&CONFIGURATION_STATE.treeCfg.material)||'');
    if(hit){
      const unit='bom|'+hit.unit;
      out=cache.byUnit.get(unit)||null;
      if(!out){
        const cad=String(hit.row.name||'');
        out={unit,item:hit.item,name:manualNameForComp(cad)||cad,category:String(bomUnitCategories(CONFIGURATION_STATE.treeCfg,trackerInstallOrder()).get(hit.unit)||bomCategoryFor(hit.row,material)||'')};
        cache.byUnit.set(unit,out);
      }
    }
  }
  cache.byKey.set(key,out);
  return out;
}

function trackerUnitName(unit: string): string {
  if(isTrackerCartKey(unit)) return trackerCartLabel(trackerCartId(unit));
  const hit=trackerBomIndex().byUnit.get(unit);
  return hit?hit.name:'';
}

export function trackerEnsureBom(): void {
  if(BUILDER_DOCS_STATE._deliv||trackerBomPending) return;
  trackerBomPending=true;
  try{
    Promise.resolve(readerSurfaces.loadDeliverables()).then(()=>{ trackerBomPending=false; trackerBomArrived(); }).catch(()=>{ trackerBomPending=false; });
  }catch(_){ trackerBomPending=false; }
}

const trackerBomListeners: (()=>void)[]=[];
function trackerBomArrived(): void {
  trackerBomCache=null; trackerLinkCache=null;
  trackerLandedShown=-1; trackerRepaint=true;
  syncStageTracker();
  trackerDecorated.forEach((keys,el)=>{ if(el.isConnected) trackerRowDecorate(el,keys); else trackerDecorated.delete(el); });
  trackerBomListeners.forEach(listener=>{ try{ listener(); }catch(error){ console.warn('[tracker] a BOM listener failed',error); } });
}

export function onTrackerBomArrived(listener: ()=>void): void { trackerBomListeners.push(listener); }

interface TrackerLinkCache { deliv: unknown; build: unknown; cfg: unknown; linked: Set<string> }
let trackerLinkCache: TrackerLinkCache | null=null;

function trackerLinkedIdentities(): Set<string> {
  const deliv=BUILDER_DOCS_STATE._deliv||null, build=MODEL_STATE.BUILD, cfg=CONFIGURATION_STATE.treeCfg;
  if(!deliv){
    if(SURFACES_STATE.builderPreview) trackerEnsureBom();
    return new Set();
  }
  const cache=trackerLinkCache;
  if(cache&&cache.deliv===deliv&&cache.build===build&&cache.cfg===cfg) return cache.linked;
  let linked=new Set<string>();
  try{ linked=linkedBomIdentities(); }catch(_){ linked=new Set(); }
  trackerLinkCache={deliv,build,cfg,linked};
  return linked;
}

function trackerRowLinked(keys: readonly string[]): boolean {
  const linked=trackerLinkedIdentities();
  if(!linked.size) return false;
  const index=trackerBomIndex();
  return keys.some(unit=>{
    const hit=index.byUnit.get(unit);
    return !!hit&&linked.has(hit.item);
  });
}

const TRACKER_LINK_SVG='<svg viewBox="0 0 16 16" aria-hidden="true" focusable="false"><path d="M6.6 9.4a3 3 0 0 0 4.2 0l2-2a3 3 0 0 0-4.2-4.2l-.9.9M9.4 6.6a3 3 0 0 0-4.2 0l-2 2a3 3 0 0 0 4.2 4.2l.9-.9" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>';

function trackerLinkEl(): HTMLElement {
  const icon=document.createElement('span');
  icon.className='pvtrack-link';
  icon.innerHTML=TRACKER_LINK_SVG;
  return icon;
}

function trackerRowMark(el: HTMLElement, keys: readonly string[]): void {
  const name=el.querySelector('.pvtrack-nm');
  if(!name) return;
  const has=name.querySelector('.pvtrack-link'), want=trackerRowLinked(keys);
  if(want&&!has) name.appendChild(trackerLinkEl());
  else if(!want&&has) has.remove();
  trackerRowOpens(el,keys);
}

interface TrackerRowPart { item: string; category: string; name: string }

function trackerRowPart(keys: readonly string[]): TrackerRowPart | null {
  if(!keys.length||keys.some(isTrackerCartKey)) return null;
  const index=trackerBomIndex();
  let part: TrackerBomUnit | null=null;
  for(const key of keys){
    const hit=index.byUnit.get(key);
    if(!hit||(part&&hit.item!==part.item)) return null;
    part||=hit;
  }
  return part ? {item:part.item, category:part.category, name:part.name} : null;
}

function trackerRowOpens(el: HTMLElement, keys: readonly string[]): void {
  const name=el.querySelector<HTMLElement>(':scope > .pvtrack-nm');
  const part=trackerRowPart(keys);
  if(!part||!name){
    if(el.dataset.partItem===undefined) return;
    delete el.dataset.partItem; delete el.dataset.partCategory; delete el.dataset.partName;
    el.classList.remove('pvtrack-opens');
    if(name&&!el.classList.contains('pvtrack-cart')){ name.removeAttribute('role'); name.removeAttribute('tabindex'); name.removeAttribute('aria-haspopup'); name.removeAttribute('title'); }
    return;
  }
  trackerListenForParts();
  el.dataset.partItem=part.item;
  el.dataset.partCategory=part.category;
  el.dataset.partName=part.name;
  el.classList.add('pvtrack-opens');
  if(el.classList.contains('pvtrack-cart')) return;
  name.setAttribute('role','button');
  name.tabIndex=0;
  name.setAttribute('aria-haspopup','dialog');
  name.title='Details and where to get it';
}

function trackerPartRowAt(target: EventTarget | null): HTMLElement | null {
  const el=target instanceof Element ? target.closest<HTMLElement>('.pvtrack-opens') : null;
  return el&&!el.classList.contains('pvtrack-cart')&&el.closest('#pvIsland') ? el : null;
}

function trackerOpenPartRow(el: HTMLElement, event: Event): void {
  event.preventDefault();
  event.stopPropagation();
  const name=el.querySelector<HTMLElement>(':scope > .pvtrack-nm');
  if(name&&document.activeElement!==name) name.focus({preventScroll:true});
  openPartDialog({item:el.dataset.partItem||'', category:el.dataset.partCategory||'', name:el.dataset.partName||''});
}

let trackerPartsListening=false;
function trackerListenForParts(): void {
  if(trackerPartsListening) return;
  trackerPartsListening=true;
  document.addEventListener('click', event=>{
    const el=trackerPartRowAt(event.target);
    if(el) trackerOpenPartRow(el, event);
  }, true);
  document.addEventListener('keydown', event=>{
    if(event.key!=='Enter'&&event.key!==' ') return;
    const target=event.target instanceof Element ? event.target : null;
    const el=target&&target.matches('.pvtrack-nm[role="button"]') ? trackerPartRowAt(target) : null;
    if(el&&target&&target.parentElement===el) trackerOpenPartRow(el, event);
  }, true);
}

function trackerRowCategory(keys: readonly string[]): string {
  const vocabulary=bomCategoryOrder();
  if(!vocabulary.length) return '';
  const index=trackerBomIndex();
  const counts=new Map<string,number>();
  for(const key of keys){
    const category=(index.byUnit.get(key)||{category:''}).category;
    if(category&&vocabulary.indexOf(category)>=0) counts.set(category,(counts.get(category)||0)+1);
  }
  if(counts.size<2) return counts.size?categoryDisplayName(at([...counts.keys()],0)):'';
  return [...counts].map(([category,count])=>count+' '+categoryDisplayName(category)).join(' + ');
}

function keepWithLastWord(name: Element, tag: Element): void {
  const nodes=[...name.childNodes];
  const at=nodes.map(node=>node.nodeType===Node.TEXT_NODE&&/\S/.test(node.textContent||'')).lastIndexOf(true);
  const text=at>=0 ? nodes[at] : null;
  const word=text ? /(\S+)\s*$/.exec(text.textContent||'') : null;
  if(!text||!word){ name.appendChild(tag); return; }
  const tail=document.createElement('span');
  tail.className='pvtrack-tail';
  text.textContent=(text.textContent||'').slice(0, word.index);
  tail.append(word[1]??'', ...nodes.slice(at+1), tag);
  name.appendChild(tail);
}

function trackerRowOrigin(el: HTMLElement, keys: readonly string[]): void {
  const name=el.querySelector('.pvtrack-nm');
  if(!name) return;
  const has=name.querySelector('.pvtrack-cat');
  const want=trackerRowCategory(keys);
  if(!want){ if(has) has.remove(); return; }
  const tag=has||document.createElement('span');
  if(!has) tag.className='pvtrack-cat';
  if(!tag.closest('.pvtrack-tail')) keepWithLastWord(name, tag);
  if(tag.textContent!==want) tag.textContent=want;
}

const trackerDecorated=new Map<HTMLElement,string[]>();

export function trackerRowDecorate(el: HTMLElement, keys: readonly string[]): void {
  const units: string[]=[], items=new Set<string>();
  trackerCarried(keys).forEach(key=>{ const hit=trackerBomUnit(key); if(!hit) return; items.add(hit.item); if(!units.includes(hit.unit)) units.push(hit.unit); });
  trackerDecorated.set(el,[...keys]);
  const part=items.size<=1?units:[];
  trackerRowMark(el,part);
  trackerRowOrigin(el,part);
}

export function trackerForgetDecorated(): void { trackerDecorated.clear(); }

function trackerRowEl(row: TrackerRow, parts: TrackerRowParts=trackerRowParts(row)): HTMLElement {
  const li=document.createElement('li');
  li.className='pvtrack-row';
  li.dataset.part=row.name;
  const count=document.createElement('span');
  count.className='pvtrack-n';
  count.textContent=parts.count;
  const name=document.createElement('span');
  name.className='pvtrack-nm';
  name.append(document.createTextNode(parts.name));
  li.append(count,name);
  trackerRowMark(li,row.keys||[]);
  trackerRowOrigin(li,row.keys||[]);
  if((row.keys||[]).some(isTrackerCartKey)) trackerAttachContents(li,()=>trackerRowContents(row),'list:'+row.name);
  return li;
}

let trackerStageShown: string|null=null;
let trackerStepShown=-1;
let trackerLandedShown=-1;
let trackerRowsShown: TrackerRow[]=[];
let trackerContentsShown: Map<string,string[]>=new Map();
let trackerArrived: TrackerTint|null=null;
let trackerRepaint=false;

export function trackerListEl(): HTMLElement | null { return $('pvTrackList'); }

function trackerRowsEqual(a: readonly TrackerRow[], b: readonly TrackerRow[]): boolean {
  return trackerRowsSame(a,b);
}

function paintTracker(rows: readonly TrackerRow[], glide=false): void {
  const list=trackerListEl();
  if(!list) return;
  const was=new Map<string,DOMRect>();
  if(glide) for(const el of list.children) if(el instanceof HTMLElement&&el.dataset.part) was.set(el.dataset.part,el.getBoundingClientRect());
  list.replaceChildren(...rows.map(row=>trackerRowEl(row)));
  trackerRowsShown=rows.map(row=>({...row,keys:[...(row.keys||[])]}));
  const els=[...list.children].filter((el): el is HTMLElement=>el instanceof HTMLElement);
  const moved: HTMLElement[]=[];
  const now=performance.now(), tint=trackerArrived;
  for(const el of els){
    const name=el.dataset.part||'';
    if(tint&&tint.names.includes(name)){ el.classList.add('pvtrack-landed'); el.style.animationDelay=-(now-tint.at)+'ms'; }
    const from=was.get(name);
    if(!from) continue;
    const to=el.getBoundingClientRect(), dx=from.left-to.left, dy=from.top-to.top;
    if(!dx&&!dy) continue;
    el.style.transform='translate('+dx+'px,'+dy+'px)';
    moved.push(el);
  }
  if(!moved.length) return;
  list.getBoundingClientRect();
  for(const el of moved){ el.classList.add('pvtrack-glide'); el.style.removeProperty('transform'); }
  window.setTimeout(()=>{ for(const el of moved) el.classList.remove('pvtrack-glide'); },TRACKER_GLIDE_MS);
}

function trackerClearLanded(list: HTMLElement): void {
  for(const el of list.querySelectorAll<HTMLElement>('.pvtrack-landed')){ el.classList.remove('pvtrack-landed'); el.style.removeProperty('animation-delay'); }
}

export function syncStageTracker(): void {
  const host=$('pvTracker'), list=trackerListEl();
  if(!host||!list) return;
  if(!SURFACES_STATE.builderPreview){
    if(trackerStageShown===null&&!trackerRowsShown.length) return;
    trackerStageShown=null; trackerStepShown=-1; trackerLandedShown=-1; trackerArrived=null;
    paintTracker([]);
    host.classList.remove('on');
    return;
  }
  const stage=String(PLAYER_STATE.builderPlayGroup||''), step=CURSOR_STATE.cur, landing=trackerLanding();
  const sameStep=trackerStageShown===stage&&trackerStepShown===step;
  if(sameStep&&trackerLandedShown===landing.landed) return;
  const prefix=trackerStagePrefix(), inSight=trackerInSight(step);
  const units=trackerUnitOwners(step);
  const stepKeys=(index: number)=>trackerStepKeys(index,inSight,units);
  const stepAssemblies=(index: number)=>{ const keys=stepKeys(index); return trackerStepAssemblies(index).filter(assembly=>assembly.members.some(member=>keys.includes(member))); };
  const state=stageTrackerState(prefix,stepKeys,trackerUnitName,landing,stepAssemblies);
  trackerContentsShown=state.contents;
  if(trackerStageShown!==stage) trackerForgetOpen();
  const left=trackerStepShown;
  const advanced=trackerStageShown===stage&&!sameStep&&prefix.length>=2&&prefix[prefix.length-2]===left;
  trackerStageShown=stage; trackerStepShown=step; trackerLandedShown=landing.landed;
  const unchanged=!trackerRepaint&&trackerRowsEqual(state.rows,trackerRowsShown);
  trackerRepaint=false;
  const arrival=!unchanged&&advanced?stageTrackerState(prefix.slice(0,-1),stepKeys,trackerUnitName,{units:[stepKeys(left)],landed:1},stepAssemblies):null;
  const arrived=arrival&&trackerRowsEqual(arrival.before,trackerRowsShown)&&trackerRowsEqual(arrival.rows,state.rows) ? arrival.deltas.map(delta=>delta.name) : [];
  const glide=arrived.length>0&&PLAYER_STATE.animOn&&!trackerReducedMotion();
  const tint=trackerTintAfter(trackerArrived,arrived,sameStep,performance.now(),TRACKER_ARRIVED_MS);
  const dropped=!!trackerArrived&&!tint;
  trackerArrived=tint;
  host.classList.toggle('on',state.rows.length>0);
  if(unchanged){ if(dropped) trackerClearLanded(list); return; }
  paintTracker(state.rows,glide);
  if(arrived.length) revealTrackerRows(arrived,glide?TRACKER_GLIDE_MS:0);
}
