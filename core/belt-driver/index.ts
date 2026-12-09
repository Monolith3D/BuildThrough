import * as THREE from 'three';
import { at } from '../checked.js';
import { SmartBeltSolver } from './path_solver.js';
import type { ArcPrimitive, BeltPath, Primitive } from './path_solver.js';
import { ZBeltModel } from './z_belt_model.js';
import type { ZBeltModelApi, ZBeltSpec, ZPose, ZSample } from './z_belt_model.js';
import { GT2_PROFILE } from './xy_belt_data.js';
import { registerXYBeltData, variantKeyFor, xyBeltModelFor, xyBeltTeeth } from './xy_belt_model.js';
import { PATH_BELT_MODEL, PATH_BELT_MAX_LENGTH_MM, PATH_BELT_SAMPLE_SPACING_MM, PATH_BELT_TOOTH_PITCH_MM, pathBeltFollowsCarriers, pathBeltPose, pathBeltTeeth, validatePathBeltDescriptor } from './path_belt_model.js';
import type { PathBeltDescriptor, PathBeltPose, PathBeltTooth } from './path_belt_model.js';
import type { BuilderRegistryEntry } from '../state.js';
import type { XYBeltModelApi, XYPose } from './xy_belt_model.js';
import { registerSmartObjectDriver } from '../smart-objects.js';
import type { SmartObjectDrivenRotation, SmartObjectInstance, SmartObjectInstanceContext } from '../smart-objects.js';
import { effectiveMatrixMm } from '../placement.js';
import { activeBuild, inBuild, variantInBuild } from '../sequence.js';
import { printerGantrySelection } from '../printer-config.js';
import { CONFIGURATION_STATE } from '../state-configuration.js';
import { MATRIX_STATE } from '../state-matrix.js';
import { MODEL_STATE } from '../state-model.js';
import { inVar } from '../util.js';

type ZBeltSample = ZSample;
type ZBeltPose = ZPose;
type RibbonSample = { point:[number,number]; distanceAlong:number };
type XYBeltTarget = XYPose;

const RIBBON_CAPACITY=512;
const Z_RIBBON_TOLERANCE_MM=0.04;
const TOOTH_CAPACITY=600;
const DESCRIPTOR_FORMAT='monolith-smart-objects-v1';

const END_MARKER_MM=10;
const END_MARKER_GEOMETRY=new THREE.BoxGeometry(END_MARKER_MM,END_MARKER_MM,END_MARKER_MM);
function beltEndMarker(role:string):THREE.Mesh{
  const marker=new THREE.Mesh(END_MARKER_GEOMETRY,new THREE.MeshBasicMaterial({visible:false}));
  marker.frustumCulled=false;
  marker.userData.beltEnd=role;
  marker.name='belt end - '+role;
  return marker;
}
function placeBeltEndMarker(marker:THREE.Mesh,point:[number,number]|number[]|null,z=0){
  if(!point){ marker.visible=false; return; }
  marker.visible=true;
  marker.position.set(point[0],point[1],z);
}

export function beltPlaneShiftMm(
  base:THREE.Matrix4,placement:THREE.Matrix4,referenceWidthMm:number,widthMm:number,planeCentreMm:number
):number{
  const slack=(referenceWidthMm-widthMm)/2;
  if(!Number.isFinite(slack)||Math.abs(slack)<1e-9) return 0;
  const rotation=new THREE.Matrix4();
  const baseNormal=new THREE.Vector3(0,0,1).applyMatrix4(rotation.extractRotation(base)).normalize();
  const centre=new THREE.Vector3().setFromMatrixPosition(base).dot(baseNormal);
  if(Math.abs(Math.abs(centre)-Math.abs(planeCentreMm))>0.01){
    throw new Error('XY belt plane sits '+centre.toFixed(3)+' mm from the stack middle, not the measured '+Math.abs(planeCentreMm)+' mm');
  }
  const placementNormal=new THREE.Vector3(0,0,1).applyMatrix4(rotation.extractRotation(placement)).normalize();
  return -Math.sign(centre)*Math.sign(placementNormal.dot(baseNormal))*slack;
}

function wrapApex(path:BeltPath,node:string):[number,number]|null{
  const arc=path.primitives.find((primitive):primitive is ArcPrimitive=>primitive.type==='arc'&&primitive.node===node);
  if(!arc||!Array.isArray(arc.center)||typeof arc.radius!=='number'||typeof arc.startAngle!=='number'||typeof arc.sweep!=='number') return null;
  const angle=arc.startAngle+arc.sweep/2;
  return [arc.center[0]+Math.cos(angle)*arc.radius,arc.center[1]+Math.sin(angle)*arc.radius];
}

interface BeltStateSpec {
  progress?:number;
  progressInto?:[number,number];
  progressThrough?:[number];
  progressPastClamp?:[number,number];
  progressShortOf?:[number,number];
  progressSpec?:string;
  bend?:number;
  entryDrop?:number;
}
interface BeltSeat { station:string; container:string }
interface BeltPlacement {
  baseTransform?:number[]|null;
  note?:string;
  seat?:BeltSeat;
}
interface BeltClampSeat { components:string[]; clampToBelt:number[] }
interface BeltConfigValue<T> { axis:string; field?:string; values:Record<string,T>; default:T }
interface XYBeltSelectionSpec {
  family:BeltConfigValue<string>;
  platform:BeltConfigValue<string>;
  widthMm:BeltConfigValue<number>;
  frontNp:BeltConfigValue<boolean>;
  rearNp:BeltConfigValue<boolean>;
}
interface BeltAppearance { body:string; teeth:string }
interface BeltDescriptor {
  kind:string;
  model:string;
  label?:string;
  extends?:string;
  paths?:string;
  pulleyComponents?:string[];
  states?:Record<string,BeltStateSpec>;
  modelOverrides?:Record<string,number>;
  placement?:BeltPlacement;
  clampSeat?:BeltClampSeat;
  selection?:XYBeltSelectionSpec;
  appearance?:BeltAppearance;
  buildCells?:Record<string,Record<string,string>>;
  provenance?:unknown;
}
interface SmartObjectDescriptorDocument {
  format:string;
  descriptors:Record<string,BeltDescriptor>;
}

function model():ZBeltModelApi{
  return ZBeltModel;
}

export function beltDescriptor(id:string):BeltDescriptor{
  const doc=MODEL_STATE.smartObjectDescriptors as SmartObjectDescriptorDocument|null|undefined;
  if(!doc||doc.format!==DESCRIPTOR_FORMAT) throw new Error('Project smart-object descriptors are not loaded');
  const own=doc.descriptors?.[id];
  if(!own) throw new Error('Unknown smart-object descriptor '+id);
  let descriptor=own;
  if(typeof own.extends==='string'&&own.extends){
    const base=doc.descriptors?.[own.extends];
    if(!base) throw new Error('Descriptor '+id+' extends unknown descriptor '+own.extends);
    if(typeof base.extends==='string'&&base.extends) throw new Error('Descriptor inheritance is single-level: '+own.extends+' may not extend further');
    descriptor={...base,...own};
  }
  if(descriptor.model!=='z-belt'&&descriptor.model!=='xy-belt'&&descriptor.model!==PATH_BELT_MODEL) throw new Error('Descriptor '+id+' targets unsupported belt model '+descriptor.model);
  return descriptor;
}

const IDENTITY16=[1,0,0,0,0,1,0,0,0,0,1,0,0,0,0,1];

function occurrenceMatrixMm(key:string):THREE.Matrix4{
  const entry=MODEL_STATE.registry.get(key);
  if(!entry||!Array.isArray(entry.m)||entry.m.length!==16) throw new Error('Belt seat occurrence '+key+' has no registry matrix');
  const m=effectiveMatrixMm(entry);
  return new THREE.Matrix4().set(at(m,0),at(m,1),at(m,2),at(m,3),at(m,4),at(m,5),at(m,6),at(m,7),at(m,8),at(m,9),at(m,10),at(m,11),at(m,12),at(m,13),at(m,14),at(m,15));
}

function axisDefaults():Record<string,string>{
  const out:Record<string,string>={};
  (MATRIX_STATE.MAT?.axes||[]).forEach(axis=>{
    const value=(axis.values||[]).find(row=>row.default)||(axis.values||[])[0];
    if(value?.code!=null) out[axis.id]=String(value.code);
  });
  return out;
}
export function beltConfig(descriptor:BeltDescriptor):Record<string,string>{
  const build=activeBuild();
  const config:Record<string,string>={
    ...axisDefaults(),
    ...(build?{}:(CONFIGURATION_STATE.treeCfg||{})),
    ...((build?.config||{}) as Record<string,string>)
  };
  Object.entries(descriptor.buildCells||{}).forEach(([axis,marks])=>{
    const needed=Object.keys(marks).filter(code=>marks[code]==='need');
    if(needed.length&&!needed.includes(config[axis]??'')) config[axis]=at(needed,0);
  });
  return config;
}

