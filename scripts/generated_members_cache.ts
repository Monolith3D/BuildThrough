import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { BufferAttribute, InterleavedBufferAttribute, Material } from 'three';
import type { SectionProfile } from '../core/frame-geometry.js';
import { parseMemberSpecs } from '../core/generated-member-specs.ts';
import { f32At, numAt } from '../server/checked.ts';
import { datasetRow } from '../server/dataset_documents.ts';
import { folderName, projectFile, sourceFile, takeProjectsOption } from '../server/project_files.ts';

interface RegistryRow { lib?: string; derivedDir?: string }
interface CacheMesh { name: string; positions: Float32Array; normals: Float32Array | null; indices: Uint32Array; material: string }

const BUILDER_ROOT=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
export const MEMBER_CACHE_NAME=folderName('generatedMembers');

export function stubBuilderLocation(): void {
  if(!('location' in globalThis)) Object.assign(globalThis,{location:{search:'',pathname:'/builder.html'}});
}

function registryRow(project: string): Required<RegistryRow> {
  const row=datasetRow(BUILDER_ROOT,project) as RegistryRow | null;
  if(!row||!row.lib||!row.derivedDir) throw new Error('generated_members_cache: '+project+' is not a registered project with a library');
  return row as Required<RegistryRow>;
}

export function memberCachePath(project: string): string {
  return projectFile(BUILDER_ROOT,project,registryRow(project),'generatedMembers');
}

export function encodeGlb(meshes: CacheMesh[], extras: Record<string, unknown>): Uint8Array {
  const chunks: Uint8Array[] = [], views: {buffer: number; byteOffset: number; byteLength: number; target: number}[] = [];
  const accessors: Record<string, unknown>[] = [], materials: {name: string}[] = [], materialIndex = new Map<string, number>();
  let offset=0;
  const push=(bytes: Uint8Array, target: number): number=>{
    const view={buffer:0,byteOffset:offset,byteLength:bytes.byteLength,target};
    chunks.push(bytes);
    offset+=bytes.byteLength;
    const pad=(4-offset%4)%4;
    if(pad){ chunks.push(new Uint8Array(pad)); offset+=pad; }
    views.push(view);
    return views.length-1;
  };
  const bytesOf=(array: Float32Array | Uint32Array)=>new Uint8Array(array.buffer,array.byteOffset,array.byteLength);
  const gltfMeshes: Record<string, unknown>[] = [], nodes: {name: string; mesh: number}[] = [];
  meshes.forEach(mesh=>{
    const min=[Infinity,Infinity,Infinity], max=[-Infinity,-Infinity,-Infinity];
    for(let i=0;i<mesh.positions.length;i+=3) for(let axis=0;axis<3;axis++){
      const value=f32At(mesh.positions,i+axis);
      if(value<numAt(min,axis)) min[axis]=value;
      if(value>numAt(max,axis)) max[axis]=value;
    }
    const count=mesh.positions.length/3;
    accessors.push({bufferView:push(bytesOf(mesh.positions),34962),componentType:5126,count,type:'VEC3',min,max});
    const attributes: {POSITION: number; NORMAL?: number} = {POSITION:accessors.length-1};
    if(mesh.normals){
      accessors.push({bufferView:push(bytesOf(mesh.normals),34962),componentType:5126,count,type:'VEC3'});
      attributes.NORMAL=accessors.length-1;
    }
    accessors.push({bufferView:push(bytesOf(mesh.indices),34963),componentType:5125,count:mesh.indices.length,type:'SCALAR'});
    const indices=accessors.length-1;
    if(!materialIndex.has(mesh.material)){ materialIndex.set(mesh.material,materials.length); materials.push({name:mesh.material}); }
    gltfMeshes.push({name:mesh.name,primitives:[{attributes,indices,material:materialIndex.get(mesh.material)}]});
    nodes.push({name:mesh.name,mesh:gltfMeshes.length-1});
  });
  const json={asset:{version:'2.0',generator:'Monolith Studio scripts/generated_members_cache.mjs',extras},
    scene:0,scenes:[{nodes:nodes.map((_node,index)=>index)}],nodes,meshes:gltfMeshes,materials,accessors,bufferViews:views,
    buffers:[{byteLength:offset}]};
  let text=JSON.stringify(json);
  while(text.length%4) text+=' ';
  const jsonBytes=new TextEncoder().encode(text);
  const total=12+8+jsonBytes.byteLength+8+offset;
  const out=new Uint8Array(total), view=new DataView(out.buffer);
  view.setUint32(0,0x46546C67,true); view.setUint32(4,2,true); view.setUint32(8,total,true);
  view.setUint32(12,jsonBytes.byteLength,true); view.setUint32(16,0x4E4F534A,true); out.set(jsonBytes,20);
  let at=20+jsonBytes.byteLength;
  view.setUint32(at,offset,true); view.setUint32(at+4,0x004E4942,true); at+=8;
  chunks.forEach(chunk=>{ out.set(chunk,at); at+=chunk.byteLength; });
  return out;
}

