// Headless tests for the projected-extent fit: coverage instead of a distance margin, the reference
// frame every viewport shows in full, the composition frame the chrome leaves clear, the swept
// envelope the Configure spin needs, and the rule that a whole-build frame never inherits playback
// normalization.
//
// `cover` is measured against the REFERENCE FRAME (core/reference-frame.ts) - the 4:3
// rectangle at 35 degrees that the fit solves for and that every viewport shows
// whole - not against whatever shape the canvas happens to be.
// Run: node core/camera-fit-cover.test.ts from the Builder root.

import { before, test } from 'node:test';
import assert from 'node:assert/strict';
import { at, must } from './checked.js';

globalThis.location = ({search:'', pathname:'/studio.html'}) as unknown as Location;

// --- a fake page, just enough for the composition frame ----------------------------------------
// core/viewport-safe.ts measures real element boxes. The test gives it boxes rather than a browser:
// a canvas, and whichever overlays a case wants to park over it.
interface Box { left:number; top:number; width:number; height:number }
type FakeElement = ReturnType<typeof el>;
const overlays: FakeElement[]=[];
const canvasBox={left:0, top:0, width:1440, height:900};
function el(box:Box, {display='block', visibility='visible', opacity='1'}={}){
  return {getBoundingClientRect:()=>({...box, right:box.left+box.width, bottom:box.top+box.height}), _style:{display, visibility, opacity}};
}
globalThis.document = {
  body:{classList:({contains:()=>false}) as unknown as DOMTokenList},
  querySelectorAll:()=>({forEach:(fn:(node:FakeElement)=>void)=>{ overlays.forEach(fn); }}),
  querySelector:()=>null,
  documentElement:{style:({setProperty(){}}) as unknown as CSSStyleDeclaration, dataset:{}}
} as unknown as Document;
globalThis.getComputedStyle = ((node:Partial<FakeElement>)=>node._style||{display:'block', visibility:'visible', opacity:'1'}) as unknown as typeof globalThis.getComputedStyle;

const THREE = await import('three');
const { ST } = await import('../core/state.js');
const { rectFit, revolvedSamples } = await import('../core/camera-fit.js');
const { REFERENCE_TAN_HALF_H, REFERENCE_TAN_HALF_V, referenceFovDegrees } = await import('../core/reference-frame.js');
const { refreshViewComposition, compositionFrame } = await import('../core/viewport-safe.js');

before(()=>{
  ST.canvas = {getBoundingClientRect:(()=>({...canvasBox, right:canvasBox.left+canvasBox.width, bottom:canvasBox.top+canvasBox.height})) as unknown as () => DOMRect, clientWidth:canvasBox.width, clientHeight:canvasBox.height} as unknown as HTMLCanvasElement;
  ST.cameraP = new THREE.PerspectiveCamera(35, canvasBox.width/canvasBox.height, 0.1, 20000);
  ST.camera = ST.cameraP;
});

const ok=(value:unknown, msg:string)=>{ assert.ok(value, msg); };
function near(actual:number, expected:number, msg:string, eps=1e-3){
  assert.ok(Math.abs(actual-expected)<=eps, `${msg}\n      expected ${expected}, got ${actual} (delta ${actual-expected})`);
}

function boxSamples(hx:number, hy:number, hz:number, cx=0, cy=0, cz=0){
  const pts: number[]=[];
  for(let i=0;i<8;i++) pts.push(cx+(i&1?hx:-hx), cy+(i&2?hy:-hy), cz+(i&4?hz:-hz));
  return pts;
}

