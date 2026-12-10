import { bundleLacksData, fetchData, runtimeResourceURL } from './data-transport.js';
import * as THREE from 'three';
import { CONFIGURATION_STATE } from './state-configuration.js';
import { MATRIX_STATE } from './state-matrix.js';
import { SEQUENCE_STATE, setSequence } from './state-sequence.js';
import { currentAssemblySource } from './assembly-source.js';
import { SURFACES_STATE } from './state-surfaces.js';
import { EXTRUSION_BODY_FINISH } from './generated-members.js';
import { MODEL_STATE } from './state-model.js';
import { PROJECT_STATE } from './state-project.js';
import { at } from './checked.js';
import { reapplyLookMaterials } from './appearance.js';
import { FRAME_FINISH_GANTRY_ROLES, frameInputFromConfig, gantryIncludeField } from './frame-config.js';
import { sizingDocument } from './configure-sizing.js';
import { extrusionMesh, frameProfileFiles, frameRailProfileFiles, gasketMesh, gasketStripMesh, isSectionProfile, panelMesh, profileFilePath, railMesh, type MeshData, type SectionProfile } from './frame-geometry.js';
import { HARDWARE_APPEARANCE, HARDWARE_PARTS, type HardwareInstance, type HardwarePart } from './frame-hardware.js';
import { printerGantrySelection, printerRearShiftMm } from './printer-config.js';
import { placementsBox, type FramePlacement, type PlacementBox } from './frame-placement.js';
import { FRAME_GROUP_INCLUDE, FRAME_KEY_PREFIX, carriesOwnGantry, frameBuild, frameGenerated, hardwareGroup, instanceName, placementGroup } from './frame-build.js';
import { invalidate } from './instance.js';
import { collectMaterials } from './materials.js';
import { refreshTransparentEdges } from './transparent-material.js';
import { registerFrameScene } from './boot.js';
import { DEFAULT_EXTRUSION_FINISH, FRAME_CATALOG_FILE, hardwareLabel, isFrameCatalog, resolveHardwarePart, setFrameCatalog, type ExtrusionFinish, type ExtrusionProfile } from './frame-model.js';
import type { BuilderRegistryEntry } from './state.js';

const FRAME_HARDWARE_KEY_PREFIX=FRAME_KEY_PREFIX+'hardware|';
const FRAME_HARDWARE_FILE='hardware.glb';

export { frameProfileDir, frameProfileFiles, frameRailProfileFiles, profileFilePath } from './frame-geometry.js';

export {
  FRAME_BRACKETS_BY_CODE, FRAME_COVERAGE_BY_CODE, FRAME_DOOR_BY_CODE, FRAME_FAMILY_BY_CODE, FRAME_GASKET_BY_CODE,
  FRAME_PANEL_BY_CODE, FRAME_SPACING_BY_CODE, FRAME_TIER_BY_PROFILE, frameDoorFromCodes, frameInputFromConfig, frameTierFromProfiles
} from './frame-config.js';

export function frameInstanceKey(item:Pick<FramePlacement,'kind'|'role'|'pos'>){
  return FRAME_KEY_PREFIX+item.kind+'|'+item.role+'|'+item.pos;
}

export function frameGeometryKey(item:Pick<FramePlacement,'profile'|'panel'|'rail'|'lengthMm'>){
  if(item.profile) return 'section|'+item.profile+'|'+item.lengthMm;
  if(item.panel) return 'plate|'+item.panel.key;
  if(item.rail) return item.rail.key;
  throw new RangeError('frame-scene: a placement is neither an extrusion, a plate nor a rail');
}

export function frameCellMatrix(matrix:readonly number[]):number[]{
  if(!Array.isArray(matrix)||matrix.length!==16) throw new RangeError('frame-scene: a placement matrix is 16 numbers');
  return (matrix as readonly number[]).slice();
}

const sections=new Map<string,SectionProfile>();

export function setFrameSections(loaded:Partial<Record<string,SectionProfile>>){
  Object.keys(loaded).forEach(id=>{ const section=loaded[id]; if(section) sections.set(id,section); });
}

