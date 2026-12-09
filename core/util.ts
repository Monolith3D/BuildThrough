import { ORIENT_STATE } from './state-orient.js';
import { CURSOR_STATE } from './state-cursor.js';
import { CONFIGURATION_STATE } from './state-configuration.js';
import { MATRIX_STATE } from './state-matrix.js';
import { MODEL_STATE } from './state-model.js';
import { must } from './checked.js';
import { currentAssemblySource } from './assembly-source.js';
import type { BuilderRegistryEntry, BuilderSequenceStep } from './state.js';
import type * as THREE from 'three';
import { fadeTransparentEdges } from './transparent-material.js';
import { buildConfigKey, buildOverrideToken, configCode, selectBuildOverrideToken } from './build-lanes.js';
import { dimensionCode } from './dimensions.js';

export const clone=<T>(o:T):T=>JSON.parse(JSON.stringify(o)) as T;

export { kelvinRGB } from './environment.js';

export const sani3=(s:unknown)=>String(s||'').replace(/\s/g,'_').replace(/[\[\]\.:\/]/g,'');
const occurrenceKeys=new Map<string,string>();
const OCCURRENCE_KEY_ENTRIES=16384, OCCURRENCE_KEY_CHARACTERS=1<<20;
let occurrenceKeyCharacters=0;
export function occurrenceRegistryKey(value:unknown):string{
  const raw=String(value||''), cached=occurrenceKeys.get(raw);
  if(cached!==undefined) return cached;
  const key='occ|'+sani3(raw), characters=raw.length+key.length;
  if(characters<=OCCURRENCE_KEY_CHARACTERS){
    while(occurrenceKeys.size>=OCCURRENCE_KEY_ENTRIES || occurrenceKeyCharacters+characters>OCCURRENCE_KEY_CHARACTERS){
      const [oldest,oldestKey]=must(occurrenceKeys.entries().next().value,'oldest occurrence key');
      occurrenceKeyCharacters-=oldest.length+oldestKey.length;
      occurrenceKeys.delete(oldest);
    }
    occurrenceKeys.set(raw,key);
    occurrenceKeyCharacters+=characters;
  }
  return key;
}
export const sani=(s:unknown)=>String(s||'').replace(/[^A-Za-z0-9]+/g,'_').replace(/^_|_$/g,'');
export function inVar(e:BuilderRegistryEntry|null|undefined,vi:number|null|undefined){ return vi==null || (e?.members? e.members.has(vi) : e?.vi===vi); }
const _stripCount=(k:unknown)=>String(k).replace(/:\d+$/,'');

export function secOf(path:unknown){
  const parts=String(path||'').split('+').filter(Boolean);
  return sani(_stripCount(parts[1]||parts[0]||'assembly')).toLowerCase()||'assembly';
}
export function fGroupOf(sec:string|null|undefined){ return sec||'assembly'; }

