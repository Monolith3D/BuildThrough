import { omittedOccurrences, rowSelected } from './matrix-selection-domain.js';
import type { MatrixRow } from './matrix-selection-domain.js';
import type { TimelineSequence, TimelineSegment, StepSet } from './stage-timeline.js';
import { isIncludeField, matrixAxes, matrixBuildConfigs, matrixTabs, optionRuleDependencies, tabIncludeField, type BuildMatrix } from './build-lanes.js';

export interface CartEvent {
  step:string;
  add?:string[];
  remove?:string[];
  into?:string;
  carry?:string[];
  nest?:string[];
  release?:string[];
}
export interface Cart { id:string; label?:string; history:CartEvent[]; unit?:boolean }

type CartSequence=Pick<TimelineSequence,'steps'|'groups'>&Partial<Pick<TimelineSequence,'stageTimelines'>>&{carts?:Cart[]};

const cartIndexCache=new WeakMap<object,Map<string,Cart>>();
export function cartIndex(seq:CartSequence|null|undefined):Map<string,Cart>{
  if(!seq) return new Map();
  const cached=cartIndexCache.get(seq);
  if(cached) return cached;
  const index=new Map<string,Cart>();
  (Array.isArray(seq.carts)?seq.carts:[]).forEach(cart=>{ if(cart&&typeof cart.id==='string'&&cart.id) index.set(cart.id,cart); });
  cartIndexCache.set(seq,index);
  return index;
}

const stepOrderCache=new WeakMap<object,Map<string,number>>();
export function stepOrderIndex(seq:CartSequence|null|undefined):Map<string,number>{
  if(!seq) return new Map();
  const cached=stepOrderCache.get(seq);
  if(cached) return cached;
  const index=new Map<string,number>();
  (seq.steps||[]).forEach((step,position)=>{
    const key=String((step&&(step.key||(step as {id?:string}).id))||'');
    if(key&&!index.has(key)) index.set(key,position);
  });
  stepOrderCache.set(seq,index);
  return index;
}

export function isStableSetEntry(set:Partial<StepSet>|null|undefined):boolean{
  return !!set&&typeof set==='object'&&!Array.isArray((set as {members?:unknown}).members);
}

export function cartAtomsAt(seq:CartSequence|null|undefined,cartId:string,stepKey?:string|null):string[]{
  const own=cartFold(seq,cartId,stepKey).members;
  const nesting=cartNesting(seq);
  if(!nesting.everNested.has(String(cartId))) return own;
  const limit=stepLimit(seq,stepKey);
  const members=[...own], held=new Set(own), visiting=new Set<string>([String(cartId)]);
  const collect=(parent:string)=>{
    for(const child of nesting.childrenEver.get(parent)||[]){
      if(visiting.has(child)||nesting.parentAt(child,limit)!==parent) continue;
      visiting.add(child);
      cartFold(seq,child,stepKey).members.forEach(atom=>{ if(!held.has(atom)){ held.add(atom); members.push(atom); } });
      collect(child);
    }
  };
  collect(String(cartId));
  return members;
}

export function cartOwnAtomsAt(seq:CartSequence|null|undefined,cartId:string,stepKey?:string|null):string[]{
  return cartFold(seq,cartId,stepKey).members;
}

export function cartParentAt(seq:CartSequence|null|undefined,cartId:string,stepKey?:string|null):string|null{
  return cartNesting(seq).parentAt(String(cartId),stepLimit(seq,stepKey));
}

function stepLimit(seq:CartSequence|null|undefined,stepKey?:string|null):number{
  const order=stepOrderIndex(seq);
  return stepKey!=null&&order.has(String(stepKey))?(order.get(String(stepKey)) as number):Number.POSITIVE_INFINITY;
}

