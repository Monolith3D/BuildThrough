export const DRAG_SLOP_PX = 6;
export const DOUBLE_TAP_MS = 300;
export const DOUBLE_TAP_PX = 24;

interface GesturePointerEvent {
  target?:unknown; pointerId?:number; pointerType?:string; clientX?:number; clientY?:number;
  offsetX?:number; offsetY?:number;
}
interface ListenerHost {
  addEventListener(type:string, listener:(event:Event)=>void):void;
  removeEventListener(type:string, listener:(event:Event)=>void):void;
}
const pointerEvent=(event:Event):GesturePointerEvent => event;
interface ViewportResetGestureOptions {
  surface:(ListenerHost&object)|null|undefined;
  viewport:unknown;
  reset:() => void;
  now?:() => number;
  selection?:() => {isCollapsed?:boolean; anchorNode?:unknown; toString():string}|null;
}

function distance(ax:number, ay:number, bx:number, by:number):number{
  return Math.sqrt((ax-bx)*(ax-bx)+(ay-by)*(ay-by));
}

function isViewportTarget(target:unknown, viewport:unknown, surface:unknown):boolean{
  return !!target && (target===viewport || target===surface);
}

function selectedInside(selection:{isCollapsed?:boolean; anchorNode?:unknown; toString():string}|null|undefined, target:unknown):boolean{
  if(!selection || selection.isCollapsed!==false || !String(selection).length) return false;
  const host=target as {contains?:(node:never)=>boolean}|null;
  const anchor=selection.anchorNode;
  if(!host || typeof host.contains!=='function' || !anchor) return false;
  return !!host.contains(anchor as never);
}

function onScrollbar(e:GesturePointerEvent):boolean{
  const target=e.target as {clientWidth?:unknown; clientHeight?:unknown}|null;
  if(!target || typeof target.clientWidth!=='number' || typeof target.clientHeight!=='number') return false;
  const x=typeof e.offsetX==='number'?e.offsetX:0, y=typeof e.offsetY==='number'?e.offsetY:0;
  return x>target.clientWidth || y>target.clientHeight;
}

export function installViewportResetGesture(opts:ViewportResetGestureOptions):(()=>void)|null{
  const surface=opts&&opts.surface, reset=opts&&opts.reset;
  if(!surface || typeof surface.addEventListener!=='function' || typeof reset!=='function') return null;
  const viewport=opts.viewport;
  const now=typeof opts.now==='function' ? opts.now : () => Date.now();
  const readSelection=typeof opts.selection==='function'
    ? opts.selection
    : () => (typeof window!=='undefined' && typeof window.getSelection==='function' ? window.getSelection() : null);

  let downX=0, downY=0, downId:number|null=null, downOnViewport=false, travelled=false;
  let lastGestureTravelled=false, lastGestureOnViewport=false;
  let lastTapAt=0, lastTapX=0, lastTapY=0;

  const onPointerDown=(event:Event) => {
    const e=pointerEvent(event);
    downId=typeof e.pointerId==='number'?e.pointerId:null;
    downX=typeof e.clientX==='number'?e.clientX:0;
    downY=typeof e.clientY==='number'?e.clientY:0;
    travelled=false;
    downOnViewport=isViewportTarget(e.target, viewport, surface);
  };

  const onPointerMove=(event:Event) => {
    const e=pointerEvent(event);
    if(travelled || downId===null) return;
    if(typeof e.pointerId==='number' && e.pointerId!==downId) return;
    const x=typeof e.clientX==='number'?e.clientX:downX, y=typeof e.clientY==='number'?e.clientY:downY;
    if(distance(x, y, downX, downY)>DRAG_SLOP_PX) travelled=true;
  };

  const onPointerUp=(event:Event) => {
    const e=pointerEvent(event);
    const x=typeof e.clientX==='number'?e.clientX:downX, y=typeof e.clientY==='number'?e.clientY:downY;
    const moved=travelled || distance(x, y, downX, downY)>DRAG_SLOP_PX;
    const clean=!moved && downOnViewport && isViewportTarget(e.target, viewport, surface) && !onScrollbar(e);
    lastGestureTravelled=moved;
    lastGestureOnViewport=downOnViewport && isViewportTarget(e.target, viewport, surface);
    travelled=false; downId=null;
    if(e.pointerType!=='touch') return;
    if(!clean){ lastTapAt=0; return; }
    const at=now();
    if(lastTapAt && at-lastTapAt<=DOUBLE_TAP_MS && distance(x, y, lastTapX, lastTapY)<=DOUBLE_TAP_PX){
      lastTapAt=0;
      reset();
      return;
    }
    lastTapAt=at; lastTapX=x; lastTapY=y;
  };

  const onPointerCancel=() => { travelled=false; downId=null; lastTapAt=0; };

  const onDoubleClick=(event:Event) => {
    const e=pointerEvent(event);
    if(lastGestureTravelled || !lastGestureOnViewport) return;
    if(!isViewportTarget(e.target, viewport, surface) || onScrollbar(e)) return;
    if(selectedInside(readSelection(), e.target)) return;
    reset();
  };

  surface.addEventListener('pointerdown', onPointerDown);
  surface.addEventListener('pointermove', onPointerMove);
  surface.addEventListener('pointerup', onPointerUp);
  surface.addEventListener('pointercancel', onPointerCancel);
  surface.addEventListener('dblclick', onDoubleClick);
  return () => {
    surface.removeEventListener('pointerdown', onPointerDown);
    surface.removeEventListener('pointermove', onPointerMove);
    surface.removeEventListener('pointerup', onPointerUp);
    surface.removeEventListener('pointercancel', onPointerCancel);
    surface.removeEventListener('dblclick', onDoubleClick);
  };
}