export const inCell=(m:THREE.Object3D)=>CURSOR_STATE.previewVariant==null || m.userData.cellVi==null || m.userData.cellVi===CURSOR_STATE.previewVariant;
export { ease, screwProgress, screwTimeSplit } from './motion-progress.js';
export const clamp=(v:number,a:number,b:number)=>Math.max(a,Math.min(b,v));
export function activeBuildOverrideToken(){
  const build=MODEL_STATE.BUILD||MODEL_STATE.VIEW_BUILD, config=build&&build.config;
  return config&&MATRIX_STATE.MAT?buildOverrideToken(MATRIX_STATE.MAT,buildConfigKey(MATRIX_STATE.MAT,config)):null;
}
function overrideLookup(keys:()=>Iterable<unknown>):(key:string)=>string|null{
  const build=MODEL_STATE.BUILD||MODEL_STATE.VIEW_BUILD, config=build&&build.config, matrix=MATRIX_STATE.MAT;
  if(!config||!matrix) return ()=>null;
  const tokens=new Map<string,string[]>();
  for(const value of keys()) for(let text=String(value||''),h=text.indexOf('#build:');h>=0;h=text.indexOf('#build:',h+1)){ const key=text.slice(0,h), list=tokens.get(key); if(list) list.push(text.slice(h+1)); else tokens.set(key,[text.slice(h+1)]); }
  if(!tokens.size) return ()=>null;
  const exact=activeBuildOverrideToken();
  return key=>{ const list=tokens.get(String(key)); return !list?null:exact&&list.includes(exact)?exact:selectBuildOverrideToken(matrix,config,list) as string|null; };
}
export function activeBuildOverrideTarget(key:string,targets:unknown[]|null|undefined){ const token=overrideLookup(()=>targets||[])(key); return token?key+'#'+token:null; }
export const buildOverrides=(record:object|null|undefined)=>overrideLookup(()=>record&&typeof record==='object'?Object.keys(record):[]);
interface VisibilityStep extends BuilderSequenceStep { bCell?:Record<string,boolean|0|1>;vCell?:Record<string,boolean|0|1> }
export function visIn(step:VisibilityStep|null|undefined,visSet:Set<string>,r:string,vi:number|null|undefined,cells=buildOverrides(step&&step.bCell)){
  const bc=step&&step.bCell, token=bc&&cells(r);
  if(bc&&token){ const o=bc[r+'#'+token]; if(o!=null) return !!o; }
  const vc=step&&step.vCell;
  if(vc){ const o=vc[r+'#'+vi]; if(o!=null) return !!o; }
  return visSet.has(r);
}
export function filterBuildScopedTargets(targets:Iterable<unknown>):string[]{
  const list=[...targets].map(target=>String(target||'')), at=(target:string)=>target.indexOf('#build:');
  if(!list.some(target=>at(target)>0)||!activeBuildOverrideToken()) return list;
  const chosen=overrideLookup(()=>list);
  return list.filter(target=>{ const h=at(target); return h<0||h>0&&target===target.slice(0,h)+'#'+chosen(target.slice(0,h)); });
}
type OpacityMaterial=THREE.Material&{opacity:number;transparent:boolean;depthWrite:boolean;userData:{baseOpacity?:number}};
export function meshOpacity(m:THREE.Mesh,v:number){ const ms=(Array.isArray(m.material)?m.material:[m.material]) as OpacityMaterial[];
  const overlays=Array.isArray(m.userData&&m.userData.faceAppearanceOverlays)?(m.userData.faceAppearanceOverlays as THREE.Mesh[]):[];
  overlays.forEach(overlay=>{ ((Array.isArray(overlay.material)?overlay.material:[overlay.material]) as OpacityMaterial[]).forEach(mt=>ms.push(mt)); });
  ms.forEach(mt=>{ const base=(mt.userData&&mt.userData.baseOpacity!=null)?mt.userData.baseOpacity:1; const o=v*base; mt.transparent=o<0.999; mt.opacity=o; mt.depthWrite=o>=0.999; });
  fadeTransparentEdges(m,v); }
export function normVi(){ return CURSOR_STATE.previewVariant!=null ? CURSOR_STATE.previewVariant : ORIENT_STATE.orienting; }
export function prettyBuildId(id:unknown){ return String(id||'').replace(/[_-]+/g,' ').replace(/\b\w/g,c=>c.toUpperCase()); }
export function cfgCode(){
  if(!CONFIGURATION_STATE.treeCfg) return '';
  const letters=configCode(MATRIX_STATE.MAT,CONFIGURATION_STATE.treeCfg);
  if(!letters) return '';
  const tail=dimensionCode(MATRIX_STATE.MAT,CONFIGURATION_STATE.cfgSize,CONFIGURATION_STATE.treeCfg);
  return tail?letters+'-'+tail:letters;
}
export function monoTerms(s:unknown){ return String(s||''); }

export function partTypeName(key:string){ const e=MODEL_STATE.registry.get(key); const n=(e?.name||key); return n.replace(/--\d+$/,'').replace(/:\d+$/,'').trim(); }
export function geometryKeyOfEntry(e:BuilderRegistryEntry|null|undefined,fallback=''){ if(e?.geomId) return String(e.geomId); return sani(String((e&&(e.comp||e.name))||fallback||'')).toLowerCase(); }
export function listPhrase(a:readonly string[]){ return a.length<=1?(a[0]||''):a.slice(0,-1).join(', ')+' and '+a[a.length-1]; }
export function groupById(id:string){ return currentAssemblySource()?.groups.find(group=>group.id===id); }
export function groupMembers(gid:string){ const source=currentAssemblySource(); return [...MODEL_STATE.registry.keys()].filter(key=>(source?.roleGroup[key]||null)===gid); }
export function esc(s:unknown){ return String(s||'').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/"/g,'&quot;'); }
