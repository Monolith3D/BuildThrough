import * as THREE from 'three';
import { SURFACES_STATE } from './state-surfaces.js';
import { SEQUENCE_STATE } from './state-sequence.js';
import { MODEL_STATE } from './state-model.js';
import { at } from './checked.js';
import { resolvedOperationFaceHighlights } from './scoped-operations.js';
import type { BuilderRegistryEntry } from './state.js';
import type { BuildConfig } from './build-lanes.js';
import type { ScopedOperation } from './scoped-operations.js';

export interface FaceGroup { geometry:string;mesh:number;faces?:number[];ranges?:Array<number|[number,number]>;appearance?:string }
export interface FaceGroupCatalog { format:string;groups:Record<string,FaceGroup> }
interface FaceGroupSequence { faceGroups?:unknown }
interface RawFaceHighlight { target?:unknown;geometry?:unknown;group?:unknown;mesh?:unknown;color?:unknown;faces?:unknown;through?:unknown }
interface FaceHighlightRecord { target:string;geometry:string;mesh:number;color:string;group?:string;faces?:number[];through?:true }
interface FaceHighlightStep { faceHighlights?:unknown[];scopedOperations?:ScopedOperation[] }
interface SyncFaceHighlightOptions { build?:BuildConfig|{config?:BuildConfig}|null;operationId?:string }
interface AppliedFaceHighlight { target:string;mesh:THREE.Mesh;group:string;faces:number }

const DEFAULT_FACE_HIGHLIGHT_COLOR='#ff2d20';
const FACE_GROUP_FORMAT='monolith-face-groups-v1';

function faceCount(geometry:THREE.BufferGeometry|null|undefined){
  if(!geometry||!geometry.attributes||!geometry.attributes.position) return 0;
  return geometry.index ? Math.floor(geometry.index.count/3) : Math.floor(geometry.attributes.position.count/3);
}

function vertexIndex(geometry:THREE.BufferGeometry, face:number, corner:number){
  const offset=face*3+corner;
  return geometry.index ? geometry.index.getX(offset) : offset;
}

function normalizedFaces(value:unknown):number[]{
  return [...new Set((Array.isArray(value)?value:[])
    .map(Number).filter((face):face is number=>Number.isInteger(face)&&face>=0))].sort((a,b)=>a-b);
}

function expandedFaceRanges(value:unknown){
  const faces:number[]=[];
  (Array.isArray(value)?value:[]).forEach(range=>{
    if(!Array.isArray(range)||range.length!==2) return;
    const start=Number(range[0]), count=Number(range[1]);
    if(!Number.isInteger(start)||start<0||!Number.isInteger(count)||count<1) return;
    for(let face=start;face<start+count;face++) faces.push(face);
  });
  return normalizedFaces(faces);
}

function faceGroupMeshKey(mesh:THREE.Mesh|null|undefined){
  const value=mesh&&mesh.userData&&mesh.userData.geometryMeshIndex;
  return Number.isInteger(value)&&(value as number)>=0?(value as number):0;
}

function faceGroupCatalog(sequence:FaceGroupSequence|null=SEQUENCE_STATE.SEQ):FaceGroupCatalog|null{
  if(!sequence||typeof sequence!=='object') return null;
  const catalog=sequence.faceGroups as {format?:unknown;groups?:unknown}|undefined;
  if(!catalog||typeof catalog!=='object'||Array.isArray(catalog)||catalog.format!==FACE_GROUP_FORMAT) return null;
  if(!catalog.groups||typeof catalog.groups!=='object'||Array.isArray(catalog.groups)) return null;
  return catalog as FaceGroupCatalog;
}

function importedFaceGroup(id:string):FaceGroup|undefined{
  const catalog=MODEL_STATE.FACE_GROUPS;
  if(!catalog||catalog.format!==FACE_GROUP_FORMAT||!catalog.groups) return undefined;
  return catalog.groups[id];
}