interface NestingEvent { at:number; cart:number; event:number; child:string; by:string; kind:'nest'|'release' }
function nestingEvents(seq:CartSequence):NestingEvent[]{
  const order=stepOrderIndex(seq), raw:NestingEvent[]=[];
  (Array.isArray(seq.carts)?seq.carts:[]).forEach((cart,cartAt)=>{
    if(!cart||typeof cart.id!=='string') return;
    (cart.history||[]).forEach((event,eventAt)=>{
      if(!event||!order.has(String(event.step))) return;
      const at=order.get(String(event.step)) as number;
      (['release','nest'] as const).forEach(kind=>{
        const list=event[kind];
        if(Array.isArray(list)) list.forEach(child=>{ if(typeof child==='string'&&child) raw.push({at,cart:cartAt,event:eventAt,child,by:cart.id,kind}); });
      });
    });
  });
  return raw.sort((a,b)=>a.at-b.at||a.cart-b.cart||a.event-b.event||(a.kind===b.kind?0:a.kind==='release'?-1:1));
}
interface CartNesting {
  everNested:Set<string>;
  childrenEver:Map<string,string[]>;
  parentAt:(child:string,limit:number)=>string|null;
  transitions:{at:number;child:string;parent:string|null}[];
  problems:string[];
}
const nestingCache=new WeakMap<object,CartNesting>();
function cartNesting(seq:CartSequence|null|undefined):CartNesting{
  if(!seq) return {everNested:new Set(),childrenEver:new Map(),parentAt:()=>null,transitions:[],problems:[]};
  const cached=nestingCache.get(seq);
  if(cached) return cached;
  const known=cartIndex(seq);
  const current=new Map<string,string|null>(), byChild=new Map<string,{at:number;parent:string|null}[]>();
  const childrenEver=new Map<string,string[]>(), everNested=new Set<string>();
  const transitions:CartNesting['transitions']=[], problems:string[]=[];
  const inside=(cart:string,target:string)=>{ for(let walk:string|null|undefined=cart, guard=0;walk&&guard<100000;walk=current.get(walk),guard++) if(walk===target) return true; return false; };
  nestingEvents(seq).forEach(item=>{
    if(!known.has(item.child)){ problems.push('cart '+item.by+' '+(item.kind==='nest'?'nests':'releases')+' unknown cart '+item.child); return; }
    if(item.kind==='release'){
      if(current.get(item.child)!==item.by){ problems.push('cart '+item.by+' releases cart '+item.child+' at step position '+item.at+' where it is not inside it'); return; }
      current.set(item.child,null);
    }else{
      if(item.child===item.by||inside(item.by,item.child)){ problems.push('cart '+item.by+' nests cart '+item.child+', which would put a cart inside itself'); return; }
      current.set(item.child,item.by);
      const list=childrenEver.get(item.by)||[];
      if(!list.includes(item.child)) list.push(item.child);
      childrenEver.set(item.by,list);
      everNested.add(item.by);
    }
    const parent=current.get(item.child)??null, list=byChild.get(item.child)||[];
    list.push({at:item.at,parent});
    byChild.set(item.child,list);
    transitions.push({at:item.at,child:item.child,parent});
  });
  const parentAt=(child:string,limit:number)=>{
    let parent:string|null=null;
    for(const item of byChild.get(child)||[]){ if(item.at<=limit) parent=item.parent; else break; }
    return parent;
  };
  const result:CartNesting={everNested,childrenEver,parentAt,transitions,problems};
  nestingCache.set(seq,result);
  return result;
}

function nestingProblems(seq:CartSequence|null|undefined):string[]{
  return cartNesting(seq).problems.slice();
}

export function cartCarriedAtomsAt(seq:CartSequence|null|undefined,cartId:string,stepKey?:string|null):string[]{
  const fold=cartFold(seq,cartId,stepKey);
  return fold.members.filter(atom=>fold.carried.has(atom));
}

function cartFold(seq:CartSequence|null|undefined,cartId:string,stepKey?:string|null):{members:string[];carried:Set<string>}{
  const cart=cartIndex(seq).get(String(cartId));
  const carried=new Set<string>();
  if(!cart) return {members:[],carried};
  const order=stepOrderIndex(seq);
  const limit=stepKey!=null&&order.has(String(stepKey))?(order.get(String(stepKey)) as number):Number.POSITIVE_INFINITY;
  const members:string[]=[], held=new Set<string>();
  (cart.history||[]).forEach(event=>{
    if(!event) return;
    const at=order.has(String(event.step))?(order.get(String(event.step)) as number):Number.POSITIVE_INFINITY;
    if(at>limit) return;
    (event.remove||[]).forEach(atom=>{ const id=String(atom); if(held.delete(id)) members.splice(members.indexOf(id),1); carried.delete(id); });
    (event.add||[]).forEach(atom=>{ const id=String(atom); carried.delete(id); if(!held.has(id)){ held.add(id); members.push(id); } });
    cartCarriedAtoms(seq,event).forEach(id=>{ if(!held.has(id)){ held.add(id); members.push(id); carried.add(id); } });
  });
  return {members,carried};
}

export type CartStationResolver=((occurrenceId:string)=>string|null|undefined)&{
  row?:(occurrenceId:string)=>string|null|undefined;
  stations?:()=>ReadonlySet<string>;
  geometries?:(occurrenceId:string)=>ReadonlySet<string>;
};
let stationResolver:CartStationResolver|null=null;
let stationResolverVersion=0;