function beltConfigValue<T>(spec:BeltConfigValue<T>,config:Record<string,string>):T{
  let code:string|undefined=config[spec.axis];
  if(spec.field!==undefined){
    const direct=config[spec.field];
    if(direct!=null) code=direct;
    else{
      const axis=(MATRIX_STATE.MAT?.axes||[]).find(row=>row.id===spec.axis);
      const position=Array.isArray(axis?.codeFields)?axis.codeFields.indexOf(spec.field):-1;
      const parts=(axis?.values||[]).find(row=>row.code===code)?.codeParts;
      code=position>=0&&Array.isArray(parts)?parts[position]:undefined;
    }
  }
  if(code==null||!Object.prototype.hasOwnProperty.call(spec.values,code)) return spec.default;
  const value=spec.values[code];
  if(value===undefined) throw new TypeError('belt config value '+code+' is missing');
  return value;
}

function seatRow(station:string,config:Record<string,string>):string|null{
  try{
    return printerGantrySelection({...config,family:config.family??config.type}).choices.find(choice=>choice.station===station&&!choice.corner)?.row||null;
  }catch{ return null; }
}
function pathRow(path:string){ return String(path||'').split('+')[1]?.replace(/:\d+$/,'')||''; }

function resolveZBeltSeat(descriptor:BeltDescriptor,vi:number):{matrix:THREE.Matrix4;anchor:string;source:'row'|'build'|'superset'}{
  const seat=descriptor.placement?.seat, clamp=descriptor.clampSeat;
  if(!seat||!clamp) throw new Error('A Z belt descriptor requires placement.seat and clampSeat');
  if(!Array.isArray(clamp.clampToBelt)||clamp.clampToBelt.length!==16) throw new Error('clampSeat.clampToBelt must be a 4x4 matrix');
  const components=new Set(clamp.components||[]), prefix=seat.container+':';
  const candidates:Array<{key:string;row:string}>=[];
  MODEL_STATE.registry.forEach((entry,key)=>{
    if(!entry.comp||!components.has(entry.comp)) return;
    const path=String(entry.path||entry.sourcePath||'');
    if(!path.startsWith(prefix)) return;
    candidates.push({key,row:pathRow(path)});
  });
  if(!candidates.length) throw new Error('No Z-belt clamp occurrence in '+seat.container);
  candidates.sort((a,b)=>a.key<b.key?-1:a.key>b.key?1:0);
  const row=seatRow(seat.station,beltConfig(descriptor));
  const inThisBuild=(key:string)=>{ const entry=MODEL_STATE.registry.get(key); return !!entry&&inVar(entry,vi)&&variantInBuild(key,vi)&&inBuild(key); };
  let chosen=candidates.find(candidate=>candidate.row===row&&inThisBuild(candidate.key)), source:'row'|'build'|'superset'='row';
  if(!chosen) chosen=candidates.find(candidate=>candidate.row===row);
  if(!chosen&&activeBuild()){ chosen=candidates.find(candidate=>inThisBuild(candidate.key)); source='build'; }
  if(!chosen){ chosen=at(candidates,0); source='superset'; }
  const matrix=occurrenceMatrixMm(chosen.key).multiply(new THREE.Matrix4().fromArray(clamp.clampToBelt));
  if(matrix.elements[6]<0) matrix.multiply(new THREE.Matrix4().makeRotationX(Math.PI));
  return {matrix,anchor:String(MODEL_STATE.registry.get(chosen.key)?.occId||chosen.key.replace(/^occ\|/,'')),source};
}

export function resolveBeltPlacement(descriptor:BeltDescriptor,vi:number):{matrix:THREE.Matrix4;anchor:string|null;source?:string}{
  if(descriptor.placement?.seat) return resolveZBeltSeat(descriptor,vi);
  const base=descriptor.placement?.baseTransform;
  return {matrix:new THREE.Matrix4().fromArray(Array.isArray(base)&&base.length===16?base:IDENTITY16),anchor:null};
}

export function beltModelFor(descriptor:BeltDescriptor):ZBeltModelApi{
  const overrides=descriptor.modelOverrides;
  return overrides&&Object.keys(overrides).length?model().withSpec(overrides):model();
}

interface BeltParams { progress:number; bend:number; entryDrop:number }

export function resolveBeltState(descriptor:BeltDescriptor,stateId:string,api:ZBeltModelApi=beltModelFor(descriptor)):BeltParams{
  const state=descriptor.states?.[stateId];
  if(!state) throw new Error('Descriptor declares no belt state '+stateId);
  const entryDrop=typeof state.entryDrop==='number'?state.entryDrop:0;
  let progress:number;
  if(typeof state.progress==='number') progress=state.progress;
  else if(Array.isArray(state.progressInto)) progress=api.progressInto(state.progressInto[0],state.progressInto[1],entryDrop);
  else if(Array.isArray(state.progressPastClamp)) progress=api.progressInto(state.progressPastClamp[0],state.progressPastClamp[1]-api.spec.lowerY,entryDrop);
  else if(Array.isArray(state.progressShortOf)) progress=api.progressShortOf(state.progressShortOf[0],state.progressShortOf[1],entryDrop);
  else if(Array.isArray(state.progressThrough)) progress=api.progressThrough(state.progressThrough[0],entryDrop);
  else if(typeof state.progressSpec==='string'){
    const value=api.spec[state.progressSpec];
    if(typeof value!=='number') throw new Error('Belt state '+stateId+' references unknown spec constant '+state.progressSpec);
    progress=value;
  }else throw new Error('Belt state '+stateId+' declares no progress recipe');
  return {progress,bend:typeof state.bend==='number'?state.bend:1,entryDrop};
}

function localNormal(samples:readonly {point:[number,number];primitiveIndex?:number;t?:number}[],index:number,path?:BeltPath):[number,number]{
  const sample=at(samples,index), primitive=sample.primitiveIndex===undefined?undefined:path?.primitives[sample.primitiveIndex];
  if(primitive?.type==='arc'&&sample.t!==undefined&&SmartBeltSolver.distance(sample.point,SmartBeltSolver.samplePrimitive(primitive,sample.t))<1e-7){
    const tangent=SmartBeltSolver.primitiveTangent(primitive,sample.t);
    return [-tangent[1],tangent[0]];
  }
  const a=at(samples,Math.max(0,index-1)).point, b=at(samples,Math.min(samples.length-1,index+1)).point;
  const length=Math.hypot(b[0]-a[0],b[1]-a[1])||1;
  return [-(b[1]-a[1])/length,(b[0]-a[0])/length];
}

const TOOTH_LENGTH_MM=1.05;
const TOOTH_ROOT_OVERLAP_MM=0.05;

function toothGeometry(depth:number,width:number):THREE.BoxGeometry{
  return new THREE.BoxGeometry(depth,TOOTH_LENGTH_MM,width*0.99);
}

function toothRootOffset(samples:readonly RibbonSample[],point:[number,number],normal:[number,number],distance:number,root:number,normalAt:(index:number)=>[number,number]):number{
  const halfTooth=TOOTH_LENGTH_MM/2, tangent:[number,number]=[normal[1],-normal[0]];
  let low=0,high=samples.length-1;
  while(low<high){ const mid=(low+high)>>>1; if(at(samples,mid).distanceAlong<distance-TOOTH_LENGTH_MM) low=mid+1; else high=mid; }
  const foot=(index:number):[number,number]=>{
    const sample=at(samples,index),n=normalAt(index);
    const x=sample.point[0]+n[0]*root-point[0],y=sample.point[1]+n[1]*root-point[1];
    return [x*tangent[0]+y*tangent[1],x*normal[0]+y*normal[1]];
  };
  let fitted=root;
  for(let i=Math.max(0,low-1);i<samples.length-1;i++){
    const a=foot(i),b=foot(i+1),dy=b[0]-a[0];
    if(Math.max(a[0],b[0])>=-halfTooth&&Math.min(a[0],b[0])<=halfTooth){
      if(Math.abs(dy)<1e-10) fitted=Math.min(fitted,a[1],b[1]);
      else{
        const lo=Math.max(0,Math.min((-halfTooth-a[0])/dy,(halfTooth-a[0])/dy));
        const hi=Math.min(1,Math.max((-halfTooth-a[0])/dy,(halfTooth-a[0])/dy));
        fitted=Math.min(fitted,a[1]+(b[1]-a[1])*lo,a[1]+(b[1]-a[1])*hi);
      }
    }
    if(at(samples,i+1).distanceAlong>distance+TOOTH_LENGTH_MM) break;
  }
  return fitted-TOOTH_ROOT_OVERLAP_MM;
}

const BELT_BODY_FALLBACK={color:0x69747c,roughness:0.82,metalness:0.03,side:THREE.DoubleSide} as const;
const BELT_TOOTH_FALLBACK={color:0xc1c9ce,roughness:0.78,metalness:0.02} as const;

