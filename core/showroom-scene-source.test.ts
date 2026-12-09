// Unit - the showroom backdrop is centred on the VISIBLE scene, not on the window.
//
// The requirement: the showroom background's highlights and shadows are centred on the viewport that
// is actually visible, with the side bars and the bottom bar subtracted, rather than on the whole
// screen.
//
// The gradients are painted in the `.stage` box, so they were centred on the window while the camera was
// already composing into the clear area beside the island. --scene-x / --scene-y / --scene-w / --scene-h
// carry that clear area in stage-local pixels; every layer of core/showroom.css positions and sizes
// itself from them, with the accepted stage-relative numbers as the var() fallbacks so .monolith-showroom
// - and every island-less Builder surface, the editor included - paints exactly what it painted before.
import assert from 'node:assert/strict';
import test from 'node:test';

// --- the pure rectangle math -------------------------------------------------------------------
globalThis.location=({search:'', pathname:'/builder.html'}) as unknown as Location;
globalThis.document={
  body:{classList:({contains:()=>false}) as unknown as DOMTokenList},
  documentElement:{style:(new Map([['setProperty',null]])) as unknown as CSSStyleDeclaration, classList:({contains:()=>false}) as unknown as DOMTokenList},
  querySelector:()=>null, querySelectorAll:()=>[],
} as unknown as Document;
const { sceneRectFromFrame, publishSceneRect }=await import('./viewport.js');

test('sceneRectFromFrame restates the composition frame in stage-local pixels', ()=>{
  const stage={left:0, top:64, width:1440, height:836};
  // the canvas fills the stage on pointer, so the offset is zero and the clear band passes straight through
  const frame={sx:0, sy:56, sw:1044, sh:780};
  assert.deepEqual(sceneRectFromFrame(frame,{left:0,top:64,width:1440,height:836},stage),{x:0,y:56,w:1044,h:780});
  // a canvas inset inside the stage carries its own offset into the rectangle
  assert.deepEqual(sceneRectFromFrame(frame,{left:8,top:80,width:1424,height:812},stage),{x:8,y:72,w:1044,h:780});
  // null in, null out: "the whole stage", which is the var() fallbacks
  assert.equal(sceneRectFromFrame(null,{left:0,top:0,width:100,height:100},stage),null);
  assert.equal(sceneRectFromFrame(frame,null,stage),null);
  assert.equal(sceneRectFromFrame(frame,{left:0,top:0,width:100,height:100},null),null);
  assert.equal(sceneRectFromFrame({sx:0,sy:0,sw:0,sh:0},{left:0,top:0,width:100,height:100},stage),null,'a collapsed frame is not a scene');
});

test('publishSceneRect writes px on the root and clears back to the fallbacks', ()=>{
  const store=new Map<string,string>();
  const style={
    setProperty:(name: string,value: string)=>store.set(name,value),
    getPropertyValue:(name: string)=>store.get(name)||'',
    removeProperty:(name: string)=>store.delete(name),
  };
  (globalThis.document as {documentElement:unknown}).documentElement={style, classList:{contains:()=>false}};
  assert.equal(publishSceneRect({x:0, y:0, w:390, h:422}),true);
  assert.deepEqual([...store],[['--scene-x','0px'],['--scene-y','0px'],['--scene-w','390px'],['--scene-h','422px']]);
  assert.equal(publishSceneRect({x:0, y:0, w:390.6, h:422.4}),false,'floored the same way the canvas box is: no republish');
  assert.equal(publishSceneRect({x:0, y:56, w:1044, h:780}),true);
  assert.equal(store.get('--scene-y'),'56px');
  assert.equal(publishSceneRect(null),true);
  assert.equal(store.size,0,'cleared, so every layer falls back to the whole stage');
  assert.equal(publishSceneRect(null),false,'and clearing twice is not a change');
});
