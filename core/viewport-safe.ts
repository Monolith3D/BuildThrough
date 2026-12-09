import * as THREE from 'three';
import { applyReferenceFov, referenceFovDegrees } from './reference-frame.js';
import { ST } from './state.js';
import { SURFACES_STATE } from './state-surfaces.js';
import { islandBox, publishSceneRect, sceneAreaActive, sceneRectFromFrame, scrimFadeEdge, type SceneRect } from './viewport.js';

export interface SafeViewport { W:number;H:number;sx:number;sy:number;sw:number;sh:number;cx:number;cy:number }

const BAND_COVERAGE=0.6;
const MIN_SAFE=0.3;
const CHROME_SELECTORS='.play,#pvCap,#pvTop,.bartop,.builder-page-top,#orientBar,#orTop';
const ISLAND_SELECTORS='#pvIsland,#cfgBar,#introCol';

let _frame:SafeViewport|null=null;
let _signature='';
const _size=new THREE.Vector2();

function isVisible(el:Element){
  const style=getComputedStyle(el);
  return style.display!=='none'&&style.visibility!=='hidden'&&Number(style.opacity||'1')>0.01;
}

function measure():SafeViewport|null{
  const canvas=ST.canvas;
  if(!canvas||typeof document==='undefined'||typeof getComputedStyle!=='function') return null;
  if(!SURFACES_STATE.configOn&&!document.body) return null;
  const rect=canvas.getBoundingClientRect(), W=rect.width, H=rect.height;
  if(!(W>1&&H>1)) return null;
  let top=0, bottom=H, left=0, right=W;
  const selectors=sceneAreaActive() ? CHROME_SELECTORS : CHROME_SELECTORS+','+ISLAND_SELECTORS;
  document.querySelectorAll(selectors).forEach(el=>{
    if(el===canvas||!isVisible(el)) return;
    const r=el.getBoundingClientRect();
    if(!(r.width>0&&r.height>0)) return;
    const x0=r.left-rect.left, y0=r.top-rect.top, x1=x0+r.width, y1=y0+r.height;
    if(x1<=0||y1<=0||x0>=W||y0>=H) return;
    const coverX=Math.min(x1,W)-Math.max(x0,0), coverY=Math.min(y1,H)-Math.max(y0,0);
    if(coverX>=W*BAND_COVERAGE){
      if((y0+y1)/2<H/2) top=Math.max(top, Math.min(y1,H));
      else bottom=Math.min(bottom, Math.max(y0,0));
    } else if(coverY>=H*BAND_COVERAGE){
      if((x0+x1)/2<W/2) left=Math.max(left, Math.min(x1,W));
      else right=Math.min(right, Math.max(x0,0));
    }
  });
  const fade=scrimFadeEdge(rect);
  if(fade?.side==='right') right=Math.min(right, fade.at);
  else if(fade?.side==='bottom') bottom=Math.min(bottom, fade.at);
  const relieve=(near:number, far:number, size:number)=>{
    const span=far-near, floor=size*MIN_SAFE;
    if(span>=floor) return [near,far] as const;
    const excess=floor-span, before=near, after=size-far, total=before+after;
    if(total<=0) return [0,size] as const;
    return [near-excess*(before/total), far+excess*(after/total)] as const;
  };
  [top,bottom]=relieve(top,bottom,H);
  [left,right]=relieve(left,right,W);
  const sw=right-left, sh=bottom-top;
  if(!(sw>1&&sh>1)) return null;
  if(sw>=W-1&&sh>=H-1) return null;
  const cx=left+sw/2, cy=top+sh/2;
  return {W,H,sx:left,sy:top,sw,sh,cx,cy};
}

function signatureOf(frame:SafeViewport|null){
  return frame ? [frame.W,frame.H,frame.sx,frame.sy,frame.sw,frame.sh].map(v=>Math.round(v/4)*4).join(':') : 'full';
}

