// Headless tests for the ONE reference frame: one framing version, no per-device
// variants, with only the field of view tailored to the differences between
// viewports. Framing is authored once against a 4:3 rectangle at 35
// degrees; the camera DISTANCE is the same number on every device, and the
// FIELD OF VIEW is the only thing a viewport changes - by exactly as much as it
// takes to keep that rectangle wholly inside the clear frame.
// Replaces core/camera-fit-distance-lock.test.ts (the retired per-step
// distance lock flag).
// Run: node core/camera-reference-frame.test.ts from the Builder root.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { SafeViewport } from './viewport-safe.js';
import { at as atIndex, must } from './checked.js';

globalThis.location = ({search:'', pathname:'/builder.html'}) as unknown as Location;
// Section 5 needs a page core/viewport-safe.ts can measure, so the overlay list is mutable; sections 1-4 run with an empty list, which is the "nothing occludes the canvas" case.
interface Box { left:number; top:number; width:number; height:number }
type FakeElement = ReturnType<typeof el>;
const overlays: FakeElement[]=[];
function el(box:Box){
  return {getBoundingClientRect:()=>({...box, right:box.left+box.width, bottom:box.top+box.height}),
    _style:{display:'block', visibility:'visible', opacity:'1'}};
}
globalThis.document = ({
  body:{classList:({contains:()=>false}) as unknown as DOMTokenList},
  querySelectorAll:()=>({forEach:(fn:(node:FakeElement)=>void)=>{ overlays.forEach(fn); }}),
  querySelector:()=>null,
  documentElement:{style:({setProperty(){}}) as unknown as CSSStyleDeclaration, dataset:{}}
}) as unknown as Document;
globalThis.getComputedStyle = ((node:Partial<FakeElement>)=>node._style||{display:'block', visibility:'visible', opacity:'1'}) as unknown as typeof globalThis.getComputedStyle;

const THREE = await import('three');
const { ST } = await import('../core/state.js');
const { setOrient } = await import('../core/state-orient.js');
const { setCursor } = await import('../core/state-cursor.js');
const { rectFit } = await import('../core/camera-fit.js');
const {
  REFERENCE_FOV_DEGREES, REFERENCE_FRAME_ASPECT, REFERENCE_TAN_HALF_H, REFERENCE_TAN_HALF_V,
  applyReferenceFov, referenceFovDegrees, referenceFrameShare
} = await import('../core/reference-frame.js');

const { applyViewComposition, compositionFrame, refreshViewComposition } = await import('../core/viewport-safe.js');

const DESKTOP = 1600/900, PHONE = 390/844, PHONE_9_195 = 9/19.5;

let canvasBox = {left:0, top:0, width:1600, height:900};

function near(actual:number, expected:number, msg:string, eps=1e-9){
  assert.ok(Math.abs(actual-expected)<=eps, `${msg}\n      expected ${expected}, got ${actual} (delta ${actual-expected})`);
}

function boxSamples(hx:number, hy:number, hz:number){
  const pts: number[]=[];
  for(let i=0;i<8;i++) pts.push(i&1?hx:-hx, i&2?hy:-hy, i&4?hz:-hz);
  return pts;
}
// A WIDE focus box (420 across, 40 tall) is the shape a rear-pulley belt run
// has, and the case the old aspect-following fit punished. A TALL box binds on
// height and is the case that must not move at all.
const wide=boxSamples(210, 20, 20), tallBox=boxSamples(20, 210, 20);
const FRONT=new THREE.Vector3(0,0,1);

function at(aspect:number, pts=wide){
  ST.fitAspect=aspect;
  try{ return rectFit(pts, FRONT, 1.18, 1); }
  finally{ delete ST.fitAspect; }
}