export function setCartStationResolver(resolver:CartStationResolver|null){
  stationResolver=resolver;
  stationResolverVersion++;
}
export function cartStationResolver():CartStationResolver|null{ return stationResolver; }

export function stationOfContainer(value:unknown):string{
  return String(value==null?'':value).replace(/:\d+$/,'');
}

interface StationPart { occId?:unknown; rel?:unknown; path?:unknown; geomId?:unknown }
function partSegments(part:StationPart):unknown[]{
  if(Array.isArray(part.rel)&&part.rel.length) return part.rel;
  return typeof part.path==='string'&&part.path?part.path.split('+'):[];
}
function eachManifestPart(manifest:unknown,visit:(part:StationPart&{occId:string})=>void){
  const take=(parts:unknown)=>{ if(!Array.isArray(parts)) return; parts.forEach(raw=>{
    const part=raw as StationPart|null;
    if(!part||typeof part!=='object'||typeof part.occId!=='string'||!part.occId) return;
    visit(part as StationPart&{occId:string});
  }); };
  if(Array.isArray(manifest)) take(manifest);
  else if(manifest&&typeof manifest==='object') Object.values(manifest as Record<string,unknown>).forEach(entry=>{
    if(entry&&typeof entry==='object'&&!Array.isArray(entry)) take((entry as {parts?:unknown}).parts);
  });
}
function cartStationsFromManifest(manifest:unknown):Map<string,string>{
  const stations=new Map<string,string>();
  eachManifestPart(manifest,part=>{
    const segments=partSegments(part), station=segments.length?stationOfContainer(segments[0]):'';
    if(station&&!stations.has(part.occId)) stations.set(part.occId,station);
  });
  return stations;
}

export function cartStationResolverFromManifest(manifest:unknown):CartStationResolver{
  const stations=cartStationsFromManifest(manifest), rows=new Map<string,string>(), geometries=new Map<string,Set<string>>();
  eachManifestPart(manifest,part=>{
    const segments=partSegments(part);
    if(!rows.has(part.occId)) rows.set(part.occId,segments.length>2?stationOfContainer(segments[1]):'');
    if(typeof part.geomId==='string'&&part.geomId){
      const known=geometries.get(part.occId);
      if(known) known.add(part.geomId); else geometries.set(part.occId,new Set([part.geomId]));
    }
  });
  const noGeometry:ReadonlySet<string>=new Set();
  const known=new Set(stations.values());
  const resolver:CartStationResolver=occurrenceId=>stations.get(occurrenceId)??null;
  resolver.row=occurrenceId=>rows.get(occurrenceId)??null;
  resolver.stations=()=>known;
  resolver.geometries=occurrenceId=>geometries.get(occurrenceId)??noGeometry;
  return resolver;
}

export function memberOccurrence(member:unknown):string{
  const text=String(member==null?'':member).split('#')[0] as string;
  return text.startsWith('occ|')?text.slice(4):text;
}

export function isCarryEvent(event:CartEvent|null|undefined):boolean{
  return !!event&&Array.isArray(event.carry)&&event.carry.length>0;
}

export function cartCarries(seq:CartSequence|null|undefined,cartId:string):boolean{
  const cart=cartIndex(seq).get(String(cartId));
  return !!cart&&(cart.history||[]).some(event=>isCarryEvent(event));
}

export interface CartBuildModel {
  count:number;
  occurrence:(occurrenceKey:string)=>Uint32Array;
  scope?:(token:string)=>Uint32Array;
}

function occurrenceKey(value:unknown):string{
  const bare=memberOccurrence(value).trim();
  return 'occ|'+bare.replace(/\s/g,'_').replace(/[\[\]\.:\/]/g,'');
}

function bitsAll(count:number):Uint32Array{
  const bits=new Uint32Array(Math.max(1,Math.ceil(count/32)));
  for(let i=0;i<count;i++) bits[i>>>5]=(bits[i>>>5] as number)|(1<<(i&31));
  return bits;
}
function bitsOr(into:Uint32Array,from:Uint32Array){ for(let i=0;i<into.length;i++) into[i]=(into[i] as number)|(from[i] as number); }
function bitsAny(bits:Uint32Array){ for(let i=0;i<bits.length;i++) if(bits[i]) return true; return false; }
function bitsAnd(into:Uint32Array,from:Uint32Array){ for(let i=0;i<into.length;i++) into[i]=(into[i] as number)&(from[i] as number); }