type ResolvedFaceGroup={id:string;geometry:string;mesh:number;faces:number[];ranges:Array<number|[number,number]>;appearance?:string};
export function resolveFaceGroup(record:unknown,sequence:FaceGroupSequence|null=SEQUENCE_STATE.SEQ):ResolvedFaceGroup|null{
  if(!record||typeof record!=='object') return null;
  const candidate=record as RawFaceHighlight;
  if(Array.isArray(candidate.faces)&&candidate.faces.length){
    return {
      id:'',
      geometry:String(candidate.geometry||''),
      mesh:Number.isInteger(Number(candidate.mesh))&&Number(candidate.mesh)>=0?Number(candidate.mesh):0,
      faces:normalizedFaces(candidate.faces),
      ranges:[]
    };
  }
  const id=String(candidate.group||'').trim();
  const catalog=faceGroupCatalog(sequence);
  const group=id&&((catalog&&catalog.groups&&catalog.groups[id])||importedFaceGroup(id));
  if(!group||typeof group!=='object') return null;
  const geometry=String(group.geometry||'').trim();
  const mesh=Number.isInteger(+group.mesh)&&+group.mesh>=0?+group.mesh:0;
  const faces=Array.isArray(group.faces)?normalizedFaces(group.faces):expandedFaceRanges(group.ranges);
  if(!geometry||!faces.length) return null;
  const resolved:ResolvedFaceGroup={id,geometry,mesh,faces,ranges:[]};
  if(typeof group.appearance==='string'&&group.appearance.trim()) resolved.appearance=group.appearance.trim();
  return resolved;
}

export function normalizeFaceHighlight(record:unknown):FaceHighlightRecord|null{
  if(!record||typeof record!=='object') return null;
  const candidate=record as RawFaceHighlight;
  const target=String(candidate.target||'').trim();
  const geometry=String(candidate.geometry||'').trim();
  const group=String(candidate.group||'').trim();
  const mesh=Number.isInteger(Number(candidate.mesh))&&Number(candidate.mesh)>=0?Number(candidate.mesh):0;
  const color=/^#[0-9a-f]{6}$/i.test(String(candidate.color||''))?String(candidate.color).toLowerCase():DEFAULT_FACE_HIGHLIGHT_COLOR;
  const faces=normalizedFaces(candidate.faces);
  if(!target||!geometry||(!group&&!faces.length)) return null;
  const through=candidate.through===true?{through:true as const}:{};
  return group?{target,geometry,mesh,group,color,...through}:{target,geometry,mesh,faces,color,...through};
}

function normalizedFaceHighlights(step:FaceHighlightStep|null|undefined,build:BuildConfig|{config?:BuildConfig}|null=MODEL_STATE.BUILD,operationId=''):FaceHighlightRecord[]{
  return resolvedOperationFaceHighlights(step,build,operationId)
    .map(normalizeFaceHighlight).filter((record):record is FaceHighlightRecord=>record!==null);
}

export function faceHighlightTargetKeys(step:FaceHighlightStep|null|undefined,vi:number|null=null,registry:Map<string,BuilderRegistryEntry>=MODEL_STATE.registry,build:BuildConfig|{config?:BuildConfig}|null=MODEL_STATE.BUILD,operationId=''){
  const keys:string[]=[];
  normalizedFaceHighlights(step,build,operationId).forEach(record=>{
    const entry=registry&&registry.get(record.target);
    if(!entry||String(entry.geomId||'')!==record.geometry) return;
    if(vi!=null && entry.members && !entry.members.has(vi)) return;
    if(!keys.includes(record.target)) keys.push(record.target);
  });
  return keys;
}

function overlayGeometry(source:THREE.BufferGeometry|null|undefined, faces:number[]):THREE.BufferGeometry|null{
  const position=source&&source.attributes&&source.attributes.position;
  if(!position) return null;
  const count=faceCount(source);
  const values:number[]=[];
  faces.forEach(face=>{
    if(face<0||face>=count) return;
    for(let corner=0;corner<3;corner++){
      const index=vertexIndex(source,face,corner);
      values.push(position.getX(index),position.getY(index),position.getZ(index));
    }
  });
  if(!values.length) return null;
  const geometry=new THREE.BufferGeometry();
  geometry.setAttribute('position',new THREE.Float32BufferAttribute(values,3));
  geometry.computeVertexNormals();
  geometry.computeBoundingBox();
  geometry.computeBoundingSphere();
  return geometry;
}

