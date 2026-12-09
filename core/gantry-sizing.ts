import * as THREE from 'three';
import { CONFIGURATION_STATE } from './state-configuration.js';
import { MATRIX_STATE } from './state-matrix.js';
import { MODEL_STATE } from './state-model.js';
import { PROJECT_STATE } from './state-project.js';
import type { BuildMatrix } from './build-lanes.js';
import { at, must } from './checked.js';
import { buildFrameModel, type FrameFamily, type FrameTier } from './frame-model.js';
import { combinedFrameTier } from './frame-config.js';
import { framePlacements, type FramePlacement } from './frame-placement.js';
import { frameSection } from './frame-scene.js';
import { assemblySizeDeltaMm, isPlacementOnlyStation, printerGantrySelection } from './printer-config.js';
import { gantrySeat, printerBeltMesh, printerBeltPath, printerXBeam, printerXRail, printerXRailHoleSeats } from './printer-gantry.js';
import { generatedMembersFor, memberDatumMatrix, memberDrawingSources, memberLibraryEntries, type MemberSpec } from './generated-members.js';
import { beltDescriptor } from './belt-driver/index.js';
import type { BuilderRegistryEntry } from './state.js';
import { setExactBeltLength } from './bom.js';
import { gantryBeltAnswer, registerSizingEngine, sizingBaselineMm, type GantryBeltLengths, type GantrySize, type SizedScene, type SizingDocument, type SizingMember, type SizingRule } from './configure-sizing.js';
import { sourceProjectOf } from './datasets.js';

function baselineMm(){ return sizingBaselineMm(); }

function topContainer(path:string){ return at(String(path||'').split('+'),0).replace(/:\d+$/,''); }

export function sizingRuleFor(doc:SizingDocument,occId:string,path:string):SizingRule|null{
  return doc.parts[occId]||doc.containers[topContainer(path)]||null;
}

export function stationDelta(rule:SizingRule,x:number,y:number):[number,number,number]{
  const station=rule.station||'';
  if(station==='z_joint'||station==='z_idler_spacer'){
    if(!rule.corner) throw new Error('A '+station+' part needs its corner');
    return gantrySeat(rule.corner,x,y);
  }
  if(isPlacementOnlyStation(station)) return assemblySizeDeltaMm(station,x,y);
  return gantrySeat(station,x,y);
}

export function printerConfigFor(config:Record<string,unknown>|null|undefined):Record<string,string|undefined>{
  const out:Record<string,string|undefined>={};
  Object.entries(config||{}).forEach(([key,value])=>{ if(value!=null) out[key]=String(value); });
  out.family=out.family??out.type;
  return out;
}

export function rearVariantShift(variant:string,matrix:BuildMatrix|null|undefined=MATRIX_STATE.MAT):number{
  const token=String(variant||'').split(/\s+/)[0]||'', hit=matrix?.axes?.find(a=>a.id==='type'||a.id==='family')?.values?.find(v=>v.code===token||v.label===token||v.codeParts?.[0]===token)?.code;
  return 4-printerGantrySelection({family:hit==='FL'||token==='FL'?'FL':'FI',protrusion:variant==='FT'?'AL':'NO'},matrix).rearFit;
}

const frameModels=new Map<string,FramePlacement[]>();
function framePlacementsAt(family:FrameFamily,x:number,y:number,withFixedRear:boolean,tier:FrameTier):FramePlacement[]{
  const key=[family,x,y,withFixedRear,tier].join('|');
  let placements=frameModels.get(key);
  if(!placements){
    const input={build_x:x,build_y:y,build_z:baselineMm(),top_hat_extra:0,family,tier,door:'overlap' as const};
    const model=buildFrameModel(input);
    if(withFixedRear) model.members.push(must(buildFrameModel({...input,family:'FI'}).members.find(part=>part.role==='rear'),'fixed frame rear crossbar'));
    placements=framePlacements(model);
    if(frameModels.size>32) frameModels.clear();
    frameModels.set(key,placements);
  }
  return placements;
}

