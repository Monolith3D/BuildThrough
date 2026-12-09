import type { TimelineGroup } from './stage-timeline.js';
import { at } from './checked.js';

type GroupAncestors = (key:string)=>Iterable<string>;

function usefulName(group:TimelineGroup|undefined):string {
  const name=String(group?.name||'').replace(/\s+/g,' ').trim();
  return /^group\s+\d+$/i.test(name)?'':name;
}

export function functionalGroupLabel(keys:Iterable<string>,groups:TimelineGroup[],ancestorsFor:GroupAncestors):string {
  const unique=[...new Set([...keys].map(key=>at(String(key).split('#'),0)).filter(Boolean))];
  if(!unique.length) return '';
  const byId=new Map(groups.map(group=>[group.id,group]));
  const chains=unique.map(key=>[...ancestorsFor(key)].filter(groupId=>byId.has(groupId)));
  if(chains.some(chain=>!chain.length)) return '';
  const shared=at(chains,0).find(groupId=>chains.every(chain=>chain.includes(groupId))&&!!usefulName(byId.get(groupId)));
  return shared?usefulName(byId.get(shared)):'';
}