/** Where the samples land in the rendered frame, as a fraction of its half-axes, under the fit. */
function projectedCover(pts:ArrayLike<number>, R:ReturnType<typeof rectFit>){
  // Exactly the camera core/viewport-safe.ts applyViewComposition() builds: the aspect is the
  // canvas's, the FIELD OF VIEW absorbs the difference between the clear band's shape and the 4:3
  // reference frame (share sh/H - the band's own height, never where it sits), and the band's
  // position is a projection offset that leaves the distance alone.
  const frame=compositionFrame();
  const canvasAspect=canvasBox.width/canvasBox.height;
  const fov=frame ? referenceFovDegrees(frame.sw/frame.sh, frame.sh/frame.H) : referenceFovDegrees(canvasAspect);
  const camera=new THREE.PerspectiveCamera(fov, canvasAspect, 0.1, 100000);
  if(frame){
    camera.aspect=frame.W/frame.H;
    camera.setViewOffset(frame.W, frame.H, frame.W/2-frame.cx, frame.H/2-frame.cy, frame.W, frame.H);
  }
  camera.position.copy(R.target).addScaledVector(R.f, R.dist);
  camera.up.set(0,1,0);
  camera.lookAt(R.target);
  camera.updateMatrixWorld(true);
  camera.updateProjectionMatrix();
  const v=new THREE.Vector3();
  let x0=Infinity,x1=-Infinity,y0=Infinity,y1=-Infinity;
  for(let i=0;i+2<pts.length;i+=3){
    v.set(at(pts,i),at(pts,i+1),at(pts,i+2)).project(camera);
    if(v.x<x0)x0=v.x; if(v.x>x1)x1=v.x; if(v.y<y0)y0=v.y; if(v.y>y1)y1=v.y;
  }
  // The REFERENCE frame is what `cover` is a share of, so project its corners through the same camera
  // and read the subject against those, not against the edge of whatever screen this is.
  const right=new THREE.Vector3().setFromMatrixColumn(camera.matrixWorld,0).normalize();
  const up=new THREE.Vector3().setFromMatrixColumn(camera.matrixWorld,1).normalize();
  // Under composition the camera carries a view offset, so the frame centre is NOT at NDC zero: read
  // the reference rectangle from its own four corners rather than assuming it straddles the origin.
  const halfX=REFERENCE_TAN_HALF_H*R.dist, halfY=REFERENCE_TAN_HALF_V*R.dist;
  let rx0=Infinity,rx1=-Infinity,ry0=Infinity,ry1=-Infinity;
  for(const sx of [-1,1]) for(const sy of [-1,1]){
    const c=R.target.clone().addScaledVector(right, sx*halfX).addScaledVector(up, sy*halfY).project(camera);
    if(c.x<rx0)rx0=c.x; if(c.x>rx1)rx1=c.x; if(c.y<ry0)ry0=c.y; if(c.y>ry1)ry1=c.y;
  }
  const refCx=(rx0+rx1)/2, refCy=(ry0+ry1)/2, refX=(rx1-rx0)/2, refY=(ry1-ry0)/2;
  const out: {x:number; y:number; inside:boolean; px?:{x0:number; x1:number; y0:number; y1:number}}={
    x: Math.max(Math.abs(x0-refCx),Math.abs(x1-refCx))/refX,
    y: Math.max(Math.abs(y0-refCy),Math.abs(y1-refCy))/refY,
    inside: rx0>=-1-1e-9&&rx1<=1+1e-9&&ry0>=-1-1e-9&&ry1<=1+1e-9
  };
  if(!frame) return out;
  out.px={
    x0:(x0*0.5+0.5)*frame.W, x1:(x1*0.5+0.5)*frame.W,
    y0:(1-(y1*0.5+0.5))*frame.H, y1:(1-(y0*0.5+0.5))*frame.H
  };
  return out;
}

const FRONT=new THREE.Vector3(0, 0.578, 0.816).normalize();
const FLAT_FRONT=new THREE.Vector3(0, 0, 1);

