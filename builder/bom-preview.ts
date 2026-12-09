import * as THREE from 'three';
import { ST } from '../core/state.js';
import { MODEL_STATE } from '../core/state-model.js';
import { SURFACES_STATE } from '../core/state-surfaces.js';
import { projectLease } from '../core/state-project.js';
import { createThumbCaptureTarget } from '../core/thumb-target.js';
import { effectiveMatrixMm } from '../core/placement.js';
import { configureIso } from '../core/camera-fit.js';
import { setPartHighlight } from '../core/appearance.js';
import { meshOpacity, occurrenceRegistryKey } from '../core/util.js';
import { builderPixelRatio } from '../core/scene.js';
import { bomPreviewOrientation } from './bom-preview-motion.js';
import type { ThumbCaptureTarget } from '../core/thumb-target.js';
import type { Lease } from '../core/state-lease.js';
import type { BuilderRegistryEntry } from '../core/state.js';

const CSS_SIZE=128;
const FRAME_MS=1000/30;
const MAX_STEP_MS=100;
const FOV=24;
const COVER=0.9;
const ASPECT=4/3;
const RIG=['keyLight','fillLight','rimLight','bounceLight'] as const;
const PREVIEW_LIGHT={keyLight:1.2, fillLight:0.4, rimLight:1, bounceLight:0.25} as const;
const PREVIEW_ENVIRONMENT=0.4;
const KEY_VIEW_DIRECTION=new THREE.Vector3(-0.55,0.75,0.45).normalize();

interface PreviewRig { scene:THREE.Scene; camera:THREE.PerspectiveCamera; lights:THREE.DirectionalLight[] }
let rig:PreviewRig|null=null;

function previewRig():PreviewRig{
  if(rig) return rig;
  const scene=new THREE.Scene();
  const camera=new THREE.PerspectiveCamera(FOV,1,0.1,1000);
  const lights=RIG.map(()=>{
    const light=new THREE.DirectionalLight(0xffffff,0);
    scene.add(light);
    scene.add(light.target);
    return light;
  });
  rig={scene,camera,lights};
  return rig;
}

interface Slot {
  canvas:HTMLCanvasElement;
  ctx:CanvasRenderingContext2D;
  renderer:THREE.WebGLRenderer;
  holder:THREE.Group;
  materials:THREE.Material[];
  geometries:THREE.BufferGeometry[];
  instanced:THREE.InstancedMesh[];
  target:ThumbCaptureTarget|null;
  image:ImageData|null;
  size:number;
  elapsed:number;
  last:number;
  raf:number;
  visible:boolean;
  lease:Lease;
  registry:unknown;
  observer:IntersectionObserver|null;
  motion:MediaQueryList|null;
  shown:()=>boolean;
  onVisibility:()=>void;
  onMotion:()=>void;
}
let slot:Slot|null=null;

const _pivotInverse=new THREE.Matrix4();

function assembledPose(entry:BuilderRegistryEntry, mesh:THREE.Mesh, out:THREE.Matrix4):THREE.Matrix4{
  try{
    return out.fromArray(effectiveMatrixMm(entry)).transpose();
  }catch{
    ST.pivot.updateWorldMatrix(true,false);
    mesh.updateWorldMatrix(true,false);
    return out.copy(_pivotInverse.copy(ST.pivot.matrixWorld).invert()).multiply(mesh.matrixWorld);
  }
}

interface Bodies { holder:THREE.Group; materials:THREE.Material[]; geometries:THREE.BufferGeometry[]; instanced:THREE.InstancedMesh[]; radius:number }

function disposeOwned(materials:readonly THREE.Material[], geometries:readonly THREE.BufferGeometry[], instanced:readonly THREE.InstancedMesh[]):void{
  materials.forEach(material=>{ material.dispose(); });
  geometries.forEach(geometry=>{ geometry.dispose(); });
  instanced.forEach(mesh=>{ mesh.dispose(); });
}

function heldBodies(holder:THREE.Group, pivot:THREE.Group, materials:THREE.Material[], geometries:THREE.BufferGeometry[], instanced:THREE.InstancedMesh[]=[]):Bodies|null{
  const dispose=():null=>{ disposeOwned(materials, geometries, instanced); return null; };
  if(!pivot.children.length) return dispose();
  holder.updateMatrixWorld(true);
  const box=new THREE.Box3().setFromObject(pivot);
  if(box.isEmpty()) return dispose();
  pivot.position.copy(box.getCenter(new THREE.Vector3())).negate();
  const radius=box.getSize(new THREE.Vector3()).length()/2;
  if(!(radius>0)) return dispose();
  return {holder,materials,geometries,instanced,radius};
}

