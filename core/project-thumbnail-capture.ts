import * as THREE from 'three';
import { ST } from './state.js';
import { applyCanonicalConfigureState } from './configure-state.js';
import { applyLight } from './appearance.js';
import { paintRenderOverThumbnailBackdrop } from './thumb-backdrop.js';
import { createThumbCaptureTarget } from './thumb-target.js';
import { invalidate } from './instance.js';
import { projectPictureDir, useCam } from './camera-fit.js';
import { PROJECT_STATE } from './state-project.js';
import { PROJECT_TILE_COVER } from './constants.js';
import { applyReferenceFov } from './reference-frame.js';
import { at } from './checked.js';
import { showFrameLayer } from './frame-scene.js';

const TILE_CROP_ASPECT=4/3;
const THUMB_WIDTH=800;
const THUMB_HEIGHT=450;

class ProjectThumbnailBlankError extends Error {}

interface ThumbnailFit {
  fitSamples:(options:{asIs?:boolean})=>{pts:number[]};
  fitTo:(src:{pts:number[]}, dir:THREE.Vector3, margin?:number, options?:Record<string,unknown>)=>void;
  renderIsBlank?:(buffer:Uint8Array|Uint8ClampedArray, width:number, height:number)=>boolean;
}

function perspectiveCamera(camera: THREE.PerspectiveCamera | THREE.OrthographicCamera): THREE.PerspectiveCamera | null {
  return 'isPerspectiveCamera' in camera&&camera.isPerspectiveCamera===true?camera:null;
}

function samplePoints(samples:{pts?:unknown}):number[]{
  const raw=samples&&Array.isArray(samples.pts)?samples.pts as unknown[]:[];
  return raw.length&&Array.isArray(raw[0])?(raw as number[][]).flat():raw as number[];
}

function projectedBounds(pts:number[], camera:THREE.PerspectiveCamera){
  if(pts.length<3) return null;
  camera.updateMatrixWorld(true); camera.updateProjectionMatrix();
  let minX=Infinity, maxX=-Infinity, minY=Infinity, maxY=-Infinity; const v=new THREE.Vector3();
  for(let i=0;i+2<pts.length;i+=3){ v.set(at(pts,i),at(pts,i+1),at(pts,i+2)).project(camera); if(v.x<minX) minX=v.x; if(v.x>maxX) maxX=v.x; if(v.y<minY) minY=v.y; if(v.y>maxY) maxY=v.y; }
  if(!Number.isFinite(minX)||!Number.isFinite(minY)) return null;
  return {minX,maxX,minY,maxY, cx:(minX+maxX)/2, cy:(minY+maxY)/2, halfW:(maxX-minX)/2, halfH:(maxY-minY)/2};
}

function frameProjectedSamples(samples:{pts?:unknown}, camera:THREE.Camera, controls:{target:THREE.Vector3;update():void}, cover:number){
  const pts=samplePoints(samples);
  const perspective=perspectiveCamera(camera as THREE.PerspectiveCamera|THREE.OrthographicCamera);
  if(!perspective||pts.length<3) return;
  for(let pass=0;pass<2;pass++){
    const bounds=projectedBounds(pts, perspective);
    if(!bounds) return;
    const dist=perspective.position.distanceTo(controls.target);
    const halfH=dist*Math.tan(THREE.MathUtils.degToRad(perspective.fov)/2), halfW=halfH*perspective.aspect;
    const right=new THREE.Vector3().setFromMatrixColumn(perspective.matrixWorld,0).normalize();
    const up=new THREE.Vector3().setFromMatrixColumn(perspective.matrixWorld,1).normalize();
    const shift=right.clone().multiplyScalar(bounds.cx*halfW).add(up.clone().multiplyScalar(bounds.cy*halfH));
    perspective.position.add(shift); controls.target.add(shift);
    const binding=Math.max(bounds.halfW, bounds.halfH);
    if(binding>1e-6&&cover>0){
      const back=perspective.position.clone().sub(controls.target).normalize(), scale=binding/cover;
      if(Number.isFinite(scale)&&scale>0) perspective.position.copy(controls.target).addScaledVector(back, dist*scale);
    }
    controls.update();
  }
}

