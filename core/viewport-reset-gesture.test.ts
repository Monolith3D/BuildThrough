// DOUBLE-CLICK THE VIEWPORT = THE RESET BUTTON. The happy path is the least of it - a gesture on an
// orbit surface is mostly guards, so these pin the four things that must NOT reset: a click that
// followed a drag, a click on a control, a click in a scrollbar gutter or over selected text, and a
// slow pair of taps. The clock and the selection are injected, so the 300ms window is measured rather
// than waited out.
import test from 'node:test';
import assert from 'node:assert/strict';
import { must } from './checked.js';

const { installViewportResetGesture, DRAG_SLOP_PX, DOUBLE_TAP_MS, DOUBLE_TAP_PX } =
  await import('./viewport-reset-gesture.js');

type Listener=(event: Event)=>void;
class Node {
  name: string; listeners: Map<string,Listener[]>; clientWidth: number; clientHeight: number; owns?: unknown[];
  constructor(name: string, box?: {clientWidth?: number; clientHeight?: number}){
    this.name=name;
    this.listeners=new Map();
    this.clientWidth=box&&box.clientWidth!==undefined?box.clientWidth:1000;
    this.clientHeight=box&&box.clientHeight!==undefined?box.clientHeight:800;
  }
  contains(node: unknown){ return node===this || (this.owns||[]).includes(node); }
  addEventListener(type: string, fn: Listener){ if(!this.listeners.has(type)) this.listeners.set(type,[]); must(this.listeners.get(type), `the ${type} listener list`).push(fn); }
  removeEventListener(type: string, fn: Listener){ const list=this.listeners.get(type)||[]; const i=list.indexOf(fn); if(i>=0) list.splice(i,1); }
  // The rig's events are plain objects carrying only the fields the gesture reads, so each one is cast
  // to the DOM Event the listeners are typed for here, where it is delivered.
  dispatch(type: string, event: unknown){ (this.listeners.get(type)||[]).slice().forEach(fn=>{ fn(event as Event); }); }
}

function rig(){
  const stage=new Node('stage');
  const canvas=new Node('canvas');
  const island=new Node('island');
  const clock={t:1000};
  let resets=0;
  const selection: {collapsed: boolean; anchorNode: unknown}={collapsed:true, anchorNode:null};
  const uninstall=installViewportResetGesture({
    surface:stage,
    viewport:canvas,
    reset:()=>{ resets++; },
    now:()=>clock.t,
    selection:()=>({isCollapsed:selection.collapsed, anchorNode:selection.anchorNode, toString:()=>selection.collapsed?'':'a selected word'})
  });
  // Every event a real browser sends reaches the STAGE, because the controls are its children and the
  // events bubble; the target is what says whether the gesture belongs to the viewport.
  const send=(type: string, event: unknown)=>{ stage.dispatch(type, event); };
  const mouseClickPair=(target: Node, {fromX=400, fromY=300, toX=400, toY=300, moves=[]}: {fromX?: number; fromY?: number; toX?: number; toY?: number; moves?: [number, number][]}={})=>{
    send('pointerdown', {target, pointerId:1, pointerType:'mouse', clientX:fromX, clientY:fromY});
    moves.forEach(([x,y])=>{ send('pointermove', {target, pointerId:1, pointerType:'mouse', clientX:x, clientY:y}); });
    send('pointerup', {target, pointerId:1, pointerType:'mouse', clientX:toX, clientY:toY});
  };
  const tap=(target: Node, {x=400, y=300, toX=null, toY=null}: {x?: number; y?: number; toX?: number|null; toY?: number|null}={})=>{
    send('pointerdown', {target, pointerId:2, pointerType:'touch', clientX:x, clientY:y});
    send('pointerup', {target, pointerId:2, pointerType:'touch', clientX:toX===null?x:toX, clientY:toY===null?y:toY});
  };
  return {stage, canvas, island, clock, selection, send, mouseClickPair, tap, uninstall, resets:()=>resets};
}