const RIBBON_FACES=4;
const RIBBON_STRIDE=RIBBON_FACES*2;
const RIBBON_STATION_FLOATS=RIBBON_STRIDE*3;
const RIBBON_STATION_UVS=RIBBON_STRIDE*2;
const RIBBON_SEGMENT_INDICES=RIBBON_FACES*6;

function ribbonIndices(capacity:number):number[]{
  const indices:number[]=[];
  for(let i=0;i<capacity-1;i++){
    for(let face=0;face<RIBBON_FACES;face++){
      const a=i*RIBBON_STRIDE+face*2, b=(i+1)*RIBBON_STRIDE+face*2;
      indices.push(a,b,b+1,a,b+1,a+1);
    }
  }
  return indices;
}

function writeRibbonStation(
  positions:Float32Array,normals:Float32Array,station:number,
  outerX:number,outerY:number,innerX:number,innerY:number,halfWidth:number,
  faceX:number,faceY:number,
  centreZ=0
){
  const o=station*RIBBON_STATION_FLOATS;
  const low=centreZ-halfWidth, high=centreZ+halfWidth;
  positions.set([
    outerX,outerY,low,   innerX,innerY,low,
    innerX,innerY,low,   innerX,innerY,high,
    innerX,innerY,high,  outerX,outerY,high,
    outerX,outerY,high,  outerX,outerY,low
  ],o);
  normals.set([
    0,0,-1, 0,0,-1,
    faceX,faceY,0, faceX,faceY,0,
    0,0,1, 0,0,1,
    -faceX,-faceY,0, -faceX,-faceY,0
  ],o);
}

function writeRibbonStationUvs(uvs:Float32Array,station:number,u:number){
  uvs.set([
    u,0, u,0.333,
    u,0.333, u,0.667,
    u,0.667, u,1,
    u,1, u,0
  ],station*RIBBON_STATION_UVS);
}

function beltMaterials(descriptor:BeltDescriptor):{body:THREE.MeshStandardMaterial;tooth:THREE.MeshStandardMaterial}{
  const body=new THREE.MeshStandardMaterial(BELT_BODY_FALLBACK), tooth=new THREE.MeshStandardMaterial(BELT_TOOTH_FALLBACK);
  body.name=descriptor.appearance?.body||'Rubber - Soft';
  tooth.name=descriptor.appearance?.teeth||'Gates Belt Face';
  return {body,tooth};
}

function updateZRibbon(geometry:THREE.BufferGeometry,samples:ZBeltSample[],spec:ZBeltSpec,path?:BeltPath){
    const positions=geometry.getAttribute('position').array as Float32Array;
    const normals=geometry.getAttribute('normal').array as Float32Array;
    const capacity=positions.length/RIBBON_STATION_FLOATS;
    if(samples.length<2){ geometry.setDrawRange(0,0); return; }
    if(samples.length>capacity) throw new Error('Belt sampling exceeded the fixed ribbon capacity');
    const width=spec.width/2;
    for(let i=0;i<samples.length;i++){
      const p=at(samples,i).point, normal=localNormal(samples,i,path);
      writeRibbonStation(
        positions,normals,i,
        p[0]+normal[0]*spec.backingDepth,p[1]+normal[1]*spec.backingDepth,
        p[0],p[1],
        width,-normal[0],-normal[1]
      );
    }
    const last=(samples.length-1)*RIBBON_STATION_FLOATS, end=samples.length*RIBBON_STATION_FLOATS;
    const finalPositions=positions.slice(last,end), finalNormals=normals.slice(last,end);
    for(let i=samples.length;i<capacity;i++){
      positions.set(finalPositions,i*RIBBON_STATION_FLOATS);
      normals.set(finalNormals,i*RIBBON_STATION_FLOATS);
    }
    (geometry.getAttribute('position') as THREE.BufferAttribute).needsUpdate=true;
    (geometry.getAttribute('normal') as THREE.BufferAttribute).needsUpdate=true;
    geometry.setDrawRange(0,(samples.length-1)*RIBBON_SEGMENT_INDICES);
    geometry.computeBoundingBox();
    geometry.computeBoundingSphere();
}
function updateZTeeth(teethMesh:THREE.InstancedMesh,api:ZBeltModelApi,pose:ZBeltPose,rendered:ZBeltSample[]){
    const spec=api.spec, toothMatrix=new THREE.Matrix4(), scale=new THREE.Vector3(1,1,1);
    const rows=api.teeth(pose.samples,pose.materialLength,pose.path);
    if(rows.length>teethMesh.instanceMatrix.count) throw new Error('GT2 tooth count exceeded the fixed instance capacity');
    for(const tooth of rows){
      const root=toothRootOffset(rendered,tooth.point,tooth.normal,tooth.materialDistance,spec.backingDepth,i=>localNormal(rendered,i,pose.path));
      const centre=(spec.thickness+root)/2;
      const x=tooth.point[0]+tooth.normal[0]*centre;
      const y=tooth.point[1]+tooth.normal[1]*centre;
      toothMatrix.makeRotationZ(Math.atan2(tooth.normal[1],tooth.normal[0]));
      scale.x=(spec.thickness-root)/spec.toothDepth;
      toothMatrix.scale(scale);
      toothMatrix.setPosition(x,y,0);
      teethMesh.setMatrixAt(tooth.index,toothMatrix);
    }
    teethMesh.count=rows.length;
    teethMesh.instanceMatrix.needsUpdate=true;
}

export function createInstalledZBelt(overrides:Record<string,number>,heightDeltaMm:number):THREE.Mesh{
  if(!Number.isFinite(heightDeltaMm)) throw new RangeError('Z belt height must be finite');
  const api=model().withSpec({...overrides,upperY:(overrides.upperY??model().spec.upperY)+heightDeltaMm});
  const frame=api.frame(1),pose=api.pose(frame.travel,1,0,frame.threaded,frame.closure);
  const samples=api.renderSamples(pose.samples,overrides.renderTolerance??Z_RIBBON_TOLERANCE_MM),spec=api.spec;
  const geometry=new THREE.BufferGeometry();
  geometry.setAttribute('position',new THREE.BufferAttribute(new Float32Array(samples.length*RIBBON_STATION_FLOATS),3));
  geometry.setAttribute('normal',new THREE.BufferAttribute(new Float32Array(samples.length*RIBBON_STATION_FLOATS),3));
  geometry.setIndex(ribbonIndices(samples.length));
  const ribbon=new THREE.Mesh(geometry,new THREE.MeshStandardMaterial(BELT_BODY_FALLBACK));
  const teeth=new THREE.InstancedMesh(toothGeometry(spec.toothDepth,spec.width),
    new THREE.MeshStandardMaterial(BELT_TOOTH_FALLBACK),Math.ceil(pose.materialLength/spec.toothPitch)+1);
  teeth.frustumCulled=false;
  ribbon.material.name='Rubber (Black)';ribbon.material.userData.materialId='n:rubber-black';
  (teeth.material as THREE.Material).name='Gates Belt Tooth Fabric';
  (teeth.material as THREE.Material).userData.materialId='n:gates-belt-face';
  ribbon.add(teeth);updateZRibbon(geometry,samples,spec,pose.path);updateZTeeth(teeth,api,pose,samples);
  Object.assign(ribbon.userData,{beltLengthMm:pose.materialLength});
  return ribbon;
}

class BeltInstance implements SmartObjectInstance {
  meshes:THREE.Mesh[];
  label?:string;
  private readonly descriptor:BeltDescriptor;
  private readonly vi:number;
  private readonly api:ZBeltModelApi;
  private readonly root:THREE.Group;
  private placementBuild:unknown=Symbol('unresolved');
  placementAnchor:string|null=null;
  placementSource:string|null=null;
  private readonly ribbon:THREE.Mesh;
  private readonly teethMesh:THREE.InstancedMesh;
  private readonly positions:Float32Array;
  private readonly normals:Float32Array;
  private lastPoseKey='';
  private renderRows:ZBeltSample[]=[];
  private failed=false;
  hasFailed(){ return this.failed; }
  private currentPose:ZBeltPose|null=null;
  private readonly endMarkers:{firstEnd:THREE.Mesh;freeEnd:THREE.Mesh;idler:THREE.Mesh};