function cartMembershipModel(count:number,byOccurrence:Map<string,Uint32Array>,all:Uint32Array,byValue:Map<string,Uint32Array>[]):CartBuildModel{
  const scopes=new Map<string,Uint32Array>();
  return {count,occurrence:key=>byOccurrence.get(occurrenceKey(key))||all,scope:token=>{
    const text=String(token||'');
    let bits=scopes.get(text);
    if(bits) return bits;
    bits=all.slice();
    if(text.startsWith('build:')){
      const codes=text.slice(6).split('|');
      byValue.forEach((values,index)=>{ const code=codes[index]; if(code) bitsAnd(bits,values.get(code)||new Uint32Array(all.length)); });
    }
    scopes.set(text,bits);
    return bits;
  }};
}

function partBuildTree(tree:BuildMatrix,scopes:readonly string[]|undefined):{tree:BuildMatrix;leftOut:Map<string,Set<string>>}|null{
  const axes=matrixAxes(tree), rows=(Array.isArray(tree.rows)?tree.rows:[]);
  const unchanged={tree,leftOut:new Map<string,Set<string>>()};
  if(!scopes) return unchanged;
  if(new Set(axes.map(axis=>axis.id)).size!==axes.length||axes.some(axis=>typeof axis.id!=='string'||axis.id.includes('|')
    ||(axis.values||[]).some(value=>typeof value.code!=='string'||value.code.includes('|')))) return unchanged;
  const owners=new Map(axes.map((axis,index)=>[axis.id,index])), parents=axes.map((_,index)=>index);
  const root=(index:number):number=>{ while(parents[index]!==index) index=parents[index] as number; return index; };
  const decides=(marks:Readonly<Record<string,string>>|undefined)=>Object.values(marks||{}).some(mark=>mark==='need'||mark==='out');
  const relevant=new Set<number>();
  for(const row of rows){
    if(!row) continue;
    if(row.kind==='option'){
      const source=owners.get(String(row.optAxis));
      if(source===undefined) continue;
      const omits=!!row.omitOccurrences?.length;
      if(omits) relevant.add(source);
      const dependencies=omits?[...optionRuleDependencies(row),...Object.keys(row.when??{})]:optionRuleDependencies(row);
      for(const target of dependencies){
        const destination=owners.get(target);
        if(destination!==undefined) parents[root(destination)]=root(source);
      }
    } else if(Array.isArray(row.occurrences)&&row.occurrences.length){
      for(const [target,marks] of Object.entries(row.cells||{})){ const owner=owners.get(target); if(owner!==undefined&&decides(marks)) relevant.add(owner); }
    }
  }
  for(const token of scopes){
    if(!token.startsWith('build:')) continue;
    token.slice(6).split('|').forEach((code,index)=>{ if(code&&index<axes.length) relevant.add(index); });
  }
  const kept=new Set([...relevant].map(root));
  const groups=new Map<number,typeof axes>();
  axes.forEach((axis,index)=>{ const owner=root(index); if(!kept.has(owner)) groups.set(owner,[...(groups.get(owner)||[]),axis]); });
  if(!groups.size) return unchanged;
  const leftOut=new Map<string,Set<string>>();
  for(const members of groups.values()){
    const ids=new Set(members.map(axis=>axis.id));
    const configs=matrixBuildConfigs({axes:members,rows:rows.filter(row=>row&&row.kind==='option'&&ids.has(String(row.optAxis)))});
    if(!configs.length) return null;
    members.forEach(axis=>leftOut.set(axis.id,new Set(configs.map(config=>String(config[axis.id]??'')))));
  }
  return {leftOut,tree:{...tree,axes:axes.filter(axis=>!leftOut.has(axis.id)),
    rows:rows.filter(row=>!(row&&row.kind==='option'&&leftOut.has(String(row.optAxis))))}};
}