// A plain double click: two click pairs and the browser's own dblclick, at one place.
type Rig=ReturnType<typeof rig>;
const doubleClick=(r: Rig, target: Node, x=400, y=300, extra: object={})=>{
  r.mouseClickPair(target, {fromX:x, fromY:y, toX:x, toY:y});
  r.mouseClickPair(target, {fromX:x, fromY:y, toX:x, toY:y});
  r.send('dblclick', {target, clientX:x, clientY:y, ...extra});
};
const drift=DRAG_SLOP_PX-1;
const CASES: {name: string; resets: number; why: string; run: (r: Rig)=>void}[]=[
  {name:'a double click on the canvas runs the reset', resets:1, why:'a plain double click on the render canvas resets the view',
    run:r=>doubleClick(r, r.canvas)},
  {name:'a double click on the stage plate beside the canvas runs the reset', resets:1, why:'the stage area counts as the viewport, not only the canvas itself',
    run:r=>doubleClick(r, r.stage, 120, 120)},
  // An orbit: the pointer travels well past the slop, then releases and the browser still pairs the release with the
  // previous click. That pair belonged to OrbitControls.
  {name:'a double click that followed a DRAG does not reset', resets:0, why:'an orbit release is not a reset',
    run:r=>{ r.mouseClickPair(r.canvas, {toX:520, toY:360, moves:[[430,315],[480,340],[520,360]]}); r.send('dblclick', {target:r.canvas, clientX:520, clientY:360}); }},
  {name:'a release that only drifted inside the slop still resets', resets:1, why:'a hand that is not perfectly still is still clicking',
    run:r=>{ r.mouseClickPair(r.canvas, {toX:400+drift, moves:[[400+drift,300]]}); r.send('dblclick', {target:r.canvas, clientX:400+drift, clientY:300}); }},
  // A captured orbit can report nothing between down and up. The distance travelled says the same thing.
  {name:'a drag whose moves never arrive is still caught at the release', resets:0, why:'the down-to-up distance disqualifies the pair on its own',
    run:r=>{ r.mouseClickPair(r.canvas, {toX:600}); r.send('dblclick', {target:r.canvas, clientX:600, clientY:300}); }},
  {name:'a double click on a control does not reset', resets:0, why:'the island is chrome sitting on the stage, not the viewport',
    run:r=>doubleClick(r, r.island, 900, 600)},
  {name:'a double click that STARTED on a control does not reset', resets:0, why:'a gesture that began on chrome is the chrome gesture, wherever it ends',
    run:r=>{
      r.send('pointerdown', {target:r.island, pointerId:1, pointerType:'mouse', clientX:900, clientY:600});
      r.send('pointerup', {target:r.canvas, pointerId:1, pointerType:'mouse', clientX:900, clientY:600});
      r.send('dblclick', {target:r.canvas, clientX:900, clientY:600});
    }},
  {name:'a double click in the scrollbar gutter does not reset', resets:0, why:'past the client box is the scrollbar, not the picture',
    run:r=>doubleClick(r, r.canvas, 995, 300, {offsetX:r.canvas.clientWidth+4, offsetY:300})},
  {name:'a double click that selected THIS elements text does not reset', resets:0, why:'a word-select is not a view reset',
    run:r=>{ const word={}; r.canvas.owns=[word]; r.selection.collapsed=false; r.selection.anchorNode=word; doubleClick(r, r.canvas); }},
  // REGRESSION, found in the browser: the first version asked only whether ANYTHING was selected. Double click a word
  // in the island, then double click the canvas, and the reset never came - the canvas is user-select:none, so the
  // islands selection was still standing when the canvas gesture asked about it.
  {name:'a selection left standing somewhere else does not block the reset', resets:1, why:'a selection the viewport does not own is not the viewport gesture business',
    run:r=>{ const word={}; r.island.owns=[word]; r.selection.collapsed=false; r.selection.anchorNode=word; doubleClick(r, r.canvas); }},
  {name:'two taps inside the window and the radius reset the view', resets:1, why:'a double tap is the touch form of the same gesture',
    run:r=>{ r.tap(r.canvas); r.clock.t+=DOUBLE_TAP_MS-100; r.tap(r.canvas, {x:400+(DOUBLE_TAP_PX-4)}); }},
  {name:'a SLOW pair of taps does not reset', resets:0, why:'two separate taps are two taps',
    run:r=>{ r.tap(r.canvas); r.clock.t+=DOUBLE_TAP_MS+40; r.tap(r.canvas); }},
  {name:'a second tap too far from the first does not reset', resets:0, why:'a finger that moved across the picture was two places, not one',
    run:r=>{ r.tap(r.canvas); r.clock.t+=60; r.tap(r.canvas, {x:400+DOUBLE_TAP_PX+10}); }},
  {name:'a tap pair either side of a touch DRAG does not reset', resets:0, why:'a drag between the taps breaks the pair, as it does on a mouse',
    // the second touch orbits before it lifts
    run:r=>{ r.tap(r.canvas); r.clock.t+=60; r.tap(r.canvas, {toX:520, toY:300}); r.clock.t+=60; r.tap(r.canvas); }},
  {name:'a slow pair of MOUSE clicks never reaches the gesture at all', resets:0, why:'without the browsers own dblclick there is no reset - the pair is not counted here',
    run:r=>{ r.mouseClickPair(r.canvas); r.clock.t+=5000; r.mouseClickPair(r.canvas); }},
];
for(const c of CASES){
  test(c.name, () => { const r=rig(); c.run(r); assert.equal(r.resets(), c.resets, c.why); });
}

test('uninstalling takes every listener back off', () => {
  const r=rig();
  must(r.uninstall, 'the gesture uninstaller')();
  r.mouseClickPair(r.canvas);
  r.send('dblclick', {target:r.canvas, clientX:400, clientY:300});
  assert.equal(r.resets(), 0, 'nothing is left listening after the uninstaller runs');
  ['pointerdown','pointermove','pointerup','pointercancel','dblclick'].forEach(type=>{
    assert.equal((r.stage.listeners.get(type)||[]).length, 0, 'no '+type+' listener survives the uninstall');
  });
});

test('there is nothing to install without a surface', () => {
  assert.equal(installViewportResetGesture({surface:null, viewport:null, reset:()=>{}}), null, 'a missing surface installs nothing');
});

console.log('viewport reset gesture tests passed');