  constructor(descriptor:BeltDescriptor,vi:number,parent:THREE.Object3D){
    this.descriptor=descriptor;
    this.vi=vi;
    if(typeof descriptor.label==='string'&&descriptor.label) this.label=descriptor.label;
    this.api=beltModelFor(descriptor);
    const spec=this.api.spec;
    this.root=new THREE.Group();
    parent.add(this.root);
    this.positions=new Float32Array(RIBBON_CAPACITY*RIBBON_STATION_FLOATS);
    this.normals=new Float32Array(RIBBON_CAPACITY*RIBBON_STATION_FLOATS);
    const geometry=new THREE.BufferGeometry();
    geometry.setAttribute('position',new THREE.BufferAttribute(this.positions,3).setUsage(THREE.DynamicDrawUsage));
    geometry.setAttribute('normal',new THREE.BufferAttribute(this.normals,3).setUsage(THREE.DynamicDrawUsage));
    geometry.setIndex(ribbonIndices(RIBBON_CAPACITY));
    const materials=beltMaterials(descriptor);
    this.ribbon=new THREE.Mesh(geometry,materials.body);
    this.ribbon.frustumCulled=false;
    this.teethMesh=new THREE.InstancedMesh(
      toothGeometry(spec.toothDepth,spec.width),
      materials.tooth,
      TOOTH_CAPACITY
    );
    this.teethMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.teethMesh.frustumCulled=false;
    this.teethMesh.count=0;
    this.ribbon.add(this.teethMesh);
    this.root.add(this.ribbon);
    this.ribbon.userData.noFrame=true;
    this.endMarkers={firstEnd:beltEndMarker('first-end'),freeEnd:beltEndMarker('free-end'),idler:beltEndMarker('idler')};
    Object.values(this.endMarkers).forEach(marker=>this.root.add(marker));
    this.meshes=[this.ribbon,...Object.values(this.endMarkers)];
    this.updatePlacement();
  }

  private updatePlacement(){
    const {matrix,anchor,source}=resolveBeltPlacement(this.descriptor,this.vi);
    this.placementBuild=activeBuild();
    this.placementAnchor=anchor;
    this.placementSource=source??null;
    matrix.decompose(this.root.position,this.root.quaternion,this.root.scale);
  }

  stateOrder(){ return Object.keys(this.descriptor.states||{}); }

  apply(startState:string,endState:string,progress:number){
    if(this.failed) return;
    try{
      if(activeBuild()!==this.placementBuild) this.updatePlacement();
      const api=this.api;
      const from=resolveBeltState(this.descriptor,startState,api), to=resolveBeltState(this.descriptor,endState,api);
      const mix=(a:number,b:number)=>a+(b-a)*progress;
      const master=mix(from.progress,to.progress), bend=mix(from.bend,to.bend), entryDrop=mix(from.entryDrop,to.entryDrop);
      const frame=api.frame(master);
      const poseKey=[frame.travel,frame.threaded,frame.closure,bend,entryDrop].map(value=>value.toFixed(5)).join(':');
      if(poseKey===this.lastPoseKey){ if(this.currentPose) this.updateEndMarkers(this.currentPose); return; }
      this.lastPoseKey=poseKey;
      this.currentPose=api.pose(frame.travel,bend,entryDrop,frame.threaded,frame.closure);
      this.renderRows=api.renderSamples(this.currentPose.samples,this.descriptor.modelOverrides?.renderTolerance??Z_RIBBON_TOLERANCE_MM);
      this.updateRibbon();
      this.updateTeeth();
      this.updateEndMarkers(this.currentPose);
    }catch(error){
      this.failed=true;
      this.ribbon.visible=false;
      Object.values(this.endMarkers).forEach(marker=>{ marker.visible=false; });
      console.warn('[builder] belt driver failed; hiding the procedural belt',error instanceof Error?error.message:error);
    }
  }

  private updateEndMarkers(pose:ZBeltPose){
    const samples=pose.samples;
    placeBeltEndMarker(this.endMarkers.firstEnd,samples.length?at(samples,0).point:null);
    placeBeltEndMarker(this.endMarkers.freeEnd,samples.length?at(samples,samples.length-1).point:null);
    placeBeltEndMarker(this.endMarkers.idler,wrapApex(pose.path,'upper'));
  }

  private updateRibbon(){ updateZRibbon(this.ribbon.geometry,this.renderRows,this.api.spec,this.currentPose?.path); }
  private updateTeeth(){ if(this.currentPose) updateZTeeth(this.teethMesh,this.api,this.currentPose,this.renderRows); }

  dispose(){
    this.root.parent?.remove(this.root);
    this.ribbon.geometry.dispose();
    (this.ribbon.material as THREE.Material).dispose();
    this.teethMesh.geometry.dispose();
    (this.teethMesh.material as THREE.Material).dispose();
    this.teethMesh.dispose();
  }
}

export async function loadBeltDescriptorData(doc:unknown,base:string,readJson:(path:string)=>Promise<unknown>):Promise<void>{
  const descriptors=(doc as SmartObjectDescriptorDocument|null|undefined)?.descriptors;
  if(!descriptors||typeof descriptors!=='object') return;
  const root=base?String(base).replace(/\/?$/,'/'):'';
  const paths=[...new Set(Object.values(descriptors).map(d=>typeof d?.paths==='string'?d.paths.trim():'').filter(Boolean))];
  await Promise.all(paths.map(async rel=>{
    const url=rel.includes('/')?rel:root+rel;
    const loaded=await readJson(url);
    registerXYBeltData(rel,loaded);
    if(url!==rel) registerXYBeltData(url,loaded);
  }));
}

const REFERENCE_BELT_WIDTH_MM=9;

export interface XYBeltSelection { family:string; variantKey:string; widthMm:number }

const TOOTHED_NODE_RADIUS_MM=6.05;
const TOOTHED_NODE_RADIUS_TOLERANCE_MM=0.1;
const BELT_MM_PER_PULLEY_TURN=40;
const PULLEY_RADIANS_PER_MM=(Math.PI*2)/BELT_MM_PER_PULLEY_TURN;
const CONTACT_AXIS_TOLERANCE_MM=0.05;
const CONTACT_AXIS_PARALLEL=0.999;

const _beltRotation=new THREE.Matrix4();
const _partAxis=new THREE.Vector3(), _partOrigin=new THREE.Vector3(), _contactDelta=new THREE.Vector3();

function isToothedContact(primitive:Primitive):primitive is ArcPrimitive&{node:string}{
  return primitive.type==='arc'
    &&typeof primitive.node==='string'&&!!primitive.node
    &&typeof primitive.radius==='number'
    &&Math.abs(primitive.radius-TOOTHED_NODE_RADIUS_MM)<=TOOTHED_NODE_RADIUS_TOLERANCE_MM;
}

export function xyBeltSelectionFromConfig(descriptor:BeltDescriptor,config:Record<string,string>):XYBeltSelection{
  const spec=descriptor.selection;
  if(!spec) throw new Error('An XY belt descriptor requires selection');
  const family=beltConfigValue(spec.family,config);
  const platform=beltConfigValue(spec.platform,config);
  const widthMm=beltConfigValue(spec.widthMm,config);
  const frontNp=beltConfigValue(spec.frontNp,config), rearNp=beltConfigValue(spec.rearNp,config);
  return {family,variantKey:variantKeyFor(family,{platform,frontNp,rearNp}),widthMm};
}

function xyNormal(samples:readonly RibbonSample[],index:number,path?:BeltPath,reserveLengthMm=0,teethSide=1):[number,number]{
  const sample=at(samples,index);
  const n=path&&sample.distanceAlong>=reserveLengthMm
    ?SmartBeltSolver.frameAtDistance(path,sample.distanceAlong-reserveLengthMm).normal:localNormal(samples,index);
  return [n[0]*teethSide,n[1]*teethSide];
}

