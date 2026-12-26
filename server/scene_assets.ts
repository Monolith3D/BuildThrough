import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { openSceneAsset, sceneAssetDescriptors } from '../core/scene-assets.ts';
import type { PartnerModel, SceneAsset, SceneAssetDescriptor } from '../core/scene-assets.ts';
import { projectFile, projectFileRel, projectFolders, sourceFile } from './project_files.ts';

export interface SceneAssetReference { id:string; descriptor:SceneAssetDescriptor; asset:SceneAsset }
export interface PartnerSource extends PartnerModel { files:string[] }
export function partnerModel(root:string,project:string):PartnerSource{
  if(!projectFolders().some(({id})=>id===project)) throw new Error(`a scene asset uses parts of ${project}, which is not among these projects`);
  const library=projectFileRel(project,'meshLibrary'),manifest=projectFile(root,project,'manifest'),bbox=projectFile(root,project,'boundingBoxes');
  const bounds=fs.existsSync(bbox)?(JSON.parse(fs.readFileSync(bbox,'utf8')) as {geometries?:Record<string,{bounds?:SceneAsset['parts'][number]['bounds']}>}).geometries??{}:{};
  return {library,manifest:JSON.parse(fs.readFileSync(manifest,'utf8')),boundsOf:geomId=>bounds[geomId]?.bounds??null,files:[manifest,projectFile(root,project,'meshLibrary'),bbox].filter(file=>fs.existsSync(file))};
}
export function projectSceneAssets(root:string,base:string,selected?:ReadonlySet<string>):{files:string[];partnerFiles:string[];references:SceneAssetReference[]}{
  const file=path.join(base,'smart_objects.json');
  if(!fs.existsSync(file)) return {files:[],partnerFiles:[],references:[]};
  const descriptors=sceneAssetDescriptors(JSON.parse(fs.readFileSync(file,'utf8')));
  const entries=Object.entries(descriptors).filter(([id])=>!selected||selected.has(id));
  if(!entries.length) return {files:[],partnerFiles:[],references:[]};
  const partners=new Map<string,PartnerSource>(),partner=(project:string)=>{const known=partners.get(project)??partnerModel(root,project);partners.set(project,known);return known;};
  const files=new Set([file]), references:SceneAssetReference[]=[];
  for(const [id,descriptor] of entries){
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