export function renderProjectThumbnail(fit:ThumbnailFit):string{
  if(!ST.renderer || !ST.scene || !ST.camera || !ST.controls) throw new Error('3D view is not ready');
  useCam(ST.cameraP);
  const renderer=ST.renderer, camera=ST.camera, controls=ST.controls;
  const canvas=document.createElement('canvas'); canvas.width=THUMB_WIDTH; canvas.height=THUMB_HEIGHT;
  const foreground=document.createElement('canvas'); foreground.width=THUMB_WIDTH; foreground.height=THUMB_HEIGHT;
  const ctx=canvas.getContext('2d'), foregroundCtx=foreground.getContext('2d');
  if(!ctx || !foregroundCtx) throw new Error('thumbnail canvas is unavailable');
  const target=createThumbCaptureTarget(renderer, THUMB_WIDTH, THUMB_HEIGHT);

  const oldTarget=renderer.getRenderTarget();
  const oldClear=new THREE.Color(); renderer.getClearColor(oldClear);
  const oldAlpha=renderer.getClearAlpha();
  const oldFitAspect=ST.fitAspect;
  const oldPosition=camera.position.clone(), oldUp=camera.up.clone(), oldTargetPosition=controls.target.clone();
  const perspective=perspectiveCamera(camera);
  const oldAspect=perspective?perspective.aspect:null, oldFov=perspective?perspective.fov:null;
  const oldView=perspective&&perspective.view?Object.assign({},perspective.view):null;
  const restoreLayers=showFrameLayer(camera);
  try{
    ST.fitAspect=THUMB_WIDTH/THUMB_HEIGHT;
    if(perspective){
      if(perspective.clearViewOffset) perspective.clearViewOffset();
      perspective.aspect=THUMB_WIDTH/THUMB_HEIGHT;
      applyReferenceFov(perspective, THUMB_WIDTH/THUMB_HEIGHT);
      perspective.updateProjectionMatrix();
    }
    renderer.setClearColor(0x000000, 0);
    applyCanonicalConfigureState({baseline:true});
    ST.spreadRoot.updateMatrixWorld(true);
    const samples=fit.fitSamples({asIs:true});
    if(!samples.pts.length) throw new ProjectThumbnailBlankError('project thumbnail capture skipped: nothing is visible to frame in this build');
    ST.fitAspect=TILE_CROP_ASPECT;
    if(perspective){ perspective.aspect=TILE_CROP_ASPECT; perspective.updateProjectionMatrix(); }
    fit.fitTo(samples, projectPictureDir(String(PROJECT_STATE.projKey||'')), 1, {cover:PROJECT_TILE_COVER, normalized:false});
    frameProjectedSamples(samples, perspective||camera, controls, PROJECT_TILE_COVER);
    ST.fitAspect=THUMB_WIDTH/THUMB_HEIGHT;
    if(perspective){ perspective.aspect=THUMB_WIDTH/THUMB_HEIGHT; perspective.updateProjectionMatrix(); }
    applyLight();
    const buffer=target.capture(ST.scene, camera);
    if(fit.renderIsBlank&&fit.renderIsBlank(buffer, THUMB_WIDTH, THUMB_HEIGHT)) throw new ProjectThumbnailBlankError('project thumbnail capture produced an empty frame');
    paintRenderOverThumbnailBackdrop(ctx, foregroundCtx, buffer, THUMB_WIDTH, THUMB_HEIGHT);
    return canvas.toDataURL('image/jpeg', 0.88);
  } finally {
    renderer.setRenderTarget(oldTarget);
    renderer.setClearColor(oldClear, oldAlpha);
    restoreLayers();
    ST.fitAspect=oldFitAspect;
    camera.position.copy(oldPosition);
    camera.up.copy(oldUp);
    controls.target.copy(oldTargetPosition);
    if(perspective&&oldAspect!=null){
      perspective.aspect=oldAspect;
      if(oldFov!=null) perspective.fov=oldFov;
      if(oldView&&oldView.enabled&&perspective.setViewOffset) perspective.setViewOffset(oldView.fullWidth, oldView.fullHeight, oldView.offsetX, oldView.offsetY, oldView.width, oldView.height);
      else if(perspective.clearViewOffset) perspective.clearViewOffset();
      perspective.updateProjectionMatrix();
    }
    controls.update();
    applyLight();
    target.dispose();
    invalidate(2);
  }
}