function updateXYRibbon(geometry:THREE.BufferGeometry,samples:readonly RibbonSample[],widthMm:number,centreZ:number,path?:BeltPath,reserveLengthMm=0,teethSide=1){
    const positions=(geometry.getAttribute('position') as THREE.BufferAttribute).array as Float32Array;
    const normals=(geometry.getAttribute('normal') as THREE.BufferAttribute).array as Float32Array;
    const uvs=(geometry.getAttribute('uv') as THREE.BufferAttribute).array as Float32Array;
    const capacity=positions.length/RIBBON_STATION_FLOATS;
    if(samples.length<2){ geometry.setDrawRange(0,0); return; }
    if(samples.length>capacity) throw new Error('XY belt sampling exceeded the fixed ribbon capacity');
    const halfWidth=widthMm/2, halfThickness=GT2_PROFILE.thicknessMm/2, pitch=GT2_PROFILE.pitchMm;
    for(let i=0;i<samples.length;i++){
      const sample=at(samples,i);
      const normal=xyNormal(samples,i,path,reserveLengthMm,teethSide);
      const nx=normal[0], ny=normal[1], point=sample.point;
      const root=GT2_PROFILE.backingDepthMm-halfThickness;
      const outer=teethSide>0?root:-halfThickness, inner=teethSide>0?-halfThickness:root;
      const inward=teethSide>0?-1:1;
      writeRibbonStation(
        positions,normals,i,
        point[0]+nx*outer,point[1]+ny*outer,
        point[0]+nx*inner,point[1]+ny*inner,
        halfWidth,nx*inward,ny*inward,centreZ
      );
      writeRibbonStationUvs(uvs,i,at(samples,i).distanceAlong/pitch);
    }
    const last=(samples.length-1)*RIBBON_STATION_FLOATS, end=samples.length*RIBBON_STATION_FLOATS;
    const lastUv=(samples.length-1)*RIBBON_STATION_UVS, endUv=samples.length*RIBBON_STATION_UVS;
    const finalPositions=positions.slice(last,end);
    const finalNormals=normals.slice(last,end);
    const finalUvs=uvs.slice(lastUv,endUv);
    for(let i=samples.length;i<capacity;i++){
      positions.set(finalPositions,i*RIBBON_STATION_FLOATS);
      normals.set(finalNormals,i*RIBBON_STATION_FLOATS);
      uvs.set(finalUvs,i*RIBBON_STATION_UVS);
    }
    (geometry.getAttribute('position') as THREE.BufferAttribute).needsUpdate=true;
    (geometry.getAttribute('normal') as THREE.BufferAttribute).needsUpdate=true;
    (geometry.getAttribute('uv') as THREE.BufferAttribute).needsUpdate=true;
    geometry.setDrawRange(0,(samples.length-1)*RIBBON_SEGMENT_INDICES);
    geometry.computeBoundingBox();
    geometry.computeBoundingSphere();
}
function updateXYTeeth(teethMesh:THREE.InstancedMesh,samples:RibbonSample[],materialLengthMm:number,widthMm:number,centreZ:number,path?:BeltPath,reserveLengthMm=0,rendered=samples,referenceWidthMm=REFERENCE_BELT_WIDTH_MM){
    const toothMatrix=new THREE.Matrix4();
    const rows=xyBeltTeeth(samples,materialLengthMm,path,reserveLengthMm);
    if(rows.length>teethMesh.instanceMatrix.count) throw new Error('XY GT2 tooth count exceeded the fixed instance capacity');
    const backing=GT2_PROFILE.backingDepthMm, depth=GT2_PROFILE.toothDepthMm;
    const tip=GT2_PROFILE.thicknessMm/2;
    const scale=new THREE.Vector3(1,1,widthMm/(referenceWidthMm||REFERENCE_BELT_WIDTH_MM));
    for(const tooth of rows){
      const root=toothRootOffset(rendered,tooth.point,tooth.normal,tooth.materialDistance,backing-tip,i=>xyNormal(rendered,i,path,reserveLengthMm));
      const centre=(tip+root)/2;
      const x=tooth.point[0]+tooth.normal[0]*centre;
      const y=tooth.point[1]+tooth.normal[1]*centre;
      toothMatrix.makeRotationZ(Math.atan2(tooth.normal[1],tooth.normal[0]));
      scale.x=(tip-root)/depth;
      toothMatrix.scale(scale);
      toothMatrix.setPosition(x,y,centreZ);
      teethMesh.setMatrixAt(tooth.index,toothMatrix);
    }
    teethMesh.count=rows.length;
    teethMesh.instanceMatrix.needsUpdate=true;
}

function renderAnimatedXYBelt(ribbon:THREE.BufferGeometry,teeth:THREE.InstancedMesh,pose:XYBeltTarget,widthMm:number,centreZ:number){
  const {samples,path,coilLengthMm,materialLengthMm}=pose;
  const rendered:RibbonSample[]=[at(samples,0)];
  for(let i=1;i<samples.length;i++){
    const a=at(samples,i-1), b=at(samples,i);
    if(!a.reserve&&(path.primitives[a.primitiveIndex]?.type==='arc'||path.primitives[b.primitiveIndex]?.type==='arc')){
      const distanceAlong=(a.distanceAlong+b.distanceAlong)/2;
      const {point}=SmartBeltSolver.pointAtDistance(path,distanceAlong-coilLengthMm);
      rendered.push({point,distanceAlong});
    }
    rendered.push(b);
  }
  updateXYRibbon(ribbon,rendered,widthMm,centreZ,path,coilLengthMm);
  updateXYTeeth(teeth,samples,materialLengthMm,widthMm,centreZ,path,coilLengthMm,rendered);
}

export function createInstalledXYBelt(path:BeltPath,widthMm:number):THREE.Mesh{
  const samples=SmartBeltSolver.samplePathPrefix(path,path.totalLength,0.5);
  const geometry=new THREE.BufferGeometry();
  geometry.setAttribute('position',new THREE.BufferAttribute(new Float32Array(samples.length*RIBBON_STATION_FLOATS),3));
  geometry.setAttribute('normal',new THREE.BufferAttribute(new Float32Array(samples.length*RIBBON_STATION_FLOATS),3));
  geometry.setAttribute('uv',new THREE.BufferAttribute(new Float32Array(samples.length*RIBBON_STATION_UVS),2));
  geometry.setIndex(ribbonIndices(samples.length));
  const ribbon=new THREE.Mesh(geometry,new THREE.MeshStandardMaterial(BELT_BODY_FALLBACK));
  const teeth=new THREE.InstancedMesh(
    toothGeometry(GT2_PROFILE.toothDepthMm,REFERENCE_BELT_WIDTH_MM),
    new THREE.MeshStandardMaterial(BELT_TOOTH_FALLBACK),
    Math.ceil(path.totalLength/GT2_PROFILE.pitchMm)+1);
  teeth.frustumCulled=false;
  (ribbon.material as THREE.Material).name='Rubber (Black)';
  (ribbon.material as THREE.Material).userData.materialId='n:rubber-black';
  (teeth.material as THREE.Material).name='Gates Belt Tooth Fabric';
  (teeth.material as THREE.Material).userData.materialId='n:gates-belt-face';
  ribbon.add(teeth);
  updateXYRibbon(geometry,samples,widthMm,0,path);
  updateXYTeeth(teeth,samples,path.totalLength,widthMm,0,path);
  return ribbon;
}

function resolveToothedContacts(path:BeltPath,placement:THREE.Matrix4,spinAxis:THREE.Vector3,vi:number,pulleyComponents?:readonly string[],planeZ=0):Map<string,string>{
  const resolved=new Map<string,string>();
  const pulleys=new Set((pulleyComponents||[]).map(name=>String(name||'').trim()).filter(Boolean));
  if(!pulleys.size) return resolved;
  const centres:Array<{node:string;centre:THREE.Vector3}>=[];
  path.primitives.forEach(primitive=>{
    if(!isToothedContact(primitive)||!Array.isArray(primitive.center)) return;
    if(centres.some(entry=>entry.node===primitive.node)) return;
    centres.push({
      node:String(primitive.node),
      centre:new THREE.Vector3(primitive.center[0],primitive.center[1],planeZ).applyMatrix4(placement)
    });
  });
  if(!centres.length) return resolved;
  const best=new Map<string,{key:string;along:number}>();
  MODEL_STATE.registry.forEach((entry,key)=>{
    const comp=String(entry.comp||'').replace(/__.*$/,'').trim();
    if(!comp||!pulleys.has(comp)) return;
    if(!Array.isArray(entry.m)||entry.m.length!==16) return;
    if(!inVar(entry,vi)||!variantInBuild(key,vi)||!inBuild(key)) return;
    let matrix:number[];
    try{ matrix=effectiveMatrixMm(entry); }catch{ return; }
    _partAxis.set(at(matrix,0),at(matrix,4),at(matrix,8)).normalize();
    if(Math.abs(_partAxis.dot(spinAxis))<CONTACT_AXIS_PARALLEL) return;
    _partOrigin.set(at(matrix,3),at(matrix,7),at(matrix,11));
    centres.forEach(({node,centre})=>{
      _contactDelta.copy(centre).sub(_partOrigin);
      const along=_contactDelta.dot(_partAxis);
      if(along<=0) return;
      if(_contactDelta.addScaledVector(_partAxis,-along).length()>CONTACT_AXIS_TOLERANCE_MM) return;
      const current=best.get(node);
      if(!current||along<current.along||(along===current.along&&key<current.key)) best.set(node,{key,along});
    });
  });
  best.forEach((value,node)=>resolved.set(node,value.key));
  return resolved;
}

class XYBeltInstance implements SmartObjectInstance {
  meshes:THREE.Mesh[];
  private readonly endMarkers:{start:THREE.Mesh;front:THREE.Mesh;node:THREE.Mesh};
  label?:string;
  placementAnchor:string|null=null;
  private readonly descriptor:BeltDescriptor;
  private readonly vi:number;
  private readonly api:XYBeltModelApi;
  private readonly root:THREE.Group;
  private readonly ribbon:THREE.Mesh;
  private readonly teethMesh:THREE.InstancedMesh;
  private readonly positions:Float32Array;
  private readonly normals:Float32Array;
  private readonly uvs:Float32Array;
  private readonly capacity:number;
  private readonly toothCapacity:number;
  private selectionBuild:unknown=Symbol('unresolved');
  private selection:XYBeltSelection|null=null;
  private planeShiftMm=0;
  private baseMatrix=new THREE.Matrix4();
  private lastKey='';
  private currentTarget:XYBeltTarget|null=null;
  private failed=false;
  hasFailed(){ return this.failed; }
  private readonly placementMatrix=new THREE.Matrix4();
  private readonly spinAxis=new THREE.Vector3(0,0,1);
  private contacts:Map<string,string>|null=null;
  private readonly drivenRows:SmartObjectDrivenRotation[]=[];
  private readonly carriers:CarrierReader|null;

