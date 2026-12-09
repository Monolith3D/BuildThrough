import { ST } from './state.js';
import { SURFACES_STATE } from './state-surfaces.js';
import { ISLAND_SELECTOR, syncIslandFrame } from './island-frame.js';
import { syncIslandCorner } from './island-corner.js';

const SCENE_W='--scene-area-w', SCENE_H='--scene-area-h';
const SCENE_X='--scene-x', SCENE_Y='--scene-y', SCENE_RECT_W='--scene-w', SCENE_RECT_H='--scene-h';

interface BoxLike{ left:number; top:number; width:number; height:number }
export interface SceneRect{ x:number; y:number; w:number; h:number }

export function sceneRectFromFrame(frame:{sx:number;sy:number;sw:number;sh:number}|null, canvas:BoxLike|null, stage:BoxLike|null):SceneRect|null{
  if(!frame||!canvas||!stage) return null;
  if(!(stage.width>1&&stage.height>1)) return null;
  if(!(frame.sw>1&&frame.sh>1)) return null;
  return {x:canvas.left-stage.left+frame.sx, y:canvas.top-stage.top+frame.sy, w:frame.sw, h:frame.sh};
}

function rootStyle():CSSStyleDeclaration|null{
  if(typeof document==='undefined') return null;
  const style=document.documentElement?.style as CSSStyleDeclaration|undefined;
  return style&&typeof style.setProperty==='function' ? style : null;
}

export function publishSceneRect(rect:SceneRect|null):boolean{
  const style=rootStyle();
  if(!style) return false;
  const read=(name:string)=>typeof style.getPropertyValue==='function' ? style.getPropertyValue(name) : '';
  if(!rect||!(rect.w>1&&rect.h>1)){
    if(typeof style.removeProperty!=='function') return false;
    if(!read(SCENE_X)&&!read(SCENE_Y)&&!read(SCENE_RECT_W)&&!read(SCENE_RECT_H)) return false;
    style.removeProperty(SCENE_X); style.removeProperty(SCENE_Y);
    style.removeProperty(SCENE_RECT_W); style.removeProperty(SCENE_RECT_H);
    return true;
  }
  const next:[string,string][]=[
    [SCENE_X, Math.round(rect.x)+'px'], [SCENE_Y, Math.round(rect.y)+'px'],
    [SCENE_RECT_W, Math.max(1,Math.floor(rect.w))+'px'], [SCENE_RECT_H, Math.max(1,Math.floor(rect.h))+'px'],
  ];
  if(next.every(([name,value])=>read(name)===value)) return false;
  next.forEach(([name,value])=>style.setProperty(name,value));
  return true;
}

export function sceneAreaActive():boolean{
  if(typeof document==='undefined') return false;
  const root=document.documentElement?.classList, body=document.body?.classList;
  return !!root&&!!body&&root.contains('dev-touch');
}

export function islandBox():DOMRect|null{
  const els=document.querySelectorAll(ISLAND_SELECTOR);
  for(let i=0;i<els.length;i++){
    const el=els[i] as HTMLElement;
    if(getComputedStyle(el).display==='none') continue;
    const r=el.getBoundingClientRect();
    if(r.width>1&&r.height>1) return r;
  }
  return null;
}

function isSheet(island:DOMRect, stage:DOMRect):boolean{ return island.width/stage.width>=island.height/stage.height; }

function writeSceneArea(w:number, h:number):boolean{
  const root=document.documentElement;
  publishSceneRect({x:0, y:0, w, h});
  const ws=Math.max(1,Math.floor(w))+'px', hs=Math.max(1,Math.floor(h))+'px';
  if(root.style.getPropertyValue(SCENE_W)===ws&&root.style.getPropertyValue(SCENE_H)===hs) return false;
  root.style.setProperty(SCENE_W, ws);
  root.style.setProperty(SCENE_H, hs);
  return true;
}

function clearSceneArea():boolean{
  const root=document.documentElement;
  if(!root.style.getPropertyValue(SCENE_W)&&!root.style.getPropertyValue(SCENE_H)) return false;
  root.style.removeProperty(SCENE_W);
  root.style.removeProperty(SCENE_H);
  return true;
}

