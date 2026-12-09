import { cartIndex, cartInstallIndex, cartStationResolver, isCarryEvent, memberOccurrence, stepOrderIndex } from './carts.js';
import type { TimelineSequence } from './stage-timeline.js';

interface CarrierCandidateFinding {
  code:'cart-carries-by-hand';
  cartId:string;
  label:string;
  stepKey:string;
  stations:{station:string;atoms:number;rows:string[]}[];
  message:string;
}

export function carrierCandidateFindings(seq:TimelineSequence|null|undefined):CarrierCandidateFinding[]{
  const resolver=cartStationResolver();
  if(!seq||!resolver||typeof resolver.row!=='function') return [];
  const rowOf=resolver.row;
  const order=stepOrderIndex(seq), installed=cartInstallIndex(seq), carts=cartIndex(seq);
  const atoms=new Map((seq.groups||[]).filter(group=>group&&group.id).map(group=>[String(group.id),group]));
  const placement=(atomId:string):{station:string;row:string}|null=>{
    const members=atoms.get(atomId)?.members||[];
    if(!members.length) return null;
    let station:string|null=null, row:string|null=null;
    for(const member of members){
      const occurrence=memberOccurrence(member), here=resolver(occurrence), line=rowOf(occurrence);
      if(!here||line==null) return null;
      if(station!=null&&(here!==station||line!==row)) return null;
      station=here; row=String(line);
    }
    return station&&!station.startsWith('_')?{station,row:row||''}:null;
  };
  const handedOver=new Map<string,Set<string>>();
  carts.forEach(cart=>(cart.history||[]).forEach(event=>{
    if(!event||!event.into||!Array.isArray(event.remove)) return;
    const key=event.into+'|'+event.step, set=handedOver.get(key)||new Set<string>();
    event.remove.forEach(atom=>set.add(String(atom)));
    handedOver.set(key,set);
  }));
  const findings:CarrierCandidateFinding[]=[];
  carts.forEach(cart=>{
    (cart.history||[]).forEach(event=>{
      if(!event||isCarryEvent(event)||!Array.isArray(event.add)||!event.add.length) return;
      const at=order.get(String(event.step));
      if(at==null) return;
      const inserted=handedOver.get(cart.id+'|'+event.step);
      const byStation=new Map<string,{atoms:number;rows:Set<string>}>();
      event.add.forEach(raw=>{
        const atom=String(raw), first=installed.get(atom);
        if(first==null||!(first<at)||(inserted&&inserted.has(atom))) return;
        const where=placement(atom);
        if(!where) return;
        const entry=byStation.get(where.station)||{atoms:0,rows:new Set<string>()};
        entry.atoms++; entry.rows.add(where.row);
        byStation.set(where.station,entry);
      });
      const stations=[...byStation].filter(([,entry])=>entry.atoms>=2&&entry.rows.size>=2)
        .map(([station,entry])=>({station,atoms:entry.atoms,rows:[...entry.rows].sort()}))
        .sort((a,b)=>a.station.localeCompare(b.station));
      if(!stations.length) return;
      const label=String(cart.label||cart.id);
      findings.push({
        code:'cart-carries-by-hand',cartId:cart.id,label,stepKey:String(event.step),stations,
        message:'"'+label+'" re-carts installed atoms of '+stations.map(entry=>entry.station+' ('+entry.atoms+' atoms from '+entry.rows.length+' rows)').join(', ')
          +' by hand, so an option added to '+(stations.length>1?'those stations':'that station')+' later will not ride along. If the cart carries '
          +(stations.length>1?'them':'it')+', give this event carry: '+JSON.stringify(stations.map(entry=>entry.station))+' (set-cart-carry) instead of the list.'
      });
    });
  });
  return findings;
}