/** The pre-change fit: solved against the LIVE viewport at the reference fov. */
function legacyDist(pts:number[], aspect:number, m=1.18){
  const tanV=Math.tan(REFERENCE_FOV_DEGREES*Math.PI/360), tanH=tanV*aspect;
  let zn=Infinity, zx=-Infinity;
  for(let i=2;i<pts.length;i+=3){ const z=atIndex(pts,i); if(z<zn) zn=z; if(z>zx) zx=z; }
  const zc=(zn+zx)/2;
  let need=1;
  for(let i=0;i<pts.length;i+=3){
    const d=(atIndex(pts,i+2)-zc)+Math.max(Math.abs(atIndex(pts,i))/tanH, Math.abs(atIndex(pts,i+1))/tanV);
    if(d>need) need=d;
  }
  return need*m;
}

// --- 1. the FOV formula ---------------------------------------------------------------------------
test('the FOV formula',()=>{
  ST.canvas = {getBoundingClientRect:(()=>({...canvasBox, right:canvasBox.left+canvasBox.width, bottom:canvasBox.top+canvasBox.height})) as unknown as () => DOMRect,
    get clientWidth(){ return canvasBox.width; }, get clientHeight(){ return canvasBox.height; }} as unknown as HTMLCanvasElement;
  ST.cameraP = new THREE.PerspectiveCamera(35, DESKTOP, 0.1, 20000);
  ST.camera = ST.cameraP;
  setOrient('orienting', null);
  ST.coverRender = false;
  setCursor('cur', 1);
  {
    near(REFERENCE_FRAME_ASPECT, 4/3, 'the reference frame is 4:3');
    near(REFERENCE_TAN_HALF_V, Math.tan(17.5*Math.PI/180), 'the reference half-angle is 17.5 degrees');
    near(REFERENCE_TAN_HALF_H, Math.tan(17.5*Math.PI/180)*4/3, 'the reference frame is 4/3 as wide as it is tall');
    for(const aspect of [4/3, 1.6, DESKTOP, 2.4, 8]){
      near(referenceFovDegrees(aspect), REFERENCE_FOV_DEGREES,
        `a viewport at least 4:3 keeps the reference field of view (aspect ${aspect.toFixed(3)})`);
    }
    for(const aspect of [1, 0.75, PHONE, PHONE_9_195, 0.3]){
      const expected=2*Math.atan(Math.tan(17.5*Math.PI/180)*(4/3)/aspect)*180/Math.PI;
      near(referenceFovDegrees(aspect), expected, `a narrower viewport widens to 2*atan(tan(17.5)*(4/3)/aspect) (aspect ${aspect.toFixed(3)})`);
    }
    near(referenceFovDegrees(PHONE_9_195), 84.658472, 'a 9:19.5 phone lands at about 85 degrees', 1e-5);
    // The composition band subtends only sh/Hv of the camera's field, so the
    // widening divides by that share.
    near(referenceFovDegrees(1.6, 0.5), 2*Math.atan(Math.tan(17.5*Math.PI/180)/0.5)*180/Math.PI,
      'a half-height clear band doubles the tangent so the band still shows the whole frame');
    const camera={fov:35};
    applyReferenceFov(camera, PHONE_9_195);
    near(camera.fov, referenceFovDegrees(PHONE_9_195), 'applyReferenceFov writes the rule onto a camera');
  }
});

// --- 2. one distance on every device ---------------------------------------------------------------
test('one distance on every device',()=>{
  const desktop=at(DESKTOP), phone=at(PHONE), square=at(1), tall=at(0.4), wide24=at(2.4);
  near(phone.dist, desktop.dist, 'a 390x844 phone solves the SAME distance as a 1600x900 desktop');
  near(square.dist, desktop.dist, 'a square viewport solves the same distance');
  near(tall.dist, desktop.dist, 'an extreme portrait viewport solves the same distance');
  near(wide24.dist, desktop.dist, 'an ultrawide viewport solves the same distance');
  assert.ok(Math.abs(phone.target.x-desktop.target.x)<1e-9&&Math.abs(phone.target.z-desktop.target.z)<1e-9,
    'nothing but the frame changed: the target is where it always was');
});