export function frameSection(id:string):SectionProfile|undefined{ return sections.get(id); }

let catalogBase:string|null=null;
export async function loadFrameCatalog():Promise<void>{
  const base=String(PROJECT_STATE.DS?.base||'').replace(/\/?$/,'/');
  if(!base||base==='/'){ setFrameCatalog(null); catalogBase=null; return; }
  if(catalogBase===base) return;
  const path=base+FRAME_CATALOG_FILE;
  if(bundleLacksData(path)){ setFrameCatalog(null); catalogBase=base; return; }
  try{
    const response=await fetchData(path);
    if(response.ok){
      const doc=await response.json();
      setFrameCatalog(isFrameCatalog(doc)?doc:null);
    }else setFrameCatalog(null);
  }catch{ setFrameCatalog(null); }
  catalogBase=base;
}

export function loadFrameSections(forContext=false):Promise<void>{
  if(!forContext&&!frameGenerated()) return Promise.resolve();
  sectionsLoading??=readFrameSections().finally(()=>{ sectionsLoading=null; });
  return sectionsLoading;
}
let sectionsLoading:Promise<void>|null=null;
async function readFrameSections():Promise<void>{
  await loadFrameCatalog();
  const extFiles=frameProfileFiles(), railFiles=frameRailProfileFiles();
  const files:[string,string][]=[
    ...(Object.keys(extFiles) as ExtrusionProfile[]).map(id=>[id,extFiles[id]] as [string,string]),
    ...Object.keys(railFiles).map(id=>[id,railFiles[id]??id] as [string,string])
  ];
  await Promise.all(files.filter(([id])=>!sections.has(id)).map(async ([id,file])=>{
    const path=profileFilePath(file);
    const response=await fetchData(path);
    if(!response.ok) throw new Error('Frame section '+path+' HTTP '+response.status);
    const profile=await response.json();
    if(!isSectionProfile(profile)) throw new Error('Frame section '+path+' is not a section profile');
    sections.set(id,profile);
  }));
}

interface FrameHardwareGroup { geometry:THREE.BufferGeometry;appearance:string }
const hardwareParts=new Map<HardwarePart,FrameHardwareGroup[]>();

export function setFrameHardwareParts(loaded:Partial<Record<HardwarePart,FrameHardwareGroup[]>>){
  (Object.keys(loaded) as HardwarePart[]).forEach(part=>{ const groups=loaded[part]; if(groups&&groups.length) hardwareParts.set(part,groups); });
}

interface HardwareLoader { loadAsync:(path:string)=>Promise<{scene:THREE.Object3D}> }

export async function loadFrameHardware(loader:HardwareLoader):Promise<void>{
  if(!frameGenerated()||hardwareParts.size) return;
  await loadFrameCatalog();
  const path=String(PROJECT_STATE.DS.lib||'').replace(/[^/]*$/,'')+FRAME_HARDWARE_FILE;
  try{
    const asset=await loader.loadAsync(runtimeResourceURL(path));
    const found=new Map<HardwarePart,FrameHardwareGroup[]>();
    asset.scene.traverse(node=>{
      if(!('isMesh' in node)||node.isMesh!==true) return;
      const mesh=node as THREE.Mesh;
      let owner:THREE.Object3D|null=mesh, rawPart='';
      while(owner&&!rawPart){ rawPart=String(owner.userData&&owner.userData.part||''); owner=owner.parent; }
      const part=resolveHardwarePart(rawPart);
      if(!(HARDWARE_PARTS as readonly string[]).includes(part)) return;
      const material=Array.isArray(mesh.material)?mesh.material[0]:mesh.material;
      const geometry=mesh.geometry;
      geometry.computeBoundingBox(); geometry.computeBoundingSphere();
      const groups=found.get(part as HardwarePart)||[];
      groups.push({geometry,appearance:String(material&&material.name||HARDWARE_APPEARANCE[part as HardwarePart])});
      found.set(part as HardwarePart,groups);
    });
    found.forEach((groups,part)=>hardwareParts.set(part,groups));
    const missing=HARDWARE_PARTS.filter(part=>!hardwareParts.has(part)).map(part=>hardwareLabel(part));
    if(missing.length) console.warn('[frame] '+path+' carries no mesh for: '+missing.join(', '));
  }catch(error){
    console.warn('[frame] the fixed hardware could not be loaded, so the frame is drawn without it',error);
  }
}