// --- 1. coverage means what it says on the binding axis -----------------------------------------
test('coverage: a wide flat subject fills the cover on the frame width', async () => {
  // A wide flat subject seen head-on: width binds, so the projection reaches exactly `cover`.
  const pts=boxSamples(400, 60, 5);
  for(const cover of [1, 0.87, 0.6]){
    const R=rectFit(pts, FLAT_FRONT, 1, cover);
    const got=projectedCover(pts, R);
    near(got.x, cover, `a wide flat subject fills ${cover} of the frame width`);
    ok(got.y<cover+1e-6, 'the short axis stays inside the frame');
  }
});
test('coverage: a tall subject fills the cover on the frame height', async () => {
  // A tall subject: height binds instead, and the same number holds there.
  const pts=boxSamples(40, 400, 5);
  const R=rectFit(pts, FLAT_FRONT, 1, 0.87);
  const got=projectedCover(pts, R);
  near(got.y, 0.87, 'a tall subject fills the cover on the frame HEIGHT');
  ok(got.x<0.87, 'the wide axis keeps more air than the binding one');
});
test('coverage: depth is inside the answer, not multiplied on afterwards', async () => {
  // Depth is inside the answer, not multiplied on afterwards: the same coverage holds for a subject
  // whose front face is far nearer the camera than its centre. This is what a distance margin cannot do.
  const shallow=boxSamples(300, 100, 5), deep=boxSamples(300, 100, 900);
  const a=projectedCover(shallow, rectFit(shallow, FRONT, 1, 0.87));
  const b=projectedCover(deep, rectFit(deep, FRONT, 1, 0.87));
  near(Math.max(a.x,a.y), 0.87, 'shallow subject lands on the cover');
  near(Math.max(b.x,b.y), 0.87, 'deep subject lands on the SAME cover');
  // ...whereas the old distance margin gives the two very different air.
  const am=projectedCover(shallow, rectFit(shallow, FRONT, 1.18, 1));
  const bm=projectedCover(deep, rectFit(deep, FRONT, 1.18, 1));
  const coverSpread=Math.abs(Math.max(a.x,a.y)-Math.max(b.x,b.y));
  const marginSpread=Math.abs(Math.max(am.x,am.y)-Math.max(bm.x,bm.y));
  ok(coverSpread<1e-3, `coverage holds the two to the same air (spread ${coverSpread.toFixed(5)})`);
  ok(marginSpread>coverSpread*20,
    `the distance margin the step fit uses does NOT hold a constant air (spread ${marginSpread.toFixed(4)}); this is why the whole-build fit changed`);
});

// --- 2. aspect handling: the frame is the same rectangle on every screen ---------------------------
test('aspect handling: the frame is the same rectangle on every screen', async () => {
  const pts=boxSamples(400, 60, 5);
  const distanceAt=(aspect:number)=>{ ST.fitAspect=aspect; try{ return rectFit(pts, FLAT_FRONT, 1, 0.87); } finally { delete ST.fitAspect; } };
  const reference=distanceAt(4/3);
  for(const aspect of [16/9, 1, 390/844, 2.4]){
    const other=distanceAt(aspect);
    near(other.dist, reference.dist, `the fit distance is the reference one at aspect ${aspect.toFixed(3)}`, 1e-9);
  }
});

// --- 3. the composition inset ----------------------------------------------------------------------
test('the composition inset', async () => {
  const pts=boxSamples(300, 200, 200);
  const plain=rectFit(pts, FRONT, 1, 0.87);
  const plainCover=projectedCover(pts, plain);
  near(Math.max(plainCover.x, plainCover.y), 0.87, 'with the whole canvas clear, the subject fills the cover of the canvas');

  // Park a 380px island down the right-hand side and a 54px header across the top, exactly like Configure.
  overlays.length=0;
  overlays.push(el({left:1044, top:16, width:380, height:868}));
  overlays.push(el({left:0, top:0, width:1440, height:54}));
  ok(refreshViewComposition(), 'the chrome changes the usable frame');
  const measured=compositionFrame();
  ok(!!measured, 'a composition frame is measured');
  const frame=must(measured, 'the composition frame');
  near(frame.sw, 1044, 'the clear band stops at the island', 0.5);
  near(frame.sh, 846, 'the clear band starts below the header', 0.5);

  const composed=rectFit(pts, FRONT, 1, 0.87);
  const got=projectedCover(pts, composed);
  near(Math.max(got.x, got.y), 0.87, 'the subject fills the cover of the REFERENCE FRAME inside the clear band');
  const px=must(got.px, 'the projected pixel extent');
  ok(px.x1<=frame.sx+frame.sw+0.5, 'nothing reaches under the island');
  ok(px.y0>=frame.sy-0.5, 'nothing reaches under the header');
  // The chrome no longer moves the camera: the field of view widens instead, so the same authored
  // frame survives a bar appearing over it.
  near(composed.dist, plain.dist, 'composing into a smaller band does NOT change the distance', 1e-9);
  ok(got.inside, 'the whole reference frame stays on screen inside the composed projection');

  overlays.length=0;
  refreshViewComposition();
  ok(compositionFrame()===null, 'with nothing over the canvas the frame is the canvas again');
});