export function cartBuildModelFromMatrix(matrix:unknown,scopes?:readonly string[]):CartBuildModel|null{
  if(!matrix||typeof matrix!=='object') return null;
  const combined=matrix as BuildMatrix;
  const guideTab=matrixTabs(combined).find(tab=>tabIncludeField(combined,tab)==='with_gantry');
  const allAxes=matrixAxes(combined);
  const scopeAxes=guideTab?allAxes.filter(axis=>axis.tab===guideTab.id&&!isIncludeField(combined,axis.id)):allAxes;
  const scopeIds=new Set(scopeAxes.map(axis=>axis.id));
  const ids=new Set(scopeIds);
  const omissionRows=(combined.rows??[]).filter(row=>row.kind==='option'&&row.omitOccurrences?.length);
  for(const row of omissionRows){
    if(row.optAxis) ids.add(row.optAxis);
    Object.keys(row.when??{}).forEach(id=>ids.add(id));
  }
  const extra=allAxes.filter(axis=>ids.has(axis.id)&&!scopeIds.has(axis.id));
  const guide=guideTab?{...combined,axes:[...scopeAxes,...extra],rows:(combined.rows??[]).filter(row=>row.kind!=='option'||ids.has(row.optAxis??''))}:combined;
  const parts=partBuildTree(guide,scopes);
  if(!parts) return null;
  const tree=parts.tree;
  const configs=matrixBuildConfigs(tree);
  if(!configs.length) return null;
  const axes=matrixAxes(tree), count=configs.length, all=bitsAll(count);
  const byOccurrence=new Map<string,Uint32Array>();
  const byValue=scopeAxes.map(axis=>{
    const taken=parts.leftOut.get(axis.id);
    if(taken) return new Map([...taken].map(code=>[code,all]));
    const values=new Map<string,Uint32Array>();
    configs.forEach((config,index)=>{
      const code=String(config[axis.id]||''), bits=values.get(code)||new Uint32Array(all.length);
      bits[index>>>5]=(bits[index>>>5] as number)|(1<<(index&31));
      values.set(code,bits);
    });
    return values;
  });
  (Array.isArray(tree.rows)?tree.rows:[]).forEach(raw=>{
    const row=raw as MatrixRow|null;
    if(!row||row.kind==='option'||!Array.isArray(row.occurrences)||!row.occurrences.length) return;
    const bits=new Uint32Array(all.length);
    configs.forEach((config,index)=>{ if(rowSelected(axes,row,config)) bits[index>>>5]=(bits[index>>>5] as number)|(1<<(index&31)); });
    row.occurrences.forEach(occurrence=>{
      if(!String(occurrence??'').trim()) return;
      const key=occurrenceKey(occurrence), known=byOccurrence.get(key);
      if(known) bitsOr(known,bits); else byOccurrence.set(key,bits.slice());
    });
  });
  const omissions={axes,rows:(tree.rows??[]).filter(row=>row.kind==='option'&&row.omitOccurrences?.length)};
  if(omissions.rows.length) configs.forEach((config,index)=>{
    for(const id of omittedOccurrences(omissions,config)){
      const key=occurrenceKey(id), bits=byOccurrence.get(key)??all.slice();
      bits[index>>>5]=(bits[index>>>5] as number)&~(1<<(index&31));
      byOccurrence.set(key,bits);
    }
  });
  return cartMembershipModel(count,byOccurrence,all,byValue);
}

const EVERY_OCCURRENCE:CartBuildModel={count:1,occurrence:()=>bitsAll(1)};
let explicitBuildModel:CartBuildModel|null=null;
let matrixSource:(()=>unknown)|null=null;
let sourcedMatrix:unknown=null;
const sourcedModels=new Map<string,CartBuildModel|null>();
let buildModelVersion=0;

export function setCartBuildModel(model:CartBuildModel|null){ if(model===explicitBuildModel) return; explicitBuildModel=model; buildModelVersion++; }
export function setCartMatrixSource(source:(()=>unknown)|null){ matrixSource=source; sourcedMatrix=null; sourcedModels.clear(); buildModelVersion++; }
const scopeCache=new WeakMap<object,string[]>();
function sequenceScopes(seq:CartSequence):string[]{
  const known=scopeCache.get(seq);
  if(known) return known;
  const scopes=new Set<string>();
  Object.values(seq.stageTimelines||{}).forEach(stage=>((stage&&stage.segments)||[]).forEach(segment=>{
    [...((segment&&segment.tracks)||[]),...((segment&&segment.bridgeBefore&&segment.bridgeBefore.tracks)||[])].forEach(track=>{
      const raw=String(track&&track.target||''), hash=raw.indexOf('#');
      if(hash>=0&&raw.startsWith('build:',hash+1)) scopes.add(raw.slice(hash+1));
    });
  }));
  const list=[...scopes].sort();
  scopeCache.set(seq,list);
  return list;
}
function currentBuildModel(seq:CartSequence):CartBuildModel{
  if(explicitBuildModel) return explicitBuildModel;
  const matrix=matrixSource?matrixSource():null;
  const scopes=sequenceScopes(seq), key=scopes.join('\n');
  if(matrix!==sourcedMatrix){ sourcedMatrix=matrix; sourcedModels.clear(); buildModelVersion++; }
  if(!sourcedModels.has(key)) sourcedModels.set(key,matrix?cartBuildModelFromMatrix(matrix,scopes):null);
  return sourcedModels.get(key)||EVERY_OCCURRENCE;
}

export function sequenceCarries(seq:CartSequence|null|undefined):boolean{
  return !!seq&&(Array.isArray(seq.carts)?seq.carts:[]).some(cart=>!!cart&&Array.isArray(cart.history)&&cart.history.some(event=>isCarryEvent(event)));
}