function buildSmartBodies(key:string):Bodies|null{
  const entry=MODEL_STATE.registry.get(key);
  const instance=entry&&!entry.narrationOnly&&entry.smartObject
    ? [...entry.smartObject.instances.values()].find(candidate=>typeof candidate.previewObject==='function')
    : undefined;
  const made=instance?.previewObject?.();
  if(!made) return null;
  const holder=new THREE.Group(), pivot=new THREE.Group();
  pivot.rotation.x=-Math.PI/2;
  holder.add(pivot);
  pivot.add(made.object);
  const instanced:THREE.InstancedMesh[]=[];
  made.object.traverse(child=>{ if(child instanceof THREE.InstancedMesh) instanced.push(child as THREE.InstancedMesh); });
  return heldBodies(holder, pivot, made.materials, made.geometries, instanced);
}

function buildBodies(occurrenceIds:readonly string[]):Bodies|null{
  const holder=new THREE.Group(), pivot=new THREE.Group();
  pivot.rotation.x=-Math.PI/2;
  holder.add(pivot);
  const materials:THREE.Material[]=[];
  const restMaterial=(source:THREE.Material):THREE.Material=>{
    const material=source.clone();
    if(material instanceof THREE.MeshStandardMaterial) setPartHighlight(material, 0);
    materials.push(material);
    return material;
  };
  const rest=(material:THREE.Material|THREE.Material[]):THREE.Material|THREE.Material[]=>
    Array.isArray(material)?material.map(restMaterial):restMaterial(material);
  const pose=new THREE.Matrix4();
  for(const raw of occurrenceIds){
    const entry=MODEL_STATE.registry.get(String(raw||''))||MODEL_STATE.registry.get(occurrenceRegistryKey(String(raw||'').replace(/^occ\|/,'')));
    const first=entry&&!entry.narrationOnly?entry.meshes[0]:undefined;
    if(!entry||!first) continue;
    const cell=first.userData.cellVi;
    assembledPose(entry, first, pose);
    for(const source of entry.meshes){
      if(source.userData.cellVi!==cell) continue;
      const mesh=new THREE.Mesh(source.geometry, rest(source.material));
      pose.decompose(mesh.position, mesh.quaternion, mesh.scale);
      mesh.userData.faceAppearanceOverlays=(source.userData.faceAppearanceOverlays||[]).map(overlay=>{
        const copy=new THREE.Mesh(overlay.geometry, rest(overlay.material));
        copy.position.copy(overlay.position);
        copy.quaternion.copy(overlay.quaternion);
        copy.scale.copy(overlay.scale);
        copy.renderOrder=overlay.renderOrder;
        mesh.add(copy);
        return copy;
      });
      meshOpacity(mesh,1);
      pivot.add(mesh);
    }
  }
  return heldBodies(holder, pivot, materials, []);
}

function frameCamera(camera:THREE.PerspectiveCamera, radius:number):void{
  const direction=configureIso().clone().normalize();
  const distance=radius/Math.sin(THREE.MathUtils.degToRad(FOV/2))/COVER;
  camera.fov=FOV;
  camera.aspect=ASPECT;
  camera.near=Math.max(distance-radius*1.5, distance*0.01);
  camera.far=distance+radius*1.5;
  camera.up.set(0,1,0);
  camera.position.copy(direction).multiplyScalar(distance);
  camera.lookAt(0,0,0);
  camera.updateProjectionMatrix();
  camera.updateMatrixWorld(true);
}

const _toView=new THREE.Quaternion(), _direction=new THREE.Vector3(), _environment=new THREE.Quaternion();

function syncRig(r:PreviewRig):void{
  _toView.copy(ST.camera.quaternion).invert();
  RIG.forEach((name,index)=>{
    const light=r.lights[index], source=ST[name];
    if(!light) return;
    if(!source){ light.intensity=0; return; }
    if(name==='keyLight') _direction.copy(KEY_VIEW_DIRECTION).applyQuaternion(r.camera.quaternion);
    else{
      _direction.subVectors(source.position, source.target.position);
      if(_direction.lengthSq()<1e-12) _direction.set(0,1,0);
      _direction.normalize().applyQuaternion(_toView).applyQuaternion(r.camera.quaternion);
    }
    light.position.copy(_direction).multiplyScalar(100);
    light.color.copy(source.color);
    light.intensity=source.intensity*PREVIEW_LIGHT[name];
  });
  r.scene.environment=ST.scene.environment;
  r.scene.environmentIntensity=ST.scene.environmentIntensity*PREVIEW_ENVIRONMENT;
  _environment.copy(r.camera.quaternion);
  if(ST.envSign<0) _environment.invert();
  r.scene.environmentRotation.setFromQuaternion(_environment);
}

function ensureTarget(s:Slot):void{
  const size=Math.max(32, Math.round((s.canvas.clientWidth||CSS_SIZE)*builderPixelRatio()));
  if(s.target&&s.size===size) return;
  const height=Math.max(24, Math.round(size/ASPECT));
  s.target?.dispose();
  s.target=createThumbCaptureTarget(s.renderer, size, height);
  s.size=size;
  s.canvas.width=size;
  s.canvas.height=height;
  s.image=s.ctx.createImageData(size,height);
}

const _clear=new THREE.Color();