export function memberPlacement(member:SizingMember,x:number,y:number,configFamily:string,tier:FrameTier='2020'){
  if(member.role==='x-beam'){
    const beam=printerXBeam(x);
    return {matrix:new THREE.Matrix4().set(...beam.matrix),lengthMm:beam.lengthMm};
  }
  if(member.role==='x-rail'){
    const rail=printerXRail(x);
    return {matrix:new THREE.Matrix4().set(...rail.matrix),lengthMm:rail.lengthMm};
  }
  const rear=member.role==='rear';
  const family:FrameFamily=rear?(configFamily==='FL'?'FL':'FI'):(member.family==='FL'?'FL':'FI');
  const kind=member.role.endsWith('-rail')?'rail':'member';
  const item=framePlacementsAt(family,x,y,rear&&family==='FL',member.role==='gantry-y'?tier:'2020')
    .find(entry=>entry.kind===kind&&entry.role===member.role&&(member.pos==null||entry.pos===member.pos));
  if(!item) throw new Error('The Printer frame has no '+kind+' '+member.role+' '+(member.pos||''));
  const matrix=new THREE.Matrix4().fromArray(item.matrix);
  if(rear&&member.variant) matrix.elements[13]+=rearVariantShift(member.variant);
  return {matrix,lengthMm:item.lengthMm,profile:item.profile};
}

export function gantryBeltPathAt(doc:SizingDocument,config:Record<string,unknown>|null|undefined,x:number,y:number){
  const selection=printerGantrySelection(printerConfigFor(config));
  const path=printerBeltPath(doc.belts[selection.drive],x,y,selection.frontFit,selection.rearFit);
  return {path,selection,perBeltMm:path.totalLength};
}

export const BELT_END_ALLOWANCE_MM=70;

export function gantryBeltLengths(doc:SizingDocument,config:Record<string,unknown>|null|undefined,x:number,y:number):GantryBeltLengths{
  const {perBeltMm,selection}=gantryBeltPathAt(doc,config,x,y);
  const belts=2, totalMm=perBeltMm*belts;
  const buyMm=(perBeltMm+BELT_END_ALLOWANCE_MM)*belts;
  return {drive:selection.drive,widthMm:selection.width,perBeltMm,belts,totalMm,purchaseM:Math.ceil(buyMm/1000-1e-9)};
}

setExactBeltLength(()=>{ const belt=gantryBeltAnswer(); return belt&&!('unavailable' in belt)?belt.purchaseM:belt; });

interface PosedMesh { mesh:THREE.Mesh;restPosition:THREE.Vector3;restQuaternion:THREE.Quaternion|null;position:THREE.Vector3;quaternion:THREE.Quaternion|null;hide:boolean }
interface SwappedMesh { mesh:THREE.Mesh;geometry:THREE.BufferGeometry }
interface CopiedMesh { mesh:THREE.Mesh;template:THREE.Mesh }
interface BeltOverlay { mesh:THREE.Mesh;source:THREE.Mesh;hidden:THREE.Mesh[] }
interface SizedState {
  size:GantrySize;
  posed:PosedMesh[];swapped:SwappedMesh[];copies:CopiedMesh[];belts:BeltOverlay[];
  geometries:Set<THREE.BufferGeometry>;errors:string[];
}

function undoSizedState(state:SizedState){
  state.posed.forEach(item=>{ item.mesh.position.copy(item.restPosition); if(item.restQuaternion) item.mesh.quaternion.copy(item.restQuaternion); });
  state.swapped.forEach(item=>{ item.mesh.geometry=item.geometry; });
  state.copies.forEach(item=>{ item.mesh.removeFromParent(); });
  state.belts.forEach(item=>{
    item.mesh.removeFromParent();
    item.mesh.traverse(node=>{ if(node instanceof THREE.InstancedMesh) node.dispose(); });
  });
  state.geometries.forEach(geometry=>geometry.dispose());
}

function registryEntries():Array<[string,BuilderRegistryEntry]>{
  const out:Array<[string,BuilderRegistryEntry]>=[];
  MODEL_STATE.registry?.forEach((entry,key)=>out.push([key,entry]));
  return out;
}

const _world=new THREE.Matrix4(), _datumInverse=new THREE.Matrix4(), _scale=new THREE.Vector3();

