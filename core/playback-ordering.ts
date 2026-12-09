import { at, must } from './checked.js';
export interface OccurrencePart { occId?:string;c?:number[]|undefined;m?:number[]|undefined;comp?:string|undefined;componentId?:string;geomId?:string;name?:string;sourcePath?:string;path?:string }
export type OrderingBox=readonly [readonly number[],readonly number[]];
export interface OrderingUnit { id:string;b0:OrderingBox|null;b1:OrderingBox|null }
interface PlaybackParticipant { id:string;representative:string;group?:string;ancestors?:string[] }
interface ParticipantOrderOptions { groups?:readonly string[];participantOrder?:readonly string[] }

export function functionalParticipantRepresentative(root:string, representative:string, ancestors:readonly string[]){
  const index=root?ancestors.indexOf(root):-1;
  return index>0?at(ancestors,index-1):representative;
}

export function playbackParticipantLeaders(participants:PlaybackParticipant[]):string[]{
  const leaders=new Map<string,string>();
  participants.forEach(part=>{if(!leaders.has(part.representative)) leaders.set(part.representative,part.id);});
  return [...leaders.values()];
}

export function playbackParticipantSlots(participants:PlaybackParticipant[], spatial:string[], options:ParticipantOrderOptions={}){
  const byId=new Map(participants.map(part=>[part.id,part])), physical=new Map<string,PlaybackParticipant[]>();
  participants.forEach(part=>{const peers=physical.get(part.representative)||[];peers.push(part);physical.set(part.representative,peers);});
  const groups=options.groups||[], groupSlots=groups.length>1;
  const ranked=groupSlots?[...spatial].sort((a,b)=>{
    const ga=groups.indexOf(byId.get(a)?.group||''),gb=groups.indexOf(byId.get(b)?.group||'');
    return (ga<0?groups.length:ga)-(gb<0?groups.length:gb);
  }):spatial;
  const automatic=ranked.map(id=>must(byId.get(id),`participant ${id}`).representative);
  const authored=[...new Set((options.participantOrder||[]).map(id=>byId.get(id)?.representative??id).filter(rep=>physical.has(rep)))],seen=new Set(authored);
  const order=authored.concat(automatic.filter(rep=>!seen.has(rep))),assigned=new Map<string,number>(),slots=new Map<string,number>();
  order.forEach(rep=>{
    const peers=must(physical.get(rep),`participants of ${rep}`);
    const slotKey=groupSlots?'g|'+(at(peers,0).group||rep):rep;
    if(!assigned.has(slotKey)) assigned.set(slotKey,assigned.size);
    const slot=must(assigned.get(slotKey),`slot ${slotKey}`);
    peers.forEach(part=>slots.set(part.id,slot));
  });
  return {order,slots};
}

const slotNumber=(value:unknown)=>Number.isFinite(Number(value))?Math.round(Number(value)*1000000)/1000000:0;
export function occurrenceSlotSignature(part:OccurrencePart|null|undefined){
  const geometry=String(part&&(part.geomId||part.componentId||part.comp||part.name)||'').trim();
  if(!geometry) return '';
  const sourceMatrix=part?.m, sourceCenter=part?.c;
  const matrix=Array.isArray(sourceMatrix)&&sourceMatrix.length===16?sourceMatrix.map(slotNumber)
    :Array.isArray(sourceCenter)?sourceCenter.map(slotNumber):[];
  return matrix.length?geometry+'@'+matrix.join(','):'';
}

export function occurrenceSlotIndex(parts:Iterable<readonly [string,OccurrencePart]>){
  const buckets=new Map<string,string[]>(), slots=new Map<string,readonly string[]>(), representatives=new Map<string,string>();
  for(const [key,part] of parts){
    const signature=occurrenceSlotSignature(part);
    if(!signature) continue;
    const bucket=buckets.get(signature)||[];
    bucket.push(key);buckets.set(signature,bucket);
  }
  buckets.forEach(keys=>{
    keys.sort((a,b)=>String(a).localeCompare(String(b)));
    const frozen=Object.freeze(keys.slice());
    keys.forEach(key=>{slots.set(key,frozen);representatives.set(key,at(frozen,0));});
  });
  return {slots,representatives};
}

const center=(box:OrderingBox)=>[0,1,2].map(i=>(at(box[0],i)+at(box[1],i))*0.5);
const lengthSq=(v:readonly number[])=>at(v,0)*at(v,0)+at(v,1)*at(v,1)+at(v,2)*at(v,2);
const dot=(a:readonly number[],b:readonly number[])=>at(a,0)*at(b,0)+at(a,1)*at(b,1)+at(a,2)*at(b,2);
export function playbackSpatialOrder(units:OrderingUnit[],fromStart=false):string[]{
  if(units.length<2) return units.map(row=>row.id);
  const info=units.map(row=>{
    const start=row.b0&&center(row.b0), finish=row.b1&&center(row.b1);
    return {...row,travel:start&&finish?finish.map((v,i)=>v-at(start,i)):[0,0,0]};
  });
  let direction=[0,0,0];
  info.forEach(row=>{direction=direction.map((v,i)=>v+at(row.travel,i));});
  if(lengthSq(direction)<1e-6){
    const best=info.reduce<typeof info[number]|null>((current,row)=>!current||lengthSq(row.travel)>lengthSq(current.travel)?row:current,null);
    if(best&&lengthSq(best.travel)>1e-6) direction=best.travel.slice();
    else return units.map(row=>row.id).sort();
  }
  const scale=1/Math.sqrt(lengthSq(direction));
  direction=direction.map(v=>v*scale);
  const depth=new Map(info.map(row=>{
    const box=fromStart?row.b0:row.b1;
    return [row.id,box?(fromStart?dot(center(box),direction):dot(direction.map((v,i)=>at(box[v>=0?1:0],i)),direction)):-Infinity];
  }));
  return units.map(row=>row.id).sort((a,b)=>{
    const delta=must(depth.get(b),`depth of ${b}`)-must(depth.get(a),`depth of ${a}`);
    return Math.abs(delta)>1e-4?delta:(a<b?-1:a>b?1:0);
  });
}