interface CarryCache {
  version:number; buildVersion:number; carts:unknown; groups:unknown;
  installed:Map<string,number>|null;
  installs:Map<string,number[]>|null;
  model:CartBuildModel;
  steps:Uint32Array[]|null;
  references:Map<string,number[]>|null;
  atomStations:Map<string,string[]|null>;
  byEvent:WeakMap<CartEvent,string[]>;
}
const carryCache=new WeakMap<object,CarryCache>();
function carryState(seq:CartSequence):CarryCache{
  const model=currentBuildModel(seq);
  const cached=carryCache.get(seq);
  if(cached&&cached.version===stationResolverVersion&&cached.buildVersion===buildModelVersion&&cached.model===model&&cached.carts===seq.carts&&cached.groups===seq.groups) return cached;
  const fresh:CarryCache={version:stationResolverVersion,buildVersion:buildModelVersion,carts:seq.carts,groups:seq.groups,installed:null,installs:null,model,steps:null,references:null,atomStations:new Map(),byEvent:new WeakMap()};
  carryCache.set(seq,fresh);
  return fresh;
}
export function invalidateCartCarry(seq:object|null|undefined){
  if(!seq) return;
  carryCache.delete(seq);
  scopeCache.delete(seq);
  cartIndexCache.delete(seq);
  stepOrderCache.delete(seq);
  nestingCache.delete(seq);
}

export function cartInstallIndex(seq:CartSequence|null|undefined):Map<string,number>{
  if(!seq) return new Map();
  const state=carryState(seq);
  if(state.installed) return state.installed;
  const installed=new Map<string,number>();
  cartInstallSteps(seq).forEach((steps,atom)=>{ if(steps.length) installed.set(atom,steps[0] as number); });
  state.installed=installed;
  return installed;
}

function cartInstallSteps(seq:CartSequence|null|undefined):Map<string,number[]>{
  if(!seq) return new Map();
  const state=carryState(seq);
  if(state.installs) return state.installs;
  const order=stepOrderIndex(seq), installs=new Map<string,number[]>();
  (Array.isArray(seq.carts)?seq.carts:[]).forEach(cart=>{
    (cart&&Array.isArray(cart.history)?cart.history:[]).forEach(event=>{
      if(!event||isCarryEvent(event)||!order.has(String(event.step))) return;
      const at=order.get(String(event.step)) as number;
      (Array.isArray(event.add)?event.add:[]).forEach(atom=>{
        const id=String(atom), list=installs.get(id)||[];
        if(!list.includes(at)) list.push(at);
        installs.set(id,list);
      });
    });
  });
  installs.forEach(list=>list.sort((a,b)=>a-b));
  state.installs=installs;
  return installs;
}

function stepBuilds(seq:CartSequence,state:CarryCache):Uint32Array[]{
  if(state.steps) return state.steps;
  const model=state.model, width=bitsAll(model.count).length;
  if(model===EVERY_OCCURRENCE){ state.steps=(seq.steps||[]).map(()=>bitsAll(1)); return state.steps; }
  const segments=new Map<string,Partial<TimelineSegment>>();
  Object.values(seq.stageTimelines||{}).forEach(stage=>((stage&&stage.segments)||[]).forEach(segment=>{ if(segment&&segment.stepKey) segments.set(String(segment.stepKey),segment); }));
  const steps=(seq.steps||[]).map(step=>{
    const bits=new Uint32Array(width);
    const segment=segments.get(String((step&&(step.key||(step as {id?:string}).id))||''));
    if(!segment) return bits;
    [...(segment.tracks||[]),...((segment.bridgeBefore&&segment.bridgeBefore.tracks)||[])].forEach(track=>{
      const raw=String(track&&track.target||''), hash=raw.indexOf('#');
      const target=hash<0?raw:raw.slice(0,hash), suffix=hash<0?'':raw.slice(hash+1);
      if(!target.startsWith('occ|')) return;
      if(!model.scope||!suffix.startsWith('build:')){ bitsOr(bits,model.occurrence(target)); return; }
      const scoped=model.occurrence(target).slice();
      bitsAnd(scoped,model.scope(suffix));
      bitsOr(bits,scoped);
    });
    return bits;
  });
  state.steps=steps;
  return steps;
}

function cartReferences(seq:CartSequence,state:CarryCache):Map<string,number[]>{
  if(state.references) return state.references;
  const order=stepOrderIndex(seq), references=new Map<string,number[]>();
  Object.values(seq.stageTimelines||{}).forEach(stage=>((stage&&stage.segments)||[]).forEach(segment=>{
    const at=order.get(String(segment&&segment.stepKey||''));
    if(at==null) return;
    (Array.isArray(segment.sets)?segment.sets:[]).forEach(set=>{
      if(!set||!set.id||!isStableSetEntry(set)) return;
      const list=references.get(String(set.id))||[];
      if(!list.includes(at)) list.push(at);
      references.set(String(set.id),list);
    });
  }));
  state.references=references;
  return references;
}