function planSizedState(doc:SizingDocument,size:GantrySize):SizedState{
  const state:SizedState={size,posed:[],swapped:[],copies:[],belts:[],geometries:new Set(),errors:[]};
  const {x,y}=size;
  const config=printerConfigFor(CONFIGURATION_STATE.treeCfg);
  const configFamily=String(config.family||'FI');
  const specs=new Map<string,MemberSpec>(generatedMembersFor(sourceProjectOf(PROJECT_STATE.DS)).map(spec=>[spec.comp,spec]));
  const sources=memberDrawingSources();
  const drawn=new Map<string,THREE.BufferGeometry[]>();
  const holesNow=printerXRailHoleSeats(x), holesBase=printerXRailHoleSeats(baselineMm());
  const pose=(mesh:THREE.Mesh,position:THREE.Vector3,quaternion:THREE.Quaternion|null,hide=false)=>{
    state.posed.push({mesh,restPosition:mesh.position.clone(),restQuaternion:quaternion?mesh.quaternion.clone():null,position,quaternion,hide});
  };
  const screwTemplates:Array<{entry:BuilderRegistryEntry;hole:number}>=[];
  registryEntries().forEach(([key,entry])=>{
    if(entry.smartObject||!key.startsWith('occ|')||!Array.isArray(entry.meshes)||!entry.meshes.length) return;
    const rule=sizingRuleFor(doc,String(entry.occId||''),String(entry.path||''));
    if(!rule) return;
    try{
      if(rule.member){
        const spec=specs.get(String(entry.comp||''));
        if(!spec) throw new Error('no generated member spec for '+entry.comp);
        const placement=memberPlacement(rule.member,x,y,configFamily,combinedFrameTier(config));
        const sectionOverride=placement.profile&&placement.profile!=='2020'?placement.profile:null;
        _world.copy(placement.matrix).multiply(_datumInverse.copy(memberDatumMatrix(spec)).invert());
        const position=new THREE.Vector3(), quaternion=new THREE.Quaternion();
        _world.decompose(position,quaternion,_scale);
        let geometries:THREE.BufferGeometry[]|undefined;
        if(placement.lengthMm!==spec.lengthMm||sectionOverride){
          const section=sectionOverride?frameSection(sectionOverride):sources?.sections[spec.profile];
          if(!sources||!section) throw new Error('the '+(sectionOverride||spec.profile)+' section is not loaded');
          const drawKey=[spec.comp,placement.lengthMm,sectionOverride].join('|');
          geometries=drawn.get(drawKey);
          if(!geometries){
            const entries=memberLibraryEntries({...spec,lengthMm:placement.lengthMm},section,sources.library);
            geometries=entries.map(item=>item.geom);
            entries.forEach((item,index)=>{ if(index<2) item.mat.dispose(); });
            geometries.forEach(geometry=>state.geometries.add(geometry));
            drawn.set(drawKey,geometries);
          }
        }
        entry.meshes.forEach(mesh=>{
          pose(mesh,position.clone(),quaternion.clone());
          if(geometries){
            const index=Number(mesh.userData.geometryMeshIndex)||0;
            const geometry=geometries[index];
            if(!geometry) throw new Error(spec.comp+' has no drawn part '+index);
            state.swapped.push({mesh,geometry:mesh.geometry});
            mesh.geometry=geometry;
          }
        });
        return;
      }
      if(rule.station==='x_rail_hardware'){
        const hole=Number(rule.hole);
        if(!Number.isInteger(hole)||holesBase[hole]==null) throw new Error('X-rail screw with no baseline hole '+rule.hole);
        if(hole===0) screwTemplates.push({entry,hole});
        entry.meshes.forEach(mesh=>{
          const inRail=holesNow[hole]!=null;
          const position=mesh.position.clone();
          if(inRail) position.x+=at(holesNow,hole)-at(holesBase,hole);
          pose(mesh,position,null,!inRail);
        });
        return;
      }
      const [dx,dy,dz]=stationDelta(rule,x,y);
      entry.meshes.forEach(mesh=>pose(mesh,mesh.position.clone().add(new THREE.Vector3(dx,dy,dz)),null));
    }catch(error){
      state.errors.push(String(entry.occId||key)+': '+(error instanceof Error?error.message:String(error)));
    }
  });
  screwTemplates.forEach(({entry})=>{
    for(let hole=holesBase.length;hole<holesNow.length;hole++){
      entry.meshes.forEach(template=>{
        const copy=new THREE.Mesh(template.geometry,template.material);
        copy.position.copy(template.position);
        copy.position.x+=at(holesNow,hole)-at(holesBase,0);
        copy.quaternion.copy(template.quaternion);
        copy.scale.copy(template.scale);
        copy.castShadow=template.castShadow; copy.receiveShadow=template.receiveShadow;
        copy.userData={partKey:template.userData.partKey,cellVi:template.userData.cellVi,configureSizing:true};
        template.parent?.add(copy);
        state.copies.push({mesh:copy,template});
      });
    }
  });
  planBelts(doc,state,config,x,y);
  return state;
}