export const FRAME_CLEAR_ANODIZED_APPEARANCE='Aluminum - Clear Anodized';
type FrameFinish='body'|'cutEnd'|'sheet'|'clear'|'gasket'|'steel';
export const FRAME_GASKET_APPEARANCE='Gasket (2mm)';
const FRAME_RAIL_APPEARANCE='Steel - Satin';
export function frameFinish(kind:FrameFinish,extrusion:ExtrusionFinish=DEFAULT_EXTRUSION_FINISH):THREE.MeshStandardMaterial{
  const material=new THREE.MeshStandardMaterial();
  if(kind==='body'&&extrusion==='natural'){ material.name=FRAME_CLEAR_ANODIZED_APPEARANCE; material.color.setRGB(0.5652,0.5652,0.5652); material.metalness=1; material.roughness=0.7; return material; }
  if(kind==='body'){ material.name=carriesOwnGantry()?EXTRUSION_BODY_FINISH:'Aluminum - Bead Blasted'; material.color.setRGB(0.0127,0.0127,0.0127); material.metalness=1; material.roughness=0.6; }
  else if(kind==='steel'){ material.name=FRAME_RAIL_APPEARANCE; material.color.setRGB(0.3529,0.3529,0.3529); material.metalness=1; material.roughness=0.1; }
  else if(kind==='gasket'){ material.name=FRAME_GASKET_APPEARANCE; material.color.setRGB(0.4621,0.2542,0.1022); material.metalness=0; material.roughness=0.9; }
  else if(kind==='clear'){
    material.name='Acrylic (Clear)'; material.color.setRGB(1,1,1); material.metalness=0; material.roughness=0;
    material.transparent=true; material.opacity=0.05; material.depthWrite=false; material.side=THREE.DoubleSide;
    material.userData.baseOpacity=0.05;
  }
  else { material.name='Aluminum - Satin'; material.color.setRGB(0.5776,0.5776,0.5776); material.metalness=0.8; material.roughness=0.25; }
  return material;
}
function hardwareFinish(appearance:string):THREE.MeshStandardMaterial{
  if(appearance==='Aluminum - Bead Blasted') return frameFinish('body');
  const material=new THREE.MeshStandardMaterial();
  material.name=appearance; material.metalness=1;
  if(appearance==='Steel - Satin'){ material.color.setRGB(0.3529,0.3529,0.3529); material.roughness=0.1; }
  else { material.color.setRGB(0.62,0.62,0.64); material.roughness=0.3; }
  return material;
}
const SECTION_GROUPS:Readonly<Record<string,number>>=Object.freeze({body:0,cutEnd:1});
function materialsFor(item:FramePlacement,extrusion:ExtrusionFinish):THREE.MeshStandardMaterial[]{
  if(item.rail) return [frameFinish('steel'),frameFinish('steel')];
  if(item.profile) return [frameFinish('body',extrusion),frameFinish('cutEnd')];
  if(item.kind==='gasket'||item.kind==='gasket-strip') return [frameFinish('gasket')];
  return [frameFinish(item.kind==='door-panel'?'clear':'sheet')];
}

function joinLook(){
  try{ collectMaterials(); reapplyLookMaterials(); }
  catch(error){ console.warn('[frame] generated materials could not join the look',error); }
}

interface CachedGeometry { geometry:THREE.BufferGeometry;seen:boolean }
const geometries=new Map<string,CachedGeometry>();

function toBufferGeometry(data:MeshData,groups:Readonly<Record<string,number>>|null):THREE.BufferGeometry{
  const geometry=new THREE.BufferGeometry();
  geometry.setAttribute('position',new THREE.BufferAttribute(data.positions,3));
  geometry.setAttribute('normal',new THREE.BufferAttribute(data.normals,3));
  geometry.setIndex(new THREE.BufferAttribute(data.indices,1));
  data.groups.forEach(group=>geometry.addGroup(group.start,group.count,groups?(groups[group.material]||0):0));
  geometry.computeBoundingBox();
  geometry.computeBoundingSphere();
  return geometry;
}

