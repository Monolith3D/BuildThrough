import { buildSpecFromMatrix } from './build-resolve.js';
import { inBuildFor } from './sequence.js';
import { occurrenceRegistryKey } from './util.js';
import type { MatrixConfig } from './matrix-selection.js';

export interface ConfigureHideGroup {
  id:string;parent?:string|null;members?:readonly string[];cfgExclude?:boolean;cfgExcludeTabs?:readonly string[];
}
export interface ConfigureHideSequence {
  groups?:readonly ConfigureHideGroup[];roleGroup?:Readonly<Record<string,string|null|undefined>>;
}

export function configureHiddenGroups(sequence:ConfigureHideSequence|null|undefined,tab=''):Set<string>{
  const groups=new Map((sequence?.groups||[]).filter(group=>group&&group.id).map(group=>[group.id,group]));
  const hidden=new Set<string>();
  groups.forEach(group=>{
    const seen=new Set<string>();
    let current:ConfigureHideGroup|undefined=group;
    while(current&&!seen.has(current.id)){
      if(current.cfgExclude||(tab&&current.cfgExcludeTabs?.includes(tab))){ hidden.add(group.id);break; }
      seen.add(current.id);
      current=current.parent?groups.get(current.parent):undefined;
    }
  });
  return hidden;
}

function sequenceMemberGroups(sequence:ConfigureHideSequence|null|undefined):(key:string)=>readonly string[]{
  const index=new Map<string,string[]>();
  (sequence?.groups||[]).forEach(group=>(group?.members||[]).forEach(member=>{
    const list=index.get(member);
    if(list) list.push(group.id);
    else index.set(member,[group.id]);
  }));
  return key=>index.get(key)||[];
}

export function configureGroupHides(sequence:ConfigureHideSequence|null|undefined,tab='',
  groupsOf:(key:string)=>readonly string[]=sequenceMemberGroups(sequence)):(key:string)=>boolean{
  const hidden=configureHiddenGroups(sequence,tab);
  if(!hidden.size) return ()=>false;
  const roleGroup=sequence?.roleGroup||{};
  return key=>{
    const home=roleGroup[key];
    return (!!home&&hidden.has(home))||groupsOf(key).some(id=>hidden.has(id));
  };
}

export function wholeBuildTab(tabs:readonly {id:string}[]|null|undefined):string{
  return tabs&&tabs.length>1?String(tabs[tabs.length-1]?.id||''):'';
}

export interface ConfigureHidden {
  outOfBuild:Set<string>;
  hidden:Set<string>;
}

export function configureHiddenOccurrences(config:MatrixConfig,sequence:ConfigureHideSequence|null|undefined,tab:string,
  occurrenceIds:Iterable<string>):ConfigureHidden{
  const build=buildSpecFromMatrix(config);
  const hides=configureGroupHides(sequence,tab);
  const outOfBuild=new Set<string>(), hidden=new Set<string>();
  const judge=(name:string,key:string)=>{
    const out=!inBuildFor(key,build);
    if(out) outOfBuild.add(name);
    if(out||hides(key)) hidden.add(name);
  };
  for(const id of occurrenceIds) judge(id,occurrenceRegistryKey(id));
  const others=new Set<string>(Object.keys(sequence?.roleGroup||{}));
  (sequence?.groups||[]).forEach(group=>(group?.members||[]).forEach(member=>others.add(member)));
  others.forEach(key=>{ if(!key.startsWith('occ|')) judge(key,key); });
  return {outOfBuild,hidden};
}