function planBelts(doc:SizingDocument,state:SizedState,config:Record<string,string|undefined>,x:number,y:number){
  let belt:ReturnType<typeof gantryBeltPathAt>|null=null;
  registryEntries().forEach(([key,entry])=>{
    const smart=entry.smartObject;
    if(!smart) return;
    try{
      const descriptor=beltDescriptor(smart.record.descriptor);
      if(descriptor.model==='xy-belt'){
        belt=belt||gantryBeltPathAt(doc,config,x,y);
        const sized=belt;
        const upper=/upper/i.test(smart.record.descriptor)||/upper/i.test(String(descriptor.label||''));
        smart.instances.forEach(instance=>{
          const [ribbon,...markers]=instance.meshes;
          if(!ribbon||!ribbon.parent?.parent) return;
          const cell=ribbon.parent.parent;
          const overlay=printerBeltMesh(sized.path,upper,sized.selection.width,sized.selection.drive);
          const teeth=overlay.children.find(child=>child instanceof THREE.InstancedMesh) as THREE.InstancedMesh|undefined;
          const ribbonTeeth=ribbon.children.find(child=>child instanceof THREE.InstancedMesh) as THREE.InstancedMesh|undefined;
          (overlay.material as THREE.Material).dispose();
          overlay.material=ribbon.material;
          if(teeth&&ribbonTeeth){ (teeth.material as THREE.Material).dispose(); teeth.material=ribbonTeeth.material; }
          overlay.castShadow=ribbon.castShadow; overlay.receiveShadow=ribbon.receiveShadow;
          overlay.frustumCulled=false;
          overlay.userData={partKey:key,cellVi:ribbon.userData.cellVi,configureSizing:true,noFrame:true};
          cell.add(overlay);
          state.geometries.add(overlay.geometry);
          if(teeth) state.geometries.add(teeth.geometry);
          state.belts.push({mesh:overlay,source:ribbon,hidden:[ribbon,...markers]});
        });
        return;
      }
      if(descriptor.model==='z-belt'&&descriptor.placement?.seat?.station){
        const [dx,dy,dz]=gantrySeat(descriptor.placement.seat.station,x,y);
        smart.instances.forEach(instance=>instance.meshes.forEach(mesh=>{
          const root=mesh.parent;
          const delta=new THREE.Vector3(dx,dy,dz);
          if(root) delta.applyQuaternion(root.quaternion.clone().invert());
          state.posed.push({mesh,restPosition:mesh.position.clone(),restQuaternion:null,
            position:mesh.position.clone().add(delta),quaternion:null,hide:false});
        }));
      }
    }catch(error){
      state.errors.push(key+': '+(error instanceof Error?error.message:String(error)));
    }
  });
}

function writeSizedState(state:SizedState):string{
  state.posed.forEach(item=>{
    item.mesh.position.copy(item.position);
    if(item.quaternion) item.mesh.quaternion.copy(item.quaternion);
    if(item.hide) item.mesh.visible=false;
  });
  state.copies.forEach(item=>{ item.mesh.visible=item.template.visible; });
  state.belts.forEach(item=>{
    item.mesh.visible=item.source.visible;
    item.hidden.forEach(mesh=>{ mesh.visible=false; });
  });
  const box=new THREE.Box3(), part=new THREE.Box3();
  state.posed.forEach(item=>{
    if(!item.mesh.visible) return;
    item.mesh.updateMatrix();
    const geometry=item.mesh.geometry;
    if(!geometry.boundingBox) geometry.computeBoundingBox();
    part.copy(must(geometry.boundingBox,'bounding box')).applyMatrix4(item.mesh.matrix);
    box.union(part);
  });
  return box.isEmpty()?'':[box.min.x,box.min.y,box.min.z,box.max.x,box.max.y,box.max.z].map(value=>value.toFixed(1)).join(',');
}

function planSizedScene(doc:SizingDocument,size:GantrySize):SizedScene{
  const state=planSizedState(doc,size);
  return {errors:state.errors,write:()=>writeSizedState(state),undo:()=>undoSizedState(state)};
}

registerSizingEngine({plan:planSizedScene,beltLengths:gantryBeltLengths});