  constructor(descriptor:BeltDescriptor,vi:number,parent:THREE.Object3D){
    this.descriptor=descriptor;
    this.vi=vi;
    const api=xyBeltModelFor(descriptor.paths);
    if(!api) throw new Error('XY belt paths are not loaded for '+(descriptor.paths||'descriptor'));
    this.api=api;
    this.carriers=Object.keys(this.api.carriers.occurrences).length?new CarrierReader(this.api.carriers.occurrences,vi):null;
    if(typeof descriptor.label==='string'&&descriptor.label) this.label=descriptor.label;
    this.capacity=2*(Number(this.api.spec.sampleCount)||720)-1;
    this.root=new THREE.Group();
    const base=descriptor.placement?.baseTransform;
    if(Array.isArray(base)&&base.length===16) this.baseMatrix.fromArray(base);
    this.baseMatrix.decompose(this.root.position,this.root.quaternion,this.root.scale);
    parent.add(this.root);
    this.positions=new Float32Array(this.capacity*RIBBON_STATION_FLOATS);
    this.normals=new Float32Array(this.capacity*RIBBON_STATION_FLOATS);
    this.uvs=new Float32Array(this.capacity*RIBBON_STATION_UVS);
    const geometry=new THREE.BufferGeometry();
    geometry.setAttribute('position',new THREE.BufferAttribute(this.positions,3).setUsage(THREE.DynamicDrawUsage));
    geometry.setAttribute('normal',new THREE.BufferAttribute(this.normals,3).setUsage(THREE.DynamicDrawUsage));
    geometry.setAttribute('uv',new THREE.BufferAttribute(this.uvs,2).setUsage(THREE.DynamicDrawUsage));
    geometry.setIndex(ribbonIndices(this.capacity));
    const materials=beltMaterials(descriptor);
    this.ribbon=new THREE.Mesh(geometry,materials.body);
    this.ribbon.frustumCulled=false;
    this.toothCapacity=Math.ceil(Number(this.api.spec.maxMaterialLengthMm||1500)/(Number(this.api.spec.toothPitchMm)||2))+8;
    this.teethMesh=new THREE.InstancedMesh(
      toothGeometry(Number(this.api.spec.toothDepthMm),Number(this.api.spec.referenceWidthMm)||9),
      materials.tooth,
      this.toothCapacity
    );
    this.teethMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.teethMesh.frustumCulled=false;
    this.teethMesh.count=0;
    this.ribbon.add(this.teethMesh);
    this.root.add(this.ribbon);
    this.ribbon.userData.noFrame=true;
    this.endMarkers={start:beltEndMarker('start'),front:beltEndMarker('front'),node:beltEndMarker('node')};
    Object.values(this.endMarkers).forEach(marker=>this.root.add(marker));
    this.meshes=[this.ribbon,...Object.values(this.endMarkers)];
    this.resolveSelection();
  }

  private resolveSelection(){
    this.selectionBuild=activeBuild();
    this.selection=xyBeltSelectionFromConfig(this.descriptor,beltConfig(this.descriptor));
    const placement=this.baseMatrix.clone();
    if(this.selection.family==='awd') placement.multiply(new THREE.Matrix4().makeRotationY(Math.PI));
    placement.decompose(this.root.position,this.root.quaternion,this.root.scale);
    this.placementMatrix.copy(placement);
    this.spinAxis.set(0,0,1).applyMatrix4(_beltRotation.extractRotation(placement)).normalize();
    const planeCentres=this.api.spec.planeCentersZMm;
    this.planeShiftMm=beltPlaneShiftMm(
      this.baseMatrix,placement,
      Number(this.api.spec.referenceWidthMm)||9,
      this.selection.widthMm,
      Array.isArray(planeCentres)?Math.max(...planeCentres.map(value=>Math.abs(Number(value)))):6.5
    );
    this.lastKey='';
    this.contacts=null;
    this.drivenRows.length=0;
  }

  private resolveContacts(path:BeltPath):Map<string,string>{
    return resolveToothedContacts(path,this.placementMatrix,this.spinAxis,this.vi,this.descriptor.pulleyComponents);
  }

  drivenRotations():readonly SmartObjectDrivenRotation[]{
    this.drivenRows.length=0;
    const target=this.currentTarget;
    if(this.failed||!target) return this.drivenRows;
    try{
      if(!this.contacts) this.contacts=this.resolveContacts(target.path);
      const contacts=this.contacts;
      if(!contacts.size) return this.drivenRows;
      let distance=0;
      target.path.primitives.forEach(primitive=>{
        const arcStart=distance;
        distance+=primitive.length;
        if(!isToothedContact(primitive)) return;
        const key=contacts.get(String(primitive.node));
        if(!key) return;
        const travel=Math.max(0,target.visibleDistance-arcStart);
        this.drivenRows.push({
          key,
          vi:this.vi,
          axis:this.spinAxis,
          angle:travel*PULLEY_RADIANS_PER_MM*Math.sign(Number(primitive.sweep)||0)
        });
      });
    }catch(error){
      this.drivenRows.length=0;
      console.warn('[builder] XY belt driver could not resolve its pulley contacts',error instanceof Error?error.message:error);
    }
    return this.drivenRows;
  }

  stateOrder(){ return this.api.reviewStateIds; }

  followsCarriers(){ return !!this.carriers; }

  private hide(){
    this.ribbon.visible=false;
    Object.values(this.endMarkers).forEach(marker=>{ marker.visible=false; });
  }

  apply(startState:string,endState:string,progress:number){
    if(this.failed){ this.hide(); return; }
    try{
      if(activeBuild()!==this.selectionBuild) this.resolveSelection();
      const selection=this.selection;
      if(!selection) return;
      const carriers=this.carriers?this.carriers.read(this.root,this.ribbon):NO_CARRIERS;
      const key=[selection.family,selection.variantKey,selection.widthMm,startState,endState,progress.toFixed(5)].join(':')+carrierKey(carriers);
      if(key===this.lastKey){ if(this.currentTarget) this.updateEndMarkers(this.currentTarget); return; }
      this.lastKey=key;
      if(carriers.size&&!this.contacts) this.contacts=this.resolveContacts(this.api.reviewPoseFor(selection.family,selection.variantKey,startState,endState,progress).path);
      const target=this.api.reviewPoseFor(selection.family,selection.variantKey,startState,endState,progress,carriers.size?carriers:undefined);
      this.currentTarget=target;
      renderAnimatedXYBelt(this.ribbon.geometry,this.teethMesh,target,selection.widthMm,this.planeShiftMm);
      this.updateEndMarkers(target);
    }catch(error){
      this.failed=true;
      this.hide();
      console.warn('[builder] XY belt driver failed; hiding the procedural belt',error instanceof Error?error.message:error);
    }
  }

  private sweptFrontPoint(target:XYBeltTarget):[number,number]|null{
    const samples=target.samples;
    for(let index=samples.length-1;index>=0;index--){
      const sample=at(samples,index);
      if(!sample.reserve&&sample.pathDistanceAlong!=null) return sample.point;
    }
    return null;
  }

  private tensionerPoint(target:XYBeltTarget):[number,number]|null{
    return target.activeNode?wrapApex(target.path,target.activeNode):null;
  }

  private updateEndMarkers(target:XYBeltTarget){
    const samples=target.samples;
    placeBeltEndMarker(this.endMarkers.start,samples.length?at(samples,0).point:null,this.planeShiftMm);
    placeBeltEndMarker(this.endMarkers.front,this.sweptFrontPoint(target),this.planeShiftMm);
    placeBeltEndMarker(this.endMarkers.node,this.tensionerPoint(target),this.planeShiftMm);
  }

  previewObject(){
    if(this.failed) return null;
    if(activeBuild()!==this.selectionBuild) this.resolveSelection();
    const selection=this.selection;
    if(!selection) return null;
    const pose=this.api.poseFor(selection.family,selection.variantKey,'start','start',0);
    const geometry=new THREE.BufferGeometry();
    geometry.setAttribute('position',new THREE.BufferAttribute(new Float32Array(this.capacity*RIBBON_STATION_FLOATS),3));
    geometry.setAttribute('normal',new THREE.BufferAttribute(new Float32Array(this.capacity*RIBBON_STATION_FLOATS),3));
    geometry.setAttribute('uv',new THREE.BufferAttribute(new Float32Array(this.capacity*RIBBON_STATION_UVS),2));
    geometry.setIndex(ribbonIndices(this.capacity));
    const body=(this.ribbon.material as THREE.Material).clone(), tooth=(this.teethMesh.material as THREE.Material).clone();
    const ribbon=new THREE.Mesh(geometry,body);
    const toothGeometry=this.teethMesh.geometry.clone();
    const teeth=new THREE.InstancedMesh(toothGeometry,tooth,this.toothCapacity);
    teeth.count=0;
    renderAnimatedXYBelt(geometry,teeth,pose,selection.widthMm,0);
    ribbon.add(teeth);
    return {object:ribbon,geometries:[geometry,toothGeometry],materials:[body,tooth]};
  }

