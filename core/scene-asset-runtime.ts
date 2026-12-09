import { must } from './checked.js';
import * as THREE from 'three';
import { MODEL_STATE } from './state-model.js';
import { scenePlacementMatrix } from './z-corner.js';
import { readSceneAsset, sceneAssetDescriptors, sceneOccurrences } from './scene-assets.js';
import type { SceneAsset, SceneAssetDescriptor, SceneOccurrence, SceneCells } from './scene-assets.js';
import type { MeshLibrary } from './meshlib.js';
import { buildMeshLib } from './meshlib.js';
import { cellsSelected } from './matrix-selection-domain.js';
import { markSceneForeign } from './scene-epoch.js';
import { invalidate } from './instance.js';
import { sani } from './util.js';
interface LoadedSceneAsset {id:string;descriptor:SceneAssetDescriptor;asset:SceneAsset}
const loaded=new WeakMap<object,LoadedSceneAsset[]>();
export async function loadSceneAssetLibrary(doc:unknown,read:(url:string)=>Promise<unknown>,load:(url:string)=>Promise<{scene:THREE.Object3D}>,library:MeshLibrary):Promise<Array<SceneOccurrence&{narrationOnly:true;sceneAsset:{descriptor:string;cells?:SceneCells}}>>{
  const descriptors=sceneAssetDescriptors(doc),assets=new Map<string,SceneAsset>(),rows:LoadedSceneAsset[]=[];
  for(const [id,descriptor] of Object.entries(descriptors)){
    let asset=assets.get(descriptor.asset);
    if(!asset){
      asset=readSceneAsset(await read(descriptor.asset));assets.set(descriptor.asset,asset);
      const meshes=buildMeshLib((await load(asset.library)).scene);
      for(const part of asset.parts) if(!meshes.has(sani(part.comp))) throw new Error(`scene asset ${asset.id} has no mesh for ${part.comp}`);
      for(const [key,value] of meshes){if(library.has(key)) throw new Error(`scene asset mesh collides: ${key}`);library.set(key,value);}
    }
    rows.push({id,descriptor,asset});
  }
  if(doc&&typeof doc==='object') loaded.set(doc,rows);
  return rows.flatMap(({id,descriptor,asset})=>sceneOccurrences(id,descriptor,asset,scenePlacementMatrix(descriptor.placement)).map(part=>({...part,narrationOnly:true as const,sceneAsset:{descriptor:id,...(descriptor.buildCells?{cells:descriptor.buildCells}:{})}})));
}
export function sceneAssetExclusions(config:Record<string,unknown>):string[]{
  return [...MODEL_STATE.registry].filter(([,entry])=>entry.sceneAsset?.cells&&!cellsSelected(entry.sceneAsset.cells,config)).map(([key])=>key);
}
export function sceneAssetCredits():SceneAsset['credit'][] {
  const rows=MODEL_STATE.smartObjectDescriptors;
  return rows&&typeof rows==='object'?[...new Map((loaded.get(rows)||[]).map(row=>[row.asset.credit.id,row.asset.credit])).values()]:[];
}
export function syncSceneAssetSeats(config:Record<string,unknown>):void{
  const doc=MODEL_STATE.smartObjectDescriptors;
  if(!doc||typeof doc!=='object') return;
  let changed=false;
  for(const {id,descriptor,asset} of loaded.get(doc)||[]){
    const corner=scenePlacementMatrix(descriptor.placement,Number(config['build_x']??250),Number(config['build_y']??250));
    for(const part of sceneOccurrences(id,descriptor,asset,corner)){
      const entry=MODEL_STATE.registry.get('occ|'+part.occId);if(!entry) continue;
      const seat=new THREE.Vector3(must(part.m[3],'required scene asset value')*10,must(part.m[7],'required scene asset value')*10,must(part.m[11],'required scene asset value')*10);
      for(const mesh of entry.meshes){const previous=mesh.userData.seat as THREE.Vector3;if(!previous.equals(seat)){changed=true;mesh.position.add(seat.clone().sub(previous));previous.copy(seat);}}
    }
  }
  if(changed){invalidate();markSceneForeign();}
}