function geometryFor(item:FramePlacement):THREE.BufferGeometry{
  const key=frameGeometryKey(item);
  let cached=geometries.get(key);
  if(!cached){
    let data:MeshData;
    if(item.profile){
      const section=sections.get(item.profile);
      if(!section) throw new Error('frame-scene: the '+item.profile+' section is not loaded');
      data=extrusionMesh(section,item.lengthMm);
    }else if(item.rail){
      const section=sections.get(item.rail.profile);
      if(!section) throw new Error('frame-scene: the '+item.rail.profile+' section is not loaded');
      data=railMesh({section,lengthMm:item.lengthMm,holes:{
        zMm:item.rail.holes,throughDiaMm:item.rail.throughDiaMm,counterboreDiaMm:item.rail.counterboreDiaMm,
        counterboreDepthMm:item.rail.counterboreDepthMm,leadInChamferMm:item.rail.leadInChamferMm
      }});
    }
    else if(item.kind==='gasket'&&item.panel&&item.panel.ringWidthMm) data=gasketMesh({...item.panel,ringWidthMm:item.panel.ringWidthMm});
    else if(item.kind==='gasket-strip'&&item.panel) data=gasketStripMesh(item.panel);
    else if(item.panel) data=panelMesh(item.panel);
    else throw new RangeError('frame-scene: a placement is neither an extrusion, a plate nor a rail');
    cached={geometry:toBufferGeometry(data,item.profile||item.rail?SECTION_GROUPS:null),seen:true};
    geometries.set(key,cached);
  }
  cached.seen=true;
  return cached.geometry;
}

function sweepGeometries(){
  geometries.forEach((cached,key)=>{
    if(cached.seen){ cached.seen=false; return; }
    cached.geometry.dispose();
    geometries.delete(key);
  });
}

interface LiveInstance { mesh:THREE.Mesh;materials:THREE.MeshStandardMaterial[];geometryKey:string }
const live=new Map<string,LiveInstance>();
let liveBox:PlacementBox|null=null;
let liveInputKey='';
let liveFinish:ExtrusionFinish=DEFAULT_EXTRUSION_FINISH;
let liveHardwareCount=0;

const _matrix=new THREE.Matrix4(), _position=new THREE.Vector3(), _quaternion=new THREE.Quaternion(), _scale=new THREE.Vector3();

function seatMesh(mesh:THREE.Mesh,item:FramePlacement){
  _matrix.fromArray(frameCellMatrix(item.matrix));
  _matrix.decompose(_position,_quaternion,_scale);
  mesh.position.copy(_position);
  mesh.quaternion.copy(_quaternion);
  mesh.userData.seat=_position.clone();
  mesh.userData.baseQuat=_quaternion.clone();
}

function removeInstance(key:string,instance:LiveInstance){
  if(instance.mesh.parent) instance.mesh.parent.remove(instance.mesh);
  instance.materials.forEach(material=>material.dispose());
  const entry=MODEL_STATE.registry.get(key);
  if(entry&&entry.meshes.includes(instance.mesh)) MODEL_STATE.registry.delete(key);
  live.delete(key);
}

interface LiveHardware { meshes:THREE.InstancedMesh[];materials:THREE.MeshStandardMaterial[];capacity:number }
const liveHardware=new Map<string,LiveHardware>();
const hardwareKey=(part:HardwarePart,group='')=>FRAME_HARDWARE_KEY_PREFIX+part+(group?'|'+group:'');
function includedParts(){
  const cfg=CONFIGURATION_STATE.treeCfg||{};
  return Object.values(FRAME_GROUP_INCLUDE).map(field=>cfg[field]!=='N');
}
function sceneHardwareGroup(owner:string){
  const group=hardwareGroup(owner);
  return (currentAssemblySource()?.groups||[]).some(item=>item.id===group)?group:'';
}
const hardwareCapacity=(count:number)=>{ let capacity=16; while(capacity<count) capacity*=2; return capacity; };