export async function memberCacheBytes(project: string): Promise<{bytes: Uint8Array; members: string[]; meshes: number}> {
  stubBuilderLocation();
  const row=registryRow(project);
  const {GLTFLoader}=await import('three/addons/loaders/GLTFLoader.js');
  const {buildMeshLib}=await import('../core/meshlib.js');
  const {memberProfileIds,memberLibraryKey,overlayGeneratedMembers}=await import('../core/generated-members.js');
  const {profileFilePath}=await import('../core/frame-geometry.js');
  const specsFile=projectFile(BUILDER_ROOT,project,row,'members');
  const specs=fs.existsSync(specsFile)?parseMemberSpecs(JSON.parse(fs.readFileSync(specsFile,'utf8'))):[];
  if(!specs.length) throw new Error('generated_members_cache: '+project+' has no generated members');
  const raw=fs.readFileSync(sourceFile(BUILDER_ROOT,row.lib));
  const asset=await new GLTFLoader().parseAsync(raw.buffer.slice(raw.byteOffset,raw.byteOffset+raw.byteLength),'');
  const library=buildMeshLib(asset.scene);
  const sections: Record<string, SectionProfile> = {};
  memberProfileIds(specs).forEach(id=>{
    sections[id]=JSON.parse(fs.readFileSync(sourceFile(BUILDER_ROOT,profileFilePath(id)),'utf8')) as SectionProfile;
  });
  const report=overlayGeneratedMembers(library,specs,sections);
  if(report.missing.length||report.fastenersMissing.length)
    throw new Error('generated_members_cache: not every member draws whole: '+[...report.missing,...report.fastenersMissing].join(', '));
  const meshes: CacheMesh[] = [];
  specs.forEach(spec=>{
    const key=memberLibraryKey(spec);
    (library.get(key)||[]).forEach((entry,index)=>{
      const geometry=entry.geom;
      const position=geometry.getAttribute('position');
      const normal=geometry.getAttribute('normal') as BufferAttribute | InterleavedBufferAttribute | undefined, order=geometry.getIndex();
      const count=position.count;
      const positions=new Float32Array(count*3), normals=normal?new Float32Array(count*3):null;
      for(let i=0;i<count;i++){
        positions[i*3]=position.getX(i); positions[i*3+1]=position.getY(i); positions[i*3+2]=position.getZ(i);
        if(normal&&normals){ normals[i*3]=normal.getX(i); normals[i*3+1]=normal.getY(i); normals[i*3+2]=normal.getZ(i); }
      }
      const indices=order?Uint32Array.from({length:order.count},(_v,i)=>order.getX(i)):Uint32Array.from({length:count},(_v,i)=>i);
      const material=entry.mat as Material | null | undefined;
      meshes.push({name:key+'--'+index,positions,normals,indices,material:String(material&&material.name||'')});
    });
  });
  const extras={format:'monolith-generated-members-v1',project,members:specs.map(spec=>spec.comp),
    note:'Derived: node scripts/generated_members_cache.mjs. Component-local millimetres, one node per library entry.'};
  return {bytes:encodeGlb(meshes,extras),members:specs.map(spec=>spec.comp),meshes:meshes.length};
}

async function main(argv: string[]): Promise<number> {
  const args=takeProjectsOption(argv);
  const at=args.indexOf('--project'), project=at>=0?args[at+1]:undefined;
  if(!project) throw new Error('generated_members_cache: pass --project <dataset>');
  const check=args.includes('--check');
  const target=memberCachePath(project);
  const {bytes,members,meshes}=await memberCacheBytes(project);
  const current=fs.existsSync(target)?fs.readFileSync(target):null;
  const same=!!current&&Buffer.compare(current,Buffer.from(bytes))===0;
  const where=path.relative(BUILDER_ROOT,target).replace(/\\/g,'/');
  if(check){
    console.log(same?'generated member cache current: '+where:'generated member cache STALE: '+where+' (run node scripts/generated_members_cache.ts)');
    return same?0:1;
  }
  if(!same){ fs.mkdirSync(path.dirname(target),{recursive:true}); fs.writeFileSync(target,bytes); }
  console.log((same?'unchanged ':'wrote ')+where+': '+members.length+' members, '+meshes+' meshes, '+bytes.byteLength+' bytes');
  return 0;
}

if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  process.exitCode=await main(process.argv.slice(2));
}