  dispose(){
    this.root.parent?.remove(this.root);
    this.ribbon.geometry.dispose();
    (this.ribbon.material as THREE.Material).dispose();
    this.teethMesh.geometry.dispose();
    (this.teethMesh.material as THREE.Material).dispose();
    this.teethMesh.dispose();
  }
}

const PATH_BELT_RIBBON_CAPACITY=Math.ceil(PATH_BELT_MAX_LENGTH_MM/PATH_BELT_SAMPLE_SPACING_MM)+16;
const PATH_BELT_TOOTH_CAPACITY=Math.ceil(PATH_BELT_MAX_LENGTH_MM/PATH_BELT_TOOTH_PITCH_MM)+8;

function updatePathBeltTeeth(teethMesh:THREE.InstancedMesh,teeth:PathBeltTooth[],widthMm:number,centreZ:number,pose:PathBeltPose,teethSide:number){
    const toothMatrix=new THREE.Matrix4();
    if(teeth.length>teethMesh.instanceMatrix.count) throw new Error('Path belt tooth count exceeded the fixed instance capacity');
    const backing=GT2_PROFILE.backingDepthMm, depth=GT2_PROFILE.toothDepthMm;
    const tip=GT2_PROFILE.thicknessMm/2;
    const scale=new THREE.Vector3(1,1,widthMm/REFERENCE_BELT_WIDTH_MM);
    for(const tooth of teeth){
      const root=toothRootOffset(pose.samples,tooth.point,tooth.normal,tooth.materialDistance,backing-tip,i=>xyNormal(pose.samples,i,pose.geometry.path,0,teethSide));
      const centre=(tip+root)/2;
      const x=tooth.point[0]+tooth.normal[0]*centre;
      const y=tooth.point[1]+tooth.normal[1]*centre;
      toothMatrix.makeRotationZ(Math.atan2(tooth.normal[1],tooth.normal[0]));
      scale.x=(tip-root)/depth;
      toothMatrix.scale(scale);
      toothMatrix.setPosition(x,y,centreZ);
      teethMesh.setMatrixAt(tooth.index,toothMatrix);
    }
    teethMesh.count=teeth.length;
    teethMesh.instanceMatrix.needsUpdate=true;
}

const _carrierNow=new THREE.Vector3(), _carrierSeat=new THREE.Vector3();

function occurrenceSegment(segment:string){ return segment.trim().toLowerCase(); }
function segmentMatches(segment:string,wanted:string){
  const own=occurrenceSegment(segment);
  return /:\d+$/.test(wanted)?own===wanted:own.replace(/:\d+$/,'')===wanted;
}

export function carrierOccurrenceRoot(path:string|undefined,occurrence:string):string|null{
  if(!path) return null;
  const segments=path.split('+'), wanted=occurrence.split('+').map(occurrenceSegment);
  if(!wanted.length||wanted.some(segment=>!segment)) return null;
  for(let index=0;index+wanted.length<=segments.length;index++){
    if(wanted.every((segment,offset)=>segmentMatches(at(segments,index+offset),segment))) return segments.slice(0,index+wanted.length).join('+');
  }
  return null;
}

export function resolveCarrierEntries(name:string,occurrence:string,vi:number):BuilderRegistryEntry[]{
  const roots=new Map<string,BuilderRegistryEntry[]>();
  const last=occurrenceSegment(occurrence.split('+').pop()??'').replace(/:\d+$/,'');
  MODEL_STATE.registry?.forEach((entry,key)=>{
    const path=entry.path||entry.sourcePath;
    if(!path||!path.toLowerCase().includes(last)) return;
    if(entry.narrationOnly||entry.smartObject) return;
    if(!inVar(entry,vi)||!variantInBuild(key,vi)||!inBuild(key)) return;
    const root=carrierOccurrenceRoot(path,occurrence);
    if(root===null) return;
    const list=roots.get(root);
    if(list) list.push(entry); else roots.set(root,[entry]);
  });
  if(roots.size>1){
    const found=[...roots.keys()].sort();
    throw new Error(`Carrier ${name} names ${occurrence}, which matches ${found.length} occurrences (${found.join(', ')}): name it with the parent that tells them apart, as Parent+${occurrence}`);
  }
  return roots.values().next().value??[];
}

function median(values:number[]):number{
  if(!values.length) return 0;
  values.sort((a,b)=>a-b);
  const low=Math.floor((values.length-1)/2), high=Math.ceil((values.length-1)/2);
  return (at(values,low)+at(values,high))/2;
}

class CarrierReader {
  private cache:{registry:unknown;size:number;build:unknown;entries:Map<string,BuilderRegistryEntry[]>}|null=null;
  private readonly offsets=new Map<string,[number,number]>();
  private readonly occurrences:Record<string,string>;
  private readonly vi:number;

  constructor(occurrences:Record<string,string>,vi:number){
    this.occurrences=occurrences;
    this.vi=vi;
  }

  resolve():Map<string,BuilderRegistryEntry[]>{
    const registry=MODEL_STATE.registry;
    const size=registry?registry.size:0, build=activeBuild();
    const cached=this.cache;
    if(cached&&cached.registry===registry&&cached.size===size&&cached.build===build) return cached.entries;
    const entries=new Map<string,BuilderRegistryEntry[]>();
    Object.entries(this.occurrences).forEach(([name,occurrence])=>{ entries.set(name,resolveCarrierEntries(name,occurrence,this.vi)); });
    this.cache={registry,size,build,entries};
    return entries;
  }

  read(root:THREE.Object3D,ribbon:THREE.Object3D):ReadonlyMap<string,[number,number]>{
    this.offsets.clear();
    root.updateWorldMatrix(true,false);
    const ribbonSeat=ribbon.userData.seat as {x:number;y:number;z:number}|undefined;
    const ownX=ribbonSeat?ribbon.position.x-ribbonSeat.x:0, ownY=ribbonSeat?ribbon.position.y-ribbonSeat.y:0;
    const updated=new Set<THREE.Object3D>();
    this.resolve().forEach((entries,name)=>{
      const xs:number[]=[], ys:number[]=[];
      entries.forEach(entry=>entry.meshes.forEach(mesh=>{
        if(!mesh.visible||!mesh.parent) return;
        if(mesh.userData.cellVi!=null&&Number(mesh.userData.cellVi)!==this.vi) return;
        const seat=mesh.userData.seat as {x:number;y:number;z:number}|undefined;
        if(!seat) return;
        if(!updated.has(mesh.parent)){ mesh.parent.updateWorldMatrix(true,false); updated.add(mesh.parent); }
        _carrierNow.copy(mesh.position);
        _carrierSeat.set(seat.x,seat.y,seat.z);
        mesh.parent.localToWorld(_carrierNow);
        mesh.parent.localToWorld(_carrierSeat);
        root.worldToLocal(_carrierNow);
        root.worldToLocal(_carrierSeat);
        xs.push(_carrierNow.x-_carrierSeat.x-ownX);
        ys.push(_carrierNow.y-_carrierSeat.y-ownY);
      }));
      if(!xs.length) return;
      const dx=median(xs), dy=median(ys);
      if(Math.abs(dx)>1e-9||Math.abs(dy)>1e-9) this.offsets.set(name,[dx,dy]);
    });
    return this.offsets;
  }
}

const NO_CARRIERS:ReadonlyMap<string,[number,number]>=new Map();

function carrierKey(carriers:ReadonlyMap<string,[number,number]>):string{
  let key='';
  carriers.forEach((offset,name)=>{ key+=':'+name+'='+offset[0].toFixed(5)+','+offset[1].toFixed(5); });
  return key;
}

function passedMaterial(pose:PathBeltPose):Map<string,{travel:number;sweep:number}>{
  const out=new Map<string,{travel:number;sweep:number}>();
  let distance=0;
  pose.geometry.path.primitives.forEach(primitive=>{
    const arcStart=distance;
    distance+=primitive.length;
    if(!isToothedContact(primitive)) return;
    out.set(String(primitive.node),{travel:Math.max(0,pose.routeMm-arcStart),sweep:Number(primitive.sweep)||0});
  });
  return out;
}

