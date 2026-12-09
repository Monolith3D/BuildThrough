import { calloutMultiplier } from './callout-name.js';

interface TrackerIntroductionStep {
  index:number;
  movers:readonly string[];
  boundaries:readonly {visible?:readonly string[]}[];
  opening?:{visible?:readonly string[]};
  step?:{inspection?:boolean;borrowed?:boolean};
}

export function trackerIntroductions(steps:readonly TrackerIntroductionStep[],live:(key:string)=>boolean,riders:ReadonlySet<string>):Map<number,string[]> {
  const introduced=new Map<number,string[]>(), seen=new Set<string>();
  let first=true;
  for(const step of steps){
    if(step.step?.borrowed===true||(step.step?.inspection===true&&!step.movers.length)) continue;
    const moving=new Set(step.movers), fresh:string[]=[];
    const boundaries=first&&step.opening?[step.opening,...step.boundaries]:step.boundaries;
    first=false;
    for(const state of boundaries) for(const value of state.visible||[]){
      const key=String(value||'');
      if(!key||seen.has(key)) continue;
      seen.add(key);
      if(moving.has(key)||riders.has(key)||!live(key)) continue;
      fresh.push(key);
    }
    if(fresh.length) introduced.set(step.index,fresh);
    step.movers.forEach(key=>seen.add(key));
  }
  return introduced;
}

export interface TrackerUnitBefore { id:string; keys:readonly string[] }

export function trackerAppearingUnits<U extends TrackerUnitBefore>(introduced:readonly string[],units:readonly U[]):{units:U[];rest:string[]}{
  const order=new Map(introduced.map((key,i)=>[key,i]));
  const taken=new Set<string>(), chosen:U[]=[];
  [...units].filter(unit=>unit.keys.length).sort((a,b)=>b.keys.length-a.keys.length).forEach(unit=>{
    if(!unit.keys.every(key=>order.has(key)&&!taken.has(key))) return;
    unit.keys.forEach(key=>taken.add(key));
    chosen.push(unit);
  });
  const first=(unit:U)=>Math.min(...unit.keys.map(key=>order.get(key) as number));
  return {units:chosen.sort((a,b)=>first(a)-first(b)),rest:introduced.filter(key=>!taken.has(key))};
}

export interface TrackerRow { name:string; count:number; keys:string[] }

interface TrackerDelta { name:string; added:number; isNew:boolean; keys:string[] }

interface TrackerPart { key:string; name:string }

interface TrackerState {
  rows:TrackerRow[];
  before:TrackerRow[];
  base:TrackerRow[];
  deltas:TrackerDelta[];
  contents:Map<string,string[]>;
}

export interface TrackerAssembly { key:string; members:readonly string[] }

export interface TrackerLanding { units:readonly (readonly string[])[]; landed:number }

export function trackerStepDeltas(rows:readonly TrackerRow[],parts:readonly TrackerPart[]):TrackerDelta[]{
  const listed=new Set(rows.map(row=>row.name));
  const order:string[]=[], grouped=new Map<string,string[]>();
  parts.forEach(part=>{
    const name=String(part&&part.name||'');
    if(!name) return;
    let keys=grouped.get(name);
    if(!keys){ keys=[]; grouped.set(name,keys); order.push(name); }
    keys.push(String(part.key||''));
  });
  return order.map(name=>{
    const keys=grouped.get(name)||[];
    return {name,added:keys.length,isNew:!listed.has(name),keys};
  });
}

export function applyTrackerDelta(rows:readonly TrackerRow[],delta:TrackerDelta):TrackerRow[]{
  const at=rows.findIndex(row=>row.name===delta.name);
  const keys=[...(delta.keys||[])];
  if(at<0) return [{name:delta.name,count:delta.added,keys},...rows];
  return rows.map((row,index)=>index===at?{name:row.name,count:row.count+delta.added,keys:[...(row.keys||[]),...keys]}:row);
}

