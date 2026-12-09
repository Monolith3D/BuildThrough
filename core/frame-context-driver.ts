import * as THREE from 'three';
import { ST } from './state.js';
import { CONFIGURATION_STATE } from './state-configuration.js';
import { MATRIX_STATE } from './state-matrix.js';
import { registerSmartObjectDriver } from './smart-objects.js';
import { sequenceSmartObjects } from './stage-timeline.js';
import type { TimelineSequence } from './stage-timeline.js';
import type { SmartObjectInstance, SmartObjectInstanceContext } from './smart-objects.js';
import { activeBuild } from './sequence.js';
import { effectiveDimensionValues } from './dimensions.js';
import { FRAME_CONTEXT_KIND, FRAME_CONTEXT_SUBJECT_COLOR, frameContextInputFor, frameContextParts, frameContextProfiles, frameContextSpecProblems } from './frame-context.js';
import type { FrameContextPart, FrameContextSpec } from './frame-context.js';
import { extrusionMesh, panelMesh, panelWindowMesh, railMesh } from './frame-geometry.js';
import type { MeshData } from './frame-geometry.js';
import { frameFinish, frameSection, loadFrameSections } from './frame-scene.js';
import { EXTRUSION_BODY_FINISH, EXTRUSION_CUT_END_FINISH } from './generated-members.js';

const SUBJECT=new THREE.Color(FRAME_CONTEXT_SUBJECT_COLOR);
const SLOT={body:0,cutEnd:1,steel:2,sheet:3,clear:4} as const;
function slotMaterials():THREE.MeshStandardMaterial[]{
  const body=frameFinish('body'), cutEnd=frameFinish('cutEnd');
  body.name=EXTRUSION_BODY_FINISH; cutEnd.name=EXTRUSION_CUT_END_FINISH;
  return [body,cutEnd,frameFinish('steel'),frameFinish('sheet'),frameFinish('clear')];
}
function slotsOf(part:FrameContextPart):[number,number]{
  if(part.rail) return [SLOT.steel,SLOT.steel];
  if(part.profile) return [SLOT.body,SLOT.cutEnd];
  const plate=part.kind==='door-panel'?SLOT.clear:SLOT.sheet;
  return [plate,plate];
}

function partData(part:FrameContextPart):MeshData|null{
  if(part.profile){ const section=frameSection(part.profile); return section?extrusionMesh(section,part.lengthMm):null; }
  if(part.rail){
    const section=frameSection(part.rail.profile);
    return section?railMesh({section,lengthMm:part.lengthMm,holes:{zMm:part.rail.holes,throughDiaMm:part.rail.throughDiaMm,counterboreDiaMm:part.rail.counterboreDiaMm,counterboreDepthMm:part.rail.counterboreDepthMm,leadInChamferMm:part.rail.leadInChamferMm}}):null;
  }
  if(part.panel) return part.window?panelWindowMesh(part.panel,part.window):panelMesh(part.panel);
  return null;
}

interface Merged { positions:number[];normals:number[];indices:number[];groups:{start:number;count:number;slot:number}[] }
function place(into:Merged,data:MeshData,matrix:readonly number[],slots:readonly number[]):void{
  const m=new THREE.Matrix4().fromArray(matrix), n=new THREE.Matrix3().getNormalMatrix(m);
  const base=into.positions.length/3, p=new THREE.Vector3(), q=new THREE.Vector3();
  for(let i=0;i<data.positions.length;i+=3){
    p.set(data.positions[i] as number,data.positions[i+1] as number,data.positions[i+2] as number).applyMatrix4(m);
    q.set(data.normals[i] as number,data.normals[i+1] as number,data.normals[i+2] as number).applyMatrix3(n).normalize();
    into.positions.push(p.x,p.y,p.z); into.normals.push(q.x,q.y,q.z);
  }
  data.groups.forEach((group,g)=>{
    into.groups.push({start:into.indices.length,count:group.count,slot:slots[g]??slots[0]??0});
    for(let k=group.start;k<group.start+group.count;k++) into.indices.push(base+(data.indices[k] as number));
  });
}
function bufferOf(merged:Merged,withGroups:boolean):THREE.BufferGeometry{
  const geometry=new THREE.BufferGeometry();
  geometry.setAttribute('position',new THREE.Float32BufferAttribute(merged.positions,3));
  geometry.setAttribute('normal',new THREE.Float32BufferAttribute(merged.normals,3));
  geometry.setIndex(merged.indices);
  if(withGroups) merged.groups.forEach(group=>geometry.addGroup(group.start,group.count,group.slot));
  geometry.computeBoundingBox(); geometry.computeBoundingSphere();
  return geometry;
}