function carrierReach(seq:CartSequence,state:CarryCache,cartId:string,at:number):{builds:Uint32Array;moves:boolean}{
  const steps=seq.steps||[], builds=stepBuilds(seq,state), out=new Uint32Array(bitsAll(state.model.count).length);
  const segments=new Map<string,Partial<TimelineSegment>>();
  Object.values(seq.stageTimelines||{}).forEach(stage=>((stage&&stage.segments)||[]).forEach(segment=>{ if(segment&&segment.stepKey) segments.set(String(segment.stepKey),segment); }));
  const stageAt=(position:number)=>String((steps[position] as {stageId?:string}|undefined)?.stageId??'');
  const done=new Set<number>();
  let moves=false;
  [at,...(cartReferences(seq,state).get(cartId)||[]).filter(position=>position>at)].forEach(start=>{
    const stage=stageAt(start);
    for(let position=start; position<steps.length&&stageAt(position)===stage&&!done.has(position); position++){
      done.add(position);
      bitsOr(out,builds[position] as Uint32Array);
      const step=steps[position], segment=segments.get(String((step&&(step.key||(step as {id?:string}).id))||''));
      if(segment&&!moves) moves=[...(segment.tracks||[]),...((segment.bridgeBefore&&segment.bridgeBefore.tracks)||[])].some(track=>!!track&&track.set===cartId);
    }
  });
  return {builds:out,moves};
}

function cartCarriedAtoms(seq:CartSequence|null|undefined,event:CartEvent|null|undefined):string[]{
  if(!seq||!event||!isCarryEvent(event)||!stationResolver) return [];
  const state=carryState(seq), hit=state.byEvent.get(event);
  if(hit) return hit;
  const out:string[]=[];
  state.byEvent.set(event,out);
  const limit=stepOrderIndex(seq).get(String(event.step));
  const cart=[...cartIndex(seq).values()].find(item=>Array.isArray(item.history)&&item.history.includes(event));
  if(limit==null||!cart) return out;
  const resolver=stationResolver, stations=new Set((event.carry||[]).map(String));
  const model=state.model, builds=stepBuilds(seq,state), installs=cartInstallSteps(seq);
  const {builds:reach,moves}=carrierReach(seq,state,cart.id,limit);
  if(!bitsAny(reach)) return out;
  const seen=new Set<string>();
  (Array.isArray(seq.groups)?seq.groups:[]).forEach(group=>{
    const id=String(group&&group.id||'');
    if(!id||seen.has(id)) return;
    seen.add(id);
    const at=installs.get(id);
    if(!at||!at.length||!((at[0] as number)<limit)) return;
    let atomStations=state.atomStations.get(id);
    if(atomStations===undefined){
      const members=Array.isArray(group.members)?group.members:[];
      const resolved=members.map(member=>resolver(memberOccurrence(member))||'');
      atomStations=!members.length||resolved.some(station=>!station)?null:[...new Set(resolved)];
      state.atomStations.set(id,atomStations);
    }
    if(!atomStations||!atomStations.every(station=>stations.has(station))) return;
    const before=new Uint32Array(reach.length), after=new Uint32Array(reach.length), present=new Uint32Array(reach.length);
    at.forEach(position=>bitsOr(position<limit?before:after,builds[position] as Uint32Array));
    (Array.isArray(group.members)?group.members:[]).forEach(member=>bitsOr(present,model.occurrence(String(member))));
    if(moves){ for(let i=0;i<reach.length;i++) if(((present[i] as number)&~(reach[i] as number))!==0) return; }
    for(let i=0;i<reach.length;i++){
      if(((present[i] as number)&(reach[i] as number)&(before[i] as number)&~(after[i] as number))!==0){ out.push(id); return; }
    }
  });
  return out;
}

export function cartCreatedAt(seq:CartSequence|null|undefined,cartId:string):string|null{
  const cart=cartIndex(seq).get(String(cartId));
  const first=(cart?.history||[]).find(event=>event&&((Array.isArray(event.add)&&event.add.length>0)||isCarryEvent(event)||(Array.isArray(event.nest)&&event.nest.length>0)));
  return first?String(first.step):null;
}