// --- 3. what desktop 16:9 keeps, and what it gives up ------------------------------------------------
test('what desktop 16:9 keeps, and what it gives up',()=>{
  // A height-limited subject: the reference frame and a 16:9 frame have the same
  // HEIGHT, so this must be byte-identical to the pre-change fit.
  near(at(DESKTOP, tallBox).dist, legacyDist(tallBox, DESKTOP),
    'a height-limited subject frames byte-identically to the aspect-following fit on 16:9');
  near(at(16/9, tallBox).dist, legacyDist(tallBox, 16/9), 'and at an exact 16:9');
  // A width-limited subject pulls back by exactly the width the reference frame
  // gives up against 16:9 - (16/9)/(4/3) = 1.3333, the stated ceiling. A FLAT
  // wide plate isolates that ratio; a box with depth carries its own half-depth
  // into the distance and therefore moves by strictly less.
  const flatWide=boxSamples(210, 20, 0);
  near(at(16/9, flatWide).dist/legacyDist(flatWide, 16/9), (16/9)/(4/3),
    'a width-limited flat subject on 16:9 pulls back by exactly 4/3 over 16/9', 1e-9);
  const ratio=at(DESKTOP).dist/legacyDist(wide, DESKTOP);
  assert.ok(ratio<=4/3+1e-9, `the pull-back never exceeds 1.33x (a 420x40x40 box measures ${ratio.toFixed(4)})`);
  assert.ok(ratio>1.25, `and a width-limited subject really does pull back (${ratio.toFixed(4)})`);
  // 4:3 itself is the reference, so nothing there moves at all.
  for(const pts of [wide, tallBox]){
    near(at(4/3, pts).dist, legacyDist(pts, 4/3), 'a 4:3 viewport was already the reference frame and does not move');
  }
});

// --- 4. the frame is wholly visible on every device --------------------------------------------------
test('the frame is wholly visible on every device',()=>{
  // Project the reference rectangle at the focus target through the camera the
  // runtime would build for each viewport, and check it lands inside NDC.
  const R=at(DESKTOP);
  for(const [label, aspect] of [['16:9', DESKTOP], ['4:3', 4/3], ['1:1', 1], ['9:19.5', PHONE_9_195], ['390x844', PHONE]] as [string,number][]){
    const camera=new THREE.PerspectiveCamera(referenceFovDegrees(aspect), aspect, 0.1, 100000);
    camera.position.copy(R.target).addScaledVector(R.f, R.dist);
    camera.up.set(0,1,0); camera.lookAt(R.target);
    camera.updateMatrixWorld(true); camera.updateProjectionMatrix();
    const halfY=REFERENCE_TAN_HALF_V*R.dist, halfX=REFERENCE_TAN_HALF_H*R.dist;
    const right=new THREE.Vector3().setFromMatrixColumn(camera.matrixWorld,0).normalize();
    const up=new THREE.Vector3().setFromMatrixColumn(camera.matrixWorld,1).normalize();
    let worstX=0, worstY=0;
    for(const sx of [-1,1]) for(const sy of [-1,1]){
      const corner=R.target.clone().addScaledVector(right, sx*halfX).addScaledVector(up, sy*halfY).project(camera);
      worstX=Math.max(worstX, Math.abs(corner.x)); worstY=Math.max(worstY, Math.abs(corner.y));
    }
    assert.ok(worstX<=1+1e-9&&worstY<=1+1e-9, `${label}: the whole reference frame is on screen (x ${worstX.toFixed(4)}, y ${worstY.toFixed(4)})`);
    const share=referenceFrameShare(aspect);
    near(worstX, share.x, `${label}: the frame fills the predicted share of the width`, 1e-6);
    near(worstY, share.y, `${label}: the frame fills the predicted share of the height`, 1e-6);
    assert.ok(Math.abs(Math.max(share.x, share.y)-1)<1e-9, `${label}: one axis binds exactly, the other carries the slack`);
  }
});