export const THROUGH_RENDER_ORDER=1_000_000;
type HighlightOverlay=THREE.Mesh<THREE.BufferGeometry,THREE.MeshBasicMaterial>;
const activeOverlayMeshes=new Set<THREE.Mesh>();

function clearMeshOverlays(mesh:THREE.Mesh){
  const overlays=Array.isArray(mesh&&mesh.userData&&mesh.userData.faceHighlightOverlays)
    ? mesh.userData.faceHighlightOverlays as HighlightOverlay[] : [];
  overlays.forEach(overlay=>{
    mesh.remove(overlay);
    overlay.geometry&&overlay.geometry.dispose&&overlay.geometry.dispose();
    overlay.material&&overlay.material.dispose&&overlay.material.dispose();
  });
  if(mesh&&mesh.userData) mesh.userData.faceHighlightOverlays=[];
  activeOverlayMeshes.delete(mesh);
}

export function clearFaceHighlights(_registry?:Map<string,BuilderRegistryEntry>){
  if(!activeOverlayMeshes.size) return;
  [...activeOverlayMeshes].forEach(clearMeshOverlays);
}

function highlightMeshes(target:string,entry:BuilderRegistryEntry,registry:Map<string,BuilderRegistryEntry>){
  const meshes=[...(entry.meshes||[])];
  registry.forEach(copy=>{
    if(!copy||!copy.narrationPatternId||!copy.narrationSourceKeys?.includes(target)) return;
    (copy.meshes||[]).forEach(mesh=>{ if(mesh.userData?.narrationSourceKey===target&&!mesh.userData.narrationOwnedGeometry) meshes.push(mesh); });
  });
  return meshes;
}

export function syncFaceHighlights(step:FaceHighlightStep|null|undefined,vi:number|null=null,registry:Map<string,BuilderRegistryEntry>=MODEL_STATE.registry,options:SyncFaceHighlightOptions={}):AppliedFaceHighlight[]{
  clearFaceHighlights(registry);
  if(SURFACES_STATE.configOn) return [];
  const applied:AppliedFaceHighlight[]=[];
  const build=Object.prototype.hasOwnProperty.call(options,'build')?options.build:MODEL_STATE.BUILD;
  normalizedFaceHighlights(step,build,options.operationId||'').forEach(record=>{
    const entry=registry&&registry.get(record.target);
    if(!entry||String(entry.geomId||'')!==record.geometry) return;
    const group=resolveFaceGroup(record,SEQUENCE_STATE.SEQ);
    if(!group||group.geometry!==record.geometry) return;
    highlightMeshes(record.target,entry,registry).forEach(mesh=>{
      if(vi!=null&&mesh.userData&&mesh.userData.cellVi!=null&&mesh.userData.cellVi!==vi) return;
      if(faceGroupMeshKey(mesh)!==group.mesh) return;
      const geometry=overlayGeometry(mesh.geometry,group.faces);
      if(!geometry) return;
      const material=new THREE.MeshBasicMaterial({
        color:record.color,
        side:THREE.DoubleSide,
        ...(record.through?{transparent:true,opacity:1}:{}),
        depthTest:!record.through,
        depthWrite:false,
        toneMapped:false,
        polygonOffset:true,
        polygonOffsetFactor:-2,
        polygonOffsetUnits:-2
      });
      const overlay=new THREE.Mesh(geometry,material);
      overlay.name='Step face highlight';
      overlay.renderOrder=record.through?THROUGH_RENDER_ORDER:20;
      overlay.userData.faceHighlightOverlay=true;
      mesh.add(overlay);
      if(!Array.isArray(mesh.userData.faceHighlightOverlays)) mesh.userData.faceHighlightOverlays=[];
      mesh.userData.faceHighlightOverlays.push(overlay);
      activeOverlayMeshes.add(mesh);
      applied.push({target:record.target,mesh,group:group.id,faces:group.faces.length});
    });
  });
  return applied;
}