export function setEntryAtoms(seq:CartSequence|null|undefined,set:Partial<StepSet>|null|undefined,stepKey?:string|null):string[]{
  if(!set) return [];
  if(isStableSetEntry(set)) return cartAtomsAt(seq,String(set.id||''),stepKey);
  return (set.members||[]).map(String);
}

export function validateCarts(seq:CartSequence&{stageTimelines?:TimelineSequence['stageTimelines']}):string[]{
  const errors:string[]=[];
  const carts=Array.isArray(seq.carts)?seq.carts:[];
  if(seq.carts!=null&&!Array.isArray(seq.carts)) return ['seq.carts must be an array'];
  const order=stepOrderIndex(seq), atoms=new Set((seq.groups||[]).map(group=>String(group&&group.id||'')));
  const occurrences=new Set<string>();
  (seq.groups||[]).forEach(group=>{ const members=group&&group.members; (Array.isArray(members)?members:[]).forEach(member=>{ const text=String(member); if(text.startsWith('occ|')) occurrences.add(text); }); });
  const seen=new Set<string>();
  carts.forEach((cart,index)=>{
    const prefix='seq.carts['+index+']';
    if(!cart||typeof cart!=='object'){ errors.push(prefix+' must be object'); return; }
    if(typeof cart.id!=='string'||!cart.id) errors.push(prefix+'.id must be non-empty string');
    else if(seen.has(cart.id)) errors.push(prefix+'.id duplicates cart '+cart.id);
    else seen.add(cart.id);
    if(cart.label!=null&&typeof cart.label!=='string') errors.push(prefix+'.label must be string');
    if(!Array.isArray(cart.history)||!cart.history.length){ errors.push(prefix+'.history must be a non-empty array of events'); return; }
    let lastAt=-1;
    cart.history.forEach((event,eventIndex)=>{
      const ep=prefix+'.history['+eventIndex+']';
      if(!event||typeof event!=='object'){ errors.push(ep+' must be object'); return; }
      const extra=Object.keys(event).filter(key=>!['step','add','remove','into','carry','nest','release'].includes(key));
      if(extra.length) errors.push(ep+' has unknown fields '+extra.join(','));
      if(typeof event.step!=='string'||!order.has(event.step)) errors.push(ep+'.step must identify a step');
      else { const at=order.get(event.step) as number; if(at<lastAt) errors.push(ep+'.step is out of step order'); lastAt=at; }
      if(event.add==null&&event.remove==null&&event.carry==null&&event.nest==null&&event.release==null) errors.push(ep+' must add, remove or carry atoms, or nest or release carts');
      (['nest','release'] as const).forEach(field=>{
        const list=event[field] as unknown;
        if(list==null) return;
        if(!Array.isArray(list)||!list.length||list.some(id=>typeof id!=='string'||!id)) errors.push(ep+'.'+field+' must be a non-empty list of cart ids');
      });
      if(event.carry!=null){
        const carry=event.carry as unknown;
        if(!Array.isArray(carry)||!carry.length||carry.some(station=>typeof station!=='string'||!station)) errors.push(ep+'.carry must be a non-empty list of station names');
      }
      (['add','remove'] as const).forEach(field=>{
        const list=event[field];
        if(list==null) return;
        if(!Array.isArray(list)||!list.length||list.some(atom=>typeof atom!=='string'||!atom)) errors.push(ep+'.'+field+' must be a non-empty list of atom ids');
        else list.forEach(atom=>{ if(!atoms.has(atom)&&!(cart.unit===true&&occurrences.has(atom))) errors.push(ep+'.'+field+' names unknown atom '+atom); });
      });
      if(event.into!=null&&(typeof event.into!=='string'||!event.into)) errors.push(ep+'.into must be a cart id');
    });
  });
  carts.forEach(cart=>{ (cart&&cart.history||[]).forEach(event=>{ if(event&&event.into&&!seen.has(event.into)) errors.push('cart '+cart.id+' inserts into unknown cart '+event.into); }); });
  errors.push(...nestingProblems(seq));
  Object.entries(seq.stageTimelines||{}).forEach(([stageId,stage])=>{
    ((stage&&stage.segments)||[]).forEach((segment,segmentIndex)=>{
      (Array.isArray(segment.sets)?segment.sets:[]).forEach((set,setIndex)=>{
        if(!isStableSetEntry(set)) return;
        const sp='seq.stageTimelines['+stageId+'].segments['+segmentIndex+'].sets['+setIndex+']';
        if(!seen.has(String(set.id))) errors.push(sp+' names no cart and lists no members');
        else if(!cartAtomsAt(seq,String(set.id),segment.stepKey).length) errors.push(sp+' cart '+set.id+' holds nothing at step '+segment.stepKey);
      });
    });
  });
  return errors;
}
