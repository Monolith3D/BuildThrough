import { present } from '../server/checked.ts';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { importStep } from './step_obj_import.ts';
import { buildGeometry, loadComponent } from './build_studio_assets.ts';
import { readSceneAsset, sceneAssetDescriptors } from '../core/scene-assets.ts';
import type { SceneAsset, SceneAssetDescriptor } from '../core/scene-assets.ts';
import { applyFiles, fingerprint } from '../server/studio_file_transaction.ts';
import { fastenerFact, libraryFasteners } from '../server/part_facts.ts';
import { projectSceneAssets } from '../server/scene_assets.ts';
import { projectFolder, requireDatasetRow } from '../server/dataset_documents.ts';
import { BUILDER_FILES, folderName } from '../server/project_files.ts';

interface SceneIntake {id:string;label:string;step:string;fasteners?:string[];credit:NonNullable<SceneAsset['credit']>;root:string;scratch:string}
const hash=(data:string|Buffer)=>crypto.createHash('sha256').update(data).digest('hex');
async function produceSceneAsset(input:SceneIntake):Promise<SceneAsset>{
  if(!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(input.id)) throw new Error('asset id must be a slug');
  const before=hash(fs.readFileSync(input.step));
  const work=path.join(input.scratch,input.id);
  fs.mkdirSync(work,{recursive:true});
  await importStep(input.step,work);
  const map=JSON.parse(fs.readFileSync(path.join(work,'comp_obj_map.json'),'utf8')) as Record<string,string>;
  const occurrences=JSON.parse(fs.readFileSync(path.join(work,'occurrences.json'),'utf8')) as {comp:string;path:string;m:number[]}[];
  const names=new Map(Object.keys(map).map(comp=>[comp,input.id+'__'+comp]));
  const bounds=new Map<string,SceneAsset['parts'][number]['bounds']>();
  const fasteners=new Map<string,NonNullable<SceneAsset['parts'][number]['fastener']>>(),said=new Set([...libraryFasteners(path.join(work,'export_meta.json')),...input.fasteners??[]]);
  for(const [comp,obj] of Object.entries(map)){
    const meshes=loadComponent(comp,obj,{root:work});
    const lo:[number,number,number]=[Infinity,Infinity,Infinity],hi:[number,number,number]=[-Infinity,-Infinity,-Infinity];
    for(const [,mesh] of meshes) for(let i=0;i<mesh.vertices.length;i++){
      const axis=i%3,value=present(mesh.vertices[i],'required scene asset value')*10;lo[axis]=Math.min(present(lo[axis],'required scene asset value'),value);hi[axis]=Math.max(present(hi[axis],'required scene asset value'),value);
    }
    bounds.set(comp,[lo,hi]);
    if(said.has(comp)){
      const vertices=Float64Array.from(meshes.flatMap(([,mesh])=>Array.from(mesh.vertices,value=>value*10)));
      let offset=0;
      const faces=meshes.flatMap(([,mesh])=>{const base=offset;offset+=mesh.vertices.length/3;return Array.from(mesh.faces,i=>i+base);});
      const fact=fastenerFact(vertices,Int32Array.from(faces));
      if(fact) fasteners.set(comp,fact);
    }
  }
  buildGeometry(Object.fromEntries(Object.entries(map).map(([comp,obj])=>[present(names.get(comp),'required scene asset value'),obj])),null,{root:work,log:()=>{}});
  if(hash(fs.readFileSync(input.step))!==before) throw new Error('STEP changed during library intake');
  const folder=`${BUILDER_FILES.library}${input.id}`;
  const geometry=fs.readFileSync(path.join(work,'shared.glb'));
  const asset:SceneAsset={format:'monolith-scene-asset-v1',id:input.id,label:input.label,credit:input.credit,source:{file:path.basename(input.step),sha256:before},library:folder+'/shared.'+hash(geometry)+'.glb',parts:occurrences.map(p=>({id:'occ_'+hash(input.id+'|'+p.path).slice(0,20),geomId:'geo_'+hash(fs.readFileSync(path.join(work,'components',present(map[p.comp],'required scene asset value')))).slice(0,16),comp:present(names.get(p.comp),'required scene asset value'),name:p.comp.replace(/(?::\d+|#\d+)+$/,''),path:p.path,m:p.m,bounds:present(bounds.get(p.comp),'required scene asset value'),...(fasteners.has(p.comp)?{fastener:present(fasteners.get(p.comp),'required scene asset value')}:{})}))};
  readSceneAsset(asset);
  const destination=path.join(input.root,folder);
  fs.mkdirSync(destination,{recursive:true});
  fs.writeFileSync(path.join(input.root,asset.library),geometry);
  fs.writeFileSync(path.join(destination,'asset.json'),JSON.stringify(asset,null,2)+'\n');
  return asset;
}
export function installSceneAssetReferences(root:string,dataset:string,references:Record<string,SceneAssetDescriptor>,expectedHash:string|null,scratch:string){
  if(!/^[a-z0-9-]+$/.test(dataset)) throw new Error('invalid dataset');
  requireDatasetRow(dataset);
  const target=path.join(projectFolder(root,dataset),folderName('smartObjects'));
  if(fingerprint(target)!==expectedHash) throw new Error('descriptor source changed; reload before importing');
  const prior=fs.existsSync(target)?JSON.parse(fs.readFileSync(target,'utf8')) as {descriptors:Record<string,unknown>}:{format:'monolith-smart-objects-v1',descriptors:{}};
  const next={...prior,descriptors:{...prior.descriptors,...references}};
  sceneAssetDescriptors(next);
  for(const d of Object.values(references)) readSceneAsset(JSON.parse(fs.readFileSync(path.join(root,d.asset),'utf8')));
  fs.mkdirSync(scratch,{recursive:true});
  const prepared=fs.mkdtempSync(path.join(scratch,'reference-'));
  const staged=path.join(prepared,'smart_objects.json');fs.writeFileSync(staged,JSON.stringify(next,null,2)+'\n');
  return applyFiles([[staged,target]],path.join(prepared,'transaction'),{expectedTargets:new Map([[target,expectedHash]]),verify:()=>{projectSceneAssets(root,path.dirname(target));}});
}
if(import.meta.main){
  const command=process.argv[2];if(!command) throw new Error('usage: scene_asset_intake.ts <intake.json> | reference <reference.json>');
  if(command==='reference'){
    const file=process.argv[3];if(!file) throw new Error('reference needs an input file');
    const input=JSON.parse(fs.readFileSync(file,'utf8')) as {root:string;dataset:string;references:Record<string,SceneAssetDescriptor>;expectedHash:string|null;scratch:string};
    installSceneAssetReferences(input.root,input.dataset,input.references,input.expectedHash,input.scratch);
  }else await produceSceneAsset(JSON.parse(fs.readFileSync(command,'utf8')) as SceneIntake);
}