function instancedMeshes(part:HardwarePart,materials:THREE.MeshStandardMaterial[],capacity:number,cell:THREE.Object3D,vi:number,key:string){
  return (hardwareParts.get(part)||[]).map((group,index)=>{
    const mesh=new THREE.InstancedMesh(group.geometry,materials[index],capacity);
    mesh.castShadow=true; mesh.receiveShadow=true;
    mesh.userData.partKey=key; mesh.userData.cellVi=vi;
    mesh.userData.seat=new THREE.Vector3(); mesh.userData.baseQuat=new THREE.Quaternion();
    mesh.userData.noFrame=true;
    cell.add(mesh);
    return mesh;
  });
}

function releaseHardwareMeshes(meshes:THREE.InstancedMesh[]){
  meshes.forEach(mesh=>{ if(mesh.parent) mesh.parent.remove(mesh); mesh.dispose(); });
}

function removeHardware(key:string,item:LiveHardware){
  releaseHardwareMeshes(item.meshes);
  item.materials.forEach(material=>material.dispose());
  const entry=MODEL_STATE.registry.get(key);
  if(entry&&item.meshes.some(mesh=>entry.meshes.includes(mesh))) MODEL_STATE.registry.delete(key);
  liveHardware.delete(key);
}

function syncHardware(instances:readonly HardwareInstance[],cell:THREE.Object3D,vi:number){
  const byPart=new Map<string,{part:HardwarePart;group:string;list:HardwareInstance[]}>();
  instances.forEach(item=>{
    const group=sceneHardwareGroup(item.owner), key=hardwareKey(item.part,group);
    const batch=byPart.get(key);
    if(batch) batch.list.push(item); else byPart.set(key,{part:item.part,group,list:[item]});
  });
  let drawn=0, minted=false, added=0, dropped=0;
  [...liveHardware].forEach(([key,item])=>{ if(!byPart.has(key)){ removeHardware(key,item); dropped++; } });
  byPart.forEach(({part,group,list},key)=>{
    const groups=hardwareParts.get(part);
    let item=liveHardware.get(key);
    if(!groups){ if(item){ removeHardware(key,item); dropped++; } return; }
    if(!item){
      if(MODEL_STATE.registry.has(key)) throw new Error('frame-scene: '+key+' collides with an existing registry key');
      const materials=groups.map(group=>hardwareFinish(group.appearance));
      const capacity=hardwareCapacity(list.length);
      item={meshes:instancedMeshes(part,materials,capacity,cell,vi,key),materials,capacity};
      liveHardware.set(key,item);
      const label=hardwareLabel(part);
      const entry:BuilderRegistryEntry={meshes:item.meshes,members:new Set([vi]),vi,name:label,comp:label,generatedGroup:group};
      MODEL_STATE.registry.set(key,entry);
      minted=true; added++;
    }else if(list.length>item.capacity){
      const visible=item.meshes.length?at(item.meshes,0).visible:true;
      releaseHardwareMeshes(item.meshes);
      item.capacity=hardwareCapacity(list.length);
      item.meshes=instancedMeshes(part,item.materials,item.capacity,cell,vi,key);
      item.meshes.forEach(mesh=>{ mesh.visible=visible; });
      const entry=MODEL_STATE.registry.get(key);
      if(entry) entry.meshes=item.meshes;
    }
    item.meshes.forEach(mesh=>{
      list.forEach((instance,index)=>{ _matrix.fromArray(frameCellMatrix(instance.matrix)); mesh.setMatrixAt(index,_matrix); });
      mesh.count=list.length;
      mesh.instanceMatrix.needsUpdate=true;
      mesh.boundingBox=null; mesh.boundingSphere=null;
    });
    drawn+=list.length;
  });
  return {drawn,minted,added,dropped};
}

export function disposeFrameScene(){
  [...live.entries()].forEach(([key,instance])=>removeInstance(key,instance));
  [...liveHardware.entries()].forEach(([part,item])=>removeHardware(part,item));
  sweepGeometries();
  liveBox=null; liveInputKey=''; liveHardwareCount=0;
}