function clearTouchScene():boolean{
  const moved=clearSceneArea();
  publishSceneRect(null);
  return moved;
}

export function syncSceneArea():boolean{
  if(typeof document==='undefined') return false;
  if(!sceneAreaActive()) return clearSceneArea();
  const stageEl=document.querySelector('.stage');
  if(!stageEl) return clearTouchScene();
  const stage=stageEl.getBoundingClientRect();
  if(!(stage.width>1&&stage.height>1)) return clearTouchScene();
  const island=islandBox();
  if(island){
    return isSheet(island, stage)
      ? writeSceneArea(stage.width, island.top-stage.top)
      : writeSceneArea(island.left-stage.left, stage.height);
  }
  const body=document.body.classList;
  if(!body.contains('config')&&!body.contains('preview')&&!body.contains('intro')) return clearTouchScene();
  const root=document.documentElement;
  const placement=root.dataset.islandPlacement, size=parseFloat(root.style.getPropertyValue('--island-size'));
  if(!(size>0)) return clearTouchScene();
  if(placement==='sidebar') return writeSceneArea(stage.width-size, stage.height);
  if(placement==='bottombar') return writeSceneArea(stage.width, stage.height-size);
  return clearTouchScene();
}

export function scrimFadeEdge(canvas:DOMRect):{side:'right'|'bottom';at:number}|null{
  if(typeof document==='undefined') return null;
  const body=document.body?.classList;
  if(!body||!(body.contains('config')||body.contains('preview')||body.contains('intro'))) return null;
  const island=islandBox(), stage=document.querySelector('.stage')?.getBoundingClientRect();
  if(!island||!stage?.width) return null;
  const px=parseFloat(getComputedStyle(document.body).getPropertyValue('--island-scrim-fade'));
  const fade=Number.isFinite(px)&&px>0 ? px : 0;
  if(isSheet(island, stage)) return {side:'bottom', at:island.top-canvas.top-fade};
  return {side:'right', at:island.left-canvas.left-fade};
}

export function scrimScissor(canvas:Element|null):SceneRect|null{
  if(typeof document==='undefined'||!canvas) return null;
  const root=document.documentElement?.classList, body=document.body?.classList;
  if(!root||!body||root.contains('dev-touch')) return null;
  if(!body.contains('config')&&!body.contains('preview')&&!body.contains('intro')) return null;
  const c=canvas.getBoundingClientRect();
  if(!(c.width>1&&c.height>1)) return null;
  const island=islandBox(), stage=document.querySelector('.stage')?.getBoundingClientRect();
  if(!island||!stage?.width) return null;
  const fade=parseFloat(getComputedStyle(document.body).getPropertyValue('--island-scrim-fade'));
  const under=Number.isFinite(fade)&&fade>0 ? fade : 0;
  if(isSheet(island, stage)){
    const h=Math.max(0, Math.min(c.height, Math.ceil(island.top-c.top+under)));
    return h>=c.height ? null : {x:0, y:c.height-h, w:c.width, h};
  }
  const w=Math.max(0, Math.min(c.width, Math.ceil(island.left-c.left+under)));
  return w>=c.width ? null : {x:0, y:0, w, h:c.height};
}

export function installAppHeight(onApply?:()=>void){
  const vv=window.visualViewport, root=document.documentElement;
  let raf=0;
  function apply(){
    raf=0;
    const h=vv?vv.height:window.innerHeight;
    root.style.setProperty('--app-h', h+'px');
    const framed=syncIslandFrame();
    const cornered=syncIslandCorner();
    if(syncSceneArea()||framed||cornered) ST._resizeDirty=true;
    if(SURFACES_STATE.configOn && onApply) onApply();
  }
  function schedule(){ if(!raf) raf=requestAnimationFrame(apply); }
  if(vv){ vv.addEventListener('resize', schedule); vv.addEventListener('scroll', schedule); }
  window.addEventListener('resize', schedule);
  window.addEventListener('orientationchange', ()=>setTimeout(apply, 250));
  apply();
}