// --- 5. an OFF-CENTRE clear band -------------------------------------------------------------------
// The phone overlay layout puts the whole UI at the bottom, so the clear band sits well above the
// canvas centre. Two things must survive that: the frame keeps its ANGULAR
// SIZE, taken from the band's own height against the canvas, and the band's POSITION is carried by
// the projection offset - never by moving the camera, and never by growing a virtual frame the fov is
// then measured against (which inflated the fov by Hv/H and made every other reader of camera.fov
// wrong: 104 degrees at 390x844 for a picture that spans 86).
test('an off-centre clear band',()=>{
  /** Measure a canvas with these overlays and hand back the composed camera and its frame. */
  function compose(W:number, H:number, boxes:Box[]){
    canvasBox={left:0, top:0, width:W, height:H};
    overlays.length=0;
    boxes.forEach(b=>{ overlays.push(el(b)); });
    refreshViewComposition();
    const frame=compositionFrame();
    const camera=new THREE.PerspectiveCamera(35, W/H, 0.1, 100000);
    ST.camera=camera; ST.cameraP=camera;
    applyViewComposition(camera);
    return {frame, camera};
  }
  /** Where the band's four corners land on the plane through `target`, in the camera's own basis. */
  function bandOnTarget(camera:InstanceType<typeof THREE.PerspectiveCamera>, frame:SafeViewport, target:InstanceType<typeof THREE.Vector3>, dist:number){
    camera.position.copy(target).addScaledVector(new THREE.Vector3(0,0,1), dist);
    camera.up.set(0,1,0); camera.lookAt(target);
    camera.updateMatrixWorld(true);
    const fwd=new THREE.Vector3().setFromMatrixColumn(camera.matrixWorld,2).negate();
    const right=new THREE.Vector3().setFromMatrixColumn(camera.matrixWorld,0).normalize();
    const up=new THREE.Vector3().setFromMatrixColumn(camera.matrixWorld,1).normalize();
    const plane=target.clone().sub(camera.position).dot(fwd);
    const at=(px:number,py:number)=>{
      const v=new THREE.Vector3(2*px/frame.W-1, 1-2*py/frame.H, 0.5).unproject(camera).sub(camera.position);
      const w=camera.position.clone().addScaledVector(v, plane/v.dot(fwd)).sub(target);
      return {x:w.dot(right), y:w.dot(up)};
    };
    const c=[at(frame.sx,frame.sy), at(frame.sx+frame.sw,frame.sy),
             at(frame.sx,frame.sy+frame.sh), at(frame.sx+frame.sw,frame.sy+frame.sh)];
    const xs=c.map(p=>p.x), ys=c.map(p=>p.y);
    const x0=Math.min(...xs), x1=Math.max(...xs), y0=Math.min(...ys), y1=Math.max(...ys);
    return {cx:(x0+x1)/2, cy:(y0+y1)/2, halfX:(x1-x0)/2, halfY:(y1-y0)/2};
  }

  // A 390x844 phone: the 54px header on top, the caption block and the four-track console filling the
  // bottom 403. The band is 390x387 with its centre 174.5px ABOVE the canvas centre.
  const HEAD=54, STACK=403;
  const low=compose(390, 844, [{left:0, top:0, width:390, height:HEAD},
                               {left:0, top:844-STACK, width:390, height:STACK}]);
  assert.ok(!!low.frame, 'the phone overlays are measured as a band');
  near(low.frame.sh, 844-HEAD-STACK, 'the band is what the header and the bottom stack leave', 0.5);
  near(low.frame.cy, HEAD+(844-HEAD-STACK)/2, 'and its centre sits above the canvas centre', 0.5);

  // The SAME band height, centred: split the chrome evenly top and bottom.
  const pad=(844-low.frame.sh)/2;
  const mid=compose(390, 844, [{left:0, top:0, width:390, height:pad},
                               {left:0, top:844-pad, width:390, height:pad}]);
  near(must(mid.frame, 'the centred band').sh, low.frame.sh, 'the centred case is the same band height', 0.5);
  near(must(mid.frame, 'the centred band').cy, 422, 'and it really is centred', 0.5);

  near(low.camera.fov, mid.camera.fov,
    'a band that sits high asks for the SAME field of view as the same band centred', 1e-9);
  near(low.camera.fov, referenceFovDegrees(low.frame.sw/low.frame.sh, low.frame.sh/low.frame.H),
    'the field of view is the reference rule at share sh/H', 1e-9);
  assert.ok(low.camera.fov<90, `the fov describes the canvas, not a virtual frame (${low.camera.fov.toFixed(2)} degrees)`);
  // The virtual-frame formulation this replaces: Hv=2*max(cy,H-cy) grows as the band rises, so the
  // same picture was asked for through a much wider nominal field.
  const Hv=2*Math.max(low.frame.cy, low.frame.H-low.frame.cy);
  const inflated=referenceFovDegrees(low.frame.sw/low.frame.sh, low.frame.sh/Hv);
  assert.ok(inflated-low.camera.fov>15,
    `and it is no longer inflated by the band's position (${inflated.toFixed(2)} against ${low.camera.fov.toFixed(2)})`);

  // The offset, not the camera, carries the position: the band's centre lands ON the axis.
  const view=low.camera.view;
  assert.ok(!!view&&view.enabled, 'the composed camera carries a view offset');
  near(view.fullWidth, low.frame.W, 'the offset frame is the canvas, not a grown one', 1e-9);
  near(view.fullHeight, low.frame.H, 'on both axes', 1e-9);
  near(view.offsetY, low.frame.H/2-low.frame.cy, 'and it is shifted by exactly the band centre offset', 1e-9);

  // What the band SHOWS: the reference rectangle, centred on the fit target, at the authored distance.
  const R=at(DESKTOP);                        // one authored fit, solved against the reference frame
  const target=new THREE.Vector3(0,0,0);
  for(const [label, composed] of [['high band', low], ['centred band', mid]] as [string,typeof low][]){
    const seen=bandOnTarget(composed.camera, must(composed.frame, `${label} frame`), target, R.dist);
    near(seen.cx, 0, `${label}: the band is centred on the fit target horizontally`, 1e-6);
    near(seen.cy, 0, `${label}: and vertically - the offset put it on the axis`, 1e-6);
    // The band is 390x387, narrower than 4:3, so the frame binds on WIDTH and fills it exactly.
    near(seen.halfX, REFERENCE_TAN_HALF_H*R.dist, `${label}: the 4:3 frame fills the band's width exactly`, 1e-6);
    assert.ok(seen.halfY>=REFERENCE_TAN_HALF_V*R.dist-1e-6, `${label}: and its height fits with room to spare`);
  }

  // A landscape phone: the 54px header and a 320px console column down the right side. The band is
  // off-centre on BOTH axes, and it is wider than 4:3, so the frame binds on height instead.
  const land=compose(844, 390, [{left:0, top:0, width:844, height:54},
                                {left:516, top:54, width:328, height:336}]);
  near(must(land.frame, 'the landscape band').sw, 516, 'the landscape band stops at the console column', 0.5);
  near(must(land.frame, 'the landscape band').sh, 336, 'and starts below the header', 0.5);
  near(land.camera.fov, referenceFovDegrees(516/336, 336/390), 'the landscape field is the same rule', 1e-9);
  const landSeen=bandOnTarget(land.camera, must(land.frame, 'the landscape band'), target, R.dist);
  near(landSeen.cx, 0, 'landscape: the band centre is on the axis horizontally too', 1e-6);
  near(landSeen.cy, 0, 'landscape: and vertically', 1e-6);
  near(landSeen.halfY, REFERENCE_TAN_HALF_V*R.dist, 'landscape: a band wider than 4:3 binds on height', 1e-6);

  // The whole point: not one of these moved the camera.
  ST.fitAspect=undefined; delete ST.fitAspect;
  for(const [label, composed] of [['high band', low], ['centred band', mid], ['landscape', land]] as [string,typeof low][]){
    ST.camera=composed.camera; ST.cameraP=composed.camera;
    near(rectFit(wide, FRONT, 1.18, 1).dist, R.dist, `${label}: the fit distance is the desktop one`, 1e-9);
  }

  overlays.length=0; canvasBox={left:0, top:0, width:1600, height:900};
  refreshViewComposition();
  assert.ok(compositionFrame()===null, 'and with nothing over the canvas there is no band at all');
});