class PathBeltInstance implements SmartObjectInstance {
  meshes:THREE.Mesh[];
  label?:string;
  placementAnchor:string|null=null;
  private readonly endMarkers:{start:THREE.Mesh;front:THREE.Mesh;node:THREE.Mesh};
  private readonly spec:PathBeltDescriptor;
  private readonly root:THREE.Group;
  private readonly ribbon:THREE.Mesh;
  private readonly teethMesh:THREE.InstancedMesh;
  private lastKey='';
  private currentPose:PathBeltPose|null=null;
  private failed=false;
  hasFailed(){ return this.failed; }
  private readonly vi:number;
  private readonly carried:boolean;
  private readonly carriers:CarrierReader|null;
  private restPose:PathBeltPose|null=null;
  private restKey='';
  private readonly placementMatrix=new THREE.Matrix4();
  private readonly spinAxis=new THREE.Vector3(0,0,1);
  private contacts:{registry:unknown;build:unknown;map:Map<string,string>}|null=null;
  private readonly drivenRows:SmartObjectDrivenRotation[]=[];

  constructor(descriptor:BeltDescriptor,vi:number,parent:THREE.Object3D){
    this.spec=validatePathBeltDescriptor(descriptor,'belt descriptor');
    this.vi=vi;
    this.carried=pathBeltFollowsCarriers(this.spec);
    this.carriers=this.carried?new CarrierReader(Object.fromEntries(Object.entries(this.spec.carriers??{}).map(([name,carrier])=>[name,carrier.occurrence])),vi):null;
    this.carriers?.resolve();
    if(typeof descriptor.label==='string'&&descriptor.label) this.label=descriptor.label;
    this.root=new THREE.Group();
    const base=descriptor.placement?.baseTransform;
    const baseMatrix=new THREE.Matrix4();
    if(Array.isArray(base)&&base.length===16) baseMatrix.fromArray(base);
    baseMatrix.decompose(this.root.position,this.root.quaternion,this.root.scale);
    this.placementMatrix.copy(baseMatrix);
    this.spinAxis.set(0,0,1).applyMatrix4(_beltRotation.extractRotation(baseMatrix)).normalize();
    parent.add(this.root);
    const positions=new Float32Array(PATH_BELT_RIBBON_CAPACITY*RIBBON_STATION_FLOATS);
    const normals=new Float32Array(PATH_BELT_RIBBON_CAPACITY*RIBBON_STATION_FLOATS);
    const uvs=new Float32Array(PATH_BELT_RIBBON_CAPACITY*RIBBON_STATION_UVS);
    const geometry=new THREE.BufferGeometry();
    geometry.setAttribute('position',new THREE.BufferAttribute(positions,3).setUsage(THREE.DynamicDrawUsage));
    geometry.setAttribute('normal',new THREE.BufferAttribute(normals,3).setUsage(THREE.DynamicDrawUsage));
    geometry.setAttribute('uv',new THREE.BufferAttribute(uvs,2).setUsage(THREE.DynamicDrawUsage));
    geometry.setIndex(ribbonIndices(PATH_BELT_RIBBON_CAPACITY));
    const materials=beltMaterials(descriptor);
    this.ribbon=new THREE.Mesh(geometry,materials.body);
    this.ribbon.frustumCulled=false;
    this.teethMesh=new THREE.InstancedMesh(
      toothGeometry(GT2_PROFILE.toothDepthMm,REFERENCE_BELT_WIDTH_MM),
      materials.tooth,
      PATH_BELT_TOOTH_CAPACITY
    );
    this.teethMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.teethMesh.frustumCulled=false;
    this.teethMesh.count=0;
    this.ribbon.add(this.teethMesh);
    this.root.add(this.ribbon);
    this.ribbon.userData.noFrame=true;
    this.endMarkers={start:beltEndMarker('start'),front:beltEndMarker('front'),node:beltEndMarker('node')};
    Object.values(this.endMarkers).forEach(marker=>this.root.add(marker));
    this.meshes=[this.ribbon,...Object.values(this.endMarkers)];
  }

  stateOrder(){ return Object.keys(this.spec.states); }

  followsCarriers(){ return this.carried; }

  drivenRotations():readonly SmartObjectDrivenRotation[]{
    this.drivenRows.length=0;
    const pose=this.currentPose, rest=this.restPose;
    if(this.failed||!this.carried||this.spec.topology!=='open'||!pose||!rest) return this.drivenRows;
    try{
      const registry=MODEL_STATE.registry, build=activeBuild();
      if(!this.contacts||this.contacts.registry!==registry||this.contacts.build!==build){
        this.contacts={registry,build,map:resolveToothedContacts(rest.geometry.path,this.placementMatrix,this.spinAxis,this.vi,this.spec.pulleyComponents,this.spec.plane.zMm)};
      }
      const contacts=this.contacts.map;
      if(!contacts.size) return this.drivenRows;
      const carried=passedMaterial(pose), seated=passedMaterial(rest);
      contacts.forEach((key,node)=>{
        const now=carried.get(node), before=seated.get(node);
        const travel=(now?.travel??0)-(before?.travel??0);
        const sweep=now?.sweep??before?.sweep??0;
        this.drivenRows.push({key,vi:this.vi,axis:this.spinAxis,angle:travel*PULLEY_RADIANS_PER_MM*Math.sign(sweep)});
      });
    }catch(error){
      this.drivenRows.length=0;
      console.warn('[builder] path belt driver could not resolve its pulley contacts',error instanceof Error?error.message:error);
    }
    return this.drivenRows;
  }

  solvedPose():PathBeltPose|null{ return this.currentPose; }

  private hide(){
    this.ribbon.visible=false;
    Object.values(this.endMarkers).forEach(marker=>{ marker.visible=false; });
  }

  apply(startState:string,endState:string,progress:number){
    if(this.failed){ this.hide(); return; }
    try{
      const carriers=this.carriers?this.carriers.read(this.root,this.ribbon):NO_CARRIERS;
      const key=[startState,endState,progress.toFixed(5)].join(':')+carrierKey(carriers);
      if(key===this.lastKey){ if(this.currentPose) this.updateEndMarkers(this.currentPose); return; }
      this.lastKey=key;
      const pose=pathBeltPose(this.spec,startState,endState,progress,carriers);
      this.currentPose=pose;
      const restKey=[startState,endState,progress.toFixed(5)].join(':');
      if(!carriers.size){ this.restPose=pose; this.restKey=restKey; }
      else if(restKey!==this.restKey){ this.restPose=pathBeltPose(this.spec,startState,endState,progress); this.restKey=restKey; }
      const centreZ=this.spec.plane.zMm, widthMm=this.spec.plane.widthMm;
      updateXYRibbon(this.ribbon.geometry,pose.samples,widthMm,centreZ,pose.geometry.path,0,this.spec.teethSide==='right'?-1:1);
      updatePathBeltTeeth(this.teethMesh,pathBeltTeeth(pose,this.spec),widthMm,centreZ,pose,this.spec.teethSide==='right'?-1:1);
      this.updateEndMarkers(pose);
    }catch(error){
      this.failed=true;
      this.hide();
      console.warn('[builder] path belt driver failed; hiding the belt',error instanceof Error?error.message:error);
    }
  }

  private updateEndMarkers(pose:PathBeltPose){
    const samples=pose.samples, z=this.spec.plane.zMm;
    placeBeltEndMarker(this.endMarkers.start,samples.length?at(samples,0).point:null,z);
    placeBeltEndMarker(this.endMarkers.front,this.spec.topology==='open'&&samples.length?at(samples,samples.length-1).point:null,z);
    let moving:string|null=null, most=0;
    for(const node of this.spec.nodes){
      const solved=pose.geometry.nodes.find(item=>item.id===node.id);
      if(!solved||node.radiusMm<=0) continue;
      const carried=pose.carried.get(node.id)??[0,0];
      const shift=Math.hypot(solved.center_mm[0]-carried[0]-node.centreMm[0],solved.center_mm[1]-carried[1]-node.centreMm[1]);
      if(shift>most){ most=shift; moving=node.id; }
    }
    placeBeltEndMarker(this.endMarkers.node,moving?wrapApex(pose.geometry.path,moving):null,z);
  }

  dispose(){
    this.root.parent?.remove(this.root);
    this.ribbon.geometry.dispose();
    (this.ribbon.material as THREE.Material).dispose();
    this.teethMesh.geometry.dispose();
    (this.teethMesh.material as THREE.Material).dispose();
    this.teethMesh.dispose();
  }
}

registerSmartObjectDriver('belt',{
  create(context:SmartObjectInstanceContext):SmartObjectInstance{
    const descriptor=beltDescriptor(context.record.descriptor);
    if(descriptor.model==='xy-belt') return new XYBeltInstance(descriptor,context.vi,context.parent);
    if(descriptor.model===PATH_BELT_MODEL) return new PathBeltInstance(descriptor,context.vi,context.parent);
    return new BeltInstance(descriptor,context.vi,context.parent);
  }
});
