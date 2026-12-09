import { cartIndex, cartOwnAtomsAt, stepOrderIndex } from './carts.js';
import { groupMemberIndex } from './stage-timeline.js';
import type { TimelineSequence } from './stage-timeline.js';

interface EmptyAtomFinding {
  code:'cart-holds-empty-atom';
  cartId:string;
  label:string;
  atomId:string;
  stepKeys:string[];
  message:string;
}

function stepRuns(stepKeys:string[],order:Map<string,number>):string{
  const runs:string[][]=[];
  let last=-2;
  stepKeys.forEach(key=>{
    const at=order.get(key) as number;
    if(at===last+1&&runs.length) (runs[runs.length-1] as string[]).push(key); else runs.push([key]);
    last=at;
  });
  return runs.map(run=>run.length>1?run[0]+' to '+run[run.length-1]:String(run[0])).join(', ');
}

export function emptyAtomCartFindings(seq:TimelineSequence|null|undefined):EmptyAtomFinding[]{
  if(!seq) return [];
  const groups=Array.isArray(seq.groups)?seq.groups:[];
  const known=new Map(groups.filter(group=>group&&group.id).map(group=>[String(group.id),group]));
  const parts=groupMemberIndex(seq);
  const empty=(atom:string)=>known.has(atom)&&!(parts.get(atom)||[]).length;
  if(![...known.keys()].some(empty)) return [];
  const order=stepOrderIndex(seq);
  const keyAt:string[]=[];
  order.forEach((at,key)=>{ keyAt[at]=key; });
  const findings:EmptyAtomFinding[]=[];
  cartIndex(seq).forEach(cart=>{
    const events=new Set<number>();
    (cart.history||[]).forEach(event=>{ const at=event&&order.get(String(event.step)); if(at!=null) events.add(at); });
    if(!events.size) return;
    const held=new Map<string,string[]>();
    let members:string[]=[];
    for(let at=Math.min(...events); at<keyAt.length; at++){
      const key=keyAt[at];
      if(key==null) continue;
      if(events.has(at)) members=cartOwnAtomsAt(seq,cart.id,key).filter(empty);
      members.forEach(atom=>{ const list=held.get(atom)||[]; list.push(key); held.set(atom,list); });
    }
    const label=String(cart.label||cart.id);
    held.forEach((stepKeys,atomId)=>{
      const name=String(known.get(atomId)?.name||'');
      findings.push({
        code:'cart-holds-empty-atom',cartId:cart.id,label,atomId,stepKeys,
        message:'"'+label+'" holds atom '+atomId+(name&&name!==atomId?' ("'+name+'")':'')+', which has no parts, at '
          +stepRuns(stepKeys,order)+'. Remove it from the cart, or give the atom its parts.'
      });
    });
  });
  return findings;
}