export function stageTrackerState(
  steps:readonly number[],
  keysForStep:(index:number)=>readonly string[],
  nameForKey:(key:string)=>string,
  landing?:TrackerLanding|null,
  assembliesForStep?:((index:number)=>readonly TrackerAssembly[])|null
):TrackerState{
  const seen=new Set<string>();
  const owned=new Map<string,string>();
  const contents=new Map<string,string[]>();
  let rows:TrackerRow[]=[], before:TrackerRow[]=[], base:TrackerRow[]=[], deltas:TrackerDelta[]=[];
  const release=(list:TrackerRow[],key:string)=>list.flatMap(row=>{
    if(!(row.keys||[]).includes(key)) return [row];
    const keys=row.keys.filter(entry=>entry!==key);
    return keys.length?[{name:row.name,count:row.count-((row.keys||[]).length-keys.length),keys}]:[];
  });
  const land=(keys:readonly string[]|undefined,assemblies:readonly TrackerAssembly[])=>{
    const fresh:TrackerPart[]=[];
    (keys||[]).forEach(value=>{
      const key=String(value||'');
      if(!key||seen.has(key)) return;
      seen.add(key);
      const name=nameForKey(key);
      if(name) fresh.push({key,name});
    });
    before=rows;
    let kept=rows, parts=fresh;
    const listed=(key:string)=>kept.some(row=>(row.keys||[]).includes(key))||parts.some(part=>part.key===key);
    assemblies.forEach(assembly=>{
      const key=String(assembly&&assembly.key||'');
      const members=[...new Set((assembly&&assembly.members||[]).map(String).filter(member=>member&&member!==key))];
      if(!key||members.length<2) return;
      const took=contents.get(key)||[];
      members.forEach(member=>{
        const holder=owned.get(member);
        if(holder===key) return;
        if(holder){
          kept=release(kept,holder);
          parts=parts.filter(part=>part.key!==holder);
          (contents.get(holder)||[]).forEach(inner=>{ owned.set(inner,key); if(!took.includes(inner)) took.push(inner); });
          owned.set(holder,key);
          return;
        }
        kept=release(kept,member);
        parts=parts.filter(part=>part.key!==member);
        seen.add(member);
        owned.set(member,key);
        if(!took.includes(member)) took.push(member);
      });
      contents.set(key,took);
      seen.add(key);
      if(!listed(key)){
        const name=nameForKey(key);
        if(name) parts=[...parts,{key,name}];
      }
    });
    base=kept;
    deltas=trackerStepDeltas(kept,parts);
    rows=kept;
    deltas.forEach(delta=>{ rows=applyTrackerDelta(rows,delta); });
  };
  const assembliesAt=(index:number)=>(assembliesForStep?assembliesForStep(index):null)||[];
  const last=landing?steps.length-1:-1;
  steps.forEach((index,at)=>{
    if(!landing||at!==last){ land(keysForStep(index)||[],assembliesAt(index)); return; }
    before=rows; base=rows; deltas=[];
    const units=landing.units||[];
    const landed=Math.max(0,Math.min(units.length,Math.floor(landing.landed||0)));
    for(let unit=0;unit<landed;unit++) land(units[unit],unit===units.length-1?assembliesAt(index):[]);
  });
  return {rows,before,base,deltas,contents};
}

const TRACKER_CART_PREFIX='cart|';
export function trackerInSightKeys(
  shown:Iterable<string>,
  expand:(target:string)=>readonly string[],
  standsFor:(target:string)=>readonly string[]|null
):Set<string>{
  const out=new Set<string>();
  for(const target of shown){
    const copy=standsFor(target);
    (copy||expand(target)).forEach(key=>out.add(key));
  }
  return out;
}

export function trackerLegendRows<K>(units:readonly {name:string;count:number;keys:readonly K[];assembly:boolean}[]):{name:string;count:number;units:number[];keys:K[];assembly:boolean}[]{
  const rows:{name:string;count:number;units:number[];keys:K[];assembly:boolean}[]=[];
  units.forEach((unit,index)=>{
    if(!unit.name) return;
    const last=rows[rows.length-1];
    if(last&&!last.assembly&&!unit.assembly&&last.name===unit.name){ last.count+=unit.count; last.units.push(index); last.keys.push(...unit.keys); return; }
    rows.push({name:unit.name,count:unit.count,units:[index],keys:[...unit.keys],assembly:unit.assembly});
  });
  return rows;
}