interface FrameSceneSync {
  instances:number;created:number;removed:number;
  regenerated:number;
  hardware:number;
  hardwareAdded:number;hardwareRemoved:number;
  boxChanged:boolean;
  box:PlacementBox|null;
}

export function frameSceneBox():PlacementBox|null{ return liveBox; }
export function frameSceneBoxKey(){ return liveBox?liveBox.min.join(',')+'|'+liveBox.max.join(','):''; }

const boxKey=(box:PlacementBox|null)=>box?box.min.join(',')+'|'+box.max.join(','):'';

export const FRAME_LAYER=1;
function layerFrameMeshes(){
  if(!carriesOwnGantry()) return;
  const put=(mesh:THREE.Object3D)=>mesh.traverse(node=>node.layers.set(FRAME_LAYER));
  live.forEach(instance=>put(instance.mesh));
  liveHardware.forEach(item=>item.meshes.forEach(put));
}
export function syncFrameLayer(camera:THREE.Camera|null|undefined){
  if(!camera||!carriesOwnGantry()) return;
  if(SURFACES_STATE.configOn) camera.layers.enable(FRAME_LAYER);
  else camera.layers.disable(FRAME_LAYER);
}

export function showFrameLayer(camera:THREE.Camera):()=>void{
  const mask=camera.layers.mask;
  if(carriesOwnGantry()) camera.layers.enable(FRAME_LAYER);
  return ()=>{ camera.layers.mask=mask; };
}

const blackBodies=new WeakMap<THREE.Mesh,THREE.Material>();
function finishGantryMembers(finish:ExtrusionFinish):boolean{
  const doc=sizingDocument();
  let changed=false;
  if(doc&&carriesOwnGantry()) MODEL_STATE.registry.forEach(entry=>{ if(FRAME_FINISH_GANTRY_ROLES.includes(String(doc.parts[String(entry.occId||'')]?.member?.role))) entry.meshes.forEach(mesh=>{
    const black=blackBodies.get(mesh);
    if(finish==='natural'&&!black&&!Array.isArray(mesh.material)&&mesh.material.name===EXTRUSION_BODY_FINISH){ blackBodies.set(mesh,mesh.material); mesh.material=frameFinish('body','natural'); changed=true; }
    else if(finish!=='natural'&&black){ (mesh.material as THREE.Material).dispose(); mesh.material=black; blackBodies.delete(mesh); changed=true; }
  }); });
  return changed;
}