function hostBuild():{config:Record<string,string>;size:Record<string,number>}{
  const config={...(CONFIGURATION_STATE.treeCfg||{}),...(activeBuild()?.config||{})} as Record<string,string>;
  return {config,size:effectiveDimensionValues(MATRIX_STATE.MAT,CONFIGURATION_STATE.cfgSize,config)};
}

let readyHook:(()=>void)|null=null, readyQueued=false;
export function setFrameContextHooks(hooks:{ready?:(()=>void)|null}):void{ if(hooks.ready!==undefined) readyHook=hooks.ready; }
function announceReady():void{
  ST.needsRender=Math.max(Number(ST.needsRender)||0,2);
  if(readyQueued) return;
  readyQueued=true;
  queueMicrotask(()=>{ readyQueued=false; readyHook?.(); });
}

export async function prepareFrameContexts(seq:TimelineSequence|null|undefined):Promise<void>{
  if(!sequenceSmartObjects(seq).some(({record})=>record.kind===FRAME_CONTEXT_KIND)) return;
  try{ await loadFrameSections(true); }
  catch(error:unknown){ console.warn('[frame context] the frame sections could not be loaded; a context is drawn when they are',error); }
}

function createInstance(context:SmartObjectInstanceContext):SmartObjectInstance|null{
  const spec=(context.record as {context?:unknown}).context;
  const problems=frameContextSpecProblems(spec);
  if(problems.length){ console.warn('[frame context] '+context.record.id+' is not drawn: '+problems.join('; ')); return null; }
  const owned=spec as FrameContextSpec;
  const materials=slotMaterials();
  const mesh=new THREE.Mesh(new THREE.BufferGeometry(),materials);
  mesh.castShadow=true; mesh.receiveShadow=true;
  const highlight=new THREE.MeshBasicMaterial({color:FRAME_CONTEXT_SUBJECT_COLOR,side:THREE.DoubleSide,depthWrite:false,toneMapped:false,polygonOffset:true,polygonOffsetFactor:-2,polygonOffsetUnits:-2});
  const overlay=new THREE.Mesh(new THREE.BufferGeometry(),highlight);
  overlay.name='Frame context subject'; overlay.renderOrder=20; overlay.userData.faceHighlightOverlay=true; overlay.visible=false;
  mesh.add(overlay);
  let built='', state=context.record.initialState, asking='', failed='';
  overlay.visible=state==='subject';
  const draw=():void=>{
    const {config,size}=hostBuild();
    const input=frameContextInputFor(owned,config);
    const key=JSON.stringify([input,size['build_x'],size['build_y']]);
    if(key===built) return;
    const merged:Merged={positions:[],normals:[],indices:[],groups:[]}, subject:Merged={positions:[],normals:[],indices:[],groups:[]};
    if(input){
      let parts:FrameContextPart[];
      try{ parts=frameContextParts({...input,build_x:Number(size['build_x']??250),build_y:Number(size['build_y']??250)},owned).parts; }
      catch(error:unknown){
        console.warn('[frame context] '+context.record.id+' cannot be drawn for this build',error);
        mesh.geometry.dispose(); mesh.geometry=bufferOf(merged,true);
        overlay.geometry.dispose(); overlay.geometry=bufferOf(subject,false);
        built=key;
        return;
      }
      const missing=frameContextProfiles(parts).filter(id=>!frameSection(id));
      if(missing.length){
        if(asking===key||failed===key) return;
        asking=key;
        loadFrameSections(true).then(()=>{
          asking='';
          draw();
          if(built===key) announceReady();
        },(error:unknown)=>{
          asking=''; failed=key;
          console.warn('[frame context] the frame sections could not be loaded',error);
        });
        return;
      }
      for(const part of parts){
        const data=partData(part);
        if(!data) continue;
        place(merged,data,part.matrix,slotsOf(part));
        if(part.subject) place(subject,data,part.matrix,[0,0]);
      }
    }
    mesh.geometry.dispose(); mesh.geometry=bufferOf(merged,true);
    overlay.geometry.dispose(); overlay.geometry=bufferOf(subject,false);
    built=key;
  };
  draw();
  return {
    meshes:[mesh],label:'Printer frame',placementAnchor:null,
    apply(startState,endState,progress){
      draw();
      const now=progress>=0.5?endState:startState;
      if(now!==state){ state=now; overlay.visible=now==='subject'; }
      highlight.color.copy(SUBJECT);
    },
    dispose(){ mesh.geometry.dispose(); overlay.geometry.dispose(); materials.forEach(material=>material.dispose()); highlight.dispose(); },
  };
}

registerSmartObjectDriver(FRAME_CONTEXT_KIND,{create:createInstance});