export function trackerLegendCopies<R extends {count:string;keys:readonly string[]}>(copies:readonly R[],legend:readonly {count:number;keys:readonly string[]}[]):R[]{
  return copies.filter(copy=>{
    const shown=Number.parseInt(copy.count,10)||1;
    return !copy.keys.length||!legend.some(row=>row.count>=shown&&copy.keys.every(key=>row.keys.includes(key)));
  });
}

export function trackerRowsSame(a:readonly TrackerRow[],b:readonly TrackerRow[]):boolean{
  const keys=(row:TrackerRow)=>[...(row.keys||[])].map(String).sort().join('\n');
  return a.length===b.length&&a.every((row,index)=>{ const other=b[index]; return !!other&&other.name===row.name&&other.count===row.count&&keys(other)===keys(row); });
}

export function trackerOutermostOwners(units:readonly {id:string;keys:readonly string[];parent?:string|null}[]):Map<string,string>{
  const parentOf=new Map(units.map(unit=>[unit.id,unit.parent??null]));
  const depth=(id:string)=>{ let n=0; for(let at=parentOf.get(id),guard=0;at&&guard<units.length;at=parentOf.get(at),guard++) n++; return n; };
  const out=new Map<string,string>(), level=new Map(units.map(unit=>[unit.id,depth(unit.id)]));
  units.forEach(unit=>unit.keys.forEach(key=>{ const held=out.get(key); if(held===undefined||(level.get(unit.id)??0)<(level.get(held)??0)) out.set(key,unit.id); }));
  return out;
}

export function trackerCartKey(cartId:string):string{ return TRACKER_CART_PREFIX+String(cartId||''); }
export function isTrackerCartKey(key:unknown):key is string{ return typeof key==='string'&&key.startsWith(TRACKER_CART_PREFIX); }
export function trackerCartId(key:string):string{ return isTrackerCartKey(key)?key.slice(TRACKER_CART_PREFIX.length):''; }

export function trackerAssembledBefore(
  steps:readonly number[],
  keysForStep:(index:number)=>readonly string[],
  standsForStep:(index:number)=>readonly string[]
):Set<string>{
  const out=new Set<string>();
  const take=(keys:readonly string[]|null|undefined)=>{ (keys||[]).forEach(value=>{ const key=String(value||''); if(key) out.add(key); }); };
  steps.forEach(index=>{ take(keysForStep(index)); take(standsForStep(index)); });
  return out;
}

export function trackerSplitKeys(
  keys:readonly string[],
  assembled:ReadonlySet<string>,
  cartForKey:(key:string)=>string|null|undefined,
  itemForKey:(key:string)=>string|null|undefined
):string[]{
  const out:string[]=[], seen=new Set<string>();
  (keys||[]).forEach(value=>{
    const key=String(value||'');
    if(!key) return;
    const cart=assembled.has(key)?cartForKey(key):null;
    const id=cart?trackerCartKey(cart):String(itemForKey(key)||'');
    if(!id||seen.has(id)) return;
    seen.add(id);
    out.push(id);
  });
  return out;
}

export function trackerUnitOrder<T extends {win:readonly [number,number]}>(units:readonly T[]):T[]{
  return [...units].sort((a,b)=>a.win[1]-b.win[1]||a.win[0]-b.win[0]);
}

export interface TrackerRowParts { count:string; name:string }

export const TRACKER_SINGLE_COUNT='1x';

export function trackerParts(name:string,count:number):TrackerRowParts{
  const label=calloutMultiplier(name,count);
  const cut=label.slice(0,Math.max(0,label.length-name.length)).trim();
  return {count:cut||TRACKER_SINGLE_COUNT,name};
}

export function trackerRowParts(row:TrackerRow):TrackerRowParts{ return trackerParts(row.name,row.count); }

export interface TrackerTint { names:string[]; at:number }

export function trackerTintAfter(prev:TrackerTint|null,arrived:readonly string[],sameStep:boolean,now:number,life:number):TrackerTint|null{
  if(arrived.length) return {names:[...arrived],at:now};
  if(!sameStep) return null;
  return prev&&now-prev.at<life ? prev : null;
}