export function syncFrameScene():FrameSceneSync|null{
  if(!frameGenerated()){
    if(live.size) disposeFrameScene();
    return null;
  }
  const vi=0, cell=MODEL_STATE.cells&&MODEL_STATE.cells[vi]&&MODEL_STATE.cells[vi].group;
  if(!cell||!MODEL_STATE.registry) return null;
  const input=frameInputFromConfig(MATRIX_STATE.MAT,CONFIGURATION_STATE.treeCfg,CONFIGURATION_STATE.cfgSize);
  if(finishGantryMembers(input.finish??DEFAULT_EXTRUSION_FINISH)) joinLook();
  const printer=!!MATRIX_STATE.MAT?.axes?.some(axis=>axis.id==='protrusion');
  const rearShift=printer?printerRearShiftMm(printerGantrySelection(CONFIGURATION_STATE.treeCfg||{},MATRIX_STATE.MAT)):0;
  const groupKey=(currentAssemblySource()?.groups||[]).map(group=>group.id).sort().join(',');
  const inputKey=[input.family,input.tier,input.door,input.brackets,input.panelThickness,input.gasket,input.spacing,input.coverage,input.finish,input.build_x,input.build_y,input.build_z,input.top_hat_extra,hardwareParts.size,printer,rearShift,groupKey,CONFIGURATION_STATE.treeCfg?.[gantryIncludeField(MATRIX_STATE.MAT)],JSON.stringify(includedParts())].join('|');
  const intact=live.size>0&&[...live.entries()].every(([key,instance])=>instance.mesh.parent===cell&&MODEL_STATE.registry.get(key)?.meshes[0]===instance.mesh)
    &&[...liveHardware.entries()].every(([key,item])=>item.meshes.every(mesh=>mesh.parent===cell)&&MODEL_STATE.registry.get(key)?.meshes===item.meshes);
  if(inputKey===liveInputKey&&intact) return {instances:live.size,created:0,removed:0,regenerated:0,hardware:liveHardwareCount,hardwareAdded:0,hardwareRemoved:0,boxChanged:false,box:liveBox};
  if((live.size||liveHardware.size)&&!intact) disposeFrameScene();
  else if(input.finish!==liveFinish) [...live.entries()].forEach(([key,instance])=>removeInstance(key,instance));
  liveFinish=input.finish??DEFAULT_EXTRUSION_FINISH;

  let placements:FramePlacement[], partNames:Map<string,string>, hardware:HardwareInstance[];
  try{
    ({placements,hardware,partNames}=frameBuild(MATRIX_STATE.MAT,CONFIGURATION_STATE.treeCfg||{},CONFIGURATION_STATE.cfgSize,{ownGantry:carriesOwnGantry(),hardware:hardwareParts.size>0}));
  }catch(error){
    console.warn('[frame] configuration could not be generated',error);
    return null;
  }
  const missingSections=[...new Set(placements.flatMap(item=>item.profile?[item.profile]:item.rail?[item.rail.profile]:[]))].filter(id=>!sections.has(id));
  if(missingSections.length){
    console.warn('[frame] no section profile loaded for: '+missingSections.join(', '));
    return null;
  }

  const result:FrameSceneSync={instances:0,created:0,removed:0,regenerated:0,hardware:0,hardwareAdded:0,hardwareRemoved:0,boxChanged:false,box:null};
  const wanted=new Set<string>();
  let minted=false;
  placements.forEach(item=>{
    const key=frameInstanceKey(item), geometryKey=frameGeometryKey(item);
    wanted.add(key);
    const geometry=geometryFor(item);
    let instance=live.get(key);
    if(!instance){
      if(MODEL_STATE.registry.has(key)) throw new Error('frame-scene: '+key+' collides with an existing registry key');
      const materials=materialsFor(item,liveFinish);
      const mesh=new THREE.Mesh(geometry,materials.length===1?materials[0]:materials);
      mesh.castShadow=true; mesh.receiveShadow=true;
      mesh.userData.partKey=key; mesh.userData.cellVi=vi;
      cell.add(mesh);
      instance={mesh,materials,geometryKey};
      live.set(key,instance);
      const entry:BuilderRegistryEntry={meshes:[mesh],members:new Set([vi]),vi,name:instanceName(item,partNames),comp:instanceName(item,partNames),generatedGroup:placementGroup(item)};
      MODEL_STATE.registry.set(key,entry);
      minted=true; result.created++;
    }else{
      if(instance.geometryKey!==geometryKey){ instance.mesh.geometry=geometry; refreshTransparentEdges(instance.mesh); instance.geometryKey=geometryKey; result.regenerated++; }
      const entry=MODEL_STATE.registry.get(key);
      if(entry){ const name=instanceName(item,partNames); entry.name=name; entry.comp=name; }
    }
    seatMesh(instance.mesh,item);
  });
  [...live.entries()].forEach(([key,instance])=>{ if(!wanted.has(key)){ removeInstance(key,instance); result.removed++; } });
  sweepGeometries();
  const fixed=syncHardware(hardware,cell,vi);
  result.hardware=liveHardwareCount=fixed.drawn;
  result.hardwareAdded=fixed.added; result.hardwareRemoved=fixed.dropped;
  if(minted||fixed.minted) joinLook();

  const box=placementsBox(placements);
  result.boxChanged=boxKey(box)!==boxKey(liveBox);
  liveBox=box; liveInputKey=inputKey;
  result.instances=live.size; result.box=box;
  if(result.created||result.removed||fixed.added||fixed.dropped) setSequence('seqRev', (SEQUENCE_STATE.seqRev||0)+1);
  invalidate();
  layerFrameMeshes();
  return result;
}
registerFrameScene({syncFrameScene,syncFrameLayer,frameSceneBoxKey,disposeFrameScene});