function capture(target:ThumbCaptureTarget, r:PreviewRig, renderer:THREE.WebGLRenderer):Uint8Array{
  renderer.getClearColor(_clear);
  const alpha=renderer.getClearAlpha();
  renderer.setClearColor(0x000000,0);
  try{ return target.capture(r.scene, r.camera); }
  finally{ renderer.setClearColor(_clear, alpha); }
}

function draw(s:Slot):void{
  ensureTarget(s);
  const target=s.target, image=s.image;
  if(!target||!image) return;
  const r=previewRig();
  bomPreviewOrientation(s.elapsed, s.holder.quaternion);
  syncRig(r);
  const pixels=capture(target, r, s.renderer);
  // The readback is bottom-up (WebGL row order) and the canvas is top-down.
  const row=target.width*4, rows=target.height, data=image.data;
  for(let y=0;y<rows;y++) data.set(pixels.subarray((rows-1-y)*row,(rows-y)*row), y*row);
  s.ctx.putImageData(image,0,0);
}

const reducedMotion=(s:Slot):boolean=>!!s.motion&&s.motion.matches;

function alive(s:Slot):boolean{
  return slot===s&&s.canvas.isConnected&&s.lease.current()&&s.renderer===ST.renderer&&s.registry===MODEL_STATE.registry;
}

function running(s:Slot):boolean{
  return s.visible&&document.visibilityState==='visible'&&!reducedMotion(s)&&s.shown();
}

function schedule(s:Slot):void{
  if(!s.raf) s.raf=requestAnimationFrame(now=>{ tick(s,now); });
}

function tick(s:Slot, now:number):void{
  s.raf=0;
  if(slot!==s) return;
  if(!alive(s)){ closeBomPreview(); return; }
  if(!running(s)){ s.last=0; return; }
  if(s.last&&now-s.last<FRAME_MS){ schedule(s); return; }
  const step=s.last?Math.min(now-s.last,MAX_STEP_MS):0;
  s.last=now;
  s.elapsed+=step;
  try{ draw(s); }
  catch(error){ fail(s,error); return; }
  schedule(s);
}

function wake(s:Slot):void{
  if(alive(s)&&running(s)) schedule(s);
}

function fail(s:Slot, error:unknown):void{
  console.warn('[bom preview]', error);
  const box=s.canvas.parentElement;
  if(slot===s) closeBomPreview();
  if(box) box.hidden=true;
}

export function openBomPreview(canvas:HTMLCanvasElement, occurrenceIds:readonly string[], shown:()=>boolean=()=>!!SURFACES_STATE.delivOn):boolean{
  closeBomPreview();
  const renderer=ST.renderer;
  if(!renderer||!ST.scene||!ST.camera||!occurrenceIds.length) return false;
  const ctx=canvas.getContext('2d');
  if(!ctx) return false;
  let bodies:Bodies|null=null;
  const smartKey=occurrenceIds.length===1&&MODEL_STATE.registry.get(String(occurrenceIds[0]))?.smartObject ? String(occurrenceIds[0]) : '';
  try{ bodies=smartKey?buildSmartBodies(smartKey):buildBodies(occurrenceIds); }
  catch(error){ console.warn('[bom preview]', error); bodies=null; }
  if(!bodies) return false;
  const r=previewRig();
  r.scene.add(bodies.holder);
  frameCamera(r.camera, bodies.radius);
  let motion:MediaQueryList|null=null;
  try{ motion=typeof matchMedia==='function'?matchMedia('(prefers-reduced-motion: reduce)'):null; }catch{ motion=null; }
  const s:Slot={
    canvas, ctx, renderer, holder:bodies.holder, materials:bodies.materials, geometries:bodies.geometries, instanced:bodies.instanced,
    target:null, image:null, size:0, elapsed:0, last:0, raf:0,
    visible:true, lease:projectLease(), registry:MODEL_STATE.registry,
    observer:null, motion, shown,
    onVisibility:()=>{ if(document.visibilityState==='visible') wake(s); },
    onMotion:()=>{ wake(s); },
  };
  slot=s;
  if(typeof IntersectionObserver==='function'){
    s.observer=new IntersectionObserver(entries=>{
      const last=entries[entries.length-1];
      if(!last||slot!==s) return;
      s.visible=last.isIntersecting;
      if(s.visible) wake(s);
      else if(!s.shown()) closeBomPreview();
    },{threshold:0});
    s.observer.observe(canvas);
  }
  document.addEventListener('visibilitychange', s.onVisibility);
  if(motion) motion.addEventListener('change', s.onMotion);
  try{ draw(s); }
  catch(error){ fail(s,error); return false; }
  wake(s);
  return true;
}

export function closeBomPreview():void{
  const s=slot;
  if(!s) return;
  slot=null;
  if(s.raf) cancelAnimationFrame(s.raf);
  s.raf=0;
  if(s.observer) s.observer.disconnect();
  document.removeEventListener('visibilitychange', s.onVisibility);
  if(s.motion) s.motion.removeEventListener('change', s.onMotion);
  s.holder.removeFromParent();
  disposeOwned(s.materials, s.geometries, s.instanced);
  if(s.target) s.target.dispose();
}
