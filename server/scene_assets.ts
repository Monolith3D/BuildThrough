import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { openSceneAsset, sceneAssetDescriptors } from '../core/scene-assets.ts';
import type { PartnerModel, SceneAsset, SceneAssetDescriptor } from '../core/scene-assets.ts';
import { datasetRows } from './dataset_documents.ts';
import { sourceFile } from './project_files.ts';

export interface SceneAssetReference { id:string; descriptor:SceneAssetDescriptor; asset:SceneAsset }
export interface PartnerSource extends PartnerModel { dataset:string; files:string[] }
export function partnerModel(root:string,project:string):PartnerSource{
  const [dataset,row]=Object.entries(datasetRows(root,{includeLocal:true})).find(([,item])=>item.project===project)??[];
  if(!dataset||!row) throw new Error(`a scene asset uses parts of ${project}, which is not among these projects`);
  const library=String(row.lib||''),manifest=sourceFile(root,String(row.manifest)),bbox=path.join(path.dirname(manifest),'derived','bbox_index.json');
  if(!library) throw new Error(`a scene asset uses parts of ${project}, which has no shared model`);
  const bounds=fs.existsSync(bbox)?(JSON.parse(fs.readFileSync(bbox,'utf8')) as {geometries?:Record<string,{bounds?:SceneAsset['parts'][number]['bounds']}>}).geometries??{}:{};
  return {dataset,library,manifest:JSON.parse(fs.readFileSync(manifest,'utf8')),boundsOf:geomId=>bounds[geomId]?.bounds??null,files:[manifest,sourceFile(root,library),bbox].filter(file=>fs.existsSync(file))};
}
export function projectSceneAssets(root:string,base:string,selected?:ReadonlySet<string>):{files:string[];partnerFiles:string[];references:SceneAssetReference[]}{
  const file=path.join(base,'smart_objects.json');
  if(!fs.existsSync(file)) return {files:[],partnerFiles:[],references:[]};
  const descriptors=sceneAssetDescriptors(JSON.parse(fs.readFileSync(file,'utf8')));
  const entries=Object.entries(descriptors).filter(([id])=>!selected||selected.has(id));
  if(!entries.length) return {files:[],partnerFiles:[],references:[]};
  const partners=new Map<string,PartnerSource>(),partner=(project:string)=>{const known=partners.get(project)??partnerModel(root,project);partners.set(project,known);return known;};
  const matrix=JSON.parse(fs.readFileSync(path.join(base,'decision_matrix.json'),'utf8')) as {axes:{id:string;values:{code:string}[]}[]};
  const axes=new Map(matrix.axes.map(axis=>[axis.id,new Set(axis.values.map(value=>value.code))]));
  const files=new Set([file]), references:SceneAssetReference[]=[];
  for(const [id,descriptor] of entries){
    for(const [axis,marks] of Object.entries(descriptor.buildCells||{})){
      const codes=axes.get(axis);if(!codes) throw new Error(`${id}: unknown matrix axis ${axis}`);
      for(const code of Object.keys(marks)) if(!codes.has(code)) throw new Error(`${id}: unknown code ${axis}.${code}`);
    }
    const assetFile=sourceFile(root,descriptor.asset);
    const asset=openSceneAsset(JSON.parse(fs.readFileSync(assetFile,'utf8')),partner);
    files.add(assetFile);references.push({id,descriptor,asset});
    if(asset.project) continue;
    const library=sourceFile(root,asset.library);
    if(!files.has(library)&&crypto.createHash('sha256').update(fs.readFileSync(library)).digest('hex')!==path.basename(library).split('.')[1]) throw new Error(`scene asset library bytes changed: ${asset.id}`);
    files.add(library);
  }
  return {files:[...files],partnerFiles:[...partners.values()].flatMap(item=>item.files),references};
}
