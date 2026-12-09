import * as THREE from 'three';
import { ST } from './state.js';
import { MODEL_STATE, modelSlotTarget } from './state-model.js';
import { at } from './checked.js';
import { indexOccurrenceSlots, occPosKey } from './instance.js';
import { inBuild, inBuildFor } from './sequence.js';
import { fGroupOf, sani, occurrenceRegistryKey, secOf } from './util.js';
import type { BuildConfig } from './build-lanes.js';
import type { MeshLibrary } from './meshlib.js';
import type { BuilderRegistryEntry, BuilderVariant } from './state.js';
import type { VariantIndexRow } from './build-resolve.js';
import { effectiveMatrixMm } from './placement.js';
import { cartStationResolverFromManifest, setCartStationResolver } from './carts.js';
import type { MeshFrame } from './placement.js';

interface LoaderPart {
  narrationOnly?:boolean;sceneAsset?:BuilderRegistryEntry['sceneAsset'];
  occId?:string;comp?:string;componentId?:string;geomId?:string;name?:string;rel?:string[];
  sec?:string;path?:string;sourcePath?:string;cfg?:BuildConfig;fgroup?:string;ungrouped?:boolean;c?:number[];m?:number[];meshFrame?:MeshFrame;
}
interface ManifestVariant { parts?:LoaderPart[] }
type ManifestEntries=Array<[string,ManifestVariant]>;
interface PoolRecord { part:LoaderPart;members:Set<number>;registryKey:string }
interface PoolSummary { occurrences:number;variants:number;rendered:number }

const _mpos=new THREE.Vector3();
const _mq=new THREE.Quaternion();
const _msc=new THREE.Vector3();

interface ShareTarget {
  registry:Map<string,BuilderRegistryEntry>;
  variants:Array<BuilderVariant|null>;
  cells:Array<{group:THREE.Object3D;root:THREE.Object3D}>;
  VARIANT_INDEX:VariantIndexRow[]|null;
  nVar:number;
  OCCURRENCE_SLOTS:Map<string,readonly string[]>;
  OCCURRENCE_SLOT_REP:Map<string,string>;
  BUILD?:{keep?:Set<string>;exclude?:Set<string>}|null;
  anchor?:boolean;
}

function stateTarget():ShareTarget{ return modelSlotTarget(); }

export function buildShared(entries:ManifestEntries, library:MeshLibrary, target:ShareTarget=stateTarget()){
  const anchor=target===modelSlotTarget()||target.anchor===true;
  if(anchor) ST._symAxis=new Map();
  if(anchor) setCartStationResolver(cartStationResolverFromManifest(Object.fromEntries(entries)));
  const pool=new Map<string,PoolRecord>();

  entries.forEach(([_vkey, info], variantIndex)=>{
    const parts=info&&Array.isArray(info.parts)?info.parts:[];
    parts.forEach(part=>{
      const occurrenceId=String(part.occId||occPosKey(part));
      const registryKey=occurrenceRegistryKey(occurrenceId);
      if(!part.narrationOnly&&(anchor ? (MODEL_STATE.BUILD&&!inBuild(registryKey)) : (target.BUILD&&!inBuildFor(registryKey,target.BUILD)))) return;
      let record=pool.get(occurrenceId);
      if(!record){ record={part,members:new Set<number>(),registryKey}; pool.set(occurrenceId,record); }
      record.members.add(variantIndex);
    });
  });

  pool.forEach(record=>{
    const part=record.part;
    const representative=record.members.values().next().value;
    if(representative===undefined) return;
    const name=part.name||(part.rel&&part.rel[part.rel.length-1])||part.comp||part.componentId||part.geomId||record.registryKey;
    const section=part.sec||secOf(part.path||part.sourcePath||'');
    target.registry.set(record.registryKey,{
      meshes:[],
      name,
      comp:part.comp||part.componentId||part.geomId||name,
      occId:part.occId||'',
      geomId:part.geomId||'',
      componentId:part.componentId||'',
      vi:representative,
      members:record.members,
      cfgVars:null,
      vkey:at(entries,representative)[0],
      label:'',
      cfg:part.cfg||{},
      sec:section,
      fgroup:part.fgroup||fGroupOf(section),
      ungrouped:!!part.ungrouped,
      c:part.c,
      m:part.m,
      ...(part.meshFrame?{meshFrame:part.meshFrame}:{}),
      path:part.path||'',
      sourcePath:part.sourcePath||part.path||''
      ,...(part.narrationOnly?{narrationOnly:true}:{}),...(part.sceneAsset?{sceneAsset:part.sceneAsset}:{})
    });
  });

  indexOccurrenceSlots(target.registry,target);

  const warned=new Set<string>();
  entries.forEach(([vkey], variantIndex)=>{
    const cell=new THREE.Group();
    ST.spreadRoot.add(cell);
    target.cells[variantIndex]={group:cell,root:cell};
    const keys:string[]=[];
    pool.forEach(record=>{
      if(!record.members.has(variantIndex)) return;
      keys.push(record.registryKey);
      const part=record.part;
      if(!Array.isArray(part.m)||part.m.length!==16){
        if(Object.prototype.hasOwnProperty.call(part,'meshFrame')) throw new Error('mesh frame requires a source occurrence matrix');
        return;
      }
      const matrix=effectiveMatrixMm(part);
      ST._m4.set(at(matrix,0),at(matrix,1),at(matrix,2),at(matrix,3),at(matrix,4),at(matrix,5),at(matrix,6),at(matrix,7),at(matrix,8),at(matrix,9),at(matrix,10),at(matrix,11),at(matrix,12),at(matrix,13),at(matrix,14),at(matrix,15));
      ST._m4.decompose(_mpos,_mq,_msc);
      const componentKey=sani(part.comp||part.componentId||part.geomId||'');
      const meshes=library.get(componentKey);
      if(!meshes){
        if(!warned.has(componentKey)){ warned.add(componentKey); console.warn('no library mesh for', componentKey); }
        return;
      }
      meshes.forEach(source=>{
        const mesh=new THREE.Mesh(source.geom, source.mat.clone());
        if(part.narrationOnly) mesh.visible=false;
        mesh.position.copy(_mpos);
        mesh.quaternion.copy(_mq);
        mesh.scale.copy(_msc);
        mesh.userData.partKey=record.registryKey;
        mesh.userData.cellVi=variantIndex;
        mesh.userData.geometryMeshIndex=Number.isInteger(source.meshIndex)?source.meshIndex:0;
        mesh.userData.seat=mesh.position.clone();
        cell.add(mesh);
        const registryEntry=target.registry.get(record.registryKey);
        if(registryEntry) registryEntry.meshes.push(mesh);
      });
    });
    target.variants[variantIndex]={vi:variantIndex,vkey,label:String(vkey).replace(/:\d+$/,'').replace(/[_-]+/g,' '),keys};
  });

  target.VARIANT_INDEX=entries.map(([vkey],vi)=>({vi,vkey,cfg:{}}));
  target.nVar=entries.length;
  const summary:PoolSummary={occurrences:pool.size,variants:entries.length,rendered:[...target.registry.values()].reduce((sum,entry)=>sum+entry.meshes.length,0)};
  if(anchor) Object.assign(window,{__pool:summary});
}