const APPEARANCE_SIG_RE=/^n:[a-z0-9]+(?:-[a-z0-9]+)*$/;
interface AppliedFaceAppearance { geometry:string;group:string;appearance:string;meshes:number }

export function faceAppearanceGroups(sequence:FaceGroupSequence|null=SEQUENCE_STATE.SEQ):Array<ResolvedFaceGroup&{appearance:string}>{
  const out:Array<ResolvedFaceGroup&{appearance:string}>=[];
  const seen=new Set<string>();
  const visit=(catalog:FaceGroupCatalog|null|undefined)=>{
    if(!catalog||catalog.format!==FACE_GROUP_FORMAT||!catalog.groups||typeof catalog.groups!=='object') return;
    Object.entries(catalog.groups).forEach(([id,group])=>{
      if(!group||typeof group!=='object'||seen.has(id)) return;
      const appearance=String(group.appearance||'').trim();
      if(!APPEARANCE_SIG_RE.test(appearance)) return;
      const resolved=resolveFaceGroup({group:id},{faceGroups:catalog});
      if(!resolved) return;
      seen.add(id);
      out.push({...resolved,appearance});
    });
  };
  visit(MODEL_STATE.FACE_GROUPS);
  visit(faceGroupCatalog(sequence));
  return out;
}

function clearMeshAppearanceOverlays(mesh:THREE.Mesh){
  const overlays=Array.isArray(mesh&&mesh.userData&&mesh.userData.faceAppearanceOverlays)
    ? mesh.userData.faceAppearanceOverlays as THREE.Mesh[] : [];
  overlays.forEach(overlay=>{
    mesh.remove(overlay);
    overlay.geometry&&overlay.geometry.dispose&&overlay.geometry.dispose();
    const material=overlay.material;
    (Array.isArray(material)?material:[material]).forEach(item=>item&&item.dispose&&item.dispose());
  });
  if(mesh&&mesh.userData) mesh.userData.faceAppearanceOverlays=[];
}

function appearanceMaterial(appearance:string){
  const name=appearance.slice(2).split('-').map(word=>word?at(word,0).toUpperCase()+word.slice(1):word).join(' ');
  return new THREE.MeshStandardMaterial({
    name,
    color:new THREE.Color(0.92,0.92,0.93),
    metalness:1,
    roughness:0.05,
    polygonOffset:true,
    polygonOffsetFactor:-1,
    polygonOffsetUnits:-1
  });
}

export function syncFaceAppearances(registry:Map<string,BuilderRegistryEntry>=MODEL_STATE.registry,sequence:FaceGroupSequence|null=SEQUENCE_STATE.SEQ):AppliedFaceAppearance[]{
  const groups=faceAppearanceGroups(sequence);
  const applied:AppliedFaceAppearance[]=[];
  if(!registry||typeof registry.forEach!=='function') return applied;
  const byGeometry=new Map<string,typeof groups>();
  groups.forEach(group=>{ const list=byGeometry.get(group.geometry)||[]; list.push(group); byGeometry.set(group.geometry,list); });
  registry.forEach(entry=>{
    (entry&&entry.meshes||[]).forEach(mesh=>{
      clearMeshAppearanceOverlays(mesh);
      const list=byGeometry.get(String(entry.geomId||''));
      if(!list) return;
      list.forEach(group=>{
        if(faceGroupMeshKey(mesh)!==group.mesh) return;
        const geometry=overlayGeometry(mesh.geometry,group.faces);
        if(!geometry) return;
        const overlay=new THREE.Mesh(geometry,appearanceMaterial(group.appearance));
        overlay.name='Face appearance '+group.appearance;
        overlay.renderOrder=5;
        overlay.userData.faceAppearanceOverlay=true;
        overlay.userData.faceGroup=group.id;
        mesh.add(overlay);
        if(!Array.isArray(mesh.userData.faceAppearanceOverlays)) mesh.userData.faceAppearanceOverlays=[];
        mesh.userData.faceAppearanceOverlays.push(overlay);
        const row=applied.find(item=>item.group===group.id);
        if(row) row.meshes+=1; else applied.push({geometry:group.geometry,group:group.id,appearance:group.appearance,meshes:1});
      });
    });
  });
  return applied;
}