// --- 4. the swept envelope the Configure spin needs -------------------------------------------------
test('the swept envelope the Configure spin needs', async () => {
  const pts=boxSamples(200, 50, 200);           // 400 wide, 400 deep: a quarter turn shows the diagonal
  const swept=revolvedSamples(pts);
  ok(swept.length===pts.length/3*16*3, 'every sample is carried to 16 places around its orbit');
  let rIn=0, rOut=0;
  for(let i=0;i+2<pts.length;i+=3) rIn=Math.max(rIn, Math.hypot(at(pts,i), at(pts,i+2)));
  for(let i=0;i+2<swept.length;i+=3) rOut=Math.max(rOut, Math.hypot(at(swept,i), at(swept,i+2)));
  near(rOut, rIn, 'the sweep keeps every sample on its own circle', 1e-9);
  let yIn=0, yOut=0;
  for(let i=1;i<pts.length;i+=3) yIn=Math.max(yIn, Math.abs(at(pts,i)));
  for(let i=1;i<swept.length;i+=3) yOut=Math.max(yOut, Math.abs(at(swept,i)));
  near(yOut, yIn, 'turning about the vertical leaves heights alone', 1e-9);

  const still=rectFit(pts, FRONT, 1, 0.87), turning=rectFit(swept, FRONT, 1, 0.87);
  ok(turning.dist>still.dist*1.2, 'framing the whole turn stands measurably further back than framing one pose');
  // The pose the spin starts on, framed for the turn, must hold every other pose too.
  const axis=new THREE.Vector3(0,1,0), v=new THREE.Vector3();
  let worst=0;
  for(let deg=0; deg<360; deg+=5){
    const turned: number[]=[];
    for(let i=0;i+2<pts.length;i+=3){ v.set(at(pts,i),at(pts,i+1),at(pts,i+2)).applyAxisAngle(axis, deg*Math.PI/180); turned.push(v.x,v.y,v.z); }
    const got=projectedCover(turned, turning);
    worst=Math.max(worst, got.x, got.y);
  }
  ok(worst<=1, `the build never leaves the frame at any point of the turn (worst ${worst.toFixed(4)})`);
  near(worst, 0.87, 'and it reaches the cover at the widest moment', 0.02);
});
test('the swept envelope: a subject round in plan is framed the same either way', async () => {
  // A rotationally symmetric subject is already its own envelope, so the fit does not change.
  const ring: number[]=[];
  for(let k=0;k<32;k++){ const a=k*2*Math.PI/32; ring.push(200*Math.cos(a), 40, 200*Math.sin(a), 200*Math.cos(a), -40, 200*Math.sin(a)); }
  const still=rectFit(ring, FRONT, 1, 0.87), turning=rectFit(revolvedSamples(ring), FRONT, 1, 0.87);
  near(turning.dist, still.dist, 'a subject that is round in plan is framed the same either way', still.dist*0.005);
});

// --- 5. a whole-build frame does not inherit playback normalization ---------------------------------
test('a whole-build frame does not inherit playback normalization: the cover option', async () => {
  const { fitCover } = await import('../core/camera-fit.js');
  near(fitCover({cover:0.87}), 0.87, 'the cover option is read');
  near(fitCover({}), 1, 'no cover means the frame edges');
  near(fitCover({cover:4}), 1, 'a cover past the frame edge is clamped');
  near(fitCover(undefined), 1, 'a missing options object means the frame edges');
});

test("a project's picture is framed from its own presentation direction, else the Configure view's", async () => {
  const { configureIso, projectPictureDir } = await import('../core/camera-fit.js');
  const { SETTINGS_STATE, setSettings } = await import('../core/state-settings.js');
  const before = SETTINGS_STATE.BUILDER_SETTINGS;
  setSettings('BUILDER_SETTINGS', {...before, projectPresentation:{side:{thumbnailDir:[-2,0,0]}, broken:{thumbnailDir:[0,0,0]}}});
  try {
    assert.deepEqual(projectPictureDir('side').toArray(), [-1,0,0], 'its own direction, normalized');
    for (const project of ['other','broken']) assert.ok(projectPictureDir(project).equals(configureIso()), project+' keeps the Configure view');
  } finally {
    setSettings('BUILDER_SETTINGS', before);
  }
});
