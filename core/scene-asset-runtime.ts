import { must } from './checked.js';
import * as THREE from 'three';
import { MODEL_STATE } from './state-model.js';
import { scenePlacementMatrix } from './project-plugins.js';
import { openSceneAsset, partnerAsset, sceneAssetDescriptors, sceneOccurrenceId, sceneOccurrences } from './scene-assets.js';
import type { SceneAsset, SceneAssetDescriptor, SceneOccurrence, SceneCells } from './scene-assets.js';
import type { MeshLibrary } from './meshlib.js';
import { buildMeshLib } from './meshlib.js';
import { cellsSelected } from './matrix-selection-domain.js';
import { markSceneForeign } from './scene-epoch.js';
import { invalidate } from './instance.js';
import { occurrenceRegistryKey, sani } from './util.js';
interface LoadedSceneAsset {id:string;descriptor:SceneAssetDescriptor;asset:SceneAsset}
type PartnerLoad=(project:string)=>Promise<{manifest:unknown;scene:THREE.Object3D}>;
const noPartner:PartnerLoad=project=>Promise.reject(new Error(`this page cannot load parts of ${project}`));
const loaded=new WeakMap<object,LoadedSceneAsset[]>();
export async function loadSceneAssetLibrary(doc:unknown,read:(url:string)=>Promise<unknown>,load:(url:string)=>Promise<{scene:THREE.Object3D}>,library:MeshLibrary,partner:PartnerLoad=noPartner):Promise<Array<SceneOccurrence&{narrationOnly:true;sceneAsset:{descriptor:string;cells?:SceneCells}}>>{
  const descriptors=sceneAssetDescriptors(doc),assets=new Map<string,SceneAsset>(),partners=new Map<string,ReturnType<PartnerLoad>>(),rows:LoadedSceneAsset[]=[];
  for(const [id,descriptor] of Object.entries(descriptors)){
    let asset=assets.get(descriptor.asset);
    if(!asset){
      const doc=await read(descriptor.asset),shared=partnerAsset(doc),from=shared&&await(partners.get(shared.project)??partners.set(shared.project,partner(shared.project)).get(shared.project));
      asset=openSceneAsset(doc,()=>({library:'',manifest:from?.manifest}));assets.set(descriptor.asset,asset);
      const scene=(from??await load(asset.library)).scene,used=new Set(asset.parts.map(part=>sani(part.comp))),nameOf=(name:string)=>sani(`${String(shared?.project)}__${name}`);
      const meshes=shared?new Map([...buildMeshLib(scene,name=>used.has(nameOf(name))&&!library.has(nameOf(name)))].map(([name,value])=>[nameOf(name),value] as const)):buildMeshLib(scene);
      for(const part of asset.parts) if(!meshes.has(sani(part.comp))&&!(shared&&library.has(sani(part.comp)))) throw new Error(`scene asset ${asset.id} has no mesh for ${part.comp}`);
      for(const [key,value] of meshes){if(library.has(key)) throw new Error(`scene asset mesh collides: ${key}`);library.set(key,value);}
    }
    rows.push({id,descriptor,asset});
  }
  if(doc&&typeof doc==='object') loaded.set(doc,rows);
  return rows.flatMap(({id,descriptor,asset})=>sceneOccurrences(id,descriptor,asset,scenePlacementMatrix(descriptor.placement)).map(part=>({...part,narrationOnly:true as const,sceneAsset:{descriptor:id,...(descriptor.buildCells?{cells:descriptor.buildCells}:{})}})));
}
const sceneRows=()=>loaded.get(MODEL_STATE.smartObjectDescriptors as object)??[];
export const borrowedParts=(project:string)=>new Set(sceneRows().flatMap(({asset})=>asset.project===project?asset.parts.map(part=>part.id):[]));
export function sceneAssetExclusions(config:Record<string,unknown>,absent:(project:string)=>ReadonlySet<string>):string[]{
  const rows=sceneRows(),out=new Map([...new Set(rows.flatMap(({asset})=>asset.project??[]))].map(project=>[project,absent(project)]));
  return [...[...MODEL_STATE.registry].filter(([,entry])=>entry.sceneAsset?.cells&&!cellsSelected(entry.sceneAsset.cells,config)).map(([key])=>key),
    ...rows.flatMap(({id,asset})=>asset.parts.filter(part=>out.get(asset.project??'')?.has(part.id)).map(part=>occurrenceRegistryKey(sceneOccurrenceId(id,part.id))))];
}
export function sceneAssetCredits():NonNullable<SceneAsset['credit']>[] {
  return [...new Map(sceneRows().flatMap(({asset:{credit}})=>credit?[[credit.id,credit] as const]:[])).values()];
}
export function syncSceneAssetSeats(config:Record<string,unknown>):void{
  let changed=false;
  for(const {id,descriptor,asset} of sceneRows()){
    const placed=scenePlacementMatrix(descriptor.placement,config);
    for(const part of sceneOccurrences(id,descriptor,asset,placed)){
      const entry=MODEL_STATE.registry.get('occ|'+part.occId);if(!entry) continue;
      const seat=new THREE.Vector3(must(part.m[3],'required scene asset value')*10,must(part.m[7],'required scene asset value')*10,must(part.m[11],'required scene asset value')*10);
      for(const mesh of entry.meshes){const previous=mesh.userData.seat as THREE.Vector3;if(!previous.equals(seat)){changed=true;mesh.position.add(seat.clone().sub(previous));previous.copy(seat);}}
    }
  }
  if(changed){invalidate();markSceneForeign();}
}
