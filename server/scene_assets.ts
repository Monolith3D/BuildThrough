import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { readSceneAsset, sceneAssetDescriptors, sceneOccurrences } from '../core/scene-assets.ts';
import type { SceneAsset, SceneAssetDescriptor } from '../core/scene-assets.ts';
import { scenePlacementMatrix } from '../core/z-corner.ts';
import { sourceFile } from './project_files.ts';

export interface SceneAssetReference { id:string; descriptor:SceneAssetDescriptor; asset:SceneAsset }
export function projectSceneAssets(root:string,base:string,selected?:ReadonlySet<string>):{files:string[];references:SceneAssetReference[]}{
  const file=path.join(base,'smart_objects.json');
  if(!fs.existsSync(file)) return {files:[],references:[]};
  const descriptors=sceneAssetDescriptors(JSON.parse(fs.readFileSync(file,'utf8')));
  const entries=Object.entries(descriptors).filter(([id])=>!selected||selected.has(id));
  if(!entries.length) return {files:[],references:[]};
  const matrix=JSON.parse(fs.readFileSync(path.join(base,'decision_matrix.json'),'utf8')) as {axes:{id:string;values:{code:string}[]}[]};
  const axes=new Map(matrix.axes.map(axis=>[axis.id,new Set(axis.values.map(value=>value.code))]));
  const files=new Set([file]), references:SceneAssetReference[]=[];
  for(const [id,descriptor] of entries){
    for(const [axis,marks] of Object.entries(descriptor.buildCells||{})){
      const codes=axes.get(axis);if(!codes) throw new Error(`${id}: unknown matrix axis ${axis}`);
      for(const code of Object.keys(marks)) if(!codes.has(code)) throw new Error(`${id}: unknown code ${axis}.${code}`);
    }
    const assetFile=sourceFile(root,descriptor.asset);
    const asset=readSceneAsset(JSON.parse(fs.readFileSync(assetFile,'utf8')));
    const library=sourceFile(root,asset.library);
    if(!files.has(library)&&crypto.createHash('sha256').update(fs.readFileSync(library)).digest('hex')!==path.basename(library).split('.')[1]) throw new Error(`scene asset library bytes changed: ${asset.id}`);
    files.add(assetFile);files.add(library);
    references.push({id,descriptor,asset});
  }
  return {files:[...files],references};
}
export function placedSceneAssets(references:SceneAssetReference[],params:Record<string,unknown>={}){
  return references.flatMap(({id,descriptor,asset})=>sceneOccurrences(id,descriptor,asset,scenePlacementMatrix(descriptor.placement,Number(params['build_x']??250),Number(params['build_y']??250))));
}