export function compositionFrame():SafeViewport|null{ return _frame; }

function pointerSceneRect(frame:SafeViewport|null):SceneRect|null{
  if(!frame||typeof document==='undefined'||typeof (document as {querySelector?:unknown}).querySelector!=='function') return null;
  if(!islandBox()) return null;
  const stage=document.querySelector('.stage'), canvas=ST.canvas;
  if(!stage||!canvas||typeof stage.getBoundingClientRect!=='function') return null;
  return sceneRectFromFrame(frame, canvas.getBoundingClientRect(), stage.getBoundingClientRect());
}

export function refreshViewComposition():boolean{
  const next=measure(), signature=signatureOf(next);
  if(!sceneAreaActive()) publishSceneRect(pointerSceneRect(next));
  if(signature===_signature) return false;
  _frame=next; _signature=signature;
  return true;
}

export function applyViewComposition(camera:THREE.Camera|null|undefined){
  if(camera instanceof THREE.OrthographicCamera){ applyViewComposition(ST.cameraP); matchOrthographic(camera); return; }
  if(!(camera instanceof THREE.PerspectiveCamera)) return;
  const canvas=ST.canvas, W=canvas?canvas.clientWidth:0, H=canvas?canvas.clientHeight:0;
  const frame=_frame;
  if(!frame){
    camera.clearViewOffset();
    if(W>0&&H>0) camera.aspect=W/H;
    applyReferenceFov(camera, W>0&&H>0 ? W/H : camera.aspect);
    camera.updateProjectionMatrix();
    return;
  }
  camera.aspect=frame.W/frame.H;
  applyReferenceFov(camera, frame.sw/frame.sh, frame.sh/frame.H);
  camera.setViewOffset(frame.W, frame.H, frame.W/2-frame.cx, frame.H/2-frame.cy, frame.W, frame.H);
  camera.updateProjectionMatrix();
}

export function ensureViewComposition(camera:THREE.Camera|null|undefined){
  if(camera instanceof THREE.OrthographicCamera){ ensureViewComposition(ST.cameraP); matchOrthographic(camera); return; }
  if(!(camera instanceof THREE.PerspectiveCamera)) return;
  const frame=_frame;
  if(!frame) return;
  const size=ST.renderer?ST.renderer.getSize(_size):null;
  if(size&&(Math.abs(size.x-frame.W)>1||Math.abs(size.y-frame.H)>1)){ ST._resizeDirty=true; return; }
  const view=camera.view;
  const composed=!!view&&view.enabled
    &&Math.abs(view.fullWidth-frame.W)<0.5&&Math.abs(view.fullHeight-frame.H)<0.5
    &&Math.abs(view.offsetX-(frame.W/2-frame.cx))<0.5&&Math.abs(view.offsetY-(frame.H/2-frame.cy))<0.5
    &&Math.abs(camera.aspect-frame.W/frame.H)<1e-6
    &&Math.abs(camera.fov-referenceFovDegrees(frame.sw/frame.sh, frame.sh/frame.H))<1e-6;
  if(!composed) applyViewComposition(camera);
}

export function matchOrthographic(camera:THREE.OrthographicCamera, p:THREE.PerspectiveCamera=ST.cameraP){
  const target=ST.controls.target;
  if(camera.zoom!==1){ camera.position.sub(target).divideScalar(camera.zoom).add(target); camera.zoom=1; }
  const h=camera.position.distanceTo(target)*Math.tan(THREE.MathUtils.degToRad(p.fov)/2), w=h*p.aspect;
  camera.left=-w; camera.right=w; camera.top=h; camera.bottom=-h; camera.near=-p.far; camera.far=p.far;
  if(p.view?.enabled) camera.setViewOffset(p.view.fullWidth, p.view.fullHeight, p.view.offsetX, p.view.offsetY, p.view.width, p.view.height);
  else camera.clearViewOffset();
  camera.updateProjectionMatrix();
}
